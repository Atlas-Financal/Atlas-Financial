'use strict';
/* Plan payday waterfall: Current Balance date is provider balance evidence,
 * not Atlas fetchedAt; Payday balance is displayed payday income,
 * before bills and household budget (L-002 / L-006). Opening cash is
 * not a term in that allocation waterfall.
 *
 * `node test/test-plan-payday-waterfall-balance.js`
 */
const fs = require('fs');
const path = require('path');
const F = require('../public/forecast.js');
const { recommendWithInventedCards } = require('./lib/invented-card-evidence');
const { sourceText } = require('./test-source-text');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const near = (a, b, eps = 0.005) => Math.abs(Number(a) - Number(b)) <= eps;
const roundCent = n => Math.round((Number(n) || 0) * 100) / 100;
const read = file => sourceText(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));

function grab(src, re, label) {
  const match = re.exec(src);
  if (!match) throw new Error('missing ' + label);
  return match[0];
}

const PAYDAY = '2026-09-11';
const OPENING_CASH = 1000;
const DALE = 2000;
const AMANDA = 1500;
const BILL = 80;
const GROCERIES = 450;

const debts = [
  {
    id: 'cashback', label: 'Synthetic card', secured: false,
    structure: 'Revolving — test', balance: 200, rate: 19.99, payment: 20, pending: 0,
  },
  {
    id: 'mortgage', label: 'Mortgage', secured: true,
    structure: 'Amortising', balance: 5000, rate: 3.64, payment: 1600, pending: 0,
  },
];

function paydayPlan() {
  return {
    defaults: { targetBuffer: 0 },
    startingCash: { amount: OPENING_CASH },
    nextDollar: {
      policy: 'true-surplus-highest-interest',
      provenance: 'owner-stated',
    },
    opening: { asOf: PAYDAY, representedEvents: [] },
    income: [
      {
        id: 'payroll', label: 'Dale income', frequency: 'biweekly',
        anchor: '2026-08-14', amount: DALE, confidence: 'confirmed',
      },
      {
        id: 'amandaPayday', label: 'Amanda income', frequency: 'once',
        date: PAYDAY, amount: AMANDA, confidence: 'confirmed',
      },
    ],
    bills: [
      {
        id: 'netflix', label: 'Netflix', frequency: 'once',
        date: '2026-09-12', amount: BILL, confidence: 'confirmed',
      },
    ],
    obligations: [],
    commitments: [],
    budget: {
      categories: [
        {
          id: 'groceries', label: 'Groceries', class: 'essential',
          plannedMonthly: GROCERIES, ownerLine: 'Groceries',
        },
        {
          id: 'household', label: 'Household', class: 'essential',
          plannedMonthly: 75, ownerLine: 'Household',
        },
        {
          id: 'pets', label: 'Pets', class: 'essential',
          plannedMonthly: 200, ownerLine: 'Dog food',
        },
      ],
    },
  };
}

function period(view, id) {
  return ((view && view.calendarPeriods) || []).find(p => p.id === id);
}

function incomeRow(p, id) {
  return ((p && p.income) || []).find(r => r && r.id === id) || null;
}

const stackSrc = read('public/stack-shell.js');
const { readForecastSource, readProviderObserveSources } = require('./lib/engine-source');
const forecastSrc = sourceText(readForecastSource());
const observeSrc = sourceText(readProviderObserveSources());

console.log('=== 1. Provider balance date and fetchedAt stay distinct ===');
{
  // The classic Current Balance note and glance (the provider observation date, never fetchedAt, no printed time) retired (C1 S4 B2, owner ruling: V1-only behaviour retires with no rebuild). The Stack page prints no cash balance date; see Q8 in docs/C1_TEST_DISPOSITIONS.md.
}

console.log('\n=== 2. No hardcoded Lunch Money hour and no browser-clock freshness ===');
{
  const dateFns = ['updatedInstant', 'lastUpdated'].map(name =>
    grab(stackSrc, new RegExp('  function ' + name + '\\([\\s\\S]*?\\n  \\}'), name)).join('\n');
  ok(!/3\s*a\.?m\.?/i.test(dateFns) && !/\b03:00\b/.test(dateFns)
      && !/refresh hour|Lunch Money.*hour|assumed.*update/i.test(dateFns),
    'Current Balance date helpers do not hardcode a Lunch Money refresh hour');
  ok(!/Date\.now/.test(dateFns)
      && !/new Date\(\s*\)/.test(dateFns),
    'the updated-note helper never uses the browser clock');
  // The time at the top is the reading's own; the bank's last successful sync stands there instead when it is of an earlier day.
  ok((dateFns.match(/fetchedAt/g) || []).length === 2
      && /scopedCardRefresh === true && overlay.applied === true[^]*?instant\(overlay.fetchedAt\)/.test(dateFns)
      && /if \(syncAt\) return readAt && dayOf\(readAt\) === dayOf\(syncAt\) \? readAt : syncAt;/.test(dateFns),
    'the fetch instant stands for an applied scoped card refresh, else only on the day of the bank\'s last successful sync');
  ok(!/3\s*a\.?m\.?|03:00/.test(observeSrc)
      || /updated_at|balance_as_of|genericAccountEvidenceInstant/.test(observeSrc),
    'provider-observe still dates cash from provider timestamps, not a clock hour');
}

console.log('\n=== 3. Current-period Payday balance = Dale + Amanda ===');
{
  const plan = paydayPlan();
  const advice = recommendWithInventedCards(F, plan, PAYDAY, { targetBuffer: 0, debts });
  const active = period(advice.defaultView, 'this-pay-period');
  const dale = incomeRow(active, 'payroll');
  const amanda = incomeRow(active, 'amandaPayday');
  const independentOpening = OPENING_CASH;
  const independentPayday = roundCent(DALE + AMANDA);
  ok(active && active.role === 'active' && active.start === PAYDAY,
    'This Pay Period is the Sep 11 payday window');
  ok(near(active.opening, independentOpening)
      && near(active.currentBalance, independentOpening)
      && near(active.opening, advice.paydayAllocation.opening),
    'current opening is posted cash, not opening plus modelled payday income');
  ok(dale && near(dale.amount, DALE) && dale.alreadyInCash !== true,
    'Dale payday income is printed and arriving');
  ok(amanda && near(amanda.amount, AMANDA) && amanda.alreadyInCash !== true,
    'Amanda payday income is printed and arriving');
  ok(near(active.incomeAdded, roundCent(DALE + AMANDA)),
    'incomeAdded independently equals Dale + Amanda');
  ok(near(active.available, independentPayday)
      && near(active.available, roundCent(dale.amount + amanda.amount))
      && near(active.available, active.incomeTotal),
    'Payday balance independently equals Dale + Amanda');
  ok(!near(active.available, independentOpening)
      && !near(active.available, roundCent(independentOpening + DALE + AMANDA)),
    'Payday balance is not the opening and does not add opening cash');
}

console.log('\n=== 4. Bills and Household Budget stay downstream ===');
{
  const plan = paydayPlan();
  const advice = recommendWithInventedCards(F, plan, PAYDAY, { targetBuffer: 0, debts });
  const active = period(advice.defaultView, 'this-pay-period');
  const afterPayday = roundCent(DALE + AMANDA);
  ok(near(active.remainingBills, BILL),
    'the Netflix bill is remaining in This Pay Period');
  ok(near(active.afterBills, roundCent(active.incomeTotal - BILL))
      && near(active.afterRemainingBills, active.afterBills)
      && !near(active.afterBills, roundCent(active.opening + active.incomeAdded - BILL)),
    'Balance after bills is displayed income minus assigned period bills, not opening plus income minus bills');
  ok(active.budgetHold != null && active.budgetHold > 0,
    'Household Budget still publishes a hold');
  ok(near(active.afterHouseholdBudget, roundCent(active.afterBills - active.budgetHold)),
    'Household Budget is subtracted after bills, not inside Payday balance');
  ok(near(active.available, afterPayday)
      && !near(active.available, active.afterRemainingBills)
      && !near(active.available, active.afterHouseholdBudget),
    'Payday balance excludes bills and household budget');
}

console.log('\n=== 5. Household-facing label and render-only page ===');
{
  const plan = paydayPlan();
  // SWITCH2 ruling 2026-12-18 (card evidence in setups): a next-period opening needs the household chequing balances dated and
  // known (Bills holds 1,000, Weekly 0: the same 1,000 as startingCash.amount), else the candidate withholds the opening and the
  // card coverage on Bills backing.
  plan.startingCash = { amount: OPENING_CASH, breakdown: [
    { id: 'chequing-a', label: 'Invented Bills', value: OPENING_CASH, evidenceDate: PAYDAY },
    { id: 'chequing-b', label: 'Invented Weekly', value: 0, evidenceDate: PAYDAY }] };
  const observedCash = { complete: true, asOf: PAYDAY, accounts: [
    { id: 'chequing-a', value: OPENING_CASH, evidenceDate: PAYDAY }, { id: 'chequing-b', value: 0, evidenceDate: PAYDAY }] };
  const advice = recommendWithInventedCards(F, plan, PAYDAY, { targetBuffer: 0, debts, observedCash });
  const active = period(advice.defaultView, 'this-pay-period');
  const next = period(advice.defaultView, 'next-pay-period');
  // The classic Income block's printed Payday balance and absent competing rows retired (C1 S4 B2); the Forecast figure is asserted in sections 3 and 4 and the Stack waterfall prints the published income total (test-stack-waterfall.js).
  // The classic Next Pay Period opening label and note retired (C1 S4 B2, V1-only wording); the Forecast opening below stays.
  const cashLeftover = roundCent(
    (Number(active.opening) || 0) + (Number(active.incomeAdded) || 0)
    - (Number(active.periodBillLoad) || 0) - (Number(active.budgetHold) || 0));
  // Structural check (kept): the next opening equals the active period's own terms. Both sides come from one engine
  // run, so a wrong term shared by the active period and the carry would mirror here; the HAND literals below pin it.
  ok(next && next.projected === true && next.role === 'future'
      && near(next.opening, cashLeftover)
      && (active.projectedEnding == null || !near(next.opening, active.projectedEnding)
        || near(cashLeftover, active.projectedEnding)),
    'next-period future opening remains the previous cash leftover, not Balance After Deductions');
  // HAND value, derived from the invented inputs and the rules (not read from the engine):
  //   window: Sep 11 Earner A payday to Sep 24, 14 days.
  //   opening cash   1,000.00   (Bills 1,000 + Weekly 0, dated Sep 11)
  //   income added   3,500.00   (Earner A 2,000 on Sep 11 + Earner B 1,500 once on Sep 11)
  //   bills            -80.00   (Netflix, once, Sep 12; the debts' card/mortgage payments are not plan bills)
  //   Household Budget hold, nothing spent so hold = planned (hold = max(planned, spent)); each category's
  //   plannedMonthly * 14 days / 30.4375 days (365.25 / 12), rounded to the cent per category:
  //     Groceries 450 * 14 / 30.4375 = 206.98   (6,300 / 30.4375 = 206.9815)
  //     Household  75 * 14 / 30.4375 =  34.50   (1,050 / 30.4375 =  34.4969)
  //     Pets      200 * 14 / 30.4375 =  91.99   (2,800 / 30.4375 =  91.9918)
  //                                   = 333.47
  //   next-period opening = 1,000 + 3,500 - 80 - 333.47 = 4,086.53
  const HAND_HOLD = 333.47;
  const HAND_NEXT_OPENING = 4086.53;
  ok(active && near(active.budgetHold, HAND_HOLD),
    'Household Budget hold is the hand-derived 333.47 (450 + 75 + 200 monthly over a 14-day window)',
    `hold=${active && active.budgetHold}`);
  ok(next && near(next.opening, HAND_NEXT_OPENING),
    'next-period future opening is the hand-derived 4,086.53 (1,000 + 3,500 - 80 - 333.47)',
    `next.opening=${next && next.opening}`);
}

console.log('\n=== 6. Fail-closed date and dated opening stay honest ===');
{
  // The classic fail-closed date notes (no provider date for an untrusted overlay or disagreeing cash dates; Updated as-of for a dated opening) retired (C1 S4 B2, owner ruling: V1-only behaviour retires with no rebuild). The Stack page prints no cash balance date; see Q8 in docs/C1_TEST_DISPOSITIONS.md.
}

if (failures) {
  console.log(`\nFAILED ${failures}`);
  process.exit(1);
}
console.log('\nAll payday-waterfall balance proofs passed.');
