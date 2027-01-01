'use strict';
/* A save of a pay period is stopped by a refresh once at most. The next save, whichever writer it is, runs to its end: a refresh asked
 * for meanwhile is answered at once with the last good picture, dated, and starts by itself when that save has ended.
 * By hand, the longest way from the first start of a save to its end: 8 minutes, a refresh of 4, 8 minutes again = 20. A refresh
 * waits 8 minutes at most. A log line names fixed words only.
 * Invented data only: stub workers, no archive, no provider, no real waiting. `node test/test-save-finishes-after-one-stop.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const threads = require('node:worker_threads');
const { EventEmitter } = require('node:events');

// The refresh's own workers: each waits until the test answers for it.
const refreshes = [];
threads.Worker = class extends EventEmitter {
  constructor(file, { workerData }) { super(); this.workerData = workerData; refreshes.push(this); }
  postMessage() {}
  async terminate() { if (!this.gone) { this.gone = true; this.emit('exit', 0); } }
  unref() {}
};
const Auto = require('../scripts/period-history-auto-capture');
const Capture = require('../scripts/period-history-refresh-capture');
const SessionGate = require('../scripts/period-history-session-gate');
const Refresh = require('../scripts/server-live-refresh');
const Memory = require('../scripts/server-observation-memory');
const Fixture = require('./fixtures/budget-surface-data');

const LIMIT = SessionGate.SAVE_LIMIT_MS, YIELDED = 'history-capture-yielded', ENV = { [Auto.FLAG]: 'on', [Capture.FLAG]: 'on' };
const DONE = { closing: 'appended', opening: 'appended' };
const plan = { income: [{ id: 'payroll', label: 'Invented income', frequency: 'biweekly', anchor: '2030-02-01', amount: 200, confidence: 'confirmed' }] };
const turns = async () => { for (let i = 0; i < 6; i++) { await new Promise(resolve => setImmediate(resolve)); for (let j = 0; j < 10; j++) await Promise.resolve(); } };

// Both writers on one gate, with workers that only answer when told to. The scheduled writer's windows are four hours apart.
function writers(t, { terminate } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const w = { gate: SessionGate.create(), workers: [], lines: [], now: 1e12 };
  const spawn = data => {
    const worker = Object.assign(new EventEmitter(), { data, stops: 0 });
    worker.gone = () => worker.emit('exit', 0);
    worker.terminate = terminate || (async () => { worker.stops++; worker.gone(); });
    worker.answer = value => { worker.emit('message', value); worker.gone(); };
    w.workers.push(worker);
    return worker;
  };
  const log = line => w.lines.push(JSON.parse(line)), refresh = Capture.create({ gate: w.gate, spawn, log, clock: () => w.now });
  w.offer = (day = 'day 1') => refresh.offer({ canonical: {}, evidence: { payload: {} }, env: ENV, day });
  let opened = Date.parse('2030-02-15T12:00:00Z'), clock;
  while (Auto.slotAt(opened)?.opened !== opened) opened += 60000;
  clock = opened - 60000;
  const scheduled = Auto.create({ env: ENV, loadCanonical: () => ({ plan }), clock: () => clock, log, spawn, gate: w.gate });
  w.tick = (window = 0) => { clock = opened + window * 4 * 3600000 + 1000; return scheduled.tick(); };
  w.last = () => w.workers.at(-1);
  return w;
}

test('stopped once, then it runs to its end, and the count starts again', async t => {
  const w = writers(t);
  w.offer(); await turns();
  t.mock.timers.tick(LIMIT - 1); await turns();
  assert.equal(w.gate.finishingSave(), null, 'the first try can be stopped');
  const ended = w.gate.refreshStarted(); await turns();
  assert.deepEqual([w.last().stops, w.lines.map(line => line.closing)], [1, [YIELDED]]);
  ended(); await turns();
  assert.equal(w.workers.length, 2, 'it starts again by itself');
  assert.equal(w.gate.finishingSave(), w.gate.currentRelease(), 'and a refresh waits for its end');
  w.gate.refreshStarted()(); await turns();
  t.mock.timers.tick(LIMIT - 1); await turns();
  assert.equal(w.last().stops, 0, 'nothing stops it before its own limit');
  w.last().answer(DONE); await turns();
  assert.deepEqual([w.lines.at(-1).closing, w.gate.finishingSave()], ['appended', null]);
  w.now += Capture.RETRY_MS;
  w.offer('day 2'); await turns();
  assert.equal(w.gate.finishingSave(), null, 'a new save can be stopped once again');
  w.gate.refreshStarted(); await turns();
  assert.equal(w.last().stops, 1);
});

test('the one stop counts for both writers', async t => {
  const w = writers(t), outcome = w.tick(); await turns();
  const ended = w.gate.refreshStarted();
  assert.equal(await outcome, YIELDED);
  assert.equal(w.offer(), 'busy', 'the reading of that refresh waits for its end');
  ended(); await turns();
  assert.ok(w.gate.finishingSave(), 'the scheduled save was stopped, so the refresh writer is not');
  w.last().answer(DONE); await turns();
  assert.deepEqual(w.lines.map(line => line.closing), [YIELDED, 'appended']);
});

test('a stopped scheduled save costs its own window, not the day, when the refresh brings nothing', async t => {
  const w = writers(t), first = w.tick(); await turns();
  const ended = w.gate.refreshStarted();
  assert.equal(await first, YIELDED);
  ended(); await turns();
  const next = w.tick(1); await turns();
  assert.ok(w.gate.finishingSave());
  w.gate.refreshStarted(); await turns();
  w.last().answer({ closing: 'appended', provider: true });
  assert.equal(await next, 'appended', 'four hours later, and nothing stopped it');
});

test('a save that had finished when the stop came, one that failed and a reader leave no count behind', async t => {
  const w = writers(t);
  w.offer(); await turns();
  w.last().answer(DONE); w.gate.refreshStarted()(); await turns();
  assert.equal(w.lines[0].closing, 'appended');
  const stop = () => {}, held = w.gate.tryAcquire(stop);
  assert.equal(w.gate.finishingSave(), null);
  held(true); // stopped
  const reader = w.gate.tryAcquire();
  assert.equal(w.gate.finishingSave(), null, 'a reader is no save');
  reader();
  const second = w.gate.tryAcquire(stop);
  assert.ok(w.gate.finishingSave(), 'and does not end the count');
  second(); // failed or ran past its limit
  w.gate.tryAcquire(stop);
  assert.equal(w.gate.finishingSave(), null);
  assert.equal(SessionGate.create().finishingSave(), null, 'after a restart the count starts at nothing');
});

test('the session stays taken when a worker cannot be stopped, until it has ended by itself, for either writer', async t => {
  const refuses = async () => { throw new Error('invented'); }, w = writers(t, { terminate: refuses });
  let outcome = null;
  w.tick().then(value => { outcome = value; }); await turns();
  w.gate.refreshStarted()(); await turns();
  assert.deepEqual([outcome, w.gate.tryAcquire()], [null, null], 'the scheduled writer');
  w.last().gone(); await turns();
  assert.deepEqual([outcome, w.gate.currentRelease()], [YIELDED, null]);
  w.offer(); await turns();
  t.mock.timers.tick(LIMIT); await turns();
  assert.equal(w.gate.tryAcquire(), null, 'the refresh writer');
  w.last().gone(); await turns();
  assert.equal(w.gate.currentRelease(), null);
});

test('a worker that has answered but does not end is ended by the time limit, and its answer counts', async t => {
  const w = writers(t), first = w.tick(); await turns();
  w.gate.refreshStarted()();
  assert.equal(await first, YIELDED);
  const next = w.tick(1); await turns();
  w.last().emit('message', { closing: 'appended', provider: true }); await turns();
  assert.ok(w.gate.finishingSave(), 'until then its worker may still hold the archive');
  t.mock.timers.tick(LIMIT); await turns();
  assert.deepEqual([w.last().stops, w.gate.currentRelease()], [1, null], 'a refresh can start again');
  assert.equal(await next, 'appended');
});

test('a worker that could not be stopped at first is stopped by the time limit, for either writer', async t => {
  let tries = 0;
  const w = writers(t, { terminate: async () => { if (tries++ % 2 === 0) throw new Error('invented'); w.last().gone(); } });
  w.tick(); await turns();
  w.gate.refreshStarted()(); await turns();
  assert.equal(w.gate.tryAcquire(), null);
  t.mock.timers.tick(LIMIT); await turns();
  assert.deepEqual([tries, w.lines.length, w.gate.currentRelease()], [2, 1, null], 'the scheduled writer');
  w.gate.tryAcquire(() => {})(); // ends the count
  w.offer(); await turns();
  w.gate.refreshStarted()(); await turns();
  assert.deepEqual([tries, w.lines.length], [3, 1]);
  t.mock.timers.tick(LIMIT); await turns();
  assert.deepEqual([tries, w.lines.map(line => line.closing)], [4, [YIELDED, YIELDED]], 'the refresh writer');
});

test('a log line names fixed words only, for either writer', async t => {
  const w = writers(t), odd = 'history-invented-household-word';
  w.offer(); await turns();
  w.last().answer({ closing: odd, opening: 'invented' }); await turns();
  const outcome = w.tick(); await turns();
  w.last().answer({ closing: odd, provider: true });
  assert.equal(await outcome, 'history-capture-failed');
  assert.deepEqual(w.lines, [{ type: 'period-history-capture', closing: 'history-capture-failed', opening: 'history-capture-failed' },
    { type: 'period-history-auto-capture', closing: 'history-capture-failed', provider: true }]);
  assert.deepEqual(await Capture.captureOnce({ input: {}, store: { read: async () => { throw Object.assign(new Error(odd), { code: odd }); } } }),
    { closing: 'history-store-unavailable', opening: 'history-store-unavailable' });
  // Input that carries a key it must not hold, and an earlier close that cannot be read, are said as what they are.
  const refused = await Capture.captureOnce({ input: { data: { plan: {} }, payload: { access_token: 'invented' } }, store: { read: async () => [] } });
  assert.deepEqual([refused.closing, Capture.known('history-record-invalid')], ['history-private-input-invalid', 'history-record-invalid']);
  // Every word the two writers, the record builder, the reader of the earlier closes and the archive can say is on the list.
  const said = ['period-history-auto-capture', 'period-history-refresh-capture', 'period-history-read', 'private-period-history', 'private-period-history-postgres']
    .flatMap(name => fs.readFileSync(path.join(__dirname, '..', 'scripts', name + '.js'), 'utf8').match(/(?<=(?:fail|code|Error)\w*\([^\n]*|closing: |opening: |return |return code\([^\n]*)'history-[a-z-]+'/g) || []);
  const OTHERS = /^'history-(cli|destination|entry-not|picture|private-destination)-/; // the owner's own command line and the saved picture: never in these lines
  assert.ok(said.length > 60);
  assert.deepEqual([...new Set(said)].filter(word => !OTHERS.test(word) && Capture.known(word.slice(1, -1), null) === null), []);
});

// The served page, on the real refresh path with the process's own gate.
const NOW = '2026-08-21T18:00:00.000Z';
const env = { ATLAS_LIVE_OVERLAY: 'live', LUNCHMONEY_ACCESS_TOKEN: 'SYNTHETIC-TOKEN', ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...Fixture.map, scope: 'live' }) };
const canonical = Fixture.canonical(), gate = SessionGate.shared, HOUSEHOLD = '424242';
const answer = (worker, checkedAt) => {
  worker.emit('online');
  worker.emit('message', { type: 'household-identity', accountId: HOUSEHOLD });
  const data = Fixture.served(), payload = { ...Fixture.payload(), tags: [], fetchedAt: checkedAt };
  worker.emit('message', { data, check: { source: 'provider', qualified: true, checkedAt, attemptedAt: checkedAt, credentialSource: 'env',
    householdAccountId: HOUSEHOLD, evidence: { schema: Memory.SCHEMA, payload } } });
};
test('the served page during a save that may not be stopped', async t => {
  t.mock.method(Date, 'now', () => Date.parse(NOW));
  const asked = options => Refresh.serve(canonical, env, options).then(data => data.liveOverlay.retainedRefresh || 'current', error => error.code);
  // As with the real writers, a stopped save gives the archive back when its worker has ended, a moment later.
  const stops = [], save = () => { const back = gate.tryAcquire(() => { stops.push(1); setImmediate(back, true); }); return back; };
  // Nothing to show yet: the refresh does not begin and the caller hears that at once.
  let release = save(); release(true);
  release = save();
  const first = asked({ forceRefresh: true }); await turns();
  assert.equal(refreshes.length, 0, 'no refresh begins');
  assert.equal(await first, 'live-refresh-busy');
  release(); await turns();
  assert.equal(refreshes.length, 1, 'it begins by itself when the save has ended');
  answer(refreshes[0], '2026-08-21T17:00:00.000Z'); await turns();

  // A save, stopped by a refresh, starts again.
  release = save();
  const second = asked({ forceRefresh: true }); await turns();
  assert.deepEqual([refreshes.length, stops.length], [2, 1], 'the refresh stops the first try and does not wait');
  answer(refreshes[1], '2026-08-21T17:30:00.000Z');
  assert.equal(await second, 'current'); await turns();
  release = save();
  for (const options of [{ forceRefresh: true }, {}, { preferObservation: true }]) {
    const kept = await asked(options);
    assert.deepEqual([kept.observedAt, kept.attempt?.reason], ['2026-08-21T17:30:00.000Z', 'live-refresh-busy'], 'the last good picture, with its own time');
  }
  let pending = 0;
  const opened = await Refresh.servePage(canonical, env, { forceRefresh: true, onBackgroundRefresh: () => pending++ }); await turns();
  assert.deepEqual([opened.liveOverlay.retainedRefresh.observedAt, pending], ['2026-08-21T17:30:00.000Z', 1], 'the page too, and says a refresh is coming');
  await Refresh.servePage(canonical, env, { refreshStatusOnly: true, onBackgroundRefresh: () => pending++ });
  assert.equal(pending, 2, 'and still says so when it asks again');
  await assert.rejects(Refresh.acquireSettlement(canonical, env), { code: 'live-refresh-busy' });
  assert.deepEqual([refreshes.length, stops.length], [2, 1], 'no refresh began, nothing was stopped again');
  release(); await turns();
  assert.equal(refreshes.length, 3, 'one refresh for all who asked');
  answer(refreshes[2], '2026-08-21T17:59:00.000Z'); await turns();
  assert.equal((await Refresh.servePage(canonical, env, {})).liveOverlay.retainedRefresh?.observedAt ?? 'current', 'current', 'the new picture');
  assert.equal(refreshes.length, 3);
});
