'use strict';
/* A refund filed in a budget category makes the card's purchases cost Bills that much less, in the Budget and beside it.
 * The Budget takes the refund off its category, also when no ledger group ties it to one purchase. What Bills paid the card beyond its
 * purchases is measured from that same net amount, so the refund never raises Surplus (Amendments 3.8 and 3.11). By hand, bought G,
 * refund R in the same category, Bills paid B, minimum M, N = G - R:
 *   open pay period  1500 income - (the larger of 50 Budget and N) - (the larger of M, N and B, less N)
 *   saved close      1500 - (the larger of M, N and B)
 *
 * Invented world: see test-one-doubtful-card-payment.js. `node test/test-budget-refund-card-excess.js`
 */
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const { open, saved, pay, savings, buy } = require('./test-one-doubtful-card-payment');

const refund = (day, amount, category = 'Groceries') => [{ day, account: 'travelvisa', amount: -amount, category, payee: 'Invented market' }];
const G = buy(10, 80), none = { planned: 50, minimum: 0 }, due = minimum => ({ planned: 50, minimum });

function otherCard(w) {
  const second = 'cashback', bills = w.accounts.find(row => row.id === 'chequing-a');
  w.debts.push({ ...w.debts[0], id: second, label: 'Invented Cash Back Visa' });
  w.accounts.push({ ...w.accounts.find(row => row.id === 'travelvisa'), id: second, providerId: 9102, label: 'Invented Cash Back Visa', value: 500 });
  const row = (id, day, account, amount, category, payee, notes = null) => w.transactions.push(H.lm({ id, date: '2026-10-' + day, account, amount,
    providerAccountId: account === second ? 9102 : bills.providerId, category, payee, notes }));
  row(61001, 10, second, 50, 'Groceries', 'Invented market');
  row(61002, 12, second, -20, 'Groceries', 'Invented market');
  row(61003, 15, bills.id, 50, 'Transfer', 'AB124 TFR-TO C/C', 'card payment: TD Cash Back Visa');
  row(61004, 15, second, -50, 'Transfer', 'PAYMENT - THANK YOU');
  bills.value -= 50;
}

function proveBudgetRefund() {
  let checks = 0;
  for (const [name, rows, hand, closed, options = none] of [
    ['80 bought, 20 back, Bills paid 100', [G, refund(12, 20), pay(14, 100)], 1400, 1400],
    ['the refund after the payment', [G, refund(16, 20), pay(14, 100)], 1400, 1400],
    ['two refunds of 10', [G, refund(12, 10), refund(13, 10), pay(14, 100)], 1400, 1400],
    ['no refund', [G, pay(14, 100)], 1400, 1400],
    ['Bills paid the 80', [G, refund(12, 20), pay(14, 80)], 1420, 1420],
    ['Bills paid 70, more than the purchases cost', [G, refund(12, 20), pay(14, 70)], 1430, 1430],
    ['Bills paid the 60 left', [G, refund(12, 20), pay(14, 60)], 1440, 1440],
    ['Bills paid 40, less than that', [G, refund(12, 20), pay(14, 40)], 1440, 1440],
    ['all 80 back, Bills paid 100', [G, refund(12, 80), pay(14, 100)], 1350, 1400],
    ['the refund in a category without purchases', [G, refund(12, 20, 'Clothing'), pay(14, 100)], 1400, 1400],
    ['100 back for 80 bought, Bills paid 70', [G, refund(12, 100), pay(14, 70)], 1380, 1430],
    ['bought as 50 and 30', [buy(10, 50), buy(11, 30), refund(12, 20), pay(14, 100)], 1400, 1400],
    ['60 from Savings nobody named beside it', [G, refund(12, 20), savings(13), pay(14, 100)], 1400, 1400],
    // With a minimum on the card. The saved close keeps the low side there; only the open pay period is read.
    ['60 due, Bills paid 100', [G, refund(12, 20), pay(14, 100)], 1400, undefined, due(60)],
    ['60 due, Bills paid 70', [G, refund(12, 20), pay(14, 70)], 1430, undefined, due(60)],
    ['70 due, Bills paid 100', [G, refund(12, 20), pay(14, 100)], 1400, undefined, due(70)],
    ['80 due, Bills paid 100', [G, refund(12, 20), pay(14, 100)], 1400, undefined, due(80)],
    ['60 due, read by the issuer before Bills paid 100', [G, refund(12, 20), pay(14, 100)], 1400, undefined, { ...due(60), read: 12 }],
    // 50 bought and 20 back on another card, which Bills paid 50: 1500 - 110 Budget - 20 - 20, all 150 that left Bills, once.
    ['the refund on another card', [G, pay(14, 100)], 1350, undefined, { ...none, edit: otherCard }],
  ]) for (const [when, read, want] of [['open pay period', open, hand], ['saved close', saved, closed]]) {
    if (want === undefined) continue;
    if (global.show) { global.show(name + ', ' + when, () => read(rows, options), want); continue; }
    assert.equal(read(rows, options), want, name + ', ' + when);
    checks++;
  }
  console.log(checks + ' checks passed');
}
if (require.main === module) proveBudgetRefund();
module.exports = { proveBudgetRefund, refund };
