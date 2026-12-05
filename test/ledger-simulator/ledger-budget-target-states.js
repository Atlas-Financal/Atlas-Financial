'use strict';

// #1879 / OD-018 proof: the four states of a Lunch Money budget for a group,
// read through the live path (provider payload -> Live.fromObservation ->
// Forecast.recommend and Forecast.budgetBreakdown). Invented household only;
// every expected figure is worked by hand from the inputs below, never read
// back from the code under test.
//
//   Biweekly pay 1400 on 2026-10-09, as of 2026-10-14. One purchase of 17 in
//   the Groceries group on 2026-10-12. A Lunch Money monthly budget reads on
//   a 14-day pay period as round(amount * 14 / 30.4375, 2), so 60 -> 27.60 and
//   120 -> 55.19. The Atlas plan target for Groceries is 90 per payday.
//
//   (a) the group is missing from the ledger: the target is Unavailable, never
//       a number and never 0, whether or not the Atlas plan holds a target;
//       the 17 spent stays and the totals that depend on the target are unknown.
//   (b) the group exists and the ledger never set a budget: the Atlas plan
//       target 90 stands (#2130); with no Atlas target either, the target is
//       Unavailable, not 17 spent against a zero.
//   (c) a budget set months ago and unset every month since keeps carrying
//       forward, tagged estimated with its reason (#2132).
//   (d) a budget set and later cleared: the ledger cannot tell a cleared
//       budget from a never-set one, so the earlier amount carries on. A budget
//       set to 0 is a real setting: it reads 0, not Unavailable and not the
//       earlier amount. The owner's workaround to stop a carried budget is
//       to set 0.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const Forecast = require('../../public/forecast');

const ASOF = '2026-10-14';
const PERIOD_START = '2026-10-09';
const PURCHASE = 17;
const SETTINGS = { budget_period_granularity: 'month', budget_period_quantity: 1, budget_period_anchor_date: '2026-01-01' };
const MONTHS = ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
const perPayday = monthly => Math.round(monthly * 14 / 30.4375 * 100) / 100;
const lastDay = key => { const [y, m] = key.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };

// byMonth maps a month key to a budgeted amount; a month it omits reads null
// (the ledger's answer for a period with no budget set).
function world({ groupId = 9100, byMonth = {}, atlasPlan = 90 }) {
  const w = H.baseWorld(ASOF);
  w.windowStart = '2026-07-01';
  w.categories = [
    { id: 9100, name: 'Invented food group', is_group: true },
    { id: 201, name: 'Groceries', group_id: 9100 },
    { id: 108, name: 'Payroll', is_income: true },
  ];
  w.budget = [{ id: 'groceries', label: 'Groceries', class: 'essential', from: ['Groceries'],
    ...(atlasPlan == null ? { plannedPayday: null, plannedMonthly: null } : { plannedPayday: atlasPlan }),
    confidence: 'confirmed', lunchMoneyCategoryGroupId: groupId }];
  w.transactions = [
    H.lm({ date: PERIOD_START, amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ date: '2026-10-12', amount: PURCHASE, payee: 'Invented shop', account: 'chequing-b', raw: { category_id: 201 } }),
  ];
  w.lunchMoneyBudgets = { status: 'read', settings: SETTINGS, summary: { categories: [{ category_id: 201,
    occurrences: MONTHS.map(key => ({ start_date: key + '-01', end_date: `${key}-${lastDay(key)}`,
      budgeted: Object.hasOwn(byMonth, key) ? byMonth[key] : null })) }] } };
  return w;
}

function read(opts) {
  H.resetCaptures();
  const { data, error } = H.dataOf(world(opts));
  assert.equal(error, null, 'the live overlay is applied');
  const advice = Forecast.recommend(data.plan, data.plan.opening.asOf, Forecast.budgetRecommendInputs(data, {}));
  const view = (advice.payPeriodViews || []).find(v => v.start === PERIOD_START);
  assert.ok(view, 'the current pay period is published');
  const row = (view.householdBudget || []).find(r => r && r.id === 'groceries');
  assert.ok(row, 'the Groceries row is published');
  const monthly = (Forecast.budgetBreakdown(data.plan, { asOf: ASOF, periods: { ytd: { label: 'YTD', months: 8, spending: [] } } }, {})
    .categories || []).find(c => c.id === 'groceries');
  return { row, monthly, total: view.budgetProgress && view.budgetProgress.household
    && view.budgetProgress.household.planned && view.budgetProgress.household.planned.amount };
}

const unavailable = (r, label) => {
  assert.equal(r.row.planned, null, `${label}: the period target is unavailable, never a number`);
  assert.equal(r.row.remaining, null, `${label}: left is unavailable, not ${PURCHASE} against a zero`);
  assert.equal(r.row.spent, PURCHASE, `${label}: observed spending stays`);
  assert.equal(r.row.withheldReason, 'ledger-budget-unavailable', `${label}: the withheld reason is the ledger budget`);
  assert.notEqual(r.total, 0, `${label}: the dependent total is not zero`);
  assert.equal(r.total, null, `${label}: the dependent total is unknown`);
  assert.equal(r.monthly && r.monthly.target, null, `${label}: the monthly Budget view also reads the target as unavailable`);
};

async function proveLedgerBudgetTargetStates() {
  // (a) A group missing from the ledger.
  unavailable(read({ groupId: 9999, byMonth: { '2026-10': 60 } }), '(a) missing group, Atlas plan 90');
  unavailable(read({ groupId: 9999, byMonth: { '2026-10': 60 }, atlasPlan: null }), '(a) missing group, no Atlas plan');

  // (b) A group the ledger never set.
  const never = read({});
  assert.equal(never.row.planned, 90, '(b) never set: the Atlas plan target 90 stands');
  assert.equal(never.row.trust, undefined, '(b) never set: an Atlas target carries no carried-forward tag');
  assert.equal(never.total, 90, '(b) never set: the household total is published');
  assert.ok(never.monthly.target != null && never.monthly.targetTrust === undefined, '(b) never set: the monthly view keeps the Atlas target, untagged');
  unavailable(read({ atlasPlan: null }), '(b) never set, no Atlas plan');

  // (c) Set months ago, unset every month since.
  const old = read({ byMonth: { '2026-05': 60 } });
  assert.equal(old.row.planned, perPayday(60), '(c) a budget set in May still reads 27.60 on 9 October');
  assert.equal(old.row.trust, 'estimated', '(c) a carried budget is tagged estimated');
  assert.equal(old.row.estimateReason, 'lunch-money-budget-carried-forward', '(c) with the carry-forward reason');
  assert.equal(old.row.spent, PURCHASE, '(c) observed spending stays');
  // A payday row's monthly equivalent is its rounded 27.60 x 30.4375 / 14 = 60.01.
  assert.ok(Math.abs(old.monthly.target - 60) < 0.02, '(c) the monthly view carries 60 too');
  assert.equal(old.monthly.targetTrust, 'estimated', '(c) and tags it estimated');

  // (d) Set, then cleared: indistinguishable from a gap, so it carries on.
  const cleared = read({ byMonth: { '2026-05': 60, '2026-06': 60, '2026-07': 60 } });
  assert.equal(cleared.row.planned, perPayday(60), '(d) a cleared budget carries the last set amount (cleared reads like never set)');
  assert.equal(cleared.row.trust, 'estimated', '(d) tagged estimated');
  // Set to 0 is a setting: 0, untagged, and it replaces the earlier 60.
  const zero = read({ byMonth: { '2026-05': 60, '2026-09': 0, '2026-10': 0 } });
  assert.equal(zero.row.planned, 0, '(d) a budget set to 0 reads 0, the owner\'s way to stop a carried budget');
  assert.equal(zero.row.trust, undefined, '(d) a real 0 is not tagged as carried');
  assert.equal(zero.row.withheldReason, undefined, '(d) a real 0 is not unavailable');
  assert.equal(zero.monthly.target, 0, '(d) the monthly view reads 0');
  // A zero set long ago also carries forward as a zero, over the earlier 60.
  const zeroOld = read({ byMonth: { '2026-05': 60, '2026-07': 0 } });
  assert.equal(zeroOld.row.planned, 0, '(d) a zero set in July still reads 0 in October, not the older 60');

  return { missing: null, never: never.row.planned, carried: old.row.planned, zero: zero.row.planned };
}

module.exports = { proveLedgerBudgetTargetStates };

if (require.main === module)
  proveLedgerBudgetTargetStates().then(
    r => console.log('ledger budget target states hold', JSON.stringify(r)),
    e => { console.error(e.stack); process.exitCode = 1; }
  );
