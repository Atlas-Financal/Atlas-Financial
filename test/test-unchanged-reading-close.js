'use strict';
// The first available save is on a repeat of the payday reading. The archive
// must get that check's evidence even when the live calculation was skipped.
const assert = require('node:assert/strict');
const path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
// The driver's worker shares the module cache. Load the lazy reader before
// the first refresh takes its snapshot of the running code.
require('../scripts/provider-recurring-items');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
// Supply invented monthly history even in a checkout without household files.
const Capture = require('../scripts/period-history-refresh-capture');
const { runWorker } = Capture;
Capture.runWorker = options => runWorker({ ...options, buildInput: (data, payload) =>
  ({ data, payload, accountMap: H.accountMap, identity, periods: { monthly: [] } }) });

(async () => {
  await driver.ready;
  const session = driver.session(), payday = '2026-10-02';
  const rows = rowsFor({ rows: () => [
    { acct: 'chequing-b', date: '2026-09-25', cents: 82013, from: at('2026-09-25', 8) },
  ] });
  const bank = H.snapshot(rows, at(payday, 9));
  const read = (hour, save) => session.refresh(H.canonical(), H.iso(at(payday, hour)), bank, 'ok', save);
  const stages = r => r.logs.map(JSON.parse).find(line => line.type === 'live-refresh-stages');
  assert.ok(stages(await read(10, false)).forecastMs > 0);
  await read(11, false); // let the first reading's payer proofs reach the next check
  assert.equal(session.rows.length, 0);

  const hit = await read(12, true);
  const stage = stages(hit);
  assert.equal(stage.source, 'provider');
  assert.ok(stage.qualified && stage.workerComplete && stage.providerAcquireMs !== null);
  assert.deepEqual([stage.normalizeMs, stage.overlayMs, stage.forecastMs], [null, null, null]);
  assert.deepEqual(hit.cap.map(result => result.closing), ['appended']);
  assert.deepEqual((await read(13, true)).cap.map(result => result.closing), ['already-captured']);
  const closes = session.rows.map(row => JSON.parse(row.record).content).filter(item => item.kind === 'closing');
  // Cents for Sep 18 to Oct 1 = 310000 income - 25000 bills - 8200 minimums - 82013 groceries.
  assert.deepEqual(closes.map(c => [c.period.start, c.period.end, c.provenance.fetchedAt,
    Math.round(c.publication.closeStackSurplus.amount * 100)]),
  [['2026-09-18', '2026-10-01', H.iso(at(payday, 12)), 194787]]);
  console.log('  PASS  An unchanged payday refresh saves the finished period once with the new check time');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => driver.close());
