'use strict';

const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const { account, providerId } = require('./household');
const { observation } = require('./replay');

async function proveOlderCardPaymentTotal() {
  const seed = 73, day = 3;
  // One payment of 19 reaches the card with an older balance. Its mirror
  // records the same movement on the issuer's ledger.
  const payer = { id: 771001, key: 'bills', cents: 1900, payee: 'ZZ123 TFR-TO C/C',
    notes: 'card payment: TD Cash Back Visa' };
  const issuer = { id: 771002, key: 'second', cents: -1900, payee: 'PAYMENT - THANK YOU' };
  const rows = [payer, issuer].map(row => ({ ...row, when: day, sync: day, label: 'Payment, Transfer' }));
  const events = [{ start: day, rows, entries: rows.map(({ id, key, cents }) => ({ id, key, cents, day })),
    configure(w) {
      // Give only the other card a minimum. Remove the simulator's small
      // default opening purchase from the paid card and its balance.
      w.obligations = [{ ...w.obligations.find(row => row.debtId === account.card), amount: 25 }];
      const charge = w.transactions.find(tx => tx.plaid_account_id === providerId('second') && Number(tx.amount) > 0);
      w.accounts.find(a => a.id === account.second).value -= Number(charge.amount);
      w.transactions = w.transactions.filter(tx => tx !== charge);
    } }];
  const reading = await observation(seed, day, events);
  assert.ok(reading.qualified);
  const { data } = reading;
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data));
  const credit = advice.payPeriodViews.find(view => view.role === 'active').stackSummary.credit;
  const due = credit.lines.find(line => line.id === account.card);
  const paid = credit.lines.find(line => line.id === account.second);
  assert.deepEqual([due.paidBack.amount, due.target.amount], [0, 25]);
  assert.deepEqual([paid.paidBack.amount, paid.target.amount], [19, 0]);
  assert.equal(paid.transactions.filter(row => row.payment && row.amount === -19).length, 1,
    'the issuer shows one receipt for the payment');
  assert.equal(credit.totals.target.amount, 25);
  assert.equal(credit.totals.targetCovered.value, false, 'the other card still needs its minimum');
  assert.equal(credit.totals.paidBack.amount, 0,
    'Credit header totals cover open-target cards only, excluding the zero-target card paid toward an older balance');
}

module.exports = { proveOlderCardPaymentTotal };
