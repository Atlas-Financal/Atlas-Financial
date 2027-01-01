'use strict';
// Rank 18, Transfer / Payment (Grok Bot's rule 17 answer on transfers and its #1149 conditions;
// lead, 2026-11-18). A POSTED chequing debit filed as Transfer or Payment, with no other side proven
// by the ledger (a transfer group, link or mark; never a name or amount match), left household cash.
// It is spending like any other and counts ONCE, in the Budget, which is one pot (Amendment 3.7). A payment that says it
// pays a card but not which one counts once beside the pot, held To confirm (Amendment 3.3 (2)). What another owner proves stays with it.
// Invented data only: the Budget surface household plus extra legs. By hand, before the leg: 4,050 - 1,665 - 730 = 1,655.00
// (730 = 450 + 160 + 120, 444.49 of it spent). 400 in the pot: 844.49 spent, 1,540.51. 400 beside it: 1,255.00.
const F = require('../public/forecast');
const { world } = require('./fixtures/money-out-worlds');

let failures = 0;
function ok(cond, msg, detail) {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${msg}${!cond && detail ? `  — ${detail}` : ''}`);
  if (!cond) failures++;
}
const cents = n => Math.round(Number(n) * 100);
function viewOf(served) {
  const advice = F.recommend(served.plan, '2026-08-20', { ...served.plan.defaults, debts: served.debts || [],
    currentPeriodActuals: served.liveOverlay.currentPeriodActuals, representedEvents: served.liveOverlay.representedEvents });
  const cur = advice.payPeriodViews.find(view => view.timelineRole === 'current');
  return { cur, terms: cur.predictedEndingBalanceTerms, held: cur.heldOutflowsToConfirm || null,
    other: (cur.householdBudget || []).find(row => row.id === 'other-spending'), advice };
}
const run = (legs, options) => viewOf(world(legs, options));
const BEFORE = 1655; // 4,050 income - 1,665 bills - the 730 Budget
const DEBIT = 400, IN_POT = 1540.51, BESIDE = 1255; // 4,050 - 1,665 - 844.49; 1,655 - 400
const transfer = { category: 'transfer', amount: DEBIT };
const heldAmount = view => view.terms && view.terms.heldOutflowSpending;
const movedRows = view => (view.other?.recon || []).filter(row => row.reclassifiedCashDebit === true);
const movedAmount = view => movedRows(view).reduce((sum, row) => sum + row.amount, 0);

console.log('\n=== the same $400 moves the remainder by the same amount however it is filed ===');
const control = run([]);
const shopping = run([{ category: 'shopping', amount: DEBIT }]);
const unproven = run([transfer]);
ok(cents(control.cur.balanceAfterDeductions) === cents(BEFORE), 'control: the remainder is 1,655.00', String(control.cur.balanceAfterDeductions));
ok(cents(shopping.cur.balanceAfterDeductions) === cents(IN_POT), 'filed as Shopping: 285.51 of the 400 fits in the Budget, the remainder is 1,540.51', String(shopping.cur.balanceAfterDeductions));
ok(cents(unproven.cur.balanceAfterDeductions) === cents(IN_POT),
  'filed as Transfer with no proven other side: the same 1,540.51', String(unproven.cur.balanceAfterDeductions));
ok(movedAmount(unproven) === DEBIT && !heldAmount(unproven) && unproven.terms.closes === true,
  'the 400 joins the Budget term once and the terms still close', JSON.stringify(unproven.terms));
ok(!unproven.held && movedRows(unproven).map(row => row.includeReason).join() === 'transfer-debit-unproven',
  'Other Spending lists the debit once without claiming a transfer match');
ok(unproven.other && control.other && unproven.other.spent === control.other.spent + DEBIT, 'Other Spending includes the debit');
// The world's opening is 400 higher with the leg (the bank balance seen is the same); the pot takes 844.49 - 730 = 114.49 more of it.
ok(cents(unproven.cur.plannedPeriodClose) === cents(control.cur.plannedPeriodClose + DEBIT - 114.49)
  && unproven.cur.plannedPeriodCloseTerms && cents(unproven.cur.plannedPeriodCloseTerms.budgetHold) === cents(control.cur.plannedPeriodCloseTerms.budgetHold + 114.49),
  'the planned close takes it through the Budget, once', JSON.stringify([unproven.cur.plannedPeriodClose, unproven.cur.plannedPeriodCloseTerms]));
ok(!heldAmount(shopping) && !heldAmount(control) && !shopping.held, 'a Shopping debit or no debit adds no held term');
const paymentLabel = run([{ category: 'payment', amount: DEBIT }]);
ok(cents(paymentLabel.cur.balanceAfterDeductions) === cents(IN_POT) && movedAmount(paymentLabel) === DEBIT && !heldAmount(paymentLabel),
  'filed as Payment, Transfer: the same, once');
for (const kind of ['payment', 'bill-payment', 'transfer']) {
  const hinted = run([{ category: 'transfer', amount: DEBIT, kind }]);
  ok(cents(hinted.cur.balanceAfterDeductions) === cents(IN_POT) && movedAmount(hinted) === DEBIT && !heldAmount(hinted),
    'a Transfer with the generic kind "' + kind + '" and no card pair: counted once', String(hinted.cur.balanceAfterDeductions));
}
const onA = run([{ ...transfer, account: 1001 }]);
ok(movedAmount(onA) === DEBIT && !heldAmount(onA), 'the other household chequing account: the same');

console.log('\n=== a pending one is unchanged (not added in) ===');
{
  const pending = run([{ ...transfer, pending: true }]);
  ok(cents(pending.cur.balanceAfterDeductions) === cents(BEFORE) && !heldAmount(pending) && !pending.held,
    'the remainder stays 1,655.00 and nothing is held', String(pending.cur.balanceAfterDeductions));
}

console.log('\n=== a debit another owner already counts is counted once, there ===');
{
  // The invented mortgage payment (1,400, Aug 15) is linked to its scheduled bill. Re-filed as
  // Transfer or Payment, Transfer it is still that bill's payment.
  for (const label of ['transfer', 'payment']) {
    const refiled = run([], { refile: { 92002: label } });
    ok(cents(refiled.cur.balanceAfterDeductions) === cents(BEFORE) && !heldAmount(refiled),
      'the linked 1,400 bill payment filed as ' + label + ': the remainder is unchanged, nothing held', String(refiled.cur.balanceAfterDeductions));
    ok(refiled.cur.periodBillLoad === control.cur.periodBillLoad, 'filed as ' + label + ': the bill load is the same, counted once as the bill');
  }
  // A proven move between two household accounts (both TD transfer legs, one reference).
  const moved = run([
    { account: 1002, category: 'transfer', amount: DEBIT, original: 'AB123 TFR-TO INVENTED SAVINGS', payee: 'Transfer out' },
    { account: 1001, category: 'transfer', amount: -DEBIT, original: 'AB123 TFR-FR INVENTED OPERATING', payee: 'Transfer in' },
  ]);
  ok(cents(moved.cur.balanceAfterDeductions) === cents(BEFORE) && !heldAmount(moved),
    'a proven transfer pair is not held', String(moved.cur.balanceAfterDeductions));
  // A row the ledger groups with its other side (a Lunch Money group) is linked there, never held here.
  const grouped = run([{ ...transfer, groupParent: 99001 }]);
  ok(!heldAmount(grouped) && !grouped.held, 'a Transfer debit in a Lunch Money group is not held', JSON.stringify(grouped.held));
  const tdCard = run([{ category: 'transfer', amount: DEBIT, original: 'AB124 TFR-TO C/C', payee: 'Card payment' }]);
  ok(cents(tdCard.cur.balanceAfterDeductions) === cents(BESIDE) && heldAmount(tdCard) === DEBIT && movedAmount(tdCard) === 0 && tdCard.cur.stackSummary.surplus.amount === BESIDE,
    'a card payment by its recipient identity, which card unknown: counted once, beside the Budget', JSON.stringify([tdCard.cur.balanceAfterDeductions, heldAmount(tdCard)]));
}

console.log('\n=== only a card payment the card ledger ACCEPTED is proven ===');
{
  const CARD = 400;
  const pay = r => ({ id: 'pay-1', confirmed: true, debitRef: r.debit, creditRef: r.credit, allocations: [{ purchaseRef: r.purchase, amount: CARD }], otherAmount: 0 });
  const leg = [{ category: 'transfer', amount: CARD, account: 1001 }];
  const purchaseOnly = run([], { card: { amount: CARD } });
  // The 400 is Shopping: 844.49 of the Budget spent, and the Bills drop the card's minimum of 60, because one card has one hold and its purchase is larger
  // (Amendment 3.8): 4,050 - 1,605 - 844.49 = 1,600.51.
  ok(cents(purchaseOnly.cur.balanceAfterDeductions) === cents(1600.51) && !heldAmount(purchaseOnly),
    'control: the card purchase alone lowers the remainder once (1,600.51)', String(purchaseOnly.cur.balanceAfterDeductions));
  const paired = run(leg, { card: { amount: CARD, declare: pay } });
  ok(cents(paired.cur.balanceAfterDeductions) === cents(purchaseOnly.cur.balanceAfterDeductions) && !heldAmount(paired),
    'an accepted card pair: nothing held; the purchase is counted once', JSON.stringify([paired.cur.balanceAfterDeductions, heldAmount(paired)]));
  const unpaired = run(leg, { card: { amount: CARD } });
  ok(cents(unpaired.cur.balanceAfterDeductions) === cents(purchaseOnly.cur.balanceAfterDeductions - CARD) && movedAmount(unpaired) === CARD && !heldAmount(unpaired),
    'the same legs with no accepted pair: the 400 is held once', JSON.stringify([unpaired.cur.balanceAfterDeductions, heldAmount(unpaired)]));
  const conflicted = run(leg, { card: { amount: CARD, declare: r => [pay(r), { ...pay(r), id: 'pay-2' }] } });
  ok(movedAmount(conflicted) === CARD && !heldAmount(conflicted), 'a pair claimed twice (not reconciled) proves nothing: held once');
  // A declaration the reconciler rejects proves nothing either.
  const served = world([transfer]);
  const tx = served.liveOverlay.currentPeriodActuals.transactions.find(row => row.amount === DEBIT);
  served.plan.cardPurchaseCoverage.payments = [{ id: 'decl-a', confirmed: false, debitRef: tx.coverageRef, creditRef: 'card-credit-a', allocations: [], otherAmount: DEBIT }];
  ok(movedAmount(viewOf(served)) === DEBIT && !heldAmount(viewOf(served)), 'an unconfirmed declaration proves nothing: held once');
}

console.log('\n=== a card-payment or debt-payment category alone is not proof (lead blocker on #1388) ===');
{
  const CARD = 400;
  const pay = r => ({ id: 'pay-1', confirmed: true, debitRef: r.debit, creditRef: r.credit, allocations: [{ purchaseRef: r.purchase, amount: CARD }], otherAmount: 0 });
  // The first two say "a card" and not which: beside the pot, in a group too when its other side is not in the ledger. A loan payment nobody knows is in the pot.
  for (const [label, leg, card] of [
    ['a "Credit Card Payment" category', { categoryName: 'Credit Card Payment', amount: CARD, account: 1001 }, true],
    ['a "CC Payment" category', { categoryName: 'CC Payment', amount: CARD, account: 1001 }, true],
    ['a "Personal Loan Payment" category with a transfer hint', { categoryName: 'Personal Loan Payment', kind: 'transfer', amount: CARD, account: 1001 }, false],
  ]) {
    const unpaired = run([leg]), beside = view => cents(view.cur.balanceAfterDeductions) === cents(BESIDE) && heldAmount(view) === CARD && movedAmount(view) === 0 && view.cur.stackSummary.surplus.amount === BESIDE;
    ok(card ? beside(unpaired) : cents(unpaired.cur.balanceAfterDeductions) === cents(IN_POT) && movedAmount(unpaired) === CARD && !heldAmount(unpaired),
      label + ', no pair, group or identity: counted once', JSON.stringify([unpaired.cur.balanceAfterDeductions, heldAmount(unpaired)]));
    const purchaseOnly = run([], { card: { amount: CARD } });
    const paired = run([leg], { card: { amount: CARD, declare: pay } });
    ok(cents(paired.cur.balanceAfterDeductions) === cents(purchaseOnly.cur.balanceAfterDeductions) && !heldAmount(paired),
      label + ' the card ledger pairs: not held; the purchase counts once', JSON.stringify([paired.cur.balanceAfterDeductions, heldAmount(paired)]));
    const grouped = run([{ ...leg, groupParent: 99002 }]);
    ok(card ? beside(grouped) : cents(grouped.cur.balanceAfterDeductions) === cents(BEFORE) && !heldAmount(grouped),
      label + ' in a Lunch Money group: ' + (card ? 'counted once, its other side is not known' : 'linked there, not held'), JSON.stringify([grouped.cur.balanceAfterDeductions, heldAmount(grouped)]));
  }
}

console.log('\n=== Grok Bot condition 1: only an exact single-card minimum category keeps a debit out ===');
{
  const MIN = 60, CARDMIN = 'Minimum payment - TD Travel Visa';
  const Category = require('../scripts/card-minimum-category.js');
  const names = Object.keys(Category.CATEGORIES);
  ok(names.length > 0 && names.every(name => typeof Category.CATEGORIES[name] === 'string' && Category.CATEGORIES[name])
    && Object.isFrozen(Category.CATEGORIES), 'every minimum category names exactly one card, and the mapping is frozen');
  const leg = (categoryName, extra) => [{ account: 1001, amount: MIN, kind: 'payment', payee: 'Synthetic card issuer', date: '2026-08-18', categoryName, ...(extra || {}) }];
  // 60 fits in the 285.51 the Budget has left: listed once, the remainder stays.
  const counts = (view, label) => ok(cents(view.cur.balanceAfterDeductions) === cents(BEFORE) && movedAmount(view) === MIN && !heldAmount(view) && cents(view.other.spent) === cents(control.other.spent + MIN),
    label + ': the 60 counts once, in the Budget', JSON.stringify([view.cur.balanceAfterDeductions, heldAmount(view)]));
  const stays = (view, label) => ok(cents(view.cur.balanceAfterDeductions) === cents(BEFORE) && !heldAmount(view),
    label + ': nothing held, the remainder is unchanged', JSON.stringify([view.cur.balanceAfterDeductions, heldAmount(view)]));
  counts(run(leg('Minimum payment - Invented unconnected destination')), 'a "Minimum payment - ..." label naming no known card');
  counts(run(leg(CARDMIN, { excludeBudget: false, excludeTotals: false })), 'an exact owner category without the owner\'s exclude flags');
  counts(run(leg(CARDMIN)), 'an exact owner category the minimum owner did not accept');
  stays(run(leg(CARDMIN), { minimumOwner: true }), 'a minimum the category protocol accepted');
  stays(run(leg(CARDMIN), { minimumOwner: true, durableMinimum: true }), 'a minimum already owned by a durable record');
}

console.log('\n=== a contract-card note is the payment\'s own identity: counted once, with its minimum (lead blocker 2 on #1388) ===');
{
  // A card's minimum stays in the bill load until it is confirmed (it reads "still due"). A debit whose
  // "card payment: <card>" note names a contract card is that payment, so holding it too counts it twice.
  const MIN = 60;
  const leg = (notes, extra) => [{ account: 1001, amount: MIN, category: 'transfer', date: '2026-08-18', ...(notes ? { notes } : {}), ...(extra || {}) }];
  // What the 60 is more than that card's minimum left Bills too, and comes off (Amendment 3.11).
  const once = (view, base, label, minimum = MIN) => ok(cents(view.cur.balanceAfterDeductions) === cents(base.cur.balanceAfterDeductions - (MIN - minimum))
    && !heldAmount(view) && view.cur.periodBillLoad === base.cur.periodBillLoad,
    label + ': not held, and its minimum stays one bill (counted once)', JSON.stringify([view.cur.balanceAfterDeductions, heldAmount(view), view.cur.periodBillLoad]));
  const manual = run([], { manualCards: true });
  ok(manual.cur.periodBillLoad === control.cur.periodBillLoad + 45 + 35, 'control: the invented MBNA (45) and Triangle (35) minimums are in the bill load');
  once(run(leg('card payment: MBNA'), { manualCards: true }), manual, 'an MBNA row identified only by its note', 45);
  once(run(leg('card payment: Triangle Mastercard'), { manualCards: true }), manual, 'a Triangle row identified only by its note', 35);
  // A TD card note with no posted card credit: the Travel Visa minimum stays still due (unpaired, so
  // qualification drops the provisional minimum evidence), and the debit is that payment, counted once.
  const tdServed = world(leg('card payment: Travel Visa'), { minimumOwner: true });
  const td = viewOf(tdServed);
  once(td, run([], { minimumOwner: true }), 'a Travel Visa note with no card credit');
  ok(!tdServed.liveOverlay.currentPeriodActuals.transactions.some(tx => tx.cardMinimumOwned === true),
    'Codex P1: no row stays marked owned after qualification drops the unpaired note');
  // What proves nothing: a renamed payee with no note (spending, it fits in the Budget), and a note naming no contract card
  // (a card payment, which card unknown: beside the Budget, 1,575 - 60 = 1,515).
  for (const [label, row, card] of [
    ['a payee renamed away from the card (no card name anywhere), with no note', leg(null, { payee: 'Invented card bill', original: 'INVENTED BILL PAYMENT 0042' }), false],
    ['a note naming no contract card', leg('card payment: Invented store card'), true],
  ]) {
    const view = run(row, { manualCards: true });
    ok(card ? cents(view.cur.balanceAfterDeductions) === 151500 && heldAmount(view) === MIN && movedAmount(view) === 0
      : cents(view.cur.balanceAfterDeductions) === 157500 && movedAmount(view) === MIN && !heldAmount(view),
      label + ': still counted once', JSON.stringify([view.cur.balanceAfterDeductions, heldAmount(view)]));
  }
}

console.log('\n=== the card-minimum owner export decides (Forecast.cardMinimumOwnedDebits) ===');
{
  const MIN = 60;
  const plain = [{ account: 1001, amount: MIN, kind: 'payment', payee: 'Synthetic card issuer', date: '2026-08-18' }];
  const owned = run(plain, { durableMinimum: true });
  ok(cents(owned.cur.balanceAfterDeductions) === cents(BEFORE) && !heldAmount(owned),
    'a debit a durable owner record counts, with no category: not held as well', JSON.stringify([owned.cur.balanceAfterDeductions, heldAmount(owned)]));
  ok(movedAmount(run(plain)) === MIN && !heldAmount(run(plain)), 'control: the same debit with no owner record is held once');
  // Condition (3) on refresh: the same ledger observed again after the durable owner record is
  // withdrawn. The debit is no longer owned, so it comes back, held once (never dropped, never doubled).
  const sameWorld = (withRecord) => run(plain, withRecord ? { durableMinimum: true } : {});
  const first = sameWorld(true), refreshed = sameWorld(false);
  ok(!heldAmount(first) && movedAmount(refreshed) === MIN && !heldAmount(refreshed) && cents(refreshed.other.spent) === cents(first.other.spent + MIN) && cents(refreshed.cur.balanceAfterDeductions) === cents(BEFORE),
    'condition (3): a withdrawn owner record returns the debit on the next refresh, held once',
    JSON.stringify([heldAmount(first), heldAmount(refreshed), refreshed.cur.balanceAfterDeductions]));
  const other = 'f'.repeat(64);
  const elsewhere = run(plain, { durableMinimum: { debitId: other, movementIdentity: { source: 'lunchmoney-minimum-category', debitId: other } } });
  ok(movedAmount(elsewhere) === MIN && !heldAmount(elsewhere), 'an owner record naming another debit does not own this one: held once');
  // No debit identity reaches the served packet: only booleans and the export status.
  const served = world(plain, { durableMinimum: true });
  const packet = served.liveOverlay.currentPeriodActuals;
  const blob = JSON.stringify(packet);
  const hash = require('node:crypto').createHash('sha256').update('lunchmoney-minimum-category:94001').digest('hex');
  ok(packet.cardMinimumOwnership === 'available' && packet.transactions.some(tx => tx.cardMinimumOwned === true),
    'the packet carries the export status and the boolean on the owned row');
  ok(!blob.includes(hash) && !/"debitId"/.test(blob) && !/[a-f0-9]{64}/.test(blob), 'the packet carries no debit identity or 64-hex hash');
}

console.log('\n=== Grok Bot condition 2: a disagreement is held To confirm and named, not Unavailable ===');
{
  const MIN = 60, CARDMIN = 'Minimum payment - TD Travel Visa';
  const leg = [{ account: 1001, amount: MIN, kind: 'payment', payee: 'Synthetic card issuer', date: '2026-08-18', categoryName: CARDMIN }];
  // The owner record says the Sep 22 occurrence; the ledger's category links it to Aug 22.
  const options = { minimumOwner: true, durableMinimum: { scheduledDate: '2026-09-22' } };
  const disagree = run(leg, options);
  // The page lists it under Credit, as a card payment to match (Amendment 3.3).
  const { unassignedConfirmed: toMatch, unconfirmedPayments: listed } = disagree.cur.stackSummary.credit;
  ok(cents(disagree.cur.balanceAfterDeductions) === cents(BEFORE - MIN) && heldAmount(disagree) === MIN && movedAmount(disagree) === 0
    && toMatch && toMatch.amount === MIN && JSON.stringify(listed) === JSON.stringify([{ date: '2026-08-18', amount: MIN }]) && !disagree.held,
    'the 60 is held once, listed once as a card payment to match, and the term is a number', JSON.stringify([disagree.cur.balanceAfterDeductions, heldAmount(disagree), disagree.held, toMatch, listed]));
  ok(world(leg, options).liveOverlay.currentPeriodActuals.transactions.some(tx => tx.amount === MIN && tx.cardMinimumDisagreement === true), 'its own row says that the records disagree');
  const surplus = disagree.cur.stackSummary.surplus;
  // Neither minimum is marked sent, and the 60 has left the bank: 4,050 - 1,665 - 730 - 60 = 1,595 until the records agree.
  ok(surplus.amount === 1595 && surplus.unassignedPayments === MIN && surplus.terms.unexplainedPostedCash == null,
    'Surplus counts the disputed 60 once until the records agree', JSON.stringify(surplus));
  ok(F.cardMinimumState(world(leg, options).plan, '2026-08-20').payments.length === 0, 'neither minimum is marked sent');
  const agree = run(leg, { minimumOwner: true, durableMinimum: true });
  ok(cents(agree.cur.balanceAfterDeductions) === cents(BEFORE) && !heldAmount(agree), 'same debit and occurrence: the owner record wins, nothing held');
}

console.log('\n=== Grok Bot condition 3: an unreadable owner record makes the term Unavailable and names it ===');
{
  const MIN = 60;
  const plain = [{ account: 1001, amount: MIN, kind: 'payment', payee: 'Synthetic card issuer', date: '2026-08-18' }];
  const unreadable = run(plain, { durableMinimum: { intent: undefined } });
  ok(unreadable.cur.balanceAfterDeductions == null && unreadable.held && unreadable.held.total == null
    && unreadable.held.recon.some(row => row.cardMinimumUnknown === true),
    'the remainder is not computed and the held total is Unavailable (never 0)', JSON.stringify([unreadable.cur.balanceAfterDeductions, unreadable.held]));
  ok(Array.isArray(unreadable.held.cardMinimumUnreadable) && unreadable.held.cardMinimumUnreadable.some(item => item.what === 'purpose'),
    'it names what could not be read (a label and a word)', JSON.stringify(unreadable.held.cardMinimumUnreadable));
  ok(!JSON.stringify(unreadable.held).match(/[a-f0-9]{64}/), 'no identity in the published names');
}

console.log('\n=== condition 4: counted once ===');
{
  const both = run([transfer, { category: 'transfer', amount: 25, date: '2026-08-18' }]);
  ok(movedAmount(both) === DEBIT + 25 && movedRows(both).length === 2 && !both.held && cents(both.cur.balanceAfterDeductions) === cents(IN_POT - 25),
    'two unproven debits: each counted once, 869.49 spent, 1,515.51', JSON.stringify([heldAmount(both), both.cur.balanceAfterDeductions]));
  ok(both.other && control.other && both.other.spent === control.other.spent + DEBIT + 25, 'both join Other Spending once');
}

if (failures) { console.log(`\n${failures} CHECK(S) FAILED`); process.exit(1); }
console.log('\nALL CHECKS PASSED');
