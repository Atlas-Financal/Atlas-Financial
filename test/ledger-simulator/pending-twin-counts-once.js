'use strict';
// Incumbent Ledger controls for pending, posted and replacement evidence.
// A Budget or tagged Savings purchase can appear in Spent without proving
// posted settlement, available Savings backing or a paid bill. A categorized
// pending row is not a bill match; an existing explicit tie is distinct, but
// is not posted evidence. OD-089/094 changes to paid/allocated display belong
// in the respective implementation tests, not in this baseline gate.
// Figures and identifiers in this module are invented.
//
// Run one: node test/ledger-simulator/pending-twin-counts-once.js 3
// Run all: node test/ledger-simulator/pending-twin-counts-once.js

const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const H = require('../acceptance/harness');
const { grouped } = require('./savings-refund-posting');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');

const AS_OF = '2026-10-14';
const DAY = '2026-10-12';
const TAG = 201;
const TRIP = 'commitment:trip';

const POWER = {
  id: 'power', label: 'Invented power', payee: 'Invented power company',
  amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed',
  rule: { lunchMoneyItemNames: ['Invented power'], lunchMoneyRecurringIds: ['8101'], lunchMoneyCategoryIds: [{ id: 104, name: 'Utilities' }] },
};
const NET = {
  id: 'net', label: 'Invented net', payee: 'Invented net company',
  amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed',
  rule: { lunchMoneyItemNames: ['Invented net'], lunchMoneyRecurringIds: ['8102'], lunchMoneyCategoryIds: [{ id: 105, name: 'Internet' }] },
};

const budgetRow = (fields = {}) => H.lm({ date: DAY, amount: 100, category: 'Groceries',
  account: 'chequing-b', payee: 'Invented market', ...fields });
// LANE-O2 (TL ruling Dec 20): a category alone is no bill payment, posted or pending. A bill row here carries the ledger link to its
// recurring item, the sort that does tick; case 1 overrides it (raw: {}) to stay category-only.
const billRow = (fields = {}) => H.lm({ date: DAY, amount: 90, category: 'Utilities',
  account: 'chequing-a', payee: 'Invented power company', raw: { recurring_id: 8101 }, ...fields });
const netRow = (fields = {}) => H.lm({ date: DAY, amount: 90, category: 'Internet',
  account: 'chequing-a', payee: 'Invented net company', raw: { recurring_id: 8102 }, ...fields });
const savingsRow = (fields = {}) => H.lm({ date: DAY, amount: 70, category: 'Trip',
  account: 'chequing-b', payee: 'Invented shop', tagIds: [TAG], ...fields });

function world(transactions) {
  const w = H.baseWorld(AS_OF);
  w.bills = [POWER, NET];
  w.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 500,
    confidence: 'confirmed', sinkingFund: true }];
  w.savingsPool = {};
  w.tags = [{ id: TAG, name: 'Invented trip' }];
  w.links = [{ tagId: TAG, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20',
    effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a',
      payee: 'Invented employer' }),
    ...transactions,
  ];
  return w;
}

function sheetTerms(html) {
  return new Map([...html.matchAll(/<dt[^>]*>([^<]+)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)]
    .map(([, label, cell]) => [label, walk(cell).text]));
}

// Read the three surfaces from one served reading. Nothing is recomputed: the
// Budget row, the bill row and the Savings sheet are the published figures.
async function read(transactions) {
  H.resetCaptures();
  const { data, error } = H.dataOf(world(transactions));
  assert.equal(error, null, 'the invented provider reading applies');
  const asOf = F.budgetAsOf(data);
  const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(row => row.role === 'active');
  assert.ok(view, 'an active pay period is published');
  const budget = id => {
    const row = (view.householdBudget || []).find(item => item.id === id);
    assert.ok(row, 'Budget row ' + id + ' is published');
    return row;
  };
  const bill = id => {
    const row = (view.bills || []).find(item => item.id === id && item.date === DAY);
    assert.ok(row, 'bill occurrence ' + id + ' is published');
    return row;
  };
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered', 'the Stack page renders');
  assert.deepEqual(page.errors, [], 'the Stack page has no boot error');
  const context = page.context();
  const current = context.recommendation.payPeriodViews.find(row => row.timelineRole === 'current');
  const item = current.stackSummary.savings.items.find(row => row.id === TRIP);
  assert.ok(item, 'the Savings item row is published');
  const sheet = sheetTerms(page.sandbox.StackSheet.html(context, 'savings:' + TRIP));
  return {
    data,
    budget,
    bill,
    item,
    sheet,
    billsPaid: view.stackSummary.bills.paid,
  };
}

// One purchase counts once on every surface that reads it. Every surface is
// read into one record so a failure names all of them, not only the first.
function surfaceRecord(result) {
  const power = result.bill('power');
  return {
    budgetSpent: result.budget('groceries').spent,
    billStatus: power.status,
    billPaidState: power.paidState,
    billPaid: power.stackBillPaid,
    billEvidence: power.stackBillPaymentEvidence,
    billActual: power.actual,
    billRemaining: power.remaining,
    savingsSpent: result.sheet.get('Spent'),
    savingsSaved: result.item.saved,
    savingsNeeded: result.item.needed,
  };
}

function expectOnePurchase(result, expected, label) {
  assert.deepEqual(surfaceRecord(result), expected, label);
}

function expectTwoPurchases(result, expected, label) {
  const record = surfaceRecord(result);
  record.netStatus = result.bill('net').status;
  record.netPaidState = result.bill('net').paidState;
  record.netPaid = result.bill('net').stackBillPaid;
  record.netActual = result.bill('net').actual;
  record.billsPaid = result.billsPaid;
  assert.deepEqual(record, expected, label);
}

// 1. A category alone does not prove a pending debit paid the bill.
// Budget and Savings show the spending. OD-089: a ledger-sorted pending charge on
// a savings item counts as paid there (500 - 70 = 430), exactly as its posted twin.
async function casePendingOnly() {
  const result = await read([
    budgetRow({ id: 1001, pending: true }),
    billRow({ id: 1002, pending: true, payee: 'Invented unrelated utility', raw: {} }),
    savingsRow({ id: 1003, pending: true }),
  ]);
  expectOnePurchase(result, {
    budgetSpent: 100,
    billStatus: 'pending',
    billPaidState: 'paid',
    billPaid: false,
    billEvidence: 'pending',
    billActual: null,
    billRemaining: 90,
    savingsSpent: '$70',
    savingsSaved: 430,
    savingsNeeded: 430,
  }, 'case 1 category-only pending debit does not settle the bill');
}

// A pending debit sorted by existing recurring evidence and the "bill paid:" note is the payment for this occurrence
// (OD-089, #2207): it counts as paid once, at its own amount, with no Pending mark.
async function caseTiedPending() {
  const result = await read([
    billRow({ id: 1061, pending: true, notes: 'bill paid: Invented power',
      raw: { recurring_id: 8101 } }),
  ]);
  const bill = result.bill('power');
  assert.equal(bill.status, 'PAID', 'the sorted pending payment settles this occurrence');
  assert.equal(bill.stackBillPaymentEvidence, 'sorted-pending', 'sorted pending evidence class');
  assert.equal(bill.stackBillPaid, true, 'a sorted pending debit marks this bill paid');
  assert.equal(bill.actual, 90, 'the paid amount is the pending debit');
  assert.equal(bill.remaining, 0, 'nothing remains of a bill paid in full');
}

// 2. Posted only. One posted row, no pending.
//    Same arithmetic as case 1: 100; 90 paid; 500 - 70 = 430.
async function casePostedOnly() {
  const result = await read([
    budgetRow({ id: 1011 }),
    billRow({ id: 1012 }),
    savingsRow({ id: 1013 }),
  ]);
  expectOnePurchase(result, {
    budgetSpent: 100,
    billStatus: 'PAID',
    billPaidState: 'paid',
    billPaid: true,
    billEvidence: 'posted-verified',
    billActual: 90,
    billRemaining: 0,
    savingsSpent: '$70',
    savingsSaved: 430,
    savingsNeeded: 430,
  }, 'case 2 posted only');
  return result;
}

// 3. 2026-12-25 (#2570). No settlement link means $100 + $100 = $200 of groceries.
//    The recurring item identifies one $90 bill. Keep both $70 tag rows, but withhold
//    the Savings total until the pending row clears or a link proves replacement.
async function caseLingeringTwin() {
  const result = await read([
    budgetRow({ id: 1021, pending: true }), budgetRow({ id: 1022 }),
    billRow({ id: 1023, pending: true }), billRow({ id: 1024 }),
    savingsRow({ id: 1025, pending: true }), savingsRow({ id: 1026 }),
  ]);
  const states = reading => reading.data.liveOverlay.currentPeriodActuals.savingsLinks.evidence.map(row => row.state);
  assert.deepEqual(states(result), ['pending', 'posted']);
  assert.deepEqual(surfaceRecord(result), {
    budgetSpent: 200,
    billStatus: 'PAID',
    billPaidState: 'paid',
    billPaid: true,
    billEvidence: 'posted-verified',
    billActual: 90,
    billRemaining: 0,
    savingsSpent: '—',
    savingsSaved: null,
    savingsNeeded: null,
  }, 'case 3 unlinked purchases and a recognized bill');

  // Proved replacements count once. $100 spent, $90 paid, $500 - $70 = $430 left.
  const linked = await read([
    budgetRow({ id: 1021, pending: true }), budgetRow({ id: 1022, raw: { pending_transaction_id: '1021' } }),
    billRow({ id: 1023, pending: true }), billRow({ id: 1024, raw: { recurring_id: 8101, pending_transaction_id: '1023' } }),
    savingsRow({ id: 1025, pending: true }), savingsRow({ id: 1026, raw: { pending_transaction_id: '1025' } }),
  ]);
  assert.deepEqual(states(linked), ['posted']);
  expectOnePurchase(linked, {
    budgetSpent: 100,
    billStatus: 'PAID',
    billPaidState: 'paid',
    billPaid: true,
    billEvidence: 'posted-verified',
    billActual: 90,
    billRemaining: 0,
    savingsSpent: '$70',
    savingsSaved: 430,
    savingsNeeded: 430,
  }, 'case 3 proved replacements');
  return result;
}

// 4. The pending row vanished after its posted twin appeared. A served reading
//    is a snapshot: this one carries only the posted row, so nothing is left
//    for the surfaces to count a second time. 100; 90; 430.
async function casePendingVanished() {
  const transactions = [
    budgetRow({ id: 1031 }),
    billRow({ id: 1032 }),
    savingsRow({ id: 1033 }),
  ];
  const result = await read(transactions);
  expectOnePurchase(result, {
    budgetSpent: 100,
    billStatus: 'PAID',
    billPaidState: 'paid',
    billPaid: true,
    billEvidence: 'posted-verified',
    billActual: 90,
    billRemaining: 0,
    savingsSpent: '$70',
    savingsSaved: 430,
    savingsNeeded: 430,
  }, 'case 4 pending vanished');
  const served = result.data.liveOverlay.currentPeriodActuals.transactions;
  assert.equal(served.filter(row => row.pending === true).length, 0,
    'the vanished pending row is not in the served reading');
  return result;
}

// 5. Two genuine same-value purchases, same day, different ids, both posted.
//    They stay two.
//    Budget: 100 + 100 = 200. Bills: two distinct 90 bills each paid once;
//    the paid total is 90 + 90 = 180. Savings: 70 + 70 = 140, so the need is
//    500 - 140 = 360, Saved 360.
async function caseTwoGenuine() {
  const result = await read([
    budgetRow({ id: 1041 }), budgetRow({ id: 1042 }),
    billRow({ id: 1043 }), netRow({ id: 1044 }),
    savingsRow({ id: 1045 }), savingsRow({ id: 1046 }),
  ]);
  expectTwoPurchases(result, {
    budgetSpent: 200,
    billStatus: 'PAID',
    billPaidState: 'paid',
    billPaid: true,
    billEvidence: 'posted-verified',
    billActual: 90,
    billRemaining: 0,
    savingsSpent: '$140',
    savingsSaved: 360,
    savingsNeeded: 360,
    netStatus: 'PAID',
    netPaidState: 'paid',
    netPaid: true,
    netActual: 90,
    billsPaid: 180,
  }, 'case 5 two genuine purchases');
  return result;
}

// 6. A refund after a posted purchase. The refund adjusts the original once;
//    it is not a second purchase and the refund is not counted twice.
//    Budget: 100 - 30 = 70 (the ledger-linked refund form, LEDGER A item 3).
//    Bills: the 90 payment stays paid; the -30 refund is not a payment, so the
//    paid amount stays 90, never 120 or 60.
//    Savings: 70 - 20 = 50, so the need is 500 - 50 = 450, Saved 450.
async function caseRefund() {
  const result = await read([
    budgetRow({ id: 1057, amount: 70, raw: { is_group_parent: true } }),
    budgetRow({ id: 1051, raw: { parent_id: 1057 } }),
    budgetRow({ id: 1052, amount: -30, raw: { parent_id: 1057 } }),
    billRow({ id: 1053 }), billRow({ id: 1054, amount: -30 }),
    ...grouped([savingsRow({ id: 1055 }), savingsRow({ id: 1056, amount: -20 })]),
  ]);
  assert.deepEqual(surfaceRecord(result), {
    budgetSpent: 70,
    billStatus: 'PAID',
    billPaidState: 'paid',
    billPaid: true,
    billEvidence: 'posted-verified',
    billActual: 90,
    billRemaining: 0,
    savingsSpent: '$50',
    savingsSaved: 450,
    savingsNeeded: 450,
  }, 'case 6 refund after a posted purchase');
  return result;
}

const CASES = [
  ['1', 'pending only', casePendingOnly],
  ['2', 'posted only', casePostedOnly],
  ['3', 'lingering twin', caseLingeringTwin],
  ['4', 'pending vanished', casePendingVanished],
  ['5', 'two genuine purchases', caseTwoGenuine],
  ['6', 'refund after a posted purchase', caseRefund],
  ['7', 'qualified pending is not posted settlement', caseTiedPending],
];

async function provePendingTwinCountsOnce(only = null) {
  const selected = only == null ? CASES : CASES.filter(([id, name]) =>
    id === String(only) || name === only);
  assert.ok(selected.length, 'no case named ' + only);
  for (const [, name, prove] of selected) {
    await prove();
    console.log('PASS  ' + name);
  }
}

module.exports = { provePendingTwinCountsOnce, CASES };

if (require.main === module) {
  provePendingTwinCountsOnce(process.argv[2])
    .then(() => console.log('PASS pending twin counts once'))
    .catch(error => {
      console.error(error && error.message || error);
      process.exitCode = 1;
    });
}
