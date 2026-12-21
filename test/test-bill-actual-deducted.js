'use strict';
// Finding 6 (#821 finish-line audit 6788704527): once a paid bill's observed
// actual is known, the payday plan deducts what actually left, once, and the
// published bill totals agree. An actual below the plan keeps the plan (a
// cheaper bill and a partial payment look the same, #962 6.4/6.17). Unknown
// stays withheld. Invented household only (test/fixtures/budget-surface-data.js):
// a hydro bill planned at 120, paid on Aug 18 through the real observer,
// overlay and Forecast.
//
// Independent proof: every expected figure is hand arithmetic from the
// invented inputs (planned bills 1400 + 120 + 60 + 85; the paid amount), or
// a comparison with the run where hydro is still unpaid, a path that never
// reads an observed actual. No figure is checked against itself.
const assert = require('node:assert/strict');
const Fixture = require('./fixtures/budget-surface-data');
const Live = require('../scripts/live-plan');
const F = require('../public/forecast');

let checks = 0;
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; };
const quiet = fn => { const e = console.error; console.error = () => {}; try { return fn(); } finally { console.error = e; } };
const cents = n => Math.round(n * 100);

const PLANNED = { mortgage: 1400, hydro: 120, 'card-minimum': 60, internet: 85 };
// RP-BILLS2 re-point (rules named per line below; hand figures from the invented fixture only):
// - Owner Rule 2 (a name alone never settles a bill): the hydro and mortgage identity rules are payee-only, so a debit settles
//   only with the bill's own payment history. The world gets that history in the complete history read (amountHistory, the
//   observer's payment-history source beside the Aug 13-20 live window): July's posted hydro 120 (Jul 18) and mortgage 1,400
//   (Jul 15), both from the bills account. History only, never a settlement itself. `history: false` is the Rule 2 control.
// - Rule 3.1-1 (uncertainty stays local; zero only when verified) + owner ruling 2026-12-18: with no card evidence Balance After
//   Deductions is a dash, so the world gets the invented known-zero roster cards (test/lib/invented-card-evidence.js) and its
//   identity assertions keep hand figures.
function run({ paid = null, hydroAmount, pending = false, history = true } = {}) {
  const identity = structuredClone(Fixture.identity);
  identity.rules.push({ eventId: 'hydro', payeePattern: 'Synthetic hydro', atlasAccountId: 'chequing-a', direction: 'debit' });
  const payload = Fixture.payload();
  if (paid != null) payload.transactions.push({ id: 92100, account_id: 1001, date: '2026-08-18', amount: paid,
    currency: 'cad', payee: 'Synthetic hydro', category_id: 16, is_pending: pending, status: pending ? 'pending' : 'cleared' });
  if (history) payload.amountHistory = { transactions: [
    { id: 91915, account_id: 1001, date: '2026-07-15', amount: 1400, currency: 'cad', payee: 'Synthetic mortgage', category_id: 16, is_pending: false, status: 'cleared' },
    { id: 91918, account_id: 1001, date: '2026-07-18', amount: 120, currency: 'cad', payee: 'Synthetic hydro', category_id: 16, is_pending: false, status: 'cleared' }],
  transactionWindow: { startDate: '2026-02-01', endDate: '2026-08-20', complete: true, hasMore: false, truncated: false } };
  const canonical = Fixture.canonical();
  canonical.debts = require('./lib/invented-card-evidence').withInventedCards('2026-08-20', canonical.debts);
  if (hydroAmount !== undefined) canonical.plan.bills.find(b => b.id === 'hydro').amount = hydroAmount;
  const data = quiet(() => Live.fromObservation({ data: canonical, payload, accountMap: Fixture.map, identity }).data);
  const view = F.recommend(data.plan, data.meta.asOf, { debts: data.debts, extraFacilities: data.revolvingExtra,
    currentPeriodActuals: data.liveOverlay.currentPeriodActuals, operatingPlan: data.liveOverlay.operatingPlan }).defaultView;
  const period = view.calendarPeriods[0];
  const hydro = period.bills.find(b => b.id === 'hydro');
  const other = (period.householdBudget || []).find(row => row.id === 'other-spending');
  return { data, view, period, hydro, otherSpent: other ? other.spent : null };
}

const unpaid = run();
eq([unpaid.hydro.status === 'PAID', unpaid.hydro.planned], [false, 120], 'reference: hydro planned 120 and not yet paid');
eq(cents(unpaid.period.periodBillLoad), cents(1400 + 120 + 60 + 85), 'reference load is the hand sum of planned bills');

// 1. Overpaid: the plan deducts what actually left, once.
const over = run({ paid: 150 });
eq([over.hydro.status, over.hydro.actual], ['PAID', 150], 'overpaid: hydro observed paid at 150');
eq(cents(over.period.periodBillLoad), cents(1400 + 150 + 60 + 85), 'overpaid: the bill load deducts the observed 150, not the planned 120');
eq(cents(unpaid.period.balanceAfterDeductions - over.period.balanceAfterDeductions), cents(150 - 120),
  'overpaid: Balance After Deductions falls by exactly the 30 excess (deducted once, never twice)');
eq(cents(unpaid.period.plannedPeriodClose - over.period.plannedPeriodClose), cents(150 - 120),
  'overpaid: the cash close from the period opening deducts the same 30 once');

// 2. Exact: nothing moves against the unpaid reference.
const exact = run({ paid: 120 });
eq([exact.hydro.status, exact.hydro.actual], ['PAID', 120], 'exact: hydro observed paid at 120');
eq(cents(exact.period.balanceAfterDeductions), cents(unpaid.period.balanceAfterDeductions), 'exact: Balance After Deductions unchanged');
eq(cents(exact.period.periodBillLoad), cents(unpaid.period.periodBillLoad), 'exact: bill load unchanged');

// 1b. RP-BILLS2 Rule 2 control (a name alone never settles a bill): the same posted 150 with no payment history for the
//     payee-only hydro rule is not this occurrence's payment. The row stays still due with no actual.
const overNoHistory = run({ paid: 150, history: false });
eq([overNoHistory.hydro.status === 'PAID', overNoHistory.hydro.actual ?? null], [false, null],
  'Rule 2 control: a posted 150 with no payment history does not settle hydro');

// 3. Underpaid: the plan keeps the planned amount (cautious; #962 6.4/6.17).
const under = run({ paid: 90 });
// RP-BILLS2 re-point, owner Rule 3 (amount tolerance is opt-in; the hydro rule opts into none): 90 of a 120 bill is not this
// occurrence's payment, so the row equals the unpaid reference (still due, no actual; was ['PAID', 90]). Rule 3.3: the
// unsorted 90 sits in Other spending: 22.99 (general store, Aug 19) + 90 = 112.99. Rule 3.7: the pot deduction stays
// max(450 + 160 + 120 = 730, spent 308.55 + 74.20 + 38.75 + 112.99 = 534.49) = 730, so Balance After Deductions is unchanged.
eq([under.hydro.status, under.hydro.actual], ['still due', null], 'underpaid: 90 of 120 is not the hydro payment (Rule 3): still due, no actual');
eq([cents(unpaid.otherSpent), cents(under.otherSpent)], [cents(22.99), cents(22.99 + 90)],
  'underpaid: the 90 sits in Other spending once (3.3): 22.99 -> 112.99');
eq(cents(under.period.balanceAfterDeductions), cents(unpaid.period.balanceAfterDeductions),
  'underpaid: Balance After Deductions is not raised on evidence that may be a partial payment');
eq(cents(under.period.periodBillLoad), cents(unpaid.period.periodBillLoad), 'underpaid: bill load keeps the planned 120');

// 4. The page's totals agree with the deduction (the finding's two-totals symptom).
for (const [label, r] of [['overpaid', over], ['exact', exact], ['unpaid', unpaid]]) {
  eq(cents(r.period.totalBillsThisPeriod), cents(r.period.periodBillLoad), label + ': Total bills equals the amount deducted');
  eq(cents(r.period.paidBills + r.period.remainingBills), cents(r.period.periodBillLoad), label + ': Paid + Remaining equals the amount deducted');
}
eq(cents(over.period.paidBills), cents(1400 + 150), 'overpaid: Paid discloses the observed 150 with the mortgage');

// Absolute hand figures (RP-BILLS2 re-point, rule 3.7 one Budget pot; 3.3 unsorted items sit in Other spending, inside the pot):
//   income 2,600 received (Aug 14) + 1,450 partner expected (Aug 25)                     = 4,050
//   bills 1,400 + 120 + 60 + 85                                                          = 1,665
//   Budget pot max(budgeted 450 + 160 + 120 = 730, spent 308.55 + 74.20 + 38.75 + 22.99 = 444.49) = 730
//   Credit: invented known-zero roster cards, no card purchase in the window; the 60 minimum is already in bills (3.8) = 0
//   Balance After Deductions = 4,050 - 1,665 - 730 - 0 = 1,655 unpaid; overpaid 1,655 - 30 = 1,625.
//   (Was 1,632.01 / 1,602.01: the old rule deducted the 22.99 Other spending again outside the pot, 1,655 - 22.99.)
eq(cents(unpaid.period.balanceAfterDeductions), cents(4050 - 1665 - 730), 'unpaid: Balance After Deductions is the hand figure 1,655 (rule 3.7)');
eq(cents(over.period.balanceAfterDeductions), cents(4050 - 1665 - 730 - 30), 'overpaid: Balance After Deductions is 1,655 - 30 = 1,625 (rule 3.7)');

// 5. Unknown stays withheld, never replaced by an observed actual or a zero.
const unknown = run({ paid: 150, hydroAmount: null });
eq(unknown.period.periodBillLoad == null && unknown.period.balanceAfterDeductions == null, true,
  'unknown planned amount: the bill load and Balance After Deductions stay withheld');

// 6. Trust tags do not move toward certainty with the observed actual.
eq([over.period.periodBillLoadTrust, over.period.balanceAfterDeductionsTrust],
  [unpaid.period.periodBillLoadTrust, unpaid.period.balanceAfterDeductionsTrust], 'trust tags unchanged by the observed actual');

// 6b. Current period, pending debit above plan (lead repair ask on #1063):
//     pending never counts as paid. The published row calls the 150 an
//     unconfirmed actual, so the deduction keeps the plan of 120 and Balance
//     After Deductions equals the unpaid reference.
const pend = run({ paid: 150, pending: true });
// Partly-paid PR (Grok rule 17, rule 2): a pending linked payment reads 'Payment pending' (status 'pending'), never Paid, and its
// amount is not shown as an actual; the row shows the plan (schedule basis).
// RP-BILLS2 re-point, rule 3.3 (unsorted items sit in Other spending; Surplus may be low, never high) and 3.1-3 (ledger
// evidence counts once): the pending 150 matches hydro by payee only (no ledger sort) and is above the 120 plan, so it is not
// linked to the occurrence as its pending payment. The row is still due with no pending flag and no actual (was ['pending',
// true, null]); the 150 is counted once, in Other spending: 22.99 + 150 = 172.99. The pot stays max(730, 444.49 + 150 =
// 594.49) = 730 (3.7). It is still never PAID, and the deduction keeps the plan (below, unchanged).
// (The product's own comment cites "TL ruling 2026-12-18" for this; see LOG-RP-BILLS2.md.)
eq([pend.hydro.status, Object.hasOwn(pend.hydro, 'paymentPending'), pend.hydro.actual], ['still due', false, null],
  'current pending 150 above plan, payee only: still due (never PAID), no pending link, no actual (3.3)');
eq(cents(pend.otherSpent), cents(22.99 + 150), 'current pending 150: counted once in Other spending, 22.99 + 150 = 172.99 (3.3, 3.1-3)');
// RP-BILLS2 control (keeps the old 'Payment pending' coverage): a pending debit at the 120 plan is the occurrence's one pending
// payment (3.1-3, counted once there): Payment pending, never PAID, no actual, nothing added to Other spending (22.99).
const pendAtPlan = run({ paid: 120, pending: true });
eq([pendAtPlan.hydro.status, pendAtPlan.hydro.paymentPending, pendAtPlan.hydro.actual, cents(pendAtPlan.otherSpent)],
  ['pending', true, null, cents(22.99)], 'current pending 120 at plan: Payment pending, never PAID, no actual, not in Other spending');
eq(pend.hydro.displayAmountBasis, 'schedule', 'current pending 150: the row shows the planned amount, not the pending one');
eq(cents(pend.period.periodBillLoad), cents(unpaid.period.periodBillLoad),
  'current pending 150: the bill load keeps the planned 120 (pending never counts as paid)');
eq(cents(pend.period.balanceAfterDeductions), cents(unpaid.period.balanceAfterDeductions),
  'current pending 150: Balance After Deductions equals the unpaid reference');
eq(cents(pend.period.plannedPeriodClose), cents(unpaid.period.plannedPeriodClose),
  'current pending 150: the cash close equals the unpaid reference');
eq(over.hydro.displayAmountBasis, 'posted-actual', 'control: the posted 150 is the evidence the row calls posted');
// Partly-paid PR: the paid disclosure no longer counts the pending 150 (it is not a payment), so Total bills now equals the
// deduction (the planned 120 stays owed), resolving the old known 1,695 vs 1,665 difference.
eq(cents(pend.period.totalBillsThisPeriod), cents(1400 + 120 + 60 + 85),
  'current pending 150: Total bills no longer prints the pending amount (equals the 1,665 deduction)');

// 7. Completed period: only qualified settlement evidence changes the deduction
//    (Codex review on #1063). Invented closed cycle 2030-02-01..14 with one
//    monthly bill of 30 due 02-05, the same shape test-historical-bill-
//    settlement-evidence.js uses. A pending payment is rejected by historical
//    qualification, so the bill stays planned and deducts its plan; a posted
//    payment above plan is proven and deducts what left. Amounts stay within
//    the bill matcher's 1.5x cap (#1070): a larger debit is not this bill's
//    payment at all, and is counted as spending instead.
{
  const Operating = require('../scripts/operating-answer');
  const START = '2030-02-01', NEXT = '2030-02-15', DUE = '2030-02-05', BILL_ID = 'invented-stream';
  const ids = ['chequing-a', 'chequing-b', 'savings'];
  const closed = ({ paid = null, pending = false, history = true } = {}) => {
    const cash = ids.map((id, i) => ({ id, label: 'Invented cash ' + i, value: [1000, 500, 100][i], evidenceDate: NEXT, confidence: 'confirmed' }));
    const tx = (id, account, date, amount, payee, more = {}) => ({ id, account_id: account, date, amount, currency: 'cad',
      payee, original_name: payee.toUpperCase(), is_pending: false, updated_at: NEXT + 'T17:58:00Z', ...more });
    const source = {
      periods: [],
      data: { meta: { asOf: NEXT }, accounts: [], debts: [], revolvingExtra: [], plan: {
        opening: { asOf: '2030-01-31', representedEvents: [] }, startingCash: { breakdown: cash },
        defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
        income: [{ id: 'payroll', label: 'Invented income', frequency: 'biweekly', anchor: START, amount: 200, confidence: 'confirmed' }],
        bills: [{ id: BILL_ID, label: 'Invented stream', frequency: 'monthly', day: 5, amount: 30, confidence: 'confirmed', payingAccount: 'chequing-a' }],
        commitments: [], obligations: [], groups: [], funding: { options: [] },
        budget: { categories: [['groceries', 40], ['other-spend', 20]].map(([id, plannedPayday]) =>
          ({ id, label: 'Invented ' + id, plannedPayday, class: 'essential', confidence: 'confirmed', from: id === 'groceries' ? ['Groceries'] : [] })) },
      } },
      accountMap: { provider: 'lunchmoney', schema: 'atlas-provider-account-map/v1', scope: 'owner-observed', mappings: ids.map((id, i) =>
        ({ providerAccountId: 'invented-account-' + i, atlasRole: 'household-cash', canonical: { id, collection: 'cash' } })) },
      identity: { rules: [
        { eventId: 'payroll', payeePattern: 'Invented employer', atlasAccountId: 'chequing-a', direction: 'credit' },
        { eventId: BILL_ID, payeePattern: 'Invented Stream Co', atlasAccountId: 'chequing-a', direction: 'debit' }], billPaymentPayees: [] },
      payload: { provider: 'lunchmoney', fetchedAt: NEXT + 'T18:00:00Z',
        accounts: cash.map((row, i) => ({ id: 'invented-account-' + i, name: 'Invented provider cash ' + i, currency: 'cad',
          balance: row.value, balance_as_of: NEXT + 'T17:59:00Z', updated_at: NEXT + 'T17:59:00Z' })),
        categories: [{ id: 'invented-groceries', name: 'Groceries' }, { id: 'invented-income', name: 'Income', is_income: true }],
        tags: [],
        transactions: [
          tx('invented-pay-1', 'invented-account-0', START, '-200.00', 'Invented employer', { category_id: 'invented-income' }),
          ...(paid == null ? [] : [tx('invented-stream-1', 'invented-account-0', DUE, paid.toFixed(2), 'Invented Stream Co', { is_pending: pending })])],
        transactionWindow: { startDate: START, endDate: NEXT, complete: true, hasMore: false, truncated: false },
        pendingCoverage: { complete: true, basis: 'is_pending-unbounded', hasMore: false },
        // RP-BILLS2 owner Rule 2 (a name alone never settles a bill): the payee-only stream rule needs the bill's own payment
        // history. The complete history read carries January's posted 30.00 payment for the Jan 5 occurrence (history only,
        // never a settlement itself). `history: false` is the control.
        ...(history ? { amountHistory: { transactions: [tx('invented-stream-0', 'invented-account-0', '2030-01-05', '30.00', 'Invented Stream Co')],
          transactionWindow: { startDate: '2029-08-01', endDate: NEXT, complete: true, hasMore: false, truncated: false } } } : {}),
      },
    };
    const refreshed = quiet(() => Live.fromObservation(JSON.parse(JSON.stringify(source))));
    const options = Operating.recommendOpts(refreshed.data, {}); options.periods = [];
    const views = F.recommend(refreshed.data.plan, NEXT, options).payPeriodViews;
    const view = views.find(v => v.start === START);
    const current = views.find(v => v.start === NEXT);
    return { view, current, row: view.bills.find(r => r.id === BILL_ID && r.date === DUE),
      currentRow: current.bills.find(r => r.id === BILL_ID && r.date === DUE) };
  };
  const none = closed();
  const pending = closed({ paid: 40, pending: true });
  for (const result of [none, pending]) {
    eq(result.row.actual, null, 'unpaid or pending: no confirmed payment');
    eq(cents(result.view.periodBillLoad), cents(30), 'the closed period holds the planned bill');
    eq(result.currentRow, undefined, 'the current period has no copy');
    eq(cents(result.current.periodBillLoad), 0, 'the current period holds none of the closed bill');
  }
  eq(cents(pending.view.balanceAfterDeductions ?? NaN) || null, cents(none.view.balanceAfterDeductions ?? NaN) || null,
    'closed pending 40: Balance After Deductions equals the unpaid reference');
  const posted = closed({ paid: 40 });
  eq([posted.row.status, posted.row.actual], ['PAID', 40], 'closed posted 40: the payment is proven');
  eq(cents(posted.view.periodBillLoad), cents(40), 'closed posted 40: the deduction is what left (40)');
  eq(cents(posted.view.totalBillsThisPeriod), cents(posted.view.periodBillLoad), 'closed posted 40: Total bills equals the deduction');
  // RP-BILLS2 Rule 2 control: the same posted 40 with no payment history is a name only; the closed bill is not proven paid.
  const postedNoHistory = closed({ paid: 40, history: false });
  eq(postedNoHistory.row.status === 'PAID', false, 'Rule 2 control: closed posted 40 with no payment history is not proven paid');
}

console.log('PASS bill actual deducted (finding 6): ' + checks + ' checks');
