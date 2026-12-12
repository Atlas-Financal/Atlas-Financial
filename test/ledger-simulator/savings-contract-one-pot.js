'use strict';

const assert = require('node:assert/strict');
const { reading } = require('./savings-contract-fixture');
const { providerId } = require('./household');

// Rule 1. The earlier goal takes 251.85 of 290. The later one has spent 28.99,
// so it can claim 222.86 but receives only 38.15, regardless of account or tag.
async function proveSavingsOnePot() {
  const reverse = input => input.data.plan.commitments.reverse();
  const split = input => {
    reverse(input);
    for (const [key, balance] of [['pool', '90.00'], ['reserve', '200.00']]) {
      input.payload.plaid_accounts.find(a => a.id === providerId(key)).balance = balance;
    }
    for (const row of input.data.plan.savingsPoolObservation.accounts) row.value = row.accountId === 'savings' ? 90 : 200;
  };
  const retag = input => {
    split(input);
    input.accountMap.savingsLinks.links.find(link => link.goalRef.id === 'loom').tagId = 72103;
    input.payload.transactions.find(tx => tx.tag_ids?.includes(72102)).tag_ids = [72103];
  };
  for (const edit of [undefined, reverse, split, retag]) {
    const { items, totals, goal, cards } = await reading({ day: 1, edit });
    assert.deepEqual(Array.from(items, i => [i.id, i.saved, i.needed]), [
      ['commitment:kite', 251.85, 251.85], ['commitment:loom', 38.15, 222.86],
    ], 'one pot funds the earlier goal first');
    assert.deepEqual([totals.balance, totals.unallocated], [290, 0]);
    assert.equal(goal('loom').terms.Spent, '$28.99');
    assert.equal(goal('loom').text, 'Invented loom | $38.15 | of $251.85');
    assert.ok(cards.indexOf(goal('kite').row) < cards.indexOf(goal('loom').row));
  }
  const surplus = await reading({ day: 1, opening: 50000, edit: reverse });
  assert.deepEqual(Array.from(surplus.items, i => i.saved), [251.85, 222.86]);
  assert.equal(surplus.totals.unallocated, 25.29, '500 less the two claims stays unallocated');
}

module.exports = { proveSavingsOnePot };
