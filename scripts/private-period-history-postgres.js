'use strict';
// Hosted PostgreSQL backend for the private period-history archive.
//
// Owner decision (PR #831 comment 6694409045): the archive may live in hosted
// Postgres (Neon Free) so it survives a Render restart. It stores a SANITIZED
// PROJECTION only: period aggregates and provenance fingerprints. It never
// stores the `evidence` block, raw provider payloads, transaction-level rows,
// provider ids, merchant/payee strings, notes or tags. So it cannot replay a
// publication; it proves what was published, for which period, and when.
// Replay stays with the private file backend.
//
// Inert on import: no driver load, no environment read, no network, no DDL.
// The schema is created by the owner's explicit setup SQL in
// docs/PRIVATE_PERIOD_HISTORY.md; nothing here migrates at startup.
// Connection ownership is the shared owner in
// scripts/settlement-evidence-postgres-connection.js (profile 'period-history').
const History = require('./private-period-history');

const { canonical, digest, validateCandidate, planAppend, periodKey } = History.contract;
const ENV_NAME = 'ATLAS_PERIOD_HISTORY_DATABASE_URL';
const DEFAULT_SCHEMA = 'atlas_period_history';
const PROJECTION_SCHEMA = 'atlas-private-period-history-projection/v1';
const PICTURE_SCHEMA = 'atlas_retained_picture';
const PICTURE_MAX_BYTES = 8 * 1024 * 1024;
// Transaction-scoped advisory lock: 'ATLS' / 'PH'. Released at COMMIT/ROLLBACK
// and by PostgreSQL when the session ends, so no stale lock survives a crash.
const LOCK = [1096043603, 20552];
const BASELINES = History.KINDS.slice(0, 3);
const HEX64 = /^[a-f0-9]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const OWNED = new WeakSet();

function fail(code) { const e = new Error(code); e.code = code; OWNED.add(e); throw e; }
function owns(error) { return !!error && OWNED.has(error); }
// Re-issue the record contract's own fixed history-* codes as this module's;
// any other failure stays foreign and is mapped by the caller.
function adopt(fn) {
  try { return fn(); }
  catch (error) {
    let code; try { code = Object.getOwnPropertyDescriptor(error, 'code')?.value; } catch { code = null; }
    if (!owns(error) && error instanceof Error && typeof code === 'string' && /^history-[a-z-]+$/.test(code) && error.message === code) fail(code);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Closed projection allowlist. Every level is an exact key set: a key outside
// it fails closed. Types are pinned so no provider object can ride along.
// ---------------------------------------------------------------------------
const NUM = 'number', BOOL = 'boolean', STR = 'string', DAY = 'date', TIME = 'instant', HASH = 'hash';
const PUBLICATION = Object.freeze({
  id: STR, label: STR, rangeLabel: STR, start: DAY, end: DAY, role: STR, projected: BOOL, lookback: BOOL,
  openingKnown: BOOL, paydayBoundaryOpening: BOOL, opening: NUM, openingAsOf: DAY, openingSource: STR,
  liveCurrentBalance: NUM, currentBalance: NUM,
  incomeAdded: NUM, incomeTotal: NUM, incomeTrust: STR, available: NUM,
  totalBillsThisPeriod: NUM, paidBills: NUM, remainingBills: NUM, periodBillLoad: NUM, periodBillLoadTrust: STR,
  afterRemainingBills: NUM, afterBills: NUM, afterBillsTrust: STR,
  budgetHold: NUM, budgetHoldTrust: STR, balanceAfterDeductionsTrust: STR,
  cycleUnresolved: BOOL, operatingPlanUnavailable: BOOL,
  afterHouseholdBudget: NUM, balanceAfterDeductions: NUM, paydayTransferDate: DAY,
  predictedEndingBalance: NUM, predictedEndingBalanceIdentity: STR,
  plannedPeriodClose: NUM, plannedPeriodCloseTrust: STR,
  afterDebtRepayment: NUM, afterBigPurchases: NUM, projectedEnding: NUM,
  timelineRole: STR, timelineOffset: NUM, evidenceState: STR, budgetProgressAsOf: DAY,
});
const TERMS = Object.freeze({
  // OD-099: the exact Stack surplus a closing record saved (amount, basis, date, trust tag); absent on every earlier record.
  closeStackSurplus: { amount: NUM, basis: STR, asOf: DAY, trust: STR },
  predictedEndingBalanceTerms: { periodIncome: NUM, assignedBills: NUM, householdBudgetHold: NUM,
    savingsItemSpending: NUM, heldOutflowSpending: NUM, manualCardPaymentBeyondMinimum: NUM,
    balanceAfterDeductions: NUM, identity: STR, closes: BOOL },
  plannedPeriodCloseTerms: { opening: NUM, incomeAdded: NUM, periodBillLoad: NUM, budgetHold: NUM,
    annualSavingsNeed: NUM, earlierCardPurchaseReserve: NUM, savingsItemSpending: NUM, heldOutflowSpending: NUM,
    // Grok Bot (Plan #6; lead, 2026-11-19): grows like #1389's ROWS. An older
    // record without it reads it as absent, never 0, and its own terms close.
    manualCardPaymentBeyondMinimum: NUM,
    identity: STR, deficit: BOOL },
});
// Plan-defined rows only. Transaction-level `recon` / `pendingRecon` lists,
// payer labels and unplanned other-income items are never projected.
// householdBudget `trust` / `plannedTrust`: Forecast's own row tag, kept for
// saved-period trends. Forecast tags only a row that is not calculated, so an
// untagged row with a finite plan and no withheldReason is stored
// 'calculated'; an untagged withheld or plan-unknown row is stored
// 'unavailable'. A consumer reads the plan's trust as `plannedTrust ?? trust`,
// and also requires a finite `planned` (and a finite `spent` for an actual).
// The household hold's trust is the block-level `budgetHoldTrust`, never a row
// tag. A record saved before these fields has neither: treat it as untagged.
const ROWS = Object.freeze({
  householdBudget: { id: STR, label: STR, monthly: NUM, plannedWeekly: NUM, plannedPayday: NUM, planned: NUM,
    spent: NUM, remaining: NUM, overspend: NUM, hold: NUM, projected: BOOL, trust: STR, plannedTrust: STR },
  income: { id: STR, label: STR, kind: STR, date: DAY, planned: NUM, amount: NUM, actual: NUM, remaining: NUM,
    settlement: STR, status: STR, confidence: STR },
  bills: { id: STR, label: STR, kind: STR, date: DAY, planned: NUM, amount: NUM, actual: NUM, remaining: NUM,
    settlement: STR, status: STR, cardPaid: BOOL, confidence: STR, settlementBasis: STR },
});
const OTHER_INCOME = Object.freeze({ amount: NUM });
const PERIOD = Object.freeze({ start: DAY, end: DAY, timezone: STR });
const ENGINE = Object.freeze({ commit: STR, filesFingerprint: HASH });
const WINDOW = Object.freeze({ startDate: DAY, endDate: DAY, complete: BOOL, hasMore: BOOL, truncated: BOOL });
const PENDING = Object.freeze({ complete: BOOL, status: STR, basis: STR, hasMore: BOOL });
const PROVENANCE = Object.freeze({ provider: STR, fetchedAt: TIME, sourceFingerprint: HASH, policyFingerprint: HASH,
  accountMapFingerprint: HASH, identityFingerprint: HASH });
const CONTENT = Object.freeze({ period: 'object', kind: STR, asOf: DAY, declaredAt: TIME, effectiveFrom: DAY,
  reason: STR, planBasis: STR, engine: 'object', provenance: 'object', sourceCompleteness: 'object',
  closingState: STR, cutoff: 'object', periodBankBalances: 'object', publication: 'object' });
const RECORD = Object.freeze(['schema', 'sourceSchema', 'captureId', 'capturedAt', 'contentKey', 'content',
  'sequence', 'previousRevision', 'baselineRevision', 'revisionId']);

function scalar(value, type) {
  if (value === null) return true; // native null is retained, never turned into zero
  if (type === NUM) return typeof value === 'number' && Number.isFinite(value);
  if (type === BOOL) return typeof value === 'boolean';
  if (typeof value !== 'string' || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) return false;
  if (type === DAY) return DATE.test(value);
  if (type === TIME) return INSTANT.test(value);
  if (type === HASH) return HEX64.test(value);
  return type === STR;
}
function plain(value) { return !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype; }
function pick(source, spec) {
  // Copies only allowlisted keys that are present; types are checked by shape().
  if (!plain(source)) fail('history-projection-invalid');
  return Object.fromEntries(Object.keys(spec).filter(key => Object.hasOwn(source, key)).map(key => [key, source[key]]));
}
function shape(value, spec, { required = [] } = {}) {
  if (!plain(value)) fail('history-projection-invalid');
  for (const key of Object.keys(value)) if (!Object.hasOwn(spec, key) || !scalar(value[key], spec[key])) fail('history-projection-invalid');
  for (const key of required) if (!Object.hasOwn(value, key)) fail('history-projection-invalid');
}
function rowsShape(list, spec) {
  if (!Array.isArray(list) || list.length > 500) fail('history-projection-invalid');
  for (const row of list) shape(row, spec);
}
function publicationShape(p) {
  if (!plain(p)) fail('history-projection-invalid');
  const allowed = new Set([...Object.keys(PUBLICATION), ...Object.keys(TERMS), ...Object.keys(ROWS), 'otherIncome']);
  for (const key of Object.keys(p)) if (!allowed.has(key)) fail('history-projection-invalid');
  shape(Object.fromEntries(Object.entries(p).filter(([key]) => Object.hasOwn(PUBLICATION, key))), PUBLICATION,
    { required: ['start', 'end'] });
  for (const [key, spec] of Object.entries(TERMS)) if (Object.hasOwn(p, key) && p[key] !== null) shape(p[key], spec);
  for (const [key, spec] of Object.entries(ROWS)) if (Object.hasOwn(p, key)) rowsShape(p[key], spec);
  if (Object.hasOwn(p, 'otherIncome') && p.otherIncome !== null) shape(p.otherIncome, OTHER_INCOME);
}
function contentShape(c, legacy) {
  if (!plain(c)) fail('history-projection-invalid');
  const h1 = ['sourceCompleteness', 'closingState', 'cutoff'];
  for (const key of Object.keys(c)) if (!Object.hasOwn(CONTENT, key)) fail('history-projection-invalid');
  const required = ['period', 'kind', 'asOf', 'declaredAt', 'effectiveFrom', 'reason', 'planBasis', 'engine', 'provenance', 'publication'];
  for (const key of [...required, ...(legacy ? [] : h1)]) if (!Object.hasOwn(c, key)) fail('history-projection-invalid');
  if (legacy && h1.some(key => Object.hasOwn(c, key))) fail('history-projection-invalid');
  for (const key of ['kind', 'asOf', 'declaredAt', 'effectiveFrom', 'planBasis']) if (!scalar(c[key], CONTENT[key])) fail('history-projection-invalid');
  if (!History.KINDS.includes(c.kind) || c.asOf === null) fail('history-projection-invalid');
  if (c.reason !== null && (typeof c.reason !== 'string' || c.reason.length > 500 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(c.reason))) fail('history-projection-invalid');
  shape(c.period, PERIOD, { required: Object.keys(PERIOD) });
  shape(c.engine, ENGINE, { required: Object.keys(ENGINE) });
  if (!/^[a-f0-9]{40}$/.test(c.engine.commit)) fail('history-projection-invalid');
  const prov = c.provenance;
  if (!plain(prov)) fail('history-projection-invalid');
  for (const key of Object.keys(prov)) if (!Object.hasOwn(PROVENANCE, key) && key !== 'transactionWindow' && key !== 'pendingCoverage') fail('history-projection-invalid');
  shape(Object.fromEntries(Object.entries(prov).filter(([key]) => Object.hasOwn(PROVENANCE, key))), PROVENANCE,
    { required: Object.keys(PROVENANCE) });
  if (prov.transactionWindow !== null) shape(prov.transactionWindow, WINDOW);
  if (prov.pendingCoverage !== null) shape(prov.pendingCoverage, PENDING);
  if (!legacy) {
    const s = c.sourceCompleteness;
    if (!plain(s) || Object.keys(s).sort().join(',') !== 'reasons,status' || !Array.isArray(s.reasons)
        || !s.reasons.every(code => History.REASONS.includes(code)) || !['complete', 'incomplete'].includes(s.status)) fail('history-projection-invalid');
    if (!['provisional', 'complete-at-capture'].includes(c.closingState)) fail('history-projection-invalid');
    shape(c.cutoff, { rule: STR, end: DAY, tz: STR }, { required: ['rule', 'end', 'tz'] });
  }
  // Saved bank balances (closing records only): an exact, closed shape. A value outside it, any other key, or a balance
  // without the one shared evidence date, fails closed; legacy v1 records never carry it.
  if (Object.hasOwn(c, 'periodBankBalances') && (legacy || !History.contract.validBankBalances(c))) fail('history-projection-invalid');
  publicationShape(c.publication);
  if (c.publication.start !== c.period.start || c.publication.end !== c.period.end) fail('history-projection-invalid');
}
function recordShape(row) {
  if (!plain(row) || Object.keys(row).sort().join(',') !== RECORD.slice().sort().join(',')) fail('history-projection-invalid');
  if (row.schema !== PROJECTION_SCHEMA || ![History.SCHEMA, History.LEGACY_SCHEMA].includes(row.sourceSchema)
      || !HEX64.test(row.captureId) || !HEX64.test(row.contentKey) || !HEX64.test(row.revisionId)
      || !INSTANT.test(row.capturedAt) || !Number.isSafeInteger(row.sequence) || row.sequence < 1
      || (row.previousRevision !== null && !HEX64.test(row.previousRevision))
      || (row.baselineRevision !== null && !HEX64.test(row.baselineRevision))) fail('history-projection-invalid');
  contentShape(row.content, row.sourceSchema === History.LEGACY_SCHEMA);
}

// Backup guard behind the structural allowlist (which is the primary guard).
// Two kinds of provider text are collected from the capture's private evidence:
//  - FREE text: payees, merchants, notes, tags, account names and provider ids,
//    from transactions and their split `children`, accounts, tags and the
//    free-text/id fields of `plaid_metadata`. Any projected string value that
//    contains one fails closed.
//  - CATEGORY names: provider categories, `category_name` and Plaid category
//    arrays. These are household taxonomy words ("Bills", "Insurance") that
//    also occur inside Forecast's fixed identity strings and owner plan labels,
//    so they are checked only against label-like values, and a budget-row
//    label exactly equal to one is allowed: Forecast's fixed budget labels
//    ("Groceries", "Fuel") deliberately share that vocabulary.
// A projected value that is exactly an owner plan string is owner text, never
// a provider leak. Dates, instants and fingerprints are fixed-format.
const ACCOUNT_TEXT = ['id', 'name', 'display_name', 'institution_name', 'official_name', 'mask'];
const PROVIDER_TEXT = Object.freeze({
  transactions: ['id', 'payee', 'original_name', 'display_name', 'notes', 'display_notes', 'external_id',
    'account_id', 'plaid_account_id', 'manual_account_id', 'asset_id', 'recurring_payee', 'recurring_description', 'parent_id', 'group_id'],
  accounts: ACCOUNT_TEXT, plaid_accounts: ACCOUNT_TEXT, manual_accounts: ACCOUNT_TEXT, assets: ACCOUNT_TEXT,
  tags: ['id', 'name', 'description'],
});
const PLAID_FREE_TEXT = ['name', 'merchant_name', 'original_description', 'account_owner', 'transaction_id',
  'pending_transaction_id', 'account_id', 'check_number', 'authorized_date', 'website', 'logo_url'];
const PLAID_NESTED = { location: ['address', 'city', 'store_number'], payment_meta: ['payee', 'payer', 'reference_number', 'ppd_id'],
  counterparties: ['name', 'entity_id', 'website'] };
const LABEL_KEYS = new Set(['label', 'rangeLabel', 'reason', 'openingSource', 'provider', 'id']);
// CORE1-r4 R49b: closed fixed vocabulary. A projected value that is EXACTLY one of the words the capture itself writes for
// that key (a trust tag, basis, kind, state, settlement, status, reason code, the fixed timezone/provider/identity words) is
// code vocabulary, not provider text, so it is not compared with provider text: a payee, note, tag or account name that
// happens to be a piece of such a word ("Ted" in "calculated", "Mate" in "estimated", "Lunch" in "lunchmoney") no longer
// refuses the whole record. Any other value under these keys, and every value under any other key, is scanned as before.
// The list is explicit and closed; a new word stays scanned until it is added here.
const FIXED_VOCABULARY = (() => {
  const words = list => Object.freeze(new Set(list.map(word => word.toLowerCase())));
  const TRUST = words(['calculated', 'estimated', 'unavailable', 'unknown']);
  const HOUSEHOLD_TZ = words(['America/Vancouver']);
  const IDENTITY = words(['balance-after-deductions', 'predicted-ending-balance',
    'opening-plus-income-minus-bills-budget-and-annual-savings',
    'opening-plus-income-minus-bills-budget-and-annual-savings-and-card-repayment-adjustment',
    'opening-plus-income-minus-bills-budget-annual-savings-and-earlier-card-purchase-reserve']);
  return Object.freeze(Object.assign(Object.create(null), {
    trust: TRUST, plannedTrust: TRUST, incomeTrust: TRUST, periodBillLoadTrust: TRUST, afterBillsTrust: TRUST,
    budgetHoldTrust: TRUST, balanceAfterDeductionsTrust: TRUST, plannedPeriodCloseTrust: TRUST,
    basis: words(['period-formula', 'posted-payday-transfer', 'is_pending-unbounded']),
    kind: words([...History.KINDS, 'income', 'bill', 'obligation']),
    closingState: words(['complete-at-capture', 'provisional']),
    planBasis: words(['first-qualified-opening-day-observation', 'current-policy-reconstruction',
      'first-observed-original-unavailable', 'see-baseline-revision']),
    reasons: words(History.REASONS),
    reason: words([History.PAYDAY_TRANSFER_CORRECTION, 'balance-missing', 'balance-undated', 'balance-ambiguous', 'balance-dates-differ',
      'currency-unconfirmed']),
    settlement: words(['estimated', 'not-relied-upon', 'opening', 'received-at-source', 'relied-upon', 'represented', 'unverified', 'upcoming']),
    settlementBasis: words(['schedule-trust-on-due']),
    status: words(['arriving', 'complete', 'estimated', 'in opening', 'incomplete', 'PAID', 'pending', 'planned', 'received', 'relied-upon', 'saved',
      'still due', 'to confirm', 'unavailable', 'unconfirmed', 'unresolved']),
    confidence: words(['confirmed', 'estimated']),
    evidenceState: words(['historical', 'live']), role: words(['active', 'lookback']), timelineRole: words(['current', 'past']),
    rule: words(['household-day']), timezone: HOUSEHOLD_TZ, tz: HOUSEHOLD_TZ, provider: words(['lunchmoney']),
    openingSource: words(['cutover-opening', 'cutover-walk', 'dated-opening', 'payday-morning', 'snapshot']),
    identity: IDENTITY, predictedEndingBalanceIdentity: IDENTITY,
    // The headings Forecast prints itself (public/forecast.js). A ledger category called "Other", "Pay" or "Eat" is a piece
    // of one and refused every save.
    label: words(['This Pay Period', 'Next Pay Period', 'Previous Pay Period', 'Other spending', 'Other spending · subtotal']),
    id: words(['this-pay-period', 'next-pay-period', 'other-spending']),
  }));
})();
// Forecast's fixed budget-row labels (DEFAULT_VIEW_BUDGET_LABELS), on a budget row only.
const BUDGET_LABELS = new Set(['groceries', 'fuel', 'dog food', 'eating out', 'household', 'dale guilt-free spending',
  'amanda guilt-free spending', 'other spend', 'shopping']);
// A calendar range Forecast prints ("Oct 9–Oct 22"), and a past period's id ("past:2026-10-09").
const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)';
const RANGE = new RegExp('^' + MONTH + ' \\d{1,2}–' + MONTH + ' \\d{1,2}$');
const PAST_ID = /^past:\d{4}-\d{2}-\d{2}$/;
// The id Atlas itself makes for a reviewed Lunch Money item's bill (provider-observe recurringItemBillsFrom): a fixed word and
// 12 hex of a one-way digest, never provider text. A payee, note, tag or account that is a piece of "recurring", or a number that is
// a piece of the hex, refused every save of that period. Only this exact form, as written (not lowercased), only as a row's id: any
// other id, and the same text anywhere else, is scanned as before.
const OWN_RECURRING_ID = /^lm-recurring-[0-9a-f]{12}$/;
// The name Forecast gives the planned close's terms (forecast-period-waterfall.js): a fixed start, then its deductions, each at
// most once and in this order; the second form is its shorter spelling of a name over 200 characters.
const CLOSE_IDENTITY = new RegExp('^opening-plus-income-minus-bills-budget-(?:annual-savings-and-earlier-card-purchase-reserve|and-annual-savings)'
  + '(?:-and-posted-card-payments)?(?:-plus-released-card-minimum)?(?:-and-savings-item-spending)?(?:-and-held-outflow-spending)?'
  + '(?:-and-manual-card-payment-beyond-minimum)?(?:-and-card-repayment-adjustment)?(?:-and-posted-savings-transfer)?$');
const SHORT_CLOSE_IDENTITY = new RegExp('^opening\\+income-bills-budget-(?:annual-savings-and-prior-card-reserve|and-annual-savings)'
  + '(?:-and-posted-card-payments)?(?:\\+released-minimum)?(?:-and-savings-item-spending)?(?:-and-held-outflows)?'
  + '(?:-and-extra-card-payment)?(?:-and-card-repayment-adjustment)?(?:-and-posted-savings-transfer)?$');
const fixedVocabulary = ({ key, budgetRow, text, written }) => typeof key === 'string' && (!!FIXED_VOCABULARY[key] && FIXED_VOCABULARY[key].has(text)
  || key === 'label' && budgetRow && BUDGET_LABELS.has(text) || key === 'id' && budgetRow && text === 'shopping'
  || (key === 'rangeLabel' || key === 'label') && !budgetRow && RANGE.test(text) || key === 'id' && !budgetRow && PAST_ID.test(text)
  || key === 'id' && !budgetRow && OWN_RECURRING_ID.test(written)
  || key === 'identity' && (CLOSE_IDENTITY.test(text) || SHORT_CLOSE_IDENTITY.test(text)));
function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach(item => strings(item, out));
  else if (value && typeof value === 'object') Object.values(value).forEach(item => strings(item, out));
  return out;
}
// Projected string values with their key, whether they sit on a budget row, and as they are written.
function projectedValues(value, key = null, budgetRow = false, out = []) {
  if (typeof value === 'string') out.push({ key, budgetRow, text: value.toLowerCase(), written: value });
  else if (Array.isArray(value)) value.forEach(item => projectedValues(item, key, budgetRow, out));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value))
    projectedValues(v, k, budgetRow || key === 'householdBudget', out);
  return out;
}
function providerText(candidate) {
  const input = candidate.content.evidence?.input || {};
  const payload = input.payload || {};
  const free = new Set(), categories = new Set();
  const add = (set, value) => {
    const text = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
    if (typeof text === 'string' && text.trim().length >= 3) set.add(text.trim().toLowerCase());
  };
  const rows = name => (Array.isArray(payload[name]) ? payload[name] : []).filter(row => row && typeof row === 'object');
  const transaction = row => {
    for (const key of PROVIDER_TEXT.transactions) add(free, row[key]);
    for (const tag of Array.isArray(row.tags) ? row.tags : []) add(free, typeof tag === 'string' ? tag : tag?.name);
    add(categories, row.category_name); add(categories, row.category_group_name);
    const meta = row.plaid_metadata;
    if (meta && typeof meta === 'object') {
      for (const key of PLAID_FREE_TEXT) add(free, meta[key]);
      for (const [key, fields] of Object.entries(PLAID_NESTED))
        for (const item of [meta[key]].flat()) if (item && typeof item === 'object') for (const field of fields) add(free, item[field]);
      for (const name of [meta.category].flat()) add(categories, name);
    }
    for (const child of Array.isArray(row.children) ? row.children : []) if (child && typeof child === 'object') transaction(child);
  };
  rows('transactions').forEach(transaction);
  for (const name of ['accounts', 'plaid_accounts', 'manual_accounts', 'assets', 'tags'])
    for (const row of rows(name)) for (const key of PROVIDER_TEXT[name]) add(free, row[key]);
  const category = row => {
    add(categories, row.name); add(categories, row.group_name);
    for (const child of Array.isArray(row.children) ? row.children : []) if (child && typeof child === 'object') category(child);
  };
  rows('categories').forEach(category);
  return { free: [...free], categories: [...categories] };
}
function providerTextLeaks(candidate, content) {
  const plan = new Set(strings(candidate.content.evidence?.input?.data?.plan).map(text => text.trim().toLowerCase()));
  // project() already validated the digest. Omit only this exact field when
  // the capture that produced the candidate vouches for its commit.
  const { commit, ...engine } = content.engine;
  const scanned = History.isCapturedEngineCommit(candidate, commit) ? { ...content, engine } : content;
  const values = projectedValues(scanned).filter(({ key, budgetRow, text, written }) => !HEX64.test(text) && !DATE.test(text)
    && !/^\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}(?:\.\d{3})?z$/.test(text) && !plan.has(text.trim())
    && !fixedVocabulary({ key, budgetRow, text, written })); // CORE1-r4 R49b: the closed fixed vocabulary above
  // Provider text identical to an owner plan string is owner vocabulary.
  const own = list => list.filter(value => !plan.has(value));
  const found = providerText(candidate), free = own(found.free), categories = own(found.categories);
  return values.some(({ key, budgetRow, text }) => free.some(value => text.includes(value))
    || (LABEL_KEYS.has(key) && categories.some(value => text.includes(value) && !(budgetRow && key === 'label' && text.trim() === value))));
}

function project(candidate) {
  adopt(() => validateCandidate(candidate));
  const c = candidate.content, legacy = candidate.schema === History.LEGACY_SCHEMA;
  const p = c.publication;
  const publication = pick(p, PUBLICATION);
  for (const key of Object.keys(TERMS)) if (Object.hasOwn(p, key)) publication[key] = p[key] === null ? null : pick(p[key], TERMS[key]);
  for (const [key, spec] of Object.entries(ROWS)) {
    if (!Object.hasOwn(p, key)) continue;
    if (!Array.isArray(p[key])) fail('history-projection-invalid');
    // Unplanned other-income items can carry provider text; only plan rows stay.
    publication[key] = p[key].filter(row => !(key === 'income' && row?.otherIncome === true)).map(row => pick(row, spec));
    // A budget row keeps its trust tag (see ROWS). An untagged row is stored
    // 'calculated' only when its plan is a finite number and it carries no
    // withheldReason (Forecast's calculated default); otherwise 'unavailable'.
    if (key === 'householdBudget') publication[key].forEach((row, i) => {
      if (Object.hasOwn(row, 'trust')) return;
      const source = p[key][i];
      const planKnown = typeof source.planned === 'number' && Number.isFinite(source.planned);
      row.trust = planKnown && source.withheldReason == null ? 'calculated' : 'unavailable';
    });
  }
  if (Object.hasOwn(p, 'otherIncome')) publication.otherIncome = p.otherIncome === null ? null : pick(p.otherIncome, OTHER_INCOME);
  const prov = c.provenance;
  const content = {
    period: pick(c.period, PERIOD), kind: c.kind, asOf: c.asOf, declaredAt: c.declaredAt, effectiveFrom: c.effectiveFrom,
    reason: c.reason, planBasis: c.planBasis,
    engine: { commit: c.engine.commit, filesFingerprint: digest(c.engine.files) },
    provenance: { ...pick(prov, PROVENANCE),
      transactionWindow: prov.transactionWindow == null ? null : pick(prov.transactionWindow, WINDOW),
      pendingCoverage: prov.pendingCoverage == null ? null : pick(prov.pendingCoverage, PENDING) },
    ...(legacy ? {} : { sourceCompleteness: { status: c.sourceCompleteness.status, reasons: c.sourceCompleteness.reasons.slice() },
      closingState: c.closingState, cutoff: { ...c.cutoff } }),
    // Rebuilt field by field from the validated block, never copied by reference.
    ...(Object.hasOwn(c, 'periodBankBalances') ? { periodBankBalances: { status: c.periodBankBalances.status,
      reason: c.periodBankBalances.reason, edge: { rule: c.periodBankBalances.edge.rule, end: c.periodBankBalances.edge.end,
        tz: c.periodBankBalances.edge.tz },
      accounts: c.periodBankBalances.accounts.map(row => ({ id: row.id, balance: row.balance, evidenceDate: row.evidenceDate })) } } : {}),
    publication,
  };
  contentShape(content, legacy);
  // Compare provider text with projected string VALUES only, never keys.
  if (providerTextLeaks(candidate, content)) fail('history-projection-provider-text');
  return { schema: PROJECTION_SCHEMA, sourceSchema: candidate.schema, captureId: candidate.captureId,
    capturedAt: candidate.capturedAt, content };
}

// ---------------------------------------------------------------------------
// Store over one injected, already-verified session (query(text, values)).
// ---------------------------------------------------------------------------
function ident(schema) {
  if (typeof schema !== 'string' || !/^[a-z_][a-z0-9_]{0,62}$/.test(schema) || schema.startsWith('pg_')) fail('history-store-config-invalid');
  return '"' + schema + '"';
}
function sqlState(error) {
  try { return error?.diagnostic?.code ?? Object.getOwnPropertyDescriptor(error, 'code')?.value ?? null; } catch { return null; }
}
function verify(result) {
  if (!result || result.command !== 'SELECT' || !Array.isArray(result.rows)) fail('history-io-failed');
  const rows = [], baselines = new Map();
  for (const stored of result.rows) {
    let row;
    if (!stored || typeof stored.record !== 'string') fail('history-integrity-failed');
    try { row = JSON.parse(stored.record); } catch { fail('history-integrity-failed'); }
    recordShape(row);
    const { revisionId, ...body } = row;
    // Keep the first verified baseline for each exact period, as the previous first-match read did.
    const key = periodKey(row.content.period), baseline = baselines.get(key);
    // Byte-exact canonical text, recomputed hash, and an unbroken chain.
    if (canonical(row) !== stored.record || digest(body) !== revisionId || stored.revision_id !== revisionId
        || Number(stored.sequence) !== row.sequence || row.sequence !== rows.length + 1
        || row.previousRevision !== (rows.at(-1)?.revisionId || null)
        || row.baselineRevision !== (baseline?.revisionId || null)) fail('history-integrity-failed');
    rows.push(row);
    if (BASELINES.includes(row.content.kind) && !baselines.has(key)) baselines.set(key, row);
  }
  return rows;
}

function createPeriodHistoryPostgresStore({ client, schema = DEFAULT_SCHEMA, claims = false } = {}) {
  if (!client || typeof client.query !== 'function') fail('history-store-config-invalid');
  const table = ident(schema) + '.revisions';
  const SELECT_ALL = 'SELECT sequence, revision_id, record FROM ' + table + ' ORDER BY sequence';
  const INSERT = 'INSERT INTO ' + table + ' (sequence, revision_id, record) VALUES ($1, $2, $3)';
  async function q(text, values = []) { return client.query(text, values); }
  // One session: every whole operation (BEGIN..COMMIT, or a read) runs alone,
  // in call order, so concurrent callers never interleave a transaction.
  let tail = Promise.resolve();
  const serial = fn => (...args) => { const run = tail.then(() => fn(...args)); tail = run.catch(() => {}); return run; };
  async function append({ enabled = false, candidate } = {}) {
    if (enabled !== true) fail('history-capture-disabled');
    const base = project(candidate); // validates the full candidate first
    let open = false, inserted = false;
    try {
      await q('BEGIN'); open = true;
      const lock = await q('SELECT pg_catalog.pg_try_advisory_xact_lock($1::integer, $2::integer) AS locked', LOCK);
      if (lock?.rows?.[0]?.locked !== true) fail('history-capture-busy');
      const rows = verify(await q(SELECT_ALL));
      const decision = adopt(() => planAppend(rows, candidate));
      if (decision.status === 'duplicate') {
        await q('ROLLBACK'); open = false;
        return { status: 'duplicate', ...History.metadata(decision.row) };
      }
      const body = { ...base, ...decision.chain };
      const row = { ...body, revisionId: digest(body) };
      recordShape(row);
      inserted = true;
      await q(INSERT, [row.sequence, row.revisionId, canonical(row)]);
      await q('COMMIT'); open = false;
      return { status: 'appended', ...History.metadata(row) };
    } catch (error) {
      if (open) { try { await q('ROLLBACK'); } catch { /* session is retired by its owner */ } }
      if (owns(error)) throw error;
      if (sqlState(error) === '23505') fail('history-capture-busy');
      // Once the INSERT was sent, commit is unknown: inspect or retry; a
      // retry of the same candidate returns the committed revision.
      fail(inserted ? 'history-commit-uncertain' : 'history-io-failed');
    }
  }
  // `withRecords`: each listed row also carries its `record`, from this same one checked reading of the whole archive.
  async function read({ revisionId, expectedHead, withRecords = false } = {}) {
    let rows;
    try { rows = verify(await q(SELECT_ALL)); }
    catch (error) { if (owns(error)) throw error; fail('history-io-failed'); }
    if (expectedHead !== undefined && (!HEX64.test(expectedHead || '') || rows.at(-1)?.revisionId !== expectedHead)) fail('history-head-mismatch');
    if (revisionId === undefined) return rows.map(row => withRecords === true ? { ...History.metadata(row), record: row } : History.metadata(row));
    if (!HEX64.test(revisionId || '')) fail('history-revision-invalid');
    const row = rows.find(item => item.revisionId === revisionId);
    if (!row) fail('history-revision-unavailable');
    return row;
  }
  // Owner-approved capture-window claim (#821 6822615033): one row per
  // automatic-capture window, holding only the period and window instants. It
  // is atomic across every server instance (primary key), needs INSERT only,
  // and returns whether THIS call made the claim. Never touches `revisions`.
  const CLAIM = 'INSERT INTO ' + ident(schema) + '.capture_window_claims (period_start, period_end, window_start)'
    + ' VALUES ($1, $2, $3) ON CONFLICT DO NOTHING';
  const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  async function claimWindow({ periodStart, periodEnd, windowStart } = {}) {
    if (claims !== true) fail('history-claims-unavailable');
    if (!day(periodStart) || !day(periodEnd) || periodEnd < periodStart
      || typeof windowStart !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(windowStart)
      || Number.isNaN(Date.parse(windowStart))) fail('history-claim-invalid');
    const result = await q(CLAIM, [periodStart, periodEnd, windowStart]);
    if (!result || result.command !== 'INSERT' || ![0, 1].includes(result.rowCount)) fail('history-store-unavailable');
    return result.rowCount === 1;
  }
  // Retained picture (owner decision, Dale, 2026-12-01, #821 7315017025): ONE row in its own schema, holding the
  // last good retained page picture so a restart or deploy does not blank the totals. The schema and table names are
  // fixed (never configurable), every statement is parameterised, and the role needs SELECT, INSERT and UPDATE on that
  // one table only. The write never replaces a newer saved picture (the WHERE guard), so two instances cannot move it
  // backwards. Nothing here reads or writes `revisions`.
  const PICTURE = '"' + PICTURE_SCHEMA + '".picture';
  async function readPicture() {
    let result;
    try { result = await q('SELECT record FROM ' + PICTURE + ' WHERE slot = 1'); }
    catch (error) { if (owns(error)) throw error; fail('history-io-failed'); }
    const rows = result && Array.isArray(result.rows) ? result.rows : null;
    if (!rows || rows.length > 1) fail('history-io-failed');
    if (!rows.length) return null;
    return typeof rows[0]?.record === 'string' ? rows[0].record : fail('history-io-failed');
  }
  async function writePicture({ checkedAt, record, before } = {}) {
    if (typeof record !== 'string' || !record.length || Buffer.byteLength(record, 'utf8') > PICTURE_MAX_BYTES
      || typeof checkedAt !== 'string' || !INSTANT.test(checkedAt) || Number.isNaN(Date.parse(checkedAt))
      || before !== undefined && (typeof before !== 'string' || !before.length || Buffer.byteLength(before, 'utf8') > PICTURE_MAX_BYTES)) fail('history-picture-invalid');
    let result;
    try {
      // A proved late historical row can extend the record without refreshing
      // its active picture. Exact prior text and date are both required; a
      // concurrent newer clear picture or competing historical write wins.
      result = before === undefined
        ? await q('INSERT INTO ' + PICTURE + ' (slot, checked_at, record) VALUES (1, $1::timestamptz, $2)'
          + ' ON CONFLICT (slot) DO UPDATE SET checked_at = EXCLUDED.checked_at, record = EXCLUDED.record'
          + ' WHERE ' + PICTURE + '.checked_at < EXCLUDED.checked_at', [checkedAt, record])
        : await q('UPDATE ' + PICTURE + ' SET record = $2 WHERE slot = 1 AND checked_at = $1::timestamptz AND record = $3',
          [checkedAt, record, before]);
    } catch (error) { if (owns(error)) throw error; fail('history-io-failed'); }
    if (!result || result.command !== (before === undefined ? 'INSERT' : 'UPDATE') || ![0, 1].includes(result.rowCount)) fail('history-io-failed');
    return result.rowCount === 1 ? 'written' : 'kept-newer';
  }
  // Separate scalar display table. Never exposed through the archive/picture handles.
  const DISPLAY = '"atlas_retained_picture".last_display';
  async function checkDisplayShape() {
    const result = await q(`SELECT c.relkind AS kind, c.relpersistence AS persistence, c.relrowsecurity AS rls,
      a.attname AS name, pg_catalog.format_type(a.atttypid,a.atttypmod) AS type, a.attnotnull AS required,
      (SELECT count(*)::int FROM pg_catalog.pg_constraint k WHERE k.conrelid=c.oid AND k.contype='p'
        AND k.conkey=ARRAY[1::smallint]) AS pk
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
      WHERE n.nspname='atlas_retained_picture' AND c.relname='last_display' AND a.attnum>0 AND NOT a.attisdropped
      ORDER BY a.attnum`);
    const expected = [['slot','smallint'],['checked_at','timestamp with time zone'],['record','text']];
    if (!Array.isArray(result?.rows) || result.rows.length !== expected.length
      || !result.rows.every((row,i) => row.kind === 'r' && row.persistence === 'p' && row.rls === false && row.required === true && row.pk === 1
        && row.name === expected[i][0] && row.type === expected[i][1])) fail('history-io-failed');
  }
  async function readDisplay() {
    await checkDisplayShape();
    const found = await q('SELECT slot, record FROM ' + DISPLAY + ' ORDER BY slot LIMIT 2');
    if (!Array.isArray(found?.rows) || found.rows.length > 1) fail('history-io-failed');
    return found.rows.length ? (found.rows[0].slot === 1 && typeof found.rows[0].record === 'string' ? found.rows[0].record : fail('history-io-failed')) : null;
  }
  async function writeDisplay({checkedAt, record} = {}) {
    const now = Date.now();
    if (typeof record !== 'string' || !record.length || Buffer.byteLength(record) > 4096
      || typeof checkedAt !== 'string' || !INSTANT.test(checkedAt) || !Number.isFinite(Date.parse(checkedAt)) || Date.parse(checkedAt) > now) fail('history-picture-invalid');
    await checkDisplayShape();
    const result = await q('INSERT INTO ' + DISPLAY + ' (slot, checked_at, record) VALUES (1, $1::timestamptz, $2)'
      + ' ON CONFLICT (slot) DO UPDATE SET checked_at = EXCLUDED.checked_at, record = EXCLUDED.record'
      + ' WHERE ' + DISPLAY + '.checked_at < EXCLUDED.checked_at OR ' + DISPLAY + '.checked_at > $3::timestamptz',
      [checkedAt, record, new Date(now).toISOString()]);
    if (!result || result.command !== 'INSERT' || ![0, 1].includes(result.rowCount)) fail('history-io-failed');
    return result.rowCount === 1 ? 'written' : 'kept-newer';
  }
  return Object.freeze({ append: serial(append), read: serial(read), claimWindow: serial(claimWindow),
    readPicture: serial(readPicture), writePicture: serial(writePicture), readDisplay: serial(readDisplay), writeDisplay: serial(writeDisplay), owns });
}

// ---------------------------------------------------------------------------
// Render environment -> verified connection config. Errors are code-only and
// never echo the value, its host, user or password.
// ---------------------------------------------------------------------------
function parseDatabaseUrl(value) {
  if (value === undefined || value === null || value === '') fail('history-store-unconfigured');
  if (typeof value !== 'string' || value.length > 2048) fail('history-store-config-invalid');
  let url;
  try { url = new URL(value); } catch { fail('history-store-config-invalid'); }
  let user, password;
  try { user = decodeURIComponent(url.username); password = decodeURIComponent(url.password); }
  catch { fail('history-store-config-invalid'); }
  const params = [...url.searchParams.entries()];
  const database = url.pathname.replace(/^\//, '');
  const host = url.hostname.toLowerCase();
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hash || !host || !user || !password
      || host.includes('-pooler') || /^[\d.]+$/.test(host) || host.startsWith('[')
      || !/^[a-z_][a-z0-9_]{0,62}$/.test(database)) fail('history-store-config-invalid');
  // verify-full only: certificate chain AND hostname. Anything weaker, or any
  // other parameter, is refused rather than ignored.
  if (params.length !== 1 || params[0][0] !== 'sslmode' || params[0][1] !== 'verify-full') fail('history-store-tls-required');
  const port = url.port === '' ? 5432 : Number(url.port);
  return { host, port, database, user, password, ssl: { rejectUnauthorized: true, servername: host } };
}

async function connectOwner({ env, Client, schema, lastDisplay = false }) {
  const config = parseDatabaseUrl(env[ENV_NAME]);
  ident(schema);
  // Lazy: the shared connection owner imports this module for its adapter.
  const { createSettlementEvidencePostgresConnection } = require('./settlement-evidence-postgres-connection');
  let owner;
  try {
    owner = await createSettlementEvidencePostgresConnection({ profile: 'period-history',
      Client: Client || require('pg').Client, config, schema, ...(lastDisplay ? { lastDisplay: true } : {}) });
  } catch (error) {
    const e = new Error('history-store-unavailable'); e.code = 'history-store-unavailable';
    // Sanitized stage/category/SQLSTATE from the owner; never driver text.
    e.diagnostic = error?.diagnostic ? Object.freeze({ ...error.diagnostic }) : null;
    OWNED.add(e); throw e;
  }
  const wrap = fn => async (...args) => {
    try { return await fn(...args); }
    catch (error) {
      if (owns(error)) throw error;
      const e = new Error('history-store-unavailable'); e.code = 'history-store-unavailable';
      e.diagnostic = error?.diagnostic ? Object.freeze({ ...error.diagnostic }) : null;
      OWNED.add(e); throw e;
    }
  };
  return { owner, wrap };
}

// The append-only archive handle. It exposes only the archive operations; the saved picture has its own handle below.
async function openPeriodHistoryPostgres({ env = process.env, Client, schema = DEFAULT_SCHEMA } = {}) {
  const { owner, wrap } = await connectOwner({ env, Client, schema });
  return Object.freeze({ append: wrap(owner.periodHistory.append), read: wrap(owner.periodHistory.read),
    claimWindow: wrap(owner.periodHistory.claimWindow),
    retire: owner.retire, status: owner.status, onLoss: owner.onLoss });
}

// The saved last good picture's own handle (#821 7315017025): the same approved connection owner, role and secret, but a
// separate interface, so the archive handle above stays append-only. It reaches one table in its own schema.
async function openRetainedPicturePostgres({ env = process.env, Client, schema = DEFAULT_SCHEMA } = {}) {
  const { owner, wrap } = await connectOwner({ env, Client, schema });
  return Object.freeze({ readPicture: wrap(owner.retainedPicture.read), writePicture: wrap(owner.retainedPicture.write),
    retire: owner.retire, status: owner.status, onLoss: owner.onLoss });
}

async function openLastDisplayPostgres({ env = process.env, Client, schema = DEFAULT_SCHEMA } = {}) {
  const { owner, wrap } = await connectOwner({ env, Client, schema, lastDisplay: true });
  return Object.freeze({ readDisplay: wrap(owner.lastDisplay.read), writeDisplay: wrap(owner.lastDisplay.write), retire: owner.retire });
}

module.exports = { openLastDisplayPostgres, openRetainedPicturePostgres, ENV_NAME, DEFAULT_SCHEMA, PICTURE_SCHEMA, PICTURE_MAX_BYTES, PROJECTION_SCHEMA, project, createPeriodHistoryPostgresStore,
  parseDatabaseUrl, openPeriodHistoryPostgres, owns };
