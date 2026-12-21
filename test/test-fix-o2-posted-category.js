'use strict';
// LANE-O2: a category alone never ticks a POSTED bill either (TL ruling Dec 20 ~03:45, same rule as D4).
//
// Rule text (hand values come from these, not from the engine):
//  - CITATIONS L14: a payment is identified by the specific recurring link or qualifying bill history, never by
//    timing or category alone.
//  - AMENDMENTS-EXPORT L15 (3.1-3): no inference from amount or date alone.
//  - TL ruling D4 Dec 19 (pending) and Dec 20 (posted): a tick needs the item name, a note, or a ledger link to
//    the recurring item, PLUS account, window and band. A category alone is none of these.
//
// Invented ledger: a 90 power bill due the 12th; payroll lands the 9th; as of the 14th.
// Hand figures: with no debit the bill is due and unpaid: Bills Paid 0, remaining 90. A debit that pays no bill
// leaves the plan's 90 reserved, so Surplus equals the no-debit Surplus: it may stay or go LOW, never rise.
// A debit that does pay the bill (ledger link or item note) replaces the scheduled 90, not adds to it.
// Run: node test/test-fix-o2-posted-category.js        Figures and identifiers in this module are invented.

const assert = require('node:assert/strict');
const F = require('../public/forecast');
const H = require('./acceptance/harness');

const AS_OF = '2026-10-14';
const DAY = '2026-10-12';
const POWER = {
  id: 'power', label: 'Invented power', payee: 'Invented power company',
  amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed',
  rule: { lunchMoneyItemNames: ['Invented power'], lunchMoneyRecurringIds: ['8101'], lunchMoneyCategoryIds: [{ id: 104, name: 'Utilities' }] },
};
const row = (fields = {}) => H.lm({ date: DAY, amount: 90, category: 'Utilities',
  account: 'chequing-a', payee: 'Invented unrelated utility', ...fields });

function read(transactions) {
  H.resetCaptures();
  const w = H.baseWorld(AS_OF);
  w.bills = [POWER];
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    ...transactions,
  ];
  const { data, error } = H.dataOf(w);
  assert.equal(error, null, 'the invented provider reading applies');
  const advice = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(r => r.role === 'active');
  assert.ok(view, 'an active pay period is published');
  const power = (view.bills || []).find(item => item.id === 'power' && item.date === DAY);
  assert.ok(power, 'the power occurrence is published');
  return {
    surplus: Math.round(view.stackSummary.surplus.amount * 100) / 100,
    paid: power.stackBillPaid, evidence: power.stackBillPaymentEvidence, actual: power.actual,
    remaining: power.remaining, billsPaid: view.stackSummary.bills.paid,
  };
}

const NONE = read([]);
const CASES = [];
const add = (name, run) => CASES.push([name, run]);
const notPaid = (r, label) => {
  assert.equal(r.paid, false, label + ': not ticked');
  assert.equal(r.billsPaid, 0, label + ': Bills Paid 0');
  assert.equal(r.actual, null, label + ': no paid amount');
  assert.equal(r.remaining, 90, label + ': 90 remains');
};
const paid = (r, label) => {
  assert.equal(r.paid, true, label + ': ticked');
  assert.equal(r.billsPaid, 90, label + ': Bills Paid 90');
  assert.equal(r.remaining, 0, label + ': nothing remains');
};

// RED on BASE + LANE-O.diff: the release prints evidence posted-equal, paid true, Bills Paid 90.
add('posted category-only debit (unrelated payee, no link, no note) does not tick the bill', () => {
  const r = read([row({ id: 3001 })]);
  notPaid(r, 'posted category-only');
  assert.equal(r.surplus, NONE.surplus, 'Surplus does not move (never higher)');
});
// RED on BASE: the Grok rule 4 shape, a different amount (95 against a 90 bill).
add('posted category-only debit of a different amount does not tick the bill', () => {
  const r = read([row({ id: 3002, amount: 95 })]);
  notPaid(r, 'posted category-only 95');
  assert.ok(r.surplus <= NONE.surplus, 'Surplus never rises');
});
// RED on BASE: a memo naming no bill item is not a note naming one.
add('posted category-only debit with an unrelated memo does not tick the bill', () => {
  notPaid(read([row({ id: 3003, notes: 'Invented memo, no bill named' })]), 'posted + memo');
});

// Controls: still tick (each passes on BASE and after).
add('control: posted with the ledger link to the recurring item ticks', () => {
  const r = read([row({ id: 3011, raw: { recurring_id: 8101 } })]);
  paid(r, 'posted + recurring link');
  assert.equal(r.surplus, NONE.surplus);
});
add('control: posted with the item note ticks', () => {
  const r = read([row({ id: 3012, notes: 'bill paid: Invented power' })]);
  paid(r, 'posted + item note');
  assert.equal(r.surplus, NONE.surplus);
});
add('control: posted category-only debit from the other account never ticked', () => {
  notPaid(read([row({ id: 3014, account: 'chequing-b' })]), 'other account');
});
add('control: no debit at all', () => { notPaid(NONE, 'nothing'); });

// LANE-O still holds: a pending category-only debit does not tick; a sorted pending one does.
add('LANE-O control: pending category-only debit does not tick', () => {
  notPaid(read([row({ id: 3021, pending: true })]), 'pending category-only');
});
add('LANE-O control: pending with the recurring link ticks as sorted-pending', () => {
  const r = read([row({ id: 3022, pending: true, raw: { recurring_id: 8101 } })]);
  paid(r, 'pending + link');
  assert.equal(r.evidence, 'sorted-pending');
});

function proveFixO2(only = null) {
  const selected = only == null ? CASES : CASES.filter(([name], index) => String(index + 1) === String(only) || name === only);
  assert.ok(selected.length, 'no case named ' + only);
  let failed = 0;
  for (const [name, run] of selected) {
    try { run(); console.log('PASS  ' + name); } catch (error) {
      failed += 1;
      console.log('FAIL  ' + name + '\n' + String(error && error.message || error).replace(/^/gm, '      '));
    }
  }
  assert.equal(failed, 0, failed + ' case(s) failed');
}
module.exports = { proveFixO2, CASES };
if (require.main === module) {
  try { proveFixO2(process.argv[2]); console.log('PASS fix O2 posted category'); } catch (error) {
    console.error(error && error.message || error);
    process.exitCode = 1;
  }
}
