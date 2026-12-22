'use strict';

// The second pay near a period boundary was counted with its payday, not where the money arrived, and once it was in the
// next period's opening balance the planned close added it again.
// Rule (job D follow-up, ruling 3): "The second pay belongs to the period in which it lands in BILLS. One carried in from
// the source account counts in the period the transfer reaches Bills." The second sentence gave way on 2026-12-22 (D175, the lead's word): a deposit
// proven to be the pay stays with its payday's own period, and the later move adds nothing. Paid straight into Bills, it still counts where it lands.
//
// Hand arithmetic, the world of second-earner-pay-by-payer (seed 73). Period A is Oct 9 to Oct 22, period B starts Fri Oct 23.
//   Each period has the first earner's 2,314.42. With the second pay 1,337.40: 3,651.82; with 1,300.00: 3,614.42.
//   Period A Surplus: 3,651.82 - 682.36 = 2,969.46; 3,614.42 - 682.36 = 2,932.06; without the pay 1,632.06.
//   Under plan, 1,262.60: 3,577.02 and Surplus 2,894.66. It is the whole pay, so the other 37.40 of the plan is not still due.
const assert = require('node:assert/strict');
const { date } = require('./household');
const { read, atSource, moved, pay } = require('./second-earner-pay-by-payer');

const A = '2026-10-09', B = '2026-10-23', ONE = 2314.42;

async function proveSecondEarnerPayByLanding() {
  const incomes = async (day, rows, payday) => {
    const reading = await read(day, rows, payday);
    assert.deepEqual([reading.asOf, reading.plan], [date(day), 'live'], 'the page is on today');
    assert.deepEqual([reading.period(A).other, reading.period(B).other], [0, 0], 'the pay is never Other income');
    return { reading, got: [reading.period(A).income, reading.period(B).income] };
  };
  for (const [amount, total, surplus] of [[1337.40, 3651.82, 2969.46], [1300, 3614.42, 2932.06], [1262.60, 3577.02, 2894.66]]) {
    // Payday Fri Oct 23. In Bills on Thu Oct 22: period A has it, on that day and on later reads.
    const early = [atSource(12, amount), ...moved(13, amount)];
    for (const rows of [early, [pay(13, amount)]]) {
      const { reading, got } = await incomes(13, rows, 23);
      assert.deepEqual(got, [total, ONE], amount + ': the period it lands in, and the planned payday not also counted');
      assert.equal(reading.period(A).surplus, surplus, amount + ': Surplus of the period it lands in');
      for (const day of [15, 20]) {
        assert.deepEqual((await incomes(day, rows, 23)).got, [total, ONE], amount + ': the same on a later read, day ' + day);
      }
    }
    // Payday Thu Oct 22, deposited that day and moved to Bills on Fri Oct 23: period A keeps it, on that day and later.
    const late = [atSource(13, amount), ...moved(14, amount)];
    for (const day of [14, 15, 20]) {
      assert.deepEqual((await incomes(day, late, 22)).got, [total, ONE], amount + ': deposited before the boundary, moved after it, read on day ' + day);
    }
    assert.deepEqual((await incomes(15, [pay(14, amount)], 22)).got, [ONE, total], amount + ': paid straight into Bills after the boundary');

    // The planned close of period B counts the pay once. Its opening holds the early pay; a pay that lands on the first
    // day is added after it. Either way the same cash went through the account, so the close is the same.
    const closeEarly = (await incomes(15, early, 23)).reading.period(B).close;
    const closeOnTime = (await incomes(15, [atSource(13, amount), ...moved(14, amount)], 23)).reading.period(B).close;
    assert.ok(Number.isFinite(closeOnTime));
    assert.equal(closeEarly, closeOnTime, amount + ': the planned close counts the early pay once');
  }
  // Inside one period the pay stays with its payday, whichever side of it the money lands.
  assert.deepEqual((await incomes(7, [atSource(4, 1337.40), ...moved(5, 1337.40)], 15)).reading.pays, ['2026-10-15:1337.4']);
}

module.exports = { proveSecondEarnerPayByLanding };
