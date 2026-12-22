'use strict';
/* A bill paid in pieces does not stop Atlas from saving its good readings. Atlas knows the bill comes in pieces from the 200-day
 * history, which a saved copy never keeps, so the copy keeps the answer itself, sealed with the payments it was given for.
 * The invented household of test/release-replay: the phone bill, 88 a month due on the 3rd, is always paid as 50 + 38.
 *   Nov 3 and Nov 4, payday Nov 6. By hand: 50 paid and 38 still held on Nov 3, 88 paid and nothing held from Nov 4.
 *   Dec 2 and Dec 4, payday Dec 4. By hand: 50 paid and 38 still held on Dec 2 and 3, 88 paid and nothing held from Dec 4.
 * The same for a bill known by its shop's name and payment history only, until the ledger links it a day or two later. By hand:
 *   insurance 142.00 due Oct 26, paid Oct 28 and linked Oct 30; streaming 18.99 due Nov 2, paid Nov 5; hydro 140.00 paid Nov 19.
 *   Then the hard case: the streaming payment posts ON the payday, Nov 6, still bare, and the period that owed it must save.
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

const BARE = [['2026-10-28', 'insurance', '2026-10-26', 142], ['2026-10-29', 'insurance', '2026-10-26', 142],
  ['2026-11-05', 'streaming', '2026-11-02', 18.99], ['2026-11-19', 'hydro', '2026-11-19', 140]];
const row = (data, id, due) => data.liveOverlay.currentPeriodActuals.representedActuals.find(bill => bill.id === id && bill.date === due);

test('a bill known by its shop and its history only: the reading saves, and a wrong answer or payment refuses it', async () => {
  for (const [day, id, due, paid] of BARE) {
    const feed = await World.provider();
    try {
      const live = await reading(feed, day);
      assert.equal(row(live.data, id, due)?.actual, paid, day + ': the bill is paid');
      assert.ok(live.check.evidence, day + ': the reading is saved');
      const { evidence } = live.check, mine = list => list.find(answer => answer.billId === id && answer.date === due);
      const saved = mine(evidence.payload.billPieces);
      assert.deepEqual([saved.usual, saved.paid], [null, paid], day + ': one past payment amount is kept, and no pieces');
      assert.equal(Object.hasOwn(evidence.payload, 'amountHistory'), false, day + ': the history itself is not kept');
      assert.deepEqual((await reading(feed, day, evidence)).data, live.data, day + ': the copy gives the same picture');
      // The browser gets the picture, never the answer.
      assert.doesNotMatch(JSON.stringify(live.data), new RegExp('billPieces|' + saved.seal), day + ': nothing of the answer is served');

      const phone = evidence.payload.billPieces.find(answer => answer.billId === 'phone');
      if (day === '2026-11-05') assert.ok(phone, 'the phone bill has an answer of its own that day');
      for (const [name, edit] of [
        ['the past amount', answer => { answer.paid += 1; }],
        ['no past amount', answer => { answer.paid = null; }],
        ['a malformed amount', answer => { answer.paid = '142'; }],
        ['the bill it names', answer => { answer.billId = 'gym'; }],
        ...(phone ? [['another bill\'s answer', answer => { Object.assign(answer, structuredClone(phone), { billId: id, date: due }); }],
          ['its name on another bill\'s answer', (answer, payload) => { payload.billPieces.find(other => other.billId === 'phone').billId = id; }]] : []),
        ['its payment', (answer, payload) => { payload.transactions.find(tx => String(tx.id) === answer.ids[0]).amount = '1.0000'; }],
      ]) {
        const copy = structuredClone(evidence);
        edit(mine(copy.payload.billPieces), copy.payload);
        assert.ok(refused(await reading(feed, day, copy)), day + ': refused after a change to ' + name);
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

test('such a bill posts on the payday itself: the period that owed it is saved, with nothing private in it', async () => {
  const feed = await World.provider(), store = Atlas.archive(), server = Atlas.server(feed.base, store), payday = '2026-11-06';
  try {
    feed.day(payday);
    feed.spoil({ transactions: rows => rows.map(tx => (tx.payee === 'INVENTED STREAMING' && tx.date === '2026-11-05'
      ? { ...tx, date: payday, recurring_id: null, tag_ids: [], notes: null } : tx)) });
    const good = await server.read(payday);
    const bill = row(good.data, 'streaming', '2026-11-02');
    assert.deepEqual([bill?.actual, bill?.postedOn], [18.99, payday], 'the bare payment is the streaming bill, paid on the payday');
    assert.deepEqual(store.rows.filter(saved => saved.content.kind === 'closing').map(saved => saved.content.period.start), ['2026-10-23'],
      'the close is saved');
    feed.fail(true);
    const failed = await server.read(payday, { hour: 'T22:30:00.000Z', archive: false });
    assert.equal(failed.data?.liveOverlay?.observedAsOf, payday, 'and a failed refresh shows the payday\'s own reading');
    for (const [what, seen] of [['the page', good.data], ['the page after a failed refresh', failed.data], ['the archive', store.rows]])
      assert.doesNotMatch(JSON.stringify(seen), /billPieces|"seal"/, what + ' holds nothing of the answer');
  } finally { await feed.close(); }
});
