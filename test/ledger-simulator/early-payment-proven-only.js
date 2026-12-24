'use strict';
// Amendments 3.2, 3.3 and 3.11: which early payments pay a card's next minimum. The world is that of many-card-payments.js.
const assert = require('node:assert/strict');
const { pay, buy, surplus, capture } = require('./many-card-payments');
const by = ' (by amount)';

// The card's minimum is due in the NEXT period and Bills pays the card already now. What left Bills comes off this period once. Only a
// payment proven to be this card's (a definite note, or a receipt of its own) pays that next minimum early; one noted "(by amount)" without
// a receipt stays reserved until confirmed (Amendment 3.2), so the minimum is held again. By hand: this period 840 less what left Bills,
// its close 1,240 less the same, the next period 1,000 less the part of the minimum no proven payment met.
// While a receipt is still pending the everyday card stores no close, as before.
const earlyShapes = (card, payDown) => { const p = (amount, day, more) => pay(card, amount, day, more), none = { late: null }, guess = { by, late: null };
  const waiting = { account: card, amount: -60, date: '2026-10-14', category: 'Transfer', payee: 'PAYMENT - THANK YOU', pending: true };
  return [
    ['60, its note definite, no receipt', p(60, 14, none), 780, 1180, 1000],
    ['60 by amount with its receipt', p(60, 14, { by }), 780, 1180, 1000],
    ['60 by amount, no receipt', p(60, 14, guess), 780, 1180, 940],
    ['60 by amount, the receipt pending', [...p(60, 14, guess), waiting], 780, payDown ? 1180 : undefined, 940],
    ['60 and 60 by amount, one receipt', [...p(60, 14, none), ...p(60, 14, { by })], 720, 1120, 1000],
    ['60 by amount and 60, one receipt, a minimum of 100', [...p(60, 14, { by }), ...p(60, 14, none)], 720, 1120, 960, 100],
    ['20, a part of it, its note definite', p(20, 14, none), 820, 1220, 960],
    ['20 by amount, no receipt', p(20, 14, guess), 820, 1220, 940],
    ['100, more than the minimum', p(100, 14, none), 740, 1140, 1000],
    ['100 by amount, no receipt', p(100, 14, guess), 740, 1140, 940],
    ['40 and then 100 by amount without a receipt', [...p(40, 13), ...p(100, 19, guess)], 700, 1100, 980],
    ['100 by amount without a receipt and then 40', [...p(100, 13, guess), ...p(40, 19)], 700, 1100, 980],
  ]; };
// Purchases of 100 first take what is proven; what is left above them is the guess, whichever of the two left Bills first.
const earlyBought = card => { const p = (amount, day, more) => pay(card, amount, day, more), guess = { by, late: null }; return [
  ['100 bought, 60 by amount without a receipt, then 100', [buy(card, 100, 12), ...p(60, 14, guess), ...p(100, 19)], 780, 1080, 940],
  ['100 bought, 100 paid, then 60 by amount without a receipt', [buy(card, 100, 12), ...p(100, 14), ...p(60, 19, guess)], 780, 1080, 940],
  ['100 bought, 60 and then 100 paid', [buy(card, 100, 12), ...p(60, 14), ...p(100, 19)], 780, 1080, 1000],
]; };
async function proveOnlyProvenPaymentsMeetTheNextMinimum() {
  const card = 'travelvisa';
  for (const payDown of [false, true]) for (const [name, rows, hand, close, next, minimum = 60] of [...earlyShapes(card, payDown), ...(payDown ? [] : earlyBought(card))]) {
    const world = { card, payDown, minimum, due: '2026-10-30' }, text = `${payDown ? 'pay-down' : 'everyday'}, the next minimum: ${name}`;
    const saved = capture(rows, world);
    for (const reverse of [false, true]) assert.deepEqual([await surplus(rows, '2026-10-22', { ...world, reverse }), saved.content.publication.closeStackSurplus?.amount,
      await surplus(rows, '2026-10-28', { ...world, reverse }, [saved])], [hand, close, next], text);
  }
}

module.exports = { proveOnlyProvenPaymentsMeetTheNextMinimum };
if (require.main === module) proveOnlyProvenPaymentsMeetTheNextMinimum().then(() => console.log('PASS only proven payments meet the next minimum'))
  .catch(error => { console.error(error); process.exitCode = 1; });
