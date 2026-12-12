'use strict';

const assert = require('node:assert/strict');
const { read, debit } = require('./savings-owner-reading');

async function proveUnderAndOverOnce() {
  // Rule 4. Independent 400 opening less each actual purchase. Once the
  // first goal closes, never subtract that purchase from the stock again.
  for (const [spent, left, caption] of [[20000, 200, '$200'], [25185, 148.15, '$251.85'], [30000, 100, '$300']]) {
    const result = await read({ day: 13, opening: 40000, event: debit(spent) });
    assert.deepEqual([result.totals.balance, result.later.saved, result.totals.saved, result.totals.unallocated],
      [left, left, left, 0]);
    assert.equal(result.first.text, 'Invented kite | ✓ | Completed | ' + caption + ' spent of $251.85');
  }
}

module.exports = { proveUnderAndOverOnce };
