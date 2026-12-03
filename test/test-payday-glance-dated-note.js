'use strict';
// OD-3 (#821, owner 2026-11-11) on the payday cash glance: a dated or
// retained view shows the small "Last updated" line in place of the
// "Latest complete refresh ... Dated plan, not current balances" note
// whenever a Last updated line can print, and keeps the note when it cannot.
// Invented household only (test/fixtures/budget-surface-data.js), run through
// the saved-close drawing the Stack page uses (public/stack-saved-close.js),
// in a VM with the real app.js, bill-detail.js and stack-boot.js.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Fixture = require('./fixtures/budget-surface-data');
const Live = require('../scripts/live-plan');

let checks = 0;
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; };
const yes = (actual, label) => { assert.ok(actual, label); checks++; };

const stub = () => ({ innerHTML: '', value: '', dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} },
  addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, appendChild() {}, replaceChildren() {} });
const context = vm.createContext({ Forecast: require('../public/forecast'), console, setTimeout, clearTimeout, addEventListener() {},
  document: { getElementById: stub, querySelectorAll() { return []; }, addEventListener() {}, documentElement: { dataset: {}, style: {} } },
  localStorage: { getItem() { return null; }, setItem() {} }, location: { pathname: '/', search: '' } });
context.window = context; context.matchMedia = () => ({ matches: false, addEventListener() {} });
const script = name => fs.readFileSync(path.join(__dirname, '../public/' + name + '.js'), 'utf8');
vm.runInContext(script('app'), context); vm.runInContext('App.boot=()=>{};', context);
for (const name of ['bill-detail', 'stack-boot', 'stack-saved-close']) vm.runInContext(script(name), context);
const page = { context };
const quiet = fn => { const e = console.error; console.error = () => {}; try { return fn(); } finally { console.error = e; } };

const SYNC = '2026-08-20T17:30:00.000Z';
const failure = { source: 'provider', qualified: false, checkedAt: null,
  attemptedAt: '2026-08-21T07:02:00.000Z', reason: 'provider-unavailable' };
const served = (() => {
  const p = Fixture.payload(); p.accounts.forEach(a => { a.plaid_last_successful_update = SYNC; });
  return quiet(() => Live.fromObservation({ data: Fixture.canonical(), payload: p, accountMap: Fixture.map, identity: Fixture.identity }).data);
})();
eq(served.liveOverlay.currentPeriodActuals.lastSuccessfulSyncAt, SYNC, 'fixture carries a successful-sync instant');
const retained = Live.withLatestCompleteRefresh({ data: served, checkedAt: Fixture.payload().fetchedAt }, failure);
const noSync = structuredClone(retained); delete noSync.liveOverlay.currentPeriodActuals.lastSuccessfulSyncAt;
const invalidSync = structuredClone(retained); invalidSync.liveOverlay.currentPeriodActuals.lastSuccessfulSyncAt = '2026-08-20';
const unapplied = structuredClone(retained); unapplied.liveOverlay.applied = false;

const call = (expr, overlay) => { page.context.__overlay = overlay; return vm.runInContext(expr, page.context); };
// Independent expectation: the household-time formatting written out here,
// not the page's own formatter.
const expectedTime = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: 'short',
  day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(SYNC));
const dated = overlay => call('latestCompleteRefreshNote(__overlay)', overlay);

// 1. With a Last updated line: the glance shows that line only.
const withLine = call('glanceUpdatedNote(null, __overlay)', retained.liveOverlay);
eq(withLine, 'Last updated ' + expectedTime, 'retained view with a successful-sync instant shows only the Last updated line');
yes(!/Latest complete refresh|Dated plan, not current balances/.test(withLine), 'no dated-plan note when Last updated can print');
// 2. Without one: the note stays (never a dated view with no freshness line).
for (const [label, overlay] of [['no sync instant', noSync.liveOverlay], ['date-only sync value', invalidSync.liveOverlay],
  ['unapplied overlay', unapplied.liveOverlay]]) {
  const note = call('glanceUpdatedNote(null, __overlay)', overlay);
  eq(note, dated(overlay), label + ': the dated-plan note stays');
  yes(/Dated plan, not current balances/.test(note), label + ': the note still discloses the dated view');
}
// 3. Byte proof on the printed glance: only the note text changes.
const alloc = { available: 1375, asOf: Fixture.AS_OF };
const glanceWith = call('cashGlanceHtml(' + JSON.stringify(alloc) + ', __overlay)', retained.liveOverlay);
const glanceWithout = call('cashGlanceHtml(' + JSON.stringify(alloc) + ', __overlay)', noSync.liveOverlay);
eq(glanceWith.replace('Last updated ' + expectedTime, '@'), glanceWithout.replace(dated(noSync.liveOverlay), '@'),
  'cash glance: only the note text is replaced; amount and markup are unchanged');
// 4. Live (non-retained) views are untouched.
eq(call('glanceUpdatedNote(null, __overlay)', served.liveOverlay), call('glanceUpdatedNote(null, __overlay)', (() => {
  const o = structuredClone(served.liveOverlay); delete o.currentPeriodActuals.lastSuccessfulSyncAt; return o; })()),
  'a current (non-retained) view does not change with sync metadata');

console.log('PASS payday glance dated note (OD-3): ' + checks + ' checks');
