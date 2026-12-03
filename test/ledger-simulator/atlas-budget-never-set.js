'use strict';

// #1879 / #2034 regression. Precedence: a budget set in Lunch Money wins; where
// the ledger never set one, the Atlas plan target is the owner's target. A
// mapped Lunch Money group that has never had a budget is not evidence that
// there is no budget: the row keeps its Atlas plan target and the household
// budget total is published. A missing group stays unavailable (OD-018), and
// a budget that is set in Lunch Money wins. Invented household only; every
// expected figure is reasoned by hand (Groceries planned at 90 per payday, a
// 17 purchase, so 90 planned and 73 remaining; a Lunch Money 60 replaces 90).
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const Forecast = require('../../public/forecast');

const PURCHASE = 17;
const SETTINGS = { budget_period_granularity: 'month', budget_period_quantity: 1, budget_period_anchor_date: '2026-01-01' };
const OCCURRENCES = budgeted => ['2026-09', '2026-10', '2026-11', '2026-12'].map(m => ({
  start_date: m + '-01', end_date: m + '-' + (m.endsWith('09') || m.endsWith('11') ? '30' : '31'), budgeted }));

function world(kind) {
  const w = H.baseWorld('2026-10-14');
  w.windowStart = '2026-07-01';
  w.categories = [
    { id: 9100, name: 'Invented food group', is_group: true },
    { id: 201, name: 'Groceries', group_id: 9100 },
    { id: 108, name: 'Payroll', is_income: true },
  ];
  w.budget = [
    { id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 90,
      confidence: 'confirmed', from: ['Groceries'], lunchMoneyCategoryGroupId: kind === 'group-missing' ? 9999 : 9100 },
  ];
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ date: '2026-10-12', amount: PURCHASE, payee: 'Invented shop', account: 'chequing-b', raw: { category_id: 201 } }),
  ];
  const budgeted = kind === 'set' ? 60 : null;
  w.lunchMoneyBudgets = { status: 'read', settings: SETTINGS,
    summary: { categories: [{ category_id: 201, occurrences: OCCURRENCES(budgeted) }] } };
  return w;
}

function groceriesView(kind) {
  H.resetCaptures();
  const { data, error } = H.dataOf(world(kind));
  assert.equal(error, null, 'the live overlay is applied');
  const advice = Forecast.recommend(data.plan, data.plan.opening.asOf, Forecast.budgetRecommendInputs(data, {}));
  const view = (advice.payPeriodViews || []).find(v => v.start === '2026-10-09');
  assert.ok(view, 'the current pay period is published');
  const row = (view.householdBudget || []).find(r => r && r.id === 'groceries');
  return { row, plannedTotal: view.budgetProgress && view.budgetProgress.household
    && view.budgetProgress.household.planned && view.budgetProgress.household.planned.amount };
}

async function proveAtlasBudgetNeverSet() {
  const never = groceriesView('never-set');
  assert.ok(never.row, 'the Groceries row is published');
  assert.equal(never.row.planned, 90,
    'never set in Lunch Money: the Atlas plan target 90 stands (old behaviour: target unavailable)');
  assert.equal(never.row.spent, PURCHASE, 'observed spending is kept');
  assert.equal(never.plannedTotal, 90, 'the household budget total is published, not blank');

  const missing = groceriesView('group-missing');
  assert.equal(missing.row.planned, null, 'control: a missing budget group stays unavailable, never zero (OD-018)');
  assert.notEqual(missing.plannedTotal, 90, 'control: the dependent total is withheld');

  const set = groceriesView('set');
  assert.equal(set.row.planned, Math.round(60 * 14 / 30.4375 * 100) / 100,
    'control: a budget set in Lunch Money wins (60 a month, 14 of 30.4375 days)');
  return { planned: never.row.planned };
}

module.exports = { proveAtlasBudgetNeverSet };

if (require.main === module)
  proveAtlasBudgetNeverSet().then(
    r => console.log('atlas budget stands when the ledger never set one', JSON.stringify(r)),
    e => { console.error(e.stack); process.exitCode = 1; }
  );
