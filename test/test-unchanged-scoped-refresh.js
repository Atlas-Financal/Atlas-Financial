'use strict';
const workerFree = require('./lib/worker-free');
// A pending card charge exceeds the cash backing it. The last complete
// reading is scoped, with cash permissions withheld on every repeat.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const threads = require('node:worker_threads');
const fixture = require('./fixtures/budget-surface-data');
const read = fs.readFileSync;
fs.readFileSync = function (file, ...args) {
  if (typeof file === 'string' && path.basename(file) === 'transaction-identity.json') return JSON.stringify(fixture.identity);
  if (typeof file === 'string' && path.basename(file) === 'periods.json') return 'null';
  return read.call(this, file, ...args);
};

if (threads.isMainThread) {
  const { provider, environment, CLOCK, pause } = require('./test-server-observation-memory');
  const { loadStackPage } = require('./lib/budget-page-harness');
  const Forecast = require('../public/forecast');
  const Worker = threads.Worker, log = console.log, clock = Date.now;
  const logs = [], exits = [];
  threads.Worker = class extends Worker {
    constructor(file, options) {
      super(file, { ...options, execArgv: ['--require', __filename] });
      exits.push(workerFree(this));
    }
  };
  const Refresh = require('../scripts/server-live-refresh');
  console.log = line => { if (String(line).startsWith('{"type":"live-refresh-')) logs.push(JSON.parse(line)); };

  async function run() {
    const server = await provider({ accountId: 501 });
    const env = environment(server.base), plan = fixture.canonical();
    const bank = { ...fixture.payload(), tags: [], recurringItems: [] };
    const charge = { ...bank.transactions[2], id: 92010, account_id: 2001, amount: 1400,
      payee: 'Invented Grocer', is_pending: true, status: 'pending' };
    bank.transactions.push(charge);
    const actor = { browserActor: 'one' };
    async function refresh(minute, { hit = false, held = true, extra = false } = {}) {
      const now = Date.parse(CLOCK) + minute * 60000;
      Date.now = () => now;
      env.ATLAS_LIVE_OVERLAY_NOW = new Date(now).toISOString();
      server.payload(bank);
      const calls = server.calls.length;
      logs.length = 0;
      let from, data, check, running = true;
      await Refresh.servePage(plan, env, { ...actor, forceRefresh: true });
      for (let i = 0; running && i < 2000; i++) {
        await pause(10);
        running = false;
        data = await Refresh.servePage(plan, env, { ...actor, refreshStatusOnly: true,
          onBackgroundRefresh() { running = true; }, onCheck(c) { check = c; },
          onPageAdmission(admission, current, previous) {
            assert.equal(admission, 'eligible-for-display');
            assert.ok(current());
            from = previous;
          } });
      }
      await Promise.all(exits);
      assert.equal(running, false);
      assert.equal(server.calls.length - calls, 11);
      assert.equal(check.qualified, true);
      assert.equal(check.checkedAt, env.ATLAS_LIVE_OVERLAY_NOW);
      assert.equal(data.liveOverlay.fetchedAt, check.checkedAt);
      assert.equal(data.liveOverlay.retainedRefresh, undefined);
      assert.equal(data.liveOverlay.scopedCardRefresh === true, held);
      const holds = logs.filter(row => row.type === 'live-refresh-display-hold');
      const kinds = ['coverage-bills-backing-unconfirmed'];
      if (extra) kinds.push('coverage-payment-or-credit-purpose-unconfirmed');
      assert.deepEqual(holds.map(row => [row.kind, row.holds, row.cardKinds]), held
        ? [['scoped-card', ['card-purchase-coverage-unconfirmed'], kinds]] : []);
      const stage = logs.find(row => row.type === 'live-refresh-stages');
      assert.ok(stage.workerComplete && stage.providerAcquireMs > 0);
      if (hit) assert.deepEqual([stage.normalizeMs, stage.overlayMs, stage.forecastMs], [null, null, null]);
      else assert.ok(stage.normalizeMs > 0 && stage.overlayMs > 0 && stage.forecastMs > 0 && !from);
      return { data, from };
    }

    try {
      const first = await refresh(0);
      const repeat = await refresh(1, { hit: true });
      assert.equal(repeat.from, CLOCK);
      await Refresh.withProviderWrite(async () => {}); // invalidate the comparison without changing the input
      const fresh = await refresh(1);
      assert.deepEqual(repeat.data, fresh.data);

      let calls = 0;
      const globals = { structuredClone, innerWidth: 390 };
      const page = await loadStackPage({ data: first.data, globals,
        Forecast: { ...Forecast, recommend(...args) { calls++; return Forecast.recommend(...args); } } });
      const updated = view => view.document.__root.querySelector('[data-stack-updated]').textContent;
      const originalTime = updated(page);
      const initial = calls;
      assert.ok(initial > 0 && await page.refreshInPlace(repeat.data, { unchangedFrom: repeat.from }));
      assert.equal(calls, initial, 'the phone skips Forecast for the same admitted hold');
      const full = await loadStackPage({ data: fresh.data, globals, Forecast });
      assert.notEqual(updated(page), originalTime);
      assert.equal(updated(page), updated(full));
      assert.deepEqual(page.context().recommendation, full.context().recommendation);
      for (const name of ['waterfall', 'cards', 'credit']) assert.equal(page.blockHtml(name), full.blockHtml(name));
      const active = () => page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
      assert.equal(active().fromTodayFunding.availableNow, null);
      // Income 4050 less 1605 in bills and 444.49 + 1400 spent.
      assert.equal(active().stackSummary.surplus.amount, 600.51);
      assert.equal(active().stackSummary.surplus.trust, 'estimated');

      // Confirm just the card charge. The shortfall still exists.
      charge.is_pending = false;
      charge.status = 'reviewed';
      const posted = await refresh(2);
      assert.ok(posted.data.liveOverlay.currentPeriodActuals.transactions.some(t => t.amount === 1400 && !t.pending));
      assert.ok(await page.refreshInPlace(posted.data, { unchangedFrom: posted.from }));
      assert.ok(calls > initial);
      assert.equal(active().fromTodayFunding.availableNow, null);
      // When the Bills balance can back the purchase, the old hold must disappear.
      bank.accounts[0].balance = 1600;
      const covered = await refresh(3, { held: false });
      assert.ok(await page.refreshInPlace(covered.data));
      assert.equal(page.context().recommendation.cardPurchaseCoverage.status, 'ready');

      // Another reason alongside the backing issue must never inherit this exception.
      bank.accounts[0].balance = 1215;
      bank.categories.push({ id: 17, name: 'Transfer', is_income: false, exclude_from_totals: true });
      bank.transactions.push({ ...charge, id: 92011, amount: -25, date: '2026-08-19',
        category_id: 17, payee: 'Invented credit' });
      const other = await refresh(4, { extra: true });
      const again = await refresh(5, { extra: true });
      assert.ok(await page.refreshInPlace(other.data));
      const before = calls;
      assert.ok(await page.refreshInPlace(again.data, { unchangedFrom: other.data.liveOverlay.fetchedAt }));
      assert.ok(calls > before, 'the phone refuses a matching timestamp for the wrong hold');
      log('  PASS  An unchanged scoped Bills hold skips both calculations and a confirmed card purchase recalculates');
    } finally { await server.close(); }
  }
  run().catch(e => { console.error(e); process.exitCode = 1; })
    .finally(() => { console.log = log; Date.now = clock; threads.Worker = Worker; fs.readFileSync = read; });
}
