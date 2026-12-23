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
    // One purchase, pending then settled: the bank gives both rows its own description (#1711 pairs a hold with its
    // settlement only on that description, an equal amount and a posting 0-3 days later).
    ['card', 37, '2026-09-20', 'purchase', { id: 81002, is_pending: true, original_name: 'INVENTED GROCER 0371' }],
    ['card', 37, '2026-09-21', 'purchase', { id: 81003, pending_transaction_id: 81002, original_name: 'INVENTED GROCER 0371' }],
    ['card', 52, '2026-10-03', 'purchase', { id: 81004 }],
    ['card', 31, '2026-10-18', 'purchase', { id: 81005 }],
  ];
  const views = [
    { date: '2026-09-20', start: '2026-09-18', spent: 117, posted: 480 },
    { date: '2026-09-21', start: '2026-09-18', spent: 117, posted: 517 },
    { date: '2026-10-03', start: '2026-10-02', spent: 52, posted: 569 },
    { date: '2026-10-18', start: '2026-10-16', spent: 31, posted: 600 },
  ];

  // Every [next period's opening, this planned close] below, checked together at the end.
  const nextOpenings = [];
  const ordinaryBillId = 'invented-lamp';
  const recurringId = 84;

  function observeHeloc(amounts, notes, { receipt = false, minimum = true, secondMinimum = false,
    grouped = false, bill = null, deposit = false } = {}) {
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
    if (deposit) debits.push(['bills', -1000, '2026-09-18', 'cash', { id: 81900, payee: 'Invented payroll',
      original_name: 'INVENTED PAYROLL', category_name: 'Income' }]);
    return observe(day, debits, input => {
      if (deposit) input.identity.rules.push({ eventId: 'payroll', atlasAccountId: 'chequing-a', direction: 'credit',
        payeePattern: 'Invented payroll' });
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
    nextOpenings.push([advice.payPeriodViews.find(view => view.timelineOffset === 1).opening, close]);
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
  // OD-044: a debit with no note, matched by one equal receipt on the HELOC, counts toward it, no stronger than estimated.
  // It pays the $70 minimum, so nothing is held: $500 + $1,000 - $70 - $25 - $150 = $1,255, as with the note.
  assert.equal(inferred.period.predictedEndingBalanceTerms.heldOutflowSpending, undefined);
  assert.equal(inferred.period.heldOutflowsToConfirm, undefined);
  assert.equal(inferred.period.liveCurrentBalance, 430);
  assert.equal(inferred.period.plannedPeriodClose, 1255);
  const inferredBill = inferred.advice.currentPeriodAction.bills.find(row => row.id === 'heloc-minimum');
  assert.deepEqual([inferredBill.actual, inferredBill.remaining, inferredBill.minimumCoverage.trust], [70, 0, 'estimated']);
  const inferredPaid = inferred.period.stackSummary.credit.lines.find(line => line.id === 'heloc').paidBack;
  assert.deepEqual([inferredPaid.amount, inferredPaid.trust], [70, 'estimated']);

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

  function assertHelocCash(result, { bank, movements, paid, covered, held, close, nextOpening = close }) {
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
    nextOpenings.push([advice.payPeriodViews.find(row => row.timelineOffset === 1).opening, nextOpening]);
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

  function refreshWithoutPayerNote(initial, edit = () => {}) {
    const packet = initial.observed.liveOverlay.currentPeriodActuals;
    const proof = Forecast.nextProvedPayerReceipts(packet.transactions, []);
    const input = structuredClone(initial.input);
    input.payload.fetchedAt = '2026-09-20T19:00:00Z';
    for (const debit of input.payload.transactions) debit.notes = null;
    input.provedPayerReceipts = Memory.sourceInputs({
      ...initial.input.payload, provedPayerReceipts: proof,
    }).provedPayerReceipts;
    edit(input);
    return publish(input);
  }

  const firstLinkedPayer = competingPacket.transactions.find(row => row.amount === 164);
  const carriedLinked = refreshWithoutPayerNote(competing);
  const carriedPacket = carriedLinked.observed.liveOverlay.currentPeriodActuals;
  const carriedLinkedPayer = carriedPacket.transactions.find(row => row.amount === 164);
  assert.equal(carriedLinkedPayer.coverageRef, firstLinkedPayer.coverageRef);
  assert.equal(carriedLinkedPayer.provedPayerReceipt.coverageRef, firstLinkedPayer.coverageRef);
  assert.deepEqual(carriedLinkedPayer.helocRecurringBillOverlap, { id: ordinaryBillId, date: '2026-09-20' });
  assert.equal(carriedLinkedPayer.representedBill, false);
  assert.equal(carriedPacket.representedActuals.some(row => row.id === ordinaryBillId), false);
  const carriedBill = carriedLinked.advice.currentPeriodAction.bills.find(row => row.id === ordinaryBillId);
  assert.notEqual(carriedBill.status, 'PAID');
  assert.deepEqual([carriedBill.settlement, carriedBill.actual, carriedBill.remaining], ['upcoming', 0, 164]);
  // Opening + payroll less other bills, groceries, the assigned recurring bill and the HELOC minimum.
  assertHelocCash(carriedLinked, { ...sameDebit, held: 0, close: 500 + 1000 - 25 - 150 - 164 - 70 });

  const noRecurringLink = refreshWithoutPayerNote(competing, input => {
    delete input.payload.transactions[0].recurring_id;
  });
  const wrongOccurrence = refreshWithoutPayerNote(competing, input => {
    input.data.plan.bills.find(row => row.id === ordinaryBillId).day = 21;
  });
  const competingItemOwners = refreshWithoutPayerNote(competing, input => {
    input.payload.recurringItems = { status: 'read', read: { unexpectedPaginationEvidence: false,
      items: [recurringId, recurringId + 1].map(providerId => ({ providerId, status: 'reviewed',
        matches: { expectedOccurrenceDates: [], missingTransactionDates: [],
          foundTransactions: [{ date: '2026-09-20', transactionId: input.payload.transactions[0].id }] } })) } };
  });
  for (const control of [noRecurringLink, wrongOccurrence, competingItemOwners]) {
    const packet = control.observed.liveOverlay.currentPeriodActuals;
    const payer = packet.transactions.find(row => row.coverageRef === firstLinkedPayer.coverageRef);
    assert.equal(payer.helocRecurringBillOverlap, undefined);
    assert.equal(payer.provedPayerReceipt.coverageRef, firstLinkedPayer.coverageRef);
    assert.equal(packet.representedActuals.some(row => row.id === ordinaryBillId), false);
    assertHelocCash(control, { ...sameDebit, close: 500 + 1000 - 25 - 150 - 164 - 164 });
  }
  assert.equal(wrongOccurrence.advice.currentPeriodAction.bills.find(row => row.id === ordinaryBillId).date, '2026-09-21');

  const conflict = refreshWithoutPayerNote(competing, input => {
    const otherId = 'invented-lighting';
    input.data.plan.bills.push({ ...input.data.plan.bills.find(row => row.id === ordinaryBillId), id: otherId });
    input.identity.rules.push({ eventId: otherId, atlasAccountId: 'chequing-a', direction: 'debit',
      lunchMoneyItemNames: ['Invented lighting'] });
    input.payload.transactions[0].notes = 'bill paid: Invented lighting';
  });
  const conflictPacket = conflict.observed.liveOverlay.currentPeriodActuals;
  const conflictPayer = conflictPacket.transactions.find(row => row.coverageRef === firstLinkedPayer.coverageRef);
  assert.equal(conflictPayer.provedPayerReceipt.coverageRef, firstLinkedPayer.coverageRef);
  assert.equal(conflictPayer.helocRecurringBillOverlap, undefined);
  assert.equal(conflictPacket.representedActuals.some(row => row.id === ordinaryBillId || row.id === 'invented-lighting'), false);
  assertHelocCash(conflict, { ...sameDebit, close: 500 + 1000 - 25 - 150 - 164 - 164 - 164 });

  const rivalDebit = refreshWithoutPayerNote(competing, input => {
    input.payload.transactions.push({ ...input.payload.transactions[0], id: 81175, payee: 'Invented lamp service',
      original_name: 'Invented lamp service', category_name: 'Utilities' });
    input.payload.accounts[0].balance -= 164;
  });
  const rivalPacket = rivalDebit.observed.liveOverlay.currentPeriodActuals;
  const rivalPayer = rivalPacket.transactions.find(row => row.coverageRef === firstLinkedPayer.coverageRef);
  assert.equal(rivalPayer.provedPayerReceipt.coverageRef, firstLinkedPayer.coverageRef);
  assert.equal(rivalPayer.helocRecurringBillOverlap, undefined);
  assert(rivalPacket.representedActuals.some(row => row.id === ordinaryBillId && row.transactionId !== rivalPayer.id));
  assertHelocCash(rivalDebit, { ...sameDebit, bank: 172, movements: [-164, -164], close: 997 });

  const competingAboveRange = refreshWithoutPayerNote(competing, input => {
    const rule = input.identity.rules.find(row => row.eventId === ordinaryBillId);
    rule.lunchMoneyItemNames = ['Invented lamp service'];
    const payer = input.payload.transactions[0];
    const rivals = [300, 310].map((amount, index) => ({
      id: 81180 + index, account_id: payer.account_id, date: payer.date, amount, currency: 'cad',
      payee: 'Invented lamp service', category_name: 'Utilities', is_pending: false, status: 'reviewed',
      notes: 'bill paid: Invented lamp service',
    }));
    input.payload.transactions.push(...rivals);
    input.data.plan.startingCash.breakdown.find(row => row.id === 'chequing-a').value += 1000;
    input.payload.accounts[0].balance += 1000 - 300 - 310;
  });
  const aboveRangePacket = competingAboveRange.observed.liveOverlay.currentPeriodActuals;
  const aboveRangePayer = aboveRangePacket.transactions.find(row => row.coverageRef === firstLinkedPayer.coverageRef);
  assert.equal(aboveRangePayer.provedPayerReceipt.coverageRef, firstLinkedPayer.coverageRef);
  assert.equal(aboveRangePayer.helocRecurringBillOverlap, undefined, 'competing bill debits cannot clear the HELOC hold');
  assert.equal(aboveRangePacket.representedActuals.some(row => row.id === ordinaryBillId), false);
  assert.deepEqual(competingAboveRange.period.postedBillsAccountMovements.movements.map(row => row.amount).sort((a, b) => a - b),
    [-310, -300, -164]);
  assert.equal(competingAboveRange.period.liveCurrentBalance, 1500 - 164 - 300 - 310);
  assert.equal(competingAboveRange.period.heldOutflowsToConfirm?.total, 164 - 70);

  const carriedDistinct = refreshWithoutPayerNote(distinctHeloc);
  assertHelocCash(carriedDistinct, { bank: 243, movements: [-164, -93], paid: 257, covered: 70, held: 23, close: 1068 });

  const mixedInput = structuredClone(competing.input);
  const reserve = world([], { reserveSavings: true, savingsOpening: 261, asOf: mixedInput.asOf });
  const retailId = 'invented-savings-retail';
  const tagId = 731;
  mixedInput.data.plan.commitments.push({ id: retailId, label: 'Invented retail goal',
    date: '2026-10-11', amount: 100, confidence: 'confirmed', flexibility: 'required', sinkingFund: true });
  mixedInput.accountMap.savingsLinks = { version: 1, anchorRevision: 1, links: [{ tagId: String(tagId),
    goalRef: { kind: 'commitment', id: retailId }, occurrenceDate: '2026-10-11',
    effectiveFrom: '2026-09-18', effectiveThrough: '2026-10-25' }] };
  mixedInput.payload.tags.push({ id: tagId, name: 'Invented retail tag' });
  mixedInput.data.plan.savingsEarmarks = reserve.data.plan.savingsEarmarks;
  mixedInput.data.plan.savingsPoolObservation = reserve.data.plan.savingsPoolObservation;
  mixedInput.data.plan.startingCash.heldElsewhere = reserve.data.plan.startingCash.heldElsewhere;
  mixedInput.accountMap.mappings.find(row => row.canonical.id === 'savings').atlasRole = 'household-reserve';
  mixedInput.accountMap.mappings.push(reserve.accountMap.mappings.find(row => row.canonical.id === 'savings-dont-touch'));
  mixedInput.payload.accounts.push(reserve.payload.accounts.find(row => row.id === 3006));
  mixedInput.payload.transactions[0].tags = [tagId];
  mixedInput.data.plan.startingCash.breakdown.find(row => row.id === 'savings').value = 300;
  mixedInput.payload.accounts[2].balance = 300 - 50 + 11;
  mixedInput.payload.accounts.find(row => row.id === 3007).balance = 6000 - 164;
  const taggedRow = { currency: 'cad', payee: 'Invented merchant', original_name: 'Invented merchant',
    notes: null, is_pending: false, status: 'reviewed', tags: [tagId] };
  mixedInput.payload.transactions.push(
    { ...taggedRow, id: 81201, account_id: 3003, date: '2026-09-19', amount: 50 },
    { ...taggedRow, id: 81202, account_id: 3003, date: '2026-09-20', amount: -11 },
    { ...taggedRow, id: 81203, account_id: 3007, date: '2026-09-20', amount: -164,
      payee: 'EF789 TFR-FR 1111111', original_name: 'EF789 TFR-FR 1111111' },
  );
  const taggedBefore = publish(mixedInput);
  const taggedAfter = refreshWithoutPayerNote(taggedBefore);
  const taggedNoLink = refreshWithoutPayerNote(taggedBefore, input => {
    delete input.payload.transactions[0].recurring_id;
  });
  const taggedCosts = [];
  for (const result of [taggedBefore, taggedAfter, taggedNoLink]) {
    const { advice, observed } = result;
    const packet = observed.liveOverlay.currentPeriodActuals;
    const payer = packet.transactions.find(row => row.atlasAccountId === 'chequing-a' && row.amount === 164);
    assert.equal(payer.coverageRef, firstLinkedPayer.coverageRef);
    assert.equal(payer.provedPayerReceipt?.coverageRef, result === taggedBefore ? undefined : payer.coverageRef);
    assert.deepEqual(payer.helocRecurringBillOverlap,
      result === taggedAfter ? { id: ordinaryBillId, date: '2026-09-20' } : undefined);
    const receipt = packet.transactions.find(row => row.accountRole === 'heloc');
    assert.equal(receipt.internalTransferIdentity, true);
    const retail = Forecast.savingsLinkTarget.taggedEvidence(observed.plan, mixedInput.asOf, packet);
    assert.deepEqual(retail.evidence.map(row => [row.direction, row.state]), [['charge', 'posted'], ['refund', 'posted']]);
    const funding = Forecast.savingsFundingPublication(advice.savingsFunding, { asOf: mixedInput.asOf, advice });
    const item = funding.rows.find(row => row.key === 'commitment:' + retailId);
    assert.equal(item.commitmentCost.taggedSpend.amount, 50 - 11);
    assert.equal(item.commitmentCost.taggedSpend.recon.length, 2);
    assert.equal(item.commitmentCost.confirmedLinkedPaid?.amount ?? null, null);
    taggedCosts.push(item.commitmentCost);
  }
  assert.deepEqual(taggedCosts[1], taggedCosts[0]);
  assert.deepEqual(taggedCosts[2], taggedCosts[0]);
  const mixedCash = { ...sameDebit, nextOpening: null };
  assertHelocCash(taggedBefore, { ...mixedCash, held: 0, close: 500 + 1000 - 25 - 150 - 164 - 70 });
  assertHelocCash(taggedAfter, { ...mixedCash, held: 0, close: 500 + 1000 - 25 - 150 - 164 - 70 });
  assertHelocCash(taggedNoLink, { ...mixedCash, close: 500 + 1000 - 25 - 150 - 164 - 164 });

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

  assert.equal(nextOpenings.length, 21, 'every next opening above was read');
  // ARCHITECTURE.md, "Owner simplification (2026-10-15)": "Unknown sweep means unknown dependent Budget openings". In every household
  // above the $1,000 pay of Sep 18 has not reached Bills by Sep 20, so what moves on the next payday is unknown and the next opening
  // is a blank: never this planned close, never 0.
  for (const [opening, close] of nextOpenings) assert.equal(opening, null, 'no pay yet: the next opening is blank, not ' + close);
  // The same household with the pay in Bills and no HELOC payment yet. By hand: $500 + $1,000 - $25 - $70 - $150 = $1,255 is left. The
  // whole remainder, opening cash included, moves on the next payday ("S1 amendment", 2026-10-14), so the next period opens at $0.
  const paid = observeHeloc([], null, { deposit: true });
  assert.deepEqual([paid.period.liveCurrentBalance, paid.period.plannedPeriodClose, paid.period.paydaySweep,
    paid.advice.payPeriodViews.find(row => row.timelineOffset === 1).opening], [1500, 1255, 1255, 0], 'pay received: the sweep and the next opening are known');

  console.log('Habits household: four dates, warm and cold issuer-sync recovery, and known Bills shortfall passed.');
} finally {
  fs.readFileSync = read;
}
