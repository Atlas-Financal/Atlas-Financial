'use strict';
const assert = require('node:assert/strict');
const { normalizeLunchMoneyTransaction, pendingObservationsFromTransactions } = require('../../scripts/provider-observe');

function provePendingCardSplitOnce() {
  const date = '2026-10-21';
  const card = (providerAccountId, id) => ({ providerAccountId, canonical: { id }, atlasRole: 'revolving-credit' });
  const observe = raw => pendingObservationsFromTransactions({
    transactions: raw.map(row => normalizeLunchMoneyTransaction(row, {}, {})),
    accountMap: { mappings: [card('101', 'card-alpha'), card('102', 'card-beta')] },
    asOf: date, pendingCoverage: { complete: true, status: 'complete', basis: 'invented' },
  });
  const row = (id, amount, extra = {}) => ({
    id, amount, date, currency: 'cad', account_id: 101, is_pending: true, payee: 'Invented purchase', ...extra,
  });
  const parent = row(10, 100, { is_group: true, children: [{ id: 11 }, { id: 12 }] });
  const a = row(11, 40, { parent_id: 10 });
  const b = row(12, 60, { parent_id: 10 });
  const sibling = row(20, 19, { account_id: 102 });
  const complete = observe([parent, a, b, sibling]);
  assert.equal(complete[0].evidenceValue, 100, 'pending parent and children are one purchase');
  assert.equal(complete[0].components.length, 2, 'only represented children enter the pending sum');
  assert.equal(complete[1].evidenceValue, 19);
  for (const raw of [[parent, a], [parent, a, { ...b, amount: 59 }], [parent, a, { ...b, is_pending: false }],
    [parent, a, a, b], [{ ...parent, children: undefined }, a, b]]) {
    const split = observe([...raw, sibling]);
    assert.equal(split[0].unknown, true, 'a partial or contradictory roster cannot publish a sum');
    assert.equal(split[0].evidenceValue, null);
    assert.equal(split[1].evidenceValue, 19, 'the unrelated card still prints its pending amount');
  }
  const standalone = observe([row(21, 44, { is_group: true }), sibling]);
  assert.equal(standalone[0].evidenceValue, 44, 'an unsplit parent-only pending observation still counts');
}

module.exports = { provePendingCardSplitOnce };
if (require.main === module) provePendingCardSplitOnce();
