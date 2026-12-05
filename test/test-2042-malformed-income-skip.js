'use strict';
// #2042: a null or malformed income entry must not crash the Forecast or the
// observation. Invented figures only.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const H = require('./acceptance/harness');
const O = require('../scripts/provider-observe');
const Live = require('../scripts/live-plan');
const source = require('./fixtures/card-backfill-data');

let checks = 0;
function eq(actual, expected, message) { assert.deepEqual(actual, expected, message); checks++; }

const good = { id: 'payroll', label: 'Invented salary', frequency: 'biweekly',
  anchor: '2026-10-09', amount: 1400, confidence: 'confirmed' };
const side = { id: 'side', label: 'Invented side income', frequency: 'biweekly',
  amount: 300, confidence: 'confirmed' }; // no anchor

function current(income) {
  const w = H.baseWorld('2026-10-27');
  const plan = H.planOf(w);
  plan.income = income;
  return F.recommend(plan, '2026-10-27', { debts: [] })
    .payPeriodViews.find(v => v.timelineRole === 'current');
}
function incomeEvents(income, opts = {}) {
  const w = H.baseWorld('2026-10-27');
  const plan = H.planOf(w);
  plan.income = income;
  return F.expandEvents(plan, '2026-10-09', '2026-11-06', opts)
    .filter(e => e.kind === 'income');
}

// Control: a well-formed income list publishes its figures.
eq(current([good]).incomeTotal, 1400, 'control: good stream alone publishes 1400');
eq(incomeEvents([good]).length, 3, 'control: good stream expands to 3 income events');

// A null entry beside a good stream is skipped: no throw, the good figures
// publish exactly as the control. Before the fix, recommend threw
// "Cannot read properties of null (reading 'id')" from streamAmount.
eq(current([good, null]).incomeTotal, 1400, 'null entry beside a good stream still publishes 1400');
eq(incomeEvents([good, null]).length, 3, 'null entry beside a good stream still expands the good stream');
eq(current([good, undefined]).incomeTotal, 1400, 'undefined entry beside a good stream still publishes 1400');
eq(incomeEvents([good, undefined]).length, 3, 'undefined entry beside a good stream still expands the good stream');

// A null entry on its own expands to nothing and never throws; the period
// still has no governing payday, exactly as a missing payroll anchor does.
eq(incomeEvents([null]).length, 0, 'null entry alone expands to no income events');

// occurrences() on a malformed entry expands to no dates, never throws.
eq(F.occurrences(null, '2026-10-23', '2026-11-05'), [], 'occurrences(null) is empty');
eq(F.occurrences(undefined, '2026-10-23', '2026-11-05'), [], 'occurrences(undefined) is empty');

// With an incomeOccurrenceAdjust function present, the expansion loop still
// skips the malformed entry instead of reaching occurrences() on it.
eq(incomeEvents([good, null], { incomeOccurrenceAdjust: () => null }).length, 3,
  'null entry beside a good stream with an adjust function still expands the good stream');

// The unusable-anchor stream keeps its pinned fail-closed treatment: the
// period income is unavailable with the named reason, the good rows stay
// published, and the malformed stream contributes no row and no receipt.
{
  const v = current([good, side]);
  eq(v.incomeTotal, null, 'no-anchor side stream withholds period income');
  eq(v.incomeTrust, 'unavailable', 'no-anchor side stream reads unavailable');
  eq(/anchor/.test(v.incomeUnavailableReason || ''), true, 'no-anchor side stream names the anchor reason');
  eq(v.income.map(row => row.id), ['payroll'], 'no-anchor side stream leaves only the good row');
  const w = H.baseWorld('2026-10-27');
  w.income.push(side);
  const state = F.scheduledAmountState(H.planOf(w), '2026-10-23', '2026-11-05', {});
  eq(state.unknowns.some(row => row.carrier === 'income' && row.id === 'side'
    && row.reason === 'income-anchor-invalid'), true, 'no-anchor side stream is flagged income-anchor-invalid');
}

// The observation path: a null income entry beside the good payroll does not
// throw in reconcile, the observation completes, Live applies, and recommend
// publishes the live current balance.
{
  const x = source('triangle', 'triangle');
  x.asOf = '2026-10-05';
  x.data.meta.asOf = '2026-10-02';
  x.data.plan.opening.asOf = '2026-10-02';
  x.data.plan.income = [good, null];
  x.payload.fetchedAt = x.asOf + 'T18:00:00Z';
  x.payload.transactionWindow = { startDate: '2026-10-02', endDate: x.asOf, complete: true, hasMore: false, truncated: false };
  x.payload.transactions = [];
  x.payload.accounts.forEach(a => { a.updated_at = x.asOf + 'T17:00:00Z'; a.balance_last_update = x.asOf + 'T17:00:00Z'; });
  x.payload.accounts[0].balance = 712.34;
  x.payload.accounts[1].balance = 245.67;
  const observed = O.observe({ ...x, provider: 'lunchmoney' });
  eq(observed.observationReceipt?.readyForReconciliation, true, 'observer completes with a null income entry');
  const live = Live.fromObservation(x);
  eq(live.data.liveOverlay.applied, true, 'Live.fromObservation applies with a null income entry');
  const advice = F.recommend(live.data.plan, x.asOf, {
    debts: live.data.debts, currentPeriodActuals: live.data.liveOverlay.currentPeriodActuals,
  });
  const active = advice.payPeriodViews.find(v => v.role === 'active');
  eq(active.liveCurrentBalance, 712.34, 'recommend publishes live current balance with a null income entry');
}

console.log(`PASS malformed-income-skip (${checks} checks)`);
