'use strict';

// One budget category whose target the ledger never set must withhold only
// its own target. Invented household; every figure is worked by hand from the
// inputs, never read back from the code under test.
//   Biweekly pay 1400 (2026-10-09), opening 2500, no bills. Pay-period share of
//   a monthly target = 14 / (365.25 / 12) of it.
//   Groceries 1000/mo -> 459.96 per pay period, 42.50 spent.
//   Fuel 200/mo -> 91.99 per pay period, 20.00 spent.
//   Restaurants never set in Lunch Money, 15.00 spent.
//   Before the repair the whole period lost its spending coverage: the Budget
//   rows' spent figures and every balance after deductions went blank.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const Forecast = require('../../public/forecast');

const P = (start, end, budgeted) => ({ start, end, budgeted, level: budgeted == null ? null : 'group' });
const OCT = ['2026-10-01', '2026-10-31'];
const NOV = ['2026-11-01', '2026-11-30'];

function read(restaurantsTarget, mutatePlan) {
  const w = H.baseWorld('2026-10-14');
  w.budget = [
    { id: 'groceries', label: 'Groceries', class: 'essential', from: ['Groceries'], plannedPayday: 400, plannedMonthly: null },
    { id: 'fuel', label: 'Fuel', class: 'essential', from: ['Fuel'], plannedPayday: 80, plannedMonthly: null },
    { id: 'restaurants', label: 'Restaurants', class: 'discretionary', from: ['Restaurants'], plannedPayday: null, plannedMonthly: null },
  ];
  w.transactions = [
    H.lm({ id: 810001, date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ id: 810002, date: '2026-10-10', amount: 42.5, category: 'Groceries', account: 'chequing-a', payee: 'Invented market' }),
    H.lm({ id: 810003, date: '2026-10-11', amount: 20, category: 'Fuel', account: 'chequing-a', payee: 'Invented fuel stop' }),
    H.lm({ id: 810004, date: '2026-10-12', amount: 15, category: 'Restaurants', account: 'chequing-a', payee: 'Invented diner' }),
  ];
  H.resetCaptures();
  const { data, packet } = H.dataOf(w);
  const block = {
    source: 'provider-observe:lunchmoney', status: 'read', granularity: 'month', quantity: 1, anchorDate: '2026-01-01',
    byRow: {
      groceries: { status: 'read', periods: [P(...OCT, 1000), P(...NOV, 1000)] },
      fuel: { status: 'read', periods: [P(...OCT, 200), P(...NOV, 200)] },
      restaurants: { status: 'read', periods: [P(...OCT, restaurantsTarget), P(...NOV, restaurantsTarget)] },
    },
  };
  const plan = Forecast.withLunchMoneyBudgets(data.plan, block, data.meta.asOf);
  if (mutatePlan) mutatePlan(plan);
  const advice = Forecast.recommend(plan, data.meta.asOf, { currentPeriodActuals: packet, debts: data.debts });
  return advice.payPeriodViews.find(p => p.role === 'active');
}

const row = (view, id) => (view.householdBudget || []).find(r => r && r.id === id);
const cents = n => typeof n === 'number' && Number.isFinite(n);

async function proveCategoryNeverSetNotPeriodBlank() {
  const never = read(null);
  const groceries = row(never, 'groceries');
  const fuel = row(never, 'fuel');
  const restaurants = row(never, 'restaurants');
  assert.ok(groceries && fuel && restaurants, 'the Budget rows are published');
  assert.ok(Math.abs(groceries.planned - 459.96) < 0.005 && groceries.spent === 42.5
    && Math.abs(groceries.remaining - 417.46) < 0.005,
  'Groceries keeps its own target, spent and left (old result: the whole period was blank)');
  assert.ok(Math.abs(fuel.planned - 91.99) < 0.005 && fuel.spent === 20 && Math.abs(fuel.remaining - 71.99) < 0.005,
    'Fuel keeps its own target, spent and left');
  assert.ok(restaurants.planned === null && restaurants.hold === null && restaurants.spent === 15,
    'only the never-set category reads unavailable, and its observed spending stays');
  assert.notEqual(never.householdActualsUnavailable, true, 'the period does not lose its spending coverage');
  assert.ok(never.opening === 2500 && never.incomeTotal === 1400 && never.afterBills === 1400,
    'balances that do not depend on the missing target stay published');
  assert.equal(never.budgetHold, null, 'a total that includes the missing target is unknown, not a partial sum');
  assert.ok(Math.abs(never.budgetProgress.household.actual.amount - 77.5) < 0.005,
    'total spent across the three categories stays published (42.50 + 20.00 + 15.00)');

  // Control: the same household with every target set.
  const set = read(300);
  assert.ok(cents(set.budgetHold) && Math.abs(set.budgetHold - 689.94) < 0.005, 'control: all targets set, hold 689.94');

  // A real invalid target is not a never-set one: the whole period stays fail-closed.
  const invalid = read(300, plan => { plan.budget.categories[0].plannedPayday = 'tbd'; });
  assert.ok(invalid.budgetHold === null && invalid.balanceAfterDeductions === null
    && invalid.householdActualsUnavailable === true,
  'a genuinely invalid target still withholds the whole period');
}

module.exports = { proveCategoryNeverSetNotPeriodBlank };
