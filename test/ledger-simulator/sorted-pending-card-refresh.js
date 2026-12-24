'use strict';

// OD-076 / #2005: through an invented provider and the refresh worker, not a
// hand-built publication. The two active card feeds are independent.
// By hand, pay 1,000 and Groceries planned at 150; the other card has a pending purchase of 32 in every reading:
//   60 pending, unsorted: counted at once, 60 to repay, and it holds no card. Groceries 32.
//   60 pending, sorted:   60 to repay. Groceries 60 + 32 = 92, inside the plan. Surplus 1,000 - 150 = 850.
//   the same beside a posted 60 with no link: two purchases (amendment 3.3, effects). 120 to repay, Groceries 152, 2 over the plan,
//   Surplus 850 - 2 = 848.
//   then the posted 60 is gone from the list with nothing to explain it: that reading is not taken, the earlier picture stays.
const assert = require('node:assert/strict');
const { loadWithInventedIdentity } = require('../lib/invented-identity');
const fs = require('node:fs');
const path = require('node:path');
const { isMainThread } = require('node:worker_threads');
const identity = { schema: 'atlas-provider-transaction-identity/v1', rules: [], billPaymentPayees: [] };

function inventedReads() {
  const repo = path.resolve(__dirname, '../..');
  const original = fs.readFileSync;
  fs.readFileSync = function (file, ...args) {
    const resolved = typeof file === 'string' ? path.resolve(file) : file;
    if (resolved === path.join(repo, 'data.json')) throw Error('This test needs injected invented data');
    if (resolved === path.join(repo, 'docs/connectivity/transaction-identity.json')) return JSON.stringify(identity);
    if (resolved === path.join(repo, 'public/periods.json')) return '{"monthly":[]}';
    return original.call(this, file, ...args);
  };
  return () => { fs.readFileSync = original; };
}
if (!isMainThread) inventedReads();

async function proveSortedPendingCardRefresh() {
  const { world } = loadWithInventedIdentity('card-coverage-aggregate-world');
  const Helpers = require('../test-server-observation-memory');
  const Forecast = require('../../public/forecast');
  const { loadStackPage } = require('../lib/budget-page-harness');
  const { buildPacket } = require('../../scripts/assistant-packet');
  const modulePath = require.resolve('../../scripts/server-live-refresh');
  const previousRefresh = require.cache[modulePath];
  delete require.cache[modulePath];
  const restoreReads = inventedReads();
  const Refresh = require(modulePath);
  const oldNow = Date.now;
  let time;
  Date.now = () => Date.parse(time);
  let provider;
  const times = ['18:20', '18:21', '18:22', '18:23', '18:24'];
  const category = { category_id: 54321 };
  // Every row keeps its number from one reading to the next, as the bank's rows do.
  const pending = { ...category, id: 71001, is_pending: true, status: 'pending', original_name: 'Invented card purchase' };
  const position = x => x === 'card' ? 3 : 4;
  const rows = (twin, unsorted) => [
    ['card', 60, null, 'purchase', unsorted ? { ...pending, category_id: null, category_name: null } : pending],
    ...(twin ? [['card', 60, null, 'purchase', { ...category, id: 71002, original_name: pending.original_name }]] : []),
    ['card2', 32, null, 'purchase', { ...pending, id: 71003 }],
  ];
  function fixture(twin, unsorted) {
    const transactions = rows(twin, unsorted);
    return world(transactions, { twoCards: true, identity, edit(input) {
      input.payload.tags = [];
      input.payload.categories = [{ id: 54321, name: 'Groceries', is_income: false }];
      input.payload.pendingCoverage.truncated = false;
      input.payload.accounts.forEach(account => { account.last_fetch = input.asOf + 'T17:00:00Z'; });
      for (const key of ['card', 'card2']) {
        const i = position(key);
        const opening = key === 'card' ? 400 : 160;
        input.payload.accounts[i].balance = opening + transactions.filter(row => row[0] === key && !row[4]?.is_pending)
          .reduce((sum, row) => sum + row[1], 0);
      }
    } });
  }
  try {
    provider = await Helpers.provider({ accountId: 424242 });
    let accepted;
    for (const [twin, unsorted, lost] of [[false, true], [false, false], [false, true], [true, false], [false, true, true]]) {
      const input = fixture(twin, unsorted);
      time = input.asOf + 'T' + times.shift() + ':00Z';
      provider.payload(input.payload);
      const env = { ...Helpers.environment(provider.base), ATLAS_LIVE_OVERLAY_NOW: time,
        ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...input.accountMap, scope: 'live' }),
        NODE_OPTIONS: '--require "' + __filename.replace(/\\/g, '/') + '"' };
      const data = await Refresh.serve(input.data, env, { forceRefresh: true });
      if (lost) {
        assert.equal(data.liveOverlay.fetchedAt, accepted, 'a reading that lost a posted purchase is not taken');
        assert.equal(data.liveOverlay.retainedRefresh?.attempt?.reason, 'conflicting-live-cash-evidence');
        continue;
      }
      accepted = time;
      assert.equal(data.liveOverlay.fetchedAt, time, 'fresh provider picture is admitted');
      assert.equal(data.liveOverlay.retainedRefresh, undefined, 'no whole-page retention');
      const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data),
        Forecast.budgetRecommendInputs(data, { periods: { monthly: [] } }));
      const current = advice.payPeriodViews.find(view => view.role === 'active');
      assert.equal(advice.cardPurchaseCoverage.status, 'ready');
      const credit = current.stackSummary.credit;
      const affected = credit.lines.find(line => line.id === 'travelvisa');
      const independent = credit.lines.find(line => line.id === 'mbna');
      const page = await loadStackPage({ data, periods: { monthly: [] } });
      assert.equal(page.status(), 'rendered');
      const rendered = page.blockHtml('waterfall');
      assert.match(rendered, /data-row="surplus"[\s\S]*?data-source="stackSummary\.surplus\.amount"[^>]*>[+−$]/u);
      assert.match(page.blockHtml('credit'), /data-stack-sheet="card:mbna"/u);
      const packet = buildPacket({ data, periods: { monthly: [] }, questionsMarkdown: '' });
      const packetLine = packet.current.creditRepayments.lines.find(line => line.id === 'travelvisa');
      assert.equal(packet.current.creditRepayments.lines.find(line => line.id === 'mbna').target, 32);
      assert.ok(Number.isFinite(current.stackSummary.surplus.amount), 'the independently backed Surplus prints');
      assert.equal(independent.cardActivityHold, undefined, 'no hold leaks onto the other card');
      assert.equal(independent.spent.amount, 32);
      const groceries = current.householdBudget.find(row => row.id === 'groceries').spent;
      if (unsorted) {
        assert.equal(affected.cardActivityHold, undefined, 'an unsorted charge holds no card');
        assert.equal(affected.cardActivityAsOf, undefined, 'and the line is of this reading, not of an earlier one');
        assert.deepEqual([affected.spent.amount, affected.target.amount], [60, 60], 'it counts at once');
        assert.equal(affected.target.trust, 'estimated', 'a pending purchase is not an exact amount');
        assert.equal(packetLine.target, 60, 'the assistant reads the same');
        assert.equal(groceries, 32, 'an unsorted purchase is not in Groceries');
      } else {
        assert.equal(affected.cardActivityHold, undefined, 'a sorted charge does not hold its Credit line');
        assert.equal(affected.spent.amount, twin ? 120 : 60, 'a posted look-alike with no link is a second purchase');
        assert.equal(packetLine.target, twin ? 120 : 60);
        assert.equal(current.stackSummary.surplus.amount, twin ? 848 : 850, 'Surplus gives up only what goes over the plan');
        assert.equal(groceries, twin ? 152 : 92, 'Budget counts the same purchases as the card');
      }
    }
  } finally {
    Date.now = oldNow;
    restoreReads();
    if (previousRefresh) require.cache[modulePath] = previousRefresh;
    else delete require.cache[modulePath];
    if (provider) await provider.close();
  }
}

module.exports = { proveSortedPendingCardRefresh };
