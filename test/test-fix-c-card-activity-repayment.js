'use strict';
/* FL-C2 (Credit period, credit-card-activity): a payment whose card is known only from its amount and date does not count as
 * the repayment of the card's current purchases.
 *
 * Rules (W\AMENDMENTS-EXPORT.md line numbers):
 *   L15  "A confirmed card repayment without a known destination counts once in combined Credit, stays unassigned and never
 *         appears again in Other spending. Do not infer a destination from amount or date alone."
 *   L9   "Show each figure supported by its own evidence ... Show a dash when no amount is supported. Show zero only when verified."
 *   L75  "A posted payment that left a household account for a card and is not yet identified counts against Surplus in full, once.
 *         ... A credit of unknown purpose on a card is ignored until identified. So while anything is unsorted the figure can be
 *         low, never high."
 *
 * Invented world (test/fixtures/card-purchase-coverage-data 'backfill', as in test/ledger-simulator/credit-card-activity.js):
 * one 80.00 purchase on the card, an 80.00 Bills debit "TFR-TO C/C" with no note, a -80.00 "PAYMENT - THANK YOU" receipt on the
 * card, no purpose confirmed. Hand: the card is named by nothing but the equal amount on a nearby receipt, so what the payment
 * repaid of the current purchases is a dash (L15, L9); the purchase stays Spent 80.00 (its own evidence); the generic posted
 * Paid back stays 80.00 (the bank movement is real; out of this change) and Surplus is untouched by it.
 * Same for any other amount (50.00, 100.00, 120.00), a receipt a day later, a purchase of 120.00, and a card with no purchase
 * (a zero is not proved: L9).
 *
 * Controls that must not move: a confirmed purpose (purchases = 80.00, prior-debt = 0.00), a ledger note naming the card (the
 * note wins, whatever the amount), a note with a confirmed purpose, two noted payments, a note without the card-side receipt.
 *
 * Invented data only. `node test/test-fix-c-card-activity-repayment.js`
 */
const assert = require('node:assert/strict');
const fixture = require('./fixtures/card-purchase-coverage-data');
const Live = require('../scripts/live-plan');
const { loadStackPage } = require('./lib/budget-page-harness');

const NOTE = 'card payment: Travel Visa ...9999';

async function read(edit, purpose) {
  const x = fixture('backfill');
  x.payload.transactions.slice(1).forEach(tx => { tx.category_name = 'Payment, Transfer'; tx.notes = null; });
  x.payload.transactions[2].payee = x.payload.transactions[2].original_name = 'PAYMENT - THANK YOU';
  x.payload.accounts.forEach(row => { row.last_fetch = x.asOf + 'T17:00:00Z'; });
  edit?.(x);
  if (purpose) fixture.confirm(x, 'invented-purpose', 80002, 80003, purpose === 'purchases' ? [[80001, 80]] : [],
    purpose === 'purchases' ? 0 : 80, purpose === 'purchases' ? null : 'prior-debt');
  const page = await loadStackPage({ data: Live.fromObservation(x).data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
  return { view, line: view.stackSummary.credit.lines.find(row => row.id === x.cardId) };
}
const amounts = amount => x => {
  const t = x.payload.transactions;
  t[1].amount = amount; t[2].amount = -amount;
  x.payload.accounts[0].balance = 500 - amount; x.payload.accounts[3].balance = 400 + 80 - amount;
};
// Every Bills debit (account 3001) carries the ledger note naming the card.
const noted = edit => x => { edit?.(x); x.payload.transactions.filter(t => t.account_id === 3001).forEach(t => { t.notes = NOTE; }); };
const dash = (line, name) => {
  assert.equal(line.currentPurchaseRepayment.amount, null, name + ': the repayment of the purchases is a dash');
  assert.equal(line.currentPurchaseRepayment.trust, 'unavailable', name + ': it says unavailable');
  assert.ok(line.currentPurchaseRepayment.reasons.includes('current-purchase-allocation-unavailable'), name + ': it names why');
  assert.equal(line.currentPurchaseRemainder.amount, null, name + ': what is left of the purchases is a dash with it');
};

// RED on BASE: the amount-only inferred payment printed the repayment as a calculated figure.
async function proveFault() {
  const gate = await read();
  dash(gate.line, 'no note, no purpose');
  assert.equal(gate.line.spent.amount, 80, 'no note, no purpose: the purchase stays Spent 80.00');
  assert.equal(gate.line.spent.trust, 'calculated', 'no note, no purpose: Spent keeps its own trust');
  assert.equal(gate.line.paidBack.amount, 80, 'no note, no purpose: the generic posted Paid back is not changed here');
  assert.equal(gate.line.creditRow.paid, 80, 'no note, no purpose: the Stack row still prints 80 paid');
  for (const [name, edit] of [
    ['payment 50.00 against purchase 80.00', amounts(50)],
    ['payment 100.00 against purchase 80.00', amounts(100)],
    ['payment 120.00 against purchase 80.00', amounts(120)],
    ['receipt a day after the debit', x => { x.payload.transactions[1].date = '2026-09-19'; x.payload.transactions[2].date = '2026-09-20'; }],
    ['purchase 120.00, payment 80.00', x => { x.payload.transactions[0].amount = 120; x.payload.accounts[3].balance = 400 + 120 - 80; }],
    ['no purchase on the card', x => { x.payload.transactions.splice(0, 1); x.payload.accounts[3].balance = 400 - 80; }],
  ]) dash((await read(edit)).line, name);
}

// CONTROLS: pass on BASE and after the change.
async function proveControls() {
  const purchases = await read(null, 'purchases');
  assert.equal(purchases.line.currentPurchaseRepayment.amount, 80, 'confirmed purpose purchases: 80.00');
  assert.equal(purchases.line.currentPurchaseRepayment.trust, 'calculated');
  const prior = await read(null, 'prior-debt');
  assert.equal(prior.line.currentPurchaseRepayment.amount, 0, 'confirmed purpose prior-debt: 0.00 (proved)');
  assert.equal(prior.line.currentPurchaseRepayment.trust, 'calculated');
  assert.equal(purchases.line.paidBack.amount, prior.line.paidBack.amount, 'the generic Paid back is the same in both');
  assert.equal(purchases.line.spent.amount, 80);

  const note = await read(noted());
  assert.equal(note.line.currentPurchaseRepayment.amount, 80, 'a ledger note naming the card wins: 80.00');
  assert.equal(note.line.currentPurchaseRepayment.trust, 'calculated');
  assert.equal((await read(noted(), 'purchases')).line.currentPurchaseRepayment.amount, 80, 'note and purpose purchases: 80.00');
  assert.equal((await read(noted(), 'prior-debt')).line.currentPurchaseRepayment.amount, 0, 'note and purpose prior-debt: 0.00');
  assert.equal((await read(noted(amounts(50)))).line.currentPurchaseRepayment.amount, 50, 'a noted 50.00 repays 50.00');
  assert.equal((await read(noted(amounts(100)))).line.currentPurchaseRepayment.amount, 80, 'a noted 100.00 repays the 80.00 purchase');
  const noReceipt = await read(noted(x => x.payload.transactions.splice(2, 1)));
  assert.equal(noReceipt.line.currentPurchaseRepayment.amount, 80, 'a note without the card-side receipt: 80.00');
  const two = await read(noted(x => {
    const t = x.payload.transactions; t[1].amount = 40; t[2].amount = -40;
    t.push({ ...t[1], id: 80101, date: '2026-09-20' }, { ...t[2], id: 80102, date: '2026-09-20' });
  }));
  assert.equal(two.line.currentPurchaseRepayment.amount, 80, 'two noted payments of 40.00: 80.00');

  // A note naming a different card puts the payment on that card; this card has no repayment figure (as on BASE).
  const other = await read(x => { x.payload.transactions[1].notes = 'card payment: TD Cash Back Visa ...8888'; });
  assert.equal(other.line.currentPurchaseRepayment.amount, null, 'a note naming another card: no repayment on this card');
  // Surplus never reads above its confirmed-purpose value because of an unconfirmed payment.
  const gate = await read();
  assert.ok(gate.view.stackSummary.surplus.amount <= purchases.view.stackSummary.surplus.amount, 'Surplus is not raised by an unconfirmed payment');
}

async function proveFixC2() { await proveFault(); await proveControls(); }

module.exports = { proveFixC2, proveFault, proveControls };

if (require.main === module) {
  proveFixC2().then(() => console.log('PASS FL-C2 an amount-only inferred payment is not the repayment of the card\'s purchases; a note naming the card still wins'),
    error => { console.error(error); process.exitCode = 1; });
}
