'use strict';

// Dot (#2307 7585636653): an OPEN goal whose exact roster has qualified tagged Spent at or above its positive published Goal and whose own
// published remaining claim is zero reads Funded (display only: no allocation, sheet number or total changes). Invented figures: kite and
// loom 251.85, kite due day 12, a tagged Savings debit to kite on day 5 read on day 6. Controls: below-goal (existing rule, unchanged),
// pending spend (not settled), the goal already finished (no row), spend dated on the reading day (held).
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { update } = require('./savings-item-remaining');
const { build } = require('./habits');
const { providerId, date } = require('./household');
const { loadStackPage } = require('../lib/budget-page-harness');
const reportedAt = (day, value) => input => {
  const pool = input.payload.plaid_accounts.find(row => row.id === providerId('pool'));
  pool.balance = value.toFixed(2);
  for (const row of input.data.plan.savingsPoolObservation.accounts) row.value = row.accountId === 'savings' ? value : 0;
  input.data.plan.savingsPoolObservation.asOf = date(day);
  for (const key of ['balance_last_update', 'last_update', 'balance_as_of']) if (pool[key] !== undefined) pool[key] = date(day) + 'T12:00:00Z';
};
const markPending = input => { for (const row of input.payload.transactions) if ((row.tag_ids || []).includes(72101)) row.is_pending = true; };
function debit(day, cents) {
  const event = build(37, 'savings-card', day), ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) if (ids.has(row.id)) Object.assign(row, { key: 'pool', cents, tags: [72101] });
  event.entries = event.entries.map(entry => ids.has(entry.id) ? { ...entry, key: 'pool', cents } : entry);
  event.purchases = event.purchases.map(row => ({ ...row, key: 'pool', versions: row.versions.map(v => ({ ...v, cents })) }));
  return event;
}
async function kite(start, cents, day, ...edits) {
  const data = await update(Memory.create(), debit(start, cents), day, 29000, 120, input => edits.forEach(edit => edit(input)));
  const page = await loadStackPage({ data });
  const savings = page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.savings;
  const detail = (savings.details || []).find(row => /kite/.test(row.key));
  const item = savings.items.find(row => /kite/.test(row.id));
  return { funded: detail?.fundingBasis?.funded, hasBasis: !!detail?.fundingBasis, share: item ? item.saved : undefined, claim: item ? item.needed : undefined,
    loom: savings.items.find(row => /loom/.test(row.id))?.saved, unallocated: savings.totals.unallocated };
}
async function proveSavingsOpenGoalSpentBadge() {
  const exact = await kite(5, 25185, 6, reportedAt(4, 290));
  assert.equal(exact.funded, true, 'spent exactly the goal, nothing left to claim: Funded');
  assert.deepEqual([exact.share, exact.claim], [0, 0], 'allocation unchanged: no share, no claim');
  const over = await kite(5, 30000, 6, reportedAt(4, 290));
  assert.equal(over.funded, true, 'spent over the goal: Funded');
  assert.deepEqual([over.share, over.claim], [0, 0], 'allocation unchanged');
  // Below the goal: the existing rule (a positive claim fully funded) is unchanged and is not the new flag.
  const below = await kite(5, 8000, 6, reportedAt(4, 290));
  assert.equal(below.funded, true, 'below-goal control keeps the existing Funded rule');
  assert.deepEqual([below.share, below.claim], [171.85, 171.85], 'below-goal allocation unchanged');
  // Pending spend is not settled: no new badge (the flag stays false, as before this change).
  const pending = await kite(5, 25185, 6, reportedAt(4, 290), markPending);
  assert.equal(pending.funded, false, 'pending spend at the goal is not badged');
  // The goal already finished (past its date): no row, no flag.
  const finished = await kite(12, 8000, 13, reportedAt(11, 290));
  assert.notEqual(finished.funded, true, 'a finished goal is not badged');
  // Spend dated on the reading day: the card holds, nothing is badged.
  const held = await kite(5, 25185, 5, reportedAt(5, 290));
  assert.notEqual(held.funded, true, 'held evidence is not badged');
}
module.exports = { proveSavingsOpenGoalSpentBadge };
if (require.main === module) proveSavingsOpenGoalSpentBadge().then(() => console.log('ok'), error => { console.error(error); process.exit(1); });
