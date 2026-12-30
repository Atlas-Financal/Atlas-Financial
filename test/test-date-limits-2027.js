'use strict';
// #2531. Three fixed look-back windows ran out during 2027: the card opening record after 120 days (March 7 for an opening of
// November 6, 2026), the shared or cash opening after 366 days (December 6 for one of December 4), and a budget set once in Lunch Money
// after 400 days (December 7 for November 2026). A goal's tag start had the same 120 days. Each read now reaches back to the day it needs.
// Invented household and an invented clock only. The dates are worked by hand, with a calendar of its own (no Forecast date helper).
const assert = require('node:assert/strict');
const http = require('node:http');
const H = require('./acceptance/harness');
const F = require('../public/forecast');
const O = require('../scripts/provider-observe');
const Live = require('../scripts/live-plan');
const { budgetsAnswer } = require('./lib/ledger-without-budgets');

const CARD = '2026-11-06', CASH = '2026-12-04'; // both paydays
const at = day => day + 'T18:00:00.000Z';
const plus = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const payroll = { id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: CARD, amount: 1400, confidence: 'confirmed' };
const startOf = (day, plan, savingsLinks) => O.lunchMoneyTransactionsUrl(at(day),
  O.postedHistoryDaysForCarriedSettlement({ now: at(day), plan: { income: [payroll], ...plan }, savingsLinks })).startDate;
const opened = (cash, card) => ({ opening: { asOf: cash }, cardPurchaseCoverage: { opening: { confirmed: true, asOf: card } } });
let checks = 0;
const eq = (got, want, name) => { assert.deepEqual(got, want, name); checks++; };

// 1. Where the read starts. The last good day before each limit, the first bad one, and the four days of the issue.
for (const day of ['2027-03-06', '2027-03-07', '2027-03-08', '2027-04-01', '2027-08-25', '2027-12-07']) {
  eq(startOf(day, opened(CASH, CARD)), CARD, day + ': a card opening of November 6 is read');
}
for (const day of ['2027-12-05', '2027-12-06', '2027-12-07', '2028-03-01']) {
  eq(startOf(day, opened(CASH, CASH)), CASH, day + ': a shared opening of December 4 is read');
}
for (const day of ['2027-08-21', '2027-08-22', '2027-08-25']) {
  eq(startOf(day, { opening: { asOf: '2026-08-19' } }), '2026-08-20', day + ': the day after a cash opening of August 19 is read');
}
const goal = { commitments: [{ id: 'trip', date: '2027-07-01', sinkingFund: true, amount: 500, flexibility: 'required' }] };
const tag = { goalRef: { kind: 'commitment', id: 'trip' }, tagId: '731', occurrenceDate: '2027-07-01', effectiveFrom: '2026-11-20',
  effectiveThrough: '2027-07-01' };
for (const day of ['2027-03-20', '2027-03-21', '2027-04-01']) eq(startOf(day, goal, [tag]), tag.effectiveFrom, day + ': a goal tag of November 20 is read');
eq(startOf('2027-08-25', goal, [tag]), startOf('2027-08-25', goal), 'a goal that is over reaches back no longer');
// What needs no more reads no more: no opening, one that is not confirmed, one that is no date; and there is still an end.
const ordinary = startOf('2027-04-01', {});
eq(ordinary >= '2027-03-01', true, 'without an opening the read stays short');
for (const asOf of ['1900-01-01x', null]) eq(startOf('2027-04-01', { cardPurchaseCoverage: { opening: { confirmed: true, asOf } } }), ordinary, 'an unreadable opening asks for nothing');
eq(startOf('2027-04-01', { cardPurchaseCoverage: { opening: { confirmed: false, asOf: CARD } } }), ordinary, 'nor does one that is not confirmed');
eq(startOf('2027-04-01', opened('1999-01-01', '1999-01-01')), plus('2027-04-01', -O.OPENING_HISTORY_DAYS), 'an impossible opening stops at the end of the reach');

// 2. The budget request itself, as it goes out. January 2026 is the first month that the read at launch holds and later ones would lose.
async function budgetRequest(day) {
  const asked = [], server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1'), name = url.pathname.split('/').pop();
    if (name === 'summary') asked.push([url.searchParams.get('start_date'), url.searchParams.get('end_date')]);
    const body = { me: { account_id: 731001 }, plaid_accounts: { plaid_accounts: [] }, manual_accounts: { manual_accounts: [] }, categories: { categories: [] },
      tags: { tags: [] }, transactions: { transactions: [], has_more: false }, recurring_items: { recurring_items: [] } }[name] || budgetsAnswer(url.pathname) || {};
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  try { await O.fetchLunchMoneyLive('invented', at(day), 14, { env: { ATLAS_LUNCHMONEY_API_BASE: `http://127.0.0.1:${server.address().port}/v2` } }); }
  finally { await new Promise(done => server.close(done)); }
  return asked[0];
}

// 3. The whole way, reading to page: pay 1,400 a period, groceries budget 435 a month set once for November 2026 (435 x 14 / 30.4375 = 200.08
// a period), 100 bought on the card on its opening day and never repaid. Surplus 1,400 - 200.08 = 1,199.92 on every day of the year.
function year(day, cash, card, budgetStart) {
  const w = H.baseWorld(day);
  w.categories.push({ id: 9100, name: 'Invented food', is_group: true });
  w.categories.find(row => row.name === 'Groceries').group_id = 9100;
  w.income = [payroll];
  w.budget = [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 300, confidence: 'confirmed', from: ['Groceries'], lunchMoneyCategoryGroupId: 9100 }];
  w.accounts.push({ id: 'mbna', label: 'Invented Card', providerId: 9101, role: 'revolving-credit', collection: 'debts', value: 100, held: true, balanceDate: day, raw: { credit_limit: 5000 } });
  w.debts = [{ id: 'mbna', label: 'Invented Card', structure: 'Revolving', secured: false, balance: 100, pending: 0, limit: 5000, rate: 0, evidenceDate: day, statementCloseDay: 17 }];
  const savings = w.accounts.find(row => row.id === 'savings');
  savings.reserve = false; savings.role = 'household-cash';
  w.productionOpened = true; w.canonicalAsOf = cash;
  w.planPatch = plan => {
    plan.opening = { asOf: cash, representedEvents: [] };
    for (const row of plan.startingCash.breakdown) row.evidenceDate = cash;
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [], ...require('./fixtures/card-coverage-opening')(card) };
  };
  const plan = H.planOf(w);
  w.windowStart = startOf(day, plan);
  const rows = [H.lm({ date: card, amount: 100, category: 'Groceries', payee: 'INVENTED SHOP', providerAccountId: 9101, account: 'mbna' })];
  for (let pay = CARD; pay <= day; pay = plus(pay, 14)) rows.push(H.lm({ date: pay, amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }));
  w.transactions = rows.filter(row => row.date >= w.windowStart);
  const months = [];
  for (let first = budgetStart.slice(0, 8) + '01'; first < plus(day, 170); first = plus(first, 32).slice(0, 8) + '01') {
    if (first >= budgetStart) months.push({ start_date: first, end_date: plus(plus(first, 32).slice(0, 8) + '01', -1), budgeted: first === '2026-11-01' ? 435 : null });
  }
  w.lunchMoneyBudgets = { status: 'read', settings: { budget_period_granularity: 'month', budget_period_quantity: 1, budget_period_anchor_date: '2026-01-01' },
    request: { start_date: budgetStart, end_date: plus(day, 200) }, summary: { categories: [{ category_id: 101, occurrences: months }] } };
  const payload = H.rawPayload(w);
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', last_fetch: payload.fetchedAt, balance_last_update: payload.fetchedAt,
    plaid_last_successful_update: payload.fetchedAt });
  const { data } = Live.fromObservation({ payload, data: H.canonicalOf(w, plan), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] });
  const advice = F.recommend(data.plan, day, F.budgetRecommendInputs(data, {}));
  const view = advice.payPeriodViews.find(row => row.role === 'active');
  const row = view.householdBudget.find(item => item.id === 'groceries');
  return { applied: data.liveOverlay.applied, cards: advice.cardPurchaseCoverage.status, planned: row.planned, surplus: view.stackSummary.surplus.amount,
    opening: Number.isFinite(view.opening) };
}

(async () => {
  for (const [day, from] of [['2026-12-29', '2025-11-24'], ['2027-02-05', '2026-01-01'], ['2027-02-06', '2026-01-01'], ['2027-12-07', '2026-01-01']]) {
    const [start, end] = await budgetRequest(day);
    eq([start, end], [from, plus(day, 200)], day + ': the budgets asked for');
  }
  const right = { applied: true, cards: 'ready', planned: 200.08, surplus: 1199.92, opening: true };
  for (const [name, cash, card] of [['card opening before the cash opening', CASH, CARD], ['one shared opening', CASH, CASH]]) {
    for (const day of ['2026-12-29', '2027-03-08', '2027-04-01', '2027-08-25', '2027-12-06', '2027-12-07']) {
      const [budgetStart] = await budgetRequest(day);
      eq(year(day, cash, card, budgetStart), right, name + ', ' + day);
    }
  }
  console.log('ok: the date limits of 2027, ' + checks + ' checks');
})().catch(error => { console.error(error); process.exitCode = 1; });
