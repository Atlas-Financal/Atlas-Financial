'use strict';
/* A household debit filed in "Minimum payment - <card X>" whose "card payment:" note names a different definite card
 * Y (lead ruling, ATLAS LEAD 11, 2026-11-19, found by LEDGER A on #1407). Neither the category nor the note wins
 * silently: the debit counts toward neither card's minimum, X's minimum stays to confirm, and the debit comes off Surplus
 * once as a card payment nobody can place (amendment 3.3, 1 and 2). It gives no permission: available now and the
 * predicted close are blank (amendment 3.3, 4; ruling D161). The shared reading is #1407's
 * cardPaymentDestinationConflict over three definite cards: the payee identity's card, the posted minimum category's
 * card and the note's card. Any two that disagree are a conflict, with or without a note, with no precedence (Atlas
 * blocker on #1412 and the lead's ruling for its repair).
 * Pending rows stay label-only (#1402): a conflicted pending debit gets no Payment pending label.
 *
 * Path: invented raw Lunch Money rows (category and note) -> scripts/live-plan.js fromObservation (the card-minimum
 * category observer, the served packet) -> Forecast.recommend (bill rows, the held list, the card drawer, From-today
 * funding, Balance After Deductions, Surplus).
 *
 * Invented world (test/fixtures/card-coverage-aggregate-world.js): payday anchor 2026-09-18, as of 2026-09-20, Bills
 * 500, groceries 150, the travel card's 25 minimum due on the as-of, income 1000. A 25 Bills debit "TFR-TO C/C" filed
 * in "Minimum payment - TD Travel Visa". By hand:
 *   - Control (no note) and same card (note Travel Visa): the minimum is paid (PAID, 0 left); nothing held;
 *     available = 500 - 25 - 150 = 325; Balance After Deductions = 1000 - 25 - 150 = 825.
 *   - Conflict (note TD Cash Back Visa): no payment record; the travel minimum stays still due (25); the debit is counted
 *     once as a payment with no known card, not also in Other, and the drawer asks, naming the conflict;
 *     Surplus = 1000 - 150 - 25 minimum - 25 debit = 800, the cautious side of 825; available now and the close are blank.
 *   - Card Y's own minimum (a second card, 40 due on the as-of, note naming it): stays still due (40), never paid by
 *     this debit.
 *   - From Savings: the category names the card's minimum, so Savings meets it at no cost to Bills (amendment 3.1-3):
 *     Surplus = 1000 - 150 = 850, available = 500 - 150 = 350. With a note naming another card nothing says which card
 *     was paid: the minimum stays due, Surplus = 1000 - 150 - 25 = 825 (Savings' money takes nothing off, amendment
 *     3.11), available now is blank, and the drawer asks once, naming the conflict.
 *   - An owner record of the debit for the travel occurrence: the owner decides, as before (owned, not held).
 *   - Pending: control pending lists Payment pending; conflicted pending lists nothing.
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
  const bill = id => (s.advice.defaultView.bills || []).filter(b => b.id === id).map(b => [b.status, b.remaining]);
  return { s, evidence, payments: (evidence.payments || []).length, pendingPayments: evidence.pendingPayments || null,
    travel: bill('travel'), second: bill('second-minimum'), mbna: bill('mbna'),
    held: unassigned.map(r => [r.amount, r.reason || r.includeReason || null]),
    asked: ((period.cardPurchaseCoverage || {}).toConfirm || []).map(r => [r.amount, r.diagnostic || null]),
    available: s.period.fromTodayFunding.availableNow, afterDeductions: s.advice.defaultView.predictedEndingBalance,
    surplus: period.stackSummary.surplus.amount, unnamed: period.stackSummary.credit.unassignedConfirmed.amount,
    reconciled: (s.coverage.payments || []).filter(p => p.status === 'reconciled').length,
    debit: s.packet.transactions.find(t => t.amount === 25) };
}

console.log('posted, from Bills');
const control = serve();
ok(control.payments === 1 && same(control.travel, [['PAID', 0]]) && control.held.length === 0,
  'control (category X, no note): pays the travel minimum; nothing held', JSON.stringify([control.travel, control.held]));
ok(control.available === 325 && control.afterDeductions === 825, 'control: available 325, Balance After Deductions 825',
  JSON.stringify([control.available, control.afterDeductions]));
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
ok(conflict.unnamed === 25 && conflict.held.length === 0 && same(conflict.asked, [[25, 'card-payment-destination-conflict']]),
  'conflict: counted once as a payment with no known card, not also in Other; the drawer asks about the card conflict',
  JSON.stringify([conflict.unnamed, conflict.held, conflict.asked]));
ok(conflict.surplus === 800 && conflict.available === null && conflict.afterDeductions === null,
  'conflict: Surplus 1000 - 150 - 25 - 25 = 800 (the cautious side of 825); no permission: available now and the close are blank',
  JSON.stringify([conflict.surplus, conflict.available, conflict.afterDeductions]));

console.log('card Y\'s own minimum is not paid either');
{
  const second = x => x.data.plan.obligations.push({ id: 'second-minimum', label: 'Invented second minimum', debtId: 'mbna',
    effect: 'payment', frequency: 'once', date: x.asOf, amount: 40, payingAccount: 'chequing-a', confidence: 'confirmed' });
  const opts = { twoCards: true };
  const base = serve({ opts, edit: second });
  const toY = serve({ notes: 'card payment: MBNA', opts, edit: second });
  ok(same(base.second, [['still due', 40]]) && same(toY.second, [['still due', 40]]),
    'the second card\'s 40 minimum stays still due with or without a note naming it', JSON.stringify([base.second, toY.second]));
  ok(toY.payments === 0 && same(toY.travel, [['still due', 25]]) && toY.unnamed === 25 && toY.held.length === 0,
    'noted for the second card: pays neither minimum; counted once, not also in Other', JSON.stringify([toY.travel, toY.unnamed, toY.held]));
  // Control: 1000 - 150 - 25 - 40 = 785. Noted for the second card, the 25 debit comes off beside both minimums: 760 (amendment 3.3, 2).
  ok(base.surplus === 785 && toY.surplus === 760 && toY.available === null && toY.afterDeductions === null,
    'noted for the second card: Surplus 760, exactly one 25 below the control\'s 785, no double count; available now and the close are blank',
    JSON.stringify([base.surplus, toY.surplus, toY.available, toY.afterDeductions]));
}

console.log('a payee that agrees with the note never masks a contradicting category (Atlas blocker on #1412)');
{
  // Invented: two cards, MBNA configured for pay-down with its own 40 minimum, the travel card's 25 minimum, Bills
  // 500, groceries 150. A 25 Bills debit with payee MBNA PAYMENT and note "card payment: MBNA". By hand:
  //   - no category (control): pay-down settles it against MBNA (one reconciled payment, MBNA 15 left);
  //     available = 500 - 25 debit - 25 travel - 15 MBNA - 150 = 285.
  //   - filed as Minimum payment - TD Travel Visa: the category contradicts the note, so it pays neither card: no
  //     reconciliation, travel still due 25, MBNA still due 40; Surplus = 1000 - 150 - 25 - 40 - 25 = 760, exactly the
  //     25 debit below the control's 785 (counted once); available now is blank (amendment 3.3, 4).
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
  ok(all.unnamed === 25 && all.held.length === 0 && all.asked.length === 0,
    'all three set: listed once, as a payment with no known card, not also in Other', JSON.stringify([all.unnamed, all.held, all.asked]));
  ok(all.surplus === 760 && payDown.surplus === 785 && all.available === null && all.afterDeductions === null,
    'all three set: Surplus 760, exactly the 25 debit below the control\'s 785 (no double count); available now and the close are blank',
    JSON.stringify([payDown.surplus, all.surplus, all.available, all.afterDeductions]));
}

console.log('any two definite cards that disagree are a conflict; all three agreeing is not (lead ruling on #1412)');
{
  // Invented: two cards, MBNA configured for pay-down with its own 20 minimum (obligation 'mbna', whose identity is
  // the "MBNA M/C" payee), the travel card's 25 minimum, Bills 500, groceries 150. A 25 Bills debit. By hand:
  //   - a conflict pays neither card: travel 25 and MBNA 20 still due, nothing reconciled, counted once;
  //     Surplus = 1000 - 150 - 25 - 20 - 25 debit = 780; available now is blank (amendment 3.3, 2 and 4).
  //   - all three naming MBNA: the MBNA minimum category pays the MBNA minimum (PAID); nothing held.
  const opts = { twoCards: true, payDownOnly: ['mbna'] };
  const mbnaMinimum = x => x.data.plan.obligations.push({ id: 'mbna', label: 'Invented MBNA minimum', debtId: 'mbna',
    effect: 'payment', frequency: 'once', date: x.asOf, amount: 20, payingAccount: 'chequing-a', confidence: 'confirmed' });
  const mbnaPayee = { payee: 'MBNA M/C', originalName: 'MBNA M/C', opts, edit: mbnaMinimum };
  const conflictOf = (label, x, asked = []) => {
    ok(x.payments === 0 && x.reconciled === 0 && same(x.travel, [['still due', 25]]) && same(x.mbna, [['still due', 20]])
      && x.unnamed === 25 && x.held.length === 0 && same(x.asked, asked) && x.surplus === 780 && x.available === null,
    label + ': pays neither card (25 and 20 still due, nothing reconciled); counted once: Surplus 780; available now is blank',
    JSON.stringify([x.payments, x.reconciled, x.travel, x.mbna, x.unnamed, x.held, x.asked, x.surplus, x.available]));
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
    && same(savingsControl.travel, [['PAID', 0]]) && same(savingsConflict.travel, [['still due', 25]]),
  'Savings meets the minimum its category names (amendment 3.1-3), as no payment from Bills; with a note naming another card it stays due',
  JSON.stringify([savingsControl.travel, savingsConflict.travel]));
  ok(savingsConflict.held.length === 0 && same(savingsConflict.asked, [[25, 'card-payment-destination-conflict']]),
    'Savings conflict: not held (Savings); the drawer asks once, naming the conflict', JSON.stringify([savingsConflict.held, savingsConflict.asked]));
  const question = ((savingsConflict.s.advice.defaultView.calendarPeriods[0].cardPurchaseCoverage || {}).toConfirm || [])[0];
  ok(question && question.question === 'To confirm: which card did this pay? Its payee, category and note don\'t agree on one card.',
    'Savings conflict (category vs note): the drawer question names the payee, the category and the note', question && question.question);
  ok(savingsControl.surplus === 850 && savingsControl.available === 350 && savingsControl.afterDeductions === 850,
    'Savings met the minimum at no cost to Bills: Surplus 1000 - 150 = 850, available now 500 - 150 = 350',
    JSON.stringify([savingsControl.surplus, savingsControl.available, savingsControl.afterDeductions]));
  ok(savingsConflict.surplus === 825 && savingsConflict.available === null && savingsConflict.afterDeductions === null,
    'Savings conflict: only the minimum still due comes off, 1000 - 150 - 25 = 825; available now and the close are blank',
    JSON.stringify([savingsConflict.surplus, savingsConflict.available, savingsConflict.afterDeductions]));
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

console.log(`\nAll card minimum category / note conflict checks passed (${checks}).`);
