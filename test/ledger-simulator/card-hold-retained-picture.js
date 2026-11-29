'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isMainThread } = require('node:worker_threads');

const identity = { schema: 'atlas-provider-transaction-identity/v1', rules: [], billPaymentPayees: [] };

// The localhost refresh worker and the simulator use the same invented inputs.
function useInventedFiles() {
  const root = path.join(__dirname, '..', '..');
  const identityFile = path.join(root, 'docs', 'connectivity', 'transaction-identity.json');
  const read = fs.readFileSync;
  fs.readFileSync = (file, ...args) => {
    const absolute = typeof file === 'string' ? path.resolve(file) : file;
    if (absolute === path.join(root, 'data.json')) throw new Error('Use the invented card world');
    if (absolute === path.join(root, 'public', 'periods.json')) return '{"monthly":[]}';
    if (absolute === identityFile) return JSON.stringify(identity);
    return read.call(fs, file, ...args);
  };
  return () => { fs.readFileSync = read; };
}

if (!isMainThread) useInventedFiles();

async function checkRefreshAndReplay() {
  const { world } = require('../fixtures/card-coverage-aggregate-world');
  const Helpers = require('../test-server-observation-memory');
  const Memory = require('../../scripts/server-observation-memory');
  const Live = require('../../scripts/live-plan');
  const Forecast = require('../../public/forecast');
  const { loadStackPage } = require('../lib/budget-page-harness');

  const purchase = (amount, extra) => ['card', amount, null, 'purchase', extra];
  const pending = { is_pending: true, status: 'pending' };
  const clearRows = [purchase(60)];
  const twin = [...clearRows, purchase(60, pending)];
  const ambiguous = [...twin, purchase(25), purchase(25, pending)];
  const reports = data => Forecast.recommend(data.plan, Forecast.budgetAsOf(data),
    Forecast.budgetRecommendInputs(data, { periods: { monthly: [] } }));
  const billsRow = data => data.plan.startingCash.breakdown.find(row => row.id === 'chequing-a');
  const available = advice => advice.payPeriodViews.find(row => row.role === 'active').fromTodayFunding.availableNow;
  const fixture = (rows, balance, edit) => world(rows, { edit(input) {
    input.identity = identity;
    input.payload.tags = [];
    input.payload.categories = [];
    input.payload.pendingCoverage.truncated = false;
    input.payload.accounts[0].balance = balance;
    input.payload.accounts[3].balance = 400 + rows
      .filter(row => row[0] === 'card' && !row[4]?.is_pending).reduce((sum, row) => sum + row[1], 0);
    input.payload.accounts.forEach(account => { account.last_fetch = input.asOf + 'T17:00:00Z'; });
    edit?.(input);
  } });
  const baseline = fixture(clearRows, 500);
  // The retained-picture decision also sees #1770's later-day overlay. Start
  // with a dated opening row whose value the current reading will replace.
  Object.assign(billsRow(baseline.data), { value: 480, evidenceDate: baseline.data.plan.opening.asOf });
  const mock = await Helpers.provider({ accountId: 424242 });
  const modulePath = require.resolve('../../scripts/server-live-refresh');
  const previousRefresh = require.cache[modulePath];
  delete require.cache[modulePath];
  const Refresh = require(modulePath);
  const originalNow = Date.now;
  let minute = 20, now, env;
  Date.now = () => Date.parse(now);
  const fetch = input => {
    now = `2026-09-20T18:${minute++}:00Z`;
    mock.payload(input.payload);
    env = { ...Helpers.environment(mock.base), ATLAS_LIVE_OVERLAY_NOW: now,
      ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...baseline.accountMap, scope: 'live' }),
      NODE_OPTIONS: '--require "' + __filename.replace(/\\/g, '/') + '"' };
    return Refresh.serve(baseline.data, env, { forceRefresh: true });
  };

  try {
    const cold = await fetch(fixture(ambiguous, 590));
    assert.equal(cold.liveOverlay.retainedRefresh, undefined, 'a cold card hold has no full picture');
    const coldAdvice = reports(cold);
    assert.equal(coldAdvice.cardPurchaseCoverage.status, 'unavailable');
    assert.equal(available(coldAdvice), null, 'unproven available cash stays unknown');

    const clear = await fetch(baseline), clearAt = now;
    assert.equal(clear.liveOverlay.retainedRefresh, undefined);
    assert.equal(billsRow(clear).evidenceDate, baseline.asOf, 'the bank reading supplies the overlaid row date');
    assert.equal(available(reports(clear)), 500 - 25 - 150, 'cash less the minimum and the grocery reserve');

    for (const [name, input, issue] of [
      ['ambiguous copies', fixture(ambiguous, 590), 'coverage-replacement-ambiguous'],
      ['stale card stock', fixture(twin, 596, x => { x.payload.accounts[3].balance_last_update = '2026-09-17T17:00:00Z'; }), 'coverage-replacement-ambiguous'],
      ['unreadable units', fixture([purchase(60, { currency: 'usd' })], 591), 'coverage-currency-or-amount-unconfirmed'],
      ['unpaired payment', fixture([...clearRows, ['weekly', -20, null, 'cash']], 592), 'coverage-payment-destination-unconfirmed'],
    ]) {
      const current = reports(Live.fromObservation(input).data);
      assert.equal(current.cardPurchaseCoverage.status, 'unavailable', name);
      assert.ok(current.cardPurchaseCoverage.issues.some(row => row.code === issue), name);
      assert.equal(available(current), null, name);
      const held = await fetch(input);
      assert.equal(held.liveOverlay.retainedRefresh?.observedAt, clearAt, name);
      assert.equal(held.liveOverlay.retainedRefresh.attempt.qualified, false, name);
      assert.equal(held.refreshTrust.displayState, 'attention-needed', name);
      assert.deepEqual(held.plan, clear.plan, name + ' leaves the earlier financial picture whole');
    }

    const calls = mock.calls.length;
    const replay = await Refresh.serve(baseline.data, env, { preferObservation: true });
    assert.equal(mock.calls.length, calls, 'ordinary load replays the held source');
    assert.equal(replay.liveOverlay.retainedRefresh.observedAt, clearAt);
    assert.equal(replay.liveOverlay.retainedRefresh.attempt.source, null);
    const page = await loadStackPage({ data: replay, periods: { monthly: [] } });
    assert.equal(page.status(), 'rendered');
    const billsCard = page.blockHtml('cards').split('data-stack-card="billsacct"')[1]?.split('</summary>')[0];
    assert.match(billsCard, /\$500\b/);
    assert.doesNotMatch(billsCard, /\bnow\b/);

    // Explicit declared history bounds reach the observer directly. The
    // localhost transport above supplies the requested window instead.
    const memory = Memory.create(), context = 'invented-card-history';
    const publish = (input, data) => memory.publish(context, { schema: Memory.SCHEMA, payload: input.payload }, {
      context, checkedAt: input.payload.fetchedAt, data,
    });
    publish(baseline, Live.fromObservation(baseline).data);
    for (const [startDate, endDate] of [['2026-09-19', '2026-09-20'], ['2026-09-18', '2026-09-19']]) {
      const input = fixture(clearRows, 599, x => Object.assign(x.payload.transactionWindow, { startDate, endDate }));
      const data = Live.fromObservation(input).data;
      assert.ok(Memory.completeTransactionCohort(data), 'a complete response can miss the card history interval');
      assert.ok(reports(data).cardPurchaseCoverage.issues.some(row => row.code === 'coverage-history-incomplete'));
      publish(input, data);
      assert.equal(billsRow(memory.readDisplay(context).data).value, 599, 'the incomplete card history belongs to the new source');
      assert.equal(billsRow(memory.readClearDisplay(context).data).value, 500, 'thin or stale card history keeps the earlier picture');
    }

    for (const [rows, cash, basis, shouldBeExact] of [
      [[...clearRows, ['bills', 20, null, 'cash']], 440, 'card-payment-destination-unconfirmed', true],
      [twin, 430, 'card-purchase-replacement-unresolved', false],
      [clearRows, 5, 'card-bills-backing-shortfall', false],
    ]) {
      const current = await fetch(fixture(rows, cash));
      assert.equal(current.liveOverlay.retainedRefresh, undefined, basis);
      assert.equal(billsRow(current).value, cash, basis);
      assert.equal(billsRow(current).evidenceDate, baseline.asOf, basis + ' uses the current bank reading date');
      const advice = reports(current);
      assert.equal(advice.cardPurchaseCoverage.estimateBasis, basis);
      assert.equal(current.refreshTrust.exactFiguresAvailable, shouldBeExact);
      if (cash === 5) assert.equal(available(advice), 0, 'verified shortage preserves the actual Bills balance and the zero spending room');
    }
  } finally {
    Date.now = originalNow;
    if (previousRefresh) require.cache[modulePath] = previousRefresh;
    else delete require.cache[modulePath];
    await mock.close();
  }
}

async function proveCardHoldRetainedPicture() {
  const restoreFiles = useInventedFiles();
  try { await checkRefreshAndReplay(); }
  finally { restoreFiles(); }
}

module.exports = { proveCardHoldRetainedPicture };
