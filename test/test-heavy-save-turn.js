'use strict';
// Invented worker-lifetime checks. No provider, account, private archive or data file.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const root = process.env.ATLAS_TEST_ROOT || path.resolve(__dirname, '..');
const Gate = require(path.join(root, 'scripts/period-history-session-gate'));
const Capture = require(path.join(root, 'scripts/period-history-refresh-capture'));
const Auto = require(path.join(root, 'scripts/period-history-auto-capture'));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const turn = () => new Promise(resolve => setImmediate(resolve));
const request = day => ({ canonical: {}, evidence: { payload: {} }, env: { [Capture.FLAG]: 'on' }, day });
let checks = 0;
function check(value, label) { assert.ok(value, label); checks++; }

async function assistantFirst() {
  const gate = Gate.create(); let stopped = 0;
  const packetEnd = gate.ask(() => stopped++);
  check(packetEnd, 'first packet owns the turn');
  assert.equal(gate.tryAcquire(() => {}), null, 'save must not acquire while the stopped packet still owns its heap'); checks++;
  check(stopped === 1, 'save requests existing packet stop once, preserving priority');
  let ready = false;
  const waiting = gate.beforeSave().then(() => { ready = true; });
  await turn(); check(!ready && !gate.saving() && stopped === 1, 'not granted before packet exits; stop is not repeated');
  packetEnd(); await waiting;
  const saveEnd = gate.tryAcquire(() => {});
  check(saveEnd && gate.saving(), 'save acquires after packet really exits');
  assert.equal(gate.ask(() => {}), null, 'another assistant must wait during the save'); checks++;
  saveEnd(); saveEnd();
  const next = gate.ask(() => {}); check(next, 'question recovers after save'); next(); await gate.afterWork();
}
async function packetTakesUnstartedSpare() {
  const gate = Gate.create();
  let stop = 0, spareEnd;
  // A page-answer preparation has reserved the slot but has not spawned
  // its worker yet. Its stop releases synchronously and queues a retry.
  spareEnd = gate.spare(() => { stop++; spareEnd(); });
  const packetEnd = gate.ask(() => {});
  check(packetEnd, 'do not reopen an idle microtask race after the spare released synchronously');
  assert.equal(stop, 1); checks++;
  assert.equal(gate.spare(() => {}), null, 'the waiting packet now owns the turn'); checks++;
  packetEnd();
  let actualExit = null;
  actualExit = gate.spare(() => {});
  assert.equal(gate.ask(() => {}), null, 'an already-live spare still must exit first'); checks++;
  actualExit(); await gate.afterWork();
  const following = gate.ask(() => {}); check(following, 'packet takes turn after actual exit'); following();
}
async function refreshSecond() {
  const gate = Gate.create(), endRetainedSave = gate.saveStarted();
  let ready = false;
  const waiting = gate.beforeRefresh().then(() => { ready = true; });
  await turn(); check(!ready, 'refresh cannot start beside retained-picture validation');
  endRetainedSave(); await waiting;
  const endRefresh = gate.refreshStarted(); endRefresh();
  let stops = 0;
  const captureEnd = gate.tryAcquire(() => stops++);
  const interrupted = gate.beforeRefresh();
  check(interrupted && stops === 1 && gate.saving(), 'refresh interrupts the first close but waits for its exit');
  captureEnd(true); await interrupted;
  check(gate.beforeRefresh() === null, 'the waiting refresh can begin after the close exits');
  gate.refreshStarted()();
}
async function retiringRefresh() {
  const gate = Gate.create(), endRefresh = gate.refreshStarted();
  const exited = gate.retiringWorker();
  endRefresh();
  let ready = false; const waiting = gate.beforeSave().then(() => { ready = true; });
  await turn(); check(!ready, 'a delivered refresh still owns the lent worker');
  assert.equal(gate.tryAcquire(() => {}), null); checks++;
  exited(); exited(); await waiting;
  const end = gate.tryAcquire(() => {}); check(end, 'save follows actual lent-worker exit'); end();
  check(gate.beforeSave() === null, 'idempotent release returns idle');
}
class FakeCaptureWorker extends EventEmitter {
  constructor() { super(); this.stops = 0; this.pending = Promise.withResolvers(); }
  terminate() { this.stops++; return this.pending.promise; }
  unref() {}
  exit() { this.emit('exit', 0); this.pending.resolve(0); }
}
async function captureLifetime(mode) {
  const gate = Gate.create(); let worker, recorded = 0, logs = [];
  gate.onRecord(() => recorded++);
  const owner = Capture.create({ gate, log: line => logs.push(JSON.parse(line)), spawn: () => (worker = new FakeCaptureWorker()) });
  // Shorten only the capture deadline for the timeout test, never product code.
  const timer = global.setTimeout;
  if (mode === 'timeout') global.setTimeout = (fn, ms, ...args) => timer(fn, ms === Gate.SAVE_LIMIT_MS ? 10 : ms, ...args);
  try { assert.equal(owner.offer(request('2030-02-15')), 'started'); await turn(); }
  finally { global.setTimeout = timer; }
  check(worker && gate.saving(), mode + ': native capture owner reserved');
  if (mode === 'message') worker.emit('message', { closing: 'appended', opening: 'appended' });
  if (mode === 'error') worker.emit('error', new Error('invented'));
  if (mode === 'timeout') { await pause(20); check(worker.stops === 1, 'timeout requests termination'); }
  await turn();
  check(gate.saving() && logs.length === 0, mode + ': not released before actual exit');
  assert.equal(gate.ask(() => {}), null); checks++;
  worker.exit(); await gate.afterWork();
  check(!gate.saving() && logs.length === 1, mode + ': release once on exit');
  if (mode === 'message') assert.equal(recorded, 1, 'successful record notification once');
  if (mode === 'timeout') assert.equal(logs[0].closing, 'history-capture-timeout');
  const next = gate.ask(() => {}); check(next, mode + ': next question acquires'); next();
}
async function scheduledWait(timeout) {
  const gate = Gate.create(), env = { [Auto.FLAG]: 'on', [Capture.FLAG]: 'on' };
  let now = Date.parse('2030-02-15T06:59:00Z'), calls = 0;
  const canonical = require(path.join(root, 'test/fixtures/private-period-history-input')).input({ day: '2030-02-14', income: true }).data;
  const owner = Auto.create({ env, gate, clock: () => now, loadCanonical: () => canonical, log() {}, run: async () => { calls++; return { closing: 'appended', provider: false }; } });
  now = Date.parse('2030-02-15T07:01:00Z'); // midnight Vancouver, approved window
  const end = gate.ask(() => {});
  const orig = global.setTimeout;
  if (timeout) global.setTimeout = (fn, ms, ...args) => orig(fn, ms === 30000 ? 10 : ms, ...args);
  let pending;
  try { pending = owner.tick(); await turn(); } finally { global.setTimeout = orig; }
  assert.equal(await owner.tick(), 'busy', 'second tick does not start a second save'); checks++;
  check(calls === 0 && !gate.saving(), 'save owner waits without owning the archive');
  if (timeout) {
    assert.equal(await pending, 'busy', 'bounded waiting, no provider attempt'); checks++;
    end();
    assert.equal(await owner.tick(), 'appended', 'retry keeps the unused window'); checks++;
  } else {
    end();
    assert.equal(await pending, 'appended', 'the same tick resumes on actual exit'); checks++;
  }
  assert.equal(calls, 1); checks++;
  await gate.afterWork();
  check(gate.beforeSave() === null, 'scheduled save releases idle turn');
}
(async () => {
  await assistantFirst(); await retiringRefresh(); await packetTakesUnstartedSpare(); await refreshSecond();
  for (const mode of ['message', 'error', 'timeout']) await captureLifetime(mode);
  await scheduledWait(false); await scheduledWait(true);
  console.log('heavy-save worker lifetime:', checks, 'checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
