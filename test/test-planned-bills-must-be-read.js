'use strict';
/* #2793: the list of planned bills (GET /recurring_items) is a needed source. When it alone cannot be read, the reading ends as it does when
 * the rows cannot be read: the last complete picture stays with its time, nothing is saved, and the next good reading goes through. Until
 * 2026-12-30 such a reading was taken as complete. A card bill Atlas knows only from that list then stood in Budget, and Surplus was too high.
 * Through the real refresh, the page's own status read, the saved picture after a restart and both savers. Invented household. By hand, October 16
 * to 29: pay 2,400 + 700, gym 45, minimums 12 + 10 + 60, Budget 790, the card bill 120: 3,100 - 45 - 82 - 790 - 120 = 2,063. Without the list it
 * read 2,183, the 120 inside Budget. `node test/test-planned-bills-must-be-read.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path'), { spawn } = require('node:child_process');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const LIB = path.join(__dirname, 'lib', 'refresh-household'), KEEP = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|HOME|TMPDIR|SystemRoot|GIT_CONFIG_.*)$/i.test(key))); // before the driver clears the environment
const Case = require('./lib/refresh-household/cases').plannedList;
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
Object.assign(process.env, KEEP);

const START = '2026-10-16', END = '2026-10-29', NEXT = '2026-10-30', PERIOD = { start: START, end: END };
// Finished, nothing bought from the Budget: 3,100 - 45 - 82 - 120 = 2,853.
const RIGHT = 2063, WITHOUT = 2183, FINISHED = 2853;
const rows = rowsFor(Case), feed = (day, hour, list = true) => { const t = at(day, hour);
  return [H.canonical(), H.iso(t), { ...Case.state(H.snapshot(rows, t - 600000), t), ...(list ? {} : { recurring: [] }) }]; };
const surplus = data => { const v = driver.advise(data).payPeriodViews.find(row => row.start === START); return Math.round(v.stackSummary.surplus.amount * 100) / 100; };
const closes = session => session.rows.map(row => JSON.parse(row.record).content).filter(row => row.kind === 'closing' && row.period.start === START);
const saved = session => closes(session).map(row => row.publication.closeStackSurplus?.amount ?? null);
const said = data => ({ surplus: surplus(data), kept: data.liveOverlay.retainedRefresh?.observedAt ?? null });
// The one road: the same household at the same moments, once without the list, once with the rows and balances out of reach. Whatever
// Atlas answers then, it answers in both cases, to the last field.
async function sameAsRows(way, play) {
  const [list, plain] = [await play(way), await play('late503')];
  assert.deepEqual(JSON.parse(JSON.stringify(list.map(r => r.data))), JSON.parse(JSON.stringify(plain.map(r => r.data))), way + ' is answered like rows that cannot be read');
  return list;
}
const WAYS = { nolist: 'the list is not answered', badlist: 'the answer is no list', halflist: 'the answer is one page of several' };

const tests = {
  async 'control: the bill is known from the list alone, and an empty list is an ordinary reading'() {
    const s = driver.session();
    assert.deepEqual(said((await s.refresh(...feed('2026-10-20', 10), 'ok', false)).data), { surplus: RIGHT, kept: null });
    const empty = driver.session(), r = await empty.refresh(...feed('2026-10-20', 10, false), 'ok', false);
    assert.deepEqual([said(r.data), r.check?.qualified], [{ surplus: WITHOUT, kept: null }, true]);
  },
  async 'a running server: three failures in a row keep the last complete picture with its time, then a good one goes through'() {
    for (const [way, name] of Object.entries(WAYS)) {
      const readings = await sameAsRows(way, async mode => {
        const s = driver.session(), out = [await s.refresh(...feed('2026-10-20', 10), 'ok', false)];
        for (const hour of [12, 14, 16]) out.push(await s.refresh(...feed('2026-10-20', hour), mode, false));
        out.push(await s.refresh(...feed('2026-10-20', 18), 'ok', false));
        return out;
      });
      const old = { surplus: RIGHT, kept: H.iso(at('2026-10-20', 10)) }, good = { surplus: RIGHT, kept: null };
      assert.deepEqual(readings.map(r => said(r.data)), [good, old, old, old, good], name);
    }
  },
  async 'the first reading after a restart: the saved picture stays with its time, then a good one goes through'() {
    for (const [way, name] of Object.entries(WAYS)) {
      const readings = await sameAsRows(way, async mode => {
        const s = driver.session();
        await s.refresh(...feed('2026-10-20', 10));
        s.restart();
        return [await s.refresh(...feed('2026-10-20', 12), mode), await s.refresh(...feed('2026-10-20', 14))];
      });
      assert.deepEqual(readings.map(r => said(r.data)), [{ surplus: RIGHT, kept: H.iso(at('2026-10-20', 10)) }, { surplus: RIGHT, kept: null }], name);
    }
  },
  async 'a first start without any kept picture: Atlas answers as when the rows cannot be read, and shows no figure of the day'() {
    for (const way of Object.keys(WAYS)) {
      const [first, then] = await sameAsRows(way, async mode => { const s = driver.session();
        return [await s.refresh(...feed('2026-10-20', 12), mode), await s.refresh(...feed('2026-10-20', 14))]; });
      assert.equal(first.data.liveOverlay.applied, false, way);
      assert.deepEqual(said(then.data), { surplus: RIGHT, kept: null });
    }
  },
  async 'the timer that saves a period saves nothing without the list, and the right figure once it is there'() {
    for (const [way, name] of Object.entries(WAYS)) {
      const s = driver.session();
      await s.refresh(...feed(END, 12), 'ok', false);
      const failed = [];
      for (const hour of [7, 8, 9]) failed.push(await s.timed(...feed(NEXT, hour), PERIOD, way));
      const rows = driver.session();
      await rows.refresh(...feed(END, 12), 'ok', false);
      assert.deepEqual([failed, saved(s)], [Array(3).fill(await rows.timed(...feed(NEXT, 7), PERIOD, 'late503')), []], name);
      assert.equal(await s.timed(...feed(NEXT, 13), PERIOD), 'appended');
      assert.deepEqual(saved(s), [FINISHED], name);
    }
  },
  async 'the refresh on the payday saves nothing without the list, and the right figure once it is there'() {
    for (const [way, name] of Object.entries(WAYS)) {
      const s = driver.session();
      await s.refresh(...feed(END, 12));
      for (const hour of [7, 8, 9]) await s.refresh(...feed(NEXT, hour), way);
      assert.deepEqual(saved(s), [], name);
      await s.refresh(...feed(NEXT, 13));
      assert.deepEqual(saved(s), [FINISHED], name);
    }
  },
  async 'an outage for hours and days, over the payday and over a restart: the same picture and the same end as when the rows are out'() {
    const DAYS = [['2026-10-20', 14], ['2026-10-20', 22], ['2026-10-21', 9], ['2026-10-22', 9], ['2026-10-26', 9], [NEXT, 9], ['2026-11-02', 9], ['2026-11-14', 9]];
    for (const restart of [false, true]) {
      const readings = await sameAsRows('nolist', async mode => {
        const s = driver.session(), out = [];
        await s.refresh(...feed('2026-10-20', 10));
        for (const moment of DAYS) { if (restart) s.restart(); out.push(await s.refresh(...feed(...moment), mode)); }
        return out;
      });
      // Never blank, never another time than that of the last complete reading. Only a server that starts more than two weeks later, in the
      // second pay period after it, shows no figure: the kept picture is then too old to stand for today (#2811).
      for (const [i, r] of readings.entries()) {
        const live = r.data.liveOverlay, when = DAYS[i].join(' ') + (restart ? ', restarted' : '');
        if (restart && DAYS[i][0] === '2026-11-14') { assert.deepEqual([live.applied, live.retainedRefresh], [false, undefined], when); continue; }
        assert.deepEqual([live.applied, live.retainedRefresh?.observedAt, surplus(r.data)], [true, H.iso(at('2026-10-20', 10)), RIGHT], when);
      }
    }
  },
  async 'the same through genuine worker threads'() {
    const child = spawn(process.execPath, ['--require', path.join(LIB, 'preload.js'), path.join(LIB, 'workers.js'), 'plannedList'],
      { env: { ...KEEP, SIM_ROOT: path.join(__dirname, '..'), SIM_IDENTITY: JSON.stringify(identity) } });
    let text = ''; child.stdout.on('data', chunk => { text += chunk; }); child.stderr.on('data', chunk => { text += chunk; });
    await new Promise(done => child.on('close', done));
    const line = text.split('\n').find(row => row.startsWith('RESULT '));
    assert.ok(line, text.slice(-600));
    assert.deepEqual(JSON.parse(line.slice(7)).map(r => [r.surplus, r.kept]), [[RIGHT, null], ...Array(3).fill([RIGHT, '2026-10-20']), [RIGHT, null]]);
  },
};
(async () => {
  await driver.ready;
  // A first throwaway reading loads the engine.
  await driver.session().refresh(...feed('2026-10-17', 10), 'ok', false);
  let failed = 0;
  for (const [name, run] of Object.entries(tests)) {
    if (!name.includes(process.argv[2] || '')) continue;
    try { await run(); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + '\n' + (error.stack || error)); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
