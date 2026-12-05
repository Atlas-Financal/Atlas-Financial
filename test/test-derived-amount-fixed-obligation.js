'use strict';
/* Lead ruling on #1355 (owner Dale named the mortgage): D2's fixed-amount remainder rule extends to a plain payment
 * obligation whose amount is fixed. Rule 17 (#1832): matching payment history NEVER makes an obligation fixed --
 * only a Dale-confirmed recurring item does, and none exists -- so for now no obligation derives fixed from its
 * Lunch Money payment history. The D2 mechanics themselves stay: a served plan row carrying `amountFixed: true`
 * (a future Dale-approved derivation) still keeps its remainder; that is pinned in test-bill-partial-remainder.js
 * and in section 3's Forecast guard below. A card minimum (statement
 * occurrences), a capitalising or non-cash leg (the HELOC shape), a once obligation and a sent minimum are never
 * fixed.
 *
 * Path: invented raw Lunch Money payloads (live window plus the 200-day history read) -> scripts/provider-observe.js
 * -> scripts/live-plan.js (acceptance harness) -> served plan -> Forecast.recommend.
 *
 * Invented world: the acceptance harness base world as of Wed 2026-10-14 (pay period Oct 9-22) and one invented
 * biweekly $800 mortgage due Fri Oct 9, paid from chequing-a, identified by its payee. History: three completed
 * $800 payments (Aug 28, Sep 11, Sep 25), which used to derive it fixed and now do not. Oct 9 is the current
 * occurrence, so its own payment never decides. By hand: paid 300 of 800 reads PAID with nothing held; unpaid
 * leaves 800 still due; paid in full leaves 0.
 *
 * `node test/test-derived-amount-fixed-obligation.js`
 */
const H = require('./acceptance/harness.js');
const F = require('../public/forecast.js');
const Memory = require('../scripts/server-observation-memory');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

const MORTGAGE = { id: 'mortgage', debtId: 'mortgage', effect: 'payment', label: 'Invented mortgage', frequency: 'biweekly',
  anchor: '2026-10-09', amount: 800, confidence: 'confirmed', payingAccount: 'chequing-a' };
const pay = (amount, date) => H.lm({ date, amount, account: 'chequing-a', payee: 'Invented mortgage co', category: 'Utilities' });
const HISTORY = ['2026-08-28', '2026-09-11', '2026-09-25'];

const MORTGAGE_DEBT = { id: 'mortgage', label: 'Invented mortgage', balance: 200000, rate: 5, payment: 800, confidence: 'confirmed' };
function world(paid, { history = HISTORY.map(d => pay(800, d)), obligation = MORTGAGE, withDebts = true, debt = MORTGAGE_DEBT } = {}) {
  const w = H.baseWorld();
  w.obligations = [obligation];
  w.debts = [debt];
  w.identityRules = (w.identityRules || []).concat([{ eventId: 'mortgage', payeePattern: 'Invented mortgage co',
    atlasAccountId: 'chequing-a', direction: 'debit' }]);
  w.transactions = paid ? [pay(paid, '2026-10-09')] : [];
  // As in production, the 200-day read overlaps the live window, so it also carries the current payment.
  if (history) w.amountHistory = { transactions: history.concat(w.transactions) };
  const r = H.observe(w);
  if (r.error) throw r.error;
  const served = r.plan.obligations.find(o => o.id === 'mortgage');
  // The Budget page's path supplies debts, so the debt walk caps the obligation (Codex P1 on #1369).
  const rec = F.recommend(r.plan, w.asOf, { currentPeriodActuals: r.packet, ...(withDebts ? { debts: w.debts } : {}) });
  const period = rec.defaultView.calendarPeriods.find(p => p.start <= w.asOf && p.end >= w.asOf);
  const row = (period.bills || []).find(b => b.id === 'mortgage');
  // The cash walk's own event for this occurrence: what cash actually holds for it.
  const held = [];
  for (const week of rec.sim.weeks || []) for (const e of week.events || []) {
    if (e.id === 'mortgage' && e.date === '2026-10-09') held.push(-e.amount);
  }
  return { fixed: served.amountFixed === true, row, remaining: period.remainingBills, day0: rec.sim.daily[0].balance, held, rec };
}

console.log('1. A plain payment obligation is not derived fixed, so no remainder is held (Rule 17, #1832)');
{
  const full = world(800), part = world(300), none = world(0);
  ok(!full.fixed && !part.fixed && !none.fixed, 'three completed $800 payments: the mortgage does not derive fixed (history never fixes)');
  ok(part.row && part.row.status === 'PAID' && part.row.actual === 300 && part.row.remaining === 0 && part.remaining === 0,
    'paid 300 of 800: PAID, 300 paid, nothing remaining, nothing held', part.row && JSON.stringify([part.row.status, part.row.actual, part.row.remaining, part.remaining]));
  ok(full.row && full.row.status === 'PAID' && full.row.remaining === 0 && full.remaining === 0, 'paid in full: PAID, nothing held');
  ok(none.row && none.row.status === 'still due' && none.remaining === 800, 'unpaid: still due for 800, as before');
  // Nothing is held for a part payment, so the cash walk opens the same as paid in full; the unpaid world holds 800.
  ok(Math.abs(part.day0 - full.day0) < 1e-9, 'part-paid opens on the same cash as paid in full: no remainder is held',
    `${part.day0} vs ${full.day0}`);
  const noDebts = world(300, { withDebts: false });
  ok(Math.abs(noDebts.day0 - part.day0) < 1e-9, 'the same hold with and without debts: the debt walk\'s cap does not count the payment twice',
    `${noDebts.day0} vs ${part.day0}`);
}

console.log('1b. With debts supplied, cash holds nothing for a part-paid obligation (Rule 17, #1832)');
{
  // By hand: paid 300, 500 or 600 of 800 all read PAID with nothing remaining; the cash walk holds nothing for any
  // of them, and the row holds nothing either.
  for (const [paid] of [[300], [500], [600]]) {
    const s = world(paid);
    ok(s.row && s.row.status === 'PAID' && s.row.remaining === 0
      && JSON.stringify(s.held) === JSON.stringify([]) && s.remaining === 0,
      `paid ${paid} of 800: PAID, nothing remaining, cash holds nothing`,
      JSON.stringify([s.row && s.row.remaining, s.held, s.remaining]));
  }
}

console.log('2. Without the derivation, the incumbent reading stands');
{
  const noHistory = world(300, { history: null });
  ok(!noHistory.fixed && noHistory.row && noHistory.row.status === 'PAID' && noHistory.remaining === 0,
    'no history read: not fixed, paid 300 reads PAID and nothing is held (today\'s behaviour)');
  const varies = world(300, { history: [pay(800, '2026-08-28'), pay(750, '2026-09-11'), pay(800, '2026-09-25')] });
  ok(!varies.fixed && varies.row.status === 'PAID', 'a history that varies (750 once): not fixed, PAID');
  const hand = world(300, { history: null, obligation: { ...MORTGAGE, amountFixed: true } });
  ok(!hand.fixed && hand.row.status === 'PAID', 'a hand amountFixed mark on the obligation is dropped: PAID');
}

console.log('3. Obligations that are never fixed');
{
  const card = world(300, { obligation: { ...MORTGAGE, statementOccurrences: [] } });
  ok(!card.fixed, 'an obligation with statement occurrences (a card minimum): never fixed');
  const heloc = world(300, { obligation: { ...MORTGAGE, effect: 'capitalise', nonCash: true } });
  ok(!heloc.fixed, 'a capitalising, non-cash obligation (the HELOC shape): never fixed');
  const once = world(300, { obligation: { ...MORTGAGE, frequency: 'once', date: '2026-10-09' } });
  ok(!once.fixed, 'a once obligation: never fixed');
  // A revolving card's payment with no statement occurrences (the travel shape): its debt has a limit or a close day.
  const limit = world(300, { debt: { ...MORTGAGE_DEBT, limit: 5000 } });
  const close = world(300, { debt: { ...MORTGAGE_DEBT, statementCloseDay: 20 } });
  ok(!limit.fixed && !close.fixed, 'a revolving card\'s payment (debt with a limit, or a statement close day): never fixed, even with identical history');
  // Forecast's own guard: a sent-minimum or statement event is never a fixed partial payment, whatever its flag.
  const ev = { kind: 'obligation', id: 'mortgage', date: '2026-10-09', amountFixed: true, confidence: 'confirmed', effect: 'payment' };
  const observed = new Map([['mortgage@2026-10-09', { actual: 300, entries: 1 }]]);
  ok(F.fixedBillPartialPayment && F.fixedBillPartialPayment(ev, 800, observed)
    && !F.fixedBillPartialPayment({ ...ev, minimumPayment: { amount: 300 } }, 800, observed)
    && !F.fixedBillPartialPayment({ ...ev, occurrenceKey: 'mortgage@2026-10-09' }, 800, observed)
    && !F.fixedBillPartialPayment({ ...ev, cashMinimum: true }, 800, observed),
    'the remainder rule takes a plain payment obligation, never a minimum, statement or cash-minimum event');
}

console.log('4. Replay memory drops the history-promoted ids, and nothing else of the history');
{
  const rec = Memory.amountFixedDerivation({ source: 'lunchmoney-payment-history', status: 'complete',
    window: { startDate: '2026-03-28', endDate: '2026-10-14' }, billIds: [], obligationIds: ['mortgage'] });
  ok(rec.status === 'complete' && JSON.stringify(rec.obligationIds) === '[]' && JSON.stringify(rec.billIds) === '[]',
    'a clean record keeps its shape and status but drops history-promoted obligationIds');
  const legacy = Memory.amountFixedDerivation({ source: 'lunchmoney-payment-history', status: 'complete',
    window: { startDate: '2026-03-28', endDate: '2026-10-14' }, billIds: ['x'] });
  ok(legacy.status === 'complete' && JSON.stringify(legacy.obligationIds) === '[]', 'a record without obligationIds (from #1355) fixes no obligation');
  const bad = Memory.amountFixedDerivation({ source: 'lunchmoney-payment-history', status: 'complete',
    window: { startDate: '2026-03-28', endDate: '2026-10-14' }, billIds: [], obligationIds: [7] });
  ok(bad.status === 'unavailable' && bad.obligationIds.length === 0, 'a malformed obligation id fixes nothing');
}

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nAll derived amountFixed obligation checks passed.');
