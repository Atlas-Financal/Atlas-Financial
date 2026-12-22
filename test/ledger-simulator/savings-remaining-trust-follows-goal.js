'use strict';

// #2388 (Codex finding on #2387): Remaining is the goal less the tagged Spent, and its trust is no stronger than the goal's own
// confidence and Spent's. An estimated goal gives an estimated Remaining, on the served sheet's published fact and in the
// assistant packet; a confirmed goal stays calculated. This only makes a tag more cautious: the amount does not move.
// Read through the observer, Forecast and the assistant packet; invented data only. Warm observation (a stored opening makes
// the Goal publish): goal 251.85, tagged purchase 28.99, Remaining 222.86.
const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const Packet = require('../../scripts/assistant-packet');
const { update, opened } = require('./savings-item-remaining');
const { cardPurchase, ITEM } = require('./savings-item-remaining-fixture');

const withConfidence = confidence => input => {
  const loom = input.data.plan.commitments.find(item => item.id === 'loom');
  assert.ok(loom);
  loom.confidence = confidence;
};
async function read(confidence, day = 1) {
  const memory = Memory.create(), event = cardPurchase(), edit = withConfidence(confidence);
  await update(memory, event, 0, 29000, 120, edit);
  const data = await update(memory, event, day, 29000, 120, edit);
  const sheet = await opened(data);
  const { forecast } = Packet.buildPacket({ data, periods: null, env: {}, questionsMarkdown: '' });
  return { sheet, packet: forecast.savingsItems.items.find(row => row.id === ITEM) };
}

async function proveRemainingTrustFollowsGoal() {
  // FL-S2 (TL D6 Dec 19; D34/D25 accept a more cautious tag; 3.1-1 each figure only as strong as its evidence): the unpaid 28.99 is a reserve held for a
  // Savings payment not yet made, so on day 1 even a confirmed goal's Remaining is estimated. Hand: share 290.00 - 251.85 - 28.99 = 9.16; Funded 38.15; Remaining 9.16 (was 222.86).
  // Day 4 (the card paid from Savings, pot 261.01): the reserve is real cash out, the same 9.16 is calculated for a confirmed goal; an estimated goal stays estimated.
  const confirmed = await read('confirmed');
  assert.deepEqual([confirmed.sheet.funding.remaining.amount, confirmed.sheet.funding.remaining.trust], [9.16, 'estimated'],
    'a confirmed goal with an unpaid reserve: Remaining is estimated (the reserve)');
  assert.equal(confirmed.packet.remaining.trust, 'estimated');
  const paid = await read('confirmed', 4);
  assert.deepEqual([paid.sheet.funding.remaining.amount, paid.sheet.funding.remaining.trust], [9.16, 'calculated'],
    'a confirmed goal, charge paid: Remaining is calculated');
  assert.equal(paid.packet.remaining.trust, 'calculated');

  const estimated = await read('estimated');
  assert.deepEqual([estimated.sheet.funding.remaining.amount, estimated.sheet.funding.remaining.trust], [9.16, 'estimated'],
    'an estimated goal: the same amount, tagged estimated (never stronger than the goal)');
  assert.equal(estimated.sheet.funding.funded.trust, 'estimated', 'Funded already carried the estimate');
  assert.equal(estimated.packet.remaining.trust, 'estimated', 'the assistant packet carries the same tag');
  const estimatedPaid = await read('estimated', 4);
  assert.deepEqual([estimatedPaid.sheet.funding.remaining.amount, estimatedPaid.sheet.funding.remaining.trust], [9.16, 'estimated'],
    'an estimated goal stays estimated after the charge is paid (never stronger than the goal)');
}

module.exports = { proveRemainingTrustFollowsGoal };
if (require.main === module) proveRemainingTrustFollowsGoal().then(() => console.log('PASS Remaining trust follows the goal'), error => {
  console.error(error);
  process.exitCode = 1;
});
