'use strict';
/* Census rank 3 (lead dispatch 2026-11-17): a paycheque that posts one business
 * day late no longer blanks the live plan.
 *
 * Since #1325 the matcher settles these late credits itself; the hold-off in
 * futureIncomeUncertainty keeps only the cases the matcher declines, pinned in
 * test/test-payroll-late-hold-off-remaining.js. Naming Dale's pay item (BACKLOG)
 * retires it.
 *
 * Rule (scripts/provider-observe.js futureIncomeUncertainty, payroll only):
 * a POSTED payroll-identified credit dated within one business day after the
 * payday just before it, when nothing claimed that payday, is that payday's
 * late posting. Since the lead's 2026-11-18 dispatch the matcher settles that
 * payday from it, at its actual amount, exactly as on time; it is never the next pay. Business
 * days are Forecast's (Monday to Friday, no holiday calendar). A single
 * identified posting further into the gap can count as dated cash without
 * settling an occurrence. Competing or non-posted evidence keeps its hold.
 *
 * Path: invented raw Lunch Money payload -> scripts/live-plan.js (acceptance
 * harness) -> served data -> Forecast.recommend. Invented schedule: biweekly
 * pay of 1400 from Friday 2026-10-09; plan date 2026-10-14 (a Wednesday). Every
 * expected value is hand-derived from that schedule.
 * `node test/test-payroll-late-posting.js`
 */
const assert = require('node:assert/strict');
const H = require('./acceptance/harness.js');
const Memory = require('../scripts/server-observation-memory');
const F = require('../public/forecast.js');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

const pay = (date, raw, payee = 'Invented employer', amount = 1400) =>
  H.lm({ date, amount: -amount, category: 'Payroll', account: 'chequing-a', payee, raw });
function run(txs, asOf) {
  const w = H.baseWorld();
  if (asOf) w.asOf = asOf;
  w.transactions = txs;
  const r = H.dataOf(w);
  if (r.error) throw r.error;
  const rec = F.recommend(r.data.plan, w.asOf, { currentPeriodActuals: r.packet, debts: r.data.debts });
  const current = rec.defaultView.calendarPeriods.find(p => p.start <= w.asOf && p.end >= w.asOf);
  const future = F.expandEvents(r.data.plan, w.asOf, '2026-11-30', {})
    .filter(e => e.kind === 'income').map(e => e.date + ':' + e.amount);
  return { r, current, future, operatingPlan: r.data.liveOverlay.operatingPlan, note: r.data.liveOverlay.operatingPlanNote };
}
const live = s => s.operatingPlan === 'live' && !s.note;
const held = s => s.operatingPlan === 'unavailable';

// Hand-derived: paydays 2026-10-23, 2026-11-06 and 2026-11-20 lie after the plan date, each 1400, each once.
const FUTURE = ['2026-10-23:1400', '2026-11-06:1400', '2026-11-20:1400'];

console.log('Business days are Forecast\'s: Monday to Friday, no holiday calendar');
ok(F.businessDaysAfter('2026-10-09', '2026-10-12') === 1, 'Friday to Monday is one business day');
ok(F.businessDaysAfter('2026-10-09', '2026-10-13') === 2, 'Friday to Tuesday is two');
ok(F.businessDaysAfter('2026-10-09', '2026-10-10') === 0, 'Friday to Saturday is none');

console.log('The late-Monday paycheque restores the plan');
const onTime = run([pay('2026-10-09')]);
// A replay re-reads the SAME Lunch Money row, so the late deposit keeps one provider id.
const lateTx = () => pay('2026-10-12', { id: 91001 });
const late = run([lateTx()]);
ok(live(onTime), 'positive control: the on-time Friday pay keeps the plan live');
ok(live(late), 'the pay landing Monday, one business day late, keeps the plan live', JSON.stringify([late.operatingPlan, late.note]));
ok(!(late.r.data.plan.incomeReconciliation && late.r.data.plan.incomeReconciliation.status === 'unavailable'),
  'no posted-income-occurrence-unresolved hold is published');
ok(!/Early deposit to confirm/.test(JSON.stringify(late.r.data)), 'the misleading "Early deposit to confirm … Dale approves" note is gone');

console.log('Zero second cash: the late pay settles its own payday once and is never the next pay');
ok(JSON.stringify(late.future) === JSON.stringify(FUTURE), 'the next three paydays are 1400 each, once each', JSON.stringify(late.future));
ok(JSON.stringify(late.future) === JSON.stringify(onTime.future), 'the future is identical to the on-time case');
ok(late.current.incomeTotal === 1400 && late.current.incomeAdded === 1400,
  'this period\'s income is 1400, never 2800 (the deposit is not counted beside its payday)',
  JSON.stringify([late.current.incomeTotal, late.current.incomeAdded]));
for (const key of ['available', 'afterBills', 'balanceAfterDeductions', 'plannedPeriodClose', 'budgetHold']) {
  ok(late.current[key] === onTime.current[key], `${key} equals the on-time case (${onTime.current[key]})`, String(late.current[key]));
}
// Lead dispatch 2026-11-18 (OWNER DECISION pending on the PR): the late pay now settles the payday, so it is tagged
// exactly as the on-time pay, never more certain than on time.
ok(late.current.incomeTrust === onTime.current.incomeTrust
  && late.current.balanceAfterDeductionsTrust === onTime.current.balanceAfterDeductionsTrust,
  'the late case is tagged exactly as the on-time case, never more certain',
  JSON.stringify([late.current.incomeTrust, onTime.current.incomeTrust, late.current.balanceAfterDeductionsTrust]));

console.log('A replay is idempotent');
const again = run([lateTx()]);
ok(JSON.stringify(again.r.data.liveOverlay) === JSON.stringify(late.r.data.liveOverlay)
  && JSON.stringify(again.future) === JSON.stringify(late.future), 'the same observation twice gives the same served result');
const nextRefresh = run([lateTx()], '2026-10-20');
ok(live(nextRefresh) && JSON.stringify(nextRefresh.future) === JSON.stringify(FUTURE),
  'the next refresh (2026-10-20) still sees the same credit: still live, the next payday still 1400 once',
  JSON.stringify([nextRefresh.operatingPlan, nextRefresh.future]));

console.log('Everything else still holds');
ok(held(run([pay('2026-10-12'), pay('2026-10-13')])), 'two payroll credits after the same unclaimed payday hold the plan');
ok(held(run([pay('2026-10-09'), pay('2026-10-12')])), 'an extra credit after a payday already claimed on time holds the plan');
// Codex P2 on #1290: two compatible receipts on the payday leave it ambiguous, not claimed; a Monday credit must not be
// absorbed as its late pay (main holds this case too).
ok(held(run([pay('2026-10-09', { id: 91101 }), pay('2026-10-09', { id: 91102 }), pay('2026-10-12', { id: 91103 })])),
  'a late credit after a payday whose own receipts compete holds the plan');
const outsideMatch = run([pay('2026-10-13')]);
ok(live(outsideMatch) && outsideMatch.r.packet.representedActuals.every(row => row.id !== 'payroll'),
  'a unique Tuesday receipt keeps the plan live without settling payroll');
ok(held(run([pay('2026-10-12', { is_pending: null })])), 'a late credit not explicitly posted holds the plan');

// Lead dispatch 2026-11-18: the late credit now settles the payday at its actual amount, exactly as on time. Hand-
// derived: on time, a 700 credit publishes 700 and a 2800 publishes 2800; late, the same (never 1400, never 1401).
console.log('A late credit of any amount settles at that amount, exactly as on time');
for (const amount of [700, 1, 2800, 1400.5, 1399.99]) {
  const lateOdd = run([pay('2026-10-12', undefined, undefined, amount)]);
  const onTimeOdd = run([pay('2026-10-09', undefined, undefined, amount)]);
  ok(live(lateOdd) && lateOdd.current.incomeTotal === amount, `a late credit of ${amount} is live and publishes ${amount}`,
    JSON.stringify([lateOdd.operatingPlan, lateOdd.current && lateOdd.current.incomeTotal]));
  ok(live(onTimeOdd) && onTimeOdd.current.incomeTotal === amount, `control: on time, the same ${amount} is live and publishes ${amount}`,
    JSON.stringify([onTimeOdd.operatingPlan, onTimeOdd.current.incomeTotal]));
}
ok(live(run([pay('2026-10-12', undefined, undefined, 1400.004)])), 'a credit within half a cent of 1400 (the identity epsilon) is absorbed');
// Order: a non-qualifying credit listed first must not let a qualifying one after it through, and two exact credits
// hold in either order.
ok(held(run([pay('2026-10-12', { id: 91201 }, undefined, 700), pay('2026-10-12', { id: 91202 })])),
  'a short credit listed before an exact one on the same Monday holds the plan');
ok(held(run([pay('2026-10-12', { id: 91302 }), pay('2026-10-12', { id: 91301 }, undefined, 700)])),
  'an exact credit listed before a short one holds the plan');
ok(held(run([pay('2026-10-12', { id: 91402 }), pay('2026-10-12', { id: 91401 })])),
  'two exact credits, the higher id listed first, hold the plan');
const unidentified = run([pay('2026-10-12', undefined, 'Invented stranger')]);
const unidentifiedMain = 'unchanged from main: this hold reads payroll-identified credits only';
ok(unidentified.operatingPlan === 'live', 'an unidentified credit was never read by this hold, and still is not (' + unidentifiedMain + ')');

// The observed accounts hold 2,500 plus posted credits. The Budget holds
// 400 and no bills, so Available now is the posted total less 400 once.
const DUE = '2026-10-23', NEXT = '2026-11-06';
function readGap(asOf, receipts) {
  const w = H.baseWorld(asOf);
  w.identityRules[0].earlyPayrollNote = true;
  w.transactions = [pay('2026-10-09', { id: 91500 }), ...receipts.map(([date, amount, raw], i) =>
    pay(date, { id: 91501 + i, ...raw }, 'Invented employer', amount))];
  w.accounts.find(row => row.id === 'chequing-a').value += receipts.reduce((sum, [, amount]) => sum + amount, 0);
  const { data, packet } = H.dataOf(w);
  const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
  const view = start => advice.payPeriodViews.find(period => period.start === start);
  return { data, packet, view, payroll: date => view(date).income.find(row => row.id === 'payroll') };
}
const prior = readGap('2026-10-22', []);
const priorSnapshot = JSON.stringify(prior.packet);
for (let delay = 0; delay <= 13; delay += 1) {
  const posted = F.addDays(DUE, delay), received = 1375;
  for (const next of [false, true]) {
    // Each case is a different household journal. Reuse a close only
    // within the same case, never between alternate posting histories.
    H.resetCaptures();
    if (next) readGap(posted, [[posted, received]]);
    const reading = readGap(next ? '2026-11-07' : posted, [[posted, received], ...(next ? [[NEXT, 1400]] : [])]);
    assert.equal(reading.data.liveOverlay.operatingPlan, 'live');
    assert.equal(Memory.planWithheld(reading.data), false);
    assert.equal(Memory.completeTransactionCohort(reading.data), true);
    const current = reading.view(next ? NEXT : DUE);
    const postedCash = 2500 + received + (next ? 1400 : 0);
    assert.equal(current.fromTodayFunding.currentCash, postedCash);
    assert.equal(current.fromTodayFunding.availableNow, postedCash - 400);
    assert.equal(reading.view(DUE).incomeTotal, received, 'schedule and receipt never both count');
    assert.equal(reading.view(DUE).stackSummary.income.total.amount, received);
    if (!next) assert.equal(current.stackSummary.surplus.amount, received - 400, 'use the deposit less the Budget once');
    assert.deepEqual(reading.packet.representedActuals.filter(row => row.id === 'payroll')
      .map(row => [row.date, row.postedOn, row.actual]), [
      ['2026-10-09', '2026-10-09', -1400],
      ...(delay <= 3 ? [[DUE, posted, -received]] : []),
      ...(next ? [[NEXT, NEXT, -1400]] : []),
    ]);
    if (delay <= 3) {
      assert.equal(reading.payroll(DUE).actual, -received);
    } else {
      assert.equal(reading.payroll(DUE).status, 'unresolved');
      assert.equal(reading.payroll(DUE).actual, null);
      assert.deepEqual(reading.view(DUE).income.filter(row => row.otherIncome).map(row => [row.date, row.actual]),
        [[posted, received]], 'retain the original deposit date exactly once');
    }
    assert.equal(reading.payroll(NEXT).actual, next ? -1400 : null);
    assert.equal(reading.payroll(NEXT).earlyReceiptLegs, undefined);
    if (!next && delay >= 7) {
      assert.equal(reading.view(NEXT).incomeTotal, null, 'do not project a second payday from a midpoint or later receipt');
      assert.equal(reading.view(NEXT).stackSummary.surplus.amount, null);
      assert.equal(reading.view(NEXT).budgetHold, 400);
      assert.equal(reading.payroll(NEXT).status, 'unresolved');
    }
    if (next) {
      assert.equal(current.incomeTotal, 1400, 'a distinct new deposit clears the uncertainty');
      const archive = H.capturedRecords();
      if (archive.some(row => row.content.kind === 'closing' && row.content.period.start === DUE)) {
        const replay = readGap('2026-11-07', [[posted, received], [NEXT, 1400]]);
        assert.ok(replay.view(DUE).capturedClose);
        assert.equal(replay.view(DUE).incomeTotal, received);
        if (delay >= 4) {
          assert.notEqual(replay.payroll(DUE).status, 'received');
          assert.equal(replay.payroll(DUE).actual, null);
        }
        assert.deepEqual(H.capturedRecords(), archive, 'a repeat refresh cannot replace the saved close');
      }
    }
  }
}
H.resetCaptures();
const early = readGap('2026-10-27', [['2026-10-27', 1375, { notes: 'early pay for scheduled payday 2026-11-06' }]]);
assert.deepEqual(early.packet.representedActuals.filter(row => row.id === 'payroll' && row.date === NEXT)
  .map(row => [row.date, row.postedOn, row.actual]), [[NEXT, '2026-10-27', -1375]]);
assert.equal(early.packet.transactions.some(row => row.unassignedPayrollPrior), false);
for (const raw of [{ is_pending: null }, { recurring_id: 23456 }, { notes: 'item: unrelated' }]) {
  const conflict = run([pay('2026-10-13', raw)]);
  assert.equal(conflict.r.packet.transactions.some(row => row.unassignedPayrollPrior), false);
}
assert.ok(held(run([pay('2026-10-13', { id: 91330 }), pay('2026-10-14', { id: 91331 })])),
  'two competing employer receipts keep their hold');
const reusedId = run([pay('2026-10-13', { id: 91411 }, 'Invented employer', 1375),
  pay('2026-10-13', { id: 91411, is_pending: null }, 'Invented sender', 2)]);
assert.ok(held(reusedId), 'a conflicting row with an unknown posting state still owns its transaction ID');
assert.equal(reusedId.r.packet.transactions.some(tx => tx.unassignedPayrollPrior), false);
assert.ok(reusedId.r.packet.transactions.length > 0, 'do not lose the packet to an invalid assignment');
assert.equal(JSON.stringify(prior.packet), priorSnapshot, 'later receipts do not rewrite an earlier reading');
assert.deepEqual(readGap('2026-10-22', []).packet, prior.packet, 'a replay of the earlier source is unchanged');

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nAll payroll late-posting checks passed.');
