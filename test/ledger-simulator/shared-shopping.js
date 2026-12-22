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

  // Owner (Dale, #821, 2026-11-30; #1760): a purchase the ledger files under Shopping, with no owner evidence, is
  // counted once, in the Shopping row, and not in Other spending.
  const expected = [['shopping', debit.cents]];
  const owners = allocations(view, debit.id);
  assert.deepEqual(owners, expected, 'the purchase has exactly one published allocation, in Shopping');
  const shopping = view.budgets.find(row => row.id === 'shopping');
  const baseShopping = baseline.budgets.find(row => row.id === 'shopping');
  assert.ok(shopping && Number.isSafeInteger(shopping.spent));
  assert.ok(!baseShopping || Number.isSafeInteger(baseShopping.spent));
  const rows = shopping.rows.filter(row => row.id === debit.id);
  assert.deepEqual(rows.map(row => row.cents), [debit.cents], 'one charge in the Shopping detail');
  assert.equal(shopping.spent - (baseShopping?.spent ?? 0), debit.cents, 'Shopping total');
  const other = view.budgets.find(row => row.id === 'other-spending');
  const baseOther = baseline.budgets.find(row => row.id === 'other-spending');
  assert.equal((other?.spent ?? 0) - (baseOther?.spent ?? 0), 0, 'Other does not carry it');
  assert.ok(!(other?.rows || []).some(row => row.id === debit.id), 'it is not in the Other detail');
  for (const field of ['spending', 'bad', 'surplus']) assert.ok(Number.isSafeInteger(baseline.amounts[field]));
  assert.equal(view.amounts.spending, baseline.amounts.spending + debit.cents, 'total spending');
  // Owner amendment 3.7: the Budget is one pot, the larger of total budgeted and total spent. The purchase takes room the pot already
  // holds, so it lowers the money left only by what the total goes over the pot.
  const pot = baseline.amounts.householdHold;
  assert.ok(Number.isSafeInteger(pot) && pot >= baseline.amounts.spending, 'the baseline pot is its budget');
  const over = Math.max(0, view.amounts.spending - pot);
  assert.equal(view.amounts.householdHold, pot + over, 'Budget pot');
  assert.equal(view.amounts.bad, baseline.amounts.bad - over, 'Balance After Deductions');
  assert.equal(view.amounts.surplus, baseline.amounts.surplus - over, 'Surplus');
  return { seed, panel: event.habit, debit: debit.id, allocations: owners,
    spending: view.amounts.spending, bad: view.amounts.bad, surplus: view.amounts.surplus };
}

module.exports = { allocations, sharedShoppingControl };
