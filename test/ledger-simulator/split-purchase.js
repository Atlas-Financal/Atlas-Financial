'use strict';
// #2801 (OD-076). A purchase of 60 is split in the ledger into 30 groceries and 30 restaurants. The reading with the parts lost nothing, on
// chequing and on a card, and a card whose bank has not answered since never keeps the 60 beside its own parts. Invented figures.
// By hand: pay 1,400, Groceries planned 300, Restaurants planned 100. Before: 290 + 60 = 350 and 150, Surplus 900. After: 320 and 180, 900.
// With the 60 kept beside its parts: Groceries 380, Surplus 840.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const Live = require('../../scripts/live-plan');
const Memory = require('../../scripts/server-observation-memory');
const Split = require('../../scripts/split-purchase');
const F = require('../../public/forecast');

const ID = '4242', CONTEXT = { household: 'invented' };
function reading(rows, time, on, synced) {
  const w = H.baseWorld('2026-10-14');
  const raw = { plaid_last_successful_update: '2026-10-14T12:00:00.000Z', status: 'active' };
  for (const account of w.accounts) account.raw = raw;
  w.debts = [{ id: 'travelvisa', label: 'Travel', balance: 140, limit: 5000, minPayment: 25, apr: 19.99 }];
  w.accounts.push({ id: 'travelvisa', providerId: 9101, role: 'revolving-credit', collection: 'debts', label: 'Travel', value: 800, balanceDate: '2026-10-14',
    raw: { ...raw, plaid_last_successful_update: synced + 'T12:00:00.000Z' } });
  w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    opening: { confirmed: true, asOf: '2026-10-09', currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] }, payDownOnly: [] }; };
  const row = (id, amount, category, account = on, fields = {}) => ({ ...H.lm({ id, amount, category, account, date: '2026-10-11', payee: 'Invented market',
    providerAccountId: w.accounts.find(item => item.id === account).providerId }), ...fields });
  w.transactions.push({ ...row(600, -1400, 'Payroll', 'chequing-a'), date: '2026-10-09', payee: 'Invented employer', original_name: 'Invented employer' },
    row(601, 290, 'Groceries', 'chequing-b'), row(602, 150, 'Restaurants', 'chequing-b'),
    ...rows.map(([id, amount, category, parent]) => row(id, amount, category, on, parent ? { split_parent_id: parent } : { plaidTransactionId: 'invented-bank-' + id })));
  H.productionOpening(w);
  const plan = H.planOf(w), canonical = H.canonicalOf(w, plan), payload = { ...H.rawPayload(w), fetchedAt: time };
  const { data } = Live.fromObservation({ data: canonical, payload, accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  const source = Memory.sourceInputs({ provider: 'lunchmoney', fetchedAt: time, accounts: payload.plaid_accounts, categories: payload.categories, tags: payload.tags,
    transactions: payload.transactions, transactionWindow: { ...payload.transactionWindow, truncated: false }, pendingCoverage: { ...payload.pendingCoverage, truncated: false } });
  return { data, source, time, purchaseSeals: Split.read(source) };
}
function figures(data) {
  const view = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data)).payPeriodViews.find(row => row.role === 'active');
  const spent = Object.fromEntries(view.budgetProgress.household.actual.evidence.map(row => [row.id, row.spent]));
  return [spent.groceries, spent.restaurants, view.stackSummary.surplus.amount];
}
const WHOLE = [[704, 60, 'Groceries']], PARTS = [[711, 30, 'Groceries', 704], [712, 30, 'Restaurants', 704]];

async function proveSplitPurchase() {
  for (const [on, synced] of [['chequing-b', '2026-10-14'], ['travelvisa', '2026-10-14'], ['travelvisa', '2026-10-13']]) {
    const memory = Memory.create(), before = reading(WHOLE, '2026-10-14T18:00:00.000Z', on, synced);
    memory.publish('invented', { schema: Memory.SCHEMA, payload: before.source }, { context: CONTEXT, householdAccountId: ID, lastBudgetAccountId: ID, credentialSource: 'env',
      checkedAt: before.time, planFingerprint: 'invented', data: before.data, purchaseSeals: before.purchaseSeals });
    assert.deepEqual(figures(before.data), [350, 150, 900]);
    const lost = x => memory.lostPurchases(CONTEXT, ID, x.data, x.time, null, 'invented', x.purchaseSeals).length;
    const after = reading(PARTS, '2026-10-14T18:05:00.000Z', on, synced);
    assert.equal(lost(after), 0, 'the split purchase is not lost: ' + on + ' ' + synced);
    assert.deepEqual(figures(memory.withLastKnownCardActivity(CONTEXT, ID, after.time, after.data, after.purchaseSeals)), [320, 180, 900], on + ' ' + synced);
    if (synced < '2026-10-14') continue; // that card's missing rows are kept, not judged
    for (const rows of [[], [PARTS[0]], [PARTS[0], [712, 29.99, 'Restaurants', 704]], [[711, 30, 'Groceries', 705], [712, 30, 'Restaurants', 705]]]) {
      assert.equal(lost(reading(rows, '2026-10-14T18:05:00.000Z', on, synced)), 1, 'nothing proves a split: ' + JSON.stringify(rows));
    }
  }
}

module.exports = { proveSplitPurchase };
if (require.main === module) proveSplitPurchase().then(() => console.log('split purchase: passed'), error => { console.error(error); process.exitCode = 1; });
