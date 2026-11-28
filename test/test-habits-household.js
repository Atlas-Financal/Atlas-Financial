'use strict';

// First slice of the invented habits household. Exercise the same ledger across
// four refreshes through the observer and Forecast. Expected amounts come from
// the ledger below, independently of the implementation's totals.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = fs.readFileSync;
fs.readFileSync = function (file, ...options) {
  if (typeof file === 'string') {
    const relative = path.relative(root, path.resolve(file)).split(path.sep).join('/').toLowerCase();
    if (relative === 'public/periods.json') return '{"monthly":[]}';
    if (relative === 'data.json' || /^(snapshots|raw|derived)\//.test(relative)) {
      throw new Error('Habits test requires invented data');
    }
  }
  return read.call(this, file, ...options);
};

try {
  const { world } = require('./fixtures/card-coverage-aggregate-world');
  const Forecast = require('../public/forecast');
  const Live = require('../scripts/live-plan');
  const Memory = require('../scripts/server-observation-memory');
  const charges = [
    ['card', 80, '2026-09-19', 'purchase', { id: 81001 }],
    ['card', 37, '2026-09-20', 'purchase', { id: 81002, is_pending: true }],
    ['card', 37, '2026-09-21', 'purchase', { id: 81003, pending_transaction_id: 81002 }],
    ['card', 52, '2026-10-03', 'purchase', { id: 81004 }],
    ['card', 31, '2026-10-18', 'purchase', { id: 81005 }],
  ];
  const views = [
    { date: '2026-09-20', start: '2026-09-18', spent: 117, posted: 480 },
    { date: '2026-09-21', start: '2026-09-18', spent: 117, posted: 517 },
    { date: '2026-10-03', start: '2026-10-02', spent: 52, posted: 569 },
    { date: '2026-10-18', start: '2026-10-16', spent: 31, posted: 600 },
  ];

  const ordinaryBillId = 'invented-lamp';
  const recurringId = 84;

  function observeHeloc(amounts, notes, { receipt = false, minimum = true, secondMinimum = false,
    grouped = false, bill = null } = {}) {
    const day = '2026-09-20';
    const payments = Array.isArray(amounts) ? amounts : [amounts];
    const firstDate = payments.length > 1 ? '2026-09-19' : day;
    const group = grouped ? { group_parent_id: 81176 } : {};
    const debits = payments.map((amount, index) => ['bills', amount,
      index === 0 ? firstDate : day, 'cash', { id: 81008 + index, payee: 'EF789 TFR-TO 7654321',
        original_name: 'EF789 TFR-TO 7654321', category_name: 'Payment, Transfer', notes, ...group,
        ...(bill === 'linked' && index === 0 ? { recurring_id: recurringId } : {}) }]);
    if (bill === 'separate') debits.push(['bills', payments[0], day, 'purchase', { id: 81175,
      payee: 'Invented lamp service', category_name: 'Utilities', recurring_id: recurringId }]);
    return observe(day, debits, input => {
      if (bill) {
        input.data.plan.bills.push({ id: ordinaryBillId, label: 'Invented lamp service', payee: 'Invented lamp service',
          frequency: 'monthly', day: Number(firstDate.slice(-2)), amount: payments[0], confidence: 'confirmed',
          payingAccount: 'chequing-a' });
        input.identity.rules.push({ eventId: ordinaryBillId, atlasAccountId: 'chequing-a', direction: 'debit',
          payeePattern: 'Invented lamp service', lunchMoneyRecurringIds: [recurringId] });
      }
      input.data.debts.push({ id: 'heloc', label: 'Invented HELOC', structure: 'Revolving',
        secured: true, balance: 6000, pending: 0, rate: 0, limit: 9000 });
      if (minimum) input.data.plan.obligations.push({ id: 'heloc-minimum', debtId: 'heloc',
        label: 'Invented HELOC interest', effect: 'capitalise', nonCash: true, amount: 20,
        frequency: 'monthly', day: 31, cashDay: 20, cashFirstDue: day, cashPayment: 70,
        cashLabel: 'Invented HELOC minimum', payingAccount: 'chequing-a', confidence: 'confirmed' });
      if (secondMinimum) input.data.plan.obligations.push({ ...input.data.plan.obligations.at(-1),
        id: 'second-heloc-minimum', cashPayment: 30 });
      input.accountMap.mappings.push({ providerAccountId: '3007',
        canonical: { collection: 'debts', id: 'heloc' }, atlasRole: 'heloc' });
      input.payload.accounts.push({ ...input.payload.accounts[3], id: 3007, name: 'Invented HELOC',
        type: 'loan', subtype: 'line_of_credit', balance: receipt ? 6000 - payments.reduce((sum, amount) => sum + amount, 0) : 6000 });
      if (receipt) input.payload.transactions.push(...input.payload.transactions.slice(0, payments.length).map((debit, index) => ({ ...debit,
        id: 81108 + index, account_id: 3007, payee: 'EF789 TFR-FR 1111111', original_name: 'EF789 TFR-FR 1111111',
        amount: -debit.amount, notes: null })));
    });
  }

  function observe(day, rows, change = () => {}, memory) {
    const input = world(rows, {
      asOf: day,
      edit(candidate) {
        candidate.identity = { rules: [], billPaymentPayees: [] };
        candidate.payload.categories = [];
        candidate.payload.tags = [];
        candidate.payload.pendingCoverage.truncated = false;
        const posted = rows.filter(row => row[0] === 'card' && row[4]?.is_pending !== true);
        candidate.payload.accounts[3].balance = 400 + posted.reduce((sum, row) => sum + row[1], 0);
        for (const account of candidate.payload.accounts) account.last_fetch = day + 'T17:00:00Z';
        change(candidate);
      },
    });
    return publish(input, memory);
  }

  function publish(input, memory) {
    const day = input.asOf;
    let observed = Live.fromObservation(input).data;
    if (memory) {
      const context = 'invented-habits';
      const householdAccountId = 'invented-household';
      const checkedAt = input.payload.fetchedAt;
      memory.publish('invented-latest', { schema: Memory.SCHEMA, payload: input.payload }, {
        context, householdAccountId, lastBudgetAccountId: householdAccountId, credentialSource: 'env',
        data: observed, checkedAt,
      }, undefined, Forecast.cardActivityForDisplay(observed));
      observed = memory.withLastKnownCardActivity(context, householdAccountId, checkedAt, observed);
    }
    const advice = Forecast.recommend(observed.plan, day, Forecast.budgetRecommendInputs(observed));
    return {
      input, observed, advice,
      period: advice.payPeriodViews.find(view => view.role === 'active'),
      coverage: advice.cardPurchaseCoverage,
    };
  }

  function creditLine(result) {
    return result.period.stackSummary.credit.lines.find(line => line.id === 'travelvisa');
  }

  function spent(result) {
    return creditLine(result).spent.amount;
  }

  for (const view of views) {
    const rows = charges.filter(row => row[2] <= view.date);
    const result = observe(view.date, rows);
    assert.equal(result.period.start, view.start, view.date + ' uses its own pay period');
    assert.equal(result.observed.debts[0].balance, view.posted, view.date + ' observes posted balance');
    assert.equal(spent(result), view.spent, view.date + ' counts one charge across pending and settlement');
    assert.equal(result.period.householdBudget.find(row => row.id === 'groceries').spent, view.spent,
      view.date + ' reconciles independent groceries and card totals');
  }

  // Reuse the same retained-refresh context. Advance the Bills sibling while
  // the card is thin so replaying the prior whole view cannot pass.
  const cashPurchase = ['bills', 12, '2026-09-20', 'purchase', { id: 81006 }];
  const sameDay = charges.slice(0, 2);
  const memory = Memory.create();
  const healthy = observe('2026-09-20', sameDay, () => {}, memory);
  const damaged = input => {
    input.payload.fetchedAt = '2026-09-20T19:00:00Z';
    delete input.payload.accounts[3].last_fetch;
  };
  const thinRows = [...sameDay, cashPurchase];
  const cold = observe('2026-09-20', thinRows, damaged, Memory.create());
  const warm = observe('2026-09-20', thinRows, damaged, memory);
  const newCardCharge = ['card', 11, '2026-09-20', 'purchase', { id: 81007 }];
  const repaired = observe('2026-09-20', [...thinRows, newCardCharge], input => {
    input.payload.fetchedAt = '2026-09-20T20:00:00Z';
  }, memory);

  assert.equal(healthy.period.liveCurrentBalance, 500);
  assert.equal(spent(cold), null, 'cold damaged view has no past amount to display');
  assert.equal(spent(warm), 117, 'warm damaged view keeps the same-period card amount');
  assert.equal(creditLine(warm).spent.trust, 'estimated', 'retained amount earns no stronger trust');
  assert.equal(warm.period.liveCurrentBalance, 488, 'warm view still publishes the newer Bills balance');
  assert.equal(creditLine(warm).activityObservedAt, '2026-09-20T18:00:00Z');
  assert.equal(warm.period.householdBudget.find(row => row.id === 'groceries').spent, 129,
    'independent budget spending includes the fresh Bills purchase');
  assert.deepEqual(warm.advice.currentPeriodAction, cold.advice.currentPeriodAction,
    'the retained figure does not release any new actions');
  assert.deepEqual(warm.advice.paydayAllocation.extraDebt, cold.advice.paydayAllocation.extraDebt,
    'retained card display never drives extra-debt advice');
  assert.equal(spent(repaired), 128, 'a repaired refresh supersedes the held amount');
  assert.equal(creditLine(repaired).activityObservedAt, undefined);

  const noted = observeHeloc(70, 'card payment: HELOC', { receipt: true });
  const { period } = noted;
  // Bank ledger: $500 opening less one $70 debit. The receiving credit
  // reduces HELOC principal by $70 and creates no second Bills movement.
  assert.equal(period.liveCurrentBalance, 430);
  assert.equal(noted.observed.debts.find(debt => debt.id === 'heloc').balance, 5930);
  assert.equal(period.postedBillsAccountMovements.complete, true);
  assert.deepEqual(period.postedBillsAccountMovements.movements.map(row => row.amount), [-70]);
  const paidBack = period.stackSummary.credit.lines.find(line => line.id === 'heloc').paidBack;
  assert.deepEqual([paidBack.amount, paidBack.trust], [70, 'calculated']);
  const bill = noted.advice.currentPeriodAction.bills.filter(row => row.id === 'heloc-minimum');
  assert.equal(bill.length, 1);
  assert.deepEqual([bill[0].actual, bill[0].remaining, bill[0].settlement], [70, 0, 'represented']);
  // Plan ledger: $1,000 payroll minus the $25 card minimum, $70 HELOC
  // minimum and $150 groceries hold. Add $500 for the planned close.
  assert.equal(period.predictedEndingBalance, 755, 'the HELOC payment adds no duplicate transfer deduction');
  assert.equal(period.plannedPeriodClose, 1255);
  assert.equal(period.predictedEndingBalanceTerms.heldOutflowSpending, undefined);
  assert.equal(period.plannedPeriodCloseTerms.heldOutflowSpending, undefined);
  assert.equal(period.heldOutflowsToConfirm, undefined);

  const partial = observeHeloc(50, 'card payment: HELOC (by amount)');
  const partialBill = partial.advice.currentPeriodAction.bills.find(row => row.id === 'heloc-minimum');
  assert.deepEqual([partialBill.actual, partialBill.remaining, partialBill.minimumCoverage.trust], [50, 20, 'estimated']);
  assert.equal(partial.period.predictedEndingBalanceTerms.heldOutflowSpending, undefined);

  // Start from the observed Bills cash after each full debit. Add the $1,000
  // payroll and reserve $25 for Travel Visa and $150 for groceries. With the
  // $70 HELOC minimum fully met, none of it is still owed after the debit.
  for (const { debits, billsCash, paid, excess, heldRows, remainder, close } of [
    { debits: [300], billsCash: 200, paid: 300, excess: 230, heldRows: [230], remainder: 525, close: 1025 },
    { debits: [70, 100], billsCash: 330, paid: 170, excess: 100, heldRows: [100], remainder: 655, close: 1155 },
    { debits: [50, 60], billsCash: 390, paid: 110, excess: 40, heldRows: [40], remainder: 715, close: 1215 },
    { debits: [100.03, 90.02], billsCash: 309.95, paid: 190.05, excess: 120.05, heldRows: [30.03, 90.02],
      remainder: 634.95, close: 1134.95 },
  ]) {
    const result = observeHeloc(debits, 'card payment: HELOC', { receipt: true });
    const { period: active, advice } = result;
    const minimum = advice.currentPeriodAction.bills.find(row => row.id === 'heloc-minimum');
    assert.equal(active.liveCurrentBalance, billsCash);
    assert.equal(active.stackSummary.credit.lines.find(line => line.id === 'heloc').paidBack.amount, paid);
    assert.equal(active.postedBillsAccountMovements.complete, true);
    assert.deepEqual(active.postedBillsAccountMovements.movements.map(row => row.amount), debits.map(amount => -amount));
    assert.deepEqual([minimum.actual, minimum.remaining, minimum.minimumCoverage.covered], [paid, 0, 70]);
    assert.equal(active.predictedEndingBalance, remainder, 'every dollar of the HELOC debit is deducted once');
    assert.equal(active.plannedPeriodClose, close);
    assert.equal(advice.payPeriodViews.find(view => view.timelineOffset === 1).opening, close);
    assert.equal(active.predictedEndingBalanceTerms.heldOutflowSpending, excess);
    assert.equal(active.plannedPeriodCloseTerms.heldOutflowSpending, excess);
    assert.equal(active.heldOutflowsToConfirm.total, excess);
    assert.deepEqual(active.heldOutflowsToConfirm.recon.map(row => row.amount), heldRows);
  }

  const unmatched = observeHeloc(43, null);
  assert.equal(unmatched.advice.currentPeriodAction.bills.find(row => row.id === 'heloc-minimum').remaining, 70);
  assert.equal(unmatched.period.predictedEndingBalanceTerms.heldOutflowSpending, 43);
  assert.deepEqual(unmatched.period.heldOutflowsToConfirm.recon.map(row => row.amount), [43]);
  const conflicting = observeHeloc(43, 'card payment: HELOC\ncard payment: Travel Visa');
  assert.equal(conflicting.period.predictedEndingBalanceTerms.heldOutflowSpending, 43);
  const noMinimum = observeHeloc(70, 'card payment: HELOC', { minimum: false });
  assert.equal(noMinimum.period.predictedEndingBalanceTerms.heldOutflowSpending, 70);
  const ambiguousMinimum = observeHeloc(70, 'card payment: HELOC', { secondMinimum: true });
  assert.equal(ambiguousMinimum.period.bills.filter(row => row.stackBillDebtId === 'heloc').length, 2);
  assert.equal(ambiguousMinimum.period.predictedEndingBalanceTerms.heldOutflowSpending, 70);
  const inferred = observeHeloc(70, null, { receipt: true });
  assert.equal(inferred.period.predictedEndingBalanceTerms.heldOutflowSpending, 70);

  const paybackNote = 'card payment: HELOC';
  const first = observeHeloc(164, paybackNote);
  const firstPacket = first.observed.liveOverlay.currentPeriodActuals;
  const proofs = Forecast.nextProvedPayerReceipts(firstPacket.transactions, []);
  assert.equal(proofs.length, 1);
  assert.equal(proofs[0].cardId, 'heloc');
  const retained = Memory.sourceInputs({ ...first.input.payload, provedPayerReceipts: proofs });
  const laterInput = structuredClone(first.input);
  laterInput.payload.fetchedAt = '2026-09-20T19:00:00Z';
  const repeated = publish({ ...laterInput, provedPayerReceipts: retained.provedPayerReceipts });
  laterInput.payload.transactions[0].notes = null;
  const refreshed = publish({ ...laterInput, provedPayerReceipts: retained.provedPayerReceipts });
  const laterPayer = refreshed.observed.liveOverlay.currentPeriodActuals.transactions.find(row => row.amount === 164);
  assert.equal(laterPayer.cardPaymentNoteDestination, undefined);
  assert.equal(laterPayer.provedPayerReceipt.coverageRef, proofs[0].coverageRef);
  assert.equal(laterPayer.coverageRef, proofs[0].coverageRef);

  function assertHelocCash(result, { bank, movements, paid, covered, held, close }) {
    const { period: view, advice } = result;
    assert.equal(view.liveCurrentBalance, bank);
    assert.equal(view.postedBillsAccountMovements.complete, true);
    assert.deepEqual(view.postedBillsAccountMovements.movements.map(row => row.amount), movements);
    const credit = view.stackSummary.credit.lines.find(line => line.id === 'heloc');
    assert.deepEqual([credit.paidBack.amount, credit.paidBack.trust], [paid, 'calculated']);
    const minimum = advice.currentPeriodAction.bills.find(row => row.id === 'heloc-minimum');
    assert.equal(minimum.minimumCoverage.covered, covered);
    assert.equal(view.predictedEndingBalanceTerms.heldOutflowSpending ?? 0, held);
    assert.equal(view.plannedPeriodCloseTerms.heldOutflowSpending ?? 0, held);
    assert.equal(view.heldOutflowsToConfirm?.total ?? 0, held);
    assert.deepEqual(view.heldOutflowsToConfirm?.recon.map(row => row.amount) ?? [], held ? [held] : []);
    assert.equal(view.predictedEndingBalance, close - 500);
    assert.equal(view.plannedPeriodClose, close);
    assert.equal(advice.payPeriodViews.find(row => row.timelineOffset === 1).opening, close);
  }

  // Bank cash after the debit, plus payroll $1,000, less Travel Visa $25
  // and groceries $150. The single HELOC minimum is already met.
  const sameDebit = { bank: 336, movements: [-164], paid: 164, covered: 70, held: 94, close: 1161 };
  const grouped = observeHeloc(164, paybackNote, { receipt: true, grouped: true });
  const groupedPayer = grouped.observed.liveOverlay.currentPeriodActuals.transactions.find(row => row.amount === 164);
  assert(groupedPayer.parentId && !groupedPayer.isGroup, 'observer retained the qualified payment child');
  for (const view of [first, repeated, refreshed, grouped]) assertHelocCash(view, sameDebit);
  const withoutProof = publish(laterInput);
  assert.equal(withoutProof.period.predictedEndingBalanceTerms.heldOutflowSpending, 164);
  assert.equal(withoutProof.advice.currentPeriodAction.bills.find(row => row.id === 'heloc-minimum').remaining, 70);

  const competing = observeHeloc(164, paybackNote, { bill: 'linked' });
  const competingPacket = competing.observed.liveOverlay.currentPeriodActuals;
  assert(competingPacket.representedActuals.some(row => row.id === ordinaryBillId
    && row.transactionId === competingPacket.transactions.find(tx => tx.amount === 164).id));
  assert.equal(competing.advice.currentPeriodAction.bills.find(row => row.id === ordinaryBillId).actual, 164);
  // The represented bill owns this debit in the cash plan. The assigned
  // HELOC reserve stays $70 while the inherited settlement claims compete.
  assertHelocCash(competing, { ...sameDebit, held: 0, close: 1091 });
  const billOnly = observeHeloc(164, null, { bill: 'linked' });
  assert.equal(billOnly.period.plannedPeriodClose, 1091);
  assert.equal(billOnly.advice.currentPeriodAction.bills.find(row => row.id === 'heloc-minimum').remaining, 70);

  const separatePayments = observeHeloc(164, paybackNote, { bill: 'separate' });
  assertHelocCash(separatePayments, { ...sameDebit, bank: 172, movements: [-164, -164], close: 997 });
  const distinctHeloc = observeHeloc([164, 93], paybackNote, { bill: 'linked' });
  // The bill-linked debit consumes none of the minimum cap used here.
  assertHelocCash(distinctHeloc, { bank: 243, movements: [-164, -93], paid: 257, covered: 70, held: 23, close: 1068 });

  // A dated negative Bills balance preserves independent card coverage.
  const noCharges = observe('2026-09-20', []);
  const shortfall = observe('2026-09-20', [], input => {
    input.payload.accounts[0].balance = -4;
  });
  assert.equal(noCharges.coverage.status, 'ready');
  assert.equal(shortfall.period.liveCurrentBalance, -4, 'known bank balance survives');
  assert.equal(shortfall.coverage.status, 'ready');
  assert.equal(shortfall.coverage.estimateBasis, 'card-bills-backing-shortfall');
  assert.equal(shortfall.coverage.reservedCash, 0);
  assert.equal(shortfall.period.fromTodayFunding.availableNow, 0);

  console.log('Habits household: four dates, warm and cold issuer-sync recovery, and known Bills shortfall passed.');
} finally {
  fs.readFileSync = read;
}
