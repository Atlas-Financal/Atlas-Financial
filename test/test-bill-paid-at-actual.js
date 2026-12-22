'use strict';
/* D126: a payment tied to a bill by a note, a recurring link or payee history pays that bill at what was paid: nothing still
 * owed, not in Other spending. Payee history alone does so only within 10 percent of the plan or inside the range of the bill's own
 * earlier payments. Several payments tied to one occurrence add up. The amount alone never ties, a pending payment
 * pays as a posted one does (OD-089), and a bill marked fixed keeps its remainder.
 * D136: when the bill's own past occurrences were paid in more than one piece, the rest of the plan stays held after the first
 * piece until the next one arrives.
 * Invented world, real Live observation and Stack page: pay 1,400, Budget 400 (fully spent), one bill planned at 90.
 * By hand: Surplus = 1,400 - Bills - 400 - Other spending. `node test/test-bill-paid-at-actual.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const { loadStackPage } = require('./lib/budget-page-harness');

const PAYEE = 'Invented hydro', LINK = 7001;
const BILL = { id: 'hydro', label: PAYEE, amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed', payee: PAYEE,
  rule: { lunchMoneyItemNames: [PAYEE], lunchMoneyRecurringIds: [String(LINK)] } };
const TWIN = { ...BILL, id: 'cabin', label: 'Invented cabin hydro',
  rule: { lunchMoneyItemNames: ['Invented cabin hydro'], lunchMoneyRecurringIds: ['7002'] } };
const note = { notes: 'bill paid: ' + PAYEE }, link = { raw: { recurring_id: LINK } };
const paid = (amount, date, tie = {}) => ({ account: 'chequing-a', amount, date, category: 'Utilities', payee: PAYEE, ...tie });
const split = ['2026-07', '2026-08', '2026-09'].flatMap(month => [paid(40, month + '-12'), paid(50, month + '-13')]);
const past = ['2026-07-12', '2026-08-12', '2026-09-12'].map(date => paid(90, date));
const ranged = past.map((row, i) => ({ ...row, amount: [66, 90, 98][i] }));

async function read(rows, { bills = [BILL], history = [], fixed = false, day = '2026-10-14', start = '2026-10-09', spentOn = '2026-10-10' } = {}) {
  const w = H.baseWorld(day);
  w.bills = structuredClone(bills);
  const all = [...['2026-10-09', '2026-10-23'].map(date => ({ account: 'chequing-a', amount: -1400, date, category: 'Payroll', payee: 'Invented employer' })),
    { account: 'chequing-b', amount: 300, date: spentOn, category: 'Groceries', payee: 'Invented grocer' },
    { account: 'chequing-b', amount: 100, date: spentOn, category: 'Restaurants', payee: 'Invented cafe' }, ...rows];
  w.transactions = all.filter(row => row.date <= day).map((row, i) => H.lm({ id: 600000 + i, ...row }));
  if (history.length) w.amountHistory = { transactions: history.map((row, i) => H.lm({ id: 700000 + i, ...row })) };
  if (day >= '2026-10-23') w.planPatch = plan => { plan.opening.priorAsOf = '2026-10-23'; };
  H.productionOpening(w);
  const payload = H.rawPayload(w), at = day + 'T18:00:00Z';
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  const { data } = Live.fromObservation({ payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] });
  if (fixed) data.plan.bills.find(bill => bill.id === BILL.id).amountFixed = true;
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(period => period.start === start);
  page.selectPeriod(start);
  const card = page.blockHtml('cards').match(/<details\b[^>]*data-stack-card="bills"[\s\S]*?<\/details>/)[0];
  const printed = [...card.matchAll(/<li\b[^>]*sc-bill[\s\S]*?<\/li>/g)].map(m => m[0].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
  const other = (view.stackSummary.budgetRows || view.householdBudget).filter(row => ['other-spending', 'shopping'].includes(row.id))
    .reduce((sum, row) => sum + (row.spent || 0), 0);
  return [printed.join(' + ').replaceAll('Invented ', '').replace(' …', ''), view.stackSummary.bills.other, other, view.stackSummary.surplus.amount];
}

for (const [name, rows, options, expected] of [
  ['84 with the note', [paid(84, '2026-10-12', note)], {}, ['hydro Paid Oct 12 $84 ✓', 84, 0, 916]],
  ['84 with the note, a day late', [paid(84, '2026-10-13', note)], {}, ['hydro Paid Oct 13 $84 ✓', 84, 0, 916]],
  ['84 by the recurring link', [paid(84, '2026-10-12', link)], {}, ['hydro Paid Oct 12 $84 ✓', 84, 0, 916]],
  ['84 by payee history only', [paid(84, '2026-10-12')], { history: past }, ['hydro Paid Oct 12 $84 ✓', 84, 0, 916]],
  ['81 by payee history only, 10 percent below the plan', [paid(81, '2026-10-12')], { history: past }, ['hydro Paid Oct 12 $81 ✓', 81, 0, 919]],
  ['80 by payee history only, further below', [paid(80, '2026-10-12')], { history: past }, ['hydro Due Oct 12 $90', 90, 80, 830]],
  ['70 by payee history only, earlier payments from 66 to 98', [paid(70, '2026-10-12')], { history: ranged }, ['hydro Paid Oct 12 $70 ✓', 70, 0, 930]],
  ['65 by payee history only, earlier payments from 66 to 98', [paid(65, '2026-10-12')], { history: ranged }, ['hydro Due Oct 12 $90', 90, 65, 845]],
  ['84 by the recurring link, last line "bill not verified"', [paid(84, '2026-10-12', { ...link, notes: 'bill verified\nbill not verified' })], { history: past }, ['hydro Due Oct 12 $90', 90, 84, 826]],
  ['97 with the note', [paid(97, '2026-10-12', note)], {}, ['hydro Paid Oct 12 $97 ✓', 97, 0, 903]],
  ['40 and 50 with the note', [paid(40, '2026-10-12', note), paid(50, '2026-10-13', note)], {}, ['hydro Paid Oct 13 $90 ✓', 90, 0, 910]],
  ['40 and 50 by the recurring link', [paid(40, '2026-10-12', link), paid(50, '2026-10-13', link)], {}, ['hydro Paid Oct 13 $90 ✓', 90, 0, 910]],
  ['40 and 50 by payee history', [paid(40, '2026-10-12'), paid(50, '2026-10-13')], { history: past }, ['hydro Paid Oct 13 $90 ✓', 90, 0, 910]],
  ['30 and 40 at the same payee are not the usual 90', [paid(30, '2026-10-12'), paid(40, '2026-10-13')], { history: past }, ['hydro Due Oct 12 $90', 90, 70, 840]],
  ['84 with no tie', [paid(84, '2026-10-12', { payee: 'Invented hardware shop' })], {}, ['hydro Due Oct 12 $90', 90, 84, 826]],
  ['84 pending with the note (OD-089)', [paid(84, '2026-10-12', { ...note, pending: true })], {}, ['hydro $84 ✓', 84, 0, 916]],
  ['84 for one of two bills with one payee', [paid(84, '2026-10-12')], { history: past, bills: [BILL, TWIN] },
    ['cabin hydro Due Oct 12 $90 + hydro Due Oct 12 $90', 180, 84, 736]],
  ['40, the bill was always paid whole', [paid(40, '2026-10-12', note)], { history: past }, ['hydro Paid Oct 12 $40 ✓', 40, 0, 960]],
  ['40, the bill is usually paid in two pieces', [paid(40, '2026-10-12', note)], { history: split }, ['hydro Paid $40 · Left $50 $90', 90, 0, 910]],
  ['40 by payee history, usually two pieces', [paid(40, '2026-10-12')], { history: split }, ['hydro Paid $40 · Left $50 $90', 90, 0, 910]],
  ['40 and 44, usually two pieces', [paid(40, '2026-10-12', note), paid(44, '2026-10-13', note)], { history: split }, ['hydro Paid Oct 13 $84 ✓', 84, 0, 916]],
  ['40, then 50 nine days later', [paid(40, '2026-10-12', note), paid(50, '2026-10-21', note)], { history: split, day: '2026-10-21' }, ['hydro Paid Oct 21 $90 ✓', 90, 0, 910]],
  ['40 on a bill marked fixed', [paid(40, '2026-10-12', note)], { fixed: true }, ['hydro Paid $40 · Left $50 $90', 90, 0, 910]],
]) test(name, async () => assert.deepEqual(await read(rows, options), expected));

test('40 before the payday and 50 after it are one bill, in the period that owed it', async () => {
  const rows = [paid(40, '2026-10-21', note), paid(50, '2026-10-24', note)];
  const options = { bills: [{ ...BILL, day: 22 }], day: '2026-10-24', spentOn: '2026-10-23' };
  assert.deepEqual(await read(rows, { ...options, start: '2026-10-23' }), ['', 0, 0, 1000]);
  assert.deepEqual((await read(rows, options)).slice(0, 3), ['hydro Paid Oct 24 $90 ✓', 90, 0]);
});
