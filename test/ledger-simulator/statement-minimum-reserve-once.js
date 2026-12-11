'use strict';

// #2443. A card's statement minimum that the issuer has not yet counted payments against is reserved exactly once, whatever the
// card's spending: Bills reads the issuer's cutoff proof, and Credit's spill follows the same proof instead of gross payer cash.
// Invented world (the issuer-cutoff world of issuer-cutoff-credit.js, plus one invented purchase on the card). The card's payments
// total 33; its statement minimum is 24 and the issuer's "payments reflected through" date decides how much of it is still due.
const assert = require('node:assert/strict');
const Assistant = require('../../scripts/assistant-packet');
const { loadStackPage } = require('../lib/budget-page-harness');
const { observeStatement } = require('../fixtures/issuer-cutoff-credit-world');

const SPEND = [['card', 60, '2026-09-20', 'purchase']];
const FULL = 831, CONTROL_CARD = 19, MINIMUM = 24, OTHER_BILL = 10;
const earlyPayment = [
  ['bills', 24, '2026-09-16', 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' }],
  ['card', -24, '2026-09-16', 'credit', { original_name: 'PAYMENT - THANK YOU' }],
];

async function read(cutoff, rows) {
  const data = observeStatement(cutoff, rows);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  assert.deepEqual(page.errors, []);
  const advice = page.context().recommendation;
  const view = advice.payPeriodViews.find(period => period.role === 'active');
  const credit = view.stackSummary.credit;
  const packet = Assistant.buildPacket({ data, periods: null, questionsMarkdown: '' }).forecast;
  const totals = packet.payPeriodTotals.periods.find(period => period.role === 'current' && period.offset === 0);
  return {
    due: view.bills.find(bill => bill.id === 'travel').remaining,
    reserve: advice.sim.totals.obligations,
    line: credit.lines.find(line => line.id === 'travelvisa').deduction.amount,
    deduction: credit.totals.deduction.amount,
    adjustment: view.predictedEndingBalanceTerms.cardRepaymentAdjustment ?? 0,
    balance: view.balanceAfterDeductions,
    packetBalance: totals.balanceAfterDeductions.amount,
    packetAdjustment: totals.balanceAfterDeductions.terms.cardRepaymentAdjustment ?? 0,
    packetDue: packet.currentPeriodAction.bills.find(bill => bill.id === 'travel').remaining,
  };
}

function assertAgreement(world, label) {
  assert.equal(world.packetBalance, world.balance, label + ': the assistant packet reads the same Balance After Deductions');
  assert.equal(world.packetAdjustment, world.adjustment, label + ': the packet carries the same Credit adjustment');
  assert.equal(world.packetDue, world.due, label + ': the packet carries the same Bills remaining due');
}

async function proveStatementMinimumReserveOnce() {
  // Spill: one purchase on the card is counted above, so the minimum is reserved only while the issuer still counts it unpaid.
  for (const [cutoff, due] of [['2026-09-18', 0], ['2026-09-19', 8], ['2026-09-21', 24]]) {
    const world = await read(cutoff, SPEND);
    const label = 'spill, issuer cutoff ' + cutoff;
    assert.equal(world.due, due, label + ': Bills remaining due follows the issuer cutoff');
    assert.equal(world.reserve, due + OTHER_BILL, label + ': Bills reserve is the due plus the control card');
    assert.equal(world.line, due, label + ': Credit keeps exactly the still-due minimum on the card, not zero and not the whole minimum');
    assert.equal(world.deduction, CONTROL_CARD + due, label + ': Credit total deduction');
    assert.equal(world.adjustment, due - MINIMUM, label + ': Credit adjustment swaps the minimum for what Credit keeps');
    assert.equal(world.balance, FULL - due, label + ': the reserve is kept once, so Balance After Deductions falls by exactly the still-due minimum');
    assertAgreement(world, label);
  }

  // Control: no spill (nothing counted above). Bills already holds the minimum, Credit adds none, and the cutoff moves nothing.
  for (const cutoff of ['2026-09-18', '2026-09-19', '2026-09-21']) {
    const world = await read(cutoff, []);
    const label = 'no spill, issuer cutoff ' + cutoff;
    assert.equal(world.line, MINIMUM, label + ': Credit shows the card minimum');
    assert.equal(world.adjustment, 0, label + ': no adjustment');
    assert.equal(world.balance, FULL - MINIMUM, label + ': Bills holds the minimum once');
    assertAgreement(world, label);
  }

  // Control: an ordinary minimum with no issuer cutoff keeps the gross payer reading, so a spill is cancelled by the cash paid.
  const ordinary = await read(null, SPEND);
  assert.deepEqual([ordinary.line, ordinary.adjustment, ordinary.balance], [0, -MINIMUM, FULL],
    'a minimum with no issuer proof keeps its existing behaviour');
  assertAgreement(ordinary, 'no issuer proof');

  // Control: a payment the issuer has not counted (it came after the cutoff) still cancels the spill when it is eligible.
  const early = await read('2026-09-15', SPEND.concat(earlyPayment));
  assert.deepEqual([early.due, early.line, early.balance], [0, 0, FULL],
    'an eligible payment after the issuer cutoff still cancels the spill');
  assertAgreement(early, 'early payment');
}

module.exports = { proveStatementMinimumReserveOnce };
if (require.main === module) {
  proveStatementMinimumReserveOnce().then(() => console.log('PASS statement minimum reserve once'),
    error => { console.error(error); process.exitCode = 1; });
}
