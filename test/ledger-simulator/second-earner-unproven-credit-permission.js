'use strict';

// A credit into Bills that nothing proves to be the second pay moved the weekly spending cap, up or down, before anyone knew
// what it was. Rule (amendment 3.3, decision 4): "no spending permission, transfer or sweep amount, and no card minimum marked
// paid, from unidentified evidence. Money that can be moved follows the real account balance."
//
// Hand values, the world of second-earner-pay-by-payer (seed 73). Without any deposit, read Wed 2026-10-14, 9 days are left in
// the pay period and the cap is 1,545 a week: 1,545 x 9 / 7 = 1,986.43. An unidentified credit must leave both as they are,
// whatever its size, so the control is the answer. Proven, the 1,337.40 is 37.40 over plan and lifts the cap one step of 5:
// 1,550 x 9 / 7 = 1,992.86. The Bills balance shows the credit in every case: 6,837.41 + 1,337.40 = 8,174.81.
const assert = require('node:assert/strict');
const { read, atSource, moved } = require('./second-earner-pay-by-payer');

const facts = reading => ({ weekly: reading.recommendation.weekly, cap: reading.recommendation.paydayAllocation.weeklyCap,
  permission: reading.recommendation.paydayAllocation.spendPermission,
  bills: reading.recommendation.defaultView.billsAccountPeriodBalance.observedCash });
const unknown = (when, amount) => [atSource(when, amount, 'Invented stranger'), ...moved(when, amount)];

async function proveSecondEarnerUnprovenCreditPermission() {
  const unchanged = async (day, rows, amount, control, why) => {
    const reading = await read(day, rows), now = facts(reading);
    assert.equal(reading.plan, 'live', why);
    assert.deepEqual([now.weekly, now.cap, now.permission], [control.weekly, control.cap, control.permission], why + ': permission');
    assert.equal(Math.round(now.bills * 100), Math.round((control.bills + amount) * 100), why + ': the real balance shows the credit');
  };
  const before = facts(await read(5, []));
  assert.deepEqual(before, { weekly: 1545, cap: 1545, permission: 1986.43, bills: 6837.41 }, 'hand values without a deposit');
  for (const amount of [1337.40, 650, 400]) await unchanged(5, unknown(5, amount), amount, before, 'unknown ' + amount + ' the day before payday');
  await unchanged(5, [atSource(4, 1337.40), ...moved(5, 1330)], 1330, before, 'a transfer short of the deposit');

  // Identified: the same transfer, now matched to the payer's deposit. Permission rises then.
  const proven = facts(await read(5, [atSource(4, 1337.40), ...moved(5, 1337.40)]));
  assert.deepEqual(proven, { weekly: 1550, cap: 1550, permission: 1992.86, bills: 8174.81 }, 'proven: permission rises');

  // The payday passing identifies nothing: the credit stays out for the rest of the pay period.
  const after = facts(await read(7, []));
  await unchanged(7, unknown(5, 1337.40), 1337.40, after, 'the same credit read after payday');
  const identified = facts(await read(7, [atSource(4, 1337.40), ...moved(5, 1337.40)]));
  assert.ok(identified.weekly > after.weekly, 'proven after payday: permission rises');
}

module.exports = { proveSecondEarnerUnprovenCreditPermission };
