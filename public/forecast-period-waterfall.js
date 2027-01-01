'use strict';
/* Forecast's pay-period waterfall (A3 step 6d): the calendar pay-period waterfalls, the Household budget rows, the planned
   period close publication, the default and past period views, the historical bill row seal and the budget period funding
   publication. Moved from public/forecast.js and public/forecast-recommend.js unchanged; every body is byte-identical. Forecast
   supplies the helpers they use through its registry; four helpers owned by the later-loading recommend module are looked up
   on first call. */
(function (root, factory) {
  factory.publicExports = [];
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') module.exports = factory;
  else root.ForecastPeriodWaterfall = factory;
})(typeof window !== 'undefined' ? window : globalThis, function createForecastPeriodWaterfall(lookup) {
  const {
  BILLS_ACCOUNT_ID, openingMayHoldSameDayCash, paydayPairs, CALENDAR_PERIOD_BUDGET_IDS, CARD_CLOSE_REASONS, CARD_MATCH_UNKNOWN_TEXT, CardMinimumContract, CardPeriodMovement, DALE_PAYROLL_REGIME_FROM,
  DEFAULT_VIEW_BUDGET_LABELS, FUTURE_OTHER_SPEND_LABEL, HOUSEHOLD_CHEQUING_IDS, paydayTransferSurplus, unidentifiedPaymentCents, payDownUnidentifiedCents, LUNCH_MONEY_BUDGET_CARRIED,
  OTHER_SPENDING_ID, OTHER_SPEND_ID, SHOPPING_ROW_ID, actualsCoverageState, addDays, applyFutureTimelineDaleIncome,
  applyHistoricalObservedAmount, attachCardMatchingChain, attachPaydayCarryover, bigPurchasesGlance,
  billAssignedAmount, billBelongsOnPaydayWaterfall, billInPeriodAssignedLoad, billNeedsDate,
  billOccurrenceRequirementUnknown, billOffPaydayWaterfall, billPricedPerOccurrence, billRowsAmountUnknown,
  billsAccountPeriodBalance, incomeDepositAccountId, budgetAllowanceDays, budgetTargetNeverSet, budgetRowRemaining, budgetSavingsCashSeed, calendarBillSections,
  calendarIncomeContribution, calendarIncomeSections, calendarOccurrenceRepresented, calendarPeriodPurchases,
  independentCardPlan, minimumPurchaseOffsets, unresolvedDisplayDebit, cardCoverageAnnotation, cardCoverageHolderFor, cardCoverageState, cardCoverageTrust, cardEstimateCause, coverageRowCard,
  cardMatchEstimateEligible, cardMatchPeriodRemaining, cardMatchQualification, cardMinimumState,
  cardMinimumUnreadableNames, cardReserveShortfallDisclosure, cardStrictEstimateBasis, cardTargetBeyondMinimum,
  cashWalkDate, classifyCurrentPeriodTransaction, commitmentCashDate, commitmentFlexibility,
  commitmentSettledBy, completeCashAtMorning, completedPayPeriodWindows, composeBalanceAfterDeductionsTerms,
  confidenceOrEstimated, confirmedHouseholdAmount, coverageListedOnce, coveringSpan, currentPeriodActualsPacket, 
  debtPriority, declaredBuffer, declaredPlanAmountOk, diffDays, earlyReceiptCloseReason, earlyReceiptOpeningSeed,
  singleIdentityIncomeReceipt, earlyReceiptLegAccount, earlyReceiptLegMembership,
  earlyReceiptSeedOverlap, earlyReceiptSweptSeed, expandEvents, financialDate, finiteRecordedOpening, fundingSequence,
  futurePayPeriodOtherSpend, futureTimelineDaleDepositMaps, heldOutflowCycleSpend, heldOutflowReader, heldRemainder, householdRowSpent, repeatBillPaymentIds,
  historicalBillSettlementEvidence, historicalIncomeRowUnproven, historicalRemainingBills, historicalSettlementProven,
  historicalUnconfirmedBillsPublication, householdBudgetDigest, householdBudgetGlance, householdBudgetSupportingRows, householdCashLocationId,
  incomeAlreadyInPaydayOpening, invalidAdjustedRows, isPaydayBoundaryOpening, isPossibleReplacementPending,
  isRevolvingCardAccount, isSavingsFundedPaydayBill, isSavingsFundedPaydayBillEvent, knowledgeHorizon,
  lastUnbudgetedPrincipal, everydayExcessRef, lookbackActualsCoverageState, lunchMoneyTargetCarried, manualCardBeyondMinimumCycle, nearDueBillCandidateHeld, notReliedUponKeySet,
  occurrences, oneOffSupersedeRefused, operatingCashExplanation, operatingCashExplanationWindow, operatingEventAmount,
  operatingPayPeriodWindows, otherSpendPayPeriodTarget, otherSpendTargetUndated, otherSpendingEvidenceEligible,
  outflowDates, ownerTargetCategoryAt, ownerTargetMonthly, partlyPaidRemainderAbs, payPeriodTimelineBound,
  paydayBoundaryBillsObservation, paydayCyclePlanned, paydaySnapshotRecord, payingSidePayment, pendingHoldReleaseLeg,
  pendingPostedDuplicateIdSet, pendingUnknown, periodAssignedBillLoad, periodAssignedBillParts, periodBadTrustCardPart,
  periodBillLoadPartsByPeriod, periodCardCredit, periodCardCreditByPeriod, coreUnheldBudgetByPeriod, heldOwnerUnreadableResidualByPeriod, coreD2BillParts, coreD2BillPartsByPeriod, periodDisplayedBillAbs,
  periodPaidBillDisclosure, periodWaterfallBillLoad, periodWaterfallCombinedTrust, periodWaterfallTotalTrust,
  planCategoryTargetInvalid, planIncomeInvalidReason, planInputUnknowns, planSpendPaydayFunding,
  postedAccountMovements, probeCardCoverage, publishedCurrentBalanceAmount, publishedVisaPayments,
  qualifyHistoricalBillSettlement, readyCardReserveCents, readyCloseCardReserveCents, remainingCardMinimumHolds,
  reconTxFrom, reconcileCardPurchases, representedActualMap, representedKeySet, reserveFundingState,
  resolveDalePayrollWalk, resolvePaydayPeriodOpening, revolvingCardsGlance, roundCent, runningLeftoverFromAlloc,
  savingsCents, savingsDailyBackingContexts, savingsDate, savingsEarmarksEnabled, savingsItemCycleSpend,
  scheduledAmountState, scheduledAmountUnknowns, scheduledAmountValue, scheduledInputState, sealHistoricalIncomeRow,
  simulateModel, simulationCashFloor, skipSplitParent, spendableHouseholdCash, spendingCycle, startingCashOpeningRows,
  stackBillPartContext, stackBillPartOf, startingCashRowTrust, streamAmount, sumCategoryActuals, timelineEstimatedDaleRegime, timelinePayPeriodWindows,
  transactionPendingState, uniqueSpendingCycle, unlinkedCategoryRefund, withSavingsItemCardRow, linkedCategoryRefund,
  moneyBackShare,
  } = lookup;
  // The recommend module loads after this one and needs these functions when it loads. Each helper it owns is looked up on
  // its first call, then reused.
  const late = name => { let fn; return (...args) => (fn || (fn = lookup[name]))(...args); };
  const estimateUnconfirmedOpeningPeriod = late('estimateUnconfirmedOpeningPeriod');
  const lateMinimumReserve = late('lateMinimumReserve');
  const paydayExtraDebtAbsorbable = late('paydayExtraDebtAbsorbable');
  const unpricedCashCardMinimum = late('unpricedCashCardMinimum');
  const paydayScheduleUnavailable = late('paydayScheduleUnavailable');
  // Private handoff of the incumbent Budget walk, never a page calculation.
  const savingsClosingWalks = new WeakMap();
  // Private: the Budget rows that return an earlier period's purchase (#2624). Never published.
  const lateReturnRows = new WeakSet();
  const uncertainPayroll = row => row?.id === 'payroll'
    && row.notReliedUponReason === 'early-inbound-ambiguous' && row.actual == null;

  // Only an existing, uniquely assigned posted payroll receipt qualifies.
  // Its posting date belongs to cash. Its scheduled date owns Income.
  // #2499: with `outside` true, the same proof for a receipt on a known household location (cash or reserve role) that is NOT a chequing
  // account of the opening (Savings, whichever role it is mapped to): every other test is unchanged, so the leg is provably outside the opening's cash. No caller but the
  // close's matchedEarlyPayrollOverlap passes it.
  function qualifiedEarlyPayrollLeg(row, entry, packet, outside) {
    const day = entry?.postedOn;
    if (row.id !== 'payroll' || !savingsDate(day) || day >= row.date || entry.pending === true
        || singleIdentityIncomeReceipt(row.id, row.date, packet, day, day) !== entry) return null;
    const tx = packet.transactions.find(t => t?.id != null && String(t.id) === String(entry.transactionId));
    const account = earlyReceiptLegAccount(tx);
    const cents = savingsCents(entry.actual, true);
    if (tx.date !== day || cents == null || cents >= 0 || cents !== savingsCents(tx.amount, true)
        || tx.pending !== false || tx.savingsPostingEvidence !== 'posted'
        || (outside ? tx.accountRole !== 'household-cash' && tx.accountRole !== 'household-reserve' : tx.accountRole !== 'household-cash')
        || (outside ? !account || HOUSEHOLD_CHEQUING_IDS.includes(account) : !HOUSEHOLD_CHEQUING_IDS.includes(account)) || tx.currency !== 'cad'
        || tx.coverageCurrencyConflict === true || tx.pendingPostedAmbiguous === true
        || tx.pendingPostedDuplicate === true || tx.contradictoryEvidence === true) return null;
    return { date: day, pending: false, account, cents };
  }

  // A plan opened on payday can omit the already-posted salary from
  // representedEvents. The observer still has to prove its exact receipt.
  function payrollInPaydayOpening(plan, event, cycle, asOf, packet) {
    if (event.id !== 'payroll' || event.date !== cycle.start
        || plan.opening?.priorAsOf !== cycle.start || packet?.observationAsOf !== asOf
        || !Array.isArray(packet.representedActuals)) return false;
    const read = packet.transactionWindow;
    if (read?.complete !== true || read.hasMore !== false || read.truncated !== false
        || !savingsDate(read.startDate) || read.endDate !== asOf
        || !savingsDate(packet.coverageStart) || packet.coverageThrough !== asOf) return false;
    const entry = packet.representedActuals.find(r => r?.id === event.id && r.date === event.date);
    const leg = qualifiedEarlyPayrollLeg(event, entry, packet);
    return !!leg && leg.account === BILLS_ACCOUNT_ID && leg.date >= read.startDate && leg.date >= packet.coverageStart;
  }

  // A completed window's scheduled income occurrence takes the observer's
  // own identity-matched receipt for that exact occurrence (the
  // representedActuals the current period already reads), one to one, and
  // only when the window's posted coverage is complete. Other Income keeps
  // its own pairing. No amount-only match: an unmatched occurrence stays
  // planned, so its period's income actual stays Unknown.
  function qualifyHistoricalScheduledIncome(rows, window, opts) {
    if (!Array.isArray(rows) || !rows.length || !window || !window.start || !window.end) return rows;
    const coverage = lookbackActualsCoverageState(window.start, window.end, opts);
    if (coverage.remainingClaim !== 'precise') return rows;
    const packet = currentPeriodActualsPacket(opts);
    // The lookback selector tolerates an absent coverage start; a received
    // promotion needs bounded evidence for the whole completed window, the
    // same standard budgetPeriodProgress applies to the income aggregate.
    if (!packet || !savingsDate(packet.coverageStart) || !savingsDate(packet.coverageThrough)
      || packet.coverageStart > window.start || packet.coverageThrough < window.end) return rows;
    return rows.map(row => {
      if (!row || row.otherIncome === true || row.incomeClass === 'other' || !row.id || !row.date) return row;
      if (row.actual != null && isFinite(Number(row.actual))) return row;
      if (row.notReliedUpon === true || row.status === 'unresolved') return row;
      if (row.date < window.start || row.date > window.end) return row;
      let entry = singleIdentityIncomeReceipt(row.id, row.date, packet, window.start, window.end);
      if (!entry && row.id === 'payroll' && row.date === window.start && Array.isArray(packet.representedActuals)) {
        // The first day's salary may have posted before the period.
        // Require coverage of the receipt itself as well as the period.
        const early = packet.representedActuals.find(item => item?.id === row.id && item.date === row.date);
        const read = packet.transactionWindow;
        if (read?.complete === true && read.hasMore === false && read.truncated === false
            && savingsDate(read.startDate) && savingsDate(read.endDate) && savingsDate(packet.observationAsOf)
            && read.endDate <= packet.observationAsOf && read.endDate >= window.end
            && early?.postedOn >= read.startDate && early.postedOn >= packet.coverageStart
            && qualifiedEarlyPayrollLeg(row, early, packet)) entry = early;
      }
      if (!entry) return row;
      return Object.assign({}, row, { actual: roundCent(entry.actual),
        ...(row.settlement === 'relied-upon' ? { settlement: 'represented' } : {}),
        historicalReceipt: 'identity-matched' });
    });
  }

  // #2479. Once the observer links a payroll receipt to its scheduled
  // occurrence, it no longer appears among the held early legs. Its actual
  // posting day still decides whether the cash seed already includes it.
  // Keep the link private to the close, leaving the calendar row unchanged.
  function matchedEarlyPayrollOverlap(row, seed, packet) {
    if (row?.id !== 'payroll' || (row.settlement !== 'represented' && row.settlement !== 'relied-upon')
        || !Array.isArray(packet?.representedActuals)) return null;
    const entries = packet.representedActuals.filter(r => r && r.id === row.id && r.date === row.date);
    const txs = Array.isArray(packet.transactions) ? packet.transactions : [];
    const early = entries.find(r => (r.postedOn && r.postedOn < row.date)
      || (r.transactionId != null && txs.some(tx => tx?.id != null && String(tx.id) === String(r.transactionId)
        && tx.date < row.date)));
    const unknown = { inside: 0, unproven: true };
    // A broken assignment is not the same as a salary with no receipt.
    // If still unverified, it may already be inside the opening.
    if (row.settlement === 'relied-upon' && entries.length) return unknown;
    if (!early) return null;
    // #2499: a unique, posted receipt on a known non-chequing household account is provably outside the opening's cash
    // (earlyReceiptLegMembership: 'outside'), so the occurrence is added in full as on time; any unproven receipt still withholds.
    const leg = qualifiedEarlyPayrollLeg(row, early, packet) || qualifiedEarlyPayrollLeg(row, early, packet, true);
    if (!leg || leg.cents !== savingsCents(row.actual, true)) return unknown;
    const membership = earlyReceiptLegMembership(leg, seed);
    return { inside: membership === 'inside' ? -leg.cents / 100 : 0, unproven: membership === 'unproven' };
  }

  // Backing checks for pending card purchases that no longer enter Budget Spent.
  const budgetGroupFundingChecks = new WeakMap();
  // #2460 (Dot's FINISH, #2307 7614239630): a native group credit the group proof already calls unmatched, whose category is blank,
  // unknown or uncategorized, is disclosed once in the same unmatched detail. The caller has already required a posted refund row with
  // the group proof's same-account, same-currency evidence; only the category test differs from a named-category refund (the charge
  // twin has no category of its own), so no category is guessed, nothing is counted as a refund or income, and no spend, reserve or
  // total reads it.
  function uncategorisedGroupCredit(tx, plan, opts) {
    const amt = Number(tx && tx.amount);
    if (!isFinite(amt) || !(amt < 0)) return false;
    const asCharge = classifyCurrentPeriodTransaction(Object.assign({}, tx, { amount: -amt }), plan, opts);
    return !!asCharge && asCharge.reason === 'no-category' && asCharge.categoryId === 'uncategorised';
  }

  function calendarHouseholdBudget(plan, asOf, start, end, role, opts, exactCardAnswer) {
    opts = opts || {};
    const lookback = role === 'lookback';
    // Missing/malformed Seaspan must not invent a payday window or assign
    // transactions. Keep the payday-cycle planned reserve fail-closed.
    // Lookback uses the completed window's own cycle, not today's.
    const unresolvedCycle = opts.unresolvedCycle === true;
    const cycle = unresolvedCycle
      ? null
      : (opts.cycle || spendingCycle(plan, lookback ? start
        : (role === 'future' && start ? start : asOf)));
    const cycleResolved = !!(cycle && cycle.start);
    const useActuals = (role === 'active' || lookback) && cycleResolved;
    const coverageAsOf = role === 'active' ? opts.paydayViewAsOf || asOf : asOf;
    const coverageOrigin = cycle && cycle.start && asOf && cycle.start <= asOf
      ? cycle.start : asOf;
    // C1: the active window opts in to localised drops. A drop is localised
    // only to a category this printer emits as its own row for this window
    // (a calendar budget id with a payday target); a drop in any other
    // category, even a named one, keeps the global withhold, exactly as
    // without the opt-in, so no total can go precise around it.
    const planCategories = new Map(((plan && plan.budget && plan.budget.categories) || [])
      .filter(cat => cat && cat.id).map(cat => [cat.id, cat]));
    const printedCategoryIds = new Set(cycle && cycle.start ? CALENDAR_PERIOD_BUDGET_IDS.filter(id => {
      const cat = ownerTargetCategoryAt(planCategories.get(id), cycle.start);
      return !!cat && (cat.ledgerTargetUnavailable || budgetTargetNeverSet(planCategories.get(id)) || paydayCyclePlanned(cat, cycle.start, plan) != null);
    }) : []);
    let coverage = useActuals
      ? (lookback
        ? lookbackActualsCoverageState(cycle.start, cycle.end, opts)
        : actualsCoverageState(coverageAsOf, coverageOrigin, Object.assign({}, opts, { localizedDrops: true })))
      : { remainingClaim: 'unavailable' };
    if (coverage.droppedCategoryRows && coverage.droppedCategoryRows.some(row => row.categoryId !== OTHER_SPENDING_ID && !printedCategoryIds.has(row.categoryId))) {
      coverage = actualsCoverageState(coverageAsOf, coverageOrigin, opts);
    }
    const actualsReady = useActuals && (coverage.remainingClaim === 'precise'
      || coverage.remainingClaim === 'posted-only');
    const windowStart = cycle && cycle.start;
    const through = lookback
      ? (cycle && cycle.end)
      : (cycle && cycle.end && asOf && asOf < cycle.end ? asOf : (cycle && cycle.end));
    // C1: categories with a dropped row inside this window are Unknown.
    const withheldCategories = new Set(actualsReady ? (coverage.droppedCategoryRows || [])
      .filter(row => windowStart && row.date >= windowStart && (!through || row.date <= through))
      .map(row => row.categoryId) : []);
    const scopedCategories = new Set(opts.scopedCardCategories || []);
    const omittedDisplayCategories = new Set();
    for (const id of scopedCategories) withheldCategories.add(id);
    // A shared payment-destination hold changes no independently qualified
    // purchase or refund. Keep its planning hold separate from Spent.
    const paymentDestinationOnly = opts.sharedCardRefresh && opts.sharedCardPaymentDestinationOnly === true;

    // A pending row that only looks like a posted one (same date, account,
    // amount and merchant) stays listed with a possible-duplicate warning.
    // A distinct authorization can contribute to estimated spending.
    const possibleDuplicateCategories = new Set();
    const unresolvedCashReplacementCategories = new Set();
    // The plan itself is unchanged, so its trust stays as published.
    const possibleDuplicateTrust = { trust: 'estimated', plannedTrust: 'calculated', estimateReason: 'possible-duplicate' };
    const packet = currentPeriodActualsPacket(opts);
    if (opts.sharedCardRefresh && windowStart && through) {
      for (const tx of packet?.transactions || []) {
        if (!tx?.date || !isRevolvingCardAccount(tx) || tx.date < windowStart || tx.date > through) continue;
        const cls = classifyCurrentPeriodTransaction(tx, plan, { packet });
        for (const id of [otherSpendingEvidenceEligible(cls) ? OTHER_SPENDING_ID : cls.atlasRow, cls.alsoListedIn]) {
          if (id) {
            scopedCategories.add(id);
            if (!paymentDestinationOnly) withheldCategories.add(id);
          }
        }
      }
    }
    const pendingEstimateIds = new Set();
    const duplicateIds = pendingPostedDuplicateIdSet(packet, pendingEstimateIds);
    // Resolve coverage against the complete ledger, before selecting a category
    // or cycle. Older/ambiguous liabilities still govern the trust of each row.
    const sameCardAnswer=exactCardAnswer&&exactCardAnswer.plan===plan&&exactCardAnswer.asOf===asOf&&exactCardAnswer.packet===packet
      &&exactCardAnswer.debts===opts.debts&&exactCardAnswer.observedCash===opts.observedCash&&exactCardAnswer.cardLiveOverlay===opts.cardLiveOverlay;
    const cardCoverage = useActuals && packet
      ? sameCardAnswer ? exactCardAnswer.answer : reconcileCardPurchases(packet.transactions, { plan, asOf, packet, debts: opts.debts, observedCash: opts?.observedCash, cardLiveOverlay: opts?.cardLiveOverlay }) : null;
    // The period that just ended reads its purchases as the ledger left them, whatever Bills holds today (Amendment 3.1-2).
    const finished = lookback && cardCoverage ? coverageRowCard.finishedCoverage(cardCoverage.publication, windowStart) : null;
    const reconById = new Map();
    const groupsToConfirmByRow = new Map();
    const pendingGroupCardsByRow = new Map();
    const recordBudgetGroupToConfirm = (parent, cls, tx, unposted) => {
      const category = otherSpendingEvidenceEligible(cls) ? OTHER_SPENDING_ID : cls.atlasRow || cls.categoryId;
      for (const rowId of [category, cls.alsoListedIn]) {
        if (!rowId) continue;
        if (!groupsToConfirmByRow.has(rowId)) groupsToConfirmByRow.set(rowId, new Map());
        groupsToConfirmByRow.get(rowId).set(parent.id, { date: parent.date });
      }
      if (category && unposted && tx.pending === true && tx.amount > 0 && isRevolvingCardAccount(tx)) {
        if (!pendingGroupCardsByRow.has(category)) pendingGroupCardsByRow.set(category, []);
        pendingGroupCardsByRow.get(category).push({ id: tx.id, date: tx.date });
      }
    };
    const confirmationRecon = [];
    // New Lunch Money categories (OD-091): the packet names each discovered category by an Atlas reference. A purchase
    // that would reach Other spending is filed once: under the dedicated row its owner-approved mapping names, else in
    // Other, where the category is also listed by name (detail only: a name and an amount, never a second deduction).
    const discovery = packet && packet.categoryDiscovery && packet.categoryDiscovery.status === 'read'
      ? packet.categoryDiscovery : null;
    const managedRows = new Map(((discovery && discovery.rows) || []).map(row => [row.id, row]));
    const discoveredByRef = new Map(((discovery && discovery.entries) || []).map(entry => [entry.ref, entry]));
    const managedRowOf = tx => {
      const entry = tx && tx.categoryRef && discoveredByRef.get(tx.categoryRef);
      return entry && entry.row && managedRows.has(entry.row) ? entry.row : null;
    };
    const managedRecon = new Map();
    // Card charges a dedicated row holds: the Credit line already counts them where that row's hold deducts them, as it
    // does a charge held in Other spending (otherCardCharges), so mapping a category never changes the combined deduction.
    const managedCardCharges = new Map();
    const alreadyBudgeted = new Set();
    // Owner (Dale, 2026-11-30; #1760): the Shopping row lists what the ledger files under Shopping. alsoById holds, by row
    // id, the purchases that row shows in its Spent while the household counts them once, in another row.
    const shoppingRecon = [];
    const alsoById = new Map();
    const otherCardCharges = new Set();
    let confirmationSpent = 0;
    let unresolvedPayment = false;
    // N3: where coverage is lost, the posted rows the packet DOES hold are still known spending.
    // They are read only to seed an estimate (a lower bound on the true hold); they are never
    // published as measured actuals.
    const coverageLost = useActuals && !lookback && !!packet && !actualsReady;
    // A completed period whose actuals this packet cannot prove (older than the
    // fetch window, or coverage incomplete) has UNKNOWN spending, not zero. Its
    // published hold stays the incumbent placeholder, but is stamped Unavailable
    // so no surface prints it as $0.00.
    const lookbackUnproven = useActuals && lookback && !!packet && !actualsReady;
    // BUD-F3 (U-1): categories already withheld for a dropped row, snapshotted
    // before the supporting-rows loop below can add pending-replacement
    // categories to withheldCategories. A pending-replacement candidate list
    // is an upper bound only when its category has no dropped row as well.
    const droppedRowCategories = new Set(withheldCategories);
    if ((actualsReady || coverageLost) && windowStart && packet && Array.isArray(packet.transactions)) {
      for (const { tx, cls, amount: amt } of householdBudgetSupportingRows(plan, packet, windowStart, through,
        Object.assign({}, opts, { categoryRefunds: true, recordBudgetGroupToConfirm: role === 'active' ? recordBudgetGroupToConfirm : null }))) {
        const catId = cls.atlasRow || cls.categoryId;
        if (opts.excludedDisplayCards?.has(tx.account) && isRevolvingCardAccount(tx)) {
          omittedDisplayCategories.add(otherSpendingEvidenceEligible(cls)
            ? managedRowOf(tx) || OTHER_SPENDING_ID : catId);
          if (cls.alsoListedIn) omittedDisplayCategories.add(cls.alsoListedIn);
          continue;
        }
        alreadyBudgeted.add(tx);
        if (opts.sharedCardRefresh && isRevolvingCardAccount(tx)) {
          // Use the actual printed destination too (e.g. a category without
          // a target, or a linked refund, can land in Other spending).
          for (const id of [otherSpendingEvidenceEligible(cls) ? OTHER_SPENDING_ID : catId, cls.alsoListedIn]) {
            if (id) {
              scopedCategories.add(id);
              if (!paymentDestinationOnly) withheldCategories.add(id);
            }
          }
        }
        if (tx.accountRole === 'household-cash' && tx.cashPurchaseReplacement === 'unresolved') {
          const rowId = otherSpendingEvidenceEligible(cls) ? managedRowOf(tx) || OTHER_SPENDING_ID : catId;
          if (rowId) {
            withheldCategories.add(rowId);
            unresolvedCashReplacementCategories.add(rowId);
          }
        }
        const isDuplicate = tx.id != null && duplicateIds.has(String(tx.id));
        const pendingAmountEstimated = actualsReady && !withheldCategories.has(catId)
          && tx.id != null && pendingEstimateIds.has(String(tx.id));
        // A grouped refund counts only its matched part (#1706): whichever row it lands in, its amount here is that part, not the whole row.
        const capped = amt < 0 && Number(tx.amount) !== amt ? { ...tx, amount: amt } : tx;
        const row = reconTxFrom(capped, cls, { pendingPostedDuplicate: isDuplicate,
          pendingAmountEstimated,
          cardPurchaseCoverage: amt > 0 && isRevolvingCardAccount(tx)
            ? cardCoverageAnnotation(tx, finished?.annotations ? finished : cardCoverage) : null });
        if (cls.lateReturn === true) lateReturnRows.add(row);
        // Both facts count (Dale, 2026-11-30; #1760): the category decides the row, and an owner tag also counts the
        // purchase toward that person's allowance. The household counts it once (in the row that carries the plan,
        // else the allowance); the other row shows it in its Spent, listed apart and published as spentCountedElsewhere.
        if (cls.alsoListedIn) {
          if (!alsoById.has(cls.alsoListedIn)) alsoById.set(cls.alsoListedIn, []);
          alsoById.get(cls.alsoListedIn).push(Object.assign({}, row, { countedIn: catId,
            countedInLabel: DEFAULT_VIEW_BUDGET_LABELS[catId] || catId }));
          if (isDuplicate && row.pending === true) possibleDuplicateCategories.add(cls.alsoListedIn);
        }
        if (catId === SHOPPING_ROW_ID) {
          shoppingRecon.push(row);
          if (isDuplicate && row.pending === true) possibleDuplicateCategories.add(catId);
          continue;
        }
        if (otherSpendingEvidenceEligible(cls)) {
          if (opts.budgetPayerEvidence?.cardDebits.has(tx)) continue;
          if (opts.displayDebitCoverage && unresolvedDisplayDebit(opts.displayDebitCoverage, tx)) {
            unresolvedPayment = true;
            continue;
          }
          const counted = row.pendingAmountEstimated ? row.amount : confirmedHouseholdAmount(capped, duplicateIds);
          const managedId = managedRowOf(tx);
          if (managedId) {
            if (!managedRecon.has(managedId)) managedRecon.set(managedId, []);
            managedRecon.get(managedId).push(row);
            if (counted > 0 && tx.accountRole === 'revolving-credit') managedCardCharges.set(tx, managedId);
            if (isDuplicate && row.pending === true) possibleDuplicateCategories.add(managedId);
            continue;
          }
          confirmationRecon.push(row);
          confirmationSpent = roundCent(confirmationSpent + counted);
          if (counted > 0 && tx.accountRole === 'revolving-credit') otherCardCharges.add(tx);
          continue;
        }
        if (catId && CALENDAR_PERIOD_BUDGET_IDS.indexOf(catId) >= 0) {
          if (!reconById.has(catId)) reconById.set(catId, []);
          reconById.get(catId).push(row);
          if (isDuplicate && row.pending === true) possibleDuplicateCategories.add(catId);
        }
      }
    }
    // A row that shows a purchase another row counts carries that row's doubt: where the counting row is withheld (an
    // unresolved pending/posted replacement, a dropped row) or its Spent is a possible duplicate, this row's Spent is too,
    // never promoted to an exact figure for the same purchase (#1760).
    for (const [alsoId, list] of alsoById) {
      for (const r of list) {
        if (withheldCategories.has(r.countedIn)) {
          withheldCategories.add(alsoId);
          if (scopedCategories.has(r.countedIn)) scopedCategories.add(alsoId);
          if (unresolvedCashReplacementCategories.has(r.countedIn)) unresolvedCashReplacementCategories.add(alsoId);
        }
        if (possibleDuplicateCategories.has(r.countedIn)) possibleDuplicateCategories.add(alsoId);
      }
    }
    // Savings audit (PR 1): debits paid from the Savings account in this
    // window. Shown on the Budget as spending, marked paid from Savings;
    // never part of any category, Other spending, or the hold below.
    const savingsPaidRows = [];
    if ((actualsReady || coverageLost) && windowStart && packet && Array.isArray(packet.transactions)) {
      const classifyOpts = Object.assign({}, opts, { packet, currentPeriodActuals: packet });
      for (const tx of packet.transactions) {
        if (!tx || !tx.date || tx.date < windowStart || (through && tx.date > through)
          || skipSplitParent(tx, packet)) continue;
        const amount = Number(tx.amount);
        if (!isFinite(amount) || amount === 0) continue;
        const cls = classifyCurrentPeriodTransaction(tx, plan, classifyOpts);
        if (cls.kind !== 'savings-paid') continue;
        const isDuplicate = tx.id != null && duplicateIds.has(String(tx.id));
        savingsPaidRows.push(reconTxFrom(tx, cls, { pendingPostedDuplicate: isDuplicate }));
      }
    }
    // D6 partitions the incumbent held term once. Only posted, qualified,
    // still-unassigned cash leaves the term and enters the same Other reserve
    // as the rest of Other spending. Pending and ambiguous rows stay held.
    const heldCash = actualsReady || coverageLost ? heldOutflowCycleSpend(plan, asOf, opts, cycle)
      : { cents: 0, count: 0 };
    // CORE1-r4 R43 (TL item 2): the held term is Unavailable (card-minimum owner unreadable); the Surplus still counts its posted cash once.
    const ownerUnreadableResidualCents = heldCash === null && (actualsReady || coverageLost)
      ? heldOutflowCycleSpend(plan, asOf, opts, cycle, true)?.unexplainedPostedCashCents ?? null : null;
    const movedCash = heldCash?.unassignedPosted || new Map();
    let movedCents = 0;
    for (const [tx, { cents, cls }] of movedCash) {
      movedCents += cents;
      if (alreadyBudgeted.has(tx)) continue;
      if (opts.displayDebitCoverage && unresolvedDisplayDebit(opts.displayDebitCoverage, tx)) {
        unresolvedPayment = true;
        continue;
      }
      const row = reconTxFrom(tx, { ...cls, atlasRow: OTHER_SPENDING_ID });
      row.reclassifiedCashDebit = true;
      row.amount = cents / 100;
      row.displayedPayee = tx.unassignedCashAtm === true ? 'ATM Cash Withdrawal' : 'Unassigned cash debit';
      confirmationRecon.push(row);
      confirmationSpent = roundCent(confirmationSpent + row.amount);
    }
    const heldSpend = heldCash && { cents: heldCash.cents - movedCents, count: heldCash.count - movedCash.size,
      unexplainedPostedCashCents: heldCash.unexplainedPostedCashCents || 0, unexplainedPosted: heldCash.unexplainedPosted || [] };
    const heldOutflowRows = [];
    if ((actualsReady || coverageLost) && windowStart && packet && Array.isArray(packet.transactions)) {
      const heldOf = heldOutflowReader(plan, packet, opts, through);
      for (const tx of packet.transactions) {
        if (!tx || !tx.date || tx.date < windowStart || (through && tx.date > through)
          || skipSplitParent(tx, packet) || (tx.accountRole !== 'household-cash' && tx.keptBackLinePayment !== true)
          || movedCash.has(tx) || isPossibleReplacementPending(tx, duplicateIds)
          || opts.budgetPayerEvidence?.cardDebits?.has(tx)) continue;
        const amount = Number(tx.amount);
        if (!isFinite(amount) || !(amount > 0)) continue;
        const cls = heldOf(tx);
        if (cls.kind !== 'held-outflow') continue;
        const row = reconTxFrom(tx, cls);
        row.amount = cls.heldAmount ?? row.amount;
        heldOutflowRows.push(row);
      }
    }
    // LEDGER A item 3: posted refunds the ledger does not link to a purchase.
    // Display only: never in a category, Other spending, the hold or any total.
    const unlinkedRefundRows = [];
    if (actualsReady && windowStart && packet && Array.isArray(packet.transactions)) {
      const classifyOpts = Object.assign({}, opts, { packet, currentPeriodActuals: packet });
      for (const tx of packet.transactions) {
        if (!tx || !tx.date || tx.date < windowStart || (through && tx.date > through)
          || skipSplitParent(tx, packet) || transactionPendingState(tx) !== 'posted') continue;
        const amount = Number(tx.amount);
        if (!isFinite(amount) || !(amount < 0)) continue;
        const cls = classifyCurrentPeriodTransaction(tx, plan, classifyOpts);
        if (cls.kind !== 'refund') continue;
        // The part of a credit that came back (moneyBackReading) is not listed again; the rest lists on its own.
        const share = moneyBackShare(tx, packet, plan, opts, windowStart, through);
        if (share && share.matched > 0) {
          if (share.excess > 0) {
            unlinkedRefundRows.push(reconTxFrom({ ...tx, amount: -share.excess }, { kind: 'refund', reason: 'refund-unlinked', includeReason: 'refund-unlinked' }));
          }
          continue;
        }
        const unmatchedOf = share?.parent && (linkedCategoryRefund(tx, cls, plan, classifyOpts) || uncategorisedGroupCredit(tx, plan, classifyOpts));
        if (!unmatchedOf && !unlinkedCategoryRefund(tx, cls, plan, classifyOpts)) continue;
        // The unproved parent net is unmatched, without the source
        // descriptions of a qualified category credit.
        const unmatchedRow = share?.parent === tx ? {
          ...tx, categoryLabel: undefined, bankDescription: undefined, displayedPayee: undefined,
          originalMerchant: undefined, displayedNote: undefined, refundName: undefined,
        } : tx;
        unlinkedRefundRows.push(reconTxFrom(unmatchedRow, { kind: 'refund', reason: 'refund-unlinked', includeReason: 'refund-unlinked' }));
      }
    }
    // G3a: an identified refund row is negative and nets, signed, within its
    // category and window.
    const spentFromRecon = list => roundCent((list || []).reduce((s, r) => {
      if (r && r.pendingPostedDuplicate === true && r.pending === true && r.pendingAmountEstimated !== true) return s;
      return s + (Number(r && r.amount) || 0);
    }, 0));
    const byId = new Map();
    for (const cat of (plan && plan.budget && plan.budget.categories) || []) {
      if (cat && cat.id) byId.set(cat.id, cat);
    }
    // A row's Spent shows every purchase it counts (both facts, #1760). spentCountedElsewhere is the part of that Spent
    // the household counts once in another row: every household total reads Spent less this, and the row's own hold,
    // remaining and overspend are worked from what it counts itself (the `spent` passed in).
    const alsoSpentFields = (ownSpent, also, ready) => {
      if (!ready || !also.length) return {};
      const alsoSpent = spentFromRecon(also);
      return { ...(ownSpent != null ? { spent: roundCent(ownSpent + alsoSpent), spentCountedElsewhere: alsoSpent } : {}),
        alsoCounted: also };
    };
    const items = [];
    let carriedBudgetRows = false;
    // A declared target that is not a real amount (text, blank, negative) has
    // no quantity. Its category row is printed with every amount unknown and
    // the household hold is stamped unavailable below; it never reads as a
    // $0 target (audit finding 17).
    // #962 C4: a declared Other payday target that cannot be applied (no
    // real effective date, or not a real amount) prints its row with the
    // plan amounts unknown and withholds the total, as above.
    const otherCat = byId.get(OTHER_SPEND_ID);
    const otherWithheldReason = otherCat && otherCat.plannedPayday != null
      ? (!declaredPlanAmountOk(otherCat.plannedPayday) ? 'target-invalid'
        : otherSpendTargetUndated(otherCat) ? 'target-undated' : null) : null;
    const targetsInvalid = Array.from(byId.values()).some(planCategoryTargetInvalid)
      || otherWithheldReason != null;
    for (const id of CALENDAR_PERIOD_BUDGET_IDS) {
      if (planCategoryTargetInvalid(byId.get(id))) {
        items.push({
          id,
          label: DEFAULT_VIEW_BUDGET_LABELS[id] || byId.get(id).ownerLine || byId.get(id).label,
          monthly: null, plannedWeekly: null, plannedPayday: null, planned: null,
          spent: null, remaining: null, overspend: null, hold: null,
          projected: role === 'future', withheldReason: 'target-invalid',
          recon: [], pendingRecon: [],
        });
        continue;
      }
      const ownCat = ownerTargetCategoryAt(byId.get(id), windowStart);
      if (!ownCat) continue;
      // SEAM1-r2 D5: a target never set from any source reads as an unavailable ledger target (its row stays,
      // planned is unknown, and only totals that include it are withheld).
      const neverSet = budgetTargetNeverSet(byId.get(id));
      const cat = neverSet ? Object.assign({}, ownCat, { ledgerTargetUnavailable: true }) : ownCat;
      const planned = cat.ledgerTargetUnavailable ? null : paydayCyclePlanned(cat, windowStart, plan);
      if (planned == null && !cat.ledgerTargetUnavailable) continue;
      // A Lunch Money budget carried forward from an earlier period is an
      // estimate, and says why (Q2).
      const budgetCarried = lunchMoneyTargetCarried(byId.get(id), windowStart);
      if (budgetCarried) carriedBudgetRows = true;
      const weekly = cat.plannedWeekly != null ? roundCent(Number(cat.plannedWeekly)) : null;
      const recon = reconById.get(id) || [];
      const also = alsoById.get(id) || [];
      // C1: a withheld category's spent is Unknown; its listed rows are a
      // lower bound only, and seed the hold as in the coverage-lost path.
      const withheld = withheldCategories.has(id);
      const spent = actualsReady && !withheld ? spentFromRecon(recon) : null;
      const knownSpent = coverageLost || withheld ? spentFromRecon(recon) : null;
      const overspend = planned == null || lookback || withheld ? null
        : (spent != null ? roundCent(Math.max(0, spent - planned)) : 0);
      // Owner 2026-09-04: a planned category reserves at least its
      // planned amount. Actuals fulfill that reserve up to plan;
      // only actuals above plan increase the payday deduction.
      // hold = max(planned, spent) = planned + overspend.
      // Do not use remaining-only (planned − spent) and do not add
      // planned + spent (that double-counts).
      // Completed lookback is disclosure, not a reserve: hold is
      // observed spent only. Unproven spent stays omitted.
      const hold = planned == null ? null : lookback
        ? (spent != null ? roundCent(spent) : 0)
        : (spent != null
          ? roundCent(Math.max(planned, spent))
          : roundCent(knownSpent != null ? Math.max(planned, knownSpent) : planned));
      // The printed Remaining is the hold's own remainder (budgetRowRemaining), so the Budget page and the
      // from-today household allowance read one rule. No spent evidence leaves the plan unspent.
      const remaining = planned == null || lookback || withheld ? null
        : (spent != null ? budgetRowRemaining({ planned, spent, hold }) : planned);
      const pendingRecon = actualsReady ? recon.filter(r => r.pending === true) : [];
      items.push({
        id,
        label: DEFAULT_VIEW_BUDGET_LABELS[id] || cat.ownerLine || cat.label,
        monthly: ownerTargetMonthly(cat, windowStart),
        plannedWeekly: weekly,
        plannedPayday: cat.plannedPayday != null ? roundCent(Number(cat.plannedPayday)) : null,
        planned,
        spent,
        remaining,
        overspend,
        hold,
        projected: role === 'future',
        // SEAM1-r2 D5: published only when it fires, so the household can see which target to set.
        ...(neverSet ? { targetMissing: true } : {}),
        ...(cat.ledgerTargetUnavailable ? { withheldReason: 'ledger-budget-unavailable' }
          : withheld ? { withheldReason: unresolvedCashReplacementCategories.has(id)
          ? 'pending-replacement-unresolved' : 'dropped-row' } : {}),
        // A carried budget keeps its plan estimated even when Spent is a
        // possible duplicate too: both amounts stay marked (spentTrust), and
        // the plan is never upgraded to calculated.
        ...(budgetCarried && spent != null && possibleDuplicateCategories.has(id)
          ? { trust: 'estimated', plannedTrust: 'estimated', spentTrust: 'estimated', estimateReason: LUNCH_MONEY_BUDGET_CARRIED }
          : budgetCarried ? { trust: 'estimated', estimateReason: LUNCH_MONEY_BUDGET_CARRIED }
          : spent != null && possibleDuplicateCategories.has(id) ? possibleDuplicateTrust : {}),
        ...alsoSpentFields(spent, also, actualsReady),
        recon: actualsReady ? recon : [],
        pendingRecon,
      });
    }
    if (shoppingRecon.length || alsoById.has(SHOPPING_ROW_ID) || groupsToConfirmByRow.has(SHOPPING_ROW_ID)) {
      const also = alsoById.get(SHOPPING_ROW_ID) || [];
      const withheld = withheldCategories.has(SHOPPING_ROW_ID);
      const spent = actualsReady && !withheld ? spentFromRecon(shoppingRecon) : null;
      const knownSpent = coverageLost || withheld ? spentFromRecon(shoppingRecon) : null;
      // No target: the whole of what is spent here is over a plan of nothing, and held (hold = max(planned, spent)).
      const hold = lookback ? (spent != null ? roundCent(spent) : 0)
        : spent != null ? roundCent(Math.max(0, spent)) : roundCent(knownSpent != null ? Math.max(0, knownSpent) : 0);
      items.push({
        id: SHOPPING_ROW_ID, label: 'Shopping', monthly: null, plannedWeekly: null, plannedPayday: null, planned: 0,
        spent,
        remaining: lookback || withheld ? null : spent != null ? budgetRowRemaining({ planned: 0, spent, hold }) : 0,
        overspend: lookback || withheld ? null : spent != null ? roundCent(Math.max(0, spent)) : 0,
        hold, projected: role === 'future',
        ...(withheld ? { withheldReason: unresolvedCashReplacementCategories.has(SHOPPING_ROW_ID)
          ? 'pending-replacement-unresolved' : 'dropped-row' } : {}),
        ...(spent != null && possibleDuplicateCategories.has(SHOPPING_ROW_ID) ? possibleDuplicateTrust : {}),
        recon: actualsReady ? shoppingRecon : [],
        pendingRecon: actualsReady ? shoppingRecon.filter(r => r.pending === true) : [],
        ...alsoSpentFields(spent, also, actualsReady),
      });
    }
    // Owner-approved dedicated rows for new Lunch Money categories (OD-091). One row per mapping: its purchases leave
    // Other in the same pass, a group's budget (else its eligible children's) is its target, and with none the row
    // plans nothing and holds what is spent. The owner's class choice is published for the page; until chosen the
    // row is unclassified, and no class changes an essential reserve here.
    if (managedRows.size && (role === 'active' || role === 'lookback' || role === 'future')) {
      if (withheldCategories.has(OTHER_SPENDING_ID)) for (const id of managedRows.keys()) withheldCategories.add(id);
      if (scopedCategories.has(OTHER_SPENDING_ID)) for (const id of managedRows.keys()) scopedCategories.add(id);
    }
    for (const mrow of managedRows.values()) {
      const recon = managedRecon.get(mrow.id) || [];
      const period = mrow.archived || lookback || !mrow.target ? null
        : mrow.target.periods.find(per => windowStart && per.start <= windowStart && windowStart <= per.end);
      const planned = period && typeof period.budgeted === 'number'
        ? paydayCyclePlanned({ id: mrow.id, plannedMonthly: period.budgeted }, windowStart, plan) : null;
      if (!recon.length && (lookback || planned == null && (mrow.archived || role === 'future'))) continue;
      const withheld = withheldCategories.has(mrow.id);
      const spent = actualsReady && !withheld ? spentFromRecon(recon) : null;
      const knownSpent = coverageLost || withheld ? spentFromRecon(recon) : null;
      const overspend = planned == null || lookback || withheld ? null
        : (spent != null ? roundCent(Math.max(0, spent - planned)) : 0);
      const floor = planned == null ? 0 : planned;
      const hold = lookback ? (spent != null ? roundCent(spent) : 0)
        : spent != null ? roundCent(Math.max(floor, spent))
        : roundCent(knownSpent != null ? Math.max(floor, knownSpent) : floor);
      items.push({
        id: mrow.id, label: mrow.label, categoryClass: mrow.class, managedCategory: true,
        monthly: null, plannedWeekly: null, plannedPayday: planned, planned, spent,
        remaining: planned == null || lookback || withheld ? null
          : spent != null ? budgetRowRemaining({ planned, spent, hold }) : planned,
        overspend, hold, projected: role === 'future',
        ...(withheld ? { withheldReason: unresolvedCashReplacementCategories.has(mrow.id)
          ? 'pending-replacement-unresolved' : 'dropped-row' } : {}),
        ...(spent != null && possibleDuplicateCategories.has(mrow.id) ? possibleDuplicateTrust : {}),
        recon: actualsReady ? recon : [],
        pendingRecon: actualsReady ? recon.filter(r => r.pending === true) : [],
      });
    }
    // Incumbent needsConfirmation / unclassified residual, plus an
    // eligible debit whose Lunch Money category is exactly Uncategorised.
    // This is unassigned current-cycle household spend, not a total of
    // every dollar outside the planned category rows (named non-calendar
    // ids such as health/sport stay omitted). Before a dated Other target,
    // owner 2026-09-04 deducts its current-period actual once. The dated
    // 2026-10-04 target reserves max(plan, actual) without changing membership.
    // Classifier reasons stay on recon.includeReason.
    // Visibility follows unresolved confirmation recon, not confirmed-spend
    // dollars: a pending possible-replacement twin can remain unclassified
    // after its posted mate classifies into a named row. That pending stays
    // recon-visible at $0 confirmed spent rather than disappearing.
    const otherTarget = cycleResolved ? otherSpendPayPeriodTarget(plan, windowStart) : null;
    const otherReplacementUnresolved = withheldCategories.has(OTHER_SPENDING_ID);
    // BUD-F defect 1: set when eligible Shopping spend folds into Other (below)
    // but that spend itself is unknown, so the folded hold depends on it.
    let shoppingHoldMissing = false;
    // Preserve when the top-level Other row exists, even before new
    // categories have activity. No per-category amounts or detail rows.
    // Archived categories with spending already have confirmation recon.
    const hasUnfiledCategory = !!(discovery && role === 'active' && cycleResolved && (() => {
      const entries = discovery.entries;
      const unfiled = entry => !(entry.row && managedRows.has(entry.row));
      return entries.some(entry => {
        if (!unfiled(entry)) return false;
        if (entry.kind !== 'group') return !entry.archived && entry.parentRef === null;
        const children = entries.filter(child => child.kind === 'category' && child.parentRef === entry.ref);
        return children.some(child => unfiled(child) && !child.archived) || !children.length && !entry.archived;
      });
    })());
    const otherRowWithheldReason = otherWithheldReason
      || (otherCat && otherCat.ledgerTargetUnavailable ? 'ledger-budget-unavailable' : null);
    if (otherRowWithheldReason) {
      items.push({
        id: OTHER_SPENDING_ID,
        label: 'Other spending',
        note: 'Not yet assigned to a budget category',
        monthly: null, plannedPayday: null, planned: null,
        spent: actualsReady && !otherReplacementUnresolved ? confirmationSpent : null,
        remaining: null, overspend: null, hold: null,
        targetEffectiveFrom: null,
        withheldReason: otherRowWithheldReason,
        // The observed actual keeps its possible-duplicate caution; withholding
        // the target never makes the spent figure read as more certain.
        ...(actualsReady && confirmationRecon.some(r => r && r.pendingPostedDuplicate === true && r.pending === true)
          ? { trust: 'estimated', estimateReason: 'possible-duplicate' } : {}),
        needsConfirmation: true,
        otherSpending: true,
        projected: role === 'future',
        recon: actualsReady ? confirmationRecon : [],
        pendingRecon: actualsReady ? confirmationRecon.filter(r => r.pending === true) : [],
      });
    } else if (((actualsReady || coverageLost) && confirmationRecon.length > 0) || otherTarget != null
      || hasUnfiledCategory || groupsToConfirmByRow.has(OTHER_SPENDING_ID)
      || (actualsReady && withheldCategories.has(OTHER_SPENDING_ID))) {
      const observed = actualsReady && !otherReplacementUnresolved ? confirmationSpent : null;
      const otherPossibleDuplicate = observed != null
        && confirmationRecon.some(r => r && r.pendingPostedDuplicate === true && r.pending === true);
      const targetKnown = otherTarget != null;
      const knownOther = observed ?? (coverageLost || otherReplacementUnresolved ? confirmationSpent : 0);
      const otherHold = lookback ? roundCent(observed || 0) : targetKnown
        ? roundCent(Math.max(otherTarget, knownOther)) : roundCent(Math.max(0, knownOther));
      items.push({
        id: OTHER_SPENDING_ID,
        label: 'Other spending',
        note: 'Not yet assigned to a budget category',
        monthly: null,
        plannedPayday: targetKnown ? otherTarget : null,
        planned: otherTarget,
        spent: observed,
        remaining: lookback ? null : targetKnown
          ? observed != null ? budgetRowRemaining({ planned: otherTarget, spent: observed, hold: otherHold })
            : role === 'future' ? otherTarget : null : null,
        overspend: lookback ? null : targetKnown && observed != null ? roundCent(Math.max(0, observed - otherTarget)) : null,
        hold: otherHold,
        targetEffectiveFrom: targetKnown ? byId.get(OTHER_SPEND_ID).targetEffectiveFrom : null,
        ...(role === 'future' && targetKnown ? { confidence: 'estimated', trust: 'estimated' } : {}),
        ...(otherReplacementUnresolved ? { withheldReason: unresolvedCashReplacementCategories.has(OTHER_SPENDING_ID)
          ? 'pending-replacement-unresolved' : 'dropped-row' } : {}),
        ...(otherPossibleDuplicate ? possibleDuplicateTrust : {}),
        needsConfirmation: true,
        otherSpending: true,
        projected: role === 'future',
        recon: actualsReady ? confirmationRecon : [],
        pendingRecon: actualsReady ? confirmationRecon.filter(r => r.pending === true) : [],
      });
      // BUD-F defect 1: an eligible Shopping row (no plan of its own) merges
      // into Other spending for the reserve exactly as the display merge
      // folds its spend. Seed this hold from the merged spend; never add
      // the two holds, which double-counts plan room and invents an extra
      // over-limit category.
      if (role === 'active') {
        const shopItem = items.find(row => row.id === SHOPPING_ROW_ID);
        const otherItem = items.find(row => row.id === OTHER_SPENDING_ID);
        if (shopItem && otherItem && shopItem.hold != null) {
          const shopBasis = roundCent(Number(shopItem.hold) || 0);
          const mergedKnown = roundCent(knownOther + shopBasis);
          otherItem.hold = targetKnown ? roundCent(Math.max(otherTarget, mergedKnown)) : mergedKnown;
          // BUD-F2 (G1): a pending-replacement Shopping candidate list is an
          // upper bound; when the merged bound does not exceed Other's plan
          // room the folded hold is provably the plan, so it stays measured.
          if (shopItem.spent == null && withheldCategories.has(SHOPPING_ROW_ID)
            && !(unresolvedCashReplacementCategories.has(SHOPPING_ROW_ID)
              && mergedKnown <= (targetKnown ? otherTarget : 0))) shoppingHoldMissing = true;
          shopItem.hold = 0;
        }
      }
    }
    for (const item of items) {
      const groups = groupsToConfirmByRow.get(item.id);
      if (groups) item.groupsToConfirm = Array.from(groups.values());
      const pendingCards = pendingGroupCardsByRow.get(item.id);
      if (pendingCards) budgetGroupFundingChecks.set(item, pendingCards);
    }
    // Retired future-only policy, before the new dated target. The current
    // owner target already entered its same reconciliation row once above.
    // Do not route it through paydayCyclePlanned: that would smear the
    // $800/month target or apply it to the current period.
    // The amount is an owner planning estimate. confidence/trust are
    // the stamp. They do not change the cents.
    let holdTrust = null;
    if (role === 'future') {
      if (otherTarget != null) holdTrust = 'estimated';
      const reserve = otherTarget == null && !otherWithheldReason
        ? futurePayPeriodOtherSpend(plan, windowStart) : null;
      if (reserve != null) {
        holdTrust = 'estimated';
        items.push({
          id: OTHER_SPEND_ID,
          label: FUTURE_OTHER_SPEND_LABEL,
          monthly: null,
          plannedWeekly: null,
          plannedPayday: null,
          planned: reserve,
          spent: null,
          remaining: reserve,
          overspend: 0,
          hold: reserve,
          projected: true,
          planningAssumption: true,
          confidence: 'estimated',
          trust: 'estimated',
          futurePayPeriodReserve: true,
          recon: [],
          pendingRecon: [],
        });
      }
    }
    // N3: with an observed packet whose coverage cannot support this period's actuals, the
    // reserve falls back to the plan target. That is a target, not a calculated claim: the
    // true hold is max(planned, spent) and the spending is unknown, so any remainder built on
    // it is an upper bound. Mark the term unavailable so the figures that depend on it read
    // Unknown, while the target itself (its amount, stamp and category rows) stays visible as
    // a target. With no packet at all the plan-only view is unchanged.
    if (coverageLost) holdTrust = 'estimated';
    if (carriedBudgetRows) holdTrust = 'estimated';
    // C1: a withheld category's hold is a lower-bound target, so every figure
    // built on the total hold (the household term, Balance After Deductions,
    // From-today, the forward walk) takes the coverage-lost path exactly as
    // it does on a global withhold; only the category rows stay per-row.
    const anyWithheld = items.some(row => withheldCategories.has(row.id));
    if (anyWithheld || (paymentDestinationOnly && items.some(row => scopedCategories.has(row.id)))) holdTrust = 'estimated';
    if (items.some(row => row.spent != null && (lookback || row.planned == null || row.spent > row.planned)
      && row.recon.some(tx => tx.pendingAmountEstimated === true))) holdTrust = 'estimated';
    // T3 bug hunt 2, findings 1 and 2 (#1607 7147675369; lead ATLAS LEAD 13): what a category has Left (or Over) is a
    // claim on the whole period's spending, so it is published only with the full claim (remainingClaim 'precise'), as
    // the household delta is. With the feed not current through today (finding 1: spent unknown) or pending coverage
    // unknown or partial (finding 2: posted spent is a lower bound, so planned − posted is an upper bound), every row's
    // Left and Over are unknown, tagged unavailable with Forecast's own reason; never the whole plan, or an upper bound,
    // as a plain number. Spent, the plan and the hold are unchanged, and a period with no actuals in play still shows
    // its plan as left. (One pass over the finished rows, apart from the per-row remaining rule #1633 reworks.)
    if (useActuals && !lookback && packet && coverage.remainingClaim !== 'precise') {
      const reason = coverage.reason || 'Current-period spending is not complete, so what is left is unavailable.';
      for (const row of items) Object.assign(row, { remaining: null, overspend: null, remainingTrust: 'unavailable', remainingReason: reason });
    }
    // A category whose ledger budget is unavailable or never set withholds only
    // its own target/hold and any total that includes that row — never the whole
    // period's actuals coverage or other categories' rows.
    const ledgerTargetWithheld = items.some(row => row.withheldReason === 'ledger-budget-unavailable');
    // Only rows admitted to an Other hold that enters this period's deduction can offset Credit.
    const scopedCardBudgetHold = scopedCategories.size > 0;
    if (scopedCardBudgetHold) for (const row of items) {
      if (!scopedCategories.has(row.id)) continue;
      Object.assign(row, { hold: null, remaining: null, overspend: null, remainingTrust: 'unavailable' });
      if (!paymentDestinationOnly || row.spent == null || withheldCategories.has(row.id)) {
        Object.assign(row, { spent: null, spentTrust: 'unavailable', withheldReason: 'card-purchase-coverage',
          recon: [], pendingRecon: [], alsoCounted: [], spentCountedElsewhere: null });
      }
    }
    // SEAM1 (Amendment 3.1-1): a category that left out a held card's purchases shows only its known
    // subtotal; its reserve and the total reserve stay open. A purchase whose category has no row here
    // leaves every row partial rather than reading as a complete total.
    const partitioned = opts.partitionHeldCards === true && omittedDisplayCategories.size > 0;
    if (partitioned) {
      const unplaced = [...omittedDisplayCategories].some(id => !items.some(row => row.id === id));
      for (const row of items) {
        if (!unplaced && !omittedDisplayCategories.has(row.id)) continue;
        Object.assign(row, { hold: null, remaining: null, overspend: null, remainingTrust: 'unavailable', pendingAllocation: true });
      }
    }
    // A row whose purchases all came back holds nothing any more, and still counted them.
    const holdsCharges = row => row.hold > 0 || row.hold != null && (row.recon || []).some(tx => tx.amount < 0);
    if (targetsInvalid || ledgerTargetWithheld || !items.some(row => row.id === OTHER_SPENDING_ID && holdsCharges(row))) otherCardCharges.clear();
    // A dedicated row offsets Credit only while its own hold is a measured one entering this deduction: never a withheld
    // or scoped row, and never when the period's targets are unavailable.
    if (!targetsInvalid && !ledgerTargetWithheld) for (const [tx, rowId] of managedCardCharges) {
      if (items.some(row => row.id === rowId && row.managedCategory === true && !row.withheldReason && holdsCharges(row))) otherCardCharges.add(tx);
    }
    // BUD-F defect 3: a withheld active-period category whose spent is
    // unknown can exceed its plan, so a total including its seeded hold
    // (max of plan and known posted) depends on missing evidence and must
    // stay open (null), never a complete figure. Future periods keep the
    // plan reserve (no spending exists yet) and lookback keeps its
    // spent-only disclosure; known plans and rows stay published either way.
    // BUD-F2 (G1): for `pending-replacement-unresolved` every candidate charge
    // is listed, so the known amount seeding the hold is an UPPER bound on the
    // true spend, not a lower bound. The deduction depends on that missing
    // evidence only when the bound exceeds the plan (hold > planned); at or
    // under plan the reserve is provably the plan and stays published.
    // BUD-F3 (U-1): that upper-bound claim fails when the same category also
    // has a dropped row (snapshotted in droppedRowCategories before the
    // replacement loop): the dropped amount sits on top of the candidates, so
    // the seeded hold is a lower bound again and always opens.
    // BUD-F2 (G3): coverage-lost seeding with packet evidence of an unreadable
    // dropped row (a listed droppedCategoryRows entry that could not be
    // localised, or the observer's `row-dropped` coverage cause) seeds every
    // hold from known posted rows only — a lower bound. The missing row's
    // amount and category are both unknown, so it can exceed any plan room
    // and the deduction depends on it. Plain coverage loss without dropped-row
    // evidence (e.g. a stale feed) keeps the incumbent estimated seeding.
    // BUD-F3 (U-2): the observer publishes droppedCategoryRows only when the
    // localised drop is the sole gap; beside any other gap (sync failure,
    // unconfirmed card row) the list is suppressed and the drop is reported
    // only as the `category-row-dropped` coverage cause. That cause is the
    // same dropped-row evidence and must open the deduction too.
    const droppedRowEvidence = role === 'active' && !lookback && coverageLost && packet
      && ((Array.isArray(packet.droppedCategoryRows) && packet.droppedCategoryRows.length > 0)
        || (Array.isArray(packet.transactionCoverageCauses)
          && (packet.transactionCoverageCauses.includes('row-dropped')
            || packet.transactionCoverageCauses.includes('category-row-dropped'))));
    // CORE1-r4 R28 (N4, owner amendment 3.7, option A): ONE POT. The active period's household deduction is max(total budgeted, total
    // categorised spent), not the sum of per-row max(planned, spent): rows over their plan draw on rows with unused room.
    let pooledRelease = 0;
    if (role === 'active' && !lookback && actualsReady && !coverageLost && !anyWithheld && !targetsInvalid && !ledgerTargetWithheld
      && !scopedCardBudgetHold && !partitioned && !shoppingHoldMissing && items.length) {
      const c = v => Math.round(Number(v) * 100);
      const shopFolded = items.some(row => row.id === OTHER_SPENDING_ID) && items.some(row => row.id === SHOPPING_ROW_ID && row.hold === 0);
      const shopRow = shopFolded ? items.find(row => row.id === SHOPPING_ROW_ID) : null;
      // A bill paid a second time left Bills: it comes off in full, never out of the room other rows have not used (#2505, #2548).
      const repeatIds = repeatBillPaymentIds(packet, plan);
      const repeatCents = row => (row?.recon || []).reduce((s, t) => s + (t.amount > 0 && repeatIds.has(String(t.id)) ? c(t.amount) : 0), 0);
      const parts = items.map(row => {
        const folded = row === shopRow;
        const own = householdRowSpent(row);
        const heldSpend = folded ? 0 : row.id === OTHER_SPENDING_ID && shopRow
          ? c(own) + c(householdRowSpent(shopRow)) : c(own);
        const plan = folded || !Number.isFinite(row.planned) ? 0 : c(row.planned);
        const repeat = Math.max(0, Math.min(heldSpend, repeatCents(row) + (row.id === OTHER_SPENDING_ID && shopRow ? repeatCents(shopRow) : 0)));
        return { row, hold: c(row.hold), heldSpend, plan, repeat: folded ? 0 : repeat, ok: !row.withheldReason && Number.isFinite(row.hold) && Number.isFinite(own)
          && Number.isFinite(row.spent) && (!folded || Number.isFinite(householdRowSpent(row))) };
      });
      if (parts.every(p => p.ok && Number.isSafeInteger(p.hold) && Number.isSafeInteger(p.heldSpend)
        && p.hold === Math.max(p.plan, p.heldSpend))) {
        for (const p of parts) {
          if (!p.repeat) continue;
          p.hold = Math.max(p.plan, p.heldSpend - p.repeat) + p.repeat;
          p.row.hold = p.hold / 100;
          p.row.repeatPaid = p.repeat / 100;
          if (Number.isFinite(p.row.remaining)) p.row.remaining = Math.max(0, p.plan - (p.heldSpend - p.repeat)) / 100;
        }
        const over = parts.reduce((s, p) => s + Math.max(0, p.heldSpend - p.repeat - p.plan), 0);
        // #2624: a row that got more back than it spent lends that as well: the pot is all planned or all spent, no row stops at zero.
        const room = parts.reduce((s, p) => s + Math.max(0, p.hold - p.heldSpend), 0);
        let left = Math.min(over, room);
        pooledRelease = left;
        for (const p of parts) {
          if (left <= 0) break;
          const take = Math.min(left, Math.max(0, p.hold - p.heldSpend));
          if (take <= 0) continue;
          left -= take;
          p.row.hold = (p.hold - take) / 100;
          if (Number.isFinite(p.row.remaining)) p.row.remaining = Math.max(0, c(p.row.remaining) - take) / 100;
          p.row.pooledRoomLent = take / 100;
        }
      }
    }
    const holdDependsOnMissing = (role === 'active' && !lookback
      && items.some(row => row && row.hold != null && row.spent == null && row.withheldReason
        && row.withheldReason !== 'ledger-budget-unavailable' && row.withheldReason !== 'target-invalid'
        && (row.withheldReason !== 'pending-replacement-unresolved' || row.hold > row.planned
          || droppedRowCategories.has(row.id))))
      || shoppingHoldMissing || droppedRowEvidence;
    return {
      items, otherCardCharges, heldSpend, movedCash, unresolvedPayment, omittedDisplayCategories,
      // An invalid declared target or an included unavailable ledger target has
      // no quantity, so the total hold is unknown (null), never the other
      // categories' sum read as the whole.
      hold: targetsInvalid || ledgerTargetWithheld || scopedCardBudgetHold || holdDependsOnMissing || partitioned ? null
        : roundCent(items.reduce((s, r) => s + (Number(r.hold) || 0), 0)),
      holdTrust,
      ...(pooledRelease > 0 ? { pooledRelease: pooledRelease / 100 } : {}),
      ...(Number.isSafeInteger(ownerUnreadableResidualCents) && ownerUnreadableResidualCents >= 0 ? { ownerUnreadableResidualCents } : {}),
      // Completed period whose spending this packet cannot prove: the hold above
      // is a placeholder 0, not a measured amount, and must not print as $0.00.
      holdUnproven: lookbackUnproven,
      coverageLost: coverageLost || (!scopedCardBudgetHold && anyWithheld) || targetsInvalid,
      ...(scopedCardBudgetHold ? { scopedCardBudgetHold: true } : {}),
      ...(holdDependsOnMissing ? { holdDependsOnMissing: true } : {}),
      targetsInvalid,
      ledgerTargetWithheld,
      spentReady: actualsReady && !anyWithheld && !targetsInvalid,
      spendingCycle: cycleResolved ? cycle : null,
      cycleUnresolved: !cycleResolved,
      // Atlas finding on 89fbdff: the total is published only when this
      // period's actuals are complete; otherwise it is Unavailable and the
      // observed rows are a lower bound (observedTotal). Pending rows are
      // counted so the page never calls them settled.
      // Lead ruling under rule 6 (Atlas, 7669ab8): no complete total is ever
      // published for Paid from Savings. The display is withheld: Unavailable,
      // with the observed rows as a lower bound only. The cash accounting
      // (never a reserve, BAD, close or sweep deduction) is unchanged.
      ...(unlinkedRefundRows.length ? { unlinkedRefunds: {
        total: roundCent(unlinkedRefundRows.reduce((s, r) => s - (Number(r.amount) || 0), 0)),
        trust: 'calculated', reason: 'refund-unlinked', recon: unlinkedRefundRows } } : {}),
      ...(heldOutflowRows.length ? { heldOutflows: heldOutflowRows } : {}),
      ...(savingsPaidRows.length ? { savingsPaid: { total: null,
        observedTotal: spentFromRecon(savingsPaidRows), complete: false,
        pendingCount: savingsPaidRows.filter(r => r.pending === true && r.pendingPostedDuplicate !== true).length,
        recon: savingsPaidRows } } : {}),
    };
  }
  // Named Balance After Deductions identity. Every term is inspectable.
  // closes is a boolean check, not a plug that forces equality.
  // Owner 2026-09-21: household remaining is income − bills − Household
  // Budget. The payday-boundary opening is not a term. Predicted Ending
  // Balance as a pooled remaining-household-money identity is superseded
  // on this surface.
  // PA-4 (owner direction 2026-10-30; adopted packet #787 6526949494): the
  // opening-inclusive planned period close, published under its own name so
  // the balance-after-deductions identity (no opening) is unchanged. The
  // value is the incumbent walk's cash after bills and household budget;
  // a negative value is a deficit and is published, never clamped. While
  // card purchase/payment matching is unresolved it is a plan, not
  // verified safe-to-spend cash, so it carries estimated trust and a reason.
  function savingsMovedAfterOpening(plan, opts, window, asOf, opening, source) {
    let total = 0;
    for (const pair of paydayPairs(plan, opts)) {
      if (pair.date < opening || pair.date < window.start || pair.date > asOf || pair.date > window.end) continue;
      // A same-day stock without a morning boundary can already contain
      // this debit. Neither repeat the transfer nor certify a higher close.
      if (pair.date === opening && (openingMayHoldSameDayCash(source)
        || (source === 'cutover-walk' && plan.opening?.asOf === opening))) return null;
      const cents = savingsCents(pair.amount);
      if (!(cents > 0) || !Number.isSafeInteger(total + cents)) return null;
      total += cents;
    }
    return total;
  }

  function plannedPeriodClosePublication(value, terms, trusts, cardState, cardReason, unavailableReason, cardDetail) {
    if (cardState === 'hard') {
      // A card hold caused by anything other than unresolved MATCHING
      // (missing history or amounts, unknown Bills, unavailable minimum)
      // leaves the plan's cash basis unknown: never a number, never zero.
      return { plannedPeriodClose: null, plannedPeriodCloseTrust: 'unknown', plannedPeriodCloseTerms: null,
        plannedPeriodCloseReason: ['The planned period close is unavailable: card coverage is unavailable for a reason other than matching.',
          cardReason].filter(Boolean).join(' ') };
    }
    if (cardState === 'unqualified') {
      // PA-4a-2b option (b): the close's own card qualification is unknown.
      return { plannedPeriodClose: null, plannedPeriodCloseTrust: 'unknown', plannedPeriodCloseTerms: null,
        plannedPeriodCloseReason: ['The planned period close is unavailable: '
          + (CARD_MATCH_UNKNOWN_TEXT[cardDetail] || 'card purchase matching evidence cannot qualify it') + '.',
          cardReason].filter(Boolean).join(' ') };
    }
    const cardMatchUnresolved = cardState === 'match';
    const known = typeof value === 'number' && Number.isFinite(value)
      && [terms.opening, terms.incomeAdded, terms.periodBillLoad, terms.budgetHold, terms.annualSavingsNeed,
        ...(Object.hasOwn(terms, 'earlierCardPurchaseReserve') ? [terms.earlierCardPurchaseReserve] : []),
        ...(Object.hasOwn(terms, 'postedCardPayments') ? [terms.postedCardPayments] : []),
        ...(Object.hasOwn(terms, 'releasedCardMinimum') ? [terms.releasedCardMinimum] : []),
        ...(Object.hasOwn(terms, 'savingsItemSpending') ? [terms.savingsItemSpending] : []),
        ...(Object.hasOwn(terms, 'heldOutflowSpending') ? [terms.heldOutflowSpending] : []),
        ...(Object.hasOwn(terms, 'manualCardPaymentBeyondMinimum') ? [terms.manualCardPaymentBeyondMinimum] : []),
        ...(Object.hasOwn(terms, 'cardRepaymentAdjustment') ? [terms.cardRepaymentAdjustment] : []),
        ...(Object.hasOwn(terms, 'savingsTransferAfterOpening') ? [terms.savingsTransferAfterOpening] : [])]
        .every(v => typeof v === 'number' && Number.isFinite(v));
    if (!known) {
      return { plannedPeriodClose: null, plannedPeriodCloseTrust: 'unknown', plannedPeriodCloseTerms: null,
        plannedPeriodCloseReason: 'The planned period close is unavailable: its opening or a deduction is not known.' };
    }
    const base = periodWaterfallCombinedTrust(...trusts);
    const trust = base === 'unavailable' ? 'unknown'
      : cardMatchUnresolved || base === 'estimated' ? 'estimated' : 'calculated';
    if (trust === 'unknown') {
      return { plannedPeriodClose: null, plannedPeriodCloseTrust: 'unknown', plannedPeriodCloseTerms: null,
        plannedPeriodCloseReason: unavailableReason
          || 'The planned period close is unavailable: a deduction, or the opening it carries from, has unavailable trust.' };
    }
    const close = roundCent(value);
    const identity = (Object.hasOwn(terms, 'earlierCardPurchaseReserve')
        ? 'opening-plus-income-minus-bills-budget-annual-savings-and-earlier-card-purchase-reserve'
        : 'opening-plus-income-minus-bills-budget-and-annual-savings')
          + (Object.hasOwn(terms, 'postedCardPayments') ? '-and-posted-card-payments' : '')
          + (Object.hasOwn(terms, 'releasedCardMinimum') ? '-plus-released-card-minimum' : '')
          + (Object.hasOwn(terms, 'savingsItemSpending') ? '-and-savings-item-spending' : '')
          + (Object.hasOwn(terms, 'heldOutflowSpending') ? '-and-held-outflow-spending' : '')
          + (Object.hasOwn(terms, 'manualCardPaymentBeyondMinimum') ? '-and-manual-card-payment-beyond-minimum' : '')
          + (Object.hasOwn(terms, 'cardRepaymentAdjustment') ? '-and-card-repayment-adjustment' : '')
          + (Object.hasOwn(terms, 'savingsTransferAfterOpening') ? '-and-posted-savings-transfer' : '');
    // The archive caps each string at 200 characters. Keep every named
    // deduction even when all the optional terms occur together.
    const storedIdentity = identity.length <= 200 ? identity : identity
      .replace('opening-plus-income-minus-', 'opening+income-')
      .replace('earlier-card-purchase-reserve', 'prior-card-reserve')
      .replace('manual-card-payment-beyond-minimum', 'extra-card-payment')
      .replace('held-outflow-spending', 'held-outflows')
      .replace('-plus-released-card-minimum', '+released-minimum');
    return {
      plannedPeriodClose: close,
      plannedPeriodCloseTrust: trust,
      plannedPeriodCloseTerms: { ...terms, identity: storedIdentity, deficit: close < 0 },
      // Every estimate source carries its own reason; one never hides another.
      plannedPeriodCloseReason: [
        cardMatchUnresolved ? 'Planned remainder: card purchase and payment matching is unresolved, so this is an estimated plan, not verified safe-to-spend cash or proof that card balances are paid.' : null,
        cardState === 'partial' ? 'Known deductions only. A card minimum or related payment evidence is unavailable.' : null,
        base === 'estimated' ? 'Planned remainder: an input to this close (or an earlier period it carries from) is estimated.' : null,
        cardState === 'none' && Object.hasOwn(CARD_CLOSE_REASONS, cardDetail || '')
          ? CARD_CLOSE_REASONS[cardDetail] : null,
      ].filter(Boolean).join(' ') || null,
    };
  }
  function statementMinimumDisclosure(bills, amountOf, plan, disclosureUnknowns, unpriced = false) {
    const context = stackBillPartContext(plan);
    const affected = new Set();
    for (const gap of disclosureUnknowns) {
      if (unpriced) {
        if (!unpricedCashCardMinimum(plan, gap, context)
            || !bills.some(row => row.kind === 'obligation' && row.id === gap.id
              && row.date === gap.date && row.amountUnknown === true)) return null;
        affected.add(context.cardOf.get(String(gap.id)));
        continue;
      }
      if (gap.carrier !== 'obligation' || gap.reason !== 'statement-occurrence-invalid' || gap.dateUnknown
        || !gap.scheduledDate || !context.cardOf.has(String(gap.id))) return null;
      const matches = (plan.obligations || []).filter(row => row && String(row.id) === String(gap.id));
      if (matches.length !== 1) return null;
      const state = {};
      CardMinimumContract.statementRows(matches[0], occurrences, state);
      const invalid = state.invalid?.get(gap.scheduledDate);
      if (state.dateUnknown || invalid?.fractionalMinimum !== true || invalid.dueDate !== gap.date) return null;
      affected.add(context.cardOf.get(String(gap.id)));
    }
    if (!affected.size) return null;
    const peerRows = new Map(), marks = [];
    const amount = amountOf || billAssignedAmount;
    for (const row of bills || []) {
      const place = stackBillPartOf(row, context);
      if (place?.part !== 'cardMinimum' || affected.has(place.debtId)) continue;
      const value = amount(row);
      const c = value == null ? null : savingsCents(value, true);
      if (c == null) return null;
      const peer = peerRows.get(place.debtId) || { rows: [], cents: 0 };
      peer.rows.push(row);
      peer.cents += c;
      if (!Number.isSafeInteger(peer.cents)) return null;
      peerRows.set(place.debtId, peer);
      marks.push({ row, ...place, cents: c });
    }
    const minimums = [];
    for (const [debtId, peer] of peerRows) {
      const amountForCard = peer.cents / 100;
      const trust = periodWaterfallTotalTrust(peer.rows, amountForCard, amount);
      minimums.push({ debtId, amount: trust === 'unavailable' ? null : amountForCard, trust });
    }
    for (const debtId of affected) minimums.push({ debtId, amount: null, trust: 'unavailable' });
    CardPeriodMovement?.rememberMinimumBillRows(minimums, marks);
    return minimums; // for display only: never disguise this as a complete assigned-bill split
  }

  // Independent slices of assigned rows for display, not an input to the load.
  function unpricedMinimumBillDisplay(bills, amountOf, plan) {
    const context = stackBillPartContext(plan), rows = [], groups = { mortgage: [], other: [] };
    const amount = row => row.scheduledFeeAllowance ? row.scheduledFeeAllowance.periodCost : amountOf(row);
    for (const row of bills) {
      const place = stackBillPartOf(row, context);
      if (!place || place.part === 'cardMinimum') continue;
      const value = amount(row), c = value == null ? null : savingsCents(value, true);
      if (c == null || row.amountUnknown) return null;
      groups[place.part].push({ row, ...place, cents: c });
    }
    const minimumGapDisplay = {};
    for (const [part, marks] of Object.entries(groups)) {
      const cents = marks.reduce((sum, row) => sum + row.cents, 0);
      if (!marks.length || !Number.isSafeInteger(cents)) continue;
      const trust = periodWaterfallTotalTrust(marks.map(mark => mark.row), cents / 100, amount);
      if (trust === 'unavailable') continue;
      minimumGapDisplay[part] = { amount: cents / 100, trust };
      rows.push(...marks);
    }
    return { minimumGapDisplay, rows };
  }

  // The closed Budget includes actual purchases. Remove only the part also
  // paid by an included, settled minimum in this same period.
  function closedMinimumOffset(coverage, window, budget, bills, parts, byCard = new Map(), allByCard = new Map(), justEnded = false) {
    if (coverage.status !== 'ready' || !parts?.cardMinimums?.length || !Number.isFinite(budget.hold)) return 0;
    const used = new Map();
    let total = 0, outside = 0;
    for (const payment of coverage.payments || []) {
      const paidOn = payment.sentOn || payment.date; // the day it left (3.11)
      if (paidOn < window.start || paidOn > window.end || payment.reversed || payment.status !== 'reconciled') continue;
      // A settled minimum funded outside Bills is already paid. Keep
      // its gross bill for audit, without taking it from income again. What was paid before the statement settles nothing of it.
      for (const part of minimumPurchaseOffsets(payment) || []) {
        if (!part.outsideCents || part.early || part.debitDate < window.start || part.debitDate > window.end) continue;
        const matches = bills.filter(b => b.id === part.obligationId && (b.scheduledDate || b.date) === part.scheduledDate);
        const bill = matches[0];
        // Part of it was sent before its statement and is still owing: what paid the rest is given back all the same.
        const met = matches.length === 1 && (bill.status === 'PAID' ? bill.remaining === 0 : coverage.minimumCoverage.some(row => row.sentWhole
          && row.obligationId === bill.id && row.scheduledDate === part.scheduledDate));
        if (!met || !bill.minimumCoverage?.paymentIds?.includes(payment.id)) continue;
        const minimum = parts.cardMinimums.find(row => row.debtId === part.account);
        if (!minimum) continue;
        // A minimum paid from income is given back only against purchases this closed Budget counts, with no credit beside them.
        if (part.purchases?.some(link => {
          const items = budget.items.filter(item => (item.recon || []).some(row => row.id === link.ref));
          return !link.ref || items.length !== 1 || items[0].withheldReason || items[0].recon.some(t => t.amount < 0 && !lateReturnRows.has(t)
            || t.id === link.ref && (t.account !== part.account || t.pending !== false || t.date < window.start || t.date > window.end
              || savingsCents(t.amount) < link.cents));
        })) continue;
        for (const [key, amount] of [[payment, payment.amount], [bill, bill.actual], [minimum, minimum.amount]]) {
          const allocated = (used.get(key) || 0) + part.outsideCents;
          if (!Number.isSafeInteger(allocated) || allocated > savingsCents(amount)) return 0;
          used.set(key, allocated);
        }
        outside += part.outsideCents;
        allByCard.set(part.account, (allByCard.get(part.account) || 0) + part.outsideCents);
        if (part.purchases) byCard.set(part.account, (byCard.get(part.account) || 0) + part.outsideCents);
      }
      if (!payment.minimumOverlap) continue;
      const links = minimumPurchaseOffsets(payment);
      const occurrence = payment.minimumOccurrences?.length === 1 && payment.minimumOccurrences[0];
      if (!links?.length || !occurrence || payment.reversed || payment.status !== 'reconciled') continue;
      const matched = bills.filter(row => row.id === occurrence.obligationId && (row.scheduledDate || row.date) === occurrence.scheduledDate);
      const bill = matched[0];
      if (matched.length !== 1 || bill.status !== 'PAID') continue;
      // Proven by the household's own record of the payment or, where only the bank shows it, by the card ledger: payments from the
      // first day that counts for it (its statement, or after its reading) are the whole minimum. Anything less gives nothing back.
      const recorded = bill.cashPaymentStatus === 'sent' && bill.issuerMinimumStatus === 'satisfied' && bill.cashInclusionStatus === 'included'
        && bill.cashSentDates?.length > 0 && bill.cashSentDates.every(date => date >= window.start && date <= window.end);
      const covered = bill.cashPaymentStatus == null && bill.remaining === 0 && bill.minimumCoverage?.status === 'covered-by-payment'
        && links.every(link => link.met);
      const cash = recorded ? bill.cashPaid : covered ? bill.minimumCoverage.covered : 0;
      const minimum = parts.cardMinimums.find(row => row.debtId === links[0].account);
      // A payment above the minimum meets it as well; never more than the minimum is given back.
      if (!minimum || !(cash >= minimum.amount) || bill.amount !== minimum.amount) continue;
      for (const link of links) {
        const matches = budget.items.flatMap(item => (item.recon || []).filter(row => row.id === link.id)
          .map(row => ({ item, row })));
        if (matches.length !== 1) continue;
        const { item, row } = matches[0];
        if (!link.id || row.account !== link.account || row.pending !== false || row.date < window.start || row.date > window.end
            || !['resolved', 'awaiting-coverage'].includes(row.cardPurchaseCoverage?.status) || row.cardPurchaseCoverage.savingsFunded !== 0
            || item.withheldReason || !justEnded && item.recon.some(t => t.amount < 0 && !lateReturnRows.has(t))) continue;
        const applied = savingsCents(row.amount) - savingsCents(row.cardPurchaseCoverage.remaining, true);
        if (!Number.isSafeInteger(applied) || applied < link.cents) continue;
        // A refund on this card takes its part out of the Budget row already: only what the row still counts for the card is given back.
        const onCard = item.id + ' ' + link.account, counted = item.recon.reduce((sum, t) => sum
          + (t.account === link.account && !lateReturnRows.has(t) && (t.amount < 0 || t.pending === false) ? savingsCents(t.amount, true) : 0), 0);
        const cents = justEnded ? Math.min(link.cents, counted - (used.get(onCard) || 0)) : link.cents;
        if (justEnded && !(cents > 0)) continue;
        used.set(onCard, (used.get(onCard) || 0) + cents);
        for (const [key, amount] of [[row, applied / 100], [item, item.spent], [bill, bill.amount], [minimum, minimum.amount]]) {
          const allocated = (used.get(key) || 0) + cents;
          if (!Number.isSafeInteger(allocated) || allocated > savingsCents(amount)) return 0;
          used.set(key, allocated);
        }
        total += cents;
        byCard.set(link.account, (byCard.get(link.account) || 0) + cents);
        allByCard.set(link.account, (allByCard.get(link.account) || 0) + cents);
      }
    }
    return Number.isSafeInteger(total + outside) && total <= savingsCents(budget.hold) ? total + outside : 0;
  }

  // Per card: the part of a finished period's minimum that the period the money left took off, never more than is still held for it.
  // What settles nothing of that minimum (settlesNothing) gives nothing back.
  function earlierMinimumCents(earlyPaid, minimums, givenByCard) {
    const early = new Map();
    for (const [id, parts] of earlyPaid || []) {
      const held = (minimums || []).filter(row => row.debtId === id).reduce((sum, row) => sum + savingsCents(row.amount, true), 0) - (givenByCard.get(id) || 0);
      const cents = Math.min(held, parts.reduce((sum, part) => sum + (part.settlesNothing ? 0 : part.counted), 0));
      if (cents > 0) early.set(id, cents);
    }
    return early;
  }

  // A completed period's purchases on one card, each once, as its Budget counts them. A return of an earlier period's purchase takes nothing off them (#2624).
  function cardPurchaseCents(budget, id) {
    const counted = new Map((budget.items || []).flatMap(item => item.recon || []).filter(row => row.account === id && !lateReturnRows.has(row)).map(row => [row.id ?? row, row]));
    return Math.max(0, [...counted.values()].reduce((sum, row) => sum + savingsCents(row.amount, true), 0));
  }

  // TL D125 (F6; 3.8): the interest a completed period's cards were charged. No Budget row holds it. Per card the period owes the
  // larger of purchases plus interest and the minimum; the Budget and the Bills already took the purchases and the minimum, less the
  // overlap above (byCard), so only the interest neither covers is still to deduct. Never more than the interest itself.
  function closedCardInterest(lines, budget, parts, byCard, takenByCard = new Map()) {
    let total = 0;
    for (const line of lines || []) {
      const interest = line.id === 'heloc' ? 0 : (line.transactions || []).filter(row => row.kind === 'interest' && row.pending !== true)
        .reduce((sum, row) => sum + savingsCents(row.amount, true), 0);
      if (!(interest > 0)) continue;
      const purchases = cardPurchaseCents(budget, line.id);
      const minimum = parts.cardMinimums.filter(row => row.debtId === line.id).reduce((sum, row) => sum + savingsCents(row.amount, true), 0);
      const own = Math.min(interest, Math.max(0, Math.max(purchases + interest, minimum) - purchases - minimum + (byCard.get(line.id) || 0)));
      total += own;
      takenByCard.set(line.id, own);
    }
    return Number.isSafeInteger(total) ? total : 0;
  }

  // Amendment 3.11: a posted Bills payment to a pay-down card counts in the period the money left, once, for the part that period
  // does not already take off. Everything taken for the card is the larger of its payments and what `takenOf` says it already takes
  // (its Budget purchases, its minimum, its other Credit deduction). Only the pay-down rows change; `nettedOf` stays where it is.
  function payDownCash(beyond, coverage, cycle, asOf, takenOf, nettedOf = () => 0) {
    if (!beyond || !cycle || !coverage?.payDownPaid) return beyond;
    const through = cycle.end < asOf ? cycle.end : asOf, paid = new Map(), beside = new Map();
    for (const row of coverage.payDownPaid) {
      if (!(row.date >= cycle.start && row.date <= through)) continue;
      const card = paid.get(row.account) || { account: row.account, accountLabel: row.accountLabel || null, cents: 0, ahead: 0, count: 0 };
      card.cents += savingsCents(row.amount, true) + savingsCents(row.weekly || 0, true); card.ahead += savingsCents(row.ahead || 0, true); card.count += 1;
      // A minimum the issuer read after this payment is still to be paid whole beside it.
      if (row.minimumReadAfter) beside.set(row.account, (beside.get(row.account) ?? savingsCents(row.minimumReadAfter)) + savingsCents(row.amount, true));
      paid.set(row.account, card);
    }
    const rows = beyond.rows.slice();
    let total = beyond.cents;
    for (const { cents, ahead, ...card } of paid.values()) {
      const at = rows.findIndex(row => row.account === card.account), had = at < 0 ? 0 : savingsCents(rows[at].amount, true);
      // What came back for this card's purchases on another card: the Budget counts them less by it, so repaying them whole is that much more (returnedAway).
      const away = (coverage.returnedAway || []).reduce((sum, row) => sum + (row.account === card.account && row.start === cycle.start ? savingsCents(row.amount) : 0), 0);
      const whole = takenOf(card.account), taken = Number.isSafeInteger(whole) ? Math.max(0, whole - away) : whole;
      if (!Number.isSafeInteger(taken)) continue;
      // A payment the card returned while the bank has not, or one that paid the next minimum: gone as well, beside the payments that stand.
      const gone = (coverage.payDownBeyondMinimum || []).filter(row => row.account === card.account && (row.spendingCardExcess === true || row.ahead === true)
        && row.date >= cycle.start && row.date <= through).reduce((sum, row) => sum + savingsCents(row.amount, true), 0);
      // What went ahead to the next minimum repaid no purchase: it is gone beside what the period takes for the card.
      const now = Math.max(0, cents - ahead - taken, (beside.get(card.account) || 0) - ahead - taken) + ahead + gone + Math.min(had - gone, nettedOf(card.account));
      total += now - had;
      if (at >= 0) rows.splice(at, 1);
      if (now > 0) rows.push({ ...card, amount: now / 100 });
    }
    return { ...beyond, cents: total, rows: rows.sort((a, b) => a.account.localeCompare(b.account)) };
  }
  // When the reading a close was saved from was made. An older version kept none: then nothing is known to have come after it.
  const closeReadAt = pub => Date.parse(pub?.budgetCloseReadAt ?? pub?.paydayTransferReadAt);
  // Card money that left in a saved period, but that the ledger listed only after the last close before this window was read. No close can hold it
  // and each stays as it was saved, so this period takes it off, once: the next close is read after it. Two readings must agree, and the smaller
  // one counts: what those payments add to their period today (`ended` reads it with them and without them), and what that period takes for cards
  // today beyond what its close took; never more than the payments themselves. `rows` names each payment that counts, by its own reference.
  // A period further back than `ended` can still read takes nothing here, as before.
  function lateListedCents(coverage, window, plan, asOf, opts, ended) {
    const packet = currentPeriodActualsPacket(opts), history = opts.periodHistory || opts.earlierCloses;
    const none = { cents: 0, rows: [] };
    const listed = (packet?.transactions || []).filter(tx => tx.firstListedAt && tx.amount > 0 && tx.date < window.start && payingSidePayment(tx));
    if (!listed.length || !Array.isArray(history)) return none;
    const closes = history.map(record => record?.content).filter(content => content?.kind === 'closing' && content.publication && content.period?.end < window.start);
    const readAt = closeReadAt(closes.find(content => addDays(content.period.end, 1) === window.start)?.publication);
    // A window that has its own close took only what was listed when that close was read; the rest comes off after it.
    const ownRead = closeReadAt(history.find(record => record?.content?.kind === 'closing' && record.content.period?.start === window.start)?.content.publication);
    const cameLate = tx => Date.parse(tx.firstListedAt) > readAt && !(Date.parse(tx.firstListedAt) > ownRead);
    const sum = (view, ...keys) => keys.reduce((total, key) => total + (savingsCents(view?.predictedEndingBalanceTerms?.[key] || 0, true) || 0), 0);
    // What a period takes for cards beyond their minimums; for the line of credit that is held cash.
    const term = view => sum(view, 'manualCardPaymentBeyondMinimum', 'heldOutflowSpending');
    // With the payments no card is known for: a close keeps them as card money.
    const taken = view => {
      const credit = view && periodCardCreditByPeriod.get(view)?.credit, extra = sum(view, 'manualCardPaymentBeyondMinimum');
      return term(view) + (credit ? Math.max(0, unidentifiedPaymentCents(credit, false, view, opts) - payDownUnidentifiedCents(extra, credit, coverage, view)) : 0);
    };
    // Where a purchase or a bill of that period has gone since, the close took its money off already.
    const counted = view => sum(view, 'householdBudgetHold', 'assignedBills');
    // The payment itself coming back, told by the bank's own words for a card payment (or by the line of credit). A shop's or a card's refund that a
    // note files under the card is none.
    const returns = packet.transactions.filter(tx => tx.amount < 0 && tx.pending === false && tx.date <= window.end && householdCashLocationId(tx)
      && (tx.cardPaymentIdentity === true || tx.tdCardPaymentIdentity === true || payingSidePayment(tx)?.cardId === 'heloc'
        || tx.internalTransferIdentity === true && !!payingSidePayment(tx)?.cardId));
    // Payments whose card the ledger does not name but Forecast has found (OD-044).
    const known = new Set((coverage?.payDownPaid || []).concat(coverage?.payDownEarlyMinimum || [], coverage?.payDownBeyondMinimum || []).map(row => row.ref).filter(Boolean));
    // A payment listed again with a date across payday is gone from the close that took it: what the close beside it took and that period no longer
    // takes, but for what came late there itself. Only where the date moved by days, and only for the whole payment.
    const vacated = new Map(), moved = new Map(), days = (from, to) => Math.abs(Date.parse(from) - Date.parse(to)) / 864e5;
    const lateIn = period => listed.filter(tx => tx.date >= period.start && tx.date <= period.end && cameLate(tx));
    const movedFrom = tx => closes.some(({ period, publication: pub }) => {
      if (tx.date >= period.start && tx.date <= period.end || Math.min(days(tx.date, period.start), days(tx.date, period.end)) > 3) return false;
      if (!vacated.has(period.start)) {
        const now = ended(period, opts), own = !pub.paydayTransferDate && Number.isFinite(pub.closeStackSurplus?.amount) && Number.isFinite(pub.balanceAfterDeductions)
          ? Math.round((pub.balanceAfterDeductions - pub.closeStackSurplus.amount) * 100) : 0;
        vacated.set(period.start, now ? term(pub) + own - Math.max(0, taken(now) - lateIn(period).reduce((sum, row) => sum + savingsCents(row.amount, true), 0)) : 0);
      }
      const cents = savingsCents(tx.amount, true);
      if (vacated.get(period.start) < cents) return false;
      vacated.set(period.start, vacated.get(period.start) - cents);
      moved.set(period.start, (moved.get(period.start) || 0) + cents);
      return true;
    });
    const again = new Set(closes.flatMap(({ period }) => lateIn(period)).filter(movedFrom));
    return closes.reduce((total, { period, publication: pub }) => {
      let late = lateIn(period).filter(tx => !again.has(tx));
      if (!late.length) return total;
      // A payday transfer is that period's Surplus, also before a record of it is saved.
      const sentOn = pub.paydayTransferDate ? pub.balanceAfterDeductions : paydayTransferSurplus({ start: period.start, end: period.end, lookback: true }, plan, asOf, opts)?.amount;
      const surplus = sentOn ?? (pub.closeStackSurplus?.basis === 'period-formula' ? pub.closeStackSurplus.amount : null);
      if (!Number.isFinite(surplus) || !Number.isFinite(pub.balanceAfterDeductions)) return total;
      const now = ended(period, opts);
      if (!now) return total;
      const all = taken(now);
      // Of a transfer only that is open which it moved beyond what the period leaves today, whatever its terms were.
      // A minimum whose price the plan has changed since is no bill that has gone: where the card rule reads this period, it takes the saved price.
      const repriced = !periodCardCreditByPeriod.get(now)?.namedRefs ? 0 : (pub.bills || []).reduce((cents, row) => {
        const today = row?.kind === 'obligation' && (plan.obligations || []).some(one => one?.id === row.id && one.debtId && one.debtId !== 'mortgage')
          ? (now.bills || []).filter(one => one.id === row.id && one.date === row.date) : [];
        return today.length === 1 ? cents + (savingsCents(row.planned, true) || 0) - (savingsCents(today[0].planned, true) || 0) : cents;
      }, 0);
      const open = sentOn != null ? Math.round((surplus - now.balanceAfterDeductions) * 100) + all - term(now)
        : all - term(pub) - Math.round((pub.balanceAfterDeductions - surplus) * 100) - Math.max(0, counted(pub) - counted(now) - repriced) + (moved.get(period.start) || 0);
      const nameless = new Set((periodCardCreditByPeriod.get(now)?.credit?.unconfirmedPayments || []).map(row => CardPeriodMovement.payerCoverageRefOf(row)));
      late = late.filter(tx => payingSidePayment(tx)?.cardId || nameless.has(tx.coverageRef) || known.has(tx.coverageRef));
      // One that came back since never left for good: each such credit takes the last of them with it.
      for (const back of returns.filter(tx => tx.date > period.end || Date.parse(tx.firstListedAt) > readAt)) {
        const at = late.findLastIndex(tx => tx.amount === -back.amount && tx.date <= back.date && householdCashLocationId(tx) === householdCashLocationId(back));
        if (at >= 0) late.splice(at, 1);
      }
      const amount = late.reduce((cents, tx) => cents + savingsCents(tx.amount, true), 0);
      if (!(amount > 0)) return total;
      // A late Bills payment may be assigned to a minimum that the saved
      // period had already settled from Savings. It changes the *effective*
      // cost of that minimum, not the beyond-minimum term. Retain the
      // old admission and require the exact paid occurrence and both payer legs.
      if (!(open > 0)) {
        const tx = late.length === 1 && late[0];
        const card = tx && payingSidePayment(tx);
        const terms = pub.predictedEndingBalanceTerms, nowTerms = now.predictedEndingBalanceTerms;
        const same = ['periodIncome', 'householdBudgetHold', 'savingsItemSpending', 'heldOutflowSpending'].every(key =>
          Number(terms?.[key] || 0) === Number(nowTerms?.[key] || 0));
        const posted = row => row?.pending === false && row.savingsPostingEvidence === 'posted'
          && !!row.coverageRef && !row.contradictoryEvidence && !row.pendingPostedAmbiguous
          && !row.pendingPostedDuplicate && !row.isGroup && row.parentId == null && row.currency === 'cad';
        if (tx && posted(tx) && householdCashLocationId(tx) === BILLS_ACCOUNT_ID
          && card?.cardId && card.trust === 'calculated' && !card.reason && coverage.status === 'ready'
          && sentOn == null && surplus === pub.balanceAfterDeductions && terms && nowTerms && same
          && ['periodIncome', 'assignedBills', 'householdBudgetHold'].every(key => Number.isFinite(terms[key]))
          && Math.round((pub.balanceAfterDeductions - now.balanceAfterDeductions) * 100) === amount) {
          const nominal = sum(pub, 'periodIncome') - sum(pub, 'assignedBills', 'householdBudgetHold',
            'savingsItemSpending', 'heldOutflowSpending', 'manualCardPaymentBeyondMinimum', 'cardRepaymentAdjustment');
          const offset = savingsCents(pub.balanceAfterDeductions, true) - nominal;
          const matches = (coverage.payments || []).filter(payment => payment.status === 'reconciled' && !payment.reversed
            && (payment.sentOn || payment.date) === tx.date && savingsCents(payment.amount) === amount
            && payment.minimumOccurrences?.length === 1 && savingsCents(payment.minimumOccurrences[0].amount) > 0
            && savingsCents(payment.minimumOccurrences[0].amount) <= amount);
          const part = matches.length === 1 && matches[0].minimumOccurrences[0];
          const obligation = part && (plan.obligations || []).find(row => row.id === part.obligationId && row.debtId === card.cardId);
          const bill = obligation && (pub.bills || []).filter(row => row.id === part.obligationId
            && (row.scheduledDate || row.date) === part.scheduledDate && row.status === 'PAID' && row.settlement === 'represented'
            && savingsCents(row.actual) === savingsCents(row.planned) && savingsCents(row.actual) === offset);
          if (bill?.length === 1 && offset >= amount) {
            // The saved occurrence fixes its price; a later plan edit is not
            // evidence that either posted leg paid less (or more) in December.
            // Admit only the exact reallocations of this one price change.
            const fields = ['assignedBills', 'manualCardPaymentBeyondMinimum', 'cardRepaymentAdjustment'];
            const currentBill = (now.bills || []).filter(row => row.id === part.obligationId
              && (row.scheduledDate || row.date) === part.scheduledDate);
            const price = currentBill.length === 1 ? savingsCents(currentBill[0].planned) : null;
            let proofPlan = plan;
            if (price === offset || price == null) {
              if (savingsCents(part.amount) !== amount || !fields.every(key => sum(pub, key) === sum(now, key))) return total;
            } else {
              const change = price - offset;
              const sameOtherBills = pub.bills.length === now.bills.length && pub.bills.every(saved => {
                const found = now.bills.filter(row => row.id === saved.id && (row.scheduledDate || row.date) === (saved.scheduledDate || saved.date));
                return found.length === 1 && (saved === bill[0] || savingsCents(found[0].planned) === savingsCents(saved.planned));
              });
              if (!sameOtherBills || !Number.isSafeInteger(price) || price <= 0
                || sum(now, 'assignedBills') - sum(pub, 'assignedBills') !== change
                || sum(now, 'manualCardPaymentBeyondMinimum') - sum(pub, 'manualCardPaymentBeyondMinimum') !== Math.max(0, -change)
                || sum(now, 'cardRepaymentAdjustment') - sum(pub, 'cardRepaymentAdjustment') !== -Math.max(0, change)
                || obligation.fixedInterestMinimum != null || obligation.amountSchedule != null) return total;
              // A single-day amount term applies to this original scheduled
              // date alone. This local proof plan is never the served plan;
              // it does not change a current or future minimum, nor a record.
              proofPlan = { ...plan, obligations: plan.obligations.map(row => row === obligation ? { ...row,
                amountSchedule: [{ from: part.scheduledDate, until: addDays(part.scheduledDate, 1), amount: bill[0].planned }] } : row) };
            }
            const savedRead = closeReadAt(pub);
            if (!Number.isFinite(savedRead)) return total;
            const allocation = reconcileCardPurchases(packet.transactions, { plan, asOf, packet, debts: opts.debts, paymentDiagnostics: true });
            const allocations = allocation?.paymentAllocations;
            const paired = payer => packet.transactions.filter(row => posted(row) && row.amount < 0
              && String(row.atlasAccountId || row.account) === card.cardId && savingsCents(-row.amount) === savingsCents(payer.amount)
              && allocations?.get(row.coverageRef)?.status === 'reconciled' && allocations?.get(row.coverageRef)?.kind === 'payment' && !allocations?.get(row.coverageRef)?.reason
              && allocations.payerRefFor?.(row.coverageRef) === payer.coverageRef);
            const old = packet.transactions.filter(row => posted(row) && row.accountRole === 'household-reserve'
              && row.date >= period.start && row.date <= tx.date && payingSidePayment(row)?.cardId === card.cardId && payingSidePayment(row)?.trust === 'calculated' && !payingSidePayment(row)?.reason
              && (!row.firstListedAt || Date.parse(row.firstListedAt) <= savedRead) && savingsCents(row.amount) === offset
              && paired(row).length === 1 && (!paired(row)[0].firstListedAt || Date.parse(paired(row)[0].firstListedAt) <= savedRead));
            if (!old.length || paired(tx).length !== 1) return total;
            // Re-run just the already-known old card allocation. The saved bill
            // establishes the occurrence and amount, but its record has no payer ID.
            const afterCloseRefs = new Set(packet.transactions.filter(row => Date.parse(row.firstListedAt) > savedRead).map(row => row.coverageRef));
            // Even if an issuer has no listing timestamp, its exact accepted
            // paired debit arrived after the close; do not replay half of it.
            for (const row of packet.transactions) if (afterCloseRefs.has(allocations?.payerRefFor?.(row.coverageRef))) afterCloseRefs.add(row.coverageRef);
            const before = packet.transactions.filter(row => row.date <= period.end && !afterCloseRefs.has(row.coverageRef));
            const beforeIds = new Set(before.filter(row => row.id != null).map(row => String(row.id)));
            const priorPacket = { ...packet, transactions: before, representedActuals: (packet.representedActuals || []).filter(entry => {
              if (!entry) return false;
              const ids = entry.transactionIds || [entry.transactionId];
              return ids.length && ids.every(id => id != null && beforeIds.has(String(id)));
            }) };
            const priorOpts = { plan: proofPlan, asOf, packet: priorPacket, debts: opts.debts };
            const prior = reconcileCardPurchases(before, { ...priorOpts, closeFunding: true });
            const priorPairs = reconcileCardPurchases(before, { ...priorOpts, paymentDiagnostics: true });
            const current = reconcileCardPurchases(packet.transactions, { plan: proofPlan, asOf, packet, debts: opts.debts, closeFunding: true });
            const owns = (book, pairs, payer, receipt, cents) => {
              const debit = book?.closeDebits?.get(payer.coverageRef);
              const parts = debit?.minimumParts;
              return book?.publication?.status === 'ready' && parts?.length === 1 && debit.account === card.cardId
                && parts[0].obligationId === part.obligationId && parts[0].scheduledDate === part.scheduledDate
                && savingsCents(parts[0].amount) === cents && !parts[0].carried
                && pairs?.paymentAllocations?.get(receipt.coverageRef)?.status === 'reconciled'
                && !pairs.paymentAllocations.get(receipt.coverageRef)?.reason
                && pairs.paymentAllocations.payerRefFor?.(receipt.coverageRef) === payer.coverageRef;
            };
            const oldProof = old.filter(payer => owns(prior, priorPairs, payer, paired(payer)[0], offset));
            if (oldProof.length === 1 && owns(current, allocation, tx, paired(tx)[0], amount)) return { cents: total.cents + amount, rows: total.rows.concat(late) };
          }
        }
        return total;
      }
      const without = ended(period, { ...opts, cardCoverageReuse: undefined, currentPeriodActuals: { ...packet, transactions: packet.transactions.filter(tx => !late.includes(tx)) } });
      const cents = Math.max(0, Math.min(open, amount, all - taken(without)));
      return cents > 0 ? { cents: total.cents + cents, rows: total.rows.concat(late) } : total;
    }, none);
  }
  // The minimums due in this window that a pay-down card's earlier Bills payments met: `cents`, and `counted`, the part the period
  // the money left really took off. A period with a saved close took what that close says (its card term, plus what its Surplus
  // lost to payments no card was known for), never what today's evidence would say; without one, today's view of it takes it all.
  function withEarlyPaid(terms, coverage, window, plan, history, asOf, opts) {
    // A payment from Savings cost no period anything, so all of it counts; not while its card has a row To confirm: it may be coming back.
    const rows = (coverage?.payDownEarlyMinimum || []).filter(row => row.date < window.start && row.due >= window.start && row.due <= window.end
      && !(row.savings && coverage.unconfirmedCards?.some(card => card.cardId === row.account)));
    // A payment of this window that repaid older debt met this much of its minimum: an earlier period took it off as well.
    const met = (coverage?.olderMetMinimum || []).filter(row => row.start === window.start);
    if (!terms || !rows.length && !met.length) return terms;
    const cents = value => savingsCents(value, true) || 0, room = new Map(), earlyPaid = new Map(), tookOf = new Map();
    // A payment the ledger listed only after a close was read is not in what that close took, nor owed by it (lateListedCents takes it off).
    const listed = (currentPeriodActualsPacket(opts)?.transactions || []).filter(tx => tx.firstListedAt && tx.amount > 0);
    const closesAt = day => (Array.isArray(history) ? history : []).filter(record => record?.content?.kind === 'closing'
      && record.content.period?.start <= day && record.content.period.end >= day);
    const after = (tx, closes) => closes.some(({ content }) => Date.parse(tx.firstListedAt) > closeReadAt(content.publication));
    const isLate = row => listed.some(tx => tx.coverageRef === row.ref && after(tx, closesAt(row.date)));
    for (const row of rows) {
      const cycle = spendingCycle(plan, row.date);
      if (!cycle) return terms;
      if (!room.has(cycle.start)) {
        const closes = closesAt(row.date), inTime = coverage.payDownEarlyMinimum.filter(r => !listed.length || !isLate(r));
        const lateOn = r => (listed.length ? listed.filter(tx => tx.date === r.date && payingSidePayment(tx)?.cardId === r.account && after(tx, closes)) : [])
          .reduce((sum, tx) => sum + tx.amount, 0);
        const inCycle = list => (list || []).filter(r => r.date >= cycle.start && r.date <= cycle.end).reduce((sum, r) => sum + cents(r.amount) - cents(r.repaid || 0), 0);
        const owed = inCycle(inTime.map(r => (r.bought ? { ...r, amount: r.amount - r.bought } : r))) + inCycle((coverage.payDownBeyondMinimum || []).filter(r => r.ahead !== true && !r.backOn)
          .map(r => ({ ...r, amount: Math.max(0, r.amount - lateOn(r)) })));
        room.set(cycle.start, !closes.length ? Infinity : Math.min(...closes.map(({ content: { period, publication: pub } }) => {
          if (pub?.closeStackSurplus?.basis === 'posted-payday-transfer') return Infinity;
          // An older build saved no figure of its own: the payday transfer the page proves for that period says the same.
          if (pub && !pub.closeStackSurplus && paydayTransferSurplus({ start: period.start, end: period.end, lookback: true }, plan, asOf, opts)) return Infinity;
          if (pub?.originalClose) pub = { ...pub, ...pub.originalClose }; // before a later transfer correction: what the close itself took off
          if (!Number.isFinite(pub?.closeStackSurplus?.amount) || !Number.isFinite(pub.balanceAfterDeductions)) return 0;
          const took = cents(pub.predictedEndingBalanceTerms?.manualCardPaymentBeyondMinimum) + Math.round((pub.balanceAfterDeductions - pub.closeStackSurplus.amount) * 100);
          tookOf.set(cycle.start, Math.min(took, tookOf.get(cycle.start) ?? took));
          return Math.max(0, inCycle(inTime) - Math.max(0, owed - took));
        })));
      }
      const counted = row.savings ? cents(row.amount) : listed.length && isLate(row) ? 0 : Math.min(cents(row.amount) - cents(row.repaid || 0), room.get(cycle.start));
      if (!row.savings) room.set(cycle.start, room.get(cycle.start) - counted);
      earlyPaid.set(String(row.account), (earlyPaid.get(String(row.account)) || []).concat({ date: row.date, due: row.due, cents: cents(row.amount), counted, ref: row.ref, start: cycle.start, took: tookOf.get(cycle.start) ?? 0, untaken: row.savings ? 0 : Math.max(0, cents(row.amount) - cents(row.repaid || 0) - counted),
        ...(row.settlesNothing ? { settlesNothing: true } : {}) }));
    }
    for (const row of met) earlyPaid.set(String(row.account), (earlyPaid.get(String(row.account)) || []).concat({ date: row.date, due: row.due, cents: 0, counted: cents(row.amount) }));
    terms.earlyPaid = earlyPaid;
    return terms;
  }

  // Card payments of an earlier period that the bank gave back in this one: income here, once, when that period lost the money.
  // What that period closed with proves it, by figures every close already keeps: its own card term is not less than what the period
  // takes off today with the payment gone, or its payday transfer moved no more than was left without that money. A close that had
  // already given the money back shows neither, so it is never given a second time.
  function returnedCardCash(coverage, window, income, plan, asOf, opts, periodView) {
    const rows = (coverage?.payDownBeyondMinimum || []).filter(row => row.backRef && row.backOn >= window.start && row.backOn <= window.end);
    // Closes that exist and were not read yet prove nothing.
    const history = opts.periodHistory || opts.earlierCloses;
    if (!rows.length || !history && opts.periodHistoryStatus?.status === 'unavailable') return [];
    const term = view => savingsCents(view.predictedEndingBalanceTerms?.manualCardPaymentBeyondMinimum || 0, true);
    const lost = day => {
      const now = periodView(day);
      if (!now || !(term(now) > 0) || !Number.isFinite(now.balanceAfterDeductions)) return false;
      const closes = (history || []).map(record => record?.content).filter(content => content?.kind === 'closing'
        && content.period?.start <= day && content.period.end >= day).map(content => content.publication);
      const moved = !closes.length && paydayTransferSurplus({ start: now.start, end: now.end, lookback: true }, plan, asOf, opts);
      if (moved) return moved.amount <= now.balanceAfterDeductions;
      return closes.every(pub => pub?.predictedEndingBalanceTerms ? term(pub) >= term(now)
        : !!pub?.paydayTransferDate && Number.isFinite(pub.balanceAfterDeductions) && pub.balanceAfterDeductions <= now.balanceAfterDeductions);
    };
    const packet = currentPeriodActualsPacket(opts)?.transactions || [], counted = new Set(income.map(row => row?.id));
    return rows.flatMap(row => {
      const tx = packet.find(item => item?.coverageRef === row.backRef), id = 'other-income:' + tx?.id;
      if (!tx || counted.has(id) || !lost(row.date)) return [];
      return [{ id, label: row.accountLabel, kind: 'income', date: tx.date, planned: 0, amount: row.amount, actual: row.amount, remaining: 0,
        settlement: 'represented', status: 'received', glanceKind: 'in', movement: row.amount, confidence: 'confirmed', alreadyInCash: true,
        otherIncome: true, incomeClass: 'other', recon: [reconTxFrom(tx, { kind: 'income', reason: 'other-income', includeReason: 'other-income' })] }];
    });
  }

  // The late-listing boundary for proved incoming second pay. A row first listed after the preceding
  // close's read can enter this window once; the next close's later read advances that boundary, never the old record.
  function lateListingHistory(window, opts) {
    const history = opts.periodHistory || opts.earlierCloses;
    if (!Array.isArray(history)) return null;
    const closes = history.map(record => record?.content).filter(content => content?.kind === 'closing' && content.publication && content.period?.end < window.start);
    const last = closes.find(content => addDays(content.period.end, 1) === window.start)?.publication;
    const readAt = Date.parse(last?.budgetCloseReadAt ?? last?.paydayTransferReadAt);
    return Number.isFinite(readAt) ? { closes, readAt } : null;
  }
  // #2509: only the already-qualified second pay is eligible. It keeps its actual scheduled allocation for the old-period
  // reading, but a saved close which had none of this cash must not swallow it. The saved close read sets the cutoff. Cap by the old income increase as well as the independently dated receipts, and never add the source transfer twice.
  function lateListedIncomeRows(window, plan, asOf, opts) {
    const packet = currentPeriodActualsPacket(opts), read = packet?.transactionWindow;
    if (window.role === 'future' || packet?.transactionCoverage !== 'complete' || read?.complete !== true || read.hasMore !== false || read.truncated === true) return [];
    const history = lateListingHistory(window, opts);
    if (!history) return [];
    const { closes, readAt } = history, streams = (plan.income || []).filter(row => row && ['amandaSalary15', 'amandaSalaryMonthEnd'].includes(row.id));
    if (!streams.length) return [];
    const txs = packet.transactions || [], byId = new Map(txs.map(tx => [tx.id, tx])), counts = new Map();
    for (const tx of txs) counts.set(tx.id, (counts.get(tx.id) || 0) + 1);
    const qualify = (tx, cutoff) => tx?.lateListedSecondPay === true && tx.pending === false && tx.savingsPostingEvidence === 'posted' && !tx.coverageCurrencyConflict
      && !tx.contradictoryEvidence && !tx.pendingPostedAmbiguous && tx.accountRole === 'household-cash' && tx.amount < 0
      && counts.get(tx.id) === 1 && listedHere(tx.lateSecondPayListedAt, cutoff);
    function listedHere(value, cutoff) {
      const at = Date.parse(value), day = financialDate(value);
      return Number.isFinite(at) && at > cutoff && savingsDate(day) && day <= asOf && day <= window.end;
    }
    const result = [];
    for (const close of closes) {
      const { period, publication: pub } = close;
      if (close.closingState === 'provisional' || !Array.isArray(pub.income) || !Number.isFinite(pub.incomeTotal)
          || !Number.isFinite(pub.closeStackSurplus?.amount) || !Number.isFinite(pub.balanceAfterDeductions)) continue;
      const ownRead = Date.parse(pub.budgetCloseReadAt ?? pub.paydayTransferReadAt);
      if (!Number.isFinite(ownRead)) continue;
      const cutoff = Math.max(readAt, ownRead), inPeriod = d => d >= period.start && d <= period.end;
      // Captured income rows retain their IDs, not the transient lateListedIncome flag. A different occurrence already carried
      // into this saved period cannot offset this occurrence's newly proved pay.
      const inside = (row, stream) => row && (row.id === stream.id || String(row.id).startsWith(stream.id + ':'))
        && !row.lateListedIncome && !String(row.id).startsWith(stream.id + ':late-listed:');
      let movedExtra = pub.closeStackSurplus.basis === 'posted-payday-transfer'
        ? Math.max(0, Math.round((pub.closeStackSurplus.amount - pub.balanceAfterDeductions) * 100)) : 0;
      if (!['posted-payday-transfer', 'period-formula'].includes(pub.closeStackSurplus.basis)) continue;
      for (const stream of streams) {
        const partsByOccurrence = new Map();
        const bucket = date => {
          if (!partsByOccurrence.has(date)) partsByOccurrence.set(date, { cash: new Map(), source: 0, dates: [] });
          return partsByOccurrence.get(date);
        };
        // One represented deposit can have several proved parts. Each local id can only contribute once.
        for (const entry of packet.representedActuals || []) if (entry.id === stream.id && inPeriod(entry.date) && entry.pending !== true && entry.actual < 0) {
          const rows = (entry.transactionIds || [entry.transactionId]).map(id => byId.get(id));
          if (!rows.length || rows.some(tx => !tx || !(tx.amount < 0) || counts.get(tx.id) !== 1)
              || new Set(rows).size !== rows.length || rows.reduce((sum, tx) => sum + (savingsCents(-tx.amount) || 0), 0) !== savingsCents(-entry.actual)) continue;
          for (const tx of rows) if (qualify(tx, cutoff)) { const b = bucket(entry.date); b.cash.set(tx.id, savingsCents(-tx.amount)); b.dates.push(financialDate(tx.lateSecondPayListedAt)); }
        }
        for (const tx of txs) if (tx.salaryDepositStream === stream.id && tx.salaryDepositAtPayday === true && !tx.salaryDepositUnproven
            && inPeriod(tx.salaryDepositPayday) && qualify(tx, cutoff)) {
          const b = bucket(tx.salaryDepositPayday); b.cash.set(tx.id, savingsCents(-tx.amount)); b.dates.push(financialDate(tx.lateSecondPayListedAt));
        }
        for (const [key, receipt] of Object.entries(packet.salarySourceReceipts || {})) {
          const date = key.slice(stream.id.length + 1);
          if (!key.startsWith(stream.id + '@') || !inPeriod(date) || !(receipt.actual < 0)) continue;
          const late = (receipt.lateListedParts || []).filter(part => part.amount > 0 && listedHere(part.listedAt, cutoff));
          if (late.length) { const b = bucket(date); b.source = Math.min(savingsCents(-receipt.actual), late.reduce((sum, part) => sum + savingsCents(part.amount), 0)); b.dates.push(...late.map(part => financialDate(part.listedAt))); }
        }
        if (!partsByOccurrence.size) continue;
        // A deposit from the employer and the move into Bills may be the same money; use the greater of the two proved readings, not their sum.
        const proved = [...partsByOccurrence.values()].reduce((sum, b) => sum + Math.max(b.source, [...b.cash.values()].reduce((n, v) => n + v, 0)), 0);
        if (!(proved > 0)) continue;
        const old = pub.income.filter(row => inside(row, stream)).reduce((sum, row) => sum + savingsCents(calendarIncomeContribution(row)), 0);
        const ended = { start: period.start, end: period.end, id: 'late-income:' + period.start + ':' + stream.id };
        const now = (calendarIncomeSections(plan, asOf, [ended], opts)[ended.id] || []).filter(row => inside(row, stream) && row.actual < 0)
          .reduce((sum, row) => sum + savingsCents(-row.actual), 0);
        const difference = Math.min(proved, Math.max(0, now - old));
        const cents = Math.max(0, difference - movedExtra); movedExtra = Math.max(0, movedExtra - difference);
        if (!(cents > 0)) continue;
        const date = [...partsByOccurrence.values()].flatMap(b => b.dates).sort().at(-1);
        result.push({ id: stream.id + ':late-listed:' + period.start, label: stream.label, date: date < window.start ? window.start : date,
          kind: 'income', incomeClass: 'amanda', amount: cents / 100, actual: -cents / 100, planned: 0, remaining: 0,
          status: 'received', settlement: 'represented', confidence: 'confirmed', alreadyInCash: true, lateListedIncome: true });
      }
    }
    return result;
  }
  function calendarPeriodWaterfalls(plan, asOf, alloc, plans, debts, opts) {
    let lateMinimums;
    opts = opts || {};
    const windows = opts.periodWindows || operatingPayPeriodWindows(plan, asOf);
    if (!windows.length) return { calendarPeriods: [], activeCalendarPeriodId: null };
    const nextMinimumWindow = windows.find(window => window.role === 'future');
    const cardCoverageReuse = cardCoverageHolderFor(plan, asOf, opts);
    const calendarOpts = Object.assign({}, opts, { periodWindows: windows, cardCoverageReuse });
    // All windows in this synchronous publication ask the same immutable
    // observation for the one card book. The answer (including null) lives
    // only in this invocation, never across observations or overrides.
    let oneCardBook, cardBookRead=false;
    const cardBook=()=>{if(!cardBookRead){oneCardBook=lookup.cardRuleBooks(plan,asOf,debts,opts);cardBookRead=true;}return oneCardBook;};
    let activeBillsReading;
    const cardCoverage = probeCardCoverage(plan, asOf, calendarOpts);
    const scopedRefresh = calendarOpts.cardLiveOverlay?.scopedCardRefresh === true
      && cardCoverage.status === 'unavailable';
    const independent = scopedRefresh && independentCardPlan(cardCoverage);
    const scopedCards = scopedRefresh && cardCoverage.cardMinimumPayments?.status !== 'unavailable'
      ? cardCoverage.refreshHoldCards || [] : [];
    // SEAM1 (Amendment 3.1-1): the calculation names the cards each unresolved row touches.
    const affectedScopeKnown = Array.isArray(cardCoverage.holdAffectedCards)
      && cardCoverage.cardMinimumPayments?.status !== 'unavailable';
    const calendar = calendarBillSections(plan, asOf, calendarOpts);
    // ATLAS-077: the bill-load arms below only see plan bills. An
    // obligation whose effective occurrence amount is unknown (after
    // statement replacement, before coercion — the scheduledAmountState
    // detector) emits no section row at all, so without this arm the
    // window's bill load silently sums the known rows and publishes a
    // trusted understated total. Unknown bill/obligation amounts in a
    // window make that window's load unknown, on the same terms as the
    // S1 bill arm: commitments never enter the bill load and stay out;
    // the incumbent exclusions are mirrored (disabled rows,
    // savings-funded bills, non-joint rows, and capitalising/non-cash
    // obligations, whose cash minimums are the card-minimum state's
    // own territory).
    const scheduledLoadUnknowns = (() => {
      const span = coveringSpan(windows);
      if (!span) return [];
      const disabledIds = new Set(opts.disabled || []);
      return scheduledAmountUnknowns(plan, span.start, span.end, opts)
        .filter(u => {
          if (disabledIds.has(u.id)) return false;
          if (u.carrier === 'bill') {
            const b = (plan.bills || []).find(row => row && row.id === u.id);
            if (b && (isSavingsFundedPaydayBill(b, plan)
              || billOffPaydayWaterfall(b, plan))) return false;
            return true;
          }
          if (u.carrier === 'obligation') {
            const o = (plan.obligations || []).find(row => row && row.id === u.id);
            // A capitalising row's interest never leaves cash, but its
            // cash minimum does: an unknown cash leg withholds the load
            // like any unknown amount, never a silent known zero.
            // An unknown obligation amount withholds exactly when its known
            // amount would load: expandEvents deducts every obligation event
            // from joint cash (a jointCash flag is a bill contract only), so
            // a jointCash:false row's unknown is not dropped here.
            if (o && !u.cashMinimum && (o.nonCash || o.effect === 'capitalise')) return false;
            return true;
          }
          return false;
        });
    })();
    // Removing a planned savings cost from paycheck Bills cannot release its
    // unfunded cash into internal carry, extra debt or major purchases.
    // Read the same native expenses from today's opening so only earned
    // reserve backing offsets them; keepRepresented is deliberately absent.
    const annualSavingsBills = (plan.bills || []).filter(b => isSavingsFundedPaydayBill(b, plan));
    const annualSavingsUnknown = annualSavingsBills.some(b => billNeedsDate(b) || (billPricedPerOccurrence(b)
      ? outflowDates(b, asOf, coveringSpan(windows).end)
        .some(date => billOccurrenceRequirementUnknown(b, date, value => savingsCents(value) != null))
      : scheduledInputState(b, 'bill').amountUnknown || savingsCents(scheduledAmountValue(b.amount)) == null));
    const annualSavingsEvents = annualSavingsBills.length
      ? expandEvents(plan, asOf, coveringSpan(windows).end, { ...opts, keepRepresented: false })
        .filter(e => isSavingsFundedPaydayBillEvent(e, plan)) : [];
    // A payday snapshot predates represented payments inside its interval.
    // Today's reserve stock cannot reconstruct their historical cash split.
    // Keep those occurrences to qualify carry; their expense is already in
    // the native observed opening and must not be replayed from that opening.
    const annualSavingsHistory = annualSavingsBills.length
      ? expandEvents(plan, coveringSpan(windows).start, asOf, { ...opts, keepRepresented: true })
        .filter(e => isSavingsFundedPaydayBillEvent(e, plan)) : [];
    const representedSavings = representedKeySet(plan, opts, asOf);
    const observedSavings = representedActualMap(opts);
    // S1 repair (Systems Review 2026-10-15, PR #620 blocker 1): the Savings
    // ledger's goal payments, read from the same backing context recommend
    // computed for this plan, so a goal bill Budget deducts inside a
    // period's bill load can be restored to that period's available
    // remainder here — where the sweep is published — instead of only
    // inside Savings after Budget has consumed its own remainder. When
    // the context is absent the combined closing projection cannot run
    // either, and no restoration is claimed.
    const goalPayments = [];
    const backingContext = savingsDailyBackingContexts.get(plan);
    if (backingContext && Array.isArray(backingContext.items)) {
      for (const item of backingContext.items) {
        if (!item || !item.event || !savingsDate(item.date)) continue;
        goalPayments.push({ id: item.id, date: cashWalkDate(item.event, asOf) });
      }
    }
    const incomeByWindow = calendarIncomeSections(plan, asOf, windows, opts);
    // ATLAS-026: the incumbent qualified exclusion selectors, computed
    // once per recommend. An occurrence is excluded from reliance only
    // when one of these sets contains it — raw plan-list entries that the
    // selectors do not qualify (a future-dated not-relied-upon entry, a
    // represented entry past its effective date) exclude nothing.
    const qualifiedRepresentedKeys = representedKeySet(plan, opts, asOf);
    const qualifiedNotReliedKeys = notReliedUponKeySet(plan, opts, asOf);
    const liveCurrentBalance = publishedCurrentBalanceAmount(plan, alloc);
    const buffer = opts.targetBuffer != null ? opts.targetBuffer
      : declaredBuffer(plan);
    const priority = debtPriority(plan, debts || []);
    // D4: absorbable is computed per period below, net of that period's
    // held card minimums (billLoadParts), so a held minimum is not counted
    // again as extra-debt room on top of the bill that already holds it.
    const periods = [];
    let previousEnding = null;
    // The seed a carried (carry-forward) opening holds, for the early-receipt
    // legs (earlyReceiptLegMembership): the cash the previous carry was built
    // from, narrowed to the accounts it kept.
    let carriedLegSeed = null;
    // PA-4 (#809 carry-trust redesign, Muse 6535162602 / Atlas 6535096443):
    // the trust of the numeric previousEnding, derived at each assignment
    // from the inputs that carry actually uses. Null whenever no numeric
    // carry exists, so no stale provenance reaches a fallback opening.
    let carryTrust = null;
    // PA-4a-2b: the active seed used the card-matching estimate. Atlas
    // 6538656590 (7): until the sequenced consumer recognises that nature,
    // the projected opening it would seed stays unknown and the typed
    // estimate rides beside the next period, never as its opening.
    let cardMatchSeedEstimated = false, cardMatchOpeningEstimate = null;
    let unavailableOpeningLost = false;
    let cashOnlyUnconfirmed;
    // An invalid declared target or buffer leaves the plan's own inputs
    // unreadable: no projected opening or sweep may be re-derived from the
    // fallback walk (it would read as more cash than the plan allows, with the
    // allocation and cash walk withheld beside it). Audit finding 17.
    let openingChainLost = planInputUnknowns(plan, opts).length > 0;
    const heldCycleStarts = new Set();
    const sectionById = {};
    // Current and future use the estimated payroll. A completed window
    // uses only the same regime's authority to reject a stale schedule.
    const needsProjectedDale = (windows || []).some(w => w && w.end >= DALE_PAYROLL_REGIME_FROM);
    const daleRegime = needsProjectedDale
      ? timelineEstimatedDaleRegime(plan, asOf, opts) : null;
    const daleMaps = daleRegime ? futureTimelineDaleDepositMaps(daleRegime) : null;
    for (const section of calendar.billSections || []) {
      if (section && section.id) sectionById[section.id] = section;
    }
    for (const window of windows) {
      const section = sectionById[window.id] || {
        rows: [], remainingTotal: 0, total: 0,
        start: window.start, end: window.end, id: window.id, label: window.label,
      };
      const role = window.role || 'future';
      const projected = role === 'future';
      const lookback = role === 'lookback';
      let income = incomeByWindow[window.id] || [];
      income = income.concat(returnedCardCash(cardCoverage, window, income, plan, asOf, opts, day => {
        const ended = completedPayPeriodWindows(plan, asOf, 6).find(past => past.start <= day && past.end >= day);
        return ended && calendarPeriodWaterfalls(plan, asOf, alloc, plans, debts, { ...opts, periodWindows: [ended] }).calendarPeriods[0];
      }));
      if (daleMaps && (role === 'future' || role === 'active')
          && window.end >= DALE_PAYROLL_REGIME_FROM) {
        income = applyFutureTimelineDaleIncome(plan, window, income, daleMaps);
      }
      // Finalize historical rows before any dependent totals, trust,
      // identity terms or leftover stages are composed by this printer.
      if (lookback) income = qualifyHistoricalScheduledIncome(income, window, opts).map(row => {
        const sealed = sealHistoricalIncomeRow(row);
        // A completed new-year payroll needs its own history, not the
        // pre-reset schedule used to identify the occurrence. Preserve
        // proved receipts here; a captured close is applied separately.
        if (sealed?.incomeClass === 'dale' && sealed.date >= DALE_PAYROLL_REGIME_FROM
            && daleRegime?.estimatedThrough && sealed.date <= daleRegime.estimatedThrough
            && sealed.actual == null && historicalIncomeRowUnproven(sealed)) {
          return { ...sealed, planned: null, amount: null, remaining: null, movement: null, confidence: 'unknown' };
        }
        return sealed;
      });
      income = income.concat(lateListedIncomeRows(window, plan, asOf, opts));
      // The incumbent assignment/opening exclusions are independent of
      // historical settlement disclosure. Retain that basis while sealing
      // copies for publication; a planned/unknown stamp cannot reassign a
      // bill already excluded by the opening contract.
      const assignedBillRows = section.rows || [];
      const billBacked = lookback ? historicalBillSettlementEvidence(opts) : null;
      const bills = lookback
        ? assignedBillRows.map(row => sealHistoricalBillRow(qualifyHistoricalBillSettlement(row, billBacked)))
        : assignedBillRows;
      // Finding 6: the deducted amount of a completed-period bill reads its
      // qualified, sealed settlement copy, so evidence that historical
      // qualification rejected never changes the deduction. Membership
      // (assignment and opening exclusions) still reads the incumbent row.
      const qualifiedBillCopy = lookback ? new Map(assignedBillRows.map((row, i) => [row, bills[i]])) : null;
      const deductedBillAmount = row => billAssignedAmount(qualifiedBillCopy ? (qualifiedBillCopy.get(row) || row) : row, asOf, opts);
      // A6: an unknown-amount row leaves both bill totals unknown.
      const billRowsUnknown = !lookback && (section.amountUnknown || billRowsAmountUnknown(bills));
      const remainingBills = lookback ? historicalRemainingBills(bills)
        : billRowsUnknown ? null
        : section.remainingTotal != null
        ? section.remainingTotal
        : roundCent(bills.reduce((s, r) => {
          if (!r || r.status === 'PAID' || r.needsDate) return s;
          return s + (r.remaining != null ? Math.abs(Number(r.remaining))
            : Math.abs(Number(r.amount) || 0));
        }, 0));
      const totalBillsThisPeriod = lookback
        ? roundCent(bills.reduce((s, r) => s + periodDisplayedBillAbs(r) + partlyPaidRemainderAbs(r), 0))
        : billRowsUnknown ? null
        : section.total != null
        ? section.total
        : roundCent(bills.reduce((s, r) => {
          if (!r || r.needsDate) return s;
          if (r.movement != null && isFinite(Number(r.movement))) {
            return s + Math.abs(Number(r.movement));
          }
          return s + Math.abs(Number(r.amount) || 0);
        }, 0));
      const budgetOpts = Object.assign({}, opts);
      // Dated opening is not the current operating plan. Role stays
      // anchored to that dated as-of; do not invent a later opening or
      // wall-clock as-of. A later payday window whose opening was the
      // unavailable current period's ending is also not a normal
      // current-looking / future waterfall.
      // Owner decision (Dale, 2026-11-17, #821 6964438984): when today's
      // cash cannot be confirmed, only the current period is withheld. A
      // later period still publishes its own income, bills, Household and
      // Balance After Deductions, none of which needs an opening, tagged
      // estimated. Its opening stays unknown (openingChainLost), so every
      // opening-dependent close, carry and sweep stays unknown with it.
      // Only a cash-only problem releases a later period: an unresolved
      // income occurrence or card minimum reaches that period's own income,
      // bills and Household, so every period stays withheld exactly as before.
      // #2196: an opening unknown only because a required account reads a day behind keeps the
      // active period's independent figures; the opening chain is lost exactly as above, so a
      // later period is the same cash-only estimate and nothing is walked from the missing cash.
      const lagOpening = opts.operatingPlan !== 'unavailable' && opts.openingCash?.status === 'unavailable'
        && opts.openingCash.lagOnly === true;
      if ((opts.operatingPlan === 'unavailable' || lagOpening) && role === 'future' && unavailableOpeningLost
          && cashOnlyUnconfirmed === undefined) {
        cashOnlyUnconfirmed = opts.incomeReconciliation?.status !== 'unavailable'
          && cardMinimumState(plan, asOf, opts).status !== 'unavailable';
      }
      const unconfirmedOpeningFuture = (opts.operatingPlan === 'unavailable' || lagOpening)
        && role === 'future' && unavailableOpeningLost && cashOnlyUnconfirmed === true;
      const planUnavailable = opts.operatingPlan === 'unavailable' && !unconfirmedOpeningFuture
        && (role === 'active' || (role === 'future' && unavailableOpeningLost));
      if (role === 'lookback') {
        if (window.cycle) budgetOpts.cycle = window.cycle;
      } else if (planUnavailable) {
        // Dated opening is not the current operating plan. Do not publish
        // this as-of's spending cycle, planned payday dollars, or reserve
        // hold as today's waterfall, and do not invent a later cycle.
        budgetOpts.skipHold = true;
      } else {
        const seedAsOf = role === 'future' || window.start === opts.paydayViewAsOf ? window.start : asOf;
        const picked = uniqueSpendingCycle(plan, seedAsOf, heldCycleStarts);
        if (picked.alreadyHeld) {
          budgetOpts.skipHold = true;
        } else if (picked.unresolved || !picked.cycle) {
          budgetOpts.unresolvedCycle = true;
        } else {
          budgetOpts.cycle = picked.cycle;
        }
      }
      // An ambiguity confined to individual receipts of fully named
      // payments cannot change independently observed category spending.
      if (role === 'active' && scopedRefresh && independent?.start !== window.start) {
        budgetOpts.scopedCardCategories = scopedCards.filter(card => card.periodStart === budgetOpts.cycle?.start)
          .map(card => card.budgetRow);
        // Without exact-card proof, hold the planning terms as before.
        // A payment-destination-only gap cannot change qualified category
        // spending; mixed or unknown issues keep the existing Spent hold.
        // SEAM1 (Amendment 3.1-1): a hold whose affected cards are published is not shared; the
        // held cards' own purchases are partitioned below, every other category keeps its figures.
        budgetOpts.sharedCardRefresh = scopedCards.length === 0 && !affectedScopeKnown;
        budgetOpts.sharedCardPaymentDestinationOnly = budgetOpts.sharedCardRefresh
          && cardCoverage.issues?.length > 0
          && cardCoverage.issues.every(row => row.code === 'coverage-payment-destination-unconfirmed');
      }
      // SEAM1 (Amendment 3.1-1; pp. 3, 8, 22): a card held by its own unresolved row contributes none of
      // its purchases to complete Budget figures. Its categories publish a labelled known subtotal and an
      // open reserve; every other card and category keeps its own figures. The same rule on both paths.
      if (role === 'active' && !budgetOpts.skipHold && !budgetOpts.sharedCardRefresh
          && Array.isArray(cardCoverage.holdAffectedCards)) {
        const held = cardCoverage.holdAffectedCards.filter(card => card.spending
          && card.periods.some(start => start === null || start === window.start)).map(card => card.cardId);
        if (held.length) {
          budgetOpts.excludedDisplayCards = new Set(held);
          budgetOpts.partitionHeldCards = true;
        }
      }
      if (role === 'active' && !budgetOpts.skipHold) {
        const input = currentPeriodActualsPacket(opts);
        // A sole minimum-amount gap cannot invalidate dated purchases or
        // their targets. The separate minimum and close stay held.
        if (budgetOpts.sharedCardRefresh && cardCoverage.issues?.length
            && cardCoverage.issues.every(issue => issue.code === 'coverage-minimum-amount-unknown')
            && input?.transactionCoverage === 'complete' && input.pendingCoverage === 'complete'
            && input.observationAsOf === asOf
            && (input.transactions || []).filter(isRevolvingCardAccount).every(tx => {
              const sync = input.syncEvidence?.filter(row => row.id === tx.account);
              return sync?.length === 1 && sync[0].syncEvidence === 'proven' && !sync[0].reason && !sync[0].cardLagDays;
            })) budgetOpts.sharedCardRefresh = false;
        // Most cycles have no ambiguous category to partition. The full
        // payer publication is needed early only when such a debit exists.
        if (input?.transactions?.some(tx => tx?.pending === false && tx.amount > 0
            && tx.accountRole === 'household-cash' && tx.date >= window.start && tx.date <= asOf
            && payingSidePayment(tx)?.cardId === null)) {
          budgetOpts.budgetPayerEvidence = periodCardCredit(plan, debts, asOf, window,
            { ...opts, readBudgetPayerEvidence: true });
        }
      }
      const budget = budgetOpts.skipHold
        ? {
          items: [], hold: 0, spentReady: false,
          spendingCycle: null, cycleUnresolved: false,
        }
        : calendarHouseholdBudget(
          plan, asOf, window.start, window.end, role, budgetOpts);
      // CORE1 (scope 1; Amendment 3.1-1): the same ledger reading with no card hold applied, kept for the page's display
      // figures only (publishStackSummary). The held reading above still decides every cash, permission and close term.
      const coreUnheldBudget = role === 'active' && !budgetOpts.skipHold && !planUnavailable
        ? (budgetOpts.sharedCardRefresh || budgetOpts.excludedDisplayCards || budgetOpts.scopedCardCategories?.length
          ? calendarHouseholdBudget(plan, asOf, window.start, window.end, role, { ...budgetOpts,
            sharedCardRefresh: false, sharedCardPaymentDestinationOnly: false, scopedCardCategories: undefined,
            excludedDisplayCards: undefined, partitionHeldCards: false })
          : budget) : null;

      // An unidentified pending credit is neither an accepted refund nor a
      // purchase. Reuse Forecast's purchase breakdown only for presentation.
      // Keep the original hold, spending permission and deduction inputs.
      let displayBudgetReserve = null, displayPlan = null;
      let independentPurchaseCards;
      function displayBudgetItems() {
        const gap = cardCoverage.pendingCreditDisplay || cardCoverage.pendingCreditPeers;
        if (!budgetOpts.sharedCardRefresh || (gap && gap.start !== window.start)
            || budget.spendingCycle?.start !== window.start || !budget.scopedCardBudgetHold
            || budget.coverageLost || budget.targetsInvalid || budget.ledgerTargetWithheld
            || cardCoverage.cardMinimumPayments?.status === 'unavailable') return budget.items;
        const input = currentPeriodActualsPacket(budgetOpts);
        if (input?.transactionCoverage !== 'complete' || input.pendingCoverage !== 'complete'
            || input.observationAsOf !== asOf) return budget.items;
        // With exactly one unresolved pending/posted pair, retain only
        // independent posted purchases. The original budget still governs
        // every reserve, remainder, projection and spending decision.
        if (!gap) {
          const issues = cardCoverage.issues;
          if (role !== 'active' || !Array.isArray(issues) || issues.length !== 2
              || !issues.every(row => row.code === 'coverage-replacement-ambiguous')
              || !Array.isArray(input.transactions)) return budget.items;
          const pair = input.transactions.filter(tx => tx && (tx.pendingPostedDuplicate || tx.pendingPostedAmbiguous || tx.contradictoryEvidence));
          if (pair.length !== 2 || !pair[0].account || pair[0].account !== pair[1].account
              || pair[0].date !== pair[1].date || pair[0].date < window.start || pair[0].date > asOf
              || pair[0].amount !== pair[1].amount || !(pair[0].amount > 0)
              || !pair.some(tx => tx.pending === true) || !pair.some(tx => tx.pending === false)) return budget.items;
          for (const tx of pair) {
            if (!tx.id || input.transactions.filter(t => t && String(t.id) === String(tx.id)).length !== 1
                || !isRevolvingCardAccount(tx) || !tx.pendingPostedDuplicate || tx.pendingPostedAmbiguous
                || tx.contradictoryEvidence || tx.isGroup || tx.parentId != null || tx.representedBill) return budget.items;
            const cls = classifyCurrentPeriodTransaction(tx, plan, { packet: input });
            // Both candidates must route exclusively to Other. Include
            // every managed row split out of Other in the original hold.
            if (!otherSpendingEvidenceEligible(cls) || cls.alsoListedIn || cls.atlasRow === SHOPPING_ROW_ID) return budget.items;
          }
          const safe = calendarHouseholdBudget(plan, asOf, window.start, window.end, role,
            { ...budgetOpts, sharedCardRefresh: false, scopedCardCategories: [OTHER_SPENDING_ID] });
          return budget.items.map(row => {
            if (row.withheldReason !== 'card-purchase-coverage' || row.id === OTHER_SPENDING_ID) return row;
            const item = safe.items.find(v => v.id === row.id);
            if (!item || item.withheldReason || !Number.isFinite(item.spent) || item.planned !== row.planned || !(item.spent > 0)
                || item.groupsToConfirm?.length || item.alsoCounted?.length || !item.recon?.length
                || !item.recon.every(t => t.pending === false && !t.pendingPostedDuplicate && t.amount > 0 && t.account !== pair[0].account
                  && input.syncEvidence?.filter(s => s.id === t.account).length === 1
                  && input.syncEvidence.some(s => s.id === t.account && s.role === 'revolving-credit'
                    && s.syncEvidence === 'proven' && !s.reason && !s.cardLagDays))) return row;
            // Pass only eligible account identities through the private period map.
            // Credit must qualify its own spending and repayment separately.
            independentPurchaseCards ??= new Set();
            for (const entry of item.recon) independentPurchaseCards.add(entry.account);
            return { ...item, hold: null, remaining: null, overspend: null, remainingTrust: 'unavailable' };
          });
        }
        const excludedDisplayCards = new Set(gap.excluded || (gap.cardId ? [gap.cardId] : []));
        const display = calendarHouseholdBudget(plan, asOf, window.start, window.end, role,
          { ...budgetOpts, sharedCardRefresh: false, displayDebitCoverage: cardCoverage, excludedDisplayCards });
        // Display the existing reserve only if each category, the held-cash
        // split and the residual are known. Never pass it to the cash walk.
        const residual = display.heldSpend?.unexplainedPostedCashCents;
        if (!gap.excluded && !display.omittedDisplayCategories.size && !display.unresolvedPayment
            && display.spentReady && Number.isFinite(display.hold)
            && Number.isSafeInteger(residual) && residual >= 0
            && display.items.every(row => Number.isFinite(row.spent) && Number.isFinite(row.hold)
              && !row.withheldReason && !row.groupsToConfirm?.length))
          displayBudgetReserve = roundCent(display.hold + residual / 100);
        // Reuse exactly the purchases already included in the displayed
        // reserve. The held waterfall intentionally carries no such offsets.
        // This calculation is local to the current page. Never fund, capture,
        // mark a payment or roll a balance forward from its result.
        if (gap.isolated && displayBudgetReserve !== null && role === 'active' && cardAdjusts
            && Number.isFinite(afterBills) && ['calculated', 'estimated'].includes(afterBillsTrust)
            && display.heldSpend.cents === residual && beyondMinimum?.cents === 0
            && !beyondMinimum.spendingCardExcess && !cardCoverage.unresolvedArrears?.length
            && !cardCoverage.unconfirmedCards?.length && !display.coverageLost) {
          const savings = savingsItemCycleSpend(plan, asOf, opts, budget.spendingCycle, false);
          const targets = periodCardCredit(plan, debts, asOf, window, budgetOpts, billLoadParts.cardMinimums,
            periodBillLoadTrust, cardTargetBeyondMinimum(cardCoverage, window, asOf),
            display.otherCardCharges, [], displayMinimums);
          const affected = targets?.credit?.lines.find(line => line.id === gap.cardId);
          if (affected?.deduction?.amount === 0 && !(affected.minimum?.amount > 0)
              && !affected.minimum?.reasons?.includes('minimum-amount-unqualified')
              && Number.isSafeInteger(savings?.cents) && savings.cents >= 0
              && Number.isSafeInteger(targets?.creditCents) && Number.isSafeInteger(targets.adjustmentCents)
              && ['calculated', 'estimated'].includes(targets.remainderTrust)) {
            const cents = Math.round(afterBills * 100) - Math.round(displayBudgetReserve * 100)
              - savings.cents - targets.adjustmentCents;
            const terms = composeBalanceAfterDeductionsTerms(incomeTotal, periodBillLoad, display.hold,
              cents / 100, savings.cents / 100, residual / 100, 0, targets.adjustmentCents / 100);
            if (Number.isSafeInteger(cents) && terms?.closes)
              displayPlan = { amount: cents / 100, credit: targets.creditCents / 100,
                savings: savings.cents / 100, trust: 'estimated' };
          }
        }
        return budget.items.map(row => {
          const split = row.id === OTHER_SPENDING_ID && display.unresolvedPayment;
          const partial = display.omittedDisplayCategories.has(row.id);
          if (!split && !partial && row.withheldReason !== 'card-purchase-coverage') return row;
          const visible = display.items.find(item => item.id === row.id);
          if (split && (!visible || visible.withheldReason || !Number.isFinite(visible.spent)
              || visible.planned !== row.planned || visible.groupsToConfirm?.length)) {
            return { ...row, spent: null, spentTrust: 'unavailable', hold: null, remaining: null,
              remainingTrust: 'unavailable', overspend: null, pendingAllocation: true, recon: [], pendingRecon: [] };
          }
          if (!visible || visible.withheldReason || !Number.isFinite(visible.spent)
              || visible.planned !== row.planned || visible.groupsToConfirm?.length) return row;
          // A pending credit is not yet an applied refund. Keep positive
          // purchases already admitted to the household ledger. Pending
          // debits are estimates. Never restore spending power here.
          if ((gap.excluded || partial) && !split && (role !== 'active' || !Array.isArray(visible.recon)
              || visible.alsoCounted?.length || visible.spent < 0 || (!visible.recon.length && visible.spent !== 0)
              || !visible.recon.every(t => {
                if (!t.id || !(t.amount > 0) || t.pendingPostedDuplicate) return false;
                const matches = input.transactions.filter(tx => tx?.id === t.id);
                const tx = matches[0];
                if (matches.length !== 1 || tx.pending !== t.pending || tx.pendingPostedAmbiguous
                    || tx.contradictoryEvidence || tx.pendingPostedDuplicate || tx.isGroup
                    || tx.parentId != null || tx.supersededByPostedId != null || tx.supersedesPendingId != null
                    || tx.date !== t.date || tx.amount !== t.amount) return false;
                if (tx.accountRole === 'household-cash') return tx.pending === false;
                if (tx.accountRole === 'heloc') return row.id === OTHER_SPENDING_ID
                  && tx.pending === false && tx.savingsPostingEvidence === 'posted'
                  && !tx.excludeFromBudget && !tx.internalTransferIdentity && !tx.cardPaymentIdentity
                  && !tx.representedBill && !tx.helocFinanceChargeIdentity && !t.reclassifiedCashDebit;
                return isRevolvingCardAccount(tx)
                  && input.syncEvidence?.filter(s => s.id === t.account).length === 1
                  && input.syncEvidence.some(s => s.id === t.account && s.syncEvidence === 'proven'
                    && !s.reason && !s.cardLagDays);
              }))) return row;
          return { ...visible, ...(gap.excluded ? { spentTrust: 'estimated', trust: 'estimated' } : {}), ...(split || partial ? { pendingAllocation: true } : {}), hold: null, remaining: null, overspend: null, remainingTrust: 'unavailable' };
        });
      }
      const spendingCycleLabel = (role === 'active' && budget.spendingCycle && !planUnavailable)
        ? budget.spendingCycle.label : null;
      // Unavailable is PR #254 lookback: the active window may still
      // publish dated posted cash as the last trusted opening. A later
      // half whose prior ending was lost must not invent an opening.
      // Supplemental repair (review 5532991155, N2): the active
      // period's opening basis is unestablished when the recorded
      // Bills row carries no finite value and neither a valid payday
      // snapshot nor a qualified bank reconstruction establishes the
      // opening — the resolvers below would coerce the missing stock
      // to a known $0 and the pooled walk would then fabricate the
      // dependent sweep and openings. Withhold the opening and lose
      // the chain instead. A valid snapshot or a valid reconstruction
      // (the #618 anchor authority, consulted unmodified) establishes
      // the basis and this hold does not fire; a genuinely recorded
      // $0 row is finite evidence and is likewise untouched.
      // Repair (review 5535404477, P1): two qualification paths still
      // fabricated the zero. (a) An ABSENT Bills row bypassed the
      // hold entirely — when the plan enumerates per-account rows,
      // absence is unknown, exactly like a valueless row: no Bills
      // evidence establishes a $0. (b) The anchor arm exempted the
      // hold on the anchor sum alone; a valid anchor does not prove
      // the gap after it. The exemption now requires the COMPLETE
      // reconstruction through the #618 authority
      // (completeCashAtMorning, consulted unmodified) — anchor plus
      // the completeness-proven later movements — so an incomplete
      // or absent gap leaves the basis unestablished, the hold
      // fires, and the chain stays lost instead of re-entering
      // through the pooled walk. The hold engages only where a
      // per-account basis was claimed at all: a plan with no
      // breakdown rows carries its opening as a dated scalar amount,
      // and that basis stands or falls by the resolvers' own rules
      // (the complete-gap walk, the mid-period cutover opening) —
      // withholding it here would remove incumbent known openings
      // the resolvers legitimately publish.
      const activeOpeningBasisMissing = role === 'active' && !planUnavailable && !lookback
        && (() => {
          const rows = (plan && plan.startingCash && plan.startingCash.breakdown) || [];
          const billsRow = rows.find(r => r && r.id === BILLS_ACCOUNT_ID);
          if (billsRow && finiteRecordedOpening(billsRow.value)) return false;
          if (paydaySnapshotRecord(plan, opts, window.start)) return false;
          if (!rows.length) {
            // Round 4 (review 5536953733, P1-b): with no per-account
            // rows, the dated scalar opening IS the basis — and it
            // stands only when genuinely established. An unavailable
            // scalar (null or absent) is coerced to $0 by
            // startingCashAmount, so exempting it published a
            // fabricated known zero and swept 1000/1000 on nothing.
            // A complete anchor reconstruction cannot supply the
            // basis here either: its validation needs the
            // per-account rows this plan does not carry.
            return !finiteRecordedOpening(plan && plan.startingCash && plan.startingCash.amount);
          }
          const hasAnchor = !!(plan.opening && Object.prototype.hasOwnProperty.call(
            plan.opening, 'cashReconstructionAnchor'));
          if (!hasAnchor) return true;
          return completeCashAtMorning(plan, window.start, opts) == null;
        })();
      const snapshot = planUnavailable
        ? (role === 'active' && spendableHouseholdCash(plan) != null
          ? {
            opening: roundCent(spendableHouseholdCash(plan)),
            openingKnown: true,
            openingAsOf: (plan && plan.opening && plan.opening.asOf) || asOf,
            source: 'dated-opening',
          }
          // An unknown chequing opening is never the dated opening; only
          // independent evidence (a recorded payday snapshot or a
          // completeness-proven reconstruction) may still stand.
          : role === 'active'
            ? resolvePaydayPeriodOpening(plan, asOf, window, opts, previousEnding, opts.sim)
          : { opening: null, openingKnown: false, openingAsOf: null, source: null })
        : openingChainLost && role === 'future'
          // S1 repair (blocker 3): once a period's cash leftover is unknown
          // (an unamounted bill in its load, an unrestorable goal overlap,
          // or an unestablished Bills share of the pooled opening), no
          // later opening may be re-derived from the pooled walk — the
          // chain stays unknown rather than fabricating a figure.
          ? { opening: null, openingKnown: false, openingAsOf: null, source: null }
        : activeOpeningBasisMissing
          ? { opening: null, openingKnown: false, openingAsOf: null, source: null }
        : resolvePaydayPeriodOpening(
          plan, asOf, window, opts, previousEnding, opts.sim);
      if (activeOpeningBasisMissing) openingChainLost = true;
      const incomingCarryTrust = carryTrust;
      const opening = snapshot.opening;
      const openingKnown = snapshot.openingKnown === true;
      const openingAsOf = snapshot.openingAsOf || null;
      const openingSource = snapshot.source || null;
      // The cash this period's close starts from, for held early-receipt legs.
      const legSeed = earlyReceiptOpeningSeed(plan, asOf, role, openingKnown, openingAsOf, openingSource, carriedLegSeed);
      carriedLegSeed = null;
      let earlyReceiptUnproven = false;
      let possiblePayrollOverlap = false;
      const paydayBoundaryOpening = openingKnown
        && isPaydayBoundaryOpening(openingSource, openingAsOf, window.start);
      // ATLAS-026: the income-side mirror of the S1 bill-load rule below.
      // A scheduled receipt whose effective amount is unknown must not
      // publish as calculated zero. Detection follows effective occurrence
      // and contribution semantics: a stream taints the period only when
      // an occurrence lands in this window, its effective amount
      // (streamAmount — scenario and owner overrides included) is not a
      // known cents value, no section row gives that occurrence a numeric
      // contribution basis (represented/settled receipts carry one), the
      // occurrence is not qualified as excluded by the incumbent
      // represented / not-relied-upon selectors, and no occurrence
      // adjustment disposes of it. A section row that
      // reaches the waterfall with no numeric basis at all taints it too.
      // Genuine zero is a known cents value and never taints.
      // #723 gap (5): a sealed lookback applies the same detection. Sealing
      // finalizes rows that exist; it does not supply a basis for an
      // occurrence the event layer dropped for having no amount, so an
      // unknown receipt must stay withheld rather than publish as a
      // calculated zero. A lookback period never seeds a later opening
      // (previousEnding is null for that role), so the hold stays local.
      const incomeRowHasBasis = row => !!row
        && [row.actual, row.amount, row.planned]
          .some(v => typeof v === 'number' && Number.isFinite(v));
      const knownIncomeKeys = new Set();
      for (const row of income || []) {
        // A row still resting on an invalid adjustment substitution is
        // not a basis, however its coerced figures read.
        if (row && row.id && row.date && incomeRowHasBasis(row)
            && !invalidAdjustedRows.has(row)) {
          knownIncomeKeys.add(row.id + '@' + row.date);
        }
      }
      const excludedIncomeOccurrence = (id, date) => {
        const key = id + '@' + date;
        return qualifiedRepresentedKeys.has(key) || qualifiedNotReliedKeys.has(key);
      };
      // An occurrence adjustment disposes of the occurrence when it omits
      // it (expandEvents drops omitted occurrences entirely, so nothing
      // relies on them) or gives it a finite non-negative amount (a
      // declared zero included), whether or not it produced a section
      // row. A negative amount is not a valid income basis anywhere in
      // the codebase, so it disposes of nothing.
      const occurrenceAdjustmentBasis = (stream, date) => {
        const adjustOpts = resolveDalePayrollWalk(opts);
        if (!adjustOpts || typeof adjustOpts.incomeOccurrenceAdjust !== 'function') return false;
        const adj = adjustOpts.incomeOccurrenceAdjust(stream, date, streamAmount(stream, opts));
        if (!adj) return false;
        if (adj.omit) return true;
        return typeof adj.amount === 'number' && Number.isFinite(adj.amount) && adj.amount >= 0;
      };
      // An adjustment amount that is not a finite non-negative number is
      // an invalid declaration on any stream: negative and non-finite
      // amounts are discarded by the sections layer, so even a known
      // native amount silently vanishes from the period, and non-numeric
      // amounts are coerced into figures no validator accepts as a
      // basis. Only omit, no declared amount, or a finite non-negative
      // number disposes of the occurrence.
      const occurrenceAdjustmentInvalid = (stream, date) => {
        const adjustOpts = resolveDalePayrollWalk(opts);
        if (!adjustOpts || typeof adjustOpts.incomeOccurrenceAdjust !== 'function') return false;
        const adj = adjustOpts.incomeOccurrenceAdjust(stream, date, streamAmount(stream, opts));
        if (!adj || adj.omit || adj.amount == null) return false;
        return !(typeof adj.amount === 'number' && Number.isFinite(adj.amount) && adj.amount >= 0);
      };
      const invalidIncomeReasons = planUnavailable ? [] : (plan.income || [])
        .filter(stream => stream && !(opts.disabled || []).includes(stream.id))
        .map(stream => planIncomeInvalidReason(stream, window.start, window.end, opts))
        .filter(Boolean);
      // The live payday assumption is useful for planning. A close may
      // never record it as a deposit. A held schedule beside a real
      // unassigned receipt already contributes nothing.
      // Only the live payday exception can turn its expired assumption
      // into apparent income. Preserve older unverified plan estimates
      // and their unavailable actuals when no such assumption was made.
      const unprovedClosingPay = (lookback || window.end === opts.periodCloseThrough) && (income || []).some(row =>
        row?.id === 'payroll' && row.incomeRecognition === 'owner-policy-2026-09-11-seaspan-payday'
          && row.settlement === 'relied-upon' && row.actual == null
          && calendarIncomeContribution(row) > 0);
      const uncertainPay = role === 'future' && income.some(uncertainPayroll);
      const incomeLoadUnknown = !planUnavailable && (
        unprovedClosingPay || uncertainPay || invalidIncomeReasons.length > 0
        // #823: a refused one-off replacement is unknown even when its id@date
        // collides with a known modelled row (an owner row named like it).
        || (plan.income || []).some(stream => stream
          && !(opts.disabled || []).includes(stream.id)
          && oneOffSupersedeRefused(plan, stream)
          && occurrences(stream, window.start, window.end).length > 0)
        || (income || []).some(row => row && row.otherIncome !== true
          && row.notReliedUpon !== true && row.settlement !== 'not-relied-upon'
          && !incomeRowHasBasis(row))
        || (plan.income || []).some(stream => stream
          && !(opts.disabled || []).includes(stream.id)
          && savingsCents(streamAmount(stream, opts, plan)) == null
          && occurrences(stream, window.start, window.end).some(date =>
            !knownIncomeKeys.has(stream.id + '@' + date)
            && !excludedIncomeOccurrence(stream.id, date)
            && !occurrenceAdjustmentBasis(stream, date)))
        || (plan.income || []).some(stream => stream
          && !(opts.disabled || []).includes(stream.id)
          && occurrences(stream, window.start, window.end).some(date =>
            !knownIncomeKeys.has(stream.id + '@' + date)
            && !excludedIncomeOccurrence(stream.id, date)
            && occurrenceAdjustmentInvalid(stream, date)))
        // ATLAS-026 provenance hold: a row still marked unresolved at
        // this point rests on an invalid adjustment substitution whose
        // figures the sections post-pass neutralized. The arms above
        // each skip it for an incumbent reason — the row arm excludes
        // Other Income rows and the stream arms exclude disabled ids —
        // so that combination would otherwise publish a zero total for
        // an unknown amount. The mark itself is the provenance-aware
        // trigger: reconciled rows were unmarked by the post-pass,
        // regime-replaced rows were discharged at the stamp, and
        // represented rows were never marked.
        || (income || []).some(row => row && invalidAdjustedRows.has(row)
          && row.notReliedUpon !== true && row.settlement !== 'not-relied-upon'));
      let incomeAdded = 0;
      const incomeAddedRows = [];
      for (const row of income) {
        if (row && (row.notReliedUpon === true || row.settlement === 'not-relied-upon')) {
          row.alreadyInCash = false;
          // A pending gift in history is still outstanding, never actual income.
          row.remaining = lookback && row.notReliedUponReason === 'pending-other-income' ? row.amount : 0;
        }
        if (planUnavailable || row.lateListedIncome === true) continue; // allocation only, never add the existing receipt to cash stock again
        // not-relied-upon is live-cash settlement. It must not drop
        // period income from the payday-boundary income term.
        // Early receipts the close's seed provably holds are not added
        // again; an unproven one withholds the close (earlyReceiptLegMembership).
        const addOnce = () => {
          const contribution = calendarIncomeContribution(row);
          if (!(contribution > 0) && row?.settlement !== 'represented') return contribution;
          const overlap = matchedEarlyPayrollOverlap(row, legSeed, currentPeriodActualsPacket(opts))
            || earlyReceiptSeedOverlap(row, legSeed);
          if (overlap.unproven) earlyReceiptUnproven = true;
          // A fully accounted early leg already cancels the duplicate.
          // Only withhold a remaining addition to observed payroll cash.
          if (role === 'active' && row.id === 'payroll' && row.actual == null && contribution > overlap.inside
              && currentPeriodActualsPacket(opts)?.transactions?.some(tx => tx.possibleEarlyPayrollDate === row.date)) {
            possiblePayrollOverlap = true;
          }
          return Math.max(0, contribution - overlap.inside);
        };
        if (role === 'future') {
          row.alreadyInCash = false;
          incomeAdded += addOnce();
          incomeAddedRows.push(row);
        } else if (openingKnown && !incomeAlreadyInPaydayOpening(
          row, openingAsOf, plan, opts, openingSource
        )) {
          incomeAdded += addOnce();
          incomeAddedRows.push(row);
        }
      }
      // Dated opening cash is not today's operating plan. Do not add
      // later-dated income as arriving-to-spend, and do not publish a
      // leftover chain from that mix.
      incomeAdded = planUnavailable || incomeLoadUnknown || !openingKnown || earlyReceiptUnproven
        ? null : roundCent(incomeAdded);
      const otherItems = (planUnavailable ? [] : income).filter(r => r && r.otherIncome === true);
      // Other Income publishes each row's qualified contribution: a held
      // expectation adds nothing and a settled row adds its receipt, so the
      // total equals the receipts it lists. Original plan stays on row.planned.
      const otherAmount = roundCent(otherItems.reduce((s, r) => s + calendarIncomeContribution(r), 0));
      const incomeTotal = planUnavailable || incomeLoadUnknown
        ? null
        : roundCent(income.reduce((s, r) => s + calendarIncomeContribution(r), 0));
      // The shared selector uses observed receipt dollars when present and
      // retains ordinary Forecast income otherwise. Original planned dollars
      // remain on row.planned; they are not substituted for a known receipt.
      // Payday balance is the income identity, including a salary that
      // remains visibly unproven for settlement. Opening cash is not added
      // to Payday balance.
      const available = planUnavailable ? null : incomeTotal;
      // S1 repair (blocker 3): a bill that belongs on this waterfall with
      // no finite amount makes the period's bill load unknown — never a
      // fabricated zero — so the leftover, the sweep and the next opening
      // all go unknown with it (unknown is not zero). The second arm
      // covers a plan bill whose amount is unavailable and whose
      // occurrences land in this window but which never reaches the
      // section rows at all (the section builder drops it upstream, so
      // its absence from the load is exactly the fabricated zero).
      // Savings-funded provision bills are exempt here: their unknown
      // amount already nulls the cash leftover through the provision
      // gate. Sealed lookback rows keep their incumbent treatment.
      // A completed (lookback) period keeps the plan-bill arm: a bill whose
      // amount is unknown while the period is current stays unknown after it
      // closes, never "no bills" or a calculated $0. The other two arms read
      // live rows and sealed lookback rows keep their incumbent treatment.
      const planBillAmountUnknownBills = (plan.bills || []).filter(b => b && !(opts.disabled || []).includes(b.id)
          && !billOffPaydayWaterfall(b, plan)
          && !isSavingsFundedPaydayBill(b, plan)
          // A6: an undated bill is never expanded; its bill-date-unknown
          // record in scheduledLoadUnknowns (below) owns the withholding.
          && !billNeedsDate(b)
          // Both regular and selected prices use the same occurrence gate;
          // explicit no-payment evidence keeps precedence over a bad price.
          && occurrences(b, window.start, window.end)
            .some(date => billOccurrenceRequirementUnknown(b, date, value => value != null && savingsCents(value) != null)));
      const planBillAmountUnknown = planBillAmountUnknownBills.length > 0;
      const unknownLoadRows = (assignedBillRows || []).filter(row =>
        billInPeriodAssignedLoad(row)
        && (row.scheduledFeeAllowance
          ? !Number.isFinite(Number(row.scheduledFeeAllowance.periodCost))
          : !(row.planned != null && Number.isFinite(Number(row.planned)))
            && !(row.amount != null && Number.isFinite(Number(row.amount)))));
      const windowLoadUnknowns = scheduledLoadUnknowns.filter(u => u.dateUnknown
        ? (!u.from || u.from <= window.end) && (!u.through || u.through >= window.start)
        : u.date >= window.start && u.date <= window.end);
      // A completed period reads the same dated scheduled unknowns its total
      // and unconfirmedBills already withhold on (scheduledBillAmountUnknown
      // below), so its load, remainder and everything built on them are
      // unknown too, never a number beside an Unknown total.
      const lookbackLoadUnknowns = lookback ? windowLoadUnknowns.filter(u => !u.dateUnknown) : [];
      const billLoadUnknown = !planUnavailable && ((!lookback && (unknownLoadRows.length > 0
        || windowLoadUnknowns.length > 0)) || lookbackLoadUnknowns.length > 0 || planBillAmountUnknown);
      // What leaves a period's bill load unknown, named by carrier and id
      // (each once), so the withheld total says which bill or payment it is.
      const billLoadUnknownFrom = billLoadUnknown
        ? [...new Map([
          ...(lookback ? [] : unknownLoadRows.map(row => ({ carrier: 'bill', id: row.id || null }))),
          ...(lookback ? lookbackLoadUnknowns : windowLoadUnknowns).map(u => ({ carrier: u.carrier, id: u.id || null })),
          ...planBillAmountUnknownBills.map(b => ({ carrier: 'bill', id: b.id || null })),
        ].map(u => [u.carrier + ':' + u.id, u])).values()]
        : null;
      // A completed period's unconfirmedBills reads the same unknown-amount
      // test (the plan-bill arm above) plus any dated scheduled-load unknown
      // in this window: one unknown amount makes that evidence figure
      // unknown, never a smaller known sum.
      const scheduledBillAmountUnknown = planBillAmountUnknown
        || scheduledLoadUnknowns.some(u => !u.dateUnknown && u.date >= window.start && u.date <= window.end);
      // Balance After Deductions deducts the full assigned period bill load.
      // Only the cash close (opening + incomeAdded − bills − ...) leaves out
      // occurrences already inside ITS opening cash (closeBillLoad).
      const periodBillLoad = planUnavailable || billLoadUnknown
        ? null
        : periodAssignedBillLoad(assignedBillRows, deductedBillAmount);
      const localBillRowsOnly = role === 'active' && !planUnavailable && billLoadUnknown
        && billLoadUnknownFrom.every(u => u.carrier === 'bill' && u.id != null)
        && !windowLoadUnknowns.some(u => u.dateUnknown);
      const billLoadParts = periodBillLoad == null && !localBillRowsOnly ? null
        : periodAssignedBillParts(assignedBillRows, deductedBillAmount, plan, periodBillLoad, localBillRowsOnly);
      // CORE1-r2 fix 1 (D2, plan figures only): the core Surplus's Bills split when the only unknowns are confirmed
      // credit-line payment obligations with a planned amount. Nothing above or below reads it.
      const coreD2Parts = role === 'active' && !planUnavailable && !lookback && billLoadUnknown && !billLoadParts
        && !planBillAmountUnknown && !unknownLoadRows.length
        ? coreD2BillParts(assignedBillRows, deductedBillAmount, plan, windowLoadUnknowns) : null;
      // The cash calendar omits zero outflows. Its confirmed HELOC
      // occurrence still establishes a scheduled minimum of zero.
      if (billLoadParts?.cardMinimums && !billLoadParts.cardMinimums.some(card => card.debtId === 'heloc')
          && plan.obligations?.some(row => row?.debtId === 'heloc' && row.effect === 'payment' && !row.nonCash)
          && expandEvents(plan, window.start, window.end, { ...calendarOpts, keepRepresented: true })
            .some(event => event.provedZeroHelocMinimum === true)) {
        billLoadParts.cardMinimums.push({ debtId: 'heloc', amount: 0 });
      }
      // When a dated statement price alone is malformed, keep the proved
      // peer minima for display. Neither the monetary split nor its trust changes.
      const mayDisclose = !planUnavailable && !billLoadParts && billLoadUnknown && !planBillAmountUnknown;
      const unpricedMinimums = mayDisclose && (role === 'active' || window === nextMinimumWindow)
        && windowLoadUnknowns.length && unknownLoadRows.every(row => row.amountUnknown === true
          && windowLoadUnknowns.some(gap => gap.carrier === row.kind && gap.id === row.id && gap.date === row.date))
        ? statementMinimumDisclosure(assignedBillRows, deductedBillAmount, plan, windowLoadUnknowns, true) : null;
      const displayMinimums = unpricedMinimums || (role === 'active' && mayDisclose && !unknownLoadRows.length
        ? statementMinimumDisclosure(assignedBillRows, deductedBillAmount, plan, windowLoadUnknowns) : null);
      const minimumGapParts = unpricedMinimums
        ? unpricedMinimumBillDisplay(assignedBillRows, deductedBillAmount, plan) : null;
      // The split counts the assigned rows; a completed period publishes their
      // qualified copies, so each mark names the row this view publishes.
      if (billLoadParts && billLoadParts.rows && qualifiedBillCopy) {
        billLoadParts.rows = billLoadParts.rows.map(mark => Object.assign({}, mark, { row: qualifiedBillCopy.get(mark.row) || mark.row }));
      }
      const closeBillLoad = planUnavailable || billLoadUnknown
        ? null
        : periodWaterfallBillLoad(assignedBillRows, openingAsOf, openingSource, deductedBillAmount);
      const paidBills = planUnavailable ? null : periodPaidBillDisclosure(bills);
      // Balance After Deductions is the household remaining:
      // displayed period income − assigned bills − Household Budget.
      // It does not require a payday-boundary opening. Cash leftover
      // (opening + incomeAdded − bills − hold) stays internal so the
      // next period can open from cash, not from this remainder.
      const afterBills = !planUnavailable && incomeTotal != null && periodBillLoad != null
        ? roundCent(incomeTotal - periodBillLoad)
        : null;
      const afterRemainingBills = afterBills;
      let incomeTrust = periodWaterfallTotalTrust(income, incomeTotal, row => row.amount);
      // A lookback period never promotes unproven planned income to calculated;
      // afterBills and Balance After Deductions follow through the combined trust.
      if (lookback && incomeTrust === 'calculated' && income.some(historicalIncomeRowUnproven)) incomeTrust = 'estimated';
      // ATLAS-026: the one Forecast-published reason for a withheld period
      // income total, in the established income-unavailable vocabulary.
      // Null whenever period income is published. Consumers read the trust
      // fields for qualification; this string is the explanation, and no
      // renderer change is required (or claimed) for it.
      const incomeUnavailableReason = invalidIncomeReasons.includes('income-anchor-invalid')
        ? 'A biweekly income has no valid anchor date (income-unavailable), so period income is not published.'
        : invalidIncomeReasons.includes('income-monthly-day-invalid')
        ? 'Monthly income: this month, date to confirm (income-unavailable), so period income is not published.'
        : unprovedClosingPay
        ? 'A scheduled pay deposit was still missing at the close of this period.'
        : uncertainPay
        ? 'A deposit already in cash may be this paycheque.'
        : incomeLoadUnknown
        ? 'A scheduled receipt in this period has an unknown amount (income-unavailable), so period income is not published.'
        : null;
      const periodBillLoadTrust = periodWaterfallTotalTrust(
        assignedBillRows.filter(billInPeriodAssignedLoad),
        periodBillLoad, row => row.planned != null ? row.planned : row.amount);
      const closeBillLoadTrust = periodWaterfallTotalTrust(
        assignedBillRows.filter(row => billBelongsOnPaydayWaterfall(row, openingAsOf, openingSource)),
        closeBillLoad, row => row.planned != null ? row.planned : row.amount);
      const afterBillsTrust = periodWaterfallCombinedTrust(incomeTrust, periodBillLoadTrust);
      // A4b: item spending this cycle left the household hold but still left
      // household cash (or went on a card). The household remainder and the
      // close each deduct it once as their own named term, never twice and
      // never as a household cost. Atlas P2 on 4d90a156: a completed
      // (lookback) period's actuals excluded the same item spending, so its
      // historical remainder keeps the deduction too, on its own cycle.
      // The legacy settlement path requires actuals ready and its Savings
      // pool withholds the carry under lost coverage. Exact tag spending can
      // qualify without that pool, so known rows must still enter the
      // estimated close under lost coverage, like known Household spending.
      const itemSpend = (role === 'active' || lookback) && !planUnavailable
        && (budget.spentReady === true || budget.coverageLost === true)
        ? savingsItemCycleSpend(plan, asOf, opts, budget.spendingCycle, budget.spentReady !== true)
        : { cents: 0, refs: new Set() };
      // The Budget walk already split qualified Other spending from the
      // residual held cash. Use that residual, not a second deduction.
      const heldSpendComputed = (role === 'active' || lookback) && !planUnavailable
        && (budget.spentReady === true || budget.coverageLost === true);
      const heldSpend = heldSpendComputed
        ? budget.heldSpend : { cents: 0, count: 0 };
      // Grok Bot (Plan #6, 1795043398.586159): manual-card payments beyond
      // the minimum, deducted once as their own term (never To confirm).
      let beyondMinimum = (role === 'active' || lookback) && !planUnavailable
        ? manualCardBeyondMinimumCycle(cardCoverage, budget.spendingCycle, asOf) : { cents: 0, rows: [] };
      // Desk ruling (E) (#1573, Plan #6): one card-target publication per view, and the Credit deduction it carries
      // (each card's repayment target, less the charges already deducted above and the cash already paid beyond its
      // minimum). The bills already deduct the card minimums, so Balance After Deductions takes the difference as one
      // named term, cardRepaymentAdjustment = Credit − the minimums. Current and upcoming views only: a completed or saved
      // period keeps its published remainder (its card evidence is history the targets do not read).
      // A completed period still publishes its lines (the Credit tile reads them), without the adjustment.
      const beyondTerms = planUnavailable ? null : withEarlyPaid(cardTargetBeyondMinimum(cardCoverage, window, asOf), cardCoverage, window, plan, opts.periodHistory || opts.earlierCloses, asOf, opts);
      // Prior unpaid card reserves already came off the old close. Keep
      // the bank-date receipt whole, but use the existing earlier-minimum
      // release and cash-excess terms for that old-reserve overlap.
      const lateCarry = new Map(), lateOther = new Map(), carryApplied = new Map(), lateAppliedRefs = new Map(), archivedOwnerRefs = new Set();
      const noteOther = (part, cents) => {
        if (cents <= 0) return;
        lateOther.set(part.card, (lateOther.get(part.card) || 0) + cents);
      };
      const incumbentEarly = new Map(Array.from(beyondTerms?.earlyPaid || [], ([id, rows]) => [id, rows.slice()]));
      if (beyondTerms && role !== 'future') {
        lateMinimums ||= lateMinimumReserve(plan, opts, asOf);
        for (const [ref, parts] of lateMinimums) for (const part of parts) {
          if (part.card === 'heloc' || part.date < window.start || part.date > window.end) continue;
          // When the incumbent card ledger has already proved the same
          // minimum overlap, do not give it back again.
          if ((incumbentEarly.get(part.card) || []).some(row => row.due === part.due && row.counted > 0)) continue;
          const carried = bills.filter(row => row.carriedRemainder?.obligationId === part.id
            && row.carriedRemainder.from === part.due);
          if (carried.length > 1 || part.archivedOwner && carried.length) continue;
          lateAppliedRefs.set(ref, (lateAppliedRefs.get(ref) || 0) + part.cents);
          if (part.archivedOwner) archivedOwnerRefs.add(ref);
          if (carried.length === 1) {
            const key = part.card + '@' + part.id + '@' + part.due;
            const cents = Math.min(part.cents, Math.max(0, (savingsCents(carried[0].planned, true) || 0) - (carryApplied.get(key) || 0)));
            if (cents > 0) {
              carryApplied.set(key, (carryApplied.get(key) || 0) + cents);
              lateCarry.set(part.card, (lateCarry.get(part.card) || 0) + cents);
              const early = beyondTerms.earlyPaid ||= new Map();
              early.set(part.card, (early.get(part.card) || []).concat({ date: part.date, due: part.due, cents: 0, counted: cents }));
            }
            noteOther(part, part.cents - cents);
          } else noteOther(part, part.cents);
        }
      }
      let cardCredit = !planUnavailable
        ? periodCardCredit(plan, debts, asOf, window, budgetOpts, billLoadParts && billLoadParts.cardMinimums, periodBillLoadTrust, beyondTerms, budget.otherCardCharges,
          cardCoverage.unconfirmedCards || [], displayMinimums) : null;
      const cardAdjusts = (role === 'active' || role === 'future') && !!cardCredit && !!billLoadParts;
      const overlapByCard = new Map(), offsetByCard = new Map(), interestByCard = new Map();
      // Older periods read everything as before.
      const current = lookback && spendingCycle(plan, asOf), justEnded = !!current && spendingCycle(plan, addDays(current.start, -1))?.start === window.start;
      const paidOverlap = lookback && cardCredit ? closedMinimumOffset(coverageRowCard.finishedCoverage(cardCoverage, window.start), window, budget, bills, billLoadParts, overlapByCard, offsetByCard, justEnded) : 0;
      // What an earlier period already took off for a minimum due here is given back in the finished period too (3.11): off once.
      const earlyByCard = lookback && cardCredit ? earlierMinimumCents(beyondTerms?.earlyPaid, billLoadParts?.cardMinimums, paidOverlap ? offsetByCard : new Map()) : new Map();
      let overlap = paidOverlap + [...earlyByCard.values()].reduce((sum, cents) => sum + cents, 0) - (lookback && cardCredit && billLoadParts?.cardMinimums
        ? closedCardInterest(cardCredit.credit?.lines, budget, { cardMinimums: billLoadParts.cardMinimums.map(row => ({ ...row,
          amount: row.amount - (earlyByCard.get(row.debtId) || 0) / 100 })) }, paidOverlap ? overlapByCard : new Map(), interestByCard) : 0);
      // A ledger-named pending Bills debit to the line of credit is already
      // in the paying-side publication (not in its posted minimum proof).
      // Keep its exact unpaid confirmed minimum reserved, adding only the
      // pending excess. The posted held-outflow owner still owns posted excess.
      const locLine = cardCredit?.credit?.lines?.find(line => line.id === 'heloc');
      const locRows = (billLoadParts?.cardMinimums || []).filter(row => row.debtId === 'heloc');
      const locPayers = (cardCredit?.payerPublication?.cards || []).filter(row => row.id === 'heloc');
      const locPayer = locPayers.length === 1 ? locPayers[0] : null;
      const locPosted = savingsCents(locPayer?.payerPaid?.amount, true), locIncluding = savingsCents(locPayer?.payerPaidIncludingPending?.amount, true);
      const locDue = savingsCents(locLine?.minimum?.amount, true), locPaid = savingsCents(locLine?.minimumPaid?.amount, true),
        locRemainder = savingsCents(locLine?.minimumRemainder?.amount, true);
      const locKnown = locRows.length === 1 && locDue > 0 && locDue === savingsCents(locRows[0].amount, true)
        && locLine.minimum.trust === 'calculated' && locPosted != null && locIncluding != null && locIncluding > locPosted
        && locPayer.payerPaidIncludingPending.reasons?.includes('includes-pending')
        && [locPayer.payerPaid,locPayer.payerPaidIncludingPending,locLine.minimumPaid,locLine.minimumRemainder].every(f => ['calculated','estimated'].includes(f?.trust)
          && !f.reasons?.includes('paid-unavailable-counted-as-zero'))
        && locPaid === Math.min(locPosted, locDue) && locRemainder === locDue - locPaid;
      const locPending = locKnown ? locIncluding - locPosted : 0;
      const locPendingExcess = locKnown ? Math.max(0, locPending - locRemainder) : 0;
      let finishedPendingPageCents = 0, namedPending = [];
      if (cardAdjusts) {
        // A held card's line does not say which purchases Budget holds: its Budget rows do. A withheld deduction takes nothing here.
        const held = coreUnheldBudget || budget;
        const own = (id, key) => savingsCents(cardCredit.credit.lines.find(line => line.id === id)?.deduction?.[key] ?? 0, true);
        beyondMinimum = payDownCash(beyondMinimum, cardCoverage, budget.spendingCycle, asOf, id => own(id, 'amount') + own(id, 'beyondNetted')
          + Math.max(own(id, 'alreadyCounted'), cardPurchaseCents({ items: (held.items || []).filter(row => !row.withheldReason && !row.pendingAllocation) }, id))
          + (lateCarry.get(id) || 0),
        id => own(id, 'beyondNetted'));
        if (role === 'active' && locPendingExcess > 0) {
          const rows = new Map(beyondMinimum.rows.map(row => [row.account, row])), previous = rows.get('heloc');
          rows.set('heloc', { count: 1, accountLabel: null, ...previous, account: 'heloc',
            amount: (savingsCents(previous?.amount || 0, true) + locPendingExcess) / 100 });
          beyondMinimum = { ...beyondMinimum, cents: beyondMinimum.cents + locPendingExcess,
            rows: [...rows.values()].sort((a,b)=>a.account.localeCompare(b.account)) };
        }
      } else if (lookback && billLoadParts?.cardMinimums && Number.isFinite(budget.hold)) {
        const taken = id => cardPurchaseCents(budget, id)
          + billLoadParts.cardMinimums.filter(row => row.debtId === id).reduce((sum, row) => sum + savingsCents(row.amount, true), 0)
          - (paidOverlap ? offsetByCard.get(id) || 0 : 0) - (earlyByCard.get(id) || 0) + (interestByCard.get(id) || 0) + (lateCarry.get(id) || 0);
        beyondMinimum = payDownCash(beyondMinimum, cardCoverage, budget.spendingCycle, asOf, taken);
        // Page only: use the same historical overlap calculation with a separate
        // pending-inclusive card ledger, never change the canonical ledger.
        if (opts.finishedPendingPage === true && !planUnavailable) {
          const packet = currentPeriodActualsPacket(opts);
          const pending = sumCategoryActuals(plan, window.end, window.start,
            { ...opts, collectFinishedPendingPayments: true }).finishedPendingPayments || [];
          const named = pending.filter(tx => {
            const note = tx.cardPaymentNoteDestination, payer = payingSidePayment(tx);
            if (payer?.cardId === 'heloc') return true;
            // The collector already proves an own household-chequing payer. A card
            // named by its ledger note stays named from Weekly too; it is not an
            // unidentified extra payment. The one owner of card money below
            // still decides what (if anything) a named payment adds to the page: the card rule's walk, with these rows in this period and without them.
            return note && (debts || []).some(debt => debt.id === note)
              && isRevolvingCardAccount({ account: note }) && [payer?.cardId, payer?.byAmountCard].includes(note);
          });
          const namedSet = new Set(named);
          const unnamed = pending.filter(tx => !namedSet.has(tx));
          finishedPendingPageCents = unnamed.reduce((sum, tx) => sum + savingsCents(Number(tx.amount), true), 0);
          // Without the server's list of what a period waits for, a named Weekly debit adds nothing here, as before.
          namedPending = named.filter(tx => householdCashLocationId(tx) === BILLS_ACCOUNT_ID);
        }
      }
      if (lateOther.size && beyondMinimum) {
        // The everyday spending-card excess is a subset of these very
        // cash rows, separately used by the Stack publication. Reduce
        // that subset only for the same allocated native payment refs.
        const spendingRoom = new Map(lateAppliedRefs), onSpending = new Map(), onExact = new Map();
        for (const row of cardCoverage.payDownBeyondMinimum || []) {
          if (row.ahead || row.backOn || row.backRef || row.date < window.start || row.date > window.end) continue;
          const ref = row.spendingCardExcess === true ? everydayExcessRef(row) : row.ref;
          const cents = Math.min(spendingRoom.get(ref) || 0, savingsCents(row.amount, true) || 0);
          if (cents > 0) {
            spendingRoom.set(ref, (spendingRoom.get(ref) || 0) - cents);
            onExact.set(row.account, (onExact.get(row.account) || 0) + cents);
            if (row.spendingCardExcess === true) onSpending.set(row.account, (onSpending.get(row.account) || 0) + cents);
          }
        }
        // A finished period's payDownCash reads its paid rows, not the active
        // excess list. With the exact archived owned statement and a single
        // paid row on that card, the remaining same-ref excess is proved too.
        // Do not attribute an aggregate of several payments, Weekly or a
        // different statement's reserve to this old receipt.
        if (lookback && archivedOwnerRefs.size) {
          const paid = (cardCoverage.payDownPaid || []).filter(row => row.date >= window.start && row.date <= window.end);
          for (const row of paid) {
            if (!archivedOwnerRefs.has(row.ref) || paid.filter(other => other.account === row.account).length !== 1
                || row.ahead || row.weekly || row.minimumReadAfter) continue;
            const cents = Math.min(spendingRoom.get(row.ref) || 0, savingsCents(row.amount, true) || 0);
            if (cents > 0) { spendingRoom.set(row.ref, (spendingRoom.get(row.ref) || 0) - cents); onExact.set(row.account, (onExact.get(row.account) || 0) + cents); }
          }
        }
        let totalReleased = 0, spendingReleased = 0;
        const rows = beyondMinimum.rows.flatMap(row => {
          if (!(lateOther.get(row.account) > 0)) return [row];
          const cents = savingsCents(row.amount, true) || 0, released = Math.min(cents, lateOther.get(row.account) || 0, onExact.get(row.account) || 0);
          onExact.set(row.account, (onExact.get(row.account) || 0) - released);
          const spending = Math.min(released, onSpending.get(row.account) || 0);
          onSpending.set(row.account, (onSpending.get(row.account) || 0) - spending); spendingReleased += spending;
          lateOther.set(row.account, (lateOther.get(row.account) || 0) - released); totalReleased += released;
          return cents > released ? [{ ...row, amount: (cents - released) / 100 }] : [];
        });
        if (Number.isSafeInteger(totalReleased) && totalReleased <= beyondMinimum.cents
            && spendingReleased <= (beyondMinimum.spendingCardExcess || 0)) {
          beyondMinimum = { ...beyondMinimum, cents: beyondMinimum.cents - totalReleased, rows,
            ...(beyondMinimum.spendingCardExcess ? { spendingCardExcess: beyondMinimum.spendingCardExcess - spendingReleased } : {}) };
        }
      }
      // SEAM1 (Amendment 3.1-1): under a scoped refresh whose affected cards are named, the Credit
      // deduction stays supported unless a held card's own deduction is unknown. Cash claims built on it
      // are still withheld by recommend; only the plan term survives.
      const scopedAdjustmentKnown = scopedRefresh && affectedScopeKnown && !scopedCards.length && cardAdjusts
        && cardCoverage.holdAffectedCards.every(card => Number.isFinite(
          cardCredit.credit?.lines?.find(line => line?.id === card.cardId)?.deduction?.amount));
      let cardAdjustmentCents = !lookback && scopedRefresh && !scopedAdjustmentKnown ? null
        : cardAdjusts ? cardCredit.adjustmentCents : overlap ? -overlap : 0;
      // The one card rule (forecast-card-rule.js) says what the cards and the line of credit take off this period, and what is still held.
      const rule = billLoadParts?.cardMinimums && beyondMinimum && cardAdjustmentCents !== null && (role === 'active' || role === 'future' || lookback)
        ? lookup.cardRuleTerm(cardBook(), window.start,
          billLoadParts.cardMinimums.reduce((sum, card) => sum + savingsCents(card.amount, true), 0), heldSpend?.unexplainedPosted, budget) : null;
      const waitsHere = lookback ? (opts.cardWaits || opts.closedPeriods?.cardWaits || []).filter(row => row?.end === window.end) : [];
      if (!rule) finishedPendingPageCents += namedPending.reduce((sum, tx) => sum + savingsCents(Number(tx.amount), true), 0); // no walk of this period: the whole cash
      else if (namedPending.length && !waitsHere.length) {
        const waits = namedPending.map(tx => ({ end: window.end, date: tx.date, account: tx.atlasAccountId || tx.account, card: payingSidePayment(tx).cardId || payingSidePayment(tx).byAmountCard,
          cents: savingsCents(Number(tx.amount), true), state: 'listed', by: tx.id }));
        const held = lookup.cardRuleTerm(lookup.cardRuleBooks(plan, asOf, debts, { ...opts, cardWaits: waits }), window.start, 0, heldSpend?.unexplainedPosted, budget);
        if (held) finishedPendingPageCents += Math.max(0, held.cents - rule.cents);
      }
      const lateForWindow = () => {
        const lateBy = calendarOpts.lateBy ||= { cents: new Map(), views: new Map() };
        const viewOf = (period, reading) => calendarPeriodWaterfalls(plan, asOf, alloc, plans, debts,
          { ...reading, lateBy: { cents: lateBy.cents, views: new Map() }, periodWindows: completedPayPeriodWindows(plan, asOf, 6).filter(past => past.start === period.start) }).calendarPeriods[0];
        if (!lateBy.cents.has(window.start)) lateBy.cents.set(window.start, lateListedCents(cardCoverage, window, plan, asOf, opts, (period, reading) => {
          if (reading !== opts) return viewOf(period, reading);
          if (!lateBy.views.has(period.start)) lateBy.views.set(period.start, viewOf(period, reading));
          return lateBy.views.get(period.start);
        }));
        return lateBy.cents.get(window.start);
      };
      if (!rule && beyondMinimum && role !== 'future') {
        const late = lateForWindow();
        if (late.cents > 0) {
          // What of these same payments met a minimum due here is off already, in that minimum: withEarlyPaid did not count it as taken. The line of
          // credit's minimum stands here whole until it is paid here; each cent of a payment meets one of them.
          const refs = new Set(late.rows.map(tx => tx.coverageRef)), onCard = new Map();
          for (const tx of late.rows) { const card = payingSidePayment(tx)?.cardId || null; onCard.set(card, (onCard.get(card) || 0) + savingsCents(tx.amount, true)); }
          let met = 0;
          const meets = (card, cents) => { met += cents; if (onCard.has(card)) onCard.set(card, onCard.get(card) - cents); };
          for (const [card, rows] of beyondTerms?.earlyPaid || []) for (const row of rows) if (refs.has(row.ref)) meets(card, Math.max(0, row.cents - row.counted));
          let loan = onCard.get('heloc') || 0, paidHere = savingsCents(cardCredit?.credit?.lines?.find(line => line.id === 'heloc')?.paidBack?.amount || 0, true) || 0;
          for (const row of (billLoadParts?.cardMinimums || []).filter(row => row.debtId === 'heloc')) {
            const due = savingsCents(row.amount, true), here = Math.min(due, paidHere), cents = Math.min(due - here, loan);
            paidHere -= here; loan -= cents; meets('heloc', cents);
          }
          const cents = Math.max(0, late.cents - met);
          beyondMinimum = { ...beyondMinimum, cents: beyondMinimum.cents + cents };
          // The Credit card shows it on the card it went to, where every card is known.
          if (!onCard.has(null) && [...onCard.values()].reduce((sum, own) => sum + own, 0) === cents) {
            const rows = new Map(beyondMinimum.rows.map(row => [row.account, row]));
            for (const [account, own] of onCard) if (own > 0) rows.set(account, { count: 1, accountLabel: null, ...rows.get(account), account, amount: ((savingsCents(rows.get(account)?.amount || 0, true) || 0) + own) / 100 });
            beyondMinimum.rows = [...rows.values()].sort((a, b) => a.account.localeCompare(b.account));
          }
        }
      }
      const displayClosedMinimumOffset = overlap;
      if (rule) {
        // The same exact late-payment proof as the legacy path, never both.
        const late = new Map(), lateFacts = role === 'future' ? null : lateForWindow();
        if (lateFacts?.cents > 0) {
          const gross = lateFacts.rows.reduce((sum, tx) => sum + (savingsCents(tx.amount, true) || 0), 0);
          const books = cardBook();
          if (gross !== lateFacts.cents) late.set('', lateFacts.cents); // a partial aggregate does not name any one card
          else for (const tx of lateFacts.rows) {
            const own = books?.find(book => book.start <= tx.date && book.end >= tx.date);
            const id = own?.paymentCards.get(tx.id) || payingSidePayment(tx)?.cardId || '';
            late.set(id, (late.get(id) || 0) + savingsCents(tx.amount, true));
          }
        }
        // A close of an older build may not have taken an early payment of a minimum due here: then the minimum still stands. Its card term says so.
        const listedLate = new Set((currentPeriodActualsPacket(opts)?.transactions || []).filter(tx => tx.firstListedAt).map(tx => tx.coverageRef));
        const books = cardBook(), lacks = new Map();
        for (const [id, rows] of role !== 'future' && beyondTerms?.earlyPaid || []) for (const row of rows) if (row.untaken > 0 && !listedLate.has(row.ref)) {
          if (!lacks.has(row.start)) { const past = books.find(one => one.start === row.start); lacks.set(row.start, past ? Math.max(0, past.off - past.dueHere - row.took) : 0); }
          const part = Math.min(row.untaken, lacks.get(row.start));
          lacks.set(row.start, lacks.get(row.start) - part);
          if (part > 0) late.set(id, (late.get(id) || 0) + part);
        }
        for (const [id, cents] of late) { rule.cents += cents; rule.adjustment += cents; rule.byCard.set(id, (rule.byCard.get(id) || 0) + cents); }
        // Each card's own line says its part. One whose figure is withheld stays withheld.
        const lines = (cardCredit?.credit?.lines || []).map(line => {
          if (!Number.isFinite(line.deduction?.amount)) return line;
          const cents = rule.byCard.get(String(line.id)) || 0, beyond = rule.beyondByCard.get(String(line.id)) || 0;
          // Its parts still add up: what is asked, less what is counted above, plus what was sent beyond it.
          const target = Math.max(savingsCents(line.deduction.target || 0, true), cents - beyond);
          const offset=target+beyond-cents, netted=Math.min(offset,beyond,Math.max(0,savingsCents(line.deduction.beyondNetted||0,true)));
          return { ...line, deduction: { ...line.deduction, amount: cents / 100, target: target / 100, countedOffset: (offset-netted) / 100, beyondNetted: netted / 100, ...(beyond > 0 ? { paidBeyond: beyond / 100 } : {}) } };
        });
        if (cardCredit?.credit) cardCredit = { ...cardCredit, credit: { ...cardCredit.credit, lines, totals: { ...cardCredit.credit.totals,
          ...(Number.isFinite(cardCredit.credit.totals?.deduction?.amount) ? { deduction: { ...cardCredit.credit.totals.deduction, amount: rule.cents / 100 } } : {}) } } };
        const beside = rule.adjustment - rule.beyond;
        beyondMinimum = { ...beyondMinimum, cents: rule.beyond + (lookback ? Math.max(0, beside) : 0), spendingCardExcess: 0,
          rows: rule.beyondRows.map(({ account, ...row }) => ({ account, accountLabel: beyondMinimum.rows?.find(one => one.account === account)?.accountLabel || debts.find(debt => String(debt?.id) === account)?.label || null, ...row })) };
        overlap = lookback ? Math.max(0, -beside) : 0;
        if (lookback) cardAdjustmentCents = overlap ? -overlap : 0;
        else {
          cardAdjustmentCents = beside;
          cardCredit = { ...cardCredit, adjustmentCents: beside, creditCents: rule.cents, ruled: true };
        }
        if (cardCredit) cardCredit = { ...cardCredit, namedRefs: rule.namedRefs, unidentifiedCents: rule.unidentifiedCents, ...(!lookback&&rule.reorderedFacts?.length?{reorderedFacts:rule.reorderedFacts}:{}) };
      }
      const remainderWith = adjustment => afterBills != null && itemSpend != null && heldSpend != null && beyondMinimum != null
        && budget.hold != null && adjustment != null
        ? roundCent(afterBills - budget.hold - itemSpend.cents / 100 - heldSpend.cents / 100 - beyondMinimum.cents / 100
          - adjustment / 100) : null;
      const afterHouseholdBudget = remainderWith(cardAdjustmentCents);
      const budgetHoldTermTrust = typeof budget.hold === 'number' && Number.isFinite(budget.hold)
        ? (budget.coverageLost === true ? 'unavailable'
          : budget.holdTrust === 'estimated' ? 'estimated' : 'calculated') : 'unavailable';
      // The remainder is only as sure as the Credit deduction it takes, whatever its value: a zero adjustment can be the
      // fallback of unknown evidence (a withheld Spent deducts the target as the minimum), not proof that the target is the
      // minimum (#1573 review 7106640633). Complete card evidence keeps the deduction's own (calculated) trust.
      const balanceAfterDeductionsTrust = periodWaterfallCombinedTrust(afterBillsTrust, budgetHoldTermTrust,
        ...(cardAdjusts ? [cardCredit.remainderTrust] : []),
        // A payment known by its amount only makes the figure an estimate, finished and saved too (OD-042, OD-044).
        ...(cardCoverage.guessedDays?.some(day => day >= window.start && day <= window.end) ? ['estimated'] : []));
      const balanceAfterDeductionsTrustExceptCard = periodWaterfallCombinedTrust(afterBillsTrust, budgetHoldTermTrust);
      // PA-4 opening provenance for the planned close. The active opening is
      // the recorded/qualified opening; a projected opening is the carry's
      // own provenance only when it really is the carry. Any other projected
      // opening (the cutover-walk fallback) has no established trust, so the
      // close discloses unknown rather than borrowing a label. PA-1's
      // movement hold marks every projected opening estimated.
      const openingCarried = projected && openingSource === 'carry-forward';
      // An active opening read from startingCash rows takes those rows' own
      // qualification (the S1 stock qualifier's tag rule); a recorded
      // payday snapshot is calculated.
      const activeOpeningTrust = openingSource === 'snapshot' ? 'calculated'
        : periodWaterfallCombinedTrust(...startingCashOpeningRows(plan).map(startingCashRowTrust));
      const plannedOpeningTrust = !projected ? activeOpeningTrust
        : periodWaterfallCombinedTrust(openingCarried ? (incomingCarryTrust || 'unavailable') : 'unavailable',
          opts.s1CurrentBoundaryCreditEstimated === true || cardMatchSeedEstimated ? 'estimated' : 'calculated');
      // The planned close and its carry add only incomeAdded (receipts not
      // already inside the opening); the BAD identity keeps incomeTrust.
      const incomeAddedTrust = periodWaterfallTotalTrust(incomeAddedRows, 0, calendarIncomeContribution);
      // N3: the published remainder of a period whose spending is unknown is Unknown, but the cash it
      // carries to the next period is built on the estimated hold (max of plan and known posted).
      const plannedTermsTrust = periodWaterfallCombinedTrust(incomeAddedTrust, closeBillLoadTrust,
        budget.coverageLost === true ? 'estimated' : budgetHoldTermTrust);
      const balanceAfterDeductions = afterHouseholdBudget;
      const annualSavingsWindowEvents = annualSavingsEvents.filter(e => {
        const date = cashWalkDate(e, asOf);
        return date >= window.start && date <= window.end;
      });
      const annualSavingsNeedAmount = e => Math.max(0, -operatingEventAmount(e));
      const annualSavingsNeed = roundCent(annualSavingsWindowEvents
        .reduce((sum, e) => sum + annualSavingsNeedAmount(e), 0));
      // PA-4 (Atlas #809 B1): the annual provision is a deduction of the
      // planned close, so its own confidence feeds the close's trust. An
      // estimated provision is estimated; unknown confidence is unavailable,
      // never calculated merely because the amount is numeric.
      const annualSavingsNeedTrust = periodWaterfallTotalTrust(
        annualSavingsWindowEvents, annualSavingsNeed, annualSavingsNeedAmount);
      const termsWith = (balance, adjustment) => composeBalanceAfterDeductionsTerms(
        incomeTotal,
        periodBillLoad,
        planUnavailable ? null : budget.hold,
        balance,
        itemSpend?.cents > 0 ? itemSpend.cents / 100 : 0,
        heldSpend?.cents > 0 ? heldSpend.cents / 100 : 0,
        beyondMinimum?.cents > 0 ? beyondMinimum.cents / 100 : 0,
        adjustment ? adjustment / 100 : 0
      );
      const predictedEndingBalanceTerms = termsWith(balanceAfterDeductions, cardAdjustmentCents);
      // The display proof never enters the cash walk, repayment or opening.
      const independentTerms = independent?.start === window.start && role === 'active' && cardAdjusts
        && balanceAfterDeductionsTrustExceptCard !== 'unavailable' && cardCredit.remainderTrust !== 'unavailable'
        ? termsWith(remainderWith(cardCredit.adjustmentCents), cardCredit.adjustmentCents) : null;
      const cashAfterBills = !planUnavailable && paydayBoundaryOpening
        && incomeAdded != null && closeBillLoad != null
        ? roundCent((Number(opening) || 0) + incomeAdded - closeBillLoad)
        : null;
      const annualSnapshotCarryUnknown = paydayBoundaryOpening && annualSavingsHistory.some(e =>
        e.date >= openingAsOf && e.date >= window.start && e.date <= window.end
        && calendarOccurrenceRepresented(representedSavings, observedSavings, e.id, e.date));
      // R1 (Atlas #787 6542859623; #830 6584800595): with card coverage
      // READY, an uncovered card purchase that neither this close's household
      // hold nor its bill load deducts is still owed from the opening cash,
      // so the close deducts it once and it never returns to a later
      // remainder or sweep. Zero publishes nothing new.
      // A4b: the item term above is the close's too (never also as an
      // earlier card reserve).
      const activeClose = role === 'active' && !lookback && !planUnavailable;
      const closeCardCash = activeClose
        ? readyCloseCardReserveCents(plan, asOf, opts, cardCoverage,
          assignedBillRows.filter(row => billBelongsOnPaydayWaterfall(row, openingAsOf, openingSource)), itemSpend?.refs,
          { asOf: openingAsOf, source: openingSource }, budget.spendingCycle, deductedBillAmount, cardCredit)
        : null;
      const readyCardCash = activeClose && cardCoverage.status === 'ready'
        ? closeCardCash : { reserve: 0, posted: 0 };
      const earlierCardReserve = closeCardCash?.reserve;
      // The close takes the same card term Balance After Deductions takes, from the one card-target publication
      // (periodCardCredit). The bill load already holds the scheduled minimum and the hold the counted purchases.
      // cardRepaymentAdjustment = Credit − the minimums. 3.8 (CORE1-r4 R36): purchases the hold already counts offset the
      // minimum in Credit too, so the adjustment is negative where they cover it (the close rises with Balance After
      // Deductions). A withheld adjustment withholds the close.
      const afterCloseDeductions = cardCash => cashAfterBills != null && !annualSavingsUnknown && !annualSnapshotCarryUnknown
        && cardCash != null && itemSpend != null && heldSpend != null && beyondMinimum != null && budget.hold != null
        && cardAdjustmentCents != null
        ? roundCent(cashAfterBills - (cardCash.additionalBills || 0) - budget.hold - annualSavingsNeed
          - cardCash.reserve / 100 - itemSpend.cents / 100 - heldSpend.cents / 100
          - beyondMinimum.cents / 100 - cardAdjustmentCents / 100 - cardCash.posted / 100 + (cardCash.released || 0) / 100) : null;
      const cashAfterHouseholdBudget = afterCloseDeductions(readyCardCash);
      // PA-4a-2b option (b): under a card hold the active planned close and
      // its dependent carry consume ONE qualified result on the close's own
      // basis (the rows this close deducts, from its opening). Only a
      // qualified result is published or carried, with any evidenced
      // settlement overlap counted once; every other path is unknown.
      const activeCardClose = role === 'active' && !lookback && !planUnavailable && cardCoverage.status === 'unavailable'
        ? (!cardMatchEstimateEligible(plan, cardCoverage, opts) ? { status: 'hard', reason: null }
          : cardMatchQualification(plan, cardCoverage, withSavingsItemCardRow(plan, budget, asOf, opts), { kind: 'close', openingAsOf, openingSource,
            rows: assignedBillRows.filter(row => billBelongsOnPaydayWaterfall(row, openingAsOf, openingSource)) },
          { ...opts, asOf }))
        : null;
      // A proved transfer closes the previous period's Surplus and leaves
      // this period's Bills cash once. It never becomes household spending.
      const moved = role === 'active' && !lookback && paydayBoundaryOpening
        ? savingsMovedAfterOpening(plan, opts, window, asOf, openingAsOf, openingSource) : 0;
      const plannedCloseBase = !activeCardClose ? cashAfterHouseholdBudget
        : activeCardClose.status === 'qualified' && cashAfterHouseholdBudget != null
          ? cashAfterHouseholdBudget : null;
      const plannedCloseCash = plannedCloseBase == null || moved == null ? null
        : roundCent(plannedCloseBase - moved / 100);
      const partialCloseBase = closeCardCash?.partial ? afterCloseDeductions(closeCardCash) : null;
      const partialClose = partialCloseBase != null && moved != null;
      const displayedClose = partialClose ? roundCent(partialCloseBase - moved / 100) : plannedCloseCash;
      // S1 payday sweep (owner direction 2026-10-14 via Atlas, superseding
      // the net-surplus-only sweep of PR #616 where they conflict): one
      // Forecast-owned sweep per future period, published on the period
      // here and consumed identically by the Budget opening chain below
      // and by the Savings closing projection. The sweep is the period's
      // full positive available Bills remainder, including inherited
      // opening cash. The available remainder is the physical cash
      // leftover: cashAfterHouseholdBudget notionally deducts the period's
      // savings-funded annual-bill provision (annualSavingsNeed), but that
      // provision is not a Bills payment — the Savings ledger debits the
      // goal cost itself, once — so the provisioned cash is physically in
      // Bills at period end and is part of what sweeps. The incoming
      // period's own paycheck is not part of the sweep: it leaves Bills at
      // the next period's payday, before that period's income lands. A
      // negative remainder sweeps nothing and stays visible in Bills; no
      // Savings draw covers it. When the cash leftover is unknown the
      // sweep is unknown (null), never an invented zero.
      // S1 repair (blocker 1): restore to this period's available
      // remainder the goal bills the Savings ledger pays — the closing
      // projection's overlap rule, applied here where the sweep is
      // published. Budget deducted the goal bill inside the period's bill
      // load; the ledger debits the full cost once as a goal cost, so the
      // physical Bills remainder excludes the deduction. Restoring it
      // only inside Savings (the pre-repair shape) let the first
      // overlap-adjusted credit differ from Budget's published sweep and
      // moved every later sweep basis. An ambiguous or unamounted goal
      // deduction makes the remainder unknown, mirroring the closing
      // projection's hold.
      let goalOverlap = 0;
      let goalOverlapUnknown = false;
      // Rows whose restoration cancels their bill-load deduction exactly
      // (same row; billAssignedAmount equals planned/amount): no longer a
      // dependency of the future carry's trust.
      const goalRestoredRows = new Set();
      if (goalPayments.length && periodBillLoad != null && role !== 'lookback') {
        for (const payment of goalPayments) {
          if (payment.date < (role === 'active' ? asOf : window.start) || payment.date > window.end) continue;
          const deducted = (assignedBillRows || []).filter(b => b.id === payment.id && b.date === payment.date
            && billBelongsOnPaydayWaterfall(b, openingAsOf, openingSource));
          if (deducted.length > 1) { goalOverlapUnknown = true; break; }
          if (deducted.length) {
            const cents = savingsCents(deducted[0].planned != null ? deducted[0].planned : deducted[0].amount);
            if (cents == null) { goalOverlapUnknown = true; break; }
            goalOverlap = roundCent(goalOverlap + cents / 100);
            if (!deducted[0].scheduledFeeAllowance && cents >= 0) goalRestoredRows.add(deducted[0]);
          }
        }
      }
      const sweepIncomeKnown = !(plan.income || []).some(stream =>
        occurrences(stream, window.start, window.end).length
          && savingsCents(streamAmount(stream, opts, plan)) == null);
      const availableRemainder = cashAfterHouseholdBudget != null && !goalOverlapUnknown && sweepIncomeKnown
        ? roundCent(cashAfterHouseholdBudget + annualSavingsNeed + goalOverlap) : null;
      // The other account is never transferred. A separately routed
      // future movement ends the usefulness of a static account split.
      const splitCash = opts.paydayCashSplit;
      const separateRoute = splitCash && (income.some(row => row.date > asOf && !row.alreadyInCash
        && (incomeDepositAccountId(row.id) !== BILLS_ACCOUNT_ID
          || (plan.income || []).some(s => s.id === row.id && s.depositAccount && s.depositAccount !== BILLS_ACCOUNT_ID)))
        || assignedBillRows.some(row => row.date >= asOf && row.payingAccount && row.payingAccount !== BILLS_ACCOUNT_ID
          && !row.cardPaid && row.settlement !== 'represented' && row.settlement !== 'opening')
        || (plan.commitments || []).some(row => row.date >= window.start && row.date >= asOf && row.date <= window.end
          && row.payingAccount && row.payingAccount !== BILLS_ACCOUNT_ID));
      let paydaySweep = !planUnavailable && role === 'future' && !separateRoute
        && availableRemainder != null
        ? roundCent(Math.max(0, availableRemainder)) : null;
      let extraAllocated = 0;
      let extraDebt;
      // Amendment 3.3, decision 4: an unidentified credit into Bills pays no extra debt and carries or sweeps no cash, in any period.
      const unidentifiedCredit = !lookback && cardCoverage.unidentifiedReturn === true;
      if (planUnavailable || (!lookback && (cardCoverage.status === 'unavailable' || unidentifiedCredit || annualSavingsUnknown))) {
        extraDebt = {
          allocated: null,
          target: null,
          status: 'unavailable',
          reason: planUnavailable
            ? opts.operatingPlanNote || 'Current plan unavailable. The dated opening is stale.'
            : annualSavingsUnknown ? 'An annual planned savings cost has unknown amount or timing.' : cardCoverage.reason || cardCoverage.estimateReason,
        };
      } else {
        if (!lookback && afterHouseholdBudget != null) {
          const room = roundCent(Math.max(0, afterHouseholdBudget - buffer - annualSavingsNeed));
          const heldCardMinimums = billLoadParts && billLoadParts.rows
            ? billLoadParts.rows.filter(mark => mark && mark.part === 'cardMinimum' && mark.debtId
              && mark.row && mark.row.settlement !== 'represented')
              // D5: the live balance already reflects a posted part payment, so
              // only the row's unpaid remainder is still held (paydayAllocation
              // holds the same remainder); an unknown remainder keeps the plan.
              .map(mark => ({ debtId: mark.debtId, amount: Number.isFinite(mark.row.remaining)
                && mark.row.remaining >= 0 && mark.row.remaining * 100 <= mark.cents ? mark.row.remaining : mark.cents / 100,
              carriedRemainder: mark.row.carriedRemainder }))
            : (billLoadParts && billLoadParts.cardMinimums) || [];
          const absorbable = paydayExtraDebtAbsorbable(
            Object.assign({}, opts, { debts: debts || opts.debts || [],
              heldCardMinimums: remainingCardMinimumHolds(plan, asOf, opts, heldCardMinimums) }), priority);
          extraAllocated = roundCent(Math.min(room, absorbable));
        }
        extraDebt = {
          allocated: extraAllocated,
          target: priority.target,
          status: priority.status,
          reason: priority.reason,
        };
      }
      const afterDebtRepayment = afterHouseholdBudget != null && extraDebt.allocated != null
        ? roundCent(afterHouseholdBudget - extraAllocated) : null;
      const purchaseRoom = !lookback && afterDebtRepayment != null
        ? roundCent(Math.max(0, afterDebtRepayment - buffer - annualSavingsNeed)) : 0;
      const purchases = calendarPeriodPurchases(plans, purchaseRoom, role);
      const afterBigPurchases = afterDebtRepayment != null
        ? roundCent(afterDebtRepayment - purchases.taken) : null;
      const cards = revolvingCardsGlance(plan, debts, extraDebt);
      const leftover = {
        currentBalance: opening,
        afterBills,
        afterHouseholdBudget,
        afterDebtRepayment,
        afterBigPurchases,
      };
      const visaPaymentBackfill = planUnavailable ? [] : publishedVisaPayments(plan, asOf, opts).filter(row =>
        row && row.date && row.date >= window.start && row.date <= window.end);
      carryTrust = null;
      if (planUnavailable || (lagOpening && role === 'active')) {
        previousEnding = null;
        unavailableOpeningLost = true;
        openingChainLost = true;
      } else if (unidentifiedCredit) {
        previousEnding = null;
        openingChainLost = true;
      } else if (role === 'active' || (role === 'future' && openingKnown)) {
        // The next period opens from this period's physical cash leftover
        // (availableRemainder) minus the published payday sweep, so the
        // Budget opening consumes exactly the sweep the Savings closing
        // projection credits. A negative leftover carries in full (the
        // sweep is zero), staying visible.
        if (role === 'active') {
          // The first projected transfer follows the same rule as later
          // ones. Require agreement between the existing close calculation
          // and the independently routed Bills estimate. Neither is cash
          // permission. An assumed elapsed receipt cannot fund a transfer.
          const principalDay = cardCoverage.status === 'ready' && lastUnbudgetedPrincipal(cardCoverage);
          const unaccountedPayment = principalDay && (!openingAsOf || principalDay >= openingAsOf);
          const liveRemainder = !possiblePayrollOverlap && splitCash && !separateRoute && !openingChainLost && !earlyReceiptUnproven && !unaccountedPayment
            && (Number.isSafeInteger(opts.s1UnreceivedCents)
              || !income.some(row => row.date <= asOf && row.actual == null && calendarIncomeContribution(row) > 0))
            && !opts.s1CurrentBoundaryCreditEstimated && ['incumbent', 'ready'].includes(cardCoverage.status);
          if (liveRemainder) activeBillsReading = billsAccountPeriodBalance(plan, asOf, calendarOpts);
          const agrees = value => liveRemainder && Number.isSafeInteger(value) && activeBillsReading?.status === 'ready'
            && savingsCents(activeBillsReading.amount, true) === value;
          const combined = Object.hasOwn(opts, 's1CurrentBillsStockCents');
          if (combined || opts.livePayday) {
            // Seed from current Bills, which already contains every observed
            // inflow and transfer. Apply this waterfall's remaining deductions
            // once, then the current receipt-qualified future credit. Original
            // current-period display fields keep their existing snapshot basis.
            const stock = combined ? opts.s1CurrentBillsStockCents : splitCash?.billsCents;
            const remainingBudgetKnown = budget.items.every(row =>
              savingsCents(row.hold) != null && savingsCents(row.spent, true) != null);
            // PA-4a-2b: under a card hold, card spend is not relieved as if
            // Bills cash had left. Only an eligible matching-only hold with
            // qualified settlement terms seeds an ESTIMATED opening.
            const cardHeld = cardCoverage.status === 'unavailable';
            let remainingBudget = !remainingBudgetKnown ? null
              : cardHeld ? cardMatchPeriodRemaining(plan, cardCoverage,
                { householdBudget: budget.items, bills: assignedBillRows, spendingCycle: budget.spendingCycle }, asOf, opts)
              : budget.items.reduce((sum, row) =>
                sum + Math.max(0, savingsCents(row.hold) - savingsCents(householdRowSpent(row), true)), 0);
            // One D: when Savings planning qualified the same card-corrected
            // allowance, the seed must agree with it to the cent.
            const cardRemainingAgrees = !cardHeld || !Object.hasOwn(opts, 's1CardRemainingHouseholdCents')
              || opts.s1CardRemainingHouseholdCents === remainingBudget;
            if (!cardRemainingAgrees) remainingBudget = null;
            if (cardHeld && remainingBudget != null) cardMatchSeedEstimated = true;
            // R1 (Atlas #787 6542859623): with card coverage READY, max(hold -
            // spent) relieves card spending as if its Bills cash had left.
            // Only the confirmed, covered part has left (the stock already
            // shows it). The ledger's uncovered remainder - current purchases
            // relieved through H plus carried ones H never held - is still
            // owed from Bills, so the seed withholds it once. The relief and
            // this withholding cancel for in-H purchases, so nothing is
            // subtracted twice. Ready means the ledger is qualified, not that
            // its reserved cash may sweep.
            if (!cardHeld && remainingBudget != null) {
              const reserve = readyCardReserveCents(cardCoverage, plan, asOf, budget);
              remainingBudget = reserve == null ? null : remainingBudget + reserve;
            }
            const futureIncome = income.filter(row => row.date > asOf
              && !row.alreadyInCash && !row.notReliedUpon
              && !['represented', 'opening', 'not-relied-upon'].includes(row.settlement));
            const incomeKnown = futureIncome.every(row => savingsCents(row.amount) != null);
            // The seed's own cash is current Bills stock: a held early leg it
            // provably holds is not added again; an unproven one withholds it.
            const stockSeed = { kind: 'stock', asOf, accounts: [BILLS_ACCOUNT_ID],
              reconciled: opts.s1CurrentBillsStockReconciled === true };
            let stockLegUnproven = false;
            const futureIncomeAdded = futureIncome.reduce((sum, row) => {
              const contribution = calendarIncomeContribution(row);
              if (!(contribution > 0) || !Array.isArray(row.earlyReceiptLegs)) return sum + contribution;
              const overlap = earlyReceiptSeedOverlap(row, stockSeed);
              if (overlap.unproven) stockLegUnproven = true;
              return sum + Math.max(0, contribution - overlap.inside);
            }, 0);
            const remainingBills = periodWaterfallBillLoad(assignedBillRows, asOf, 'cutover-opening', deductedBillAmount);
            const overlap = goalPayments.filter(p => p.date >= asOf && p.date <= window.end)
              .reduce((sum, p) => sum + periodWaterfallBillLoad(assignedBillRows.filter(b =>
                b.id === p.id && b.date === p.date), asOf, 'cutover-opening', deductedBillAmount), 0);
            let credit = combined ? opts.s1CurrentBoundaryCreditCents : 0;
            // With no current credit permission, an independent zero-receipt
            // tail can still establish Bills. Otherwise the seam is unknown.
            const creditKnown = Number.isSafeInteger(credit) || incomeTotal === 0;
            let seed = Number.isSafeInteger(stock) && remainingBudget != null && incomeKnown && !stockLegUnproven
              && periodBillLoad != null && !goalOverlapUnknown && !annualSavingsUnknown && sweepIncomeKnown && creditKnown
              ? stock + Math.round((futureIncomeAdded - remainingBills + overlap) * 100) - remainingBudget - (credit || 0) : null;
            if (opts.livePayday && Number.isSafeInteger(credit) && Number.isSafeInteger(seed)
                && agrees(seed + credit)) {
              // Savings can project a qualified salary by the close. The
              // operating path separately excludes an unobserved deposit.
              const expected = opts.s1UnreceivedCents || 0;
              const remaining = seed + credit + expected;
              // A balance-derived transfer cannot spend a card reserve
              // still present in the plan. Compare like-for-like Bills
              // remainders after restoring Savings-funded costs. Keep
              // both readings, but don't invent a transfer or an opening.
              // The bank stock already reflects the move. Only the plan
              // ceiling still starts from payday morning.
              const beforeTransfer = savingsCents(availableRemainder, true);
              const planned = beforeTransfer == null || moved == null ? null : beforeTransfer - moved;
              const exceedsCardPlan = remaining > 0 && cardAdjusts && cardCredit.creditCents > 0
                && Number.isSafeInteger(planned) && remaining > planned;
              if (moved != null && !exceedsCardPlan) {
                paydaySweep = Math.max(0, remaining) / 100;
                credit = Math.max(0, remaining) - expected;
                seed = Math.min(0, remaining);
              }
            }
            // An unknown first transfer is not a zero transfer. The
            // independently dated active view remains useful either way.
            if (opts.livePayday && paydaySweep == null) seed = null;
            // A receipt-qualified pooled entitlement cannot draw from another
            // account to make this Bills-only seam work. Preserve its current
            // funding disclosure, but withhold the dependent projection.
            previousEnding = Number.isSafeInteger(seed) && !(credit > 0 && seed < 0) ? seed / 100 : null;
            if (previousEnding != null && cardMatchSeedEstimated && opts.cardMatchingPrivateChain !== true) {
              cardMatchOpeningEstimate = { opening: previousEnding, trust: 'estimated',
                basis: opts.s1CurrentBoundaryCreditEstimated === true
                  ? 'reported-balance-movement-and-card-matching' : 'card-matching-unresolved',
                reason: 'Estimated opening withheld until card purchase matching is recognised here: ' + cardCoverage.reason };
              previousEnding = null;
            }
            if (previousEnding == null) openingChainLost = true;
            else {
              // The boundary credit is this seed's sweep: cash that leaves the
              // carry, so membership is not inherited across a positive one.
              carriedLegSeed = credit > 0 ? earlyReceiptSweptSeed(stockSeed) : stockSeed;
              // Seed provenance: qualified Bills stock (calculated), the
              // selected future receipts, remaining bills net of the goal
              // rows the overlap restores exactly, remaining budget and the
              // boundary credit. The Savings-funded annual provision is not
              // in this expression and does not taint it.
              const goalIds = goalPayments.filter(p => p.date >= asOf && p.date <= window.end)
                .map(p => p.id + '@' + p.date);
              const seedBillRows = assignedBillRows.filter(row => billBelongsOnPaydayWaterfall(row, asOf, 'cutover-opening')
                && !goalIds.includes(row.id + '@' + row.date));
              // The boundary credit is max(0, native surplus + restored goal
              // overlap - saved - transferred) - unreceived income: it moves
              // with every active income, bill and budget term except the
              // goal rows its overlap restores exactly. Sign-sensitive, so a
              // zero credit keeps those dependencies.
              const creditBillRows = assignedBillRows.filter(row =>
                billBelongsOnPaydayWaterfall(row, openingAsOf, openingSource)
                && !(goalIds.includes(row.id + '@' + row.date) && !row.scheduledFeeAllowance
                  && deductedBillAmount(row) === Number(row.planned != null ? row.planned : row.amount)));
              const creditTrust = Number.isSafeInteger(credit) ? periodWaterfallCombinedTrust(
                opts.s1CurrentBoundaryCreditEstimated === true ? 'estimated' : 'calculated', incomeTrust,
                periodWaterfallTotalTrust(creditBillRows, closeBillLoad, row => row.planned != null ? row.planned : row.amount),
                budgetHoldTermTrust) : 'calculated';
              carryTrust = periodWaterfallCombinedTrust(
                periodWaterfallTotalTrust(futureIncome, 0, calendarIncomeContribution),
                periodWaterfallTotalTrust(seedBillRows, remainingBills,
                  row => row.scheduledFeeAllowance ? row.scheduledFeeAllowance.periodCost : deductedBillAmount(row)),
                budgetHoldTermTrust, creditTrust);
            }
          } else {
            // Incumbent noncombined publication, with no Savings sweep consumer.
            // PA-4a-2b (C7): a card-held close that is not qualified cannot
            // feed a numeric dependent opening; a qualified one carries its
            // reconciled value.
            // Q6 (Atlas 6541992380 (3)): a qualified scoped close whose cash
            // carry has no inspectable reconciliation term is not carried.
            previousEnding = activeCardClose && activeCardClose.carryReason ? null : plannedCloseCash;
            // A ready purchase ledger can also leave principal outside the
            // scoped close (#2482). Preserve Surplus and close, but refuse
            // to spend that cash again, including via the fallback walk.
            if (unaccountedPayment) {
              previousEnding = null;
              openingChainLost = true;
            }
            // An unproven early leg leaves this close's cash unresolved: no
            // later opening may come from it or from the fallback walk.
            if (earlyReceiptUnproven || possiblePayrollOverlap) { previousEnding = null; openingChainLost = true; }
            let carrySeed = legSeed;
            // R1: an unknown ready-card deduction is not replaced by the
            // fallback cash walk, which would sweep the protected cents.
            if ((activeCardClose || earlierCardReserve == null || budget.hold == null) && previousEnding == null) openingChainLost = true;
            let splitBillsStockTrust = null;
            if (previousEnding != null && openingKnown && opening != null) {
              const rows = (plan.startingCash?.breakdown || []).filter(r =>
                r && HOUSEHOLD_CHEQUING_IDS.includes(r.id));
              const others = HOUSEHOLD_CHEQUING_IDS.filter(id => id !== BILLS_ACCOUNT_ID);
              const rowOf = id => rows.find(r => r.id === id);
              const listed = id => (plan.accounts || []).some(a => a?.id === id);
              const present = id => !!rowOf(id) || listed(id);
              const finite = r => r && r.value != null && Number.isFinite(Number(r.value));
              if (others.some(present)) {
                const bills = rowOf(BILLS_ACCOUNT_ID);
                const split = finite(bills) && rows.every(finite)
                  && others.every(id => !present(id) || finite(rowOf(id)))
                  && roundCent(rows.reduce((sum, r) => sum + Number(r.value), 0)) === roundCent(opening);
                if (split) {
                  previousEnding = roundCent(previousEnding - (opening - Number(bills.value)));
                  splitBillsStockTrust = startingCashRowTrust(bills);
                  // The carry keeps only the Bills share of the opening.
                  carrySeed = carrySeed && { ...carrySeed, accounts: [BILLS_ACCOUNT_ID] };
                }
                else if (!others.every(id => rowOf(id) ? Number(rowOf(id).value) === 0 : !listed(id))) {
                  previousEnding = null;
                  openingChainLost = true;
                }
              }
            }
            if (periodBillLoad == null || goalOverlapUnknown) openingChainLost = true;
            // The carry is this close's cash: recorded opening (or, after
            // the split, the recorded Bills stock), income, bills, budget
            // and the annual provision it deducts.
            if (previousEnding != null) {
              carriedLegSeed = carrySeed;
              carryTrust = periodWaterfallCombinedTrust(splitBillsStockTrust || activeOpeningTrust,
                plannedTermsTrust, annualSavingsNeedTrust);
            }
          }
        } else {
          previousEnding = paydaySweep != null && !earlyReceiptUnproven ? roundCent(availableRemainder - paydaySweep) : null;
          if (paydaySweep == null || earlyReceiptUnproven) openingChainLost = true;
          // A positive sweep moves cash out of the carry: membership is not
          // inherited across it, so a later leg on this carry is unproven.
          if (previousEnding != null) carriedLegSeed = paydaySweep > 0 ? earlyReceiptSweptSeed(legSeed) : legSeed;
          // remainder - max(0, remainder) is sign-sensitive, so every input
          // that can move the remainder stays a dependency, even when the
          // carry is zero. The annual provision is restored exactly (same
          // variable) and exact goal-row restorations cancel their load.
          if (previousEnding != null) {
            const carryBillRows = assignedBillRows.filter(row =>
              billBelongsOnPaydayWaterfall(row, openingAsOf, openingSource) && !goalRestoredRows.has(row));
            carryTrust = periodWaterfallCombinedTrust(plannedOpeningTrust, incomeAddedTrust,
              periodWaterfallTotalTrust(carryBillRows, closeBillLoad, row => row.planned != null ? row.planned : row.amount),
              budgetHoldTermTrust);
          }
        }
      } else {
        previousEnding = null;
      }
      periods.push({
        id: window.id,
        label: window.label,
        rangeLabel: window.rangeLabel || null,
        start: window.start,
        end: window.end,
        role,
        projected,
        lookback,
        openingKnown,
        paydayBoundaryOpening,
        opening,
        openingAsOf,
        openingSource,
        liveCurrentBalance: role === 'active' ? liveCurrentBalance : null,
        currentBalance: opening,
        income: planUnavailable ? [] : income,
        incomeAdded,
        incomeTotal,
        incomeTrust,
        // Published only when it fires, so every unaffected period's
        // publication stays byte-identical to the incumbent shape.
        ...(incomeUnavailableReason ? { incomeUnavailableReason } : {}),
        // Finish-line audit finding 13 (Other income): a completed period
        // the packet cannot cover (older than the fetch window, or coverage
        // incomplete) has unobserved unplanned credits. Its Other income is
        // unknown, not 0, so the amount is null and the row says so. Any
        // credit the packet does hold stays listed. This is the boundary
        // #1062 uses for the household hold (lookbackActualsCoverageState).
        // Nothing here feeds available, the bill load, BAD or the walk.
        otherIncome: planUnavailable
          ? { amount: 0, items: [] }
          : lookback && currentPeriodActualsPacket(opts)
            && !['precise', 'posted-only'].includes(lookbackActualsCoverageState(window.start, window.end, opts).remainingClaim)
            ? { amount: null, items: otherItems, unavailable: true }
            : { amount: otherAmount, items: otherItems },
        available,
        // Item 12: carried copies are listed after the counted rows and are
        // read by no total above.
        bills: planUnavailable ? [] : bills,
        ...(visaPaymentBackfill.length ? { visaPaymentBackfill } : {}),
        // Listed once: the period's own held rows (below) are the authority.
        ...(role === 'active' && cardCoverageState(plan, asOf, opts).status !== 'incumbent'
          ? { cardPurchaseCoverage: coverageListedOnce(cardCoverageState(plan, asOf, opts),
            !planUnavailable ? budget.heldOutflows : null) } : {}),
        // A completed period's total withholds on the same in-window unknown
        // amount as unconfirmedBills: an unknown bill is never summed as 0.
        // An open period whose bill load is unknown (a scheduled amount with
        // no row, such as an unknown obligation) publishes no known total or
        // remainder over it either.
        totalBillsThisPeriod: planUnavailable || (lookback && scheduledBillAmountUnknown)
          || (!lookback && billLoadUnknown) ? null : totalBillsThisPeriod,
        paidBills,
        // A completed period's remainder is settlement evidence, not an
        // amount due: it stays 0 by contract (#931) and its unknown is carried
        // by unconfirmedBills. Only an open period withholds it.
        remainingBills: planUnavailable || (!lookback && billLoadUnknown) ? null : remainingBills,
        ...(billLoadUnknownFrom ? { billLoadUnknownFrom } : {}),
        // Completed periods only, so every other period's publication is
        // unchanged: bills the evidence does not prove paid.
        ...(lookback ? historicalUnconfirmedBillsPublication(bills, scheduledBillAmountUnknown) : {}),
        periodBillLoad,
        periodBillLoadTrust,
        afterRemainingBills,
        afterBills,
        afterBillsTrust,
        householdBudget: planUnavailable ? [] : displayBudgetItems(),
        // Savings audit (PR 1): display only. Already in observed Savings;
        // not in budgetHold, Balance After Deductions, the close or the sweep.
        ...(!planUnavailable && budget.savingsPaid ? { savingsPaidSpending: budget.savingsPaid } : {}),
        // Rank 18: the held rows and the one term BAD and the close deduct.
        // The total is the deducted term itself; when the term was not
        // computed (actuals not ready) the listed rows have no published total.
        ...(!planUnavailable && budget.heldOutflows ? { heldOutflowsToConfirm: {
          total: heldSpendComputed && heldSpend != null ? heldSpend.cents / 100 : null, recon: budget.heldOutflows,
          ...(heldSpend?.unexplainedPostedCashCents > 0
            ? { unexplainedPostedCash: heldSpend.unexplainedPostedCashCents / 100,
              // CORE1-r4 R14 (B2b): the debits that make it up, each shown as its own Other spending row (display only).
              ...(Array.isArray(heldSpend.unexplainedPosted) && heldSpend.unexplainedPosted.length
                ? { unexplainedPostedRefs: heldSpend.unexplainedPosted.map(r => ({ id: r.id, amount: r.cents / 100 })) } : {}) } : {}),
          // Grok Bot condition 3: the term is Unavailable because the
          // card-minimum owner could not read a record; name what, never 0.
          ...(budget.heldOutflows.some(row => row && row.cardMinimumUnknown === true)
            ? { cardMinimumUnreadable: cardMinimumUnreadableNames(currentPeriodActualsPacket(opts)) } : {}) } } : {}),
        // Grok Bot: the per-card rows the beyond-minimum term deducts once.
        ...(!planUnavailable && beyondMinimum && beyondMinimum.rows.length
          ? { manualCardPaymentsBeyondMinimum: { total: beyondMinimum.cents / 100, rows: beyondMinimum.rows,
              ...(beyondMinimum.spendingCardExcess ? { spendingCardExcess: beyondMinimum.spendingCardExcess / 100 } : {}) } } : {}),
        // LEDGER A item 3: display only, never in a total (see calendarHouseholdBudget).
        ...(!planUnavailable && budget.unlinkedRefunds ? { unlinkedRefunds: budget.unlinkedRefunds } : {}),
        budgetHold: planUnavailable ? null : budget.hold,
        budgetHoldTrust: !planUnavailable && budget.holdUnproven === true ? 'unavailable'
          : !planUnavailable && budget.holdTrust === 'estimated' ? 'estimated' : null,
        ...(!planUnavailable && ((budget.ledgerTargetWithheld === true && budget.targetsInvalid !== true
            // SEAM1-r2 D5: a target never set has nothing to confirm; it is missing (its row says so).
            && budget.items.some(row => row && row.withheldReason === 'ledger-budget-unavailable' && row.targetMissing !== true))
          || budget.scopedCardBudgetHold === true) ? { budgetHoldStatus: 'to-confirm' } : {}),
        // Published only when it fires, so every unaffected period keeps its incumbent shape.
        ...(!planUnavailable && budget.coverageLost === true ? { householdActualsUnavailable: true } : {}),
        balanceAfterDeductionsTrust: balanceAfterDeductionsTrust === 'calculated'
          ? null : balanceAfterDeductionsTrust,
        spendingCycleLabel,
        spendingCycle: planUnavailable ? null : budget.spendingCycle,
        cycleUnresolved: budget.cycleUnresolved === true,
        operatingPlanUnavailable: planUnavailable,
        operatingPlanNote: planUnavailable
          ? (opts.operatingPlanNote
            || 'Current plan unavailable. The dated opening is stale.')
          : null,
        afterHouseholdBudget,
        balanceAfterDeductions,
        paydaySweep,
        // Decision 1 / PA-4a-2b: openings and sweeps derived from an
        // estimated basis carry the estimated tag and their typed basis.
        ...(opts.s1CurrentBoundaryCreditEstimated === true && !cardMatchSeedEstimated && projected
          ? { openingTrust: 'estimated', paydaySweepTrust: 'estimated',
            openingBasis: 'reported-balance-movement-hold' } : {}),
        ...(cardMatchSeedEstimated && projected && opts.cardMatchingPrivateChain === true
          ? { openingTrust: 'estimated', paydaySweepTrust: 'estimated' } : {}),
        ...(projected && cardMatchOpeningEstimate ? (() => {
          const estimate = cardMatchOpeningEstimate;
          cardMatchOpeningEstimate = null;
          return { cardMatchingEstimate: estimate };
        })() : {}),
        predictedEndingBalance: afterHouseholdBudget,
        predictedEndingBalanceIdentity: afterHouseholdBudget != null
          ? 'balance-after-deductions' : null,
        predictedEndingBalanceTerms,
        ...(waitsHere.length && !rule ? { cardWaitsUnread: true } : {}), // the walk says nothing of this period: its figure cannot hold them
        ...earlyReceiptCloseReason(earlyReceiptUnproven, plannedPeriodClosePublication(lookback ? null : displayedClose, {
          // The close's own bill term (its opening exclusion), not BAD's.
          opening: paydayBoundaryOpening ? opening : null, incomeAdded,
          periodBillLoad: partialClose ? roundCent(closeBillLoad + closeCardCash.additionalBills) : closeBillLoad,
          ...(moved > 0 ? { savingsTransferAfterOpening: moved / 100 } : {}),
          budgetHold: planUnavailable ? null : budget.hold, annualSavingsNeed,
          ...(earlierCardReserve > 0 ? { earlierCardPurchaseReserve: earlierCardReserve / 100 } : {}),
          ...(closeCardCash?.posted > 0 ? { postedCardPayments: closeCardCash.posted / 100 } : {}),
          ...(closeCardCash?.released > 0 ? { releasedCardMinimum: closeCardCash.released / 100 } : {}),
          ...(itemSpend?.cents > 0 ? { savingsItemSpending: itemSpend.cents / 100 } : {}),
          ...(heldSpend?.cents > 0 ? { heldOutflowSpending: heldSpend.cents / 100 } : {}),
          ...(beyondMinimum?.cents > 0 ? { manualCardPaymentBeyondMinimum: beyondMinimum.cents / 100 } : {}),
          ...(cardAdjustmentCents ? { cardRepaymentAdjustment: cardAdjustmentCents / 100 } : {}),
        }, [plannedTermsTrust, annualSavingsNeedTrust, plannedOpeningTrust,
          ...(lookback ? [] : [partialClose ? 'estimated' : cardCoverageTrust(cardCoverage)]),
          ...(cardAdjusts ? [cardCredit.remainderTrust] : [])],
        partialClose ? 'partial' : lookback || cardCoverage.status !== 'unavailable' ? 'none'
          : activeCardClose ? (activeCardClose.status === 'qualified' ? 'match'
            : activeCardClose.status === 'hard' ? 'hard' : 'unqualified')
          : cardMatchEstimateEligible(plan, cardCoverage, opts) ? 'match' : 'hard', cardCoverage.reason,
        projected && openingKnown && !openingCarried
          ? 'The planned period close is unavailable: its opening comes from a fallback cash walk whose trust is not established.'
          : null, activeCardClose ? activeCardClose.reason
          : !lookback && cardCoverageTrust(cardCoverage) === 'estimated' ? cardCoverage.estimateBasis : undefined)),
        ...(role === 'active' && cardReserveShortfallDisclosure(plan, cardCoverage)
          ? { cardReserveShortfall: cardReserveShortfallDisclosure(plan, cardCoverage) } : {}),

        extraDebt,
        firstCard: cards.firstCard,
        otherCards: cards.otherCards,
        extraLabel: projected ? 'Extra (projected)' : 'Extra',
        afterDebtRepayment,
        bigPurchases: purchases.items,
        afterBigPurchases,
        projectedEnding: afterBigPurchases,
        leftover,
        cashNote: lookback
          ? 'Lookback. Not today\'s balance.'
          : (planUnavailable
            ? (opts.operatingPlanNote
              || 'Current plan unavailable. The dated opening is stale.')
            : (!openingKnown
              ? 'Payday opening is not recorded for this period. Live Current Balance is not this payday\'s opening.'
              : (!paydayBoundaryOpening
                ? 'This dated opening is mid-period cutover cash, not this payday\'s opening. Current Balance is the planning hub, not this opening.'
                : (projected
                  ? 'Projected opening. Not today\'s balance.'
                  : (role === 'active'
                    ? 'Opening this pay period. Carried forward, not income.'
                    : null))))),
      });
      if (possiblePayrollOverlap) {
        // Keep all independent close vetoes. Only a previously qualified
        // close can retain its separate from-today cash assessment.
        const view = periods[periods.length - 1];
        view.incomeAdded = null;
        if (Number.isFinite(view.plannedPeriodClose)) {
          view.heldPayrollProjection = true;
          view.plannedPeriodClose = null;
          view.plannedPeriodCloseTrust = 'unknown';
          view.plannedPeriodCloseTerms = null;
          view.plannedPeriodCloseReason = 'Confirm which payday the employer deposit belongs to.';
        }
      }
      if (billLoadParts || minimumGapParts) {
        periodBillLoadPartsByPeriod.set(periods[periods.length - 1], billLoadParts || minimumGapParts);
      }
      if (coreD2Parts) coreD2BillPartsByPeriod.set(periods[periods.length - 1], coreD2Parts);
      if (role === 'active' && heldSpendComputed && heldSpend == null && Number.isSafeInteger(budget.ownerUnreadableResidualCents))
        heldOwnerUnreadableResidualByPeriod.set(periods[periods.length - 1], budget.ownerUnreadableResidualCents);
      // #2496. The income-led close already deducted excess cash above
      // the spending card target. Include it once in the Stack Credit term,
      // leaving category spending and the amount still owed unchanged.
      const extraCents = lookback ? 0 : beyondMinimum?.spendingCardExcess || 0;
      if (cardCredit) periodCardCreditByPeriod.set(periods[periods.length - 1], { ...cardCredit, adjusts: cardAdjusts,
        ...(cardAdjusts && beyondMinimum?.rows.length && !cardCredit.ruled ? { extraRows: beyondMinimum.rows } : {}),
        ...(finishedPendingPageCents > 0 ? { finishedPendingPageCents } : {}),
        // In a finished period that extra is only what a card gave back and the bank has not: gone all the same (3.11).
        ...(beyondMinimum?.cents > extraCents && !cardCredit.ruled ? { payDownCents: beyondMinimum.cents - extraCents, payDownRows: beyondMinimum.rows } : {}), ...(overlap ? { closedMinimumOffset: overlap } : {}), ...(rule && lookback ? { displayClosedMinimumOffset } : {}), ...(justEnded ? { justEnded } : {}),
        ...(independentTerms ? { independentTerms } : {}),
        ...(displayBudgetReserve !== null ? { displayBudgetReserve } : {}),
        ...(displayPlan ? { displayPlan } : {}),
        ...(independentPurchaseCards ? { independentPurchaseCards } : {}),
        ...(role === 'active' && beyondMinimum?.spendingCardExcess ? { spendingExcessCents: beyondMinimum.spendingCardExcess,
          ...(cardAdjusts && Number.isSafeInteger(cardCredit.creditCents) ? { creditCents: cardCredit.creditCents + beyondMinimum.spendingCardExcess } : {}) } : {}),
        ...(displayMinimums ? { minimumDisclosure: true } : {}) });
      // CORE1: with the unheld reading, the card targets are read against the charges THAT reading's reserve already holds
      // (calculator overlap), so a purchase is never counted in both the Budget reserve and the Credit deduction.
      if (coreUnheldBudget) coreUnheldBudgetByPeriod.set(periods[periods.length - 1], { budget: coreUnheldBudget,
        cardCredit: coreUnheldBudget === budget || !cardCredit ? null
          : periodCardCredit(plan, debts, asOf, window, budgetOpts, billLoadParts && billLoadParts.cardMinimums, periodBillLoadTrust,
            withEarlyPaid(cardTargetBeyondMinimum(cardCoverage, window, asOf), cardCoverage, window, plan, opts.periodHistory || opts.earlierCloses, asOf, opts), coreUnheldBudget.otherCardCharges,
            cardCoverage.unconfirmedCards || [], displayMinimums),
        itemSpendCents: Number.isSafeInteger(itemSpend?.cents) ? itemSpend.cents : null });
      if (balanceAfterDeductionsTrust !== balanceAfterDeductionsTrustExceptCard) periodBadTrustCardPart.set(periods[periods.length - 1],
        { withCard: balanceAfterDeductionsTrust, exceptCard: balanceAfterDeductionsTrustExceptCard });
      if (unconfirmedOpeningFuture) estimateUnconfirmedOpeningPeriod(periods[periods.length - 1],
        opts.operatingPlanNote || 'Current plan unavailable. The dated opening is stale.');
    }
    const active = periods.find(p => p.role === 'active') || periods[0] || null;
    if (active && active.role === 'active') {
      active.operatingCashExplanation = operatingCashExplanation(
        plan, active, liveCurrentBalance, calendarOpts, asOf,
        alloc && alloc.currentBalancePublication);
      active.paydayBoundaryBillsObservation = paydayBoundaryBillsObservation(
        plan, active.start, calendarOpts);
      active.postedBillsAccountMovements = postedAccountMovements(
        plan, BILLS_ACCOUNT_ID,
        operatingCashExplanationWindow(active, asOf),
        calendarOpts);
      active.billsAccountPeriodBalance = activeBillsReading || billsAccountPeriodBalance(plan, asOf, calendarOpts);
    }
    if (opts.cardMatchingPrivateChain !== true && periods.some(p => p.cardMatchingEstimate)) {
      attachCardMatchingChain(periods, calendarPeriodWaterfalls(plan, asOf, alloc, plans, debts,
        { ...opts, cardMatchingPrivateChain: true }).calendarPeriods || []);
    }
    return {
      calendarPeriods: periods,
      activeCalendarPeriodId: active ? active.id : null,
      operatingCashExplanation: active && active.operatingCashExplanation
        ? active.operatingCashExplanation : null,
      paydayBoundaryBillsObservation: active && active.paydayBoundaryBillsObservation
        ? active.paydayBoundaryBillsObservation : null,
      postedBillsAccountMovements: active && active.postedBillsAccountMovements
        ? active.postedBillsAccountMovements : null,
    };
  }
  function planDefaultView(plan, asOf, alloc, action, plans, debts, opts) {
    const viewAsOf = opts?.paydayViewAsOf || asOf;
    const calendarAdvanced = viewAsOf !== asOf;
    // An unknown chequing opening withholds the allocation; its null
    // available amount is never a $0.00 leftover (roundCent(null) is 0).
    // H2-10: so does a live payday balance that cannot tell whether today's payroll is in it.
    const openingUnknown = !!(alloc && ((alloc.openingCash && alloc.openingCash.status === 'unavailable')
      || (alloc.paydayBalance && alloc.paydayBalance.status === 'unavailable')));
    const leftover = openingUnknown || calendarAdvanced ? { currentBalance: null, afterBills: null,
      afterHouseholdBudget: null, afterDebtRepayment: null, afterBigPurchases: null }
      : (alloc && alloc.runningLeftover) || runningLeftoverFromAlloc(
      alloc && alloc.available,
      alloc && alloc.obligations && alloc.obligations.allocated,
      alloc && alloc.essentials && alloc.essentials.allocated,
      alloc && alloc.extraDebt && alloc.extraDebt.allocated,
      ((alloc && alloc.futureCosts) || [])
        .reduce((s, r) => s + (Number(r && r.allocated) || 0), 0)
    );
    const paydayDate = action && action.thisPayday;
    const periodLast = (action && action.periodEnd) || (alloc && alloc.periodEnd);
    const cycle = spendingCycle(plan, viewAsOf);
    const periodStart = (cycle && cycle.start) || paydayDate || null;
    const cycleEnd = (cycle && cycle.end) || periodLast || null;
    // One printer call for the whole Budget timeline. calendarPeriods
    // stays the first two rows — the same objects — so Budget "Show both"
    // does not gain future cycles. Further rows are returned beside that
    // pair for payPeriodViews; they are not a second waterfall.
    const bound = payPeriodTimelineBound(plan, viewAsOf, opts);
    const timelineWindows = timelinePayPeriodWindows(plan, viewAsOf, bound.through);
    const operatingWindows = timelineWindows.slice(0, 2);
    // One card-coverage holder for every Bills list on this view (Astra A4).
    const cardCoverageReuse = cardCoverageHolderFor(plan, asOf, opts);
    probeCardCoverage(plan, asOf, { ...opts, cardCoverageReuse });
    const calendarOpts = Object.assign({}, opts, { periodWindows: operatingWindows, cardCoverageReuse });
    const calendar = calendarBillSections(plan, asOf, calendarOpts);
    const waterfalls = calendarPeriodWaterfalls(plan, asOf, alloc, plans, debts,
      Object.assign({}, opts, { periodWindows: timelineWindows, cardCoverageReuse }));
    const printed = waterfalls.calendarPeriods || [];
    const operatingPeriods = printed.slice(0, operatingWindows.length);
    const timelineFuturePeriods = printed.slice(operatingWindows.length);
    const cards = revolvingCardsGlance(plan, debts, alloc && alloc.extraDebt);
    const liveCurrentBalance = publishedCurrentBalanceAmount(plan, alloc);
    const activePeriod = (waterfalls.calendarPeriods || []).find(
      p => p && p.role === 'active'
    ) || null;
    return {
      asOf: (alloc && alloc.cashBasis && alloc.cashBasis.asOf) || asOf,
      ...(calendarAdvanced ? { calendarAsOf: viewAsOf } : {}),
      span: 'pay-period',
      title: 'This pay period',
      billsHeading: 'Bills',
      extraLabel: 'Extra this payday',
      cashNote: null,
      liveCurrentBalance,
      currentBalancePublication: (alloc && alloc.currentBalancePublication) || null,
      billsAccountPeriodBalance: activePeriod && activePeriod.billsAccountPeriodBalance || null,
      periodStart,
      periodEnd: cycleEnd,
      currentBalance: leftover.currentBalance,
      afterBills: leftover.afterBills,
      afterHouseholdBudget: leftover.afterHouseholdBudget,
      afterDebtRepayment: leftover.afterDebtRepayment,
      afterBigPurchases: leftover.afterBigPurchases,
      predictedEndingBalance: activePeriod ? activePeriod.afterHouseholdBudget : null,
      predictedEndingBalanceIdentity: activePeriod && activePeriod.afterHouseholdBudget != null
        ? 'balance-after-deductions' : null,
      predictedEndingBalanceTerms: activePeriod
        ? activePeriod.predictedEndingBalanceTerms || null : null,
      balanceAfterDeductions: activePeriod ? activePeriod.afterHouseholdBudget : null,

      bills: calendar.bills,
      billSections: calendar.billSections,
      undatedBills: calendar.undatedBills,
      calendarPeriods: operatingPeriods,
      activeCalendarPeriodId: waterfalls.activeCalendarPeriodId,
      timelineFuturePeriods,
      timelineBound: bound,
      operatingCashExplanation: waterfalls.operatingCashExplanation || null,
      paydayBoundaryBillsObservation: waterfalls.paydayBoundaryBillsObservation || null,
      postedBillsAccountMovements: waterfalls.postedBillsAccountMovements || null,
      householdBudget: calendarAdvanced ? [] : householdBudgetGlance(plan, alloc),
      budgetDigest: householdBudgetDigest(
        plan, viewAsOf, periodStart, cycleEnd, opts),
      firstCard: cards.firstCard,
      otherCards: cards.otherCards,
      bigPurchases: bigPurchasesGlance(plans, alloc),
    };
  }
  function sealHistoricalBillRow(row) {
    if (!row) return row;
    // A bill due on the bank evidence day can enter history when the
    // household calendar reaches payday. Its upcoming zero is a placeholder.
    if (row.settlement === 'upcoming' && row.actual === 0) {
      row.actual = null;
      row.settlement = 'unverified';
    }
    // A qualified partial payment establishes the paid part only. Keep the
    // scheduled cost and the unconfirmed remainder together in this close.
    if (row.partlyPaidRemainder === true && historicalSettlementProven(row)) return row;
    // So does a card minimum its posted payments cover in part.
    if (row.minimumCoverage?.status === 'partial') return row;
    delete row.partlyPaidRemainder;
    applyHistoricalObservedAmount(row, 'out');
    if (row.needsDate) return row;
    if (historicalSettlementProven(row)) {
      if (row.actual != null && isFinite(Number(row.actual))) {
        row.status = 'PAID';
        row.glanceKind = 'paid';
        row.remaining = 0;
      }
      return row;
    }
    row.status = 'planned';
    row.glanceKind = 'planned';
    delete row.settlementBasis;
    delete row.paymentState;
    delete row.shortfall;
    delete row.shortfallTrust;
    delete row.shortfallSource;
    if (row.settlement === 'opening') row.settlement = 'unverified';
    // An unproven bill is still unpaid: its planned amount remains. A
    // missing amount stays unknown; it is never sealed as a $0 remainder.
    const planned = row.planned != null ? row.planned : row.amount;
    row.remaining = planned != null && Number.isFinite(Number(planned))
      ? roundCent(Math.abs(Number(planned))) : null;
    return row;
  }
  function planPastPeriodViews(plan, asOf, alloc, plans, debts, opts) {
    opts = opts || {};
    const windows = completedPayPeriodWindows(plan, opts.paydayViewAsOf || asOf, 6);
    const views = [];
    for (const window of windows) {
      const waterfalls = calendarPeriodWaterfalls(
        plan, asOf, alloc, plans, debts,
        Object.assign({}, opts, { periodWindows: [window] }));
      const period = (waterfalls.calendarPeriods || [])[0];
      if (!period) continue;
      views.push(attachPaydayCarryover(
        period, plan, asOf, window, opts));
    }
    return views;
  }
  // #2481: a possible bill payment can be excluded from household spending
  // while only its smaller plan is reserved. Use the observer's occurrence
  // only. A candidate is never permission to settle or resize the bill.
  function pendingBillAboveWalk(plan, asOf, current, packet, sim) {
    const linked = Array.isArray(packet?.representedActuals) ? packet.representedActuals : [];
    return Array.isArray(packet?.transactions) && packet.transactions.some(tx => {
      if (tx?.pending !== true || tx.id == null || tx.pendingBillCopy || !(tx.amount > 0)
          || !HOUSEHOLD_CHEQUING_IDS.includes(householdCashLocationId(tx))
          || !savingsDate(tx.date) || tx.date < current.start || tx.date > asOf) return false;
      const occurrence = tx.nearDueBillCandidate?.pendingDebit && nearDueBillCandidateHeld(plan, tx)
        ? tx.nearDueBillCandidate
        : linked.find(row => row?.pending === true && !row.pendingMismatch && row.transactionId === tx.id);
      if (!occurrence) return false;
      const sameBill = row => row?.kind === 'bill' && !row.cardPaid && row.id === occurrence.id
        && (row.scheduledDate || row.date) === occurrence.date;
      const bill = (current.bills || []).find(sameBill);
      if (!bill) return false;
      const debit = savingsCents(tx.amount), planned = savingsCents(bill.planned);
      if (debit == null || planned == null) return true;
      if (debit <= planned) return false;
      return !sim.events.some(event => sameBill(event) && event.jointCash !== false
        && savingsCents(-operatingEventAmount(event)) >= debit);
    });
  }

  function publishBudgetPeriodFundingCore(plan, asOf, periods, opts, movementHold) {
    const viewAsOf = opts.paydayViewAsOf || asOf;
    const coverage = cardCoverageState(plan, asOf, opts);
    const reserves = savingsEarmarksEnabled(plan) ? reserveFundingState(plan, asOf, opts) : null;
    if (reserves && reserves.status !== 'ready' && !movementHold) {
      const reason = reserves.reason;
      for (const period of periods || []) {
        period.plannedCostFunding = { status: 'unavailable', reason,
          contribution: null, trust: 'unavailable', actualSaved: null, items: [] };
        if (period.start <= viewAsOf && period.end >= viewAsOf) period.paydaySchedule = paydayScheduleUnavailable(reason);
        if (period.start <= viewAsOf && period.end >= viewAsOf) period.fromTodayFunding = {
          status: 'unavailable', reason, asOf: viewAsOf,
          basis: 'Budget-from-today', contribution: null, trust: 'unavailable',
          actualSaved: null, items: [], periods: [], evidenceFailures: [],
        };
      }
      return;
    }
    // The selected-period publisher must use the same input state as the
    // master walk, including requirements the numeric funding roster omits.
    const scheduled = scheduledAmountState(plan, asOf,
      knowledgeHorizon(plan, asOf, opts).end, opts);
    const finite = n => typeof n === 'number' && Number.isFinite(n);
    const seq = fundingSequence(plan, asOf, opts);
    const disabled = new Set(opts.disabled || []);
    const active = (plan.commitments || []).filter(c => !disabled.has(c.id) && !commitmentSettledBy(c, asOf));
    const validCostAmount = c => finite(c.amount) && !scheduledInputState(c, 'commitment').amountUnknown
      || c.amount == null && finite(c.amountMin) && c.amountMin >= 0
        && (c.amountMax == null || finite(c.amountMax) && c.amountMax >= c.amountMin);
    const displayPrice = c => {
      const input = active.find(row => row.id === c.id);
      return input && !validCostAmount(input) ? { cost: null, ceiling: null }
        : { cost: c.need != null ? c.need : c.bounds && c.bounds.floor,
          ceiling: c.bounds && c.bounds.ceiling };
    };
    const missingCosts = active.filter(c => !seq.some(row => row.id === c.id));
    const roster = seq.map(c => Object.assign({ id: c.id, label: c.label,
      date: c.date || null, confidence: confidenceOrEstimated(c.confidence),
      contribution: null, cumulativeProposed: null, remainingGap: null, actualSaved: null }, displayPrice(c)))
      .concat(missingCosts.map(c => ({ id: c.id, label: c.label, date: commitmentCashDate(c),
        cost: null, ceiling: null, confidence: confidenceOrEstimated(c.confidence),
        contribution: null, cumulativeProposed: null, remainingGap: null, actualSaved: null })));
    const unscheduled = roster.filter(row => !row.date);
    const datedRoster = roster.filter(row => row.date);
    const ordered = (periods || []).filter(p => p && p.end >= viewAsOf)
      .sort((a, b) => a.start.localeCompare(b.start));
    const current = ordered.find(p => p.start <= viewAsOf && p.end >= viewAsOf);
    const full = ordered.filter(p => p.start >= viewAsOf && diffDays(p.start, p.end) === 13);
    const todayUnavailable = (reason, failures = []) => ({ status: 'unavailable', asOf: viewAsOf,
      source: 'Forecast.planSpendPaydayFunding', basis: 'Budget-from-today',
      reason, contribution: null, trust: 'unavailable', actualSaved: null,
      originalPaydayPlan: null,
      ...(coverage.status === 'unavailable' ? { availableNow: null } : {}), items: datedRoster, periods: [],
      ...(unscheduled.length ? { unscheduled } : {}),
      evidenceFailures: orderedFailures([...(current ? spendingFailures(current, true) : []),
        ...cashFailures(), ...failures]),
    });
    // PA-4a-2b: under an admitted card-matching hold every withheld return
    // keeps the incumbent card publication byte-identical.
    let heldPublication = null;
    const unavailable = (reason, failures) => {
      if (heldPublication) [reason, failures] = heldPublication;
      if (current && !current.fromTodayFunding) current.fromTodayFunding = todayUnavailable(reason, failures);
      if (current) current.paydaySchedule = paydayScheduleUnavailable(reason, seq);
      for (const p of periods || []) p.plannedCostFunding = {
        status: 'unavailable', reason, contribution: null, trust: 'unavailable',
        actualSaved: null, originalPaydayPlan: null, items: datedRoster,
        ...(unscheduled.length ? { unscheduled } : {}),
      };
    };
    const daily = new Map();
    const incomes = new Map();
    const basis = new Map();
    const actuals = currentPeriodActualsPacket(opts);
    const transactions = actuals && Array.isArray(actuals.transactions) ? actuals.transactions : [];
    const duplicateIds = pendingPostedDuplicateIdSet(actuals);
    const pendingByFacility = new Map();
    const pendingCardAccount = tx => {
      const account = tx.atlasAccountId || tx.account;
      if (!account || [tx.atlasAccountId, tx.account, tx.accountId].some(id =>
        id != null && id !== '' && String(id) !== String(account))) return null;
      if ((tx.accountRole && tx.accountRole !== 'revolving-credit')
          || !isRevolvingCardAccount({ account, accountRole: tx.accountRole })) return null;
      return String(account);
    };
    const refreshAction = '';
    const identityAction = '';
    const safeDate = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
    const safeLabel = label => typeof label === 'string' ? label.slice(0, 160) : null;
    const accountLabel = account => safeLabel((opts.debts || []).find(d => d && d.id === account)?.label
      || (plan.startingCash?.breakdown || []).find(r => r && r.id === account)?.label)
      || (account === 'chequing-a' ? 'Bills account' : account === 'chequing-b' ? 'Weekly spending account' : null);
    const failure = (code, message, context = {}, action = refreshAction) => ({ code, message, action, ...context });
    const orderedFailures = rows => {
      const unique = new Map(rows.map(row => [JSON.stringify(row), row]));
      return Array.from(unique).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, row]) => row);
    };
    const pendingSpendFailures = (row, categoryLabel) => {
      const context = { categoryLabel: safeLabel(categoryLabel), date: safeDate(row.date) };
      const fail = (code, message, action = refreshAction) => [failure(code, message, context, action)];
      // A rendered supporting row cannot prove provenance. Resolve its exact
      // original identity before inspecting the same matching card exposure.
      if (row.id == null) return fail('pending-identity-unresolved', 'A pending spending entry has no transaction identity.');
      const matches = transactions.filter(tx => tx && tx.id != null && String(tx.id) === String(row.id));
      if (matches.length !== 1) return fail('pending-identity-unresolved', 'A pending spending entry does not have one unique transaction identity.');
      const tx = matches[0];
      const account = pendingCardAccount(tx);
      context.accountLabel = accountLabel(account);
      if (!account) return fail('pending-account-unresolved', 'The account behind a pending spending entry is missing or contradictory.');
      const identityFailures = [];
      if (tx.pendingPostedAmbiguous === true) identityFailures.push(failure('pending-settlement-ambiguous',
        'The provider pending-to-posted links do not establish a unique settlement.', context, identityAction));
      if (duplicateIds.has(String(tx.id))) identityFailures.push(failure('pending-possible-replacement',
        'A pending entry may already have posted. Atlas cannot establish whether these are one purchase or two.', context, identityAction));
      if (identityFailures.length) return identityFailures;
      const facilities = (opts.debts || []).filter(d => d && d.id != null && String(d.id) === account);
      if (facilities.length !== 1 || pendingUnknown(facilities[0])
          || !finite(facilities[0].pending) || facilities[0].pending < 0) {
        return fail('pending-card-exposure-unavailable', 'The matching card does not have one known pending balance.');
      }
      if (!pendingByFacility.has(account)) {
        let cents = 0;
        const exposureFailures = [];
        // Keep the incumbent complete positive-debit exposure check: issuer
        // charges, represented bills and business purchases also consume it.
        for (const pendingTx of transactions) {
          if (!pendingTx || transactionPendingState(pendingTx) !== 'pending'
              || skipSplitParent(pendingTx, actuals)) continue;
          // A consumed hold (Forecast.pendingHoldReleases) is released or superseded: it is no longer card exposure.
          if (pendingHoldReleaseLeg(pendingTx, actuals)) continue;
          if (![pendingTx.atlasAccountId, pendingTx.account, pendingTx.accountId]
            .some(id => id != null && String(id) === account)) continue;
          const amount = Number(pendingTx.amount);
          if (pendingTx.amount == null || pendingTx.amount === '' || !finite(amount)) {
            exposureFailures.push(...fail('pending-card-amount-unavailable', 'A pending entry on this card has no usable amount.'));
            continue;
          }
          if (amount <= 0) continue;
          if (pendingCardAccount(pendingTx) !== account || pendingTx.id == null || pendingTx.id === ''
              || transactions.filter(t => t && t.id != null && String(t.id) === String(pendingTx.id)).length !== 1
              || pendingTx.pendingPostedAmbiguous === true || duplicateIds.has(String(pendingTx.id))) {
            exposureFailures.push(...fail('pending-card-identity-unresolved', 'Another pending debit on this card has unresolved account or settlement identity.', identityAction));
          }
          cents += Math.round(amount * 100);
        }
        if (!finite(cents)) exposureFailures.push(...fail('pending-card-amount-unavailable', 'The pending entries on this card cannot be totalled reliably.'));
        if (exposureFailures.length) return exposureFailures;
        pendingByFacility.set(account, cents);
      }
      return Math.round(facilities[0].pending * 100) < pendingByFacility.get(account)
        ? fail('pending-card-exposure-insufficient', 'The matching card pending balance does not cover all its observed positive pending debits. A total on another card cannot back these entries.') : [];
    };
    const spendingFailures = (p, strict) => {
      const issues = [];
      actualsCoverageState(asOf, p.start, opts, issues);
      for (const issue of issues) {
        issue.action = issue.code === 'actuals-unmapped-account'
          ? '' : refreshAction;
        issue.periodStart = safeDate(p.start);
        issue.requiredThrough = safeDate(asOf);
        issue.coverageStart = safeDate(actuals?.coverageStart);
        issue.coverageThrough = safeDate(actuals?.coverageThrough);
      }
      if (actuals) {
        if (!Array.isArray(actuals.transactions)) issues.push(failure('actuals-transactions-missing', 'The observation has no transaction list.'));
        if (!actuals.coverageStart) issues.push(failure('actuals-start-missing', 'The start of the spending coverage is unknown.'));
        if (actuals.observationAsOf !== asOf) issues.push(failure('actuals-observation-mismatch',
          'The spending observation is not dated to this proposal.', { date: safeDate(actuals.observationAsOf), requiredThrough: safeDate(asOf) }));
      }
      const items = p.householdBudget || [];
      for (const row of items) {
        if (!finite(row.hold) || !finite(row.spent)) issues.push(failure('budget-category-amount-unavailable',
          'The household allowance or observed spending is unavailable for this category.', { categoryLabel: safeLabel(row.label) }));
        for (const pending of row.pendingRecon || []) issues.push(...pendingSpendFailures(pending, row.label));
        for (const pending of budgetGroupFundingChecks.get(row) || []) issues.push(...pendingSpendFailures(pending, row.label));
      }
      // BUD-F2 (G2): a null Budget hold has no total to reconcile against
      // (null would count as 0 against the seeded row holds and invent a
      // mismatch); the open deduction is already published as unavailable.
      if ((!strict || p.start < asOf) && finite(p.budgetHold)
          && Math.abs(roundCent(items.reduce((sum, row) => sum + row.hold, 0)) - p.budgetHold) > 0.01) {
        issues.push(failure('budget-category-total-mismatch', 'The category allowances do not reconcile to the Budget total.', {},
          'Refresh the Budget. If this remains, Atlas needs to resolve the mismatch; no transaction correction has been established.'));
      }
      // These stricter incumbent checks belong only to the From today seed.
      if (strict && !transactions.every(tx => tx && tx.id != null && tx.id !== '' && finite(tx.amount))) {
        issues.push(failure('actuals-transaction-invalid', 'A spending record is missing a usable identity or amount.'));
      }
      if (strict && new Set(transactions.map(tx => String(tx?.id))).size !== transactions.length) {
        issues.push(failure('actuals-identity-not-unique', 'The spending observation repeats a transaction identity.'));
      }
      return issues;
    };
    const cashRows = (plan.startingCash?.breakdown || []).filter(r => r && HOUSEHOLD_CHEQUING_IDS.includes(r.id));
    const observed = opts.observedCash;
    const trustedCash = r => finite(r.value) && r.unknown !== true && [r.confidence, r.status].every(tag => tag == null
      || ['verified', 'confirmed', 'calculated', 'estimated'].includes(String(tag).toLowerCase()));
    const cashFailures = () => {
      const issues = [];
      const add = (code, message, context) => issues.push(failure(code, message, context));
      if (opts.operatingPlan === 'unavailable') add('operating-plan-unavailable', 'The current account observation could not support an operating plan.');
      if (plan.opening?.asOf !== viewAsOf) add('cash-opening-date', 'The chequing opening is not dated to this proposal.', { date: safeDate(plan.opening?.asOf) });
      for (const id of HOUSEHOLD_CHEQUING_IDS) {
        const rows = cashRows.filter(r => r.id === id), context = { accountLabel: accountLabel(id) };
        if (rows.length !== 1) add('cash-account-missing-or-duplicate', 'This chequing account needs one uniquely identified balance.', context);
        for (const row of rows) {
          if (!trustedCash(row)) add('cash-account-untrusted', 'This chequing balance is missing or its evidence is not trusted.', context);
          if (row.evidenceDate && financialDate(row.evidenceDate) !== viewAsOf) add('cash-account-stale', 'This chequing balance is not current for the proposal date.', context);
        }
      }
      if (observed || opts.operatingPlan === 'live') {
        if (!observed) add('cash-observation-missing', 'The live observation does not supply chequing balance evidence.');
        else {
          if (observed.complete !== true) add('cash-observation-incomplete', 'The chequing balance observation is incomplete.');
          if (financialDate(observed.asOf) !== viewAsOf) add('cash-observation-date', 'The chequing balance observation is not dated to this proposal.');
          for (const id of HOUSEHOLD_CHEQUING_IDS) {
            const rows = Array.isArray(observed.accounts) ? observed.accounts.filter(r => r && r.id === id) : [];
            const opening = cashRows.find(r => r.id === id), context = { accountLabel: accountLabel(id) };
            if (rows.length !== 1) add('cash-observation-account', 'The observation must include this chequing account exactly once.', context);
            else {
              if (!trustedCash(rows[0])) add('cash-observation-account-untrusted', 'The observed balance for this chequing account is missing or untrusted.', context);
              if (financialDate(rows[0].evidenceDate) !== viewAsOf) add('cash-observation-account-stale', 'The observed balance for this chequing account is not current for the proposal date.', context);
              if (!opening || Math.round(rows[0].value * 100) !== Math.round(opening.value * 100)) {
                add('cash-observation-mismatch', 'The observed chequing balance does not match the balance used by Forecast.', context);
              }
            }
          }
        }
      }
      return issues;
    };
    // Preserve the native roster before withholding dependent money. A missing
    // date does not erase an independently known price or item identity.
    if (scheduled.status === 'unavailable') {
      const failures = active.some(c => commitmentFlexibility(c) !== 'optional' && !validCostAmount(c))
        ? [failure('protected-cost-evidence-unavailable', 'A protected planned cost has unavailable amount or trust evidence.', {}, '')]
        : [];
      if (current) current.fromTodayFunding = todayUnavailable(scheduled.reason, failures);
      return unavailable(scheduled.reason, failures);
    }
    // PA-4a-2b: an eligible matching-only card hold still builds the private
    // closing walk from the one card-corrected remaining allowance; this
    // publication stays unavailable exactly as before.
    const cardRemaining = coverage.status === 'unavailable' && current
      ? cardMatchPeriodRemaining(plan, coverage, current, asOf, opts) : null;
    if (coverage.status === 'unavailable') {
      heldPublication = [coverage.reason,
        [failure('card-purchase-coverage-unconfirmed', coverage.reason, {}, '')]];
      if (cardRemaining == null) return unavailable();
    }
    if (!full.length) return unavailable('No complete future Budget pay period is available.',
      [failure('funding-periods-unavailable', 'No complete future Budget pay period is available.')]);
    // The incumbent sequence omits absent amounts and accepts legacy numeric
    // coercion. This new money publication must not turn either into zero or
    // precision. Keep their names above, but close the protected projection.
    if (active.some(c => commitmentFlexibility(c) !== 'optional' && !validCostAmount(c))
        || periodWaterfallTotalTrust(seq.filter(c => c.flexibility !== 'optional'), 0,
          c => c.bounds && c.bounds.floor) === 'unavailable') {
      return unavailable('A protected planned cost has unavailable amount or trust evidence.',
        [failure('protected-cost-evidence-unavailable', 'A protected planned cost has unavailable amount or trust evidence.', {}, '')]);
    }
    // The incumbent protects unsettled overdue required principal and every
    // observed unresolved household-cash debit on these same dollars. The
    // allocator below only sees dated candidates on or after asOf and holds
    // only undated rows, so either encumbrance would be silently released as
    // new proposals. Withhold instead; the roster above keeps their names,
    // amounts and dates — nothing is zeroed or hidden.
    let overdueCents = 0;
    for (const row of seq) {
      if (!row || !row.date || row.date >= asOf || row.flexibility === 'optional') continue;
      const principal = row.need != null ? row.need : row.bounds && row.bounds.floor;
      if (Number.isFinite(Number(principal)) && Number(principal) > 0) {
        overdueCents += Math.round(Number(principal) * 100);
      }
    }
    if (overdueCents > 0) {
      return unavailable('Unsettled overdue planned principal of $'
        + (overdueCents / 100).toFixed(2)
        + ' still encumbers household cash; selected-period proposals are withheld until it is settled.',
        [failure('protected-cost-overdue', 'An unsettled overdue planned cost still needs protection.', {},
          'Refresh settlement evidence. If it was paid elsewhere, verified payment details are needed; passing the due date does not establish payment.')]);
    }
    // CORE1-r4 R20 (E1): a pending debit held on the next cycle's bill still encumbers cash now (pendingCashHeldAhead).
    const pendingActuals = sumCategoryActuals(plan, asOf, null, opts);
    const unresolvedPendingCash = roundCent(pendingActuals.pendingCash + (pendingActuals.pendingCashHeldAhead || 0));
    if (unresolvedPendingCash > 0) {
      return unavailable('Unresolved pending household-cash debits of $'
        + Number(unresolvedPendingCash).toFixed(2)
        + ' still encumber household cash; selected-period proposals are withheld until they settle.',
        [failure('pending-cash-unresolved', 'Unresolved pending chequing debits still need protection.', {}, '')]);
    }
    // A possible overlap with the next pay cannot erase the current
    // dated cash walk. Keep its full protections and stop before the gap.
    const limited = current && full.find(p => p.start > current.end && p.income?.some(uncertainPayroll));
    const end = limited ? current.end : full.at(-1).end;
    let basisTrust = 'calculated', basisTrustExceptCard = 'calculated';
    // A view's remainder trust without its card-target term, while nothing has re-stamped it since (a later coverage
    // estimate is a non-card cause).
    const badTrustExceptCard = p => {
      const published = p.balanceAfterDeductionsTrust == null ? 'calculated' : p.balanceAfterDeductionsTrust;
      const part = periodBadTrustCardPart.get(p);
      return part && part.withCard === published && !p.coverageEstimate ? part.exceptCard : published;
    };
    for (const p of ordered) {
      if (p.end > end) continue;
      if (!finite(p.incomeTotal) || !finite(p.periodBillLoad) || !finite(p.budgetHold)
          || !finite(p.balanceAfterDeductions) || p.budgetHold < 0
          || periodWaterfallCombinedTrust(p.incomeTrust, p.periodBillLoadTrust,
            p.budgetHoldTrust == null ? 'calculated' : p.budgetHoldTrust,
            p.balanceAfterDeductionsTrust == null ? 'calculated' : p.balanceAfterDeductionsTrust) === 'unavailable') {
        return unavailable('The selected Budget income, bills or household allowance is unavailable.',
          [failure('budget-basis-unavailable', 'The Budget income, bills or household allowance is unavailable for this period.', { date: safeDate(p.start) })]);
      }
      basisTrust = periodWaterfallCombinedTrust(basisTrust, p.incomeTrust, p.periodBillLoadTrust,
        p.budgetHoldTrust == null ? 'calculated' : p.budgetHoldTrust,
        p.balanceAfterDeductionsTrust == null ? 'calculated' : p.balanceAfterDeductionsTrust);
      basisTrustExceptCard = periodWaterfallCombinedTrust(basisTrustExceptCard, p.incomeTrust, p.periodBillLoadTrust,
        p.budgetHoldTrust == null ? 'calculated' : p.budgetHoldTrust, badTrustExceptCard(p));
      let allowance = p.budgetHold;
      if (p.start < asOf) {
        // Today's cash already includes observed spending. Missing actuals
        // cannot become zero spent or an invented original payday snapshot.
        const items = p.householdBudget || [];
        if (spendingFailures(p, false).length) {
          return unavailable('Current-period spending evidence is incomplete; future funding is unavailable.');
        }
        allowance = roundCent(items.reduce((s, r) => s + Math.max(0, r.hold - (householdRowSpent(r))), 0));
      }
      const from = p.start < asOf ? asOf : p.start;
      // Monotonic pennies preserve the exact period allowance, including
      // alternating category targets, without a daily rounding remainder.
      budgetAllowanceDays(daily, from, p.end, allowance, p.bills);
      for (const row of p.income || []) {
        if (row.date >= asOf && row.date <= end) incomes.set(row.id + '@' + row.date, row);
      }
      if (p.start >= asOf) basis.set(p.start, { end: p.end, capacity: p.balanceAfterDeductions, period: p });
    }
    for (let d = asOf; d <= end; d = addDays(d, 1)) {
      if (!daily.has(d)) return unavailable('The Budget cash-walk coverage is incomplete.',
        [failure('budget-dates-incomplete', 'The Budget projection does not cover every required date.', { date: safeDate(d) })]);
    }
    try {
      // The published Budget income can include Forecast-owned occurrences
      // with no ordinary stream (notably estimated payroll bonuses). Match
      // id + date even for zero-base streams so each occurrence enters once.
      // Published settlement also covers synthesized ids absent from the
      // represented key set. Already-received income belongs to opening cash.
      const ordinaryIncomeKeys = new Set();
      for (const stream of plan.income || []) {
        for (const date of occurrences(stream, asOf, end)) {
          ordinaryIncomeKeys.add(stream.id + '@' + date);
        }
      }
      const walkOpts = Object.assign({}, opts, {
        horizonDays: diffDays(asOf, end) + 1, viewDays: diffDays(asOf, end) + 1,
        viewStart: asOf, weeklyVariable: 0, budgetHouseholdDaily: daily,
        incomeOccurrenceAdjust: (stream, date) => {
          const row = incomes.get(stream.id + '@' + date);
          return row ? { amount: row.amount, confidence: row.confidence } : null;
        },
        additionalIncomeEvents: Array.from(incomes.entries())
          .filter(([key]) => !ordinaryIncomeKeys.has(key))
          .filter(([, row]) => row.alreadyInCash !== true
            && row.settlement !== 'represented' && row.settlement !== 'opening'
            && row.notReliedUpon !== true && row.settlement !== 'not-relied-upon')
          .map(([, row]) => ({ kind: 'income', id: row.id, label: row.label,
            date: row.date, amount: row.amount, confidence: row.confidence })),
      });
      const sim = simulateModel(plan, asOf, walkOpts);
      // Do not borrow cap-based majorPlans verdicts, or ask that printer to
      // extend this bounded Budget walk beyond its payroll/period coverage.
      // Schedule feasibility below is its own earned funding-gap publication.
      const plans = [];
      // Payments already printed in Bills must not be charged a second time
      // as new saving. The allocator adds back its point payments, so expose
      // that same mechanical capacity adjustment and later consumption.
      for (const [start, b] of basis) {
        const p = b.period;
        const scheduled = seq.filter(c => c.date >= start && c.date <= p.end && c.need != null
          && c.flexibility !== 'optional');
        // capacity is Balance After Deductions, so the add-back follows
        // BAD's own bill membership.
        b.billPaymentIds = scheduled.filter(c => (p.bills || []).some(r => r.id === c.id
          && r.date === c.date && billInPeriodAssignedLoad(r))).map(c => c.id);
        b.billPayments = scheduled.reduce((s, c) => s + (p.bills || [])
          .filter(r => r.id === c.id && r.date === c.date
            && billInPeriodAssignedLoad(r))
          .reduce((n, r) => n + (r.planned != null ? r.planned : r.amount), 0), 0);
        b.capacity = roundCent(b.capacity + b.billPayments);
        // A posted bill on the far side of payday still consumes the
        // due period's plan. Only the cash walk starts after that debit.
        // Reconcile the different bases without increasing capacity.
        if (start > asOf && Array.isArray(actuals?.representedActuals) && Array.isArray(actuals.transactions)) {
          for (const row of p.bills || []) {
            if (row.kind !== 'bill' || row.payingAccount !== BILLS_ACCOUNT_ID || row.cardPaid || row.cashMinimum
                || row.settlement !== 'represented' || row.remaining !== 0 || !(row.actual > 0)
                || row.planned !== row.actual || !billInPeriodAssignedLoad(row) || b.billPaymentIds.includes(row.id)) continue;
            const links = actuals.representedActuals.filter(hit => hit?.id === row.id && hit.date === row.date);
            if (links.length !== 1 || !links[0].transactionId || links[0].actual !== row.actual
                || !savingsDate(links[0].postedOn) || links[0].postedOn > asOf) continue;
            const txs = actuals.transactions.filter(tx => tx?.id === links[0].transactionId);
            if (txs.length !== 1 || txs[0].date !== links[0].postedOn || txs[0].amount !== row.actual
                || txs[0].atlasAccountId !== BILLS_ACCOUNT_ID || txs[0].pending !== false
                || txs[0].savingsPostingEvidence !== 'posted' || txs[0].currency !== 'cad') continue;
            b.walkCapacity = roundCent((b.walkCapacity ?? b.capacity) + row.actual);
          }
        }
      }
      // Evolve the same Budget walk and serial allocator for a separate
      // current-cash proposal. Keep the income-only payday publication below
      // intact, including its unavailable original snapshot.
      if (current) {
        const cashKnown = cashFailures().filter(row => row.code !== 'operating-plan-unavailable').length === 0;
        const currentItems = current.householdBudget || [];
        const evidenceKnown = spendingFailures(current, true).length === 0;
        if (opts.operatingPlan === 'unavailable' || !cashKnown || !evidenceKnown) {
          if (heldPublication) return unavailable();
          current.fromTodayFunding = todayUnavailable(opts.operatingPlan === 'unavailable'
            ? opts.operatingPlanNote || 'Current cash evidence is stale; refresh before setting money aside.'
            : !cashKnown ? 'Dated, complete household chequing cash is unavailable.'
              : 'Current-period spending evidence is incomplete; money available from today is unknown.');
        } else if (coverage.unresolvedArrears?.length) {
          // The dated plan includes each known dollar once. A newer
          // statement can contain arrears, but its date alone cannot show
          // whether the old obligation was included. Keep the plan and
          // decline only the dependent spendable-cash conclusion.
          const reason = 'Confirm whether the later card minimum includes the earlier amount still owing.';
          current.fromTodayFunding = { ...todayUnavailable(reason, [failure('card-minimum-overlap-unconfirmed', reason)]),
            unresolvedArrears: coverage.unresolvedArrears, availableNow: null };
        } else if (coverage.unidentifiedReturn === true) {
          // Amendment 3.3, decision 4: no spending permission, transfer or sweep amount from unidentified evidence.
          const reason = 'A credit into Bills is not identified yet.';
          current.fromTodayFunding = { ...todayUnavailable(reason, [failure('card-credit-unidentified', reason)]), availableNow: null };
        } else if (pendingBillAboveWalk(plan, asOf, current, actuals, sim)) {
          if (heldPublication) return unavailable();
          const reason = 'A pending bill payment may exceed the cash reserved for it.';
          current.fromTodayFunding = { ...todayUnavailable(reason, [failure('pending-bill-exposure-unconfirmed', reason)]),
            availableNow: null };
        } else {
          // Even on payday, observed consumption has already happened. Do
          // not replay it, or add today's scheduled salary to observed cash.
          const remaining = cardRemaining != null ? cardRemaining / 100
            : roundCent(currentItems.reduce((s, r) => s + heldRemainder(r), 0));
          const forwardDaily = new Map(daily);
          budgetAllowanceDays(forwardDaily, asOf, current.end, remaining, current.bills);
          const forwardOpts = Object.assign({}, walkOpts, {
            injections: [], budgetHouseholdDaily: forwardDaily,
            // Purpose-debt draws are another modelled injection path. Keep
            // required repayments, never an unreceived loan in this walk.
            plannedFlows: (walkOpts.plannedFlows || []).filter(flow => Number(flow?.amount) < 0),
            // An occurrence already in cash (an early arrival) is not a
            // future receipt: opening cash already holds it.
            incomeOccurrenceAdjust: (stream, date) => date === asOf
              || incomes.get(stream.id + '@' + date)?.alreadyInCash === true
              ? { amount: 0, confidence: 'confirmed' } : walkOpts.incomeOccurrenceAdjust(stream, date),
            additionalIncomeEvents: walkOpts.additionalIncomeEvents.filter(e => e.date > asOf),
          });
          const forwardSim = simulateModel(plan, asOf, forwardOpts);
          savingsClosingWalks.set(periods, { sim: forwardSim, periods: limited ? [current] : ordered,
            through: end, trust: heldPublication ? 'estimated' : basisTrust,
            ...(heldPublication ? { estimateBasis: 'card-matching-unresolved',
              cardRemainingHouseholdCents: cardRemaining } : {}) });
          if (heldPublication) return unavailable();
          const forwardBasis = new Map(basis);
          const { cash, income, walkCapacity, capacity, deductions, bills } =
            budgetSavingsCashSeed(plan, asOf, current.end, remaining, forwardSim, seq);
          forwardBasis.set(asOf, { fromToday: true, end: current.end,
            capacity, walkCapacity });
          const forward = planSpendPaydayFunding(plan, asOf, forwardSim, seq, [], null, forwardBasis);
          if (forward.status === 'unavailable') current.fromTodayFunding = todayUnavailable(forward.reason);
          else {
            const cashTrust = cashRows.concat(observed?.accounts || []).some(r => r && HOUSEHOLD_CHEQUING_IDS.includes(r.id)
              && [r.confidence, r.status].some(tag => String(tag).toLowerCase() === 'estimated'))
              ? 'estimated' : 'calculated';
            const trust = periodWaterfallCombinedTrust(forward.fundingTrust, basisTrust, cashTrust);
            const estimateCause = cardEstimateCause(coverage, trust,
              // 'card-coverage' means a card payment to confirm (fundingTrustExceptCard is published only then). Beside one,
              // the card-target term is a card cause too (#1573); without one, the card targets alone publish no cause.
              periodWaterfallCombinedTrust(forward.fundingTrustExceptCard, basisTrustExceptCard, cashTrust));
            const cumulative = new Map();
            const rows = forward.paydays.map(row => {
              for (const a of row.allocations) cumulative.set(a.id,
                (cumulative.get(a.id) || 0) + Math.round(a.amount * 100));
              return Object.assign({}, row, { items: forward.costs.map(c => ({
                id: c.id, label: c.label, date: c.date, confidence: confidenceOrEstimated(c.confidence),
                cost: c.baseRequirement, ceiling: c.ceiling, actualSaved: c.actualSaved ?? null,
                ...(reserves ? { reserveParts: c.reserveParts } : {}),
                contribution: row.allocations.find(a => a.id === c.id)?.amount || 0,
                cumulativeProposed: (cumulative.get(c.id) || 0) / 100,
                // Combined-policy backing is protection, not actual saving.
                remainingGap: roundCent(c.baseRequirement - (c.protectedNow ?? c.actualSaved ?? 0) - (cumulative.get(c.id) || 0) / 100),
                projectedFullyFunded: c.projectedFullyFunded,
              })) });
            });
            const first = rows[0];
            const gapLabels = forward.gap?.affected.map(id => roster.find(r => r.id === id)?.label || id) || [];
            const barrier = forward.gap ? 'Proposals stop after the protected funding gap on '
              + forward.gap.payday + ': $' + forward.gap.shortBy.toFixed(2)
              + ' short' + (gapLabels.length ? ' for ' + gapLabels.join(', ') : '')
              + '. Later contributions are unavailable until that earlier gap is resolved.' : null;
            const published = new Map(rows.map(r => [r.payday, r]));
            const dates = [asOf, ...full.map(p => p.start).filter(d => d > asOf)];
            current.fromTodayFunding = { status: forward.status, asOf,
              source: forward.source, basis: 'Budget-from-today', trust, ...(estimateCause ? { estimateCause } : {}),
              through: end, currentThrough: current.end, observationAsOf: actuals.observationAsOf,
              cashAsOf: plan.opening.asOf, currentCash: cash,
              operatingBills: bills, remainingHousehold: remaining,
              requiredOperatingCash: roundCent(deductions + simulationCashFloor(forwardSim)),
              ...(coverage.status !== 'incumbent' ? { cardPurchaseCoverageReserve: coverage.reservedCash } : {}),
              operatingShortfall: roundCent(Math.max(0, -capacity)),
              availableNow: Math.max(0, Math.min(first.capacity, first.cashCapacity)),
              contribution: first.contribution,
              cashAfterProposal: roundCent(cash - first.contribution),
              futureIncomeThisPeriod: income,
              actualSaved: null, originalPaydayPlan: null, gap: forward.gap, reason: barrier,
              items: first.items,
              unscheduled: roster.filter(r => !forward.costs.some(c => c.id === r.id)).map(r => ({
                ...r, reason: seq.find(c => c.id === r.id)?.flexibility === 'optional'
                  ? 'Outside protected funding schedule.' : !r.date
                    ? 'Planning date not established; its protected requirement remains reserved.'
                    : 'Outside the supported funding dates.',
              })),
              periods: dates.map(date => published.get(date) || { payday: date,
                status: 'unavailable', contribution: null, items: [], reason: barrier }),
            };
          }
        }
      }
      // Lead ruling on #1358 (B2): under an estimated card coverage the payday
      // schedule walks forward at the lower, cautious cap, so its later capacity
      // can exceed the truth. Today's available now stays (it is at or below the
      // truth); its proposals and every later payday are withheld.
      if (limited || cardCoverageTrust(coverage) === 'estimated') {
        const reason = limited ? limited.incomeUnavailableReason : cardStrictEstimateBasis(coverage) ? coverage.estimateReason
          : 'The funding plan beyond today waits until the card payment is confirmed. ' + coverage.estimateReason;
        const today = current && current.fromTodayFunding;
        if (today && today.status !== 'unavailable') {
          Object.assign(today, { contribution: null, cashAfterProposal: null, gap: null, originalPaydayPlan: null,
            proposalReason: reason,
            ...(limited || cardStrictEstimateBasis(coverage) ? { reason,
              periods: today.periods.map(({ payday }) => ({ payday, status: 'unavailable', contribution: null, items: [], reason })),
            } : {}),
            items: (today.items || []).map(item => ({ ...item, contribution: null, cumulativeProposed: null,
              remainingGap: null, projectedFullyFunded: null })) });
        }
        return unavailable(reason);
      }
      const schedule = planSpendPaydayFunding(plan, asOf, sim, seq, plans, null, basis);
      if (!schedule || schedule.status === 'unavailable') return unavailable(
        schedule && schedule.reason || 'Budget funding schedule unavailable.');
      if (schedule.fundingTrust !== 'calculated' && schedule.fundingTrust !== 'estimated') {
        return unavailable('The proposed funding inputs have unknown trust.');
      }
      const cumulative = new Map();
      const byDate = new Map();
      for (const row of schedule.paydays) {
        for (const part of row.allocations) cumulative.set(part.id,
          (cumulative.get(part.id) || 0) + Math.round(part.amount * 100));
        const items = schedule.costs.map(cost => {
          const part = row.allocations.find(a => a.id === cost.id);
          const proposed = (cumulative.get(cost.id) || 0) / 100;
          return { id: cost.id, label: cost.label, date: cost.date,
            cost: cost.baseRequirement, ceiling: cost.ceiling, confidence: confidenceOrEstimated(cost.confidence),
            contribution: part ? part.amount : 0, cumulativeProposed: proposed,
            minimumRequiredContribution: row.required === row.contribution ? part ? part.amount : 0 : null,
            remainingGap: roundCent(cost.baseRequirement - (cost.protectedNow ?? cost.actualSaved ?? 0) - proposed), actualSaved: cost.actualSaved ?? null,
            ...(reserves ? { reserveParts: cost.reserveParts } : {}),
            projectedFullyFunded: cost.projectedFullyFunded };
        });
        const b = basis.get(row.payday);
        const billConsumption = roundCent(row.payments.filter(r => b.billPaymentIds.includes(r.id))
          .reduce((s, r) => s + r.protectedConsumed, 0));
        byDate.set(row.payday, { status: schedule.status, asOf,
          source: 'Forecast.planSpendPaydayFunding', basis: 'selected-Budget-period',
          start: row.payday, end: row.through, contribution: row.contribution,
          minimumRequiredContribution: row.required,
          minimumRequiredAttribution: row.required === row.contribution ? 'complete' : 'unavailable',
          trust: periodWaterfallCombinedTrust(schedule.fundingTrust, basisTrust), items, gap: schedule.gap,
          actualSaved: null, originalPaydayPlan: null,
          // This is projected consumption of earlier earmarks, not receipt
          // of new income and not evidence of an actual savings withdrawal.
          billPaymentsAlreadyDeducted: b.billPayments,
          proposedFundingForBillPayments: billConsumption,
          afterProposedFunding: roundCent(b.period.balanceAfterDeductions - row.contribution + billConsumption
            + row.payments.filter(r => b.billPaymentIds.includes(r.id)).reduce((sum, r) => sum + (r.reserveFunded || 0), 0)),
          projectedPayments: row.payments,
          capacity: b.capacity,
          operatingPeriodSurplus: b.period.balanceAfterDeductions,
          unscheduled: seq.filter(c => !schedule.costs.some(cost => cost.id === c.id)).map(c => Object.assign({
            id: c.id, label: c.label,
            confidence: confidenceOrEstimated(c.confidence), date: c.date || null, when: c.when || null,
            contribution: null, cumulativeProposed: null, remainingGap: null, actualSaved: null,
            reason: c.flexibility === 'optional' ? 'Outside protected funding schedule.' : !c.date
              ? 'Planning date not established.' : 'Outside the covered funding dates.',
          }, displayPrice(c))).concat(missingCosts.map(c => ({ id: c.id, label: c.label, cost: null,
            confidence: confidenceOrEstimated(c.confidence), date: commitmentCashDate(c), when: c.when || null,
            contribution: null, cumulativeProposed: null, remainingGap: null, actualSaved: null,
            reason: 'Cost amount not established; outside protected funding schedule.' }))),
        });
      }
      // The same schedule the periods above were cut from, in its own shape, for
      // the Today sheet. Undated rows keep the roster's names and prices.
      // One trust rule for the schedule and for the periods cut from it: the schedule's
      // own funding trust combined with the selected Budget periods' income, bills,
      // hold and balance trust (basisTrust), exactly as each period's published
      // plannedCostFunding.trust is. The schedule's fundingTrust and every payday row
      // carry it, so a figure the sheet prints is tagged as the period publishes it
      // (a payday that is today has no cap-based live row here, and its row would
      // otherwise print a ready plan as unavailable).
      const scheduleTrust = periodWaterfallCombinedTrust(schedule.fundingTrust, basisTrust);
      if (current) current.paydaySchedule = Object.assign({}, schedule, {
        basis: 'selected-Budget-period', fundingRoster: seq, fundingTrust: scheduleTrust,
        paydays: schedule.paydays.map(row => Object.assign({}, row, {
          trust: periodWaterfallCombinedTrust(row.trust == null ? schedule.fundingTrust : row.trust, basisTrust) })),
        unscheduled: (schedule.unscheduled || []).map(row => {
          const source = seq.find(cost => cost.id === row.id);
          return Object.assign({}, row, { reason: row.reason === 'cash-date-not-established'
            ? 'Planning date not established.' : row.reason, label: source?.label, cost: source?.need,
            confidence: source?.confidence, date: source?.date, contribution: null });
        }),
      });
      for (const p of periods || []) p.plannedCostFunding = byDate.get(p.start) || {
        status: 'unavailable', contribution: null, trust: 'unavailable', actualSaved: null,
        originalPaydayPlan: null, items: roster,
        reason: p.start < asOf ? 'This period has no original funding snapshot; it has not been reconstructed.'
          : schedule.gap ? 'Proposals stop after the protected funding gap on ' + (schedule.gap.payday || schedule.gap.cashDate)
            + ': $' + schedule.gap.shortBy.toFixed(2) + ' short for '
            + schedule.gap.affected.map(id => roster.find(r => r.id === id)?.label || id).join(', ')
            + '. Resolve that earlier gap before later contributions are available.'
            : 'No complete funding schedule was published for this period.',
      };
    } catch (e) {
      unavailable('Budget funding plan unavailable.');
    }
  }

  return {
    payrollInPaydayOpening, qualifiedEarlyPayrollLeg, qualifyHistoricalScheduledIncome, calendarHouseholdBudget, plannedPeriodClosePublication, calendarPeriodWaterfalls, sealHistoricalBillRow,
    planDefaultView, planPastPeriodViews, publishBudgetPeriodFundingCore, savingsClosingWalks,
  };
});
