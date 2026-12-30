'use strict';
/* A saved pay period does not move on the page when the late rest of a bill was paid in it, and that rest counts once.
 * The close knows the periods saved before it and counts the rest as Other spending (withLateBillRest). What the server later reads of the
 * finished period has no saved periods: there the payment belongs to its bill. The page took that for a correction and gave the rest back.
 *
 * The invented household of test/lib/refresh-household, by hand. Hydro is due October 1; 90 of it is paid then, a rest of 17 later.
 *   September 18 to October 1: 2,400 + 700 - gym 45 - insurance 95 - hydro 90 - minimums 12, 10 and 60 = 2,788.
 *   October 2 to 15: 2,400 - mortgage 1,300 - phone 70 - internet 85 - minimums 25, 20 and 15 = 885, less the rest of 17 = 868.
 * A purchase of 20 on October 14 that the ledger shows on October 17 comes off once more: 20 less.
 * Real refresh, real savers, both ways to save. `node test/test-late-bill-rest-after-save.js [case]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity, reading } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const HYDRO = 'Invented Hydro Co', NOTE = { notes: 'bill paid: ' + HYDRO }, FIRST = '2026-09-18', NEXT = '2026-10-02';
const pay = (id, day, cents, more) => ({ id, acct: 'chequing-a', date: day, cents, cat: 'Utilities', payee: HYDRO, from: at(day, 8), ...NOTE, ...more });
const large = pay(9101, '2026-10-01', 9000), shop = { id: 9150, acct: 'travelvisa', date: '2026-10-14', cents: 2000, cat: 'Groceries', payee: 'Invented Grocer', from: at('2026-10-17', 8) };
const named = pay(9102, '2026-10-05', 1700), plain = { payee: 'HYD 0012', notes: null };
const CASES = {
  'the rest names its bill': [[named], 2788, 868],
  'the rest names no bill': [[pay(9102, '2026-10-05', 1700, plain)], 2788, 868],
  'the rest names its bill only after the save': [[pay(9102, '2026-10-05', 1700, { ...plain, until: at('2026-10-16', 14) }), { ...named, from: at('2026-10-16', 14) }], 2788, 868],
  'the rest is there before the first period is saved': [[pay(9102, '2026-10-02', 1700)], 2771, 885],
  'the rest reaches the ledger only after the second save': [[pay(9102, '2026-10-15', 1700, { from: at('2026-10-16', 14) })], 2788, 868, 885],
  'no rest': [[], 2788, 885],
};
async function play(rest, timer) {
  const drop = event => event.rows?.some(row => row.payee === HYDRO && row.date >= '2026-09-28' && row.date <= '2026-10-04');
  const rows = rowsFor({ drop, rows: () => [large, shop, ...rest] }), session = driver.session(), feed = (day, hour) => [H.canonical(), H.iso(at(day, hour)), H.snapshot(rows, at(day, hour) - 600000)];
  const shown = [];
  const look = async (day, hour) => { const { data } = await session.refresh(...feed(day, hour), 'ok'), said = reading(data, driver.advise(data)); shown.push([FIRST, NEXT].map(start => said.period(start).surplus)); };
  await look('2026-10-01', 20);
  await look('2026-10-02', 12);
  // The timer saves with a reading of its own, before anybody opens the page.
  if (timer) await session.timed(...feed('2026-10-16', 9), { start: NEXT, end: '2026-10-15' });
  await look('2026-10-16', 12);
  await look('2026-10-16', 18);
  session.restart();
  await look('2026-10-17', 12);
  const record = session.rows.map(row => JSON.parse(row.record).content).filter(content => content.kind === 'closing' && content.period.start === NEXT);
  assert.equal(record.length, 1, 'saved once');
  return { saved: record[0].publication.closeStackSurplus.amount, shown: shown.slice(2) };
}
(async () => {
  await driver.ready;
  let failed = 0;
  for (const [name, [rest, first, next, saved = next]] of Object.entries(CASES)) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    for (const timer of [false, true]) {
      try {
        const got = await play(rest, timer);
        assert.deepEqual(got, { saved, shown: [[first, saved], [first, next], [first, next - 20]] });
        console.log('  PASS  ' + name + (timer ? ', saved by the timer' : ', saved by a refresh'));
      } catch (error) { failed++; console.log('  FAIL  ' + name + (timer ? ', saved by the timer' : ', saved by a refresh') + ': ' + error.message.replace(/\s+/g, ' ')); }
    }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
