'use strict';

// Lunch Money budget carry-forward, step 1 of moving budgets into Lunch Money.
// Forecast carries the last set budget inside the provider read window forward
// (public/forecast.js, lunchMoneyTargetSeries): an unset period after a set one
// inherits the last amount. The gap is the window: a budget set months ago and
// never changed falls out of a short lookback, so the row reads as never set.
// The observer now reads BUDGET_READ_LOOKBACK_DAYS back (400 days, about 13
// months) instead of 120. This case derives its period list from that shipped
// constant, exactly as the provider returns only the periods it fully contains,
// so narrowing the lookback back to 120 drops the five-months-ago budget and
// fails the first assertion.
//
// Invented household only; every expected figure is reasoned by hand:
//   * Groceries has an Atlas plan target of 90 per payday.
//   * A Lunch Money budget is a monthly amount; a plan row with a payday target
//     reads round(amount * 14 / 30.4375) for a 14-day pay period.
//   * (a) set 60 five months before asOf, never changed: the current period
//     carries 60, not the Atlas 90.
//   * (b) never set in Lunch Money: the Atlas target 90 stands (#2130).
//   * (c) set 40, then changed to 55 two months before asOf: the current period
//     carries 55, not the older 40 (the latest-wins case).
//   * (d) ids not names: the row names group 9100. Another group carries the
//     row's own name; the row reads 9100's budget by id, and a rename of 9100
//     still resolves by id.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const Forecast = require('../../public/forecast');
const O = require('../../scripts/provider-observe');

const ASOF = '2026-10-14';
const PERIOD_START = '2026-10-09';
const PURCHASE = 17;
const LOOKBACK = O.BUDGET_READ_LOOKBACK_DAYS;
const LOOKAHEAD = O.BUDGET_READ_LOOKAHEAD_DAYS;
const SETTINGS = { budget_period_granularity: 'month', budget_period_quantity: 1, budget_period_anchor_date: '2026-01-01' };

const monthKey = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
function monthBounds(key) {
  const [y, m] = key.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { start: `${key}-01`, end: `${key}-${String(last).padStart(2, '0')}` };
}
// The monthly periods a range fully contains, as Lunch Money returns them.
function windowMonths(from, to) {
  const months = [];
  let [y, m] = from.split('-').map(Number);
  for (;;) {
    const key = monthKey(y, m);
    const { start, end } = monthBounds(key);
    if (start > to) break;
    if (start >= from && end <= to) months.push(key);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return months;
}
const WINDOW_START = Forecast.addDays(ASOF, -LOOKBACK);
const WINDOW_END = Forecast.addDays(ASOF, LOOKAHEAD);
const WINDOW_MONTHS = windowMonths(WINDOW_START, WINDOW_END);
// Pay-period amount from a monthly budget, as lunchMoneyTargetFields derives it.
const perPayday = monthly => Math.round(monthly * 14 / 30.4375 * 100) / 100;

// A world whose Groceries row names Lunch Money group 9100, whose one child
// 201 carries the monthly budget. `budgeted` maps a month key to an amount.
function world(budgeted) {
  const w = H.baseWorld(ASOF);
  w.windowStart = '2026-07-01';
  w.categories = [
    { id: 9100, name: 'Invented food group', is_group: true },
    { id: 201, name: 'Groceries', group_id: 9100 },
    { id: 108, name: 'Payroll', is_income: true },
  ];
  w.budget = [
    { id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 90,
      confidence: 'confirmed', from: ['Groceries'], lunchMoneyCategoryGroupId: 9100 },
  ];
  w.transactions = [
    H.lm({ date: PERIOD_START, amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ date: '2026-10-12', amount: PURCHASE, payee: 'Invented shop', account: 'chequing-b', raw: { category_id: 201 } }),
  ];
  const occurrences = WINDOW_MONTHS.map(key => {
    const { start, end } = monthBounds(key);
    return { start_date: start, end_date: end, budgeted: Object.hasOwn(budgeted, key) ? budgeted[key] : null };
  });
  w.lunchMoneyBudgets = { status: 'read', settings: SETTINGS,
    summary: { categories: [{ category_id: 201, occurrences }] } };
  return w;
}

function viewOf(w) {
  H.resetCaptures();
  const { data, error } = H.dataOf(w);
  assert.equal(error, null, 'the live overlay is applied');
  const advice = Forecast.recommend(data.plan, data.plan.opening.asOf, Forecast.budgetRecommendInputs(data, {}));
  const view = (advice.payPeriodViews || []).find(v => v.start === PERIOD_START);
  assert.ok(view, 'the current pay period is published');
  const row = (view.householdBudget || []).find(r => r && r.id === 'groceries');
  return { row, plannedTotal: view.budgetProgress && view.budgetProgress.household
    && view.budgetProgress.household.planned && view.budgetProgress.household.planned.amount };
}

function groceriesView(budgeted) { return viewOf(world(budgeted)); }

// A world whose Groceries row names group 9100. Group 9200 carries the row's
// own name, so a name match would read 9200's larger budget; the row must read
// group 9100's budget by the id it names alone.
function idsWorld(categories) {
  const w = H.baseWorld(ASOF);
  w.windowStart = '2026-07-01';
  w.categories = categories;
  w.budget = [
    { id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 90,
      confidence: 'confirmed', from: ['Groceries'], lunchMoneyCategoryGroupId: 9100 },
  ];
  w.transactions = [
    H.lm({ date: PERIOD_START, amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ date: '2026-10-12', amount: PURCHASE, payee: 'Invented shop', account: 'chequing-b', raw: { category_id: 201 } }),
  ];
  const everyMonth = amount => WINDOW_MONTHS.map(key => {
    const { start, end } = monthBounds(key);
    return { start_date: start, end_date: end, budgeted: amount };
  });
  w.lunchMoneyBudgets = { status: 'read', settings: SETTINGS, summary: { categories: [
    { category_id: 201, occurrences: everyMonth(60) },
    { category_id: 202, occurrences: everyMonth(200) },
  ] } };
  return w;
}

async function proveLunchMoneyBudgetCarryForward() {
  // (a) A budget set five months before asOf carries its amount now. Under the
  // old 120-day window it fell out, so the row read as never set (the Atlas 90).
  const setLongAgo = groceriesView({ '2026-05': 60 });
  assert.ok(setLongAgo.row, 'the Groceries row is published');
  assert.equal(setLongAgo.row.planned, perPayday(60),
    'a budget set five months ago and never changed carries its amount to the current period (at 120 days it fell out and read the Atlas 90)');
  assert.equal(setLongAgo.row.spent, PURCHASE, 'observed spending is kept');
  assert.equal(setLongAgo.plannedTotal, perPayday(60), 'the household budget total uses the carried amount');
  assert.ok(WINDOW_MONTHS.includes('2026-05'), 'the five-months-ago budget period is inside the provider read window');

  // (b) Never set in Lunch Money: the Atlas plan target stands (#2130).
  const neverSet = groceriesView({});
  assert.equal(neverSet.row.planned, 90, 'never set in Lunch Money: the Atlas plan target 90 stands');
  assert.equal(neverSet.plannedTotal, 90, 'the household budget total is the Atlas target, not blank');

  // (c) Changed later: latest wins. The current period carries the latest
  // amount, not the older one.
  const changed = groceriesView({ '2026-05': 40, '2026-08': 55 });
  assert.equal(changed.row.planned, perPayday(55), 'a budget changed later carries the latest amount');
  assert.notEqual(changed.row.planned, perPayday(40), 'the current period does not carry the older amount');

  // (d) Ids not names: matching uses the group id the row names, never a name.
  const categories = [
    { id: 9100, name: 'Invented food group', is_group: true, children: [{ id: 201, name: 'Groceries' }] },
    { id: 9200, name: 'Groceries', is_group: true, children: [{ id: 202, name: 'Invented b' }] },
    { id: 108, name: 'Payroll', is_income: true },
  ];
  const byId = viewOf(idsWorld(categories));
  assert.equal(byId.row.planned, perPayday(60), 'the row reads the budget of the group id it names');
  assert.notEqual(byId.row.planned, perPayday(200), 'a group whose name matches the row does not win');
  const renamed = viewOf(idsWorld(categories.map(c => c.id === 9100
    ? { ...c, name: 'Invented food group (renamed)' } : c)));
  assert.equal(renamed.row.planned, perPayday(60), 'a rename of the named group still resolves by its id');

  return { carried: setLongAgo.row.planned, neverSet: neverSet.row.planned,
    changed: changed.row.planned, byId: byId.row.planned };
}

module.exports = { proveLunchMoneyBudgetCarryForward };

if (require.main === module)
  proveLunchMoneyBudgetCarryForward().then(
    r => console.log('lunch money budget carry-forward holds', JSON.stringify(r)),
    e => { console.error(e.stack); process.exitCode = 1; }
  );
