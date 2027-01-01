'use strict';
/* Lead ruling 2026-11-19 (BACKLOG "A lone pending bill payment off its due
 * date stays deducted beside the reserve", from #1319): a lone pending
 * identity debit within a still-due bill's near-due reach, with nothing
 * posted, is held To confirm on that bill while pending and counted once. The
 * bill is not settled: it stays reserved. Once it posts, #1319's path takes
 * over unchanged. Two pendings for one bill, or one pending that fits two
 * bills, keep the incumbent cautious path.
 *
 * Path: invented raw Lunch Money payload -> scripts/live-plan.js (acceptance
 * harness) -> served data -> Forecast.recommend and the classifier.
 *
 * Invented world (#1319): 1400 in payroll on Fri Oct 9 (pay period Oct 9–22, next
 * payday Oct 23); an invented $100 hydro bill due monthly on the 15th, paid
 * from Bills, identified by its payee; plan date Sat Oct 17.
 *
 * FILLED BUDGET (TL Item C ruling, 2026-12-19: 3.7 ONE POT stands; the suites
 * run on a filled budget, with one unfilled-budget pot-reading case kept).
 * Under 3.7 the household deduction is max(budget 400, spent), so in an
 * unspent budget any spending up to 400 reads the same: a payment counted
 * once and the same payment counted twice both read 900. Every world here
 * therefore starts with the 400 budget already spent (Groceries 300 Oct 10 +
 * Restaurants 100 Oct 11, on the spending account, not listed in `rows`),
 * and the balance after deductions is 900 - X, X being the other household
 * spending counted. Hand-derived: no payment 900 (the 100 reserved once); a
 * held pending counted once 900, twice 800; a pair or posted payment spent
 * once 800, twice 700. The one unfilled case is in section 3 (two pendings:
 * 1400 - 100 - max(400, 200) = 900 unspent, 700 filled).
 *
 * KNOWN LOW-SIDE LIMIT (TL ruling 2026-12-19 09:35 PT: the product's readings
 * of the pending-debit POLICY rows are ratified, low, never high): the
 * two-day double count. When another identity debit stands within two days
 * of the due date, a posted payee-only payment is not held on the bill: it is
 * counted as spending AND the bill stays reserved. If that payment really was
 * the bill, the balance reads low by it (710, not 810); never high. The same
 * low side follows from rule 2 (a name alone never settles a bill) and the
 * rule 2/3 display gate wherever a payee-only payment posts off the due date
 * with no history or link: it is spent and the bill stays reserved (800).
 *
 * `node test/test-lone-pending-bill-payment-once.js`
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

let nextId = 993000;
const debit = (date, { pending = false, amount = 100, payee = 'Invented Hydro', category = 'Utilities', id, notes } = {}) =>
  H.lm({ id: id || ++nextId, date, amount, account: 'chequing-a', payee, category, pending, notes });
const HYDRO = { id: 'hydro', label: 'Invented hydro', amount: 100, frequency: 'monthly', day: 15, firstDue: '2026-09-15',
  confidence: 'confirmed', payingAccount: 'chequing-a', householdObligation: true };

// The filled budget (3.7), the default world: the 400 household budget already
// spent, on the spending account, before any hydro debit (Groceries 300,
// Restaurants 100). `filled: false` is used once, for the one pot-reading case.
const FILLED = () => [
  H.lm({ id: ++nextId, date: '2026-10-10', amount: 300, account: 'chequing-b', payee: 'Invented grocer', category: 'Groceries' }),
  H.lm({ id: ++nextId, date: '2026-10-11', amount: 100, account: 'chequing-b', payee: 'Invented diner', category: 'Restaurants' }),
];

function serve(txs, { asOf = '2026-10-17', bills = [HYDRO], rules, planPatch, filled = true } = {}) {
  const w = H.baseWorld(asOf);
  w.debts = withInventedCards(w.asOf, w.debts || []);
  w.windowStart = '2026-10-01';
  w.bills = bills;
  w.identityRules = w.identityRules.concat(rules
    || bills.map(b => ({ eventId: b.id, payeePattern: 'Invented Hydro', atlasAccountId: 'chequing-a', direction: 'debit' })));
  w.transactions = [H.lm({ id: ++nextId, date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a',
    payee: 'Invented employer' }), ...(filled ? FILLED() : []), ...txs];
  H.productionOpening(w);
  const plan = H.planOf(w);
  if (planPatch) planPatch(plan);
  const r = Live.fromObservation({ data: H.canonicalOf(w, plan), payload: H.rawPayload(w),
    accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  if (r.error) throw r.error;
  const packet = r.data.liveOverlay.currentPeriodActuals;
  const adv = F.recommend(r.data.plan, w.asOf, { currentPeriodActuals: packet, debts: r.data.debts });
  const periods = adv.defaultView.calendarPeriods;
  const current = periods.find(p => p.start <= asOf && p.end >= asOf);
  const next = periods.find(p => p.start > current.end);
  const rows = (packet.transactions || []).filter(t => Math.abs(Number(t.amount)) !== 1400
    && !(filled && t.atlasAccountId === 'chequing-b')).map(t => ({
    id: t.id, date: t.date, pending: t.pending === true, duplicate: t.pendingPostedDuplicate === true,
    cardNoteDestination: t.cardPaymentNoteDestination,
    copy: t.pendingBillCopy === true, nearDue: t.nearDueBillCandidate || null,
    cls: F.classifyCurrentPeriodTransaction(t, r.data.plan, { currentPeriodActuals: packet }),
  }));
  const billIn = (period, id) => ((period && period.bills) || []).filter(b => b.id === id);
  return { current, next, rows, billIn, balance: current.balanceAfterDeductions, remaining: current.remainingBills,
    claim: adv.currentPeriodAction.categoryRemainingClaim,
    paid: (packet.representedActuals || []).filter(x => x.id === 'hydro').map(x => x.date + (x.pending ? ':pending' : ':posted')) };
}
const held = row => !!(row && row.cls.reason === 'near-due-bill-unconfirmed' && row.cls.billCandidate
  && row.cls.billCandidate.id === 'hydro' && row.cls.householdSpending !== true);
const spent = row => !!(row && row.cls.householdSpending === true);

const base = serve([]);
console.log('0. Control: no payment');
ok(base.balance === 900 && base.remaining === 100, 'no payment: the 100 reserved once, balance 900', JSON.stringify([base.balance, base.remaining]));

console.log('1. Once, not twice: a lone pending off the due date');
for (const date of ['2026-10-16', '2026-10-13', '2026-10-17']) {
  const s = serve([debit(date, { pending: true })]);
  const [row] = s.rows;
  ok(s.balance === 900, `pending ${date}: balance 900, never 800`, String(s.balance));
  ok(held(row) && row.nearDue && row.nearDue.pendingDebit === true && row.nearDue.date === '2026-10-15',
    `pending ${date}: held To confirm on the Oct 15 occurrence, marked pendingDebit`, JSON.stringify([row.cls.reason, row.nearDue]));
  const [bill] = s.billIn(s.current, 'hydro');
  ok(bill && bill.status === 'still due' && s.remaining === 100 && s.paid.length === 0,
    `pending ${date}: the bill is not settled; it stays reserved once`, JSON.stringify([bill && bill.status, s.remaining, s.paid]));
  ok(s.claim === 'classified-incomplete', `pending ${date}: the category claim stays classified-incomplete while pending`, s.claim);
  ok(bill && bill.trust === base.billIn(base.current, 'hydro')[0].trust, `pending ${date}: the bill keeps its own trust tag`);
}

console.log('2. Posting later does not double-count');
{
  const pendingId = ++nextId;
  const before = serve([debit('2026-10-16', { pending: true, id: pendingId })]);
  // Lunch Money replaces the pending row with a posted one (new id) a day later.
  // Once posted, the payee-only row (no history, no link) is ordinary spending
  // (rule 2/3 display gate) and the bill stays reserved (rule 2): spent once,
  // 900 - 100 = 800, never 700. Low side: 100 low if it was the bill.
  const after = serve([debit('2026-10-17')], { asOf: '2026-10-18' });
  ok(before.balance === 900 && after.balance === 800, 'pending Oct 16 held (900), then posted Oct 17 in its place: spent once, bill still reserved (800, never 700)',
    JSON.stringify([before.balance, after.balance]));
  ok(spent(after.rows[0]) && !after.rows[0].nearDue, 'once posted (rule 2/3 display gate: name and timing alone), ordinary spending, unmarked');
  // Both rows seen at once, same amount, no provider link: #1319's pairing, unchanged.
  const both = serve([debit('2026-10-16', { pending: true }), debit('2026-10-17')]);
  const p = both.rows.find(r => r.pending), q = both.rows.find(r => !r.pending);
  ok(both.balance === 800 && p.duplicate && !p.copy && !p.nearDue && !held(q) && !q.nearDue && spent(q),
    'pending and posted together: one pair counted once as ordinary spending (#1315), no copy, neither held; 800, never 700',
    JSON.stringify([both.balance, p.duplicate, p.copy, p.nearDue]));
  // Posted on the due date beside the pending: one pair, spent once (rule 2: still due).
  const paid = serve([debit('2026-10-13', { pending: true }), debit('2026-10-15')]);
  ok(paid.balance === 800 && paid.billIn(paid.current, 'hydro')[0].status === 'still due' && paid.remaining === 100 && paid.paid.length === 0
    && !paid.rows.find(r => r.pending).nearDue, 'pending Oct 13 then posted on the due date: rule 2, still due and reserved once (100), the pair spent once (800), the pending not held',
  JSON.stringify([paid.balance]));
}

console.log('3. The claim and gap checks stay cautious: unresolved cases keep the incumbent path');
{
  const two = serve([debit('2026-10-13', { pending: true }), debit('2026-10-16', { pending: true })]);
  ok(two.balance === 700 && two.rows.every(r => !r.nearDue && spent(r)),
    'two pendings for one bill: neither held, both spending, each once (900 - 200 = 700)', String(two.balance));
  // THE ONE UNFILLED-BUDGET POT-READING CASE (3.7 ONE POT): the same two
  // pendings with the 400 budget unspent fit inside the pot and are not
  // deducted again: 1400 - 100 - max(400, 200) = 900.
  const twoPot = serve([debit('2026-10-13', { pending: true }), debit('2026-10-16', { pending: true })], { filled: false });
  ok(twoPot.balance === 900 && twoPot.rows.every(r => !r.nearDue && spent(r)),
    'ONE POT (3.7), unspent budget: the same two pendings fit inside the 400 pot: 1400 - 100 - max(400, 200) = 900', String(twoPot.balance));
  const twoBills = [HYDRO, { ...HYDRO, id: 'hydro-b', label: 'Invented hydro B', day: 17, firstDue: '2026-09-17' }];
  const control = serve([], { bills: twoBills });
  const fits2 = serve([debit('2026-10-16', { pending: true })], { bills: twoBills });
  ok(!fits2.rows[0].nearDue && spent(fits2.rows[0]) && control.balance === 800 && fits2.balance === 700,
    'one pending that fits two bills (due Oct 15 and Oct 17): not held, deducted once (control 1400 - 200 - 400 = 800; 800 - 100 = 700)',
    JSON.stringify([fits2.balance, control.balance]));
  // POLICY row A1, KNOWN LOW-SIDE LIMIT (TL ruling 2026-12-19, ratified): the
  // two-day double count. With the 90 pending two days before the Oct 15 due
  // date, the posted payee-only 100 (Oct 16; no payment history, no ledger
  // link) is not held on the bill: both rows are spending and the bill stays
  // reserved: 1400 - 100 - (400 + 90 + 100) = 710. If the posted 100 was the
  // bill this reads 100 low (810); never high.
  const mixed = serve([debit('2026-10-13', { pending: true, amount: 90 }), debit('2026-10-16')]);
  const mp = mixed.rows.find(r => r.pending), mq = mixed.rows.find(r => !r.pending);
  ok(!mp.nearDue && spent(mp) && !mq.nearDue && spent(mq) && mixed.balance === 710,
    'a pending beside a posted identity debit of another amount: neither held, both spending; 710 (two-day double count, low side)',
    JSON.stringify([mixed.balance, mq.cls.reason]));
  // A posted identity debit near the bill that is not itself held (here it
  // fails the amount gate) still keeps a pending beside it unheld.
  const besidePosted = serve([debit('2026-10-13', { pending: true }), debit('2026-10-16', { amount: 400 })]);
  ok(besidePosted.rows.every(r => !r.nearDue) && besidePosted.balance === 400,
    'a pending beside a posted identity debit that fails the amount gate: neither held, both deducted once (900 - 500 = 400)',
    String(besidePosted.balance));
  const over = serve([debit('2026-10-16', { pending: true, amount: 400 })]);
  ok(!over.rows[0].nearDue && over.balance === 500, 'a pending far above the bill fails the amount gate: deducted once (900 - 400 = 500)',
    String(over.balance));
  const far = serve([debit('2026-10-11', { pending: true })]);
  ok(!far.rows[0].nearDue && spent(far.rows[0]) && far.balance === 800,
    'a pending outside the near-due reach (4 days before): spending, deducted once (900 - 100 = 800)', String(far.balance));
  const strangerTx = { pending: true, payee: 'Invented Grocer', category: 'Groceries' };
  const stranger = serve([debit('2026-10-16', strangerTx)]);
  const strangerPosted = serve([debit('2026-10-16', { ...strangerTx, pending: false })]);
  ok(!stranger.rows[0].nearDue && stranger.rows[0].cls.reason === strangerPosted.rows[0].cls.reason
    && stranger.balance === strangerPosted.balance && stranger.balance === 800,
  'a pending without the bill\'s identity: not named; it reads as its posted twin (its own category), deducted once (800)',
  JSON.stringify([stranger.rows[0].cls.reason, stranger.balance, strangerPosted.balance]));
  // The gap check reads only the pending row's own flags; a held pending is
  // not a possible replacement, so the opening-to-payday gap stays unproven.
  const gap = flags => Live.paydayGapCashFromReport({ currentPeriodActuals: { paydayGapComplete: true, coverageStart: '2026-10-01',
    coverageThrough: '2026-10-17', transactionCoverage: 'complete', transactions: [{ id: 'tx-1', date: '2026-10-07', amount: 100,
      pending: true, accountRole: 'household-cash', atlasAccountId: 'chequing-a', ...flags }] },
  transactionWindow: { startDate: '2026-10-01', endDate: '2026-10-17', complete: true, hasMore: false, truncated: false } },
  { opening: { asOf: '2026-10-05' } }, '2026-10-09').complete;
  ok(gap({ nearDueBillCandidate: { id: 'hydro', date: '2026-10-08', offsetDays: 1, pendingDebit: true } }) === false,
    'a held pending inside the opening-to-payday gap leaves the gap unproven');
}

console.log('3b. Rows dated after the observation date (Oct 17) never veto the hold (Atlas blocker on #1400)');
{
  const futurePosted = serve([debit('2026-10-16', { pending: true }), debit('2026-10-18')]);
  const fp = futurePosted.rows.find(r => r.pending);
  ok(futurePosted.balance === 900 && held(fp) && fp.nearDue.pendingDebit === true && !fp.duplicate,
    'a posted identity debit dated Oct 18: no veto, the Oct 16 pending is held once (900), not paired', String(futurePosted.balance));
  // TL D84-1 (#2005): the known Oct 18 pending reduces Oct 17 Surplus by 100.
  // The Oct 16 pending is still covered by the bill reserve. Current Surplus
  // is 1400 - 400 filled budget - 100 bill reserve - 100 separate pending = 800.
  const futurePending = serve([debit('2026-10-16', { pending: true }), debit('2026-10-18', { pending: true })]);
  const cur = futurePending.rows.find(r => r.date === '2026-10-16'), fut = futurePending.rows.find(r => r.date === '2026-10-18');
  ok(futurePending.balance === 800 && held(cur) && !fut.nearDue,
    'A5 shipped cutoff pin: the Oct 16 pending is covered by its bill, and the Oct 18 pending does not veto it',
    JSON.stringify([futurePending.balance, fut.nearDue]));
  const sameDayPosted = serve([debit('2026-10-13', { pending: true }), debit('2026-10-17', { amount: 400 })]);
  ok(sameDayPosted.rows.every(r => !r.nearDue) && sameDayPosted.balance === 400,
    'a posted identity debit dated on the observation date (Oct 17) still vetoes: neither held, both deducted once (900 - 500 = 400)', String(sameDayPosted.balance));
  const sameDayPending = serve([debit('2026-10-14', { pending: true }), debit('2026-10-17', { pending: true })]);
  ok(sameDayPending.rows.every(r => !r.nearDue) && sameDayPending.balance === 700,
    'a second pending dated on the observation date still vetoes: neither held, both deducted once (900 - 200 = 700)', String(sameDayPending.balance));
  // The posted settlement and pairing paths are unchanged: a posted payment
  // on the due date settles PAID, and a future posted row is still never a copy.
  const settledPaid = serve([debit('2026-10-15')]);
  ok(settledPaid.balance === 900 && settledPaid.billIn(settledPaid.current, 'hydro')[0].status === 'still due' && settledPaid.remaining === 100
    && JSON.stringify(settledPaid.paid) === JSON.stringify([]) && settledPaid.rows[0].nearDue && settledPaid.rows[0].nearDue.nameOnlyPayment === true,
  'posted on the due date by name only (rule 2): not settled; held on the bill and counted once via the reserve (VERC-SHAW), 900');
}

console.log('3c. Every veto input reads only evidence effective at the observation date (Atlas blocker 6999072398)');
{
  // Bill due Oct 18, observed Oct 17. A pending Oct 16 is the only current
  // evidence for that occurrence; each future-dated row below must not veto it.
  const due18 = { ...HYDRO, day: 18, firstDue: '2026-09-18' };
  const opts18 = { bills: [due18] };
  const ctl = serve([], opts18);
  const heldOn18 = row => !!(row && row.cls.reason === 'near-due-bill-unconfirmed' && row.cls.billCandidate
    && row.cls.billCandidate.id === 'hydro' && row.cls.billCandidate.date === '2026-10-18');
  const lone = serve([debit('2026-10-16', { pending: true })], opts18);
  ok(ctl.balance === 900 && lone.balance === 900 && heldOn18(lone.rows[0]), 'control: the Oct 16 pending alone is held once (900)',
    JSON.stringify([ctl.balance, lone.balance]));
  // pendingOnly: Atlas's exact case. The Oct 18 due-day pending becomes a
  // represented pending-only row (pendingOnlyBillActuals, unchanged).
  const a = serve([debit('2026-10-16', { pending: true }), debit('2026-10-18', { pending: true })], opts18);
  const a16 = a.rows.find(r => r.date === '2026-10-16');
  ok(a.balance === 900 && heldOn18(a16), 'pendingOnly: a second pending on the future due date (Oct 18) does not veto; Oct 16 held once (900)',
    JSON.stringify([a.balance, a16.cls.reason]));
  // settled: the analogous posted case, a payment posted on the future due
  // date and matched as the occurrence's settlement.
  const b = serve([debit('2026-10-16', { pending: true }), debit('2026-10-18')], opts18);
  const b16 = b.rows.find(r => r.date === '2026-10-16');
  ok(heldOn18(b16) && b.balance === 900, 'settled: a payment posted on the future due date does not veto; Oct 16 held once (900)',
    JSON.stringify([b.balance, b16.cls.reason, b.paid]));
  // opening representedEvents: an occurrence the opening names as
  // represented only from Oct 18 on (effectiveAsOf after the observation).
  const c = serve([debit('2026-10-16', { pending: true })], { ...opts18, planPatch: plan => {
    plan.opening.representedEvents = [{ id: 'hydro', date: '2026-10-18', effectiveAsOf: '2026-10-18' }];
  } });
  ok(heldOn18(c.rows[0]), 'opening: a represented event effective only from Oct 18 does not veto; Oct 16 held');
  // insideOpening: an opening boundary set after the observation date
  // (priorAsOf Oct 19) is re-dated by the live path to the observation
  // (prior Oct 9), so it cannot veto; the branch also bounds it itself.
  const f = serve([debit('2026-10-16', { pending: true })], { ...opts18, planPatch: plan => { plan.opening.priorAsOf = '2026-10-19'; } });
  ok(heldOn18(f.rows[0]), 'insideOpening: an opening boundary after the observation date does not veto; Oct 16 held');
  // Lead question on #1400 (ATLAS LEAD 11): could holding that pending make
  // money look higher, because the opening already absorbed the occurrence?
  // No: Forecast plans from the observation date, and the opening absorbs
  // only occurrences dated before that start (forecast.js representedKeySet:
  // the start day itself, or prior <= date < start), so an occurrence on or
  // after the observation is reserved whatever boundary the canonical holds.
  // The bill stays still due and reserved once, and the held pending is
  // counted once: 900, never 1000 (no reserve and no spend) and no longer
  // 800 (both).
  const [fBill] = f.billIn(f.current, 'hydro');
  ok(fBill && fBill.date === '2026-10-18' && fBill.status === 'still due' && f.remaining === 100,
    'opening boundary after the observation: the Oct 18 bill stays still due, 100 reserved', JSON.stringify([fBill && fBill.status, f.remaining]));
  ok(f.balance === 900 && f.balance !== 1000, 'opening boundary after the observation: balance 900 (once), never 1000', String(f.balance));
  // The same world with Forecast served the opening as the canonical held it
  // (priorAsOf Oct 19 kept, not re-dated): still not absorbed, still 900.
  {
    const w = H.baseWorld('2026-10-17');
    w.debts = withInventedCards(w.asOf, w.debts || []);
    w.windowStart = '2026-10-01';
    w.bills = [due18];
    w.identityRules = w.identityRules.concat([{ eventId: 'hydro', payeePattern: 'Invented Hydro', atlasAccountId: 'chequing-a', direction: 'debit' }]);
    w.transactions = [H.lm({ id: ++nextId, date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a',
      payee: 'Invented employer' }), ...FILLED(), debit('2026-10-16', { pending: true })];
    H.productionOpening(w);
    const plan = H.planOf(w);
    plan.opening.priorAsOf = '2026-10-19';
    const r = Live.fromObservation({ data: H.canonicalOf(w, plan), payload: H.rawPayload(w),
      accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
    if (r.error) throw r.error;
    const served = JSON.parse(JSON.stringify(r.data.plan));
    served.opening.priorAsOf = '2026-10-19';
    const adv = F.recommend(served, '2026-10-17', { currentPeriodActuals: r.data.liveOverlay.currentPeriodActuals, debts: r.data.debts });
    const cur = adv.defaultView.calendarPeriods.find(p => p.start <= '2026-10-17' && p.end >= '2026-10-17');
    const bill = (cur.bills || []).find(b => b.id === 'hydro' && b.date === '2026-10-18');
    ok(bill && bill.status === 'still due' && cur.remainingBills === 100 && cur.balanceAfterDeductions === 900,
      'served with priorAsOf Oct 19 kept: the bill is still due, 100 reserved, balance 900, never 1000',
      JSON.stringify([bill && bill.status, cur.remainingBills, cur.balanceAfterDeductions]));
  }
  // The same inputs dated on the observation date still veto (cautious).
  const d = serve([debit('2026-10-16', { pending: true }), debit('2026-10-17', { pending: true })], opts18);
  ok(d.rows.every(r => !r.nearDue || !r.nearDue.pendingDebit), 'a second pending dated on the observation date still vetoes');
  // A represented row whose transaction is dated on the observation date
  // still vetoes: bill due Oct 17 (the observation date), paid or pending
  // that day; the Oct 16 pending is not held beside it.
  const due17 = { bills: [{ ...HYDRO, day: 17, firstDue: '2026-09-17' }] };
  const paid17 = serve([debit('2026-10-16', { pending: true }), debit('2026-10-17')], due17);
  ok(JSON.stringify(paid17.paid) === JSON.stringify([]) && paid17.billIn(paid17.current, 'hydro')[0].status === 'still due'
    && paid17.remaining === 100 && paid17.balance === 800
    && !(paid17.rows.find(r => r.pending).nearDue || {}).pendingDebit,
  'a payment posted on the observation date (its due date) names the payee only (rule 2): still due, 100 reserved, the pair spent once (800); the Oct 16 pending still not held',
  JSON.stringify([paid17.paid, paid17.balance]));
  const pend17 = serve([debit('2026-10-16', { pending: true }), debit('2026-10-17', { pending: true })], due17);
  ok(pend17.paid.includes('2026-10-17:pending') && !(pend17.rows.find(r => r.date === '2026-10-16').nearDue || {}).pendingDebit,
    'a pending-only row on the observation date (its due date) still vetoes the Oct 16 pending', JSON.stringify(pend17.paid));
  const e = serve([debit('2026-10-16', { pending: true })], { ...opts18, planPatch: plan => {
    plan.opening.representedEvents = [{ id: 'hydro', date: '2026-10-18', effectiveAsOf: '2026-10-17' }];
  } });
  ok(!e.rows[0].nearDue || !e.rows[0].nearDue.pendingDebit, 'an opening represented event effective on the observation date still vetoes');
}

console.log('4. Cross-period pending debit counts in its own period');
{
  // D70 (TL-DECISIONS-OPEN.md:278, #2005): “a sorted pending charge counts with no hold”.
  // Today: 1400 − max(400, 500) = 900 for either debit, versus 1000 without it.
  // AMENDMENTS-EXPORT.md:313 supplies the one-pot rule. The next period's
  // October 23 bill remains due, with its own 100 reserve: 1400 − 400 − 100 = 900.
  const late = { ...HYDRO, day: 23, firstDue: '2026-09-23' };
  const ctl = serve([], { asOf: '2026-10-21', bills: [late] });
  const pend = serve([debit('2026-10-21', { pending: true })], { asOf: '2026-10-21', bills: [late] });
  const post = serve([debit('2026-10-21')], { asOf: '2026-10-21', bills: [late] });
  const pnd = pend.rows[0].nearDue;
  ok(pnd && pnd.id === 'hydro' && pnd.date === '2026-10-23' && pnd.pendingDebit === true && !held(pend.rows[0]) && spent(pend.rows[0]),
    'pending Oct 21 for the Oct 23 bill: recognizable, counted in its debit period',
    JSON.stringify([pend.rows[0].cls.reason, pnd]));
  ok(spent(post.rows[0]) && !post.rows[0].nearDue, 'the posted twin (#965) stays spending in its own period, not held',
    JSON.stringify([post.rows[0].cls.reason, post.rows[0].nearDue]));
  ok(pend.balance === 900 && ctl.balance === 1000 && post.balance === 900
    && pend.next.balanceAfterDeductions === 900,
    'the pending and posted debit each reduce current Surplus by 100, with next-period Surplus 900',
  JSON.stringify([pend.balance, post.balance, ctl.balance, pend.next.balanceAfterDeductions]));
  const nb = pend.billIn(pend.next, 'hydro'), cb = ctl.billIn(ctl.next, 'hydro');
  ok(nb.length === 1 && cb.length === 1 && nb[0].amount === cb[0].amount && nb[0].status === cb[0].status
    && pend.next.balanceAfterDeductions === post.next.balanceAfterDeductions,
  'the next period reserves the bill once, as with the posted twin', JSON.stringify([nb[0] && nb[0].status, pend.next.balanceAfterDeductions]));
  // The explicit card destination places this payment outside Budget spending.
  // With zero incremental Credit hold, 1400 - 400 = 1000. The separate bill
  // remains due next period, so 1400 - 400 - 100 = 900 there (3.7, 3.8, D59).
  const collision = serve([debit('2026-10-21', { pending: true, notes: 'card payment: MBNA' })],
    { asOf: '2026-10-21', bills: [late] });
  const [collisionRow] = collision.rows;
  ok(collisionRow.cardNoteDestination === 'mbna' && collisionRow.nearDue?.date === '2026-10-23',
    'collision fixture carries both the explicit card note and the next-period bill candidate');
  ok(!spent(collisionRow) && collision.balance === 1000 && collision.next.balanceAfterDeductions === 900
    && collision.paid.length === 0 && collision.next.remainingBills === 100,
    'collision: card debit adds no household spending and the next-period bill still has its 100 reserve',
    JSON.stringify([collisionRow.cls.reason, collision.balance, collision.next.balanceAfterDeductions]));
  ok(collision.balance - pend.balance === 100 && collision.next.balanceAfterDeductions === pend.next.balanceAfterDeductions,
    'collision versus A6: only the debit with a named card destination is excluded from current spending',
    JSON.stringify([collision.balance, pend.balance]));

  // Bill due Oct 8 (the previous pay period): a pending on Oct 10 is near it
  // but the occurrence is before this period starts: spending here, as posted.
  const early = { ...HYDRO, day: 8, firstDue: '2026-09-08' };
  const e = serve([debit('2026-10-10', { pending: true })], { bills: [early] });
  const ep = serve([debit('2026-10-10')], { bills: [early] });
  ok(!held(e.rows[0]) && e.balance === ep.balance && e.balance === 900,
    'pending Oct 10 for the Oct 8 bill (previous period): not held, as the posted twin, deducted once (1400 - 400 - 100 = 900)',
    JSON.stringify([e.balance, ep.balance]));
}

console.log('5. No overlap with #1388 (unproven transfer hold) or #1394 (manual-card payments)');
{
  // CITATIONS.md:10–12: an unexplained posted debit counts once in the Budget
  // and leaves it on proof of an internal move. AMENDMENTS-EXPORT.md:313:
  // deduct max(total budgeted, total spent). The filled 400 pot makes the
  // unproven posted 100 increase the deduction to 500. The bill is still due
  // under D24/D64 (TL-DECISIONS-OPEN.md:25,252), so 1400 − 500 − 100 = 800.
  // The pending control has no extra posted debit: 1400 − 400 − 100 = 900.
  const t = serve([debit('2026-10-16', { pending: true, category: 'Transfer' })]);
  const tp = serve([debit('2026-10-16', { category: 'Transfer' })]);
  ok(t.balance === 900 && t.rows[0].nearDue && t.rows[0].nearDue.pendingDebit === true
    && t.rows[0].cls.reason === tp.rows[0].cls.reason && t.rows[0].cls.householdSpending !== true,
  'pending bill payment in the Transfer category: held once on the bill (900), one exclusion, not also an unproven hold',
  JSON.stringify([t.balance, t.rows[0].nearDue, t.rows[0].cls.reason, tp.rows[0].cls.reason]));
  ok(tp.balance === 800 && tp.rows[0].cls.householdSpending !== true
    && tp.rows[0].cls.reason === 'transfer-label' && tp.paid.length === 0
    && tp.remaining === 100 && tp.next.balanceAfterDeductions === 1000,
    'posted unproven Transfer debit: 100 counted once and the bill remains due',
    JSON.stringify([tp.balance, tp.rows[0].cls.reason]));
  // #1394: a manual-card payment ("card payment: MBNA") is not a bill
  // identity: it is never a near-due candidate, so its path is untouched.
  const card = serve([debit('2026-10-16', { pending: true, payee: 'Invented card bill', category: 'Uncategorised',
    notes: 'card payment: MBNA' })]);
  ok(!card.rows[0].nearDue, 'a pending manual-card payment is not named on the bill (its #1394 path is untouched)');
}

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nAll lone pending bill payment checks passed.');
