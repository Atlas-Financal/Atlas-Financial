'use strict';

const assert = require('node:assert/strict');
const { read, debit } = require('./savings-owner-reading');
const { date } = require('./household');

async function proveCompletionWindow() {
  // Rule 3. On the due date 51.85 remains reserved. Its release the next
  // day (or on an earlier explicit close) leaves the full 200 for item two.
  const at = (day, edit) => read({ day, opening: 40000, event: debit(20000), edit });
  const due = await at(12);
  assert.deepEqual([due.first.saved, due.later.saved], [51.85, 148.15]);
  assert.equal(due.first.text, 'Invented kite | ✓ | Funded | $200 spent of $251.85');
  assert.doesNotMatch(due.html, /class="sc-completed"/);
  const owner = await at(4, input => { input.data.plan.commitments.find(row => row.id === 'kite').settledOn = date(2); });
  for (const result of [owner, await at(13)]) {
    assert.match(result.html, /<details class="sc-completed"><summary><b>COMPLETED<\/b><\/summary>[\s\S]*?data-stack-sheet="savings:commitment:kite"/);
    assert.equal(result.first.text, 'Invented kite | ✓ | Completed | $200 spent of $251.85');
    assert.match(result.first.sheet, /INVENTED WORKSHOP/);
    assert.deepEqual([result.later.saved, result.totals.needed, result.totals.unallocated], [200, 251.85, 0]);
  }
  const next = await at(15);
  assert.doesNotMatch(next.first.text, /Completed|Funded/);
  assert.match(next.first.sheet, /Spent \| \$200/);
  assert.deepEqual([next.later.saved, next.totals.unallocated], [200, 0]);
}

module.exports = { proveCompletionWindow };
