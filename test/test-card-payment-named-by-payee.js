'use strict';
/* A card payment without a note whose bank text names its card (MBNA, Canadian Tire) is not an unnamed payment: what may be spent today still prints on a
 * day no card has a feed. The bank's own text decides; a typed payee names a card only where there is no bank text. A payment nothing names, or whose text
 * names two cards, keeps it blank (Amendment 3.3 item 4; rulings D161 and D270).
 * Forecast never shows more than it would with the same payment noted. Surplus is unchanged: it counts a payment without a note once (3.3 item 2).
 *
 * Invented world (test/fixtures/card-coverage-aggregate-world.js, as of 2026-09-20): Bills 500, groceries 150 left, an MBNA pay-down card with 25 due today;
 * no account carries a card reading. By hand: available now = Bills now - what is left of the minimum - 150.
 *
 * `node test/test-card-payment-named-by-payee.js`
 */
const assert = require('node:assert/strict');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');
const { withInventedCards } = require('./lib/invented-card-evidence');
const F = require('../public/forecast'), Live = require('../scripts/live-plan');

const policy = { rule: 'aggregate-per-card-per-pay-period', payDownOnly: ['mbna', 'triangle'],
  opening: { asOf: '2026-09-18', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } };
const MBNA = 'MBNA PAYMENT', TIRE = 'CAN TIRE MC', PLAIN = 'AB123 TFR-TO C/C';
const paid = (amount, payee, extra = {}) => ['bills', amount, null, 'cash', { payee, original_name: payee, category_name: 'Credit Card Payment', ...extra }];
const noted = (amount, payee, card) => paid(amount, payee, { notes: 'card payment: ' + card });
function read(rows, bare = false) {
  const w = world(rows, { card: 'mbna', policy }), { data } = Live.fromObservation(w);
  const advice = F.recommend(data.plan, w.asOf, { debts: bare ? data.debts : withInventedCards(w.asOf, data.debts), currentPeriodActuals: data.liveOverlay.currentPeriodActuals });
  const view = advice.payPeriodViews.find(period => period.role === 'active');
  return { now: view.fromTodayFunding.availableNow, surplus: view.stackSummary.surplus.amount, weekly: advice.weekly, permission: advice.paydayAllocation?.spendPermission ?? null };
}
let checks = 0;
const same = (got, want, label) => { assert.equal(got, want, label); checks++; console.log('  PASS  ' + label + ': ' + want); };

console.log('1. The bank text names the card: today\'s money prints, the same as with a note');
for (const [label, rows, twin, now, surplus] of [
  ['60 to MBNA', [paid(60, MBNA)], [noted(60, MBNA, 'MBNA')], 440 - 150, 1000 - 150 - 60],
  ['10 to MBNA, part of its minimum', [paid(10, MBNA)], [noted(10, MBNA, 'MBNA')], 490 - 15 - 150, 1000 - 150 - 25],
  ['25 and 40 to MBNA', [paid(25, MBNA), paid(40, MBNA)], [noted(25, MBNA, 'MBNA'), noted(40, MBNA, 'MBNA')], 435 - 150, 1000 - 150 - 65],
  ['two of 40 to MBNA on one day', [paid(40, MBNA), paid(40, MBNA)], [noted(40, MBNA, 'MBNA'), noted(40, MBNA, 'MBNA')], 420 - 150, 1000 - 150 - 80],
  ['60 to Canadian Tire, the MBNA minimum still due', [paid(60, TIRE)], [noted(60, TIRE, 'Triangle Mastercard')], 440 - 25 - 150, 1000 - 150 - 25 - 60],
  ['MBNA typed as the payee, no bank text', [paid(60, MBNA, { original_name: null })], [noted(60, MBNA, 'MBNA')], 440 - 150, 1000 - 150 - 60],
  ['Triangle typed over the bank\'s MBNA text', [paid(60, 'Triangle payment', { original_name: MBNA })], [noted(60, MBNA, 'MBNA')], 440 - 150, 1000 - 150 - 60],
  ['MBNA typed over the bank\'s Canadian Tire text', [paid(60, MBNA, { original_name: TIRE })], [noted(60, TIRE, 'Triangle Mastercard')], 440 - 25 - 150, 1000 - 150 - 25 - 60]]) {
  const got = read(rows), note = read(twin);
  same(got.now, now, label + ', available now');
  same(note.now, now, label + ', noted, available now');
  same(got.surplus, surplus, label + ', Surplus counts the payment once');
  same(note.surplus <= 1000 - 150 && got.surplus <= note.surplus, true, label + ', Surplus not above the noted one');
  same(got.weekly !== null && got.permission !== null && got.weekly <= note.weekly && got.permission <= note.permission, true, label + ', a permission prints, not above the noted one');
}

console.log('2. Nothing names one card: today\'s money stays blank, and Surplus counts the payment once');
for (const [label, rows, surplus, bare] of [
  ['no name', [paid(60, PLAIN)], 765], ['60 to MBNA beside 30 without a name', [paid(60, MBNA), paid(30, PLAIN)], 760],
  ['a payee with both cards', [paid(60, 'MBNA PAYMENT CAN TIRE MC')], 765], ['the two names the other way round', [paid(60, 'CAN TIRE MC MBNA PAYMENT')], 765],
  ['MBNA typed over the bank\'s C/C text', [paid(60, MBNA, { original_name: PLAIN })], 765], ['MBNA typed over a bank text that names no card', [paid(60, 'MBNA', { original_name: 'OTHER PAYMENT' })], 765],
  ['Canadian Tire typed over it', [paid(60, TIRE, { original_name: 'OTHER PAYMENT' })], 765], ['a bank text with both cards, one of them typed', [paid(60, MBNA, { original_name: 'CAN TIRE MC MBNA PAYMENT' })], 765],
  ['both cards typed, no bank text', [paid(60, 'MBNA PAYMENT CAN TIRE MC', { original_name: null })], 765],
  ['payee MBNA, note Triangle', [noted(60, MBNA, 'Triangle Mastercard')], 765], ['payee MBNA, a note with a card nobody knows', [noted(60, MBNA, 'Invented card')], 765],
  ['a card the plan does not have', [paid(60, TIRE)], undefined, true]]) {
  const got = read(rows, bare);
  same(got.now, null, label + ', available now');
  same(got.weekly === null && got.permission === null, true, label + ', no permission');
  if (surplus !== undefined) same(got.surplus, surplus, label + ', Surplus');
}
console.log('3. One named payment does not name another');
{
  // Weekly pays the Travel Visa 205 without a note (the card shows the receipt), and Bills pays MBNA 60 by its payee: the 205 still has no name (D270).
  const w = world([['card', 80, null, 'purchase'], ['bills', 205, null, 'cash', { payee: 'AB123 TFR-TO 0000', original_name: 'AB123 TFR-TO 0000', category_name: 'Transfer' }],
    ['weekly', -205, null, 'cash', { payee: 'AB123 TFR-FR 0000', original_name: 'AB123 TFR-FR 0000', category_name: 'Transfer' }],
    ['weekly', 205, null, 'cash'], ['card', -205, null, 'credit'], paid(60, MBNA)], { twoCards: true, payDownOnly: ['mbna'] });
  const got = run(w);
  same(got.period.stackSummary.credit.unconfirmedPayments.length, 2, 'two payments without a note');
  same(got.period.fromTodayFunding.status, 'ready', 'nothing else withholds');
  same(got.period.fromTodayFunding.availableNow, null, 'available now');
}
console.log(`\nAll payee-named card payment checks passed (${checks}).`);
