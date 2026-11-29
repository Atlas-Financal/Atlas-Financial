'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const Assistant = require('../../scripts/assistant-packet');

const DAY = '2026-09-20';
const MONTH_END = '2026-09-30';
const MINIMUM = 25;
const PURCHASES = 300;
const PAYMENT = 100;
const PARTIAL_PAYMENT = 15;
const CARD_BEFORE_PURCHASES = 400;
const BILLS_BEFORE = 2000;
const WEEKLY_CASH = 100;
const WEEKLY_SPEND = 70;
const SPENDING_THROUGH_MONTH_END = 11 * 10;
const PERIODS = { monthly: [] };
const IDENTITY_FILE = path.resolve(__dirname, '../../docs/connectivity/transaction-identity.json');
const IDENTITY = { rules: [], billPaymentPayees: [] };

function inventedWorld() {
  // The older fixture imports the identity file. Supply an invented identity
  // before loading it, including under the simulator's household-input guard.
  const read = fs.readFileSync;
  fs.readFileSync = function (file, ...args) {
    if (typeof file === 'string' && path.resolve(file) === IDENTITY_FILE) return JSON.stringify(IDENTITY);
    return read.call(this, file, ...args);
  };
  try {
    return require('../fixtures/card-coverage-aggregate-world').world;
  } finally {
    fs.readFileSync = read;
  }
}

function payment(amount, { pending = false, proved = true } = {}) {
  const debitName = 'AB123 TFR-TO C/C';
  const creditName = proved ? 'PAYMENT - THANK YOU' : 'Invented unproved credit';
  const details = name => ({ payee: name, original_name: name, category_name: 'Transfer',
    is_pending: pending, status: pending ? 'pending' : 'reviewed' });
  return [
    ['bills', amount, DAY, 'cash', details(debitName)],
    ['card', -amount, DAY, 'credit', details(creditName)],
  ];
}

function readTrajectory(world, rows, postedPayment) {
  const input = world([['card', PURCHASES, DAY, 'purchase'], ...rows], {
    asOf: DAY, minimumDate: DAY, edit(example) {
      example.identity = IDENTITY;
      example.payload.accounts[0].balance = BILLS_BEFORE - postedPayment;
      example.payload.accounts[1].balance = WEEKLY_CASH;
      example.payload.accounts[3].balance = CARD_BEFORE_PURCHASES + PURCHASES - postedPayment;
      for (const account of example.payload.accounts) account.last_fetch = DAY + 'T17:00:00Z';
    },
  });
  const { data } = Live.fromObservation(input);
  const opts = Forecast.budgetTrajectoryInputs(data, { holds: true }, {
    periods: PERIODS, weekly: WEEKLY_SPEND, weeklyOverride: WEEKLY_SPEND,
  });
  const advice = Forecast.recommend(data.plan, DAY, Forecast.budgetRecommendInputs(data, { periods: PERIODS }));
  const due = advice.payPeriodViews.find(view => view.role === 'active').bills.find(row => row.id === 'travel');
  const trajectory = Forecast.baselineTrajectory(data.plan, data.debts, DAY, opts);
  assert.equal(trajectory.status, 'ready');
  const month = trajectory.months[0];
  assert.equal(month.cash.asOf, MONTH_END);
  const packet = Assistant.projectBaselineTrajectory(data, PERIODS, null, { weekly: WEEKLY_SPEND, holds: true });
  assert.equal(packet.months[0].cash.asOf, MONTH_END);
  return { due, month, packetMonth: packet.months[0], period: trajectory.payPeriods[0] };
}

function proveRoadAheadPaidCardMinimum() {
  const world = inventedWorld();
  const normal = readTrajectory(world, [], 0);
  const proved = readTrajectory(world, payment(PAYMENT), PAYMENT);
  const partial = readTrajectory(world, payment(PARTIAL_PAYMENT), PARTIAL_PAYMENT);
  const unproved = readTrajectory(world, payment(PAYMENT, { proved: false }), PAYMENT);
  const pending = readTrajectory(world, payment(PAYMENT, { pending: true }), 0);

  assert.equal(normal.due.remaining, MINIMUM);
  assert.equal(proved.due.remaining, 0);
  assert.equal(proved.due.actual, MINIMUM);
  assert.equal(partial.due.remaining, MINIMUM - PARTIAL_PAYMENT);
  assert.equal(pending.due.remaining, MINIMUM);
  assert.equal(unproved.due.remaining, MINIMUM);

  // The cash read already includes the posted debit. Through month-end, the
  // eleven days of variable spending use 110, and there is no other cash flow.
  const normalClose = BILLS_BEFORE + WEEKLY_CASH - MINIMUM - SPENDING_THROUGH_MONTH_END;
  const paidClose = BILLS_BEFORE - PAYMENT + WEEKLY_CASH - SPENDING_THROUGH_MONTH_END;
  const unprovedClose = BILLS_BEFORE - PAYMENT + WEEKLY_CASH - MINIMUM - SPENDING_THROUGH_MONTH_END;
  for (const [name, result, expected, cardCredit, remaining] of [
    ['normal', normal, normalClose, 0, MINIMUM],
    ['proved posted payment', proved, paidClose, PAYMENT, 0],
    ['partial posted payment', partial, normalClose, PARTIAL_PAYMENT, MINIMUM - PARTIAL_PAYMENT],
    ['unproved posted credit', unproved, unprovedClose, PAYMENT, MINIMUM],
    // The debt estimate includes the pending card credit. It leaves the
    // cash stock and the outstanding scheduled minimum untouched.
    ['pending payment', pending, normalClose, PAYMENT, MINIMUM],
  ]) {
    assert.equal(result.month.cash.amount, expected, name + ': Forecast cash closes to the hand walk');
    assert.equal(result.packetMonth.cash.amount, expected, name + ': Road Ahead packet reprints the walk');
    assert.equal(result.period.stage1.obligations.amount, remaining, name + ': period costs use the same remaining obligation');
    assert.equal(result.month.debt.debts.find(debt => debt.id === 'travelvisa').balance,
      CARD_BEFORE_PURCHASES + PURCHASES - cardCredit - remaining, name + ': debt applies only the remaining minimum');
  }
}

module.exports = { proveRoadAheadPaidCardMinimum };

if (require.main === module) {
  proveRoadAheadPaidCardMinimum();
  console.log('PASS #1723 Road Ahead paid card minimum');
}
