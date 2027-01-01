'use strict';
// #2907: a refund of 30 listed after the close cannot raise its Surplus.
// Hand: 3100 income - 250 bills - 82 minimums - 820 groceries = 1948.
// Bank now lists groceries of 790, but the saved 1948 and Budget 820 stand.
// Run in an isolated child because the native refresh harness replaces the
// process clock, credentials and network for its invented household.
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');

async function proveSavedPeriodRefundFloor() {
  await promisify(execFile)(process.execPath, [__filename, '--invented-refund']);
}
module.exports = { proveSavedPeriodRefundFloor };

async function exercise() {
  const { H, at, rowsFor, identity } = require('../lib/refresh-household/scenario');
  const driver = require('../lib/refresh-household/driver')(path.join(__dirname, '../..'), { identity, closeConnections: true });
  driver.setMap(H.accountMap);
  const start = '2026-09-18', end = '2026-10-01', payday = '2026-10-02';
  const rows = rowsFor({ rows: () => [
    { id: 9100, acct: 'chequing-b', date: '2026-09-25', cents: 82000, from: at('2026-09-25', 8) },
    { id: 9110, acct: 'chequing-b', date: '2026-09-28', cents: -3000, from: at('2026-10-05', 8) },
  ] });
  const read = (date, hour) => [H.canonical(), H.iso(at(date, hour)), H.snapshot(rows, at(date, hour) - 600000)];
  try {
    await driver.ready;
    for (const saver of ['refresh', 'timer']) {
      const session = driver.session();
      const records = () => session.rows.map(row => row.record).filter(text => {
        const { kind, period } = JSON.parse(text).content;
        return kind === 'closing' && period.start === start;
      });
      const figures = data => {
        const view = driver.advise(data).payPeriodViews.find(row => row.start === start);
        assert.ok(view?.capturedClose, saver + ': saved period rendered');
        return [view.stackSummary.surplus.amount, view.budgetHold, view.stackSummary.surplusCredit.amount];
      };
      await session.refresh(...read(end, 20), 'ok', false);
      if (saver === 'timer') {
        await session.refresh(...read(payday, 7.5), 'ok', false);
        assert.ok(['appended', 'duplicate'].includes(await session.timed(...read(payday, 8), { start, end })));
      } else await session.refresh(...read(payday, 8));
      const before = records();
      assert.equal(before.length, 1, saver + ': one actual saved close');
      assert.deepEqual(figures((await session.refresh(...read('2026-10-03', 12))).data), [1948, 820, 82], saver + ': before refund');
      const late = await session.refresh(...read('2026-10-05', 12));
      assert.deepEqual(figures(late.data), [1948, 820, 82], saver + ': refund cannot lift the close');
      assert.deepEqual(records(), before, saver + ': raw archived record unchanged');
    }
  } finally {
    driver.close();
  }
}

if (require.main === module && process.argv[2] === '--invented-refund') exercise().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
