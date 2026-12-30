'use strict';
/* A purchase from Amazon or PayPal without an item has an asterisk behind the plain shop name (owner, Dale, #2739), the same in a
 * card's list as in the Budget list, pending and posted, and in the Budget list of the finished period. Through the real refresh and the real page,
 * in an invented household (test/lib/refresh-household). `node test/test-middleman-asterisk-on-card.js` */
const path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const { loadStackPage } = require('./lib/budget-page-harness');
const { MIDDLEMEN, checkMiddlemen } = require('./lib/middleman-lines');
driver.setMap(H.accountMap);
const P = '2026-09-18';

(async () => {
  await driver.ready;
  const posted = at('2026-09-24', 8), bought = MIDDLEMEN.flatMap(([payee, , notes], i) => { const row = { acct: 'travelvisa', date: '2026-09-23', cents: 1000 + 100 * i, payee, notes };
    return [{ ...row, id: 9100 + i, pending: true, plaid: 'P' + i, from: at('2026-09-23', 8), until: posted }, { ...row, id: 9100 + i, plaid: 'S' + i, pplaid: 'P' + i, from: posted }]; });
  const session = driver.session(), rows = rowsFor({ rows: () => bought });
  for (const [day, hour] of [['2026-09-22', 12], ['2026-09-23', 12], ['2026-09-25', 12], ['2026-10-02', 7.5]]) {
    const { data } = await session.refresh(H.canonical(), H.iso(at(day, hour)), H.snapshot(rows, at(day, hour) - 600000), 'ok', false);
    if (day === '2026-09-22') continue;
    const page = await loadStackPage({ data, periods: [] });
    page.selectPeriod(P);
    // Once the period is over the card's drawer lists no purchases, with or without this.
    for (const sheet of ['budget:groceries', ...(day < '2026-10-02' ? ['card:travelvisa'] : [])]) checkMiddlemen(page.sandbox.StackSheet.html(page.context(), sheet), day + ' ' + sheet);
  }
  console.log('PASS the asterisk in the card list and the Budget list');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => driver.close());
