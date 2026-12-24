'use strict';
/* #1355 NEXT PR (e): period-history capture applies the derived amountFixed the way the live page does.
 *
 * Rule 17 (#1832): matching payment history NEVER makes a bill fixed, so the derivation names no bill and a
 * captured period equals the live publication with no bill fixed. Live reads that history as `amountHistory`;
 * observation memory keeps only the outcome record (`amountFixedDerivation`: source, status, window, bill ids),
 * never the rows. Capture used to drop both, so a captured period re-ran Forecast with no bill fixed: a fixed
 * bill paid in part read PAID / "Partly paid" in the capture where the live page held its remainder as still due.
 * Under Rule 17 that defect is gone by construction -- live fixes nothing either -- and this file proves the
 * capture still equals live, the record still round-trips cleanly, and a forged record still fixes nothing.
 *
 * Invented world: test/acceptance/harness.js base world as of 2026-10-14 (current pay period Oct 9-22, the closed
 * one Sep 25-Oct 8), one invented hydro bill of $90, confirmed, identified by its own payee rule. Three earlier
 * posted $90 payments used to derive it fixed; under Rule 17 they do not. By hand:
 *   - current period, $40 paid on Oct 12: the live page reads the bill PAID at 40, nothing remaining;
 *   - closed period, $40 paid on Oct 2: the live close keeps the payment as paid at 40, nothing remaining.
 * A captured record must equal the live publication of the same period, whichever form the caller holds:
 *   1. raw history (the operator CLI and the acceptance harness): capture derives the record, keeps only it;
 *   2. the memory record (the capture-on-refresh writer and the period-close auto-capture pass memory evidence);
 *   3. neither: no bill is fixed (the same as live now);
 *   4. a forged or malformed record fixes nothing; a record naming an extra bill id fixes only the plan's bills.
 * The stored payload never holds the history rows.
 *
 * `node test/test-period-history-amount-fixed.js`
 */
const History = require('../scripts/private-period-history');
const Live = require('../scripts/live-plan');
const Operating = require('../scripts/operating-answer');
const Memory = require('../scripts/server-observation-memory');
const F = require('../public/forecast');
const H = require('./acceptance/harness.js');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const HISTORY_DAYS = { 2: ['2026-07-02', '2026-08-02', '2026-09-02'], 12: ['2026-07-12', '2026-08-12', '2026-09-12'] };
const pay = (amount, date) => H.lm({ date, amount, category: 'Utilities', account: 'chequing-a', payee: 'Invented hydro' });

function worldInput(day) {
  const w = H.baseWorld();
  w.bills = [{ id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'monthly', day, confidence: 'confirmed',
    payee: 'Invented hydro' }];
  w.transactions = [pay(40, '2026-10-' + String(day).padStart(2, '0'))];
  // As in production, the 200-day read also carries the period's own (partial) payment.
  w.amountHistory = { transactions: HISTORY_DAYS[day].map(d => pay(90, d)).concat(w.transactions) };
  H.productionOpening(w);
  return { data: H.canonicalOf(w, H.planOf(w)), payload: H.rawPayload(w, { captureCash: true }),
    accountMap: H.accountMapOf(w, { captureCash: true }), identity: H.identityOf(w), periods: [] };
}
const withoutHistory = payload => { const out = { ...payload }; delete out.amountHistory; return out; };
const now = input => () => new Date(Date.parse(input.payload.fetchedAt) + 60000);

// The live publication of one period: the served path (Live.fromObservation over the raw payload, history
// included) and the recommend options the server builds, exactly as the closing-capture suite reprints it.
// The live period less each bill row's derived Stack Wallet paidState, which
// is set at publication from the row's own fields and never saved.
const withoutBillPaidState = row => {
  const copy = JSON.parse(JSON.stringify(row));
  const bills = copy && Array.isArray(copy.bills) ? copy.bills : [];
  if (!bills.every(b => b && Object.hasOwn(b, 'paidState'))) throw new Error('every live bill row publishes paidState');
  for (const b of bills) delete b.paidState;
  // and the Stack bill cards' split marks (stackBillPart, stackBillAmount, stackBillDebtId, stackBillPaymentEvidence, stackBillAmountTrust), likewise never saved.
  for (const b of bills) for (const k of ['stackBillPart', 'stackBillAmount', 'stackBillDebtId', 'stackBillPaymentEvidence', 'stackBillAmountTrust', 'stackBillPaid']) delete b[k];
  // and less each household budget row's derived reconMatchesSpent (#1452), also set at publication and never saved.
  for (const r of copy && Array.isArray(copy.householdBudget) ? copy.householdBudget : []) delete r.reconMatchesSpent;
  return copy;
};
// The live period less the derived Stack Wallet stackSummary, which is built
// at publication from the period's own figures and never saved.
const withoutStackSummary = row => {
  const copy = JSON.parse(JSON.stringify(row));
  if (!copy || !Object.hasOwn(copy, 'stackSummary')) throw new Error('the live period publishes stackSummary');
  delete copy.stackSummary;
  return copy;
};
function livePeriod(input, start) {
  const refreshed = Live.fromObservation(input);
  const options = Operating.recommendOpts(refreshed.data, {});
  options.periods = input.periods;
  const asOf = Operating.asOfFrom(refreshed.data, {});
  return { report: refreshed.report,
    row: withoutBillPaidState(withoutStackSummary(F.recommend(refreshed.data.plan, asOf, options).payPeriodViews.find(p => p.start === start))) };
}
const hydro = row => (row && row.bills || []).find(b => b.id === 'hydro') || {};
function capture(kind, input) {
  return kind === 'closing' ? History.captureClosing(input, { now: now(input) })
    : History.capture({ ...input, kind }, { now: now(input) });
}
function deepKeys(value, out = new Set()) {
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { out.add(k); deepKeys(v, out); }
  return out;
}

for (const [label, day, kind, start, status] of [['current period (first-observed)', 12, 'first-observed', '2026-10-09', 'still due'],
  ['closed period (closing)', 2, 'closing', '2026-09-25', 'planned']]) {
  console.log(label);
  const input = worldInput(day);
  const live = livePeriod(input, start);
  const record = live.report.derivedAmountFixed;
  ok(record && record.status === 'complete' && same(record.billIds, []), 'live: the history derives no bill fixed',
    JSON.stringify(record));
  const bill = hydro(live.row);
  // RP-BILLS owner Rule 3 (amount tolerance opt-in): the bill names no tolerance, so a part payment is not this
  // occurrence's payment; the row equals unpaid: still due, no actual, the full plan remaining. The debit is unsorted
  // household spending (rule 3.3). Capture-equals-live is unchanged.
  ok(bill.status === status && bill.actual === null && bill.remaining === 90,
    'the 40 is not the 90 bill\'s payment: no actual, 90 remaining (Rule 3)', JSON.stringify(bill));

  // The one field a close saves differently on purpose (bdcd0bf7a, 2026-12-22): "Bills left in the saved record is the
  // sum of what its own rows leave." The live finished period keeps remainingBills 0 (nothing is due any more) and says
  // the unpaid 90 in unconfirmedBills, which the archive does not keep. By hand: 90 planned, none paid, 90 left.
  const saved = kind === 'closing' ? { ...live.row, remainingBills: 90 } : live.row;
  if (kind === 'closing') ok(live.row.remainingBills === 0 && live.row.unconfirmedBills === 90 && live.row.paidBills === 0
    && live.row.totalBillsThisPeriod === 90, 'live: 90 of bills, none paid, 90 not confirmed paid, nothing due any more');

  // 1. Raw history in the caller's payload: capture derives the record and keeps only it.
  const fromRaw = capture(kind, input);
  ok(same(fromRaw.content.publication, saved), 'raw history: the captured publication equals the live one');
  const stored = fromRaw.content.evidence.input.payload;
  ok(!deepKeys(fromRaw).has('amountHistory') && same(stored.amountFixedDerivation, Memory.amountFixedDerivation(record)),
    'raw history: the stored payload keeps the clean record and no amountHistory', JSON.stringify(stored.amountFixedDerivation));
  // The bill sheet's payment series (owner name N1, 2026-11-18) is a page view, never period history.
  ok(!deepKeys(fromRaw).has('billPaymentHistory'), 'raw history: the captured close keeps no bill payment series');
  ok(!JSON.stringify(fromRaw).includes(HISTORY_DAYS[day][0]) && !JSON.stringify(fromRaw).includes(HISTORY_DAYS[day][1]),
    'raw history: no history row (its July or August payment date) is stored anywhere in the record');
  ok(same(stored.transactions.map(t => t.id), input.payload.transactions.map(t => t.id)),
    'raw history: the stored transactions are the observation window rows only');

  // 2. The memory record (what both live writers pass): the same publication, the same stored record.
  const memoryInput = { ...input, payload: { ...withoutHistory(input.payload), amountFixedDerivation: record } };
  const fromMemory = capture(kind, memoryInput);
  ok(same(fromMemory.content.publication, saved), 'memory record: the captured publication equals the live one');
  ok(same(fromMemory.content.evidence.input.payload.amountFixedDerivation, stored.amountFixedDerivation),
    'memory record: it stores the same clean record as the raw-history capture');

  // 3. Neither: no bill is fixed, so the capture equals live (the same as live now, under Rule 17).
  const bare = capture(kind, { ...input, payload: withoutHistory(input.payload) });
  ok(same(bare.content.publication, saved) && !Object.hasOwn(bare.content.evidence.input.payload, 'amountFixedDerivation'),
    'no history and no record: no bill is fixed and the capture equals live', JSON.stringify(hydro(bare.content.publication)));
  if (kind === 'first-observed') {
    ok(hydro(bare.content.publication).status === 'still due' && hydro(live.row).status === 'still due',
      'no record: the part-paid bill is not Paid, as live (Rule 3)');
  }

  // 4. Only a clean record is trusted.
  for (const [what, forged] of [
    ['a malformed bill id', { ...record, billIds: ['hydro', 42] }],
    ['no window', { ...record, window: null }],
    ['an unavailable status', { ...record, status: 'unavailable' }],
    ['another source', { ...record, source: 'owner-mark' }],
    ['a bare array', ['hydro']]]) {
    const forgedCapture = capture(kind, { ...input, payload: { ...withoutHistory(input.payload), amountFixedDerivation: forged } });
    const kept = forgedCapture.content.evidence.input.payload.amountFixedDerivation || {};
    ok(same(forgedCapture.content.publication, bare.content.publication) && kept.status === 'unavailable' && same(kept.billIds, []),
      `a record with ${what} fixes nothing and is stored as unavailable`);
  }
  const extra = capture(kind, { ...input, payload: { ...withoutHistory(input.payload),
    amountFixedDerivation: { ...record, billIds: ['not-a-plan-bill', 'hydro'] } } });
  ok(same(extra.content.publication, saved) && !(extra.content.publication.bills || []).some(b => b.id === 'not-a-plan-bill'),
    'a record naming an extra bill id fixes only the plan\'s own bill and adds none');
}

// #1369 landed after #1370: the record now also carries obligationIds. Rule 17 (#1832): no obligation derives
// fixed from history either. A part-paid mortgage must round-trip the same way.
// Invented: a biweekly $800 mortgage due Fri Oct 9 with three completed $800 payments (Aug 28, Sep 11, Sep 25), and
// $300 paid on Oct 9. By hand the live page reads it PAID at 300 with nothing remaining; the capture must equal it.
console.log('obligation (mortgage) record round-trips');
{
  const mpay = (amount, date) => H.lm({ date, amount, category: 'Utilities', account: 'chequing-a', payee: 'Invented mortgage co' });
  const w = H.baseWorld();
  w.bills = [];
  w.obligations = [{ id: 'mortgage', debtId: 'mortgage', effect: 'payment', label: 'Invented mortgage', frequency: 'biweekly',
    anchor: '2026-10-09', amount: 800, confidence: 'confirmed', payingAccount: 'chequing-a' }];
  w.debts = [{ id: 'mortgage', label: 'Invented mortgage', balance: 200000, rate: 5, payment: 800, confidence: 'confirmed' }];
  w.identityRules = (w.identityRules || []).concat([{ eventId: 'mortgage', payeePattern: 'Invented mortgage co',
    atlasAccountId: 'chequing-a', direction: 'debit' }]);
  w.transactions = [mpay(300, '2026-10-09')];
  w.amountHistory = { transactions: ['2026-08-28', '2026-09-11', '2026-09-25'].map(d => mpay(800, d)).concat(w.transactions) };
  H.productionOpening(w);
  const input = { data: H.canonicalOf(w, H.planOf(w)), payload: H.rawPayload(w, { captureCash: true }),
    accountMap: H.accountMapOf(w, { captureCash: true }), identity: H.identityOf(w), periods: [] };
  const start = '2026-10-09';
  const live = livePeriod(input, start);
  const record = live.report.derivedAmountFixed;
  const mortgage = row => (row && row.bills || []).find(b => b.id === 'mortgage') || {};
  ok(record && same(record.obligationIds, []) && same(record.billIds, []), 'live: the history derives no obligation fixed',
    JSON.stringify(record));
  // RP-BILLS owner Rule 3 (amount tolerance opt-in): the bill names no tolerance, so a part payment is not this
  // occurrence's payment; the row equals unpaid: still due, no actual, the full plan remaining. The debit is unsorted
  // household spending (rule 3.3). Capture-equals-live is unchanged.
  ok(mortgage(live.row).status === 'still due' && mortgage(live.row).remaining === 800 && mortgage(live.row).actual === null,
    'live: the 300 is not the 800 mortgage\'s payment: no actual, 800 remaining (Rule 3)', JSON.stringify(mortgage(live.row)));
  const fromRaw = capture('first-observed', input);
  const stored = fromRaw.content.evidence.input.payload.amountFixedDerivation;
  ok(same(fromRaw.content.publication, live.row) && same(stored.obligationIds, []) && !deepKeys(fromRaw).has('amountHistory'),
    'raw history: the captured publication equals live, and the stored record names no obligation and no history rows',
    JSON.stringify(stored));
  const fromMemory = capture('first-observed', { ...input, payload: { ...withoutHistory(input.payload), amountFixedDerivation: record } });
  ok(same(fromMemory.content.publication, live.row), 'memory record: the captured publication equals live');
  const legacy = capture('first-observed', { ...input, payload: { ...withoutHistory(input.payload),
    amountFixedDerivation: { source: record.source, status: record.status, window: record.window, billIds: [] } } });
  ok(mortgage(legacy.content.publication).status === 'still due' && mortgage(legacy.content.publication).remaining === 800,
    'a record without obligationIds (a #1370-era record) fixes no obligation: 800 still due, as live (Rule 3)');
}

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nAll period-history amountFixed checks passed.');
