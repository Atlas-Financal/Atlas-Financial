'use strict';

// #1843: a previous-day bank reading (OD-068, the normal state after a late-evening bank sync) must not compute the
// whole Forecast twice per refresh. The page's server entry keeps a source-replay check: it re-evaluates the same
// reading and keeps replay evidence only when the answer is identical. A same-day reading's replay is answered from
// the refresh's one-operation evaluation; the previous-day view used to build a fresh one, so its replay recomputed
// the plan, roughly doubling the refresh.
//
// The simulator's invented household, read through the production paginated reader and served through
// `Live.applyForServer` with no replay evidence (a provider read, so the replay check runs):
//
//   - read on day D, every balance dated D: current, replay evidence kept, Forecast asked once (control);
//   - the same answer read on D + 1, nothing new: current, dated D, the same projected stock, replay evidence kept,
//     and Forecast asked once (the fix; twice on main);
//   - the same answer read on D + 2: not current (control: the rule is unchanged).
//
// Counting `Forecast.recommend` is the counted-work check: it does not depend on machine speed. The balances are the
// simulator's own projected stock, never read from the code under test. Invented household only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { world, date } = require('./household');
const { fetchPayload } = require('./transport');
const Live = require('../../scripts/live-plan');
const Observer = require('../../scripts/provider-observe');
const Forecast = require('../../public/forecast');

const IDENTITY = path.join(__dirname, '..', '..', 'docs', 'connectivity', 'transaction-identity.json');
const CASH = ['chequing-a', 'chequing-b', 'savings'];

async function provePreviousDayOneForecast(seed = 73, day = 5) {
  const input = world(seed, day, []);
  const sameDay = await fetchPayload(input.payload, day, null);
  const stock = Object.fromEntries(input.accountMap.mappings
    .filter(m => m.canonical && m.canonical.collection === 'cash' && CASH.includes(m.canonical.id))
    .map(m => [m.canonical.id, Number(input.payload.plaid_accounts.find(a => String(a.id) === String(m.providerAccountId)).balance)]));

  const restore = [];
  const replace = (target, key, value) => { const original = target[key]; target[key] = value; restore.push(() => { target[key] = original; }); };
  const realRead = fs.readFileSync;
  replace(fs, 'readFileSync', function (file, ...args) {
    if (typeof file === 'string' && path.resolve(file) === IDENTITY) return JSON.stringify(input.identity);
    return realRead.call(this, file, ...args);
  });
  let reading = null;
  // A provider read (no replay evidence passed in), so the server keeps its own replay check.
  replace(Observer, 'resolveLiveCredential', async () => ({ source: 'env', token: 'SYNTHETIC-CREDENTIAL-CANARY' }));
  replace(Observer, 'loadLiveAccountMap', () => ({ ...input.accountMap, scope: 'live' }));
  replace(Observer, 'fetchLunchMoneyLive', async () => structuredClone(reading));
  let calls = 0;
  const recommend = Forecast.recommend;
  replace(Forecast, 'recommend', function (...args) { calls++; return recommend.apply(this, args); });

  const serve = async payload => {
    reading = payload;
    calls = 0;
    let check = null;
    const log = console.log, error = console.error;
    console.log = console.error = () => {};
    let data;
    try {
      data = await Live.applyForServer(structuredClone(input.data), { ATLAS_LIVE_OVERLAY: 'live',
        ATLAS_LIVE_OVERLAY_NOW: payload.fetchedAt, [Observer.API_BASE_ENV]: 'http://127.0.0.1:9/v2' },
      { onObservation: v => { check = v; } });
    } finally { console.log = log; console.error = error; }
    const cash = Object.fromEntries(data.plan.startingCash.breakdown.filter(row => CASH.includes(row.id)).map(row => [row.id, row.value]));
    return { current: !!check && check.qualified === true, replayKept: !!check?.evidence, asOf: data.meta.asOf, cash, calls };
  };
  const later = d => ({ ...structuredClone(sameDay), fetchedAt: date(d) + 'T18:00:00.000Z',
    transactionWindow: { ...sameDay.transactionWindow, endDate: date(d) } });

  try {
    const own = await serve(sameDay);
    assert.deepEqual([own.current, own.replayKept, own.asOf, own.cash], [true, true, date(day), stock],
      'control: the same-day reading is current at the projected stock and keeps its replay evidence');
    assert.equal(own.calls, 1, 'control: a same-day refresh asks Forecast once, its replay check included');

    const next = await serve(later(day + 1));
    assert.deepEqual([next.current, next.replayKept, next.asOf, next.cash], [true, true, date(day), stock],
      'precondition: the previous-day reading is current, dated D, at the same stock, and keeps its replay evidence');
    assert.equal(next.calls, 1, '#1843: a previous-day refresh asks Forecast once, not again for its replay check');

    const stale = await serve(later(day + 2));
    assert.equal(stale.current, false, 'control: two household days later the reading is not current');
  } finally {
    for (const undo of restore.reverse()) undo();
  }
}

module.exports = { provePreviousDayOneForecast };

if (require.main === module) {
  provePreviousDayOneForecast().then(() => console.log('PASS previous-day refresh asks Forecast once (#1843)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
