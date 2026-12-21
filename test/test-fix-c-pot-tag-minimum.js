'use strict';
/* FL-C (Credit period): a goal tag on a card purchase does not cover the card minimum, and a Bills payment to the card does
 * not raise Surplus.
 *
 * Rules (W\AMENDMENTS-EXPORT.md line numbers):
 *   L222  3.5 rule 1: a purchase with a plain goal tag is paid by Savings; it does not reduce Surplus.
 *   L228 / L258  the Credit deduction must not pick the tagged charge up as a side effect.
 *   L351 (decision L336)  one hold per card per period: the larger of the purchases to pay back and the minimum, never both.
 *   L15   "Keep each minimum reserved until confirmed repayment from any account proves coverage ... Release only the covered
 *         reserve, once."  L105: count ledger evidence once.  L313: the Budget hold is max(budgeted, spent).
 *
 * Invented world (test/fixtures/card-coverage-aggregate-world.js, as in test/ledger-simulator/pot-tag-does-not-cover-minimum.js,
 * plus the four zero-balance roster cards that gate lacks): payroll 1,000.00, groceries hold 150.00, one 25.00 card minimum, one
 * 60.00 purchase carrying a plain goal tag. Hand arithmetic, same in every case below:
 *
 *   Surplus after deductions = 1,000 - 150 (groceries hold) - 25 (the card minimum) = 825.00
 *
 * The tagged 60.00 is Savings-paid (L222), so the card's hold is the minimum 25.00 (L351). A payment of 10.00 / 25.00 / 40.00
 * from Bills to the card is the period's cash outflow for that minimum: Bills shows less still due, but the cash leaves once
 * (L15, L105), so Surplus stays 825.00. On BASE the pot-funded charge itself released the minimum on any Bills payment: the
 * Credit deduction fell 25 -> 15 -> 0 -> 0 and Surplus read 835 / 850 / 850 (+10 / +25 / +25, HIGH).
 *
 * Controls that must not move: a minimum actually paid from Savings (outside evidence) is released; an untagged purchase is an
 * ordinary counted charge; a card with no purchase keeps its minimum; a second card's own line is not touched.
 *
 * Invented data only. `node test/test-fix-c-pot-tag-minimum.js`
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');

const INCOME = 1000;
const MINIMUM = 25;
const GROCERIES = 150;
const PURCHASE = 60;
const HAND = INCOME - GROCERIES - MINIMUM; // 825
const IDENTITY_FILE = path.resolve(__dirname, '../docs/connectivity/transaction-identity.json');
const IDENTITY = { rules: [], billPaymentPayees: [] };
const TRIP = { id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 500, confidence: 'confirmed', sinkingFund: true };
const LINK = { tagId: 201, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20',
  effectiveFrom: '2026-09-18', effectiveThrough: '2026-12-04' };
const NOTE = 'card payment: Travel Visa ...9999';

function inventedWorld() {
  const read = fs.readFileSync;
  fs.readFileSync = function (file, ...args) {
    if (typeof file === 'string' && path.resolve(file) === IDENTITY_FILE) return JSON.stringify(IDENTITY);
    return read.call(this, file, ...args);
  };
  try {
    return require('./fixtures/card-coverage-aggregate-world').world;
  } finally {
    fs.readFileSync = read;
  }
}

// The product's Credit roster is the five canonical cards; the household's other cards sit at zero balance with fresh sync.
// With mbna built by the fixture (twoCards), the other three are added here.
const ZERO_CARDS = ['cashback', 'tdcc', 'triangle', 'mbna'];

function read(world, rows, { twoCards = false } = {}) {
  const x = world(rows, { reserveSavings: true, savingsOpening: 250, twoCards, edit(example) {
    example.identity = IDENTITY;
    example.data.plan.commitments = [TRIP];
    example.data.plan.savingsEarmarks.pools[0].goalRefs = [LINK.goalRef];
    example.accountMap.savingsLinks = { version: 1, anchorRevision: 2, links: [LINK] };
    example.payload.tags = [{ id: 201, name: 'Invented trip' }];
    ZERO_CARDS.filter(id => !(twoCards && id === 'mbna')).forEach((id, i) => {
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
  const lines = view.stackSummary.credit.lines;
  return { view, line: lines.find(row => row.id === 'travelvisa'), mbna: lines.find(row => row.id === 'mbna') };
}

const transfer = { category_name: 'Transfer' };
const cardLeg = amount => ['card', -amount, null, 'credit',
  { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', ...transfer }];
const billsPayment = (amount, extra = {}) => [
  ['bills', amount, null, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', ...transfer, ...extra }],
  cardLeg(amount)];
const savingsPayment = amount => [
  ['savings', amount, null, 'cash', { payee: 'QQ129 TFR-TO C/C', original_name: 'QQ129 TFR-TO C/C', ...transfer, notes: NOTE }],
  cardLeg(amount)];
const tagged = ['card', PURCHASE, null, 'purchase', { tag_ids: [201] }];
const untagged = ['card', PURCHASE, null, 'purchase'];
const billsRemaining = (view, paid) => assert.equal(view.bills.find(row => row.id === 'travel').remaining,
  Math.max(0, MINIMUM - paid), 'Bills still shows the minimum less what was sent, never below zero');

function proveFault() {
  const world = inventedWorld();

  // RED ON BASE. The tagged purchase never releases the minimum, whatever Bills sends: Credit holds 25.00, Surplus 825.00.
  for (const paid of [0, 10, 25, 40]) {
    for (const [how, extra] of [['unnoted', {}], ['noted to the card', { notes: NOTE }]]) {
      if (!paid && how !== 'unnoted') continue;
      const name = `tagged purchase, ${paid}.00 from Bills (${how})`;
      const { view, line } = read(world, paid ? [tagged, ...billsPayment(paid, extra)] : [tagged]);
      assert.equal(line.spent.amount, PURCHASE, name + ': the purchase stays in Spent');
      assert.equal(line.deduction.amount, MINIMUM, name + ': Credit deduction is the whole minimum');
      assert.equal(line.deduction.alreadyCounted, 0, name + ': the tagged charge is not counted above');
      assert.equal(line.deduction.potFundedOffset, PURCHASE - MINIMUM, name + ': the pot-paid part of the target is named');
      assert.equal(view.balanceAfterDeductions, HAND, name + ': Surplus after deductions (hand 1,000 - 150 - 25)');
      assert.equal(view.plannedPeriodClose, view.plannedPeriodCloseTerms.opening + HAND, name + ': close = opening + Surplus');
      billsRemaining(view, paid);
      // Never HIGH: no payment shape may read above the hand figure.
      assert.ok(view.balanceAfterDeductions <= HAND, name + ': never above the hand figure');
    }
  }


  // RED ON BASE, two cards: a Bills payment to the tagged first card still leaves its hold at the minimum and Surplus at the
  // hand figure, with the second card (untagged 40.00 purchase, its own line) beside it.
  for (const paid of [10, 25, 40]) {
    const both = read(world, [tagged, ['card2', 40, null, 'purchase'], ...billsPayment(paid)], { twoCards: true });
    assert.equal(both.line.deduction.amount, MINIMUM, `two cards, ${paid}.00 to the first: first card holds its minimum`);
    assert.equal(both.view.balanceAfterDeductions, HAND, `two cards, ${paid}.00 to the first: Surplus`);
  }
}

function proveControls() {
  const world = inventedWorld();

  // CONTROL 1: the pot actually paid the minimum (a noted Savings-to-card payment is outside evidence): released, as before.
  for (const [paid, deduction] of [[10, MINIMUM - 10], [25, 0], [40, 0]]) {
    const { view, line } = read(world, [tagged, ...savingsPayment(paid)]);
    assert.equal(line.deduction.amount, deduction, `Savings paid ${paid}.00: Credit deduction`);
    assert.equal(view.balanceAfterDeductions, HAND + (MINIMUM - deduction), `Savings paid ${paid}.00: the covered reserve is released once`);
  }

  // CONTROL 2: an untagged purchase is an ordinary counted charge; Bills payments do not move it.
  for (const paid of [0, 10, 25, 40]) {
    const { view, line } = read(world, paid ? [untagged, ...billsPayment(paid)] : [untagged]);
    assert.equal(line.deduction.potFundedOffset, undefined, `untagged, ${paid}.00: not pot-funded`);
    assert.equal(line.deduction.alreadyCounted, PURCHASE, `untagged, ${paid}.00: counted above`);
    assert.equal(line.deduction.amount, 0, `untagged, ${paid}.00: the counted charge is the hold`);
    assert.equal(view.balanceAfterDeductions, INCOME - GROCERIES, `untagged, ${paid}.00: Surplus`);
  }

  // CONTROL 3: a card with no purchase and no tag keeps its minimum; a payment up to the minimum does not move Surplus.
  for (const paid of [0, 10, 25]) {
    const { view, line } = read(world, paid ? billsPayment(paid) : []);
    assert.equal(line.deduction.potFundedOffset, undefined, `no purchase, ${paid}.00: not pot-funded`);
    assert.equal(line.deduction.amount, MINIMUM, `no purchase, ${paid}.00: Credit deduction`);
    assert.equal(view.balanceAfterDeductions, HAND, `no purchase, ${paid}.00: Surplus`);
  }

  // CONTROL 4: two cards. The second card's own line (an untagged 40.00 purchase, no minimum) is the same with and without the
  // first card's Bills payment.
  const second = ['card2', 40, null, 'purchase'];
  const alone = read(world, [tagged, second], { twoCards: true });
  assert.equal(alone.mbna.deduction.target, 40, 'second card: its target is its own purchase');
  for (const paid of [10, 25, 40]) {
    const both = read(world, [tagged, second, ...billsPayment(paid)], { twoCards: true });
    assert.deepEqual(both.mbna.deduction, alone.mbna.deduction, `two cards, ${paid}.00 to the first: the second card is untouched`);
  }
}

function proveFixC() {
  proveFault();
  proveControls();
}

module.exports = { proveFixC, proveFault, proveControls };

if (require.main === module) {
  proveFixC();
  console.log('PASS FL-C a pot-funded (goal-tagged) charge never releases the card minimum; Bills payments leave Surplus at the hand figure');
}
