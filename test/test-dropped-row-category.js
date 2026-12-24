'use strict';
// RP-BUDGET re-point (amendment 3.1-1): see withoutSubtotal / the Fuel check below.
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
// RP-BUDGET re-point, amendment rule 3.1-1 (uncertainty stays local: a partly known total is labelled Subtotal,
// unsupported amounts show a dash). A localised drop now also publishes household.knownSubtotal (the known rows only)
// and carries the known rows as evidence; the complete actual stays Unknown. The household block is therefore compared
// with the global withhold on every figure except that Subtotal, its evidence (and includesPending) and its reason wording.
const withoutSubtotal = h => {
  const copy = JSON.parse(JSON.stringify(h));
  delete copy.knownSubtotal;
  // includesPending describes the known-row evidence list, which only the localised block carries.
  if (copy.actual) { delete copy.actual.evidence; delete copy.actual.reason; delete copy.actual.includesPending; }
  return copy;
};
function assertEvidence(local, global, amount, rows) {
  assert.deepEqual(local.knownSubtotal, { amount, trust: 'estimated', completeness: 'partial',
    reason: 'Known category rows only; a category observation is unavailable, so the complete actual is unknown.' });
  assert.equal(local.actual.reason, 'A category observation or its trust is unavailable.');
  assert.equal(local.actual.includesPending, false);
  assert.deepEqual(local.actual.evidence.map(({ id, spent, otherSpending, recon }) =>
    [id, spent, otherSpending, recon.map(tx => [tx.date, tx.amount, tx.pending])]), rows);
  assert.equal(Object.hasOwn(global, 'knownSubtotal'), false);
  assert.equal(global.actual.reason, 'Posted transaction evidence is incomplete. Current remaining amounts unavailable.');
  assert.equal(Object.hasOwn(global.actual, 'includesPending'), false);
  assert.equal(Object.hasOwn(global.actual, 'evidence'), false);
}
const dining = ['restaurants', 25.5, false, [['2026-10-12', 25.5, false]]];
const groceries = ['groceries', 40, false, [['2026-10-10', 40, false]]];
const other = ['other-spending', 0, true, []];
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
  assert.deepEqual(withoutSubtotal(local.period.budgetProgress.household), withoutSubtotal(global.period.budgetProgress.household));
  assertEvidence(local.period.budgetProgress.household, global.period.budgetProgress.household, 25.5, [dining, other]);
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

console.log('\n=== C1. any doubt about the category keeps the global withhold (as on main) ===');
const fallbacks = [
  ['undated row', [{ ...DROP, date: 'not-a-date' }]],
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
// RP-BUDGET re-point, rule 3.1-1: the Fuel category (calendar, no payday target) now prints its own withheld row (a
// dash), so its drop stays local: Groceries 40 and Eating out 25.50 stay precise, the household Subtotal is the known
// 40 + 25.50 + 0 = 65.50 (partial), and every total that sums Fuel is still Unknown, equal to the global withhold.
// (Was: "not localised by the printer", Eating out withheld as on main.)
check('calendar category with no payday target (Fuel): its own withheld row keeps the drop local (3.1-1); every total equals the global withhold', () => {
  const patch = w => w.budget.push({ id: 'fuel', label: 'Fuel', class: 'essential', confidence: 'confirmed', from: ['Fuel'] });
  const drop = { ...DROP, category: 'Fuel', payee: 'Invented gas', originalName: 'INVENTED GAS' };
  const r = run([drop], patch);
  const g = run([{ ...drop, date: 'not-a-date' }], patch);
  assert.deepEqual(r.packet.droppedCategoryRows, [{ date: '2026-10-11', categoryId: 'fuel', reason: 'amount-unreadable' }]);
  assert.equal(r.row('fuel').spent, null, 'Fuel is withheld (dash)');
  assert.equal(r.row('fuel').remaining, null);
  assert.ok(r.row('fuel').withheldReason, 'Fuel names why it is withheld');
  assert.equal(r.row('restaurants').spent, 25.5, 'Eating out stays precise (3.1-1)');
  assert.equal(r.row('restaurants').remaining, 74.5);
  assert.equal(r.row('groceries').spent, 40, 'Groceries stays precise (3.1-1)');
  assert.equal(g.row('restaurants').spent, null, 'the undated drop keeps the global withhold');
  assertEvidence(r.period.budgetProgress.household, g.period.budgetProgress.household, 40 + 25.5, [groceries, dining, other]);
  totalsUnknown(r, 'Fuel drop');
  for (const key of ['balanceAfterDeductions', 'balanceAfterDeductionsTrust', 'afterHouseholdBudget'])
    assert.deepEqual(r.period[key], g.period[key], key);
  assert.deepEqual(withoutSubtotal(r.period.budgetProgress.household), withoutSubtotal(g.period.budgetProgress.household));
  assert.deepEqual([r.period.fromTodayFunding.status, r.period.fromTodayFunding.availableNow],
    [g.period.fromTodayFunding.status, g.period.fromTodayFunding.availableNow]);
});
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

// #2213: a dropped row with NO provider category lands in Other spending (Forecast reads a readable one there too), so
// it holds Other spending and every total that sums it; the named categories stay precise. A row whose category is
// present but uncertain keeps the global withhold (the fallback list above).
console.log('\n=== #2213. a dropped row with no provider category holds Other spending only ===');
const NOCAT = { ...DROP, category: null, payee: 'Invented shop', originalName: 'INVENTED SHOP 11' };
const readable = run([{ date: '2026-10-11', amount: 10, category: null, payee: 'Invented shop', originalName: 'INVENTED SHOP 11' }]);
check('control: a readable row with no category counts in Other spending, nothing else', () => {
  assert.equal(readable.packet.transactionCoverage, 'complete');
  assert.equal(readable.row('other-spending').spent, 10);
  assert.equal(readable.row('groceries').spent, 40);
});
for (const [label, extra] of [
  ['unreadable amount', [NOCAT]],
  ['foreign currency', [{ date: '2026-10-11', amount: 12, category: null, payee: 'Invented shop US', originalName: 'INVENTED SHOP US', raw: { currency: 'usd' } }]],
]) {
  const r = run(extra);
  check(label + ', no category: the stamp names Other spending only, with date and reason and nothing else', () => {
    assert.equal(r.packet.transactionCoverage, 'incomplete');
    assert.equal(r.packet.coverageExceptCategories, true);
    assert.equal(r.packet.droppedCategoryRows.length, 1);
    assert.deepEqual(Object.keys(r.packet.droppedCategoryRows[0]).sort(), ['categoryId', 'date', 'reason']);
    assert.equal(r.packet.droppedCategoryRows[0].categoryId, 'other-spending');
    assert.equal(JSON.stringify(r.packet.droppedCategoryRows).includes('INVENTED'), false, 'no payee text');
  });
  check(label + ', no category: Other spending is Unknown; Groceries and Eating out stay precise', () => {
    const o = r.row('other-spending');
    assert.ok(o, 'the Other spending row is printed, so the total can read it as withheld');
    assert.equal(o.spent, null);
    assert.equal(o.withheldReason, 'dropped-row');
    assert.equal(r.row('groceries').spent, 40);
    assert.equal(r.row('restaurants').spent, 25.5);
  });
  check(label + ', no category: every total that sums Other spending is Unknown', () => totalsUnknown(r, label + ' no category'));
}
check('a no-category drop in another period leaves this period precise', () => {
  const r = run([{ ...NOCAT, date: '2026-09-20' }]);
  assert.equal(r.packet.droppedCategoryRows[0].date, '2026-09-20');
  assert.equal(r.row('groceries').spent, 40);
  const other = r.row('other-spending');
  assert.ok(!other || other.withheldReason == null, 'the open period has no Other spending drop');
  const closed = r.advice.payPeriodViews.find(v => v.start === '2026-09-25');
  const prior = closed && closed.householdBudget.find(x => x.id === 'other-spending');
  assert.ok(!prior || prior.spent == null, 'the period holding the drop is not precise');
});
check('no-category drop beside another coverage gap: global withhold', () => {
  const r = run([NOCAT, { date: '2026-10-13', amount: 5, category: 'Groceries', payee: 'Invented mystery', account: 'not-mapped', providerAccountId: 9999 }]);
  assert.equal(r.packet.droppedCategoryRows, undefined);
  assert.equal(r.row('restaurants').spent, null);
  totalsUnknown(r, 'no-category with a second gap');
});
check('a no-category drop with a payment, transfer or split identity stays on the global withhold', () => {
  for (const extra of [{ raw: { kind: 'payment' } }, { raw: { parent_id: 700001 } }, { pending: true },
    { payee: 'Invented person', originalName: 'SEND E-TFR 1234' }]) {
    const r = run([{ ...NOCAT, ...extra }]);
    assert.equal(r.packet.droppedCategoryRows, undefined, JSON.stringify(extra));
    assert.equal(r.row('restaurants').spent, null, JSON.stringify(extra));
  }
});
check('with no category discovery, the withheld Other spending row still prints and the totals stay Unknown', () => {
  const plan = run([NOCAT]);
  const { categoryDiscovery, ...rest } = plan.packet;
  const w = H.baseWorld();
  const data = H.dataOf(Object.assign(w, { transactions: [] })).data;
  const view = F.recommend(data.plan, w.asOf, { debts: [], currentPeriodActuals: rest }).payPeriodViews.find(v => v.start === '2026-10-09');
  const other = view.householdBudget.find(x => x.id === 'other-spending');
  assert.ok(other, 'the row is printed');
  assert.equal(other.spent, null);
  assert.equal(other.withheldReason, 'dropped-row');
  assert.equal(view.balanceAfterDeductionsTrust, 'unavailable');
  assert.equal(view.budgetProgress.household.actual.amount, null);
});
check('a packet naming Other spending with a malformed date: global withhold', () => {
  const plan = run([NOCAT]);
  const opts = { debts: [], currentPeriodActuals: { ...plan.packet, droppedCategoryRows: [{ date: '2026-02-31', categoryId: 'other-spending', reason: 'amount-unreadable' }] } };
  const w = H.baseWorld();
  const data = H.dataOf(Object.assign(w, { transactions: [] })).data;
  const view = F.recommend(data.plan, w.asOf, opts).payPeriodViews.find(v => v.start === '2026-10-09');
  assert.equal(view.householdBudget.find(x => x.id === 'restaurants').spent, null);
});

console.log(`\nAll ${passed} dropped-row category proofs passed.`);
