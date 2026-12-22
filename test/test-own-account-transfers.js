'use strict';

// Invented ledger through the observer, Forecast's Budget entry point, the
// saved-close category drawing (public/stack-saved-close.js) and the Stack page.
// Dollar expectations are from the ledger below.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('../public/forecast');
const Live = require('../scripts/live-plan');
const { world: aggregateWorld } = require('./fixtures/card-coverage-aggregate-world');
const { withInventedCards } = require('./lib/invented-card-evidence');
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

function observe(rows, { manualIssuerOnly = false, ...options } = {}) {
  const data = fx.requirementsServed();
  // SWITCH2 ruling 2026-12-18: the world's one declared card (travelvisa) carries a balance with no date, and the ledger below holds no
  // card activity, so the Credit deduction is unknown and Balance After Deductions is withheld. Give it a known dated 0 balance (no
  // activity) like the invented roster cards, so the transfer rows are the only thing the figures react to.
  data.debts = withInventedCards(data.meta.asOf, (data.debts || []).map(card => card.id === 'travelvisa'
    ? { ...card, balance: 0, pending: 0, evidenceDate: data.meta.asOf } : card));
  data.plan.bills[0].date = DAY;
  const observationMap = manualIssuerOnly
    ? { mappings: accountMap.mappings.filter(mapping => mapping.atlasRole !== 'revolving-credit') }
    : accountMap;
  // Isolate an issuer payment with no revolving transaction feed. Any
  // unavailable card-coverage dependency would mask the Bills-close defect.
  if (manualIssuerOnly) {
    delete data.plan.cardPurchaseCoverage;
    data.debts = withInventedCards(data.meta.asOf);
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
      // RE-POINT to the real shape (TL/coordinator ruling Dec 19; VERC-TRIAGE-C-DS and VERC-TRIAGE-C-EMBER item 1). The observer reads a
      // candidate's transaction link only from `providerTransactionId(s)` (provider-observe candidateTransactionIds); the field this suite
      // hand-wrote, `transactionId`, is never emitted by any producer and was silently ignored, leaving the debit
      // unlinked. The emitted link is `providerTransactionId`. The R46 section below tests the schedule-trust
      // path with an unlinked debit and with a note that names its bill.
      { id: 'service', date: DAY, observedAmount: 17.23, providerTransactionId: 'required' },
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
  assert.equal(unsettled.view.predictedEndingBalanceTerms.heldOutflowSpending, 26, label);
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

// The bank can date the two sides a day apart. The one posted receipt of the same reference in the household's own cash settles
// the debit; any other candidate, or a receipt that has not posted, leaves it unproved.
const NEXT_DAY = '2026-08-19';
const sourceAccountRow = result => result.packet.transactions.find(tx => tx.atlasAccountId === BILLS && tx.date === DAY && tx.amount === 26);
const nextDay = { ...credit, date: NEXT_DAY };
const dayApart = observe([debit, nextDay]);
assert.equal(dayApart.movements.length, 1, 'a day apart, one posted receipt: one movement');
assert.equal(dayApart.movements[0].destinationAccountId, WEEKLY);
assert.deepEqual([dayApart.movements[0].sourceDate, dayApart.movements[0].destinationDate], [DAY, NEXT_DAY]);
assert.equal(dayApart.view.balanceAfterDeductions, paired.view.balanceAfterDeductions);
assert.equal(dayApart.view.billsAccountPeriodBalance.amount, 766.15);
assert.equal(dayApart.view.billsAccountPeriodBalance.household.weeklyFunding, 26);
assert.equal(dayApart.view.otherIncome.amount, 9);
const inHeloc = { ...nextDay, providerTransactionId: 'heloc-in', providerAccountId: 'fake-heloc' };
// A destination an earlier pair proved is not undone by a receipt of another day that is not this transfer. The receipt on
// the line carries its own bank reference: with this transfer's reference the two proofs would disagree (below).
const otherReference = { ...inHeloc, originalName: 'BB202 TFR-FR FAKE-BILLS-1063' };
for (const other of [otherReference, { ...nextDay, amount: -27 }]) {
  const proved = observe([...learningPair, debit, other]);
  const kept = proved.movements.filter(movement => movement.date === DAY);
  assert.equal(kept.length, 1);
  assert.deepEqual([kept[0].destinationAccountId, kept[0].destinationTransactionId], [WEEKLY, null]);
}
// OD-044, Amendment 3.3(2): the same reference on the line disputes the earlier pair. No transfer to Weekly is recorded.
const disputed = observe([...learningPair, debit, inHeloc]);
assert.equal(disputed.movements.filter(movement => movement.date === DAY).length, 0, 'two proofs disagree: no own transfer');
assert.equal(sourceAccountRow(disputed).cardPaymentCreditPair, undefined, 'two proofs disagree: no line payment');
for (const [label, rows] of [
  ['receipt in a line of credit', [debit, inHeloc]],
  ['another receipt in a line of credit', [debit, nextDay, inHeloc]],
  ['another pending receipt in a line of credit', [debit, nextDay, { ...inHeloc, pending: true, savingsPostingEvidence: 'pending' }]],
  ['receipt outside the household', [debit, { ...nextDay, providerAccountId: 'fake-external' }]],
  ['receipt still pending', [debit, { ...nextDay, pending: true, savingsPostingEvidence: 'pending' }]],
  ['receipt posting unknown', [debit, { ...nextDay, savingsPostingEvidence: 'unknown' }]],
]) {
  const result = observe(rows);
  assert.equal(result.movements.length, 0, 'a day apart, ' + label);
  assert.equal(result.view.otherIncome.amount, 9, 'a day apart, ' + label);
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
assert.equal(pendingNonCash.view.predictedEndingBalanceTerms.heldOutflowSpending, 26);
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
assert.equal(ambiguous.view.predictedEndingBalanceTerms.heldOutflowSpending, 26);
assert.equal(ambiguous.view.balanceAfterDeductions, unprovedDebit.view.balanceAfterDeductions);
assert.equal(ambiguous.view.billsAccountPeriodBalance.amount, null);
assert.ok(ambiguous.view.billsAccountPeriodBalance.issues.some(issue => issue.code === 'unpaired-bills-transfer'));

const issuerDebit = { ...debit, payee: 'MBNA PAYMENT' };
const issuerAlone = observe([issuerDebit], { manualIssuerOnly: true });
const issuerBesideReceipt = observe([issuerDebit, credit], { manualIssuerOnly: true });
// The bank's own text says which card was paid. A payee typed over a bank text that names no card names none.
const bankNamedDebit = { ...issuerDebit, originalName: 'MBNA PAYMENT' };
const bankNamedAlone = observe([bankNamedDebit], { manualIssuerOnly: true });
const bankNamedBesideReceipt = observe([bankNamedDebit, credit], { manualIssuerOnly: true });
for (const [result, card] of [[issuerAlone, undefined], [issuerBesideReceipt, undefined], [bankNamedAlone, 'mbna'], [bankNamedBesideReceipt, 'mbna']]) {
  assert.equal(sourceRow(result).cardPaymentDestination, card);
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
  [issuerDebit, 'kindHint'],
  [bankNamedDebit, 'cardPaymentDestination'],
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

// D59 (TL-DECISIONS-OPEN.md:231-232): a schedule-trusted bill takes a posted debit
// "ONLY on a note naming the bill OR a merchant match backed by qualifying bill history".
// D64 (TL-DECISIONS-OPEN.md:251-252) keeps unsupported debits in Other.
// Invented world: 958.38 before one 17.23 debit on the bill's due day, a 25 card
// minimum and a 150 Budget pot. Amendment 3.7 (AMENDMENTS-EXPORT.md:304,313)
// counts the debit as 17.23 spent within that pot. The remaining hold is 132.77,
// so close = 958.38 - 17.23 - 25 - 132.77 = 783.38. The bill is Due in Stack,
// with a schedule-basis row and zero linked receipts. The debit funds the pot once.
// With the note naming the bill, the cash debit pays the bill, Other is zero and
// the full Budget pot remains held: 958.38 - 17.23 - 25 - 150 = 766.15.
const r46Rules = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'connectivity', 'transaction-identity.json'), 'utf8'))
  .rules.filter(rule => rule.settlesWhen === 'schedule-trust-on-due' && rule.eventId === 'youtube-premium');
assert.equal(r46Rules.length, 1, 'the shipped schedule-trust rule of the invented bill');
function observeScheduleTrust(debitAmount, debitEvidence = {}) {
  const input = aggregateWorld([['bills', debitAmount, '2026-09-19', 'purchase', { payee: 'Invented merchant', category_name: 'Subscriptions', ...debitEvidence }]], {
    identity: { rules: [{ ...r46Rules[0] }], billPaymentPayees: [] }, asOf: '2026-09-20',
    edit(w) {
      w.data.plan.bills = (w.data.plan.bills || []).concat([{ id: 'youtube-premium', label: 'Invented video', amount: 17.23, frequency: 'monthly',
        day: 19, firstDue: '2026-08-19', confidence: 'confirmed', payingAccount: 'chequing-a', householdObligation: true }]);
      w.payload.accounts[0].balance = Math.round((w.payload.accounts[0].balance + 458.38) * 100) / 100;
      for (const account of w.payload.accounts) account.last_fetch = w.asOf + 'T17:00:00Z';
    } });
  const { data } = Live.fromObservation({ ...input, periods: [] });
  const advice = F.recommend(data.plan, input.asOf, F.budgetRecommendInputs(data, {}));
  const view = advice.payPeriodViews.find(v => v.role === 'active');
  const occurrences = (data.liveOverlay.currentPeriodActuals.representedActuals || [])
    .filter(r => r.id === 'youtube-premium' && r.date === '2026-09-19');
  const row = occurrences[0];
  const receipts = occurrences.filter(r => r.pending !== true && r.transactionId != null);
  return { data, view, row, receipts, balance: view.billsAccountPeriodBalance, bill: view.bills.find(r => r.id === 'youtube-premium') };
}
const unlinked = observeScheduleTrust(17.23);
assert.equal(unlinked.balance.status, 'ready');
assert.equal(unlinked.balance.amount, 783.38, 'R46: the Bills close counts the unsupported debit once within Budget');
assert.equal(unlinked.balance.observedCash, 941.15, 'R46: Bills cash after the one debit');
assert.equal(unlinked.balance.remainingBills, 25, 'R46: the close keeps the schedule basis and the 25 card minimum');
assert.equal(unlinked.row?.settlementBasis, 'schedule-trust-on-due');
assert.equal(unlinked.receipts.length, 0, 'R46: an unsupported debit produces no posted bill receipt');
assert.equal(unlinked.bill.stackBillPaid, false);
assert.equal(unlinked.view.householdBudget.find(row => row.id === 'other-spending')?.spent, 17.23,
  'R46: the debit enters Other spending once');
assert.equal(unlinked.balance.household.funded, 17.23);
assert.equal(unlinked.balance.household.remaining, 132.77);

// The specific-item note from R46FIX's test-r46-schedule-trust-sole-debit.js.
const bound = observeScheduleTrust(17.23, { notes: 'item: Invented video' });
assert.equal(bound.balance.status, 'ready');
assert.equal(bound.balance.amount, 766.15, 'R46: the specific note identifies the debit as the bill receipt');
assert.equal(bound.balance.observedCash, 941.15, 'R46: Bills cash after the one debit');
assert.equal(bound.balance.remainingBills, 25, 'R46: only the card minimum remains; the schedule-trust bill is paid');
assert.ok(bound.row && bound.row.transactionId, 'R46: the named bill has a linked debit');
assert.equal(bound.receipts.length, 1);
assert.equal(bound.bill.status, 'PAID');
assert.equal(bound.bill.actual, 17.23);
assert.equal(bound.bill.remaining, 0);
assert.equal(bound.balance.household.funded, 0, 'R46: the bill\'s debit is not also household funding');
assert.equal(bound.balance.household.remaining, 150);

{
  const another = observeScheduleTrust(17.24);
  assert.equal(another.balance.observedCash, 941.14);
  assert.ok(another.row && !another.row.transactionId, 'R46: a debit of another amount links to nothing');
  assert.equal(another.balance.household.funded, 17.24);
  assert.equal(another.balance.amount, 783.38, 'R46: nothing binds, so the debit stays household spending (the unchanged reading)');
}

const category = view => view.householdBudget.find(row => row.id === 'groceries');

(async () => {
  const unlinkedPage = await loadStackPage({ data: unlinked.data });
  assert.equal(unlinkedPage.status(), 'rendered');
  const unlinkedCards = unlinkedPage.blockHtml('cards').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(unlinkedCards, /Invented video Due /);
  assert.match(unlinkedCards, /Other spending \$17 /);
  assert.match(unlinkedCards, /Budget spent \/ budget \$17 \/ \$150 /);
  const boundPage = await loadStackPage({ data: bound.data });
  assert.equal(boundPage.status(), 'rendered');
  const boundCards = boundPage.blockHtml('cards').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(boundCards, /Invented video Paid /);
  assert.doesNotMatch(boundCards, /Other spending /);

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
    const html = page.sandbox.StackSheet.html(page.context(), 'budget:groceries');
    assert.match(html, /stack-sheet-big[^>]*><span[^>]*>\$12</);
    assert.equal((html.match(/Invented Market/g) || []).length, 1);
  }
  console.log('Own-account transfer proof passed (invented observer, Forecast and the Stack page).');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
