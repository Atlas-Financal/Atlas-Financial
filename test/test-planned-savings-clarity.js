'use strict';
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const fixture = require('./fixtures/planned-savings-clarity-data');
for (const mode of ['ready', 'unconfirmed', 'gap', 'backed', 'pool-deficit', 'stale', 'backed-ready', 'range']) {
  const data = fixture(mode), original = JSON.stringify(data);
  const advice = F.recommend(data.plan, data.meta.asOf, {});
  const period = advice.payPeriodViews.find(p => p.timelineRole === 'current');
  const published = JSON.stringify(advice);
  const { reportedStock, goals } = advice.savingsInventory;
  if (period.plannedCostFunding.status === 'unavailable') assert.equal(period.plannedCostFunding.contribution, null);
  if (mode === 'ready') assert.equal(period.plannedCostFunding.contribution, 600 + 13 * 11 - 350);
  if (mode === 'gap') assert.ok(period.plannedCostFunding.gap.shortBy > 0);
  if (mode === 'backed-ready') {
    assert.equal(Math.round(period.plannedCostFunding.contribution * 100), 60000 + 13 * 1100 - (16937 + 4567) - 35000);
    assert.equal(reportedStock.amount, 500.03);
  }
  if (['backed', 'pool-deficit', 'stale', 'range'].includes(mode)) {
    const trip = goals.find(row => row.key === 'commitment:trip-a');
    assert.equal(trip.target, 403.21);
    assert.equal(trip.backed, ['backed', 'range'].includes(mode) ? 215.04 : null);
    if (mode === 'range') assert.equal(trip.targetMax, 500);
  }
  assert.equal(JSON.stringify(data), original);
  assert.equal(JSON.stringify(advice), published);
}
for (const mode of ['projection', 'projection-remaining', 'projection-undated', 'projection-missing-cash', 'projection-stale']) {
  const data = fixture(mode);
  const advice = F.recommend(data.plan, data.meta.asOf, {});
  assert.equal(advice.savingsInventory.reportedStock.amount,80,'reported stock is independent of projected contributions');
  const timeline = F.savingsFundingTimeline(data.plan, [], data.meta.asOf, { weeklyVariable: 35 });
  if (['projection-undated', 'projection-missing-cash', 'projection-stale'].includes(mode)) assert.equal(timeline.status,'unavailable');
  else {
    assert.equal(timeline.status,'ready');
    assert.equal(timeline.actionPermission,'not-granted');
  }
}
for (const pending of [false, true]) {
  const data = fixture(pending ? 'stock-pending' : 'backed-ready');
  const report = F.recommend(data.plan, data.meta.asOf, {}).savingsInventory.reportedStock;
  assert.equal(report.amount,500.03);
  assert.equal(report.pendingState === 'unresolved',pending);
}

const refreshed = fixture('projection');
const source = { plan: refreshed.plan, debts: [], asOf: refreshed.meta.asOf, weekly: 35, weeklyOverride: 35,
  advice: F.recommend(refreshed.plan, refreshed.meta.asOf, {}), revolvingExtra: [] };
// The timeline the previous page's wrapper read, called on Forecast directly: the pre-policy plan takes
// Forecast.savingsFundingTimeline with Forecast's own trajectory inputs (page knobs at their defaults, no settlement evidence).
function timelineStatus(src) {
  const knobs = { scenario: null, targetBuffer: null, extraDebtMonthly: null, weeklyVariable: null, incomeOverrides: {}, disabled: [],
    debts: null, extraDebtTarget: null, extraFacilities: null };
  try {
    return F.savingsFundingTimeline(src.plan, src.debts, src.advice.defaultView.asOf, F.budgetTrajectoryInputs(src, src.advice, {
      knobs, periods: src.periods, weekly: src.weekly, weeklyOverride: src.weeklyOverride, settlementEvidence: null })).status;
  } catch (e) { return 'unavailable'; }
}
assert.equal(timelineStatus(source), 'ready');
delete source.plan.startingCash.breakdown[0].value;
assert.equal(timelineStatus(source), 'unavailable');
console.log('PASS Planned Savings: independent grouped projection amounts, remaining/future/historical windows, unknown actuals, strict packet boundaries, same-date evidence refresh, incumbent deduction and immutable outputs');
