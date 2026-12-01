'use strict';
// #1890: unit and integration coverage for isolated malformed statementOccurrences refusal.
// Invented figures only.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const O = require('../scripts/provider-observe');
const Live = require('../scripts/live-plan');
const source = require('./fixtures/card-backfill-data');

let checks = 0;
function eq(actual, expected, message) { assert.deepEqual(actual, expected, message); checks++; }

function makePlan(statements, extra = {}) {
  return {
    opening: { asOf: '2026-10-05', representedEvents: [] },
    windowDays: 90,
    startingCash: { breakdown: [
      { id: 'chequing-a', value: 2400 },
      { id: 'chequing-b', value: 600 },
      { id: 'savings', value: 500 },
    ] },
    defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly',
      anchor: '2026-10-02', amount: 2200, confidence: 'confirmed' }],
    bills: [{ id: 'water', label: 'Invented water', frequency: 'monthly', day: 10,
      amount: 75, confidence: 'confirmed', payingAccount: 'chequing-a' }],
    commitments: [],
    budget: { categories: [] },
    obligations: [
      { id: 'card-a', debtId: 'travelvisa', effect: 'payment', label: 'Invented card A minimum',
        frequency: 'monthly', day: 12, firstDue: '2026-09-12', amount: 44.50,
        confidence: 'estimated', payingAccount: 'chequing-a', statementOccurrences: statements, ...extra },
      { id: 'card-b', debtId: 'cashback', effect: 'payment', label: 'Invented card B minimum',
        frequency: 'monthly', day: 14, firstDue: '2026-09-14', amount: 31.25,
        confidence: 'confirmed', payingAccount: 'chequing-a' },
    ],
  };
}

// 1. Non-array and non-payment statementOccurrences refuse only card-a; card-b and water stay emitted.
for (const [label, mut] of [
  ['non-array string', () => makePlan('not-an-array')],
  ['null item in list', () => makePlan([null])],
  ['unreadable scheduledDate', () => makePlan([{ scheduledDate: 'unreadable', minimum: null }])],
  ['non-matching scheduledDate', () => makePlan([{ scheduledDate: '2026-10-11', dueDate: '2026-10-12', minimum: 50, currency: 'cad', confidence: 'confirmed' }])],
  ['non-payment row with statementOccurrences', () => makePlan([], { effect: 'other' })],
]) {
  const plan = mut();
  const events = F.expandEvents(plan, '2026-10-01', '2026-10-31');
  eq(events.filter(e => e.id === 'card-a'), [], label + ': card-a emits no fallback');
  eq(events.filter(e => e.id === 'card-b').map(e => [e.date, -e.amount]), [['2026-10-14', 31.25]],
    label + ': unrelated card-b still expands');
  eq(events.filter(e => e.id === 'water').map(e => [e.date, -e.amount]), [['2026-10-10', 75]],
    label + ': unrelated bill still expands');
  const st = F.scheduledAmountState(plan, '2026-10-01', '2026-10-31');
  eq([st.status, st.issues.includes('statement-occurrence-invalid')], ['unavailable', true],
    label + ': scheduledAmountState flags statement-occurrence-invalid');
  eq(F.simulate(plan, '2026-10-05', { horizonDays: 30 }).status, 'unavailable',
    label + ': cash walk withholds');
  // Even in a sub-window with no scheduled occurrence of card-a, an undated/row-invalid statement still withholds.
  const gapSt = F.scheduledAmountState(plan, '2026-10-01', '2026-10-08');
  eq([gapSt.status, gapSt.unknowns.some(u => u.id === 'card-a' && u.dateUnknown === true)], ['unavailable', true],
    label + ': undated invalid statement withholds across sub-windows');
}

// 2. Duplicate scheduledDate and colliding dueDate reject BOTH competing entries; neither wins.
{
  const dupScheduled = makePlan([
    { scheduledDate: '2026-10-12', dueDate: '2026-10-13', minimum: 51, currency: 'cad', confidence: 'confirmed' },
    { scheduledDate: '2026-10-12', dueDate: '2026-10-13', minimum: 62, currency: 'cad', confidence: 'confirmed' },
  ]);
  eq(F.expandEvents(dupScheduled, '2026-10-01', '2026-10-31').filter(e => e.id === 'card-a'), [],
    'duplicate scheduledDate rejects both entries');
  eq(F.scheduledAmountState(dupScheduled, '2026-10-01', '2026-10-31').issues.includes('statement-occurrence-invalid'), true,
    'duplicate scheduledDate flags statement-occurrence-invalid');

  const dupDue = makePlan([
    { scheduledDate: '2026-10-12', dueDate: '2026-10-20', minimum: 51, currency: 'cad', confidence: 'confirmed' },
    { scheduledDate: '2026-11-12', dueDate: '2026-10-20', minimum: 62, currency: 'cad', confidence: 'confirmed' },
  ]);
  eq(F.expandEvents(dupDue, '2026-10-01', '2026-11-30').filter(e => e.id === 'card-a'), [],
    'colliding dueDate rejects both entries');
  eq(F.scheduledAmountState(dupDue, '2026-10-01', '2026-11-30').issues.includes('statement-occurrence-invalid'), true,
    'colliding dueDate flags statement-occurrence-invalid');
}

// 3. Good occurrence on the same card (Oct valid, Nov invalid minimum, Dec no statement).
{
  const plan = makePlan([
    { scheduledDate: '2026-10-12', dueDate: '2026-10-13', minimum: 53.40, currency: 'cad', confidence: 'confirmed' },
    { scheduledDate: '2026-11-12', dueDate: '2026-11-13', minimum: null, currency: 'cad', confidence: 'confirmed' },
  ]);
  // October window: completely clean and ready!
  eq(F.expandEvents(plan, '2026-10-02', '2026-10-15').filter(e => e.id === 'card-a')
    .map(e => [e.date, -e.amount, e.confidence]), [['2026-10-13', 53.40, 'confirmed']],
    'good October occurrence on same card keeps its confirmed due date and minimum');
  eq(F.scheduledAmountState(plan, '2026-10-02', '2026-10-15').status, 'ready',
    'October window is ready when only November minimum is malformed on valid dates');
  // November & December windows: November rejected (no fallback $44.50 or carried $53.40),
  // December blocked from carrying October $53.40 past invalid November!
  eq(F.expandEvents(plan, '2026-11-01', '2026-12-31').filter(e => e.id === 'card-a'), [],
    'malformed November and later December emit neither plan fallback nor stale October carry');
  const novDec = F.scheduledAmountState(plan, '2026-11-01', '2026-12-31');
  eq([novDec.status, novDec.unknowns.filter(u => u.id === 'card-a').map(u => [u.date, u.reason])],
    ['unavailable', [['2026-11-13', 'statement-occurrence-invalid'], ['2026-12-12', 'statement-occurrence-invalid']]],
    'November (dated 2026-11-13) and December (2026-12-12) both report statement-occurrence-invalid');
}

// 4. Older invalid occurrence (Sep) followed by newer valid occurrence (Oct) -> Oct publishes & Nov carries Oct.
{
  const plan = makePlan([
    { scheduledDate: '2026-09-12', dueDate: '2026-09-13', minimum: null, currency: 'cad', confidence: 'confirmed' },
    { scheduledDate: '2026-10-12', dueDate: '2026-10-13', minimum: 61.80, currency: 'cad', confidence: 'confirmed' },
  ]);
  eq(F.expandEvents(plan, '2026-10-01', '2026-11-30').filter(e => e.id === 'card-a')
    .map(e => [e.date, -e.amount, e.confidence]),
    [['2026-10-13', 61.80, 'confirmed'], ['2026-11-12', 61.80, 'estimated']],
    'newer valid October statement publishes and carries into November despite older invalid September');
  eq(F.scheduledAmountState(plan, '2026-10-01', '2026-11-30').status, 'ready',
    'October-November window is ready when only September was invalid on valid dates');
  eq(F.scheduledAmountState(plan, '2026-09-01', '2026-09-30').status, 'unavailable',
    'September window still withholds for invalid September');
}

// 5. Observer scheduledEventsOnRange and Live.fromObservation do not crash on a malformed statement.
{
  const x = source('triangle', 'triangle');
  x.asOf = '2026-10-05';
  x.data.meta.asOf = '2026-10-02';
  x.data.plan.opening.asOf = '2026-10-02';
  x.data.plan.income[0].anchor = '2026-10-02';
  x.data.plan.obligations = [
    { id: 'triangle', debtId: 'triangle', effect: 'payment', label: 'Invented card minimum',
      frequency: 'monthly', day: 7, firstDue: '2026-10-07', amount: 88.88, confidence: 'estimated',
      payingAccount: 'chequing-a', statementOccurrences: [{ scheduledDate: 'unreadable', minimum: null }] },
    { id: 'sibling', debtId: 'cashback', effect: 'payment', label: 'Invented sibling minimum',
      frequency: 'monthly', day: 9, firstDue: '2026-10-09', amount: 22.50, confidence: 'confirmed',
      payingAccount: 'chequing-a' },
  ];
  x.payload.fetchedAt = x.asOf + 'T18:00:00Z';
  x.payload.transactionWindow = { startDate: '2026-10-02', endDate: x.asOf, complete: true, hasMore: false, truncated: false };
  x.payload.transactions = [];
  x.payload.accounts.forEach(a => { a.updated_at = x.asOf + 'T17:00:00Z'; a.balance_last_update = x.asOf + 'T17:00:00Z'; });
  x.payload.accounts[0].balance = 712.34;
  x.payload.accounts[1].balance = 245.67;
  const observed = O.observe({ ...x, provider: 'lunchmoney' });
  eq(observed.observationReceipt?.readyForReconciliation, true, 'observer completes and qualifies with malformed statement');
  const live = Live.fromObservation(x);
  eq(live.data.liveOverlay.applied, true, 'Live.fromObservation completes with malformed statement');
  eq([live.data.plan.startingCash.breakdown[0].value, live.data.plan.startingCash.breakdown[1].value],
    [712.34, 245.67], 'Live.fromObservation advances unrelated cash balances');
  const advice = F.recommend(live.data.plan, x.asOf, {
    debts: live.data.debts, currentPeriodActuals: live.data.liveOverlay.currentPeriodActuals,
  });
  const active = advice.payPeriodViews.find(v => v.role === 'active');
  eq(active.liveCurrentBalance, 712.34, 'Forecast.recommend publishes current Bills cash');
  eq([active.periodBillLoad, active.balanceAfterDeductions, advice.weekly], [null, null, null],
    'Forecast.recommend withholds dependent totals and weekly cap');
  eq(active.bills.some(b => b.id === 'sibling' && b.remaining === 22.50), true,
    'Forecast.recommend preserves unrelated sibling obligation row');
  eq(active.bills.some(b => b.id === 'triangle'), false,
    'Forecast.recommend withholds invalid triangle minimum without substituting 88.88');
}

// 6. Undated invalid statement also withholds billsAccountPeriodBalance even in a period without the card's day.
{
  const plan = makePlan([{ scheduledDate: 'unreadable', minimum: null }]);
  // Opening and asOf on 2026-10-20 (pay period 2026-10-16..2026-10-29, which does NOT contain day 12!)
  plan.opening.asOf = '2026-10-20';
  const adv = F.recommend(plan, '2026-10-20', {
    debts: [
      { id: 'travelvisa', label: 'Invented A', balance: 500, pending: 0, rate: 0, limit: 2000 },
      { id: 'cashback', label: 'Invented B', balance: 300, pending: 0, rate: 0, limit: 2000 },
    ],
    currentPeriodActuals: {
      schema: 'atlas-current-period-actuals/v1', observationAsOf: '2026-10-20',
      coverageStart: '2026-10-16', coverageThrough: '2026-10-20',
      pendingCoverage: 'complete', transactionCoverage: 'complete',
      transactions: [], representedActuals: [],
    },
  });
  const active = adv.payPeriodViews.find(v => v.role === 'active');
  eq([active.periodBillLoad, active.balanceAfterDeductions, active.billsAccountPeriodBalance?.amount],
    [null, null, null], 'undated invalid statement withholds even in a period not containing its regular day');
}

console.log(`PASS malformed-statement-isolation (${checks} checks)`);
