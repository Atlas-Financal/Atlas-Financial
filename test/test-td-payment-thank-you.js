'use strict';
// Grok Bot ruling (Plan #6, rule 17, 2026-11-17): a POSTED credit on a mapped
// TD card whose ORIGINAL bank description is exactly "PAYMENT - THANK YOU"
// (case and surrounding spaces ignored) is a payment onto that card. It pairs
// only with a TD "TFR-TO C/C" debit of the exact amount within the existing
// +/-3 day window. Anything that does not pair stays unconfirmed and is never
// inferred from the amount alone. Invented numbers only; every expected figure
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
let checks = 0;
const check = (cond, msg) => { assert.ok(cond, msg); checks++; };
const issues = s => (s.coverage.issues || []).map(i => i.code);
const ready = (s, why) => check(s.coverage.status === 'ready', why + ': ' + JSON.stringify(s.coverage.issues));
const withheld = (s, code, why) => {
  check(s.coverage.status === 'unavailable', why + ': withheld');
  check(s.coverage.reservedCash === null, why + ': no reserve claim');
  check(s.period.fromTodayFunding.availableNow === null, why + ': no available-cash claim');
  if (code) check(issues(s).includes(code), why + ': ' + code + ' in ' + JSON.stringify(issues(s)));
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
// Since the lead's 2026-11-18 dispatches (Dale, stop 2) the unpaired debit
// counts toward no card and the credit as neither payment nor refund: both
// are To confirm, the 80 purchase stays reserved and the 25 minimum due.
// Amendment 3.3, item 4: "no spending permission, transfer or sweep amount, and no card minimum marked paid, from unidentified
// evidence." While a card payment has no name, today's room is therefore withheld (it was 220 here). Item 1: Surplus "always
// shows a number"; one unsorted item does not withhold it.
const bothToConfirm = (s, why) => {
  check(s.coverage.status === 'ready' && s.coverage.trust === 'estimated', why + ': an estimate');
  check(s.coverage.estimateBasis === 'card-coverage-rows-unconfirmed', why + ': both bases');
  check(s.coverage.reservedCash === 80 && s.coverage.toConfirm.length === 2, why + ': purchase reserved, two rows');
  check(s.period.fromTodayFunding.availableNow === null, why + ': no room from an unnamed payment (got '
    + s.period.fromTodayFunding.availableNow + ')');
  check(s.coverage.payments.length === 0, why + ': no payment and no minimum marked paid');
  check(Number.isFinite(s.period.stackSummary.surplus.amount) && s.period.stackSummary.surplus.trust === 'estimated',
    why + ': Surplus still shows a number');
};
// The note names another card: it wins over an equal amount (OD-044: "a ledger note wins"), so the 105 went there. Nothing was bought
// on that card and it has no minimum, so all 105 comes off Surplus once: 1,000 - 150 - 105 = 745 (amendments 3.3, item 2, and 3.11).
// The credit on Travel Visa "of unknown purpose is ignored until identified" (3.3, item 2): its 80 purchase and its 25 minimum both stay
// open, and "one unsorted item does not withhold" the rest (item 1). One card holds the larger of the two (3.8), so the room is
// 500 - 105 - 80 - 70 = 245. It may read low, never high; that it reads exactly 245 is a known red: test-card-note-other-card-room.js.
const paidOtherCard = (s, label, why) => {
  check(s.coverage.status === 'ready' && s.coverage.trust === 'estimated', why + ': an estimate');
  check(s.coverage.estimateBasis === 'card-payment-source-unconfirmed' && s.coverage.toConfirm.length === 1,
    why + ': the credit left without a source is the one unsorted row');
  const [payment, ...more] = s.coverage.payments;
  check(more.length === 0 && payment?.accountLabel === label && payment.amount === 105 && payment.minimumPayment === 0
    && payment.backfill === 0 && payment.cardPayment === 105, why + ': one payment of 105, all of it to the card the note names');
  check(s.coverage.reservedCash === 80, why + ': the Travel Visa purchase stays reserved');
  check(s.coverage.minimumCoverage.length === 1 && s.coverage.minimumCoverage[0].due === 25
    && s.coverage.minimumCoverage[0].covered === 0, why + ': the Travel Visa minimum stays due');
  check(s.period.stackSummary.surplus.amount === 745, why + ': Surplus 1,000 - 150 - 105 = 745 (got '
    + s.period.stackSummary.surplus.amount + ')');
  const room = s.period.fromTodayFunding.availableNow;
  check(room >= 220 && room <= 245, why + ': the room is never above 245 (got ' + room + ')');
};
// Later than the ruling: OD-044 (Dale, 2026-11-25). An unnoted debit from Bills counts toward the one card on which a payment or credit of
// the same amount lands within a few days, whatever its bank text; #1982 releases that card's minimum and marks it estimated. The words
// alone still prove nothing. By hand as in (1): one payment, 25 and 80, reserve 0, Surplus 1,000 - 150 - 25 = 825, an estimate.
const byReceipt = (s, why) => {
  ready(s, why);
  check(s.coverage.reservedCash === 0 && s.coverage.payments.length === 1 && s.coverage.payments[0].minimumPayment === 25
    && s.coverage.payments[0].backfill === 80 && s.coverage.payments[0].cardPayment === 0, why + ': one payment, 25 and 80');
  const surplus = s.period.stackSummary.surplus;
  check(surplus.amount === 825 && surplus.trust === 'estimated', why + ': Surplus 825, estimated (got ' + surplus.amount + ' ' + surplus.trust + ')');
};
for (const original of ['PAYMENT THANK YOU', 'PAYMENT - THANK YOU REFUND', 'PAYMENT -  THANK YOU', 'Invented credit']) {
  byReceipt(run(world([purchase, cashLeg(105), cardCredit(105, null, { original_name: original })])),
    'original "' + original + '" is not the ruled description');
}
// 3. The displayed payee alone is not the bank description.
byReceipt(run(world([purchase, cashLeg(105), cardCredit(105, null, { original_name: 'INVENTED CREDIT' })])),
  'payee "PAYMENT - THANK YOU" over another bank description');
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
// 6. By its words it pairs only with a TD "TFR-TO C/C" debit. Any other card payment from Bills pairs by the receipt (OD-044).
byReceipt(run(world([purchase, ['bills', 105, null, 'cash', { payee: 'Invented card payment', category_name: 'Credit Card Payment' }],
  cardCredit(105)])), 'a non-TD cash leg pairs by its one receipt');
// 7. On another card the words are no TD receipt, but the same 40 lands on that one card (OD-044): it repays the 40 bought there.
{
  const s = run(world([['card', 80, null, 'purchase'], ['card2', 40, null, 'purchase'], cashLeg(40),
    ['card2', -40, null, 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', ...transfer }]],
    { twoCards: true }));
  const why = 'not a mapped TD card (invented mbna)';
  ready(s, why);
  check(s.coverage.reservedCash === 80, why + ': the 80 on the first card stays reserved');
  check(s.coverage.payments.length === 1 && s.coverage.payments[0].amount === 40 && s.coverage.payments[0].backfill === 40, why + ': one payment, 40 on the 40');
  check(s.period.stackSummary.surplus.trust === 'estimated', why + ': an estimate');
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
    const spelled = (near, more) => run(world([purchase, cashLeg(105, null, { notes: 'card payment: ' + near }), cardCredit(105)],
      { card: 'tdcc', ...more }));
    withheld(spelled('TD Personal Card'), 'coverage-payment-destination-unconfirmed', '"TD Personal Card" fits no card');
    // Ruling D801: "Personal Credit Card" and "TD Personal Credit Card Visa" in a note name the TD personal card while only one card fits;
    // two cards that fit = no name. By hand, the 105 pays that card's 25 minimum and its 80 purchase: Surplus 1,000 - 150 - 25 = 825, room
    // 500 - 105 - 70 groceries left = 325. A second card whose name does not fit changes nothing.
    const second = label => ({ twoCards: true, edit: x => { x.data.debts.find(debt => debt.id === 'mbna').label = label; } });
    for (const near of ['Personal Credit Card', 'TD Personal Credit Card Visa']) for (const more of [{}, second('Second invented card')]) {
      const s = spelled(near, more), why = '"' + near + '" fits one card' + (more.twoCards ? ' of two' : ''), [payment, ...others] = s.coverage.payments || [];
      ready(s, why);
      check(others.length === 0 && payment?.amount === 105 && payment.minimumPayment === 25 && payment.backfill === 80 && payment.cardPayment === 0,
        why + ': one payment, the 25 minimum and the 80 purchase');
      check(s.coverage.reservedCash === 0, why + ': reserve 0');
      check(s.period.fromTodayFunding.availableNow === 325, why + ': room 325 (got ' + s.period.fromTodayFunding.availableNow + ')');
      check(s.period.stackSummary.surplus.amount === 825, why + ': Surplus 825 (got ' + s.period.stackSummary.surplus.amount + ')');
    }
    // Two cards fit: no name. The 105 is a payment nobody has named: Surplus 1,000 - 150 - 105 = 745.
    const two = spelled('Personal Credit Card', second('Invented Personal Credit Card')), why = '"Personal Credit Card" fits two cards';
    withheld(two, 'coverage-payment-destination-unconfirmed', why);
    check(two.period.stackSummary.surplus.amount === 745, why + ': Surplus 745 (got ' + two.period.stackSummary.surplus.amount + ')');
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

console.log(`  PASS  TD "PAYMENT - THANK YOU" card credit pairs per Grok Bot's ruling (${checks} checks)`);
