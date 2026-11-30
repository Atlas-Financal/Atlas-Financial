'use strict';

// #1839: a posted TD rewards redemption is a known non-payment credit (Grok Bot ruling, rule 17, 2026-11-17). Card purchase
// coverage already kept it out of payments and refunds. The card publication called it purpose-unconfirmed, which withheld the
// card's Spent, so the repayment target fell to the minimum. On the invented card-coverage world (income 1,000.00, one 25.00
// card minimum, a 150.00 groceries hold, a 65.00 grocery purchase on the card), every expected figure is hand arithmetic:
//
//   Spent = the 65.00 purchase; the 20.00 redemption is neither spending nor a payment, so Paid = 0.
//   Target = max(minimum 25, new charges 65, over-limit 0) = 65; Still to pay back = 65 − 0 = 65.
//   Purchase reserve = 65 (the redemption pays none of it).
//   Deduction = max(0, 65 − 65 counted in the hold) = 0; card term 0 − 25 = −25.
//   Balance After Deductions = 1,000 − 25 − 150 − (−25) = 850, the same as with no redemption.
//   On main: Spent withheld, target 25 (estimated), Balance After Deductions 825.
//
// A pending redemption, or a credit without the bank's redemption description, still withholds Spent.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');

const INCOME = 1000;
const MINIMUM = 25;
const GROCERIES = 150;
const PURCHASE = 65;
const REDEMPTION = 20;
const IDENTITY_FILE = path.resolve(__dirname, '../../docs/connectivity/transaction-identity.json');
const IDENTITY = { rules: [], billPaymentPayees: [] };

function inventedWorld() {
  // The fixture imports the identity file. Supply an invented identity before loading it, including under the
  // simulator's household-input guard (as road-ahead-paid-card-minimum.js does).
  const read = fs.readFileSync;
  fs.readFileSync = function (file, ...args) {
    if (typeof file === 'string' && path.resolve(file) === IDENTITY_FILE) return JSON.stringify(IDENTITY);
    return read.call(this, file, ...args);
  };
  try {
    return require('../fixtures/card-coverage-aggregate-world').world;
  } finally {
    fs.readFileSync = read;
  }
}

const redemption = (extra = {}) => ['card', -REDEMPTION, null, 'credit',
  { payee: 'REWARDS REDEMPTION', original_name: 'REWARDS REDEMPTION', ...extra }];

function read(world, extraRows) {
  const x = world([['card', PURCHASE, null, 'purchase'], ...extraRows], { edit(example) {
    example.identity = IDENTITY;
    for (const account of example.payload.accounts) {
      account.last_fetch = example.asOf + 'T17:00:00Z';
      account.plaid_last_successful_update = example.asOf + 'T17:00:00Z';
    }
  } });
  const { data } = Live.fromObservation(x);
  const ov = data.liveOverlay;
  const advice = Forecast.recommend(data.plan, x.asOf, { debts: data.debts, currentPeriodActuals: ov.currentPeriodActuals,
    cardPeriodBalanceEvidence: ov.cardPeriodBalanceEvidence, cardLiveOverlay: { applied: true, overlays: ov.overlays } });
  const view = advice.payPeriodViews.find(row => row.role === 'active');
  return { view, line: view.stackSummary.credit.lines.find(row => row.id === 'travelvisa') };
}

function proveRewardsRedemptionCardTarget() {
  const world = inventedWorld();
  const bad = INCOME - MINIMUM - GROCERIES - (Math.max(0, Math.max(MINIMUM, PURCHASE) - PURCHASE) - MINIMUM);
  for (const [name, rows] of [['no redemption (control)', []], ['a posted 20.00 rewards redemption', [redemption()]]]) {
    const { view, line } = read(world, rows);
    assert.equal(line.spent.amount, PURCHASE, name + ': Spent is the purchase only');
    assert.equal(line.paid.amount, 0, name + ': nothing was paid onto the card');
    assert.equal(line.target.amount, Math.max(MINIMUM, PURCHASE), name + ': the target is max(minimum, new charges)');
    assert.equal(line.target.trust, 'calculated', name + ': the target is not an estimate');
    assert.equal(line.stillToPayBack.amount, PURCHASE, name + ': the whole purchase is still to pay back');
    assert.equal(view.cardPurchaseCoverage.reservedCash, PURCHASE, name + ': the purchase stays reserved');
    assert.equal(view.balanceAfterDeductions, bad, name + ': Balance After Deductions (hand arithmetic)');
  }
  const posted = read(world, [redemption()]).line;
  assert.deepEqual(posted.transactions.map(row => row.kind), ['charge', 'rewards-redemption'],
    'the redemption is listed as itself, not as an unconfirmed credit');
  for (const [name, row] of [
    ['a pending redemption', redemption({ is_pending: true, status: 'pending' })],
    ['a credit without the redemption description', redemption({ payee: 'Invented credit', original_name: 'Invented credit' })],
  ]) {
    const { line } = read(world, [row]);
    assert.equal(line.spent.amount, null, name + ': Spent stays withheld');
    assert.ok(line.spent.reasons.includes('card-credit-purpose-unconfirmed'), name + ': withheld as purpose-unconfirmed');
  }
}

module.exports = { proveRewardsRedemptionCardTarget };

if (require.main === module) {
  proveRewardsRedemptionCardTarget();
  console.log('PASS #1839 rewards redemption keeps card spending and the repayment target');
}
