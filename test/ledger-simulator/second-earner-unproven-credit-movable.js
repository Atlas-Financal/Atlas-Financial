'use strict';

// "Money that can be moved" and the extra-debt amount rose with a deposit into Bills that nothing identifies. Tech lead ruling:
// money that can be moved must not rise because of an unidentified deposit; following the real balance does not override
// amendment 3.3, decision 4: "no spending permission, transfer or sweep amount, and no card minimum marked paid, from
// unidentified evidence." Until it is identified both amounts are unavailable; the plan figures do not move.
//
// Hand values, the world of second-earner-pay-by-payer (seed 73), read Wed 2026-10-14. Movable is the year's lowest balance at
// the weekly cap less the 4.23 that must stay. No deposit: the cap is 1,545 and the low 229.85, so 229.85 - 4.23 = 225.62.
// At 1,550 the same low is below zero, which is why the cap stops at 1,545. Identified, the deposit is 37.40 over plan, the
// cap is 1,550 and the low is 10.82; 10.82 - 4.23 = 6.59.
const assert = require('node:assert/strict');
const Packet = require('../../scripts/assistant-packet');
const Answer = require('../../scripts/operating-answer');
const { read, atSource, moved } = require('./second-earner-pay-by-payer');

const PERIOD = '2026-10-09';
const unknown = (when, amount) => [atSource(when, amount, 'Invented stranger'), ...moved(when, amount)];
const plan = reading => {
  const view = reading.recommendation.payPeriodViews.find(row => row.start === PERIOD), allocation = reading.recommendation.paydayAllocation;
  return { weekly: reading.recommendation.weekly, cap: allocation.weeklyCap, permission: allocation.spendPermission,
    surplus: view.stackSummary.surplus.amount, afterDeductions: view.balanceAfterDeductions };
};
// Every place the amount, or a figure that gives it away by subtraction, is published.
const amounts = reading => {
  const { recommendation, data } = reading, allocation = recommendation.paydayAllocation;
  const packet = Packet.buildPacket({ data, asOf: reading.asOf, periods: null, questionsMarkdown: '' }).forecast.paydayAllocation;
  const answer = Answer.fromRefreshedState(data).extraDebtAllocation, served = data.liveOverlay.operatingAnswer?.extraDebtAllocation;
  return { movable: allocation.movable, protectedPath: allocation.protectedPath.movable, extraDebt: allocation.extraDebt.allocated,
    line: allocation.lines.find(row => row.kind === 'extra-debt')?.amount ?? null,
    left: allocation.runningLeftover.afterHouseholdBudget != null && allocation.runningLeftover.afterDebtRepayment != null
      ? Math.round((allocation.runningLeftover.afterHouseholdBudget - allocation.runningLeftover.afterDebtRepayment) * 100) / 100 : null,
    packet: packet.extraDebt.allocated?.amount ?? packet.extraDebt.allocated, answer: answer.allocated,
    ...(served ? { served: served.allocated } : {}) };
};
const every = (reading, value, why) => {
  for (const [place, amount] of Object.entries(amounts(reading))) assert.equal(amount, value, why + ': ' + place);
};

async function proveSecondEarnerUnprovenCreditMovable() {
  const before = await read(5, []), late = await read(7, []);
  assert.deepEqual(plan(before), { weekly: 1545, cap: 1545, permission: 1986.43, surplus: 2932.06, afterDeductions: 2932.06 },
    'hand values without a deposit');
  every(before, 225.62, 'no deposit');
  for (const [day, amount, control] of [[5, 1337.40, before], [5, 650, before], [5, 400, before], [7, 1337.40, late]]) {
    const reading = await read(day, unknown(5, amount)), why = 'unknown ' + amount + ' read on day ' + day;
    every(reading, null, why);
    assert.equal(Answer.fromRefreshedState(reading.data).extraDebtAllocation.status, 'unavailable', why + ': status');
    assert.deepEqual(plan(reading), plan(control), why + ': the plan figures do not move');
  }
  // Identified: the amounts are back at once.
  const identified = await read(5, [atSource(4, 1337.40), ...moved(5, 1337.40)]);
  every(identified, 6.59, 'identified');
  assert.equal(plan(identified).permission, 1992.86, 'identified: permission as before');
}

module.exports = { proveSecondEarnerUnprovenCreditMovable, every };
