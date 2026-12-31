'use strict';

const assert = require('node:assert/strict');
const { reading } = require('./savings-contract-fixture');
const { providerId } = require('./household');

// Rule 1. The earlier goal takes 251.85 of 290. The later one has spent 28.99,
// so it can claim 222.86 but receives 9.16 after reserving the unpaid charge.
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
    // RE-POINT (RP-SAVINGS; TL ruling 2 Dec 19, R40 Savings by name, owner decision SR2 2026-12-16, amendment 3.5 plain goal tag =
    // paid by Savings, the tagged-card reserve; the rule W2f-A applied in savings-row-matches-sheet). Rule 1 (one pot, earlier goal
    // first) is unchanged and still asserted by the order below. Was loom saved 38.15. Hand: the 28.99 tagged purchase is on the card
    // and the pot pays it only on day 3 (savings-covered, at: 2), so on day 1 it is a tagged-card reserve of 28.99.
    //   kite: claim 251.85, share 251.85; left = 290.00 - 251.85 = 38.15.
    //   loom: claim = 251.85 - 28.99 = 222.86; net share = min(222.86, 38.15 - 28.99) = 9.16.
    //   Funded (gross, the row) = min(251.85, 9.16 + 28.99) = 38.15, so the row text below is unchanged.
    assert.deepEqual(Array.from(items, i => [i.id, i.saved, i.needed]), [
      ['commitment:kite', 251.85, 251.85], ['commitment:loom', 9.16, 222.86],
    ], 'one pot funds the earlier goal first');
    assert.deepEqual([totals.balance, totals.unallocated], [290, 0]);
    assert.equal(goal('loom').terms.Spent, '$28.99');
    assert.equal(goal('loom').text, 'Invented loom | Due Dec 11, 2026 | $38.15 | of $251.85');
    assert.ok(cards.indexOf(goal('kite').row) < cards.indexOf(goal('loom').row));
  }
  const surplus = await reading({ day: 1, opening: 50000, edit: reverse });
  // RE-POINT (RP-SAVINGS; same rule: TL ruling 2 / SR2 / 3.5 tagged-card reserve). Was [251.85, 222.86] and 25.29 unallocated.
  // Hand at opening 500.00: kite 251.85; left = 500.00 - 251.85 = 248.15; the unpaid tagged card purchase reserves 28.99, so
  //   loom's net share = min(claim 222.86, 248.15 - 28.99 = 219.16) = 219.16; unallocated = 248.15 - 28.99 - 219.16 = 0.
  assert.deepEqual(Array.from(surplus.items, i => i.saved), [251.85, 219.16]);
  assert.equal(surplus.totals.unallocated, 0, '500 less the earlier goal, the card reserve and the later share leaves nothing');

  // Amendment 3.5 (AMENDMENTS-EXPORT.md:238) makes the tagged purchase Savings-paid.
  // In cents, the same ordered claims and reserve leave 53000 - 25185 - 2899 - 22286 = 2630.
  const excess = await reading({ day: 1, opening: 53000, edit: reverse });
  assert.deepEqual(Array.from(excess.items, i => i.saved), [251.85, 222.86]);
  assert.equal(excess.totals.unallocated, 26.30, 'unused Savings remains unallocated after both claims and the reserve');
}

module.exports = { proveSavingsOnePot };
