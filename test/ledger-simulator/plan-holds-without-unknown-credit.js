'use strict';

// A credit into Bills that nobody has identified could make the whole plan "hold", although the weekly cap and each planned purchase
// already left it out. Rule (amendment 3.3, decision 4): no spending permission from unidentified evidence. `holds` reads as it would
// without the credit; it does not go blank. When the credit is named, or proven to be pay, the money counts again.
//
// Hand values, the world of second-earner-pay-by-payer (seed 73), read Fri 2026-10-16, with one purchase planned for December 1.
//   Cash up to December 1, before the purchase and the weekly budget: 16,548.48 (the sum is in purchase-margin-without-unknown-credit).
//   The plan holds when nothing is short at the weekly cap. 47 days = 47 / 7 weeks.
//   900:    cap 1,510 = 10,138.57. 16,548.48 - 10,138.57 - 900 = 5,509.91 to spare: holds, in every shape.
//   16,500: 48.48 left for 47 days is 7.22 a week, so the cap is 5 = 33.57, and 14.91 to spare: holds. Taking 400 off that did not
//           come in would leave 385.09 short, so money that only passed through Bills must not be taken off.
//   17,500: cap 0. 16,548.48 - 17,500 = 951.52 short: does not hold. An unknown 1,337.40 on top would hide it (385.88 to spare).
//           Named: 385.88 for 47 days is 57.47 a week, so the cap is 55 = 369.29, and 16.59 to spare: holds.
const assert = require('node:assert/strict');
const path = require('node:path');
const Assistant = require('../../scripts/assistant-packet');
const { readForecastEngineSource, compileForecastEngineSource } = require('../lib/engine-source');
const { read, pay, atSource, moved } = require('./second-earner-pay-by-payer');

let nextId = 957000;
const row = (key, amount, when, label = 'Transfer', payee = 'Invented sender') => ({ id: ++nextId, key, cents: Math.round(amount * 100), label, payee, when, sync: when });
const credit = (amount, label, payee) => row('bills', -amount, 5, label, payee);
const passed = (amount, into, out) => [row('bills', -amount, into), row('bills', amount, out)];

const UNKNOWN = { 'not filed': () => [credit(1337.40, 'Uncategorised')], 'filed under Payroll by a stranger': () => [credit(1337.40, 'Payroll', 'Invented stranger')],
  'an unmatched transfer': () => [credit(400)], 'an unmatched transfer, larger': () => [credit(1337.40)],
  // The bank's reference proves the move between the two accounts, but not who paid the money in.
  'a stranger\'s deposit moved in with the bank reference': () => [atSource(6, 1337.40, 'Invented stranger'), ...moved(7, 1337.40)] };
const NO_NEW_MONEY = { 'in, and out the next day': () => passed(400, 6, 7), 'in, and out the same day': () => passed(400, 6, 6),
  'in, and out two days later': () => passed(1337.40, 5, 7), 'out, and in again': () => passed(400, 7, 5),
  'an own-account top-up with the bank reference': () => [row('weekly', 400, 7, 'Transfer', 'QX731 TFR-TO'), row('bills', -400, 7, 'Transfer', 'QX731 TFR-FR')] };
const IDENTIFIED = { 'named as a reimbursement': () => [credit(1337.40, 'Reimbursement')], 'the proven pay': () => [pay(6, 1337.40)] };

async function observed(rows, amount) {
  const reading = await read(7, rows, undefined, w => w.commitments.push({ id: 'purchase', label: 'Invented later purchase', amount,
    date: '2026-12-01', confidence: 'estimated', adjustable: false }));
  assert.equal(reading.plan, 'live');
  return reading;
}
async function verdict(rows, amount) {
  const { data, recommendation } = await observed(rows, amount);
  const { forecast } = Assistant.buildPacket({ data, periods: null, questionsMarkdown: '' });
  assert.equal(forecast.recommendation.holds, recommendation.holds, 'the assistant repeats the plan');
  return { cap: recommendation.weekly, holds: recommendation.holds };
}

async function provePlanHoldsWithoutUnknownCredit() {
  for (const [amount, plain, identified] of [
    [900, { cap: 1510, holds: true }, { cap: 1540, holds: true }],
    [16500, { cap: 5, holds: true }, null],
    [17500, { cap: 0, holds: false }, { cap: 55, holds: true }]]) {
    assert.deepEqual(await verdict([], amount), plain, amount + ': hand values without a credit');
    for (const [why, rows] of Object.entries({ ...UNKNOWN, ...NO_NEW_MONEY })) assert.deepEqual(await verdict(rows(), amount), plain, amount + ', ' + why);
    if (identified) for (const [why, rows] of Object.entries(IDENTIFIED)) assert.deepEqual(await verdict(rows(), amount), identified, amount + ', ' + why);
  }
  await proveCheckedAgainOnlyBesideAnUnknownCredit();
}

// The second calculation costs a full walk of the plan, so it runs once beside an unknown credit and never otherwise. Counted in a copy
// of the same engine: a protected check that walks the plan itself (no walk handed in) and is not a step of the weekly search.
async function proveCheckedAgainOnlyBesideAnUnknownCredit() {
  const CHECK = '  function protectedPlanCheck(plan, asOf, opts) {', source = readForecastEngineSource();
  assert.equal(source.split(CHECK).length, 2, 'the protected check is found once');
  const Counted = compileForecastEngineSource(source.replace(CHECK, CHECK + ' if (opts?.seq && !opts.sim && !opts.heldOtherIncomeReuse) globalThis.__holdsChecks++;'),
    module, path.join(__dirname, '..', '..', 'public', 'forecast-holds-count.js'));
  const again = async rows => {
    const { data, recommendation } = await observed(rows, 900);
    globalThis.__holdsChecks = 0;
    try {
      const advice = Counted.recommend(data.plan, Counted.budgetAsOf(data), Counted.budgetRecommendInputs(data));
      assert.equal(advice.holds, recommendation.holds, 'the copy gives the same answer');
      return globalThis.__holdsChecks;
    } finally { delete globalThis.__holdsChecks; }
  };
  assert.equal(await again([]), 0, 'no credit: not worked out again');
  for (const [why, rows] of Object.entries({ ...NO_NEW_MONEY, ...IDENTIFIED })) assert.equal(await again(rows()), 0, why + ': not worked out again');
  for (const [why, rows] of Object.entries(UNKNOWN)) assert.equal(await again(rows()), 1, why + ': worked out once more');
}

module.exports = { provePlanHoldsWithoutUnknownCredit };
