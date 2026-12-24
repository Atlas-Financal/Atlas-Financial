'use strict';

// #2035 / OD-088. A small confirmed card minimum is owed in full until a posted payment pays it. Its size never rounds it away.
// A pending payment leaves it standing. A posted part leaves the exact remainder, to the cent. A posted full payment clears it once.
//
// Invented card-coverage world, the one card-minimum-until-paid.js uses. Hand arithmetic from these inputs, not read back
// from Forecast: income 1,000.00, groceries hold 150.00 (the 100.00 purchase sits inside it), opening 500.00.
// Surplus = income − what the minimum still owes − hold. Close = opening + Surplus.
//   Minimum 25.00
//     (a) no payment                   owes 25.00   Surplus 1,000 − 25.00 − 150 = 825.00   close 1,325.00
//     (b) pending payment of 25.00     owes 25.00   Surplus 825.00
//     (c) posted payment of 24.63      owes  0.37   Surplus 1,000 − 0.37 − 150 = 849.63   close 1,349.63
//     (d) posted payment of 25.00      owes  0.00   Surplus 1,000 − 150 = 850.00          close 1,350.00
//   Minimum 0.37 (the whole minimum is under one dollar)
//     (e) no payment                   owes  0.37   Surplus 849.63
//     (f) posted payment of 0.37       owes  0.00   Surplus 850.00
// Before OD-088 the Credit adjustment cancelled the whole minimum before any payment, so (a), (b), (c) and (e) all
// published Surplus 850.00 and a card with 0.37 still owed read as paid.
//
// RE-POINTED (RP-CREDIT, 2026-12-19), rule 3.8 "one card, one hold": a held card purchase offsets that card's minimum once;
// the OD-088 spill above is gone. With the 100.00 purchase inside the 150.00 hold, every minimum here (25.00, 0.37) is
// offset in full, so Surplus no longer moves with the payment; what the minimum still owes stays exact on Bills and the
// dropdown (3.1-3: reserved until a confirmed repayment covers it), to the cent, never rounded away and never read as paid.
// Hand arithmetic (not read back from Forecast): Surplus = 1,000 − max(0, owed − 100 held) − 150.
//   (a)/(b) owes 25.00 -> 1,000 − max(0, 25 − 100) − 150 = 850.00, close 1,350.00   (was 825.00 / 1,325.00)
//   (c)/(e) owes  0.37 -> 1,000 − max(0, 0.37 − 100) − 150 = 850.00, close 1,350.00 (was 849.63 / 1,349.63)
//   (d)/(f) owes  0.00 -> 850.00 (unchanged). Bills remaining stays 25.00 / 25.00 / 0.37 / 0 / 0.37 / 0 to the cent.
//   Purchase-free worlds (g)-(k) and the closing loop are unchanged: nothing is held, so the minimum is the whole target, 825.00.
const { withSimulatorCardEvidence } = require('../lib/invented-card-evidence');
const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');

const OPENING = 500;
const PURCHASE = 100;

function loadWorld() {
  const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
  const aggregate = require.resolve('../fixtures/card-coverage-aggregate-world');
  const modules = [registry, require.resolve('../fixtures/card-backfill-data'), aggregate];
  const previous = modules.map(id => [id, require.cache[id]]);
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

const purchase = ['card', PURCHASE, null, 'purchase'];
const pendingPayment = amount => ['bills', amount, null, 'cash', {
  notes: 'card payment: Travel Visa', is_pending: true, status: 'pending',
}];
function postedPayment(amount) {
  return [
    ['bills', amount, null, 'cash', {
      payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer',
      notes: 'card payment: Travel Visa',
    }],
    ['card', -amount, null, 'credit', {
      payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer',
    }],
  ];
}

function read(world, minimum, rows) {
  const input = world(rows, { identity: { rules: [], billPaymentPayees: [] }, edit(candidate) {
    candidate.data.plan.obligations[0].amount = minimum;
    for (const account of candidate.payload.accounts) {
      account.last_fetch = candidate.asOf + 'T17:00:00Z';
      account.plaid_last_successful_update = candidate.asOf + 'T17:00:00Z';
    }
  } });
  const { data } = Live.fromObservation(input);
  withSimulatorCardEvidence(data, Forecast);
  const advice = Forecast.recommend(data.plan, input.asOf, Forecast.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(row => row.role === 'active');
  const line = view.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
  const bill = view.bills.find(row => row.id === 'travel');
  return { view, line, bill };
}

// A figure the page did not publish (null, undefined, NaN) is not a settled zero. Convert only a finite number.
const cents = value => {
  assert.ok(typeof value === 'number' && Number.isFinite(value), 'expected a published number, got ' + String(value));
  return Math.round(value * 100);
};

// Two invented worlds. With the 100.00 purchase (inside the 150.00 hold) the minimum overlaps spending the Budget already
// counts, so a posted payment releases what it pays and Surplus moves. Without it the card's target is the minimum itself,
// so the card's Still to pay back (the dropdown's Left) is exactly what the minimum still owes.
function proveSmallCardMinimumUntilPaid() {
  for (const unavailable of [null, undefined, NaN]) {
    assert.throws(() => cents(unavailable), /published number/, 'an unavailable figure is rejected, never read as a settled zero');
  }
  const world = loadWorld();
  const withBuy = (minimum, rows) => read(world, minimum, [purchase, ...rows]);
  const plain = (minimum, rows) => read(world, minimum, rows);

  // 3.8 (RP-CREDIT): the held purchase offsets what the minimum still owes, once; Bills keeps the exact owed figure.
  const surplusOf = (label, got, owed, held = PURCHASE) => {
    const surplus = 1000 - Math.max(0, owed - held) - 150;
    assert.equal(cents(got.view.balanceAfterDeductions), cents(surplus), label + ': Surplus is 1,000 - max(0, ' + owed + ' - ' + held + ' held) - 150 (3.8)');
    assert.equal(cents(got.view.stackSummary.surplus.amount), cents(surplus), label + ': the Stack Surplus agrees');
    assert.equal(cents(got.view.plannedPeriodClose), cents(OPENING + surplus), label + ': close is 500 + Surplus');
    assert.equal(cents(got.bill.remaining), cents(owed), label + ': Bills shows what is still owed');
    assert.equal(got.line.minimumCovered.value, owed === 0, label + ': covered only when nothing is owed');
  };

  const base = withBuy(25, []);
  assert.equal(base.view.predictedEndingBalanceTerms.periodIncome, 1000);
  assert.equal(base.view.predictedEndingBalanceTerms.householdBudgetHold, 150);
  assert.equal(base.view.plannedPeriodCloseTerms.opening, OPENING);
  assert.equal(base.line.minimum.amount, 25);

  // Surplus, with the purchase already in the Budget.
  surplusOf('(a) no payment', base, 25);
  const pending = withBuy(25, [pendingPayment(25)]);
  surplusOf('(b) pending payment of 25.00', pending, 25);
  assert.equal(pending.bill.status, 'still due');
  const partial = withBuy(25, postedPayment(24.63));
  surplusOf('(c) posted 24.63 of 25.00', partial, 0.37);
  // 3.8 (RP-CREDIT; was 84963): Surplus 1,000 − max(0, 0.37 − 100) − 150 = 850.00; the 0.37 stays owed on Bills, to the cent.
  assert.equal(cents(partial.view.balanceAfterDeductions), 85000, 'the held purchase offsets the 0.37 still owed (3.8)');
  assert.equal(cents(partial.bill.remaining), 37, 'the 0.37 left is not rounded away on Bills');
  const full = withBuy(25, postedPayment(25));
  surplusOf('(d) posted 25.00', full, 0);
  assert.equal(full.bill.status, 'PAID');
  assert.equal(full.line.deduction.amount, 0, 'the cleared minimum is not deducted again');
  const tiny = withBuy(0.37, []);
  surplusOf('(e) sub-dollar minimum, no payment', tiny, 0.37);
  // 3.8 (RP-CREDIT; was 84963): 1,000 − max(0, 0.37 − 100) − 150 = 850.00; Bills keeps the 0.37 owed.
  assert.equal(cents(tiny.view.balanceAfterDeductions), 85000);
  assert.equal(cents(tiny.bill.remaining), 37, 'the sub-dollar minimum stays owed on Bills, to the cent');
  const tinyPaid = withBuy(0.37, postedPayment(0.37));
  surplusOf('(f) sub-dollar minimum, posted', tinyPaid, 0);

  // The card's own Left (Still to pay back) when the minimum is the whole target: the exact remainder, never zero while owed.
  const left = (label, got, owed) => {
    assert.equal(got.line.target.amount, got.line.minimum.amount, label + ': the minimum is the whole target');
    assert.equal(cents(got.line.stillToPayBack.amount), cents(owed), label + ': Left is what the minimum still owes');
    assert.equal(cents(got.bill.remaining), cents(owed), label + ': Bills agrees');
    assert.equal(got.line.minimumCovered.value, owed === 0, label + ': covered only when nothing is owed');
  };
  left('(g) no payment', plain(25, []), 25);
  left('(h) posted 24.63 of 25.00', plain(25, postedPayment(24.63)), 0.37);
  left('(i) posted 25.00', plain(25, postedPayment(25)), 0);
  left('(j) sub-dollar, no payment', plain(0.37, []), 0.37);
  left('(k) sub-dollar, posted', plain(0.37, postedPayment(0.37)), 0);
  // Surplus counts the payment once whether it is unpaid, part paid or paid, because the minimum is the card's whole target.
  for (const got of [plain(25, []), plain(25, postedPayment(24.63)), plain(25, postedPayment(25))]) {
    assert.equal(cents(got.view.balanceAfterDeductions), cents(1000 - 25 - 150), 'purchase-free Surplus is 1,000 - 25 - 150 = 825 in every payment state');
  }
}

module.exports = { proveSmallCardMinimumUntilPaid };

if (require.main === module) {
  proveSmallCardMinimumUntilPaid();
  console.log('PASS a small card minimum stays owed to the cent until the payment posts');
}
