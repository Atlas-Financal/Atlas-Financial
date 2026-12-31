'use strict';
const { openIn } = require('./period-open-rows');
// Private evidence/publication retention. Forecast remains the only planner.
// No server import, provider transport or default destination. Its one automatic
// caller, scripts/period-history-refresh-capture.js, is off unless the owner enables it.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const Forecast = require('../public/forecast');
const Live = require('./live-plan');
const Observer = require('./provider-observe');
const Operating = require('./operating-answer');
const ObservationMemory = require('./server-observation-memory');

// New captures write v2. Legacy v1 records stay readable byte-for-byte; they
// carry no completeness metadata, so their completeness reads as 'unknown'.
const SCHEMA = 'atlas-private-period-history/v2';
const LEGACY_SCHEMA = 'atlas-private-period-history/v1';
const SCHEMAS = [LEGACY_SCHEMA, SCHEMA];
const H1_KEYS = ['sourceCompleteness', 'closingState', 'cutoff'];
const CLOSING_STATES = ['provisional', 'complete-at-capture'];
const PENDING_BASIS = 'is_pending-unbounded';
// Saved bank balances (owner decision, Dale, 2026-11-15, #821 comment 6888727089: "yes, save the balances"). The closing
// capture also keeps the two chequing balances Forecast's observer read, each with its provider evidence date, and the
// edge (the period's household-day cutoff) they are to be read against. Balances and dates only: no transaction row, id, count
// or total, and nothing is computed or adjusted here. Each balance is read exactly from the provider's own delivered value
// (text by the strict rule below; a number only through its shortest decimal text and the same rule). If either balance is
// missing, undated (including a date after the request), not exactly readable, ambiguous, the two are dated differently, the
// two accounts cannot be told apart by provider account id, or an account is not confirmed CAD, the block is stored as
// unavailable with a fixed reason and no value; a value is never guessed. (The count and total of the posted rows on or after
// the evidence day, the "edge cut", were built, reviewed through three rounds and cut from this PR on the lead's decision; they
// come back as their own change, with integer cents stored, only if the bank check needs them.)
const BANK_ACCOUNTS = Object.freeze(['chequing-a', 'chequing-b']);
const BANK_REASONS = Object.freeze(['balance-missing', 'balance-undated', 'balance-ambiguous', 'balance-dates-differ',
  'currency-unconfirmed']);
const cents = value => Math.round(value * 100);
// Deterministic reason order. Codes are prefixed by layer: transport
// (provider window/pending declarations), evidence (observer receipts and
// actuals packet) and publication (what Forecast itself marked unavailable).
// Transport completeness is not publication suitability; the combined status
// is 'complete' only when every layer is free of reasons.
const REASONS = Object.freeze([
  'transport:posted-window-absent',
  'transport:posted-window-contradictory',
  'transport:posted-window-misses-start',
  'transport:posted-window-misses-end',
  'transport:posted-window-not-complete',
  'transport:posted-window-has-more',
  'transport:posted-window-has-more-unknown',
  'transport:posted-window-truncated',
  'transport:pending-coverage-bounded-window',
  'transport:pending-coverage-unproven',
  'transport:source-fetched-before-cutoff',
  'evidence:observation-receipt-unavailable',
  'evidence:mapped-account-missing',
  'evidence:required-cash-unobserved',
  'evidence:balance-unproven',
  'evidence:unmapped-transaction-account',
  'evidence:reconciliation-receipt-unavailable',
  'evidence:reconciliation-unresolved',
  'evidence:current-period-actuals-unavailable',
  'evidence:card-coverage-unconfirmed',
  'evidence:currency-unconfirmed',
  'evidence:non-cad-transaction',
  'publication:operating-plan-unavailable',
  'publication:card-coverage-unavailable',
  'publication:card-bills-backing-shortfall',
  'publication:card-bills-note-first-evidence',
  'publication:card-purchase-replacement-unresolved',
  'publication:budget-progress-unavailable',
  'publication:currency-unavailable',
  'publication:actuals-coverage-not-precise',
  'publication:income-actual-unavailable',
  'publication:income-actual-partial',
  'publication:bills-actual-unavailable',
  'publication:bills-actual-partial',
  'publication:household-actual-unavailable',
  'publication:household-actual-partial',
  'publication:household-category-actual-unavailable',
]);
const ROOT = path.resolve(__dirname, '..');
const KINDS = ['original', 'first-observed', 'reconstructed', 'plan-amendment', 'closing', 'actual-correction'];
const BASELINES = KINDS.slice(0, 3);
const SECRET_KEY = /password|secret|credential|authorization|cookie|session|token|api[_-]?key|^env$/i;
const PAYLOAD_KEYS = ['provider', 'fetchedAt', 'accounts', 'plaid_accounts', 'manual_accounts', 'assets',
  'transactions', 'categories', 'tags', 'transactionWindow', 'transaction_window', 'pendingCoverage', 'pending_coverage'];
// The fixed-amount derivation (#1355) is kept as its clean outcome record
// only, through the same cleaner observation memory uses, so a captured close
// applies amountFixed exactly as the live page did. The 200-day history rows
// (`amountHistory`) are never kept: capture() turns them into the record, and
// without either, no bill is fixed.
function capturePayload(source) {
  const payload = Object.fromEntries(PAYLOAD_KEYS.filter(key => Object.hasOwn(source, key))
    .map(key => [key, source[key]]));
  if (Object.hasOwn(source, 'amountFixedDerivation')) {
    payload.amountFixedDerivation = ObservationMemory.amountFixedDerivation(source.amountFixedDerivation);
  }
  // CORE1-r4 R48 (A): the reviewed recurring items, the payroll recurring item id, the Lunch Money budgets and the proved
  // payer receipts are page inputs too. A close recomputed without them saved another period than the page showed (a
  // reviewed bill moved into Budget, a dated budget target, a proved card payment, the payroll link). They are kept as
  // observation memory keeps them (the same cleaners), so the saved record is recomputed from the inputs the page used.
  // A source without them captures exactly as before.
  Object.assign(payload, ObservationMemory.capturedPageInputs(source));
  return payload;
}
const ENTRY = /^\d{8}-[a-f0-9]{64}\.json$/;
const STAGE = /^\.stage-[a-f0-9]{32}$/;
const capturedEngineCommits = new WeakMap();

function fail(code) { const e = new Error(code); e.code = code; throw e; }
// Why a capture could not be computed, in one log line of fixed words: the stage (which of a save's readings), the
// statement, the kind of error and the cause. Never the error's own text, a name, a day or an amount.
// A reading that is refused is an answer about the bank's evidence, not a crash, and has its own returned code.
const REFUSED_READINGS = [['stale-live-cash-evidence'], ['missing-live-cash-evidence'], ['unknown-live-cash-evidence'],
  ['conflicting-live-cash-evidence'], ['pending-freshness-unproven'], ['same-day-event-representation-unknown'],
  ['The overlay would leave the opening cash incomplete', 'opening-cash-incomplete']];
const KNOWN_FAULTS = [['observation-input-invalid'], ['forecast-build-mismatch'], ['history-date-invalid'],
  ['Live overlay must not rewrite plan', 'plan-rewritten'], ['The household cash-walk allowance', 'daily-allowance-unavailable'],
  ['Invalid fixed interest minimum', 'fixed-interest-minimum-invalid'],
  ['Invalid bill fundingAccount contract', 'bill-funding-account-invalid']];
function captureFailed(stage, statement, error) {
  const text = typeof error?.message === 'string' ? error.message : '';
  const listed = rows => rows.find(([start]) => text.startsWith(start));
  const refused = statement === 'reading' && listed(REFUSED_READINGS), known = refused || listed(KNOWN_FAULTS);
  const kind = refused ? 'refusal' : ['TypeError', 'RangeError', 'SyntaxError', 'Error'].includes(error?.name) ? error.name : 'other';
  try {
    console.error(JSON.stringify({ type: 'period-history-capture-cause', stage, statement, kind, cause: known ? known.at(-1) : 'unlisted' }));
  } catch (_) { /* log only */ }
  fail(refused ? 'history-reading-refused' : 'history-forecast-capture-failed');
}
function safeJson(value) {
  try {
    const visit = item => {
      if (!item || typeof item !== 'object') return;
      for (const [key, child] of Object.entries(item)) {
        if (SECRET_KEY.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key)) fail('history-private-input-invalid');
        visit(child);
      }
    };
    visit(value);
    return JSON.parse(JSON.stringify(value));
  } catch (_) { fail('history-private-input-invalid'); }
}
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
// The fingerprint of `canonical(value)`, byte for byte, taken piece by piece: written out as one text, a year's reading with its evidence
// needed more memory than the host has (#2530). A piece is a whole value or a whole key, so no character is ever cut in two.
function digest(value) {
  if (!value || typeof value !== 'object') return crypto.createHash('sha256').update(canonical(value)).digest('hex');
  const hash = crypto.createHash('sha256');
  let text = '';
  const put = piece => { text += piece; if (text.length >= 65536) { hash.update(text); text = ''; } };
  const walk = item => {
    if (Array.isArray(item)) {
      put('[');
      for (let i = 0; i < item.length; i++) {
        if (i) put(',');
        if (item[i] && typeof item[i] === 'object') walk(item[i]);
        else put(canonical(item[i]) ?? ''); // as join() writes a missing one
      }
      put(']');
    } else {
      put('{');
      Object.keys(item).sort().forEach((key, i) => {
        put((i ? ',' : '') + JSON.stringify(key) + ':');
        if (item[key] && typeof item[key] === 'object') walk(item[key]); else put(String(canonical(item[key])));
      });
      put('}');
    }
  };
  walk(value);
  return hash.update(text).digest('hex');
}
function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
      || !Number.isFinite(Date.parse(value + 'T00:00:00Z'))
      || new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value) fail('history-date-invalid');
  return value;
}
function instant(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)
      || !/(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) fail('history-time-invalid');
  date(value.slice(0, 10));
  return new Date(value).toISOString();
}
function engineFiles() {
  // Include loaded transitive financial dependencies, rather than just wrappers.
  const visited = new Set();
  function visit(module) {
    if (!module || visited.has(module.filename)) return;
    visited.add(module.filename); module.children.forEach(visit);
  }
  ['../public/forecast', './live-plan', './provider-observe', './operating-answer']
    .forEach(name => visit(require.cache[require.resolve(name)]));
  const files = [...visited].filter(file => file.endsWith('.js')
    && [path.join(ROOT, 'public'), path.join(ROOT, 'scripts')].some(dir => within(dir, file))
    && !path.basename(file).startsWith('private-period-history'))
    .map(file => path.relative(ROOT, file).split(path.sep).join('/')).sort();
  return fingerprintFiles(files);
}
function fingerprintFiles(files) {
  if (!Array.isArray(files) || !files.length || files.some(file => typeof file !== 'string'
      || !/^(?:public|scripts)\/[a-zA-Z0-9_./-]+\.js$/.test(file)
      || !within(ROOT, path.resolve(ROOT, file)) || file.split('/').includes('..'))) fail('history-engine-version-unavailable');
  return files.map(file => ({ path: file,
    sha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, file))).digest('hex') }));
}
// Historical display may use a raw comparison only under the same exact
// engine. Reuse the capture's existing public-source attestation, not a
// new unverified environment claim or a scan of any household records.
function qualifiedEngineCommit() {
  try {
    const files = engineFiles(), names = new Set(files.map(file => file.path));
    if (!names.has('scripts/previous-budget-evidence.js')) files.push(...fingerprintFiles(['scripts/previous-budget-evidence.js']));
    return engineCommit(files);
  } catch (_) { return null; }
}
// Contents are compared, not the executable bit: the host sets that on two helper scripts, and it is no part of the engine (#2610).
function runGit(args) {
  return execFileSync('git', ['-c', 'core.fileMode=false', ...args], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}
// A local .git directory or worktree marker must resolve to this checkout.
// Without that marker, only Render's runtime metadata names the commit.
// With it, every engine file must equal HEAD, except for the host's own build
// step (onlyBuildRewrote).
function engineCommit(files) {
  let marker;
  try {
    marker = fs.lstatSync(path.join(ROOT, '.git'), { throwIfNoEntry: false });
  } catch (_) { fail('history-engine-version-unavailable'); }
  if (!marker) {
    const deployed = process.env.RENDER_GIT_COMMIT;
    if (process.env.RENDER === 'true' && /^[a-f0-9]{40}$/.test(deployed || '')) return deployed;
    fail('history-engine-version-unavailable');
  }
  try {
    const [top, commit, gitDir] = runGit(['rev-parse', '--show-toplevel', 'HEAD^{commit}', '--absolute-git-dir']).trim().split(/\r?\n/);
    if (fs.realpathSync(top) !== fs.realpathSync(ROOT) || !/^[a-f0-9]{40}$/.test(commit)) fail('history-engine-version-unavailable');
    try { runGit(['diff', '--quiet', commit, '--', ...files.map(file => file.path)]); }
    catch (error) { if (!onlyBuildRewrote(commit, gitDir, files)) throw error; }
    return commit;
  } catch (_) { fail('history-engine-version-unavailable'); }
}
// On the host the build step (scripts/minify-public.js) has rewritten
// public/*.js, so those never equal the commit. It left a list: the commit, and
// per script the committed bytes it read and the bytes it wrote. That list must
// be, to the letter, the one this commit and the bytes now on disk give: every
// committed script, no other, for an engine file with the very fingerprint this
// capture records. Everything else, and all of scripts/ (the build step itself
// is there), must equal the commit. The list is not signed: whoever can write in
// the git directory can forge it together with a script, as they can already
// move HEAD.
function onlyBuildRewrote(commit, gitDir, files) {
  if (process.env.RENDER !== 'true' || process.env.RENDER_GIT_COMMIT !== commit) return false;
  const committed = new Map(runGit(['ls-tree', '-r', '-z', commit, '--', 'public', 'scripts']).split('\0').filter(Boolean)
    .map(row => [row.slice(row.indexOf('\t') + 1), row.split(/[ \t]/)[2]]));
  if (!files.every(file => committed.has(file.path))) return false;
  const built = [...committed.keys()].filter(file => /^public\/[^/]+\.js$/.test(file));
  const onDisk = new Map(fingerprintFiles(built).map(file => [file.path, file.sha256]));
  // Read a second time: a file that changed since this capture recorded it refuses.
  if (files.some(file => onDisk.has(file.path) && onDisk.get(file.path) !== file.sha256)) return false;
  const expected = JSON.stringify({ commit, files: built.map(file => ({ path: file, source: committed.get(file), output: onDisk.get(file) })) });
  if (fs.readFileSync(path.join(gitDir, 'atlas-public-build.json'), 'utf8') !== expected) return false;
  runGit(['diff', '--quiet', commit, '--', 'scripts', ...files.map(file => file.path).filter(file => !built.includes(file))]);
  return true;
}

function isCapturedEngineCommit(candidate, commit) {
  const receipt = capturedEngineCommits.get(candidate);
  return !!receipt && receipt.commit === commit && receipt.captureId === candidate.captureId;
}
// A bill paid in pieces: a close records what was paid by the period's last day. A piece that posted later was still due then and
// changes nothing in the record. The bill keeps its whole cost, so its total and the Surplus stay the same. Bills left is what the rows
// leave, also where only the first piece has been seen (as published, while the rest of one bill is unknown).
function billsPaidByPeriodEnd(publication, period, packet) {
  const sum = rows => rows.reduce((total, tx) => total + Math.round(tx?.amount * 100), 0);
  for (const row of Array.isArray(publication.bills) ? publication.bills : []) {
    const late = publication.budgetProgress?.bills?.actual?.evidence?.filter(proof => proof.kind === 'minimum-cash-sent-after-period'
      && proof.id === row?.id && proof.date === row.date && proof.unpaid === row.planned && proof.actual === 0);
    if (row?.status === 'PAID' && late?.length === 1 && finite(row.planned)) {
      // Exact dated receipt belongs to the later period. This archive's
      // planned reserve stays and its minimum is unpaid at the cutoff.
      for (const [key, change] of [['paidBills', -row.planned], ['unconfirmedBills', row.planned]])
        if (Number.isFinite(publication[key])) publication[key] = Math.round((publication[key] + change) * 100) / 100;
      for (const key of ['cashPaymentStatus','householdPaymentStatus','issuerMinimumStatus','cashInclusionStatus',
        'cashSentOn','cashPaid','minimumConfirmationSource','householdPaymentEvidence','additionalCashRequired','minimumCoverage']) delete row[key];
      Object.assign(row, { actual: null, remaining: row.planned, movement: -row.planned,
        settlement: 'unverified', status: 'planned', glanceKind: 'still-due' });
      continue;
    }
    if (row?.status !== 'PAID' || row.minimumCoverage) continue;
    // A pending piece counts as its posted one does (OD-089); its entry stands beside that of the posted pieces.
    const pieces = (packet?.representedActuals || []).filter(entry => entry?.id === row.id && [row.date, row.scheduledDate].includes(entry.date))
      .flatMap(entry => entry.transactionIds || [entry.transactionId]).map(id => (packet.transactions || []).find(tx => tx?.id === id));
    const whole = sum(pieces), before = sum(pieces.filter(tx => tx?.date <= period.end));
    if (whole !== Math.round(row.actual * 100) || !(before > 0 && before < whole)) continue;
    const left = (whole - before) / 100;
    for (const [key, change] of [['paidBills', -left], ['unconfirmedBills', left]])
      if (Number.isFinite(publication[key])) publication[key] = Math.round((publication[key] + change) * 100) / 100;
    for (const key of ['excess', 'excessTrust', 'excessSource', 'excessReview']) delete row[key];
    Object.assign(row, { actual: before / 100, movement: -before / 100, remaining: left, status: 'still due', glanceKind: 'still-due', partlyPaidRemainder: true,
      paymentState: 'partly-paid', shortfall: left, shortfallTrust: 'calculated', shortfallSource: 'Forecast.billPaymentState' });
  }
  if (Number.isFinite(publication.remainingBills) && Number.isFinite(publication.unconfirmedBills)) publication.remainingBills = publication.unconfirmedBills;
}

function selectedPublication(advice, period, kind, asOf, packet) {
  const row = (advice.payPeriodViews || []).find(p => p.start === period.start && p.end === period.end);
  if (!row) fail('history-forecast-period-unavailable');
  const publication = safeJson(row);
  // OD-099 (Dale, 2026-12-05): a close keeps the exact Stack surplus the page published for the period, with its basis, date
  // and trust tag, because Balance After Deductions is a different figure and cannot stand in for it. Written only when
  // that surplus was published (a figure tagged calculated or estimated, not a recorded snapshot of another capture); a
  // close without it keeps no surplus. The tag is copied as published, never made stronger.
  const surplus = publication.stackSummary && publication.stackSummary.surplus;
  if (kind === 'closing' && surplus && typeof surplus.amount === 'number' && Number.isFinite(surplus.amount)
      && (surplus.trust === 'calculated' || surplus.trust === 'estimated') && surplus.basis !== 'last-recorded-snapshot') {
    publication.closeStackSurplus = { amount: surplus.amount,
      basis: typeof surplus.basis === 'string' ? surplus.basis : 'period-formula',
      asOf: /^\d{4}-\d{2}-\d{2}$/.test(surplus.asOf) ? surplus.asOf : asOf, trust: surplus.trust };
  }
  // CORE1-r4 R49 (E, TL ruling): a baseline (original, first-observed) whose Balance After Deductions was withheld (not a
  // finite number: the view was estimated or unknown when it was written) keeps the Stack surplus the page published for
  // the period, dated and tagged estimated, never calculated. Baselines are append-only and a missed close is never
  // backfilled, so without it a later page prints a dash where the household saw a dated estimate. The page already reads
  // a baseline's separate surplus as a dated estimate (recordPeriodSnapshot) and a saved close always wins over it. Kept
  // only when the surplus is a figure on a formula or posted-transfer basis (a current period's surplus names none: it is
  // the period formula, dated the capture day, as for a close above), never a recorded snapshot of another capture. (The
  // reader's missing-payday rule guards legacy balances only; this surplus already counts an overdue payday as $0.) A
  // baseline that saved a finite balance, a close, a correction, and a period with no surplus figure are saved exactly as
  // before. Baseline kinds are the page's own (forecast.js applyCapturedPeriodHistory BASELINE_KINDS).
  if (['original', 'first-observed', 'reconstructed', 'plan-amendment'].includes(kind) && !(typeof publication.balanceAfterDeductions === 'number' && Number.isFinite(publication.balanceAfterDeductions))
      && surplus && typeof surplus.amount === 'number' && Number.isFinite(surplus.amount)
      && (surplus.trust === 'calculated' || surplus.trust === 'estimated')
      && (surplus.basis == null || surplus.basis === 'period-formula' || surplus.basis === 'posted-payday-transfer')) {
    publication.closeStackSurplus = { amount: surplus.amount, basis: surplus.basis || 'period-formula',
      asOf: /^\d{4}-\d{2}-\d{2}$/.test(surplus.asOf) ? surplus.asOf : asOf, trust: 'estimated' };
  }
  // Stack Wallet's stackSummary is derived from this same period's published
  // figures (Forecast publishStackSummary), so it is not saved: the record
  // keeps exactly the fields it saved before, every earlier contentKey is
  // unchanged, and a replayed close re-derives it from its saved figures.
  delete publication.stackSummary;
  if (kind === 'closing') billsPaidByPeriodEnd(publication, period, packet);
  // Stack Wallet A3's per-bill paidState is derived from each row's own saved
  // fields (Forecast billPaidState), so it is not saved: the record keeps
  // exactly the fields it saved before, every earlier contentKey is
  // unchanged, and a replayed close re-derives it from its saved rows.
  for (const bill of Array.isArray(publication.bills) ? publication.bills : []) {
    if (bill && typeof bill === 'object') delete bill.paidState;
  }
  // CORE1-r4 R48 (A): a reviewed Lunch Money item's own bill (live-plan.js R9 B5a, id lm-recurring-<12 hex>) is named
  // from provider text, which saved history never keeps (the hosted projection refuses the whole record). Its saved row
  // keeps the bill and its money (id, date, amounts, settlement) without that name; a reprint names it "Bill". Only that
  // id shape: every plan bill keeps its owner's label, and a record without such a bill is unchanged.
  for (const bill of Array.isArray(publication.bills) ? publication.bills : []) {
    if (bill && typeof bill === 'object' && /^lm-recurring-[0-9a-f]{12}$/.test(bill.id)) delete bill.label;
  }
  // Each bill row's Stack Wallet split mark (Forecast publishStackBillParts:
  // stackBillPart, stackBillAmount, stackBillDebtId, stackBillPaymentEvidence,
  // stackBillAmountTrust, stackBillPaid) is derived from the same
  // period's split, which a saved close does not keep, so it is not saved
  // either; every earlier contentKey is unchanged.
  for (const bill of Array.isArray(publication.bills) ? publication.bills : []) {
    if (bill && typeof bill === 'object') for (const key of ['stackBillPart', 'stackBillAmount', 'stackBillDebtId', 'stackBillPaymentEvidence', 'stackBillAmountTrust', 'stackBillPaid', 'billPaymentVerified', 'billPaymentPendingTie']) delete bill[key];
  }
  // Each household budget row's reconMatchesSpent is derived from that row's
  // own saved Spent and recon rows (Forecast publishReconMatchesSpent), so it
  // is not saved either: the record keeps exactly the fields it saved before,
  // every earlier contentKey is unchanged, and a replay re-derives it.
  for (const row of Array.isArray(publication.householdBudget) ? publication.householdBudget : []) {
    if (row && typeof row === 'object') delete row.reconMatchesSpent;
  }
  return publication;
}

// The provider's delivered decimal text to whole cents, exactly: an optional minus, at most 12 integer digits, and optionally a
// point followed by one or two significant decimals and then zeros up to four places in all (Lunch Money v2 writes '12.3400').
// Anything else (a number type, a nonzero digit past the second decimal, five or more decimals, exponent notation, a plus sign,
// a bare point, too many integer digits) is null, never rounded or tolerated. Integer arithmetic only.
function exactCents(text) {
  const m = typeof text === 'string' ? /^(-?)(\d{1,12})(?:\.(\d)(\d?)0{0,2})?$/.exec(text) : null;
  if (!m) return null;
  const value = parseInt(m[2], 10) * 100 + parseInt(m[3] === undefined ? '00' : m[3] + (m[4] || '0'), 10);
  return m[1] && value !== 0 ? -value : value; // never a negative zero
}
// The raw account rows the observer normalizes (its own selection rule, restated here so the balance can be read from the
// delivered value and not from the observer's float), in the payload's order.
function rawAccountsOf(payload) {
  if (!payload || typeof payload !== 'object') return [];
  if (Array.isArray(payload.accounts) && payload.accounts.length) return payload.accounts;
  return [].concat(payload.plaid_accounts || [], payload.manual_accounts || [], payload.assets || []);
}
// The saved balances of a closing capture, read from the observer's already-published dated cash observations (the same
// ones the observation receipt's balance coverage uses). Pure selection and validation; it adds and subtracts nothing.
function periodBankBalancesFor({ period, observations, accounts: providerAccounts, rawAccounts }) {
  const edge = cutoffFor(period);
  const unavailable = reason => ({ status: 'unavailable', reason, edge, accounts: [] });
  const accounts = [], providerIds = [];
  for (const id of BANK_ACCOUNTS) {
    const matches = (Array.isArray(observations) ? observations : []).filter(o => o && o.canonical
      && o.canonical.collection === 'cash' && String(o.canonical.id) === id && o.evidenceValue != null);
    if (!matches.length) return unavailable('balance-missing');
    if (matches.length > 1) return unavailable('balance-ambiguous');
    const o = matches[0], day = o.evidenceDate || o.observedAsOf;
    if (o.unknown === true || !isDate(day)) return unavailable('balance-undated');
    if (typeof o.evidenceValue !== 'number' || !Number.isFinite(o.evidenceValue)) return unavailable('balance-missing');
    accounts.push({ id, balance: o.evidenceValue, evidenceDate: day });
    providerIds.push(o.providerAccountId == null ? null : String(o.providerAccountId));
  }
  if (accounts[0].evidenceDate !== accounts[1].evidenceDate) return unavailable('balance-dates-differ');
  // The two balances must belong to two different provider accounts, each found once in the delivered account list.
  if (providerIds.some(id => id == null || id.trim() === '') || providerIds[0] === providerIds[1]) return unavailable('balance-ambiguous');
  for (let i = 0; i < providerIds.length; i++) {
    const own = (Array.isArray(providerAccounts) ? providerAccounts : []).filter(a => a && String(a.providerAccountId) === providerIds[i]);
    const raw = (Array.isArray(rawAccounts) ? rawAccounts : []).filter(a => a && a.id != null && String(a.id) === providerIds[i]);
    if (own.length !== 1 || raw.length !== 1) return unavailable('balance-ambiguous');
    // A chequing balance that is not confirmed CAD is not stored: the archive keeps no currency to check later.
    if (String(own[0].currency == null ? '' : own[0].currency).trim().toLowerCase() !== 'cad') return unavailable('currency-unconfirmed');
    // Exact reading of the delivered balance: text by the strict rule; a number only through its shortest decimal text and the
    // same rule (so an exponent form, a long fraction or an out-of-range value is refused); anything else is not a balance.
    const delivered = raw[0].balance;
    const exact = exactCents(typeof delivered === 'number' ? String(delivered) : delivered);
    if (exact === null || exact / 100 !== accounts[i].balance) return unavailable('balance-missing');
  }
  return { status: 'saved', reason: null, edge, accounts };
}
// The dates of the two chequing balances in this reading. The live page may use a reading whose one account is a day
// behind (#1714); a close may not be saved from it while that day is still inside the period.
function chequingEvidenceDays(observations) {
  return (Array.isArray(observations) ? observations : []).filter(o => o && o.canonical && o.canonical.collection === 'cash'
    && BANK_ACCOUNTS.includes(String(o.canonical.id)) && o.evidenceValue != null)
    .map(o => o.evidenceDate || o.observedAsOf).filter(isDate);
}
function validBankBalances(c) {
  const b = c.periodBankBalances;
  const keys = value => value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).sort().join(',') : null;
  if (keys(b) !== 'accounts,edge,reason,status' || c.kind !== 'closing') return false;
  if (keys(b.edge) !== 'end,rule,tz' || b.edge.rule !== 'household-day' || b.edge.end !== c.period.end
      || b.edge.tz !== Forecast.HOUSEHOLD_TIMEZONE || !Array.isArray(b.accounts)) return false;
  if (b.status === 'unavailable') return BANK_REASONS.includes(b.reason) && b.accounts.length === 0;
  if (b.status !== 'saved' || b.reason !== null || b.accounts.length !== BANK_ACCOUNTS.length) return false;
  return b.accounts.every((row, i) => keys(row) === 'balance,evidenceDate,id' && row.id === BANK_ACCOUNTS[i]
    && typeof row.balance === 'number' && Number.isFinite(row.balance) && Math.abs(row.balance) < 1e12
    && cents(row.balance) / 100 === row.balance && isDate(row.evidenceDate))
    && b.accounts[0].evidenceDate === b.accounts[1].evidenceDate;
}

function cutoffFor(period) {
  // The period includes every household day through `end` in `tz`. The closing
  // gate opens at the next household midnight; fetch/capture clocks never
  // become the cutoff.
  return { rule: 'household-day', end: period.end, tz: Forecast.HOUSEHOLD_TIMEZONE };
}
function closingStateFor(period, fetchedAt, capturedAt, sourceCompleteness) {
  // complete-at-capture requires declared source scope complete with no
  // reasons, plus both next-household-day conditions. Every evidence,
  // coverage or publication gap stays provisional even after the date passes.
  // The existing closing-kind date gate is unchanged and separate.
  const scopeComplete = sourceCompleteness
    && sourceCompleteness.status === 'complete'
    && Array.isArray(sourceCompleteness.reasons)
    && sourceCompleteness.reasons.length === 0;
  const afterCutoff = Forecast.financialDate(fetchedAt) > period.end
    && Forecast.financialDate(capturedAt) > period.end;
  return scopeComplete && afterCutoff ? 'complete-at-capture' : 'provisional';
}
function isDate(value) {
  try { date(value); return true; } catch (_) { return false; }
}
function finite(value) { return typeof value === 'number' && Number.isFinite(value); }
// Declared evidence coverage at capture, never final household truth. Reads
// only already-published observer/Forecast fields; computes no figure.
function sourceCompletenessFor({ period, fetchedAt, transactionWindow, pendingCoverage, report, publication, kind }) {
  const reasons = new Set();
  const add = code => { if (!REASONS.includes(code)) fail('history-reason-invalid'); reasons.add(code); };
  const w = transactionWindow || {};
  const bounded = w.startDate != null && w.endDate != null;
  if (!bounded) add('transport:posted-window-absent');
  const fetchedDay = Forecast.financialDate(fetchedAt);
  if (bounded && (!isDate(w.startDate) || !isDate(w.endDate) || w.startDate > w.endDate || w.endDate > fetchedDay)) {
    add('transport:posted-window-contradictory');
  }
  if (w.complete === true && (w.hasMore === true || w.truncated === true)) add('transport:posted-window-contradictory');
  if (bounded && isDate(w.startDate) && w.startDate > period.start) add('transport:posted-window-misses-start');
  if (bounded && isDate(w.endDate) && w.endDate < period.end) add('transport:posted-window-misses-end');
  if (w.complete !== true) add('transport:posted-window-not-complete');
  if (w.hasMore === true) add('transport:posted-window-has-more');
  else if (w.hasMore !== false) add('transport:posted-window-has-more-unknown');
  if (w.truncated === true) add('transport:posted-window-truncated');
  const p = pendingCoverage || {};
  if (!(p.complete === true && p.status === 'complete' && p.basis === PENDING_BASIS)) {
    add(p.status === 'bounded-window' ? 'transport:pending-coverage-bounded-window' : 'transport:pending-coverage-unproven');
  }
  if (fetchedDay <= period.end) add('transport:source-fetched-before-cutoff');

  const observation = report && report.observationReceipt;
  if (!observation || typeof observation !== 'object') add('evidence:observation-receipt-unavailable');
  else {
    const failed = Array.isArray(observation.failClosedReasons) ? observation.failClosedReasons : [];
    const missing = observation.accountCoverage?.missingExpectedIdentities;
    if (failed.includes('expected-mapped-identity-missing') || (Array.isArray(missing) && missing.length)) add('evidence:mapped-account-missing');
    if (failed.includes('required-cash-unobserved')) add('evidence:required-cash-unobserved');
    const undated = observation.balanceCoverage?.requiredCashMissingDatedBalance;
    if (failed.includes('required-cash-balance-unproven') || (Array.isArray(undated) && undated.length)) add('evidence:balance-unproven');
  }
  const packet = report && report.currentPeriodActuals;
  if (!packet || typeof packet !== 'object') add('evidence:current-period-actuals-unavailable');
  // A return grouped with its purchase on another card: the group over two accounts has none of its own. Its members stand beside it, each with its own
  // account, and only they count. A group without money coming back, or with a member missing, is unmapped as before.
  else if (Array.isArray(packet.transactions) && packet.transactions.some(tx => tx && tx.accountRole === 'unmapped'
      && !(tx.isLedgerGroup === true && tx.groupMembersIncomplete !== true && packet.transactions.some(row => row && row !== tx && row.amount < 0 && row.parentId != null && row.parentId === tx.id)))) {
    add('evidence:unmapped-transaction-account');
  }
  const recon = report && report.obligationReconciliationReceipt;
  // A row dated after this period is the next one's (Operating Manual, month end: a bill stays in its own due period; Amendment 3.5: a
  // Savings item takes nothing off Surplus), so not being paid or marked yet leaves nothing open here. One two payments could answer does.
  const laterRows = Array.isArray(recon?.occurrences)
    ? recon.occurrences.filter(row => row?.settlement === 'unverified' && row.date > period.end).length : 0;
  // A payment two bills could claim keeps open only the periods it touches, by its own day or a due date it could pay. No such day told: refused.
  const undecidedElsewhere = Array.isArray(recon?.undecidedPayments) && recon.undecidedPayments.length > 0
    && recon.undecidedPayments.every(row => Array.isArray(row?.dates) && row.dates.length > 0
      && row.dates.every(day => isDate(day) && (day < period.start || day > period.end)));
  if (!recon || typeof recon !== 'object') add('evidence:reconciliation-receipt-unavailable');
  else if (recon.trusted !== true || (Array.isArray(recon.failClosedReasons) && recon.failClosedReasons.length)
      || recon.oneOccurrenceOneTransaction !== true || (recon.noTransactionConsumedTwice !== true && !undecidedElsewhere)
      || recon.counts?.unverified !== laterRows || recon.counts.ambiguous !== 0) {
    add('evidence:reconciliation-unresolved');
  }
  if (packet && typeof packet === 'object') {
    if (!Array.isArray(packet.cardCoverageUnconfirmed) || packet.cardCoverageUnconfirmed.length) add('evidence:card-coverage-unconfirmed');
    if (!Array.isArray(packet.currencyUnconfirmed) || packet.currencyUnconfirmed.length) add('evidence:currency-unconfirmed');
    // Retained as declared: a non-CAD or currency-less actuals row is a gap
    // in CAD evidence even when the native publication still counts it.
    if (!Array.isArray(packet.transactions) || packet.transactions.some(tx => tx
        && (typeof tx.currency !== 'string' || tx.currency.trim().toLowerCase() !== 'cad'))
      // #1715: a non-CAD row the observer held out of its one category is
      // the same CAD-evidence gap, though it is no longer in the list.
      || (Array.isArray(packet.droppedCategoryRows)
        && packet.droppedCategoryRows.some(row => row && row.reason === 'currency-unconfirmed'))) add('evidence:non-cad-transaction');
  }

  // Any row of the period that the bank still shows as pending can post elsewhere, at another amount, or vanish: a close waits for it
  // (period-open-rows.js), under an old word (below).
  if (kind === 'closing' && openIn(packet, period).length) add('evidence:reconciliation-unresolved');

  const pub = publication || {};
  if (pub.operatingPlanUnavailable === true) add('publication:operating-plan-unavailable');
  if (pub.cardCoverageUnavailable === true || pub.cardPurchaseCoverage?.status === 'unavailable') add('publication:card-coverage-unavailable');
  // A strict card estimate keeps the close provisional, under its own typed reason.
  const cardBasis = pub.cardPurchaseCoverage?.estimateBasis;
  if (Object.hasOwn(Forecast.CARD_STRICT_ESTIMATE_REASONS, cardBasis || '')) add('publication:' + cardBasis);
  const progress = pub.budgetProgress;
  if (!progress || typeof progress !== 'object') add('publication:budget-progress-unavailable');
  else {
    if (progress.currency !== 'CAD') add('publication:currency-unavailable');
    if (progress.coverage?.remainingClaim !== 'precise') add('publication:actuals-coverage-not-precise');
    for (const section of ['income', 'bills', 'household']) {
      const actual = progress[section]?.actual;
      // A native 0 is a true zero; only a missing/non-finite amount is unavailable.
      if (!actual || !finite(actual.amount)) add('publication:' + section + '-actual-unavailable');
      else if (actual.completeness !== 'complete') add('publication:' + section + '-actual-partial');
    }
  }
  if (!Array.isArray(pub.householdBudget)
      || pub.householdBudget.some(row => row && !row.informational && !finite(row.spent))) {
    add('publication:household-category-actual-unavailable');
  }
  // A close is final, so one whose Surplus the page can't show yet waits: a later reading still saves it with its figure. The word is an
  // old one on purpose: a build that meets a word it doesn't know refuses every saved record.
  if (!reasons.size && kind === 'closing' && !finite(pub.closeStackSurplus?.amount)) add('publication:budget-progress-unavailable');
  const ordered = REASONS.filter(code => reasons.has(code));
  return { status: ordered.length ? 'incomplete' : 'complete', reasons: ordered };
}
// Absent metadata (legacy v1, or any record without it) is 'unknown', never complete.
function completeness(row) {
  const c = row && row.content;
  if (!c || !H1_KEYS.every(key => Object.hasOwn(c, key))) {
    return { status: 'unknown', reasons: [], closingState: 'unknown', cutoff: null };
  }
  return { status: c.sourceCompleteness.status, reasons: c.sourceCompleteness.reasons.slice(),
    closingState: c.closingState, cutoff: { ...c.cutoff } };
}

// The monthly source Forecast reads as opts.periods is the parsed
// public/periods.json OBJECT ({ asOf, ..., periods, monthly }): the served path
// (scripts/operating-answer.js recommendOpts) and the page both give Forecast
// exactly that. Capture must hand Forecast the same object, or a stored close
// would be computed from different inputs than the page the household saw. So
// the accepted shapes are that object (non-null, not an array, with an array
// `monthly`) and, for existing callers that supply no monthly source at all,
// an EMPTY array. Anything else fails closed.
function periodsSourceValid(periods) {
  if (Array.isArray(periods)) return periods.length === 0;
  return !!periods && typeof periods === 'object' && Array.isArray(periods.monthly);
}

// `ended`: captureClosing's period, from the calendar alone. The one reading below then also says whether that is the period to save;
// if it names another one the answer is null, and nothing is captured.
function capture(input, { now = () => new Date(), unpaidAfterWaitEnds = [] } = {}, ended = null) {
  // Caller supplies already-read evidence; never accept a credential/environment.
  const clean = safeJson(input);
  if (clean && Object.hasOwn(clean, 'capturedAt')) fail('history-capture-clock-owned');
  if (!clean || !clean.data?.plan || !clean.payload || !clean.accountMap || !clean.identity || !periodsSourceValid(clean.periods)) fail('history-capture-input-invalid');
  const kind = clean.kind || 'first-observed';
  if (!KINDS.includes(kind)) fail('history-kind-invalid');
  // Runtime-owned clock; the CLI cannot backdate a reconstruction into original.
  // The function seam permits a synthetic clock in isolated tests only.
  const capturedAt = instant(now().toISOString());
  const payload = capturePayload(clean.payload);
  const fetchedAt = instant(payload.fetchedAt);
  if (fetchedAt > capturedAt) fail('history-source-time-invalid');
  // Keep the closing edge explicit. The live previous-day qualification can
  // supply a new close only when that reading is dated to this exact edge.
  const closingCycle = ['closing', 'actual-correction'].includes(kind) && clean.periodStart
    ? Forecast.spendingCycle(clean.data.plan, date(clean.periodStart)) : null;
  const evidenceInput = { data: clean.data, payload, accountMap: clean.accountMap, identity: clean.identity, periods: clean.periods,
    ...(closingCycle && closingCycle.end ? { closingDay: closingCycle.end } : {}) };
  let refreshed, normalized, asOf, forecastOptions, advice, step = 'account-map';
  try {
    Observer.assertLiveMap(clean.accountMap, { data: clean.data });
    step = 'payload';
    normalized = Observer.normalizeLunchMoneyPayload(payload);
    // A caller holding the raw 200-day history (the operator CLI) derives the
    // record exactly as live does; only the record is kept, never the rows.
    const derives = Object.hasOwn(clean.payload, 'amountHistory') && !Object.hasOwn(clean.payload, 'amountFixedDerivation');
    // Rebuild the served receipt linkage for this capture. The archive retains
    // the resulting sanitized evidence; the process-local receipt keys stay out.
    // A refresh replayed from retained evidence hands the observer the proved payer receipts that evidence carries
    // (live-plan.js: priorProofs = payload.provedPayerReceipts); the capture does the same (R48 A).
    step = 'reading';
    refreshed = Live.fromObservation({ ...evidenceInput, priorPostedBillReceipts: clean.priorPostedBillReceipts,
      ...(Object.hasOwn(payload, 'provedPayerReceipts') ? { provedPayerReceipts: payload.provedPayerReceipts } : {}),
      ...(derives ? { payload: { ...payload, amountHistory: clean.payload.amountHistory } } : {}) },
    { previousDayClosing: kind === 'closing', periodCapture: true });
    step = 'evidence';
    if (derives) payload.amountFixedDerivation = ObservationMemory.amountFixedDerivation(refreshed.report.derivedAmountFixed);
    if (derives && refreshed.report.billPieces) payload.billPieces = refreshed.report.billPieces;
    // The bill sheet's payment series is a page view, never period history:
    // a captured close keeps no per-bill payment rows (Dale, 2026-11-18).
    if (refreshed.data && refreshed.data.liveOverlay) delete refreshed.data.liveOverlay.billPaymentHistory;
    step = 'financial-date';
    asOf = date(Operating.asOfFrom(refreshed.data, {}));
  } catch (error) { captureFailed(ended && !['payload', 'evidence'].includes(step) ? 'closing-period' : kind, step, error); }
  if (ended && closedBefore(refreshed.data.plan, asOf, ended).start !== ended.start) return null;
  try {
    step = 'forecast-options';
    forecastOptions = Operating.recommendOpts(refreshed.data, {});
    // Retain the caller's existing monthly source; never borrow today's file on replay.
    forecastOptions.periods = clean.periods;
    // Only for what an earlier period already took off; a capture never reprints a saved figure (so not periodHistory).
    if (clean.earlierCloses) forecastOptions.earlierCloses = clean.earlierCloses;
    // The already-judged wait proof names only this exact ended period.
    // Existing captured forecastOptions retain it for deterministic replay.
    if (kind === 'closing' && closingCycle && Array.isArray(unpaidAfterWaitEnds)
        && unpaidAfterWaitEnds.includes(closingCycle.end)) forecastOptions.unpaidAfterWaitEnd = closingCycle.end;
    step = 'forecast';
    advice = Forecast.recommend(refreshed.data.plan, asOf, forecastOptions);
  } catch (error) { captureFailed(kind, step, error); }
  if (asOf > Forecast.financialDate(capturedAt)) fail('history-financial-date-in-future');
  const cycle = Forecast.spendingCycle(refreshed.data.plan, clean.periodStart ? date(clean.periodStart) : asOf);
  if (!cycle || (clean.periodStart && cycle.start !== clean.periodStart)) fail('history-period-invalid');
  const period = { start: date(cycle.start), end: date(cycle.end), timezone: Forecast.HOUSEHOLD_TIMEZONE };
  const publication = selectedPublication(advice, period, kind, asOf, refreshed.data.liveOverlay?.currentPeriodActuals);
  if (kind === 'original' && (asOf !== period.start
      || Forecast.financialDate(capturedAt) !== period.start
      || Forecast.financialDate(fetchedAt) !== period.start
      || refreshed.data.liveOverlay?.applied !== true || publication.operatingPlanUnavailable === true)) {
    fail('history-original-opening-unproven');
  }
  if (kind === 'reconstructed' && period.end >= Forecast.financialDate(capturedAt)) fail('history-reconstruction-period-invalid');
  // A saved close is final, so its bank evidence must be dated AFTER the period's last day. A reading still dated on
  // that day (payday morning, before the bank feed updates) can miss what posts late to it: refuse, and try again.
  if (['closing', 'actual-correction'].includes(kind)
      && (period.end >= Forecast.financialDate(capturedAt) || asOf < period.end)) fail('history-closing-date-invalid');
  if (kind === 'closing' && [asOf, ...chequingEvidenceDays(refreshed.report.observations)].some(day => day <= period.end)) {
    fail('history-closing-date-invalid');
  }
  const declaredAt = clean.declaredAt == null ? null : instant(clean.declaredAt);
  const effectiveFrom = clean.effectiveFrom == null ? null : date(clean.effectiveFrom);
  if (declaredAt && declaredAt > capturedAt) fail('history-declaration-date-invalid');
  if (kind === 'plan-amendment' && (!declaredAt || !effectiveFrom)) fail('history-amendment-provenance-required');
  if (['plan-amendment', 'actual-correction'].includes(kind)
      && (typeof clean.reason !== 'string' || !clean.reason.trim())) fail('history-revision-reason-required');
  const stablePayload = { ...payload }; delete stablePayload.fetchedAt;
  const sourceCompleteness = sourceCompletenessFor({ period, fetchedAt,
    transactionWindow: normalized.transactionWindow, pendingCoverage: normalized.pendingCoverage,
    report: refreshed.report, publication, kind });
  const files = engineFiles();
  const commit = engineCommit(files);
  const content = safeJson({
    period, kind, asOf, declaredAt, effectiveFrom,
    reason: clean.reason || null,
    planBasis: kind === 'original' ? 'first-qualified-opening-day-observation'
      : kind === 'reconstructed' ? 'current-policy-reconstruction'
      : kind === 'first-observed' ? 'first-observed-original-unavailable' : 'see-baseline-revision',
    engine: { commit, files },
    provenance: {
      provider: normalized.provider, fetchedAt,
      sourceFingerprint: digest(stablePayload), policyFingerprint: digest(clean.data.plan),
      accountMapFingerprint: digest(clean.accountMap), identityFingerprint: digest(clean.identity),
      transactionWindow: normalized.transactionWindow, pendingCoverage: normalized.pendingCoverage,
      observationReceipt: refreshed.report.observationReceipt || null,
      // The observer publishes this receipt as obligationReconciliationReceipt.
      reconciliationReceipt: refreshed.report.obligationReconciliationReceipt || null,
    },
    sourceCompleteness,
    closingState: closingStateFor(period, fetchedAt, capturedAt, sourceCompleteness),
    cutoff: cutoffFor(period),
    ...(kind === 'closing' ? { periodBankBalances: periodBankBalancesFor({ period, observations: refreshed.report.observations,
      accounts: normalized.accounts, rawAccounts: rawAccountsOf(payload) }) } : {}),
    publication,
    evidence: { input: evidenceInput, refreshedData: refreshed.data, forecastOptions },
  });
  const candidate = { schema: SCHEMA, capturedAt, content };
  candidate.captureId = digest(candidate);
  // The digest detects changes. This process-local receipt attests who set the
  // commit on the original candidate, and is deliberately absent from JSON.
  capturedEngineCommits.set(candidate, { commit, captureId: candidate.captureId });
  return candidate;
}

function dayBefore(day) {
  return new Date(Date.parse(day + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
}
function addDays(day, count) {
  return new Date(Date.parse(day + 'T00:00:00Z') + count * 86400000).toISOString().slice(0, 10);
}
// The pay period that ended before the one the bank was read in. The candidate close is judged fresh against its own closing day, as
// capture() does. Null when the pay calendar does not name one.
function endedBeforeRead(clean) {
  let step = 'account-map';
  try {
    Observer.assertLiveMap(clean.accountMap, { data: clean.data });
    step = 'pay-cycle';
    const fetchDay = Forecast.financialDate(clean.payload.fetchedAt);
    const fetchCycle = fetchDay ? Forecast.spendingCycle(clean.data.plan, fetchDay) : null;
    return fetchCycle && fetchCycle.start ? Forecast.spendingCycle(clean.data.plan, dayBefore(fetchCycle.start)) : null;
  } catch (error) { return captureFailed('closing-period', step, error); }
}
// The most recent period that has fully ended at a reading's own day: the Forecast cycle containing that day, walked back one cycle.
// earlierEndedPeriods names the ones before it.
function closedBefore(plan, asOf, ended) {
  // At the first post-rollover read the bank can still be dated inside the
  // period being closed. That is not evidence of how it ended: refuse, and let
  // a later reading of the same day, or the next day, save it.
  if (ended && asOf <= ended.end) fail('history-closing-date-invalid');
  const current = Forecast.spendingCycle(plan, asOf);
  if (!current || !current.start) fail('history-closing-period-unavailable');
  const previous = Forecast.spendingCycle(plan, dayBefore(current.start));
  if (!previous || !previous.start || !previous.end
      || previous.start >= current.start || previous.end >= current.start) {
    fail('history-closing-period-unavailable');
  }
  return { start: date(previous.start), end: date(previous.end) };
}
function latestClosedPeriod(clean, ended) {
  // Read-only pipeline head, mirroring capture(): derive the observation as-of and the period that ended before it.
  const payload = capturePayload(clean.payload);
  let refreshed, asOf, step = 'reading';
  try {
    refreshed = Live.fromObservation({ data: clean.data, payload, accountMap: clean.accountMap,
      identity: clean.identity, periods: clean.periods,
      priorPostedBillReceipts: clean.priorPostedBillReceipts,
      ...(ended && ended.end ? { closingDay: date(ended.end) } : {}) },
    { previousDayClosing: true, periodCapture: true });
    step = 'financial-date';
    asOf = date(Operating.asOfFrom(refreshed.data, {}));
  } catch (error) { captureFailed('closing-period', step, error); }
  return closedBefore(refreshed.data.plan, asOf, ended);
}
// The ended periods before `latest`, newest first, back to the earliest period the archive already knows: one from
// before the archive began is not invented. Forecast publishes six completed periods, so five can be earlier.
function earlierEndedPeriods(plan, latest, rows) {
  const known = rows.map(row => row.period.start).sort()[0];
  const periods = [];
  for (let start = latest.start; known && periods.length < 5;) {
    const cycle = Forecast.spendingCycle(plan, dayBefore(start));
    if (!cycle || !isDate(cycle.start) || !isDate(cycle.end) || cycle.end >= start || cycle.start < known) break;
    periods.push({ start: cycle.start, end: cycle.end });
    start = cycle.start;
  }
  return periods;
}
// A saved close that is not final: provisional, or dated on the period's own last day (saved before closes waited for
// later evidence). It keeps its row; one complete close may be appended after it. Takes a record's content or metadata.
function closeNotFinal(close) {
  return close.closingState === 'provisional' || (isDate(close.asOf) && close.asOf <= close.period.end);
}
// #2561: a final close an older build saved as complete without its Surplus. It stays final: one complete close may only fill in the
// missing Surplus, and only when it agrees with everything the older record holds (keepsEverySavedFigure). Takes a record's content.
function surplusMissing(content) {
  return content.kind === 'closing' && content.closingState === 'complete-at-capture' && !closeNotFinal(content)
    && !finite(content.publication?.closeStackSurplus?.amount) && paydayTransferAmount(content) === null;
}
// Left out: what says when a record was read and not what the period held, and the tag the hosted archive itself writes on a budget row.
const READING_KEYS = new Set(['label', 'timelineOffset', 'budgetProgressAsOf', 'closeStackSurplus', 'trust', 'plannedTrust']);
function keepsEverySavedFigure(older, later) {
  // The archive keeps no unplanned income row; its total is compared like any other figure.
  if (Array.isArray(older)) return Array.isArray(later) && later.filter(row => row?.otherIncome !== true).length === older.length
    && older.every(own => later.some(row => keepsEverySavedFigure(own, row)));
  if (!older || typeof older !== 'object') return older === later;
  return !!later && typeof later === 'object' && Object.keys(older).every(key => READING_KEYS.has(key) || keepsEverySavedFigure(older[key], later[key]));
}
function captureClosing(input, { now = () => new Date(), unpaidAfterWaitEnds = [] } = {}) {
  // Rollover seam (issue #818 slice 1): given an already-read private
  // observation, capture the latest closed period as a `closing` record.
  // The seam owns the closing selection — a caller-named kind or period
  // could point the record at a period that has not closed — and capture()
  // still enforces every closing gate. Callers: the operator CLI, and the
  // capture-on-refresh writer and the period-close auto-capture, each only
  // when the owner has enabled it.
  const clean = safeJson(input);
  if (clean && Object.hasOwn(clean, 'capturedAt')) fail('history-capture-clock-owned');
  if (!clean || !clean.data?.plan || !clean.payload || !clean.accountMap || !clean.identity
      || !periodsSourceValid(clean.periods)) fail('history-capture-input-invalid');
  if (Object.hasOwn(clean, 'kind') || Object.hasOwn(clean, 'periodStart')) fail('history-closing-selection-invalid');
  // One reading does both, naming the period and saving it (#2530): a reading dated after the ended period lies in the period it was
  // fetched in, so the calendar already names the only period it can close. Should it ever name another one, that one is captured.
  const ended = endedBeforeRead(clean);
  const candidate = ended && capture({ ...clean, kind: 'closing', periodStart: ended.start }, { now, unpaidAfterWaitEnds }, ended);
  return candidate || capture({ ...clean, kind: 'closing', periodStart: latestClosedPeriod(clean, ended).start }, { now, unpaidAfterWaitEnds });
}
function appendClosing({ destination, enabled = false, input, now } = {}) {
  // Idempotent rollover append: a trigger may observe the same rollover
  // repeatedly, so an existing closing record for the period is a clean
  // no-op rather than append()'s singleton conflict. Disabled by default
  // and bound by the same private-destination rules as append().
  if (enabled !== true) fail('history-capture-disabled');
  const candidate = captureClosing(input, { now });
  // The exception is a close that is not final, which a complete one completes.
  const existing = read({ destination }).find(row => row.kind === 'closing'
    && row.period.start === candidate.content.period.start
    && row.period.end === candidate.content.period.end
    && !(closeNotFinal(row) && candidate.content.closingState === 'complete-at-capture'));
  if (existing) return { status: 'already-captured', ...existing };
  return append({ destination, enabled: true, candidate });
}

function within(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}
function checkedRoot(destination) {
  if (typeof destination !== 'string' || !path.isAbsolute(destination)) fail('history-private-destination-required');
  const root = path.resolve(destination);
  let cursor = path.parse(root).root;
  for (const part of root.slice(cursor.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    if (['public', 'static', 'www', 'wwwroot', 'htdocs'].includes(part.toLowerCase())
        || fs.lstatSync(cursor).isSymbolicLink()) fail('history-destination-forbidden');
  }
  for (let parent = root; ; parent = path.dirname(parent)) {
    const marker = path.join(parent, '.git');
    // Some managed filesystems expose empty protection placeholders named .git;
    // actual repositories have contents, or a worktree gitdir file. Bare repos
    // are forbidden too. Never follow a gitdir symlink.
    if ((fs.existsSync(marker) && (!fs.lstatSync(marker).isDirectory() || fs.readdirSync(marker).length > 0))
        || (fs.existsSync(path.join(parent, 'HEAD')) && fs.existsSync(path.join(parent, 'objects')))) fail('history-destination-forbidden');
    if (parent === path.dirname(parent)) break;
  }
  const worktrees = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    .split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice(9));
  if ([ROOT, ...worktrees].some(repo => within(repo, root) || within(root, repo))) fail('history-destination-forbidden');
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory()) fail('history-private-destination-required');
  if (process.platform !== 'win32' && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid())) fail('history-destination-not-private');
  return { root, dev: stat.dev, ino: stat.ino };
}
function privateRoot(destination) {
  try { return checkedRoot(destination); }
  catch (e) { if (e.code?.startsWith('history-')) throw e; fail('history-io-failed'); }
}
function unchangedRoot(checked) {
  const now = privateRoot(checked.root);
  if (now.dev !== checked.dev || now.ino !== checked.ino) fail('history-destination-changed');
}
function syncDirectory(root) {
  const fd = fs.openSync(root, fs.constants.O_RDONLY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function readFile(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || (process.platform !== 'win32' && (stat.mode & 0o077))) fail('history-entry-not-private');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try { return JSON.parse(fs.readFileSync(fd, 'utf8')); } finally { fs.closeSync(fd); }
}
function contentKey(candidate) {
  // Fetch wall-clock alone is not a financial revision. Full evidence is hashed separately.
  const copy = safeJson(candidate.content);
  delete copy.provenance.fetchedAt;
  delete copy.provenance.observationReceipt;
  delete copy.provenance.reconciliationReceipt;
  // Derived capture-time labels: completeness follows from keyed content and
  // receipts; closingState depends on the capture clock. Excluding them keeps
  // retries idempotent and leaves every legacy v1 contentKey unchanged.
  for (const key of H1_KEYS) delete copy[key];
  // The saved bank balances follow the capture time (the provider's dated balance at the moment of this read), like the
  // derived labels above: excluded so a retry stays idempotent and every earlier contentKey is unchanged.
  delete copy.periodBankBalances;
  delete copy.evidence;
  return digest(copy);
}
function validateCandidate(candidate) {
  if (!SCHEMAS.includes(candidate?.schema) || !KINDS.includes(candidate.content?.kind)) fail('history-schema-invalid');
  instant(candidate.capturedAt);
  const c = candidate.content;
  date(c.period?.start); date(c.period?.end); date(c.asOf);
  if (c.period.timezone !== Forecast.HOUSEHOLD_TIMEZONE || c.period.end < c.period.start
      || c.publication?.start !== c.period.start || c.publication?.end !== c.period.end
      || !c.evidence?.input || !c.evidence?.refreshedData || !c.evidence?.forecastOptions
      || !/^[a-f0-9]{40}$/.test(c.engine?.commit || '')) fail('history-schema-invalid');
  if (candidate.schema === LEGACY_SCHEMA ? H1_KEYS.some(key => Object.hasOwn(c, key)) : !validH1(c)) fail('history-schema-invalid');
  if (Object.hasOwn(c, 'periodBankBalances') && (candidate.schema === LEGACY_SCHEMA || !validBankBalances(c))) fail('history-schema-invalid');
  safeJson(candidate);
  if (digest({ schema: candidate.schema, capturedAt: candidate.capturedAt, content: c }) !== candidate.captureId) fail('history-capture-integrity-failed');
}
function validH1(c) {
  const s = c.sourceCompleteness, cut = c.cutoff;
  return !!(s && ['complete', 'incomplete'].includes(s.status) && Array.isArray(s.reasons)
    && s.reasons.every(code => REASONS.includes(code))
    && s.reasons.join('\n') === REASONS.filter(code => s.reasons.includes(code)).join('\n')
    && (s.status === 'complete') === (s.reasons.length === 0)
    && CLOSING_STATES.includes(c.closingState)
    && (c.closingState !== 'complete-at-capture' || s.status === 'complete')
    && cut && Object.keys(cut).sort().join(',') === 'end,rule,tz'
    && cut.rule === 'household-day' && cut.end === c.period.end && cut.tz === Forecast.HOUSEHOLD_TIMEZONE);
}
function load(root) {
  const names = fs.readdirSync(root).filter(name => name !== '.capture.lock' && !STAGE.test(name)).sort();
  if (names.some(name => !ENTRY.test(name))) fail('history-entry-invalid');
  const rows = [];
  for (const name of names) {
    const row = readFile(path.join(root, name));
    validateCandidate(row);
    const { revisionId, ...body } = row;
    const baseline = rows.find(prior => periodKey(prior.content.period) === periodKey(row.content.period) && BASELINES.includes(prior.content.kind));
    if (digest(body) !== revisionId || name !== String(rows.length + 1).padStart(8, '0') + '-' + revisionId + '.json'
        || row.sequence !== rows.length + 1 || row.previousRevision !== (rows.at(-1)?.revisionId || null)
        || row.contentKey !== contentKey(row) || row.baselineRevision !== (baseline?.revisionId || null)) fail('history-integrity-failed');
    rows.push(row);
  }
  return rows;
}
function periodKey(period) { return period.timezone + ':' + period.start + ':' + period.end; }
function metadata(row) {
  return { schema: row.schema, revisionId: row.revisionId || null, sequence: row.sequence || null,
    captureId: row.captureId,
    period: row.content.period, kind: row.content.kind, planBasis: row.content.planBasis,
    capturedAt: row.capturedAt, asOf: row.content.asOf, previousRevision: row.previousRevision || null,
    baselineRevision: row.baselineRevision || null, engineCommit: row.content.engine.commit,
    // Status labels only; reason codes are fixed strings, never source data.
    sourceCompleteness: (({ status, reasons }) => ({ status, reasons }))(completeness(row)),
    closingState: completeness(row).closingState,
    // Only on a record with that gap; every other record is listed as before.
    ...(surplusMissing(row.content) ? { surplusMissing: true } : {}) };
}
// Storage-neutral append decision shared by every period-history backend.
// Rows need only captureId, capturedAt, contentKey, revisionId and
// content.{period,kind}; the file backend's full revisions and a sanitized
// projection both qualify. Returns a duplicate or the chain fields to append.
const PAYDAY_TRANSFER_CORRECTION = 'period-surplus-revision';
// Dale (#821 comment 7431852402, 2026-12-05): the closing transfer is dated
// on payday (period end + 1) or up to 3 days after it; a later move does not
// close the period.
const PAYDAY_TRANSFER_WINDOW_DAYS = 3;
function paydayTransferDateInWindow(transferDate, periodEnd) {
  const day = dayBefore(transferDate);
  return day >= periodEnd && day <= addDays(periodEnd, PAYDAY_TRANSFER_WINDOW_DAYS);
}
function paydayTransferAmount(content) {
  const pub = content.publication;
  if (!pub || !/^\d{4}-\d{2}-\d{2}$/.test(pub.paydayTransferDate) || !Number.isFinite(Date.parse(pub.paydayTransferDate))
      || pub.paydayTransferDate < '2026-09-01'
      || !paydayTransferDateInWindow(pub.paydayTransferDate, content.period.end) || !(pub.balanceAfterDeductions > 0)
      || !Number.isFinite(pub.balanceAfterDeductions) || pub.balanceAfterDeductionsTrust !== 'calculated') return null;
  return pub.balanceAfterDeductions;
}
function paydayCorrection(content) {
  return content.kind === 'actual-correction' && content.reason === PAYDAY_TRANSFER_CORRECTION
    && paydayTransferAmount(content) !== null;
}
// Is this correction's transfer itself proved by its reading? Forecast already publishes the date and amount only from
// two posted, paired sides within complete transaction coverage. What can still undo that proof is a read that was cut
// short, or that is visibly missing the period's rows. An unpaid bill, an open budget row or an unmatched card cannot.
const TRANSFER_UNPROVED = Object.freeze(['evidence:observation-receipt-unavailable', 'evidence:mapped-account-missing',
  'evidence:current-period-actuals-unavailable', 'publication:income-actual-unavailable']);
function paydayTransferProved(content) {
  const { reasons } = completeness({ content });
  return paydayCorrection(content) && completeness({ content }).status !== 'unknown'
    && !reasons.some(reason => reason.startsWith('transport:') || TRANSFER_UNPROVED.includes(reason));
}
function planAppend(rows, candidate) {
  const key = contentKey(candidate);
  const samePeriod = rows.filter(row => periodKey(row.content.period) === periodKey(candidate.content.period));
  if (paydayCorrection(candidate.content)) {
    // Under the store lock, compare the latest surplus revision, including a sweep
    // already on the first close. Unrelated account changes cannot create a revision.
    // A proof is the same only when its date AND amount match: a later qualified
    // observation proving an earlier transfer of the same amount is a new revision,
    // not a duplicate — cold reopen must carry the earlier date. The fetchedAt
    // guard still drops a stale replay of the same proof.
    const latest = samePeriod.filter(row => row.content.kind === 'closing' || paydayCorrection(row.content)).at(-1);
    const latestAmount = latest ? paydayTransferAmount(latest.content) : null;
    const candidateAmount = paydayTransferAmount(candidate.content);
    const sameProof = latestAmount !== null && latestAmount === candidateAmount
      && latest.content.publication?.paydayTransferDate === candidate.content.publication?.paydayTransferDate;
    if (latest && (sameProof
        || latest.content.provenance.fetchedAt >= candidate.content.provenance.fetchedAt)) {
      return { status: 'duplicate', row: latest };
    }
    // A later-only observation must not move an already-proved earlier date:
    // when the latest archived proof is dated earlier than the candidate's,
    // the candidate is not a new revision — the earlier date stands, and the
    // cold read keeps serving it. An earlier proof (direction 1) or a
    // same-day correction still appends; only a strictly later date is held.
    const latestDate = latest?.content.publication?.paydayTransferDate;
    const candidateDate = candidate.content.publication?.paydayTransferDate;
    if (latestAmount !== null && latestDate && candidateDate && candidateDate > latestDate) {
      return { status: 'duplicate', row: latest };
    }
  }
  const identicalCapture = samePeriod.find(row => row.captureId === candidate.captureId);
  if (identicalCapture) return { status: 'duplicate', row: identicalCapture };
  const kind = candidate.content.kind;
  // One complete close may follow a period's only close when that one is not final. The earlier row is never touched.
  // A payday transfer the period already proves must still be in it, dated no later.
  const closings = samePeriod.filter(row => row.content.kind === 'closing');
  const proved = samePeriod.filter(row => paydayTransferAmount(row.content) !== null).at(-1);
  // An older final close without its Surplus is only filled in, never replaced (surplusMissing); a proved transfer already is its Surplus.
  const completes = kind === 'closing' && closings.length === 1 && (closeNotFinal(closings[0].content)
      || (surplusMissing(closings[0].content) && !proved && keepsEverySavedFigure(closings[0].content.publication, candidate.content.publication)))
    && candidate.content.closingState === 'complete-at-capture' && !closeNotFinal(candidate.content)
    && (!proved || (paydayTransferAmount(candidate.content) !== null
      && candidate.content.publication.paydayTransferDate <= proved.content.publication.paydayTransferDate));
  // A regenerated capture has a new wall-clock ID. Match any retained
  // semantic revision before allowing old evidence to become the newest head.
  const semanticMatch = !completes && samePeriod.find(row => row.content.kind === kind && row.contentKey === key);
  if (semanticMatch) return { status: 'duplicate', row: semanticMatch };
  const baseline = samePeriod.find(row => BASELINES.includes(row.content.kind));
  const singleton = BASELINES.includes(kind) ? baseline : kind === 'closing' && !completes ? closings[0] : null;
  if (singleton) fail('history-original-or-closing-conflict');
  if (kind === 'plan-amendment' && !baseline) fail('history-baseline-required');
  if (kind === 'actual-correction' && !samePeriod.some(row => row.content.kind === 'closing')) fail('history-closing-required');
  if (samePeriod.at(-1)?.capturedAt > candidate.capturedAt) fail('history-capture-order-invalid');
  return { status: 'append', chain: { sequence: rows.length + 1,
    previousRevision: rows.at(-1)?.revisionId || null, baselineRevision: baseline?.revisionId || null, contentKey: key } };
}
function append({ destination, enabled = false, candidate }) {
  if (enabled !== true) fail('history-capture-disabled');
  let checked, lock, staged;
  try {
    validateCandidate(candidate);
    checked = privateRoot(destination);
    // Refuse unsupported filesystem durability before creating a revision.
    syncDirectory(checked.root);
    try { lock = fs.openSync(path.join(checked.root, '.capture.lock'), 'wx', 0o600); }
    catch (e) { if (e.code === 'EEXIST') fail('history-capture-busy'); throw e; }
    const rows = load(checked.root);
    const decision = planAppend(rows, candidate);
    if (decision.status === 'duplicate') return { status: 'duplicate', ...metadata(decision.row) };
    const body = safeJson({ ...candidate, ...decision.chain });
    const row = { ...body, revisionId: digest(body) };
    const name = String(row.sequence).padStart(8, '0') + '-' + row.revisionId + '.json';
    staged = path.join(checked.root, '.stage-' + crypto.randomBytes(16).toString('hex'));
    const fd = fs.openSync(staged, 'wx', 0o600);
    try { fs.writeFileSync(fd, canonical(row) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    unchangedRoot(checked);
    // Atomic publication without replacement. A crash leaves either no revision,
    // or one complete committed revision plus an ignorable staging hard link.
    fs.linkSync(staged, path.join(checked.root, name));
    syncDirectory(checked.root);
    fs.unlinkSync(staged); staged = null;
    syncDirectory(checked.root);
    return { status: 'appended', ...metadata(row) };
  } catch (e) {
    if (e.code?.startsWith('history-')) throw e;
    fail('history-io-failed');
  } finally {
    if (lock !== undefined) {
      try {
        fs.closeSync(lock);
        // Revalidate before cleanup; never follow a replaced destination.
        unchangedRoot(checked);
        fs.unlinkSync(path.join(checked.root, '.capture.lock'));
      } catch (_) { fail('history-cleanup-failed'); }
    }
  }
}
function read({ destination, revisionId, expectedHead }) {
  try {
    const checked = privateRoot(destination), rows = load(checked.root);
    unchangedRoot(checked);
    if (expectedHead !== undefined && (!/^[a-f0-9]{64}$/.test(expectedHead)
        || rows.at(-1)?.revisionId !== expectedHead)) fail('history-head-mismatch');
    if (revisionId === undefined) return rows.map(metadata);
    if (!/^[a-f0-9]{64}$/.test(revisionId)) fail('history-revision-invalid');
    const row = rows.find(item => item.revisionId === revisionId);
    if (!row) fail('history-revision-unavailable');
    return row; // Private in-process consumer; never a public route or log payload.
  } catch (e) { if (e.code?.startsWith('history-')) throw e; fail('history-io-failed'); }
}
function replayPublication(row) {
  validateCandidate(row);
  if (row.revisionId) {
    const { revisionId, ...body } = row;
    if (digest(body) !== revisionId) fail('history-integrity-failed');
  }
  if (digest(row.content.engine.files) !== digest(fingerprintFiles(row.content.engine.files.map(file => file.path)))) fail('history-engine-version-unavailable');
  const c = row.content;
  const actual = selectedPublication(Forecast.recommend(c.evidence.refreshedData.plan, c.asOf, c.evidence.forecastOptions), c.period, c.kind, c.asOf);
  if (digest(actual) !== digest(c.publication)) fail('history-replay-mismatch');
  return actual;
}
module.exports = { PAYDAY_TRANSFER_CORRECTION, paydayTransferAmount, paydayCorrection, paydayTransferProved, closeNotFinal, surplusMissing, earlierEndedPeriods, SCHEMA, LEGACY_SCHEMA, REASONS, KINDS, capture, captureClosing, append, appendClosing,
  read, metadata, completeness, sourceCompletenessFor, closingStateFor, replayPublication, isCapturedEngineCommit, qualifiedEngineCommit,
  // Record-contract helpers for other storage backends; no file access.
  contract: Object.freeze({ canonical, digest, safeJson, validateCandidate, planAppend, periodKey, validBankBalances, periodBankBalancesFor, exactCents }) };
