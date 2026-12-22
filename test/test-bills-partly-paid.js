'use strict';
/* Partly paid bills and pending payments.
 *
 *   1. A bill tied to its posted payment by the recurring link or its note is paid in full at the posted amount (OD-050).
 *      A bill marked fixed keeps its remainder and reads "Partly paid". An untied short payment pays nothing.
 *   2. A tied pending payment counts as paid, once (OD-089). An untied one pays nothing.
 *   3. A late linked payment is counted once, in the period of the occurrence it settles (the bill's period convention).
 *   4. No new matching: every case links through the EXISTING identity rule; nothing here adds name or amount matching.
 *   5. The two-account settled-fee path (tdfees, LEDGER A item 1): a posted linked pair below its allowance reads Partly paid with
 *      the rest estimated; above it, Paid with the excess and "Review in Lunch Money". Figures as on main (test-scheduled-fee-routing.js).
 *
 * Path: invented raw Lunch Money payload -> scripts/live-plan.js fromObservation -> Forecast.recommend calendar rows (what the
 * Bills section prints) -> the Stack row and sheet. The classic Bills row printer is deleted with its page (C1 S7,
 * docs/C1_TEST_DISPOSITIONS.md); the Stack tests read the amounts the Stack shows, the rest read the published rows.
 * Every expected value is written by hand from the rules above, never read back from the code under test. Invented numbers only.
 *
 * `node test/test-bills-partly-paid.js`
 */
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const test = require('node:test');
const F = require('../public/forecast.js');
const H = require('./acceptance/harness.js');
const { stackBillAmounts } = require('./lib/stack-bill-amounts');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

function worldFor(bill, txs, { history = true, fixed = false } = {}) {
  const w = H.baseWorld();
  w.bills = [bill];
  // LANE-F F7: an amount-at-least payment settles a recurring bill with qualifying payment history: last month's posted 90 is that history.
  // A first cycle with no earlier payment of its own stays Due, so every world with a payment carries last month's posted 90 as the bill's history.
  const priorMonth = txs.length && history ? [pay(90, { date: '2026-09-12' })] : [];
  w.transactions = priorMonth.concat(txs);
  const r = H.observe(w);
  if (r.error) throw r.error;
  // No history derives the fixed flag, so a fixed bill carries it on the served plan.
  if (fixed) r.plan.bills.find(b => b.id === bill.id).amountFixed = true;
  const rec = F.recommend(r.plan, w.asOf, { currentPeriodActuals: r.packet });
  const periods = (rec.defaultView && rec.defaultView.calendarPeriods) || [];
  const current = periods.find(p => p.start <= w.asOf && p.end >= w.asOf) || periods[0];
  return { w, r, rec, periods, period: current, row: (current.bills || []).find(b => b.id === bill.id) };
}
const HYDRO = { id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed', payee: 'Invented hydro' };
const LINK = 7001;
const LINKED = { ...HYDRO, rule: { lunchMoneyRecurringIds: [String(LINK)] } };
const link = { raw: { recurring_id: LINK } };
const pay = (amount, extra = {}) => H.lm({ date: '2026-10-12', amount, category: 'Utilities', account: 'chequing-a', payee: 'Invented hydro', ...extra });

test('Stack shows a linked short debit as paid at its posted amount, with no shortfall claim (OD-050)', async () => {
  for (const [paid, confidence, printed] of [
    [40, 'confirmed', '$40'],
    [89.99, 'confirmed', '$90'],
    [40, 'estimated', '$40'],
  ]) {
    const { w } = worldFor({ ...LINKED, confidence }, [pay(paid, link)]);
    const x = await stackBillAmounts(w, '2026-10-09', HYDRO.id, '2026-10-12');
    assert.deepEqual([x.bill.actual, x.bill.planned, x.bill.shortfall, x.bill.shortfallTrust, x.bill.excess],
      [paid, 90, undefined, undefined, undefined], 'paid in full at the posted amount');
    assert.deepEqual([x.history.amount, x.history.amountBasis, x.history.trust], [paid, 'posted-actual', 'calculated'],
      'the sheet takes the exact cents of the observed posting');
    assert.deepEqual([x.cardAmount, x.sheetAmount, x.cardPaid, x.sheetPaid], [printed, printed, true, true],
      'the card and the sheet show the posted amount as paid');
  }
});

test('an untied short debit pays nothing and claims no shortfall', async () => {
  const { w } = worldFor(HYDRO, [pay(40)]);
  const x = await stackBillAmounts(w, '2026-10-09', HYDRO.id, '2026-10-12');
  assert.deepEqual([x.bill.actual, x.bill.planned, x.bill.shortfall, x.cardAmount, x.cardPaid, x.sheetPaid],
    [null, 90, undefined, '$90', false, false]);
});

test('an untied pending debit supplies no paid amount to the Stack bill sheet', async () => {
  const { w } = worldFor(HYDRO, [pay(90, { pending: true })], { history: false });
  const x = await stackBillAmounts(w, '2026-10-09', HYDRO.id, '2026-10-12');
  assert.deepEqual([x.bill.actual, x.totals.paid], [null, 0], 'an untied pending debit pays nothing');
  assert.deepEqual([x.cardAmount, x.cardPaid, x.sheetPaid], ['$90', false, false]);
});

test('a tied pending debit is paid on the Stack card and sheet (OD-089)', async () => {
  const { w } = worldFor(HYDRO, [pay(90, { pending: true, notes: 'bill paid: Invented hydro' })]);
  const x = await stackBillAmounts(w, '2026-10-09', HYDRO.id, '2026-10-12');
  assert.deepEqual([x.bill.actual, x.totals.paid, x.cardAmount, x.cardPaid, x.sheetPaid], [90, 90, '$90', true, true]);
});

console.log('Rule 1: a tied bill is paid at the posted amount; a fixed bill reads Partly paid');
{
  const { row, period } = worldFor(LINKED, [pay(40, link)]);
  ok(row && row.status === 'PAID' && row.remaining === 0 && row.actual === 40 && row.planned === 90,
    'a linked 40 on a 90 bill is paid at 40 with nothing left, planned still 90', row && `${row.status} ${row.remaining} ${row.actual}/${row.planned}`);
  ok(row && !('paymentState' in row) && !('shortfall' in row), 'and claims no shortfall', row && JSON.stringify([row.paymentState, row.shortfall]));
  ok(period && period.paidBills === 40, 'the paid-bills total counts the 40 that left', period && period.paidBills);
  const held = worldFor(LINKED, [pay(40, link)], { fixed: true });
  ok(held.row && held.row.paymentState === 'partly-paid' && held.row.shortfall === 50 && held.row.shortfallTrust === 'calculated',
    'the same 40 on a fixed 90 bill: partly paid, 50.00 short (calculated)', held.row && JSON.stringify([held.row.paymentState, held.row.shortfall, held.row.shortfallTrust]));
  ok(held.row && held.row.status === 'still due' && held.row.remaining === 50 && held.row.actual === 40,
    'the fixed bill still holds 50', held.row && `${held.row.status} ${held.row.remaining} ${held.row.actual}`);
  const untied = worldFor(HYDRO, [pay(40)]);
  ok(untied.row && untied.row.status !== 'PAID' && untied.row.remaining === 90 && untied.row.actual == null
    && !('paymentState' in untied.row) && !('shortfall' in untied.row) && untied.period.paidBills === 0,
    'an untied 40 pays nothing: 90 stays due, no shortfall claim, paid bills 0',
    untied.row && `${untied.row.status} ${untied.row.remaining} ${untied.row.actual} ${untied.period.paidBills}`);
}
{
  const { row } = worldFor(HYDRO, [pay(89.99)]);
  ok(row && row.paymentState === 'partly-paid' && row.shortfall === 0.01, 'one cent short is Partly paid (any shortfall)', row && row.shortfall);
}
{
  const exact = worldFor(HYDRO, [pay(90)]).row;
  ok(exact && exact.status === 'PAID' && !('paymentState' in exact) && !('shortfall' in exact), 'an exact payment is Paid, not partly paid',
    JSON.stringify(exact && exact.paymentState));
  const over = worldFor({ ...HYDRO, rule: { settlesWhen: 'amount-at-least' } }, [pay(100)]).row;
  ok(over && over.status === 'PAID' && !('paymentState' in over) && over.excess === 10, 'an overpayment is Paid with its excess, not partly paid',
    JSON.stringify(over && over.paymentState));
  const none = worldFor(HYDRO, []).row;
  ok(none && none.status !== 'PAID' && !('paymentState' in none), 'an unpaid bill is not partly paid', none && none.status);
}
{
  // Only a fixed bill claims a shortfall (OD-050). This says how sure the 50 is, not whether it is still held.
  const est = worldFor({ ...LINKED, confidence: 'estimated' }, [pay(40, link)], { fixed: true }).row;
  ok(est && est.paymentState === 'partly-paid' && est.shortfall === 50 && est.shortfallTrust === 'estimated', 'an estimated plan makes the shortfall estimated',
    est && est.shortfallTrust);
  const unknown = worldFor({ ...LINKED, confidence: 'unknown' }, [pay(40, link)], { fixed: true }).row;
  ok(unknown && !('paymentState' in unknown) && unknown.status === 'PAID', 'an unestablished planned amount makes no shortfall claim (as no excess claim)',
    unknown && unknown.paymentState);
}

console.log('Rule 2: a tied pending payment counts as paid, once (OD-089); an untied one pays nothing');
{
  const paidOnce = x => x.row && x.row.status === 'PAID' && x.row.actual === 90 && x.row.remaining === 0 && !x.row.paymentPending
    && x.period.paidBills === 90;
  const show = x => x.row && `${x.row.status} ${x.row.actual} ${x.row.remaining} ${x.row.paymentPending} ${x.period.paidBills}`;
  const noted = worldFor(HYDRO, [pay(90, { pending: true, notes: 'bill paid: Invented hydro' })]);
  ok(paidOnce(noted), 'a pending 90 tied by the note: paid at 90, nothing left, no pending mark', show(noted));
  const historyTied = worldFor(HYDRO, [pay(90, { pending: true })]);
  ok(paidOnce(historyTied), 'a pending 90 tied by the bill history: paid at 90', show(historyTied));
  const { row, period } = worldFor(HYDRO, [pay(90, { pending: true })], { history: false });
  ok(row && row.status !== 'PAID' && row.settlement !== 'represented' && row.actual == null && row.remaining === 90 && !('excess' in row),
    'untied pending: never Paid, no actual, the full 90 stays owed, no excess', row && `${row.settlement} ${row.actual} ${row.remaining} ${row.excess}`);
  ok(period && period.paidBills === 0, 'the paid-bills total does not count an untied pending payment', period && period.paidBills);
  const big = worldFor(HYDRO, [pay(120, { pending: true })], { history: false }).row;
  ok(big && big.status !== 'PAID' && !('excess' in big), 'an untied pending amount above plan prints no excess and is not Paid', big && `${big.status} ${big.excess}`);
}
{
  // a posted payment that links wins over a pending one for the same occurrence
  const { row } = worldFor(HYDRO, [pay(90, { pending: true, id: 'p1' }), pay(90, { id: 'p2' })]);
  ok(row && (row.status === 'PAID' || row.status === 'pending'), 'with a pending and a posted candidate the row is never both', row && row.status);
}
{
  // OD-089: once tied, a pending debit under an amount-at-least rule counts, and reads as the posted 100 above does.
  const rule = { ...HYDRO, rule: { settlesWhen: 'amount-at-least' } };
  const { row } = worldFor(rule, [pay(100, { pending: true })]);
  ok(row && row.status === 'PAID' && row.actual === 100 && row.excess === 10 && row.remaining === 0 && !('paymentState' in row),
    'an amount-at-least rule, tied by history: a pending 100 on the 90 bill is Paid at 100 with its excess 10', JSON.stringify(row));
  // With no earlier payment and no note nothing ties it, so it pays nothing.
  const untied = worldFor(rule, [pay(100, { pending: true })], { history: false }).row;
  ok(untied && untied.status !== 'PAID', 'the same pending 100 with no history and no note is not Paid', untied && untied.status);
  const near = worldFor(HYDRO, [H.lm({ date: '2026-10-12', amount: 90, category: 'Utilities', account: 'chequing-a', payee: 'Some other merchant', pending: true })]).row;
  ok(near && near.status !== 'PAID' && near.status !== 'pending', 'a pending debit from a different payee is not linked by name or amount: not pending, not Paid', near && near.status);
}

console.log('Rule 3: a late linked payment is counted once, in the period of the occurrence it settles');
{
  const late = { ...HYDRO, rule: { postingDateRule: 'due-or-up-to-two-days-after' } };
  const { periods, row } = worldFor(late, [pay(90, { date: '2026-10-14' })]);
  ok(row && row.status === 'PAID' && row.actual === 90, 'a payment two days late settles the occurrence once (Paid, actual 90)', row && `${row.status} ${row.actual}`);
  const total = periods.reduce((sum, p) => sum + (p.paidBills || 0), 0);
  ok(total === 90, 'across every published period the paid-bills total counts the 90 exactly once', String(total));
  const rows = periods.flatMap(p => (p.bills || []).filter(b => b.id === 'hydro' && b.status === 'PAID'));
  ok(rows.length === 1, 'exactly one Paid hydro row exists across the published periods', String(rows.length));
}

console.log('Scheduled fees (Grok Bot, rule 17, LEDGER A item 1), and no shortfall claim on a row Forecast reset to unpaid');
{
  // Scheduled fee (tdfees), 24 allowance, the incumbent posted two-leg pair. Expected by hand from Grok's rule:
  //   16 posted: Partly paid, counts at 16 (paid bills 16), the other 8 stays to confirm, estimated, in this period (remaining 8),
  //              never Paid; period cost stays the 24 allowance.
  //   24 posted: Paid, nothing else.
  //   28 posted: counts at 28 (paid bills 28, period cost 28), Paid with "$4.00 over planned · Review in Lunch Money".
  const Live = require('../scripts/live-plan');
  const feeFixture = require('./fixtures/scheduled-fee-routing-data');
  const expected = {
    16: { state: 'partly-paid', shortfall: 8, paid: 16, remaining: 8, total: 24 },
    24: { state: undefined, shortfall: undefined, paid: 24, remaining: 0, total: 24 },
    28: { state: undefined, shortfall: undefined, paid: 28, remaining: 0, total: 28 },
  };
  for (const posted of [16, 24, 28]) {
    const want = expected[posted];
    const x = feeFixture(posted);
    const live = Live.fromObservation(x);
    const packet = live.data.liveOverlay.currentPeriodActuals;
    const advice = F.recommend(live.data.plan, x.asOf, { debts: live.data.debts, currentPeriodActuals: packet });
    const period = advice.payPeriodViews.find(row => row.start <= x.asOf && row.end >= x.asOf);
    const fee = (period.bills || []).find(b => b.id === 'tdfees');
    ok(fee && fee.paymentState === want.state && fee.shortfall === want.shortfall
      && (want.shortfall ? fee.shortfallTrust === 'estimated' : !('shortfallTrust' in fee)),
    `scheduled fee, ${posted} posted on a 24 allowance: payment state ${want.state || 'none'}, shortfall ${want.shortfall || 'none'}`,
    fee && JSON.stringify({ s: fee.paymentState, sf: fee.shortfall, t: fee.shortfallTrust }));
    ok(fee && (posted === 28) === (fee.excessReview === true), `review flag only above the allowance (${posted})`, fee && String(fee.excessReview));
    ok(period.paidBills === want.paid && period.remainingBills === want.remaining && period.totalBillsThisPeriod === want.total,
      `figures as on main (${posted}): paid ${want.paid}, remaining ${want.remaining}, total ${want.total}`,
      JSON.stringify({ paid: period.paidBills, remaining: period.remainingBills, total: period.totalBillsThisPeriod }));
  }
}
{
  // An early PARTIAL payment linked to a bill due in the NEXT pay period: Forecast resets that future row to planned/upcoming,
  // remaining 90, actual 0, so that period never holds less than it may still owe. A full early payment reads Paid there
  // (Dale, #821 6961042821; test-early-paid-planned-period.js); a partial does not (lead ruling, partial remainders are a
  // separate rule). It must carry no shortfall claim, so the Bills list cannot say "$50.00 still to pay" off a reset row.
  const w = H.baseWorld();
  w.asOf = '2026-10-21';
  w.bills = [{ ...HYDRO, day: 24, rule: { postingDateRule: 'covers-early-or-due-on-or-before-posting' } }];
  // Last month's payment (Sept 24, same payee) is the bill's own history.
  w.transactions = [pay(90, { date: '2026-09-24' }), pay(40, { date: '2026-10-21' })];
  const r = H.observe(w);
  if (r.error) throw r.error;
  const rec = F.recommend(r.plan, w.asOf, { currentPeriodActuals: r.packet });
  const next = rec.defaultView.calendarPeriods.find(p => p.start <= '2026-10-24' && p.end >= '2026-10-24');
  const row = (next.bills || []).find(b => b.id === 'hydro');
  // The history is one 90, so a payee-named 40 is not tied: the future row stays at its plan.
  ok(row && row.status !== 'PAID' && row.remaining === 90,
    'the early untied 40 leaves the future row due at 90', row && `${row.status} ${row.settlement} ${row.actual} ${row.remaining}`);
  ok(row && !('paymentState' in row) && !('shortfall' in row) && !('shortfallTrust' in row) && !('shortfallSource' in row),
    'and carries no partly-paid or shortfall fields', row && JSON.stringify({ s: row.paymentState, sf: row.shortfall }));
  // The tied side: the same early 40, three days before the due date, with the recurring link.
  w.bills = [{ ...LINKED, day: 24, rule: { ...LINKED.rule, postingDateRule: 'covers-early-or-due-on-or-before-posting' } }];
  w.transactions = [pay(90, { date: '2026-09-24' }), pay(40, { date: '2026-10-21', ...link })];
  const o = H.observe(w);
  if (o.error) throw o.error;
  const tied = F.recommend(o.plan, w.asOf, { currentPeriodActuals: o.packet }).defaultView.calendarPeriods
    .find(p => p.start <= '2026-10-24' && p.end >= '2026-10-24').bills.find(b => b.id === 'hydro');
  ok(tied && tied.status === 'PAID' && tied.actual === 40 && tied.remaining === 0,
    'the early linked 40 pays the future row at 40', tied && `${tied.status} ${tied.actual} ${tied.remaining}`);
}
console.log('Rule 5: the scheduled-fee path is untouched');
{
  const base = fs.readFileSync(path.join(__dirname, '..', 'docs', 'connectivity', 'transaction-identity.json'), 'utf8');
  ok(/MONTHLY ACCOUNT FEE/.test(base) && /two-leg-sum/.test(base), 'the two-account fee rules are still declared as on main (their suite: test-scheduled-fee-routing.js)');
}

// exitCode, not exit(): the node:test cases above run after this line.
if (failures) { console.error(`\n${failures} FAILED`); process.exitCode = 1; }
else console.log('\nPASS bills partly paid and payment pending');
