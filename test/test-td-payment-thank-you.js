'use strict';
// Grok Bot ruling (Plan #6, rule 17, 2026-11-17): a POSTED credit on a mapped
// TD card whose ORIGINAL bank description is exactly "PAYMENT - THANK YOU"
// (case and surrounding spaces ignored) is a payment onto that card. It pairs
// only with a TD "TFR-TO C/C" debit of the exact amount within the existing
// +/-3 day window. Anything that does not pair stays unconfirmed and is never
// inferred from the amount alone, except as OD-044 (2026-11-25) allows: an
// equal credit on exactly one card. Invented numbers only; every expected figure
// is written from the rule by hand.
//
// World (test/fixtures/card-coverage-aggregate-world.js): payday anchor
// 2026-09-18, Bills 500, Travel Visa debt 400, groceries allowance 150, a 25
// card minimum due on the as-of 2026-09-20, one 80 card purchase.
// Both legs are filed "Transfer" (as the live ledger files them), so neither
// leg is a payment by category.
//
// Hand-derived for a 105 Bills -> card pair: the 25 minimum is covered first,
// then the 80 purchase; reserve 0; Bills observed 500 - 105 = 395; available
// now = 395 - 0 (covered minimum, not deducted again) - 70 (groceries left)
// - 0 (reserve) = 325. Exactly one payment is published.
const assert = require('node:assert/strict');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');

const transfer = { category_name: 'Transfer' };
const purchase = ['card', 80, null, 'purchase'];
const cashLeg = (amount, date, extra = {}) => ['bills', amount, date || null, 'cash',
  { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', ...transfer, ...extra }];
const cardCredit = (amount, date, extra = {}) => ['card', -amount, date || null, 'credit',
  { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', ...transfer, ...extra }];
let checks = 0, failures = 0;
// A red check is printed and fails the file at the end, so it does not hide the checks after it.
const check = (cond, msg) => {
  checks++;
  try { assert.ok(cond, msg); } catch (error) { failures++; console.log('  FAIL  ' + error.message); }
};
const issues = s => (s.coverage.issues || []).map(i => i.code);
const ready = (s, why) => check(s.coverage.status === 'ready', why + ': ' + JSON.stringify(s.coverage.issues));
const withheld = (s, code, why) => {
  check(s.coverage.status === 'unavailable', why + ': withheld');
  check(s.coverage.reservedCash === null, why + ': no reserve claim');
  check(s.period.fromTodayFunding.availableNow === null, why + ': no available-cash claim');
  if (code) check(issues(s).includes(code), why + ': ' + code + ' in ' + JSON.stringify(issues(s)));
};
const surplusIs = (s, hand, why) => {
  const surplus = s.period.stackSummary.surplus;
  check(surplus.amount === hand && surplus.trust === 'estimated', why + ': Surplus ' + hand + ', estimated (got '
    + surplus.amount + ', ' + surplus.trust + ')');
};
// The note names another card (tech lead ruling: a payment whose note names
// only the card pays that card, and what goes beyond its purchases comes off
// Surplus). Nothing was bought on that card and it has no minimum, so all 105
// comes off: Surplus 1,000 - 150 - 105 = 745. The credit on Travel Visa proves
// no payment there: its 80 purchase and its 25 minimum both stay open.
// Available now 500 - 105 - 80 - 25 - 70 = 220.
const paidOtherCard = (s, label, why) => {
  check(s.coverage.status === 'ready' && s.coverage.trust === 'estimated', why + ': an estimate');
  check(s.coverage.estimateBasis === 'card-payment-source-unconfirmed' && s.coverage.toConfirm.length === 1,
    why + ': the credit left without a source is the one row To confirm');
  const [payment, ...more] = s.coverage.payments;
  check(more.length === 0 && payment?.accountLabel === label && payment.amount === 105 && payment.minimumPayment === 0
    && payment.backfill === 0 && payment.cardPayment === 105, why + ': one payment of 105, all of it to the card the note names');
  check(s.coverage.reservedCash === 80, why + ': the Travel Visa purchase stays reserved');
  check(s.coverage.minimumCoverage.length === 1 && s.coverage.minimumCoverage[0].due === 25
    && s.coverage.minimumCoverage[0].covered === 0, why + ': the Travel Visa minimum stays due');
  surplusIs(s, 745, why);
  check(s.period.fromTodayFunding.availableNow === 220, why + ': available now 220 (got '
    + s.period.fromTodayFunding.availableNow + ')');
};

// 1. The ruled pair: TFR-TO C/C debit + posted PAYMENT - THANK YOU credit.
{
  const s = run(world([purchase, cashLeg(105), cardCredit(105)]));
  const credit = s.packet.transactions.find(t => t.amount === -105);
  check(credit && credit.tdCardPaymentCredit === true, 'the observer stamps the card credit');
  check(!('original_name' in credit) && !('originalName' in credit), 'the bank description itself never enters the packet');
  ready(s, 'ruled pair');
  check(s.coverage.reservedCash === 0, 'reserve 0');
  check(s.coverage.payments.length === 1, 'exactly one payment: counted once');
  check(s.coverage.payments[0].minimumPayment === 25 && s.coverage.payments[0].backfill === 80
    && s.coverage.payments[0].cardPayment === 0, 'minimum 25 first, then the 80 purchase');
  check(s.period.householdBudget[0].spent === 80, 'the purchase counts once in its category');
  check(s.period.fromTodayFunding.availableNow === 325, 'available now 395 - 0 - 70 - 0 = 325 (got '
    + s.period.fromTodayFunding.availableNow + ')');
}
// 2. Case and surrounding spaces are ignored; nothing else is.
ready(run(world([purchase, cashLeg(105), cardCredit(105, null, { original_name: '  payment - thank you ' })])),
  'case and surrounding spaces ignored');
// OD-044 (2026-11-25) decides the rest: a debit with no note counts toward the
// one card that a posted payment or credit of the same amount lands on. It
// replaces the 2026-11-18 dispatches here, which left both rows To confirm.
// By hand: Bills 500 - 105 = 395. The 105 pays the 25 minimum and the 80
// purchase, so nothing is reserved, due or left to confirm; available now
// 395 - 70 groceries left = 325. Surplus 1,000 - 150 - 25 = 825: the purchase
// is in the Budget, only the 25 beyond it comes off. Matched by amount and
// not by a note, it stays an estimate (owner, 2026-12-01, #1982).
// RED, a known fault to be cured after the switch (tech lead, 2026-12-22): Surplus is right, but the card
// ledger still holds both rows and available now is blank.
const paysTheOneCard = (s, why) => {
  check(s.coverage.status === 'ready' && s.coverage.trust === 'estimated', why + ': an estimate');
  surplusIs(s, 825, why);
  check((s.coverage.toConfirm || []).length === 0 && s.coverage.estimateBasis !== 'card-coverage-rows-unconfirmed',
    why + ': no row is left to confirm (got ' + (s.coverage.toConfirm || []).length + ', ' + s.coverage.estimateBasis + ')');
  const [payment, ...more] = s.coverage.payments;
  check(more.length === 0 && payment?.amount === 105 && payment.minimumPayment === 25 && payment.backfill === 80
    && payment.cardPayment === 0, why + ': one payment, 25 to the minimum and 80 to the purchase');
  check(s.coverage.reservedCash === 0, why + ': nothing left to reserve (got ' + s.coverage.reservedCash + ')');
  check(s.period.fromTodayFunding.availableNow === 325, why + ': available now 395 - 70 = 325 (got '
    + s.period.fromTodayFunding.availableNow + ')');
};
for (const original of ['PAYMENT THANK YOU', 'PAYMENT -  THANK YOU', 'Invented credit']) {
  paysTheOneCard(run(world([purchase, cashLeg(105), cardCredit(105, null, { original_name: original })])),
    'original "' + original + '" is not the ruled description, the equal amount decides');
}
// The bank text says refund. OD-044 speaks of "a payment or credit of the same
// amount", so the same figures follow (tech lead, 2026-12-22: as written).
paysTheOneCard(run(world([purchase, cashLeg(105), cardCredit(105, null, { original_name: 'PAYMENT - THANK YOU REFUND' })])),
  'original "PAYMENT - THANK YOU REFUND" is not the ruled description, the equal amount decides');
// 3. The displayed payee alone is not the bank description.
paysTheOneCard(run(world([purchase, cashLeg(105), cardCredit(105, null, { original_name: 'INVENTED CREDIT' })])),
  'payee "PAYMENT - THANK YOU" over another bank description, the equal amount decides');
// 4. Pending does not count: the posted cash leg has no card leg.
withheld(run(world([purchase, cashLeg(105), cardCredit(105, null, { is_pending: true })])),
  'coverage-payment-destination-unconfirmed', 'a pending PAYMENT - THANK YOU credit is not a payment');
// 5. Never inferred from the amount alone: a cent apart, or outside +/-3 days.
// Since the lead's 2026-11-18 dispatches (Dale, stop 2) neither leg pairs and
// both are To confirm: the debit counts toward no card, the credit too.
const neverPaired = (s, why) => {
  check(s.coverage.status === 'ready' && s.coverage.estimateBasis === 'card-coverage-rows-unconfirmed', why + ': both To confirm');
  check(s.coverage.reservedCash === 80 && s.coverage.toConfirm.length === 2, why + ': purchase reserved, two rows');
  check(!s.coverage.payments.some(p => p.status === 'reconciled'), why + ': never paired');
};
neverPaired(run(world([purchase, cashLeg(105), cardCredit(104.99)])), 'unequal cents never pair');
neverPaired(run(world([['card', 80, '2026-09-20', 'purchase'], cashLeg(105, '2026-09-20'), cardCredit(105, '2026-09-24')],
  { asOf: '2026-09-25' })), 'four days apart never pair');
ready(run(world([['card', 80, '2026-09-20', 'purchase'], cashLeg(105, '2026-09-20'), cardCredit(105, '2026-09-23')],
  { asOf: '2026-09-25' })), 'control: three days apart pairs');
// 6. It pairs only with a TD "TFR-TO C/C" debit, not with any other payment-like debit.
withheld(run(world([purchase, ['bills', 105, null, 'cash', { payee: 'Invented card payment', category_name: 'Credit Card Payment' }],
  cardCredit(105)])), 'coverage-payment-source-unconfirmed', 'a non-TD cash leg does not pair with it');
// 7. Only on a mapped TD card: the same credit on another card is no payment.
// Both legs are then To confirm (lead's 2026-11-18 dispatches, Dale): both
// purchases stay reserved.
{
  const s = run(world([['card', 80, null, 'purchase'], ['card2', 40, null, 'purchase'], cashLeg(40),
    ['card2', -40, null, 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', ...transfer }]],
    { twoCards: true }));
  const why = 'not a mapped TD card (invented mbna)';
  check(s.coverage.status === 'ready' && s.coverage.estimateBasis === 'card-coverage-rows-unconfirmed', why + ': both To confirm');
  check(s.coverage.reservedCash === 120 && s.coverage.toConfirm.length === 2, why + ': both purchases reserved (80 + 40)');
  check(s.coverage.payments.length === 0, why + ': no payment published');
}
// 8. Two TD cards, one amount: ambiguous, never guessed.
withheld(run(world([purchase, cashLeg(105), cardCredit(105), cashLeg(105, null, { payee: 'CD456 TFR-TO C/C', original_name: 'CD456 TFR-TO C/C' })])),
  'coverage-payment-pair-ambiguous', 'two candidate TFR-TO C/C debits for one credit');
// 9. Codex P1 on #1275 / Grok Bot: an existing "card payment: <card>" note on
// the debit wins. Fixed name table: "TD Cash Back Visa" -> cashback, "Travel
// Visa" -> travelvisa (the world's card is travelvisa); any other name is
// unknown and pairs with nothing. Only the result enters the packet.
{
  const noted = note => run(world([purchase, cashLeg(105, null, { notes: note }), cardCredit(105)]));
  const same = noted('card payment: Travel Visa ...9999');
  ready(same, 'note names the credit\'s own card: pairs');
  const debit = same.packet.transactions.find(t => t.amount === 105);
  check(debit.cardPaymentNoteDestination === 'travelvisa', 'the observer stamps the named card');
  check(!JSON.stringify(same.packet).includes('card payment:'), 'the note text never enters the packet');
  ready(noted('  CARD PAYMENT: travel visa  '), 'note name is case-insensitive');
  // The note alone now names the card (lead dispatch, census rank 1): the
  // debit pays Cash Back by its note, so the Travel Visa credit is the leg
  // left without a source; never paired by the amount.
  paidOtherCard(noted('card payment: TD Cash Back Visa ...9999'), 'Invented card cashback',
    'note names another card: the amount match does not override it');
  withheld(noted('card payment: Invented Personal Card ...9999'), 'coverage-payment-destination-unconfirmed',
    'note names a card outside the table: unknown, never guessed');
  withheld(noted('card payment: Travel Visa; card payment: TD Cash Back Visa'), 'coverage-payment-destination-unconfirmed',
    'two different named cards: unknown');
  ready(noted('Invented memo'), 'a note that names no card leaves the pairing as without one');
  // Grok Bot: "card payment: TD Personal Credit Card" names the tdcc card.
  {
    const personal = 'card payment: TD Personal Credit Card ...9999';
    const onTravel = noted(personal);
    check(onTravel.packet.transactions.find(t => t.amount === 105).cardPaymentNoteDestination === 'tdcc',
      'the personal card note stamps tdcc');
    paidOtherCard(onTravel, 'Invented card tdcc', 'a TD Personal note never pairs with a Travel Visa credit');
    const onTdcc = run(world([purchase, cashLeg(105, null, { notes: personal }), cardCredit(105)], { card: 'tdcc' }));
    ready(onTdcc, 'the personal card note pairs with a credit on its own card (tdcc)');
    check(onTdcc.coverage.payments.length === 1, 'tdcc: exactly one payment');
    ready(run(world([purchase, cashLeg(105, null, { notes: '  CARD PAYMENT: td personal credit card ' }), cardCredit(105)],
      { card: 'tdcc' })), 'the personal card name is case-insensitive');
    const nearNote = (near, options) => run(world([purchase, cashLeg(105, null, { notes: 'card payment: ' + near }), cardCredit(105)], options));
    withheld(nearNote('TD Personal Card', { card: 'tdcc' }), 'coverage-payment-destination-unconfirmed', '"TD Personal Card" is not the confirmed spelling');
    // Tech lead ruling, 2026-12-22: these two pair with the one equal credit on that card. By hand, as in section 1: the 105 pays the 25
    // minimum and the 80 purchase, available now 500 - 105 - 70 = 325 and Surplus 1,000 - 150 - 25 = 825. On Travel Visa they pair with nothing.
    for (const near of ['Personal Credit Card', 'TD Personal Credit Card Visa']) {
      const why = '"' + near + '" with one equal credit on tdcc';
      const paired = nearNote(near, { card: 'tdcc' });
      ready(paired, why);
      const [payment, ...more] = paired.coverage.payments;
      check(more.length === 0 && payment?.accountLabel === 'Invented card' && payment.amount === 105 && payment.minimumPayment === 25
        && payment.backfill === 80 && payment.cardPayment === 0, why + ': one payment, 25 to the minimum and 80 to the purchase');
      check(paired.coverage.reservedCash === 0, why + ': nothing left to reserve');
      check(paired.period.fromTodayFunding.availableNow === 325, why + ': available now 325 (got ' + paired.period.fromTodayFunding.availableNow + ')');
      surplusIs(paired, 825, why);
      withheld(nearNote(near), 'coverage-payment-destination-unconfirmed', '"' + near + '" never pairs with a Travel Visa credit');
    }
  }
  // The name table is an own-key lookup: built-in object keys are not card names.
  for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    const s = noted('card payment: ' + name);
    check(s.packet.transactions.find(t => t.amount === 105).cardPaymentNoteDestination === 'unknown', name + ' stamps unknown');
    withheld(s, 'coverage-payment-destination-unconfirmed', 'note naming "' + name + '" never pairs');
  }
}
// 10. Control: the recorded convention (both legs "Credit Card Payment") is unchanged.
ready(run(world([purchase, ['bills', 105, null, 'cash'], ['card', -105, null, 'credit']])), 'recorded category convention still pairs');

if (failures) { console.log(`\n${failures} of ${checks} checks FAILED`); process.exit(1); }
console.log(`  PASS  TD "PAYMENT - THANK YOU" card credit pairs per Grok Bot's ruling (${checks} checks)`);
