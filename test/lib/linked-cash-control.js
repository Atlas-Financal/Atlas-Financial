'use strict';
// Send only the pair through the real observer with a directed ledger reference.
// Keep the other fixture rows (including split and represented rows) unchanged.
const assert = require('node:assert/strict');
const O = require('../../scripts/provider-observe');
module.exports = function linkedCashControl(packet, plan, postedId, pendingId) {
  const pair = packet.transactions.filter(tx => tx.id === postedId || tx.id === pendingId);
  assert.equal(pair.length, 2);
  const asOf = packet.observationAsOf;
  const rows = pair.map(tx => ({ ...tx, providerAccountId: 'invented-account', providerTransactionId: tx.id,
    currency: 'cad', payee: tx.displayedPayee || tx.payee, savingsPostingEvidence: tx.pending ? 'pending' : 'posted',
    pendingTransactionId: tx.pending ? null : pendingId }));
  const accountMap = { schema: 'atlas-provider-account-map/v1', mappings: [{ providerAccountId: 'invented-account',
    canonical: { collection: 'cash', id: pair[0].atlasAccountId }, atlasRole: 'household-cash' }] };
  const result = O.sanitizedCurrentPeriodActuals({
    fetchedAt: asOf + 'T18:00:00.000Z', transactions: rows, collapsedTransactions: rows,
    transactionWindow: { startDate: packet.coverageStart, endDate: asOf, complete: true },
    pendingCoverage: { complete: true, basis: O.PENDING_COVERAGE_BASIS, hasMore: false, truncated: false },
    representedEventCandidates: [],
  }, { asOf, plan, accountMap });
  assert.deepEqual(result.transactions.map(tx => [tx.pending, tx.amount]), [[false, pair[0].amount]]);
  return { ...packet, transactions: [...packet.transactions.filter(tx => !pair.includes(tx)),
    { ...result.transactions[0], id: postedId, coverageRef: postedId }] };
};
