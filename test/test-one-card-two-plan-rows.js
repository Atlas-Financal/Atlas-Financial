'use strict';
// #2386, points 1 and 2 (acceptance table of 2026-12-27): one card with two rows in the plan. Invented figures only.
//   continuesRow: a new row for the same card is planned at the older row's last statement minimum until its own statement comes
//     (owner, #821 7551983625). Red before: 15.00 or 50.00 planned instead of 35.00, and with 50.00 the finished period was never saved.
//   paysMinimum: a recurring payment that pays this month's minimum leaves once, with its own amount (#2307 7594141358 (c)).
//     Red before: 95.00 instead of 60.00, and the finished period was never saved.
// Without a link nothing is guessed from the card and the dates ((a) of the same ruling).
// Parts 1 and 2 run the real reading, plan, page scripts and saver; part 3 asks the one occurrence reader.
const assert = require('node:assert/strict');
const F = require('./fixtures/saved-history-household');
const Live = require('../scripts/live-plan');
const Forecast = require('../public/forecast');
const { CARDS: [CARD, OTHER], CARDNAME } = require('./lib/refresh-household/house');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
const START = '2026-10-09', PROVIDER = 9101;

const statement = (day, minimum) => ({ scheduledDate: day, dueDate: day, minimum, currency: 'cad', confidence: 'confirmed' });
const row = o => ({ label: 'Invented ' + o.id, debtId: CARD, effect: 'payment', frequency: 'monthly', confidence: 'estimated', payingAccount: 'chequing-a', ...o });
const SEPTEMBER = [statement('2026-09-20', 35)];
const OLD = row({ id: 'old', day: 20, amount: 30, firstDue: '2026-08-20', lastDue: '2026-09-20', statementOccurrences: SEPTEMBER });
const fresh = o => [OLD, row({ id: 'new', day: 20, firstDue: '2026-10-20', continuesRow: 'old', ...o })];
const ONE = row({ id: 'minimum', day: 20, amount: 30, statementOccurrences: SEPTEMBER });
const LINK = { row: 'minimum', paidIn: '2026-10', dueIn: '2026-10' };
const recurring = o => [ONE, row({ id: 'recurring', day: 19, amount: 60, confidence: 'confirmed', paysMinimum: LINK, ...o })];

// Pay 1,400.00 on Oct 9 and 23, Budget 300.00 of which 260.00 is spent, one card that owes 900.00 with nothing bought on it.
function reading(day, { rows, pays }) {
  const seen = pays.filter(([date]) => date <= day), owed = 900 - seen.reduce((sum, [, amount]) => sum + amount, 0), { lm } = F.H;
  return F.household({ day, tweak(w) {
    w.budget = w.budget.slice(0, 1); w.obligations = JSON.parse(JSON.stringify(rows));
    w.accounts.push({ id: CARD, providerId: PROVIDER, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: owed });
    w.debts = [{ id: CARD, label: 'Invented card', structure: 'Revolving', secured: false, balance: owed, pending: 0, rate: 0, limit: 2000, statementCloseDay: 25 }];
    w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
      opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } }; };
    if (day >= '2026-10-11') w.transactions.push(lm({ date: '2026-10-11', amount: 260, account: 'chequing-b', category: 'Groceries', payee: 'Invented grocer' }));
    seen.forEach(([date, amount], n) => w.transactions.push(
      lm({ id: 63100 + 2 * n, date, amount, account: 'chequing-a', category: 'Transfer', payee: 'TFR-TO C/C', notes: 'card payment: ' + CARDNAME[CARD], raw: { category_name: 'Credit Card Payment' } }),
      lm({ id: 63101 + 2 * n, date, amount: -amount, account: CARD, providerAccountId: PROVIDER, payee: 'PAYMENT - THANK YOU', raw: { category_name: 'Credit Card Payment' } })));
  } });
}
async function shown(day, c) {
  const page = await loadStackPage({ data: Live.fromObservation(reading(day, c)).data }); page.selectPeriod(START);
  const text = stripMarkup(page.sandbox.StackWaterfall.html(page.context(), { creditOpen: true })).replace(/\s+/g, ' ');
  return [page.context().recommendation.payPeriodViews.find(v => v.start === START).stackSummary.surplus.amount, (text.match(/Invented card (\S+ \/ \S+)/) || [])[1]];
}
async function saved(c) {
  const book = F.archive();
  for (const day of ['2026-10-10', '2026-10-14', '2026-10-22', '2026-10-24']) await F.visit(reading(day, c), book);
  return book.closes(START).map(r => r.content.publication.closeStackSurplus.amount);
}

// name, rows, payments, [running Oct 14, Credit line], [finished Oct 24, Credit line], saved
const TABLE = [
  ['1 new row planned at 15', fresh({ amount: 15 }), [['2026-10-20', 35]], [1065, '$0 / $35'], [1105, '$35 / $35'], 1105],
  ['2 new row planned at 50', fresh({ amount: 50 }), [['2026-10-20', 35]], [1065, '$0 / $35'], [1105, '$35 / $35'], 1105],
  ['3 recurring 60 pays the 35', recurring(), [['2026-10-19', 60]], [1040, '$0 / $60'], [1080, '$60 / $60'], 1080],
  ['4 extra 60, no link', recurring({ day: 21, paysMinimum: undefined }), [['2026-10-20', 35], ['2026-10-21', 60]], [1005, '$0 / $95'], [1045, '$95 / $95'], 1045],
  ['5 new row with its own statement of 55', fresh({ amount: 15, statementOccurrences: [statement('2026-10-20', 55)] }), [['2026-10-20', 55]], [1045, '$0 / $55'], [1085, '$55 / $55'], 1085],
  // The recurring 60 and a separate 35 both really left: 1,400 - 300 - 95 can only be told once they are there, 1,400 - 260 - 95 at the end.
  ['6 the linked 60 and a separate 35 both paid', recurring(), [['2026-10-19', 60], ['2026-10-20', 35]], [1040, '$0 / $60'], [1045, '$95 / $60'], 1045],
];
const plan = (rows, extra) => ({ income: [{ id: 'seaspan', label: 'Seaspan', amount: 1400, frequency: 'biweekly', anchor: START, confidence: 'confirmed' }], obligations: rows, ...extra });
const month = (rows, id, m = '2026-10') => Forecast.obligationOccurrences(rows.find(r => r.id === id), m + '-01', m + '-28', null, plan(rows)).map(o => o.amount);

(async () => {
  for (const [name, rows, pays, running, finished, close] of TABLE) {
    assert.deepEqual(await shown('2026-10-14', { rows, pays }), running, name + ': running');
    assert.deepEqual(await shown('2026-10-24', { rows, pays }), finished, name + ': finished');
    assert.deepEqual(await saved({ rows, pays }), [close], name + ': saved');
  }
  assert.ok(Forecast.spendingCycle(plan([]), START), 'the plan of part 3 has pay periods');
  // continuesRow
  assert.deepEqual(month(fresh({ amount: 15 }), 'new'), [35]);
  assert.deepEqual(month(fresh({}), 'new'), [35], 'a new row without an amount of its own');
  assert.deepEqual(month([{ ...OLD, id: 'oldest', firstDue: '2026-07-20', lastDue: '2026-08-20', statementOccurrences: [statement('2026-08-20', 35)] },
    { ...OLD, firstDue: '2026-09-20', statementOccurrences: undefined, continuesRow: 'oldest' }, fresh({ amount: 15 })[1]], 'new'), [35], 'over a middle row without a statement');
  assert.deepEqual(month(fresh({ amount: 15, statementOccurrences: [statement('2026-10-20', 55)] }), 'new', '2026-11'), [55], 'its own statement is nearer than the older row\'s');
  assert.deepEqual(month([{ ...OLD, statementOccurrences: [{ ...SEPTEMBER[0], minimum: 'x' }] }, fresh({ amount: 15 })[1]], 'new'), [null], 'an unreadable last statement stays unknown');
  for (const [why, rows, own] of [
    ['no link', fresh({ amount: 15, continuesRow: undefined }), 15],
    ['a link to no row', fresh({ amount: 15, continuesRow: 'gone' }), 15],
    ['a link to itself', fresh({ amount: 15, continuesRow: 'new' }), 15],
    ['another card', [{ ...OLD, debtId: OTHER }, fresh({ amount: 15 })[1]], 15],
    ['the older row still runs', [{ ...OLD, lastDue: '2026-10-20' }, fresh({ amount: 15 })[1]], 15],
    ['two rows continue the older one', [...fresh({ amount: 15 }), row({ id: 'also', day: 20, firstDue: '2026-10-20', amount: 15, continuesRow: 'old' })], 15],
    ['an explicit zero', fresh({ amount: 0 }), 0],
    ['a dated amount', fresh({ amount: 15, amountSchedule: [{ from: '2026-10-01', until: '2027-01-01', amount: 22 }] }), 22],
  ]) assert.deepEqual(month(rows, 'new'), [own], why);
  // paysMinimum
  assert.deepEqual(month(recurring(), 'minimum'), []);
  assert.deepEqual(month(recurring(), 'recurring'), [60], 'the payment keeps its own amount');
  assert.deepEqual(month(recurring({ amount: 35 }), 'minimum'), [], 'a payment of exactly the minimum');
  assert.deepEqual(month([{ ...ONE, day: 2, statementOccurrences: [statement('2026-10-02', 35)] }, recurring({ day: 30, paysMinimum: { ...LINK, dueIn: '2026-11' } })[1]], 'minimum', '2026-11'), [], 'Oct 30 pays Nov 2, one pay period');
  for (const [why, rows, m] of [
    ['no link', recurring({ paysMinimum: undefined })],
    ['a payment below the minimum', recurring({ amount: 20 })],
    ['another card', recurring({ debtId: OTHER })],
    ['a payment that has ended', recurring({ lastDue: '2026-09-19' })],
    ['a link that starts next month', recurring({ paysMinimum: { ...LINK, paidIn: '2026-11', dueIn: '2026-11' } })],
    ['an unreadable link', recurring({ paysMinimum: { ...LINK, paidIn: '2026-13' } })],
    ['two payments for one month', [...recurring(), row({ id: 'second', day: 18, amount: 60, paysMinimum: LINK })]],
    // Nov 19 is before payday and Nov 20 after it. Whether that payment was really sent cannot be seen here, so the minimum stays.
    ['a payment of another pay period', recurring(), '2026-11'],
  ]) assert.deepEqual(month(rows, 'minimum', m), [35], why);
  console.log('one card, two plan rows: 6 cases by hand on the page and in the save, and the link controls: all passed');
})().catch(e => { console.error(e); process.exitCode = 1; });
