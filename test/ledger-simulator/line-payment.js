'use strict';

const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { build } = require('./habits');
const { terms } = require('./household');
const { inspect } = require('./oracle');
const { digest } = require('./replay');
const { evaluate } = require('./witness');
const history = require('./line-payment-history.json');

// #2249: the shared harness now marks every fixture row reviewed. This frozen historical observation must stay byte-for-byte, so it
// is read with the provider status it was first captured with; its stored digest is not changed.
async function historicalLinePayment() {
  return H.withLegacyReviewStatus(historicalLinePaymentRead);
}

async function historicalLinePaymentRead() {
  const { revision, seed, day, inputDigest, baseline, view, finding } = history;
  const events = [build(seed, 'line-payment', day)];
  // Tie the captured publication to the same journal and provider reads.
  const { observations, rows } = await evaluate(
    { seed, day, firstDay: day, baselineDay: day, panel: 'line-payment', knownOnly: true },
    events,
    undefined,
    true
  );
  assert.equal(digest([observations, rows]), inputDigest, 'historical line-payment inputs changed');
  assert.deepEqual(
    inspect({ seed, day, events, baseline, view, knownOnly: true }).failures,
    [finding],
    'the original oracle must still detect the recorded historical line-payment failure'
  );
  return { revision, seed, day, inputDigest, finding };
}

function linePaymentControl({ seed, day, events, baseline }, view) {
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.habit, 'line-payment');
  assert.equal(event.transfers.length, 1);
  const [debit] = event.transfers;
  const minimum = terms(seed).lineMin;
  assert.deepEqual([debit.from, debit.to, debit.cents], ['bills', 'line', minimum]);
  assert.ok(baseline.qualified && view.qualified && view.sourceDay === day && !view.retained);
  for (const field of ['cash', 'billLoad', 'bad']) {
    assert.ok(Number.isSafeInteger(baseline.amounts[field]), 'line-payment baseline needs ' + field);
  }
  const before = baseline.bills.filter((bill) => bill.id === 'sim-line-minimum');
  assert.deepEqual(before.map((bill) => [bill.amount, bill.remaining, bill.paid]), [[minimum, minimum, false]]);
  const bills = view.bills.filter((bill) => bill.id === 'sim-line-minimum');
  assert.deepEqual(bills.map((bill) => [bill.amount, bill.remaining, bill.paid]), [[minimum, 0, true]]);
  assert.equal(view.amounts.cash, baseline.amounts.cash - debit.cents, 'the bank debit leaves Bills once');
  assert.equal(view.amounts.linePaid, debit.cents, 'the qualified debit pays the line once');
  assert.equal(view.trust.linePaid, 'calculated');
  assert.equal(view.amounts.billLoad, baseline.amounts.billLoad, 'the assigned minimum stays in the bills load');
  assert.equal(view.amounts.bad, baseline.amounts.bad, 'the minimum already accounts for this exact payment');
  assert.equal(view.held, baseline.held, 'the payment adds no duplicate hold');
  assert.ok(!view.heldRows.some((row) => row.id === debit.debit), 'the paid debit is absent from the held rows');
  return { seed, day, eventDigest: digest(events), debit: debit.cents, extraDeduction: 0 };
}

module.exports = { historicalLinePayment, linePaymentControl };
