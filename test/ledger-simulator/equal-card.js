'use strict';

const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { build } = require('./habits');
const { date, terms } = require('./household');
const { inspect } = require('./oracle');
const { digest, replay } = require('./replay');
const { evaluate } = require('./witness');
const history = require('./equal-card-history.json');

function unprovedEqualCard(seed, start) {
  const event = build(seed, 'equal-card', start);
  for (const payment of event.transfers) event.rows.find(row => row.id === payment.receipt).payee = 'PAYMENT - THANK YOU';
  return event;
}

// #2249: the shared harness now marks every fixture row reviewed. This frozen historical observation must stay byte-for-byte, so it
// is read with the provider status it was first captured with; its stored digest is not changed.
async function historicalEqualCard() {
  return H.withLegacyReviewStatus(historicalEqualCardRead);
}

async function historicalEqualCardRead() {
  const { revision, seed, day, inputDigest, baseline, view, finding } = history;
  // Keep the historical observation byte-for-byte; only the current positive
  // control has the original bank identity required by the later Rule 17 ruling.
  const events = [unprovedEqualCard(seed, day - 2)];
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
  // #1703: two generic receipts on the exact debit days are still not
  // two proved pairings. The actual observer/Forecast path must leave both
  // debits held, in either feed order, even with one receipt on each day.
  const unproved = unprovedEqualCard(seed, day - 2);
  for (const rows of [unproved.rows, unproved.rows.slice().reverse()]) {
    const { view } = await replay(seed, day, [{ ...unproved, rows }]);
    assert.ok(view.qualified && !view.retained);
    assert.equal(view.amounts.cardPaid, 0, 'dates cannot distinguish equal debits without approved evidence');
    assert.deepEqual(view.unconfirmedPayments.slice().sort((a, b) => a.date.localeCompare(b.date)),
      unproved.transfers.map(t => ({ date: date(t.at), cents: t.cents })));
  }

  const posted = build(seed, 'equal-card', day - 2);
  equalCardControl({ seed, day, events: [posted], baseline: (await replay(seed, day, [])).view },
    (await replay(seed, day, [posted])).view);

  const pending = build(seed, 'equal-card', day - 2);
  const [first, second] = pending.transfers;
  const lastReceipt = pending.rows.find(row => row.id === second.receipt);
  lastReceipt.pending = true;
  lastReceipt.until = day + 1;
  pending.entries = pending.entries.filter(entry => entry.id !== lastReceipt.id);
  const before = await replay(seed, day, [pending]);
  assert.ok(before.view.qualified);
  assert.equal(before.view.amounts.cardPaid, first.cents, 'a pending receipt cannot settle the second debit');
  assert.deepEqual(before.view.unconfirmedPayments, [{ date: date(second.at), cents: second.cents }]);

  // The later read loses the pending receipt. The earlier debit still has
  // its reference on both sides, and only the second debit stays on hold.
  const after = (await replay(seed, day + 1, [pending], null, before.raw)).view;
  assert.ok(after.qualified && !after.retained);
  assert.equal(after.amounts.cardPaid, first.cents);
  assert.deepEqual(after.unconfirmedPayments, [{ date: date(second.at), cents: second.cents }]);

  const shared = unprovedEqualCard(seed, day - 2);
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
