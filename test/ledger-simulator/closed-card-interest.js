'use strict';
// TL D125 (F6; amendment 3.8). A closed pay period gave the card's interest back: the current period deducts it, the saved close did
// not. Hand values: income 1,400 less, per card, the larger of purchases plus interest and the minimum 60. Never a flat interest
// amount: a minimum above it already contains it. Invented data only.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const History = require('../../scripts/private-period-history'), Pg = require('../../scripts/private-period-history-postgres');

const CLOSED = '2026-10-09', NEXT = '2026-10-23', AT = '2026-10-23T07:01:00Z';
const CARDS = { travelvisa: 9101, cashback: 9102 };
const lm = row => H.lm(CARDS[row.account] ? { ...row, account: 'none', providerAccountId: CARDS[row.account] } : row);

function savedSurplus(rows, cards = ['travelvisa'], minimum = true) {
  const w = H.baseWorld(NEXT);
  w.debts = cards.map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving', secured: false, balance: 500, pending: 0,
    rate: .2, limit: 5000, evidenceDate: NEXT, statementCloseDay: 9 }));
  for (const id of cards) w.accounts.push({ id, providerId: CARDS[id], role: 'revolving-credit', collection: 'debts',
    label: 'Invented card ' + id, value: 500, held: true, raw: { credit_limit: 5000 } });
  if (minimum) w.obligations = [{ id: 'invented-min', label: 'Invented minimum', debtId: 'travelvisa', effect: 'payment', frequency: 'once',
    date: '2026-10-13', amount: 60, payingAccount: 'chequing-a', confidence: 'confirmed' }];
  w.transactions = [CLOSED, NEXT].map(date => lm({ date, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }))
    .concat(rows.map(lm));
  w.planPatch = p => { p.opening.priorAsOf = NEXT; p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    ...require('../fixtures/card-coverage-opening')(CLOSED) }; };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = AT;
  for (const account of payload.plaid_accounts) account.balance_last_update = AT;
  const input = { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
  return Pg.project(History.captureClosing(input, { now: () => new Date(AT) })).content.publication.closeStackSurplus.amount;
}

const paid = account => [
  { account, amount: 60, date: '2026-10-13', category: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' },
  { account: 'travelvisa', amount: -60, date: '2026-10-13', category: 'Transfer', payee: 'PAYMENT - THANK YOU' }];
const buy = amount => ({ account: 'travelvisa', amount, date: '2026-10-12', category: 'Groceries', payee: 'Invented grocer' });
const interest = (account = 'travelvisa') => ({ account, amount: 25, date: '2026-10-12', category: 'Uncategorised', payee: 'INTEREST CHARGES' });

function proveClosedCardInterest() {
  const bills = 'chequing-a', two = ['travelvisa', 'cashback'];
  for (const [name, rows, hand, minimum, cards] of [
    ['interest alone', [interest()], 1375, false],
    ['100 bought and interest', [buy(100), interest()], 1275, false],
    ['100 bought, no interest', [buy(100)], 1300, false],
    ['a paid minimum above the interest contains it', [interest(), ...paid(bills)], 1340, true],
    ['100 bought, interest, minimum paid', [buy(100), interest(), ...paid(bills)], 1275, true],
    ['50 bought and interest pass the minimum by 15', [buy(50), interest(), ...paid(bills)], 1325, true],
    ['everyday chequing paid the minimum', [interest(), ...paid('chequing-b')], 1340, true],
    ['each card on its own', [interest('cashback'), ...paid(bills)], 1315, true, two],
  ]) assert.equal(savedSurplus(rows, cards, minimum), hand, name);
}

module.exports = { proveClosedCardInterest };
if (require.main === module) { proveClosedCardInterest(); console.log('PASS closed card interest'); }
