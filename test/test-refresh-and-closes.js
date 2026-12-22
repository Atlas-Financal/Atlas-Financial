'use strict';
// Money through the real refresh path, reading after reading: what the page shows now and what each closed period shows.
// Every expected figure is hand arithmetic on invented rows (test/lib/refresh-household/cases.js).
const assert = require('node:assert/strict'), path = require('node:path'), { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..'), lib = path.join(__dirname, 'lib', 'refresh-household');
const { H, identity, play } = require('./lib/refresh-household/scenario'), cases = require('./lib/refresh-household/cases');
const pathEnv = process.env.PATH, home = process.env.HOME;
const driver = require('./lib/refresh-household/driver')(root, { identity });
driver.setMap(H.accountMap);

const row = (r, ...keys) => keys.map(k => r[k]);
function workers(name) {
  const text = execFileSync(process.execPath, ['--require', path.join(lib, 'preload.js'), path.join(lib, 'workers.js'), name],
    { env: { PATH: pathEnv, HOME: home, SIM_ROOT: root, SIM_IDENTITY: JSON.stringify(identity) }, encoding: 'utf8', timeout: 240000 });
  return JSON.parse(text.split('\n').find(line => line.startsWith('RESULT ')).slice(7));
}
const tests = {
  async 'a bill proved by its past payments is paid, the page stays current and its period closes'() {
    const r = await play(driver, cases.provedByHistory);
    assert.deepEqual(r.map(x => x.kept || x.blank), [null, null, null, null, null], 'no reading is kept or blank');
    // 2400 - 155 - 1300 - 1000 - 60 = -115
    assert.deepEqual([r[1].surplus, r[1].spent, r[1].bills.phone], [-115, 1000, 'paid']);
    assert.equal(r[2].close, 'appended', 'the close is saved');
    for (const x of r.slice(2)) assert.deepEqual(row(x.period('2026-10-02'), 'surplus', 'spent', 'saved'), [-115, 1000, true]);
  },
  async 'the same bill through real worker threads, running and just restarted'() {
    const kept = workers('provedByHistory');
    assert.deepEqual(kept.map(x => x.kept || x.blank), [null, null, null, null, null]);
    assert.deepEqual([kept[1].surplus, kept[1].bills.phone], [-115, 'paid']);
    const fresh = workers('provedByHistoryRestart');
    assert.deepEqual(fresh.map(x => x.kept || x.blank), [null, null, null]);
    assert.deepEqual([fresh[0].surplus, fresh[0].bills.phone], [-115, 'paid']);
  },
};
(async () => {
  await driver.ready;
  await play(driver, { ...cases.provedByHistory, reads: cases.provedByHistory.reads.slice(0, 1) }); // first use loads every module
  const only = process.argv[2];
  let failed = 0;
  for (const [name, run] of Object.entries(tests)) {
    if (only && !name.includes(only)) continue;
    try { await run(); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + '\n' + (error.stack || error)); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})();
