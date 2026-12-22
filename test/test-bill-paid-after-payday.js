'use strict';
/* A bill stays in its own due period (Operating Manual, month end). Its payment posted in the next period, up to about half a month
 * after the due date, pays that bill: the next period does not spend the money a second time.
 * Until now this held for three days only. The proof is the one a payment three days late already needs: a link, a note, or payments
 * of the same size under the bill's own name before, at a shop that sells nothing else. Without it the money is Other spending.
 * Invented world, real Live observation and Stack page: pay 1,000 every second Friday, Budget 200 (fully spent), one bill of 120 due
 * Oct 14, nothing paid on it in Oct 9 to 22. By hand, whenever it is paid after that:
 *   Oct 9 to 22: 1,000 - 120 - 200 = 680. Oct 23 to Nov 5: 1,000 - 200 = 800.
 *   Due on Oct 22 and only possibly paid on Oct 23: 680 all the same, since nobody had paid it by then; that debit is Other spending of
 *   the next period, 1,000 - 200 - 120 = 680, until it is linked.
 *   Paid at 112 the figures are the same. Paid at 126 the older period holds the planned 120, and the 6 more is Other spending of the next: 794.
 *   With 50 of the Budget spent in the next period: 1,000 - 200 = 800 while it is open (paid at 126 too: the 200 are set aside anyway),
 *   1,000 - 50 = 950 once it is over (paid at 126: 944).
 * `node test/test-bill-paid-after-payday.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const History = require('../scripts/private-period-history');
const BillDetail = require('../public/bill-detail');
const { loadStackPage } = require('./lib/budget-page-harness');

const PAYEE = 'Invented hydro', LINK = 7001, PAYDAYS = ['2026-10-09', '2026-10-23', '2026-11-06'];
const TIES = { link: { raw: { recurring_id: LINK } }, note: { notes: 'bill paid: ' + PAYEE }, history: {} };
const add = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 864e5).toISOString().slice(0, 10);
const paid = (date, tie = 'history', amount = 120) => ({ account: 'chequing-a', amount, date, category: 'Utilities', payee: PAYEE, ...TIES[tie] });

function input(rows, day, shop = [], at = day + 'T18:00:00Z', { spent = 200, more = [], loan = false, due = 14, earlier = ['07', '08', '09'] } = {}) {
  const w = H.baseWorld(day);
  w.budget = w.budget.slice(0, 1); w.budget[0].plannedPayday = 200; w.income[0].amount = 1000;
  w.bills = [{ id: 'hydro', label: PAYEE, amount: 120, frequency: 'monthly', day: due, confidence: 'confirmed', payee: PAYEE,
    rule: { lunchMoneyItemNames: [PAYEE], lunchMoneyRecurringIds: [String(LINK)] } }, ...more];
  if (loan) { w.obligations = w.bills.map(row => ({ ...row, effect: 'payment' })); w.bills = []; }
  w.transactions = [...PAYDAYS.flatMap(date => [
    { account: 'chequing-a', amount: -1000, date, category: 'Payroll', payee: 'Invented employer' },
    { account: 'chequing-b', amount: date === PAYDAYS[1] ? spent : 200, date: add(date, 1), category: 'Groceries', payee: 'Invented grocer' }]), ...rows]
    .filter(row => row.date <= day).map((row, i) => H.lm({ id: 600000 + i, ...row }));
  w.amountHistory = { transactions: [...earlier.map(month => paid(`2026-${month}-${due}`)), ...shop].map((row, i) => H.lm({ id: 700000 + i, ...row })) };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
// [Bills, Other spending, Surplus] of the two periods on the page.
async function read(rows, { day = '2026-10-28', shop, starts = PAYDAYS.slice(0, 2), bills = false, copy = false, ...world } = {}) {
  const { data } = Live.fromObservation(input(rows, day, shop, undefined, world));
  const page = await loadStackPage({ data: copy ? JSON.parse(JSON.stringify(data)) : data });
  assert.equal(page.status(), 'rendered');
  return starts.map(start => {
    const view = page.context().recommendation.payPeriodViews.find(period => period.start === start), summary = view.stackSummary;
    if (bills) return Array.from(view.bills, ({ id, date, planned, actual, remaining, status }) => [id, date, planned, actual, remaining, status]);
    const other = (summary.budgetRows || view.householdBudget).filter(row => ['other-spending', 'shopping'].includes(row.id))
      .reduce((sum, row) => sum + (row.spent || 0), 0);
    return [summary.bills.other, other, summary.surplus.amount ?? view.balanceAfterDeductions];
  });
}
const ONCE = [[120, 0, 680], [0, 0, 800]];

test('nothing paid yet', async () => assert.deepEqual(await read([]), ONCE));
for (const tie of Object.keys(TIES)) test('paid 9, 12 or 14 days late, proven by ' + tie, async () => {
  for (const date of ['2026-10-23', '2026-10-26', '2026-10-28']) assert.deepEqual(await read([paid(date, tie)]), ONCE, date);
});
test('paid at another amount', async () => {
  assert.deepEqual(await read([paid('2026-10-26', 'history', 112)]), ONCE);
  assert.deepEqual(await read([paid('2026-10-26', 'history', 126)]), [[120, 0, 680], [0, 6, 794]]);
});
test('the close of the next period does not hold it either', () => {
  const at = '2026-11-06T18:00:00Z', { sourceCompleteness, publication } = History.captureClosing(input([paid('2026-10-26')], '2026-11-06', [], at), { now: () => new Date(at) }).content;
  assert.deepEqual([publication.period?.start || publication.start, sourceCompleteness.status, publication.closeStackSurplus?.amount], ['2026-10-23', 'complete', 800]);
});
test('due on the last day or two days before it: paid the day after, proven or only possible, or four days after', async () => {
  const close = (rows, world) => {
    const { sourceCompleteness, publication } = History.captureClosing(input(rows, '2026-10-24', [], undefined, world), { now: () => new Date('2026-10-24T18:00:00Z') }).content;
    return [sourceCompleteness.status, publication.closeStackSurplus?.amount, ...publication.bills.map(bill => [bill.actual, bill.remaining])];
  };
  const day = '2026-10-24', next = paid('2026-10-23'), due = 22;
  for (const [what, row, world, saved, after] of [
    ['proven', next, { due }, [120, 0], [0, 0, 800]],
    ['only its name', next, { due, earlier: [] }, [null, 120], [0, 120, 680]],
    ['another name', { ...next, payee: 'Invented cheque' }, { due }, [null, 120], [0, 120, 680]],
  ]) {
    assert.deepEqual(close([row], world), ['complete', 680, saved], what + ': the close');
    assert.deepEqual(await read([row], { day, ...world }), [[120, 0, 680], after], what + ': the page');
  }
  assert.deepEqual(await read([paid('2026-10-26')], { due: 20 }), ONCE);
});
test('the next month pays its own bill', async () => {
  const both = [paid('2026-10-26'), paid('2026-11-14')];
  assert.deepEqual(await read(both, { day: '2026-11-16', starts: PAYDAYS }), [...ONCE, [120, 0, 680]]);
});
test('with the Budget not used up, open and finished; and from a kept copy of the reading', async () => {
  for (const copy of [false, true]) for (const amount of [120, 126, 112]) {
    const late = [paid('2026-10-26', 'history', amount)], more = Math.max(0, amount - 120);
    assert.deepEqual(await read(late, { spent: 50, copy }), [[120, 0, 680], [0, more, 800]], 'open, ' + amount);
    assert.deepEqual(await read(late, { spent: 50, copy, day: '2026-11-06' }), [[120, 0, 680], [0, more, 950 - more]], 'finished, ' + amount);
  }
});
test('the bill\'s own row, open and finished: due in its own period, no row in the next', async () => {
  for (const day of ['2026-10-28', '2026-11-06']) {
    assert.deepEqual(await read([paid('2026-10-26')], { day, bills: true }), [[['hydro', '2026-10-14', 120, null, 120, 'planned']], []], day);
    const { data } = Live.fromObservation(input([paid('2026-10-26')], day));
    assert.deepEqual(BillDetail.candidates({ id: 'hydro', date: '2026-10-14' }, data).map(({ date, amount, otherSpending }) => [date, amount, otherSpending]),
      [['2026-10-26', 120, undefined]], 'its detail names the payment, to confirm, and not as Other spending');
  }
});

// What stays Other spending of the period it was paid in, as before.
const SPENT = [[120, 0, 680], [0, 120, 680]];
test('the bill was already paid on time', async () => assert.deepEqual(await read([paid('2026-10-14'), paid('2026-10-26')]), SPENT));
test('another shop, or a shop that also sells other things', async () => {
  assert.deepEqual(await read([{ ...paid('2026-10-26'), payee: 'Invented hardware shop' }]), SPENT);
  const shop = ['2026-08-25', '2026-09-25'].map(date => paid(date, 'history', 45));
  assert.deepEqual(await read([paid('2026-10-26')], { shop }), SPENT);
  assert.deepEqual(await read([paid('2026-10-26', 'link')], { shop }), ONCE, 'a link proves it there too');
});
test('two payments: with links one is the bill\'s; by name alone neither is proven', async () => {
  assert.deepEqual(await read([paid('2026-10-24', 'link'), paid('2026-10-26', 'link')]), SPENT);
  assert.deepEqual(await read([paid('2026-10-24'), paid('2026-10-26')]), [[120, 0, 680], [0, 240, 560]]);
});
test('late inside its own period', async () => assert.deepEqual((await read([paid('2026-10-19')], { day: '2026-10-21', starts: [PAYDAYS[0]] })), [[120, 120, 560]]));
test('a payment that two bills could claim, or this month\'s own bill', async () => {
  const more = [{ id: 'hydro-2', label: 'Invented hydro garage', amount: 120, frequency: 'monthly', day: 13, confidence: 'confirmed', payee: PAYEE }];
  assert.deepEqual(await read([paid('2026-10-26')], { more }), [[240, 0, 560], [0, 120, 680]], 'two bills of 120');
  assert.deepEqual(await read([paid('2026-11-06')], { day: '2026-11-06', starts: PAYDAYS }), [...ONCE, [120, 120, 680]], 'eight days before its own next date');
});
test('a loan payment is no ordinary bill: as before', async () => assert.deepEqual(await read([paid('2026-10-26', 'link')], { loan: true }), SPENT));
