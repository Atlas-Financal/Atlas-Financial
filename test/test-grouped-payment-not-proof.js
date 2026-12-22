'use strict';
// Being put in a Lunch Money group is not proof that a payment reached a card. A posted Bills debit in a payment or
// transfer category that nothing identifies is money spent, whether it is grouped or not. Only a group that shows the
// other side (two posted rows, equal and opposite, on two household accounts, neither a purchase or its refund) proves it.
// Invented numbers only. World (test/fixtures/card-coverage-aggregate-world.js): Bills 500 before the rows, groceries
// budget 150, one 80 card grocery, a 25 card minimum.
//
// Hand arithmetic, with E = the unidentified debits. The Budget is one pot: it holds the larger of budgeted and spent.
//   Surplus without E = S0. The pot holds max(150, 80) = 150, so 70 of it is unspent.
//   With E the pot holds max(150, 80 + E), so Surplus falls by max(0, E - 70):
//     E = 105: 105 - 70 = 35.    E = 115: 45.    E = 300: 230.
//   Surplus without E here is 825 = 1,000 pay - 150 pot - 25 minimum.
//
// KNOWN GAP, not the settled rule: the rows marked GAP are a debit grouped with a card credit that does not prove the payment. They
// record what the engine does today (ordinary unsorted spending). Under amendment 3.3, decision 2 ("A posted payment that left a
// household account for a card and is not yet identified counts against Surplus in full, once.") and decision 4 ("no spending
// permission, transfer or sweep amount, and no card minimum marked paid, from unidentified evidence."), the grouped ones should
// become: available now withheld, and Surplus 825 - 105 = 720, or 825 - 115 = 710 for three rows. A debit with no card evidence at
// all (alone, or split on one account) is settled as written here.
const assert = require('node:assert/strict');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');

const generic = { payee: 'Invented payment', original_name: 'Invented payment', category_name: 'Payment, Transfer' };
const G = { group_parent_id: 777001 };
const purchase = ['card', 80, null, 'purchase'];
const bills = (amount, extra) => ['bills', amount, null, 'cash', { ...generic, ...extra }];
const card = (amount, extra) => ['card', -amount, null, 'credit', { ...generic, ...extra }];
let checks = 0;
const eq = (actual, expected, why) => { assert.deepEqual(actual, expected, why); checks++; };
function read(rows, opts) {
  const s = run(world([purchase, ...rows], opts));
  const other = s.period.householdBudget.find(row => row.id === 'other-spending');
  return { surplus: s.period.stackSummary.surplus.amount, pot: s.period.budgetHold, other: other ? other.spent : 0,
    payments: s.coverage.payments.length };
}
const spent = (amount, surplus) => ({ surplus, pot: 80 + amount, other: amount, payments: 0 });

eq(read([]), { surplus: 825, pot: 150, other: 0, payments: 0 }, 'control: 1,000 - 150 - 25 = 825');

// Grouped but unproven: each reads exactly as the same rows ungrouped, counted once in the pot.
for (const extra of [{}, G]) {
  const how = extra.group_parent_id ? 'grouped' : 'ungrouped';
  eq(read([bills(60, extra), bills(45, extra)]), spent(105, 790), `${how}, two debits on one account: 825 - (105 - 70) = 790`);
  eq(read([bills(105, extra)]), spent(105, 790), `${how}, one debit with no other side shown: 790`);
  eq(read([bills(300, extra)]), spent(300, 595), `${how}, a debit larger than the pot: 825 - (300 - 70) = 595`);
  // GAP when grouped: should become 720.
  eq(read([bills(105, extra), card(100, extra)]), spent(105, 790), `${how}, the card received a different amount: 790`);
  // GAP when grouped: should become 710.
  eq(read([bills(105, extra), card(105, extra), bills(10, extra)]), spent(115, 780),
    `${how}, three rows: which debit the card received is not shown, 825 - (115 - 70) = 780`);
}
// Two equal rows on the same account show no other side: money out is still counted once.
eq(read([bills(105, G), bills(-105, G)]), spent(105, 790), 'grouped, an equal credit on the same account: 790');
// A group whose other row is a purchase's refund (Groceries) is not a card payment: the 105 is spent, 790. GAP: would become 720 if a
// purchase's refund counts as a card credit for amendment 3.3; the older rule (the category wins, read as ungrouped) keeps 790.
{
  const refund = { ...G, payee: 'Invented grocer', original_name: 'Invented grocer', category_name: 'Groceries' };
  eq(read([bills(105, G), card(105, refund)]), spent(105, 790), 'grouped with a Groceries refund: 790');
}
// A pending receipt is not yet the other side: the posted debit is not proven by it. GAP: the 105 should come off Surplus in full
// as an unidentified card payment, 720, and not be counted in Other spending.
{
  const s = run(world([purchase, bills(105, G), card(105, { ...G, is_pending: true })]));
  eq(s.period.householdBudget.filter(row => row.id === 'other-spending').map(row => row.spent), [105],
    'grouped with a pending card credit: the 105 is still counted as spent');
}

// A genuine card payment still counts once: never also as spending. 105 pays the 25 minimum and the 80 purchase,
// both already deducted, so Surplus stays 825.
for (const rows of [[bills(105, G), card(105, G)], [card(105, G), bills(105, G)]]) {
  eq(read(rows), { surplus: 825, pot: 150, other: 0, payments: 1 }, 'a genuine group: one payment, no spending, 825');
}
// The genuine group stays proven by its own two rows when the card ledger cannot answer at all.
{
  const x = world([purchase, bills(105, G), card(105, G)]);
  const s = run(x, packet => { packet.transactions.find(tx => tx.amount === 80).coverageRef = null; });
  assert.equal(s.coverage.status, 'unavailable', 'the card ledger is withheld in this world'); checks++;
  eq(s.period.householdBudget.filter(row => row.id === 'other-spending' && row.spent).length, 0,
    'the genuine payment is not turned into spending by an unrelated card gap');
}
// Money moved to the household's own Savings, both sides shown by the group, is not spending.
eq(read([bills(105, G), ['savings', -105, null, 'cash', { ...generic, ...G }]], { savingsOpening: 1000 }),
  { surplus: 825, pot: 150, other: 0, payments: 0 }, 'a grouped move to Savings: 825, nothing spent');

console.log(`  PASS  a Lunch Money group alone never hides a payment from spending (${checks} checks)`);
