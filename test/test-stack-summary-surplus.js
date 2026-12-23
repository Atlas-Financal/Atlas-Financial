'use strict';
/* Stack Wallet A2: each pay period publishes its bills split and "Surplus
 * after deductions" (owner decision, Dale, #821 7013976545, waterfall option
 * 3, reshaped by Dale to Income − Bills − Budget − Mortgage − Credit; lead
 * restatement 2026-11-19: Credit is the card minimums only).
 *
 * Forecast.recommend sets, on payPeriodViews[i].stackSummary:
 *   bills   = { mortgage, cardMinimums: [{ debtId, amount }], other, trust }:
 *             the period's periodBillLoad split over the same rows and amount
 *             (mortgage obligations, revolving-card minimum payments, the
 *             rest), summing to it to the cent, null exactly where it is null;
 *   surplus = income − other bills − Household hold − mortgage − Σ card
 *             minimums − savings-item spending − qualifying unexplained
 *             posted cash, with its terms, the trust of Balance After
 *             Deductions and projected. Other held outflows and card
 *             payments beyond the minimum stay exclusive to BAD.
 *
 *   1. hand-derived invented worlds (test/acceptance/harness.js): pay 1,400
 *      on Oct 9, Groceries 300 + Eating out 100 (hold 400), as of Oct 14:
 *        Budget is one pot, the larger of total budgeted and total spent
 *        (Amendment 3.7), and a purchase carrying a goal's own tag comes
 *        off nowhere (Amendment 3.5; OD-062): control, held 400, held 450,
 *        item 200, held 400 + item, held 400 + the 200 untagged (no
 *        bills): surplus 1,000 / 1,000 / 950 / 1,000 / 1,000 / 800 = BAD;
 *        bills: hydro 90 (12th), a card-paid streaming bill 20 (14th),
 *        mortgage 300 (16th), card minimums 25 (mbna, 15th) and 10
 *        (triangle, 20th), a non-cash card item 7: load 445 = mortgage 300 +
 *        credit 35 + other 110; surplus 1,400 − 110 − 400 − 300 − 35 = 555;
 *        an unknown hydro amount: load, split and surplus withheld;
 *        a HELOC's 50 cash minimum and card A's 25 + 7: credit mbna 32 and
 *        heloc 50, other 0, surplus 918 = BAD;
 *        the card-coverage aggregate world: the 25 minimum is credit whether
 *        unpaid or pending (surplus 825); a 60 payment comes off whole
 *        (BAD and surplus 790: never high, Amendment 3.3);
 *        an unusable income override: every surplus null with a reason;
 *   2. the split itself, called directly: a scheduled-fee allowance and a
 *      bill stay in other, a covered minimum keeps its full amount, and the
 *      publication withholds a split that no longer sums to its total;
 *   3. every period of the 60 invented figures evaluations, the same 12
 *      inputs with an invented mortgage and two card minimums, and the
 *      753-transaction world: the split sums to the load, the surplus terms
 *      are the split, surplus = BAD + held outside the posted subtotal + beyond, null rules and trust;
 *   4. every existing field is byte-equal without stackSummary;
 *   5. mutants are caught.
 *
 * Invented data only. `node test/test-stack-summary-surplus.js`
 */
const H = require('./acceptance/harness.js');
const { unreceivedOverdueStackPayroll } = require('./forecast-authorized-additions');
const Snap = require('../scripts/figures-snapshot.js');
const { loadStackPage } = require('./lib/budget-page-harness');

let failures = 0, checks = 0;
const ok = (cond, label, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' — ' + detail : ''}`);
};

const {
  readForecastPageProbe,
  compileForecastPageProbe,
  replaceForecastPageProbeSource: replaceOnce,
  exposeForecastPageProbe,
} = require('./lib/engine-source');
const SOURCE = readForecastPageProbe();
const compile = (sources, name) => compileForecastPageProbe(sources, module, name);
// The last word on the current period: the core rebuilds the Surplus from its terms, so a break above it is repaired there.
const CORE_AMOUNT = 'surplus.budgetTargetMissing ? null : CoreCalculator.surplus(terms);';
const coreMutant = (changed, name) => compile(replaceOnce(SOURCE, CORE_AMOUNT,
  CORE_AMOUNT.replace('surplus(terms)', `surplus({ ...terms, ${changed} })`), name), name.replace(/ /g, '-'));
const OTHER_SPENT = "stackCents(view.householdBudget.find(r => r.id === 'other-spending')?.spent || 0)";
const SURPLUS_TRUST = "      trust: lagged || planTerms ? 'estimated' : view.balanceAfterDeductionsTrust || 'calculated',";
const MORTGAGE_IDS = "      mortgageIds: new Set(obligations.filter(o => o.debtId === 'mortgage' || o.id === 'mortgage').map(o => String(o.id))),";
const CARD_OF = "        && isStackCreditLine(o.debtId)).map(o => [String(o.id), String(o.debtId)])),";
const OTHER = '    const otherCents = totalCents - mortgageCents - minimumsCents;';
const HELOC_LINE = '    const line = row.cashMinimum === true ? context.cashMinimumOf.get(id) : context.cardOf.get(id);';
const EXPORT = "  if (typeof module !== 'undefined' && module.exports) module.exports = Forecast;";
const copies = {
  shipped: require('../public/forecast.js'),
  exposed: compile(replaceOnce(exposeForecastPageProbe(SOURCE, 'stackBills'), EXPORT, '  Forecast.__stack = { periodAssignedBillParts, stackBills, periodBillLoadPartsByPeriod };\n' + EXPORT, 'expose'), 'exposed'),
  without: compile(replaceOnce(SOURCE, 'publishStackSummary(recommend(plan, asOf, opts), plan, asOf, opts)', 'recommend(plan, asOf, opts)', 'pass off'), 'without'),
  subtractsHeld: coreMutant(`household: terms.household + ${OTHER_SPENT}`, 'subtracts held'),
  twoPots: coreMutant(`household: 40000 + ${OTHER_SPENT}`, 'two pots'),
  noCredit: coreMutant('credit: 0', 'no credit'),
  noMortgageTerm: coreMutant('mortgage: 0', 'no mortgage term'),
  mortgageInOther: compile(replaceOnce(SOURCE, MORTGAGE_IDS, '      mortgageIds: new Set(),', 'mortgage in other'), 'mortgage-in-other'),
  minimumsInOther: compile(replaceOnce(SOURCE, CARD_OF, CARD_OF.replace('isStackCreditLine(o.debtId)', 'false'), 'minimums in other'), 'minimums-in-other'),
  helocInOther: compile(replaceOnce(SOURCE, HELOC_LINE, '    const line = context.cardOf.get(id);', 'heloc in other'), 'heloc-in-other'),
  otherIsTotal: compile(replaceOnce(SOURCE, OTHER, '    const otherCents = totalCents;', 'other is total'), 'other-is-total'),
  ignoresWithheld: compile(replaceOnce(SOURCE, '    if (!known) {\n      // A missing', '    if (false) {\n      // A missing', 'ignores withheld'), 'ignores-withheld'),
  fixedTrust: compile(replaceOnce(SOURCE, SURPLUS_TRUST, "      trust: 'calculated',", 'fixed trust'), 'fixed-trust'),
  ignoresHistory: compile(replaceOnce(SOURCE, '!historicalStackSurplusKnown(view, billCents)', 'false', 'ignores historical qualification'), 'ignores-history'),
  projectedFromRole: compile(replaceOnce(SOURCE, "    const projected = view.evidenceState === 'projected';", "    const projected = view.timelineRole === 'future';", 'projected role'), 'projected-role'),
};

// 1. The invented harness world.
const MORTGAGE = 116;
const OBLIGATIONS = [
  { id: 'inv-mortgage', label: 'Invented mortgage', debtId: 'mortgage', effect: 'payment', frequency: 'monthly', day: 16, amount: 300,
    confidence: 'confirmed', payingAccount: 'chequing-a' },
  { id: 'inv-card-a', label: 'Invented card A minimum', debtId: 'mbna', effect: 'payment', frequency: 'monthly', day: 15, amount: 25,
    confidence: 'confirmed', payingAccount: 'chequing-a' },
  { id: 'inv-card-b', label: 'Invented card B minimum', debtId: 'triangle', effect: 'payment', frequency: 'monthly', day: 20, amount: 10,
    confidence: 'confirmed', payingAccount: 'chequing-a' },
  { id: 'inv-noncash', label: 'Invented non-cash card item', debtId: 'cashback', effect: 'payment', frequency: 'monthly', day: 17, amount: 7,
    nonCash: true, confidence: 'confirmed' },
];
// A HELOC (a capitalising, non-cash plan obligation that pays a cash minimum,
// capitalisingCashMinimumOccurrences) and two minimum rows for one card.
const HELOC_OBLIGATIONS = [
  { id: 'inv-heloc', label: 'Invented HELOC', debtId: 'heloc', effect: 'capitalise', nonCash: true, frequency: 'monthly', day: 20,
    amount: 40, cashPayment: 50, cashDay: 18, confidence: 'confirmed', payingAccount: 'chequing-a' },
  { id: 'inv-card-a', label: 'Invented card A minimum', debtId: 'mbna', effect: 'payment', frequency: 'monthly', day: 15, amount: 25,
    confidence: 'confirmed', payingAccount: 'chequing-a' },
  { id: 'inv-card-a-once', label: 'Invented card A one-off minimum', debtId: 'mbna', effect: 'payment', frequency: 'once', date: '2026-10-19',
    amount: 7, confidence: 'confirmed', payingAccount: 'chequing-a' },
];
const TRIP_TAG = 7001;
function world({ held = 0, item = false, untagged = false, bills = false, hydro = 90, heloc = false } = {}) {
  const w = H.baseWorld();
  w.categories.push({ id: MORTGAGE, name: 'Mortgage' });
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  if (bills) {
    w.bills = [{ id: 'hydro', label: 'Invented hydro', amount: hydro, frequency: 'monthly', day: 12, confidence: 'confirmed' },
      { id: 'stream', label: 'Invented streaming', amount: 20, frequency: 'monthly', day: 14, confidence: 'confirmed',
        jointCash: false, payingAccount: 'mbna' }];
    w.obligations = structuredClone(OBLIGATIONS);
  }
  if (heloc) w.obligations = structuredClone(HELOC_OBLIGATIONS);
  if (held) w.transactions.push(H.lm({ date: '2026-10-12', amount: held, category: MORTGAGE, account: 'chequing-a', payee: 'Invented lender' }));
  if (item || untagged) {
    // OD-062: the item's own tag alone makes a purchase the goal's. A category link does not.
    w.tags = [{ id: TRIP_TAG, name: 'Invented trip' }];
    w.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 600, confidence: 'confirmed', sinkingFund: true }];
    w.savingsPool = { value: 1000 };
    const link = { goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20',
      effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' };
    w.links = [item ? { tagId: TRIP_TAG, ...link } : { categoryId: 106, ...link }];
    w.transactions.push(H.lm({ date: '2026-10-12', amount: 200, category: 106, account: 'chequing-a', payee: 'Invented outfitter',
      ...(item ? { tagIds: [TRIP_TAG] } : {}) }));
  }
  return w;
}
function harnessArgs(spec, extra = {}) {
  const w = world(spec);
  const { data, packet, error } = H.dataOf(w);
  if (error) throw error;
  return () => [structuredClone(data.plan), w.asOf, Object.assign({ debts: structuredClone(data.debts), currentPeriodActuals: structuredClone(packet) }, extra)];
}
const views = (F, args) => F.recommend(...args()).payPeriodViews;
const byStart = (vs, start) => vs.find(v => v.start === start);
const surplusOf = v => v && v.stackSummary && v.stackSummary.surplus;
const billsOf = v => v && v.stackSummary && v.stackSummary.bills;
// No Bills row, so nothing is confirmed paid: Bills paid is a known 0 (stackSummary.bills.paid).
const NO_BILLS = { mortgage: 0, cardMinimums: [], other: 0, trust: 'calculated', paid: 0, paidTrust: 'calculated' };

console.log('1. Hand-derived invented worlds');
{
  // Pay 1,400, no bills, budgeted 400. The Budget deduction is max(400, spent) (Amendment 3.7); posted cash with no row of its
  // own is spent in Other. `other` is Other's spent.
  const cases = [
    ['control', {}, { household: 400, left: 1000, other: 0 }],
    ['a held 400 debit uses up the pot', { held: 400 }, { household: 400, left: 1000, other: 400 }],
    ['a held 450 debit is 50 past the pot', { held: 450 }, { household: 450, left: 950, other: 450 }],
    ['a goal-tagged 200 purchase comes off nowhere (3.5)', { item: true }, { household: 400, left: 1000, other: 0 }],
    ['a held 400 debit and a goal-tagged 200', { held: 400, item: true }, { household: 400, left: 1000, other: 400 }],
    ['a held 400 debit and the same 200 with no tag', { held: 400, untagged: true }, { household: 600, left: 800, other: 600 }],
  ];
  for (const [label, spec, want] of cases) {
    const vs = views(copies.shipped, harnessArgs(spec));
    const cur = byStart(vs, '2026-10-09'), s = surplusOf(cur);
    ok(cur && cur.incomeTotal === 1400 && cur.periodBillLoad === 0 && cur.budgetHold === want.household && cur.balanceAfterDeductions === want.left,
      `${label}: the published BAD is the hand figure ${want.left}`, JSON.stringify(cur && [cur.incomeTotal, cur.periodBillLoad, cur.budgetHold, cur.balanceAfterDeductions]));
    ok(s && s.amount === want.left && s.projected === false && s.trust === 'calculated' && !('reason' in s),
      `${label}: surplus ${want.left} (1,400 − 0 − ${want.household}), not projected, calculated`, JSON.stringify(s));
    ok(s && s.terms && JSON.stringify(s.terms) === JSON.stringify({ income: 1400, bills: 0, household: want.household, mortgage: 0, credit: 0 })
      && JSON.stringify(billsOf(cur)) === JSON.stringify(NO_BILLS),
      `${label}: the terms are income 1,400, bills 0, household ${want.household}, mortgage 0, credit 0 and no savings item`, JSON.stringify(s && s.terms));
    ok(cur && (cur.householdBudget.find(r => r.id === 'other-spending')?.spent ?? 0) === want.other,
      `${label}: Other spending holds ${want.other}, each debit once`);
    ok(s && s.amount === cur.balanceAfterDeductions && !Object.hasOwn(s.terms, 'unexplainedPostedCash'),
      `${label}: surplus matches BAD and does not deduct posted Other twice`);
  }
  const vs = views(copies.shipped, harnessArgs({ held: 400 }));
  for (const start of ['2026-10-23', '2026-11-06']) {
    const v = byStart(vs, start), s = surplusOf(v);
    ok(v && v.evidenceState === 'projected' && s && s.amount === 1000 && s.projected === true && s.amount === v.balanceAfterDeductions,
      `the projected period from ${start}: surplus 1,000 = BAD, projected`, JSON.stringify(s));
  }
  // Bills, a mortgage and two card minimums in the Oct 9 – Oct 22 period:
  // hydro 90 + card-paid streaming 20 = other 110; mortgage 300; minimums
  // mbna 25 + triangle 10 = credit 35; the non-cash item is in no bill.
  // Load 445 = 110 + 300 + 35. BAD 1,400 − 445 − 400 = 555 = the surplus
  // 1,400 − 110 − 400 − 300 − 35 (no held, no beyond).
  {
    const cur = byStart(views(copies.shipped, harnessArgs({ bills: true })), '2026-10-09'), b = billsOf(cur), s = surplusOf(cur);
    ok(cur && cur.periodBillLoad === 445 && cur.balanceAfterDeductions === 555, 'bills world: the published load is 445 and BAD 555',
      JSON.stringify(cur && [cur.periodBillLoad, cur.balanceAfterDeductions]));
    ok(JSON.stringify(b) === JSON.stringify({ mortgage: 300, cardMinimums: [{ debtId: 'mbna', amount: 25 }, { debtId: 'triangle', amount: 10 }],
      other: 110, trust: 'calculated', paid: 0, paidTrust: 'calculated' }), 'its split: mortgage 300, minimums mbna 25 + triangle 10, other 110 (card-paid bill included), no non-cash item; no Bills payment posted, so paid 0',
      JSON.stringify(b));
    ok(s && s.amount === 555 && JSON.stringify(s.terms) === JSON.stringify({ income: 1400, bills: 110, household: 400, mortgage: 300, credit: 35 }),
      'its surplus is 555 = 1,400 − 110 − 400 − 300 − 35', JSON.stringify(s));
    const next = byStart(views(copies.shipped, harnessArgs({ bills: true })), '2026-11-06');
    ok(next && billsOf(next).mortgage === 300 && JSON.stringify(billsOf(next).cardMinimums) === JSON.stringify([{ debtId: 'mbna', amount: 25 }])
      && billsOf(next).other === 110 && surplusOf(next).amount === 565 && surplusOf(next).projected === true,
      'the projected Nov 6 period: mortgage 300, mbna 25, other 110 (hydro 90 + streaming 20), surplus 565, projected', JSON.stringify(next && next.stackSummary));
    const unknown = byStart(views(copies.shipped, harnessArgs({ bills: true, hydro: null })), '2026-10-09');
    ok(unknown && unknown.periodBillLoad === null && billsOf(unknown).mortgage === null && billsOf(unknown).cardMinimums === null
      && billsOf(unknown).other === null && billsOf(unknown).trust === 'unavailable' && typeof billsOf(unknown).reason === 'string'
      && surplusOf(unknown).amount === null,
      'an unknown hydro amount withholds the load, so every part and the surplus are null, unavailable, with a reason',
      JSON.stringify(unknown && unknown.stackSummary));
  }
  // The HELOC is one of the Credit line's credit lines (owner; lead ruling
  // 2026-11-19): its 50 cash minimum is Credit, beside card A's 25 + 7 summed
  // into one row. Load 82 = credit 82, other 0; surplus = BAD = 1,400 − 400 − 82 = 918.
  {
    const cur = byStart(views(copies.shipped, harnessArgs({ heloc: true })), '2026-10-09');
    ok(cur && cur.periodBillLoad === 82 && JSON.stringify(billsOf(cur)) === JSON.stringify({ mortgage: 0,
      cardMinimums: [{ debtId: 'mbna', amount: 32 }, { debtId: 'heloc', amount: 50 }], other: 0, trust: 'calculated', paid: 0, paidTrust: 'calculated' }),
      'HELOC world: credit is mbna 32 (25 + 7, one row) and heloc 50; other 0', JSON.stringify(cur && [cur.periodBillLoad, billsOf(cur)]));
    ok(surplusOf(cur) && surplusOf(cur).amount === 918 && surplusOf(cur).terms.credit === 82 && surplusOf(cur).terms.bills === 0
      && cur.balanceAfterDeductions === 918, 'its surplus is 918 = BAD, with credit 82 and bills 0', JSON.stringify(surplusOf(cur)));
  }
  // A manual card payment beyond the minimum (test/fixtures/card-coverage-aggregate-world):
  // income 1,000, the 25 card minimum (the only bill), groceries 150. The
  // minimum is credit, at its full 25, whether unpaid, pending, or paid by a
  // 60 payment (35 beyond it). BAD 1,000 − 25 − 150 − 35 = 790, and the
  // surplus takes the whole 60 too, once: 1,000 − 0 − 150 − 0 − 60 = 790. The
  // card has no purchase this period, only its 400 opening debt, so none of
  // the 60 pays anything the Budget already counted; the old 825 left the 35
  // in. With purchases, a payment that names only the card pays those first
  // and only the rest comes off (tech lead's rulings, 2026-12-22).
  {
    const Card = require('./fixtures/card-coverage-aggregate-world');
    const pay = extra => ['bills', 60, null, 'cash', Object.assign({ payee: 'MBNA M/C', category_name: 'DEBT&PAYMENTS' }, extra)];
    const run = rows => Card.run(Card.world(rows, { card: 'mbna', payDownOnly: ['mbna', 'triangle'] })).period;
    const paid = run([pay()]), s = surplusOf(paid);
    ok(paid.balanceAfterDeductions === 790 && paid.manualCardPaymentsBeyondMinimum
      && paid.manualCardPaymentsBeyondMinimum.total === 35,
      'a 60 card payment against a 25 minimum: BAD 790 with 35 beyond the minimum', JSON.stringify([paid.balanceAfterDeductions,
        paid.manualCardPaymentsBeyondMinimum && paid.manualCardPaymentsBeyondMinimum.total]));
    ok(s && s.amount === 790 && s.amount === paid.balanceAfterDeductions
      && JSON.stringify(s.terms) === JSON.stringify({ income: 1000, bills: 0, household: 150, mortgage: 0, credit: 60 }),
      'its surplus is 790 (1,000 − 0 − 150 − 0 − 60) = BAD: the 35 beyond the minimum comes off once', JSON.stringify(s));
    // [purchases on the card, Budget max(150, purchases), what of the 60 goes beyond them, surplus]
    for (const [bought, household, beyond, left] of [[40, 150, 20, 830], [60, 150, 0, 850], [100, 150, 0, 850], [200, 200, 0, 800]]) {
      const shop = run([['card', bought, '2026-09-19', 'purchase'], pay()]), after = surplusOf(shop);
      ok(after && after.amount === left && JSON.stringify(after.terms) === JSON.stringify({ income: 1000, bills: 0, household, mortgage: 0, credit: beyond }),
        `a 60 payment pays the ${bought} bought on the card first: 1,000 − ${household} − ${beyond} = ${left}`, JSON.stringify(after));
    }
    // A paid card minimum is Credit, never Bills paid: Bills paid stays 0 whether the minimum is paid, pending or unpaid.
    const minimum = JSON.stringify({ mortgage: 0, cardMinimums: [{ debtId: 'mbna', amount: 25 }], other: 0, trust: 'calculated', paid: 0, paidTrust: 'calculated' });
    const pending = run([['bills', 25, null, 'cash', { payee: 'MBNA M/C', category_name: 'DEBT&PAYMENTS', is_pending: true, status: 'pending' }]]);
    const unpaid = run([]);
    ok(paid.bills.some(row => row.id === 'mbna-minimum' && row.status === 'PAID') && [paid, pending, unpaid].every(p => JSON.stringify(billsOf(p)) === minimum)
      && surplusOf(pending).amount === 825 && surplusOf(unpaid).amount === 825,
      'the 25 minimum is credit at its full amount when paid, pending or unpaid', JSON.stringify([paid, pending, unpaid].map(billsOf)));
  }
  const withheld = views(copies.shipped, harnessArgs({}, { incomeOverrides: { payroll: 'not a number' } })).filter(v => v.timelineRole !== 'past');
  ok(withheld.length >= 3 && withheld.every(v => v.incomeTotal === null && surplusOf(v).amount === null && surplusOf(v).terms === null
    && surplusOf(v).trust === 'unavailable' && typeof surplusOf(v).reason === 'string' && billsOf(v).other === 0),
    'an unusable income override withholds income, so every period\'s surplus is null, unavailable, with a reason (its bills split stays)',
    JSON.stringify(withheld.map(v => surplusOf(v).amount)));
}

console.log('2. The split, called directly');
{
  const S = copies.exposed.__stack;
  const plan = { obligations: OBLIGATIONS };
  const rows = [
    { id: 'tdfees', kind: 'bill', planned: 5, amount: 5, scheduledFeeAllowance: { periodCost: 8 } },
    { id: 'inv-card-a', kind: 'obligation', planned: 25, amount: 25, status: 'PAID', actual: 25, remaining: 0 },
    { id: 'inv-mortgage', kind: 'obligation', planned: 300, amount: 300 },
    { id: 'inv-mortgage', kind: 'bill', planned: 40, amount: 40 },
    { id: 'inv-card-b', kind: 'obligation', planned: 10, amount: 10, needsDate: true },
  ];
  const parts = S.periodAssignedBillParts(rows, null, plan, 373);
  const { rows: placed, ...split } = parts;
  ok(JSON.stringify(split) === JSON.stringify({ mortgage: 300, cardMinimums: [{ debtId: 'mbna', amount: 25 }], other: 48 }),
    'a fee allowance (its 8 period cost) and a bill sharing an obligation id stay in other; a paid minimum keeps 25; an undated row is in no part',
    JSON.stringify(parts));
  // Each counted row's place and the cents it adds (publishStackBillParts reads this): the undated
  // minimum is in no part; the other rows' cents add up to other (8 + 40 = 48).
  ok(JSON.stringify(placed && placed.map(m => [m.row.id, m.row.kind, m.part, m.debtId, m.cents])) === JSON.stringify([
    ['tdfees', 'bill', 'other', null, 800], ['inv-card-a', 'obligation', 'cardMinimum', 'mbna', 2500],
    ['inv-mortgage', 'obligation', 'mortgage', null, 30000], ['inv-mortgage', 'bill', 'other', null, 4000]]),
  'each counted row is placed once, with the cents it adds; the undated row is in no part', JSON.stringify(placed));
  ok(S.periodAssignedBillParts(rows, null, plan, null) === null, 'no total, no split');
  const view = { periodBillLoad: 373, periodBillLoadTrust: 'estimated' };
  S.periodBillLoadPartsByPeriod.set(view, parts);
  ok(S.stackBills(view).other === 48 && S.stackBills(view).trust === 'estimated', 'the publication carries the split with the bill total\'s trust');
  view.periodBillLoad = null;
  ok(S.stackBills(view).other === null, 'a total withheld after the waterfall withholds its split');
  view.periodBillLoad = 374;
  ok(S.stackBills(view).other === null, 'a split that no longer sums to its total to the cent is withheld');
  view.periodBillLoad = 373; view.operatingPlanUnavailable = true;
  ok(S.stackBills(view).other === null, 'an unavailable operating plan withholds the split');
  ok(S.stackBills({ periodBillLoad: 373 }).other === null, 'a period copy with no recorded split publishes none');
}

// 3. The invented figures evaluations (as shipped, and with the invented
// mortgage and card minimums added) and the 753-transaction world.
const corpus = [];
for (const input of Snap.loadInventedInputs()) {
  for (const shift of [0, 3, 7, 14, 30]) {
    corpus.push(F => {
      const data = structuredClone(input.doc.data);
      return [data.plan, F.addDays(data.meta.asOf, shift),
        Snap.pageOptions(data, input.doc.periods == null ? null : structuredClone(input.doc.periods))];
    });
  }
  corpus.push(F => {
    const data = structuredClone(input.doc.data);
    data.plan.obligations = (data.plan.obligations || []).concat(structuredClone(OBLIGATIONS));
    return [data.plan, data.meta.asOf, Snap.pageOptions(data, input.doc.periods == null ? null : structuredClone(input.doc.periods))];
  });
}
for (const spec of [{ bills: true, held: 400 }, { held: 400 }, { held: 400, item: true }, { heloc: true }]) corpus.push(harnessArgs(spec));
{
  const w = H.baseWorld();
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  for (let i = 0; i < 753; i++) {
    const d = H.lm({ date: '2026-' + (i % 2 ? '10' : '09') + '-' + String(1 + (i % 28)).padStart(2, '0'),
      amount: 5 + (i % 37), category: i % 3 ? 'Groceries' : 'Restaurants', account: 'chequing-a', payee: 'Invented merchant ' + (i % 50) });
    if (d.date <= w.asOf) w.transactions.push(d);
  }
  const { data, packet, error } = H.dataOf(w);
  if (error) throw error;
  corpus.push(() => [structuredClone(data.plan), w.asOf, { debts: structuredClone(data.debts), currentPeriodActuals: structuredClone(packet) }]);
}
const finite = v => typeof v === 'number' && Number.isFinite(v);
const cents = v => Math.round(v * 100);
// An estimate that is exactly its own published parts, each part the figure published for it.
function equalsOwnParts(s, v, b) {
  const t = s.terms || {}, parts = ['income', 'bills', 'household', 'mortgage', 'credit'];
  const known = parts.every(key => finite(t[key])) && Object.keys(t).every(key => parts.includes(key));
  return known && s.trust === 'estimated' && !!b && t.bills === b.other && t.mortgage === b.mortgage && t.household === v.budgetHold
    && cents(s.amount) === cents(t.income) - cents(t.bills) - cents(t.household) - cents(t.mortgage) - cents(t.credit);
}
function audit(F) {
  const r = { periods: 0, known: 0, withheld: 0, identity: 0, identityFail: 0, nullRule: 0, trustFail: 0, projectedFail: 0, heldOrBeyond: 0,
    besideBlank: 0, besideBlankFail: 0, overduePay: 0, overduePayFail: 0, cardHold: 0, cardHoldFail: 0, split: 0, splitFail: 0, splitNullRule: 0, withMortgage: 0, withMinimums: 0, termsFail: 0 };
  for (const args of corpus) {
    const rec = F.recommend(...args(F));
    for (const v of rec.payPeriodViews || []) {
      r.periods++;
      const s = surplusOf(v), b = billsOf(v);
      if (!b || (b.other === null) === finite(v.periodBillLoad)) r.splitNullRule++;
      if (b && b.other !== null) {
        r.split++;
        if (b.mortgage > 0) r.withMortgage++;
        if (b.cardMinimums.length) r.withMinimums++;
        const sum = cents(b.mortgage) + cents(b.other) + b.cardMinimums.reduce((t, c) => t + cents(c.amount), 0);
        if (sum !== cents(v.periodBillLoad) || b.trust !== (v.periodBillLoadTrust || 'calculated')
          || b.cardMinimums.some(c => !(c.amount > 0) || typeof c.debtId !== 'string')) r.splitFail++;
      }
      // #1980: an unmatched card purchase holds every non-lookback view, so no surplus is published beside it.
      const termsKnown = !unreceivedOverdueStackPayroll(v) && (rec.cardCoverageUnavailable !== true || v.role === 'lookback')
        && finite(v.incomeTotal) && finite(v.periodBillLoad) && finite(v.budgetHold) && finite(v.balanceAfterDeductions);
      const progress = v.budgetProgress;
      const needsCloseEvidence = v.timelineRole === 'past' && !v.capturedClose;
      const coveredClose = progress?.source === 'Forecast.budgetPeriodProgress'
        && progress.start === v.start && progress.end === v.end
        && [
          [progress.income.actual, v.incomeTotal],
          [progress.bills.actual, v.periodBillLoad],
          [progress.household.actual, v.budgetHold],
        ].every(([actual, total]) => actual.completeness === 'complete' && finite(actual.amount)
          && ['calculated', 'estimated'].includes(actual.trust) && cents(actual.amount) === cents(total));
      const publishable = termsKnown && (!needsCloseEvidence || coveredClose);
      // Beside a blank Balance After Deductions the current period may show an estimated surplus, if it is exactly its own published
      // parts (tech lead's rulings, 2026-12-22). Any other figure there is a failure.
      if (s && s.amount !== null && v.role === 'active' && v.timelineRole === 'current' && v.balanceAfterDeductions === null) {
        if (equalsOwnParts(s, v, b)) r.besideBlank++;
        else r.besideBlankFail++;
        r.known++;
        continue;
      }
      // Pay two or more days late counts as 0 until it is received, so the surplus may read lower than Balance After Deductions,
      // never higher. A card purchase that cannot be matched: the estimate stands, equal to Balance After Deductions. Both must be
      // exactly their own parts (tech lead's rulings, 2026-12-22).
      if (s && s.amount !== null && unreceivedOverdueStackPayroll(v)) {
        const late = (v.income || []).filter(row => row && row.incomeClass === 'dale' && row.depositStatus === 'to-confirm' && row.actual == null)
          .reduce((sum, row) => sum + cents(row.amount), 0);
        r.known++;
        if (equalsOwnParts(s, v, b) && late > 0 && cents(s.terms.income) === cents(v.incomeTotal) - late
          && s.amount <= v.balanceAfterDeductions) r.overduePay++; else r.overduePayFail++;
        continue;
      }
      if (s && s.amount !== null && rec.cardCoverageUnavailable === true && v.role !== 'lookback') {
        r.known++;
        if (equalsOwnParts(s, v, b) && cents(s.amount) === cents(v.balanceAfterDeductions)) r.cardHold++; else r.cardHoldFail++;
        continue;
      }
      if (!s || (s.amount === null) === publishable) r.nullRule++;
      if (s && s.projected !== (v.evidenceState === 'projected')) r.projectedFail++;
      if (!s || s.amount === null) { r.withheld++; continue; }
      r.known++;
      // Desk ruling (E) (#1573): where Forecast publishes the Credit breakdown (a current or upcoming view), Credit is the
      // targets' deduction, its rows summing to it; otherwise (a completed view, no card evidence) the minimums, as before.
      const breakdown = v.stackSummary && v.stackSummary.creditBreakdown;
      const creditCents = breakdown ? cents(breakdown.total) : b.cardMinimums.reduce((t, c) => t + cents(c.amount), 0);
      // OD-033: the dropdown rows are display only (each card's Still to pay back) and need not add up to the Credit term;
      // the total is the term. The rows' own proof is proveStackCredit (forecast-authorized-additions.js), per line.
      if (s.terms.bills !== b.other || s.terms.mortgage !== b.mortgage || cents(s.terms.credit) !== creditCents) r.termsFail++;
      const held = (v.heldOutflowsToConfirm && finite(v.heldOutflowsToConfirm.total)) ? v.heldOutflowsToConfirm.total : 0;
      const beyond = (v.manualCardPaymentsBeyondMinimum && finite(v.manualCardPaymentsBeyondMinimum.total)) ? v.manualCardPaymentsBeyondMinimum.total : 0;
      if (held || beyond) r.heldOrBeyond++;
      if (Math.abs(s.amount - (v.balanceAfterDeductions + held + beyond)) <= 0.005) r.identity++; else r.identityFail++;
      if (s.trust !== (v.balanceAfterDeductionsTrust || 'calculated')) r.trustFail++;
    }
  }
  return r;
}
console.log('3. Every period of the corpus');
const shippedAudit = audit(copies.shipped);
ok(shippedAudit.split > 100 && shippedAudit.withMortgage > 20 && shippedAudit.withMinimums > 20 && shippedAudit.splitFail === 0,
  `the split sums to the load to the cent with its trust on all ${shippedAudit.split} split periods (${shippedAudit.withMortgage} with a mortgage, ${shippedAudit.withMinimums} with minimums)`,
  JSON.stringify(shippedAudit));
ok(shippedAudit.splitNullRule === 0, 'the split is null exactly when the load is', String(shippedAudit.splitNullRule));
ok(shippedAudit.periods > 100 && shippedAudit.known > 100 && shippedAudit.identityFail === 0 && shippedAudit.heldOrBeyond > 0,
  `surplus = BAD + other held outflows + beyond on all ${shippedAudit.known} published periods`, JSON.stringify(shippedAudit));
ok(shippedAudit.besideBlank > 0 && shippedAudit.besideBlankFail === 0,
  `an estimated surplus beside a blank Balance After Deductions equals its own parts (${shippedAudit.besideBlank})`, String(shippedAudit.besideBlankFail));
ok(shippedAudit.overduePay > 0 && shippedAudit.overduePayFail === 0,
  `pay two days late and not received: the surplus leaves that pay out, equals its own parts and never reads high (${shippedAudit.overduePay})`, String(shippedAudit.overduePayFail));
ok(shippedAudit.cardHold > 0 && shippedAudit.cardHoldFail === 0,
  `an unmatched card purchase: the estimated surplus equals its own parts and Balance After Deductions (${shippedAudit.cardHold})`, String(shippedAudit.cardHoldFail));
ok(shippedAudit.termsFail === 0, 'the surplus\'s bills, mortgage and credit terms are the published split', String(shippedAudit.termsFail));
ok(shippedAudit.nullRule === 0, 'surplus requires its Stack terms and, for an uncaptured past period, matching complete actuals',
  String(shippedAudit.nullRule));
ok(shippedAudit.trustFail === 0 && shippedAudit.projectedFail === 0, 'its trust is BAD\'s and projected follows the period\'s evidence state',
  JSON.stringify({ trust: shippedAudit.trustFail, projected: shippedAudit.projectedFail }));

console.log('4. Every existing field is byte-equal');
{
  // stackSummary, and the per-row split marks publishStackSummary sets beside it (publishStackBillParts).
  const strip = advice => { for (const v of advice.payPeriodViews || []) { delete v.stackSummary;
    for (const b of v.bills || []) for (const k of ['stackBillPart', 'stackBillAmount', 'stackBillDebtId', 'stackBillPaymentEvidence', 'stackBillAmountTrust', 'stackBillPaid']) delete b[k]; }
  return JSON.stringify(advice); };
  let same = 0, total = 0;
  const all = corpus.concat([harnessArgs({}), harnessArgs({ held: 400 }), harnessArgs({ item: true }), harnessArgs({ bills: true, hydro: null }),
    harnessArgs({}, { incomeOverrides: { payroll: 'not a number' } })]);
  for (const args of all) {
    total++;
    const a = strip(copies.shipped.recommend(...args(copies.shipped)));
    const b = JSON.stringify(copies.without.recommend(...args(copies.without)));
    if (a === b) same++;
  }
  ok(same === total, `the advice without stackSummary is byte-equal to the incumbent on all ${total} cases`, `${same} of ${total}`);
}

console.log('5. Mutants are caught');
const hand = (F, spec, extra) => byStart(views(F, harnessArgs(spec, extra)), '2026-10-09');
ok(surplusOf(hand(copies.subtractsHeld, { held: 400 })).amount === 600, 'subtracting the posted held debit twice is caught (600 instead of 1,000)');
ok(surplusOf(hand(copies.twoPots, { held: 400 })).amount === 600, 'a second pot beside the budgeted one is caught (600 instead of 1,000)');
ok(surplusOf(hand(copies.noCredit, { bills: true })).amount === 590, 'dropping the credit term is caught (the bills world reads 590)');
ok(surplusOf(hand(copies.noMortgageTerm, { bills: true })).amount === 855, 'dropping the mortgage term is caught (the bills world reads 855)');
ok(billsOf(hand(copies.mortgageInOther, { bills: true })).mortgage !== 300, 'a mortgage counted in other is caught');
ok(billsOf(hand(copies.minimumsInOther, { bills: true })).cardMinimums.length === 0
  && billsOf(hand(copies.minimumsInOther, { bills: true })).other === 145, 'card minimums counted in other are caught (the bills world reads other 145)');
ok(billsOf(hand(copies.helocInOther, { heloc: true })).other === 50 && billsOf(hand(copies.shipped, { heloc: true })).other === 0,
  'a HELOC minimum left in other is caught (the HELOC world reads other 50)');
ok(billsOf(hand(copies.otherIsTotal, { bills: true })).other === null, 'an other part that double-counts fails the sum and is withheld, never published');
ok(surplusOf(hand(copies.ignoresWithheld, {}, { incomeOverrides: { payroll: 'not a number' } })).amount !== null,
  'ignoring a withheld term is caught (a figure is published without income)');
{
  const unsupported = H.baseWorld();
  const { data } = H.dataOf(unsupported);
  const results = [copies.shipped, copies.ignoresHistory].map(F =>
    F.recommend(data.plan, data.meta.asOf, F.budgetRecommendInputs(data, {})).payPeriodViews
      .find(view => view.timelineRole === 'past' && finite(view.incomeTotal)));
  ok(results[0]?.stackSummary.surplus.amount === null && finite(results[1]?.stackSummary.surplus.amount),
    'ignoring historical qualification publishes an unproved closing surplus');
}
{
  const a = audit(copies.fixedTrust);
  ok(a.trustFail > shippedAudit.trustFail, 'a fixed calculated trust is caught where BAD is estimated or unavailable', String(a.trustFail));
  const p = audit(copies.projectedFromRole);
  ok(p.projectedFail > shippedAudit.projectedFail, 'projected read from the timeline role is caught (the next period is projected too)', String(p.projectedFail));
}

async function unexplainedCashProof() {
  const F = copies.shipped;
  const transfer = H.lm({ id: 530101, date: '2026-10-12', amount: 27.75, category: 'Transfer',
    account: 'chequing-a', payee: 'Invented transfer', originalName: 'SEND E-TFR INVENTED' });
  const withdrawal = H.lm({ id: 530102, date: '2026-10-13', amount: 19.25, category: 'Transfer',
    account: 'chequing-a', payee: 'Invented withdrawal', originalName: 'ATM W/D INVENTED' });
  const unproved = H.lm({ id: 530104, date: '2026-10-12', amount: 37, category: 'Transfer',
    account: 'chequing-a', payee: 'Invented bank debit' });
  const mortgage = H.lm({ date: '2026-10-12', amount: 1050, category: MORTGAGE,
    account: 'chequing-a', payee: 'Invented lender' });
  const reversedIncome = H.lm({ date: '2026-10-13', amount: 65, category: 'Payroll',
    account: 'chequing-a', payee: 'Invented returned deposit' });
  const pendingUnproved = { ...unproved, id: 530105, is_pending: true, status: 'pending' };
  // One pot (Amendment 3.7): 1,400 − max(400 budgeted, all spent). Posted cash of no known purpose is spent in Other, inside the
  // pot until the pot is used up; only what is past 400 lowers the surplus. Each shape is proved inside the pot and past it.
  const past = row => ({ ...row, amount: '427.75' });
  for (const [label, rows, bankDebit, expected, unexplained, badExpected = expected] of [
    ['no debit', [], 0, 1000, null],
    ['posted e-transfer', [transfer], 27.75, 1000, 27.75],
    ['posted e-transfer past the pot', [past(transfer)], 427.75, 972.25, 427.75],
    ['posted withdrawal', [withdrawal], 19.25, 1000, 19.25],
    ['posted withdrawal past the pot', [past(withdrawal)], 427.75, 972.25, 427.75],
    ['both posted', [transfer, withdrawal], 47, 1000, 47],
    ['both posted past the pot', [past(transfer), withdrawal], 447, 953, 447],
    ['generic unproved transfer still pending', [pendingUnproved], 0, 1000, null],
    ['generic unproved transfer posted', [unproved], 37, 1000, 37],
    ['generic unproved transfer posted past the pot', [past(unproved)], 427.75, 972.25, 427.75],
    ['posted mortgage debit with no matching bill', [mortgage], 1050, 350, 1050],
    // RED, KNOWN: 935 is right, a returned pay deposit undoes income (tech lead's rulings, 2026-12-22); the page says 1,000. Cured after the switch.
    ['returned income with no spending row', [reversedIncome], 65, 935, 65],
    ['pending mortgage debit with no matching bill', [{ ...mortgage, is_pending: true, status: 'pending' }],
      0, 1000, null, -50],
    ['generic unproved transfer replaces pending', [pendingUnproved,
      { ...unproved, pending_transaction_id: pendingUnproved.id }], 37, 1000, 37],
    ['generic unproved transfer replaces pending past the pot', [past(pendingUnproved),
      { ...past(unproved), pending_transaction_id: pendingUnproved.id }], 427.75, 972.25, 427.75],
    ['generic and bank-identified posted debits', [unproved, transfer], 64.75, 1000, 64.75],
    ['generic and bank-identified posted debits past the pot', [unproved, past(transfer)], 464.75, 935.25, 464.75],
    ['pending only', [{ ...transfer, is_pending: true, status: 'pending' }], 0, 1000, null],
    ['pending and posted replacement', [
      { ...transfer, id: 530100, is_pending: true, status: 'pending' },
      { ...transfer, pending_transaction_id: 530100 },
    ], 27.75, 1000, 27.75],
    ['pending and posted replacement past the pot', [
      { ...past(transfer), id: 530100, is_pending: true, status: 'pending' },
      { ...past(transfer), pending_transaction_id: 530100 },
    ], 427.75, 972.25, 427.75],
    ['e-transfer explained as groceries', [{ ...transfer, category_id: 101, notes: 'item: invented groceries' }, withdrawal],
      47, 1000, 19.25],
    ['e-transfer explained as groceries, past the pot', [{ ...past(transfer), category_id: 101, notes: 'item: invented groceries' }, withdrawal],
      447, 953, 19.25],
  ]) {
    const w = world();
    w.accounts.find(row => row.id === 'chequing-a').value -= bankDebit;
    w.transactions.push(...rows);
    const { data, error } = H.dataOf(w);
    if (error) throw error;
    const page = await loadStackPage({ data, Forecast: F });
    const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
    ok(page.status() === 'rendered' && view.stackSummary.surplus.amount === expected
      && (view.householdBudget.find(r => r.id === 'other-spending')?.spent ?? 0) === (unexplained ?? 0)
      && !Object.hasOwn(view.stackSummary.surplus.terms, 'unexplainedPostedCash'),
    `${label}: Stack publishes the independent ledger result`, JSON.stringify(view.stackSummary.surplus));
    const stackText = /data-source="stackSummary\.surplus\.amount">([^<]+)</.exec(page.blockHtml('waterfall'))?.[1];
    const shownAmount = text => Number(text?.replace(/−/g, '-').replace(/[^\d.-]/g, ''));
    ok(shownAmount(stackText) === expected, `${label}: the Stack row renders the published result to the cent`, stackText);
    ok(view.balanceAfterDeductions === badExpected,
      `${label}: Balance After Deductions stays at its existing independent amount`, String(view.balanceAfterDeductions));
    if (label.startsWith('e-transfer explained as groceries')) {
      const groceries = view.householdBudget.find(row => row.id === 'groceries');
      ok(groceries.spent === (label.endsWith('past the pot') ? 427.75 : 27.75) && groceries.recon.length === 1, 'the explained debit is counted once by Groceries');
    }
  }

  for (const [state, receiptDate, pending, weeklyCredit] of [
    ['posted', '2026-10-12', false, 31], ['pending', '2026-10-12', true, 0], ['late', '2026-10-15', false, 0],
  ]) {
    const movement = (date, ref, amount, account, direction) => H.lm({ date, amount, account, category: 'Transfer',
      originalName: `${ref} TFR-${direction} ${direction === 'TO' ? 'WEEKLY-5274' : 'BILLS-1063'}` });
    const w = world();
    w.accounts.find(row => row.id === 'chequing-a').value -= 23 + 31 + 427.75;
    w.accounts.find(row => row.id === 'chequing-b').value += 23 + weeklyCredit;
    w.transactions.push(past(transfer), movement('2026-10-08', 'AA101', 23, 'chequing-a', 'TO'),
      movement('2026-10-08', 'AA101', -23, 'chequing-b', 'FR'),
      movement('2026-10-12', 'AA102', 31, 'chequing-a', 'TO'),
      { ...movement(receiptDate, 'AA102', -31, 'chequing-b', 'FR'), is_pending: pending,
        status: pending ? 'pending' : 'cleared' });
    const { data, error } = H.dataOf(w);
    if (error) throw error;
    const page = await loadStackPage({ data, Forecast: F });
    const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
    ok(view.stackSummary.surplus.amount === 972.25 && view.balanceAfterDeductions === 972.25
      && view.stackSummary.surplus.terms.household === 427.75,
    `${state} own-account receipt: only the external e-transfer is deducted`, JSON.stringify(view.stackSummary.surplus));
  }

  const cardWorld = world();
  cardWorld.obligations = [structuredClone(OBLIGATIONS.find(row => row.debtId === 'mbna'))];
  cardWorld.accounts.find(row => row.id === 'chequing-a').value -= 25 + 427.75;
  cardWorld.transactions.push(past(transfer), { ...transfer, id: 530103, amount: '25.00',
    original_name: 'SEND E-TFR CARD', notes: 'card payment: MBNA' });
  const observed = H.dataOf(cardWorld);
  if (observed.error) throw observed.error;
  const current = data => F.recommend(data.plan, cardWorld.asOf, F.budgetRecommendInputs(data, {}))
    .payPeriodViews.find(row => row.role === 'active');
  const owned = current(observed.data);
  // Payroll 1,400 minus the one 25 minimum and the 427.75 spent, which is past the 400 budgeted: 947.25.
  ok(owned.stackSummary.surplus.amount === 947.25 && owned.stackSummary.surplus.terms.credit === 25
    && owned.stackSummary.surplus.terms.household === 427.75,
  'a card-named e-transfer stays in the existing Credit deduction', JSON.stringify(owned.stackSummary.surplus));
  const unreadable = structuredClone(observed.data);
  unreadable.liveOverlay.currentPeriodActuals.cardMinimumOwnership = 'unavailable';
  const unavailable = current(unreadable);
  ok(unavailable.balanceAfterDeductions === null, 'unreadable ownership still withholds Balance After Deductions');
  // The Surplus may read low, never high (Amendment 3.3), and never surer than estimated.
  const unread = unavailable.stackSummary.surplus;
  ok(Number.isFinite(unread.amount) && unread.amount <= owned.stackSummary.surplus.amount && unread.trust === 'estimated',
    'unreadable ownership never raises the surplus', JSON.stringify(unread));
  // RED, KNOWN (low by 400, never high; cured after the switch): 947.25 by hand (one pot, Amendment 3.7), the same as with readable ownership. The page adds the
  // 427.75 beside the 400 pot, not inside it, and reads 547.25 (public/forecast-page-publication.js: budget.reserve + unexplainedCents).
  ok(unread.amount === 947.25, 'unreadable ownership counts the posted cash inside the one pot: 947.25', String(unread.amount));
}

unexplainedCashProof().then(() => {
  console.log(failures ? `\n${failures} of ${checks} FAILED` : `\nAll ${checks} stack surplus checks passed`);
  process.exitCode = failures ? 1 : 0;
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
