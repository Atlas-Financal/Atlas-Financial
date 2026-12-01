'use strict';

// A posted/pending twin can be estimated. Two ambiguous pairs put the
// card evidence on total hold. Neither state can publish the packet's trajectory.
const assert = require('node:assert/strict');
const Assistant = require('../../scripts/assistant-packet');
const { buildFiguresSnapshot } = require('../../scripts/figures-snapshot');
const Forecast = require('../../public/forecast');
const { providerId, world } = require('./household');
const { observation } = require('./replay');

async function read(pairCount) {
  const seed = 73, day = 5;
  const input = world(seed, day, []);
  const card = providerId('card');
  const posted = input.payload.transactions.find(row => row.plaid_account_id === card && !row.is_pending);
  const pending = { is_pending: true, status: 'pending' };
  if (pairCount >= 1) input.payload.transactions.push({ ...posted, id: 90100001, ...pending });
  if (pairCount === 2) {
    const second = { ...posted, id: 90100002, amount: '5.14' };
    input.payload.transactions.push(second, { ...second, id: 90100003, ...pending });
    const account = input.payload.plaid_accounts.find(row => row.id === card);
    account.balance = (Number(account.balance) + Number(second.amount)).toFixed(2);
  }
  const { data } = await observation(seed, day, [], undefined, input);
  assert.equal(data.liveOverlay.applied, true);
  const packet = Assistant.buildPacket({ data, periods: null, questionsMarkdown: '', env: {}, now: input.payload.fetchedAt });
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data, { periods: null }));
  return { data, advice, coverage: advice.cardPurchaseCoverage, trajectory: packet.planning.trajectory };
}

async function proveTotalCardHoldTrajectory() {
  const clear = await read(0);
  assert.equal(clear.coverage.status, 'ready');
  assert.equal(clear.trajectory.status, 'ready');
  assert.ok(clear.trajectory.months.length > 0, 'qualified card evidence publishes projected months');

  const estimate = await read(1);
  assert.equal(estimate.coverage.status, 'ready');
  assert.equal(estimate.coverage.estimateBasis, 'card-purchase-replacement-unresolved');
  assert.ok(Object.hasOwn(Forecast.CARD_STRICT_ESTIMATE_REASONS, estimate.coverage.estimateBasis));
  assert.equal(estimate.trajectory.status, 'unavailable');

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

  for (const result of [held, estimate]) assert.equal(result.trajectory.months, undefined, 'no projected month survives');

  // The collector needs a spending period to build its planned Budget breakdown.
  const periods = { asOf: clear.data.meta.asOf, periods: {
    ytd: { label: 'Invented', months: 6, spending: [{ label: 'Groceries', total: 1800 }] },
  } };
  for (const [result, status] of [[clear, 'ready'], [held, 'unavailable']]) {
    const snapshot = buildFiguresSnapshot(result.data, periods);
    assert.equal(snapshot['planning.trajectory.status'], status);
    assert.equal(Object.keys(snapshot).some(key => /^planning\.trajectory\.\d{4}-\d{2}\./.test(key)), status === 'ready',
      'the figures snapshot contains dated trajectory months only for the clear reading');
  }
}

module.exports = { proveTotalCardHoldTrajectory };
if (require.main === module) {
  proveTotalCardHoldTrajectory().catch(error => { console.error(error); process.exitCode = 1; });
}
