'use strict';

const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { reading, debit } = require('./savings-contract-fixture');

// Rule 2. A 28.99 purchase leaves 222.86 to cover. Once the pot pays the card,
// 445.72 less the earlier 251.85 leaves only 193.87. The caption keeps the original Goal.
async function proveSavingsFundedTransition() {
  const memory = Memory.create();
  const read = async (day, history) => (await reading({ day, memory, history, opening: 47471 })).goal('loom');
  const full = await read(1);
  assert.equal(full.terms.Funded, '$222.86');
  assert.match(full.row, /sc-badge/);
  assert.equal(full.text, 'Invented loom | ✓ | Funded | $28.99 spent of $251.85');

  const partial = await read(5);
  assert.equal(partial.text, 'Invented loom | $193.87 | of $251.85', 'a lower reading removes the badge');
  assert.doesNotMatch(partial.row, /sc-badge/);
  assert.deepEqual(partial.terms, { Goal: '$251.85', Funded: '$193.87', Spent: '$28.99', Remaining: '$222.86' });

  const retained = await read(6, 30);
  assert.equal(retained.terms.Spent, '$28.99 · as of Oct 14');
  assert.equal(retained.text, 'Invented loom | —', 'a retained tally cannot qualify a badge or a current amount');

  // The balance and debit on the same day have no proven order. A pending
  // debit instead counts toward Spent while it cannot earn the settled badge.
  const sameDay = await reading({ day: 1, opening: 55000, event: debit(1, 25185, 72102) });
  const held = sameDay.goal('loom');
  assert.equal(held.terms.Spent, '$251.85');
  // Only the tagged debit is certain. The balance-time display cannot
  // turn that spending into a claim of funding or completion.
  const active = sameDay.page.context().recommendation.payPeriodViews.find(v => v.timelineRole === 'current');
  const atBalance = active.stackSummary.savingsAtBalance.details.find(d => d.key === 'commitment:loom');
  assert.equal(held.item.needed, null);
  assert.equal(held.detail.spentGoal, undefined);
  assert.equal(atBalance.fundingBasis.funded, false);
  assert.equal(atBalance.spentGoal.plannedCost, 251.85);
  assert.equal(held.text, 'Invented loom | Spent | $251.85 spent of $251.85');
  assert.doesNotMatch(held.row, /sc-badge|✓|Funded|Completed/);
  assert.equal(held.completed, false);
  const later = (await reading({ day: 2, opening: 55000, event: debit(1, 25185, 72102) })).goal('loom');
  assert.equal(later.item.needed, 0);
  assert.equal(later.detail.fundingBasis.funded, false);
  assert.equal(later.text, held.text);
  assert.deepEqual(later.terms, held.terms);
  const event = debit(1, 25185, 72102);
  const tx = event.rows.find(row => row.tags?.includes(72102));
  tx.pending = true;
  event.entries = event.entries.filter(entry => entry.id !== tx.id);
  const pending = (await reading({ day: 2, opening: 55000, event })).goal('loom');
  assert.equal(pending.text, 'Invented loom | $251.85 spent of $251.85');
  assert.doesNotMatch(pending.row, /sc-badge/);
  assert.equal(pending.completed, false);
  assert.equal(pending.item.needed, 0);
  assert.equal(pending.detail.fundingBasis.funded, false);
  assert.deepEqual(pending.terms, later.terms);
}

module.exports = { proveSavingsFundedTransition };
