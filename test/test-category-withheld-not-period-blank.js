'use strict';
/* Regression test: one unavailable or never-set Lunch Money budget category
 * must not blank the other categories or whole-period balances that do not
 * depend on it.
 *
 * Invented data only. Every expected amount is hand-worked from the inputs:
 *   Biweekly pay $1,400 (2026-10-09), opening $2,500, asOf 2026-10-14, no bills.
 *   Month length = 365.25 / 12 = 30.4375 days; payday factor = 14 / 30.4375.
 *   - groceries (essential):     $1,000/mo -> $459.96/payday, spent $42.50 -> left $417.46
 *   - fuel (essential):            $200/mo ->  $91.99/payday, spent $20.00 -> left  $71.99
 *   - restaurants (discretionary): $300/mo -> $137.99/payday, spent $15.00 -> left $122.99
 *   Control total hold = 459.96 + 91.99 + 137.99 = 689.94;
 *   Control Balance After Deductions = 1400 - 689.94 = 710.06;
 *   Total observed spent = 42.50 + 20.00 + 15.00 = 77.50.
 *
 *   node test/test-category-withheld-not-period-blank.js
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../public/forecast.js');
const H = require('./acceptance/harness.js');
const { withInventedCards } = require('./lib/invented-card-evidence');

const shell = (() => {
  const s = { window: {}, location: { search: '' }, URLSearchParams, Intl, Map, Number, String, Object, Array, JSON, Math, console };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-shell.js'), 'utf8'), s);
  return s.window.StackBlocks;
})();
globalThis.StackBlocks = shell;
const StackCards = require('../public/stack-cards.js');
const StackWaterfall = require('../public/stack-waterfall.js');

let failures = 0;
let checks = 0;
const ok = (cond, label, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' — ' + detail : ''}`);
};
const near = (a, b) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 0.005;
const cent = n => Math.round(n * 100) / 100;
const MONTH_DAYS = 365.25 / 12;
const GROCERIES_PLAN = cent(1000 * 14 / MONTH_DAYS);    // 459.96
const FUEL_PLAN = cent(200 * 14 / MONTH_DAYS);          // 91.99
const RESTAURANTS_PLAN = cent(300 * 14 / MONTH_DAYS);   // 137.99
const CONTROL_HOLD = cent(GROCERIES_PLAN + FUEL_PLAN + RESTAURANTS_PLAN); // 689.94
const CONTROL_BAD = cent(1400 - CONTROL_HOLD);          // 710.06

const P = (start, end, budgeted) => ({ start, end, budgeted, level: budgeted == null ? null : 'group' });
const OCT = ['2026-10-01', '2026-10-31'];
const NOV = ['2026-11-01', '2026-11-30'];

function buildWorld(byRow, opts = {}) {
  const w = H.baseWorld('2026-10-14');
  w.debts = withInventedCards(w.asOf, w.debts || []);
  w.budget = [
    { id: 'groceries', label: 'Groceries', class: 'essential', from: ['Groceries'], plannedPayday: 400, plannedMonthly: null },
    { id: 'fuel', label: 'Fuel', class: 'essential', from: ['Fuel'], plannedPayday: 80, plannedMonthly: null },
    { id: 'restaurants', label: 'Restaurants', class: 'discretionary', from: ['Restaurants'], plannedPayday: null, plannedMonthly: null },
    ...(opts.extraCategories || []),
  ];
  w.transactions = [
    H.lm({ id: 810001, date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ id: 810002, date: '2026-10-10', amount: 42.5, category: 'Groceries', account: 'chequing-a', payee: 'Invented market' }),
    H.lm({ id: 810003, date: '2026-10-11', amount: 20, category: 'Fuel', account: 'chequing-a', payee: 'Invented fuel stop' }),
    H.lm({ id: 810004, date: '2026-10-12', amount: 15, category: 'Restaurants', account: 'chequing-a', payee: 'Invented diner' }),
  ];
  const { data, packet } = H.dataOf(w);
  const block = byRow ? {
    source: 'provider-observe:lunchmoney', status: 'read', granularity: 'month', quantity: 1, anchorDate: '2026-01-01',
    byRow,
  } : null;
  const plan = block ? F.withLunchMoneyBudgets(data.plan, block, data.meta.asOf) : data.plan;
  if (opts.mutatePlan) opts.mutatePlan(plan);
  const advice = F.recommend(plan, data.meta.asOf, { currentPeriodActuals: packet, debts: data.debts });
  const active = advice.payPeriodViews.find(p => p.role === 'active');
  const next = advice.payPeriodViews.find(p => p.timelineRole === 'next');
  return { data, plan, packet, advice, active, next };
}

const rowOf = (period, id) => ((period && period.householdBudget) || []).find(r => r && r.id === id) || null;
const budgetCardHtml = (ctx) => {
  const html = StackCards.buildCardsHTML(ctx);
  const start = html.indexOf('data-stack-card="budget"');
  return start >= 0 ? html.slice(start, html.indexOf('</details>', start) + 10) : '';
};
const rowSlice = (cardHtml, label) => {
  const match = cardHtml.split('<li class="sc-row').slice(1).find(s => s.includes('>' + label + '<'));
  return match ? match.split('</li>')[0] : '';
};

const CONTROL_ROWS = {
  groceries: { status: 'read', periods: [P(...OCT, 1000), P(...NOV, 1000)] },
  fuel: { status: 'read', periods: [P(...OCT, 200), P(...NOV, 200)] },
  restaurants: { status: 'read', periods: [P(...OCT, 300), P(...NOV, 300)] },
};

const control = buildWorld(CONTROL_ROWS);

console.log('\n=== 0. Control: all budget categories set ===');
{
  ok(near(control.active.budgetHold, CONTROL_HOLD), `control hold is ${CONTROL_HOLD}`, String(control.active.budgetHold));
  ok(near(control.active.balanceAfterDeductions, CONTROL_BAD), `control BAD is ${CONTROL_BAD}`, String(control.active.balanceAfterDeductions));
  ok(near(control.active.stackSummary.surplus.amount, CONTROL_BAD), `control surplus is ${CONTROL_BAD}`, String(control.active.stackSummary.surplus.amount));
}

console.log('\n=== 1. One never-set calendar category among valid ones ===');
{
  const w = buildWorld({
    ...CONTROL_ROWS,
    restaurants: { status: 'read', periods: [P(...OCT, null), P(...NOV, null)] },
  });
  const ctxActive = { data: w.data, plan: w.plan, recommendation: w.advice, selectedPeriodKey: w.active.start, Forecast: F };
  const ctxNext = { data: w.data, plan: w.plan, recommendation: w.advice, selectedPeriodKey: w.next.start, Forecast: F };

  // Never-set row shows "—", preserves spent, withholds its own target/hold/remaining.
  const restActive = rowOf(w.active, 'restaurants');
  const restNext = rowOf(w.next, 'restaurants');
  ok(restActive && restActive.planned === null && restActive.hold === null && restActive.remaining === null
    && restActive.spent === 15 && restActive.withheldReason === 'ledger-budget-unavailable',
    'never-set row preserves observed spent (15) and withholds its own target/hold/remaining', JSON.stringify(restActive));
  ok(restNext && restNext.planned === null && restNext.hold === null && restNext.withheldReason === 'ledger-budget-unavailable',
    'next period never-set row withholds its own target/hold', JSON.stringify(restNext));

  // Valid rows keep their exact targets, spent, remaining, and hold.
  for (const [id, expPlan, expSpent, expLeft] of [
    ['groceries', GROCERIES_PLAN, 42.5, cent(GROCERIES_PLAN - 42.5)],
    ['fuel', FUEL_PLAN, 20, cent(FUEL_PLAN - 20)],
  ]) {
    const r = rowOf(w.active, id);
    ok(r && near(r.planned, expPlan) && near(r.spent, expSpent) && near(r.remaining, expLeft) && near(r.hold, expPlan) && !r.withheldReason,
      `active ${id} keeps planned=${expPlan}, spent=${expSpent}, remaining=${expLeft}, hold=${expPlan}`, JSON.stringify(r));
    const rn = rowOf(w.next, id);
    ok(rn && near(rn.planned, expPlan) && near(rn.remaining, expPlan) && near(rn.hold, expPlan) && !rn.withheldReason,
      `next ${id} keeps planned=${expPlan}, remaining=${expPlan}, hold=${expPlan}`, JSON.stringify(rn));
  }

  // Rendered Stack Budget card: never-set row shows "—"; valid rows keep targets in BOTH active and next periods; head shows "to confirm".
  const cardActive = budgetCardHtml(ctxActive);
  const cardNext = budgetCardHtml(ctxNext);
  ok(rowSlice(cardActive, 'Eating out').includes('$15') && rowSlice(cardActive, 'Eating out').includes('—'),
    'active Budget card: never-set row shows $15 / —', rowSlice(cardActive, 'Eating out'));
  ok(rowSlice(cardActive, 'Groceries').includes('$43') && rowSlice(cardActive, 'Groceries').includes('$460'),
    'active Budget card: valid Groceries row keeps $43 / $460', rowSlice(cardActive, 'Groceries'));
  ok(rowSlice(cardActive, 'Fuel').includes('$20') && rowSlice(cardActive, 'Fuel').includes('$92'),
    'active Budget card: valid Fuel row keeps $20 / $92', rowSlice(cardActive, 'Fuel'));
  ok(rowSlice(cardNext, 'Groceries').includes('$460') && rowSlice(cardNext, 'Fuel').includes('$92'),
    'next Budget card: valid rows keep their targets ($460, $92), not blanked',
    JSON.stringify([rowSlice(cardNext, 'Groceries'), rowSlice(cardNext, 'Fuel')]));
  ok(rowSlice(cardNext, 'Eating out').includes('—'),
    'next Budget card: never-set row shows —', rowSlice(cardNext, 'Eating out'));
  const activeHead = cardActive.split('</summary>')[0];
  const nextHead = cardNext.split('</summary>')[0];
  // Wording: a withheld total prints the withheld dash (not words). Active head keeps the one figure it knows (spent $78) and
  // prints no budget figure; the next head's figure is the dash.
  ok(/<span class="sc-f">\$78<\/span>/.test(activeHead) && !/\$0\b/.test(activeHead) && !/\$\d[\d,]*\.?\d* *\/ *\$/.test(activeHead),
    'active Budget card head keeps spent ($78) and prints no total budget figure (withheld)', activeHead);
  ok(/<span class="sc-f">—<\/span>/.test(nextHead) && !/\$\d/.test(nextHead.replace(/<[^>]*>/g, ' ')),
    'next Budget card head prints the withheld dash for the total budget', nextHead);

  // Totals that include the withheld category stay null and read "to confirm".
  ok(w.active.budgetHold === null && w.active.budgetHoldStatus === 'to-confirm',
    'active budgetHold is null with budgetHoldStatus "to-confirm"',
    JSON.stringify({ hold: w.active.budgetHold, status: w.active.budgetHoldStatus }));
  ok(w.active.budgetProgress.household.planned.amount === null
    && w.active.budgetProgress.household.planned.status === 'to-confirm',
    'active household planned total is null with status "to-confirm"',
    JSON.stringify(w.active.budgetProgress.household.planned));
  ok(near(w.active.budgetProgress.household.actual.amount, 77.5)
    && w.active.budgetProgress.household.actual.trust === 'calculated',
    'active household actual total stays 77.5 (calculated)',
    JSON.stringify(w.active.budgetProgress.household.actual));
  ok(w.active.balanceAfterDeductions === null && w.active.afterHouseholdBudget === null
    && w.active.plannedPeriodClose === null && w.active.stackSummary.surplus.amount === null
    && w.active.stackSummary.surplus.status === 'to-confirm',
    'totals that subtract budgetHold stay null and surplus carries status "to-confirm"',
    JSON.stringify(w.active.stackSummary.surplus));

  // Rendered Stack Waterfall: Budget line and Surplus slab show "to confirm", never $0 or blank.
  const wfActive = StackWaterfall.html(ctxActive, { creditOpen: false });
  const budgetLine = (wfActive.match(/data-row="budget"[\s\S]*?<\/li>/) || [''])[0];
  const surplusSlab = (wfActive.match(/data-row="surplus"[\s\S]*?<\/div>\s*<\/section>/) || [''])[0];
  ok(/data-source="budgetHold" data-unpublished="true"><\/span><span class="wf-dash" role="img" aria-label="not available">—<\/span>/.test(budgetLine) && !/\$\d/.test(budgetLine),
    'waterfall Budget line prints the withheld dash (not blank, not $0)', budgetLine);
  ok(/data-source="stackSummary.surplus.amount" data-unpublished="true"><\/span><span class="wf-dash" role="img" aria-label="not available">—<\/span>/.test(surplusSlab) && !/\$\d/.test(surplusSlab),
    'waterfall Surplus slab prints the withheld dash (not $0)', surplusSlab);

  // Actuals coverage is NOT falsely lost; independent balances are NOT all null.
  ok(w.active.householdActualsUnavailable !== true,
    'active period does NOT falsely set householdActualsUnavailable', String(w.active.householdActualsUnavailable));
  ok(w.next.householdActualsUnavailable !== true,
    'next period does NOT falsely set householdActualsUnavailable', String(w.next.householdActualsUnavailable));
  ok(w.active.opening === 2500 && w.active.incomeTotal === 1400 && w.active.afterBills === 1400
    && w.active.leftover.currentBalance === 2500 && w.active.leftover.afterBills === 1400,
    'active pre-budget balances stay published (opening 2500, income 1400, afterBills 1400)');
  ok(w.advice.defaultView.currentBalance === 2500 && w.advice.defaultView.afterBills === 2500
    && typeof w.advice.defaultView.afterHouseholdBudget === 'number'
    && typeof w.advice.paydayAllocation.allocatedTotal === 'number'
    && typeof w.advice.paydayAllocation.unallocated === 'number',
    'defaultView & paydayAllocation balances are NOT blanked when a discretionary category is never-set',
    JSON.stringify({
      dvAfterBudget: w.advice.defaultView.afterHouseholdBudget,
      allocTotal: w.advice.paydayAllocation.allocatedTotal,
      unallocated: w.advice.paydayAllocation.unallocated,
    }));
}

console.log('\n=== 2. One never-set non-calendar group (e.g. invented Interest group) does NOT blank period balances ===');
{
  const w = buildWorld({
    ...CONTROL_ROWS,
    'invented-interest': { status: 'read', periods: [P(...OCT, null), P(...NOV, null)] },
  }, {
    extraCategories: [
      { id: 'invented-interest', label: 'Invented interest', class: 'discretionary', from: ['Interest'], plannedMonthly: null },
    ],
  });
  ok(near(w.active.budgetHold, CONTROL_HOLD),
    `active budgetHold stays ${CONTROL_HOLD} (non-calendar group is not in household hold)`, String(w.active.budgetHold));
  ok(near(w.active.balanceAfterDeductions, CONTROL_BAD) && near(w.active.afterHouseholdBudget, CONTROL_BAD)
    && near(w.active.stackSummary.surplus.amount, CONTROL_BAD),
    `active BAD and surplus stay ${CONTROL_BAD}`,
    JSON.stringify({ bad: w.active.balanceAfterDeductions, surplus: w.active.stackSummary.surplus.amount }));
  ok(typeof w.active.plannedPeriodClose === 'number' && typeof w.next.opening === 'number'
    && near(w.next.budgetHold, CONTROL_HOLD) && near(w.next.balanceAfterDeductions, CONTROL_BAD)
    && typeof w.next.paydaySweep === 'number',
    'active close and next period opening, hold, BAD, and sweep all stay published',
    JSON.stringify({ close: w.active.plannedPeriodClose, nextOpen: w.next.opening, nextBad: w.next.balanceAfterDeductions, sweep: w.next.paydaySweep }));
  ok(w.active.householdActualsUnavailable !== true && w.active.budgetHoldStatus === undefined,
    'no false coverage loss or to-confirm flag when every printed category is valid');
}

console.log('\n=== 3. Unavailable category beside valid ones: valid row figures stay independent ===');
{
  // 3a: discretionary unavailable (group-id-missing) beside valid groceries & fuel
  const w = buildWorld({
    ...CONTROL_ROWS,
    restaurants: { status: 'unavailable', reason: 'group-id-missing' },
  });
  for (const id of ['groceries', 'fuel']) {
    const a = rowOf(w.active, id), c = rowOf(control.active, id);
    ok(a.planned === c.planned && a.spent === c.spent && a.remaining === c.remaining
      && a.overspend === c.overspend && a.hold === c.hold && a.withheldReason === c.withheldReason,
      `3a: ${id} row figures match control identically`, JSON.stringify({ got: [a.planned, a.spent, a.remaining, a.hold], exp: [c.planned, c.spent, c.remaining, c.hold] }));
  }
  ok(w.active.budgetHold === null && w.active.budgetHoldStatus === 'to-confirm'
    && w.active.balanceAfterDeductions === null && w.active.stackSummary.surplus.status === 'to-confirm',
    '3a: totals including unavailable category stay null and read "to confirm"');

  // 3b: essential category (groceries) unavailable beside valid fuel & restaurants
  const wEss = buildWorld({
    ...CONTROL_ROWS,
    groceries: { status: 'unavailable', reason: 'group-id-missing' },
  });
  for (const id of ['fuel', 'restaurants']) {
    const a = rowOf(wEss.active, id), c = rowOf(control.active, id);
    ok(a.planned === c.planned && a.spent === c.spent && a.remaining === c.remaining
      && a.overspend === c.overspend && a.hold === c.hold && a.withheldReason === c.withheldReason,
      `3b: ${id} row figures match control identically even when essential groceries is unavailable`,
      JSON.stringify({ got: [a.planned, a.spent, a.remaining, a.hold], exp: [c.planned, c.spent, c.remaining, c.hold] }));
  }
  const gRow = rowOf(wEss.active, 'groceries');
  ok(gRow && gRow.planned === null && gRow.hold === null && gRow.spent === 42.5
    && gRow.withheldReason === 'ledger-budget-unavailable',
    '3b: unavailable essential groceries keeps spent (42.5) and withholds target/hold');
  ok(wEss.advice.paydayAllocation.status === 'unavailable' && wEss.advice.paydayAllocation.allocatedTotal === null,
    '3b: paydayAllocation (which includes essential groceries) stays withheld — never treats unavailable essential as $0',
    JSON.stringify({ status: wEss.advice.paydayAllocation.status, alloc: wEss.advice.paydayAllocation.allocatedTotal }));
}

console.log('\n=== 4. Whole-plan holds remain genuinely whole-plan ===');
{
  const badPlan = buildWorld(null, {
    mutatePlan: p => { p.budget.categories[0].plannedPayday = 'tbd'; },
  });
  ok(badPlan.advice.scheduledAmounts.status === 'unavailable'
    && badPlan.active.budgetHold === null && badPlan.active.balanceAfterDeductions === null
    && badPlan.active.householdActualsUnavailable === true
    && badPlan.advice.paydayAllocation.status === 'unavailable',
    'malformed plan target keeps whole-plan targetsInvalid hold');

  const undatedOther = buildWorld(null, {
    extraCategories: [{ id: 'other-spend', label: 'Other spend', class: 'discretionary', plannedPayday: 200 }],
  });
  ok(undatedOther.advice.scheduledAmounts.status === 'unavailable'
    && undatedOther.active.budgetHold === null && undatedOther.active.balanceAfterDeductions === null
    && undatedOther.active.householdActualsUnavailable === true
    && undatedOther.advice.paydayAllocation.status === 'unavailable',
    'undated Other payday target keeps whole-plan targetsInvalid hold');
}

console.log(`\ntest-category-withheld-not-period-blank: ${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
