'use strict';
// TL ruling 2026-12-21 (F3 in the current period; rule 3.7 and amendment 3.8). With bank sync evidence on the accounts, as in
// ordinary use, a card minimum paid from everyday chequing was released like one paid from Savings, so Surplus read too high by
// it. Hand values: income 1,400, Budget allowance 400 (never passed here), minimum 60; one card deducts max(its purchases, its
// minimum), and purchases already in the Budget are not deducted twice; only cash from Savings takes the minimum off.
// Invented data only.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');

const OPENED = '2026-10-09', TODAY = '2026-10-14', CARD = { id: 'travelvisa', providerId: 9101 };
const lm = row => H.lm(row.account === CARD.id ? { ...row, account: 'none', providerAccountId: CARD.providerId } : row);

async function surplus(rows) {
  const w = H.baseWorld(TODAY), label = 'Invented card';
  w.debts = [{ id: CARD.id, label, structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: .2, limit: 5000,
    evidenceDate: TODAY, statementCloseDay: 9 }];
  w.accounts.push({ ...CARD, role: 'revolving-credit', collection: 'debts', label, value: 500, held: true, raw: { credit_limit: 5000 } });
  for (const account of w.accounts) account.raw = { ...account.raw, status: 'active', plaid_last_successful_update: TODAY + 'T12:00:00.000Z' };
  w.obligations = [{ id: 'invented-min', label: 'Invented minimum', debtId: CARD.id, effect: 'payment', frequency: 'once',
    date: '2026-10-13', amount: 60, payingAccount: 'chequing-a', confidence: 'confirmed' }];
  w.transactions = [{ date: OPENED, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }, ...rows].map(lm);
  w.planPatch = p => { p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    ...require('../fixtures/card-coverage-opening')(OPENED) }; };
  const { data, error } = H.dataOf(w);
  assert.ifError(error);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  return page.context().recommendation.payPeriodViews.find(view => view.role === 'active').stackSummary.surplus.amount;
}

const paid = (account, amount = 60) => [
  { account, amount, date: '2026-10-13', category: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' },
  { account: CARD.id, amount: -amount, date: '2026-10-13', category: 'Transfer', payee: 'PAYMENT - THANK YOU' }];
const buy = amount => ({ account: CARD.id, amount, date: '2026-10-12', category: 'Groceries', payee: 'Invented grocer' });

async function proveCurrentMinimumPayer() {
  const everyday = 'chequing-b';
  for (const [name, rows, hand] of [
    ['not paid yet', [], 940],
    ['Bills paid it', paid('chequing-a'), 940],
    ['everyday chequing paid it: still the income', paid(everyday), 940],
    ['everyday chequing paid 40 of it', paid(everyday, 40), 940],
    ['Savings paid it: released', paid('savings'), 1000],
    ['100 bought on the card covers the 60', [buy(100), ...paid(everyday)], 1000],
    ['30 bought on the card covers 30 of it', [buy(30), ...paid(everyday)], 970],
    ['30 bought, Savings paid the minimum', [buy(30), ...paid('savings')], 1000],
  ]) assert.equal(await surplus(rows), hand, name);
}

module.exports = { proveCurrentMinimumPayer };
if (require.main === module) proveCurrentMinimumPayer().then(() => console.log('PASS current minimum payer'))
  .catch(error => { console.error(error); process.exitCode = 1; });
