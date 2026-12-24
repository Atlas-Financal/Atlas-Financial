'use strict';
/* When the bank's last reading is two or more days old, the page is worked out again from that reading. The finished periods keep their
 * Credit figures on it: they are the last whole reading's, that day, the days after, and after a new server starts.
 * Through the real refresh, its save and the picture a server keeps, in an invented household (test/lib/refresh-household).
 * By hand, the period Sep 18 to Oct 1. Travel Visa: 80 bought, nothing paid, no minimum in it: 0 of 80. Triangle, MBNA and the HELOC:
 * their minimums, 12, 10 and 60, all paid. The others: nothing. Surplus: pay 3,100, bills 250, minimums 82, spent 820 + 80: 1,868. */
const assert = require('node:assert/strict'), http = require('node:http'), path = require('node:path');
const { H, at, rowsFor, identity, reading } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const Cards = require('../public/forecast-card-period');

const P = '2026-09-18', HAND = { travelvisa: [0, 80], cashback: [0, 0], tdcc: [0, 0], triangle: [12, 12], mbna: [10, 10], heloc: [60, 60] };
const bought = [{ acct: 'chequing-b', date: '2026-09-25', cents: 82000, from: at('2026-09-25', 8) },
  { acct: 'travelvisa', date: '2026-09-26', cents: 8000, from: at('2026-09-26', 8) }];
// The bank's last reading is Oct 3, 13:00. On Oct 4 that is one day old, on Oct 5 two.
const BANK = ['2026-10-03', 13], GOOD = [['2026-10-02', 7.5], ['2026-10-03', 12], ['2026-10-04', 12, BANK]];

// Another household's answer: the provider names another account. The page is asked for with the same settings.
let account = 424242;
const end = http.ServerResponse.prototype.end;
http.ServerResponse.prototype.end = function (body, ...rest) {
  return end.call(this, typeof body === 'string' ? body.replace('"account_id":424242', '"account_id":' + account) : body, ...rest);
};

// A read: [date, hour, the bank's last reading, what happens before it].
async function play(reads, more = [], old = BANK[0]) {
  const shared = { rows: [], picture: null }, session = driver.session(shared), rows = rowsFor({ rows: () => [...bought, ...more] }), out = [];
  driver.setMap(H.accountMap); account = 424242;
  for (const [date, hour, bank, before] of reads) {
    if (before === 'new server') session.restart();
    else if (before) before();
    const { data, check } = await session.refresh(H.canonical(), H.iso(at(date, hour)), H.snapshot(rows, bank ? at(...bank) : at(date, hour) - 600000));
    const advice = driver.advise(data), view = advice.payPeriodViews.find(row => row.start === P), shown = reading(data, advice);
    const lines = view && Cards.creditDisplayView(view)?.stackSummary?.credit?.lines || [];
    out.push({ at: date + ' ' + hour, dated: check?.qualified === false && shown.kept === old, blank: shown.blank, surplus: shown.period(P)?.surplus, saved: shown.period(P)?.saved,
      credit: Object.fromEntries(lines.map(line => [line.id, [line.creditRow?.paid ?? null, line.creditRow?.total ?? null]])),
      known: data.liveOverlay?.closedPeriods, picture: shared.picture?.record });
  }
  return out;
}
const dated = row => assert.deepEqual([row.dated, row.blank], [true, null], row.at + ': a page of the bank\'s last reading, not today\'s and not blank');
const shows = (row, hand = HAND, surplus = 1868) => assert.deepEqual([row.credit, row.surplus], [hand, surplus], row.at);
const refs = known => (known?.reads || []).flatMap(row => row.list).filter(read => read.ledger).length;

const tests = {
  async 'the Credit figures stay: that day, the next, and after a new server starts'() {
    const r = await play([...GOOD, ['2026-10-05', 12, BANK], ['2026-10-06', 12, BANK], ['2026-10-06', 13, BANK, 'new server'], ['2026-10-07', 12, BANK]]);
    for (const row of r.slice(1, 3)) { assert.equal(row.dated, false, row.at); shows(row); }
    for (const row of r.slice(3)) { dated(row); shows(row); }
  },
  async 'the page gets no purchase references with them, and the kept picture is not written again'() {
    const r = await play([...GOOD, ['2026-10-05', 12, BANK], ['2026-10-06', 12, BANK]]);
    assert.ok(refs(r[2].known) > 0, 'a page of today has them');
    for (const row of r.slice(3)) { dated(row); assert.equal(refs(row.known), 0, row.at); assert.equal(row.picture, r[2].picture, row.at); }
  },
  async 'a newer whole reading replaces them'() {
    // 20 more on the Travel Visa for Sep 30, seen on Oct 7: 0 of 100, and 1,848.
    const last = ['2026-10-07', 13], more = [{ acct: 'travelvisa', date: '2026-09-30', cents: 2000, from: at('2026-10-07', 8) }];
    const r = await play([...GOOD, ['2026-10-05', 12, BANK], ['2026-10-07', 12], ['2026-10-08', 12, last], ['2026-10-09', 12, last], ['2026-10-10', 12, last]], more);
    dated(r[3]); shows(r[3]);
    for (const row of r.slice(4)) shows(row, { ...HAND, travelvisa: [0, 100] }, 1848);
  },
  async 'a purchase that arrives after the period was saved stays in its Surplus'() {
    // Saved on Oct 5 at 1,868. 24.60 of groceries dated Sep 30 is first seen on Oct 9: 820 + 80 + 24.60 spent, and 1,843.40. The bank's
    // last reading stays Oct 9, so Oct 10 is one day old, Oct 11 two; Oct 12 is after a new server starts.
    const last = ['2026-10-09', 13], more = [{ acct: 'chequing-b', date: '2026-09-30', cents: 2460, from: at('2026-10-09', 8) }];
    const r = await play([...GOOD.slice(0, 2), ['2026-10-05', 12], ['2026-10-09', 12], ['2026-10-10', 12, last], ['2026-10-11', 12, last],
      ['2026-10-12', 12, last, 'new server'], ['2026-10-13', 12, last]], more, last[0]);
    assert.equal(r[2].saved, true, 'the period is saved before the purchase arrives'); shows(r[2]);
    assert.deepEqual(r.slice(3).map(row => row.surplus), [1843.4, 1843.4, 1843.4, 1843.4, 1843.4], 'one Surplus from Oct 9 on');
    for (const row of r.slice(3)) shows(row, HAND, 1843.4);
    for (const row of r.slice(5)) dated(row);
  },
  async 'what a dated page is told of finished periods never raises their Surplus'() {
    // 10.00 back, dated Sep 30, first read on Oct 9: 1,878 while that reading is whole. A dated page never shows more than the saved 1,868,
    // of that reading (10.00 low) or of the one of Oct 12, which no longer has the refund and is first seen two days later.
    const first = ['2026-10-09', 13], next = ['2026-10-12', 15];
    const back = [{ acct: 'chequing-b', date: '2026-09-30', cents: -1000, from: at('2026-10-09', 8), until: at('2026-10-12', 14) }];
    const r = await play([...GOOD.slice(0, 2), ['2026-10-05', 12], ['2026-10-09', 12], ['2026-10-10', 12, first], ['2026-10-11', 12, first],
      ['2026-10-12', 12, first, 'new server'], ['2026-10-14', 16, next], ['2026-10-15', 12, next], ['2026-10-16', 12, next, 'new server']], back, next[0]);
    assert.equal(r[2].saved, true, 'the period is saved before the refund arrives'); shows(r[2]);
    assert.deepEqual(r.slice(3, 7).map(row => [row.dated, row.surplus]), [[false, 1878], [false, 1878], [false, 1868], [false, 1868]], 'the reading that has it');
    assert.deepEqual(r.slice(7).map(row => [row.dated, row.surplus]), [[true, 1868], [true, 1868], [true, 1868]], 'the newer one');
  },
  async 'they never go to another household, nor on under other account settings'() {
    const settings = structuredClone(H.accountMap); settings.savingsLinks.links.pop();
    for (const change of [() => { account = 535353; }, () => driver.setMap(settings)]) {
      const r = await play([...GOOD, ['2026-10-05', 12, BANK], ['2026-10-06', 12, BANK, change]]);
      shows(r[3]);
      dated(r[4]);
      assert.equal(r[4].known, undefined);
    }
  },
};
(async () => {
  await driver.ready;
  await play([GOOD[0]]); // first use loads every module, and may be too slow to save
  let failed = 0;
  for (const [name, run] of Object.entries(tests)) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    try { await run(); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + '\n' + (error.stack || error)); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})();
