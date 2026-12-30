'use strict';
/* A pay period that has ended and is not saved yet shows what each card bought, as on its last evening and as after the save (#2507).
 * Through the real refresh and the real page, in an invented household (test/lib/refresh-household), the period Sep 18 to Oct 1.
 * By hand: pay 2,400 and 700, bills 250, minimums 12, 10 and 60 paid, 820 groceries from the account.
 *   1. 80 bought on a card, 30 repaid:             row 30 / 80, sheet 80, 30, 50. Surplus 3,100 - 250 - 82 - 820 - 80 = 1,868.
 *   2. 41.11 and 23.22 bought, all repaid:         row 64.33 / 64.33, sheet 64.33, 64.33, 0. Surplus 1,948 - 64.33 = 1,883.67.
 *   3. 80 bought, repaid on Oct 2:                 row 0 / 80, sheet 80, 0, 80: that payment is the next period's.
 *   4. 80 bought, and 25 that is still pending at payday and posts on Oct 3: row 0 / 105 all along. Surplus 1,948 - 105 = 1,843.
 *   5. 80 bought, 20 proved returned by its shop: last active evening row/sheet 0 / 60; finished/saved row 0 / 80. Surplus 1,948 - 60 = 1,888 throughout.
 *   6. 80 bought, 40 sent without a card's name:  it may be this card's, so what is paid back and still owed are dashes. Surplus 1,828.
 * `node test/test-finished-period-card-purchases.js` */
const { test, before, after } = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity, cardsOf } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
driver.setMap(H.accountMap);
const P = '2026-09-18', P_END = '2026-10-01', NOTE = 'card payment: Travel Visa';
const row = (acct, date, cents, more = {}) => ({ acct, date, cents, from: at(date, 8), ...more });
const buy = (date, cents) => row('travelvisa', date, cents);
const repay = (date, cents) => [row('chequing-a', date, cents, { cat: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: NOTE }), row('travelvisa', date, -cents, { cat: 'Transfer', payee: 'PAYMENT - THANK YOU' })];
const POSTS = at('2026-10-03', 8);
const refresh = (session, rows, date, hour, save) => session.refresh(H.canonical(), H.iso(at(date, hour)), H.snapshot(rows, at(date, hour) - 60000), 'ok', save);
before(async () => { await driver.ready; await refresh(driver.session(), rowsFor({ rows: () => [] }), '2026-10-01', 9, false); }); // a process's first refresh has no bank reading
after(() => driver.close());

const text = html => stripMarkup(String(html || '')).replace(/\s+/g, ' ').trim();
async function shown(data) {
  const page = await loadStackPage({ data, periods: [] });
  page.selectPeriod(P);
  const ctx = page.context(), view = ctx.recommendation.payPeriodViews.find(item => item.start === P), sheet = text(page.sandbox.StackSheet.html(ctx, 'card:travelvisa'));
  return { saved: !!view.capturedClose, row: cardsOf(view).cards.travelvisa, surplus: view.stackSummary.surplus.amount,
    sheet: ['Spent', 'Paid back', 'Still owing'].map(name => (sheet.match(new RegExp(name + ' (\\S+)')) || [])[1]) };
}
const GROCERIES = row('chequing-b', '2026-09-25', 82000);
for (const [name, rows, pair, sheet, surplus] of [
  ['80 bought, 30 repaid', [buy('2026-09-22', 8000), ...repay('2026-09-25', 3000)], [30, 80], ['$80', '$30', '$50'], 1868],
  ['all of it repaid', [buy('2026-09-22', 4111), buy('2026-09-23', 2322), ...repay('2026-09-25', 6433)], [64.33, 64.33], ['$64.33', '$64.33', '$0.00'], 1883.67],
  ['repaid after the period', [buy('2026-09-22', 8000), ...repay('2026-10-02', 8000)], [0, 80], ['$80', '$0', '$80'], 1868],
  ['one still pending at payday', [buy('2026-09-22', 8000), { ...buy('2026-10-01', 2500), id: 9301, pending: true, plaid: 'P1', until: POSTS }, { ...buy('2026-10-01', 2500), id: 9301, plaid: 'S1', pplaid: 'P1', from: POSTS }],
    [0, 105], ['$105', '$0', '$105'], 1843],
  ['a refund', [buy('2026-09-22', 8000), buy('2026-09-26', -2000)], [0, 80], ['$80', '$0', '$80'], 1888],
  ['a payment without a card', [buy('2026-09-22', 8000), row('chequing-a', '2026-09-28', 4000, { cat: 'Transfer', payee: 'AB123 TFR-TO C/C' })], [0, 80], ['$80', '—', '—'], 1828],
]) {
  test(name, async () => {
    const all = rowsFor({ rows: () => [GROCERIES, ...rows] }), session = driver.session();
    for (const [date, hour, save] of [['2026-10-01', 20, false], ['2026-10-02', 12, false], ['2026-10-04', 12, false], ['2026-10-05', 12, true]]) {
      const x = await shown((await refresh(session, all, date, hour, save)).data);
      // The owner accepts the qualified net display only while this is the active period. Its
      // already-finished/saved purchase display, and the operating deduction throughout, stay as they were.
      const activeReturn = name === 'a refund' && date === P_END;
      assert.deepEqual({ row: x.row, surplus: x.surplus }, { row: activeReturn ? [0, 60] : pair, surplus }, date);
      assert.equal(x.saved, save, date);
      if (activeReturn) assert.deepEqual(x.sheet, ['$60', '$0', '$60'], date);
      else if (!save && date > P_END) assert.deepEqual(x.sheet, sheet, date);
    }
  });
}
