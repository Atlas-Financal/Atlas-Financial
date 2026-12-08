'use strict';

const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const payrollLabel = require('../fixtures/budget-surface-data').canonical().plan.income[0].label;

const TODAY = '2027-01-15', FIRST_UNAUTHORIZED_PAYDAY = '2028-01-14';
function world(asOf, streamAmount) {
  return {
    opening: { asOf },
    startingCash: { breakdown: [{ id: 'chequing-a', value: 3000 }, { id: 'chequing-b', value: 0 }] },
    defaults: { targetBuffer: 200, extraDebtMonthly: 0, scenario: 'expected' },
    income: [{ id: 'payroll', label: payrollLabel, frequency: 'biweekly',
      anchor: '2026-12-04', amount: streamAmount, confidence: 'confirmed' }],
    bills: [{ id: 'rent', label: 'Invented rent', frequency: 'monthly', day: 5,
      amount: 2500, confidence: 'confirmed', payingAccount: 'chequing-a' }],
    commitments: [{ id: 'invented-outlay', label: 'Invented outlay', date: FIRST_UNAUTHORIZED_PAYDAY,
      amount: 45000, confidence: 'confirmed' }],
    budget: { categories: [] }, obligations: [],
    payrollPlanningAssumptions: { salaryRaiseFactor: 1, bonusRate: 0, authorizedThroughYear: 2027 },
  };
}

function provePayrollEstimateAuthorityEnd() {
  const extra = { kind: 'income', id: 'invented-gift', label: 'Invented gift',
    date: FIRST_UNAUTHORIZED_PAYDAY, amount: 217, confidence: 'estimated' };
  const compare = amount => {
    const plan = world(TODAY, amount);
    const advice = F.recommend(plan, TODAY, { debts: [], additionalIncomeEvents: [extra] });
    assert.ok(advice.knowledge.end >= FIRST_UNAUTHORIZED_PAYDAY, 'the full cash walk reaches the boundary');
    const walked = F.simulate(plan, TODAY, { ...advice.simOptions, viewStart: TODAY,
      viewDays: advice.knowledge.days, horizonDays: advice.knowledge.days });
    const payroll = walked.events.filter(e => e.kind === 'income' && e.id === 'payroll');
    assert.ok(payroll.some(e => e.date.startsWith('2027-') && e.confidence === 'estimated'));
    assert.ok(payroll.every(e => e.date < '2028-01-01'), 'the old stream never becomes payroll beyond the authority');
    assert.equal(walked.events.find(e => e.id === extra.id)?.amount, extra.amount, 'independent income is unchanged');
    return advice.weekly;
  };
  assert.ok(Object.is(compare(1000), compare(9000)), 'the obsolete stream cannot move the current recommendation');

  const plan = world(FIRST_UNAUTHORIZED_PAYDAY, 1000);
  const direct = F.paydayAllocation(plan, FIRST_UNAUTHORIZED_PAYDAY, { debts: [] });
  assert.equal(direct.todayIncome, null, 'an unmodeled payday leaves no guessed cash to allocate');
  plan.opening.representedEvents = [{ id: 'payroll', date: FIRST_UNAUTHORIZED_PAYDAY }];
  const alreadyPosted = F.paydayAllocation(plan, FIRST_UNAUTHORIZED_PAYDAY, { debts: [] });
  assert.equal(alreadyPosted.todayIncome, 0, 'posted opening income is not added a second time');
}

module.exports = { provePayrollEstimateAuthorityEnd };
if (require.main === module) {
  provePayrollEstimateAuthorityEnd();
  console.log('PASS payroll authority boundary');
}
