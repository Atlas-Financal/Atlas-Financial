'use strict';
// LANE-O (FIXMAP1 fault 2): a category alone never ticks a bill.
//
// Rule text (hand values come from these, not from the engine):
//  - CITATIONS L14: a payment is identified by the specific recurring link or
//    qualifying bill history, never by timing or category alone.
//  - AMENDMENTS-EXPORT L15 (3.1-3): no inference from amount or date alone.
//  - TL ruling D4 (Dec 19): a category alone never ticks a bill; the bill rule
//    needs the item name, a note or a link, plus account, window and band.
// NOT owner decision #2005 (counting a SORTED pending charge as spending): that
// stays. A pending debit with a recurring link or a "bill paid:" note is the
// ledger sort and still ticks the bill (controls below).
//
// Invented ledger: a 90 power bill due the 12th; payroll lands the 9th.
// Run: node test/test-fix-o-category-pending.js
// Figures and identifiers in this module are invented.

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

const billRow = (fields = {}) => H.lm({ date: DAY, amount: 90, category: 'Utilities',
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
  const asOf = F.budgetAsOf(data);
  const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(row => row.role === 'active');
  assert.ok(view, 'an active pay period is published');
  const power = (view.bills || []).find(item => item.id === 'power' && item.date === DAY);
  assert.ok(power, 'the power occurrence is published');
  return {
    data,
    surplus: Math.round(view.stackSummary.surplus.amount * 100),
    record: {
      status: power.status,
      paid: power.stackBillPaid,
      evidence: power.stackBillPaymentEvidence,
      actual: power.actual,
      remaining: power.remaining,
      billsPaid: view.stackSummary.bills.paid,
    },
  };
}

const UNPAID = { status: 'pending', paid: false, evidence: 'pending', actual: null, remaining: 90, billsPaid: 0 };
const SORTED = { status: 'PAID', paid: true, evidence: 'sorted-pending', actual: 90, remaining: 0, billsPaid: 90 };

const CASES = [];
const add = (name, run) => CASES.push([name, run]);

// RED on BASE: the release prints evidence 'pending-category', paid true, Bills Paid 90.
// Hand: nothing in the row is an item name, a note or a link, so no payment is identified:
// Bills Paid 0, remaining 90, status pending.
add('category-only pending debit from the Bills account does not tick the bill', () => {
  const r = read([billRow({ id: 2001, pending: true })]);
  assert.deepEqual(r.record, UNPAID);
  assert.ok(!JSON.stringify(r.data.liveOverlay).includes('categoryPending'),
    'no observed row carries a category-only tick mark');
});

// RED on BASE too: a memo that names no bill item is not a note that names one.
add('category-only pending debit with an unrelated memo does not tick the bill', () => {
  const r = read([billRow({ id: 2002, pending: true, notes: 'Invented memo, no bill named' })]);
  assert.deepEqual(r.record, UNPAID);
});

// Control: the same category-only row from another account never settled this bill.
add('control: category-only pending debit from the other account', () => {
  const r = read([billRow({ id: 2003, pending: true, account: 'chequing-b' })]);
  assert.equal(r.record.paid, false);
  assert.equal(r.record.billsPaid, 0);
});

// Control: nothing at all.
add('control: no debit at all', () => {
  const r = read([]).record;
  assert.equal(r.paid, false);
  assert.equal(r.billsPaid, 0);
  assert.equal(r.actual, null);
  assert.equal(r.remaining, 90);
});

// Controls: the ledger sort (#2005 stays). A recurring link, or a "bill paid:" item note,
// or both, makes the pending debit the payment of this occurrence at its own amount.
add('control: pending with recurring link and note is the sorted payment', () => {
  const r = read([billRow({ id: 2011, pending: true, notes: 'bill paid: Invented power', raw: { recurring_id: 8101 } })]);
  assert.deepEqual(r.record, SORTED);
});
add('control: pending with the recurring link alone is the sorted payment', () => {
  const r = read([billRow({ id: 2012, pending: true, raw: { recurring_id: 8101 } })]);
  assert.deepEqual(r.record, SORTED);
});
add('control: pending with the "bill paid:" item note alone is the sorted payment', () => {
  const r = read([billRow({ id: 2013, pending: true, notes: 'bill paid: Invented power' })]);
  assert.deepEqual(r.record, SORTED);
});

// Control (re-pointed by LANE-O2, TL ruling Dec 20): a posted debit ticks by its posted receipt only with the item name, a note
// or the ledger link to the recurring item. Before LANE-O2 a posted category alone ticked it (Bills Paid 90); now it does not.
add('control: posted debit with the recurring link still reads paid by its posted receipt', () => {
  const r = read([billRow({ id: 2021, raw: { recurring_id: 8101 } })]);
  assert.equal(r.record.paid, true);
  assert.equal(r.record.evidence, 'posted-verified');
  assert.equal(r.record.billsPaid, 90);
});
add('control: posted category-only debit no longer ticks (LANE-O2); see test-fix-o2-posted-category.js', () => {
  assert.deepEqual(read([billRow({ id: 2023 })]).record, { ...UNPAID, status: 'still due', evidence: 'none' });
});

// Side effect: the figure may only move LOW. The category-only debit is a 90 bill-sized debit that
// leaves the Bills account; it is counted once, in the bill's own deduction, exactly as with no
// row at all (the plan's 90 stays reserved), so Surplus matches the no-debit reading.
add('Surplus: category-only pending debit leaves Surplus as with no debit', () => {
  assert.equal(read([billRow({ id: 2031, pending: true })]).surplus, read([]).surplus);
});
// And the sorted pending payment replaces the scheduled deduction, never an extra one.
add('Surplus: sorted pending payment leaves Surplus as with no debit', () => {
  const sorted = read([billRow({ id: 2032, pending: true, raw: { recurring_id: 8101 } })]);
  assert.equal(sorted.surplus, read([]).surplus);
});

function proveFixOCategoryPending(only = null) {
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

module.exports = { proveFixOCategoryPending, CASES };

if (require.main === module) {
  try { proveFixOCategoryPending(process.argv[2]); console.log('PASS fix O category pending'); } catch (error) {
    console.error(error && error.message || error);
    process.exitCode = 1;
  }
}
