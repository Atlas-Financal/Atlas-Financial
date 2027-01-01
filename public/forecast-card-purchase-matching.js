'use strict';
/* Forecast card purchase and payment matching. Forecast supplies its shared evidence helpers. */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') module.exports = factory;
  else root.ForecastCardPurchaseMatching = factory;
})(typeof window !== 'undefined' ? window : globalThis, function createCardPurchaseMatching({
    BILLS_ACCOUNT_ID, CARD_BILLS_NOTE_ESTIMATE_BASIS, CARD_BILLS_SHORTFALL_ESTIMATE_BASIS, CARD_BILLS_SHORTFALL_ESTIMATE_REASON,
    CARD_COVERAGE_AGGREGATE_RULE, CARD_CREDIT_PURPOSE_ESTIMATE_BASIS,
    CARD_DESTINATION_ESTIMATE_BASIS, CARD_ESTIMATE_REASONS, CARD_PAYMENT_NOTE_CARD_IDS,
    CARD_PAYMENT_SOURCE_ESTIMATE_BASIS, CARD_PURCHASE_TWIN_ESTIMATE_BASIS,
    CARD_PURCHASE_TWIN_ESTIMATE_REASON, CARD_ROWS_ESTIMATE_BASIS, CARD_STRICT_ESTIMATE_REASONS, DESIGNATED_RESERVE_ID,
    HOUSEHOLD_CHEQUING_IDS, TRANSFER_CATEGORY_LABELS, WEEKLY_ACCOUNT_ID, actualsCoverageState,
    addDays, cardMinimumState, cardPaymentDestinationConflict, cardPaymentNoteEvidence,
    CardPeriodMovement, cardMoneyCents, unassignedDebitKind, currentPeriodActualsPacket, expectedCreditLineMinimumCents, incomingCardReversalIdentity, provenInternalMovementForTx,
    classifyCurrentPeriodTransaction, coverageEvidenceComplete, coverageRowFor, definiteNotedCard,
    diffDays, financialDate, householdBudgetSupportingRows, householdCashLocationId, moneyBackExpected, moneyBackShare,
    isRevolvingCardAccount, isRevolvingCardFinanceCharge, isTdCardPaymentCredit,
    isTdRewardsRedemptionCredit, linkedCategoryRefund, normalizeCategoryLabel,
    obligationOccurrences, pendingHoldReleaseLeg, pendingPostedDuplicateIdSet, savingsCents,
    savingsDate, skipSplitParent, spendingCycle, statementPaymentsReflectedThrough,
    transactionPendingState, payingSidePayment, recommendationCardAnswers, representedEventEffectiveBy,
}) {
  // A Bills payment debit and its card-side credit post within this many
  // calendar days of each other. Pairing also needs equal cents, both legs'
  // payment identity and mutual uniqueness; it is never amount alone.
  const CARD_PAYMENT_PAIR_DAYS = 3;
  // An issuer return is tied to a payment posted at most one pay period before it. An older one is never guessed at.
  const PAYMENT_RETURN_REACH_DAYS = 14;

  // CORE1-r4 R31 (CC1): the statement date of a card minimum due on `due`, by the observer's own rule (scripts/provider-observe.js
  // statementCloseDateForDue): the debt's statementCloseDay in the due month (clamped to the month) when at least 7 days before the
  // due date, else in the previous month. Null when the debt or its close day is unknown (nothing is then settled early).
  function cardStatementDateForDue(debts, debtId, due) {
    const debt = (Array.isArray(debts) ? debts : []).find(d => d && String(d.id) === String(debtId));
    const day = Number(debt?.statementCloseDay);
    if (!savingsDate(due) || !Number.isInteger(day) || day < 1 || day > 31) return null;
    const on = (y, m) => { const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return `${y}-${String(m).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`; };
    const [y, m] = due.split('-').map(Number);
    const here = on(y, m);
    if (here <= due && diffDays(here, due) >= 7) return here;
    return m === 1 ? on(y - 1, 12) : on(y, m - 1);
  }

  // A current opening and a unique matching bank reading prove the Bills
  // balance, even when that balance cannot fund the card reserve.
  function verifiedBillsBacking(plan, asOf, observedCash, bills, cents) {
    if (cents == null || financialDate(plan.opening?.asOf) !== asOf
      || observedCash?.complete !== true || financialDate(observedCash.asOf) !== asOf
      || !Array.isArray(observedCash.accounts)) return false;
    const billsReadingQualified = row => row.unknown !== true && ![row.confidence, row.status].some(tag =>
      tag != null && !['verified', 'confirmed', 'calculated'].includes(tag));
    if (!billsReadingQualified(bills) || bills.evidenceDate != null && financialDate(bills.evidenceDate) !== asOf) return false;
    const observed = observedCash.accounts.filter(row => row?.id === BILLS_ACCOUNT_ID);
    return observed.length === 1 && billsReadingQualified(observed[0])
      && financialDate(observed[0].evidenceDate) === asOf && savingsCents(observed[0].value, true) === cents;
  }
  const txCents = tx => savingsCents(tx.amount, true);
  function cardIdOf(tx) {
    const ids = [tx.atlasAccountId, tx.accountId, tx.account].filter(Boolean);
    return ids.length && ids.every(id => id === ids[0])
      && isRevolvingCardAccount(tx) && tx.accountRole !== 'household-external' ? ids[0] : null;
  }
  // Interest marker (Grok Bot, D1; #1965 7360891606). A posted debit on a
  // pay-down-only card is expected interest for that card only when its
  // original bank description states interest or a finance charge (whole
  // words), or its category is an existing interest category. Nothing else
  // marks it: no amount test, no payee, no other signal. It is interest, not
  // a purchase: it is never reserved as one and is never unexpected activity.
  // Only an explicitly posted row qualifies (savingsPostingEvidence 'posted'): a row with no
  // posting evidence also reads pending === false.
  const INTEREST_DESCRIPTION = /\b(?:interest|finance\s+charges?)\b/i;
  function payDownCardInterest(tx, plan) {
    const policy = plan && plan.cardPurchaseCoverage;
    return !!tx && !!policy && policy.rule === CARD_COVERAGE_AGGREGATE_RULE && Array.isArray(policy.payDownOnly)
      && policy.payDownOnly.includes(cardIdOf(tx)) && txCents(tx) != null && txCents(tx) > 0
      && tx.pending === false && tx.savingsPostingEvidence === 'posted'
      && ((tx.originalDescriptionKnown === true
        // The packet drops the description text when the issuer finance-charge
        // identity was derived from it, and keeps only that flag.
        && (tx.cardFinanceChargeIdentity === true
          || (typeof tx.originalMerchant === 'string' && INTEREST_DESCRIPTION.test(tx.originalMerchant))))
        || isRevolvingCardFinanceCharge({ accountRole: 'revolving-credit', categoryLabel: tx.categoryLabel }));
  }
  // Keep canonical account proof in-process. Published coverage rows retain only their display labels.
  const coverageRowCards = new WeakMap();
  // Only a dated opening can prove that an extra principal payment has
  // already reduced the cash being carried. Use the payer's day, which can
  // differ from the card credit's day. No extra transaction data is published.
  const lastUnbudgetedPrincipal = new WeakMap();
  // Native identity of an ordinary everyday excess stays beside the
  // public row, never in its display schema or a persisted receipt.
  const everydayExcessRefs = new WeakMap();
  const independentCardPlans = new WeakMap();
  const pendingDisplayDebits = new WeakMap();
  const minimumPurchaseOffsets = new WeakMap();
  const heldClosePeriods = new WeakMap();
  // What the period that just ended reads while today's Bills balance is the only thing withholding the coverage (finishedCoverage).
  const finishedCoverages = new WeakMap();
  function withCoverageCard(row, card) {
    if (card) coverageRowCards.set(row, card);
    return row;
  }

  // #2439. The observer marks owned debits without exposing their identities.
  // A single occurrence can own the whole posting day. For multiple
  // occurrences, partition by the reconciled card. Each posted debit must
  // have a conflict-free card note or a statement allocation already qualified
  // by the observer for that same card. Counts and cents only veto.
  function laterMinimums(plan, packet, asOf, minimumRows, paid, confirmedCardPaymentNote) {
    const result = new Map();
    if (packet.cardMinimumOwnership !== 'available' || !Array.isArray(packet.transactions)) return result;
    const owned = packet.transactions.filter(tx => tx?.cardMinimumOwned === true);
    if (!owned.length) return result;
    const { payments } = cardMinimumState(plan, asOf);
    // Forecast omits the category source for a verified owner record.
    // Require its actual occurrence, a uniquely owned posted debit and
    // an independently reconciled card before reserving that assignment.
    const ownerRecord = p => p.minimumConfirmationSource == null && p.cashPaymentStatus === 'sent'
      && minimumRows.some(row => row.id === p.id && Array.isArray(row.sentPayments)
        && row.sentPayments.some(sent => sent?.scheduledDate === p.scheduledDate && sent.intent === 'minimum'
          && sent.confirmed === true && sent.pending === false && sent.postedOn === p.cashSentOn));
    postingDay: for (const day of new Set(owned.map(tx => tx.date))) {
      if (!savingsDate(day)) continue;
      const claims = payments.filter(p => p.cashSentOn === day);
      const debits = owned.filter(tx => tx.date === day);
      if (claims.length !== debits.length || claims.some(p =>
          (!ownerRecord(p) && !['household-statement-note', 'card-payment-note-and-credit', 'household-category',
            'household-minimum-cohort'].includes(p.minimumConfirmationSource))
          || p.cashInclusionStatus !== 'included' || p.issuerMinimumStatus !== 'satisfied'
          || p.householdPaymentEvidence === 'conflict')) continue;
      const cycle = spendingCycle(plan, day);
      if (!cycle || debits.some(tx => tx.pending !== false || tx.savingsPostingEvidence !== 'posted'
          || !HOUSEHOLD_CHEQUING_IDS.includes(householdCashLocationId(tx)) || !(savingsCents(tx.amount) > 0))) continue;
      const cards = new Map();
      for (const claim of claims) {
        const rows = minimumRows.filter(row => row.id === claim.id);
        if (rows.length !== 1 || !HOUSEHOLD_CHEQUING_IDS.includes(rows[0].payingAccount)) continue postingDay;
        const row = rows[0], account = row.debtId;
        if (!cards.has(account)) cards.set(account, { row, claim, payments: [], debits: [] });
        const group = cards.get(account);
        if (group.claim.occurrenceKey !== claim.occurrenceKey) continue postingDay;
        group.payments.push(claim);
      }
      const groups = [...cards.values()];
      const needsPair = claims.some(p => ownerRecord(p) || p.minimumConfirmationSource === 'household-category');
      if (groups.length === 1 && !needsPair) groups[0].debits = debits;
      else {
        // An explicit statement marker passes card-minimum-category only
        // if its card matches the payment note. With every owned posting
        // proved by that rule, the note names the group even if the card
        // credit has not arrived. No amount-based inference is made here.
        const allExplicit = claims.every(p => p.minimumConfirmationSource === 'household-statement-note'
          || p.minimumConfirmationSource === 'household-category');
        for (const tx of debits) {
          const pairs = paid.filter(pair => pair.cash.tx === tx);
          // An exact category on an owned debit proves its card even
          // before the mirror arrives. Isolate that peer for the partition
          // only. Never manufacture a pair, payment or purchase allocation.
          const categoryGroup = cards.get(tx.minimumCategoryDebt);
          if (!pairs.length && categoryGroup?.claim.minimumConfirmationSource === 'household-category'
              && !cardPaymentDestinationConflict(tx)) {
            categoryGroup.debits.push(tx);
            continue;
          }
          if (pairs.length !== 1) continue postingDay;
          const pair = pairs[0], account = pair.card.account, group = cards.get(account);
          if (!group || cardPaymentDestinationConflict(tx)) continue postingDay;
          const onStatement = allExplicit && tx.cardPaymentNoteDestination === account;
          // A category claim must match the observer's exact category on
          // this owned, paired debit. A label or equal amount never suffices.
          const categoryClaim = group.claim.minimumConfirmationSource === 'household-category';
          if (categoryClaim ? tx.minimumCategoryDebt !== account
            : !confirmedCardPaymentNote(pair, account) && !onStatement) continue postingDay;
          group.debits.push(tx);
        }
      }
      for (const group of groups) {
        // One card may use a different household payer. Its independently
        // confirmed statement must not release the other card's old minimum.
        if (group.debits.some(tx => householdCashLocationId(tx) !== group.row.payingAccount)) continue postingDay;
        const posted = group.debits.reduce((n, tx) => n + savingsCents(tx.amount), 0);
        if (group.payments.length !== group.debits.length || !Number.isSafeInteger(posted)
            || posted !== group.payments.reduce((n, p) => n + savingsCents(p.cashPaid), 0)) continue postingDay;
      }
      for (const { row, claim, debits: assigned } of groups) {
        if (claim.date <= cycle.end) continue;
        const statement = obligationOccurrences(row, claim.date, claim.date, null, plan)
          .find(occ => occ.statement && occ.scheduledDate === claim.scheduledDate);
        const cents = savingsCents(statement?.amount);
        if (!(cents > 0)) continue;
        for (const tx of assigned) result.set(tx, { account: row.debtId, start: cycle.start, cents,
          key: claim.occurrenceKey, obligationId: claim.id, scheduledDate: claim.scheduledDate });
      }
    }
    return result;
  }
  // The first day a payment counts toward the minimum due then: the statement's day or, where the issuer read that minimum later with every
  // payment so far already counted (paymentsReflectedThrough), the day after the reading. What was paid before settles nothing of it (3.8).
  // None without a due date: no minimum is coming, so no payment can count toward one.
  function cardMinimumPaidFrom(plan, debts, debtId, due) {
    if (!savingsDate(due)) return null;
    const opens = cardStatementDateForDue(debts, debtId, due);
    const read = (plan?.obligations || []).filter(row => row?.debtId === debtId && row.effect === 'payment').flatMap(row => obligationOccurrences(row, due, due, null, plan)
      .map(occ => statementPaymentsReflectedThrough(plan, row.id, occ.scheduledDate || occ.date) || '')).sort().pop();
    return opens && read >= opens ? addDays(read, 1) : opens;
  }
  // For the card publication only: which part payment of a card's minimum can stand inside what Credit holds for it (3.3 item 2, 3.8).
  function partPaymentEvidence(plan, debts, reconciliation) {
    return {
      // The one known minimum a card has open in the window: its cents and its statement day. None when it is planned, one of several, recorded
      // as sent, or the issuer's own reading of what is still owing, which reflects earlier payments already.
      openMinimum: (card, from, to) => {
        const [due, ...more] = (plan?.obligations || []).filter(row => row?.debtId === card && row.effect === 'payment')
          .flatMap(row => obligationOccurrences(row, from, to, null, plan).map(occ => ({ ...occ, row, on: occ.scheduledDate || occ.date })));
        return due?.confidence === 'confirmed' && !more.length && !statementPaymentsReflectedThrough(plan, due.row.id, due.on)
          && !due.row.sentPayments?.some(sent => sent?.scheduledDate === due.on)
          ? { cents: savingsCents(due.amount), opens: cardStatementDateForDue(debts, card, due.date) } : null;
      },
      cardLedgerCounts: tx => (reconciliation.publication?.payDownPaid || []).some(paid => paid.ref === tx.coverageRef),
    };
  }
  // #2786: a plain card-payment category does not turn the receiving leg
  // of a proved own-account movement into a card reversal. The outgoing
  // debit is still counted by its incumbent payer path, once. Only the exact
  // receiving leg is ignored here; no amount-only or category-only pairing.
  function misfiledOwnReceipt(tx, rows) {
    const generic = row => normalizeCategoryLabel(row?.categoryLabel) === 'credit card payment';
    const booked = row => row?.id != null && row.id !== '' && typeof row.coverageRef === 'string' && !!row.coverageRef
      && row.pending === false && row.savingsPostingEvidence === 'posted' && savingsDate(row.date)
      && String(row.currency || '').toLowerCase() === 'cad' && !row.isGroup && !row.isLedgerGroup && row.parentId == null && !row.splitIdentity
      && !row.pendingPostedDuplicate && !row.pendingPostedAmbiguous && !row.contradictoryEvidence && !row.coverageCurrencyConflict
      && !row.representedBill && !row.cardPaymentReversal && !row.tdCardPaymentIdentity && !row.cardPaymentDestination
      && !row.cardPaymentNoteDestination && !cardPaymentNoteEvidence(row) && !row.minimumCategoryDebt
      && !row.cardMinimumOwned && !row.cardMinimumUnknown && !row.cardMinimumDisagreement && !row.provedPayerReceipt
      && !row.outgoingETransferIdentity && generic(row) && row.internalTransferIdentity === true;
    if (!generic(tx) || tx.accountRole !== 'household-reserve' || householdCashLocationId(tx) !== DESIGNATED_RESERVE_ID
        || tx.tfrDirection !== 'FR' || tx.bankTfrReceipt !== true || !/^[A-Z]{2}\d{3}$/.test(tx.tfrReference || '')
        || !booked(tx) || !(savingsCents(tx.amount, true) < 0)) return false;
    const same = (rows || []).filter(row => row?.tfrReference === tx.tfrReference);
    if (same.length !== 2 || !same.includes(tx) || same.some(row => row.date !== tx.date)) return false;
    const debit = same.find(row => row !== tx);
    if (!booked(debit) || debit.tfrDirection !== 'TO' || debit.accountRole !== 'household-cash'
        || householdCashLocationId(debit) !== BILLS_ACCOUNT_ID || savingsCents(debit.amount, true) !== -savingsCents(tx.amount, true)) return false;
    return [tx, debit].every(row => (rows || []).filter(other => other?.id === row.id || other?.coverageRef === row.coverageRef).length === 1);
  }

  // The paying side and the closed-statement check share the same
  // destination evidence. Reading the payer alone never runs the ledger.
  function payerEvidence(plan, opts, debts, reconciliation) {
    return {
      ...(reconciliation ? partPaymentEvidence(plan, debts, reconciliation) : {}),
      // Incoming deposits count as card reversals only with card identity.
      incomingCardReversal: tx => incomingCardReversalIdentity(tx) && !misfiledOwnReceipt(tx, currentPeriodActualsPacket(opts)?.transactions),
      unassignedKind: tx => unassignedDebitKind(tx, currentPeriodActualsPacket(opts), plan),
      unnotedHouseholdMovement: tx => provenInternalMovementForTx(tx, opts) && !cardPaymentNoteEvidence(tx),
      // Inferred destination: whether a debit carries a `card payment:` note (a note always wins),
      // and the minimum Forecast expects per credit line over a window: the plan's own scheduled occurrences (a card's
      // payment rows, the HELOC's cash leg), read from the plan, never from a settled row, so this reading cannot loop.
      cardPaymentNote: tx => !!cardPaymentNoteEvidence(tx),
      // SEAM1-r2 W16 (Amendments 3.1-3, 3.2): the one card the debit's own ledger note names, never one chosen by amount.
      cardPaymentNoteCard: tx => {
        const noted = cardPaymentNoteEvidence(tx);
        return noted && noted.byAmount !== true && typeof noted.destination === 'string' && noted.destination !== 'unknown'
          ? noted.destination : null;
      },
      // The line the debit's own row names (the observer's payee identity or minimum category), or 'conflict' when two
      // name different lines: inference may only confirm that line, never pick another (pre-review on #1650).
      namedDestination: tx => {
        const named = [...new Set([tx && tx.cardPaymentDestination, tx && tx.minimumCategoryDebt]
          .filter(v => typeof v === 'string' && v !== ''))];
        return named.length === 1 ? named[0] : named.length > 1 ? 'conflict' : null;
      },
      // A card-side row that reads as a payment or transfer receipt (the categories and kinds the paying side reads as a
      // payment): only these can be a landing, never a purchase refund and never the bank's own rewards credit (#1839).
      cardPaymentLanding: tx => {
        if (!tx || tx.tdRewardsRedemptionCredit === true) return false;
        const label = normalizeCategoryLabel(tx.categoryLabel);
        const hint = normalizeCategoryLabel(tx.kindHint || tx.kind);
        return TRANSFER_CATEGORY_LABELS.has(label) || ['card-payment', 'payment', 'transfer', 'internal-transfer', 'bill-payment'].includes(hint)
          || tx.cardPaymentIdentity === true || tx.tdCardPaymentIdentity === true || tx.tdCardPaymentCredit === true;
      },
      expectedMinimumCents: (from, to) => expectedCreditLineMinimumCents(plan, from, to),
    };
  }
  // One recommend asks the same few card questions dozens of times (#2530). Each is worked out once, and whoever asks again with the
  // very same inputs is handed that answer until the recommend ends (recommendationCardAnswers). An answer is read, never changed: a
  // consumer that publishes part of it owns a copy (recommendationCardPublication, cardCoverageAnnotation). Outside a recommend every
  // call works it out, and so does a question that reports back through its caller's own onMinimumGroup.
  function reconcileCardPurchases(transactions, opts) {
    const { window, cycle, ...question } = opts || {};
    // The unpaid-purchase carry applies only to the current spending cycle's own window, with the as-of day inside it. Nothing else
    // here reads the window or its cycle, so every other window asks one and the same question.
    question.carryWindow = !!cycle && !!window && cycle.start === window.start && cycle.end === window.end
      && window.start <= question.asOf && question.asOf <= window.end;
    const answers = question.onMinimumGroup ? null : recommendationCardAnswers();
    if (!answers) return reconcileCardLedger(transactions, question);
    const names = Object.keys(question);
    const known = answers.find(row => row.transactions === transactions && Object.keys(row.question).length === names.length
      && names.every(name => Object.hasOwn(row.question, name) && Object.is(row.question[name], question[name])));
    if (known) return known.answer;
    const answer = reconcileCardLedger(transactions, question);
    answers.push({ transactions, question, answer });
    return answer;
  }
  function reconcileCardLedger(transactions, opts) {
    const plan = opts.plan || {};
    const packet = opts.packet || opts.currentPeriodActuals || {};
    const asOf = opts.asOf || packet.observationAsOf;
    const sourceRows = Array.isArray(transactions) ? transactions : [];
    const input = sourceRows.filter(tx => !misfiledOwnReceipt(tx, sourceRows));
    const policy = plan.cardPurchaseCoverage;
    // Owner rule (Dale 2026-11-04, #787 6641053911): coverage is aggregate per
    // card per pay period. Under that rule no purchase-level intent record is
    // read; this one ledger derives coverage from posted direction and account
    // identity below. The explicit record contract is retained only for a
    // policy that does not name the rule.
    const aggregate = !!policy && policy.rule === CARD_COVERAGE_AGGREGATE_RULE;
    const explicit = aggregate ? { payments: [], refunds: [], reversals: [] } : policy;
    const cardLike = tx => tx && tx.accountRole !== 'household-external'
      && (tx.accountRole === 'revolving-credit' || [tx.atlasAccountId, tx.accountId, tx.account]
        .some(id => id && isRevolvingCardAccount({ account: id })));
    const cardId = cardIdOf;
    // The aggregate rule with an empty opening is a standing policy, not card
    // evidence: alone it leaves a static (unobserved) plan on the incumbent
    // path. A carried opening purchase is evidence and still requires it.
    const required = (!!policy && (!aggregate || !Array.isArray(policy.opening?.purchases)
      || policy.opening.purchases.length > 0))
      || packet.cardCoverageRequired === true || input.some(cardLike);
    // Keep reference-keyed payment verdicts iterable as before. The same diagnostics
    // carry a separate lookup for the minimum allocations owned by this reconciler.
    const paymentAllocations = new Map(), issuerMinimumsByPeriod = new Map();
    const outsideMinimums = new Map();
    if (opts.paymentDiagnostics) paymentAllocations.outsideMinimumFor = (id, start) => outsideMinimums.get(id + '@' + start) || 0;
    const laterMinimumPeriods = new Set();
    // Reuse the reconciler's assignment in display progress. Never
    // infer a second statement owner from the amount or the note.
    if (opts.paymentDiagnostics) paymentAllocations.hasLaterMinimum = (id, start) =>
      laterMinimumPeriods.has(id + '@' + start);
    // #2447: refunds this reconciliation fully applied to their one proved same-card original, by coverageRef. In-process only; never published.
    const acceptedRefunds = new Map();
    // #1875: private per-card inputs for the Credit target, not the minimum-first Bills reserve.
    const repaymentCarryCandidates = opts.paymentDiagnostics && opts.carryWindow ? new Map() : null;
    const issuerRows = opts.paymentDiagnostics && (plan.obligations || []).filter(row =>
      row?.effect === 'payment' && Array.isArray(row.statementOccurrences)
      && row.statementOccurrences.some(record => record?.paymentsReflectedThrough
        || (record?.confidence === 'confirmed' && record.dueDate < asOf && record.minimum > 0)));
    if (opts.paymentDiagnostics && (issuerRows.length || plan.cardMinimumCategoryEvidence?.payments?.length)) {
      paymentAllocations.issuerMinimumsFor = (account, start, end) => {
        const rows = issuerMinimumsByPeriod.get(account + '@' + start);
        if (rows !== undefined) return rows;
        // A plan can have a statement without a usable coverage ledger. Distinguish
        // this from an ordinary minimum, for which Credit reads gross payer progress.
        if (issuerRows.some(row => row.debtId === account && obligationOccurrences(row, start, end, null, plan)
          .some(occ => occ.amount > 0 && statementPaymentsReflectedThrough(plan, row.id, occ.scheduledDate || occ.date)))) return null;
        return undefined;
      };
    }
    if (!required) return { publication: { status: 'incumbent', reservedCash: 0,
      purchases: [], active: [], payments: [], issues: [] }, annotations: new Map(), paymentAllocations };
    const issues = [];
    const issue = (code, ref) => issues.push({ code, ...(ref ? { ref } : {}) });
    // Owner rule (Dale): never blank. New activity on a pay-down-only card is that one card's own
    // problem. It is recorded against the card, so only that card's rows and Credit row are To
    // confirm, and the coverage as a whole stays ready: budget targets, Surplus, payday allocation
    // and Savings keep publishing. The row is classified exactly as before (unexpected, left out of
    // coverage, still held in the reserve). A failure that names no card has no scope and still
    // withholds the whole coverage through issue().
    // Each card's unexpected rows carry the pay period (its start date) they fall in, so a settled earlier-period row is told
    // apart from a still-unresolved carry (see unconfirmedCards below). An undated row has no period: null, held cautiously.
    const cardIssues = new Map();
    const pendingUnsortedCards = new Set();
    // Cards whose only doubt is which of their equal payments has no name yet: their purchases and every other card stay known.
    const pairDoubts = new Map();
    // Unproved Weekly repayment has no safe above-minimum deduction. Its
    // close belongs to the payer's date, not a later issuer receipt date.
    // SEAM1-r3 fix 4 (Manual p.17): the payer of a card payment is any account the plan maps as household cash or reserve,
    // read by its own mapped id; the fixed chequing list only names which cash account moves for the rules that need it.
    const mappedPayerId = tx => householdCashLocationId(tx)
      || (tx && ['household-cash', 'household-reserve'].includes(tx.accountRole)
        && String(tx.atlasAccountId || tx.accountId || tx.account || '').trim()) || null;
    const periodInterest = new Map();
    const unpostedInterest = new Map();
    // The same posted interest per card, each with its pay period, finished ones too.
    const chargedInterest = new Map();
    const pendingPurchaseCycleStart = aggregate ? spendingCycle(plan, asOf)?.start : null;
    const cardIssue = (account, code, period, ref) => {
      if (!account) { issue(code, ref); return; }
      if (!cardIssues.has(account)) cardIssues.set(account, { codes: new Set(), periods: new Set() });
      cardIssues.get(account).codes.add(code);
      cardIssues.get(account).periods.add(period || null);
    };
    // Posted debits out of a household account whose destination card is
    // unconfirmed: applied to no card, listed To confirm (see the pairing below).
    const destinationUnconfirmed = [];
    // Posted card-type credits into Bills from an unknown card: counted toward nothing, only ever an estimate.
    const returnUnconfirmed = [];
    let pendingPaymentLeg = false;
    const minimumMovementHolds = new Set();
    // Posted card credits whose purpose (payment or refund) is unconfirmed:
    // counted as neither, so no purchase is covered and no minimum is paid.
    const purposeUnconfirmed = [];
    // Posted card payment credits with no household cash leg (source
    // unconfirmed): counted toward no card, listed To confirm.
    const sourceUnconfirmed = [];
    const billsNoteOnlyPeriods = new Set();
    const paymentPeriodKey = (account, start) => account + '@' + start;
    const opening = policy && policy.opening;
    const validOpening = opening && opening.confirmed === true && savingsDate(opening.asOf)
      && (aggregate || opening.asOf <= asOf) && opening.currency === 'cad'
      && opening.fundingAccountId === 'chequing-a' && Array.isArray(opening.purchases);
    if (!validOpening) issue('coverage-opening-unconfirmed');
    const origin = validOpening ? opening.asOf : packet.coverageStart;
    if (!savingsDate(asOf) || !savingsDate(origin) || packet.observationAsOf !== asOf
      // PA-4a-2a (Atlas #811 B1): the coverage bounds must be valid calendar
      // dates, in order, before any stamp can make this history complete.
      || !savingsDate(packet.coverageStart) || !savingsDate(packet.coverageThrough)
      || packet.coverageStart > packet.coverageThrough || packet.coverageStart > asOf
      || packet.coverageStart > origin || packet.coverageThrough < asOf
      || !coverageEvidenceComplete(packet.transactionCoverage, packet)
      || !coverageEvidenceComplete(packet.pendingCoverage, packet)) issue('coverage-history-incomplete');
    const unit = tx => tx.coverageCurrencyConflict !== true
      && typeof tx.currency === 'string' && tx.currency.trim().toLowerCase() === 'cad';
    const money = txCents;
    // The interest marker is payDownCardInterest, above reconcileCardPurchases. The Budget classifier reads the same one.
    const payDownInterest = tx => payDownCardInterest(tx, plan);
    const debtRows = (opts.debts || plan.debts || []).filter(d => d && /^Revolving\b/i.test(d.structure || ''));
    const label = account => debtRows.find(d => d.id === account)?.label || 'Credit card';
    if (Array.isArray(packet.cardCoverageUnconfirmed) && packet.cardCoverageUnconfirmed.length) {
      issue('coverage-currency-or-amount-unconfirmed');
    }
    const byRef = new Map(), purchases = new Map(), used = new Set(), payments = [];
    // Card charges held on a bill nothing ties them to yet: the Bills section holds that money, so repaying the card for one is no extra.
    const heldOnBills = [];
    // Private joins for the selected-card diagnostic only. Existing validation,
    // allocations and financial publication remain the authority. These refs
    // are replaced with allowlisted presentation facts before leaving Forecast.
    const paymentLinks = opts.paymentDiagnostics === true ? new Map() : null;
    const reversalLinks = opts.paymentDiagnostics === true ? new Map() : null;
    // Cash legs the aggregate-period reconciler paired as payment reversals (the cash returned by a card payment). Reported only so
    // the bank check can withhold: the aggregate reconciler's final verdict on the payment behind a reversal is decided later and
    // this set is never an acceptance.
    const aggregateReversalCashRefs = opts.paymentDiagnostics === true ? new Set() : null;
    const conflictingPaymentIds = opts.paymentDiagnostics === true ? new Set() : null;
    const conflictingReversalRefs = opts.paymentDiagnostics === true ? new Set() : null;
    // A pending hold and its release, or a hold its posted final superseded (Forecast.pendingHoldReleases, the one
    // decision the classifier, the Budget and the card publication read), is neither a purchase nor a credit here:
    // coverage leaves it out exactly as they do, so it never withholds the plan as an unconfirmed purpose.
    const holdReleaseLeg = tx => pendingHoldReleaseLeg(tx, packet);
    const rows = input.filter(tx => tx && tx.date >= origin && tx.date <= asOf && !skipSplitParent(tx, packet)
      && !holdReleaseLeg(tx));
    // Broader movement labels identify a leg only after an explicit household
    // confirmation names that reference. Category/hint alone never pairs a
    // transfer, assigns purchase coverage, or settles a minimum.
    const confirmedMovementRefs = new Set();
    for (const record of [].concat(explicit?.payments || [], explicit?.reversals || [])) {
      if (record?.confirmed !== true) continue;
      for (const key of ['debitRef', 'creditRef', 'cardDebitRef', 'cashCreditRef']) {
        if (typeof record[key] === 'string') confirmedMovementRefs.add(record[key]);
      }
    }
    // OD-094: the existing paying-side authority can prove a posted
    // Bills debit before any issuer row. Read only its exact ledger note;
    // the amount-only and later-match paths establish no new proof here.
    const billsNoteCard = tx => {
      if (!aggregate || tx.accountRole !== 'household-cash' || householdCashLocationId(tx) !== BILLS_ACCOUNT_ID
        || tx.pending !== false || tx.savingsPostingEvidence !== 'posted' || tx.pendingPostedAmbiguous === true
        || tx.contradictoryEvidence === true || !(money(tx) > 0) || !unit(tx)) return null;
      const note = cardPaymentNoteEvidence(tx);
      if (note?.byAmount !== false || !debtRows.some(row => row.id === note.destination)
        || !isRevolvingCardAccount({ account: note.destination })) return null;
      const payer = payingSidePayment(tx);
      return payer?.cardId === note.destination && payer.trust === 'calculated' ? payer.cardId : null;
    };
    // The payer walk's own primitives, the same as Credit's (cardPeriodMovements).
    const distinctPending = new Set(); let twins;
    const payerReading = { ...payerEvidence(plan, { currentPeriodActuals: packet }), date: savingsDate, money: cardMoneyCents, addDays,
      payingSidePayment, billsAccountId: BILLS_ACCOUNT_ID, savingsAccountId: DESIGNATED_RESERVE_ID, skipParent: skipSplitParent,
      holdReleaseLeg: tx => pendingHoldReleaseLeg(tx, packet), coverageComplete: value => coverageEvidenceComplete(value, packet),
      replacedPending: tx => transactionPendingState(tx) === 'pending' && tx.id != null
        && (twins ||= pendingPostedDuplicateIdSet(packet, distinctPending)).has(String(tx.id)) && !distinctPending.has(String(tx.id)) };
    // Every posted Bills payment the payer walk gives to a card, with the one receipt that proved it if any (OD-044). One reading decides: without it
    // the walk takes the payment off the unnamed ones and nobody takes it off here.
    const walked = new Map(), provedBy = new Map(), walks = new Map();
    for (const tx of aggregate ? rows : []) {
      const payer = tx.isGroup === true || tx.pending !== false || tx.savingsPostingEvidence !== 'posted' || tx.accountRole !== 'household-cash'
        || householdCashLocationId(tx) !== BILLS_ACCOUNT_ID || !(money(tx) > 0) || !unit(tx) ? null : payingSidePayment(tx);
      const noted = payer && billsNoteCard(tx), cycle = payer && payer.cardId !== 'heloc' && spendingCycle(plan, tx.date);
      if (!cycle) continue;
      if (!noted && !walks.has(cycle.start)) walks.set(cycle.start, CardPeriodMovement.payerCards(packet, cycle.start, cycle.end < asOf ? cycle.end : asOf, cycle.end, payerReading));
      const given = noted ? { card: noted } : walks.get(cycle.start).get(tx.coverageRef) || (payer.byAmountCard ? { card: payer.byAmountCard } : null);
      if (given) walked.set(tx, given);
      if (given?.receipt) provedBy.set(given.receipt, tx);
    }
    const recordedPaymentLike = tx => tx.cardPaymentIdentity === true || tx.kindHint === 'card-payment'
      || !!billsNoteCard(tx)
      || normalizeCategoryLabel(tx.categoryLabel) === 'credit card payment'
      || (confirmedMovementRefs.has(tx.coverageRef)
        && (TRANSFER_CATEGORY_LABELS.has(normalizeCategoryLabel(tx.categoryLabel))
          || ['payment', 'card-payment', 'bill-payment', 'transfer', 'internal-transfer']
            .includes(normalizeCategoryLabel(tx.kindHint))));
    // A posted TD "PAYMENT - THANK YOU" card credit (Grok Bot ruling) is a
    // payment leg on that card. Recognised by that alone, it pairs only
    // with a TD "TFR-TO C/C" debit (see pairLegs).
    const tdPaymentCreditOnly = tx => !recordedPaymentLike(tx) && tx.pending === false && isTdCardPaymentCredit(tx);
    // Lead dispatch U5: a Lunch Money group is the household's own record that
    // its two rows are one card payment, when it spans two accounts and holds
    // exactly one posted household-cash debit and one posted revolving-card
    // credit of equal cents. Its rows are payment legs; reconcileCardPurchases
    // pairs them with each other only (see groupPairs).
    const groupMembers = new Map();
    for (const tx of input) {
      if (tx && tx.parentId != null && tx.isGroup !== true) {
        const id = String(tx.parentId);
        if (!groupMembers.has(id)) groupMembers.set(id, []);
        groupMembers.get(id).push(tx);
      }
    }
    // Lead ruling (#1322, rule 17): the category wins, as in #1316. A group in
    // which either row carries a spending category is not a card payment; its
    // rows read exactly as ungrouped (a refund stays a refund).
    const spendingCategory = row => classifyCurrentPeriodTransaction({ ...row, amount: Math.abs(Number(row.amount)) },
      plan, { packet }).householdSpending === true;
    const spendingGroup = id => (groupMembers.get(String(id)) || []).some(spendingCategory);
    const cardPaymentGroup = tx => {
      const members = tx && tx.parentId != null ? groupMembers.get(String(tx.parentId)) : null;
      if (!members || members.length !== 2 || spendingGroup(tx.parentId)) return false;
      const accountOf = row => [row.atlasAccountId, row.accountId, row.account].find(id => id != null && id !== '');
      if (accountOf(members[0]) == null || accountOf(members[0]) === accountOf(members[1])) return false;
      // Owner rule (Dale, via the lead): money onto the card counts from Savings
      // too, so a grouped Savings debit is a card-payment group exactly as a
      // grouped Bills debit (lead ruling, ATLAS LEAD 11, 2026-11-19).
      const debit = members.find(row => ['household-cash', 'household-reserve'].includes(row.accountRole)
        && savingsCents(row.amount, true) > 0);
      const credit = members.find(row => isRevolvingCardAccount(row) && savingsCents(row.amount, true) < 0);
      return !!debit && !!credit && debit !== credit && debit.pending === false && credit.pending === false
        && savingsCents(debit.amount, true) === -savingsCents(credit.amount, true);
    };
    // A standalone group parent (isGroup with no child rows linking the legs) is
    // never a payment leg on either spending or pay-down cards, matching
    // ForecastCardPeriod's landing rule. Separately evidenced two-child payment
    // groups pair through their non-group child rows via cardPaymentGroup above.
    const ownPaymentLike = tx => tx.isGroup !== true
      && (recordedPaymentLike(tx) || tdPaymentCreditOnly(tx) || cardPaymentGroup(tx));
    const paymentLike = tx => ownPaymentLike(tx) || (tx.isGroup !== true && (provedBy.has(tx.coverageRef) || !!walked.get(tx)?.receipt));
    // A posted issuer return ("payment reversed") under the aggregate rule. It undoes a payment: it is never a purchase, never
    // new activity on a pay-down card, and never an unknown movement that holds the whole page. It cancels the one payment it
    // can be tied to, or holds only its own card (below). A row the ledger files as spending, a refund, a fee, a grouped row
    // and a contradictory one are not read here and keep their own rules.
    const issuerReturn = tx => aggregate && tx?.cardPaymentReversal === true && tx.pending === false
      && tx.savingsPostingEvidence === 'posted' && tx.accountRole === 'revolving-credit'
      && unit(tx) && money(tx) > 0 && !!cardId(tx) && !!savingsDate(tx.date) && tx.date <= asOf
      && tx.isGroup !== true && tx.parentId == null && !tx.contradictoryEvidence
      && !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate && tx.representedBill !== true
      && (paymentLike(tx) || (cls => cls.kind === 'transfer' || cls.reason === 'card-return-conflict')(
        classifyCurrentPeriodTransaction(tx, plan, { packet })));
    for (const tx of input) {
      if (tx && (cardLike(tx) || paymentLike(tx)) && !savingsDate(tx.date)) issue('coverage-date-unconfirmed');
      // Under the aggregate rule every card row before the opening is
      // existing card debt, pending or posted.
      if (tx && !aggregate && cardLike(tx) && tx.pending === true && tx.date < origin
        && (classifyCurrentPeriodTransaction(tx, plan, { packet }).householdSpending
          || tx.representedBill === true
          || classifyCurrentPeriodTransaction(tx, plan, { packet }).kind === 'savings-item')
        && !(validOpening && opening.purchases.some(p => p && p.ref === tx.coverageRef))) {
        issue('coverage-pending-before-opening-unconfirmed', tx.coverageRef);
      }
    }
    for (const tx of rows) {
      const relevant = cardLike(tx) || (tx.accountRole !== 'household-external' && paymentLike(tx));
      if (!relevant) continue;
      if (cardLike(tx) && !cardId(tx)) issue('coverage-account-unconfirmed', tx.coverageRef);
      if (!tx.coverageRef || byRef.has(tx.coverageRef)) { issue('coverage-identity-ambiguous', tx.coverageRef); continue; }
      byRef.set(tx.coverageRef, tx);
      if (!unit(tx) || money(tx) == null) issue('coverage-currency-or-amount-unconfirmed', tx.coverageRef);
      // CORE1-r4 R4 (B4): a card row the observer marked as the pending copy of a posted bill payment (pendingBillCopy;
      // its posted payment settled the bill by the bill's own reviewed recurring item and reads bill verified) is already
      // in that payment: no replacement doubt and no second card purchase. Every other pending duplicate is unchanged.
      if (cardLike(tx) && tx.pending === true && tx.pendingBillCopy === true && tx.pendingPostedDuplicate === true
        && !tx.pendingPostedAmbiguous && !tx.contradictoryEvidence) continue;
      if (tx.pendingPostedAmbiguous || tx.pendingPostedDuplicate || tx.contradictoryEvidence) {
        issue('coverage-replacement-ambiguous', tx.coverageRef);
      }
      const account = cardId(tx), amount = money(tx);
      if (!unit(tx) || amount == null) continue;
      if (!account || !(amount > 0) || paymentLike(tx)) continue;
      if (payDownInterest(tx) || issuerReturn(tx)) continue;
      const cls = classifyCurrentPeriodTransaction(tx, plan, { packet });
      // Interest is part of this card's target but not a grocery purchase.
      // A payment that covers it cannot also be excess principal.
      if (cls.kind === 'interest' && pendingPurchaseCycleStart && tx.pending === false
          && tx.savingsPostingEvidence === 'posted' && spendingCycle(plan, tx.date)?.start === pendingPurchaseCycleStart) {
        periodInterest.set(account, (periodInterest.get(account) || 0) + amount);
      }
      if (cls.kind === 'interest' && tx.pending === false && tx.savingsPostingEvidence === 'posted') {
        chargedInterest.set(account, [...chargedInterest.get(account) || [], { start: spendingCycle(plan, tx.date)?.start, cents: amount }]);
      }
      if (cls.kind === 'interest' && pendingPurchaseCycleStart
          && spendingCycle(plan, tx.date)?.start === pendingPurchaseCycleStart
          && (tx.pending !== false || tx.savingsPostingEvidence !== 'posted')) unpostedInterest.set(account, (unpostedInterest.get(account) || 0) + amount);
      const pendingMatchingCardPaidBill = tx.pending === true
        && (tx.pendingMatchingCardPaidBill === true
          || cls.reason === 'pending-matching-card-paid-bill')
        && cls.householdSpending !== true;
      if (pendingMatchingCardPaidBill || cls.billCandidate) heldOnBills.push({ accountId: account, date: tx.date, amount: amount / 100, pending: true });
      if (pendingMatchingCardPaidBill) {
        // Still reserved as the unmatched card-paid bill. Do not also hold
        // the pending authorization as uncovered card spend.
        continue;
      }
      // OD-089 / #2005: the ledger category, not review status or a tag,
      // distinguishes a sorted pending purchase. Only a positively identified
      // card and a genuine pending charge qualify for this local display hold.
      // Its existing cash treatment, twin evidence and other holds are unchanged.
      const category = normalizeCategoryLabel(tx.categoryLabel);
      if (pendingPurchaseCycleStart && packet.observationAsOf === asOf && tx.pending === true
        && transactionPendingState(tx) === 'pending' && tx.savingsPostingEvidence === 'pending'
        && tx.pendingPostedDuplicate !== true && tx.pendingPostedAmbiguous !== true && tx.contradictoryEvidence !== true
        && !tx.isGroup && tx.parentId == null && !tx.representedBill && !tx.excludeFromTotals
        && (cls.kind === 'savings-item' || cls.householdSpending && ['spend', 'unclassified'].includes(cls.kind))
        && (category === '' || category === 'uncategorized' || category === 'uncategorised')
        && spendingCycle(plan, tx.date)?.start === pendingPurchaseCycleStart) {
        pendingUnsortedCards.add(account);
      }
      // A4b: an item-attributed card charge is still a card purchase. The
      // card ledger stays its sole cash-deduction owner (never Savings E).
      if (cls.householdSpending || cls.kind === 'savings-item' || tx.representedBill === true) {
        purchases.set(tx.coverageRef, { ref: tx.coverageRef, accountId: account,
          accountLabel: label(account), date: tx.date, amount: amount / 100,
          categoryLabel: tx.categoryLabel || 'Category unavailable',
          pending: transactionPendingState(tx) === 'pending', covered: 0, refunded: 0, audit: [] });
      } else if (!['business', 'interest'].includes(cls.kind)
        && !(cls.kind === 'transfer' && tx.excludeFromTotals === true)
        && !(cls.kind === 'bill' && normalizeCategoryLabel(tx.categoryLabel) === 'other bank fees')) {
        issue('coverage-purchase-purpose-unconfirmed', tx.coverageRef);
      }
    }
    for (const row of validOpening ? opening.purchases : []) {
      if (!row || !row.ref || purchases.has(row.ref) || byRef.has(row.ref)
        || !savingsDate(row.date) || row.date >= origin || !row.accountId
        || (!isRevolvingCardAccount({ account: row.accountId })
          && debtRows.filter(d => d.id === row.accountId).length !== 1)
        || savingsCents(row.amount) == null || savingsCents(row.covered) == null
        || row.covered > row.amount) { issue('coverage-opening-entry-invalid'); continue; }
      purchases.set(row.ref, { ref: row.ref, accountId: row.accountId,
        accountLabel: label(row.accountId), date: row.date, amount: row.amount,
        categoryLabel: row.categoryLabel || 'Category unavailable', pending: false,
        covered: row.covered, refunded: 0, audit: [{ kind: 'confirmed-opening', amount: row.covered }] });
    }
    // Aggregate rule (owner, #787 6641053911). Per card and pay period:
    // posted household payments onto the card cover that period's posted
    // native-CAD purchases, net of refunds, as a total. The oldest uncovered
    // amount is covered first; that order labels which purchase markers clear
    // and never changes a card's total. Excess in a period pays existing card
    // debt and never pre-pays a later period. A shortfall carries forward.
    // A payment counts only as a posted pair: a card-side payment credit on
    // the mapped card and a Bills or Savings payment debit of the same cents
    // within the pairing window, each the other's only candidate. Unknown
    // direction, account, pairing or pending state withholds; a pending leg
    // counts only once posted. Money onto the card counts from Bills or
    // Savings (owner rule); a Weekly-funded payment withholds (Codex P1, #849).
    // Noted TD debits that paired with a posted TD PAYMENT - THANK YOU credit
    // on the card the note names: the issuer's own receipt of that payment
    // (lead dispatch U4, option A). Read by the observer only.
    const notedCreditPairs = [], reversedPairs = new Set(), minimumGroups = [];
    const issuerReturns = rows.filter(tx => tx?.cardPaymentReversal === true && tx.pending === false
      && tx.savingsPostingEvidence === 'posted' && tx.accountRole === 'revolving-credit'
      && unit(tx) && money(tx) > 0 && cardId(tx) && savingsDate(tx.date) && tx.date <= asOf);
    // RF5 (NF1): an issuer return identified with exactly one payment pair (reversalTargets below) returns that payment only.
    const identifiedReturns = new Map();
    const returnedAfter = (account, day, pair) => issuerReturns.filter(tx => cardId(tx) === account && tx.date >= day
      && !(pair && identifiedReturns.has(tx.coverageRef) && identifiedReturns.get(tx.coverageRef) !== pair));
    // Any paired payment reversal on the ledger: a twin beside one is never bounded here.
    let paymentReversalSeen = false;
    const derivedPolicy = aggregate ? { rule: CARD_COVERAGE_AGGREGATE_RULE, opening: policy.opening,
      payments: [], refunds: [], reversals: [] } : null;
    const aggregatePeriods = [], minimumCoverage = [], savingsFundedByRef = new Map();
    // The day of each issuer return tied to a payment, under the card and pay period of the payment it cancelled.
    const returnDays = [];
    const unresolvedArrears = new Map();
    // Grok Bot (Plan #6, 1795043398.586159; lead, 2026-11-19): the part of a
    // pay-down (manual) card payment above that card's minimum in its pay
    // period, or the whole payment when no minimum is due, left household
    // cash and pays existing debt. This walk is its one authority: the same
    // minimum-first allocation that settles the minimum. It is counted in every
    // pay period, including one whose manual account holds a posted purchase: an
    // unexpected row holds only its own card To confirm, and the payment that
    // left Bills is still deducted (LEAD 15 ruling 4, #1965 7363360899).
    const payDownBeyond = [];
    // Payments the card returned while the bank's own credit has not been seen: that cash is still gone from Bills.
    const cashNotBack = [];
    // Amendment 3.11: every posted Bills payment to a pay-down card, and the part of one that paid a LATER period's minimum.
    const olderMet = [], payDownPaid = [], payDownEarly = [], payDownBack = new Set(), returnedAway = [];
    // The days of the payments whose card is known by the amount, not by name: what counts them is an estimate (OD-042, OD-044).
    const guessedDays = [];
    const closeDebits = new Map(), olderGoalDues = new Map();
    let principalDay = null;
    let independentPlan = null;
    // Lead blocker on #1394: an early payment (no minimum in its own pay
    // period) first meets the card's next minimum occurrence, which the next
    // period still reserves; only the rest is beyond it. Each next occurrence
    // is met once, across payments (cents left to meet, by occurrence).
    const earlyMet = new Map(), earlyParts = new Map(), earlyDue = new Map();
    if (aggregate) {
      for (const key of ['payments', 'refunds', 'reversals']) {
        if (policy[key] != null && !(Array.isArray(policy[key]) && policy[key].length === 0)) issue('coverage-records-invalid');
      }
      // Asked for every purchase, per card and per period (#2530); the plan does not change within one call.
      const periodStarts = new Map();
      const periodOf = date => {
        let start = periodStarts.get(date);
        if (start === undefined) periodStarts.set(date, start = spendingCycle(plan, date)?.start || null);
        return start;
      };
      const ambiguousPaymentPeriods = new Set();
      const disputedMinimumDebits = new Map();
      // Owner fact (Dale 2026-11-04, via the lead): manual cards with no
      // transaction feed and no new purchases. Their required inflow is the
      // minimum only; a posted household debit carrying that card's payment
      // identity pays the minimum first, then existing debt.
      const payDownOnly = new Set(Array.isArray(policy.payDownOnly) ? policy.payDownOnly : []);
      // Which cards take the pay-down reading of the amendment, and which account's money counts (Bills only: Savings and the everyday
      // account take nothing off), are decided here and nowhere else. Every other card's extra is what Bills sent beyond what its period takes for it (targetPaid below).
      const extraCounts = id => payDownOnly.has(id);
      const billsCash = tx => tx.accountRole === 'household-cash' && householdCashLocationId(tx) === BILLS_ACCOUNT_ID;
      if (policy.payDownOnly != null && (!Array.isArray(policy.payDownOnly)
        || policy.payDownOnly.some(id => !isRevolvingCardAccount({ account: id })))) issue('coverage-records-invalid');
      const payDown = [];
      if (validOpening && periodOf(origin) !== origin) issue('coverage-opening-not-pay-period-start');
      const pairFrom = addDays(origin, -CARD_PAYMENT_PAIR_DAYS);
      const pool = input.filter(tx => tx && savingsDate(tx.date) && tx.date >= pairFrom && tx.date <= asOf
        && !skipSplitParent(tx, packet) && tx.accountRole !== 'household-external' && !holdReleaseLeg(tx));
      const legs = { cardCredit: [], cardDebit: [], cashDebit: [], cashCredit: [], reserveDebit: [] };
      const refundRows = [], returnLegs = [];
      const nativeGroupIds = new Set((Array.isArray(packet.transactions) ? packet.transactions : [])
        .filter(tx => tx?.isGroup === true && tx.isLedgerGroup === true && tx.id != null).map(tx => String(tx.id)));
      // What a credit gives back, by the one reading, in its own pay period.
      const moneyBackIn = tx => { const cycle = spendingCycle(plan, tx.date);
        return cycle ? moneyBackShare(tx, packet, plan, {}, cycle.start, cycle.end < asOf ? cycle.end : asOf) : null; };
      for (const tx of pool) {
        const card = cardLike(tx);
        // Owner direction (Dale, #821, 2026-12-01): a payment onto a pay-down-only
        // card is counted when it shows up, expected or not; it is never
        // unexpected activity. A card-side credit there is a payment leg only when
        // it carries payment or transfer identity (not a merchant refund or group
        // parent, matching ForecastCardPeriod's landing rule): it counts only by
        // pairing with its household cash leg (or as the same payment as a
        // payee-identified debit, below); unpaired, it pays no card and is To
        // confirm. A non-payment credit (e.g. a shop refund) follows the same
        // refund / purpose-unconfirmed path as an ordinary card. Only new
        // spending (non-credit activity) stays unexpected.
        const payDownCredit = card && payDownOnly.has(cardId(tx)) && money(tx) != null && money(tx) < 0;
        const payDownReceipt = payDownCredit && tx.isGroup !== true
          && (paymentLike(tx)
            || TRANSFER_CATEGORY_LABELS.has(normalizeCategoryLabel(tx.categoryLabel))
            || ['card-payment', 'payment', 'transfer', 'internal-transfer', 'bill-payment']
              .includes(normalizeCategoryLabel(tx.kindHint || tx.kind))
            || tx.tdCardPaymentIdentity === true
            || tx.tdCardPaymentCredit === true);
        const pay = paymentLike(tx) || payDownReceipt;
        const counted = tx.date >= origin;
        // A payee destination its note contradicts pays no card (obs 4 b): it
        // falls through as an ordinary cash leg, pairs with nothing (matches),
        // and is listed To confirm with the conflict named.
        if (!card && tx.isGroup !== true && payDownOnly.has(tx.cardPaymentDestination) && !cardPaymentDestinationConflict(tx)) {
          const cents = money(tx), cashLoc = mappedPayerId(tx);
          if (!counted) continue;
          if (typeof tx.pending !== 'boolean') { issue('coverage-pending-status-unconfirmed', tx.coverageRef); continue; }
          // SEAM1-r3 fix 4 (Manual p.17): any account the plan maps as household cash or reserve is a valid payer.
          if (!unit(tx) || cents == null || !(cents > 0) || !['household-cash', 'household-reserve'].includes(tx.accountRole)
            || typeof cashLoc !== 'string' || !cashLoc) {
            issue('coverage-payment-account-unconfirmed', tx.coverageRef); continue;
          }
          if (tx.pending === false) payDown.push({ card: { tx, account: tx.cardPaymentDestination, cents }, cash: { tx } });
          continue;
        }
        if (card && issuerReturn(tx)) {
          returnLegs.push({ tx, account: cardId(tx), cents: money(tx) });
          continue;
        }
        if (card && payDownOnly.has(cardId(tx)) && counted && !payDownCredit) {
          // A posted purchase on the manual account (by account and posting state only, never a merchant) is that card's own
          // To confirm; the card's payments are still counted (see payDownBeyond below). Interest is classified first: a
          // qualifying interest debit is never purchase activity (payDownInterest), so it is not an issue here.
          if (!payDownInterest(tx)) cardIssue(cardId(tx), 'coverage-pay-down-card-activity-unexpected', periodOf(tx.date), tx.coverageRef);
          continue;
        }
        if (!card && !pay) continue;
        const cents = money(tx);
        if (typeof tx.pending !== 'boolean') { if (counted) issue('coverage-pending-status-unconfirmed', tx.coverageRef); continue; }
        if (!unit(tx) || cents == null || !cents) continue; // currency and amount already withhold above
        if (card) {
          const account = cardId(tx);
          if (!account) continue; // coverage-account-unconfirmed already raised
          if (pay) (cents < 0 ? legs.cardCredit : legs.cardDebit).push({ tx, account, cents: Math.abs(cents) });
          // A posted TD rewards redemption (Grok Bot ruling) is a known
          // non-payment credit: no refund, no coverage, no issue. A pending
          // one is unchanged.
          else if (cents < 0 && counted && !isRevolvingCardFinanceCharge(tx)
            && !(tx.pending === false && isTdRewardsRedemptionCredit(tx))) {
            // An issuer reversal can reduce only its own posted annual
            // fee. Use the existing per-purchase refund cap, never FIFO.
            if (tx.annualFeeReversalOf) {
              const original = purchases.get(tx.annualFeeReversalOf);
              const charge = byRef.get(tx.annualFeeReversalOf);
              if (original?.accountId === account && charge?.representedBill === true
                  && !original.pending && original.date < tx.date && -cents <= money(charge)
                  && tx.pending === false && tx.savingsPostingEvidence === 'posted'
                  && charge.savingsPostingEvidence === 'posted') {
                refundRows.push({ tx, account, cents: -cents, original });
                continue;
              }
            }
            // Category refunds use the same ledger link as the household budget hold.
            const cls = classifyCurrentPeriodTransaction(tx, plan, { packet });
            const asCharge = classifyCurrentPeriodTransaction({ ...tx, amount: -tx.amount }, plan, { packet });
            // A refund the link publication attributes to a Savings item is
            // classed 'savings-item' (direction 'refund'), exactly as its
            // charge is on the purchase side: it reverses that purchase.
            const itemRefund = cls.kind === 'savings-item' && cls.direction === 'refund'
              && asCharge.kind === 'savings-item' && asCharge.occurrenceKey === cls.occurrenceKey;
            const categoryRefund = linkedCategoryRefund(tx, cls, plan, { packet });
            // A credit in a native group is what the one reading of money that comes back says it is (moneyBackReading). The return of one purchase
            // on this card is that purchase's refund here. Any other return weighs below as one without a group does, and what gave
            // nothing back stays on the category's existing To confirm path, never FIFO coverage.
            const back = itemRefund ? null : moneyBackIn(tx);
            if (!itemRefund && tx.refundPaidFromPay !== true && tx.parentId != null && nativeGroupIds.has(String(tx.parentId)) && (back || categoryRefund)) {
              const original = back?.purchases.length === 1 ? purchases.get(back.purchases[0].ref) : null;
              if (original?.accountId === account && !original.pending && periodOf(original.date) <= periodOf(tx.date)) {
                refundRows.push({ tx, account, cents: back.purchases[0].cents, original });
              } else if (back?.matched > 0 || !categoryRefund) purposeUnconfirmed.push({ tx, account, cents: -cents });
            } else if (back?.parent) {
              purposeUnconfirmed.push({ tx, account, cents: -cents });
            } else if (itemRefund || categoryRefund) {
              if (tx.pending === false) refundRows.push({ tx, account, cents: -cents, goal: !!itemRefund });
              // #2457: a pending native group credit proves no refund (a bare group flag is not proof): the identical standalone pending credit's purpose hold.
              else if (!itemRefund && tx.isLedgerGroup === true) issue('coverage-payment-or-credit-purpose-unconfirmed', tx.coverageRef);
            }
            // Lead dispatch 2026-11-18 (Dale, stop 2): a posted one is
            // counted as neither a payment nor a refund, so every card
            // purchase stays reserved; it is listed To confirm. A pending
            // one still withholds.
            else if (tx.pending === false) purposeUnconfirmed.push({ tx, account, cents: -cents });
            // A pending one from a shop with purchases before it is that shop's return: no payment, and it counts nowhere until it posts.
            else if (!moneyBackExpected(tx, packet, plan, { pendingPurposeOnly: true })) issue('coverage-payment-or-credit-purpose-unconfirmed', tx.coverageRef);
          }
          continue;
        }
        const cashLoc = mappedPayerId(tx);
        // SEAM1-r3 fix 4 (Manual p.17): any account the plan maps as household cash is a valid payer. The source decides
        // which cash account moves, never whether the payment counts, so it raises no account issue (and no shared hold).
        if (tx.accountRole === 'household-cash' && typeof cashLoc === 'string' && cashLoc) {
          (cents > 0 ? legs.cashDebit : legs.cashCredit).push({ tx, account: cashLoc, cents: Math.abs(cents) });
        } else if (tx.accountRole === 'household-reserve' || cashLoc === DESIGNATED_RESERVE_ID) {
          if (cents > 0) legs.reserveDebit.push({ tx, account: cashLoc, cents });
          else if (counted) issue('coverage-payment-account-unconfirmed', tx.coverageRef);
        } else if (counted) issue('coverage-payment-account-unconfirmed', tx.coverageRef);
      }
      const near = (a, b) => a.cents === b.cents
        && Math.abs(diffDays(a.tx.date, b.tx.date)) <= CARD_PAYMENT_PAIR_DAYS;
      // #821 (Dale, 2026-12-01): a pay-down-only card's receipt of a payment the
      // household debit already pays by its payee identity (payDown above) is
      // that same payment, counted once there. Each must be the other's only
      // near candidate; anything else stays a payment leg and pairs as usual.
      {
        const twinOf = leg => payDown.filter(p => p.card.account === leg.account && near(p.card, leg));
        legs.cardCredit = legs.cardCredit.filter(leg => !(payDownOnly.has(leg.account) && twinOf(leg).length === 1
          && legs.cardCredit.filter(other => other.account === leg.account && near(other, twinOf(leg)[0].card)).length === 1));
      }
      // A card leg and a cash leg can pair when they are near, and a TD
      // "PAYMENT - THANK YOU" credit only with a TD "TFR-TO C/C" debit whose
      // note names no card or this card.
      // BACKLOG obs 4 (a) (lead ruling, 2026-11-19): the note is the bank-side
      // identity, so no card credit pairs with a debit whose note names a
      // different contract card, and a debit whose payee and note disagree
      // pairs with no credit at all (obs 4 b).
      const notedElsewhere = (cash, card) => {
        const noted = definiteNotedCard(cash.tx);
        return !!(noted && noted !== card.account);
      };
      // A posted receipt can take longer over a weekend. Extend only the
      // same-period, exact named Bills payer lane; mutual uniqueness below
      // still applies across short and delayed matches. No unnamed, guessed,
      // Savings, grouped or pending leg acquires a longer pairing window.
      const lateNamedRaw = (card, cash) => {
        const lag = diffDays(cash.tx.date, card.tx.date);
        return card.cents === cash.cents && lag > CARD_PAYMENT_PAIR_DAYS && lag <= 7
          && periodOf(card.tx.date) === periodOf(cash.tx.date)
          && !payDownOnly.has(card.account) && billsNoteCard(cash.tx) === card.account
          && cash.tx.tdCardPaymentIdentity === true && card.tx.pending === false
          && card.tx.savingsPostingEvidence === 'posted' && cash.tx.parentId == null && card.tx.parentId == null
          && !cash.tx.pendingPostedDuplicate && !card.tx.pendingPostedDuplicate
          && !card.tx.contradictoryEvidence && !card.tx.pendingPostedAmbiguous
          && !cash.tx.cardMinimumMentioned && !cash.tx.cardMinimumNamed && !cash.tx.minimumCategoryDebt
          && isTdCardPaymentCredit(card.tx);
      };
      const lateNamed = (card, cash) => lateNamedRaw(card, cash)
        && legs.cardCredit.filter(other => other.account === card.account
          && (near(other, cash) || lateNamedRaw(other, cash))).length === 1
        && [...legs.cashDebit, ...legs.reserveDebit].filter(other => !notedElsewhere(other, card)
          && !cardPaymentDestinationConflict(other.tx) && (near(card, other) || lateNamedRaw(card, other))).length === 1;
      const fits = (card, cash) => (near(card, cash) || lateNamed(card, cash))
        && !notedElsewhere(cash, card) && !cardPaymentDestinationConflict(cash.tx)
        && (!tdPaymentCreditOnly(card.tx) || (cash.tx.tdCardPaymentIdentity === true
          && (cash.tx.cardPaymentNoteDestination == null || cash.tx.cardPaymentNoteDestination === card.account)));
      // The receipt that proved whose payment a debit is (the walk above) is that debit's and no other's, and the debit has no other receipt.
      // #2554: a uniquely supported named debit keeps its posted receipt beside otherwise nameless equal debits.
      // Don't settle a competing return or a payment dated in a newer cycle after this receipt.
      const soon = (cash, tx) => Math.abs(diffDays(cash.tx.date, tx.date)) <= 14;
      const cameBack = cash => [...legs.cardDebit, ...returnLegs].some(back => back.cents === cash.cents && soon(cash, back.tx))
        || pool.some(tx => money(tx) === -cash.cents && tx.date >= cash.tx.date && soon(cash, tx) && mappedPayerId(tx) === cash.account);
      const nameless = leg => !notePays(leg) && !cardPaymentNoteEvidence(leg.tx) && leg.tx.cardPaymentNoteDestination == null
        && leg.tx.cardPaymentDestination == null && leg.tx.minimumCategoryDebt == null && leg.tx.cardMinimumOwned !== true;
      const outnamed = (card, cash) => {
        if (!legs.cardCredit.includes(card) || legs.cashCredit.includes(cash)
            || card.tx.pending !== false || card.tx.savingsPostingEvidence !== 'posted' || !nameless(cash) || cameBack(cash)) return false;
        const names = c => notePays(c) === card.account
          || (c.tx.pending === false && c.tx.cardPaymentNoteDestination === card.account && c.tx.cardPaymentNoteByAmount === false);
        const named = [...legs.cashDebit, ...legs.reserveDebit].filter(c => names(c) && c.tx.savingsPostingEvidence === 'posted'
          && !walked.get(c.tx)?.receipt && fits(card, c)
          && (c.tx.date <= card.tx.date || periodOf(c.tx.date) === periodOf(cash.tx.date)));
        return named.length > 0 && named.length >= legs.cardCredit.filter(r => r.account === card.account && r.tx.pending === false
          && !provedBy.has(r.tx.coverageRef) && named.some(c => fits(r, c))).length;
      };
      const matches = (card, cash) => provedBy.has(card.tx.coverageRef) || walked.get(cash.tx)?.receipt ? provedBy.get(card.tx.coverageRef) === cash.tx
        : fits(card, cash) && !outnamed(card, cash);
      // A qualified Bills note already names its card. Keep the existing
      // TD note path for other funding accounts; contradictory notes pay neither.
      const incumbentNotePays = leg => leg.tx.pending === false && leg.tx.tdCardPaymentIdentity === true
        // CORE1 D3b: only a note with confirmed provenance (byAmount false) pays by note; an amount-only or provenance-less
        // note is provisional (owner 3.2; ADDENDUM-D3) unless the minimum observer independently owns the debit.
        && (leg.tx.cardPaymentNoteByAmount === false || leg.tx.cardMinimumOwned === true)
        && !cardPaymentDestinationConflict(leg.tx)
        && CARD_PAYMENT_NOTE_CARD_IDS.has(leg.tx.cardPaymentNoteDestination)
        && debtRows.some(d => d.id === leg.tx.cardPaymentNoteDestination) ? leg.tx.cardPaymentNoteDestination : null;
      const savingsLegOf = tx => householdCashLocationId(tx) === DESIGNATED_RESERVE_ID || tx.accountRole === 'household-reserve';
      // A posted payment from Savings, receipt or not: its confirmed note names the card or, with no note at all, that card's own minimum category
      // does (manual 17.5).
      const savingsNames = tx => {
        if (!savingsLegOf(tx) || tx.pending !== false || tx.savingsPostingEvidence !== 'posted' || tx.pendingPostedAmbiguous === true
          || tx.contradictoryEvidence === true || !(money(tx) > 0) || !unit(tx) || cardPaymentDestinationConflict(tx)) return null;
        const note = cardPaymentNoteEvidence(tx), named = note ? note.byAmount === false && note.destination : tx.minimumCategoryDebt;
        return debtRows.some(row => row.id === named) && isRevolvingCardAccount({ account: named }) ? named : null;
      };
      const notePays = leg => billsNoteCard(leg.tx) || incumbentNotePays(leg) || savingsNames(leg.tx);
      // Mutually unique pairing. The card leg fixes the card and the period,
      // except that a noted debit's own date fixes it (notePays).
      // onMissing, when given, takes a posted counted leg with no cash leg
      // instead of raising the missing code.
      // Interchangeable posted payments (owner priority, 2026-12-10; Dot's FINISH #2307 7575019352). N posted debits and N posted card
      // receipts that are the same in every consequential respect and each match exactly the same legs both ways are one cohort: no
      // evidence tells the debits apart, so each receipt takes one debit, in a fixed order that only makes the result repeatable and
      // proves no specific bank link. Anything short of exact symmetry is left to the ambiguity rule below, unchanged. Only the
      // posted debit to posted card receipt direction asks for this (interchangeable = true); reversals and groups never do.
      // The represented-scheduled ids are read here, independently of the scheduled-overlap step that runs later: a cohort member
      // with a scheduled or represented amount differs in a receipt-specific way and stays held.
      const representedIds = new Set();
      for (const entry of Array.isArray(packet.representedActuals) ? packet.representedActuals : []) {
        if (!entry) continue;
        for (const id of [entry.transactionId, ...(Array.isArray(entry.transactionIds) ? entry.transactionIds : [])]) {
          if (id != null) representedIds.add(String(id));
        }
      }
      const cohortSignature = leg => JSON.stringify([leg.account, leg.cents, leg.tx.date, leg.tx.pending, leg.tx.accountRole,
        leg.tx.savingsPostingEvidence ?? null, leg.tx.tdCardPaymentIdentity ?? null, leg.tx.cardPaymentNoteDestination ?? null,
        leg.tx.cardPaymentNoteByAmount ?? null, leg.tx.cardPaymentDestination ?? null, leg.tx.minimumCategoryDebt ?? null,
        leg.tx.parentId ?? null, leg.tx.paymentAllocation ? 1 : 0, leg.tx.contradictoryEvidence ? 1 : 0]);
      const namedGroups = [];
      const interchangeableAssignment = (cardLegs, cashLegs, reserveLegs) => {
        const assigned = new Map();
        const allCash = [...cashLegs, ...reserveLegs];
        const candidatesOf = leg => allCash.filter(other => matches(leg, other));
        const handled = new Set();
        for (const leg of cardLegs) {
          const cash = candidatesOf(leg);
          if (cash.length < 2 || handled.has(leg)) continue;
          const group = cardLegs.filter(other => candidatesOf(other).length === cash.length && candidatesOf(other).every(c => cash.includes(c)));
          // SEAM1-r3 fix 1 (Amendment 3.1-1; Manual p.25): debits whose own ledger notes all name this very card (never by
          // amount) are one cohort whichever household account each left: every pairing gives the card the same payments,
          // so the account a debit left never makes the pairing matter. Each distinct debit still counts once.
          const notedCohort = cash.every(c => notePays(c) === group[0].account && c.tx.cardPaymentNoteDestination === group[0].account
            && c.tx.cardPaymentNoteByAmount === false && ['household-cash', 'household-reserve'].includes(c.tx.accountRole));
          // Such debits may also lie on several days. When every day a receipt came in holds as many debits as receipts, each receipt
          // answers a debit of its own day; a debit later than every receipt still waits for its own, and its note counts it once
          // meanwhile. One paying account only: the account that paid first decides how much of the minimum Bills still owes.
          const on = (list, date) => list.filter(l => l.tx.date === date).length;
          const ownDay = notedCohort && cash.every(c => c.account === cash[0].account)
            && group.every(g => on(group, g.tx.date) === on(cash, g.tx.date))
            && cash.every(c => on(group, c.tx.date) || group.every(g => g.tx.date < c.tx.date));
          // Debits from one account that all name this card, "(by amount)" included (OD-042), pay it whichever receipt answers which
          // debit, also when a receipt is late or missing (Amendment 3.11). A debit left without one keeps its own note.
          // From Bills and Savings they do too when each one's own note names it: Savings meets only what Bills left open, whoever paid first (3.7).
          // With any other account in the group it stays held: what Weekly sends beyond the minimum comes off nowhere, so Surplus would be too high (3.3).
          const billsAndSavings = notedCohort && cash.every(c => billsCash(c.tx) || savingsLegOf(c.tx));
          const sameCard = group.length <= cash.length && [...group, ...cash].every(l => l.tx.savingsPostingEvidence === 'posted')
            && cash.every(c => (billsAndSavings || c.account === cash[0].account)
              && cardPaymentNoteEvidence(c.tx)?.destination === group[0].account && !cardPaymentDestinationConflict(c.tx));
          if (group.length !== cash.length && !ownDay && !sameCard) continue;
          // Mutual: every debit matches exactly this group of receipts and no other.
          if (!cash.every(c => { const back = cardLegs.filter(other => matches(other, c)); return back.length === group.length && group.every(g => back.includes(g)); })) continue;
          // Household minimum evidence. In this
          // closed graph every possible pairing names the same card.
          // Preserve the whole debit set, never pick a receipt for a
          // debit. The ordinary pairing rule below still requires the
          // same day and remains authoritative for individual links.
          if (group[0] === leg && group.length === cash.length && (opts.onMinimumGroup || cash.every(c => c.tx.cardMinimumOwned === true))
              && group.every(g => g.account === leg.account && isTdCardPaymentCredit(g.tx))
              && cash.every(c => notePays(c) === leg.account && c.tx.cardPaymentNoteDestination === leg.account
                && c.tx.cardPaymentNoteByAmount === false && c.account === cash[0].account
                && HOUSEHOLD_CHEQUING_IDS.includes(c.account) && !representedIds.has(String(c.tx.id)))) {
            const all = [...group, ...cash];
            const refs = all.map(l => l.tx.coverageRef);
            if (new Set(refs).size === all.length && refs.every(Boolean)
                && all.every(l => !l.paired && l.tx.pending === false && l.tx.savingsPostingEvidence === 'posted'
                  && !l.tx.isGroup && !l.tx.parentId && !l.tx.paymentAllocation && !l.tx.contradictoryEvidence
                  && !l.tx.pendingPostedAmbiguous && !l.tx.pendingPostedDuplicate && l.tx.date >= origin)) {
              // The group has one amount per leg. Subtract each posted
              // issuer return once from this set, without selecting an
              // individual receipt or assuming any cash came back to Bills.
              const returns = returnedAfter(leg.account, cash.map(c => c.tx.date).sort()[0])
                .sort((a, b) => a.date.localeCompare(b.date));
              // A return can precede a replacement. By the date of each
              // return there must already be enough posted debits AND
              // receipts for all returns up to that point.
              if (returns.length < cash.length && returns.every((tx, index) => money(tx) === leg.cents
                  && tx.coverageRef && !refs.includes(tx.coverageRef) && !tx.parentId && !tx.isGroup
                  && !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate && !tx.contradictoryEvidence
                  && cash.filter(l => l.tx.date <= tx.date).length > index
                  && group.filter(l => l.tx.date <= tx.date).length > index)
                  && new Set(returns.map(tx => tx.coverageRef)).size === returns.length) {
                if (opts.onMinimumGroup) {
                  minimumGroups.push({ card: leg.account, debits: cash.map(c => c.tx.coverageRef), returnCount: returns.length });
                }
                // Retain the set, never a pairing. Only already qualified
                // minimum debits can support the separate plan check.
                if (!returns.length && cash.every(c => c.tx.cardMinimumOwned === true && c.account === BILLS_ACCOUNT_ID)) {
                  namedGroups.push({ account: leg.account, cash, receipts: group });
                }
              }
            }
          }
          const cashSignature = notedCohort ? leg => JSON.stringify([leg.cents, leg.tx.date, leg.tx.pending, leg.tx.savingsPostingEvidence ?? null,
            leg.tx.cardPaymentNoteDestination ?? null, leg.tx.cardPaymentNoteByAmount ?? null, leg.tx.parentId ?? null,
            leg.tx.paymentAllocation ? 1 : 0, leg.tx.contradictoryEvidence ? 1 : 0]) : cohortSignature;
          const undated = l => ownDay ? { ...l, tx: { ...l.tx, date: null } } : l;
          if (!sameCard && (new Set(group.map(undated).map(cohortSignature)).size !== 1 || new Set(cash.map(undated).map(cashSignature)).size !== 1)) continue;
          const first = group[0];
          // Same day ACROSS the sides, not only within each side: `near` allows nearby days, so a whole side shifted to another day
          // would otherwise still pair. Posted; every debit, not only the first, is independently noted to this very card with no
          // payee/note conflict and unclaimed; every receipt is unclaimed; distinct references, nothing represented or scheduled.
          if (!ownDay && !sameCard && (cash.some(c => c.tx.date !== first.tx.date) || group.some(g => g.tx.date !== first.tx.date))) continue;
          if (group.some(g => g.tx.pending !== false || g.paired)
            || cash.some(c => c.tx.pending !== false || c.paired || (!sameCard && notePays(c) !== first.account) || cardPaymentDestinationConflict(c.tx))) continue;
          const refs = [...group, ...cash].map(l => l.tx.coverageRef);
          if (refs.some(ref => typeof ref !== 'string' || !ref) || new Set(refs).size !== refs.length) continue;
          if (cash.some(c => c.tx.id != null && representedIds.has(String(c.tx.id)))) continue;
          const byRef = (a, b) => a.tx.date.localeCompare(b.tx.date) || String(a.tx.coverageRef).localeCompare(String(b.tx.coverageRef));
          // With fewer receipts than debits, the receipts go first to the debits whose own note proves them: what is left has no proof (Amendments 3.2, 3.3).
          const answered = [...cash].sort((a, b) => Number(!notePays(a)) - Number(!notePays(b)) || byRef(a, b)).slice(0, group.length);
          const sortedCards = [...group].sort(byRef), sortedCash = answered.sort(byRef);
          sortedCards.forEach((g, i) => { assigned.set(g, sortedCash[i]); handled.add(g); });
        }
        return assigned;
      };
      const pendingMirrors = new Map();
      const pairLegs = (cardLegs, cashLegs, reserveLegs, missing, onMissing, interchangeable = false) => {
        const pairs = [];
        const assignment = interchangeable ? interchangeableAssignment(cardLegs, cashLegs, reserveLegs) : new Map();
        for (const leg of cardLegs) {
          // Owner rule (Dale, via the lead): money onto the card counts
          // whatever household account it comes from, Savings included.
          const cash = assignment.has(leg) ? [assignment.get(leg)] : [...cashLegs, ...reserveLegs].filter(other => matches(leg, other));
          // The same predicate in both directions (census rank 1): a cash
          // leg whose note names one card does not also count as "near" an
          // equal same-day credit on another card.
          const back = cash.length === 1 ? (assignment.has(leg) ? [leg] : cardLegs.filter(other => matches(other, cash[0]))) : [];
          // A payment counts on the day its debit left, whatever names the card and whenever the card shows it (3.11; #1298 review):
          // one date for every path, so a later credit across payday or an opening rollover cannot move it or count it again.
          const date = interchangeable && cash.length === 1 && back.length === 1 ? cash[0].tx.date : leg.tx.date;
          const counted = date >= origin;
          if (cash.length === 1 && back.length === 1) {
            if (interchangeable && leg.tx.pending === true && cash[0].tx.pending === true
                && definiteNotedCard(cash[0].tx) === leg.account
                && cardPaymentNoteEvidence(cash[0].tx)?.byAmount !== true) pendingMirrors.set(cash[0], leg);
            // A posted debit whose own note names exactly this card, beside a
            // card receipt that is still pending, is not claimed by that
            // pending receipt: it stays free for its note to count it once
            // (notePaid), and the receipt counts nothing until it posts, when
            // the pair above counts it instead. Without the note nothing
            // changes (OD-044; desk ruling E: a ledger note always wins).
            // One noted "(by amount)" to this card stays free too: it is estimated, and its cash has left Bills (OD-042, Amendment 3.11).
            const notedBesidePending = leg.tx.pending === true && cash[0].tx.pending === false
              && (notePays(cash[0]) === leg.account || payingSidePayment(cash[0].tx)?.byAmountCard === leg.account);
            if (!notedBesidePending) cash[0].paired = true;
            if (counted && leg.tx.pending === false && cash[0].tx.pending === false) pairs.push({ card: leg, cash: cash[0], date });
          } else if (leg.tx.date < origin || leg.tx.pending === true) continue;
          else if (!cash.length) {
            // A posted debit that pays another card by its own note cannot be
            // this receipt's source. Other contradictory near legs still withhold.
            const conflictingCash = [...cashLegs, ...reserveLegs].some(other => {
              if (!near(leg, other)) return false;
              const destination = notePays(other);
              return other.tx.date < origin || !destination || destination === leg.account;
            });
            if (onMissing && !conflictingCash) onMissing(leg);
            else issue(missing, leg.tx.coverageRef);
          }
          else {
            // Amendment 3.1-1: a payment nobody named, among equal posted ones that can only be this card's (one receipt for each), leaves
            // the doubt on this card. All of them count as they would without the receipts: the named by their notes, the unnamed once, unassigned (3.3(2)).
            const peers = cardLegs.filter(other => cash.some(c => matches(other, c)));
            const oneCard = aggregate && interchangeable && cash.length > 1 && peers.length === cash.length
              && cash.some(c => !notePays(c)) && cash.every(c => c.tx.cardPaymentNoteByAmount !== true && (!notePays(c) || notePays(c) === leg.account))
              && peers.every(other => other.account === leg.account)
              && [...peers, ...cash].every(({ tx }) => tx.pending === false && tx.savingsPostingEvidence === 'posted'
                && !(tx.id != null && representedIds.has(String(tx.id))));
            if (oneCard) {
              pairDoubts.set(leg.account, new Set([...(pairDoubts.get(leg.account) || []), periodOf(leg.tx.date) || null]));
              continue;
            }
            issue('coverage-payment-pair-ambiguous', leg.tx.coverageRef);
            // A first-proof note can be allocated even when nearby payer
            // candidates compete. That ambiguity still vetoes a closed
            // minimum remainder for the affected card and period.
            if (missing === 'coverage-payment-source-unconfirmed') {
              // The consumer may have a proven household minimum without
              // any individual receipt link. A genuinely incomplete group
              // must not recover a paid tick from gross activity alone.
              if (cash.some(c => c.tx.cardMinimumBeforeClose === true)
                  || cash.filter(c => notePays(c) === leg.account).length > 1) {
                for (const candidate of cash) if (candidate.tx.cardMinimumOwned !== true
                    && notePays(candidate) === leg.account) {
                  disputedMinimumDebits.set(candidate.tx, { account: leg.account,
                    start: periodOf(candidate.tx.date), ambiguous: true });
                }
              }
              for (const row of [leg, ...cash]) {
                const start = periodOf(row.tx.date);
                if (start) ambiguousPaymentPeriods.add(paymentPeriodKey(leg.account, start));
              }
            }
          }
        }
        return pairs;
      };
      // A Bills or Savings leg is a coverage inflow: its cash left an account
      // the household hold does not otherwise count as funding. A payment
      // from Weekly also covers the card once (lead dispatch U3, census 11):
      // billsAccountPeriodBalance takes its non-household share off the
      // Bills-to-Weekly funding it counted against the hold, so that money is
      // not released twice (Codex P1, #849). A reversal back to Weekly has no
      // such reconciliation and still withholds.
      const fundedLeg = weeklyOk => pair => {
        const location = householdCashLocationId(pair.cash.tx);
        if (location === BILLS_ACCOUNT_ID || location === DESIGNATED_RESERVE_ID
          || pair.cash.tx.accountRole === 'household-reserve') return true;
        if (weeklyOk && location === WEEKLY_ACCOUNT_ID) return true;
        // SEAM1-r3 fix 4 (Manual p.17): any other account the plan maps as household cash is a valid payer, as Bills is;
        // its own observed balance already holds the debit. The payer's identity never withholds the payment.
        if (location == null && pair.cash.tx.accountRole === 'household-cash' && typeof mappedPayerId(pair.cash.tx) === 'string') return true;
        issue('coverage-weekly-funded-payment-unmodeled', pair.card.tx.coverageRef);
        return false;
      };
      // Lead dispatch U5: Lunch Money's own card-payment link. A posted group
      // (its rows share a parentId) that spans more than one account and holds
      // exactly one household-cash debit and one card-payment credit of equal
      // cents proves where that payment went: the two pair directly, whatever
      // their dates or notes. Any other cross-account group holding a payment
      // leg withholds. A same-account group (a split) and ungrouped legs pair
      // as before. Grouped legs never pair outside their group.
      const groupPairs = [];
      {
        const accountOf = tx => [tx.atlasAccountId, tx.accountId, tx.account].find(id => id != null && id !== '');
        const legOf = new Map();
        for (const [kind, list] of Object.entries(legs)) for (const leg of list) legOf.set(leg.tx, { kind, leg });
        const groupIds = new Set([...legOf.keys()].filter(tx => tx.parentId != null).map(tx => String(tx.parentId)));
        const grouped = new Set();
        for (const id of groupIds) {
          const members = input.filter(tx => tx && tx.parentId != null && String(tx.parentId) === id);
          if (new Set(members.map(accountOf)).size < 2 || spendingGroup(id)) continue;
          for (const tx of members) grouped.add(tx);
          const shaped = members.map(tx => legOf.get(tx));
          // A Savings debit is a reserve leg; it counts here as a Bills debit does
          // (owner rule; lead ruling, ATLAS LEAD 11, 2026-11-19).
          const cash = shaped.filter(m => m && (m.kind === 'cashDebit' || m.kind === 'reserveDebit'));
          const card = shaped.filter(m => m && m.kind === 'cardCredit');
          // A debit whose note names a card names its destination itself: a group
          // that puts it on another card's credit is contradictory (#1322 pre-review).
          const dest = cash.length === 1 ? cash[0].leg.tx.cardPaymentNoteDestination : null;
          const valid = members.length === 2 && cash.length === 1 && card.length === 1
            && ['household-cash', 'household-reserve'].includes(cash[0].leg.tx.accountRole)
            && cash[0].leg.tx.pending === false && card[0].leg.tx.pending === false
            && cash[0].leg.cents === card[0].leg.cents
            && (dest == null || dest === card[0].leg.account)
            // A debit whose payee and note name different cards pays no card,
            // grouped or not (obs 4 b; Codex P1 on #1407): the group withholds.
            && !cardPaymentDestinationConflict(cash[0].leg.tx);
          const counted = members.some(tx => savingsDate(tx.date) && tx.date >= origin);
          if (!valid) {
            if (counted) issue('coverage-payment-group-unconfirmed', (card[0] || cash[0] || shaped.find(Boolean))?.leg.tx.coverageRef);
            for (const m of shaped) if (m) m.leg.paired = true;
            continue;
          }
          cash[0].leg.paired = true; card[0].leg.paired = true;
          // One date rule with pairLegs (#1298): the debit's own.
          const date = cash[0].leg.tx.date;
          if (date >= origin) groupPairs.push({ card: card[0].leg, cash: cash[0].leg, date });
        }
        for (const kind of Object.keys(legs)) legs[kind] = legs[kind].filter(leg => !grouped.has(leg.tx));
      }
      const creditPairs = [...groupPairs,
        // Lead dispatch 2026-11-18 (Dale, stop 2): a posted payment credit
        // with no household cash leg covers no card; it is To confirm.
        ...pairLegs(legs.cardCredit, legs.cashDebit, legs.reserveDebit, 'coverage-payment-source-unconfirmed',
          leg => sourceUnconfirmed.push(leg), true)];
      // The TD issuer identity is the credit's own PAYMENT - THANK YOU
      // description, whatever category it is filed under (Codex P2, #1316).
      for (const pair of creditPairs) {
        if (pair.card.tx.pending === false && isTdCardPaymentCredit(pair.card.tx)
          && notePays(pair.cash) === pair.card.account) notedCreditPairs.push(pair);
      }
      // Lead dispatch (census rank 1; Grok Bot's note ruling, #1275/#1277):
      // A qualified debit already pays the one card its note names. Where
      // the incumbent proof can also link an issuer mirror, both rows are
      // one payment on the debit's date. No mirror is needed to pay by note.
      // A missing, unknown or two-card note is unchanged.
      const notePaid = [];
      for (const leg of [...legs.cashDebit, ...legs.reserveDebit]) {
        const account = notePays(leg);
        if (leg.paired || leg.tx.date < origin || !account) continue;
        // An unrelated receipt on another card cannot override a valid
        // payer note (OD-044). If the opening itself cannot support the
        // minimum walk, a note alone cannot restore a tick through the
        // gross payer fallback. An independent allocation still stands.
        if (leg.tx.cardMinimumOwned !== true && (!validOpening || periodOf(origin) !== origin)) {
          disputedMinimumDebits.set(leg.tx, { account, start: periodOf(leg.tx.date), ambiguous: true });
        }
        leg.paired = true;
        if (!incumbentNotePays(leg) && !savingsNames(leg.tx)) {
          const start = periodOf(leg.tx.date);
          if (start) billsNoteOnlyPeriods.add(paymentPeriodKey(account, start));
        }
        notePaid.push({ card: { tx: leg.tx, account, cents: leg.cents }, cash: leg, date: leg.tx.date });
      }
      const claimed = [...creditPairs, ...notePaid, ...payDown], placed = new Set(claimed.map(pair => pair.cash.tx)), paid = claimed.filter(fundedLeg(true));
      // One not paired above that the walk gives to a card all the same (a note "(by amount)" and no receipt, OD-042) is an estimate. It pays no
      // minimum and no purchase here; only its cash is added to what Bills paid that card (Amendment 3.11). One the minimum's owner counts for a
      // pay-down card is read at the end, with the minimum it paid.
      const guesses = [...walked].filter(([tx, { card }]) => !placed.has(tx) && !(tx.cardMinimumOwned === true && extraCounts(card)))
        .map(([tx, { card }]) => ({ card: { tx, account: card, cents: money(tx) }, cash: { tx, account: BILLS_ACCOUNT_ID, cents: money(tx) }, date: tx.date }));
      // A cash leg that already represents a scheduled occurrence (a card
      // minimum, a card-paid bill) settles that occurrence first; only the
      // rest of the pair can cover purchases, so one cash event never
      // relieves both a scheduled requirement and the household hold.
      // The card's own minimum occurrences are owned by the minimum-first step
      // below, so a represented minimum is not carved out here a second time.
      const minimumRows = (plan.obligations || []).filter(row => row && row.effect === 'payment'
        && row.debtId != null && !row.nonCash && isRevolvingCardAccount({ account: row.debtId }));
      const minimumIds = new Set(minimumRows.map(row => row.id));
      const scheduledByTx = new Map(), representedTotal = new Map(), billEntries = new Map();
      for (const entry of Array.isArray(packet.representedActuals) ? packet.representedActuals : []) {
        if (!entry) continue;
        for (const id of new Set([entry.transactionId, ...(Array.isArray(entry.transactionIds) ? entry.transactionIds : [])]
          .filter(id => id != null).map(String))) {
          const cents = savingsCents(entry.actual, true);
          representedTotal.set(id, cents == null || representedTotal.get(id) === null ? null
            : (representedTotal.get(id) || 0) + Math.abs(cents));
        }
        if (minimumIds.has(entry.id)) continue;
        const ids = new Set([entry.transactionId, ...(Array.isArray(entry.transactionIds) ? entry.transactionIds : [])]
          .filter(id => id != null).map(String));
        for (const id of ids) {
          billEntries.set(id, [...(billEntries.get(id) || []), entry]);
          const cents = savingsCents(entry.actual, true);
          scheduledByTx.set(id, cents == null || scheduledByTx.get(id) === null ? null
            : (scheduledByTx.get(id) || 0) + Math.abs(cents));
        }
      }
      for (const pair of paid) {
        const id = pair.cash.tx.id == null ? null : String(pair.cash.tx.id);
        const scheduled = id != null && scheduledByTx.has(id) ? scheduledByTx.get(id) : 0;
        const represented = id != null && representedTotal.has(id) ? representedTotal.get(id) : 0;
        if (scheduled == null || represented == null || represented > pair.card.cents) {
          issue('coverage-payment-scheduled-overlap-unresolved', pair.card.tx.coverageRef);
          pair.scheduled = pair.card.cents;
        } else pair.scheduled = scheduled;
      }
      // Each issuer return cancels exactly one payment: the latest unreturned one of the same cents to the same card, posted
      // on or before it and within reach. The cash the bank gave back, when it is seen, must have gone to the account that
      // paid. Equal payments from two accounts with no such cash, a different amount, conflicting evidence or no payment at
      // all tie to nothing: that card alone is To confirm and its payments are not trusted. A tied payment paid nothing, so it
      // leaves the walk below whole, in its own pay period, and the obligation it met is open again.
      // The bank side is cancelled only by the bank's own posted credit of the same cents to the account that paid, from the day of
      // the payment on, filed as a transfer, a payment or that card's own minimum. Income, another card's money, a transfer between own
      // accounts or a row filed as spending is not that credit.
      const bankCredits = pool.filter(tx => tx.pending === false && tx.savingsPostingEvidence === 'posted' && unit(tx) && money(tx) < 0
        && tx.accountRole === 'household-cash' && tx.isGroup !== true && tx.isIncome !== true && !tx.contradictoryEvidence
        && !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate
        && (paymentLike(tx) || (tx.internalTransferIdentity !== true && tx.externalCashDeposit !== true
          && (!tx.categoryLabel || tx.minimumCategoryDebt || TRANSFER_CATEGORY_LABELS.has(normalizeCategoryLabel(tx.categoryLabel))))));
      // That credit is proved to be this payment by the bank's own reference, back from where the payment went, or, where not both carry
      // one, by the ledger naming the card (its note or its category). The same amount alone proves nothing.
      const provedBack = (row, { card, cash }) => row.tfrReference && cash.tx.tfrReference
        ? row.tfrReference === cash.tx.tfrReference && row.tfrDirection === 'FR' && cash.tx.tfrDirection === 'TO'
        : definiteNotedCard(row) === card.account || row.minimumCategoryDebt === card.account;
      // `same`: every payment the return could undo. Of equal ones it does not matter which: the proof is that the credit is one of them.
      const bankGaveBack = (pair, tx, same = [pair]) => {
        const proof = row => provedBack(row, pair) ? 2 : same.some(other => provedBack(row, other)) ? 1 : 0;
        const [credit = null] = bankCredits.filter(row => -money(row) === pair.card.cents && mappedPayerId(row) === mappedPayerId(pair.cash.tx)
          && row.date >= pair.cash.tx.date && diffDays(tx.date, row.date) <= PAYMENT_RETURN_REACH_DAYS
          && [cardPaymentNoteEvidence(row)?.destination, row.cardPaymentDestination, row.minimumCategoryDebt]
            .every(named => typeof named !== 'string' || named === '' || named === pair.card.account))
          .sort((a, b) => proof(b) - proof(a) || a.date.localeCompare(b.date));
        if (credit) bankCredits.splice(bankCredits.indexOf(credit), 1);
        return credit && { date: credit.date, ...(proof(credit) ? { ref: credit.coverageRef } : {}) };
      };
      const untiedReturns = [], returned = { debits: new Map(), refs: new Set(), returns: new Set(), cashBack: new Set() };
      for (const leg of returnLegs.sort((a, b) => a.tx.date.localeCompare(b.tx.date)
        || String(a.tx.coverageRef).localeCompare(String(b.tx.coverageRef)))) {
        const { tx, account, cents } = leg;
        const cash = legs.cashCredit.filter(other => !other.paired && other.tx.pending === false && other.cents === cents
          && Math.abs(diffDays(other.tx.date, tx.date)) <= CARD_PAYMENT_PAIR_DAYS
          && [cardPaymentNoteEvidence(other.tx)?.destination, other.tx.cardPaymentDestination, other.tx.minimumCategoryDebt]
            .every(named => typeof named !== 'string' || named === '' || named === account))
          .sort((a, b) => a.tx.date.localeCompare(b.tx.date) || String(a.tx.coverageRef).localeCompare(String(b.tx.coverageRef)));
        const back = new Set(cash.map(other => mappedPayerId(other.tx))).size === 1 ? cash[0] : null;
        const undoable = pairs => tx.issuerReturnEvidence === 'conflict' || !tx.coverageRef ? [] : pairs.filter(pair =>
          pair.card.account === account && pair.card.cents === cents && !pair.scheduled
          && pair.cash.tx.date <= tx.date && pair.card.tx.date <= tx.date
          && diffDays(pair.cash.tx.date, tx.date) <= PAYMENT_RETURN_REACH_DAYS
          && (!back || (mappedPayerId(back.tx) === mappedPayerId(pair.cash.tx) && pair.cash.tx.date <= back.tx.date)))
          .sort((a, b) => a.cash.tx.date.localeCompare(b.cash.tx.date) || a.card.tx.date.localeCompare(b.card.tx.date)
            || String(a.card.tx.coverageRef).localeCompare(String(b.card.tx.coverageRef)));
        // A guess is undone as well, but only when the bank gave its money back: until then that cash is gone.
        const sure = undoable(paid), guess = sure.length ? null : undoable(guesses).pop(), undone = guess && bankGaveBack(guess, tx) ? guess : null;
        const candidates = undone ? [undone] : sure;
        // The bank's own credit back is explained by this return, tied or not: it names no other card.
        if (back) { back.paired = true; returned.cashBack.add(back.tx.coverageRef); }
        paymentReversalSeen = true;
        if (new Set(candidates.map(pair => mappedPayerId(pair.cash.tx))).size !== 1) {
          // With no payment on this card before it, it can undo nothing on the page: later payments stand. In the current pay
          // period the card is still held.
          const undoes = paid.some(pair => pair.card.account === account && pair.cash.tx.date <= tx.date);
          if (tx.date < origin || (!undoes && periodOf(tx.date) !== periodOf(asOf))) continue;
          cardIssue(account, 'coverage-payment-reversal-unresolved', periodOf(tx.date), tx.coverageRef);
          if (undoes) untiedReturns.push({ card: leg, cash: back || leg, untied: true });
          continue;
        }
        const target = candidates[candidates.length - 1];
        const list = undone ? guesses : paid;
        list.splice(list.indexOf(target), 1);
        // The card's own row reopens the minimum. Until the bank's credit is seen the cash is deducted once, on the day it left,
        // beside the minimum that is owed again.
        if (!undone && householdCashLocationId(target.cash.tx) === BILLS_ACCOUNT_ID) {
          const credit = bankGaveBack(target, tx, candidates);
          // A credit in a later period does not undo this one: the cash was gone when it ended (OD-043). The later period gets it back once,
          // when it is proved to be this payment (returnedCardCash).
          const late = credit && periodOf(credit.date) !== periodOf(target.cash.tx.date);
          if (!credit || late) cashNotBack.push({ account, accountLabel: label(account), date: target.cash.tx.date, spendingCardExcess: true, cents,
            ...(late ? { backOn: credit.date, backRef: credit.ref } : { awaitsBank: true }) });
        }
        identifiedReturns.set(tx.coverageRef, target);
        reversedPairs.add(target);
        returnDays.push({ account, start: periodOf(target.date || target.card.tx.date), day: tx.date });
        returned.returns.add(tx.coverageRef);
        returned.debits.set(target.cash.tx.coverageRef, { account, date: target.cash.tx.date, cents });
        for (const row of [target.cash, target.card, ...(back ? [back] : [])]) returned.refs.add(row.tx.coverageRef);
        for (const row of [target.cash, target.card, leg, ...(back ? [back] : [])]) used.add(row.tx.coverageRef);
      }
      if (returnLegs.length) paymentAllocations.returned = returned;
      // So does one that only the walk's receipt gives to its card (OD-044, #1982), never one the bank's own words pair.
      const own = (list, test) => list.filter(leg => ownPaymentLike(leg.tx) && test(leg)).length === 1;
      const ownWords = new Set(creditPairs.filter(pair => groupPairs.includes(pair) || own(legs.cardCredit, leg => fits(leg, pair.cash))
        && own([...legs.cashDebit, ...legs.reserveDebit], leg => fits(pair.card, leg)) && ownPaymentLike(pair.cash.tx)).map(pair => pair.cash.tx));
      for (const [tx, { receipt }] of walked) if ((tx.cardPaymentNoteByAmount === true || receipt && !ownWords.has(tx)) && !returned.refs.has(tx.coverageRef)) guessedDays.push(tx.date);
      const pendingIssuer = [...legs.cardCredit, ...legs.cardDebit].filter(leg => leg.tx.pending !== false);
      const pendingPayer = [...legs.cashDebit, ...legs.cashCredit, ...legs.reserveDebit].filter(leg => leg.tx.pending !== false);
      pendingPaymentLeg = pendingIssuer.length > 0 || pendingPayer.length > 0;
      if (pendingPaymentLeg && minimumGroups.length) {
        // Scope only a pending row with a reliable card identity. The
        // payer note can narrow a hold, never count an in-flight payment.
        const soundPending = tx => tx.pending === true && tx.savingsPostingEvidence === 'pending'
          && !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate && !tx.contradictoryEvidence
          && !tx.isGroup && !tx.parentId && !cardPaymentDestinationConflict(tx);
        for (const { tx, account } of pendingIssuer) {
          minimumMovementHolds.add(soundPending(tx) ? account : null);
        }
        for (const cash of pendingPayer) {
          // Pending packets may retain the card name without the
          // note provenance flag. Use the existing unique mirror
          // to corroborate the name, solely for the hold scope.
          const mirror = pendingMirrors.get(cash);
          minimumMovementHolds.add(mirror && soundPending(cash.tx) && soundPending(mirror.tx) ? mirror.account : null);
        }
      }
      const reversed = pairLegs(legs.cardDebit, legs.cashCredit, [], 'coverage-payment-reversal-unconfirmed').filter(fundedLeg(false));
      if (reversed.length) paymentReversalSeen = true;
      for (const pair of reversed) minimumMovementHolds.add(pair.card.account);
      reversed.push(...untiedReturns);
      // An unpaired posted payment leg on Bills, Weekly or Savings has an
      // unknown destination (Atlas partial review, #849). Dale's direction
      // (lead dispatch 2026-11-18): one unconfirmed card payment never blanks
      // the plan. A DEBIT out of a household account has already left that
      // account (its observed balance holds it), so it is applied to no card:
      // every card purchase stays reserved as if unpaid, which can only
      // understate the money left, never overstate it. It is listed To
      // confirm and the coverage is published as an estimate (below). A
      // CREDIT back into Bills from an unknown card still withholds: ignoring
      // money that came back could leave a purchase looking covered. So does
      // a debit out of Weekly (below).
      for (const leg of [...legs.cashDebit, ...legs.cashCredit, ...legs.reserveDebit]) {
        if (!leg.paired && leg.tx.date >= origin && leg.tx.pending === false) {
          // Only a debit out of Bills or Savings degrades. A Weekly debit's cash
          // was already counted against the household hold through the
          // Bills-to-Weekly funding, so ignoring it is not proven cautious.
          const location = householdCashLocationId(leg.tx);
          const fromBillsOrSavings = location === BILLS_ACCOUNT_ID || location === DESIGNATED_RESERVE_ID
            || leg.tx.accountRole === 'household-reserve';
          if (legs.cashCredit.includes(leg) && location === BILLS_ACCOUNT_ID && leg.tx.accountRole === 'household-cash') returnUnconfirmed.push(leg);
          else if (legs.cashCredit.includes(leg) || !fromBillsOrSavings) issue('coverage-payment-destination-unconfirmed', leg.tx.coverageRef);
          else {
            destinationUnconfirmed.push(leg);
            // Today's observed cash already reflects the debit. The
            // scoped period plan does not prove where it went. A later
            // statement can reveal that it paid prior principal, so the
            // same carry guard applies until its destination is known.
            if (location === BILLS_ACCOUNT_ID && leg.tx.accountRole === 'household-cash'
                && (!principalDay || leg.tx.date > principalDay)) principalDay = leg.tx.date;
          }
        }
      }
      // A return the ledger's own goal link names: the Budget leaves it alone, the goal purchase needs that much less repaid.
      const goalReturns = purposeUnconfirmed.filter(leg => !(moneyBackIn(leg.tx)?.matched > 0) && packet.savingsLinks?.evidence?.some(item => item?.direction === 'refund'
        && String(item.transactionRef) === String(leg.tx.id))).map(leg => ({ ...leg, goal: true }));
      // Walk each card's pay periods in order; the queue holds uncovered
      // posted purchases (confirmed opening carry first, then by date).
      const cards = new Map();
      const cardState = account => {
        if (!cards.has(account)) cards.set(account, { periods: new Map(), queue: [] });
        return cards.get(account);
      };
      const bucket = (account, date) => {
        const state = cardState(account), start = periodOf(date);
        if (!start) { issue('coverage-period-unavailable'); return null; }
        if (!state.periods.has(start)) state.periods.set(start, { purchases: [], refunds: [], payments: [], reversals: [] });
        return state.periods.get(start);
      };
      const ordered = Array.from(purchases.values())
        .sort((a, b) => a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref));
      for (const row of ordered) {
        if (payDownOnly.has(row.accountId)) { cardIssue(row.accountId, 'coverage-pay-down-card-activity-unexpected', periodOf(row.date)); continue; }
        if (row.audit.some(entry => entry.kind === 'confirmed-opening')) cardState(row.accountId).queue.push(row);
        else if (!row.pending) bucket(row.accountId, row.date)?.purchases.push(row);
      }
      for (const row of refundRows) bucket(row.account, row.tx.date)?.refunds.push(row);
      for (const pair of paid) bucket(pair.card.account, pair.date || pair.card.tx.date)?.payments.push(pair);
      for (const pair of reversed) bucket(pair.card.account, pair.card.tx.date)?.reversals.push(pair);
      for (const { card, cash: leg } of guesses) {
        const period = bucket(card.account, leg.tx.date);
        if (period) (period.estimated ||= []).push(leg);
      }
      // One still pending whose note names its card has left Bills too (OD-089): what goes beyond the purchases comes off from the first day,
      // as when it posts. It pays no minimum before that (OD-088). Only while its period is still running: a finished one is read and saved
      // from what has posted. An equal posted payment that names no other card (its note may come later), that day or up to HOLD_CHARGE_WINDOW_DAYS (3) later, may be its copy:
      // each holds one pending payment back, so one payment never counts twice (3.3: low is allowed, high is not).
      const byDay = [...rows].sort((a, b) => a.date.localeCompare(b.date)), copies = new Set();
      const goesTo = (tx, card) => { const payer = payingSidePayment(tx); return [payer?.cardId, payer?.byAmountCard].includes(card); };
      const mayPay = (row, card) => { const payer = payingSidePayment(row); return ![payer?.cardId, payer?.byAmountCard].some(id => id && id !== card); };
      for (const tx of byDay) {
        if (!aggregate || tx.pending !== true || tx.savingsPostingEvidence !== 'pending' || !billsCash(tx) || !(money(tx) > 0) || !unit(tx) || tx.contradictoryEvidence === true
          || tx.pendingPostedDuplicate === true || tx.pendingPostedAmbiguous === true || tx.supersededByPostedId != null) continue;
        const card = cardPaymentNoteEvidence(tx)?.destination;
        if (!card || (periodOf(tx.date) !== pendingPurchaseCycleStart && (!opts.finishedPendingDisplayPeriod || periodOf(tx.date) !== opts.finishedPendingDisplayPeriod
          || !opts.finishedPendingDisplayRefs?.has(tx.coverageRef || tx.id))) || !goesTo(tx, card) || !debtRows.some(row => row.id === card) || !isRevolvingCardAccount({ account: card })) continue;
        const copy = byDay.find(row => !copies.has(row) && row.pending === false && row.savingsPostingEvidence === 'posted' && billsCash(row)
          && money(row) === money(tx) && row.date >= tx.date && diffDays(tx.date, row.date) <= 3 && mayPay(row, card));
        const period = copy ? null : bucket(card, tx.date);
        if (copy) copies.add(copy);
        if (period) (period.estimated ||= []).push({ tx, account: BILLS_ACCOUNT_ID, cents: money(tx) });
      }
      // RF5 (NF1; owner rule: preserve known payment and cash facts). A posted payment reversal identifies the payment it
      // returns when that card, source account and cents paid it in the same pay period, on or before the reversal.
      // Same-source equal payments are the same cash, so the latest is cut (the existing order). Only an identified
      // reversal is narrowed to its own payment; any other reversal keeps every existing guard.
      const legOrder = (a, b) => a.card.tx.date.localeCompare(b.card.tx.date)
        || String(a.card.tx.coverageRef).localeCompare(String(b.card.tx.coverageRef));
      const reversalTargets = new Map();
      for (const rev of reversed.slice().sort(legOrder)) {
        const day = rev.card.tx.date, start = periodOf(day);
        const taken = new Set(reversalTargets.values());
        const candidates = paid.filter(pair => pair.card.account === rev.card.account && !pair.scheduled
          && pair.card.cents === rev.card.cents && pair.cash.tx !== pair.card.tx && !taken.has(pair)
          && householdCashLocationId(pair.cash.tx) === householdCashLocationId(rev.cash.tx)
          && periodOf(pair.card.tx.date) === start && pair.card.tx.date <= day && pair.cash.tx.date <= rev.cash.tx.date)
          .sort(legOrder);
        if (!start || !candidates.length || !rev.card.tx.coverageRef || rev.untied) continue;
        reversalTargets.set(rev, candidates[candidates.length - 1]);
        identifiedReturns.set(rev.card.tx.coverageRef, candidates[candidates.length - 1]);
      }
      // Owner amendment (lead, #787, amends 6641053911): per card and period
      // the required inflow is the minimum due in the period plus net new
      // purchases. Payments apply to the minimum occurrence first.
      const currentEnd = spendingCycle(plan, asOf)?.end || asOf;
      const currentPeriodStart = spendingCycle(plan, asOf)?.start || null;
      const previousPeriodStart = currentPeriodStart ? spendingCycle(plan, addDays(currentPeriodStart, -1))?.start || null : null;
      for (const row of minimumRows) {
        if (origin > currentEnd) continue;
        for (const occurrence of obligationOccurrences(row, origin, currentEnd, null, plan)) {
          const cents = savingsCents(occurrence.amount);
          if (cents == null) { issue('coverage-minimum-amount-unknown'); continue; }
          if (!cents) continue;
          const period = bucket(row.debtId, occurrence.date);
          const scheduledDate = occurrence.scheduledDate || occurrence.date;
          const reflectedThrough = statementPaymentsReflectedThrough(plan, row.id, scheduledDate);
          const issuer = occurrence.statement && occurrence.dateConfidence === 'confirmed'
            ? row.statementOccurrences?.find(s => s?.scheduledDate === scheduledDate) : null;
          // A voluntary repayment floor may exceed the actual statement. Only
          // the amount required by the issuer can become past due.
          if (period) (period.minimums = period.minimums || []).push({ id: row.id,
            scheduledDate, date: occurrence.date, cents, covered: 0,
            ...(occurrence.statement ? { statement: true } : {}),
            ...(issuer ? { issuerCents: savingsCents(issuer.minimum) } : {}),
            ...(reflectedThrough ? { reflectedThrough } : {}) });
        }
      }
      const remainingCents = row => savingsCents(row.amount) - savingsCents(row.refunded) - savingsCents(row.covered);
      // Grok Bot (rule 17, #1620 7201859819): bank lines read a generic transfer-to-card description that names no card,
      // and many card transfers are purchase backfill, not minimums. A payment is confirmed card-payment evidence for a
      // carried remainder only when the household debit's own `card payment:` note names this card: one card, not
      // "(by amount)", with no payee/note conflict. The card-side credit, the amount and the description never are.
      const confirmedCardPaymentNote = (pair, account) => {
        const tx = pair && pair.cash && pair.cash.tx;
        const note = tx ? cardPaymentNoteEvidence(tx) : null;
        if (!note) return !!tx && savingsNames(tx) === account;
        return note.destination === account && note.byAmount !== true && !cardPaymentDestinationConflict(tx);
      };
      const laterPayments = laterMinimums(plan, packet, asOf, minimumRows, paid, confirmedCardPaymentNote);
      // Without surviving statement evidence the gross debit must not
      // reappear as a minimum via either the ledger or the payer fallback.
      for (const pair of paid) {
        const tx = pair.cash.tx, account = pair.card.account;
        if (tx.cardMinimumOwned || !issuerReturns.length) continue;
        const returns = returnedAfter(account, tx.date, pair);
        if (returns.length) disputedMinimumDebits.set(tx, { account, start: periodOf(tx.date),
          ambiguous: returns.some(r => money(r) !== pair.cash.cents) });
      }
      const excludeMinimum = pair => disputedMinimumDebits.has(pair.cash.tx)
        || (pair.cash.tx.cardMinimumBeforeClose === true && pair.cash.tx.cardMinimumOwned !== true);
      // #2439: a category can prove statement ownership before the issuer
      // mirror arrives. A paired payment already has its allocation. Only an
      // unpaired owned debit needs protection from the gross payer fallback.
      if (opts.paymentDiagnostics && (laterPayments.size || disputedMinimumDebits.size)) {
        const unpaired = new WeakMap(disputedMinimumDebits);
        for (const [tx, owner] of laterPayments) {
          if (tx.minimumCategoryDebt === owner.account && !paid.some(pair => pair.cash.tx === tx)) unpaired.set(tx, owner);
        }
        paymentAllocations.unpairedLater = unpaired;
      }
      const consume = (state, cents, field, kind, only = null) => {
        const taken = [];
        // RF5: a purchase reserved for its matched Savings goal repayment is consumed only by that repayment.
        if (only || state.queue.some(row => savingsReserved.has(row))) {
          for (const row of state.queue) {
            if (cents <= 0) break;
            if (only ? !only.has(row) : savingsReserved.has(row)) continue;
            const take = Math.min(cents, remainingCents(row));
            if (take <= 0) continue;
            row[field] = (savingsCents(row[field]) + take) / 100;
            row.audit.push({ kind, amount: take / 100 });
            taken.push({ ref: row.ref, date: row.date, amount: take / 100, categoryLabel: row.categoryLabel, cents: take });
            cents -= take;
          }
          state.queue = state.queue.filter(row => remainingCents(row) > 0);
          return { taken, left: cents };
        }
        while (cents > 0 && state.queue.length) {
          const row = state.queue[0], take = Math.min(cents, remainingCents(row));
          if (take > 0) {
            row[field] = (savingsCents(row[field]) + take) / 100;
            row.audit.push({ kind, amount: take / 100 });
            taken.push({ ref: row.ref, date: row.date, amount: take / 100, categoryLabel: row.categoryLabel, cents: take });
            cents -= take;
          }
          if (remainingCents(row) <= 0) state.queue.shift();
        }
        return { taken, left: cents };
      };
      // What a purchase is, asked by every card and period below: sorted once. It is read from the purchase's bank row, the plan and the packet, and
      // this walk changes none of them any more (it writes only `covered` and `refunded` on its own rows).
      const sorted = new Map(), sortOf = row => sorted.get(row.ref)
        || sorted.set(row.ref, classifyCurrentPeriodTransaction(byRef.get(row.ref) || {}, plan, { packet })).get(row.ref);
      const ordinaryPurchase = row => byRef.get(row.ref)?.pending === false && byRef.get(row.ref).savingsPostingEvidence === 'posted' && inBudget(row);
      const inBudget = row => {
        const tx = byRef.get(row.ref);
        const kind = sortOf(row);
        return !tx.representedBill && kind.householdSpending === true && !kind.tagged
          // A charge nobody has sorted yet is a purchase in Other spending, inside the Budget (Amendments 3.3, 3.11).
          && (kind.kind === 'unclassified' || (kind.kind === 'spend' && !kind.needsConfirmation));
      };
      const goalTagged = row => sortOf(row).tagged === true;
      // Bills charged to a card. The Bills section of the same pay period holds exactly these cents, pending as posted, so repaying the
      // card for one is no extra (3.11).
      const billCharges = ordered.filter(row => {
        const tx = byRef.get(row.ref), entries = tx?.representedBill === true && billEntries.get(String(tx.id));
        return entries?.length === 1 && savingsCents(entries[0].actual, true) === savingsCents(row.amount)
          && periodOf(entries[0].date) === periodOf(row.date) && entries[0].pendingMismatch !== true
          && (row.pending ? entries[0].sortedPending === true : entries[0].pending !== true);
      });
      const byLegDate = (a, b) => a.card.tx.date.localeCompare(b.card.tx.date)
        || String(a.card.tx.coverageRef).localeCompare(String(b.card.tx.coverageRef));
      // RF5 (owner rule, Operating Manual v3.0 pp.14,17-18,20,24-25 and the owner's later clarification): a Savings-funded
      // card repayment is for a Savings-goal purchase. It follows a purchase's valid goal tag, never posting order or
      // account priority. A confirmed same-card Savings repayment matches only the UNIQUE compatible tagged purchase:
      // equal cents, or the purchase rounded up to the next whole dollar (29.65 -> 30; no other tolerance), posted on or
      // before both payment legs, with the payment inside that goal tag's link window, and no other compatible Savings
      // repayment for that purchase. Anything else is uncertain: the repayment allocates to no purchase.
      const tagLinks = Array.isArray(packet?.savingsLinks?.links) ? packet.savingsLinks.links.filter(link => link
        && link.type === 'tag' && link.status === 'linked' && savingsDate(link.effectiveFrom) && savingsDate(link.effectiveThrough)) : [];
      const goalTagOf = row => {
        const tx = byRef.get(row.ref);
        if (!tx || row.pending || tx.pending !== false || tx.savingsPostingEvidence !== 'posted') return null;
        const kind = sortOf(row);
        return kind.kind === 'savings-item' && kind.tagged === true && kind.direction === 'charge' && kind.occurrenceKey
          ? kind.occurrenceKey : null;
      };
      const inTagWindow = (key, day) => tagLinks.some(link => link.occurrenceKey === key
        && link.effectiveFrom <= day && day <= link.effectiveThrough);
      const roundedMatch = (purchase, payment) => purchase > 0 && (payment === purchase
        || (purchase % 100 !== 0 && Math.ceil(purchase / 100) * 100 === payment));
      const savingsMatches = new Map(), savingsReserved = new Set(), savingsOpen = new Map(), savingsOwed = new Map();
      {
        // RF6: an identified return excludes its payment only. Unresolved returns still block the card.
        const returnedPayments = new Set(reversalTargets.values());
        const reversedCards = new Set(reversed.filter(rev => !reversalTargets.has(rev)).map(rev => rev.card.account));
        const savingsPairs = paid.filter(pair => savingsLegOf(pair.cash.tx) && !pair.scheduled && pair.cash.tx !== pair.card.tx
          && !returnedPayments.has(pair) && !reversedCards.has(pair.card.account) && pair.cash.tx.savingsPostingEvidence === 'posted'
          && pair.card.tx.savingsPostingEvidence === 'posted');
        const tagged = savingsPairs.length ? ordered.filter(row => !row.pending && !payDownOnly.has(row.accountId)
          && !row.audit.some(entry => entry.kind === 'confirmed-opening'))
          .map(row => ({ row, key: goalTagOf(row) })).filter(entry => entry.key) : [];
        const fits = (pair, { row, key }) => row.accountId === pair.card.account
          && roundedMatch(savingsCents(row.amount), pair.card.cents)
          && row.date <= pair.card.tx.date && row.date <= pair.cash.tx.date
          && inTagWindow(key, pair.card.tx.date) && inTagWindow(key, pair.cash.tx.date);
        for (const pair of savingsPairs) {
          const rows = tagged.filter(entry => fits(pair, entry));
          if (rows.length === 1 && savingsPairs.filter(other => fits(other, rows[0])).length === 1) {
            savingsMatches.set(pair, rows[0].row);
            savingsReserved.add(rows[0].row);
          }
        }
        // RF5 split / multi-purchase (TABLES1 S2; TL D9 Dec 19: positive evidence only). Take the CLOSED group on one card: every
        // still-unmatched Savings repayment and every tagged purchase linked to it by the date and tag-window test above (any amount).
        // It matches only as ONE unreserved purchase with 2+ repayments adding to it exactly (no round-up: TL Dec 20), or ONE repayment
        // with 2+ unreserved purchases adding to it exactly. Any other group (an extra payment, another goal's purchase, two of each,
        // a cent short) could belong elsewhere: it allocates to no purchase, as before.
        const near = (pair, { row, key }) => row.accountId === pair.card.account && row.date <= pair.card.tx.date
          && row.date <= pair.cash.tx.date && inTagWindow(key, pair.card.tx.date) && inTagWindow(key, pair.cash.tx.date);
        const loose = savingsPairs.filter(pair => !savingsMatches.has(pair)), grouped = new Set();
        for (const first of loose) {
          if (grouped.has(first)) continue;
          const pairs = new Set([first]), rows = new Set();
          for (let grew = true; grew;) {
            grew = false;
            for (const entry of tagged) if (!rows.has(entry) && [...pairs].some(pair => near(pair, entry))) { rows.add(entry); grew = true; }
            for (const pair of loose) if (!pairs.has(pair) && [...rows].some(entry => near(pair, entry))) { pairs.add(pair); grew = true; }
          }
          pairs.forEach(pair => grouped.add(pair));
          const group = [...pairs], bought = [...rows].map(entry => entry.row);
          if (!bought.length || group.length + bought.length < 3 || (group.length > 1 && bought.length > 1)
            || bought.some(row => savingsReserved.has(row))) continue;
          const paidCents = group.reduce((sum, pair) => sum + pair.card.cents, 0);
          const boughtCents = bought.reduce((sum, row) => sum + savingsCents(row.amount), 0);
          if (!Number.isSafeInteger(paidCents) || !Number.isSafeInteger(boughtCents)
            || paidCents !== boughtCents) continue;
          for (const pair of group) savingsMatches.set(pair, bought);
          for (const row of bought) { savingsReserved.add(row); savingsOpen.set(row, group.length); }
        }
      }
      // The category reader includes independently settled early payments,
      // including those with no card-side mirror in this period.
      const minimumPayments = cardMinimumState(plan, asOf).payments;
      const satisfied = new Set(minimumPayments.filter(p =>
        p.issuerMinimumStatus === 'satisfied' && p.cashInclusionStatus === 'included'
        && p.householdPaymentEvidence !== 'conflict').map(p => p.occurrenceKey));
      // A dated opening may already represent the original obligation
      // even when the posted row is outside this card's current feed.
      const represented = Array.isArray(plan.opening?.representedEvents)
        ? plan.opening.representedEvents.filter(r => r?.id && savingsDate(r.date)
          && savingsDate(plan.opening.asOf) && plan.opening.asOf <= asOf
          && representedEventEffectiveBy(r, asOf)) : [];
      const closedPayers = new Map();
      const payerSettled = (account, start, due) => {
        if (!closedPayers.has(start)) {
          const cycle = spendingCycle(plan, start);
          if (!cycle || cycle.start !== start || cycle.end >= asOf || packet.coverageStart > start
              || packet.coverageThrough < cycle.end || packet.observationAsOf !== asOf
              || !coverageEvidenceComplete(packet.transactionCoverage, packet)) return false;
          closedPayers.set(start, CardPeriodMovement.closedPayer(packet, start, cycle.end, payerReading, paymentAllocations.unpairedLater, paymentAllocations.returned));
        }
        return closedPayers.get(start)(account) >= due;
      };
      // A return that lands on another card than its purchase stood on. The Budget counts that purchase less by it, but its own card is still owed whole: what
      // Bills sends there beyond what the Budget counts is gone. Less debt on the other card is no money in Bills, except for what this return covers of
      // purchases counted there, which then cost Bills that much less. So the card it landed on goes first, and keeps what it used (`landed`).
      const crossed = purposeUnconfirmed.flatMap(leg => { const back = moneyBackIn(leg.tx), start = periodOf(leg.tx.date);
        return (back?.purchases || []).filter(bought => bought.account !== leg.account && cards.has(bought.account))
          .map(bought => ({ leg, start, date: leg.tx.date, on: bought.account, late: bought.late, cents: bought.cents })); });
      const landed = new Map(), receives = account => (crossed.some(row => row.leg.account === account) ? 0 : 1);
      for (const [account, state] of Array.from(cards).sort((a, b) => receives(a[0]) - receives(b[0]) || a[0].localeCompare(b[0]))) {
        const periodList = Array.from(state.periods).sort((a, b) => a[0].localeCompare(b[0]));
        // No activity is needed for a confirmed past-due amount to remain
        // open. Gaps in the list are quiet periods within the proved window.
        if (currentPeriodStart && !state.periods.has(currentPeriodStart)
          && periodList.some(([start, p]) => start < currentPeriodStart
            && (p.minimums?.some(m => m.issuerCents > 0)
              || repaymentCarryCandidates && start === previousPeriodStart && p.purchases.length))) {
          state.periods.set(currentPeriodStart, { purchases: [], refunds: [], payments: [], reversals: [], carryOnly: true });
          periodList.push([currentPeriodStart, state.periods.get(currentPeriodStart)]);
        }
        const lastStart = periodList.length ? periodList[periodList.length - 1][0] : null;
        let previous, priorStart;
        // A pay-down card keeps no queue: what the periods took off for its purchases and bills, less what its payments repaid since.
        let downOpen = 0, downThrough = '';
        // What earlier periods took off for purchases nobody has repaid yet, by the cash itself: never more than that is left for a later payment to repay.
        let stillOpen = Infinity, interestLeft = 0;
        // Of what those periods took off, what Savings repaid instead: the card is owed it no more, but it never left Bills. What Bills sends beyond all the
        // card is owed is that money first, so it comes off once over the periods. Never a goal's purchase (no Budget took it off) and never interest.
        let neverLeft = 0;
        // #2608: what Savings sent this card without an exact match, and what it repaid of the card's goal purchases with it, for Bills' payments only.
        const giftRepaid = new Map(), savingsUsed = new Map();
        // What this card is still owed though the Budget no longer counts it, because its return landed elsewhere (awayFrom). Whichever of the household's cash
        // accounts repays it, that money is gone, once. Of the rest only Bills' cash counts, as before.
        let awayOpen = 0;
        // Not on a pay-down card: all its cash is weighed by itself.
        const charged = test => payDownOnly.has(account) ? 0 : (chargedInterest.get(account) || []).reduce((sum, row) => sum + (row.start && test(row.start) ? row.cents : 0), 0);
        const downCounted = test => ordered.reduce((sum, row) => sum + (row.accountId === account && !row.pending && byRef.has(row.ref) && periodOf(row.date) && test(periodOf(row.date))
          && (inBudget(row) || billCharges.includes(row)) ? savingsCents(row.amount) : 0), 0);
        // #2624: a return of an earlier period's purchase settles what was still open of it on its day. What the card already had is a credit there: it
        // makes neither this period's purchases nor what was repaid before it cost less. What is sent after it finds that much less to repay.
        const lateLegs = new Map(purposeUnconfirmed.filter(leg => leg.account === account).flatMap(leg => { const late = moneyBackIn(leg.tx)?.late;
          return late > 0 ? [[leg.tx, { start: periodOf(leg.tx.date), date: leg.tx.date, cents: savingsCents(late) }]] : []; }));
        // What such returns took off this card's own purchases, less what they covered where they landed.
        const awayFrom = crossed.filter(row => row.on === account).map(row => { const used = Math.min(row.cents, landed.get(row.leg) || 0);
          landed.set(row.leg, (landed.get(row.leg) || 0) - used); return { ...row, cents: row.cents - used }; });
        for (const row of awayFrom) if (row.late && row.cents > 0) lateLegs.set(row, row);
        for (const [start, period] of periodList) {
          const purchased = period.purchases.reduce((sum, row) => sum + savingsCents(row.amount), 0);
          const priorOutstanding = state.queue.length > 0;
          // Repaying what an earlier period counted takes nothing off this one (Amendment 3.11): it is part of the target, not a refusal.
          // Interest an earlier period took off is older debt too, as far as nobody has paid it. No row of the queue holds it.
          const queued = test => state.queue.reduce((sum, row) => sum + (test(row) ? Math.max(0, remainingCents(row)) : 0), 0);
          // A period in which the card did nothing else is not in this list, but its interest came off all the same.
          const quiet = charged(day => day < start && (priorStart === undefined || day > priorStart));
          const between = [...lateLegs.values()].filter(back => back.start < start && back.start > priorStart), cameBack = rows => rows.reduce((sum, back) => sum + back.cents, 0);
          awayOpen += Math.min(cameBack(between.filter(back => back.leg)), state.queue.reduce((sum, row) => sum + Math.max(0, remainingCents(row)), 0));
          neverLeft = Math.max(0, neverLeft - Math.max(0, cameBack(between) - stillOpen - quiet));
          stillOpen = Math.max(0, stillOpen + quiet - cameBack(between));
          interestLeft = Math.min(interestLeft + quiet, Math.max(0, stillOpen - queued(() => true)));
          // Payments nobody can tell apart prove nothing about it.
          const olderInterest = ambiguousPaymentPeriods.has(paymentPeriodKey(account, start)) ? 0 : interestLeft;
          const olderOpen = Math.min(stillOpen, queued(() => true) + olderInterest);
          // Of it, what the earlier periods are known to have taken off.
          const olderCounted = Math.min(stillOpen, queued(row => ordinaryPurchase(row) || billCharges.includes(row)) + olderInterest);
          // #2520: an earlier goal was never deducted from Surplus as a Budget purchase. Keep its still-unpaid part separate from
          // older debts the earlier period actually counted. An unmatched Savings payment can have met part of it in that period.
          const olderGifts = state.queue.reduce((sum, row) => sum + (goalTagOf(row) && !billCharges.includes(row) && !heldOnBills.includes(row)
            ? Math.max(0, remainingCents(row) - (giftRepaid.get(row) || 0)) : 0), 0);
          state.queue.push(...period.purchases);
          let refunded = 0, paidIn = 0, reversedOut = 0;
          const applyLinkedRefund = refund => {
            // It may already be paid or resolved; never move that unused credit
            // to a different purchase (including an older one on this card).
            const index = state.queue.indexOf(refund.original);
            if (index >= 0) {
              const take = Math.min(refund.cents, remainingCents(refund.original));
              if (take > 0) {
                refund.original.refunded = (savingsCents(refund.original.refunded) + take) / 100;
                refund.original.audit.push({ kind: 'aggregate-refund', amount: take / 100 });
                refunded += take;
                used.add(refund.tx.coverageRef);
                acceptedRefunds.set(refund.tx.coverageRef, { account: refund.account, cents: take, originalDate: refund.original.date });
              }
              if (remainingCents(refund.original) <= 0) state.queue.splice(index, 1);
            }
          };
          // A later fee reversal must not move a prior payment to an
          // unrelated purchase. Apply it only to the unpaid fee, after
          // earlier payments and before any strictly later repayment.
          const feeCredits = [];
          for (const refund of period.refunds.sort((a, b) => a.tx.date.localeCompare(b.tx.date))) {
            if (refund.original) {
              if (refund.tx.annualFeeReversalOf) feeCredits.push(refund);
              else applyLinkedRefund(refund);
              continue;
            }
            consume(state, refund.cents, 'refunded', 'aggregate-refund');
            refunded += refund.cents; used.add(refund.tx.coverageRef);
          }
          let unidentifiedOut = 0;
          const identifiedCut = new Map();
          for (const pair of period.reversals) {
            reversedOut += pair.card.cents; used.add(pair.card.tx.coverageRef); used.add(pair.cash.tx.coverageRef);
            const target = reversalTargets.get(pair);
            if (target && period.payments.includes(target)) identifiedCut.set(target, (identifiedCut.get(target) || 0) + pair.card.cents);
            else unidentifiedOut += pair.card.cents;
          }
          // RF5 (NF1): a payment is treated as possibly returned only when it is the identified one or a reversal
          // in this period is not identified with a payment.
          const pairReturned = pair => identifiedCut.has(pair) || unidentifiedOut > 0;
          // A payment reversal reduces this period's payments, latest first.
          // One that exceeds them would uncover earlier coverage: withhold.
          const sortedPayments = period.payments.sort(byLegDate);
          for (const pair of sortedPayments) paidIn += pair.card.cents - pair.scheduled;
          // An issuer return tied to no payment already holds its own card. Only the other reversals withhold the page.
          const untiedOut = period.reversals.reduce((sum, pair) => sum + (pair.untied ? pair.card.cents : 0), 0);
          if (reversedOut - untiedOut > paidIn) issue('coverage-payment-reversal-unresolved');
          for (const pair of period.reversals) aggregateReversalCashRefs?.add(pair.cash.tx.coverageRef);
          let toReverse = Math.min(unidentifiedOut, paidIn - [...identifiedCut.values()].reduce((sum, cents) => sum + cents, 0));
          const effective = new Map();
          for (const pair of sortedPayments.slice().reverse()) {
            const own = Math.min(identifiedCut.get(pair) || 0, pair.card.cents - pair.scheduled);
            const free = Math.min(Math.max(0, toReverse), pair.card.cents - pair.scheduled - own); toReverse -= free;
            const cut = own + free;
            effective.set(pair, pair.card.cents - pair.scheduled - cut);
            if (cut > 0) reversedPairs.add(pair);
          }
          // #2440. Read only the preceding state, never the sum of past
          // states. A quiet payday does not forgive a confirmed minimum.
          // Keep its original key and let each settled cent reduce it once.
          period.minimums = period.minimums || [];
          if (previous && start <= currentPeriodStart) {
            const priorKey = paymentPeriodKey(account, priorStart);
            const prior = previous.minimums || [];
            const unplaced = destinationUnconfirmed.some(leg => periodOf(leg.tx.date) === priorStart
              && !leg.tx.cardMinimumOwned && (!notePays(leg) || notePays(leg) === account));
            const priorAmbiguous = ambiguousPaymentPeriods.has(priorKey);
            const currentAmbiguous = ambiguousPaymentPeriods.has(paymentPeriodKey(account, start));
            // Payment eligibility is checked independently for each posted pair below.
            const statement = period.minimums.find(m => m.issuerCents > 0);
            for (const m of prior) {
              const due = m.issuerCents;
              if (!(due > 0) || m.covered >= due || satisfied.has(m.id + '@' + m.scheduledDate)
                  || represented.some(r => r.id === m.id && (r.date === m.scheduledDate || r.date === m.date))
                  || (billsNoteOnlyPeriods.has(priorKey) && (priorAmbiguous || unplaced))) continue;
              // Rule 17. Partial evidence must be attributable to this
              // statement. A generic transfer cannot establish a remainder.
              const knownPartial = m.covered > 0 && m.covered < due
                && (m.payments || []).length && m.payments.every(part => part.confirmedNote);
              if (m.covered > 0 && !knownPartial) continue;
              const missed = m.covered === 0 && !m.partPaid;
              // Zero in the purchase ledger alone does not prove nonpayment.
              // An unassigned posted debit may already have settled via #1982.
              if (missed && (priorAmbiguous || prior.filter(p => p.issuerCents > 0 && !p.carriedFrom).length > 1
                  || (!m.carriedFrom && cardIssues.has(account))
                  || (unplaced && !m.carriedFrom && payerSettled(account, priorStart, due)))) continue;
              let open = due - m.covered;
              if (statement) {
                // A later issuer total can overlap an outstanding minimum.
                // Keep its origin unresolved, never declare it settled by
                // date alone. Only the uncovered difference needs another
                // hold. A scheduled estimate cannot absorb any of it.
                (statement.priorMinimums ||= []).push(...(m.priorMinimums || []), {
                  obligationId: m.id, scheduledDate: m.scheduledDate, from: m.date, remaining: open / 100 });
                const overlap = Math.min(open, statement.issuerCents - (statement.overlap || 0));
                // Keep the unresolved bound even after a payment covers
                // the newer statement. Recompute from the original proof.
                const key = m.id + '@' + m.scheduledDate;
                if (overlap && !unresolvedArrears.has(key)) unresolvedArrears.set(key, {
                  obligationId: m.id, scheduledDate: m.scheduledDate, dueDate: m.date,
                  maximumAdditional: overlap / 100, debtId: account });
                statement.overlap = (statement.overlap || 0) + overlap;
                open -= overlap;
                if (!open) continue;
              }
              // The evidence needed to settle a previously untouched
              // statement is stricter than the evidence needed to see it.
              const held = missed && (unidentifiedOut > 0 || currentAmbiguous
                || destinationUnconfirmed.some(leg => periodOf(leg.tx.date) === start));
              period.minimums.push({ id: m.id, scheduledDate: m.scheduledDate, date: m.date, cents: open,
                issuerCents: open, covered: 0, carriedFrom: m.date, carriedInto: start, partPaid: !missed,
                held, missed, reflectedThrough: m.reflectedThrough, priorMinimums: m.priorMinimums });
            }
          }
          previous = period;
          priorStart = start;
          const minimums = (period.minimums || []).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
          // #2496. Only a closed set of verified Bills payments against this
          // period's ordinary purchases can establish excess principal. Never
          // apply that shortcut to an older hold or a scheduled allocation.
          const cutoffMinimum = minimums[0]?.reflectedThrough ? minimums[0] : null;
          // Amendment 3.11 holds in every finished period too. The interest read here is the running period's; a finished one weighs
          // its own (closedCardInterest).
          const running = start === currentPeriodStart, closing = start === previousPeriodStart;
          // One payment, one job (3.8, 3.11): what earlier periods already sent for a minimum due here is part of what is paid on it.
          const everyday = !payDownOnly.has(account);
          for (const m of minimums) {
            // The first day a payment counts toward this minimum; none when its statement day is unknown.
            m.from = cardMinimumPaidFrom(plan, debtRows, account, m.date);
            for (const part of m.carriedFrom ? [] : earlyParts.get(m.id + '@' + m.scheduledDate) || []) {
              m.covered = Math.min(m.cents, m.covered + part.cents);
              m.counted = m.before = m.covered;
              (m.payments = m.payments || []).push(part);
            }
          }
          // Sent before its statement closed, a payment settles nothing of it (D310 b): that minimum stays owing and is carried whole.
          const tooEarly = (m, tx) => !m.carriedFrom && !!m.from && tx.date < m.from;
          const nextMinimum = () => minimumRows.filter(row => row.debtId === account)
            .flatMap(row => obligationOccurrences(row, addDays(start, 1), addDays(start, 120), null, plan)
              .map(occurrence => ({ key: row.id + '@' + (occurrence.scheduledDate || occurrence.date), id: row.id, confirmed: occurrence.confidence === 'confirmed',
                scheduledDate: occurrence.scheduledDate || occurrence.date, date: occurrence.date, cents: savingsCents(occurrence.amount),
                read: statementPaymentsReflectedThrough(plan, row.id, occurrence.scheduledDate || occurrence.date) })))
            .filter(occurrence => occurrence.cents != null && occurrence.cents > 0 && periodOf(occurrence.date) > start)
            .sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key))[0];
          const sentAhead = (tx, next, cents, creditRef, confirmedNote) => {
            if (!next.confirmed || !(tx.date >= (cardMinimumPaidFrom(plan, debtRows, account, next.date) || '~'))) return;
            earlyParts.set(next.key, [...earlyParts.get(next.key) || [], { creditRef, cents, confirmedNote }]);
            earlyDue.set(next.key, next);
          };
          // What the next period no longer holds comes off here, where the money leaves, and repays no purchase.
          // `gone` of it is beyond what was already counted; the rest repaid purchases, which came off as purchases.
          const meetEarly = (tx, next, cents, gone, creditRef, confirmedNote) => {
            // A close takes only card money, never the running period's everyday extra (spendingCardExcess).
            // A pay-down card compares its cash (payDownCash), where the payment itself says how much of it went ahead.
            if (everyday && gone > 0) payDownBeyond.push({ account, accountLabel: label(account), date: tx.date, ahead: true, cents: gone,
              ...(start === currentPeriodStart ? { spendingCardExcess: true } : { ref: tx.coverageRef }) });
            // The issuer had already counted it when it read what is still owing: it settles nothing of that.
            if (tx.date <= next.read) return;
            earlyMet.set(next.key, (earlyMet.get(next.key) ?? next.cents) - cents);
            payDownEarly.push({ account, date: tx.date, ref: tx.coverageRef, due: next.date, cents, ...(cents > gone ? { bought: (cents - gone) / 100 } : {}) });
            sentAhead(tx, next, cents, creditRef, confirmedNote);
          };
          // The issuer read this minimum after the payment: it is owing whole beside it (3.8, 3.11).
          const readAfter = tx => cutoffMinimum && tx.date <= cutoffMinimum.reflectedThrough ? { minimumReadAfter: cutoffMinimum.cents / 100 } : {};
          const interest = running ? (periodInterest.get(account) || 0) + (everyday && unpostedInterest.get(account) || 0) : 0;
          // #2496. A fully matched group refund before repayment reduces
          // the charge base once. Keep gross purchases in the audit. Never
          // reassign a later credit, an unused share or a prior purchase.
          const refund = period.refunds.length === 1 && period.refunds[0];
          const netGroup = refund && period.purchases.length === 1 && !cutoffMinimum
            && refunded > 0 && refunded < purchased && refund.original === period.purchases[0]
            && !refund.tx.annualFeeReversalOf && refund.tx.parentId != null
            && refund.original.date <= refund.tx.date && refunded === savingsCents(-refund.tx.amount)
            && sortedPayments.every(p => refund.tx.date < p.cash.tx.date && refund.tx.date < p.card.tx.date);
          // OD-029: a pending purchase is in this period's Budget too, so repaying it is no extra (3.11 (a)); one that may be a posted row's copy is not counted.
          const mayBeCopy = (posted, row) => posted.amount === row.amount || (posted.date >= row.date
            && byRef.get(posted.ref)?.displayedPayee === byRef.get(row.ref).displayedPayee);
          const pendingBought = ordered.filter(row => row.pending && row.accountId === account && periodOf(row.date) === start
            && inBudget(row) && !period.purchases.some(posted => mayBeCopy(posted, row))).reduce((sum, row) => sum + savingsCents(row.amount), 0);
          // A refund without a ledger group that the Budget takes off its category makes these purchases cost Bills that much less, here too.
          // Not a later return (#2624): its purchase is an earlier period's, which took it off, so this period's purchases cost Bills what they did.
          const ownTakenBack = purposeUnconfirmed.filter(leg => leg.account === account).reduce((sum, leg) => sum + (savingsCents(moneyBackShare(
            leg.tx, packet, plan, {}, start, running ? asOf : spendingCycle(plan, start).end)?.matched) || 0) - (lateLegs.get(leg.tx)?.start === start ? lateLegs.get(leg.tx).cents : 0), 0);
          const awayNow = awayFrom.reduce((sum, row) => sum + (row.start === start && !row.late ? row.cents : 0), 0), refundTaken = ownTakenBack + awayNow;
          if (awayNow > 0) returnedAway.push({ account, start, cents: awayNow });
          const isLate = row => !!row.original && !row.goal && !row.tx.annualFeeReversalOf && periodOf(row.original.date) < start;
          const lateBack = [...[...lateLegs.values()].filter(back => back.start === start), ...period.refunds.filter(isLate).map(row => ({ date: row.tx.date, cents: row.cents }))]
            .sort((a, b) => a.date.localeCompare(b.date));
          const settledLate = (open, backs = lateBack) => backs.reduce((settled, back) => settled + Math.min(back.cents, Math.max(0, open - settled - sortedPayments.reduce((sum, pair) =>
            sum + (!savingsLegOf(pair.cash.tx) && pair.cash.tx.date < back.date ? effective.get(pair) : 0), 0))), 0);
          // What a return for another card's purchase covers here: this period's purchases, then older ones still open; one for an older purchase only the older ones.
          const here = crossed.filter(row => row.leg.account === account && row.start === start), bought = purchased > 0 ? purchased + pendingBought : 0;
          const taken = here.reduce((left, row) => left - (row.late ? 0 : row.cents), ownTakenBack);
          let coverNow = Math.max(0, bought - taken), coverOld = Math.max(0, olderOpen - Math.max(0, taken - bought));
          for (const row of here) {
            const now = row.late ? 0 : Math.min(coverNow, row.cents), old = Math.min(coverOld, row.cents - now);
            coverNow -= now; coverOld -= old;
            landed.set(row.leg, (landed.get(row.leg) || 0) + now + old);
          }
          const budgetRefund = purchased > 0 ? Math.min(refundTaken, purchased + pendingBought) : 0;
          // One with a group, or of a goal, takes its own cents off what it gave back, before a payment or after it (a pay-down card: downCleared below).
          const givenBack = goal => (everyday ? [...period.refunds.filter(row => !isLate(row)), ...goalReturns.filter(leg => leg.account === account && periodOf(leg.tx.date) === start)] : [])
            .reduce((sum, row) => sum + (!!row.goal === goal && !row.tx.annualFeeReversalOf ? row.cents : 0), 0);
          const inPeriod = row => row.accountId === account && periodOf(row.date) === start, ownBills = billCharges.concat(heldOnBills).filter(inPeriod);
          // A purchase tagged for a goal comes off nowhere (3.5), so repaying the card for it is no extra either, pending as posted: only what
          // goes beyond everything on the card is. With a pending one that may be a posted row's copy, the card stays as it was.
          const goals = ordered.filter(row => inPeriod(row) && goalTagged(row) && !ownBills.includes(row));
          if (goals.some(row => row.pending && period.purchases.some(posted => !ownBills.includes(posted) && mayBeCopy(posted, row)))) goals.length = ownBills.length = 0;
          const billed = rows => rows.reduce((sum, row) => sum + savingsCents(row.amount), 0);
          // What Savings repaid of its own goal purchase (RF5), of this period or an older one, is no cost to Bills.
          const goalRepaid = own => sortedPayments.reduce((sum, pair) => { let left = effective.get(pair);
            for (const row of [].concat(savingsMatches.get(pair) || [])) { const cents = Math.min(left, remainingCents(row)); left -= cents; if (inPeriod(row) === own) sum += cents; }
            return sum; }, 0);
          // It repays them first, oldest first, whatever else stands on the card. The goal's own matching and figures do not read this.
          const gifts = goals.length || !ordered.some(row => inPeriod(row) && goalTagged(row)) ? ordered.filter(row => row.accountId === account && !row.pending
            && (goals.includes(row) || periodOf(row.date) < start && state.queue.includes(row)) && !savingsReserved.has(row) && !billCharges.includes(row) && !heldOnBills.includes(row) && goalTagOf(row)) : [];
          const giftLeft = row => Math.max(0, remainingCents(row) - (giftRepaid.get(row) || 0)), giftNow = { own: 0, older: 0 };
          for (const pair of gifts.length ? sortedPayments : []) {
            const { cash: { tx: cash }, card: { tx: credit } } = pair;
            if (!savingsLegOf(cash) || savingsMatches.has(pair) || pair.scheduled || cash === credit || [...reversalTargets.values()].includes(pair) || cash.cardMinimumNamed === true
              || cash.minimumCategoryDebt === account || cash.savingsPostingEvidence !== 'posted' || credit.savingsPostingEvidence !== 'posted') continue;
            const paidFor = gifts.filter(row => row.date <= cash.date && row.date <= credit.date && inTagWindow(goalTagOf(row), cash.date) && inTagWindow(goalTagOf(row), credit.date));
            // What Bills sent before it repaid the other purchases first, and only then a gift.
            const before = sortedPayments.reduce((sum, other) => sum + (!savingsLegOf(other.cash.tx) && other.cash.tx.date < cash.date && other.cash.tx.cardMinimumNamed !== true ? effective.get(other) : 0), 0);
            let left = Math.min(effective.get(pair), Math.max(0, olderOpen + purchased + billed(goals) - before - giftNow.own - giftNow.older));
            for (const row of paidFor) {
              const cents = Math.min(left, giftLeft(row));
              left -= cents; giftRepaid.set(row, (giftRepaid.get(row) || 0) + cents); savingsUsed.set(pair, (savingsUsed.get(pair) || 0) + cents);
              giftNow[inPeriod(row) ? 'own' : 'older'] += cents;
            }
          }
          const priorGoalRepaid = goalRepaid(false);
          const goalOpen = Math.max(0, billed(goals) - goalRepaid(true) - giftNow.own - givenBack(true)), olderOwed = Math.max(0, olderOpen - priorGoalRepaid - giftNow.older);
          // What it gives back beyond this period's purchases leaves that much less of the older ones to repay.
          const backBeyond = Math.max(0, refundTaken - purchased - pendingBought);
          let olderDue = Math.max(0, olderOwed - backBeyond - settledLate(olderOpen));
          // A return the card was owed nothing for any more gives back what Savings had repaid.
          neverLeft = Math.min(Math.max(0, neverLeft - Math.max(0, backBeyond + cameBack(lateBack) - (olderOwed - olderDue))),
            queued(row => ordinaryPurchase(row) || billCharges.includes(row)));
          const goalShift = goalOpen - billed(goals.filter(row => !row.pending));
          const chargeBase = purchased + pendingBought + billed(ownBills.filter(row => row.pending)) + goalShift + interest - givenBack(false) - budgetRefund;
          const downOlder = everyday ? 0 : downOpen + downCounted(p => p > downThrough && p < start), downNow = everyday ? 0 : downCounted(p => p === start);
          const awayCounted = everyday ? Math.min(awayNow, budgetRefund) : awayNow, before = everyday ? olderOpen : downOlder;
          awayOpen += awayCounted + settledLate(before) - settledLate(before, lateBack.filter(back => !back.leg));
          // Savings can pay part of the minimum beside Bills (3.7). Its cents settle only the minimum and are no cost to Bills:
          // Bills' excess is Bills' own cents beyond the purchases or the part of the minimum Savings left open.
          // One from Savings that nothing names is no cash of Bills either. It settles nothing, and it is no doubt about what Bills paid.
          const savingsOwn = pair => savingsLegOf(pair.cash.tx) && !savingsMatches.has(pair);
          const savingsPart = pair => savingsOwn(pair) && confirmedCardPaymentNote(pair, account);
          const savingsIn = sortedPayments.reduce((sum, pair) => sum + (savingsPart(pair) ? effective.get(pair) - (savingsUsed.get(pair) || 0) : 0), 0);
          const unnamedIn = sortedPayments.reduce((sum, pair) => sum + (savingsOwn(pair) ? effective.get(pair) - (savingsUsed.get(pair) || 0) : 0), 0) - savingsIn;
          // Every identified payment from Bills counts, whatever their number, sizes and order. One from Weekly takes nothing off.
          const billsPairs = sortedPayments.filter(pair => householdCashLocationId(pair.cash.tx) !== WEEKLY_ACCOUNT_ID && !savingsLegOf(pair.cash.tx));
          const estimated = period.estimated || [];
          // What left Bills with each. A return tied to no payment gave no cash back.
          const sent = pair => pair.card.cents - pair.scheduled - (identifiedCut.get(pair) || 0);
          const posted = pair => !pair.scheduled && pair.cash.tx !== pair.card.tx
            && pair.cash.tx.savingsPostingEvidence === 'posted' && pair.card.tx.savingsPostingEvidence === 'posted';
          // What Weekly repaid, older debt first, is no longer there for Bills to repay. What came back to Weekly is open again.
          const ownInterest = running ? interest : charged(day => day === start), weekly = { older: 0, now: 0 };
          let awayByBills = awayOpen > 0 ? Infinity : 0; // what Bills repaid of awayOpen; not known where the walk below does not run
          // On the running page a return tied to no payment is counted by the card itself: there Bills' payments stay as they were.
          if ((everyday && !cutoffMinimum || awayOpen > 0) && !estimated.length && !(running && period.reversals.some(pair => pair.untied))) {
            const fromWeekly = pair => householdCashLocationId(pair.cash.tx) === WEEKLY_ACCOUNT_ID, net = new Map();
            let back = period.reversals.reduce((sum, pair) => sum + (fromWeekly(pair) && !reversalTargets.has(pair) ? pair.card.cents : 0), 0);
            for (const pair of sortedPayments.slice().reverse()) {
              const cut = fromWeekly(pair) ? Math.min(back, sent(pair)) : 0;
              back -= cut; net.set(pair, sent(pair) - cut);
            }
            // A refund of what was already repaid leaves a credit on the card; it repays none of the interest.
            const ownBack = period.refunds.reduce((sum, row) => sum + (isLate(row) ? 0 : row.cents), 0);
            let oldLeft = everyday ? olderDue : Math.max(0, downOlder - settledLate(downOlder)), interestDue = ownInterest, netLeft = Math.max(0, everyday ? chargeBase - interest - goalOpen : downNow - awayNow - ownBack);
            let spare = everyday ? givenBack(false) + budgetRefund - awayCounted : ownBack;
            awayByBills = 0;
            for (const pair of sortedPayments.slice().sort((a, b) => a.card.tx.date.localeCompare(b.card.tx.date) || fromWeekly(b) - fromWeekly(a))) {
              if (savingsLegOf(pair.cash.tx)) continue;
              let left = net.get(pair);
              const some = most => { const cents = Math.max(0, Math.min(left, most)); left -= cents; return cents; };
              const old = some(oldLeft), bought = some(netLeft), away = some(awayOpen), credit = some(spare), charge = some(interestDue);
              oldLeft -= old; netLeft -= bought; awayOpen -= away; spare -= credit; interestDue -= charge;
              if (fromWeekly(pair)) neverLeft = Math.max(0, neverLeft - left);
              else awayByBills += away;
              if (everyday && !cutoffMinimum && fromWeekly(pair) && posted(pair)) { weekly.older += old; weekly.now += bought + charge; }
              // What Bills sends beyond the card's own target is taken off as such (payDownPaid); any other cash of the household only here, once its debit is matched to the card.
              if (away > 0 && pair.cash.tx.accountRole === 'household-cash' && !billsCash(pair.cash.tx)) cashNotBack.push({ account, accountLabel: label(account), date: pair.cash.tx.date, spendingCardExcess: true, cents: away });
            }
          }
          // A payment noted for this card, sent after the next statement closed, pays that minimum: its own period's open minimum
          // first, unless the ledger names the statement. `cents` is what counts toward that minimum, `gone` what comes off for it (below).
          const early = new Map(), lineOnly = new Set(), next = billsPairs.length ? nextMinimum() : null;
          const closed = next?.confirmed && cardStatementDateForDue(debtRows, account, next.date);
          // A payment nobody confirmed may stand for some of it (3.2): the confirmed ones then pay the purchases first.
          let nextOpen = earlyMet.get(next?.key) ?? next?.cents, room = estimated.length
            ? Math.max(0, billsPairs.reduce((sum, pair) => sum + effective.get(pair), 0) - chargeBase) : Infinity;
          const ownOpen = new Map(minimums.map(m => [m, m.held ? 0 : m.cents - m.covered]));
          // A payment that names its minimum takes its place before the others, whatever their order.
          const byName = pair => pair.cash.tx.cardMinimumNamed === true || pair.cash.tx.minimumCategoryDebt === account;
          for (const pair of closed ? [...billsPairs.filter(byName), ...billsPairs.filter(pair => !byName(pair))] : []) {
            const tx = pair.cash.tx, named = minimumPayments.filter(p => p.cashSentOn === tx.date && savingsCents(p.cashPaid) === pair.cash.cents
              && minimumRows.some(row => row.id === p.id && row.debtId === account));
            const free = Math.max(0, effective.get(pair) - (named.some(p => p.occurrenceKey === next.key) ? nextOpen : 0));
            let own = 0;
            for (const m of minimums) if (!tooEarly(m, tx)) { const take = Math.min(ownOpen.get(m), free - own); ownOpen.set(m, ownOpen.get(m) - take); own += take; }
            if (tx.pending !== false || !billsCash(tx) || pair.scheduled || pairReturned(pair) || excludeMinimum(pair)
              || returnedAfter(account, tx.date, pair).length || tx.savingsPostingEvidence !== 'posted'
              || tx.cardMinimumOlderStatement === true || !(confirmedCardPaymentNote(pair, account) || tx.minimumCategoryDebt === account)
              || named.some(p => p.minimumConfirmationSource === 'household-statement-note' && p.occurrenceKey !== next.key)) continue;
            // Named by its statement, by the minimum's own category or by the owner's record; a match by amount and date names nothing.
            const names = byName(pair) || named.some(p => p.occurrenceKey === next.key
              && !['card-payment-note-and-credit', 'household-minimum-cohort'].includes(p.minimumConfirmationSource));
            if (!names && tx.cardMinimumBeforeClose !== true) lineOnly.add(pair);
            if (tx.date < closed) continue;
            const cents = Math.min(room, effective.get(pair) - own, tx.date <= next.read ? Infinity : nextOpen);
            room -= cents;
            if (!(tx.date <= next.read)) nextOpen -= cents;
            if (cents > 0) early.set(pair, { cents, own, names, gone: cents });
          }
          // One whose note names only the card first repays what the card already had off: older purchases, then this period's (or its own
          // minimum, where that is more). Only what goes beyond them comes off; all of it still counts toward the next minimum.
          const ownTaken = minimums.reduce((sum, m) => sum + (m.held ? 0 : m.cents - m.covered) - ownOpen.get(m), 0), olderRepaid = new Map(), repaidBy = new Map(), repaidRest = new Map();
          // What a refund, another account or a payment nobody confirmed may have cleared is not left for these payments.
          const downCleared = everyday ? 0 : awayNow + period.refunds.reduce((sum, row) => sum + (isLate(row) ? 0 : row.cents), 0) + estimated.reduce((sum, leg) => sum + leg.cents, 0)
            + sortedPayments.reduce((sum, pair) => sum + (billsPairs.includes(pair) ? 0 : effective.get(pair)), 0);
          const nowDue = Math.max(0, Math.max(chargeBase + Math.max(0, downNow - Math.max(0, downCleared - downOlder)), ownTaken) - weekly.now);
          const freed = everyday ? Math.min(neverLeft, Math.max(0, billsPairs.reduce((sum, pair) => sum + effective.get(pair) - (early.get(pair)?.names ? early.get(pair).cents : 0), 0)
            - Math.max(0, olderDue - weekly.older) - nowDue - awayByBills)) : 0;
          neverLeft -= freed; olderDue += freed;
          const older = olderDue - weekly.older + Math.max(0, downOlder - downCleared - settledLate(downOlder));
          // A finished pay-down period compares its cash without the bills on the card; the running one holds them itself.
          let olderLeft = older + (everyday || start === currentPeriodStart ? 0 : billed(ownBills));
          let toRepay = older + nowDue;
          for (const pair of billsPairs) {
            const ahead = early.get(pair), free = effective.get(pair) - (ahead?.names ? ahead.cents : 0), repays = Math.max(0, Math.min(free, toRepay));
            toRepay -= repays;
            if (ahead && !ahead.names) ahead.gone = Math.min(ahead.cents, free - repays);
            const old = Math.max(0, Math.min(repays, olderLeft));
            olderLeft -= old;
            if (!lineOnly.has(pair)) continue;
            const after = pair.cash.tx.date >= closed;
            olderRepaid.set(pair, old);
            if (after) repaidBy.set(pair, repays);
            repaidRest.set(pair, after ? { old: 0, now: 0 } : { old, now: repays - old });
          }
          downThrough = start;
          downOpen = Math.min(downOlder + downNow, Math.max(0, toRepay));
          const billsIn = billsPairs.reduce((sum, pair) => sum + sent(pair) - ((everyday ? early.get(pair)?.gone : early.get(pair)?.cents) || 0), 0) + estimated.reduce((sum, leg) => sum + leg.cents, 0);
          // An estimated payment settles nothing of a minimum, but its money left all the same: as below, a finished period keeps the whole minimum and is saved.
          // Not while the card's purchases may be what it repaid: the period would take the minimum beside them (one hold, 3.8).
          let guessedLeft = chargeBase > 0 && billsIn < chargeBase + minimums.reduce((sum, m) => sum + m.cents, 0) ? 0 : estimated.reduce((sum, leg) => sum + leg.cents, 0);
          for (const m of minimums) { m.sentBefore = Math.min(m.cents, guessedLeft); guessedLeft -= m.sentBefore; }
          interestLeft += Math.max(0, charged(day => day === start) - savingsIn - unnamedIn);
          // A proved, posted ordinary payment from Savings clears the issuer's liability even though it is not a Bills payment. What it repaid of a goal's
          // purchase is off already (goalRepaid, giftRepaid). Which purchase the rest repaid is not known: a goal's first, and interest.
          const owing = Math.max(0, olderDue + chargeBase - interest + charged(day => day === start) - estimated.reduce((sum, leg) => sum + leg.cents, 0)
            - sortedPayments.reduce((sum, pair) => sum + (savingsLegOf(pair.cash.tx) ? 0 : sent(pair)), 0));
          const bySavings = Math.min(owing, sortedPayments.reduce((sum, pair) => sum + (savingsPart(pair) && posted(pair) ? effective.get(pair) - (savingsUsed.get(pair) || 0) : 0), 0));
          if (everyday) neverLeft += Math.max(0, bySavings - goalOpen - Math.max(0, olderOpen - olderCounted) - olderInterest - charged(day => day === start));
          stillOpen = owing - bySavings;
          // Its own statement line settled this minimum before the period opened, and nothing sent since names it: the bill holds nothing.
          const settledBefore = minimum => { const own = minimumPayments.filter(p => minimum && p.occurrenceKey === minimum.id + '@' + minimum.scheduledDate);
            return start === currentPeriodStart && own.length > 0 && satisfied.has(own[0].occurrenceKey) && own.every(p => p.cashSentOn < start)
              && own.reduce((sum, p) => sum + (savingsCents(p.cashPaid) || 0), 0) >= minimum.cents; };
          // A close gives back what an earlier period took off for this minimum, whoever paid it: only the rest is still to be met here.
          const savedEarly = new Map(minimums.map(m => [m, payDownEarly.reduce((sum, row) => sum + ((row.savings || !running) && row.date < start && row.account === account && row.due === m.date
            && row.date >= (cardMinimumPaidFrom(plan, debtRows, account, row.due) || '~') ? row.cents : 0), 0) + (settledBefore(m) ? m.cents : 0)]));
          // A payment whose note names only the card repays older debt first, also where it meets a minimum: that part came off before.
          // One that names the minimum, in any way, pays that first. Without proof the minimum comes off whole, as before: a card whose
          // notes the ledger does not read, or one whose feed is not of today (it may have rows nobody has seen).
          const seenToday = (Array.isArray(packet?.syncEvidence) ? packet.syncEvidence : []).filter(row => row?.id === account);
          if (everyday && CARD_PAYMENT_NOTE_CARD_IDS.has(account) && !cutoffMinimum && !estimated.length && seenToday.length === 1 && seenToday[0].syncEvidence === 'proven'
              && !(seenToday[0].cardLagDays > 0)) {
            const names = pair => byName(pair) || pair.cash.tx.cardMinimumMentioned === true || minimumPayments.some(p => p.cashSentOn === pair.cash.tx.date && savingsCents(p.cashPaid) === pair.cash.cents
              && minimumRows.some(row => row.id === p.id && row.debtId === account)
              && !['card-payment-note-and-credit', 'household-minimum-cohort'].includes(p.minimumConfirmationSource));
            const free = billsPairs.filter(pair => billsCash(pair.cash.tx) && posted(pair) && !pairReturned(pair) && !excludeMinimum(pair) && !laterPayments.has(pair.cash.tx)
              && !returnedAfter(account, pair.cash.tx.date, pair).length && pair.cash.tx.cardMinimumOlderStatement !== true
              && confirmedCardPaymentNote(pair, account) && !names(pair));
            // Nor one an earlier period already met in part, or that these payments do not meet whole: what is left of it stays held.
            const m = minimums.length === 1 && !minimums[0].carriedFrom && !minimums[0].held && minimums[0].from
              && !savedEarly.get(minimums[0]) && !earlyParts.has(minimums[0].id + '@' + minimums[0].scheduledDate) ? minimums[0] : null;
            if (m) {
              const own = free.filter(pair => !tooEarly(m, pair.cash.tx)), first = billsPairs.reduce((sum, pair) => sum + (free.includes(pair) ? 0 : sent(pair)), 0);
              const open = Math.max(0, m.cents - savingsIn), now = own.reduce((sum, pair) => sum + sent(pair), 0);
              const cents = first + now < open ? 0 : Math.min(now, Math.max(0, open - first), Math.min(olderCounted, olderDue - weekly.older) - Math.max(0, first - open));
              if (cents > 0) {
                savedEarly.set(m, cents);
                olderMet.push({ account, start, due: m.date, date: own[own.length - 1].cash.tx.date, cents });
              }
            }
          }
          const leftOf = m => m.cents - savedEarly.get(m), minimumLeft = minimums.reduce((sum, m) => sum + leftOf(m), 0);
          const cashTarget = olderDue + Math.max(chargeBase, minimumLeft - savingsIn);
          // OD-044. A qualified, unambiguous posted note already proves
          // the destination. Its later issuer mirror is the same debit.
          const confirmedDestination = pair => pair.cash.tx !== pair.card.tx
            || notePays(pair.cash) === account;
          // Receipts nobody can tell apart leave each payment its own note: it still names this card.
          const receiptOnly = pair => excludeMinimum(pair) && notePays(pair.cash) === account && !pair.cash.tx.cardMinimumBeforeClose
            && !pairReturned(pair) && !returnedAfter(account, pair.cash.tx.date, pair).length;
          // Such receipts, a payment still pending (or a posted one that looks like it, on either side) and one from Weekly are no
          // doubt about what Bills paid this card. A refund, or a charge, that may be a copy of another row keeps its doubt.
          const otherDoubt = ({ code, ref }) => code !== 'coverage-payment-pair-ambiguous' && byRef.get(ref)?.pending !== true
            && !(code === 'coverage-payment-destination-unconfirmed' && householdCashLocationId(byRef.get(ref)) === WEEKLY_ACCOUNT_ID)
            && !(code === 'coverage-replacement-ambiguous' && paymentLike(byRef.get(ref)));
          // A payment alone proves cash left Bills, not the total spent.
          // With a missing card feed the Credit fallback still reserves
          // the minimum. Do not also classify a guessed excess as debt.
          const ownSync = Array.isArray(packet?.syncEvidence) ? packet.syncEvidence.filter(row => row?.id === account) : [];
          // A verified Bills payment can pay principal even when there are
          // no purchases on this card. Only use the existing payer proof with a
          // single current-cycle cash obligation. The card's feed may be days old: the cash left Bills either way.
          const freshPrincipal = !cutoffMinimum && !period.refunds.length && billsIn > cashTarget
            && !unpostedInterest.has(account);
          const principalOnly = freshPrincipal && !purchased && !period.purchases.length && sortedPayments.length + estimated.length > 0;
          const notedOnly = billsNoteOnlyPeriods.has(paymentPeriodKey(account, start));
          const notePrincipal = notedOnly && freshPrincipal;
          // CROSS-1-P (D165): a card whose feed is silent today settles its known rows as on a working day. The cash that left Bills
          // is gone either way. It opens no transfer (principalDay below).
          const silentToday = Array.isArray(packet?.syncEvidence)
            && (!ownSync.length || (ownSync.length === 1 && ownSync[0].syncEvidence !== 'proven'));
          const ownPeriod = (silentToday || (ownSync.length === 1 && ownSync[0].role === 'revolving-credit'
            && ownSync[0].syncEvidence === 'proven' && !ownSync[0].reason
            && (ownSync[0].fields?.last_fetch === true || ownSync[0].fields?.plaid_last_successful_update === true)))
            && (start === currentPeriodStart || closing) && (purchased > 0 || principalOnly || (cutoffMinimum && billsIn > 0))
            && (!priorOutstanding || !(cutoffMinimum || netGroup)) && !issues.some(otherDoubt)
            && !payDownOnly.has(account) && !cardIssues.has(account)
            && (!period.refunds.length || netGroup) && !period.reversals.length
            && (!notedOnly || notePrincipal)
            && minimums.length <= 1 && minimums.every(m => !m.carriedFrom && !m.missed && !m.held)
            && (cutoffMinimum || billsIn > cashTarget)
            && period.purchases.every(row => ordinaryPurchase(row) || ownBills.includes(row) || goals.includes(row))
            && sortedPayments.every(pair => !pair.scheduled && confirmedDestination(pair)
              && ([BILLS_ACCOUNT_ID, WEEKLY_ACCOUNT_ID].includes(householdCashLocationId(pair.cash.tx)) || savingsLegOf(pair.cash.tx))
              && pair.cash.tx.savingsPostingEvidence === 'posted' && pair.card.tx.savingsPostingEvidence === 'posted'
              && periodOf(pair.cash.tx.date) === start && periodOf(pair.card.tx.date) === start
              && !returnedAfter(account, pair.cash.tx.date, pair).length && (!excludeMinimum(pair) || receiptOnly(pair)));
          let allocatedLater = false, aheadPaid = false;
          const sharedMinimums = [];
          // TL D104/D107 (F3): minimums another household account paid. That cash is the period's own income.
          const incomePaidMinimums = [], overlapped = new Map();
          const payDownBills = (pair, id) => extraCounts(id) && billsCash(pair.cash.tx);
          const payDownEarlyPart = (pair, id, cents, due, mark) => { if (cents > 0 && payDownBills(pair, id))
            payDownEarly.push({ account: id, date: pair.cash.tx.date, ref: pair.cash.tx.coverageRef, due, cents, ...(mark ? mark(cents) : {}) }); };
          // The part of a payment that meets this card's next minimum, due after this period.
          const meetNextMinimum = (cents, date) => {
            const next = nextMinimum();
            if (!next) return { meet: 0, due: null };
            const open = earlyMet.has(next.key) ? earlyMet.get(next.key) : next.cents, meet = Math.max(0, Math.min(cents, open));
            // What the issuer read after this payment, or a statement that closed after it, keeps its place open for the payments after that.
            const from = cardMinimumPaidFrom(plan, debtRows, account, next.date);
            if (from ? date >= from : !(date <= next.read)) earlyMet.set(next.key, open - meet);
            return { meet, due: next.date, next };
          };
          // A payment the issuer returned in the same pay period took nothing: the card's own posted return and the money back in the
          // account that paid, noted for this card, both for the same cents. Anything less keeps the payment counted.
          const usedReturns = new Set();
          const payDownReturned = pair => {
            const cash = pair.cash.tx, cents = effective.get(pair), later = tx => tx.date >= cash.date && periodOf(tx.date) === start && !usedReturns.has(tx);
            const card = issuerReturns.find(tx => cardId(tx) === account && money(tx) === cents && later(tx));
            const back = card && rows.find(tx => tx?.pending === false && tx.savingsPostingEvidence === 'posted' && tx.accountRole === cash.accountRole
              && householdCashLocationId(tx) === householdCashLocationId(cash) && money(tx) === -cents && later(tx)
              && tx.cardPaymentNoteDestination === account && tx.cardPaymentNoteByAmount !== true);
            if (back) usedReturns.add(card).add(back);
            return !!back;
          };
          const carriedLeft = () => minimums.reduce((sum, m) => sum + (m.carriedFrom && !m.held ? m.cents - m.covered : 0), 0);
          // What this period's Budget holds of a pay-down card's own purchases beyond its minimum: a payment that repaid it took nothing more off.
          let repayable = null;
          const repaidOf = (cents, pair) => {
            repayable ??= period.refunds.length ? 0 : Math.max(0, ordered.reduce((sum, row) => sum + (row.accountId === account && !row.pending
              && periodOf(row.date) === start && inBudget(row) ? savingsCents(row.amount) : 0), 0) - minimums.reduce((sum, m) => sum + (m.carriedFrom ? 0 : m.cents), 0));
            const rest = repaidRest.get(pair), old = Math.min(cents, rest?.old || 0), now = Math.min(cents - old, rest ? (period.refunds.length ? 0 : rest.now) : repayable), repaid = old + now;
            if (rest) { rest.old -= old; rest.now -= now; }
            repayable = Math.max(0, repayable - now);
            return repaid ? { repaid: repaid / 100 } : {};
          };
          let unmatchedPrincipalDay = null;
          // Savings meets only what Bills left open of a minimum, whoever paid first: what Bills sent for it left Bills all the same.
          for (const pair of [...sortedPayments].sort((a, b) => !!savingsLegOf(a.cash.tx) - !!savingsLegOf(b.cash.tx))) {
            while (feeCredits.length && feeCredits[0].tx.date < pair.card.tx.date) applyLinkedRefund(feeCredits.shift());
            let amount = effective.get(pair), toMinimum = 0, shareable = 0;
            const minimumParts = [];
            const carriedOverlap = [];
            const confirmedNote = confirmedCardPaymentNote(pair, account);
            const payer = householdCashLocationId(pair.cash.tx);
            const reserveFunded = payer !== BILLS_ACCOUNT_ID;
            // The close and reserve can use matched outside cash without changing bill or Credit evidence.
            const outsideClosePayment = opts.closeFunding && payer && reserveFunded
              && pair.cash.tx !== pair.card.tx && !cardPaymentDestinationConflict(pair.cash.tx)
              && !pair.scheduled && !pairReturned(pair) && !returnedAfter(account, pair.cash.tx.date, pair).length
              && pair.cash.tx.savingsPostingEvidence === 'posted' && pair.card.tx.savingsPostingEvidence === 'posted';
            const outsideCloseParts = [];
            let reserveTaken = 0;
            const outsideParts = [];
            // A debit already assigned to the next statement cannot pay a
            // prior minimum just because both dates share a pay period.
            // Consume only the statement's remaining cents before purchases.
            const excluded = excludeMinimum(pair);
            const assigned = laterPayments.get(pair.cash.tx);
            const later = !early.has(pair) && assigned && assigned.account === account && assigned.start === start
              && (minimums.some(m => !m.carriedFrom) || (!everyday && minimums.length)) && minimums.every(m => m.date < pair.cash.tx.date)
              && !pairReturned(pair) && !pair.scheduled;
            if (later) {
              allocatedLater = true;
              const open = earlyMet.get(assigned.key) ?? assigned.cents;
              toMinimum = Math.min(amount, open);
              earlyMet.set(assigned.key, open - toMinimum);
              if (toMinimum) payDownEarlyPart(pair, account, toMinimum, assigned.scheduledDate);
              if (toMinimum) minimumParts.push({ obligationId: assigned.obligationId,
                scheduledDate: assigned.scheduledDate, amount: toMinimum / 100 });
            }
            const ahead = early.get(pair);
            for (const minimum of (later && minimums.some(m => !m.carriedFrom)) || excluded || ahead?.own === 0 ? [] : minimums) {
              if (reserveFunded && !outsideClosePayment && (!confirmedNote || pair.scheduled || pairReturned(pair)
                  || returnedAfter(account, pair.cash.tx.date, pair).length
                  || pair.cash.tx.savingsPostingEvidence !== 'posted'
                  || pair.card.tx.savingsPostingEvidence !== 'posted')) continue;
              // A carried line is paid down only by a payment noted to this card (Grok Bot, rule 17): an unnamed
              // transfer-to-card is often purchase backfill, so it pays the period's own minimum and purchases instead.
              if (minimum.carriedFrom && !confirmedNote && !outsideClosePayment) continue;
              if (minimum.held) continue;
              // Split payments count independently. Only a pay-down-only
              // card can use its existing single-leg payment identity.
              if (minimum.missed && (pair.scheduled !== 0
                  || (pair.cash.tx === pair.card.tx && !payDownOnly.has(account))
                  || pair.cash.tx.savingsPostingEvidence !== 'posted' || pair.card.tx.savingsPostingEvidence !== 'posted'
                  || (reserveFunded && !outsideClosePayment)
                  || pair.cash.tx.date < start || pair.card.tx.date < start)) continue;
              // The issuer's minimum still owing already reflects this payment: the
              // cutoff reads the household debit's own date, as the other two readers do.
              if (minimum.reflectedThrough
                && (pair.cash?.tx?.date || pair.date || pair.card.tx.date) <= minimum.reflectedThrough) continue;
              if (tooEarly(minimum, pair.cash.tx)) {
                // It left all the same: a finished period then keeps the whole minimum and is saved.
                minimum.sentBefore = Math.min(minimum.cents, (minimum.sentBefore || 0)
                  + Math.max(0, amount - (reserveFunded ? reserveTaken : toMinimum + (ahead?.cents || 0))));
                continue;
              }
              if (minimum.from) minimum.counted = (minimum.counted || 0) + amount;
              if (reserveFunded) {
                const reserveTake = Math.min(amount - reserveTaken, minimum.cents - minimum.covered);
                if (reserveTake <= 0) continue;
                minimum.covered += reserveTake;
                reserveTaken += reserveTake;
                if (outsideClosePayment) outsideCloseParts.push({ obligationId: minimum.id,
                  scheduledDate: minimum.scheduledDate, amount: reserveTake / 100, carried: !!minimum.carriedFrom,
                  appliedBeforeCarry: confirmedNote && !minimum.carriedFrom && !minimum.missed });
                (minimum.payments = minimum.payments || []).push({ creditRef: pair.card.tx.coverageRef, cents: reserveTake, confirmedNote });
                if (!minimum.carriedFrom && !minimum.missed) {
                  const part = { account, obligationId: minimum.id, scheduledDate: minimum.scheduledDate,
                    outsideCents: reserveTake, debitDate: pair.cash.tx.date, early: pair.cash.tx.date < minimum.from };
                  outsideParts.push(part);
                  if (!savingsLegOf(pair.cash.tx)) incomePaidMinimums.push(part);
                  const key = account + '@' + start;
                  // Only Savings releases a current minimum too (rule 3.7): any other payer's cash is the period's own income.
                  // What Bills paid of it by the card's exact category can be missing here: Savings never releases that part (3.3, 3.11).
                  const byCategory = rows.reduce((sum, tx) => sum + (tx?.cardMinimumOwned === true && tx.minimumCategoryDebt === account && billsCash(tx)
                    && periodOf(tx.date) === start ? money(tx) : 0), 0);
                  if (savingsLegOf(pair.cash.tx)) outsideMinimums.set(key,
                    Math.min((outsideMinimums.get(key) || 0) + reserveTake, Math.max(0, minimum.cents - byCategory)));
                }
                continue;
              }
              const take = Math.min(amount - toMinimum - (ahead?.cents || 0), minimum.cents - minimum.covered);
              // An earlier period already sent some of this minimum: as much of this payment repays older purchases instead (Credit sheet only).
              const instead = confirmedNote ? Math.min(amount - toMinimum - (ahead?.cents || 0) - Math.max(0, take), minimum.before || 0) : 0;
              if (instead > 0) { minimum.before -= instead; pair.instead = (pair.instead || 0) + instead; }
              if (take <= 0) continue;
              minimum.covered += take; toMinimum += take;
              // #2496. A posted Bills payment can satisfy this period's
              // minimum and its purchases, also when the card shows it after payday. Never borrow an older statement,
              // a different payday's debit or a returned payment.
              if (!minimum.carriedFrom && !minimum.missed && !pair.scheduled
                  && !pairReturned(pair) && !returnedAfter(account, pair.cash.tx.date, pair).length
                  && confirmedDestination(pair) && !payDownOnly.has(account)
                  && periodOf(pair.cash.tx.date) === start
                  && pair.cash.tx.savingsPostingEvidence === 'posted' && pair.card.tx.savingsPostingEvidence === 'posted')
                shareable += take;
              if (minimum.carriedFrom && confirmedNote && !minimum.reflectedThrough)
                carriedOverlap.push({ start: periodOf(minimum.carriedFrom), cents: take });
              (minimum.payments = minimum.payments || []).push({ creditRef: pair.card.tx.coverageRef, cents: take, confirmedNote });
              minimumParts.push({ obligationId: minimum.id, scheduledDate: minimum.scheduledDate, amount: take / 100 });
            }
            if (ahead) {
              aheadPaid ||= laterPayments.has(pair.cash.tx);
              toMinimum += ahead.gone;
              minimumParts.push({ obligationId: next.id, scheduledDate: next.scheduledDate, amount: ahead.cents / 100 });
              meetEarly(pair.cash.tx, next, ahead.cents, ahead.gone, pair.card.tx.coverageRef, confirmedNote);
            }
            amount -= toMinimum;
            pair.minimumCents = toMinimum; pair.minimumParts = minimumParts;
            if (repaymentCarryCandidates && start === currentPeriodStart)
              pair.confirmedMinimumCents = confirmedNote && !later ? toMinimum : 0;
            // A surviving group can prove one minimum without proving
            // which payment remained. Its gross remainder cannot repay
            // purchases, prior debt or a second statement.
            const holdRemainder = excluded || returnedAfter(account, pair.cash.tx.date, pair).length > 0;
            // RF5: a Savings repayment takes only its matched goal purchase. Its other cents are a card cash fact
            // (credit) only. They cannot release any unrelated purchase reserve, including older debt.
            const savingsLeg = savingsLegOf(pair.cash.tx);
            const matched = savingsLeg && savingsMatches.has(pair) ? [].concat(savingsMatches.get(pair)) : [];
            // Each matched purchase must be untouched by anything but its own matched Savings repayments; a split purchase stays
            // reserved until its last matched repayment, and a part that takes nothing leaves the later parts unmatched too.
            const owed = row => savingsOwed.has(row) ? savingsOwed.get(row) : savingsCents(row.amount);
            const intact = matched.length > 0 && matched.every(row => remainingCents(row) === owed(row));
            for (const row of matched) {
              const open = (savingsOpen.get(row) || 1) - 1;
              savingsOpen.set(row, open);
              if (open <= 0) savingsReserved.delete(row);
            }
            const { taken, left } = holdRemainder ? { taken: [], left: amount }
              : !savingsLeg ? consume(state, amount, 'covered', 'aggregate-coverage')
                : intact ? consume(state, amount, 'covered', 'savings-goal-match', new Set(matched)) : { taken: [], left: amount };
            for (const row of matched) savingsOwed.set(row, intact && !holdRemainder
              ? owed(row) - taken.filter(part => part.ref === row.ref).reduce((sum, part) => sum + part.cents, 0) : NaN);
            // Household chequing only: a Savings (reserve) funded payment's cents
            // already left the Savings pool, never Balance After Deductions' cash.
            let beyond = payDownOnly.has(account) ? Math.max(0, left - (repaidBy.get(pair) || 0)) : left;
            // A carried line is not the period's own minimum: a payment beyond it still meets the card's next minimum early.
            // Two equal payments a few days apart leave only their receipts unmatched: each note still names this card (Amendment 3.11).
            // Savings paid the next minimum early: the period it is due in holds only the rest, and neither period loses anything for it.
            if (savingsPart(pair) && !holdRemainder && !pairReturned(pair) && minimums.every(m => m.carriedFrom)) {
              const { meet, due, next } = meetNextMinimum(effective.get(pair) - reserveTaken, pair.cash.tx.date);
              if (meet) payDownEarly.push({ account, date: pair.cash.tx.date, ref: pair.cash.tx.coverageRef, due, cents: meet, savings: true });
              if (meet) sentAhead(pair.cash.tx, next, meet, pair.card.tx.coverageRef, confirmedNote);
            } else if ((!holdRemainder || receiptOnly(pair)) && payDownOnly.has(account) && left > 0 && !ahead && !minimums.some(m => !m.carriedFrom)) {
              const { meet, due, next } = meetNextMinimum(beyond, pair.cash.tx.date);
              beyond -= meet;
              // Sent before that statement closed, it settles nothing of it: what it repaid of the purchases took nothing more off.
              payDownEarlyPart(pair, account, meet, due, pair.cash.tx.date >= (cardMinimumPaidFrom(plan, debtRows, account, due) || '~') ? null : cents => repaidOf(cents, pair));
              if (meet && payDownBills(pair, account) && confirmedNote) sentAhead(pair.cash.tx, next, meet, pair.card.tx.coverageRef, confirmedNote);
            }
            const cameBack = payDownBills(pair, account) && effective.get(pair) > 0 && payDownReturned(pair);
            if (cameBack) payDownBack.add(pair.cash.tx.coverageRef);
            // A return tied to no payment gave no cash back: the payment left Bills whole.
            const sentCents = pair.card.cents - pair.scheduled - (identifiedCut.get(pair) || 0) - (olderRepaid.get(pair) || 0);
            if (payDownBills(pair, account) && (sentCents > 0 || olderRepaid.get(pair) > 0) && !cameBack) payDownPaid.push({ account, accountLabel: label(account),
              date: pair.cash.tx.date, ref: pair.cash.tx.coverageRef, cents: sentCents, ...(ahead?.gone ? { ahead: ahead.gone / 100 } : {}), ...readAfter(pair.cash.tx),
              // It paid the next minimum: what is still open of a carried one is to be paid beside it.
              ...(later && carriedLeft() > 0 ? { minimumReadAfter: carriedLeft() / 100 } : {}) });
            const alreadyPostedBeyond = payDownOnly.has(account) && beyond > 0 && !cameBack
              && billsCash(pair.cash.tx) ? beyond : 0;
            if (alreadyPostedBeyond) {
              // Never blank: cash that left Bills above the minimum is gone whether or not the card also holds an unexpected
              // row this period. That row holds only its own effect (cardIssue); it never hides this payment.
              payDownBeyond.push({ account, accountLabel: label(account), date: pair.cash.tx.date, ref: pair.cash.tx.coverageRef, cents: beyond, ...repaidOf(beyond, pair) });
            }
            // #2482. A pay-down-only card already has a separate deduction.
            // Other cards' residual principal is outside both the period
            // minimum and purchase holds. Savings payments never use this cash.
            if (left > 0 && !payDownOnly.has(account) && pair.cash.tx.accountRole === 'household-cash'
                && HOUSEHOLD_CHEQUING_IDS.includes(householdCashLocationId(pair.cash.tx))
                && (!unmatchedPrincipalDay || pair.cash.tx.date > unmatchedPrincipalDay)) unmatchedPrincipalDay = pair.cash.tx.date;
            // #843 finding 11: purchase cents a Savings leg paid. Those cents
            // already left the Savings pool; Bills never pays them.
            if (householdCashLocationId(pair.cash.tx) === DESIGNATED_RESERVE_ID || pair.cash.tx.accountRole === 'household-reserve') {
              for (const part of taken) savingsFundedByRef.set(part.ref, (savingsFundedByRef.get(part.ref) || 0) + part.cents);
            }
            const backfill = amount - left;
            const debit = pair.cash.tx;
            if (!pair.scheduled && (!payDownOnly.has(account) || outsideClosePayment) && confirmedDestination(pair)
                && (!reserveFunded || outsideClosePayment) && debit.coverageRef
                && debit.savingsPostingEvidence === 'posted' && pair.card.tx.savingsPostingEvidence === 'posted'
                && !excluded && !later && effective.get(pair) > 0) {
              const closedMinimum = minimums.length === 1 ? minimums[0] : null;
              const closedStart = closedMinimum?.carriedFrom && periodOf(closedMinimum.carriedFrom);
              // A verified pair can pay the carried minimum on its own or
              // alongside ordinary purchases from the same pay period.
              // The bill ledger still applies its stricter minimum proof.
              const sharedByPair = !holdRemainder && !pairReturned(pair) && !toMinimum && closedStart
                && !closedMinimum.held && !closedMinimum.reflectedThrough && pair.cash.tx !== pair.card.tx
                && !cardPaymentDestinationConflict(debit)
                && taken.every(part => periodOf(part.date) === closedStart && ordinaryPurchase(part));
              const closeMinimumParts = sharedByPair ? [{
                obligationId: closedMinimum.id, scheduledDate: closedMinimum.scheduledDate,
                amount: Math.min(effective.get(pair), closedMinimum.cents - closedMinimum.covered) / 100,
                carried: true,
              }] : minimumParts;
              const overlap = holdRemainder || pairReturned(pair) ? [] : carriedOverlap.map(part => ({
                cents: part.cents,
                refs: state.queue.filter(row => periodOf(row.date) === part.start && ordinaryPurchase(row))
                  .map(row => row.ref),
              }));
              closeDebits.set(debit.coverageRef, {
                ref: debit.coverageRef, account, date: debit.date, cents: effective.get(pair), payer,
                minimumParts: reserveFunded ? outsideCloseParts : closeMinimumParts,
                carriedOverlap: overlap, purchases: taken, sharedPurchases: [], excess: alreadyPostedBeyond,
              });
            }
            used.add(pair.card.tx.coverageRef); used.add(pair.cash.tx.coverageRef);
            const residualPurpose = left > 0 ? (holdRemainder ? 'other' : 'prior-debt') : null;
            derivedPolicy.payments.push({ id: pair.card.tx.coverageRef, confirmed: true, derived: true,
              debitRef: pair.cash.tx.coverageRef, creditRef: pair.card.tx.coverageRef,
              allocations: taken.map(part => ({ purchaseRef: part.ref, amount: part.amount })),
              otherAmount: (left + pair.scheduled + toMinimum) / 100,
              otherPurpose: residualPurpose || (pair.scheduled + toMinimum > 0 ? 'required-payment' : null) });
            payments.push(withCoverageCard({ id: pair.card.tx.coverageRef, date: pair.card.tx.date, accountLabel: label(account),
              ...(pair.date && pair.date !== pair.card.tx.date ? { sentOn: pair.date } : {}),
              status: 'reconciled', amount: pair.card.cents / 100, backfill: backfill / 100,
              cardPayment: left / 100, otherPurpose: residualPurpose,
              ...(pair.scheduled > 0 ? { scheduledPayment: pair.scheduled / 100 } : {}),
              minimumPayment: toMinimum / 100, minimumOccurrences: minimumParts,
              ...(effective.get(pair) !== pair.card.cents - pair.scheduled
                ? { reversed: (pair.card.cents - pair.scheduled - effective.get(pair)) / 100 } : {}),
              purchases: taken.map(({ cents, ...part }) => part), satisfiesMinimum: false, basis: 'aggregate-pay-period' }, account));
            if (outsideParts.length) minimumPurchaseOffsets.set(payments.at(-1), outsideParts);
            if (shareable) sharedMinimums.push({ record: derivedPolicy.payments.at(-1), payment: payments.at(-1), shareable,
              closeDebit: closeDebits.get(pair.cash.tx.coverageRef) });
            paymentLinks?.set(pair.card.tx.coverageRef, { index: payments.length - 1,
              refs: [pair.cash.tx.coverageRef, pair.card.tx.coverageRef, ...taken.map(part => part.ref)], minimumExcluded: excluded, savingsMinimumParts: outsideParts.map(part=>({obligationId:part.obligationId,scheduledDate:part.scheduledDate,cents:part.outsideCents})) });
          }
          // Credit consumes the same posted allocations as Bills when a statement already
          // includes earlier payments. Keep the per-occurrence remainder for pending progress.
          if (opts.paymentDiagnostics && (allocatedLater || aheadPaid || minimums.some(minimum => minimum.reflectedThrough || minimum.carriedFrom))) {
            if (allocatedLater || aheadPaid) laterMinimumPeriods.add(account + '@' + start);
            issuerMinimumsByPeriod.set(account + '@' + start, minimums.map(minimum => ({
              cutoff: minimum.reflectedThrough || null,
              remaining: Math.max(0, minimum.cents - minimum.covered)
            })));
          }
          // #2519: a refund without a ledger group is on no purchase here, and it may stand on another Budget line than what was bought. The Budget
          // took it off all the same (budgetRefund), so a paid minimum is given back only against what the purchases then still deduct. Older
          // purchases that nothing else sent here repaid came off in their own period: a minimum that repays those stays given back.
          const deducted = period.purchases.filter(ordinaryPurchase), olderStill = Math.max(0, olderDue - Math.max(0,
            sortedPayments.reduce((sum, pair) => sum + effective.get(pair), 0) - minimums.reduce((sum, m) => sum + m.covered, 0)));
          let given = 0;
          const givable = () => deducted.reduce((sum, row) => sum + savingsCents(row.amount) - savingsCents(row.refunded), 0) + pendingBought
            - Math.max(0, budgetRefund - olderStill) - given;
          // Only release the part still protected after ordinary allocations.
          // This is a reserve offset, never a second payment or cash receipt.
          for (const { record, payment, shareable, closeDebit } of sharedMinimums) {
            let sharedMinimum = shareable;
            // RF3 (v3.0 p.17): the same posted dollars also repay the card's purchases. This period's purchases
            // come first (Credit already relieves a paid minimum against them). Any rest repays the card's
            // earlier open purchases, oldest first, so a prior-period purchase is not reserved a second time.
            // An owner-confirmed opening carry row has no transaction to classify; its opening entry is the proof.
            const thisPeriod = new Set(period.purchases);
            const confirmedOpening = row => !thisPeriod.has(row) && !byRef.has(row.ref)
              && row.audit.some(entry => entry.kind === 'confirmed-opening');
            for (const row of [...period.purchases, ...state.queue.filter(row => !thisPeriod.has(row))]) {
              const take = Math.min(sharedMinimum, remainingCents(row));
              if (take <= 0) continue;
              if (!ordinaryPurchase(row) && !ownBills.includes(row) && !confirmedOpening(row)) continue;
              row.covered = (savingsCents(row.covered) + take) / 100;
              row.audit.push({ kind: 'minimum-overlap', amount: take / 100 });
              if (opts.closeFunding) closeDebit?.sharedPurchases.push({ ref: row.ref, cents: take });
              // Retain the allocation's purchase identity privately. Dates and amounts cannot establish it.
              const offsets = minimumPurchaseOffsets.get(payment) || [];
              // The running period's funding reads the whole overlap (cardFunding in forecast.js); only a finished one gives a minimum back.
              const own = !running && deducted.includes(row), back = own ? Math.max(0, Math.min(take, givable())) : take;
              if (own) given += back;
              if (back) offsets.push({ id: byRef.get(row.ref)?.id, account, cents: back, met: minimums.every(minimum => minimum.counted >= minimum.cents) });
              overlapped.set(row, (overlapped.get(row) || 0) + take);
              minimumPurchaseOffsets.set(payment, offsets);
              // Reclassify this part of the actual debit in the Bills
              // funding breakdown. Its cash allocation must still sum to
              // the observed payment, including any older principal.
              const part = record.allocations.find(p => p.purchaseRef === row.ref);
              if (part) part.amount = (savingsCents(part.amount) + take) / 100;
              else record.allocations.push({ purchaseRef: row.ref, amount: take / 100 });
              record.otherAmount = (savingsCents(record.otherAmount) - take) / 100;
              if (!record.otherAmount) record.otherPurpose = null;
              sharedMinimum -= take;
              if (!sharedMinimum) break;
            }
            // purchases and backfill describe the exclusive part of the
            // debit. This overlap is already included in minimumPayment.
            if (shareable > sharedMinimum) payment.minimumOverlap = (shareable - sharedMinimum) / 100;
            state.queue = state.queue.filter(row => remainingCents(row) > 0);
          }
          for (const refund of feeCredits) applyLinkedRefund(refund);
          // Only Savings gives a closed minimum back in full. Any other payer gives back just what the card's own purchases
          // of this period deduct as well (amendment 3.8: one card, one hold), each purchase cent once.
          for (const part of incomePaidMinimums) {
            const open = part.outsideCents;
            part.outsideCents = 0;
            part.purchases = [];
            for (const row of deducted) {
              const take = Math.min(open - part.outsideCents, givable(),
                savingsCents(row.amount) - savingsCents(row.refunded) - (overlapped.get(row) || 0));
              if (!(take > 0)) continue;
              given += take;
              overlapped.set(row, (overlapped.get(row) || 0) + take);
              part.outsideCents += take;
              part.purchases.push({ ref: byRef.get(row.ref)?.id, cents: take });
            }
          }
          // A remaining issuer minimum is still reserved separately.
          // Only the part actually applied can overlap posted payments.
          // Keep the transfer hold on cutoff cases even when we can
          // account for the extra cash in projected Surplus.
          // Of this minimum Bills paid what came after the reading, a guessed payment too; not the part from Savings.
          const guessed = before => estimated.reduce((sum, leg) => sum + (!!readAfter(leg.tx).minimumReadAfter === before ? leg.cents : 0), 0);
          // One payment, one job: cents that repay a goal purchase meet no minimum, so both stand beside each other in what Bills had to pay.
          // Each minimum of the period once; of one the issuer read later only what was paid after its reading: the rest is owing beside it.
          const owed = Math.max(0, minimums.reduce((sum, m) => sum + (m.reflectedThrough ? Math.min(leftOf(m), m.covered + guessed(false)) : leftOf(m)), 0)
            - (savingsIn && outsideMinimums.get(account + '@' + start) || 0));
          // A Bills payment of an earlier goal still costs Bills. Only the earlier purchases actually counted may offset it. Keep
          // the issuer liability, Savings allocations and minimum proof unchanged; this bound is solely the Surplus deduction.
          // #2520's named statement payment: leave the separately pinned policy for an ordinary payment with no named minimum alone.
          const statementPaid = billsPairs.some(pair => posted(pair) && billsCash(pair.cash.tx) && confirmedCardPaymentNote(pair, account)
            && !pairReturned(pair) && (byName(pair) || pair.cash.tx.cardMinimumMentioned === true)
            && (pair.minimumParts || []).some(part => part.amount > 0 && minimums.some(m => !m.carriedFrom && !m.missed && !m.held
              && part.obligationId === m.id && part.scheduledDate === m.scheduledDate)));
          const olderGoalDue = statementPaid ? Math.min(olderDue, Math.max(0, olderGifts - priorGoalRepaid - giftNow.older)) : 0;
          if (opts.paymentDiagnostics && olderGoalDue > 0) olderGoalDues.set(account + "@" + start, olderGoalDue);
          const earlierDeducted = Math.max(0, olderDue - olderGoalDue - weekly.older);
          const target = goal => goalOpen - goal + olderDue - weekly.older
            + Math.max(0, Math.max(chargeBase - goalOpen + (weekly.now ? ownInterest - interest : 0), owed) - weekly.now);
          const targetPaid = target(0), deductionTarget = targetPaid - (olderDue - weekly.older - earlierDeducted);
          // Carry the verified paid charge base internally, including
          // exact payments where no excess principal will be emitted.
          if (opts.paymentDiagnostics && cutoffMinimum && ownPeriod && !goals.length && !allocatedLater && (!state.queue.length || paidIn - unnamedIn < purchased)) {
            issuerMinimumsByPeriod.get(account + '@' + start)[0].paidCharges = {
              purchased, total: purchased + interest, paid: Math.min(paidIn - unnamedIn + guessed(true), purchased + interest),
            };
          }
          const excessProven = ownPeriod && !allocatedLater && billsIn > targetPaid && (estimated.length || sortedPayments.some(receiptOnly)
            || (state.queue.reduce((sum, row) => sum + (goals.includes(row) ? 0 : remainingCents(row)), 0) <= budgetRefund && minimums.every(m => m === cutoffMinimum || m.covered >= leftOf(m))));
          const ownMinimums = minimums.filter(m => !m.carriedFrom);
          // What Bills sent beyond that is gone, whatever else about this card is still in doubt: the doubt holds a transfer (below), never the
          // payment. A finished period compares its cash itself (payDownCash).
          if (everyday ? billsIn > (running ? deductionTarget : 0) : estimated.length) {
            // CROSS-1-P: read on a silent day, it still blocks a transfer as an unproved one does (below).
            if (silentToday && unmatchedPrincipalDay && (!principalDay || unmatchedPrincipalDay > principalDay)) principalDay = unmatchedPrincipalDay;
            // Date the excess on the debit that actually crossed the target.
            // The cash stock already includes it. Only the income-led close
            // needs the extra deduction, via the existing principal term.
            // On a pay-down card the walk above placed the proved payments; only the estimated ones are left.
            let needed = everyday ? deductionTarget : ownMinimums.reduce((sum, m) => sum + m.cents - m.covered, 0), older = everyday ? earlierDeducted + billed(ownBills) + targetPaid - target(goalOpen) : 0;
            let beside = weekly.now;
            for (const { tx, cents: paid } of [...(everyday ? billsPairs.map(pair => ({ ...pair.cash, cents: sent(pair) - (early.get(pair)?.gone || 0) })) : []), ...estimated]
              .sort((a, b) => Number(estimated.includes(a)) - Number(estimated.includes(b)) || a.tx.date.localeCompare(b.tx.date))) {
              const { date, coverageRef: ref } = tx;
              // A close compares what Bills paid with what it takes for the card itself (payDownCash), as for a pay-down card.
              const repaid = Math.min(paid, older);
              older -= repaid;
              // What Weekly repaid is part of what was paid for the purchases and interest the close takes off.
              if (!(running && everyday) && (paid > repaid || beside)) {
                payDownPaid.push({ account, accountLabel: label(account), date, ref, cents: paid - repaid, ...(beside ? { weekly: beside / 100 } : {}), ...readAfter(tx) });
                beside = 0;
              }
              const applied = Math.min(paid, needed);
              needed -= applied;
              if (paid > applied) {
                const excess = paid - applied;
                // An estimated payment stays reserved until confirmed (Amendment 3.2): it meets no later minimum, and the proven ones come first.
                const { meet, due } = (everyday && running) || ownMinimums.length || estimated.some(leg => leg.tx === tx) ? { meet: 0 } : meetNextMinimum(excess, date);
                if (meet) payDownEarly.push({ account, date, ref, due, cents: meet });
                if (!running && everyday) continue;
                const debit = closeDebits.get(ref);
                if (debit) debit.excess = excess;
                const excessRow = { account, accountLabel: label(account), date, ...(everyday ? { spendingCardExcess: true } : { ref }), cents: excess - (everyday ? 0 : meet) };
                if (everyday && ref) everydayExcessRefs.set(excessRow, ref);
                payDownBeyond.push(excessRow);
              }
            }
          }
          // An early payment released this period's minimum. What Bills sends this card again now takes its place first, so the same
          // minimum is never released while a second payment goes uncounted (3.11). A pay-down card compares its cash instead.
          const again = start !== currentPeriodStart || extraCounts(account) ? 0
            : sortedPayments.reduce((sum, pair) => sum + (billsCash(pair.cash.tx) ? effective.get(pair) : 0), 0) - olderOpen;
          if (again > 0) {
            let open = Math.max(0, minimumLeft - (outsideMinimums.get(account + '@' + start) || 0) - again);
            for (const row of payDownEarly) if (!row.savings && row.account === account && periodOf(row.due) === start && !(row.date <= cutoffMinimum?.reflectedThrough)) { row.cents = Math.min(row.cents, open); open -= row.cents; }
          }
          // An issuer return tied to no payment is not known to have given anything back. Cash paid beyond this period's target
          // stays deducted once, as it was without the return, so an unidentified row can never raise Surplus.
          if (!everyday && untiedOut > 0 && start === currentPeriodStart && !priorOutstanding && !period.refunds.length
              && period.reversals.every(pair => pair.untied) && minimums.every(m => !m.carriedFrom)
              && sortedPayments.every(pair => !pair.scheduled && !laterPayments.has(pair.cash.tx)
                && householdCashLocationId(pair.cash.tx) === BILLS_ACCOUNT_ID)) {
            for (let i = payDownBeyond.length - 1; i >= 0; i -= 1) {
              if (payDownBeyond[i].account === account && periodOf(payDownBeyond[i].date) === start) payDownBeyond.splice(i, 1);
            }
            const cents = paidIn - Math.max(purchased + interest, minimums.reduce((sum, m) => sum + m.cents, 0));
            if (cents > 0) payDownBeyond.push({ account, accountLabel: label(account), cents,
              date: sortedPayments[sortedPayments.length - 1].cash.tx.date });
          }
          // Keep existing transfer and carry restrictions on the newly recognized principal.
          if ((!excessProven || closing || cutoffMinimum || principalOnly || notePrincipal) && unmatchedPrincipalDay && (!principalDay || unmatchedPrincipalDay > principalDay)) {
            // Another card's or period's unproved principal still blocks the transfer.
            principalDay = unmatchedPrincipalDay;
          }
          // When every posted dollar already sits inside this period's
          // budget, changing which receipt belongs to which named debit
          // cannot change the deduction. Cash and settlement stay held.
          const named = namedGroups.length === 1 && namedGroups[0];
          if (named && named.account === account && start === currentPeriodStart
              && !priorOutstanding && !interest && !allocatedLater && !cutoffMinimum
              && minimums.length === 1 && !minimums[0].held && !minimums[0].carriedFrom && !minimums[0].missed
              && minimums[0].covered === minimums[0].cents && minimums[0].cents > 0
              && paidIn > 0 && paidIn <= purchased && period.purchases.every(ordinaryPurchase)
              && !period.refunds.length && !period.reversals.length
              && ownSync.length === 1 && ownSync[0].role === 'revolving-credit' && ownSync[0].syncEvidence === 'proven' && !ownSync[0].reason
              && (ownSync[0].fields?.last_fetch === true || ownSync[0].fields?.plaid_last_successful_update === true)
              && (ownSync[0].cardLagDays == null || ownSync[0].cardLagDays === 0)
              && sortedPayments.length === named.cash.length
              && sortedPayments.every(p => !p.scheduled && named.cash.includes(p.cash) && !laterPayments.has(p.cash.tx))
              && [...named.cash, ...named.receipts].every(l => periodOf(l.tx.date) === start)) {
            independentPlan = { account, start, purchased, paidIn, receipts: new Set(named.receipts.map(r => r.tx.coverageRef)) };
          }
          const shortfall = state.queue.reduce((sum, row) => sum + Math.max(0, remainingCents(row)), 0);
          if (repaymentCarryCandidates && start === previousPeriodStart && purchased > 0) {
            // Use the observed purchase cohort and gross settled card payments. The minimum-first
            // cash ledger's shortfall can be larger, so reserve coverage is a bound, not the target.
            const ordinary = period.purchases.every(ordinaryPurchase);
            const pendingPriorPurchase = ordered.some(row => row.accountId === account && row.pending
              && periodOf(row.date) === previousPeriodStart);
            repaymentCarryCandidates.set(account, { start: currentPeriodStart, previousStart: previousPeriodStart,
              purchased, priorPairs: sortedPayments, priorAmbiguous: !ordinary || pendingPriorPurchase
                || period.refunds.length > 0 || period.reversals.length > 0 || ambiguousPaymentPeriods.has(paymentPeriodKey(account, start)),
              coveredByPriorReserve: period.purchases.reduce((sum, row) => sum + Math.max(0, remainingCents(row)), 0) });
          } else if (repaymentCarryCandidates && start === currentPeriodStart && repaymentCarryCandidates.has(account)) {
            Object.assign(repaymentCarryCandidates.get(account), {
              activePairs: sortedPayments, activeRefundOrReversal: period.refunds.length > 0 || period.reversals.length > 0,
              carriedMinimum: minimums.filter(row => row.carriedFrom).reduce((sum, row) => sum + row.cents, 0),
              issuerStatement: minimums.some(row => row.statement),
            });
          }
          const paymentIndex = new Map(payments.map((row, index) => [row.id, index]));
          // After an issuer return a minimum is settled only in full, or in part by money sent after the return. What is left
          // of earlier part payments is not claimed toward it: the whole minimum stays due (the cautious side).
          const lastReturn = [...returnDays.filter(row => row.account === account && row.start === start).map(row => row.day),
            ...period.reversals.filter(pair => pair.untied).map(pair => pair.card.tx.date)].sort().pop();
          for (const minimum of minimums) {
            if (lastReturn && minimum.covered < minimum.cents) {
              minimum.payments = (minimum.payments || []).filter(part => byRef.get(part.creditRef)?.date > lastReturn);
              minimum.covered = minimum.payments.reduce((sum, part) => sum + part.cents, 0);
            }
            // The card ledger's fact for the bill authority to consume (an
            // adapter point for the bill matcher; this ledger never sets a
            // bill row's status itself).
            minimumCoverage.push({ obligationId: minimum.id, scheduledDate: minimum.scheduledDate,
              date: minimum.date, due: minimum.cents / 100, covered: minimum.covered / 100,
              status: minimum.covered >= minimum.cents ? 'covered-by-payment' : minimum.covered > 0 ? 'partial' : 'to-confirm',
              paymentRefs: (minimum.payments || []).map(part => part.creditRef),
              paymentIndexes: (minimum.payments || []).map(part => paymentIndex.get(part.creditRef)),
              ...(minimum.carriedFrom ? { carriedFrom: minimum.carriedFrom, carriedInto: minimum.carriedInto, debtId: account } : {}),
              ...(minimum.priorMinimums ? { priorMinimums: minimum.priorMinimums } : {}),
              ...(minimum.sentBefore && minimum.covered + minimum.sentBefore >= minimum.cents ? { sentWhole: true } : {}),
              trust: 'calculated' });
          }
          if (period.carryOnly && !minimums.length) continue;
          aggregatePeriods.push({ accountLabel: label(account), start,
            minimumDue: minimums.reduce((sum, m) => sum + m.cents, 0) / 100,
            minimumCovered: minimums.reduce((sum, m) => sum + m.covered, 0) / 100,
            purchases: purchased / 100,
            refunds: refunded / 100, payments: (paidIn - Math.min(reversedOut, paidIn)) / 100,
            uncoveredCarried: shortfall / 100, trust: 'calculated' });
        }
      }
      // A minimum due after the running period says what was already sent for it, as its own period will.
      for (const [key, next] of earlyDue) {
        if (next.date <= currentEnd) continue;
        const parts = earlyParts.get(key), covered = Math.min(next.cents, parts.reduce((sum, part) => sum + part.cents, 0));
        minimumCoverage.push({ obligationId: next.id, scheduledDate: next.scheduledDate, date: next.date, due: next.cents / 100, covered: covered / 100,
          status: covered === next.cents ? 'covered-by-payment' : 'partial', paymentRefs: parts.map(part => part.creditRef),
          paymentIndexes: parts.map(part => payments.findIndex(row => row.id === part.creditRef)), trust: 'calculated' });
      }
      // Amendment 3.11: a debit the minimum owner counts for one pay-down card (its exact category, or the owner's own record) is that
      // card's payment also while the card shows no receipt. Its occurrence comes from that same evidence, never from amount and date.
      {
        const evidence = (plan.obligations || []).filter(row => row && extraCounts(row.debtId)).flatMap(row => [
          ...(plan.cardMinimumCategoryEvidence?.payments || []).filter(p => p?.id === row.id),
          ...(Array.isArray(row.sentPayments) ? row.sentPayments : []).filter(p => p?.confirmed === true)].map(p => ({ p, row })));
        const known = new Set(payDownPaid.map(row => row.ref)), used = new Set();
        for (const tx of rows) {
          const cents = tx && money(tx);
          if (tx?.cardMinimumOwned !== true || tx.pending !== false || !(cents > 0) || !unit(tx) || !billsCash(tx) || known.has(tx.coverageRef) || payDownBack.has(tx.coverageRef)
            || !(tx.date >= policy.opening?.asOf)) continue;
          const own = evidence.filter(({ p, row }) => !used.has(p) && p.postedOn === tx.date && savingsCents(p.amount) === cents
            && (!tx.minimumCategoryDebt || tx.minimumCategoryDebt === row.debtId));
          const account = tx.minimumCategoryDebt || (new Set(own.map(({ row }) => row.debtId)).size === 1 ? own[0].row.debtId : null);
          if (!extraCounts(account)) continue;
          payDownPaid.push({ account, accountLabel: label(account), date: tx.date, ref: tx.coverageRef, cents });
          if (!own.length) continue;
          used.add(own[0].p);
          const due = obligationOccurrences(own[0].row, addDays(tx.date, 1), addDays(tx.date, 120), null, plan)
            .find(row => (row.scheduledDate || row.date) === own[0].p.scheduledDate);
          if (due && periodOf(due.date) > periodOf(tx.date)) payDownEarly.push({ account, date: tx.date, ref: tx.coverageRef, due: due.date,
            cents: Math.min(cents, savingsCents(due.amount) || 0) });
        }
      }
    }
    const checkedRow = (ref, sign, account) => {
      const tx = byRef.get(ref);
      const amount = tx && money(tx);
      if (!tx || !unit(tx) || amount == null || amount * sign <= 0 || used.has(ref)
        || tx.pending === true || tx.pendingPostedAmbiguous || tx.pendingPostedDuplicate
        || (account && tx.atlasAccountId !== account)) return null;
      return tx;
    };
    const records = explicit && explicit.payments;
    if (explicit && (!Array.isArray(records) || !Array.isArray(explicit.refunds) || !Array.isArray(explicit.reversals))) {
      issue('coverage-records-invalid');
    }
    for (const refund of explicit && Array.isArray(explicit.refunds) ? explicit.refunds : []) {
      const row = purchases.get(refund && refund.purchaseRef);
      const tx = refund && checkedRow(refund.refundRef, -1, row && row.accountId);
      const amount = tx && -money(tx);
      if (!refund || refund.confirmed !== true || !row || !tx || paymentLike(tx)
        || tx.date < row.date || amount + savingsCents(row.refunded) + savingsCents(row.covered) > savingsCents(row.amount)) {
        issue('coverage-refund-unconfirmed', refund && refund.refundRef); continue;
      }
      row.refunded = (savingsCents(row.refunded) + amount) / 100;
      row.audit.push({ kind: 'confirmed-refund', ref: tx.coverageRef, amount: amount / 100 });
      used.add(tx.coverageRef);
    }
    const paymentIds = new Set(), accepted = new Map(), heldIds = new Set();
    // ATLAS-044 repair round (Systems BLOCKING 6256681905): the payment
    // bound is judged on a shadow ledger, not the mutating covered counter.
    // The shadow (a) credits a payment only with the release from its own
    // intrinsically qualified confirmed reversals, so a prefix-conserved
    // history that nets inside the bound stays qualified, and (b) keeps
    // the declared claim of a confirmed record that cannot apply, so a
    // broken retained record cannot silently free its cents for a later
    // candidate. Pass order and the real counters are unchanged; whenever
    // every claim applies, the shadow converges to the same end state.
    const boundCovered = new Map();
    for (const [ref, row] of purchases) boundCovered.set(ref, savingsCents(row.covered));
    const declaredLegCounts = new Map();
    const countDeclaredLeg = ref => {
      if (typeof ref === 'string' && ref) declaredLegCounts.set(ref, (declaredLegCounts.get(ref) || 0) + 1);
    };
    for (const record of Array.isArray(records) ? records : []) {
      if (record?.confirmed !== true) continue;
      countDeclaredLeg(record.debitRef); countDeclaredLeg(record.creditRef);
    }
    for (const reversal of explicit && Array.isArray(explicit.reversals) ? explicit.reversals : []) {
      if (reversal?.confirmed !== true) continue;
      countDeclaredLeg(reversal.cardDebitRef); countDeclaredLeg(reversal.cashCreditRef);
    }
    // Reversal cohort qualification (ATLAS-044, Atlas ruling on the
    // order-dependence reproduction): ONE qualification shared by the
    // payment bound's release credit and the publication reversal pass, so
    // the two agree in every array order. A reversal is first judged
    // statically — confirmed, its payment's legs pair it, dates follow the
    // payment, its declared legs are unambiguous, its parts are positive,
    // unique and inside the payment's split, and parts plus otherAmount
    // equal its pair amount exactly — with NO cumulative first-fit bound.
    // The cohort is the set of statically valid reversals of one payment:
    // when their parts for a purchase total more than the split (or their
    // otherAmount total exceeds the payment's other), that cohort is
    // conflicted as a whole and NONE of its reversals releases capacity or
    // reduces published covered cents; an unconflicted cohort applies in
    // full. Returns a Map from each qualified reversal record to its split.
    const reversalCohort = (paymentId, splitMap, otherTotal, account, creditDate, cashDate) => {
      const statics = [];
      for (const reversal of explicit && Array.isArray(explicit.reversals) ? explicit.reversals : []) {
        if (!reversal || reversal.confirmed !== true || reversal.paymentId !== paymentId) continue;
        const cardDebit = checkedRow(reversal.cardDebitRef, 1, account);
        const cashCredit = checkedRow(reversal.cashCreditRef, -1, 'chequing-a');
        const rAmount = cardDebit && money(cardDebit);
        const rOther = savingsCents(reversal.otherAmount);
        const rSplit = new Map();
        let rValid = cardDebit && cashCredit && paymentLike(cardDebit) && paymentLike(cashCredit)
          && rAmount === -money(cashCredit) && cashCredit.accountRole === 'household-cash'
          && cardDebit.date >= creditDate && cashCredit.date >= cashDate
          && (declaredLegCounts.get(reversal.cardDebitRef) || 0) === 1
          && (declaredLegCounts.get(reversal.cashCreditRef) || 0) === 1
          && rOther != null;
        for (const part of Array.isArray(reversal.allocations) ? reversal.allocations : []) {
          const cents = part && savingsCents(part.amount), ref = part && part.purchaseRef;
          if (cents == null || cents <= 0 || rSplit.has(ref) || !splitMap.has(ref)) rValid = false;
          else rSplit.set(ref, cents);
        }
        if (!rValid || Array.from(rSplit.values()).reduce((a, b) => a + b, 0) + rOther !== rAmount) continue;
        statics.push({ reversal, split: rSplit, other: rOther });
      }
      const totals = new Map(); let otherSum = 0;
      for (const entry of statics) {
        for (const [ref, cents] of entry.split) totals.set(ref, (totals.get(ref) || 0) + cents);
        otherSum += entry.other;
      }
      // The cohort is the payment's WHOLE reversal cohort: one overclaimed
      // split — or an overclaimed otherAmount total — disqualifies every
      // reversal of this payment, including reversals for a disjoint
      // purchase whose own subtotal fits. Only a separate payment forms a
      // separate cohort.
      let conflicted = otherSum > otherTotal;
      for (const [ref, total] of totals) if (total > splitMap.get(ref)) conflicted = true;
      const qualified = new Map();
      if (!conflicted) for (const entry of statics) qualified.set(entry.reversal, entry.split);
      return qualified;
    };
    const postedPurchase = ref => {
      const tx = byRef.get(ref);
      // Current rows require explicit posted status. The producer's optional
      // raw posting fact is emitted for every account, not only Savings.
      // Older explicit-posted rows and confirmed opening carry retain their
      // existing qualification without requiring that later provenance leaf.
      return tx ? tx.pending === false
        && (!Object.prototype.hasOwnProperty.call(tx, 'savingsPostingEvidence') || tx.savingsPostingEvidence === 'posted')
        : purchases.get(ref)?.audit.some(row => row.kind === 'confirmed-opening') === true;
    };
    for (const record of Array.isArray(records) ? records : []) {
      const credit = record && checkedRow(record.creditRef, -1);
      const debit = record && checkedRow(record.debitRef, 1, 'chequing-a');
      const account = credit && cardId(credit);
      const amount = credit && -money(credit);
      const parts = record && Array.isArray(record.allocations) ? record.allocations : [];
      const other = record && savingsCents(record.otherAmount);
      const split = new Map();
      let valid = record && record.id && !paymentIds.has(record.id) && record.confirmed === true
        && credit && debit && account && paymentLike(credit) && paymentLike(debit)
        && debit.accountRole === 'household-cash'
        && money(debit) === amount && other != null
        && (!other || ['prior-debt', 'required-payment', 'other'].includes(record.otherPurpose));
      for (const part of parts) {
        const row = purchases.get(part && part.purchaseRef), cents = part && savingsCents(part.amount);
        // Per-allocation gross cap (Atlas ruling on the repair-round
        // boundary question): a single allocation may not exceed the
        // purchase itself, with no reversal credit — a reversal acts on
        // a previously allocated amount, and excess pair money belongs
        // in otherAmount. The net shadow bound below governs cumulative
        // claims; this cap governs the allocation's own legitimacy.
        if (!row || !postedPurchase(part.purchaseRef) || row.accountId !== account || cents == null || cents <= 0
          || split.has(part.purchaseRef) || row.date > credit?.date
          || cents > savingsCents(row.amount)) valid = false;
        else split.set(part.purchaseRef, cents);
      }
      // The release this record may claim from its own confirmed reversals:
      // exactly the qualified members of its reversal cohort (see
      // reversalCohort above) — a conflicted cohort releases nothing, an
      // unconflicted cohort releases in full, in any array order, and the
      // publication pass below applies the same qualification.
      const release = new Map();
      if (valid) {
        for (const rSplit of reversalCohort(record.id, split, other, account, credit.date, debit.date).values()) {
          for (const [ref, cents] of rSplit) release.set(ref, (release.get(ref) || 0) + cents);
        }
      }
      // Joint conservation (ATLAS-044): refunds and payment allocations
      // share one bound — covered + refunded + this allocation, net of the
      // record's own qualified reversal release, may not exceed the
      // purchase amount. An overallocating record is rejected whole, never
      // clamped, reclassified or absorbed.
      if (valid) for (const [ref, cents] of split) {
        const row = purchases.get(ref);
        if ((boundCovered.get(ref) || 0) + savingsCents(row.refunded)
          + cents - (release.get(ref) || 0) > savingsCents(row.amount)) valid = false;
      }
      const backfill = Array.from(split.values()).reduce((a,b) => a+b, 0);
      if (!valid || backfill + other !== amount) {
        if (paymentIds.has(record?.id)) conflictingPaymentIds?.add(record.id);
        // A rejected confirmed record keeps its declared claim in the
        // shadow: its cents are not freed for later records in this
        // reconciliation (a missing leg does not release retained cents).
        if (record && record.confirmed === true && record.id
          && !paymentIds.has(record.id) && !heldIds.has(record.id)) {
          heldIds.add(record.id);
          for (const part of parts) {
            const row = purchases.get(part && part.purchaseRef), cents = part && savingsCents(part.amount);
            if (row && cents != null && cents > 0) {
              boundCovered.set(part.purchaseRef, (boundCovered.get(part.purchaseRef) || 0) + cents);
            }
          }
        }
        issue('coverage-payment-intent-or-pair-unconfirmed', record && record.creditRef); continue;
      }
      for (const [ref, cents] of split) {
        boundCovered.set(ref, (boundCovered.get(ref) || 0) + cents - (release.get(ref) || 0));
      }
      paymentIds.add(record.id); used.add(record.creditRef); used.add(record.debitRef);
      const covered = [];
      for (const [ref, cents] of split) {
        const row = purchases.get(ref);
        row.covered = (savingsCents(row.covered) + cents) / 100;
        row.audit.push({ kind: 'confirmed-backfill', id: record.id, amount: cents / 100 });
        covered.push({ ref, date: row.date, amount: cents / 100, categoryLabel: row.categoryLabel });
      }
      accepted.set(record.id, { account, amount, split, reversed: new Map(), other, otherReversed: 0,
        date: credit.date, cashDate: debit.date,
        ...(paymentLinks ? { diagnosticCreditRef: record.creditRef } : {}) });
      payments.push(withCoverageCard({ id: record.id, date: credit.date, accountLabel: label(account),
        status: 'reconciled', amount: amount / 100, backfill: backfill / 100,
        cardPayment: other / 100, otherPurpose: record.otherPurpose || null,
        purchases: covered, satisfiesMinimum: false }, account));
      paymentLinks?.set(record.creditRef, { index: payments.length - 1,
        refs: [record.debitRef, record.creditRef, ...split.keys()] });
    }
    const cohortByPayment = new Map();
    for (const reversal of explicit && Array.isArray(explicit.reversals) ? explicit.reversals : []) {
      const payment = accepted.get(reversal && reversal.paymentId);
      const cardDebit = reversal && checkedRow(reversal.cardDebitRef, 1, payment && payment.account);
      const amount = cardDebit && money(cardDebit);
      const other = reversal && savingsCents(reversal.otherAmount);
      if (payment && !cohortByPayment.has(reversal.paymentId)) {
        cohortByPayment.set(reversal.paymentId, reversalCohort(reversal.paymentId,
          payment.split, payment.other, payment.account, payment.date, payment.cashDate));
      }
      const split = payment ? cohortByPayment.get(reversal.paymentId).get(reversal) : undefined;
      if (!split || Array.from(split.values()).reduce((a, b) => a + b, 0) + other !== amount) {
        if (reversal?.cardDebitRef) conflictingReversalRefs?.add(reversal.cardDebitRef);
        issue('coverage-reversal-unconfirmed'); continue;
      }
      for (const [ref, cents] of split) {
        const row = purchases.get(ref);
        row.covered = (savingsCents(row.covered) - cents) / 100;
        row.audit.push({ kind: 'confirmed-backfill-reversal', id: reversal.paymentId, amount: cents / 100 });
        payment.reversed.set(ref, (payment.reversed.get(ref) || 0) + cents);
      }
      payment.otherReversed += other;
      used.add(reversal.cardDebitRef); used.add(reversal.cashCreditRef);
      reversalLinks?.set(reversal.cardDebitRef, { status: 'reconciled', kind: 'reversal',
        parentRef: payment.diagnosticCreditRef,
        backfill: Array.from(split.values()).reduce((a,b) => a+b, 0) / 100,
        cardPayment: other / 100, otherPurpose: null,
        purchases: Array.from(split, ([ref, cents]) => ({ date: purchases.get(ref).date,
          amount: cents / 100, categoryLabel: purchases.get(ref).categoryLabel })),
        refs: [reversal.cardDebitRef, reversal.cashCreditRef, ...split.keys()] });
    }
    for (const tx of aggregate ? [] : rows) {
      const account = cardId(tx), amount = money(tx);
      // An identified issuer interest credit moves debt; it does not refund
      // a purchase or create a cash-coverage allocation.
      if (isRevolvingCardFinanceCharge(tx) && !paymentLike(tx)) continue;
      if (!used.has(tx.coverageRef) && ((account && amount < 0) || paymentLike(tx))) {
        issue('coverage-payment-or-credit-purpose-unconfirmed', tx.coverageRef);
        if (account && paymentLike(tx) && amount < 0) {
          payments.push({
          id: tx.coverageRef, date: tx.date, accountLabel: label(account),
          status: 'unreconciled', reason: 'payment-intent-unconfirmed',
          amount: unit(tx) ? -amount / 100 : null, backfill: null, cardPayment: null,
          purchases: [], satisfiesMinimum: false });
          paymentLinks?.set(tx.coverageRef, { index: payments.length - 1, refs: [tx.coverageRef] });
        }
      }
    }
    const ledger = Array.from(purchases.values()).sort((a,b) => a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref))
      .map(row => ({ ...row, remaining: Math.max(0, savingsCents(row.amount)
        - savingsCents(row.refunded) - savingsCents(row.covered)) / 100 }));
    const knownReserve = ledger.reduce((sum,row) => sum + savingsCents(row.remaining), 0) / 100;
    const bills = (plan.startingCash?.breakdown || []).filter(row => row?.id === BILLS_ACCOUNT_ID);
    const billsBalance = bills.length === 1 && bills[0].unknown !== true && Number.isFinite(bills[0].value)
      ? bills[0].value : null;
    // Standing rule (Dale, #821 7223690915): one pending/posted purchase twin
    // the observer could not resolve is held at its upper reserve, both copies
    // unpaid, never as a second confirmed purchase. It reads only the
    // observer's flags and the household budget's own pairing; it matches
    // nothing. Anything else on the ledger keeps the twin withheld.
    const twinRefs = aggregate && validOpening && issues.length === 2
      && issues.every(row => row.code === 'coverage-replacement-ambiguous' && row.ref)
      && issues[0].ref !== issues[1].ref ? issues.map(row => row.ref) : null;
    // The twin's structure is judged apart from today's balance reading, so a twin that has no such reading
    // (nothing posted since the opening) can still be told from any other ambiguity (#1846).
    const twinTxs = twinRefs && twinRefs.map(ref => byRef.get(ref)), twinRows = twinRefs && twinRefs.map(ref => ledger.find(row => row.ref === ref));
    const twinShape = !!twinRefs && !destinationUnconfirmed.length && !purposeUnconfirmed.length
      && !sourceUnconfirmed.length && !paymentReversalSeen && packet.observationAsOf === asOf
      && boundedPurchaseTwin(twinTxs, twinRows, false)
      && verifiedBillsBacking(plan, asOf, opts.observedCash, bills[0], savingsCents(billsBalance, true));
    // A debit proves its own payment, not the identity of an ambiguous
    // purchase on the same card. Extra note evidence is not extra stock.
    const boundedTwin = twinShape
      && !billsNoteOnlyPeriods.has(paymentPeriodKey(cardId(twinTxs[0]), spendingCycle(plan, asOf)?.start))
      && boundedPurchaseTwin(twinTxs, twinRows, true);
    if (boundedTwin) issues.length = 0;
    function boundedPurchaseTwin(txs, rows, balanceReading, cohort = txs) {
      const posted = txs.find(tx => tx?.pending === false && transactionPendingState(tx) === 'posted');
      const pending = txs.find(tx => tx?.pending === true && transactionPendingState(tx) === 'pending');
      if (!posted || !pending || rows.some(row => !row)) return false;
      const account = cardId(posted), cents = money(posted), cycle = spendingCycle(plan, asOf);
      if (!account || cardId(pending) !== account || !(cents > 0) || money(pending) !== cents
        || !unit(posted) || !unit(pending) || !cycle || posted.date !== pending.date
        || spendingCycle(plan, posted.date)?.start !== cycle.start) return false;
      if (txs.some(tx => tx.pendingPostedDuplicate !== true || tx.pendingPostedAmbiguous === true
        || tx.contradictoryEvidence === true || tx.pendingBillCopy === true || tx.pendingMatchingCardPaidBill === true
        || tx.representedBill === true || tx.parentId != null || tx.isGroup === true || tx.id == null || tx.id === ''
        || tx.distinctPendingId != null)) return false;
      if (String(posted.id) === String(pending.id) || posted.coverageRef === pending.coverageRef) return false;
      // Both rows appear once, and nothing else in the packet is a possible replacement.
      const all = Array.isArray(packet.transactions) ? packet.transactions : [];
      if ([posted, pending].some(tx => all.filter(row => row && String(row.id) === String(tx.id)).length !== 1)
        || all.some(row => row && !cohort.includes(row) && (row.pendingPostedDuplicate === true
          || row.pendingPostedAmbiguous === true || row.contradictoryEvidence === true))) return false;
      // The household budget's own 1:1 pairing names each as the other's partner.
      const pairs = new Map();
      pendingPostedDuplicateIdSet(packet, null, pairs);
      if (pairs.get(String(posted.id)) !== String(pending.id) || pairs.get(String(pending.id)) !== String(posted.id)) return false;
      // One Budget treatment: the incumbent classifier sends both copies to the
      // same household row by the same rule (one owner, one category, not an
      // item or a confirmation), whatever their provider labels say.
      const [a, b] = txs.map(tx => classifyCurrentPeriodTransaction(tx, plan, { packet }));
      if (a.householdSpending !== true || b.householdSpending !== true || a.kind !== 'spend' || b.kind !== 'spend'
        || a.needsConfirmation === true || b.needsConfirmation === true
        || !a.categoryId || a.categoryId !== b.categoryId || !a.atlasRow || a.atlasRow !== b.atlasRow
        || a.includeReason !== b.includeReason
        || normalizeCategoryLabel(posted.categoryLabel) !== normalizeCategoryLabel(pending.categoryLabel)) return false;
      // Both copies wholly unpaid: no payment, refund or allocation touched either.
      if (rows.some(row => row.accountId !== account || savingsCents(row.amount) !== cents || savingsCents(row.covered) !== 0
        || savingsCents(row.refunded) !== 0 || savingsCents(row.remaining) !== cents)) return false;
      if (!balanceReading) return true;
      // The card's posted balance is today's accepted provider reading: the one
      // live overlay row for this card's balance (the Credit line's own date
      // evidence), dated today and equal to the balance in use. A same-day
      // opening stamped onto a refused, stale, missing or conflicting reading
      // has no such row. Pending exposure is a separate fact and proves nothing here.
      const debt = debtRows.filter(row => row.id === account);
      const live = opts.cardLiveOverlay;
      const readings = live?.applied === true && Array.isArray(live.overlays)
        ? live.overlays.filter(row => row?.locator === 'debts:' + account && row.field === 'balance') : [];
      const balance = debt.length === 1 ? savingsCents(debt[0].balance, true) : null;
      return balance != null && debt[0].balanceAsOfUnknown !== true && debt[0].unknown !== true
        && financialDate(debt[0].balanceAsOf) === asOf && readings.length === 1
        && financialDate(readings[0].evidenceDate) === asOf && savingsCents(readings[0].proposedValue, true) === balance;
    }
    const belowReserve = billsBalance != null && billsBalance < knownReserve;
    const verifiedShortfall = aggregate && belowReserve && !issues.length
      && !destinationUnconfirmed.length && !returnUnconfirmed.length && !purposeUnconfirmed.length && !sourceUnconfirmed.length
      && packet.observationAsOf === asOf && verifiedBillsBacking(plan, asOf, opts.observedCash, bills[0], savingsCents(billsBalance, true));
    // #2250: when the ONLY reason Bills sits below its reserve is an unconfirmed posted card-payment
    // DESTINATION (never a credit purpose or source), and Bills' own backing is independently proved
    // (observed balance, today's reading, openings), the page stays live as an estimate. The
    // unconfirmed legs count toward no card (they already cannot reduce spending owed
    // or raise Surplus). Any other issue, or unproved backing, still refuses.
    const unconfirmedShortfall = aggregate && belowReserve && !issues.length
      && destinationUnconfirmed.length > 0 && purposeUnconfirmed.length === 0 && sourceUnconfirmed.length === 0
      // A pending payment or credit leg of any kind keeps the full hold: only posted evidence opens this path.
      && !pendingPaymentLeg
      && packet.observationAsOf === asOf
      && verifiedBillsBacking(plan, asOf, opts.observedCash, bills[0], savingsCents(billsBalance, true));
    if (billsBalance == null || (belowReserve && !verifiedShortfall && !unconfirmedShortfall)) issue('coverage-bills-backing-unconfirmed');
    // An unconfirmed destination degrades only on its own. When anything else
    // already withholds, it withholds with it exactly as before.
    // SEAM1 (Amendment 3.1-2): Bills cash backing alone changes cash status only; it never
    // turns a card's estimate leg into a card hold.
    // SEAM1-r3 fix 1 (Amendment 3.1-1): which bank debit matches which issuer credit changes no card's spending and no
    // other card's figures, so a pairing ambiguity alone never turns another estimate leg into a withholding issue.
    const withholding = issues.some(row => row.code !== 'coverage-bills-backing-unconfirmed' && row.code !== 'coverage-payment-pair-ambiguous');
    if (withholding) for (const leg of [...destinationUnconfirmed, ...returnUnconfirmed]) issue('coverage-payment-destination-unconfirmed', leg.tx.coverageRef);
    if (withholding) for (const leg of purposeUnconfirmed) issue('coverage-payment-or-credit-purpose-unconfirmed', leg.tx.coverageRef);
    if (withholding) for (const leg of sourceUnconfirmed) issue('coverage-payment-source-unconfirmed', leg.tx.coverageRef);
    // Display-only proof for a native predecessor claimed by several
    // postings. The existing coverage reference intentionally collides;
    // use the original packet's complete certified group, not byRef's first
    // row. No claimant is accepted as a replacement or a known purchase.
    function nativePurchaseScope(ref, txs, codeRows) {
      const size = txs.length, cycle = spendingCycle(plan, asOf), card = txs[0] && cardId(txs[0]);
      if (!card || size < 3 || !cycle || codeRows.length !== size
        || codeRows.filter(issue => issue.code === 'coverage-replacement-ambiguous').length !== 1
        || codeRows.filter(issue => issue.code === 'coverage-identity-ambiguous').length !== size - 1
        || txs.filter(tx => tx.pending === true).length !== 1) return null;
      let budgetRow = null, upper = 0;
      for (const tx of txs) {
        const amount = money(tx);
        if (tx.nativeCardReplacementCount !== size || tx.pendingPostedAmbiguous !== true
          || tx.contradictoryEvidence === true || !unit(tx) || !(amount > 0)
          || tx.accountRole !== 'revolving-credit' || cardId(tx) !== card || (tx.pending !== true && tx.pending !== false)
          || transactionPendingState(tx) !== (tx.pending ? 'pending' : 'posted')
          || tx.savingsPostingEvidence !== (tx.pending ? 'pending' : 'posted')
          || tx.id == null || tx.id === '' || spendingCycle(plan, tx.date)?.start !== cycle.start
          || paymentLike(tx) || tx.pendingBillCopy || tx.pendingMatchingCardPaidBill || tx.pendingPossibleCardPaidBill
          || tx.representedBill || tx.nearDueBillCandidate || tx.linkedBillMisfit
          || tx.parentId != null || tx.isGroup || tx.distinctPendingId != null
          || tx.supersedesPendingId != null || tx.supersededByPostedId != null || tx.provedPayerReceipt) return null;
        const cls = classifyCurrentPeriodTransaction(tx, plan, { packet });
        if (cls.householdSpending !== true || cls.kind !== 'spend' || cls.needsConfirmation === true
          || !cls.atlasRow || cls.alsoListedIn || (budgetRow && budgetRow !== cls.atlasRow)) return null;
        budgetRow = cls.atlasRow;
        upper += amount;
        if (!Number.isSafeInteger(upper)) return null;
      }
      // Nothing can have been allocated to the collided ledger entry. The
      // backing check below counts even the excluded candidates as a ceiling.
      const incumbentTx = byRef.get(ref);
      if (!txs.includes(incumbentTx)) return null;
      const row = ledger.find(row => row.ref === ref), incumbent = money(incumbentTx);
      if (!row || row.accountId !== card || savingsCents(row.amount) !== incumbent
        || savingsCents(row.covered) !== 0 || savingsCents(row.refunded) !== 0
        || savingsCents(row.remaining) !== incumbent) return null;
      return { scope: { cardId: card, budgetRow, periodStart: cycle.start }, extraCents: upper - incumbent };
    }
    // A single identified pending credit affects its own card. Unassigned
    // posted debits remain unallocated. Preserve every shared financial hold.
    let pendingCreditDisplay = null, pendingCreditPeers = null;
    const refreshHoldCards = (() => {
      // A verified balance below the required reserve blocks spending authority.
      // It does not invalidate another card's dated purchase evidence.
      const fundingHold = belowReserve && issues.some(row => row.code === 'coverage-bills-backing-unconfirmed');
      const displayIssues = fundingHold ? issues.filter(row => row.code !== 'coverage-bills-backing-unconfirmed') : issues;
      if (!aggregate || !validOpening || cardIssues.size || !displayIssues.length || displayIssues.some(row => !row.ref)
        || sourceUnconfirmed.length || paymentReversalSeen || packet.observationAsOf !== asOf
        || !verifiedBillsBacking(plan, asOf, opts.observedCash, bills[0], savingsCents(billsBalance, true))) return null;
      const all = Array.isArray(packet.transactions) ? packet.transactions : [];
      // The incumbent leaves these debits unallocated. Current verified Bills
      // cash already includes their outflow; they are not evidence of payment
      // to any card. They may sit beside a proved replacement without
      // preventing display of the other observations. Keep the original issue
      // in the financial result, and exclude it only from the display proof.
      const cycleStart = spendingCycle(plan, asOf)?.start;
      const displayOnly = new Set(); let includesReserve = false;
      // Spending debits are hard issues, never financial estimate legs.
      // Resolve only their display references, without changing cash or allocation.
      const debits = destinationUnconfirmed.slice();
      for (const issue of displayIssues) {
        if (issue.code !== 'coverage-payment-destination-unconfirmed'
          || destinationUnconfirmed.some(leg => leg.tx.coverageRef === issue.ref)) continue;
        const tx = all.find(row => row?.coverageRef === issue.ref);
        if (!tx || householdCashLocationId(tx) === BILLS_ACCOUNT_ID) return null;
        debits.push({ tx, cents: money(tx) });
      }
      const scopedProof = debits.length !== destinationUnconfirmed.length || purposeUnconfirmed.length > 0;
      if (scopedProof) {
        const fresh = (id, role) => {
          const rows = Array.isArray(packet.syncEvidence) && packet.syncEvidence.filter(row => row?.id === id);
          return rows?.length === 1 && rows[0].role === role && rows[0].syncEvidence === 'proven'
            && !rows[0].reason && !rows[0].cardLagDays;
        };
        if (packet.transactionCoverage !== 'complete' || packet.pendingCoverage !== 'complete'
          || all.some(tx => tx && (
            (tx.accountRole === 'revolving-credit' && !fresh(cardId(tx), tx.accountRole))
            || (tx.accountRole === 'household-reserve' && paymentLike(tx)
              && (definiteNotedCard(tx) || tx.cardPaymentDestination || tx.minimumCategoryDebt))
            || ((tx.isGroup || tx.isLedgerGroup || tx.parentId != null)
              && !(tx.accountRole === 'household-cash' && tx.date < cycleStart
                && transactionPendingState(tx) === 'posted' && !paymentLike(tx)
                && fresh(householdCashLocationId(tx), tx.accountRole)))))
          || debits.some(({ tx }) => {
            const payer = householdCashLocationId(tx);
            const eligible = tx.accountRole === 'household-cash' && HOUSEHOLD_CHEQUING_IDS.includes(payer)
              || tx.accountRole === 'household-reserve' && payer === DESIGNATED_RESERVE_ID;
            return !eligible || !fresh(payer, tx.accountRole) || tx.cardPaymentIdentity !== true
              || definiteNotedCard(tx) || tx.cardPaymentDestination || tx.minimumCategoryDebt
              || tx.pending !== false || !unit(tx) || tx.supersededByPostedId != null || tx.supersedesPendingId != null;
          })) return null;
      }
      for (const { tx, cents } of debits) {
        if (!cycleStart || !tx?.coverageRef || tx.id == null || tx.id === ''
          || all.filter(row => row?.coverageRef === tx.coverageRef).length !== 1
          || all.filter(row => row?.id != null && String(row.id) === String(tx.id)).length !== 1
          || (!scopedProof && ![BILLS_ACCOUNT_ID, DESIGNATED_RESERVE_ID].includes(householdCashLocationId(tx))) || !(cents > 0)
          || transactionPendingState(tx) !== 'posted' || tx.savingsPostingEvidence !== 'posted'
          || spendingCycle(plan, tx.date)?.start !== cycleStart || cardPaymentDestinationConflict(tx)
          || tx.parentId != null || tx.isGroup || tx.representedBill || tx.pendingBillCopy || tx.pendingMatchingCardPaidBill
          || tx.contradictoryEvidence || tx.pendingPostedDuplicate || tx.pendingPostedAmbiguous) return null;
        if (householdCashLocationId(tx) !== BILLS_ACCOUNT_ID) includesReserve = true;
        displayOnly.add(tx.coverageRef);
      }
      const refs = new Map();
      for (const issue of displayIssues) {
        if (issue.code === 'coverage-payment-destination-unconfirmed' && displayOnly.has(issue.ref)) continue;
        if (!refs.has(issue.ref)) refs.set(issue.ref, []);
        refs.get(issue.ref).push(issue);
      }
      if (!refs.size) {
        // A debit alone excludes no card and cannot authorize a display plan.
        if (scopedProof && !purposeUnconfirmed.length)
          pendingCreditDisplay = { cardId: null, start: cycleStart, isolated: false };
        return null;
      }
      if (scopedProof && refs.size !== 1) return null;
      if (cycleStart) {
        // Every unresolved credit must be a distinct dated row on a known
        // card. A single unscoped issue prevents any peer exception.
        const affected = new Set();
        for (const [ref, problems] of refs) {
          const rows = all.filter(row => row?.coverageRef === ref);
          const tx = rows[0], id = tx && cardId(tx);
          if (!(problems.length === 1 && problems[0].code === 'coverage-payment-or-credit-purpose-unconfirmed'
            && rows.length === 1 && id && tx.accountRole === 'revolving-credit'
            && tx.id != null && tx.id !== '' && all.filter(t => String(t?.id) === String(tx.id)).length === 1
            && (purposeUnconfirmed.length
              ? purposeUnconfirmed.length === 1 && purposeUnconfirmed[0].tx === tx && tx.pending === false
                && transactionPendingState(tx) === 'posted' && tx.savingsPostingEvidence === 'posted'
              : tx.pending === true && transactionPendingState(tx) === 'pending')
            && unit(tx) && money(tx) < 0
            && spendingCycle(plan, tx.date)?.start === cycleStart && tx.parentId == null && !tx.isGroup
            && !tx.isLedgerGroup && !tx.contradictoryEvidence && !tx.pendingPostedDuplicate && !tx.pendingPostedAmbiguous
            && tx.supersededByPostedId == null && tx.supersedesPendingId == null)) {
            affected.clear();
            break;
          }
          affected.add(id);
        }
        if (scopedProof) {
          // The excluded card stays held. Never enter the isolated-credit
          // projection or the replacement fallback with these issues.
          if (affected.size) pendingCreditDisplay = { cardId: [...affected][0], start: cycleStart, isolated: false };
          return null;
        }
        if (affected.size && (refs.size > 1 || fundingHold)) {
          // Display only. Neither reserves nor cash use these peer observations.
          pendingCreditPeers = { excluded: [...affected], start: cycleStart };
        } else if (affected.size) {
          const [id] = affected, [ref] = refs.keys();
          pendingCreditDisplay = { cardId: id, start: cycleStart,
            isolated: !destinationUnconfirmed.length && !all.some(other => other && other.coverageRef !== ref
              && cardId(other) === id && other.date >= cycleStart && other.date <= asOf) };
        }
      }
      if (fundingHold || includesReserve) return null;
      const nativeGroups = [], pairRows = [];
      for (const [ref, codeRows] of refs) {
        if (codeRows.length === 1 && codeRows[0].code === 'coverage-replacement-ambiguous') {
          pairRows.push(byRef.get(ref));
          continue;
        }
        const txs = all.filter(tx => tx?.coverageRef === ref);
        const proof = nativePurchaseScope(ref, txs, codeRows);
        if (!proof) return null;
        nativeGroups.push({ ...proof, txs });
      }
      const cohort = pairRows.concat(nativeGroups.flatMap(group => group.txs));
      if (nativeGroups.length && (cohort.some(tx => !tx || all.filter(row => row && String(row.id) === String(tx.id)).length !== 1)
        || all.some(row => row && !cohort.includes(row) && (row.nativeCardReplacementCount != null
          || row.pendingPostedDuplicate === true || row.pendingPostedAmbiguous === true || row.contradictoryEvidence === true)))) return null;
      const ceiling = nativeGroups.reduce((cents, group) => cents + group.extraCents, savingsCents(knownReserve));
      if (nativeGroups.length && (!Number.isSafeInteger(ceiling) || savingsCents(billsBalance, true) < ceiling)) return null;
      const cards = nativeGroups.map(group => group.scope);
      const nativeCardIds = new Set(cards.map(card => card.cardId));
      if (nativeCardIds.size !== cards.length) return null;
      const pairs = new Map();
      for (const tx of pairRows) {
        const id = tx && cardId(tx);
        if (typeof id !== 'string' || !id || nativeCardIds.has(id)) return null;
        if (!pairs.has(id)) pairs.set(id, []);
        pairs.get(id).push(tx);
      }
      for (const [cardId, txs] of pairs) {
        if (txs.length !== 2 || !boundedPurchaseTwin(txs,
          txs.map(tx => ledger.find(row => row.ref === tx.coverageRef)), false, cohort)) return null;
        const tx = txs.find(row => row.pending === false);
        const cls = classifyCurrentPeriodTransaction(tx, plan, { packet });
        cards.push({ cardId, budgetRow: cls.atlasRow, periodStart: spendingCycle(plan, tx.date).start });
      }
      return cards;
    })();
    // One basis per kind of unconfirmed row; more than one kind is the
    // combined basis.
    const estimateKinds = [[[...destinationUnconfirmed, ...returnUnconfirmed], CARD_DESTINATION_ESTIMATE_BASIS],
      [purposeUnconfirmed, CARD_CREDIT_PURPOSE_ESTIMATE_BASIS], [sourceUnconfirmed, CARD_PAYMENT_SOURCE_ESTIMATE_BASIS]]
      .filter(([rows]) => rows.length > 0).map(([, basis]) => basis);
    const destinationEstimate = !issues.length && estimateKinds.length > 0;
    // A different unconfirmed movement can add To-confirm detail, never
    // authorize proposals the note-only evidence could not support alone.
    const noteEstimate = billsNoteOnlyPeriods.size > 0 && !issues.length && !verifiedShortfall && !boundedTwin;
    // Amendment 3.1-2: today's Bills balance is cash status only. It changes nothing a finished period paid or bought.
    const backingOnly = issues.length > 0 && issues.every(row => row.code === 'coverage-bills-backing-unconfirmed');
    const estimateBasis = !destinationEstimate ? null
      : estimateKinds.length === 1 ? estimateKinds[0] : CARD_ROWS_ESTIMATE_BASIS;
    // Opening carry can fall inside a cycle. Only a corresponding visible
    // category row replaces its fallback, never a date boundary, equal amount
    // or mere presence in the provider packet. Forecast owns both selections.
    const activeCycle = spendingCycle(plan, asOf);
    const categoryCoverage = activeCycle ? actualsCoverageState(asOf, activeCycle.start,
      Object.assign({}, opts, { currentPeriodActuals: packet })) : null;
    const categoryReady = categoryCoverage && ['precise', 'posted-only'].includes(categoryCoverage.remainingClaim);
    const visibleRefs = new Set(categoryReady
      ? householdBudgetSupportingRows(plan, packet, activeCycle.start, asOf, opts)
        .filter(({ tx, amount }) => amount > 0 && isRevolvingCardAccount(tx)).map(({ tx }) => tx.coverageRef)
      : []);
    const carryBoundary = activeCycle?.start || origin;
    const carryCards = new Map();
    for (const row of ledger) {
      const openingCarry = row.audit.some(entry => entry.kind === 'confirmed-opening');
      if (!(row.remaining > 0) || visibleRefs.has(row.ref)
        || !(openingCarry || row.date < carryBoundary)) continue;
      let group = carryCards.get(row.accountId);
      if (!group) {
        group = { accountLabel: row.accountLabel, purchaseCount: 0,
          earliestDate: row.date, latestDate: row.date, remaining: 0, purchases: [] };
        carryCards.set(row.accountId, group);
      }
      group.purchaseCount += 1;
      group.latestDate = row.date;
      group.remaining = (savingsCents(group.remaining) + savingsCents(row.remaining)) / 100;
      group.purchases.push({ date: row.date, categoryLabel: row.categoryLabel, remaining: row.remaining });
    }
    const carryRows = Array.from(carryCards.values());
    // Carried purchases on a card that has its own unconfirmed activity are not published as a sum.
    const earlierPeriods = issues.length || Array.from(carryCards.keys()).some(id => cardIssues.has(id)) ? { status: 'unconfirmed', remaining: null, cards: [] }
      : carryRows.length ? { status: 'ready',
        remaining: carryRows.reduce((sum,row) => sum + savingsCents(row.remaining), 0) / 100,
        cards: carryRows } : null;
    // Publish local presentation keys, never provider or owner-supplied
    // transaction references. Pair verification above uses the original identities.
    const publishedPurchases = ledger.map(({ ref, accountId, audit, ...row }, index) => ({
      ...row, id: 'coverage-purchase-' + (index + 1),
      ...(boundedTwin && twinRefs.includes(ref) ? { replacementUnresolved: true } : {}),
      audit: audit.map(({ ref, id, ...entry }) => entry),
    }));
    const publishedPayments = payments.map((payment, index) => {
      const { id, purchases, ...row } = payment;
      const published = withCoverageCard({ ...row, id: 'coverage-payment-' + (index + 1),
        purchases: purchases.map(({ ref, ...purchase }) => purchase),
      }, coverageRowCards.get(payment));
      if (minimumPurchaseOffsets.has(payment)) minimumPurchaseOffsets.set(published, minimumPurchaseOffsets.get(payment));
      return published;
    });
    // Unassigned debits from different funding pools can produce
    // different Bills-funded excess. Never choose the better allocation.
    const activeDebits = destinationUnconfirmed.filter(leg => activeCycle
      && leg.tx.date >= activeCycle.start && leg.tx.date <= asOf);
    const competingFunding = activeDebits.some(leg => householdCashLocationId(leg.tx) === BILLS_ACCOUNT_ID)
      && activeDebits.some(leg => householdCashLocationId(leg.tx) !== BILLS_ACCOUNT_ID
        && (householdCashLocationId(leg.tx) === DESIGNATED_RESERVE_ID || leg.tx.accountRole === 'household-reserve'));
    // SEAM1 (Amendment 3.1-1, pp. 16-18): the cards an unresolved row actually touches. A row on a
    // card touches that card only; a household debit of unknown destination touches no card's own
    // figures (it is counted once, unassigned, in combined Credit); Bills backing changes only cash
    // status (Amendment 3.1-2). Anything whose scope cannot be read stays a shared hold (null).
    // `spending` marks a card whose own unresolved row can change its purchases' category spend.
    // SEAM1-r6: the issue codes that can change a card purchase's amount or category (the only ones that hold its spending).
    const SPENDING_HOLD_CODES = new Set(['coverage-identity-ambiguous', 'coverage-currency-or-amount-unconfirmed',
      'coverage-replacement-ambiguous', 'coverage-pending-status-unconfirmed', 'coverage-pending-before-opening-unconfirmed',
      'coverage-purchase-purpose-unconfirmed', 'coverage-refund-unconfirmed']);
    const holdAffectedCards = (() => {
      const all = Array.isArray(packet.transactions) ? packet.transactions : [];
      const cards = new Map();
      const entry = id => {
        if (!cards.has(id)) cards.set(id, { spending: false, pairOnly: true, periods: new Set() });
        return cards.get(id);
      };
      const touch = (tx, spending, pairOnly = false) => {
        const id = tx && tx.accountRole === 'revolving-credit' ? cardId(tx) : null;
        if (typeof id !== 'string' || !id) return false;
        const row = entry(id);
        if (spending === true) row.spending = true;
        if (!pairOnly) row.pairOnly = false;
        // An undated row reaches every period of its card.
        row.periods.add(savingsDate(tx.date) ? spendingCycle(plan, tx.date)?.start || null : null);
        return true;
      };
      // Estimate-only legs hold nothing by themselves; when a non-cash issue withholds they were
      // raised as issues above and are read from the issue rows below.
      for (const [id, record] of cardIssues) {
        if (typeof id !== 'string' || !id) return null;
        // Unexpected activity on a pay-down card leaves its purchases' amounts and categories known:
        // the card is held, its category spend is not (a credit of unknown purpose is read below).
        const row = entry(id);
        row.pairOnly = false;
        for (const start of record?.periods || [null]) row.periods.add(start ?? null);
      }
      for (const [id, starts] of pairDoubts) for (const start of starts) entry(id).periods.add(start);
      // SEAM1-r6 (Manual p.3 principle 1; Amendment 3.1-1; owner rule 2026-11-18): a posted card credit of unknown purpose is
      // counted as neither a payment nor a refund (every purchase stays reserved) and is listed To confirm; it dashes only its
      // own card's own pair (forecast-card-period.js #1723) and holds no card.
      const postedPurposeRefs = new Set(purposeUnconfirmed.map(leg => leg.tx.coverageRef));
      for (const row of issues) {
        if (row.code === 'coverage-bills-backing-unconfirmed') continue;
        if (row.code === 'coverage-payment-or-credit-purpose-unconfirmed' && row.ref && postedPurposeRefs.has(row.ref)) continue;
        if (!row.ref) return null;
        const rows = all.filter(tx => tx?.coverageRef === row.ref);
        if (!rows.length) return null;
        if (rows.every(tx => tx.accountRole === 'revolving-credit')) {
          // SEAM1-r3 fix 1 (Amendment 3.1-1; Manual p.25): a pairing ambiguity on a card receipt never changes what
          // was spent, so it never holds the card's spending (or the Budget); it holds that card's own pair only.
          // SEAM1-r6 (Manual p.3 principle 1; Amendment 3.1-1): a card's SPENDING is held only for an issue that can change
          // a purchase's amount or category; every other issue stays on its own row (the card's own pair and deduction).
          const pairOnly = row.code === 'coverage-payment-pair-ambiguous';
          const spending = !pairOnly && SPENDING_HOLD_CODES.has(row.code);
          if (!rows.every(tx => touch(tx, spending, pairOnly))) return null;
          continue;
        }
        if (row.code === 'coverage-payment-destination-unconfirmed'
          && rows.every(tx => ['household-cash', 'household-reserve'].includes(tx.accountRole) && money(tx) > 0)) continue;
        return null;
      }
      // periods: the pay-period starts the unresolved rows fall in (null: undated, so every period).
      return Array.from(cards, ([cardId, row]) => ({ cardId, spending: row.spending, ...(row.pairOnly ? { pairOnly: true } : {}),
        periods: Array.from(row.periods).sort((a, b) => String(a).localeCompare(String(b))) }))
        .sort((a, b) => a.cardId.localeCompare(b.cardId));
    })();
    // SEAM1 (Amendment 3.1-3): a posted household debit the ledger reads as a card payment, with no
    // confirmed card, in the active pay period. One fact whatever account paid it: Credit counts it
    // once, unassigned; Surplus that could depend on its destination is withheld.
    const unassignedRefs = new Set([...destinationUnconfirmed.map(leg => leg.tx.coverageRef),
      ...issues.filter(row => row.code === 'coverage-payment-destination-unconfirmed' && row.ref).map(row => row.ref)]);
    // A debit whose payee, category or note name two different cards is a payment nobody can name either. The leg walk above
    // skips one filed in a card's own minimum category, so it is read from the paying-side rule Credit lists it by.
    const namesTwoCards = tx => tx.isGroup !== true && tx.cardMinimumOwned !== true && !skipSplitParent(tx, packet)
      && payingSidePayment(tx)?.reason === 'card-payment-destination-conflict';
    const unassignedPaymentPeriod = activeCycle
      && (Array.isArray(packet.transactions) ? packet.transactions : []).some(tx => tx
        && (unassignedRefs.has(tx.coverageRef) || namesTwoCards(tx))
        && ['household-cash', 'household-reserve'].includes(tx.accountRole) && money(tx) > 0
        && tx.pending === false && tx.date >= activeCycle.start && tx.date <= asOf) ? activeCycle.start : null;
    const holdScope = issues.length || cardIssues.size;
    const publication = { status: issues.length ? 'unavailable' : 'ready', asOf,
      ...(returnUnconfirmed.length ? { unidentifiedReturn: true } : {}),
      source: 'Forecast.visaPaymentReconciliation', currency: 'cad', fundingAccountId: 'chequing-a',
      reason: !issues.length ? null : aggregate
        ? 'Confirm the card-coverage opening, transaction units, and the account and direction of each card payment before using available cash.'
        : 'Confirm the card-coverage opening, transaction units and explicit purchase/payment links before using available cash.',
      ...(unresolvedArrears.size ? { unresolvedArrears: [...unresolvedArrears.values()] } : {}),
      ...(aggregate ? { rule: CARD_COVERAGE_AGGREGATE_RULE, periods: aggregatePeriods,
        payDownBeyondMinimum: [...payDownBeyond, ...cashNotBack].map(source => {
          const { cents, ...row } = source, shown = { ...row, amount: cents / 100 };
          if (everydayExcessRefs.has(source)) everydayExcessRefs.set(shown, everydayExcessRefs.get(source));
          return shown;
        }),
        ...(guessedDays.length ? { guessedDays } : {}),
        ...(payDownPaid.length ? { payDownPaid: payDownPaid.map(({ cents, ...row }) => ({ ...row, amount: cents / 100 })) } : {}),
        ...(returnedAway.length ? { returnedAway: returnedAway.map(({ cents, ...row }) => ({ ...row, amount: cents / 100 })) } : {}),
        ...(olderMet.length ? { olderMetMinimum: olderMet.map(({ cents, ...row }) => ({ ...row, amount: cents / 100 })) } : {}),
        ...(payDownEarly.length ? { payDownEarlyMinimum: payDownEarly.map(({ cents, ...row }) => ({ ...row, amount: cents / 100,
          // Counted before the issuer read that minimum, or its statement day is unknown: it settles nothing of it (3.8).
          ...(row.date >= (cardMinimumPaidFrom(plan, debtRows, row.account, row.due) || '~') ? {} : { settlesNothing: true }) })) } : {}),
        minimumCoverage: minimumCoverage.map(({ paymentRefs, paymentIndexes, ...row }) => ({ ...row,
          paymentIds: paymentIndexes.filter(index => index != null).map(index => 'coverage-payment-' + (index + 1)) })) } : {}),
      // The cards whose own activity is To confirm (see cardIssue): the coverage stays ready for every other card. `periods` are
      // the pay-period starts the unexpected rows fall in (null: undated); `carried` is true when the card also has a purchase
      // carried unresolved from an earlier period. They are a record only: nothing here releases a hold.
      ...(cardIssues.size ? { unconfirmedCards: Array.from(cardIssues, ([id, entry]) => ({ cardId: id, codes: Array.from(entry.codes),
        periods: Array.from(entry.periods).sort((a, b) => String(a).localeCompare(String(b))), carried: carryCards.has(id) })) } : {}),
      reservedCash: issues.length ? null : knownReserve, knownObservedReserve: knownReserve,
      // Dale's direction (lead dispatch 2026-11-18): the payment is applied to
      // no card, so every figure built on this coverage is an ESTIMATE (it
      // can only understate the money left). Each payment is one To-confirm row.
      ...(verifiedShortfall ? { trust: 'estimated', estimateBasis: CARD_BILLS_SHORTFALL_ESTIMATE_BASIS,
        estimateReason: CARD_BILLS_SHORTFALL_ESTIMATE_REASON } : {}),
      // The twin's own basis wins over a shortfall beside it: both hold every proposal.
      ...(boundedTwin ? { trust: 'estimated', estimateBasis: CARD_PURCHASE_TWIN_ESTIMATE_BASIS,
        estimateReason: CARD_PURCHASE_TWIN_ESTIMATE_REASON } : {}),
      // The new first-proof entry counts now, but it is not an observed issuer movement.
      ...(noteEstimate
        ? { trust: 'estimated', estimateBasis: CARD_BILLS_NOTE_ESTIMATE_BASIS,
          estimateReason: CARD_STRICT_ESTIMATE_REASONS[CARD_BILLS_NOTE_ESTIMATE_BASIS] } : {}),
      ...(destinationEstimate && !noteEstimate
        ? { trust: 'estimated', estimateBasis, estimateReason: CARD_ESTIMATE_REASONS[estimateBasis] } : {}),
      // #2250 / #2005: on the unconfirmed-only path the page says nothing extra: the estimate tag stays internal,
      // so no To-confirm rows (and so no heading or notice) are published.
      ...(destinationEstimate && !unconfirmedShortfall || backingOnly && estimateKinds.length ? { toConfirm: [...destinationUnconfirmed.map(leg => coverageRowFor({ basis: CARD_DESTINATION_ESTIMATE_BASIS,
          question: cardPaymentDestinationConflict(leg.tx)
            ? 'To confirm: which card did this pay? Its payee, category and note don\'t agree on one card.'
            : 'To confirm: which card did this pay?',
          ...(cardPaymentDestinationConflict(leg.tx) ? { diagnostic: 'card-payment-destination-conflict' } : {}),
          date: leg.tx.date, amount: leg.cents / 100,
          fromAccount: householdCashLocationId(leg.tx) || leg.tx.atlasAccountId || null }, leg.tx)),
        ...purposeUnconfirmed.map(leg => withCoverageCard({ basis: CARD_CREDIT_PURPOSE_ESTIMATE_BASIS,
          question: 'To confirm: was this card credit a payment or a refund?',
          date: leg.tx.date, amount: leg.cents / 100, onCard: label(leg.account) }, leg.account)),
        ...sourceUnconfirmed.map(leg => ({ basis: CARD_PAYMENT_SOURCE_ESTIMATE_BASIS,
          question: 'To confirm: where did this card payment come from?',
          date: leg.tx.date, amount: leg.cents / 100, onCard: label(leg.account) }))] } : {}),
      purchases: publishedPurchases, active: publishedPurchases.filter(row => row.remaining > 0),
      earlierPeriods,
      // A single same-card purchase twin that stays withheld because today's balance reading does not back it
      // (#1846). It names the card; the trajectory reads it with the card's carried pending.
      ...(twinShape && !boundedTwin ? { purchaseTwinHeld: { cardId: cardId(twinTxs[0]) } } : {}),
      ...(refreshHoldCards ? { refreshHoldCards } : {}),
      ...(pendingCreditDisplay ? { pendingCreditDisplay } : {}),
      ...(pendingCreditPeers ? { pendingCreditPeers } : {}),
      ...(competingFunding ? { competingPaymentPeriod: activeCycle.start } : {}),
      ...(holdScope || pairDoubts.size ? { holdAffectedCards } : {}),
      ...(unassignedPaymentPeriod ? { unassignedPaymentPeriod } : {}),
      // SEAM1-r3 fix 3 (walk line 4; Manual pp. 8, 17): a pending uncategorized card purchase counts once, right away, in
      // the card's spent and what is still owing; it holds no card, so no pendingUnsortedCards hold list is published.
      payments: publishedPayments, issues: issues.map(({ code }) => ({ code })),
      carryForward: aggregate ? 'period-shortfall-carries-until-later-payments-or-refunds'
        : 'uncovered-purchases-carry-until-confirmed-coverage-or-refund' };
    // Each twin copy keeps its withheld marker: neither is shown as a purchase still to cover.
    const twinCopy = row => boundedTwin && twinRefs.includes(row.ref);
    const annotate = (row, held) => [row.ref, {
      status: held || twinCopy(row) || cardIssues.has(row.accountId) ? 'unconfirmed' : row.remaining > 0 ? 'awaiting-coverage' : 'resolved',
      // A row on a card with its own unconfirmed activity is listed To confirm but is still held in full as owed (the cautious side),
      // so the Bills close that reads it keeps publishing.
      remaining: held || twinCopy(row) ? null : row.remaining,
      accountLabel: row.accountLabel,
      ...(aggregate ? { savingsFunded: held || twinCopy(row) || cardIssues.has(row.accountId) ? null : (savingsFundedByRef.get(row.ref) || 0) / 100 } : {}),
    }];
    const annotations = new Map(ledger.map(row => annotate(row, issues.length > 0)));
    if (backingOnly) {
      const { toConfirm } = publication;
      delete publication.toConfirm;
      const ended = activeCycle && spendingCycle(plan, addDays(activeCycle.start, -1));
      // A payment whose note names an older statement leaves its period as it was: waiting.
      if (ended && !(packet.transactions || []).some(tx => tx?.cardMinimumOlderStatement === true && tx.date >= ended.start && tx.date <= ended.end))
        finishedCoverages.set(publication, { start: ended.start, read: { status: 'ready', issues: [], ...(toConfirm ? { toConfirm } : {}),
          annotations: new Map(ledger.filter(row => row.date >= ended.start && row.date <= ended.end).map(row => annotate(row, false))) } });
    }
    // A payment that a reversal cut (wholly or partly) is not a receipt (Codex P1, #1316).
    const noteReceipts = notedCreditPairs.filter(pair => !reversedPairs.has(pair)
      && !returnedAfter(pair.card.account, pair.cash.tx.date).length)
      .map(pair => ({ debitRef: pair.cash.tx.coverageRef, card: pair.card.account }));
    if (!purposeUnconfirmed.length && !destinationUnconfirmed.length && !minimumMovementHolds.has(null)) {
      for (const group of minimumGroups) {
        // An issuer return is already counted against the group itself (returnCount): on its own it does not hide the group.
        const held = cardIssues.get(group.card)?.codes;
        if ((held && !(held.size === 1 && held.has('coverage-payment-reversal-unresolved'))) || minimumMovementHolds.has(group.card)
            || sourceUnconfirmed.some(leg => !leg.account || leg.account === group.card)) continue;
        // A missing payer on another issuer card cannot compete with the
        // debits already named to this card. Only ignore the issue on
        // that exact receipt, never a conflicting or unassigned cash leg.
        const supported = issues.every(problem => ['coverage-payment-pair-ambiguous', 'coverage-opening-not-pay-period-start'].includes(problem.code)
          || (problem.code === 'coverage-payment-source-unconfirmed' && problem.ref
            && sourceUnconfirmed.some(leg => leg.tx.coverageRef === problem.ref))
          || (['coverage-purchase-purpose-unconfirmed', 'coverage-payment-reversal-unconfirmed'].includes(problem.code)
            && issuerReturns.some(tx => tx.coverageRef && tx.coverageRef === problem.ref)));
        if (supported) opts.onMinimumGroup(group);
      }
    }
    if (independentPlan && !principalDay && !cardIssues.size && !pendingPaymentLeg && !pendingUnsortedCards.size
        && !purposeUnconfirmed.length && !destinationUnconfirmed.length && !sourceUnconfirmed.length
        && !minimumMovementHolds.size && issues.length === independentPlan.receipts.size
        && issues.every(i => i.code === 'coverage-payment-pair-ambiguous' && independentPlan.receipts.has(i.ref))
        && new Set(issues.map(i => i.ref)).size === issues.length) {
      const { account, start, purchased, paidIn } = independentPlan;
      independentCardPlans.set(publication, { account, start, purchased, paidIn });
    }
    // A payday observation can still contain unresolved movements from
    // the preceding cycle. Keep evidence dates local to their own cycle.
    const affected = new Set();
    for (const issue of issues) {
      const tx = byRef.get(issue.ref);
      // An unresolved pending copy can change the period's actual
      // spending. Only hold its own close, never a later cycle's.
      const pendingCopy = issue.code === 'coverage-replacement-ambiguous'
        && tx?.pendingPostedDuplicate === true && tx.pending === true
        && cardId(tx) && money(tx) > 0 && !paymentLike(tx);
      if (!pendingCopy && issue.code !== 'coverage-payment-or-credit-purpose-unconfirmed'
          && issue.code !== 'coverage-payment-destination-unconfirmed') continue;
      const date = tx?.date;
      const start = date && spendingCycle(plan, date)?.start;
      if (start) affected.add(start);
    }
    // A pending credit can settle while the two payment destinations
    // remain unknown. Apply the same funding conflict test to a closed
    // cycle, without allowing today's debits to contaminate yesterday.
    const pools = new Map();
    for (const leg of destinationUnconfirmed) {
      const start = spendingCycle(plan, leg.tx.date)?.start;
      if (!start || start === activeCycle?.start) continue;
      const account = householdCashLocationId(leg.tx);
      if (account !== BILLS_ACCOUNT_ID && account !== DESIGNATED_RESERVE_ID
          && leg.tx.accountRole !== 'household-reserve') continue;
      if (!pools.has(start)) pools.set(start, new Set());
      pools.get(start).add(account === BILLS_ACCOUNT_ID ? 'bills' : 'reserve');
      if (pools.get(start).size === 2) affected.add(start);
    }
    if (affected.size) heldClosePeriods.set(publication, affected);
    if (pendingCreditDisplay || pendingCreditPeers) pendingDisplayDebits.set(publication,
      new Set(destinationUnconfirmed.map(leg => leg.tx.coverageRef)));
    if (principalDay) lastUnbudgetedPrincipal.set(publication, principalDay);
    if (!paymentLinks) {
      const knownClosePurchases = issues.some(issue => issue.code === 'coverage-minimum-amount-unknown')
        ? new Map(ledger.filter(row => !twinCopy(row) && !cardIssues.has(row.accountId))
          .map(row => [row.ref, { remaining: row.remaining }])) : null;
      return { publication, annotations, householdVisibleRefs: visibleRefs, notedCreditPairs: noteReceipts,
        closeDebits, knownClosePurchases, ...(derivedPolicy ? { coveragePolicy: derivedPolicy } : {}) };
    }
    // Diagnostic identity is independent of the allocator's iteration order.
    // Inspect all explicitly confirmed declarations, including rejected ones:
    // the first accepted claimant cannot prove a multiply claimed movement.
    const declaredRefs = new Map(), declaredIds = new Map(), purchaseClaims = new Map();
    const declaredReversals = Array.isArray(explicit?.reversals) ? explicit.reversals : [];
    const claim = (groups, key, amount, ref) => {
      if (!groups.has(key)) groups.set(key, { total: 0, invalid: false, refs: new Set() });
      const group = groups.get(key), cents = savingsCents(amount);
      if (cents == null || !Number.isSafeInteger(group.total + cents)) group.invalid = true;
      else group.total += cents;
      if (typeof ref === 'string' && ref) group.refs.add(ref);
    };
    const countLegs = refs => {
      for (const ref of new Set(refs.filter(ref => typeof ref === 'string' && ref))) {
        declaredRefs.set(ref, (declaredRefs.get(ref) || 0) + 1);
      }
    };
    for (const record of Array.isArray(records) ? records : []) {
      if (record?.id) declaredIds.set(record.id, (declaredIds.get(record.id) || 0) + 1);
      if (record?.confirmed !== true) continue;
      countLegs([record.debitRef, record.creditRef]);
      for (const part of Array.isArray(record.allocations) ? record.allocations : []) {
        claim(purchaseClaims, part?.purchaseRef, part?.amount, record.creditRef);
      }
    }
    for (const record of declaredReversals) if (record?.confirmed === true) countLegs([record.cardDebitRef, record.cashCreditRef]);
    const ambiguousRefs = new Set(Array.from(declaredRefs).filter(([, count]) => count > 1).map(([ref]) => ref));
    for (const [id, count] of declaredIds) if (count > 1) conflictingPaymentIds.add(id);
    const diagnosticConflicts = new Map();
    const conflict = (refs, reason) => {
      for (const ref of refs) if (ref && !diagnosticConflicts.has(ref)) diagnosticConflicts.set(ref, reason);
    };
    for (const record of Array.isArray(records) ? records : []) {
      if (record?.confirmed === true && (ambiguousRefs.has(record.debitRef)
        || ambiguousRefs.has(record.creditRef) || conflictingPaymentIds.has(record.id))) {
        conflict([record.creditRef], 'coverage-identity-ambiguous');
      }
    }
    for (const record of declaredReversals) if (record?.confirmed === true
      && (ambiguousRefs.has(record.cardDebitRef) || ambiguousRefs.has(record.cashCreditRef))) {
      conflict([record.cardDebitRef], 'coverage-identity-ambiguous');
    }
    for (const [ref, group] of purchaseClaims) {
      const purchase = purchases.get(ref);
      const amount = purchase && savingsCents(purchase.amount);
      const openingCovered = purchase?.audit.find(row => row.kind === 'confirmed-opening')?.amount || 0;
      const initial = savingsCents(openingCovered);
      // Declared payment claims share the bound with refunds that actually
      // applied: the cohort total must fit beside opening cover and the
      // purchase's refunded cents, not the gross amount alone. Reversals
      // that actually applied against accepted payments net out of the
      // declared total; unqualified reversal declarations change nothing.
      const refunded = purchase && savingsCents(purchase.refunded);
      let appliedReversed = 0;
      for (const payment of accepted.values()) appliedReversed += payment.reversed.get(ref) || 0;
      if (group.invalid || amount == null || initial == null || refunded == null
        || group.total - appliedReversed > amount - initial - refunded) {
        conflict(group.refs, 'coverage-allocation-conflict');
      }
    }
    if (publication.status !== 'ready') {
      issuerMinimumsByPeriod.clear();
      // A credit whose purpose is unknown takes nothing from a posted Savings payment that names its card.
      if (issues.some(row => row.code !== 'coverage-payment-or-credit-purpose-unconfirmed')) outsideMinimums.clear();
      // An unavailable allocation cannot fall back to gross cash: part
      // of it is known to belong to another statement (#2439).
      for (const key of laterMinimumPeriods) issuerMinimumsByPeriod.set(key, null);
    }
    const unconfirmed = reason => ({ status: 'unreconciled', kind: 'payment', reason,
      backfill: null, cardPayment: null, otherPurpose: null, purchases: [] });
    for (const [ref, link] of paymentLinks) {
      const row = publishedPayments[link.index];
      const problem = issues.find(issue => issue.ref && link.refs.includes(issue.ref));
      const ambiguous = link.refs.some(ref => ambiguousRefs.has(ref))
        || conflictingPaymentIds.has(payments[link.index].id);
      const declaredConflict = diagnosticConflicts.get(ref);
      paymentAllocations.set(ref, problem || ambiguous || declaredConflict
        ? unconfirmed(declaredConflict || (ambiguous ? 'coverage-identity-ambiguous' : problem.code)) : {
        status: row.status, kind: 'payment', reason: row.reason || null,
        backfill: row.backfill, cardPayment: row.cardPayment,
        otherPurpose: ['prior-debt', 'required-payment', 'other'].includes(row.otherPurpose) ? row.otherPurpose : null,
        purchases: row.purchases });
    }
    // These are validity bounds on explicit claims, not another allocation.
    // The existing accepted parent's original split supplies each bound; a
    // rejected sibling cannot leave an order-dependent first claimant certain.
    const reversalClaims = new Map();
    for (const record of declaredReversals) {
      if (record?.confirmed !== true) continue;
      if (!reversalClaims.has(record.paymentId)) reversalClaims.set(record.paymentId, { purchases: new Map(), other: new Map() });
      const group = reversalClaims.get(record.paymentId);
      for (const part of Array.isArray(record.allocations) ? record.allocations : []) {
        claim(group.purchases, part?.purchaseRef, part?.amount, record.cardDebitRef);
      }
      claim(group.other, 'other', record.otherAmount, record.cardDebitRef);
    }
    for (const [id, group] of reversalClaims) {
      const parent = accepted.get(id);
      if (paymentAllocations.get(parent?.diagnosticCreditRef)?.status !== 'reconciled') continue;
      for (const [ref, claims] of group.purchases) {
        const capacity = parent.split.get(ref);
        if (claims.invalid || capacity == null || claims.total > capacity) conflict(claims.refs, 'coverage-reversal-allocation-conflict');
      }
      const other = group.other.get('other');
      if (other.invalid || other.total > parent.other) conflict(other.refs, 'coverage-reversal-allocation-conflict');
    }
    for (const [ref, { refs, parentRef, ...row }] of reversalLinks) {
      const problem = issues.find(issue => issue.ref && refs.includes(issue.ref));
      const parent = paymentAllocations.get(parentRef);
      const declaredConflict = diagnosticConflicts.get(ref);
      paymentAllocations.set(ref, problem || declaredConflict || parent?.status !== 'reconciled'
        ? { ...unconfirmed(declaredConflict || problem?.code || 'coverage-reversal-unconfirmed'), kind: 'reversal' } : row);
    }
    // An unqualified declared reversal may still be an observed card movement.
    // Show that missing proof without calling its cash counterpart confirmed.
    for (const row of declaredReversals) {
      if (row?.cardDebitRef && (!paymentAllocations.has(row.cardDebitRef) || conflictingReversalRefs.has(row.cardDebitRef)
        || diagnosticConflicts.has(row.cardDebitRef))) {
        paymentAllocations.set(row.cardDebitRef, { ...unconfirmed(diagnosticConflicts.get(row.cardDebitRef)
          || 'coverage-reversal-unconfirmed'), kind: 'reversal' });
      }
    }
    // The cash legs of the payments the reconciler ACCEPTED (status reconciled): the one proof that a household cash
    // debit is a card payment counted on the card side. A declared record that was rejected, or whose card credit is
    // missing, pending or on another account, is not in this set. The cash returned by an accepted explicit payment reversal
    // (its parent payment reconciled and no conflict) is the other side of the same movement and joins it, so a payment and its
    // full reversal each count once and cancel. An aggregate-period reversal is never accepted here (see aggregateReversalCashRefs).
    const acceptedCashRefs = new Set();
    // Private join for the card-period proof. Never put these references on
    // the published allocation, which also feeds display and diagnostics.
    const payerRefs = new Map();
    paymentAllocations.payerRefFor = ref => payerRefs.get(ref);
    const minimumPartsByPayer = new Map();
    paymentAllocations.minimumPartsFor = ref => minimumPartsByPayer.get(ref);
    const savingsMinimumPartsByPayer=new Map();
    paymentAllocations.savingsMinimumPartsFor=ref=>savingsMinimumPartsByPayer.get(ref);
    // The already accepted payer's exact purchase parts, kept private just
    // like its minimum parts. Weekly paid a prior purchase even where the
    // matcher does not assign a minimum to that payment.
    const purchasePartsByPayer=new Map();
    paymentAllocations.purchasePartsFor=ref=>purchasePartsByPayer.get(ref);

    paymentAllocations.olderGoalDueFor = (card,start) => olderGoalDues.get(card + "@" + start) || 0;
    for (const [ref, link] of paymentLinks) {
      if (paymentAllocations.get(ref)?.status === 'reconciled' && typeof link.refs[0] === 'string') {
        acceptedCashRefs.add(link.refs[0]);
        if (link.refs[0] !== ref) payerRefs.set(ref, link.refs[0]);
        const row = publishedPayments[link.index], raw=payments[link.index];
        if(link.refs[0]!==ref&&link.savingsMinimumParts?.length&&!savingsMinimumPartsByPayer.has(link.refs[0]))
          savingsMinimumPartsByPayer.set(link.refs[0],link.savingsMinimumParts);
        if(link.refs[0]!==ref&&raw?.purchases?.length&&!purchasePartsByPayer.has(link.refs[0]))
          purchasePartsByPayer.set(link.refs[0],raw.purchases.filter(part=>typeof part.ref==='string'&&savingsCents(part.amount)>0)
            .map(part=>({ref:part.ref,date:part.date,cents:savingsCents(part.amount)})));
        if (link.refs[0] !== ref && Array.isArray(row.minimumOccurrences) && (row.minimumOccurrences.length || link.minimumExcluded) && !minimumPartsByPayer.has(link.refs[0])) {
          // An empty allocation is explicit only when the matcher ruled out
          // minimum settlement; it is distinct from a missing proof.
          minimumPartsByPayer.set(link.refs[0], row.minimumOccurrences);
        }
      }
    }
    // A payment and the cash its issuer return gave back are one card movement each, and cancel.
    for (const ref of paymentAllocations.returned?.refs || []) acceptedCashRefs.add(ref);
    for (const [ref, link] of reversalLinks) {
      if (paymentAllocations.get(ref)?.status === 'reconciled' && typeof link.refs[1] === 'string') {
        acceptedCashRefs.add(link.refs[1]);
        if (link.refs[1] !== ref) payerRefs.set(ref, link.refs[1]);
      }
    }
    const purchaseRepaymentCarry = new Map();
    for (const [account, proof] of repaymentCarryCandidates || []) {
      // Use the exact accepted one-to-one posted pairs already checked above. A single named
      // payer-side leg may count in its own publication, but it is not a receipt here (Rule 17).
      const settled = (pairs, from, through, current = false) => {
        let gross = 0, minimum = 0, purchases = 0;
        for (const pair of pairs || []) {
          const debit = pair.cash.tx, credit = pair.card.tx;
          const allocation = paymentAllocations.get(credit.coverageRef);
          if (debit === credit || pair.scheduled !== 0 || debit.pending !== false || credit.pending !== false
            || debit.savingsPostingEvidence !== 'posted' || credit.savingsPostingEvidence !== 'posted'
            || debit.date < from || debit.date > through || credit.date < from || credit.date > through
            || allocation?.status !== 'reconciled') return null;
          gross += pair.card.cents;
          if (!Number.isSafeInteger(gross)) return null;
          if (current) {
            // Rule 17 (#2141): only this reconciler's allocation to a minimum with the
            // debit's confirmed card note can retire a carry. A matched backfill is not
            // that allocation. It may still cover this period's own purchases, once.
            minimum += pair.confirmedMinimumCents;
            const before = purchases;
            for (const row of allocation.purchases) {
              if (row.date < from || row.date > through) continue;
              const cents = savingsCents(row.amount);
              if (cents === null) return null;
              purchases += cents;
            }
            minimum += Math.max(0, Math.min(pair.instead || 0, pair.card.cents - pair.confirmedMinimumCents - (purchases - before)));
            if (!Number.isSafeInteger(minimum + purchases) || minimum + purchases > gross) return null;
          }
        }
        return { gross, minimum, purchases };
      };
      const unresolved = (from, to) => {
        const inPeriod = leg => leg.tx.date >= from && leg.tx.date <= to;
        return destinationUnconfirmed.some(inPeriod)
          || [...purposeUnconfirmed, ...sourceUnconfirmed].some(leg => leg.account === account && inPeriod(leg));
      };
      const previousEnd = addDays(proof.start, -1);
      const paid = settled(proof.priorPairs, proof.previousStart, previousEnd);
      const priorKnown = publication.status === 'ready' && !cardIssues.has(account) && !proof.priorAmbiguous
        && !unresolved(proof.previousStart, previousEnd) && Number.isSafeInteger(proof.purchased) && paid !== null;
      const carry = priorKnown ? Math.max(0, proof.purchased - paid.gross) : null;
      if (carry === 0) continue;
      const incumbentMinimum = proof.carriedMinimum || 0;
      // This lane covers the additional purchase remainder, not the existing carried minimum.
      if (carry !== null && carry <= incumbentMinimum) continue;
      const qualified = carry !== null && !proof.issuerStatement
        && Number.isSafeInteger(proof.coveredByPriorReserve) && proof.coveredByPriorReserve >= carry;
      const currentPaid = proof.activeRefundOrReversal || unresolved(proof.start, asOf)
        ? null : settled(proof.activePairs, proof.start, asOf, true);
      purchaseRepaymentCarry.set(account, { start: proof.start, cents: qualified ? carry : null,
        minimumOverlap: incumbentMinimum, settledCents: currentPaid?.minimum ?? null,
        currentPurchaseSettledCents: currentPaid?.purchases ?? null });
    }
    return { publication, annotations, paymentAllocations, purchaseRepaymentCarry, acceptedRefunds, payerEvidence: payerReading,
      householdVisibleRefs: visibleRefs, acceptedCashRefs, aggregateReversalCashRefs,
      notedCreditPairs: noteReceipts, ...(derivedPolicy ? { coveragePolicy: derivedPolicy } : {}) };
  }

  reconcileCardPurchases.coverageRowCard = row => coverageRowCards.get(row);
  // For the period that JUST ENDED, begun on `start`: the coverage as it reads once today's Bills balance is left out. Any other issue still
  // withholds it, and an older period reads the coverage as it is: extra card payments are proven for the one that just ended only.
  reconcileCardPurchases.coverageRowCard.finishedCoverage = (coverage, start) => {
    const kept = finishedCoverages.get(coverage);
    return kept && kept.start === start ? { ...coverage, ...kept.read } : coverage;
  };
  reconcileCardPurchases.minimumPurchaseOffsets = row => minimumPurchaseOffsets.get(row);
  reconcileCardPurchases.independentCardPlan = coverage => independentCardPlans.get(coverage);
  reconcileCardPurchases.closeCardHold = (coverage, start) => heldClosePeriods.get(coverage)?.has(start) === true;
  reconcileCardPurchases.unresolvedDisplayDebit = (coverage, tx) =>
    pendingDisplayDebits.get(coverage)?.has(tx.coverageRef) === true;
  reconcileCardPurchases.lastUnbudgetedPrincipal = coverage => lastUnbudgetedPrincipal.get(coverage);
  reconcileCardPurchases.everydayExcessRef = row => everydayExcessRefs.get(row);
  reconcileCardPurchases.clonePublication = (source, coverageRowTransactions) => {
    const copy = structuredClone(source);
    if (heldClosePeriods.has(source)) heldClosePeriods.set(copy, heldClosePeriods.get(source));
    if (finishedCoverages.has(source)) finishedCoverages.set(copy, finishedCoverages.get(source));
    if (pendingDisplayDebits.has(source)) pendingDisplayDebits.set(copy, pendingDisplayDebits.get(source));
    if (independentCardPlans.has(source)) independentCardPlans.set(copy, independentCardPlans.get(source));
    if (lastUnbudgetedPrincipal.has(source)) lastUnbudgetedPrincipal.set(copy, lastUnbudgetedPrincipal.get(source));
    for (const [i, row] of (source.payDownBeyondMinimum || []).entries()) {
      if (everydayExcessRefs.has(row)) everydayExcessRefs.set(copy.payDownBeyondMinimum[i], everydayExcessRefs.get(row));
    }
    for (const key of ['payments', 'toConfirm']) {
      for (const [i, row] of (source[key] || []).entries()) {
        withCoverageCard(copy[key][i], coverageRowCards.get(row));
        if (minimumPurchaseOffsets.has(row)) minimumPurchaseOffsets.set(copy[key][i], minimumPurchaseOffsets.get(row));
        if (key === 'toConfirm' && coverageRowTransactions.has(row)) {
          coverageRowTransactions.set(copy.toConfirm[i], coverageRowTransactions.get(row));
        }
      }
    }
    return copy;
  };
  reconcileCardPurchases.payerEvidence = payerEvidence;
  reconcileCardPurchases.cardMinimumPaidFrom = cardMinimumPaidFrom;
  reconcileCardPurchases.cardStatementDateForDue = cardStatementDateForDue;
  reconcileCardPurchases.payDownCardInterest = payDownCardInterest;
  return reconcileCardPurchases;
});
