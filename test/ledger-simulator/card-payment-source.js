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
  // An unnoted Weekly debit cannot take either OD-044 inference route, and the amount-only (expected minimum) route is retired for
  // every account: No destination is inferred from amount or date alone (3.1-3; TL D5: L15 over
  // OD-044). A Bills debit with no card-side payment is unassigned like the Weekly one. A Bills debit with the card's own POSTED
  // payment credit is still a real posted payment (TL D21/FL-C2, accepted Dec 20: the real posted bank payment, 80). Paid back is a
  // dash (null), not a zero, where an unidentified card-side credit sits beside a debit that does not count (zero only when
  // verified, 3.1-1; TL D21 (d) the dash is accepted).
  for (const [amount, receipt] of [[20, false], [75, true]]) {
    const fromOther = await creditFor('weekly', amount, { receipt });
    assert.deepEqual([fromOther.paid, fromOther.covered, fromOther.unassigned],
      [receipt ? null : 0, false, [{ date: date(DAY), amount }]], 'unassigned debit from Weekly, receipt=' + receipt);
    assert.deepEqual(await creditFor('bills', amount, { receipt }), receipt ? {
      paid: amount, covered: true, trust: 'calculated', unassigned: [],
    } : {
      paid: 0, covered: false, trust: 'estimated', unassigned: [{ date: date(DAY), amount }],
    }, 'Bills: eligible only with a posted card-side payment, receipt=' + receipt);
  }
  assert.deepEqual(await creditFor('weekly', MINIMUM, { note: 'card payment: Travel Visa' }), {
    paid: MINIMUM, covered: true, trust: 'calculated', unassigned: [],
  }, 'a note naming the card still wins from Weekly');
}

module.exports = { proveCardPaymentSource };
