'use strict';

// The second pay is known by who paid it. A pay that lands in another household account reaches Bills as a transfer, and an equal
// amount near the payday was enough to call that transfer the pay. An independent check found two such transfers, with nothing
// tying them to the deposits, raising Surplus from 2,932.06 to 4,259.46. Tech lead ruling: a move into Bills with no shared
// reference proves nothing, whatever its amount, apart from the older rule for a transfer of the planned amount.
// Since 2026-12-22 the deposit in the other account counts by itself, at the amount deposited, when it is the payday's only one and
// the bank's text says pay. Such a transfer still proves nothing: the figure stays the deposit's, once, and permission does not move.
//
// Hand arithmetic, the world of second-earner-pay-by-payer (seed 73), planned pay 1,300.00:
//   first earner 2,314.42; deductions 682.36. The plan: 2,314.42 + 1,300.00 = 3,614.42, less 682.36 = 2,932.06.
//   1,337.40 proven: 2,314.42 + 1,337.40 = 3,651.82, less 682.36 = 2,969.46.
//   2,600.00 proven: 2,314.42 + 2,600.00 = 4,914.42, less 682.36 = 4,232.06.
//   1,337.40 and 1,290.00, each proven: 2,314.42 + 2,627.40 = 4,941.82, less 682.36 = 4,259.46.
const assert = require('node:assert/strict');
const { date } = require('./household');
const { read, atSource, moved } = require('./second-earner-pay-by-payer');

const PERIOD = '2026-10-09', NEXT = '2026-10-23';
const PLAN = [3614.42, 2932.06], PAID = [3651.82, 2969.46];
const permission = ({ recommendation }) => [recommendation.weekly, recommendation.paydayAllocation.spendPermission];

function shows(reading, day, [income, surplus], why) {
  const view = reading.period(PERIOD);
  assert.deepEqual([reading.asOf, reading.plan], [date(day), 'live'], why + ': the page is on today');
  assert.deepEqual([view.income, view.surplus, view.other], [income, surplus, 0], why + ': income, Surplus and Other income');
}

async function proveSecondEarnerMoveNeedsReference() {
  const control = await read(7, []);
  shows(control, 7, PLAN, 'no deposit');
  assert.deepEqual(permission(control), [1530, 1530], 'hand values without a deposit');
  const unproven = async (rows, why, figures = PLAN) => {
    const reading = await read(7, rows);
    shows(reading, 7, figures, why);
    assert.equal(reading.period(PERIOD).pay.filter(row => row.actual != null).length, figures === PLAN ? 0 : 1, why + ': the deposit, once');
    assert.deepEqual(reading.pays, [], why + ': no transfer is taken for the pay');
    assert.deepEqual(permission(reading), permission(control), why + ': permission does not move');
  };
  // The payer is named in the other account only, and nothing ties the money that reached Bills to that deposit.
  await unproven([atSource(4, 1337.40), ...moved(5, 1337.40, null), atSource(5, 1290), ...moved(6, 1290, null)], 'two moves without a reference');
  // Changed expectation (2026-12-22): 1,337.40 was the plan too. Half the plan or twice it is still not one pay.
  for (const amount of [1337.40, 2600, 650]) await unproven([atSource(5, amount), ...moved(6, amount, null)], 'one move of ' + amount + ' without a reference',
    amount === 1337.40 ? PAID : PLAN);
  await unproven([atSource(5, 1337.40), ...moved(6, 1337.40, 'QX731', null)], 'the reference is only on the side that sent it', PAID);
  await unproven([atSource(5, 1337.40), ...moved(6, 1337.40, null, 'QX731')], 'the reference is only on the side that received it', PAID);
  await unproven([atSource(5, 1337.40), ...moved(6, 1337.40, 'QX731', 'QX944')], 'two different references', PAID);

  // Not in Bills yet. Changed expectation (2026-12-22): it was the plan for all three. Now the amount deposited, over and under plan;
  // 1,262.60: 2,314.42 + 1,262.60 = 3,577.02, less 682.36 = 2,894.66. Twice the plan is not one pay: the plan.
  for (const [amount, figures] of [[1337.40, PAID], [1262.60, [3577.02, 2894.66]], [2600, PLAN]]) {
    await unproven([atSource(6, amount)], amount + ' only in the other account', figures);
  }

  // Controls. The shape that really happens: the payer named in the other account, then the same amount in Bills 0, 1 or 2 days
  // later, one reference on both sides. Once, at the amount deposited.
  for (const days of [0, 1, 2]) {
    const paid = await read(7, [atSource(4, 1337.40), ...moved(4 + days, 1337.40)]);
    shows(paid, 7, PAID, 'moved after ' + days + ' days');
    assert.deepEqual(paid.pays, ['2026-10-15:1337.4'], 'moved after ' + days + ' days: one payday, once');
  }
  // Paid Oct 22, in Bills on the Oct 23 payday or the day after: the new period has it, the old one has only the first earner.
  for (const days of [1, 2]) {
    const across = await read(15, [atSource(13, 1337.40), ...moved(13 + days, 1337.40)], 23);
    assert.deepEqual([across.period(PERIOD).income, across.period(NEXT).income], [2314.42, 3651.82], 'across the period edge, ' + days);
  }
  // However far from the plan, and each proven deposit once.
  shows(await read(7, [atSource(5, 2600), ...moved(6, 2600)]), 7, [4914.42, 4232.06], 'twice the plan, proven');
  shows(await read(7, [atSource(4, 1337.40), ...moved(5, 1337.40), atSource(5, 1290), ...moved(6, 1290, 'QX944')]), 7,
    [4941.82, 4259.46], 'two deposits, each proven by its own reference');
  // The older rule for a transfer of the planned amount is unchanged: it needs no reference.
  assert.deepEqual((await read(7, [atSource(5, 1300), ...moved(6, 1300, null)])).pays, ['2026-10-15:1300'], 'the planned amount');
}

module.exports = { proveSecondEarnerMoveNeedsReference };
