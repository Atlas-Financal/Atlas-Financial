'use strict';

// #2741: the server works every reading out again from its own copy and keeps it only when both are the same, also in the order of their
// bills (scripts/live-plan.js). In the copy a bill can be found by another path, so the path must never decide the order.
// Every household, name and amount below is invented. Hand sums stand beside each expected figure.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { isDeepStrictEqual } = require('node:util');

const H = require('./acceptance/harness');
const F = require('../public/forecast');
const Live = require('../scripts/live-plan');
const Observer = require('../scripts/provider-observe');

const START = '2027-01-01', READ = '2027-01-14';
const monthBefore = (date, months) => { const day = new Date(date + 'T00:00:00Z'); day.setUTCMonth(day.getUTCMonth() - months); return day.toISOString().slice(0, 10); };
const ACCOUNT = { bank: { account: 'chequing-a' }, card: { account: 'card-a', providerAccountId: 9004 } };
const NO = { by: 'payee', history: 2 };

// Pay 2000 and Budget 400 (all of it bought). A bill: [name, account, due, amount, payments, how the payment names the bill].
function world(bills, order, asOf = READ) {
  const w = H.baseWorld(asOf), rows = [];
  w.income = [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 2000, confidence: 'confirmed' }];
  w.budget = [{ ...w.budget[0], plannedPayday: 400 }];
  w.coverage.truncated = w.pendingCoverage.truncated = false;
  w.accounts.push({ id: 'card-a', providerId: 9004, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 500 });
  w.debts = [{ id: 'card-a', label: 'Invented card', structure: 'Revolving', balance: 500, rate: 0, limit: 5000 }];
  w.windowStart = F.addDays(START, -60);
  bills.forEach(([id, on, due, amount, payments, how], index) => {
    const { by, history } = { ...NO, ...how }, payee = 'Invented ' + id, link = 7000 + index;
    const row = { ...ACCOUNT[on], category: 'Utilities', payee, amount, ...(by === 'link' ? { raw: { recurring_id: link } } : by === 'verified' ? { notes: 'bill verified' } : {}) };
    w.bills.push({ id, label: payee, amount, frequency: 'monthly', day: Number(due.slice(8)), confidence: 'confirmed', payee,
      payingAccount: ACCOUNT[on].account, account: ACCOUNT[on].account,
      rule: by === 'link' ? { lunchMoneyRecurringIds: [String(link)], linkedFrom: '2026-06-01', requiredPostingEvidence: 'posted' } : {} });
    for (let month = 1; month <= history; month += 1) rows.push({ ...row, date: monthBefore(due, month) });
    for (const payment of payments) rows.push({ ...row, ...(typeof payment === 'string' ? { date: payment } : payment) });
  });
  for (let day = F.addDays(START, -56); day <= asOf; day = F.addDays(day, 14)) rows.push({ ...ACCOUNT.bank, date: day, amount: -2000, category: 'Payroll', payee: 'Invented employer' });
  rows.push({ account: 'chequing-b', date: '2027-01-03', amount: 400, category: 'Groceries', payee: 'Invented grocer' });
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  w.transactions = rows.filter(row => row.date >= w.windowStart && row.date <= asOf).map((row, index) => H.lm({ id: 700001 + index, ...row }));
  if (order === 'turned round') w.transactions.reverse();
  H.productionOpening(w);
  const plan = H.planOf(w), data = H.canonicalOf(w, plan);
  data.meta.asOf = plan.opening.asOf = START;
  for (const row of plan.startingCash.breakdown) row.evidenceDate = START;
  return { data, payload: H.rawPayload(w, { captureCash: true }), accountMap: H.accountMapOf(w, { captureCash: true }), identity: H.identityOf(w) };
}

function server(t) {
  let input;
  const { existsSync, readFileSync } = fs;
  t.mock.method(fs, 'existsSync', file => file === Observer.DEFAULT_IDENTITY || existsSync(file));
  t.mock.method(fs, 'readFileSync', (file, ...args) => (file === Observer.DEFAULT_IDENTITY ? JSON.stringify(input.identity) : readFileSync(file, ...args)));
  t.mock.method(Observer, 'loadLiveAccountMap', () => input.accountMap);
  t.mock.method(Observer, 'resolveLiveCredential', async () => ({ token: 'invented-test-token' }));
  t.mock.method(Observer, 'fetchLunchMoneyLive', async () => structuredClone({ ...input.payload, provider: 'lunchmoney', accounts: input.payload.plaid_accounts }));
  const env = { ATLAS_LIVE_OVERLAY: 'live' };
  return async (bills, order) => {
    input = world(bills, order);
    let seen;
    const data = await Live.applyForServer(input.data, env, { onObservation(value) { seen = value; } });
    assert.equal(seen.qualified, true, 'the reading itself is good');
    const period = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data)).payPeriodViews.find(row => row.start === START);
    const restarted = seen.evidence && await Live.applyForServer(input.data, env, { evidence: JSON.parse(JSON.stringify(seen.evidence)) });
    return { kept: Boolean(seen.evidence), restarted: isDeepStrictEqual(restarted, data), surplus: period.stackSummary.surplus?.amount ?? null,
      order: data.liveOverlay.currentPeriodActuals.representedActuals.map(row => row.id + ' ' + row.date) };
  };
}

async function every(t, households) {
  const read = server(t), wrong = [];
  let kept = 0;
  for (const [name, bills, surplus] of households) for (const order of ['as listed', 'turned round']) {
    const got = await read(bills, order);
    if (got.kept && got.restarted) kept += 1; else wrong.push(name + ', rows ' + order + ': refused');
    if (got.surplus !== surplus) wrong.push(name + ', rows ' + order + ': ' + got.surplus + ' instead of ' + surplus);
  }
  assert.deepEqual(wrong, []);
  assert.equal(kept, 2 * households.length);
}

const stream = (late, how) => ['stream', 'card', '2027-01-01', 20, [F.addDays('2027-01-01', late)], how];
const water = off => ['water', 'bank', '2027-01-05', 70, [F.addDays('2027-01-05', off)]];
const gym = off => ['gym', 'bank', '2027-01-08', 45, [F.addDays('2027-01-08', off)]];

test('a card bill 1 to 13 days late beside a bank bill off its day is kept', async t => {
  // 2000 - 400 - 20 - 70 = 1510.
  await every(t, Array.from({ length: 13 }, (_, index) => ['card bill ' + (index + 1) + ' days late', [stream(index + 1), water(2)], 1510]));
});

test('it does not matter how the late card bill is recognised, nor how many bank bills stand beside it', async t => {
  // One bank bill: 2000 - 400 - 20 - 70 = 1510. Two: 1510 - 45 = 1465.
  const households = [];
  for (const by of ['payee', 'link', 'verified']) for (const off of [0, -2, 2]) {
    households.push([by + ', one bank bill ' + off, [stream(7, { by }), water(off)], 1510]);
    households.push([by + ', two bank bills ' + off, [stream(7, { by }), water(off), gym(-off)], 1465]);
    households.push([by + ', bank bills first ' + off, [water(off), gym(-off), stream(7, { by })], 1465]);
  }
  await every(t, households);
});

test('linked, split and pending bank bills beside the late card bill are kept', async t => {
  const linked = off => ['water', 'bank', '2027-01-05', 70, [F.addDays('2027-01-05', off)], { by: 'link' }];
  await every(t, [
    // 2000 - 400 - 20 - 70 = 1510 in every one: a pending payment pays its bill as well (OD-089).
    ['linked, 5 days late', [stream(7), linked(5)], 1510],
    ['linked, 3 days early', [stream(7), linked(-3)], 1510],
    ['two late card bills, 20 and 70', [stream(7), ['cloud', 'card', '2027-01-02', 70, ['2027-01-09']]], 1510],
    ['paid in two halves', [stream(7), ['water', 'bank', '2027-01-05', 70, [{ date: '2027-01-05', amount: 35 }, { date: '2027-01-06', amount: 35 }], { by: 'link' }]], 1510],
    ['still pending', [stream(7), ['water', 'bank', '2027-01-05', 70, [{ date: '2027-01-06', pending: true }]]], 1510],
  ]);
});

test('settled bills stand after the salaries in the order of their payments in the reading, whichever path found them', async t => {
  const read = server(t), bills = [stream(7), water(2)];
  const listed = await read(bills, 'as listed'), turned = await read(bills, 'turned round');
  const settled = listed.order.filter(row => !row.startsWith('payroll'));
  assert.deepEqual(settled.slice(-2), ['water 2027-01-05', 'stream 2027-01-01'], 'paid January 7 and January 8');
  assert.deepEqual(listed.order.slice(-settled.length), settled, 'the salaries stand first');
  assert.deepEqual(turned.order.slice(-settled.length), [...settled].reverse());
});
