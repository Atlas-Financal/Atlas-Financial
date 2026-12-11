'use strict';
/* #2386 points 2 and 3: locking tests for incumbent behaviour (Dot, #2307 7605073133). Tests only; no engine change.
 *
 * Invented plan, no household figure, cards by letter. As-of Wed 2026-10-14; biweekly pay 1,400 anchored Fri
 * 2026-10-09, so This Pay Period is Oct 9 - Oct 22. Card A has a minimum row (25, estimated) and a separate autopay
 * row (60, confirmed), both monthly on the 14th. An unrelated utility bill (90) is also monthly on the 14th.
 *
 * Point 2, the recurring-payment control. The opening names the autopay row's own Oct 14 occurrence as already in
 * opening cash. Hand-worked from the inputs:
 *   - only autopay@2026-10-14 is represented; the minimum and the utility on the same day, and the autopay's own
 *     Nov 14 occurrence, are not;
 *   - the cash walk from Oct 14 has the minimum (25) and the utility (90) on Oct 14, no autopay that day, and all
 *     three on Nov 14 (25 + 60 + 90);
 *   - This Pay Period lists all three rows once: autopay Paid, minimum and utility still due. Its bill load is
 *     60 + 25 + 90 = 175 and Paid is 60 (the autopay alone); nothing else is marked Paid.
 *
 * Point 3, which card minimums stay unknown. The same minimum row with no configured amount and no qualified
 * earlier statement (none, or an empty list) is still emitted for each month with no amount (unknown, never 0).
 * Forecast names each due occurrence as an unknown scheduled amount, This Pay Period names the row as the reason
 * its bill load is unknown, and the totals are null, never 0 and never the 90 of the known bill. A closed period
 * lists the row with a null amount. Control: with a configured 25 and no statement, the row is planned at 25.
 *
 * `node test/test-card-minimum-row-locks.js`
 */
const F = require('../public/forecast.js');

let failures = 0, checks = 0;
const ok = (cond, label, detail = '') => {
  checks += 1;
  if (!cond) { failures += 1; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
  else console.log(`  PASS  ${label}`);
};
const J = x => JSON.stringify(x);

const AS_OF = '2026-10-14';
const NEXT = '2026-11-14';
const MIN = 'card-a-minimum', AUTO = 'card-a-autopay', UTIL = 'utility-b';
const DEBTS = [{ id: 'card-a', label: 'Card A', structure: 'Revolving', secured: false,
  balance: 400, pending: 0, rate: 0, limit: 2000 }];

function minimumRow(edit) {
  const row = { id: MIN, label: 'Card A minimum', debtId: 'card-a', effect: 'payment', frequency: 'monthly',
    day: 14, amount: 25, confidence: 'estimated', payingAccount: 'bills-a' };
  if (edit) edit(row);
  return row;
}
function plan({ represented = [], minimum = minimumRow(), autopay = true } = {}) {
  return {
    defaults: { targetBuffer: 0 },
    startingCash: { amount: 2000 },
    opening: { asOf: AS_OF, priorAsOf: '2026-10-09', representedEvents: represented },
    income: [{ id: 'payroll', label: 'Invented pay', frequency: 'biweekly', anchor: '2026-10-09',
      amount: 1400, confidence: 'confirmed' }],
    bills: [{ id: UTIL, label: 'Invented utility', frequency: 'monthly', day: 14, amount: 90, confidence: 'confirmed' }],
    obligations: [minimum].concat(autopay ? [{ id: AUTO, label: 'Card A autopay', debtId: 'card-a',
      effect: 'payment', frequency: 'monthly', day: 14, amount: 60, confidence: 'confirmed',
      payingAccount: 'bills-a' }] : []),
    commitments: [],
    budget: { categories: [] },
  };
}
const views = p => F.recommend(p, AS_OF, { targetBuffer: 0, debts: DEBTS }).payPeriodViews;
const active = p => views(p).find(v => v.role === 'active');
const rowsOn = (view, id, date) => (view.bills || []).filter(b => b.id === id && b.date === date);
const walk = p => F.expandEvents(p, AS_OF, '2026-11-30', {})
  .filter(e => e.kind !== 'income').map(e => [e.date, e.id, Math.abs(e.amount)])
  .sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]));

console.log('=== point 2: a represented autopay covers only its own occurrence ===');
{
  const p = plan({ represented: [{ id: AUTO, date: AS_OF }] });
  const rep = (id, date) => F.representedOccurrence(p, id, date, AS_OF, {});
  ok(rep(AUTO, AS_OF) === true, 'the autopay row\'s own Oct 14 occurrence is represented');
  ok(rep(MIN, AS_OF) === false, 'the minimum row\'s Oct 14 occurrence on the same card and day is not');
  ok(rep(UTIL, AS_OF) === false, 'the unrelated utility on the same day is not');
  ok(rep(AUTO, NEXT) === false, 'the autopay\'s own Nov 14 occurrence is not');

  const events = walk(p);
  ok(J(events) === J([[AS_OF, MIN, 25], [AS_OF, UTIL, 90], [NEXT, AUTO, 60], [NEXT, MIN, 25], [NEXT, UTIL, 90]]),
    'cash walk: Oct 14 keeps the minimum 25 and the utility 90 and drops only the autopay; Nov 14 has all three',
    J(events));
  ok(events.filter(e => e[0] === AS_OF && e[1] === MIN).length === 1, 'the Oct 14 minimum is planned exactly once');

  const view = active(p);
  ok(view && view.start === '2026-10-09' && view.end === '2026-10-22', 'This Pay Period is Oct 9 - Oct 22',
    J(view && [view.start, view.end]));
  const auto = rowsOn(view, AUTO, AS_OF), min = rowsOn(view, MIN, AS_OF), util = rowsOn(view, UTIL, AS_OF);
  ok(auto.length === 1 && auto[0].status === 'PAID' && auto[0].amount === 60,
    'the autopay row is listed once, Paid, at 60', J(auto));
  ok(min.length === 1 && min[0].status !== 'PAID' && min[0].amount === 25 && min[0].remaining === 25,
    'the minimum row is listed once, still due, at 25 with 25 remaining (not Paid)', J(min));
  ok(util.length === 1 && util[0].status !== 'PAID' && util[0].amount === 90 && util[0].remaining === 90,
    'the unrelated utility is listed once, still due, at 90 (not Paid)', J(util));
  ok((view.bills || []).filter(b => b.status === 'PAID').map(b => b.id + '@' + b.date).join() === AUTO + '@' + AS_OF,
    'the autopay is the only row marked Paid', J(view.bills));
  ok(view.periodBillLoad === 175 && view.paidBills === 60,
    'bill load 60 + 25 + 90 = 175; Paid 60, the autopay alone', J([view.periodBillLoad, view.paidBills]));

  // Control: with nothing represented, every row is still due and nothing is Paid.
  const none = active(plan());
  ok(!(none.bills || []).some(b => b.status === 'PAID') && none.paidBills === 0 && none.periodBillLoad === 175,
    'control: nothing represented, nothing Paid, the same 175 load', J([none.paidBills, none.periodBillLoad]));
}

console.log('=== point 3: a due minimum with no statement and no amount stays unknown ===');
for (const [name, edit] of [
  ['no statements', row => { delete row.amount; }],
  ['an empty statement list', row => { delete row.amount; row.statementOccurrences = []; }],
]) {
  const minimum = minimumRow(edit);
  const occurrences = F.obligationOccurrences(minimum, '2026-10-01', '2026-11-30');
  ok(J(occurrences.map(o => o.date)) === J([AS_OF, NEXT]), name + ': both monthly occurrences are still emitted',
    J(occurrences));
  ok(occurrences.every(o => o.amount == null && o.statement === false && o.confidence === 'estimated'),
    name + ': each has no amount (unknown, never 0) and keeps its estimated tag', J(occurrences));

  const p = plan({ minimum, autopay: false });
  const state = F.scheduledAmountState(p, AS_OF, '2026-11-30');
  ok(state.status === 'unavailable' && J(state.unknowns.map(u => [u.id, u.date, u.reason]))
    === J([[MIN, AS_OF, 'scheduled-amount-unknown'], [MIN, NEXT, 'scheduled-amount-unknown']]),
  name + ': Forecast names each due occurrence as an unknown amount', J(state.unknowns));

  const all = views(p);
  const view = all.find(v => v.role === 'active');
  ok(J(view.billLoadUnknownFrom) === J([{ carrier: 'obligation', id: MIN }]),
    name + ': This Pay Period names the minimum row as why its bill load is unknown', J(view.billLoadUnknownFrom));
  ok(view.periodBillLoad === null && view.totalBillsThisPeriod === null && view.remainingBills === null
    && view.periodBillLoadTrust === 'unavailable',
  name + ': the bill load and totals are unknown, never 0 and never the 90 of the known bill',
  J([view.periodBillLoad, view.totalBillsThisPeriod, view.remainingBills, view.periodBillLoadTrust]));
  const closed = all.find(v => v.start === '2026-09-11');
  const old = closed && rowsOn(closed, MIN, '2026-09-14');
  ok(old && old.length === 1 && old[0].amount === null && old[0].planned === null && old[0].amountUnknown === true,
    name + ': a closed period lists the row with a null amount, not 0', J(old));
  ok(closed && closed.periodBillLoad === null, name + ': and that period\'s load is unknown, not 90',
    J(closed && closed.periodBillLoad));
}
{
  // Control: a configured amount and no statement plans that amount.
  const p = plan({ autopay: false });
  const occurrences = F.obligationOccurrences(p.obligations[0], '2026-10-01', '2026-11-30');
  ok(J(occurrences.map(o => [o.date, o.amount, o.confidence])) === J([[AS_OF, 25, 'estimated'], [NEXT, 25, 'estimated']]),
    'control: a configured 25 with no statement is planned at 25, estimated', J(occurrences));
  const view = active(p);
  const min = rowsOn(view, MIN, AS_OF);
  ok(min.length === 1 && min[0].amount === 25 && view.periodBillLoad === 115,
    'control: This Pay Period lists the minimum at 25; load 25 + 90 = 115', J([min, view.periodBillLoad]));
  ok(F.scheduledAmountState(p, AS_OF, '2026-11-30').status === 'ready', 'control: no unknown amount is named');
}

console.log(`\n${checks - failures}/${checks} passed`);
if (failures) process.exit(1);
