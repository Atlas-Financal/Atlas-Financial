'use strict';
// Two equal payments of one day to an everyday card, one of their rows still pending (Amendment 3.11: "Two payments that look the same are
// two payments"). The bank reader cannot tell the pending row from an earlier copy of the posted one, and says so on the posted row too.
// That is no doubt about what the POSTED debits paid this card: their part above the minimum comes off Surplus once. A pending row takes
// nothing off until it posts. Only a row the reader already takes for a card payment is let through: a refund keeps the doubt.
// Invented data, the real reader, admission and page (test/lib/test-admission-b-world.js).
// By hand: income 1,400 less the Budget 400, less the card's minimum 50: 950. One payment of 80 is 30 beyond it: 920. Two: 110: 840.
// At the close the Budget holds nothing (nothing was spent): 1,400 less what Bills paid: 1,320 and 1,240.
const { A, B, at, world, tx, observe, worker, controller, advise, active, cases, R } = require('./lib/test-admission-b-world');
const History = R('scripts/private-period-history'), Pg = R('scripts/private-period-history-postgres');
const { check, done } = cases();
const DAY = '2026-10-20', NEXT = '2026-10-21', PAYDAY = '2026-10-23', NOTE = 'card payment: Travel Visa';
const SHOWN = 'eligible-for-display';
let row = 97000;
const debit = (more = {}, fields = {}) => ['chequing-a', 80, { payee: 'AB123 TFR-TO C/C', notes: NOTE, ...more }, fields];
const receipt = (more = {}, fields = {}) => [A, -80, { payee: 'PAYMENT - THANK YOU', ...more }, fields];
const pending = { pending: true };

function reading(rows, date, { payDown = false, cards = [A], time = date + 'T18:00:00.000Z' } = {}) {
  const w = world({ date, cards }), cover = w.planPatch;
  w.obligations = [{ id: 'min-card', label: 'Invented minimum', debtId: A, effect: 'payment', frequency: 'once', date: '2026-10-19', amount: 50,
    payingAccount: 'chequing-a', confidence: 'confirmed' }];
  for (const debt of w.debts) Object.assign(debt, { structure: 'Revolving', secured: false, pending: 0, evidenceDate: date, statementCloseDay: 9 });
  w.planPatch = p => { cover(p); if (payDown) p.cardPurchaseCoverage.payDownOnly = cards; };
  for (const [account, amount, more, fields] of rows) tx(w, account, amount, { date: DAY, category: 'Transfer', ...more }, { id: ++row, ...fields });
  return observe(w, p => { p.fetchedAt = time; for (const a of p.plaid_accounts) a.balance_last_update = a.plaid_last_successful_update = time; });
}
const surplus = data => active(advise(JSON.parse(JSON.stringify(data)))).stackSummary.surplus.amount;
const doubts = data => (advise(JSON.parse(JSON.stringify(data))).cardPurchaseCoverage.issues || []).filter(i => i.code === 'coverage-replacement-ambiguous').length;
// What the server serves after each of these readings, in order: [Surplus, admission].
async function served(readings) {
  let c = null; const out = [];
  for (const o of readings) {
    const time = o.payload.fetchedAt; at(time.replace('00.000Z', '30.000Z'));
    c ||= controller(o);
    const page = await c.page(await worker(o), o.canonical);
    out.push([surplus(page.data), page.admission]);
  }
  return out;
}
const close = o => Pg.project(History.captureClosing({ payload: o.payload, data: o.canonical, accountMap: o.accountMap, identity: o.identity, periods: [] },
  { now: () => new Date(o.payload.fetchedAt) })).content.publication.closeStackSurplus?.amount;

(async () => {
  const both = [debit(), receipt()];
  for (const payDown of [false, true]) {
    const kind = payDown ? 'pay-down: ' : 'everyday: ';
    // (1) Which row is pending. A debit that is pending takes nothing off yet; both debits posted are two payments.
    for (const [name, second, hand] of [['none pending', [debit(), receipt()], 840], ['the second debit pending', [debit(pending), receipt()], 920],
      ['the second receipt pending', [debit(), receipt(pending)], 840], ['the second payment pending', [debit(pending), receipt(pending)], 920]]) {
      for (const rows of [[...both, ...second], [...second, ...both]]) check(kind + name, await served([reading(rows, DAY, { payDown })]), [[hand, SHOWN]]);
    }
    // (2) The pending rows ARE the posted ones' earlier copy, with and without the bank's own link: one payment.
    const early = [debit(pending, { plaidTransactionId: 'p1' }), receipt(pending, { plaidTransactionId: 'p2' })];
    const linked = [debit({}, { plaidTransactionId: 's1', plaidPendingTransactionId: 'p1' }), receipt({}, { plaidTransactionId: 's2', plaidPendingTransactionId: 'p2' })];
    const alone = [debit({}, { plaidTransactionId: 's1' }), receipt({}, { plaidTransactionId: 's2' })];
    for (const [name, posted] of [['linked', linked], ['not linked', alone]]) {
      check(kind + 'the earlier copy, ' + name, await served([reading([...early, ...posted], DAY, { payDown })]), [[920, SHOWN]]);
    }
    // (3) The day after. The pending rows post under new ids beside the first payment: two payments. Or they are gone: one.
    const before = reading([...alone, ...early], DAY, { payDown }), later = [debit({}, { plaidTransactionId: 's3' }), receipt({}, { plaidTransactionId: 's4' })];
    for (const [name, rows, hand, end] of [['two payments', [...alone, ...later], 840, 1240], ['one payment', alone, 920, 1320]]) {
      check(kind + 'the day after, ' + name, await served([before, reading(rows, NEXT, { payDown })]), [[920, SHOWN], [hand, SHOWN]]);
      check(kind + 'the saved close, ' + name, close(reading(rows, PAYDAY, { payDown, time: PAYDAY + 'T07:01:00.000Z' })), end);
    }
    // A payment still pending at payday that may be the posted one's copy: an everyday card waits for it, as before. Never above the 1,320 by hand.
    check(kind + 'the saved close, one payment and its copy still there', close(reading([...alone, ...early], PAYDAY, { payDown, time: PAYDAY + 'T07:01:00.000Z' })), payDown ? 1320 : undefined);
    // (4) A refund of the same 80 beside one posted payment of 80. Alone it is told apart by its text: 920. Posted with its own pending copy
    // it keeps the old doubt, because a refund is no payment. That doubt holds a transfer, never the payment: the 30 comes off here too.
    const refund = (more = {}) => [A, -80, { payee: 'Invented store', category: null, ...more }];
    for (const category of ['Groceries', null]) for (const [name, refunds, hand, doubt] of [['pending', [refund({ category, ...pending })], 920, 0],
      ['posted', [refund({ category })], 920, 0], ['posted and pending', [refund({ category }), refund({ category, ...pending })], 920, 2]]) {
      const o = reading([...both, ...refunds], DAY, { payDown });
      check(kind + 'a refund ' + name + (category ? '' : ', not sorted'), [doubts(o.data), await served([o])], [doubt, [[hand, SHOWN]]]);
    }
    // (5) Another card's doubt is not this card's. A got 80 (30 beyond its 50) or 150 (100 beyond); B, with no minimum, got 80 and 80 more,
    // one row pending: every posted 80 to B comes off.
    const toB = (more = {}) => debit({ notes: 'card payment: TD Cash Back Visa', ...more }), atB = (more = {}) => [B, ...receipt(more).slice(1)];
    const big = [['chequing-a', 150, debit()[2]], [A, -150, receipt()[2]]];
    for (const [name, rows, hand] of [['one receipt', [...both, toB(), atB(), toB(), atB(pending)], 760], ['one payment', [...both, toB(), atB(), toB(pending), atB(pending)], 840],
      ['one payment, 150 to the first card', [...big, toB(), atB(), toB(pending), atB(pending)], 770]]) {
      check(kind + 'two of 80 to another card, pending ' + name, await served([reading(rows, DAY, { payDown, cards: [A, B] })]), [[hand, SHOWN]]);
    }
  }
  done();
})();
