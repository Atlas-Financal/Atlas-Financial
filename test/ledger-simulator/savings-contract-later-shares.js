'use strict';

const assert = require('node:assert/strict');
const { reading, debit } = require('./savings-contract-fixture');
const { providerId } = require('./household');

// Rule 4. All three readings start at 390, include the day-12 debit and are
// observed on day 13. Relative to plan the later share rises 51.85 or falls 48.15.
async function proveSavingsLaterShares() {
  for (const [cents, spent, left, line] of [
    [20000, '$200', 190, '$190'], [25185, '$251.85', 138.15, '$138.15'], [30000, '$300', 90, '$90'],
  ]) {
    const { goal, totals } = await reading({ day: 13, opening: 39000, event: debit(12, cents) });
    assert.equal(goal('kite').terms.Spent, spent);
    assert.deepEqual([totals.balance, goal('loom').item.saved, totals.unallocated], [left, left, 0],
      'later goal gets the observed pot once for debit ' + cents);
    assert.equal(goal('loom').text, 'Invented loom | Due Dec 11, 2026 | ' + line + ' | of $251.85');
  }

  // Same debit, repeated tag and renamed tag; an unrelated purchase is outside the pot.
  const control = await reading({ day: 13, opening: 39000, event: debit(12, 20000), edit(input) {
    const tx = input.payload.transactions.find(row => row.tag_ids?.includes(72101));
    tx.tag_ids.push(72101);
    input.payload.tags.find(tag => tag.id === 72101).name = 'Invented rename';
    input.payload.transactions.push({ ...tx, id: 922233, amount: '20.00', tag_ids: [],
      plaid_account_id: providerId('card'), payee: 'Invented unrelated' });
  } });
  assert.equal(control.goal('kite').terms.Spent, '$200');
  assert.equal(control.goal('loom').terms.Spent, '$0');
  assert.equal(control.goal('loom').item.saved, 190);
}

module.exports = { proveSavingsLaterShares };
