'use strict';

const assert = require('node:assert/strict');
const { world } = require('./household');
const { observation } = require('./replay');
const F = require('../../public/forecast');

// Owner ruling (LEAD 15, #1965 7363360899, item 4; Dot's note, #1965 7363229464): when one pay-down-only card is held To
// confirm for an ordinary unexpected row, a payment that actually left Bills above the card's minimum is still deducted. That
// cash is gone, so Balance After Deductions never rises because of the hold: only the uncertain row's own effect is held.
// Every figure is an invented literal worked by hand from the invented household, not read back from Forecast:
//   control, no payment, no row: Balance After Deductions and Surplus are 1,627.83
//     (pay 2,314.42 − kiln 65.76 − bell 13.14 − card minimum 34.37 − second minimum 11.03 − line minimum 80.90
//     − hold 481.39). The day-0 groceries (2.11 and 2.12) are already in the hold and do not cancel those
//     minimums (OD-088). Ruling E had cancelled them and published 1,632.06.
//   a 1500.00 payment above the manual card's minimum leaves Bills: 1,627.83 − 1,500.00 = 127.83 (Surplus
//     unchanged: cash paid beyond a minimum is added back to it, as it is a use of the surplus; this payment
//     is on the manual card and does not cancel the other cards' unpaid minimums);
//   the same payment plus one invented 12.34 row on the same card (held in the Household budget):
//     127.83 − 12.34 = 115.49, never 1,615.49 (the payment dropped), and Surplus 1,627.83 − 12.34 = 1,615.49.
const SEED = 73, DAY = 3;
const PAYMENT = 150000, ROW = 1234;
const dollars = value => Math.round(value * 100);

async function read(rows) {
  const shaped = rows.map(row => ({ ...row, when: DAY, sync: DAY }));
  const event = { start: DAY, rows: shaped, entries: shaped.map(({ id, key, cents }) => ({ id, key, cents, day: DAY })) };
  const observed = await observation(SEED, DAY, [event], undefined, world(SEED, DAY, [event]));
  assert.ok(observed.qualified, 'the invented reading qualifies');
  const data = observed.data;
  const opts = F.budgetRecommendInputs(data, { periods: [], settlementEvidence: null });
  const advice = F.recommend(data.plan, data.meta.asOf, opts);
  const view = advice.payPeriodViews.find(period => period.role === 'active');
  return { advice, view, coverage: advice.cardPurchaseCoverage };
}

async function proveHeldCardStillDeductsItsPayment() {
  const debit = { id: 775001, key: 'bills', cents: PAYMENT, payee: 'ZZ123 TFR-TO C/C', label: 'Payment, Transfer' };
  const receipt = { id: 775002, key: 'manual', cents: -PAYMENT, payee: 'PAYMENT RECEIVED', label: 'Payment, Transfer',
    notes: 'card payment: MBNA; from Bills' };
  const row = { id: 775003, key: 'manual', cents: ROW, payee: 'Invented merchant' };

  const control = await read([]);
  const paid = await read([debit, receipt]);
  const both = await read([debit, receipt, row]);
  // 2,314.42 − 65.76 − 13.14 − 34.37 − 11.03 − 80.90 − 481.39 = 1,627.83.
  assert.equal(dollars(control.view.balanceAfterDeductions), 162783, 'control: Balance After Deductions');
  // 1,627.83 − 1,500.00 = 127.83. The payment does not cancel the other cards' unpaid minimums.
  assert.equal(dollars(paid.view.balanceAfterDeductions), 12783, 'payment only: 1627.83 less the 1500.00 that left Bills');
  assert.deepEqual(paid.coverage.payDownBeyondMinimum.map(item => dollars(item.amount)), [PAYMENT], 'payment only: counted above the minimum');
  assert.equal(paid.coverage.unconfirmedCards, undefined, 'payment only: no card is To confirm');

  // The ordinary unexpected row on the same card holds that card To confirm, and only that.
  assert.deepEqual(both.coverage.unconfirmedCards.map(card => [card.cardId, card.codes]),
    [['mbna', ['coverage-pay-down-card-activity-unexpected']]], 'the card is held To confirm for the row');
  assert.deepEqual(both.coverage.issues, [], 'and the coverage as a whole is not withheld');
  // The payment is still counted above the minimum: that cash is gone from Bills.
  assert.deepEqual(both.coverage.payDownBeyondMinimum.map(item => dollars(item.amount)), [PAYMENT],
    'the above-minimum payment is still counted while the card is held');
  // 127.83 − 12.34 = 115.49.
  assert.equal(dollars(both.view.balanceAfterDeductions), 11549, 'held: 127.83 less the invented 12.34 row, never 1615.49');
  assert.ok(dollars(both.view.balanceAfterDeductions) <= dollars(paid.view.balanceAfterDeductions),
    'the hold never raises Balance After Deductions above the payment-only reading');
  // 1,627.83 − 12.34 = 1,615.49. The manual card has no minimum for this row to cancel.
  assert.equal(dollars(both.view.stackSummary.surplus.amount), 161549, 'Surplus: 1627.83 less the invented 12.34');
  // Only the uncertain row's own effect is held: the payment-only reading less the row, to the cent.
  assert.equal(dollars(paid.view.balanceAfterDeductions) - dollars(both.view.balanceAfterDeductions), ROW,
    'the difference between the two readings is exactly the invented row');
}

module.exports = { proveHeldCardStillDeductsItsPayment };
