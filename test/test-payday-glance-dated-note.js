'use strict';
// OD-3: Stack's freshness line is dated by the qualified sync or the retained observation.
// Invented data only.
const assert = require('node:assert/strict');
const Fixture = require('./fixtures/budget-surface-data');
const Live = require('../scripts/live-plan');
const { loadStackPage } = require('./lib/budget-page-harness');
const test = require('node:test');

let checks = 0;
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; };
const yes = (actual, label) => { assert.ok(actual, label); checks++; };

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

test('Stack keeps the successful or retained date and the same amounts', async () => {
  async function show(data) {
    const page = await loadStackPage({ data });
    eq(page.status(), 'rendered', 'the served fixture draws');
    return { line: page.document.__root.querySelector('[data-stack-updated]').textContent, html: page.blockHtml('waterfall') };
  }
  const synced = await show(retained);
  eq(synced.line, 'Aug 20, 11 a.m.', 'the time of the reading, in the household zone');
  const old = structuredClone(served);
  old.liveOverlay.currentPeriodActuals.lastSuccessfulSyncAt = '2026-08-19T17:30:00.000Z';
  eq((await show(old)).line, 'Aug 19, 10:30 a.m.', 'a bank sync of an earlier day dates the page instead');
  for (const doc of [noSync, invalidSync]) {
    const fallback = await show(doc);
    yes(/^Aug 20, /.test(fallback.line), 'the page uses the retained observation date');
    eq(fallback.html, synced.html, 'the alternate date source does not move a figure');
  }
  yes(/^Aug 20, /.test((await show(unapplied)).line), 'an unapplied overlay uses the retained observation date');
  const live = await show(served);
  eq(live.line, synced.line, 'the same reading prints the same in a current and retained view');
  console.log('PASS Stack dated refresh: ' + checks + ' checks');
});
