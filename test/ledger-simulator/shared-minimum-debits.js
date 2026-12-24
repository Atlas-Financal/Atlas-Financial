'use strict';

const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const { build } = require('./habits');
const { world } = require('./household');
const { observation } = require('./replay');

// #1831 (OD-044, #821 7174658128): "two candidate debits for one ... expected amount count toward nothing". On the
// invented simulator household (seed 73, day 3) the Travel card's minimum is 34.37; the cashback card's is moved to
// 35.87 here. Tolerance is the larger of $1 and 1% (hand-derived): Travel takes 33.37-35.37, cashback 34.87-36.87.
// A Bills debit of 35.12 fits both; one of 33.62 or 34.12 fits only Travel. None carries a note or a card receipt.
//   * 35.12 + 33.62: both compete for the Travel minimum, so neither counts (main counted 33.62 toward Travel);
//   * 33.62 + 34.12: two debits for the Travel minimum: neither (control);
//   * 33.62 alone: counted toward Travel, estimated (control).
// Read through the published Credit lines of the active period. Invented household only.
const SEED = 73, DAY = 3;
const CARD_PAYMENT = { payee: 'ZZ123 TFR-TO C/C', raw: { original_name: 'ZZ123 TFR-TO C/C' } };

async function credit(centsList, extra = {}) {
  const base = build(SEED, 'near-minimum', DAY);
  const [row] = base.rows;
  const rows = centsList.map((cents, i) => ({ ...row, ...CARD_PAYMENT, ...extra, id: row.id + i, cents }));
  const event = { ...base, rows, entries: rows.map(r => ({ id: r.id, key: r.key, cents: r.cents, day: DAY })) };
  const input = world(SEED, DAY, [event]);
  input.data.plan.obligations.find(o => o.id === 'sim-second-minimum').amount = 35.87;
  const reading = await observation(SEED, DAY, [event], undefined, input);
  assert.ok(reading.qualified, 'the invented reading qualifies');
  const { data } = reading;
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data),
    Forecast.budgetRecommendInputs(data, { periods: [], settlementEvidence: null }));
  const lines = advice.payPeriodViews.find(view => view.role === 'active').stackSummary.credit.lines;
  const line = id => lines.find(l => l.id === id);
  return { travel: line('travelvisa'), cashback: line('cashback') };
}

async function proveSharedMinimumDebits() {
  const overlap = await credit([3512, 3362]);
  assert.equal(overlap.travel.minimum.amount, 34.37, 'the Travel minimum');
  assert.equal(overlap.travel.paidBack.amount, 0, '#1831: 33.62 competes with 35.12 for Travel: neither counts');
  assert.equal(overlap.cashback.paidBack.amount, 0, '35.12 fits both minimums: it counts toward neither');
  assert.ok(!overlap.travel.paidBack.reasons.includes('card-payment-inferred-by-minimum'));

  const bothTravel = await credit([3362, 3412]);
  assert.equal(bothTravel.travel.paidBack.amount, 0, 'control: two debits for the Travel minimum: neither');

  const alone = await credit([3362]);
  // OD-044's expected-amount route is retired (Amendment 3.1-3: amount or date
  // alone proves no destination; 3.3: no minimum marked paid from unidentified evidence; TL D5): 33.62 alone is an unassigned card payment.
  assert.equal(alone.travel.paidBack.amount, 0, '33.62 alone is not matched to Travel by amount');
  assert.ok(!alone.travel.paidBack.reasons.includes('card-payment-inferred-by-minimum'));
  assert.equal(alone.travel.paidBack.trust, 'estimated', 'no stronger than estimated');
  // Positive control: the same debit with a note naming the card counts (a note wins).
  const noted = await credit([3362], { notes: 'card payment: Travel Visa' });
  assert.equal(noted.travel.paidBack.amount, 33.62, 'control: a note naming the card counts it');
  assert.equal(noted.travel.paidBack.trust, 'calculated');
}

module.exports = { proveSharedMinimumDebits };
