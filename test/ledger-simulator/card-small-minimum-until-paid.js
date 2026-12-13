'use strict';

// #2496. The grocery hold of 150 includes the 100 purchase.
// Smaller minimums on that card do not increase the planned cost.
// Posted evidence alone reduces what is owed, to the cent.
const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');

const OPENING = 500;
const PURCHASE = 100;

function loadWorld() {
  const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
  const aggregate = require.resolve('../fixtures/card-coverage-aggregate-world');
  const modules = [registry, require.resolve('../fixtures/card-backfill-data'), aggregate];
  const previous = modules.map(id => [id, require.cache[id]]);
  require.cache[registry] = { id: registry, loaded: true, exports: { rules: [], billPaymentPayees: [] } };
  try {
    return require(aggregate).world;
  } finally {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  }
}

const purchase = ['card', PURCHASE, null, 'purchase'];
const pendingPayment = amount => ['bills', amount, null, 'cash', {
  notes: 'card payment: Travel Visa', is_pending: true, status: 'pending',
}];
function postedPayment(amount) {
  return [
    ['bills', amount, null, 'cash', {
      payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer',
      notes: 'card payment: Travel Visa',
    }],
    ['card', -amount, null, 'credit', {
      payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer',
    }],
  ];
}

function read(world, minimum, rows, options = {}) {
  const input = world(rows, { ...options, identity: { rules: [], billPaymentPayees: [] }, edit(candidate) {
    if (minimum === null) candidate.data.plan.obligations = [];
    else candidate.data.plan.obligations[0].amount = minimum;
    if (options.cutoff || options.statement) candidate.data.plan.obligations[0].statementOccurrences = [{
      scheduledDate: '2026-10-01', dueDate: '2026-10-01', minimum,
      ...(options.cutoff ? { paymentsReflectedThrough: options.cutoff } : {}), currency: 'cad', confidence: 'confirmed',
    }];
    if (options.limit != null) candidate.data.debts[0].limit = options.limit;
    if (options.mixed) candidate.data.plan.budget.categories = [
      { id: 'groceries', label: 'Groceries', class: 'essential', from: ['Groceries'], plannedPayday: 90, plannedWeekly: 45, confidence: 'confirmed' },
      { id: 'fuel', label: 'Fuel', class: 'essential', from: ['Fuel'], plannedPayday: 60, plannedWeekly: 30, confidence: 'confirmed' },
    ];
    if (options.followingBill) candidate.data.plan.bills.push({ id: 'following-bill', label: 'Invented bill',
      frequency: 'once', date: '2026-10-04', amount: options.followingBill, payingAccount: 'chequing-a', confidence: 'confirmed' });
    for (const account of candidate.payload.accounts) {
      if (options.missingSync && account.id === 3004) {
        delete account.last_fetch;
        delete account.plaid_last_successful_update;
        continue;
      }
      account.last_fetch = candidate.asOf + 'T17:00:00Z';
      account.plaid_last_successful_update = candidate.asOf + 'T17:00:00Z';
      if (options.staleCard && account.id === 3004) {
        account.last_fetch = account.plaid_last_successful_update = account.updated_at =
          account.balance_last_update = '2026-09-26T17:00:00Z';
      }
    }
  } });
  if (options.received) {
    input.identity.rules.push({ eventId: 'payroll', atlasAccountId: 'chequing-a', direction: 'credit',
      requiredCurrency: 'cad', requiredPostingEvidence: 'posted', payeePatterns: ['INVENTED EMPLOYER'] });
    input.payload.transactions.push({ id: 9000123, account_id: 3001, date: '2026-09-18', amount: -1000,
      payee: 'INVENTED EMPLOYER', category_name: 'Income', is_income: true, is_pending: false,
      status: 'reviewed', currency: 'cad', notes: null });
    input.payload.accounts[0].balance += 1000;
  }
  const { data } = Live.fromObservation(input);
  const advice = Forecast.recommend(data.plan, input.asOf, Forecast.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(row => row.role === 'active');
  const line = view.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
  const bill = view.bills.find(row => row.id === 'travel');
  return { data, view, line, bill, next: advice.payPeriodViews.filter(row => row.role === 'future') };
}

// A figure the page did not publish (null, undefined, NaN) is not a settled zero. Convert only a finite number.
const cents = value => {
  assert.ok(typeof value === 'number' && Number.isFinite(value), 'expected a published number, got ' + String(value));
  return Math.round(value * 100);
};

// Two invented worlds. With the 100.00 purchase (inside the 150.00 hold) the minimum overlaps spending the Budget already
// counts, so a posted payment releases what it pays and Surplus moves. Without it the card's target is the minimum itself,
// so the card's Still to pay back (the dropdown's Left) is exactly what the minimum still owes.
function proveSmallCardMinimumUntilPaid() {
  for (const unavailable of [null, undefined, NaN]) {
    assert.throws(() => cents(unavailable), /published number/, 'an unavailable figure is rejected, never read as a settled zero');
  }
  const world = loadWorld();
  const withBuy = (minimum, rows) => read(world, minimum, [purchase, ...rows]);
  const plain = (minimum, rows) => read(world, minimum, rows);

  const surplusOf = (label, got, owed) => {
    const surplus = 1000 - 150;
    assert.equal(cents(got.view.balanceAfterDeductions), cents(surplus), label + ': Surplus is 1,000 - 150');
    assert.equal(cents(got.view.stackSummary.surplus.amount), cents(surplus), label + ': the Stack Surplus agrees');
    assert.equal(cents(got.view.plannedPeriodClose), cents(OPENING + surplus), label + ': close is 500 + Surplus');
    assert.equal(cents(got.bill.remaining), cents(owed), label + ': Bills shows what is still owed');
    assert.equal(got.line.minimumCovered.value, owed === 0, label + ': covered only when nothing is owed');
  };

  const base = withBuy(25, []);
  assert.equal(base.view.predictedEndingBalanceTerms.periodIncome, 1000);
  assert.equal(base.view.predictedEndingBalanceTerms.householdBudgetHold, 150);
  assert.equal(base.view.plannedPeriodCloseTerms.opening, OPENING);
  assert.equal(base.line.minimum.amount, 25);

  // Surplus, with the purchase already in the Budget.
  surplusOf('(a) no payment', base, 25);
  const pending = withBuy(25, [pendingPayment(25)]);
  surplusOf('(b) pending payment of 25.00', pending, 25);
  assert.equal(pending.bill.status, 'still due');
  const partial = withBuy(25, postedPayment(24.63));
  surplusOf('(c) posted 24.63 of 25.00', partial, 0.37);
  assert.equal(cents(partial.view.balanceAfterDeductions), 85000, 'the 0.37 remains owed, already inside the hold');
  const full = withBuy(25, postedPayment(25));
  surplusOf('(d) posted 25.00', full, 0);
  assert.equal(full.bill.status, 'PAID');
  assert.equal(full.line.deduction.amount, 0, 'the cleared minimum is not deducted again');
  const tiny = withBuy(0.37, []);
  surplusOf('(e) sub-dollar minimum, no payment', tiny, 0.37);
  assert.equal(cents(tiny.view.balanceAfterDeductions), 85000);
  const tinyPaid = withBuy(0.37, postedPayment(0.37));
  surplusOf('(f) sub-dollar minimum, posted', tinyPaid, 0);

  // The card's own Left (Still to pay back) when the minimum is the whole target: the exact remainder, never zero while owed.
  const left = (label, got, owed) => {
    assert.equal(got.line.target.amount, got.line.minimum.amount, label + ': the minimum is the whole target');
    assert.equal(cents(got.line.stillToPayBack.amount), cents(owed), label + ': Left is what the minimum still owes');
    assert.equal(cents(got.bill.remaining), cents(owed), label + ': Bills agrees');
    assert.equal(got.line.minimumCovered.value, owed === 0, label + ': covered only when nothing is owed');
  };
  left('(g) no payment', plain(25, []), 25);
  left('(h) posted 24.63 of 25.00', plain(25, postedPayment(24.63)), 0.37);
  left('(i) posted 25.00', plain(25, postedPayment(25)), 0);
  left('(j) sub-dollar, no payment', plain(0.37, []), 0.37);
  left('(k) sub-dollar, posted', plain(0.37, postedPayment(0.37)), 0);
  // Surplus counts the payment once whether it is unpaid, part paid or paid, because the minimum is the card's whole target.
  for (const got of [plain(25, []), plain(25, postedPayment(24.63)), plain(25, postedPayment(25))]) {
    assert.equal(cents(got.view.balanceAfterDeductions), cents(1000 - 25 - 150), 'purchase-free Surplus is 1,000 - 25 - 150 = 825 in every payment state');
  }

  // #2482. The scoped plan is 500 + 1,000 - 25 - 150 = 1,325. Paying
  // 60 leaves at most 1,290 for the next opening. Without a term proving
  // that extra 35, never sweep 1,325 (or revive it in a later period).
  const missing = plain(25, postedPayment(25));
  assert.equal(missing.view.plannedPeriodClose, 1325);
  assert.equal(missing.next[0].opening, null, 'an unproved paycheck cannot support a transfer');
  for (const reserveSavings of [false, true]) {
    const verified = rows => read(world, 25, rows, { reserveSavings, received: true });
    const higher = read(world, 150, [purchase], { reserveSavings, received: true });
    assert.equal(higher.view.stackSummary.surplus.terms.credit, 50, '150 due less 100 already in Budget');
    assert.equal(higher.view.stackSummary.surplus.amount, 800);
    assert.equal(higher.bill.remaining, 150);
    assert.equal(higher.line.minimumCovered.value, false);
    const unpaid = verified([purchase]);
    assert.equal(unpaid.view.stackSummary.surplus.terms.credit, 0);
    assert.equal(unpaid.view.stackSummary.surplus.amount, 850);
    assert.equal(unpaid.bill.remaining, 25);
    assert.equal(unpaid.line.minimumCovered.value, false);
    assert.equal(unpaid.view.cardPurchaseCoverage.reservedCash, 100);
    assert.equal(unpaid.view.paydaySweep, 1325, 'planning overlap alone cannot release cash for a transfer');
    const minimum = verified(postedPayment(25));
    assert.equal(minimum.view.stackSummary.surplus.terms.credit, 25, 'minimum alone costs 25');
    assert.equal(minimum.view.stackSummary.surplus.amount, 825, '1000 less 150 for groceries and 25 for Credit');
    assert.equal(minimum.view.paydaySweep, 1325, 'actual Bills stock 1475 less 150 still reserved');
    assert.equal(minimum.next[0].opening, 0, 'the remainder leaves on payday');
    const excess = verified(postedPayment(60));
    assert.equal(excess.view.stackSummary.surplus.amount, 825);
    assert.equal(excess.view.plannedPeriodClose, 1325, 'the scoped close still foots');
    assert.equal(excess.view.paydaySweep, null, 'the first transfer cannot use unaccounted principal either');
    assert.ok(excess.next.length > 1);
    for (const period of excess.next) {
      assert.equal(period.opening, null, 'unreconciled principal cannot seed another period');
      assert.equal(period.paydaySweep, null, 'no sweep inferred from a lost opening');
    }
    const paid = read(world, 100, [purchase, ...postedPayment(100)], { reserveSavings, received: true });
    assert.equal(paid.view.cardPurchaseCoverage.reservedCash, 0, 'one verified 100 covers the 100 purchase and minimum');
    assert.equal(paid.view.billsAccountPeriodBalance.household.cardFunding, 100);
    assert.equal(paid.view.paydaySweep, 1350, '1500 less the 100 debit and 50 unspent groceries');
    assert.equal(paid.next[0].opening, 0);
    const budgeted = verified([purchase, ...postedPayment(60)]);
    assert.equal(budgeted.view.plannedPeriodClose, 1350);
    assert.equal(budgeted.next[0].opening, 0, 'no loose principal after a payment allocated to a budgeted purchase');
    // #2496. All 60 funds the purchase and also satisfies the 25 minimum.
    // Bills holds 40 for the purchase plus 50 unspent groceries.
    // The transfer is 1,500 - 60 - 40 - 50 = 1,350.
    for (const [followingBill, status, closing] of [[900, 'shortfall', -50], [850, 'covered', 0], [850.01, 'shortfall', -0.01]]) {
      const observed = read(world, 25, [purchase, ...postedPayment(60)], { reserveSavings, received: true, followingBill });
      assert.equal(observed.view.paydaySweep, 1350);
      assert.equal(observed.view.billsAccountPeriodBalance.household.requiredCashFloor, 40);
      const [next, later] = observed.next;
      const path = next.stackSummary.cashAssessment;
      assert.equal(path.opening, 0);
      assert.equal(path.status, status);
      assert.equal(path.closing, closing, 'new pay 1000 less the new bill and 150 household hold');
      assert.equal(path.required, Math.max(0, -closing));
      assert.equal(later.stackSummary.cashAssessment.closing, Math.round((850 + closing) * 100) / 100,
        'the 40 already protected is not reserved a second time');
    }
    // #2496. In each case the only cash left after 100 of groceries,
    // the other 50 paid in cash and the verified payment is 1450 - paid.
    // The minimum is included in the payment. No new cash is inferred.
    for (const [due, sent, extra, close] of [
      [25, 100, 0, 1350], [25, 100.01, 0.01, 1349.99], [25, 125, 25, 1325],
      [100, 200, 100, 1250], [150, 160, 10, 1290], [25, 180, 80, 1270],
    ]) {
      const rows = [['card', 100, '2026-09-22', 'purchase'], ['bills', 50, '2026-09-25', 'purchase'],
        ...postedPayment(sent).map(([id, value, , ...rest]) => [id, value, '2026-09-29', ...rest])];
      const result = read(world, due, rows, { asOf: '2026-10-01', reserveSavings, received: true });
      if (due === 25 && sent === 100) {
        const surplus = result.view.stackSummary.surplus;
        assert.equal(surplus.terms.household, 150, 'the 100 shop and 50 cash stay inside the grocery budget');
        assert.equal(surplus.terms.credit, 0, 'the 100 repayment also met the 25 minimum');
        assert.equal(surplus.amount, 850, '1000 less 150 once');
        assert.equal(result.view.cardPurchaseCoverage.reservedCash, 0);
        assert.equal(result.line.minimumCovered.value, true);
      }
      assert.equal(result.view.manualCardPaymentsBeyondMinimum?.total ?? 0, extra);
      assert.equal(result.view.manualCardPaymentsBeyondMinimum?.spendingCardExcess ?? 0, extra);
      assert.equal(result.view.balanceAfterDeductions, close - OPENING);
      assert.equal(result.view.stackSummary.surplus.amount, close - OPENING);
      assert.equal(result.view.stackSummary.surplus.terms.credit, (cents(sent) - 10000) / 100);
      assert.equal(result.view.stackSummary.creditBreakdown.total, (cents(sent) - 10000) / 100);
      assert.equal(result.view.plannedPeriodClose, close);
      assert.equal(result.view.billsAccountPeriodBalance.amount, close);
      assert.equal(result.view.paydaySweep, close);
      assert.equal(result.next[0].opening, 0);
    }
    const principal = verified([purchase, ...postedPayment(180)]);
    assert.equal(principal.view.paydaySweep, 1270, '1500 less the verified 180 debit and 50 groceries remaining');
    assert.equal(principal.next[0].opening, 0, 'the 80 above target was deducted once');
  }

  // Same observed Bills debit. Without dated card activity the purchase
  // total is unavailable and Credit already retains the minimum.
  const uncertain = read(world, 25, [purchase, ...postedPayment(125)],
    { received: true, missingSync: true });
  assert.equal(uncertain.view.manualCardPaymentsBeyondMinimum?.spendingCardExcess, undefined);
  assert.equal(uncertain.view.stackSummary.surplus.terms.credit, 25, 'no second deduction for a guessed excess');
  assert.equal(uncertain.line.paymentAboveSpending, undefined);

  // #2496. Two verified transfers cover spending in one
  // period. 1500 opening plus income less 50 cash and 125 transferred
  // leaves 1325, with neither another minimum nor a reserve to subtract.
  const instalment = (amount, day) => postedPayment(amount).map(([id, value, , ...rest]) => [id, value, day, ...rest]);
  const first = [['card', 100, '2026-09-22', 'purchase'], ['bills', 50, '2026-09-25', 'purchase'],
    ...instalment(40, '2026-09-27')];
  const [debit, receipt] = instalment(85, '2026-09-29');
  const split = (rows, due = 25) => read(world, due, rows,
    { asOf: '2026-10-01', reserveSavings: true, received: true });
  for (const due of [25, null]) {
    for (const order of [[...first, debit, receipt], [receipt, debit, ...first.slice().reverse()]]) {
      const result = split(order, due);
      assert.equal(result.view.paydaySweep, 1325);
      assert.equal(result.view.stackSummary.surplus.amount, 825);
      assert.equal(result.view.billsAccountPeriodBalance.amount, 1325);
      assert.equal(result.line.paidBack.amount, 125);
      assert.equal(result.next[0].opening, 0);
    }
  }
  for (const tail of [[debit], [debit, [receipt[0], -84.99, ...receipt.slice(2)]],
    [debit, [...receipt.slice(0, 4), { ...receipt[4], is_pending: true }]],
    [[...debit.slice(0, 4), { ...debit[4], notes: null }]],
    [debit, receipt, ['card', 85, '2026-09-30', 'purchase',
      { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED', category_name: 'Transfer' }]]]) {
    const result = split([...first, ...tail]);
    assert.equal(result.view.paydaySweep, null, 'a missing, unmatched, pending, unnamed or reversed leg grants no transfer');
    assert.equal(result.next[0].opening, null);
  }

  // 1,500 minus 70 sent and 82.55 of unused groceries leaves
  // 1,347.45 in Bills. That is not all transferable when the plan
  // still reserves more for a card. The following opening depends on it.
  for (const [limit, missingSync, close, transfer] of [
    [2000, false, 1347.45, 1347.45], [300, false, 1320, null], [2000, true, 1325, null],
  ]) {
    const result = read(world, 25, [['card', 67.45, '2026-09-22', 'purchase'],
      ...postedPayment(70).map(([id, value, , ...rest]) => [id, value, '2026-09-29', ...rest])],
      { asOf: '2026-10-01', received: true, reserveSavings: true, limit, missingSync });
    assert.equal(result.view.plannedPeriodClose, close);
    assert.equal(result.view.billsAccountPeriodBalance.amount, 1347.45);
    assert.equal(result.view.stackSummary.surplus.amount, close - OPENING);
    assert.equal(result.view.paydaySweep, transfer, 'a transfer cannot exceed the planned remainder');
    assert.equal(result.next[0].opening, transfer == null ? null : 0);
  }

  // One economic ledger, independent of the order or grouping of deliveries.
  const charge = amount => ['card', amount, '2026-09-22', 'purchase'];
  const interest = amount => ['card', amount, '2026-09-26', 'purchase',
    { payee: 'INTEREST CHARGES', category_name: 'Interest' }];
  const current = (rows, options = {}) => read(world, 25, rows,
    { asOf: '2026-10-01', received: true, reserveSavings: true, ...options });
  // One confirmed statement. Two independent $25 debit notes name
  // this card. The receipt links are ambiguous but no possible pairing
  // changes what is inside the $150 household allowance.
  const grouped = [charge(80), ...instalment(25, '2026-09-25'), ...instalment(25, '2026-09-27')];
  const groupedRead = (rows, options = {}) => current(rows, { statement: true, ...options });
  for (const rows of [grouped, grouped.slice().reverse()]) {
    const result = groupedRead(rows);
    const { view, line, bill } = result;
    const scopedData = { ...result.data, liveOverlay: { ...result.data.liveOverlay, scopedCardRefresh: true } };
    const scoped = Forecast.recommend(scopedData.plan, Forecast.budgetAsOf(scopedData), Forecast.budgetRecommendInputs(scopedData));
    const active = scoped.payPeriodViews.find(p => p.role === 'active');
    assert.equal(scoped.sharedCardRefresh, true);
    assert.equal(active.stackSummary.surplus.amount, 850, 'server-scoped page retains the same independent plan');
    assert.equal(active.balanceAfterDeductions, null);
    assert.equal(active.plannedPeriodClose, null);
    assert.equal(active.billsAccountPeriodBalance.amount, null);
    assert.equal(active.fromTodayFunding.availableNow, null);
    assert.equal(active.paydaySweep, null);
    assert.ok(active.stackSummary.credit.lines.every(l => l.cardActivityHold === true));
    assert.equal(line.minimumCovered.value, true);
    assert.equal(line.minimumPaid.amount, 25);
    assert.equal(line.paidBack.amount, 50);
    assert.equal(line.currentPurchaseRemainder.amount, 30);
    assert.equal(bill.status, 'PAID');
    assert.equal(view.stackSummary.surplus.amount, 850, '1000 income less 150, independent of receipt ordering');
    assert.equal(view.stackSummary.surplus.terms.credit, 0);
    assert.equal(view.stackSummary.surplus.trust, 'estimated');
    assert.equal(view.billsAccountPeriodBalance.amount, null);
    assert.equal(view.fromTodayFunding.availableNow, null);
    assert.equal(view.paydaySweep, null);
    assert.equal(result.next[0].opening, null);
    assert.equal(view.cardPurchaseCoverage.status, 'unavailable');
    assert.deepEqual(line.activity.payments.map(tx => tx.date).sort(), ['2026-09-25', '2026-09-27']);
  }
  const unnamed = grouped.map(row => row[0] === 'bills' ? [...row.slice(0, 4), { ...row[4], notes: null }] : row);
  const unresolved = groupedRead(unnamed);
  assert.notEqual(unresolved.line.minimumCovered.value, true);
  assert.equal(unresolved.view.stackSummary.surplus.amount, null, 'amount alone cannot prove a destination');
  for (const [rows, opts] of [
    [[charge(49.99), ...grouped.slice(1)]], [grouped.slice(1)], [grouped, { statement: false }],
    [grouped, { missingSync: true }], [grouped, { staleCard: true }], [[...grouped, interest(5)]],
    [[...grouped, pendingPayment(25)]],
    [[...grouped, ['bills', 25, '2026-09-26', 'cash']]],
    [[...grouped, ['card', 25, '2026-09-29', 'purchase',
      { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED', category_name: 'Transfer' }]]],
    [[...grouped, ['card', -10, '2026-09-29', 'refund']]],
  ]) {
    assert.equal(groupedRead(rows, opts).view.stackSummary.surplus.amount, null,
      'extra principal, missing proof and other gaps stay held');
  }

  const linked = [
    ['card', 25, '2026-09-24', 'purchase', { id: 991000, is_group_parent: true }],
    [...charge(50), { id: 991001, group_parent_id: 991000 }],
    ['card', -25, '2026-09-24', 'refund', { id: 991002, group_parent_id: 991000 }],
  ];
  for (const items of [linked, [charge(25)]]) {
    const { view, line } = current([...items, interest(20)]);
    assert.equal(line.spent.amount, 45);
    assert.equal(line.minimumCovered.value, false);
    assert.equal(view.stackSummary.surplus.terms.credit, 20, 'the net 25 in Budget cannot erase interest');
    assert.equal(view.stackSummary.surplus.amount, 830);
  }
  for (const payment of [instalment(165, '2026-09-29'),
    [...instalment(135, '2026-09-27'), ...instalment(30, '2026-09-29')]]) {
    const { view, line } = current([charge(80), interest(60), ...payment]);
    assert.equal(line.deduction.amount, 60);
    assert.equal(view.manualCardPaymentsBeyondMinimum.spendingCardExcess, 25);
    assert.equal(view.stackSummary.surplus.amount, 765, '1000 less 150, 60 interest and 25 extra principal');
    assert.equal(view.plannedPeriodClose, 1265);
  }
  for (const cutoff of [null, '2026-09-21']) {
    const { view, line, bill } = current([charge(80)], { cutoff });
    assert.equal(view.stackSummary.surplus.amount, 850, 'a cutoff alone changes no planned dollars');
    assert.equal(line.minimumCovered.value, false);
    assert.equal(bill.remaining, 25);
  }

  // Spending and payments are compared across the pay period. The
  // statement cutoff controls only which debits can settle its minimum.
  const cutoff = '2026-09-21';
  for (const [spent, before, after, due, extra] of [
    [80, 25, 0, 25, 0], [80, 10, 15, 10, 0], [80, 0, 25, 0, 0],
    [80, 100, 0, 25, 20], [80, 90, 10, 15, 20], [80, 75, 25, 0, 20],
    [80, 0, 100, 0, 20], [10, 100, 0, 25, 90], [10, 80, 20, 5, 80],
  ]) {
    for (const day of ['2026-09-19', '2026-09-22']) {
      const { view, line, bill } = current([['card', spent, day, 'purchase'],
        ...(before ? instalment(before, '2026-09-20') : []),
        ...(after ? instalment(after, '2026-09-29') : [])], { cutoff });
      const label = [day, spent, before, after].join('/');
      assert.equal(line.paidBack.amount, before + after, label);
      assert.equal(line.currentPurchaseRepayment.amount, Math.min(spent, before + after), label);
      assert.equal(line.currentPurchaseRemainder.amount, Math.max(0, spent - before - after), label);
      assert.equal(bill.remaining, due, label);
      assert.equal(line.minimumPaid.amount, 25 - due, label);
      assert.equal(view.cardPurchaseCoverage.reservedCash, Math.max(0, spent - before - after), label);
      assert.equal(view.manualCardPaymentsBeyondMinimum?.spendingCardExcess ?? 0, extra, label);
      if (extra) assert.equal(line.paymentAboveSpending.amount, before + after, label);
      if (before === 100 && after === 0) assert.equal(view.paydaySweep, null, 'retain the independent transfer hold');
      const cost = Math.max(due, 25 - spent) + extra;
      assert.equal(view.stackSummary.surplus.terms.credit, cost, label);
      assert.equal(view.stackSummary.surplus.amount, 850 - cost, label);
      // Independently reconcile Bills from the opening, payroll, actual
      // outflow, unspent budget, unpaid purchases and issuer remainder.
      const cash = 1500 - before - after - (150 - spent) - Math.max(0, spent - before - after) - due;
      assert.equal(view.billsAccountPeriodBalance.amount, cash, label);
      assert.equal(view.plannedPeriodClose, cash, label);
    }
  }

  // Cash already paid for interest cannot also settle an issuer
  // remainder. The same floor survives netting an over-limit target.
  for (const [food, fee, before, after, limit, outstanding, excess, close] of [
    [80, 20, 150, 0, 2000, 25, 50, 1255],
    [80, 20, 90, 0, 2000, 25, 0, 1315],
    [80, 20, 85, 10, 2000, 15, 0, 1320],
    [80, 20, 0, 100, 2000, 0, 0, 1330],
    [80, 20, 100, 0, 2000, 25, 0, 1305],
    [80, 20, 90, 10, 2000, 15, 0, 1315],
    [80, 20, 90, 60, 2000, 0, 50, 1280],
    [80, 20, 0, 150, 2000, 0, 50, 1280],
    // Bills 1500 less 20 sent, 138 groceries remaining and 13 still due.
    [12, 8, 8, 12, 2000, 13, 0, 1329],
    [10, 5, 15, 0, 2000, 25, 0, 1320],
    [10, 5, 10, 20, 2000, 5, 10, 1325],
    [80, 0, 250, 0, 100, 25, 170, 1155],
    [80, 0, 240, 10, 100, 15, 170, 1165],
    [80, 0, 0, 250, 100, 0, 170, 1180],
  ]) {
    const rows = [charge(food), ...(fee ? [interest(fee)] : []),
      ...(before ? instalment(before, '2026-09-20') : []),
      ...(after ? instalment(after, '2026-09-29') : [])];
    const { view, line, bill } = current(rows, { cutoff, limit });
    const label = [food, fee, before, after, limit].join('/');
    assert.equal(bill.remaining, outstanding, label);
    assert.equal(line.spent.amount, food + fee, label);
    assert.equal(view.householdBudget.find(row => row.id === 'groceries').spent, food, label);
    assert.equal(view.billsAccountPeriodBalance.amount, 1500 - before - after - (150 - food) - outstanding, label);
    assert.equal(view.plannedPeriodClose, close, label);
    assert.equal(view.stackSummary.surplus.amount, close - 500, label);
    assert.equal(view.stackSummary.surplus.terms.credit, 1350 - close, label);
    assert.equal(view.manualCardPaymentsBeyondMinimum?.spendingCardExcess ?? 0, excess, label);
    const d = line.deduction;
    assert.equal(cents(d.target) - cents(d.countedOffset) - cents(d.beyondNetted), cents(d.amount), label);
    if (before > food + fee) assert.equal(view.paydaySweep, null, label);
  }

  // A pending grocery remains inside the existing hold. It neither
  // revokes a posted interest payment nor settles an issuer minimum.
  for (const [food, fee, sent, limit, close] of [
    [80, 20, 100, 2000, 1305], [80, 0, 250, 100, 1155],
    [0, 20, 20, 2000, 1305], [0, 20, 150, 2000, 1175],
  ]) {
    for (const pending of [0, 0.01, 10]) {
      const rows = [...(food ? [charge(food)] : []), ...(fee ? [interest(fee)] : []),
        ...instalment(sent, '2026-09-20'), ...(pending ? [['card', pending, '2026-09-27', 'purchase',
          { is_pending: true, status: 'pending' }]] : [])];
      const { view, bill, line } = current(rows, { cutoff, limit });
      const label = [food, fee, sent, pending].join('/');
      assert.equal(line.currentPurchaseRepayment.amount, food + fee, label + ' posted repayment stays intact');
      assert.equal(line.currentPurchaseRemainder.amount, pending, label + ' pending spending alone remains');
      assert.equal(bill.remaining, 25, label);
      assert.equal(view.billsAccountPeriodBalance.amount, close, label);
      assert.equal(view.plannedPeriodClose, close, label);
      assert.equal(view.stackSummary.surplus.amount, close - 500, label);
      assert.equal(view.stackSummary.surplus.terms.credit, 1350 - close, label);
    }
  }

  // A rounded repayment does not enlarge the original purchase. If a
  // larger minimum is due, only its remaining balance is still payable.
  for (const [due, credit, remaining] of [[null, 2.55, 0], [25, 2.55, 0], [68, 2.55, 0], [100, 32.55, 30]]) {
    const { view, line } = read(world, due, [['card', 67.45, '2026-09-22', 'purchase'],
      ...postedPayment(70).map(([id, amount, , ...rest]) => [id, amount, '2026-09-29', ...rest])],
      { asOf: '2026-10-01', received: true, reserveSavings: true });
    assert.equal(view.householdBudget.find(row => row.id === 'groceries').spent, 67.45);
    assert.equal(line.paidBack.amount, 70);
    assert.equal(line.currentPurchaseRepayment.amount, 67.45);
    assert.equal(line.stillToPayBack.amount, remaining);
    assert.equal(view.stackSummary.surplus.terms.credit, credit);
    assert.equal(cents(view.stackSummary.surplus.amount), 85000 - cents(credit));
    assert.equal(view.cardPurchaseCoverage.reservedCash, 0);
  }

  // #2496. Same 100 spent inside 150 of budget. Independently:
  // 500 + 1000 less the bank debit, 50 unspent and any unpaid purchases.
  // No category receives an invented share of a card repayment.
  for (const food of [40, 60, 73.51, 90]) {
    const fuel = (10000 - cents(food)) / 100;
    for (const [due, sent, reserve, extra] of [
      [25, 60, 40, 0], [25, 100, 0, 0], [25, 100.01, 0, 0.01],
      [25, 125, 0, 25], [100, 125, 0, 25], [100, 200, 0, 100],
    ]) {
      const rows = [['card', food, '2026-09-22', 'purchase'],
        ['card', fuel, '2026-09-23', 'purchase', { payee: 'Fuel stop', category_name: 'Fuel' }],
        ...postedPayment(sent).map(([id, value, , ...rest]) => [id, value, '2026-09-29', ...rest])];
      for (const order of [rows, rows.slice().reverse()]) {
        const { view, line } = read(world, due, order, { asOf: '2026-10-01', received: true, reserveSavings: true, mixed: true });
        const spent = Object.fromEntries(view.householdBudget.map(row => [row.id, row.spent]));
        assert.deepEqual(spent, { groceries: food, fuel });
        assert.equal(line.stillToPayBack.amount, reserve);
        assert.equal(view.cardPurchaseCoverage.reservedCash, reserve);
        assert.equal(view.stackSummary.surplus.terms.credit, extra);
        assert.equal(cents(view.stackSummary.surplus.amount), 85000 - cents(extra));
        assert.equal(cents(view.paydaySweep), 150000 - cents(sent) - 5000 - cents(reserve));
        assert.equal(view.plannedPeriodClose, view.paydaySweep);
      }
    }
  }
}

function roundedPaymentReading(groceries, due = 25) {
  return read(loadWorld(), due, [['card', groceries, '2026-09-22', 'purchase'],
    ...postedPayment(70).map(([id, value, , ...rest]) => [id, value, '2026-09-29', ...rest])],
    { asOf: '2026-10-01', reserveSavings: true, received: true }).data;
}
module.exports = { proveSmallCardMinimumUntilPaid, roundedPaymentReading };

if (require.main === module) {
  proveSmallCardMinimumUntilPaid();
  console.log('PASS a small card minimum stays owed to the cent until the payment posts');
}
