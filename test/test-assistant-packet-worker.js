'use strict';
// Invented inputs only. A packet must yield the request thread, and a
// queued read must stay tied to its own served version through publication.
const assert = require('node:assert/strict');
const { isMainThread, workerData, parentPort } = require('node:worker_threads');
const { deserialize } = require('node:v8');
const Assistant = require('../scripts/assistant-packet');
const Fixture = require('./fixtures/budget-surface-data');

if (!isMainThread) {
  const input = deserialize(workerData.bytes);
  assert.equal(input.env, undefined);
  assert.deepEqual(Object.keys(process.env), []);
  if (input.questionsMarkdown === 'hang') {
    parentPort.postMessage('hanging');
    setInterval(() => {}, 1000);
  }
  else if (input.questionsMarkdown === 'crash') throw new Error('private canary');
  else if (input.questionsMarkdown === 'calculation-error') parentPort.postMessage(null);
  else if (input.questionsMarkdown !== 'silent') parentPort.postMessage(Assistant.buildPacket(input));
} else {
  const test = require('node:test');
  const fs = require('node:fs');
  const now = Fixture.payload().fetchedAt;
  const opts = data => ({ data, env: { ATLAS_GIT_SHA: 'abcdef0', ignored: 'private' }, now,
    periods: { monthly: [] }, questionsMarkdown: '',
    sourceCheck: { check: { source: 'provider', qualified: true, checkedAt: now }, attemptedAt: now } });
  const unavailable = { message: 'assistant packet unavailable' };
  // Independent measurement: each worker message is one complete calculation.
  function observeBuilds(t) {
    let count = 0;
    const observe = worker => worker.on('message', packet => {
      if (packet?.schema === Assistant.SCHEMA) count++;
    });
    process.on('worker', observe);
    t.after(() => process.removeListener('worker', observe));
    return () => count;
  }
  test('both assistant routes await the worker after serving data', () => {
    const server = fs.readFileSync(require.resolve('../server'), 'utf8');
    const route = server.match(/async function buildCurrentAssistantPacket\b[\s\S]*?\n\}/)[0];
    assert.ok(route.includes('await PacketWorker.build(') && !route.includes('Assistant.buildPacket('));
    assert.ok(server.includes('getPacket: () => buildCurrentAssistantPacket(req, res)'));
    assert.ok(server.includes('res.json(await buildCurrentAssistantPacket(req, res))'));
  });
  test('three overlapping retained reads share one calculation and keep their exact receipts', async t => {
    const { createBuilder } = require('../scripts/assistant-packet-worker');
    const Live = require('../scripts/live-plan');
    const snapshot = Fixture.served();
    const inputs = [0, 1, 2].map(i => {
      const stamp = '2026-08-20T18:04:0' + i + '.000Z';
      const attempt = { source: 'provider', qualified: false, checkedAt: now,
        attemptedAt: stamp, reason: 'current-plan-withheld' };
      const data = Live.withLatestCompleteRefresh({ data: snapshot, checkedAt: now }, attempt, true);
      return { ...opts(data), now: stamp,
        sourceCheck: { check: { ...attempt, retained: true,
          displayHolds: i ? ['operating-plan-unavailable'] : [] }, attemptedAt: stamp } };
    });
    const expected = inputs.map(x => JSON.stringify(Assistant.buildPacket(x)));
    const starts = observeBuilds(t);
    const build = createBuilder();
    const reading = Promise.all(inputs.map(x => build(x)));
    inputs[1].sourceCheck.check.displayHolds.length = 0;
    inputs[1].data.liveOverlay.retainedRefresh.attempt.attemptedAt = null;
    const answers = await reading;
    assert.deepEqual(answers.map(x => JSON.stringify(x)), expected);
    assert.equal(starts(), 1);
    answers[0].metadata.freshness.retainedRefresh.attempt.reason = 'changed';
    answers[0].current.pending = null;
    assert.equal(JSON.stringify(answers[2]), expected[2]);
    // #2805: until then every question in a row worked out its own packet, beside whatever else ran.
    assert.equal(JSON.stringify(await build(inputs[0])), expected[0], 'a later question with the same inputs, with its own receipt');
    assert.equal(starts(), 1, 'worked out once');
    await build(opts(Fixture.served({ spendingCash: 233 })));
    assert.equal(starts(), 2, 'another reading is worked out');
  });

  test('a third reading is not rejected by the old RSS or waiter cutoff', async t => {
    const { createBuilder } = require('../scripts/assistant-packet-worker');
    const requests = [215, 240, 215, 290, 290].map(spendingCash => opts(Fixture.served({ spendingCash })));
    const expected = requests.map(x => JSON.stringify(Assistant.buildPacket(x)));
    const starts = observeBuilds(t);
    const build = createBuilder({ rss: () => 340 * 1024 ** 2 });
    const answers = await Promise.all(requests.map(x => build(x)));
    assert.deepEqual(answers.map(x => JSON.stringify(x)), expected);
    assert.equal(starts(), 3, 'active and queued duplicates share, different data does not');
  });
  test('a saved period changing mid-read separates work even before questions finish loading', async t => {
    const { createBuilder } = require('../scripts/assistant-packet-worker');
    const files = require('node:fs/promises');
    const original = files.readFile;
    const starts = observeBuilds(t);
    const build = createBuilder();
    const data = Fixture.served();
    const { periods, questionsMarkdown, ...input } = opts(data);
    let monthly = [], release;
    const hold = new Promise(resolve => { release = resolve; });
    files.readFile = async file => {
      if (file === Assistant.DEFAULT_PERIODS) return JSON.stringify({ monthly });
      assert.equal(file, Assistant.DEFAULT_QUESTIONS);
      await hold;
      return '';
    };
    try {
      const expected = Assistant.buildPacket({ ...input, periods, questionsMarkdown });
      const pending = Array.from({ length: 12 }, () => build(input));
      await new Promise(resolve => setImmediate(resolve));
      monthly = [{ month: '2026-01', income: 50, expenses: 10 }];
      const revised = build(input);
      release();
      const results = await Promise.all(pending);
      for (const value of results) assert.deepEqual(value, expected);
      assert.deepEqual(await revised, Assistant.buildPacket({ ...input, periods: { monthly }, questionsMarkdown }));
      assert.equal(starts(), 2);
    } finally { release(); files.readFile = original; }
  });

  test('separate settlement evidence, distinct versions and individual sanitization', async t => {
    const { build } = require('../scripts/assistant-packet-worker');
    const starts = observeBuilds(t);
    const a = opts(Fixture.served());
    const b = structuredClone(a);
    b.env.RENDER_GIT_COMMIT = '123abcf';
    b.sourceCheck = null;
    const c = structuredClone(a);
    c.data.settlementEvidenceStatus = { status: 'unavailable', reason: 'invalid-configuration' };
    const expected = [a, b, c].map(x => JSON.stringify(Assistant.buildPacket(x)));
    const bad = assert.rejects(build({ ...a, now: 'Bearer synthetic-canary' }), unavailable);
    const results = await Promise.all([a, b, c].map(x => build(x)));
    await bad;
    assert.deepEqual(results.map(x => JSON.stringify(x)), expected);
    assert.equal(starts(), 2);
  });

  test('transient memory pressure delays one calculation without refusing its readers', async t => {
    const { createBuilder } = require('../scripts/assistant-packet-worker');
    const starts = observeBuilds(t);
    let pressure = true;
    const build = createBuilder({ rss: () => (pressure ? 490 : 260) * 1024 ** 2 });
    const input = opts(Fixture.served());
    const all = Promise.all([build(input), build(input), build(input)]);
    pressure = false;
    const results = await all;
    assert.equal(starts(), 1);
    assert.equal(results.length, 3);
  });

  test('persistent memory pressure answers one, three and five readers, then workers resume', async t => {
    const { createBuilder } = require('../scripts/assistant-packet-worker');
    const starts = observeBuilds(t);
    const inputs = [215, 240, 215, 290, 290].map((spendingCash, i) => ({
      ...opts(Fixture.served({ spendingCash })), now: '2026-08-20T18:04:0' + i + '.000Z',
    }));
    const calculate = Assistant.buildPacket;
    const expected = inputs.map(input => JSON.stringify(calculate(input)));
    let pressure = true, calculations = 0;
    t.mock.method(Assistant, 'buildPacket', input => {
      calculations++;
      return calculate(input);
    });
    const build = createBuilder({ rss: () => (pressure ? 490 : 260) * 1024 ** 2 });
    for (const [size, distinct] of [[1, 1], [3, 1], [5, 2]]) {
      calculations = 0;
      const answers = await Promise.all(inputs.slice(0, size).map(input => build(input)));
      assert.deepEqual(answers.map(packet => JSON.stringify(packet)), expected.slice(0, size));
      assert.equal(calculations, distinct);
      assert.equal(starts(), 0);
    }
    pressure = false;
    assert.equal(JSON.stringify(await build(inputs[0])), expected[0]);
    assert.equal(starts(), 1);
    assert.equal(calculations, 2);
  });

  test('one worker handles an overlapping pair and retires before a later read', async () => {
    const { build } = require('../scripts/assistant-packet-worker');
    const seen = new Set();
    const launched = worker => seen.add(worker);
    process.on('worker', launched);
    try {
      const a = opts(Fixture.served()), b = opts(Fixture.served({ spendingCash: 412 }));
      const expected = JSON.stringify([a, b].map(v => Assistant.buildPacket(v)));
      assert.ok(JSON.stringify(await Promise.all([build(a), build(b)])) === expected);
      assert.equal(seen.size, 1);
      const failure = assert.rejects(build({ ...a, data: null }), unavailable), c = opts(Fixture.served({ spendingCash: 413 }));
      assert.ok(JSON.stringify(await build(c)) === JSON.stringify(Assistant.buildPacket(c)));
      await failure;
      assert.equal(seen.size, 3, 'failed worker retires before retrying the queue');
      const first = build(a);
      const second = assert.rejects(build({ ...b, data: null }), unavailable);
      assert.equal((await first).schema, Assistant.SCHEMA);
      await second;
      assert.equal(seen.size, 4);
    } finally { process.removeListener('worker', launched); }
  });
  test('two in flight, independent clocks and receipts, no cross-refresh reuse', async () => {
    const { build } = require('../scripts/assistant-packet-worker');
    const a = opts(Fixture.served()), b = opts(Fixture.served({ deficitPeriod: true }));
    b.now = '2026-08-20T23:59:59.000Z';
    b.sourceCheck.check.source = 'memory';
    const expected = [a, b].map(input => JSON.stringify(Assistant.buildPacket(input)));
    const pair = Promise.all([build(a), build(b)]);
    const joined = build(b);
    a.data.plan = b.data.plan = null;
    b.sourceCheck.check = null;
    let yielded = false;
    setImmediate(() => { yielded = true; });
    const result = await pair;
    assert.equal(JSON.stringify(await joined), expected[1]);
    assert.ok(yielded);
    assert.deepEqual(result.map(p => JSON.stringify(p)), expected);
    await assert.rejects(build(a), unavailable);
    const fresh = opts(Fixture.served({ spendingCash: 301 }));
    assert.equal(JSON.stringify(await build(fresh)), JSON.stringify(Assistant.buildPacket(fresh)));
  });
  // #2805. By hand: what a packet may stand beside is nothing, so a job that begins ends its worker, and it begins again afterwards.
  test('a packet waits for a refresh or a save, gives way to one, and never waits for ever', async t => {
    const { createBuilder } = require('../scripts/assistant-packet-worker');
    const gate = require('../scripts/period-history-session-gate').create();
    const a = opts(Fixture.served()), b = opts(Fixture.served({ spendingCash: 301 })), later = '2026-08-20T19:00:00.000Z';
    const [first, second] = [a, b].map(input => JSON.stringify(Assistant.buildPacket(input)));
    const starts = observeBuilds(t), live = new Set();
    const observe = worker => { live.add(worker); worker.once('exit', () => live.delete(worker)); };
    process.on('worker', observe);
    t.after(() => process.removeListener('worker', observe));
    const build = createBuilder({ gate, waitMs: 400 }), patient = createBuilder({ gate });
    const busy = { code: 'live-refresh-busy', message: /Try again in a minute/ };
    for (const begin of [() => gate.refreshStarted(), () => gate.tryAcquire(() => {}), () => gate.saveStarted()]) {
      const end = begin(), none = createBuilder({ gate, waitMs: 50 });
      await assert.rejects(none(a), busy, 'no packet yet: said so');
      const waits = patient({ ...a, now: later });
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(live.size, 0, 'none is begun');
      end();
      assert.equal((await waits).metadata.generatedAt, later);
    }
    // Spare work gives its turn to somebody who waits, and has it again afterwards.
    let gave = 0;
    let spareEnd;
    spareEnd = gate.spare(() => { gave++; setImmediate(spareEnd); }); // the stopped spare worker now reports its exit
    assert.equal(JSON.stringify(await build(a)), first);
    assert.equal(gave, 1);
    await gate.afterWork();
    // One that begins in the middle: the worker ends, the job waits its bound, and the last packet answers with its own time.
    const count = starts(), pending = build({ ...b, now: later });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(live.size, 1);
    const waiting = gate.beforeSave();
    assert.ok(waiting, 'the saver has to wait for the stopped packet worker');
    await waiting;
    const end = gate.tryAcquire(() => {});
    assert.ok(end, 'the save begins after actual exit');
    const older = await pending;
    assert.equal(live.size, 0);
    assert.equal(starts(), count, 'the packet was not finished beside the save');
    const own = JSON.parse(first), { retainedRefresh } = older.metadata.freshness;
    assert.equal(older.metadata.generatedAt, own.metadata.generatedAt);
    assert.deepEqual([older.metadata.sourceCheck.qualified, older.metadata.sourceCheck.reason], [false, 'refresh-not-started']);
    assert.equal(retainedRefresh.observedAt, own.metadata.sourceCheck.evidenceCheckedAt, 'when its rows were read');
    assert.deepEqual([older.metadata.freshness.confidence, retainedRefresh.asOf, retainedRefresh.attempt.reason],
      ['dated-opening', own.metadata.effectiveAsOf, 'live-refresh-busy']);
    const { freshness: told, sourceCheck: check, ...rest } = older.metadata, { freshness: was, sourceCheck: checked, ...before } = own.metadata;
    assert.deepEqual({ ...older, metadata: rest }, { ...own, metadata: before }, 'no figure moves');
    // The same inputs as the last packet need no work, so they never wait.
    assert.equal(JSON.stringify(await build(a)), first);
    end();
    assert.equal(JSON.stringify(await build(b)), second);
    // During a save a question of the newest reading is answered at once; after another refresh it waits its bound first.
    const save = gate.saveStarted();
    assert.equal((await build.duringSave()).metadata.effectiveAsOf, own.metadata.effectiveAsOf);
    save();
    assert.equal(await build.duringSave(), null);
    gate.refreshStarted()();
    const again = gate.saveStarted(), asked = performance.now();
    assert.ok(await build.duringSave());
    assert.ok(performance.now() - asked > 350);
    const soon = build.duringSave();
    again();
    assert.equal(await soon, null, 'the save ended in time: the question goes on');
    await assert.rejects((async () => { const run = gate.saveStarted(); try { await createBuilder({ gate, waitMs: 50 }).duringSave(); } finally { run(); } })(), busy);
  });
  // #2805, the review of #2807: the bound came while a packet was worked out on the server's own thread, the job was given up twice, and
  // the error ended the whole server. Whatever happens in a turn, it is given back once, and whoever comes next has theirs.
  test('a turn is given back exactly once, whatever happens in it', async t => {
    const { createBuilder } = require('../scripts/assistant-packet-worker');
    const Gate = require('../scripts/period-history-session-gate');
    const inputs = [215, 240, 290].map(spendingCash => opts(Fixture.served({ spendingCash })));
    const calculate = Assistant.buildPacket, expected = inputs.map(input => JSON.stringify(calculate(input)));
    const pressure = () => 420 * 1024 ** 2, room = () => 260 * 1024 ** 2;
    let slow = 0, broken = false;
    t.mock.method(Assistant, 'buildPacket', input => {
      for (const end = performance.now() + slow; performance.now() < end;);
      if (broken) throw new Error('private canary');
      return calculate(input);
    });
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const told = result => (result.status === 'fulfilled' ? 'answered' : result.reason.code === 'live-refresh-busy' ? 'busy'
      : result.reason.message === unavailable.message ? 'refused' : String(result.reason));
    async function round(name, { answers, options, during, spare }) {
      const gate = Gate.create();
      let given = 0;
      const watched = { ...gate, ask(stop) { const back = gate.ask(stop); if (!back) return null; given++; return () => { given--; back(); }; } };
      if (spare) gate.spare(spare);
      const build = createBuilder({ gate: watched, ...options });
      const asked = inputs.map(input => build(input));
      const results = (await Promise.allSettled([...asked, during?.(gate)])).slice(0, 3).map(told);
      await pause(50);
      assert.ok(results.every(result => answers.includes(result)), name + ': ' + results);
      assert.equal(given, 0, name + ': as many given back as taken');
      slow = 0; broken = false;
      // The next save, the next refresh, the next spare work and the next question.
      const save = gate.tryAcquire(() => {});
      assert.ok(save, name); save();
      gate.refreshStarted()();
      const other = gate.spare(() => {});
      assert.ok(other, name + ': the turn is free'); other();
      assert.equal(JSON.stringify(await build(inputs[1])), expected[1], name + ': the next question');
      assert.equal(given, 0, name);
      return results;
    }
    slow = 300;
    await round('the bound comes during a packet of its own thread', { answers: ['answered', 'busy'], options: { rss: pressure, waitMs: 450 } });
    slow = 300;
    await round('behind a refresh that ends just before the bound', { answers: ['answered', 'busy'], options: { rss: pressure, waitMs: 450 },
      during: async gate => { const end = gate.refreshStarted(); await pause(250); end(); } });
    broken = true; slow = 300;
    assert.ok((await round('it throws', { answers: ['refused', 'busy'], options: { rss: pressure, waitMs: 450 } })).includes('refused'));
    let reads = 0;
    await round('the memory cannot be read', { answers: ['refused', 'answered'],
      options: { rss: () => { if (++reads <= 2) throw new Error('private canary'); return room(); } } });
    await round('the work that gives way throws', { answers: ['answered'], options: {}, spare: () => { throw new Error('private canary'); } });
    await round('no worker starts', { answers: ['answered', 'busy'], options: { workerFile: 'invalid', waitMs: 40 } });
    // Workers of this file that die: with an error, without a word, or not at all.
    for (const questionsMarkdown of ['crash', 'silent', 'hang']) {
      const gate = Gate.create(), build = createBuilder({ gate, workerFile: __filename, timeoutMs: 3000, waitMs: 200 });
      slow = 100;
      const results = (await Promise.allSettled([build({ ...inputs[0], questionsMarkdown }), build(inputs[1]), build(inputs[2])])).map(told);
      assert.equal(results[0], 'answered', questionsMarkdown + ': on the own thread');
      assert.ok(results.every(result => ['answered', 'busy'].includes(result)), questionsMarkdown + ': ' + results);
      slow = 0;
      await pause(50);
      const other = gate.spare(() => {});
      assert.ok(other, questionsMarkdown); other();
      assert.equal(JSON.stringify(await build(inputs[1])), expected[1]);
    }
  });
  test('exit, crash, timeout and startup failure use the captured input and free the slot', async t => {
    const { createBuilder } = require('../scripts/assistant-packet-worker');
    const input = opts(Fixture.served());
    let crashes = 0, hangs = 0;
    const observe = worker => {
      worker.on('error', () => { crashes++; });
      worker.on('message', message => { if (message === 'hanging') hangs++; });
    };
    process.on('worker', observe);
    t.after(() => process.removeListener('worker', observe));
    const build = createBuilder({ workerFile: __filename, timeoutMs: 5000 });
    for (const questionsMarkdown of ['crash', 'silent', 'hang']) {
      const request = { ...input, questionsMarkdown };
      const expected = JSON.stringify(Assistant.buildPacket(request));
      const readings = [1, 2, 3].map(() => build(request));
      const next = build(input);
      for (const answer of await Promise.all(readings)) assert.equal(JSON.stringify(answer), expected);
      assert.equal(JSON.stringify(await next), JSON.stringify(Assistant.buildPacket(input)));
    }
    assert.equal(crashes, 1);
    assert.equal(hangs, 1);
    await assert.rejects(build({ ...input, data: () => null }), unavailable);
    assert.equal(JSON.stringify(await createBuilder({ workerFile: 'invalid' })(input)),
      JSON.stringify(Assistant.buildPacket(input)));
  });

  test('a calculation error is still an error and a worker calculation error is not retried', async t => {
    const { createBuilder } = require('../scripts/assistant-packet-worker');
    const input = opts(Fixture.served());
    const calculate = t.mock.method(Assistant, 'buildPacket');
    const build = createBuilder({ workerFile: __filename });
    await assert.rejects(build({ ...input, questionsMarkdown: 'calculation-error' }), unavailable);
    assert.equal(calculate.mock.callCount(), 0);
    const inline = createBuilder({ rss: () => 490 * 1024 ** 2 });
    await assert.rejects(inline({ ...input, data: null }), unavailable);
    assert.equal(calculate.mock.callCount(), 1);
  });

  test('the unchanged synchronous calculator and worker return identical bytes across households', async () => {
    const { build } = require('../scripts/assistant-packet-worker');
    const Live = require('../scripts/live-plan');
    const base = Fixture.served();
    const outputs = new Set();
    let pair = [];
    for (let i = 0; i < 36; i++) {
      const data = structuredClone(base);
      data.plan.income[1].amount += 17 * i;
      data.plan.bills[1].amount += i;
      data.plan.startingCash.breakdown[0].value += 103 * i;
      data.plan.defaults.targetBuffer = 50 * i;
      data.plan.budget.categories[0].plannedPayday += 7 * i;
      if (i % 3 === 1) {
        data.settlementEvidenceStatus = { status: 'qualified' };
        data.settlementEvidence = { commitments: [] };
      }
      if (i % 3 === 2) data.settlementEvidenceStatus = { status: 'unavailable', reason: 'invalid-configuration' };
      const input = opts(data);
      if (i % 4 === 1) {
        const attempt = { source: 'provider', qualified: false, checkedAt: null, attemptedAt: now,
          reason: 'current-plan-withheld' };
        input.data = Live.withLatestCompleteRefresh({ data, checkedAt: now }, attempt);
        input.sourceCheck.check = { ...attempt, retained: true };
      }
      if (i % 4 === 2) input.sourceCheck.check = null;
      if (i % 4 === 3) input.env.RENDER_GIT_COMMIT = '9876543';
      const expected = JSON.stringify(Assistant.buildPacket(input));
      pair.push({ input, expected });
      if (pair.length === 2) {
        const answers = await Promise.all(pair.map(row => build(row.input)));
        for (const [index, packet] of answers.entries()) {
          assert.ok(JSON.stringify(packet) === pair[index].expected, 'household ' + (i - 1 + index));
        }
        pair = [];
      }
      outputs.add(expected);
    }
    assert.ok(outputs.size >= 24, 'exercise different answers');
  });
}
