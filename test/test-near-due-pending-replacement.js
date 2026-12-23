'use strict';
/* Lead 2026-11-18 (found while verifying census rank 16): a near-due bill
 * payment that is first seen pending and then posts days later, without a
 * provider link between the two rows, was counted twice. The pending row made
 * a pending-only bill row (linked evidence, never a payment), and the
 * near-due check read that row as "already settled", so the posted copy lost
 * its To-confirm hold and counted as household spending while the bill stayed
 * reserved. Now a pending-only row never counts as settled there: the posted
 * copy stays held To confirm on the bill. The payment is deducted once, and a
 * posted copy the provider links to the pending row still settles the bill.
 *
 * Path: invented raw Lunch Money payload -> scripts/live-plan.js (acceptance
 * harness) -> served data -> Forecast.recommend and the classifier.
 *
 * Invented world: Dale 1400 on Fri Oct 9 (pay period Oct 9-22); an invented
 * $100 hydro bill due monthly on Thu the 15th, paid from Bills, identified by
 * its payee; plan date Sat Oct 17. With no payment the period's balance after
 * deductions is 900 in this world (the bill's 100 reserved once). Hand-derived:
 * the one payment, reserved through the bill, must leave it at 900; deducting it
 * twice (reserved and also spent) gives 900 - 100 = 800.
 *
 * Two later rules changed what this file expects:
 * - Budget is one pot (Amendment 3.7): Surplus = 1400 - bill - max(400, spent). A payment counted as spending lowers
 *   Surplus only where the pot is used up, so those cases run twice: Budget untouched, and with 400 of groceries.
 * - Lead ruling (D147): a brand-new recurring bill with no history stays due unless a note names it. The name, the
 *   account and the day alone do not settle it: the bill stays reserved, the payment is spending in the one pot. With an
 *   earlier payment of the same bill in view the payment settles it at the posted amount (OD-050, one good piece of
 *   evidence). The cases that want the bill paid now have that earlier payment, and the same case without it stands beside.
 *
 * `node test/test-near-due-pending-replacement.js`
 */
const H = require('./acceptance/harness.js');
const Live = require('../scripts/live-plan');
const F = require('../public/forecast.js');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

// Every trust, confidence and claim field in the recommend() output.
const TAG_KEY = /trust|confidence|claim|certain|verified|precis/i;

let nextId = 990000;
const debit = (date, { pending = false, raw, amount = 100 } = {}) => H.lm({ id: ++nextId, date, amount, account: 'chequing-a',
  payee: 'Invented Hydro', category: 'Utilities', pending, raw });

// earlier: the September payment of the same bill is in view. spent: groceries bought before the bill's day.
function serve(txs, { earlier = false, spent = 0, asOf = '2026-10-17' } = {}) {
  const w = H.baseWorld(asOf);
  w.windowStart = earlier ? '2026-09-10' : '2026-10-01';
  w.bills = [{ id: 'hydro', label: 'Invented hydro', amount: 100, frequency: 'monthly', day: 15, firstDue: '2026-09-15',
    confidence: 'confirmed', payingAccount: 'chequing-a', householdObligation: true }];
  w.identityRules = w.identityRules.concat([{ eventId: 'hydro', payeePattern: 'Invented Hydro', atlasAccountId: 'chequing-a', direction: 'debit' }]);
  w.transactions = [H.lm({ id: ++nextId, date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a',
    payee: 'Invented employer' }), ...(earlier ? [debit('2026-09-15')] : []),
  ...(spent ? [H.lm({ id: ++nextId, date: '2026-10-10', amount: spent, account: 'chequing-b', category: 'Groceries',
    payee: 'Invented market' })] : []), ...txs];
  H.productionOpening(w);
  const r = Live.fromObservation({ data: H.canonicalOf(w, H.planOf(w)), payload: H.rawPayload(w),
    accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  if (r.error) throw r.error;
  const packet = r.data.liveOverlay.currentPeriodActuals;
  const adv = F.recommend(r.data.plan, w.asOf, { currentPeriodActuals: packet, debts: r.data.debts });
  const current = adv.defaultView.calendarPeriods.find(p => p.start <= asOf && p.end >= asOf);
  const bill = (current.bills || []).find(b => b.id === 'hydro' && b.date === '2026-10-15');
  const rows = (packet.transactions || []).filter(t => t.date >= '2026-10-09').filter(t => t.category === 'Utilities' || /hydro/i.test(String(t.payee || t.description || '')) || [90, 100, 100.01].includes(Math.abs(Number(t.amount)))).map(t => ({
    amount: Math.abs(Number(t.amount)),
    date: t.date, pending: t.pending === true,
    cls: F.classifyCurrentPeriodTransaction(t, r.data.plan, { currentPeriodActuals: packet }),
  }));
  const tags = {};
  (function walk(o, path, seen) {
    if (!o || typeof o !== 'object' || seen.has(o)) return;
    seen.add(o);
    for (const k of Object.keys(o)) {
      const v = o[k], q = path + '.' + k;
      if (TAG_KEY.test(k) && (typeof v !== 'object' || v === null)) tags[q] = v;
      walk(v, q, seen);
    }
  })(adv, '', new Set());
  return { bill, rows, tags, claim: adv.currentPeriodAction.categoryRemainingClaim,
    remaining: current.remainingBills, balance: current.balanceAfterDeductions,
    paid: (packet.representedActuals || []).filter(x => x.id === 'hydro' && x.date >= '2026-10-09').map(x => x.date + (x.pending ? ':pending' : ':posted')) };
}
const spends = row => row.cls.householdSpending === true;
const POTS = [['Budget untouched', 0], ['Budget used up', 400]];

console.log('1. Pending on the due date, then posted two days later with no provider link');
{
  const s = serve([debit('2026-10-15', { pending: true }), debit('2026-10-17')]);
  ok(s.balance === 900, 'the payment is deducted once: balance after deductions 900, never 800', String(s.balance));
  ok(s.remaining === 100 && s.bill.status === 'pending', 'the bill stays reserved once and reads Payment pending, not Paid',
    JSON.stringify([s.remaining, s.bill.status]));
  const posted = s.rows.find(r => !r.pending);
  ok(posted && !spends(posted) && posted.cls.reason === 'near-due-bill-unconfirmed' && posted.cls.billCandidate
    && posted.cls.billCandidate.id === 'hydro', 'the posted copy is held To confirm on the bill, never household spending',
    JSON.stringify(posted && posted.cls));
  ok(s.rows.every(r => !spends(r)), 'neither row is household spending while the bill is reserved');
}

console.log('2. A posted copy the provider links to the pending row is one payment: with an earlier payment in view it settles the bill once');
for (const [label, postedOn] of [['two days late', '2026-10-17'], ['on the due date', '2026-10-15']]) {
  const linked = () => [debit('2026-10-15', { pending: true, raw: { plaid_metadata: { transaction_id: 'P-' + postedOn } } }),
    debit(postedOn, { raw: { plaid_metadata: { transaction_id: 'Q-' + postedOn, pending_transaction_id: 'P-' + postedOn } } })];
  for (const [pot, spent] of POTS) {
    const s = serve(linked(), { earlier: true, spent });
    ok(s.bill.status === 'PAID' && s.remaining === 0 && s.balance === 900 && JSON.stringify(s.paid) === JSON.stringify(['2026-10-15:posted']),
      `linked, posted ${label}, ${pot}: PAID once, nothing left to reserve, balance 900`, JSON.stringify([s.bill.status, s.remaining, s.balance, s.paid]));
  }
  // The provider's link ties the two rows to each other, not to the bill (D147).
  const s = serve(linked());
  ok(s.bill.status === 'still due' && s.remaining === 100 && s.balance === 900 && s.paid.length === 0 && s.rows.length === 1 && !s.rows[0].pending,
    `linked, posted ${label}, no earlier payment: one payment, the bill stays due and reserved, balance 900`,
    JSON.stringify([s.bill.status, s.remaining, s.balance, s.paid, s.rows.length]));
}

console.log('3. No payment, one payment, two payments');
{
  const none = serve([]);
  ok(none.balance === 900 && none.remaining === 100 && none.bill.status === 'still due', 'no payment: still due, reserved, balance 900');
  const pending = serve([debit('2026-10-15', { pending: true })]);
  ok(pending.balance === 900 && pending.remaining === 100 && pending.bill.status === 'pending', 'pending only: Payment pending, reserved, 900');
  // Two days late on its own. Without an earlier payment (D147): due, reserved, and spending in the pot: 1400 - 100 - 400 =
  // 900, used up 1400 - 100 - 500 = 800. With one: the bill is paid, 900 both times.
  for (const [pot, spent] of POTS) {
    const late = serve([debit('2026-10-17')], { spent });
    ok(late.balance === (spent ? 800 : 900) && late.remaining === 100 && late.bill.status === 'still due' && spends(late.rows[0]),
      `a posted payment two days late on its own, ${pot}: the bill stays due and reserved, the payment is spending`,
      JSON.stringify([late.balance, late.remaining, late.bill.status, late.rows[0].cls.reason]));
    const known = serve([debit('2026-10-17')], { spent, earlier: true });
    ok(known.balance === 900 && known.remaining === 0 && known.bill.status === 'PAID' && !spends(known.rows[0]),
      `the same with an earlier payment in view, ${pot}: PAID, 900`, JSON.stringify([known.balance, known.remaining, known.bill.status]));
  }
  // A real second payment beside an occurrence a posted payment already settled is still spending: inside the pot while it
  // has room (1400 - 100 - 400 = 900), on top of it when it is used up (1400 - 100 - 500 = 800).
  for (const [pot, spent] of POTS) {
    const second = serve([debit('2026-10-15'), debit('2026-10-17')], { spent, earlier: true });
    ok(second.bill.status === 'PAID' && second.remaining === 0 && second.balance === (spent ? 800 : 900)
      && spends(second.rows.find(r => r.date === '2026-10-17')),
      `paid on the due date plus another payment two days later, ${pot}: the second is spending`,
      JSON.stringify([second.bill.status, second.balance]));
  }
}

console.log('4. No trust, confidence or claim field moves from main (pending on the 15th, posted on the 17th)');
{
  // Captured from main c5250847 for this exact invented case (before the
  // hold): the category remaining claim reads classified-incomplete there.
  const onMain = require('./fixtures/near-due-pending-replacement-main-tags.json');
  const s = serve([debit('2026-10-15', { pending: true }), debit('2026-10-17')]);
  const keys = new Set([...Object.keys(onMain), ...Object.keys(s.tags)]);
  const { authorizedTagKey } = require('./forecast-authorized-additions');
  // #1769: this invented world's cash has not moved since its Oct 9 opening, so today's reading confirms every row
  // unchanged and now dates it Oct 17. Cash needed / available now, withheld on main for want of a current row, is
  // then published at its own rule's trust. That one field is the #1769 change and is asserted exactly; every other
  // field must still equal main.
  const DATED_1769 = '.defaultView.calendarPeriods.0.fromTodayFunding.trust';
  ok(onMain[DATED_1769] === 'unavailable' && s.tags[DATED_1769] === 'calculated',
    '#1769: cash needed / available now publishes once the unchanged cash is dated by today’s reading',
    JSON.stringify([onMain[DATED_1769], s.tags[DATED_1769]]));
  // The published figure also lists its periods, fields main never had; only new keys under it are allowed.
  const underDated = k => k.startsWith('.defaultView.calendarPeriods.0.fromTodayFunding.') && !(k in onMain);
  // Those new keys are no surer than their parent's calculated: each is null or a trust no stronger than calculated.
  const newUnder = [...keys].filter(underDated);
  ok(newUnder.length > 0 && newUnder.every(k => s.tags[k] == null || ['calculated', 'estimated', 'unavailable'].includes(s.tags[k])),
    '#1769: the period rows under cash needed / available now are no surer than calculated', JSON.stringify(newUnder.map(k => [k, s.tags[k]])));
  const moved = [...keys].filter(k => k !== DATED_1769 && !underDated(k)
    && !(!(k in onMain) && authorizedTagKey(k, s.tags[k])) && s.tags[k] !== onMain[k]);
  ok(Object.keys(onMain).length > 100 && moved.length === 0,
    `all ${Object.keys(onMain).length} fields equal main, so none moves toward certainty`, JSON.stringify(moved.map(k => [k, onMain[k], s.tags[k]])));
  ok(s.claim === 'classified-incomplete', 'the unresolved pending copy keeps the category remaining claim classified-incomplete, never precise', s.claim);
  // Control: a posted payment late on its own may be the bill or a purchase, so the claim is not precise (Amendment 3.1).
  // With an earlier payment it is the bill, and nothing is open.
  const late = serve([debit('2026-10-17')]);
  ok(late.claim === 'classified-incomplete', 'control: a lone late posted payment that settles nothing is never precise', late.claim);
  const known = serve([debit('2026-10-17')], { earlier: true });
  ok(known.claim === 'precise', 'control: the same payment with an earlier one in view reads precise', known.claim);
}

console.log('5. Pending on the due date, then a posted debit at a different amount (#1315 re-review note)');
{
  // Hand-derived, same world (income 1400, Household 400, the 100 bill reserved once: 900 with no other spend).
  // The posted debit is that pending charge posting only if it is the pending amount to the cent. Any other amount
  // may be a separate charge beside a bill still pending, so the cautious reading keeps the bill reserved (pending)
  // and counts the posted debit as spending. In the one pot (Amendment 3.7) that is 900 while the pot has room. With the pot
  // used up, the posted debit takes its whole amount off: 90, or 100.01, less than the same household without it. Reading the
  // 90 as the bill would take nothing off, overstating cash by 90 whenever it is a second charge.
  const pendingOnly = serve([debit('2026-10-15', { pending: true })], { spent: 400 });
  ok(pendingOnly.balance === 900, 'pending only, Budget used up: counted once, through the reserved bill: 1400 - 100 - 400 = 900', String(pendingOnly.balance));
  for (const [label, amount] of [['90 (a lower final amount, or a separate charge)', 90], ['100.01 (one cent over)', 100.01]]) {
    const s = serve([debit('2026-10-15', { pending: true }), debit('2026-10-16', { amount })]);
    const posted = s.rows.find(r => !r.pending && r.amount === amount);
    ok(s.balance === 900, `posted ${label}, Budget untouched: inside the pot, balance after deductions 900`, String(s.balance));
    const usedUp = serve([debit('2026-10-15', { pending: true }), debit('2026-10-16', { amount })], { spent: 400 });
    ok(Math.round((pendingOnly.balance - usedUp.balance) * 100) === Math.round(amount * 100),
      `posted ${label}, Budget used up: the posted debit takes ${amount} off`, JSON.stringify([pendingOnly.balance, usedUp.balance]));
    ok(s.remaining === 100 && s.bill.status === 'pending', `posted ${label}: the bill stays reserved once and reads Payment pending`,
      JSON.stringify([s.remaining, s.bill.status]));
    ok(posted && spends(posted), `posted ${label}: the posted debit is household spending, not held on the bill`, JSON.stringify(posted && posted.cls));
  }
  // Controls: the exact amount is the pending charge posting (900, section 1). A lower posted debit with no pending copy and
  // no earlier payment leaves the bill due and is spending (D147): 900, used up 1400 - 100 - 490 = 810. With an earlier
  // payment it pays the bill at the posted 90 (OD-050): 1400 - 90 - 400 = 910 both times.
  const exact = serve([debit('2026-10-15', { pending: true }), debit('2026-10-16')]);
  ok(exact.balance === 900, 'control: posted at exactly the pending 100.00 is that charge posting: 900', String(exact.balance));
  for (const [pot, spent] of POTS) {
    const alone = serve([debit('2026-10-16', { amount: 90 })], { spent });
    const row = alone.rows.find(r => !r.pending && r.amount === 90);
    ok(alone.balance === (spent ? 810 : 900) && alone.remaining === 100 && alone.bill.status === 'still due' && row && spends(row),
      `control: a lone posted 90 with no pending copy, ${pot}: the bill stays due, the 90 is spending`,
      JSON.stringify([alone.balance, alone.remaining, alone.bill.status, row && row.cls.reason]));
    const known = serve([debit('2026-10-16', { amount: 90 })], { spent, earlier: true });
    ok(known.balance === 910 && known.remaining === 0 && known.bill.status === 'PAID',
      `control: the same with an earlier payment in view, ${pot}: PAID at 90, 910`, JSON.stringify([known.balance, known.remaining, known.bill.status]));
  }
}

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nAll near-due pending-replacement checks passed.');
