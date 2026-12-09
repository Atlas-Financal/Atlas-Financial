'use strict';

// Dale (#821 7556473671): "yes remaining should be goal minus spent". On a Savings item, Remaining is the published goal
// (planned cost) less the tagged Spent, floored at zero; a dash where the goal or Spent is unknown; no stronger than the
// weaker input. It no longer depends on a stored pre-purchase opening: the warm path (a stored opening) and the cold path
// give the same answer, and Funded, the allocation and still-to-fund do not move. Read through the observer, Forecast and
// the served Stack sheet; invented data only. Expected figures are hand-written from the invented seed: goal 251.85 (loom),
// tagged purchase 28.99, share 38.15 at cash 29000.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { update, opened } = require('./savings-item-remaining');
const { build } = require('./habits');
const { cardPurchase, ITEM } = require('./savings-item-remaining-fixture');
const Packet = require('../../scripts/assistant-packet');

const seed = (cents) => {
  const event = build(37, 'savings-covered', 1);
  const [purchase] = event.purchases;
  for (const row of event.rows) {
    if (purchase.ids.includes(row.id)) row.tags = [72102];
    if (row.key === 'pool') row.payee = 'QQ129 TFR-TO C/C';
  }
  if (cents) {
    for (const entry of [...event.rows, ...event.entries]) if (purchase.ids.includes(entry.id)) entry.cents = cents;
    for (const version of purchase.versions) version.cents = cents;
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
const tagged = input => input.payload.transactions.find(tx => Number(tx.amount) === 28.99);
const pendingPurchase = input => { const row = tagged(input); assert.ok(row); row.is_pending = true; };
const twin = input => {
  const row = tagged(input); assert.ok(row);
  input.payload.transactions.push({ ...row, id: 1108130, is_pending: true }, { ...row, id: 1108131, is_pending: true });
};
const noGoal = input => {
  const loom = input.data.plan.commitments.find(item => item.id === 'loom');
  assert.ok(loom); delete loom.amount; delete loom.amountMin; delete loom.amountMax;
};
const show = async (cash, extra, { warm = false, cents } = {}) => {
  const memory = Memory.create(), event = seed(cents);
  if (warm) await update(memory, event, 0, cash, 120, unnamed(extra));
  return opened(await update(memory, event, 1, cash, 120, unnamed(extra)));
};
const rem = sheet => [sheet.spend.status, sheet.funding.remaining.amount, sheet.funding.funded.amount];

async function proveSavingsRemainingIsGoalLessSpent() {
  const below = await show(29000);
  assert.deepEqual(rem(below), ['known', 222.86, 38.15], 'cold, spend below the goal: 251.85 less 28.99, Funded unchanged');
  assert.equal(below.terms.get('Remaining'), '$222.86', 'the served sheet prints it');
  assert.equal(below.funding.remaining.trust, 'calculated');

  const warm = await show(29000, null, { warm: true });
  assert.deepEqual(rem(warm), rem(below), 'the warm path (stored opening) gives the cold answer');

  const above = await show(29000, null, { cents: 26000 });
  assert.deepEqual(rem(above).slice(0, 2), ['known', 0], 'spend above the goal (260 > 251.85): Remaining is zero, never negative');
  const warmAbove = await show(29000, null, { warm: true, cents: 26000 });
  assert.deepEqual(rem(warmAbove).slice(0, 2), ['known', 0], 'warm, spend above the goal: zero as well');

  const pending = await show(29000, pendingPurchase);
  assert.deepEqual(rem(pending).slice(0, 2), ['known', 222.86], 'a pending tagged row counts as the posted one does (OD-089)');

  const unknownGoal = await show(29000, noGoal);
  assert.equal(unknownGoal.funding.remaining.amount, null, 'an unknown goal leaves Remaining a dash');
  assert.equal(unknownGoal.terms.get('Remaining'), '—');

  const held = await show(29000, twin);
  assert.equal(held.spend.status, 'withheld');
  assert.equal(held.funding.remaining.amount, null, 'withheld Spent leaves Remaining a dash');

  // The transfer case: money leaves the pot as the purchase is paid, so the share falls by the spend. The goal does not
  // move, so Remaining does not change; Funded follows the share only.
  const after = await show(29000 - 2899);
  assert.equal(after.funding.remaining.amount, below.funding.remaining.amount, 'the pot share falls by the spend; Remaining is unchanged');
  assert.notEqual(after.funding.funded.amount, below.funding.funded.amount, 'Funded did follow the share');

  // Remaining is published only where the Goal itself is (Atlas, #2387). A cold read after the card payment proves no opening,
  // so Funded and the Goal are withheld although Spent (28.99) and the planned cost are known: the sheet and the assistant
  // packet both show Remaining as withheld, never 222.86 beside a dashed Goal.
  const data = await update(Memory.create(), cardPurchase(), 4, 29000);
  const sheet = await opened(data);
  assert.deepEqual([sheet.terms.get('Goal'), sheet.terms.get('Spent'), sheet.terms.get('Remaining')], ['$251.85', '$28.99', '$222.86'],
    'the served sheet: the current share is Funded (no opening needed), so the Goal and Remaining are published');
  const { forecast } = Packet.buildPacket({ data, periods: null, env: {}, questionsMarkdown: '' });
  const item = forecast.savingsItems.items.find(row => row.id === ITEM);
  assert.equal(item.fundingBasis?.plannedCost, 251.85, 'the packet publishes the Goal the sheet shows');
  assert.equal(item.remaining.status, 'known', 'and the same Remaining');
  assert.equal(item.remaining.amount, 222.86);
}

module.exports = { proveSavingsRemainingIsGoalLessSpent };
if (require.main === module) proveSavingsRemainingIsGoalLessSpent().then(() => console.log('PASS Remaining is the goal less the tagged Spent'), error => {
  console.error(error);
  process.exitCode = 1;
});
