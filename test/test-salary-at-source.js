'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const Observer = require('../scripts/provider-observe');
const { build, rules, transactions } = require('./fixtures/budget-income-receipts');

test('only one posted employer receipt on the configured source can prove one salary', () => {
  const template = rules[2];
  const nearRule = { ...template, settlesWhen: 'near-scheduled-amount-and-payday',
    amountToleranceDollars: 5, postingBusinessDays: 3 };
  const [, sample] = transactions();
  const receipt = { ...sample, amount: -1797.17, date: '2026-06-30' };
  const read = rows => {
    const { packet, candidates } = build(rows, [nearRule], undefined, receipt.date);
    assert.equal(candidates.length, 0, 'no deposit into Bills was represented');
    return Object.values(packet.salarySourceReceipts || {}).map(entry => entry.actual);
  };
  assert.deepEqual(read([receipt]), [-1797.17]);
  const packet = build([receipt], [nearRule], Observer, receipt.date).packet;
  const key = nearRule.eventId + '@' + receipt.date;
  assert.deepEqual(packet.salarySourceReceipts[key], { actual: -1797.17, postedOn: receipt.date });
  assert.equal(Observer.currentPeriodActualsLooksSanitized(packet), true);
  assert.equal(Observer.currentPeriodActualsLooksSanitized({ ...packet,
    salarySourceReceipts: { [key]: { ...packet.salarySourceReceipts[key], extra: 'invented text' } } }), false);
  for (const change of [{ pending: true }, { currency: 'usd' }, { isIncome: false },
    { payee: 'Invented coaching' }, { notes: 'refund' }, { kind: 'transfer' }, { kind: 'refund' }, { date: '2026-06-10' },
    { amount: -1720 }, { providerAccountId: 'unmapped' }]) {
    assert.deepEqual(read([{ ...receipt, ...change }]), [], JSON.stringify(change));
  }
  assert.deepEqual(read([receipt, { ...receipt, providerTransactionId: 'second' }]), []);
  assert.deepEqual(read([receipt, { ...receipt, payee: 'Invented unrelated row' }]), []);
});

test('source income leaves an otherwise unconfirmed same-day Bills close withheld', () => {
  const Forecast = require('../public/forecast');
  const { plan, asOf, opts } = require('./fixtures/bills-period-end-balance-data').fixture();
  const stream = plan.income[1];
  stream.id = rules[1].eventId;
  stream.day = 20;
  const close = () => Forecast.billsAccountPeriodBalance(plan, asOf, opts);
  const before = close();
  assert.equal(before.amount, null);
  assert.ok(before.issues.some(issue => issue.code === 'same-day-income-unconfirmed'));
  opts.currentPeriodActuals.salarySourceReceipts = { [stream.id + '@' + asOf]: { actual: -641.32, postedOn: asOf } };
  assert.deepEqual(close(), before);
  const advice = Forecast.recommend(plan, asOf, opts);
  const view = advice.payPeriodViews.find(period => period.role === 'active');
  const row = view.income.find(item => item.id === stream.id);
  assert.equal(row.actual, -641.32);
  assert.equal(row.alreadyInCash, false);
});
