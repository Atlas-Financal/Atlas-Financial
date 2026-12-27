'use strict';

// #2586, Amendment 3.3. $1,000 less $150 groceries leaves $850. Each
// independent $137 bank debit spends $137 even if its destination is unclear.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const { loadStackPage } = require('./lib/budget-page-harness');
const Live = require('../scripts/live-plan');
const Pg = require('../scripts/private-period-history-postgres');
const History = require('../scripts/period-history-read');
const Refresh = require('../scripts/period-history-refresh-capture');
const Timer = require('../scripts/period-history-auto-capture');

const start = '2026-10-09', end = '2026-10-22', later = '2026-10-23';
const note = 'card payment: Travel Visa';
const sent = (id, changes = {}) => H.lm({ id, account: 'chequing-a', date: '2026-10-14',
  payee: 'Invented unknown debit', amount: 137, raw: { category_id: 550 }, ...changes });
function observation(day, rows, income) {
  const w = H.baseWorld(day);
  w.categories.push({ id: 550, name: 'Credit Card Payment', exclude_from_totals: true });
  w.income[0].amount = income;
  w.budget = w.budget.slice(0, 1);
  w.budget[0].plannedPayday = 150;
  w.debts = [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving', secured: false, balance: 500, pending: 0,
    rate: 0.2, limit: 5000, evidenceDate: day, statementCloseDay: 12 }];
  w.accounts.push({ id: 'travelvisa', providerId: 9101, role: 'revolving-credit', collection: 'debts',
    label: 'Invented card', value: 500, held: true, raw: { credit_limit: 5000 } });
  const paydays = ['2026-09-25', start, later];
  w.transactions = [...paydays.flatMap(date => [
    H.lm({ date, amount: -income, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }),
    H.lm({ date, amount: 150, account: 'chequing-b', category: 'Groceries', payee: 'Invented grocer' }),
  ]), ...rows].filter(row => row.date <= day);
  w.planPatch = plan => {
    plan.opening.priorAsOf = day;
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...require('./fixtures/card-coverage-opening')(paydays[0]) };
  };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  for (const account of payload.plaid_accounts) {
    account.balance_last_update = account.last_fetch = account.plaid_last_successful_update = payload.fetchedAt;
  }
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
async function page(input, records = []) {
  const { data } = Live.fromObservation(structuredClone(input));
  const stack = await loadStackPage({ data: { ...data, periodHistory: records } });
  assert.equal(stack.status(), 'rendered');
  assert.equal(stack.selectPeriod(start), start);
  const text = stack.blockHtml('waterfall').match(/data-source="stackSummary\.surplus\.amount"[^>]*>([^<]*)</)?.[1];
  return text ? Number(text.replace(/\u2212/g, '-').replace(/[^\d.-]/g, '')) : null;
}
function archive() {
  const rows = [];
  return {
    read: async () => [], claimWindow: async () => true, retire: async () => {}, onLoss: () => () => {},
    append: async ({ candidate }) => { rows.push(Pg.project(candidate)); return { status: 'appended' }; },
    close: () => rows.find(row => row.content.kind === 'closing' && row.content.period.start === start),
  };
}
async function figures(rows, income = 1000) {
  const input = observation(later, rows, income), now = () => new Date(Date.parse(input.payload.fetchedAt) + 60000);
  const current = await page(observation(end, rows, income)), finished = await page(input);
  const refresh = archive(), timer = archive();
  const first = await Refresh.captureOnce({ input: structuredClone(input), store: refresh, now });
  const second = await Timer.runOnce({ canonical: input.data, period: { start, end }, windowStart: input.payload.fetchedAt, now,
    openStore: async () => timer, observe: async () => ({ qualified: true, evidence: { payload: input.payload } }),
    buildInput: () => structuredClone(input) });
  const saved = [];
  for (const [book, result] of [[refresh, first], [timer, second]]) {
    const record = book.close();
    if (rows.includes(ordinary)) {
      assert.equal(record?.content.publication.closeStackSurplus.trust, 'estimated', 'the card is still unknown');
      assert.equal(record.content.publication.balanceAfterDeductionsTrust, 'estimated', 'the balance remains estimated');
    }
    saved.push(record?.content.publication.closeStackSurplus.amount ?? result.closing);
    if (record) assert.equal(await page(input, [History.served(record)]), saved.at(-1));
  }
  return [current, finished, ...saved];
}
const ordinary = sent(61101), named = sent(61102, { notes: note });
const conflict = sent(61103, { payee: 'MBNA M/C', originalName: 'MBNA M/C', notes: note });
const cases = [
  ['unnamed', [ordinary], 713],
  ['issue amount', [ordinary], 2836, 3123],
  ['payee and note disagree', [conflict], 713],
  ['named', [named], 713],
  ['two real equal payments', [ordinary, sent(61104)], 576],
  ['both filings', [ordinary, conflict], 576],
  ['independent named payment', [ordinary, named], 576],
  ['other real spend', [ordinary, H.lm({ id: 61105, date: '2026-10-14', account: 'chequing-a',
    category: 'Groceries', amount: 137 })], 576],
  ['no debit', [], 850],
];
(async () => {
  const failures = [];
  for (const [name, rows, hand, income] of cases) {
    const actual = await figures(rows, income);
    console.log(name, JSON.stringify(actual));
    if (!actual.every(n => n === hand)) failures.push({ name, actual, hand });
  }
  assert.deepEqual(failures, []);
})().catch(error => { console.error(error); process.exitCode = 1; });
