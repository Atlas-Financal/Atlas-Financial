'use strict';
/* Future pay-period Other Spend is an owner planning assumption.
 *
 * Owner 2026-09-26: reserve exactly $400 Other Spend on every future pay
 * period, through Forecast, once. Current and completed periods do not
 * receive it. The incumbent $800/month other-spend target stays on
 * budgetBreakdown / Road Ahead and is not smeared into the calendar
 * (800 × 14 / (365.25/12) is the excluded cycle amount).
 *
 * Independent of calendarHouseholdBudget (L-002). Synthetic fixtures, not
 * live cents, are the behaviour specification (L-006). The live plan is
 * checked only as a delta against the same plan with the field removed.
 * The classic page's printed Budget markup for this reserve is deleted with that page (C1 S7,
 * docs/C1_TEST_DISPOSITIONS.md); every figure and trust stamp Forecast publishes is still checked here.
 *
 * `node test/test-future-other-spend-reserve.js`
 */
const F = require('../public/forecast.js');
// Preserve these retired-policy regression assertions against the explicitly
// dated historical policy. The active 450 policy has its own independent suite.
const canonical = require('../data.json');
const live = JSON.parse(JSON.stringify(canonical));
const retiredOther = live.plan.budget.categories.find(row => row.id === 'other-spend');
const historicalOther = retiredOther.targetHistory?.find(row => row.effectiveThrough === '2026-09-24');
if (!historicalOther) throw new Error('missing dated retired Other policy');
Object.assign(retiredOther, historicalOther);
delete retiredOther.plannedPayday; delete retiredOther.targetEffectiveFrom; delete retiredOther.targetHistory;
if (!(live.meta.asOf <= historicalOther.effectiveThrough)) throw new Error('retired policy cannot stand in for an active-period assertion');
const periods = require('../public/periods.json');
const { sourceText } = require('./test-source-text');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const near = (a, b, eps = 0.005) => Math.abs((Number(a) || 0) - (Number(b) || 0)) <= eps;
const roundCent = n => Math.round((Number(n) || 0) * 100) / 100;

const RESERVE = 400;
const OTHER_MONTHLY = 800;
const CALENDAR_MONTH_DAYS = 365.25 / 12;
const EXCLUDED_CYCLE = roundCent(OTHER_MONTHLY * 14 / CALENDAR_MONTH_DAYS);
const OTHER_ID = 'other-spend';
const AS_OF = '2026-09-11';
const PAYDAY = '2026-08-28';

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function syntheticPlan(reserve) {
  const categories = [
    { id: 'groceries', label: 'Groceries', class: 'essential',
      plannedPayday: 900, ownerLine: 'Groceries' },
    { id: 'fuel', label: 'Fuel', class: 'essential', plannedPayday: 325, ownerLine: 'Fuel' },
    {
      id: OTHER_ID, label: 'Other spend', class: 'essential', from: [],
      plannedMonthly: OTHER_MONTHLY, ownerLine: 'Other spend',
      targetSource: 'owner-stated-2026-09-18',
    },
  ];
  if (reserve != null) {
    categories[2].futurePayPeriodReserve = reserve;
    categories[2].futurePayPeriodReserveSource = 'owner-stated-2026-09-26';
  }
  return {
    defaults: { targetBuffer: 500 },
    startingCash: {
      breakdown: [{ id: 'chequing-a', label: 'BILLS ACCOUNT', value: 8000 }, { id: 'chequing-b', value: 0 }],
    },
    opening: { asOf: PAYDAY, representedEvents: [] },
    income: [{
      id: 'payroll', label: 'Payroll — Seaspan', frequency: 'biweekly',
      anchor: '2026-08-14', amount: 2000, confidence: 'confirmed',
    }],
    bills: [{
      id: 'hydro', label: 'Hydro', amount: 100, frequency: 'monthly', day: 3,
      confidence: 'confirmed', payingAccount: 'chequing-a',
    }],
    obligations: [],
    commitments: [],
    budget: { categories },
  };
}

function recommend(plan, asOf) {
  return F.recommend(plan, asOf || AS_OF, {
    targetBuffer: 500,
    debts: [],
  });
}

function periodByRole(advice, role) {
  const rows = (advice.defaultView && advice.defaultView.calendarPeriods) || [];
  return rows.find(p => p && p.role === role) || null;
}

function budgetRow(period, id) {
  return ((period && period.householdBudget) || []).find(r => r && r.id === id) || null;
}

function holdSum(period) {
  return roundCent(((period && period.householdBudget) || [])
    .reduce((sum, row) => sum + (Number(row && row.hold) || 0), 0));
}

ok(near(EXCLUDED_CYCLE, 367.97),
  'independent excluded smear is $800 × 14 / calendar-month days = $367.97, not $400');

console.log('\n=== 3. current period does not receive the $400; a future period does, once ===');
{
  const advice = recommend(syntheticPlan(RESERVE));
  const bare = recommend(syntheticPlan(null));
  const current = periodByRole(advice, 'active');
  const future = periodByRole(advice, 'future');
  const bareCurrent = periodByRole(bare, 'active');
  const bareFuture = periodByRole(bare, 'future');
  const row = budgetRow(future, OTHER_ID);
  ok(current && !budgetRow(current, OTHER_ID),
    'current Household Budget has no Other Spend reserve row');
  ok(current && bareCurrent && near(current.budgetHold, bareCurrent.budgetHold)
      && near(current.balanceAfterDeductions, bareCurrent.balanceAfterDeductions)
      && near(current.incomeTotal, bareCurrent.incomeTotal)
      && near(current.periodBillLoad, bareCurrent.periodBillLoad),
    'current income, bills, hold, and Balance After Deductions are unchanged by the future-only field');
  ok(row && row.label === 'Other Spend' && row.planningAssumption === true
      && row.confidence === 'estimated' && row.trust === 'estimated'
      && row.futurePayPeriodReserve === true && near(row.planned, RESERVE)
      && near(row.hold, RESERVE) && row.spent == null,
    'future period publishes exactly $400 Other Spend as an estimated planning assumption');
  ok(future && future.budgetHoldTrust === 'estimated'
      && future.balanceAfterDeductionsTrust === 'estimated',
    'Forecast stamps the future hold and Balance After Deductions estimated');
  ok(current && current.budgetHoldTrust !== 'estimated'
      && current.balanceAfterDeductionsTrust !== 'estimated',
    'the current period does not receive the estimated stamp');
  ok((future.householdBudget || []).filter(r => r && r.id === OTHER_ID).length === 1,
    'the future Other Spend row appears exactly once');
  ok(near(holdSum(future), future.budgetHold),
    'category holds sum to budgetHold, so the $400 is not added again beside the rows');
  ok(near(future.budgetHold - bareFuture.budgetHold, RESERVE),
    'future deductions increase by exactly $400',
    `${future.budgetHold} vs ${bareFuture.budgetHold}`);
  ok(near(bareFuture.balanceAfterDeductions - future.balanceAfterDeductions, RESERVE),
    'future Balance After Deductions falls by exactly $400');
  ok(near(future.balanceAfterDeductions, roundCent(
    future.incomeTotal - future.periodBillLoad - future.budgetHold
  )), 'future BAD remains income − bills − hold');
  ok(near(future.incomeTotal, bareFuture.incomeTotal)
      && near(future.periodBillLoad, bareFuture.periodBillLoad),
    'future income and bills do not move');
  ok(!near(row.hold, EXCLUDED_CYCLE),
    'the reserve is not the $367.97 monthly smear');
}

console.log('\n=== 4. Forecast stays the authority; unrelated published figures stay put ===');
{
  const withField = syntheticPlan(RESERVE);
  const withoutField = syntheticPlan(null);
  const a = recommend(withField);
  const b = recommend(withoutField);
  ok(near(a.weekly, b.weekly),
    'the weekly cap does not move', `${a.weekly} vs ${b.weekly}`);
  const bdA = F.budgetBreakdown(withField, periods, {});
  const bdB = F.budgetBreakdown(withoutField, periods, {});
  const rowA = ((bdA && bdA.categories) || []).find(c => c && c.id === OTHER_ID);
  const rowB = ((bdB && bdB.categories) || []).find(c => c && c.id === OTHER_ID);
  ok(rowA && rowB && near(rowA.planned, OTHER_MONTHLY) && near(rowB.planned, OTHER_MONTHLY)
      && near(rowA.target, OTHER_MONTHLY),
    'budgetBreakdown still publishes the $800/month target and ignores the future reserve');
  const liveCat = (live.plan.budget.categories || []).find(c => c && c.id === OTHER_ID);
  ok(liveCat && liveCat.plannedMonthly === OTHER_MONTHLY
      && liveCat.futurePayPeriodReserve === RESERVE
      && liveCat.plannedPayday == null,
    'live other-spend keeps plannedMonthly 800 and records futurePayPeriodReserve 400');
  const opts = {
    debts: live.debts || [],
    targetBuffer: live.plan.defaults && live.plan.defaults.targetBuffer,
  };
  const liveWith = F.recommend(live.plan, live.meta.asOf, opts);
  const stripped = clone(live.plan);
  const strippedCat = stripped.budget.categories.find(c => c && c.id === OTHER_ID);
  delete strippedCat.futurePayPeriodReserve;
  delete strippedCat.futurePayPeriodReserveSource;
  const liveWithout = F.recommend(stripped, live.meta.asOf, opts);
  ok(near(liveWith.weekly, liveWithout.weekly),
    'live weekly cap is unchanged by the reserve');
  const viewsA = liveWith.payPeriodViews || [];
  const viewsB = liveWithout.payPeriodViews || [];
  ok(viewsA.length === viewsB.length && viewsA.length > 0,
    'the live timeline length does not change');
  let futureRows = 0;
  for (let i = 0; i < viewsA.length; i++) {
    const left = viewsA[i];
    const right = viewsB[i];
    ok(left.start === right.start && left.timelineRole === right.timelineRole,
      'timeline row ' + left.start + ' keeps its role');
    ok(near(left.incomeTotal, right.incomeTotal) && near(left.periodBillLoad, right.periodBillLoad),
      left.start + ' income and bills do not move');
    if (left.timelineRole === 'current' || left.timelineRole === 'past') {
      ok(!budgetRow(left, OTHER_ID),
        left.timelineRole + ' ' + left.start + ' has no Other Spend reserve');
      ok(left.budgetHoldTrust !== 'estimated'
          && left.balanceAfterDeductionsTrust === right.balanceAfterDeductionsTrust,
        left.timelineRole + ' ' + left.start + ' does not gain trust from the Other Spend reserve');
      ok(near(left.budgetHold, right.budgetHold)
          && near(left.balanceAfterDeductions, right.balanceAfterDeductions),
        left.timelineRole + ' hold and Balance After Deductions do not move');
    } else {
      futureRows += 1;
      const published = budgetRow(left, OTHER_ID);
      ok(published && near(published.planned, RESERVE) && near(published.hold, RESERVE)
          && published.confidence === 'estimated' && published.trust === 'estimated',
        left.timelineRole + ' ' + left.start + ' publishes exactly $400 Other Spend as estimated');
      ok(left.budgetHoldTrust === 'estimated'
          && left.balanceAfterDeductionsTrust === 'estimated',
        left.start + ' hold and Balance After Deductions are stamped estimated');
      ok(near(left.budgetHold - right.budgetHold, RESERVE),
        left.start + ' deductions include the $400 once');
      ok(near(right.balanceAfterDeductions - left.balanceAfterDeductions, RESERVE),
        left.start + ' Balance After Deductions changes by exactly $400');
      ok(near(holdSum(left), left.budgetHold),
        left.start + ' hold equals the sum of its rows');
    }
  }
  ok(futureRows > 0, 'at least one future live row was checked');
  const { readForecastEngineSource } = require('./lib/engine-source');
  const forecastSrc = sourceText(readForecastEngineSource());
  ok(/function futurePayPeriodOtherSpend\(/.test(forecastSrc)
      && /calendarHouseholdBudget\(/.test(forecastSrc)
      && /holdTrust = 'estimated'/.test(forecastSrc)
      && /budgetHoldTrust:/.test(forecastSrc)
      && /balanceAfterDeductionsTrust:/.test(forecastSrc),
    'the $400 enters through Forecast');
  // Every page script, the Stack page included (test/lib/page-scripts.js).
  const addsOrSubtracts = require('./lib/page-scripts').pageScriptsMatching(
    /balanceAfterDeductions\s*-\s*400/, /budgetHold\s*\+\s*400/);
  ok(addsOrSubtracts.length === 0, 'no page script subtracts or adds the $400 itself',
    addsOrSubtracts.join(', ') || 'none');

  const livePast = viewsA.find(row => row && row.timelineRole === 'past');
  // An estimated engine remainder does not establish qualified whole-period historical BAD: Forecast stamps it
  // estimated, which is what the Stack page withholds on (test-stack-waterfall.js).
  ok(livePast && Number.isFinite(livePast.balanceAfterDeductions)
      && livePast.balanceAfterDeductionsTrust === 'estimated',
    'a live past pay period carries the estimated model remainder as estimated');
}

if (failures) {
  console.log('\n' + failures + ' failure(s)');
  process.exit(1);
}
console.log('\nAll assertions passed.');
