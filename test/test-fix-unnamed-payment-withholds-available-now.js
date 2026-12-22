'use strict';
/* While a posted card payment is unnamed, "available now" is withheld; Balance After Deductions and Surplus stay published and
 * fall once, by the full payment. Once the ledger note names the card, available now is the exact figure again.
 *
 * Amendment 3.3, decision 4: "Unchanged and strict: no spending permission, transfer or sweep amount, and no card minimum marked
 * paid, from unidentified evidence. Money that can be moved follows the real account balance. Saved history is immutable."
 * Available now is treated as a figure of that kind: it is withheld while a card payment is unnamed.
 * Amendment 3.3, decision 2: "A posted payment that left a household account for a card and is not yet identified counts against
 * Surplus in full, once."
 *
 * Invented household only (test/fixtures/card-coverage-aggregate-world.js): as of 2026-09-20, pay period from 2026-09-18,
 * income 1,000. Bills held 500 BEFORE any card payment. One budget row, Groceries, planned 80. One card minimum of 70 due today.
 * The unnamed payment is a posted 105 "TFR-TO C/C" debit from Bills with no note and no matching card receipt.
 *
 * Hand arithmetic, written from those inputs and never read back from Atlas:
 *   Available now
 *     no payment at all: 500 - 70 minimum - 0 groceries left - 80 of purchases held                    = 350
 *     the 105 unnamed                                                                                  = withheld
 *     the 105 named: Bills 395; it pays the 70 minimum, then 35 of the 80, so 45 is held: 395 - 45     = 350
 *   Balance After Deductions and Surplus (the plan, not cash)
 *     no payment: 1,000 - 70 - 80                                                                      = 850
 *       (this world has no card feed to show the 80 is the same money as the minimum, so the cautious reading deducts both)
 *     the 105 unnamed: 850 - 105                                   = 745  (twice would read 640, never would read 850)
 *     the 105 named: it pays amounts already counted                                                   = 850
 *   "Payday shortfall reported": today's needs are 70 + 80 = 150
 *     Bills 200, no payment: 50 over, not short     Bills 95, no payment: 55 short     Bills 500 less an unnamed 105 = 395: not short
 *
 * `node test/test-fix-unnamed-payment-withholds-available-now.js`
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
  const named = read([buy(80), pay(105, NOTE)]);

  console.log('1. Available now: withheld while unnamed, exact once named');
  const withheld = (name, s) => check(name, [today(s).status, today(s).availableNow, today(s).reason],
    ['unavailable', null, 'Card payments to match']);
  check('no payment: 500 - 70 - 80', today(control).availableNow, 350);
  withheld('the 105 unnamed', unnamed);
  check('the 105 named by its note: 395 - 45', today(named).availableNow, 350);
  // Two cards: minimums of 60 and 10 (70 together), every purchase on the second one.
  const twoMinimums = x => {
    const [first] = x.data.plan.obligations;
    first.amount = 60;
    x.data.plan.obligations.push({ ...first, id: 'second-minimum', label: 'Second invented minimum', debtId: 'mbna', amount: 10 });
  };
  const two = rows => read(rows, { twoCards: true, more: twoMinimums });
  const twoPlain = two([buy(80, 'card2')]), twoUnnamed = two([buy(80, 'card2'), pay(105)]);
  check('two cards, no payment: 500 - 60 - 10 - 80', today(twoPlain).availableNow, 350);
  withheld('two cards, the 105 unnamed', twoUnnamed);
  const split = read([buy(80), pay(60), pay(45)]);
  withheld('two unnamed payments, 60 and 45', split);
  withheld('nothing would be left (Bills 200 before)', read([buy(80), pay(105)], { before: 200 }));

  console.log('2. Balance After Deductions and Surplus fall once, in full, and are never blank');
  const plan = s => [s.period.balanceAfterDeductions, s.period.predictedEndingBalance, s.advice.defaultView.balanceAfterDeductions,
    s.advice.defaultView.predictedEndingBalance, s.period.stackSummary.surplus.amount];
  const all = amount => Array(5).fill(amount);
  check('no payment: 1,000 - 70 - 80, on the period, the default view and Surplus', plan(control), all(850));
  check('the 105 unnamed: 850 - 105', plan(unnamed), all(745));
  check('the 105 named: 850 again', plan(named), all(850));
  check('two cards, no payment: 1,000 - 60 - 10 - 80', plan(twoPlain), all(850));
  check('two cards, the 105 unnamed: 850 - 105', plan(twoUnnamed), all(745));
  check('two unnamed payments: 850 - 60 - 45', plan(split), all(745));
  check('both views call the lowered figure an estimate',
    [unnamed.period.balanceAfterDeductionsTrust, unnamed.advice.defaultView.balanceAfterDeductionsTrust], ['estimated', 'estimated']);
  check('the default view\'s cash after the Budget stays withheld', unnamed.advice.defaultView.afterHouseholdBudget, null);
  const budget = s => s.period.householdBudget.map(row => [row.id, row.planned, row.spent]);
  check('the Budget row is the same', budget(unnamed), budget(control));
  check('the bank reading stays visible', unnamed.period.liveCurrentBalance, 395);

  console.log('3. No permission or transfer figure comes from the unnamed payment');
  check('nothing to spend or move is published', permissions(unnamed.advice), []);
  const reserve = read([buy(80), pay(105)], { reserveSavings: true, savingsOpening: 300 });
  withheld('with a Savings pool', reserve);
  check('with a Savings pool: still nothing to spend or move', permissions(reserve.advice), []);

  console.log('4. Other unidentified movements stay withheld too');
  check('money back INTO Bills from an unknown card', today(read([buy(80), ['bills', -105, null, 'cash']])).availableNow ?? null, null);
  check('unnamed payments out of Bills and out of Savings together',
    today(read([buy(80), pay(105), pay(40, {}, 'savings')], { reserveSavings: true, savingsOpening: 300 })).availableNow ?? null, null);
  check('a pending unnamed payment, not yet in the bank reading',
    today(read([buy(80), pay(105, { is_pending: true, status: 'pending' })], { more: x => { x.payload.accounts[0].balance += 105; } })).availableNow ?? null, null);

  console.log('5. The path the page reads');
  const open = async s => {
    const data = JSON.parse(JSON.stringify(s.observed.data));
    data.debts = withInventedCards('2026-09-20', data.debts);
    const page = await loadStackPage({ data });
    const rendered = page.status() === 'rendered';
    const served = rendered ? page.context().recommendation : null;
    const active = served && served.payPeriodViews.find(view => view.role === 'active');
    const marks = [...page.blockHtml('cards').matchAll(/<span[^>]*data-shortfall-\w+[^>]*>([^<]*)<\/span>/g)].map(m => m[1]);
    const header = rendered ? page.document.__root.querySelector('[data-stack-payday-marker]').textContent : null;
    return { data, served, active, waterfall: page.blockHtml('waterfall').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '),
      markers: header ? [header, ...marks] : marks };
  };
  const page = await open(unnamed);
  check('the page renders with available now withheld', [page.active?.fromTodayFunding.status, page.active?.fromTodayFunding.availableNow],
    ['unavailable', null]);
  check('the page holds Balance After Deductions and Surplus at 745',
    [page.active?.balanceAfterDeductions, page.active?.stackSummary.surplus.amount], [745, 745]);
  check('the page prints the 745 Surplus', page.waterfall.includes('+$745'), true);
  check('the page holds nothing to spend or move', permissions(page.served), []);
  const inputs = F.recommend(page.data.plan, F.budgetAsOf(page.data), F.budgetRecommendInputs(page.data));
  check('the page input adapter withholds it too', inputs.payPeriodViews.find(view => view.role === 'active').fromTodayFunding.availableNow, null);
  check('once named, the page holds 350', (await open(named)).active?.fromTodayFunding.availableNow, 350);

  console.log('6. "Payday shortfall reported" appears only when the cautious figure is truly short');
  const SHORT = 'Payday shortfall reported';
  check('no payment, 200 - 150 = 50 over: no marker', (await open(read([buy(80)], { before: 200 }))).markers, []);
  check('no payment, 95 - 150 = 55 short: the marker', (await open(read([buy(80)], { before: 95 }))).markers, [SHORT]);
  check('unnamed 105, 395 - 150 = 245 over: no marker', page.markers, []);
  // Truly short with an unnamed payment (200 - 105 = 95, 55 short): available now is withheld, so the page's check has not run and
  // it prints nothing, as for any check that could not run (public/stack-shell.js paydayMarker). It never prints a false one.
  check('unnamed 105, 95 - 150 = 55 short: the check is withheld, no marker',
    (await open(read([buy(80), pay(105)], { before: 200 }))).markers, []);

  console.log(`${checks - failures}/${checks} passed`);
  assert.equal(failures, 0);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
