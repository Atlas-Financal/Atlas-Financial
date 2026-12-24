'use strict';
// TL D125 (H1; amendment 3.3(2)). A posted card payment with no note is taken off the Surplus once. While the card's receipt was
// still pending, Balance After Deductions had not taken it off and stood above the Surplus by the payment. Hand values are
// differences to the same invented household without the payment: both figures are lower by exactly the payment, once.
const assert = require('node:assert/strict');
const { loadWithInventedIdentity } = require('../lib/invented-identity');
const Forecast = require('../../public/forecast');
const { world } = require('./household');
const { observation, publish } = require('./replay');
const Live = require('../../scripts/live-plan');
const fixture = loadWithInventedIdentity('card-coverage-aggregate-world');
const { withSimulatorCardEvidence } = require('../lib/invented-card-evidence');

const SEED = 73, START = 3, AMOUNT = 105, MINIMUM = 25;
const debit = { id: 773001, key: 'bills', cents: AMOUNT * 100, label: 'Payment, Transfer', payee: 'ZZ123 TFR-TO C/C', when: START, sync: START };
const noted = { ...debit, notes: 'card payment: Travel Visa' };
const receipt = pending => ({ id: 773002, key: 'card', cents: -AMOUNT * 100, label: 'Credit Card Payment', payee: 'PAYMENT THANK YOU',
  when: START, sync: START, pending });
const cents = value => Math.round(value * 100);

async function read(...rows) {
  const entries = rows.filter(row => !row.pending).map(({ id, key, cents: amount, when }) => ({ id, key, cents: amount, day: when }));
  const events = [{ start: START, rows, entries }], input = world(SEED, START, events);
  input.data.plan.obligations.find(row => row.id === 'sim-card-minimum').amount = MINIMUM;
  const { data } = publish(await observation(SEED, START, events, undefined, input)).raw;
  const view = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data)).payPeriodViews.find(v => v.role === 'active');
  const terms = view.predictedEndingBalanceTerms;
  if (terms) assert.equal(terms.balanceAfterDeductions, view.balanceAfterDeductions, 'the terms carry the same figure');
  return { balance: cents(view.balanceAfterDeductions), surplus: cents(view.stackSummary.surplus.amount), trust: view.balanceAfterDeductionsTrust };
}

// A payment whose bank text names its card, with no note: 1,000 income, 150 Budget, a 25 minimum. It is that card's payment, so it stands
// inside the minimum, and only what is paid beyond the 25 comes off besides (Amendments 3.3(2), 3.8). A payment no text names comes off beside it.
const sent = (amount, extra) => ['bills', amount, null, 'cash', { payee: 'MBNA M/C', category_name: 'DEBT&PAYMENTS', ...extra }];
const bare = amount => ['bills', amount, null, 'cash', { payee: 'TFR-TO C/C' }];
const back = (amount, pending) => ['card', -amount, null, 'credit', { is_pending: pending }];
function named(...rows) {
  const x = fixture.world(rows, { card: 'mbna', payDownOnly: ['mbna', 'triangle'] }), { data } = Live.fromObservation(x);
  withSimulatorCardEvidence(data, Forecast);
  const view = Forecast.recommend(data.plan, x.asOf, Forecast.budgetRecommendInputs(data, { periods: [], settlementEvidence: null }))
    .payPeriodViews.find(v => v.role === 'active');
  assert.equal(view.predictedEndingBalanceTerms.balanceAfterDeductions, view.balanceAfterDeductions, 'the terms carry the same figure');
  return [view.balanceAfterDeductions, view.stackSummary.surplus.amount];
}

function proveNamedPayments() {
  // By hand: 1,000 - 150 = 850, less the larger of the 25 and what Bills paid this card (3.8), each payment once (3.3(2), 3.11).
  for (const [name, hand, ...rows] of [
    ['no payment', 825], // 850 - 25
    ['60, above the minimum', 790, sent(60)], // 850 - 60: the 25 is in it (3.8), the 35 beyond comes off once (3.11)
    ['60, receipt pending', 790, sent(60), back(60, true)], // 850 - 60: the receipt is the same money (3.3(2))
    ['25, the minimum', 825, sent(25)], // 850 - 25: the payment is the minimum (3.8)
    ['10, below it', 825, sent(10)], // 850 - 10 - the 15 still owing (3.8)
    ['60 and 40', 750, sent(60), sent(40)], // 850 - 100: the 25 is in it (3.8), the 75 beyond comes off once (3.11)
    ['105 with no card named, receipt pending', 720, bare(105), back(105, true)]]) { // 850 - 25 - 105: no card is known for it, so it comes off beside the 25 (3.3(2))
    assert.deepEqual(named(...rows), [hand, hand], name + ': both figures take each payment off once');
  }
  assert.equal(named(sent(60), back(60, false))[0], 790, '60, receipt posted: identified, it pays the 25 minimum');
  // 1,000 - 150 - 100 - 60: what the noted payment paid beyond the minimum is not the other payment's.
  assert.equal(named(sent(100, { notes: 'card payment: MBNA' }), bare(60), back(60, true))[0], 690, 'a noted payment beside an unidentified one');
}

async function proveBalancePendingReceiptPayment() {
  proveNamedPayments();
  const none = await read();
  assert.equal(none.balance, none.surplus, 'without the payment both figures agree');
  for (const [name, rows] of [['receipt absent', [debit]], ['receipt pending', [debit, receipt(true)]]]) {
    const now = await read(...rows);
    assert.equal(now.surplus, none.surplus - AMOUNT * 100, name + ': the Surplus takes the payment off once');
    assert.equal(now.balance, none.balance - AMOUNT * 100, name + ': Balance After Deductions takes the payment off once');
    assert.equal(now.trust, 'estimated', name + ': never stronger than estimated');
  }
  assert.deepEqual(await read(debit, receipt(false)), await read(noted, receipt(false)), 'receipt posted: the payment is identified and no longer taken off');
  assert.deepEqual(await read(noted, receipt(true)), await read(noted), 'a payment its note names is not taken off here');
}

module.exports = { proveBalancePendingReceiptPayment };
if (require.main === module) proveBalancePendingReceiptPayment().then(() => console.log('PASS balance pending receipt payment'))
  .catch(error => { console.error(error); process.exitCode = 1; });
