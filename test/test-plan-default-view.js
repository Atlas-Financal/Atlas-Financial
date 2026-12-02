'use strict';
/* Forecast's running leftover, current-period bill and Budget membership,
 * revolving repayment order and future purchases, using invented inputs.
 */
const { liveBudgetComposerSource } = require('./lib/budget-page-harness');
const fs = require('fs');
const path = require('path');
const F = require('../public/forecast.js');
const { sourceText } = require('./test-source-text');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const near = (a, b, eps = 0.005) => Math.abs(Number(a) - Number(b)) <= eps;
const read = file => sourceText(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));

const PAYDAY = '2026-08-28';
const AS_OF = '2026-08-29';
const PAYROLL = 1111.11;
const MORTGAGE = 1234.56;
const FIT = 13.13;
const CHILD = 77.77;
const BCAA = 55.55;
const TRAVEL = 18.18;
const FEES = 44.44;
const GROCERIES = 200;
const FUEL = 80;
const PETS = 40;
const EATING = 90;

function syntheticPlan() {
  return {
    defaults: { targetBuffer: 0 },
    startingCash: { amount: 4000 },
    nextDollar: {
      policy: 'true-surplus-highest-interest',
      provenance: 'owner-stated',
    },
    opening: {
      asOf: AS_OF,
      priorAsOf: '2026-08-19',
      paydaySnapshot: {
        periodStart: PAYDAY,
        asOf: PAYDAY,
        opening: 4000,
      },
      representedEvents: [
        { id: 'payroll', date: PAYDAY },
        { id: 'mortgage', date: PAYDAY },
        { id: 'fit4less', date: PAYDAY },
        { id: 'childBenefit', date: '2026-08-20' },
        { id: 'bcaa-aug15-outstanding', date: '2026-08-16' },
      ],
    },
    income: [
      {
        id: 'payroll', label: 'Payroll — Seaspan', frequency: 'biweekly',
        anchor: '2026-08-14', amount: PAYROLL, confidence: 'confirmed',
      },
      {
        id: 'childBenefit', label: 'Canada child benefit', frequency: 'monthly',
        day: 20, amount: CHILD, confidence: 'confirmed',
      },
    ],
    obligations: [
      {
        id: 'mortgage', label: 'Mortgage', frequency: 'biweekly',
        anchor: '2026-08-14', amount: MORTGAGE, confidence: 'confirmed',
        debtId: 'mortgage', effect: 'payment',
      },
      {
        id: 'travel', label: 'Travel Visa minimum', frequency: 'monthly',
        day: 26, amount: TRAVEL, confidence: 'confirmed',
        debtId: 'travelvisa', effect: 'payment',
      },
    ],
    bills: [
      {
        id: 'fit4less', label: 'Fit4Less membership', frequency: 'biweekly',
        anchor: '2026-08-14', amount: FIT, confidence: 'confirmed',
      },
      {
        id: 'tdfees', label: 'TD account fees (two accounts)', frequency: 'monthly',
        day: 30, amount: FEES, confidence: 'confirmed',
      },
      {
        id: 'bcaa-aug15-outstanding',
        label: 'BCAA insurance — 15 August posting unknown',
        frequency: 'once', date: '2026-08-16', amount: BCAA, confidence: 'confirmed',
      },
    ],
    commitments: [
      {
        id: 'camp', label: 'Synthetic camp', date: '2026-10-01',
        amount: 500, flexibility: 'required', confidence: 'confirmed',
      },
    ],
    budget: {
      categories: [
        { id: 'groceries', label: 'Groceries', class: 'essential', plannedMonthly: GROCERIES, ownerLine: 'Groceries' },
        { id: 'fuel', label: 'Fuel & transport', class: 'essential', plannedMonthly: FUEL, ownerLine: 'Transportation / Gas' },
        { id: 'pets', label: 'Pets', class: 'essential', plannedMonthly: PETS, ownerLine: 'Dog food' },
        { id: 'restaurants', label: 'Dining out & takeaway', class: 'discretionary', plannedMonthly: EATING, ownerLine: 'Restaurants / Takeout' },
      ],
    },
  };
}

const debts = [
  {
    id: 'cashback', label: 'Synthetic high card', secured: false,
    structure: 'Revolving — test', balance: 400, rate: 26.99, payment: 20, pending: 0,
  },
  {
    id: 'mbna', label: 'Synthetic other card', secured: false,
    structure: 'Revolving — test', balance: 200, rate: 21.74, payment: 15, pending: 0,
  },
  {
    id: 'heloc', label: 'HELOC', secured: true,
    structure: 'Interest-only revolving — never amortises', balance: 1000, rate: 4.9, payment: 0, pending: 0,
  },
  {
    id: 'mortgage', label: 'Mortgage', secured: true,
    structure: 'Amortising', balance: 5000, rate: 3.64, payment: 1600, pending: 0,
  },
];


console.log('=== 1. Forecast-owned running leftover identity ===');
{
  const plan = syntheticPlan();
  const advice = F.recommend(plan, AS_OF, { targetBuffer: 0, debts });
  const alloc = advice.paydayAllocation;
  const view = advice.defaultView;
  const futureTaken = (alloc.futureCosts || [])
    .reduce((s, r) => s + (Number(r.allocated) || 0), 0);
  const afterBills = Math.round((alloc.available - alloc.obligations.allocated) * 100) / 100;
  const afterBudget = Math.round((afterBills - alloc.essentials.allocated) * 100) / 100;
  const afterDebt = Math.round((afterBudget - alloc.extraDebt.allocated) * 100) / 100;
  const afterPurchases = Math.round((afterDebt - futureTaken) * 100) / 100;
  ok(view && alloc.runningLeftover, 'recommend publishes defaultView and runningLeftover');
  ok(near(view.currentBalance, alloc.available)
      && near(view.currentBalance, alloc.runningLeftover.currentBalance),
    'Current Balance copies paydayAllocation.available');
  ok(near(view.afterBills, afterBills)
      && near(view.afterHouseholdBudget, afterBudget)
      && near(view.afterDebtRepayment, afterDebt)
      && near(view.afterBigPurchases, afterPurchases),
    'running leftover after each displayed consume equals available minus those allocated amounts');
  ok(near(view.afterBills, alloc.runningLeftover.afterBills),
    'defaultView leftover is the paydayAllocation leftover, not a page total');
}

console.log('\n=== 3. bills this pay period: paid stay listed, history stays off ===');
{
  const plan = syntheticPlan();
  const advice = F.recommend(plan, AS_OF, { targetBuffer: 0, debts });
  const ids = (advice.defaultView.bills || []).map(r => r.id);
  ok(ids.includes('mortgage') && ids.includes('fit4less'),
    'paid mortgage and gym stay on the period-bill list');
  ok(ids.includes('tdfees') && !ids.includes('travel'),
    'still-due TD fees stay; Travel Visa day 26 is the previous payday cycle');
  ok(!ids.includes('childBenefit') && !ids.includes('bcaa-aug15-outstanding'),
    'income stays off the bills list; Aug 16 BCAA is the previous payday cycle');
}

console.log('\n=== 4. household budget prints existing owner targets only ===');
{
  const plan = syntheticPlan();
  const advice = F.recommend(plan, AS_OF, { targetBuffer: 0, debts });
  const budgetIds = (advice.defaultView.householdBudget || []).map(r => r.id).sort();
  ok(JSON.stringify(budgetIds) === JSON.stringify(['fuel', 'groceries', 'pets', 'restaurants']),
    'prints groceries, fuel, dog food, eating out');
  ok(!(advice.defaultView.householdBudget || []).some(r => /Dale|Amanda/i.test(r.label)),
    'does not invent Dale or Amanda spending rows');
}

console.log('\n=== 5. first card is revolving extra; HELOC stays off the card lists ===');
{
  const plan = syntheticPlan();
  const advice = F.recommend(plan, AS_OF, { targetBuffer: 0, debts });
  const view = advice.defaultView;
  ok(view.firstCard && view.firstCard.id === 'cashback',
    'first card is the highest-rate revolving card');
  ok(view.firstCard.extraThisPayday != null,
    'extra this payday is published even when it is $0');
  ok((view.otherCards || []).some(r => r.id === 'mbna')
      && !(view.otherCards || []).some(r => r.id === 'heloc' || r.id === 'mortgage'),
    'other cards include the remaining revolving card and omit HELOC/mortgage');
}

console.log('\n=== 6. big purchases print Forecast cost and $0 saved; page does not subtract ===');
{
  const plan = syntheticPlan();
  const advice = F.recommend(plan, AS_OF, { targetBuffer: 0, debts });
  const camp = (advice.defaultView.bigPurchases || []).find(r => r.id === 'camp');
  ok(camp && near(camp.cost, 500) && near(camp.savedSoFar, 0),
    'big purchase cost is Forecast need; saved so far is $0 when Forecast has no savings plan');
  const planSrc = read('public/plan.js');
  const fn = liveBudgetComposerSource(planSrc);
  ok(fn && !/\bForecast\.[A-Za-z]+\s*\(/.test(fn[0]),
    'the live Budget composer calls no Forecast function');
  ok(fn && !/view\.currentBalance\s*-|afterBills\s*-|allocatedObligations/.test(fn[0]),
    'the payday sheet does not subtract leftover');
}

if (failures) {
  console.error(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
