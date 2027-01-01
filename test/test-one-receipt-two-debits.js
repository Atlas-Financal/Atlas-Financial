'use strict';
// One receipt proves one payment, never two (Amendment 3.2: a payment noted "(by amount)" stays reserved until confirmed; Amendment 3.3: no
// card minimum is marked paid from unidentified evidence). Bills paid one card 80 twice, once with a definite card note, once "(by amount)",
// and the card shows one receipt. The definite one stands by its own note, so the receipt is its receipt: 80 is proven and 20 of the
// minimum of 100 is still due, whatever the ids and the order of the rows. Surplus counts the cash that left Bills: both payments, once.
// Invented data, the real reader, admission and page (test/lib/test-admission-b-world.js).
// By hand: income 1,400 less Budget 400 less the two actual payments 160 leaves 840. The still-unproved 20 stays reserved: 820.
// Another 80 to a second card without a minimum leaves 740. With both receipts proved and no unpaid reserve the current answer is 840. The saved close is 1,400 less 160: 1,240. Both payments left Bills whoever got the second, so it does not wait
// for a proof (Amendment 3.11): the 20 nobody proved stays due and moves on with the bill. Only a receipt still pending on an everyday card
// makes the close wait for it.
const { A, B, at, world, tx, observe, advise, active, cases, R } = require('./lib/test-admission-b-world');
const History = R('scripts/private-period-history'), Pg = R('scripts/private-period-history-postgres');
const { check, done } = cases();
const BEFORE = '2026-10-19', DAY = '2026-10-20', NEXT = '2026-10-21', PAYDAY = '2026-10-23';
let bank = 200;
const debit = (id, note = 'card payment: Travel Visa', more = {}) => ['chequing-a', 80, { payee: `AB${++bank} TFR-TO C/C`, notes: note, ...more }, { id }];
const byAmount = (id, more) => debit(id, 'card payment: Travel Visa (by amount)', more);
const toB = id => debit(id, 'card payment: TD Cash Back Visa');
const receipt = (id, more = {}, card = A) => [card, -80, { payee: 'PAYMENT - THANK YOU', ...more }, { id }];

function reading(rows, date, { payDown, cards = [A], minimum = 100, time = date + 'T18:00:00.000Z' }) {
  const w = world({ date, cards }), cover = w.planPatch;
  w.obligations = [{ id: 'min-card', label: 'Invented minimum', debtId: A, effect: 'payment', frequency: 'once', date: '2026-10-22', amount: minimum,
    payingAccount: 'chequing-a', confidence: 'confirmed' }];
  for (const debt of w.debts) Object.assign(debt, { structure: 'Revolving', secured: false, pending: 0, evidenceDate: date, statementCloseDay: 9 });
  w.planPatch = p => { cover(p); if (payDown) p.cardPurchaseCoverage.payDownOnly = cards; };
  for (const [account, amount, more, fields] of rows) tx(w, account, amount, { date: DAY, category: 'Transfer', ...more }, fields);
  return observe(w, p => { p.fetchedAt = time; for (const a of p.plaid_accounts) a.balance_last_update = a.plaid_last_successful_update = time; });
}
// [Surplus, proven toward the minimum, all of it proven, what may be spent now (null: withheld), the saved close].
function reads(rows, options) {
  const o = reading(rows, NEXT, options);
  at(o.payload.fetchedAt.replace('00.000Z', '30.000Z'));
  const view = advise(JSON.parse(JSON.stringify(o.data))), minimum = view.cardPurchaseCoverage.minimumCoverage[0], period = active(view);
  const c = reading(rows, PAYDAY, { ...options, time: PAYDAY + 'T07:01:00.000Z' });
  const saved = Pg.project(History.captureClosing({ payload: c.payload, data: c.canonical, accountMap: c.accountMap, identity: c.identity, periods: [] },
    { now: () => new Date(c.payload.fetchedAt) }));
  return [period.stackSummary.surplus.amount, minimum.covered, minimum.status === 'covered-by-payment', period.fromTodayFunding?.availableNow ?? null,
    saved.content.publication.closeStackSurplus?.amount ?? null];
}

const DUE = [820, 80, false, null, 1240], PAID = [840, 100, true, 2100, 1240];
const shapes = [
  ['one receipt', (a, b) => [byAmount(a), debit(b), receipt(12)], DUE],
  ['one receipt, a day later', (a, b) => [byAmount(a), debit(b), receipt(12, { date: NEXT })], DUE],
  ['one receipt, still pending', (a, b) => [byAmount(a), debit(b), receipt(12, { pending: true })], payDown => payDown ? DUE : [820, 80, false, null, null]],
  ['one receipt, the one by amount a day earlier', (a, b) => [byAmount(a, { date: BEFORE }), debit(b), receipt(12)], DUE],
  ['one receipt, the one by amount a day later', (a, b) => [byAmount(a, { date: NEXT }), debit(b), receipt(12)], DUE],
  ['one receipt, beside a credit nobody knows', (a, b) => [byAmount(a), debit(b), receipt(12), ['chequing-a', -70, { payee: 'Invented credit', category: null }, { id: 30 }]], DUE],
  ['two receipts', (a, b) => [byAmount(a), debit(b), receipt(12), receipt(13)], PAID],
  ['both by amount, one receipt', (a, b) => [byAmount(a), byAmount(b), receipt(12)], DUE],
  ['both definite, one receipt', (a, b) => [debit(a), debit(b), receipt(12)], PAID],
  ['one receipt, and 80 to a second card with its own', (a, b) => [byAmount(a), debit(b), receipt(12), toB(20), receipt(21, {}, B)], [740, 80, false, null, 1160], { cards: [A, B] }],
  ['one receipt, and 80 to a second card without one', (a, b) => [byAmount(a), debit(b), receipt(12), toB(20)], [740, 80, false, null, 1160], { cards: [A, B] }],
  // Three payments and two receipts on a minimum of 200: 160 is proved. 1,400 - 400 - 240 - 40 still due: 720.
  ['two definite and one by amount, two receipts', (a, b) => [byAmount(a), debit(b), debit(9), receipt(12), receipt(13)], [720, 160, false, null, 1160], { minimum: 200 }],
  ['one definite and two by amount, two receipts', (a, b) => [byAmount(a), debit(b), byAmount(9), receipt(12), receipt(13)], [720, 160, false, null, 1160], { minimum: 200 }],
];
for (const payDown of [false, true]) for (const [name, rows, hand, more] of shapes) for (const [a, b] of [[10, 11], [11, 10]]) for (const turned of [false, true]) {
  const list = turned ? rows(a, b).reverse() : rows(a, b);
  check(`${payDown ? 'pay-down' : 'everyday'}: ${name}, ids ${a} and ${b}${turned ? ', rows turned round' : ''}`, reads(list, { payDown, ...more }), typeof hand === 'function' ? hand(payDown) : hand);
}
done();
