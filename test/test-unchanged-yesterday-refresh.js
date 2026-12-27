'use strict';
// Balances dated yesterday are current (OD-068), so a repeat with nothing new need not be worked out again. What it could get
// wrong: yesterday's balance under today's time, a reading that is too old, a change that goes unseen, a close saved late or not
// at all. The real refresh path, a loopback provider, invented figures and, as on the server, a statement history that is not empty.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
// The driver's worker shares the module cache. Load the lazy modules before the first refresh takes its snapshot of the running code.
require('../scripts/provider-recurring-items');
require('../scripts/scoped-card-admission');
const root = path.join(__dirname, '..');
const driver = require('./lib/refresh-household/driver')(root, { identity });
driver.setMap(H.accountMap);
const PERIODS = { asOf: '2026-09-17', monthly: [{ month: '2026-08', categories: { Groceries: 903.11, Fuel: 171.4 } }],
  periods: { ytd: { months: 8, spending: [{ label: 'Groceries', total: 7204.88 }] } } };
const read = fs.readFileSync;
fs.readFileSync = function (file, ...args) {
  return typeof file === 'string' && path.resolve(file) === path.join(root, 'public/periods.json') ? JSON.stringify(PERIODS) : read.call(this, file, ...args);
};
const rows = rowsFor({ rows: () => [
  { acct: 'chequing-b', date: '2026-09-25', cents: 8213, from: at('2026-09-25', 8) },
  { acct: 'chequing-b', date: '2026-10-02', cents: 1777, from: at('2026-10-02', 8) },
  { acct: 'cashback', date: '2026-10-05', cents: 4120, from: at('2026-10-05', 8) }, // what the short balance cannot back
] });
const SYNC = at('2026-10-02', 20), DAY = '2026-10-03';
const short = bank => { bank.accounts.find(a => a.id === 1001).balance = '40.00'; }; // less than the bills still due

(async () => {
  await driver.ready;
  // One reading: is it worked out, or taken over?
  async function press(session, day, hour, { change = () => {}, save = false, sync = SYNC } = {}) {
    const bank = H.snapshot(rows, sync), now = H.iso(at(day, hour));
    for (const account of bank.accounts) account.last_fetch = H.iso(at(day, hour) - 60000); // the bank is asked anew each time
    change(bank);
    const got = await session.refresh(H.canonical(), now, bank, 'ok', save);
    const stage = got.logs.map(JSON.parse).find(line => line.type === 'live-refresh-stages');
    assert.ok(stage.workerComplete && stage.providerAcquireMs !== null, 'the bank is always asked');
    return { ...got, now, live: got.data.liveOverlay, skipped: stage.normalizeMs === null && stage.overlayMs === null && stage.forecastMs === null };
  }
  const yesterday = (got, label, sync = SYNC) => {
    assert.equal(got.check.qualified, true, label);
    assert.equal(got.data.meta.asOf, H.iso(sync - 8 * 3600000).slice(0, 10), label);
    assert.deepEqual([got.live.fetchedAt, got.live.observedAt], [H.iso(sync), H.iso(sync)], label + ': the bank keeps its own time');
    assert.equal(got.check.checkedAt, got.now, label + ': only the check moves');
  };

  for (const [label, change] of [['no card hold', () => {}], ['a card hold', short]]) {
    const session = driver.session(), sync = at('2026-10-06', 20), day = '2026-10-07', readings = [];
    // What one reading proves (payers, a first picture) is an input of the next, so the first few are worked out.
    for (const hour of [8, 9, 10, 11]) readings.push(await press(session, day, hour, { change, sync }));
    const again = readings.at(-1), worked = readings.findLast(got => !got.skipped);
    assert.equal(again.skipped, true, label + ': nothing new is not worked out again');
    assert.equal(worked.live.scopedCardRefresh === true, change === short, label);
    yesterday(worked, label, sync); yesterday(again, label, sync);
    assert.deepEqual(again.data, worked.data, label + ': the same document');
    // Two days old is too old, however often it was taken over the day before.
    const old = await press(session, '2026-10-08', 0.1, { change, sync });
    assert.equal(old.skipped, false, label);
    assert.notEqual(old.check.qualified, true, label);
    assert.notEqual((await press(session, '2026-10-08', 1, { change, sync })).check.qualified, true, label);
  }

  // Over midnight: the same balances are first today's, then yesterday's. The day itself is always worked out.
  const night = driver.session();
  await press(night, '2026-10-02', 21);
  await press(night, '2026-10-02', 22);
  const last = await press(night, '2026-10-02', 23);
  assert.equal(last.skipped, true);
  assert.deepEqual([last.live.fetchedAt, last.live.observedAt], [last.now, last.now], 'today still carries the time of the check');
  const first = await press(night, DAY, 0.1);
  assert.equal(first.skipped, false, 'a new day is worked out');
  yesterday(first, 'after midnight');

  // Anything that moved is worked out, also where no amount did, and also when it moves back.
  const seen = driver.session(), row = bank => bank.transactions.find(t => t.date === '2026-10-02' && t.amount === '17.7700');
  await press(seen, DAY, 8); await press(seen, DAY, 8.5); assert.equal((await press(seen, DAY, 9)).skipped, true);
  let hour = 9;
  for (const [label, change] of [['balance', bank => { bank.accounts[1].balance = '1.00'; }], ['id', bank => { row(bank).id = 777001; }],
    ['date', bank => { row(bank).date = '2026-10-01'; }], ['note', bank => { row(bank).notes = 'invented'; }],
    ['category', bank => { row(bank).category_id = H.CATS.Fuel; }], ['pending', bank => { Object.assign(row(bank), { is_pending: true, status: 'pending' }); }]]) {
    assert.equal((await press(seen, DAY, hour += 0.2, { change })).skipped, false, label);
    assert.equal((await press(seen, DAY, hour += 0.2)).skipped, false, label + ' back');
  }

  // The first save there is room for comes on a reading that was taken over. In cents, Sep 18 to Oct 1:
  // 310000 income - 25000 bills - 8200 minimums - 8213 groceries.
  const saving = driver.session();
  await press(saving, DAY, 8); await press(saving, DAY, 9);
  assert.equal(saving.rows.length, 0);
  const hit = await press(saving, DAY, 10, { save: true });
  assert.equal(hit.skipped, true);
  assert.deepEqual(hit.cap.map(result => result.closing), ['appended']);
  saving.restart();
  assert.deepEqual((await press(saving, DAY, 11, { save: true })).cap.map(result => result.closing), ['already-captured']);
  const closes = saving.rows.map(item => JSON.parse(item.record).content).filter(item => item.kind === 'closing');
  assert.deepEqual(closes.map(c => [c.period.start, c.period.end, Math.round(c.publication.closeStackSurplus.amount * 100)]), [['2026-09-18', '2026-10-01', 268587]]);
  console.log('  PASS  An unchanged reading dated yesterday is taken over with its own bank time, and saves the finished period once');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => driver.close());
