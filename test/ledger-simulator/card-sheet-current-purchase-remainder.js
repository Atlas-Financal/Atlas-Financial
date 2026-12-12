'use strict';

// The card sheet's "Still to pay back" (owner, 2026-12-10; Dot's ruling, #2307 7589486562, built as the lead released it): the sheet
// prints ONE current-purchase remainder, this period's Spent minus the current-purchase Paid back, from the same qualified period at
// the weaker input trust, and withholds it (a dash, never a zero) when either input is unknown, held, incompatible or out of range.
// Before, the row printed the broader stillToPayBack, which counts EVERY payment against the whole repayment target: a payment that
// went to the earlier balance, the minimum or the over-the-limit part reduced it while Paid back did not, so the sheet's rows did not
// add up. Invented data only; every expected figure is hand arithmetic on the invented rows (a 80 purchase and an 80 payment).
const assert = require('node:assert/strict');
const Cards = require('../../public/forecast-card-period');
const { loadStackPage } = require('../lib/budget-page-harness');

const text = html => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const fig = (amount, trust = 'calculated', reasons = []) => ({ amount, trust, reasons });

function paymentObservation(purpose, edit) {
  const fixture = require('../fixtures/card-purchase-coverage-data');
  const Live = require('../../scripts/live-plan');
  const x = fixture('backfill');
  x.payload.transactions.slice(1).forEach(tx => { tx.category_name = 'Payment, Transfer'; tx.notes = null; });
  x.payload.transactions[2].payee = x.payload.transactions[2].original_name = 'PAYMENT - THANK YOU';
  x.payload.accounts.forEach(row => { row.last_fetch = x.asOf + 'T17:00:00Z'; });
  edit?.(x);
  if (purpose) fixture.confirm(x, 'invented-purpose', 80002, 80003,
    purpose === 'purchases' ? [[80001, 80]] : [], purpose === 'purchases' ? 0 : 80,
    purpose === 'purchases' ? null : 'prior-debt');
  return { data: Live.fromObservation(x).data, cardId: x.cardId };
}

async function served(purpose, edit) {
  const { data, cardId } = paymentObservation(purpose, edit);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
  const line = view.stackSummary.credit.lines.find(row => row.id === cardId);
  const packet = require('../../scripts/assistant-packet').buildPacket({ data, periods: null, questionsMarkdown: '', env: {} });
  const answer = packet.current.creditRepayments.lines.find(row => row.id === cardId);
  assert.deepEqual(Object.keys(answer).sort(), ['id', 'label', 'newChargesUnavailable', 'paidBack',
    'paidBackIncludesPending', 'paidBackTrust', 'target'], 'the answer adds no fields');
  const pair = [answer.paidBack, answer.target, answer.paidBackTrust, answer.paidBackIncludesPending];
  return { line, pair, sheet: text(page.sandbox.StackSheet.html(ctx, 'card:' + cardId)),
    cardRow: text(page.blockHtml('credit')) };
}

async function proveCardSheetCurrentPurchaseRemainder() {
  // 1. A payment that went to the earlier balance: 80 spent on this period's purchase, 80 paid, none of it against the purchase.
  //    Expected by hand: Paid back 0, so Still to pay back is 80 - 0 = 80. The broader stillToPayBack (target minus ALL payments)
  //    reads 0 here, which is what the sheet used to print under "Paid back $0".
  const prior = await served('prior-debt');
  assert.deepEqual(prior.pair, [0, 80, 'calculated', false], 'prior debt did not repay current spending');
  assert.equal(prior.line.spent.amount, 80, 'invented spend');
  assert.equal(prior.line.currentPurchaseRepayment.amount, 0, 'a payment proved to be prior debt repaid none of this period');
  assert.equal(prior.line.currentPurchaseRemainder.amount, 80, 'the published remainder is spent minus current-purchase paid back');
  assert.equal(prior.line.currentPurchaseRemainder.trust, 'calculated', 'at the weaker input trust');
  assert.match(prior.sheet, /Paid back \$0 Still to pay back \$80\b/, 'the sheet prints the current-purchase remainder: ' + prior.sheet);
  assert.notEqual(prior.line.stillToPayBack.amount, 80, 'control: the broader stillToPayBack is a different figure here (it counts every payment)');

  // 2. The same payment proved to repay the purchase: Still to pay back is a known zero from two known inputs.
  const current = await served('purchases');
  assert.deepEqual(current.pair, [80, 80, 'calculated', false], 'this allocation repaid current spending');
  assert.equal(current.line.currentPurchaseRepayment.amount, 80);
  assert.equal(current.line.currentPurchaseRemainder.amount, 0, 'a proved zero (80 - 80), not a manufactured one');
  assert.match(current.sheet, /Paid back \$80 Still to pay back \$0\b/, 'prints the proved zero: ' + current.sheet);

  // 3. An unallocated payment: the repayment is unknown, so the remainder is withheld (a dash), never a zero.
  const ambiguous = await served(null);
  assert.deepEqual(ambiguous.pair, [null, 80, 'unavailable', false], 'unallocated is not zero and not paid');
  assert.equal(ambiguous.line.currentPurchaseRemainder.amount, null, 'withheld while the repayment is unknown');
  assert.equal(ambiguous.line.currentPurchaseRemainder.trust, 'unavailable');
  assert.ok(ambiguous.line.currentPurchaseRemainder.reasons.includes('current-purchase-remainder-unavailable'));
  assert.match(ambiguous.sheet, /Still to pay back —/, 'prints the dash: ' + ambiguous.sheet);
  assert.doesNotMatch(ambiguous.sheet, /Still to pay back \$/, 'never a dollar figure');

  // 4. The head, Paid back and the broader published figures are unchanged by the new field (it only adds one).
  assert.equal(prior.line.paidBack.amount, current.line.paidBack.amount, 'the generic posted payment is the same in both');
  assert.ok(Object.hasOwn(prior.line, 'stillToPayBack'), 'stillToPayBack keeps being published for its other consumers');

  // 5. The rule on invented figures: covered minimum with a payment larger than the minimum, an over-limit card with no minimum due,
  //    the weaker trust, and every withheld control.
  const R = Cards.currentPurchaseRemainder;
  // Covered minimum: 400 spent, 300 against purchases (the other payment dollars went to the minimum and the earlier balance).
  assert.deepEqual(R(fig(400), fig(300)), fig(100), 'covered minimum, a payment beyond the minimum: spent minus paid back');
  // Over the limit, no minimum due: 50 spent, 20 against purchases; the rest of the 70 paid does not change the remainder.
  assert.deepEqual(R(fig(50), fig(20)), fig(30), 'over the limit with no minimum due: spent minus paid back');
  assert.equal(R(fig(50, 'estimated'), fig(20)).trust, 'estimated', 'the weaker input trust carries (spent)');
  assert.equal(R(fig(50), fig(20, 'estimated')).trust, 'estimated', 'the weaker input trust carries (paid back)');
  assert.deepEqual(R(fig(50), fig(0)), fig(50), 'nothing repaid of a known spend: the whole spend, from a known zero');
  for (const [name, spent, repaid] of [
    ['spent unknown', fig(null, 'unavailable'), fig(20)],
    ['paid back unknown', fig(50), fig(null, 'unavailable', ['current-purchase-allocation-unavailable'])],
    ['both unknown', fig(null, 'unavailable'), fig(null, 'unavailable')],
    ['spent unavailable trust', fig(50, 'unavailable'), fig(20)],
    ['paid back unavailable trust', fig(50), fig(20, 'unavailable')],
    ['paid back above spent (out of range)', fig(50), fig(60)],
    ['negative paid back', fig(50), fig(-5)],
    ['negative spent', fig(-5), fig(0)],
    ['absent inputs', undefined, undefined]]) {
    const out = R(spent, repaid);
    assert.equal(out.amount, null, name + ': withheld, never a zero');
    assert.equal(out.trust, 'unavailable', name + ': says unavailable');
    assert.ok(out.reasons.includes('current-purchase-remainder-unavailable'), name + ': names why');
  }
}

module.exports = { proveCardSheetCurrentPurchaseRemainder, paymentObservation };
if (require.main === module) proveCardSheetCurrentPurchaseRemainder().catch(error => { console.error(error); process.exitCode = 1; });
