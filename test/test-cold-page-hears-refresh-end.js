'use strict';
// A page without figures asks the running refresh for the dated picture every other time, and in between only to hear when it is over.
// Invented page data; the real page code decides what to ask.
const assert = require('node:assert/strict'), vm = require('node:vm');
const { loadStackPage } = require('./lib/budget-page-harness');
const fixture = require('./fixtures/figures-inputs/stack-card-summary.json').data;
const AT = Date.parse('2026-08-20T18:30:00Z');
const reply = (data, headers = {}) => Promise.resolve({ status: 200, ok: true, headers: new Headers(headers), json: async () => structuredClone(data) });
const cold = structuredClone(fixture);
cold.liveOverlay = { applied: false, operatingPlan: 'unavailable', reason: 'provider-unavailable' };
const dated = structuredClone(fixture);
dated.liveOverlay.retainedRefresh = { observedAt: '2026-08-20T10:00:00.000Z' };
const newer = structuredClone(fixture);
newer.liveOverlay.fetchedAt = newer.liveOverlay.observedAt = '2026-08-20T18:20:00.000Z';

async function run(pictureAt, over) {
  let now = AT;
  const asked = [], waits = [];
  class PageClock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const page = await loadStackPage({ data: cold, globals: { Date: PageClock, navigator: { userAgent: 'node', onLine: true },
    setTimeout(fn, ms) { if (ms >= 200 && ms < 8000) { waits.push(ms); return setTimeout(() => { now += ms; fn(); }, 2); } return setTimeout(fn, ms); },
    fetch(url, options) {
      if (String(url) !== '/data.json?refresh=status') return reply(String(url).startsWith('/data.json') ? cold : null, { 'X-Atlas-Refresh-State': 'running' });
      const follow = new Headers(options.headers || {}).get('X-Atlas-Follow') === 'figures', turn = asked.push(follow ? 'follow' : 'picture');
      if (turn >= over) return reply(newer, { 'X-Atlas-Observation-Qualified': 'true', 'X-Atlas-Refresh-Admission': 'eligible-for-display' });
      if (follow) return reply({}, { 'X-Atlas-Refresh-State': 'running', 'X-Atlas-Follow': 'held' });
      return reply(turn >= pictureAt ? dated : cold, { 'X-Atlas-Refresh-State': 'running' });
    } } });
  const app = vm.runInContext('App', page.sandbox);
  for (let i = 0; i < 300 && asked.length < over; i++) await new Promise(done => setTimeout(done, 10));
  await new Promise(done => setTimeout(done, 100));
  return { asked, waits, shown: app.data };
}
(async () => {
  const never = await run(99, 6);
  assert.deepEqual(never.asked, ['picture', 'follow', 'picture', 'follow', 'picture', 'follow'], 'every other time, and never two waits in a row without asking for the picture');
  assert.equal(never.shown.liveOverlay.observedAt, newer.liveOverlay.observedAt, 'the finished refresh is shown');
  const late = await run(3, 6);
  assert.deepEqual(late.asked, ['picture', 'follow', 'picture', 'follow', 'follow', 'follow'], 'with the dated picture on the page it only follows');
  assert.equal(late.shown.liveOverlay.observedAt, newer.liveOverlay.observedAt);
  console.log('PASS a cold page asks for the picture every other time and hears the end of the refresh');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
