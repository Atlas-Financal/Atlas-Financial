'use strict';
/* A card payment out of Bills that names no card counts once, right away, and blanks nothing (issues 2502 and 2552; OD-094).
 * It used to hold every card: no Spent, no paid back, no heading. The cure was in place without a test that follows such a payment from
 * the running page to the finished page and both saves: the one after a refresh and the timed one, each into its own archive.
 *
 * Invented household (test/lib/refresh-household), Oct 16 to 29: income 2,400 + 700 = 3,100, a bill of 45, Budget 790. Bought: 300 on the
 * Cash Back card, 200 on the MBNA card and 320 from the weekly account, all of it Budget spending: 820. Minimums: 12 on Triangle (Oct 20),
 * where nothing was bought, 10 on MBNA (Oct 24), inside the 200 bought there, and 60 on the line of credit. By hand:
 *   without the payment                3,100 - 45 - 820 - 12 - 60 = 2,163
 *   137 out of Bills, no card named    2,163 - 137 = 2,026
 *   two of them                        2,163 - 274 = 1,889
 *   its card named, by a note or by the card's own receipt: it pays back part of the 300, which the Budget holds already: 2,163
 * In Credit on Oct 19, before any minimum is paid: Spent 300 and 200, heading 500; paid back 137 in the heading and on no card. Once a note
 * names Cash Back the 137 stands there and the heading is still 137.
 *
 * Not here: a payment that is still pending (issue 2528), one from the weekly account (issue 2510), and one filed under a payment category
 * outside the totals, which the finished period takes off twice (issue 2586).
 * `node test/test-unnamed-card-payment-once.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity, reading } = require('./lib/refresh-household/scenario');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
// Every wrong figure of a run is named, so the page and each save are seen to fail on their own.
let wrong = [];
const same = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}: ${JSON.stringify(got)}, by hand ${JSON.stringify(want)}`); };

const PERIOD = { start: '2026-10-16', end: '2026-10-29' }, PAID = '2026-10-19', NAMED = '2026-10-27', NEXT_DAY = '2026-10-30', MONTHS_LATER = '2027-02-20';
const buy = (acct, date, dollars) => ({ acct, date, cents: dollars * 100, from: at(date, 8) });
const bought = [buy('chequing-b', '2026-09-25', 820), buy('chequing-b', '2026-10-09', 820),
  buy('cashback', '2026-10-17', 300), buy('mbna', '2026-10-18', 200), buy('chequing-b', PAID, 320)];
// The bank's words say that a card was paid, not which one.
const sent = more => ({ id: 9101, acct: 'chequing-a', date: PAID, cents: 13700, cat: 'Transfer', payee: 'ZZ321 TFR-TO C/C', from: at(PAID, 8), ...more });
const NOTE = { notes: 'card payment: TD Cash Back Visa' };
const receipt = { id: 9103, acct: 'cashback', date: PAID, cents: -13700, cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from: at(NAMED, 8) };

// [name, rows, what is unnamed on Oct 19, what is on Cash Back on Oct 19, Surplus on Oct 19, Surplus from Oct 27 on]
const CASES = [
  ['no payment', [], 0, 0, 2163, 2163],
  ['no card named', [sent()], 137, 0, 2026, 2026],
  ['two equal ones', [sent(), sent({ id: 9102, payee: 'ZZ322 TFR-TO C/C' })], 274, 0, 1889, 1889],
  ['its card named by a note', [sent(NOTE)], 0, 137, 2163, 2163],
  ['named by a note a week later', [sent({ until: at(NAMED, 8) }), sent({ ...NOTE, from: at(NAMED, 8) })], 137, 0, 2026, 2163],
  ['its receipt shows up a week later', [sent(), receipt], 137, 0, 2026, 2163],
];
const inputs = (rows, day, hour = 12) => [H.canonical(), H.iso(at(day, hour)), H.snapshot(rows, at(day, hour) - 600000)];
const closes = s => s.rows.map(row => JSON.parse(row.record).content).filter(c => c.kind === 'closing' && c.period.start === PERIOD.start);
const creditOf = advice => advice.payPeriodViews.find(v => v.start === PERIOD.start).stackSummary.credit;

// Oct 19: every card says what was bought on it, and the payment stands in the heading once, on a card only when that card is named.
function checkCredit(advice, unnamed, onCard) {
  const { lines, totals } = creditOf(advice), of = id => lines.find(line => line.id === id);
  for (const [id, spent, paid] of [['cashback', 300, onCard], ['mbna', 200, 0], ['travelvisa', 0, 0], ['triangle', 0, 0], ['tdcc', 0, 0]]) {
    const line = of(id);
    same(id + ', Spent and paid back', [line.spent.amount, line.paidBack.amount, line.currentPurchaseRepayment.amount], [spent, paid, paid]);
    same(id + ', held', line.cardActivityHold === true, false);
  }
  same('Credit heading, spent and paid back', [totals.currentSpent.amount, totals.combinedSpent.amount, totals.combinedRepaid.amount], [500, 500, unnamed + onCard]);
  // A payment whose card is not known pays nobody's minimum: 12 on Triangle and 10 on MBNA stay due.
  same('minimums covered', ['triangle', 'mbna'].map(id => of(id).minimumCovered.value), [false, false]);
}
async function printed(data) {
  const page = await loadStackPage({ data, periods: [] });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectPeriod(PERIOD.start), PERIOD.start);
  const cell = page.blockHtml('waterfall').match(/data-source="stackSummary\.surplus\.amount"[^>]*>([^<]*)</);
  assert.ok(cell, 'Surplus is on the page');
  return stripMarkup(cell[1]).replace(/\u2212/g, '-').replace(/[^\d.-]/g, '');
}
function checkSaved(s, surplus) {
  const saved = closes(s);
  assert.ok(saved.length, 'the finished period is saved');
  for (const { closingState, publication: p } of saved) {
    same('saved', [closingState, p.incomeTotal, p.closeStackSurplus?.amount, p.balanceAfterDeductions], ['complete-at-capture', 3100, surplus, surplus]);
  }
}
async function byRefresh([, own, unnamed, onCard, first, last], restarts) {
  const s = driver.session(), rows = rowsFor({ rows: () => [...bought, ...own] });
  const look = async day => {
    if (restarts) s.restart();
    const { data } = await s.refresh(...inputs(rows, day)), advice = driver.advise(data), r = reading(data, advice);
    assert.equal(r.kept || r.blank, null, day + ': the page follows the bank');
    return { data, advice, surplus: r.period(PERIOD.start).surplus };
  };
  await look(PERIOD.start); // the archive opens in this period
  const running = await look(PAID);
  same(PAID + ' running page', running.surplus, first);
  checkCredit(running.advice, unnamed, onCard);
  same('printed, running', await printed(running.data), String(first));
  same(PERIOD.end + ' running page', (await look(PERIOD.end)).surplus, last);
  for (const day of [NEXT_DAY, '2026-11-02', MONTHS_LATER]) {
    const x = await look(day);
    same(day + ' finished page', x.surplus, last);
    if (day === NEXT_DAY) same('printed, finished', await printed(x.data), String(last));
  }
  checkSaved(s, last);
}
async function byTimer([, own, , , , last]) {
  const s = driver.session(), rows = rowsFor({ rows: () => [...bought, ...own] });
  for (const day of [PERIOD.start, PERIOD.end]) await s.refresh(...inputs(rows, day), 'ok', false);
  await s.timed(...inputs(rows, NEXT_DAY, 13), PERIOD);
  checkSaved(s, last);
}

(async () => {
  await driver.ready;
  await driver.session().refresh(...inputs(rowsFor({ rows: () => bought }), PERIOD.start)); // the first reading of a process loads modules and doesn't count
  const runs = CASES.flatMap(one => [
    [`${one[0]}: the page and the save after a refresh`, () => byRefresh(one, false)],
    ...(one[0] === 'no card named' ? [[`${one[0]}: the same with a restart before every reading`, () => byRefresh(one, true)]] : []),
    [`${one[0]}: the timed save`, () => byTimer(one)],
  ]).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]));
  assert.ok(runs.length, 'no matching case');
  let failed = 0;
  for (const [name, run] of runs) {
    wrong = [];
    try { await run(); } catch (error) { wrong.push(error.message); }
    if (wrong.length) failed++;
    console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${name}${wrong.map(line => '\n        ' + line).join('')}`);
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
