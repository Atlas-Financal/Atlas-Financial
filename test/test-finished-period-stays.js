'use strict';
/* A finished pay period keeps what it showed: past the second and the third payday after it, warm and after a restart.
 * The invented household of test/release-replay. By hand, on every day:
 *   Nov 6 to 19, from Nov 21: bills 310.70 of 310.70, Budget spent 1,015.34, Surplus 480.00, paid back Travel 100 and Cash Back 150.
 *   Dec 4 to 17, from Dec 21: bills 204.25 of 204.25, Budget spent 1,065 with the late purchase, Surplus 540.00.
 * Each has a card payment nobody named. That doubt stays on the cards (amendment 3.1-1) and leaves no bill open, so the archive gains
 * one complete row for each (docs/PRIVATE_PERIOD_HISTORY.md, "Declared completeness"), at the Surplus above.
 * The archive keeps no card figure. After a restart that finds no kept reads, the bank's rows of a finished period are read again: what
 * was charged to its cards is there as before. What was paid back may be blank (ruling of 2026-12-22, until the archive keeps it): a
 * dash, never a 0 and never today's figure. From Jan 1 the plan has higher minimums than these periods had, 77 for 60 and 52 for 45, so
 * that today's would show.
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
// The Credit line as first shown, paid back of charged. A card without purchases counts its minimum.
//   Nov 6 to 19: 100 + 150 + 45 + 60 = 355 of 391.74 + 342.90 + 45 + 60 = 839.64 (a purchase of 32.10 that came back unlinked still counts).
//   Dec 4 to 17: 200 + 150 + 175 + 45 + 60 = 630 of 427.05 + 443.10 + 55 + 45 + 60 = 1,030.15.
// The heading prints whole dollars, the cards' own rows their cents (Dale, 2026-12-29).
const CREDIT = { [FIRST]: '$355 / $840', [SECOND]: '$630 / $1,030' };
// Nothing was paid to the line of credit in either period, and the bank's rows say so: its $0 paid back is known (amendment 3.6).
const cards = (travelvisa, cashback, tdcc) => ({ travelvisa: '\u2014 / ' + travelvisa, cashback: '\u2014 / ' + cashback, tdcc,
  triangle: '\u2014 / $45', mbna: '\u2014 / $60', heloc: '$0 / $0' });
const AGAIN = { [FIRST]: { credit: '\u2014 / $840', cards: cards('$391.74', '$342.90', '$0 / $0') },
  [SECOND]: { credit: '\u2014 / $1,030', cards: cards('$427.05', '$443.10', '\u2014 / $55') } };
// The two cards without a bank feed may show the period's own minimum in place of the dash. Only that one: 45 and 60, both paid.
const OWN = { triangle: ['Minimum $45', '$45 / $45'], mbna: ['Minimum $60', '$60 / $60'] };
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

// The server of Dec 21 starts without a kept picture, so nobody can say what was pending when the period ended: it is saved once the limit has passed.
const { addDays } = require('../public/forecast'), LIMIT = require('../scripts/period-open-rows').LIMIT_DAYS, SAVED = addDays('2026-12-21', LIMIT);
const WAITING = Array.from({ length: LIMIT - 1 }, (_, n) => [addDays('2026-12-22', n)]); // the wait counts days that were read

test('a finished period shows the same figures past its second and third payday, warm and after a restart', async () => {
  const feed = await Atlas.World.provider(), store = Atlas.archive(), first = {}, wrong = [];
  // Every difference is collected, so that one does not hide the next.
  const same = (now, expected, what) => { try { assert.deepEqual(now, expected, what); } catch (error) { wrong.push(error.message); } };
  let server = Atlas.server(feed.base, store);
  try {
    for (const [day, restart] of [['2026-11-19'], ['2026-11-21'], ['2026-12-04'], ['2026-12-21', true], ...WAITING, [SAVED], ['2027-01-01'], ['2027-01-15', true]]) {
      if (restart) {
        server = Atlas.server(feed.base, store);
        for (const [start, seen] of Object.entries(first)) Object.assign(seen, AGAIN[start]);
      }
      feed.day(day);
      const page = await Atlas.loadStackPage({ data: (await server.read(day, { canonical: plan(day) })).data });
      for (const start of [FIRST, SECOND]) {
        if (day < (start === FIRST ? '2026-11-21' : '2026-12-21')) continue;
        const now = shown(page, start);
        same([now.bills, now.budget, now.lines.surplus], HAND[start], `${start} on ${day}`);
        if (start === SECOND && day < SAVED) continue; // not saved yet: the plan of its categories is not kept
        if (first[start]?.credit === AGAIN[start].credit) for (const [id, own] of Object.entries(OWN)) if (own.includes(now.cards[id])) now.cards[id] = AGAIN[start].cards[id];
        if (!first[start]) same(now.credit, CREDIT[start], `${start} on ${day}: Credit`);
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
