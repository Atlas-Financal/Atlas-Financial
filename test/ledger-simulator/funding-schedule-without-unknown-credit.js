'use strict';

// Credits into Bills that nobody has identified made the payday schedule put in the whole price of a purchase, "funded by November 20",
// beside a verdict of FUNDING GAP. Rule (amendment 3.3, decision 4): no spending permission from unidentified evidence. The schedule
// now walks the cash without such credits, as the verdict and the margin beside it already do. Nothing goes blank.
//
// Hand values, the world of second-earner-pay-by-payer (seed 73), read Fri 2026-10-16, with one purchase planned for December 1. The
// schedule puts money in on the first earner's paydays: October 23, November 6 and 20.
//   Cash 8,895.77. Card and line minimums 126.30 on October 18 and November 18, a dated cost 254.82 on October 21, bills 78.90 on
//   November 12. Pay 2,314.42 on each payday and 1,300.00 on November 15. Kept for card purchases not yet paid: 4.23.
//   17,500, weekly budget 0:
//     October 23 can put in 8,895.77 - 126.30 - 254.82 + 2,314.42 - 4.23 = 10,824.84.
//     November 6 to 19 adds 2,314.42 + 1,300.00 - 78.90 - 126.30 = 3,409.22, and November 20 adds 2,314.42.
//     So October 23 needs 17,500 - 3,409.22 - 2,314.42 = 11,776.36 and is 951.52 short, the same shortfall as the verdict. The schedule
//     stops there: 10,824.84 is put in and 17,500 - 10,824.84 = 6,675.16 is left to find.
//   17,500 with 1,337.40 named: the budget is 55 a week. October 23 can put in 10,824.84 + 1,337.40 - 165.00 = 11,997.24 and needs
//     17,500 - (3,409.22 - 110.00) - (2,314.42 - 110.00) = 11,996.36. November 6 needs 3,299.22, but before the 1,300.00 of November 15
//     there is only 11,997.24 + 2,314.42 - 78.90 - 70.72 (nine days, rounded up) - 11,996.36 = 2,165.68: 1,133.54 short on that payday,
//     although the purchase is funded by December 1 (16.59 to spare). Known and older: the schedule gives the mid-period pay no payday
//     of its own. It reads low, never "funded by" beside a gap in the verdict. More named money raises the budget and leaves it so.
//   900: the budget is 1,510 a week. November 6 to 19 leaves 3,409.22 - 3,020.00 = 389.22 and November 20 nothing, so October 23 puts in
//     900 - 389.22 = 510.78. Named: 1,540 a week, 329.22 and 570.78. Funded by November 6.
const assert = require('node:assert/strict');
const path = require('node:path');
const { readForecastEngineSource, compileForecastEngineSource } = require('../lib/engine-source');
const { read, pay } = require('./second-earner-pay-by-payer');

let nextId = 961000;
const row = (amount, when, label = 'Uncategorised', payee = 'Invented sender') => ({ id: ++nextId, key: 'bills', cents: Math.round(amount * 100), label, payee, when, sync: when });
const cents = value => value == null ? value : Math.round(value * 100) / 100;

const UNKNOWN = { 'two not filed': () => [row(-1337.40, 5), row(-1337.40, 6)], 'two on one day': () => [row(-1337.40, 5), row(-1337.40, 5)],
  'one not filed': () => [row(-1337.40, 5)], 'one unmatched transfer': () => [row(-400, 5, 'Transfer')],
  'one filed under Payroll by a stranger': () => [row(-1337.40, 5, 'Payroll', 'Invented stranger')] };
const NO_NEW_MONEY = { 'in and out of Bills': () => [row(-400, 6, 'Transfer'), row(400, 7, 'Transfer')] };
const IDENTIFIED = { 'named as a reimbursement': () => [row(-1337.40, 5, 'Reimbursement')], 'the proven pay': () => [pay(6, 1337.40)],
  'one named beside one unknown': () => [row(-1337.40, 5, 'Reimbursement'), row(-1337.40, 6)] };

const observed = (rows, amount, day = 7) => read(day, rows, undefined, w => w.commitments.push({ id: 'purchase', label: 'Invented later purchase', amount,
  date: '2026-12-01', confidence: 'estimated', adjustable: false }));

// The purchase's goal row, with the verdict and margin of the plan beside it.
async function goal(rows, amount, day) {
  const { plan, recommendation } = await observed(rows, amount, day), mine = list => list.find(item => item.id === 'purchase');
  assert.equal(plan, 'live');
  const schedule = recommendation.planSpendPaydayFunding, cost = mine(schedule.costs), planned = mine(recommendation.majorPlans);
  const short = schedule.gap?.affected.includes('purchase') ? schedule.gap.shortBy : 0;
  assert.equal(cost.verdict, planned.verdict, 'the goal row repeats the verdict');
  if (planned.verdict === 'FUNDING GAP') {
    assert.deepEqual([cost.projectedFullyFunded, short], [null, cents(-planned.margin)], 'never "funded by" beside a gap, and one shortfall');
  }
  return { verdict: cost.verdict, margin: cents(planned.margin), putIn: Array.from(cost.contributions, part => [part.payday, part.amount]),
    left: cost.remainingAfterSchedule, fundedBy: cost.projectedFullyFunded, short };
}

async function proveFundingScheduleWithoutUnknownCredit() {
  for (const [amount, plain, identified] of [
    [17500, { verdict: 'FUNDING GAP', margin: -951.52, putIn: [['2026-10-23', 10824.84]], left: 6675.16, fundedBy: null, short: 951.52 },
      { verdict: 'ON TRACK', margin: 16.59, putIn: [['2026-10-23', 11996.36], ['2026-11-06', 2165.68]], left: 3337.96, fundedBy: null, short: 1133.54 }],
    [900, { verdict: 'ON TRACK', margin: 5509.91, putIn: [['2026-10-23', 510.78], ['2026-11-06', 389.22]], left: 0, fundedBy: '2026-11-06', short: 0 },
      { verdict: 'ON TRACK', margin: 6645.88, putIn: [['2026-10-23', 570.78], ['2026-11-06', 329.22]], left: 0, fundedBy: '2026-11-06', short: 0 }]]) {
    assert.deepEqual(await goal([], amount), plain, amount + ': hand values without a credit');
    for (const [why, rows] of Object.entries({ ...UNKNOWN, ...NO_NEW_MONEY })) assert.deepEqual(await goal(rows(), amount), plain, amount + ', ' + why);
    for (const [why, rows] of Object.entries(IDENTIFIED)) assert.deepEqual(await goal(rows(), amount), identified, amount + ', ' + why);
  }
  // Read on the first earner's payday, where the schedule also has to agree with that day's allocation: the same as without the credits.
  // 11,000 went blank beside them before, and 9,000 read as funded by November 20.
  for (const amount of [9000, 11000]) {
    const without = await goal([], amount, 0);
    assert.equal(without.fundedBy, null);
    assert.deepEqual(await goal([row(-1337.40, -1), row(-1337.40, -2)], amount, 0), without, amount + ' on a payday');
  }
  await proveWalkedAgainOnlyBesideAnUnknownCredit();
}

// The walk without the credit is one more, and only beside an unknown credit. Counted in a copy of the same engine: walks that leave
// unknown credits out and are neither a step of the weekly search nor a plan check. The purchase verdicts make the others.
async function proveWalkedAgainOnlyBesideAnUnknownCredit() {
  const WALK = '  function simulateModel(plan, asOf, opts) {', source = readForecastEngineSource();
  assert.equal(source.split(WALK).length, 2, 'the walk is found once');
  const Counted = compileForecastEngineSource(source.replace(WALK, WALK + ' if (opts?.unprovenCreditOut && !opts.seq) globalThis.__scheduleWalks++;'),
    module, path.join(__dirname, '..', '..', 'public', 'forecast-schedule-count.js'));
  const walks = async rows => {
    const { data } = await observed(rows, 900);
    globalThis.__scheduleWalks = 0;
    try {
      Counted.recommend(data.plan, Counted.budgetAsOf(data), Counted.budgetRecommendInputs(data));
      return globalThis.__scheduleWalks;
    } finally { delete globalThis.__scheduleWalks; }
  };
  const plain = await walks([]);
  for (const [why, rows] of Object.entries({ ...NO_NEW_MONEY, 'named as a reimbursement': IDENTIFIED['named as a reimbursement'] })) assert.equal(await walks(rows()), plain, why + ': no extra walk');
  for (const [why, rows] of Object.entries(UNKNOWN)) assert.equal(await walks(rows()), plain + 1, why + ': one extra walk');
}

module.exports = { proveFundingScheduleWithoutUnknownCredit };
