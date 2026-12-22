'use strict';
/* A bill paid in pieces does not stop Atlas from saving its good readings. Atlas knows the bill comes in pieces from the 200-day
 * history, which a saved copy never keeps, so the copy keeps the answer itself, sealed with the payments it was given for.
 * The invented household of test/release-replay: the phone bill, 88 a month due on the 3rd, is always paid as 50 + 38.
 *   Nov 3 and Nov 4, payday Nov 6. By hand: 50 paid and 38 still held on Nov 3, 88 paid and nothing held from Nov 4.
 *   Dec 2 and Dec 4, payday Dec 4. By hand: 50 paid and 38 still held on Dec 2 and 3, 88 paid and nothing held from Dec 4.
 * Nov 5 is left out: that day another bill, known by its shop's name and history alone, keeps the reading from saving, as it did before.
 * The real refresh, the real memory and archive, and the real Budget page. `node test/test-bill-pieces-saved-reading.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
// An invented engine commit, so a tree without git can save a close (as test-bill-pieces-save-close.js).
if (!require('node:fs').existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const Atlas = require('./release-replay/atlas');
const { readPage } = require('./release-replay/page');
const { World } = Atlas;
const Live = require('../scripts/live-plan');
const History = require('../scripts/private-period-history');
const Helpers = require('./test-server-observation-memory');

const DUE = '2026-12-03', HELD = [50, false, true], PAID = [88, true, false];
const phone = (data, due) => data.liveOverlay.currentPeriodActuals.representedActuals.find(row => row.id === 'phone' && row.date === due);
const answer = row => [row?.actual, row?.paidTie === true, row?.morePieces === true];

// One reading as the server takes it, with the copy it would save (null: the copy did not re-check, so nothing is saved).
async function reading(feed, day, evidence) {
  Atlas.clock.set(day + 'T22:00:00.000Z');
  feed.day(day);
  const env = { ...Helpers.environment(feed.base), ATLAS_LIVE_OVERLAY_NOW: day + 'T22:00:00.000Z',
    ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(World.ACCOUNT_MAP) };
  let check;
  const data = await Live.applyForServer(World.canonical(day), env, { ...(evidence ? { evidence } : {}), onObservation: value => { check = value; } });
  return { data, check };
}
const refused = ({ data, check }) => data.liveOverlay?.applied !== true && check?.qualified !== true;

test('from the first piece past the payday: every reading is right, saves, and is what a failed refresh shows', async () => {
  const feed = await World.provider(), store = Atlas.archive(), server = Atlas.server(feed.base, store);
  try {
    for (const [day, due, wanted] of [
      ['2026-11-03', '2026-11-03', HELD], ['2026-11-04', '2026-11-03', PAID], ['2026-11-06', '2026-11-03', PAID], ['2026-11-07', '2026-11-03', PAID],
      ['2026-12-02', DUE, HELD], ['2026-12-03', DUE, HELD], ['2026-12-04', DUE, PAID], ['2026-12-05', DUE, PAID],
    ]) {
      feed.day(day);
      const good = await server.read(day, { archive: day === '2026-11-06' });
      assert.equal(good.data?.liveOverlay?.observedAsOf, day, day + ': today\'s reading is served');
      assert.deepEqual(answer(phone(good.data, due)), wanted, day + ': the phone bill');
      feed.fail(true);
      const failed = await server.read(day, { hour: 'T22:30:00.000Z', archive: false });
      feed.fail(false);
      assert.ok(failed.data?.liveOverlay?.retainedRefresh, day + ': the failed refresh shows a saved reading');
      assert.equal(failed.data.liveOverlay.observedAsOf, day, day + ': and it is that day\'s, not an older one');
      assert.deepEqual(answer(phone(failed.data, due)), wanted, day + ': with the same phone bill');
      if (day !== '2026-11-07') continue;
      const closes = store.rows.filter(row => row.content.kind === 'closing').map(row => row.content.period.start);
      assert.deepEqual(closes, ['2026-10-23'], 'the period that owed the bill was saved when it closed');
      const page = await Atlas.loadStackPage({ data: failed.data });
      assert.equal(page.status(), 'rendered');
      assert.equal(page.selectPeriod('2026-10-23'), '2026-10-23');
      const bill = readPage(page).bills['phone@2026-11-03'];
      assert.deepEqual([bill?.amount, bill?.paid], [8800, true], 'the closed period shows the bill paid 88: ' + bill?.text);
    }
  } finally { await feed.close(); }
});

test('the saved copy: it re-checks, holds no history, and a changed answer or a changed payment refuses it', async () => {
  for (const day of ['2026-12-03', '2026-12-05']) {
    // A feed of its own for each day: the checks below outlast an idle connection.
    const feed = await World.provider();
    try {
      const live = await reading(feed, day);
      assert.ok(live.check.evidence, day + ': the reading is saved');
      const { evidence } = live.check, saved = evidence.payload.billPieces.find(row => row.billId === 'phone' && row.date === DUE);
      assert.equal(saved.usual, 2, day + ': the answer kept is that the bill comes in two pieces');
      assert.equal(Object.hasOwn(evidence.payload, 'amountHistory'), false, day + ': the history itself is not kept');
      assert.deepEqual((await reading(feed, day, evidence)).data, live.data, day + ': the copy gives the same picture');

      const archived = payload => History.capture({ data: World.canonical(day), payload, accountMap: World.ACCOUNT_MAP,
        identity: World.IDENTITY, periods: [] });
      assert.doesNotThrow(() => archived(evidence.payload), day + ': the copy can be archived');

      const change = edit => {
        const copy = structuredClone(evidence);
        edit(copy.payload.billPieces.find(row => row.billId === 'phone' && row.date === DUE), copy.payload);
        return copy;
      };
      const piece = (row, payload) => payload.transactions.find(tx => String(tx.id) === row.ids[0]);
      for (const [name, edit] of [
        ['how many pieces', row => { row.usual = 1; }],
        ['the due date', row => { row.date = '2026-12-02'; }],
        ['the bill', row => { row.billId = 'hydro'; }],
        ['which payments', row => { row.ids = row.ids.slice(1).concat('999999'); }],
        ['the seal', row => { row.seal = 'a'.repeat(64); }],
        ['a malformed answer', row => { row.usual = 'two'; }],
        ['a payment\'s amount', (row, payload) => { piece(row, payload).amount = '49.0000'; }],
        ['a payment\'s date', (row, payload) => { piece(row, payload).date = '2026-12-01'; }],
        ['a payment that is gone', (row, payload) => { payload.transactions = payload.transactions.filter(tx => tx !== piece(row, payload)); }],
      ]) {
        const copy = change(edit);
        assert.ok(refused(await reading(feed, day, copy)), day + ': refused after a change to ' + name);
        assert.throws(() => archived(copy.payload), /^Error: (history-forecast-capture-failed|observation-input-invalid)$/, day + ': nor can it be archived, ' + name);
      }
      // A copy saved before this answer existed is still served, as before: without the answer.
      const old = structuredClone(evidence);
      delete old.payload.billPieces;
      const before = await reading(feed, day, old);
      assert.equal(before.data.liveOverlay.applied, true, day + ': an old copy still opens');
      assert.notDeepEqual(before.data, live.data, day + ': and does not claim the answer it never had');
    } finally { await feed.close(); }
  }
});
