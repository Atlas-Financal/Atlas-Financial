'use strict';
/* #2568: a bill due when the banks are closed for a holiday, or on the weekend before one, and paid the first day they open,
 * is that bill's payment under the "weekend, next business day" rule. It comes off once. One holiday list (bankHoliday).
 * Invented households, worked by hand: pay 1,500 every second Friday, Groceries 400 (spent), water 120.
 *   paid: 1,500 - 400 - 120 = 980.   Before the cure the bill stayed Due and its payment came off again: 860.
 * `node test/test-holiday-due-bills.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
if (!require('node:fs').existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness');
const History = require('../scripts/private-period-history'), Pg = require('../scripts/private-period-history-postgres');
const F = require('../public/forecast');

const RULE = { postingDateRule: 'same-day-or-weekend-next-business-day', settlesWhen: 'single-leg' };
const later = (date, days) => new Date(Date.parse(date) + days * 864e5).toISOString().slice(0, 10);
const bill = (id, due, amount = 120, more = {}) => ({ id, label: 'Invented ' + id, amount, frequency: 'monthly', day: Number(due.slice(8)),
  confidence: 'confirmed', payee: 'Invented ' + id + ' co', rule: RULE, ...more });
const paid = (date, amount = 120, id = 'water', more = {}) => ({ account: 'chequing-a', amount, date, category: 'Utilities', payee: 'Invented ' + id + ' co', ...more });
const pay = date => ({ account: 'chequing-a', amount: -1500, date, category: 'Payroll', payee: 'Invented employer' });

function world(start, asOf, bills, rows) {
  const w = H.baseWorld(asOf);
  w.income = [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: start, amount: 1500, confidence: 'confirmed' }];
  w.budget = w.budget.slice(0, 1); w.budget[0].plannedPayday = 400;
  w.bills = bills;
  w.windowStart = later(start, -14);
  w.transactions = [pay(start), { account: 'chequing-b', amount: 400, date: start, category: 'Groceries', payee: 'Invented grocer' },
    ...rows, pay(later(start, 14))].filter(row => row.date <= asOf).map((row, i) => H.lm({ id: 640000 + i, ...row }));
  w.planPatch = plan => { plan.opening.priorAsOf = start; };
  return w;
}
function page(w, start) {
  H.resetCaptures();
  const { data, error } = H.dataOf(w);
  assert.equal(error, null);
  const view = F.recommend(data.plan, w.asOf, { ...data.plan.defaults, debts: data.debts || [], currentPeriodActuals: data.liveOverlay.currentPeriodActuals,
    representedEvents: data.liveOverlay.representedEvents, periodHistory: data.periodHistory }).payPeriodViews.find(v => v.start === start);
  const record = H.capturedRecords().find(r => r.content.kind === 'closing' && r.content.period.start === start);
  return { surplus: view.stackSummary.surplus.amount, paid: view.bills.filter(b => b.kind === 'bill' && b.status === 'PAID').map(b => b.id).sort(),
    saved: record && record.content.publication.closeStackSurplus?.amount };
}
// The timer's saver, on the next payday.
function timer(w) {
  H.productionOpening(w);
  const payload = H.rawPayload(w, { captureCash: true }), now = () => new Date(Date.parse(w.asOf + 'T18:01:00Z'));
  const input = { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w, { captureCash: true }), identity: H.identityOf(w), periods: [] };
  return Pg.project(History.captureClosing(input, { now })).content.publication.closeStackSurplus?.amount;
}
function everywhere(start, posted, bills, rows, surplus, ids) {
  const next = later(start, 14), running = page(world(start, posted, bills, rows), start);
  assert.deepEqual([running.surplus, running.paid], [surplus, ids], 'running page');
  const finished = page(world(start, next, bills, rows), start);
  assert.deepEqual([finished.surplus, finished.paid, finished.saved], [surplus, ids, surplus], 'finished page and save by refresh');
  assert.equal(timer(world(start, next, bills, rows)), surplus, 'save by timer');
}

for (const [name, start, due, posted] of [
  ['Christmas Friday', '2026-12-18', '2026-12-25', '2026-12-29'],
  ['the Saturday of Christmas', '2026-12-18', '2026-12-26', '2026-12-29'],
  ['the Sunday of Christmas', '2026-12-18', '2026-12-27', '2026-12-29'],
  ['the Monday kept for Boxing Day', '2026-12-18', '2026-12-28', '2026-12-29'],
  ['New Year\'s Day', '2027-01-01', '2027-01-01', '2027-01-04'],
  ['Good Friday', '2027-03-26', '2027-03-26', '2027-03-29'],
  ['the Saturday before Victoria Day', '2027-05-21', '2027-05-22', '2027-05-25'],
  ['Canada Day', '2027-06-18', '2027-07-01', '2027-07-02'],
  ['the Saturday before Labour Day', '2027-09-03', '2027-09-04', '2027-09-07'],
]) test('a bill due on ' + name + ', paid the next open day, comes off once', () =>
  everywhere(start, posted, [bill('water', due)], [paid(posted)], 980, ['water']));

test('a mortgage due New Year\'s Day and paid Monday comes off once, and the period saves', () =>
  everywhere('2027-01-01', '2027-01-04', [bill('mortgage', '2027-01-01', 300)], [paid('2027-01-04', 300, 'mortgage', { category: 'Mortgage' })], 800, ['mortgage']));
test('three bills due over the Christmas closure, all paid the 29th: 1,500 - 400 - 210 = 890', () => everywhere('2026-12-18', '2026-12-29',
  [bill('water', '2026-12-26'), bill('heat', '2026-12-27', 60), bill('light', '2026-12-28', 30)],
  [paid('2026-12-29'), paid('2026-12-29', 60, 'heat'), paid('2026-12-29', 30, 'light')], 890, ['heat', 'light', 'water']));

// ---------------------------------------------------------------- Dot's finding: a holiday date alone never ties a debit to a bill
// The water bill of 120 is unpaid; 47 at the same shop's pumps is fuel. 1,500 - 400 - 120 held - 47 spent = 933.
const fuel = (date, amount = 47) => paid(date, amount, 'water', { category: 'Fuel' });
for (const [name, rows, surplus] of [['47 of fuel', [fuel('2026-12-29')], 933], ['118, nearly the bill\'s amount', [fuel('2026-12-29', 118)], 862],
  ['47 of fuel still pending', [fuel('2026-12-29', 47)].map(row => ({ ...row, pending: true })), 933]]) {
  test('an unpaid bill beside ' + name + ' on a day the holiday adds stays due', () => {
    const view = page(world('2026-12-18', '2026-12-31', [bill('water', '2026-12-25')], rows), '2026-12-18');
    assert.deepEqual([view.surplus, view.paid], [surplus, []]);
  });
}
test('the period with an unpaid bill and fuel beside it is finished and saved as usual', () =>
  everywhere('2026-12-18', '2026-12-29', [bill('water', '2026-12-25')], [fuel('2026-12-29')], 933, []));
for (const [name, tie] of [['its exact note', { notes: 'bill paid: Invented water' }], ['its ledger link', { raw: { recurring_id: 7001 } }]])
  test('a cheaper bill on a day the holiday adds is paid with ' + name, () => {
    const linked = bill('water', '2026-12-25', 120, { rule: { ...RULE, lunchMoneyItemNames: ['Invented water'], lunchMoneyRecurringIds: ['7001'] } });
    assert.deepEqual(page(world('2026-12-18', '2026-12-31', [linked], [paid('2026-12-29', 100, 'water', tie)]), '2026-12-18').paid, ['water']);
  });

// An ordinary weekend, no holiday: due Saturday December 5, the same 47 on Monday December 7. Read as before this change.
test('the same 47 on the first bank day after an ordinary weekend reads as it did', () => {
  const view = page(world('2026-12-04', '2026-12-10', [bill('water', '2026-12-05')], [fuel('2026-12-07')]), '2026-12-04');
  assert.deepEqual([view.surplus, view.paid], [980, ['water']]);
});
test('a bill covered early by its own rule is unchanged by the holiday', () => {
  const early = bill('water', '2027-01-01', 120, { rule: { postingDateRule: 'covers-early-or-due-on-or-before-posting', settlesWhen: 'single-leg' } });
  const rows = [paid('2026-12-01'), paid('2026-12-31')];
  assert.deepEqual(page(world('2027-01-01', '2027-01-05', [early], rows), '2027-01-01').paid, ['water']);
});

// Duet's finding: due Monday December 28, a closed day, and paid on it and once more on the 29th. The payment on the due day is
// the bill's; the other is spending: 1,500 - 400 - 120 - 120 = 860. With the 28th unpaid the 29th still pays it: 980.
test('a payment on the closed due day itself wins over one on the reopening day', () =>
  everywhere('2026-12-18', '2026-12-29', [bill('water', '2026-12-28')], [paid('2026-12-28'), paid('2026-12-29')], 860, ['water']));
test('with the closed due day unpaid, the reopening day pays the bill', () =>
  everywhere('2026-12-18', '2026-12-29', [bill('water', '2026-12-28')], [paid('2026-12-29')], 980, ['water']));
// Two bills of one payee: water due the 28th, a second of 90 due the 25th. 1,500 - 400 - 120 - 90 = 890.
const twoBills = () => [bill('water', '2026-12-28'), bill('second', '2026-12-25', 90, { payee: 'Invented water co' })];
test('two bills of one payee, one paid on the due day and one on the reopening day', () => {
  const view = page(world('2026-12-18', '2026-12-31', twoBills(), [paid('2026-12-28'), paid('2026-12-29', 90)]), '2026-12-18');
  assert.deepEqual([view.surplus, view.paid], [890, ['second', 'water']]);
});
// The review's finding on #2693: a bill of 200 due December 29 settled by two legs from the same payee keeps both, though one is
// the amount of the water bill due the 25th. 1,500 - 400 - 120 still held for water - 200 = 780.
for (const more of [{}, { singleLegSettles: true }]) test('a payment in two legs keeps both beside a bill the holiday would reach' + (more.singleLegSettles ? ', one leg settling' : ''), () => {
  const legs = bill('second', '2026-12-29', 200, { payee: 'Invented water co', rule: { ...RULE, settlesWhen: 'two-leg-sum', sameAccountSplitLegs: true, ...more } });
  const view = page(world('2026-12-18', '2026-12-31', [bill('water', '2026-12-25'), legs], [paid('2026-12-29'), paid('2026-12-29', 80)]), '2026-12-18');
  assert.deepEqual([view.surplus, view.paid], [780, ['second']]);
});

// ---------------------------------------------------------------- what must not change
const read = (asOf, bills, rows) => page(world('2026-12-18', asOf, bills, rows), '2026-12-18');
test('a bill that is really unpaid stays unpaid', () => assert.deepEqual(read('2026-12-31', [bill('water', '2026-12-25')], []).paid, []));
test('paid twice: one pays the bill, the other is spending', () => {
  const view = read('2026-12-31', [bill('water', '2026-12-25')], [paid('2026-12-29'), paid('2026-12-30')]);
  assert.deepEqual([view.surplus, view.paid], [860, ['water']]);
});
test('a payment later than the first open day is not the bill\'s by this rule', () =>
  assert.deepEqual(read('2026-12-31', [bill('water', '2026-12-25')], [paid('2026-12-30')]).paid, []));
test('a payment on the due date of another bill of the same payee stays that bill\'s', () => {
  const two = [bill('water', '2026-12-25'), bill('second', '2026-12-29', 120, { payee: 'Invented water co' })];
  const view = read('2026-12-31', two, [paid('2026-12-29')]);
  assert.deepEqual([view.surplus, view.paid], [860, ['second']]);
});
test('a rule without the weekend roll is unchanged', () => {
  const view = read('2026-12-31', [bill('water', '2026-12-25', 120, { rule: { settlesWhen: 'single-leg' } })], [paid('2026-12-29')]);
  assert.deepEqual([view.surplus, view.paid], [860, []]);
});
