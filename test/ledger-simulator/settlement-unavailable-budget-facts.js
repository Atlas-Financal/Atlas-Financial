'use strict';

const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const { fixture } = require('../fixtures/savings-daily-allocation-contract');

function proveSettlementUnavailableBudgetFacts() {
  const x = fixture();
  x.plan.opening.priorAsOf = '2026-10-02';
  x.plan.budget.categories[0].targetEffectiveFrom = '2026-10-02';
  const packet = x.opts.currentPeriodActuals;
  // The qualified credit posts one day after the scheduled occurrence.
  Object.assign(packet.representedActuals[0], { actual: -199, postedOn: '2026-10-03' });
  Object.assign(packet.transactions[0], { amount: -199, date: '2026-10-03' });
  const data = { plan: x.plan, debts: [], meta: { asOf: x.asOf }, liveOverlay: {
    applied: true, effectiveAsOf: x.asOf, currentPeriodActuals: packet,
  } };
  const hold = { kind: 'unavailable', reason: 'pin-unavailable' };
  const disclose = () => Forecast.budgetSettlementIndependentFacts(data, hold);
  const baseline = disclose();
  assert.deepEqual(Object.keys(baseline).sort(), ['categories', 'end', 'receipts', 'start']);
  assert.deepEqual(baseline.receipts.map(r => [r.postedOn, r.amount]), [['2026-10-03', 199]]);
  assert.deepEqual(baseline.categories.map(row => [row.spent, row.planned]), [[20, 80]]);
  assert.equal(baseline.categories[0].transactions[0].amount, 20);

  // Keep the scheduled receipt and the represented amount, but take away
  // its only posted evidence. It is not disclosed even though the opening
  // and scheduled income can still look as though it arrived.
  packet.transactions[0].pending = true;
  assert.deepEqual(disclose().receipts, []);
  delete x.plan.budget.categories[0].targetEffectiveFrom;
  assert.equal(disclose().categories[0].planned, null);
  assert.equal(disclose().categories[0].spent, 20);

  x.plan.budget.categories[0].targetEffectiveFrom = '2026-10-02';
  const purchase = packet.transactions[1];
  Object.assign(purchase, { pending: true, pendingAmountEstimated: true });
  const heldCategory = disclose().categories[0];
  assert.equal(heldCategory.spent, null, 'pending estimate cannot be published as settled Spent or zero');
  assert.deepEqual(heldCategory.transactions, []);
  assert.equal(heldCategory.planned, 80, 'the independently dated eligible target still shows');

  packet.coverageThrough = '2026-10-03';
  assert.equal(disclose(), null, 'a separate coverage hold stays closed, not a false zero');
}

module.exports = { proveSettlementUnavailableBudgetFacts };
