'use strict';
/* Lead dispatch 2026-11-18 (after #1315): a bill payment first seen pending on
 * a day other than its due date, then posted days later with no provider link,
 * is deducted once. #1315 fixed only the pending-on-the-due-date case.
 *
 * Path: invented raw Lunch Money payload -> scripts/live-plan.js (acceptance
 * harness) -> served data -> Forecast.recommend and the classifier.
 *
 * Invented world (as #1315's test): Dale 1400 on Fri Oct 9 (pay period
 * Oct 9-22); an invented $100 hydro bill due monthly on Thu the 15th, paid from
 * Bills, identified by its payee; plan date Sat Oct 17.
 *
 * FILLED BUDGET (TL Item C ruling, 2026-12-19: 3.7 ONE POT stands; the suites
 * run on a filled budget, with one unfilled-budget pot-reading case kept, in
 * test/test-lone-pending-bill-payment-once.js section 3). Under 3.7 an
 * unspent 400 budget absorbs any spending up to 400, so a payment counted
 * once and twice would read alike. Every world here starts with the 400
 * budget already spent (Groceries 300 Oct 10 + Restaurants 100 Oct 11, on the
 * spending account, not listed in `rows`): the balance after deductions is
 * 900 - X, X being the other household spending counted. Hand-derived: no
 * payment 900 (the bill's 100 reserved once); a held pending counted once
 * 900, twice 800; one pending/posted pair spent once 800, twice 700.
 *
 * KNOWN LOW-SIDE LIMIT (TL ruling 2026-12-19 09:35 PT: the product's readings
 * of the pending-debit POLICY rows are ratified, low, never high): the
 * two-day double count. When another identity debit stands within two days
 * of the due date, a posted payee-only payment is not held on the bill: it is
 * counted as spending AND the bill stays reserved. If that payment really was
 * the bill, the balance reads low by it (710, not 810); never high. The same
 * low side follows from rule 2 (a name alone never settles a bill) and the
 * rule 2/3 display gate wherever a payee-only payment, or its pending/posted
 * pair, is spent while the bill stays reserved (800, not 900).
 *
 * `node test/test-pending-then-posted-bill-once.js`
 */
const H = require('./acceptance/harness.js');
const { withInventedCards } = require('./lib/invented-card-evidence');
const Live = require('../scripts/live-plan');
const F = require('../public/forecast.js');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

let nextId = 991000;
const debit = (date, { pending = false, amount = 100 } = {}) => H.lm({ id: ++nextId, date, amount, account: 'chequing-a',
  payee: 'Invented Hydro', category: 'Utilities', pending });

// The filled budget (3.7), every world here: the 400 household budget already
// spent, on the spending account, before any hydro debit (Groceries 300,
// Restaurants 100).
const FILLED = () => [
  H.lm({ id: ++nextId, date: '2026-10-10', amount: 300, account: 'chequing-b', payee: 'Invented grocer', category: 'Groceries' }),
  H.lm({ id: ++nextId, date: '2026-10-11', amount: 100, account: 'chequing-b', payee: 'Invented diner', category: 'Restaurants' }),
];

function serve(txs, asOf = '2026-10-17', { filled = true, history = [], item = null } = {}) {
  const w = H.baseWorld(asOf);
  w.debts = withInventedCards(w.asOf, w.debts || []);
  w.windowStart = '2026-10-01';
  w.bills = [{ id: 'hydro', label: 'Invented hydro', amount: 100, frequency: 'monthly', day: 15, firstDue: '2026-09-15',
    confidence: 'confirmed', payingAccount: 'chequing-a', householdObligation: true }];
  if (history.length) w.amountHistory = { transactions: history };

  w.identityRules = w.identityRules.concat([{ eventId: 'hydro', payeePattern: 'Invented Hydro', atlasAccountId: 'chequing-a', direction: 'debit',
    ...(item == null ? {} : { lunchMoneyRecurringIds: [String(item)] }) }]);
  w.transactions = [H.lm({ id: ++nextId, date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a',
    payee: 'Invented employer' }), ...(filled ? FILLED() : []), ...txs];
  H.productionOpening(w);
  const r = Live.fromObservation({ data: H.canonicalOf(w, H.planOf(w)), payload: H.rawPayload(w),
    accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  if (r.error) throw r.error;
  const packet = r.data.liveOverlay.currentPeriodActuals;
  const adv = F.recommend(r.data.plan, w.asOf, { currentPeriodActuals: packet, debts: r.data.debts });
  const current = adv.defaultView.calendarPeriods.find(p => p.start <= asOf && p.end >= asOf);
  const bill = (current.bills || []).find(b => b.id === 'hydro' && b.date === '2026-10-15');
  const rows = (packet.transactions || []).filter(t => Math.abs(Number(t.amount)) !== 1400
    && !(filled && t.atlasAccountId === 'chequing-b')).map(t => ({
    date: t.date, pending: t.pending === true, duplicate: t.pendingPostedDuplicate === true, copy: t.pendingBillCopy === true,
    cls: F.classifyCurrentPeriodTransaction(t, r.data.plan, { currentPeriodActuals: packet }),
  }));
  const other = (current.householdBudget || []).find(b => b.id === 'other-spending') || {};
  return { bill, rows, remaining: current.remainingBills, balance: current.balanceAfterDeductions,
    claim: adv.currentPeriodAction.categoryRemainingClaim, other,
    paid: (packet.representedActuals || []).filter(x => x.id === 'hydro').map(x => x.date + (x.pending ? ':pending' : ':posted')) };
}
const held = row => row && row.cls.reason === 'near-due-bill-unconfirmed' && row.cls.billCandidate
  && row.cls.billCandidate.id === 'hydro' && row.cls.householdSpending !== true;
// The pending copy stays in the packet, set aside as a possible replacement
// and marked as the bill's pending copy; the posted payment is not flagged.
const pendingCopy = s => s.rows.length === 2 && s.rows.some(r => r.pending && r.duplicate && r.copy)
  && s.rows.every(r => r.pending || !r.copy);
const visiblePair = s => pendingCopy(s) && s.rows.every(r => r.pending || !r.duplicate);
// Before this change the copy was unclassified spending; it is no longer
// spent, but the claim stays classified-incomplete and Other is an estimate.
const cautious = s => s.claim === 'classified-incomplete' && s.other.spent === 0 && s.other.trust === 'estimated'
  && s.other.estimateReason === 'possible-duplicate';
// Rule 2/3 display gate + #1315 (re-point, VERC-TRIAGE-D both checkers): with no provider link, a pending/posted pair is one
// payment counted once as ordinary spending (both rows marked possible duplicates, neither the bill's copy, neither held);
// Other spending reads that 100 once, estimated, possible duplicate; the bill stays due and reserved (rule 2).
const pairOnce = s => s.rows.length === 2 && s.rows.every(r => r.duplicate && !r.copy && !held(r));
const cautiousOnce = s => s.claim === 'classified-incomplete' && s.other.spent === 100 && s.other.trust === 'estimated'
  && s.other.estimateReason === 'possible-duplicate';
const spentRow = row => !!(row && row.cls.householdSpending === true);

console.log('1. Pending Oct 16, posted Oct 17, no provider link: deducted once, To confirm');
{
  const s = serve([debit('2026-10-16', { pending: true }), debit('2026-10-17')]);
  ok(s.balance === 800, 'balance after deductions 800 (the pair spent once, the bill still reserved), never 700', String(s.balance));
  ok(s.remaining === 100 && s.bill.status === 'still due', 'the bill stays reserved once; the unlinked off-date posted row does not make it Paid',
    JSON.stringify([s.remaining, s.bill.status]));
  ok(!held(s.rows.find(r => !r.pending)), 'rule 2/3 display gate: the off-date posted row (name and timing only) is not held on the bill');
  ok(pairOnce(s), 'both rows stay in the packet as one possible-duplicate pair, counted once, never dropped');
  ok(cautiousOnce(s), 'no tag moves toward certainty: claim stays classified-incomplete; Other reads the 100 once, estimated, possible duplicate',
    JSON.stringify([s.claim, s.other.spent, s.other.trust, s.other.estimateReason]));
}

console.log('2. Pending Oct 13, posted Oct 15 (the due date), no provider link: PAID once');
{
  const s = serve([debit('2026-10-13', { pending: true }), debit('2026-10-15')]);
  ok(s.balance === 800, 'balance after deductions 800 (the pair spent once, the bill still reserved), never 700', String(s.balance));
  ok(s.bill.status === 'still due' && s.remaining === 100 && JSON.stringify(s.paid) === JSON.stringify([]),
    'rule 2: a payee name alone does not settle the bill: still due, reserved once (100)', JSON.stringify([s.bill.status, s.remaining, s.paid]));
  ok(pairOnce(s), 'the pending row stays listed as the possible replacement of the posted one (one pair, counted once)');
  ok(cautiousOnce(s), 'claim stays classified-incomplete; Other reads the 100 once, an estimate', JSON.stringify([s.claim, s.other.spent, s.other.trust]));
}

console.log('3. Unlinked same-day debits with and without bill recognition');
{
  // Dec 25, 2026: without qualifying bill evidence or a link, both debits count: 1400 - 400 - 100 reserve - 100 - 100 = 700.
  const posted = debit('2026-10-17');
  const s = serve([debit('2026-10-17', { pending: true }), posted]);
  ok(s.balance === 700 && s.remaining === 100 && s.bill.status === 'still due', 'both debits count beside the $100 reserve', String(s.balance));
  ok(s.rows.length === 2 && s.rows.every(row => !row.duplicate && !row.copy && spentRow(row))
    && s.other.spent === 200 && s.claim === 'classified-incomplete', 'both rows appear as Other spending');
  const after = serve([posted], '2026-10-18');
  ok(after.balance === 800 && after.remaining === 100 && after.other.spent === 100,
    'the figure returns to 800 as soon as the pending row disappears', String(after.balance));
  for (const [name, known, options] of [
    ['payment history', debit('2026-10-15'), { history: [debit('2026-09-15')] }],
    ['recurring item', { ...debit('2026-10-15'), recurring_id: 991020 }, { item: 991020 }],
  ]) {
    const pair = serve([debit(known.date, { pending: true }), known], '2026-10-17', options);
    ok(pair.balance === 900 && pair.remaining === 0 && pair.paid.length === 1 && pair.other.spent === 0,
      'recognized by ' + name + ': $1400 - $400 - $100 = $900', JSON.stringify([pair.balance, pair.remaining, pair.paid, pair.other.spent]));
    ok(pendingCopy(pair), 'recognized by ' + name + ': the pending row is the bill payment copy');
  }
}

console.log('4. A genuine second charge still deducts, never vanishes');
{
  const twoPosted = serve([debit('2026-10-15'), debit('2026-10-17')]);
  ok(twoPosted.balance === 800 && twoPosted.bill.status === 'still due' && twoPosted.remaining === 100,
    'posted Oct 15 and posted Oct 17: rule 2, still due and reserved once; the second charge deducts once (900 - 100 = 800)', String(twoPosted.balance));
  // Posted on the due date, then a pending two days later: the pending is a
  // rival, so neither is held; both spend while the bill stays reserved
  // (two-day double count, low side): 900 - 200 = 700.
  const pendingAfter = serve([debit('2026-10-15'), debit('2026-10-17', { pending: true })]);
  ok(pendingAfter.balance === 700 && !pendingAfter.rows.some(r => r.duplicate) && pendingAfter.bill.status === 'still due' && pendingAfter.remaining === 100,
    'posted Oct 15, then a pending Oct 17 dated after it: not a copy, both spending, bill still due (900 - 200 = 700, low side)', JSON.stringify([pendingAfter.balance]));
  // POLICY row B1, KNOWN LOW-SIDE LIMIT (TL ruling 2026-12-19, ratified): the
  // two-day double count. The 90 pending two days before the Oct 15 due date
  // is a rival, so the posted payee-only 100 is not held on the bill: both are
  // spending and the bill stays reserved: 1400 - 100 - (400 + 90 + 100) =
  // 710; if the posted 100 was the bill this reads 100 low (810), never high.
  const otherAmount = serve([debit('2026-10-13', { pending: true, amount: 90 }), debit('2026-10-15')]);
  ok(otherAmount.balance === 710 && !otherAmount.rows.some(r => r.duplicate)
    && otherAmount.rows.every(r => r.cls.householdSpending === true) && otherAmount.bill.status === 'still due',
  'a pending of a different amount is not paired: both deduct; 710 (two-day double count, low side)',
  JSON.stringify([otherAmount.balance, otherAmount.bill.status]));
  // Codex P2 on #1319: a posted row dated after the observation date (Oct 17)
  // is not yet evidence, so the pending is never paired to it as its copy.
  // Since #1400 (lead ruling 2026-11-19; Atlas blocker 6998836646) that same
  // future row no longer vetoes the lone-pending hold either: the pending is
  // the only current evidence, so it is held To confirm on the bill once (900).
  const future = serve([debit('2026-10-16', { pending: true }), debit('2026-10-18')]);
  const futurePending = future.rows.find(r => r.pending);
  ok(future.balance === 900 && !future.rows.some(r => r.duplicate) && held(futurePending),
    'a posted row dated after the observation date is not paired; the current pending is held once (900)', String(future.balance));
  // POLICY row B2 (TL ruling 2026-12-19, ratified, low never high): two
  // pendings beside one posted payment are an unresolved pending family: the
  // balance is withheld (null, never a number) and the bill stays still due.
  // (Deduct-all would read 900 - 300 = 600.)
  const twoPending = serve([debit('2026-10-13', { pending: true }), debit('2026-10-14', { pending: true }), debit('2026-10-15')]);
  ok(!twoPending.rows.some(r => r.duplicate) && twoPending.balance === null
    && twoPending.bill.status === 'still due' && twoPending.remaining === 100,
  'two pendings near one posted payment: no pairing; the balance is withheld (null); still due',
  JSON.stringify([twoPending.balance, twoPending.bill.status]));
}

console.log('5. Unchanged');
{
  const none = serve([]);
  ok(none.balance === 900 && none.bill.status === 'still due', 'no payment: still due, 900');
  const late = serve([debit('2026-10-17')]);
  ok(late.balance === 800 && !held(late.rows[0]) && spentRow(late.rows[0]) && late.other.spent === 100,
    'posted Oct 17 alone (rule 2/3 display gate: name and timing only): ordinary spending, deducted once while the bill stays reserved (800, low side)',
    JSON.stringify([late.balance, late.other.spent]));
  // Pending on the due date, then posted two days later, is #1315's case and
  // is proved by test/test-near-due-pending-replacement.js on that PR.
  // The lone pending off the due date is now held once on the bill (lead
  // ruling 2026-11-19); test/test-lone-pending-bill-payment-once.js proves it.
  const lone = serve([debit('2026-10-16', { pending: true })]);
  ok(lone.balance === 900 && !lone.rows[0].duplicate && held(lone.rows[0]),
    'a lone pending off the due date is held To confirm on the bill, counted once (900)', String(lone.balance));
}

console.log('6. No trust tag moves toward more certainty');
{
  const base = serve([]), a = serve([debit('2026-10-16', { pending: true }), debit('2026-10-17')]);
  ok(a.bill.trust === base.bill.trust && a.bill.dateConfidence === base.bill.dateConfidence,
    'the bill keeps its own tags', JSON.stringify([a.bill.trust, base.bill.trust]));
}

console.log('7. A bill payment\'s pending copy still leaves the opening-to-payday gap unproven');
{
  // Invented: opening Oct 5, payday Oct 9, a pending household-cash debit on
  // Oct 7 inside the gap. A same-day possible replacement proves nothing is
  // missing (incumbent); a bill's pending copy does not, as before pairing.
  const gapPacket = flags => ({ paydayGapComplete: true, coverageStart: '2026-10-01', coverageThrough: '2026-10-17',
    transactionCoverage: 'complete', transactions: [{ id: 'tx-1', date: '2026-10-07', amount: 100, pending: true,
      accountRole: 'household-cash', atlasAccountId: 'chequing-a', ...flags }] });
  const gap = flags => Live.paydayGapCashFromReport({ currentPeriodActuals: gapPacket(flags),
    transactionWindow: { startDate: '2026-10-01', endDate: '2026-10-17', complete: true, hasMore: false, truncated: false } },
  { opening: { asOf: '2026-10-05' } }, '2026-10-09').complete;
  ok(gap({ pendingPostedDuplicate: true }) === true, 'control: a same-day possible replacement leaves the gap proven, as on main');
  ok(gap({}) === false, 'control: an unpaired pending leaves it unproven');
  ok(gap({ pendingPostedDuplicate: true, pendingBillCopy: true }) === false, 'a bill payment\'s pending copy leaves it unproven');
  const O = require('../scripts/provider-observe.js');
  const w = H.baseWorld('2026-10-17');
  w.debts = withInventedCards(w.asOf, w.debts || []);
  H.productionOpening(w);
  const plan = H.planOf(w);
  plan.opening = { ...plan.opening, asOf: '2026-10-05' };
  const observed = flags => O.paydayGapCompleteFromEvidence({ plan, asOf: '2026-10-17', pendingCoverage: 'complete',
    window: { startDate: '2026-10-01', endDate: '2026-10-17', complete: true, hasMore: false, truncated: false },
    accountMap: H.accountMapOf(w), transactions: [{ id: 'tx-1', date: '2026-10-07', amount: 100, pending: true,
      accountRole: 'household-cash', ...flags }] });
  ok(observed({ pendingPostedDuplicate: true }) === true && observed({}) === false
    && observed({ pendingPostedDuplicate: true, pendingBillCopy: true }) === false,
  'the observer\'s own gap check: a possible replacement proves the gap, a bill\'s pending copy does not');
}

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nAll pending-then-posted bill checks passed.');
