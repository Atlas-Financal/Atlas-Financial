'use strict';

// Codex P1 on #2395 (r4865476680), Dot (#2307 7569862941): a finished goal still owns its card purchase's payment reference. When Savings
// pays that card AFTER the reported balance date, the physical Savings payment is deducted once; the finished goal claims nothing.
// Invented figures: kite and loom 251.85, the 28.99 card purchase tagged to the finished kite (due day 12, read day 13), paid from
// Savings on day 3 (the fixture's payment leg). Controls: payment already in the balance, unpaid card charge, other-account payment,
// same-day order unknown.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { update } = require('./savings-item-remaining');
const { cardPurchase } = require('./savings-item-remaining-fixture');
const { providerId, date } = require('./household');
const { loadStackPage } = require('../lib/budget-page-harness');
const KITE_TAG = 72101;
const reportedAt = (day, value) => input => {
  const pool = input.payload.plaid_accounts.find(row => row.id === providerId('pool'));
  pool.balance = value.toFixed(2);
  for (const row of input.data.plan.savingsPoolObservation.accounts) row.value = row.accountId === 'savings' ? value : 0;
  input.data.plan.savingsPoolObservation.asOf = date(day);
  for (const key of ['balance_last_update', 'last_update', 'balance_as_of']) if (pool[key] !== undefined) pool[key] = date(day) + 'T12:00:00Z';
};
function purchase({ payer = 'pool', paid = true } = {}) {
  const event = cardPurchase();
  for (const row of event.rows) if (row.tags?.length) row.tags = [KITE_TAG];
  if (!paid) {
    const legs = new Set(event.transfers.flatMap(move => [move.debit, move.receipt]));
    event.rows = event.rows.filter(row => !legs.has(row.id));
    event.entries = event.entries.filter(entry => !legs.has(entry.id));
    event.transfers = [];
  } else if (payer !== 'pool') {
    for (const row of event.rows) if (row.key === 'pool') row.key = payer;
    for (const entry of event.entries) if (entry.key === 'pool') entry.key = payer;
    for (const move of event.transfers) if (move.from === 'pool') move.from = payer;
  }
  return event;
}
// The one purchase paid in two Savings payments: the first (10.00) on `firstDay`, the second (18.99) on day 3. Built only from the
// fixture's own payment rows; no builder change.
function splitPayments(firstDay, { kiteOpen = false } = {}) {
  const event = purchase();
  const legs = event.transfers[0];
  const place = (row, day) => { row.when = day; row.sync = day; };
  for (const row of event.rows) if (row.id === legs.debit || row.id === legs.receipt) { row.cents = Math.sign(row.cents) * 1000; place(row, firstDay); }
  for (const entry of event.entries) if (entry.id === legs.debit || entry.id === legs.receipt) { entry.cents = Math.sign(entry.cents) * 1000; entry.day = firstDay; }
  legs.cents = 1000; legs.at = firstDay;
  const debit = { ...event.rows.find(row => row.id === legs.debit), id: legs.debit + 10, cents: 1899 };
  const receipt = { ...event.rows.find(row => row.id === legs.receipt), id: legs.receipt + 10, cents: -1899 };
  place(debit, 3); place(receipt, 3);
  event.rows.push(debit, receipt);
  event.entries.push({ ...event.entries.find(entry => entry.id === legs.debit), id: debit.id, cents: 1899, day: 3 },
    { ...event.entries.find(entry => entry.id === legs.receipt), id: receipt.id, cents: -1899, day: 3 });
  event.transfers.push({ ...legs, debit: debit.id, receipt: receipt.id, cents: 1899, at: 3 });
  return event;
}
// One Savings payment (40.99) covering a purchase on the FINISHED kite (28.99) and one on the OPEN loom (12.00). Fixture rows only.
function mixedPayment({ withFinished = true } = {}) {
  const event = purchase();
  const legs = event.transfers[0];
  const base = event.rows.find(row => row.tags?.length), baseEntry = event.entries.find(entry => entry.id === base.id);
  const second = { ...base, id: base.id + 20, cents: 1200, when: 2, sync: 2, tags: [72102] };
  event.rows.push(second);
  event.entries.push({ ...baseEntry, id: second.id, cents: 1200, day: 2 });
  event.purchases.push({ ...event.purchases[0], ids: [second.id], versions: event.purchases[0].versions.map(version => ({ ...version, cents: 1200, day: 2, when: 2 })) });
  const paid = withFinished ? 4099 : 1200;
  if (!withFinished) {
    event.rows = event.rows.filter(row => row.id !== base.id);
    event.entries = event.entries.filter(entry => entry.id !== base.id);
    event.purchases = event.purchases.filter(row => !row.ids.includes(base.id));
  }
  for (const row of event.rows) if (row.id === legs.debit || row.id === legs.receipt) row.cents = Math.sign(row.cents) * paid;
  for (const entry of event.entries) if (entry.id === legs.debit || entry.id === legs.receipt) entry.cents = Math.sign(entry.cents) * paid;
  legs.cents = paid;
  return event;
}
async function loom(event, edit) {
  const data = await update(Memory.create(), event, 13, 29000, 120, edit);
  const page = await loadStackPage({ data });
  const savings = page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.savings;
  const row = savings.items.find(item => item.id === 'commitment:loom');
  return { card: row ? [row.saved, row.needed] : null, unallocated: savings.totals.unallocated };
}
async function proveFinishedGoalCardPayment() {
  // The bot's case: the balance (260) is dated day 0, the 28.99 payment from Savings posted on day 3, read on day 13. Only 231.01 remains.
  const after = await loom(purchase(), reportedAt(0, 260));
  assert.deepEqual([after.card, after.unallocated], [[231.01, 251.85], 0], 'the payment after the reading is deducted once');
  // Control, already included: the balance (231.01) is dated after the payment, so it is not deducted again.
  const included = await loom(purchase(), reportedAt(4, 231.01));
  assert.deepEqual([included.card, included.unallocated], [[231.01, 251.85], 0], 'a payment already in the balance is not deducted twice');
  // Control, unpaid card charge: no Savings payment exists, so nothing leaves Savings.
  const unpaid = await loom(purchase({ paid: false }), reportedAt(0, 260));
  assert.deepEqual([unpaid.card, unpaid.unallocated], [[251.85, 251.85], 8.15], 'an unpaid card charge takes nothing from Savings');
  // Control, other account: the card is paid from the Bills account, not Savings.
  const other = await loom(purchase({ payer: 'bills' }), reportedAt(0, 260));
  assert.deepEqual([other.card, other.unallocated], [[251.85, 251.85], 8.15], 'a payment from another account leaves Savings alone');
  // Control, same-day unknown: the payment and the balance share day 3, so whether the balance includes it is unknown: held.
  const sameDay = await loom(purchase(), reportedAt(3, 260));
  assert.equal(sameDay.card?.[0] ?? null, null, 'same-day order unknown: the later share is held');
  assert.equal(sameDay.unallocated, null, 'and no unallocated balance is published');
  await proveSplitPayments();
  await proveMixedOpenAndFinishedPayment();
}
// Dot (#2307 7570681015): the same-day order of ONE payment is unknown, and a later proved part of the same purchase never resolves it.
async function proveSplitPayments() {
  // Both parts after the reading (balance 260 dated day 0): the whole 28.99 leaves once.
  const both = await loom(splitPayments(1), reportedAt(0, 260));
  assert.deepEqual([both.card, both.unallocated], [[231.01, 251.85], 0], 'two proved parts after the reading are deducted once each');
  // First part on the balance day (unknown order), second part later and proved: the unknown stays: held, never a known share.
  const sticky = await loom(splitPayments(1), reportedAt(1, 260));
  assert.equal(sticky.card?.[0] ?? null, null, 'a later proved part does not resolve the earlier same-day uncertainty');
  assert.equal(sticky.unallocated, null);
}
async function proveMixedOpenAndFinishedPayment() {
  // The finished goal's 28.99 part leaves exactly once beside an open goal's part of the same payment. Balance 200 (stock-limited, so the
  // share moves with every cent) dated day 0: the mixed payment (40.99) and a payment for the open purchase alone (12.00) differ by exactly
  // the finished part. (How the open goal's own part is deducted is a separate, pre-existing question and is not asserted here.)
  const mixed = await loom(mixedPayment(), reportedAt(0, 200));
  const openOnly = await loom(mixedPayment({ withFinished: false }), reportedAt(0, 200));
  assert.equal(Math.round((openOnly.card[0] - mixed.card[0]) * 100), 2899, 'the finished part is deducted once, not twice and not zero');
  assert.equal(mixed.unallocated, 0);
}
module.exports = { proveFinishedGoalCardPayment, proveSplitPayments, proveMixedOpenAndFinishedPayment };
if (require.main === module) proveFinishedGoalCardPayment().then(() => console.log('PASS'), error => { console.error(error.message); process.exitCode = 1; });
