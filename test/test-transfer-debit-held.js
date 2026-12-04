'use strict';
// Rank 18, Transfer / Payment (Grok Bot's rule 17 answer on transfers and its #1149 conditions;
// lead, 2026-11-18). A POSTED chequing debit filed as Transfer or Payment, with no other side proven
// by the ledger (a transfer group, link or mark; never a name or amount match), left household cash.
// It is held To confirm, out of every category and Other, and deducted ONCE by the existing held
// term (heldOutflowSpending). Before this, the same $400 filed as Transfer left the remainder at
// 1,632.01 while filed as Shopping it gave 1,232.01. Everything another owner proves stays with it.
// Invented data only: the Budget surface household plus extra legs; every expected figure is the
// fixture's own literal (remainder before the leg 1,632.01 = 4,050 - 1,665 - 752.99).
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
const BEFORE = 1632.01; // 4,050 income - 1,665 bills - 752.99 household hold, from the fixture header
const DEBIT = 400;
const transfer = { category: 'transfer', amount: DEBIT };
const heldAmount = view => view.terms && view.terms.heldOutflowSpending;
const movedRows = view => (view.other?.recon || []).filter(row => row.reclassifiedCashDebit === true);
const movedAmount = view => movedRows(view).reduce((sum, row) => sum + row.amount, 0);

console.log('\n=== the same $400 moves the remainder by the same amount however it is filed ===');
const control = run([]);
const shopping = run([{ category: 'shopping', amount: DEBIT }]);
const unproven = run([transfer]);
ok(cents(control.cur.balanceAfterDeductions) === cents(BEFORE), 'control: the remainder is 1,632.01', String(control.cur.balanceAfterDeductions));
ok(cents(shopping.cur.balanceAfterDeductions) === cents(BEFORE - DEBIT), 'filed as Shopping: the remainder falls by 400.00');
ok(cents(unproven.cur.balanceAfterDeductions) === cents(BEFORE - DEBIT),
  'filed as Transfer with no proven other side: the remainder falls by the same 400.00', String(unproven.cur.balanceAfterDeductions));
ok(movedAmount(unproven) === DEBIT && !heldAmount(unproven) && unproven.terms.closes === true,
  'the 400 joins the Budget term once and the terms still close', JSON.stringify(unproven.terms));
ok(!unproven.held && movedRows(unproven).map(row => row.includeReason).join() === 'transfer-debit-unproven',
  'Other Spending lists the debit once without claiming a transfer match');
ok(unproven.other && control.other && unproven.other.spent === control.other.spent + DEBIT, 'Other Spending includes the debit');
ok(cents(unproven.cur.plannedPeriodClose) === cents(control.cur.plannedPeriodClose)
  && unproven.cur.plannedPeriodCloseTerms && unproven.cur.plannedPeriodCloseTerms.budgetHold === control.cur.plannedPeriodCloseTerms.budgetHold + DEBIT,
  'the planned close takes it through Budget; its amount is unchanged (the 400 already left the opening)');
ok(!heldAmount(shopping) && !heldAmount(control) && !shopping.held, 'a Shopping debit or no debit adds no held term');
const paymentLabel = run([{ category: 'payment', amount: DEBIT }]);
ok(cents(paymentLabel.cur.balanceAfterDeductions) === cents(BEFORE - DEBIT) && movedAmount(paymentLabel) === DEBIT && !heldAmount(paymentLabel),
  'filed as Payment, Transfer: the same, once');
for (const kind of ['payment', 'bill-payment', 'transfer']) {
  const hinted = run([{ category: 'transfer', amount: DEBIT, kind }]);
  ok(cents(hinted.cur.balanceAfterDeductions) === cents(BEFORE - DEBIT) && movedAmount(hinted) === DEBIT && !heldAmount(hinted),
    'a Transfer with the generic kind "' + kind + '" and no card pair: held once', String(hinted.cur.balanceAfterDeductions));
}
const onA = run([{ ...transfer, account: 1001 }]);
ok(movedAmount(onA) === DEBIT && !heldAmount(onA), 'the other household chequing account: the same');

console.log('\n=== a pending one is unchanged (not added in) ===');
{
  const pending = run([{ ...transfer, pending: true }]);
  ok(cents(pending.cur.balanceAfterDeductions) === cents(BEFORE) && !heldAmount(pending) && !pending.held,
    'the remainder stays 1,632.01 and nothing is held', String(pending.cur.balanceAfterDeductions));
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
  ok(cents(tdCard.cur.balanceAfterDeductions) === cents(BEFORE) && !heldAmount(tdCard),
    'a card payment by its recipient identity is not held', String(tdCard.cur.balanceAfterDeductions));
}

console.log('\n=== only a card payment the card ledger ACCEPTED is proven ===');
{
  const CARD = 400;
  const pay = r => ({ id: 'pay-1', confirmed: true, debitRef: r.debit, creditRef: r.credit, allocations: [{ purchaseRef: r.purchase, amount: CARD }], otherAmount: 0 });
  const leg = [{ category: 'transfer', amount: CARD, account: 1001 }];
  const purchaseOnly = run([], { card: { amount: CARD } });
  ok(cents(purchaseOnly.cur.balanceAfterDeductions) === cents(BEFORE - CARD) && !heldAmount(purchaseOnly),
    'control: the card purchase alone lowers the remainder once (1,232.01)', String(purchaseOnly.cur.balanceAfterDeductions));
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
  for (const [label, leg] of [
    ['a "Credit Card Payment" category', { categoryName: 'Credit Card Payment', amount: CARD, account: 1001 }],
    ['a "CC Payment" category', { categoryName: 'CC Payment', amount: CARD, account: 1001 }],
    ['a "Personal Loan Payment" category with a transfer hint', { categoryName: 'Personal Loan Payment', kind: 'transfer', amount: CARD, account: 1001 }],
  ]) {
    const unpaired = run([leg]);
    ok(cents(unpaired.cur.balanceAfterDeductions) === cents(BEFORE - CARD) && movedAmount(unpaired) === CARD && !heldAmount(unpaired),
      label + ', no pair, group or identity: held once', JSON.stringify([unpaired.cur.balanceAfterDeductions, heldAmount(unpaired)]));
    const purchaseOnly = run([], { card: { amount: CARD } });
    const paired = run([leg], { card: { amount: CARD, declare: pay } });
    ok(cents(paired.cur.balanceAfterDeductions) === cents(purchaseOnly.cur.balanceAfterDeductions) && !heldAmount(paired),
      label + ' the card ledger pairs: not held; the purchase counts once', JSON.stringify([paired.cur.balanceAfterDeductions, heldAmount(paired)]));
    const grouped = run([{ ...leg, groupParent: 99002 }]);
    ok(!heldAmount(grouped), label + ' in a Lunch Money group: not held');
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
  const counts = (view, label) => ok(cents(view.cur.balanceAfterDeductions) === cents(BEFORE - MIN) && movedAmount(view) === MIN && !heldAmount(view),
    label + ': the 60 is held once', JSON.stringify([view.cur.balanceAfterDeductions, heldAmount(view)]));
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
  const once = (view, base, label) => ok(cents(view.cur.balanceAfterDeductions) === cents(base.cur.balanceAfterDeductions)
    && !heldAmount(view) && view.cur.periodBillLoad === base.cur.periodBillLoad,
    label + ': not held, and its minimum stays one bill (counted once)', JSON.stringify([view.cur.balanceAfterDeductions, heldAmount(view), view.cur.periodBillLoad]));
  const manual = run([], { manualCards: true });
  ok(manual.cur.periodBillLoad === control.cur.periodBillLoad + 45 + 35, 'control: the invented MBNA (45) and Triangle (35) minimums are in the bill load');
  once(run(leg('card payment: MBNA'), { manualCards: true }), manual, 'an MBNA row identified only by its note');
  once(run(leg('card payment: Triangle Mastercard'), { manualCards: true }), manual, 'a Triangle row identified only by its note');
  // A TD card note with no posted card credit: the Travel Visa minimum stays still due (unpaired, so
  // qualification drops the provisional minimum evidence), and the debit is that payment, counted once.
  const tdServed = world(leg('card payment: Travel Visa'), { minimumOwner: true });
  const td = viewOf(tdServed);
  once(td, run([], { minimumOwner: true }), 'a Travel Visa note with no card credit');
  ok(!tdServed.liveOverlay.currentPeriodActuals.transactions.some(tx => tx.cardMinimumOwned === true),
    'Codex P1: no row stays marked owned after qualification drops the unpaired note');
  // What proves nothing: a renamed payee with no note, and a note naming no contract card.
  for (const [label, row] of [
    ['a payee renamed away from the card (no card name anywhere), with no note', leg(null, { payee: 'Invented card bill', original: 'INVENTED BILL PAYMENT 0042' })],
    ['a note naming no contract card', leg('card payment: Invented store card')],
  ]) {
    const view = run(row, { manualCards: true });
    ok(cents(view.cur.balanceAfterDeductions) === cents(manual.cur.balanceAfterDeductions - MIN) && movedAmount(view) === MIN && !heldAmount(view),
      label + ': still held once', JSON.stringify([view.cur.balanceAfterDeductions, heldAmount(view)]));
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
  ok(!heldAmount(first) && movedAmount(refreshed) === MIN && !heldAmount(refreshed) && cents(refreshed.cur.balanceAfterDeductions) === cents(BEFORE - MIN),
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
  const row = disagree.held && disagree.held.recon.find(item => item.amount === MIN);
  ok(cents(disagree.cur.balanceAfterDeductions) === cents(BEFORE - MIN) && heldAmount(disagree) === MIN
    && row && row.cardMinimumDisagreement === true && disagree.held.total === MIN,
    'the 60 is held once, named as a disagreement, and the term is a number', JSON.stringify([disagree.cur.balanceAfterDeductions, disagree.held]));
  const surplus = disagree.cur.stackSummary.surplus;
  ok(surplus.amount === BEFORE && surplus.terms.unexplainedPostedCash == null,
    'the disputed minimum keeps its existing Stack treatment', JSON.stringify(surplus));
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
  ok(movedAmount(both) === DEBIT + 25 && movedRows(both).length === 2 && !both.held && cents(both.cur.balanceAfterDeductions) === cents(BEFORE - DEBIT - 25),
    'two unproven debits: each held once, summed once', JSON.stringify([heldAmount(both), both.cur.balanceAfterDeductions]));
  ok(both.other && control.other && both.other.spent === control.other.spent + DEBIT + 25, 'both join Other Spending once');
}

if (failures) { console.log(`\n${failures} CHECK(S) FAILED`); process.exit(1); }
console.log('\nALL CHECKS PASSED');
