'use strict';

// The assistant packet gives the lowest balance Forecast sees ahead and the day it falls on. A credit into Bills that nobody has
// identified raised it, so a plan that runs out of money looked as if it never did. Rule (amendment 3.3, decision 4): no spending
// permission from unidentified evidence. The lowest balance is now read on the walk without such credits, which the payday schedule
// already makes, so no walk is added. Nothing goes blank.
//
// Hand values, the world of second-earner-pay-by-payer (seed 73), read Fri 2026-10-16, a 17,500 purchase on December 1, weekly budget 0
// (the sums are in purchase-margin-without-unknown-credit):
//   8,895.77 cash + 6,943.26 + 1,300.00 pay - 252.60 minimums - 254.82 - 78.90 = 16,552.71 before the purchase. The 4.23 kept for card
//   purchases is still in the bank, so it is in the balance. 16,552.71 - 17,500 = -947.29 on December 1, the lowest day.
//   1,337.40 named: the budget is 55 a week, seven weeks to December 3, the day before the next pay: 385.00.
//     -947.29 + 1,337.40 - 385.00 = 5.11 on December 3.
const assert = require('node:assert/strict');
const path = require('node:path');
const Assistant = require('../../scripts/assistant-packet');
const { readForecastEngineSource, compileForecastEngineSource } = require('../lib/engine-source');
const { read } = require('./second-earner-pay-by-payer');
const { printedCash, SHAPES, UNKNOWN } = require('./bills-shortfall-without-unknown-credit');

const observed = (shape, amount, date) => read(7, SHAPES[shape](), undefined, w => w.commitments.push({ id: 'purchase', label: 'Invented purchase', amount, date,
  confidence: 'estimated', adjustable: false }));
async function lowest(shape, amount, date) {
  const { data, plan, recommendation } = await observed(shape, amount, date), { min } = recommendation.knowledge;
  assert.equal(plan, 'live');
  const { horizon } = Assistant.buildPacket({ data, periods: null, questionsMarkdown: '' }).forecast;
  assert.deepEqual([horizon.minBalance, horizon.minDate], [Math.round(min.balance * 100) / 100, min.date], 'the assistant repeats the forecast');
  return [horizon.minBalance, horizon.minDate];
}

async function proveLowestBalanceWithoutUnknownCredit() {
  assert.deepEqual(await lowest('none', 17500, '2026-12-01'), [-947.29, '2026-12-01'], 'hand value without a credit');
  assert.deepEqual(await lowest('named 1337.40', 17500, '2026-12-01'), [5.11, '2026-12-03'], 'the credit is named');
  for (const [amount, date] of [[17500, '2026-12-01'], [9000, '2026-10-20'], [6500, '2026-10-20'], [900, '2026-12-01']]) {
    const plain = await lowest('none', amount, date);
    for (const shape of [...Object.keys(UNKNOWN), 'out of Bills and back in']) assert.deepEqual(await lowest(shape, amount, date), plain, amount + ', ' + shape);
  }
  // Beside it, the panel and the marker: this purchase is after the period, so the period is covered, and the marker stays on.
  for (const shape of ['none', 'unfiled 1337.40', 'unfiled 400', 'named 1337.40', 'out of Bills and back in']) {
    const { cash, payday } = await printedCash(shape, 17500, '2026-12-01');
    assert.deepEqual([cash.status, cash.warned, payday], ['covered', false, true], '17500, ' + shape);
  }
  await proveNoWalkIsAdded();
}

// Counted in a copy of the same engine: walks that leave unknown credits out and are neither a step of the weekly search nor a plan check.
// None without an unknown credit, and beside one the single walk of the payday schedule. The purchase verdicts make the others.
async function proveNoWalkIsAdded() {
  const WALK = '  function simulateModel(plan, asOf, opts) {', source = readForecastEngineSource();
  assert.equal(source.split(WALK).length, 2);
  const Counted = compileForecastEngineSource(source.replace(WALK, WALK + ' if (opts?.unprovenCreditOut && !opts.seq) globalThis.__lowestWalks++;'),
    module, path.join(__dirname, '..', '..', 'public', 'forecast-lowest-count.js'));
  const walks = async shape => {
    const { data } = await observed(shape, 900, '2026-12-01');
    globalThis.__lowestWalks = 0;
    try {
      Counted.recommend(data.plan, Counted.budgetAsOf(data), Counted.budgetRecommendInputs(data));
      return globalThis.__lowestWalks;
    } finally { delete globalThis.__lowestWalks; }
  };
  const plain = await walks('none');
  assert.equal(plain, 1, 'without a credit only the purchase verdict makes one');
  for (const shape of ['named 1337.40', 'out of Bills and back in']) assert.equal(await walks(shape), plain, shape + ': no extra walk');
  for (const shape of Object.keys(UNKNOWN)) assert.equal(await walks(shape), plain + 1, shape + ': only the walk of the schedule');
}

module.exports = { proveLowestBalanceWithoutUnknownCredit };
