'use strict';

const assert = require('node:assert/strict');

function allocations(view, id) {
  return view.buys.filter(row => row.id === id).map(row => [row.owner, row.cents]);
}

function sharedShoppingControl({ seed, day, events, baseline }, view) {
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.habit, 'shopping');
  assert.equal(event.rows.length, 1);
  const [debit] = event.rows;
  assert.equal(debit.label, 'Shopping');
  assert.ok(!debit.pending && debit.sync <= day && debit.cents > 0);
  assert.ok(baseline.qualified && view.qualified && baseline.sourceDay === day && view.sourceDay === day);

  const expected = [['other-spending', debit.cents]];
  const owners = allocations(view, debit.id);
  assert.deepEqual(owners, expected, 'the purchase has exactly one published allocation, in Other');
  const other = view.budgets.find(row => row.id === 'other-spending');
  const baseOther = baseline.budgets.find(row => row.id === 'other-spending');
  assert.ok(other && Number.isSafeInteger(other.spent));
  assert.ok(!baseOther || Number.isSafeInteger(baseOther.spent));
  const rows = other.rows.filter(row => row.id === debit.id);
  assert.deepEqual(rows.map(row => row.cents), [debit.cents], 'one charge in the Other detail');
  assert.equal(other.spent - (baseOther?.spent ?? 0), debit.cents, 'Other total');
  for (const field of ['spending', 'bad', 'surplus']) assert.ok(Number.isSafeInteger(baseline.amounts[field]));
  assert.equal(view.amounts.spending, baseline.amounts.spending + debit.cents, 'total spending');
  assert.equal(view.amounts.bad, baseline.amounts.bad - debit.cents, 'Balance After Deductions');
  assert.equal(view.amounts.surplus, baseline.amounts.surplus - debit.cents, 'Surplus');
  return { seed, panel: event.habit, debit: debit.id, allocations: owners,
    spending: view.amounts.spending, bad: view.amounts.bad, surplus: view.amounts.surplus };
}

module.exports = { allocations, sharedShoppingControl };
