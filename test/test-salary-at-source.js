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
    { amount: -900 }, { amount: -3601 }, { amount: -1720, payee: 'Invented unrelated row' }, { amount: -1720, isGroup: true },
    { amount: -1720, parentId: 'invented-parent' }, { amount: -1720, pendingPostedAmbiguous: true },
    { amount: -1720, notes: 'early pay for scheduled payday 2026-07-15' }, { providerAccountId: 'unmapped' }]) {
    assert.deepEqual(read([{ ...receipt, ...change }]), [], JSON.stringify(change));
  }
  // Changed expectation (job D, 2026-12-21): 1720 on a planned 1800.25 was refused as off plan. The rule now is "the deposit is
  // recognised by who paid it and when it is due, at whatever it really was, once, in the period it lands." The planned
  // amount no longer decides for the named employer; half the plan (900) or twice it (3601) is still refused above.
  assert.deepEqual(read([{ ...receipt, amount: -1720 }]), [-1720]);
  assert.deepEqual(read([{ ...receipt, amount: -1720, notes: 'early pay for scheduled payday 2026-06-30' }]), [-1720]);
  assert.deepEqual(read([{ ...receipt, amount: -1720 }, { ...receipt, amount: -1650, providerTransactionId: 'second' }]), []);
  assert.deepEqual(read([receipt, { ...receipt, providerTransactionId: 'second' }]), []);
  assert.deepEqual(read([receipt, { ...receipt, payee: 'Invented unrelated row' }]), []);
});

test('an off-plan deposit into Bills is her pay only as one whole row from the named employer', () => {
  const nearRule = { ...rules[2], settlesWhen: 'near-scheduled-amount-and-payday', amountToleranceDollars: 5, postingBusinessDays: 3 };
  const deposit = { ...transactions()[1], providerAccountId: 'fixture-hub', amount: -1720, date: '2026-06-30' };
  const read = rows => build(rows, [nearRule], undefined, '2026-06-30').candidates.map(hit => hit.observedAmount);
  assert.deepEqual(read([deposit]), [-1720]);
  for (const change of [{ payee: 'Invented unrelated row' }, { isGroup: true }, { parentId: 'invented-parent' }, { pendingPostedAmbiguous: true },
    { notes: 'early pay for scheduled payday 2026-07-15' }, { pending: true }, { currency: 'usd' }, { notes: 'refund' }]) {
    assert.deepEqual(read([{ ...deposit, ...change }]), [], JSON.stringify(change));
  }
  // The same provider row twice is not two pays and not one proven pay.
  assert.deepEqual(read([deposit, { ...deposit }]), []);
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
