'use strict';
// The savings refund world (invented) and the gate case that proves it.
// The old Budget page's printed Saved row, which this case used to read directly, was deleted with that page (C1 S7);
// the same figures are now read where they are published: Forecast's savings funding publication.
// test/test-savings-dated-balance-item-liability.js asserts the same worlds with the same expected figures.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const H = require('../acceptance/harness');

function refundWorld(state) {
  const w = H.baseWorld();
  const reserve = w.accounts.find(a => a.id === 'savings');
  reserve.value = 1000;
  reserve.balanceDate = '2026-10-10';
  w.savingsPool = {};
  w.commitments = [
    { id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 500, confidence: 'confirmed', sinkingFund: false },
    { id: 'gift', label: 'Invented gift', date: '2026-12-10', amount: 600, confidence: 'confirmed', sinkingFund: true },
  ];
  w.tags = [{ id: 201, name: 'invented-trip-tag' }];
  w.links = [{ tagId: 201, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20',
    effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  const linked = { category: 'Trip', account: 'savings', payee: 'Invented store', tagIds: [201] };
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a' }),
    H.lm({ ...linked, date: '2026-10-12', amount: 500 }),
  ];
  if (state !== 'absent') {
    const refund = H.lm({ ...linked, date: '2026-10-13', amount: -200, pending: state === 'pending' });
    if (state === 'unknown') delete refund.is_pending;
    w.transactions.push(refund);
  }
  return w;
}

function proveSavingsRefundPosting() {
  // A dated 1,000 less a later 500 purchase leaves 500. After the 200 refund
  // settles, 700 is available, limited to the separate goal's 600 target.
  for (const [state, saved] of [['absent', 500], ['pending', 500], ['posted', 600]]) {
    const { data, error } = H.dataOf(refundWorld(state));
    assert.equal(error, null);
    const asOf = F.budgetAsOf(data);
    const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
    const publication = F.savingsFundingPublication(advice.savingsFunding, { asOf, advice });
    const gift = publication.rows.find(row => row.key === 'commitment:gift');
    assert.ok(gift, state + ': Forecast publishes the separate goal');
    assert.equal(gift.saved, saved, state + ': Saved, as published');
  }
}

module.exports = { refundWorld, proveSavingsRefundPosting };

if (require.main === module) proveSavingsRefundPosting();
