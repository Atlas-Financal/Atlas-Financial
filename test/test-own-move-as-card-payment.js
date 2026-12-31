'use strict';
/* A move of own money out of Bills that the ledger files as "Credit Card Payment" comes off once, also after the period has ended (#2786). In the
 * finished period it was both among the card payments without a card and in the held posted cash, and it was saved that way.
 * Real refresh, a restart, both savers, the page; an archive in memory only; an invented household (test/lib/refresh-household).
 * By hand, September 18 to October 1: pay 3,100, bills 250, minimums 82, groceries 820.   3,100 - 250 - 82 - 820 = 1,948.
 *   19 that left Bills:                      1,929, running, finished, after a restart, saved by the refresh and by the timer.
 *   such a move and a card payment of 19 without a card's name: two payments, 1,910.      Two moves of 19: 1,910.      A move of 19 and one of 30.40: 1,898.60.
 * `node test/test-own-move-as-card-payment.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission'); // loaded before the first reading, as in a server that has been running
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const { loadStackPage } = require('./lib/budget-page-harness');
driver.setMap(H.accountMap);

const P = { start: '2026-09-18', end: '2026-10-01' }, CARD = 'Credit Card Payment';
const row = (acct, date, cents, payee, cat, more) => ({ acct, date, cents, payee, cat, from: at(date, 8), ...more });
const out = (cents = 1900, more = {}) => row('chequing-a', '2026-09-28', cents, `QW${100 + cents % 97} TFR-TO 7000003`, CARD, more);
const into = (date, cat = 'Transfer') => row('savings', date, -1900, `QW${100 + 1900 % 97} TFR-FR 7000001`, cat);
const nameless = () => row('chequing-a', '2026-09-28', 1900, 'AB123 TFR-TO C/C', CARD);
const CASES = [ // name, rows, by hand
  ['both sides filed Credit Card Payment with exact same-day internal reference', [out(), into('2026-09-28', CARD)], 1929],
  ['wrong bank reference', [out(), { ...into('2026-09-28',CARD), payee: 'QZ777 TFR-FR 7000001' }], null],
  ['duplicate receiving receipt', [out(), into('2026-09-28',CARD), into('2026-09-28',CARD)], null],
  ['same reference on another day', [out(), into('2026-09-28',CARD), into('2026-09-29',CARD)], null],
  ['nothing moved', [], 1948],
  ['the move, its other side filed Transfer', [out(), into('2026-09-28')], 1929],
  ['its other side a day later', [out(), into('2026-09-29')], 1929],
  ['its other side not in the read', [out()], 1929],
  ['two moves', [out(), out(1900, { payee: 'QX555 TFR-TO 7000003' })], 1910],
  ['two moves of different size', [out(), out(3040)], 1898.60],
  ['beside a card payment without a card', [out(), nameless()], 1910],
  ['on the last day', [out(1900, { date: P.end, from: at(P.end, 8) })], 1929],
  // As before:
  ['the same move filed Transfer', [{ ...out(), cat: 'Transfer' }], 1929],
  ['a card payment without a card', [nameless()], 1929],
  ['an e-transfer filed as a card payment', [row('chequing-a', '2026-09-28', 1900, 'SEND E-TFR ***A1b', CARD)], 1929],
  ['to the line of credit', [row('chequing-a', '2026-09-28', 1900, 'QW101 TFR-TO 7000009', CARD), row('heloc', '2026-09-28', -1900, 'QW101 TFR-FR 7000001', 'Transfer')], 1929],
  ['after the period', [out(1900, { date: '2026-10-02', from: at('2026-10-02', 8) })], 1948],
];
// [running, finished, after a restart, on the page, the refresh's close, the timer's close]
async function play(extra) {
  const rows = rowsFor({ rows: () => [row('chequing-b', '2026-09-25', 82000, 'Invented Grocer', 'Groceries'), ...extra] }), page = driver.session(), timer = driver.session();
  const step = (day, hour) => [H.canonical(), H.iso(at(day, hour)), H.snapshot(rows, at(day, hour) - 60000)];
  const surplus = data => driver.advise(data).payPeriodViews.find(view => view.start === P.start).stackSummary.surplus.amount;
  const closes = session => session.rows.map(item => JSON.parse(item.record).content).filter(item => item.kind === 'closing' && item.period.start === P.start)
    .map(item => item.publication.closeStackSurplus?.amount ?? null);
  const running = await page.refresh(...step(P.end, 20), 'ok', false), finished = await page.refresh(...step('2026-10-03', 9), 'ok', false);
  page.restart();
  const again = await page.refresh(...step('2026-10-03', 12), 'ok', false), shown = await loadStackPage({ data: again.data, periods: [] });
  const printed = shown.context().recommendation.payPeriodViews.find(view => view.start === P.start).stackSummary.surplus.amount;
  await page.refresh(...step('2026-10-03', 15));
  await timer.refresh(...step(P.end, 20), 'ok', false);
  await timer.timed(...step('2026-10-03', 9), P);
  return [surplus(running.data), surplus(finished.data), surplus(again.data), printed, ...closes(page), ...closes(timer)];
}

(async () => {
  await driver.ready;
  const log = console.log, err = console.error; console.log = console.error = () => {};
  await driver.session().refresh(H.canonical(), H.iso(at('2026-09-30', 10)), H.snapshot(rowsFor({ rows: () => [] }), at('2026-09-30', 9)), 'ok', false); // a process's first refresh has no reading
  let failed = 0;
  for (const [name, extra, hand] of CASES.filter(([name]) => !process.argv[2] || name.includes(process.argv[2]))) {
    let got;
    try { got = await play(extra); assert.deepEqual(got, hand === null ? Array(4).fill(null) : Array(6).fill(hand)); log(`ok - ${name}: ${hand}`); }
    catch (error) { failed++; log(`NOT OK - ${name}: by hand ${hand}, got ${JSON.stringify(got ?? error.message)}`); }
  }
  console.log = log; console.error = err;
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { process.stderr.write(error.stack + '\n'); process.exit(1); });
