'use strict';

const assert = require('node:assert/strict');
const { read } = require('./savings-owner-reading');
const Memory = require('../../scripts/server-observation-memory');

async function proveFundedFollowsBalance() {
  // Rule 2. The same page session sees a later item's 28.99 payment
  // bring a 275 pot below the first item's 251.85 goal.
  const memory = Memory.create();
  const full = await read({ memory, day: 1, opening: 27500 });
  assert.equal(full.first.text, 'Invented kite | ✓ | Funded | $0 spent of $251.85');
  assert.deepEqual([full.first.saved, full.later.saved], [251.85, 23.15]);
  const sameDay = await read({ memory, day: 3, opening: 27500 });
  assert.equal(sameDay.later.saved, null, 'uncertain posting order cannot manufacture a zero');
  assert.match(sameDay.later.sheet, /Spent \| \$28.99/);
  const short = await read({ memory, day: 4, opening: 27500 });
  assert.deepEqual([short.totals.balance, short.first.saved, short.later.saved], [246.01, 246.01, 0]);
  assert.equal(short.first.text, 'Invented kite | $246.01 | of $251.85');
  assert.match(short.first.sheet, /Funded \| \$246.01/);
}

module.exports = { proveFundedFollowsBalance };
