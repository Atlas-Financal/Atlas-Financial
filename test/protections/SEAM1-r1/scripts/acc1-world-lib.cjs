'use strict';
// ACC1 EXTENSION batch runner (invented fixtures only; read-only on the product tree).
// Adds TWO-PATH run mode to the ACC1 acceptance set and the new world W14.
// For every world (original fixtures/acc1-fixtures.json + ext/fixtures-w14.json) the runner does the real path once
// (H.rawPayload -> Live.fromObservation) and then recommends TWICE on the same observation:
//   path U: data unchanged
//   path S: data.liveOverlay.scopedCardRefresh = true (what the real server publishes when any card is held)
// Both are rendered through the tree's real Stack scripts in a node:vm sandbox and judged against the SAME sealed
// expectations (expected.json + ext/expected-w14.json; original files are not edited).
// Usage (from Atlas-Overnight/worker-runs):
//   node --permission --allow-fs-read=. --require ./ACC1-r1/offline.cjs ACC1-r1/run-acc1-ext.cjs <tree path>
// Prints: world | path | field | expected | actual | PASS/FAIL, then per-world/per-path and per-tree summaries.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');

const SELF = require("node:path").resolve(__dirname, "../../ACC1-r1");
const TREE = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (!TREE) { console.error('usage: run-acc1-ext.cjs <tree path>'); process.exit(2); }
const PUB = path.join(TREE, 'public');

const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
// PROT1b (TL D17b, approved kit edit): hash only the product code the checks load or read, not the whole tree. The roots below are
// the tracked product directories the drill requires (public/, scripts/, test/acceptance/); node_modules, .git, local data
// (data.json, snapshots, raw, derived, positions.csv, PRIVATE-QUARANTINE), .env* and *.local.* files are never walked or read.
// PROT1c: the deny test is case-insensitive (the i flag), because Windows and macOS treat Data.json, .ENV and SNAPSHOTS/ as the private names.
const HASH_ROOTS = ['public', 'scripts', 'test/acceptance'];
const NEVER_HASH = /(^|\/)(node_modules|\.git|snapshots|raw|derived|PRIVATE-QUARANTINE)$|(^|\/)(data\.json|positions\.csv|\.env[^/]*)$|\.local\./i;
// PROT1d: names Windows maps to a private name are denied outright or normalised first. Per path segment: a trailing dot or space (data.json. , data.json<space>,
// SNAPSHOTS./), a colon (NTFS alternate data stream, data.json::$DATA) and an 8.3 short-name shape (DATA~1.JSO, SNAPSH~1) are denied whatever the name before
// them, since no tracked product file has such a name (checked over all 226 tracked files under the roots). Everything else is tested twice against NEVER_HASH: as read from the
// directory, and with trailing dots and spaces stripped from every segment.
const ODD_SEGMENT = /[. ]$|:|^[^~]{1,6}~[0-9]+(\.[^.]{0,3})?$/;
// A segment that STARTS with a private name is private too (a backup of a private file is private): data.json.old, data.JSON.bak, positions.csv.old, snapshots-2025/,
// raw.bak/. No tracked product segment starts with any of these (checked over all 226 tracked files under the roots). ".git" counts only as ".git" or ".git." forms, so a future .gitignore is not swept up.
const PRIVATE_PREFIX = /^(data\.json|positions\.csv|\.env|snapshots|raw|derived|private-quarantine|node_modules|\.git(\.|$))/i;
// PROT1e: exact household and credential paths inside the hash roots, matched by relative path (never by bare name, so a test or suite named *periods.json is unaffected),
// case-insensitively, and as a prefix so a backup (periods.json.bak) is denied too. Source: scripts/demo-server.js HOUSEHOLD_PATHS (data.json, public/periods.json, raw, derived,
// snapshots; only public/periods.json lies inside the three roots, the rest are denied by name above) and CREDENTIAL_PATHS (scripts/local-config.json lies inside; the other is
// a .local. file). test/acceptance/harness.js makes public/periods.json read as absent for the same reason.
const PRIVATE_PATHS = ['public/periods.json', 'scripts/local-config.json'];
const stripTrailing = segment => segment.replace(/[. ]+$/, '');
function denied(rel) {
  const segments = rel.split('/');
  if (segments.some(segment => ODD_SEGMENT.test(segment) || PRIVATE_PREFIX.test(segment))) return true;
  const lower = rel.toLowerCase();
  if (PRIVATE_PATHS.some(p => lower.startsWith(p))) return true;
  return NEVER_HASH.test(rel) || NEVER_HASH.test(segments.map(stripTrailing).join('/'));
}
function files(tree) {
  const out = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (denied(r)) continue;
      if (e.isDirectory()) walk(path.join(dir, e.name), r); else if (e.isFile()) out.push(r);
    }
  };
  for (const root of HASH_ROOTS) if (fs.existsSync(path.join(tree, ...root.split('/')))) walk(path.join(tree, ...root.split('/')), root);
  return out.sort();
}
const treeList = files(TREE);
const treeHash = sha256(Buffer.from(treeList.map(p => p + ' ' + sha256(fs.readFileSync(path.join(TREE, ...p.split('/'))))).join('\n') + '\n', 'utf8'));

const H = require(path.join(TREE, 'test/acceptance/harness.js'));
const Live = require(path.join(TREE, 'scripts/live-plan'));
const F = require(path.join(TREE, 'public/forecast.js'));
const FIX = JSON.parse(fs.readFileSync(path.join(SELF, 'fixtures', 'acc1-fixtures.json'), 'utf8'));
const FIX_EXT = JSON.parse(fs.readFileSync(path.join(SELF, 'ext', 'fixtures-w14.json'), 'utf8'));
FIX.fixtures = FIX.fixtures.concat(FIX_EXT.fixtures);
const EXP = JSON.parse(fs.readFileSync(path.join(SELF, 'expected.json'), 'utf8'));
const EXP_EXT = JSON.parse(fs.readFileSync(path.join(SELF, 'ext', 'expected-w14.json'), 'utf8'));
Object.assign(EXP.worlds, EXP_EXT.worlds);

const SYNC = d => ({ plaid_last_successful_update: d + 'T12:00:00.000Z', status: 'active' });

// ---------------------------------------------------------------- builder ---
function buildWorld(spec) {
  const d = FIX.defaults, asOf = spec.asOf || d.asOf;
  const w = H.baseWorld(asOf);
  w.categories.push({ id: 111, name: 'Credit Card Payment', exclude_from_totals: true });
  for (const c of spec.extraCategories || []) w.categories.push(JSON.parse(JSON.stringify(c)));
  for (const a of w.accounts) a.raw = SYNC(asOf);
  const cardIds = spec.cards || d.cards, noFeed = new Set(spec.noFeed || []);
  for (const id of cardIds) {
    const label = d.cardLabels[id], providerId = d.cardProviderIds[id];
    if (noFeed.has(id)) w.accounts.push({ id, providerId, role: 'revolving-credit', collection: 'debts', label, value: 0, raw: {} });
    else w.accounts.push({ id, providerId, role: 'revolving-credit', collection: 'debts', label, value: 0, balanceDate: asOf, raw: SYNC(asOf) });
  }
  w.debts = cardIds.map(id => ({ id, label: d.cardLabels[id], balance: 0, limit: 5000, structure: 'Revolving credit', rate: 19.99, secured: false, statementCloseDay: 13, minPayment: 25 }));
  if (spec.helocObserved) {
    w.accounts.push({ id: 'heloc', providerId: 9106, role: 'revolving-credit', collection: 'debts', label: 'Home line', value: 2500, balanceDate: asOf, raw: SYNC(asOf) });
    w.debts.push({ id: 'heloc', label: 'Home line', balance: 2500, limit: 5000, structure: 'Revolving credit', rate: 7.5, secured: true, statementCloseDay: 13 });
  }
  w.savingsPool = true;
  const goals = spec.goals || d.goals;
  w.tags = goals.map((g, i) => ({ id: 700 + i, name: 'g' + i }));
  w.commitments = goals.map(g => ({ id: g.id, label: g.label || ('Invented ' + g.id), amount: g.goal, date: g.date, confidence: 'confirmed', sinkingFund: true }));
  w.links = goals.map((g, i) => ({ tagId: 700 + i, goalRef: { kind: 'commitment', id: g.id }, occurrenceDate: g.date, effectiveFrom: '2026-09-01', effectiveThrough: g.through || '2026-12-31' }));
  w.accounts.find(a => a.id === 'savings').value = spec.pool != null ? spec.pool : d.pool;
  w.accounts.find(a => a.id === 'chequing-a').value = spec.billsCash != null ? spec.billsCash : d.billsCash;
  w.accounts.find(a => a.id === 'chequing-b').value = spec.spendingCash != null ? spec.spendingCash : d.spendingCash;
  w.planPatch = plan => {
    plan.nextDollar = { policy: 'true-surplus-highest-interest', provenance: 'owner-stated' };
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [],
      opening: { confirmed: true, asOf: '2026-10-09', currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } };
  };
  if (Array.isArray(spec.obligations)) w.obligations = JSON.parse(JSON.stringify(spec.obligations));
  if (Array.isArray(spec.bills)) w.bills = spec.bills.map(b => ({ id: b.id, label: b.label, amount: b.amount, frequency: 'monthly', day: b.day,
    confidence: 'confirmed', payee: b.payee, account: b.account || 'chequing-b', payingAccount: b.payingAccount || 'chequing-b',
    rule: { lunchMoneyItemNames: [b.ruleName || b.label] } }));
  if (Array.isArray(spec.budget)) w.budget = JSON.parse(JSON.stringify(spec.budget));
  const txs = [];
  const tx = f => { const a = w.accounts.find(x => x.id === (f.account || 'chequing-b')); return H.lm({ ...f, providerAccountId: a && a.providerId }); };
  txs.push(tx(d.payroll));
  for (const f of spec.txs || []) txs.push(tx(f));
  w.transactions = txs;
  return w;
}
function observeWorld(spec) {
  const w = buildWorld(spec);
  H.productionOpening(w);
  const plan = H.planOf(w);
  const result = Live.fromObservation({ data: H.canonicalOf(w, plan), payload: H.rawPayload(w), accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  return JSON.parse(JSON.stringify(result.data));
}
function recommendPath(baseData, mode) {
  const data = JSON.parse(JSON.stringify(baseData));
  if (mode === 'S') data.liveOverlay = { ...(data.liveOverlay || {}), scopedCardRefresh: true };
  const asOf = F.budgetAsOf(data);
  const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(v => v.timelineRole === 'current');
  return { data, advice, view, asOf };
}

// ---------------------------------------------------------------- VM stack ---
module.exports = { FIX, EXP, observeWorld, recommendPath, F, TREE, treeHash, treeFiles: treeList, deniedPath: denied };
