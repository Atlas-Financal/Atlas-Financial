'use strict';

// A posted debit whose payee names one card while its category or note names another is a payment nobody can name. From Bills it lowers Surplus and
// Balance After Deductions once each, in full; from Savings it takes nothing off either (3.11). It pays neither card's minimum. Available now, spending permission and every transfer
// figure are withheld, and nothing else on the page goes blank. Before this change a debit whose payee and category disagreed was never
// counted as unnamed: available now and the weekly cap still published, and Balance After Deductions did not fall.
//
// Amendment 3.3, decision 2: "A posted payment that left a household account for a card and is not yet identified counts against Surplus
// in full, once."
// Amendment 3.3, decision 4: "Unchanged and strict: no spending permission, transfer or sweep amount, and no card minimum marked paid,
// from unidentified evidence. Money that can be moved follows the real account balance. Saved history is immutable."
//
// Invented data only (test/fixtures/card-coverage-aggregate-world, the real observer, the live plan and Forecast). Hand arithmetic, as of
// 2026-09-20 in the pay period that opened 2026-09-18, Bills 500 before the debit:
//   income 1000, groceries 150, card one's minimum 25, card two's 40.
//   No card payment:    1000 - 150 - 25 - 40 = 785.  Available now: 500 - 150 - 25 - 40 = 285.
//   Two cards named, 30: from Bills 785 - 30 = 755 for both figures, once; from Savings both stay 785. Both minimums stay due in full (25 and 40). Available now is withheld.
//   All three name card two, 40: its minimum is paid and stays deducted, so 785. Available now: 500 - 40 - 150 - 25 = 285.
const assert = require('node:assert/strict');
const { loadWithInventedIdentity } = require('../lib/invented-identity');
const { world, run } = loadWithInventedIdentity('card-coverage-aggregate-world');

const AS_OF = '2026-09-20', SENT = '2026-09-19';
const CATEGORIES = { one: { category_id: 9001, category_name: 'Minimum payment - TD Travel Visa' },
  two: { category_id: 9002, category_name: 'Minimum payment - Amazon Mastercard' } };
const NOTE = { one: 'card payment: Travel Visa', two: 'card payment: MBNA' };
const PAYEE_TWO = 'MBNA M/C';

function read(debit, { payDownOnly } = {}) {
  const { amount = 30, payee = 'AB123 TFR-TO C/C', category, note, account = 'bills', pending = false, date = SENT } = debit || {};
  const rows = debit ? [[account, amount, date, 'cash', { id: 91001, payee, original_name: payee,
    ...(CATEGORIES[category] || { category_name: 'Credit Card Payment' }), is_pending: pending, ...(note ? { notes: NOTE[note] } : {}) }]] : [];
  const { advice, period, coverage } = run(world(rows, { asOf: AS_OF, savingsOpening: 500, twoCards: true, payDownOnly, edit(x) {
    x.payload.categories = Object.values(CATEGORIES).map(row => ({ id: row.category_id, name: row.category_name, is_income: false,
      is_group: false, exclude_from_totals: true, exclude_from_budget: true }));
    x.data.plan.obligations.push({ id: 'mbna', label: 'Second invented minimum', debtId: 'mbna', effect: 'payment', frequency: 'once',
      date: AS_OF, amount: 40, payingAccount: 'chequing-a', confidence: 'confirmed' });
  } }));
  const bill = id => { const row = period.bills.find(part => part.id === id); return [row.status, row.remaining]; };
  const { credit, surplus } = period.stackSummary, alloc = advice.paydayAllocation;
  const deducted = id => credit.lines.find(line => line.id === id).deduction.amount;
  return { paydayPlan: advice.planSpendPaydayFunding.status, figures: [surplus.amount, period.balanceAfterDeductions], available: period.fromTodayFunding.availableNow ?? null,
    minimums: [bill('travel'), bill('mbna')], unnamed: Array.from(credit.unconfirmedPayments || [], row => row.amount),
    rest: { income: surplus.terms.income, budget: period.budgetHold, deducted: [deducted('travelvisa'), deducted('mbna')],
      coverage: coverage.status, issues: coverage.issues.length },
    permission: [advice.weekly, alloc.weeklyCap, alloc.spendPermission, alloc.supportedAllowance, period.paydaySweep,
      period.fromTodayFunding.contribution, advice.currentPeriodAction?.spendPermission].map(value => value ?? null) };
}
const REST = { income: 1000, budget: 150, deducted: [25, 40], coverage: 'ready', issues: 0 };
const NOTHING = [null, null, null, null, null, null, null];
const DUE = [['still due', 25], ['still due', 40]];

async function proveTwoCardsNamedIsUnnamed() {
  const none = read(null);
  assert.deepEqual([none.figures, none.available, none.minimums, none.rest], [[785, 785], 285, DUE, REST], 'no card payment');

  const conflicts = { 'payee against category, no note': { payee: PAYEE_TWO, category: 'one' },
    'payee and note against category': { payee: PAYEE_TWO, category: 'one', note: 'two' },
    'payee against category and note': { payee: PAYEE_TWO, category: 'one', note: 'one' },
    'payee against note': { payee: PAYEE_TWO, note: 'one' },
    'category against note': { category: 'one', note: 'two' } };
  for (const [name, debit] of Object.entries(conflicts)) for (const account of ['bills', 'savings']) for (const payDownOnly of [undefined, ['mbna']]) {
    const label = `${name}, from ${account}${payDownOnly ? ', card two a manual card' : ''}`;
    const r = read({ ...debit, account }, { payDownOnly });
    assert.deepEqual(r.figures, account === 'savings' ? [785, 785] : [755, 755], label + (account === 'savings'
      ? ': a Savings payment takes nothing off Surplus or Balance After Deductions' : ': Surplus and Balance After Deductions fall by 30, once each'));
    assert.deepEqual(r.minimums, DUE, label + ': neither minimum is paid');
    assert.equal(r.available, null, label + ': available now is withheld');
    assert.deepEqual(r.permission, NOTHING, label + ': no spending permission, sweep or transfer figure');
    assert.deepEqual(r.unnamed, [30], label + ': shown once under Credit');
    assert.deepEqual(r.rest, REST, label + ': income, Budget and both card deductions stay');
  }

  // Controls. Payee, category and note agree on card two: its 40 is paid and every figure publishes.
  const agree = read({ amount: 40, payee: PAYEE_TWO, category: 'two', note: 'two' }, { payDownOnly: ['mbna'] });
  assert.deepEqual([agree.figures, agree.available, agree.minimums, agree.unnamed, agree.rest],
    [[785, 785], 285, [['still due', 25], ['PAID', 0]], [], REST], 'all three agree');
  assert.ok(agree.permission[0] !== null && agree.permission[2] !== null, 'all three agree: the spending permission publishes');
  // Payee and note agree and no minimum category is set: 30 of the 40 is paid, 10 is left. Available now: 470 - 150 - 25 - 10 = 285.
  const named = read({ payee: PAYEE_TWO, note: 'two' }, { payDownOnly: ['mbna'] });
  assert.deepEqual([named.figures, named.available, named.minimums, named.unnamed, named.rest],
    [[785, 785], 285, [['still due', 25], ['still due', 10]], [], REST], 'payee and note agree');
  // A payment sent in the period before this one is already out of the balance: it lowers neither figure again.
  // 500 - 30 = 470 in Bills, so available now is 470 - 150 - 25 - 40 = 255.
  const before = read({ payee: PAYEE_TWO, category: 'one', date: '2026-09-10' });
  assert.deepEqual([before.figures, before.available, before.minimums, before.unnamed], [[785, 785], 255, DUE, []], 'sent before this pay period');
  // A pending one has not left the account: neither figure falls.
  const pending = read({ payee: PAYEE_TWO, category: 'one', pending: true });
  assert.deepEqual([pending.figures, pending.minimums, pending.unnamed], [[785, 785], DUE, []], 'still pending');
  // The spending plan for the paydays ahead is withheld once a two-card payment has posted, not while it is pending.
  const plan = pending => read({ payee: PAYEE_TWO, note: 'one', pending }).paydayPlan;
  assert.deepEqual([plan(true), plan(false)], ['ready', 'unavailable'], 'the payday plan: pending, then posted');
  console.log('PASS a payment naming two cards is unnamed: counted once, pays neither minimum, no permission from it');
}

module.exports = { proveTwoCardsNamedIsUnnamed };
if (require.main === module) proveTwoCardsNamedIsUnnamed().catch(error => { console.error(error); process.exit(1); });
