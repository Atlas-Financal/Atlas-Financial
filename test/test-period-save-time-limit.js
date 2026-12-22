'use strict';
// How long a save of a pay period may run, and that it never stands in the way
// of a refresh: a save gets eight minutes, a refresh that starts stops it, and
// it starts again after the last refresh. Never two at once, never a half
// record. Invented data only; no archive, no provider, no real waiting.
const test = require('node:test');
const assert = require('node:assert/strict');
const threads = require('node:worker_threads');
const { EventEmitter } = require('node:events');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const Auto = require('../scripts/period-history-auto-capture');
const Capture = require('../scripts/period-history-refresh-capture');
const Pictures = require('../scripts/retained-picture-store');
const Pg = require('../scripts/private-period-history-postgres');
const SessionGate = require('../scripts/period-history-session-gate');
const { pgWorld, URL_VALUE } = require('./fixtures/period-history-pg-double');
const { START, END, NEXT, input } = require('./fixtures/private-period-history-input');

const LIMIT = SessionGate.SAVE_LIMIT_MS;
const YIELDED = 'history-capture-yielded';
const ENV = { [Auto.FLAG]: 'on', [Capture.FLAG]: 'on' };
const DONE = { closing: 'appended', opening: 'appended' };
const plan = { income: [{ id: 'payroll', label: 'Invented income', frequency: 'biweekly', anchor: '2030-02-01', amount: 200, confidence: 'confirmed' }] };
const turns = async () => { for (let i = 0; i < 4; i++) { await new Promise(resolve => setImmediate(resolve)); for (let j = 0; j < 10; j++) await Promise.resolve(); } };

// Both writers on one gate, with workers that only answer when told to.
function world(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const w = { gate: SessionGate.create(), workers: [], alive: 0, most: 0, lines: [], now: 1e12, slowStop: null };
  const spawn = data => {
    const worker = Object.assign(new EventEmitter(), { data, stops: 0 });
    let gone = false;
    worker.gone = () => { if (gone) return; gone = true; w.alive--; worker.emit('exit', 0); };
    worker.terminate = async () => { worker.stops++; if (w.slowStop) await w.slowStop; worker.gone(); };
    worker.answer = value => { worker.emit('message', value); worker.gone(); };
    w.workers.push(worker); w.most = Math.max(w.most, ++w.alive);
    return worker;
  };
  const log = line => w.lines.push(JSON.parse(line));
  const refresh = Capture.create({ gate: w.gate, spawn, log, clock: () => w.now });
  w.offer = (name = 'first', more = {}) => refresh.offer({ canonical: {}, evidence: { payload: { name } }, env: ENV, day: 'invented-day', ...more });
  let opened = Date.parse('2030-02-15T12:00:00Z'); // The first window after this, by the module's own household clock.
  while (Auto.slotAt(opened)?.opened !== opened) opened += 60000;
  let clock = opened - 60000;
  const scheduled = Auto.create({ env: ENV, loadCanonical: () => ({ plan }), clock: () => clock, log, spawn, gate: w.gate });
  w.tick = (after = 1000) => { clock = opened + after; return scheduled.tick(); };
  w.names = () => w.workers.map(worker => worker.data.payload.name);
  return w;
}

test('one limit for both writers: 480 seconds, ended before the next try of either', () => {
  assert.equal(LIMIT, 480000);
  assert.ok(LIMIT < Capture.RETRY_MS, 'before the refresh writer may try again');
  assert.ok(LIMIT < Auto.TICK_MS, 'before the next tick of the scheduled writer');
});

test('a save that needs almost the whole limit is saved, by either writer', async t => {
  const w = world(t);
  assert.equal(w.offer(), 'started'); await turns();
  t.mock.timers.tick(LIMIT - 10000); await turns();
  assert.equal(w.workers[0].stops, 0, 'still running');
  w.workers[0].answer(DONE); await turns();
  assert.deepEqual(w.lines, [{ type: 'period-history-capture', ...DONE }]);
  const outcome = w.tick(); await turns();
  t.mock.timers.tick(LIMIT - 10000); await turns();
  assert.equal(w.workers[1].stops, 0, 'still running');
  w.workers[1].answer({ closing: 'appended', provider: true });
  assert.equal(await outcome, 'appended');
});

test('a save that never answers is stopped at the limit, by either writer', async t => {
  const w = world(t);
  w.offer(); await turns();
  t.mock.timers.tick(LIMIT); await turns();
  assert.deepEqual([w.workers[0].stops, w.lines[0].closing], [1, 'history-capture-timeout']);
  const outcome = w.tick(); await turns();
  t.mock.timers.tick(LIMIT); await turns();
  assert.equal(await outcome, 'history-capture-timeout');
  assert.deepEqual([w.workers[1].stops, w.alive, w.gate.currentRelease()], [1, 0, null]);
});

test('a refresh that starts stops the save, which starts again once after the last refresh', async t => {
  const w = world(t);
  w.offer(); await turns();
  t.mock.timers.tick(LIMIT / 2); await turns();
  const first = w.gate.refreshStarted();
  assert.equal(typeof first, 'function', 'the refresh is not made to wait');
  await turns();
  assert.deepEqual([w.workers[0].stops, w.alive, w.gate.currentRelease()], [1, 0, null], 'stopped at once, the session is free');
  assert.deepEqual(w.lines, [{ type: 'period-history-capture', closing: YIELDED, opening: YIELDED }]);
  const second = w.gate.refreshStarted();
  first(); first(); await turns();
  assert.equal(w.workers.length, 1, 'one refresh still runs; ending the other twice counts once');
  second(); await turns();
  assert.deepEqual([w.names(), w.most], [['first', 'first'], 1]);
  w.workers[1].answer(DONE); await turns();
  assert.equal(w.offer(), 'done', 'and it is saved');
  assert.equal(w.gate.afterRefresh(), null);
});

test('a save that refreshes keep stopping is done after the last one, without anybody asking again', async t => {
  const w = world(t), need = 330000, every = 300000;
  w.offer(); await turns();
  for (let i = 0; i < 12; i++) {
    t.mock.timers.tick(every); await turns();
    const ended = w.gate.refreshStarted(); await turns();
    assert.deepEqual([w.alive, w.gate.currentRelease()], [0, null], 'no worker and no session is left behind');
    ended(); await turns();
  }
  assert.deepEqual([w.workers.length, w.most], [13, 1], 'each stop costs one attempt, and the next begins at once');
  assert.ok(w.lines.length === 12 && w.lines.every(line => line.closing === YIELDED), 'every stop is in the log');
  t.mock.timers.tick(need); await turns();
  assert.equal(w.workers[12].stops, 0, 'the first quiet stretch is enough');
  w.workers[12].answer(DONE); await turns();
  assert.deepEqual([w.lines.at(-1).closing, w.offer()], ['appended', 'done']);
});

test('the reading a refresh brings waits for the end of that refresh and replaces the stopped one', async t => {
  const w = world(t);
  w.offer('old'); await turns();
  const ended = w.gate.refreshStarted(); await turns();
  assert.equal(w.offer('new'), 'busy'); await turns();
  assert.deepEqual(w.names(), ['old'], 'nothing starts while the refresh runs');
  ended(); await turns();
  assert.deepEqual([w.names(), w.most], [['old', 'new'], 1]);
});

test('whoever takes the session first after a refresh does not cost the save', async t => {
  const w = world(t);
  const ended = w.gate.refreshStarted();
  assert.equal(w.offer(), 'busy');
  const reader = w.gate.tryAcquire();
  ended(); await turns();
  assert.equal(w.workers.length, 0);
  reader(); await turns();
  assert.deepEqual(w.names(), ['first']);
});

test('the session stays taken until a stopped worker has ended, however long that takes', async t => {
  const w = world(t), stop = Promise.withResolvers();
  w.offer(); await turns();
  w.slowStop = stop.promise;
  const ended = w.gate.refreshStarted(); await turns();
  w.workers[0].emit('message', DONE);
  ended(); await turns();
  assert.equal(w.offer('new'), 'busy');
  assert.deepEqual([w.gate.tryAcquire(), w.workers.length, w.lines.length], [null, 1, 0]);
  stop.resolve(); await turns();
  assert.deepEqual([w.workers.length, w.most], [2, 1]);
});

test('a refresh that starts before the worker did: no worker until it has ended', async t => {
  const w = world(t);
  assert.equal(w.offer(), 'started');
  const ended = w.gate.refreshStarted(); await turns();
  assert.deepEqual([w.workers.length, w.gate.currentRelease()], [0, null]);
  ended(); await turns();
  assert.equal(w.workers.length, 1);
});

test('the scheduled save gives way too, and does not start during a refresh', async t => {
  const w = world(t);
  const early = w.gate.refreshStarted();
  assert.equal(await w.tick(), 'busy');
  early(); await turns();
  const outcome = w.tick(2000); await turns();
  assert.equal(w.workers.length, 1, 'the window was not spent by waiting');
  assert.equal(w.offer(), 'busy', 'never two saves at once');
  const ended = w.gate.refreshStarted();
  assert.equal(await outcome, YIELDED);
  assert.deepEqual([w.workers[0].stops, w.alive, w.gate.currentRelease()], [1, 0, null]);
  assert.equal(w.offer('of that refresh'), 'busy');
  ended(); await turns();
  assert.equal(w.workers.length, 2, 'the refresh writer saves the reading of that refresh');
});

test('a reader is not stopped by a refresh', () => {
  const gate = SessionGate.create(), release = gate.tryAcquire();
  gate.refreshStarted()();
  assert.equal(gate.tryAcquire(), null);
  release();
  assert.equal(typeof gate.tryAcquire(), 'function');
});

test('the saved picture waits as long as a save may hold the session', async t => {
  const waits = [], real = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...rest) => { waits.push(ms); return real(fn, Math.min(ms, 5), ...rest); });
  const observations = { holdsPicture: () => true, exportClear: () => ({ checkedAt: '2030-02-15T18:00:00.000Z' }) };
  const gate = SessionGate.create(); gate.tryAcquire();
  const env = { [Pictures.FLAG]: 'on', [Pictures.URL_ENV]: URL_VALUE };
  const store = Pictures.create({ env, observations, gate, log: () => {},
    sessionWaitMs: 1, open: () => assert.fail('no session'), validate: async () => ({}) });
  await store.offer(env);
  assert.ok(waits.includes(LIMIT), `waits seen: ${waits}`);
});

test('a save stopped three times inside a write leaves only whole records, and is then done, once and whole', async () => {
  const committed = [];
  const attempt = async (stopAt = 0) => {
    const world = pgWorld(), reached = Promise.withResolvers();
    let commits = 0;
    world.committed = committed;
    class Client extends world.Client {
      query(text, values) {
        if (text !== 'COMMIT' || ++commits !== stopAt) return super.query(text, values);
        reached.resolve(committed.length);
        return new Promise(() => {}); // The worker ends here: the commit is never sent.
      }
    }
    const store = await Pg.openPeriodHistoryPostgres({ env: { [Pg.ENV_NAME]: URL_VALUE }, Client });
    const { capturedAt, kind: ignored, periodStart, ...raw } = input({ day: NEXT, periodStart: START, income: true });
    const result = Capture.captureOnce({ input: raw, store, now: () => new Date(capturedAt) });
    if (stopAt) return Promise.race([reached.promise, result.then(value => assert.fail('ended before the stop: ' + JSON.stringify(value)))]);
    return { result: await result, rows: (await store.read()).map(row => [row.kind, row.period.start, row.period.end]) };
  };
  const one = [['closing', START, END], ['original', NEXT, '2030-02-28']];
  assert.equal(await attempt(1), 0, 'stopped in the first write: nothing');
  assert.equal(await attempt(1), 0, 'and again: still nothing');
  assert.equal(await attempt(2), 1, 'stopped in the second: the close stays, whole');
  assert.deepEqual(await attempt(), { result: { closing: 'already-captured', opening: 'appended' }, rows: one });
  assert.deepEqual(await attempt(), { result: { closing: 'already-captured', opening: 'already-captured' }, rows: one });
});

// The server module and its save writer, loaded again so both use the replaced Worker.
function freshServer() {
  for (const name of ['server-live-refresh', 'period-history-refresh-capture']) delete require.cache[require.resolve('../scripts/' + name)];
  return require('../scripts/server-live-refresh');
}

test('the server: a refresh during a save is served, the save makes room and starts again', async () => {
  const Real = threads.Worker, alive = new Set(), saves = [], exits = [], together = [];
  let refreshes = 0;
  threads.Worker = class extends Real {
    constructor(file, options) {
      const save = options?.workerData?.periodHistoryCapture === true;
      const refresh = !save && String(file).endsWith('server-live-refresh.js');
      if (save) super('setInterval(() => {}, 1e6)', { eval: true }); else super(file, options);
      if (!save && !refresh) return;
      if (save) saves.push(this); else refreshes++;
      if (save && alive.size) together.push([...alive]);
      const name = save ? 'save' : 'refresh';
      alive.add(name);
      exits.push(new Promise(resolve => this.once('exit', () => { alive.delete(name); resolve(); })));
    }
  };
  const realNow = Date.now, log = console.log, lines = [];
  const T = require('./test-server-observation-memory');
  const Fixture = require('./fixtures/budget-surface-data');
  Date.now = () => Date.parse(T.CLOCK);
  console.log = line => { if (String(line).includes('"period-history-capture"')) lines.push(JSON.parse(line)); };
  const until = async predicate => { for (let i = 0; !predicate(); i++) { assert.ok(i < 750, 'waited too long'); await new Promise(resolve => setTimeout(resolve, 20)); } };
  let mock;
  try {
    const Refresh = freshServer();
    mock = await T.provider({ accountId: 424242 });
    const env = { ...T.environment(mock.base), [Capture.FLAG]: 'on' };
    const first = await Refresh.serve(Fixture.canonical(), env, { forceRefresh: true });
    await until(() => saves.length === 1);
    const second = await Refresh.serve(Fixture.canonical(), env, { forceRefresh: true });
    assert.equal(second.liveOverlay.applied, first.liveOverlay.applied);
    await until(() => saves.length === 2);
    assert.deepEqual([refreshes, together], [2, []], 'a save never ran beside a refresh or another save');
    assert.deepEqual(lines, [{ type: 'period-history-capture', closing: YIELDED, opening: YIELDED }]);
    assert.equal(SessionGate.shared.afterRefresh(), null);
  } finally {
    for (const worker of saves) await worker.terminate();
    await Promise.all(exits);
    threads.Worker = Real; Date.now = realNow; console.log = log;
    if (mock) await mock.close();
  }
});

test('the server: a refresh whose worker cannot start does not keep saves waiting', async () => {
  const Real = threads.Worker, realNow = Date.now;
  const T = require('./test-server-observation-memory');
  const Fixture = require('./fixtures/budget-surface-data');
  Date.now = () => Date.parse(T.CLOCK);
  threads.Worker = class { constructor() { throw new Error('invented constructor failure'); } };
  try {
    const Refresh = freshServer();
    await assert.rejects(Refresh.serve(Fixture.canonical(), T.environment('http://127.0.0.1:9'), { forceRefresh: true }));
    assert.equal(SessionGate.shared.afterRefresh(), null);
  } finally { threads.Worker = Real; Date.now = realNow; }
});

// The refresh's own limit, on a clock the test moves: its timer is kept here and rings only when that much time has passed.
test('the server: a refresh of 200 s ends as a good picture, one over the limit leaves the last good one standing', async () => {
  const T = require('./test-server-observation-memory'), Fixture = require('./fixtures/budget-surface-data');
  const real = { now: Date.now, set: global.setTimeout, clear: global.clearTimeout }, limits = new Map();
  Date.now = () => Date.parse(T.CLOCK);
  global.setTimeout = (fn, ms, ...args) => {
    if (!(ms >= 100000 && ms < 300000)) return real.set(fn, ms, ...args);
    const timer = real.set(() => {}, 0); limits.set(timer, { fn, ms }); return timer;
  };
  global.clearTimeout = timer => { limits.delete(timer); real.clear(timer); };
  const passed = seconds => { for (const [timer, limit] of [...limits]) if (limit.ms <= seconds * 1000) { limits.delete(timer); limit.fn(); } };
  const Refresh = freshServer(), mock = await T.provider({ accountId: 424242 });
  try {
    const canonical = Fixture.canonical(), env = T.environment(mock.base);
    // A refresh whose bank read hangs: { work } once the read has begun.
    const slow = async () => {
      const before = mock.calls.length; mock.hold();
      const work = Refresh.serve(canonical, env, { forceRefresh: true }); work.catch(() => {});
      for (let i = 0; mock.calls.length === before; i++) { assert.ok(i < 750, 'waited too long'); await new Promise(resolve => real.set(resolve, 20)); }
      return { work };
    };
    const first = await slow();
    passed(200); mock.release();
    const good = await first.work;
    assert.equal(good.liveOverlay.applied, true, 'after 200 s: a good picture');

    const late = await slow();
    passed(Refresh.LIVE_REFRESH_TIMEOUT_MS / 1000);
    const kept = await late.work;
    assert.deepEqual([kept.liveOverlay.retainedRefresh.attempt.reason, kept.meta.asOf, kept.plan.startingCash],
      ['live-refresh-timeout', good.meta.asOf, good.plan.startingCash], 'over the limit: the last good picture is the answer');
    let path = null;
    const shown = Refresh.servePage(canonical, env, { refreshStatusOnly: true, onServedPath: value => { path = value; } });
    assert.equal(path, 'retained', 'and it stays on the page');
    assert.deepEqual([shown.liveOverlay.applied, shown.meta.asOf, shown.plan.startingCash], [true, good.meta.asOf, good.plan.startingCash]);
    // The page follows a refresh for longer than it may run, so it never gives up on one that still ends well.
    const app = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/app.js'), 'utf8');
    assert.ok(Number(/const deadline = Date\.now\(\) \+ (\d+);/.exec(app)?.[1]) > Refresh.LIVE_REFRESH_TIMEOUT_MS);
  } finally {
    mock.release(); global.setTimeout = real.set; global.clearTimeout = real.clear; Date.now = real.now;
    await mock.close();
  }
});
