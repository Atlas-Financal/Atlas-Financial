'use strict';

const assert = require('node:assert/strict');
const { read } = require('./savings-owner-reading');

async function proveTagTriggerAndIsolation() {
  // Rule 5. The same unreviewed transaction counts once after the exact
  // tag arrives. Two ambiguous pending twins cannot blank the other goal.
  const observe = mode => read({ edit(input) {
    const rows = input.payload.transactions, tx = rows.find(row => row.tag_ids?.includes(72102));
    tx.status = 'unreviewed';
    if (mode === 'untagged') tx.tag_ids = [];
    if (mode === 'ambiguous') rows.push({ ...tx, id: 91260, is_pending: true }, { ...tx, id: 91261, is_pending: true });
  } });
  const before = await observe('untagged'), after = await observe('tagged'), held = await observe('ambiguous');
  assert.match(before.later.sheet, /Spent \| \$0/);
  assert.doesNotMatch(before.later.sheet, /INVENTED WORKSHOP/);
  assert.match(after.later.sheet, /Spent \| \$28.99 \| Remaining \| \$222.86/);
  assert.equal(after.later.sheet.match(/INVENTED WORKSHOP/g)?.length, 1);
  assert.match(held.later.sheet, /Spent \| — \| Remaining \| —/);
  for (const result of [before, after, held]) {
    assert.equal(result.totals.balance, 290);
    assert.equal(result.first.text, 'Invented kite | ✓ | Funded | $0 spent of $251.85');
  }
}

module.exports = { proveTagTriggerAndIsolation };
