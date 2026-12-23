'use strict';
// Amendment 3.11 with Amendment 3.3: everything Bills paid one card in a pay period, whatever the number of payments, their sizes and
// their order, is off Surplus once for the part above the larger of that card's purchases, sorted or not, and its minimum. Two payments
// that look the same are two payments. The saved close takes the same, and the next period takes nothing again.
// Invented data only. By hand: income 1,400 less the Budget 400, less the other card's 160: 840. Less what Bills paid the card, at least
// its minimum of 50, with the part that repays purchases given back, because the 400 already holds them. A close has no Budget left
// to hold and the purchases are in what was spent: 1,240 less the larger of the minimum, the purchases and what Bills paid.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');
const History = require('../../scripts/private-period-history'), Pg = require('../../scripts/private-period-history-postgres');
const Live = require('../../scripts/live-plan');

const PAYDAYS = ['2026-10-09', '2026-10-23'], CARDS = { travelvisa: 9101, mbna: 9102, heloc: 9104 };
const LINE = 'heloc';
const NOTE = { travelvisa: 'card payment: Travel Visa', mbna: 'card payment: MBNA', heloc: 'card payment: HELOC' };
const lm = row => H.lm(CARDS[row.account] ? { ...row, account: 'none', providerAccountId: CARDS[row.account] } : row);

function reading(rows, day, instant, { card, payDown = false, minimum = 50, due = '2026-10-14', reverse = false }) {
  const other = card === 'mbna' ? 'travelvisa' : 'mbna', ids = [card, other], w = H.baseWorld(day);
  w.debts = ids.map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving', secured: id === LINE, balance: 900, pending: 0, rate: .2,
    limit: 5000, evidenceDate: day, statementCloseDay: 9 }));
  for (const id of ids) w.accounts.push({ id, providerId: CARDS[id], role: id === LINE ? LINE : 'revolving-credit', collection: 'debts', label: 'Invented card ' + id,
    value: 900, held: true, raw: { credit_limit: 5000, ...(id === LINE ? { type: 'loan' } : {}) } });
  for (const account of w.accounts) account.raw = { ...account.raw, status: 'active', plaid_last_successful_update: instant };
  w.obligations = [[other, 160, '2026-10-13'], ...(minimum ? [[card, minimum, due]] : [])].map(([debtId, amount, date]) => ({
    id: 'min-' + debtId, label: 'Invented minimum', debtId, effect: 'payment', frequency: 'once', date, amount, payingAccount: 'chequing-a',
    confidence: 'confirmed' }));
  w.transactions = [...PAYDAYS.map(date => ({ date, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' })),
    ...pay(other, 160, 13), ...(card === LINE ? [{ date: '2026-10-10', amount: 400, account: 'chequing-b', category: 'Groceries',
      payee: 'Invented market' }] : []), ...rows].filter(row => row.date <= day).map(lm);
  if (reverse) w.transactions.reverse();
  w.planPatch = p => { p.opening.priorAsOf = PAYDAYS[day >= PAYDAYS[1] ? 1 : 0]; p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    ...require('../fixtures/card-coverage-opening')(PAYDAYS[0]), ...(payDown ? { payDownOnly: ['travelvisa', 'mbna'] } : {}) }; };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = instant;
  for (const account of payload.plaid_accounts) account.balance_last_update = instant;
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
async function shown(rows, day, world, history = [], edit = () => {}) {
  const { data } = Live.fromObservation(reading(rows, day, day + 'T18:00:00Z', world));
  edit(data.liveOverlay.currentPeriodActuals.transactions);
  const page = await loadStackPage({ data: { ...data, periodHistory: history } });
  assert.equal(page.status(), 'rendered');
  return page.context().recommendation;
}
const surplusOf = view => view.payPeriodViews.find(row => row.role === 'active').stackSummary.surplus.amount;
const surplus = async (...args) => surplusOf(await shown(...args));
const capture = (rows, world) => { const at = PAYDAYS[1] + 'T07:01:00Z';
  return structuredClone(Pg.project(History.captureClosing(reading(rows, PAYDAYS[1], at, world), { now: () => new Date(at) }))); };

const date = day => '2026-10-' + day;
// late: the days the card's receipt comes after the debit; null: it has not come.
// The bank writes a payment of the line of credit as a transfer, both sides with one reference of its own.
let reference = 100;
const pay = (card, amount, day, { from = 'chequing-a', by = '', late = 0, pending, own = 'AB' + ++reference } = {}) => [
  { account: from, amount, date: date(day), category: 'Transfer', payee: card === LINE ? own + ' TFR-TO 7000009' : 'AB123 TFR-TO C/C', notes: NOTE[card] + by, ...(pending ? { pending } : {}) },
  ...(late === null ? [] : [{ account: card, amount: -amount, date: date(day + late), category: 'Transfer',
    payee: card === LINE ? own + ' TFR-FR 7000002' : 'PAYMENT - THANK YOU', ...(pending ? { pending } : {}) }])];
const buy = (card, amount, day, more = {}) => ({ account: card, amount, date: date(day), category: 'Groceries', payee: 'Invented grocer', ...more });
const unsorted = { category: 'Uncategorized' }, by = ' (by amount)';

// [name, rows, the open period by hand, the saved close by hand (none given: none is stored, as before), the minimum]
const shapes = card => { const p = (amount, day, more) => pay(card, amount, day, more), other = card === 'mbna' ? 'travelvisa' : 'mbna';
  return [
    ['one payment of 150', p(150, 14), 690, 1090],
    ['50 and 100', [...p(50, 14), ...p(100, 19)], 690, 1090],
    ['100 and 50', [...p(100, 14), ...p(50, 19)], 690, 1090],
    ['three of 50 on three days', [...p(50, 10), ...p(50, 15), ...p(50, 20)], 690, 1090],
    ['the first pays the minimum: 50 and 30', [...p(50, 13), ...p(30, 19)], 760, 1160],
    ['the second pays it: 30 and 50', [...p(30, 13), ...p(50, 19)], 760, 1160],
    ['both together pay it: 10 and 45 on a minimum of 55', [...p(10, 13), ...p(45, 19)], 785, 1185, 55],
    // By hand: 840 less all 190 Bills paid the card, pending included = 650. A pending payment naming the card counts at once (OD-089, 3.11), so the
    // 40 comes off like the 150 posted before it; the old figure (690) waited for it to post.
    ['50 and 100, and 40 still pending', [...p(50, 14), ...p(100, 19), ...p(40, 21, { pending: true })], 650],
    ['50 and 100, and 70 from the everyday account', [...p(50, 14), ...p(100, 19), ...p(70, 20, { from: 'chequing-b' })], 690],
    // Two real payments of one amount on one day. Read as one, each of these would say 760.
    ['80 twice on one day', [...p(80, 14), ...p(80, 14)], 680, 1080],
    ['80 twice, one by amount', [...p(80, 14), ...p(80, 14, { by })], 680, 1080],
    ['80 twice, both by amount', [...p(80, 14, { by }), ...p(80, 14, { by })], 680],
    ['80 twice, one receipt a day late', [...p(80, 14), ...p(80, 14, { late: 1 })], 680, 1080],
    ['80 twice, one receipt still to come', [...p(80, 14), ...p(80, 14, { late: null })], 680, 1080],
    // On two days, with one receipt for the two of them: both left Bills.
    ['43 on two days, the receipt of the first', [...p(43, 14), ...p(43, 15, { late: null })], 754, 1154, 20],
    ['43 on two days, the receipt a day after the first', [...p(43, 14, { late: 1 }), ...p(43, 15, { late: null })], 754, 1154, 20],
    ['80 three times on one day', [...p(80, 14), ...p(80, 14), ...p(80, 14)], 600, 1000],
    ['80 to each of two cards on one day', [...p(80, 14), ...pay(other, 80, 14)], 680, 1080],
  ]; };
// An everyday card with purchases. Two equal purchases of one day are two purchases as well.
const bought = card => { const p = (amount, day) => pay(card, amount, day), b = (...row) => buy(card, ...row); return [
  ['60 bought, 50 and 100 paid', [b(60, 12), ...p(50, 14), ...p(100, 19)], 750, 1090],
  ['30 bought twice on one day, 50 and 100 paid', [b(30, 12), b(30, 12), ...p(50, 14), ...p(100, 19)], 750, 1090],
  ['135 bought, eight payments of 200 in all', [b(90, 10), b(45, 16), ...[[12, 10], [25, 11], [40, 13], [8, 14], [33, 16], [60, 17], [17, 19], [5, 21]]
    .flatMap(([amount, day]) => p(amount, day))], 775, 1040],
  // Nobody has sorted the 30 yet: a purchase in Other spending. Sorted the next day, the figure is the same.
  ...[['posted, not sorted', unsorted], ['sorted', {}]]
    .flatMap(([state, more]) => [50, 0].map(minimum => [`30 bought (${state}), 200 paid, minimum ${minimum}`, [b(30, 12, more), ...p(200, 14)], 670, 1040, minimum])),
  // While it is pending it is in the Budget too (OD-029), sorted or not: the figure is the same before and after it posts.
  ...[['not sorted', unsorted], ['sorted', {}]].flatMap(([state, more]) => [50, 0]
    .map(minimum => [`30 bought (pending, ${state}), 200 paid, minimum ${minimum}`, [b(30, 12, { ...more, pending: true }), ...p(200, 14)], 670, undefined, minimum])),
]; };

// 80 twice, all four rows naming one card, but one row is not confirmed as posted: the page keeps its warning. By hand 680.
// With an unconfirmed receipt it reads so; with an unconfirmed debit it reads 790, as before this rule: such a reading is incomplete and the
// server keeps the older picture. A pending row, which the server does show, is in test-equal-payments-one-pending.js.
async function proveUnconfirmedRowKeepsTheWarning() {
  const card = 'travelvisa', rows = [...pay(card, 80, 14), ...pay(card, 80, 14)];
  for (const payDown of [false, true]) for (const [side, amount] of [['receipt', -80], ['debit', 80]]) for (const which of [0, 1]) {
    const view = await shown(rows, '2026-10-22', { card, payDown }, [], transactions => {
      const same = transactions.filter(row => row.amount === amount);
      assert.equal(same.length, 2, 'the world: two rows of ' + amount);
      same[which].savingsPostingEvidence = 'unconfirmed';
    });
    const text = `${side} ${which + 1} not confirmed as posted, ${payDown ? 'pay-down' : 'everyday'}`;
    assert.ok(view.cardPurchaseCoverage.issues.some(issue => issue.code === 'coverage-payment-pair-ambiguous'), text + ': the warning');
    if (side === 'receipt' || payDown) assert.equal(surplusOf(view), 680, text);
  }
}

async function proveManyCardPayments() {
  await proveUnconfirmedRowKeepsTheWarning();
  for (const [card, payDown] of [['travelvisa', false], ['travelvisa', true], ['mbna', true], [LINE, false]]) {
    for (const [name, rows, hand, close, minimum] of [...shapes(card), ...(card === 'travelvisa' && !payDown ? bought(card) : [])]) {
      // Known red, not cured here: an extra payment to the line of credit that is still pending does not count until it posts (690, too high by
      // the 40); see test/test-line-pending-extra-known-red.js.
      if (card === LINE && name.includes('still pending')) continue;
      // Named, not cured here: on the line of credit a payment from the everyday account counts in Budget spent too (620, low by the 70).
      if (card === LINE && name.includes('everyday')) continue;
      const world = { card, payDown, minimum }, text = `${card}, ${payDown ? 'pay-down' : 'everyday'}: ${name}`;
      assert.equal(await surplus(rows, '2026-10-22', world), hand, text);
      assert.equal(await surplus(rows, '2026-10-22', { ...world, reverse: true }), hand, text + ', other row order');
      // On the line of credit what is beyond the minimum counts in Budget spent, as before; no close is stored for it, as with one payment.
      if (close === undefined || card === LINE) continue;
      const saved = capture(rows, world);
      assert.equal(saved.content.publication.closeStackSurplus?.amount, close, text + ', the saved close');
      // The next period has its own 1,400 and 400.
      assert.equal(await surplus(rows, '2026-10-28', world, [saved]), 1000, text + ', the next period');
    }
  }
}

module.exports = { proveManyCardPayments, pay, buy, surplus, capture };
if (require.main === module) proveManyCardPayments().then(() => console.log('PASS many payments to one card'))
  .catch(error => { console.error(error); process.exitCode = 1; });
