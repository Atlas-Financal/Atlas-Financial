'use strict';
// LANE-F item F3 (TL ruling D1 22:00 PT extended; Ember finding F-R1): a once bill whose identity rule carries settlesWhen
// (amount-at-least, exact-scheduled-amount) must not settle on the payee name alone either. Invented data only; production observer.
// HAND VALUES from the rule text, not from the function under test: provider-observe.js:3837-3841 (a merchant match settles an
// ordinary bill only with history, amount and timing; timing alone never proves payment), :5644-5646 owner rule 2 (a name alone never
// settles), owner rule 3 (two days, OFF_DUE_BILL_DAYS), Rule 17 (a note or link wins), AMENDMENTS-EXPORT.md:75-76 (never high; unsorted in Other).
// Same hand rule as test-admission-f-once-bill.js: a once bill has no history, so it settles on payee AND amount AND account AND a date
// within two days, or on an explicit ledger link. A two-leg-sum rule needs two legs; a single debit settles nothing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const O = require('../scripts/provider-observe');
const F = require('../public/forecast');
const identity = JSON.parse(fs.readFileSync(path.join(__dirname, '../docs/connectivity/transaction-identity.json'), 'utf8'));
const cents = x => Math.round(Number(x) * 100);
const OPENING = 93417;

function build({ id, due, asOf, frequency, planned, day, firstDue, windowStart, rows }) {
  const bm = new Date(due.slice(0, 7) + '-01T00:00:00Z'); bm.setUTCDate(bm.getUTCDate() - 1);
  const start = bm.toISOString().slice(0, 10);
  const data = { meta: { asOf: start }, accounts: [], debts: [], revolvingExtra: [], plan: {
    opening: { asOf: start, representedEvents: [] }, windowDays: 31,
    startingCash: { breakdown: [{ id: 'chequing-a', value: OPENING / 100 }, { id: 'chequing-b', value: 0 }] },
    defaults: { targetBuffer: 0, extraDebtMonthly: 0 }, income: [], obligations: [], commitments: [], budget: { categories: [] },
    bills: [{ id, label: 'Invented utility', amount: planned / 100, confidence: 'estimated', payingAccount: 'chequing-a', frequency,
      ...(frequency === 'once' ? { date: due } : { day, firstDue }) }] } };
  const accountMap = { schema: 'atlas-provider-account-map/v1', scope: 'fixture', provider: 'lunchmoney', mappings: [
    { providerAccountId: '9101', canonical: { collection: 'cash', id: 'chequing-a' }, atlasRole: 'household-cash' },
    { providerAccountId: '9102', canonical: { collection: 'cash', id: 'chequing-b' }, atlasRole: 'household-cash' }] };
  return { data, accountMap, payload: { provider: 'lunchmoney', fetchedAt: asOf + 'T18:00:00Z',
    transactionWindow: { startDate: windowStart || start, endDate: asOf, complete: true, hasMore: false, truncated: false },
    pendingCoverage: { complete: true, basis: 'is_pending-unbounded', hasMore: false, truncated: false },
    accounts: [{ id: 9101, name: 'Invented Bills', type: 'cash', currency: 'cad', balance: OPENING / 100, updated_at: asOf + 'T17:55:00Z', balance_last_update: asOf + 'T17:55:00Z' },
      { id: 9102, name: 'Invented Weekly', type: 'cash', currency: 'cad', balance: 0, updated_at: asOf + 'T17:55:00Z', balance_last_update: asOf + 'T17:55:00Z' }],
    categories: [{ id: 19, name: 'Invented utility expense', is_income: false, exclude_from_totals: false }], transactions: rows } };
}
const row = (date, amount, extra = {}) => ({ id: 8101, account_id: 9101, date, amount, currency: 'cad', is_pending: false,
  payee: 'BC Hydro', category_id: 19, ...extra });
function identityWith(eventId, patch) {
  return { ...identity, rules: identity.rules.map(rule => rule.eventId === eventId ? { ...rule, ...patch } : rule) };
}
const ONCE = { id: 'hydro-due-sep1', due: '2026-09-01', frequency: 'once', planned: 5900 };
const MONTHLY = { id: 'hydro-equal-payment', due: '2026-10-01', frequency: 'monthly', day: 1, firstDue: '2026-08-01', planned: 5900,
  windowStart: '2026-08-15' };
function run(s, rows, id = identity) {
  const lastDate = rows.reduce((m, r) => r.date > m ? r.date : m, s.due);
  const asOf = lastDate > s.due.slice(0, 8) + '05' ? lastDate : s.due.slice(0, 8) + '05';
  const input = build({ ...s, asOf, rows });
  const report = O.observe({ provider: 'lunchmoney', identity: id, ...input });
  const hits = (report.representedEventCandidates || []).filter(x => x.id === s.id);
  const plan = JSON.parse(JSON.stringify(input.data.plan));
  plan.opening.priorAsOf = plan.opening.asOf; plan.opening.asOf = asOf;
  const action = F.recommend(plan, asOf, { debts: [], currentPeriodActuals: report.currentPeriodActuals,
    representedEvents: hits.map(({ id, date }) => ({ id, date })) }).currentPeriodAction;
  const bill = action.bills.find(x => x.id === s.id && x.date === s.due);
  return { hits, bill, action };
}
function assertUnsettled(label, s, rows, amount, id) {
  const r = run(s, rows, id);
  assert.equal(r.hits.length, 0, label + ': no settlement hit (hand: a name alone never settles)');
  assert.ok(r.bill, label + ': the bill occurrence is still on the page');
  assert.equal(r.bill.settlement, 'unverified', label + ': bill not settled');
  assert.equal(r.bill.actual, null, label + ': no bill actual');
  assert.equal(cents(r.bill.remaining), s.planned, label + ': hand remaining = the whole plan, still owed');
  assert.equal(cents(r.action.excluded.bills), 0, label + ': nothing counted as a settled bill');
  assert.equal(cents(r.action.unclassified.posted), cents(amount), label + ': the debit sits in Other spending, once (3.3 item 3)');
}
function assertSettled(label, s, rows, amount, id) {
  const r = run(s, rows, id);
  assert.equal(r.hits.length, 1, label + ': settles exactly as before');
  assert.equal(r.bill.settlement, 'represented', label);
  assert.equal(r.bill.remaining, 0, label + ': remaining 0');
  assert.equal(cents(r.bill.actual), cents(amount), label + ': settled at the posted amount');
  assert.equal(cents(r.action.excluded.bills), cents(amount), label + ': counted once as the bill, outside Other spending');
  assert.equal(cents(r.action.unclassified.posted), 0, label + ': nothing left in Other spending');
}

const KINDS = ['amount-at-least', 'exact-scheduled-amount'];
for (const kind of KINDS) {
  const id = identityWith('hydro-due-sep1', { settlesWhen: kind });
  const linked = identityWith('hydro-due-sep1', { settlesWhen: kind, lunchMoneyItemNames: ['invented hydro once'], lunchMoneyRecurringIds: ['4101'] });
  // D1 for settlesWhen rules (red on BASE+A+F+F2): payee-only debit at the plan, three or more days late.
  assertUnsettled(kind + ', 59.00 on Sep 4 (+3)', ONCE, [row('2026-09-04', 59)], 59, id);
  assertUnsettled(kind + ', 59.00 on Sep 5 (+4)', ONCE, [row('2026-09-05', 59)], 59, id);
  assertUnsettled(kind + ', 59.00 on Sep 8 (+7)', ONCE, [row('2026-09-08', 59)], 59, id);
  // Controls that must stay as they are.
  assertSettled(kind + ', 59.00 on the due day', ONCE, [row('2026-09-01', 59)], 59, id);
  assertSettled(kind + ', 59.00 on Sep 2 (+1)', ONCE, [row('2026-09-02', 59)], 59, id);
  assertSettled(kind + ', 59.00 on Sep 3 (+2)', ONCE, [row('2026-09-03', 59)], 59, id);
  assertSettled(kind + ', item note, Sep 4 (+3)', ONCE, [row('2026-09-04', 59, { notes: 'item: Invented Hydro Once' })], 59, linked);
  assertSettled(kind + ', item note, Sep 8 (+7)', ONCE, [row('2026-09-08', 59, { notes: 'item: Invented Hydro Once' })], 59, linked);
  assertSettled(kind + ', recurring link, Sep 4 (+3)', ONCE, [row('2026-09-04', 59, { recurring_id: 4101 })], 59, linked);
  assertUnsettled(kind + ', link-capable rule but no note or link on the row, Sep 4 (+3)', ONCE, [row('2026-09-04', 59)], 59, linked);
  // The amount guard of the rule itself is unchanged: a part payment settles nothing on the due day.
  assertUnsettled(kind + ', partial 30.00 on the due day', ONCE, [row('2026-09-01', 30)], 30, id);
  assertUnsettled(kind + ', wrong account on the due day', ONCE, [row('2026-09-01', 59, { account_id: 9102 })], 59, id);
}
// A two-leg-sum rule needs two legs: one debit settles nothing, near or late (already so before F3).
const twoLeg = identityWith('hydro-due-sep1', { settlesWhen: 'two-leg-sum' });
assertUnsettled('two-leg-sum, a single 59.00 debit on the due day', ONCE, [row('2026-09-01', 59)], 59, twoLeg);
assertUnsettled('two-leg-sum, a single 59.00 debit on Sep 4 (+3)', ONCE, [row('2026-09-04', 59)], 59, twoLeg);
console.log('PASS admission F3: a once bill on a settlesWhen rule settles on payee+amount+account+date within two days or an explicit ledger link, never on the name alone');
