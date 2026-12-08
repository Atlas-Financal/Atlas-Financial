'use strict';
/* Forecast's 2027 payroll estimate stays estimated, and confirmed or observed
 * payroll never reads as estimated.
 *
 * The old Budget page's timeline, waterfall and income markup for these rows
 * retired with that page. What stays is the Forecast publication they printed:
 * the January 2027 Dale payroll row is an estimate at the planning-regime
 * amount, while the current and December 2026 rows and a settled January
 * payroll keep their own status and amount. Amounts are the synthetic
 * regime's own figures. No live household cents.
 *
 * `node test/test-budget-estimated-payroll-label.js`
 */
const F = require('../public/forecast.js');
const { expected2027Payroll } = require('./lib/federal-payroll-2027-oracle');

let failures = 0;
const ok = (condition, label, detail = '') => {
  if (!condition) failures++;
  console.log(`  ${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const near = (a, b, eps = 0.005) => Math.abs(Number(a) - Number(b)) <= eps;

const ANCHOR = '2026-08-14';
const AS_OF = '2026-10-09';
const DALE = 4000;
const DALE_2027 = expected2027Payroll(F, timelinePlan(AS_OF)).regular;
const OBSERVED = 4100;

function timelinePlan(asOf) {
  return {
    defaults: { targetBuffer: 500 },
    windowDays: 91,
    startingCash: {
      breakdown: [{
        id: 'chequing-a', label: 'BILLS ACCOUNT', value: 2000, class: 'spendable',
      }, { id: 'chequing-b', value: 0 }],
    },
    opening: { asOf },
    nextDollar: { policy: 'true-surplus-highest-interest', provenance: 'owner-stated' },
    income: [
      {
        id: 'payroll', label: 'Payroll — Seaspan', frequency: 'biweekly',
        anchor: ANCHOR, amount: DALE, confidence: 'confirmed',
      },
      {
        id: 'amandaSalary15', label: 'Amanda salary — 15th', frequency: 'monthly',
        day: 15, amount: 2000, confidence: 'confirmed',
      },
      {
        id: 'childBenefit', label: 'Child benefit', frequency: 'monthly',
        day: 20, amount: 500, confidence: 'confirmed',
      },
    ],
    bills: [
      {
        id: 'mortgage', label: 'Mortgage', amount: 1600,
        frequency: 'monthly', day: 1, confidence: 'confirmed',
        payingAccount: 'chequing-a',
      },
    ],
    obligations: [],
    commitments: [],
    budget: {
      categories: [
        { id: 'groceries', label: 'Groceries', plannedWeekly: 100 },
      ],
    },
    payrollPlanningAssumptions: {
      salaryRaiseFactor: 1.04,
      bonusRate: 0.18,
      authorizedThroughYear: 2027,
    },
  };
}

function recommend(plan, asOf, opts) {
  return F.recommend(plan, asOf || AS_OF, Object.assign({
    targetBuffer: 500,
    debts: [],
  }, opts || {}));
}

function incomeOn(period, id, date) {
  return ((period && period.income) || []).filter(row => row && row.id === id && (!date || row.date === date));
}

console.log('=== Forecast 2027 payroll stays an estimate ===');
{
  const plan = timelinePlan(AS_OF);
  const advice = recommend(plan);
  const period = (advice.payPeriodViews || []).find(row => row && row.id === 'future:2027-01-01');
  const dale = incomeOn(period, 'payroll', '2027-01-01')[0];
  ok(!!period && period.timelineRole === 'future' && period.start === '2027-01-01',
    'Forecast publishes future:2027-01-01');
  ok(dale && dale.status === 'estimated' && dale.settlement === 'estimated'
      && dale.confidence === 'estimated' && dale.incomeRegime === '2027-estimated'
      && near(dale.amount, DALE_2027) && dale.amount !== DALE,
    'Forecast January payroll stays estimated and matches the independent worksheet',
    dale && [dale.status, dale.settlement, dale.confidence, dale.incomeRegime, dale.amount].join(' '));
}

console.log('\n=== confirmed and observed payroll stay unmarked ===');
{
  const plan = timelinePlan(AS_OF);
  const advice = recommend(plan);
  const current = (advice.payPeriodViews || []).find(row => row && row.timelineRole === 'current');
  const currentDale = incomeOn(current, 'payroll', '2026-10-09')[0];
  const december = (advice.payPeriodViews || []).find(row => row && row.id === 'future:2026-12-18');
  const decemberDale = incomeOn(december, 'payroll', '2026-12-18')[0];
  ok(currentDale && !currentDale.incomeRegime && currentDale.status !== 'estimated'
      && near(currentDale.amount, DALE),
    'current 2026 Dale payroll is the confirmed fixture, not the 2027 estimate',
    currentDale && [currentDale.status, currentDale.confidence, currentDale.amount].join(' '));
  ok(decemberDale && !decemberDale.incomeRegime && decemberDale.status !== 'estimated'
      && decemberDale.settlement !== 'estimated' && near(decemberDale.amount, DALE),
    'December 2026 projected Dale payroll stays the confirmed fixture',
    decemberDale && [decemberDale.status, decemberDale.settlement, decemberDale.amount].join(' '));

  const observedPlan = timelinePlan('2027-01-01');
  observedPlan.startingCash.breakdown[0].value = OBSERVED;
  observedPlan.opening.representedEvents = [{ id: 'payroll', date: '2027-01-01' }];
  const observed = recommend(observedPlan, '2027-01-01', {
    representedEvents: [{ id: 'payroll', date: '2027-01-01' }],
    currentPeriodActuals: {
      schema: 'atlas-current-period-actuals/v1',
      observationAsOf: '2027-01-01',
      coverageStart: '2027-01-01',
      coverageThrough: '2027-01-01',
      pendingCoverage: 'complete',
      transactions: [],
      representedActuals: [{ id: 'payroll', date: '2027-01-01', actual: OBSERVED }],
    },
  });
  const observedPeriod = (observed.payPeriodViews || []).find(row => row && row.timelineRole === 'current');
  const observedDale = incomeOn(observedPeriod, 'payroll', '2027-01-01')[0];
  ok(observedDale && near(observedDale.amount, OBSERVED)
      && observedDale.amount !== DALE_2027
      && !observedDale.incomeRegime
      && observedDale.status !== 'estimated'
      && observedDale.settlement !== 'estimated',
    'settlement evidence supersedes the estimate on the Forecast row',
    observedDale && [observedDale.status, observedDale.settlement, observedDale.confidence, observedDale.incomeRegime, observedDale.amount].join(' '));
}

if (failures) {
  console.error(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
