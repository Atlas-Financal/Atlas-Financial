'use strict';
/* #2793, the read beside it: the ledger's budgets (GET /budgets/settings and /summary) are a needed source. When they alone cannot be read, the
 * reading ends as it does when the rows cannot be read. Until then the plan's own target stood in: Surplus was too high wherever the ledger's
 * budget is the larger one, and a period saved from such a reading keeps the wrong target for good. The real refresh, the picture after a restart,
 * both savers. Invented household. By hand, October 16 to 29: pay 2,400 + 700, gym 45, minimums 12 + 10 + 60, that leaves 2,973. Groceries have
 * 600 in the ledger and 500 in the plan, 450 is spent, the other lines have 340: 2,973 - 940 = 2,033; without the budgets 2,973 - 840 = 2,133.
 * With 400 in the ledger 2,973 - 740 = 2,233. Finished: 2,973 - 450 = 2,523. `node test/test-budgets-must-be-read.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path'), { spawn } = require('node:child_process');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const LIB = path.join(__dirname, 'lib', 'refresh-household'), KEEP = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|HOME|TMPDIR|SystemRoot|GIT_CONFIG_.*)$/i.test(key))); // before the driver clears the environment
const Case = require('./lib/refresh-household/cases').ledgerBudgets;
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
Object.assign(process.env, KEEP);

const START = '2026-10-16', END = '2026-10-29', NEXT = '2026-10-30', PERIOD = { start: START, end: END };
const rows = rowsFor(Case), feed = (day, hour, month) => { const t = at(day, hour); return [Case.plan(H.canonical()), H.iso(t), Case.state(H.snapshot(rows, t - 600000), t, month)]; };
const line = list => { const row = list.find(entry => entry.id === 'groceries'); return [row.spent, Math.round(row.planned)]; };
const said = data => { const v = driver.advise(data).payPeriodViews.find(row => row.start === START);
  return { surplus: Math.round(v.stackSummary.surplus.amount), groceries: line(v.householdBudget), kept: data.liveOverlay.retainedRefresh?.observedAt ?? null }; };
const saved = session => session.rows.map(row => JSON.parse(row.record).content).filter(row => row.kind === 'closing' && row.period.start === START)
  .map(row => [row.publication.closeStackSurplus.amount, line(row.publication.householdBudget)]);
const GOOD = { surplus: 2033, groceries: [450, 600], kept: null }, KEPT = { ...GOOD, kept: H.iso(at('2026-10-20', 10)) }, RECORD = [[2523, [450, 600]]];
const WAYS = { nobudgets: 'neither read is answered', nosummary: 'the amounts are not answered', badbudgets: 'the answers say nothing' };
// The one road: the same moments with the rows and balances out of reach give the same answers, to the last field.
async function sameAsRows(way, play) {
  const [budgets, plain] = [await play(way), await play('late503')];
  assert.deepEqual(JSON.parse(JSON.stringify(budgets.map(r => r.data))), JSON.parse(JSON.stringify(plain.map(r => r.data))), way + ' is answered like rows that cannot be read');
  return budgets;
}

const tests = {
  async 'control: the ledger\'s budget is the target, a smaller one too, and a ledger without any budget is an ordinary reading on the plan\'s target'() {
    for (const [month, surplus, target] of [[undefined, 2033, 600], [869.64, 2233, 400], [null, 2133, 500]]) {
      const r = await driver.session().refresh(...feed('2026-10-20', 10, month), 'ok', false);
      assert.deepEqual([said(r.data), r.check.qualified], [{ surplus, groceries: [450, target], kept: null }, true], String(month));
    }
  },
  async 'a running server: three failures keep the last complete picture with its time, then a good reading goes through'() {
    for (const [way, name] of Object.entries(WAYS)) {
      const readings = await sameAsRows(way, async mode => {
        const s = driver.session(), out = [await s.refresh(...feed('2026-10-20', 10), 'ok', false)];
        for (const hour of [12, 14, 16]) out.push(await s.refresh(...feed('2026-10-20', hour), mode, false));
        return [...out, await s.refresh(...feed('2026-10-20', 18), 'ok', false)];
      });
      assert.deepEqual(readings.map(r => said(r.data)), [GOOD, KEPT, KEPT, KEPT, GOOD], name);
    }
  },
  async 'the first reading after a restart, and a first start without any kept picture'() {
    for (const [way, name] of Object.entries(WAYS)) {
      const readings = await sameAsRows(way, async mode => {
        const s = driver.session(), cold = driver.session();
        await s.refresh(...feed('2026-10-20', 10));
        s.restart();
        return [await s.refresh(...feed('2026-10-20', 12), mode), await s.refresh(...feed('2026-10-20', 14)), await cold.refresh(...feed('2026-10-20', 12), mode)];
      });
      assert.deepEqual(readings.slice(0, 2).map(r => said(r.data)), [KEPT, GOOD], name);
      assert.equal(readings[2].data.liveOverlay.applied, false, name);
    }
  },
  async 'the timer and the refresh on the payday save nothing without the budgets, and the right target once they are there'() {
    for (const [way, name] of Object.entries(WAYS)) {
      const timer = driver.session(), refresh = driver.session();
      await timer.refresh(...feed(END, 12), 'ok', false);
      await refresh.refresh(...feed(END, 12));
      for (const hour of [7, 8, 9]) {
        assert.equal(await timer.timed(...feed(NEXT, hour), PERIOD, way), 'history-observation-unavailable', name);
        await refresh.refresh(...feed(NEXT, hour), way);
      }
      assert.deepEqual([saved(timer), saved(refresh)], [[], []], name);
      assert.equal(await timer.timed(...feed(NEXT, 13), PERIOD), 'appended');
      await refresh.refresh(...feed(NEXT, 13));
      assert.deepEqual([saved(timer), saved(refresh)], [RECORD, RECORD], name);
    }
  },
  async 'the same through genuine worker threads'() {
    const child = spawn(process.execPath, ['--require', path.join(LIB, 'preload.js'), path.join(LIB, 'workers.js'), 'ledgerBudgets'],
      { env: { ...KEEP, SIM_ROOT: path.join(__dirname, '..'), SIM_IDENTITY: JSON.stringify(identity) } });
    let text = ''; child.stdout.on('data', chunk => { text += chunk; }); child.stderr.on('data', chunk => { text += chunk; });
    await new Promise(done => child.on('close', done));
    const result = text.split('\n').find(row => row.startsWith('RESULT '));
    assert.ok(result, text.slice(-600));
    assert.deepEqual(JSON.parse(result.slice(7)).map(r => [Math.round(r.surplus), r.kept]), [[2033, null], ...Array(3).fill([2033, '2026-10-20']), [2033, null]]);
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
