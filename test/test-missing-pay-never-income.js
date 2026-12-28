'use strict';
/* A pay that never arrives is never income of a finished pay period, and a pay four days late is income once (issues 2498 and 2552).
 * The cure was in place without a test that follows it from the running page to the finished page and both saves: the one after a
 * refresh and the timed one, each into its own archive.
 *
 * Invented household (test/lib/refresh-household). Pay 2,400 every second Friday, a second income of 700 on the 21st, Budget 790,
 * groceries of 820 on Oct 9 and Oct 20. By hand:
 *   Oct 2 to 15: bills 70 + 85 = 155, mortgage 1,300, card minimums 25 + 20 + 15 = 60.
 *     The pay is expected, first days:  2,400 - 155 - 1,300 - 790 - 60 = 95.
 *     It did not come:                      0 - 155 - 1,300 - 790 - 60 = -2,305, and -2,335 once the 820 is spent. Income is a dash.
 *     It came on Oct 6, or on time:     2,400 - 155 - 1,300 - 820 - 60 = 65.
 *   Oct 16 to 29: 2,400 + 700 = 3,100, bill 45, minimums 12 + 10 + 60 = 82.
 *     3,100 - 45 - 790 - 82 = 2,183 on its first day, 2,153 once its 820 is spent. The late pay is not in it.
 * `node test/test-missing-pay-never-income.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity, reading } = require('./lib/refresh-household/scenario');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
// The timed save refuses a period whose income it doesn't know, whatever the figures say. Its record is read here before that, as built.
const History = require('../scripts/private-period-history'), capture = History.captureClosing;
let built = [];
History.captureClosing = (...args) => { const candidate = capture(...args); built.push(candidate.content); return candidate; };
// Every wrong figure of a run is named, so the page and each save are seen to fail on their own.
let wrong = [];
const same = (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}: ${JSON.stringify(got)}, by hand ${JSON.stringify(want)}`); };

const PERIOD = { start: '2026-10-02', end: '2026-10-15' }, NEXT = { start: '2026-10-16', end: '2026-10-29' }, MONTHS_LATER = '2027-02-20';
const groceries = date => ({ acct: 'chequing-b', date, cents: 82000, from: at(date, 8) });
// The pay of Oct 2 is taken out and put back on the day it came, in the bank's same words.
const world = came => rowsFor({ drop: e => e.econ?.id === 'payroll' && e.econ.due === H.day(PERIOD.start),
  rows: () => [groceries('2026-09-25'), groceries('2026-10-09'), groceries('2026-10-20'),
    ...(came ? [{ acct: 'chequing-a', date: came, cents: -240000, cat: 'Payroll', payee: 'Invented Employer', from: at(came, 5) }] : [])] });
const inputs = (rows, day, hour = 12) => [H.canonical(), H.iso(at(day, hour)), H.snapshot(rows, at(day, hour) - 600000)];
const closes = (s, period) => s.rows.map(row => JSON.parse(row.record).content)
  .filter(c => c.kind === 'closing' && c.period.start === period.start);
// Income and every figure of a saved record that could carry the pay on: the Surplus and the balance it is made from.
const money = close => [close.publication.incomeTotal ?? null, close.publication.closeStackSurplus?.amount ?? null, close.publication.balanceAfterDeductions ?? null];

// What the page prints of a period: Total income and Surplus. '' is a dash.
async function printed(data, start) {
  const page = await loadStackPage({ data, periods: [] });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectPeriod(start), start);
  const html = page.blockHtml('waterfall'), of = source => {
    const cell = html.match(new RegExp(`data-source="stackSummary\\.${source}"[^>]*>([^<]*)<`));
    assert.ok(cell, source + ' is on the page');
    return stripMarkup(cell[1]).replace(/\u2212/g, '-').replace(/[^\d.-]/g, '');
  };
  return [of('income\\.total\\.amount'), of('surplus\\.amount')];
}

// [name, the day the pay came, [day, [income, Surplus]] while the period runs, [income, Surplus] once it is finished]
const EXPECTED = ['2026-10-05', [2400, 95]];
const CASES = [
  ['never', null, [EXPECTED, ['2026-10-08', [null, -2305]], [PERIOD.end, [null, -2335]]], [null, -2335]],
  ['four days late', '2026-10-06', [EXPECTED, ['2026-10-08', [2400, 95]], [PERIOD.end, [2400, 65]]], [2400, 65]],
  ['on time', PERIOD.start, [EXPECTED, [PERIOD.end, [2400, 65]]], [2400, 65]],
];
const AFTER = [3100, 2153];

async function byRefresh(came, running, finished, restarts) {
  const s = driver.session(), rows = world(came);
  const look = async day => {
    if (restarts) s.restart();
    const { data } = await s.refresh(...inputs(rows, day)), r = reading(data, driver.advise(data));
    assert.equal(r.kept || r.blank, null, day + ': the page follows the bank');
    return { data, of: start => { const p = r.period(start); return [p.income, p.surplus]; } };
  };
  await look(PERIOD.start); // the archive opens in this period
  for (const [day, figures] of running) same(day + ' running page', (await look(day)).of(PERIOD.start), figures);
  for (const [day, next] of [[NEXT.start, [3100, 2183]], ['2026-10-19', [3100, 2183]], [NEXT.end, AFTER], ['2026-10-30', AFTER], [MONTHS_LATER, AFTER]]) {
    const x = await look(day);
    same(day + ' finished page', x.of(PERIOD.start), finished);
    same(day + ' the period after', x.of(NEXT.start), next);
    if (day !== NEXT.start) continue;
    const [income, surplus] = await printed(x.data, PERIOD.start), text = n => (n === null ? '' : String(n));
    same('printed Surplus, finished', surplus, text(finished[1]));
    // The late pay's own line, and with it the printed total, is still a dash while the payday it belongs to is unconfirmed (issue 2490).
    if (income !== '' || came === PERIOD.start) same('printed income, finished', income, text(finished[0]));
  }
  const saved = closes(s, PERIOD);
  assert.ok(saved.length, 'the finished period is in the archive');
  for (const close of saved) check('saved after a refresh', close, finished);
  same('saved after a refresh, the period after', money(closes(s, NEXT).at(-1)).slice(0, 2), AFTER);
}
// A record says what came or nothing, never the pay that was only expected. One without its pay is never final.
function check(what, close, [income, surplus]) {
  const [gotIncome, ...figures] = money(close);
  same(what + ', income', gotIncome, income);
  for (const figure of figures) if (figure !== null) same(what + ', Surplus', figure, surplus);
  if (income === null) same(what + ', final', close.closingState === 'complete-at-capture', false);
}
async function byTimer(came, finished) {
  const s = driver.session(), rows = world(came);
  await s.refresh(...inputs(rows, PERIOD.start), 'ok', false);
  await s.refresh(...inputs(rows, PERIOD.end), 'ok', false);
  for (const day of [NEXT.start, '2026-10-17', '2026-10-19']) {
    built = [];
    const answer = await s.timed(...inputs(rows, day, 13), PERIOD);
    if (answer === 'already-captured') continue;
    assert.equal(built.length, 1, day + ': the timer built the record');
    check(day + ' built by the timer', built[0], finished);
  }
  const saved = closes(s, PERIOD);
  // Without its pay the period waits, and nothing is written. It waits for a late one too (issue 2490).
  if (came !== null) for (const close of saved) check('saved by the timer', close, finished);
  if (came !== '2026-10-06') same('saved by the timer, records', saved.length, came === null ? 0 : 1);
}

(async () => {
  await driver.ready;
  await driver.session().refresh(...inputs(world(PERIOD.start), PERIOD.start)); // the first reading of a process loads modules and doesn't count
  const runs = CASES.flatMap(([name, came, running, finished]) => [
    [`${name}: the page and the save after a refresh`, () => byRefresh(came, running, finished, false)],
    ...(came === PERIOD.start ? [] : [[`${name}: the same with a restart before every reading`, () => byRefresh(came, running, finished, true)]]),
    [`${name}: the timed save`, () => byTimer(came, finished)],
  ]).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]));
  assert.ok(runs.length, 'no matching case');
  let failed = 0;
  for (const [name, run] of runs) {
    wrong = [];
    try { await run(); } catch (error) { wrong.push(error.message); }
    if (wrong.length) failed++;
    console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  the pay came ${name}${wrong.map(line => '\n        ' + line).join('')}`);
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
