'use strict';
/* A card minimum bounces: the card reopens it and the bank gives the 55.00 back to Bills, filed under that card's own minimum category.
 * The money is back, so only the minimum still owed counts. The invented household of test/release-replay, by hand:
 *   Dec 9: income 1,900.00 + 1,250.00 = 3,150.00; bills 24.50 + 96.00 + 75.00 = 195.50; mortgage 1,100.00; budget 800.00;
 *     Credit 55.00 + 45.00 + 60.00 = 160.00 (three minimums, none paid).  3,150.00 - 195.50 - 1,100.00 - 800.00 - 160.00 = 894.50
 *   Dec 14: gas came to 104.75, so bills 204.25; spent 959.35 is over the budget; the 55.00 is paid again and 120.00 on top, so
 *     Credit 175.00 + 45.00 + 60.00 = 280.00.  3,150.00 - 204.25 - 1,100.00 - 959.35 - 280.00 = 606.40
 *   Whenever 55.00 has left Bills and not come back, it counts once beside the minimum still owed: 894.50 - 55.00 = 839.50.
 * The real refresh and the real Budget page. `node test/test-bounced-minimum-cash-back.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const Atlas = require('./release-replay/atlas');
const { World } = Atlas;

const { pid: BANK } = World.ACCOUNT.bills, { pid: CARD } = World.ACCOUNT.emerald;
const minimumOf = card => World.CATEGORIES.find(row => row.name === World.ACCOUNT[card].minimum).id;
// The Dec 8 payment, its receipt, the card's reversal and the bank's credit, as the ledger holds them.
const four = rows => {
  const at = (account, date, amount) => rows.find(row => row.plaid_account_id === account && row.date === date && Number(row.amount) === amount);
  return { paid: at(BANK, '2026-12-08', 55), receipt: at(CARD, '2026-12-08', -55), reversal: at(CARD, '2026-12-09', 55), back: at(BANK, '2026-12-09', -55) };
};
// A second equal payment that day, bounced on the card too; `credited`: the bank gave this one back as well.
const twice = credited => rows => {
  const legs = four(rows);
  return rows.concat(Object.entries(legs).filter(([name]) => name !== 'back' || credited).map(([, row], i) => ({ ...row, id: 990001 + i })));
};

async function surplus(day, transactions) {
  const feed = await World.provider(), server = Atlas.server(feed.base, Atlas.archive());
  try {
    feed.day(day);
    let edited = false;
    if (transactions) feed.spoil({ transactions: rows => {
      if (Object.values(four(rows)).some(row => !row)) return rows; // a request that does not hold all four rows
      edited = true;
      return transactions(rows);
    } });
    const page = await Atlas.loadStackPage({ data: (await server.read(day, { archive: false })).data });
    assert.equal(page.status(), 'rendered');
    if (transactions) assert.ok(edited, 'the ledger was changed');
    const { credit, surplus: line } = page.context().recommendation.payPeriodViews.find(view => view.role === 'active').stackSummary;
    return { surplus: line.amount, covered: credit.lines.find(row => row.id === 'tdcc').minimumCovered.value === true };
  } finally { await feed.close(); }
}

test('a bounced minimum the bank gave back counts once, as the minimum still owed', async () => {
  assert.deepEqual(await surplus('2026-12-09', rows => { assert.equal(four(rows).back.category_id, minimumOf('emerald')); return rows; }),
    { surplus: 894.5, covered: false }, 'Dec 9');
  assert.equal((await surplus('2026-12-14')).surplus, 606.4, 'Dec 14: paid again, and 120.00 on top');
});

test('a credit filed under another card\'s minimum is not that money: the 55.00 stays gone', async () => {
  const other = rows => rows.map(row => (row === four(rows).back ? { ...row, category_id: minimumOf('triangle') } : row));
  assert.deepEqual(await surplus('2026-12-09', other), { surplus: 839.5, covered: false });
});

test('one credit gives back one payment only', async () => {
  assert.deepEqual(await surplus('2026-12-09', twice(false)), { surplus: 839.5, covered: false }, 'two bounced, one given back');
  assert.deepEqual(await surplus('2026-12-09', twice(true)), { surplus: 894.5, covered: false }, 'two bounced, both given back');
});
