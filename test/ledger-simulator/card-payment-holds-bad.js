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
//
// RE-POINTED (RP-CREDIT, 2026-12-19), rule 3.8 "one card, one hold": a held card purchase offsets that card's minimum once;
// the OD-088 spill ("the unpaid minimum still counts beside purchases already in the budget") is gone. Hand arithmetic, not
// read back from Forecast (Surplus = pay − hold − max(0, minimum − card purchases the hold still holds)):
//   no payment: 1,000 − 300 − max(0, 25 − 300) = 700 (was 675).
//   a posted payment confirmed by the ledger: still 700 in every amount (the purchase already offset the minimum once).
//   the same payment whose card-side receipt is an unconfirmed credit c (#1723): it may be a refund of held purchases, so
//   only max(0, 300 − c) is sure to be held (3.1-1: a figure only from its own evidence; 3.3: Surplus may be low, never
//   high, so the cautious reading stands): 1,000 − 300 − max(0, 25 − max(0, 300 − c)) = 700 for c = 20, 25, 100 and
//   1,000 − 300 − 25 = 675 for c = 300. The close moves with that figure: 0, 0, 0, −25.
//   A further 50 purchase is spending: 1,000 − 350 − max(0, 25 − 350) = 650 (was 625).
//
// RE-POINTED (owner ruling, 2026-12-22): a card credit the ledger files as a card payment holds the card's minimum no second time. It still
// proves no payment: Spent stays withheld, nothing is matched, the page says estimated. The receipt here is filed "Credit Card Payment":
//   it refunds none of the 300, so 1,000 − 300 − max(0, 25 − 300) = 700 for every amount (300 was 675); the close does not move.
//   A credit c with no category, or filed as a transfer, may still be a refund: 1,000 − 300 − max(0, 25 − max(0, 300 − c)),
//   700 for 20, 25 and 100 and 675 for 300, as before.
const { withSimulatorCardEvidence } = require('../lib/invented-card-evidence');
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
// 3.8 (RP-CREDIT): the held purchases offset the minimum once; an unconfirmed credit c may net them (cautious, 3.3).
const RESERVED = PAY - PURCHASES - Math.max(0, MINIMUM - PURCHASES);
const released = amount => PAY - PURCHASES - Math.max(0, MINIMUM - Math.max(0, PURCHASES - amount));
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
  withSimulatorCardEvidence(data, Forecast);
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
    'the purchases already in the budget offset the minimum once: 1,000 − 300 − max(0, 25 − 300) = 700 (3.8)');

  // PURCHASES returns the card to exactly its stored balance (ChatGPT Stand-in, #1845 blocker 1; proven since #1849).
  for (const amount of [MINIMUM - 5, MINIMUM, 100, PURCHASES]) {
    // The card-side receipt, filed "Credit Card Payment" by the ledger, its purpose not confirmed: no refund, so the offset stands.
    const paid = read([...purchases(), ...payment(amount)]);
    assert.deepEqual([paid.spent.amount, paid.spent.reasons.includes('card-credit-purpose-unconfirmed')], [null, true],
      `the ${amount} receipt stays an unconfirmed credit, and Spent stays withheld (nothing is matched)`);
    assert.deepEqual([paid.bad, paid.surplus], [RESERVED, RESERVED],
      `a posted ${amount} with a receipt filed as a card payment: the minimum is held no second time (3.8)`);
    assert.deepEqual([paid.deduction.trust, paid.trust], ['estimated', 'estimated'], 'and both say they rest on an estimate');
    assert.equal(paid.close, none.close, `and the close does not move (${amount})`);

    // The same credit filed as anything else may be a refund: only the purchases it cannot have refunded offset the minimum (3.8, 3.3).
    for (const category of [null, 'Transfer']) {
      const unsorted = read([...purchases(), payment(amount, { category_name: category })[1]]);
      assert.deepEqual([unsorted.bad, unsorted.surplus, unsorted.spent.amount], [released(amount), released(amount), null],
        `a credit of ${amount} filed as ${category || 'nothing'} still holds the minimum it may have uncovered`);
    }

    // The same payment with its card-side receipt confirmed as a payment by the ledger.
    const confirmed = read([...purchases(), ...payment(amount, { kind: 'card-payment' })]);
    // 3.8 (RP-CREDIT; was released(amount)): confirmed as a payment, the receipt refunds nothing, so the offset stands: 700.
    assert.deepEqual([confirmed.bad, confirmed.surplus], [RESERVED, RESERVED],
      `a confirmed ${amount} payment leaves the once-offset minimum where it was: 700`);
  }

  const more = read(purchases(50));
  // 3.8 (RP-CREDIT): 1,000 − 350 − max(0, 25 − 350) = 650 = RESERVED − 50.
  assert.deepEqual([more.bad, more.surplus], [RESERVED - 50, RESERVED - 50], 'a further purchase is still spending');
  return { bad: none.bad, close: none.close };
}

module.exports = { proveCardPaymentHoldsBad };
