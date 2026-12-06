'use strict';
// C1 (acceptance 7.6): a dropped household row withholds the one budget
// category it belongs to, and every total that sums it, never a precise
// figure missing the row. Any doubt about the row's category keeps main's
// global withhold. Invented household from test/acceptance/harness.js,
// through the real observer (scripts/provider-observe.js via live-plan) and
// Forecast; no household figure enters this file.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness.js');
const F = require('../public/forecast.js');

const DROP = { date: '2026-10-11', amount: 'unavailable', category: 'Groceries', payee: 'Invented grocer B',
  originalName: 'INVENTED GROCER B 4521' };
function run(extra, patch) {
  const w = H.baseWorld();
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ date: '2026-10-10', amount: 40, category: 'Groceries', payee: 'Invented grocer A' }),
    H.lm({ date: '2026-10-12', amount: 25.5, category: 'Restaurants', payee: 'Invented diner' }),
    ...extra.map(fields => H.lm(fields))];
  if (patch) patch(w);
  const { data, packet, error } = H.dataOf(w);
  assert.equal(error, null, 'the observation is applied');
  const opts = { debts: data.debts, currentPeriodActuals: packet };
  const advice = F.recommend(data.plan, w.asOf, opts);
  const period = advice.payPeriodViews.find(r => r.start === '2026-10-09');
  const action = F.currentPeriodAction(data.plan, w.asOf, opts);
  const row = id => period.householdBudget.find(r => r.id === id);
  return { packet, period, action, row, advice };
}
// Every total that sums Groceries. Hand expectation: none is a number.
function totalsUnknown(r, why) {
  assert.equal(r.period.balanceAfterDeductions ?? null, null, why + ': Balance After Deductions is not a number');
  assert.equal(r.period.balanceAfterDeductionsTrust, 'unavailable', why + ': Balance After Deductions is Unknown');
  assert.equal(r.period.budgetProgress.household.actual.amount, null, why + ': the Household total is Unknown');
  assert.equal(r.period.budgetProgress.household.actual.trust, 'unavailable');
  assert.equal(r.period.afterHouseholdBudget ?? null, null, why + ': the household remainder is not a number');
  assert.notEqual(r.period.fromTodayFunding.status, 'ready', why + ': From-today funding is not published');
  assert.equal(r.period.fromTodayFunding.availableNow ?? null, null, why + ': available now is not a number');
  assert.equal(r.action.remainingClaim, 'unavailable', why + ': the payday category remaining is withheld');
  const groceries = (r.action.categories || []).find(c => c.id === 'groceries');
  assert.ok(!groceries || groceries.remaining == null, why + ': payday Groceries remaining is not a number');
  const later = r.advice.payPeriodViews.filter(v => v.start > '2026-10-09');
  assert.ok(later.length > 0 && later.every(v => v.balanceAfterDeductionsTrust !== 'calculated'),
    why + ': the forward walk never reads the withheld hold as calculated');
}
let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('  PASS  ' + name); };

console.log('\n=== C1. a dropped row with a certain category withholds that category only ===');
const base = run([]);
check('control: with no drop, every figure is precise', () => {
  assert.equal(base.packet.transactionCoverage, 'complete');
  assert.equal(base.packet.droppedCategoryRows, undefined);
  assert.equal(base.row('groceries').spent, 40);
  assert.equal(base.row('restaurants').spent, 25.5);
  assert.equal(base.period.budgetProgress.household.actual.amount, 65.5);
});
const local = run([DROP]);
check('the stamp still reads incomplete and names only the dropped category', () => {
  assert.equal(local.packet.transactionCoverage, 'incomplete', 'never "complete" with a dropped row');
  assert.equal(local.packet.coverageExceptCategories, true);
  assert.deepEqual(local.packet.droppedCategoryRows, [{ date: '2026-10-11', categoryId: 'groceries', reason: 'amount-unreadable' }]);
});
check('privacy: droppedCategoryRows carries no amount, payee, merchant or provider id', () => {
  for (const row of local.packet.droppedCategoryRows) assert.deepEqual(Object.keys(row).sort(), ['categoryId', 'date', 'reason']);
  const blob = JSON.stringify(local.packet.droppedCategoryRows);
  for (const leak of ['Invented grocer B', 'INVENTED GROCER B', '4521', '"unavailable"', 'payee', 'merchant', 'providerTransactionId', 'tx-'])
    assert.ok(!blob.includes(leak), 'no ' + leak);
});
check('Groceries is Unknown; Eating out (25.50 of 100) stays precise', () => {
  const g = local.row('groceries'), e = local.row('restaurants');
  assert.equal(g.spent, null); assert.equal(g.remaining, null); assert.equal(g.overspend, null);
  assert.equal(g.withheldReason, 'dropped-row');
  assert.equal(e.spent, 25.5); assert.equal(e.remaining, 74.5);
});
check('every total that sums Groceries is Unknown', () => totalsUnknown(local, 'localised drop'));
// The same totals under main's global withhold (an undated drop): identical,
// so localising moves no total, only the unaffected category rows.
const global = run([{ ...DROP, date: 'not-a-date' }]);
check('totals equal the global withhold exactly', () => {
  for (const key of ['balanceAfterDeductions', 'balanceAfterDeductionsTrust', 'afterHouseholdBudget'])
    assert.deepEqual(local.period[key], global.period[key], key);
  assert.deepEqual(local.period.budgetProgress.household, global.period.budgetProgress.household);
  assert.deepEqual([local.period.fromTodayFunding.status, local.period.fromTodayFunding.availableNow],
    [global.period.fromTodayFunding.status, global.period.fromTodayFunding.availableNow]);
  assert.equal(local.action.remainingClaim, global.action.remainingClaim);
});
check('a drop in an earlier period leaves this period precise; that period stays withheld', () => {
  const r = run([{ ...DROP, date: '2026-09-20' }]);
  assert.deepEqual(r.packet.droppedCategoryRows, [{ date: '2026-09-20', categoryId: 'groceries', reason: 'amount-unreadable' }]);
  assert.equal(r.row('groceries').spent, 40, 'the open period has no drop');
  const closed = r.advice.payPeriodViews.find(v => v.start === '2026-09-25');
  const priorGroceries = closed && closed.householdBudget.find(x => x.id === 'groceries');
  assert.ok(!priorGroceries || priorGroceries.spent == null, 'the period holding the drop is not precise');
});

// #2213: a posted row in another currency is a dropped row too. Invented inputs: a 40.00 Groceries debit in
// USD beside the control rows (Groceries 40.00 and Eating out 25.50 of a 100.00 budget). Hand expectation: only
// Groceries is withheld (Unknown), Eating out stays 25.50 spent and 74.50 left, and every total that sums Groceries
// is Unknown, exactly as for the unreadable amount above.
console.log('\n=== #2213. a posted row in another currency withholds its own category only ===');
const FOREIGN = { date: '2026-10-11', amount: 40, category: 'Groceries', payee: 'Invented grocer B',
  originalName: 'INVENTED GROCER B 4521', raw: { currency: 'usd' } };
const foreign = run([FOREIGN]);
check('foreign currency: the stamp reads incomplete and names only the dropped category, with its own reason', () => {
  assert.equal(foreign.packet.transactionCoverage, 'incomplete', 'never "complete" with a foreign-currency row');
  assert.equal(foreign.packet.coverageExceptCategories, true);
  assert.deepEqual(foreign.packet.droppedCategoryRows, [{ date: '2026-10-11', categoryId: 'groceries', reason: 'currency-unconfirmed' }]);
  assert.deepEqual(foreign.packet.transactionCoverageCauses, ['category-row-dropped']);
});
check('foreign currency: privacy, the dropped-row record carries only category, date and reason', () => {
  for (const row of foreign.packet.droppedCategoryRows) assert.deepEqual(Object.keys(row).sort(), ['categoryId', 'date', 'reason']);
  const blob = JSON.stringify(foreign.packet.droppedCategoryRows);
  for (const leak of ['Invented grocer B', 'INVENTED GROCER B', '4521', 'usd', 'USD', 'payee', 'merchant'])
    assert.ok(!blob.includes(leak), 'no ' + leak);
});
check('foreign currency: Groceries is Unknown; Eating out (25.50 of 100) stays precise', () => {
  const g = foreign.row('groceries'), e = foreign.row('restaurants');
  assert.equal(g.spent, null); assert.equal(g.remaining, null); assert.equal(g.overspend, null);
  assert.equal(g.withheldReason, 'dropped-row');
  assert.equal(e.spent, 25.5); assert.equal(e.remaining, 74.5);
});
check('foreign currency: every total that sums Groceries is Unknown, equal to the unreadable-amount result', () => {
  totalsUnknown(foreign, 'foreign currency');
  for (const key of ['balanceAfterDeductions', 'balanceAfterDeductionsTrust', 'afterHouseholdBudget'])
    assert.deepEqual(foreign.period[key], local.period[key], key);
  assert.deepEqual(foreign.period.budgetProgress.household, local.period.budgetProgress.household);
  assert.equal(foreign.action.remainingClaim, local.action.remainingClaim);
});
check('foreign currency: the observation is still applied, so the page is not blanked', () => {
  assert.equal(foreign.packet.droppedCategoryRows.length, 1);
  assert.ok(foreign.period.householdBudget.length >= 2, 'the other category rows are still printed');
});
check('foreign currency: the same row in a closed earlier period leaves this period precise', () => {
  const r = run([{ ...FOREIGN, date: '2026-09-20' }]);
  assert.deepEqual(r.packet.droppedCategoryRows, [{ date: '2026-09-20', categoryId: 'groceries', reason: 'currency-unconfirmed' }]);
  assert.equal(r.row('groceries').spent, 40, 'the open period has no foreign row');
  assert.equal(r.row('restaurants').spent, 25.5);
});
check('control: a row with no readable currency keeps the global withhold, never a localised hold', () => {
  const r = run([{ ...FOREIGN, raw: { currency: '' } }]);
  assert.notEqual(r.packet.transactionCoverage, 'complete');
  assert.equal(r.packet.droppedCategoryRows, undefined, 'no droppedCategoryRows');
  assert.equal(r.packet.coverageExceptCategories, undefined);
  assert.equal(r.row('restaurants').spent, null, 'Eating out is withheld too, as on main');
  totalsUnknown(r, 'blank currency');
});

console.log('\n=== C1. any doubt about the category keeps the global withhold (as on main) ===');
const fallbacks = [
  ['undated row', [{ ...DROP, date: 'not-a-date' }]],
  ['no provider category', [{ ...DROP, category: null }]],
  ['Uncategorised category', [{ ...DROP, category: 'Uncategorised' }]],
  ['category with no budget row', [{ ...DROP, category: 'Gifts' }]],
  ['transfer category', [{ ...DROP, category: 'Transfer' }]],
  ['income category', [{ ...DROP, category: 'Payroll' }]],
  ['pending row', [{ ...DROP, pending: true }]],
  ['card-payment kind', [{ ...DROP, raw: { kind: 'payment' } }]],
  ['split child', [{ ...DROP, raw: { parent_id: 700001 } }]],
  // LM v2 (spec 2.11.2): a split piece carries split_parent_id, a split
  // parent is_split_parent. Each is excluded as split identity, as the v1
  // parent_id piece above is (BACKLOG, LM v2 split pieces).
  ['v2 split piece (split_parent_id)', [{ ...DROP, raw: { split_parent_id: 700002 } }]],
  ['v2 split parent (is_split_parent)', [{ ...DROP, raw: { is_split_parent: true } }]],
  ['v2 group child (group_parent_id), as before', [{ ...DROP, raw: { group_parent_id: 700003 } }]],
];
for (const [name, extra] of fallbacks) {
  check(name + ': no localisation, every category withheld', () => {
    const r = run(extra);
    assert.notEqual(r.packet.transactionCoverage, 'complete');
    assert.equal(r.packet.droppedCategoryRows, undefined, 'no droppedCategoryRows');
    assert.equal(r.packet.coverageExceptCategories, undefined);
    assert.equal(r.row('restaurants').spent, null, 'Eating out is withheld too, as on main');
    assert.equal(r.row('groceries').spent, null);
    totalsUnknown(r, name);
  });
}
check('v2 split identity never feeds the group-parent rules, and nothing double-counts', () => {
  // A readable v2 split piece: Groceries 40 (control) + 10 = 50, counted once.
  const r = run([{ date: '2026-10-11', amount: 10, category: 'Groceries', payee: 'Invented grocer C',
    raw: { split_parent_id: 700004 } }]);
  const piece = r.packet.transactions.find(tx => tx.amount === 10);
  assert.ok(piece, 'the split piece is in the packet');
  assert.equal(piece.parentId ?? null, null, 'a v2 split piece gets no group-parent link');
  assert.equal(piece.isGroup, false, 'and is not a group');
  assert.equal(Object.hasOwn(piece, 'splitIdentity'), false, 'the served packet row never carries the split identity');
  assert.equal(r.packet.transactionCoverage, 'complete', 'a readable split piece drops nothing');
  assert.equal(r.row('groceries').spent, 50, 'Groceries 40 + 10 = 50: the piece counts once');
  assert.equal(r.period.budgetProgress.household.actual.amount, 75.5, 'Household 65.5 + 10 = 75.5');
  // A v2 group child keeps its group-parent link exactly as before.
  const g = run([{ date: '2026-10-11', amount: 10, category: 'Groceries', payee: 'Invented grocer D',
    raw: { group_parent_id: 700005 } }]);
  const child = g.packet.transactions.find(tx => tx.amount === 10);
  assert.ok(child && child.parentId != null, 'a v2 group child keeps its parent link');
});
check('no provider id: the observation is refused outright (as on main), never localised', () => {
  const w = H.baseWorld();
  w.transactions = [H.lm({ ...DROP, omitId: true })];
  const r = H.dataOf(w);
  assert.match(String(r.error && r.error.message), /stable id/);
  assert.equal(r.packet, null);
});
check('savings reserve account: never localised (coverage as on main for that account)', () => {
  // Pre-existing on main: a dropped row on the reserve does not reach the
  // household coverage stamp at all (reported separately). This PR only
  // proves it is never localised to a household category.
  // Savings is a reserve only when a Savings pool is configured (the harness
  // observes an unconfigured Savings as household cash, as production does).
  const r = run([{ ...DROP, account: 'savings' }], w => { w.savingsPool = {}; });
  assert.equal(r.packet.droppedCategoryRows, undefined);
  assert.equal(r.packet.coverageExceptCategories, undefined);
});
// Review 6700786928 finding 2: a drop whose category is a named plan
// category the Budget printer does not emit as its own row (not a calendar
// category, or one with no payday target) must not localise, or the totals
// would go precise around a row nobody withheld.
for (const [name, budget, drop] of [
  ['named non-calendar category (Gifts budget row)',
    [{ id: 'gifts', label: 'Gifts', class: 'discretionary', plannedPayday: 50, confidence: 'confirmed', from: ['Gifts'] }],
    { ...DROP, category: 'Gifts', payee: 'Invented shop', originalName: 'INVENTED SHOP' }],
  ['calendar category with no payday target (Fuel)',
    [{ id: 'fuel', label: 'Fuel', class: 'essential', confidence: 'confirmed', from: ['Fuel'] }],
    { ...DROP, category: 'Fuel', payee: 'Invented gas', originalName: 'INVENTED GAS' }],
]) {
  check(name + ': not localised by the printer; every total equals the global withhold', () => {
    const patch = w => w.budget.push(...budget);
    const r = run([drop], patch);
    const g = run([{ ...drop, date: 'not-a-date' }], patch);
    assert.equal(r.row('restaurants').spent, null, 'Eating out is withheld, as on main');
    assert.equal(r.row('groceries').spent, null);
    totalsUnknown(r, name);
    for (const key of ['balanceAfterDeductions', 'balanceAfterDeductionsTrust', 'afterHouseholdBudget'])
      assert.deepEqual(r.period[key], g.period[key], key);
    assert.deepEqual(r.period.budgetProgress.household, g.period.budgetProgress.household);
    assert.deepEqual([r.period.fromTodayFunding.status, r.period.fromTodayFunding.availableNow],
      [g.period.fromTodayFunding.status, g.period.fromTodayFunding.availableNow]);
  });
}
check('another coverage gap alongside a certain drop: global withhold', () => {
  const r = run([DROP, { date: '2026-10-13', amount: 5, category: 'Groceries', payee: 'Invented mystery', account: 'not-mapped', providerAccountId: 9999 }]);
  assert.equal(r.packet.droppedCategoryRows, undefined);
  assert.equal(r.row('restaurants').spent, null);
  totalsUnknown(r, 'second gap');
});
check('a packet claiming localised drops for a category outside the plan: global withhold', () => {
  const plan = run([DROP]);
  const opts = { debts: [], currentPeriodActuals: { ...plan.packet, droppedCategoryRows: [{ date: '2026-10-11', categoryId: 'not-a-budget-row', reason: 'amount-unreadable' }] } };
  const w = H.baseWorld();
  const data = H.dataOf(Object.assign(w, { transactions: [] })).data;
  const view = F.recommend(data.plan, w.asOf, opts).payPeriodViews.find(v => v.start === '2026-10-09');
  assert.equal(view.householdBudget.find(x => x.id === 'restaurants').spent, null);
});
check('a packet claiming a localised drop on an impossible date (2026-02-31): global withhold', () => {
  const plan = run([DROP]);
  const opts = { debts: [], currentPeriodActuals: { ...plan.packet, droppedCategoryRows: [{ date: '2026-02-31', categoryId: 'groceries', reason: 'amount-unreadable' }] } };
  const w = H.baseWorld();
  const data = H.dataOf(Object.assign(w, { transactions: [] })).data;
  const view = F.recommend(data.plan, w.asOf, opts).payPeriodViews.find(v => v.start === '2026-10-09');
  assert.equal(view.householdBudget.find(x => x.id === 'restaurants').spent, null);
  assert.equal(view.balanceAfterDeductionsTrust, 'unavailable');
});
check('consumers reading the stamp alone still withhold, exactly as under the global withhold', () => {
  assert.equal(local.packet.transactionCoverage, 'incomplete');
  // currentPeriodAction reads coverage without the opt-in.
  assert.equal(local.action.remainingClaim, 'unavailable');
  assert.equal(local.action.remainingClaim, global.action.remainingClaim);
  // Card coverage reads the stamp alone: same publication as the global withhold.
  const card = r => F.visaPaymentReconciliation(r.packet.transactions,
    { plan: H.dataOf(Object.assign(H.baseWorld(), { transactions: [] })).data.plan, asOf: '2026-10-14', packet: r.packet, debts: [] });
  assert.deepEqual([card(local).status, card(local).reservedCash], [card(global).status, card(global).reservedCash]);
});

console.log(`\nAll ${passed} dropped-row category proofs passed.`);
