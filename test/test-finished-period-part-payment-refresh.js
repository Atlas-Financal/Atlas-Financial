'use strict';
/* A bill paid in two pieces around a payday, in the invented household of test/release-replay, through the real refresh, the archive and
 * the real Budget page. The close keeps what was paid by the period's last day; a restart shows the same. By hand: phone 88.00,
 * 50.00 on Dec 2 and 38.00 on Dec 4, the payday. Closed: 50.00 paid, 38.00 left.
 *   Dec 3: 3,237.40 - 337.49 - 1,100.00 - 800.00 - 70.00 = 929.91.  Closed, the Surplus is the 1,100.00 moved to savings that payday.
 * `node test/test-finished-period-part-payment-refresh.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const Atlas = require('./release-replay/atlas');

test('the phone bill, 50 before the payday and 38 on it: the closed period keeps 50 paid and 38 left, also after a restart', async () => {
  const feed = await Atlas.World.provider(), archive = Atlas.archive();
  let server = Atlas.server(feed.base, archive);
  const read = async (day, start) => {
    feed.day(day);
    const page = await Atlas.loadStackPage({ data: (await server.read(day)).data }), view = page.context().recommendation.payPeriodViews.find(row => row.start === start);
    const phone = view.bills.find(row => row.id === 'phone');
    return [!!view.capturedClose, phone && [phone.status === 'PAID', phone.actual, phone.remaining, ...(view.capturedClose ? [view.remainingBills, phone.paidState] : [])], view.stackSummary.surplus.amount];
  };
  try {
    assert.deepEqual(await read('2026-12-03', '2026-11-20'), [false, [false, 50, 38], 929.91]);
    assert.deepEqual(await read('2026-12-04', '2026-11-20'), [true, [false, 50, 38, 38, 'not-paid'], 1100]);
    server = Atlas.server(feed.base, archive);
    assert.deepEqual(await read('2026-12-05', '2026-11-20'), [true, [false, 50, 38, 38, 'not-paid'], 1100]);
    // The new period does not list the bill.
    assert.equal((await read('2026-12-05', '2026-12-04'))[1], undefined);
  } finally { await feed.close(); }
});
