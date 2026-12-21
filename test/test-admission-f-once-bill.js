'use strict';
// LANE-F (TL ruling 2026-12-19 22:00 PT, category (a)): a one-off (once) bill must not settle on the payee name alone.
// Invented data only. Raw production observer and the production identity rules; no adapter.
//
// HAND VALUES come from the rule text, never from the function under test:
//  - provider-observe.js:3837-3841: "a merchant (payee/original-name) match identifies
//    an ordinary recurring bill only with supporting payment history, a reasonable amount and timing, and no conflicting evidence.
//    A specific link (recurring link, item note ...) needs no history. Timing alone never proves payment."
//  - owner rule 2: "a name alone never settles a bill"; owner rule 3: two days early or late (OFF_DUE_BILL_DAYS = 2 in the matcher).
//  - AMENDMENTS-EXPORT.md:76 (3.3 item 3) "Unsorted everyday items sit in Other spending."; :75 (3.3 item 2) "...the figure can be low, never high."
//  - Rule 17 / provider-observe.js:4006-4010: the ledger note or link is the identity; a note wins.
// A once bill has no earlier occurrence, so it can never have "supporting payment history". It therefore settles only on
//   payee AND amount (at the plan, up to 1.5x) AND account AND a posting date within the two-day window around the due date,
//   or on an explicit ledger link/note. Anything else: the bill stays due (remaining = plan) and the debit stays in Other spending.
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

// --- Fault D1 (red on BASE+A): payee-only debit three or more days after a once bill's due date does not settle it.
assertUnsettled('once, 59.00 on Sep 4 (+3)', ONCE, [row('2026-09-04', 59)], 59);
assertUnsettled('once, 59.83 on Sep 4 (+3, above plan)', ONCE, [row('2026-09-04', 59.83)], 59.83);
assertUnsettled('once, 59.00 on Sep 5 (+4)', ONCE, [row('2026-09-05', 59)], 59);
assertUnsettled('once, 59.00 on Sep 8 (+7, last day of the rule grace)', ONCE, [row('2026-09-08', 59)], 59);

// --- Controls that were already right and must stay as they are.
assertUnsettled('once, partial 30.00 on the due day (below the plan)', ONCE, [row('2026-09-01', 30)], 30);
assertUnsettled('once, 100.00 on the due day (above 1.5x the plan)', ONCE, [row('2026-09-01', 100)], 100);
assertUnsettled('once, wrong account (Weekly)', ONCE, [row('2026-09-01', 59, { account_id: 9102 })], 59);
assertUnsettled('once, wrong payee', ONCE, [row('2026-09-01', 59, { payee: 'Invented unrelated shop' })], 59);
// Payee, amount, account and date all in the two-day window: settles as before.
assertSettled('once, 59.00 on the due day', ONCE, [row('2026-09-01', 59)], 59);
assertSettled('once, 59.00 on Sep 2 (+1)', ONCE, [row('2026-09-02', 59)], 59);
assertSettled('once, 59.00 on Sep 3 (+2, edge of the window)', ONCE, [row('2026-09-03', 59)], 59);
assertSettled('once, 59.83 on Sep 3 (+2, above plan)', ONCE, [row('2026-09-03', 59.83)], 59.83);
// An explicit ledger link wins (rule 17: a note wins): item note or recurring link settle even outside the window.
const linked = identityWith('hydro-due-sep1', { lunchMoneyItemNames: ['invented hydro once'], lunchMoneyRecurringIds: ['4101'] });
assertSettled('once, item note, Sep 4 (+3)', ONCE, [row('2026-09-04', 59, { notes: 'item: Invented Hydro Once' })], 59, linked);
assertSettled('once, item note, Sep 8 (+7)', ONCE, [row('2026-09-08', 59, { notes: 'item: Invented Hydro Once' })], 59, linked);
assertSettled('once, recurring link, Sep 4 (+3)', ONCE, [row('2026-09-04', 59, { recurring_id: 4101 })], 59, linked);
// The same debits without the link stay unsettled even when the rule can read a link (the link is on the ROW, not the rule).
assertUnsettled('once, no note, no link, rule has link names, Sep 4 (+3)', ONCE, [row('2026-09-04', 59)], 59, linked);
// A recurring bill is untouched: no history never settles; history settles even three days late, as before.
const rec = (date, amount, history) => [].concat(history ? [row('2026-09-01', 59, { id: 7001, payee: 'BCHYDRO' })] : [],
  [row(date, amount, { payee: 'BCHYDRO' })]);
assertUnsettled('recurring, no history, due day', MONTHLY, rec('2026-10-01', 59, false), 59);
assertUnsettled('recurring, no history, +3', MONTHLY, rec('2026-10-04', 59, false), 59);
assertSettled('recurring, history, due day', MONTHLY, rec('2026-10-01', 59, true), 59);
assertSettled('recurring, history, +3', MONTHLY, rec('2026-10-04', 59, true), 59);
console.log('PASS admission F: a once bill settles on payee+amount+account+date within two days, or an explicit ledger link, never on the name alone');
