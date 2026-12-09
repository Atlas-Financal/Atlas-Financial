'use strict';

// Fix-forward for #2378 (LEAD 15 on #2307): once Spent became known for an item with tagged spending, the Funded and
// Remaining of a combined-pot goal that no pool names went to a dash on a cold observation, although Forecast still
// publishes its share. #2296: the published share is that item's Funded (a true zero when the pot is spent before it);
// Remaining is the goal 251.85 less the tagged Spent (Dale, #821 7556473671), whatever the share. Spent is shown beside it.
// Read through the observer, Forecast and the served Stack sheet; invented data only. Expected figures are hand-written
// from the invented seed: the share is 38.15 (cash 29000) or 0 (cash 10000), the tagged purchase is 28.99.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { update, opened } = require('./savings-item-remaining');
const { build } = require('./habits');

const seed = () => {
  const event = build(37, 'savings-covered', 1);
  const [purchase] = event.purchases;
  for (const row of event.rows) {
    if (purchase.ids.includes(row.id)) row.tags = [72102];
    if (row.key === 'pool') row.payee = 'QQ129 TFR-TO C/C';
  }
  event.onlyItemOnCard = true;
  return event;
};
// No physical pool names loom in its goalRefs or any confirmed allocation: a combined-pot goal.
const unnamed = extra => input => {
  const block = input.data.plan.savingsEarmarks;
  const names = ref => ref && ref.kind === 'commitment' && ref.id === 'loom';
  for (const pool of block.pools) if (Array.isArray(pool.goalRefs)) pool.goalRefs = pool.goalRefs.filter(ref => !names(ref));
  for (const anchor of block.history || []) for (const pool of anchor.pools) pool.allocations = pool.allocations.filter(a => !names(a.goalRef));
  if (extra) extra(input);
};
const pendingPurchase = input => {
  const row = input.payload.transactions.find(tx => Number(tx.amount) === 28.99);
  assert.ok(row, 'the invented tagged purchase is in the window');
  row.is_pending = true;
};
const show = async (cash, extra, warm) => {
  const memory = Memory.create(), event = seed();
  if (warm) await update(memory, event, 0, cash, 120, unnamed(extra));
  return opened(await update(memory, event, 1, cash, 120, unnamed(extra)));
};
const facts = sheet => [sheet.spend.status, sheet.spend.amount, sheet.funding.funded.amount, sheet.funding.remaining.amount];

async function proveUnpooledShareStaysFunded() {
  // Cold observation: no stored opening for the item, Spent known.
  const below = await show(29000);
  assert.deepEqual(facts(below), ['known', 28.99, 38.15, 222.86], '(a) tagged spend below the share: Funded is the share, Spent is known');
  assert.match(below.rowText, /\$38\.15/, '(a) the row carries the same Funded figure');
  assert.doesNotMatch(below.rowText, /— saved/, '(a) the row is not the dashed saved-and-spent form');
  assert.equal(below.terms.get('Funded'), '$38.15');
  assert.equal(below.terms.get('Spent'), '$28.99');

  const above = await show(10000);
  assert.deepEqual(facts(above), ['known', 28.99, 0, 222.86], '(b) tagged spend above the share: a true zero is a figure, never a dash');
  assert.equal(above.terms.get('Funded'), '$0');

  const pending = await show(29000, pendingPurchase);
  assert.deepEqual(facts(pending), ['known', 28.99, 38.15, 222.86], '(c) a pending tagged row leaves Funded at the share');

  // Controls: the paths this fallback does not touch keep their values.
  const warm = await show(29000, null, true);
  assert.deepEqual(facts(warm), ['known', 28.99, 38.15, 222.86], 'warm: a stored opening gives the cold Funded and Remaining');
  const warmAbove = await show(10000, null, true);
  assert.deepEqual(facts(warmAbove), ['known', 28.99, 0, 222.86], 'warm, spend above the share: Funded 0, Remaining unchanged');
  const memory = Memory.create();
  const none = await opened(await update(memory, seed(), 0, 29000, 120, unnamed()));
  assert.deepEqual(facts(none), ['known', 0, 38.15, 251.85], 'no tagged spending: Funded is the share, Remaining is the whole goal');
}

module.exports = { proveUnpooledShareStaysFunded };
if (require.main === module) proveUnpooledShareStaysFunded().then(() => console.log('PASS an unpooled goal keeps its Funded share once Spent is known'), error => {
  console.error(error);
  process.exitCode = 1;
});
