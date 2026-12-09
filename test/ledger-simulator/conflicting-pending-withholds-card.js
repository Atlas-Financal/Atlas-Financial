'use strict';
const assert = require('node:assert/strict');
const { normalizeLunchMoneyTransaction, pendingObservationsFromTransactions } = require('../../scripts/provider-observe');

function proveConflictingPendingWithholdsCard() {
  const date = '2026-10-21';
  const card = (providerAccountId, id) => ({ providerAccountId, canonical: { id }, atlasRole: 'revolving-credit' });
  const observe = raw => pendingObservationsFromTransactions({
    transactions: raw.map(row => normalizeLunchMoneyTransaction(row, {}, {})),
    accountMap: { mappings: [card('101', 'card-alpha'), card('102', 'card-beta')] },
    asOf: date,
    pendingCoverage: { complete: true, status: 'complete', basis: 'invented' },
  });
  const row = (id, amount, extra = {}) => ({
    id, amount, date, currency: 'cad', account_id: 101, is_pending: true, payee: 'Invented purchase', ...extra,
  });

  const conflicted = row(10, 120, { contradictoryEvidence: true });
  const normal = row(11, 40);
  const agedSettled = row(12, 55, { date: '2026-06-01', payee: 'Bill Payment' });
  const sibling = row(20, 19, { account_id: 102 });

  // Control: conflicted pending alone stays unknown.
  const alone = observe([conflicted, sibling]);
  assert.equal(alone[0].unknown, true, 'conflicted pending row alone stays unknown');
  assert.equal(alone[0].evidenceValue, null);
  assert.equal(alone[1].unknown, false);
  assert.equal(alone[1].evidenceValue, 19);

  // Regression: conflicted pending beside a normal pending charge cannot publish a partial sum.
  const mixed = observe([conflicted, normal, sibling]);
  assert.equal(mixed[0].unknown, true, 'any conflicted pending row withholds that card pending sum');
  assert.equal(mixed[0].evidenceValue, null, 'normal charge beside conflicted row is not published as exact pending');
  assert.equal(mixed[1].unknown, false, 'unrelated card stays known');
  assert.equal(mixed[1].evidenceValue, 19);

  // Regression: conflicted pending beside an aged presumed-settled pending bill payment cannot publish zero.
  const withAged = observe([conflicted, agedSettled, sibling]);
  assert.equal(withAged[0].unknown, true, 'conflicted pending beside aged settled pending stays unknown');
  assert.equal(withAged[0].evidenceValue, null);
  assert.equal(withAged[1].evidenceValue, 19);

  // Control: normal pending without conflict still sums cleanly.
  const clean = observe([normal, sibling]);
  assert.equal(clean[0].unknown, false);
  assert.equal(clean[0].evidenceValue, 40);
  assert.equal(clean[1].evidenceValue, 19);
}

module.exports = { proveConflictingPendingWithholdsCard };
if (require.main === module) proveConflictingPendingWithholdsCard();
