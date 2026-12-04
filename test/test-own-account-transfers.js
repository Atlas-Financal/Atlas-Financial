'use strict';

// Invented ledger through the observer, Forecast's Budget entry point, the
// saved-close category drawing (public/stack-saved-close.js) and the Stack page.
// Dollar expectations are from the ledger below.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../public/forecast');
const O = require('../scripts/provider-observe');
const fx = require('./fixtures/bills-period-end-balance-data');
const { loadStackPage } = require('./lib/budget-page-harness');

const EARLIER = '2026-08-13';
const DAY = '2026-08-18';
const BILLS = 'chequing-a', WEEKLY = 'chequing-b', SAVINGS = 'savings';
const accountMap = { mappings: [BILLS, WEEKLY, SAVINGS].map(id => ({
  providerAccountId: 'fake-' + id, canonical: { collection: 'cash', id },
  atlasRole: id === SAVINGS ? 'household-reserve' : 'household-cash',
})).concat(
  { providerAccountId: 'fake-external', atlasRole: 'household-external' },
  { providerAccountId: 'fake-travelvisa', atlasRole: 'revolving-credit', canonical: { collection: 'debts', id: 'travelvisa' } },
  { providerAccountId: 'fake-heloc', atlasRole: 'heloc', canonical: { collection: 'debts', id: 'heloc' } },
) };
const ledger = (id, account, date, amount, originalName, fields = {}) => ({
  providerTransactionId: id, providerAccountId: 'fake-' + account, date, amount,
  originalName, payee: originalName, pending: false, currency: 'cad',
  savingsPostingEvidence: 'posted', categoryLabel: 'Payment, Transfer', ...fields,
});
const learningPair = [
  ledger('history-out', BILLS, EARLIER, 41, 'AA101 TFR-TO FAKE-WEEK-5274'),
  ledger('history-in', WEEKLY, EARLIER, -41, 'AA101 TFR-FR FAKE-BILLS-1063'),
];
const debit = ledger('new-out', BILLS, DAY, 26, 'AA101 TFR-TO FAKE-WEEK-5274');
const credit = ledger('new-in', WEEKLY, DAY, -26, 'AA101 TFR-FR FAKE-BILLS-1063', {
  isIncome: true, categoryLabel: 'Income',
});
const grocery = ledger('food', BILLS, DAY, 12, 'Invented Market', { categoryLabel: 'Groceries' });
const bill = ledger('required', BILLS, DAY, 17.23, 'Invented Required Payment', { categoryLabel: 'Loan Payment' });
const externalIncome = ledger('external-income', BILLS, DAY, -9, 'Invented External Income', { isIncome: true });

// Posted debits the Budget lists under Other spending because they fit no other row (D6).
const otherDebitsOf = view => view.householdBudget.find(row => row.id === 'other-spending').recon
  .filter(row => row.reclassifiedCashDebit === true).map(row => row.amount);

function observe(rows, { manualIssuerOnly = false, ...options } = {}) {
  const data = fx.requirementsServed();
  data.plan.bills[0].date = DAY;
  const observationMap = manualIssuerOnly
    ? { mappings: accountMap.mappings.filter(mapping => mapping.atlasRole !== 'revolving-credit') }
    : accountMap;
  // Isolate an issuer payment with no revolving transaction feed. Any
  // unavailable card-coverage dependency would mask the Bills-close defect.
  if (manualIssuerOnly) {
    delete data.plan.cardPurchaseCoverage;
    data.debts = [];
  }
  const addPosted = (id, value) => {
    data.plan.startingCash.breakdown.find(row => row.id === id).value = value;
    data.liveOverlay.observedCash.accounts.find(row => row.id === id).value = value;
  };
  // Both snapshots include the source debit. Weekly receives $26 only
  // after the provider reports its receiving leg as posted.
  const postedNewLeg = (id, account) => rows.find(row => row.providerTransactionId === id
    && row.providerAccountId === 'fake-' + account && row.savingsPostingEvidence === 'posted')?.amount || 0;
  addPosted(BILLS, 621 - 12 - 17.23 + 9 - postedNewLeg('new-out', BILLS));
  addPosted(WEEKLY, 100 - postedNewLeg('new-in', WEEKLY));
  const transactions = [...rows, grocery, bill, externalIncome];
  const report = {
    fetchedAt: fx.AS_OF + 'T18:00:00Z',
    transactionWindow: { startDate: EARLIER, endDate: fx.AS_OF, complete: true },
    pendingCoverage: { complete: true, basis: O.PENDING_COVERAGE_BASIS, status: 'complete' },
    transactions, collapsedTransactions: transactions,
    representedEventCandidates: [
      { id: 'payroll', date: fx.START, observedAmount: -1077.37 },
      { id: 'service', date: DAY, observedAmount: 17.23, transactionId: 'required' },
    ],
  };
  const packet = O.sanitizedCurrentPeriodActuals(report, { asOf: fx.AS_OF, plan: data.plan, accountMap: observationMap, ...options });
  data.liveOverlay.currentPeriodActuals = packet;
  const opts = F.budgetRecommendInputs(data, {});
  const advice = F.recommend(data.plan, fx.AS_OF, opts);
  const view = advice.payPeriodViews.find(v => v.role === 'active');
  const action = F.currentPeriodAction(data.plan, fx.AS_OF, opts);
  const movements = action.internalMovements.filter(movement => movement.date >= fx.START);
  const classify = tx => F.classifyCurrentPeriodTransaction(tx, data.plan, opts);
  return { data, advice, view, packet, movements, classify };
}

const single = observe([...learningPair, debit]);
const paired = observe([...learningPair, debit, credit]);
for (const { view, packet, movements } of [single, paired]) {
  assert.equal(movements.length, 1);
  assert.equal(movements[0].householdIncome, 0);
  assert.equal(movements[0].householdConsumption, 0);
  assert.equal(movements[0].destinationAccountId, WEEKLY);
  assert.equal(view.otherIncome.amount, 9);
  assert.equal(view.householdBudget.find(row => row.id === 'groceries').spent, 12);
  assert.equal(view.bills.filter(row => row.id === 'service' && row.actual === 17.23).length, 1);
  assert.equal(view.periodBillLoad, 17.23);
  assert.equal(view.predictedEndingBalanceTerms.heldOutflowSpending ?? 0, 0);
  assert.equal(view.billsAccountPeriodBalance.status, 'ready');
  assert.equal(view.billsAccountPeriodBalance.observedCash, 574.77);
  assert.equal(view.billsAccountPeriodBalance.household.weeklyFunding, 26);
  // $574.77 posted + $263.19 remaining income - ($100.40 target - $38
  // funded from Bills) - $9.41 planned commitment.
  assert.equal(view.billsAccountPeriodBalance.amount, 766.15);
  assert.equal(view.postedBillsAccountMovements.movements.filter(row => row.amount === -26).length, 1);
  assert.ok(!/FAKE-WEEK-5274|FAKE-BILLS-1063/.test(JSON.stringify(packet)));
}
assert.equal(single.movements[0].destinationDate, null);
assert.equal(single.movements[0].destinationTransactionId, null);
assert.equal(single.movements[0].householdAssetDelta, null);
assert.equal(single.view.balanceAfterDeductions, paired.view.balanceAfterDeductions);
assert.equal(paired.movements[0].sourceTransactionId, single.movements[0].sourceTransactionId);
assert.ok(paired.movements[0].destinationTransactionId);
assert.equal(paired.movements[0].householdAssetDelta, 0);

const pendingCredit = { ...credit, pending: true, savingsPostingEvidence: 'pending' };
const pendingCash = observe([...learningPair, debit, pendingCredit]);
assert.equal(pendingCash.movements.length, 1);
assert.equal(pendingCash.movements[0].destinationTransactionId, null);
assert.equal(pendingCash.movements[0].householdAssetDelta, null);
assert.equal(pendingCash.view.billsAccountPeriodBalance.amount, single.view.billsAccountPeriodBalance.amount);
const competingReserveCredit = { ...credit, providerAccountId: 'fake-' + SAVINGS };
const reservePending = { ...competingReserveCredit, pending: true, savingsPostingEvidence: 'pending' };
const anotherPending = { ...pendingCredit, providerTransactionId: 'another-pending-in' };
for (const [label, receipts, posted, destination, weeklyFunding, close] of [
  ['other account', [reservePending], competingReserveCredit, SAVINGS, 0, 740.15],
  ['multiple receipts', [pendingCredit, anotherPending], credit, WEEKLY, 26, 766.15],
]) {
  const unsettled = observe([...learningPair, debit, ...receipts]);
  const packetReceipts = unsettled.packet.transactions.filter(tx => tx.date === DAY && tx.bankTfrReceipt === true);
  assert.equal(packetReceipts.filter(tx => tx.pending && tx.savingsPostingEvidence === 'pending').length, receipts.length, label);
  assert.equal(unsettled.movements.length, 0, label + ': no inferred destination');
  // Until its receiving leg posts, the debit fits no other row: it is a line item under Other spending (D6), not a separate held term.
  assert.ok(!unsettled.view.predictedEndingBalanceTerms.heldOutflowSpending, label);
  assert.deepEqual(otherDebitsOf(unsettled.view), [26], label);
  assert.equal(unsettled.view.billsAccountPeriodBalance.observedCash, 574.77, label);
  assert.equal(unsettled.view.billsAccountPeriodBalance.household.weeklyFunding, 0, label);
  assert.equal(unsettled.view.billsAccountPeriodBalance.amount, null, label);
  assert.ok(unsettled.view.billsAccountPeriodBalance.issues.some(issue => issue.code === 'unpaired-bills-transfer'), label);

  // The actual receipt posts. In the duplicate case the extra pending row
  // disappears, so it supplies no cash or extra settlement.
  const settled = observe([...learningPair, debit, posted]);
  assert.equal(settled.movements.length, 1, label);
  assert.equal(settled.movements[0].destinationAccountId, destination, label);
  assert.ok(settled.movements[0].destinationTransactionId, label);
  assert.equal(settled.view.billsAccountPeriodBalance.household.weeklyFunding, weeklyFunding, label);
  assert.equal(settled.view.billsAccountPeriodBalance.amount, close, label);
  assert.equal(settled.view.otherIncome.amount, 9, label);
}
const postedBesidePending = observe([...learningPair, debit, credit,
  { ...reservePending, providerTransactionId: 'reserve-pending-alternative' }]);
assert.equal(postedBesidePending.movements[0].destinationAccountId, WEEKLY);
assert.ok(postedBesidePending.movements[0].destinationTransactionId, 'an exact posted pair keeps its measurement');
assert.equal(postedBesidePending.view.billsAccountPeriodBalance.amount, paired.view.billsAccountPeriodBalance.amount);
const renamedCredit = { ...credit, originalName: 'Invented unrelated credit' };
const withRenamedCredit = observe([...learningPair, debit, renamedCredit]);
assert.equal(withRenamedCredit.movements.length, 1);
assert.equal(withRenamedCredit.movements[0].destinationTransactionId, null,
  'a displayed transfer descriptor alone cannot join a bank-proved outgoing leg');
assert.equal(observe([debit, credit]).movements.length, 1, 'first-seen suffix needs its matching receipt');
for (const originalName of [null, undefined, '  ']) {
  const onlyPayees = [{ ...debit, originalName }, { ...credit, originalName }];
  assert.ok(observe(onlyPayees).movements[0]?.destinationTransactionId, 'a legacy two-leg pair survives missing bank text');
}
for (const [label, rows] of [
  ['first-seen suffix', [debit]],
  ['later dated receipt', [debit, { ...credit, date: fx.AS_OF }]],
  ['unmapped receiving account', [debit, { ...credit, providerAccountId: 'fake-unknown' }]],
  ['external receiving account', [debit, { ...credit, providerAccountId: 'fake-external' }]],
  ['unconfirmed historical posting', [learningPair[0], { ...learningPair[1], savingsPostingEvidence: 'unknown' }, debit]],
  ['pending outgoing leg', [...learningPair, { ...debit, pending: true, savingsPostingEvidence: 'pending' }]],
  ['amount mismatch', [...learningPair, debit, { ...credit, amount: -27 }]],
  ['coincidental second source on same day', [debit, { ...debit, providerTransactionId: 'repeat' }, credit]],
  ['conflicting learned suffix', [...learningPair,
    ledger('conflict-out', BILLS, fx.START, 42, 'BB102 TFR-TO FAKE-WEEK-5274'),
    ledger('conflict-in', SAVINGS, fx.START, -42, 'BB102 TFR-FR FAKE-BILLS-1063'), debit]],
  ['generic card transfer', [...learningPair, { ...debit, originalName: 'AA101 TFR-TO C/C' }]],
  ['e-transfer', [...learningPair, { ...debit, originalName: 'SEND E-TFR FAKE-WEEK-5274' }]],
  ['cheque', [...learningPair, { ...debit, originalName: 'CHEQUE FAKE-WEEK-5274' }]],
  ['brokerage', [...learningPair, { ...debit, originalName: 'INVESTMENT BROKERAGE FAKE-WEEK-5274' }]],
]) {
  const result = observe(rows);
  assert.equal(result.movements.filter(row => row.date === DAY).length, 0, label);
  assert.equal(result.view.otherIncome.amount, 9, label);
}

const sourceRow = result => result.packet.transactions.find(tx => tx.atlasAccountId === BILLS && tx.date === DAY && tx.amount === 26);
const pendingDebit = { ...debit, pending: true, savingsPostingEvidence: 'pending' };
const pendingPair = observe([pendingDebit, pendingCredit]);
assert.equal(pendingPair.view.fromTodayFunding.status, 'ready');
assert.equal(pendingPair.movements.length, 0);
assert.equal(pendingPair.view.billsAccountPeriodBalance.observedCash, 600.77);
assert.equal(pendingPair.view.billsAccountPeriodBalance.household.weeklyFunding, 0);
assert.equal(pendingPair.view.billsAccountPeriodBalance.amount, null);
assert.ok(pendingPair.view.billsAccountPeriodBalance.issues.some(issue => issue.code === 'pending-bills-purpose-unconfirmed'));
const pendingHistory = observe([...learningPair.map(tx => ({ ...tx, pending: true, savingsPostingEvidence: 'pending' })), debit]);
assert.equal(sourceRow(pendingHistory).tfrCounterpartyAccountId, undefined, 'pending pairs cannot teach a later debit');
for (const account of ['savings', 'heloc']) {
  const conflictingPending = { ...pendingCredit, providerTransactionId: 'pending-contradiction', providerAccountId: 'fake-' + account };
  const result = observe([pendingDebit, pendingCredit, conflictingPending]);
  assert.equal(result.view.fromTodayFunding.status, 'unavailable');
  assert.match(result.view.fromTodayFunding.reason, /^Unresolved pending household-cash debits/);
  assert.equal(result.movements.length, 0);
}
// Replay fresh packets so an upstream coverage warning or a cached pairing
// cannot stand in for the pending encumbrance check.
function pendingFundingReadback(result, editTransactions) {
  const data = structuredClone(result.data);
  editTransactions(data.liveOverlay.currentPeriodActuals.transactions);
  const advice = F.recommend(data.plan, fx.AS_OF, F.budgetRecommendInputs(data, {}));
  return advice.payPeriodViews.find(v => v.role === 'active').fromTodayFunding;
}
const legacyPendingPair = pendingFundingReadback(pendingPair, txs => {
  for (const tx of txs.filter(row => row.tfrReference)) delete tx.savingsPostingEvidence;
});
assert.equal(legacyPendingPair.status, 'ready', 'legacy packets still have both explicit pending flags');
for (const direction of ['TO', 'FR']) {
  const unknown = pendingFundingReadback(pendingPair, txs => {
    txs.find(tx => tx.tfrDirection === direction).savingsPostingEvidence = 'unknown';
  });
  assert.match(unknown.reason, /^Unresolved pending household-cash debits/, direction);
}
const learnedPendingOnly = pendingFundingReadback(observe([pendingDebit]), txs => {
  txs.find(tx => tx.tfrDirection === 'TO').tfrCounterpartyAccountId = WEEKLY;
});
assert.match(learnedPendingOnly.reason, /^Unresolved pending household-cash debits/);

const pendingNonCash = observe([...learningPair, debit, { ...pendingCredit, providerAccountId: 'fake-heloc' }]);
const pendingHeloc = pendingNonCash.packet.transactions.find(tx => tx.accountRole === 'heloc');
assert.equal(pendingHeloc.pending, true);
assert.equal(pendingHeloc.savingsPostingEvidence, 'pending');
assert.equal(pendingHeloc.bankTfrReceipt, true);
assert.equal(sourceRow(pendingNonCash).tfrCounterpartyAccountId, undefined);
assert.equal(pendingNonCash.movements.length, 0);
assert.deepEqual(otherDebitsOf(pendingNonCash.view), [26], 'the unsettled debit is an Other spending line item (D6)');
assert.equal(pendingNonCash.view.billsAccountPeriodBalance.observedCash, 574.77);
assert.equal(pendingNonCash.view.billsAccountPeriodBalance.amount, null);
assert.ok(pendingNonCash.view.billsAccountPeriodBalance.issues.some(issue => issue.code === 'unpaired-bills-transfer'));
const pendingNonCashLater = observe([...learningPair, debit,
  { ...pendingCredit, providerAccountId: 'fake-heloc', date: fx.AS_OF }]);
assert.equal(sourceRow(pendingNonCashLater).tfrCounterpartyAccountId, WEEKLY);
assert.equal(pendingNonCashLater.movements[0].destinationTransactionId, null);
const displayOnlyReceipt = { ...learningPair[1], providerTransactionId: 'history-other-in',
  providerAccountId: 'fake-' + SAVINGS, originalName: null };
const ambiguous = observe([...learningPair, displayOnlyReceipt, debit]);
const unprovedDebit = observe([debit]);
const ambiguousPacket = { currentPeriodActuals: ambiguous.packet };
assert.equal(F.householdInternalMovements(ambiguous.data.plan, ambiguousPacket).length, 0);
assert.equal(sourceRow(ambiguous).tfrCounterpartyAccountId, undefined);
assert.deepEqual(otherDebitsOf(ambiguous.view), [26], 'the unsettled debit is an Other spending line item (D6)');
assert.equal(ambiguous.view.balanceAfterDeductions, unprovedDebit.view.balanceAfterDeductions);
assert.equal(ambiguous.view.billsAccountPeriodBalance.amount, null);
assert.ok(ambiguous.view.billsAccountPeriodBalance.issues.some(issue => issue.code === 'unpaired-bills-transfer'));

const issuerDebit = { ...debit, payee: 'MBNA PAYMENT' };
const issuerAlone = observe([issuerDebit], { manualIssuerOnly: true });
const issuerBesideReceipt = observe([issuerDebit, credit], { manualIssuerOnly: true });
for (const result of [issuerAlone, issuerBesideReceipt]) {
  assert.equal(sourceRow(result).cardPaymentDestination, 'mbna');
  assert.equal(result.classify(sourceRow(result)).kind, 'card-payment');
  assert.equal(result.movements.length, 0);
  assert.equal(result.view.billsAccountPeriodBalance.observedCash, 574.77);
  assert.equal(result.view.billsAccountPeriodBalance.household.weeklyFunding, 0);
  assert.equal(result.view.billsAccountPeriodBalance.amount, 740.15);
}

const unknownReceipt = { ...credit, savingsPostingEvidence: 'unknown' };
const receiptUnknown = observe([debit, unknownReceipt]);
const bothUnknown = observe([{ ...debit, savingsPostingEvidence: 'unknown' }, unknownReceipt]);
for (const result of [receiptUnknown, bothUnknown]) {
  assert.equal(result.packet.transactionCoverage, 'incomplete');
  assert.equal(result.movements.length, 0, 'an unknown leg cannot prove measured movement');
  assert.equal(result.view.billsAccountPeriodBalance.amount, null);
  assert.equal(result.view.otherIncome.amount, 9);
}
const pendingReadback = structuredClone(single.data);
const pendingPacket = pendingReadback.liveOverlay.currentPeriodActuals;
pendingPacket.transactionCoverage = 'incomplete';
pendingPacket.transactions.push({ ...receiptUnknown.packet.transactions.find(tx => tx.atlasAccountId === WEEKLY),
  id: 'invented-unknown-credit' });
const readbackOpts = F.budgetRecommendInputs(pendingReadback, {});
const stillOneLeg = F.currentPeriodAction(pendingReadback.plan, fx.AS_OF, readbackOpts).internalMovements
  .find(movement => movement.date === DAY);
assert.equal(stillOneLeg.destinationTransactionId, null, 'only the independently established source stays neutral');
assert.equal(stillOneLeg.destinationDate, null);
assert.equal(stillOneLeg.householdAssetDelta, null);
assert.equal(stillOneLeg.householdIncome, 0);
assert.equal(stillOneLeg.householdConsumption, 0);
assert.equal(F.recommend(pendingReadback.plan, fx.AS_OF, readbackOpts).defaultView.billsAccountPeriodBalance.amount, null);
const disputedPendingReadback = structuredClone(pendingReadback);
const reservePendingRow = observe([...learningPair, debit, reservePending]).packet.transactions
  .find(tx => tx.date === DAY && tx.atlasAccountId === SAVINGS && tx.bankTfrReceipt === true);
disputedPendingReadback.liveOverlay.currentPeriodActuals.transactions.push({
  ...reservePendingRow, id: 'invented-unknown-reserve', savingsPostingEvidence: 'unknown',
});
const disputedOpts = F.budgetRecommendInputs(disputedPendingReadback, {});
assert.ok(!F.householdInternalMovements(disputedPendingReadback.plan, disputedOpts).some(movement => movement.date === DAY),
  'contrary or competing uncertain receipts cannot reuse a previously learned cash destination');

for (const account of ['external', 'unknown', 'travelvisa', 'heloc']) {
  const result = observe([...learningPair, debit, { ...credit, providerAccountId: 'fake-' + account }]);
  assert.equal(result.movements.length, 0, account + ' vetoes the learned destination');
  assert.equal(sourceRow(result).tfrCounterpartyAccountId, undefined, account + ' invalidates the suffix');
}

const conflictingDate = '2026-08-15';
const conflictOut = ledger('conflict-out', BILLS, conflictingDate, 30, 'CC500 TFR-TO FAKE-WEEK-5274');
const conflictIn = ledger('conflict-in', SAVINGS, conflictingDate, -30, 'CC500 TFR-FR FAKE-BILLS-1063');
const conflictingReceipt = observe([...learningPair, conflictOut,
  { ...conflictIn, providerAccountId: 'fake-heloc' }, debit]);
assert.equal(conflictingReceipt.movements.length, 0, 'a historical non-cash receipt invalidates later suffix reuse');
assert.equal(sourceRow(conflictingReceipt).tfrCounterpartyAccountId, undefined);
for (const invalidReceipt of [
  { ...conflictIn, amount: null },
  { ...conflictIn, currencySettlementUnconfirmed: true },
  { ...conflictIn, currency: 'usd' },
]) {
  const incomplete = observe([...learningPair, conflictOut, invalidReceipt, debit]);
  assert.equal(incomplete.packet.transactionCoverage, 'incomplete');
  assert.equal(sourceRow(incomplete).tfrCounterpartyAccountId, undefined, 'an incomplete window cannot teach or reuse a suffix');
  assert.ok(!incomplete.movements.some(movement => movement.date === DAY));
}

const carriedProof = {
  coverageRef: sourceRow(single).coverageRef, account: BILLS, amountCents: 2600,
  cardId: 'travelvisa', trust: 'calculated',
};
for (const [row, field, options] of [
  [{ ...debit, minimumCategoryDebt: 'travelvisa', categoryLabel: 'Minimum payment - Travel Visa' }, 'minimumCategoryDebt'],
  [debit, 'provedPayerReceipt', { provedPayerReceipts: [carriedProof] }],
  [{ ...debit, payee: 'MBNA PAYMENT' }, 'cardPaymentDestination'],
  [{ ...debit, kind: 'card-payment', categoryLabel: 'Utilities' }, 'payingSideCardPaymentKind'],
  [{ ...debit, notes: 'card payment: Travel Visa' }, 'cardPaymentNoteDestination'],
]) {
  const protectedPayment = observe([...learningPair, row], options);
  assert.ok(sourceRow(protectedPayment)[field], field + ' must exercise incumbent card evidence');
  assert.equal(sourceRow(protectedPayment).tfrCounterpartyAccountId, undefined, field);
  assert.equal(protectedPayment.movements.length, 0, field);
  if (field === 'provedPayerReceipt') {
    assert.equal(protectedPayment.classify(sourceRow(protectedPayment)).reason, 'proved-payer-receipt');
  }
}
// The issuer and transfer descriptions cannot both be the original bank
// description. Exercise contradictory persisted flags at the Forecast reader.
for (const cardEvidence of [{ cardPaymentIdentity: true }, { kindHint: 'card-payment' }]) {
  const packet = structuredClone(single.packet);
  const source = sourceRow({ packet });
  Object.assign(source, cardEvidence);
  const action = F.currentPeriodAction(single.data.plan, fx.AS_OF, { currentPeriodActuals: packet });
  assert.ok(!action.internalMovements.some(movement => movement.date === DAY));
  assert.equal(F.classifyCurrentPeriodTransaction(source, single.data.plan, { currentPeriodActuals: packet }).kind, 'card-payment');
}

for (const generic of ['SAVINGS', 'ACCT', 'CHQ', 'LOC', 'CC', 'SAVINGS-ACCOUNT']) {
  const outgoing = ledger('history-out', BILLS, EARLIER, 41, 'AA101 TFR-TO ' + generic);
  const inbound = ledger('history-in', SAVINGS, EARLIER, -41, 'AA101 TFR-FR FAKE-BILLS-1063');
  const current = { ...debit, originalName: 'AA101 TFR-TO ' + generic };
  const unproved = observe([outgoing, inbound, current]);
  assert.equal(sourceRow(unproved).tfrCounterpartyAccountId, undefined, generic);
  assert.equal(unproved.movements.length, 0, generic);
}

const reservePrior = { ...learningPair[0], originalName: 'AA101 TFR-TO FAKE-RESERVE-4285' };
const reserveReceipt = { ...learningPair[1], providerAccountId: 'fake-' + SAVINGS };
const reserveDebit = { ...debit, originalName: 'AA101 TFR-TO FAKE-RESERVE-4285' };
const reserveCredit = { ...credit, providerAccountId: 'fake-' + SAVINGS };
for (const [rows, posted] of [[[reservePrior, reserveReceipt, reserveDebit], false],
  [[reservePrior, reserveReceipt, reserveDebit, reserveCredit], true]]) {
  const result = observe(rows);
  assert.equal(result.movements.length, 1);
  assert.equal(result.movements[0].destinationAccountId, SAVINGS);
  assert.equal(Boolean(result.movements[0].destinationTransactionId), posted);
  assert.equal(result.view.billsAccountPeriodBalance.household.weeklyFunding, 0);
  assert.equal(result.view.billsAccountPeriodBalance.amount, 740.15);
  assert.equal(result.view.otherIncome.amount, 9);
}
const rewritten = observe([...learningPair, { ...debit, originalName: 'Invented Shop', categoryLabel: 'Groceries' }]);
assert.equal(rewritten.movements.length, 0);
assert.equal(rewritten.view.householdBudget.find(row => row.id === 'groceries').spent, 38);
const unseenReceipt = observe([credit]);
assert.equal(unseenReceipt.classify(unseenReceipt.packet.transactions.find(row => row.amount === -26)).kind, 'transfer');
assert.equal(unseenReceipt.view.otherIncome.amount, 9);

// The saved-close category drawing the Stack page uses. The previous page's Bills closing card, which printed
// billsAccountPeriodBalance, was removed with that page (C1 S7); the published amounts are asserted above.
const drawing = (() => {
  const stub = () => ({ innerHTML: '', value: '', dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} },
    addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, appendChild() {}, replaceChildren() {} });
  const context = vm.createContext({ Forecast: F, console, setTimeout, clearTimeout, addEventListener() {},
    document: { getElementById: stub, querySelectorAll() { return []; }, addEventListener() {}, documentElement: { dataset: {}, style: {} } },
    localStorage: { getItem() { return null; }, setItem() {} }, location: { pathname: '/', search: '' } });
  context.window = context; context.matchMedia = () => ({ matches: false, addEventListener() {} });
  const script = name => fs.readFileSync(path.join(__dirname, '..', 'public', name + '.js'), 'utf8');
  vm.runInContext(script('app'), context); vm.runInContext('App.boot=()=>{};', context);
  for (const name of ['bill-detail', 'stack-boot', 'stack-saved-close']) vm.runInContext(script(name), context);
  return context;
})();
const renderBudget = vm.runInContext('householdBudgetCategoryHtml', drawing);
const category = view => view.householdBudget.find(row => row.id === 'groceries');
for (const { view } of [single, paired]) {
  const html = renderBudget(category(view));
  assert.match(html, /data-budget-spent-total="groceries">\$12\.00/);
  assert.equal((html.match(/household-budget-tx-payee/g) || []).length, 1);
  assert.match(html, /Invented Market/);
}

(async () => {
  const surplusText = async ({ data }) => {
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const printed = /data-source="stackSummary\.surplus\.amount">([^<]+)</.exec(page.blockHtml('waterfall'));
    assert.ok(printed, 'Stack must render the known surplus for the complete fixture');
    return printed[1];
  };
  assert.equal(await surplusText(ambiguous), await surplusText(unprovedDebit));
  assert.equal(await surplusText(issuerBesideReceipt), await surplusText(issuerAlone));
  for (const { data } of [single, paired]) {
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
    assert.equal(view.billsAccountPeriodBalance.amount, 766.15);
    assert.equal(view.otherIncome.amount, 9);
    assert.equal(category(view).spent, 12);
  }
  console.log('Own-account transfer proof passed (invented observer, Forecast and the Stack page).');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
