'use strict';
// TL D104/D107 (F3; rule 3.7 and amendment 3.8). A closed pay period gave a card minimum back whenever an account other than
// Bills paid it, also when that cash was the period's own income (everyday chequing), so the close saved a Surplus too high by
// the minimum. Only Savings gives it back in full; any other payer gives back just what the same card's purchases of the period
// deduct as well. The Bills account is such a payer too: a finished period takes the larger of the purchases and the minimum, never
// both (3.8), and what was paid beyond that larger one counts as well (3.11). Hand values: income 1,400 less max(purchases on the card, minimum 60), less other spending. Invented data only.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const History = require('../../scripts/private-period-history'), Pg = require('../../scripts/private-period-history-postgres');

const CLOSED = '2026-10-09', NEXT = '2026-10-23', AT = '2026-10-23T07:01:00Z';
const CARDS = { travelvisa: 9101, cashback: 9102 };
const lm = row => H.lm(CARDS[row.account] ? { ...row, account: 'none', providerAccountId: CARDS[row.account] } : row);

function savedSurplus(rows, cards = ['travelvisa'], { closes = 9, due = '2026-10-13', read = null, second = null, next = null } = {}) {
  const w = H.baseWorld(NEXT);
  w.debts = cards.map(id => ({ id, label: 'Invented card ' + id, structure: 'Revolving', secured: false, balance: 500, pending: 0,
    rate: .2, limit: 5000, evidenceDate: NEXT, ...(closes ? { statementCloseDay: closes } : {}) }));
  for (const id of cards) w.accounts.push({ id, providerId: CARDS[id], role: 'revolving-credit', collection: 'debts',
    label: 'Invented card ' + id, value: 500, held: true, raw: { credit_limit: 5000 } });
  w.obligations = [{ id: 'invented-min', label: 'Invented minimum', debtId: 'travelvisa', effect: 'payment', frequency: 'once',
    date: due, amount: 60, payingAccount: 'chequing-a', confidence: 'confirmed',
    ...(read ? { statementOccurrences: [{ scheduledDate: due, dueDate: due, minimum: 60, currency: 'cad', confidence: 'confirmed', paymentsReflectedThrough: read }] } : {}) }];
  if (second) w.obligations.push({ ...w.obligations[0], id: 'invented-min-2', date: second });
  w.transactions = [CLOSED, NEXT].map(date => lm({ date, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' }))
    .concat(rows.map(lm));
  w.planPatch = p => { p.opening.priorAsOf = NEXT; p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
    ...require('../fixtures/card-coverage-opening')(CLOSED) }; };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = AT;
  for (const account of payload.plaid_accounts) account.balance_last_update = AT;
  const input = { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
  const record=Pg.project(History.captureClosing(input,{now:()=>new Date(AT)}));
  if (next !== null) {
    const Live=require('../../scripts/live-plan'), F=require('../../public/forecast');
    const {data}=Live.fromObservation(structuredClone(input)); data.periodHistory=[record];
    const views=F.recommend(data.plan,NEXT,F.budgetRecommendInputs(data)).payPeriodViews;
    assert.equal(views.find(v=>v.start===NEXT).stackSummary.surplus.amount,next,'exact next-period reserve after reopening');
  }
  return record.content.publication.closeStackSurplus.amount;
}

const paid = (account, amount = 60) => [
  { account, amount, date: '2026-10-13', category: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' },
  { account: 'travelvisa', amount: -amount, date: '2026-10-13', category: 'Transfer', payee: 'PAYMENT - THANK YOU' }];
const buy = (amount, account = 'travelvisa') => ({ account, amount, date: '2026-10-12', category: 'Groceries', payee: 'Invented grocer' });

function proveClosedMinimumPayer() {
  const everyday = 'chequing-b', bills = 'chequing-a', on = (date, row) => ({ ...row, date });
  for (const [name, rows, hand, cards] of [
    ['everyday chequing paid it: the income is spent', paid(everyday), 1340],
    ['Bills paid it', paid('chequing-a'), 1340],
    ['Savings paid it: given back', paid('savings'), 1400],
    ['100 bought on the card covers the 60', [buy(100), ...paid(everyday)], 1300],
    ['30 bought on the card covers 30 of it', [buy(30), ...paid(everyday)], 1340],
    ['100 bought on another card covers none of it', [buy(100, 'cashback'), ...paid(everyday)], 1240, ['travelvisa', 'cashback']],
    ['a refunded purchase covers none of it', [buy(100), { ...buy(-100), date: '2026-10-16' }, ...paid(everyday)], 1340],
    ['Bills paid the 60, 100 bought', [buy(100), ...paid(bills)], 1300],
    ['Bills paid the 60, 100 bought after it', [on('2026-10-18', buy(100)), ...paid(bills)], 1300],
    ['Bills paid the 60, 30 bought', [buy(30), ...paid(bills)], 1340],
    ['Bills paid the 60, two purchases of 40', [buy(40), on('2026-10-14', buy(40)), ...paid(bills)], 1320],
    ['Bills paid the 60 as 25 and 35, 100 bought', [buy(100), ...paid(bills, 25), ...paid(bills, 35).map(row => on('2026-10-15', row))], 1300],
    ['Bills paid 160, 100 bought', [buy(100), ...paid(bills, 160)], 1240],
    ['Bills paid 130, 100 bought', [buy(100), ...paid(bills, 130)], 1270],
    ['Bills paid 80, 100 bought', [buy(100), ...paid(bills, 80)], 1300],
    ['Bills paid 130 and no note names the card, 100 bought', [buy(100), ...paid(bills, 130).map(({ notes, ...row }) => row)], 1270],
    ['Bills paid the 60 and 90 more, 100 bought', [buy(100), ...paid(bills), ...paid(bills, 90).map(row => on('2026-10-15', row))], 1250],
    ['Bills paid the 60, 100 bought on another card', [buy(100, 'cashback'), ...paid(bills)], 1240, ['travelvisa', 'cashback']],
    ['Bills paid the 60, 100 bought and refunded', [buy(100), on('2026-10-16', buy(-100)), ...paid(bills)], 1340],
  ]) assert.equal(savedSurplus(rows, cards), hand, name);
  // Due Oct 22, the statement closed on Oct 14: only what Bills sent from that day on can meet this minimum. Is that the whole 60, the
  // close takes the larger of the 100 bought and all that was sent (3.8, 3.11). Is it less, or the statement day unknown, nothing is given
  // back before statement during running. A qualified close counts actual outflow only: 1,400 - 100 = 1,300. A whole unpaid 60
  // is on the next list (1,000 - 60 = 940), not charged in both periods. Under Q4 the partly paid unbilled plan does not carry.
  const sent = (day, amount = 60) => paid(bills, amount).map(row => on('2026-10-' + day, row)), unnamed = rows => rows.map(({ notes, ...row }) => row);
  for (const [name, rows, hand, options] of [
    ['60 before the statement', sent(10), 1300, { next: 940 }],
    ['60 before the statement, no note', unnamed(sent(10)), 1300, { next: 940 }],
    ['20 and 40 before it', [...sent(10, 20), ...sent(11, 40)], 1300, { next: 940 }],
    ['20 before it and 40 after', [...sent(10, 20), ...sent(18, 40)], 1300, { next: 1000 }],
    ['20 and 40 after it', [...sent(17, 20), ...sent(18, 40)], 1300],
    ['60 the day before the statement', sent(13), 1300, { next: 940 }],
    ['60 on the statement\'s day', sent(14), 1300],
    ['60 on the statement\'s day, no note', unnamed(sent(14)), 1300],
    ['60 sent the day before it, received that day', [on('2026-10-13', sent(14)[0]), sent(14)[1]], 1300, { next: 940 }],
    ['60 sent on that day, received the day before', [sent(14)[0], on('2026-10-13', sent(14)[1])], 1300],
    ['40 before it and 60 after', [...sent(10, 40), ...sent(17)], 1300],
    ['60 before it and 60 after', [...sent(10), ...sent(17)], 1280],
    ['60 before it, and 60 from Savings after', [...sent(10), ...paid('savings').map(row => on('2026-10-17', row))], 1300],
    ['60 after it, no note', unnamed(sent(17)), 1300],
    ['60, the statement day unknown', sent(17), 1300, { closes: null, next: 1000 }],
    ['40, read that day as 60 still owing, and 60 after', [...sent(17, 40), ...sent(20)], 1300, { read: '2026-10-17' }],
  ]) assert.equal(savedSurplus([buy(100), ...rows], undefined, { closes: 14, due: '2026-10-22', ...options }), hand, name);
  // Two independent 60 minimums, the later payment meets one and the other remains due. 1,400 - 200 = 1,200, next 1,000 - 60 = 940.
  assert.equal(savedSurplus([buy(200), ...sent(10), ...sent(17)], undefined, { closes: 14, due: '2026-10-22', second: '2026-10-21', next: 940 }), 1200, 'two minimums');
  // Savings and everyday chequing meet it by the same first day: only what they paid from then on is given back (3.7).
  const other = (account, day, amount = 60) => paid(account, amount).map(row => on('2026-10-' + day, row));
  for (const [name, rows, hand, closes = 14, second, next = null] of [
    ['Savings before the statement', other('savings', 10), 1400, 14, undefined, 940], ['Savings after it', other('savings', 17), 1400], ['Savings 20 before it and 40 after', [...other('savings', 10, 20), ...other('savings', 17, 40)], 1400, 14, undefined, 1000],
    ['Savings 120 before it, and 60 due Oct 13 as well', other('savings', 10, 120), 1400, 14, '2026-10-13', 940], ['Savings 60 before it and 60 after, and 60 due Oct 13 as well', [...other('savings', 10), ...other('savings', 17)], 1400, 14, '2026-10-13'],
    ['Savings, the statement day unknown', other('savings', 17), 1400, null], ['Savings before it, 100 bought', [buy(100), ...other('savings', 10)], 1300, 14, undefined, 940], ['Savings after it, 100 bought', [buy(100), ...other('savings', 17)], 1300],
    ['everyday chequing before it, 100 bought', [buy(100), ...other(everyday, 10)], 1300, 14, undefined, 940], ['everyday chequing after it, 100 bought', [buy(100), ...other(everyday, 17)], 1300],
  ]) assert.equal(savedSurplus(rows, undefined, { closes, due: '2026-10-22', second, next }), hand, name);
  // 80 bought and more paid than the minimum: only what is beyond the 80 comes off beside it, in one payment or in two.
  for (const [name, rows, hand, closes = 1, next = null] of [['100 at once', sent(12, 100), 1300], ['60 and 40', [...sent(12), ...sent(14, 40)], 1300], ['only the 60', sent(12), 1320], ['100 at once, before the statement', sent(12, 100), 1300, 14, 940]])
    assert.equal(savedSurplus([buy(80), ...rows], undefined, { closes, due: '2026-10-22', next }), hand, '80 bought, ' + name);
}

module.exports = { proveClosedMinimumPayer };
if (require.main === module) { proveClosedMinimumPayer(); console.log('PASS closed minimum payer'); }
