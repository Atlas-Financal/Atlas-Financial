'use strict';

// #1829 is superseded by D12 / OD-088. Desk ruling (E) treated a card purchase already in the Budget as satisfying
// the minimum, so the planned close dropped the minimum beside those purchases. OD-088: an unpaid minimum due in the
// pay period counts against the close until a posted payment lands. The purchase does not cancel it. On the invented
// card-coverage world (opening 500.00, income 1,000.00, one 25.00 card minimum, a 150.00 groceries hold), every
// expected figure below is hand arithmetic on that ledger, with no payment yet:
//
//   no card purchase   close 500 + 1,000 − 25 − 150 = 1,325.00
//   80.00 purchase     the 80.00 sits inside the 150.00 hold and does not pay the minimum:
//                      close 500 + 1,000 − 25 − 150 = 1,325.00 (ruling (E) had dropped the 25.00 and closed at 1,350.00)
//   10.00 purchase     the 10.00 does not reduce the unpaid minimum:
//                      close 500 + 1,000 − 25 − 150 = 1,325.00 (ruling (E) had kept only 15.00 and closed at 1,335.00)
//   300.00 purchase    the hold rises to the 300.00 spent, and the unpaid minimum still counts:
//                      close 500 + 1,000 − 300 − 25 = 1,175.00 (ruling (E) had closed at 1,200.00)
//
// SWITCH2i re-point (amendment 3.8, TL 2026-12-18, CORE1-r4 R36): a purchase the household hold holds offsets the card minimum in Credit
// too, replacing OD-088's unpaid-minimum spill. The three purchase worlds above now close at the figures ruling (E) printed, by hand:
//   80.00 purchase     the 80.00 covers the 25.00 minimum: close 500 + 1,000 − 150 − 0 = 1,350.00
//   10.00 purchase     the 10.00 offsets 10.00 of it, 15.00 remains: close 500 + 1,000 − 150 − 15 = 1,335.00
//   300.00 purchase    the hold is the 300.00 spent and the 300.00 covers the minimum: close 500 + 1,000 − 300 − 0 = 1,200.00
// The no-purchase world is unchanged (1,325.00), so its row stays. The retired rows were the three OD-088 'the unpaid minimum still
// counts' statements for the purchase worlds (RETIRE.md names amendment 3.8).
// The next period opens from that close, and the close is the opening plus Balance After Deductions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const { withInventedCards } = require('../lib/invented-card-evidence');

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
  const advice = Forecast.recommend(data.plan, x.asOf, { debts: withInventedCards(x.asOf, data.debts), currentPeriodActuals: ov.currentPeriodActuals,
    cardPeriodBalanceEvidence: ov.cardPeriodBalanceEvidence, cardLiveOverlay: { applied: true, overlays: ov.overlays } });
  const views = advice.payPeriodViews.filter(view => view.role !== 'lookback');
  assert.equal(views[0].role, 'active');
  return { active: views[0], next: views[1] };
}

function proveCardMinimumCloseOnce() {
  const world = inventedWorld();
  for (const [purchase, hold, close] of [
    [0, GROCERIES, OPENING + INCOME - MINIMUM - GROCERIES],
    [80, GROCERIES, OPENING + INCOME - GROCERIES - Math.max(MINIMUM - 80, 0)],
    [10, GROCERIES, OPENING + INCOME - GROCERIES - Math.max(MINIMUM - 10, 0)],
    [300, 300, OPENING + INCOME - 300 - Math.max(MINIMUM - 300, 0)],
  ]) {
    const name = '#1829 with a ' + purchase + '.00 card purchase';
    const { active, next } = read(world, purchase);
    assert.equal(active.plannedPeriodCloseTerms.opening, OPENING, name + ': the invented opening');
    assert.equal(active.plannedPeriodCloseTerms.budgetHold, hold, name + ': the groceries hold');
    if (purchase === 0) assert.equal(active.plannedPeriodClose, close, name + ': the unpaid minimum still counts (hand arithmetic)');
    else assert.equal(active.plannedPeriodClose, close, name + ': the purchase the hold holds offsets the minimum, only the rest still counts (amendment 3.8, hand arithmetic)');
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
