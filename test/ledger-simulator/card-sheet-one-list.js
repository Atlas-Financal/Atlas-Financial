'use strict';

// The card sheet: three rows (Spent, Paid back, Still owing; a ruling of 2026-12-21 keeps this shorter layout), then one Transactions
// list, newest day first (rule R10b), with no tick, no Target row and no card-side evidence section. Invented cards only, served through the real page (the credit-card-activity world).
// Independent expectation, by hand: the world's rows are a 43 payment on Aug 18, a 41 purchase and a 7 interest charge on Aug 20; the
// card's minimum is 20; and a pending 5 cafe purchase, so Spent is 53 (41 + 7 + 5), the one posted payment is 43 and 10 is
// still owing. A pending payment is never in the posted total and is never printed as paid back.
const assert = require('node:assert/strict');
const { render, rows: R } = require('./credit-card-activity');

const text = html => html.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

async function proveCardSheetOneList() {
  const cafe = { ...R.purchase, id: 'pending-cafe', pending: true, displayedPayee: 'Invented cafe', amount: 5 };
  const mixed = await render([R.named, R.receipt, R.purchase, R.interest, cafe]);
  const sheet = mixed.sheet('travelvisa'), words = text(sheet);
  // The owner's rows, each Forecast's published figure.
  assert.match(words, /^Credit Travel (?:Minimum due [A-Z][a-z]{2} \d{1,2} )?Spent \$53 Paid back \$43 Still owing \$10 Transactions /, 'the three rows, in order, and nothing else above the list: ' + words);
  assert.doesNotMatch(words, /New charges|Charges out|Payments in|Card-side|Confirmed payment sent|To the minimum|this pay period|✓/, 'none of the old sections or words remain');
  assert.equal(mixed.line('travelvisa').postedPaymentSent.amount, 43, 'Paid this pay period is the posted paying-side total, unchanged');
  // ONE list, in date order; on the same day a posted row comes before a pending one.
  assert.equal((sheet.match(/stack-sheet-txh/g) || []).length, 1, 'one Transactions heading, no Charges out / Payments in sections');
  const listed = (sheet.match(/<li[\s\S]*?<\/li>/g) || []).map(text);
  const at = label => listed.findIndex(row => row.includes(label));
  assert.equal(listed.length, 4, 'every row once: ' + listed.join(' | '));
  assert.equal(at('Payment sent'), 3, 'the Aug 18 payment is last, the newest day being first: ' + listed.join(' | '));
  assert.ok(at('Invented market') >= 0 && at('Interest charge') >= 0, 'the two Aug 20 posted charges come before it');
  assert.ok(at('Invented cafe') > at('Invented market') && at('Invented cafe') > at('Interest charge'), 'a pending row follows the posted rows of its day');
  assert.match(listed[at('Payment sent')], /\+\$43/, 'a payment keeps its plus sign');
  assert.ok(/is-pending/.test((sheet.match(/<li[^>]*is-pending[^>]*>[\s\S]*?Invented cafe/) || [''])[0]), 'the pending row keeps its mark');

  // A pending payment that names the card is not in the POSTED total (postedPaymentSent stays unpublished), but it counts at once as paid back (OD-089,
  // 641a0317c). By hand: Spent 41; the pending 43 payment counts as paid; still owing max(0, 41 - 43) = 0, never a dash and never settled-with-a-tick.
  const pendingPay = await render([{ ...R.named, pending: true }, R.purchase]);
  const pendingSheet = pendingPay.sheet('travelvisa');
  assert.equal(pendingPay.line('travelvisa').postedPaymentSent, undefined, 'a pending payment publishes no posted total');
  assert.match(text(pendingSheet), / Spent \$41 Paid back \$43 Still owing \$0 Transactions /, 'the pending 43 payment counts as paid back at once (OD-089) and 41 - 43 leaves $0 owing');
  assert.doesNotMatch(text(pendingSheet), /✓/, 'a pending payment earns no tick');

  // No Target row, also where the card's minimum (20) is more than its spending (7): the 43 payment settles both. Interest only is
  // no purchase, so the 43 sent stays the paid figure after the card's receipt, as before it (OD-043).
  const small = await render([R.named, R.receipt, R.interest]);
  assert.match(text(small.sheet('travelvisa')), / Travel (?:Minimum due [A-Z][a-z]{2} \d{1,2} )?Spent \$7 Paid back \$43 Still owing \$0 Transactions /, 'spending above, no Target row');

  // The head and the card row are unchanged: the new words live only in the sheet.
  assert.doesNotMatch(text(mixed.page.blockHtml('credit')), /Paid this pay period|To the minimum|Still owing/, 'the head and rows carry none of the sheet\'s words');
}

module.exports = { proveCardSheetOneList };
if (require.main === module) proveCardSheetOneList().catch(error => { console.error(error); process.exitCode = 1; });
