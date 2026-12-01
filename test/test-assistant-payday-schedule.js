'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildPacket } = require('../scripts/assistant-packet');
const { bankReading, serve, YESTERDAY, PAYDAY } = require('./ledger-simulator/payday-previous-day-budget');

async function packetFor(reading, changePlan) {
  const payload = bankReading(reading);
  const { data } = await serve(payload);
  if (changePlan) changePlan(data.plan);
  return buildPacket({ data, now: payload.fetchedAt, periods: { monthly: [] }, questionsMarkdown: '', env: {} });
}

for (const [title, reading, date, amount, cash] of [
  ['before payday', { requestDay: YESTERDAY }, YESTERDAY, 70, 1375],
  ['after payday income posts', { evidenceDay: PAYDAY, paydayPosted: true }, PAYDAY, 90, 3975],
]) {
  test(title, async () => {
    const { current, forecast } = await packetFor(reading);
    for (const next of [current.nextSignificantObligations.nextDue, current.nextSignificantObligations.nextPaymentOut]) {
      assert.deepEqual([next.date, next.daysUntil, next.amount], [date, 0, amount]);
    }
    assert.equal(forecast.currentPeriodAction.currentShortfall, false);
    assert.equal(forecast.paydayAllocation.obligations.allocated, amount);
    assert.equal(forecast.paydayAllocation.runningLeftover.afterBills, cash - amount);
  });
}

test('payday with a prior-day reading publishes the schedule and withholds funding', async () => {
  const { current, forecast } = await packetFor({});
  const action = forecast.currentPeriodAction;
  for (const next of [current.nextSignificantObligations.nextDue, current.nextSignificantObligations.nextPaymentOut]) {
    assert.deepEqual([next.date, next.daysUntil, next.amount], [PAYDAY, 0, 90]);
  }
  assert.equal(action.asOf, PAYDAY);
  assert.equal(action.scheduledActionsOnly, true);
  assert.deepEqual(action.todayActions.map(row => [row.id, row.date, row.amount]), [['invented-today', PAYDAY, 90]]);
  const bill = action.bills.find(row => row.id === 'invented-today');
  assert.deepEqual([bill.date, bill.planned, bill.remaining, bill.actual], [PAYDAY, 90, 90, null]);
  assert.equal(action.currentShortfall, null);
  assert.equal(forecast.paydayAllocation.status, 'unavailable');
  assert.equal(forecast.paydayAllocation.obligations?.allocated ?? null, null);
  assert.equal(forecast.paydayAllocation.runningLeftover?.afterBills ?? null, null);
});

test('two payables on the new day are both visible and counted once', async () => {
  const { current, forecast } = await packetFor({}, plan => {
    const today = plan.bills.find(bill => bill.id === 'invented-today');
    plan.bills.push({ ...today, id: 'second-payable', label: 'Invented second payable', amount: 12 });
  });
  const next = current.nextSignificantObligations.nextPaymentOut;
  assert.deepEqual([next.date, next.daysUntil, next.count, next.amount], [PAYDAY, 0, 2, 90 + 12]);
  const actions = forecast.currentPeriodAction.todayActions;
  assert.deepEqual(actions.map(row => [row.id, row.date, row.amount]).sort(),
    [['invented-today', PAYDAY, 90], ['second-payable', PAYDAY, 12]]);
});

test('an empty payday schedule cannot resurrect the last payable', async () => {
  const { current, forecast } = await packetFor({}, plan => {
    plan.bills = plan.bills.filter(bill => bill.id !== 'invented-today');
  });
  for (const next of [current.nextSignificantObligations.nextDue, current.nextSignificantObligations.nextPaymentOut]) {
    assert.ok(!next || next.date > PAYDAY, 'there is no bill due today');
  }
  assert.deepEqual(forecast.currentPeriodAction.todayActions, []);
  assert.equal(forecast.currentPeriodAction.currentShortfall, null);
});
