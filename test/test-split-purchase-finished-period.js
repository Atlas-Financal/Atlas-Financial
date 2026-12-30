'use strict';
/* #2801. A purchase of the finished pay period is split in Lunch Money, or the split is undone: the saved record stays, the finished period
 * shows the same money once, the current period goes on, and a close that is due does not wait for the row that was split.
 * Through the real refresh path and the real save, reading after reading, in an invented household (test/lib/refresh-household).
 * By hand, the period Sep 18 to Oct 1: pay 3,100, bills 250, minimums 82, groceries 820 and one purchase of 60.
 *   3,100 - 250 - 82 - 880 = 1,888 with 880 spent, before the split and after it: groceries 820 + 60, then 820 + 30 and fuel 30.
 *   a purchase of 80 seen late, on Oct 3: 1,888 - 80 = 1,808 with 960 spent, before its split and after it. */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity, reading } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const P = '2026-09-18', cents = value => (Number.isFinite(value) ? Math.round(value * 100) / 100 : null);

async function play(rows, reads) {
  const all = rowsFor({ rows: () => [{ acct: 'chequing-b', date: '2026-09-25', cents: 82000, from: at('2026-09-25', 8) }, ...rows] });
  const shared = { rows: [], picture: null }, session = driver.session(shared), out = [];
  for (const [date, hour, restart] of reads) {
    if (restart === 'forget') shared.picture = null;
    if (restart) session.restart();
    const r = await session.refresh(H.canonical(), H.iso(at(date, hour)), H.snapshot(all, at(date, hour) - 600000), 'ok');
    const advice = driver.advise(r.data), read = reading(r.data, advice), period = read.period(P), view = advice.payPeriodViews.find(item => item.start === P);
    out.push({ at: date + ' ' + hour, old: period && [period.surplus, period.spent], now: [read.surplus, read.spent], fresh: !r.data.liveOverlay?.retainedRefresh,
      closed: !!period?.saved, saved: JSON.stringify(shared.rows.map(row => (typeof row.record === 'string' ? JSON.parse(row.record) : row.record)).filter(row => JSON.stringify(row).includes('"closing"'))), by: key => cents(view?.householdBudget?.find(item => item.id === key)?.spent) });
  }
  return out;
}
const buy = (amount, to) => ({ id: 704, acct: 'travelvisa', date: '2026-09-28', cents: amount, plaid: 'S704', from: at('2026-09-28', 8), ...to });
const parts = (list, when, to = {}) => list.map(([id, amount, cat]) => ({ id, acct: 'travelvisa', date: '2026-09-28', cents: amount, ...(cat ? { cat } : {}), from: at(...when), raw: { split_parent_id: 704 }, ...to }));
const FIRST = ['2026-10-02', 7.5], MONTH = [['2026-10-05', 12], ['2026-10-06', 12], ['2026-10-16', 12]];
const same = (r, from, hand) => { for (const x of r.slice(from)) { assert.deepEqual(x.old, hand, x.at); assert.equal(x.fresh, true, 'a current picture ' + x.at); } };
const record = r => assert.ok(r.at(-1).saved.startsWith(r.find(x => x.saved !== '[]').saved.slice(0, -1)), 'the saved record is as it was');

const tests = {
  async 'a saved purchase of 60 is split into groceries and fuel, and the split is undone'() {
    const r = await play([buy(6000, { until: at('2026-10-04', 8) }), ...parts([[711, 3000], [712, 3000, 'Fuel']], ['2026-10-04', 8], { until: at('2026-10-08', 8) }), buy(6000, { from: at('2026-10-08', 8) })],
      [FIRST, ['2026-10-03', 12], ['2026-10-04', 12], ['2026-10-05', 12, 'restart'], ['2026-10-06', 12], ['2026-10-08', 12], ['2026-10-09', 12, 'restart'], ['2026-10-16', 12]]);
    same(r, 0, [1888, 880]); record(r);
    assert.deepEqual(r.map(x => [x.by('groceries'), x.by('fuel')]), [...Array(2).fill([880, 0]), ...Array(3).fill([850, 30]), ...Array(3).fill([880, 0])]);
  },
  async 'one part filed as a transfer: what was saved keeps its 60'() {
    const r = await play([buy(6000, { until: at('2026-10-04', 8) }), ...parts([[711, 4000], [712, 2000, 'Transfer']], ['2026-10-04', 8])],
      [FIRST, ['2026-10-04', 12], ['2026-10-05', 12, 'restart'], ['2026-10-06', 12], ['2026-10-16', 12]]);
    same(r, 0, [1888, 880]); record(r);
  },
  async 'a purchase of 80 seen late, then split into three'() {
    const late = to => buy(8000, { id: 704, date: '2026-10-01', from: at('2026-10-03', 8), ...to }), kept = { id: 703, plaid: 'S703' };
    for (const again of ['', 'restart', 'forget']) {
      const r = await play([buy(6000, kept), late({ until: at('2026-10-04', 8) }), ...parts([[711, 3000], [712, 2500, 'Fuel'], [713, 2500]], ['2026-10-04', 8], { date: '2026-10-01' })],
        [FIRST, ['2026-10-03', 12], ['2026-10-04', 12, again], ...MONTH]);
      assert.deepEqual(r[0].old, [1888, 880]);
      same(r, 1, [1808, 960]); record(r);
    }
  },
  async 'split on the last evening: payday saves the period at once'() {
    for (const list of [[[711, 3000], [712, 3000, 'Fuel']], [[711, 1000], [712, 2000, 'Fuel'], [713, 3000]]]) {
      const r = await play([buy(6000, { until: at('2026-10-01', 20) }), ...parts(list, ['2026-10-01', 20])], [['2026-10-01', 12], FIRST, ['2026-10-03', 12], ...MONTH]);
      same(r, 1, [1888, 880]);
      assert.notEqual(r[1].saved, '[]', 'the close did not wait'); record(r);
    }
  },
  async 'the timed save on payday morning, also when only the saved picture knew the purchase whole'() {
    // Seen whole at noon of the last day, split in the evening, no refresh since: the timed save makes its own reading at 4:30.
    for (const [list, again, hand] of [[[[711, 3000], [712, 3000, 'Fuel']], false, 'appended'], [[[711, 3000], [712, 3000, 'Fuel']], true, 'appended'],
      [[[711, 3000]], false, 'history-closing-incomplete']]) {
      const rows = rowsFor({ rows: () => [{ acct: 'chequing-b', date: '2026-09-25', cents: 82000, from: at('2026-09-25', 8) },
        buy(6000, { until: at('2026-10-01', 20) }), ...parts(list, ['2026-10-01', 20])] });
      const shared = { rows: [], picture: null }, session = driver.session(shared), noon = at('2026-10-01', 12), early = at('2026-10-02', 4.5);
      await session.refresh(H.canonical(), H.iso(noon), H.snapshot(rows, noon - 600000), 'ok');
      if (again) session.restart();
      const closing = await session.timed(H.canonical(), H.iso(early), H.snapshot(rows, early - 600000), { start: P, end: '2026-10-01' });
      assert.equal(closing, hand, JSON.stringify([list, again]));
    }
  },
  async 'a part gone on payday: the close waits, as for any purchase'() {
    const r = await play([buy(6000, { until: at('2026-10-01', 20) }), ...parts([[711, 3000]], ['2026-10-01', 20])], [['2026-10-01', 12], FIRST, ['2026-10-03', 12]]);
    assert.ok(r.slice(1).every(x => x.saved === '[]' && !x.closed), 'nothing saved');
  },
};
(async () => {
  await driver.ready;
  await play([], [FIRST]); // the first use loads every module
  let failed = 0;
  for (const [name, run] of Object.entries(tests)) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    try { await run(); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + '\n' + (error.stack || error)); }
  }
  console.log(failed ? failed + ' failed' : 'split purchases of a finished period: all passed');
  driver.close();
  process.exit(failed ? 1 : 0);
})();
