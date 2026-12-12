'use strict';

const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const { world, date } = require('./household');
const { observation } = require('./replay');

const SEED = 73, DAY = 3;
const MINIMUM = 20;

async function creditFor(payer, amount, { receipt = false, note } = {}) {
  const cents = amount * 100;
  const debit = { id: 771001, key: payer, cents, payee: 'ZZ123 TFR-TO C/C', notes: note };
  const landing = { id: 771002, key: 'card', cents: -cents, payee: 'PAYMENT - THANK YOU' };
  const rows = (receipt ? [debit, landing] : [debit]).map(row =>
    ({ ...row, when: DAY, sync: DAY, label: 'Payment, Transfer' }));
  const event = { start: DAY, rows, entries: rows.map(({ id, key, cents }) => ({ id, key, cents, day: DAY })) };
  const input = world(SEED, DAY, [event]);
  input.data.plan.obligations.find(o => o.id === 'sim-card-minimum').amount = MINIMUM;
  const { data, qualified } = await observation(SEED, DAY, [event], undefined, input);
  assert.ok(qualified, 'the invented reading qualifies');
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data));
  const credit = advice.payPeriodViews.find(view => view.role === 'active').stackSummary.credit;
  const card = credit.lines.find(line => line.id === 'travelvisa');
  assert.equal(card.minimum.amount, MINIMUM);
  return {
    paid: card.paidBack.amount, covered: card.minimumCovered.value, trust: card.paidBack.trust,
    unassigned: credit.unconfirmedPayments.map(({ date, amount }) => ({ date, amount })),
  };
}

async function proveCardPaymentSource() {
  // An unnoted Weekly debit cannot take either OD-044 inference route.
  // Bills may use an independently qualified posting, never the amount alone.
  for (const [amount, receipt, trust] of [[20, false, 'estimated'], [75, true, 'calculated']]) {
    const fromOther = await creditFor('weekly', amount, { receipt });
    assert.deepEqual([fromOther.paid, fromOther.covered, fromOther.unassigned],
      [0, false, [{ date: date(DAY), amount }]], 'unassigned debit from Weekly, receipt=' + receipt);
    assert.deepEqual(await creditFor('bills', amount, { receipt }), {
      paid: receipt ? amount : 0, covered: receipt, trust,
      unassigned: receipt ? [] : [{ date: date(DAY), amount }],
    }, 'Bills is eligible, receipt=' + receipt);
  }
  assert.deepEqual(await creditFor('weekly', MINIMUM, { note: 'card payment: Travel Visa' }), {
    paid: MINIMUM, covered: true, trust: 'calculated', unassigned: [],
  }, 'a note naming the card still wins from Weekly');
}

module.exports = { proveCardPaymentSource };
