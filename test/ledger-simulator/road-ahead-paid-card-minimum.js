'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');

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
  const advice = Forecast.recommend(data.plan, DAY, Forecast.budgetRecommendInputs(data, { periods: PERIODS }));
  const opts = Forecast.budgetTrajectoryInputs(data, advice, {
    periods: PERIODS, weekly: WEEKLY_SPEND, weeklyOverride: WEEKLY_SPEND,
  });
  const due = advice.payPeriodViews.find(view => view.role === 'active').bills.find(row => row.id === 'travel');
  const trajectory = Forecast.baselineTrajectory(data.plan, data.debts, DAY, opts);
  return { due, coverage: advice.cardPurchaseCoverage, trajectory };
}

function proveCarriedMinimumClose(world) {
  const posted = (amount, date) => [
    ['bills', amount, date, 'cash', { notes: 'card payment: Travel Visa' }],
    ['card', -amount, date, 'credit'],
  ];
  // Prior payment, current payment, observation day, Bills remainders, cash close.
  for (const [prior, current, asOf, remainders, close, statement = true] of [
    [20, 0, '2026-10-05', [5], 475],
    [25, 0, '2026-10-05', [], 475],
    [20, 2, '2026-10-05', [3], 475],
    [20, 5, '2026-10-05', [0], 475],
    // One period later the 5 is still unpaid, so it is still reserved (amendment 3.1, part 3): 25 - 20 = 5, and 500 - 20 - 5 = 475.
    [20, 0, '2026-10-20', [5], 475],
    [20, 0, '2026-10-05', [], 480, false],
  ]) {
    const rows = posted(prior, '2026-09-26');
    if (current) rows.push(...posted(current, '2026-10-03'));
    const input = world(rows, { asOf, minimumDate: '2026-09-25', identity: IDENTITY });
    const plan = input.data.plan;
    // Only a shortfall against a statement minimum carries (Dale, #821 7551918654; #2379): the 25 is the recorded statement
    // minimum, due and scheduled 2026-09-25. The last row runs the same 20-of-25 payment against a planned amount.
    if (statement) plan.obligations[0].statementOccurrences = [{ scheduledDate: '2026-09-25', dueDate: '2026-09-25',
      minimum: MINIMUM, currency: 'cad', confidence: 'confirmed' }];
    plan.income[0].amount = 0;
    plan.budget.categories[0].plannedWeekly = 0;
    plan.budget.categories[0].plannedPayday = 0;
    plan.defaults.targetBuffer = 500;
    for (const account of input.payload.accounts) account.last_fetch = asOf + 'T17:00:00Z';

    const { data } = Live.fromObservation(input);
    assert.equal(data.liveOverlay.applied, true);
    const advice = Forecast.recommend(data.plan, asOf, Forecast.budgetRecommendInputs(data, { periods: PERIODS }));
    const active = advice.payPeriodViews.find(view => view.role === 'active');
    assert.deepEqual(active.bills.filter(row => row.carriedRemainder).map(row => row.remaining), remainders);
    const opts = Forecast.budgetTrajectoryInputs(data, advice, { periods: PERIODS, weekly: 0, weeklyOverride: 0 });
    const trajectory = Forecast.baselineTrajectory(data.plan, data.debts, asOf, opts);
    const [first, next] = trajectory.payPeriods;
    const due = remainders[0] || 0;
    assert.equal(first.stage1.obligations.amount, due);
    assert.equal(first.stage1.result.amount, due ? -due : 0);
    assert.equal(first.cash.amount, close);
    assert.equal(next.stage1.obligations.amount, 0);
    assert.equal(next.cash.amount, close);
    // The assistant packet no longer reprints the trajectory; the engine's month is the only reading.
    assert.equal(trajectory.months[0].cash.asOf, '2026-10-31');
    assert.equal(trajectory.months[0].cash.amount, close);
  }
}

function proveRoadAheadPaidCardMinimum() {
  const world = inventedWorld();
  proveCarriedMinimumClose(world);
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
  // Its words prove nothing, but the same 100 left Bills that day and landed on exactly this card (OD-044): the minimum is paid.
  assert.equal(unproved.due.remaining, 0);
  assert.equal(pending.coverage.status, 'unavailable', 'the pending payment leaves card coverage on full hold');
  for (const projection of [pending.trajectory]) {
    assert.equal(projection.status, 'unavailable', 'a full card hold withholds the monthly trajectory');
    assert.equal(projection.months?.length || 0, 0);
  }

  // The cash read already includes the posted debit. Through month-end, the
  // eleven days of variable spending use 110, and there is no other cash flow.
  const normalClose = BILLS_BEFORE + WEEKLY_CASH - MINIMUM - SPENDING_THROUGH_MONTH_END;
  const paidClose = BILLS_BEFORE - PAYMENT + WEEKLY_CASH - SPENDING_THROUGH_MONTH_END;
  for (const [name, result, expected, cardCredit, remaining] of [
    ['normal', normal, normalClose, 0, MINIMUM],
    ['proved posted payment', proved, paidClose, PAYMENT, 0],
    ['partial posted payment', partial, normalClose, PARTIAL_PAYMENT, MINIMUM - PARTIAL_PAYMENT],
    ['posted credit without the bank\'s words', unproved, paidClose, PAYMENT, 0],
  ]) {
    assert.equal(result.trajectory.status, 'ready');
    const month = result.trajectory.months[0];
    assert.equal(month.cash.asOf, MONTH_END);
    assert.equal(month.cash.amount, expected, name + ': Forecast cash closes to the hand walk');
    assert.equal(result.trajectory.payPeriods[0].stage1.obligations.amount, remaining, name + ': period costs use the same remaining obligation');
    assert.equal(month.debt.debts.find(debt => debt.id === 'travelvisa').balance,
      CARD_BEFORE_PURCHASES + PURCHASES - cardCredit - remaining, name + ': debt applies only the remaining minimum');
  }
}

module.exports = { proveRoadAheadPaidCardMinimum };

if (require.main === module) {
  proveRoadAheadPaidCardMinimum();
  console.log('PASS #1723 Road Ahead paid card minimum');
}
