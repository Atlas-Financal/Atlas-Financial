'use strict';
// CORE1 saved-history check (EXPECTED-CORE1.md §6 "Saved history byte-identical"; D3 of ADDENDUM-D1).
// Usage from worker-runs: node --permission --allow-fs-read=. --require ./REPRO2-r1/offline.cjs CORE1-r1/checks/history-core1.cjs <tree>
// Prints one HIST line per (REPRO2 world, path, non-current view) with a sha256 of the whole view JSON, and one INPUT line
// per world-path proving the periodHistory input is not mutated. run-core1.sh diffs the HIST lines of tree-r6 and CORE1.
// D3H: on the given tree, a payment inside the closed period identified after the close (Travel note added) must leave
// the saved figures of every captured-close view (capturedClose, budgetHold, householdBudget, Surplus, bills, income)
// byte-identical. The rest of a lookback view re-reads the ledger (pre-existing; identical on tree-r6, see HIST diff).
const path = require('node:path'); const fs = require('node:fs'); const crypto = require('node:crypto');
const TREE = path.resolve(process.argv[2]);
const H = require(path.join(TREE, 'test/acceptance/harness.js'));
const Live = require(path.join(TREE, 'scripts/live-plan'));
const F = require(path.join(TREE, 'public/forecast.js'));
const clone = x => JSON.parse(JSON.stringify(x));
const sha = x => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);
const SYNC = d => ({ plaid_last_successful_update: d + 'T12:00:00.000Z', status: 'active' });
const ASOF = '2026-10-25';
const CARD_IDS = ['travelvisa', 'tdcc', 'cashback', 'triangle', 'mbna'];
const CARD_LABELS = { travelvisa: 'Travel', tdcc: 'Emerald', cashback: 'Cash Back', triangle: 'Triangle', mbna: 'MBNA' };
function buildWorld(spec) { // REPRO2-r1/runner.cjs buildWorld, unchanged
  const asOf = spec.asOf || ASOF; const w = H.baseWorld(asOf);
  w.categories.push({ id: 111, name: 'Credit Card Payment', exclude_from_totals: true });
  for (const c of spec.extraCategories || []) w.categories.push(clone(c));
  for (const a of w.accounts) a.raw = SYNC(asOf);
  for (let i = 0; i < CARD_IDS.length; i++) { const id = CARD_IDS[i]; w.accounts.push({ id, providerId: 9011 + i, role: 'revolving-credit', collection: 'debts', label: CARD_LABELS[id], value: 0, balanceDate: asOf, raw: SYNC(asOf) }); }
  for (const [id, value] of Object.entries(spec.accountValues || {})) { const a = w.accounts.find(x => x.id === id); if (a) a.value = value; }
  w.debts = CARD_IDS.map(id => ({ id, label: CARD_LABELS[id], balance: 0, limit: 5000, structure: 'Revolving credit', rate: 19.99, secured: false, statementCloseDay: 13, minPayment: 25 }));
  w.savingsPool = true; w.tags = []; w.commitments = spec.commitments || []; w.groups = spec.groups || []; w.links = spec.links || []; w.obligations = spec.obligations || [];
  if (spec.identityRulesExtra) w.identityRules = (w.identityRules || []).concat(spec.identityRulesExtra);
  w.planPatch = plan => { plan.nextDollar = { policy: 'true-surplus-highest-interest', provenance: 'owner-stated' };
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [], opening: { confirmed: true, asOf: '2026-10-09', currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } }; };
  const txs = []; const tx = f => { const a = w.accounts.find(x => x.id === (f.account || 'chequing-b')); return H.lm({ ...f, providerAccountId: a && a.providerId }); };
  txs.push(tx({ account: 'chequing-a', amount: -1400, date: '2026-10-23', payee: 'Invented employer', category: 'Payroll', originalName: 'INVENTED EMPLOYER PAY' }));
  for (const f of spec.txs || []) txs.push(tx(f));
  w.transactions = txs; return w;
}
function observe(spec) { const w = buildWorld(spec); H.productionOpening(w); const plan = H.planOf(w);
  const r = Live.fromObservation({ data: H.canonicalOf(w, plan), payload: H.rawPayload(w), accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  const data = clone(r.data); if (spec.periodHistory) data.periodHistory = clone(spec.periodHistory); return data; }
function run(spec, P) {
  const d = observe(spec); if (P === 'S') d.liveOverlay = { ...(d.liveOverlay || {}), scopedCardRefresh: true };
  const before = sha(d.periodHistory ?? null);
  const advice = F.recommend(d.plan, F.budgetAsOf(d), F.budgetRecommendInputs(d));
  const cur = advice.payPeriodViews.find(x => x.timelineRole === 'current') || advice.payPeriodViews.find(x => x.role === 'active');
  const views = advice.payPeriodViews.map((v, i) => ({ v, key: `${i}:${v.role}:${v.timelineRole || '-'}:${v.start}..${v.end}:${v.capturedClose ? 'captured' : '-'}` }));
  return { views: views.filter(x => x.v !== cur), saved: views.filter(x => x.v.capturedClose), cur, before, after: sha(d.periodHistory ?? null) };
}
const dir = path.resolve(__dirname, 'repro2-specs');
let nViews = 0, nSaved = 0;
for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
  const spec = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).spec;
  for (const P of ['S', 'U']) {
    const r = run(spec, P);
    console.log(`INPUT | ${file} | ${P} | periodHistory ${r.before === r.after ? 'unmutated' : 'MUTATED'} | ${r.before}`);
    for (const x of r.views) { nViews++; if (x.v.capturedClose) nSaved++; console.log(`HIST | ${file} | ${P} | ${x.key} | ${sha(x.v)}`); }
  }
}
console.log(`HIST-COUNT | views ${nViews} | captured ${nSaved}`);
// D3H: identification after the close.
const g = JSON.parse(fs.readFileSync(path.join(dir, 'G01_baseline.json'), 'utf8')).spec;
const paid = { account: 'chequing-a', amount: 25, date: '2026-10-15', payee: 'Invented card payment', category: 111, originalName: 'AA123 TFR-TO C/C' };
const A = { ...g, txs: [...g.txs, paid] }, B = { ...g, txs: [...g.txs, { ...paid, notes: 'Card payment: Travel Visa' }] };
let d3p = 0, d3f = 0;
for (const P of ['S', 'U']) {
  const a = run(A, P), b = run(B, P);
  if (!a.saved.length) { d3f++; console.log(`FAIL | D3H | ${P} | no captured-close view`); continue; }
  for (const x of a.saved) {
    const y = b.saved.find(z => z.key === x.key);
    const savedPart = v => ({ capturedClose: v.capturedClose, budgetHold: v.budgetHold, householdBudget: v.householdBudget, surplus: v.stackSummary && v.stackSummary.surplus, bills: v.bills, income: v.income });
    const same = !!y && sha(savedPart(x.v)) === sha(savedPart(y.v));
    const whole = !!y && sha(x.v) === sha(y.v);
    same ? d3p++ : d3f++;
    console.log(`${same ? 'PASS' : 'FAIL'} | D3H | ${P} | ${x.key} | saved fields ${sha(savedPart(x.v))} vs ${y ? sha(savedPart(y.v)) : 'missing'} | whole view ${whole ? 'identical' : 'differs (lookback re-reads the ledger: pre-existing, same on tree-r6)'}`);
  }
}
console.log(`D3H SUMMARY | pass ${d3p} | fail ${d3f}`);
process.exitCode = d3f ? 1 : 0;
