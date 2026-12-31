'use strict';
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const O = require('../scripts/provider-observe');
const Refresh = require('../scripts/server-live-refresh');
const H = require('./acceptance/harness');
const Mock = require('./test-server-observation-memory');
const { nativeRefundGroup } = require('./ledger-simulator/savings-refund-posting');
const DAY = '2026-10-14';
const DATE = '2026-11-12';
const TAG = 731;
const GOAL = 'commitment:sample-savings';

const link = (kind, id, tag, occurrenceDate = DATE, effectiveFrom = '2026-10-01') => ({
  goalRef: { kind, id }, tagId: String(tag), occurrenceDate, effectiveFrom, effectiveThrough: '2026-11-15',
});
const purchase = (overrides = {}) => H.lm({
  date: '2026-10-12', amount: 35, payee: 'Invented merchant', tags: [TAG], ...overrides,
});
const payroll = () => H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' });
const world = (day = DAY) => {
  const w = H.baseWorld(day);
  w.savingsPool = true;
  w.commitments = [{ id: 'sample-savings', label: 'Invented savings goal', date: DATE,
    amount: 100, confidence: 'confirmed', flexibility: 'required', sinkingFund: true }];
  w.tags = [{ id: TAG, name: 'Invented private tag' }];
  w.links = [link('commitment', 'sample-savings', TAG)];
  w.transactions = [payroll(), purchase()];
  return w;
};
function publication(data) {
  const asOf = F.budgetAsOf(data);
  const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
  const funding = F.savingsFundingPublication(advice.savingsFunding, { asOf, advice });
  assert(funding, 'current advice publishes Savings');
  return { advice, funding, goal: funding.rows.find(row => row.key === GOAL) };
}
function observed(w) {
  const { data, error } = H.dataOf(w);
  assert.ifError(error);
  return data;
}
const tally = (data, key = GOAL) => publication(data).funding.rows.find(row => row.key === key)?.commitmentCost?.taggedSpend;

async function runtime() {
  const priorNow = Date.now;
  let instant = DAY + 'T18:00:00.000Z';
  Date.now = () => Date.parse(instant);
  const mock = await Mock.provider({ accountId: 8951 });
  const w = world();
  H.productionOpening(w);
  const canonical = H.canonicalOf(w, H.planOf(w));
  // The read reaches back to an active link's start (#1801), however long ago
  // (#2531), up to the three-year cap. A link starting exactly at today's capped
  // read start is reached today and falls outside the capped read after the next
  // rollover: the withheld tally the retained display stands in for.
  w.links[0].effectiveFrom = O.lunchMoneyTransactionsUrl(instant, O.OPENING_HISTORY_DAYS).startDate;
  const map = { ...H.accountMapOf(w), scope: 'live' };
  const acquire = (data = canonical, mapping = map, replay = false) => Refresh.serve(data, {
    ...Mock.environment(mock.base), ATLAS_LIVE_OVERLAY_NOW: instant,
    ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(mapping),
  }, { forceRefresh: !replay, preferObservation: replay });
  const providerRows = (day = DAY, transactions = w.transactions) => {
    const p = H.rawPayload(w);
    mock.payload({ ...p, accounts: p.plaid_accounts.map(a => ({ ...a, balance_last_update: day + 'T12:00:00.000Z' })), transactions });
  };
  try {
    providerRows();
    const first = await acquire();
    assert.equal(tally(first).amount, 35);
    assert.equal(first.liveOverlay.retainedSavingsSpend, undefined);
    instant = DAY + 'T19:00:00.000Z';
    providerRows(DAY, [payroll()]);
    const zero = await acquire();
    // D1 / D104-D107 ruling 3: a purchase that vanishes from a
    // later same-day reading would raise Surplus by 35, so the picture whose Surplus is not higher (the earlier one) is served: 35, not 0.
    assert.equal(tally(zero).amount, 35, 'a purchase that vanishes from a later same-day reading keeps the earlier picture (D1)');
    assert.equal(zero.liveOverlay.retainedSavingsSpend, undefined);
    instant = DAY + 'T20:00:00.000Z';
    providerRows();
    await acquire();

    // The real acquisition moves its lookback on a pay-period rollover.
    const next = '2026-10-23';
    instant = next + 'T18:00:00.000Z';
    providerRows(next, [...w.transactions, H.lm({ date: next, amount: -1400,
      category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })]);
    const trimmed = await acquire();
    assert(trimmed.liveOverlay.currentPeriodActuals.coverageStart > w.links[0].effectiveFrom);
    assert.equal(tally(trimmed).status, 'withheld', 'fresh tally withholds the rollover trim');
    const held = trimmed.liveOverlay.retainedSavingsSpend?.rows.find(row => row.key === GOAL);
    assert.equal(held?.asOf, DAY, 'same native occurrence keeps its qualified prior date');
    assert.equal(held.spend.amount, 35);
    assert.equal(held.spend.recon[0].id, undefined, 'retained lines do not carry current-packet aliases');
    const reloaded = await acquire(canonical, map, true);
    assert.deepEqual(reloaded.liveOverlay.retainedSavingsSpend, trimmed.liveOverlay.retainedSavingsSpend);
    const { retainedSavingsSpend, ...overlay } = reloaded.liveOverlay;
    assert.deepEqual(publication(reloaded).advice, publication({ ...reloaded, liveOverlay: overlay }).advice,
      'retained display is absent from cash, reconciliation, advice, history and Budget');
    for (const changedMapping of [
      { ...map, savingsLinks: { ...map.savingsLinks, version: 2 } },
      { ...map, savingsLinks: { ...map.savingsLinks, links: [{ ...w.links[0], tagId: '732' }] } },
    ]) {
      const changed = await acquire(canonical, changedMapping, true);
      assert.equal(changed.liveOverlay?.retainedSavingsSpend, undefined, 'version and exact private mapping are both scope');
    }
    const moved = structuredClone(canonical);
    moved.plan.commitments[0].date = F.addDays(DATE, 1);
    assert.equal((await acquire(moved, map, true)).liveOverlay?.retainedSavingsSpend, undefined, 'native occurrence change cannot carry');
    mock.account(8952);
    const other = await acquire();
    assert.equal(other.liveOverlay.retainedSavingsSpend, undefined, 'another attested owner cannot receive the original display');

    return { first, trimmed, reloaded };
  } finally {
    Date.now = priorNow;
    await mock.close();
  }
}

// The opposite case to the refusal in runtime(): a later same-day complete reading that carries MORE goal-tagged spending lowers Surplus
// (it is not higher), so D1 / D104-D107 F1(a) serve the newer picture. Hand: 35 at 18:00, then 35 + 20 = 55 at 19:00.
async function laterHigherReading() {
  const priorNow = Date.now;
  let instant = DAY + 'T18:00:00.000Z';
  Date.now = () => Date.parse(instant);
  const mock = await Mock.provider({ accountId: 8951 });
  const w = world();
  H.productionOpening(w);
  const canonical = H.canonicalOf(w, H.planOf(w));
  const map = { ...H.accountMapOf(w), scope: 'live' };
  const acquire = () => Refresh.serve(canonical, {
    ...Mock.environment(mock.base), ATLAS_LIVE_OVERLAY_NOW: instant,
    ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(map),
  }, { forceRefresh: true, preferObservation: false });
  const providerRows = transactions => {
    const p = H.rawPayload(w);
    mock.payload({ ...p, accounts: p.plaid_accounts.map(a => ({ ...a, balance_last_update: DAY + 'T12:00:00.000Z' })), transactions });
  };
  try {
    providerRows(w.transactions);
    assert.equal(tally(await acquire()).amount, 35);
    instant = DAY + 'T19:00:00.000Z';
    providerRows([...w.transactions, purchase({ date: '2026-10-13', amount: 20, payee: 'Invented second merchant' })]);
    assert.equal(tally(await acquire()).amount, 55, 'a later same-day reading with higher spending and a lower Surplus replaces the earlier picture (D1, F1a)');
  } finally {
    Date.now = priorNow;
    await mock.close();
  }
}

async function assertUnknownSpent(detail) {
  const spent = detail.locator('dt:text-is("Spent") + dd').first();
  assert.equal(await spent.count(), 1, 'the opened item has a Spent figure');
  assert.equal(await spent.innerText(), '—');
  assert.equal(await spent.getByRole('img', { name: 'not available', exact: true }).count(), 1);
  assert.doesNotMatch(await detail.innerText(), /withheld/i);
}

async function browser({ first, reloaded }, paid, grouped, complete, partial) {
  {
    const docs = [complete, partial, reloaded, paid, grouped];
    const app = await H.openBudget(docs);
    const { page } = app;
    const target = key => page.locator('[data-stack-sheet="savings:' + key + '"]');
    const open = async (key = GOAL) => {
      await page.locator('[data-stack-card="savings"] > summary .sc-go').click();
      // A paid item stands folded under Completed (test/browser-stack-savings-paid.js).
      if (!await target(key).isVisible()) await page.locator('[data-stack-card="savings"] .sc-completed > summary').click();
      await target(key).click();
      return page.locator('.stack-sheet[role="dialog"]');
    };
    try {
      let detail = await open();
      assert.match(await detail.innerText(), /Invented merchant/);
      assert.equal(await detail.locator('dt:text-is("Spent") + dd').innerText(), '$35');
      await page.reload();
      detail = await open();
      await assertUnknownSpent(detail);
      assert.equal(await detail.locator('.stack-sheet-tx li').count(), 0, 'no partial list presented as the tally');
      await page.reload();
      detail = await open();
      assert.match(await detail.innerText(), /as of.*Oct/i);
      assert.match(await detail.innerText(), /Invented merchant/);
      await page.reload();
      detail = await open();
      const paidText = await detail.innerText();
      assert.match(paidText, /Paid\s+\$120(?:\.00)?\b/);
      assert.match(paidText, /\$20(?:\.00)? over the \$100(?:\.00)? planned cost/);
      assert.match(paidText, /Invented merchant/);
      await page.reload();
      detail = await open('group:bundle');
      const groupText = await detail.innerText();
      await assertUnknownSpent(detail);
      assert.match(groupText, /Spent\s+\$30\b/, 'the independently known member keeps its tally');
      assert.match(groupText, /Invented independent merchant/);
      assert.doesNotMatch(groupText, /Invented merchant/);
      assert.deepEqual(app.errors, []);
    } finally { await page.close(); }
  }
}

(async () => {
  const good = world();
  good.links[0].effectiveFrom = F.addDays(DAY, -40);
  const goodData = observed(good);
  assert.equal(tally(goodData).amount, 35);
  good.windowStart = F.addDays(good.links[0].effectiveFrom, 1);
  assert.equal(tally(observed(good)).status, 'withheld', 'a one-day trim of the configured start withholds current spend');
  good.windowStart = F.addDays(DAY, -30);
  const partialData = observed(good);
  assert.equal(tally(partialData).status, 'withheld', 'a cold 30-day read misses the beginning of the 40-day tag window');
  assert.equal(partialData.liveOverlay.retainedSavingsSpend, undefined);
  const thin = world();
  thin.transactions = [payroll(), purchase({ pending: true })];
  assert.equal(tally(observed(thin)).pendingAmount, 35);
  thin.pendingCoverage = { complete: false };
  assert.equal(tally(observed(thin)).status, 'withheld', 'unknown pending cannot publish a combined total or zero');

  const paid = world();
  paid.commitments[0].settledOn = '2026-10-12';
  paid.transactions = [payroll(), purchase({ account: 'savings', amount: 120 })];
  const paidData = observed(paid);
  const paidCost = publication(paidData).goal.commitmentCost;
  assert.deepEqual([paidCost.paid.amount, paidCost.overspend.amount, paidCost.taggedSpend.amount], [120, 20, 120]);

  const debt = world();
  debt.accounts.push({ id: 'heloc', providerId: 9088, role: 'heloc', collection: 'debts', label: 'Invented line', value: 400 });
  const refund = purchase({ amount: -15, payee: 'Invented merchant return' });
  debt.transactions.push(refund, nativeRefundGroup([debt.transactions[1], refund]),
    purchase({ amount: -40, providerAccountId: 9088, account: 'heloc', originalName: 'EF789 TFR-FR INVENTED', payee: 'Invented receiving settlement' }));
  const debtData = observed(debt);
  const debtPacket = debtData.liveOverlay.currentPeriodActuals;
  assert(debtPacket.transactions.some(row => row.accountRole === 'heloc' && row.internalTransferIdentity === true),
    'a transfer proof survives real observer sanitization');
  assert.equal(tally(debtData).amount, 20);
  assert.equal(tally(debtData).recon.length, 2, 'only a purchase and its genuine merchant refund reach the drilldown');

  const recurring = world();
  recurring.bills = [{ id: 'utility', label: 'Invented utility', amount: 45, frequency: 'monthly',
    day: 12, confidence: 'confirmed', payee: 'Invented utility' }];
  // D24(c) re-point: a recurring bill settles on its payee only with its own earlier posted
  // payment, so one September payment of the bill (untagged) is in the world. Without it the 45 is an unexplained tagged debit and the
  // tally is withheld, never 35 (D24/D37, 3.1-1).
  recurring.transactions.push(purchase({ date: '2026-09-12', amount: 45, category: 'Utilities', account: 'chequing-a', payee: 'Invented utility', tags: [] }));
  recurring.transactions.push(purchase({ amount: 45, category: 'Utilities', account: 'chequing-a', payee: 'Invented utility' }));
  const recurringData = observed(recurring);
  assert(recurringData.liveOverlay.currentPeriodActuals.transactions.some(row => row.representedBill === true),
    'a matched bill enters through the same observer path');
  assert.equal(tally(recurringData).amount, 35, 'an accidental tag on a represented bill does not withhold a retail purchase');

  const group = world();
  group.groups = [{ id: 'bundle', label: 'Invented bundle' }];
  group.commitments[0].group = 'bundle';
  group.commitments.push({ ...group.commitments[0], id: 'second', label: 'Invented second goal' },
    { ...group.commitments[0], id: 'independent', date: '2026-11-13', label: 'Invented independent goal' });
  group.tags.push({ id: 732, name: 'Invented separate tag' });
  group.links = [link('group', 'bundle', TAG), link('commitment', 'independent', 732, '2026-11-13')];
  group.transactions.push(purchase({ tags: [732], amount: 30, payee: 'Invented independent merchant' }));
  const groupedData = observed(group);
  const grouped = publication(groupedData);
  assert.equal(grouped.funding.rows.find(row => row.key === 'group:bundle').commitmentCost.taggedSpend.status, 'withheld');
  assert.equal(grouped.funding.backing.items.find(row => row.id === 'independent').commitmentCost.taggedSpend.amount, 30,
    'the independent member keeps its amount while its group is incomplete');

  await laterHigherReading();
  const results = await runtime();
  try {
    require.resolve('playwright');
    await browser(results, paidData, groupedData, goodData, partialData);
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    console.log('Playwright unavailable. Worker and Forecast proofs ran.');
  } finally { await H.closeBrowser(); }
  console.log('Savings tagged retail: shared admission, owner Paid and over-plan, group withholding, and attested refresh/reload scope.');
})().catch(error => { console.error(error); process.exitCode = 1; });
