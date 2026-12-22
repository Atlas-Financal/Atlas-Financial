'use strict';
/* A card payment nobody can name ("unassigned") lowers "available now" once, in full, and never blanks it.
 *
 * Invented household only (test/fixtures/card-coverage-aggregate-world.js): as of 2026-09-20, pay period from 2026-09-18,
 * income 1,000. Bills held 500 BEFORE any card payment. One budget row, Groceries, planned 80. One card minimum of 70 due today.
 * The unnamed payment is a posted 105 "TFR-TO C/C" debit from Bills with no note and no matching card receipt.
 *
 * Hand arithmetic, written from those inputs and never read back from Atlas:
 *   Bills after the payment                                       500 - 105 = 395  (what the bank reads)
 *   Groceries left to spend: 80 planned - 80 bought on the card              =   0
 *   A  one card: 70 minimum unpaid, 80 of purchases still held               395 - 70 - 0 - 80 = 245
 *      (the same as 500 - 105 - 70 - 80 = 245: the 105 comes off once; twice would read 140, never would read 350)
 *   B  two cards, minimums 60 and 10, the 80 of purchases on the second      395 - 60 - 10 - 0 - 80 = 245
 *   C  the same 105 as two unnamed payments, 60 and 45                       500 - 60 - 45 - 70 - 80 = 245
 *   D  no payment at all                                                     500 - 70 - 80 = 350, and 350 - 245 = 105
 *   E  the note names the card: 105 pays the 70 minimum, then 35 of the 80   395 - 0 - 0 - 45 = 350; 245 is never above it
 *   F  Bills held 200 before: 200 - 105 - 70 - 80 = -55                      nothing available: 0, never negative, never blank
 *   Surplus (plan, not cash): 1,000 income - 70 minimum - 80 budget = 850; with the unnamed 105 in full, once: 745
 * No weekly cap, spending permission, transfer, sweep or savings proposal may come from the unnamed payment: all stay withheld.
 *
 * `node test/test-fix-available-now-unnamed-payment.js`
 */
const assert = require('node:assert/strict');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');
const { withInventedCards } = require('./lib/invented-card-evidence');
const { loadStackPage } = require('./lib/budget-page-harness');
const F = require('../public/forecast');

let checks = 0, failures = 0;
const check = (name, got, hand) => {
  checks++;
  let ok = true;
  try { assert.deepEqual(got, hand); } catch { ok = false; failures++; }
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${name}${ok ? '' : ': got ' + JSON.stringify(got) + ', by hand ' + JSON.stringify(hand)}`);
};

const buy = (amount, card = 'card') => [card, amount, null, 'purchase'];
const pay = (amount, extra = {}, from = 'bills') => [from, amount, null, 'cash',
  { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', ...extra }];
const NOTE = { notes: 'card payment: Travel Visa ...9999' };
const household = (before = 500, more) => x => {
  x.data.plan.obligations[0].amount = 70;
  Object.assign(x.data.plan.budget.categories[0], { plannedPayday: 80, plannedWeekly: 40 });
  x.payload.accounts[0].balance += before - 500;
  if (more) more(x);
};
const read = (rows, { before, more, ...opts } = {}) => run(world(rows, { edit: household(before, more), ...opts }));
const today = s => s.period.fromTodayFunding || {};

// Every figure that could tell the household to spend or move money. Each must be absent or null.
function permissions(advice) {
  const active = advice.payPeriodViews.find(view => view.role === 'active');
  const alloc = advice.paydayAllocation || {}, action = advice.currentPeriodAction || {}, funding = active.fromTodayFunding || {};
  const out = {
    weekly: advice.weekly, actionWeeklyCap: action.weeklyCap, actionSpendPermission: action.spendPermission,
    weeklyCap: alloc.weeklyCap, spendPermission: alloc.spendPermission, supportedAllowance: alloc.supportedAllowance,
    essentialsCap: alloc.essentials?.weeklyCap, essentialsPermission: alloc.essentials?.spendPermission,
    movable: alloc.movable, unallocated: alloc.unallocated, extraDebt: alloc.extraDebt?.allocated,
    sweep: active.paydaySweep, savingsNow: advice.savingsFunding?.period?.availableNow, savingsProposal: advice.savingsFunding?.period?.proposal,
    contribution: funding.contribution, cashAfterProposal: funding.cashAfterProposal, fundingGap: funding.gap,
  };
  (alloc.lines || []).forEach((row, i) => { out['line' + i + 'Cap'] = row.weeklyCap; out['line' + i + 'Permission'] = row.spendPermission; });
  (funding.items || []).forEach((row, i) => { out['item' + i] = row.contribution; });
  (funding.periods || []).forEach((row, i) => { out['period' + i] = row.contribution;
    (row.items || []).forEach((item, j) => { out['period' + i + 'item' + j] = item.contribution; }); });
  return Object.entries(out).filter(([, value]) => value !== null && value !== undefined).map(([key]) => key);
}

async function main() {
  const control = read([buy(80)]);
  const unnamed = read([buy(80), pay(105)]);

  console.log('1. The payment counts once, in full, and the figure is not blank');
  check('D no payment: 500 - 70 - 80', today(control).availableNow, 350);
  check('A one card: 500 - 105 - 70 - 80', today(unnamed).availableNow, 245);
  check('A is an estimate, never calculated', today(unnamed).trust, 'estimated');
  check('A starts from the bank reading, already 105 lower', today(unnamed).currentCash, 395);
  // Two cards: minimums of 60 and 10 (70 together), every purchase on the second one.
  const twoMinimums = x => {
    const [first] = x.data.plan.obligations;
    first.amount = 60;
    x.data.plan.obligations.push({ ...first, id: 'second-minimum', label: 'Second invented minimum', debtId: 'mbna', amount: 10 });
  };
  const two = rows => today(read(rows, { twoCards: true, more: twoMinimums })).availableNow;
  check('B two cards, no payment: 500 - 60 - 10 - 80', two([buy(80, 'card2')]), 350);
  check('B two cards: 500 - 105 - 60 - 10 - 80', two([buy(80, 'card2'), pay(105)]), 245);
  check('C two unnamed payments, 60 and 45', today(read([buy(80), pay(60), pay(45)])).availableNow, 245);
  const named = read([buy(80), pay(105, NOTE)]);
  check('E the note names the card: 395 - 45 left of the purchases', today(named).availableNow, 350);
  check('A is never above the named truth', today(unnamed).availableNow <= today(named).availableNow, true);
  check('F nothing left reads 0, not a negative and not a blank', today(read([buy(80), pay(105)], { before: 200 })).availableNow, 0);

  console.log('2. Unrelated figures stay');
  const surplus = s => s.period.stackSummary.surplus.amount;
  check('Surplus without the payment: 1,000 - 70 - 80', surplus(control), 850);
  check('Surplus with it, in full, once: 850 - 105', surplus(unnamed), 745);
  const summary = s => [s.advice.defaultView.balanceAfterDeductions, s.advice.defaultView.predictedEndingBalance];
  check('Balance After Deductions reprinted on the default view, no payment', summary(control), [850, 850]);
  check('Balance After Deductions reprinted on the default view, less the 105 once', summary(unnamed), [745, 745]);
  check('the default view calls it an estimate', unnamed.advice.defaultView.balanceAfterDeductionsTrust, 'estimated');
  check('the default view\'s cash after the Budget stays withheld', unnamed.advice.defaultView.afterHouseholdBudget, null);
  const budget = s => s.period.householdBudget.map(row => [row.id, row.planned, row.spent]);
  check('the Budget row is the same', budget(unnamed), budget(control));
  check('the bank reading stays visible', unnamed.period.liveCurrentBalance, 395);

  console.log('3. No permission or transfer figure comes from the unnamed payment');
  check('nothing to spend or move is published', permissions(unnamed.advice), []);
  const reserve = read([buy(80), pay(105)], { reserveSavings: true, savingsOpening: 300 });
  check('with a Savings pool: available now is still 245', today(reserve).availableNow, 245);
  check('with a Savings pool: still nothing to spend or move', permissions(reserve.advice), []);

  console.log('4. What is still withheld');
  check('money back INTO Bills from an unknown card', today(read([buy(80), ['bills', -105, null, 'cash']])).availableNow ?? null, null);
  check('unnamed payments out of Bills and out of Savings together',
    today(read([buy(80), pay(105), pay(40, {}, 'savings')], { reserveSavings: true, savingsOpening: 300 })).availableNow ?? null, null);
  check('a pending unnamed payment, not yet in the bank reading',
    today(read([buy(80), pay(105, { is_pending: true, status: 'pending' })], { more: x => { x.payload.accounts[0].balance += 105; } })).availableNow ?? null, null);

  console.log('5. The path the page reads');
  const data = JSON.parse(JSON.stringify(unnamed.observed.data));
  data.debts = withInventedCards('2026-09-20', data.debts);
  const page = await loadStackPage({ data });
  check('the page renders', page.status(), 'rendered');
  const served = page.context().recommendation;
  const active = served.payPeriodViews.find(view => view.role === 'active');
  check('the page holds 245 available now', active.fromTodayFunding.availableNow, 245);
  check('the page holds nothing to spend or move', permissions(served), []);
  const inputs = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  check('the page input adapter gives the same 245', inputs.payPeriodViews.find(view => view.role === 'active').fromTodayFunding.availableNow, 245);

  console.log(`${checks - failures}/${checks} passed`);
  assert.equal(failures, 0);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
