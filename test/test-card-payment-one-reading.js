'use strict';
// One reading says which card a payment from Bills went to, and the card's own ledger takes the same payment off once (Amendment 3.11):
// with a note, without one when one receipt proves it (OD-044), or noted "(by amount)" (OD-042); the day it left Bills, whenever the card
// shows it (OD-043); whatever is still in doubt about the card (a refund, interest, a second minimum, one that was missed); and not at all
// when the bank gave the money back. What rests on a payment nobody named is an estimate, saved too (#1982, OD-042).
// Invented data, the real reader, admission, page and close (test/lib/test-admission-b-world.js).
// By hand: income 1,400 every second Friday, Budget 400, one card with a minimum of 50. Running: 1,400 - 400 - 50 = 950. Finished: what was
// really bought in place of the 400. The next period: 1,400 - 400 = 1,000.
const { at, world, tx, observe, worker, controller, advise, cases, R } = require('./lib/test-admission-b-world');
const History = R('scripts/private-period-history'), Pg = R('scripts/private-period-history-postgres');
const { check, done } = cases();
const DAY = '2026-10-21', LAST = '2026-10-22', PAYDAY = '2026-10-23', AFTER = '2026-10-25', FIRST = '2026-10-09';
const TEXT = { mbna: 'MBNA MASTERCARD', triangle: 'CAN TIRE MC', travelvisa: 'BILL PMT VISA ONLINE' }, NAME = { mbna: 'MBNA', triangle: 'Triangle Mastercard', travelvisa: 'Travel Visa' };
let row = 98000;

function reading(card, rows, date, { due = ['2026-10-19'], statement = false, time = date + 'T18:00:00.000Z', income = 1400, budget, minimum = 50 } = {}) {
  const w = world({ date, cards: [card], plan: budget }), cover = w.planPatch;
  w.income[0].amount = income;
  for (const pay of w.transactions) pay.amount = (-income).toFixed(2); // only payroll is there so far
  w.obligations = due.map((day, i) => ({ id: 'min-card' + (i || ''), label: 'Invented minimum', debtId: card, effect: 'payment', frequency: 'once', date: day, amount: minimum,
    payingAccount: 'chequing-a', confidence: 'confirmed',
    ...(statement ? { statementOccurrences: [{ scheduledDate: day, dueDate: day, minimum, currency: 'cad', confidence: 'confirmed' }] } : {}) }));
  for (const debt of w.debts) Object.assign(debt, { structure: 'Revolving', secured: false, pending: 0, evidenceDate: date, statementCloseDay: 9 });
  w.planPatch = p => { cover(p); };
  for (const [account, amount, more] of rows) if ((more.seen || more.date) <= date) { const { seen, ...rest } = more; tx(w, account, amount, { category: 'Transfer', ...rest }, { id: ++row }); }
  return observe(w, p => { p.fetchedAt = time; for (const a of p.plaid_accounts) a.balance_last_update = a.plaid_last_successful_update = time; });
}
// The page: the Surplus of the running period, or of the one that starts on `start`.
async function shown(o, start = null) {
  at(o.payload.fetchedAt.replace('00.000Z', '30.000Z'));
  const views = advise(JSON.parse(JSON.stringify((await controller(o).page(await worker(o), o.canonical)).data))).payPeriodViews;
  return views.find(v => start ? v.start === start : v.role === 'active').stackSummary.surplus.amount;
}
// The close: its Surplus, how sure it is, and whether it is final (an incomplete one is not saved yet: a later reading completes it).
const saved = o => { const c = Pg.project(History.captureClosing({ payload: o.payload, data: o.canonical, accountMap: o.accountMap, identity: o.identity, periods: [] },
  { now: () => new Date(o.payload.fetchedAt) })).content, s = c.publication.closeStackSurplus; return s && [s.amount, s.trust, c.sourceCompleteness.status]; };
const KINDS = [['travelvisa', 'noted'], ['mbna', 'no note'], ['triangle', 'no note'], ['mbna', 'by amount'], ['travelvisa', 'by amount']];

(async () => {
  for (const [card, kind] of KINDS) {
    const notes = kind === 'no note' ? null : 'card payment: ' + NAME[card] + (kind === 'by amount' ? ' (by amount)' : ''), trust = kind === 'noted' ? 'calculated' : 'estimated';
    const text = kind === 'noted' ? 'TV123 TFR-TO C/C' : TEXT[card];
    const sent = (date, amount, receipt = date) => [['chequing-a', amount, { date, payee: text, notes }], [card, -amount, { date: receipt, payee: 'PAYMENT - THANK YOU' }]];
    const back = (date, amount) => [['chequing-a', -amount, { date, payee: 'Returned transfer to card', notes }], [card, amount, { date, payee: 'PAYMENT REVERSED' }]];
    const buy = (amount, date = '2026-10-12') => [[card, amount, { date, category: 'Groceries' }]];
    const interest = more => [[card, 5, { date: '2026-10-15', payee: 'INTEREST CHARGE', original_name: 'INTEREST CHARGES', category: 'Misc', ...more }]];
    // 1. The receipt comes in the same period.
    for (const [name, rows, run, end, more] of [
      ['the minimum alone', sent('2026-10-19', 50), 950, 1350],
      ['300 beyond the minimum', [...sent('2026-10-14', 300), ...sent('2026-10-19', 50)], 650, 1050],
      // One card, one hold: the 50 repays part of what was bought and costs nothing more.
      ['the minimum, 130 bought', [...buy(130), ...sent('2026-10-19', 50)], 1000, 1270],
      ['130 bought, 200 sent', [...buy(130), ...sent('2026-10-19', 200)], 930, 1200],
      // Out and back: it costs nothing. Sent again: once.
      ['300 returned', [...sent('2026-10-14', 300), ...back('2026-10-17', 300), ...sent('2026-10-19', 50)], 950, 1350],
      ['300 returned and sent again', [...sent('2026-10-14', 300), ...back('2026-10-17', 300), ...sent('2026-10-18', 300), ...sent('2026-10-19', 50)], 650, 1050],
      // 2. The interest is inside the card's one hold: what was sent is the larger.
      ['300 beyond the minimum, 5 interest pending', [...interest({ pending: true }), ...sent('2026-10-14', 300), ...sent('2026-10-19', 50)], 650, 1050],
      ['300 beyond the minimum, 5 interest posted', [...interest(), ...sent('2026-10-14', 300), ...sent('2026-10-19', 50)], 650, 1050],
      // 3. Two minimums of 50, one payment for both and more: 1,400 - 400 - 300.
      ['two minimums, 300 sent', sent('2026-10-19', 300), 700, 1100, { due: ['2026-10-12', '2026-10-19'] }]]) {
      check(card + ', ' + kind + ': ' + name, [await shown(reading(card, rows, DAY, more)), saved(reading(card, rows, PAYDAY, { ...more, time: PAYDAY + 'T07:01:00.000Z' }))], [run, [end, trust, name.includes('pending') ? 'incomplete' : 'complete']]); // a pending row is waited for (#2781)
    }
    // 4. Sent on the last day, on the card one or two days later: off in the period it left, on the page and in the close, and not again in the next one.
    // Until the card shows it nothing names one without a note: it comes off whole that evening, beside the minimum and the purchases (OD-072).
    for (const [name, rows, due, run, unnamed, end] of [
      ['300 on the last day', to => [...sent('2026-10-19', 50), ...sent(LAST, 300, to)], '2026-10-19', 650, 650, 1050],
      ['300 on the last day, the minimum due that day', to => sent(LAST, 300, to), LAST, 700, 650, 1100],
      ['300 on the last day, 130 bought', to => [...buy(130), ...sent('2026-10-19', 50), ...sent(LAST, 300, to)], '2026-10-19', 780, 700, 1050]])
      for (const receipt of [PAYDAY, '2026-10-24']) {
        const late = reading(card, rows(receipt), AFTER, { due: [due] }), close = saved(late) || [];
        check(card + ', ' + kind + ': ' + name + ', on the card ' + receipt, [await shown(reading(card, rows(receipt), LAST, { due: [due] })), [close[0], close[2]], await shown(late, FIRST), await shown(late)],
          [kind === 'no note' ? unnamed : run, [end, 'complete'], end, 1000]);
      }
    // 5. The rest of what the period before bought costs nothing when it is repaid; only what goes beyond it does.
    for (const [amount, next] of [[80, 1000], [200, 880]]) check(card + ', ' + kind + ': 130 bought, 50 sent, then ' + amount + ' after payday',
      await shown(reading(card, [...buy(130), ...sent('2026-10-19', 50), ...sent('2026-10-24', amount)], AFTER)), next);
    // Of those 130 the shop gives 30 back after payday, and the Budget takes them off what is bought then: 50 are left to repay, so 50 of 100 cost.
    check(card + ', ' + kind + ': 130 bought, 50 sent, then 30 given back and 100 sent after payday', await shown(reading(card, [...buy(130), ...sent('2026-10-19', 50),
      ['chequing-a', 60, { date: '2026-10-24', category: 'Groceries' }], [card, -30, { date: '2026-10-24', category: 'Groceries' }], ...sent('2026-10-24', 100)], AFTER)), 950);
    // 6. The minimum was missed, and 300 is sent after payday: all of it left Bills in the period that runs then, whether its statement is confirmed or not.
    for (const statement of [false, true]) check(card + ', ' + kind + ': a missed minimum' + (statement ? ' of a confirmed statement' : '') + ', then 300',
      await shown(reading(card, sent('2026-10-24', 300), AFTER, { statement })), 700);
  }
  // 7. Only the card gave it back: the cash is still gone, so the figure takes it off, and the close waits for the bank. When the bank
  // gives it back after payday, the ended period closes without it (1,400 - 50 - 300) and the new one gets it (1,400 - 400 + 300, #2599). Two equal payments, one of them without a note: each has its own receipt, each off once.
  for (const card of ['travelvisa', 'mbna']) {
    const NOTE = 'card payment: ' + NAME[card], text = card === 'travelvisa' ? 'TV123 TFR-TO C/C' : TEXT[card];
    const sent = (date, amount, notes = NOTE, seen = date) => [['chequing-a', amount, { date, payee: text, notes }], [card, -amount, { date: seen, payee: 'PAYMENT - THANK YOU' }]];
    const gone = [...sent('2026-10-14', 300), [card, 300, { date: '2026-10-17', payee: 'PAYMENT REVERSED' }], ...sent('2026-10-19', 50)];
    const later = [...gone, ['chequing-a', -300, { date: '2026-10-24', payee: 'Returned transfer to card', notes: NOTE }]], early = { time: PAYDAY + 'T07:01:00.000Z' };
    check(card + ': given back by the card only', [await shown(reading(card, gone, DAY)), saved(reading(card, gone, PAYDAY, early))], [650, [1050, 'calculated', 'incomplete']]);
    check(card + ': then by the bank too', saved(reading(card, later, '2026-10-24')), [1050, 'calculated', 'complete']);
    check(card + ': the new period gets it', await shown(reading(card, later, '2026-10-24')), 1300);
    const twice = [...sent('2026-10-14', 300, NOTE, '2026-10-17'), ...sent('2026-10-18', 300, null), ...sent('2026-10-19', 50)];
    check(card + ': two of 300, one without a note', [await shown(reading(card, twice, DAY)), saved(reading(card, twice, PAYDAY, early))], [350, [750, 'estimated', 'complete']]);
  }
  // 8. One payment covers a purchase and that card's statement minimum, and the card shows it only after payday: one 100, one hold.
  // Pay 1,000, Budget 0, 100 bought, minimum 60. Running, the ended period seen later, the next one, the saved close.
  const late = { income: 1000, budget: 0, minimum: 60, statement: true, due: [LAST] };
  for (const [name, bought, paid, receipt, hand] of [
    ['100 paid, on the card after payday', [100], 100, '2026-10-24', 900], ['100 paid, on the card the same day', [100], 100, LAST, 900],
    ['40 bought, 100 paid', [40], 100, '2026-10-24', 900], ['two of 100 bought, one paid', [100, 100], 100, '2026-10-24', 800]]) {
    const rows = [...bought.map((amount, i) => ['travelvisa', amount, { date: '2026-10-1' + (2 + i), category: 'Groceries' }]),
      ['chequing-a', paid, { date: LAST, payee: 'TV123 TFR-TO C/C', notes: 'card payment: Travel Visa' }],
      ['travelvisa', -paid, { date: receipt, payee: 'PAYMENT - THANK YOU' }]];
    const after = reading('travelvisa', rows, AFTER, late);
    check('minimum and purchase, ' + name, [await shown(reading('travelvisa', rows, LAST, late)), await shown(after, FIRST), await shown(after), (saved(after) || [])[0]],
      [hand, hand, 1000, hand]);
  }
  // A paid minimum stays paid: 60 sent and on the card early, then 100 late. 160 left Bills for 100 bought: 1,000 - 160 = 840, next 1,000.
  // Only 40 sent late: running 1,000 - 100 (60 held, the 40 repays the purchase) = 900; ended: no Surplus printed and not saved while 20 is owing.
  // The paired 40 leaves 60 of the already counted purchase, so the next period reserves max(20 - 60, 0) = 0: next 1,000. The minimum stays owing.
  for (const [name, rows, hand] of [
    ['60 paid early, then 100 late', [['travelvisa', -60, { date: '2026-10-13', payee: 'PAYMENT - THANK YOU' }], ['chequing-a', 60, { date: '2026-10-13', payee: 'TV122 TFR-TO C/C', notes: 'card payment: Travel Visa' }],
      ['chequing-a', 100, { date: LAST, payee: 'TV123 TFR-TO C/C', notes: 'card payment: Travel Visa' }], ['travelvisa', -100, { date: '2026-10-24', payee: 'PAYMENT - THANK YOU' }]], [840, 840, 1000, 840]],
    ['only 40 sent late', [['chequing-a', 40, { date: LAST, payee: 'TV123 TFR-TO C/C', notes: 'card payment: Travel Visa' }], ['travelvisa', -40, { date: '2026-10-24', payee: 'PAYMENT - THANK YOU' }]], [900, null, 1000, null]]]) {
    const all = [['travelvisa', 100, { date: '2026-10-12', category: 'Groceries' }], ...rows], after = reading('travelvisa', all, AFTER, late);
    check('minimum and purchase, ' + name, [await shown(reading('travelvisa', all, LAST, late)), await shown(after, FIRST), await shown(after), saved(after)?.[0] ?? null], hand);
  }
  done();
})();
