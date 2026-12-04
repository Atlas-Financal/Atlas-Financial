'use strict';

// #1839: a posted TD rewards redemption is a known non-payment credit (Grok Bot ruling, rule 17, 2026-11-17). Card purchase
// coverage already kept it out of payments and refunds. The card publication called it purpose-unconfirmed, which withheld the
// card's Spent, so the repayment target fell to the minimum. On the invented card-coverage world (income 1,000.00, one 25.00
// card minimum, a 150.00 groceries hold, a 65.00 grocery purchase on the card), every expected figure is hand arithmetic:
//
//   Spent = the 65.00 purchase; the 20.00 redemption is neither spending nor a payment, so Paid = 0.
//   Target = max(minimum 25, new charges 65, over-limit 0) = 65; Still to pay back = 65 − 0 = 65.
//   Purchase reserve = 65 (the redemption pays none of it).
//   The 65.00 purchase is already in the 150.00 groceries hold. It spills onto the whole 25.00 minimum.
//   No posted payment cancels that spill (OD-088), and the redemption is not a payment, so the deduction
//   stays 25.00 and the card term is 0.
//   Balance After Deductions = 1,000 − 25 − 150 = 825, the same as with no redemption.
//   Ruling E cancelled that minimum (card term −25) and published 850.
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

const purchase = ['card', PURCHASE, null, 'purchase'];

function read(world, rows, cardBalance) {
  const x = world(rows, { edit(example) {
    if (cardBalance != null) example.payload.accounts.find(account => account.id === 3004).balance = cardBalance;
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
  return { view, packet: ov.currentPeriodActuals, line: view.stackSummary.credit.lines.find(row => row.id === 'travelvisa') };
}

function proveRewardsRedemptionCardTarget() {
  const world = inventedWorld();
  // 1,000 − 25 minimum − 150 groceries. The 65 purchase is inside the hold and does not cancel the unpaid minimum.
  const bad = INCOME - MINIMUM - GROCERIES;
  for (const [name, rows] of [['no redemption (control)', []], ['a posted 20.00 rewards redemption', [redemption()]]]) {
    const { view, line } = read(world, [purchase, ...rows]);
    assert.equal(line.spent.amount, PURCHASE, name + ': Spent is the purchase only');
    assert.equal(line.paid.amount, 0, name + ': nothing was paid onto the card');
    assert.equal(line.target.amount, Math.max(MINIMUM, PURCHASE), name + ': the target is max(minimum, new charges)');
    assert.equal(line.target.trust, 'calculated', name + ': the target is not an estimate');
    assert.equal(line.stillToPayBack.amount, PURCHASE, name + ': the whole purchase is still to pay back');
    assert.equal(view.cardPurchaseCoverage.reservedCash, PURCHASE, name + ': the purchase stays reserved');
    assert.equal(view.balanceAfterDeductions, bad, name + ': Balance After Deductions (hand arithmetic)');
  }
  const posted = read(world, [purchase, redemption()]).line;
  assert.deepEqual(posted.transactions.map(row => row.kind), ['charge', 'rewards-redemption'],
    'the redemption is listed as itself, not as an unconfirmed credit');
  for (const [name, row] of [
    ['a pending redemption', redemption({ is_pending: true, status: 'pending' })],
    ['a credit without the redemption description', redemption({ payee: 'Invented credit', original_name: 'Invented credit' })],
  ]) {
    const { line } = read(world, [purchase, row]);
    assert.equal(line.spent.amount, null, name + ': Spent stays withheld');
    assert.ok(line.spent.reasons.includes('card-credit-purpose-unconfirmed'), name + ': withheld as purpose-unconfirmed');
  }

  // The later Rule 17 ruling leaves a recognized standalone credit in its ledger category.
  const reward = redemption({ category_name: 'Groceries' });
  const unrelatedDebit = ['bills', REDEMPTION, null, 'cash',
    { original_name: 'Invented unrelated debit', payee: 'Invented unrelated debit', category_name: 'Transfer' }];
  const standalone = read(world, [purchase, reward, unrelatedDebit]);
  const observedReward = standalone.packet.transactions.find(row => row.tdRewardsRedemptionCredit === true);
  assert.equal(observedReward.categoryLabel, 'Groceries', 'the observer keeps the rewards credit’s own category');
  assert.equal(standalone.view.unlinkedRefunds, undefined, 'a known rewards credit is not an unlinked refund');
  assert.equal(standalone.line.spent.amount, PURCHASE, 'the reward does not reduce the grocery purchase');
  assert.equal(standalone.line.target.amount, PURCHASE, 'the reward does not reduce the repayment target');
  assert.equal(standalone.line.paidBack.amount, 0, 'the equal Bills debit does not pair with the reward');
  assert.equal(standalone.line.minimumCovered.value, false, 'the reward does not cover the minimum');
  assert.equal(standalone.view.householdBudget.find(row => row.id === 'other-spending').recon.some(row => row.amount === REDEMPTION && row.reclassifiedCashDebit === true), true,
    'the unrelated posted Bills debit enters Other without paying the card');

  const ordinary = ['card', -REDEMPTION, null, 'refund'];
  assert.equal(read(world, [purchase, ordinary]).view.unlinkedRefunds.total, REDEMPTION,
    'an ordinary standalone refund remains listed once');

  const parent = ['card', PURCHASE - REDEMPTION, null, 'purchase', { id: 881000, is_group_parent: true }];
  const child = [...purchase, { id: 881001, parent_id: 881000 }];
  const groupedReward = redemption({ id: 881002, parent_id: 881000, category_name: 'Groceries' });
  const grocerySpent = result => result.view.householdBudget.find(row => row.id === 'groceries').spent;
  assert.equal(grocerySpent(read(world, [parent])), PURCHASE - REDEMPTION, 'the parent alone records the group net');
  const withMembers = read(world, [parent, child, groupedReward], 400 + PURCHASE - REDEMPTION);
  assert.ok(withMembers.packet.transactions.some(row => row.tdRewardsRedemptionCredit === true && row.parentId != null),
    'the observer recognized the grouped rewards credit and kept its ledger parent link');
  assert.equal(grocerySpent(withMembers), PURCHASE - REDEMPTION, 'the ledger-linked group nets once with its members');
  assert.equal(withMembers.view.unlinkedRefunds, undefined, 'a linked group member is not listed as a standalone refund');
}

module.exports = { proveRewardsRedemptionCardTarget };

if (require.main === module) {
  proveRewardsRedemptionCardTarget();
  console.log('PASS #1839 rewards redemption keeps card spending and the repayment target');
}
