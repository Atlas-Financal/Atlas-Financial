'use strict';
// R1 — ready-path conservation (Atlas #787 6542859623; Muse 6578085777).
// With card-purchase coverage READY, an uncovered card purchase is a Bills
// obligation: it is owed to the card and its cash is not transferable. It
// must be preserved once, coherently, across the observed Bills stock, the
// remaining household requirement, the S1 seed, every later remainder and
// sweep, and the Savings arrivals those sweeps credit. A protected amount
// withheld at first must never return through a later sweep. "Ready" means
// the coverage ledger is qualified, not that every purchase is covered.
//
// Every figure below is invented and hand-derived from the ledger written
// beside it; no expected value is produced by the code under test. The
// covered and cash-purchase controls are separate inputs that reach the
// same household position by a different, already-correct route.
//
// Ledger common to every case (fixture savings-future-closing-data):
// - as of 2026-10-07; active pay period 2026-10-02..2026-10-15; payday
//   snapshot 80 on 2026-10-02; Bills stock 80 before any card payment leg;
// - receipts 1000 on 2026-10-16 and 1000 on 2026-10-30; no bills;
// - Savings stock 119 (30 + 89); goal a 1500 due 2026-12-18 and goal b
//   1000 due 2027-01-04 (outside the published horizon);
// - target buffer 20; Groceries with no target, so card spending lands on
//   the household Other row, whose hold rises to what was spent;
// - coverage opening confirmed on 2026-10-02 (empty unless stated).
// With P = the uncovered obligation the household must still pay from
// Bills, the hand ledger is:
//   active close 80 - P; next opening 80 - P; that period's sweep
//   80 - P + 1000; later openings 0; later sweeps 1000, 0, 0, 0;
//   Savings closes 119, 1199 - P, 2199 - P, 2199 - P, 699 - P (goal a).
const test = require('node:test'), assert = require('node:assert/strict');
const path = require('node:path');
const ROOT = process.env.ATLAS_TEST_APP_ROOT || path.resolve(__dirname, '..');
const F = require(path.join(ROOT, 'public/forecast'));
const input = require('./fixtures/savings-future-closing-data');

const row = o => Object.assign({ pending: false, currency: 'CAD', savingsPostingEvidence: 'posted' }, o);
const cardRow = (id, date, amount, ref, extra) => row(Object.assign({ id, date, amount,
  atlasAccountId: 'tdcc', accountRole: 'revolving-credit', categoryLabel: 'Groceries', coverageRef: ref }, extra));
const billsRow = (id, date, amount, ref, extra) => row(Object.assign({ id, date, amount,
  atlasAccountId: 'chequing-a', accountRole: 'household-cash', categoryLabel: 'Groceries', coverageRef: ref }, extra));
const PAYMENT = { categoryLabel: 'Credit card payment' };

// c: { purchase, pending, cash, carried, pay: [amount, [[ref, cents$]], other, purpose],
//      reverse, refund, unrecorded, noOpening, noPolicy, link }
// A4b: link: true attributes the card purchase (and its refund) to goal a
// through the provider-observe link publication shape; link: 'shape'
// applies the same window, anchor and goal reference without any link.
// link: true links by category only. link: 'tag' is the item's own ledger tag,
// as the observer publishes it: a purchase with that tag is a goal purchase.
function build(c = {}) {
  const x = input();
  x.plan.budget.categories = [{ id: 'groceries', label: 'Groceries', class: 'essential',
    ...(c.target ? { plannedPayday: c.target } : { plannedWeekly: 0 }), confidence: 'confirmed' }];
  if (!c.noCard) x.plan.cardPurchaseCoverage = { opening: { asOf: '2026-10-02', confirmed: true,
    currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] }, payments: [], refunds: [], reversals: [] };
  if (c.carried) x.plan.cardPurchaseCoverage.opening.purchases.push({ ref: 'cov-0', accountId: 'tdcc',
    date: '2026-09-28', amount: c.carried, covered: 0 });
  if (c.noPolicy) delete x.plan.savingsEarmarks.allocationPolicy;
  const T = x.opts.currentPeriodActuals.transactions;
  let stock = 80;
  if (c.link) {
    const P = x.opts.currentPeriodActuals;
    P.transactionWindow = { startDate: P.coverageStart, endDate: x.asOf, complete: true, hasMore: false, truncated: false };
    P.transactionCoverage = 'complete';
    x.plan.savingsEarmarks.pools[0].goalRefs = [...x.plan.savingsEarmarks.pools[0].goalRefs, { kind: 'commitment', id: 'a' }];
    x.plan.savingsEarmarks.history = [{ revision: 1, confirmedAt: '2026-10-01', source: 'Invented anchor confirmation',
      pools: [{ poolId: 'club-pool', allocations: [] }, { poolId: 'home-pool', allocations: [] }] }];
    if (c.link === true || c.link === 'tag') P.savingsLinks = { source: 'provider-observe:lunchmoney', mode: 'foundation', asOf: x.asOf,
      version: 1, anchorRevision: 1, links: [{ ref: 'link-1', ...(c.link === 'tag' ? { type: 'tag', status: 'linked', occurrenceKey: 'a@2026-12-18' }
        : { type: 'category' }), goalRef: { kind: 'commitment', id: 'a' },
        occurrenceDate: '2026-12-18', effectiveFrom: '2026-10-02', effectiveThrough: '2026-12-31' },
        ...(c.refund ? [{ ref: 'link-2', type: 'tag', goalRef: { kind: 'commitment', id: 'a' },
          occurrenceDate: '2026-12-18', effectiveFrom: '2026-10-02', effectiveThrough: '2026-12-31' }] : [])],
      evidence: [{ transactionRef: 'tx-1', date: '2026-10-05', linkRefs: c.refund ? ['link-1', 'link-2'] : ['link-1'], direction: 'charge',
        state: c.pending ? 'pending' : 'posted', reason: null, occurrenceKey: 'a@2026-12-18' },
      ...(c.refund ? [{ transactionRef: 'tx-2', date: '2026-10-06', linkRefs: ['link-1'], direction: 'refund',
        state: 'posted', reason: null, occurrenceKey: 'a@2026-12-18' }] : [])] };
  }
  if (c.purchase) T.push(cardRow(c.link ? 'tx-1' : 'CARD-1', '2026-10-05', c.purchase, 'cov-1', { pending: !!c.pending,
    ...(c.groupRefund ? { displayedPayee: 'Example grocer' } : {}) }));
  if (c.cash) { T.push(billsRow('CASH-1', '2026-10-05', c.cash, 'cash-1')); stock -= c.cash; }
  if (c.pay) {
    const [amount, parts, other = 0, purpose = null] = c.pay;
    stock -= amount;
    T.push(billsRow('PAY-D', '2026-10-06', amount, 'pay-d', PAYMENT));
    T.push(cardRow('PAY-C', '2026-10-06', -amount, 'pay-c', PAYMENT));
    x.plan.cardPurchaseCoverage.payments.push({ id: 'p1', confirmed: true, debitRef: 'pay-d', creditRef: 'pay-c',
      allocations: parts.map(([purchaseRef, amount]) => ({ purchaseRef, amount })), otherAmount: other, otherPurpose: purpose });
    if (c.reverse) {
      stock += amount;
      // Both stamps are what the observer puts on a posted card debit the bank calls "PAYMENT REVERSED" (scripts/provider-observe.js).
      T.push(cardRow('REV-D', '2026-10-07', amount, 'rev-d', { ...PAYMENT, cardPaymentReversal: true, issuerReturnEvidence: 'posted' }));
      T.push(billsRow('REV-C', '2026-10-07', -amount, 'rev-c', PAYMENT));
      x.plan.cardPurchaseCoverage.reversals.push({ confirmed: true, paymentId: 'p1', cardDebitRef: 'rev-d',
        cashCreditRef: 'rev-c', allocations: parts.map(([purchaseRef, amount]) => ({ purchaseRef, amount })), otherAmount: other });
    }
  }
  if (c.refund) {
    T.push(cardRow(c.link ? 'tx-2' : 'REF-1', '2026-10-06', -c.refund, 'ref-1',
      c.groupRefund ? { isGroup: true, displayedPayee: 'Example grocer' } : undefined));
    x.plan.cardPurchaseCoverage.refunds.push({ confirmed: true, purchaseRef: 'cov-1', refundRef: 'ref-1' });
    if (c.link === true) {
      T.find(tx => tx.id === 'tx-1').parentId = 'invented-group';
      T.find(tx => tx.id === 'tx-2').parentId = 'invented-group';
      T.push(cardRow('invented-group', '2026-10-06', c.purchase - c.refund, 'invented-group-ref',
        { isGroup: true, isLedgerGroup: true }));
    }
  }
  if (c.unrecorded) {
    stock -= c.unrecorded;
    T.push(billsRow('UNR-D', '2026-10-06', c.unrecorded, 'unr-d', PAYMENT));
    T.push(cardRow('UNR-C', '2026-10-06', -c.unrecorded, 'unr-c', PAYMENT));
  }
  if (c.savingsPay) {
    // Savings (30 in 'savings') pays the card: Savings stock is observed lower.
    // Production shape: the configured Savings pool account is household-reserve.
    const savingsRow = (id, date, amount, ref) => row({ id, date, amount, atlasAccountId: 'savings',
      accountRole: 'household-reserve', coverageRef: ref, ...PAYMENT });
    T.push(savingsRow('SAV-D', '2026-10-06', c.savingsPay, 'sav-d'));
    T.push(cardRow('SAV-C', '2026-10-06', -c.savingsPay, 'sav-c', PAYMENT));
    x.plan.savingsPoolObservation.accounts[0].value -= c.savingsPay;
    x.plan.startingCash.breakdown[2].value -= c.savingsPay;
  }
  if (c.noOpening) delete x.plan.cardPurchaseCoverage;
  // Owner aggregate rule (#787 6641053911): the same observed rows, with no
  // intent record at all. Coverage is derived from the posted pairs.
  if (c.aggregate && x.plan.cardPurchaseCoverage) x.plan.cardPurchaseCoverage = {
    rule: 'aggregate-per-card-per-pay-period', opening: x.plan.cardPurchaseCoverage.opening };
  x.plan.startingCash.breakdown[0].value = stock;
  return x;
}
function run(c) {
  const x = build(c), before = JSON.stringify(x);
  const a = F.recommend(x.plan, x.asOf, { ...x.opts, weeklyVariable: 0, debts: [] });
  assert.equal(JSON.stringify(x), before, 'no input mutation');
  return a;
}
const cents = n => n == null ? n : Math.round(n * 100);
const STARTS = ['2026-10-02', '2026-10-16', '2026-10-30', '2026-11-13', '2026-11-27', '2026-12-11'];
const view = (a, start) => {
  const v = a.payPeriodViews.find(p => p.start === start);
  assert.ok(v, 'Budget period ' + start);
  return v;
};
function closes(a) {
  return STARTS.slice(1).map(start => {
    const id = a.savingsFunding.periodViews.find(p => p.start === start).id;
    return F.savingsFundingPublication(a.savingsFunding, { asOf: a.savingsFunding.asOf, advice: a, periodId: id }).forecastClosing;
  });
}
// The hand ledger above, in cents, for a protected obligation P (dollars).
function ledger(P) {
  const p = Math.round(P * 100);
  return { activeClose: 8000 - p, openings: [8000 - p, 0, 0, 0, 0], sweeps: [108000 - p, 100000, 0, 0, 0],
    savings: [11900, 119900 - p, 219900 - p, 219900 - p, 69900 - p] };
}
function budgetChain(a) {
  return { activeClose: cents(view(a, STARTS[0]).plannedPeriodClose),
    openings: STARTS.slice(1).map(s => cents(view(a, s).opening)),
    sweeps: STARTS.slice(1).map(s => cents(view(a, s).paydaySweep)) };
}
function assertBudget(a, P, label, { activeClose = true } = {}) {
  const want = ledger(P), got = budgetChain(a);
  if (activeClose) assert.equal(got.activeClose, want.activeClose, label + ': active planned close');
  assert.deepEqual(got.openings, want.openings, label + ': every later Budget opening');
  assert.deepEqual(got.sweeps, want.sweeps, label + ': every later published sweep');
  // Conservation, independent of the ledger: everything that ever sweeps,
  // plus what stays in the chain, is the stock and receipts less P once.
  const swept = got.sweeps.reduce((s, v) => s + v, 0);
  assert.equal(swept, 8000 + 200000 - Math.round(P * 100), label + ': P leaves the sweep chain exactly once');
}
function assertSavings(a, P, label, { gap = true } = {}) {
  const want = ledger(P), got = closes(a);
  got.forEach((c, i) => assert.equal(c.status, 'ready', label + ': Savings close ' + i + ' ready'));
  assert.deepEqual(got.map(c => cents(c.stock)), want.savings, label + ': every later Savings close');
  assert.deepEqual(got.map(c => cents(c.contribution)), [0, 108000 - Math.round(P * 100), 100000, 0, 0],
    label + ': each arrival is the sweep Budget published, never the protected cents');
  // The protected cents stay in operating cash: the funding gap from
  // 2026-11-13 on is the target buffer alone, exactly as with no purchase.
  if (gap) for (const c of got.slice(2)) assert.equal(cents(c.gap && c.gap.shortBy), 2000, label + ': only the buffer gap');
}

test('control: no card evidence (incumbent) and an empty ready ledger publish the same chain', () => {
  const none = run({ noCard: true }), empty = run({});
  assert.equal(empty.cardPurchaseCoverage.status, 'ready');
  assert.equal(cents(empty.cardPurchaseCoverage.reservedCash), 0);
  for (const a of [none, empty]) { assertBudget(a, 0, 'no obligation'); assertSavings(a, 0, 'no obligation'); }
});

test('zero coverage, current purchase: 42.50 owed to the card never returns through a later sweep', () => {
  const a = run({ purchase: 42.5 });
  assert.equal(a.cardPurchaseCoverage.status, 'ready', 'ready ledger, purchase still uncovered');
  assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 4250);
  assertBudget(a, 42.5, 'uncovered'); assertSavings(a, 42.5, 'uncovered');
});

test('partial coverage: a confirmed 10.00 backfill leaves 32.50 protected; same household position', () => {
  const a = run({ purchase: 42.5, pay: [10, [['cov-1', 10]]] });
  assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 3250);
  assertBudget(a, 42.5, 'partial'); assertSavings(a, 42.5, 'partial');
});

test('full coverage and a cash purchase (controls) reach the same position by a different route', () => {
  const full = run({ purchase: 42.5, pay: [42.5, [['cov-1', 42.5]]] }), cash = run({ cash: 42.5 });
  assert.equal(cents(full.cardPurchaseCoverage.reservedCash), 0);
  for (const [a, l] of [[full, 'covered'], [cash, 'cash']]) { assertBudget(a, 42.5, l); assertSavings(a, 42.5, l); }
});

test('an actual payment reversal restores the protection exactly', () => {
  const a = run({ purchase: 42.5, pay: [42.5, [['cov-1', 42.5]]], reverse: true });
  assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 4250, 'the reversed backfill is owed again');
  assertBudget(a, 42.5, 'reversed'); assertSavings(a, 42.5, 'reversed');
});

test('an actual refund relieves only what it refunds (30.00 still owed)', () => {
  // Card 42.50, refund 12.50 to the card: Bills still owes 30.00. The
  // incumbent Budget hold keeps the gross 42.50 (refund classification is
  // not this outcome), so only the seed, sweeps and Savings are pinned.
  const a = run({ purchase: 42.5, refund: 12.5 });
  assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 3000);
  assertBudget(a, 30, 'refund', { activeClose: false }); assertSavings(a, 30, 'refund');
});

test('carried purchase from before the cycle (outside this period\'s household hold) is protected once', () => {
  const a = run({ carried: 30 });
  assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 3000);
  assert.equal(cents(a.cardPurchaseCoverage.earlierPeriods.remaining), 3000);
  assertBudget(a, 30, 'carried'); assertSavings(a, 30, 'carried');
  const terms = view(a, STARTS[0]).plannedPeriodCloseTerms;
  assert.equal(cents(terms.earlierCardPurchaseReserve), 3000, 'the close names the carried deduction');
  assert.equal(cents(view(a, STARTS[0]).plannedPeriodClose),
    cents(terms.opening) + cents(terms.incomeAdded) - cents(terms.periodBillLoad) - cents(terms.budgetHold)
      - cents(terms.annualSavingsNeed) - cents(terms.earlierCardPurchaseReserve), 'published terms reconcile');
});

test('current and carried together: 72.50, each counted once (not twice through the hold)', () => {
  const a = run({ purchase: 42.5, carried: 30 });
  assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 7250);
  assertBudget(a, 72.5, 'mixed'); assertSavings(a, 72.5, 'mixed');
});

test('carried purchase backfilled inside the cycle: the stock seed already holds the paid share', () => {
  // Full and partial in-cycle backfills of the carried 30.00. The seed,
  // sweeps and Savings follow the stock. The active planned close keeps
  // its snapshot basis, which does not see an in-cycle Bills payment (a
  // separate, pre-existing item recorded in the merge card), so it is not
  // pinned here.
  for (const pay of [[30, [['cov-0', 30]]], [10, [['cov-0', 10]]]]) {
    const a = run({ carried: 30, pay });
    assertBudget(a, 30, 'carried backfill ' + pay[0], { activeClose: false });
    assertSavings(a, 30, 'carried backfill ' + pay[0]);
  }
});

test('known non-purchase purpose: a 15.00 prior-debt payment leaves Bills; the 42.50 stays protected', () => {
  const a = run({ purchase: 42.5, pay: [15, [], 15, 'prior-debt'] });
  assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 4250);
  // Stock 65; P stays 42.50; the opening is 65 - 42.50 = 22.50.
  const got = budgetChain(a);
  assert.deepEqual(got.openings, [2250, 0, 0, 0, 0]);
  assert.deepEqual(got.sweeps, [102250, 100000, 0, 0, 0]);
  assert.deepEqual(closes(a).map(c => cents(c.stock)), [11900, 114150, 214150, 214150, 64150]);
});

test('pending purchase: the Budget chain protects it; Savings stays withheld as before', () => {
  const a = run({ purchase: 42.5, pending: true });
  assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 4250);
  assertBudget(a, 42.5, 'pending');
  for (const c of closes(a)) { assert.equal(c.status, 'unavailable'); assert.equal(c.stock, null); }
});

test('unknown purpose or no coverage opening: not the ready path, unchanged and never a number', () => {
  const unknown = run({ purchase: 42.5, unrecorded: 15 }), unopened = run({ purchase: 42.5, noOpening: true });
  assert.equal(unknown.cardPurchaseCoverage.status, 'unavailable');
  assert.equal(unopened.cardPurchaseCoverage.status, 'unavailable');
  for (const a of [unknown, unopened]) for (const s of STARTS.slice(1)) {
    assert.equal(view(a, s).opening, null); assert.equal(view(a, s).paydaySweep, null);
  }
  for (const a of [unknown, unopened]) for (const c of closes(a)) assert.equal(c.stock, null);
  // The matching-only estimate chain beside the null figures agrees with
  // the ready ledger for the same purchase (37.50 / 1037.50).
  const twin = view(unopened, STARTS[1]).cardMatchingEstimate;
  assert.equal(cents(twin.opening), 3750); assert.equal(cents(twin.paydaySweep), 103750);
});

test('no Savings policy: the Budget chain protects current, carried and mixed obligations once', () => {
  for (const [c, P] of [[{}, 0], [{ purchase: 42.5 }, 42.5], [{ carried: 30 }, 30], [{ purchase: 42.5, carried: 30 }, 72.5]]) {
    const a = run({ ...c, noPolicy: true });
    assert.equal(a.savingsFunding, undefined, 'no Savings consumer');
    assertBudget(a, P, 'no policy P=' + P);
  }
});

test('one Budget pot: the larger of the target and what was spent is deducted once (target 100 a period)', () => {
  // Groceries target 100 a period, still unspent; the 42.50 card purchase
  // lands on Other. One Budget pot takes the larger of what is budgeted and
  // what is spent (rule 3.7): max(100, 42.50) = 100, so the purchase sits
  // inside the pot. Active: 80 - 100 = -20. Then -20 + 1000 - 100 = 880
  // sweeps; 1000 - 100 = 900 sweeps; every later period is -100 and
  // carries. Savings 119, 119 + 880 = 999, 1899, 1899, 1899 - 1500 = 399
  // (goal a). The cash-purchase control is identical.
  const card = run({ purchase: 42.5, target: 100 }), cash = run({ cash: 42.5, target: 100 });
  for (const [a, l] of [[card, 'card'], [cash, 'cash']]) {
    const got = budgetChain(a);
    assert.equal(cents(view(a, STARTS[0]).householdBudget.find(row => row.id === 'other-spending').spent), 4250, l + ': the purchase is counted as spent');
    assert.equal(got.activeClose, -2000, l);
    assert.deepEqual(got.openings, [-2000, 0, 0, -10000, -20000], l);
    assert.deepEqual(got.sweeps, [88000, 90000, 0, 0, 0], l);
    assert.deepEqual(closes(a).map(c => cents(c.stock)), [11900, 99900, 189900, 189900, 39900], l);
  }
  // Past the target the larger one is what was spent: max(100, 142.50) = 142.50, and 80 - 142.50 = -62.50.
  const past = run({ purchase: 142.5, target: 100 });
  assert.equal(budgetChain(past).activeClose, -6250, 'more spent than budgeted: the pot is what was spent');
});

test('a ready-ledger card purchase that pays a scheduled bill is withheld once, like paying it from Bills', () => {
  // Pre-review observation 2. An invented 50.00 once-bill due 2026-10-05 is
  // paid by card (represented by that purchase) or, as the control, paid
  // from Bills (stock 80 -> 30). Either way the bill is settled inside the
  // active period and 50.00 must leave the sweep chain once: active close
  // 80 - 50 = 30; next opening 30; sweeps 1030, 1000. Savings 119, 1149,
  // 2149, 2149, 649. (Main published opening 80 and sweep 1080 for the card
  // form: the represented bill left remainingBills while its cash stayed.)
  function billCase(byCard) {
    const x = build({});
    x.plan.bills = [{ id: 'phone', label: 'Invented phone', frequency: 'once', date: '2026-10-05', amount: 50,
      confidence: 'confirmed', ...(byCard ? { cardPaid: true } : {}) }];
    const P = x.opts.currentPeriodActuals;
    if (byCard) {
      P.transactions.push(cardRow('CARD-B', '2026-10-05', 50, 'cov-b', { categoryLabel: 'Phone', representedBill: true }));
      P.representedActuals.push({ id: 'phone', date: '2026-10-05', actual: 50, transactionId: 'CARD-B' });
    } else {
      P.transactions.push(billsRow('CASH-B', '2026-10-05', 50, 'cash-b', { categoryLabel: 'Phone' }));
      P.representedActuals.push({ id: 'phone', date: '2026-10-05', actual: 50, transactionId: 'CASH-B' });
      x.plan.startingCash.breakdown[0].value = 30;
    }
    const a = F.recommend(x.plan, x.asOf, { ...x.opts, weeklyVariable: 0, debts: [] });
    return a;
  }
  const card = billCase(true), cash = billCase(false);
  assert.equal(card.cardPurchaseCoverage.status, 'ready');
  assert.equal(cents(card.cardPurchaseCoverage.reservedCash), 5000);
  // The Savings-close gap diagnostic reads the native cash walk, which in
  // this fixture still schedules the once-bill (its representation is only
  // in the observation packet), so it is not the buffer alone here. It is
  // pinned as identical between the card and Bills forms instead.
  assertBudget(card, 50, 'card-paid bill'); assertSavings(card, 50, 'card-paid bill', { gap: false });
  assertBudget(cash, 50, 'Bills-paid bill'); assertSavings(cash, 50, 'Bills-paid bill', { gap: false });
  assert.deepEqual(closes(card).map(c => cents(c.gap && c.gap.shortBy)), closes(cash).map(c => cents(c.gap && c.gap.shortBy)),
    'the gap diagnostic is identical for the card and Bills forms');
});

// Atlas #830 6584800595 (blocker 1): the active close must not deduct an
// uncovered card purchase that its own bill load already deducts, wherever
// the purchase is dated and however the coverage opening carries it.
// Invented ledger: payday snapshot and Bills 80 on 2026-10-02; a 61.37
// once-bill paid by card and represented by that purchase; no household
// hold. Hand ledger: close 80 - 61.37 = 18.63; next opening 18.63; that
// period's sweep 18.63 + 1000 = 1018.63. A Bills-paid bill is the control.
function representedBillCase({ openingAsOf, purchaseDate, billDate, backfill = 0, policy = true, traced = true }) {
  const x = build({ noPolicy: !policy });
  x.plan.cardPurchaseCoverage.opening.asOf = openingAsOf;
  x.plan.bills = [{ id: 'phone', label: 'Invented phone', frequency: 'once', date: billDate, amount: 61.37,
    confidence: 'confirmed', cardPaid: true }];
  const P = x.opts.currentPeriodActuals;
  if (purchaseDate < P.coverageStart) {
    P.coverageStart = purchaseDate;
    if (P.savingsFetchCoverage) P.savingsFetchCoverage.startDate = purchaseDate;
  }
  P.transactions.push(cardRow('CARD-B', purchaseDate, 61.37, 'cov-b', { categoryLabel: 'Phone', representedBill: true }));
  P.representedActuals.push(traced ? { id: 'phone', date: billDate, actual: 61.37, transactionId: 'CARD-B' }
    : { id: 'phone', date: billDate, actual: 61.37 });
  x.plan.opening.representedEvents = (x.plan.opening.representedEvents || []).concat([{ id: 'phone', date: billDate }]);
  if (purchaseDate < openingAsOf) x.plan.cardPurchaseCoverage.opening.purchases.push({ ref: 'cov-b', accountId: 'tdcc',
    date: purchaseDate, amount: 61.37, covered: 0 });
  let stock = 80;
  if (backfill) {
    stock -= backfill;
    P.transactions.push(billsRow('PAY-D', '2026-10-06', backfill, 'pay-d', PAYMENT));
    P.transactions.push(cardRow('PAY-C', '2026-10-06', -backfill, 'pay-c', PAYMENT));
    x.plan.cardPurchaseCoverage.payments.push({ id: 'p1', confirmed: true, debitRef: 'pay-d', creditRef: 'pay-c',
      allocations: [{ purchaseRef: 'cov-b', amount: backfill }], otherAmount: 0, otherPurpose: null });
  }
  x.plan.startingCash.breakdown[0].value = Math.round(stock * 100) / 100;
  return F.recommend(x.plan, x.asOf, { ...x.opts, weeklyVariable: 0, debts: [] });
}
const billChain = a => [cents(view(a, STARTS[0]).plannedPeriodClose), cents(view(a, STARTS[1]).opening),
  cents(view(a, STARTS[1]).paydaySweep)];

test('mid-cycle coverage opening carrying a represented bill purchase: the bill is deducted once (Atlas 6584800595)', () => {
  for (const policy of [true, false]) for (const backfill of [0, 20.03]) {
    const a = representedBillCase({ openingAsOf: '2026-10-06', purchaseDate: '2026-10-05', billDate: '2026-10-05', backfill, policy });
    const label = (policy ? 'policy' : 'no policy') + ', backfill ' + backfill;
    assert.equal(a.cardPurchaseCoverage.status, 'ready', label);
    assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 6137 - Math.round(backfill * 100), label);
    assert.deepEqual(billChain(a), [1863, 1863, 101863], label + ': close, next opening, sweep');
    assert.equal(view(a, STARTS[0]).plannedPeriodCloseTerms.earlierCardPurchaseReserve, undefined,
      label + ': no separate card deduction beside the bill load');
  }
});

test('a scheduled bill paid early by a card purchase dated before the cycle is deducted once', () => {
  // Bill due 2026-10-03 inside the cycle; card purchase 2026-10-01, carried
  // by the 2026-10-02 coverage opening. Same hand ledger: 18.63 / 18.63 / 1018.63.
  for (const policy of [true, false]) {
    const a = representedBillCase({ openingAsOf: '2026-10-02', purchaseDate: '2026-10-01', billDate: '2026-10-03', policy });
    assert.deepEqual(billChain(a), [1863, 1863, 101863], policy ? 'policy' : 'no policy');
  }
});

test('an untraceable represented bill beside an untraceable carried purchase: the close is unknown, never a guess', () => {
  // The bill's representation names no transaction and the carried
  // purchase has no packet row, so whether the bill load already holds
  // that purchase cannot be established. No number is published or carried.
  const a = representedBillCase({ openingAsOf: '2026-10-06', purchaseDate: '2026-10-05', billDate: '2026-10-05',
    policy: false, traced: false });
  assert.equal(a.cardPurchaseCoverage.status, 'ready');
  const close = view(a, STARTS[0]);
  assert.equal(close.plannedPeriodClose, null);
  assert.equal(close.plannedPeriodCloseTrust, 'unknown');
  assert.equal(view(a, STARTS[1]).opening, null, 'nothing unknown is carried as a number');
  assert.equal(view(a, STARTS[1]).paydaySweep, null, 'no fallback walk sweeps the protected cents');
});

test('a represented bill naming a transaction absent from the packet is untraced: the close stays unknown (Atlas 6587037984)', () => {
  // Purchase 2026-10-01 pays the 2026-10-03 bill; the 2026-10-02 coverage
  // opening carries it; the packet starts 2026-10-02, so that transaction
  // is absent, while the bill's representation still names its id. No
  // available trace establishes the overlap, so no number is published or
  // carried. The control with the transaction present resolves to 18.63.
  function absentCase(policy) {
    const x = build({ noPolicy: !policy });
    x.plan.bills = [{ id: 'phone', label: 'Invented phone', frequency: 'once', date: '2026-10-03', amount: 61.37,
      confidence: 'confirmed', cardPaid: true }];
    x.plan.cardPurchaseCoverage.opening.purchases.push({ ref: 'cov-b', accountId: 'tdcc', date: '2026-10-01',
      amount: 61.37, covered: 0 });
    x.opts.currentPeriodActuals.representedActuals.push({ id: 'phone', date: '2026-10-03', actual: 61.37, transactionId: 'CARD-B' });
    x.plan.opening.representedEvents = (x.plan.opening.representedEvents || []).concat([{ id: 'phone', date: '2026-10-03' }]);
    return F.recommend(x.plan, x.asOf, { ...x.opts, weeklyVariable: 0, debts: [] });
  }
  for (const policy of [true, false]) {
    const a = absentCase(policy), label = policy ? 'policy' : 'no policy';
    assert.equal(a.cardPurchaseCoverage.status, 'ready', label);
    assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 6137, label);
    assert.equal(view(a, STARTS[0]).plannedPeriodClose, null, label + ': close unknown');
    assert.equal(view(a, STARTS[0]).plannedPeriodCloseTrust, 'unknown', label);
    if (!policy) {
      assert.equal(view(a, STARTS[1]).opening, null, 'no-policy carry is lost');
      assert.equal(view(a, STARTS[1]).paydaySweep, null, 'no fallback sweep');
    }
  }
  const traced = representedBillCase({ openingAsOf: '2026-10-02', purchaseDate: '2026-10-01', billDate: '2026-10-03', policy: false });
  assert.deepEqual(billChain(traced), [1863, 1863, 101863], 'present transaction: resolved once');
});

// ----------------------------------------------------------------- A4b
// The same card purchase, now linked to goal a (1500, 2026-12-18) by its
// category. Only a row with the item's own tag leaves the Household Budget
// (OD-062), so this one stays ordinary spending there: the close deducts it
// once through the Budget hold, with no item term beside it, and the seed and
// every later sweep hold it exactly as the unlinked purchase. Savings is never
// a second owner (no E): its stock is unchanged, and goal a's remaining
// need falls by the item's net spend N, so the 2026-12-18 debit is 1500 - N.
// With P the card obligation still owed from Bills and N the item's net:
//   Budget chain = ledger(P) (unchanged hand ledger above);
//   Savings closes 119, 1199 - P, 2199 - P, 2199 - P, 699 - P + N.
// Guard (owner fact: Savings pays the card): while any of the item's card
// charge is still owed, the dependent Savings allocation is withheld and the
// known stock stays visible; the Budget chain is unchanged.
function assertItemSavingsHeld(a, label) {
  for (const c of closes(a)) { assert.equal(c.status, 'unavailable', label + ': Savings close withheld'); assert.equal(c.stock, null); }
  assert.match(a.savingsFunding.backing.reason || '', /unpaid card charge attributed to a Savings item/, label + ': named reason');
  assert.equal(cents(a.savingsFunding.stock.amount), 11900, label + ': known Savings stock stays visible');
}
function assertItemSavings(a, P, N, label) {
  const p = Math.round(P * 100), n = Math.round(N * 100), got = closes(a);
  got.forEach((c, i) => assert.equal(c.status, 'ready', label + ': Savings close ' + i + ' ready'));
  assert.deepEqual(got.map(c => cents(c.stock)), [11900, 119900 - p, 219900 - p, 219900 - p, 69900 - p + n],
    label + ': every later Savings close; the item cost leaves once');
  for (const c of got.slice(2)) assert.equal(cents(c.gap && c.gap.shortBy), 2000, label + ': only the buffer gap');
  const goal = a.savingsFunding.rows.find(r => r.key === 'commitment:a');
  assert.equal(cents(goal.needed), 150000 - n, label + ': goal a needs 1500 less the item net');
  assert.equal(cents(goal.commitmentCost.confirmedLinkedPaid.amount), n, label + ': Paid is the item net');
  assert.equal(cents(a.savingsFunding.stock.amount), 11900, label + ': Savings stock is never debited for the card');
}

test('A4b control: the link shape alone (window, anchor, goal reference) moves nothing', () => {
  for (const c of [{}, { purchase: 42.5 }]) {
    const a = run({ ...c, link: 'shape' });
    assertBudget(a, c.purchase || 0, 'shape'); assertSavings(a, c.purchase || 0, 'shape');
  }
});

test('A4b: an unpaid item card purchase is withheld once by the card; Savings is not a second owner', () => {
  const a = run({ purchase: 42.5, link: true });
  assert.equal(a.cardPurchaseCoverage.status, 'ready');
  assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 4250, 'the card ledger still holds the purchase');
  assertBudget(a, 42.5, 'linked unpaid'); assertItemSavingsHeld(a, 'linked unpaid');
  const terms = view(a, STARTS[0]).plannedPeriodCloseTerms;
  // OD-062: linked by category, not tagged, so the close deducts it through the Budget and no item term repeats it.
  assert.equal(cents(terms.budgetHold), 4250, 'the close deducts it through the household hold');
  assert.equal(terms.savingsItemSpending, undefined, 'and never again as an item term');
  assert.equal(terms.earlierCardPurchaseReserve, undefined, 'and never again as an earlier card reserve');
});

test('A4b: paid from Bills, the same item purchase reaches the same position (settlement moves nothing twice)', () => {
  const a = run({ purchase: 42.5, pay: [42.5, [['cov-1', 42.5]]], link: true });
  assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 0);
  assertBudget(a, 42.5, 'linked paid'); assertItemSavings(a, 42.5, 42.5, 'linked paid');
  // Partial backfill: 32.50 still owed to the card; same position.
  const part = run({ purchase: 42.5, pay: [10, [['cov-1', 10]]], link: true });
  assert.equal(cents(part.cardPurchaseCoverage.reservedCash), 3250);
  assertBudget(part, 42.5, 'linked partial'); assertItemSavingsHeld(part, 'linked partial');
});

test('A4b: a refund nets against the item and relieves only what the card no longer owes', () => {
  // Full refund: nothing owed, the item net is 0, goal a needs 1500 again.
  const full = run({ purchase: 42.5, refund: 42.5, link: true });
  assert.equal(cents(full.cardPurchaseCoverage.reservedCash), 0);
  assertBudget(full, 0, 'linked refunded', { activeClose: false }); assertItemSavings(full, 0, 0, 'linked refunded');
  // Refund 12.50: 30.00 owed; item net 30.00.
  const part = run({ purchase: 42.5, refund: 12.5, link: true });
  assert.equal(cents(part.cardPurchaseCoverage.reservedCash), 3000);
  assertBudget(part, 30, 'linked partial refund', { activeClose: false }); assertItemSavingsHeld(part, 'linked partial refund');
});

test('A4b: a pending item card purchase stays protected; its item totals and Savings stay withheld', () => {
  const a = run({ purchase: 42.5, pending: true, link: true });
  assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 4250);
  assertBudget(a, 42.5, 'linked pending');
  for (const c of closes(a)) { assert.equal(c.status, 'unavailable'); assert.equal(c.stock, null); }
});

test('A4b: no Savings policy, the linked purchase is protected once by the close and its carry', () => {
  for (const [c, P] of [[{ purchase: 42.5 }, 42.5], [{ purchase: 42.5, pay: [42.5, [['cov-1', 42.5]]] }, 42.5],
    [{ purchase: 42.5, carried: 30 }, 72.5]]) {
    const a = run({ ...c, noPolicy: true, link: true });
    assert.equal(a.savingsFunding, undefined, 'no Savings consumer');
    assertBudget(a, P, 'linked no policy P=' + P);
  }
});

test('A4b: reload idempotence: the same linked observation twice publishes the same figures', () => {
  const one = run({ purchase: 42.5, link: true }), two = run({ purchase: 42.5, link: true });
  assert.equal(JSON.stringify(one), JSON.stringify(two));
});

test('A4b (Codex P1): with matching-only card coverage, a linked card purchase stays protected in the estimated carry', () => {
  // No coverage opening: the matching-only estimate reads card protection
  // from the household rows. The item purchase left them, so it must still
  // be held there: same 37.50 / 1037.50 estimate as the unlinked twin.
  for (const noPolicy of [false, true]) {
    const label = noPolicy ? 'no policy' : 'policy';
    const linked = run({ purchase: 42.5, noOpening: true, link: true, noPolicy });
    const plain = run({ purchase: 42.5, noOpening: true, noPolicy });
    const est = a => { const t = view(a, STARTS[1]).cardMatchingEstimate; return t && [cents(t.opening), cents(t.paydaySweep)]; };
    assert.deepEqual(est(plain), noPolicy ? est(plain) : [3750, 103750], label + ': control');
    assert.deepEqual(est(linked), est(plain), label + ': the owed 42.50 never returns as transferable cash');
    assert.equal(cents(view(linked, STARTS[0]).plannedPeriodClose), cents(view(plain, STARTS[0]).plannedPeriodClose), label + ': close');
  }
});

test('A4b (lead note 6): a card charge and a pending look-alike count as two purchases unless the ledger links them', () => {
  // A posted 42.50 card charge and a pending row with the same date, card,
  // amount and merchant, no ledger link between them, both linked to goal a,
  // and no coverage opening. Unlinked look-alikes stay separate and both count
  // (Amendment 3.3; tech lead's "both count" ruling, as in
  // ledger-simulator/card-pending-last-known.js). By hand: spent 42.50 + 42.50
  // = 85, close 80 - 85 = -5, next opening -5, its sweep -5 + 1000 = 995.
  // Without the second row 37.50 / 37.50 / 1037.50.
  const est = twin => {
    const x = build({ purchase: 42.5, link: true, noOpening: true });
    const P = x.opts.currentPeriodActuals;
    P.transactions.find(t => t.id === 'tx-1').displayedPayee = 'Invented outfitter';
    if (twin) {
      P.transactions.push(cardRow('tx-3', '2026-10-05', 42.5, 'cov-3',
        { pending: true, savingsPostingEvidence: 'pending', displayedPayee: 'Invented outfitter' }));
      P.savingsLinks.evidence.push({ transactionRef: 'tx-3', date: '2026-10-05', linkRefs: ['link-1'], direction: 'charge',
        state: 'pending', reason: null, occurrenceKey: 'a@2026-12-18' });
    }
    const a = F.recommend(x.plan, x.asOf, { ...x.opts, weeklyVariable: 0, debts: [] });
    const v = view(a, STARTS[0]), t = view(a, STARTS[1]).cardMatchingEstimate;
    return [v.householdBudget.reduce((sum, row) => sum + cents(row.spent), 0), cents(v.plannedPeriodClose), t && cents(t.opening), t && cents(t.paydaySweep)];
  };
  assert.deepEqual(est(false), [4250, 3750, 3750, 103750], 'one purchase');
  assert.deepEqual(est(true), [8500, -500, -500, 99500], 'both unlinked rows count');
  // Control, through the real observer: the bank's own reference ties the posted row to the pending one, so one row of 42.50 reaches the
  // plan (the 37.50 above) and it counts once. That world has Bills 500, 1,000 income and here no Groceries plan: 1,500 - 42.50 = 1,457.50;
  // with no link 1,500 - 85 = 1,415.
  const { world, run: observe } = require('./fixtures/card-coverage-aggregate-world');
  const pair = linked => {
    const row = (id, pending, plaid) => ['card', 42.5, null, 'purchase', { id, payee: 'Invented outfitter',
      is_pending: pending, ...(linked ? { plaid_metadata: JSON.stringify({ transaction_id: 'invented-' + id, pending, ...plaid }) } : {}) }];
    const s = observe(world([row(91, true), row(92, false, { pending_transaction_id: 'invented-91' })], { minimumDate: '2026-11-08',
      edit(x) { Object.assign(x.data.plan.budget.categories[0], { plannedPayday: 0, plannedWeekly: 0 }); } }));
    return [s.packet.transactions.map(tx => [cents(tx.amount), tx.pending]), cents(s.period.householdBudget[0].spent), cents(s.period.plannedPeriodClose)];
  };
  assert.deepEqual(pair(true), [[[4250, false]], 4250, 145750], 'a ledger-linked pair is one purchase');
  assert.deepEqual(pair(false), [[[4250, true], [4250, false]], 8500, 141500], 'the same two rows with no link are two');
});

// Aggregate rule twins (owner, #787 6641053911). The same observed rows with
// no intent record reach the same hand ledger: every Budget opening, sweep and
// Savings close, and the item term, carry each protected cent exactly once.
test('aggregate rule: zero, partial, full, reversed, refunded, carried and pending reach the hand ledger', () => {
  for (const [c, reserve, P, opts] of [
    [{ purchase: 42.5 }, 4250, 42.5],
    [{ purchase: 42.5, pay: [10, [['cov-1', 10]]] }, 3250, 42.5],
    [{ purchase: 42.5, unrecorded: 10 }, 3250, 42.5],
    [{ purchase: 42.5, pay: [42.5, [['cov-1', 42.5]]] }, 0, 42.5],
    [{ purchase: 42.5, pay: [42.5, [['cov-1', 42.5]]], reverse: true }, 4250, 42.5],
    [{ purchase: 42.5, refund: 12.5, groupRefund: true }, 3000, 30],
    [{ carried: 30 }, 3000, 30],
    [{ purchase: 42.5, carried: 30 }, 7250, 72.5],
    [{ carried: 30, pay: [30, [['cov-0', 30]]] }, 0, 30, { activeClose: false }],
    [{ carried: 30, pay: [10, [['cov-0', 10]]] }, 2000, 30, { activeClose: false }],
  ]) {
    const label = 'aggregate ' + JSON.stringify(c);
    const a = run({ ...c, aggregate: true });
    assert.equal(a.cardPurchaseCoverage.status, 'ready', label + ': ' + JSON.stringify(a.cardPurchaseCoverage.issues));
    assert.equal(cents(a.cardPurchaseCoverage.reservedCash), reserve, label + ': reserve');
    assertBudget(a, P, label, opts); assertSavings(a, P, label);
  }
  const pending = run({ purchase: 42.5, pending: true, aggregate: true });
  assert.equal(cents(pending.cardPurchaseCoverage.reservedCash), 4250);
  assertBudget(pending, 42.5, 'aggregate pending');
});

test('aggregate rule: a payment above the period purchases pays existing debt, never a later sweep', () => {
  // Stock 80 - 50 = 30; 42.50 covered, 7.50 repays prior debt and leaves the chain.
  const a = run({ purchase: 42.5, unrecorded: 50, aggregate: true });
  assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 0);
  assert.equal(cents(a.cardPurchaseCoverage.payments[0].cardPayment), 750);
  // Sweep: 80 - 42.50 purchase - 7.50 debt repayment + 1000 receipt = 1030.00.
  assert.deepEqual(budgetChain(a).sweeps, [103000, 100000, 0, 0, 0], 'the sweep loses the purchase and the 7.50 once each');
});

test('aggregate rule: a card purchase linked by category is deducted once by the Budget, paid or unpaid', () => {
  const unpaid = run({ purchase: 42.5, link: true, aggregate: true });
  assert.equal(cents(unpaid.cardPurchaseCoverage.reservedCash), 4250);
  assertBudget(unpaid, 42.5, 'aggregate linked unpaid'); assertItemSavingsHeld(unpaid, 'aggregate linked unpaid');
  const terms = view(unpaid, STARTS[0]).plannedPeriodCloseTerms;
  // OD-062: linked by category, not tagged, so it stays in the Budget.
  assert.equal(cents(terms.budgetHold), 4250, 'the household hold deducts it');
  assert.equal(terms.savingsItemSpending, undefined, 'never again as an item term');
  assert.equal(terms.earlierCardPurchaseReserve, undefined, 'never again as an earlier card reserve');
  const paid = run({ purchase: 42.5, unrecorded: 42.5, link: true, aggregate: true });
  assert.equal(cents(paid.cardPurchaseCoverage.reservedCash), 0);
  assertBudget(paid, 42.5, 'aggregate linked paid'); assertItemSavings(paid, 42.5, 42.5, 'aggregate linked paid');
});

test('aggregate rule: a Savings payment for a purchase without the item tag leaves the purchase reserved', () => {
  // Tech lead ruling, 2026-12-22: only the item's own tag (OD-062) proves that
  // Savings paid for the purchase, so without it the 20 stays reserved and the
  // 20 from Savings pays older card debt. It reads low, never high. This
  // replaces "released once": 0 reserved, 20 to the purchase. By hand the
  // purchase is ordinary spending, so the Budget chain is ledger(20): close
  // 80 - 20 = 60. The pool already paid 20: 119 - 20 = 99.
  // The second run links the purchase to an item by category only, the case
  // the #843 test below used before it took the item's own tag.
  const [plain, linked] = [undefined, true].map(link => {
    const a = run({ purchase: 20, savingsPay: 20, link, aggregate: true }), label = link ? 'linked by category' : 'no link';
    assert.equal(a.cardPurchaseCoverage.status, 'ready', JSON.stringify(a.cardPurchaseCoverage.issues));
    assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 2000, label + ': the purchase stays reserved');
    assert.deepEqual(a.cardPurchaseCoverage.payments.map(p => [cents(p.amount), cents(p.backfill), cents(p.cardPayment), p.otherPurpose]),
      [[2000, 0, 2000, 'prior-debt']], label + ': one payment, all of it to older debt');
    assertBudget(a, 20, label);
    const terms = view(a, STARTS[0]).plannedPeriodCloseTerms;
    assert.equal(cents(terms.budgetHold), 2000, label + ': the household hold deducts it once');
    assert.equal(terms.savingsItemSpending, undefined, label + ': no item term');
    assert.equal(cents(a.savingsFunding.stock.amount), 9900, label + ': the pool paid the 20 once');
    return a;
  });
  // Savings by hand, no link: 99; 99 + 1,060 = 1,159; 2,159; 2,159; 2,159 - 1,500 = 659 (goal a).
  closes(plain).forEach((c, i) => assert.equal(c.status, 'ready', 'no link: Savings close ' + i));
  assert.deepEqual(closes(plain).map(c => cents(c.stock)), [9900, 115900, 215900, 215900, 65900], 'no link: every later Savings close');
  // Linked by category: the card still holds a purchase linked to goal a, so every Savings close is withheld with its reason.
  for (const c of closes(linked)) { assert.equal(c.status, 'unavailable', 'linked by category: Savings close withheld'); assert.equal(c.stock, null); }
  assert.match(linked.savingsFunding.backing.reason || '', /unpaid card charge attributed to a Savings item/, 'linked by category: named reason');
});

test('#843 finding 11: a Savings-paid item card charge leaves the Savings pool once and is never a Bills deduction', () => {
  // A 20 charge with the item's own tag (OD-062: only the tag makes it the
  // item's purchase), paid by a 20 Savings→card payment.
  // Bills chain = no purchase at all (ledger(0)); Savings closes are 20 lower
  // from the first close on (the observed pool already paid it).
  const a = run({ purchase: 20, savingsPay: 20, link: 'tag', aggregate: true });
  assert.equal(a.cardPurchaseCoverage.status, 'ready');
  assert.equal(cents(a.cardPurchaseCoverage.reservedCash), 0);
  assertBudget(a, 0, 'Savings-paid item');
  const terms = view(a, STARTS[0]).plannedPeriodCloseTerms;
  assert.equal(terms.savingsItemSpending, undefined, 'no item term: Bills never pays it');
  assert.equal(cents(terms.budgetHold), 0, 'not in the household hold either');
  const got = closes(a);
  got.forEach((c, i) => assert.equal(c.status, 'ready', 'Savings close ' + i));
  assert.deepEqual(got.map(c => cents(c.stock)), [9900, 117900, 217900, 217900, 69900],
    'the pool pays the 20 once; goal a needs 1500 less the 20 item net at its due date');
  // Conservation across funding routes: the same charge paid from Bills
  // instead loses the 20 from the Bills chain and keeps Savings at 119.
  // Bills chain total + first Savings close is equal in both: one dollar, once.
  const bills = run({ purchase: 20, pay: [20, [['cov-1', 20]]], link: 'tag', aggregate: true });
  const total = x => budgetChain(x).sweeps.reduce((s, v) => s + v, 0) + cents(closes(x)[0].stock);
  assert.equal(total(a), total(bills), 'Bills chain + pool is the same whichever account paid');
  assert.equal(total(a), 8000 + 200000 + 11900 - 2000);
});

