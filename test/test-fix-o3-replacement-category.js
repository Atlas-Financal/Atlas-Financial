'use strict';
// LANE-O3: a category alone never ticks a POSTED bill, even when the posted row is the provider-native replacement of a
// pending authorisation whose only bill evidence was the confirmed single-bill category (TL ruling Dec 20, same rule as O2/D4).
//
// Rule text (hand values come from these, not from the engine):
//  - CITATIONS L14: a payment is identified by the specific recurring link or qualifying bill history, never by timing or
//    category alone.
//  - AMENDMENTS-EXPORT L15 (3.1-3): no inference from amount or date alone; evidence is counted once.
//  - 3.7 one pot: the Budget pot deducts max(budget, spent) = max(400, spent), so a 90 or 95 debit inside 400 leaves Surplus at
//    1400 - 90 (the bill's reserved plan amount) - 400 = 910.
//  - TL ruling Dec 20 (O2 and O3): a tick needs the item name, a note, or the ledger link to the recurring item (inherited from
//    a pending leg too); a pending row keeps its category link (no tick); a category alone is none of these.
//
// Invented ledger: a 90 power bill due the 12th; payroll lands the 9th; as of the 14th.
// Hand figures for a debit that pays no bill: Bills Paid 0, bill still due, remaining 90, evidence none, the debit counted once
// as Other spending (its amount), Surplus 910 (never higher; 95 gives 910, not the old wrong 905: 3.7).
// Run: node test/test-fix-o3-replacement-category.js        Figures and identifiers in this module are invented.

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
    paid: power.stackBillPaid, evidence: power.stackBillPaymentEvidence, actual: power.actual, status: power.status,
    remaining: power.remaining, billsPaid: view.stackSummary.bills.paid,
    // The debit lands in the Budget row its own category belongs to; the sum of the rows is the once-counted spending.
    otherSpent: (view.householdBudget || []).reduce((sum, item) => sum + (Number(item.spent) || 0), 0),
  };
}

const NONE = read([]);
const CASES = [];
const add = (name, run) => CASES.push([name, run]);
// The ruled outcome for a debit that pays no bill: nothing ticked, the debit counted once as spending.
const notPaid = (r, label, spent = 90) => {
  assert.equal(r.paid, false, label + ': not ticked');
  assert.equal(r.billsPaid, 0, label + ': Bills Paid 0');
  assert.equal(r.actual, null, label + ': no paid amount');
  assert.equal(r.remaining, 90, label + ': 90 remains');
  assert.equal(r.status, 'still due', label + ': still due');
  assert.equal(r.evidence, 'none', label + ': no evidence');
  assert.equal(r.otherSpent, spent, label + ': the debit is counted once, as spending');
  assert.equal(r.surplus, NONE.surplus, label + ': Surplus equals the no-debit Surplus (never higher, never the old low figure)');
};
const paid = (r, label) => {
  assert.equal(r.paid, true, label + ': ticked');
  assert.equal(r.billsPaid, 90, label + ': Bills Paid 90');
  assert.equal(r.remaining, 0, label + ': nothing remains');
  assert.equal(r.otherSpent, 0, label + ': not also counted as spending');
  assert.equal(r.surplus, NONE.surplus, label + ': Surplus unchanged');
};
const plaidPair = (pendingFields, postedFields) => [
  row({ id: 9301, pending: true, raw: { plaid_metadata: { transaction_id: 'plaid-p1' } }, ...pendingFields }),
  row({ id: 9302, raw: { plaid_metadata: { transaction_id: 'plaid-s1', pending_transaction_id: 'plaid-p1' } }, ...postedFields }),
];

// RED on stack + O2: each prints evidence posted-equal (or posted-differs), paid true, Bills Paid 90 (95).
add('same Lunch Money id, category-only pending then posted: not ticked', () => {
  notPaid(read([row({ id: 900, pending: true }), row({ id: 900 })]), 'same id');
});
add('directed Plaid link, category-only pending then posted: not ticked', () => {
  notPaid(read(plaidPair()), 'plaid link');
});
add('same id, posted leg\'s category renamed: not ticked (a renamed category blocks)', () => {
  notPaid(read([row({ id: 905, pending: true }), row({ id: 905, raw: { category_name: 'Anything Renamed' } })]), 'renamed');
});
add('same id, posted leg in another category: not ticked', () => {
  notPaid(read([row({ id: 912, pending: true }), row({ id: 912, category: 'Groceries' })]), 'other category');
});
add('same id, pending 90 and posted 95: not ticked, Surplus 910 (3.7 one pot), spending 95', () => {
  const r = read([row({ id: 906, pending: true, amount: 90 }), row({ id: 906, amount: 95 })]);
  notPaid(r, 'posted 95', 95);
  assert.equal(r.surplus, 910, 'Surplus is 1400 - 90 - max(400, 95) = 910, not the old 905');
});
add('same id, posted leg\'s payee is the bill\'s own, category only: not ticked, read as the same posted row alone', () => {
  const payee = { payee: 'Invented power company' };
  const r = read([row({ id: 908, pending: true }), row({ id: 908, ...payee })]);
  const alone = read([row({ id: 3002, ...payee })]);
  assert.equal(r.paid, false, 'payee + category: not ticked');
  assert.equal(r.billsPaid, 0, 'payee + category: Bills Paid 0');
  assert.equal(r.status, 'still due', 'payee + category: still due');
  assert.equal(r.remaining, 90, 'payee + category: 90 remains');
  // A bill-payee debit with no history is held as a candidate (not counted as spending) on its own too: same reading either way.
  assert.deepEqual(r, alone, 'payee + category: identical to the posted debit read alone');
  assert.equal(r.surplus, NONE.surplus, 'payee + category: Surplus unchanged');
});
add('same id, posted four days after the due date: not ticked at all (no half tick)', () => {
  const r = read([row({ id: 903, pending: true }), row({ id: 903, date: '2026-10-16' })]);
  assert.equal(r.paid, false, 'late posted: not ticked');
  assert.equal(r.billsPaid, 0, 'late posted: Bills Paid 0');
  assert.equal(r.actual, null, 'late posted: no paid amount');
  assert.equal(r.status, 'still due', 'late posted: still due, not PAID');
  assert.equal(r.remaining, 90, 'late posted: 90 remains');
  assert.ok(r.surplus <= NONE.surplus, 'late posted: Surplus never rises');
});

// Controls (each passes before and after).
add('control: posted debit on its own, category only: not ticked (O2)', () => {
  notPaid(read([row({ id: 3001 })]), 'posted alone');
});
add('control: pending alone, category only: not ticked, reads pending (LANE-O)', () => {
  const r = read([row({ id: 911, pending: true })]);
  assert.equal(r.paid, false); assert.equal(r.billsPaid, 0); assert.equal(r.status, 'pending'); assert.equal(r.remaining, 90);
});
add('control: same id, recurring link on both legs: ticks', () => {
  paid(read([row({ id: 901, pending: true, raw: { recurring_id: 8101 } }), row({ id: 901, raw: { recurring_id: 8101 } })]), 'link both');
});
add('control: same id, recurring link on the pending leg only (inherited): ticks', () => {
  paid(read([row({ id: 902, pending: true, raw: { recurring_id: 8101 } }), row({ id: 902 })]), 'link inherited');
});
add('control: same id, item note on the pending leg only (inherited): ticks', () => {
  paid(read([row({ id: 913, pending: true, notes: 'bill paid: Invented power' }), row({ id: 913 })]), 'note inherited');
});
add('control: same id, item note on the posted leg only: ticks', () => {
  paid(read([row({ id: 907, pending: true }), row({ id: 907, notes: 'bill paid: Invented power' })]), 'posted note');
});
add('control: directed Plaid link, recurring link on the pending leg: ticks', () => {
  paid(read(plaidPair({ raw: { recurring_id: 8101, plaid_metadata: { transaction_id: 'plaid-p1' } } })), 'plaid + inherited link');
});
add('control: same id from the other account: never ticked', () => {
  notPaid(read([row({ id: 909, pending: true, account: 'chequing-b' }), row({ id: 909, account: 'chequing-b' })]), 'other account');
});
add('control: pending in one account, posted in the other: not ticked', () => {
  notPaid(read([row({ id: 910, pending: true, account: 'chequing-b' }), row({ id: 910 })]), 'moved account');
});
add('control: same-day unlinked debits keep the pending bill evidence and posted spending', () => {
  // Dec 25, 2026: unlinked rows stay separate. The pending 90 sits on the bill reserve and the posted 90 is Other, so 1400 - 90 - max(400, 90) = 910.
  assert.deepEqual(read([row({ id: 3041, pending: true }), row({ id: 3042 })]), {
    surplus: 910, paid: false, evidence: 'pending', actual: null, status: 'pending', remaining: 90, billsPaid: 0, otherSpent: 90,
  });
  notPaid(read([row({ id: 3041, pending: true }), row({ id: 3042, raw: { pending_transaction_id: 3041 } })]), 'linked pair', 90);
});


function proveFixO3(only = null) {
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
module.exports = { proveFixO3, CASES };
if (require.main === module) {
  try { proveFixO3(process.argv[2]); console.log('PASS fix O3 replacement category'); } catch (error) {
    console.error(error && error.message || error);
    process.exitCode = 1;
  }
}
