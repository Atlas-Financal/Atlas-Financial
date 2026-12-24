'use strict';
// Hand arithmetic and explicit evidence counterexamples, never live cents.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const O = require('../scripts/provider-observe');
const Live = require('../scripts/live-plan');
const OA = require('../scripts/operating-answer');
const Assistant = require('../scripts/assistant-packet');
const fixture = require('./fixtures/early-income-data');
const clone = x => JSON.parse(JSON.stringify(x));
let checks = 0;
function eq(actual, expected, label) { assert.deepEqual(actual, expected, label); checks++; }
function run(input) {
  const before = JSON.stringify(input.data);
  const report = O.observe({ provider: 'lunchmoney', ...input });
  const out = Live.overlayLiveState({ data: input.data, report });
  eq(JSON.stringify(input.data), before, 'canonical input unchanged');
  eq(out.writesCanonicalState, false, 'no canonical write');
  eq(out.data.plan.income, input.data.plan.income, 'salary amount and calendar untouched');
  eq(out.data.plan.bills, input.data.plan.bills, 'bill policy untouched');
  const sim = F.simulate(out.data.plan, input.asOf, { horizonDays: input.horizonDays || 3, weeklyVariable: 0 });
  return { ...out, report, sim };
}
const retained = [];
// Changed expectation (job D follow-up, ruling 1): an unproven credit no longer holds the second pay's page. Amendment 3.3,
// decision 1: "Surplus is a planning figure and always shows a number when income, bills and budget are known. One unsorted
// item does not withhold it." The first earner's hold is unchanged, so payroll keeps every withheld assertion below. The
// second pay proves instead that the money is counted once: the balance holds the one receipt and the payday adds nothing.
const unresolvedPay = report => Object.hasOwn(report, 'incomeReconciliation') || (report.uncertainPaydays || []).length > 0;
const secondPayUnproven = (out, name) => {
  eq(Object.hasOwn(out.report, 'incomeReconciliation'), false, name + ': the page is not held');
  eq([...new Set((out.report.uncertainPaydays || []).map(row => row.id + '@' + row.date))], ['amandaSalaryMonthEnd@2026-10-31'],
    name + ': the payday stays unproven');
  eq(out.data.liveOverlay.operatingPlan, 'live', name + ': plan live');
  eq(out.data.plan.opening.representedEvents, [], name + ': settles nothing');
  eq(out.sim.events.filter(row => row.kind === 'income'), [], name + ': the payday is not added to a balance that may hold it');
};
{
  const input = fixture('amanda'), out = run(input);
  secondPayUnproven(out, 'second pay');
  eq(F.startingCashAmount(out.data.plan), 2800.25, 'second pay: opening 1000 + one real receipt');
  eq(out.sim.ending, 2800.25, 'second pay: closing cash counts the receipt once, never 4600.50');
  // Decision 4: no spending permission from unidentified evidence. 2800.25 - 3000 = -199.75, never 1600.50 ON TRACK.
  const costly = fixture('amanda');
  costly.data.plan.commitments = [{ id: 'invented-future-price', label: 'Invented future price',
    date: F.addDays(costly.scheduled, 1), amount: 3000, flexibility: 'fixed', confidence: 'confirmed' }];
  const plan = run(costly).data.plan;
  const price = F.majorPlans(plan, costly.asOf, { weeklyVariable: 0, paydayFloor: 0 }).find(row => row.id === 'invented-future-price');
  eq([price.verdict, price.margin], ['FUNDING GAP', -199.75], 'second pay: no duplicate-dependent margin');
}
for (const kind of ['payroll']) {
  const input = fixture(kind), out = run(input);
  retained.push([input, out]);
  const cash = kind === 'payroll' ? 3500 : 2800.25; // opening 1000 + one real receipt
  eq(F.startingCashAmount(out.data.plan), cash, kind + ': actual posted stock retained');
  eq(out.data.plan.opening.representedEvents, [], kind + ': no invented early settlement');
  eq(out.data.liveOverlay.applied, true, kind + ': fresh balance overlay retained');
  eq(out.data.liveOverlay.operatingPlan, 'unavailable', kind + ': current operating claims held');
  eq(out.sim.status, 'unavailable', kind + ': standalone cash walk held');
  eq(out.sim.ending, null, kind + ': duplicate projected closing cash withheld, not zero');
  eq(out.sim.daily.map(row => row.balance), Array(input.horizonDays).fill(null), kind + ': no daily forward cash leak');
  eq(out.sim.events.filter(row => row.kind === 'income').map(row => row.amount), [input.amount], kind + ': planned occurrence retained');
  eq(F.recommendWeekly(out.data.plan, input.asOf), null, kind + ': direct spend permission held');
}
// Standalone consumers must honor the native opening marker even when a
// caller supplies an apparently usable conditional walk, plans or allocation.
// Hand arithmetic reproduces the original affirmative bypass before applying
// the gate: Amanda 2800.25 + 1800.25 - 3000 = 1600.50; payroll 3500 + 2500
// - 3000 = 3000. Neither margin is justified by a second observed receipt.
for (const kind of ['payroll']) {
  // The day after the payday (payroll: the plan date + 2, as before; Amanda: after her Oct 31 payday).
  const input = fixture(kind), date = F.addDays(input.scheduled, 1);
  input.data.plan.commitments = [{ id: 'invented-future-price', label: 'Invented future price',
    date, amount: 3000, flexibility: 'fixed', confidence: 'confirmed' }];
  const out = run(input), plan = out.data.plan, before = JSON.stringify(out.data);
  const opts = { ...OA.recommendOpts(out.data, {}), operatingPlan: 'live', weeklyVariable: 0, paydayFloor: 0 };
  const conditional = clone(plan); delete conditional.opening.incomeReconciliation;
  const oldPlans = F.majorPlans(conditional, input.asOf, opts);
  const oldPrice = oldPlans.find(row => row.id === 'invented-future-price');
  eq(oldPrice.verdict, 'ON TRACK', kind + ': conditional positive-margin control');
  eq(oldPrice.margin, kind === 'amanda' ? 1600.50 : 3000, kind + ': independent duplicate-dependent margin');
  const income = F.incomeReconciliationState(plan, input.asOf), reason = income.reason;
  const plans = F.majorPlans(plan, input.asOf, opts), price = plans.find(row => row.id === 'invented-future-price');
  eq(price.need, 3000, kind + ': real planned price retained');
  for (const key of ['verdict', 'funded', 'margin', 'remaining', 'fundingMargin', 'deferred']) {
    eq(price[key], null, kind + ': standalone major plan ' + key + ' withheld');
  }
  eq(price.fundingStatus, 'unavailable', kind + ': standalone major plan unavailable');
  eq(price.fundingReason, reason, kind + ': same major-plan reason');
  const alloc = F.paydayAllocation(plan, input.asOf, { ...opts, majorPlans: oldPlans });
  eq(alloc.currentBalancePublication.amount, kind === 'amanda' ? 2800.25 : 3500, kind + ': direct known posted cash survives');
  eq(alloc.opening, kind === 'amanda' ? 2800.25 : 3500, kind + ': observed opening survives');
  eq(alloc.status, 'unavailable', kind + ': direct allocation held');
  eq(alloc.reason, reason, kind + ': direct allocation same reason');
  for (const key of ['available', 'movable', 'unallocated', 'remainder', 'allocatedTotal', 'identity',
    'runningLeftover', 'supportedAllowance', 'weeklyCap', 'spendPermission']) {
    eq(alloc[key], null, kind + ': direct allocation ' + key + ' withheld');
  }
  eq(alloc.protectedPath.status, 'unavailable', kind + ': direct Prepare Ahead held');
  eq(alloc.protectedPath.movable, null, kind + ': direct Prepare Ahead no movable claim');
  eq(alloc.lines, [], kind + ': no allocation instruction survives');
  eq(alloc.risks, [], kind + ': no conditional funding verdict survives');
  eq(Object.values(alloc.paydayShellTrust).every(tag => tag === 'unknown'), true, kind + ': all funding trust withheld');
  for (const key of ['obligations', 'requiredDebtPayments', 'essentials']) {
    eq(alloc[key].allocated, null, kind + ': nested ' + key + ' allocation held');
    eq(alloc[key].items.every(row => !Object.hasOwn(row, 'allocated') || row.allocated === null), true,
      kind + ': nested ' + key + ' item allocations held');
  }
  eq(alloc.essentials.items.map(row => row.planned), F.paydayAllocation(conditional, input.asOf, opts).essentials.items.map(row => row.planned),
    kind + ': planned category price evidence survives');
  const conditionalSim = F.simulate(conditional, input.asOf, { horizonDays: 20, weeklyVariable: 0 });
  const seq = F.fundingSequence(plan, input.asOf, opts);
  const funding = F.planSpendPaydayFunding(plan, input.asOf, conditionalSim, seq, oldPlans, alloc);
  eq(funding.status, 'unavailable', kind + ': supplied conditional funding walk cannot bypass');
  eq(funding.reason, reason, kind + ': funding same reason');
  eq(funding.gap, null, kind + ': no fabricated funding gap');
  eq(funding.costs.find(row => row.id === 'invented-future-price').baseRequirement, 3000, kind + ': funding price roster survives');
  eq(F.unallocatedCash(conditionalSim, { reserveMonthly: 0 }, plan).amount, null, kind + ': supplied conditional leftover held');
  const debt = F.plannedDebt(plan, input.asOf, { ...opts, allowPlannedDebt: true, majorPlans: oldPlans });
  eq(debt.status, 'unavailable', kind + ': debt feasibility cannot use supplied affirmative plans');
  eq(debt.feasible, null, kind + ': debt feasibility unknown, not false/zero');
  const advice = F.recommend(plan, input.asOf, opts), debtProj = F.projectDebts(plan, out.data.debts, input.asOf, opts);
  const staleOpts = { ...opts, sim: conditionalSim, weeklyOverride: 0 };
  const actions = F.currentPeriodAction(plan, input.asOf, { ...opts, paydayAllocation: F.paydayAllocation(conditional, input.asOf, opts) });
  eq(actions.unavailable, true, kind + ': supplied conditional allocation cannot create action');
  eq(actions.reason, reason, kind + ': action same reason');
  eq(actions.todayActions, [], kind + ': no current action instruction');
  eq(actions.bills, F.currentPeriodObligationStates(plan, input.asOf, opts).bills, kind + ': direct bill evidence survives');
  eq(actions.categories, F.currentPeriodAction(conditional, input.asOf, opts).categories, kind + ': direct category evidence survives');
  for (const [name, result] of [
    ['daily savings', F.savingsDailyFunding(plan, out.data.debts, input.asOf, opts)],
    ['savings timeline', F.savingsFundingTimeline(plan, out.data.debts, input.asOf, opts)]]) {
    eq(result.status, 'unavailable', kind + ': direct ' + name + ' held');
    eq(result.reason, reason, kind + ': direct ' + name + ' same reason');
  }
  const period = { start: input.asOf, end: date, income: [], bills: [], plannedCostFunding: {
    source: 'Forecast.planSpendPaydayFunding', basis: 'selected-Budget-period', asOf: input.asOf,
    start: input.asOf, end: date, status: 'ready', trust: 'calculated', minimumRequiredAttribution: 'complete',
    minimumRequiredContribution: 100, contribution: 100,
    items: [{ id: 'invented-future-price', minimumRequiredContribution: 100, contribution: 100 }], unscheduled: [] } };
  const progress = F.budgetPeriodProgress(plan, input.asOf, period, opts);
  eq(progress.savings.planned.amount, null, kind + ': stale attributed period requirement held');
  eq(progress.savings.goals.find(row => row.id === 'invented-future-price').proposal.amount, null, kind + ': stale period proposal held');
  eq(JSON.stringify(out.data), before, kind + ': all direct consumers leave observed input immutable');
}
for (const [kind, control] of [['amanda', 'bracketed'], ['amanda', 'same-day'], ['payroll', 'same-day'], ['payroll', 'unpaid']]) {
  const input = fixture(kind, control), out = run(input);
  eq(Object.hasOwn(out.report, 'incomeReconciliation'), false, kind + ' ' + control + ': conflict-free observer shape unchanged');
  eq(out.data.liveOverlay.operatingPlan, 'live', kind + ' ' + control + ': live availability unchanged');
  eq(out.sim.ending, kind === 'payroll' ? 3500 : 2800.25, kind + ' ' + control + ': independent closing cash');
  const plan = clone(out.data.plan);
  plan.commitments = [{ id: 'invented-supported-price', label: 'Invented supported price',
    date: F.addDays(input.asOf, 2), amount: 1000, flexibility: 'fixed', confidence: 'confirmed' }];
  const price = F.majorPlans(plan, input.asOf, { weeklyVariable: 0 }).find(row => row.id === 'invented-supported-price');
  eq(price.verdict, 'ON TRACK', kind + ' ' + control + ': standalone verified plan control');
  eq(price.margin, kind === 'payroll' ? 2500 : 1800.25, kind + ' ' + control + ': independent standalone margin');
  eq(F.paydayAllocation(plan, input.asOf, { weeklyVariable: 0 }).status === 'unavailable', false,
    kind + ' ' + control + ': standalone allocation remains available');
}
function negative(name, mutate, kind = 'amanda') {
  const input = fixture(kind); mutate(input);
  const out = run(input);
  eq(unresolvedPay(out.report), false, name + ': no qualified overlap manufactured');
}
const row = (x, id) => x.payload.transactions.find(tx => tx.id === id);
// The early-receipt hold on its own (#1334 pre-review): a business note on the Bills credit is one of the near-amount
// rule's exclusions, so the U6 early plain-credit hold ignores that credit, while this hold, which reads the TENNIS
// INCOME transfer, its leg and the source deposit, never reads the note. With it, each source-side condition is
// proved by this hold alone: the unchanged packet holds, and every source change below holds nothing.
const sourceHoldOnly = x => { row(x, 'invented-transfer-credit').notes = 'Invented business note'; };
{
  const input = fixture('amanda'); sourceHoldOnly(input);
  const out = run(input);
  secondPayUnproven(out, 'early-receipt check alone: the full TENNIS packet with the U6 check excluded');
}
const sourceNegative = (name, mutate) => negative(name + ' (early-receipt hold alone)', x => { sourceHoldOnly(x); mutate(x); });
sourceNegative('no employer receipt', x => x.payload.transactions.shift());
sourceNegative('coaching source deposit', x => row(x, 'invented-employer-receipt').payee = 'INVENTED COACHING CLIENT');
sourceNegative('source and transfer amounts differ', x => row(x, 'invented-employer-receipt').amount = -1733.18);
sourceNegative('non-income source', x => { row(x, 'invented-employer-receipt').is_income = false; row(x, 'invented-employer-receipt').category_name = 'Transfer'; });
sourceNegative('invented-employer-receipt pending', x => row(x, 'invented-employer-receipt').is_pending = true);
sourceNegative('invented-employer-receipt foreign currency', x => row(x, 'invented-employer-receipt').currency = 'usd');
sourceNegative('invented-employer-receipt contradictory', x => row(x, 'invented-employer-receipt').contradictoryEvidence = true);
// U6 (lead, boundary (ii)): the Bills credit alone is an early pay under the owner's rule (a TENNIS INCOME transfer
// at the scheduled amount, five business days early), so it holds the plan whatever the source deposit shows. Each
// case changes only the source deposit; each was a no-hold case before the early plain-credit hold.
function heldByBillsCredit(name, mutate) {
  const input = fixture('amanda'); mutate(input);
  const out = run(input);
  secondPayUnproven(out, name + ': the early Bills credit alone');
}
negative('no incoming Bills credit', x => x.payload.transactions.pop());
negative('untransferred external salary', x => x.payload.transactions.splice(1));
heldByBillsCredit('no employer receipt', x => x.payload.transactions.shift());
heldByBillsCredit('coaching source deposit', x => row(x, 'invented-employer-receipt').payee = 'INVENTED COACHING CLIENT');
negative('wrong payroll merchant', x => x.payload.transactions[0].payee = 'INVENTED OTHER EMPLOYER', 'payroll');
negative('wrong Bills account', x => row(x, 'invented-transfer-credit').account_id = 'invented-cash-1');
negative('wrong payroll account', x => x.payload.transactions[0].account_id = 'invented-cash-1', 'payroll');
negative('wrong external identity', x => x.accountMap.mappings[3].externalId = 'invented-other-source');
negative('wrong external role', x => x.accountMap.mappings[3].atlasRole = 'household-reserve');
heldByBillsCredit('source and transfer amounts differ', x => row(x, 'invented-employer-receipt').amount = -1733.18);
negative('counterpart amount differs', x => row(x, 'invented-transfer-debit').amount = 1733.18);
heldByBillsCredit('non-income source', x => { row(x, 'invented-employer-receipt').is_income = false; row(x, 'invented-employer-receipt').category_name = 'Transfer'; });
negative('payroll debit', x => x.payload.transactions[0].amount = 2500, 'payroll');
negative('zero payroll', x => x.payload.transactions[0].amount = 0, 'payroll');
for (const id of ['invented-employer-receipt', 'invented-transfer-debit', 'invented-transfer-credit']) {
  const check = id === 'invented-employer-receipt' ? heldByBillsCredit : negative;
  check(id + ' pending', x => row(x, id).is_pending = true);
  check(id + ' foreign currency', x => row(x, id).currency = 'usd');
  check(id + ' contradictory', x => row(x, id).contradictoryEvidence = true);
}
negative('pending payroll', x => x.payload.transactions[0].is_pending = true, 'payroll');
negative('foreign payroll', x => x.payload.transactions[0].currency = 'usd', 'payroll');
negative('future provider payroll row', x => x.payload.transactions[0].date = '2027-01-01', 'payroll');
negative('stale receipt from previous native interval', x => {
  x.payload.transactionWindow.startDate = '2026-12-01';x.payload.transactions[0].date = '2026-12-17';
}, 'payroll');
for (const key of ['complete', 'hasMore', 'truncated']) {
  const input = fixture(); input.payload.transactionWindow[key] = key !== 'complete';
  const report = O.observe({ provider: 'lunchmoney', ...input });
  eq(unresolvedPay(report), false, key + ': incomplete packet does not qualify an income match');
}
for (const id of ['invented-employer-receipt', 'invented-transfer-debit', 'invented-transfer-credit']) {
  const input = fixture(); input.payload.transactions.push({ ...row(input, id), id: id + '-competing' });
  const out = run(input);
  secondPayUnproven(out, id + ': a competing packet');
}
// Strong employer evidence may differ from the planned amount: this gate does
// not turn a plan amount into identity or require a new net-pay estimate.
{
  const input = fixture(); input.payload.transactions.forEach(tx => { tx.amount = tx.amount > 0 ? 1733.18 : -1733.18; });
  secondPayUnproven(run(input), 'different actual net salary');
}
// A refresh rebuilds the transient gate and resolves it only through the
// incumbent supported matcher, never from its previous outcome.
{
  const [input, early] = retained[0], next = fixture('payroll', 'same-day');
  next.data = clone(early.data);
  const resolved = run(next);
  eq(Object.hasOwn(resolved.report, 'incomeReconciliation'), false, 'fresh supported occurrence resolves gate');
  eq(resolved.sim.ending, 3500, 'resolved opening is counted once');
  const again = clone(input); again.data = clone(early.data);
  eq(run(again).report.incomeReconciliation.status, 'unavailable', 'same-date refresh retains unresolved overlap');
  again.payload.transactions = [];
  eq(run(again).data.liveOverlay.operatingPlan, 'unavailable', 'missing row on same-date fetch does not resolve prior evidence');
}
// Exercise the real API projector and verify it shares Forecast's reason.
for (const [input, out] of retained) {
  const opts = OA.recommendOpts(out.data, {});
  const advice = F.recommend(out.data.plan, input.asOf, opts);
  eq(advice.weekly, null, 'recommend spend permission unavailable');
  eq(advice.sim.ending, null, 'recommend cash path unavailable');
  eq(advice.zero.ending, null, 'recommend unfunded path unavailable');
  eq(advice.knowledge.ending, null, 'master ending unavailable');
  eq(advice.paydayAllocation.available, null, 'income-backed cash allocation unavailable');
  eq(advice.paydayAllocation.liveCurrentBalance, input.amount + 1000, 'known current Bills stock survives');
  eq(advice.defaultView.balanceAfterDeductions, null, 'active period balance withheld');
  eq(F.incomeDeadline(out.data.plan, input.asOf, input.id).endingWithout, null, 'income guidance withheld');
  eq(advice.operatingPlanNote, out.data.liveOverlay.operatingPlanNote, 'one API/UI reason');
  const packet = Assistant.buildPacket({ data: out.data, asOf: input.asOf, periods: null, questionsMarkdown: '' });
  eq(packet.forecast.status, 'unavailable', 'assistant API forecast unavailable');
  eq(packet.forecast.reason, advice.operatingPlanNote, 'assistant reason agrees');
  eq(F.baselineTrajectory(out.data.plan, [], input.asOf).status, 'unavailable', 'standalone trajectory held');
  eq(Assistant.looksSanitized(packet), true, 'assistant publication sanitized');
}
{
  // Astra A3 regression (Codex P1 on #852): a posted duplicate of the early
  // employer receipt whose copies disagree must not erase the evidence that
  // withholds the scheduled income, or that income is counted twice.
  const input = fixture('amanda');
  const receipt = input.payload.transactions.find(tx => tx.id === 'invented-employer-receipt');
  input.payload.transactions.push({ ...receipt, amount: receipt.amount - 1 });
  const out = run(input);
  eq(out.report.identityEvidence.some(e => e.transition === 'posted-duplicate-conflict'), true,
    'A3: disagreeing receipt copies recorded as a conflict');
  secondPayUnproven(out, 'A3: conflicting receipt copies');
  eq(out.sim.ending, 2800.25, 'A3: projected closing cash not double-counted');
}
console.log('PASS early income uncertainty: ' + checks + ' assertions; observed cash preserved, no early settlement, native interval and API projector unavailable contract');
