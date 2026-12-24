'use strict';
/* A card minimum paid in two pieces: 20.00 of the 45.00 on Dec 11, filed under that card's own minimum category, and 25.00 on Dec 14.
 * A piece does not settle the minimum, and it does not hold the page either: today's reading stands, the whole 45.00 is counted once
 * and 25.00 stays due. The invented household of test/release-replay, by hand:
 *   Dec 11: income 1,900.00 + 1,250.00 = 3,150.00; bills 24.50 + 104.75 + 75.00 = 204.25; mortgage 1,100.00; budget 800.00;
 *     Credit 55.00 + 45.00 + 60.00 = 160.00.  3,150.00 - 204.25 - 1,100.00 - 800.00 - 160.00 = 885.75
 *   Dec 12 and 13: spent 839.35 is over the budget.  3,150.00 - 204.25 - 1,100.00 - 839.35 - 160.00 = 846.40
 *   Dec 14: spent 959.35, and 120.00 more to one card.  3,150.00 - 204.25 - 1,100.00 - 959.35 - 280.00 = 606.40
 * The real refresh and the real Budget page. `node test/test-part-paid-minimum-keeps-page.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const Atlas = require('./release-replay/atlas');
const { World } = Atlas;

const minimumOf = card => World.CATEGORIES.find(row => row.name === World.ACCOUNT[card].minimum).id;
const isPiece = row => row.plaid_account_id === World.ACCOUNT.bills.pid && row.date === '2026-12-11' && Number(row.amount) === 20;

// What the page says that day; `change` rewrites the Dec 11 piece in the ledger.
async function read(day, change) {
  const feed = await World.provider(), server = Atlas.server(feed.base, Atlas.archive());
  try {
    feed.day(day);
    let pieces = 0;
    feed.spoil({ transactions: rows => rows.map(row => {
      if (!isPiece(row)) return row;
      assert.equal(row.category_id, minimumOf('triangle'), 'the piece is filed under its own card\'s minimum');
      pieces++;
      return change ? { ...row, ...change } : row;
    }) });
    const { data } = await server.read(day, { archive: false });
    assert.ok(pieces, 'the ledger holds the piece');
    const page = await Atlas.loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
    const bill = id => { const { status, remaining } = view.bills.find(row => row.id === id); return [status, remaining]; };
    return { reading: data.liveOverlay.observedAsOf, surplus: view.stackSummary.surplus.amount, held: view.stackSummary.credit.totals.deduction.amount,
      triangle: bill('triangle-minimum'), amazon: bill('amazon-minimum') };
  } finally { await feed.close(); }
}
const OPEN = ['still due', 60];

test('a piece of a minimum keeps the page on today, and the rest stays due', async () => {
  for (const [day, surplus] of [['2026-12-11', 885.75], ['2026-12-12', 846.4], ['2026-12-13', 846.4]]) {
    assert.deepEqual(await read(day), { reading: day, surplus, held: 160, triangle: ['still due', 25], amazon: OPEN }, day);
  }
});

test('the second piece settles it', async () => {
  const { reading, surplus, triangle, amazon } = await read('2026-12-14');
  assert.deepEqual({ reading, surplus, triangle, amazon }, { reading: '2026-12-14', surplus: 606.4, triangle: ['PAID', 0], amazon: OPEN });
});

test('exactly the minimum counts as paid', async () => {
  assert.deepEqual(await read('2026-12-11', { amount: '45.0000', to_base: 45 }),
    { reading: '2026-12-11', surplus: 885.75, held: 160, triangle: ['PAID', 0], amazon: OPEN });
});

// The bank names one card and the category another, so the 20.00 settles neither minimum. It has left Bills, and it counts once
// (Amendment 3.3): 885.75 - 20.00 = 865.75.
test('a piece filed under another card\'s minimum pays neither card', async () => {
  assert.deepEqual(await read('2026-12-11', { category_id: minimumOf('amazon') }),
    { reading: '2026-12-11', surplus: 865.75, held: 160, triangle: ['still due', 45], amazon: OPEN });
});
