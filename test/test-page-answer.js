'use strict';
/* The page shows the server's finished answer and does not run Forecast again (#2282), and shows exactly what it would have worked out.
 * In every case the answer is not to the very question the page would ask, the page calculates as before. No refresh and no save waits for
 * it. Invented figures only: the saved periods file is an invented one for the page and for the server, never public/periods.json.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const PageAnswer = require('../scripts/page-answer');
const SessionGate = require('../scripts/period-history-session-gate');
const F = require('../public/forecast');
const { loadStackPage } = require('./lib/budget-page-harness');
const { pageScripts } = require('./lib/page-scripts');
const fixture = require('./fixtures/savings-daily-consumer-data');

const BUILD = 'Running commit abc1234';
const copy = value => JSON.parse(JSON.stringify(value));
let checks = 0;
const same = (a, b, label) => { assert.deepEqual(a, b, label); checks++; };
const ok = (value, label) => { assert.ok(value, label); checks++; };
const PERIODS = { asOf: '2026-09-15', monthly: [{ month: '2026-08' }], periods: { ytd: { months: 8, spending: [{ label: 'Groceries', total: 4800 },
  { label: 'Restaurants', total: 1200 }] } } };
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-page-answer-')), periodsFile = path.join(folder, 'invented-periods.json');
fs.writeFileSync(periodsFile, JSON.stringify(PERIODS));
process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true }));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// A server side of its own: the documents it may be asked for, and what the page would get for each.
function serverFor(documents, options = {}) {
  const gate = SessionGate.create(), server = PageAnswer.create({ build: BUILD, periodsFile, gate, views: () => documents, ...options });
  return Object.assign({ gate, has: document => server.body(document).includes('"forecastAnswers"'), send: (document, how) => JSON.parse(server.body(document, how) || JSON.stringify(document)),
    // Once the work is over: the turn for spare work is free again.
    async answered(document) {
      for (let i = 0, end = null; i < 2400 && !end; i++) { await pause(25); end = this.has(document) ? gate.spare(() => {}) : null; end?.(); }
      return this.send(document);
    } }, server);
}

async function page(data, { build = BUILD, saved = PERIODS } = {}) {
  let runs = 0;
  const Forecast = { ...F, recommend: (...args) => { runs++; return F.recommend(...args); } };
  const drawn = await loadStackPage({ data, periods: saved, Forecast, build });
  const seen = {};
  for (const key of drawn.periodKeys()) {
    drawn.selectPeriod(key);
    const sheets = new Set();
    for (const block of ['timeline', 'waterfall', 'cards', 'credit']) {
      seen[key + ' ' + block] = drawn.blockHtml(block);
      for (const [, name] of drawn.blockHtml(block).matchAll(/data-stack-sheet="([^"]+)"/g)) sheets.add(name.replaceAll('&amp;', '&'));
    }
    for (const name of sheets) seen[key + ' ' + name] = drawn.sandbox.StackSheet.html(drawn.context(), name);
  }
  return { status: drawn.status(), runs, seen };
}

(async () => {
  const data = copy(fixture());
  ok(data.liveOverlay?.applied === true, 'the invented document shows figures');
  const answers = serverFor([data]);
  same(answers.body(data), JSON.stringify(data), 'without an answer the document is sent as it is');
  answers.prepare();
  const sent = await answers.answered(data);
  same(sent.forecastAnswers.answers.length, 1, 'the answer goes with the document');
  same({ ...sent, forecastAnswers: undefined }, { ...copy(data), forecastAnswers: undefined }, 'and nothing else in it changes');

  const lend = failure => Object.assign(new EventEmitter(), { ended: 0, asked: null, terminate() {
    this.ended++;
    if (this.delayedExit) return this.delayedExit.promise;
    this.emit('exit', 0); return Promise.resolve(0);
  }, unref() {},
    postMessage(message) { this.asked = message; setImmediate(() => (failure ? this.emit(failure, new Error('invented')) : PageAnswer.answer(message,
      { postMessage: reply => this.emit('message', reply) }))); } });

  // Stall a worker after its first result. A request must return synchronously,
  // without waiting for exit or exposing that unfinished batch.
  const { mock } = require('node:test');
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let available = true;
    const idle = serverFor([], { views: () => available ? [data] : [] }), plain = JSON.stringify(data);
    const step = () => new Promise(resolve => setImmediate(resolve));
    for (let i = 0; i < 10; i++) {
      const worker = lend(null);
      worker.delayedExit = Promise.withResolvers();
      worker.postMessage = () => worker.emit('message', { key: sent.forecastAnswers.answers[0].key,
        at: data.liveOverlay.fetchedAt ?? null, advice: '{}' });
      idle.refreshed({ worker });
      await step();
      same(worker.ended, 0, 'a new preparation has the spare slot');
      same(idle.body(data), plain, 'no partial answer');
      const finish = idle.requestStarted(), close = idle.requestStarted();
      same(worker.ended, 1, 'request stops the worker before serving');
      worker.emit('message', { finished: true });
      same(idle.body(data), plain, 'late completion ignored');
      same(idle.gate.spare(() => {}), null, 'the stopped worker still owns the spare slot before exit');
      worker.emit('exit', 0); worker.delayedExit.resolve(0);
      const release = idle.gate.spare(() => {});
      ok(release, 'no spare slot retained');
      release();
      finish(); finish();
      mock.timers.tick(8000);
      const stillFree = idle.gate.spare(() => {});
      ok(stillFree, 'finish and close cannot release another request');
      stillFree();
      const blocked = lend(null);
      idle.prepare(blocked);
      same(blocked.ended, 1, 'another response remains open');
      close();
      const early = lend(null);
      idle.refreshed({ worker: early });
      same(early.ended, 1, 'a refresh cannot lend its worker during phone calculation');
      // Let the retry find no current picture between rounds.
      available = false;
      mock.timers.tick(7000);
      await step();
      available = true;
    }
    for (const alreadyGone of [false, true]) {
      const lost = lend(null), owner = serverFor([data]);
      if (alreadyGone) lost.threadId = -1;
      owner.refreshed({ worker: lost });
      if (!alreadyGone) lost.emit('exit', 1);
      await step();
      const released = owner.gate.spare(() => {});
      ok(released && !lost.asked, 'an early exit cannot hold the gate');
      released();
    }
    // A save releases its slot and a fresh preparation wins it before the
    // queued retry resumes. The same pending document needs just one pass.
    let passes = 0;
    const queued = serverFor([], { views() { passes++; return [data]; } });
    const saved = queued.gate.saveStarted();
    queued.body(data, { start: true });
    mock.timers.tick(7000);
    saved();
    queued.prepare(lend(null));
    await step(); await step(); await step();
    same(passes, 1, 'the queued retry yields to work already started');

    let calls = 0;
    const delivery = serverFor([], { views() { calls++; return []; } });
    same(delivery.body(data, { start: true }), plain, 'immediate fallback');
    mock.timers.tick(6000);
    await step();
    same(calls, 0, 'leave the phone alone');
    delivery.requestStarted()();
    mock.timers.tick(6000);
    await step();
    same(calls, 0, 'another request restarts the interval');
    mock.timers.tick(1000);
    await step();
    same(calls, 1, 'prepare once after quiet');
    delivery.requestStarted()();
  } finally { mock.timers.reset(); }

  const before = await page(data), after = await page(sent);
  same([before.status, before.runs, after.status, after.runs], ['rendered', 1, 'rendered', 0], 'the page no longer runs Forecast');
  ok(Object.keys(before.seen).length > 8 && Object.values(before.seen).some(html => /\$\d/.test(html)), 'the pages compared hold figures');
  same(after.seen, before.seen, 'every pay period, block and drawer is the same');

  // A planted cent proves that the comparison looks at what the server sent.
  const planted = copy(sent);
  const surplus = planted.forecastAnswers.answers[0].advice.payPeriodViews.find(view => view.role === 'active').stackSummary.surplus;
  surplus.amount = (surplus.amount || 0) + 1;
  assert.notDeepEqual((await page(planted)).seen, before.seen);
  checks++;

  // Not this page's question, or not this page's build: the page asks Forecast itself.
  const changed = change => { const other = copy(sent); change(other); return other; };
  for (const [label, document, options] of [
    ['another build', sent, { build: 'Running commit def5678' }],
    ['a page that cannot tell its build', sent, { build: 'Running build unavailable' }],
    ['other saved periods than the server has', sent, { saved: { ...PERIODS, asOf: '2026-01-01' } }],
    ['no saved periods', sent, { saved: null }],
    ['another day', changed(d => { d.meta.asOf = F.addDays(d.meta.asOf, 1); })],
    ['a plan a cent off', changed(d => { d.plan.bills[0].amount += 0.01; })],
    ['no answers', changed(d => { d.forecastAnswers.answers = []; })],
  ]) {
    const shown = await page(document, options), plain = await page({ ...document, forecastAnswers: undefined }, options);
    ok(shown.runs >= 1 && shown.runs === plain.runs, label + ': the page calculates');
    same(shown.seen, plain.seen, label + ': and shows its own result');
  }

  // An older picture whose last try fell after a payday: the page shows the new period, from the reading of the old one's last day or
  // from the plan alone. The server answers those questions too, and the page is the same.
  const cycle = F.spendingCycle(data.plan, data.meta.asOf);
  for (const [asOf, tried] of [[cycle.end, F.addDays(cycle.end, 2)], [data.meta.asOf, F.addDays(cycle.end, 3)]]) {
    const older = copy(data), observedAt = asOf + 'T18:00:00.000Z';
    older.meta.asOf = asOf;
    older.liveOverlay.retainedRefresh = { schema: 'atlas-latest-complete-refresh/v1', observedAt, asOf,
      attempt: { source: 'provider', qualified: false, checkedAt: null, attemptedAt: tried + 'T18:00:00.000Z', reason: 'current-observation-unavailable' } };
    const server = serverFor([older]);
    server.prepare();
    const own = await page(older), shown = await page(await server.answered(older));
    ok(own.status === 'rendered' && own.runs >= 1 && shown.runs === 0, 'after a payday the page does not calculate either: ' + own.runs + ' and ' + shown.runs);
    same(shown.seen, own.seen, 'and shows the same');
  }
  // The everyday account's own list is still of the period that ended (#2560): the page also asks how that period stood while it ran.
  {
    const lagging = copy(data), packet = lagging.liveOverlay.currentPeriodActuals, before = F.addDays(cycle.start, -1);
    packet.syncEvidence = ['chequing-a', 'chequing-b'].map(id => ({ id, role: 'household-cash', syncEvidence: 'proven',
      transactionSyncDay: id === 'chequing-b' ? before : data.meta.asOf }));
    const server = serverFor([lagging]);
    server.prepare();
    const own = await page(lagging), current = await page(data), shown = await page(await server.answered(lagging));
    ok(own.status === 'rendered' && own.runs === current.runs + 1 && shown.runs === 0, 'nor while one account lags: ' + own.runs + ' and ' + shown.runs);
    same(shown.seen, own.seen, 'and shows the same');
  }

  // A document without figures has nothing to answer; an ordinary opening without an answer starts one for the next opening.
  same(answers.send({ ...data, liveOverlay: { applied: false } }).forecastAnswers, undefined, 'a page without figures gets none');
  const named = copy(data);
  named.liveOverlay.otherIncomeReceipts = [{ name: 'Invented receipt', note: 'Invented note' }];
  same(answers.body(named, { start: true }), null, 'scoped receipt text stays in the original document only');
  const later = serverFor([]);
  same(later.send(data, { start: true }).forecastAnswers, undefined, 'the first opening is sent as before');
  same((await later.answered(data)).forecastAnswers.answers.length, 1, 'the next has the answer');

  // The server confirmed that a later reading found nothing changed: the answer that is held serves it, and nothing is calculated.
  const [T0, T1, T2] = ['2026-10-05T18:00:00.000Z', '2026-10-05T18:05:00.000Z', '2026-10-05T18:10:00.000Z'];
  const reading = (at, change = () => {}) => {
    const next = copy(data);
    Object.assign(next.liveOverlay, { fetchedAt: at, observedAt: at, closedPeriods: { reads: [{ start: '2026-09-04', end: '2026-09-17',
      list: [{ at: '2026-09-20T18:00:00.000Z', asOf: '2026-09-20', rows: [], paid: [], credit: { rows: [] } }, { at, asOf: '2026-10-05', rows: [], paid: [], credit: { rows: [] } }] }] } });
    next.periodHistory = [{ capturedAt: '2026-09-18T18:00:00.000Z', content: { kind: 'closing', period: { start: '2026-09-04', end: '2026-09-17' }, publication: {} } }];
    change(next);
    return next;
  };
  const steady = serverFor([reading(T0)]);
  steady.refreshed({});
  const first = (await steady.answered(reading(T0))).forecastAnswers.answers[0];
  same(steady.has(reading(T1)), false, 'a later reading that nobody confirmed has none');
  steady.refreshed({ unchangedFrom: T0, at: T1 });
  steady.refreshed({ unchangedFrom: T1, at: T2 });
  for (const at of [T1, T2]) {
    const again = steady.send(reading(at)), fresh = serverFor([reading(at)]);
    fresh.prepare();
    ok(again.forecastAnswers.answers[0].key !== first.key, 'the fingerprint still has the time in it');
    same(again.forecastAnswers.answers, (await fresh.answered(reading(at))).forecastAnswers.answers, 'and it is the answer a new calculation gives');
    const shown = await page(again), own = await page(reading(at));
    same([shown.runs, own.runs], [0, 1], 'the page does not calculate either');
    same(shown.seen, own.seen, 'and shows the same');
  }
  // The page keeps its own rule for an unchanged reading, whether the server's answer came with neither, one or both of the two.
  const counted = { ...F, runs: 0, recommend(...args) { this.runs++; return F.recommend(...args); } };
  counted.recommend = counted.recommend.bind(counted);
  const live = at => reading(at, d => { Object.assign(d.liveOverlay, { operatingPlan: 'live', currentPeriodActuals: { ...d.liveOverlay.currentPeriodActuals,
    transactionCoverage: 'complete', pendingCoverage: 'complete' } }); d.meta.asOf = F.financialDate(at); });
  const both = serverFor([live(T0)]);
  both.refreshed({});
  const withAnswer = await both.answered(live(T0));
  for (const [first, next, runs] of [[withAnswer, live(T1), 0], [live(T0), live(T1), 1], [live(T0), { ...live(T1), forecastAnswers: { build: BUILD, answers: [] } }, 1]]) {
    counted.runs = 0;
    const open = await loadStackPage({ data: first, periods: PERIODS, Forecast: counted, build: BUILD, globals: { structuredClone } });
    ok(await open.refreshInPlace(next, { unchangedFrom: T0 }), 'the refresh lands in place');
    same([open.status(), counted.runs], ['rendered', runs], 'an unchanged reading is not calculated again on the page');
  }
  for (const [label, change] of [
    ['a purchase of a cent', d => { d.liveOverlay.currentPeriodActuals = { ...d.liveOverlay.currentPeriodActuals, transactions: [...(d.liveOverlay.currentPeriodActuals?.transactions || []), { id: 'invented-cent', amount: 0.01, date: '2026-10-05' }] }; }],
    ['a plan a cent off', d => { d.plan.bills[0].amount += 0.01; }],
    ['another time in an earlier read', d => { d.liveOverlay.closedPeriods.reads[0].list[0].at = T0; }],
    ['another saved period', d => { d.periodHistory[0].content.publication = { surplus: 1 }; }],
    ['the older picture of it', d => { d.liveOverlay.retainedRefresh = { observedAt: T1, attempt: null }; }],
  ]) same(steady.has(reading(T1, change)), false, label + ': confirmed or not, that is another question');
  // A period saved from the first of the two readings: only the second is later than it, and that can change what Forecast says.
  const saved = d => { d.periodHistory[0].capturedAt = T0; }, tied = serverFor([reading(T0, saved)]);
  tied.refreshed({});
  await tied.answered(reading(T0, saved));
  tied.refreshed({ unchangedFrom: T0, at: T1 });
  same(tied.has(reading(T1, saved)), false, 'a saved period from between the readings: calculated');

  // A finished refresh lends its worker. It is asked after the refresh is published, and ended, also when it fails or says nothing.
  for (const failure of ['error', 'exit', null]) {
    const lent = lend(failure), lender = serverFor([data]);
    same([lender.refreshed({ worker: lent }), lent.asked], [undefined, null], 'the refresh does not wait');
    for (let i = 0; i < 400 && !lent.ended; i++) await pause(25);
    ok(lent.ended === 1 && lent.asked.documents.length === 1, 'the lent worker is asked and ended: ' + failure);
    same(lender.has(data), !failure, 'and only a finished one gives an answer');
  }

  // A save or another refresh that starts ends the work at once; it is done after that, by a worker of its own.
  for (const [label, start] of [['a save', gate => gate.tryAcquire(() => {})], ['a save of the last picture', gate => gate.saveStarted()],
    ['a refresh', gate => gate.refreshStarted()]]) {
    const lent = lend(null), server = serverFor([data]), before = start(server.gate);
    server.refreshed({ worker: lent });
    ok(lent.ended === 1 && !lent.asked, label + ' under way: the worker is not kept');
    before();
    const second = serverFor([data]), kept = lend(null);
    second.refreshed({ worker: kept });
    const end = start(second.gate);
    same(kept.ended, 1, label + ' ends it before it goes on itself');
    await pause(300);
    same([second.has(data), second.gate.spare(() => {})], [false, null], 'nothing is worked out beside ' + label);
    end();
    ok((await second.answered(data)).forecastAnswers, 'and the answer is there after ' + label);
  }
  // An answer waits packed: its text beside a save, for every picture kept, was a good part of the server's memory.
  const posted = [];
  PageAnswer.answer({ documents: [JSON.stringify(data)], periodsFile }, { postMessage: message => posted.push(message) });
  const waiting = posted[0].advice, asText = JSON.stringify(sent.forecastAnswers.answers[0].advice);
  ok(waiting instanceof Uint8Array && waiting.byteLength * 4 < asText.length && waiting.buffer.byteLength * 3 < asText.length,
    'a waiting answer takes less than a quarter of its text');
  const whole = answers.body(data), [{ key }] = sent.forecastAnswers.answers;
  ok(Buffer.isBuffer(whole) && /[^\x00-\x7f]/.test(asText), 'the page gets bytes: one text more would be the whole document again, at two bytes a character');
  same(whole.toString(), `${JSON.stringify(data).slice(0, -1)},"forecastAnswers":{"build":"${BUILD}","answers":[{"key":"${key}","advice":${asText}}]}}`, 'the very same ones');
  // Memory while a save runs: no page worker, and the document of the last opening is given up. The next work reads the pictures anew.
  for (const early of [true, false]) {
    const now = copy(data), shown = [], kept = serverFor([], { views: () => shown });
    let saved = null;
    if (early) saved = kept.gate.saveStarted();
    kept.body(data, { start: true }); // the opening, with its whole document
    if (!early) saved = kept.gate.saveStarted();
    now.plan.bills[0].amount += 1;
    shown.push(now);
    saved();
    await kept.answered(now);
    same([kept.has(now), kept.has(data)], [true, false], 'the old document is not kept beside a save: ' + (early ? 'opened during it' : 'opened before it'));
  }
  const reader = serverFor([]);
  ok(reader.gate.tryAcquire() && reader.gate.spare(() => {}), 'a reader of the saved periods is no save');

  // The parts left out are read by no page script.
  for (const name of PageAnswer.UNREAD) {
    const readers = pageScripts().filter(({ source }) => new RegExp(`(?:recommendation|advice|\\bget\\([^)]*)\\??\\.${name}\\b|\\[['"\`]${name}['"\`]`).test(source));
    same(readers.map(row => row.file), [], name + ' is not read by the page');
  }
  console.log(`test-page-answer: ${checks} checks passed`);
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
