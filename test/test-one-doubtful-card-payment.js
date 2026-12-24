'use strict';
/* One doubtful payment to a card never hides what Bills provably paid it.
 * Savings sends a card money with a bare transfer text and no note. Nothing says what it met, so it releases nothing, and it is no cash
 * of Bills, so it takes nothing off (Amendments 3.7 and 3.11). The payments Bills made with a note stay proven beside it: they come off
 * in full, less the larger of the card's purchases in the Budget and its minimum (3.8). By hand, in the open pay period:
 *   Surplus = 1500 income - 200 Budget - (the larger of 60 minimum, purchases and what Bills paid, less the purchases in the Budget)
 * The saved close holds no unspent Budget: 1500 - the larger of the three.
 *
 * Invented world: pay period 2026-10-09 to 10-22, pay 1,000 on Oct 9 and 500 on Oct 13, one Travel Visa with 60 due on Oct 21.
 * `node test/test-one-doubtful-card-payment.js`
 */
const assert = require('node:assert/strict');
const H = require('./acceptance/harness'), Live = require('../scripts/live-plan'), F = require('../public/forecast');
const History = require('../scripts/private-period-history'), Pg = require('../scripts/private-period-history-postgres');

const CARD = 'travelvisa', BILLS = 'chequing-a', START = '2026-10-09', date = day => '2026-10-' + String(day).padStart(2, '0');
const NOTE = 'card payment: Travel Visa', BOTH = NOTE + '\nminimum: TD Travel Visa, 2026-10-08 statement';
// One payment: what the paying account shows, and what the card shows.
const pay = (day, amount, from = BILLS, notes = BOTH, extra = {}) => [
  { day, account: from, amount, category: 'Transfer', payee: 'AB123 TFR-TO C/C', notes, ...extra },
  { day, account: CARD, amount: -amount, category: 'Transfer', payee: 'PAYMENT - THANK YOU', ...extra }];
const savings = (day = 11, amount = 60, notes = null) => pay(day, amount, 'savings', notes);
const buy = (day, amount) => [{ day, account: CARD, amount, category: 'Groceries', payee: 'Invented market' }];

function observation(today, rows, { read = null, planned = 200, minimum = 60, edit } = {}) {
  const w = H.baseWorld(date(today)), at = date(today) + 'T17:00:00.000Z';
  w.income[0].amount = 1000;
  w.income.push({ id: 'second', label: 'Invented second pay', frequency: 'biweekly', anchor: date(13), amount: 500, confidence: 'confirmed' });
  w.identityRules.push({ eventId: 'second', payeePattern: 'Invented school', atlasAccountId: BILLS, direction: 'credit' });
  w.budget = w.budget.slice(0, 1);
  w.budget[0].plannedPayday = planned;
  w.debts = [{ id: CARD, label: 'Invented Travel Visa', structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: .2,
    limit: 5000, evidenceDate: date(today), statementCloseDay: 8 }];
  w.accounts.push({ id: CARD, providerId: 9101, role: 'revolving-credit', collection: 'debts', label: 'Invented Travel Visa', value: 500,
    held: true, balanceDate: date(today), raw: { credit_limit: 5000 } });
  w.obligations = !minimum ? [] : [{ id: 'travel', label: 'Invented minimum', debtId: CARD, effect: 'payment', frequency: 'once', date: date(21), amount: minimum,
    payingAccount: BILLS, confidence: 'confirmed', ...(read ? { statementOccurrences: [{ scheduledDate: date(21), dueDate: date(21),
      minimum, currency: 'cad', confidence: 'confirmed', paymentsReflectedThrough: date(read) }] } : {}) }];
  let id = 60000;
  const income = [9, 23].flatMap(day => [{ day, account: BILLS, amount: -1000, category: 'Payroll', payee: 'Invented employer' },
    { day: day + 4, account: BILLS, amount: -500, category: 'Payroll', payee: 'Invented school' }]);
  for (const { day, ...row } of [...income, ...rows.flat()].filter(row => row.day <= today)) {
    const account = w.accounts.find(one => one.id === row.account);
    w.transactions.push(H.lm({ id: ++id, date: date(day), providerAccountId: account.providerId, ...row }));
    account.value += row.account === CARD ? row.amount : -row.amount;
  }
  w.savingsPool = { value: w.accounts.find(one => one.id === 'savings').value };
  w.planPatch = plan => { plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', payDownOnly: ['triangle', 'mbna'],
    ...require('./fixtures/card-coverage-opening')(START) }; };
  edit?.(w, today);
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = at;
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: at, last_fetch: at, plaid_last_successful_update: at });
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
function open(rows, options) {
  const input = observation(20, rows, options), { data } = Live.fromObservation(input);
  return F.recommend(data.plan, date(20), F.budgetRecommendInputs(data)).payPeriodViews.find(view => view.start === START).stackSummary.surplus.amount;
}
function saved(rows, options) {
  const input = observation(23, rows, options);
  return Pg.project(History.captureClosing(input, { now: () => new Date(input.payload.fetchedAt) })).content.publication.closeStackSurplus.amount;
}

function proveOneDoubtfulPayment() {
  let checks = 0;
  const bills = [pay(14, 110), pay(15, 95)], unread = [savings()[0]];
  for (const [name, rows, hand, closed, options] of [
    ['110 and 95 from Bills', bills, 1095, 1295],
    ['60 from Savings nobody named, 110 and 95 from Bills', [savings(), ...bills], 1095, 1295],
    ['the same, Savings paid last', [...bills, savings(17)], 1095, 1295],
    ['the same, the card does not show the 60 yet', [unread, ...bills], 1095, 1295],
    ['60 from Savings nobody named, 110 from Bills', [savings(), bills[0]], 1190, 1390],
    ['60 from Savings nobody named, 110 and 95 with the card line alone', [savings(), pay(14, 110, BILLS, NOTE), pay(15, 95, BILLS, NOTE)], 1095, 1295],
    ['60 from Savings nobody named releases nothing: Bills pays the minimum', [savings(), pay(14, 60)], 1240, 1440],
    ['60 from Savings nobody named releases nothing: 20 is still owing', [savings(), pay(14, 40)], 1240],
    ['100 bought, 60 from Savings nobody named, 110 and 95 from Bills', [buy(10, 100), savings(), ...bills], 1195, 1295],
    ['60 from Savings with its name, 110 and 95 from Bills', [savings(11, 60, BOTH), ...bills], 1095, 1295],
    // The issuer read the 60 after some payments: what came before it met none of it (3.8, 3.11).
    ['the 60 was read on Oct 12, before Bills paid', [savings(), ...bills], 1095, undefined, { read: 12 }],
    ['the 60 was read on Oct 16, after Bills paid', [savings(), ...bills], 1035, undefined, { read: 16 }],
    ['100 bought, 40 and 50 from Bills, the 60 read on Oct 16', [buy(10, 100), savings(), pay(14, 40), pay(15, 50)], 1250, undefined, { read: 16 }],
  ]) {
    assert.equal(open(rows, options), hand, name + ', open pay period'); checks++;
    if (closed !== undefined) { assert.equal(saved(rows, options), closed, name + ', saved close'); checks++; }
  }
  console.log(checks + ' checks passed');
}
if (require.main === module) proveOneDoubtfulPayment();
module.exports = { observation, open, saved, pay, savings, buy, NOTE, BOTH };
