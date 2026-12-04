'use strict';
// OD-089 (Dale): the first evidence counts. A pending Lunch Money row counts as
// paid with no badge; the real posting retires it silently, with no double
// count. Lunch Money inserts a NEW posted row with a new id when a pending
// card charge posts; the pending row may linger beside it or vanish later, and
// nothing links the two rows (#2141). ASTRA's design (#1965 7400008840): bind
// by explicit linkage or the existing uniquely qualified evidence, never by
// amount alone, so two genuine same-value purchases stay two.
//
// This file proves one invented purchase counts exactly once on each surface
// that reads it:
//   (i)   the Budget row and its Spent;
//   (ii)  the Bills paid state (the Stack's paid check, stackBillPaid);
//   (iii) the Savings sheet's Spent and its item allocation.
// Every expected value below is worked by hand from the invented inputs. No
// expectation is copied from production output.
//
// The world (invented, all figures CAD):
//   Pay 1400 on Fri Oct 9 (pay period Oct 9-22); as of Wed Oct 14.
//   Budget: Groceries planned 300/payday; the purchase is 100.
//   Bills: invented power bill, 90, due Oct 12, claimed by the Utilities
//          category the ledger already sorted. A second invented net bill of
//          the same 90 is used only by the two-genuine-payments case.
//   Savings: invented trip item, 500 due Nov 20, tag 201. The pool observes
//          1000, enough to fund the item, so a charge lowers the item's need
//          and its Saved by the same amount (#1804).
//
// Known failures on current main, queued to the builders named:
//   * case 1, Bills - a sorted pending payment is not the paid state yet
//     (status pending, stackBillPaid false). Cleared by Neon's
//     agent/bills-pending-paid.
//   * case 3, Bills - a lingering pending twin keeps the occurrence at
//     "pending" and stackBillPaid false. Cleared by agent/bills-pending-paid.
//   * case 1, Savings - the pending charge is in Spent but withholds the item's
//     allocation (saved/needed null). Cleared by #2150
//     (agent/savings-pending-counts).
// The known-failure ledger (known-failures.json) judges the simulator's fixed
// seeded sample only; these hand-written cases are not witnesses in that
// sample, so they are not registered there and the gate stays green. The
// fixing pull request registers its own gate case, as the gate's README says.
//
// Run one case: node test/ledger-simulator/pending-twin-counts-once.js 3
// Run all:     node test/ledger-simulator/pending-twin-counts-once.js

const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');

const AS_OF = '2026-10-14';
const DAY = '2026-10-12';
const TAG = 201;
const TRIP = 'commitment:trip';

const POWER = {
  id: 'power', label: 'Invented power', payee: 'Invented power company',
  amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed',
  rule: { lunchMoneyItemNames: ['Invented power'], lunchMoneyCategoryIds: [{ id: 104, name: 'Utilities' }] },
};
const NET = {
  id: 'net', label: 'Invented net', payee: 'Invented net company',
  amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed',
  rule: { lunchMoneyItemNames: ['Invented net'], lunchMoneyCategoryIds: [{ id: 105, name: 'Internet' }] },
};

const budgetRow = (fields = {}) => H.lm({ date: DAY, amount: 100, category: 'Groceries',
  account: 'chequing-b', payee: 'Invented market', ...fields });
const billRow = (fields = {}) => H.lm({ date: DAY, amount: 90, category: 'Utilities',
  account: 'chequing-a', payee: 'Invented power company', ...fields });
const netRow = (fields = {}) => H.lm({ date: DAY, amount: 90, category: 'Internet',
  account: 'chequing-a', payee: 'Invented net company', ...fields });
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

// 1. Pending only. One pending row, no twin.
//    Budget: 100 spent (one purchase). Bills: the 90 plan is paid (90, 0 left).
//    Savings: spend 70 of the 500 need -> need 500 - 70 = 430, fully funded
//    from the 1000 pool -> Saved 430.
async function casePendingOnly() {
  const result = await read([
    budgetRow({ id: 1001, pending: true }),
    billRow({ id: 1002, pending: true }),
    savingsRow({ id: 1003, pending: true }),
  ]);
  expectOnePurchase(result, {
    budgetSpent: 100,
    billStatus: 'PAID',
    billPaidState: 'paid',
    billPaid: true,
    billActual: 90,
    billRemaining: 0,
    savingsSpent: '$70',
    savingsSaved: 430,
    savingsNeeded: 430,
  }, 'case 1 pending only');
  return result;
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
    billActual: 90,
    billRemaining: 0,
    savingsSpent: '$70',
    savingsSaved: 430,
    savingsNeeded: 430,
  }, 'case 2 posted only');
  return result;
}

// 3. The lingering twin. The posted row arrives with a new id beside the
//    pending row it settles. The pair is one purchase: 100; 90 paid; 430.
async function caseLingeringTwin() {
  const result = await read([
    budgetRow({ id: 1021, pending: true }), budgetRow({ id: 1022 }),
    billRow({ id: 1023, pending: true }), billRow({ id: 1024 }),
    savingsRow({ id: 1025, pending: true }), savingsRow({ id: 1026 }),
  ]);
  expectOnePurchase(result, {
    budgetSpent: 100,
    billStatus: 'PAID',
    billPaidState: 'paid',
    billPaid: true,
    billActual: 90,
    billRemaining: 0,
    savingsSpent: '$70',
    savingsSaved: 430,
    savingsNeeded: 430,
  }, 'case 3 lingering twin');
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
    budgetRow({ id: 1051 }), budgetRow({ id: 1052, amount: -30, raw: { is_group_parent: true } }),
    billRow({ id: 1053 }), billRow({ id: 1054, amount: -30 }),
    savingsRow({ id: 1055 }), savingsRow({ id: 1056, amount: -20 }),
  ]);
  assert.deepEqual(surfaceRecord(result), {
    budgetSpent: 70,
    billStatus: 'PAID',
    billPaidState: 'paid',
    billPaid: true,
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
