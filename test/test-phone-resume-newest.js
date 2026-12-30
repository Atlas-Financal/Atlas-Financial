'use strict';
// A19. Invented reading, real page scripts in the recording DOM. No provider,
// filesystem data, or real account access: a passive authenticated status
// read is the only data route a resumed page may ask. Numbers are untouched.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadStackPage } = require('./lib/budget-page-harness');
const fixture = require('./fixtures/figures-inputs/stack-card-summary.json').data;
const OLD = '2026-08-20T18:00:00.000Z', NEW = '2026-08-21T18:00:00.000Z';
const old = structuredClone(fixture), fresh = structuredClone(old);
fresh.meta.asOf = '2026-08-21';
Object.assign(fresh.liveOverlay, { fetchedAt: NEW, observedAt: NEW, effectiveAsOf: '2026-08-21', observedAsOf: '2026-08-21' });
// Once the server's recent-current window has passed it serves the same
// newest compatible picture dated, even before any later observation attempt.
const retained = structuredClone(fresh);
retained.liveOverlay.retainedRefresh = { observedAt: NEW, asOf: '2026-08-21',
  attempt: { source: null, qualified: false, checkedAt: null, attemptedAt: null, reason: 'current-observation-unavailable' } };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const read = data => Promise.resolve({ status: 200, ok: true, headers: new Headers({ 'X-Atlas-Observation-Qualified': data?.liveOverlay?.retainedRefresh ? 'false' : 'true' }), json: async () => structuredClone(data) });
async function prove(candidate) {
  let now = Date.parse(OLD), reply = candidate, dataRequests = [], events = {}, clocks = [];
  class PhoneClock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const page = await loadStackPage({ data: old, globals: {
    Date: PhoneClock,
    addEventListener(type, fn) { (events[type] ||= []).push(fn); },
    setInterval(fn) { clocks.push(fn); return null; },
    fetch(url) {
      const route = String(url);
      if (!route.startsWith('/data.json')) return read(null);
      dataRequests.push(route);
      if (dataRequests.length === 1) return read(old);
      if (reply === null) return { status: 401, ok: false };
      if (route !== '/data.json?refresh=status') throw Error('resume tried to start a provider refresh');
      return read(reply);
    },
  } });
  assert.equal(page.status(), 'rendered');
  const app = vm.runInContext('App', page.sandbox), doc = page.document;
  assert.equal(app.data.liveOverlay.fetchedAt, OLD);
  const turn = hidden => {
    doc.hidden = hidden; doc.visibilityState = hidden ? 'hidden' : 'visible';
    for (const fn of doc.listeners.visibilitychange || []) fn({});
  };
  turn(true); now = Date.parse(NEW); clocks.forEach(fn => fn());
  assert.deepEqual(dataRequests, ['/data.json'], 'no unattended read while asleep');
  turn(false); for (const fn of events.focus || []) fn({});
  for (let i=0; i<60 && app.data.liveOverlay.fetchedAt !== NEW; i++) await pause(10);
  assert.deepEqual(dataRequests, ['/data.json', '/data.json?refresh=status'], 'on pickup ask server status once, not an ordinary open or force');
  assert.equal(app.data.liveOverlay.fetchedAt, NEW, 'newest retained reading installed in the same page');
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectedKey(), '2026-08-14', 'current period stayed selected');
  const shown = app.data, before = page.blockHtml('waterfall');
  // The next pickup finds an older response. It cannot overwrite known newer figures.
  now += 10000; reply = old; turn(true); turn(false); await pause(100);
  assert.equal(dataRequests.at(-1), '/data.json?refresh=status');
  assert.equal(dataRequests.length, 3, 'one status per pickup');
  assert.equal(app.data, shown);
  assert.equal(page.blockHtml('waterfall'), before);
  // A newly served but dated picture after the grace has passed must never reset the page's age.
  now = Date.parse('2026-08-24T18:00:00.000Z'); turn(true); clocks.forEach(fn=>fn());
  assert.ok(doc.documentElement.getAttribute('data-page-day-passed'));
  reply = structuredClone(candidate);
  reply.liveOverlay.fetchedAt = '2026-08-21T18:30:00.000Z';
  reply.liveOverlay.observedAt = reply.liveOverlay.fetchedAt;
  if(reply.liveOverlay.retainedRefresh) reply.liveOverlay.retainedRefresh.observedAt=reply.liveOverlay.fetchedAt;
  turn(false); await pause(100);
  assert.equal(app.data.liveOverlay.fetchedAt,'2026-08-21T18:30:00.000Z');
  assert.ok(doc.documentElement.getAttribute('data-page-day-passed'), 'an old passive reading does not erase the dated notice');
  // A 401 on pickup is an authentication refusal, never an old-page fallback.
  now += 10000; reply = null; turn(true); turn(false); await pause(100);
  assert.equal(page.sandbox.location.href, '/login');
  assert.ok(doc.created.some(el=>el.textContent==='Sign in to view Budget.'));
  assert.deepEqual(page.errors, []);
  console.log('PASS phone resume: no unattended read, one status on pickup, newest reading in place, no rollback');
}
(async () => { await prove(fresh); await prove(retained); process.exit(0); })().catch(error => { console.error(error); process.exit(1); });
