'use strict';
/* D136 for a "two legs, one leg settles" bill rule: a bill always paid in two pieces reads "Paid 50, Left 38" after the first piece
 * and Paid 88 after the second, on the same or another day, also across a payday. Each piece counts once. The new period never
 * holds the rest. Another purchase there stays spending. Without earlier pieces, or at a shop that also sold other
 * things, nothing changes. Invented world: pay 1,000 every second Friday from Oct 9, Groceries 200 of 200 in each period, one bill
 * "Invented phone" 88 due the 3rd, 50 and 38 in every month from May. By hand: Surplus = 1,000 - 88 - 200 - Other spending.
 * `node test/test-bill-phone-two-pieces.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
// As test/lib/test-admission-b-world.js does: an invented engine commit, so a tree without git can save a close.
if (!require('node:fs').existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const History = require('../scripts/private-period-history');
const { loadStackPage } = require('./lib/budget-page-harness');

const PHONE = { id: 'phone', label: 'Invented phone', amount: 88, frequency: 'monthly', day: 3, confidence: 'confirmed', payee: 'Invented phone co',
  rule: { postingDateRule: 'covers-early-or-due-on-or-before-posting', settlesWhen: 'two-leg-sum', sameAccountSplitLegs: true, singleLegSettles: true } };
const paid = (amount, date, extra = {}) => ({ account: 'chequing-a', amount, date, category: 'Utilities', payee: 'Invented phone co', ...extra });
const PAST = ['05', '06', '07', '08', '09', '10'].flatMap(month => [paid(50, `2026-${month}-03`), paid(38, `2026-${month}-04`)]);
const MIXED = [...PAST, paid(45, '2026-08-20'), paid(45, '2026-09-25')];
// As the ledger agent leaves them: linked to an item that the rule does not name, and tagged; the two earlier pieces on one day.
const TIED = { raw: { recurring_id: 7004 }, tags: [{ id: 8813, name: 'bill verified' }] };
const NAMED = { recurring_id: 7005 };
const ONE_DAY = PAST.map(row => ({ ...paid(row.amount, row.date.slice(0, 8) + '03'), raw: TIED.raw }));
const PAYDAYS = ['2026-10-09', '2026-10-23', '2026-11-06', '2026-11-20', '2026-12-04', '2026-12-18', '2027-01-01'];

function input(rows, history, day, at) {
  const w = H.baseWorld(day), open = PAYDAYS.filter(date => date <= day).pop();
  w.budget = w.budget.slice(0, 1); w.budget[0].plannedPayday = 200;
  w.income[0].amount = 1000;
  w.bills = [structuredClone(PHONE)];
  if (rows[0]?.raw === NAMED) w.bills[0].rule.lunchMoneyRecurringIds = ['7005'];
  w.transactions = PAYDAYS.flatMap(date => [{ account: 'chequing-a', amount: -1000, date, category: 'Payroll', payee: 'Invented employer' },
    { account: 'chequing-b', amount: 200, date, category: 'Groceries', payee: 'Invented grocer' }]).concat(rows)
    .map((row, i) => H.lm({ id: 600000 + i, ...row })).filter(row => row.date <= day);
  w.amountHistory = { transactions: history.map((row, i) => H.lm({ id: 700000 + i, ...row })) };
  // Every card is known and owes nothing, so the close waits on no card.
  w.debts = ['travelvisa', 'cashback', 'tdcc', 'triangle', 'mbna'].map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving',
    secured: false, balance: 0, pending: 0, rate: 0.2, limit: 1000, evidenceDate: day }));
  w.accounts.push(...w.debts.map((card, i) => ({ id: card.id, providerId: 9101 + i, role: 'revolving-credit', collection: 'debts', label: card.label,
    value: 0, held: true, raw: { credit_limit: 1000 } })));
  w.planPatch = plan => {
    if (open > '2026-10-09') plan.opening.priorAsOf = open;
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...require('./fixtures/card-coverage-opening')('2026-10-09') };
  };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
// The page: [the bill's row, Other spending, Surplus].
async function page(rows, day, start, history = PAST) {
  const shown = await loadStackPage({ data: Live.fromObservation(input(rows, history, day, day + 'T18:00:00Z')).data });
  assert.equal(shown.status(), 'rendered');
  shown.selectPeriod(start);
  const card = shown.blockHtml('cards').match(/<details\b[^>]*data-stack-card="bills"[\s\S]*?<\/details>/)?.[0] || '';
  const bills = [...card.matchAll(/<li\b[^>]*sc-bill[\s\S]*?<\/li>/g)].map(m => m[0].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim());
  const view = shown.context().recommendation.payPeriodViews.find(period => period.start === start);
  const other = (view.stackSummary.budgetRows || view.householdBudget).filter(row => ['other-spending', 'shopping'].includes(row.id))
    .reduce((sum, row) => sum + (row.spent || 0), 0);
  return [bills.join(' + ').replaceAll('Invented phone ', ''), other, view.stackSummary.surplus.amount];
}
// The close a refresh would store on that morning (only a complete one is stored): its Surplus, else why not.
function close(rows, day) {
  const at = day + 'T07:01:00Z';
  const { sourceCompleteness, publication } = History.captureClosing(input(rows, PAST, day, at), { now: () => new Date(at) }).content;
  return sourceCompleteness.status === 'complete' ? publication.closeStackSurplus?.amount ?? 'stored without a Surplus' : sourceCompleteness.reasons.join(' ');
}

const PART = 'Paid $50 · Left $38 $88', NOV = [paid(50, '2026-11-03'), paid(38, '2026-11-04')], DEC = [paid(50, '2026-12-02'), paid(38, '2026-12-04')];
for (const [name, rows, day, start, expected, history] of [
  ['the first piece', NOV, '2026-11-03', '2026-10-23', [PART, 0, 712]],
  ['the second piece the next day', NOV, '2026-11-04', '2026-10-23', ['Paid Nov 4 $88 ✓', 0, 712]],
  ['the first piece, linked and tagged, the past pieces always on one day', NOV.map(row => ({ ...row, ...TIED })), '2026-11-03', '2026-10-23', [PART, 0, 712], ONE_DAY],
  ['the same after the second piece', NOV.map(row => ({ ...row, ...TIED })), '2026-11-04', '2026-10-23', ['Paid Nov 4 $88 ✓', 0, 712], ONE_DAY],
  ['the first piece a day early', DEC, '2026-12-02', '2026-11-20', [PART, 0, 712]],
  ['the second piece after the payday, in the bill\'s own period', DEC, '2026-12-04', '2026-11-20', ['Paid Dec 4 $88 ✓', 0, 712]],
  ['the second piece after the payday, in the new period', DEC, '2026-12-17', '2026-12-04', ['', 0, 800]],
  ['50 and a 30 that is unlike any earlier piece', [NOV[0], paid(30, '2026-11-04')], '2026-11-05', '2026-10-23', [PART, 30, 682]],
  ['45 and 38 on one day in a cheaper month', [paid(45, '2026-11-03'), paid(38, '2026-11-03')], '2026-11-05', '2026-10-23', ['Paid Nov 3 $83 ✓', 0, 717]],
  ['the whole bill at once, and another 50 there', [paid(88, '2026-11-03'), paid(50, '2026-11-04')], '2026-11-05', '2026-10-23', ['Paid Nov 3 $88 ✓', 50, 662]],
  ['the first piece, and a 70 that is more than the rest', [NOV[0], paid(70, '2026-11-04')], '2026-11-05', '2026-10-23', [PART, 70, 642]],
  ['both pieces, and another 20 there', [...NOV, paid(20, '2026-11-05')], '2026-11-05', '2026-10-23', ['Paid Nov 4 $88 ✓', 20, 692]],
  ['50 linked to the item that the rule names and a plain 38, no past', [{ ...NOV[0], raw: NAMED }, NOV[1]], '2026-11-05', '2026-10-23', ['Paid Nov 4 $88 ✓', 0, 712], []],
  ['one piece of a bill with no past', [NOV[0]], '2026-11-05', '2026-10-23', ['Due Nov 3 $88', 0, 712], []],
  ['one piece at a shop that also sold other things', [NOV[0]], '2026-11-05', '2026-10-23', ['Due Nov 3 $88', 0, 712], MIXED],
]) test('two pieces: ' + name, async () => assert.deepEqual(await page(rows, day, start, history), expected));

// A bill still open at the close: how that close is stored is the saved-history suites' subject. Here: a Surplus it stores is the right one.
const storedRight = (saved, surplus) => assert.ok(typeof saved === 'string' || saved === surplus, 'the close stored ' + saved + ', not ' + surplus);
test('the payday between the two pieces: the new period holds nothing, and a close stores no other Surplus than 712', async () => {
  assert.deepEqual(await page([DEC[0]], '2026-12-04', '2026-12-04'), ['', 0, 800]);
  storedRight(close([DEC[0]], '2026-12-04'), 712);
  storedRight(close([DEC[0], { ...DEC[1], pending: true }], '2026-12-04'), 712);
  assert.equal(close(DEC, '2026-12-04'), 712);
});
