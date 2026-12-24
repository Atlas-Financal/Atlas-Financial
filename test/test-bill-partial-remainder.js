'use strict';
/* D2 (lead dispatch 2026-11-18, census 12; gate ruled on #1320): a fixed bill paid in part keeps its remainder reserved.
 * "Fixed" is `amountFixed: true` on the served plan row. Rule 17 (#1832): matching payment history NEVER derives
 * that flag -- only a owner name N1-confirmed recurring item does, and none exists -- so the tests below set the flag on the
 * served plan through the harness's dataPatch hook, standing in for the future owner name N1-approved derivation. A hand
 * mark in the canonical plan is still dropped by the served-plan overlay (section 0, 3e); `confirmed` alone is
 * confidence in the planned figure, not a fixed price, so a confirmed bill without the flag is unchanged.
 *
 *   1. A fixed bill (marked, confirmed planned amount) with one linked posted payment below the planned amount stays still due:
 *      paid shows the amount paid, remaining shows the rest, and the rest is held once (bills still to pay, the cash walk,
 *      the payday plan, after-bills).
 *   2. The full planned cost is assigned once (Balance After Deductions, the period bill load, the bills total).
 *   3. A variable bill (estimated planned amount): its expected price alone proves no remaining debt, so it keeps today's
 *      behaviour (PAID, nothing held).
 *
 * Invented world: test/acceptance/harness.js base world as of 2026-10-14, current pay period Oct 9-22, one invented hydro
 * bill of $90 due Oct 12. The bank balances in that world do not move with the payment, so every comparison is between
 * worlds that differ only in the payment: paid in full ($90), paid in part ($40), and unpaid. By hand:
 *   - paid in part holds 90 - 40 = 50 more than paid in full, and 40 less than unpaid;
 *   - paid in part assigns the same full $90 as paid in full.
 * Expected values are written by hand from those rules, never read back from the code under test.
 *
 * `node test/test-bill-partial-remainder.js`
 */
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
const near = (a, b) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 0.005;

const HYDRO = { id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed', payee: 'Invented hydro' };
const pay = (amount, date = '2026-10-12') => H.lm({ date, amount, category: 'Utilities', account: 'chequing-a', payee: 'Invented hydro' });
// The history that used to derive the flag: three posted $90 payments for completed occurrences (on the bill's own due day),
// the newest within two months of the plan date. As in production, the 200-day read also carries the current period's
// payment itself (Codex P1 on #1355): `current` adds it, so a partial payment is in the history and must not turn the
// flag off. Under Rule 17 (#1832) the history derives nothing, so the flag is set on the served plan directly,
// standing in for the future owner name N1-approved derivation.
const fixedHistory = (current = [], dates = ['2026-07-12', '2026-08-12', '2026-09-12']) =>
  ({ transactions: dates.map(d => pay(90, d)).concat(current) });

function world(paid, { confidence = 'confirmed', pool = false, day = 12, fixed = true, tolerance = null } = {}) {
  const w = H.baseWorld();
  w.bills = [{ ...HYDRO, confidence, day, ...(tolerance === null ? {} : { rule: { amountToleranceDollars: tolerance } }) }];
  if (pool) w.savingsPool = true;
  w.transactions = paid ? [pay(paid, '2026-10-' + String(day).padStart(2, '0'))] : [];
  if (fixed) w.amountHistory = fixedHistory(w.transactions);
  // Rule 17 (#1832): the history derives no flag, so a fixed bill here carries
  // amountFixed on the served plan via the harness's dataPatch hook, standing in for the future owner name N1-approved
  // derivation. The patch runs after the served-plan overlay (which still drops a hand mark from the canonical
  // plan), so every consumer of the served document -- recommend here, and the stack page, which re-observes
  // from the world -- sees the same flag.
  if (fixed) w.dataPatch = data => { data.plan.bills.find(b => b.id === 'hydro').amountFixed = true; };
  const r = H.observe(w);
  if (r.error) throw r.error;
  const rec = F.recommend(r.plan, w.asOf, { currentPeriodActuals: r.packet });
  const period = rec.defaultView.calendarPeriods.find(p => p.start <= w.asOf && p.end >= w.asOf);
  return { w, rec, period, row: period.bills.find(b => b.id === 'hydro'), day0: rec.sim.daily[0].balance,
    section: rec.defaultView.billSections[0], dv: rec.defaultView };
}

const full = world(90), part = world(40), none = world(0);

test('Stack reserves only the unpaid part of a fixed bill and counts the full bill once', async () => {
  // Admit the lower debit only in the explicitly tolerant fixture. The no-tolerance control stays due for 90.
  const eligible = world(40, { tolerance: 50 });
  const fixtures = [[eligible, 40, 50, false], [part, null, 90, false], [full, 90, 0, true], [none, null, 90, false]];
  for (const [fixture, paid, remainder, checked] of fixtures) {
    const isPartial = fixture === eligible;
    const x = await stackBillAmounts(fixture.w, '2026-10-09', 'hydro', '2026-10-12', isPartial);
    assert.deepEqual([x.bill.actual, x.bill.planned, x.bill.remaining, x.remaining, x.totals.other],
      [paid, 90, remainder, remainder, 90], 'the actual and held remainder assign the bill once');
    assert.equal(x.cardAmount, '$90', 'the card shows the full assigned bill');
    if (isPartial) {
      assert.deepEqual(x.sheetPartial, ['$40', '$50'], 'the sheet separates the paid instalment from what is left');
      assert.match(x.disclosure, /Paid \$40 · Left \$50/, 'the row repeats the amounts without a Paid check');
      assert.match(x.sheetHeadline, /Oct 12/, 'the sheet keeps the occurrence due date');
    } else {
      assert.equal(x.sheetPartial, null, 'the controls are not partly paid');
    }
    assert.deepEqual([x.cardPaid, x.sheetPaid], [checked, checked], 'only the fully paid occurrence gets the Paid check');
  }
});

test('an estimated fee shortfall never takes the firm fixed-bill display', async () => {
  const feeFixture = require('./fixtures/scheduled-fee-routing-data');
  const Live = require('../scripts/live-plan');
  const { loadStackPage } = require('./lib/budget-page-harness');
  const page = await loadStackPage({ data: Live.fromObservation(feeFixture(16)).data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
  const fee = view.bills.find(b => b.id === 'tdfees');
  assert.deepEqual([fee.actual, fee.shortfall, fee.shortfallTrust], [16, 8, 'estimated']);
  const sheet = () => page.sandbox.StackSheet.html(ctx, 'bill:' + fee.id + '@' + fee.date);
  assert.ok(sheet(), 'the fee still opens its own sheet');
  assert.doesNotMatch(sheet(), /<dt>Left<\/dt>/);
  // Isolate the trust gate: even if Forecast supplies the fixed-partial
  // shape in the future, these existing estimated cents are not firm.
  Object.assign(fee, { partlyPaidRemainder: true, remaining: 8 });
  assert.doesNotMatch(sheet(), /<dt>Left<\/dt>/, 'an estimated remainder must not print as firm');
  assert.equal(page.sandbox.StackSheet.partialBillAmounts(fee, view), null,
    'the shared Bills row reader also withholds the firm partial display');
});

console.log('0. A confirmed bill without the amountFixed mark is unchanged (PAID, nothing held)');
{
  // Confirmed is confidence in the planned 90, not a fixed price: 40 posted may simply be a cheaper bill. Every figure
  // equals the paid-in-full world except the row's own paid amount, as on main.
  const uFull = world(90, { fixed: false }), uPart = world(40, { fixed: false });
  const r = uPart.row;
  // RP-BILLS re-point, rule 3 (matching within +/-2 days, amount tolerance opt-in): no tolerance is declared, so the 40 does not
  // match the 90 occurrence; nothing settles, no partial remainder is formed, and the bill stays reserved in full (90). The 40 is
  // unsorted household spending (rule 3.3), inside the 400 pot's room (rule 3.7: max(400, 40) = 400), and this world's bank balances do
  // not move with the payment, so every reserve figure equals the unpaid world's.
  // Hand: row still due, remaining 90, actual null (a dash), no Partly paid label; still to pay 90; the cash walk and after bills are
  // 90 below paid in full. Was: PAID at 40 with the Partly paid label, nothing held.
  ok(r && r.status === 'still due' && r.remaining === 90 && r.actual === null && !Object.hasOwn(r, 'paymentState') && !('partlyPaidRemainder' in r),
    'unmarked confirmed 90 paid 40: not matched (rule 3), still due for the whole 90, no Partly paid label', r && `${r.status} ${r.remaining} ${r.actual} ${r.paymentState}`);
  ok(uPart.period.remainingBills === 90 && near(uPart.day0, uFull.day0 - 90) && near(uPart.dv.afterBills, uFull.dv.afterBills - 90),
    'still to pay 90; the cash walk and after bills are 90 below paid in full', `${uPart.period.remainingBills} ${uPart.day0}/${uFull.day0} ${uPart.dv.afterBills}/${uFull.dv.afterBills}`);
  const flaggedPlan = H.observe(Object.assign(H.baseWorld(), { bills: [{ ...HYDRO }], amountHistory: fixedHistory() })).plan;
  flaggedPlan.bills.find(b => b.id === 'hydro').amountFixed = true;
  const flagged = F.expandEvents(flaggedPlan, '2026-10-01', '2026-10-31', {});
  const unflagged = F.expandEvents(H.observe(Object.assign(H.baseWorld(), { bills: [{ ...HYDRO }] })).plan, '2026-10-01', '2026-10-31', {});
  ok(flagged.some(e => e.id === 'hydro' && e.amountFixed === true) && unflagged.every(e => e.id !== 'hydro' || !('amountFixed' in e)),
    'the flag rides on the bill\'s events only when the served plan carries it');
}

console.log('1. A fixed bill paid $40 of $90 stays still due for the whole $90 (rule 3: no tolerance declared, no match)');
// RP-BILLS re-point, rule 3 (matching within +/-2 days, amount tolerance opt-in): no tolerance is declared, so the 40 does not
  // match the 90 occurrence; nothing settles, no partial remainder is formed, and the bill stays reserved in full (90). The 40 is
  // unsorted household spending (rule 3.3), inside the 400 pot's room (rule 3.7: max(400, 40) = 400), and this world's bank balances do
  // not move with the payment, so every reserve figure equals the unpaid world's.
{
  const r = part.row;
  ok(r && r.status === 'still due' && r.status !== 'PAID', 'the row is still due, not PAID', r && r.status);
  // Hand: actual null (no matched payment), remaining 90, planned 90; paid bills 0, still to pay 90 (was 40 / 50 / 90 and 40 / 50).
  ok(r && r.status === 'still due' && r.actual === null && r.remaining === 90 && r.planned === 90, 'paid nothing matched, remaining 90, planned 90', r && `${r.actual} ${r.remaining} ${r.planned}`);
  ok(part.period.paidBills === 0 && part.period.remainingBills === 90,
    'this period: paid bills 0, bills still to pay 90', `${part.period.paidBills} ${part.period.remainingBills}`);
  ok(full.period.remainingBills === 0 && none.period.remainingBills === 90, 'controls: paid in full 0 still to pay, unpaid 90',
    `${full.period.remainingBills} ${none.period.remainingBills}`);
}

console.log('2. The whole $90 is held once in cash (rule 3)');
{
  // RP-BILLS re-point, rule 3 (matching within +/-2 days, amount tolerance opt-in): no tolerance is declared, so the 40 does not
  // match the 90 occurrence; nothing settles, no partial remainder is formed, and the bill stays reserved in full (90). The 40 is
  // unsorted household spending (rule 3.3), inside the 400 pot's room (rule 3.7: max(400, 40) = 400), and this world's bank balances do
  // not move with the payment, so every reserve figure equals the unpaid world's.
  // Hand: part.day0 = full.day0 - 90 = none.day0; after bills 90 below paid in full (was 50 / 40 / 50).
  ok(near(part.day0, full.day0 - 90), 'the cash walk holds 90 more than paid in full', `${part.day0} vs ${full.day0}`);
  ok(near(part.day0, none.day0), 'and the same as unpaid (the unmatched 40 reserves nothing off the bill)', `${part.day0} vs ${none.day0}`);
  ok(near(part.dv.afterBills, full.dv.afterBills - 90), 'after bills is 90 lower than paid in full', `${part.dv.afterBills} vs ${full.dv.afterBills}`);
  const poolFull = world(90, { pool: true }).rec.paydayAllocation, poolPart = world(40, { pool: true }).rec.paydayAllocation;
  // Hand: the payday plan wants the whole 90 (was 50); nothing when paid in full.
  ok(poolFull && poolPart && poolPart.obligations.wanted === 90 && poolFull.obligations.wanted === 0,
    'the payday plan reserves the 90 (and nothing when paid in full)', `${poolPart && poolPart.obligations.wanted} ${poolFull && poolFull.obligations.wanted}`);
  // The current-period action list reads the same owner (second Bills row builder, currentPeriodBills).
  const action = world(40).rec.currentPeriodAction, actionFull = world(90).rec.currentPeriodAction;
  const aRow = action && (action.bills || []).find(b => b.id === 'hydro');
  const due = action && (action.thisPaydayDue || []).find(b => b.id === 'hydro');
  // Hand: 90 remaining, actual null, listed due this payday with 90 (was 50 / 40 / 50).
  ok(aRow && aRow.remaining === 90 && aRow.actual === null && due && due.remaining === 90
    && !(actionFull.thisPaydayDue || []).some(b => b.id === 'hydro'),
    'the current-period action list: 90 remaining, listed due this payday (not when paid in full)', `${aRow && aRow.remaining} ${due && due.remaining}`);
}

console.log('2b. Due and paid in part on the as-of day (Oct 14): the whole $90 is held (rule 3)');
{
  // RP-BILLS re-point, rule 3 (matching within +/-2 days, amount tolerance opt-in): no tolerance is declared, so the 40 does not
  // match the 90 occurrence; nothing settles, no partial remainder is formed, and the bill stays reserved in full (90). The 40 is
  // unsorted household spending (rule 3.3), inside the 400 pot's room (rule 3.7: max(400, 40) = 400), and this world's bank balances do
  // not move with the payment, so every reserve figure equals the unpaid world's. Hand: still due, 90 remaining; walk 90 below paid in full and equal to unpaid (was 50 / 50 / 40).
  const tFull = world(90, { day: 14 }), tPart = world(40, { day: 14 }), tNone = world(0, { day: 14 });
  ok(tPart.row && tPart.row.status === 'still due' && tPart.row.remaining === 90, 'still due, 90 remaining',
    tPart.row && `${tPart.row.status} ${tPart.row.remaining}`);
  ok(near(tPart.day0, tFull.day0 - 90) && near(tPart.day0, tNone.day0), 'the cash walk holds 90: 90 below paid in full, equal to unpaid',
    `${tPart.day0} ${tFull.day0} ${tNone.day0}`);
}

console.log('3. The full $90 is assigned once');
{
  ok(part.period.periodBillLoad === 90 && full.period.periodBillLoad === 90, 'period bill load 90, as paid in full',
    `${part.period.periodBillLoad} ${full.period.periodBillLoad}`);
  ok(part.period.balanceAfterDeductions === full.period.balanceAfterDeductions, 'Balance After Deductions equals paid in full',
    `${part.period.balanceAfterDeductions} ${full.period.balanceAfterDeductions}`);
  // RP-BILLS re-point, rule 3: nothing matched, so the 90 total is all still to pay (was 40 paid + 50).
  ok(part.section.total === 90 && part.section.remainingTotal === 90, 'the bills total is 90 (0 paid + 90 still to pay)',
    `${part.section.total} ${part.section.remainingTotal}`);
  ok(part.period.totalBillsThisPeriod === 90, 'the period bills total is 90', part.period.totalBillsThisPeriod);
}

console.log('3b. One pay period later: a partial payment keeps its evidence in its own period');
{
  const later = paid => {
    const w = H.baseWorld('2026-10-24');
    w.bills = [{ ...HYDRO }];
    w.transactions = paid ? [pay(paid)] : [];
    w.amountHistory = fixedHistory(w.transactions);
    const r = H.observe(w);
    if (r.error) throw r.error;
    r.plan.bills.find(b => b.id === 'hydro').amountFixed = true;
    const rec = F.recommend(r.plan, w.asOf, { currentPeriodActuals: r.packet });
    const current = rec.defaultView.calendarPeriods.find(p => p.start <= w.asOf && p.end >= w.asOf);
    const past = (rec.pastPeriodViews || []).find(p => p.start === '2026-10-09');
    return { current, past, carried: (current.bills || []).find(b => b.id === 'hydro' && b.date === '2026-10-12'),
      closed: past && (past.bills || []).find(b => b.id === 'hydro'), day0: rec.sim.daily[0].balance };
  };
  const lFull = later(90), lPart = later(40), lNone = later(0);
  for (const result of [lPart, lNone, lFull]) {
    ok(!result.carried && result.current.remainingBills === 0, 'no old bill reduces this period');
    ok(near(result.day0, lFull.day0), 'the same observed cash opens the new period');
  }
  // RP-BILLS re-point, rule 3 (matching within +/-2 days, amount tolerance opt-in): no tolerance is declared, so the 40 does not
  // match the 90 occurrence; nothing settles, no partial remainder is formed, and the bill stays reserved in full (90). The 40 is
  // unsorted household spending (rule 3.3), inside the 400 pot's room (rule 3.7: max(400, 40) = 400), and this world's bank balances do
  // not move with the payment, so every reserve figure equals the unpaid world's. Hand: the closed period keeps the whole 90 unconfirmed: actual null, remaining 90; paid 0 + unconfirmed 90 = 90
  // (was 40 paid + 50 shortfall).
  ok(lPart.closed && lPart.closed.status === 'planned' && lPart.closed.actual === null && lPart.closed.remaining === 90,
    'the closed period retains the whole 90 unconfirmed (the unmatched 40 settles nothing)', lPart.closed && `${lPart.closed.status} ${lPart.closed.actual} ${lPart.closed.remaining}`);
  ok(lPart.past.paidBills === 0 && lPart.past.unconfirmedBills === 90 && lPart.past.periodBillLoad === 90,
    '0 paid + 90 unconfirmed = 90 assigned in the scheduled period', `${lPart.past.paidBills} ${lPart.past.unconfirmedBills} ${lPart.past.periodBillLoad}`);

}

{
  const due = '2026-10-12';
  const splitRule = {
    settlesWhen: 'two-leg-sum',
    sameAccountSplitLegs: true,
    payeeMatchMode: 'exact',
  };
  const makeReceipt = (id, amount, originalName) => H.lm({
    id, amount, date: due, category: 'Utilities', account: 'chequing-a', payee: HYDRO.payee, originalName,
  });
  const first = () => makeReceipt(510001, 40, 'Invented hydro first receipt');
  const second = () => makeReceipt(510002, 50, 'Invented hydro second receipt');

  function observeOccurrence(w) {
    const { plan, packet, error } = H.observe(w);
    if (error) throw error;
    plan.bills.find(bill => bill.id === HYDRO.id).amountFixed = true;
    const links = packet.representedActuals.filter(row => row.id === HYDRO.id && row.date === due && row.pending !== true);
    const rec = F.recommend(plan, w.asOf, { currentPeriodActuals: packet });
    const period = rec.defaultView.calendarPeriods.find(p => p.start <= w.asOf && p.end >= w.asOf);
    const bill = period.bills.find(row => row.id === HYDRO.id && row.date === due);
    return { links, bill, period };
  }

  function observeSplit(receipts, duplicateFirstLink = false) {
    const w = H.baseWorld();
    w.bills = [{ ...HYDRO, rule: { ...splitRule, singleLegSettles: true } }];
    w.transactions = receipts;
    if (duplicateFirstLink) {
      // The first posted row matches both rules. The second rule also requires its bank descriptor.
      w.identityRules.push({
        ...splitRule, eventId: HYDRO.id, atlasAccountId: 'chequing-a', direction: 'debit',
        payeePattern: HYDRO.payee, originalNamePattern: 'Invented hydro first receipt',
      });
    }
    return observeOccurrence(w);
  }

  // "Count ledger evidence once" (AMENDMENTS-EXPORT.md:105).
  // The same-account pair requires two distinct ids, both opted in and posted the same day
  // (scripts/provider-observe.js:3552-3568). Two qualifying receipts, 40 + 50 = 90, cover the full 90:
  // one posted actual of 90 with two receipt links, PAID, 90 - 90 = 0 remaining, and 0 left this period.
  // A second rule match for the first receipt still names the same id (provider-observe.js:5786-5795).
  for (const [label, receipts, duplicateFirstLink] of [
    ['40 then 50', [first(), second()], false],
    ['50 then 40', [second(), first()], false],
    ['40 and 50 with the 40 linked twice', [first(), second()], true],
  ]) {
    test('same-account split settles once: ' + label, () => {
      const { links, bill, period } = observeSplit(receipts, duplicateFirstLink);
      assert.deepEqual(links.map(link => link.actual), [90], 'observer emits one summed posted actual');
      assert.equal(links[0].transactionIds?.length, 2, 'one link per receipt');
      assert.ok(links[0].transactionIds.every(Boolean), 'the pair retains both receipt links');
      assert.equal(new Set(links[0].transactionIds).size, 2, 'the receipt links are distinct');
      assert.deepEqual([bill.status, bill.actual, bill.remaining, period.remainingBills],
        ['PAID', 90, 0, 0], 'Forecast assigns the full payment once with nothing still to pay');
      assert.equal(Object.hasOwn(bill, 'partlyPaidRemainder'), false, 'a fully paid bill has no partial remainder');
    });
  }

  // The opted-in lone leg is the occurrence's payment (scripts/provider-observe.js:3584-3589).
  // One distinct 40 comes off the fixed 90 once. Forecast shows actual 40 and holds the remaining 50.
  for (const [label, duplicateFirstLink] of [['linked once', false], ['linked twice', true]]) {
    test('one posted receipt remains a 40 partial when ' + label, () => {
      const { links, bill, period } = observeSplit([first()], duplicateFirstLink);
      assert.deepEqual(links.map(link => link.actual), [40], 'the one receipt contributes one posted actual of 40');
      assert.ok(links[0].transactionId && !Object.hasOwn(links[0], 'transactionIds'), 'only one receipt is linked');
      assert.deepEqual([bill.status, bill.actual, bill.remaining, period.remainingBills, bill.partlyPaidRemainder],
        ['still due', 40, 50, 50, true], 'one 40 payment leaves the fixed bill and period still due for 50');
    });
  }

  test('three split receipts that add up to the plan settle it once', () => {
    // Legs on one account that make the plan exactly are its payment (D148): 40 + 30 + 20 = 90. One posted actual of 90
    // holding the three receipts, PAID, nothing left.
    const { links, bill, period } = observeSplit([
      first(), makeReceipt(510003, 30, 'Invented hydro third receipt'), makeReceipt(510004, 20, 'Invented hydro fourth receipt'),
    ]);
    assert.deepEqual(links.map(link => link.actual), [90], 'observer emits one summed posted actual');
    assert.equal(links[0].transactionIds?.length, 3, 'one link per receipt');
    assert.equal(new Set(links[0].transactionIds.filter(Boolean)).size, 3, 'the receipt links are distinct');
    assert.deepEqual([bill.status, bill.actual, bill.remaining, period.remainingBills],
      ['PAID', 90, 0, 0], 'Forecast assigns the three receipts once with nothing still to pay');
    assert.equal(Object.hasOwn(bill, 'partlyPaidRemainder'), false, 'a fully paid bill has no partial remainder');
  });

  test('one ordinary unmatched receipt keeps the full bill due', () => {
    // RP-BILLS rule 3 and the INT control: 40 has no tolerance against 90, so there is no occurrence link.
    const { links, bill, period } = observeOccurrence(part.w);
    assert.deepEqual(links, [], 'the untolerated 40 produces no occurrence link');
    assert.deepEqual([bill.status, bill.actual, bill.remaining, period.remainingBills],
      ['still due', null, 90, 90], 'the unmatched payment settles none of the 90');
  });
}

console.log('3d. The Bills account closing balance holds the 50 (Codex P1 on #1320)');
{
  const closing = paid => {
    const w = H.baseWorld();
    w.bills = [{ ...HYDRO }];
    w.transactions = paid ? [pay(paid)] : [];
    w.amountHistory = fixedHistory(w.transactions);
    const r = H.observe(w);
    if (r.error) throw r.error;
    r.plan.bills.find(b => b.id === 'hydro').amountFixed = true;
    return F.billsAccountPeriodBalance(r.plan, w.asOf, { currentPeriodActuals: r.packet });
  };
  const bFull = closing(90), bPart = closing(40);
  // RP-BILLS re-point, rule 3 (matching within +/-2 days, amount tolerance opt-in): no tolerance is declared, so the 40 does not
  // match the 90 occurrence; nothing settles, no partial remainder is formed, and the bill stays reserved in full (90). The 40 is
  // unsorted household spending (rule 3.3), inside the 400 pot's room (rule 3.7: max(400, 40) = 400), and this world's bank balances do
  // not move with the payment, so every reserve figure equals the unpaid world's. Hand: remaining bills 90 (0 paid in full); the Bills account closing balance 90 lower (was 50 / 50).
  // The unmatched 40 left the Bills account as household spending (rule 3.3), so it funds 40 of the 400 household target (rule 3.7):
  // closing = observed 2,000 - 90 remaining bills - (400 - 40) household = 1,550; paid in full = 2,000 - 0 - 400 = 1,600.
  ok(bFull && bPart && bPart.remainingBills === 90 && bFull.remainingBills === 0 && near(bPart.amount, bFull.amount - 90 + 40),
    'remaining bills 90 (0 paid in full) and the closing balance 90 - 40 = 50 lower', bPart && `${bPart.remainingBills} ${bPart.amount} vs ${bFull && bFull.amount}`);
}

console.log('3e. A once bill paid in part stays in its scheduled period');
{
  // A once bill never has three payments, so the history never derives it fixed, and a hand mark is dropped from the
  // served plan (one authority). The Forecast mechanics #1320's P1 fixed are still pinned here by setting the flag on the
  // plan Forecast reads, which is what the future owner name N1-approved derivation would do for a recurring bill.
  const onceLater = (paid, { markInForecast = true } = {}) => {
    const w = H.baseWorld('2026-10-24');
    w.bills = [{ id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'once', date: '2026-10-12', confidence: 'confirmed', payee: 'Invented hydro',
      amountFixed: true }];
    w.transactions = paid ? [pay(paid)] : [];
    const r = H.observe(w);
    if (r.error) throw r.error;
    const served = r.plan.bills.find(b => b.id === 'hydro');
    if (markInForecast) served.amountFixed = true;
    const rec = F.recommend(r.plan, w.asOf, { currentPeriodActuals: r.packet });
    const current = rec.defaultView.calendarPeriods.find(p => p.start <= w.asOf && p.end >= w.asOf);
    return { current, row: (current.bills || []).find(b => b.id === 'hydro'), day0: rec.sim.daily[0].balance,
      servedMark: Object.hasOwn(served, 'amountFixed') && !markInForecast };
  };
  const oFull = onceLater(90), oPart = onceLater(40);
  const served = onceLater(40, { markInForecast: false });
  ok(served.servedMark === false, 'a hand amountFixed mark on a once bill is dropped from the served plan (derived only)');
  ok(!oPart.row && oPart.current.remainingBills === 0, 'the unpaid remainder of a past one-off stays in history');
  ok(!oFull.row && oFull.current.remainingBills === 0 && near(oPart.day0, oFull.day0),
    'both open on the observed cash without replaying a prior bill');

}

console.log('4. A variable bill (estimated amount) keeps today\'s behaviour');
{
  const eFull = world(90, { confidence: 'estimated' }), ePart = world(40, { confidence: 'estimated' });
  const r = ePart.row;
  // RP-BILLS re-point, rule 3 (matching within +/-2 days, amount tolerance opt-in): no tolerance is declared, so the 40 does not
  // match the 90 occurrence; nothing settles, no partial remainder is formed, and the bill stays reserved in full (90). The 40 is
  // unsorted household spending (rule 3.3), inside the 400 pot's room (rule 3.7: max(400, 40) = 400), and this world's bank balances do
  // not move with the payment, so every reserve figure equals the unpaid world's. An estimated plan is no tolerance opt-in either. Hand: still due, 90 remaining, actual null; still to pay 90; the walk
  // 90 below paid in full (was PAID at 40, nothing held).
  ok(r && r.status === 'still due' && r.remaining === 90 && r.actual === null, 'paid 40 on an estimated 90: not matched, still due for 90 (rule 3)', r && `${r.status} ${r.remaining} ${r.actual}`);
  ok(ePart.period.remainingBills === 90, 'still to pay 90', ePart.period.remainingBills);
  ok(near(ePart.day0, eFull.day0 - 90), 'the cash walk holds 90 more than paid in full', `${ePart.day0} vs ${eFull.day0}`);
}

console.log('5. Paid in part early (due Oct 24, next pay period; paid Oct 21, as of Oct 21)');
{
  const early = (paid, confidence = 'confirmed') => {
    const w = H.baseWorld();
    w.asOf = '2026-10-21';
    w.bills = [{ ...HYDRO, day: 24, confidence, rule: { postingDateRule: 'covers-early-or-due-on-or-before-posting' } }];
    w.transactions = paid ? [pay(paid, '2026-10-21')] : [];
    // Completed: Jun, Jul, Aug 24 (Sep 24 is the latest due on or before Oct 21, so it is the current occurrence).
    w.amountHistory = fixedHistory(w.transactions, ['2026-06-24', '2026-07-24', '2026-08-24']);
    const r = H.observe(w);
    if (r.error) throw r.error;
    r.plan.bills.find(b => b.id === 'hydro').amountFixed = true;
    const rec = F.recommend(r.plan, w.asOf, { currentPeriodActuals: r.packet });
    const next = rec.defaultView.calendarPeriods.find(p => p.role === 'future');
    // Fix weekly spending at 700 (100 per day) so the cash comparisons isolate the bill.
    const sim = F.simulate(r.plan, w.asOf, { ...rec.simOptions, weeklyVariable: 700 });
    const due = sim.daily.find(d => d.date === '2026-10-24');
    return { next, row: (next.bills || []).find(b => b.id === 'hydro' && b.date === '2026-10-24'),
      onDue: due && due.balance, weekly: rec.weekly };
  };
  const eFull = early(90), ePart = early(40), eNone = early(0);
  // RP-BILLS re-point, rule 3 (matching within +/-2 days, amount tolerance opt-in): no tolerance is declared, so the 40 does not
  // match the 90 occurrence; nothing settles, no partial remainder is formed, and the bill stays reserved in full (90). The 40 is
  // unsorted household spending (rule 3.3), inside the 400 pot's room (rule 3.7: max(400, 40) = 400), and this world's bank balances do
  // not move with the payment, so every reserve figure equals the unpaid world's. Hand: next period still due, actual a dash (rule 3.1-1: no matched payment; zero only when verified), 90 remaining
  // (was 40 paid, 50 remaining).
  ok(ePart.row && ePart.row.status === 'still due' && ePart.row.actual === 0 && ePart.row.remaining === 90,
    'next period: still due, nothing matched (as unpaid), 90 remaining', ePart.row && `${ePart.row.status} ${ePart.row.actual} ${ePart.row.remaining}`);
  // Hand ledger: 2,500 operating cash, 1,400 each fortnight from Oct 23, 90 on each 24th.
  // The 365-day walk keeps a zero buffer. Check each prefix before rounding down to a $5 step.
  let cashBeforeWeekly = 2500, weeklyLimit = Infinity;
  for (let day = 0; day < 365; day++) {
    if (day % 14 === 2) cashBeforeWeekly += 1400;
    if (new Date(Date.UTC(2026, 9, 21 + day)).getUTCDate() === 24) cashBeforeWeekly -= 90;
    weeklyLimit = Math.min(weeklyLimit, cashBeforeWeekly * 7 / (day + 1));
  }
  assert.equal(ePart.weekly, Math.floor(weeklyLimit / 5) * 5, 'the unmatched debit keeps the hand-derived weekly cap');
  ok(near(ePart.onDue, eFull.onDue - 90) && near(ePart.onDue, eNone.onDue),
    'due-day cash holds 90 more than the full-payment control and equals unpaid',
    `${ePart.onDue} vs full ${eFull.onDue} and unpaid ${eNone.onDue}`);
  // RP-BILLS re-point, rule 3 (matching within +/-2 days, amount tolerance opt-in): no tolerance is declared, so the 40 does not
  // match the 90 occurrence; nothing settles, no partial remainder is formed, and the bill stays reserved in full (90). The 40 is
  // unsorted household spending (rule 3.3), inside the 400 pot's room (rule 3.7: max(400, 40) = 400), and this world's bank balances do
  // not move with the payment, so every reserve figure equals the unpaid world's. Hand: that period's cash close deducts the whole 90 (was 50: the replaced partial remainder).
  ok(ePart.next.plannedPeriodCloseTerms && ePart.next.plannedPeriodCloseTerms.periodBillLoad === 90,
    'that period\'s cash close deducts the whole 90 (nothing matched)',
    ePart.next.plannedPeriodCloseTerms && ePart.next.plannedPeriodCloseTerms.periodBillLoad);
  const vPart = early(40, 'estimated');
  // RP-BILLS re-point, rule 3: unmatched = unpaid. Hand: the row reads as the unpaid estimated world's row, 90 held, no remainder flag
  // (was the status word 'planned').
  ok(vPart.row && vPart.row.status === 'still due' && vPart.row.actual === 0 && vPart.row.remaining === 90 && !('partlyPaidRemainder' in vPart.row),
    'an estimated bill paid in part early reads as unpaid: 90 held', vPart.row && `${vPart.row.status}/${vPart.row.actual} ${vPart.row.remaining}`);
}

if (failures) { console.log(failures + ' synchronous check(s) failed'); process.exitCode = 1; }
else console.log('All synchronous partial-bill remainder checks passed.');
