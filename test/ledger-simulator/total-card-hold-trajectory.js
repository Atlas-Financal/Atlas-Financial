'use strict';

// Under the TL "both count" ruling (lane A) an unlinked posted/pending purchase twin is two known purchases: no
// estimate basis, and (LANE-A2, 3.3(2), 3.8) it never lifts Surplus above the posted-only reading. A card PAYMENT-credit
// twin (a posted card payment credit and an unlinked pending copy, as carried-twin Reproduction A) stays ambiguous under
// both count: it puts the card evidence on total hold, and that state cannot publish the engine's year projection.
const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const { providerId, world } = require('./household');
const { observation } = require('./replay');

// 0: posted only. 1: + an unlinked pending copy of the posted purchase. 2: + a card payment-credit twin (posted 1.00 card
// payment credit and its unlinked pending copy; the card balance falls by the posted 1.00).
async function read(pairCount) {
  const seed = 73, day = 5;
  const input = world(seed, day, []);
  const card = providerId('card');
  const posted = input.payload.transactions.find(row => row.plaid_account_id === card && !row.is_pending);
  const pending = { is_pending: true, status: 'pending' };
  if (pairCount === 1) input.payload.transactions.push({ ...posted, id: 90100001, ...pending });
  if (pairCount === 2) {
    const category = input.payload.categories.find(row => row.name === 'Credit Card Payment');
    const payment = { ...posted, id: 90100002, amount: '-1.00', payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU',
      category_id: category.id };
    input.payload.transactions.push(payment, { ...payment, id: 90100003, ...pending });
    const account = input.payload.plaid_accounts.find(row => row.id === card);
    account.balance = (Number(account.balance) + Number(payment.amount)).toFixed(2);
  }
  const { data } = await observation(seed, day, [], undefined, input);
  assert.equal(data.liveOverlay.applied, true);
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data, { periods: null }));
  return { data, advice, coverage: advice.cardPurchaseCoverage, trajectory: Forecast.baselineTrajectory(data.plan, data.debts, Forecast.budgetAsOf(data), Forecast.budgetTrajectoryInputs(data, advice, { periods: null, weekly: advice.weekly })) };
}

async function proveTotalCardHoldTrajectory() {
  const clear = await read(0);
  assert.equal(clear.coverage.status, 'ready');
  assert.equal(clear.trajectory.status, 'ready');
  assert.ok(clear.trajectory.months.length > 0, 'qualified card evidence publishes projected months');

  const estimate = await read(1);
  assert.equal(estimate.coverage.status, 'ready');
  assert.equal(estimate.coverage.estimateBasis, undefined, 'both count: an unlinked twin is no replacement ambiguity');
  // Hand-derived (3.3(2), 3.8; HANDA1 3c): the look-alike twin may add spending but never lowers the card-minimum hold,
  // so Surplus is not above the posted-only reading (1632.06).
  const active = r => r.advice.payPeriodViews.find(v => v.role === 'active' || v.timelineRole === 'current');
  assert.ok(active(estimate).stackSummary.surplus.amount <= active(clear).stackSummary.surplus.amount, 'never high');

  const held = await read(2);
  assert.equal(held.coverage.status, 'unavailable');
  assert.ok(held.coverage.issues.some(issue => issue.code === 'coverage-replacement-ambiguous'));
  assert.equal(held.trajectory.status, 'unavailable', 'the total card hold withholds the trajectory');
  assert.ok(held.coverage.reason);
  assert.equal(held.trajectory.reason, held.coverage.reason);
  // Direct callers can supply the recommendation or just the observed inputs.
  // Both must stop before publishing any month, period or additional cash.
  assert.equal(Forecast.budgetAsOf(held.data), Forecast.budgetAsOf(clear.data));
  for (const advice of [held.advice, null, clear.advice]) {
    const opts = Forecast.budgetTrajectoryInputs(held.data, advice, { periods: null, weekly: held.advice.weekly });
    const direct = Forecast.baselineTrajectory(held.data.plan, held.data.debts, Forecast.budgetAsOf(held.data), opts);
    assert.equal(direct.status, 'unavailable');
    assert.equal(direct.reason, held.trajectory.reason);
    assert.equal(direct.months, undefined);
    assert.deepEqual(direct.payPeriods, []);
    assert.equal(direct.additionalCashRequired.status, 'unavailable');
  }
  const clearOpts = Forecast.budgetTrajectoryInputs(clear.data, held.advice, { weekly: clear.advice.weekly });
  const recovered = Forecast.baselineTrajectory(clear.data.plan, clear.data.debts, Forecast.budgetAsOf(clear.data), clearOpts);
  assert.equal(recovered.status, 'ready', 'older advice from the held reading does not veto new clear evidence');
  assert.ok(recovered.months.length > 0);
  const rawOpts = Forecast.budgetTrajectoryInputs(held.data, null);
  const undated = Forecast.baselineTrajectory(held.data.plan, held.data.debts, null, rawOpts);
  assert.equal(undated.status, 'unavailable');
  assert.equal(undated.reason, 'A dated plan baseline is required.');

  assert.equal(held.trajectory.months, undefined, 'no projected month survives');
}

module.exports = { proveTotalCardHoldTrajectory };
if (require.main === module) {
  proveTotalCardHoldTrajectory().catch(error => { console.error(error); process.exitCode = 1; });
}
