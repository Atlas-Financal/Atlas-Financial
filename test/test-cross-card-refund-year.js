'use strict';
// Each independent invented year has 26 pay periods and grouped credits landing on the same or another card.
// Actual refresh and timed capture are exercised separately. The journal's arithmetic knows nothing of Atlas.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { make, stamp } = require('./fixtures/cross-card-refund-year');
const seeds = [17, 53, 89];
const root = path.resolve(__dirname, '..');
if (!process.argv[2]) {
  for (const seed of seeds) for (const route of ['refresh', 'timer']) {
    const child = spawnSync(process.execPath, [...process.execArgv, __filename, String(seed), route], { cwd: root, stdio: 'inherit' });
    assert.equal(child.status, 0, `${seed} ${route}: ${child.error || child.signal || 'failed'}`);
  }
} else {
  const seed = Number(process.argv[2]);
  const route = process.argv[3];
  const timer = route === 'timer';
  assert.ok(seeds.includes(seed) && ['refresh', 'timer'].includes(route));
  process.env.REFRESH_HOUSEHOLD_START = '2027-01-01';
  const { H, identity } = require('./lib/refresh-household/scenario');
  const year = make(seed);
  // Sufficient starting stocks; no actual household files or amounts.
  Object.assign(H.OPEN, { 'chequing-b': 15000, travelvisa: 400, cashback: 400, tdcc: 100, savings: 10000, 'savings-dont-touch': 0 });
  require('../scripts/scoped-card-admission');
  const driver = require('./lib/refresh-household/driver')(root, { identity });
  driver.setMap(structuredClone(H.accountMap));
  function canonical() {
    const data = H.canonical(), p = data.plan;
    p.income = [{ ...p.income[0], anchor: '2027-01-01', amount: 2000 }];
    p.bills = []; p.obligations = []; p.commitments = [];
    p.budget.categories = [{ ...p.budget.categories[0], plannedPayday: 200 }];
    p.savingsEarmarks.pools[0].goalRefs = [];
    return data;
  }
  const cents = amount => typeof amount === 'number' ? Math.round(amount * 100) : null;
  const content = session => session.rows.map(row => JSON.parse(row.record).content);
  (async () => {
    await driver.ready;
    const warm = driver.session(); warm.saving = false;
    await warm.refresh(canonical(), H.iso(stamp('2027-01-01', 12)), H.snapshot(year.rows, stamp('2027-01-01', 11)), 'ok', false);
    const session = driver.session(), data = canonical(), differences = [];
    for (const step of year.steps) {
      const instant = stamp(step.date, 21), bank = H.snapshot(year.rows, instant - 600000);
      const at = year.periods.findIndex(p => p.start === step.start);
      const ended = at < 0 ? year.periods.at(-1) : year.periods[at - 1];
      if (timer && ended && !content(session).some(c => c.kind === 'closing' && c.period.start === ended.start && c.publication?.closeStackSurplus?.amount != null)) {
        await session.timed(data, H.iso(instant), bank, ended);
      }
      const reading = await session.refresh(data, H.iso(instant), bank, 'ok', !timer);
      const period = driver.advise(reading.data).payPeriodViews.find(v => v.start === step.start);
      const got = cents(period?.stackSummary?.surplus?.amount);
      if (got !== step.hand) differences.push(`${step.date} running: ${got} != ${step.hand}`);
    }
    const closes = content(session).filter(c => c.kind === 'closing');
    for (const period of year.periods) {
      const matching = closes.filter(c => c.period.start === period.start);
      const got = cents(matching[0]?.publication?.closeStackSurplus?.amount);
      if (matching.length !== 1 || got !== period.close || matching[0]?.sourceCompleteness?.status !== 'complete') differences.push(`${period.start} saved: ${matching.length} records, ${got} != ${period.close}`);
    }
    assert.equal(closes.length, 26, 'one closing record per period');
    assert.deepEqual(differences, [], `seed ${seed} ${route}`);
    console.log(`PASS seed ${seed} ${route}: ${year.steps.length} dated reads and 26 exact closes`);
  })().catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(() => driver.close());
}
