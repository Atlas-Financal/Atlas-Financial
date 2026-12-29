'use strict';
// #2126 (D1 follow-up) under the lead's decision (LEAD 15, 2026-12-03 00:35 UTC, Grok Bot Rule 17 answer): an interest
// charge on a pay-down-only card counts on THAT CARD only, shown plainly there, and not in Budget spending or the Budget
// hold as a second line. The card's payment already carries it, so it counts once. Invented provider observation through
// the real Stack page. Rows are written from the rule, not from the code: the interest marker is the bank's own
// description (whole words "interest" or "finance charge") or an interest category; amount alone marks nothing.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const identity = { rules: [], billPaymentPayees: [] };
const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldPath = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfill = require.resolve('../fixtures/card-backfill-data');
const DAY = '2026-10-05', ROW_DATE = '2026-10-02';
function loadWorld() {
  const modules = [registry, backfill, worldPath];
  const prior = modules.map(id => require.cache[id]);
  require.cache[registry] = { id: registry, loaded: true, exports: identity };
  try { return require(worldPath).world; }
  finally {
    modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; });
  }
}
async function read(rows) {
  const input = loadWorld()(rows, { card: 'mbna', payDownOnly: ['mbna', 'triangle'], asOf: DAY, minimumDate: '2026-09-25', identity,
    edit(candidate) {
      for (const account of candidate.payload.accounts) {
        account.last_fetch = account.plaid_last_successful_update = account.updated_at = account.balance_last_update = DAY + 'T17:00:00Z';
      }
    } });
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const groceries = (view.householdBudget || []).find(row => /grocer/i.test(row.label || row.name || ''));
  const line = view.stackSummary.credit.lines.find(row => row.id === 'mbna');
  return { groceriesSpent: groceries.spent, hold: view.budgetHold, close: view.plannedPeriodClose, surplus: view.stackSummary.surplus.amount,
    card: [line.spent.amount, line.target.amount, line.deduction.amount, line.balance.amount] };
}
const charge = (amount, extra) => ['card', amount, ROW_DATE, 'purchase', { category_name: 'Uncategorized', ...extra }];
async function provePayDownInterestCardOnly() {
  const none = await read([]);
  assert.deepEqual([none.groceriesSpent, none.hold, none.card[0]], [0, 150, 0], 'control: nothing on the card, nothing in the Budget');

  // The fixture's minimum of 25, due Sep 25 and never paid, rolled into this period (OD-055, #2719). One card, one hold (3.8): the larger of
  // the interest and that 25. So 30 of interest takes 30 - 25 = 5 more, and 200 takes 175 more.
  const HELD = 25;
  assert.equal(none.card[2], HELD, 'control: the 25 nobody paid is held');
  // 1. Interest by the bank's own description, filed by the household under a Budget category: still card only.
  for (const [label, extra, amount] of [
    ['description "Interest charged", filed under Groceries', { category_name: 'Groceries', original_name: 'Interest charged' }, 30],
    ['description "FINANCE CHARGE", uncategorised', { original_name: 'FINANCE CHARGE' }, 30],
    ['an interest category with a neutral description', { category_name: 'Interest Charge', original_name: 'Invented bank' }, 30],
    ['a large interest charge (amount is not the test)', { category_name: 'Groceries', original_name: 'Interest charged' }, 200],
  ]) {
    const got = await read([charge(amount, extra)]);
    assert.equal(got.groceriesSpent, 0, label + ': not counted in the Groceries row');
    assert.equal(got.hold, none.hold, label + ': the Budget hold does not move');
    assert.deepEqual([got.card[0], got.card[1], got.card[2]], [amount, amount, amount], label + ': counted once on the card (spent, target, deduction)');
    assert.equal(got.card[3], none.card[3] + amount, label + ': the card balance carries it');
    assert.equal(none.close - got.close, amount - HELD, label + ': the planned close drops once, by the card repayment, not twice');
    assert.equal(none.surplus - got.surplus, amount - HELD, label + ': Surplus drops once');
  }

  // 2. Controls: the exclusion is the interest marker, not a blanket. A neutral-description purchase on the same card
  // still counts in its Budget row; amount alone marks nothing; "Disinterested" is not the word.
  const purchase = await read([charge(30, { category_name: 'Groceries', original_name: 'Invented merchant' })]);
  assert.equal(purchase.groceriesSpent, 30, 'a purchase on the card still counts in its Budget row');
  const lookalike = await read([charge(30, { category_name: 'Groceries', original_name: 'Disinterested Invented Co' })]);
  assert.equal(lookalike.groceriesSpent, 30, 'a description that merely contains the letters is not interest');
}
module.exports = { provePayDownInterestCardOnly };
