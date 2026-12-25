'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const H = require('../acceptance/harness');
const { withInventedCards } = require('../lib/invented-card-evidence');
const F = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const Observer = require('../../scripts/provider-observe');
const ObservationMemory = require('../../scripts/server-observation-memory');

const pendingDate = '2026-10-10';
const postedDate = '2026-10-12';
const occurrenceDate = '2026-11-20';
const goalId = 'trip';
const tagId = 201;

function purchase(date, fields = {}) {
  return H.lm({ date, amount: 100, category: 'Trip', payee: 'Invented store',
    originalName: 'INVENTED STORE ORDER', tagIds: [tagId], ...fields });
}

const pending = purchase(pendingDate, { pending: true });
const posted = purchase(postedDate);
const sameDayPending = purchase(postedDate, { pending: true });
const postedRefund = purchase('2026-10-14', { amount: -30 });
const pendingRefund = purchase('2026-10-13', { amount: -30, pending: true });
const activeAuthorization = { plaid_metadata: { transaction_id: 'invented-active-authorization' } };

const scenarios = [
  { name: 'stale pending copy', dated: [pending, posted], open: [], spent: 100, entries: [[100, false]],
    replay: true, served: true, stack: true, previousDay: true },
  { name: 'pending still present', dated: [pending, posted], open: [pending], spent: 200, entries: [[100, true], [100, false]],
    served: true, previousDay: true },
  { name: 'provider row cannot assert absence', dated: [{ ...pending, atlasPendingAbsentAt: '2026-10-14T18:00:00.000Z' }, posted],
    open: [pending], spent: 200, entries: [[100, true], [100, false]] },
  { name: 'native authorization still present under another row id',
    dated: [purchase(pendingDate, { pending: true, raw: activeAuthorization }), posted],
    open: [purchase(pendingDate, { pending: true, amount: 65, raw: activeAuthorization })],
    spent: 265, entries: [[100, true], [100, false], [65, true]] },
  // 2026-12-25 (#2570). Two unlinked $100 rows stay in evidence. Savings withholds the total
  // until the pending row goes or a link proves replacement. $100 posted + $0 still pending = $100 spent.
  { name: 'same day', dated: [sameDayPending, posted], withheld: true, served: true },
  { name: 'same day linked', dated: [sameDayPending, { ...posted, pending_transaction_id: String(sameDayPending.id) }],
    spent: 100, entries: [[100, false]], served: true },
  { name: 'native replacement', dated: [
    purchase(pendingDate, { pending: true, amount: 95, raw: { plaid_metadata: { transaction_id: 'invented-auth' } } }),
    purchase(postedDate, { raw: { plaid_metadata: { transaction_id: 'invented-post', pending_transaction_id: 'invented-auth' } } }),
  ], spent: 100, entries: [[100, false]], served: true },
  { name: 'two equal postings', dated: [purchase(pendingDate), posted], spent: 200, entries: [[100, false], [100, false]], served: true },
  { name: 'different original description', dated: [purchase(pendingDate, { pending: true,
    originalName: 'INVENTED STORE OTHER ORDER' }), posted], open: [], spent: 200, entries: [[100, true], [100, false]], served: true },
  { name: 'different account', dated: [purchase(pendingDate, { pending: true, account: 'chequing-a' }), posted],
    open: [], spent: 200, entries: [[100, true], [100, false]] },
  { name: 'outside the cash window', dated: [purchase('2026-10-09', { pending: true }), purchase('2026-10-13')],
    open: [], spent: 200, entries: [[100, true], [100, false]] },
  { name: 'three-day boundary', dated: [pending, purchase('2026-10-13')], open: [], spent: 100, entries: [[100, false]] },
  { name: 'posted before pending', dated: [purchase('2026-10-11'), purchase(postedDate, { pending: true })],
    open: [], spent: 200, entries: [[100, false], [100, true]] },
  { name: 'named predecessor differs', dated: [
    purchase(pendingDate, { pending: true, raw: { plaid_metadata: { transaction_id: 'invented-auth-a' } } }),
    purchase(postedDate, { raw: { plaid_metadata: { transaction_id: 'invented-post-b', pending_transaction_id: 'invented-auth-b' } } }),
  ], open: [], spent: 200, entries: [[100, true], [100, false]] },
  { name: 'competing purchase', dated: [pending, purchase('2026-10-11'), posted], open: [],
    spent: 300, entries: [[100, true], [100, false], [100, false]] },
  { name: 'fuel', dated: [purchase(pendingDate, { pending: true, category: 'Fuel' }), purchase(postedDate, { category: 'Fuel' })],
    open: [], spent: 200, entries: [[100, true], [100, false]] },
  { name: 'refunds', dated: [pending, posted, pendingRefund, postedRefund], open: [pendingRefund], spent: 70,
    entries: [[100, false], [-30, true], [-30, false]], pendingRefund: 30, served: true },
  { name: 'advisory cash reconciliation', dated: [pending, posted,
    purchase('2026-10-13', { amount: 55, category: 'Groceries', payee: 'Invented market' }),
    postedRefund,
    purchase('2026-10-13', { amount: 15, category: 'Groceries', payee: 'Invented market', tagIds: [] }),
    purchase('2026-10-13', { amount: 20, tagIds: [] }),
  ], open: [], spent: 125, entries: [[100, false], [55, false], [-30, false]], other: 20, served: true, stack: true },
];

function world(dated) {
  const w = H.baseWorld();
  // RP-SAVINGS: card-evidence setup (owner ruling 2026-12-18, test/lib/invented-card-evidence.js): the Credit deduction is exact-or-dash, so a
  // world with no roster cards publishes no close; invented zero-balance roster cards make it a known 0 and every figure below keeps its hand value.
  w.debts = withInventedCards(w.asOf, w.debts || []);
  w.savingsPool = {};
  w.commitments = [{ id: goalId, label: 'Invented trip', date: occurrenceDate, amount: 500, confidence: 'confirmed', sinkingFund: true }];
  w.bills = [{ id: 'invented-bill', label: 'Invented bill', payee: 'Invented utility', amount: 40,
    frequency: 'biweekly', anchor: postedDate, confidence: 'confirmed' }];
  w.links = [{ tagId, goalRef: { kind: 'commitment', id: goalId }, occurrenceDate,
    effectiveFrom: '2026-09-18', effectiveThrough: '2026-12-04' }];
  w.tags = [{ id: tagId, name: 'Invented trip' }];
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a',
    payee: 'Invented employer' }), ...dated];
  w.planPatch = plan => {
    plan.savingsEarmarks.history = [];
    plan.opening.paydaySnapshot = { periodStart: '2026-10-09', asOf: '2026-10-09', opening: 2000 };
    plan.opening.representedEvents = [{ id: 'payroll', date: '2026-10-09' }];
  };
  return H.productionOpening(w);
}

// Keep the two source query responses independent. The dated response may
// still carry a superseded copy, while the unbounded response lists only live
// pending rows. All HTTP requests stay on this invented loopback fixture.
async function acquire(w, livePending, pendingHasMore = false, acquiredAt) {
  const input = H.rawPayload(w);
  const endpoints = {
    '/v2/me': { account_id: 700001 },
    '/v2/plaid_accounts': { plaid_accounts: input.plaid_accounts },
    '/v2/manual_accounts': { manual_accounts: [] },
    '/v2/categories': { categories: input.categories },
    '/v2/tags': { tags: input.tags },
    '/v2/recurring_items': { recurring_items: [], has_more: false },
    '/v2/budgets/settings': {},
    '/v2/summary': {},
  };
  let datedResponseSent = false;
  let ordered = false;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let body = endpoints[url.pathname];
    if (url.pathname === '/v2/transactions') {
      const open = url.searchParams.get('is_pending') === 'true';
      if (open) {
        ordered = datedResponseSent;
        body = { transactions: livePending, has_more: pendingHasMore };
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        // Keep the dated response in flight long enough to expose a parallel
        // pending request, then record it before replying.
        setTimeout(() => {
          datedResponseSent = true;
          res.end(JSON.stringify({ transactions: input.transactions, has_more: false }));
        }, 15);
        return;
      }
    }
    res.writeHead(req.method === 'GET' && body ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body || {}));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const payload = await Observer.fetchLunchMoneyLive('invented-fixture', acquiredAt ?? input.fetchedAt, 45, {
      env: { [Observer.API_BASE_ENV]: 'http://127.0.0.1:' + server.address().port + '/v2' },
      maxPages: 1,
    });
    return { payload, ordered };
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

function observe(w, payload) {
  const { data } = Live.fromObservation({ data: H.canonicalOf(w, H.planOf(w)), payload,
    accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  assert.equal(data.liveOverlay.applied, true);
  return publishedFigures(data);
}

function publishedFigures(data) {
  const asOf = F.budgetAsOf(data);
  const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
  const period = advice.payPeriodViews.find(row => row.role === 'active');
  const goal = F.savingsFundingPublication(advice.savingsFunding, { asOf, advice }).rows.find(row => row.key === 'commitment:' + goalId);
  return { data, period, cost: goal.commitmentCost };
}

async function proveOlderDatedView(w) {
  const { payload } = await acquire(w, [], false, '2026-10-16T18:00:00.000Z');
  const identity = path.join(H.ROOT, 'docs', 'connectivity', 'transaction-identity.json');
  const read = fs.readFileSync;
  fs.readFileSync = (file, ...args) => typeof file === 'string' && path.resolve(file) === identity
    ? JSON.stringify(H.identityOf(w)) : read.call(fs, file, ...args);
  try {
    let observation;
    const data = await Live.applyForServer(H.canonicalOf(w, H.planOf(w)), {
      ATLAS_LIVE_OVERLAY: 'live',
      ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...H.accountMapOf(w), scope: 'live' }),
    }, { evidence: { schema: ObservationMemory.SCHEMA, payload: ObservationMemory.sourceInputs(payload) },
      onObservation: row => { observation = row; } });
    assert.deepEqual([observation.qualified, observation.evidenceDayView, data.meta.asOf],
      [false, true, '2026-10-14'], 'the two-day-old reading is a historical view');
    const tally = publishedFigures(data).cost.taggedSpend;
    assert.deepEqual([tally.status, tally.amount, tally.recon.map(row => row.pending)],
      ['known', 200, [true, false]], 'the Oct 16 list cannot retire an authorization in the historical Oct 14 view');
  } finally { fs.readFileSync = read; }
}

function assertFigures(result, scenario) {
  const { period, cost } = result;
  const tally = cost.taggedSpend;
  if (scenario.withheld) {
    const evidence = result.data.liveOverlay.currentPeriodActuals.savingsLinks.evidence;
    assert.deepEqual(evidence.map(row => row.tagPostingState), ['pending', 'posted'], scenario.name);
    assert.deepEqual([tally.status, tally.amount], ['withheld', null], scenario.name);
  } else {
    assert.equal(tally.status, 'known', scenario.name);
    assert.equal(tally.amount, scenario.spent, scenario.name + ': tagged spending');
    assert.deepEqual(tally.recon.map(row => [row.amount, row.pending]), scenario.entries, scenario.name + ': tally rows');
  }
  assert.equal(tally.pendingRefundAmount, scenario.pendingRefund, scenario.name + ': pending refund is not netted');
  assert.equal(cost.confirmedLinkedPaid.amount, null, scenario.name + ': the tag supplies no Paid proof');
  // #1804 (Dale): the tagged purchases are paid from the item's pot, so neither period figure deducts them.
  assert.equal(period.plannedPeriodCloseTerms.savingsItemSpending, undefined, scenario.name + ': no Savings deduction');
  // Independent totals: $1,400 income - $40 bill - $300 groceries - $100 restaurants,
  // then any Other spending. The close adds $2,000 opening cash.
  // RP-SAVINGS re-point (owner amendment 3.7: ONE Budget pot; the household deduction is max(budgeted, spent)): the untagged 15.00 Groceries
  // and 20.00 Other spending sit inside the 400.00 pot, so they lower nothing: deduction max(400, 15 + 20) = 400, already in 960.
  const householdSpent = scenario.other ? 15 + scenario.other : 0;
  const deductions = Math.max(400, householdSpent) - 400;
  assert.equal(period.balanceAfterDeductions, 960 - deductions, scenario.name + ': Balance After Deductions');
  assert.equal(period.plannedPeriodClose, 2960 - deductions, scenario.name + ': planned close');
  if (scenario.other) {
    const spent = id => period.householdBudget.find(row => row.id === id).spent;
    assert.deepEqual([spent('groceries'), spent('other-spending')], [15, 20], 'only the untagged charges enter Budget');
  }
}

async function assertStack(data, scenario) {
  const p = await H.openBudget(data, { view: 'stack' });
  try {
    assert.equal(await p.page.locator('[data-row="savings-item"]').count(), 0, scenario.name + ': no Stack Savings items deduction (#1804)');
    await p.page.locator('[data-stack-card="savings"] > summary').click();
    await p.page.locator('[data-stack-sheet="savings:commitment:trip"]').click();
    const detail = p.page.locator('.stack-sheet[role="dialog"]');
    if (scenario.withheld) {
      assert.equal(await detail.locator('dt:text-is("Spent") + dd').innerText(), '—', scenario.name);
      assert.equal(await detail.locator('dt:text-is("Remaining") + dd').innerText(), '—', scenario.name);
      assert.deepEqual(p.errors, [], scenario.name);
      return;
    }
    assert.equal(await detail.locator('dt:text-is("Spent") + dd').innerText(), '$' + scenario.spent, scenario.name);
    const rows = await detail.locator('.stack-sheet-tx li').allTextContents();
    assert.equal(rows.length, scenario.entries.length, scenario.name + ': Stack detail rows');
    assert.equal(rows.filter(row => row.includes('Pending')).length,
      scenario.entries.filter(([, pending]) => pending).length, scenario.name + ': Stack pending rows');
    assert.deepEqual(p.errors, [], scenario.name);
  } finally { await p.close(); }
}

async function proveSavingsDatedPurchase({ served = false } = {}) {
  for (const scenario of scenarios) {
    const w = world(scenario.dated);
    const { payload, ordered } = await acquire(w, scenario.open ?? scenario.dated.filter(row => row.is_pending));
    const result = observe(w, payload);
    assertFigures(result, scenario);
    assert.equal(ordered, true, scenario.name + ': pending read follows the dated response');
    const publishedRows = result.data.liveOverlay.currentPeriodActuals.transactions;
    assert.ok(publishedRows.every(row => !Object.hasOwn(row, 'atlasPendingAbsentAt')), scenario.name);
    if (scenario.replay) {
      const replay = ObservationMemory.sourceInputs(payload);
      assert.deepEqual(observe(w, replay).data, result.data, 'replaying the same reading preserves the figures');
      const differentReading = observe(w, { ...replay, fetchedAt: '2026-10-14T18:00:01.000Z' });
      assertFigures(differentReading, scenarios.find(item => item.name === 'pending still present'));
    }
    if (scenario.previousDay) {
      // The next day's read still has yesterday's balances and the same posted
      // purchase. Only the provider's list can prove its old authorization gone.
      const next = await acquire(w, scenario.open, false, '2026-10-15T18:00:00.000Z');
      const replayed = observe(w, ObservationMemory.sourceInputs(next.payload));
      assert.equal(replayed.data.meta.asOf, '2026-10-14', 'cash stays dated to the previous day');
      assertFigures(replayed, { ...scenario, name: '#1867 previous-day ' + scenario.name });
      if (served) await assertStack(replayed.data, scenario);
    }
    if (!served || !scenario.served) continue;
    if (scenario.withheld) {
      await assertStack(result.data, scenario);
      continue;
    }
    if (scenario.stack) await assertStack(result.data, scenario);
    const p = await H.openBudget(result.data);
    try {
      const row = p.page.locator('button.blend-goal-row[data-blend-goal="commitment:trip"]');
      await row.waitFor();
      assert.match(await row.innerText(), new RegExp('Spent\\s+' + H.esc(H.money(scenario.spent))), scenario.name);
      const bad = await p.rows('[data-operating-question="07"]');
      assert.match(bad[0], new RegExp(H.esc(H.money(960 - (scenario.other || 0)))), scenario.name);
      await row.click();
      const detail = p.page.locator('dialog[data-blend-explain]');
      await detail.waitFor({ state: 'visible' });
      const lines = await detail.locator('.household-budget-txs > li').allTextContents();
      assert.equal(lines.length, scenario.entries.length, scenario.name);
      lines.forEach((line, i) => {
        const [amount, isPending] = scenario.entries[i];
        assert.ok(line.includes(H.money(Math.abs(amount))), scenario.name + ': detail amount');
        assert.equal(line.includes('Pending'), isPending, scenario.name + ': pending detail');
      });
      assert.deepEqual(p.errors, [], scenario.name);
    } finally { await p.close(); }
  }
  const w = world([pending, posted]);
  await proveOlderDatedView(w);
  const { payload } = await acquire(w, [], true);
  assert.ok(payload.transactions.every(row => !Object.hasOwn(row, 'atlasPendingAbsentAt')),
    'a truncated pending query supplies no proof of absence');
  const result = observe(w, payload);
  assert.ok(result.data.liveOverlay.currentPeriodActuals.transactions.some(row => row.pending && !row.pendingPostedDuplicate),
    'coverage loss cannot replace the dated pending copy');
}

if (require.main === module) {
  const served = process.argv.includes('--served');
  proveSavingsDatedPurchase({ served })
    .finally(H.closeBrowser)
    .then(() => {
      console.log('Savings dated purchases: invented Ledger simulator' + (served ? ' and served Budget cases' : '') + ' passed.');
      process.exit(0);
    })
    .catch(error => { console.error(error); process.exit(1); });
}

module.exports = { proveSavingsDatedPurchase, world, acquire, observe, pending, posted };
