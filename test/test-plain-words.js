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
assert.equal(D.purchaseHtml({ displayedPayee: 'Unassigned cash debit', originalMerchant: 'CORNER BOOKS 12', amount: 5 }, '', esc), 'CORNER BOOKS 12', 'the bank says what it was');
assert.equal(D.purchaseHtml({ displayedPayee: 'Unassigned cash debit', displayedNote: 'garden hose', amount: 5 }, '', esc), 'garden hose', 'the item comes first');
assert.equal(D.payerWords('BILLS ACCOUNT (Chequing A)'), 'Bills account');
assert.equal(D.payerWords('BILLS ACCOUNT (Chequing A) funding; merchant payment via Tennis'), 'Bills account, through Tennis');
assert.equal(D.payerWords(null), '');

const row = (id, acct, day, cents, payee, more) => ({ id, acct, date: day, cents, cat: 'Transfer', payee, from: at(day, 8), ...more });
const ROWS = [row(9101, 'chequing-a', '2026-09-24', 4300, 'TV123 TFR-TO C/C', { notes: 'card payment: Travel Visa' }), row(9102, 'travelvisa', '2026-09-24', -4300, 'PAYMENT - THANK YOU'),
  row(9103, 'chequing-a', '2026-09-24', 6300, 'QW102 TFR-TO C/C'), row(9104, 'chequing-a', '2026-09-24', 5400, 'AB105 TFR-TO 6359999'),
  row(9105, 'travelvisa', '2026-09-23', 1200, 'Invented Grocer', { cat: 'Groceries' })];
const sheets = page => [...new Set([...['cards', 'credit', 'waterfall'].map(name => page.blockHtml(name)).join('').matchAll(/data-stack-sheet="([^"]+)"/g)].map(m => m[1]))];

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
      const credit = driver.advise(data).payPeriodViews.find(view => view.start === period).stackSummary.credit.lines.find(line => line.id === 'travelvisa').label;
      assert.deepEqual([called('$43'), called('$63'), called('$54')], [['Payment to ' + credit], ['Card payment *'], ['Transfer *']]);
      assert.match(text(page.blockHtml('credit')), /Unknown card Sep 24 · Card payment\s\* \$63/);
      assert.match(text(page.sandbox.StackSheet.html(page.context(), 'card:mbna')), /Nothing yet|Payment sent/);
      const due = sheets(page).filter(id => id.startsWith('bill')).map(id => text(page.sandbox.StackSheet.html(page.context(), id) || ''));
      assert.ok(due.some(sheet => sheet.includes('Bills account')), 'a bill still due says who pays it');
    }
  }
  assert.ok(read > 40, 'the sheets were read: ' + read);
  console.log('PASS plain words on ' + read + ' pieces of the page');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => driver.close());
