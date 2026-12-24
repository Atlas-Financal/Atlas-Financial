'use strict';

// Fix-forward for #2378 (LEAD 15 on #2307): once Spent became known for an item with tagged spending, the Funded and
// Remaining of a combined-pot goal that no pool names went to a dash on a cold observation, although Forecast still
// publishes its share. #2296: the published share is that item's Funded (a true zero when the pot is spent before it);
// Remaining is Funded less the tagged Spent (floored at 0) once the unpaid tagged 28.99 is reserved once (FL-S2 re-point, TL D6; the TL Dec 19
// Savings ruling; 3.5 rule 1 AMENDMENTS-EXPORT L222, 3.1-3 L15 / L105). The share now reflects the pot constraint. Spent is shown beside it.
// Hand, pot 290.00: share 290.00 - 251.85 - 28.99 = 9.16; Funded 9.16 + 28.99 = 38.15; Remaining 38.15 - 28.99 = 9.16.
// Pot 100.00: the pot goes to kite, share 0, Remaining 0 (Funded 0 - 28.99 floored, or 28.99 - 28.99); the Funded of 0 below is the
// share-of-0 case TL D7 leaves for after the switch: it STILL FAILS (the release prints 28.99).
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
  assert.deepEqual(facts(below), ['known', 28.99, 38.15, 9.16], '(a) tagged spend below the share: Funded is the share, Spent is known');
  assert.match(below.rowText, /\$38\.15/, '(a) the row carries the same Funded figure');
  assert.doesNotMatch(below.rowText, /— saved/, '(a) the row is not the dashed saved-and-spent form');
  assert.equal(below.terms.get('Funded'), '$38.15');
  assert.equal(below.terms.get('Spent'), '$28.99');

  const above = await show(10000);
  assert.deepEqual(facts(above), ['known', 28.99, 0, 0], '(b) tagged spend above the share: a true zero is a figure, never a dash');
  assert.equal(above.terms.get('Funded'), '$0');

  const pending = await show(29000, pendingPurchase);
  // Hand as for the posted row: Funded 38.15, Remaining 9.16. STILL FAILS ON THE RELEASE (pending charge not reserved; TL D8, after the switch).
  assert.deepEqual(facts(pending), ['known', 28.99, 38.15, 9.16], '(c) a pending tagged row leaves Funded at the share');

  // Controls: the paths this fallback does not touch keep their values.
  const warm = await show(29000, null, true);
  assert.deepEqual(facts(warm), ['known', 28.99, 38.15, 9.16], 'warm: a stored opening gives the cold Funded and Remaining');
  const warmAbove = await show(10000, null, true);
  assert.deepEqual(facts(warmAbove), ['known', 28.99, 0, 0], 'warm, spend above the share: Funded 0, Remaining 0 (Funded 0 STILL FAILS: TL D7, after the switch)');
  const memory = Memory.create();
  const none = await opened(await update(memory, seed(), 0, 29000, 120, unnamed()));
  // Hand: nothing tagged yet, nothing to reserve: share 290.00 - 251.85 = 38.15; Funded 38.15; Remaining 38.15 - 0 = 38.15 (was the whole goal 251.85).
  assert.deepEqual(facts(none), ['known', 0, 38.15, 38.15], 'no tagged spending: Funded is the share, Remaining is Funded less Spent');
}

module.exports = { proveUnpooledShareStaysFunded };
if (require.main === module) proveUnpooledShareStaysFunded().then(() => console.log('PASS an unpooled goal keeps its Funded share once Spent is known'), error => {
  console.error(error);
  process.exitCode = 1;
});
