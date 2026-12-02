'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');

const DAY = '2026-09-20';
const MINIMUM = 25;
const PURCHASES = 300;
const PAYMENT = 100;
const PARTIAL_PAYMENT = 15;
const CARD_BEFORE_PURCHASES = 400;
const BILLS_BEFORE = 2000;
const WEEKLY_CASH = 100;
const PERIODS = { monthly: [] };
const IDENTITY_FILE = path.resolve(__dirname, '../../docs/connectivity/transaction-identity.json');
const IDENTITY = { rules: [], billPaymentPayees: [] };

function inventedWorld() {
  // The older fixture imports the identity file. Supply an invented identity
  // before loading it, including under the simulator's household-input guard.
  const read = fs.readFileSync;
  fs.readFileSync = function (file, ...args) {
    if (typeof file === 'string' && path.resolve(file) === IDENTITY_FILE) return JSON.stringify(IDENTITY);
    return read.call(this, file, ...args);
  };
  try {
    return require('../fixtures/card-coverage-aggregate-world').world;
  } finally {
    fs.readFileSync = read;
  }
}

function payment(amount, { pending = false, proved = true } = {}) {
  const debitName = 'AB123 TFR-TO C/C';
  const creditName = proved ? 'PAYMENT - THANK YOU' : 'Invented unproved credit';
  const details = name => ({ payee: name, original_name: name, category_name: 'Transfer',
    is_pending: pending, status: pending ? 'pending' : 'reviewed' });
  return [
    ['bills', amount, DAY, 'cash', details(debitName)],
    ['card', -amount, DAY, 'credit', details(creditName)],
  ];
}

function readTrajectory(world, rows, postedPayment) {
  const input = world([['card', PURCHASES, DAY, 'purchase'], ...rows], {
    asOf: DAY, minimumDate: DAY, edit(example) {
      example.identity = IDENTITY;
      example.payload.accounts[0].balance = BILLS_BEFORE - postedPayment;
      example.payload.accounts[1].balance = WEEKLY_CASH;
      example.payload.accounts[3].balance = CARD_BEFORE_PURCHASES + PURCHASES - postedPayment;
      for (const account of example.payload.accounts) account.last_fetch = DAY + 'T17:00:00Z';
    },
  });
  const { data } = Live.fromObservation(input);
  const advice = Forecast.recommend(data.plan, DAY, Forecast.budgetRecommendInputs(data, { periods: PERIODS }));
  const due = advice.payPeriodViews.find(view => view.role === 'active').bills.find(row => row.id === 'travel');
  return { due, coverage: advice.cardPurchaseCoverage };
}

function proveRoadAheadPaidCardMinimum() {
  const world = inventedWorld();
  const normal = readTrajectory(world, [], 0);
  const proved = readTrajectory(world, payment(PAYMENT), PAYMENT);
  const partial = readTrajectory(world, payment(PARTIAL_PAYMENT), PARTIAL_PAYMENT);
  const unproved = readTrajectory(world, payment(PAYMENT, { proved: false }), PAYMENT);
  const pending = readTrajectory(world, payment(PAYMENT, { pending: true }), 0);

  assert.equal(normal.due.remaining, MINIMUM);
  assert.equal(proved.due.remaining, 0);
  assert.equal(proved.due.actual, MINIMUM);
  assert.equal(partial.due.remaining, MINIMUM - PARTIAL_PAYMENT);
  assert.equal(pending.due.remaining, MINIMUM);
  assert.equal(unproved.due.remaining, MINIMUM);
  assert.equal(pending.coverage.status, 'unavailable', 'the pending payment leaves card coverage on full hold');
}

module.exports = { proveRoadAheadPaidCardMinimum };

if (require.main === module) {
  proveRoadAheadPaidCardMinimum();
  console.log('PASS #1723 paid card minimum');
}
