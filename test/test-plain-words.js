'use strict';
/* #2806 line 12: what the ledger gives no name reads in plain words, an asterisk stands for the unknown and nothing explains it. Forecast's own
 * labels stay, so a saved period speaks as today's does. Through the real refresh and the real page, in an invented household
 * (test/lib/refresh-household), every sheet of the running and of the finished period. `node test/test-plain-words.js` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
const D = require('../public/display-name');
driver.setMap(H.accountMap);
const OLD = /Unassigned|attributed|Card-side|card-side|BILLS ACCOUNT|Chequing A|Card transaction|No charges recorded/;
const text = html => stripMarkup(html).replace(/\s+/g, ' ').trim(), esc = value => value.replace(/&/g, '&amp;');

// The words themselves.
for (const [label, opts, hand] of [['Card payment', { paidTo: 'Travel & Visa' }, 'Payment to Travel &amp; Visa'], ['Card payment', {}, 'Card payment *'], ['Transfer', {}, 'Transfer *'],
  ['Transaction', {}, 'Unknown payment'], ['Transaction', { incoming: true }, 'Unknown deposit'], ['Unassigned cash debit', {}, 'Unknown payment'],
  ['Card transaction', {}, 'Unknown purchase'], ['Card transaction', { incoming: true }, 'Unknown credit']]) {
  assert.equal(D.wordsHtml(label, esc, opts).replace(/<[^>]*>/g, '').replace('\u00a0', ' '), hand, label);
}
for (const own of ['To Weekly', 'Income', 'E-transfer', 'Corner Grocer', 'TRANSFER 123', '']) assert.equal(D.wordsHtml(own, esc), null, 'printed as it is: ' + own);
const debit = { displayedPayee: 'Unassigned cash debit', reclassifiedCashDebit: true, amount: 5 };
assert.equal(D.purchaseHtml(debit, '', esc), 'Unknown payment');
assert.equal(D.purchaseHtml({ ...debit, originalMerchant: 'CORNER BOOKS 12' }, '', esc), 'CORNER BOOKS 12', 'the bank says what it was');
assert.equal(D.purchaseHtml({ ...debit, displayedNote: 'garden hose' }, '', esc), 'garden hose', 'the item comes first');
assert.equal(D.purchaseHtml({ displayedPayee: 'Card transaction', amount: 5, unnamed: true }, '', esc), 'Unknown purchase');
for (const payee of ['Card transaction', 'Unassigned cash debit', 'Transfer']) assert.equal(D.purchaseHtml({ displayedPayee: payee, amount: 5 }, '', esc), payee, 'a payee with that name keeps it');
assert.equal(D.payerWords('BILLS ACCOUNT (Chequing A)'), 'Bills account');
assert.equal(D.payerWords('BILLS ACCOUNT (Chequing A) funding; merchant payment via Tennis'), 'Bills account, through Tennis');
assert.equal(D.payerWords(null), '');

const row = (id, acct, day, cents, payee, more) => ({ id, acct, date: day, cents, cat: 'Transfer', payee, from: at(day, 8), ...more });
const ROWS = [row(9101, 'chequing-a', '2026-09-24', 4300, 'TV123 TFR-TO C/C', { notes: 'card payment: Travel Visa' }), row(9102, 'travelvisa', '2026-09-24', -4300, 'PAYMENT - THANK YOU'),
  row(9103, 'chequing-a', '2026-09-24', 6300, 'QW102 TFR-TO C/C'), row(9104, 'chequing-a', '2026-09-24', 5400, 'AB105 TFR-TO 6359999'),
  row(9105, 'travelvisa', '2026-09-23', 1200, 'Invented Grocer', { cat: 'Groceries' })];
const sheets = page => [...new Set([...['cards', 'credit', 'waterfall'].map(name => page.blockHtml(name)).join('').matchAll(/data-stack-sheet="([^"]+)"/g)].map(m => m[1]))];

// The Bills account list beside every card's own sheet: a payment names a card there exactly when that card lists the same
// payment and counts it.
async function both(list) {
  const session = driver.session(), rows = rowsFor({ rows: () => list.map(([amount, payee, notes, more], i) => row(9201 + i, 'chequing-a', '2026-09-24', amount * 100, payee, { notes, ...more })) });
  const snap = H.snapshot(rows, at('2026-09-25', 12) - 600000);
  snap.categories = [...snap.categories, { id: 900, name: 'Minimum payment - TD Cash Back Visa', is_income: false, exclude_from_totals: true, exclude_from_budget: true }];
  const { data } = await session.refresh(H.canonical(), H.iso(at('2026-09-25', 12)), snap, 'ok', false);
  const page = await loadStackPage({ data, periods: [] });
  page.selectPeriod('2026-09-18');
  const bills = [...page.blockHtml('cards').matchAll(/<li class="sc-row sc-acct[^>]*>.*?<b class="sc-n">(.*?)<\/b>.*?<span class="sc-a[^>]*>([^<]*)</g)].map(m => [text(m[1]).replace('\u00a0', ' '), m[2]]);
  const cards = sheets(page).filter(id => id.startsWith('card:')).map(id => text(page.sandbox.StackSheet.html(page.context(), id)));
  const credit = text(page.blockHtml('credit'));
  const lists = amount => cards.filter(sheet => new RegExp('Payment sent \\+\\$' + amount + '\\b').test(sheet))
    .concat([credit].filter(shown => shown.includes('Invented heloc $12,000 $' + amount + ' / '))); // the line of credit has no list: its row has the sum
  return list.map(([amount, , , more]) => {
    const [name] = bills.find(([, shown]) => shown === (amount < 0 ? '+$' + -amount : '$' + amount)), on = lists(Math.abs(amount));
    assert.ok(on.length <= 1, 'one card at most lists ' + amount);
    if (more?.guess) assert.ok(on.length === 1 && credit.includes('Invented travelvisa $900 $0 / $0'), 'the sheet lists it, the row does not count it: ' + credit);
    assert.equal(name.startsWith('Payment to '), on.length === 1 && !more?.guess, amount + ': ' + name + ' | ' + on.join(' | '));
    if (name.startsWith('Payment to ')) assert.ok(on[0].includes(name.slice('Payment to '.length)), name + ' | ' + on[0]);
    return name;
  });
}
const OUT = 'AA1 TFR-TO C/C', BACK = 'AA3 TFR-FR C/C', TRAVEL = 'card payment: Travel Visa';
const SAME = [
  ['a note for one card and a minimum category for another', [[111, OUT, TRAVEL, { raw: { category_id: 900 } }]], ['Card payment *']],
  ['a note with two cards', [[114, OUT, TRAVEL + '; card payment: MBNA']], ['Card payment *']],
  ['a guess by amount beside money that came back: Credit has a dash', [[112, OUT, TRAVEL + ' (by amount)'], [-113, BACK, TRAVEL]], ['Card payment *', 'Card payment *']],
  ['a guess by amount alone: listed on the card, not counted in its row', [[112, OUT, TRAVEL + ' (by amount)', { guess: true }]], ['Card payment *']],
  ['money back alone', [[-113, BACK, TRAVEL]], ['Card payment *']],
  ['a plain note, and the line of credit', [[115, OUT, TRAVEL], [119, OUT, 'card payment: HELOC']], ['Payment to Invented travelvisa', 'Payment to Invented heloc']],
  ['payees that are spelled like our own words', [[121, 'Transfer', null, { cat: 'Misc' }], [122, 'Card payment', null, { cat: 'Misc' }], [123, 'Transaction', null, { cat: 'Misc' }]], ['Transfer', 'Card payment', 'Transaction']],
];
(async () => {
  await driver.ready;
  const session = driver.session(), rows = rowsFor({ rows: () => ROWS });
  let read = 0;
  for (const [day, hour] of [['2026-09-22', 12], ['2026-09-25', 12], ['2026-10-03', 12]]) {
    const { data } = await session.refresh(H.canonical(), H.iso(at(day, hour)), H.snapshot(rows, at(day, hour) - 600000), 'ok', false);
    if (day === '2026-09-22') continue; // the first use loads every module
    const page = await loadStackPage({ data, periods: [] });
    for (const period of ['2026-09-18', '2026-10-02']) {
      if (!page.selectPeriod(period)) continue;
      const all = ['cards', 'credit', 'waterfall'].map(name => page.blockHtml(name)).concat(sheets(page).map(id => page.sandbox.StackSheet.html(page.context(), id) || ''));
      for (const html of all) { read++; assert.doesNotMatch(text(html), OLD, day + ' ' + period); }
      if (day !== '2026-09-25' || period !== '2026-09-18') continue;
      const names = [...page.blockHtml('cards').matchAll(/<li class="sc-row sc-acct[^>]*>.*?<b class="sc-n">(.*?)<\/b>.*?<span class="sc-a[^>]*>([^<]*)</g)].map(m => [text(m[1]).replace('\u00a0', ' '), m[2]]);
      const called = amount => names.filter(([, shown]) => shown === amount).map(([name]) => name);
      const credit = page.blockHtml('credit').match(/data-stack-sheet="card:travelvisa"[^]*?<b[^>]*>([^<]*)</)[1];
      assert.deepEqual([called('$43'), called('$63'), called('$54')], [['Payment to ' + credit], ['Card payment *'], ['Transfer *']]);
      assert.match(text(page.blockHtml('credit')), /Unknown card Sep 24 · Card payment\s\* \$63/);
      assert.match(text(page.sandbox.StackSheet.html(page.context(), 'card:mbna')), /Nothing yet|Payment sent/);
      const due = sheets(page).filter(id => id.startsWith('bill')).map(id => text(page.sandbox.StackSheet.html(page.context(), id) || ''));
      assert.ok(due.some(sheet => sheet.includes('Bills account')), 'a bill still due says who pays it');
    }
  }
  assert.ok(read > 40, 'the sheets were read: ' + read);
  for (const [name, list, hand] of SAME) assert.deepEqual(await both(list), hand, name);
  console.log('PASS plain words on ' + read + ' pieces of the page, and ' + SAME.length + ' households where the Bills list says what Credit says');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => driver.close());
