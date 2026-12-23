'use strict';
/* A finished pay period keeps what it showed: past the second and the third payday after it, warm and after a restart.
 * The invented household of test/release-replay. By hand, on every day:
 *   Nov 6 to 19, from Nov 21: bills 310.70 of 310.70, Budget spent 1,015.34 of 800, Surplus 480.00, paid back Travel 100 and Cash Back 150.
 *   Dec 4 to 17, from Dec 21: bills 204.25 of 204.25, Budget spent 1,065 with the late purchase, Surplus 540.00. The restart before
 *   its close lost the last reading of its open days, so its Budget target (800) was not known at the close, and none is shown.
 * Each has a card payment nobody named. That doubt stays on the cards (amendment 3.1-1) and leaves no bill open, so the archive gains
 * one complete row for each (docs/PRIVATE_PERIOD_HISTORY.md, "Declared completeness"), at the Surplus above.
 * The archive keeps what each card was paid back and the Budget target (scripts/private-period-history-details.js). After a restart that
 * finds no kept reads, the bank's rows of a finished period are read again, and the page is the same to the last figure. From Jan 1 the
 * plan has higher minimums than these periods had, 77 for 60 and 52 for 45, so that today's would show.
 * The real refresh, the real memory and archive, and the real page. `node test/test-finished-period-stays.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
// An invented engine commit, so a tree without git can save a close (as test-bill-pieces-save-close.js).
if (!require('node:fs').existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const Atlas = require('./release-replay/atlas');
const { readPage } = require('./release-replay/page');

const FIRST = '2026-11-06', SECOND = '2026-12-04';
const HAND = { [FIRST]: ['$311 / $311', '$1,015 / $800', 48000], [SECOND]: ['$204 / $204', '$1,065', 54000] };
// The Credit line as first shown, paid back of charged. A card without purchases counts its minimum.
//   Nov 6 to 19: 100 + 150 + 45 + 60 = 355 of 391.74 + 342.90 + 45 + 60 = 839.64 (a purchase of 32.10 that came back unlinked still counts).
//   Dec 4 to 17: 200 + 150 + 175 + 45 + 60 = 630 of 427.05 + 443.10 + 55 + 45 + 60 = 1,030.15.
const CREDIT = { [FIRST]: '$355 / $839.64', [SECOND]: '$630 / $1,030.15' };
const cards = (travelvisa, cashback, tdcc) => ({ travelvisa, cashback, tdcc, triangle: '$45 / $45', mbna: '$60 / $60', heloc: '$0 / $0' });
const CARDS = { [FIRST]: cards('$100 / $391.74', '$150 / $342.90', '$0 / $0'), [SECOND]: cards('$200 / $427.05', '$150 / $443.10', '$175 / $55') };
const NEWER = { 'triangle-minimum': 52, 'amazon-minimum': 77 };
const plan = day => {
  const data = Atlas.World.canonical(day);
  if (day < '2027-01-01') return data;
  for (const [id, amount] of Object.entries(NEWER)) data.plan.obligations.find(row => row.id === id).amount = amount;
  return data;
};
const shown = (page, start) => {
  assert.equal(page.selectPeriod(start), start, start + ' can be opened');
  const p = readPage(page);
  return { bills: p.heads.bills.text, budget: p.heads.budget.text, credit: p.creditHead.text, lines: p.lines, rows: p.bills, categories: p.budget,
    cards: Object.fromEntries(Object.entries(p.cards).map(([id, card]) => [id, card.text])) };
};

test('a finished period shows the same figures past its second and third payday, warm and after a restart', async () => {
  const feed = await Atlas.World.provider(), store = Atlas.archive(), first = {}, wrong = [];
  // Every difference is collected, so that one does not hide the next.
  const same = (now, expected, what) => { try { assert.deepEqual(now, expected, what); } catch (error) { wrong.push(error.message); } };
  let server = Atlas.server(feed.base, store);
  try {
    for (const [day, restart] of [['2026-11-19'], ['2026-11-21'], ['2026-12-04'], ['2026-12-21', true], ['2027-01-01'], ['2027-01-15', true]]) {
      if (restart) server = Atlas.server(feed.base, store);
      feed.day(day);
      const page = await Atlas.loadStackPage({ data: (await server.read(day, { canonical: plan(day) })).data });
      for (const start of [FIRST, SECOND]) {
        if (day < (start === FIRST ? '2026-11-21' : '2026-12-21')) continue;
        const now = shown(page, start);
        same([now.bills, now.budget, now.lines.surplus], HAND[start], `${start} on ${day}`);
        same([now.credit, now.cards], [CREDIT[start], CARDS[start]], `${start} on ${day}: Credit`);
        same(now, first[start] ??= now, `${start} on ${day}: nothing changed`);
      }
    }
    // One row each, complete, at the Surplus by hand.
    const saved = store.rows.filter(row => row.content.kind === 'closing' && [FIRST, SECOND].includes(row.content.period.start));
    same(saved.map(row => [row.content.period.start, row.content.closingState, row.content.publication.closeStackSurplus?.amount]),
      [[FIRST, 'complete-at-capture', 480], [SECOND, 'complete-at-capture', 540]], 'the saved rows');
    assert.deepEqual(wrong, []);
  } finally { await feed.close(); }
});
