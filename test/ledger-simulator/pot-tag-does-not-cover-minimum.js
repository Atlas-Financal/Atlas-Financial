'use strict';

// #1893 (Dale, #821 7287669800): "A savings tag on a purchase, with no payment yet moved to the card, does not reduce the
// minimum." A purchase tagged to its savings item is paid from that item's pot (#1804), so no household-cash term deducts it.
// It must not also stand in for the card's minimum: the minimum stays reserved until a payment has actually reached the card.
//
// Invented ledger (test/fixtures/card-coverage-aggregate-world: one 25.00 card minimum, a 150.00 groceries hold, payroll
// 1,000.00), plus one 60.00 card purchase tagged to a trip item. Every expected figure below is hand arithmetic:
//
// Balance After Deductions is a period flow: the minimum is a period outflow whether or not it has been paid yet, and cash paid
// beyond the minimum is a further outflow (its own term). Money moved to the card changes what Bills still shows as due, and
// ends the reservation, not the period's flow:
//
//   no payment        1,000 - 25 (minimum) - 150 (groceries)                       = 825.00; Bills still shows 25.00 due
//   10.00 transfer    the minimum is the same period outflow; Bills shows 15.00 due = 825.00
//   25.00 transfer    the minimum is covered by money moved to the card; 0.00 due   = 825.00
//   40.00 transfer    minimum covered; an un-noted transfer beyond it adds no period   = 825.00 (existing behaviour:
//                     term (the manual beyond-minimum term needs a noted payment)       the same as for an untagged purchase)
//
// On main the tag alone released the minimum (Balance After Deductions 850.00 in every case above), because the Credit line
// counted the tagged charge as already deducted.
//
// Controls: the same 60.00 purchase untagged is an ordinary counted charge (the groceries hold takes it), and a card
// with no tag at all keeps its minimum; neither moves.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');

const INCOME = 1000;
const MINIMUM = 25;
const GROCERIES = 150;
const PURCHASE = 60;
const IDENTITY_FILE = path.resolve(__dirname, '../../docs/connectivity/transaction-identity.json');
const IDENTITY = { rules: [], billPaymentPayees: [] };
const TRIP = { id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 500, confidence: 'confirmed', sinkingFund: true };
const LINK = { tagId: 201, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20',
  effectiveFrom: '2026-09-18', effectiveThrough: '2026-12-04' };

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

const payment = amount => [
  ['bills', amount, null, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer' }],
  ['card', -amount, null, 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }],
];

function read(world, rows) {
  const x = world(rows, { reserveSavings: true, savingsOpening: 250, edit(example) {
    example.identity = IDENTITY;
    example.data.plan.commitments = [TRIP];
    example.data.plan.savingsEarmarks.pools[0].goalRefs = [LINK.goalRef];
    example.accountMap.savingsLinks = { version: 1, anchorRevision: 2, links: [LINK] };
    example.payload.tags = [{ id: 201, name: 'Invented trip' }];
    // FIXTURE EDIT (FL-C): complete the Credit roster. The product lists exactly five canonical cards (cashback, tdcc, mbna,
    // travelvisa, triangle); the fixture builds one, so the other four lines were unavailable and Balance After Deductions null.
    ['cashback', 'tdcc', 'triangle', 'mbna'].forEach((id, i) => {
      example.data.debts.push({ id, label: 'Invented ' + id, structure: 'Revolving', secured: false, balance: 0, pending: 0,
        rate: 0, limit: 1000, statementCloseDay: 17 });
      example.accountMap.mappings.push({ providerAccountId: String(3010 + i), canonical: { collection: 'debts', id },
        atlasRole: 'revolving-credit' });
      example.payload.accounts.push({ ...example.payload.accounts[3], id: 3010 + i, name: 'Invented ' + id, balance: 0 });
    });
    for (const account of example.payload.accounts) {
      account.last_fetch = example.asOf + 'T17:00:00Z';
      account.plaid_last_successful_update = example.asOf + 'T17:00:00Z';
    }
  } });
  const { data } = Live.fromObservation(x);
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(row => row.role === 'active');
  return { view, line: view.stackSummary.credit.lines.find(row => row.id === 'travelvisa') };
}

function provePotTagDoesNotCoverMinimum() {
  const world = inventedWorld();
  const tagged = ['card', PURCHASE, null, 'purchase', { tag_ids: [201] }];
  for (const [name, paid, surplus] of [
    ['no payment', 0, INCOME - MINIMUM - GROCERIES],
    ['a 10.00 transfer', 10, INCOME - MINIMUM - GROCERIES],
    ['a 25.00 transfer (the minimum)', 25, INCOME - MINIMUM - GROCERIES],
    ['a 40.00 transfer (15.00 beyond the minimum)', 40, INCOME - MINIMUM - GROCERIES],
  ]) {
    const { view, line } = read(world, paid ? [tagged, ...payment(paid)] : [tagged]);
    assert.equal(line.spent.amount, PURCHASE, name + ': the purchase stays in the card\'s Spent');
    assert.equal(view.balanceAfterDeductions, surplus, name + ': Balance After Deductions (hand arithmetic)');
    // Money moved to the card is what Bills shows: the minimum still due falls by exactly what was sent, never below zero.
    assert.equal(view.bills.find(row => row.id === 'travel').remaining, Math.max(0, MINIMUM - paid), name + ': Bills still due');
    assert.equal(view.plannedPeriodClose, view.plannedPeriodCloseTerms.opening + surplus,
      name + ': the close is the opening plus Balance After Deductions');
    if (!paid) {
      assert.equal(line.deduction.alreadyCounted, 0, name + ': the tagged charge is not counted above');
      assert.equal(line.deduction.amount, MINIMUM, name + ': Credit reserves the whole minimum');
      // Displayed target max(25, 60) = 60; cash target max(25, 60 - 60, 0) = 25; the pot pays the other 35.
      assert.equal(line.deduction.potFundedOffset, PURCHASE - MINIMUM, name + ': the pot-paid part of the target is named');
    }
  }

  // Controls: a purchase with no tag is an ordinary counted charge and the card keeps its own reading.
  const untagged = read(world, [['card', PURCHASE, null, 'purchase']]);
  assert.equal(untagged.line.deduction.potFundedOffset, undefined, 'an untagged purchase is not pot-funded');
  assert.equal(untagged.line.deduction.alreadyCounted, PURCHASE, 'an untagged purchase is still counted above');
}

module.exports = { provePotTagDoesNotCoverMinimum };

if (require.main === module) {
  provePotTagDoesNotCoverMinimum();
  console.log('PASS #1893 a savings tag does not cover an unpaid card minimum');
}
