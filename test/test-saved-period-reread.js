'use strict';
// #2513, #2633: the page is served the list of saved periods as it was last read. That list was read again only when a page asked for it and
// it was ten minutes old, not when a save had just added to it. So the first page after a save showed the figure from before it.
// Here both writers, the page's reader and the session gate are the real ones, over the real archive rules; only the database and
// the worker threads are not there. Invented household: 1,400.00 pay every second Friday, one Groceries budget of 300.00.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { household, archive, visit, clockOf, PAYDAYS } = require('./fixtures/saved-history-household');
const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');
const Operating = require('../scripts/operating-answer');
const SessionGate = require('../scripts/period-history-session-gate');
const Read = require('../scripts/period-history-read');
const Capture = require('../scripts/period-history-refresh-capture');
const Auto = require('../scripts/period-history-auto-capture');

const [A, B] = PAYDAYS, SPEND = [['2026-10-12', 50]]; // A = Oct 9 to 22, B = Oct 23 to Nov 5
const ON = { [Capture.FLAG]: 'on', [Auto.FLAG]: 'on' };
const reading = (day, more = {}) => household({ day, spend: SPEND, ...more });
const turns = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };

// One server: its reader and its two writers on one gate. `now` stands still unless a test moves it: no list gets old here.
function server(book, { env = ON, open } = {}) {
  const s = { gate: SessionGate.create(), now: Date.parse('2026-10-24T20:00:00Z'), reads: 0, saves: [], fail: null, order: [] };
  const openStore = open || (async () => { s.reads++; s.order.push('read'); if (s.fail) throw Object.assign(new Error('invented'), { code: s.fail }); return book.store; });
  s.reader = Read.create({ env, openStore, clock: () => s.now, log: () => {}, gate: s.gate });
  s.list = () => s.reader.withHistory({});
  s.closes = () => (s.list().periodHistory || []).filter(row => row.content.kind === 'closing').map(row => row.content.period.start);
  // The capture worker, in this process: its answer is given when the test says so, or worked out from `input`.
  s.workers = [];
  const spawn = data => {
    const worker = Object.assign(new EventEmitter(), { data, unref() {}, terminate: async () => { worker.emit('exit', 1); } });
    s.workers.push(worker); s.order.push('save');
    return worker;
  };
  s.answer = value => { const worker = s.workers.at(-1); worker.emit('message', value); worker.emit('exit', 0); }; // as the real worker ends
  const log = line => s.saves.push(JSON.parse(line));
  const writer = Capture.create({ gate: s.gate, spawn, log, clock: () => s.now });
  s.offer = (more = {}) => writer.offer({ canonical: {}, evidence: { payload: {} }, env: ON, day: 'invented-day', ...more });
  s.save = async (input, transferPeriods) => { // a whole save by the refresh writer
    assert.equal(s.offer(), 'started'); await turns();
    s.answer(await visit(input, book, transferPeriods)); await turns();
    return s.saves.at(-1);
  };
  return s;
}
// What the Budget page shows for period A, from the bank reading it has and the list it is served.
function surplusOfA(input, s) {
  const live = Live.fromObservation(structuredClone(input)), periodHistory = s.list().periodHistory;
  const views = Forecast.recommend(live.data.plan, Operating.asOfFrom(live.data, {}), { ...Operating.recommendOpts(live.data, {}), periods: [], periodHistory }).payPeriodViews;
  return views.find(view => view.start === A).stackSummary.surplus.amount;
}

test('a payday move that has just been saved is on the next page, also when that page has an older bank reading', async () => {
  const book = archive(), s = server(book), before = reading('2026-10-24');
  await visit(before, book); // the finished period is saved: 1,400.00 - 50.00
  s.list(); await turns();
  assert.equal(surplusOfA(before, s), 1350);
  // Payday, 600.00 is moved to Savings. The next reading shows it, and it is saved with the period.
  const saved = await s.save(reading('2026-10-26', { sweep: [B, 600] }), [{ start: A, amount: 600 }]);
  assert.equal(saved.closing, 'appended');
  assert.equal(surplusOfA(before, s), 600, 'the first page after the save, no ten minutes later');
  assert.equal(s.reads, 2, 'one reading more');
});

test('a period the timer has saved from its own later reading is on the next page', async () => {
  const book = archive(), s = server(book), first = reading('2026-10-24');
  await visit(reading('2026-10-13'), book);
  s.list(); await turns();
  assert.equal(surplusOfA(first, s), 1350, 'worked out from the reading the page has');
  // The timer reads the bank itself, and what it reads is never shown. A purchase of 80.00 on Oct 20 has come in: 1,400.00 - 130.00.
  const later = reading('2026-10-25', { spend: [...SPEND, ['2026-10-20', 80]] });
  let clock = Date.parse('2026-10-25T07:00:00Z');
  while (!Auto.slotAt(clock)) clock += 60000;
  const timer = Auto.create({ env: ON, gate: s.gate, loadCanonical: () => structuredClone(later.data), clock: () => clock, log: () => {},
    run: data => Auto.runOnce({ ...data, env: {}, openStore: async () => book.store, observe: async () => ({ qualified: true, evidence: { payload: later.payload } }),
      buildInput: () => structuredClone(later), now: clockOf(later) }) });
  clock += Auto.TICK_MS; while (!Auto.slotAt(clock)) clock += 60000; // the next window: this one opened before the server started
  assert.equal(await timer.tick(), 'appended'); await turns();
  assert.equal(surplusOfA(first, s), 1270);
  assert.equal(s.reads, 2);
  clock += 60000;
  assert.equal(await timer.tick(), 'saved'); await turns();
  assert.equal(s.reads, 2, 'and not again');
});

test('a save that added nothing costs no reading', async () => {
  const s = server(archive()); s.list(); await turns();
  for (const word of ['already-captured', 'history-closing-incomplete', 'duplicate', 'not-due', 'history-store-unavailable']) {
    s.now += Capture.RETRY_MS; s.list(); await turns();
    const reads = s.reads;
    s.offer({ day: word }); await turns(); s.answer({ closing: word, opening: 'already-captured' }); await turns();
    s.list(); await turns();
    assert.equal(s.reads, reads, word);
  }
});

test('an earlier period completed in a run whose own close is refused is told as well', async () => {
  const book = archive(), s = server(book), at = (day, ...pay) => household({ day, spend: SPEND, pay });
  const states = () => s.list().periodHistory.filter(row => row.content.kind === 'closing').map(row => [row.content.period.start, row.content.closingState]);
  await visit(at('2026-10-13', A), book);
  await visit(at('2026-11-08'), book); // no pay in this reading: period A is saved as provisional at last, period B is refused
  s.list(); await turns();
  assert.deepEqual(states(), [[A, 'provisional']]);
  const saved = await s.save(at('2026-11-10', A)); // now the pay of period A is there, that of period B is not
  assert.deepEqual([saved.closing, saved.opening], ['history-closing-incomplete', 'already-captured'], 'neither word says that something was added');
  assert.deepEqual(states(), [[A, 'complete-at-capture']]);
  assert.equal('wrote' in await visit(at('2026-11-10', A), book), false, 'a run that adds nothing does not say it did');
});

test('the reading waits for a refresh, and for whoever already waits for the archive', async () => {
  const s = server(archive()); s.list(); await turns(); s.order.length = 0;
  s.offer(); await turns();
  const ended = s.gate.refreshStarted(); await turns(); // stops the save once; nobody can say whether it had written
  assert.equal(s.saves.at(-1).closing, Capture.YIELDED);
  assert.deepEqual(s.order, ['save'], 'nothing is read while the refresh runs');
  ended(); await turns();
  assert.deepEqual(s.order, ['save', 'save'], 'the stopped save goes first');
  s.answer({ closing: 'already-captured', opening: 'already-captured' }); await turns();
  assert.deepEqual(s.order, ['save', 'save', 'read'], 'then the list is read, once: the stopped save may have written');
  s.workers.at(-1).emit('exit', 0); await turns();
  assert.equal(s.order.length, 3);
});

test('a refresh and a save are never held up by a page that asks in the meantime', async () => {
  const s = server(archive()); s.list(); await turns(); s.order.length = 0;
  s.offer(); await turns(); s.answer({ closing: 'appended', opening: 'appended' });
  const ended = s.gate.refreshStarted();
  s.reader.withHistory({}, { deferRefresh: true }); await turns(); // the page while its refresh runs
  assert.deepEqual(s.order, ['save']);
  ended(); await turns();
  assert.deepEqual(s.order, ['save', 'read']);
  s.list(); s.list(); await turns();
  assert.equal(s.order.length, 2, 'the page after it finds the new list');
});

test('if that reading fails the page stays as it was, and the next page asks again', async () => {
  const book = archive(), s = server(book), first = reading('2026-10-24');
  await visit(reading('2026-10-13'), book); s.list(); await turns();
  s.fail = 'history-store-unavailable';
  await s.save(first);
  assert.equal(s.reads, 2);
  s.fail = null;
  const page = s.list(); await turns();
  assert.deepEqual([page.periodHistoryStatus, page.periodHistory.length], [undefined, 1], 'the list from before, not called unavailable');
  assert.deepEqual([s.closes(), s.reads], [[A], 3], 'the page after it has the saved period');
  // An archive that stays away is said, and asked every ten minutes, as before.
  s.fail = 'history-store-unavailable'; s.now += Read.REFRESH_MS;
  s.list(); await turns();
  assert.equal(s.list().periodHistoryStatus.reason, 'history-store-unavailable'); await turns();
  assert.equal(s.reads, 4);
});

test('a save before any page, a restart, and an archive that may not be read', async () => {
  const book = archive(), s = server(book);
  await s.save(reading('2026-10-24'));
  assert.deepEqual([s.closes(), s.reads], [[A], 1], 'the first page already has the list');
  const next = server(book);
  assert.equal(next.list().periodHistoryStatus.reason, 'history-not-loaded', 'a new process starts with nothing, as before'); await turns();
  assert.deepEqual([next.closes(), s.reads], [[A], 1], 'and does not wake the old one');
  const held = server(archive(), { env: { ...ON, [Capture.FLAG]: 'hold' } });
  held.offer(); await turns(); held.answer({ closing: 'appended', opening: 'appended' }); await turns();
  assert.equal(held.reads, 0, 'on hold nothing is read');
});
