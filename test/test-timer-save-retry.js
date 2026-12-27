'use strict';
// #2595: the timer that saves a finished pay period looks once in every four-hour window. When the saved periods were being read or
// written at that moment it gave way and looked again four hours later. Now it looks again every half minute while the window is open.
// The real timers of start(), on a clock the test moves, and the real session gate. Invented pay periods; no figure is worked out here.
const test = require('node:test');
const assert = require('node:assert/strict');
const Auto = require('../scripts/period-history-auto-capture');
const Capture = require('../scripts/period-history-refresh-capture');
const SessionGate = require('../scripts/period-history-session-gate');

const plan = { plan: { income: [{ id: 'payroll', label: 'Invented income', frequency: 'biweekly', anchor: '2030-02-01', amount: 200, confidence: 'confirmed' }] } };
const MIN = 60000, HOUR = 60 * MIN;
let OPENED = Date.parse('2030-02-15T12:00:00Z'); // the first window after this, by the module's own household clock
while (Auto.slotAt(OPENED)?.opened !== OPENED) OPENED += MIN;
const turns = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };

// The server starts `early` before the window, so its fifteen-minute tick falls 15 minutes less that into it.
function server(t, { early = 9 * MIN, answer = 'appended' } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: OPENED - early });
  const s = { gate: SessionGate.create(), saves: [], looks: 0 };
  const owner = Auto.start({ env: { [Auto.FLAG]: 'on', [Capture.FLAG]: 'on' }, gate: s.gate, log: () => {},
    loadCanonical: () => { s.looks++; return plan; },
    run: async data => { s.saves.push([(Date.now() - OPENED) / MIN, (Date.parse(data.windowStart) - OPENED) / HOUR]); return { closing: answer, provider: true }; } });
  t.after(() => owner.stop());
  s.owner = owner;
  s.until = async minute => { while (Date.now() < OPENED + minute * MIN) { t.mock.timers.tick(10000); await turns(); } };
  return s;
}

test('the archive is being read when the timer looks: the period is saved when that read has ended, in the same window', async t => {
  const s = server(t);
  await s.until(5.5);
  const release = s.gate.tryAcquire();
  await s.until(8); // the timer looked at minute 6
  assert.deepEqual(s.saves, []);
  release();
  await s.until(9);
  assert.deepEqual(s.saves, [[8.5, 0]], 'at the next look, for the window that opened at minute 0');
  assert.equal(await s.owner.tick(), 'saved');
  await s.until(5 * 60);
  assert.equal(s.saves.length, 1, 'and never again');
});

test('a refresh is running when the timer looks: the period is saved after it', async t => {
  const s = server(t);
  await s.until(5);
  const ended = s.gate.refreshStarted();
  await s.until(7); assert.deepEqual(s.saves, []);
  ended();
  await s.until(8); assert.equal(s.saves.length, 1);
});

test('one holder after the other: it goes on looking', async t => {
  const s = server(t);
  await s.until(5);
  let release = s.gate.tryAcquire(() => {}); // a save by the refresh writer
  await s.until(9); release();
  release = s.gate.tryAcquire(); // and the reading of the list right after it
  await s.until(10); assert.deepEqual(s.saves, []);
  release();
  await s.until(11); assert.equal(s.saves.length, 1);
});

test('nothing starts after the window has closed, and the next window is used as before', async t => {
  const s = server(t);
  await s.until(5);
  const release = s.gate.tryAcquire();
  await s.until(15.2); release();
  await s.until(4 * 60 - 1);
  assert.deepEqual(s.saves, []);
  await s.until(4 * 60 + 15);
  assert.deepEqual(s.saves, [[4 * 60 + 6, 4]]);
});

test('looks do not pile up while something holds the archive for a day', async t => {
  const s = server(t);
  await s.until(5); s.gate.tryAcquire(); s.looks = 0;
  await s.until(15);
  assert.equal(s.looks, 19, 'minute 6, then every half minute, and once more when the window has just closed');
  s.looks = 0; await s.until(4 * 60);
  assert.equal(s.looks, 15, 'then only the fifteen-minute ticks, from minute 21 to minute 231');
  s.looks = 0; await s.until(24 * 60);
  assert.equal(s.looks, 5 * (19 + 15), 'the sixth window as the first');
  assert.deepEqual(s.saves, []);
});

test('a window is used once: after a failed or a stopped try there is no second one in it', async t => {
  for (const answer of ['history-observation-unavailable', Capture.YIELDED]) {
    const s = server(t, { answer });
    await s.until(5);
    const release = s.gate.tryAcquire();
    await s.until(8); release();
    await s.until(10); assert.equal(await s.owner.tick(), 'window-used');
    await s.until(3 * 60);
    assert.deepEqual(s.saves, [[8.5, 0]], answer);
    s.owner.stop(); t.mock.timers.reset();
  }
});

test('with a free archive the timer looks no more often than before, and a stopped timer not at all', async t => {
  const s = server(t);
  await s.until(3 * 60);
  assert.deepEqual([s.saves, s.looks], [[[6, 0]], 13]);
  s.owner.stop(); t.mock.timers.reset();
  const other = server(t);
  await other.until(5); other.gate.tryAcquire();
  await other.until(7); other.owner.stop(); other.looks = 0;
  await other.until(5 * 60);
  assert.equal(other.looks, 0);
});
