'use strict';
/* Forecast's recommendation and plan status (A3 step 6c): recommend(), the payday allocation and its withheld claims, the
   current-period action, the weekly recommendation, budget period progress, and the plan-status group (planContext,
   planStatus, mission, nextMove, unallocatedCash and their helpers). Moved from public/forecast.js unchanged; every body is
   byte-identical. Forecast supplies the helpers below through its registry. The exported Forecast.recommend stays
   recommendWithIncomeTxFacts in public/forecast.js, which opens the packet-facts scope around this recommend(). */
(function (root, factory) {
  factory.publicExports = [
    'currentPeriodAction', 'prePaydayBillsAccountCash', 'paydayAllocation', 'STEP', 'recommendWeekly',
    'budgetPeriodProgress', 'periodBankCheck', 'recommend', 'unallocatedCash', 'compactSnapshot',
    'publicationTotals', 'publishedSpendType', 'rollupSpending', 'planStatus', 'mission', 'planPhases', 'nextMove',
  ];
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') module.exports = factory;
  else root.ForecastRecommend = factory;
})(typeof window !== 'undefined' ? window : globalThis, function createForecastRecommend({
  BILLS_ACCOUNT_ID, CALENDAR_MONTH_DAYS, CARD_ESTIMATE_CAUSE, CARD_PURCHASE_TWIN_ESTIMATE_BASIS,
  DALE_PAYROLL_REGIME_FROM, EPSILON, EXTRA_FACILITY_HEADROOM, HOUSEHOLD_CHEQUING_IDS, LUNCH_MONEY_BUDGET_CARRIED,
  REFUND_LABELS, actualsCoverageState, addDays, applyCapturedPeriodHistory, assetRows, atLeast, below,
  billBelongsOnPaydayWaterfall, billInPeriodAssignedLoad, billPaymentVerified, billScheduleDisplayTrust,
  billsAccountRowEstimated, budgetAllowanceDays, budgetBreakdown, budgetSavingsCashSeed, calendarBillSections,
  canAutoCoverOpeningGap, capturedHistoryRecords, cardCoverageNoAdvice, cardCoverageState, cardCoverageTrust,
  cardEstimateCause, cardMatchPeriodRemaining, cardMinimumState, cardStrictEstimateBasis, cashWalkDate,
  categoryCommittedActual, categoryRemainingClaimFrom, categorySpendingTrends, commitmentCashDate,
  commitmentFlexibility, commitmentSettledBy, composePayPeriodTimeline, confidenceOrEstimated,
  currentPeriodActualsPacket, currentPeriodInflows, currentPeriodObligationStates, dalePayrollWalkAdjustment,
  debtPriority, declaredBuffer, declaredPlanAmountOk, diffDays, drawnOn, emptyCategoryActuals,
  essentialNeedBreakdown, essentialPeriodPlanned, essentialPeriodUsesCyclePlanned, expandEvents, financialDate,
  fundingSequence, heldRemainder, historicalIncomePerMonth, householdChequingOpeningRows,
  householdInternalMovementIndex, householdInternalMovements, incomeReceivedAmount, incomeReconciliationState,
  isCarriedBillRow, isDalePayrollStream, isInternalHouseholdTransfer, isJointCashOutflow, isOverdueProtectedItem,
  isRecognizedHouseholdReserve, isRevolvingCardAccount, knowledgeHorizon, knownAmount, knownOwed,
  leftoverAfterBuffer, liveOpeningAdvanced, lookbackActualsCoverageState, lunchMoneyTargetCarried, majorPlans,
  normalizeCategoryLabel, obligationCycleAmount, obligationHasAmountSchedule, obligationNamedCycle,
  occurrenceTrustFields, occurrences, openingCashState, operatingEventAmount, operatingPayPeriodWindows,
  outgoingETransfersPublication, payPeriodTimelineBound, paydayCalendar, paydaySettlementState,
  pendingCoverageStatus, pendingHoldReleaseLeg, pendingPostedDuplicateIdSet, pendingUnknown, periodBadTrustCardPart,
  periodOriginDate, periodWaterfallCombinedTrust, periodWaterfallTotalTrust, planDefaultView, planNextPeriodView,
  planPastPeriodViews, planPaydayCarryoverTrend, planSpendPaydayFunding, planWeekViews, plannedDebt,
  postedAccountMovements, postedBillsAccountCash, postedHouseholdChequingCash, prependSavedOnlyCloses, projectDebts,
  projectedDalePayroll, protectedEncumbered, protectedPlanCheck, publishMinimumCashWalk, publishOpeningCashWalk,
  publishScheduledAmountCashWalk, publishUnavailableCashWalk, reconcileCardPurchases, representedKeySet,
  reserveFundedAmount, reserveFundingState, resolveActions, resolveFundingSources, resolvePaydayPeriodOpening,
  resolveViewDays, roundCent, rowIsSettledBill, runningLeftoverFromAlloc, savingsCents, savingsClosingProjection,
  savingsCombinedPolicy, savingsDailyBackingContexts, savingsDailyFunding, savingsDailyReserveContexts, savingsDate,
  savingsEarmarksEnabled, savingsInventory, savingsInventoryWithCommitmentCost, savingsItemMember,
  savingsPlannedRequirements, savingsPolicyBacking, savingsProjectedTopUp, savingsReliefIndex,
  savingsScheduleAgreesWithTopUp, savingsScheduleWithheld, savingsStillToFund, scheduledAmountState,
  scheduledInputState, seaspanPayroll, simulateModel, simulationCashFloor, skipSplitParent, spendingCycle,
  staleCardBalanceList, statementOccurrenceIdentity, sumCategoryActuals, suppliedConfidence, thisPaydayDate,
  thisPaydayDueFrom, thisPaydayPaidFrom, thisPeriodGlanceFrom, trajectoryEventsStatus, trajectoryWeakerStatus,
  transactionCoverageStatus, transactionPendingState, utilisation, viewRange, withCardBalanceFreshness,
  withCoveredCardMinimums, withDalePayrollWalkAdjustment, withholdCommitmentCost,
}) {
  function currentPeriodAction(plan, asOf, opts) {
    opts = opts || {};
    const actionDay = opts.paydayViewAsOf || asOf;
    const calendarAdvanced = actionDay !== asOf;
    const income = incomeReconciliationState(plan, asOf);
    const cal = opts.paydayCalendar || paydayCalendar(plan, actionDay, opts);
    const obligationStates = currentPeriodObligationStates(
      plan, asOf, { ...opts, paydayCalendar: cal, ...(calendarAdvanced ? { periodOrigin: actionDay } : {}) });
    // The opening lookback can reach into a previous spending cycle.
    // Household target/actual comparison instead belongs to this Seaspan
    // cycle: priorAsOf may span several cycles and is not a spending period.
    const cycle = spendingCycle(plan, actionDay);
    const origin = cycle ? cycle.start : obligationStates.periodStart;
    const periodLast = obligationStates.periodEnd;
    const coverage = actualsCoverageState(actionDay, origin, opts);
    const useActuals = coverage.remainingClaim === 'precise'
      || coverage.remainingClaim === 'posted-only';
    const alloc = opts.paydayAllocation || paydayAllocation(plan, asOf, opts);
    const bills = obligationStates.bills;
    const inflows = currentPeriodInflows(
      plan, asOf, origin, periodLast, opts);
    const actuals = useActuals
      ? sumCategoryActuals(plan, asOf, origin, opts)
      : emptyCategoryActuals();
    const needStart = useActuals ? origin : actionDay;
    const needDays = Math.max(1, diffDays(needStart, periodLast) + 1);
    const essentialNeed = essentialNeedBreakdown(plan, opts.periods, Object.assign({}, opts, { budgetTargetAsOf: actionDay }));
    const categories = [];
    const seenCat = new Set();
    const cycleStart = cycle && cycle.start;
    const pushCategory = (row, monthly, source) => {
      if (!row || !row.id || seenCat.has(row.id)) return;
      seenCat.add(row.id);
      const cat = ((plan.budget && plan.budget.categories) || []).find(c => c && c.id === row.id) || row;
      const periodScale = needDays / CALENDAR_MONTH_DAYS;
      const usesCyclePlanned = essentialPeriodUsesCyclePlanned(plan, cat, cycleStart);
      const planned = essentialPeriodPlanned(
        plan, cat, monthly, cycleStart, periodScale, row.dated);
      const budgetCarried = lunchMoneyTargetCarried(cat, cycleStart);
      const act = categoryCommittedActual(actuals.byId.get(row.id), coverage.remainingClaim);
      const remaining = useActuals ? roundCent(planned - act.committed) : null;
      if (!(planned > EPSILON) && !(act.posted > EPSILON) && !(act.pending > EPSILON)
        && !(act.committed > EPSILON)) return;
      categories.push({
        id: row.id,
        label: row.label,
        class: row.class || null,
        ...(budgetCarried ? { trust: 'estimated', estimateReason: LUNCH_MONEY_BUDGET_CARRIED } : {}),
        planned: usesCyclePlanned || useActuals || planned > EPSILON
          ? planned
          : roundCent(monthly * needDays / CALENDAR_MONTH_DAYS),
        posted: useActuals ? act.posted : null,
        pending: useActuals ? act.pending : null,
        committed: useActuals ? act.committed : null,
        remaining,
        overage: remaining != null && remaining < -EPSILON ? roundCent(-remaining) : 0,
        source: source || row.source || null,
      });
    };
    if (opts.periods) {
      const bd = budgetBreakdown(plan, opts.periods, Object.assign({}, opts, { budgetTargetAsOf: actionDay }));
      if (bd && Array.isArray(bd.categories)) {
        for (const c of bd.categories) {
          const monthly = roundCent((Number(c.planned) || 0) + (Number(c.reserved) || 0));
          pushCategory(c, monthly, c.source);
        }
      }
    } else {
      for (const row of essentialNeed.items) {
        pushCategory(row, row.monthly, row.source);
      }
    }
    for (const [id, row] of actuals.byId) {
      if (seenCat.has(id)) continue;
      const cat = ((plan.budget && plan.budget.categories) || []).find(c => c.id === id);
      pushCategory(cat || { id, label: id, class: id === 'uncategorised' ? 'unknown' : null }, 0, null);
    }
    const essentialRemaining = categories
      .filter(c => c.class === 'essential' && c.remaining != null)
      .reduce((s, c) => s + c.remaining, 0);
    const noAdvice = cardCoverageNoAdvice(alloc.cardPurchaseCoverage);
    const todayActions = [];
    for (const bill of noAdvice ? [] : bills) {
      if (bill.settlement === 'upcoming' && bill.date === actionDay) {
        todayActions.push({
          kind: 'pay',
          id: bill.id,
          label: bill.label,
          amount: bill.remaining,
          date: bill.date,
        });
      }
    }
    const moneyMovementRequired = noAdvice ? null : cal.todayIsPayday && !calendarAdvanced
      ? ((alloc.lines || []).some(l => Number(l.amount) > EPSILON))
      : todayActions.length > 0;
    // Unverified is reserved, not a shortfall. A current-period shortfall is
    // overspent remaining, or a payday bucket that could not be funded.
    const currentShortfall = categories.some(c => c.remaining != null && c.remaining < -EPSILON)
      || (useActuals && essentialRemaining < -EPSILON)
      || (Number(alloc.obligations && alloc.obligations.shortfall) > EPSILON)
      || (Number(alloc.essentials && alloc.essentials.shortfall) > EPSILON);
    const paydayDate = thisPaydayDate(plan, actionDay, opts, cal);
    const paydayAlloc = calendarAdvanced ? null : alloc;
    const thisPaydayPaid = thisPaydayPaidFrom(inflows, bills, paydayDate);
    const thisPaydayDue = thisPaydayDueFrom(plan, paydayDate, paydayAlloc, bills);
    const thisPeriodGlance = thisPeriodGlanceFrom(
      plan, paydayDate, periodLast, actionDay, paydayAlloc, inflows, bills);
    const result = {
      asOf: actionDay,
      mode: cal.mode,
      ...(calendarAdvanced ? { scheduledActionsOnly: true } : {}),
      periodStart: origin,
      periodEnd: periodLast,
      nextPayday: cal.subsequent,
      thisPayday: paydayDate,
      thisPaydayPaid,
      thisPaydayDue,
      thisPeriodGlance,
      coverage,
      bills,
      inflows,
      categories,
      unclassified: {
        posted: actuals.unclassified.posted,
        pending: actuals.unclassified.pending,
        count: actuals.unclassified.count,
      },
      excluded: actuals.excluded,
      essentialRemaining: useActuals ? roundCent(essentialRemaining) : null,
      spendPermission: calendarAdvanced ? null : alloc.spendPermission,
      weeklyCap: calendarAdvanced ? null : alloc.weeklyCap,
      moneyMovementRequired,
      todayActions,
      noMovementToday: noAdvice ? null : !cal.todayIsPayday && !moneyMovementRequired,
      currentShortfall: calendarAdvanced ? null : currentShortfall,
      remainingClaim: coverage.remainingClaim,
      categoryRemainingClaim: categoryRemainingClaimFrom(
        coverage.remainingClaim, actuals.unclassified),
      ...(alloc.cardPurchaseCoverage?.status === 'unavailable'
        ? { unavailable: true, reason: alloc.cardPurchaseCoverage.reason } : {}),
      internalMovements: householdInternalMovements(plan, opts),
      outgoingETransfers: outgoingETransfersPublication(
        useActuals ? actuals.outgoingETransfers.items : null, coverage, opts, asOf, origin),
      // Assistant packet only (opt-in): the rows behind unclassified.count.
      // Only when actuals were read: missing or unusable actuals publish no
      // list, so the packet reads unavailable, never an empty all-clear.
      ...(opts.collectHeldTransactions === true && useActuals && Array.isArray(actuals.heldTransactions)
        ? { heldTransactions: actuals.heldTransactions } : {}),
    };
    if (income.status !== 'unavailable') return result;
    for (const row of result.thisPaydayDue.concat(result.thisPeriodGlance)) {
      if (Object.hasOwn(row, 'allocated')) row.allocated = null;
    }
    return { ...result, unavailable: true, reason: income.reason, remainingClaim: 'unavailable',
      spendPermission: null, weeklyCap: null, moneyMovementRequired: null,
      noMovementToday: null, todayActions: [], currentShortfall: null };
  }

  const OWNER_HIGHEST_INTEREST_POLICY = 'true-surplus-highest-interest';

  function paydayExtraDebtAbsorbable(opts, priority) {
    const debts = opts.debts || [];
    if (!debts.length) return 0;
    const byId = new Map(debts.map(d => [d.id, d]));
    // Production policy uses debtPriority. The fallback preserves incumbent
    // synthetic callers that predate this owner policy; it is not reachable
    // from the published plan.
    let chain = priority && priority.status === 'ready'
      ? priority.order.map(row => byId.get(row.id)).filter(Boolean)
      : [];
    const ownerPolicyApplies = priority
      && priority.policy === OWNER_HIGHEST_INTEREST_POLICY
      && priority.provenance === 'owner-stated';
    if (!chain.length && !ownerPolicyApplies) {
      const unsecured = debts.filter(d => d && !d.secured)
        .sort((a, b) => (b.rate || 0) - (a.rate || 0));
      const head = opts.extraDebtTarget ? byId.get(opts.extraDebtTarget) : unsecured[0];
      const rest = unsecured.filter(d => d !== head);
      chain = [head, ...rest, byId.get('heloc')].filter(Boolean);
    }
    let absorbable = 0;
    for (const d of chain) {
      absorbable += Math.max(0, knownOwed(d));
      // Unknown pending is not $0. Proven posted may receive extra principal;
      // anything after this debt — another target or leftover cash — is not
      // proven true surplus until exposure is known.
      if (pendingUnknown(d)) break;
    }
    return absorbable;
  }

  // Probe the incumbent protected-feasibility predicate by moving cash on
  // as-of. Positive X is a same-day surplus outflow; negative X is a
  // same-day injection. This is not a second cash-path model: simulate and
  // protectedPlanCheck remain the only authorities.
  const PAYDAY_PROBE_ID = 'payday-surplus-probe';
  function paydayMasterOpts(plan, asOf, opts, weeklyCap, horizon) {
    return Object.assign({}, opts, {
      weeklyVariable: weeklyCap,
      horizonDays: horizon.days,
      viewDays: horizon.days,
      targetBuffer: opts.targetBuffer != null ? opts.targetBuffer
        : declaredBuffer(plan),
    });
  }
  function paydayProbeOpts(masterOpts, asOf, removeAmount, extraDisabled) {
    const probe = Object.assign({}, masterOpts, {
      disabled: (masterOpts.disabled || []).concat(extraDisabled || []),
    });
    delete probe.seq;
    delete probe.sim;
    delete probe.majorPlans;
    delete probe.plannedDebt;
    const amt = roundCent(removeAmount);
    if (amt > EPSILON) {
      probe.plannedFlows = (masterOpts.plannedFlows || []).concat([{
        date: asOf, amount: -amt, id: PAYDAY_PROBE_ID, label: 'Payday surplus probe',
      }]);
    } else if (amt < -EPSILON) {
      probe.injections = (masterOpts.injections || []).concat([{
        date: asOf, amount: -amt, id: PAYDAY_PROBE_ID, label: 'Payday gap probe',
      }]);
    }
    return probe;
  }
  function paydayPlanCheck(plan, asOf, masterOpts, removeAmount, extraDisabled, cardCoverageReuse, heldOtherIncomeReuse) {
    const probe = paydayProbeOpts(masterOpts, asOf, removeAmount, extraDisabled);
    if (cardCoverageReuse) probe.cardCoverageReuse = cardCoverageReuse;
    if (heldOtherIncomeReuse) probe.heldOtherIncomeReuse = heldOtherIncomeReuse;
    return protectedPlanCheck(plan, asOf, probe);
  }
  // The boundary the infeasible top probe points at: the top less its largest
  // shortfall, in whole cents. Null unless every failure carries a finite,
  // positive dollar shortfall (a card-coverage failure carries none).
  function paydayBoundaryGuess(check, hiC) {
    const failures = check && Array.isArray(check.failures) ? check.failures : [];
    if (!failures.length) return null;
    let worst = 0;
    for (const failure of failures) {
      const shortfall = failure && failure.shortfall;
      if (typeof shortfall !== 'number' || !Number.isFinite(shortfall) || !(shortfall > 0)) return null;
      worst = Math.max(worst, shortfall);
    }
    return hiC - Math.ceil(Math.round(worst * 100 * 1e6) / 1e6);
  }
  // Largest same-day removal at which protectedPlanCheck still holds.
  // Negative means that much cash must be added before the protected plan
  // holds. Monotonic in the removal, so the cent search is exact.
  //
  // LEAD 10 hotspot #2: fewer probes, same boundary. Each probe is a full
  // simulation, so (1) a probe is never repeated within one search: the
  // answer for each cent amount is remembered for this search only; and
  // (2) before bisecting, the top probe's shortfall names a candidate
  // boundary g. It is used only when fits(g) and not fits(g + 1) (or, one
  // cent on, fits(g + 1) and not fits(g + 2)) and g lies in [lo, hi). Under
  // the monotonicity this search already assumes, the bisection's answer is
  // the one cent b in [lo, hi) with fits(b) and not fits(b + 1), so a
  // verified g is that same b. Any other case (no numeric shortfall, a guess
  // out of range, a failed verification) runs the bisection below,
  // unchanged.
  function maxFeasiblePaydayRemoval(plan, asOf, masterOpts, loBound, hiBound, extraDisabled) {
    // Card coverage is identical for every probe of this one search.
    const cardCoverageReuse = {
      plan, asOf,
      currentPeriodActuals: masterOpts.currentPeriodActuals,
      debts: masterOpts.debts,
      observedCash: masterOpts.observedCash,
      cardLiveOverlay: masterOpts.cardLiveOverlay,
      representedEvents: masterOpts.representedEvents,
      computed: false, value: null,
    };
    // The held Other Income set is identical for every probe of this one search.
    const heldOtherIncomeReuse = { plan, entries: [] };
    const checked = new Map();
    const check = cents => {
      let result = checked.get(cents);
      if (result === undefined) {
        result = paydayPlanCheck(plan, asOf, masterOpts, cents / 100, extraDisabled,
          cardCoverageReuse, heldOtherIncomeReuse);
        checked.set(cents, result);
      }
      return result;
    };
    let loC = Math.round(roundCent(loBound) * 100);
    let hiC = Math.round(roundCent(hiBound) * 100);
    if (hiC < loC) hiC = loC;
    const top = check(hiC);
    if (top.feasible) return roundCent(hiC / 100);
    // The unavailable-card failure is independent of the cash probe: every
    // walk in this search has the same card coverage inputs. A numeric card
    // shortfall can be repaired by an injection and must still be searched.
    // A caller-supplied adjustment may have side effects on subsequent walks.
    const coverageUnavailable = typeof masterOpts.incomeOccurrenceAdjust !== 'function'
      && top.failures.some(failure => failure.kind === 'card-coverage' && failure.shortfall === null);
    const fits = cents => !coverageUnavailable && check(cents).feasible;
    const guess = paydayBoundaryGuess(top, hiC);
    if (guess != null && guess >= loC && guess < hiC && fits(guess)) {
      if (!fits(guess + 1)) return roundCent(guess / 100);
      if (guess + 1 < hiC && !fits(guess + 2)) return roundCent((guess + 1) / 100);
    }
    if (!fits(loC)) {
      let add = Math.max(100, Math.abs(loC) || 100);
      while (add < 1e9 && !fits(-add)) add *= 2;
      loC = -add;
      if (!fits(loC)) return roundCent(loC / 100);
      if (fits(hiC)) return roundCent(hiC / 100);
    }
    while (loC + 1 < hiC) {
      const mid = loC + Math.floor((hiC - loC) / 2);
      if (fits(mid)) loC = mid;
      else hiC = mid;
    }
    return roundCent(loC / 100);
  }

  // Household reprint contract for Prepare Ahead. Amounts stay the
  // incumbent protectedPath wanted / allocated / movable figures.
  // allocated is the keep-in-chequing cash actually retained; wanted is
  // the walk need and is not the reprint; movable is extra-debt
  // eligibility after the hold. designatedSavingsBacking is not-used:
  // actual Savings evidence is not this amount and does not fund it.
  const PROTECTED_PATH_IDENTITY =
    'keep-in-chequing leftover after obligations and essentials that cannot be removed while protectedPlanCheck holds';
  function protectedPathUnavailable(reason) {
    const why = reason || 'Prepare Ahead protection is unavailable.';
    return {
      wanted: null,
      allocated: null,
      movable: null,
      status: 'unavailable',
      reason: why,
      identity: PROTECTED_PATH_IDENTITY,
      source: 'Forecast.paydayAllocation',
      designatedSavingsBacking: 'not-used',
    };
  }
  const PENDING_CASH_FLOOR_BASIS = 'known unresolved household cash debits (pending principal)';
  function protectedPathPacket(wanted, allocated, movable) {
    return {
      wanted: roundCent(wanted),
      allocated: roundCent(allocated),
      movable: roundCent(movable),
      status: 'calculated',
      identity: PROTECTED_PATH_IDENTITY,
      source: 'Forecast.paydayAllocation',
      designatedSavingsBacking: 'not-used',
    };
  }

  /* ------------------------------------------- payday allocation waterfall */
  // What current household cash must do. Forecast remains the only planner.
  // Opening spendable cash is startingCashAmount (chequing-only when
  // household chequing identities exist). Designated savings is reserve
  // evidence, not this payday's ordinary spendable opening.
  // Waterfall: required obligations → essential household hold → protected
  // future-path cash from the incumbent master walk → required dated
  // future-cost attribution from that same walk → extra debt (incumbent
  // cascade) → owner-marked optional residual.
  // Protected current cash is the leftover that cannot be removed today
  // while protectedPlanCheck still holds. Owner 2026-09-18/19 Prepare
  // Ahead is that keep-in-chequing hold (`protectedPath`): leftover that
  // the already-modelled future trajectory still needs, so it is not
  // genuine surplus for extra debt. It is not additionalCashRequired, not
  // remaining ACR split across paydays, and not a transfer into designated
  // Savings. Extra debt and optional residual receive only that proven
  // surplus. Required or bounded-flex undated items stay unresolved and
  // hold leftover cash: they do not fabricate a contribution, and they do
  // not release residual to extra debt or optional residual. Credit is not
  // cash. Q20 is not resolved here: the model buffer is the existing
  // feasibility floor, not a newly invented emergency-fund line.
  // Household Current Balance. Canonical chequing-a / BILLS ACCOUNT only.
  // Normally the posted hub row. On a scheduled Dale/Seaspan payday, from
  // the America/Vancouver financial-day rollover until representedEvents
  // prove that payroll, publish a trustworthy immediately pre-payday hub
  // balance plus that one planned occurrence. A same-day or post-midnight
  // refreshed hub balance is not that base: do not add planned payroll to
  // it merely because representation is lagging. The assumption is not a
  // transaction, not a represented event, and not a second payroll.
  // Amanda, child benefit, and other income are never pre-posted. Missing
  // pre-payday evidence fails closed rather than inventing an adjusted
  // balance or $0.
  function plannedDalePaydayNote(amount) {
    const n = roundCent(amount);
    const abs = Math.abs(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const sign = n < 0 ? '−' : '+';
    return 'Includes planned Dale payday ' + sign + '$' + abs + ' awaiting bank update';
  }

  // Unevidenced 2027 Dale net from the shared projected source. A
  // represented key returns null so the caller keeps the actual once.
  // An unavailable regime returns null so the caller keeps the incumbent
  // amount. This does not add a second calculator.
  function projectedDaleOccurrenceNet(plan, id, date, opts) {
    if (!id || !date || date < DALE_PAYROLL_REGIME_FROM) return null;
    const asOf = (opts && opts.asOf) || date;
    if (representedKeySet(plan, opts || {}, asOf).has(id + '@' + date)) return null;
    const projected = projectedDalePayroll(
      plan, date, date, Object.assign({}, opts || {}, { asOf: asOf }));
    if (!projected || projected.status !== 'ready') return null;
    const dep = (projected.deposits || []).find(row =>
      row && row.date === date && row.id === id);
    if (!dep || !isFinite(Number(dep.net))) return null;
    return roundCent(dep.net);
  }

  function dalePayrollEventOn(plan, day, opts) {
    const stream = seaspanPayroll(plan);
    if (!stream || !isDalePayrollStream(stream) || !day) return null;
    const events = expandEvents(plan, day, day, Object.assign({}, opts || {}, {
      keepRepresented: true,
    }));
    const hit = (events || []).find(event => event
      && event.kind === 'income'
      && event.id === stream.id
      && event.date === day);
    if (!hit || !Number.isFinite(Number(hit.amount))) return null;
    const estimated = projectedDaleOccurrenceNet(
      plan, stream.id, day, Object.assign({}, opts || {}, { asOf: day }));
    return {
      id: stream.id,
      date: day,
      amount: estimated != null ? estimated : roundCent(hit.amount),
    };
  }

  function dalePayrollRepresented(plan, event, day, opts) {
    if (!event || !day) return false;
    return representedKeySet(plan, opts, day).has(event.id + '@' + event.date);
  }

  // In-memory live-plan retain of the pre-overlay walk. It is accepted
  // only for this payday, only for chequing-a, and only when coverage of
  // the gap through the day before payday was complete. A same-day
  // refreshed row is not this object.
  function retainedPrePaydayBillsBase(plan, payday) {
    const base = plan && plan.opening && plan.opening.prePaydayBillsBase;
    if (!base || typeof base !== 'object') return null;
    if (String(base.payday) !== String(payday)) return null;
    if (String(base.accountId) !== BILLS_ACCOUNT_ID) return null;
    if (base.coverageComplete !== true) return null;
    const amount = Number(base.amount);
    if (!Number.isFinite(amount)) return null;
    const fromAsOf = financialDate(base.fromAsOf);
    const through = financialDate(base.through);
    const dayBefore = addDays(payday, -1);
    if (!fromAsOf || !through || !dayBefore) return null;
    if (!(fromAsOf < payday)) return null;
    if (through !== dayBefore || through < fromAsOf) return null;
    return roundCent(amount);
  }

  // Chequing-a stock immediately before payday. A day-before opening is
  // that stock. An earlier opening is walked only when posted chequing-a
  // movements cover every gap day. A same-day posted row is a refresh, not
  // a pre-payday base, even when payroll is still unrepresented. A valid
  // in-memory prePaydayBillsBase for this payday is that walked stock
  // after the live refresh has replaced the dated opening.
  function prePaydayBillsAccountCash(plan, payday, opts) {
    const posted = postedBillsAccountCash(plan);
    if (posted == null || !payday) return null;
    const openingAsOf = plan && plan.opening && financialDate(plan.opening.asOf);
    if (!openingAsOf) return null;
    const retained = retainedPrePaydayBillsBase(plan, payday);
    if (retained != null) return retained;
    if (openingAsOf >= payday) return null;
    if (openingAsOf === addDays(payday, -1)) return posted;
    if (liveOpeningAdvanced(plan, openingAsOf)) return null;
    const start = addDays(openingAsOf, 1);
    const through = addDays(payday, -1);
    if (!start || !through || through < start) return posted;
    const walked = postedAccountMovements(plan, BILLS_ACCOUNT_ID, {
      start, through,
    }, opts);
    if (!walked || walked.complete !== true) return null;
    let balance = posted;
    for (const mov of walked.movements || []) {
      const amt = Number(mov && mov.amount);
      if (!Number.isFinite(amt)) return null;
      balance = roundCent(balance + amt);
    }
    return balance;
  }

  // A same-day chequing-a inflow within 1% of the planned payroll
  // occurrence (at least one cent) may be Dale's deposit still
  // unrecognised. Merchant text is not an identity. It is not an ordinary
  // credit: planned payroll is added once later, and only when this is
  // the single such inflow.
  function plausibleUnrecognisedDaleDeposit(amount, payrollAmount) {
    if (!(Number(amount) > 0)) return false;
    const planned = Number(payrollAmount);
    if (!Number.isFinite(planned) || !(planned > 0)) return false;
    const windowCents = Math.max(1, Math.round(Math.abs(planned) * 0.01 * 100));
    const diff = Math.abs(Math.round(Number(amount) * 100) - Math.round(planned * 100));
    return diff <= windowCents;
  }

  function knownHouseholdCashAccount(plan, accountId) {
    if (accountId == null) return false;
    const id = String(accountId).trim();
    if (!id) return false;
    if (HOUSEHOLD_CHEQUING_IDS.indexOf(id) !== -1) return true;
    return isRecognizedHouseholdReserve(plan, id);
  }

  // Positive non-income only. movement.classification 'refund' is not
  // this label: classifyCurrentPeriodTransaction returns refund for every
  // negative amount before it reads categoryLabel. A refund category
  // inside the payroll window is not ordinary either: the caller fails
  // that inflow closed. A proven household transfer stays ordinary inside
  // that window, because it is paired to another household cash account.
  function sameDayRefundCategory(tx) {
    if (!tx) return false;
    return REFUND_LABELS.has(normalizeCategoryLabel(tx.categoryLabel));
  }

  function sameDayInflowPositivelyNonIncome(plan, mov, tx) {
    if (mov && mov.internalTransfer === true
        && mov.classification === 'internal-transfer'
        && knownHouseholdCashAccount(plan, mov.counterpartAccountId)) {
      return true;
    }
    if (!tx || tx.isIncome === true) return false;
    return sameDayRefundCategory(tx);
  }

  // Posted chequing-a movements dated payday. Outflows are ordinary. An
  // inflow is an ordinary credit only when positively labelled non-income,
  // except a refund category within 1% of planned payroll, which fails
  // closed. Otherwise exactly one inflow within 1% of planned payroll is
  // excluded as the unrecognised deposit. Any other inflow returns null.
  // A live retain with no transaction packet returns null. Returns 0 when
  // no actuals packet was supplied and the opening was not a live retain.
  // Never reads the refreshed BILLS row.
  function sameDayNonPayrollBillsDelta(plan, payday, payrollAmount, opts) {
    const walked = postedAccountMovements(plan, BILLS_ACCOUNT_ID, {
      start: payday,
      through: payday,
    }, opts);
    if (!walked) return null;
    if (walked.complete !== true) {
      if (walked.reason === 'missing-actuals'
          && retainedPrePaydayBillsBase(plan, payday) == null) {
        return 0;
      }
      return null;
    }
    const packet = currentPeriodActualsPacket(opts);
    const txs = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
    const byId = new Map();
    for (const tx of txs) {
      if (tx && tx.id != null && tx.id !== '') byId.set(String(tx.id), tx);
    }
    let delta = 0;
    let plausibleDeposits = 0;
    for (const mov of walked.movements || []) {
      const amt = Number(mov && mov.amount);
      if (!Number.isFinite(amt) || amt === 0) return null;
      if (!(amt > 0)) {
        delta = roundCent(delta + amt);
        continue;
      }
      const tx = byId.get(String(mov && mov.id));
      if (!tx) return null;
      // A Refund label on a payroll-sized credit is not proof it is not
      // the deposit. Counting it and then adding planned payroll doubles
      // that cash. Proven household transfers are not this guard.
      if (sameDayRefundCategory(tx)
          && plausibleUnrecognisedDaleDeposit(amt, payrollAmount)) {
        return null;
      }
      if (sameDayInflowPositivelyNonIncome(plan, mov, tx)) {
        delta = roundCent(delta + amt);
        continue;
      }
      if (plausibleUnrecognisedDaleDeposit(amt, payrollAmount)) {
        plausibleDeposits += 1;
        if (plausibleDeposits > 1) return null;
        continue;
      }
      return null;
    }
    return delta;
  }

  function householdCurrentBalance(plan, asOf, opts) {
    opts = opts || {};
    const day = financialDate(asOf);
    const posted = postedBillsAccountCash(plan);
    // C5: when the provider returned no Bills account, the opening row is
    // the owner-entered estimate (confidence 'estimated'). It is published
    // as an estimate — never as a posted, provider-confirmed balance. The
    // amount is unchanged; only its tag is made honest.
    const estimatedRow = billsAccountRowEstimated(plan);
    const postedPublication = amount => ({
      amount: amount == null ? null : roundCent(amount),
      effectiveDate: day,
      accountId: BILLS_ACCOUNT_ID,
      trust: amount == null ? 'unavailable' : estimatedRow ? 'estimated' : 'posted',
      status: amount == null ? 'unavailable' : estimatedRow ? 'owner-estimate' : 'provider-confirmed',
      source: 'posted-bills-account',
      assumedDalePayroll: null,
      providerConfirmed: amount != null && !estimatedRow,
      note: amount != null && estimatedRow
        ? 'Estimated Bills balance — the bank feed did not return this account. Not provider-confirmed.' : null,
      prePaydayBills: null,
    });
    if (!day || opts.operatingPlan === 'unavailable') return postedPublication(posted);
    const cycle = spendingCycle(plan, day);
    if (!cycle || cycle.start !== day) return postedPublication(posted);
    const payroll = dalePayrollEventOn(plan, day, opts);
    if (!payroll) return postedPublication(posted);
    if (dalePayrollRepresented(plan, payroll, day, opts)) return postedPublication(posted);
    const unavailable = () => ({
      amount: null,
      effectiveDate: day,
      accountId: BILLS_ACCOUNT_ID,
      trust: 'unavailable',
      status: 'unavailable',
      source: 'pre-payday-bills-plus-planned-dale-payroll',
      assumedDalePayroll: payroll.amount,
      providerConfirmed: false,
      note: null,
      prePaydayBills: null,
    });
    const pre = prePaydayBillsAccountCash(plan, day, opts);
    if (pre == null) return unavailable();
    const sameDay = sameDayNonPayrollBillsDelta(plan, day, payroll.amount, opts);
    if (sameDay == null) return unavailable();
    const stock = roundCent(pre + sameDay);
    return {
      amount: roundCent(stock + payroll.amount),
      effectiveDate: day,
      accountId: BILLS_ACCOUNT_ID,
      trust: 'planned-unconfirmed',
      status: 'planned-dale-payday',
      source: 'pre-payday-bills-plus-planned-dale-payroll',
      assumedDalePayroll: payroll.amount,
      providerConfirmed: false,
      note: plannedDalePaydayNote(payroll.amount),
      prePaydayBills: stock,
    };
  }

  function paydayAllocation(plan, asOf, opts) {
    opts = opts || {};
    const cardCoverage = cardCoverageState(plan, asOf, opts);
    const priority = debtPriority(plan, opts.debts || []);
    const buffer = opts.targetBuffer != null ? opts.targetBuffer
      : declaredBuffer(plan);
    const payFloor = opts.paydayFloor != null ? opts.paydayFloor : 1000;
    const horizon = knowledgeHorizon(plan, asOf, opts);
    const scheduledAmounts = scheduledAmountState(plan, asOf, horizon.end, opts);
    const seq = fundingSequence(plan, asOf, opts);
    const reserveState = reserveFundingState(plan, asOf, opts);
    const plans = opts.majorPlans || majorPlans(plan, asOf, Object.assign({}, opts, {
      weeklyVariable: opts.weeklyVariable != null ? opts.weeklyVariable : 0,
      horizonDays: horizon.days,
    }));
    const debt = opts.plannedDebt || plannedDebt(plan, asOf, Object.assign({}, opts, {
      weeklyVariable: opts.weeklyVariable != null ? opts.weeklyVariable : 0,
      majorPlans: plans,
    }));

    const opening = postedHouseholdChequingCash(plan);
    const currentBalancePublication = householdCurrentBalance(plan, asOf, opts);
    const liveCurrentBalance = currentBalancePublication.amount;

    const todayEvents = expandEvents(plan, asOf, asOf, opts);
    const today = financialDate(asOf);
    let todayIncome = 0;
    // Trust input for the payday instruction shell (AMANDA SLICE 1): the
    // weakest input wins. A Dale-payroll amount replaced by the 2027
    // projection is estimated even when the stream's own confidence says
    // confirmed — the projection is the amount actually used, and the page
    // must not print it as a verified fact. Missing confidence is not
    // confirmed: it never promotes an estimate.
    let todayIncomeEstimated = false;
    for (const e of todayEvents) {
      if (!e || e.kind !== 'income') continue;
      let amount = Number(e.amount) || 0;
      if (e.date && e.date >= DALE_PAYROLL_REGIME_FROM
          && (isDalePayrollStream(e) || e.id === 'payrollBonus')) {
        const estimated = projectedDaleOccurrenceNet(
          plan, e.id, e.date, Object.assign({}, opts, { asOf: today || e.date }));
        if (estimated != null) { amount = estimated; todayIncomeEstimated = true; }
      }
      if (e.confidence !== 'confirmed') todayIncomeEstimated = true;
      todayIncome += amount;
    }
    let availableTrust = todayIncomeEstimated ? 'estimated' : 'calculated';
    let available = roundCent(opening + todayIncome);
    // Hunt 2 H2-10, desk ruling (Plan #6, choice (a)): a live provider stock dated on the payday
    // with the payroll unrepresented may already hold that payroll, so it is not added onto it.
    // The independently qualified pre-payday base supplies the Bills part when it exists;
    // otherwise the allocation withholds (below). A dated or owner opening keeps the
    // established pre-payroll reading.
    const sameDayLive = liveSameDayPaydayStock(plan, asOf, opts);
    let paydayBalanceUnproven = false;
    if (sameDayLive) {
      const posted = postedBillsAccountCash(plan);
      const otherIncomeToday = todayEvents.some(e => e && e.kind === 'income' && e.date === today
        && e.id !== sameDayLive.payroll.id);
      if (sameDayLive.qualified && currentBalancePublication.status === 'planned-dale-payday'
          && currentBalancePublication.amount != null && posted != null && !otherIncomeToday) {
        available = roundCent(opening - posted + currentBalancePublication.amount);
        availableTrust = 'estimated';
      } else {
        paydayBalanceUnproven = true;
      }
    }

    const cal = paydayCalendar(plan, asOf, opts);
    const todayIsPayday = cal.todayIsPayday;
    const subsequent = cal.subsequent;
    const periodLast = cal.periodLast;
    const periodDays = Math.max(1, diffDays(asOf, periodLast) + 1);
    const liquidityUntil = subsequent ? addDays(subsequent, 1) : periodLast;
    // Match currentPeriodAction's category window. A carried cash opening
    // may precede several cycles; it remains obligation/pending provenance,
    // not the origin for one cycle's consumption or coverage comparison.
    const cycle = spendingCycle(plan, asOf);
    const origin = cycle ? cycle.start : periodOriginDate(plan, asOf, todayIsPayday);
    const coverage = actualsCoverageState(asOf, origin, opts);
    const useActuals = coverage.remainingClaim === 'precise'
      || coverage.remainingClaim === 'posted-only';
    const needStart = useActuals ? origin : asOf;
    const needDays = Math.max(1, diffDays(needStart, periodLast) + 1);
    const categoryActuals = useActuals
      ? sumCategoryActuals(plan, asOf, origin, opts)
      : emptyCategoryActuals();
    // Every observed unresolved debit still encumbers today's posted cash,
    // even before this period or with incomplete category coverage. Coverage
    // still controls category remaining; missing pending is never invented.
    const pendingCash = sumCategoryActuals(plan, asOf, null, opts).pendingCash;

    const essentialNeed = essentialNeedBreakdown(plan, opts.periods, Object.assign({}, opts, { budgetTargetAsOf: asOf }));
    const essentialMonthly = essentialNeed.monthly;
    const periodScale = needDays / CALENDAR_MONTH_DAYS;
    const cycleStart = cycle && cycle.start;
    const budgetCatById = new Map();
    for (const cat of (plan.budget && plan.budget.categories) || []) {
      if (cat && cat.id) budgetCatById.set(cat.id, cat);
    }
    const periodPlannedForEssential = row => {
      const cat = budgetCatById.get(row && row.id);
      return essentialPeriodPlanned(
        plan, cat, row && row.monthly, cycleStart, periodScale, row && row.dated);
    };
    let essentialsWantedFull = essentialMonthly * periodScale;
    for (const row of essentialNeed.items) {
      const cat = budgetCatById.get(row && row.id);
      if (!essentialPeriodUsesCyclePlanned(plan, cat, cycleStart)) continue;
      const cyclePlanned = essentialPeriodPlanned(
        plan, cat, row && row.monthly, cycleStart, periodScale, row && row.dated);
      essentialsWantedFull += cyclePlanned - ((Number(row.monthly) || 0) * periodScale);
    }
    essentialsWantedFull = roundCent(essentialsWantedFull);

    let obligationsWanted = 0;
    const obligationItems = [];
    // H2-9: a card minimum the card ledger already covered with a posted payment left cash
    // once; only its uncovered remainder is still wanted (the same mapping as the walk, A4).
    const periodEvents = withCoveredCardMinimums(plan, asOf, expandEvents(plan, asOf, periodLast, opts), opts,
      { start: asOf, end: periodLast });
    const obligationKeys = new Set();
    for (const e of periodEvents) {
      if (!isJointCashOutflow(e) && !e.cardPaid) continue;
      if (e.kind === 'extra' || e.kind === 'injection' || e.kind === 'planned-debt') continue;
      if (e.kind !== 'obligation' && e.kind !== 'bill' && e.kind !== 'commitment') continue;
      const amt = -operatingEventAmount(e);
      if (!(amt > EPSILON)) continue;
      obligationsWanted += amt;
      obligationItems.push({
        id: e.id,
        label: e.label,
        kind: e.kind,
        debtId: e.debtId || null,
        effect: e.effect || null,
        date: e.date,
        amount: roundCent(amt),
        ...(e.reserveFunding ? { fullRequirement: -e.amount, reserveFunded: reserveFundedAmount(e) } : {}),
        ...occurrenceTrustFields(e),
        cardPaid: e.cardPaid === true,
        ...(e.fundingAccount ? { fundingAccount: e.fundingAccount,
          payingAccount: e.payingAccount, merchantPayingAccount: e.merchantPayingAccount,
          payerLabel: e.payerLabel } : {}),
        // Settlement is expandEvents / representedEvents: a represented
        // occurrence is omitted above, not labelled unpaid. A past scheduled
        // date without that evidence is unverified, not confirmed unpaid.
        settlement: paydaySettlementState(e.date, asOf),
      });
      if (e.id) obligationKeys.add(e.id);
    }
    for (const item of seq) {
      if (!isOverdueProtectedItem(item, asOf) || item.flexibility === 'optional') continue;
      if (obligationKeys.has(item.id)) continue;
      const floor = item.bounds ? item.bounds.floor : (item.need || 0);
      if (!(floor > EPSILON)) continue;
      obligationsWanted += floor;
      obligationItems.push({
        id: item.id,
        label: item.label,
        kind: 'overdue',
        debtId: null,
        effect: null,
        date: item.date,
        amount: roundCent(floor),
        confidence: item.confidence || null,
        settlement: paydaySettlementState(item.date, asOf),
      });
      obligationKeys.add(item.id);
    }

    let remaining = available;
    const take = want => {
      const got = Math.min(Math.max(0, want), Math.max(0, remaining));
      remaining = roundCent(remaining - got);
      return roundCent(got);
    };

    const allocatedObligations = take(obligationsWanted);

    // Per-item reserved cash is authoritative only when the whole required
    // bucket is funded or none of it is. Partial funding is an unattributed
    // pool: expandEvents order is a calendar stream, not an owner-approved
    // bill-priority rule, so no item is marked reserved by array position.
    let obligationsAttribution = 'complete';
    if (allocatedObligations + EPSILON < obligationsWanted) {
      obligationsAttribution = allocatedObligations > EPSILON ? 'unattributed' : 'none';
    }
    for (const item of obligationItems) {
      if (obligationsAttribution === 'complete') {
        item.allocated = item.amount;
      } else if (obligationsAttribution === 'none') {
        item.allocated = 0;
      } else {
        item.allocated = null;
      }
    }
    const requiredDebtItems = obligationItems
      .filter(item => item.kind === 'obligation' && item.debtId && item.effect === 'payment')
      .map(item => Object.assign({}, item));
    const requiredDebtAllocated = obligationsAttribution === 'unattributed'
      ? null
      : roundCent(requiredDebtItems.reduce((sum, item) => sum + Number(item.allocated || 0), 0));

    const essentialItems = [];
    let essentialsCarried = false;
    let requiredSum = 0;
    for (const row of essentialNeed.items) {
      const planned = periodPlannedForEssential(row);
      const act = categoryCommittedActual(
        categoryActuals.byId.get(row.id), coverage.remainingClaim);
      const remainingNeed = useActuals ? roundCent(planned - act.committed) : planned;
      // This is future consumption. Posted cash already reflects settlement;
      // unresolved cash principal is protected below before surplus release.
      const required = useActuals ? Math.max(0, remainingNeed) : planned;
      if (!(planned > EPSILON) && !(row.monthly > EPSILON) && !(act.committed > EPSILON)) continue;
      requiredSum = roundCent(requiredSum + required);
      // Q2: a carried-forward Lunch Money budget is an estimate wherever it
      // reaches; the item says so, and so do the totals built from it below.
      const itemCarried = lunchMoneyTargetCarried(budgetCatById.get(row.id), cycleStart);
      if (itemCarried) essentialsCarried = true;
      essentialItems.push({
        id: row.id,
        label: row.label,
        monthly: roundCent(row.monthly),
        ...(itemCarried ? { trust: 'estimated', estimateReason: LUNCH_MONEY_BUDGET_CARRIED } : {}),
        required,
        planned,
        posted: useActuals ? act.posted : null,
        pending: useActuals ? act.pending : null,
        remaining: useActuals ? remainingNeed : planned,
        source: row.source,
        funded: null,
        unfunded: null,
      });
    }
    let wantedRounded = useActuals ? roundCent(requiredSum) : roundCent(essentialsWantedFull);
    if (!useActuals) {
      const residual = roundCent(wantedRounded - requiredSum);
      if (essentialItems.length && residual !== 0) {
        let last = null;
        for (let i = essentialItems.length - 1; i >= 0; i--) {
          const cat = budgetCatById.get(essentialItems[i].id);
          if (!essentialPeriodUsesCyclePlanned(plan, cat, cycleStart)) {
            last = essentialItems[i];
            break;
          }
        }
        if (!last) last = essentialItems[essentialItems.length - 1];
        last.required = roundCent(last.required + residual);
        last.remaining = last.required;
        last.planned = last.required;
      }
    }
    const allocatedEssentials = take(wantedRounded);
    const leftoverAfterOE = remaining;
    const essentialsShortfall = roundCent(Math.max(0, wantedRounded - allocatedEssentials));
    let essentialsAttribution = 'complete';
    if (allocatedEssentials + EPSILON < wantedRounded) {
      essentialsAttribution = allocatedEssentials > EPSILON ? 'unattributed' : 'none';
    }
    for (const row of essentialItems) {
      if (essentialsAttribution === 'complete') {
        row.funded = row.required;
        row.unfunded = 0;
      } else if (essentialsAttribution === 'none') {
        row.funded = 0;
        row.unfunded = row.required;
      } else {
        row.funded = null;
        row.unfunded = null;
      }
    }

    const weeklyCap = opts.weeklyVariable != null ? Number(opts.weeklyVariable) || 0 : 0;
    const spendPermission = roundCent(weeklyCap * periodDays / 7);

    const protectedFuture = [];
    const optionalRows = [];
    const unresolvedRows = [];
    for (const item of seq) {
      // Yearly card-paid bills already occupy the walk as expandEvents
      // kind:'bill'. They are Plan Spend / Road Ahead publication, not a
      // payday leftover set-aside and not a second disabled commitment.
      if (item.source === 'yearly-card-paid-bill') continue;
      // The dated reserve lump already leaves cash on planningDate.
      // Disabling the funding-sequence id would not remove that event,
      // so it is not a second payday set-aside.
      if (item.source === 'dated-reserve-planning') continue;
      const planRow = plans.find(p => p.id === item.id) || null;
      const floor = item.need != null ? item.need
        : (item.bounds ? item.bounds.floor : 0);
      const reserve = reserveState.payments.find(payment => payment.id === item.id && payment.date === item.date);
      const row = {
        id: item.id,
        label: item.label,
        date: item.date,
        when: item.when,
        need: reserve ? roundCent(floor - reserve.backed) : floor,
        flexibility: item.flexibility,
        plan: planRow,
        confidence: item.confidence || null,
      };
      if (item.flexibility === 'optional') {
        optionalRows.push(row);
        continue;
      }
      if (!item.date) {
        unresolvedRows.push(row);
        continue;
      }
      if (obligationKeys.has(item.id)) continue;
      if (item.date >= asOf && item.date <= periodLast && item.need != null) continue;
      protectedFuture.push(row);
    }

    const masterOpts = paydayMasterOpts(plan, asOf, opts, weeklyCap, horizon);
    if (pendingCash > EPSILON) {
      // Only the payday feasibility probe reserves this observed debit. Keep
      // the posted opening, calendar, and weekly spend authority unchanged.
      masterOpts.plannedFlows = (masterOpts.plannedFlows || []).concat([{
        date: asOf, amount: -pendingCash,
        id: 'payday-pending-cash', label: 'Unresolved household cash debit',
      }]);
    }
    let loBound = 0;
    for (const row of protectedFuture) loBound -= Math.max(0, row.need || 0);
    loBound -= Math.max(0, buffer) + leftoverAfterOE + pendingCash + 1;
    // Future income cannot release cash already promised to a merchant.
    // Both this current-cash ceiling and the master path must hold; these
    // are constraints on the same dollars, not additive reservation buckets.
    const cardCash = cardCoverage.status === 'ready' ? cardCoverage.reservedCash : 0;
    const hiBound = roundCent(leftoverAfterOE - pendingCash - cardCash);
    const deltaAll = maxFeasiblePaydayRemoval(
      plan, asOf, masterOpts, loBound, hiBound, []);
    const movable = roundCent(Math.max(0, Math.min(leftoverAfterOE, deltaAll)));

    const shares = new Map();
    const latestFirst = protectedFuture.slice().sort((a, b) => {
      if (a.date === b.date) return 0;
      return a.date < b.date ? 1 : -1;
    });
    let currentDisabled = [];
    let currentDelta = deltaAll;
    // Disabling a future commitment cannot supply missing card evidence.
    // Every such search has the same bounds and no feasible probe.
    const fixedCoverageFailure = cardCoverage.status === 'unavailable'
      && typeof masterOpts.incomeOccurrenceAdjust !== 'function';
    for (const row of latestFirst) {
      currentDisabled = currentDisabled.concat([row.id]);
      const deltaWithout = fixedCoverageFailure ? deltaAll : maxFeasiblePaydayRemoval(
        plan, asOf, masterOpts, loBound, hiBound, currentDisabled);
      shares.set(row.id, {
        requiredNow: roundCent(Math.max(0, deltaWithout - currentDelta)),
      });
      currentDelta = deltaWithout;
    }
    const pathWanted = roundCent(Math.max(pendingCash + cardCash, leftoverAfterOE - Math.max(0, currentDelta)));
    const allocatedPath = take(pathWanted);
    const pathShortfall = Math.max(0, roundCent(pathWanted - allocatedPath));

    const futureAllocations = [];
    if (pathWanted > EPSILON) {
      futureAllocations.push({
        id: 'household-path',
        label: 'Future cash path',
        date: null,
        need: roundCent(pathWanted),
        stillNeeded: roundCent(pathWanted),
        requiredNow: roundCent(pathWanted),
        allocated: allocatedPath,
        projectedByDeadline: allocatedPath,
        shortfall: pathShortfall,
        verdict: pathShortfall > EPSILON ? 'FUNDING GAP' : 'ON TRACK',
        reason: pathShortfall > EPSILON
          ? `Current plan implies a $${pathShortfall.toFixed(2)} funding gap.`
          : (pendingCash > EPSILON
            ? 'Observed pending household cash and required future cash remain reserved.'
            : 'Required current funding from the master Forecast is met.'),
      });
    }
    for (const row of protectedFuture) {
      const share = shares.get(row.id) || { requiredNow: 0 };
      const got = take(share.requiredNow);
      const planRow = row.plan;
      const planVerdict = (planRow && planRow.verdict) || 'ON TRACK';
      const planRemaining = planRow ? Math.max(0, Number(planRow.remaining) || 0) : 0;
      // By-deadline projection is the incumbent majorPlans/master-walk
      // result, not this payday's set-aside. A FUNDING GAP remaining is
      // the authoritative shortfall; ON TRACK / AT RISK keep the base
      // target as fully projected. requiredNow − allocated is current
      // payday split, not a deadline gap.
      const shortfall = planVerdict === 'FUNDING GAP' ? roundCent(planRemaining) : 0;
      const projectedByDeadline = roundCent(Math.max(0, row.need - shortfall));
      const verdict = shortfall > EPSILON ? 'FUNDING GAP' : planVerdict;
      futureAllocations.push({
        id: row.id,
        label: row.label,
        date: row.date,
        when: row.when,
        need: roundCent(row.need),
        stillNeeded: roundCent(row.need),
        requiredNow: share.requiredNow,
        allocated: got,
        projectedByDeadline,
        shortfall,
        verdict,
        confidence: row.confidence || null,
        reason: shortfall > EPSILON
          ? `Current plan implies a $${shortfall.toFixed(2)} funding gap.`
          : (verdict === 'AT RISK'
            ? 'Base case remains feasible; a protected uncertainty case is not.'
            : 'Required current funding from the master Forecast is met.'),
      });
    }

    const holdForUnresolved = unresolvedRows.some(r => r.flexibility !== 'optional');
    const extraAbsorbable = paydayExtraDebtAbsorbable(opts, priority);
    const ownerPolicyApplies = priority.policy === OWNER_HIGHEST_INTEREST_POLICY
      && priority.provenance === 'owner-stated';
    const extraWanted = holdForUnresolved || (ownerPolicyApplies && priority.status !== 'ready') ? 0
      : Math.min(remaining, movable, extraAbsorbable);
    const allocatedExtraDebt = take(extraWanted);
    const unknownPendingHold = ownerPolicyApplies
      && priority.status === 'ready'
      && (priority.order || []).some(row => row.pendingUnknown);

    const optionalAllocations = [];
    if (!holdForUnresolved && !unknownPendingHold) {
      for (const row of optionalRows) {
        if (!(remaining > EPSILON)) break;
        const want = row.need;
        if (!(want > EPSILON)) continue;
        const got = take(want);
        if (got > EPSILON) {
          optionalAllocations.push({
            id: row.id,
            label: row.label,
            date: row.date,
            need: roundCent(row.need),
            allocated: got,
            flexibility: row.flexibility,
          });
        }
      }
    }

    const unallocated = roundCent(Math.max(0, remaining));
    const futureTaken = roundCent(futureAllocations
      .filter(row => row && row.id !== 'household-path')
      .reduce((s, row) => s + (Number(row.allocated) || 0), 0));
    const runningLeftover = runningLeftoverFromAlloc(
      available, allocatedObligations, allocatedEssentials, allocatedExtraDebt, futureTaken);
    const lines = [];
    const pushLine = (key, kind, label, amount, extra) => {
      if (!(amount > EPSILON)) return;
      lines.push(Object.assign({ key, kind, label, amount: roundCent(amount) }, extra || {}));
    };
    pushLine('obligations', 'obligations', 'Keep for bills', allocatedObligations);
    pushLine('essentials', 'essentials', 'Hold for essential costs', allocatedEssentials, {
      role: 'reserve',
      weeklyCap,
      spendPermission,
    });
    pushLine('future-path', 'future-path', 'Keep for future cash path', allocatedPath);
    for (const row of futureAllocations) {
      if (row.id === 'household-path') continue;
      pushLine('future:' + row.id, 'future-cost', 'Set aside — ' + row.label,
        row.allocated, { id: row.id, date: row.date, confidence: row.confidence || null });
    }
    pushLine('extra-debt', 'extra-debt', 'Extra debt', allocatedExtraDebt);
    for (const row of optionalAllocations) {
      pushLine('optional:' + row.id, 'optional', 'Optional — ' + row.label,
        row.allocated, { id: row.id, date: row.date });
    }

    const allocatedTotal = roundCent(lines.reduce((s, l) => s + l.amount, 0));
    const risks = [];
    for (const row of futureAllocations) {
      if (!(row.shortfall > EPSILON) && row.verdict !== 'FUNDING GAP') continue;
      risks.push({
        id: row.id,
        label: row.label,
        date: row.date,
        verdict: 'FUNDING GAP',
        shortfall: row.shortfall,
        need: row.need,
        projectedByDeadline: row.projectedByDeadline,
        allocated: row.allocated,
        reason: row.reason,
      });
    }
    if (allocatedObligations + EPSILON < obligationsWanted) {
      risks.push({
        id: 'obligations',
        label: 'Required obligations',
        date: asOf,
        verdict: 'FUNDING GAP',
        shortfall: roundCent(obligationsWanted - allocatedObligations),
        need: roundCent(obligationsWanted),
        projectedByDeadline: allocatedObligations,
        allocated: allocatedObligations,
        reason: 'This payday cannot cover required obligations in cash.',
      });
    }
    if (allocatedEssentials + EPSILON < wantedRounded) {
      risks.push({
        id: 'essentials',
        label: 'Essential household spending',
        date: asOf,
        verdict: 'FUNDING GAP',
        shortfall: roundCent(wantedRounded - allocatedEssentials),
        need: roundCent(wantedRounded),
        projectedByDeadline: allocatedEssentials,
        allocated: allocatedEssentials,
        reason: 'This payday cannot protect essential household spending in cash.',
      });
    }
    if (unknownPendingHold) {
      risks.push({
        id: 'extra-debt-pending-unknown',
        label: 'Extra-debt pending exposure',
        date: asOf,
        verdict: 'UNKNOWN',
        shortfall: null,
        need: null,
        projectedByDeadline: allocatedExtraDebt,
        allocated: allocatedExtraDebt,
        reason: priority.reason,
      });
    }

    const openingRow = plan && plan.opening;
    const priorAsOf = openingRow && openingRow.asOf === asOf && openingRow.priorAsOf
      && openingRow.priorAsOf < asOf ? openingRow.priorAsOf : null;
    const represented = representedKeySet(plan, opts, asOf);

    const result = {
      asOf, ...(cardCoverage.status !== 'incumbent' ? { cardPurchaseCoverage: cardCoverage } : {}),
      mode: cal.mode,
      payday: subsequent,
      periodStart: asOf,
      planPeriodStart: origin,
      periodEnd: periodLast,
      periodDays,
      available,
      opening,
      liveCurrentBalance: liveCurrentBalance != null ? roundCent(liveCurrentBalance) : null,
      currentBalancePublication,
      todayIncome: roundCent(todayIncome),
      buffer,
      cashBasis: {
        asOf,
        priorAsOf,
        liveAdvanced: !!priorAsOf,
        datedOpening: !priorAsOf,
        representedCount: represented.size,
      },
      obligations: {
        wanted: roundCent(obligationsWanted),
        allocated: allocatedObligations,
        shortfall: roundCent(Math.max(0, obligationsWanted - allocatedObligations)),
        fundingAttribution: obligationsAttribution,
        fundedPool: obligationsAttribution === 'unattributed' ? allocatedObligations : 0,
        items: obligationItems,
      },
      requiredDebtPayments: {
        wanted: roundCent(requiredDebtItems.reduce((sum, item) => sum + item.amount, 0)),
        allocated: requiredDebtAllocated,
        fundingAttribution: obligationsAttribution,
        items: requiredDebtItems,
      },
      essentials: {
        monthly: roundCent(essentialMonthly),
        wanted: wantedRounded,
        allocated: allocatedEssentials,
        shortfall: essentialsShortfall,
        role: 'reserve',
        weeklyCap,
        spendPermission,
        fundingAttribution: essentialsAttribution,
        fundedPool: essentialsAttribution === 'unattributed' ? allocatedEssentials : 0,
        items: essentialItems,
      },
      weeklyCap,
      spendPermission,
      unresolved: unresolvedRows.map(row => ({
        id: row.id,
        label: row.label,
        date: null,
        when: row.when,
        need: roundCent(row.need || 0),
        flexibility: row.flexibility,
        confidence: row.confidence || null,
        reason: 'Required, but no exact date — no payday contribution assigned; leftover cash is not released to extra debt.',
      })),
      liquidity: {
        wanted: roundCent(pathWanted),
        allocated: allocatedPath,
        until: liquidityUntil,
      },
      // Prepare Ahead: keep-in-chequing leftover the master walk still
      // needs. Not additionalCashRequired and not a Savings transfer.
      // Household reprint copies allocated when status is calculated.
      protectedPath: protectedPathPacket(pathWanted, allocatedPath, movable),
      movable: roundCent(movable),
      futureCosts: futureAllocations.filter(r => r.id !== 'household-path'),
      extraDebt: {
        allocated: allocatedExtraDebt,
        absorbable: roundCent(extraAbsorbable),
        status: priority.status,
        reason: priority.reason,
        policy: priority.policy,
        provenance: priority.provenance,
        target: priority.target,
        nextTarget: priority.nextTarget,
        consequence: priority.consequence,
      },
      optional: optionalAllocations,
      lines,
      risks,
      // Spend permission from the incumbent weekly cap, not the essential
      // cash hold. Those amounts may differ; the hold is a reserve.
      supportedAllowance: spendPermission,
      unallocated,
      allocatedTotal,
      remainder: unallocated,
      // Trust tags for the payday instruction shell (AMANDA SLICE 1). Every
      // figure the shell reprints carries the Forecast-published state the
      // page must render with it: 'calculated' when every input was
      // confirmed, 'estimated' when any input was not. Weakest input wins —
      // missing confidence is not confirmed, so it never promotes an
      // estimate (incumbent trajectoryEventsStatus rule). 'unknown' is not
      // published here: a figure Forecast did not publish stays null and
      // the page fails closed on it.
      paydayShellTrust: {
        available: availableTrust,
        obligations: trajectoryWeakerStatus(availableTrust,
          trajectoryEventsStatus(obligationItems)),
        household: availableTrust,
        extraDebt: availableTrust,
        optional: availableTrust,
        remainder: availableTrust,
      },
      runningLeftover,
      plannedDebt: { permitted: !!(debt && debt.permitted), borrowed: debt && debt.borrowed || 0 },
      identity: roundCent(allocatedTotal + unallocated),
      actualsCoverage: coverage,
    };
    // Q2: a carried Lunch Money budget in the essential hold makes the
    // household figure and everything left after it (extra debt, optional,
    // the remainder) estimates. Only weakens: an unknown stays unknown.
    if (essentialsCarried) {
      result.essentials.trust = 'estimated';
      result.essentials.estimateReason = LUNCH_MONEY_BUDGET_CARRIED;
      for (const key of ['household', 'extraDebt', 'optional', 'remainder']) {
        if (result.paydayShellTrust[key] === 'calculated') result.paydayShellTrust[key] = 'estimated';
      }
    }
    // N3: with a packet whose coverage is not proven, today's household hold falls back to the
    // plan. That is a target, never a measured spend: the shell must not print it as calculated.
    if (!useActuals && currentPeriodActualsPacket(opts)) {
      result.paydayShellTrust.household = 'unknown';
      result.essentials.coverageLost = true;
      // The keep as a whole rests on household spending and is Unknown here, but the unresolved
      // cash debits already observed are promised to merchants whatever the spending turns out
      // to be: they are a known floor under it, never the whole keep.
      result.protectedPath.coverageFloor = { amount: roundCent(Math.max(0, pendingCash)),
        trust: 'calculated', basis: PENDING_CASH_FLOOR_BASIS };
    }
    // Lead dispatch 2026-11-18 (Dale): with a card payment's destination
    // unconfirmed, the cautious figures stay live as ESTIMATES (available,
    // the household allowance, weekly cap, spend permission: every card
    // purchase stays reserved, so they can only understate). Proposals that
    // MOVE money (extra debt, the future path, optional, the remainder) are
    // withheld exactly as when coverage is unavailable: they are not made on
    // an estimate, and they need not shrink when the reserve grows.
    const cardEstimated = cardCoverageTrust(cardCoverage) === 'estimated';
    if (cardCoverage.status === 'unavailable' || cardEstimated) {
      const reason = cardEstimated
        ? cardCoverage.estimateReason : cardCoverage.reason;
      const strictEstimate = cardStrictEstimateBasis(cardCoverage);
      const proposalReason = cardEstimated && !strictEstimate
        ? 'Proposals to move money wait until the card payment is confirmed. ' + reason : reason;
      if (cardEstimated) {
        // Card coverage is the only cause where the figure was calculated
        // before this estimate applied (Dale, 2026-11-18: shown with its date).
        const cause = {};
        for (const key of ['available', 'household']) {
          const own = cardEstimateCause(cardCoverage, 'estimated', result.paydayShellTrust[key]);
          if (own) cause[key] = own;
          result.paydayShellTrust[key] = 'estimated';
        }
        if (Object.keys(cause).length) result.paydayShellEstimateCause = cause;
      } else {
        if (opts.operatingPlan !== 'unavailable') result.available = null;
        result.paydayShellTrust.available = 'unknown';
      }
      result.extraDebt = { status: 'unavailable', allocated: null, absorbable: null,
        target: null, consequence: null, reason: proposalReason };
      result.protectedPath = protectedPathUnavailable(proposalReason);
      withholdFutureCostAndLiquidityClaims(result, proposalReason);
      if (!cardEstimated || strictEstimate) {
        result.weeklyCap = result.spendPermission = result.supportedAllowance = null;
      }
      if (cardCoverageNoAdvice(cardCoverage)) {
        result.essentials.weeklyCap = result.essentials.spendPermission = null;
        const essentialsLine = result.lines.find(row => row.kind === 'essentials');
        if (essentialsLine) essentialsLine.weeklyCap = essentialsLine.spendPermission = null;
      }
      result.movable = result.unallocated = result.remainder = null;
      result.optional = [];
      result.lines = result.lines.filter(row => ['obligations', 'essentials'].includes(row.kind));
      result.allocatedTotal = result.identity = null;
      result.runningLeftover = null;
      result.paydayShellTrust.extraDebt = result.paydayShellTrust.optional = result.paydayShellTrust.remainder = 'unknown';
    }
    return withholdPaydayBalanceAllocationClaims(withholdBudgetTargetAllocationClaims(withholdOpeningCashAllocationClaims(
      withholdScheduledAmountAllocationClaims(
        withholdIncomeAllocationClaims(result, incomeReconciliationState(plan, asOf)),
        scheduledAmounts), openingCashState(plan)), essentialNeed.withheld), paydayBalanceUnproven);
  }

  // Hunt 2 H2-10, the desk's predicate (Plan #6): a live operating plan whose opening and observed
  // cash are both dated on today's payday, with exactly one qualified observed chequing-a row on that
  // date whose finite posted value matches the opening's Bills row, and Dale's payroll for that
  // payday not represented under Forecast's existing rule. A fetch timestamp, the opening date,
  // priorAsOf or a matching amount alone is not proof. Returns { payroll, qualified } or null (not live,
  // not a payday opening, or the payroll already represented: the established reading applies).
  function liveSameDayPaydayStock(plan, asOf, opts) {
    if (!opts || opts.operatingPlan !== 'live') return null;
    const day = financialDate(asOf);
    if (!day || financialDate(plan && plan.opening && plan.opening.asOf) !== day) return null;
    const cycle = spendingCycle(plan, day);
    if (!cycle || cycle.start !== day) return null;
    const payroll = dalePayrollEventOn(plan, day, opts);
    if (!payroll || dalePayrollRepresented(plan, payroll, day, opts)) return null;
    // The opening is proven to be that same-day provider stock only by a complete observation with
    // one qualified row per household chequing account (chequing-a, the Bills row, included), each
    // dated today and equal to its opening row to the cent: the pre-payday recovery keeps every other
    // retained cash component, so each must be qualified too (#1591 review). An incomplete live feed
    // is not a dated opening (qualified: false withholds).
    const observed = opts.observedCash;
    const accounts = observed && observed.complete === true && financialDate(observed.asOf) === day
      && Array.isArray(observed.accounts) ? observed.accounts : null;
    const opening = householdChequingOpeningRows((plan && plan.startingCash) || {});
    const rowQualified = (id, expected) => {
      const found = accounts ? accounts.filter(row => row && row.id === id) : [];
      if (found.length !== 1 || expected == null) return false;
      const row = found[0];
      const value = row.value == null || row.value === '' || typeof row.value === 'boolean' ? NaN : Number(row.value);
      return Number.isFinite(value) && row.unknown !== true && financialDate(row.evidenceDate) === day
        && ![row.confidence, row.status].some(tag => tag != null && !['verified', 'confirmed', 'calculated'].includes(tag))
        && Math.round(value * 100) === Math.round(expected * 100);
    };
    const qualified = !!accounts && opening.length > 0
      && opening.some(row => row.id === BILLS_ACCOUNT_ID)
      && opening.every(row => rowQualified(row.id, row.value));
    return { payroll, qualified };
  }
  function withholdPaydayBalanceAllocationClaims(alloc, unproven) {
    if (!alloc || !unproven) return alloc;
    return withholdAllocationClaims(alloc, { status: 'unavailable', code: 'payday-balance-unproven',
      reason: 'Today is payday and the payroll deposit is not yet confirmed, so whether it is already in the balance is unknown.' },
      'paydayBalance');
  }

  // A withheld monthly Other target: the essential need is unknown, so the
  // allocation withholds exactly as for an unknown scheduled amount, and the
  // essential need it would have reserved is not printed as a known figure.
  function withholdBudgetTargetAllocationClaims(alloc, state) {
    if (!alloc || !state || state.status !== 'unavailable') return alloc;
    if (alloc.status !== 'unavailable') withholdAllocationClaims(alloc, state, 'budgetTargets');
    else alloc.budgetTargets = state;
    if (alloc.essentials) alloc.essentials.monthly = alloc.essentials.wanted = null;
    return alloc;
  }

  // One publication boundary for the standalone allocation and recommend.
  // Preserve observed stocks and named price/actual evidence; withhold every
  // derived funding assignment, future path and spending instruction.
  function withholdIncomeAllocationClaims(alloc, income) {
    return withholdAllocationClaims(alloc, income, 'incomeReconciliation');
  }
  // ATLAS-077: the same boundary for an unknown scheduled amount — the
  // allocation's funding assignments and spending instructions are
  // withheld identically, and the named state rides on the result.
  function withholdScheduledAmountAllocationClaims(alloc, scheduledAmounts) {
    return withholdAllocationClaims(alloc, scheduledAmounts, 'scheduledAmounts');
  }
  // An unknown household chequing opening: the allocation's opening and
  // every figure derived from it are withheld; the separately published
  // Current Balance keeps its own publisher.
  function withholdOpeningCashAllocationClaims(alloc, openingCash) {
    if (!alloc || !openingCash || openingCash.status !== 'unavailable') return alloc;
    withholdAllocationClaims(alloc, openingCash, 'openingCash');
    alloc.opening = null;
    return alloc;
  }
  // Future costs and liquidity are derived from the same walk as the protected path. When that
  // path is unavailable they cannot read as a funded or met figure: a required-now of zero
  // beside "ON TRACK" would assert the opposite of what is known.
  function withholdFutureCostAndLiquidityClaims(alloc, reason) {
    alloc.liquidity = { ...(alloc.liquidity || {}), wanted: null, allocated: null };
    for (const row of alloc.futureCosts || []) {
      for (const key of ['requiredNow', 'allocated', 'projectedByDeadline', 'shortfall', 'funded',
        'uncertaintyFunded', 'margin', 'remaining', 'fundingMargin', 'deferred']) {
        if (Object.hasOwn(row, key)) row[key] = null;
      }
      row.verdict = null;
      row.status = 'unavailable';
      row.reason = reason;
    }
  }
  function withholdAllocationClaims(alloc, state, field) {
    if (!alloc || !state || state.status !== 'unavailable') return alloc;
    alloc.status = 'unavailable';
    alloc.reason = state.reason;
    alloc[field] = state;
    // An invalid declared buffer is not republished as the buffer.
    if (Array.isArray(state.unknowns) && state.unknowns.some(u => u.carrier === 'buffer')) alloc.buffer = null;
    for (const key of ['available', 'movable', 'unallocated', 'remainder', 'allocatedTotal',
      'identity', 'runningLeftover', 'supportedAllowance', 'weeklyCap', 'spendPermission']) alloc[key] = null;
    alloc.extraDebt = { status: 'unavailable', reason: state.reason, allocated: null,
      absorbable: null, target: null, consequence: null };
    alloc.protectedPath = protectedPathUnavailable(state.reason);
    withholdFutureCostAndLiquidityClaims(alloc, state.reason);
    alloc.plannedDebt = { status: 'unavailable', reason: state.reason, permitted: null, borrowed: null };
    alloc.optional = [];
    alloc.lines = [];
    for (const key of ['obligations', 'requiredDebtPayments', 'essentials']) {
      const bucket = alloc[key];
      if (!bucket) continue;
      bucket.allocated = bucket.shortfall = bucket.fundedPool = null;
      bucket.fundingAttribution = 'unavailable';
      if (Object.hasOwn(bucket, 'spendPermission')) bucket.spendPermission = bucket.weeklyCap = null;
      for (const row of bucket.items || []) if (Object.hasOwn(row, 'allocated')) row.allocated = null;
    }
    alloc.risks = [];
    for (const key of Object.keys(alloc.paydayShellTrust || {})) alloc.paydayShellTrust[key] = 'unknown';
    return alloc;
  }

  /* ---------------------------------------------------- budget recommender */
  // The largest weekly variable spend, to the nearest $5, that keeps the
  // protected plan feasible: cash buffer, overdue protected point amounts
  // and overdue dated-range floors against as-of surplus, still-encumbered
  // principal, and every still-future dated-reserve deadline. Same
  // predicate as planned-debt validation.
  // Monotonic in W, so binary search is exact.
  const STEP = 5;
  function recommendWeekly(plan, asOf, opts) {
    if (incomeReconciliationState(plan, asOf).status === 'unavailable') return null;
    if (cardMinimumState(plan, asOf, opts).status === 'unavailable') return null;
    if (scheduledAmountState(plan, asOf,
      knowledgeHorizon(plan, asOf, opts).end, opts).status === 'unavailable') return null;
    opts = Object.assign({}, opts || {});
    const horizon = knowledgeHorizon(plan, asOf, opts);
    const searchOpts = Object.assign({}, opts, {
      horizonDays: opts.horizonDays != null ? opts.horizonDays : horizon.days,
    });
    if (searchOpts.viewDays == null) searchOpts.viewDays = searchOpts.horizonDays;
    const seq = fundingSequence(plan, asOf, searchOpts);
    // One held-income holder for this search only (see heldOtherIncomeKeys):
    // the probes differ only in weeklyVariable, so the hold set is built once.
    const weeklyHeldReuse = { plan, entries: [] };
    const fits = w => protectedPlanCheck(plan, asOf, Object.assign({}, searchOpts, {
      weeklyVariable: w, seq, heldOtherIncomeReuse: weeklyHeldReuse,
    })).feasible;
    if (!fits(0)) return 0; // even zero spending breaches the protected plan
    let lo = 0, hi = 5000;
    while (fits(hi)) { lo = hi; hi *= 2; if (hi > 80000) break; }
    while (hi - lo > STEP) {
      const mid = Math.round((lo + hi) / (STEP * 2)) * STEP;
      if (fits(mid)) lo = mid; else hi = mid;
    }
    return lo;
  }

  /* ------------------------------------- near-boundary payday obligations */
  // Named joint-cash outflows already in the Forecast event stream that fall
  // on the next payday or the following calendar day. Payday output consumes
  // this list so current surplus is not treated as free before those
  // already-known bills. It does not re-expand, re-simulate, or change the
  // weekly search. Extra debt payments and gap injections are surplus use,
  // not obligations, and are omitted. The window is those two existing
  // calendar dates — not a second forecast horizon.
  function nearBoundaryObligations(events, asOf, paydayFloor) {
    const floor = paydayFloor != null ? paydayFloor : 1000;
    let payday = null;
    for (const event of events || []) {
      if (event.kind === 'income' && event.amount >= floor && event.date >= asOf) {
        payday = event.date;
        break;
      }
    }
    if (!payday) return { payday: null, until: null, items: [], total: 0 };
    const until = addDays(payday, 1);
    const items = [];
    for (const event of events || []) {
      if (!isJointCashOutflow(event)) continue;
      if (event.kind === 'extra' || event.kind === 'injection' || event.kind === 'planned-debt') continue;
      if (event.date < payday || event.date > until) continue;
      items.push({
        date: event.date,
        id: event.id,
        label: event.label,
        kind: event.kind,
        amount: -event.amount,
      });
    }
    return {
      payday,
      until,
      items,
      total: items.reduce((sum, item) => sum + item.amount, 0),
    };
  }

  /* ------------------------------------------------- the recommendation */
  // THE single authority for "how much can the household spend per week".
  // Both the headline tile and the budget breakdown read this one result, so
  // the page cannot show two different answers to the same question.
  //
  // Three cases, one code path:
  //
  //   normal      the window already holds the buffer at zero spend, and the
  //               protected master plan is jointly feasible, so the answer is
  //               the largest weekly spend that keeps it there.
  //
  //   infeasible  the ordinary cash buffer still holds at zero spend, but a
  //               protected commitment cannot: an overdue as-of constraint,
  //               a dated-reserve deadline, or jointly encumbered principal
  //               fails even at weekly = 0. The answer is not $0/week as a
  //               feasible cap. It is INFEASIBLE, with the first failing
  //               constraint, date, dollar shortfall, and affected commitment.
  //
  //   openingGap  even zero spend breaches, because money is due before the
  //               first payday arrives. The fix is not a smaller budget, it is
  //               a top-up from non-debt cash the household already owns.
  //               DebtId headroom is not that top-up. Size a cash recovery,
  //               place it on the calendar as a one-off injection on the day
  //               it is needed, and re-solve. If no cash source can reach
  //               the gap, keep the shortfall: do not publish a
  //               borrowing-enabled weekly cap as safe-to-spend.
  //
  // The opening-gap case is solved on the SAME window, by adding one event.
  // The previous implementation instead re-sliced the plan to start on the
  // first payday, seeded it with that payday's own end-of-day balance, and
  // then let the simulation replay that payday's income and bills — counting
  // the whole day twice and overstating the sustainable budget by a third.
  // Adding an event to one ledger pass cannot double-count by construction.
  //
  // When the live overlay marks the current operating plan unavailable, keep
  // the dated-opening walk (do not invent a later as-of) but withhold the
  // current/actionable claims: weekly spend permission, current-period action,
  // extra-debt instruction, Prepare Ahead / protectedPath as a current-cash
  // hold, the active calendar leftover chain (later income as arriving,
  // Available as dated cash plus that income, Household Budget / bills /
  // extra-debt leftover as today's waterfall), and any later calendar
  // half whose opening was lost because that current period was unavailable.
  // Dated-opening cash may remain as lookback. Do not mix live observedCash
  // into this walk.
  // N3 (final design, lead ruling on #848): where the household reserve lost its actuals the
  // coverage state is its own gate. It does not depend on any other withhold firing.
  //  - The current period's dependent figures (remainder, close, the leftover chain) are Unknown;
  //    the plan stays visible only as a target.
  //  - Later periods keep their own income, bills and plan, and `available`. Their opening,
  //    surplus and close are ESTIMATES seeded from the current period at max(planned, known
  //    posted) household spending: never null, never calculated.
  //  - majorPlans and predictedEndingBalance are estimates on that same basis, with a reason.
  // A complete stamp never reaches this function's work: no view carries the flag.
  function qualifyCoverageLoss(result, plan, asOf, opts, horizonDays, normalWeekly) {
    if (!result) return result;
    const allViews = [...new Set([result.defaultView, ...(result.defaultView?.calendarPeriods || []),
      ...(result.payPeriodViews || []), result.nextPeriodView, ...(result.weekViews || [])])];
    const flaggedViews = allViews.filter(view => view && view.householdActualsUnavailable === true);
    if (!flaggedViews.length) return result;
    const lostFrom = flaggedViews.map(view => view.start).filter(Boolean).sort()[0] || null;
    const lostThrough = flaggedViews.map(view => view.end).filter(Boolean).sort()[0] || null;
    const state = currentPeriodActualsPacket(opts)?.transactionCoverage;
    const stateWord = typeof state === 'string' && state ? state : 'not established';
    const reason = `estimate \u2014 this period's spending is incomplete (transaction coverage: ${stateWord})`;
    for (const view of allViews) {
      if (!view) continue;
      // defaultView is the current period's own view, so it is Unknown with the period it shows.
      const endOfView = view.end || view.periodEnd;
      const insideLostPeriod = !!(endOfView && lostThrough && endOfView <= lostThrough
        && (view.start || view.periodStart || lostFrom) >= lostFrom);
      if (view.householdActualsUnavailable === true || view === result.defaultView || insideLostPeriod) {
        view.balanceAfterDeductions = view.predictedEndingBalance = null;
        view.balanceAfterDeductionsTrust = 'unavailable';
        view.predictedEndingBalanceIdentity = null;
        view.predictedEndingBalanceTerms = null;
        for (const key of ['afterHouseholdBudget', 'afterDebtRepayment', 'afterBigPurchases',
          'projectedEnding', 'plannedPeriodClose']) if (Object.hasOwn(view, key)) view[key] = null;
        if (view.leftover) for (const key of ['afterHouseholdBudget', 'afterDebtRepayment',
          'afterBigPurchases']) view.leftover[key] = null;
        for (const row of Array.isArray(view.bigPurchases) ? view.bigPurchases : []) {
          if (row && Object.hasOwn(row, 'setAsideThisPayday')) row.setAsideThisPayday = null;
        }
        continue;
      }
      const viewEnd = view.end || view.periodEnd;
      if (!lostFrom || !viewEnd || viewEnd < lostFrom) continue;
      // Later view: seeded from the estimated current-period hold. Estimated, with its reason.
      const stamped = view.balanceAfterDeductionsTrust;
      if (stamped !== 'unavailable') view.balanceAfterDeductionsTrust = 'estimated';
      view.coverageEstimate = { status: 'estimated', reason };
    }
    // Verdicts computed with no household spending at all are not verdicts. Recompute them at
    // the estimated weekly household spend of the lost period; they stay estimates.
    const lost = flaggedViews[0];
    const days = Math.max(1, diffDays(lost.start, lost.end) + 1);
    // The payday allocation's remainder chain is built on the same unknown spending: what is left
    // after the household budget, the Prepare Ahead keep, the extra-debt line and the unassigned
    // remainder are Unknown, never the plan subtracted and labelled calculated.
    const alloc = result.paydayAllocation;
    if (alloc) {
      if (alloc.runningLeftover) for (const key of ['afterHouseholdBudget', 'afterDebtRepayment',
        'afterBigPurchases']) alloc.runningLeftover[key] = null;
      const keepFloor = alloc.protectedPath && alloc.protectedPath.coverageFloor;
      alloc.protectedPath = protectedPathUnavailable(reason);
      if (keepFloor && keepFloor.amount > 0) {
        // At least this much is held; the rest is unknown until transactions catch up.
        alloc.protectedPath.floor = { amount: keepFloor.amount, trust: 'calculated', basis: keepFloor.basis };
        alloc.protectedPath.totalTrust = 'unknown';
        alloc.protectedPath.reason = 'at least the known pending debits; the rest of the keep is unknown until transactions catch up';
      }
      alloc.extraDebt = { status: 'unavailable', allocated: null, absorbable: null, target: null,
        consequence: null, reason };
      alloc.movable = alloc.unallocated = alloc.remainder = null;
      alloc.allocatedTotal = alloc.identity = null;
      alloc.optional = [];
      // Decision figures and set-asides follow the card-gate path exactly: withheld with the reason.
      withholdFutureCostAndLiquidityClaims(alloc, reason);
      alloc.weeklyCap = alloc.spendPermission = alloc.supportedAllowance = null;
      alloc.lines = (alloc.lines || []).filter(row => ['obligations', 'essentials'].includes(row.kind));
      if (alloc.paydayShellTrust) alloc.paydayShellTrust.extraDebt = alloc.paydayShellTrust.optional
        = alloc.paydayShellTrust.remainder = 'unknown';
      alloc.coverageEstimate = { status: 'estimated', reason };
    }
    // The page reads the shell trust from the advice itself, a copy taken before this gate ran.
    if (result.paydayShellTrust) result.paydayShellTrust.extraDebt = result.paydayShellTrust.optional
      = result.paydayShellTrust.remainder = result.paydayShellTrust.household = 'unknown';
    // Never more optimistic than a measured answer: the seed is at least the normal weekly the
    // plan carries under complete coverage.
    const heldWeekly = typeof lost.budgetHold === 'number' && Number.isFinite(lost.budgetHold)
      ? roundCent(lost.budgetHold / (days / 7)) : null;
    let normal = Number.isFinite(Number(normalWeekly)) ? Number(normalWeekly) : 0;
    const packet = currentPeriodActualsPacket(opts);
    if (packet) {
      // What the same plan answers when the stamp is complete.
      const measured = recommendWeekly(plan, asOf, Object.assign({}, opts, {
        currentPeriodActuals: { ...packet, transactionCoverage: 'complete' },
        horizonDays, viewDays: horizonDays,
      }));
      if (Number.isFinite(Number(measured))) normal = Math.max(normal, Number(measured));
    }
    const seedWeekly = heldWeekly == null ? null : Math.max(heldWeekly, normal);
    if (Array.isArray(result.majorPlans)) {
      const seeded = seedWeekly == null ? null : majorPlans(plan, asOf, Object.assign({}, opts, {
        weeklyVariable: seedWeekly, horizonDays,
      }));
      result.majorPlans = (seeded || result.majorPlans).map(row => ({ ...row,
        ...(seeded ? {} : { verdict: null, funded: null, margin: null, remaining: null,
          fundingMargin: null, remainingIdentity: null, deferred: null, fundingStatus: 'unavailable' }),
        verdictTrust: seeded && row.verdict != null ? 'estimated' : 'unavailable', estimateReason: reason }));
    }
    // The headline weekly figure is a decision figure resting on the same unknown spending. It
    // follows the card-gate path: null, with the reason. The estimate above was seeded from its own
    // complete-stamp normal weekly (computed before this line), never from advice.weekly.
    result.weekly = null;
    result.weeklyReason = reason;
    result.coverageLost = true;
    result.coverageEstimate = { status: 'estimated', reason, seedWeekly };
    return result;
  }

  // A later pay period while today's cash is unconfirmed (#821 6964438984).
  // Its income, bills, Household and Balance After Deductions do not depend on
  // the unknown opening, so they stay published, never more certain than
  // estimated. Decision figures and anything built on the opening are withheld.
  function estimateUnconfirmedOpeningPeriod(period, note) {
    if (!period) return period;
    const estimated = tag => tag === 'unavailable' ? 'unavailable' : 'estimated';
    for (const key of ['incomeTrust', 'periodBillLoadTrust', 'afterBillsTrust', 'balanceAfterDeductionsTrust'])
      period[key] = estimated(period[key]);
    if (period.budgetHold != null) period.budgetHoldTrust = estimated(period.budgetHoldTrust);
    // Each listed line is capped the same way, on a copy so no shared row changes.
    const capRow = row => {
      if (!row || typeof row !== 'object') return row;
      const copy = { ...row };
      for (const key of Object.keys(copy)) if (/Trust$/.test(key) && ['calculated', 'verified'].includes(copy[key])) copy[key] = 'estimated';
      return copy;
    };
    for (const key of ['income', 'bills', 'householdBudget']) if (Array.isArray(period[key])) period[key] = period[key].map(capRow);
    const reason = 'estimate \u2014 ' + note + ' Today\'s cash is not confirmed, so this later period is estimated from its own income, bills and Household budget.';
    period.currentCashUnconfirmed = { status: 'estimated', reason };
    period.extraDebt = { ...(period.extraDebt || {}), allocated: null, status: 'unavailable', reason: note };
    for (const key of ['afterDebtRepayment', 'afterBigPurchases', 'projectedEnding', 'paydaySweep'])
      if (Object.hasOwn(period, key)) period[key] = null;
    if (period.leftover) for (const key of ['afterDebtRepayment', 'afterBigPurchases']) period.leftover[key] = null;
    for (const row of Array.isArray(period.bigPurchases) ? period.bigPurchases : [])
      if (row && Object.hasOwn(row, 'setAsideThisPayday')) row.setAsideThisPayday = null;
    return period;
  }

  function withholdEstimatedPeriod(period, note) {
    if (!period) return period;
    for (const key of ['incomeTotal', 'incomeAdded', 'available', 'periodBillLoad', 'remainingBills',
      'totalBillsThisPeriod', 'afterBills', 'afterRemainingBills', 'budgetHold', 'afterHouseholdBudget',
      'balanceAfterDeductions', 'predictedEndingBalance']) if (Object.hasOwn(period, key)) period[key] = null;
    for (const key of ['incomeTrust', 'periodBillLoadTrust', 'afterBillsTrust', 'budgetHoldTrust',
      'balanceAfterDeductionsTrust']) period[key] = 'unavailable';
    for (const key of ['income', 'bills', 'householdBudget']) if (Array.isArray(period[key])) period[key] = [];
    if (period.budgetProgress && typeof period.budgetProgress === 'object') period.budgetProgress = null;
    delete period.currentCashUnconfirmed;
    period.operatingPlanUnavailable = true;
    period.operatingPlanNote = note;
    return period;
  }

  // An unresolved purchase twin can sit on either side of its category's
  // allowance, so a claim built on Balance After Deductions (the operating-cash
  // explanation, the chain past it and any extra repayment) stays withheld as
  // it was while that coverage was unavailable. Balance After Deductions itself
  // and the Stack keep their existing display.
  function withholdPurchaseTwinClaims(result) {
    const coverage = result?.cardPurchaseCoverage;
    if (!coverage || coverage.status !== 'ready' || coverage.estimateBasis !== CARD_PURCHASE_TWIN_ESTIMATE_BASIS) return result;
    // Completed periods keep their own closes; only the explanation is withheld there, as before.
    for (const view of result.pastPeriodViews || []) if (view && typeof view === 'object') view.operatingCashExplanation = null;
    const views = new Set([result.defaultView, ...(result.defaultView?.calendarPeriods || []),
      ...(result.payPeriodViews || [])]);
    for (const view of views) {
      if (!view || typeof view !== 'object') continue;
      view.operatingCashExplanation = null;
      if (view === result.defaultView || view.role === 'lookback') continue;
      if (view.extraDebt && typeof view.extraDebt === 'object') {
        view.extraDebt = { ...view.extraDebt, allocated: null, status: 'unavailable', reason: coverage.estimateReason };
      }
      for (const key of ['afterDebtRepayment', 'afterBigPurchases', 'projectedEnding', 'paydaySweep']) {
        if (Object.hasOwn(view, key)) view[key] = null;
      }
      if (view.leftover && typeof view.leftover === 'object') {
        for (const key of ['afterDebtRepayment', 'afterBigPurchases']) if (Object.hasOwn(view.leftover, key)) view.leftover[key] = null;
      }
    }
    return result;
  }

  function withholdCurrentOperatingClaims(result, opts, plan) {
    withholdPurchaseTwinClaims(result);
    const cardUnknown = result && result.cardPurchaseCoverage?.status === 'unavailable';
    const scheduledUnknown = !!(opts && opts.scheduledAmounts
      && opts.scheduledAmounts.status === 'unavailable');
    if (!result || !opts || (opts.operatingPlan !== 'unavailable' && !cardUnknown && !scheduledUnknown)) return result;
    const note = opts.operatingPlan === 'unavailable'
      ? opts.operatingPlanNote || 'Current plan unavailable. The dated opening is stale.'
      : cardUnknown ? result.cardPurchaseCoverage.reason
      : opts.scheduledAmounts.reason;
    if (opts.operatingPlan === 'unavailable') result.operatingPlanUnavailable = true;
    if (cardUnknown) result.cardCoverageUnavailable = true;
    result.operatingPlanNote = note;
    result.weekly = null;
    result.currentPeriodAction = {
      ...(cardUnknown && opts.operatingPlan !== 'unavailable' ? result.currentPeriodAction : {}),
      unavailable: true,
      remainingClaim: cardUnknown && opts.operatingPlan !== 'unavailable'
        ? result.currentPeriodAction?.remainingClaim || 'unavailable' : 'unavailable',
      reason: note,
    };
    if (result.paydayAllocation) {
      result.paydayAllocation.extraDebt = {
        allocated: null,
        absorbable: null,
        status: 'unavailable',
        reason: note,
        target: null,
        consequence: null,
      };
      result.paydayAllocation.protectedPath = protectedPathUnavailable(note);
      result.paydayAllocation.spendPermission = null;
      result.paydayAllocation.weeklyCap = null;
    }
    if (result.planSpendPaydayFunding) {
      result.planSpendPaydayFunding = {
        status: 'unavailable', source: 'Forecast.planSpendPaydayFunding',
        reason: note, paydays: [], gap: null,
        costs: cardUnknown ? result.planSpendPaydayFunding.costs || [] : [],
        ...(cardUnknown && Array.isArray(result.planSpendPaydayFunding.unscheduled)
          ? { unscheduled: result.planSpendPaydayFunding.unscheduled } : {}),
      };
    }
    if (result.savingsFunding) {
      // The same current operating/card gate reaches every reprint and alias.
      const packet = result.savingsFunding;
      packet.schedule = result.planSpendPaydayFunding;
      packet.lenses = (packet.lenses || []).map(lens => ({ ...lens, ready: false,
        proposal: null, remaining: null, trust: 'unavailable', fundingTrust: 'unavailable', reason: note,
        items: (lens.items || []).map(item => ({ ...item, contribution: null })) }));
      packet.period = { ...packet.period, status: 'unavailable', proposal: null, availableNow: null, reason: note, actualSaved: null };
      packet.status = 'unavailable';
      packet.timeline = { ...packet.timeline, status: 'unavailable', reason: note,
        daily: [], transfers: [], payPeriods: [], payments: [] };
      packet.rows = packet.rows.map(row => ({ ...row, thisPeriod: null, remainingThisPeriod: null }));
      for (const view of packet.periodViews || []) if (view.packet) {
        view.packet.status = 'unavailable';
        view.packet.period = { ...view.packet.period, status: 'unavailable', proposal: null, reason: note };
        view.packet.rows = view.packet.rows.map(row => ({ ...row, thisPeriod: null, remainingThisPeriod: null }));
      }
    }
    if (result.defaultView) {
      result.defaultView.operatingCashExplanation = null;
      const periods = result.defaultView.calendarPeriods || [];
      for (let i = 0; i < periods.length; i++) {
        if (periods[i]) periods[i].operatingCashExplanation = null;
      }
    }
    // Future timeline rows are not on calendarPeriods. Null the same
    // operating-cash claim on every timeline row, including those.
    const timelineRows = result.payPeriodViews || [];
    for (let i = 0; i < timelineRows.length; i++) {
      if (timelineRows[i]) timelineRows[i].operatingCashExplanation = null;
    }
    const minimums = result.cardMinimumPayments;
    const incomeState = opts.incomeReconciliation;
    if (incomeState?.status === 'unavailable') result.incomeReconciliation = incomeState;
    const openingCash = opts.openingCash?.status === 'unavailable' ? opts.openingCash : null;
    if (openingCash) result.openingCash = openingCash;
    // An unknown opening withholds every walk-derived claim exactly as an
    // unresolved income occurrence does; it reuses that branch with its own state.
    const income = incomeState?.status === 'unavailable' ? incomeState : openingCash;
    if (minimums?.status === 'unavailable' || income?.status === 'unavailable') {
      result.majorPlans = (result.majorPlans || []).map(row => ({ ...row, verdict: null,
        funded: null, margin: null, remaining: null, fundingMargin: null,
        remainingIdentity: null, deferred: null, fundingStatus: 'unavailable' }));
      // Contractual prices and observed balances survive. A period cash
      // remainder cannot assert feasibility while this payment is unresolved.
      const views = new Set([result.defaultView, ...(result.defaultView?.calendarPeriods || []),
        ...(result.payPeriodViews || []), ...(income ? [result.nextPeriodView, ...(result.weekViews || [])] : [])]);
      // An unknown opening alone does not reach a later period's own income,
      // bills and Household (#821 6964438984): that period keeps Balance After
      // Deductions, estimated, and loses only its decision figures. An
      // unresolved income occurrence or card minimum still withholds it.
      const openingOnly = !!openingCash && incomeState?.status !== 'unavailable'
        && minimums?.status !== 'unavailable';
      // Only a period the calendar builder itself released as a later
      // period, and that starts after the engine's as-of day, stays an
      // estimate. A finished or current period is withheld as before, even
      // when it starts after a stale opening.
      const engineAsOf = result.defaultView?.asOf || null;
      for (const view of views) {
        if (!view || view.end < (income?.asOf || minimums?.asOf)) continue;
        if (openingOnly && view.currentCashUnconfirmed && engineAsOf && view.start > engineAsOf) {
          estimateUnconfirmedOpeningPeriod(view, note);
          continue;
        }
        view.available = view.balanceAfterDeductions = view.predictedEndingBalance = null;
        view.balanceAfterDeductionsTrust = 'unavailable';
        view.predictedEndingBalanceIdentity = null;
        view.predictedEndingBalanceTerms = null;
        if (view.leftover) for (const key of ['afterBills', 'afterHouseholdBudget',
          'afterDebtRepayment', 'afterBigPurchases']) view.leftover[key] = null;
        view.extraDebt = { ...(view.extraDebt || {}), allocated: null, status: 'unavailable', reason: note };
        // Backstop: a later period released as a cash-only estimate cannot
        // keep any income-, bill- or Household-derived figure once income or
        // a card minimum is unresolved (afterHouseholdBudget is the withheld
        // Balance After Deductions by another name).
        if (view.currentCashUnconfirmed) withholdEstimatedPeriod(view, note);
      }
      if (minimums?.status === 'unavailable') for (const key of ['sim', 'zero']) {
        if (result[key]) result[key] = publishMinimumCashWalk(result[key], minimums);
      }
      if (result.knowledge) result.knowledge = { ...result.knowledge,
        min: { date: null, balance: null }, ending: null, freeCash: null };
      result.binding = null;
      result.bindingIsReal = result.holds = null;
      result.gap = null;
    }
    if (incomeState?.status === 'unavailable') {
      for (const key of ['sim', 'zero']) if (result[key]) {
        result[key] = publishUnavailableCashWalk(result[key], incomeState, 'incomeReconciliation');
      }
      result.funding = null;
      result.infeasible = null;
      withholdIncomeAllocationClaims(result.paydayAllocation, incomeState);
    }
    if (openingCash) {
      for (const key of ['sim', 'zero']) if (result[key]) {
        result[key] = publishOpeningCashWalk(result[key], openingCash);
      }
      // The next-period and week views project their cash from the walk
      // seed; with an incomplete opening none of those balances is a figure.
      for (const view of [result.nextPeriodView, ...(result.weekViews || [])]) {
        if (!view) continue;
        for (const key of ['currentBalance', 'afterBills', 'afterHouseholdBudget',
          'afterDebtRepayment', 'afterBigPurchases']) if (Object.hasOwn(view, key)) view[key] = null;
      }
      result.funding = null;
      result.infeasible = null;
      withholdOpeningCashAllocationClaims(result.paydayAllocation, openingCash);
    }
    if (scheduledUnknown) {
      // ATLAS-077 (B1): the walk/knowledge withholding the card-minimum
      // and income branches apply above also binds the scheduled-amount
      // state. recommend's sim/zero aliases are raw simulateModel walks
      // that never passed through simulate()'s publication wrapper, so
      // publish them through it here; the knowledge figures and the
      // feasibility verdicts built on those walks (binding, holds, the
      // sized gap) are dependent future claims, not the independently
      // known opening stock.
      for (const key of ['sim', 'zero']) {
        if (result[key]) result[key] = publishScheduledAmountCashWalk(result[key], plan, opts);
      }
      if (result.knowledge) result.knowledge = { ...result.knowledge,
        min: { date: null, balance: null }, ending: null, freeCash: null };
      result.binding = null;
      result.bindingIsReal = result.holds = null;
      result.gap = null;
      // #1724: with an income amount unknown, "infeasible" is a verdict the
      // walk never reached: the record names "protected principal" with no
      // amount, or a shortfall walked as if that income were zero. Publish it
      // as unknown, as #1787 does for the pending twin: no mode, no infeasible
      // record, and the reason. A shortfall measured beside an unknown date
      // or outflow, with income readable, keeps its verdict.
      const incomeUnknown = opts.scheduledAmounts.unknowns?.some(u => u && u.carrier === 'income');
      if (result.mode === 'infeasible' && incomeUnknown) {
        result.mode = null;
        result.infeasible = null;
        result.weeklyReason = note;
      }
    }
    // Re-cap every released later period on the final views, after every
    // decorator has run, so no line added later reads more certain than estimated.
    for (const view of new Set([...(result.defaultView?.calendarPeriods || []), ...(result.payPeriodViews || []),
      result.nextPeriodView, ...(result.weekViews || [])])) {
      if (view && view.currentCashUnconfirmed) estimateUnconfirmedOpeningPeriod(view, note);
    }
    return result;
  }

  // Read-only progress from incumbent calendar rows and coverage. Settlement,
  // classification, funding, deductions and the cash walk remain unchanged.
  function budgetPeriodProgress(plan, asOf, period, opts) {
    opts = opts || {};
    const incomeGate = incomeReconciliationState(plan, asOf);
    const fundingAvailable = incomeGate.status !== 'unavailable';
    const own = (row, key) => !!row && Object.prototype.hasOwnProperty.call(row, key);
    const finite = n => typeof n === 'number' && Number.isFinite(n);
    const trusted = t => t === 'calculated' || t === 'estimated';
    const fieldTrust = (row, key, fallback) => own(row, key)
      ? trusted(row[key]) ? row[key] : 'unavailable' : fallback;
    const stamp = (amount, trust, completeness, reason) => ({ amount, trust, completeness, reason: reason || null });
    const unknown = reason => stamp(null, 'unavailable', 'unavailable', reason);
    const scope = !!(period && savingsDate(asOf) && savingsDate(period.start) && savingsDate(period.end)
      && period.start <= period.end);
    const future = scope && (period.start > asOf || period.projected === true
      || ['next', 'future'].includes(period.timelineRole));
    const past = scope && period.end < asOf;
    const unavailable = !scope || period.operatingPlanUnavailable === true;
    const packet = currentPeriodActualsPacket(opts);
    const coverage = scope && !future && !unavailable
      ? past ? lookbackActualsCoverageState(period.start, period.end, opts)
        : actualsCoverageState(asOf, period.start, opts)
      : { remainingClaim: 'unavailable', reason: future
        ? 'Future actuals are unavailable; projections are not receipts or spending.'
        : 'The selected operating period is unavailable.' };
    const through = scope ? past ? period.end : asOf : null;
    // Existing coverage tolerates absent coverageStart. A complete new
    // aggregate needs bounded evidence; missing transactions are not [].
    const bounded = !!(scope && packet && Array.isArray(packet.transactions)
      && savingsDate(coverage.coverageStart) && savingsDate(coverage.coverageThrough)
      && savingsDate(packet.observationAsOf) && packet.observationAsOf >= through && packet.observationAsOf <= asOf
      && coverage.coverageStart <= period.start && coverage.coverageThrough >= through && coverage.coverageThrough <= asOf);
    const readable = !future && !unavailable && bounded
      && ['precise', 'posted-only'].includes(coverage.remainingClaim);
    const invalidEvidence = readable && packet.transactions.some(tx => tx
      && (!savingsDate(tx.date) || tx.date >= period.start && tx.date <= through && !finite(tx.amount)));
    const complete = readable && !invalidEvidence && coverage.remainingClaim === 'precise';
    const actualReason = future || unavailable ? coverage.reason
      : !bounded ? 'Bounded transaction evidence for this exact period is unavailable.'
        : invalidEvidence ? 'Transaction dates or amounts are not established.' : coverage.reason;
    const originalPlan = (rows, amountOf, trustOf) => {
      if (unavailable || !Array.isArray(rows)) return unknown('Original planned amounts are unavailable.');
      // A later period published while today's cash is unconfirmed is never
      // more certain than estimated (#821 6964438984).
      let amount = 0, trust = period && period.currentCashUnconfirmed ? 'estimated' : 'calculated';
      for (const row of rows) {
        const value = amountOf(row), rowTrust = trustOf(row);
        if (!finite(value) || value < 0 || !trusted(rowTrust)) return unknown('An original planned amount or its trust is unavailable.');
        amount = roundCent(amount + value);
        if (!finite(amount)) return unknown();
        if (rowTrust === 'estimated') trust = 'estimated';
      }
      return stamp(amount, trust, 'complete');
    };
    // Explicit planned:null is unknown. Only absent legacy planned follows
    // the incumbent amount fallback. Neither null nor strings become zero.
    const plannedAmount = row => own(row, 'planned') ? row.planned : row && row.amount;
    const plannedTrust = row => fieldTrust(row, 'plannedTrust',
      row && ['unknown', 'unavailable'].includes(row.confidence) ? 'unavailable'
        : row && row.confidence === 'confirmed' ? 'calculated' : 'estimated');
    const settledActual = (rows, direction) => {
      if (!readable || invalidEvidence || !Array.isArray(rows)) return unknown(actualReason || 'Actual evidence unavailable.');
      let amount = 0, missing = 0, known = 0, trust = 'calculated';
      const evidence = [];
      // The minimum contract owns posting, purpose, identity and cycle proof.
      // Its cash sent is distinct from the requirement and issuer satisfaction.
      // Historical progress cannot acquire a payment posted after its boundary.
      const minimums = direction === 'bills' ? cardMinimumState(plan, through, opts) : null;
      const countedMinimums = new Set();
      for (const row of rows) {
        if (!row || !savingsDate(row.date) || row.needsDate
          || row.date < period.start || row.date > period.end) { missing++; continue; }
        const obligation = direction === 'bills' && row.kind === 'obligation'
          ? (plan?.obligations || []).find(item => item?.id === row.id && item.effect === 'payment') : null;
        const scheduledDate = obligation && statementOccurrenceIdentity(plan, row.id, row.scheduledDate || row.date);
        const sends = scheduledDate ? minimums.payments.filter(item => item.id === row.id
          && item.scheduledDate === scheduledDate && item.date === row.date) : [];
        const nativeMinimum = sends.length || obligation && (row.cashPaymentStatus === 'sent'
          || obligation.sentPayments != null && (!Array.isArray(obligation.sentPayments)
            || obligation.sentPayments.some(item => item?.scheduledDate === scheduledDate)));
        if (nativeMinimum) {
          const key = row.id + '@' + scheduledDate;
          // Never add legacy actual as well, reuse a bank debit, or turn an
          // invalid/pending allocation into its scheduled minimum amount.
          if (!sends.length || countedMinimums.has(key)
            || row.notReliedUpon === true || row.settlement === 'not-relied-upon'
            || sends.some(item => item.householdPaymentEvidence === 'conflict')) { missing++; continue; }
          countedMinimums.add(key);
          const actual = roundCent(sends.reduce((sum, item) => sum + item.cashPaid, 0));
          amount = roundCent(amount + actual); known++;
          const unresolvedOwnerRecords = Array.isArray(obligation.sentPayments)
            && obligation.sentPayments.filter(item => item?.scheduledDate === scheduledDate
              && item.intent !== 'purchase-backfill').length > sends.length;
          const confirmation = !unresolvedOwnerRecords && sends.every(item => item.issuerMinimumStatus === 'satisfied'
            && item.cashInclusionStatus === 'included');
          if (!confirmation) missing++;
          evidence.push({ id: row.id, date: row.date, scheduledDate, actual,
            kind: 'minimum-cash-sent', cashSentDates: Array.from(new Set(sends.map(item => item.cashSentOn))).sort(),
            issuerMinimumStatus: sends.every(item => item.issuerMinimumStatus === 'satisfied') ? 'satisfied' : 'unconfirmed',
            cashInclusionStatus: sends.every(item => item.cashInclusionStatus === 'included') ? 'included' : 'unconfirmed' });
          continue;
        }
        const contradiction = ['unverified', 'pending', 'unknown', 'unavailable', 'not-relied-upon', 'relied-upon'].includes(row.settlement)
          || row.notReliedUpon === true || ['unresolved', 'pending', 'unknown'].includes(row.status);
        const settled = direction === 'income' ? row.status === 'received' : rowIsSettledBill(row);
        const rowTrust = fieldTrust(row, 'actualTrust', 'calculated');
        // A bill's date is its scheduled occurrence, not its payment date.
        // Native represented settlement can confirm an early payment while
        // that occurrence remains inside the current selected period.
        const observed = !contradiction && settled && (direction === 'bills' || row.date <= through)
          && finite(row.actual) && trusted(rowTrust);
        if (observed) {
          // Reuse incumbent receipt semantics: raw credits and normalized
          // benefit/Other Income actuals have different provider signs.
          // The numeric actual guard above forbids its planned fallback.
          const actual = direction === 'income' ? incomeReceivedAmount(row) : row.actual;
          amount = roundCent(amount + actual); known++;
          if (rowTrust === 'estimated') trust = 'estimated';
          evidence.push({ id: row.id || null, date: row.date, actual,
            settlement: row.settlement, status: row.status });
        } else if (!contradiction && row.date > through && !settled) {
          known++; // no actual receipt/payment after the observation boundary
        } else missing++;
      }
      if (!finite(amount)) return unknown();
      return { ...stamp(!known && missing ? null : amount, !known && missing ? 'unavailable' : trust,
        complete && !missing ? 'complete' : 'partial',
        missing ? 'Some occurrence settlement amounts are not confirmed.' : actualReason), evidence };
    };
    const income = { planned: originalPlan(period && period.income, plannedAmount, plannedTrust),
      actual: settledActual(period && period.income, 'income'), semantics: 'confirmed received / original scheduled plan' };
    // Forecast withholds the period bill load (null) when a bill due in the period
    // has no known amount, including after the period closes. An empty row list
    // then must not read as a complete $0 original plan.
    const billLoadWithheld = !!period && Object.hasOwn(period, 'periodBillLoad') && period.periodBillLoad == null;
    // Preserve the counting basis of legacy saved closes.
    const countedBills = period && Array.isArray(period.bills) ? period.bills.filter(row => !isCarriedBillRow(row)) : period && period.bills;
    const bills = { planned: billLoadWithheld
        ? unknown('A bill due in this period has no known amount.')
        : originalPlan(countedBills, plannedAmount, plannedTrust),
      actual: settledActual(countedBills, 'bills'),
      semantics: 'Recorded settlements and minimum money sent toward bills scheduled in this period / original scheduled plan. Money sent is separate from lender minimum confirmation and inclusion in the cash opening.' };
    const categories = period && period.householdBudget;
    const cycle = period && period.spendingCycle;
    const householdScope = scope && cycle && cycle.start === period.start && cycle.end === period.end;
    const plannedCategories = Array.isArray(categories) ? categories.filter(row => row && !row.informational
      && ((!row.otherSpending && !row.needsConfirmation) || (row.otherSpending && row.withheldReason)
        || (row.otherSpending
        && savingsDate(row.targetEffectiveFrom) && period.start >= row.targetEffectiveFrom && finite(row.planned)))) : null;
    // Historical category rows are regenerated from today's authored targets.
    // Their date scope establishes spending, not an original-plan snapshot.
    // No dated historical category-plan publication currently exists.
    const householdPlan = past ? unknown('The original household plan for this completed period has no dated snapshot. Native target figures use current configuration, not confirmed historical plans.')
      : householdScope ? originalPlan(plannedCategories, row => row.planned,
      row => fieldTrust(row, 'plannedTrust', fieldTrust(row, 'trust', row.confidence === 'estimated' ? 'estimated' : 'calculated')))
      : unknown('The household spending cycle does not establish this exact period.');
    let householdActual = unknown(actualReason || 'Household observations are unavailable.');
    if (readable && !invalidEvidence && householdScope && Array.isArray(categories)) {
      let amount = 0, missing = false, pending = false, trust = 'calculated';
      const evidence = [];
      for (const row of categories.filter(row => row && !row.informational)) {
        const rowTrust = fieldTrust(row, 'trust', 'calculated');
        if (!finite(row.spent) || !trusted(rowTrust)) { missing = true; continue; }
        amount = roundCent(amount + row.spent);
        const recon = Array.isArray(row.recon) ? row.recon : [];
        pending ||= recon.some(tx => tx.pending === true
          && (tx.pendingPostedDuplicate !== true || tx.pendingAmountEstimated === true));
        if (rowTrust === 'estimated') trust = 'estimated';
        evidence.push({ id: row.id, spent: row.spent, otherSpending: row.otherSpending === true, recon });
      }
      if (!finite(amount)) missing = true;
      householdActual = { ...stamp(missing ? null : amount, missing ? 'unavailable' : pending ? 'estimated' : trust,
        missing ? 'unavailable' : complete ? 'complete' : 'partial',
        missing ? 'A category observation or its trust is unavailable.' : actualReason), includesPending: pending, evidence };
    }
    let householdDelta = { ...unknown('Complete original plan and incurred spending are needed for the combined difference.'),
      magnitude: null, direction: null };
    const plannedCents = savingsCents(householdPlan.amount), actualCents = savingsCents(householdActual.amount, true);
    if ([householdPlan, householdActual].every(field => field.completeness === 'complete' && trusted(field.trust))
        && plannedCents != null && actualCents != null && Number.isSafeInteger(plannedCents - actualCents)) {
      const difference = plannedCents - actualCents;
      householdDelta = { ...stamp(difference === 0 ? 0 : difference / 100,
        householdPlan.trust === 'estimated' || householdActual.trust === 'estimated' ? 'estimated' : 'calculated', 'complete'),
        magnitude: Math.abs(difference) / 100, direction: difference < 0 ? 'over' : 'left' };
    }
    const household = { planned: householdPlan, actual: householdActual, delta: householdDelta,
      semantics: 'incurred category and Other spending / original category plan; observed pending is included' };
    // No incumbent records attributable contributions made in a period.
    // Balances, assignment revisions, cost payments and proposals cannot fill
    // that gap. Preserve names/proposals while fulfillment stays unknown.
    const funding = period && period.plannedCostFunding;
    // Only a complete, attributed minimum-now schedule supplies a requirement.
    // It is the current Forecast plan, never a reconstructed original payday
    // snapshot or proof that the projected contribution actually happened.
    const requiredKnown = fundingAvailable && scope && !unavailable && period.start >= asOf
      && funding && funding.source === 'Forecast.planSpendPaydayFunding'
      && funding.basis === 'selected-Budget-period' && funding.asOf === asOf
      && funding.start === period.start && funding.end === period.end
      && trusted(funding.trust) && funding.minimumRequiredAttribution === 'complete'
      && finite(funding.minimumRequiredContribution) && funding.minimumRequiredContribution >= 0
      && funding.minimumRequiredContribution === funding.contribution
      && Array.isArray(funding.items) && funding.items.every(row => row && row.id
        && finite(row.minimumRequiredContribution) && row.minimumRequiredContribution >= 0);
    const requiredUnknown = () => unknown(!fundingAvailable ? incomeGate.reason : period && period.start < asOf
      ? 'No original payday contribution snapshot exists for this period.'
      : 'A complete attributed period contribution requirement is unavailable.');
    const roster = [...(Array.isArray(funding && funding.items) ? funding.items : []),
      ...(Array.isArray(funding && funding.unscheduled) ? funding.unscheduled : []), ...fundingSequence(plan, asOf, opts)];
    const seen = new Set();
    const goals = roster.filter(row => row && row.id && !seen.has(row.id) && seen.add(row.id)).map(row => ({
      id: row.id, label: typeof row.label === 'string' && row.label.trim() && row.label !== row.id ? row.label : null,
      required: requiredKnown && Array.isArray(funding.items) && funding.items.includes(row)
        && finite(row.minimumRequiredContribution) && row.minimumRequiredContribution >= 0
          ? { ...stamp(row.minimumRequiredContribution, funding.trust, 'complete'), basis: 'current-Forecast-minimum-now' }
          : requiredUnknown(),
      fulfilled: unknown(future ? 'Future contributions are not confirmed actuals.' : 'Attributable contributions for this period have not been established.'),
      remaining: unknown('Required and fulfilled period contributions are not established.'),
      status: 'not-confirmed', reason: 'Account cash, saved balances and assignments do not establish period contributions.',
      proposal: fundingAvailable && funding && funding.basis === 'selected-Budget-period' && funding.asOf === asOf
        && funding.start === period.start && funding.end === period.end
        && ['ready', 'funding-gap'].includes(funding.status) && trusted(funding.trust)
        && Array.isArray(funding.items) && funding.items.includes(row) && finite(row.contribution)
          ? stamp(row.contribution, funding.trust, 'proposal') : unknown(!fundingAvailable ? incomeGate.reason : 'Period proposal unavailable.'),
      evidenceRef: { kind: 'selected-period-funding', id: row.id },
    }));
    return { source: 'Forecast.budgetPeriodProgress', asOf, start: scope ? period.start : null,
      end: scope ? period.end : null, currency: 'CAD', role: future ? 'future' : past ? 'past' : 'current',
      coverage: { ...coverage, complete, includesPending: householdActual.includesPending === true },
      income, bills, household,
      savings: { planned: requiredKnown
          ? { ...stamp(funding.minimumRequiredContribution, funding.trust, 'complete'), basis: 'current-Forecast-minimum-now' }
          : requiredUnknown(),
        actual: unknown('Attributable period contributions have not been established.'), goals,
        semantics: 'current Forecast minimum-now requirement / unconfirmed period contribution; not an original payday snapshot' },
      billsCarryover: unknown('Bills-only carryover for this period is not established.') };
  }

  // Display provenance only. Schedule confidence still describes the plan;
  // an exact posted receipt can supply the displayed movement independently.
  // Never change settlement, observedActual, bill loads, or cash omission here.
  function budgetBillHasPostedActual(row, asOf, opts) {
    return budgetBillPostedLink(row, asOf, opts) !== null;
  }
  // The posted link behind budgetBillHasPostedActual, or null when there is none. verified: at least one of the
  // occurrence's own linked posted rows carries Grok Bot's "bill verified" marker (billVerifiedNote, stamped by the
  // observer on posted rows only). A row also linked to another occurrence fails the link above, so its marker never
  // verifies this one (one note, one occurrence). Rule 17: the marker is read, never matched or inferred.
  function budgetBillPostedLink(row, asOf, opts) {
    const packet = currentPeriodActualsPacket(opts);
    // Legacy availability selectors accept absent/unrecognized coverage.
    // Exact actual display needs an explicit complete stamp, without changing
    // those incumbent selectors or their financial decisions.
    const complete = coverage => coverage === 'complete' || !!(coverage
      && typeof coverage === 'object' && coverage.complete === true
      && coverage.truncated !== true && (coverage.status == null || coverage.status === 'complete'));
    if (!row || row.status !== 'PAID' || row.settlement !== 'represented'
      || typeof row.actual !== 'number' || !isFinite(row.actual)
      || typeof row.movement !== 'number' || !isFinite(row.movement)
      || Math.abs(roundCent(row.movement)) !== Math.abs(roundCent(row.actual))
      || !packet || packet.schema !== 'atlas-current-period-actuals/v1'
      || packet.observationAsOf !== asOf || !savingsDate(packet.coverageStart)
      || !savingsDate(packet.coverageThrough) || packet.coverageThrough < asOf
      || transactionCoverageStatus(packet) !== 'complete' || !complete(packet.transactionCoverage)
      || pendingCoverageStatus(packet) !== 'complete' || !complete(packet.pendingCoverage)
      || (Array.isArray(packet.currencyUnconfirmed) && packet.currencyUnconfirmed.length)
      || !Array.isArray(packet.representedActuals) || !Array.isArray(packet.transactions)) return null;
    const links = item => {
      if (item.transactionIds != null && !Array.isArray(item.transactionIds)) return null;
      const ids = item.transactionIds ? item.transactionIds.slice() : [];
      if (item.transactionId != null) {
        if (item.transactionIds && !ids.includes(item.transactionId)) return null;
        ids.push(item.transactionId);
      }
      return ids.length && ids.every(id => typeof id === 'string' && id)
        ? [...new Set(ids)].sort() : null;
    };
    const matches = packet.representedActuals.filter(item => item
      && item.id === row.id && item.date === row.date);
    if (!matches.length) return null;
    const claim = matches[0], ids = links(claim);
    const signature = item => JSON.stringify([links(item), item.actual, item.postedOn]);
    if (!ids || typeof claim.actual !== 'number' || !isFinite(claim.actual)
      || roundCent(claim.actual) !== roundCent(row.actual)
      || !savingsDate(claim.postedOn) || claim.postedOn > asOf
      || matches.some(item => signature(item) !== signature(claim))
      || packet.representedActuals.some(item => item
        && (item.id !== row.id || item.date !== row.date)
        && [item.transactionId, ...(Array.isArray(item.transactionIds) ? item.transactionIds : [])]
          .some(id => ids.includes(id)))) return null;
    let totalCents = 0, account = null, lastPosted = null, verified = false;
    for (const id of ids) {
      const found = packet.transactions.filter(tx => tx && tx.id === id);
      const project = tx => {
        const txAccount = tx.atlasAccountId || tx.account;
        if (!savingsDate(tx.date) || tx.date > asOf || tx.date < packet.coverageStart
          || tx.date > packet.coverageThrough || tx.pending !== false
          || typeof tx.amount !== 'number' || !isFinite(tx.amount)
          || typeof tx.currency !== 'string' || tx.currency.trim().toLowerCase() !== 'cad'
          || tx.coverageCurrencyConflict === true
          || typeof txAccount !== 'string' || !txAccount || tx.accountRole === 'unmapped'
          || (tx.atlasAccountId && tx.account && tx.atlasAccountId !== tx.account)
          || tx.pendingPostedDuplicate || tx.pendingPostedAmbiguous || tx.contradictoryEvidence) return null;
        return { date: tx.date, amount: tx.amount, account: txAccount };
      };
      const projected = found.map(project);
      if (!projected.length || projected.some(tx => !tx)
        || projected.some(tx => JSON.stringify(tx) !== JSON.stringify(projected[0]))) return null;
      const tx = projected[0];
      if (account && account !== tx.account) return null;
      if (found.some(row => row.billVerifiedNote === true)) verified = true;
      account = tx.account;
      totalCents += Math.round(tx.amount * 100);
      if (!lastPosted || tx.date > lastPosted) lastPosted = tx.date;
    }
    // tied: every entry of the occurrence carries the bill-paid tie (observer billPaidTie; ordinaryBillPaidTie).
    return lastPosted === claim.postedOn
      && Math.abs(totalCents) === Math.abs(Math.round(row.actual * 100))
      ? { verified, tied: matches.every(item => item.paidTie === true) } : null;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Per-pay-period bank check (the last 1.0 item; owner: Dale, #821 6888496919 and 6888727089; design: #1151 comment
  // 6893697862). One owner: Forecast. It compares what the two chequing accounts (A + B, so a move between them nets to
  // nothing) did over the period with exactly what Forecast already counted, and publishes the gap as one figure:
  //   gap (the "unexplained" amount) = (closing - opening) - (counted in - counted out); published as `gap`
  // Negative means the bank has less than the count explains. It is not built from Balance After Deductions. It reads
  // the rows Forecast already published and the posted transactions of the same observation; it never re-classifies a
  // transaction ("counted" is membership in a consumed row, never a new sort), never de-duplicates, never pairs a gap with
  // a cause, and never walks today's balance backward. Opening: the balance the previous close SAVED (periodBankBalances);
  // no per-row cut is saved, so postings dated on the opening day are not counted and are reported as a memo, and a result
  // that has any is estimated ("covers the next day onward"): that is the only reason a result reads estimated, besides the
  // cap below. Closing: today's observation (observedCash), dated today. What Atlas counted is posted rows only, never
  // pending, and split parents are skipped on the bank side as everywhere else. Any evidence that is missing or does not match
  // (no or unavailable opening, an opening older than the period or from a provisional or unstated close, a missing, null,
  // differently dated or not-today closing balance, a transaction collection or pending coverage that is not complete, an
  // unconfirmed posted state or currency, a posted row dated after the closing date, a card minimum payment sent from A or B
  // in the window (counted by Forecast, but no bank row can be tied to it by identity yet), a counted amount that is not
  // proven, a past period) publishes Unavailable with a reason and no figure. A card payment counts only when the card
  // ledger accepted it, and so does the cash returned by an accepted explicit payment reversal; a reversal under the aggregate
  // pay-period rule that returned cash to A or B withholds the check (its payment's final verdict is decided later).
  // The balance assumption (a provider chequing balance equals the previous balance plus the posted rows of the same
  // fetch, and is not reduced by pending holds) is checked privately on real data first (step 0). Until that is recorded,
  // the published tag is capped at estimated; `trustBeforeAssumption` carries what the design's table would give.
  const BANK_CHECK_BALANCE_ASSUMPTION_PROVEN = false;
  const BANK_CHECK_ACCOUNTS = ['chequing-a', 'chequing-b'];
  const BANK_CHECK_LABELS = { 'chequing-a': 'Bills', 'chequing-b': 'Weekly spending' };
  const BANK_CHECK_REASONS = {
    'no-opening': 'No opening balance was saved for this pay period',
    'opening-unavailable': 'The opening balance saved for this pay period was unavailable',
    'closing-unavailable': 'A chequing balance is missing or not dated today',
    'closing-dates-differ': 'The two chequing balances have different dates',
    'coverage-incomplete': 'Posted transactions are not fully covered for this window',
    'currency-unconfirmed': 'A chequing transaction is not confirmed as CAD',
    'plan-unavailable': 'The operating plan is unavailable',
    'closing-not-today': 'The chequing balances are not dated today',
    'transactions-incomplete': 'Not every transaction in this window could be read',
    'opening-older': 'The saved opening balance is older than this pay period',
    'opening-provisional': 'The saved opening balance came from a provisional close',
    'counted-unproven': 'A counted amount is not proven by a posted transaction',
    'not-saved-at-close': 'Not saved when this period closed',
    'postings-after-closing': 'A posted chequing transaction is dated after the closing balance date',
    'card-reversal-unlinked': 'A card payment reversal under the aggregate pay-period rule returned cash to a chequing account and is not tied to its payment',
    'minimum-payment-unlinked': 'A card minimum payment sent from a chequing account is counted but not tied to one bank transaction',
  };
  function bankCheckUnavailable(code, extra) {
    return { status: 'unavailable', trust: 'unavailable', trustBeforeAssumption: 'unavailable', gap: null,
      reasonCode: code, reason: BANK_CHECK_REASONS[code] || code, ...(extra || {}) };
  }
  function periodBankCheck(plan, asOf, view, opts, history, priorView) {
    if (!view || view.timelineRole !== 'current') return null;
    const cents = value => Math.round(Number(value) * 100);
    const money = value => value / 100;
    if (view.operatingPlanUnavailable === true) return bankCheckUnavailable('plan-unavailable');
    // ---- the opening: the balance the previous close saved
    const prevEnd = addDays(view.start, -1);
    const closing = capturedHistoryRecords(history).filter(record => record.content.kind === 'closing'
      && record.content.period.end === prevEnd)
      .sort((a, b) => String(a.capturedAt).localeCompare(String(b.capturedAt)))[0];
    const block = closing && closing.content.periodBankBalances;
    if (!block || typeof block !== 'object') return bankCheckUnavailable('no-opening');
    if (block.status !== 'saved' || !Array.isArray(block.accounts) || block.accounts.length !== 2) {
      return bankCheckUnavailable('opening-unavailable', { openingReason: typeof block.reason === 'string' ? block.reason : null });
    }
    const open = BANK_CHECK_ACCOUNTS.map(id => block.accounts.find(row => row && row.id === id));
    const D0 = open[0] && open[0].evidenceDate;
    if (open.some(row => !row || !Number.isFinite(row.balance) || row.evidenceDate !== D0)
      || !/^\d{4}-\d{2}-\d{2}$/.test(String(D0))) return bankCheckUnavailable('opening-unavailable');
    // ---- the closing: today's observation, both accounts, one date
    const observed = opts && opts.observedCash;
    const obsRows = BANK_CHECK_ACCOUNTS.map(id => ((observed && observed.accounts) || []).find(row => row && row.id === id));
    if (!observed || observed.complete !== true || obsRows.some(row => !row || row.value == null || row.value === '' || typeof row.value === 'boolean' || !Number.isFinite(Number(row.value)) || !row.evidenceDate)) {
      return bankCheckUnavailable('closing-unavailable', { accounts: BANK_CHECK_ACCOUNTS.filter((id, i) => !obsRows[i])
        .map(id => BANK_CHECK_LABELS[id]) });
    }
    if (obsRows[0].evidenceDate !== obsRows[1].evidenceDate) return bankCheckUnavailable('closing-dates-differ');
    const D1 = obsRows[0].evidenceDate;
    if (D1 < D0) return bankCheckUnavailable('closing-unavailable');
    // The comparison is of today's balances: a closing dated any other day is not today's observation.
    if (D1 !== asOf) return bankCheckUnavailable('closing-not-today');
    // Evidence that is missing or does not match reads Unavailable, never estimated (the owner's grok conditions, #1151 thread):
    // an opening dated before this period began, or from a close that was provisional, cannot anchor the comparison.
    if (D0 < addDays(view.start, -1)) return bankCheckUnavailable('opening-older');
    if (closing.content.closingState === 'provisional') return bankCheckUnavailable('opening-provisional');
    if (closing.content.closingState !== 'complete-at-capture') return bankCheckUnavailable('opening-unavailable');
    // ---- posted coverage and currency across the whole window (A and B)
    const packet = currentPeriodActualsPacket(opts);
    const txs = packet && Array.isArray(packet.transactions) ? packet.transactions : null;
    const win = packet && packet.transactionWindow;
    if (!txs || !win || win.complete !== true || win.hasMore !== false || win.truncated === true
      || !packet.coverageStart || !packet.coverageThrough || packet.coverageStart > D0 || packet.coverageThrough < D1
      || pendingCoverageStatus(packet) !== 'complete') return bankCheckUnavailable('coverage-incomplete');
    // A chequing transaction the observer could not read is dropped from the packet and stamps the collection incomplete: a
    // check over the rows that survived would be a guess.
    if (packet.transactionCoverage !== 'complete') return bankCheckUnavailable('transactions-incomplete');
    const chequing = tx => tx && tx.accountRole === 'household-cash' && BANK_CHECK_ACCOUNTS.includes(tx.atlasAccountId || tx.account);
    const accountOf = tx => tx.atlasAccountId || tx.account;
    const pendingTx = tx => tx.pending === true && tx.pendingPostedDuplicate !== true;
    const posted = txs.filter(tx => chequing(tx) && tx.pending !== true && !skipSplitParent(tx, packet));
    if (posted.some(tx => tx.currency !== 'cad' || tx.coverageCurrencyConflict === true)
      || (Array.isArray(packet.currencyUnconfirmed) && packet.currencyUnconfirmed.length)) return bankCheckUnavailable('currency-unconfirmed');
    if (posted.some(tx => !Number.isFinite(Number(tx.amount)) || tx.savingsPostingEvidence !== 'posted')) return bankCheckUnavailable('coverage-incomplete');
    // A posted row dated after the closing balance's date is outside the window the balance describes: contradictory evidence.
    if (posted.some(tx => tx.date > D1)) return bankCheckUnavailable('postings-after-closing');
    // A card minimum payment sent from A or B inside the window is counted by Forecast's own consumers (Budget actuals), but
    // its evidence names a hashed provider id and no packet row can be tied to it by identity, so the bank row cannot be
    // proved counted. Identity link is a later change; until then the check is withheld rather than guessed.
    const minimumsSent = cardMinimumState(plan, asOf, opts);
    if ((minimumsSent.payments || []).some(item => item.cashSentOn > D0
      && BANK_CHECK_ACCOUNTS.includes(((plan && plan.obligations || []).find(row => row && row.id === item.id) || {}).payingAccount))) {
      return bankCheckUnavailable('minimum-payment-unlinked');
    }
    // ---- the edge day: the saved balance is dated D0 and does not say which of D0's postings it already held (no cut was
    // saved), so rows dated D0 are neither counted nor guessed at: they are reported as a memo, and the check covers D0+1 onward.
    const edgeDayRows = posted.filter(tx => tx.date === D0);
    // ---- the window: every posted A/B row after the edge day; its bank effect is minus the provider's debit-positive amount
    const rows = posted.filter(tx => tx.date > D0);
    const byId = new Map(rows.map(tx => [String(tx.id), tx]));
    const effect = tx => -cents(tx.amount);
    // ---- the counted lines: Forecast's own consumption records, read from the published rows
    const lines = [];
    const linked = (kind, label, ids, cents_, date, extra) => lines.push({ kind, label: label || null, ids: ids.map(String), effect: cents_, date: date || null, ...(extra || {}) });
    const periodRows = [view, priorView].filter(Boolean);
    const representedFor = (id, date) => ((packet && packet.representedActuals) || [])
      .filter(item => item && item.id === id && (item.date == null || item.date === date));
    const idsOf = item => [].concat(item.transactionIds || item.transactionId || []).filter(x => x != null);
    let estimatedLine = false;
    for (const period of periodRows) {
      for (const row of period.income || []) {
        const received = incomeReceivedAmount(row);
        if (received == null) continue;
        const ids = String(row.id || '').startsWith('other-income:')
          ? (row.recon || []).filter(item => item && item.id != null).map(item => item.id)
          : representedFor(row.id, row.date).flatMap(idsOf);
        if (!ids.length) continue;
        if (!ids.some(id => byId.has(String(id)))) continue; // its posting is outside the window (inside the opening)
        linked('income', row.label, ids, cents(received), row.date);
        if (row.confidence !== 'confirmed' && row.actualTrust === 'estimated') estimatedLine = true;
      }
      for (const row of period.bills || []) {
        if (rowIsSettledBill(row)) {
          // A bill settled on schedule trust names no posted transaction, so the ids below are empty and it is not counted
          // (what Atlas counts is posted rows only).
          const ids = representedFor(row.id, row.date).flatMap(idsOf);
          if (!ids.length || !ids.some(id => byId.has(String(id))) || !Number.isFinite(row.actual)) continue;
          linked('bill', row.label, ids, -cents(row.actual), row.date);
        }
      }
      for (const row of period.householdBudget || []) for (const item of row.recon || []) {
        if (!item || item.pending === true || !BANK_CHECK_ACCOUNTS.includes(item.account) || item.id == null) continue;
        if (!byId.has(String(item.id))) continue;
        linked('household', row.label, [item.id], -cents(item.amount), item.date);
      }
    }
    // card payments the card ledger accepted from A or B, savings-item charges on A or B, and proven A<->B pairs
    const recon = (() => { try { return reconcileCardPurchases(txs, { plan, asOf, packet, debts: opts && opts.debts, paymentDiagnostics: true }); } catch (_) { return null; } })();
    const acceptedCash = recon && recon.acceptedCashRefs ? recon.acceptedCashRefs : new Set();
    // An aggregate-period payment reversal is not accepted by the card ledger's final verdict on its payment, so the cash it
    // returned to A or B cannot be counted or left uncounted without a guess: the check is withheld.
    if (recon && recon.aggregateReversalCashRefs && rows.some(tx => tx.coverageRef && recon.aggregateReversalCashRefs.has(tx.coverageRef))) return bankCheckUnavailable('card-reversal-unlinked');
    const internal = householdInternalMovementIndex(opts).byTxId;
    for (const tx of rows) {
      if (tx.coverageRef && acceptedCash.has(tx.coverageRef)) linked('card-payment', null, [tx.id], effect(tx), tx.date);
      if (savingsItemMember(tx, plan, opts)) linked('savings-item', null, [tx.id], effect(tx), tx.date);
      if (internal.has(tx.id)) linked('moved-between-accounts', null, [tx.id], effect(tx), tx.date);
    }
    // ---- the figure, in whole cents
    const openingCents = open.reduce((sum, row) => sum + cents(row.balance), 0);
    const closingCents = obsRows.reduce((sum, row) => sum + cents(row.value), 0);
    const countedNet = lines.reduce((sum, line) => sum + line.effect, 0);
    const countedIn = lines.filter(line => line.effect > 0).reduce((sum, line) => sum + line.effect, 0);
    const countedOut = lines.filter(line => line.effect < 0).reduce((sum, line) => sum - line.effect, 0);
    const unexplained = (closingCents - openingCents) - countedNet;
    // ---- the four lists (set differences on the links Forecast already holds; never a guess about the cause)
    const countOf = new Map();
    for (const line of lines) for (const id of line.ids) countOf.set(id, (countOf.get(id) || 0) + 1);
    const listA = rows.filter(tx => !countOf.has(String(tx.id)));
    const listB = lines.filter(line => line.noTransaction === true || line.ids.length === 0);
    const listC = [];
    for (const [id, times] of countOf) if (times > 1 && byId.has(id)) listC.push({ id, times, tx: byId.get(id) });
    const sumA = listA.reduce((sum, tx) => sum + effect(tx), 0);
    const sumB = listB.reduce((sum, line) => sum + line.effect, 0);
    const sumC = listC.reduce((sum, item) => sum + (item.times - 1) * effect(item.tx), 0);
    const sumD = unexplained - sumA + sumB + sumC;
    const pending = txs.filter(tx => chequing(tx) && pendingTx(tx));
    // ---- the tag (the design's section 5)
    if (estimatedLine) return bankCheckUnavailable('counted-unproven');
    let trustBefore = 'calculated', estimatedReason = null;
    // Estimated is used only for the opening-day gap (below); the published tag is also capped at estimated until the balance
    // assumption is proved, a separate later change.
    if (edgeDayRows.length) { trustBefore = 'estimated'; estimatedReason = 'Covers ' + addDays(D0, 1) + ' onward; ' + edgeDayRows.length + ' posting' + (edgeDayRows.length === 1 ? '' : 's') + ' dated ' + D0 + ' not counted'; }
    const trust = trustBefore === 'calculated' && !BANK_CHECK_BALANCE_ASSUMPTION_PROVEN ? 'estimated' : trustBefore;
    const rowOut = tx => ({ id: tx.id, date: tx.date, account: accountOf(tx), amount: tx.amount });
    return {
      status: trust, trust, trustBeforeAssumption: trustBefore,
      ...(trust === 'estimated' ? { reason: estimatedReason || 'The bank balance assumption is not yet proved' } : {}),
      gap: money(unexplained),
      opening: { date: D0, balance: money(openingCents) },
      covers: { from: addDays(D0, 1), through: D1 },
      edgeDay: { date: D0, count: edgeDayRows.length, total: money(edgeDayRows.reduce((sum, tx) => sum + effect(tx), 0)) },
      closing: { date: D1, balance: money(closingCents) },
      countedIn: money(countedIn), countedOut: money(countedOut), expected: money(openingCents + countedNet),
      lists: { atTheBankNotCounted: listA.map(rowOut), countedNoBankTransaction: listB.map(line => ({ kind: line.kind, label: line.label, date: line.date, amount: money(line.effect) })),
        countedMoreThanOnce: listC.map(item => ({ id: item.id, times: item.times, tx: rowOut(item.tx) })), notInAnyTransaction: money(sumD) },
      identity: { a: money(sumA), b: money(sumB), c: money(sumC), d: money(sumD), closes: sumA - sumB - sumC + sumD === unexplained },
      memo: { pendingNotAtTheBank: money(pending.reduce((sum, tx) => sum + effect(tx), 0)), pendingCount: pending.length },
    };
  }
  function publishBudgetPeriodBankCheck(plan, asOf, views, opts, history) {
    const list = (views || []).filter(Boolean);
    for (const view of list) {
      if (view.timelineRole === 'current') {
        const prior = list.filter(v => v.timelineRole === 'past' && v.end === addDays(view.start, -1))[0] || null;
        const check = periodBankCheck(plan, asOf, view, opts, history, prior);
        if (check) view.bankCheck = check;
      } else if (view.timelineRole === 'past' || view.lookback === true) {
        // Computed once at that period's close and reprinted; this slice saves no check, and never rebuilds one from today.
        view.bankCheck = bankCheckUnavailable('not-saved-at-close');
      }
    }
  }

  function publishBudgetBillDisplayTrust(asOf, periods, opts) {
    for (const period of periods || []) for (const row of period.bills || []) {
      const observed = row.status === 'PAID' && row.settlement === 'represented'
        && typeof row.actual === 'number' && isFinite(row.actual);
      // H2-6 scope (a) only: a card-paid occurrence after the as-of reads Paid only through an early card posting
      // (prepaidCardPaidBill). Its amount is never promoted to the posted, confirmed basis here, so the Stack
      // "confirmed paid" check stays as before (scope (b) is owner-reserved, stop 2).
      const earlyCardPaid = observed && row.cardPaid === true && typeof row.date === 'string' && row.date > asOf;
      const posted = observed && !earlyCardPaid && budgetBillHasPostedActual(row, asOf, opts);
      row.displayAmountBasis = posted ? 'posted-actual' : observed ? 'unconfirmed-actual' : 'schedule';
      row.displayAmountTrust = posted ? 'calculated' : observed ? 'estimated' : billScheduleDisplayTrust(row);
      // Grok Bot's "bill verified" marker on the posted payment (billPaymentVerified): read by the payment evidence
      // and paidConfirmed below. Presentation of the same link billAssignedAmount counts; the save boundary drops it.
      if (posted && billPaymentVerified(row, asOf, opts)) row.billPaymentVerified = true;
      else delete row.billPaymentVerified;
    }
  }
  function publishBudgetPeriodProgress(plan, asOf, periods, opts) {
    for (const period of periods || []) {
      period.budgetProgressAsOf = asOf;
      period.budgetProgress = budgetPeriodProgress(plan, asOf, period, opts);
    }
  }

  // Selected Budget funding evolves the incumbent allocator on Budget's own
  // income / bill-load / category-hold publications. No cap or recent-spend
  // estimate substitutes for those holds. This is a projection, not saved cash
  // or a reconstruction of the original payday plan.
  // Private handoff of the incumbent Budget walk, never a page calculation.
  const savingsClosingWalks = new WeakMap();
  // The payday funding schedule the Today sheet reprints. Forecast publishes it
  // from the same selected-Budget walk as every period's plannedCostFunding, so
  // the sheet and the Savings goals tile can never disagree; the page does not
  // run its own funding chain. Withheld means unavailable, never zero.
  // Names, dates and prices remain evidence while the money is withheld, exactly
  // as planSpendPaydayFunding's own unavailable result keeps its roster.
  function paydayScheduleUnavailable(reason, roster) {
    const rows = Array.isArray(roster) ? roster : [];
    return { status: 'unavailable', source: 'Forecast.planSpendPaydayFunding', basis: 'selected-Budget-period',
      reason: reason || 'Budget funding schedule unavailable.', paydays: [], gap: null,
      costs: rows.filter(row => row && row.date && row.flexibility !== 'optional')
        .map(row => ({ id: row.id, label: row.label, date: row.date,
          baseRequirement: Number.isFinite(row.bounds?.floor) ? row.bounds.floor : null,
          confidence: suppliedConfidence(row.confidence), nextContribution: null,
          projectedFullyFunded: null, protectedNow: null, contributions: [] })),
      unscheduled: rows.filter(row => row && !row.date && row.flexibility !== 'optional')
        .map(row => ({ id: row.id, reason: 'Planning date not established.', label: row.label, cost: row.need,
          confidence: row.confidence, date: row.date, contribution: null })),
      fundingRoster: rows };
  }
  function withholdBudgetPeriodFunding(periods, asOf, reason) {
    for (const period of periods || []) {
      period.plannedCostFunding = { status: 'unavailable', reason,
        contribution: null, trust: 'unavailable', actualSaved: null, items: [] };
      if (period.start <= asOf && period.end >= asOf) period.paydaySchedule = paydayScheduleUnavailable(reason);
      if (period.start <= asOf && period.end >= asOf) period.fromTodayFunding = {
        status: 'unavailable', reason, asOf,
        basis: 'Budget-from-today', contribution: null, trust: 'unavailable',
        actualSaved: null, items: [], periods: [], evidenceFailures: [],
      };
    }
  }
  // Decision 1 (owner 2026-10-29): under a movement-only Savings hold the
  // native closing walk is still built for the future reported-balance
  // estimate, then every Budget funding publication is withheld exactly as
  // before. Current-period proposals and verified backing do not change.
  function publishBudgetPeriodFunding(plan, asOf, periods, opts) {
    const reserves = savingsEarmarksEnabled(plan) ? reserveFundingState(plan, asOf, opts) : null;
    const movementHold = !!reserves && reserves.status !== 'ready'
      && savingsCombinedPolicy(plan?.savingsEarmarks?.allocationPolicy, asOf)
      && (savingsDailyBackingContexts.get(plan) || savingsPolicyBacking(plan, asOf, opts || {})).holdKind === 'movement-qualification';
    publishBudgetPeriodFundingCore(plan, asOf, periods, opts, movementHold);
    if (movementHold) withholdBudgetPeriodFunding(periods, opts.paydayViewAsOf || asOf, reserves.reason);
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
      }
      if ((!strict || p.start < asOf)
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
    const unresolvedPendingCash = sumCategoryActuals(plan, asOf, null, opts).pendingCash;
    if (unresolvedPendingCash > 0) {
      return unavailable('Unresolved pending household-cash debits of $'
        + Number(unresolvedPendingCash).toFixed(2)
        + ' still encumber household cash; selected-period proposals are withheld until they settle.',
        [failure('pending-cash-unresolved', 'Unresolved pending chequing debits still need protection.', {}, '')]);
    }
    const end = full.at(-1).end;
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
        allowance = roundCent(items.reduce((s, r) => s + Math.max(0, r.hold - r.spent), 0));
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
          savingsClosingWalks.set(periods, { sim: forwardSim, periods: ordered,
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
      if (cardCoverageTrust(coverage) === 'estimated') {
        const reason = cardStrictEstimateBasis(coverage) ? coverage.estimateReason
          : 'The funding plan beyond today waits until the card payment is confirmed. ' + coverage.estimateReason;
        const today = current && current.fromTodayFunding;
        if (today && today.status !== 'unavailable') {
          Object.assign(today, { contribution: null, cashAfterProposal: null, gap: null, originalPaydayPlan: null,
            proposalReason: reason,
            ...(cardStrictEstimateBasis(coverage) ? { reason,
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

  function recommend(plan, asOf, opts) {
    const base = Object.assign({}, opts || {});
    if (Array.isArray(base.debts)) base.debts = withCardBalanceFreshness(base.debts, plan, asOf);
    // One dated owner policy seeds the same native cash/funding publications.
    // The caller plan, observed balances and confirmation history stay immutable.
    if (savingsCombinedPolicy(plan?.savingsEarmarks?.allocationPolicy, asOf)) {
      const backing = savingsPolicyBacking(plan, asOf, base);
      plan = { ...plan };
      savingsDailyBackingContexts.set(plan, backing);
      savingsDailyReserveContexts.set(plan, backing.funding);
    }
    const income = incomeReconciliationState(plan, asOf);
    if (income.status === 'unavailable') {
      base.incomeReconciliation = income;
      base.operatingPlan = 'unavailable';
      base.operatingPlanNote = income.reason;
    }
    // An unknown household chequing opening seeds a walk that is not a
    // figure: the whole current operating plan is withheld, the same way.
    const openingCash = openingCashState(plan);
    if (openingCash.status === 'unavailable') {
      base.openingCash = openingCash;
      base.operatingPlan = 'unavailable';
      if (income.status !== 'unavailable') base.operatingPlanNote = openingCash.reason;
    }
    if (base.paydayViewAsOf && (base.operatingPlan !== 'live' || plan.opening?.asOf !== asOf
        || base.paydayViewAsOf !== addDays(asOf, 1) || spendingCycle(plan, base.paydayViewAsOf)?.start !== base.paydayViewAsOf)) {
      delete base.paydayViewAsOf;
    }
    // ATLAS-077: an unknown scheduled amount is carried as its own
    // named state and withholds recommend's dependent claims at the
    // publication boundary (withholdCurrentOperatingClaims). It does
    // NOT route through operatingPlan: account-scoped publications
    // like billsAccountPeriodBalance hold their own finer-grained
    // remaining-cash audit and stay ready for unknowns that do not
    // touch their account.
    const scheduledAmounts = scheduledAmountState(plan, asOf,
      knowledgeHorizon(plan, asOf, base).end, base);
    if (scheduledAmounts.status === 'unavailable') {
      base.scheduledAmounts = scheduledAmounts;
    }
    const buffer = base.targetBuffer != null ? base.targetBuffer : declaredBuffer(plan);
    base.targetBuffer = buffer;

    // The planning assumptions this answer was reached under — scenario, target
    // buffer, income overrides, disabled commitments, debt records, extra-debt
    // settings, declared funding sources — recorded before anything derived is
    // added to them. `simOptions` is the RECOVERY run: it carries the gap
    // injections, `variableFrom`, `measureFrom` and the absorption caps, so
    // feeding it back into `recommend` would fund the gap twice.
    //
    // A counterfactual asks "what if ONE of these were different". Copying this
    // record and replacing one key is what makes the other assumptions
    // propagate by construction rather than by a caller remembering to pass
    // them — which is exactly what a page cannot be trusted to do, and what
    // `Forecast.counterfactuals` reads.
    if (base.fundingSources) {
      base.fundingSources = resolveFundingSources(
        base.fundingSources, base.extraFacilities, plan, base.debts);
    }

    const planOptions = Object.assign({}, base);
    // One 2027 Dale payroll figure: the weekly-cap walk, the chart
    // (simOptions) and the Plan next-period / week views read the same
    // estimate the Budget timeline rows publish, tagged estimated. It is
    // derived, not a household assumption, so planOptions stays without it
    // and a counterfactual recommend() derives it afresh.
    const dalePayroll = dalePayrollWalkAdjustment(plan, asOf, base);
    Object.assign(base, withDalePayrollWalkAdjustment(base, dalePayroll));
    const payFloor = base.paydayFloor != null ? base.paydayFloor : 1000;
    const viewDays = resolveViewDays(plan, asOf, base);
    const horizon = knowledgeHorizon(plan, asOf, base);
    const viewSpec = base.view || null;

    // An extra debt payment cannot be larger than the debt available to receive
    // it. Ask the debt projection what each one actually absorbs and spend that,
    // so a payment big enough to clear everything stops instead of draining
    // cash into nothing.
    //
    // The caps must be measured under the SAME assumptions the run they govern
    // uses. The debt walk does not depend on the weekly figure — weekly spending
    // is cash-only and touches no balance — so it need not go inside the search.
    // It does depend on gap funding, because a HELOC draw ADDS debt for later
    // payments to reach: measuring the caps before the injection was known left
    // the HELOC $956.81 higher than the household had in fact paid it down to.
    // So it is measured once per branch, against that branch's own options.
    // Measured with any earlier caps CLEARED. The recovery options are built by
    // copying the base ones, so they arrive carrying the base caps; walking with
    // those already applied measures how much a capped payment absorbs rather
    // than how much the debt can take, and the answer comes back $956.81 short.
    const capsFor = o => {
      if (!o.debts) return null;
      // These caps govern the master cash walk, including dates outside the
      // display window. A missing cap means zero payment, so measuring only
      // the default debt view would erase later obligations and extras.
      const walked = projectDebts(plan, o.debts, asOf,
        Object.assign({}, o, { debtHorizonDays: horizon.days,
          extraAbsorbed: null, obligationAbsorbed: null }));
      return { extraAbsorbed: walked.extraAbsorbed, obligationAbsorbed: walked.obligationAbsorbed };
    };
    const applyCaps = (o, caps) => {
      if (!caps) return;
      o.extraAbsorbed = caps.extraAbsorbed;
      o.obligationAbsorbed = caps.obligationAbsorbed;
    };
    applyCaps(base, capsFor(base));

    // Opening-gap detection stays on the visible opening, not the 12-month
    // walk. A January 2027 commitment must not become an Amanda/HELOC
    // injection today. Future shortfalls bind the weekly search instead.
    const zero = simulateModel(plan, asOf, Object.assign({}, base, {
      weeklyVariable: 0, horizonDays: viewDays, viewDays,
    }));
    // The weekly search must walk the master horizon. Passing the visible
    // viewDays through would slice simulate() and let a 7-day view spend
    // cash the January commitment still needs.
    const searchBase = Object.assign({}, base, {
      horizonDays: horizon.days, viewDays: horizon.days,
    });

    if (atLeast(zero.min.balance, buffer)) {
      const zeroProtected = protectedPlanCheck(plan, asOf, Object.assign({}, searchBase, {
        weeklyVariable: 0,
      }));
      if (!zeroProtected.feasible) {
        // A pending purchase twin can stop the check without proving a deficit.
        const twinOnly = zero.cardPurchaseCoverage?.estimateBasis === CARD_PURCHASE_TWIN_ESTIMATE_BASIS
          && zeroProtected.failures.length === 1
          && zeroProtected.first.kind === 'card-coverage' && zeroProtected.first.shortfall === null;
        return finish(twinOnly ? null : 'infeasible', searchBase, 0, asOf, null, zero, zeroProtected.first);
      }
      const weekly = recommendWeekly(plan, asOf, searchBase);
      return finish('normal', searchBase, weekly, asOf, null, zero);
    }

    // --- the opening gap -------------------------------------------------
    // What the household is short by, at the worst moment, before spending
    // anything at all.
    // #1721: once under the buffer, the gap is measured to the walk's own
    // floor (the buffer plus card purchases held in Bills), the floor every
    // weekly step is held to. The bare buffer named a gap the transfer could
    // close while the walk stayed under the floor. A low between the buffer
    // and the floor stays with the protected check above, as before.
    const gapAmount = simulationCashFloor(zero) - zero.min.balance;
    // The day the money has to be in the account. Not simply the first day the
    // balance sits under the buffer — on that reading the answer is "today",
    // because the household is thin today. A thin balance is not a failure; a
    // payment that cannot clear is. So: the first day the balance actually goes
    // negative, or the floor, whichever comes first. Topping up by the full gap
    // on that day lifts it and every later day to at least the buffer, so one
    // injection clears the rest of the window.
    // Negative means the same half-cent below(x, 0) every overdraft flag
    // uses (#914): float noise under zero is not an overdraft.
    const firstNegative = zero.daily.find(p => below(p.balance, 0));
    const gapDate = firstNegative && firstNegative.date < zero.min.date
      ? firstNegative.date : zero.min.date;
    // Everything that must be paid before the first money arrives.
    const firstIncome = zero.events.find(e => e.kind === 'income');
    const preIncomeOut = zero.events
      .filter(e => isJointCashOutflow(e) && (!firstIncome || e.date < firstIncome.date))
      .reduce((s, e) => s + -e.amount, 0);
    const dueOnGapDay = zero.events
      .filter(e => e.date === gapDate && isJointCashOutflow(e))
      .reduce((s, e) => s + -e.amount, 0);

    // Spending resumes at the first real payday — until then there is nothing
    // spare, which is the honest answer for the opening days.
    const firstPay = zero.events.find(e => e.kind === 'income' && e.amount >= payFloor);
    const spendFrom = firstPay ? firstPay.date : gapDate;

    // WHO covers the gap decides what it costs. Money released from an account
    // the household already owns creates no debt; a draw on a credit facility
    // does. The allocation lives here rather than in the page because it is
    // arithmetic against the gap, and the gap is only known at this point.
    //
    // Cash sources are filled in rank order until the gap is met. A debtId
    // option is visible capacity, not automatic recovery: unapproved
    // borrowing cannot repair an otherwise-infeasible opening. Planned
    // borrowing stays on Forecast.plannedDebt. Raise the buffer and two cash
    // sources can still combine; HELOC headroom is not one of those sources.
    const declared = (base.fundingSources || []).slice();
    const sources = declared
      .sort((a, b) => (a.rank || 0) - (b.rank || 0))
      .filter(canAutoCoverOpeningGap);
    const parts = [];
    let unmet = gapAmount;
    for (const src of sources) {
      if (atLeast(0, unmet)) break;               // unmet <= 0 within epsilon
      const take = Math.min(src.available, unmet);
      if (take <= EPSILON) continue;
      parts.push({ id: src.id, label: src.label, short: src.short || src.label,
        amount: take, debtId: src.debtId || null });
      unmet -= take;
    }
    // No usable sources — whether the caller declared none at all
    // (fundingSources absent or empty) or declared only debt, unusable
    // or genuine-zero sources — is an unfunded shortfall: no part is
    // invented, `unmet` stays the full gap, and the result is infeasible
    // exactly as a declared genuine zero already was (ATLAS-076). A
    // caller that has not told us anything has not authorized any money.
    //
    // Legacy fundingDebtId is a facility hint, not authorization to borrow.
    // Attaching it here used to convert HELOC capacity into opening-gap cash
    // while plannedDebt.permitted stayed false. Unapproved borrowing cannot
    // repair an opening gap (B70). Fail that path closed: no injection.
    // Planned borrowing stays on Forecast.plannedDebt.
    const shortfall = Math.max(0, unmet);
    // Every usable source combined, which is what the allocation actually
    // reaches. Equal to the gap when it can be funded, and to the sum of every
    // usable source when it cannot: `allocated + shortfall === gapAmount` holds
    // either way, by construction. The page used to total `parts` itself to
    // publish "every usable source combined reaches $X".
    const allocated = parts.reduce((s, p) => s + p.amount, 0);
    // Each declared source judged against the gap, in rank order — the card the
    // page renders under "covering the gap". This is the same allocation seen
    // per source rather than a second answer beside it: `contributes` is the
    // part this source was actually given above, and `covers` is measured with
    // `atLeast`, the same epsilon the allocation itself stops on. The page used
    // to ask `o.available >= needed` in its own arithmetic, so a source could
    // read "Covers it" beside a band saying nothing could — and at a source
    // half a cent short the allocator called the gap funded while the card
    // called the source insufficient by $0.00.
    //
    // An unusable source never covers the gap however large its balance: it is
    // excluded from the allocation, so claiming coverage would offer money the
    // plan cannot spend.
    const sourceVerdicts = (base.fundingSources || []).slice()
      .sort((a, b) => (a.rank || 0) - (b.rank || 0))
      .map(src => {
        const covers = canAutoCoverOpeningGap(src) && atLeast(src.available, gapAmount);
        const part = parts.find(p => p.id === src.id) || null;
        return {
          id: src.id, available: src.available, unusable: !!src.unusable,
          // What the household is told about this source, and nothing else
          // decides it: it covers the gap alone, it is one leg of the selected
          // combination, or it cannot reach the gap and is not used. A debtId
          // facility never covers an opening gap merely because it has room.
          verdict: covers ? 'covers' : part ? 'contributes' : 'insufficient',
          contributes: part ? part.amount : 0,
          shortBy: (src.debtId || src[EXTRA_FACILITY_HEADROOM]) && !src.unusable
            ? gapAmount
            : Math.max(0, gapAmount - src.available),
        };
      });
    const funding = {
      parts, shortfall, allocated, sources: sourceVerdicts,
      feasible: shortfall <= EPSILON,
      // A single source was enough, or it took a combination.
      needsCombination: parts.length > 1,
      borrowed: parts.filter(p => p.debtId).reduce((s, p) => s + p.amount, 0),
      free: parts.filter(p => !p.debtId).reduce((s, p) => s + p.amount, 0),
    };

    const recovery = Object.assign({}, searchBase, {
      injections: parts.map((p, i) => ({
        date: gapDate, amount: p.amount, id: 'gapFunding' + (i ? '-' + p.id : ''),
        label: `Gap funding — ${p.short}`, debtId: p.debtId,
      })),
      variableFrom: spendFrom,
      measureFrom: gapDate,
    });
    // Re-measured now the injections are known — they change the debt a later
    // payment can reach, so caps taken before them would be the wrong caps.
    applyCaps(recovery, capsFor(recovery));
    const weekly = recommendWeekly(plan, asOf, recovery);
    const result = finish('openingGap', recovery, weekly, spendFrom,
      { amount: gapAmount, date: gapDate, dueOnGapDay, preIncomeOut,
        floor: zero.min.balance, floorDate: zero.min.date }, zero);
    if (!result.operatingPlanUnavailable) result.funding = funding;
    return result;

    // Build the result, and prove the answer is actually binding: one step up
    // must breach the buffer, and where it breaches is the constraint to name.
    function finish(mode, simOptions, weeklyCap, effectiveFrom, gap, zeroSim, failedCheck) {
      const view = viewRange(plan, asOf, viewSpec || { days: viewDays }, planOptions);
      const viewSim = simulateModel(plan, asOf, Object.assign({}, simOptions, {
        weeklyVariable: weeklyCap, horizonDays: horizon.days,
        viewDays: view.days, viewStart: view.start,
      }));
      const knowledgeSim = simulateModel(plan, asOf, Object.assign({}, simOptions, {
        weeklyVariable: weeklyCap, horizonDays: horizon.days, viewDays: horizon.days,
      }));
      const next = simulateModel(plan, asOf, Object.assign({}, simOptions, {
        weeklyVariable: weeklyCap + STEP, horizonDays: horizon.days, viewDays: horizon.days,
      }));
      // The funding sequence, major plans, planned debt, payday allocation
      // and current-period action walk the same 2027 Dale payroll figure as
      // the cap walk and the Budget timeline rows. Only these calls take the
      // shared walk data; planOptions and paydayOpts stay as they were for
      // every other consumer (Budget timeline, savings, bills).
      const dalePlanOptions = withDalePayrollWalkAdjustment(planOptions, dalePayroll);
      const sequence = fundingSequence(plan, asOf, dalePlanOptions);
      const plans = majorPlans(plan, asOf, Object.assign({}, dalePlanOptions, {
        weeklyVariable: weeklyCap, horizonDays: horizon.days,
      }));
      const debt = plannedDebt(plan, asOf, Object.assign({}, dalePlanOptions, {
        weeklyVariable: weeklyCap, majorPlans: plans,
      }));
      const encumbered = protectedEncumbered(sequence, asOf).floor;
      const freeCash = leftoverAfterBuffer(knowledgeSim) - encumbered;
      const protectedAtCap = protectedPlanCheck(plan, asOf, Object.assign({}, simOptions, {
        weeklyVariable: weeklyCap, horizonDays: horizon.days, viewDays: horizon.days,
        seq: sequence, sim: knowledgeSim,
      }));
      const paydayOpts = Object.assign({}, planOptions, {
        weeklyVariable: weeklyCap,
        periods: planOptions.periods || base.periods,
        majorPlans: plans,
        plannedDebt: debt,
        injections: simOptions.injections,
      });
      const dalePaydayOpts = withDalePayrollWalkAdjustment(paydayOpts, dalePayroll);
      const alloc = paydayAllocation(plan, asOf, dalePaydayOpts);
      const planSpendFundingWalked = planSpendPaydayFunding(
        plan, asOf, knowledgeSim, sequence, plans, alloc);
      // Lead ruling on #1358 (B2): the schedule walks forward at the cap, so
      // under an estimated card coverage its later paydays can exceed the truth.
      const walkCoverage = knowledgeSim && knowledgeSim.cardPurchaseCoverage;
      const planSpendFunding = cardCoverageTrust(walkCoverage) === 'estimated'
        ? { ...planSpendFundingWalked, status: 'unavailable', paydays: [], gap: null, fundingTrust: 'unavailable',
          reason: cardStrictEstimateBasis(walkCoverage) ? walkCoverage.estimateReason
            : 'The funding plan waits until the card payment is confirmed. ' + walkCoverage.estimateReason }
        : planSpendFundingWalked;
      // Trust packet for the payday instruction shell (AMANDA SLICE 1).
      // Forecast publishes the trust state of every figure the shell
      // reprints; the page renders only this published state and fails
      // closed when it is absent. The schedule row carries its own trust
      // (see planSpendPaydayFunding). The cash floor is an owner-policy
      // number the plan publishes, not an estimate.
      const paydayShellTrust = Object.assign(
        {}, (alloc && alloc.paydayShellTrust) || {}, { buffer: 'calculated' });
      // Dale, 2026-11-18: a shell figure estimated only by card coverage. A
      // cause survives only while its figure's published trust is still
      // 'estimated' (a later downgrade to unknown drops it).
      const paydayShellEstimateCause = Object.fromEntries(Object.entries((alloc && alloc.paydayShellEstimateCause) || {})
        .filter(([key, cause]) => cause === CARD_ESTIMATE_CAUSE && paydayShellTrust[key] === 'estimated'));
      const action = currentPeriodAction(plan, asOf, Object.assign({}, dalePaydayOpts, {
        paydayAllocation: alloc,
      }));
      // #620 simplified contract: only a direct payday Bills observation or
      // a fresh, completely reconciled observation can seed a future sweep.
      // Qualify the current stock once. No historical account-share inference,
      // reconstruction exemption, or funding-status/deduction bypass.
      const s1RiskWindow = base.paydayViewAsOf ? null : (operatingPayPeriodWindows(plan, asOf) || [])
        .find(w => w && w.role === 'active');
      const s1BasisOpening = s1RiskWindow
        ? resolvePaydayPeriodOpening(plan, asOf, s1RiskWindow, paydayOpts, null, null) : null;
      const cents = value => typeof value === 'number' && Number.isFinite(value)
        ? savingsCents(value, true) : null;
      // The qualified operating cash (basis opening, as-of, operating plan,
      // unique trusted rows and aligned fresh observations). PA-4a-2b reuses
      // it for the below-reserve card branch (Atlas 6538656590, ruling 8).
      const s1QualifiedCash = (() => {
          if (!s1RiskWindow || !s1BasisOpening?.openingKnown
              || plan.opening?.asOf !== asOf || paydayOpts.operatingPlan === 'unavailable') return null;
          const rows = plan.startingCash?.breakdown;
          if (!Array.isArray(rows)) return null;
          const cash = new Map();
          for (const id of HOUSEHOLD_CHEQUING_IDS) {
            const found = rows.filter(r => r?.id === id);
            if (found.length !== 1) return null;
            const row = found[0], value = cents(row.value);
            if (value == null || row.unknown === true
                || [row.confidence, row.status].some(tag => tag != null
                  && !['verified', 'confirmed', 'calculated'].includes(tag))
                || row.evidenceDate != null && financialDate(row.evidenceDate) !== asOf) return null;
            cash.set(id, value);
          }
          if (paydayOpts.observedCash || paydayOpts.operatingPlan === 'live') {
            const observed = paydayOpts.observedCash;
            if (observed?.complete !== true || financialDate(observed.asOf) !== asOf
                || !Array.isArray(observed.accounts)) return null;
            for (const [id, value] of cash) {
              const found = observed.accounts.filter(r => r?.id === id);
              if (found.length !== 1 || financialDate(found[0].evidenceDate) !== asOf
                  || cents(found[0].value) !== value || found[0].unknown === true
                  || [found[0].confidence, found[0].status].some(tag => tag != null
                    && !['verified', 'confirmed', 'calculated'].includes(tag))) return null;
            }
          }
          return cash;
      })();
      paydayOpts.s1BillsStockQualifiedCents = s1QualifiedCash ? s1QualifiedCash.get(BILLS_ACCOUNT_ID) : null;
      if (plan.savingsEarmarks?.allocationPolicy != null) {
        paydayOpts.s1CurrentBillsStockCents = (() => {
          const cash = s1QualifiedCash;
          if (!cash) return null;
          const packet = currentPeriodActualsPacket(paydayOpts);
          const direct = s1BasisOpening.source === 'payday-morning'
            && s1RiskWindow.start === asOf;
          // Whether the stock is reconciled through the as-of (every posted
          // flow that day included) or only a direct posted balance: held
          // early legs read it (earlyReceiptLegMembership 'stock').
          paydayOpts.s1CurrentBillsStockReconciled = false;
          if (!packet && direct) return cash.get(BILLS_ACCOUNT_ID);
          const complete = value => value === 'complete' || value && typeof value === 'object'
            && value.complete === true && (value.status == null || value.status === 'complete')
            && ['truncated', 'hasMore', 'has_more'].every(k => value[k] == null || value[k] === false);
          const fetch = packet?.savingsFetchCoverage;
          if (packet?.schema !== 'atlas-current-period-actuals/v1'
              || packet.observationAsOf !== asOf
              || packet.currency != null && (typeof packet.currency !== 'string'
                || packet.currency.toUpperCase() !== 'CAD')
              || !complete(packet.transactionCoverage) || !complete(packet.pendingCoverage)
              || !complete(fetch) || !savingsDate(packet.coverageStart)
              || packet.coverageStart > s1RiskWindow.start || packet.coverageThrough !== asOf
              || fetch.startDate !== packet.coverageStart || fetch.endDate !== packet.coverageThrough
              || ['startDate', 'endDate'].some(key => Object.hasOwn(packet.transactionCoverage, key)
                && packet.transactionCoverage[key] !== fetch[key])
              || packet.transactionWindow != null && (!complete(packet.transactionWindow)
                || packet.transactionWindow.startDate !== packet.coverageStart
                || packet.transactionWindow.endDate !== packet.coverageThrough)
              || !Array.isArray(packet.transactions) || !Array.isArray(packet.savingsMovementUnconfirmed)
              || packet.savingsMovementUnconfirmed.some(f => !f
                || !['savings', 'savings-dont-touch'].includes(f.accountId))
              || packet.currencyUnconfirmed != null && (!Array.isArray(packet.currencyUnconfirmed)
                || packet.currencyUnconfirmed.length)) return null;
          const unique = new Map(), movements = householdInternalMovementIndex(paydayOpts);
          const reserves = new Set((plan.savingsEarmarks?.pools || []).map(p => p.accountId));
          let flow = 0;
          for (const tx of packet.transactions) {
            if (!tx || !savingsDate(tx.date) || tx.date > asOf
                || !(typeof tx.id === 'string' && tx.id.trim() === tx.id && tx.id.length
                  || typeof tx.id === 'number' && Number.isSafeInteger(tx.id) && tx.id >= 0)
                || cents(tx.amount) == null || typeof tx.currency !== 'string'
                || tx.currency.toUpperCase() !== 'CAD') return null;
            const aliases = [tx.atlasAccountId, tx.accountId, tx.account]
              .filter(id => id != null && id !== '');
            const id = aliases[0];
            if (aliases.some(a => a !== id) || !id && tx.accountRole !== 'household-external') return null;
            const operating = HOUSEHOLD_CHEQUING_IDS.includes(id);
            if (operating && tx.accountRole !== 'household-cash'
                || tx.accountRole === 'household-cash' && !operating
                || tx.accountRole === 'household-reserve' && !reserves.has(id)
                || !['household-cash', 'household-reserve', 'revolving-credit', 'household-external'].includes(tx.accountRole)) return null;
            const prior = unique.get(String(tx.id));
            if (prior) {
              if (JSON.stringify(prior) !== JSON.stringify(tx)) return null;
              continue;
            }
            unique.set(String(tx.id), tx);
            if (!operating || tx.date < s1RiskWindow.start) continue;
            if (tx.pending !== false || tx.savingsPostingEvidence !== 'posted'
                || tx.pendingPostedAmbiguous || tx.pendingPostedDuplicate || tx.contradictoryEvidence
                || isInternalHouseholdTransfer(tx)
                  && !movements.byTxId.get(String(tx.id))?.movement.destinationTransactionId) return null;
            // A qualified split parent is counted through its children,
            // never in addition to them (the incumbent packet-scoped rule,
            // as in postedAccountMovements and the daily-funding bridge).
            // The skip sits after every strict check above, so a pending,
            // unpaired or otherwise defective parent still poisons the stock.
            if (skipSplitParent(tx, packet)) continue;
            flow -= cents(tx.amount);
            if (!Number.isSafeInteger(flow)) return null;
          }
          if (!direct) {
            // A pooled snapshot can reconcile the household total without
            // inventing historical Bills shares. The current, dated Bills row
            // supplies the account amount. Do not reconstruct EOD here; #618
            // remains the unchanged authority for any snapshot already earned.
            if (s1BasisOpening.source !== 'snapshot') return null;
            const snapshot = paydayOpts.paydaySnapshot || plan.opening?.paydaySnapshot;
            if (cents(snapshot?.opening) == null) return null;
            const basis = cents(s1BasisOpening.opening);
            const total = [...cash.values()].reduce((a, b) => a + b, 0);
            if (basis == null || !Number.isSafeInteger(total) || basis + flow !== total) return null;
            paydayOpts.s1CurrentBillsStockReconciled = true;
          }
          return cash.get(BILLS_ACCOUNT_ID);
        })();
      }
      let earlySavingsFunding;
      const savingsPlanning = {};
      if (plan.savingsEarmarks?.allocationPolicy != null) {
        earlySavingsFunding = savingsDailyFunding(plan, paydayOpts.debts || base.debts, asOf,
          { ...paydayOpts, savingsAllocationPolicy: undefined }, savingsPlanning);
      }
      // Decision 1: a movement-only hold supplies an ESTIMATED planning basis
      // (proven transfers only), so future sweeps and the estimated Savings
      // walk exist; future Budget rows are projections either way.
      if (earlySavingsFunding && (earlySavingsFunding.backing?.status === 'ready'
          || ['reported-balance-movement-hold', 'reported-balance-movement-and-card-matching']
            .includes(savingsPlanning.current?.estimateBasis))
        && savingsPlanning.current?.status === 'ready'
        && !(earlySavingsFunding.unresolved || []).length) {
        const fp = savingsPlanning.current;
        const combinedPolicy = savingsCombinedPolicy(plan?.savingsEarmarks?.allocationPolicy, asOf);
        const historicalPolicy = !combinedPolicy
          || plan.savingsEarmarks.allocationPolicy.effectiveFrom > asOf;
        const creditBound = payPeriodTimelineBound(plan, asOf, paydayOpts);
        if (!historicalPolicy && creditBound && creditBound.through && fp.end <= creditBound.through) {
          const backingItems = savingsDailyBackingContexts.get(plan)?.items || [];
          const itemsMatchable = backingItems.every(item => item
            && savingsDate(item.date) && savingsCents(item.needed) != null
            && (item.date > creditBound.through || item.event));
          const activeWindow = (operatingPayPeriodWindows(plan, asOf) || [])
            .find(w => w && w.role === 'active');
          let overlapCents = 0;
          let overlapKnown = !!activeWindow && itemsMatchable;
          if (activeWindow && itemsMatchable) {
            const section = (calendarBillSections(plan, asOf, Object.assign({}, paydayOpts, {
              periodWindows: [activeWindow] })).billSections || []).find(s => s && s.id === activeWindow.id);
            // The shared basis object computed for the qualification
            // gate above IS this window's resolver result (design §5
            // Q4: computed once in recommend) — reuse it when it
            // names the same active window.
            const openingBasis = s1BasisOpening && s1RiskWindow
              && activeWindow.start === s1RiskWindow.start
              ? s1BasisOpening
              : resolvePaydayPeriodOpening(plan, asOf, activeWindow, paydayOpts, null, null);
            for (const item of backingItems) {
              if (!item.event) continue;
              const date = cashWalkDate(item.event, asOf);
              if (date < asOf || date > activeWindow.end) continue;
              const deducted = ((section && section.rows) || []).filter(b => b.id === item.id && b.date === date
                && billBelongsOnPaydayWaterfall(b, openingBasis.openingAsOf, openingBasis.source));
              if (deducted.length > 1) { overlapKnown = false; break; }
              if (deducted.length) {
                const cents = savingsCents(deducted[0].planned != null ? deducted[0].planned : deducted[0].amount);
                if (cents == null) { overlapKnown = false; break; }
                overlapCents += cents;
              }
            }
          }
          const { netCents: net, savedCents: saved, transferredCents: transferred } = fp;
          if (overlapKnown && [net, saved, transferred].every(Number.isSafeInteger)) {
            const creditCents = Math.max(0, net + overlapCents - saved - transferred);
            if (Number.isSafeInteger(creditCents)) {
              // Forecast only: expected unreceived current-period income joins
              // by the close, and only the untransferred planning surplus leaves.
              // This signed NET seam adjustment never changes observed cash or
              // grants a transfer. The existing future sweep consumer is intact.
              paydayOpts.s1CurrentBoundaryCreditCents = creditCents - fp.unreceivedCents;
              // Decision 1: openings and sweeps derived from an estimated
              // basis carry the estimated tag end-to-end.
              if (['reported-balance-movement-hold', 'reported-balance-movement-and-card-matching']
                .includes(fp.estimateBasis)) paydayOpts.s1CurrentBoundaryCreditEstimated = true;
              if (Number.isSafeInteger(fp.cardRemainingHouseholdCents)) {
                paydayOpts.s1CardRemainingHouseholdCents = fp.cardRemainingHouseholdCents;
              }
            }
          }
        }
      }
      const pastPeriodViews = planPastPeriodViews(plan, asOf, alloc, plans,
        paydayOpts.debts || base.debts, Object.assign({}, paydayOpts, {
          sim: knowledgeSim,
        }));
      const defaultView = planDefaultView(plan, asOf, alloc, action, plans,
        paydayOpts.debts || base.debts, Object.assign({}, paydayOpts, {
          sim: knowledgeSim,
        }));
      const timelineFuturePeriods = defaultView.timelineFuturePeriods || [];
      const timelineBound = defaultView.timelineBound || null;
      delete defaultView.timelineFuturePeriods;
      delete defaultView.timelineBound;
      const payPeriodTimelinePack = composePayPeriodTimeline(
        pastPeriodViews, defaultView.calendarPeriods, timelineFuturePeriods, timelineBound);
      publishBudgetPeriodFunding(plan, asOf, payPeriodTimelinePack.views, paydayOpts);
      publishBudgetPeriodProgress(plan, asOf, payPeriodTimelinePack.views, paydayOpts);
      publishBudgetBillDisplayTrust(asOf, payPeriodTimelinePack.views, paydayOpts);
      applyCapturedPeriodHistory(payPeriodTimelinePack.views, base.periodHistory, base.periodHistoryStatus);
      prependSavedOnlyCloses(payPeriodTimelinePack, base.periodHistory);
      publishBudgetPeriodBankCheck(plan, paydayOpts.paydayViewAsOf || asOf, payPeriodTimelinePack.views, paydayOpts, base.periodHistory);
      let savingsFunding, savingsSchedule = planSpendFunding;
      if (plan.savingsEarmarks?.allocationPolicy != null) {
        // Reuse the funding built before the waterfalls (S1 repair: the
        // boundary-credit pass above); identical inputs, one computation.
        savingsFunding = earlySavingsFunding;
        const savingsBound = payPeriodTimelineBound(plan, asOf, paydayOpts);
        const combinedPolicy = savingsCombinedPolicy(plan?.savingsEarmarks?.allocationPolicy, asOf);
        savingsSchedule = combinedPolicy && planSpendFunding.status !== 'unavailable' ? {
          ...planSpendFunding, contributionAuthorityThrough: savingsBound.through, nature: 'projected-funding',
          paydays: planSpendFunding.paydays.filter(row => row.through <= savingsBound.through),
          costs: planSpendFunding.costs.map(row => ({ ...row,
            nextContribution: row.nextContribution?.payday <= savingsBound.through ? row.nextContribution : null,
            projectedFullyFunded: row.projectedFullyFunded <= savingsBound.through ? row.projectedFullyFunded : null,
            contributions: row.contributions.filter(part => part.payday <= savingsBound.through),
            remainingAfterSchedule: row.date > savingsBound.through ? null : row.remainingAfterSchedule,
            contributionReason: row.date > savingsBound.through ? 'Later contribution authority is unavailable.' : null })),
          groups: (planSpendFunding.groups || []).map(row => ({ ...row,
            nextContribution: row.nextContribution?.payday <= savingsBound.through ? row.nextContribution : null,
            projectedFullyFunded: row.projectedFullyFunded <= savingsBound.through ? row.projectedFullyFunded : null })),
        } : planSpendFunding;
        const historicalSavings = plan.savingsEarmarks?.allocationPolicy == null
          || savingsCombinedPolicy(plan.savingsEarmarks.allocationPolicy)
            && plan.savingsEarmarks.allocationPolicy.effectiveFrom > asOf;
        // An invalid current policy cannot expose the legacy schedule through
        // the shared alias. Requirements remain visible; permission stays held.
        if (!historicalSavings && savingsFunding.backing.status !== 'ready') {
          const hold = row => ({ ...row, protectedNow: null, actualSaved: null,
            stillToFund: null, remainingAfterSchedule: null, nextContribution: null,
            projectedFullyFunded: null, contributions: [] });
          savingsSchedule = { ...savingsSchedule, status: 'unavailable',
            reason: savingsFunding.backing.reason, fundingTrust: 'unknown', gap: null,
            paydays: [], costs: (savingsSchedule.costs || []).map(hold),
            groups: (savingsSchedule.groups || []).map(hold) };
        }
        savingsFunding.allocationMode = historicalSavings ? 'historical-pools' : 'combined';
        savingsFunding.manualInventory = historicalSavings ? savingsInventoryWithCommitmentCost(plan, asOf, paydayOpts) : null;
        const todayReady = savingsFunding.status === 'ready' && savingsFunding.period?.status === 'ready';
        // The payday lens reprints the next period's Budget funding (one authority).
        const nextPeriod = payPeriodTimelinePack.views.find(period => period.timelineRole === 'next');
        const nextTopUp = savingsProjectedTopUp(nextPeriod
          ? { start: nextPeriod.start, end: nextPeriod.end, funding: nextPeriod.plannedCostFunding } : null);
        // The published payday schedule is the detail behind the payday lens
        // ("Complete exact payday funding plan"). It is the cash-walk schedule,
        // so it is published only where its first payday reprints that same
        // Budget top-up (same payday, same total, same named amounts, in
        // cents); otherwise its detail is withheld, never shown beside a
        // different proposal. The internal schedule still feeds the timeline.
        savingsFunding.schedule = savingsScheduleAgreesWithTopUp(savingsSchedule, nextTopUp, nextPeriod)
          ? savingsSchedule : savingsScheduleWithheld(savingsSchedule,
            'The payday schedule does not reprint the Budget\'s period funding for this payday, so its detail is withheld.');
        const lensItems = (allocations, ready, byOccurrence) => savingsFunding.backing.items.map(item => ({
          id: item.key, requirementId: item.id, label: item.label, date: item.date, cost: item.needed,
          // Savings audit (PR 3): the backing's own Saved tag; never upgraded.
          saved: item.saved, savedTrust: item.saved == null ? 'unknown' : item.savedTrust === 'estimated' ? 'estimated' : 'calculated',
          ...savingsStillToFund(item.needed, item.saved),
          // Published verbatim: a calculated requirement is never relabelled
          // owner-confirmed (owner decision, 2026-11-08).
          confidence: item.trust,
          contribution: ready ? allocations.find(part => part.id === (byOccurrence ? item.key : item.id))?.amount ?? 0 : null }));
        savingsFunding.lenses = [
          { key: 'today', ready: todayReady, asOf, trust: savingsFunding.period?.trust,
            fundingTrust: savingsFunding.period?.trust, proposal: savingsFunding.period?.proposal,
            remaining: savingsFunding.period?.remainingEntitlement,
            items: lensItems(savingsFunding.period?.allocations || [], todayReady, true),
            unscheduled: savingsFunding.unresolved.map(row => ({ ...row, cost: row.needed, confidence: row.trust })),
            reason: savingsFunding.period?.reason || savingsFunding.backing.reason, when: 'unsent top-up today' },
          { key: 'payday', ready: nextTopUp.ready, payday: nextTopUp.ready ? nextPeriod.start : null, asOf,
            trust: nextTopUp.trust, fundingTrust: nextTopUp.trust,
            proposal: nextTopUp.contribution, remaining: nextTopUp.remaining,
            items: lensItems(nextTopUp.allocations, nextTopUp.ready, false),
            unscheduled: savingsFunding.unresolved.map(row => ({ ...row, cost: row.needed, confidence: row.trust })),
            gap: nextTopUp.gap, reason: nextTopUp.reason, when: 'projected top-up this payday' },
        ];
        savingsFunding.periodViews = payPeriodTimelinePack.views.map(period => ({ id: period.id, start: period.start,
          end: period.end, role: period.timelineRole, funding: period.plannedCostFunding, progress: period.budgetProgress }));
        const closingSavings = savingsClosingProjection(savingsFunding,
          { ...savingsClosingWalks.get(payPeriodTimelinePack.views), currentPlanning: savingsPlanning.current,
            plan, settlementEvidence: paydayOpts.settlementEvidence,
            reliefIndex: savingsReliefIndex(plan, asOf, paydayOpts),
            openingQualified: Number.isSafeInteger(paydayOpts.s1CurrentBillsStockCents) }, asOf);
        // A location reprint of this same native walk and serial schedule. New
        // projected top-ups move cash between locations; expenses remain once.
        const projectionShell = { source: 'Forecast.savingsFundingTimeline', asOf, currency: 'CAD',
          nature: 'hypothetical-projection', trust: 'estimated', actualContributions: null,
          cashBasis: 'native-available-and-reserved-planning-ledger',
          actionPermission: 'not-granted', moneyMovementPermission: 'not-granted',
          pools: [], goals: [], payPeriods: [], daily: [], transfers: [], payments: [] };
        const incomeBound = payPeriodTimelineBound(plan, asOf, paydayOpts);
        let projectionReason = savingsFunding.backing.status !== 'ready' ? savingsFunding.backing.reason
          : savingsFunding.period.status !== 'ready' ? savingsFunding.period.reason
          : !['ready', 'funding-gap'].includes(planSpendFunding.status) ? planSpendFunding.reason
          : !savingsDate(incomeBound.through) ? 'Supported income horizon is unavailable.' : null;
        const projectionEnd = incomeBound.through && incomeBound.through < knowledgeSim.end ? incomeBound.through : knowledgeSim.end;
        const projectedRows = (savingsSchedule.paydays || []).filter(row => row.through <= projectionEnd);
        const nativePayments = [...(savingsSchedule.currentPayments || []),
          ...projectedRows.flatMap(p => p.payments || [])];
        let contributions = 0, consumed = 0, stockDrawn = 0;
        const projectionDaily = [], projectedPayments = [];
        if (!projectionReason) for (const row of knowledgeSim.daily.filter(row => row.date <= projectionEnd)) {
          const paydays = projectedRows.filter(p => p.payday === row.date);
          for (const payday of paydays) contributions += savingsCents(payday.contribution);
          for (const event of knowledgeSim.events.filter(e => cashWalkDate(e, asOf) === row.date && e.reserveFunding)) {
            const matches = nativePayments.filter(p => p.id === event.id && p.date === event.date);
            if (matches.length !== 1) { projectionReason = 'A projected draw has no unique native funding payment.'; break; }
            const funded = savingsCents(event.reserveFunding.amount), topup = savingsCents(matches[0].protectedConsumed);
            if (funded == null || topup == null || savingsCents(matches[0].reserveFunded) !== funded
                || savingsCents(matches[0].amount) !== savingsCents(-event.amount)) {
              projectionReason = 'Projected payment cents are unavailable.'; break;
            }
            stockDrawn += funded; consumed += topup;
            projectedPayments.push({ id: event.id, date: row.date, scheduledDate: event.date,
              amount: (funded + topup) / 100, fromCurrentStock: funded / 100, fromProjectedTopups: topup / 100 });
          }
          // Unbacked costs can later be protected by a future native top-up.
          for (const payment of projectedRows.flatMap(p => p.payments || []).filter(p => p.date === row.date && !p.reserveFunded)) {
            const matches = knowledgeSim.events.filter(e => e.id === payment.id && e.date === payment.date
              && ['commitment', 'bill', 'reserve'].includes(e.kind));
            const take = savingsCents(payment.protectedConsumed);
            if (matches.length !== 1 || take == null) { projectionReason = 'A future top-up draw lacks one native expense.'; break; }
            consumed += take;
            if (take) projectedPayments.push({ id: payment.id, date: row.date, amount: take / 100,
              fromCurrentStock: 0, fromProjectedTopups: take / 100 });
          }
          const nativeCash = typeof row.balance === 'number' && Number.isFinite(row.balance) ? Math.round(row.balance * 100) : null;
          if (nativeCash == null || !Number.isSafeInteger(nativeCash)) { projectionReason = 'The native cash walk is unavailable.'; break; }
          const operating = nativeCash - contributions + consumed;
          const savings = savingsCents(savingsFunding.stock.amount, true) + contributions - consumed - stockDrawn;
          if (![operating, savings, operating + savings].every(Number.isSafeInteger) || savings < 0 || consumed > contributions) {
            projectionReason = 'The native location projection cannot conserve supported savings cents.'; break;
          }
          projectionDaily.push({ date: row.date, operatingCash: operating / 100, savingsCash: savings / 100,
            combinedHouseholdCash: (operating + savings) / 100, projectedContributions: contributions / 100,
            projectedDraws: (consumed + stockDrawn) / 100, nature: 'hypothetical-projection', trust: 'estimated' });
        }
        savingsFunding.timeline = projectionReason ? { ...projectionShell, status: 'unavailable', reason: projectionReason }
          : { ...projectionShell, status: 'ready', completeness: 'bounded', through: projectionEnd,
            nativeCashAuthority: 'Forecast.recommend', daily: projectionDaily, payments: projectedPayments,
            transfers: projectedRows.filter(row => row.contribution > 0).map(row => ({ date: row.payday,
              amount: row.contribution, nature: 'hypothetical-projection', trust: 'estimated', actionPermission: 'not-granted' })),
            payPeriods: projectedRows.map(row => ({ start: row.payday, end: row.through,
              projectedContribution: row.contribution, actualContribution: null,
              nature: 'hypothetical-projection', trust: 'estimated' })) };
        if (plan.savingsEarmarks?.allocationPolicy != null) for (const view of savingsFunding.periodViews) {
          if (view.role === 'current') continue;
          const projected = ['next', 'future'].includes(view.role);
          const topUp = projected ? savingsProjectedTopUp(view) : null;
          const ready = projected && topUp.ready;
          const rows = savingsFunding.rows.map(row => {
            const ids = [...savingsFunding.backing.items, ...savingsFunding.unresolved]
              .filter(item => row.members.includes(item.key)).map(item => item.id);
            const contribution = ready ? topUp.allocations.filter(part => ids.includes(part.id))
              .reduce((sum,part) => sum + savingsCents(part.amount),0) / 100 : null;
            return { ...withholdCommitmentCost(row, asOf), saved: null, savedTrust: 'unknown', needed: projected ? row.needed : null,
              neededTrust: projected ? row.neededTrust : 'unknown', neededRange: projected ? row.neededRange : null,
              thisPeriod: contribution, thisPeriodTrust: ready ? 'estimated' : 'unknown',
              remainingThisPeriod: null, actualContribution: null,
              // Never carry today's gap beside this period's unknown Saved.
              ...savingsStillToFund(projected ? row.needed : null, null) };
          });
          view.packet = { source: savingsFunding.source, asOf, currency: 'CAD', status: ready ? 'ready' : 'unavailable',
            actionPermission: 'not-granted', moneyMovementPermission: 'not-granted', rows,
            stock: { ...savingsFunding.stock, status: 'unavailable', amount: null },
            backing: { ...savingsFunding.backing, status: 'unavailable',
              // A completed period never borrows a later balance: a pool
              // observed after its last day is Unknown for it (#818, 5.9).
              ...(Array.isArray(savingsFunding.backing.pools) ? { pools: savingsFunding.backing.pools.map(pool =>
                projected || (typeof pool?.observedAsOf === 'string' && pool.observedAsOf <= view.end) ? pool
                  : { ...pool, observedCash: null, observedAsOf: null }) } : {}),
              items: savingsFunding.backing.items.map(item => ({ ...withholdCommitmentCost(item, asOf), saved: null,
                ...savingsStillToFund(item.needed, null) })) },
            unresolved: savingsFunding.unresolved.map(item => ({ ...withholdCommitmentCost(item, asOf),
              ...savingsStillToFund(item.needed, null) })),
            allocationDescription: projected ? 'Projected top-ups from this same opening. Actual saved and transfers in this future period are unknown.'
              : 'Historical saving evidence is unavailable. Current observed savings are not substituted into this earlier period.',
            period: { status: ready ? 'ready' : 'unavailable', kind: projected ? 'projected' : 'historical',
              basis: 'operating-surplus-before-proposals', start: view.start, end: view.end,
              trust: ready ? 'estimated' : 'unknown', proposal: ready ? topUp.contribution : null,
              actualSaved: null, allocations: ready ? topUp.allocations : [], cycleAllocations: ready ? topUp.allocations : [],
              reason: ready ? null : projected ? topUp.reason : 'Historical saved evidence is unknown.' } };
          if (projected) view.packet.plannedRequirements = savingsPlannedRequirements(
            savingsFunding, knowledgeSim.events, asOf, view);
          if (projected) view.packet.forecastClosing = closingSavings.get(view.end) || {
            status: 'unavailable', stock: null, items: [], rows: [], actualSaved: null,
            trust: 'unknown', start: view.start, end: view.end, asOf, currency: 'CAD',
            source: 'Forecast.recommend.savingsFunding', actionPermission: 'not-granted', moneyMovementPermission: 'not-granted',
            reason: 'This closing period lies beyond the supported native cash and income projection.' };
        }
      }
      return qualifyCoverageLoss(withholdCurrentOperatingClaims({
        ...(savingsFunding ? { savingsFunding } : {}),
        ...(cardMinimumState(plan, asOf, paydayOpts).status !== 'incumbent'
          ? { cardMinimumPayments: cardMinimumState(plan, asOf, paydayOpts) } : {}),
        ...(planOptions.scheduledAmounts
          ? { scheduledAmounts: planOptions.scheduledAmounts } : {}),
        ...(cardCoverageState(plan, asOf, paydayOpts).status !== 'incumbent'
          ? { cardPurchaseCoverage: cardCoverageState(plan, asOf, paydayOpts) } : {}),
        mode, weekly: mode === null || cardStrictEstimateBasis(walkCoverage) ? null : weeklyCap,
        ...(mode === null ? { weeklyReason: failedCheck.label } : {}),
        effectiveFrom, buffer: declaredPlanAmountOk(buffer) ? buffer : null, gap, sim: viewSim, zero: zeroSim,
        step: STEP,
        knowledge: {
          start: horizon.start, end: horizon.end, days: horizon.days,
          min: knowledgeSim.min, ending: knowledgeSim.ending,
          encumbered, freeCash,
        },
        view,
        fundingSequence: sequence,
        majorPlans: plans,
        planSpendPaydayFunding: savingsSchedule,
        savingsInventory: savingsInventoryWithCommitmentCost(plan, asOf, paydayOpts),
        plannedDebt: debt,
        infeasible: mode === 'infeasible' ? (failedCheck || protectedAtCap.first) : null,
        // Named joint-cash obligations already in `zero.events` on the next
        // payday and the following calendar day. Derived, not stored, and not
        // a second horizon: the weekly search and the balances are unchanged.
        nearBoundary: nearBoundaryObligations(zeroSim.events, asOf, payFloor),
        paydayAllocation: alloc,
        // Trust tags for the payday instruction shell (AMANDA SLICE 1).
        // Composed above from the incumbent allocation plus the buffer.
        paydayShellTrust,
        ...(Object.keys(paydayShellEstimateCause).length ? { paydayShellEstimateCause } : {}),
        currentPeriodAction: action,
        defaultView,
        // The next-period panel publishes a COMPLETE payday period (periodEnd
        // is the full period last day), so its unpaid-expense packet must be
        // the complete master walk (knowledgeSim), not the clipped display
        // slice (viewSim): a shortened display view must not drop unpaid
        // expenses from the full next-period leftover. PR #484 B1.
        nextPeriodView: planNextPeriodView(plan, asOf, action, plans,
          paydayOpts.debts || base.debts, knowledgeSim,
          withDalePayrollWalkAdjustment(paydayOpts, dalePayroll)),
        weekViews: planWeekViews(plan, asOf, plans,
          paydayOpts.debts || base.debts, viewSim,
          withDalePayrollWalkAdjustment(paydayOpts, dalePayroll)),
        pastPeriodViews,
        payPeriodViews: payPeriodTimelinePack.views,
        payPeriodTimeline: payPeriodTimelinePack.timeline,
        paydayCarryoverTrend: planPaydayCarryoverTrend(pastPeriodViews),
        categorySpendingTrends: categorySpendingTrends(base.periodHistory),
        // The options behind `sim`, so a caller overriding the weekly figure
        // re-simulates under the same assumptions instead of inventing its own.
        // Horizon is included so a page override still walks the master plan.
        simOptions: Object.assign({}, simOptions, {
          horizonDays: horizon.days, viewDays: view.days, viewStart: view.start,
        }),
        // The assumptions the household actually set, without the recovery the
        // engine derived from them. See where it is built, above.
        planOptions: planOptions,
        // Where the plan is tightest at the recommended level — the day that
        // stops the number being any larger. Taken from the master walk, not
        // the visible slice, so a January commitment can be the bind.
        binding: next.min,
        bindingIsReal: below(next.min.balance, buffer),
        holds: mode === null ? null : protectedAtCap.feasible,
      }, planOptions, plan), plan, asOf, planOptions, horizon.days, weeklyCap);
    }
  }

  /* ------------------------------------------ unallocated / free cash */
  // The Plan page ledger under "what the ending cash is actually for": convert
  // the monthly reserve into the forecast window, subtract the target buffer
  // and those reserves from ending cash, and say whether anything left is free
  // cash or is not spending money.
  //
  // `public/plan.js` used to decide this: `reserveMonthly * (windowDays /
  // (365.25 / 12))`, then `ending - buffer - reserves`, then `unallocated <= 0`
  // for the sentence. Halving that window conversion left `npm test` green —
  // the mutation B73 recorded, because no test could reach the page.
  //
  // The conversion is the calendar's own month: 365.25 / 12 days. A 91-day
  // window is 91 / (365.25 / 12) months of reserve, not a rounded 3. The
  // constant is written here rather than imported from WEEKS_PER_MONTH so a
  // test can re-derive 365.25 / 12 from the calendar and disagree.
  //
  // The leftover verdict is on the PUBLISHED cent, not on a bare float.
  // money2 formats the absolute value to two decimals; a leftover of four
  // tenths of a cent therefore prints $0.00. The old `unallocated > 0` still
  // called that "not spending money" — a sentence that claims leftover cash
  // beside a figure that says there is none. Half a cent of the engine's
  // EPSILON would miss the other side: 0.005 prints $0.01. So: round the
  // absolute value the way the page prints it, then restore the sign.
  function unallocatedCash(sim, budget, plan) {
    sim = sim || {};
    plan = plan || {};
    const income = incomeReconciliationState(plan, sim.start || plan.opening?.asOf);
    if (income.status === 'unavailable') return { status: 'unavailable', reason: income.reason,
      ending: null, buffer: sim.buffer, reserves: null, amount: null,
      id: 'unavailable', negative: null };
    const ending = sim.ending;
    if (typeof ending !== 'number' || !Number.isFinite(ending)) return {
      ending: null, buffer: sim.buffer, reserves: null, amount: null,
      id: 'unavailable', negative: null };
    const buffer = sim.buffer;
    // Cash held for uncovered card purchases is protected exactly as the
    // buffer is: the simulation's one cash floor (simulationCashFloor) owns
    // both. When that coverage is unknown, the protected amount is unknown,
    // so the remainder is withheld rather than overstated.
    if (sim.cardPurchaseCoverage && sim.cardPurchaseCoverage.status === 'unavailable') return {
      status: 'unavailable', reason: sim.cardPurchaseCoverage.reason,
      ending, buffer, cardPurchaseCash: null, reserves: null, amount: null,
      id: 'cardCoverageUnavailable', negative: null };
    const cardPurchaseCash = simulationCashFloor(sim) - buffer;
    const windowDays = plan.windowDays;
    const reserveMonthly = budget && budget.reserveMonthly != null ? budget.reserveMonthly : 0;
    const monthsInWindow = windowDays / (365.25 / 12);
    const reserves = reserveMonthly * monthsInWindow;
    const amount = ending - simulationCashFloor(sim) - reserves;
    const absCents = Math.round(Math.abs(Number(amount)) * 100);
    const hasFreeCash = amount > 0 && absCents > 0;
    return {
      ending, buffer, cardPurchaseCash, reserves, amount,
      id: hasFreeCash ? 'leftover' : 'none',
      negative: amount < 0 && absCents > 0,
    };
  }

  // A month of interest is a twelfth of the recorded annual figure. Compact
  // snapshot uses this for every facility together; Deep Dive uses it for the
  // mortgage line the period block used to hardcode. One conversion, both
  // callers — `/ 12` written twice would be a second calculation of the
  // same fact.
  // An Unknown annual figure has an Unknown month, never $0.
  function monthOfAnnual(annual) {
    return annual === null || annual === undefined ? null : annual / 12;
  }

  // Posted HELOC current vs the last monthly historical observation. The
  // published Plan tile rounds that delta to whole dollars (`money()`), so the
  // compact verdict follows that dollar: a $0.40 move prints $0, and calling
  // that "still growing" is the same contradiction the unallocated remainder
  // had at four tenths of a cent. Exact zero, and any delta that rounds to
  // zero dollars, is unchanged — not growth.
  function publishedDeltaId(delta) {
    const dollars = Math.round(Math.abs(Number(delta)));
    return dollars === 0 ? 'unchanged' : (delta > 0 ? 'growing' : 'falling');
  }

  function helocDebtRecord(debts) {
    return (debts || []).find(d => d.id === 'heloc') || null;
  }

  function helocVsPrior(debts, helocHistory) {
    const heloc = helocDebtRecord(debts);
    const history = helocHistory || [];
    const prior = history.length ? history[history.length - 1] : null;
    if (!heloc || heloc.balance == null || !prior || prior.v == null) return null;
    const delta = Number(heloc.balance) - Number(prior.v);
    return { delta, id: publishedDeltaId(delta) };
  }

  /* ------------------------------------------ compact snapshot */
  // The Plan page's small tiles: secured debt, monthly interest across every
  // facility, and whether the HELOC is still growing. `public/plan.js` used
  // to decide all three — sum secured balances, divide annual interest by
  // 12, subtract the last two HELOC history points and take `>= 0` as
  // "still growing". Changing `/ 12` to `/ 6` left `npm test` green — the
  // mutation B73 recorded, because no test could reach the page.
  //
  // Consumer debt on the same strip already reads the projected day-zero
  // figure (`today.consumer`); this function does not re-sum it. Revolving
  // headroom already belongs to `utilisation`.
  //
  // A month of interest is a twelfth of the annual figure the debt records
  // already carry. Current HELOC is the posted `debts.heloc` opening;
  // `helocHistory` is the prior monthly observation only. The published
  // tile rounds that delta to whole dollars (`money()`), so the verdict
  // follows that dollar.
  // A secured debt whose balance is Unknown makes the secured total Unknown
  // (null, with `securedUnknownCount`), never a sum that treats it as $0.
  function compactSnapshot(debts, helocHistory) {
    let secured = 0;
    let securedUnknownCount = 0;
    let annualInterest = 0;
    let interestUnknownCount = 0;
    for (const debt of debts || []) {
      if (debt.secured) {
        const balance = knownAmount(debt.balance);
        if (balance === null) securedUnknownCount++;
        else secured += balance;
      }
      const annual = knownAmount(debt.annualInterest);
      if (annual === null) interestUnknownCount++;
      else annualInterest += annual;
    }
    const monthlyInterest = interestUnknownCount ? null : monthOfAnnual(annualInterest);
    return {
      secured: securedUnknownCount ? null : secured,
      securedUnknownCount,
      monthlyInterest,
      interestUnknownCount,
      heloc: helocVsPrior(debts, helocHistory),
    };
  }

  /* ------------------------------------------ publication totals */
  // Deep Dive tiles, Records net-worth lines, the income footer, the
  // commitments total and the lacrosse verified total used to be stored
  // independently in `data.json` even though every input they need is
  // already a canonical row: debt balances and annual-interest figures,
  // asset values, income line totals, commitment item amounts, lacrosse
  // source amounts, and `Forecast.utilisation` for revolving headroom.
  // Those copies had already drifted. The stored "Credit left, everywhere"
  // tile was $1,415.95 against utilisation's $1,415.98 — three cents, and
  // the same disagreement the upcoming note and positions.csv had already
  // resolved by reading utilisation.
  //
  // This function is addition plus a call to utilisation. It does not
  // price a debt, project cash, or invent a second headroom rule. The
  // historical income footer monthly figure is total / capture window,
  // rounded to a dollar. That window is an evidence fact —
  // `data.incomeCaptureMonths`, beside the historical `income` rows, the
  // same shape `paypal.months` already uses. It is not derived from
  // `periods.json` `all.months` (19 calendar buckets labelled "18 months"):
  // those are spending buckets, including a partial current month, and are
  // not the income-observation denominator. Pages format the returned
  // numbers. data.json keeps the rows being summed.
  function publicationTotals(data) {
    data = data || {};
    const debts = withCardBalanceFreshness(data.debts || [], data.plan, data.plan && data.plan.opening && data.plan.opening.asOf);
    const staleCardBalances = staleCardBalanceList(debts);
    const assets = assetRows(data);
    let totalDebt = 0;
    let annualInterest = 0;
    let annualInterestExMortgage = 0;
    let helocLimit = null;
    // A debt balance or asset value that is Unknown makes every total that
    // depends on it Unknown (null) — the same rule the Credit page and the
    // figures report already follow. The counts let a page say why.
    let unknownDebtCount = 0;
    let unknownInterestCount = 0;
    let unknownInterestExMortgageCount = 0;
    for (const debt of debts) {
      const balance = knownAmount(debt.balance);
      if (balance === null) unknownDebtCount++;
      else totalDebt += balance;
      // An Unknown annual-interest figure makes the interest totals that
      // include that debt Unknown, the same rule as balances.
      const annual = knownAmount(debt.annualInterest);
      if (annual === null) {
        unknownInterestCount++;
        if (debt.id !== 'mortgage') unknownInterestExMortgageCount++;
      } else {
        annualInterest += annual;
        if (debt.id !== 'mortgage') annualInterestExMortgage += annual;
      }
      if (debt.id === 'heloc' && debt.limit != null) helocLimit = debt.limit;
    }
    const unknownAssetCount = assets.filter(a => a.value === null).length;
    const knownAssetTotal = assets.reduce((s, a) => s + (a.value === null ? 0 : a.value), 0);
    const assetTotal = unknownAssetCount ? null : knownAssetTotal;
    const debtTotal = unknownDebtCount ? null : totalDebt;
    const interestTotal = unknownInterestCount ? null : annualInterest;
    const interestTotalExMortgage = unknownInterestExMortgageCount ? null : annualInterestExMortgage;
    const incomeTotal = (data.income || []).reduce((s, row) => s + (row.total || 0), 0);
    const incomeMonths = Number(data.incomeCaptureMonths);
    const incomeWindow = incomeMonths > 0 && isFinite(incomeMonths) ? incomeMonths : null;
    const asOf = data.meta && data.meta.asOf || null;
    const commitmentRows = ((data.plan && data.plan.commitments) || [])
      .filter(c => !commitmentSettledBy(c, asOf));
    const commitmentsTotal = commitmentRows
      .reduce((s, item) => s + (item.amount || 0), 0);
    const commitmentItems = commitmentRows.map(c => ({
      id: c.id,
      what: c.label,
      when: c.date || c.when || 'TBD',
      amount: c.amount == null ? null : c.amount,
      amountMin: c.amountMin == null ? null : c.amountMin,
      amountMax: c.amountMax == null ? null : c.amountMax,
      confidence: c.confidence,
      adjustable: !!c.adjustable,
      note: c.note || '',
    }));
    const lacrosseVerified = ((data.lacrosse && data.lacrosse.sources) || [])
      .reduce((s, row) => s + (row.amount || 0), 0);
    const revolving = utilisation(debts, data.revolvingExtra, data.plan);
    const incomeLines = (data.income || []).map(row => Object.assign({}, row, {
      perMonth: historicalIncomePerMonth(row, incomeWindow),
    }));
    return {
      totalDebt: debtTotal,
      unknownDebtCount,
      annualInterest: interestTotal,
      annualInterestExMortgage: interestTotalExMortgage,
      unknownInterestCount,
      monthlyInterest: monthOfAnnual(interestTotal),
      monthlyInterestExMortgage: monthOfAnnual(interestTotalExMortgage),
      creditLeft: revolving.totalAvailable,
      revolvingFacilityCount: revolving.rows.length,
      assets: assetTotal,
      unknownAssetCount,
      financialAccountsOnly: assetTotal === null || debtTotal === null ? null : assetTotal - debtTotal,
      incomeTotal,
      incomePerMonth: incomeWindow ? Math.round(incomeTotal / incomeWindow) : null,
      incomeMonths: incomeWindow,
      commitmentsTotal,
      commitmentItems,
      lacrosseVerified,
      helocLimit,
      assetRows: assets,
      incomeLines,
      // Total debt, credit left and net position built on a stale card
      // balance are estimates; the stale cards are named.
      ...(staleCardBalances.length ? { totalDebtTrust: 'estimated', creditLeftTrust: 'estimated',
        financialAccountsOnlyTrust: 'estimated', staleBalances: staleCardBalances } : {}),
    };
  }

  /* ------------------------------------------ published spending type */
  // Mixed essential+discretionary source types cannot publish as either class.
  // `scripts/periods.js` used to keep the first event's type and then add later
  // events into that row, so Health could read as essential only because a
  // medical merchant happened to be encountered first. The existing `unknown`
  // type already means "no clean essential/discretionary story".
  function publishedSpendType(types) {
    const unique = [];
    (types || []).forEach(t => {
      if (t && unique.indexOf(t) < 0) unique.push(t);
    });
    if (unique.length === 0) return null;
    if (unique.length === 1) return unique[0];
    return 'unknown';
  }

  function rollupSpending(events) {
    const byCat = {};
    (events || []).forEach(e => {
      const label = e.category || e.label;
      if (!label) return;
      const amount = e.amount != null ? Number(e.amount) : Number(e.total);
      if (!byCat[label]) byCat[label] = { total: 0, types: [] };
      byCat[label].total += amount || 0;
      if (e.type && byCat[label].types.indexOf(e.type) < 0) {
        byCat[label].types.push(e.type);
      }
    });
    return Object.keys(byCat).map(label => {
      const v = byCat[label];
      const row = {
        label,
        total: Math.round(v.total * 100) / 100,
        type: publishedSpendType(v.types),
      };
      if (v.types.length > 1) row.types = v.types.slice().sort();
      return row;
    }).sort((a, b) => b.total - a.total);
  }

  /* ------------------------------- what the plan is, read one way, once ---- */
  // The two household-facing verdicts at the top of the Plan page — the status
  // band and the mission sentence — are decided from the same four facts: the
  // opening gap, whether it can be funded, the weekly figure in force, and the
  // simulation being shown at it. They are computed HERE, once, and both
  // verdicts consume the result.
  //
  // That is the whole point of this function. `public/plan.js` used to work
  // `fundingShort` and `overrideBreaches` out for itself, hand-copying `below()`
  // and EPSILON as `sim.min.balance < sim.buffer - 0.005`, while the mission
  // computed the same two predicates in here from the same inputs. Two copies
  // of one judgement is not a style problem: the mission recommended
  // $1,500/week against a −$809 low precisely because only one of the two had
  // been conditioned on whether the gap could be funded. A copy cannot be kept
  // in step by care, so there is no longer a copy.
  function unavailablePlanIncome(plan, asOf) {
    const income = incomeReconciliationState(plan, asOf);
    return income.status === 'unavailable' ? income : null;
  }
  // The simulation being shown, when Forecast deliberately withheld its cash
  // walk (status 'unavailable', e.g. a sent card minimum whose cash inclusion
  // is unconfirmed). Its nulled low and ending are not figures to classify.
  function shownSimUnavailable(advice, opts) {
    const sim = opts?.sim || advice?.sim;
    if (sim?.status === 'unavailable') return { reason: sim.reason };
    return advice?.mode === null && advice.weeklyReason ? { reason: advice.weeklyReason } : null;
  }
  function publishedIncomeUncertainty(advice, opts) {
    return [advice?.incomeReconciliation, advice?.sim?.incomeReconciliation,
      opts?.sim?.incomeReconciliation].find(row => row?.status === 'unavailable') || null;
  }
  function planContext(advice, opts) {
    opts = opts || {};
    advice = advice || {};
    const recommended = advice.weekly;
    const override = opts.weeklyOverride != null ? opts.weeklyOverride : null;
    const weekly = override != null ? override : recommended;
    // The simulation actually on screen: the household's own weekly setting
    // when it has one, the recommended run otherwise.
    const sim = opts.sim || advice.sim || null;
    const gap = advice.gap || null;
    const funding = advice.funding || null;
    return {
      recommended, override, weekly, sim, gap, funding,
      // Reachable at all: every usable source combined against the gap.
      fundingShort: !!(funding && !funding.feasible),
      // A weekly figure the household chose, which the projection does not
      // support. Measured on the simulation actually being shown, so the figure
      // judged is the figure displayed.
      // Held to the walk's full floor (#1721), as the recommendation is: the
      // bare buffer let a setting spend card purchases Bills still holds.
      overrideBreaches: override != null && !!sim && below(sim.min.balance, simulationCashFloor(sim)),
    };
  }

  /* -------------------------------------------------------- the status band */
  // The verdict at the top of the Plan page: which of eight conclusions the
  // household reads about the next 13 weeks, and the figures inside it.
  //
  // `public/plan.js` used to decide this, and it was the most prominent
  // financial judgement on the site that no test could reach — a mutation
  // moving the dip threshold to `sim.buffer / 2`, or the negative test to
  // `balance < 500`, left `npm test` green.
  //
  // The order is the decision, and each step earns its place:
  //
  //   0. RECOMMEND ALREADY MARKED THE PROTECTED PLAN INFEASIBLE. Copied from
  //      advice.infeasible so the band cannot read "on plan" beside that.
  //   1. A GAP NO SOURCE CAN REACH outranks everything else. At that buffer the
  //      floor sits below it whatever the household spends, so naming a weekly
  //      figure would blame spending for something spending cannot fix.
  //   2. A WEEKLY FIGURE THE HOUSEHOLD SET that breaches the buffer is the
  //      headline next, whatever else is true about the gap. Reporting "cover
  //      the gap and hold this spending" described a plan running $809
  //      negative.
  //   3. A GAP NO SINGLE SOURCE COVERS, because "move money across" is a
  //      different instruction when it takes two accounts and part of it is
  //      borrowed.
  //   4. AN ORDINARY OPENING GAP — a timing problem, not a shortage across the
  //      window, and it is worth saying which.
  //   5. GOING NEGATIVE, then 6. DIPPING BELOW THE BUFFER, then 7. ON PLAN.
  //
  // Buffer comparisons use `below`, the engine's own convention, and so does
  // the first-breach date. Going negative uses it too (`below(x, 0)`), so a
  // balance a hair under $0 from float noise is not overdrawn on one fact and
  // on plan on another; a cent overdrawn is still overdrawn. The page's copy mixed the two: it compared the dip against a
  // bare `sim.min.balance < sim.buffer` while testing the override breach
  // against `sim.buffer - 0.005`, so a float landing a ten-thousandth of a cent
  // under the buffer published "Tight — projected to dip to $500 … below the
  // $500 target buffer" — a sentence contradicting itself in its own clause,
  // beside a mission saying the plan held. `test-status-band.js` proves that
  // case directly.
  //
  // The result is structured: an `id` naming the verdict, and only the figures
  // that verdict was decided from. Money, dates, wording, colour and HTML are
  // presentation and stay on the page, exactly as they do for `mission`.
  function planStatus(advice, opts) {
    const income = publishedIncomeUncertainty(advice, opts);
    if (income) return { id: 'unavailable', status: 'unavailable', reason: income.reason };
    const walk = shownSimUnavailable(advice, opts);
    if (walk) return { id: 'unavailable', status: 'unavailable', reason: walk.reason };
    const { gap, funding, fundingShort, overrideBreaches, weekly, recommended, sim }
      = planContext(advice, opts);
    // Every verdict reads the buffer, the low or the ending off the simulation
    // being shown. Without one the unfunded verdict would still render — and
    // publish "unfunded at a $0 buffer", a wrong figure rather than a failure.
    // Throw instead of assuming one.
    if (!sim) throw new Error('planStatus requires the simulation being shown');
    const buffer = sim.buffer;
    const gapAmount = gap ? gap.amount : 0;
    const daily = sim.daily || [];

    // Recommend already decided the protected master plan cannot work.
    // Surface that here so the band cannot read "on plan" beside payday
    // INFEASIBLE. Figures are copied from advice.infeasible; nothing is
    // re-derived.
    if (advice.mode === 'infeasible' && advice.infeasible) {
      const fail = advice.infeasible;
      return {
        id: 'infeasible',
        kind: fail.kind,
        date: fail.date,
        shortfall: fail.shortfall,
        label: fail.label,
        buffer,
      };
    }

    if (gap && fundingShort) {
      return { id: 'unfunded', gapAmount, floorDate: gap.floorDate,
        allocated: funding.allocated, shortfall: funding.shortfall, buffer };
    }
    if (overrideBreaches && (gap || below(buffer, simulationCashFloor(sim)))) {
      // #1721: with no gap, a setting that spends the card purchases Bills
      // still holds (a floor above the buffer) does not work either. Without a
      // floor above the buffer, a breach with no gap stays a dip verdict below.
      // From the funding date onward, matching how the floor is measured — the
      // days before it are the acknowledged squeeze, not a consequence of the
      // spending setting being tested here.
      const firstBad = gap ? daily.find(p => p.date >= gap.date && below(p.balance, buffer)) : null;
      return { id: 'overrideBreach', weekly, recommended, gapAmount: gap ? gapAmount : null,
        goesNegative: below(sim.min.balance, 0),
        low: sim.min.balance, lowDate: sim.min.date,
        firstBelowBuffer: firstBad ? firstBad.date : null };
    }
    if (gap && funding && funding.needsCombination) {
      // `needsCombination` says the RANKED ALLOCATION used more than one
      // source. It does not say no single source could have covered the gap,
      // and the two are not the same: rank 1 holding $500 and rank 2 holding
      // $1,500 against a $1,000 gap fills $500 + $500, so the allocation takes
      // two while the second source covers the whole thing alone.
      //
      // The band claimed the stronger fact. Beside a source card reading
      // "Covers the whole $1,000" — decided from this same funding result —
      // that is the cross-surface contradiction this whole move exists to end,
      // reappearing inside the engine that was supposed to end it. So the
      // verdict consumes the per-source coverage it already computes, and says
      // only what the allocation proves.
      const noSingleSourceCovers = !(funding.sources || [])
        .some(s => s.verdict === 'covers');
      return { id: 'combination', gapAmount, floorDate: gap.floorDate,
        parts: funding.parts, borrowed: funding.borrowed, noSingleSourceCovers,
        weekly, effectiveFrom: advice.effectiveFrom, ending: sim.ending };
    }
    if (gap) {
      return { id: 'gap', gapAmount, floorDate: gap.floorDate,
        preIncomeOut: gap.preIncomeOut,
        weekly, effectiveFrom: advice.effectiveFrom, ending: sim.ending };
    }
    if (below(sim.min.balance, 0)) {
      const firstNeg = daily.find(p => below(p.balance, 0));
      return { id: 'negative', firstNegative: firstNeg ? firstNeg.date : null,
        low: sim.min.balance, lowDate: sim.min.date };
    }
    if (below(sim.min.balance, buffer)) {
      return { id: 'belowBuffer', low: sim.min.balance, lowDate: sim.min.date,
        buffer, ending: sim.ending, end: sim.end };
    }
    return { id: 'onPlan', ending: sim.ending, buffer,
      low: sim.min.balance, lowDate: sim.min.date };
  }

  /* ------------------------------------------------------------ the mission */
  // The sentence at the top of the Plan page: what the household is being told
  // to do about the next 13 weeks, and in what order.
  //
  // `public/plan.js` used to decide this. It read the recommendation, the debt
  // walk and the household's own weekly setting, chose which instructions
  // applied and composed the sentence — which made the most prominent financial
  // instruction on the site the one decision the node suite could not reach.
  // The selection lives here now, and the page formats what it is handed.
  //
  // The order is part of the decision, not a layout choice:
  //
  //   1. THE MONEY THAT IS NOT THERE. An opening timing gap comes first,
  //      because nothing later in the window matters until the payments in
  //      front of it can clear. When every usable source combined cannot reach
  //      it, the instruction is to find money beyond them or lower the buffer,
  //      rather than to cover a gap that cannot be covered.
  //   2. A FACILITY ALREADY OVER ITS LIMIT. That is charged for today, not
  //      forecast, so it is named before anything the window predicts.
  //   3. SPENDING — and only where spending is a remedy. When the gap cannot
  //      be funded the floor sits below the buffer whatever the household
  //      spends, so NO weekly figure is instructed at all: the mission once
  //      recommended $1,500/week against a −$809 low, because only the status
  //      band had been conditioned on whether the gap could be funded.
  //      Where the household has set its own weekly figure and the projection
  //      breaches the buffer at it, the instruction is to cut to the supported
  //      figure, and it names the figure that does not hold.
  //   4. OBLIGATIONS ALREADY KNOWN AT THE NEXT PAYDAY BOUNDARY. Current
  //      surplus is not free to put at debt until those named joint-cash
  //      outflows — already in the recommend event stream — have been shown.
  //      The mission names them; it does not re-price the weekly cap.
  //   5. WHAT THE SURPLUS IS FOR. A HELOC crossing its own limit inside the
  //      window outranks paying down a card, because that crossing happens on
  //      capitalised interest alone — no one has to borrow another dollar for
  //      it. Absent that, the surplus goes at the most expensive card.
  //
  // Inputs are results this engine has already produced: `advice` from
  // `recommend` and `debtProj` from `projectDebts`. `opts.weeklyOverride` is
  // the household's own weekly setting or null, and `opts.sim` is the
  // simulation being shown at that setting — the recommended one by default.
  //
  // The result is structured. Each part carries the figures it was decided
  // from and nothing else; money and date formatting are presentation and stay
  // on the page. A part the page has no wording for is a rendering failure,
  // which is why `test-mission.js` checks the two sides still agree.
  // Facilities over their limit TODAY — the opening mark of the debt walk,
  // not a later snapshot, and not a crossing the window predicts. The mission
  // and the phase titles both ask this; they must not each filter the mark.
  function debtsOverLimitToday(debtProj) {
    const opening = ((debtProj && debtProj.marks) || []).find(m => m.day === 0);
    return (opening ? opening.debts : []).filter(x => x.overLimit);
  }
  // The day the HELOC actually crosses. Reading this off the 30-day marks
  // reports the next snapshot after a month-end capitalisation — a different
  // month, and on the wrong side of the plan's own deadline. A facility
  // already over its limit at the start is a different fact.
  function helocLimitCrossing(debtProj) {
    return ((debtProj && debtProj.crossings) || [])
      .find(c => c.id === 'heloc' && !c.alreadyOver) || null;
  }

  function mission(advice, debtProj, opts) {
    const income = publishedIncomeUncertainty(advice, opts);
    if (income) return { status: 'unavailable', reason: income.reason, parts: [] };
    const walk = shownSimUnavailable(advice, opts);
    if (walk) return { status: 'unavailable', reason: walk.reason, parts: [] };
    debtProj = debtProj || {};
    const { recommended, weekly, sim, gap, funding, fundingShort, overrideBreaches }
      = planContext(advice, opts);

    // Recommend already decided the protected master plan cannot work.
    // weekly = 0 is the failure sentinel, not a feasible cap, so holdSpending
    // and surplusToCard would tell the household to spend and save as if the
    // plan held. Copy the failing constraint; do not re-derive it.
    if (advice.infeasible && advice.mode === 'infeasible') {
      const fail = advice.infeasible;
      return {
        parts: [{
          id: 'infeasible',
          kind: fail.kind,
          date: fail.date,
          shortfall: fail.shortfall,
          label: fail.label,
        }],
      };
    }

    const overLimitToday = debtsOverLimitToday(debtProj);
    const helocCrossing = helocLimitCrossing(debtProj);

    const parts = [];
    if (gap && fundingShort) {
      parts.push({ id: 'fundingShortfall', shortfall: funding.shortfall });
    } else if (gap) {
      parts.push({ id: 'coverGap', amount: gap.amount, by: gap.date });
    }
    if (overLimitToday.length) {
      parts.push({ id: 'overLimit',
        debts: overLimitToday.map(x => ({ id: x.id, label: x.label })) });
    }
    if (!fundingShort) {
      parts.push(overrideBreaches
        ? { id: 'cutSpending', supported: recommended, unsupported: weekly }
        : { id: 'holdSpending', weekly });
    }
    const nearBoundary = advice.nearBoundary;
    if (nearBoundary && nearBoundary.items && nearBoundary.items.length) {
      parts.push({
        id: 'nearBoundary',
        payday: nearBoundary.payday,
        until: nearBoundary.until,
        total: nearBoundary.total,
        count: nearBoundary.items.length,
        items: nearBoundary.items.map(x => ({ id: x.id, label: x.label })),
      });
    }
    parts.push(helocCrossing
      ? { id: 'helocLimit', date: helocCrossing.date }
      : { id: 'surplusToCard' });

    return { parts };
  }

  /* -------------------------- phase titles and the risk list */
  // The Plan page's three phase headings, the body that depends on which
  // side of a comparison the window is on, and which risks the household
  // is shown. `public/plan.js` used to decide all of that — `gap` vs none
  // for 0–30, `overToday.length` for 31–60, `day90.consumer < today.consumer`
  // for 61–90, `helocBreach.day <= 60` for the HELOC sentence, and then
  // which risks appear plus `transferMonthly * 3`, the estimated-commitment
  // total and `helocDrawn`. Flipping the 61–90 comparison and changing
  // `* 3` to `* 2` left `npm test` green — ALL 21 SUITES PASSED — because
  // no test could reach the page.
  //
  // This is a coordinator, not a second debt walk or a second deadline.
  // Over-limit-today and the HELOC crossing are the same helpers the
  // mission already uses. The Amanda figure is `amandaHouseholdIncomeDeadline`'s
  // combined salary amount and `neededBy`; the three-month impact is the page's
  // `amount * 3`, which on the published 91-day window equals the already-computed
  // `ending - endingWithout`. The HELOC draw is `drawnOn(funding, 'heloc')`,
  // the same sum the HELOC alternative prices. Telecom `planned` is the
  // category `budgetBreakdown` already built. The page formats; it does
  // not compare.
  //
  // `opts.transfer` is the `amandaHouseholdIncomeDeadline` result the page
  // already ran (with `notBefore` set to the gap date). `opts.alternatives` is the
  // `counterfactuals` result already on screen. Re-running either here
  // would be a second decision system.
  function planPhases(plan, advice, debtProj, opts) {
    const income = publishedIncomeUncertainty(advice, opts)
      || unavailablePlanIncome(plan, advice?.asOf || advice?.sim?.start || plan?.opening?.asOf);
    if (income) return { status: 'unavailable', reason: income.reason, phases: [], risks: [] };
    opts = opts || {};
    plan = plan || {};
    debtProj = debtProj || {};
    const { gap, funding, fundingShort, weekly, sim } = planContext(advice, opts);
    if (!sim) throw new Error('planPhases requires the simulation being shown');

    const marks = debtProj.marks || [];
    const markOn = day => marks.find(m => m.day === day) || marks[marks.length - 1] || null;
    const today = markOn(0);
    const d30 = markOn(30);
    const d60 = markOn(60);
    const day90 = marks.length ? marks[marks.length - 1] : null;
    const overToday = debtsOverLimitToday(debtProj);
    const helocCrossing = helocLimitCrossing(debtProj);
    const cashAt = date => {
      const p = (sim.daily || []).find(x => x.date === date);
      return p ? p.balance : postedHouseholdChequingCash(plan);
    };

    const openingId = fundingShort ? 'unfunded' : (gap ? 'coverGap' : 'holdBuffer');
    const consumerNow = today ? today.consumer : 0;
    const consumer60 = d60 ? d60.consumer : 0;
    const consumerFell = day90 && today ? day90.consumer < today.consumer : false;
    const consumerDownAt60 = d60 && today ? d60.consumer < today.consumer : false;
    const helocInPhase = !!(helocCrossing && helocCrossing.day <= 60);

    const phases = [
      {
        rangeId: '0-30',
        titleId: gap ? 'coverGap' : 'holdBuffer',
        id: openingId,
        weekly,
        gapAmount: gap ? gap.amount : 0,
        gapDate: gap ? gap.date : null,
        shortfall: funding ? funding.shortfall : 0,
        cashAt30: cashAt(d30 && d30.date),
        date30: d30 ? d30.date : null,
      },
      {
        rangeId: '31-60',
        titleId: overToday.length ? 'overLimit' : 'relievePressure',
        id: overToday.length ? 'overLimit' : 'relievePressure',
        consumerMove: consumer60 == null || consumerNow == null ? null : Math.abs(consumer60 - consumerNow),
        consumerDirection: consumer60 == null || consumerNow == null ? null : (consumerDownAt60 ? 'down' : 'up'),
        consumer60,
        headroom60: d60 ? d60.headroom : 0,
        helocInPhase,
        helocDate: helocInPhase ? helocCrossing.date : null,
      },
      {
        rangeId: '61-90',
        // No direction is claimed from an unknown consumer total.
        titleId: consumerNow == null || !day90 || day90.consumer == null ? 'consumerUnknown'
          : consumerFell ? 'surplusToPrincipal' : 'stopGrowth',
        id: consumerNow == null || !day90 || day90.consumer == null ? 'consumerUnknown'
          : consumerFell ? 'surplusToPrincipal' : 'stopGrowth',
        ending: sim.ending,
        buffer: sim.buffer,
      },
    ];

    const risks = [];
    const transfer = opts.transfer || null;
    if (transfer && transfer.amount > 0) {
      const windowImpact = transfer.amount * 3;
      risks.push({
        id: transfer.neededBy ? 'amandaRequired' : 'amandaOptional',
        amount: transfer.amount,
        windowImpact,
        neededBy: transfer.neededBy || null,
      });
    }

    const disabled = new Set(opts.disabled || []);
    const opening = (sim && sim.start)
      || (sim && sim.daily && sim.daily[0] && sim.daily[0].date)
      || null;
    const estimated = (plan.commitments || []).filter(c =>
      c.confidence === 'estimated' && !disabled.has(c.id)
      && !commitmentSettledBy(c, opening));
    if (estimated.length) {
      risks.push({
        id: 'estimatedCommitments',
        count: estimated.length,
        total: estimated.reduce((s, c) => s + c.amount, 0),
        labels: estimated.map(c => c.label),
      });
    }

    if (helocCrossing) {
      const drawn = drawnOn(funding, 'heloc');
      const helocObl = (plan.obligations || []).find(o => o.id === 'heloc');
      const drawAlt = ((opts.alternatives && opts.alternatives.gapFundingAlternatives) || [])
        .find(a => a.debtId === helocCrossing.id) || null;
      risks.push({
        id: drawn > 0 ? 'helocDrawn' : 'helocNoDraw',
        date: helocCrossing.date,
        drawn,
        // Rows without a schedule keep the incumbent regular amount exactly.
        // A scheduled row names the cycle at the crossing, with its own
        // confidence and date, so the copy never states another cycle's term.
        ...(helocObl && obligationHasAmountSchedule(helocObl)
          ? ((cycle) => ({ monthlyInterest: cycle.amount, monthlyInterestCycleDate: cycle.date,
            monthlyInterestConfidence: cycle.confidence }))(obligationNamedCycle(helocObl, opening, helocCrossing.date))
          : { monthlyInterest: helocObl ? obligationCycleAmount(helocObl) : 0 }),
        alternative: drawAlt && drawAlt.applies
          ? {
              displaces: drawAlt.displaces,
              alternateDate: drawAlt.alternateCrossing.date,
            }
          : null,
      });
    }

    const later = (debtProj.crossings || []).filter(c =>
      !c.alreadyOver && c.id !== 'heloc');
    for (const c of later) {
      risks.push({
        id: 'facilityCrossing',
        debtId: c.id,
        label: c.label,
        date: c.date,
        ...(c.onOrBefore ? { onOrBefore: true } : {}),
      });
    }

    const telecom = ((opts.budget && opts.budget.categories) || [])
      .find(c => c.id === 'telecom');
    if (telecom && telecom.planned > 0) {
      risks.push({
        id: 'telecomUnrouted',
        planned: telecom.planned,
      });
    }

    return { phases, risks };
  }

  /* ------------------------------------------ what the next move achieves */
  // The line under **What happens after** on the Plan page: what completing the
  // first written action does to the window the household is looking at.
  //
  // `public/plan.js` used to decide this, and it is the decision B73 recorded
  // as item 5. The page compared `plan.actions[0].amount` against the current
  // gap with its own hand-copied half-cent (`first.amount + 0.005 >=
  // fundingGap`), subtracted the two to get the uncovered remainder, and then
  // chose between five household-facing outcomes from that comparison, the
  // status verdict, the due date and the funding plan. Mutating the comparison
  // to `>= fundingGap / 2` left `npm test` green — the mutation B73's table
  // records, reproduced on this branch before the move.
  //
  // WHY THE COMPARISON IS THE POINT. The action's amount is a FIXED figure
  // authored by hand in `data.json`, sized for the default buffer. The gap is
  // dynamic: raise the target buffer and the same $1,050 action that covers a
  // $1,043.16 gap does not come close to a $2,043.16 one. So the outcome is
  // judged against THE CURRENT GAP — never against the default buffer, a cached
  // gap, the existence of an action, or the amount the action was sized for.
  // Judging it any other way publishes "the buffer is restored" over figures
  // that do not restore it.
  //
  // The order is the decision:
  //
  //   1. A GAP NO SOURCE CAN REACH. The action cannot restore a buffer that
  //      nothing available restores, so it is honest about helping without
  //      being enough, and quotes the shortfall rather than a recovery.
  //   2. FUNDABLE, BUT NOT BY THIS ACTION ALONE. What it covers, what is left,
  //      and the supported weekly figure once the rest is found. This outranks
  //      the override verdict deliberately: quoting the unsafe weekly setting
  //      here made the override warning unreachable whenever the fixed action
  //      fell short of the gap, which is exactly when a raised buffer puts it
  //      there. The override is named inside this outcome instead.
  //   3. THE ACTION RESTORES THE GAP, BUT THE HOUSEHOLD'S OWN WEEKLY SETTING
  //      STILL BREACHES. The gap clearing does not make an unsupported spending
  //      level supported.
  //   4. THE ACTION RESTORES THE GAP IN TIME, and the plan on screen continues.
  //      "In time" is the action's due date against the gap's date — an action
  //      landing after the money is needed does not clear that day's payments.
  //   5. NO APPLICABLE OPENING-GAP OUTCOME — no gap, or an action that covers
  //      one but is not due in time — so the window's own ending is what there
  //      is to say.
  //
  // `planStatus` is called here rather than accepted as an argument. Both
  // verdicts are rendered in the same card stack from the same `advice`, and a
  // caller free to pass a different status could publish "the buffer is
  // restored" beside a band saying the gap cannot be funded. Computing it from
  // the same inputs makes that disagreement impossible rather than unlikely.
  //
  // The result is structured: an `id` naming the outcome, the action record it
  // was decided about, and only the figures that outcome was decided from.
  // Money, dates and sentences are presentation and stay on the page, exactly
  // as they do for `mission` and `planStatus`.
  function nextMove(plan, advice, opts) {
    const income = publishedIncomeUncertainty(advice, opts)
      || unavailablePlanIncome(plan, advice?.asOf || advice?.sim?.start || plan?.opening?.asOf);
    if (income) return { id: 'unavailable', status: 'unavailable', reason: income.reason };
    const walk = shownSimUnavailable(advice, opts);
    if (walk) return { id: 'unavailable', status: 'unavailable', reason: walk.reason };
    const action = (resolveActions(plan, opts && opts.debts, opts && opts.extraFacilities)[0]) || null;
    if (!action) return null;
    const { gap, funding, weekly, recommended, sim, overrideBreaches }
      = planContext(advice, opts);
    // Every outcome reads the buffer, the low or the ending off the simulation
    // being shown. Without one this would still render, and publish a recovery
    // against a $0 buffer — a wrong figure rather than a failure. Throw, the
    // same way `planStatus` does.
    if (!sim) throw new Error('nextMove requires the simulation being shown');
    const status = planStatus(advice, opts);
    const buffer = sim.buffer;
    const gapAmount = gap ? gap.amount : 0;
    const amount = action.amount != null ? action.amount : null;
    // `atLeast` is the engine's own half-cent convention — the same one the
    // per-source funding verdicts stop on — not a new boundary. The page's
    // `+ 0.005` was a copy of it, and a copy cannot be kept in step by care.
    const covers = !!gap && amount != null && atLeast(amount, gapAmount);
    // COVERAGE IS NOT RESTORATION. Money that arrives after the day it is
    // needed does not clear that day's payments, so restoring the gap takes
    // both: an amount that reaches it, and a due date on or before it.
    //
    // The two used to be tested in different places — `restored` checked the
    // date, the override outcome did not — so an action that covered the gap,
    // fell due after it, and sat under a weekly setting the forecast does not
    // support published "the $623.00 clears on 12 August and the buffer is
    // restored" over money that arrives eight days late. The required review
    // found it on this head. The legacy page had the same ordering, and it is
    // corrected here rather than carried across: this is the move that makes
    // this decision an authority, and an authority may not publish that.
    const inTime = !!(gap && action.due && action.due <= gap.date);
    const restoresGap = covers && inTime;

    if (status.id === 'unfunded') {
      // `planStatus` only reaches this verdict on a gap no source can fund, so
      // the gap and the funding result are both present here by construction.
      return { id: 'unfunded', action,
        gapAmount, shortfall: funding.shortfall, buffer };
    }
    if (gap && !covers) {
      // An action with NO amount covers nothing of the gap, so the whole gap
      // remains. The page returned 0 here — "leaving $0.00 still to find"
      // inside the same sentence as "of the $1,043.16 needed", two published
      // figures contradicting each other. An unpriced action is a shape
      // `data.json` allows and the card head already renders.
      return { id: 'partial', action, actionAmount: amount,
        gapAmount, remainder: gapAmount - (amount || 0), buffer,
        // Named only when the allocation actually takes more than one source.
        parts: funding && funding.needsCombination ? funding.parts : null,
        recommended, effectiveFrom: advice.effectiveFrom,
        // The weekly setting is unsupported, and the household is told so here
        // because outcome 3 is unreachable while the action falls short.
        overrideUnsupported: status.id === 'overrideBreach',
        weekly, low: sim.min.balance };
    }
    // Both of the next two outcomes open by saying the buffer is restored, so
    // both are gated on the action actually restoring it.
    if (restoresGap && status.id === 'overrideBreach') {
      return { id: 'overrideBreach', action,
        dueOnGapDay: gap.dueOnGapDay, gapDate: gap.date,
        weekly, low: sim.min.balance, lowDate: sim.min.date, recommended };
    }
    if (restoresGap) {
      return { id: 'restored', action,
        dueOnGapDay: gap.dueOnGapDay, gapDate: gap.date,
        effectiveFrom: advice.effectiveFrom, weekly };
    }
    // Nothing about the opening gap can be claimed, so what is left to report
    // is the projected window against the buffer — and it has to say which side
    // of it the window lands on. "Finishes with $X instead of breaching the
    // buffer" was unconditional, which is false of any run that does breach:
    // reachable before this change with no gap and an unsupported weekly
    // setting, and reachable by this change's own routing, since a covering
    // action that arrives late now lands here.
    //
    // `overrideBreaches` rather than the status verdict: `planStatus` only
    // reaches `overrideBreach` when there IS a gap, and this outcome is the one
    // that also serves plans without one. A weekly figure the household set and
    // the projection does not support is said either way.
    return { id: 'windowEnding', action, ending: sim.ending, buffer,
      breaches: below(sim.min.balance, buffer),
      low: sim.min.balance, lowDate: sim.min.date,
      // Why there is no opening-gap outcome, when the reason is the timing
      // rather than the amount. The household is looking at an action large
      // enough to close the gap; leaving that unexplained here reads as though
      // the gap were not the point.
      coversButLate: covers && !inTime,
      actionAmount: amount, gapAmount, actionDue: action.due || null,
      gapDate: gap ? gap.date : null, dueOnGapDay: gap ? gap.dueOnGapDay : 0,
      overrideUnsupported: overrideBreaches, weekly, recommended };
  }

  return {
    currentPeriodAction, OWNER_HIGHEST_INTEREST_POLICY, paydayExtraDebtAbsorbable, PAYDAY_PROBE_ID, paydayMasterOpts,
    paydayProbeOpts, paydayPlanCheck, paydayBoundaryGuess, maxFeasiblePaydayRemoval, PROTECTED_PATH_IDENTITY,
    protectedPathUnavailable, PENDING_CASH_FLOOR_BASIS, protectedPathPacket, plannedDalePaydayNote,
    projectedDaleOccurrenceNet, dalePayrollEventOn, dalePayrollRepresented, retainedPrePaydayBillsBase,
    prePaydayBillsAccountCash, plausibleUnrecognisedDaleDeposit, knownHouseholdCashAccount, sameDayRefundCategory,
    sameDayInflowPositivelyNonIncome, sameDayNonPayrollBillsDelta, householdCurrentBalance, paydayAllocation,
    liveSameDayPaydayStock, withholdPaydayBalanceAllocationClaims, withholdBudgetTargetAllocationClaims,
    withholdIncomeAllocationClaims, withholdScheduledAmountAllocationClaims, withholdOpeningCashAllocationClaims,
    withholdFutureCostAndLiquidityClaims, withholdAllocationClaims, STEP, recommendWeekly, nearBoundaryObligations,
    qualifyCoverageLoss, estimateUnconfirmedOpeningPeriod, withholdEstimatedPeriod, withholdPurchaseTwinClaims,
    withholdCurrentOperatingClaims, budgetPeriodProgress, budgetBillHasPostedActual, budgetBillPostedLink,
    BANK_CHECK_BALANCE_ASSUMPTION_PROVEN, BANK_CHECK_ACCOUNTS, BANK_CHECK_LABELS, BANK_CHECK_REASONS,
    bankCheckUnavailable, periodBankCheck, publishBudgetPeriodBankCheck, publishBudgetBillDisplayTrust,
    publishBudgetPeriodProgress, savingsClosingWalks, paydayScheduleUnavailable, withholdBudgetPeriodFunding,
    publishBudgetPeriodFunding, publishBudgetPeriodFundingCore, recommend, unallocatedCash, monthOfAnnual,
    publishedDeltaId, helocDebtRecord, helocVsPrior, compactSnapshot, publicationTotals, publishedSpendType,
    rollupSpending, unavailablePlanIncome, shownSimUnavailable, publishedIncomeUncertainty, planContext, planStatus,
    debtsOverLimitToday, helocLimitCrossing, mission, planPhases, nextMove,
  };
});
