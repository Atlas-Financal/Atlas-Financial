'use strict';

const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const { loadStackPage } = require('../lib/budget-page-harness');
const { date, world } = require('./household');
const { observation } = require('./replay');

// Dot's question (#2307): can a payer receipt (stamp) for a balance-only card exist for a debit the ledger never noted? The only
// writer is Forecast.nextProvedPayerReceipts, which names a card from a ledger note or from an earlier stamp that still matches
// the same row. This pins that, through the real producer and the served Credit card, with invented data. Tests only.
const SEED = 73, DAY = 9, WHEN = 6;

function debit(note, id = 940001) {
  return { start: WHEN, entries: [{ key: 'bills', day: WHEN, cents: 5000 }],
    rows: [{ id, when: WHEN, sync: WHEN, key: 'bills', cents: 5000, pending: false, label: 'Payment, Transfer',
      ...(note ? { notes: note } : {}), payee: 'ZZ123 TFR-TO C/C' }] };
}

// One observation as the server runs it: prior stamps in, served page out, stamps for the next round minted by the producer.
async function round(events, stamps) {
  const input = world(SEED, DAY, events);
  if (stamps) input.provedPayerReceipts = stamps;
  const reading = await observation(SEED, DAY, events, null, input);
  assert.ok(reading.qualified, 'the invented reading is qualified');
  const rows = reading.data.liveOverlay.currentPeriodActuals.transactions;
  const next = Forecast.nextProvedPayerReceipts(rows, stamps || []);
  const page = await loadStackPage({ data: reading.data });
  const view = page.context().recommendation.payPeriodViews.find(row => row.start === date(0));
  const paid = view.stackSummary.credit.lines.find(line => line.id === 'mbna').headPair.repaid;
  return { next, amount: paid.amount, trust: paid.trust, reasons: paid.reasons || [] };
}

async function proveCreditHeadPayerReceiptProvenance() {
  // Noted: a calculated stamp is minted, and the card counts the 50.00.
  const noted = await round([debit('card payment: MBNA')]);
  assert.equal(noted.next.length, 1);
  assert.deepEqual([noted.next[0].cardId, noted.next[0].trust], ['mbna', 'calculated']);
  assert.deepEqual([noted.amount, noted.trust], [50, 'calculated']);

  // Note removed later: the earlier stamp keeps the debit the ledger once noted, and keeps renewing.
  const removed = await round([debit()], noted.next);
  assert.deepEqual([removed.amount, removed.trust], [50, 'calculated'], 'a previously noted debit stays counted');
  assert.equal(removed.next.length, 1, 'the stamp is carried to the next round');
  const again = await round([debit()], removed.next);
  assert.deepEqual([again.amount, again.trust], [50, 'calculated']);

  // Never noted: no stamp is ever minted and the card withholds.
  const never = await round([debit()]);
  assert.equal(never.next.length, 0, 'an unnoted debit mints no stamp');
  assert.equal(never.amount, null);
  assert.ok(never.reasons.includes('no-payment-not-proved'));
  const neverAgain = await round([debit()], never.next);
  assert.equal(neverAgain.next.length, 0);
  assert.equal(neverAgain.amount, null);

  // By-amount note: the stamp is only estimated, so the card withholds with or without the note.
  const byAmount = await round([debit('card payment: MBNA (by amount)')]);
  assert.equal(byAmount.next[0].trust, 'estimated');
  assert.equal(byAmount.amount, null);
  assert.ok(byAmount.reasons.includes('card-payment-by-amount'));
  const byAmountGone = await round([debit()], byAmount.next);
  assert.equal(byAmountGone.amount, null, 'an estimated stamp never turns a by-amount note into a payment');

  // A different debit of the same amount and account does not match the earlier stamp.
  const other = await round([debit(null, 940777)], noted.next);
  assert.equal(other.next.length, 0);
  assert.equal(other.amount, null);
  assert.ok(other.reasons.includes('no-payment-not-proved'));

  // A note rewritten to another card conflicts with the stamp: the card withholds.
  const conflict = await round([debit('card payment: Travel Visa')], noted.next);
  assert.equal(conflict.amount, null);
  assert.ok(conflict.reasons.includes('card-payment-destination-unconfirmed'));
}

module.exports = { proveCreditHeadPayerReceiptProvenance };
