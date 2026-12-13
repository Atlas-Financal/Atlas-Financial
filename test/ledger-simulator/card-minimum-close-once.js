'use strict';

// #2496. Income 1000 plus opening 500 less the larger of the 150 hold
// and grocery spending. Only the minimum above spending costs extra.
// The card still owes its minimum until a payment actually posts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');

const OPENING = 500;
const INCOME = 1000;
const MINIMUM = 25;
const GROCERIES = 150;
const IDENTITY_FILE = path.resolve(__dirname, '../../docs/connectivity/transaction-identity.json');
const IDENTITY = { rules: [], billPaymentPayees: [] };

function inventedWorld() {
  // The fixture imports the identity file. Supply an invented identity before loading it, including under the
  // simulator's household-input guard (as road-ahead-paid-card-minimum.js does).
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

function read(world, purchase) {
  const x = world(purchase ? [['card', purchase, null, 'purchase']] : [], { edit(example) {
    example.identity = IDENTITY;
    for (const account of example.payload.accounts) {
      account.last_fetch = example.asOf + 'T17:00:00Z';
      account.plaid_last_successful_update = example.asOf + 'T17:00:00Z';
    }
  } });
  const { data } = Live.fromObservation(x);
  const ov = data.liveOverlay;
  const advice = Forecast.recommend(data.plan, x.asOf, { debts: data.debts, currentPeriodActuals: ov.currentPeriodActuals,
    cardPeriodBalanceEvidence: ov.cardPeriodBalanceEvidence, cardLiveOverlay: { applied: true, overlays: ov.overlays } });
  const views = advice.payPeriodViews.filter(view => view.role !== 'lookback');
  assert.equal(views[0].role, 'active');
  return { active: views[0], next: views[1] };
}

function proveCardMinimumCloseOnce() {
  const world = inventedWorld();
  for (const [purchase, hold, close] of [
    [0, GROCERIES, OPENING + INCOME - MINIMUM - GROCERIES],
    [80, GROCERIES, 1350],
    [10, GROCERIES, 1335],
    [300, 300, 1200],
  ]) {
    const name = '#1829 with a ' + purchase + '.00 card purchase';
    const { active, next } = read(world, purchase);
    assert.equal(active.plannedPeriodCloseTerms.opening, OPENING, name + ': the invented opening');
    assert.equal(active.plannedPeriodCloseTerms.budgetHold, hold, name + ': the groceries hold');
    assert.equal(active.bills.find(b => b.id === 'travel').remaining, MINIMUM);
    assert.equal(active.plannedPeriodClose, close, name + ': the plan deducts the overlap once');
    assert.equal(active.plannedPeriodClose, OPENING + active.balanceAfterDeductions,
      name + ': the close is the opening plus Balance After Deductions');
    assert.equal(next.plannedPeriodCloseTerms.opening, close, name + ': the next period opens from that close');
  }
}

module.exports = { proveCardMinimumCloseOnce };

if (require.main === module) {
  proveCardMinimumCloseOnce();
  console.log('PASS #1829 card minimum counted once in the close');
}
