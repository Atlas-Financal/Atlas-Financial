'use strict';

// OD-073 rank 3. Invented raw Lunch Money rows go through the live observer
// and the same Forecast pay-period publication used by Budget and Stack.
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const F = require('../public/forecast');
// RP-BILLS: rule 3.1-1 (a figure comes only from its own evidence): with no card evidence BAD and Surplus are a dash.
// Owner ruling 2026-12-18: invented known-zero roster cards (Credit deducts a known 0), so BAD keeps its hand figure.
const { withInventedCards } = require('./lib/invented-card-evidence');

const asOf = '2026-10-14';
const merchant = 'Invented Market';
const descriptor = 'INVENTED MARKET REGISTER';
const amount = 28.15;
const purchase = (date, pending = false, extra = {}) => H.lm({
  amount, date, pending, category: 'Groceries', payee: merchant, originalName: descriptor, ...extra,
});

function read(rows, { pendingCoverage, bill, unrelatedSavingsLink } = {}) {
  const input = H.baseWorld(asOf);
  input.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll',
      account: 'chequing-a', payee: 'Invented employer' }),
    ...rows,
  ];
  input.budget[0].plannedPayday = 20;
  input.budget.push({ id: 'fuel', label: 'Fuel', class: 'essential', plannedPayday: 20, confidence: 'confirmed' });
  if (pendingCoverage) input.pendingCoverage = pendingCoverage;
  input.debts = withInventedCards(asOf, input.debts || []);
  if (bill) input.bills.push(bill);
  if (unrelatedSavingsLink) {
    input.savingsPool = {};
    input.tags = [{ id: 201, name: 'Invented trip' }];
    input.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 500,
      confidence: 'confirmed', sinkingFund: true }];
    input.links = [{ tagId: 201, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20',
      effectiveFrom: '2026-10-01', effectiveThrough: '2026-12-04' }];
  }
  const { data, error } = H.dataOf(input);
  assert.ifError(error);
  assert.equal(data.liveOverlay.applied, true);
  const opts = F.budgetRecommendInputs(data);
  const packet = opts.currentPeriodActuals;
  const advice = F.recommend(data.plan, F.budgetAsOf(data), opts);
  const period = advice.payPeriodViews.find(row => row.role === 'active');
  const row = id => period.householdBudget.find(item => item.id === id);
  return { period, row, purchases: packet.transactions.filter(tx => tx.amount > 0) };
}
const spending = view => view.row('groceries').spent;
const duplicateFlags = view => view.purchases.map(tx => tx.pendingPostedDuplicate);

{
  const left = purchase('2026-10-12', true);
  const right = purchase(asOf);
  const replaced = read([left, right]);
  const posted = read([right]);
  assert.deepEqual(duplicateFlags(replaced), [true, true]);
  assert.equal(spending(replaced), 28.15);
  assert.equal(replaced.row('groceries').hold, 28.15);
  assert.equal(replaced.row('groceries').pendingRecon.length, 1, 'the pending row remains visible');
  assert.equal(replaced.period.balanceAfterDeductions, posted.period.balanceAfterDeductions);
  assert.equal(replaced.period.stackSummary.surplus.amount, posted.period.stackSummary.surplus.amount);
  assert.equal(spending(read([left, right], { unrelatedSavingsLink: true })), 28.15);

  const other = { category: 'Uncategorised' };
  const otherView = read([purchase('2026-10-12', true, other), purchase(asOf, false, other)]);
  assert.equal(otherView.row('other-spending').spent, 28.15);
  assert.deepEqual(duplicateFlags(otherView), [true, true]);
  // RP-BILLS rule 3.7 (one Budget pot: max(budgeted, spent)): budgeted = groceries 20 + fuel 20 + restaurants 100 = 140;
  // spent = 28.15 groceries. Pot = max(140, 28.15) = 140, so BAD = 1,400 - 140 = 1,260 (was 1,300 - 28.15 - 20 = 1,251.85,
  // per-category overspend).
  assert.equal(replaced.period.balanceAfterDeductions, 1260, '1400 less the 140 pot (max(20 + 20 + 100, 28.15)), rule 3.7');
}

{
  // Dec 17 / #2570: unlinked same-day cash look-alikes stay separate: 28.15 + 28.15 = 56.30 (linked pair counts once below).
  const sameDay = read([purchase(asOf, true), purchase(asOf)]);
  assert.equal(spending(sameDay), 56.30);
  assert.equal(sameDay.row('groceries').estimateReason, undefined);
  assert.ok(sameDay.purchases.every(tx => tx.cashPurchaseReplacement == null),
    'same-day evidence keeps its incumbent trust path');
  const sameDayLinked = read([
    purchase(asOf, true, { raw: { plaid_metadata: { transaction_id: 'invented-same-day-auth' } } }),
    purchase(asOf, false, { raw: { plaid_metadata: { transaction_id: 'invented-same-day-post', pending_transaction_id: 'invented-same-day-auth' } } }),
  ]);
  assert.equal(spending(sameDayLinked), 28.15, 'same-day linked pair counts once');
  for (const [pendingDate, postedDate, expected] of [
    ['2026-10-11', asOf, 28.15],
    ['2026-10-10', asOf, 56.30],
    [asOf, '2026-10-13', 56.30],
  ]) assert.equal(spending(read([purchase(pendingDate, true), purchase(postedDate)])), expected);
}

{
  const authorized = { transaction_id: 'invented-cash-authorization' };
  const posted = { transaction_id: 'invented-cash-posting', pending_transaction_id: authorized.transaction_id };
  const final = purchase(asOf, false, { amount: 28.11, raw: { plaid_metadata: posted } });
  const native = read([purchase('2026-10-06', true, { amount: 24.94, raw: { plaid_metadata: authorized } }), final]);
  assert.equal(native.purchases.length, 1);
  assert.equal(spending(native), 28.11, 'known native replacement crosses any date or amount drift');
  assert.equal(native.period.balanceAfterDeductions, read([final]).period.balanceAfterDeductions);

  const differentAccount = read([purchase('2026-10-12', true, {
    account: 'chequing-a', raw: { plaid_metadata: authorized },
  }), final]);
  assert.equal(differentAccount.purchases.length, 2, 'native reference cannot join different accounts');

  const conflicting = read([
    purchase('2026-10-12', true, { raw: { plaid_metadata: authorized } }),
    final,
    purchase('2026-10-13', false, { raw: { plaid_metadata: { ...posted, transaction_id: 'invented-other-posting' } } }),
  ]);
  assert.equal(conflicting.purchases.length, 3, 'competing native postings cannot choose a successor');
  assert.equal(spending(conflicting), null);
  assert.equal(conflicting.row('groceries').withheldReason, 'pending-replacement-unresolved');
}

{
  const pending = purchase('2026-10-12', true);
  const posted = purchase(asOf);
  assert.equal(spending(read([pending])), 28.15, 'a lone pending row remains pending spend');
  assert.equal(spending(read([posted])), 28.15, 'a lone posting counts');
  assert.equal(spending(read([purchase('2026-10-12'), posted])), 56.30, 'two genuine postings stay separate');
  const controls = [
    [purchase('2026-10-12', true, { raw: { original_name: null } }), posted],
    [purchase('2026-10-12', true, { originalName: descriptor + ' 2' }), posted],
    [purchase('2026-10-12', true, { account: 'chequing-a' }), posted],
    [purchase('2026-10-12', true, { raw: { plaid_metadata: { transaction_id: 'invented-auth-a' } } }),
      purchase(asOf, false, { raw: { plaid_metadata: { transaction_id: 'invented-posted',
        pending_transaction_id: 'invented-auth-b' } } })],
  ];
  for (const rows of controls) {
    const result = read(rows);
    assert.equal(spending(result), 56.30);
    assert.deepEqual(duplicateFlags(result), [false, false]);
  }
  const unequal = read([purchase('2026-10-12', true, { amount: 24.94 }), purchase(asOf, false, { amount: 28.11 })]);
  assert.equal(spending(unequal), 53.05);
  assert.deepEqual(duplicateFlags(unequal), [false, false]);
}

{
  const pending = purchase('2026-10-12', true);
  const posted = purchase(asOf);
  for (const rows of [
    [pending, purchase('2026-10-13'), posted],
    [purchase('2026-10-11', true), pending, posted],
    [purchase(asOf, true), posted, purchase('2026-10-13', true)],
  ]) {
    const result = read(rows);
    assert.equal(spending(result), null);
    assert.equal(result.row('groceries').withheldReason, 'pending-replacement-unresolved');
    assert.equal(result.purchases.length, 3);
    assert.deepEqual(duplicateFlags(result), [false, false, false], 'ambiguity proves no pair');
    assert.equal(result.period.balanceAfterDeductions, null, 'no exact cash figure relies on the unresolved spend');
    assert.equal(result.period.stackSummary.surplus.amount, null);
  }
  const other = { category: 'Uncategorised' };
  const otherView = read([purchase('2026-10-12', true, other),
    purchase('2026-10-13', false, other), purchase(asOf, false, other)]);
  assert.equal(otherView.row('other-spending').spent, null);
  assert.equal(otherView.row('other-spending').hold, 84.45);
  assert.equal(otherView.period.balanceAfterDeductions, null);
  const thin = read([pending, posted], { pendingCoverage: { complete: false } });
  assert.deepEqual(duplicateFlags(thin), [false, false], 'incomplete pending evidence cannot prove uniqueness');
}

{
  const fuel = { category: 'Fuel', payee: 'Invented Pump', originalName: 'INVENTED PUMP' };
  const rawHold = purchase('2026-10-12', true, { ...fuel, amount: 114.25 });
  const fill = purchase(asOf, false, { ...fuel, amount: 22.85 });
  assert.deepEqual(duplicateFlags(read([rawHold, fill])), [false, false], 'unequal fuel requires a native link');
  const equalFuel = read([purchase('2026-10-12', true, fuel), purchase(asOf, false, fuel)]);
  assert.deepEqual(duplicateFlags(equalFuel), [false, false], 'cash Fuel is excluded even at equal amounts');
}

{
  const bill = { id: 'invented-utility', label: 'Invented utility', payee: 'Invented utility',
    amount, frequency: 'biweekly', anchor: asOf, confidence: 'confirmed' };
  const utility = { account: 'chequing-a', payee: bill.payee, originalName: 'INVENTED UTILITY' };
  // RP-BILLS owner Rule 2 (a name alone never settles a bill): the payee-only utility needs its own payment history, so
  // the world carries the prior biweekly occurrence's posted payment (Sep 30, 28.15) before the Oct 12 / Oct 14 pair.
  const result = read([purchase('2026-09-30', false, utility), purchase('2026-10-12', true, utility), purchase(asOf, false, utility)], { bill });
  assert.equal(result.period.bills.find(row => row.id === bill.id).actual, amount, 'Bill evidence keeps its own settlement owner');
  assert.equal(result.purchases.some(tx => tx.representedBill && tx.cashPurchaseReplacement != null), false);
}

console.log('Dated cash purchases respect native identity, exact bounded evidence, ambiguity, and separate bill ownership.');
