'use strict';

// One 100 transfer. The source reading before the debit and the destination
// reading after the credit both contain the same money.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const fixture = require('../fixtures/savings-transfer-cutoffs');

function read(mode) {
  const { plan, asOf, opts } = fixture(mode);
  const advice = F.recommend(plan, asOf, { ...opts, debts: [] });
  const views = ['current', 'next'].map(role => advice.payPeriodViews.find(row => row.timelineRole === role).stackSummary.savings);
  return { views, funding: advice.savingsFunding };
}

function proveOnePotTransferCutoffs() {
  for (const mode of ['double-count', 'opposite-direction']) {
    const { views, funding } = read(mode);
    assert.equal(funding.stock.reportedStock.amount, 200, 'preserve the two sources as reported');
    assert.equal(funding.goalAllocation.status, 'unavailable');
    for (const view of views) {
      assert.deepEqual([view.totals.balance, view.totals.saved, view.totals.unallocated], [null, null, null]);
      assert.ok(view.items.length && view.items.every(row => row.saved === null));
    }
  }
  for (const [mode, balance] of [['both-before', 100], ['both-after', 100], ['unrelated-mixed', 119], ['zero', 0]]) {
    for (const view of read(mode).views) {
      assert.deepEqual([view.totals.balance, view.totals.saved, view.totals.unallocated], [balance, balance, 0]);
    }
  }
}

module.exports = { proveOnePotTransferCutoffs };
