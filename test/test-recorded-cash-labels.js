'use strict';
// Forecast's recorded-cash figures: the spendable starting cash counts the native Bills and Weekly accounts and leaves the
// designated reserve out, and the Bills-only Current Balance stays separate. The old Budget page's cash-scope note and
// recorded-balance history rendering retired with that page.
const assert = require('node:assert/strict');
const F = require('../public/forecast'), fx = require('./fixtures/recorded-cash-labels-data');
let checks = 0; const eq = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks++; };
const data = fx.data(), before = JSON.stringify(data);
eq(F.startingCashAmount(data.plan), 1375, 'independent native Bills1215 plus Weekly160; Reserve973.58 excluded');
const advice = F.recommend(data.plan, data.meta.asOf, { debts: data.debts,
  operatingPlan: data.liveOverlay.operatingPlan, observedCash: data.liveOverlay.observedCash,
  currentPeriodActuals: data.liveOverlay.currentPeriodActuals });
eq(advice.paydayAllocation.liveCurrentBalance, 1215, 'Bills-only Current Balance remains separate');
eq(JSON.stringify(data), before, 'selectors leave canonical-shaped fixture immutable');
console.log('PASS recorded cash labels: ' + checks + ' assertions; native chequing scope and Bills-only Current Balance');
