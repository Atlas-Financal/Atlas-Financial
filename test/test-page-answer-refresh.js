'use strict';
const workerFree = require('./lib/worker-free');
// Counts the workers a refresh starts and ends, so each must end with its refresh: the way back, ATLAS_CALCULATOR_STAYS=off.
// The calculator that stays loaded has its own test (test-refresh-engine.js).
process.env.ATLAS_CALCULATOR_STAYS = 'off';
// A page's Refresh and its answer (scripts/page-answer.js, #2282), with actual live workers, an invented household and loopback GETs only:
// the new picture is published while the answer is still open, a save can start at once and ends the lent worker, and an unchanged
// reading lends none and calculates nothing.
const assert = require('node:assert/strict');
const threads = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const PASS = randomBytes(12).toString('hex'), SECRET = randomBytes(32).toString('hex');
const fixture = require('./fixtures/budget-surface-data');
const read = fs.readFileSync;
fs.readFileSync = function (file, ...args) {
  if (typeof file === 'string' && path.basename(file) === 'transaction-identity.json') return JSON.stringify(fixture.identity);
  if (typeof file === 'string' && path.basename(file) === 'periods.json') return '{"asOf":"2026-07-31","monthly":[],"periods":{}}';
  return read.call(this, file, ...args);
};

if (threads.isMainThread) {
  const { environment, provider, CLOCK, pause } = require('./test-server-observation-memory');
  const gate = require('../scripts/period-history-session-gate').shared;
  const started = [], output = console.log, clock = Date.now;
  const Worker = threads.Worker;
  threads.Worker = class extends Worker {
    constructor(file, options) {
      super(file, { ...options, execArgv: ['--require', __filename] });
      this.what = path.basename(file); this.gone = workerFree(this);
      started.push(this);
    }
  };
  require('../scripts/period-history-refresh-capture').create = () => ({ offer() {} });
  const Refresh = require('../scripts/server-live-refresh'), PageAnswer = require('../scripts/page-answer');
  console.log = () => {};

  // Real gate and response path. Hold a preparation open so cancellation can
  // be observed at the very start of the signed-in read, before any figures.
  async function checkTraffic(picture) {
    const create = PageAnswer.create, serve = Refresh.servePage, stat = fs.statSync, readFile = fs.readFileSync;
    const file = path.resolve(__dirname, '..', 'data.json');
    const stalled = Object.assign(new (require('node:events').EventEmitter)(), {
      unref() {}, postMessage() { this.started = true; }, terminate() { this.stopped = true; if (this.threadId !== -1) { this.threadId = -1; this.emit('exit', 1); } return Promise.resolve(1); },
    });
    let answers, site, cancelledAtRead, requests = 0;
    try {
      fs.statSync = (name, ...args) => name === file ? { mtimeMs: 1 } : stat(name, ...args);
      fs.readFileSync = (name, ...args) => name === file ? '{}' : readFile(name, ...args);
      Refresh.servePage = () => { cancelledAtRead = stalled.stopped; return picture; };
      PageAnswer.create = options => {
        answers = create({ ...options, views: () => [picture] });
        return { ...answers, requestStarted() { requests++; return answers.requestStarted(); } };
      };
      const app = require('../server').createApplication({ env: { SITE_PASSWORD: PASS,
        SESSION_SECRET: SECRET, ATLAS_LIVE_OVERLAY: 'live' } });
      site = app.listen(0, '127.0.0.1');
      await require('node:events').once(site, 'listening');
      const base = 'http://127.0.0.1:' + site.address().port;
      const login = await fetch(base + '/login', { method: 'POST', redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `password=${PASS}` });
      const headers = { cookie: login.headers.get('set-cookie').split(';')[0] };
      const open = async () => (await fetch(base + '/data.json', { headers })).json();
      async function background() {
        assert.equal((await fetch(base + '/healthz')).status, 200);
        assert.equal(stalled.stopped, undefined, 'health cannot cancel');
        assert.equal((await fetch(base + '/', { redirect: 'manual' })).status, 302);
        assert.equal((await fetch(base + '/data.json')).status, 401);
        assert.equal(stalled.stopped, undefined, 'a stranger cannot cancel');
      }
      answers.prepare(stalled);
      await new Promise(resolve => setImmediate(resolve));
      assert.ok(stalled.started);
      await background();
      const first = await open();
      assert.equal(cancelledAtRead, true, 'signed request cancels before the read');
      assert.equal(first.forecastAnswers, undefined);
      for (let i = 0; i < 15; i++) {
        await pause(2000);
        assert.equal((await fetch(base + '/healthz')).status, 200);
        assert.equal(requests, 1, 'health cannot postpone preparation');
        assert.equal((await fetch(base + '/data.json')).status, 401);
        assert.equal(requests, 1, 'a stranger cannot postpone preparation');
        if (i >= 3 && JSON.parse(answers.body(first)).forecastAnswers) break;
      }
      assert.ok((await open()).forecastAnswers?.answers.length, 'reopening uses the prepared answer');
      await fetch(base + '/', { headers });
      assert.equal(requests, 3, 'signed page and figure requests count');
    } finally {
      if (site) {
        site.closeAllConnections();
        await new Promise(resolve => site.close(resolve));
      }
      PageAnswer.create = create; Refresh.servePage = serve;
      fs.readFileSync = readFile; fs.statSync = stat;
    }
  }

  (async () => {
    const server = await provider({ accountId: 501 });
    const data = fixture.canonical(), payload = { ...fixture.payload(), tags: [], recurringItems: [] };
    const env = { ...environment(server.base), RENDER_GIT_COMMIT: 'a'.repeat(40), ATLAS_PERIOD_HISTORY_CAPTURE: 'on' };
    let now = Date.parse(CLOCK);
    Date.now = () => now;
    const over = [];
    let next = value => over.push(value);
    async function refresh() {
      env.ATLAS_LIVE_OVERLAY_NOW = new Date(now).toISOString();
      server.payload(payload);
      await Refresh.servePage(data, env, { forceRefresh: true, browserActor: 'one', onRefreshOver: value => next(value) });
      for (let i = 0; i < 2000; i++) {
        let running = false;
        await pause(10);
        const result = await Refresh.servePage(data, env, { refreshStatusOnly: true, browserActor: 'one', onBackgroundRefresh() { running = true; } });
        if (!running) return result;
      }
      throw new Error('the refresh does not end');
    }
    try {
      // The lent worker is held and asked nothing: the refresh is over all the same.
      const first = await refresh();
      assert.equal(first.liveOverlay.fetchedAt, env.ATLAS_LIVE_OVERLAY_NOW, 'the new picture is there');
      assert.equal(over.length, 1);
      const lent = over[0].worker;
      assert.equal(lent.threadId > 0, true, 'while the worker still lives');
      assert.equal(gate.afterRefresh(), null, 'and a save does not wait for it');
      await lent.terminate();

      // With the real answers: published first, answered after it.
      const answers = PageAnswer.create({ build: 'Running commit abc1234', views: () => Refresh.pageViews(data, env) });
      const answered = document => answers.body(document).includes('"forecastAnswers"');
      next = answers.refreshed;
      now += 60000; payload.accounts[0].balance = 1215.01;
      const second = await refresh();
      assert.equal(second.liveOverlay.fetchedAt, env.ATLAS_LIVE_OVERLAY_NOW);
      for (let i = 0; i < 3000 && !answered(second); i++) await pause(10);
      const sent = JSON.parse(answers.body(second)).forecastAnswers.answers;
      assert.equal(started.filter(worker => worker.what === 'page-answer.js').length, 0, 'in the lent worker, no other');
      for (let i = 0, end = null; i < 3000 && !end; i++) { await pause(10); end = gate.spare(() => {}); end?.(); }

      // The bank says the same again: no worker is lent or started for it, and the answer is the one a calculation gives.
      now += 60000;
      const before = started.length, same = await refresh();
      assert.equal(same.liveOverlay.fetchedAt, env.ATLAS_LIVE_OVERLAY_NOW);
      const again = JSON.parse(answers.body(same)).forecastAnswers.answers;
      await pause(200);
      assert.equal(started.length, before + 1, 'only the refresh itself');
      assert.notEqual(again[0].key, sent[0].key);
      const fresh = PageAnswer.create({ build: 'Running commit abc1234', views: () => [same] });
      fresh.prepare();
      for (let i = 0; i < 3000 && !fresh.body(same).includes('"forecastAnswers"'); i++) await pause(10);
      assert.deepEqual(again, JSON.parse(fresh.body(same)).forecastAnswers.answers);
      for (let i = 0, end = null; i < 3000 && !end; i++) { await pause(10); end = gate.spare(() => {}); end?.(); }

      // A save that starts right after a changed refresh ends the lent worker before it has answered.
      now += 60000; payload.accounts[0].balance = 1215.02;
      let end = null;
      next = value => { answers.refreshed(value); end = gate.tryAcquire(() => {}); value.worker.ended = value.worker.gone; over.push(value); };
      const third = await refresh();
      assert.equal(third.liveOverlay.fetchedAt, env.ATLAS_LIVE_OVERLAY_NOW);
      await over.at(-1).worker.ended;
      await pause(200);
      assert.equal(answered(third), false, 'no answer beside the save');
      assert.equal(started.at(-1), over.at(-1).worker, 'and no other worker');
      end();
      for (let i = 0; i < 3000 && !answered(third); i++) await pause(10);
      assert.ok(answered(third), 'it is there after the save');
      await checkTraffic(third);
      output('Page answer refresh checks passed.');
    } finally { await server.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; })
    .finally(() => { console.log = output; Date.now = clock; threads.Worker = Worker; fs.readFileSync = read; });
}
