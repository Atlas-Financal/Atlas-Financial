'use strict';

// Dot's FINISH (#2307 7575028711): qualified Savings cash that left after its balance reading reduces that pot exactly once, whether the
// goal names a pool or not, and the Stack card and the native allocation say the same. Invented figures only: kite and loom 251.85;
// loom's 28.99 card purchase paid from Savings (day 3); an 80.00 Savings debit tagged to kite.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const F = require('../../public/forecast');
const { update } = require('./savings-item-remaining');
const { cardPurchase } = require('./savings-item-remaining-fixture');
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
const unpool = input => { for (const pool of input.data.plan.savingsEarmarks.pools) pool.goalRefs = []; };
function debit(day, cents) {
  const event = build(37, 'savings-card', day), ids = new Set(event.purchases[0].ids);
  for (const row of event.rows) if (ids.has(row.id)) Object.assign(row, { key: 'pool', cents, tags: [72101] });
  event.entries = event.entries.map(entry => ids.has(entry.id) ? { ...entry, key: 'pool', cents } : entry);
  event.purchases = event.purchases.map(row => ({ ...row, key: 'pool', versions: row.versions.map(v => ({ ...v, cents })) }));
  return event;
}
async function read(event, day, ...edits) {
  const data = await update(Memory.create(), event, day, 29000, 120, input => edits.forEach(edit => edit(input)));
  const page = await loadStackPage({ data });
  const card = page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.savings;
  const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  return {
    card: new Map(card.items.map(item => [item.id.replace('commitment:', ''), item.saved])),
    native: new Map((advice.savingsFunding.backing.items || []).map(item => [item.id, item.saved])),
    unallocated: card.totals.unallocated,
  };
}
async function proveSavingsAfterReadingCash() {
  const cases = [
    // [label, event, read day, edits, other-goal share (loom) both readers must show]
    ['open card purchase paid after the reading, pool-named', cardPurchase(), 5, [reportedAt(2, 290)], 9.16],
    ['open card purchase paid after the reading, unpooled', cardPurchase(), 5, [reportedAt(2, 290), unpool], 9.16],
    ['open tagged debit after the reading, pool-named', debit(5, 8000), 6, [reportedAt(4, 290)], 38.15],
    ['open tagged debit after the reading, unpooled', debit(5, 8000), 6, [reportedAt(4, 290), unpool], 38.15],
    ['finished tagged debit after the reading, pool-named', debit(12, 8000), 13, [reportedAt(11, 290)], 210],
    ['finished tagged debit after the reading, unpooled', debit(12, 8000), 13, [reportedAt(11, 290), unpool], 210],
    // Control: the debit is already in the reported balance (reading dated after it), so nothing leaves twice.
    ['open tagged debit already in the balance, unpooled', debit(5, 8000), 8, [reportedAt(7, 290), unpool], 118.15],
  ];
  for (const [label, event, day, edits, loom] of cases) {
    const got = await read(event, day, ...edits);
    assert.equal(got.card.get('loom'), loom, `${label}: Stack card loom share`);
    assert.equal(got.native.get('loom'), loom, `${label}: native loom share`);
    assert.equal(got.unallocated, 0, `${label}: no unallocated cash`);
  }
}
module.exports = { proveSavingsAfterReadingCash };
if (require.main === module) proveSavingsAfterReadingCash().then(() => console.log('ok'), error => { console.error(error); process.exit(1); });
