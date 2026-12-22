'use strict';
/* The Bills card counts a bill's first piece as paid as soon as it posts. The invented household of test/release-replay: the phone
 * bill, 88.00 a month due on the 3rd, is always paid as 50.00 + 38.00. By hand, the period of Oct 23 to Nov 5:
 *   Bills in all: gym 24.50 + insurance 142.00 + water 64.00 + streaming 18.99 + phone 88.00 = 337.49, whatever is paid.
 *   Nov 3 paid: 24.50 + 142.00 + 64.00 + the first 50.00 = 280.50. The phone row reads 50 paid, 38 left, and has no check.
 *   Nov 4 paid: 24.50 + 142.00 + 64.00 + 88.00 = 318.50, the finished bill once (not 138.00). It has its check.
 *   Surplus counts the whole 88.00 on every day, so it is the same to the cent with the phone's payments taken out of the ledger.
 * The real refresh and the real Budget page. `node test/test-bill-pieces-paid-head.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const Atlas = require('./release-replay/atlas');
const { readPage } = require('./release-replay/page');
const { World } = Atlas;

test('the Bills card: the first piece is paid at once, the total and Surplus do not move, and the finished bill counts once', async () => {
  const feed = await World.provider(), server = Atlas.server(feed.base, Atlas.archive());
  try {
    for (const [day, paid, phone] of [['2026-11-02', 23050, [null, null, false]], ['2026-11-03', 28050, [5000, 3800, false]], ['2026-11-04', 31850, [null, null, true]]]) {
      feed.day(day);
      const { data } = await server.read(day, { archive: false });
      const page = await Atlas.loadStackPage({ data });
      assert.equal(page.status(), 'rendered');
      const shown = readPage(page), row = shown.bills['phone@2026-11-03'];
      const whole = cents => Math.round(cents / 100) * 100, near = (a, b) => Math.abs(a - b) <= 100;
      assert.ok(near(shown.heads.bills.a, whole(paid)), `${day}: paid ${paid}, shown ${shown.heads.bills.a}`);
      assert.ok(near(shown.heads.bills.b, 33749), `${day}: the total stays 337.49, shown ${shown.heads.bills.b}`);
      assert.deepEqual([row.part.paid ?? null, row.part.left ?? null, row.paid], phone, day + ': the phone row');
      feed.spoil({ transactions: rows => rows.filter(tx => tx.payee !== 'INVENTED PHONE CO') });
      const without = await Atlas.loadStackPage({ data: (await Atlas.server(feed.base, Atlas.archive()).read(day, { archive: false })).data });
      feed.spoil({});
      assert.equal(readPage(without).bills['phone@2026-11-03'].part.paid ?? null, null, day + ': no phone payment in that reading');
      assert.ok(Number.isInteger(shown.lines.surplus));
      assert.equal(shown.lines.surplus, readPage(without).lines.surplus, day + ': Surplus is the same without the phone\'s payments');
    }
  } finally { await feed.close(); }
});
