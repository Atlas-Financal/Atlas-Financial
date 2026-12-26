'use strict';
// Real loopback reads, including both pending queries. The retained evidence
// must receive the new fetch stamp even when no new sync has happened.
const assert = require('node:assert/strict');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/provider-recurring-items');
const driver = require('./lib/refresh-household/driver')(require('node:path').resolve(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
(async () => {
  await driver.ready;
  const day = '2026-10-02', session = driver.session();
  const stamp = minute => H.iso(at(day, 9) + minute * 60000);
  const bank = H.snapshot(rowsFor({ rows: () => [
    { acct: 'chequing-b', date: day, cents: 123, pending: true, from: at(day, 8) },
  ] }), at(day, 9));
  const account = bank.accounts[0];
  let minute = 60;
  async function read(label, skip = false) {
    const now = stamp(minute++);
    const r = await session.refresh(H.canonical(), now, bank, 'ok', false);
    const stage = r.logs.map(JSON.parse).find(line => line.type === 'live-refresh-stages');
    assert.ok(stage.qualified && stage.workerComplete, label);
    assert.equal(stage.normalizeMs === null, skip, label);
    assert.equal(r.data.liveOverlay.fetchedAt, now);
    if (skip) {
      assert.equal(stage.forecastMs, null);
      assert.equal(stage.overlayMs, null);
      assert.equal(r.check.checkedAt, now);
    }
  }
  await read('cold');
  await read('new payer proofs');
  account.last_fetch = stamp(1);
  await read('later fetch behind a fixed successful sync', true);
  account.plaid_last_successful_update = stamp(2);
  await read('new sync');
  account.balance_last_update = stamp(3);
  await read('new balance evidence');
  delete account.plaid_last_successful_update;
  await read('fetch now supplies sync proof');
  account.last_fetch = stamp(4);
  await read('changed fallback proof');
  account.plaid_last_successful_update = stamp(5);
  await read('success restored');
  delete account.last_fetch;
  await read('presence changed');
  console.log('PASS fetch timestamp and sync evidence');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(driver.close);
