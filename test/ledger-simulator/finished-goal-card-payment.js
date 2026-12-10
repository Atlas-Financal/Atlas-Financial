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
}
module.exports = { proveFinishedGoalCardPayment };
if (require.main === module) proveFinishedGoalCardPayment().then(() => console.log('PASS'), error => { console.error(error.message); process.exitCode = 1; });
