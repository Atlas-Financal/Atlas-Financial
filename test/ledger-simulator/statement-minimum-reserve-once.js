'use strict';

// #2443. A card's statement minimum that the issuer has not yet counted payments against is reserved exactly once, whatever the
// card's spending: Bills reads the issuer's cutoff proof, and Credit's spill follows the same proof instead of gross payer cash.
// Invented world (the issuer-cutoff world of issuer-cutoff-credit.js, plus one invented purchase on the card). The card's payments
// total 33; its statement minimum is 24 and the issuer's "payments reflected through" date decides how much of it is still due.
// SWITCH2i re-point (amendment 3.8, TL 2026-12-18, CORE1-r4 R36): the Credit side no longer spills the still-due minimum. The 60 purchase
// counted in the household hold covers the whole 24 minimum, so Credit keeps nothing of it (line 0, total 19, adjustment −24, Balance
// After Deductions 831) at every cutoff; Bills still reads the issuer's cutoff proof, and its rows and the packet rows are unchanged.
// Retired rows (RETIRE.md names amendment 3.8): 'Credit keeps exactly the still-due minimum' and 'the reserve is kept once, so Balance After
// Deductions falls by exactly the still-due minimum', each in the 09-19 and 09-21 worlds (they stated the replaced OD-088 spill).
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
    assert.equal(world.line, 0, label + ': the 60 purchase counted above covers the minimum, so Credit keeps none of it (amendment 3.8)');
    assert.equal(world.deduction, CONTROL_CARD, label + ': Credit total deduction is the control card alone (amendment 3.8)');
    assert.equal(world.adjustment, -MINIMUM, label + ': Credit adjustment swaps the whole minimum for nothing (amendment 3.8)');
    assert.equal(world.balance, FULL, label + ': Balance After Deductions carries no minimum twice (amendment 3.8)');
    assertAgreement(world, label);
  }

  // Nothing bought: 33 left Bills for the card (17 on 09-19, 16 on 09-21) and comes off once (amendment 3.11). What the issuer had counted by
  // its reading settles nothing of the 24 (amendment 3.8), so the 24 stands beside that part.
  // Read 09-18: 17 + 16 = 33, Balance 831 - 33 = 798. Read 09-19: 17 + 24 = 41, 790. Read 09-21: 33 + 24 = 57, 774.
  for (const [cutoff, off] of [['2026-09-18', 33], ['2026-09-19', 41], ['2026-09-21', 57]]) {
    const world = await read(cutoff, []);
    const label = 'no spill, issuer cutoff ' + cutoff;
    assert.equal(world.line, off, label + ': Credit holds what left Bills and what is still owing, each once');
    assert.equal(world.adjustment, 0, label + ': no adjustment');
    assert.equal(world.balance, FULL - off, label + ': Balance After Deductions carries both once');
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
