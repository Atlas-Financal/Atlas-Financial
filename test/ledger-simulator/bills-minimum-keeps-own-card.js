'use strict';

const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const { account, world } = require('./household');
const { observation } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');

const SEED = 73, DAY = 5, MINIMUM = 47;
const debit = (id, cents, extra = {}) => ({ id, key: 'bills', when: 2, sync: 2,
  cents, label: 'Payment, Transfer', payee: 'AB123 TFR-TO C/C', ...extra });
const purchase = (key, id) => ({ id, key, when: 3, sync: 3,
  cents: 3100, label: 'Groceries', payee: 'Invented purchase' });
const receipt = (key, id, cents, extra = {}) => ({ id, key, when: 5, sync: 5,
  cents: -cents, label: 'Credit Card Payment', payee: 'CD456 TFR-FR C/C', ...extra });
const unknown = (key, id, cents = 3100) => receipt(key, id, cents, {
  label: 'Groceries', payee: 'Invented unexplained credit',
});
const ownPayment = debit(91101, 4700, { notes: 'card payment: Travel Visa' });
const unassigned = debit(91101, 4700);
const pairedPayment = debit(91104, 3100, { when: 4, sync: 4, payee: 'CD456 TFR-TO C/C' });

async function read(rows, twin = false) {
  const entries = rows.filter(row => !row.pending).map(({ id, key, cents, when }) => ({ id, key, cents, day: when }));
  const events = [{ start: 2, rows, entries }];
  const input = world(SEED, DAY, events);
  const own = input.data.plan.obligations.find(row => row.id === 'sim-card-minimum');
  own.amount = MINIMUM;
  if (twin) input.data.plan.obligations.push({ ...JSON.parse(JSON.stringify(own)), id: 'sim-second-minimum', debtId: account.second });
  const { data, qualified } = await observation(SEED, DAY, events, undefined, input);
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context().recommendation;
  const view = ctx.payPeriodViews.find(row => row.role === 'active');
  const bill = view.bills.find(row => row.id === 'sim-card-minimum');
  const line = view.stackSummary.credit.lines.find(row => row.id === account.card);
  assert.ok(qualified, 'the invented observation qualifies');
  // The recording DOM VM has no native structuredClone. Also exercise the
  // same recommendation under Node so cached publication copies need the proof.
  const opts = Forecast.budgetRecommendInputs(data, { periods: { monthly: [] } });
  const active = Forecast.recommend(data.plan, data.meta.asOf, opts).payPeriodViews.find(row => row.role === 'active');
  const cachedBill = active.bills.find(row => row.id === 'sim-card-minimum');
  assert.equal(cachedBill.remaining, bill.remaining, 'cached and uncached Bills reads agree');
  for (const row of [...ctx.cardPurchaseCoverage.payments, ...(ctx.cardPurchaseCoverage.toConfirm || [])]) {
    assert.equal(Object.hasOwn(row, 'cardId') || Object.hasOwn(row, 'accountId'), false, 'canonical lineage stays private');
  }
  return { bill, line, coverage: ctx.cardPurchaseCoverage };
}

async function proveBillsMinimumKeepsOwnCard() {
  const base = await read([ownPayment]);
  assert.equal(base.bill.remaining, 0, 'control: the unique posted debit covers this minimum');
  assert.equal(base.line.minimumCovered.value, true);
  const cases = [
    ['ordinary backfill', [ownPayment, purchase('second', 91103), pairedPayment, receipt('second', 91105, 3100)],
      coverage => assert.ok(coverage.payments.some(row => row.status === 'reconciled' && row.satisfiesMinimum === false && row.amount === 31))],
    ['purpose-unknown credit', [ownPayment, unknown('second', 91106)],
      coverage => assert.ok(coverage.toConfirm.some(row => row.basis === 'card-credit-purpose-unconfirmed' && row.amount === 31))],
  ];
  for (const [name, rows, check] of cases) {
    const other = await read(rows);
    check(other.coverage);
    assert.equal(JSON.stringify(other.line.paidBack), JSON.stringify(base.line.paidBack), name + ' leaves the proved paying-side amount and trust unchanged');
    assert.equal(JSON.stringify(other.line.minimumCovered), JSON.stringify(base.line.minimumCovered));
    assert.equal(other.bill.remaining, 0, name + ' on another card cannot restore the due amount');
  }
  const sameUnknown = await read([unassigned, unknown('card', 91106)]);
  assert.equal(sameUnknown.bill.remaining, 47, 'a purpose-unknown credit cannot assign an unnamed debit');
  const sameBoth = await read([unassigned, purchase('card', 91103), pairedPayment, receipt('card', 91105, 3100), unknown('card', 91106, 1300)]);
  assert.equal(sameBoth.bill.remaining, 16, 'only the independent 31 payment counts against the 47 minimum');
  const ambiguous = await read([unassigned, unknown('second', 91106)], true);
  assert.equal(ambiguous.bill.remaining, MINIMUM, 'a debit fitting both cards does not pay either minimum');
  assert.equal(ambiguous.line.minimumCovered.value, false);
}

module.exports = { proveBillsMinimumKeepsOwnCard };
if (require.main === module) proveBillsMinimumKeepsOwnCard().catch(err => { console.error(err); process.exitCode = 1; });
