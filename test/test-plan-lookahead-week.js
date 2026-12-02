'use strict';
/* Forecast's next-pay-period and weekly figures on an invented plan. */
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
const MONTH_DAYS = 365.25 / 12;

const PAYDAY = '2026-08-28';
const AS_OF = '2026-08-29';
const NEXT_PAYDAY = '2026-09-11';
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
    windowDays: 91,
    startingCash: { amount: 4000 },
    nextDollar: {
      policy: 'true-surplus-highest-interest',
      provenance: 'owner-stated',
    },
    opening: {
      asOf: AS_OF,
      priorAsOf: '2026-08-19',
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

function roundCent(n) {
  return Math.round(Number(n) * 100) / 100;
}

const plan = syntheticPlan();
const advice = F.recommend(plan, AS_OF, { targetBuffer: 0, debts });

console.log('=== 1. next pay period is Forecast\'s next payday, not a hardcoded date ===');
{
  const next = advice.nextPeriodView;
  const action = advice.currentPeriodAction;
  ok(next && action && next.periodStart === action.nextPayday,
    'next-period start copies currentPeriodAction.nextPayday');
  ok(next.periodStart === NEXT_PAYDAY,
    'biweekly Seaspan from 14 Aug lands the next payday on 11 Sep');
  ok(next.periodEnd && next.periodEnd > next.periodStart,
    'next-period end is the day before the payday after that');
  ok(next.billsHeading === 'Bills this pay period'
      && next.extraLabel === 'Extra this payday',
    'next-period copy stays kitchen-counter pay-period language');
}

console.log('\n=== 2. next-period Current Balance is walk leftover plus that payday\'s income ===');
{
  const next = advice.nextPeriodView;
  const sim = advice.sim;
  const idx = (sim.daily || []).findIndex(d => d.date === next.periodStart);
  const opening = idx > 0 ? sim.daily[idx - 1].balance : null;
  const independent = roundCent(opening + PAYROLL);
  ok(opening != null && near(next.currentBalance, independent),
    'Current Balance is previous close plus Seaspan income',
    `view ${next.currentBalance} vs ${independent}`);
  const events = F.expandEvents(plan, next.periodStart, next.periodEnd);
  let unpaid = 0;
  for (const e of events) {
    if (!e || e.date < next.periodStart || e.date > next.periodEnd) continue;
    if (e.kind !== 'obligation' && e.kind !== 'bill' && e.kind !== 'commitment') continue;
    if (!(e.amount < 0)) continue;
    unpaid += -e.amount;
  }
  unpaid = roundCent(unpaid);
  const days = F.diffDays(next.periodStart, next.periodEnd) + 1;
  const scale = days / MONTH_DAYS;
  const budget = roundCent([GROCERIES, FUEL, PETS, EATING]
    .map(m => roundCent(m * scale))
    .reduce((s, n) => s + n, 0));
  const afterBills = roundCent(independent - unpaid);
  const afterBudget = roundCent(afterBills - budget);
  ok(near(next.afterBills, afterBills),
    'after bills is opening minus that period\'s unpaid joint-cash bills');
  ok(near(next.afterHouseholdBudget, afterBudget),
    'after household budget uses owner targets scaled to that period');
  ok(near(next.afterDebtRepayment, afterBudget)
      && near(next.afterBigPurchases, afterBudget)
      && next.firstCard && near(next.firstCard.extraThisPayday, 0),
    'extra and set-aside stay $0 on the lookahead (this payday\'s surplus, not a second waterfall)');
}

console.log('\n=== 3. next-period bills are that span only; no invented payees ===');
{
  const ids = (advice.nextPeriodView.bills || []).map(r => r.id);
  ok(ids.includes('payroll') && ids.includes('mortgage') && ids.includes('fit4less'),
    'next payday income, mortgage, and gym are on the list');
  ok(ids.includes('childBenefit'),
    '20 Sep child benefit falls inside the next period');
  ok(!ids.includes('tdfees') && !ids.includes('travel')
      && !ids.includes('bcaa-aug15-outstanding') && !ids.includes('camp'),
    'later-month fees, Travel Visa min, prior once stub, and October camp stay off');
}

console.log('\n=== 4. week views come from the Forecast walk ===');
{
  const weeks = advice.weekViews || [];
  const simWeeks = (advice.sim && advice.sim.weeks) || [];
  ok(weeks.length === simWeeks.length && weeks.length > 1,
    'one published week view per simulated week');
  ok(weeks.every((row, i) => row.periodStart === simWeeks[i].start
      && row.periodEnd === simWeeks[i].end
      && near(row.currentBalance, simWeeks[i].opening)),
    'week Current Balance is that week\'s simulated opening');
  const paydayWeek = weeks.find(row =>
    row.periodStart <= NEXT_PAYDAY && row.periodEnd >= NEXT_PAYDAY);
  ok(paydayWeek && (paydayWeek.bills || []).some(r => r.id === 'payroll'),
    'the week that contains 11 Sep publishes that week\'s Seaspan pay');
  const planSrc = read('public/plan.js');
  const pick = /function selectedPlanView\([\s\S]*?\n\}/.exec(planSrc);
  ok(pick && /advice\.weekViews/.test(pick[0]) && /advice\.nextPeriodView/.test(pick[0])
      && !/Forecast\./.test(pick[0]),
    'the picker selects a Forecast-published view; it does not compute one');
}

console.log('\n=== 5. page still does not subtract leftover ===');
{
  const planSrc = read('public/plan.js');
  const fn = liveBudgetComposerSource(planSrc);
  const content = /function budgetPayPeriodContentHtml\([\s\S]*?\n\}/.exec(planSrc);
  ok(fn && !/\bForecast\.[A-Za-z]+\s*\(/.test(fn[0]),
    'the live Budget composer calls no Forecast function');
  ok(fn && !/view\.currentBalance\s*-|afterBills\s*-|allocatedObligations/.test(fn[0]),
    'the payday sheet does not subtract leftover');
  ok(content && /ctx\.planView \|\| advice\.defaultView/.test(content[0]),
    'the sheet prints the selected Forecast view');
}

if (failures) {
  console.error(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
