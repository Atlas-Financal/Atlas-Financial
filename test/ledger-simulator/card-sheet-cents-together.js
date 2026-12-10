'use strict';

// The card sheet's Spent, Paid back and Still to pay back print to the cent TOGETHER when all three published figures print and any
// one of them has cents (Dot's FINISH, #2307 7591894547). Before, each row rounded to whole dollars on its own, so published figures that
// add up to the cent could print rows that do not (for example 100.50 spent, 40.25 paid back and 60.25 left printing $101, $40 and
// $60). The display only chooses a format: no published amount is changed or combined, and a whole-dollar sheet and a withheld
// row keep today's format. Invented data only; every expected figure is hand arithmetic on the invented rows.
const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');

const text = html => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

// purchase: the invented purchase amount; paid: the invented payment amount applied to that purchase (null = leave unallocated).
async function served({ purchase, paid }) {
  const fixture = require('../fixtures/card-purchase-coverage-data');
  const Live = require('../../scripts/live-plan');
  const x = fixture('backfill');
  x.payload.transactions.slice(1).forEach(tx => { tx.category_name = 'Payment, Transfer'; tx.notes = null; });
  x.payload.transactions[2].payee = x.payload.transactions[2].original_name = 'PAYMENT - THANK YOU';
  x.payload.accounts.forEach(row => { row.last_fetch = x.asOf + 'T17:00:00Z'; });
  const [buy, debit, credit] = x.payload.transactions;
  buy.amount = purchase;
  debit.amount = paid;
  credit.amount = -paid;
  if (paid !== null) fixture.confirm(x, 'invented-purpose', 80002, 80003, [[80001, paid]], 0, null);
  const page = await loadStackPage({ data: Live.fromObservation(x).data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
  const line = view.stackSummary.credit.lines.find(row => row.id === x.cardId);
  return { line, ctx, page, cardId: x.cardId,
    sheet: () => text(page.sandbox.StackSheet.html(ctx, 'card:' + x.cardId)) };
}

async function proveCardSheetCentsTogether() {
  // 1. Fractional: 100.50 spent, 40.25 applied to it, so 100.50 - 40.25 = 60.25 left. All three print to the cent, and they add up.
  const fractional = await served({ purchase: 100.5, paid: 40.25 });
  assert.equal(fractional.line.spent.amount, 100.5, 'invented spend');
  assert.equal(fractional.line.currentPurchaseRepayment.amount, 40.25, 'invented payment applied to this purchase');
  assert.equal(fractional.line.currentPurchaseRemainder.amount, 60.25, 'published remainder: 100.50 - 40.25');
  const sheet = fractional.sheet();
  assert.match(sheet, /Spent this pay period \$100\.50\b/, 'Spent to the cent: ' + sheet);
  assert.match(sheet, /Paid back \$40\.25 Still to pay back \$60\.25\b/, 'Paid back and Still to pay back to the cent: ' + sheet);

  // 2. Whole dollars: unchanged, whole dollars on all three rows (80 spent, 30 applied, 50 left).
  const whole = await served({ purchase: 80, paid: 30 });
  assert.equal(whole.line.currentPurchaseRemainder.amount, 50);
  const wholeSheet = whole.sheet();
  assert.match(wholeSheet, /Spent this pay period \$80\b(?!\.)/, 'Spent stays whole dollars: ' + wholeSheet);
  assert.match(wholeSheet, /Paid back \$30 Still to pay back \$50\b(?!\.)/, 'Paid back and Still to pay back stay whole dollars: ' + wholeSheet);

  // 3. Withheld: a fractional spend with no proved allocation. The remainder is withheld (a dash), the rows do not switch to cents,
  //    and Paid back is not turned into a dollar figure.
  const withheld = await served({ purchase: 100.5, paid: null });
  assert.equal(withheld.line.currentPurchaseRemainder.amount, null, 'withheld while the repayment is unknown');
  const withheldSheet = withheld.sheet();
  assert.match(withheldSheet, /Still to pay back —/, 'the dash stays: ' + withheldSheet);
  assert.doesNotMatch(withheldSheet, /Spent this pay period \$100\.50/, 'Spent keeps its usual format while a row is withheld: ' + withheldSheet);

  // 4. Mixed trust: one estimated figure among the three does not change the choice of format (trust is shown the existing way).
  const mixed = await served({ purchase: 100.5, paid: 40.25 });
  mixed.line.currentPurchaseRemainder = { ...mixed.line.currentPurchaseRemainder, trust: 'estimated' };
  mixed.line.spent = { ...mixed.line.spent, trust: 'estimated' };
  const mixedSheet = mixed.sheet();
  assert.match(mixedSheet, /Spent this pay period \$100\.50\b/, 'Spent still to the cent: ' + mixedSheet);
  assert.match(mixedSheet, /Paid back \$40\.25 Still to pay back \$60\.25\b/, 'all three still to the cent: ' + mixedSheet);

  // 5. Only one figure has cents (the mixed whole/fractional case): 80 spent, 20.50 applied, 59.50 left. All three print at the same precision.
  const oneFractional = await served({ purchase: 80, paid: 20.5 });
  assert.equal(oneFractional.line.currentPurchaseRemainder.amount, 59.5);
  const oneSheet = oneFractional.sheet();
  // The group opts in to fixed two decimals, so the whole Spent prints $80.00 at the same precision as the other two (Dot's ruling B).
  assert.match(oneSheet, /Spent this pay period \$80\.00 /, 'Spent at the same precision as the other rows: ' + oneSheet);
  assert.match(oneSheet, /Paid back \$20\.50 Still to pay back \$59\.50\b/, oneSheet);
  // The head (the big figure above the rows) and the other rows keep their usual format: only the three-row group changes.
  assert.match(oneSheet, /\+\$21 \/ \$80 Spent this pay period/, 'the head is unchanged in the rendered view: ' + oneSheet);
  assert.match(oneSheet, /Paid this pay period \$21 /, 'Paid this pay period is unchanged: ' + oneSheet);
}

module.exports = { proveCardSheetCentsTogether };
if (require.main === module) proveCardSheetCentsTogether().catch(error => { console.error(error); process.exitCode = 1; });
