'use strict';
/* #2570: a period does not close while a chequing account shows one pending and one posted purchase that look the same (account, shop, day,
 * amount) and no link says whether they are one. The page counts them once, so a save then would be too high for good if they are two.
 * The wait ends three days after the period does, so that no period stays unsaved. The page's figures are not touched here. The bank leaves the link empty on chequing accounts: only time tells.
 * Through the real refresh path and both savers, in an invented household (test/lib/refresh-household).
 * By hand, Sep 18 to Oct 1: pay 3,100, bills 250, minimums 82, groceries 820.  3,100 - 250 - 82 - 820 = 1,948; 60 more: 1,888; 120: 1,828; 180: 1,768.
 * `node test/test-close-waits-for-lookalike.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);

const PERIODS = [{ start: '2026-09-18', end: '2026-10-01' }, { start: '2026-10-02', end: '2026-10-15' }];
const D = '2026-09-28', DAYS = ['2026-09-30', '2026-10-02', '2026-10-04', '2026-10-06'];
const buy = (id, more) => ({ id, acct: 'chequing-b', date: D, cents: 6000, from: at(D, 8), payee: 'Invented Corner Shop', plaid: 'B' + id, ...more });
const base = [buy(9101, { date: '2026-09-25', cents: 82000, from: at('2026-09-25', 8), payee: 'Invented Market' })];
const pending = (id, gone, more) => buy(id, { pending: true, plaid: 'A' + id, ...(gone ? { until: at(gone, 6) } : {}), ...more });
const posts = (id, day, more) => buy(id + 50, { from: at(day, 6), ...more });

// Each saver in a household of its own: one saves after its refreshes, one only by the timer, 'both' has the two over one archive. After each reading: the page's figure for
// the first period, and every save of it so far, [amount, state].
async function play(rows, days = DAYS, savers = ['refresh', 'timer']) {
  const all = rowsFor({ rows: () => [...base, ...rows] }), out = {};
  for (const saver of savers) {
    const session = driver.session(), page = [], saved = [];
    for (const date of days) {
      const t = at(date, 12), step = () => [H.canonical(), H.iso(t), H.snapshot(all, t - 600000)];
      const { data } = await session.refresh(...step(), 'ok', saver !== 'timer');
      const ended = PERIODS.filter(period => period.end < date).at(-1); // the timer saves the period that ended last
      if (saver !== 'refresh' && ended) await session.timed(...step(), ended);
      const amount = driver.advise(data).payPeriodViews.find(view => view.start === PERIODS[0].start)?.stackSummary?.surplus?.amount;
      page.push(Number.isFinite(amount) ? Math.round(amount * 100) / 100 : null);
      saved.push(session.rows.map(row => JSON.parse(row.record).content).filter(row => row.kind === 'closing' && row.period.start === PERIODS[0].start)
        .map(row => [row.publication.closeStackSurplus?.amount ?? null, row.closingState]));
    }
    out[saver] = { page, saved };
  }
  return out;
}
const FINAL = amount => [[amount, 'complete-at-capture']];
const check = (result, page, saved) => { for (const [saver, r] of Object.entries(result)) assert.deepEqual(r, { page, saved: saved.map(n => (n == null ? [] : FINAL(n))) }, saver); };

const tests = {
  async 'the second one posts after payday: saved once it has, with both'() {
    check(await play([buy(9201), pending(9202, '2026-10-03'), posts(9202, '2026-10-03')]), [1888, 1888, 1828, 1828], [null, null, 1828, 1828]);
  },
  async 'the pending one vanishes: saved once it has, with one'() {
    check(await play([buy(9201), pending(9202, '2026-10-03')]), [1888, 1888, 1888, 1888], [null, null, 1888, 1888]);
  },
  async 'a pending one that never goes away: saved once, from the fourth day after the period, by either saver or both'() {
    // As without the wait: 1,888. Oct 1 is the last day, so Oct 4 still waits and Oct 5 saves.
    const days = ['2026-09-30', '2026-10-02', '2026-10-04', '2026-10-05', '2026-10-14', '2026-10-20'];
    const result = await play([buy(9201), pending(9202, null)], days, ['refresh', 'timer', 'both']);
    assert.deepEqual(Object.keys(result), ['refresh', 'timer', 'both']);
    check(result, Array(6).fill(1888), [null, null, null, 1888, 1888, 1888]);
  },
  async 'control: a pair the bank links is one and saves at once'() {
    check(await play([buy(9201, { pplaid: 'A9202' }), pending(9202, '2026-10-03')]), [1888, 1888, 1888, 1888], [null, 1888, 1888, 1888]);
  },
  async 'control: a pair in the next period does not hold this one'() {
    const next = { date: '2026-10-02', from: at('2026-10-02', 8) };
    check(await play([buy(9201, next), pending(9202, '2026-10-05', next)]), [1948, 1948, 1948, 1948], [null, 1948, 1948, 1948]);
  },
  async 'control: three equal rows count as three and save at once'() {
    check(await play([buy(9201), buy(9203), pending(9202, '2026-10-03'), posts(9202, '2026-10-03')]), [1768, 1768, 1768, 1768], [null, 1768, 1768, 1768]);
  },
};
(async () => {
  await driver.ready;
  await driver.session().refresh(H.canonical(), H.iso(at('2026-09-30', 10)), H.snapshot(rowsFor({ rows: () => base }), at('2026-09-30', 9)), 'ok', false);
  const part = process.argv[2] || '';
  let failed = 0;
  for (const [name, run] of Object.entries(tests)) {
    if (!name.includes(part)) continue;
    try { await run(); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + '\n' + (error.message || error)); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
