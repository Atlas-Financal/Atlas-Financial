'use strict';
/* A "card payment: <card>" note may carry a trailing comment (lead, OD-021:
 * Grok Bot's edit tool only appends to notes). After the name, an optional
 * " ...NNNN" and then an optional comment starting " - " or " (" is ignored.
 * Still strict: the name must be an exact table entry (case-insensitive);
 * other words after the name with no separator, a comment naming a different
 * table card, or two segments naming different cards stay 'unknown'.
 *
 * Path case (test/fixtures/card-coverage-aggregate-world.js, invented): Bills
 * 500, Travel Visa debt 400, groceries allowance 150, a 25 card minimum due
 * on the as-of, one 80 card purchase, and a 105 TD "TFR-TO C/C" debit with no
 * card credit yet. Hand arithmetic:
 *   note names Travel Visa: the 105 pays the card (25 minimum, then the 80
 *     purchase): available now 500 - 105 - 70 (groceries left) = 325. Surplus: the 105 is 25 more than the larger of
 *     the 80 bought and the 25 minimum, and that 25 comes off once (amendment 3.11): 1000 - 150 - 25 = 825;
 *   no confirmed destination: the 105 pays nothing. Available now is withheld
 *     while a card payment is unnamed (amendment 3.3 item 4; ruling D161, which
 *     replaces the old 395 - 25 - 70 - 80 = 220). Surplus still shows a number
 *     and counts the 105 once (3.3 items 1 and 2): 1000 - 150 - 105 = 745 (the
 *     80 purchase is inside the 150 and holds the 25 minimum, 3.8).
 *
 * `node test/test-card-payment-note-comment.js`
 */
const F = require('../public/forecast.js');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');

let failures = 0, checks = 0;
const later = [];
const ok = (cond, label, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' — ' + detail : ''}`);
};
const dest = notes => F.cardPaymentNoteDestination({ notes });
// Surplus as the Stack page reads it, in a world whose cards have an invented reading (without one, 3.8's one hold is not applied).
async function pageSurplus(observation) {
  const Live = require('../scripts/live-plan'), Forecast = require('../public/forecast');
  const { data } = Live.fromObservation(observation);
  require('./lib/invented-card-evidence').withSimulatorCardEvidence(data, Forecast);
  const page = await require('./lib/budget-page-harness').loadStackPage({ data });
  return page.context().recommendation.payPeriodViews.find(view => view.role === 'active').stackSummary.surplus.amount;
}

console.log('1. The parser');
for (const [note, want, why] of [
  ['card payment: Travel Visa', 'travelvisa', 'exact name'],
  ['card payment: Travel Visa ...0870', 'travelvisa', 'name and ...NNNN'],
  ['card payment: Travel Visa ...0870 - owner decision 2026-11-18', 'travelvisa', '...NNNN then " - " comment'],
  ['card payment: Travel Visa - paid early', 'travelvisa', 'name then " - " comment'],
  ['card payment: Travel Visa (paid from Bills)', 'travelvisa', 'name then " (" comment'],
  ['card payment: Travel Visa ...0870 (owner decision)', 'travelvisa', '...NNNN then " (" comment'],
  ['CARD PAYMENT: td personal credit card - Invented memo', 'tdcc', 'case-insensitive, with a comment'],
  ['card payment: MBNA (Invented memo)', 'mbna', 'a short table name with a comment'],
  ['card payment: Travel Visa - travel visa top-up', 'travelvisa', 'a comment naming the same card'],
  ['card payment: Travel Visa extra', 'unknown', 'other words, no separator'],
  ['card payment: Travel Visa ...0870 extra', 'unknown', 'other words after ...NNNN, no separator'],
  ['card payment: Travel Visa-extra', 'unknown', 'a hyphen with no spaces is no separator'],
  ['card payment: Travel Visa(Invented)', 'unknown', 'a bracket with no space is no separator'],
  ['card payment: Travel Visa -extra', 'unknown', 'a hyphen with no space after it is no separator'],
  ['card payment: Travel Visa (Invented ref XMBNA)', 'travelvisa', 'a card name inside another word is not that card'],
  ['card payment: Travel Visa - not the TD Cash Back Visa', 'unknown', 'a comment naming a different card'],
  ['card payment: TD Cash Back Visa (moved from MBNA)', 'unknown', 'a bracket comment naming a different card'],
  ['card payment: Travel Visa - TD  Cash Back Visa', 'unknown', 'a comment naming a different card with a doubled space'],
  ['card payment: Travel Visa (TD\tCash Back Visa)', 'unknown', 'a comment naming a different card with a tab'],
  ['card payment: Travel  Visa ...0870 - Invented memo', 'travelvisa', 'a doubled space inside the name counts as one'],
  ['card payment: TD Cash Back Visa - card payment: Travel Visa', 'unknown', 'a comment holding a second card note'],
  ['card payment: Travel Visa; card payment: TD Cash Back Visa', 'unknown', 'two segments naming different cards'],
  ['card payment: Travel Visa - Invented\ncard payment: Travel Visa ...0870', 'travelvisa', 'two segments, same card'],
  ['card payment: Invented Card - Invented memo', 'unknown', 'a name outside the table, with a comment'],
  ['card payment: - Invented memo', 'unknown', 'no name before the comment'],
  ['Invented memo - card payment: Travel Visa', null, 'a segment must start with "card payment:"'],
]) ok(dest(note) === want, `${why}: ${JSON.stringify(note)} -> ${want}`, String(dest(note)));

console.log('\n2. The page path: the suffixed note confirms the destination');
{
  const cash = (notes, extra) => ['bills', 105, null, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C',
    category_name: 'Transfer', ...(notes ? { notes } : {}), ...extra }];
  const go = (notes, extra) => {
    const rows = [['card', 80, null, 'purchase'], cash(notes, extra)], s = run(world(rows));
    const debit = s.packet.transactions.find(t => t.amount === 105);
    return { s, debit, rows, stamp: debit.cardPaymentNoteDestination, available: s.period.fromTodayFunding.availableNow,
      reason: s.period.fromTodayFunding.reason,
      leaked: JSON.stringify(s.packet).includes('owner decision') };
  };
  const plain = go('card payment: Travel Visa ...0870');
  const suffixed = go('card payment: Travel Visa ...0870 - owner decision 2026-11-18');
  const none = go(null), other = go('card payment: Travel Visa - not the TD Cash Back Visa');
  ok(plain.stamp === 'travelvisa' && plain.available === 325, 'control: the plain note pays the card, available now 325',
    JSON.stringify({ stamp: plain.stamp, available: plain.available }));
  ok(suffixed.stamp === 'travelvisa', 'the suffixed note stamps travelvisa in the packet', String(suffixed.stamp));
  ok(suffixed.s.coverage.status === 'ready' && suffixed.available === 325,
    'the suffixed note pays the card exactly as the plain note: available now 500 - 105 - 70 = 325', String(suffixed.available));
  ok(!suffixed.leaked && !JSON.stringify(suffixed.s.packet).includes('card payment:'), 'the note text never enters the packet');
  // 3.3 item 4, D161: no spending permission from an unnamed card payment.
  ok(none.available === null && none.reason === 'Card payments to match', 'no note: no destination, available now is withheld (never 325, never 220)',
    JSON.stringify([none.available, none.reason]));
  ok(other.stamp === 'unknown' && other.available === null && other.reason === 'Card payments to match',
    'a comment naming a different card: unknown, nothing paid, available now is withheld', JSON.stringify([other.stamp, other.available, other.reason]));
  later.push(async () => {
    for (const [label, rows, hand] of [['no payment', none.rows.slice(0, 1), 850], ['no note', none.rows, 745],
      ['a comment naming a different card', other.rows, 745], ['the plain note: the 25 above the 80 bought comes off once (3.11)', plain.rows, 825]]) {
      const surplus = await pageSurplus(world(rows));
      ok(surplus === hand, 'Surplus ' + hand + ': ' + label, String(surplus));
    }
  });

  const byAmount = go('card payment: Travel Visa (BY   AMOUNT) - invented appendix');
  ok(plain.debit.cardPaymentNoteByAmount === false, 'the observer preserves explicit ordinary attribution');
  ok(byAmount.stamp === 'travelvisa' && byAmount.debit.cardPaymentNoteByAmount === true,
    'the observer preserves attribution by amount after the raw note is stripped');
  ok(!/card payment:|by\s+amount|invented appendix/i.test(JSON.stringify(byAmount.s.packet)),
    'no part of the raw card-payment note is published');
  ok(!Object.hasOwn(none.debit, 'cardPaymentNoteByAmount') && !Object.hasOwn(other.debit, 'cardPaymentNoteByAmount'),
    'missing and ambiguous notes publish no attribution qualifier');
  const generic = { payee: 'Invented transfer', original_name: null, category_name: null };
  const cardKind = go(null, { ...generic, kind: 'card-payment' }).debit;
  const billKind = go(null, { ...generic, kind: 'bill-payment' }).debit;
  ok(cardKind.kindHint === 'payment' && cardKind.payingSideCardPaymentKind === true
    && F.payingSidePayment(cardKind)?.cardId === null, 'a posted card payment with no category or note is unassigned');
  ok(!Object.hasOwn(billKind, 'payingSideCardPaymentKind') && F.payingSidePayment(billKind) === null,
    'an ordinary bill payment with the same generic hint stays outside card payments');

  const payerCredit = (kind, extra = {}) => {
    const transfer = ['bills', -37, null, 'cash', { ...generic, kind, ...extra }];
    return run(world([transfer])).packet.transactions.find(tx => tx.amount === -37);
  };
  const reversed = payerCredit('card-payment');
  ok(reversed.kindHint === 'payment' && reversed.savingsPostingEvidence === 'posted'
    && reversed.payingSideCardPaymentKind === true && F.payingSidePayment(reversed)?.cardId === null,
    'a posted credit with an explicit card-payment kind retains its unassigned payment identity');
  const billCredit = payerCredit('bill-payment');
  ok(billCredit.kindHint === 'payment' && !Object.hasOwn(billCredit, 'payingSideCardPaymentKind')
    && F.payingSidePayment(billCredit) === null, 'an ordinary bill credit retains its generic payment identity');
  const pendingCredit = payerCredit('card-payment', { is_pending: true });
  ok(pendingCredit.savingsPostingEvidence === 'pending' && !Object.hasOwn(pendingCredit, 'payingSideCardPaymentKind')
    && F.payingSidePayment(pendingCredit) === null, 'a pending credit is outside the posted reversal evidence');
  const conflict = payerCredit('card-payment', { payee: 'MBNA PAYMENT', notes: 'card payment: Travel Visa' });
  ok(conflict.cardPaymentNoteDestination === 'travelvisa' && conflict.cardPaymentDestination === 'mbna'
    && F.cardPaymentDestinationConflict(conflict), 'a posted reversal retains both conflicting card identities');
  const agreeing = payerCredit('card-payment', { payee: 'MBNA PAYMENT', notes: 'card payment: MBNA (by amount)' });
  ok(agreeing.cardPaymentNoteDestination === 'mbna' && !Object.hasOwn(agreeing, 'cardPaymentDestination')
    && !Object.hasOwn(agreeing, 'cardPaymentNoteByAmount'), 'an agreeing credit exposes neither extra payee identity nor debit attribution');
}

(async () => {
  console.log('\n3. Surplus on the page counts an unnamed payment once');
  for (const run of later) await run();
  console.log(failures ? `\n${failures} of ${checks} FAILED` : `\nAll ${checks} card-payment note comment checks passed`);
  process.exit(failures ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
