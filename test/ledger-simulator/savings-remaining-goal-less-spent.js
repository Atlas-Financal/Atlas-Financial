'use strict';

// FL-S2 re-point (TL D6, Dec 19; the TL Dec 19 Savings ruling, 3.5 rule 1 AMENDMENTS-EXPORT L222, 3.1-3 L15 / L105): Funded is money set aside INCLUDING
// what was spent, Remaining = Funded - Spent (floored at 0), and the tagged 28.99 leaves the Savings pot ONCE (reserved while unpaid). Hand, invented seed:
// pot 290.00, kite (due first) 251.85, loom goal 251.85, loom's tagged purchase 28.99:
//   share = 290.00 - 251.85 - 28.99 = 9.16; Funded = min(251.85, 9.16 + 28.99) = 38.15; Remaining = 38.15 - 28.99 = 9.16.
// The pot-constrained rule replaces an earlier rule that counted no pot constraint.
// On a Savings item, Remaining is
// Funded less the tagged Spent, floored at zero; a dash where the goal or Spent is unknown; no stronger than the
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
const show = async (cash, extra, { warm = false, cents, day = 1 } = {}) => {
  const memory = Memory.create(), event = seed(cents);
  if (warm) await update(memory, event, 0, cash, 120, unnamed(extra));
  return opened(await update(memory, event, day, cash, 120, unnamed(extra)));
};
const rem = sheet => [sheet.spend.status, sheet.funding.remaining.amount, sheet.funding.funded.amount];

async function proveSavingsRemainingIsGoalLessSpent() {
  const below = await show(29000);
  // Hand: share 290.00 - 251.85 - 28.99 = 9.16; Funded 9.16 + 28.99 = 38.15; Remaining 38.15 - 28.99 = 9.16 (was 222.86 = 251.85 - 28.99).
  assert.deepEqual(rem(below), ['known', 9.16, 38.15], 'cold, spend below the goal: Funded 38.15 less Spent 28.99');
  assert.equal(below.terms.get('Remaining'), '$9.16', 'the served sheet prints it');
  // The 28.99 is a reserve held for a Savings payment not yet made: not a calculated fact but an estimate (3.1-1 AMENDMENTS-EXPORT L9: each figure
  // only as strong as its evidence; TL D6). The pooled goal with the same reserve already reads estimated.
  assert.equal(below.funding.remaining.trust, 'estimated');

  const warm = await show(29000, null, { warm: true });
  assert.deepEqual(rem(warm), rem(below), 'the warm path (stored opening) gives the cold answer');

  const above = await show(29000, null, { cents: 26000 });
  assert.deepEqual(rem(above).slice(0, 2), ['known', 0], 'spend above the goal (260 > 251.85): Remaining is zero, never negative');
  const warmAbove = await show(29000, null, { warm: true, cents: 26000 });
  assert.deepEqual(rem(warmAbove).slice(0, 2), ['known', 0], 'warm, spend above the goal: zero as well');

  const pending = await show(29000, pendingPurchase);
  // Hand as for the posted row (OD-089: a pending tagged row counts as the posted one does): Remaining 9.16. STILL FAILS ON THE RELEASE:
  // a pending charge on an unpooled goal is not reserved (TL D8: no change before the switch; after-the-switch item).
  assert.deepEqual(rem(pending).slice(0, 2), ['known', 9.16], 'a pending tagged row counts as the posted one does (OD-089)');

  const unknownGoal = await show(29000, noGoal);
  assert.equal(unknownGoal.funding.remaining.amount, null, 'an unknown goal leaves Remaining a dash');
  assert.equal(unknownGoal.terms.get('Remaining'), '—');

  const held = await show(29000, twin);
  assert.equal(held.spend.status, 'withheld');
  assert.equal(held.funding.remaining.amount, null, 'withheld Spent leaves Remaining a dash');

  // The transfer case: the card is paid from Savings on day 3, so the pot read on day 4 is 290.00 - 28.99 = 261.01. The old premise (the pot
  // share falls by the spend while Remaining does not move) cannot hold once the unpaid charge is reserved: the day-1 read already held the
  // 28.99, so paying it moves nothing (count once, L15 / L105). Hand: share 261.01 - 251.85 = 9.16; Funded 9.16 + 28.99 = 38.15; Remaining 9.16.
  // The same read the old line made (day 1 with the pot already 28.99 lower, charge unpaid) is a different world: share max(0, 261.01 - 251.85
  // - 28.99) = 0, Funded 28.99, Remaining 0; the pot cannot hold a charge twice.
  const after = await show(29000, null, { day: 4 });
  assert.equal(after.funding.remaining.amount, below.funding.remaining.amount, 'paying the reserved charge moves nothing: Remaining 9.16 on day 1 and day 4');
  assert.equal(after.funding.funded.amount, below.funding.funded.amount, 'Funded 38.15 on day 1 and day 4: the charge counted once');
  const lowered = await show(29000 - 2899);
  assert.deepEqual([lowered.funding.funded.amount, lowered.funding.remaining.amount], [28.99, 0], 'a pot already 28.99 lower with the charge unpaid: share 0');

  // Remaining is published only where the Goal itself is (Atlas, #2387). A cold read after the card payment proves no opening,
  // so Funded and the Goal are withheld although Spent (28.99) and the planned cost are known: the sheet and the assistant
  // packet both show Remaining as withheld, never a figure beside a dashed Goal. Here the current share is published (day 4, pot 261.01):
  // hand share 261.01 - 251.85 = 9.16, Funded 38.15, Remaining 9.16 (was 222.86).
  const data = await update(Memory.create(), cardPurchase(), 4, 29000);
  const sheet = await opened(data);
  assert.deepEqual([sheet.terms.get('Goal'), sheet.terms.get('Spent'), sheet.terms.get('Remaining')], ['$251.85', '$28.99', '$9.16'],
    'the served sheet: the current share is Funded (no opening needed), so the Goal and Remaining are published');
  const { forecast } = Packet.buildPacket({ data, periods: null, env: {}, questionsMarkdown: '' });
  const item = forecast.savingsItems.items.find(row => row.id === ITEM);
  assert.equal(item.fundingBasis?.plannedCost, 251.85, 'the packet publishes the Goal the sheet shows');
  assert.equal(item.remaining.status, 'known', 'and the same Remaining');
  assert.equal(item.remaining.amount, 9.16);
}

module.exports = { proveSavingsRemainingIsGoalLessSpent };
if (require.main === module) proveSavingsRemainingIsGoalLessSpent().then(() => console.log('PASS Remaining is the goal less the tagged Spent'), error => {
  console.error(error);
  process.exitCode = 1;
});
