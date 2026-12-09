'use strict';

const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');
const { date, world } = require('./household');
const { observation } = require('./replay');

// Dale (2026-12-09, #821 7559713139): "we should count it as other income and we should see the surplus reflect it also".
// A rent receipt is Other income for its pay period, Surplus includes it, and once it is moved to Savings it also counts in the
// combined Savings total, with no deduction, no netting and no second count. Atlas reads the ledger's marking only (rule 17):
// the receipt is Other income when Lunch Money files it under an income category (is_income). A receipt with no such marking
// counts nowhere in Other income or Surplus (fail closed), and the move to Savings still raises the Savings total.
// Invented household only. Hand-computed in cents: the receipt is 12500 cents; every expected change below is that figure.
const SEED = 73, DAY = 9, WHEN = 6, RECEIPT = 12500;

// Simulator signs follow the journal: a positive leg leaves the account, a negative one enters it.
function receipt(label) {
  return { start: WHEN, entries: [{ key: 'bills', day: WHEN, cents: -RECEIPT }],
    rows: [{ id: 920001, when: WHEN, sync: WHEN, key: 'bills', cents: -RECEIPT, pending: false, label, payee: 'INVENTED RENT DEPOSIT' }] };
}
function toSavings() {
  const legs = [['bills', RECEIPT, 'TO'], ['pool', -RECEIPT, 'FR']];
  return { start: WHEN, entries: legs.map(([key, cents]) => ({ key, day: WHEN, cents })),
    rows: legs.map(([key, cents, direction], index) => ({ id: 930001 + index, when: WHEN, sync: WHEN, key, cents,
      pending: false, label: 'Transfer', payee: 'AB200 TFR-' + direction + ' ACCT' })) };
}

async function published(events) {
  const input = world(SEED, DAY, events);
  const reading = await observation(SEED, DAY, events, null, input);
  assert.ok(reading.qualified, 'the invented reading is qualified');
  const page = await loadStackPage({ data: reading.data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.start === date(0));
  const summary = view.stackSummary;
  return { other: summary.income.other.amount, total: summary.income.total.amount, surplus: summary.surplus.amount,
    savings: summary.savings.totals.balance, spent: view.budgetProgress.household.actual.amount, bills: summary.bills.other };
}
const cents = value => Math.round(value * 100);

async function proveRentReceiptOtherIncome() {
  const control = await published([]);
  const marked = await published([receipt('Income')]);
  const movedMarked = await published([receipt('Income'), toSavings()]);
  const moveOnly = await published([toSavings()]);
  const unmarked = await published([receipt('Uncategorized')]);
  const movedUnmarked = await published([receipt('Uncategorized'), toSavings()]);

  // (1) The marked receipt is Other income for its pay period, before and after it moves.
  assert.equal(cents(marked.other) - cents(control.other), RECEIPT, 'Other income includes the receipt');
  assert.equal(cents(movedMarked.other) - cents(control.other), RECEIPT, 'and still includes it once it has moved to Savings');
  // The income total rises by the one receipt: not a second income for the transfer.
  assert.equal(cents(marked.total) - cents(control.total), RECEIPT);
  assert.equal(cents(movedMarked.total) - cents(control.total), RECEIPT, 'the transfer is not a second income');

  // (2) Surplus after deductions rises by it once, and nothing subtracts it again after the move.
  assert.equal(cents(marked.surplus) - cents(control.surplus), RECEIPT, 'Surplus reflects the receipt');
  assert.equal(cents(movedMarked.surplus) - cents(control.surplus), RECEIPT, 'moving it to Savings does not net it out of Surplus');
  assert.equal(cents(moveOnly.surplus), cents(control.surplus), 'a transfer on its own moves no Surplus');

  // (3) The Savings total rises by the moved amount and by nothing without the move; the transfer is not spending.
  assert.equal(cents(movedMarked.savings) - cents(control.savings), RECEIPT, 'Savings total rises by the moved amount');
  assert.equal(cents(marked.savings), cents(control.savings), 'a receipt left in chequing does not change the Savings total');
  assert.equal(cents(moveOnly.savings) - cents(control.savings), RECEIPT);
  for (const [name, view] of [['marked', marked], ['moved', movedMarked], ['move only', moveOnly]]) {
    assert.equal(cents(view.spent), cents(control.spent), name + ': Budget Spent is unchanged, so the transfer is not spending');
    assert.equal(cents(view.bills), cents(control.bills), name + ': the bill load is unchanged');
  }

  // (4) Atlas reads the ledger's marking only: a receipt with no income marking counts nowhere in Other income or Surplus,
  // and the move still raises the Savings total.
  for (const [name, view] of [['unmarked', unmarked], ['unmarked and moved', movedUnmarked]]) {
    assert.equal(cents(view.other), cents(control.other), name + ': no Other income without the ledger marking');
    assert.equal(cents(view.total), cents(control.total), name + ': income total unchanged');
    assert.equal(cents(view.surplus), cents(control.surplus), name + ': Surplus unchanged');
  }
  assert.equal(cents(movedUnmarked.savings) - cents(control.savings), RECEIPT);
}

module.exports = { proveRentReceiptOtherIncome };
