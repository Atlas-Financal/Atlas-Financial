'use strict';
const assert = require('node:assert/strict');
const O = require('../../scripts/provider-observe');

function provePendingDuplicateProviderIdRefused() {
  const day = '2026-10-21';
  const fetchedAt = '2026-10-21T18:00:00.000Z';
  const accountMap = {
    provider: 'lunchmoney',
    mappings: [
      { providerAccountId: '100', canonical: { collection: 'cash', id: 'chequing-a' }, atlasRole: 'household-cash' },
      { providerAccountId: '101', canonical: { collection: 'debts', id: 'card-alpha' }, atlasRole: 'revolving-credit' },
      { providerAccountId: '102', canonical: { collection: 'debts', id: 'card-beta' }, atlasRole: 'revolving-credit' },
      { providerAccountId: '103', canonical: { collection: 'debts', id: 'card-gamma' }, atlasRole: 'revolving-credit' },
    ],
  };
  const data = {
    meta: { asOf: '2026-10-15' },
    debts: [
      { id: 'card-alpha', name: 'Card Alpha', balance: 500, limit: 5000, apr: 19.99, minPayment: 10 },
      { id: 'card-beta', name: 'Card Beta', balance: 200, limit: 4000, apr: 19.99, minPayment: 10 },
      { id: 'card-gamma', name: 'Card Gamma', balance: 100, limit: 3000, apr: 19.99, minPayment: 10 },
    ],
    plan: {
      opening: { asOf: '2026-10-15' },
      startingCash: { amount: 1000, accounts: [{ id: 'chequing-a', balance: 1000 }] },
      income: [{ id: 'payroll', amount: 3000, anchor: '2026-10-09', frequency: 'biweekly' }],
      bills: [],
      obligations: [],
      commitments: [],
      budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedMonthly: 600, from: ['Groceries'] }] },
    },
  };
  const baseAccounts = [
    { id: 100, name: 'Chequing', type: 'cash', balance: 1000, currency: 'cad', updated_at: fetchedAt },
    { id: 101, name: 'Alpha', type: 'credit', balance: 500, limit: 5000, currency: 'cad', updated_at: fetchedAt },
    { id: 102, name: 'Beta', type: 'credit', balance: 200, limit: 4000, currency: 'cad', updated_at: fetchedAt },
    { id: 103, name: 'Gamma', type: 'credit', balance: 100, limit: 3000, currency: 'cad', updated_at: fetchedAt },
  ];
  const tx = (id, amount, extra = {}) => ({
    id, amount, date: day, currency: 'cad', account_id: 101, is_pending: true,
    payee: 'Invented Grocer', original_name: 'INVENTED GROCER', category_id: 11, ...extra,
  });
  const run = transactions => O.observe({
    provider: 'lunchmoney',
    accountMap,
    data,
    payload: {
      provider: 'lunchmoney',
      fetchedAt,
      transactionWindow: { startDate: '2026-10-09', endDate: day, complete: true, hasMore: false, truncated: false },
      pendingCoverage: { complete: true, basis: O.PENDING_COVERAGE_BASIS, hasMore: false, truncated: false },
      accounts: baseAccounts,
      categories: [{ id: 11, name: 'Groceries', is_income: false, exclude_from_totals: false }],
      transactions,
    },
  });
  const pendingOf = (report, cardId) => report.observations.find(o => o.fact === 'pending' && o.cardId === cardId);
  const localIds = report => report.currentPeriodActuals.transactions.map(row => row.id);

  const unrelatedAlpha = tx(501, 20, { account_id: 101 });
  const unrelatedBeta = tx(502, 19, { account_id: 102 });
  const unrelatedGamma = tx(503, 14, { account_id: 103 });

  // 1. Identical pending copies sharing one provider ID.
  const identical = run([tx(6001, 75), tx(6001, 75), unrelatedAlpha, unrelatedBeta, unrelatedGamma]);
  const idEv = identical.identityEvidence.filter(e => e.providerTransactionId === '6001');
  assert.equal(idEv.length, 1, 'identical pending copies record one duplicate evidence entry');
  assert.equal(idEv[0].transition, 'pending-duplicate');
  assert.equal(idEv[0].dropped, true);
  assert.equal(pendingOf(identical, 'card-alpha').unknown, true, 'affected card pending stays unknown');
  assert.equal(pendingOf(identical, 'card-alpha').evidenceValue, null);
  assert.equal(pendingOf(identical, 'card-beta').evidenceValue, 19, 'unrelated card still reports its pending sum');
  assert.equal(identical.currentPeriodActuals.transactionCoverage, 'incomplete', 'coverage degrades on duplicate pending identity');
  const identicalIds = localIds(identical);
  assert.equal(new Set(identicalIds).size, identicalIds.length, 'no duplicate local IDs emitted');
  assert.equal(identical.collapsedTransactions.some(row => row.providerTransactionId === '6001'), false,
    'only the repeated pending identity is refused');
  assert.equal(identical.collapsedTransactions.some(row => row.providerTransactionId === '501'), true,
    'unrelated pending row on the same card survives collapse');

  // 2. Conflicting pending copies sharing one provider ID (amount mismatch).
  const conflict = run([tx(6002, 75), tx(6002, 95), unrelatedBeta]);
  const confEv = conflict.identityEvidence.filter(e => e.providerTransactionId === '6002');
  assert.equal(confEv.length, 1);
  assert.equal(confEv[0].transition, 'pending-duplicate-conflict');
  assert.deepEqual(confEv[0].disagreeingFields, ['amount']);
  assert.equal(pendingOf(conflict, 'card-alpha').unknown, true, 'conflicting pending copies never sum both amounts');
  assert.equal(pendingOf(conflict, 'card-alpha').evidenceValue, null);
  assert.equal(pendingOf(conflict, 'card-beta').evidenceValue, 19);
  assert.equal(conflict.currentPeriodActuals.transactionCoverage, 'incomplete');
  const conflictIds = localIds(conflict);
  assert.equal(new Set(conflictIds).size, conflictIds.length, 'no duplicate local IDs emitted on conflict');

  // 3. Conflicting pending copies disagreeing on account withhold both affected cards only.
  const crossCard = run([tx(6003, 50, { account_id: 101 }), tx(6003, 50, { account_id: 102 }), unrelatedGamma]);
  assert.equal(pendingOf(crossCard, 'card-alpha').unknown, true);
  assert.equal(pendingOf(crossCard, 'card-beta').unknown, true);
  assert.equal(pendingOf(crossCard, 'card-gamma').evidenceValue, 14, 'unaffected third card stays published');

  // 4. Control: one posted replacement alongside repeated pending copies keeps the existing pending-to-posted branch.
  const replaced = run([tx(6004, 75), tx(6004, 75), tx(6004, 75, { is_pending: false }), unrelatedBeta]);
  const repEv = replaced.identityEvidence.filter(e => e.providerTransactionId === '6004');
  assert.equal(repEv.length, 1);
  assert.equal(repEv[0].transition, 'pending-to-posted');
  assert.equal(pendingOf(replaced, 'card-alpha').unknown, false, 'posted replacement leaves card pending known');
  assert.equal(pendingOf(replaced, 'card-alpha').evidenceValue, 0);
  assert.equal(pendingOf(replaced, 'card-beta').evidenceValue, 19);
  assert.equal(replaced.currentPeriodActuals.transactionCoverage, 'complete');
  const replacedIds = localIds(replaced);
  assert.equal(new Set(replacedIds).size, replacedIds.length);
}

module.exports = { provePendingDuplicateProviderIdRefused };
if (require.main === module) provePendingDuplicateProviderIdRefused();
