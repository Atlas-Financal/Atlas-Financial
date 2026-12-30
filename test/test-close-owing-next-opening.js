'use strict';
// OD-055, Amendments 3.8 and 3.11: what a finished pay period says is still owing on a card's minimum is exactly what the next period opens
// with, once, on the page and in the saved close. What was sent before the statement closed pays none of it.
// By hand: pay 1,400 every second Friday, Budget 400, minimum 60 due Oct 22, statement Oct 14, groceries 100 on the card on Oct 12.
//   The close of Oct 9 to 22: all that was sent repays the 100 bought, so 1,400 - 100 = 1,300, whatever is left of the minimum.
//   The next period: 1,400 - 400 = 1,000, less the part of what is left that is more than the purchases still owed (3.8).
//     20 on Oct 10 and 40 on Oct 18     1,300, 20 owing    1,000: 40 of the purchases is still owed as well
//     60 on Oct 10                      1,300, 60 owing      980: 40 is still owed
//     60 on Oct 18                      1,300, nothing     1,000
// The same minimum due Oct 28, partly or wholly paid before the payday of Oct 23. The period the money left takes it off; the close of
// Oct 23 to Nov 5 holds only the rest, never the 60 again (3.11):
//     40 on Oct 18 and 20 on Oct 26                      1,400 - 40 = 1,360, then 1,400 - 20 = 1,380
//     the same, 100 bought on Oct 27                     1,360, then 1,400 - the larger of 100 and 20 = 1,300
//     Savings pays 40, Bills 20 on Oct 26                1,400, then 1,380
//     40 on Oct 18 and the whole 60 on Oct 26            1,360, then 1,400 - 60 = 1,340
//     Savings pays the 60 on Oct 18                      1,400, then 1,400
// Invented data only. `node test/test-close-owing-next-opening.js`
const test = require('node:test'), assert = require('node:assert/strict');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness'), F = require('../public/forecast'), Live = require('../scripts/live-plan');
const History = require('../scripts/private-period-history'), Pg = require('../scripts/private-period-history-postgres');

const PAYDAYS = ['2026-10-09', '2026-10-23', '2026-11-06'], CARD = 9101;
const row = ({ account, ...fields }) => H.lm(account === 'card' ? { ...fields, account: 'none', providerAccountId: CARD } : { ...fields, account });
const paid = (day, amount, from = 'chequing-a') => [
  { account: from, amount, date: '2026-10-' + day, category: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' },
  { account: 'card', amount: -amount, date: '2026-10-' + day, category: 'Transfer', payee: 'PAYMENT - THANK YOU' }];

// The evening of the payday that ends the period, with everything posted by then.
function read(payments, DUE = '2026-10-22', NEXT = PAYDAYS[1], bought = '2026-10-12') {
  const AT = NEXT + 'T12:01:00Z', CLOSED = PAYDAYS[PAYDAYS.indexOf(NEXT) - 1];
  const w = H.baseWorld(NEXT);
  w.debts = [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: .2, limit: 5000, evidenceDate: NEXT, statementCloseDay: 14 }];
  w.accounts.push({ id: 'travelvisa', providerId: CARD, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 500, held: true, raw: { credit_limit: 5000 } });
  w.obligations = [{ id: 'invented-min', label: 'Invented minimum', debtId: 'travelvisa', effect: 'payment', frequency: 'once', date: DUE, amount: 60, payingAccount: 'chequing-a', confidence: 'confirmed',
    statementOccurrences: [{ scheduledDate: DUE, dueDate: DUE, minimum: 60, currency: 'cad', confidence: 'confirmed' }] }];
  w.transactions = [...PAYDAYS.map(date => ({ date, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' })),
    ...(bought ? [{ account: 'card', amount: 100, date: bought, category: 'Groceries', payee: 'Invented grocer' }] : []), ...payments].filter(one => one.date <= NEXT).map(row);
  w.planPatch = p => { p.opening.priorAsOf = NEXT; p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', ...require('./fixtures/card-coverage-opening')(PAYDAYS[0]) }; };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = AT;
  for (const account of payload.plaid_accounts) account.balance_last_update = AT;
  const input = { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
  const record = Pg.project(History.captureClosing(input, { now: () => new Date(AT) }));
  // The page that evening, without and with the saved close.
  const page = history => {
    const { data } = Live.fromObservation(JSON.parse(JSON.stringify({ payload, data: input.data, accountMap: input.accountMap, identity: input.identity })));
    data.periodHistory = history;
    const views = F.recommend(data.plan, NEXT, F.budgetRecommendInputs(data)).payPeriodViews;
    return { closed: views.find(v => v.start === CLOSED), next: views.find(v => v.start === NEXT) };
  };
  return { saved: record.content.publication, pages: [page([]), page([record])] };
}
const owing = view => view.bills.filter(b => b.id === 'invented-min').reduce((sum, b) => sum + (b.status === 'PAID' ? 0 : b.remaining), 0);
const opens = view => view.bills.filter(b => b.carriedRemainder).reduce((sum, b) => sum + b.remaining, 0);

for (const [what, payments, close, left, next] of [
  ['20 before the statement, 40 after it', [...paid('10', 20), ...paid('18', 40)], 1300, 20, 1000],
  ['all 60 before the statement', paid('10', 60), 1300, 60, 980],
  ['all 60 after it', paid('18', 60), 1300, 0, 1000],
]) test(what, () => {
  const { saved, pages } = read(payments);
  assert.deepEqual([saved.closeStackSurplus?.amount, owing(saved)], [close, left], 'the saved close: Surplus, still owing');
  pages.forEach((page, i) => assert.deepEqual([owing(page.closed), opens(page.next), page.next.stackSummary.surplus.amount], [left, left, next],
    'the page ' + (i ? 'with' : 'without') + ' the saved close: still owing, what the next period opens with, its Surplus'));
});

for (const [what, payments, first, second, bought] of [
  ['40 before the payday, 20 after it', [...paid('18', 40), ...paid('26', 20)], 1360, 1380],
  ['the same, 100 bought after it', [...paid('18', 40), ...paid('26', 20)], 1360, 1300, '2026-10-27'],
  ['Savings 40 before the payday, Bills 20 after it', [...paid('18', 40, 'savings'), ...paid('26', 20)], 1400, 1380],
  ['40 before the payday, the whole 60 after it', [...paid('18', 40), ...paid('26', 60)], 1360, 1340],
  ['Savings 60 before the payday', paid('18', 60, 'savings'), 1400, 1400],
]) test('due after the payday: ' + what, () => {
  const [one, two] = PAYDAYS.slice(1).map(payday => read(payments, '2026-10-28', payday, bought || null).saved);
  assert.deepEqual([one.closeStackSurplus?.amount, two.closeStackSurplus?.amount, owing(two)], [first, second, 0], 'both saved closes, still owing');
});
