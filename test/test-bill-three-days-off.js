'use strict';
/* BILL-02, BILL-04 (D139): a bill's own payment posted three days off its due date was in Other spending while the bill stayed
 * reserved, so one payment lowered Surplus twice. Owner rule 3 is unchanged: two days settles, three days stays due. The tied
 * payment (note, recurring link or payee history) is held on the bill instead, also across a payday.
 * Invented world, real Live observation and Stack page: pay 1,000, Budget 200 (fully spent), one bill planned at 120.
 * By hand: Surplus = 1,000 - Bills - 200 - Other spending. `node test/test-bill-three-days-off.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const { loadStackPage } = require('./lib/budget-page-harness');

const PAYEE = 'Invented hydro', LINK = 7001;
const TIES = { link: { raw: { recurring_id: LINK } }, note: { notes: 'bill paid: ' + PAYEE }, history: {} };
const PAYDAYS = ['2026-10-09', '2026-10-23', '2026-11-06'];
const WEEKEND = { postingDateRule: 'weekend-next-business-day' };
const add = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 864e5).toISOString().slice(0, 10);
const paid = (date, tie = 'link', amount = 120) => ({ account: 'chequing-a', amount, date, category: 'Utilities', payee: PAYEE, ...TIES[tie] });

// [Bills, Other spending, Surplus] of one period, and whether the bill's row shows it paid.
async function read(due, rows, { rule = {}, day = '2026-10-21', starts = ['2026-10-09'], history = true, shop = [] } = {}) {
  const w = H.baseWorld(day);
  w.budget = w.budget.slice(0, 1); w.budget[0].plannedPayday = 200; w.income[0].amount = 1000;
  w.bills = [{ id: 'hydro', label: PAYEE, amount: 120, frequency: 'monthly', day: due, confidence: 'confirmed', payee: PAYEE,
    rule: { lunchMoneyItemNames: [PAYEE], lunchMoneyRecurringIds: [String(LINK)], ...rule } }];
  w.transactions = [...PAYDAYS.flatMap(date => [
    { account: 'chequing-a', amount: -1000, date, category: 'Payroll', payee: 'Invented employer' },
    { account: 'chequing-b', amount: 200, date: add(date, 1), category: 'Groceries', payee: 'Invented grocer' }]), ...rows]
    .filter(row => row.date <= day).map((row, i) => H.lm({ id: 600000 + i, ...row }));
  if (history) w.amountHistory = { transactions: ['07', '08', '09'].map(month => paid(`2026-${month}-${due}`, 'history')).concat(shop).map((row, i) => H.lm({ id: 700000 + i, ...row })) };
  H.productionOpening(w);
  const payload = H.rawPayload(w), at = day + 'T18:00:00Z';
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  const { data } = Live.fromObservation({ payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] });
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  return starts.map(start => {
    const view = page.context().recommendation.payPeriodViews.find(period => period.start === start), summary = view.stackSummary;
    const other = (summary.budgetRows || view.householdBudget).filter(row => ['other-spending', 'shopping'].includes(row.id))
      .reduce((sum, row) => sum + (row.spent || 0), 0);
    return [summary.bills.other, other, summary.surplus.amount ?? view.balanceAfterDeductions];
  });
}
const once = [[120, 0, 680]];

for (const tie of Object.keys(TIES)) test(`tied by ${tie}: 1, 2 and 3 days early and late count once`, async () => {
  for (const days of [-3, -2, -1, 1, 2, 3]) assert.deepEqual(await read(14, [paid(add('2026-10-14', days), tie)]), once, days + ' days');
});
test('across a weekend: due Friday, posted Monday; due Saturday with the business-day rule, posted Monday or Tuesday', async () => {
  assert.deepEqual(await read(16, [paid('2026-10-19')]), once);
  for (const date of ['2026-10-19', '2026-10-20']) assert.deepEqual(await read(17, [paid(date)], { rule: WEEKEND }), once, date);
});
test('across a payday: the period that owes the bill keeps it, the other period does not spend it', async () => {
  const both = { day: '2026-10-26', starts: ['2026-10-09', '2026-10-23'] };
  for (const date of ['2026-10-24', '2026-10-25']) assert.deepEqual(await read(22, [paid(date)], both), [[120, 0, 680], [0, 0, 800]], date);
  for (const date of ['2026-10-22', '2026-10-21']) assert.deepEqual(await read(24, [paid(date)], both), [[0, 0, 800], [120, 0, 680]], date);
});
test('paid short three days late: the plan stays reserved and the payment is not spent beside it', async () => {
  assert.deepEqual(await read(14, [paid('2026-10-17', 'history', 112)]), once);
});
test('two payments do not settle one bill twice, and one payment does not cover two months', async () => {
  for (const dates of [['2026-10-14', '2026-10-17'], ['2026-10-11', '2026-10-17'], ['2026-10-16', '2026-10-17']]) {
    assert.deepEqual(await read(14, dates.map(date => paid(date))), [[120, 120, 560]], dates.join(' and '));
  }
  assert.deepEqual(await read(14, [paid('2026-10-17'), paid('2026-11-11')], { day: '2026-11-12', starts: ['2026-10-09', '2026-11-06'] }), [once[0], once[0]]);
  assert.deepEqual(await read(14, [paid('2026-10-17')], { day: '2026-11-15', starts: ['2026-10-09', '2026-11-06'] }), [once[0], once[0]]);
});
test('three days late at a shop that also sold other things: only a link holds it on the bill', async () => {
  const shop = ['2026-08-25', '2026-09-25'].map(date => paid(date, 'history', 45));
  assert.deepEqual(await read(14, [paid('2026-10-17', 'history')], { shop }), [[120, 120, 560]]);
  assert.deepEqual(await read(14, [paid('2026-10-17', 'history', 112)], { shop }), [[120, 112, 568]]);
  assert.deepEqual(await read(14, [paid('2026-10-15', 'history', 112)], { shop }), [[120, 112, 568]], 'one day late and short');
  assert.deepEqual(await read(14, [paid('2026-10-17')], { shop }), once);
});
test('three days late after a small purchase there this month: only a link holds it on the bill', async () => {
  const small = paid('2026-10-10', 'history', 20), late = paid('2026-10-17', 'history');
  assert.deepEqual(await read(14, [small, late]), [[120, 140, 540]]);
  assert.deepEqual(await read(16, [small, paid('2026-10-19', 'history')]), [[120, 140, 540]], 'six days before the due date');
  assert.deepEqual(await read(14, [paid('2026-10-13', 'history', 20), late]), [[120, 140, 540]], 'a day before the due date: its size says so');
  assert.deepEqual(await read(14, [small, late, paid('2026-10-14')]), [[120, 140, 540]], 'and then the real linked payment');
  assert.deepEqual(await read(14, [small, paid('2026-10-17')]), [[120, 20, 660]], 'linked');
});
test('a name with no earlier payment, another payee and four days off stay in Other spending', async () => {
  assert.deepEqual(await read(14, [paid('2026-10-17', 'history')], { history: false }), [[120, 120, 560]]);
  assert.deepEqual(await read(14, [{ ...paid('2026-10-17', 'history'), payee: 'Invented hardware shop' }]), [[120, 120, 560]]);
  assert.deepEqual(await read(14, [paid('2026-10-18', 'history')]), [[120, 120, 560]]);
});
