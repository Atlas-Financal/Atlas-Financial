'use strict';

const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const { build } = require('./habits');
const { observation } = require('./replay');

async function proveExternalTransferMinimum() {
  // #1702: one invented Bills debit exactly equals a scheduled card
  // minimum, but the economic journal has no card-side receipt.
  const seed = 73;
  const day = 3;
  const outside = build(seed, 'near-minimum', day);
  assert.deepEqual(outside.entries.map(({ key, cents }) => [key, cents]), [['bills', 3437]]);
  const [debit] = outside.entries;

  const read = async (fields) => {
    const event = { ...outside, rows: outside.rows.map(row => ({ ...row, ...fields })) };
    const reading = await observation(seed, day, [event]);
    assert.ok(reading.qualified);
    const { data } = reading;
    const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data),
      Forecast.budgetRecommendInputs(data, { periods: [], settlementEvidence: null }));
    const period = advice.payPeriodViews.find(view => view.role === 'active');
    const card = period.stackSummary.credit.lines.find(line => line.id === 'travelvisa');
    assert.equal(card.minimum.amount, debit.cents / 100);
    return card;
  };

  for (const evidence of [
    { payee: 'INTERAC E-TRANSFER SENT' },
    { payee: 'SEND E-TFR ***invented' },
    { payee: 'SEND E-TFR FEE' },
    { notes: 'Invented reimbursement' },
    { payee: 'ZZ123 TFR-TO C/C', raw: { original_name: 'INTERAC E-TRANSFER SENT' } },
  ]) {
    const card = await read(evidence);
    assert.equal(card.paidBack.amount, 0, 'external e-transfer cannot pay the minimum by amount alone');
    assert.equal(card.minimumCovered.value, false);
    assert.ok(!card.paidBack.reasons.includes('card-payment-inferred-by-minimum'));
  }

  const noted = await read({ notes: 'card payment: Travel Visa' });
  assert.equal(noted.paidBack.amount, debit.cents / 100, 'the exact note still names the card');
  assert.equal(noted.minimumCovered.value, true);
  assert.equal(noted.paidBack.trust, 'calculated');

  // A displayed payee alone cannot veto a qualifying bank descriptor.
  const ordinary = await read({ payee: 'INTERAC E-TRANSFER SENT', raw: { original_name: 'ZZ123 TFR-TO C/C' } });
  // Amendment 3.1-3: amount or date alone proves no destination; 3.3 item 4: no minimum marked paid
  // from unidentified evidence; TL D5: L15 stands over OD-044. A card-descriptor debit that equals the minimum is therefore
  // an unassigned card payment, not this card's payment (3.1-3, 3.3). The positive control is the
  // noted case above.
  assert.equal(ordinary.paidBack.amount, 0, 'a debit equal to the minimum is not matched to the card by amount');
  assert.equal(ordinary.minimumCovered.value, false);
  assert.ok(!ordinary.paidBack.reasons.includes('card-payment-inferred-by-minimum'));
  assert.equal(ordinary.paidBack.trust, 'estimated');
}

module.exports = { proveExternalTransferMinimum };
