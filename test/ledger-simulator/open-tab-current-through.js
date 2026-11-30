'use strict';

// #1718 item 1 (OD-068): a tab left open must not call itself old while a reload would bring the same reading back as
// "Now". Lunch Money gives one bank update a day, so the page's server entry (`Live.applyForServer`) keeps a reading
// current through the household day after its balance day. The page's day watcher (`public/app.js`) used to mark the
// tab dated at the first household-day change, whatever the reading.
//
// The simulator's invented household, served through `Live.applyForServer`, then the page's own watcher code run on
// that served data with a stopped clock (no request, no reload, as in the browser):
//
//   - loaded on D with a reading dated D: still current on D + 1 (a reload on D + 1 is "Now", dated D, the same
//     balances); dated on D + 2 (a reload then is a dated view);
//   - loaded on D + 1 with the same reading (dated D): dated on D + 2, as before (control);
//   - loaded on D + 1 with a posting dated D + 1 beside it (the reading is held, not current): dated on D + 2, at the
//     first day change, as before (control);
//   - overnight into payday (the invented payday fixture): loaded the day before payday with that day's reading, the
//     tab is dated on payday. A reload then keeps the same bank reading but opens the new pay period and its actions
//     (#1717), so the ended period must not stay current (ChatGPT Stand-in finding on #1827).
//
// The expectations are written from OD-068's day rule here, not read from the watcher. Invented household only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { world, date } = require('./household');
const { fetchPayload } = require('./transport');
const Live = require('../../scripts/live-plan');
const Memory = require('../../scripts/server-observation-memory');
const Forecast = require('../../public/forecast');
const Payday = require('./payday-previous-day-budget');

const ROOT = path.join(__dirname, '..', '..');
const IDENTITY = path.join(ROOT, 'docs', 'connectivity', 'transaction-identity.json');

// The page's own watcher, loaded from app.js with a stopped clock and a tiny document, given the served data.
function tab(data, loadedAt) {
  const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const start = app.indexOf('function householdDayNow()');
  const end = app.indexOf('/* ------------------------------------------------------------------ boot */');
  assert.ok(start > 0 && end > start, 'the day watcher is present in app.js');
  let now = Date.parse(loadedAt);
  class FakeDate extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }
  const intervals = [], attrs = {};
  let requests = 0, reloads = 0;
  const document = {
    documentElement: { setAttribute(n, v) { attrs[n] = v; }, getAttribute: n => attrs[n] || '' },
    body: { firstChild: null, insertBefore() {} },
    createElement: () => ({ setAttribute() {}, append() {}, addEventListener() {} }), createTextNode: text => ({ text }),
    querySelector: () => null, addEventListener() {}, visibilityState: 'visible' };
  const ctx = vm.createContext({ Intl, Date: FakeDate, document, addEventListener() {},
    setInterval: fn => { intervals.push(fn); return null; }, confirm: () => false,
    fetch() { requests++; return Promise.reject(new Error('no request expected')); }, location: { reload() { reloads++; } },
    SERVED: data, FORECAST: Forecast });
  // The page's own getter, as the boot wires it. On main there is none; the watcher then only knows the day it loaded.
  vm.runInContext(app.slice(start, end)
    + '\nwatchHouseholdDay(() => (typeof extendableCurrentDay === "function" ? extendableCurrentDay(SERVED, FORECAST)'
    + ' : typeof shownCurrentDay === "function" ? shownCurrentDay(SERVED) : null));', ctx);
  return {
    at(instant) { now = Date.parse(instant); intervals.forEach(fn => fn()); return attrs['data-page-day-passed'] || null; },
    quiet: () => requests === 0 && reloads === 0,
  };
}

async function proveOpenTabCurrentThrough(seed = 73, day = 5) {
  const input = world(seed, day, []);
  const sameDay = await fetchPayload(input.payload, day, null);
  const realRead = fs.readFileSync;
  fs.readFileSync = function (file, ...args) {
    if (typeof file === 'string' && path.resolve(file) === IDENTITY) return JSON.stringify(input.identity);
    return realRead.call(this, file, ...args);
  };
  const serve = async payload => {
    const env = { ATLAS_LIVE_OVERLAY: 'live', LUNCHMONEY_ACCESS_TOKEN: 'SYNTHETIC-CREDENTIAL-CANARY',
      ATLAS_LUNCHMONEY_API_BASE: 'http://127.0.0.1:9/v2', ATLAS_LIVE_OVERLAY_NOW: payload.fetchedAt,
      ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...input.accountMap, scope: 'live' }) };
    let check = null;
    const log = console.log, error = console.error;
    console.log = console.error = () => {};
    try {
      const data = await Live.applyForServer(structuredClone(input.data), env,
        { evidence: { schema: Memory.SCHEMA, payload: Memory.sourceInputs(payload) }, onObservation: v => { check = v; } });
      return { data, current: !!check && check.qualified === true };
    } finally { console.log = log; console.error = error; }
  };
  const afternoon = d => date(d) + 'T20:00:00.000Z'; // early afternoon in Vancouver
  const nextDayRead = d => ({ ...structuredClone(sameDay), fetchedAt: afternoon(d),
    transactionWindow: { ...sameDay.transactionWindow, endDate: date(d) } });
  try {
    // Loaded on D with a reading dated D.
    const own = await serve(sameDay);
    assert.deepEqual([own.current, own.data.meta.asOf], [true, date(day)], 'precondition: the page loads on D showing a current reading dated D');
    const reload = await serve(nextDayRead(day + 1));
    assert.deepEqual([reload.current, reload.data.meta.asOf], [true, date(day)],
      'precondition: a reload on D + 1 brings the same reading back as current (OD-068)');
    const twoDays = await serve(nextDayRead(day + 2));
    assert.equal(twoDays.current, false, 'precondition: a reload on D + 2 is not current');

    const t1 = tab(own.data, afternoon(day));
    assert.equal(t1.at(afternoon(day)), null, 'control: the day it loaded, nothing is marked');
    assert.equal(t1.at(afternoon(day + 1)), null,
      '#1718: on D + 1 the tab stays current, as a reload would show it, and does not say the page is old');
    assert.equal(t1.at(afternoon(day + 2)), date(day), 'on D + 2 the tab marks itself dated, as a reload would show it');
    assert.ok(t1.quiet(), 'the watcher makes no request and never reloads');

    // Control: loaded on D + 1 showing the same (previous-day) reading: dated on D + 2, as before.
    const t2 = tab(reload.data, afternoon(day + 1));
    assert.equal(t2.at(afternoon(day + 1)), null, 'control: the day it loaded, nothing is marked');
    assert.equal(t2.at(afternoon(day + 2)), date(day + 1), 'control: the next day the previous-day page is dated, as before');

    // Control: loaded on D + 1 with a posting dated D + 1 beside the balances. The reading is held (not current), so
    // the tab has no current reading and is dated at the first day change, as before.
    const later = nextDayRead(day + 1);
    const purchase = structuredClone(later.transactions.find(row => !row.is_pending && Number(row.amount) > 0));
    purchase.id = 99917001;
    purchase.date = date(day + 1);
    later.transactions.push(purchase);
    const held = await serve(later);
    assert.equal(held.current, false, 'precondition: the reading with a later posting is held');
    const t3 = tab(held.data, afternoon(day + 1));
    assert.equal(t3.at(afternoon(day + 2)), date(day + 1), 'control: a held reading is dated at the first day change');
  } finally {
    fs.readFileSync = realRead;
  }
  await provePaydayDated();
}

// Overnight into payday, on the invented payday fixture through the page's server entry.
async function provePaydayDated() {
  const { YESTERDAY, PAYDAY } = Payday;
  const realRead = fs.readFileSync;
  fs.readFileSync = (file, ...args) => {
    if (typeof file === 'string' && path.resolve(file) === Payday.IDENTITY) return JSON.stringify(Payday.IDENTITY_RULES);
    return realRead.call(fs, file, ...args);
  };
  const quiet = async fn => { const log = console.log, error = console.error; console.log = console.error = () => {};
    try { return await fn(); } finally { console.log = log; console.error = error; } };
  try {
    const loaded = await quiet(() => Payday.serve(Payday.bankReading({ requestDay: YESTERDAY })));
    assert.deepEqual([loaded.observation.qualified, loaded.data.meta.asOf], [true, YESTERDAY],
      'precondition: the day before payday the page loads a current reading of that day');
    const reload = await quiet(() => Payday.serve(Payday.bankReading()));
    assert.deepEqual([reload.observation.qualified, reload.data.meta.asOf], [true, YESTERDAY],
      'precondition: on payday a reload keeps the same bank reading current (OD-068)');
    assert.equal(Forecast.spendingCycle(reload.data.plan, PAYDAY).start, PAYDAY,
      'precondition: payday opens a new pay period, which the reload shows (#1717)');
    assert.notEqual(Forecast.spendingCycle(loaded.data.plan, YESTERDAY).start, PAYDAY, 'precondition: the loaded page shows the ended period');
    const open = tab(loaded.data, YESTERDAY + 'T20:00:00.000Z');
    assert.equal(open.at(YESTERDAY + 'T20:00:00.000Z'), null, 'control: the day it loaded, nothing is marked');
    assert.equal(open.at(PAYDAY + 'T20:00:00.000Z'), YESTERDAY,
      '#1827 finding: on payday the open tab is dated, never keeping the ended pay period current');
    assert.ok(open.quiet(), 'the watcher makes no request and never reloads');
  } finally {
    fs.readFileSync = realRead;
  }
}

module.exports = { proveOpenTabCurrentThrough };

if (require.main === module) {
  proveOpenTabCurrentThrough().then(() => console.log('PASS open tab stays current while a reload would (#1718 item 1)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
