'use strict';
/* A household debit filed in "Minimum payment - <card X>" whose "card payment:" note names a different definite card
 * Y (lead ruling, ATLAS LEAD 11, 2026-11-19, found by LEDGER A on #1407). Neither the category nor the note wins
 * silently: the debit counts toward neither card's minimum, X's minimum stays to confirm, and the debit is held To
 * confirm once (one listing, no double count with #1388 / #1401 / #1407). The shared reading is #1407's
 * cardPaymentDestinationConflict over three definite cards: the payee identity's card, the posted minimum category's
 * card and the note's card. Any two that disagree are a conflict, with or without a note, with no precedence (Atlas
 * blocker on #1412 and the lead's ruling for its repair).
 * Pending rows stay label-only (#1402): a conflicted pending debit gets no Payment pending label.
 *
 * Path: invented raw Lunch Money rows (category and note) -> scripts/live-plan.js fromObservation (the card-minimum
 * category observer, the served packet) -> Forecast.recommend (bill rows, the held list, the card drawer, From-today
 * funding, Balance After Deductions).
 *
 * Invented world (test/fixtures/card-coverage-aggregate-world.js): payday anchor 2026-09-18, as of 2026-09-20, Bills
 * 500, groceries 150, the travel card's 25 minimum due on the as-of, income 1000. A 25 Bills debit "TFR-TO C/C" filed
 * in "Minimum payment - TD Travel Visa". By hand:
 *   - Control (no note) and same card (note Travel Visa): the minimum is paid (PAID, 0 left); nothing held;
 *     available = 500 - 25 - 150 = 325; Balance After Deductions = 1000 - 25 - 150 = 825.
 *   - Conflict (note TD Cash Back Visa): no payment record; the travel minimum stays still due (25); the debit shows once,
 *     under Credit as an unassigned payment (reason 'card-payment-destination-conflict'), and not under Other spending;
 *     available now is withheld; Balance After Deductions and Surplus = 1000 - 25 - 150 - 25 = 800, against the control's 825.
 *   - Card Y's own minimum (a second card, 40 due on the as-of, note naming it): stays still due (40), never paid by
 *     this debit.
 *   - From Savings: the observer never reads a Savings-funded debit as a minimum payment (Bills untouched), so the
 *     travel minimum stays due either way. Credit leaves both unassigned, so available now is withheld in both; the
 *     conflicted one is not held (Savings) and the drawer asks once, naming the conflict.
 *   - An owner record of the debit for the travel occurrence: the owner decides, as before (owned, not held).
 *   - Pending: control pending lists Payment pending; conflicted pending lists nothing.
 *
 * Amendment 3.3, decision 2: "A posted payment that left a household account for a card and is not yet identified counts
 * against Surplus in full, once." It shows in one place, Credit; decision 3 puts "Unsorted everyday items" in Other
 * spending, and a card payment is not one.
 * Amendment 3.3, decision 4: "Unchanged and strict: no spending permission, transfer or sweep amount, and no card
 * minimum marked paid, from unidentified evidence. Money that can be moved follows the real account balance. Saved
 * history is immutable."
 * Available now is treated as a figure of that kind: it is withheld while a card payment is unnamed.
 *
 * `node test/test-card-minimum-category-note-conflict.js`
 */
const assert = require('node:assert/strict');
const crypto = require('crypto');
const F = require('../public/forecast');
const Category = require('../scripts/card-minimum-category');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const CATEGORY = 'Minimum payment - TD Travel Visa';
const MBNA_CATEGORY = 'Minimum payment - Amazon Mastercard';
function serve({ notes = null, account = 'bills', pending = false, opts = {}, edit, payee = 'TFR-TO C/C',
  originalName = 'AB123 TFR-TO C/C', category = true } = {}) {
  const named = category === 'mbna' ? { category_id: 9002, category_name: MBNA_CATEGORY }
    : category ? { category_id: 9001, category_name: CATEGORY } : { category_name: 'Credit Card Payment' };
  const rows = [[account, 25, null, 'cash', { id: 91001, payee, original_name: originalName, ...named,
    is_pending: pending, ...(notes ? { notes } : {}) }]];
  const x = world(rows, { savingsOpening: 500, ...opts, edit: x => {
    x.payload.categories = [{ id: 9001, name: CATEGORY, is_income: false, is_group: false,
      exclude_from_totals: true, exclude_from_budget: true },
    { id: 9002, name: MBNA_CATEGORY, is_income: false, is_group: false,
      exclude_from_totals: true, exclude_from_budget: true }];
    if (edit) edit(x);
  } });
  const s = run(x);
  const evidence = s.observed.data.plan.cardMinimumCategoryEvidence || {};
  const period = s.advice.defaultView.calendarPeriods[0];
  const held = period.heldOutflowsToConfirm;
  const moved = (period.householdBudget.find(r => r.id === 'other-spending')?.recon || [])
    .filter(r => r.reclassifiedCashDebit === true);
  const unassigned = [...(held?.recon || []), ...moved];
  // The debit's one place: Credit's unassigned payments. `held` below is every row it could have under Other spending.
  const credit = s.period.stackSummary.credit;
  const bill = id => (s.advice.defaultView.bills || []).filter(b => b.id === id).map(b => [b.status, b.remaining]);
  return { s, evidence, payments: (evidence.payments || []).length, pendingPayments: evidence.pendingPayments || null,
    travel: bill('travel'), second: bill('second-minimum'), mbna: bill('mbna'),
    held: unassigned.map(r => [r.amount, r.reason || r.includeReason || null]),
    credit: (credit.unconfirmedPayments || []).map(r => [r.amount, r.reason || null]), creditTotal: credit.unassignedConfirmed.amount,
    surplus: s.period.stackSummary.surplus.amount, withheld: s.period.fromTodayFunding.status === 'unavailable'
      && s.period.fromTodayFunding.availableNow === null,
    asked: ((period.cardPurchaseCoverage || {}).toConfirm || []).map(r => [r.amount, r.diagnostic || null]),
    available: s.period.fromTodayFunding.availableNow, afterDeductions: s.advice.defaultView.predictedEndingBalance,
    reconciled: (s.coverage.payments || []).filter(p => p.status === 'reconciled').length,
    debit: s.packet.transactions.find(t => t.amount === 25) };
}

// Shown and counted exactly once, under Credit, and nowhere under Other spending.
const onceInCredit = x => same(x.credit, [[25, 'card-payment-destination-conflict']]) && x.creditTotal === 25 && x.held.length === 0;
const place = x => [x.credit, x.creditTotal, x.held];

console.log('posted, from Bills');
const control = serve();
ok(control.payments === 1 && same(control.travel, [['PAID', 0]]) && control.held.length === 0,
  'control (category X, no note): pays the travel minimum; nothing held', JSON.stringify([control.travel, control.held]));
ok(control.credit.length === 0 && control.creditTotal === 0 && control.surplus === 825 && control.afterDeductions === 825,
  'control: nothing unassigned under Credit; Surplus and Balance After Deductions 1000 - 25 - 150 = 825',
  JSON.stringify([control.credit, control.creditTotal, control.surplus, control.afterDeductions]));
const sameCard = serve({ notes: 'card payment: Travel Visa' });
ok(sameCard.payments === 1 && same(sameCard.travel, [['PAID', 0]]) && sameCard.held.length === 0
  && sameCard.available === 325 && sameCard.afterDeductions === 825, 'same card (X, note X): as control; 325 / 825');
const conflict = serve({ notes: 'card payment: TD Cash Back Visa' });
ok(conflict.debit.minimumCategoryDebt === 'travelvisa' && conflict.debit.cardPaymentNoteDestination === 'cashback'
  && !Object.hasOwn(conflict.debit, 'notes'), 'the packet carries both cards (category travel, note cash back), never the note text');
ok(conflict.payments === 0 && same(conflict.evidence.disagreements, []) && same(conflict.travel, [['still due', 25]]),
  'conflict (X, note Y): no payment record; the travel minimum stays still due (25)', JSON.stringify(conflict.travel));
ok(F.cardMinimumState(conflict.s.observed.data.plan, '2026-09-20').status === 'incumbent',
  'conflict: no card-minimum issue is raised (nothing withheld globally)');
ok(onceInCredit(conflict) && same(conflict.asked, [[25, 'card-payment-destination-conflict']]),
  'conflict: shown once, under Credit and not under Other; the drawer still asks about the card conflict',
  JSON.stringify([place(conflict), conflict.asked]));
ok(conflict.withheld && conflict.surplus === 800 && conflict.afterDeductions === 800,
  'conflict: Surplus and Balance After Deductions fall once, 825 to 800; available now is withheld',
  JSON.stringify([conflict.available, conflict.surplus, conflict.afterDeductions]));

console.log('card Y\'s own minimum is not paid either');
{
  const second = x => x.data.plan.obligations.push({ id: 'second-minimum', label: 'Invented second minimum', debtId: 'mbna',
    effect: 'payment', frequency: 'once', date: x.asOf, amount: 40, payingAccount: 'chequing-a', confidence: 'confirmed' });
  const opts = { twoCards: true };
  const base = serve({ opts, edit: second });
  const toY = serve({ notes: 'card payment: MBNA', opts, edit: second });
  ok(same(base.second, [['still due', 40]]) && same(toY.second, [['still due', 40]]),
    'the second card\'s 40 minimum stays still due with or without a note naming it', JSON.stringify([base.second, toY.second]));
  ok(toY.payments === 0 && same(toY.travel, [['still due', 25]]) && onceInCredit(toY),
    'noted for the second card: pays neither minimum; shown once, under Credit', JSON.stringify([toY.travel, place(toY)]));
  // By hand: control 1000 - 25 - 40 - 150 = 785; conflicted 785 - 25 = 760.
  ok(base.afterDeductions === 785 && toY.afterDeductions === 760 && base.surplus === 785 && toY.surplus === 760 && toY.withheld,
    'noted for the second card: exactly one 25 more out than the control, no double count; available now withheld',
    JSON.stringify([base.afterDeductions, toY.afterDeductions, base.surplus, toY.surplus, toY.available]));
}

console.log('a payee that agrees with the note never masks a contradicting category (Atlas blocker on #1412)');
{
  // Invented: two cards, MBNA configured for pay-down with its own 40 minimum, the travel card's 25 minimum, Bills
  // 500, groceries 150. A 25 Bills debit with payee MBNA PAYMENT and note "card payment: MBNA". By hand:
  //   - no category (control): pay-down settles it against MBNA (one reconciled payment, MBNA 15 left);
  //     available = 500 - 25 debit - 25 travel - 15 MBNA - 150 = 285.
  //   - filed as Minimum payment - TD Travel Visa: the category contradicts the note, so it pays neither card: no
  //     reconciliation, travel still due 25, MBNA still due 40, shown once under Credit; available now is withheld;
  //     Surplus and Balance After Deductions 1000 - 25 - 40 - 150 - 25 = 760, the 25 debit below the control's 785.
  const opts = { twoCards: true, payDownOnly: ['mbna'] };
  const second = x => x.data.plan.obligations.push({ id: 'second-minimum', label: 'Invented second minimum', debtId: 'mbna',
    effect: 'payment', frequency: 'once', date: x.asOf, amount: 40, payingAccount: 'chequing-a', confidence: 'confirmed' });
  const mbnaPayee = { payee: 'MBNA PAYMENT', originalName: 'MBNA PAYMENT', notes: 'card payment: MBNA', opts, edit: second };
  const payDown = serve({ ...mbnaPayee, category: false });
  ok(payDown.reconciled === 1 && same(payDown.second, [['still due', 15]]) && payDown.held.length === 0 && payDown.available === 285,
    'control (payee and note MBNA, no category): pay-down settles MBNA; 15 left; available 285',
    JSON.stringify([payDown.reconciled, payDown.second, payDown.held, payDown.available]));
  const all = serve(mbnaPayee);
  ok(all.debit.cardPaymentDestination === 'mbna' && all.debit.minimumCategoryDebt === 'travelvisa'
    && all.debit.cardPaymentNoteDestination === 'mbna', 'the served row carries all three: payee MBNA, category travel, note MBNA');
  ok(all.payments === 0 && all.reconciled === 0 && same(all.travel, [['still due', 25]]) && same(all.second, [['still due', 40]]),
    'all three set: pays neither card: no minimum payment, no pay-down reconciliation; both minimums still due (25, 40)',
    JSON.stringify([all.payments, all.reconciled, all.travel, all.second]));
  ok(onceInCredit(all) && all.asked.length === 0,
    'all three set: shown once, under Credit with the conflict reason, not under Other', JSON.stringify([place(all), all.asked]));
  ok(payDown.surplus === 785 && all.surplus === 760, 'all three set: Surplus exactly the 25 debit below the control (785, 760)',
    JSON.stringify([payDown.surplus, all.surplus]));
  ok(all.withheld && payDown.afterDeductions - all.afterDeductions === 25,
    'all three set: available now withheld; Balance After Deductions exactly the 25 debit below the control (no double count)',
    JSON.stringify([all.available, payDown.afterDeductions, all.afterDeductions]));
}

console.log('any two definite cards that disagree are a conflict; all three agreeing is not (lead ruling on #1412)');
{
  // Invented: two cards, MBNA configured for pay-down with its own 20 minimum (obligation 'mbna', whose identity is
  // the "MBNA M/C" payee), the travel card's 25 minimum, Bills 500, groceries 150. A 25 Bills debit. By hand:
  //   - a conflict pays neither card: travel 25 and MBNA 20 still due, nothing reconciled, shown once under Credit;
  //     Surplus = 1000 - 25 - 20 - 150 - 25 debit = 780; available now is withheld.
  //   - all three naming MBNA: the MBNA minimum category pays the MBNA minimum (PAID); nothing held.
  const opts = { twoCards: true, payDownOnly: ['mbna'] };
  const mbnaMinimum = x => x.data.plan.obligations.push({ id: 'mbna', label: 'Invented MBNA minimum', debtId: 'mbna',
    effect: 'payment', frequency: 'once', date: x.asOf, amount: 20, payingAccount: 'chequing-a', confidence: 'confirmed' });
  const mbnaPayee = { payee: 'MBNA M/C', originalName: 'MBNA M/C', opts, edit: mbnaMinimum };
  const conflictOf = (label, x, asked = []) => {
    ok(x.payments === 0 && x.reconciled === 0 && same(x.travel, [['still due', 25]]) && same(x.mbna, [['still due', 20]])
      && onceInCredit(x) && same(x.asked, asked) && x.surplus === 780,
    label + ': pays neither card (25 and 20 still due, nothing reconciled); shown once, under Credit; Surplus 780',
    JSON.stringify([x.payments, x.reconciled, x.travel, x.mbna, place(x), x.asked, x.surplus]));
    ok(x.withheld, label + ': available now is withheld', String(x.available));
  };
  const payeeCategory = serve({ ...mbnaPayee });
  ok(payeeCategory.debit.cardPaymentDestination === 'mbna' && payeeCategory.debit.minimumCategoryDebt === 'travelvisa'
    && !Object.hasOwn(payeeCategory.debit, 'cardPaymentNoteDestination'), 'payee MBNA and category travel, no note: both stamped');
  conflictOf('payee vs category (no note)', payeeCategory);
  conflictOf('category vs note (payee names no card)', serve({ opts, edit: mbnaMinimum, notes: 'card payment: MBNA' }), [[25, 'card-payment-destination-conflict']]);
  conflictOf('payee vs note (no minimum category)', serve({ ...mbnaPayee, category: false, notes: 'card payment: Travel Visa' }), [[25, 'card-payment-destination-conflict']]);
  const agree = serve({ ...mbnaPayee, category: 'mbna', notes: 'card payment: MBNA' });
  ok(agree.debit.cardPaymentDestination === 'mbna' && agree.debit.minimumCategoryDebt === 'mbna'
    && agree.debit.cardPaymentNoteDestination === 'mbna', 'all three name MBNA: all stamped');
  ok(agree.payments === 1 && same(agree.mbna, [['PAID', 0]]) && same(agree.travel, [['still due', 25]])
    && agree.held.length === 0, 'all three agree: no conflict; the MBNA minimum is paid; nothing held',
  JSON.stringify([agree.payments, agree.mbna, agree.travel, agree.held]));
}

console.log('the observer refuses a payee/category disagreement on its own (identity matched by any path)');
{
  // A direct call: identity is stubbed as matched (as a recurring link or item note could match it), so only the
  // destination guard decides. Invented ledger; one obligation 'travel' due 2026-09-20.
  const plan = { income: [], bills: [], commitments: [], obligations: [{ id: 'travel', debtId: 'travelvisa', effect: 'payment', frequency: 'once', date: '2026-09-20',
    amount: 25, payingAccount: 'chequing-a', confidence: 'confirmed' }], debts: [{ id: 'travelvisa', statementCloseDay: 17 }] };
  const base = { plan, asOf: '2026-09-20',
    accountMap: { mappings: [{ providerAccountId: '3001', canonical: { collection: 'cash', id: 'chequing-a' }, atlasRole: 'household-cash' }] },
    transactionWindow: { startDate: '2026-09-01', endDate: '2026-09-20', complete: true, hasMore: false, truncated: false },
    pendingCoverage: { complete: true }, cycleOpensOn: () => '2026-08-25', matchesIdentity: () => true,
    isExplicitlyPosted: () => true,
    transactions: [{ providerTransactionId: '91001', providerAccountId: '3001', date: '2026-09-18', amount: 25, currency: 'cad',
      pending: false, minimumCategoryDebt: 'travelvisa', payee: 'MBNA M/C', notes: null }] };
  const paid = Category.observe(base).payments.length;
  const refused = Category.observe({ ...base, payeeCardDestination: () => 'mbna' }).payments.length;
  const agreeing = Category.observe({ ...base, payeeCardDestination: () => 'travelvisa' }).payments.length;
  ok(paid === 1 && refused === 0 && agreeing === 1,
    'a payee card that disagrees with the category refuses the payment; an agreeing or absent one does not', JSON.stringify([paid, refused, agreeing]));
}

console.log('from Savings');
{
  const savingsControl = serve({ account: 'savings' });
  const savingsConflict = serve({ account: 'savings', notes: 'card payment: TD Cash Back Visa' });
  ok(savingsControl.payments === 0 && savingsConflict.payments === 0
    && same(savingsControl.travel, [['still due', 25]]) && same(savingsConflict.travel, [['still due', 25]]),
  'a Savings-funded debit is never a minimum payment: the travel minimum stays due either way');
  ok(savingsConflict.held.length === 0 && same(savingsConflict.asked, [[25, 'card-payment-destination-conflict']]),
    'Savings conflict: not held (Savings); the drawer asks once, naming the conflict', JSON.stringify([savingsConflict.held, savingsConflict.asked]));
  const question = ((savingsConflict.s.advice.defaultView.calendarPeriods[0].cardPurchaseCoverage || {}).toConfirm || [])[0];
  ok(question && question.question === 'To confirm: which card did this pay? Its payee, category and note don\'t agree on one card.',
    'Savings conflict (category vs note): the drawer question names the payee, the category and the note', question && question.question);
  ok(savingsConflict.withheld && savingsControl.withheld && savingsControl.creditTotal === 25 && savingsConflict.creditTotal === 25
    && savingsConflict.afterDeductions === 800 && savingsControl.afterDeductions === 800,
  'Savings: unassigned under Credit in both, so available now is withheld; Balance After Deductions 825 - 25 = 800 in both',
  JSON.stringify([savingsControl.available, savingsConflict.available, savingsControl.afterDeductions, savingsConflict.afterDeductions]));
}

console.log('an owner record of the debit still decides it');
{
  const debitId = crypto.createHash('sha256').update(Category.SOURCE + ':91001').digest('hex');
  const owner = x => { x.data.plan.obligations[0].sentPayments = [{ scheduledDate: x.asOf, confirmed: true, intent: 'minimum',
    debitId, postedOn: x.asOf, amount: 25, currency: 'cad', fundingAccountId: 'chequing-a', pending: false, cashIncludedAsOf: x.asOf }];
    x.data.plan.opening.representedEvents = [{ id: 'travel', date: x.asOf, effectiveAsOf: x.asOf }]; };
  const ownerOnly = serve({ edit: owner });
  const ownerConflict = serve({ notes: 'card payment: TD Cash Back Visa', edit: owner });
  ok(ownerConflict.debit.cardMinimumOwned === true && ownerConflict.held.length === 0
    && same(ownerConflict.travel, ownerOnly.travel) && ownerConflict.available === ownerOnly.available
    && ownerConflict.afterDeductions === ownerOnly.afterDeductions,
  'owner-recorded for the travel occurrence: owned, not held; every figure equals the owner record without a note',
  JSON.stringify([ownerConflict.travel, ownerOnly.travel, ownerConflict.available, ownerOnly.available]));
}

console.log('pending stays label-only');
{
  const pendingControl = serve({ pending: true });
  const pendingConflict = serve({ pending: true, notes: 'card payment: TD Cash Back Visa' });
  ok(same(pendingControl.pendingPayments, [{ id: 'travel', scheduledDate: '2026-09-20', pendingOn: '2026-09-20' }]),
    'pending control: listed Payment pending', JSON.stringify(pendingControl.pendingPayments));
  ok(pendingConflict.pendingPayments === null && pendingConflict.payments === 0
    && same(pendingConflict.travel, pendingControl.travel.map(([s, r]) => [s === 'pending' ? 'still due' : s, r]))
    && pendingConflict.travel[0][1] === 25,
  'pending conflict: no Payment pending label, no payment; still 25 owed', JSON.stringify([pendingConflict.travel, pendingControl.travel]));
}

// The category alone names the travel card and Credit counts the 25 as paid to it, so available now is the exact figure.
console.log('named by its category');
ok(control.available === 325, 'control: available now 500 - 25 - 150 = 325', String(control.available));

console.log(`\nAll card minimum category / note conflict checks passed (${checks}).`);
