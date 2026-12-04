'use strict';

const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const { world } = require('./household');
const { observation, publish } = require('./replay');

// #1872 / OD-056. The economic journal books only the eventual Bills debit.
// The ledger's own note names the destination. No issuer receipt is present.
const SEED = 73, START = 3, AMOUNT = 20;
const debit = { key: 'bills', cents: AMOUNT * 100, label: 'Payment, Transfer',
  payee: 'ZZ123 TFR-TO C/C', notes: 'card payment: Travel Visa' };
const pending = { ...debit, id: 771001, when: START, sync: START, pending: true,
  raw: { plaid_metadata: { transaction_id: 'invented-card-authorization' } } };
const posted = { ...debit, id: 771002, when: START + 1, sync: START + 1,
  raw: { plaid_metadata: { transaction_id: 'invented-card-posting', pending_transaction_id: 'invented-card-authorization' } } };

async function read(day, rows, previous) {
  const entries = rows.includes(posted) ? [{ id: posted.id, key: posted.key, cents: posted.cents, day: posted.when }] : [];
  const events = [{ start: START, rows, entries }];
  const input = world(SEED, day, events);
  input.data.plan.obligations.find(row => row.id === 'sim-card-minimum').amount = AMOUNT;
  const result = publish(await observation(SEED, day, events, undefined, input), previous);
  assert.ok(result.view.qualified && !result.view.retained);
  const { data } = result.raw;
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data));
  const credit = advice.payPeriodViews.find(view => view.role === 'active').stackSummary.credit;
  const card = credit.lines.find(line => line.id === 'travelvisa');
  assert.equal(card.minimum.amount, AMOUNT);
  return { ...result, card };
}

async function proveNotedPendingCardPayment() {
  const scheduled = await read(START, [pending]);
  const completed = await read(START + 1, [posted]);
  const replaced = await read(START + 1, [pending, posted], scheduled.raw);
  const withdrawn = await read(START + 1, [], scheduled.raw);
  for (const [label, result, paid, covered, trust] of [
    ['posted', completed, AMOUNT, true, 'calculated'],
    ['native posted replacement', replaced, AMOUNT, true, 'calculated'],
    ['withdrawn before posting', withdrawn, 0, false, 'estimated'],
    // OD-088: a pending payment counts in Paid back and does not cover the minimum.
    ['pending with the exact card note', scheduled, AMOUNT, false, 'estimated'],
  ]) {
    assert.equal(result.view.amounts.cardPaid, paid * 100, label + ': simulator Budget Paid back');
    assert.equal(result.card.minimumCovered.value, covered, label + ': minimum coverage');
    assert.equal(result.card.paidBack.trust, trust, label + ': paying-side evidence strength');
  }
}

module.exports = { proveNotedPendingCardPayment };
