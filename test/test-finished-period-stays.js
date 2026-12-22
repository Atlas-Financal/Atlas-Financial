'use strict';
/* A finished pay period keeps what it showed: past the second and the third payday after it, warm and after a restart.
 * The invented household of test/release-replay. Two of its periods cannot be saved as complete, because a card payment nobody
 * named leaves the paid bills open; the archive gains its one provisional row for each at the second payday. By hand, on every day:
 *   Nov 6 to 19, from Nov 21: bills 310.70 of 310.70, Budget spent 1,015.34, Surplus 480.00, paid back Travel 100 and Cash Back 150.
 *   Dec 4 to 17, from Dec 21: bills 204.25 of 204.25, Budget spent 1,065 with the late purchase, Surplus 540.00.
 * The real refresh, the real memory and archive, and the real page. `node test/test-finished-period-stays.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
// An invented engine commit, so a tree without git can save a close (as test-bill-pieces-save-close.js).
if (!require('node:fs').existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const Atlas = require('./release-replay/atlas');
const { readPage } = require('./release-replay/page');

const FIRST = '2026-11-06', SECOND = '2026-12-04';
const HAND = { [FIRST]: ['$311 / $311', '$1,015', 48000], [SECOND]: ['$204 / $204', '$1,065', 54000] };
const shown = (page, start) => {
  assert.equal(page.selectPeriod(start), start, start + ' can be opened');
  const p = readPage(page);
  return { bills: p.heads.bills.text, budget: p.heads.budget.text, credit: p.creditHead.text, lines: p.lines, rows: p.bills, categories: p.budget,
    cards: Object.fromEntries(Object.entries(p.cards).map(([id, card]) => [id, card.text])) };
};

test('a finished period shows the same figures past its second and third payday, warm and after a restart', async () => {
  const feed = await Atlas.World.provider(), store = Atlas.archive(), first = {};
  let server = Atlas.server(feed.base, store);
  try {
    for (const [day, restart] of [['2026-11-19'], ['2026-11-21'], ['2026-12-04'], ['2026-12-21', true], ['2027-01-01'], ['2027-01-15', true]]) {
      if (restart) server = Atlas.server(feed.base, store);
      feed.day(day);
      const page = await Atlas.loadStackPage({ data: (await server.read(day)).data });
      for (const start of [FIRST, SECOND]) {
        if (day < (start === FIRST ? '2026-11-21' : '2026-12-21')) continue;
        const now = shown(page, start);
        assert.deepEqual([now.bills, now.budget, now.lines.surplus], HAND[start], `${start} on ${day}`);
        assert.deepEqual(now, first[start] ??= now, `${start} on ${day}: nothing changed`);
      }
    }
    // The rows did come, one each and late: the page kept its figures beside them.
    const late = store.rows.filter(row => row.content.kind === 'closing' && [FIRST, SECOND].includes(row.content.period.start));
    assert.deepEqual(late.map(row => [row.content.period.start, row.content.closingState]), [[FIRST, 'provisional'], [SECOND, 'provisional']]);
  } finally { await feed.close(); }
});
