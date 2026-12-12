'use strict';

// A baseline must keep the exact published Stack Surplus. When some
// evidence is not retained, a different signed result cannot be substituted.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');
const Live = require('../../scripts/live-plan');
const History = require('../../scripts/private-period-history');
const Pg = require('../../scripts/private-period-history-postgres');
const Recurring = require('../../scripts/provider-recurring-items');

const START = '2026-10-02', DAY = '2026-10-05';
function payment(day) {
  // Supply the invented identity even during the aggregate fixture's import.
  const modules = [require.resolve('../../docs/connectivity/transaction-identity.json'),
    require.resolve('../fixtures/card-backfill-data'), require.resolve('../fixtures/card-coverage-aggregate-world')];
  const prior = modules.map(id => require.cache[id]);
  const identity = { rules: [], billPaymentPayees: [] };
  let world;
  try {
    require.cache[modules[0]] = { id: modules[0], loaded: true, exports: identity };
    world = require(modules[2]).world;
  } finally {
    modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; });
  }
  const x = world([['bills', 60, START, 'cash', { payee: 'MBNA M/C', category_name: 'DEBT&PAYMENTS' }]],
    { identity, card: 'mbna', payDownOnly: ['mbna', 'triangle'], asOf: day, minimumDate: '2026-10-08' });
  for (const a of x.payload.accounts) a.last_fetch = a.plaid_last_successful_update = a.updated_at;
  x.accountMap.scope = 'owner-observed';
  return { data: x.data, identity, accountMap: x.accountMap, payload: x.payload, periods: [], kind: 'first-observed' };
}
const capture = x => History.capture(x, { now: () => new Date(Date.parse(x.payload.fetchedAt) + 60000) });
async function period(data, key) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectPeriod(key), key);
  return { view: page.context().recommendation.payPeriodViews.find(v => v.start === key), page };
}
function reading(w) {
  H.productionOpening(w);
  return { data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), payload: H.rawPayload(w),
    identity: H.identityOf(w), periods: [], kind: 'first-observed' };
}

async function proveCaptureParity() {
  // Household Budget source is a ledger target. 435 * 14 / 30.4375 = 200.08
  // to cents. Losing that target would capture 90 instead of 200.08.
  const w = H.baseWorld('2026-10-14');
  w.categories = [{ id: 9100, name: 'Invented group', is_group: true },
    { id: 201, name: 'Groceries', group_id: 9100 }, { id: 108, name: 'Payroll', is_income: true }];
  w.budget = [{ id: 'groceries', label: 'Groceries', class: 'essential', from: ['Groceries'],
    plannedPayday: 90, confidence: 'confirmed', lunchMoneyCategoryGroupId: 9100 }];
  w.transactions = [H.lm({ id: 10, date: '2026-10-09', amount: -1400, category: 'Payroll',
    account: 'chequing-a', payee: 'Invented employer' })];
  w.lunchMoneyBudgets = { status: 'read', settings: { budget_period_granularity: 'month',
    budget_period_quantity: 1, budget_period_anchor_date: '2026-01-01' }, summary: { categories: [
    { category_id: 201, occurrences: [{ start_date: '2026-10-01', end_date: '2026-10-31', budgeted: 435 }] }] } };
  const budget = reading(w);
  const { view } = await period(Live.fromObservation(budget).data, '2026-10-09');
  assert.equal(view.budgetHold, 200.08);
  assert.equal(view.stackSummary.surplus.amount, 1199.92);
  assert.throws(() => capture(budget), { code: 'history-period-evidence-mismatch' });
  // A read with no changed target remains replayable. No new source block.
  budget.payload.lunchMoneyBudgets.summary.categories[0].occurrences[0].budgeted = null;
  const unchanged = capture(budget);
  assert.equal(unchanged.content.publication.budgetHold, 90);
  assert.deepEqual(History.replayPublication(unchanged), unchanged.content.publication);
  assert.ok(!JSON.stringify(unchanged).includes('lunchMoneyBudgets'));

  const payroll = H.baseWorld('2026-10-27');
  payroll.windowStart = '2026-10-01';
  payroll.identityRules[0].earlyPayrollNote = true;
  payroll.transactions = [w.transactions[0], H.lm({ id: 11, date: '2026-10-22', amount: -1375, category: 'Other',
    account: 'chequing-a', payee: 'Invented renamed deposit', raw: { is_income: false, recurring_id: 77101 } })];
  const native = reading(payroll);
  const item = Recurring.mapRecurringItem({ id: 77101, description: 'Invented provider item', status: 'reviewed',
    transaction_criteria: { granularity: 'week', quantity: 2, anchor_date: '2026-10-09', start_date: '2026-10-09',
      end_date: null, payee: null, amount: '-1400.0000', currency: 'cad', plaid_account_id: null, manual_account_id: null },
    overrides: {}, matches: { expected_occurrence_dates: ['2026-10-23'], missing_transaction_dates: [],
      found_transactions: [{ date: '2026-10-22', transaction_id: 11 }] },
    created_by: 1, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z', source: 'manual' });
  native.payload.payrollRecurringItemId = '77101';
  native.payload.recurringItems = { status: 'read', read: { schema: Recurring.SCHEMA, complete: true,
    unexpectedPaginationEvidence: false, window: { startDate: '2026-10-09', endDate: '2026-11-06' }, items: [item] } };
  const live = await period(Live.fromObservation(native).data, '2026-10-23');
  assert.equal(live.view.incomeTotal, 1375);
  assert.throws(() => capture(native), { code: 'history-period-evidence-mismatch' });
  delete native.payload.payrollRecurringItemId;
  const control = capture(native);
  assert.equal(control.content.publication.incomeTotal, 1400);
  assert.doesNotMatch(JSON.stringify(control), /Invented provider item|payrollRecurringItemId|recurringItems/);
}

async function proveSavedBaselineSurplus() {
  await proveCaptureParity();
  const input = payment(DAY);
  const { view } = await period(Live.fromObservation(input).data, START);
  // 1000 − 150 − 25 = 825. Balance After Deductions separately takes the
  // 35 sent above the minimum. Keep both answers, with no new inputs.
  assert.equal(view.stackSummary.surplus.amount, 825);
  assert.equal(view.balanceAfterDeductions, 790);
  const baseline = capture(input);
  assert.deepEqual(History.replayPublication(baseline), baseline.content.publication);
  const projected = Pg.project(baseline);
  assert.equal(projected.content.publication.balanceAfterDeductions, 790);
  assert.deepEqual(projected.content.publication.closeStackSurplus,
    { amount: 825, basis: 'period-formula', asOf: DAY, trust: 'calculated' });
  const next = payment('2026-10-20');
  next.payload.transactionWindow.startDate = '2026-10-16';
  next.payload.transactions = [];
  const current = Live.fromObservation(next).data;
  const reopen = record => period({ ...current, periodHistory: [record] }, START);
  const { view: saved, page } = await reopen(projected);
  const surplus = saved.stackSummary.surplus;
  assert.equal(surplus.amount, 825);
  assert.equal(surplus.asOf, DAY);
  assert.equal(surplus.trust, 'estimated');
  assert.equal(surplus.basis, 'last-recorded-snapshot');
  assert.equal(surplus.terms, null);
  assert.match(page.blockHtml('waterfall'), /data-source="stackSummary\.surplus\.amount">\+\$825<\/span>/);
  const bad = structuredClone(projected);
  for (const invalid of [null, { ...projected.content.publication.closeStackSurplus, trust: 'verified' },
    { ...projected.content.publication.closeStackSurplus, basis: 'last-recorded-snapshot' }]) {
    bad.content.publication.closeStackSurplus = invalid;
    assert.equal((await reopen(bad)).view.stackSummary.surplus.amount, null);
  }
  delete bad.content.publication.closeStackSurplus;
  const before = JSON.stringify(bad);
  const legacy = await reopen(bad);
  assert.equal(legacy.view.stackSummary.surplus.amount, null,
    'a legacy balance with a separate above-minimum debit cannot stand in for Surplus');
  assert.equal(legacy.view.stackSummary.surplus.recordedBalance.amount, 790);
  assert.equal(legacy.view.stackSummary.surplus.deductions.credit, 25,
    'the recorded balance leaves the historically supported Credit deduction intact');
  assert.match(legacy.page.blockHtml('waterfall'), /Balance after deductions[\s\S]*\$790[\s\S]*As of Oct/);
  const legacyHtml = legacy.page.blockHtml('waterfall');
  assert.match(legacyHtml, /data-source="stackSummary.credit.totals.minimumsDue.amount">\$25</);
  assert.match(legacyHtml, /data-source="stackSummary.bills.other">\$0</);
  assert.match(legacyHtml, /data-source="stackSummary.bills.mortgage">\$0</);
  assert.match(legacyHtml, /data-source="stackSummary.surplus.amount" data-unpublished="true"/);
  assert.doesNotMatch(legacyHtml, /\$825/);
  assert.equal(JSON.stringify(bad), before, 'reading a pre-change record leaves every stored field intact');
}

module.exports = { proveSavedBaselineSurplus };
if (require.main === module) proveSavedBaselineSurplus().catch(e => { console.error(e); process.exitCode = 1; });
