'use strict';
// While the server holds no picture after a start, every status poll of the page asked Forecast for a whole recommendation, always the same
// one, on the server's own thread and beside the refresh it waits for. It is worked out once and kept as long as the whole question is the
// same. What the page is told stays the same byte for byte: compared with the document worked out afresh each time.
// Invented figures; the real refresh controller, with a worker that has not answered yet (test/lib/test-admission-b-world.js).
const assert = require('node:assert/strict');
const { R, F, at, sample, controller, worker } = require('./lib/test-admission-b-world');
const Live = R('scripts/live-plan');

let asked = 0;
const recommend = F.recommend;
F.recommend = (...args) => { asked++; return recommend(...args); };
const count = ask => { const before = asked, value = ask(); return [value, asked - before]; };
const text = value => JSON.stringify(value);
const fresh = (canonical, reason = 'current-observation-unavailable') =>
  text(Live.withoutCompleteRefresh(Live.failedOverlay(structuredClone(canonical), reason, { quiet: true })));
// The server adds today's calendar day for the empty page's timeline. It follows the clock; everything else is the kept answer, byte for byte.
const told = (data, day) => {
  assert.equal(data.liveOverlay.calendarAsOf, day, 'the calendar day of this moment');
  const rest = structuredClone(data); delete rest.liveOverlay.calendarAsOf;
  return text(rest);
};
const wait = () => new Promise(resolve => setImmediate(resolve));

(async () => {
  // One plan object for all requests, as the server has it.
  const o = sample('prior'), served = structuredClone(o.canonical), canonical = () => served, c = controller(o);
  at('2026-10-14T18:00:30.000Z');
  const env = { ATLAS_LIVE_OVERLAY: 'live', ATLAS_PERIOD_HISTORY_CAPTURE: 'on' };
  const poll = (actor, plan = canonical()) => c.ctrl.servePage(plan, env, { refreshStatusOnly: true, browserActor: actor });
  const expected = fresh(o.canonical);

  // The page opens and starts a refresh; its worker is still busy. Two pages ask twenty times each.
  const [opened, first] = count(() => c.ctrl.servePage(canonical(), env, { browserActor: 'one', forceRefresh: true }));
  await wait();
  assert.equal(c.queue.length, 1, 'the refresh is running');
  assert.equal(told(opened, '2026-10-14'), expected, 'the first answer');
  assert.ok(first <= 1, 'the first answer asks at most once: ' + first);
  let polls = 0;
  for (let i = 0; i < 20; i++) for (const actor of ['one', 'two']) {
    const [data, runs] = count(() => poll(actor));
    assert.equal(told(data, '2026-10-14'), expected, 'the page is told the same');
    assert.equal(text(served), text(o.canonical), 'the plan itself is untouched');
    polls += runs;
    data.plan.bills.length = 0; data.liveOverlay.reason = 'changed by a reader'; data.refreshTrust.coverageLimits.length = 0;
  }
  assert.equal(polls, 0, 'recommendations worked out for 40 polls');

  // The next day, and still nothing: the same question, the same answer.
  at('2026-10-15T18:00:30.000Z');
  let [data, runs] = count(() => poll('one'));
  assert.deepEqual([told(data, '2026-10-15'), runs], [expected, 0], 'the next day');
  at('2026-10-14T18:01:00.000Z');

  // The refresh fails: the words follow at once, the recommendation is still the same one.
  const failed = structuredClone(await worker(o));
  failed.check = { qualified: false, checkedAt: null, evidence: null };
  failed.data = Live.failedOverlay(canonical(), 'provider-unavailable', { quiet: true });
  c.finish(failed, 0, null);
  await wait(); await wait();
  [data, runs] = count(() => poll('one'));
  assert.deepEqual([told(data, '2026-10-14'), runs], [fresh(o.canonical, 'provider-unavailable'), 0], 'after a failed refresh');

  // Another plan is another question, and its answer is its own.
  const other = structuredClone(served);
  other.plan.bills.push({ id: 'new-bill', label: 'Invented new bill', amount: 77, day: 20, frequency: 'monthly', confidence: 'confirmed', payingAccount: 'chequing-a' });
  other.plan.opening.representedEvents = [];
  [data, runs] = count(() => poll('one', other));
  assert.equal(told(data, '2026-10-14'), fresh(other, data.liveOverlay.reason), 'another plan');
  assert.equal(runs, 1, 'another plan is worked out');

  // A picture arrives: the page gets it, and nothing of the kept answer.
  const good = controller(o);
  good.ctrl.servePage(canonical(), env, { browserActor: 'one', forceRefresh: true });
  await wait();
  good.finish(await worker(o)); await wait(); await wait();
  assert.equal(good.status().data.liveOverlay.applied, true, 'the picture is shown');
  assert.equal('calendarAsOf' in good.status().data.liveOverlay, false, 'a shown picture keeps to its own date');
  console.log('PASS 40 polls without a picture work out no recommendation and say the same');
})().catch(error => { console.error(error); process.exitCode = 1; });
