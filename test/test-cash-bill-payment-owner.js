'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const Memory = require('../scripts/server-observation-memory');
const History = require('../scripts/private-period-history');

const PAYEE = 'Invented water supplier';
const CASH = 'chequing-a';
const day = '2026-10-22';
const due = '2026-10-10';
const water = { id: 'water', label: 'Invented Water', amount: 120, frequency: 'quarterly',
  day: 10, anchor: due, firstDue: due, confidence: 'confirmed', payingAccount: CASH };
const payee = { eventId: water.id, direction: 'debit', atlasAccountId: CASH, payeePattern: PAYEE };
const linked = { eventId: water.id, direction: 'debit', atlasAccountId: CASH,
  lunchMoneyRecurringIds: ['7001'], linkedFrom: '2026-10-09', requiredPostingEvidence: 'posted' };
const payment = (date, amount, options) => H.lm({ account: CASH, date, amount, payee: PAYEE, category: 'Utilities', ...options });
const item = id => ({ raw: { recurring_id: id } });

function input(bills, rules, rows, older = [], asOf = day, from = '2026-10-09') {
  const w = H.baseWorld(asOf);
  w.bills = bills;
  w.identityRules.push(...rules);
  w.windowStart = from;
  w.transactions = [
    H.lm({ account: CASH, date: '2026-10-09', amount: -1400, category: 'Payroll', payee: 'Invented employer' }),
    H.lm({ account: 'chequing-b', date: '2026-10-09', amount: 400, category: 'Groceries', payee: 'Invented grocer' }),
    ...rows,
  ];
  if (older.length) w.amountHistory = { transactions: older };
  H.productionOpening(w);
  const { plaid_accounts: accounts, ...payload } = H.rawPayload(w);
  payload.transactionWindow.truncated = false;
  payload.pendingCoverage.truncated = false;
  return { data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), periods: [],
    identity: H.identityOf(w), payload: { ...payload, accounts, provider: 'lunchmoney' } };
}

function settlements(reading) {
  return reading.report.currentPeriodActuals.representedActuals
    .filter(row => row.id !== 'payroll').map(row => [row.id, row.date, row.actual, row.transactionIds?.length || 1]);
}

test('a reviewed recurring item names one quarterly bill twelve days after its occurrence', () => {
  const rows = [payment(day, 120, item(7001))];
  const read = Live.fromObservation(input([water], [linked], rows, [], day, '2026-09-01'));
  assert.deepEqual(settlements(read), [['water', due, 120, 1]]);
  // A ledger window that begins less than 25 days before the due date could hide a second payment: as before, nothing is settled.
  assert.deepEqual(settlements(Live.fromObservation(input([water], [linked], rows))), []);
});

test('a recurring-item payment cannot supply a same-payee split on another bill', () => {
  const split = { ...water, id: 'heat', label: 'Invented Heat', amount: 200, frequency: 'monthly', day: 22 };
  const splitRule = { ...payee, eventId: split.id, settlesWhen: 'two-leg-sum', sameAccountSplitLegs: true, singleLegSettles: true };
  const both = Live.fromObservation(input([water, split], [linked, splitRule], [
    payment(day, 120, item(7001)), payment(day, 120, item(7002)), payment(day, 80, item(7002)),
  ]));
  assert.deepEqual(settlements(both), [['heat', day, 200, 2]]);
});

test('an independent purchase remains spending when the bill has no reviewed identity rule', () => {
  const reading = Live.fromObservation(input([water], [], [payment(due, 120, item(7001))]));
  assert.deepEqual(settlements(reading), []);
});

test('a withdrawn verification mark does not veto the independent same-day rule', () => {
  const reading = Live.fromObservation(input([water], [linked], [payment(due, 120, { ...item(7001), notes: 'bill not verified' })]));
  assert.deepEqual(settlements(reading), [['water', due, 120, 1]]);
});

test('an early note without a recurring link keeps the live hold during replay', () => {
  const bill = { ...water, frequency: 'monthly', day: 25 };
  delete bill.firstDue;
  delete bill.anchor;
  const x = input([bill], [payee], [payment(day, 120, { notes: 'bill paid: Invented Water' })],
    [payment('2026-09-25', 120, {})]);
  const first = Live.fromObservation(x);
  assert.deepEqual(settlements(first), []);
  const replay = Memory.sourceInputs({ ...x.payload, billPieces: first.report.billPieces,
    billPaymentHistory: first.report.billPaymentHistory });
  assert.equal(Object.hasOwn(replay, 'amountHistory'), false);
  assert.deepEqual(Live.fromObservation({ ...x, payload: replay }).data, first.data);
});

test('a bank receipt that counts a missing ambiguous occurrence still blocks the close', () => {
  const x = input([], [], [], [], '2026-10-23');
  const { report } = Live.fromObservation(x);
  const receipt = report.obligationReconciliationReceipt;
  receipt.counts.ambiguous += 1;
  const facts = { period: { start: '2026-10-09', end: day }, fetchedAt: x.payload.fetchedAt,
    transactionWindow: report.transactionWindow, pendingCoverage: report.pendingCoverage, report, kind: 'closing' };
  assert.ok(History.sourceCompletenessFor(facts).reasons.includes('evidence:reconciliation-unresolved'));
});
