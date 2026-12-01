'use strict';

// #1723 (desk ruling (E) stands; LEAD 15's corrected ruling on #1723): a card
// payment posting with nothing else changed moves neither Balance After
// Deductions nor the Stack surplus. Before this, the payment's card-side receipt
// arrived as a credit whose purpose is unconfirmed (it could be a refund), which
// withholds the card's Spent; the Credit deduction then fell back to the minimum
// as if none of the card's purchases were counted above, and both figures fell
// by the minimum. Atlas still matches nothing (rule 17): the credit stays
// unconfirmed and Spent stays withheld; only the deduction is bounded by the
// card's known rows, and it is estimated.
//
// A hand-written ledger, the expected figures worked out from it by hand under
// desk ruling (E) and never read back from Forecast:
//   pay           1,000 (one payday in the period)
//   card minimum     25 (due on the as-of day, a period bill)
//   card purchases  300 (groceries; the Household budget holds the 300 spent,
//                        above its 150 allowance)
//   (E): the card's repayment target is max(minimum, charges) = 300, all of it
//   already counted in the Household budget, so the period needs 300 for the
//   card, not 325: Balance After Deductions = 1,000 - 300 = 700, and the Stack
//   surplus is the same figure. A payment from Bills to the card of 20, 25 or
//   100 changes neither. A further 50 purchase is spending and lowers both by 50.
// Invented household only.
const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');

function loadInventedWorld() {
  const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
  const aggregate = require.resolve('../fixtures/card-coverage-aggregate-world');
  const modules = [registry, require.resolve('../fixtures/card-backfill-data'), aggregate];
  const previous = modules.map(id => [id, require.cache[id]]);
  // The shared fixture captures its default when loaded. Supply an invented
  // registry without letting the simulator read it or change later fixtures.
  require.cache[registry] = { id: registry, loaded: true, exports: { rules: [], billPaymentPayees: [] } };
  try {
    return require(aggregate).world;
  } finally {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  }
}

const world = loadInventedWorld();
const PAY = 1000, MINIMUM = 25, PURCHASES = 300;
const BAD = PAY - Math.max(MINIMUM, PURCHASES);
const BILLS = 2000;

// Hand-written rows: [account, amount, date, kind, extra]. A card payment is the
// Bills debit and the card's credit, on the as-of day.
const purchases = extra => [['card', PURCHASES, null, 'purchase'], ...(extra ? [['card', extra, null, 'purchase']] : [])];
const payment = (amount, cardSide) => [['bills', amount, null, 'cash'], ['card', -amount, null, 'credit', cardSide]];

function read(rows) {
  const identity = { rules: [], billPaymentPayees: [] };
  const paidFromBills = rows.filter(r => r[0] === 'bills').reduce((s, r) => s + r[1], 0);
  const input = world(rows, { identity, edit(candidate) {
    candidate.payload.accounts[0].balance = BILLS - paidFromBills;
    for (const account of candidate.payload.accounts) account.last_fetch = candidate.asOf + 'T17:00:00Z';
  } });
  assert.equal(input.identity, identity);
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  const advice = Forecast.recommend(data.plan, input.asOf, Forecast.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(v => v.role === 'active');
  const terms = view.predictedEndingBalanceTerms;
  const line = view.stackSummary.credit.lines.find(l => l.id === 'travelvisa');
  return { bad: view.balanceAfterDeductions, surplus: view.stackSummary.surplus.amount, close: view.plannedPeriodClose,
    income: terms.periodIncome, bills: terms.assignedBills, hold: terms.householdBudgetHold,
    spent: line.spent, deduction: line.deduction, trust: view.balanceAfterDeductionsTrust };
}

function proveCardPaymentHoldsBad() {
  const none = read(purchases());
  assert.deepEqual([none.income, none.bills, none.hold], [PAY, MINIMUM, PURCHASES],
    'the hand-written ledger reaches Forecast as written');
  assert.deepEqual([none.bad, none.surplus], [BAD, BAD], 'desk ruling (E): the card needs max(minimum, charges), counted once');

  // PURCHASES returns the card to exactly its stored balance (ChatGPT Stand-in, #1845 blocker 1; proven since #1849).
  for (const amount of [MINIMUM - 5, MINIMUM, 100, PURCHASES]) {
    // The card-side receipt as the ledger reads it when its purpose is not confirmed.
    const paid = read([...purchases(), ...payment(amount)]);
    assert.deepEqual([paid.spent.amount, paid.spent.reasons.includes('card-credit-purpose-unconfirmed')], [null, true],
      `the ${amount} receipt stays an unconfirmed credit, and Spent stays withheld (nothing is matched)`);
    assert.deepEqual([paid.bad, paid.surplus], [BAD, BAD],
      `a ${amount} card payment posting with nothing else changed moves neither figure`);
    assert.deepEqual([paid.deduction.trust, paid.trust], ['estimated', 'estimated'], 'and both say they rest on an estimate');
    assert.equal(paid.close, none.close, `the Bills close stays where it was (${amount})`);

    // The same payment with its card-side receipt confirmed as a payment by the ledger: the figures already held.
    const confirmed = read([...purchases(), ...payment(amount, { kind: 'card-payment' })]);
    assert.deepEqual([confirmed.bad, confirmed.surplus], [BAD, BAD], `a confirmed ${amount} payment also moves neither`);
  }

  const more = read(purchases(50));
  assert.deepEqual([more.bad, more.surplus], [BAD - 50, BAD - 50], 'a further purchase is still spending');
  return { bad: none.bad, close: none.close };
}

module.exports = { proveCardPaymentHoldsBad };
