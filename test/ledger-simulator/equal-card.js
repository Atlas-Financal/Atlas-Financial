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
  const none = (await replay(seed, day, [])).view;
  for (const rows of [unproved.rows, unproved.rows.slice().reverse()]) {
    const { view } = await replay(seed, day, [{ ...unproved, rows }]);
    assert.ok(view.qualified && !view.retained);
    // 3.1-1 dash when unsupported, zero only when verified; 3.1-3 the unidentified payment sits on no card. With two
    // unproved payments the card-paid total is not verified zero, so it is withheld (null), never a number.
    assert.equal(view.amounts.cardPaid, null, 'dates cannot distinguish equal debits without approved evidence');
    // 3.3 item 2 and item 3: no hold list or confirmation wording on the page; each unidentified posted payment counts
    // against Surplus once, in full: Surplus = the no-payment Surplus minus both debits (hand arithmetic, never higher).
    assert.deepEqual(view.unconfirmedPayments, []);
    assert.equal(view.amounts.surplus, none.amounts.surplus - unproved.transfers.reduce((n, t) => n + t.cents, 0),
      'each unidentified payment counts against Surplus once, in full');
  }

  const posted = build(seed, 'equal-card', day - 2);
  const postedView = (await replay(seed, day, [posted])).view;
  equalCardControl({ seed, day, events: [posted], baseline: (await replay(seed, day, [])).view }, postedView);
  // Both posted: 1,632.06 - 18.47 (52.84 sent less the 34.37 minimum already held) = 1,613.59.
  assert.equal(postedView.amounts.surplus, 161359, 'both posted: only what goes beyond the minimum comes off');

  const pending = build(seed, 'equal-card', day - 2);
  const [first, second] = pending.transfers;
  const lastReceipt = pending.rows.find(row => row.id === second.receipt);
  lastReceipt.pending = true;
  lastReceipt.until = day + 1;
  pending.entries = pending.entries.filter(entry => entry.id !== lastReceipt.id);
  const before = await replay(seed, day, [pending]);
  assert.ok(before.view.qualified);
  // 3.1-3 keep a payment unconfirmed until its card side is posted: a PENDING card-side receipt is not confirmation,
  // so only the first (posted-receipt) payment is paid back, calculated; the second counts against Surplus once (3.3 item 2).
  assert.equal(before.view.amounts.cardPaid, first.cents);
  assert.equal(before.view.trust.cardPaid, 'calculated');
  assert.deepEqual(before.view.unconfirmedPayments, []);
  // A pending receipt proves no card: 1,632.06 - 26.42 = 1,605.64, in full, and the rest of the minimum stays held until it posts.
  assert.equal(before.view.amounts.surplus, 160564, 'the pending-receipt payment comes off in full');

  // The later read loses the pending receipt. The earlier debit still has
  // its reference on both sides; the second debit stays unconfirmed (no hold list on the page, 3.3 item 3).
  const after = (await replay(seed, day + 1, [pending], null, before.raw)).view;
  assert.ok(after.qualified && !after.retained);
  assert.equal(after.amounts.cardPaid, first.cents);
  assert.deepEqual(after.unconfirmedPayments, []);
  assert.equal(after.amounts.surplus, before.view.amounts.surplus, 'losing the pending receipt does not move Surplus: the payment counted once before and counts once after');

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
  // shared: a card-side generic receipt exists but proves no pairing, so repaid is not a verified zero (null, 3.1-1). expectedOnly: no card-side
  // row at all and every debit reviewed, the quiet-card known zero stays 0 (estimated; card-no-payment-known-zero-repaid.js 'reviewed accounts for the debit').
  for (const [event, paid] of [[shared, null], [expectedOnly, 0]]) {
    const { view } = await replay(seed, day, [event]);
    assert.ok(view.qualified);
    // 3.1-1 dash when unsupported (an unidentified payment exists, so zero is not verified); 3.3 items 2-3: no list, and each
    // unidentified payment counts against Surplus once, in full: the no-payment Surplus minus both debits.
    assert.equal(view.amounts.cardPaid, paid);
    assert.deepEqual(view.unconfirmedPayments, []);
    assert.equal(view.amounts.surplus, none.amounts.surplus - event.transfers.reduce((n, t) => n + t.cents, 0),
      'each unidentified payment counts against Surplus once, in full');
  }
}

module.exports = { equalCardControl, historicalEqualCard, proveEqualCardEvidence };
