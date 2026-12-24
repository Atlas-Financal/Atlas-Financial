'use strict';

// Amendment 3.3, decision 4: "no spending permission, transfer or sweep amount ... from unidentified evidence." While a credit into Bills
// is not identified, no pay period names a card to pay extra, sweeps cash, offers cash to Savings or schedules a goal contribution.
// Surplus stays (decision 1). When the credit is named, the amounts return.
// Invented household with the plan's extra-debt rule on (highest interest first): Bills 500, pay 1,000, budget 150, one card owing 400 plus
// an 80 purchase, its 25 minimum due, and two planned costs, 120 on October 10 and 300 on November 20. By hand:
//   Surplus, every period: 1,000 - 150 = 850. The 80 purchase covers the 25 minimum (Amendment 3.8) and sits inside the budget.
//   Extra debt, this period: 480 owed - 25 already held for the minimum = 455. Each later period: 480. Both fit inside 850.
//   Available for Savings now: 500 - 25 - 150 = 325. With a named 80 credit: 405.
//   Goal contributions: 120 on October 2 and 300 on November 13, the last paydays before each cost.
const assert = require('node:assert/strict');
const { loadWithInventedIdentity } = require('../lib/invented-identity');
const F = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const Assistant = require('../../scripts/assistant-packet');
const Operating = require('../../scripts/operating-answer');
const aggregate = loadWithInventedIdentity('card-coverage-aggregate-world');
const { withSimulatorCardEvidence } = require('../lib/invented-card-evidence');

const extraDebtOn = x => {
  x.data.plan.nextDollar = { policy: 'true-surplus-highest-interest', provenance: 'owner-stated' };
  x.data.debts[0].rate = 19.9;
};
function read(rows) {
  const input = aggregate.world([['card', 80, null, 'purchase'], ...rows], { reserveSavings: true, savingsOpening: 800, edit(x) {
    const { plan } = x.data;
    extraDebtOn(x);
    plan.savingsPoolObservation.accounts[0].value = 800;
    plan.commitments.push({ id: 'invented-desk', label: 'Invented desk', date: '2026-10-10', amount: 120, confidence: 'confirmed' },
      { id: 'invented-trip', label: 'Invented trip', date: '2026-11-20', amount: 300, confidence: 'confirmed' });
  } });
  const { data } = Live.fromObservation(input);
  withSimulatorCardEvidence(data, F);
  const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  return { data, advice, periods: advice.payPeriodViews.filter(view => view.role !== 'lookback') };
}
const instructions = ({ advice, periods }) => ({
  extraDebt: periods.slice(0, 3).map(view => [view.extraDebt.status, view.extraDebt.allocated, view.extraDebt.target && view.extraDebt.target.id]),
  forSavings: [advice.savingsFunding.period.status, advice.savingsFunding.period.availableNow],
  contributions: advice.planSpendPaydayFunding.costs.map(cost => cost.nextContribution && [cost.nextContribution.payday, cost.nextContribution.amount]),
});
const goals = [['2026-10-02', 120], ['2026-11-13', 300]];
const live = forSavings => ({ extraDebt: [['ready', 455, 'travelvisa'], ['ready', 480, 'travelvisa'], ['ready', 480, 'travelvisa']],
  forSavings: ['ready', forSavings], contributions: goals });

// The plan verdict and the year ahead are not claimed. Essentials left stays: the credit is not in it. By hand, in the first household:
//   Essentials left: groceries 150 - the 80 purchase = 70, exact, with or without the credit.
//   Year ahead at 75 a week. September 20 to October 1 is 12 of 14 days: 500 - 25 - 150 x 12 / 14 (128.57) = 346.43.
//   Next period: + 1,000 - 150 - 120 = 1,076.43. The one after: + 1,000 - 150 = 1,926.43. A named 80 credit adds 80 to each.
function proveNoPlanVerdict() {
  const verdicts = rows => {
    const { data, advice } = read(rows), day = F.budgetAsOf(data);
    const { forecast } = Assistant.buildPacket({ data, periods: { periods: [], categories: [] }, questionsMarkdown: '' }), action = forecast.currentPeriodAction;
    const year = F.baselineTrajectory(data.plan, data.debts, day, { ...F.budgetTrajectoryInputs(data, advice, {}), weeklyVariable: 75 });
    return { holds: advice.holds, assistantHolds: forecast.recommendation.holds, assistantVerdict: forecast.recommendation.status || 'given',
      essentialsLeft: action.essentialRemaining, claims: [action.remainingClaim, action.categoryRemainingClaim], bills: action.bills.map(bill => bill.planned),
      yearAhead: year.status, yearReason: year.reason, cash: (year.payPeriods || []).slice(0, 3).map(period => period.cash.amount) };
  };
  const given = cash => ({ holds: true, assistantHolds: true, assistantVerdict: 'given', essentialsLeft: 70, claims: ['precise', 'precise'], bills: [25],
    yearAhead: 'ready', yearReason: undefined, cash });
  assert.deepEqual(verdicts([]), given([346.43, 1076.43, 1926.43]), 'nothing unknown: the figures by hand');
  assert.deepEqual(verdicts([['bills', -80, null, 'cash', { category_name: 'Reimbursement', payee: 'Invented reimbursement' }]]),
    given([426.43, 1156.43, 2006.43]), 'the credit is named: all of them return');
  assert.deepEqual(verdicts([['bills', -80, null, 'cash']]), { holds: null, assistantHolds: undefined, assistantVerdict: 'unavailable',
    essentialsLeft: 70, claims: ['precise', 'precise'], bills: [25], yearAhead: 'unavailable',
    yearReason: 'A credit into Bills is not identified yet.', cash: [] },
  'the unknown credit: no verdict and no year ahead; essentials left and the bill stay');
}

function proveUnknownBillsCreditMovesNoMoney() {
  proveNoPlanVerdict();
  proveNoCashIsCarried();
  const unknownCredit = ['bills', -80, null, 'cash'];
  assert.deepEqual(instructions(read([])), live(325), 'nothing unknown: the amounts by hand');
  assert.deepEqual(instructions(read([['bills', -80, null, 'cash', { category_name: 'Reimbursement', payee: 'Invented reimbursement' }]])),
    live(405), 'the credit is named: the amounts return');

  for (const [name, rows, first, costs] of [['the unknown credit', [unknownCredit], 850, 2],
    // The unnamed 60 comes off this period once: 850 - 60. Its own older hold lists no planned costs at all.
    ['the unknown credit beside an unnamed 60 debit', [unknownCredit, ['bills', 60, null, 'cash']], 790, 0]]) {
    const result = read(rows), { data, advice, periods } = result;
    assert(periods.length > 3, name + ': several later periods are read');
    assert.equal(advice.cardPurchaseCoverage.unidentifiedReturn, true, name + ': the credit is unidentified');
    assert.deepEqual(periods.map(view => view.stackSummary.surplus.amount), periods.map((view, i) => i ? 850 : first), name + ': Surplus stays in every period');
    for (const view of periods) {
      const at = name + ', ' + view.start + ': ';
      assert.deepEqual([view.extraDebt.status, view.extraDebt.allocated, view.extraDebt.target], ['unavailable', null, null], at + 'no extra debt and no card to pay');
      assert.deepEqual([view.afterDebtRepayment, view.afterBigPurchases, view.projectedEnding], [null, null, null], at + 'nothing built on the extra debt');
      assert.equal(view.paydaySweep, null, at + 'no sweep');
      if (view.role === 'future') assert.equal(view.opening, null, at + 'no cash is carried in');
    }
    const { period, lenses, schedule } = advice.savingsFunding;
    assert.deepEqual([period.status, period.availableNow, period.remainingEntitlement, period.proposal, period.unassigned],
      ['unavailable', null, null, null, null], name + ': nothing is offered to Savings');
    assert(lenses.every(lens => lens.proposal === null && lens.remaining === null), name + ': no Savings proposal by either measure');
    for (const plan of [advice.planSpendPaydayFunding, schedule]) {
      assert.equal(plan.costs.length, costs, name + ': the planned costs listed');
      assert(plan.costs.every(cost => cost.nextContribution === null && cost.contributions.length === 0), name + ': no goal contribution is scheduled');
    }
    // The older projection of transfers into Savings, for a plan without a saving order.
    const older = structuredClone(data.plan);
    delete older.savingsEarmarks.allocationPolicy;
    const timeline = F.savingsFundingTimeline(older, data.debts, F.budgetAsOf(data), F.budgetRecommendInputs(data));
    assert.deepEqual([timeline.status, timeline.reason], ['unavailable', advice.cardPurchaseCoverage.estimateReason], name + ': the credit withholds the projected transfers');
    const packet = Assistant.buildPacket({ data, periods: null, questionsMarkdown: '' }), operating = Operating.fromRefreshedState(data, {});
    assert.deepEqual([advice.paydayAllocation.extraDebt.allocated, operating.extraDebtAllocation.allocated, operating.extraDebtAllocation.target],
      [null, null, null], name + ': the payday plan and the operating answer name none either');
    assert.equal(packet.current.spendableHouseholdCash.value, null, name + ': the assistant states no spendable cash');
  }
}

// The same household without Savings, owing 800 more, read without dated card balances: here the later openings come from the cash close
// itself. This period is 850 like the others: 825 stood here as a temporary figure until the change for Amendment 3.8 (the 80 purchase
// covers the 25 minimum and sits inside the budget).
function proveNoCashIsCarried() {
  const run = rows => aggregate.run(aggregate.world([['card', 80, null, 'purchase'], ...rows],
    { edit(x) { extraDebtOn(x); x.data.debts[0].balance += 800; x.payload.accounts[3].balance += 800; } })).advice.payPeriodViews.filter(view => view.role !== 'lookback').slice(0, 3);
  const read3 = views => ({ surplus: views.map(view => view.stackSummary.surplus.amount), extraDebt: views.map(view => view.extraDebt.allocated),
    opening: views.slice(1).map(view => view.opening), sweep: views.slice(1).map(view => view.paydaySweep) });
  // Close 500 + 1,000 - 150 = 1,350 opens the next period, which sweeps 1,350 + 1,000 - 150 = 2,200; the one after sweeps 850.
  assert.deepEqual(read3(run([])), { surplus: [850, 850, 850], extraDebt: [850, 850, 850], opening: [1350, 0], sweep: [2200, 850] }, 'without the credit');
  assert.deepEqual(read3(run([['bills', -80, null, 'cash']])), { surplus: [850, 850, 850], extraDebt: [null, null, null], opening: [null, null], sweep: [null, null] },
    'with the unknown credit: Surplus alone stays');
}

module.exports = { proveUnknownBillsCreditMovesNoMoney };
if (require.main === module) { proveUnknownBillsCreditMovesNoMoney(); console.log('PASS unknown Bills credit moves no money'); }
