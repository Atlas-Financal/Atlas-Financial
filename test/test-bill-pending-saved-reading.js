'use strict';
/* OD-089: a pending payment that is tied to a bill pays it. The reading that says so must save, and its saved copy must give the same
 * picture, although the copy never keeps the 200-day history (test-bill-pieces-saved-reading.js, the same for posted payments).
 * The invented household of test/release-replay, period Oct 23 to Nov 5, payday Nov 6, with two bills changed:
 *   streaming, plan 18.99, linked and tagged: 17.00 pending on Nov 2 and 3, posted at 16.00 on Nov 4;
 *   the phone, 88.00 always paid as two pieces: 50.00 pending on Nov 2 and 3, posted at 48.00 on Nov 4, and 38.00 pending
 *   on Nov 4, posted on Nov 5.
 * By hand: all bills 24.50 + 142.00 + 64.00 + 17.00 + 88.00 = 335.50, of which paid 24.50 + 142.00 + 64.00 + 17.00 + the pending 50.00 =
 * 297.50; on Nov 4, with 16.00 and 48.00 + 38.00, all 332.50 and all of it paid. Surplus on Nov 2: 3,200.00 - 335.50 - 1,100.00 mortgage
 * - 800.00 budget - 70.00 credit = 894.50. On Nov 3 a 55.00 card minimum, due next period, leaves Bills: 894.50 - 55.00 = 839.50, and on
 * Nov 4 842.50 (Amendment 3.11: the money counts in the period and on the day it leaves Bills).
 * Then the same with streaming known by its shop and its history only, 18.00 pending and 19.00 posted: 336.50, paid 298.50, Surplus
 * 893.50 and on Nov 3 838.50; on Nov 4 335.50 and 839.50.
 * The posted rows name the pending ones, as the bank's do: without that reference the server keeps the older reading for a day (a
 * payment that vanished, Memory lostPurchases).
 * `node test/test-bill-pending-saved-reading.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
// An invented engine commit, so a tree without git can save a close (as test-bill-pieces-save-close.js).
if (!require('node:fs').existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const Atlas = require('./release-replay/atlas');
const { readPage, facts } = require('./release-replay/page');
const { wholeCents } = require('./lib/whole-dollars');
const { World } = Atlas;
const Live = require('../scripts/live-plan');
const History = require('../scripts/private-period-history');
const Helpers = require('./test-server-observation-memory');

const PERIOD = '2026-10-23', PIECE = 990001, SUB = 990011;
const SHOPS = ['INVENTED PHONE CO', 'INVENTED STREAMING'];
const inPlay = row => SHOPS.includes(row.payee) && row.date >= '2026-11-01' && row.date < '2026-12-01';
// What the feed shows of the two bills on a day, in place of the journal's own rows, and what the bank then holds more than the journal.
function shown(day, like, [pending, posted], tie, both) {
  const row = (shop, id, date, amount, waits, was) => ({ ...like(shop), ...(shop === SHOPS[1] ? tie : {}), id, date, amount: amount.toFixed(4), to_base: amount, is_pending: waits, status: waits ? 'pending' : 'reviewed',
    plaid_metadata: { transaction_id: 'invented-' + id, ...(was ? { pending_transaction_id: 'invented-' + was } : {}) } });
  const first = [row(SHOPS[0], PIECE, both === 'one' ? '2026-11-03' : '2026-11-02', 50, true), row(SHOPS[1], SUB, '2026-11-02', pending, true)];
  if (day < '2026-11-04') return first;
  return [...(both && day < '2026-11-05' ? first : []), row(SHOPS[0], PIECE + 1, '2026-11-04', 48, false, PIECE), row(SHOPS[1], SUB + 1, '2026-11-04', posted, false, SUB),
    ...(both === 'one' ? [] : [day < '2026-11-05' ? row(SHOPS[0], PIECE + 2, '2026-11-04', 38, true) : row(SHOPS[0], PIECE + 3, '2026-11-05', 38, false, PIECE + 2)])];
}
// The 55.00 card minimum that leaves Bills on Nov 3, in cents (Amendment 3.11).
const MINIMUM = 5500;
const HOLDS = { '2026-11-03': () => 50, '2026-11-04': posted => 40 - posted, '2026-11-06': posted => 20.99 - posted };
const LINKED = [17, 16], BARE = [18, 19], NO_TIE = { recurring_id: null, tag_ids: [], notes: null };
async function household(paid = LINKED, tie = {}, both = false) {
  const feed = await World.provider(), setDay = feed.day;
  let day;
  const like = shop => World.ledger('2026-12-31').find(row => row.payee === shop && row.date >= '2026-11-01');
  feed.day = value => { day = value; setDay(value); };
  feed.spoil({
    accounts({ plaid }) {
      const bills = plaid.find(row => row.id === World.ACCOUNT.bills.pid), held = Number(bills.balance) + (HOLDS[day]?.(paid[1]) || 0);
      Object.assign(bills, { balance: held.toFixed(4), to_base: held });
    },
    // The feed asks for the pending rows alone, and for everything between two dates.
    transactions(rows) {
      const wanted = shown(day, like, paid, tie, both), onlyPending = rows.every(row => row.is_pending);
      const reaches = onlyPending || rows.some(row => row.date >= '2026-11-01');
      return rows.filter(row => !inPlay(row)).concat(reaches ? wanted.filter(row => !onlyPending || row.is_pending) : []);
    },
  });
  return feed;
}
const bills = data => ['phone@2026-11-03', 'streaming@2026-11-02'].map(key => {
  const [id, date] = key.split('@'), rows = data.liveOverlay.currentPeriodActuals.representedActuals.filter(row => row.id === id && row.date === date);
  return [rows.reduce((sum, row) => sum + row.actual, 0), rows.some(row => row.morePieces === true), rows.some(row => row.pending === true)];
});
async function pictured(data, start) {
  const page = await Atlas.loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  if (start) assert.equal(page.selectPeriod(start), start);
  return readPage(page);
}
// After a failed refresh the Bills account is rightly not called "now".
const figures = page => Object.fromEntries(Object.entries(facts(page)).map(([name, value]) => [name, name === 'card billsacct' ? String(value).replace(/ now$/, '') : value]));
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

for (const [name, paid, tie, both] of [['linked and tagged', LINKED, {}], ['known by its shop and its history only', BARE, NO_TIE],
  ['linked and tagged, on Nov 4 with the pending rows still in the list', LINKED, {}, true]]) test('pending on Nov 2 and 3, posted on Nov 4 at another amount, one bill ' + name
  + ': every reading saves and reads back as the open page, and the close is saved', async () => {
  const [first, last] = paid, cents = value => Math.round(value * 100);
  const PENDING = [[50, true, true], [first, false, true]], MIXED = [[86, true, true], [last, false, false]], DONE = [[86, false, false], [last, false, false]];
  const feed = await household(paid, tie, both), store = Atlas.archive(), server = Atlas.server(feed.base, store);
  try {
    for (const [day, wanted, phone, streaming, all, owed, surplus] of [
      ['2026-11-02', PENDING, [5000, 3800], cents(first), 31850 + cents(first), 3800, 91150 - cents(first)],
      ['2026-11-03', PENDING, [5000, 3800], cents(first), 31850 + cents(first), 3800, 91150 - cents(first) - MINIMUM],
      ['2026-11-04', MIXED, [8600, null], cents(last), 31650 + cents(last), 0, 91350 - cents(last) - MINIMUM], ['2026-11-06', DONE],
    ]) {
      feed.day(day);
      const good = await server.read(day, { archive: day === '2026-11-06' });
      assert.equal(good.data?.liveOverlay?.observedAsOf, day, day + ': today\'s reading is served');
      assert.deepEqual(bills(good.data), wanted, day + ': the two bills');
      feed.fail(true);
      const failed = await server.read(day, { hour: 'T22:30:00.000Z', archive: false });
      feed.fail(false);
      assert.ok(failed.data?.liveOverlay?.retainedRefresh, day + ': the failed refresh shows a saved reading');
      assert.equal(failed.data.liveOverlay.observedAsOf, day, day + ': and it is that day\'s, not an older one');
      const spent = good.data.liveOverlay.currentPeriodActuals.transactions.filter(tx => /^2026-11-0[245]$/.test(tx.date) && tx.categoryLabel === 'Utilities' && tx.representedBill !== true);
      assert.deepEqual(spent, [], day + ': no payment of the two bills is spending');
      const start = day === '2026-11-06' ? PERIOD : null;
      const open = await pictured(good.data, start), saved = await pictured(failed.data, start);
      assert.deepEqual(figures(saved), figures(open), day + ': the saved reading prints every figure of the open page');
      const row = open.bills['phone@2026-11-03'], sub = open.bills['streaming@2026-11-02'];
      if (start) assert.deepEqual([row.amount, row.paid, sub.amount, sub.paid], [8600, true, cents(last), true], 'the closed period shows both paid at what was posted: ' + row.text);
      else {
        assert.deepEqual(row.paid ? [row.amount, null] : [row.part.paid, row.part.left], phone, day + ': the phone, ' + row.text);
        assert.deepEqual([sub.amount, sub.paid], [streaming, true], day + ': streaming, ' + sub.text);
        assert.deepEqual([open.lines.bills, open.lines.surplus], [all, surplus].map(wholeCents), day + ': all bills, and Surplus, in whole dollars');
        // The Bills card counts a pending piece as a posted one: 50 of the 88, never 138. Its two figures are whole dollars.
        for (const [part, value] of [['a', all - owed], ['b', all]]) assert.ok(Math.abs(open.heads.bills[part] - value) < 100, `${day}: the Bills card, ${value} by hand, prints ${open.heads.bills.text}`);
      }
    }
    assert.deepEqual(store.rows.filter(row => row.content.kind === 'closing').map(row => row.content.period.start), [PERIOD], 'the period closed and was saved');
  } finally { await feed.close(); }
});

test('the first piece, pending on the due date, has posted with its pending row still in the list: the copy keeps the 40 that is still due', async () => {
  const feed = await household(LINKED, {}, 'one'), day = '2026-11-04';
  try {
    const live = await reading(feed, day);
    assert.deepEqual(bills(live.data), [[48, true, false], [16, false, false]]);
    assert.ok(live.check.evidence, 'the reading is saved');
    assert.deepEqual((await reading(feed, day, live.check.evidence)).data, live.data, 'the copy gives the same picture');
  } finally { await feed.close(); }
});

test('the saved copy of a pending payment: the same picture, and a changed one is refused', async () => {
  const feed = await household(), day = '2026-11-03';
  try {
    const live = await reading(feed, day);
    assert.ok(live.check.evidence, 'the reading is saved');
    const { evidence } = live.check;
    assert.equal(Object.hasOwn(evidence.payload, 'amountHistory'), false, 'the history itself is not kept');
    const kept = evidence.payload.billPieces.map(answer => answer.billId + '@' + answer.date);
    assert.deepEqual(kept.filter((key, i) => kept.indexOf(key) !== i), [], 'no answer is kept twice');
    assert.deepEqual((await reading(feed, day, evidence)).data, live.data, 'the copy gives the same picture');
    const archived = payload => History.capture({ data: World.canonical(day), payload, accountMap: World.ACCOUNT_MAP, identity: World.IDENTITY, periods: [] });
    assert.doesNotThrow(() => archived(evidence.payload), 'the copy can be archived');
    for (const [bill, id, other] of [['phone', PIECE, SUB], ['streaming', SUB, PIECE]]) {
      const payment = payload => payload.transactions.find(tx => tx.id === id);
      for (const [name, edit] of [
        ['its amount', (row, payload) => { payment(payload).amount = '49.0000'; }],
        ['its date', (row, payload) => { payment(payload).date = '2026-11-01'; }],
        ['a payment that is gone', (row, payload) => { payload.transactions = payload.transactions.filter(tx => tx.id !== id); }],
        ['pending turned into posted', (row, payload) => { Object.assign(payment(payload), { is_pending: false, status: 'reviewed' }); }],
        ['the payment of another bill', row => { row.ids = [String(other)]; }],
        ['the bill', row => { row.billId = 'hydro'; }],
        ['how many pieces', row => { row.usual += 1; }],
      ]) {
        const copy = structuredClone(evidence), row = copy.payload.billPieces.find(answer => answer.billId === bill && answer.ids.includes(String(id)));
        edit(row, copy.payload);
        assert.ok(refused(await reading(feed, day, copy)), bill + ': refused after a change to ' + name);
        assert.throws(() => archived(copy.payload), /^Error: (history-forecast-capture-failed|observation-input-invalid)$/, bill + ': nor can it be archived, ' + name);
      }
    }
  } finally { await feed.close(); }
});
