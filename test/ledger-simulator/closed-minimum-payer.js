'use strict';
// TL D104/D107 (F3; rule 3.7 and amendment 3.8). A closed pay period gave a card minimum back whenever an account other than
// Bills paid it, also when that cash was the period's own income (everyday chequing), so the close saved a Surplus too high by
// the minimum. Only Savings gives it back in full; any other payer gives back just what the same card's purchases of the period
// deduct as well. The Bills account is such a payer too: a finished period takes the larger of the purchases and the minimum, never
// both (3.8), and what was paid beyond that larger one counts as well (3.11). Hand values: income 1,400 less max(purchases on the card, minimum 60), less other spending. Invented data only.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const History = require('../../scripts/private-period-history'), Pg = require('../../scripts/private-period-history-postgres');

const CLOSED = '2026-10-09', NEXT = '2026-10-23', AT = '2026-10-23T07:01:00Z';
const CARDS = { travelvisa: 9101, cashback: 9102 };
const lm = row => H.lm(CARDS[row.account] ? { ...row, account: 'none', providerAccountId: CARDS[row.account] } : row);

function savedSurplus(rows, cards = ['travelvisa']) {
  const w = H.baseWorld(NEXT);
  w.debts = cards.map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving', secured: false, balance: 500, pending: 0,
    rate: .2, limit: 5000, evidenceDate: NEXT, statementCloseDay: 9 }));
  for (const id of cards) w.accounts.push({ id, providerId: CARDS[id], role: 'revolving-credit', collection: 'debts',
    label: 'Invented card ' + id, value: 500, held: true, raw: { credit_limit: 5000 } });
  w.obligations = [{ id: 'invented-min', label: 'Invented minimum', debtId: 'travelvisa', effect: 'payment', frequency: 'once',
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

const paid = (account, amount = 60) => [
  { account, amount, date: '2026-10-13', category: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' },
  { account: 'travelvisa', amount: -amount, date: '2026-10-13', category: 'Transfer', payee: 'PAYMENT - THANK YOU' }];
const buy = (amount, account = 'travelvisa') => ({ account, amount, date: '2026-10-12', category: 'Groceries', payee: 'Invented grocer' });

function proveClosedMinimumPayer() {
  const everyday = 'chequing-b', bills = 'chequing-a', on = (date, row) => ({ ...row, date });
  for (const [name, rows, hand, cards] of [
    ['everyday chequing paid it: the income is spent', paid(everyday), 1340],
    ['Bills paid it', paid('chequing-a'), 1340],
    ['Savings paid it: given back', paid('savings'), 1400],
    ['100 bought on the card covers the 60', [buy(100), ...paid(everyday)], 1300],
    ['30 bought on the card covers 30 of it', [buy(30), ...paid(everyday)], 1340],
    ['100 bought on another card covers none of it', [buy(100, 'cashback'), ...paid(everyday)], 1240, ['travelvisa', 'cashback']],
    ['a refunded purchase covers none of it', [buy(100), { ...buy(-100), date: '2026-10-16' }, ...paid(everyday)], 1340],
    ['Bills paid the 60, 100 bought', [buy(100), ...paid(bills)], 1300],
    ['Bills paid the 60, 100 bought after it', [on('2026-10-18', buy(100)), ...paid(bills)], 1300],
    ['Bills paid the 60, 30 bought', [buy(30), ...paid(bills)], 1340],
    ['Bills paid the 60, two purchases of 40', [buy(40), on('2026-10-14', buy(40)), ...paid(bills)], 1320],
    ['Bills paid the 60 as 25 and 35, 100 bought', [buy(100), ...paid(bills, 25), ...paid(bills, 35).map(row => on('2026-10-15', row))], 1300],
    ['Bills paid 160, 100 bought', [buy(100), ...paid(bills, 160)], 1240],
    ['Bills paid 130, 100 bought', [buy(100), ...paid(bills, 130)], 1270],
    ['Bills paid 80, 100 bought', [buy(100), ...paid(bills, 80)], 1300],
    ['Bills paid 130 and no note names the card, 100 bought', [buy(100), ...paid(bills, 130).map(({ notes, ...row }) => row)], 1270],
    ['Bills paid the 60 and 90 more, 100 bought', [buy(100), ...paid(bills), ...paid(bills, 90).map(row => on('2026-10-15', row))], 1250],
    ['Bills paid the 60, 100 bought on another card', [buy(100, 'cashback'), ...paid(bills)], 1240, ['travelvisa', 'cashback']],
    ['Bills paid the 60, 100 bought and refunded', [buy(100), on('2026-10-16', buy(-100)), ...paid(bills)], 1340],
  ]) assert.equal(savedSurplus(rows, cards), hand, name);
}

module.exports = { proveClosedMinimumPayer };
if (require.main === module) { proveClosedMinimumPayer(); console.log('PASS closed minimum payer'); }
