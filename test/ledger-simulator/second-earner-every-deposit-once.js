'use strict';

// A deposit proven to be from the second earner's payer is money received even when it is not a whole pay. It was either
// ignored (a transfer) or added on top of the whole planned pay (a direct deposit of less than half: 600 + 1,300 = 1,900).
// Rule (job D follow-up, ruling 2): "Each proven-payer deposit counts once at its real amount, and only the rest of that
// payday's plan stays planned, never below zero." When two rows could be the same money, only what is certain counts.
//
// Hand arithmetic, the world of second-earner-pay-by-payer (seed 73), payday Thu 2026-10-15, planned pay 1,300.00:
//   first earner 2,314.42; deductions 682.36; the plan is 3,614.42 and Surplus 2,932.06.
//   650 received + 650 planned = 1,300; 600 + 700 = 1,300; 400 + 300 received + 600 planned = 1,300: the plan's own totals.
//   1,337.40 + 400 = 1,737.40, nothing planned: income 4,051.82, Surplus 3,369.46.
//   1,337.40 + 1,290 = 2,627.40, nothing planned: income 4,941.82, Surplus 4,259.46.
//   2,600 (twice the plan), nothing planned: income 4,914.42, Surplus 4,232.06.
const assert = require('node:assert/strict');
const { date } = require('./household');
const { read, atSource, moved, pay } = require('./second-earner-pay-by-payer');

const PERIOD = '2026-10-09', NEXT = '2026-10-23';
const PLAN = [3614.42, 2932.06], ONCE = [3651.82, 2969.46];

function counted(reading, day, deposits, rest, [income, surplus], why) {
  assert.deepEqual([reading.asOf, reading.plan], [date(day), 'live'], why + ': the page is on today');
  const view = reading.period(PERIOD);
  assert.deepEqual(view.pay.filter(row => row.actual != null).map(row => -row.actual), deposits, why + ': each deposit once');
  assert.deepEqual(view.pay.filter(row => row.actual == null).map(row => row.amount), rest ? [rest] : [], why + ': the rest of the plan');
  assert.deepEqual([view.income, view.surplus], [income, surplus], why + ': income and Surplus');
  assert.equal(view.other, 0, why + ': never also Other income');
  assert.equal(reading.period(NEXT).income, 2314.42, why + ': the next period is untouched');
  assert.deepEqual(reading.first, ['2026-10-09:2314.42'], why + ': the first earner is unchanged');
}

async function proveSecondEarnerEveryDepositOnce() {
  const packet = (when, amount) => [atSource(when, amount), ...moved(when, amount)];
  counted(await read(7, [pay(6, 650)]), 7, [650], 650, PLAN, 'half the plan, paid into Bills');
  const half = await read(5, [atSource(4, 650), ...moved(5, 650)]);
  counted(half, 5, [650], 650, PLAN, 'half the plan, moved in the day before payday');
  assert.equal(half.recommendation.defaultView.billsAccountPeriodBalance.futureIncome, 0, 'the rest is not added to projected cash');
  // Under half, so only this rule leaves the payday out: 700 more is not added to a balance that holds the 600.
  const less = await read(5, [atSource(4, 600), ...moved(5, 600)]);
  counted(less, 5, [600], 700, PLAN, 'less than half, moved in the day before payday');
  assert.equal(less.recommendation.defaultView.billsAccountPeriodBalance.futureIncome, 0, 'less than half: not added to projected cash');
  assert.match(half.html, /data-source="stackSummary\.income\.\w+\.amount">\$1,300<\/span>/, 'the pay line prints received plus planned');
  counted(await read(7, [pay(6, 600)]), 7, [600], 700, PLAN, 'less than half, paid into Bills');
  counted(await read(7, [pay(6, 400), pay(7, 300)]), 7, [400, 300], 600, PLAN, 'two part payments');
  counted(await read(7, [...packet(6, 1337.40), ...packet(7, 400)]), 7, [1337.4, 400], 0, [4051.82, 3369.46], 'a whole pay and an extra');
  for (const day of [7, 12]) {
    counted(await read(day, [pay(6, 1337.40), pay(7, 1290)]), day, [1337.4, 1290], 0, [4941.82, 4259.46], 'two whole pays read on day ' + day);
  }
  counted(await read(7, packet(6, 2600)), 7, [2600], 0, [4914.42, 4232.06], 'twice the plan');

  // More than one row could be the same money. One employer deposit, two equal transfers: the deposit counts once.
  counted(await read(6, [atSource(4, 1337.40), ...moved(4, 1337.40), ...moved(5, 1337.40)]), 6, [1337.4], 0, ONCE,
    'two equal transfers for one deposit');
  // Two equal employer deposits, one transfer: one of them has landed, whichever it is.
  counted(await read(6, [atSource(4, 1337.40), atSource(5, 1337.40), ...moved(5, 1337.40)]), 6, [1337.4], 0, ONCE,
    'one transfer that fits two deposits');
  // Both transfers of one part payment: 650 once, never 1,300.
  counted(await read(6, [atSource(4, 650), ...moved(4, 650), ...moved(5, 650)]), 6, [650], 650, PLAN, 'two equal transfers for half a pay');
  // The two equal transfers fall in different pay periods, so which one carried the money is not certain: neither counts.
  // Changed expectation (independent check of job D). It was 3,651.82 for the payday (Oct 23), from the deposit at the source. "Pay
  // sitting only in the other household account changes nothing yet": the plan stands, 2,314.42 + 1,300.00 = 3,614.42.
  const split = await read(14, [atSource(13, 1337.40), ...moved(13, 1337.40), ...moved(14, 1337.40)], 23);
  assert.deepEqual([split.asOf, split.plan, split.pays], [date(14), 'live', []], 'an uncertain period holds nothing');
  assert.deepEqual([split.period(PERIOD).income, split.period(NEXT).income], [2314.42, 3614.42], 'an uncertain period: the plan stands');
  assert.equal(split.period(NEXT).row.alreadyInCash, false);
}

module.exports = { proveSecondEarnerEveryDepositOnce };
