'use strict';
/* FL-C4 (Credit period): a delayed card feed reads exactly as BASE / FL-C did; FL-C2's amount-inference rule applies to current
 * feeds only. This test REPLACES the FL-C3 approach (a new reason plus an opened display fallback), which printed above BASE where
 * the feed's comparison gap withholds.
 *
 * Why. FL-C2 (Amendment L15 "Do not infer a destination from amount or date alone"; L9 "Show a dash when no amount is supported")
 * withholds the repayment of the purchases when a payment is known only by its amount. For a card whose own feed is behind (the
 * product's cardLagDays > 0, dated "Charges as of <day>") the page then lost the Paid-back side of the Stack row, header,
 * waterfall and sheet (a regression against BASE). A delayed feed is already dated, capped to estimated, and withheld by its own
 * rules (a row dated after the feed's sync stamp, a receipt not yet in the feed, ...). The smallest honest fix is that the
 * FL-C2 rule does not apply there: the delayed worlds read exactly as BASE / FL-C, every printed figure, including the
 * shapes where the feed's own comparison gap prints $0 / a dash. L75: "while anything is unsorted the figure can be low, never high."
 *
 * Invented world (test/fixtures/card-purchase-coverage-data 'backfill'): purchase 80.00 or 120.00, a Bills debit and a same-card
 * receipt of 50 / 80 / 100 / 120, card account synced 1 or 2 days before the page day (Sep 20). Timings: same day; debit a day
 * before its receipt; the purchase dated after the sync stamp (a comparison gap); the receipt dated after it. The expected figures
 * below ARE the BASE / FL-C reading of each shape (row paid/spent, sheet "Paid back / Still owing", waterfall Credit line),
 * recorded from the pre-FL-C2 code and fixed here as hand values; the test asserts nothing above them.
 *
 * Current feeds keep FL-C2: the same unnoted payment is a dash for the repayment of the purchases, no extra reason on it (so
 * provedZeroSpend, currentSubtotal and the head totals are as FL-C2 had them); a note naming the card or a confirmed purpose
 * still counts.
 *
 * Invented data only. `node test/test-fix-c4-delayed-feed-as-base.js`
 */
const assert = require('node:assert/strict');
const fixture = require('./fixtures/card-purchase-coverage-data');
const Live = require('../scripts/live-plan');
const { loadStackPage } = require('./lib/budget-page-harness');

const NOTE = 'card payment: Travel Visa ...9999', OTHER = 'card payment: TD Cash Back Visa ...8888';
const ASOF = '2026-09-20';
const text = html => String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const addDay = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// key: lag|purchase|payment|note|purpose|timing|payer -> [row [paid,spent], sheet 'Paid back X Still owing Y', waterfall Credit line]
const BASE_READING = {"1|80|50|none|none|same|bills":["[50,80]","$50 $30","Credit $50 / $80"],"1|80|50|none|none|next|bills":["[50,80]","$50 $30","Credit $50 / $80"],"1|80|50|none|none|purchase-after-stamp|bills":["[0,80]","— —","Credit $0 / $80"],"1|80|50|none|none|receipt-after-stamp|bills":["[0,80]","— —","Credit $0 / $80"],"1|80|50|none|purchases|same|bills":["[50,80]","$50 $30","Credit $50 / $80"],"1|80|50|card|none|same|bills":["[50,80]","$50 $30","Credit $50 / $80"],"1|80|50|card|none|next|bills":["[50,80]","$50 $30","Credit $50 / $80"],"1|80|50|card|purchases|same|bills":["[50,80]","$50 $30","Credit $50 / $80"],"1|80|80|none|none|same|bills":["[80,80]","$80 $0","Credit $80 / $80"],"1|80|80|none|none|next|bills":["[80,80]","$80 $0","Credit $80 / $80"],"1|80|80|none|none|purchase-after-stamp|bills":["[0,80]","— —","Credit $0 / $80"],"1|80|80|none|none|receipt-after-stamp|bills":["[0,80]","— —","Credit $0 / $80"],"1|80|80|none|purchases|same|bills":["[80,80]","$80 $0","Credit $80 / $80"],"1|80|80|card|none|same|bills":["[80,80]","$80 $0","Credit $80 / $80"],"1|80|80|card|none|next|bills":["[80,80]","$80 $0","Credit $80 / $80"],"1|80|80|card|purchases|same|bills":["[80,80]","$80 $0","Credit $80 / $80"],"1|80|100|none|none|same|bills":["[100,80]","$100 $0","Credit $100 / $80"],"1|80|100|none|none|next|bills":["[80,80]","$80 $0","Credit $80 / $80"],"1|80|100|none|none|purchase-after-stamp|bills":["[0,80]","— —","Credit $0 / $80"],"1|80|100|none|none|receipt-after-stamp|bills":["[100,80]","$100 $0","Credit $100 / $80"],"1|80|100|none|purchases|same|bills":["[80,80]","$80 $0","Credit $80 / $80"],"1|80|100|card|none|same|bills":["[100,80]","$100 $0","Credit $100 / $80"],"1|80|100|card|none|next|bills":["[80,80]","$80 $0","Credit $80 / $80"],"1|80|100|card|purchases|same|bills":["[80,80]","$80 $0","Credit $80 / $80"],"1|80|120|none|none|same|bills":["[120,80]","$120 $0","Credit $120 / $80"],"1|80|120|none|none|next|bills":["[80,80]","$80 $0","Credit $80 / $80"],"1|80|120|none|none|purchase-after-stamp|bills":["[0,80]","— —","Credit $0 / $80"],"1|80|120|none|none|receipt-after-stamp|bills":["[120,80]","$120 $0","Credit $120 / $80"],"1|80|120|none|purchases|same|bills":["[80,80]","$80 $0","Credit $80 / $80"],"1|80|120|card|none|same|bills":["[120,80]","$120 $0","Credit $120 / $80"],"1|80|120|card|none|next|bills":["[80,80]","$80 $0","Credit $80 / $80"],"1|80|120|card|purchases|same|bills":["[80,80]","$80 $0","Credit $80 / $80"],"1|120|50|none|none|same|bills":["[50,120]","$50 $70","Credit $50 / $120"],"1|120|50|none|none|next|bills":["[50,120]","$50 $70","Credit $50 / $120"],"1|120|50|none|none|purchase-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"],"1|120|50|none|none|receipt-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"],"1|120|80|none|none|same|bills":["[80,120]","$80 $40","Credit $80 / $120"],"1|120|80|none|none|next|bills":["[80,120]","$80 $40","Credit $80 / $120"],"1|120|80|none|none|purchase-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"],"1|120|80|none|none|receipt-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"],"1|120|100|none|none|same|bills":["[100,120]","$100 $20","Credit $100 / $120"],"1|120|100|none|none|next|bills":["[100,120]","$100 $20","Credit $100 / $120"],"1|120|100|none|none|purchase-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"],"1|120|100|none|none|receipt-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"],"1|120|120|none|none|same|bills":["[120,120]","$120 $0","Credit $120 / $120"],"1|120|120|none|none|next|bills":["[120,120]","$120 $0","Credit $120 / $120"],"1|120|120|none|none|purchase-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"],"1|120|120|none|none|receipt-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"],"2|80|50|none|none|same|bills":["[50,80]","$50 $30","Credit $50 / $80"],"2|80|50|none|none|next|bills":["[0,80]","— —","Credit $0 / $80"],"2|80|50|none|none|purchase-after-stamp|bills":["[0,80]","— —","Credit $0 / $80"],"2|80|50|none|none|receipt-after-stamp|bills":["[0,80]","— —","Credit $0 / $80"],"2|80|80|none|none|same|bills":["[80,80]","$80 $0","Credit $80 / $80"],"2|80|80|none|none|next|bills":["[0,80]","— —","Credit $0 / $80"],"2|80|80|none|none|purchase-after-stamp|bills":["[0,80]","— —","Credit $0 / $80"],"2|80|80|none|none|receipt-after-stamp|bills":["[0,80]","— —","Credit $0 / $80"],"2|80|100|none|none|same|bills":["[100,80]","$100 $0","Credit $100 / $80"],"2|80|100|none|none|next|bills":["[0,80]","— —","Credit $0 / $80"],"2|80|100|none|none|purchase-after-stamp|bills":["[0,80]","— —","Credit $0 / $80"],"2|80|100|none|none|receipt-after-stamp|bills":["[100,80]","$100 $0","Credit $100 / $80"],"2|80|120|none|none|same|bills":["[120,80]","$120 $0","Credit $120 / $80"],"2|80|120|none|none|next|bills":["[0,80]","— —","Credit $0 / $80"],"2|80|120|none|none|purchase-after-stamp|bills":["[0,80]","— —","Credit $0 / $80"],"2|80|120|none|none|receipt-after-stamp|bills":["[120,80]","$120 $0","Credit $120 / $80"],"2|120|50|none|none|same|bills":["[50,120]","$50 $70","Credit $50 / $120"],"2|120|50|none|none|next|bills":["[0,120]","— —","Credit $0 / $120"],"2|120|50|none|none|purchase-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"],"2|120|50|none|none|receipt-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"],"2|120|80|none|none|same|bills":["[80,120]","$80 $40","Credit $80 / $120"],"2|120|80|none|none|next|bills":["[0,120]","— —","Credit $0 / $120"],"2|120|80|none|none|purchase-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"],"2|120|80|none|none|receipt-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"],"2|120|100|none|none|same|bills":["[100,120]","$100 $20","Credit $100 / $120"],"2|120|100|none|none|next|bills":["[0,120]","— —","Credit $0 / $120"],"2|120|100|none|none|purchase-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"],"2|120|100|none|none|receipt-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"],"2|120|120|none|none|same|bills":["[120,120]","$120 $0","Credit $120 / $120"],"2|120|120|none|none|next|bills":["[0,120]","— —","Credit $0 / $120"],"2|120|120|none|none|purchase-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"],"2|120|120|none|none|receipt-after-stamp|bills":["[0,120]","— —","Credit $0 / $120"]};

async function read(key) {
  const [lagText, purchaseText, amtText, note, purpose, timing, payer] = key.split('|');
  const lag = +lagText, purchase = +purchaseText, amt = +amtText;
  const x = fixture('backfill');
  x.payload.transactions.slice(1).forEach(tx => { tx.category_name = 'Payment, Transfer'; tx.notes = null; });
  x.payload.transactions[2].payee = x.payload.transactions[2].original_name = 'PAYMENT - THANK YOU';
  x.payload.accounts.forEach(row => { row.last_fetch = ASOF + 'T17:00:00Z'; });
  const t = x.payload.transactions;
  const day = addDay(ASOF, -lag);
  t[0].amount = purchase; t[1].amount = amt; t[2].amount = -amt;
  const [pur, deb, rec] = t;
  if (note === 'card') deb.notes = NOTE;
  if (note === 'other') deb.notes = OTHER;
  x.payload.accounts[3].balance = 400 + purchase - (timing === 'no-receipt' ? 0 : amt);
  if (lag > 0) x.payload.accounts[3].last_fetch = day + 'T17:00:00Z';
  pur.date = day; deb.date = day; rec.date = day;
  if (timing === 'next') deb.date = addDay(day, -1);
  if (timing === 'purchase-after-stamp') pur.date = addDay(day, 1);
  if (timing === 'receipt-after-stamp') rec.date = addDay(day, 1);
  if (timing === 'no-receipt') t.splice(2, 1);
  if (!purchase) t.splice(0, 1);
  if (purpose === 'purchases') {
    const part = Math.min(amt, purchase);
    fixture.confirm(x, 'invented-purpose', 80002, 80003, [[80001, part]], amt - part, amt > part ? 'prior-debt' : null);
  }
  const page = await loadStackPage({ data: Live.fromObservation(x).data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
  const line = view.stackSummary.credit.lines.find(row => row.id === x.cardId);
  const sheet = text(page.sandbox.StackSheet.html(ctx, 'card:' + x.cardId));
  const paid = sheet.match(/Paid back (\S+) Still owing (\S+)/);
  return { view, line, row: JSON.stringify([line.creditRow.paid, line.creditRow.total]), sheetPaid: paid ? paid[1] + ' ' + paid[2] : '?',
    waterfall: (text(page.blockHtml('waterfall')).match(/Credit[^A-Z]{0,40}/) || [''])[0].trim().replace(/\s+/g, ' ') };
}

// RED on FL-C2 and on FL-C3, GREEN on FL-C4: every delayed shape prints what BASE / FL-C printed.
async function proveDelayedAsBase() {
  let checked = 0;
  for (const [key, [row, sheet, waterfall]] of Object.entries(BASE_READING)) {
    const r = await read(key);
    assert.ok(r.line.activityObservedAt, key + ': the card feed is delayed (dated)');
    assert.equal(r.row, row, key + ': the Stack row paid / spent is the BASE reading');
    assert.equal(r.sheetPaid, sheet, key + ': the sheet Paid back / Still owing is the BASE reading');
    assert.equal(r.waterfall, waterfall, key + ': the waterfall Credit line is the BASE reading');
    checked++;
  }
  assert.ok(checked >= 80, 'delayed shapes checked: ' + checked);
}

// CURRENT FEEDS keep FL-C2 (green before and after FL-C4; red only if FL-C3 style flags leak).
async function proveCurrentFeedsKeepFlC2() {
  for (const [amt, still] of [[50, 30], [80, 0], [100, 0]]) {
    const r = await read('0|80|' + amt + '|none|none|same|bills');
    assert.ok(!r.line.activityObservedAt, 'a current feed is not dated');
    assert.equal(r.line.currentPurchaseRepayment.amount, null, 'current feed, unnoted payment ' + amt + ': the repayment of the purchases is a dash (L15, L9)');
    assert.equal(JSON.stringify(r.line.currentPurchaseRepayment.reasons), JSON.stringify(['current-purchase-allocation-unavailable']),
      'no extra reason rides on the withheld repayment (provedZeroSpend and the head totals read reasons)');
    assert.equal(JSON.parse(r.row)[0], amt, 'current feed: the row still prints the posted payment');
    assert.match(r.sheetPaid, new RegExp('^\\$' + amt + ' \\$' + still + '$'));
  }
  for (const key of ['0|80|80|card|none|same|bills', '0|80|50|card|none|same|bills', '0|80|80|none|purchases|same|bills']) {
    const r = await read(key);
    assert.notEqual(r.line.currentPurchaseRepayment.amount, null, key + ': a note or a confirmed purpose still counts');
  }
  // no purchase on a current feed: dash (zero is not verified); the row's D-1a fallback is the accepted one
  const none = await read('0|0|80|none|none|same|bills');
  assert.equal(none.line.currentPurchaseRepayment.amount, null);
}

async function proveFixC4() { await proveDelayedAsBase(); await proveCurrentFeedsKeepFlC2(); }

module.exports = { proveFixC4, proveDelayedAsBase, proveCurrentFeedsKeepFlC2 };

if (require.main === module) {
  proveFixC4().then(() => console.log('PASS FL-C4 delayed card feeds read exactly as BASE; current feeds keep the FL-C2 dash'),
    error => { console.error(error); process.exitCode = 1; });
}
