'use strict';

// #2496. A 100 budgeted shop overlaps the same card's 100 minimum.
// Income 1000 less the grocery hold 150 leaves 850 and a planned
// close of 1350. Only posted payments change the unpaid minimum.
const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');

const INCOME = 1000;
const HOLD = 150;
const MINIMUM = 100;
const PURCHASE = 100;
const PARTIAL = 40;
const OPENING = 500;
const BEFORE = 850;
const PENDING = 850;
const AFTER_PARTIAL = 850;
const AFTER_FULL = 850;

function loadWorld() {
  const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
  const aggregate = require.resolve('../fixtures/card-coverage-aggregate-world');
  const modules = [registry, require.resolve('../fixtures/card-backfill-data'), aggregate];
  const previous = modules.map(id => [id, require.cache[id]]);
  require.cache[registry] = { id: registry, loaded: true, exports: { rules: [], billPaymentPayees: [] } };
  try {
    return require(aggregate).world;
  } finally {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  }
}

const purchase = ['card', PURCHASE, null, 'purchase'];
// A pending payment is the noted Bills debit only. A pending card-side credit withholds Spent and is not this case.
const pendingPayment = ['bills', MINIMUM, null, 'cash', {
  notes: 'card payment: Travel Visa', is_pending: true, status: 'pending',
}];
// A posted payment is the Bills debit and the card receipt, which is what lets Bills show the remaining minimum.
function postedPayment(amount) {
  return [
    ['bills', amount, null, 'cash', {
      payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer',
      notes: 'card payment: Travel Visa',
    }],
    ['card', -amount, null, 'credit', {
      payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer',
    }],
  ];
}

function read(world, rows) {
  const input = world(rows, { identity: { rules: [], billPaymentPayees: [] }, edit(candidate) {
    candidate.data.plan.obligations[0].amount = MINIMUM;
    for (const account of candidate.payload.accounts) {
      account.last_fetch = candidate.asOf + 'T17:00:00Z';
      account.plaid_last_successful_update = candidate.asOf + 'T17:00:00Z';
    }
  } });
  const { data } = Live.fromObservation(input);
  const advice = Forecast.recommend(data.plan, input.asOf, Forecast.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(row => row.role === 'active');
  const line = view.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
  const bill = view.bills.find(row => row.id === 'travel');
  return { view, line, bill };
}

function proveCardMinimumUntilPaid() {
  const world = loadWorld();
  const before = read(world, [purchase]);
  const pending = read(world, [purchase, pendingPayment]);
  const partial = read(world, [purchase, ...postedPayment(PARTIAL)]);
  const full = read(world, [purchase, ...postedPayment(MINIMUM)]);

  assert.equal(before.view.predictedEndingBalanceTerms.periodIncome, INCOME);
  assert.equal(before.view.predictedEndingBalanceTerms.householdBudgetHold, HOLD);
  assert.equal(before.view.predictedEndingBalanceTerms.assignedBills, MINIMUM);
  assert.equal(before.view.plannedPeriodCloseTerms.opening, OPENING);

  assert.equal(before.view.balanceAfterDeductions, BEFORE, 'before payment, Surplus is 1,000 − 150 = 850');
  assert.equal(before.view.stackSummary.surplus.amount, BEFORE);
  assert.equal(before.view.plannedPeriodClose, OPENING + BEFORE, 'close is 500 + 850 = 1,350');
  assert.equal(before.bill.remaining, MINIMUM);
  assert.equal(before.line.minimumCovered.value, false, 'the minimum is not yet paid');

  assert.equal(pending.view.balanceAfterDeductions, PENDING, 'a pending payment does not cancel the minimum');
  assert.equal(pending.view.stackSummary.surplus.amount, PENDING);
  assert.equal(pending.view.plannedPeriodClose, OPENING + PENDING);
  assert.equal(pending.line.paidBack.amount, MINIMUM);
  assert.ok(pending.line.paidBack.reasons.includes('includes-pending'));
  assert.equal(pending.line.minimumCovered.value, false, 'the dropdown keeps the minimum not yet paid while the payment is pending');
  assert.equal(pending.bill.remaining, MINIMUM);
  assert.equal(pending.bill.status, 'still due');

  assert.equal(partial.view.balanceAfterDeductions, AFTER_PARTIAL, 'a posted 40 changes only payment progress');
  assert.equal(partial.view.stackSummary.surplus.amount, AFTER_PARTIAL);
  assert.equal(partial.view.plannedPeriodClose, OPENING + AFTER_PARTIAL, 'close is 500 + 850 = 1,350');
  assert.equal(partial.bill.remaining, MINIMUM - PARTIAL, 'Bills shows the remaining 60.00');
  assert.equal(partial.line.minimumCovered.value, false);
  assert.equal(partial.line.stillToPayBack.amount, MINIMUM - PARTIAL);

  assert.equal(full.view.balanceAfterDeductions, AFTER_FULL, 'a posted 100.00 cancels the minimum once: Surplus 1,000 − 150 = 850');
  assert.equal(full.view.stackSummary.surplus.amount, AFTER_FULL);
  assert.equal(full.view.plannedPeriodClose, OPENING + AFTER_FULL, 'close is 500 + 850 = 1,350');
  assert.equal(full.view.balanceAfterDeductions - before.view.balanceAfterDeductions, 0,
    'posting the payment cannot release a second deduction; the grocery was already in the Budget');
  assert.equal(full.bill.remaining, 0);
  assert.equal(full.bill.status, 'PAID');
  assert.equal(full.line.minimumCovered.value, true);
  assert.equal(full.line.deduction.amount, 0, 'the cancelled minimum is not deducted again');
}

module.exports = { proveCardMinimumUntilPaid };

if (require.main === module) {
  proveCardMinimumUntilPaid();
  console.log('PASS card minimum counts until the payment posts');
}
