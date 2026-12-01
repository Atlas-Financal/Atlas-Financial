'use strict';

const assert = require('node:assert/strict');
const { build } = require('./habits');
const { date, terms } = require('./household');
const { inspect } = require('./oracle');
const { digest, replay } = require('./replay');
const { evaluate } = require('./witness');
const history = require('./equal-card-history.json');

async function historicalEqualCard() {
  const { revision, seed, day, inputDigest, baseline, view, finding } = history;
  const events = [build(seed, 'equal-card', day - 2)];
  const { observations, rows } = await evaluate(
    { seed, day, firstDay: day, baselineDay: day, knownOnly: true }, events, undefined, true
  );
  assert.equal(digest([observations, rows]), inputDigest, 'historical equal-card inputs changed');
  assert.deepEqual(inspect({ seed, day, events, baseline, view, knownOnly: true }).failures, [finding]);
  return { revision, seed, day, inputDigest, finding };
}

function equalCardControl({ seed, day, events, baseline }, view) {
  const [first, second] = events[0].transfers;
  assert.deepEqual([first.from, first.to, second.from, second.to], ['bills', 'card', 'bills', 'card']);
  assert.equal(second.cents, first.cents);
  assert.notEqual(first.debit, second.debit);
  assert.notEqual(first.receipt, second.receipt);
  assert.ok(baseline.qualified && view.qualified && view.sourceDay === day && !view.retained);
  assert.equal(baseline.amounts.cardPaid, 0);
  assert.equal(view.amounts.cardPaid, first.cents + second.cents, 'both posted receipts count exactly once');
  assert.equal(view.trust.cardPaid, 'calculated');
  assert.deepEqual(view.unconfirmedPayments, []);
  return { seed, day, eventDigest: digest(events), paid: view.amounts.cardPaid };
}

async function proveEqualCardEvidence() {
  const seed = 73, day = 5;
  const pending = build(seed, 'equal-card', day - 2);
  const [first, second] = pending.transfers;
  for (const payment of pending.transfers) {
    const debit = pending.rows.find(row => row.id === payment.debit);
    const receipt = pending.rows.find(row => row.id === payment.receipt);
    receipt.payee = debit.payee.replace('TFR-TO', 'TFR-FR');
  }
  const lastReceipt = pending.rows.find(row => row.id === second.receipt);
  lastReceipt.pending = true;
  lastReceipt.until = day + 1;
  pending.entries = pending.entries.filter(entry => entry.id !== lastReceipt.id);
  const before = await replay(seed, day, [pending]);
  assert.ok(before.view.qualified);
  assert.equal(before.view.amounts.cardPaid, first.cents + second.cents);
  assert.equal(before.view.trust.cardPaid, 'estimated');
  assert.deepEqual(before.view.unconfirmedPayments, []);

  // The later read loses the pending receipt. The earlier debit still has
  // its reference on both sides, and only the second debit returns to Credit's hold list.
  const after = (await replay(seed, day + 1, [pending], null, before.raw)).view;
  assert.ok(after.qualified && !after.retained);
  assert.equal(after.amounts.cardPaid, first.cents);
  assert.deepEqual(after.unconfirmedPayments, [{ date: date(second.at), cents: second.cents }]);

  const shared = build(seed, 'equal-card', day - 2);
  shared.rows = shared.rows.filter(row => row.id !== second.receipt);
  shared.entries = shared.entries.filter(entry => entry.id !== second.receipt);
  const sharedReceipt = shared.rows.find(row => row.id === first.receipt);
  sharedReceipt.when = sharedReceipt.sync = day - 1;
  shared.entries.find(entry => entry.id === first.receipt).day = day - 1;
  const minimum = terms(seed).min;
  const expectedOnly = build(seed, 'equal-card', day - 2);
  expectedOnly.rows = expectedOnly.rows.filter(row => row.key === 'bills');
  expectedOnly.entries = expectedOnly.entries.filter(entry => entry.key === 'bills');
  for (const row of [...expectedOnly.rows, ...expectedOnly.entries, ...expectedOnly.transfers]) row.cents = minimum;
  for (const event of [shared, expectedOnly]) {
    const { view } = await replay(seed, day, [event]);
    assert.ok(view.qualified);
    assert.equal(view.amounts.cardPaid, 0);
    assert.deepEqual(view.unconfirmedPayments, event.transfers.map(t => ({ date: date(t.at), cents: t.cents })));
  }
}

module.exports = { equalCardControl, historicalEqualCard, proveEqualCardEvidence };
