'use strict';
// LANE-F item F6 (coordinator INBOX 23:5x PT, DeepSeek finding W\LANECHECK-F-DS 4.1, same fault as D1): a once bill must not settle on the
// payee name alone, including when a PENDING payee-only row is later replaced by a POSTED row. Invented data only; raw production observer
// and the production identity rules; no adapter.
//
// HAND VALUES come from the rule text, never from the function under test (same sources as test-admission-f-once-bill.js):
//  - provider-observe.js:3837-3841 owner bill-matching rules: a merchant match alone never identifies a bill; a specific
//    link (recurring link, item note) needs no history. Owner rule 2: "a name alone never settles a bill".
//  - Owner rule 3: two days early or late (OFF_DUE_BILL_DAYS = 2). Rule 17 / :4006-4010: a ledger note or link is the identity and wins.
//  - AMENDMENTS-EXPORT.md:75 "the figure can be low, never high"; :76 "Unsorted everyday items sit in Other spending."
// A once bill has no earlier occurrence, so it settles only on payee AND amount AND account AND a date within two days of the due date, or on
// an explicit ledger link/note. A pending leg that the provider later replaces with a posted row is the same purchase: the pending date is the
// evidence date, so a payee-only pending row more than two days from the due date settles nothing. The bill stays due (remaining = plan) and the
// posted debit stays in Other spending, counted once.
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
// A provider-native replacement: the pending row and the posted row share one Lunch Money id (the incumbent same-id link).
function pair(pendingDate, postedDate, amount, extra = {}, postedExtra = {}) {
  return [row(pendingDate, amount, { id: 777, is_pending: true, status: 'pending', ...extra }),
    row(postedDate, amount, { id: 777, is_pending: false, status: 'cleared', ...extra, ...postedExtra })];
}
// The directed-plaid version of the same replacement (different ids, posted row names the pending one).
function plaidPair(pendingDate, postedDate, amount, extra = {}) {
  return [row(pendingDate, amount, { id: 52001, is_pending: true, status: 'pending', plaid_metadata: { transaction_id: 'plaid-p1' }, ...extra }),
    row(postedDate, amount, { id: 52002, is_pending: false, status: 'cleared', ...extra,
      plaid_metadata: { transaction_id: 'plaid-s1', pending_transaction_id: 'plaid-p1' } })];
}
function identityWith(eventId, patch) {
  return { ...identity, rules: identity.rules.map(rule => rule.eventId === eventId ? { ...rule, ...patch } : rule) };
}
const ONCE = { id: 'hydro-due-sep1', due: '2026-09-01', frequency: 'once', planned: 5900 };
// shaw is the once bill whose identity rule also covers early payment (postingDateRule covers-early-or-due-on-or-before-posting).
const SHAW = { id: 'shaw', due: '2026-09-15', frequency: 'once', planned: 1723 };
const SH = { payee: 'Shaw Cable' };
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
  // 'upcoming' before the due date (the early shaw case), 'unverified' once due: either way not settled.
  assert.ok(['unverified', 'upcoming'].includes(r.bill.settlement), label + ': bill not settled, got ' + r.bill.settlement);
  assert.ok(!r.bill.actual, label + ': no bill actual (null, or 0 before the due date)');
  assert.equal(cents(r.bill.remaining), s.planned, label + ': hand remaining = the whole plan, still owed');
  assert.equal(cents(r.action.excluded.bills), 0, label + ': nothing counted as a settled bill');
  assert.equal(cents(r.action.unclassified.posted), cents(amount), label + ': the posted debit sits in Other spending, once (3.3 item 3)');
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

// --- Fault (red on F5): a payee-only pending leg more than two days from the due date, replaced by a posted row, settled the once bill.
assertUnsettled('once, pending +6 posted +7 (DeepSeek A52)', ONCE, pair('2026-09-07', '2026-09-08', 59), 59);
assertUnsettled('once, pending +3 posted +4 (A53)', ONCE, pair('2026-09-04', '2026-09-05', 59), 59);
assertUnsettled('once, pending +7 posted +8 (A56, last grace day)', ONCE, pair('2026-09-08', '2026-09-09', 59), 59);
assertUnsettled('shaw once, pending -5 posted -4 (A54, early)', SHAW, pair('2026-09-10', '2026-09-11', 17.23, SH), 17.23);
assertUnsettled('once, directed plaid link, pending +3 posted +4', ONCE, plaidPair('2026-09-04', '2026-09-05', 59), 59);
assertUnsettled('once, pending +3 posted +3 (same day)', ONCE, pair('2026-09-04', '2026-09-04', 59), 59);

// --- Controls that must settle exactly as before.
assertSettled('once, pending due day, posted +1', ONCE, pair('2026-09-01', '2026-09-02', 59), 59);
assertSettled('once, pending +1, posted +2', ONCE, pair('2026-09-02', '2026-09-03', 59), 59);
assertSettled('once, pending +2, posted +3 (edge of the window, A35)', ONCE, pair('2026-09-03', '2026-09-04', 59), 59);
assertSettled('shaw once, pending -2, posted -1', SHAW, pair('2026-09-13', '2026-09-14', 17.23, SH), 17.23);
assertSettled('shaw once, pending due day, posted +1', SHAW, pair('2026-09-15', '2026-09-16', 17.23, SH), 17.23);
assertSettled('once, directed plaid link, pending +2 posted +3', ONCE, plaidPair('2026-09-03', '2026-09-04', 59), 59);
// An explicit ledger link on the pending row wins (rule 17) even outside the window.
const linked = identityWith('hydro-due-sep1', { lunchMoneyItemNames: ['invented hydro once'], lunchMoneyRecurringIds: ['4101'] });
assertSettled('once, item note on both legs, pending +3 posted +4', ONCE,
  pair('2026-09-04', '2026-09-05', 59, { notes: 'item: Invented Hydro Once' }), 59, linked);
assertSettled('once, recurring link on both legs, pending +6 posted +7', ONCE,
  pair('2026-09-07', '2026-09-08', 59, { recurring_id: 4101 }), 59, linked);
// A rule that can read a link, but the rows carry none: still the name alone.
assertUnsettled('once, no note, no link, rule has link names, pending +3 posted +4', ONCE, pair('2026-09-04', '2026-09-05', 59), 59, linked);
// A recurring bill is untouched: with history it settles three days late through a replacement exactly as before.
const history = [row('2026-09-01', 59, { id: 7001, payee: 'BCHYDRO' })];
assertSettled('recurring, history, pending +3 posted +4', MONTHLY,
  history.concat(pair('2026-10-04', '2026-10-05', 59, { payee: 'BCHYDRO' })), 59);
console.log('PASS admission F6: a once bill never settles on a payee-only pending leg outside two days, replaced or not; notes, links, in-window pairs and recurring bills unchanged');
