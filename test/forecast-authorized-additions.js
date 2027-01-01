'use strict';
// Forecast fields an exact-main (frozen engine) comparison cannot see,
// because main predates them. Each is PROVED in its empty state on the
// invented input first, then removed from the current-engine side, so the
// comparison still covers every other field. A comparison input that
// carries saved closes would fail the proof loudly instead of hiding a move.
//
//   categorySpendingTrends (Forecast.categorySpendingTrends, #1384): with no
//   qualifying saved close, no trend is published.
//   stackSummary (Stack Wallet, every pay period, set last by publishStackSummary):
//   income (A1) proves its three lines sum to the period's incomeTotal to the
//   cent and its total copies incomeTotal / incomeTrust, or that every line is
//   null and unavailable when incomeTotal is withheld. A later key (A6
//   cards) adds its own proof here before it is stripped.
//     bills (A2): the bill total split into mortgage, card minimums and
//     other, proved to sum to the period's periodBillLoad, or every part
//     null and unavailable;
//     surplus (A2): income − other bills − household − mortgage − credit −
//     item spending, proved against its own terms and the bills split here,
//     and on unmodified output to equal Balance After Deductions plus its
//     held outflows and card payments beyond the minimum;
//     savings (A5): each goal's planned amount beside what moved, proved by
//     proveStackSavings below.
//     credit and creditBreakdown (desk ruling (E), #1573): the view's card-target publication
//     and the waterfall's Credit rows, proved by proveStackCredit below.
//   reconMatchesSpent (budget rows): whether a row's listed transactions
//   reconcile to its Spent to the cent, proved by withoutReconMatchesSpent.
//     cashAssessment: the period's cash status (covered, temporary shortfall, shortfall or unknown), kept apart from the plan
//     (Amendment 3.1-2: a Bills cash shortfall changes cash status only; supported Budget deductions, Credit paid
//     back / spent and projected Surplus stay), proved by proveCashAssessment below.
//   billHistory (Stack Wallet bill sheet): each bill's past and current
//   occurrences, proved against the published bill rows by proveBillHistory.
//   stackBillPart / stackBillAmount / stackBillDebtId (Stack Wallet bill
//   cards): each counted bill row's place in its period's bills split, proved
//   by proveStackBillParts: the marked rows of each part add up, in cents,
//   to that part of the published split; a withheld split marks no row.
//   paidState (Stack Wallet A3, Forecast.billPaidState): each published bill
//   row's Paid / Not paid word. Presentation only; proved one of its three
//   words, then removed wherever a published row carries it.
const assert = require('node:assert/strict');

const finite = v => typeof v === 'number' && Number.isFinite(v);
// The comparisons that call this may already have normalised a period's
// other figures (restored a frozen engine's numbers), so the proof here is
// the surplus's own: its amount is exactly its published terms, its trust a
// published value, and a withheld surplus lists no terms. The identity with
// the period's published Balance After Deductions (surplus = BAD + held +
// beyond the minimum) is proved on unmodified output in
// test/test-stack-summary-surplus.js.
const cents = v => Math.round(v * 100);
function proveStackBills(view, bills) {
  assert.ok(bills && typeof bills === 'object', 'authorized addition: stackSummary.bills is published');
  if (bills.other === null) {
    assert.ok(bills.mortgage === null && bills.cardMinimums === null && bills.trust === 'unavailable' && typeof bills.reason === 'string',
      'authorized addition: a withheld bills split is null throughout, unavailable, with a reason');
    return;
  }
  assert.ok(finite(bills.mortgage) && finite(bills.other) && Array.isArray(bills.cardMinimums)
    && bills.cardMinimums.every(card => card && typeof card.debtId === 'string' && finite(card.amount)),
    'authorized addition: a published bills split lists its parts');
  assert.ok(['calculated', 'estimated'].includes(bills.trust), 'authorized addition: a published bills split is calculated or estimated');
}
const STACK_BILL_MARKS = ['stackBillPart', 'stackBillAmount', 'stackBillDebtId', 'stackBillPaymentEvidence', 'stackBillAmountTrust', 'stackBillPaid'];
const STACK_BILL_PARTS = new Set(['mortgage', 'cardMinimum', 'other']);
const STACK_BILL_EVIDENCE = new Set(['posted-equal', 'posted-differs', 'posted-verified', 'pending', 'none']);
// The evidence the page's paid check shows (Forecast stackBillPaidEvidence).
const STACK_BILL_PAID_EVIDENCE = new Set(['posted-equal', 'posted-verified']);
function proveStackBillParts(view, bills) {
  const rows = Array.isArray(view.bills) ? view.bills : [];
  const marked = rows.filter(row => row && STACK_BILL_MARKS.some(key => Object.hasOwn(row, key)));
  if (bills.other === null) assert.equal(marked.length, 0, 'authorized addition: a withheld bills split marks no bill row');
  for (const row of marked) {
    assert.ok(STACK_BILL_PARTS.has(row.stackBillPart) && finite(row.stackBillAmount), 'authorized addition: a marked bill row names its part and amount');
    assert.equal(Object.hasOwn(row, 'stackBillDebtId'), row.stackBillPart === 'cardMinimum', 'authorized addition: only a card minimum names its line');
    assert.ok(STACK_BILL_EVIDENCE.has(row.stackBillPaymentEvidence), 'authorized addition: a marked row names its payment evidence');
    if (['posted-equal', 'posted-differs', 'posted-verified'].includes(row.stackBillPaymentEvidence)) {
      assert.equal(row.displayAmountBasis, 'posted-actual', 'authorized addition: posted evidence only on a posted payment');
      const plan = row.planned != null && Number.isFinite(Number(row.planned)) ? Number(row.planned) : Number(row.amount);
      const posted = cents(Math.abs(row.actual));
      const verified = row.billPaymentVerified === true;
      // Grok Bot's "bill verified" note: verified exactly where the row carries the stamp and the posted payment is
      // the counted amount; otherwise posted-equal exactly where it is both the planned and the counted amount.
      assert.equal(verified && posted === cents(row.stackBillAmount), row.stackBillPaymentEvidence === 'posted-verified',
        'authorized addition: posted-verified exactly where a verified posted payment is the counted amount');
      assert.equal(!verified && posted === cents(row.stackBillAmount) && posted === cents(Math.abs(plan)), row.stackBillPaymentEvidence === 'posted-equal',
        'authorized addition: posted-equal exactly where an unverified posted payment is both the planned and the counted amount');
    }
    assert.ok(!Object.hasOwn(row, 'billPaymentVerified') || (row.billPaymentVerified === true && row.displayAmountBasis === 'posted-actual'),
      'authorized addition: only a posted payment carries the verified stamp');
    if (Object.hasOwn(row, 'stackBillAmountTrust')) assert.ok(['calculated', 'estimated', 'unknown'].includes(row.stackBillAmountTrust), 'authorized addition: a marked amount\'s trust is a trust word');
  }
  if (marked.length) {
    const sum = list => list.reduce((total, row) => total + cents(row.stackBillAmount), 0);
    assert.equal(sum(marked.filter(row => row.stackBillPart === 'other')), cents(bills.other), 'authorized addition: the other rows add up to bills.other');
    assert.equal(sum(marked.filter(row => row.stackBillPart === 'mortgage')), cents(bills.mortgage), 'authorized addition: the mortgage rows add up to bills.mortgage');
    const lines = new Map(bills.cardMinimums.map(card => [card.debtId, cents(card.amount)]));
    const byLine = new Map();
    for (const row of marked.filter(r => r.stackBillPart === 'cardMinimum')) byLine.set(row.stackBillDebtId, (byLine.get(row.stackBillDebtId) || 0) + cents(row.stackBillAmount));
    assert.deepEqual([...byLine].sort(), [...lines].sort(), 'authorized addition: each line\'s minimum rows add up to its cardMinimums amount');
  }
  // stackSummary.bills.paid (Dale, 2026-11-20 "bills needs the paid/owed"): the
  // Bills part's checked rows (stackBillPaid, from the payment evidence),
  // summed in cents; 0 and calculated with none checked; withheld (null,
  // unavailable, a reason) when the split or a paid row's trust is unpublished.
  for (const row of marked) assert.equal(row.stackBillPaid, STACK_BILL_PAID_EVIDENCE.has(row.stackBillPaymentEvidence),
    'authorized addition: a row is checked paid exactly where its payment evidence confirms it');
  const paidRows = marked.filter(row => row.stackBillPart === 'other' && row.stackBillPaid);
  // Paid needs the period's ledger read: outside a later period, Budget's own actuals gate must be complete.
  const progress = view.budgetProgress;
  if (!(progress && (progress.role === 'future' || (progress.coverage && progress.coverage.complete === true)))) {
    assert.equal(bills.paid, null, 'authorized addition: Bills paid is withheld where the period\'s posted evidence is not complete');
  }
  if (bills.paid === null) {
    assert.ok(bills.paidTrust === 'unavailable' && typeof bills.paidReason === 'string', 'authorized addition: a withheld Bills paid is unavailable, with a reason');
  } else {
    assert.equal(cents(bills.paid), paidRows.reduce((total, row) => total + cents(row.stackBillAmount), 0),
      'authorized addition: Bills paid is the sum of the checked Bills rows');
    const rank = { calculated: 0, estimated: 1 };
    assert.equal(bills.paidTrust, paidRows.length
      ? paidRows.reduce((worst, row) => rank[row.stackBillAmountTrust] > rank[worst] ? row.stackBillAmountTrust : worst, 'calculated')
      : bills.trust,
      'authorized addition: Bills paid carries the weakest trust of its rows (the split\'s own trust with none)');
  }
  for (const row of marked) for (const key of STACK_BILL_MARKS) delete row[key];
}
function unreceivedOverdueStackPayroll(view) {
  return view.timelineRole === 'current' && (view.income || []).some(row => row
    && row.incomeClass === 'dale' && row.settlement === 'relied-upon'
    && row.depositStatus === 'to-confirm' && row.businessDaysLate >= 2 && row.actual == null);
}

function exactHistoricalStackActuals(view, totals) {
  const proof = view.budgetProgress;
  return proof?.source === 'Forecast.budgetPeriodProgress' && proof.start === view.start && proof.end === view.end
    && Object.entries(totals).every(([part, expected]) => {
      const actual = proof[part]?.actual;
      return actual?.completeness === 'complete' && ['calculated', 'estimated'].includes(actual.trust)
        && finite(actual.amount) && cents(actual.amount) === expected;
    });
}

function historicalStackSurplusExpected(view, prior) {
  if (!(view.timelineRole === 'past' || view.lookback === true) || view.capturedClose || !prior?.terms) return prior;
  const { income, bills, mortgage, credit, household, savingsItemSpending } = prior.terms;
  if (exactHistoricalStackActuals(view, { income: cents(income), bills: cents(bills) + cents(mortgage) + cents(credit),
    household: cents(household) })) return prior;
  return { amount: null, terms: null, trust: 'unavailable', projected: prior.projected,
    reason: 'Surplus after deductions is unavailable: a term it sums (income, a bills part or the Household budget) is withheld for this period.',
    deductions: { credit, ...(savingsItemSpending > 0 ? { savingsItemSpending, savingsItemSpendingTrust: prior.trust } : {}) } };
}

// The basis a kept term needs (the publication's own known-terms test, restated): a finite period income, Household hold, bills
// split and Balance After Deductions, a published terms record, a usable plan, and a nonnegative held-cash subtotal. A term
// whose source is unavailable is never kept, so null cannot pass as a fabricated 0 (cents(null) equals cents(0)).
function cardHoldTermsSupported(view, bills) {
  const breakdown = view.stackSummary && view.stackSummary.creditBreakdown;
  const held = view.heldOutflowsToConfirm?.unexplainedPostedCash ?? 0;
  return finite(view.incomeTotal) && finite(view.budgetHold) && !!bills && finite(bills.other) && finite(bills.mortgage)
    && Array.isArray(bills.cardMinimums) && finite(view.balanceAfterDeductions) && view.operatingPlanUnavailable !== true
    && !!view.predictedEndingBalanceTerms && finite(held) && held >= 0
    && (!breakdown || finite(breakdown.total)) && bills.cardMinimums.every(row => finite(row.amount));
}
// CORE1-r4 R43 (TL item 3; cold start: "the active terms are still 1,000 / 0 / 150 / 0 / 25;
// active Surplus and BAD are null"): a cold-start card hold that names no card withholds the Surplus AND Balance After Deductions, and keeps
// the independently supported deductions as terms. Same checks as cardHoldTermsSupported, except that Balance After Deductions and its
// terms are withheld (null), never a number; an operating plan that is unavailable still refuses the terms.
function coldHoldTermsSupported(view, bills) {
  const breakdown = view.stackSummary && view.stackSummary.creditBreakdown;
  const held = view.heldOutflowsToConfirm?.unexplainedPostedCash ?? 0;
  return view.role === 'active' && finite(view.incomeTotal) && finite(view.budgetHold) && !!bills && finite(bills.other) && finite(bills.mortgage)
    && Array.isArray(bills.cardMinimums) && view.balanceAfterDeductions === null && view.operatingPlanUnavailable !== true
    && !view.predictedEndingBalanceTerms && finite(held) && held >= 0
    && (!breakdown || finite(breakdown.total)) && bills.cardMinimums.every(row => finite(row.amount));
}
// The Credit term of Surplus, in cents. Where the waterfall publishes a Credit breakdown it is that total. Where it publishes none
// but the card lines are published, Amendment 3.8 (one hold per card, the larger of purchases to pay back and minimum,
// never both) makes it the sum of each line's own deduction (target less what the
// Budget already counts) plus the minimum of any card that has no line; only where no line deduction is published are the
// minimums summed, as before 3.8.
function creditTermCents(view, bills) {
  const summary = view.stackSummary;
  const breakdown = summary && summary.creditBreakdown;
  if (breakdown) return cents(breakdown.total);
  const credit = summary && summary.credit;
  if (credit && Array.isArray(credit.lines) && credit.lines.length) {
    // Recomputed per card from the published card lines (3.8: one hold per card, the larger of its purchases to pay back and
    // its minimum, never both). A card appears once: a doubled line would double its deduction.
    const ids = credit.lines.map(line => String(line.id));
    assert.equal(new Set(ids).size, ids.length, 'authorized addition: each card has one Credit line (a doubled line doubles its deduction)');
    const minimumOf = id => bills.cardMinimums.filter(card => String(card.debtId) === id).reduce((sum, card) => sum + cents(card.amount), 0);
    const lined = new Set(ids);
    let total = 0;
    for (const line of credit.lines) {
      const id = String(line.id);
      if (line.deduction.amount === null) {
        // 3.1-1: a dash when unsupported, zero only when verified. A dash line is never read as a verified 0: it must read
        // unavailable, and it still holds its card's known minimum (3.8, 3.1-3), which is 0 only where no minimum is published.
        // Surplus stays a number (3.3 item 1), carrying the known terms; the unknown card stays local to its own line.
        assert.equal(line.deduction.trust, 'unavailable', 'authorized addition: a dash deduction reads unavailable, never a verified zero');
        total += minimumOf(id);
        continue;
      }
      // 3.8 per card: hold = max(target the deduction used, the card's minimum); less what the Budget already counts and what is
      // netted beyond it. Recomputed here, so a wrong, missing or doubled deduction on a line cannot pass through the sum.
      const hold = Math.max(cents(line.deduction.target), minimumOf(id));
      const expected = Math.max(0, hold - cents(line.deduction.countedOffset) - cents(line.deduction.beyondNetted));
      assert.equal(cents(line.deduction.amount), expected, 'authorized addition: a card\'s deduction is max(purchases, minimum) less what the Budget counts (3.8)');
      total += expected;
    }
    return total + bills.cardMinimums.filter(card => !lined.has(String(card.debtId))).reduce((sum, card) => sum + cents(card.amount), 0);
  }
  return bills.cardMinimums.reduce((sum, card) => sum + cents(card.amount), 0);
}
function proveStackSurplus(view, surplus, bills) {
  assert.ok(surplus && typeof surplus === 'object', 'authorized addition: stackSummary.surplus is published');
  assert.equal(typeof surplus.projected, 'boolean', 'authorized addition: surplus.projected is a flag');
  if (Object.hasOwn(surplus, 'deductions')) {
    assert.ok((view.timelineRole === 'past' || view.lookback === true) && !view.capturedClose
      && (surplus.amount === null || surplus.basis === 'last-recorded-snapshot') && surplus.terms === null,
      'authorized addition: display deductions belong to an unproved historical surplus only');
    const credit = view.stackSummary.creditBreakdown?.total
      ?? bills.cardMinimums.reduce((sum, row) => sum + cents(row.amount), 0) / 100;
    const item = view.predictedEndingBalanceTerms?.savingsItemSpending;
    assert.deepEqual(surplus.deductions, { credit, ...(finite(item) && item > 0
      ? { savingsItemSpending: item, savingsItemSpendingTrust: view.balanceAfterDeductionsTrust || 'calculated' } : {}) },
    'authorized addition: only independently published Credit and Savings item deductions are carried');
    assert.ok(!exactHistoricalStackActuals(view, { income: cents(view.incomeTotal),
      bills: cents(bills.other) + cents(bills.mortgage) + cents(credit), household: cents(view.budgetHold) }),
    'authorized addition: matching completed actuals keep their historical surplus');
  }
  if (surplus.basis === 'last-recorded-snapshot') {
    assert.ok((view.timelineRole === 'past' || view.lookback === true) && !view.capturedClose && finite(surplus.amount)
      && surplus.terms === null && surplus.trust === 'estimated' && /^\d{4}-\d{2}-\d{2}$/.test(surplus.asOf)
      && typeof surplus.capturedAt === 'string',
    'authorized addition: a recorded snapshot is a dated, estimated, formula-free surplus of an uncaptured completed period only');
    return;
  }
  if (surplus.amount === null) {
    if (surplus.terms && unreceivedOverdueStackPayroll(view)) {
      const deductions = surplus.terms;
      const breakdown = view.stackSummary.creditBreakdown;
      const credit = creditTermCents(view, bills);
      const item = view.predictedEndingBalanceTerms?.savingsItemSpending;
      // OD-095: the household term is the hold plus the held posted-cash subtotal, folded.
      const heldCash = view.heldOutflowsToConfirm?.unexplainedPostedCash ?? 0;
      assert.deepEqual(deductions, { bills: bills.other, household: (cents(view.budgetHold) + cents(heldCash)) / 100, mortgage: bills.mortgage,
        credit: credit / 100, ...(finite(item) && item > 0 ? { savingsItemSpending: item } : {}) },
      'authorized addition: overdue payroll withholds the income term and retains only the independent deductions');
    } else if (surplus.terms && view.role !== 'lookback' && (cardHoldTermsSupported(view, bills) || coldHoldTermsSupported(view, bills))) {
      // #1980: a card-coverage hold withholds the amount only. Every kept term must equal its independently derived value, and
      // that value must itself be supported (finite, never a defaulted 0): the bills split, the Credit breakdown (else the
      // minimums), the Household hold, the period income, item spending and the held posted cash.
      const t = surplus.terms;
      const breakdown = view.stackSummary.creditBreakdown;
      const credit = creditTermCents(view, bills);
      const item = view.predictedEndingBalanceTerms?.savingsItemSpending;
      const unexplained = view.heldOutflowsToConfirm?.unexplainedPostedCash ?? 0;
      assert.deepEqual(Object.keys(t).sort(), ['bills', 'credit', 'household', 'income', 'mortgage',
        ...(finite(item) && item > 0 ? ['savingsItemSpending'] : [])].sort(),
      'authorized addition: a withheld surplus keeps exactly its supported terms');
      assert.ok(finite(t.income) && finite(t.bills) && finite(t.household) && finite(t.mortgage) && finite(t.credit),
        'authorized addition: a withheld surplus keeps finite terms only');
      // OD-095: the held posted cash is folded into the household term, never a term of its own.
      assert.ok(cents(t.income) === cents(view.incomeTotal) && t.bills === bills.other
        && cents(t.household) === cents(view.budgetHold) + cents(unexplained)
        && t.mortgage === bills.mortgage && cents(t.credit) === credit,
      'authorized addition: a withheld surplus keeps each term equal to its independent value');
      if (t.savingsItemSpending !== undefined) assert.equal(t.savingsItemSpending, item, 'authorized addition: item spending term');
      // A Balance After Deductions published beside the withheld surplus still closes on the proved terms.
      const own = view.predictedEndingBalanceTerms;
      if (view.balanceAfterDeductions !== null) assert.equal(cents(view.balanceAfterDeductions),
        cents(t.income) - cents(t.bills) - cents(t.mortgage) - cents(t.credit) - cents(view.budgetHold) - cents(own.savingsItemSpending || 0)
          - cents(own.heldOutflowSpending || 0) - cents(own.manualCardPaymentBeyondMinimum || 0),
        'authorized addition: a withheld surplus: the Balance After Deductions beside it closes on its terms');
    } else {
      assert.equal(surplus.terms, null, 'authorized addition: a withheld surplus lists no terms when its basis is unproved');
    }
    assert.equal(surplus.trust, 'unavailable', 'authorized addition: a withheld surplus reads unavailable');
    assert.equal(typeof surplus.reason, 'string', 'authorized addition: a withheld surplus says why');
    return;
  }
  const t = surplus.terms;
  assert.ok(t && finite(t.income) && finite(t.bills) && finite(t.household) && finite(t.mortgage) && finite(t.credit),
    'authorized addition: a published surplus lists its terms');
  // A published Surplus under an overdue payroll counts verified deposits only: the income term is exactly what the period's
  // income rows have actually received (a row with no actual counts 0), never a planned amount.
  assert.equal(surplus.incomeBasis === 'verified-only', unreceivedOverdueStackPayroll(view),
    'authorized addition: the verified-deposits basis is published exactly while a payroll is overdue');
  if (surplus.incomeBasis === 'verified-only') {
    const received = (view.income || []).reduce((sum, row) => sum + (row && typeof row.actual === 'number' && Number.isFinite(row.actual) ? cents(row.actual) : 0), 0);
    assert.equal(cents(t.income), received, 'authorized addition: an overdue payroll leaves the income term at the deposits actually received');
    assert.ok(cents(t.income) < (view.income || []).reduce((sum, row) => sum + (row && Number.isFinite(row.planned) ? cents(row.planned) : 0), 0),
      'authorized addition: the verified-only income is below the planned income (never high)');
  }
  // Desk ruling (E) (#1573): where a Credit breakdown is published, the credit term is its total (the targets less what is
  // already counted above); otherwise the minimums of the bills split, as before.
  const breakdown = view.stackSummary && view.stackSummary.creditBreakdown;
  const creditCents = creditTermCents(view, bills);
  assert.ok(bills.other === t.bills && bills.mortgage === t.mortgage && creditCents === cents(t.credit),
    'authorized addition: the surplus\'s bills and mortgage terms are the bills split, and its credit term the Credit breakdown (else the minimums)');
  const item = finite(t.savingsItemSpending) ? t.savingsItemSpending : 0;
  // OD-095: the held posted cash is folded into the household term; there is no term of its own.
  const unexplained = view.heldOutflowsToConfirm?.unexplainedPostedCash ?? 0;
  assert.ok(finite(unexplained) && unexplained >= 0, 'authorized addition: unexplained posted cash is a nonnegative deduction');
  assert.ok(!Object.hasOwn(t, 'unexplainedPostedCash'), 'authorized addition: no unexplained term is published');
  assert.equal(cents(t.household), cents(view.budgetHold) + cents(unexplained),
    'authorized addition: the household term is the hold plus the held-outflow subtotal, folded');
  assert.equal(cents(surplus.amount), cents(t.income) - cents(t.bills) - cents(t.household) - cents(t.mortgage)
    - cents(t.credit) - cents(item), 'authorized addition: surplus reconciles to its own terms');
  assert.ok(['calculated', 'estimated'].includes(surplus.trust), 'authorized addition: a published surplus is calculated or estimated');
}

// stackSummary.credit (desk ruling (E), #1573): the view's one card-target publication (Forecast.stackCreditLines), each line
// with its target and its deduction; creditBreakdown: the waterfall's Credit rows, proved to sum to the credit term.
function proveStackCredit(view, credit, breakdown, surplus, unconfirmedCardIds = new Set()) {
  if (credit !== null) {
    assert.ok(credit && Array.isArray(credit.lines) && credit.totals, 'authorized addition: stackSummary.credit lists lines and totals');
    // Manual 17.1, Amendment 3.11: what the view says was paid beyond each card's purchases and minimum, in cents.
    const beyond = id => (view.manualCardPaymentsBeyondMinimum?.rows || []).reduce((sum, row) => sum + (String(row.account) === String(id) ? cents(row.amount) : 0), 0);
    const beyondShown = credit.lines.some(line => line.deduction?.paidBeyond !== undefined);
    for (const line of credit.lines) {
      assert.ok(line.target && line.deduction, 'authorized addition: each Credit line carries its target and deduction');
      if (line.deduction.amount !== null) assert.ok(line.deduction.amount >= 0, 'authorized addition: a deduction is never negative');
      else assert.equal(line.deduction.trust, 'unavailable', 'authorized addition: a withheld deduction reads unavailable');
      // OD-033: Still to pay back = max(0, target − paid back), unknown when either is. A target with withheld new charges
      // is a lower bound (#1664), so targetCovered stays unknown even when the known payments reach that bound.
      // Paid back is paidToward qualified for display: never negative (withheld instead), else paidToward itself.
      assert.ok(line.paidBack && (line.paidBack.amount === null || (line.paidBack.amount >= 0 && line.paidBack.amount === line.paidToward.amount)),
        'authorized addition: Paid back is never negative, and where published it is the line\'s paidToward');
      const t = line.target.amount, w = line.paidBack.amount;
      assert.ok(line.stillToPayBack && line.targetCovered, 'authorized addition: each Credit line carries stillToPayBack and targetCovered');
      const chargesWithheld = line.id !== 'heloc' && t !== null && line.spent.amount === null;
      const overLimitUnknown = line.target.reasons.includes('over-limit-unknown');
      const remainder = t === null || w === null ? null : Math.max(0, cents(t) - cents(w));
      // Amendment 3.1-1 (zero only when verified, a dash when no amount is supported; 3.6 prints a
      // $0 on the page for display only and the engine keeps unknown and zero apart): a remainder of exactly 0 worked from a
      // target that is only a lower bound is not a verified zero either, so it is withheld like the positive sub-dollar remainder.
      // A zero worked from a known target (no charges withheld) is still asserted as 0 below.
      const subDollarLowerBound = (chargesWithheld || overLimitUnknown) && remainder !== null && remainder >= 0 && remainder < 50;
      // A $0 target published only because new charges are unknown is a lower bound of zero, not a known zero: nothing is knowably
      // still owing, so Still to pay back is withheld (a dash), never a $0 (Dale, 2026-12-01: never a false zero).
      const unknownZeroTarget = t === 0 && line.target.reasons.includes('new-charges-unavailable');
      // Never blank (owner rule): a card whose own activity is To confirm withholds only its own remainder, named by this one
      // reason; its target, deduction and every other card are proved by the rules around it.
      const cardActivityUnconfirmed = line.stillToPayBack.reasons.includes('card-activity-unexpected');
      // The tag is read from the output being proved, so it is cross-checked against the coverage engine's own list
      // (result.cardPurchaseCoverage.unconfirmedCards): a tag on a card that list does not name would skip the remainder
      // and covered checks below without cause, and fails here instead.
      if (cardActivityUnconfirmed) assert.ok(unconfirmedCardIds.has(String(line.id)),
        'authorized addition: a Credit line reads To confirm only for a card the coverage engine lists in unconfirmedCards');
      if (cardActivityUnconfirmed) {
        assert.deepEqual([line.stillToPayBack.amount, line.stillToPayBack.trust, line.targetCovered.value, line.targetCovered.trust],
          [null, 'unavailable', 'unknown', 'unavailable'], 'authorized addition: a card whose own activity is To confirm withholds its remainder and its covered flag');
      } else if (remainder === null && t !== null && line.paidBack.reasons.includes('future-not-observed')
        && cents(t) > 0 && !unknownZeroTarget && !((chargesWithheld || overLimitUnknown) && cents(t) < 50)) {
        // In a future period nothing can have been paid yet, so Still to pay back is exactly the whole
        // known target, marked estimated, never a dash. A known target of $0.00 (no minimum due) has nothing to pay back, and a
        // lower bound of $0 or under 50 cents is no figure: both stay a dash, as before.
        assert.equal(line.stillToPayBack.amount, t, 'authorized addition: a future period with no observed payments still owes its whole known target');
        assert.equal(line.stillToPayBack.trust, 'estimated', 'authorized addition: that future remainder is an estimate, not a verified amount');
        assert.ok(t > 0, 'authorized addition: a future remainder is never published as a zero');
      } else if (remainder === null || subDollarLowerBound || unknownZeroTarget) {
        assert.equal(line.stillToPayBack.amount, null, 'authorized addition: an unknown side, a lower-bound zero target or a positive sub-dollar lower-bound remainder leaves Still to pay back unknown');
        if (subDollarLowerBound || unknownZeroTarget) {
          assert.equal(line.stillToPayBack.trust, 'unavailable', 'authorized addition: an unknown remainder has unavailable trust');
          assert.ok(line.stillToPayBack.reasons.includes(chargesWithheld || unknownZeroTarget ? 'new-charges-unavailable' : 'over-limit-unknown'), 'authorized addition: a withheld remainder names the missing charges');
        }
      } else {
        assert.equal(line.stillToPayBack.amount, remainder / 100, 'authorized addition: Still to pay back is target − paid back, floored at 0');
        assert.ok(line.stillToPayBack.amount <= t, 'authorized addition: Still to pay back never exceeds the target');
      }
      if (!cardActivityUnconfirmed) assert.equal(line.targetCovered.value, t === null || w === null || chargesWithheld ? 'unknown' : cents(t) > 0 && cents(w) >= cents(t),
        'authorized addition: targetCovered compares a known payment with a positive target, withholds when charges make it a lower bound');
      if (chargesWithheld) {
        assert.equal(line.target.newCharges, null, 'authorized addition: a lower bound publishes no new-charges amount');
        assert.ok(line.target.reasons.includes('new-charges-unavailable'), 'authorized addition: a lower bound names the missing charges');
        assert.equal(line.targetCovered.trust, 'unavailable', 'authorized addition: lower-bound coverage has unavailable trust');
        assert.ok(line.targetCovered.reasons.includes('new-charges-unavailable'), 'authorized addition: withheld coverage names the missing charges');
      }
      // paidBeyond is absent, or a real amount above 0 on known lines of a period that works from targets. Once one card shows it, every
      // card shows exactly its own payments' part, so it can hide no wrong deduction and none can move from one card to another.
      if (line.deduction.paidBeyond !== undefined) assert.ok(Number.isFinite(line.deduction.paidBeyond) && cents(line.deduction.paidBeyond) > 0
        && line.deduction.amount !== null && breakdown?.basis === 'targets', 'authorized addition: paidBeyond is a finite amount above 0, on a known deduction worked from targets');
      if (beyondShown) assert.equal(cents(line.deduction.paidBeyond || 0), beyond(line.id), 'authorized addition: paidBeyond is what the view says was paid beyond on that card');
      // The deduction's two published parts close it per line, so no reader needs the totals to show them. They close on the
      // target the deduction used: the line's target, except where only an unconfirmed card credit withholds Spent (#1723),
      // where the deduction uses the known rows' upper bound, never below the line's target.
      if (line.deduction.amount !== null) {
        // A card with no evidence today takes the larger of its known rows and its known minimum (Amendment 3.8): its
        // deduction target may be above the line's target, never below.
        const bounded = line.deduction.reasons.includes('card-credit-purpose-unconfirmed')
          || (line.deduction.reasons.includes('already-counted-unavailable') && line.target.reasons.includes('new-charges-unavailable'));
        if (bounded) assert.ok(cents(line.deduction.target) >= cents(line.target.amount), 'authorized addition: a bounded deduction target is never below the line target');
        else assert.equal(cents(line.deduction.target), cents(line.target.amount), 'authorized addition: the deduction target is the line target');
        assert.equal(cents(line.deduction.target) - cents(line.deduction.countedOffset) - cents(line.deduction.beyondNetted),
          cents(line.deduction.amount) - cents(line.deduction.paidBeyond || 0), 'authorized addition: target − countedOffset − beyondNetted, plus what was paid beyond it, is the deduction, per line');
      }
    }
    // OD-052: the Credit head's totals, worked here from the lines: Σ paid back over the lines with something to pay back
    // (a target that is not a published $0) and Σ target over every line (the HELOC included), each withheld when any of
    // its lines' figures is, never a partial sum.
    const t = credit.totals;
    const open = credit.lines.filter(line => line.target.amount === null || cents(line.target.amount) > 0);
    assert.ok(t.paidBack && t.target && t.targetCovered, 'authorized addition: the Credit totals carry paidBack, target and targetCovered');
    if (t.paidBack.amount !== null) assert.equal(cents(t.paidBack.amount), open.reduce((sum, line) => sum + cents(line.paidBack.amount), 0),
      'authorized addition: totals.paidBack is Σ the Paid back of each line with something to pay back');
    else assert.equal(t.paidBack.trust, 'unavailable', 'authorized addition: a withheld paid back total reads unavailable');
    if (open.some(line => line.paidBack.amount === null)) assert.equal(t.paidBack.amount, null, 'authorized addition: a withheld line withholds totals.paidBack');
    if (credit.lines.every(line => line.target.amount !== null)) assert.equal(cents(t.target.amount), credit.lines.reduce((sum, line) => sum + cents(line.target.amount), 0),
      'authorized addition: totals.target is Σ each line\'s target');
    else assert.ok(t.target.amount === null && t.target.trust === 'unavailable', 'authorized addition: a withheld target withholds totals.target');
    if (t.targetCovered.value === true) assert.ok(credit.lines.every(line => cents(line.target.amount) === 0 || line.targetCovered.value === true),
      'authorized addition: the head is covered only when every line with a target is');
  }
  if (breakdown === null) return;
  assert.ok(breakdown && Array.isArray(breakdown.rows), 'authorized addition: a Credit breakdown lists rows');
  // No "Already counted above" row (Dale, 2026-11-24, #1617 7121410691): the breakdown publishes no catch-all and no counted row.
  assert.deepEqual(Object.keys(breakdown).sort(), ['basis', 'rows', 'stillToPayBack', 'total', 'trust'], 'authorized addition: the Credit breakdown carries only its basis, card rows, their sum, total and trust');
  assert.ok(['targets', 'minimums'].includes(breakdown.basis), 'authorized addition: the Credit term is the targets\' deduction or the minimums');
  // OD-057: the Credit line's first figure is the sum of the rows the dropdown lists, withheld when any row is.
  // A card the stack prints a dash for (a $0 target only because new charges are unknown) keeps a dash row, and is no part of the
  // left figure (the head's cards are the open ones): its row is unpublished, never $0.
  const dashCards = new Set((credit ? credit.lines : []).filter(line => line.target.amount === 0
    && line.target.reasons.includes('new-charges-unavailable') && !line.target.reasons.includes('over-limit-unknown') && !line.target.reasons.includes('over-limit-payments-unproven')).map(line => line.id));
  for (const row of breakdown.rows) if (dashCards.has(row.debtId)) assert.equal(row.amount, null, 'authorized addition: an unknown-target card\'s dropdown row is a dash, never $0');
  const counted = breakdown.rows.filter(row => !dashCards.has(row.debtId));
  if (counted.some(row => row.amount === null)) assert.ok(breakdown.stillToPayBack.amount === null && breakdown.stillToPayBack.trust === 'unavailable',
    'authorized addition: a withheld row withholds the Credit line\'s still to pay back');
  else assert.equal(cents(breakdown.stillToPayBack.amount), counted.reduce((sum, row) => sum + cents(row.amount), 0),
    'authorized addition: the Credit line\'s still to pay back is Σ the dropdown rows');
  // Display only (OD-033; desk ruling (1)): every row is checked against the per-line figures, never against the total, so
  // a catch-all offset (the targets minus the Credit term) fails here.
  const lines = credit ? credit.lines : [];
  const byId = new Map(lines.map(line => [String(line.id), line]));
  for (const row of breakdown.rows) {
    const line = byId.get(String(row.debtId));
    if (line) assert.equal(row.amount, line.stillToPayBack.amount, 'authorized addition: a card row is that card\'s Still to pay back');
  }
  const minimums = view.stackSummary && view.stackSummary.bills && Array.isArray(view.stackSummary.bills.cardMinimums) ? view.stackSummary.bills.cardMinimums : [];
  if (breakdown.basis === 'minimums') {
    // A completed or saved period keeps its historical cash deduction: the minimums, unchanged by the rows shown.
    assert.equal(cents(breakdown.total), minimums.reduce((sum, card) => sum + cents(card.amount), 0),
      'authorized addition: a completed period\'s Credit total is its card minimums');
  } else if (credit) {
    const unlined = minimums.filter(card => !byId.has(String(card.debtId))).reduce((sum, card) => sum + cents(card.amount), 0);
    if (lines.every(line => line.deduction.amount !== null)) assert.equal(lines.reduce((sum, line) => sum + cents(line.deduction.amount), 0) + unlined,
      cents(breakdown.total), 'authorized addition: the Credit total is Σ each line\'s deduction (and any unlined minimum), unchanged');
  }
  if (surplus && surplus.amount !== null) assert.equal(cents(surplus.terms.credit), cents(breakdown.total),
    'authorized addition: the breakdown total is the surplus\'s credit term');
}

const INCOME_LINES = ['dale', 'amanda', 'other'];
function proveStackIncome(view, income) {
  if (unreceivedOverdueStackPayroll(view)) {
    // An overdue payroll never supplies the income term from its plan (that would read HIGH). Either Surplus is withheld (a card
    // hold or another unproved term), or it is published on verified deposits only (Amendment 3.3 item 1, a number is always shown,
    // and item 2, it errs low, never high; overdue-payroll Surplus (b)): proveStackSurplus
    // proves that figure term by term, with the overdue payroll counted as 0 until it is received.
    const stackSurplus = view.stackSummary.surplus;
    assert.ok(stackSurplus.amount === null || stackSurplus.incomeBasis === 'verified-only',
      'authorized addition: overdue payroll withholds Stack Surplus, or publishes it on verified deposits only');
    for (const key of [...INCOME_LINES, 'total']) {
      assert.equal(income[key].amount, null, 'authorized addition: overdue payroll withholds Stack income');
      assert.equal(income[key].trust, 'unavailable', 'authorized addition: overdue Stack income reads unavailable');
    }
    return;
  }
  if (view.capturedClose && typeof view.incomeTotal === 'number') {
    // A saved close: its total stands as saved; the lines are withheld (the archive keeps no income class).
    assert.equal(income.total.amount, view.incomeTotal, 'authorized addition: a saved close keeps its income total');
    for (const k of INCOME_LINES) {
      assert.equal(income[k].amount, null, 'authorized addition: a saved close withholds the income lines');
      assert.equal(income[k].trust, 'unavailable', 'authorized addition: a withheld line reads unavailable');
    }
  } else if (typeof view.incomeTotal === 'number') {
    const cents = INCOME_LINES.reduce((c, k) => c + Math.round(income[k].amount * 100), 0);
    assert.equal(cents, Math.round(view.incomeTotal * 100), 'authorized addition: stackSummary.income sums to incomeTotal');
    assert.equal(income.total.amount, view.incomeTotal, 'authorized addition: stackSummary.income.total is incomeTotal');
  } else {
    for (const k of [...INCOME_LINES, 'total']) {
      assert.equal(income[k].amount, null, 'authorized addition: a withheld incomeTotal withholds stackSummary.income');
      assert.equal(income[k].trust, 'unavailable', 'authorized addition: a withheld line reads unavailable');
    }
  }
}
// Stack Savings (owner rule, Dale 2026-11-20): the savings balance poured into
// the goals nearest due first, on the current and every upcoming period (null
// on a finished one). After the next period the balance is projected to that
// period's first day (amendment 3.31), so nothing there is tagged calculated. Each goal's saved is between 0 and its needed, both published
// or both null with trust unavailable; the head is the goals summed, and
// saved + unallocated is the balance (at most it, once items have left);
// reasons come from the closed set.
const SAVINGS_REASONS = new Set(['owner-rule:balance-poured-nearest-due-first', 'balance-current', 'balance-dated', 'balance-carried',
  'balance-unavailable', 'balance-negative', 'rows-items-mismatch', 'pour-stopped-at-unknown-need', 'no-savings-items',
  'items-two-weeks-after-date-left', 'period-bounds-unknown', 'balance-projected', 'balance-projection-unavailable']);
const isFigure = v => typeof v === 'number' && Number.isFinite(v);
function proveStackSavings(view, savings) {
  if (!['current', 'next', 'future'].includes(view.timelineRole) || view.capturedClose) {
    assert.equal(savings, null, 'authorized addition: a finished period publishes no stackSummary.savings');
    return;
  }
  assert.ok(savings && Array.isArray(savings.items) && savings.totals, 'authorized addition: stackSummary.savings lists items and totals');
  for (const item of savings.items) {
    // A later period keeps a goal's amount where only its share is unknown: the order of today's withdrawals is not proved.
    assert.ok(item.saved === null ? (item.needed === null || view.timelineRole === 'future') && item.trust === 'unavailable'
      : isFigure(item.saved) && isFigure(item.needed) && item.saved >= 0 && item.saved <= item.needed && ['calculated', 'estimated'].includes(item.trust),
    'authorized addition: a goal\'s saved is between 0 and its needed with a trust word, or both null and unavailable');
  }
  if (view.timelineRole === 'future') assert.ok([savings.totals, ...savings.items].every(row => row.trust !== 'calculated'),
    'authorized addition: a later period\'s savings is never tagged calculated');
  const t = savings.totals;
  if (t.saved !== null) {
    const cents = v => Math.round(v * 100);
    assert.equal(cents(t.saved), savings.items.reduce((c, item) => c + cents(item.saved), 0), 'authorized addition: the head\'s saved is the goals summed');
    assert.equal(cents(t.needed), savings.items.reduce((c, item) => c + cents(item.needed), 0), 'authorized addition: the head\'s needed is the goals summed');
    // An item off the card but dated inside the current period still holds its share of the balance (lead ruling on ATLAS
    // REVIEWER 7056773000), so saved + unallocated is the balance exactly only when nothing has left; otherwise it
    // is at most the balance (the held shares are proved in test-stack-savings-summary's audit).
    if (t.reasons.includes('items-two-weeks-after-date-left')) assert.ok(cents(t.saved) + cents(t.unallocated) <= cents(t.balance),
      'authorized addition: with items that left, saved + unallocated is at most the balance');
    else assert.equal(cents(t.saved) + cents(t.unallocated), cents(t.balance), 'authorized addition: saved + unallocated is the balance');
  } else assert.ok((t.needed === null || view.timelineRole === 'future') && t.unallocated === null && t.trust === 'unavailable', 'authorized addition: a withheld pour publishes no head');
  assert.ok(Array.isArray(t.reasons) && t.reasons.every(r => SAVINGS_REASONS.has(r)), 'authorized addition: savings totals reasons are closed');
}
// The Bills account card (Dale's decision on #821; lead brief #1620 7181064255): only the active view carries it; its
// reading is the Bills close's observedCash and date or nothing; its transactions list holds only the Bills account's
// own current-period ledger transactions, newest first, or null when unreadable.
const ACCOUNT_TRUST = new Set(['calculated', 'estimated', 'unavailable']);
const ACCOUNT_DIRECTION = new Set(['in', 'out']);
function proveStackBillsAccount(view, account) {
  const close = view.billsAccountPeriodBalance;
  if (view.role !== 'active' || !close || close.source !== 'Forecast.billsAccountPeriodBalance') {
    assert.equal(account, null, 'authorized addition: only the active view with a Bills close carries stackSummary.billsAccount');
    return;
  }
  const now = account.now;
  assert.ok(now.amount === null ? now.asOf === null && now.trust === 'unavailable' && typeof now.reason === 'string' && now.reason
    : now.amount === close.observedCash && now.asOf === close.observedAsOf && now.trust === 'estimated' && now.reason === null,
  'authorized addition: the Bills reading is the close\'s observedCash and date, or nothing with a reason');
  assert.deepEqual(Object.keys(account).sort(), ['now', 'reason', 'status', 'transactions'],
    'authorized addition: stackSummary.billsAccount carries only its four keys');
  if (account.status !== 'ready') {
    assert.ok(account.transactions === null && typeof account.reason === 'string' && account.reason,
      'authorized addition: a withheld card publishes no transaction list and states a reason');
    return;
  }
  assert.ok(account.reason === null && Array.isArray(account.transactions),
    'authorized addition: a ready card publishes a transaction array with no reason');
  for (let i = 0; i < account.transactions.length; i++) {
    const row = account.transactions[i];
    assert.ok(typeof row.id === 'string' && row.id && typeof row.label === 'string' && row.label
      && typeof row.date === 'string' && row.date >= close.start && row.date <= close.end
      && isFigure(row.amount) && row.amount >= 0 && ACCOUNT_DIRECTION.has(row.direction)
      && typeof row.pending === 'boolean' && ACCOUNT_TRUST.has(row.trust)
      && row.trust === (row.pending ? 'estimated' : 'calculated'),
    'authorized addition: each Bills account transaction carries id, label, period date, non-negative amount, direction, pending and trust');
    if (i > 0) assert.ok(account.transactions[i - 1].date >= row.date, 'authorized addition: Bills account transactions are newest first');
  }
}
// The cash status of the current and later periods (Amendments 3.1-1 and 3.1-2). It is a status beside the plan, so it is
// proved from its own terms and never from the surplus. Unknown carries no amount at all (3.1-1: no figure where none is
// supported). A known status is an estimate whose word, days and shortfall all follow from its own lowest day and close:
//   covered    the lowest day is not below zero: nothing required, no short day;
//   temporary  below zero on some day, not at the close: short by exactly the lowest day, with a later recovery day;
//   shortfall  still below zero at the close: short by exactly the lowest day, with no recovery day.
const CASH_STATUS = new Set(['unknown', 'covered', 'temporary', 'shortfall']);
const CASH_UNKNOWN_KEYS = new Set(['status', 'trust', 'asOf', 'start', 'end', 'laggingAccount']);
const CASH_BASE_KEYS = ['status', 'trust', 'asOf', 'start', 'end', 'opening', 'closing', 'firstShortDay', 'lowDay', 'low', 'required', 'recoveryDay', 'causes'];
const CASH_HOUSEHOLD_KEYS = [...CASH_BASE_KEYS, 'floorBreachDay', 'backingGapDay'];
const CASH_BILLS_KEYS = [...CASH_BASE_KEYS, 'scope', 'household'];
function proveCashAssessment(view, cash, account = false) {
  assert.ok((view.role === 'active' || view.role === 'future') && view.lookback !== true && !view.capturedClose,
    'authorized addition: only the current and later periods carry a cash status');
  assert.ok(cash && CASH_STATUS.has(cash.status), 'authorized addition: a cash status is one of its four words');
  assert.equal(cash.end, view.end, 'authorized addition: a cash status ends with its period');
  assert.equal(cash.start, view.role === 'active' ? cash.asOf : view.start,
    'authorized addition: a cash status starts today in the current period and on the first day of a later one');
  if (cash.status === 'unknown') {
    assert.equal(cash.trust, 'unknown', 'authorized addition: an unknown cash status is tagged unknown');
    assert.deepEqual(Object.keys(cash).filter(key => !CASH_UNKNOWN_KEYS.has(key)), [], 'authorized addition: an unknown cash status carries no amount');
    return;
  }
  const bills = !account && cash.scope === 'bills';
  assert.deepEqual(Object.keys(cash).filter(key => key !== 'spendingDeficit' && !(bills && key === 'bounded')).sort(),
    (bills ? CASH_BILLS_KEYS : CASH_HOUSEHOLD_KEYS).slice().sort(), 'authorized addition: a known cash status carries only its own terms');
  assert.equal(cash.trust, 'estimated', 'authorized addition: a known cash status is an estimate, never a calculated or verified figure');
  assert.ok([cash.opening, cash.closing, cash.low, cash.required].every(isFigure), 'authorized addition: a known cash status publishes its open, low, close and shortfall');
  const low = cents(cash.low), closing = cents(cash.closing);
  assert.ok(low <= closing, 'authorized addition: the lowest day is never above the close');
  assert.equal(cents(cash.required), Math.max(0, -low), 'authorized addition: the shortfall is exactly how far the lowest day is below zero');
  assert.equal(cash.status, low >= 0 ? 'covered' : closing >= 0 ? 'temporary' : 'shortfall', 'authorized addition: the cash word follows from the lowest day and the close');
  const inside = day => typeof day === 'string' && day >= cash.start && day <= cash.end;
  assert.ok(inside(cash.lowDay), 'authorized addition: the lowest day is inside the period');
  if (cash.status === 'covered') assert.ok(cash.firstShortDay === null && cash.recoveryDay === null && cash.causes.length === 0,
    'authorized addition: a covered period names no short day, no recovery day and no cause');
  else assert.ok(inside(cash.firstShortDay) && cash.firstShortDay <= cash.lowDay && cash.causes.length > 0,
    'authorized addition: a short period names its first short day, not after its lowest day, and a cause');
  if (cash.status === 'temporary') assert.ok(inside(cash.recoveryDay) && cash.recoveryDay >= cash.lowDay, 'authorized addition: a temporary shortfall names the day it is covered again');
  else assert.equal(cash.recoveryDay, null, 'authorized addition: only a temporary shortfall names a recovery day');
  assert.ok(cash.causes.every(cause => typeof cause === 'string' && cause), 'authorized addition: every cause is named');
  if (Object.hasOwn(cash, 'spendingDeficit')) assert.ok(view.role === 'active' && isFigure(cash.spendingDeficit) && cash.spendingDeficit < 0,
    'authorized addition: a spending deficit is a negative amount in the current period only');
  if (!bills) return;
  // The Bills account alone is short: the household's own status stays beside it, and it is covered or unknown (a household
  // shortfall would be the headline itself).
  assert.ok(low < 0, 'authorized addition: a Bills account status is published only when that account is short');
  assert.ok(['covered', 'unknown'].includes(cash.household && cash.household.status), 'authorized addition: a Bills shortfall sits beside a covered or unknown household');
  proveCashAssessment(view, cash.household, true);
}
function withoutStackSummary(node, seen = new Set(), unconfirmedCardIds = null) {
  if (!node || typeof node !== 'object' || seen.has(node)) return;
  seen.add(node);
  // The coverage engine's list of cards whose own activity is To confirm, taken from the nearest result that carries it.
  if (Object.hasOwn(node, 'cardPurchaseCoverage')) unconfirmedCardIds = new Set((Array.isArray(node.cardPurchaseCoverage?.unconfirmedCards)
    ? node.cardPurchaseCoverage.unconfirmedCards : []).filter(card => card).map(card => String(card.cardId)));
  if (Object.hasOwn(node, 'stackSummary') && Object.hasOwn(node, 'incomeTotal')) {
    assert.deepEqual(Object.keys(node.stackSummary), [...(Object.hasOwn(node.stackSummary, 'cashAssessment') ? ['cashAssessment'] : []), 'income', 'bills', 'surplus', 'savings', 'billsAccount', 'credit', 'creditBreakdown'], 'authorized addition: stackSummary carries only proved keys');
    if (Object.hasOwn(node.stackSummary, 'cashAssessment')) proveCashAssessment(node, node.stackSummary.cashAssessment);
    proveStackIncome(node, node.stackSummary.income);
    proveStackBills(node, node.stackSummary.bills);
    proveStackBillParts(node, node.stackSummary.bills);
    proveStackSurplus(node, node.stackSummary.surplus, node.stackSummary.bills);
    proveStackSavings(node, node.stackSummary.savings);
    proveStackBillsAccount(node, node.stackSummary.billsAccount);
    proveStackCredit(node, node.stackSummary.credit, node.stackSummary.creditBreakdown, node.stackSummary.surplus,
      unconfirmedCardIds || new Set());
    delete node.stackSummary;
    delete node.heldOutflowsToConfirm?.unexplainedPostedCash;
  }
  for (const value of Object.values(node)) withoutStackSummary(value, seen, unconfirmedCardIds);
}


const PAID_STATES = new Set(['paid', 'not-paid', 'carried']);
function withoutBillPaidState(node, seen = new Set()) {
  if (!node || typeof node !== 'object' || seen.has(node)) return;
  seen.add(node);
  if (Object.hasOwn(node, 'paidState') && Object.hasOwn(node, 'settlement')) {
    assert.ok(PAID_STATES.has(node.paidState), `authorized addition: bill paidState is one of three words (${node.paidState})`);
    delete node.paidState;
  }
  for (const value of Object.values(node)) withoutBillPaidState(value, seen);
}

// reconMatchesSpent (budget category transactions, CARDS' #1450): a boolean
// set only on a household budget row whose Spent is a number, true exactly
// when the cents of its counted recon rows (less the pending twin of a posted
// transaction) equal round(Spent x 100). Proved here by recomputing it from
// the row, then removed. Presentation only.
function withoutReconMatchesSpent(node, seen = new Set()) {
  if (!node || typeof node !== 'object' || seen.has(node)) return;
  seen.add(node);
  if (Object.hasOwn(node, 'reconMatchesSpent') && Object.hasOwn(node, 'recon')) {
    assert.equal(typeof node.reconMatchesSpent, 'boolean', 'authorized addition: reconMatchesSpent is a boolean');
    assert.ok(typeof node.spent === 'number' && Number.isFinite(node.spent), 'authorized addition: reconMatchesSpent only beside a numeric Spent');
    const counted = (node.recon || []).filter(r => !(r && r.pendingPostedDuplicate === true && r.pending === true && r.pendingAmountEstimated !== true));
    const finite = counted.every(r => r && typeof r.amount === 'number' && Number.isFinite(r.amount));
    const cents = finite ? counted.reduce((sum, r) => sum + Math.round(r.amount * 100), 0) : null;
    assert.equal(node.reconMatchesSpent, finite && cents === Math.round(node.spent * 100),
      'authorized addition: reconMatchesSpent states whether the counted rows reconcile to Spent to the cent');
    delete node.reconMatchesSpent;
  }
  for (const value of Object.values(node)) withoutReconMatchesSpent(value, seen);
}

// billHistory (Stack Wallet, bill sheet): proved against the published bill
// rows it copies, then removed. Every entry is one published period row with
// the same id and date, never a carried copy, listed once, in date order newest
// first. Its amount follows the row's own displayAmountBasis (a linked actual
// or the scheduled amount, never mixed), with null exactly when trust is
// unavailable. Its occurrence is that row's identity. Every period's
// non-carried dated row (past, current and future) is listed. Run before withoutBillPaidState, which removes the rows' paidState.
const BILL_HISTORY_TRUST_WORDS = new Set(['calculated', 'estimated', 'unknown', 'unavailable']);
// Forecast's occurrence identity, as the history keys it: the row's
// occurrenceKey (id@scheduledDate) when it publishes one, else its id and
// date (or scheduledDate).
const billOccurrenceOf = row => (typeof row.occurrenceKey === 'string' && row.occurrenceKey.startsWith(row.id + '@')
  ? row.occurrenceKey : row.id + '@' + (typeof row.scheduledDate === 'string' && row.scheduledDate ? row.scheduledDate : row.date));
function proveBillHistory(advice) {
  const history = advice.billHistory;
  assert.ok(history && typeof history === 'object' && !Array.isArray(history), 'authorized addition: billHistory is a map of bill id to occurrences');
  const rows = new Map();
  const occurrences = new Set();
  for (const view of Array.isArray(advice.payPeriodViews) ? advice.payPeriodViews : []) {
    if (!view) continue;
    for (const row of Array.isArray(view.bills) ? view.bills : []) {
      if (!row || typeof row.id !== 'string' || !row.id || typeof row.date !== 'string' || row.paidState === 'carried') continue;
      const key = row.id + '@' + row.date;
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push(row);
      occurrences.add(billOccurrenceOf(row));
    }
  }
  const listed = new Set();
  for (const [id, list] of Object.entries(history)) {
    assert.ok(Array.isArray(list) && list.length, `authorized addition: billHistory.${id} lists occurrences`);
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      assert.deepEqual(Object.keys(entry), ['date', 'amount', 'amountBasis', 'trust', 'paidState', 'occurrence', 'paidConfirmed'], `authorized addition: billHistory.${id} entry shape`);
      if (i) assert.ok(list[i - 1].date >= entry.date, `authorized addition: billHistory.${id} is newest first`);
      const candidates = rows.get(id + '@' + entry.date) || [];
      const row = candidates.find(r => r.paidState === entry.paidState && !listed.has(billOccurrenceOf(r)));
      assert.ok(row, `authorized addition: billHistory.${id}@${entry.date} copies a published row of an occurrence not already listed`);
      const actual = row.displayAmountBasis === 'posted-actual' || row.displayAmountBasis === 'unconfirmed-actual';
      assert.equal(entry.amountBasis, actual ? row.displayAmountBasis : 'schedule', `authorized addition: billHistory.${id}@${entry.date} basis is the row's`);
      const raw = actual ? row.actual : row.amount;
      const expected = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(Math.abs(raw) * 100) / 100 : null;
      assert.equal(entry.amount, expected, `authorized addition: billHistory.${id}@${entry.date} amount is the basis amount`);
      assert.ok(BILL_HISTORY_TRUST_WORDS.has(entry.trust), `authorized addition: billHistory.${id}@${entry.date} trust is a trust word`);
      const carriedTrust = ['calculated', 'estimated'].includes(row.displayAmountTrust) ? row.displayAmountTrust : 'unknown';
      assert.equal(entry.trust, expected === null ? 'unavailable' : carriedTrust,
        `authorized addition: billHistory.${id}@${entry.date} trust is the row's display trust (an unrecognised word reads unknown)`);
      assert.equal(entry.amount === null, entry.trust === 'unavailable', `authorized addition: billHistory.${id}@${entry.date} null amount iff unavailable`);
      assert.equal(entry.occurrence, billOccurrenceOf(row), `authorized addition: billHistory.${id}@${entry.date} occurrence is the row's identity`);
      const planOf = row.planned != null && Number.isFinite(Number(row.planned)) ? Number(row.planned) : Number(row.amount);
      assert.equal(entry.paidConfirmed, row.paidState === 'paid' && row.displayAmountBasis === 'posted-actual'
        && typeof row.actual === 'number' && (Math.round(Math.abs(row.actual) * 100) === Math.round(Math.abs(planOf) * 100)
          || row.billPaymentVerified === true),
      `authorized addition: billHistory.${id}@${entry.date} paidConfirmed only for a posted payment of exactly the plan, or a verified one`);
      listed.add(billOccurrenceOf(row));
    }
  }
  // Each published occurrence (by identity, so a statement's moved date and
  // the saved close's original date are one) is listed exactly once.
  for (const key of occurrences) assert.ok(listed.has(key), `authorized addition: billHistory lists the published occurrence ${key}`);
  assert.equal(listed.size, Object.values(history).reduce((n, list) => n + list.length, 0), 'authorized addition: one entry per occurrence');
}

function withoutAuthorizedAdditions(advice) {
  if (!advice || typeof advice !== 'object') return advice;
  withoutStackSummary(advice);
  withoutReconMatchesSpent(advice);
  if (Object.hasOwn(advice, 'billHistory')) {
    proveBillHistory(advice);
    delete advice.billHistory;
  }
  withoutBillPaidState(advice);
  if (!Object.hasOwn(advice, 'categorySpendingTrends')) return advice;
  const trends = advice.categorySpendingTrends;
  assert.equal(trends && trends.status, 'insufficient', 'authorized addition: categorySpendingTrends publishes no trend here');
  assert.equal(trends.trust, 'unavailable', 'authorized addition: categorySpendingTrends reads unavailable');
  assert.deepEqual(trends.categories, [], 'authorized addition: categorySpendingTrends lists nothing');
  assert.equal(trends.qualifyingCloses, 0, 'authorized addition: no qualifying saved close');
  delete advice.categorySpendingTrends;
  return advice;
}

// For flattened trust-tag maps ('.path.to.trust' -> value): the addition's
// own tags, proved unavailable, are not main's fields.
function authorizedTagKey(key, value) {
  if (/\.stackSummary\.income\.(dale|amanda|other|total)\.trust$/.test(key) || /\.stackSummary\.(surplus|bills)\.trust$/.test(key)
    // The Bills paid figure's trust (Dale, 2026-11-20 "bills needs the paid/owed"): proved in proveStackBillParts.
    || /\.stackSummary\.bills\.paidTrust$/.test(key)
    || /\.stackSummary\.savings\.(items\.\d+\.(trust|savedTrust)|totals\.(trust|entitlementTrust))$/.test(key)) {
    assert.ok(['calculated', 'estimated', 'unavailable'].includes(value), `authorized addition tag ${key} is a trust word`);
    return true;
  }
  // Desk ruling (E) (#1573): the view's card-target publication and the Credit breakdown, each figure with its own trust
  // word (a card line's figures, totals and deduction; a breakdown row), proved in proveStackCredit.
  if (/\.stackSummary\.credit\.(lines\.\d+|totals)(\.[A-Za-z]+)*\.(trust|[a-zA-Z]+Trust)$/.test(key)
    || /\.stackSummary\.creditBreakdown\.(rows\.\d+\.trust|stillToPayBack\.trust|trust)$/.test(key)) {
    assert.ok(['calculated', 'estimated', 'unavailable'].includes(value), `authorized addition tag ${key} is a trust word`);
    return true;
  }
  // The Bills account card (Dale's decision on #821; lead brief #1620 7181064255): its reading and each transaction's
  // trust, proved in proveStackBillsAccount (posted calculated, pending estimated).
  if (/\.stackSummary\.billsAccount\.(now|transactions\.\d+)\.trust$/.test(key)) {
    assert.ok(['calculated', 'estimated', 'unavailable'].includes(value), `authorized addition tag ${key} is a trust word`);
    return true;
  }
  // The Stack bill cards' per-row amount trust (#1465): the row's own posted or plan word, never a new certainty.
  if (/\.bills\.\d+\.stackBillAmountTrust$/.test(key)) {
    assert.ok(['calculated', 'estimated', 'unknown'].includes(value), `authorized addition tag ${key} is a trust word`);
    return true;
  }
  if (/^\.billHistory\.[^.]+\.\d+\.trust$/.test(key)) {
    assert.ok(BILL_HISTORY_TRUST_WORDS.has(value), `authorized addition tag ${key} is a trust word`);
    return true;
  }
  // The period's cash status (Amendment 3.1-2), proved in proveCashAssessment: a known one is an estimate, never surer.
  if (/\.stackSummary\.cashAssessment\.trust$/.test(key)) {
    assert.ok(['estimated', 'unknown'].includes(value), `authorized addition tag ${key} is an estimate or unknown`);
    return true;
  }
  // The card payments whose note names no card (OD-040): none is a calculated 0, any is an estimate.
  if (/\.stackSummary\.credit\.unassignedConfirmed\.trust$/.test(key)) {
    assert.ok(['calculated', 'estimated'].includes(value), `authorized addition tag ${key} is a trust word`);
    return true;
  }
  if (!key.startsWith('.categorySpendingTrends.')) return false;
  assert.equal(value, 'unavailable', `authorized addition tag ${key} reads unavailable`);
  return true;
}

module.exports = { creditTermCents, proveBillHistory, withoutAuthorizedAdditions, withoutStackSummary, authorizedTagKey, unreceivedOverdueStackPayroll,
  historicalStackSurplusExpected };
