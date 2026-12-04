'use strict';
// The figures Forecast publishes for the Budget page, end to end: invented household -> real observation/overlay ->
// Forecast.recommend (the same call the Stack page makes) -> the published pay-period views. Expected figures are
// worked out here from the fixture's own inputs, independently of Forecast. A last section loads the real Stack page
// (loadStackPage) over the same household and reads back what its waterfall block prints.
//
// History: this suite once drove the previous Budget page's renderer and asserted its markup. That page was deleted
// (C1 S7); every figure, trust and withheld-state assertion was kept and now reads the Forecast-published field
// behind it. Assertions about that page's layout, classes or wording, and ones that corrupted a published field only
// to watch the old renderer react, went with it (the Stack block proofs, test/test-stack-*.js, own what a page prints
// for an unpublished value).
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const fx = require('./fixtures/budget-surface-data');
const { loadStackPage } = require('./lib/budget-page-harness');

let failures = 0;
function ok(cond, msg, detail) {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${msg}${!cond && detail ? `  — ${detail}` : ''}`);
  if (!cond) failures++;
}

// Independent expectations from the fixture header.
const EXPECT = {
  income: 2600 + 1450,
  bills: 1400 + 120 + 60 + 85,
  paid: 1400,
  remaining: 120 + 60 + 85,
  household: 450 + 160 + 120 + 22.99,
  available: 1215 + 160,
  billsAccount: 1215,
  floor: 300,
};
EXPECT.afterBills = EXPECT.income - EXPECT.bills;
EXPECT.final = Math.round((EXPECT.afterBills - EXPECT.household) * 100) / 100;
const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 1e-9;

// What the Stack page does with a served packet (public/stack-shell.js): default knobs, no settlement evidence.
const publish = served => F.recommend(served.plan, served.meta.asOf, F.budgetRecommendInputs(served, {}));
const periodAt = (advice, start) => advice.payPeriodViews.find(row => row.start === start);
const periodOf = (advice, role) => advice.payPeriodViews.find(row => row.timelineRole === role);
const CURRENT = '2026-08-14';
const HISTORY = '2026-07-31';
const published = (opts) => { const advice = publish(fx.served(opts)); return { advice, cur: periodAt(advice, CURRENT) }; };
const evidenceOf = (period, id) => ((period.budgetProgress.household.actual.evidence || []).find(row => row.id === id) || {});
const reconOf = (period, id) => (evidenceOf(period, id).recon || []).map(row => [row.displayedPayee, row.amount]);
const rowOf = (period, id) => period.householdBudget.find(row => row.id === id) || {};

console.log('\n=== published pay-period window ===');
const base = published();
const advice = base.advice;
const cur = base.cur;
const dayNumber = iso => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000;
ok(cur && cur.timelineRole === 'current' && cur.end === '2026-08-27' && cur.projected === false,
  'the current window is Aug 14 - Aug 27 (published bounds, not a label)');
ok(advice.defaultView.asOf === '2026-08-20' && cur.budgetProgress.asOf === '2026-08-20'
  && cur.budgetProgress.start === CURRENT && cur.budgetProgress.end === '2026-08-27',
  'the household date and the progress window carry the same published as-of and bounds');
ok(dayNumber(cur.end) - dayNumber(cur.start) + 1 === 14 && dayNumber('2026-08-20') - dayNumber(cur.start) + 1 === 7,
  'independent date identity: Aug 20 is day seven of the fourteen-day Aug 14-27');
const next = periodOf(advice, 'next');
ok(next && next.start === '2026-08-28' && dayNumber(next.start) - dayNumber('2026-08-20') === 8,
  'the next payday is Aug 28, eight days after Aug 20');
ok(['past', 'current', 'next'].every(role => advice.payPeriodViews.filter(row => row.timelineRole === role
    && (role !== 'past' || row.start === HISTORY)).length === 1)
  && new Set(advice.payPeriodViews.map(row => row.start)).size === advice.payPeriodViews.length,
  'one published period for each of the completed Jul 31 window, the current window and the next payday');

console.log('\n=== pay-period waterfall figures ===');
ok(cur.available === EXPECT.income && cur.incomeTrust === 'estimated',
  `Income is ${EXPECT.income} (2,600 received + 1,450 expected partner pay), tagged estimated while part is unconfirmed`);
ok(cur.totalBillsThisPeriod === EXPECT.bills && cur.periodBillLoad === EXPECT.bills,
  `total bills are Forecast's ${EXPECT.bills}`);
ok(cur.paidBills === EXPECT.paid, `paid bills are ${EXPECT.paid}`);
ok(cur.remainingBills === EXPECT.remaining, `remaining bills to pay are ${EXPECT.remaining}`);
ok(cur.afterBills === EXPECT.afterBills, `Balance after bills is ${EXPECT.afterBills}`);
ok(near(cur.budgetProgress.household.actual.amount, 444.49) && cur.budgetProgress.household.planned.amount === 730,
  'Household actual / original plan is 444.49 / 730');
ok(cur.budgetHold === EXPECT.household, 'native financial reserve is the independently reconciled 752.99');
ok(cur.balanceAfterDeductions === EXPECT.final && cur.afterHouseholdBudget === EXPECT.final
  && cur.predictedEndingBalance === EXPECT.final,
  `Balance After Deductions is ${EXPECT.final}, published once under each of its names`);
ok(cur.balanceAfterDeductionsTrust === 'estimated' && ['estimated', 'calculated'].includes(cur.balanceAfterDeductionsTrust),
  'the final balance carries its machine-readable figure trust');
const progress = cur.budgetProgress;
ok(progress.income.actual.amount === 2600 && progress.income.planned.amount === 4050
  && progress.income.actual.completeness === 'complete',
  'income progress is confirmed received 2600 / original planned 4050');
ok(progress.bills.actual.amount === 1400 && progress.bills.planned.amount === 1665
  && progress.bills.actual.completeness === 'partial',
  'paid 1400 / original bill plan 1665 stays partial: Hydro is unverified, so no complete bar');
ok(progress.savings.planned.amount === null && progress.savings.actual.amount === null
  && progress.savings.planned.trust === 'unavailable' && progress.savings.actual.trust === 'unavailable'
  && cur.stackSummary.savings.totals.balance === null && cur.stackSummary.savings.totals.trust === 'unavailable',
  'unavailable savings stock stays null and unavailable, never an invented zero');
ok(cur.stackSummary.surplus.amount === EXPECT.final && cur.stackSummary.surplus.projected === false
  && cur.stackSummary.income.total.amount === EXPECT.income && cur.stackSummary.income.dale.amount === 2600
  && cur.stackSummary.income.dale.trust === 'calculated' && cur.stackSummary.income.other.amount === 1450
  && cur.stackSummary.income.other.trust === 'estimated',
  'the Stack summary republishes the same final and distinguishes the confirmed payroll from the estimated partner pay');
ok(next.projected === true && next.stackSummary.surplus.projected === true
  && next.stackSummary.surplus.amount === 2600 - 0 - 730 && next.budgetProgress.household.actual.amount === null,
  'the next payday is projected: 2600 income, no bills, 730 plan = 1870, with spending not observed');

console.log('\n=== published category rows and grouped bills ===');
const groceries = rowOf(cur, 'groceries');
ok(near(groceries.spent, 212.40 + 96.15) && groceries.planned === 450 && near(groceries.remaining, 450 - (212.40 + 96.15)),
  'groceries: independently observed 212.40 + 96.15 = 308.55 spent, plan 450, remaining 141.45');
ok(JSON.stringify(reconOf(cur, 'groceries')) === JSON.stringify([['Synthetic grocer', 212.4], ['Synthetic market', 96.15]]),
  'Groceries opens to its two transactions by payee');
ok(near(rowOf(cur, 'fuel').spent, 74.20) && near(rowOf(cur, 'fuel').remaining, 85.80)
  && near(rowOf(cur, 'restaurants').spent, 38.75) && near(rowOf(cur, 'restaurants').remaining, 81.25),
  'fuel 74.20 of 160 and dining 38.75 of 120');
const other = rowOf(cur, 'other-spending');
ok(near(other.spent, 22.99) && other.planned === null && other.remaining === null
  && JSON.stringify(reconOf(cur, 'other-spending')) === JSON.stringify([['Synthetic general store', 22.99]]),
  'unassigned spending keeps its transaction and has no plan or remaining, never a zero');
ok(near(cur.householdBudget.reduce((sum, row) => sum + row.spent, 0), 444.49)
  && near(cur.budgetProgress.household.actual.amount, 444.49),
  'spent 444.49 includes Other spending once; plan 730 is the three category targets');
ok(near(cur.fromTodayFunding.remainingHousehold, 308.5)
  && near(cur.householdBudget.filter(row => row.remaining !== null).reduce((sum, row) => sum + row.remaining, 0), 308.5),
  'dated remaining (450 - 308.55) + (160 - 74.20) + (120 - 38.75) = 308.50 stays separate from the 444.49 spent');
ok(cur.householdBudget.filter(row => row.planned !== null && row.spent !== null).length === 3
  && cur.householdBudget.every(row => !(row.overspend > 0)),
  'all three known categories are within plan');
const billState = id => cur.bills.find(row => row.id === id) || {};
ok(cur.bills.length === 4 && billState('mortgage').status === 'PAID' && billState('mortgage').settlement === 'represented'
  && billState('mortgage').remaining === 0 && billState('mortgage').actual === 1400
  && billState('hydro').status === 'still due' && billState('hydro').settlement === 'unverified' && billState('hydro').remaining === 120
  && billState('card-minimum').settlement === 'upcoming' && billState('card-minimum').remaining === 60
  && billState('internet').settlement === 'upcoming' && billState('internet').remaining === 85,
  'four occurrences keep distinct published states: paid, unverified (not inferred unpaid), and two upcoming');
ok(billState('hydro').actual === null && billState('hydro').paidState === 'not-paid',
  'a past-due bill with no linked payment has no actual amount; Forecast gives it no payment evidence to count');
ok(JSON.stringify(progress.bills.actual.evidence.map(row => [row.id, row.actual, row.settlement, row.status]))
  === JSON.stringify([['mortgage', 1400, 'represented', 'PAID']]),
  'the paid mortgage keeps its linked settlement evidence, and only it');
ok(cur.remainingBills === 265 && cur.fromTodayFunding.operatingBills === 265,
  'remaining bills 120 + 60 + 85 = 265 is the figure the bills list and the cash plan both use');

console.log('\n=== historical spending and bill summaries ===');
const hist = periodAt(advice, HISTORY);
ok(hist.lookback === true && hist.timelineRole === 'past'
  && ['groceries', 'fuel', 'restaurants'].every(id => rowOf(hist, id).spent === null)
  && hist.budgetProgress.household.actual.amount === null && hist.budgetProgress.household.actual.trust === 'unavailable',
  'Jul 31-Aug 13 omitted observations stay unavailable (null, unavailable), not counted $0 observed history');
const hydroAdvice = publish(fx.served({ historicalHydroDay: 5 }));
const hydroPeriod = periodAt(hydroAdvice, HISTORY);
ok(hydroPeriod && hydroPeriod.remainingBills === 0 && hydroPeriod.totalBillsThisPeriod === 120
  && hydroPeriod.bills.some(row => row.id === 'hydro' && row.date === '2026-08-05'
    && row.settlement === 'unverified' && row.status === 'planned' && row.remaining === 120),
  'Forecast seals Aug 5 Hydro 120 as planned/unverified and keeps historical remaining 0');
ok(hydroPeriod.paidBills === 0 && hydroPeriod.bills.find(row => row.id === 'hydro').actual === null,
  'the unverified historical Hydro has no paid amount to print as settled');
const hydroCurrent = periodOf(hydroAdvice, 'current');
ok(hydroCurrent.remainingBills === 60 + 85 && hydroCurrent.fromTodayFunding.operatingBills === 145,
  'moving Hydro to Aug 5 leaves current remaining 60 + 85 = 145');
ok(next.projected === true && next.lookback === false && next.budgetProgress.household.actual.amount === null,
  'the next payday still publishes a projection with no observed spending');

console.log('\n=== signed deficits, overflow and known zero income on the financial path ===');
{
  const { cur: deficit } = published({ periodInternet: 1800 });
  // 4,050 income - (1,400 + 120 + 60 + 1,800) bills = 670; 670 - 752.99 household = -82.99.
  ok(deficit.totalBillsThisPeriod === 3380 && deficit.afterBills === 670,
    'synthetic observations produce the independent 3,380 bill load and 670 after bills');
  ok(deficit.balanceAfterDeductions === -82.99 && deficit.balanceAfterDeductionsTrust === 'estimated'
    && deficit.stackSummary.surplus.amount === -82.99,
    'the -82.99 final balance keeps its sign');
  ok(deficit.budgetProgress.income.actual.amount === 2600 && deficit.budgetProgress.income.planned.amount === 4050,
    'received/original-plan income progress remains independent of a deficit balance');
  ok(near(deficit.budgetProgress.household.actual.amount, 444.49) && deficit.budgetProgress.household.planned.amount === 730,
    'incurred/original-plan household progress stays independent of the reserve deduction and balance sign');
  const overflow = published({ periodInternet: 10000 }).cur;
  ok(overflow.balanceAfterDeductions === -8282.99 && overflow.afterBills === 4050 - (1400 + 120 + 60 + 10000),
    'a known -8,282.99 beyond the -4,050 axis stays a known signed amount, not an unavailable one');
  const zero = published({ zeroIncome: true }).cur;
  ok(zero.available === 0 && zero.incomeTrust === 'calculated' && zero.budgetProgress.income.planned.amount === 0
    && zero.budgetProgress.income.actual.amount === 0,
    'no invented salary receipt: zero income remains a published known zero');
  ok(zero.afterBills === -1665 && zero.balanceAfterDeductions === -2417.99,
    'zero-income deficit independently reconciles 0 - 1,665 - 752.99 = -2,417.99');
}

console.log('\n=== real historical Forecast publications never become an actionable all-clear ===');
for (const coverage of ['missing', 'partial', 'truncated', 'full', 'posted-only']) {
  for (const settlement of ['unverified', 'paid']) {
    const historyAdvice = publish(fx.historical(coverage, settlement));
    const period = periodAt(historyAdvice, HISTORY);
    const label = `${coverage}/${settlement}`;
    ok(period && period.lookback === true && period.timelineRole === 'past',
      `${label}: actual Forecast publishes the completed Jul 31-Aug 13 identity`);
    if (!period) continue;
    ok(period.budgetProgress.household.planned.amount === null,
      `${label}: current category targets are not original historical plans`);
    const ready = coverage === 'full' || coverage === 'posted-only';
    const grocery = rowOf(period, 'groceries');
    const fuel = rowOf(period, 'fuel');
    ok(ready ? grocery.spent === 47.25 && fuel.spent === 19.50 && period.budgetHold === 66.75
      : grocery.spent === null && fuel.spent === null && period.budgetHold === 0,
      `${label}: real observation coverage publishes independent $47.25 + $19.50 = $66.75, or omits unproven spending`);
    const actual = period.budgetProgress.household.actual;
    ok(ready ? actual.amount === 66.75 && actual.trust === 'calculated'
      : actual.amount === null && actual.trust === 'unavailable' && actual.completeness === 'unavailable',
      `${label}: the published completed-period total agrees with actual coverage, without invented zero spending`);
    ok(!ready || rowOf(period, 'restaurants').spent === 0,
      `${label}: a known zero observation stays a published zero; missing evidence is null`);
    const bill = period.bills.find(row => row.id === 'historical-service');
    ok(bill && bill.status === (settlement === 'paid' ? 'PAID' : 'planned') && period.remainingBills === 0,
      `${label}: the closed period records settlement without an actionable remainder`);
    if (settlement !== 'paid') {
      ok(bill.paidState === 'not-paid' && bill.remaining === 105 && period.totalBillsThisPeriod === 105
        && period.periodBillLoad === 105 && bill.settlement === 'unverified',
        `${label}: the historical service belongs in its own period's total and load, unverified`);
    } else {
      ok(bill.settlement === 'represented' && bill.actual === 105 && bill.remaining === 0 && period.paidBills === 105,
        `${label}: a settled historical service keeps its published paid amount`);
    }
    ok(period.bills.some(row => row.id === 'historical-service') && periodOf(historyAdvice, 'current').remainingBills === 265
      && periodOf(historyAdvice, 'current').fromTodayFunding.operatingBills !== 105,
      `${label}: the current view keeps its own 265 action and never borrows the historical bill`);
    const future = periodOf(historyAdvice, 'next');
    ok(future.projected === true && future.budgetProgress.household.actual.amount === null
      && !future.bills.some(row => row.id === 'historical-service'),
      `${label}: future remains projected and never borrows historical settlement or observations`);
  }
}

console.log("\n=== today's money and the next-payday plan ===");
const today = cur.fromTodayFunding;
ok(today.status === 'ready' && today.currentCash === EXPECT.available && today.cashAsOf === '2026-08-20'
  && today.asOf === '2026-08-20' && today.trust === 'estimated',
  `Money available is ${EXPECT.available} (1,215 Bills + 160 spending), dated Aug 20`);
ok(advice.buffer === EXPECT.floor && advice.paydayShellTrust.buffer === 'calculated',
  `the floor is Forecast's ${EXPECT.floor}, with its own published calculated trust`);
ok(today.operatingBills === EXPECT.remaining, `bills still to pay today are ${EXPECT.remaining}`);
ok(cur.paydaySchedule.status === 'ready' && cur.paydaySchedule.paydays[0].payday === '2026-08-28',
  'the next-payday plan is its own publication, labelled with its payday (Aug 28)');
ok(today.currentThrough === cur.end && today.asOf !== cur.paydaySchedule.paydays[0].payday,
  "today's proposal is dated Aug 20 and covers the current period, separate from the next-payday plan");
const publication = advice.paydayAllocation.currentBalancePublication;
ok(publication.amount === EXPECT.billsAccount && publication.accountId === 'chequing-a' && publication.trust === 'posted'
  && publication.providerConfirmed === true && advice.defaultView.liveCurrentBalance === EXPECT.billsAccount
  && advice.defaultView.currentBalancePublication.amount === EXPECT.billsAccount,
  `Current balance is the published Bills-only ${EXPECT.billsAccount}, posted and provider-confirmed`);
ok(publication.amount !== EXPECT.available, 'the Current balance does not aggregate daily-spending cash');
const protectedPath = advice.paydayAllocation.protectedPath;
ok(protectedPath.status === 'calculated' && protectedPath.allocated > EXPECT.floor && protectedPath.allocated === protectedPath.wanted,
  'Keep is the published protected-path allocation, including future needs beyond the cash floor, never the floor itself');
ok(today.requiredOperatingCash === 873.5 && today.availableNow === 501.5 && today.operatingShortfall === 0,
  'Today funding includes dining: keep 265 + 308.50 + 300 = 873.50; capacity 1375 - 873.50 = 501.50');
ok(today.requiredOperatingCash === today.operatingBills + today.remainingHousehold + advice.buffer
  && near(today.currentCash - today.requiredOperatingCash, today.availableNow),
  'the published cash plan reconciles to its own parts');
{
  const negative = publish(fx.served({ spendingCash: -50, savingsCash: 8000 }));
  const negativePublication = negative.paydayAllocation.currentBalancePublication;
  ok(negativePublication.amount === 1215 && negative.defaultView.currentBalancePublication.amount === 1215
    && negativePublication.accountId === 'chequing-a',
    'Current balance remains Bills-only when the daily-spending account is negative and savings are large');
  const negativeCurrent = periodOf(negative, 'current');
  ok(JSON.stringify(reconOf(negativeCurrent, 'groceries')) === JSON.stringify([['Synthetic grocer', 212.4], ['Synthetic market', 96.15]])
    && negativeCurrent.fromTodayFunding.remainingHousehold === 308.5,
    'daily-spending transactions remain household actuals and future obligations despite its negative balance');
}

console.log('\n=== C5: an estimated Bills balance is never shown as provider-confirmed ===');
{
  // Invented case: the bank feed returns no Bills account, so the Bills opening row is the owner-entered estimate of
  // 1,357.91. The oracle is the invented input itself; Forecast must publish it with the estimate trust.
  const estPub = publish(fx.served({ estimatedBills: 1357.91 })).paydayAllocation.currentBalancePublication;
  ok(estPub && estPub.amount === 1357.91 && estPub.trust === 'estimated' && estPub.providerConfirmed === false
    && estPub.status !== 'provider-confirmed',
    'Forecast publishes the owner estimate as estimated, amount unchanged, never provider-confirmed');
  ok(/not provider-confirmed/i.test(estPub.note || ''), 'the estimated Bills balance publication carries its own not-provider-confirmed note');
  const confPub = publish(fx.served({ estimatedBills: 1357.91, billsConfidence: 'confirmed' })).paydayAllocation.currentBalancePublication;
  ok(confPub.amount === 1357.91 && confPub.trust === 'posted' && confPub.providerConfirmed === true && confPub.note == null,
    'positive control: a confirmed Bills row stays a posted balance with no estimate note');
}
// C5 follow-up (owner decision 2026-11-08): a stale estimate tag on the Bills row never survives a refresh whose bank
// feed actually observed the account. Oracle: the invented provider balance (the fixture's provider 1001 closing
// balance, 1,215.00) and the rule itself.
console.log('\n=== C5 follow-up: a bank-observed Bills balance is not shown as an estimate ===');
{
  const obsData = fx.served({ observedEstimatedBills: true });
  const obsRow = obsData.plan.startingCash.breakdown.find(row => row.id === 'chequing-a');
  const obsPub = publish(obsData).paydayAllocation.currentBalancePublication;
  ok(obsData.liveOverlay && obsData.liveOverlay.applied === true && obsRow.confidence !== 'estimated',
    'the live overlay observed the Bills account and removed the stale estimate tag');
  ok(obsPub && obsPub.amount === 1215 && obsPub.trust === 'posted' && obsPub.providerConfirmed === true && obsPub.note == null,
    'Forecast publishes the observed Bills balance as posted and provider-confirmed, with no estimate note');
}

{
  const over = published({ groceriesExtra: 200 }).cur;
  // 212.40 + 96.15 + 200 = 508.55 groceries, above the 450 target.
  // Hold = 508.55 + 160 + 120 + 22.99 = 811.54; final = 4050 - 1665 - 811.54.
  ok(over.budgetHold === 811.54 && over.balanceAfterDeductions === 1573.46
    && near(over.budgetProgress.household.actual.amount, 644.49) && over.budgetProgress.household.planned.amount === 730,
    'observed grocery overrun raises the published household reserve and reduces the final balance by 58.55');
  ok(over.fromTodayFunding.remainingHousehold === 167.05 && rowOf(over, 'groceries').overspend > 0
    && JSON.stringify(reconOf(over, 'groceries').map(row => row[1])) === JSON.stringify([212.4, 96.15, 200]),
    'the observed overrun stays in transaction evidence; remaining household is 0 groceries + 85.80 fuel + 81.25 dining');
}

console.log('\n=== funding: today, payday and the capacity walk ===');
for (const coverage of ['missing', 'partial', 'truncated', 'full', 'posted-only']) {
  for (const settlement of ['unverified', 'paid']) {
    const fundingAdvice = publish(fx.fundingHistorical(coverage, settlement));
    const current = periodOf(fundingAdvice, 'current');
    const label = `${coverage}/${settlement}`;
    const ready = !['truncated', 'posted-only'].includes(coverage);
    ok(current.remainingBills === 265, `${label}: actual observation settlement publishes 265 remaining bills`);
    ok(ready ? current.fromTodayFunding.status === 'ready' && current.fromTodayFunding.operatingBills === 265
      && current.fromTodayFunding.availableNow === 501.50
      : current.fromTodayFunding.status === 'unavailable' && current.fromTodayFunding.availableNow == null,
      `${label}: independent capacity 1375 - 265 - 308.50 - 300 = 501.50; incomplete current observations withhold it`);
    ok(current.plannedCostFunding.status === 'unavailable' && current.plannedCostFunding.contribution === null
      && current.plannedCostFunding.trust === 'unavailable',
      `${label}: policy before confirmation withholds the daily offer (no contribution is published)`);
    ok(fundingAdvice.paydayAllocation.currentBalancePublication.amount === 1215,
      `${label}: native current-cash evidence retains its scope: Bills-only 1,215`);
  }
}
{
  const undated = publish(fx.served({ withUndatedCost: true }));
  const undatedCurrent = periodOf(undated, 'current');
  const schedule = undatedCurrent.paydaySchedule;
  const unscheduled = schedule.unscheduled.find(row => row.id === 'fixture-undated') || {};
  ok(unscheduled.cost === 275 && unscheduled.date === null && unscheduled.contribution === null
    && /date not established/i.test(unscheduled.reason || ''),
    'undated invented $275 cost preserves its known amount and withholds a contribution/date');
  ok(undatedCurrent.fromTodayFunding.items.every(row => row.contribution === null)
    && JSON.stringify(undatedCurrent.fromTodayFunding.items.map(row => row.cost)) === JSON.stringify([400, 900]),
    'the dated costs keep their independently confirmed amounts 400 and 900 with no contribution while the roster is incomplete');
}

console.log('\n=== compact savings contribution evidence ===');
{
  const items = cur.plannedCostFunding.items;
  ok(JSON.stringify(items.map(row => [row.label, row.cost])) === JSON.stringify([['School trip', 400], ['Winter tires', 900]])
    && items.every(row => row.contribution === null && row.cumulativeProposed === null && row.actualSaved === null
      && row.remainingGap === null),
    'the savings card retains published names and costs and withholds Saved/Needed before policy confirmation');
  ok(cur.plannedCostFunding.status === 'unavailable' && cur.plannedCostFunding.contribution === null
    && cur.plannedCostFunding.actualSaved === null && cur.stackSummary.savings.totals.saved === null
    && cur.stackSummary.savings.totals.needed === null,
    'saved, needed and this-period contribution are all unpublished, not zero');
}

console.log('\n=== independent payday undated roster ===');
for (const coverage of ['full', 'truncated', 'posted-only']) {
  const data = fx.served({ withUndatedCost: true });
  if (coverage === 'truncated') data.liveOverlay.currentPeriodActuals.transactionCoverage = 'truncated';
  if (coverage === 'posted-only') data.liveOverlay.currentPeriodActuals.pendingCoverage = 'unknown';
  const current = periodOf(publish(data), 'current');
  const schedule = current.paydaySchedule;
  ok(schedule.status === 'unavailable' && schedule.paydays.length === 0,
    `${coverage}: required undated cost withholds payday allocations, retaining known costs`);
  ok(current.fromTodayFunding.status === 'unavailable', `${coverage}: Today is independently withheld`);
  const undated = schedule.unscheduled.find(row => row.id === 'fixture-undated') || {};
  ok(undated.cost === 275 && undated.contribution === null && schedule.costs.every(row => row.nextContribution === null),
    `${coverage}: payday retains the independent invented undated price, with no allocation or fulfillment`);
}

console.log('\n=== withheld savings proposals ===');
{
  const withheldAdvice = publish(fx.served({ withheldSavings: true }));
  const inventory = withheldAdvice.savingsInventory;
  const poolA = inventory.pools.find(row => row.id === 'reserve-a') || {};
  const poolB = inventory.pools.find(row => row.id === 'reserve-b') || {};
  ok(inventory.pools.length === 2 && poolA.label === 'Synthetic reserve A' && poolB.label === 'Synthetic reserve B',
    'both configured savings accounts are published by name');
  // Configured accounts, unknown cash and unknown starting allocations are three different facts; each pool keeps its own.
  ok(poolA.status === 'intent-unknown' && poolA.observedCash === 0 && poolA.intentKnown === false
    && poolA.intentTrust === 'unknown' && poolA.unallocated === null && poolA.deficit === null && poolA.allocations.length === 0,
    'pool A: observed cash is known (0); its assignments are unknown');
  ok(poolB.status === 'cash-unknown' && poolB.observedCash === null && poolB.observedTrust === 'unknown',
    'pool B: its cash is unknown (null), not $0');
  ok([poolA, poolB].every(pool => pool.intent === null && pool.unallocated === null && pool.unallocatedTrust === 'unknown'
    && pool.allocations.length === 0),
    'both pools: starting allocations are unknown, never $0');
  const reason = 'Additional savings proposals are withheld until the funding plan accounts for existing assignments and the cash used to pay each cost.';
  const current = periodOf(withheldAdvice, 'current');
  ok(inventory.incrementalInstructions === 'withheld' && inventory.instructionReason === reason
    && current.plannedCostFunding.reason === reason && current.fromTodayFunding.reason === reason,
    "Forecast's withheld reason is published on the inventory and on both funding publications");
  ok(current.plannedCostFunding.items.length === 0 && current.fromTodayFunding.items.length === 0
    && current.plannedCostFunding.contribution === null && current.fromTodayFunding.contribution === null
    && current.paydaySchedule.paydays.length === 0,
    'no proposed amounts are published while proposals are withheld');
  ok(current.balanceAfterDeductions === EXPECT.final, 'the waterfall itself is unchanged by withheld savings');
}

console.log('\n=== current plan unavailable ===');
{
  const unavailableData = fx.served({ unavailablePlan: true });
  const unavailableAdvice = publish(unavailableData);
  ok(F.liveOperatingPlanUnavailable(unavailableAdvice, unavailableData.liveOverlay) === true
    && unavailableAdvice.operatingPlanUnavailable === true && /Current plan unavailable/.test(unavailableAdvice.operatingPlanNote),
    'an untrusted refresh publishes the plan as unavailable');
  const active = unavailableAdvice.payPeriodViews.find(row => row.role === 'active');
  // The Aug 13 opening, independently: 15 bills account + 604.49 spending account.
  ok(active.operatingPlanUnavailable === true && near(active.opening, 15 + 604.49) && active.openingAsOf === '2026-08-13'
    && active.openingSource === 'dated-opening',
    'the last trusted opening is the dated Aug 13 balance (15 + 604.49), labelled as dated');
  ok(['available', 'afterBills', 'budgetHold', 'balanceAfterDeductions', 'totalBillsThisPeriod'].every(key => active[key] === null)
    && active.balanceAfterDeductionsTrust === 'unavailable' && active.stackSummary.surplus.amount === null,
    'no pay-period figures are published when the plan is unavailable');
  ok(!JSON.stringify(active).includes('1632.01'), 'the active period carries no stale final balance');
}

console.log('\n=== known deficit is not unknown ===');
{
  // Independent fixture arithmetic, not a rerun of Forecast's leftover helper.
  const DEFICIT = {
    income: 2600 + 1450,
    bills: 1400 + 120 + 60 + 85 + 5000,
    household: 450 + 160 + 120 + 22.99,
  };
  DEFICIT.afterBills = DEFICIT.income - DEFICIT.bills;
  DEFICIT.final = Math.round((DEFICIT.afterBills - DEFICIT.household) * 100) / 100;
  const published2 = published({ deficitPeriod: true }).cur;
  ok(published2 && published2.afterBills === DEFICIT.afterBills
    && published2.afterHouseholdBudget === DEFICIT.final
    && published2.balanceAfterDeductions === DEFICIT.final
    && published2.balanceAfterDeductionsTrust === 'estimated',
    `Forecast publishes independently derived − after-bills ${DEFICIT.afterBills} and final ${DEFICIT.final}, estimated`,
    published2 && `${published2.afterBills} / ${published2.afterHouseholdBudget} / ${published2.balanceAfterDeductionsTrust}`);
  ok(near(published2.budgetProgress.household.actual.amount, 444.49) && published2.budgetProgress.household.planned.amount === 730,
    'Household actual progress remains 444.49 / 730 independently of the known negative financial balance');
  ok(published2.stackSummary.surplus.amount === DEFICIT.final && published2.stackSummary.surplus.trust === 'estimated',
    'the final negative amount keeps its published dollars on the Stack summary');
  ok(published2.budgetProgress.savings.planned.amount === null && published2.budgetProgress.savings.actual.amount === null
    && published2.stackSummary.savings.totals.balance === null,
    'unavailable savings stock stays unpublished and is never invented zero');
}

console.log('\n=== known zero income is not unknown ===');
{
  // Independent fixture arithmetic: scheduled amounts stay 0; bills and household targets are the canonical invented figures.
  const ZERO = {
    income: 0,
    bills: 1400 + 120 + 60 + 85,
    household: 450 + 160 + 120,
  };
  ZERO.afterBills = ZERO.income - ZERO.bills;
  ZERO.final = ZERO.afterBills - ZERO.household;
  const zero = published({ zeroIncomeWithoutSpend: true }).cur;
  ok(zero && zero.available === ZERO.income
    && zero.incomeTrust === 'calculated'
    && zero.afterBills === ZERO.afterBills
    && zero.budgetHold === ZERO.household
    && zero.afterHouseholdBudget === ZERO.final
    && zero.balanceAfterDeductions === ZERO.final
    && zero.balanceAfterDeductionsTrust === 'estimated',
    `Forecast publishes independently derived $0 income, after-bills ${ZERO.afterBills} and final ${ZERO.final}, estimated`,
    zero && `${zero.available} / ${zero.afterBills} / ${zero.afterHouseholdBudget} / ${zero.incomeTrust}`);
  ok(zero.budgetProgress.income.planned.amount === 0 && zero.budgetProgress.income.planned.completeness === 'complete'
    && zero.budgetProgress.income.actual.amount === null && zero.budgetProgress.income.actual.trust === 'unavailable',
    'known zero original income plan survives while the unobserved actual stays unavailable');
  ok(zero.budgetProgress.bills.planned.amount === ZERO.bills && zero.budgetProgress.bills.actual.amount === null,
    'original bill plan survives while absent actual evidence publishes no paid amount');
  ok(zero.budgetProgress.household.planned.amount === ZERO.household && zero.budgetProgress.household.actual.amount === null,
    'original household plan survives while no observations cannot become zero actual spending');
  ok(zero.balanceAfterDeductions === ZERO.final && zero.budgetProgress.savings.actual.amount === null
    && zero.stackSummary.savings.totals.balance === null,
    'the negative final keeps its published dollars; unavailable savings stock is never invented zero');
}

console.log('\n=== outgoing e-transfer review: Forecast still publishes the review list ===');
{
  // Owner screenshots: the "Outgoing e-transfers" section no longer prints on the Budget page. Forecast still
  // publishes the review list (the bell's transaction review reads it).
  const etAdvice = publish(fx.served({ etransfer: true }));
  const review = etAdvice.currentPeriodAction.outgoingETransfers;
  ok(review.count === 1 && review.items.length === 1 && review.items[0].amount === 75,
    'Forecast publishes exactly the one flagged row for the fixture packet (publication untouched)');
  const published3 = JSON.stringify(etAdvice);
  ok(!published3.includes('SEND E-TFR') && !published3.includes('Synthetic recipient'),
    'no raw descriptor or payee text reaches the published advice');
  ok(publish(fx.served()).currentPeriodAction.outgoingETransfers.count === 0, 'a packet with no e-transfer publishes none');
}

console.log('\n=== published figure trust ===');
ok(['estimated', 'calculated'].includes(cur.balanceAfterDeductionsTrust) && cur.incomeTrust === 'estimated',
  'machine-readable figure trust stays published on the pay-period view');
ok(cur.stackSummary.income.dale.trust === 'calculated' && cur.stackSummary.income.other.trust === 'estimated'
  && progress.income.actual.evidence.some(row => row.id === 'payroll' && row.status === 'received'),
  'income evidence still distinguishes the confirmed receipt from the unconfirmed expected pay');

async function stackPage() {
  console.log('\n=== the Stack page prints the same published figures ===');
  const dollars = v => Math.floor(Math.abs(v) + 0.5);
  const fmt = v => (v < 0 && dollars(v) ? '−' : '') + '$' + String(dollars(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  // The Stack prints a published amount to the cent when it has cents, and whole when it does not (A-series display rule).
  const exact = v => { const c = Math.round(Math.abs(v) * 100); const w = Math.floor(c / 100), r = c % 100;
    return (v < 0 && c ? '−' : '') + '$' + String(w).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (r ? '.' + String(r).padStart(2, '0') : ''); };
  const cellText = (html, source) => {
    const m = new RegExp(`<span class="n" data-source="${source.replace(/\./g, '\\.')}"( data-unpublished="true")?>([^<]*)</span>`).exec(html);
    return m ? { unpublished: !!m[1], text: m[2] } : null;
  };
  const page = await loadStackPage({ data: fx.served() });
  ok(page.status() === 'rendered' && page.selectedKey() === CURRENT, 'the Stack page renders the current Aug 14 window');
  const shown = page.context().recommendation.payPeriodViews.find(row => row.start === CURRENT);
  ok(shown.balanceAfterDeductions === EXPECT.final && shown.budgetHold === EXPECT.household
    && shown.totalBillsThisPeriod === EXPECT.bills && shown.remainingBills === EXPECT.remaining,
    'the page ran the same Forecast call: the same final, reserve and bills as above');
  const html = page.blockHtml('waterfall');
  const income = cellText(html, 'stackSummary.income.total.amount');
  const reserve = cellText(html, 'stackSummary.surplus.terms.household');
  const surplus = cellText(html, 'stackSummary.surplus.amount');
  ok(income && !income.unpublished && income.text === fmt(EXPECT.income), `the waterfall prints Total income ${fmt(EXPECT.income)}`, income && income.text);
  ok(reserve && !reserve.unpublished && reserve.text === exact(EXPECT.household), `the waterfall prints the budget reserve ${exact(EXPECT.household)}`, reserve && reserve.text);
  ok(surplus && !surplus.unpublished && surplus.text === '+' + exact(EXPECT.final), `the waterfall prints the surplus +${exact(EXPECT.final)}`, surplus && surplus.text);
  const down = await loadStackPage({ data: fx.served({ unavailablePlan: true }) });
  const downHtml = down.blockHtml('waterfall');
  const downCells = [...downHtml.matchAll(/<span class="n" data-source="([^"]+)"( data-unpublished="true")?>([^<]*)<\/span>/g)];
  ok(down.status() === 'rendered' && downCells.length > 0 && downCells.every(m => m[2] && m[3] === ''),
    'with the plan unavailable every waterfall cell is unpublished and prints nothing');
  ok(!downHtml.includes(fmt(EXPECT.final)) && !/\$0\b/.test(downHtml), 'no pay-period figure and no $0 is printed when the plan is unavailable');
}

stackPage().then(() => {
  assert.ok(true);
  if (failures) {
    console.error(`\n${failures} CHECK(S) FAILED`);
    process.exit(1);
  }
  console.log('\nALL CHECKS PASSED');
}, error => {
  console.error(error);
  process.exit(1);
});
