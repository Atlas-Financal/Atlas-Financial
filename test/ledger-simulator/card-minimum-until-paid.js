'use strict';

// D12 / OD-088. An unpaid card minimum due in the pay period counts against Surplus until a posted payment lands.
// The payment cancels that minimum. A purchase already in the Budget does not. A pending payment does not.
// Nothing is counted twice: the grocery stays in the hold, and the payment is not a second deduction of the same minimum.
//
// Invented card-coverage world. Hand arithmetic from those inputs, not read back from Forecast:
//   income 1,000.00, groceries hold 150.00 (the 100.00 purchase sits inside it), card minimum 100.00, opening 500.00.
//   (a) before any payment          Surplus 1,000 − 100 − 150 = 750.00    close 500 + 750 = 1,250.00
//   (b) pending payment of 100.00   the minimum is still unpaid           Surplus 750.00, close 1,250.00
//   (c) posted payment of 40.00     the remaining minimum is 60.00        Surplus 1,000 − 60 − 150 = 790.00
//   (d) posted payment of 100.00    the minimum is cancelled once         Surplus 1,000 − 150 = 850.00
// On the previous rule the Credit adjustment cancelled the whole minimum before any payment, so (a), (b) and (c)
// all published Surplus 850.00. (d) already ended at 850.00, with no release when the payment posted.
//
// RE-POINTED (RP-CREDIT, 2026-12-19), rule 3.8 "one card, one hold": a held card purchase offsets that card's minimum
// once; the old spill rule (OD-088) above is gone. Bills still shows the minimum owed until a posted payment pays it
// (3.1-3: the minimum stays reserved, here by the purchase the hold already holds), so every Bills, dropdown, deduction
// and close assertion stays. Only the Surplus figures move. Hand arithmetic from the same inputs, not read back from Forecast:
//   Surplus = income − hold − max(0, minimum − held card purchase)        (3.8; the payment state moves only Bills)
//   minimum 100, purchase 100: 1,000 − 150 − max(0, 100 − 100) = 850.00 in (a), (b), (c) and (d); close 500 + 850 = 1,350.00
//   posting the payment releases nothing more: 850 − 850 = 0 (the purchase already offset the minimum, once)
//   minimum 130, purchase 100 (added): 1,000 − 150 − max(0, 130 − 100) = 820.00 unpaid, after a posted 40 and after a
//   posted 130 (the 30 above the purchase is cash out once: reserved before it posts, paid after); close 500 + 820 =
//   1,320.00; Bills owes 130, 90, 0; the Credit deduction is target 130 − counted 100 = 30 (desk ruling (E)).
const { withSimulatorCardEvidence } = require('../lib/invented-card-evidence');
const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');

const INCOME = 1000;
const HOLD = 150;
const MINIMUM = 100;
const PURCHASE = 100;
const PARTIAL = 40;
const OPENING = 500;
// 3.8 (RP-CREDIT): 1,000 − 150 − max(0, 100 − 100) = 850 in every payment state (was 750 / 750 / 790 / 850 under OD-088).
const BEFORE = INCOME - HOLD - Math.max(0, MINIMUM - PURCHASE);
const PENDING = BEFORE;
const AFTER_PARTIAL = BEFORE;
const AFTER_FULL = INCOME - HOLD;
const OVER_MINIMUM = 130; // a minimum above the held purchase: 3.8 offsets only the purchase, once
const OVER_SURPLUS = INCOME - HOLD - Math.max(0, OVER_MINIMUM - PURCHASE); // 1,000 − 150 − 30 = 820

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

function read(world, rows, minimum = MINIMUM) {
  const input = world(rows, { identity: { rules: [], billPaymentPayees: [] }, edit(candidate) {
    candidate.data.plan.obligations[0].amount = minimum;
    for (const account of candidate.payload.accounts) {
      account.last_fetch = candidate.asOf + 'T17:00:00Z';
      account.plaid_last_successful_update = candidate.asOf + 'T17:00:00Z';
    }
  } });
  const { data } = Live.fromObservation(input);
  withSimulatorCardEvidence(data, Forecast);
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

  assert.equal(before.view.balanceAfterDeductions, BEFORE, 'before payment, Surplus is 1,000 − 150 − max(0, 100 − 100) = 850 (3.8: the held purchase offsets the minimum once)');
  assert.equal(before.view.stackSummary.surplus.amount, BEFORE);
  assert.equal(before.view.plannedPeriodClose, OPENING + BEFORE, 'close is 500 + 850 = 1,350');
  assert.equal(before.bill.remaining, MINIMUM);
  assert.equal(before.line.minimumCovered.value, false, 'the minimum is not yet paid');

  assert.equal(pending.view.balanceAfterDeductions, PENDING, 'a pending payment changes no figure: Surplus stays 850 (3.8)');
  assert.equal(pending.view.stackSummary.surplus.amount, PENDING);
  assert.equal(pending.view.plannedPeriodClose, OPENING + PENDING);
  assert.equal(pending.line.paidBack.amount, MINIMUM);
  assert.ok(pending.line.paidBack.reasons.includes('includes-pending'));
  assert.equal(pending.line.minimumCovered.value, false, 'the dropdown keeps the minimum not yet paid while the payment is pending');
  assert.equal(pending.bill.remaining, MINIMUM);
  assert.equal(pending.bill.status, 'still due');

  assert.equal(partial.view.balanceAfterDeductions, AFTER_PARTIAL, 'a posted 40.00 leaves Surplus 850: the held purchase already offsets the 60 still owed (3.8)');
  assert.equal(partial.view.stackSummary.surplus.amount, AFTER_PARTIAL);
  assert.equal(partial.view.plannedPeriodClose, OPENING + AFTER_PARTIAL, 'close is 500 + 850 = 1,350 after the part payment');
  assert.equal(partial.bill.remaining, MINIMUM - PARTIAL, 'Bills shows the remaining 60.00');
  assert.equal(partial.line.minimumCovered.value, false);
  assert.equal(partial.line.stillToPayBack.amount, MINIMUM - PARTIAL);

  assert.equal(full.view.balanceAfterDeductions, AFTER_FULL, 'a posted 100.00 pays the minimum: Surplus 1,000 − 150 = 850');
  assert.equal(full.view.stackSummary.surplus.amount, AFTER_FULL);
  assert.equal(full.view.plannedPeriodClose, OPENING + AFTER_FULL, 'close is 500 + 850 = 1,350');
  // 3.8 (RP-CREDIT; was MINIMUM under OD-088): the held purchase already offset the minimum, so posting releases nothing again.
  assert.equal(full.view.balanceAfterDeductions - before.view.balanceAfterDeductions, 0,
    'posting the payment releases nothing more; the held grocery already offset the minimum once (3.8)');
  assert.equal(full.bill.remaining, 0);
  assert.equal(full.bill.status, 'PAID');
  assert.equal(full.line.minimumCovered.value, true);
  assert.equal(full.line.deduction.amount, 0, 'the cancelled minimum is not deducted again');

  // 3.8 partial offset (RP-CREDIT addition): a minimum above the held purchase keeps only its excess, once, in every state.
  const over = [
    ['unpaid', read(world, [purchase], OVER_MINIMUM), OVER_MINIMUM, false],
    ['posted 40.00', read(world, [purchase, ...postedPayment(PARTIAL)], OVER_MINIMUM), OVER_MINIMUM - PARTIAL, false],
    ['posted 130.00', read(world, [purchase, ...postedPayment(OVER_MINIMUM)], OVER_MINIMUM), 0, true],
  ];
  for (const [label, got, owed, covered] of over) {
    assert.equal(got.view.balanceAfterDeductions, OVER_SURPLUS, `minimum 130, ${label}: Surplus 1,000 − 150 − (130 − 100) = 820`);
    assert.equal(got.view.stackSummary.surplus.amount, OVER_SURPLUS, `minimum 130, ${label}: the Stack Surplus agrees`);
    assert.equal(got.view.plannedPeriodClose, OPENING + OVER_SURPLUS, `minimum 130, ${label}: close is 500 + 820 = 1,320`);
    assert.equal(got.bill.remaining, owed, `minimum 130, ${label}: Bills shows ${owed} still owed`);
    assert.equal(got.line.minimumCovered.value, covered, `minimum 130, ${label}: covered only when nothing is owed`);
    assert.equal(got.line.deduction.amount, OVER_MINIMUM - PURCHASE, `minimum 130, ${label}: Credit deducts 130 − 100 = 30, once`);
  }
}

module.exports = { proveCardMinimumUntilPaid };

if (require.main === module) {
  proveCardMinimumUntilPaid();
  console.log('PASS card minimum counts until the payment posts');
}
