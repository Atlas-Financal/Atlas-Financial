'use strict';

const assert = require('node:assert/strict');
const { observe } = require('../../scripts/provider-observe');

function proveProviderAccountIdCollision() {
  const fetchedAt = '2026-01-12T18:00:00Z';
  const linked = { id: 71001, type: 'cash', currency: 'cad', balance: '81', balance_as_of: '2026-01-12' };
  const manual = { id: '71001', type: 'cash', currency: 'cad', balance: '62', balance_as_of: '2026-01-12' };
  const accountMap = {
    provider: 'lunchmoney',
    mappings: [
      { providerAccountId: '71001', atlasRole: 'household-cash', canonical: { collection: 'cash', id: 'chequing-a' } },
      { providerAccountId: '71002', atlasRole: 'household-cash', canonical: { collection: 'cash', id: 'chequing-b' } },
    ],
  };
  const transactions = [
    { id: 81001, plaid_account_id: 71001, date: '2026-01-12', amount: '13', currency: 'cad', status: 'cleared' },
    { id: 81002, manual_account_id: 71002, date: '2026-01-12', amount: '24', currency: 'cad', status: 'cleared' },
  ];
  const read = (accounts, rows = transactions) => observe({
    provider: 'lunchmoney', fetchedAt, accountMap, data: { plan: {}, debts: [] },
    payload: { ...accounts, transactions: rows },
  });
  // Both the split fixture and the flattened live shape hit the same boundary.
  const refusal = { code: 'observe-failed', message: 'ambiguous-provider-account-id' };
  const ambiguousRows = [transactions[0], { ...transactions[1], manual_account_id: 71001 }];
  assert.throws(() => read({ plaid_accounts: [linked], manual_accounts: [manual] }, ambiguousRows), refusal);
  assert.throws(() => read({ accounts: [manual, linked] }, ambiguousRows), refusal);

  const separateManual = { ...manual, id: '71002' };
  for (const accounts of [
    { plaid_accounts: [linked], manual_accounts: [separateManual] },
    { accounts: [linked, separateManual] },
  ]) {
    const report = read(accounts);
    assert.deepEqual(report.mapped.map(row => row.atlasId), ['chequing-a', 'chequing-b']);
    assert.deepEqual(report.observations.map(row => [row.canonical.id, row.evidenceValue]), [
      ['chequing-a', 81], ['chequing-b', 62],
    ]);
    assert.deepEqual(report.transactions.map(row => row.providerAccountId), ['71001', '71002']);
    assert.equal(report.writesCanonicalState, false);
  }
}

module.exports = { proveProviderAccountIdCollision };
if (require.main === module) proveProviderAccountIdCollision();
