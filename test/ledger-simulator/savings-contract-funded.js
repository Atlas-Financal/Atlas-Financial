'use strict';

const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { reading, debit } = require('./savings-contract-fixture');

// Rule 2. A 28.99 purchase leaves 222.86 to cover. It is owed from the pot at once, before the card is paid and after (amendment 3.1, part 3).
// Pot 474.71: 474.71 - 251.85 - 28.99 = 193.87 is left for loom, less than 222.86: no badge. Funded = 193.87 + 28.99 = 222.86 (SR2), and
// 193.87 is left of it. Once the pot pays the card, 445.72 - 251.85 = 193.87 again: the same row. Pot 503.70 = 2 x 251.85 leaves the full
// 222.86: the badge, and one cent less removes it. The caption keeps the original Goal.
async function proveSavingsFundedTransition() {
  const memory = Memory.create();
  const read = async (day, history) => (await reading({ day, memory, history, opening: 47471 })).goal('loom');
  for (const day of [1, 5]) {
    const full = (await reading({ day, opening: 50370 })).goal('loom');
    assert.equal(full.terms.Funded, '$251.85');
    assert.match(full.row, /sc-badge/);
    assert.equal(full.text, 'Invented loom | Due Dec 11, 2026 | ✓ | Funded | $28.99 spent of $251.85');
  }
  const short = (await reading({ day: 1, opening: 50369 })).goal('loom');
  assert.equal(short.text, 'Invented loom | Due Dec 11, 2026 | $251.84 | of $251.85', 'one cent short: no badge');
  assert.doesNotMatch(short.row, /sc-badge/);

  for (const day of [1, 5]) {
    const partial = await read(day);
    assert.equal(partial.text, 'Invented loom | Due Dec 11, 2026 | $222.86 | of $251.85', 'a pot that does not cover the rest gives no badge');
    assert.doesNotMatch(partial.row, /sc-badge/);
    assert.deepEqual(partial.terms, { Goal: '$251.85', Funded: '$222.86', Spent: '$28.99', Remaining: '$193.87' });
  }

  const retained = await read(6, 30);
  assert.equal(retained.terms.Spent, '$28.99 · as of Oct 14');
  assert.equal(retained.text, 'Invented loom | Due Dec 11, 2026 | —', 'a retained tally cannot qualify a badge or a current amount');

  // The balance and debit on the same day have no proven order. A pending
  // debit instead counts toward Spent while it cannot earn the settled badge. Spent equals the goal to the cent, 251.85 of 251.85: "Spent".
  const held = (await reading({ day: 1, opening: 55000, event: debit(1, 25185, 72102) })).goal('loom');
  assert.equal(held.terms.Spent, '$251.85');
  assert.equal(held.text, 'Invented loom | Due Dec 11, 2026 | Spent | $251.85 spent of $251.85');
  const event = debit(1, 25185, 72102);
  const tx = event.rows.find(row => row.tags?.includes(72102));
  tx.pending = true;
  event.entries = event.entries.filter(entry => entry.id !== tx.id);
  const pending = (await reading({ day: 2, opening: 55000, event })).goal('loom');
  assert.equal(pending.text, 'Invented loom | Due Dec 11, 2026 | $251.85 spent of $251.85');
  assert.doesNotMatch(pending.row, /sc-badge/);
}

module.exports = { proveSavingsFundedTransition };
