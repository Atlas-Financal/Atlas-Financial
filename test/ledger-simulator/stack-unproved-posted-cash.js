'use strict';

const assert = require('node:assert/strict');
const { build } = require('./habits');
const { replay } = require('./replay');

// #1758: a posted Bills debit with a generic Transfer category and no proved
// other side costs the household its posted amount. Until it posts, it is
// not a held outflow. The simulator journal records the cash movement.
async function proveStackUnprovedPostedCash() {
  const seed = 37;
  const day = 5;
  const posted = build(seed, 'etransfer-out', day);
  const debit = posted.rows[0];
  debit.payee = 'Invented bank debit';
  const pending = { ...posted, entries: [], rows: [{ ...debit, pending: true }] };
  const clean = (await replay(seed, day, [])).view;
  assert.ok(clean.qualified);

  for (const [label, event, cents] of [['pending', pending, 0], ['posted', posted, debit.cents]]) {
    const { view } = await replay(seed, day, [event]);
    assert.ok(view.qualified, label);
    assert.equal(view.amounts.bad, clean.amounts.bad - cents, label + ': Classic cash deduction');
    assert.equal(view.amounts.surplus, clean.amounts.surplus - cents, label + ': Stack cash deduction');
    assert.deepEqual(view.heldRows.filter(row => row.id === debit.id).map(row => row.cents),
      cents > 0 ? [cents] : [], label + ': the hold contains at most one debit');
  }
}

module.exports = { proveStackUnprovedPostedCash };
