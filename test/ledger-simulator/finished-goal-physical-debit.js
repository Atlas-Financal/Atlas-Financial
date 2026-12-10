'use strict';

// Lead (#2307): a finished goal's tagged PHYSICAL Savings debit that postdates the reported balance must still leave the pot once
// (or hold the dependent shares). Invented figures: kite and loom 251.85, Savings 290, an 80 debit tagged to the finished kite.
// Unresolved same-day order stays held. Run from the repository root.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { update } = require('./savings-item-remaining');
const { build } = require('./habits');
const { providerId, date } = require('./household');
const { loadStackPage } = require('../lib/budget-page-harness');
const KITE_TAG = 72101;
function debit(start, cents) {
  const event = build(37, 'savings-card', start);
  const ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) if (ids.has(row.id)) Object.assign(row, { key: 'pool', cents, tags: [KITE_TAG] });
  event.entries = event.entries.map(entry => (ids.has(entry.id) ? { ...entry, key: 'pool', cents } : entry));
  event.purchases = event.purchases.map(row => ({ ...row, key: 'pool', versions: row.versions.map(version => ({ ...version, cents })) }));
  return event;
}
const reportedAt = (day, value) => input => {
  const pool = input.payload.plaid_accounts.find(row => row.id === providerId('pool'));
  pool.balance = value.toFixed(2);
  for (const row of input.data.plan.savingsPoolObservation.accounts) row.value = row.accountId === 'savings' ? value : 0;
  input.data.plan.savingsPoolObservation.asOf = date(day);
  for (const key of ['balance_last_update', 'last_update', 'balance_as_of']) if (pool[key] !== undefined) pool[key] = date(day) + 'T12:00:00Z';
};
async function loom(event, day, edit) {
  const page = await loadStackPage({ data: await update(Memory.create(), event, day, 29000, 120, edit) });
  const savings = page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.savings;
  const row = savings.items.find(item => item.id === 'commitment:loom');
  return { card: row ? [row.saved, row.needed] : null, unallocated: savings.totals.unallocated, reasons: savings.totals.reasons || [] };
}
async function proveFinishedGoalPhysicalDebit() {
  // Control: the reading already includes the debit (read the day after it posted): counted once.
  const included = await loom(debit(12, 8000), 13);
  assert.deepEqual([included.card, included.unallocated], [[210, 251.85], 0]);
  // The reported balance (290, as of day 11) PREDATES the debit (posted day 12), read on day 13. The later goal must not be told the old
  // 290 is free: the debit is counted once, so it gets 210 and nothing is left unallocated.
  const predates = await loom(debit(12, 8000), 13, reportedAt(11, 290));
  assert.deepEqual([predates.card, predates.unallocated], [[210, 251.85], 0], 'the debit after the reading counts once');
  // Ambiguous same-day variant (reading and debit on the same day, whichever balance): held, never an exact share or free balance.
  for (const value of [290, 210]) {
    const sameDay = await loom(debit(13, 8000), 13, reportedAt(13, value));
    assert.equal(sameDay.card?.[0] ?? null, null, 'same-day order unresolved: the later share is held (' + value + ')');
    assert.equal(sameDay.unallocated, null, 'and no unallocated balance is published (' + value + ')');
  }
}
module.exports = { proveFinishedGoalPhysicalDebit };
if (require.main === module) proveFinishedGoalPhysicalDebit().then(() => console.log('PASS'), error => { console.error(error.message); process.exitCode = 1; });
