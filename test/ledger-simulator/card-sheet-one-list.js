'use strict';

// The card sheet (owner, 2026-12-10: "that layout works, build it"): one Transactions list in date order, the owner's row names
// (Spent this pay period, Paid this pay period, to the minimum with its tick, Paid back, Still to pay back), no Target row where it only
// repeats Spent, and no card-side evidence section. Invented cards only, served through the real page (the credit-card-activity world).
// Independent expectation, by hand: the world's rows are a 43 payment on Aug 18, a 41 purchase and a 7 interest charge on Aug 20; the
// card's minimum is 20; so Spent is 48 (41 + 7), the one posted payment is 43, the part to the minimum is the minimum 20 (43 covers it),
// and Forecast's own remainder is 5. A pending payment is never in the posted total and never earns the tick.
const assert = require('node:assert/strict');
const { render, rows: R } = require('./credit-card-activity');

const text = html => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

async function proveCardSheetOneList() {
  const cafe = { ...R.purchase, id: 'pending-cafe', pending: true, displayedPayee: 'Invented cafe', amount: 5 };
  const mixed = await render([R.named, R.receipt, R.purchase, R.interest, cafe]);
  const sheet = mixed.sheet('travelvisa'), words = text(sheet);
  // The owner's rows, each Forecast's published figure.
  assert.match(words, /Spent this pay period \$53 Paid this pay period \$43 To the minimum \$20 ✓/, 'the owner\'s rows, in his order: ' + words);
  assert.doesNotMatch(words, /New charges|Charges out|Payments in|Card-side|Confirmed payment sent/, 'none of the old sections or words remain');
  assert.equal(mixed.line('travelvisa').postedPaymentSent.amount, 43, 'Paid this pay period is the posted paying-side total, unchanged');
  // ONE list, in date order; on the same day a posted row comes before a pending one.
  assert.equal((sheet.match(/stack-sheet-txh/g) || []).length, 1, 'one Transactions heading, no Charges out / Payments in sections');
  const listed = (sheet.match(/<li[\s\S]*?<\/li>/g) || []).map(text);
  const at = label => listed.findIndex(row => row.includes(label));
  assert.ok(at('Payment sent') === 0, 'the Aug 18 payment is first: ' + listed.join(' | '));
  assert.ok(at('Invented market') > 0 && at('Invented interest') > 0, 'the two Aug 20 posted charges follow it');
  assert.ok(at('Invented cafe') > at('Invented market') && at('Invented cafe') > at('Invented interest'), 'a pending row follows the posted rows of its day');
  assert.match(listed[at('Payment sent')], /\+\$43/, 'a payment keeps its plus sign');
  assert.ok(/is-pending/.test((sheet.match(/<li[^>]*is-pending[^>]*>[\s\S]*?Invented cafe/) || [''])[0]), 'the pending row keeps its mark');

  // A pending payment is not in the posted total and earns no tick.
  const pendingPay = await render([{ ...R.named, pending: true }, R.purchase]);
  const pendingSheet = pendingPay.sheet('travelvisa');
  assert.equal(pendingPay.line('travelvisa').postedPaymentSent, undefined, 'a pending payment publishes no posted total');
  assert.match(pendingSheet, /<dt>Paid this pay period<\/dt><dd[^>]*><span class="stack-credit-dash"/, 'Paid this pay period is the dash, never $0 or the pending amount');
  assert.doesNotMatch(text(pendingSheet), /✓/, 'a pending payment earns no tick');

  // The Target row only where it says something Spent does not.
  const small = await render([R.named, R.receipt, R.interest]);
  assert.match(text(small.sheet('travelvisa')), /Spent this pay period \$7 .*Target \$20/, 'a Target above Spent is shown');
  assert.doesNotMatch(words, /Target/, 'a Target equal to Spent is hidden');

  // A whole-dollar rendering must not turn a short payment into a full
  // one, or turn either sign of a real balance into zero.
  for (const [balance, shown] of [[0.37, '$0.37'], [-0.37, '−$0.37'], [100.37, '$100.37'], [0, '$0']]) {
    const short = await render([{ ...R.named, amount: 19.64 }, { ...R.receipt, amount: -19.64 }], data => {
      const card = data.debts.find(c => c.id === 'travelvisa');
      card.balance = balance;
      card.limit = 100;
      data.liveOverlay.overlays.find(row => row.locator === 'debts:travelvisa' && row.field === 'balance').proposedValue = balance;
    });
    const line = short.line('travelvisa'), cardHtml = short.page.blockHtml('credit');
    const details = text(short.sheet('travelvisa'));
    assert.equal(line.minimumCovered.value, false);
    assert.equal(line.minimumPaid.amount, 19.64);
    assert.match(details, /Paid this pay period \$19\.64 To the minimum \$19\.64 /);
    assert.doesNotMatch(details, /To the minimum [^ ]+ ✓/);
    assert.ok(text(cardHtml).includes('Travel ' + shown + ' Minimum $20'));
    assert.ok(cardHtml.includes('aria-label="Last balance ' + shown + '"'));
    if (balance > 100) assert.match(details, /Over the limit by \$0\.37/);
  }

  const fractionalDue = await render([{ ...R.named, amount: 20 }, { ...R.receipt, amount: -20 }], data => {
    data.plan.obligations.find(o => o.debtId === 'travelvisa').amount = 20.37;
  });
  assert.match(text(fractionalDue.page.blockHtml('credit')), /Minimum \$20\.37/);
  assert.match(text(fractionalDue.sheet('travelvisa')), /To the minimum \$20 .*Target \$20\.37/);
  assert.equal(fractionalDue.line('travelvisa').minimumCovered.value, false);
  // The detail labels belong only on the sheet.
  assert.doesNotMatch(text(mixed.page.blockHtml('credit')), /Spent this pay period|Paid this pay period|To the minimum/, 'the head and rows carry none of the sheet\'s words');
}

module.exports = { proveCardSheetOneList };
if (require.main === module) proveCardSheetOneList().catch(error => { console.error(error); process.exitCode = 1; });
