'use strict';

// Invented release journal, with the old Travel and Cash Back payments of Nov 30 replaced
// by 40.00 to Travel. Open on Travel: 233.10 + 359.64 + 124.63 - 150.00 - 100.00
// - 40.00 = 427.37. Savings settled the separate trip. The 40.00 also meets that much
// of the 60.00 minimum, and is inside purchases that the earlier Budget already counted.
// Nov 20: 3,237.40 - 337.49 - 1,100.00 - 800.00 - 70.00 = 929.91 running.
// Finished: Budget spent 518.63, so 1,211.28 before the 1,100.00 sweep shown as Surplus.
// Dec 4: 3,150.00 - 195.50 - 1,100.00 - 800.00 - 55.00 - 45.00 - 60.00 = 894.50
// before the two everyday minimums. Of the 35.00 on payday, 20.00 meets the rest of
// Travel's minimum and 15.00 exceeds it. The whole payment is within the purchases
// already counted. Cash Back still holds 30.00: 894.50 - 30.00 = 864.50.
// The second period's continuation settles its other bills at plan, explicitly pays
// the Cash Back minimum, and spends 800.00 directly from Weekly. No sweep follows it.

const assert = require('node:assert/strict');
const path = require('node:path');
process.env.ATLAS_REPLAY_ROOT = path.join(__dirname, '..');
const J = require('./release-replay/journal');
const { readPage } = require('./release-replay/page');
const Atlas = require('./release-replay/atlas');
const { World } = Atlas;
const Auto = require('../scripts/period-history-auto-capture');
const { environment } = require('./test-server-observation-memory');

const EARLIER = J.PERIODS[2];
const CURRENT = J.PERIODS[3];
const NEXT = J.PERIODS[4].start;

function journal() {
  const category = 'Minimum payment - ' + World.ACCOUNT.cashback.label;
  World.ACCOUNT.cashback.minimum = category;
  World.CATEGORIES.push({ ...World.CATEGORIES.at(-1), id: World.CATEGORIES.at(-1).id + 1, name: category });
  const opening = J.LINES.filter(row => row.d <= CURRENT.start && !(row.what === 'buy' && row.d === CURRENT.start)
    && !(row.d === '2026-11-30' && row.what === 'cardpay'));
  const continuation = J.LINES.filter(row => row.d > CURRENT.start && row.d <= NEXT &&
    (['pay', 'bill'].includes(row.what) || row.salaryMove ||
      (row.what === 'cardpay' && row.minimum && !row.automatic))).map(row => ({ ...row }));
  for (const row of continuation) {
    if (row.bill === 'gas') Object.assign(row, { amount: 9600, ledgerSaysMissing: false });
    if (row.bill === 'internet') row.d = row.due;
  }
  J.LINES.splice(0, J.LINES.length, ...opening, ...continuation,
    { id: 790102, d: '2026-11-30', what: 'cardpay', amount: 4000, from: 'bills', to: 'travel' },
    { id: 790104, d: CURRENT.start, what: 'cardpay', amount: 3500, from: 'bills', to: 'travel' },
    { id: 790106, d: '2026-12-11', what: 'move', amount: 80000, from: 'bills', to: 'spend' },
    { id: 790108, d: '2026-12-12', what: 'buy', amount: 80000, from: 'spend', cat: 'Groceries' },
    { id: 790110, d: '2026-12-14', what: 'cardpay', amount: 3000, from: 'bills', to: 'cashback', minimum: true });
}

function canonical(day) {
  const doc = World.canonical(day);
  for (const card of ['travel', 'cashback', 'emerald']) {
    const obligation = doc.plan.obligations.find(row => row.id === card + '-minimum');
    obligation.statementOccurrences = ['2026-11', '2026-12'].map(month => {
      const due = month + '-' + String(obligation.day).padStart(2, '0');
      return { dueDate: due, scheduledDate: due, minimum: card === 'travel' && month === '2026-12' ? 60 : obligation.amount,
        currency: 'cad', confidence: 'confirmed', dateConfidence: 'confirmed' };
    });
  }
  return doc;
}

async function shown(data, period) {
  const page = await Atlas.loadStackPage({ data });
  assert.equal(page.selectPeriod(period.start), period.start);
  return readPage(page).lines.surplus;
}

const saved = (archive, period) => {
  const value = archive.rows.find(row => row.content.kind === 'closing' && row.content.period.start === period.start)
    ?.content.publication.closeStackSurplus.amount;
  return value == null ? null : Math.round(value * 100);
};

async function main() {
  journal();
  const feed = await World.provider();
  const refresh = Atlas.archive();
  const timer = Object.assign(Atlas.archive(), { claimWindow: async () => true, onLoss: () => () => {} });
  const server = Atlas.server(feed.base, refresh);
  const read = async (day, archive = false) => {
    feed.day(day);
    const result = await server.read(day, { canonical: canonical(day), archive, history: false });
    assert.ifError(result.error);
    assert.equal(result.data.liveOverlay?.observedAsOf, day);
    return result;
  };
  const timed = async (day, period) => {
    const at = day + 'T22:00:00.000Z';
    const env = { ...environment(feed.base), ATLAS_LIVE_OVERLAY_NOW: at,
      ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(World.ACCOUNT_MAP) };
    return Auto.runOnce({ canonical: canonical(day), env, period, windowStart: at,
      openStore: async () => timer, now: () => new Date(at) });
  };
  try {
    const earlierOpen = await read(EARLIER.end);
    const payday = await read(CURRENT.start, true);
    const earlierTimer = await timed(CURRENT.start, EARLIER);
    await read(CURRENT.end);
    // The last receipt is visible when the manually kept card updates.
    const closeDay = '2026-12-21';
    const finished = await read(closeDay, true);
    const currentTimer = await timed(closeDay, CURRENT);
    const actual = {
      earlier: [await shown(earlierOpen.data, EARLIER), await shown(payday.data, EARLIER), saved(refresh, EARLIER), saved(timer, EARLIER)],
      current: [await shown(payday.data, CURRENT), await shown(finished.data, CURRENT), saved(refresh, CURRENT), saved(timer, CURRENT)],
    };
    Atlas.say(JSON.stringify({ actual, refresh: server.codes, timer: [earlierTimer.closing, currentTimer.closing] }));
    assert.deepEqual(actual, { earlier: [92991, 110000, 110000, 110000], current: [86450, 86450, 86450, 86450] },
      'running page, finished page, refresh save, timer save');
  } finally {
    await feed.close();
  }
}

main().catch(error => { Atlas.say(error.stack); process.exitCode = 1; });
