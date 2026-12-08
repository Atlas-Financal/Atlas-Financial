'use strict';

const assert = require('node:assert/strict');
const { observe } = require('../../scripts/provider-observe');

function proveProviderAccountIdCollision() {
  const day = '2026-01-12';
  const fetchedAt = '2026-01-12T18:00:00Z';
  const account = (id, balance) => ({ id, type: 'cash', currency: 'cad', balance, balance_as_of: day });
  const linked = account(71001, '81'), manual = account('71001', '62');
  const unique = account(71002, '43'), reserve = account(71003, '91');
  const accountMap = {
    provider: 'lunchmoney',
    mappings: [
      { providerAccountId: '71001', atlasRole: 'household-cash', canonical: { collection: 'cash', id: 'chequing-a' } },
      { providerAccountId: '71002', atlasRole: 'household-cash', canonical: { collection: 'cash', id: 'chequing-b' } },
      { providerAccountId: '71003', atlasRole: 'household-cash', canonical: { collection: 'cash', id: 'savings' } },
    ],
  };
  const tx = (id, fields) => ({ id, date: day, amount: '13', currency: 'cad', status: 'cleared',
    is_pending: false, ...fields });
  const fromLinked = tx(81001, { plaid_account_id: 71001 });
  const fromManual = tx(81002, { manual_account_id: '71001' });
  const fromUnique = tx(81003, { manual_account_id: 71002 });
  const parent = tx(81004, { is_group_parent: true, plaid_account_id: null, manual_account_id: null });
  const read = (accounts, transactions, amountHistory) => observe({
    provider: 'lunchmoney', fetchedAt, accountMap, data: { plan: { income: [], bills: [], obligations: [], commitments: [] }, debts: [] },
    payload: { ...accounts, transactions, amountHistory,
      transactionWindow: { startDate: day, endDate: day, complete: true },
      pendingCoverage: { complete: true, basis: 'is_pending-unbounded', hasMore: false, truncated: false } },
  });
  const moveBalances = report => report.observations.map(row => [row.canonical.id, row.evidenceValue]);
  const groupControl = read({ accounts: [linked, unique, reserve] }, [fromUnique, parent]);
  const originalParent = groupControl.transactions.find(row => row.isGroup);
  assert.equal(originalParent.providerAccountId, null);
  for (const accounts of [
    { plaid_accounts: [linked, reserve], manual_accounts: [manual, unique] },
    { accounts: [manual, linked, unique, reserve] },
  ]) {
    const history = { transactions: [fromManual],
      transactionWindow: { startDate: '2025-07-01', endDate: day, complete: true } };
    const report = read(accounts, [fromLinked, fromManual, fromUnique, parent], history);
    assert.deepEqual(moveBalances(report).sort(), [['chequing-b', 43], ['savings', 91]]);
    assert.deepEqual(report.transactions.map(row => row.providerAccountId), ['71002', null]);
    assert.deepEqual(report.transactions.find(row => row.isGroup), originalParent);
    assert.equal(report.observationReceipt.readyForReconciliation, false);
    assert.ok(report.observationReceipt.failClosedReasons.includes('ambiguous-provider-account-id'));
    assert.ok(report.currentPeriodActuals.transactionCoverageCauses.includes('row-dropped'));
    assert.equal(report.billPaymentHistory.reason, 'history-incomplete');
    assert.equal(report.writesCanonicalState, false);
  }
  const good = read({ accounts: [linked, unique, reserve] }, [fromLinked, fromUnique]);
  assert.deepEqual(moveBalances(good), [['chequing-a', 81], ['chequing-b', 43], ['savings', 91]]);
  assert.deepEqual(good.transactions.map(row => row.providerAccountId), ['71001', '71002']);
  assert.equal(good.observationReceipt.readyForReconciliation, true);
}

module.exports = { proveProviderAccountIdCollision };
if (require.main === module) proveProviderAccountIdCollision();
