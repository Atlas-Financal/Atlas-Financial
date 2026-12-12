'use strict';

const assert = require('node:assert/strict');
const { read, debit } = require('./savings-owner-reading');
const { providerId } = require('./household');

async function proveOnePotOrder() {
  // Rule 1. Reversing the roster, reversing the physical pools and moving
  // stock between them must leave 290 = 251.85 + 38.15 in date order.
  const split = await read({ edit(input) {
    const plan = input.data.plan;
    plan.commitments.reverse();
    plan.savingsEarmarks.pools.reverse();
    for (const [key, id, amount] of [['pool', 'savings', 60], ['reserve', 'savings-dont-touch', 230]]) {
      input.payload.plaid_accounts.find(row => row.id === providerId(key)).balance = amount.toFixed(2);
      plan.savingsPoolObservation.accounts.find(row => row.accountId === id).value = amount;
    }
  } });
  for (const result of [await read(), split]) {
    assert.deepEqual([result.first.saved, result.later.saved, result.totals.unallocated], [251.85, 38.15, 0]);
    assert.ok(result.html.indexOf('savings:commitment:kite') < result.html.indexOf('savings:commitment:loom'));
  }
  // Retag the same transaction once the first item is finished. Its record
  // changes but the remaining claim and the reported pot do not.
  const untagged = await read({ day: 13, opening: 40000, event: debit(20000), edit(input) {
    input.payload.transactions.find(tx => tx.tag_ids?.includes(72101)).tag_ids = [];
  } });
  const tagged = await read({ day: 13, opening: 40000, event: debit(20000) });
  assert.match(untagged.first.sheet, /Spent \| \$0/);
  assert.match(tagged.first.sheet, /Spent \| \$200/);
  for (const result of [untagged, tagged]) {
    assert.deepEqual([result.totals.balance, result.later.saved, result.later.needed], [200, 200, 251.85]);
  }
}

module.exports = { proveOnePotOrder };
