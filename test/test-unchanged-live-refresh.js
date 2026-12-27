'use strict';
// Actual live workers and Stack status install, invented household and loopback GETs only.
const assert = require('node:assert/strict');
const threads = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const fixture = require('./fixtures/budget-surface-data');
const read = fs.readFileSync;
fs.readFileSync = function (file, ...args) {
  if (typeof file === 'string' && path.basename(file) === 'transaction-identity.json') return JSON.stringify(fixture.identity);
  if (typeof file === 'string' && path.basename(file) === 'periods.json') return 'null';
  return read.call(this, file, ...args);
};

if (threads.isMainThread) {
  const { environment, provider, CLOCK, pause } = require('./test-server-observation-memory');
  const { loadStackPage } = require('./lib/budget-page-harness');
  const Forecast = require('../public/forecast');
  const exits = [], stages = [], offers = [];
  const Worker = threads.Worker;
  threads.Worker = class extends Worker {
    constructor(file, options) {
      super(file, { ...options, execArgv: ['--require', __filename] });
      exits.push(new Promise(resolve => this.once('exit', resolve)));
    }
  };
  require('../scripts/period-history-refresh-capture').create = () => ({ offer: input => offers.push(input) });
  const Refresh = require('../scripts/server-live-refresh');
  const output = console.log, clock = Date.now;
  console.log = line => { if (String(line).startsWith('{"type":"live-refresh-stages"')) stages.push(JSON.parse(line)); };

  async function run() {
    const server = await provider({ accountId: 501 });
    const data = fixture.canonical();
    const payload = { ...fixture.payload(), tags: [], recurringItems: [] };
    const env = { ...environment(server.base), RENDER_GIT_COMMIT: 'a'.repeat(40), ATLAS_PERIOD_HISTORY_CAPTURE: 'on' };
    let now = Date.parse(CLOCK) - 60000;
    Date.now = () => now;

    async function refresh(label, { hit = false, page = false, failed = false, at, bankTime } = {}) {
      now = at ? Date.parse(at) : now + 60000;
      env.ATLAS_LIVE_OVERLAY_NOW = new Date(now).toISOString();
      server.payload(payload);
      const start = server.calls.length, count = stages.length, before = offers.length;
      let check, from, result;
      const options = { forceRefresh: true, onCheck: c => { check = c; } };
      if (page) {
        await Refresh.servePage(data, env, { ...options, browserActor: 'one' });
        for (let i = 0; i < 2000; i++) {
          let pending = false;
          await pause(10);
          result = await Refresh.servePage(data, env, { ...options, forceRefresh: false, refreshStatusOnly: true,
            browserActor: 'one', onBackgroundRefresh: () => { pending = true; },
            onPageAdmission(admission, current, previous) {
              assert.equal(admission, 'eligible-for-display');
              assert.ok(current());
              from = previous;
            } });
          if (!pending) break;
        }
      } else result = await Refresh.serve(data, env, options);
      await Promise.all(exits);
      const t = stages.at(-1);
      assert.equal(stages.length, count + 1, label + ' starts one worker');
      assert.equal(t.source, 'provider');
      assert.equal(t.workerComplete, true);
      assert.ok(t.providerAcquireMs > 0 && server.calls.length > start, label + ' fetches');
      if (hit) {
        assert.equal(server.calls.length - start, 11);
        assert.deepEqual([t.normalizeMs, t.overlayMs, t.forecastMs, t.sourceReplayMs], [null, null, null, null], label);
        assert.equal(offers.length, before + 1, 'capture still offered');
        assert.equal(offers.at(-1).evidence.payload.fetchedAt, env.ATLAS_LIVE_OVERLAY_NOW);
      } else if (!failed) assert.ok(t.normalizeMs > 0 && t.overlayMs > 0, label + ' must calculate');
      if (failed) {
        assert.equal(offers.length, before);
        assert.equal(check.qualified, false);
        assert.ok(result.liveOverlay.retainedRefresh, label + ' only a dated fallback');
        assert.notEqual(result.liveOverlay.observedAt, env.ATLAS_LIVE_OVERLAY_NOW);
      } else {
        assert.equal(check.qualified, true, label);
        assert.equal(check.checkedAt, env.ATLAS_LIVE_OVERLAY_NOW);
        assert.equal(result.liveOverlay.observedAt, bankTime || check.checkedAt);
        assert.equal(result.liveOverlay.fetchedAt, bankTime || check.checkedAt);
      }
      output('  ok', label);
      return { result, from };
    }

    try {
      const first = await refresh('cold page', { page: true });
      assert.equal(first.from, undefined);
      const expected = structuredClone(first.result);
      first.result.plan.startingCash.breakdown[0].value = -999;
      const next = await refresh('same input, later clock', { hit: true, page: true });
      assert.equal(next.from, CLOCK);
      assert.deepEqual(next.result.plan.startingCash.breakdown.map(a => a.value), [1215, 160, 0]);
      assert.equal(offers.at(-1).evidence.payload.accounts[0].balance_last_update, '2026-08-20T17:55:00.000Z');
      // Independent reference: a full job at the exact same time with its own empty comparison slot.
      await Refresh.withProviderWrite(async () => {});
      const fresh = await refresh('write invalidation', { at: next.result.liveOverlay.fetchedAt, page: true });
      assert.deepEqual(next.result, fresh.result, 'the whole publication matches a forced recomputation');

      await checkPage(expected, next.result);
      await refresh('still unchanged after browser install', { hit: true });
      const tx = payload.transactions[2], account = payload.accounts[0];
      for (const [label, change] of [
        ['transaction amount', () => { tx.amount = 212.41; }],
        ['category selection', () => { tx.category_id = 12; }],
        ['category definition', () => { payload.categories[1].name = 'Synthetic gas'; }],
        ['note alone', () => { tx.notes = 'invented note'; }],
        ['tag list', () => { payload.tags = [{ id: 99, name: 'invented' }]; }],
        ['tag on row', () => { tx.tags = [{ id: 99, name: 'invented' }]; }],
        ['balance only', () => { account.balance = 1215.01; }],
        ['balance date only', () => { account.balance_last_update = '2026-08-20T17:56:00.000Z'; }],
        ['unprojected field', () => { tx.invented = 'new'; }],
        ['plan', () => { data.plan.defaults.targetBuffer++; }],
        ['version', () => { env.RENDER_GIT_COMMIT = 'b'.repeat(40); }],
        ['household', () => { server.account(502); }],
      ]) {
        change();
        const changed = await refresh(label);
        if (label === 'balance only') assert.equal(changed.result.plan.startingCash.breakdown[0].value, 1215.01);
        await refresh(label + ' settled', { hit: true });
      }
      payload.transactions.push({ ...tx, id: 99999, is_pending: true, amount: 1.23 });
      await refresh('new pending charge');
      await refresh('pending unchanged', { hit: true });
      payload.transactions.at(-1).is_pending = false;
      const posted = await refresh('same charge posts');
      assert.ok(posted.result.liveOverlay.currentPeriodActuals.transactions.some(t => t.amount === 1.23 && !t.pending));
      await refresh('posted unchanged', { hit: true });
      account.status = 'failed'; // Can still earn complete transaction coverage.
      await refresh('failed account');
      await refresh('identical failed account still computes');
      delete account.status;
      await refresh('healthy again');
      await refresh('healthy unchanged', { hit: true });
      delete payload.recurringItems;
      await refresh('recurring read missing');
      await refresh('repeated incomplete reading');
      payload.recurringItems = [];
      await refresh('all reads restored');
      for (const mode of ['incomplete', 'postedIncomplete', 'laterFailure']) {
        server.mode(mode);
        await refresh(mode, { failed: true });
        server.mode('ok');
        await refresh('recovery after ' + mode);
        await refresh('recovered', { hit: true });
      }
      await refresh('UTC changed, Vancouver still Aug 20', { hit: true, at: '2026-08-21T06:59:59Z' });
      const bankTime = '2026-08-20T17:56:00.000Z';
      await refresh('midnight in Vancouver', { at: '2026-08-21T07:00:00Z', bankTime });
      // An identical previous-day reading is taken over (#2282); it keeps the bank's own time and day.
      const kept = await refresh('previous-day balances never relabelled', { hit: true, bankTime });
      assert.equal(kept.result.meta.asOf, '2026-08-20');
    } finally { await server.close(); }
  }

  async function checkPage(first, next) {
    let calls = 0;
    const page = await loadStackPage({ data: first, globals: { structuredClone },
      Forecast: { ...Forecast, recommend(...args) { calls++; return Forecast.recommend(...args); } } });
    assert.equal(page.status(), 'rendered');
    const before = calls;
    assert.ok(before > 0);
    const install = async (d, stamp) => {
      assert.ok(await page.refreshInPlace(d, { unchangedFrom: stamp }));
      assert.equal(page.status(), 'rendered');
    };
    await install(next, first.liveOverlay.fetchedAt);
    assert.equal(calls, before, 'an attested identical reading skips the browser calculation');
    const full = await loadStackPage({ data: next, Forecast });
    assert.deepEqual(page.context().recommendation, full.context().recommendation);
    for (const block of ['waterfall', 'cards', 'credit']) assert.equal(page.blockHtml(block), full.blockHtml(block));
    await install(next);
    assert.ok(calls > before, 'no server match means a new Forecast');
    for (const change of [d => { d.plan.defaults.targetBuffer++; }, d => { d.periodHistory = []; },
      d => { d.settlementEvidenceStatus = { status: 'unconfigured' }; }]) {
      await install(next);
      const changed = structuredClone(next), n = calls;
      change(changed);
      await install(changed, next.liveOverlay.fetchedAt);
      assert.ok(calls > n, 'check all browser inputs even with a server match');
    }
    const history = [{ capturedAt: '2026-08-20T17:00:00Z', content: { kind: 'closing',
      period: { start: '2026-07-31', end: '2026-08-13' }, publication: { paydayTransferReadAt: CLOCK } } }];
    await install({ ...first, periodHistory: history });
    const tied = calls;
    await install({ ...next, periodHistory: history }, CLOCK);
    assert.ok(calls > tied, 'moving past a saved transfer tie must compute');
  }

  run().then(() => output('Unchanged live refresh checks passed.')).catch(e => { console.error(e); process.exitCode = 1; })
    .finally(() => { console.log = output; Date.now = clock; threads.Worker = Worker; fs.readFileSync = read; });
}
