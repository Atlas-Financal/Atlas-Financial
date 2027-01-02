'use strict';
/* Owner 2027-01-01: home insurance is a monthly bill, withdrawn from the Bills
 * account on the 10th, first on February 10, 2027. It is no Savings goal.
 * The days and pay periods below are counted on a calendar, not read from
 * Forecast. The amount has one home, data.json, and is not repeated here. */
const assert = require('node:assert/strict');
const test = require('node:test');
const F = require('../public/forecast');
const live = require('../data.json');
const periods = require('../public/periods.json');

const ID = 'square-one-monthly';
const plan = live.plan, asOf = live.meta.asOf;
const row = plan.bills.find(bill => bill.id === ID);
const cents = value => Math.round(value * 100);

test('the plan holds home insurance once, as a monthly Bills account bill', () => {
  assert.equal(plan.bills.filter(bill => /home insurance/i.test(bill.label)).length, 1);
  const { frequency, day, firstDue, payingAccount, confidence, budgetCategory, householdObligation } = row;
  assert.deepEqual({ frequency, day, firstDue, payingAccount, confidence, budgetCategory, householdObligation }, { frequency: 'monthly', day: 10,
    firstDue: '2027-02-10', payingAccount: 'chequing-a', confidence: 'confirmed', budgetCategory: null, householdObligation: true });
  assert.ok(row.amount > 0 && row.jointCash !== false);
});

test('it is no Savings goal, and property tax stays one', () => {
  const pools = plan.savingsEarmarks.pools;
  assert.deepEqual(pools.find(pool => pool.id === 'home').goalRefs, [{ kind: 'budget-reserve', id: 'propertytax' }]);
  assert.ok(!pools.some(pool => pool.goalRefs.some(ref => ref.kind === 'yearly-bill')));
  assert.ok(!plan.commitments.some(item => /home.insurance|square.one/i.test(`${item.id} ${item.label}`)));
  assert.ok(!F.majorPlans(plan, asOf, { debts: live.debts, periods }).some(item => /home insurance/i.test(item.label)));
});

test('it falls on the 10th of every month from February 2027, never before', () => {
  assert.deepEqual(F.expandEvents(plan, asOf, '2027-07-31').filter(event => event.id === ID).map(event => event.date),
    ['2027-02-10', '2027-03-10', '2027-04-10', '2027-05-10', '2027-06-10', '2027-07-10']);
});

test('each pay period with a 10th from February on is lower by one payment, every other is unchanged', () => {
  const without = JSON.parse(JSON.stringify(plan));
  without.bills = without.bills.filter(bill => bill.id !== ID);
  const views = from => F.recommend(from, asOf, { debts: live.debts, periods }).payPeriodViews;
  const now = views(plan), before = views(without);
  assert.equal(now.length, before.length);
  const due = { '2027-01-29': '2027-02-10', '2027-02-26': '2027-03-10', '2027-04-09': '2027-04-10',
    '2027-05-07': '2027-05-10', '2027-06-04': '2027-06-10', '2027-07-02': '2027-07-10', '2027-07-30': '2027-08-10' };
  const seen = [];
  now.forEach((view, i) => {
    const payment = due[view.start] ? cents(row.amount) : 0;
    assert.deepEqual(view.bills.filter(bill => bill.id === ID).map(bill => bill.date), payment ? [due[view.start]] : [], view.start);
    if (payment) seen.push(view.start);
    assert.equal(cents(view.totalBillsThisPeriod) - cents(before[i].totalBillsThisPeriod), payment, view.start + ' Bills');
    assert.equal(cents(before[i].balanceAfterDeductions) - cents(view.balanceAfterDeductions), payment, view.start + ' left');
    assert.equal(view.budgetHold, before[i].budgetHold, view.start + ' Budget');
  });
  assert.deepEqual(seen, Object.keys(due));
});
