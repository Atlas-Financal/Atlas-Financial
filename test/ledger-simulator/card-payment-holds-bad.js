'use strict';

// #1723, read with OD-088. The payment's card-side receipt arrives as a credit whose purpose is unconfirmed
// (it could be a refund), which withholds Spent. The deduction stays bounded by the card's known rows, estimated.
// It must not fall back to the minimum as if none of the purchases were counted, on top of the minimum OD-088
// already reserves. Atlas still matches nothing (rule 17).
//
// Hand arithmetic, not read back from Forecast:
//   pay 1,000; card minimum 25; card purchases 300, all of them in the Household budget hold.
//   Before a payment the unpaid minimum still counts: 1,000 − 300 − 25 = 675.
//   A posted 20 cancels 20 of that minimum: 1,000 − 300 − 5 = 695.
//   A posted payment of the minimum or more cancels it once: 1,000 − 300 = 700.
//   The unconfirmed receipt does not take another 25 off those figures.
//   A further 50 purchase is spending: 675 − 50 = 625.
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
const RESERVED = PAY - PURCHASES - MINIMUM;
const released = amount => PAY - PURCHASES - Math.max(0, MINIMUM - Math.min(amount, MINIMUM));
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
  assert.deepEqual([none.bad, none.surplus], [RESERVED, RESERVED],
    'the unpaid minimum still counts beside purchases already in the budget: 1,000 − 300 − 25 = 675');

  // PURCHASES returns the card to exactly its stored balance (ChatGPT Stand-in, #1845 blocker 1; proven since #1849).
  for (const amount of [MINIMUM - 5, MINIMUM, 100, PURCHASES]) {
    const expected = released(amount);
    // The card-side receipt as the ledger reads it when its purpose is not confirmed.
    const paid = read([...purchases(), ...payment(amount)]);
    assert.deepEqual([paid.spent.amount, paid.spent.reasons.includes('card-credit-purpose-unconfirmed')], [null, true],
      `the ${amount} receipt stays an unconfirmed credit, and Spent stays withheld (nothing is matched)`);
    assert.deepEqual([paid.bad, paid.surplus], [expected, expected],
      `a posted ${amount} cancels only the minimum it covers, and the unconfirmed receipt takes nothing more`);
    assert.deepEqual([paid.deduction.trust, paid.trust], ['estimated', 'estimated'], 'and both say they rest on an estimate');
    assert.equal(paid.close - none.close, expected - RESERVED, `the close moves with the released minimum (${amount})`);

    // The same payment with its card-side receipt confirmed as a payment by the ledger.
    const confirmed = read([...purchases(), ...payment(amount, { kind: 'card-payment' })]);
    assert.deepEqual([confirmed.bad, confirmed.surplus], [expected, expected],
      `a confirmed ${amount} payment releases the same minimum`);
  }

  const more = read(purchases(50));
  assert.deepEqual([more.bad, more.surplus], [RESERVED - 50, RESERVED - 50], 'a further purchase is still spending');
  return { bad: none.bad, close: none.close };
}

module.exports = { proveCardPaymentHoldsBad };
