'use strict';
/* Forecast engine — the one master household plan.
   Pure functions, no DOM: the browser page and the node test suite both load
   this file, so what is tested is exactly what is shown.

   The Plan page still *displays* a 13-week view. That view is a slice. The
   engine's knowledge horizon is at least twelve months for every plan, and
   always long enough to include every dated unsettled commitment. Changing
   the visible range does not change what the plan knows.

   Every event carries the confidence it arrived with ('confirmed' or
   'estimated') so the UI can keep the two visually apart. The engine never
   invents an amount: it expands the recurrences declared in data.json's
   `plan` block, reserves undated current-regime monthly amounts as daily
   cash, and simulates the ledger day by day. */

(function (root) {

  const CardPeriodMovement = typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./forecast-card-period') : root.ForecastCardPeriod;

  // A3 step 6a (Dale, #821 7285263797): the module registry. Forecast registers its shared helpers once, by name; each
  // module's factory looks up the names it lists, and its own exports register after it runs. A module that needs one
  // more helper from these lists changes only its own file. Names are resolved when a factory reads them.
  const registry = (typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./forecast-registry') : root.ForecastRegistry).createRegistry();
  // Shared with the modules only.
  registry.provide({
    get CardPeriodMovement() { return CardPeriodMovement; }, get CardMinimumContract() { return CardMinimumContract; },
    // The card matcher is initialized below with the Savings cents and date helpers.
    get reconcileCardPurchases() { return (...args) => reconcileCardPurchases(...args); },
    get actualsCoverageState() { return actualsCoverageState; },
    get additionalCashRequiredPacket() { return additionalCashRequiredPacket; },
    get aggregateCommitmentCost() { return aggregateCommitmentCost; },
    get applyRoadAheadMonthCloseFunding() { return applyRoadAheadMonthCloseFunding; },
    get baselineTrajectorySpanPicture() { return baselineTrajectorySpanPicture; },
    get billAssignedAmount() { return billAssignedAmount; },
    get applyCapturedPeriodHistory() { return applyCapturedPeriodHistory; },
    get assetRows() { return assetRows; },
    get atLeast() { return atLeast; },
    get billBelongsOnPaydayWaterfall() { return billBelongsOnPaydayWaterfall; },
    get billCashPayingAccount() { return billCashPayingAccount; },
    get billFundingAccount() { return billFundingAccount; },
    get billInPeriodAssignedLoad() { return billInPeriodAssignedLoad; },
    get billOccurrencePricingValid() { return billOccurrencePricingValid; },
    get billOccurrenceRequirementUnknown() { return billOccurrenceRequirementUnknown; },
    get billOffPaydayWaterfall() { return billOffPaydayWaterfall; },
    get billPaymentVerified() { return billPaymentVerified; },
    get billPricedPerOccurrence() { return billPricedPerOccurrence; },
    get BILLS_ACCOUNT_ID() { return BILLS_ACCOUNT_ID; },
    get billsAccountReadingByPublication() { return billsAccountReadingByPublication; },
    get billsAccountRowEstimated() { return billsAccountRowEstimated; },
    get billsAccountTransactionsByPublication() { return billsAccountTransactionsByPublication; },
    get billScheduleDisplayTrust() { return billScheduleDisplayTrust; },
    get budgetAllowanceDays() { return budgetAllowanceDays; },
    get CALENDAR_MONTH_DAYS() { return CALENDAR_MONTH_DAYS; },
    get calendarBillScheduleDate() { return calendarBillScheduleDate; },
    get calendarMonthsIntersecting() { return calendarMonthsIntersecting; },
    get cancelledServiceForTransaction() { return cancelledServiceForTransaction; },
    get canAutoCoverOpeningGap() { return canAutoCoverOpeningGap; },
    get capturedHistoryRecords() { return capturedHistoryRecords; },
    get CARD_COVERAGE_AGGREGATE_RULE() { return CARD_COVERAGE_AGGREGATE_RULE; },
    get CARD_CREDIT_PURPOSE_ESTIMATE_BASIS() { return CARD_CREDIT_PURPOSE_ESTIMATE_BASIS; },
    get CARD_DESTINATION_ESTIMATE_BASIS() { return CARD_DESTINATION_ESTIMATE_BASIS; },
    get CARD_PAYMENT_NOTE_CARD_IDS() { return CARD_PAYMENT_NOTE_CARD_IDS; },
    get CARD_PURCHASE_TWIN_ESTIMATE_REASON() { return CARD_PURCHASE_TWIN_ESTIMATE_REASON; },
    get CARD_ROWS_ESTIMATE_BASIS() { return CARD_ROWS_ESTIMATE_BASIS; },
    get cardCoverageHolderFor() { return cardCoverageHolderFor; },
    get cardCoverageHolderMatches() { return cardCoverageHolderMatches; },
    get cardCoverageNoAdvice() { return cardCoverageNoAdvice; },
    get cardCoverageState() { return cardCoverageState; },
    cardCoverageTrust,
    get cardEstimateCause() { return cardEstimateCause; },
    get cardMatchEstimateEligible() { return cardMatchEstimateEligible; },
    get cardMatchPeriodRemaining() { return cardMatchPeriodRemaining; },
    get cardMinimumPendingKeys() { return cardMinimumPendingKeys; },
    get cardMoneyCents() { return cardMoneyCents; },
    get expectedCreditLineMinimumCents() { return expectedCreditLineMinimumCents; },
    get incomingCardReversalIdentity() { return incomingCardReversalIdentity; },
    get cardPaymentNoteEvidence() { return cardPaymentNoteEvidence; },
    get cardStrictEstimateBasis() { return cardStrictEstimateBasis; },
    get cashWalkDate() { return cashWalkDate; },
    get classificationIncompleteHouseholdSpend() { return classificationIncompleteHouseholdSpend; },
    get categoryCommittedActual() { return categoryCommittedActual; },
    get categoryRemainingClaimFrom() { return categoryRemainingClaimFrom; },
    get commitmentFlexibility() { return commitmentFlexibility; },
    get commitmentOwnerPaid() { return commitmentOwnerPaid; },
    get commitmentPaymentLifecycle() { return commitmentPaymentLifecycle; },
    get commitmentPublicationCost() { return commitmentPublicationCost; },
    get commitmentRange() { return commitmentRange; },
    get competingTransferCardEvidence() { return competingTransferCardEvidence; },
    get composePayPeriodTimeline() { return composePayPeriodTimeline; },
    get confidenceOrEstimated() { return confidenceOrEstimated; },
    get confirmationResult() { return confirmationResult; },
    get confirmedHouseholdAmount() { return confirmedHouseholdAmount; },
    get coverageEvidenceComplete() { return coverageEvidenceComplete; },
    get coverageRowFor() { return coverageRowFor; },
    get coverageRowCard() { return reconcileCardPurchases.coverageRowCard; },
    get independentCardPlan() { return reconcileCardPurchases.independentCardPlan; },
    get lastUnbudgetedPrincipal() { return reconcileCardPurchases.lastUnbudgetedPrincipal; },
    get coveringSpan() { return coveringSpan; },
    get currentPeriodActualsPacket() { return currentPeriodActualsPacket; },
    get currentPeriodInflows() { return currentPeriodInflows; },
    get DALE_PAYROLL_REGIME_FROM() { return DALE_PAYROLL_REGIME_FROM; },
    get dalePayrollWalkAdjustment() { return dalePayrollWalkAdjustment; },
    get declaredBuffer() { return declaredBuffer; },
    get declaredPlanAmountOk() { return declaredPlanAmountOk; },
    get declaresOneOffSupersede() { return declaresOneOffSupersede; },
    get definiteNotedCard() { return definiteNotedCard; },
    get DESIGNATED_RESERVE_ID() { return DESIGNATED_RESERVE_ID; },
    get drawnOn() { return drawnOn; },
    get qualifiedEarlyPayrollLeg() { return qualifiedEarlyPayrollLeg; },
    get earlyReceiptSeedOverlap() { return earlyReceiptSeedOverlap; },
    get emptyCategoryActuals() { return emptyCategoryActuals; },
    get expandEventsForDebtWalk() { return expandEventsForDebtWalk; },
    get firstEligibleYearlyCardPaidOccurrence() { return firstEligibleYearlyCardPaidOccurrence; },
    get glanceBillStatus() { return glanceBillStatus; },
    get hasExplicitFuelEvidence() { return hasExplicitFuelEvidence; },
    get heldOutflowResult() { return heldOutflowResult; },
    get essentialNeedBreakdown() { return essentialNeedBreakdown; },
    get essentialPeriodPlanned() { return essentialPeriodPlanned; },
    get essentialPeriodUsesCyclePlanned() { return essentialPeriodUsesCyclePlanned; },
    get EXTRA_FACILITY_HEADROOM() { return EXTRA_FACILITY_HEADROOM; },
    get heldRemainder() { return heldRemainder; },
    get historicalIncomePerMonth() { return historicalIncomePerMonth; },
    get historicalIncomeRowUnproven() { return historicalIncomeRowUnproven; },
    get HOUSEHOLD_CHEQUING_IDS() { return HOUSEHOLD_CHEQUING_IDS; },
    get incomeDepositAccountId() { return incomeDepositAccountId; },
    get householdBudgetSupportingRows() { return householdBudgetSupportingRows; },
    get householdCashLocationId() { return householdCashLocationId; },
    get householdChequingOpeningRows() { return householdChequingOpeningRows; },
    get householdInternalMovementIndex() { return householdInternalMovementIndex; },
    get householdMovement() { return householdMovement; },
    get incomeStreamFor() { return incomeStreamFor; },
    get isAmandaAmazonTravelVisa() { return isAmandaAmazonTravelVisa; },
    get isCanadianTireMastercardPayment() { return isCanadianTireMastercardPayment; },
    get isCanadianTireMerchant() { return isCanadianTireMerchant; },
    get isConfirmedFuelMerchant() { return isConfirmedFuelMerchant; },
    get isConfirmedGroceryMerchant() { return isConfirmedGroceryMerchant; },
    get isConvenienceStoreMerchant() { return isConvenienceStoreMerchant; },
    get isDaleBonusStream() { return isDaleBonusStream; },
    get isDaleGuiltFreeMerchant() { return isDaleGuiltFreeMerchant; },
    get isDogFoodMerchant() { return isDogFoodMerchant; },
    get isDalePayrollStream() { return isDalePayrollStream; },
    get isGenuineOtherIncomeTransaction() { return isGenuineOtherIncomeTransaction; },
    get isHelocFinanceCharge() { return isHelocFinanceCharge; },
    get isInternalHouseholdTransfer() { return isInternalHouseholdTransfer; },
    get isInternalTransferIdentity() { return isInternalTransferIdentity; },
    get isLunchMoneyLinkedDogFood() { return isLunchMoneyLinkedDogFood; },
    get ISO_CALENDAR_DATE() { return ISO_CALENDAR_DATE; },
    get isoDay() { return isoDay; },
    get isOwnerConfirmedFuelTransaction() { return isOwnerConfirmedFuelTransaction; },
    get isOwnerConfirmedNobleOccurrence() { return isOwnerConfirmedNobleOccurrence; },
    get isOwnerConfirmedSpotifyTransaction() { return isOwnerConfirmedSpotifyTransaction; },
    get isJointCashOutflow() { return isJointCashOutflow; },
    get isOverdueProtectedItem() { return isOverdueProtectedItem; },
    get isPossibleReplacementPending() { return isPossibleReplacementPending; },
    get isRecognizedHouseholdReserve() { return isRecognizedHouseholdReserve; },
    get isRevolvingCardAccount() { return isRevolvingCardAccount; },
    get isRevolvingCardFinanceCharge() { return isRevolvingCardFinanceCharge; },
    get isSavingsFundedPaydayBill() { return isSavingsFundedPaydayBill; },
    get isSavingsFundedPaydayBillEvent() { return isSavingsFundedPaydayBillEvent; },
    get isSeaspanPayrollEvidenceStream() { return isSeaspanPayrollEvidenceStream; },
    get isTdCardPaymentCredit() { return isTdCardPaymentCredit; },
    get isTdCardPaymentIdentity() { return isTdCardPaymentIdentity; },
    get isTdRewardsRedemptionCredit() { return isTdRewardsRedemptionCredit; },
    get isUncertainGroceryMerchant() { return isUncertainGroceryMerchant; },
    get isYearlyCardPaidBill() { return isYearlyCardPaidBill; },
    get knownAmount() { return knownAmount; },
    get knownOwed() { return knownOwed; },
    get leftoverAfterBuffer() { return leftoverAfterBuffer; },
    get linkedCategoryRefund() { return linkedCategoryRefund; },
    get lunchMoneyLeftUncategorised() { return lunchMoneyLeftUncategorised; },
    get liveOpeningAdvanced() { return liveOpeningAdvanced; },
    get lookbackActualsCoverageState() { return lookbackActualsCoverageState; },
    get minimumPaymentFor() { return minimumPaymentFor; },
    get nearDueBillCandidateHeld() { return nearDueBillCandidateHeld; },
    get normalizeCategoryLabel() { return normalizeCategoryLabel; },
    get obligationAmountEvidenceUnavailable() { return obligationAmountEvidenceUnavailable; },
    get obligationCycleAmount() { return obligationCycleAmount; },
    get obligationHasAmountSchedule() { return obligationHasAmountSchedule; },
    get obligationMayBePositive() { return obligationMayBePositive; },
    get obligationOccurrencePositive() { return obligationOccurrencePositive; },
    get obligationNamedCycle() { return obligationNamedCycle; },
    get obligationRegularAmountUnknown() { return obligationRegularAmountUnknown; },
    get observedActual() { return observedActual; },
    get observedPostedOn() { return observedPostedOn; },
    get observedSettlementBasis() { return observedSettlementBasis; },
    get occurrenceTrustFields() { return occurrenceTrustFields; },
    get oneOffSupersedeAudit() { return oneOffSupersedeAudit; },
    get openingBalance() { return openingBalance; },
    get operatingEventAmount() { return operatingEventAmount; },
    get operatingPayPeriodWindows() { return operatingPayPeriodWindows; },
    get OTHER_SPEND_ID() { return OTHER_SPEND_ID; },
    get otherSpendingEvidenceEligible() { return otherSpendingEvidenceEligible; },
    get otherSpendPayPeriodTarget() { return otherSpendPayPeriodTarget; },
    get outgoingETransfersPublication() { return outgoingETransfersPublication; },
    get OWNER_HIGHEST_INTEREST_POLICY() { return OWNER_HIGHEST_INTEREST_POLICY; },
    get ownerConfirmedCommitmentCost() { return ownerConfirmedCommitmentCost; },
    get parseTdInternalTransferIdentity() { return parseTdInternalTransferIdentity; },
    get partlyPaidRemainderAbs() { return partlyPaidRemainderAbs; },
    get paydayCalendar() { return paydayCalendar; },
    get paydaySettlementState() { return paydaySettlementState; },
    get payPeriodTimelineBound() { return payPeriodTimelineBound; },
    get pendingCoverageStatus() { return pendingCoverageStatus; },
    get pendingHoldReleaseLeg() { return pendingHoldReleaseLeg; },
    get periodBillLoadPartsByPeriod() { return periodBillLoadPartsByPeriod; },
    get periodCardCredit() { return periodCardCredit; },
    get periodCardCreditByPeriod() { return periodCardCreditByPeriod; },
    get plannedWeeklyVariable() { return plannedWeeklyVariable; },
    get postedPlusPending() { return postedPlusPending; },
    get provisionalRecentNormalSpending() { return provisionalRecentNormalSpending; },
    get publishedAvailable() { return publishedAvailable; },
    get publishedOverLimit() { return publishedOverLimit; },
    get publishedOverLimitBy() { return publishedOverLimitBy; },
    get REMAINDER_DUST() { return REMAINDER_DUST; },
    get resolveExtraFacilities() { return resolveExtraFacilities; },
    get trajectoryUnavailable() { return trajectoryUnavailable; },
    get txMerchantExact() { return txMerchantExact; },
    get txMatchesRepresentedBill() { return txMatchesRepresentedBill; },
    get txHasMerchantIdentity() { return txHasMerchantIdentity; },
    get stackBillPartOf() { return stackBillPartOf; },
    get stackBillPartContext() { return stackBillPartContext; },
    get spendResult() { return spendResult; },
    get spendDuplicateKey() { return spendDuplicateKey; },
    get provedPayerReceiptMatches() { return provedPayerReceiptMatches; },
    get provedPayerReceiptDisagrees() { return provedPayerReceiptDisagrees; },
    get personalSpendOwner() { return personalSpendOwner; },
    get pendingUnknown() { return pendingUnknown; },
    get periodBadTrustCardPart() { return periodBadTrustCardPart; },
    get periodOriginDate() { return periodOriginDate; },
    get periodWaterfallCombinedTrust() { return periodWaterfallCombinedTrust; },
    get periodWaterfallTotalTrust() { return periodWaterfallTotalTrust; }, get PERIOD_WATERFALL_ROW_TRUST() { return PERIOD_WATERFALL_ROW_TRUST; },
    get plannedPayerLabel() { return plannedPayerLabel; },
    get planNextPeriodView() { return planNextPeriodView; },
    get planPaydayCarryoverTrend() { return planPaydayCarryoverTrend; },
    get planWeekViews() { return planWeekViews; },
    get postedBillsAccountCash() { return postedBillsAccountCash; },
    // Lazy hand-off (A3 step 6e): forecast-savings reads this at its factory time, before the trajectory module runs.
    get prepareBaselineTrajectoryWalk() { return (...args) => prepareBaselineTrajectoryWalk(...args); },
    get prependSavedOnlyCloses() { return prependSavedOnlyCloses; },
    get probeCardCoverage() { return probeCardCoverage; },
    get protectedEncumbered() { return protectedEncumbered; },
    get protectedPlanCheck() { return protectedPlanCheck; },
    get provenInternalMovementForTx() { return provenInternalMovementForTx; },
    get publishMinimumCashWalk() { return publishMinimumCashWalk; },
    get publishOpeningCashWalk() { return publishOpeningCashWalk; },
    get publishScheduledAmountCashWalk() { return publishScheduledAmountCashWalk; },
    get publishUnavailableCashWalk() { return publishUnavailableCashWalk; },
    get realCalendarDate() { return realCalendarDate; },
    get reconTxFrom() { return reconTxFrom; },
    get REFUND_LABELS() { return REFUND_LABELS; },
    get representedActualMap() { return representedActualMap; },
    get representedKeySet() { return representedKeySet; },
    get reserveFundedAmount() { return reserveFundedAmount; },
    get reserveFundingState() { return reserveFundingState; },
    get resolvePaydayPeriodOpening() { return resolvePaydayPeriodOpening; },
    get resolveViewDays() { return resolveViewDays; },
    get roundCent() { return roundCent; },
    get taxBracket() { return taxBracket; },
    get CRA_2027_CONTRIBUTIONS() { return CRA_2027_CONTRIBUTIONS; },
    get rowIsSettledBill() { return rowIsSettledBill; },
    get runningLeftoverFromAlloc() { return runningLeftoverFromAlloc; },
    get SAVINGS_ALIAS() { return SAVINGS_ALIAS; },
    get SAVINGS_INSTRUCTIONS_HELD() { return SAVINGS_INSTRUCTIONS_HELD; },
    get scheduledAmountUnknowns() { return scheduledAmountUnknowns; },
    get seaspanPayPeriodsIntersecting() { return seaspanPayPeriodsIntersecting; },
    get seaspanPayroll() { return seaspanPayroll; },
    get serialFundingAllocations() { return serialFundingAllocations; },
    get settlementOpeningDate() { return settlementOpeningDate; },
    get settlementReliefIndex() { return settlementReliefIndex; },
    get settlementRowRelief() { return settlementRowRelief; },
    get simulateModel() { return simulateModel; },
    get simulationCashFloor() { return simulationCashFloor; },
    get skipSplitParent() { return skipSplitParent; },
    get staleCardBalanceList() { return staleCardBalanceList; },
    get suppliedConfidence() { return suppliedConfidence; },
    get thisPaydayDate() { return thisPaydayDate; },
    get thisPaydayDueFrom() { return thisPaydayDueFrom; },
    get thisPaydayPaidFrom() { return thisPaydayPaidFrom; },
    get thisPeriodGlanceFrom() { return thisPeriodGlanceFrom; },
    get timelinePayPeriodWindows() { return timelinePayPeriodWindows; },
    get trajectoryEventsStatus() { return trajectoryEventsStatus; },
    get trajectoryWeakerStatus() { return trajectoryWeakerStatus; },
    get transactionCoverageStatus() { return transactionCoverageStatus; },
    get transactionPendingState() { return transactionPendingState; },
    get TRANSFER_CATEGORY_LABELS() { return TRANSFER_CATEGORY_LABELS; },
    get trustWeakenedConfidence() { return trustWeakenedConfidence; },
    get txMatchesScheduledIncome() { return txMatchesScheduledIncome; },
    get unavailableCommitmentCost() { return unavailableCommitmentCost; },
    get WEEKLY_ACCOUNT_ID() { return WEEKLY_ACCOUNT_ID; },
    get windowContainingDate() { return windowContainingDate; },
    get withDalePayrollWalkAdjustment() { return withDalePayrollWalkAdjustment; },
    get withholdCommitmentCost() { return withholdCommitmentCost; },
    get yearlyCardPaidSearchEnd() { return yearlyCardPaidSearchEnd; },
    get CALENDAR_PERIOD_BUDGET_IDS() { return CALENDAR_PERIOD_BUDGET_IDS; }, get SHOPPING_ROW_ID() { return SHOPPING_ROW_ID; },
    get CARD_CLOSE_REASONS() { return CARD_CLOSE_REASONS; },
    get CARD_MATCH_UNKNOWN_TEXT() { return CARD_MATCH_UNKNOWN_TEXT; },
    get DEFAULT_VIEW_BUDGET_LABELS() { return DEFAULT_VIEW_BUDGET_LABELS; },
    get FUTURE_OTHER_SPEND_LABEL() { return FUTURE_OTHER_SPEND_LABEL; },
    get OTHER_SPENDING_ID() { return OTHER_SPENDING_ID; },
    get applyFutureTimelineDaleIncome() { return applyFutureTimelineDaleIncome; },
    get applyHistoricalObservedAmount() { return applyHistoricalObservedAmount; },
    get attachCardMatchingChain() { return attachCardMatchingChain; },
    get attachPaydayCarryover() { return attachPaydayCarryover; },
    get bigPurchasesGlance() { return bigPurchasesGlance; },
    get budgetRowRemaining() { return budgetRowRemaining; },
    get calendarIncomeSections() { return calendarIncomeSections; }, get singleIdentityIncomeReceipt() { return singleIdentityIncomeReceipt; },
    get calendarPeriodPurchases() { return calendarPeriodPurchases; }, get householdIncomeAmount() { return householdIncomeAmount; },
    get calendarPeriodWaterfallsLate() { return (...args) => calendarPeriodWaterfalls(...args); },
    get cardCoverageAnnotation() { return cardCoverageAnnotation; },
    get cardMatchQualification() { return cardMatchQualification; },
    get cardMinimumUnreadableNames() { return cardMinimumUnreadableNames; },
    get cardReserveShortfallDisclosure() { return cardReserveShortfallDisclosure; },
    get cardTargetBeyondMinimum() { return cardTargetBeyondMinimum; },
    get completeCashAtMorning() { return completeCashAtMorning; },
    get completedPayPeriodWindows() { return completedPayPeriodWindows; },
    get composeBalanceAfterDeductionsTerms() { return composeBalanceAfterDeductionsTerms; },
    get coverageListedOnce() { return coverageListedOnce; },
    get earlyReceiptCloseReason() { return earlyReceiptCloseReason; },
    get finiteRecordedOpening() { return finiteRecordedOpening; },
    get futurePayPeriodOtherSpend() { return futurePayPeriodOtherSpend; },
    get futureTimelineDaleDepositMaps() { return futureTimelineDaleDepositMaps; },
    get historicalBillSettlementEvidence() { return historicalBillSettlementEvidence; },
    get historicalRemainingBills() { return historicalRemainingBills; },
    get historicalSettlementProven() { return historicalSettlementProven; },
    get historicalUnconfirmedBillsPublication() { return historicalUnconfirmedBillsPublication; },
    get householdBudgetDigest() { return householdBudgetDigest; },
    get householdBudgetGlance() { return householdBudgetGlance; },
    get incomeAlreadyInPaydayOpening() { return incomeAlreadyInPaydayOpening; },
    get invalidAdjustedRows() { return invalidAdjustedRows; },
    get isPaydayBoundaryOpening() { return isPaydayBoundaryOpening; },
    get manualCardBeyondMinimumCycle() { return manualCardBeyondMinimumCycle; },
    get notReliedUponKeySet() { return notReliedUponKeySet; },
    get oneOffSupersedeRefused() { return oneOffSupersedeRefused; },
    get operatingCashExplanation() { return operatingCashExplanation; },
    get operatingCashExplanationWindow() { return operatingCashExplanationWindow; },
    get otherSpendTargetUndated() { return otherSpendTargetUndated; },
    get outflowDates() { return outflowDates; },
    get ownerTargetCategoryAt() { return ownerTargetCategoryAt; },
    get ownerTargetMonthly() { return ownerTargetMonthly; },
    get paydayBoundaryBillsObservation() { return paydayBoundaryBillsObservation; },
    get paydayCyclePlanned() { return paydayCyclePlanned; },
    get paydaySnapshotRecord() { return paydaySnapshotRecord; },
    get periodAssignedBillLoad() { return periodAssignedBillLoad; },
    get periodAssignedBillParts() { return periodAssignedBillParts; },
    get periodDisplayedBillAbs() { return periodDisplayedBillAbs; },
    get periodPaidBillDisclosure() { return periodPaidBillDisclosure; },
    get periodWaterfallBillLoad() { return periodWaterfallBillLoad; },
    get planCategoryTargetInvalid() { return planCategoryTargetInvalid; },
    get planIncomeInvalidReason() { return planIncomeInvalidReason; },
    get planInputUnknowns() { return planInputUnknowns; },
    get publishedCurrentBalanceAmount() { return publishedCurrentBalanceAmount; },
    get publishedVisaPayments() { return publishedVisaPayments; },
    get qualifyHistoricalBillSettlement() { return qualifyHistoricalBillSettlement; },
    get qualifyHistoricalScheduledIncome() { return qualifyHistoricalScheduledIncome; },
    get readyCardReserveCents() { return readyCardReserveCents; },
    get readyCloseCardReserveCents() { return readyCloseCardReserveCents; },
    get resolveDalePayrollWalk() { return resolveDalePayrollWalk; },
    get revolvingCardsGlance() { return revolvingCardsGlance; },
    get scheduledAmountValue() { return scheduledAmountValue; },
    get sealHistoricalIncomeRow() { return sealHistoricalIncomeRow; },
    get startingCashOpeningRows() { return startingCashOpeningRows; },
    get startingCashRowTrust() { return startingCashRowTrust; },
    get streamAmount() { return streamAmount; },
    get timelineEstimatedDaleRegime() { return timelineEstimatedDaleRegime; },
    get uniqueSpendingCycle() { return uniqueSpendingCycle; },
    get unlinkedCategoryRefund() { return unlinkedCategoryRefund; },
    get withSavingsItemCardRow() { return withSavingsItemCardRow; },
  });
  // Forecast's public object (module.exports / window.Forecast); modules add their own declared public exports.
  registry.provide({
    get addDays() { return addDays; },
    get amandaHouseholdIncomeDeadline() { return amandaHouseholdIncomeDeadline; },
    get bankFeedFreshness() { return bankFeedFreshness; },
    get below() { return below; },
    get billAffectsJointCash() { return billAffectsJointCash; },
    get billIsHouseholdObligation() { return billIsHouseholdObligation; },
    get billNeedsDate() { return billNeedsDate; },
    get billOccurrenceAmount() { return billOccurrenceAmount; },
    get billsAccountPeriodBalance() { return billsAccountPeriodBalance; },
    get budgetAsOf() { return budgetAsOf; },
    get budgetBreakdown() { return budgetBreakdown; },
    get budgetIncomeHoldWithoutPicture() { return budgetIncomeHoldWithoutPicture; },
    get businessDaysAfter() { return businessDaysAfter; },
    get MISSING_DEPOSIT_BUSINESS_DAYS() { return MISSING_DEPOSIT_BUSINESS_DAYS; },
    get calendarIncomeContribution() { return calendarIncomeContribution; },
    get capitalisingCashMinimumOccurrences() { return capitalisingCashMinimumOccurrences; },
    get CARD_BILLS_SHORTFALL_ESTIMATE_BASIS() { return CARD_BILLS_SHORTFALL_ESTIMATE_BASIS; },
    get CARD_BILLS_NOTE_ESTIMATE_BASIS() { return CARD_BILLS_NOTE_ESTIMATE_BASIS; },
    get CARD_BILLS_SHORTFALL_ESTIMATE_REASON() { return CARD_BILLS_SHORTFALL_ESTIMATE_REASON; },
    get CARD_ESTIMATE_CAUSE() { return CARD_ESTIMATE_CAUSE; },
    get CARD_ESTIMATE_REASONS() { return CARD_ESTIMATE_REASONS; },
    get CARD_PAYMENT_REASONS() { return CARD_PAYMENT_REASONS; },
    get CARD_PAYMENT_SOURCE_ESTIMATE_BASIS() { return CARD_PAYMENT_SOURCE_ESTIMATE_BASIS; },
    get CARD_PURCHASE_TWIN_ESTIMATE_BASIS() { return CARD_PURCHASE_TWIN_ESTIMATE_BASIS; },
    get CARD_STRICT_ESTIMATE_REASONS() { return CARD_STRICT_ESTIMATE_REASONS; },
    get cardActivityForDisplay() { return cardActivityForDisplay; },
    get cardBalanceFreshness() { return cardBalanceFreshness; },
    get cardCoverageEstimateBasis() { return cardCoverageEstimateBasis; },
    get cardMinimumOwnedDebits() { return cardMinimumOwnedDebits; },
    get cardMinimumReceiptIdentity() { return cardMinimumReceiptIdentity; },
    get cardMinimumState() { return cardMinimumState; },
    get cardNotePaymentReceipts() { return cardNotePaymentReceipts; },
    get cardPaymentDestinationConflict() { return cardPaymentDestinationConflict; },
    get cardPaymentNoteDestination() { return cardPaymentNoteDestination; },
    get cardPeriodMovements() { return cardPeriodMovements; },
    get carriedOnceJointCashOutflow() { return carriedOnceJointCashOutflow; },
    get carriedPayerReceipt() { return carriedPayerReceipt; },
    get categorySpendingTrends() { return categorySpendingTrends; },
    get classifyCurrentPeriodTransaction() { return classifyCurrentPeriodTransaction; },
    get commitmentCashDate() { return commitmentCashDate; },
    get commitmentNeed() { return commitmentNeed; },
    get commitmentSettledBy() { return commitmentSettledBy; },
    get commitmentSettledOn() { return commitmentSettledOn; },
    get counterfactuals() { return counterfactuals; },
    get currentPeriodObligationStates() { return currentPeriodObligationStates; },
    get daleEstimatedPayrollDeposits() { return daleEstimatedPayrollDeposits; },
    get debtPrincipalShareFor() { return debtPrincipalShareFor; },
    get debtPriority() { return debtPriority; },
    get diffDays() { return diffDays; },
    get dueOnOrAfter() { return dueOnOrAfter; },
    get earlyReceiptLegMembership() { return earlyReceiptLegMembership; },
    get earlyReceiptOpeningSeed() { return earlyReceiptOpeningSeed; },
    get earlyReceiptSweptSeed() { return earlyReceiptSweptSeed; },
    get EPSILON() { return EPSILON; },
    get establishPaydaySnapshot() { return establishPaydaySnapshot; },
    get expandEvents() { return expandEvents; },
    get financialDate() { return financialDate; },
    get fundingSequence() { return fundingSequence; },
    get HOUSEHOLD_TIMEZONE() { return HOUSEHOLD_TIMEZONE; },
    get householdChequingRowValue() { return householdChequingRowValue; },
    get householdInternalMovements() { return householdInternalMovements; },
    get incomeDeadline() { return incomeDeadline; },
    get incomeReceivedAmount() { return incomeReceivedAmount; },
    get incomeReconciliationState() { return incomeReconciliationState; },
    get isCardPaidBill() { return isCardPaidBill; },
    get knowledgeHorizon() { return knowledgeHorizon; },
    get LINKED_BILL_MISFIT_CHECKS() { return LINKED_BILL_MISFIT_CHECKS; },
    get liveOperatingPlanUnavailable() { return liveOperatingPlanUnavailable; },
    get LUNCH_MONEY_BUDGET_CARRIED() { return LUNCH_MONEY_BUDGET_CARRIED; },
    get lunchMoneyTargetCarried() { return lunchMoneyTargetCarried; },
    get majorPlans() { return majorPlans; },
    get minimumCategoryAllocationConflict() { return minimumCategoryAllocationConflict; },
    get monthlyFromWeekly() { return monthlyFromWeekly; },
    get nextDue() { return nextDue; },
    get nextPaymentOut() { return nextPaymentOut; },
    get nextProvedPayerReceipts() { return nextProvedPayerReceipts; },
    get obligationAmountScheduleSelect() { return obligationAmountScheduleSelect; },
    get obligationOccurrences() { return obligationOccurrences; },
    get observeTdTransferCounterparties() { return observeTdTransferCounterparties; },
    get occurrences() { return occurrences; },
    get openingCashState() { return openingCashState; },
    get paydayBoundaryAccountObservation() { return paydayBoundaryAccountObservation; },
    get paydayPeriodOrigin() { return paydayPeriodOrigin; },
    get payingSidePayment() { return payingSidePayment; },
    get plannedDebt() { return plannedDebt; },
    get planSpendPaydayFunding() { return planSpendPaydayFunding; },
    get postedAccountMovements() { return postedAccountMovements; },
    get postedHouseholdChequingCash() { return postedHouseholdChequingCash; },
    get prepaidIncomeOccurrence() { return prepaidIncomeOccurrence; },
    get prepaidJointCashOutflow() { return prepaidJointCashOutflow; },
    get projectedDalePayroll() { return projectedDalePayroll; },
    get readPayrollPlanningAssumptions() { return readPayrollPlanningAssumptions; },
    get representedEventEffectiveBy() { return representedEventEffectiveBy; },
    get representedOccurrence() { return representedOccurrence; },
    get resolveActions() { return resolveActions; },
    get resolveFundingSources() { return resolveFundingSources; },
    get savedBudgetCloseDisplay() { return savedBudgetCloseDisplay; },
    get savingsFundingPublication() { return savingsFundingPublication; },
    get scheduledAmountState() { return scheduledAmountState; },
    get scheduledInputState() { return scheduledInputState; },
    get simulate() { return simulate; },
    get spendableHouseholdCash() { return spendableHouseholdCash; },
    get spendingCycle() { return spendingCycle; },
    get stackCardSummary() { return stackCardSummary; },
    get stackCreditLines() { return stackCreditLines; },
    get startingCashAmount() { return startingCashAmount; },
    get statementOccurrenceDate() { return statementOccurrenceDate; },
    get statementOccurrenceIdentity() { return statementOccurrenceIdentity; },
    get statementPaymentsReflectedThrough() { return statementPaymentsReflectedThrough; },
    get utilisation() { return utilisation; },
    get viewRange() { return viewRange; },
    get visaPaymentPublication() { return visaPaymentPublication; },
    get visaPaymentReconciliation() { return visaPaymentReconciliation; },
    get withCardBalanceFreshness() { return withCardBalanceFreshness; },
    get withLunchMoneyBudgets() { return withLunchMoneyBudgets; },
  }, { public: true });

  // Stack Wallet A6: per card, paid onto it against spent on it in one pay
  // period, read from one cardPeriodMovements publication (no new evidence).
  function stackCardSummary(publication) {
    return CardPeriodMovement.stackCards(publication);
  }

  // Capture one coherent card line from the same Forecast publication the
  // Stack reads. The worker keeps this projection outside the source packet.
  function cardActivityForDisplay(data, advice) {
    const asOf = budgetAsOf(data);
    const period = data?.plan && spendingCycle(data.plan, asOf);
    if (!period || !CardPeriodMovement || !Array.isArray(data.debts)) return null;
    advice ||= recommendWithIncomeTxFacts(data.plan, asOf, budgetRecommendInputs(data));
    const view = advice.payPeriodViews.find(row => row.start === period.start && row.end === period.end);
    return cardDisplaySnapshot(view?.stackSummary?.credit?.lines || [], period, asOf, advice.payPeriodViews, data);
  }
  // Stack Wallet A6b: the Credit lines (paid back of spent, status, the card's
  // minimum from the period's published bills split, minimum covered).
  // `facilities` (optional): { debts, extra, plan }, read through utilisation for each card's over-limit amount (the
  // repayment target, OD-028). The same debts the publication was built from.
  // `beyondMinimumPaid` (optional): the cash paid beyond each card's minimum, Map(card id -> cents), as periodCardCredit
  // passes it. One builder: given the same inputs this returns exactly the lines periodCardCredit publishes, so a card
  // cannot read two different deductions. No page reads this entry point; the page reads the view's stackSummary.credit.
  function stackCreditLines(publication, bills, facilities, beyondMinimumPaid, unconfirmedCardIds) {
    const util = facilities && Array.isArray(facilities.debts)
      ? utilisation(facilities.debts, facilities.extra, facilities.plan) : null;
    return CardPeriodMovement.stackCreditLines(publication, bills, util ? util.rows : null,
      beyondMinimumPaid instanceof Map ? beyondMinimumPaid : undefined, unconfirmedCardIds);
  }
  function expectedCreditLineMinimumCents(plan, from, to) {
    const out = new Map();
    if (!savingsDate(from) || !savingsDate(to) || from > to) return out;
    const addMinimum = (id, amount) => {
      const c = savingsCents(amount);
      if (c != null && c > 0) out.set(id, (out.get(id) || []).concat([c]));
    };
    for (const o of (plan && plan.obligations) || []) {
      if (!o || o.debtId == null || !isStackCreditLine(o.debtId)) continue;
      const id = String(o.debtId);
      if (o.nonCash) { for (const occ of capitalisingCashMinimumOccurrences(o, from, to)) addMinimum(id, occ.amount); continue; }
      if (o.effect !== 'payment') continue;
      for (const occ of obligationOccurrences(o, from, to)) addMinimum(id, occ.amount);
    }
    return out;
  }
  function cardPeriodMovements(plan, debts, asOf, window, opts, captureHelocPayerDebits) {
    opts = opts || {};
    const cycle = savingsDate(window?.start) ? spendingCycle(plan, window.start) : null;
    const packet = currentPeriodActualsPacket(opts);
    const reconciliation = reconcileCardPurchases(packet?.transactions, { plan, debts, asOf, packet, paymentDiagnostics: true, window, cycle });
    // The household budget's one pending/posted pairing (pendingPostedDuplicateIdSet): a pending row it calls a possible
    // replacement of its posted twin is that same charge, so a card counts the posted side once (Dale, 2026-11-22). Its own
    // exception carries through: a pending row the posting names as a distinct authorization (pendingEstimateIds) is a
    // separate charge, counted as the household budget counts it (an estimate), never treated as replaced.
    const pendingEstimateIds = new Set();
    const pairs = new Map();
    const duplicateIds = pendingPostedDuplicateIdSet(packet, pendingEstimateIds, pairs);
    return CardPeriodMovement.publish({ plan, debts, asOf, window, packet,
      paymentAllocations: reconciliation.paymentAllocations, purchaseRepaymentCarry: reconciliation.purchaseRepaymentCarry, acceptedRefunds: reconciliation.acceptedRefunds,
      windowQualified: cycle?.start === window?.start && cycle?.end === window?.end,
      balanceEvidence: opts.cardPeriodBalanceEvidence || null, overlay: opts.liveOverlay || null }, {
      date: savingsDate, cents: savingsCents, money: cardMoneyCents, addDays, skipParent: skipSplitParent,
      payingSidePayment, billsAccountId: BILLS_ACCOUNT_ID,
      captureHelocPayerDebits,
      // The one qualified TD "PAYMENT - THANK YOU" receipt identity (Grok Bot ruling, rule 17, 2026-11-17): a signed credit on a
      // mapped TD card. The card publication reads it for a posted card-side credit only; it never decides the payer's side.
      tdCardPaymentCredit: tx => isTdCardPaymentCredit(tx),
      // The one qualified TD rewards redemption (Grok Bot ruling, rule 17, 2026-11-17; #1839): a known non-payment credit,
      // read by the card publication for a posted card-side row only, exactly as card purchase coverage reads it.
      tdRewardsRedemptionCredit: isTdRewardsRedemptionCredit,
      ...reconcileCardPurchases.payerEvidence(plan, opts),
      // Stack credit balance snapshot: Forecast's statement-cycle verdict on
      // the snapshot's own published date, never re-derived in the module.
      balanceFreshness: (debt, shownDate) => cardBalanceAssessment(debt, plan, asOf, shownDate),
      // PA-4a-2a: the same strict evidence reading the reconciler used.
      coverageComplete: value => coverageEvidenceComplete(value, packet),
      replacedPending: tx => isPossibleReplacementPending(tx, duplicateIds) && !(tx.id != null && pendingEstimateIds.has(String(tx.id))),
      // The row this same pairing matched to tx one for one (its id), or null: never a second matcher.
      pendingPostedPartner: tx => (tx && tx.id != null && pairs.get(String(tx.id))) || null,
      // The one hold/release decision (pendingHoldReleases): both legs are left off the card's rows and Spent.
      holdReleaseLeg: tx => pendingHoldReleaseLeg(tx, packet), hasExplicitFuelEvidence, isConfirmedFuelMerchant,
      otherChargeCounted: tx => opts.otherCardCharges?.has(tx) === true,
      classify: (tx, selectedPlan) => classifyCurrentPeriodTransaction(tx, selectedPlan,
        Object.assign({}, opts, { currentPeriodActuals: packet, useActuals: true })),
    });
  }

  const CardMinimumContract = (() => {
  const validateDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
    && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  // Only memoize pure string validation, never statement or financial state.
  const dateResults = new Map();
  function date(value) {
    if (typeof value !== 'string') return false;
    if (dateResults.has(value)) return dateResults.get(value);
    const valid = validateDate(value);
    if (value.length === 10) {
      if (dateResults.size >= 256) dateResults.delete(dateResults.keys().next().value);
      dateResults.set(value, valid);
    }
    return valid;
  }
  const cents = value => typeof value === 'number' && Number.isFinite(value)
    && value >= 0 && Number.isSafeInteger(Math.round(value * 100))
    && Math.abs(value * 100 - Math.round(value * 100)) < 1e-7 ? Math.round(value * 100) : null;
  const paymentRow = row => row && row.effect === 'payment' && row.debtId && !row.nonCash;

  function statementRows(row, occurrences, out) {
    const input = row && row.statementOccurrences, state = Object.assign(out || {}, { records: [], invalid: new Map(), rowInvalid: false, dateUnknown: false });
    if (input == null) return state.records;
    if (!paymentRow(row) || !Array.isArray(input)) { state.rowInvalid = state.dateUnknown = true; return state.records; }
    const scheduledCounts = new Map(), dueCounts = new Map();
    for (const record of input) {
      if (!record || typeof record !== 'object' || !date(record.scheduledDate)
          || occurrences(row, record.scheduledDate, record.scheduledDate).length !== 1) { state.rowInvalid = state.dateUnknown = true; continue; }
      scheduledCounts.set(record.scheduledDate, (scheduledCounts.get(record.scheduledDate) || 0) + 1);
      if (date(record.dueDate)) dueCounts.set(record.dueDate, (dueCounts.get(record.dueDate) || 0) + 1);
    }
    if (state.rowInvalid) return state.records;
    for (const record of input) {
      const sd = record.scheduledDate, dueOk = date(record.dueDate), fwd = dueOk && sd < record.dueDate;
      const start = fwd ? sd : record.dueDate, end = fwd ? record.dueDate : sd;
      const dateBad = scheduledCounts.get(sd) > 1 || !dueOk || dueCounts.get(record.dueDate) > 1 || (start !== end && occurrences(row, start, end).length > 1)
        || (Object.prototype.hasOwnProperty.call(record, 'dateConfidence') && record.dateConfidence !== 'confirmed' && record.dateConfidence !== 'estimated');
      const otherFieldsOk = record.currency === 'cad' && record.confidence === 'confirmed' && (!Object.prototype.hasOwnProperty.call(record,
        'paymentsReflectedThrough') || (date(record.paymentsReflectedThrough) && record.paymentsReflectedThrough <= record.dueDate));
      if (!dateBad && otherFieldsOk && cents(record.minimum) != null) state.records.push(record);
      else {
        const fractionalMinimum = !dateBad && otherFieldsOk && typeof record.minimum === 'number'
          && record.minimum >= 0 && Number.isSafeInteger(Math.round(record.minimum * 100));
        state.dateUnknown ||= dateBad;
        state.invalid.set(sd, { scheduledDate: sd, dueDate: dateBad ? null : record.dueDate, dateUnknown: !!(state.invalid.get(sd)?.dateUnknown || dateBad), fractionalMinimum });
      }
    }
    return state.records;
  }

  // Owner rule (Dale, 2026-11-20, Triangle and Amazon): the planned minimum is one month's interest on a
  // frozen statement balance at its purchase rate, rounded up to the whole dollar, and held every month
  // (authored `fixedInterestMinimum: { balance, rate, asOf }`, rate in percent). A refreshed balance never
  // moves it; only a re-authored snapshot does. A malformed snapshot fails closed.
  function fixedInterestMinimum(row) {
    const rule = row && row.fixedInterestMinimum;
    if (rule == null) return null;
    if (!paymentRow(row) || !rule || typeof rule !== 'object' || cents(rule.balance) == null || !(rule.balance > 0)
        || typeof rule.rate !== 'number' || !Number.isFinite(rule.rate) || !(rule.rate > 0) || !(rule.rate < 100)
        || !date(rule.asOf)) throw new Error('Invalid fixed interest minimum.');
    // Whole cents first (balance × rate% / 12), then up to the whole dollar.
    const interestCents = Math.round(cents(rule.balance) * rule.rate / 1200 * 1e6) / 1e6;
    return Math.ceil(interestCents / 100);
  }
  // The planned amount of one occurrence: the fixed amount where the rule applies, never below the issuer's
  // statement minimum (max of the two); otherwise the statement minimum or the row's estimate as before.
  // `base` is the dated-schedule resolution of the ORIGINAL scheduled date
  // (obligationScheduledBase): the regular row.amount with no schedule. A
  // statement minimum still replaces it exactly as before. An invalid
  // schedule is unknown, except where a statement alone fixes the amount.
  function plannedOccurrenceAmount(row, statement, fixed, base) {
    if (base.invalid) return statement && fixed == null ? statement.minimum : null;
    if (fixed == null) return statement ? statement.minimum : base.amount;
    return statement ? Math.max(fixed, statement.minimum) : fixed;
  }
  function resolveOccurrences(row, start, end, occurrences, outflowDates) {
    // A schedule with a fixed interest minimum is invalid (fail closed), so
    // the fixed rule is not evaluated on that row.
    const fixed = obligationHasAmountSchedule(row) ? null : fixedInterestMinimum(row);
    if (row.statementOccurrences == null) return outflowDates(row, start, end).map(scheduledDate => {
      const base = obligationScheduledBase(row, scheduledDate);
      return { scheduledDate, date: scheduledDate, amount: plannedOccurrenceAmount(row, null, fixed, base),
        confidence: base.confidence, statement: false };
    });
    const st = {}, statements = statementRows(row, occurrences, st), byScheduled = new Map(), candidates = new Set(outflowDates(row, start, end));
    // Include a moved occurrence even when its original date lies outside the window. Replacement precedes filtering; no estimated twin is emitted.
    const records = [];
    for (const record of statements) {
      byScheduled.set(record.scheduledDate, record);
      if (record.dueDate <= end && (record.dueDate >= start || row.frequency === 'once')) candidates.add(record.scheduledDate);
      records.push(record);
    }
    for (const item of st.invalid.values()) {
      if (item.dueDate && item.dueDate <= end && (item.dueDate >= start || row.frequency === 'once')) candidates.add(item.scheduledDate);
      records.push({ scheduledDate: item.scheduledDate, invalid: true });
    }
    // Future minimums carry the row's latest published minimum (owner, Dale, #821 7173859561, 2026-11-25: "make the
    // minimums for future pay periods what the minimums are for this pay period"): an occurrence of this row dated
    // after its latest statement, with no statement of its own, takes that statement's minimum, tagged estimated,
    // never more certain (a fixed interest minimum is not a floor for it, #2386). Within this row only: a dated
    // successor row keeps its own planned amount until it has a statement of its own, and a dated amount-schedule
    // term wins over the carry.
    return Array.from(candidates).map(scheduledDate => {
      const invalidItem = st.invalid.get(scheduledDate);
      if (st.rowInvalid || invalidItem) return { scheduledDate, date: invalidItem?.dueDate || scheduledDate, amount: null,
        confidence: obligationScheduledBase(row, scheduledDate).confidence, statement: false, invalidStatement: true };
      const statement = byScheduled.get(scheduledDate);
      let prior = null; // nearest strictly earlier record for THIS occurrence (#2386): never a later one, never hidden by one
      for (const record of records) if (record.scheduledDate < scheduledDate && (!prior || record.scheduledDate > prior.scheduledDate)) prior = record;
      if (prior && !statement) {
        const regular = obligationScheduledBase(row, scheduledDate);
        // Only over a valid monthly amount above zero or one never supplied (#2386 S1, #2307 7594141358 (b); an explicit zero or null is not absent), on a row tagged estimated or confirmed: a malformed, zero or impossible input, or an unknown or malformed tag, keeps its own path.
        const amountOk = (typeof regular.amount === 'number' && cents(regular.amount) != null && regular.amount > 0) || !Object.hasOwn(row, 'amount');
        if (row.frequency === 'monthly' && !regular.term && !regular.invalid && amountOk
          && (regular.confidence === 'estimated' || regular.confidence === 'confirmed')) return prior.invalid
          ? { scheduledDate, date: scheduledDate, amount: null, confidence: regular.confidence, statement: false, invalidStatement: true }
          : { scheduledDate, date: scheduledDate, statement: false, carriedMinimum: true,
            amount: prior.minimum, confidence: 'estimated' };
      }
      // Amount confirmation is statement.confidence. Date trust is separate:
      // omitted dateConfidence remains a fully confirmed statement-date override.
      const dateConfidence = statement
        ? (Object.prototype.hasOwnProperty.call(statement, 'dateConfidence') ? statement.dateConfidence : 'confirmed')
        : null;
      const base = obligationScheduledBase(row, scheduledDate);
      return { scheduledDate, date: statement ? statement.dueDate : scheduledDate,
        amount: plannedOccurrenceAmount(row, statement, fixed, base),
        // A statement's confirmation covers the amount only when the statement minimum is the amount paid.
        confidence: statement && (fixed == null || statement.minimum >= fixed) ? statement.confidence : base.confidence,
        ...(dateConfidence ? { dateConfidence } : {}),
        statement: !!statement };
    }).filter(record => record.date <= end && (record.date >= start || row.frequency === 'once'))
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  function mappedDate(plan, id, scheduledDate, occurrences) {
    const row = (plan && plan.obligations || []).find(item => item && item.id === id);
    return row ? statementRows(row, occurrences).find(item => item.scheduledDate === scheduledDate)?.dueDate
      || scheduledDate : scheduledDate;
  }

  function state(plan, asOf, occurrences, representedEffectiveBy, options) {
    return evaluate(plan, asOf, occurrences, representedEffectiveBy, options).result;
  }
  // The owner export (desk 6893166367; Grok Bot, Plan #6): the debits this
  // owner counts as card-minimum payments, keyed by recorded identity, never
  // by category or payee. Only accepted, posted records are exported, durable
  // and derived alike, after conflict rejection. Grok Bot's answers (2026-11-17):
  // - a disagreement (owner record vs the ledger's link, or two owner records of
  //   one debit) is To confirm: that debit is owned by neither and is named;
  // - an unreadable owner record makes only its own debit unknown when its debit
  //   identity can be read, and names the obligation and what could not be read;
  //   only a record with no readable identity, or a malformed derived packet,
  //   makes the whole export Unavailable (any debit could be the one it owns).
  // Cash-inclusion and issuer-satisfaction gaps concern the amount, not which
  // debit is owned, so they do not withhold the export.
  // Internal only: the hashed identities never enter the publication.
  function ownedDebits(plan, asOf, occurrences, representedEffectiveBy, options) {
    const packet = plan?.cardMinimumCategoryEvidence;
    if (packet != null && (packet.source !== 'lunchmoney-minimum-category'
        || !date(packet.asOf) || !Array.isArray(packet.payments))) {
      return { status: 'unavailable', debitIds: null, unreadable: [{ id: null, label: null, what: 'ledger minimum links' }] };
    }
    const { owned, disagreed, unreadable } = evaluate(plan, asOf, occurrences, representedEffectiveBy, options);
    const names = unreadable.map(({ id, label, what }) => ({ id, label, what }));
    if (unreadable.some(item => item.debitId == null)) return { status: 'unavailable', debitIds: null, unreadable: names };
    const unknown = new Set(unreadable.map(item => item.debitId));
    const conflicts = new Set(disagreed);
    return { status: 'available',
      debitIds: Array.from(new Set(owned)).filter(id => !unknown.has(id) && !conflicts.has(id)).sort(),
      unknownDebitIds: Array.from(unknown).sort(), disagreementDebitIds: Array.from(conflicts).sort(),
      unreadable: names };
  }
  function evaluate(plan, asOf, occurrences, representedEffectiveBy, options) {
    const owned = [], disagreed = [], unreadable = [];
    const category = minimumCategoryEvidence(plan, asOf);
    const disagreements = new Set(category?.disagreements || []);
    const rows = (plan && plan.obligations || []).map(row => {
      const owner = Array.isArray(row.sentPayments) ? row.sentPayments : [];
      const observed = (category?.payments || []).filter(p => p.id === row.id
        && !owner.some(o => o.scheduledDate === p.scheduledDate));
      return observed.length ? { ...row, sentPayments: owner.concat(observed) } : row;
    });
    if (!rows.some(row => row && row.sentPayments != null)) return { owned, disagreed, unreadable, result: {
      status: 'incumbent', asOf, source: 'Forecast.cardMinimumState', payments: [], issues: [], reason: null } };
    const payments = [], issues = [], used = new Set();
    // A reused bank debit cannot establish a household payment action. Inspect
    // all supplied records, including competing purpose or pending evidence;
    // preserve the incumbent allocation and cash calculations below.
    const identityCounts = new Map();
    for (const row of rows) for (const record of Array.isArray(row?.sentPayments) ? row.sentPayments : []) {
      if (typeof record?.debitId === 'string' && record.debitId) {
        identityCounts.set(record.debitId, (identityCounts.get(record.debitId) || 0) + 1);
      }
    }
    const opening = plan?.opening;
    // Legacy names assert inclusion in their attached opening, never earlier.
    // Explicit qualifiers survive a later opening. Attach legacy names to the
    // opening that first asserted them so a historical query cannot gain proof.
    const represented = [].concat((opening && date(opening.asOf)
      ? (opening.representedEvents || []).map(item => item && !Object.prototype.hasOwnProperty.call(item, 'effectiveAsOf')
        ? { ...item, effectiveAsOf: opening.asOf } : item) : []), options?.representedEvents || [], category?.receipts || []);
    for (const row of rows) {
      const statements = statementRows(row, occurrences);
      const records = row && row.sentPayments;
      if (records == null) continue;
      if (!paymentRow(row) || !Array.isArray(records)) {
        issues.push('invalid-sent-payment-input');
        unreadable.push({ id: row?.id || null, label: row?.label || null, what: 'records', debitId: null });
        continue;
      }
      for (const record of records) {
        // Grok Bot Q2: an owner record the ledger's own link contradicts (another card or
        // occurrence for the same debit) counts for neither; the debit reads To confirm.
        if (typeof record?.debitId === 'string' && disagreements.has(record.debitId)) {
          disagreed.push(record.debitId); continue;
        }
        // Backfill or unknown intent cannot become a minimum allocation.
        if (record?.intent !== 'minimum') {
          if (record?.intent !== 'purchase-backfill') {
            issues.push('payment-intent-unconfirmed');
            unreadable.push({ id: row.id, label: row.label || null, what: 'purpose', debitId: typeof record?.debitId === 'string' && /^[a-f0-9]{64}$/.test(record.debitId) ? record.debitId : null });
          }
          continue;
        }
        if (!record || record.confirmed !== true || record.pending !== false
            || !date(record.scheduledDate) || !date(record.postedOn)
            || !date(asOf) || record.currency !== 'cad' || !(cents(record.amount) > 0)
            || typeof record.debitId !== 'string' || !record.debitId
            || !row.payingAccount || record.fundingAccountId !== row.payingAccount
            || occurrences(row, record.scheduledDate, record.scheduledDate).length !== 1
            || (record.cashIncludedAsOf != null && (!date(record.cashIncludedAsOf)
              || record.cashIncludedAsOf < record.postedOn))) {
          issues.push('sent-payment-evidence-unconfirmed');
          unreadable.push({ id: row.id, label: row.label || null, what: 'evidence', debitId: typeof record?.debitId === 'string' && /^[a-f0-9]{64}$/.test(record.debitId) ? record.debitId : null });
          continue;
        }
        if (used.has(record.debitId)) {
          // Two owner allocations of one debit disagree with each other: neither is chosen.
          issues.push('sent-payment-allocated-more-than-once');
          disagreed.push(record.debitId); continue;
        }
        used.add(record.debitId);
        if (record.postedOn > asOf) continue;
        owned.push(record.debitId);
        const statement = statements.find(item => item.scheduledDate === record.scheduledDate);
        const dueDate = statement ? statement.dueDate : record.scheduledDate;
        // Receipt is independent. Existing explicit satisfaction evidence is
        // opening-qualified; a bank debit never manufactures representedEvents.
        const satisfied = represented.some(item => item && item.id === row.id
          && originalDate(plan, row.id, item.date, occurrences) === record.scheduledDate
          && representedEffectiveBy(item, asOf));
        const cashIncluded = record.cashIncludedAsOf != null && record.cashIncludedAsOf <= asOf;
        payments.push({ id: row.id, scheduledDate: record.scheduledDate, date: dueDate,
          occurrenceKey: row.id + '@' + record.scheduledDate,
          ...(category?.payments.includes(record) ? { minimumConfirmationSource: record.evidence === 'card-payment-note'
            ? 'card-payment-note-and-credit' : record.evidence === 'card-statement-minimum-note'
              ? 'household-statement-note' : record.evidence === 'household-minimum-cohort'
                ? 'household-minimum-cohort' : 'household-category' } : {}),
          cashPaymentStatus: 'sent', cashPaid: record.amount, cashSentOn: record.postedOn,
          ...(identityCounts.get(record.debitId) > 1 ? { householdPaymentEvidence: 'conflict' } : {}),
          cashInclusionStatus: cashIncluded ? 'included' : 'unconfirmed',
          issuerMinimumStatus: satisfied ? 'satisfied' : 'unconfirmed',
          additionalCashRequired: satisfied && cashIncluded ? 0 : null });
        if (!cashIncluded) issues.push('sent-payment-cash-inclusion-unconfirmed');
        if (!satisfied) issues.push('issuer-minimum-satisfaction-unconfirmed');
      }
    }
    // No raw evidence identifiers or source documents in the publication.
    return { owned, disagreed, unreadable, result: { status: issues.length ? 'unavailable' : payments.length ? 'ready' : 'incumbent',
      asOf, source: 'Forecast.cardMinimumState', payments,
      issues: Array.from(new Set(issues)),
      reason: issues.length ? 'Card payment sent; cash inclusion or issuer minimum satisfaction is unconfirmed. Additional cash is unknown.' : null } };
  }

    function originalDate(plan, id, value, occurrences) {
    const row = (plan?.obligations || []).find(item => item && item.id === id);
    if (!row) return value;
    const records = statementRows(row, occurrences);
    const original = records.find(item => item.scheduledDate === value);
    if (original) return original.scheduledDate;
    return records.find(item => item.dueDate === value)?.scheduledDate || value;
  }
    return { resolveOccurrences, mappedDate, originalDate, state, ownedDebits, statementRows };
  })();
  /* --------------------------------------------------------------- dates */
  // ISO date strings throughout; arithmetic in UTC so DST can never shift a
  // payday. A date here is a calendar day, not an instant.
  // Instants become household calendar days via financialDate() in
  // America/Vancouver (ACCOUNT_FACTS household timezone). Do not slice a
  // UTC timestamp's YYYY-MM-DD prefix. Calendar-day arithmetic stays UTC.
  const HOUSEHOLD_TIMEZONE = 'America/Vancouver';
  const ISO_CALENDAR_DATE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
  const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/;
  function realCalendarDate(value) {
    const match = ISO_CALENDAR_DATE.exec(value);
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return day <= lengths[month - 1];
  }
  function financialDate(value) {
    if (value == null || value === '') return null;
    const s = String(value).trim();
    if (ISO_CALENDAR_DATE.test(s)) return realCalendarDate(s) ? s : null;
    if (!ISO_INSTANT.test(s)) return null;
    // Validate the source calendar before Date can roll an impossible day
    // forward. This prefix is validation only; the household day below
    // still comes from the actual instant in America/Vancouver.
    if (!realCalendarDate(s.slice(0, 10))) return null;
    const instant = new Date(s);
    if (Number.isNaN(instant.getTime())) return null;
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: HOUSEHOLD_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(instant);
    const year = parts.find(p => p.type === 'year');
    const month = parts.find(p => p.type === 'month');
    const day = parts.find(p => p.type === 'day');
    if (!year || !month || !day) return null;
    return `${year.value}-${month.value}-${day.value}`;
  }
  // Date arithmetic memos (LEAD 10, profiling on invented inputs: one
  // recommend asks addDays ~39,000 times over ~800 distinct inputs). Both
  // functions are pure, and every cached value is a primitive (a number or
  // a string), so a cached result cannot be mutated by a caller. Only a
  // string date and a number offset are memoised; any other argument takes
  // the unmemoised path exactly as before. A call that throws is never
  // cached: the error is raised before the store. A malformed date string
  // makes toUTC return NaN; that NaN is stored and returned like any other
  // number (a hit is tested with === undefined, so NaN is still a hit), and
  // addDays on it throws before storing. Each memo clears at its bound, so
  // a long-running process cannot grow it without limit. They are created on
  // first use, so loading the module constructs no Map of its own here.
  const DATE_MEMO_LIMIT = 8192;
  let toUtcMemo = null;
  let addDaysMemo = null;
  function toUTCUnmemoised(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  }
  function toUTC(iso) {
    if (typeof iso !== 'string') return toUTCUnmemoised(iso);
    if (!toUtcMemo) toUtcMemo = new Map();
    let ms = toUtcMemo.get(iso);
    if (ms === undefined) {
      ms = toUTCUnmemoised(iso);
      if (toUtcMemo.size >= DATE_MEMO_LIMIT) toUtcMemo.clear();
      toUtcMemo.set(iso, ms);
    }
    return ms;
  }
  function fromUTC(ms) {
    return new Date(ms).toISOString().slice(0, 10);
  }
  function addDays(iso, n) {
    if (typeof iso !== 'string' || typeof n !== 'number') return fromUTC(toUTC(iso) + n * 86400000);
    const key = n + '|' + iso;
    if (!addDaysMemo) addDaysMemo = new Map();
    let out = addDaysMemo.get(key);
    if (out === undefined) {
      out = fromUTC(toUTC(iso) + n * 86400000);
      if (addDaysMemo.size >= DATE_MEMO_LIMIT) addDaysMemo.clear();
      addDaysMemo.set(key, out);
    }
    return out;
  }
  // The walk's calendar: addDays(start, i) for i in [0, days). Every probe of
  // a search walks the same days from the same start, so the last list is
  // kept and handed back only for exactly that start and length; any other
  // start or length builds a new one. The list is frozen, so no caller can
  // change a kept date. Same answer as calling addDays on every day.
  let walkDateMemo = null;
  function walkDateList(start, days) {
    if (walkDateMemo && walkDateMemo.start === start && walkDateMemo.dates.length === days) return walkDateMemo.dates;
    const dates = [];
    for (let i = 0; i < days; i++) dates.push(addDays(start, i));
    Object.freeze(dates);
    walkDateMemo = { start, dates };
    return dates;
  }
  function diffDays(a, b) { // b - a in days
    return Math.round((toUTC(b) - toUTC(a)) / 86400000);
  }
  function daysInMonth(y, m) { // m is 1-based
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }
  const dayOk = value => (typeof value === 'number' || typeof value === 'string')
    && value !== '' && Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 31;
  // The nth of every month, clamped to shorter months (day 31 → 30 Sep).
  // Walk to `end` so the same expander serves both the Plan and the longer exported calendar.
  function monthlyDates(day, start, end, firstDue) {
    if (!dayOk(day)) return [];
    const out = [];
    let [y, m] = start.split('-').map(Number);
    for (;;) {
      const d = Math.min(day, daysInMonth(y, m));
      const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      if (iso > end) break;
      if (iso >= start && (!firstDue || iso >= firstDue)) out.push(iso);
      m++; if (m > 12) { m = 1; y++; }
    }
    return out;
  }
  function biweeklyDates(anchor, start, end) {
    if (!isoDay(anchor)) return [];
    const out = [];
    // Walk back so an anchor after `start` still yields any earlier occurrences.
    let t = anchor;
    while (diffDays(start, t) > 0) t = addDays(t, -14);
    while (t <= end) {
      if (t >= start) out.push(t);
      t = addDays(t, 14);
    }
    return out;
  }

  const MONTH_SHORT = [
    '', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];
  // Seaspan payday cycle: Dale's biweekly payroll is the operating-period
  // boundary and the Household Budget spent/planned window. A cycle starts
  // on a Seaspan payday and ends the calendar day before the next Seaspan
  // payday. Amanda salary and child benefit do not reset this cycle.
  function seaspanPayroll(plan) {
    const rows = (plan && plan.income) || [];
    return rows.find(row => row && !declaresOneOffSupersede(row)
      && (row.id === 'payroll' || /seaspan/i.test(row.label || '')))
      || null;
  }
  // #823 one-off income replacing one modelled occurrence. An owner
  // plan.income row { frequency: 'once', date, amount } may carry
  // supersedesOccurrence: { id: 'payrollBonus', date }, naming the
  // modelled 2027 bonus deposit (by its default-basis date) that the
  // owner's own net figure replaces. projectedDalePayroll drops that one
  // deposit at the shared source, so Budget and Road Ahead agree and the
  // bonus is counted once. A row carrying the field is owner one-off
  // income, never Dale payroll: its amount, date and confidence are kept
  // as entered and are never regime-stamped, overwritten or dropped.
  // Refusal: a malformed declaration, or two rows naming the same
  // occurrence, suppresses nothing and makes that row's amount unknown
  // (streamAmount), so dependent figures withhold instead of guessing
  // which entry is right. No field means ordinary additive income.
  const ONE_OFF_SUPERSEDABLE_IDS = new Set(['payrollBonus']);
  function isoDay(value) {
    if (typeof value !== 'string' || !ISO_CALENDAR_DATE.test(value)) return false;
    return new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
  }
  function declaresOneOffSupersede(row) {
    return !!row && typeof row === 'object'
      && Object.prototype.hasOwnProperty.call(row, 'supersedesOccurrence');
  }
  function oneOffSupersedeShapeKey(row) {
    if (!declaresOneOffSupersede(row)) return null;
    const target = row.supersedesOccurrence;
    if (!target || typeof target !== 'object' || Array.isArray(target)) return null;
    if (row.frequency !== 'once' || !isoDay(row.date) || row.scenarioMonthly) return null;
    if (!(typeof row.amount === 'number' && Number.isFinite(row.amount) && row.amount > 0)) return null;
    if (!ONE_OFF_SUPERSEDABLE_IDS.has(target.id) || !isoDay(target.date)) return null;
    // The owner row must not share the modelled id, or represented and
    // settled id@date keys could confuse the two.
    if (ONE_OFF_SUPERSEDABLE_IDS.has(row.id)) return null;
    return target.id + '@' + target.date;
  }
  function oneOffSupersedeAudit(plan) {
    const accepted = new Set();
    const refused = new Set();
    const byKey = new Map();
    for (const row of (plan && plan.income) || []) {
      if (!declaresOneOffSupersede(row)) continue;
      const key = oneOffSupersedeShapeKey(row);
      if (!key) { refused.add(row); continue; }
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(row);
    }
    byKey.forEach((rows, key) => {
      if (rows.length === 1) accepted.add(key);
      else rows.forEach(row => refused.add(row));
    });
    return { accepted, refused };
  }
  function oneOffSupersedeRefused(plan, row) {
    if (!declaresOneOffSupersede(row)) return false;
    if (!oneOffSupersedeShapeKey(row)) return true;
    return oneOffSupersedeAudit(plan).refused.has(row);
  }

  function isDalePayrollStream(stream) {
    if (!stream) return false;
    if (declaresOneOffSupersede(stream)) return false;
    if (stream.id === 'payroll') return true;
    return /seaspan/i.test(`${stream.id || ''} ${stream.label || ''}`);
  }
  function formatSpendingCycleRange(start, end) {
    if (!start || !end) return '';
    const [ys, ms, ds] = String(start).split('-').map(Number);
    const [ye, me, de] = String(end).split('-').map(Number);
    const a = MONTH_SHORT[ms] + ' ' + ds;
    const b = MONTH_SHORT[me] + ' ' + de;
    return a + '–' + b;
  }
  // #962 D3 / #965: the one test of whether a debit the observer named as a
  // near-due bill candidate is held To confirm on that bill (the occurrence
  // is in the debit's own spending cycle) or stays household Other spending
  // (across a payday, or no resolvable cycle). The classifier and the bill
  // detail both read this, so the detail never calls a counted debit a
  // possible payment.
  function nearDueBillCandidateHeld(plan, tx) {
    const nearDue = tx && tx.nearDueBillCandidate;
    if (!nearDue || typeof nearDue.id !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(String(nearDue.date))) return false;
    const cycle = spendingCycle(plan, tx.date);
    return !!(cycle && nearDue.date >= cycle.start && nearDue.date <= cycle.end);
  }

  function spendingCycle(plan, asOf) {
    const stream = seaspanPayroll(plan);
    const day = financialDate(asOf);
    const anchor = stream && financialDate(stream.anchor);
    if (!stream || !anchor || !day) return null;
    const from = addDays(day, -42);
    const to = addDays(day, 42);
    const dates = biweeklyDates(anchor, from, to);
    let start = null;
    let next = null;
    for (const d of dates) {
      if (d <= day) start = d;
      if (d > day && !next) next = d;
    }
    if (!start) return null;
    if (!next) next = addDays(start, 14);
    const end = addDays(next, -1);
    const rangeLabel = formatSpendingCycleRange(start, end);
    return {
      start,
      end,
      nextPayday: next,
      days: diffDays(start, end) + 1,
      rangeLabel,
      label: 'Spending cycle: ' + rangeLabel,
    };
  }
  // Default Plan operating views: this Seaspan payday through the day
  // before the next, then the following payday through the day before
  // the one after that. Derived from spendingCycle; not calendar halves.
  function operatingPayPeriodWindows(plan, asOf) {
    const current = spendingCycle(plan, asOf);
    if (!current || !current.start || !current.end) return [];
    const windows = [{
      id: 'this-pay-period',
      label: 'This Pay Period',
      rangeLabel: formatSpendingCycleRange(current.start, current.end),
      start: current.start,
      end: current.end,
      cycle: current,
      role: 'active',
    }];
    const next = current.nextPayday ? spendingCycle(plan, current.nextPayday) : null;
    if (next && next.start && next.end && next.start !== current.start) {
      windows.push({
        id: 'next-pay-period',
        label: 'Next Pay Period',
        rangeLabel: formatSpendingCycleRange(next.start, next.end),
        start: next.start,
        end: next.end,
        cycle: next,
        role: 'future',
      });
    }
    return windows;
  }
  // Budget timeline windows. The first two entries are the incumbent
  // operating windows (same ids, labels, roles, and objects). Further
  // entries are full Seaspan cycles chained by spendingCycle from the
  // last window's next payday, id `future:<start>`, role `future`.
  // A cycle is included only when its end is on or before `through`.
  // No horizon clipping and no second payroll calendar. Stop — fail
  // closed — when a cycle cannot be named or repeats a start already held.
  function timelinePayPeriodWindows(plan, asOf, through) {
    const windows = operatingPayPeriodWindows(plan, asOf);
    if (!windows.length || !through) return windows;
    const seen = new Set();
    for (let i = 0; i < windows.length; i++) {
      if (windows[i] && windows[i].start) seen.add(windows[i].start);
    }
    let guard = 0;
    while (guard < 120) {
      guard += 1;
      const last = windows[windows.length - 1];
      const nextPayday = last && last.cycle && last.cycle.nextPayday;
      if (!nextPayday) break;
      const cycle = spendingCycle(plan, nextPayday);
      if (!cycle || !cycle.start || !cycle.end || !cycle.nextPayday) break;
      if (cycle.start === last.start || seen.has(cycle.start)) break;
      if (!(cycle.end <= through)) break;
      seen.add(cycle.start);
      const rangeLabel = formatSpendingCycleRange(cycle.start, cycle.end);
      windows.push({
        id: 'future:' + cycle.start,
        label: rangeLabel,
        rangeLabel,
        start: cycle.start,
        end: cycle.end,
        cycle,
        role: 'future',
      });
    }
    return windows;
  }
  // Completed Seaspan cycles before the current operating window. Dates come
  // from spendingCycle, walking back from the day before this payday. Not
  // mixed into defaultView.calendarPeriods. The picker prints these as
  // pastPeriodViews. Fail closed when the cycle cannot be named.
  function completedPayPeriodWindows(plan, asOf, count) {
    const current = spendingCycle(plan, asOf);
    if (!current || !current.start) return [];
    const limit = count != null ? count : 6;
    const windows = [];
    let cursor = addDays(current.start, -1);
    for (let i = 0; i < limit; i++) {
      if (!cursor) break;
      const cycle = spendingCycle(plan, cursor);
      if (!cycle || !cycle.start || !cycle.end || cycle.start >= current.start) break;
      const rangeLabel = formatSpendingCycleRange(cycle.start, cycle.end);
      windows.push({
        id: 'past:' + cycle.start,
        label: i === 0 ? 'Previous Pay Period' : rangeLabel,
        rangeLabel,
        start: cycle.start,
        end: cycle.end,
        cycle,
        role: 'lookback',
        nextPayday: cycle.nextPayday,
      });
      const priorCursor = addDays(cycle.start, -1);
      if (!priorCursor || priorCursor === cursor) break;
      cursor = priorCursor;
    }
    return windows;
  }
  function windowContainingDate(windows, date) {
    if (!date) return null;
    for (let i = 0; i < (windows || []).length; i++) {
      const w = windows[i];
      if (w && w.start && w.end && date >= w.start && date <= w.end) return w;
    }
    return null;
  }
  function coveringSpan(windows) {
    let start = null;
    let end = null;
    for (let i = 0; i < (windows || []).length; i++) {
      const w = windows[i];
      if (!w || !w.start || !w.end) continue;
      if (!start || w.start < start) start = w.start;
      if (!end || w.end > end) end = w.end;
    }
    return start && end ? { start, end } : null;
  }
  // Shift `iso`'s month by `n`, keeping the requested day-of-month and
  // clamping to shorter months (31 January + 3 months → 30 April).
  function addCalendarMonths(iso, n, day) {
    let [y, m] = iso.split('-').map(Number);
    m += n;
    while (m > 12) { m -= 12; y++; }
    while (m < 1) { m += 12; y--; }
    const d = Math.min(day, daysInMonth(y, m));
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }
  // Every 3 months on `day`. Phase comes from `anchor` if present, else
  // `firstDue`. Without a phase-bearing field the expander fails closed:
  // inventing an origin from the caller's `start` would make the same
  // canonical row produce a different schedule for a different view.
  // `firstDue` is also a filter, not a rewrite of the cadence: dates
  // before it are omitted rather than shifted, so an observed historical
  // payment can set the phase without manufacturing a pre-opening unpaid
  // event.
  function quarterlyDates(day, start, end, firstDue, anchor) {
    const phaseIso = anchor || firstDue;
    if (!phaseIso) return [];
    const [y, m] = phaseIso.split('-').map(Number);
    const d = Math.min(day, daysInMonth(y, m));
    const origin = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const out = [];
    let t = origin;
    while (t > start) t = addCalendarMonths(t, -3, day);
    while (t <= end) {
      if (t >= start && (!firstDue || t >= firstDue)) out.push(t);
      t = addCalendarMonths(t, 3, day);
    }
    return out;
  }
  // Once a year on `month`/`day`. Month is 1-based. The month+day pair is the
  // cadence, the same way monthly uses only `day`. Missing or non-integer
  // month/day fails closed rather than inventing 1 January or the caller's
  // start. `firstDue` is a filter, not a rewrite of the calendar day.
  // H2-12: a yearly month and day must name a real calendar day in some year. February 29 is real (it recurs on
  // Feb 28 in common years). April 31, February 30 or 31 and the like never exist: a yearly income or obligation on
  // one is a scheduled-amount unknown (plan-date-invalid) for any window its own schedule would have reached.
  function yearlyMonthDayReal(month, day) {
    const m = Number(month), d = Number(day);
    return Number.isInteger(m) && m >= 1 && m <= 12 && Number.isInteger(d) && d >= 1 && d <= daysInMonth(2000, m);
  }
  // The dates in this window that a yearly term on an impossible day produced. A row with a `timingBefore` cutover
  // has two terms (the prior one before `from`, its own from `from` on); each date is judged by the term that
  // produced it, through the same split `occurrences` uses (termOccurrences), bounded by firstDue and lastDue.
  function impossibleYearlyTerm(term) {
    return !!term && term.frequency === 'yearly' && !yearlyMonthDayReal(term.month, term.day);
  }
  function impossibleYearlyDates(row, start, end) {
    return new Set(row ? termOccurrences(row, start, end).filter(x => impossibleYearlyTerm(x.term)).map(x => x.date) : []);
  }
  function yearlyDates(month, day, start, end, firstDue) {
    const m = Number(month);
    const requestedDay = Number(day);
    if (!Number.isInteger(m) || m < 1 || m > 12) return [];
    if (!Number.isInteger(requestedDay) || requestedDay < 1 || requestedDay > 31) return [];
    const out = [];
    let y = Number(String(start).slice(0, 4)) - 1;
    const endYear = Number(String(end).slice(0, 4));
    if (!Number.isInteger(y) || !Number.isInteger(endYear)) return [];
    while (y <= endYear + 1) {
      const d = Math.min(requestedDay, daysInMonth(y, m));
      const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      if (iso > end) break;
      if (iso >= start && (!firstDue || iso >= firstDue)) out.push(iso);
      y++;
    }
    return out;
  }

  // `lastDue` (an ISO day) ends a recurring schedule: no occurrence after it.
  // Like firstDue it is a filter, never a rewrite of the calendar. It is set
  // only on the served plan, from an ended reviewed Lunch Money recurring item
  // (scripts/provider-observe.js recurringBillScheduleReview).
  // `timingBefore` ({from, frequency, day, month, anchor}) is a cutover set
  // only on the served plan (a reviewed Lunch Money item leading an
  // obligation that has recorded history, #1289 E1): occurrences before
  // `from` keep that earlier timing, so recorded statements and payments stay
  // on their own dates; occurrences on or after `from` follow the row.
  function occurrences(item, start, end) {
    return termOccurrences(item, start, end).map(x => x.date);
  }
  // Each date with the cadence (`term`) that produced it: the row itself, or the prior timing before a cutover.
  function termOccurrences(item, start, end) {
    const prior = item && item.timingBefore && typeof item.timingBefore.from === 'string'
      && /^\d{4}-\d{2}-\d{2}$/.test(item.timingBefore.from) ? item.timingBefore : null;
    let dated;
    if (!prior) dated = cadenceOccurrences(item, start, end).map(date => ({ date, term: item }));
    else {
      const before = { ...item };
      for (const field of ['frequency', 'day', 'month', 'anchor']) {
        delete before[field];
        if (Object.prototype.hasOwnProperty.call(prior, field)) before[field] = prior[field];
      }
      const cut = addDays(prior.from, -1);
      dated = (start <= cut ? cadenceOccurrences(before, start, end < cut ? end : cut).map(date => ({ date, term: before })) : [])
        .concat(end >= prior.from ? cadenceOccurrences(item, start > prior.from ? start : prior.from, end).map(date => ({ date, term: item })) : []);
    }
    const last = item && item.frequency !== 'once' && typeof item.lastDue === 'string'
      && /^\d{4}-\d{2}-\d{2}$/.test(item.lastDue) ? item.lastDue : null;
    return last ? dated.filter(x => x.date <= last) : dated;
  }
  function cadenceOccurrences(item, start, end) { if (!item || typeof item !== 'object') return []; // #2042: a null or non-object schedule expands to no dates, never throws on item.frequency
    if (item.frequency === 'once') {
      return (item.date >= start && item.date <= end) ? [item.date] : [];
    }
    if (item.frequency === 'biweekly') {
      const dates = biweeklyDates(item.anchor, start, end);
      return item.firstDue ? dates.filter(d => d >= item.firstDue) : dates;
    }
    if (item.frequency === 'monthly') {
      return monthlyDates(item.day, start, end, item.firstDue);
    }
    if (item.frequency === 'quarterly') {
      return quarterlyDates(item.day, start, end, item.firstDue, item.anchor);
    }
    if (item.frequency === 'yearly') {
      return yearlyDates(item.month, item.day, start, end, item.firstDue);
    }
    return [];
  }

  // A once outflow due earlier in this pay period still binds its opening.
  // Once rows retain their scheduled date for evidence and debt absorption.
  // When a caller knows the governing payday, a prior period's scheduled
  // outflow is history. An old non-cash charge is never reapplied.
  function onceOutflowDates(item, start, end, periodStart) {
    if (!item || item.frequency !== 'once' || !item.date) return [];
    if (item.date > end || (periodStart && item.date < periodStart)) return [];
    if (item.date >= start) return [item.date];
    if (item.nonCash) return [];
    return [item.date];
  }
  function outflowDates(item, start, end, periodStart) {
    return item && item.frequency === 'once'
      ? onceOutflowDates(item, start, end, periodStart)
      : occurrences(item, start, end);
  }

  function cardMinimumState(plan, asOf, opts) {
    return CardMinimumContract.state(plan, asOf, occurrences, representedEventEffectiveBy, opts);
  }
  function cardMinimumOwnedDebits(plan, asOf, opts) {
    return CardMinimumContract.ownedDebits(plan, asOf, occurrences, representedEventEffectiveBy, opts);
  }
  function minimumCategoryAllocationConflict(plan, payment) {
    const target = (plan?.obligations || []).find(row => row?.id === payment?.id);
    if (!target) return true;
    const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
    const cents = value => typeof value === 'number' && value > 0 && Number.isFinite(value)
      && Number.isSafeInteger(Math.round(value * 100))
      && Math.abs(value * 100 - Math.round(value * 100)) < 1e-7 ? Math.round(value * 100) : null;
    const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
      && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
    const verified = new Set((Array.isArray(payment.verifiedIndependentOwnerDebitIds)
      ? payment.verifiedIndependentOwnerDebitIds : []).filter(hash));
    for (const row of plan.obligations || []) for (const owner of Array.isArray(row.sentPayments) ? row.sentPayments : []) {
      if (!owner) continue;
      if (owner.debitId === payment.debitId) return true;
      const identity = owner.movementIdentity;
      const explicit = owner.confirmed === true && owner.pending === false
        && identity && Object.hasOwn(identity, 'source') && Object.hasOwn(identity, 'debitId')
        && identity.source === 'lunchmoney-minimum-category' && hash(identity.debitId)
        ? identity.debitId : null;
      if (explicit === payment.debitId) return true;
      // A differing owner label is never assumed to be a differing provider ID.
      // Only an explicit shared reference or a legacy hash verified against a
      // distinct posted observation establishes that independence.
      if (explicit || (hash(owner.debitId) && verified.has(owner.debitId))) continue;
      const funding = owner.fundingAccountId || row.payingAccount;
      if (row.debtId === target.debtId && (!funding || funding === payment.fundingAccountId)
          && (!owner.currency || owner.currency === payment.currency)
          && (!day(owner.postedOn) || owner.postedOn === payment.postedOn)
          && (cents(owner.amount) == null || cents(owner.amount) === cents(payment.amount))) {
        // This is ambiguity for withholding only: no amount/date match creates
        // identity, allocation, receipt, liability or another cash movement.
        return true;
      }
    }
    return false;
  }
  function minimumCategoryEvidence(plan, asOf) {
    const packet = plan?.cardMinimumCategoryEvidence;
    const day = value => typeof value === 'string' && ISO_CALENDAR_DATE.test(value)
      && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
    if (packet?.source !== 'lunchmoney-minimum-category' || !day(packet.asOf)
        || !day(asOf) || packet.asOf > asOf || !Array.isArray(packet.payments)) return null;
    const counts = new Map(), keys = new Map();
    // Reject already owner-allocated identities before either sender state or
    // represented receipts can publish a second occurrence's confirmation.
    for (const p of packet.payments) {
      counts.set(p?.debitId, (counts.get(p?.debitId) || 0) + 1);
      const key = p?.id + '@' + p?.scheduledDate;
      keys.set(key, (keys.get(key) || 0) + 1);
    }
    const payments = [], receipts = [], statementNotes = new Map();
    for (const p of packet.payments) {
      const row = (plan.obligations || []).find(r => r.id === p?.id);
      const group = p?.evidence === 'household-minimum-cohort';
      const explicit = p?.evidence === 'card-statement-minimum-note' || group;
      if (!row || row.effect !== 'payment' || row.nonCash
          || !['triangle', 'mbna', 'tdcc', 'cashback', 'travelvisa'].includes(row.debtId)
          || p.confirmed !== true || p.intent !== 'minimum' || p.pending !== false
          || p.currency !== 'cad' || typeof p.amount !== 'number' || !Number.isFinite(p.amount)
          || !(p.amount > 0) || !Number.isSafeInteger(Math.round(p.amount * 100))
          || Math.abs(p.amount * 100 - Math.round(p.amount * 100)) > 1e-7
          || !day(p.scheduledDate) || !day(p.postedOn) || p.postedOn > packet.asOf
          || p.cashIncludedAsOf !== packet.asOf || p.fundingAccountId !== row.payingAccount
          || !['chequing-a', 'chequing-b'].includes(p.fundingAccountId)
          || typeof p.debitId !== 'string' || !/^[a-f0-9]{64}$/.test(p.debitId)
          || minimumCategoryAllocationConflict(plan, p)
          || counts.get(p.debitId) !== 1 || (!explicit && keys.get(p.id + '@' + p.scheduledDate) !== 1)
          || occurrences(row, p.scheduledDate, p.scheduledDate).length !== 1
          || (row.sentPayments != null && !Array.isArray(row.sentPayments))
          || (row.sentPayments || []).some(o => o.scheduledDate === p.scheduledDate)
          || (!explicit && p.evidence !== undefined && (p.evidence !== 'card-payment-note'
            || !['cashback', 'travelvisa', 'tdcc'].includes(row.debtId)))) continue;
      const due = statementOccurrenceDate(plan, row.id, p.scheduledDate);
      const occurrence = obligationOccurrences(row, p.scheduledDate < due ? p.scheduledDate : due,
        p.scheduledDate > due ? p.scheduledDate : due)
        .find(o => o.scheduledDate === p.scheduledDate);
      // Forecast alone decides amount satisfaction. This is the household's
      // category confirmation, never a fabricated issuer posting transaction.
      // A noted TD debit reaches here only when card coverage paired it with
      // the card's posted PAYMENT - THANK YOU credit (the observer qualifies
      // it): that credit is the issuer's receipt (lead dispatch U4, option A).
      // A noted payment that cannot satisfy the minimum is dropped, so the
      // minimum stays To confirm rather than sent with the issuer unknown.
      const satisfies = occurrence?.confidence === 'confirmed' && occurrence.amount > 0
        && Math.round(p.amount * 100) >= Math.round(occurrence.amount * 100);
      if (explicit) {
        if (group && (!satisfies || !occurrence.statement || p.postedOn > due
          || !['cashback', 'travelvisa', 'tdcc'].includes(row.debtId))) continue;
        CardPeriodMovement?.collectStatementNote(statementNotes, p, occurrence);
        continue;
      }
      if (p.evidence === 'card-payment-note' && !satisfies) continue;
      payments.push(p);
      if (satisfies) {
        receipts.push({ id: p.id, date: p.scheduledDate, effectiveAsOf: packet.asOf });
      }
    }
    CardPeriodMovement?.publishStatementNotes(statementNotes, keys, payments, receipts, packet.asOf);
    // Grok Bot Q2: debits whose ledger link contradicts an owner record (the observer's
    // derived packet names them; identities only, validated as such).
    const disagreements = Array.isArray(packet.disagreements)
      ? packet.disagreements.filter(id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)) : [];
    return { payments, receipts, disagreements };
  }
  // Pending and reversed evidence identifies only a card and occurrence.
  // Neither releases a reserve. Sent or posted proof supersedes pending
  // (lead ruling C, 2026-11-19). Bills decides whether a separate payment
  // still covers a reversed occurrence.
  function cardMinimumPendingKeys(plan, asOf, list = 'pendingPayments', field = 'pendingOn') {
    const keys = new Set();
    const packet = plan?.cardMinimumCategoryEvidence;
    const day = value => typeof value === 'string' && ISO_CALENDAR_DATE.test(value)
      && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
    if (packet?.source !== 'lunchmoney-minimum-category' || !day(packet.asOf) || !day(asOf)
        || packet.asOf > asOf || !Array.isArray(packet[list])) return keys;
    const posted = minimumCategoryEvidence(plan, asOf);
    const counts = new Map();
    for (const p of packet[list]) counts.set(p?.id + '@' + p?.scheduledDate, (counts.get(p?.id + '@' + p?.scheduledDate) || 0) + 1);
    for (const p of packet[list]) {
      const row = (plan.obligations || []).find(r => r && r.id === p?.id);
      if (!row || row.effect !== 'payment' || row.nonCash
          || !['triangle', 'mbna', 'tdcc', 'cashback', 'travelvisa'].includes(row.debtId)
          || !day(p.scheduledDate) || !day(p[field]) || p[field] > packet.asOf
          || counts.get(p.id + '@' + p.scheduledDate) !== 1
          || occurrences(row, p.scheduledDate, p.scheduledDate).length !== 1
          || (list === 'pendingPayments' && (Array.isArray(row.sentPayments) && row.sentPayments.some(o => o && o.scheduledDate === p.scheduledDate)
          || (posted?.payments || []).some(o => o.id === p.id && o.scheduledDate === p.scheduledDate)))) continue;
      keys.add(p.id + '@' + statementOccurrenceDate(plan, p.id, p.scheduledDate));
    }
    return keys;
  }
  function statementOccurrenceDate(plan, id, date) {
    return CardMinimumContract.mappedDate(plan, id, date, occurrences);
  }
  function statementOccurrenceIdentity(plan, id, date) {
    return CardMinimumContract.originalDate(plan, id, date, occurrences);
  }
  // An issuer minimum read after payments had posted (`paymentsReflectedThrough` on its statement
  // occurrence) already reflects every payment dated on or before that day: neither the categorized
  // ledger matcher nor card coverage may credit one of them to that occurrence again (owner
  // 2026-11-23, Grok Bot condition). Returns the date for one valid statement record, else null.
  function statementPaymentsReflectedThrough(plan, id, scheduledDate) {
    const row = (plan?.obligations || []).find(item => item && item.id === id);
    if (!row || row.statementOccurrences == null) return null;
    const records = CardMinimumContract.statementRows(row, occurrences)
      .filter(record => record.scheduledDate === scheduledDate);
    return records.length === 1 && typeof records[0].paymentsReflectedThrough === 'string'
      ? records[0].paymentsReflectedThrough : null;
  }
  // Durable issuer knowledge is narrower than cash replay eligibility. Only
  // the optional minimum contract and one valid original occurrence qualify.
  function cardMinimumReceiptIdentity(plan, item) {
    const row = (plan?.obligations || []).find(row => row && row.id === item?.id);
    if (!row || row.effect !== 'payment' || !row.debtId || row.nonCash
        || (row.sentPayments == null && row.statementOccurrences == null)) return null;
    const original = statementOccurrenceIdentity(plan, row.id, item.date);
    return typeof original === 'string' && ISO_CALENDAR_DATE.test(original)
      && new Date(original + 'T00:00:00Z').toISOString().slice(0, 10) === original
      && occurrences(row, original, original).length === 1 ? original : null;
  }
  function representedOccurrence(plan, id, date, asOf, opts) {
    const original = statementOccurrenceIdentity(plan, id, date);
    const due = statementOccurrenceDate(plan, id, original);
    return representedKeySet(plan, opts, asOf).has(id + '@' + due);
  }
  function obligationOccurrences(row, start, end, periodStart) {
    const dates = CardMinimumContract.resolveOccurrences(row, start, end, occurrences, outflowDates);
    // A statement can move a once minimum across payday in either direction.
    // Apply the period boundary to its effective due date after replacement.
    return periodStart && row.frequency === 'once' ? dates.filter(occ => occ.date >= periodStart) : dates;
  }
  // A supplied confidence value is carried as given — a blank or malformed
  // word ('' / 0 / false) stays visible so the period-term trust check can
  // fail it closed. Only an absent (undefined / null) word becomes null,
  // which the waterfall still treats as estimated.
  function suppliedConfidence(value) {
    return value === undefined || value === null ? null : value;
  }
  // Only an absent word defaults to estimated; a supplied blank or falsy
  // word is kept so the period and planned-cost trust gates reject it.
  function confidenceOrEstimated(value) {
    return value === undefined || value === null ? 'estimated' : value;
  }
  // A schedule-trusted settlement never makes a tag more certain: only
  // 'confirmed' weakens to 'estimated'. Absent, blank, unknown, unavailable
  // or any other word is left exactly as supplied.
  function trustWeakenedConfidence(event) {
    return event && event.confidence === 'confirmed' ? { confidence: 'estimated' } : {};
  }
  // A linked bill with a cutover (timingBefore, #1511): an occurrence before
  // the cutover keeps the plan's day and the plan's date tag (carried in
  // timingBefore.dateConfidence); one on or after it takes the bill's served
  // tag. Only a bill with a cutover carries a per-occurrence date tag, and
  // only a closed word; a tag never becomes more certain than its timing.
  function billCutoverDateTrust(bill, date) {
    const prior = bill && bill.timingBefore;
    if (!prior || typeof prior.from !== 'string') return {};
    const word = date < prior.from ? prior.dateConfidence : bill.dateConfidence;
    return word === 'confirmed' || word === 'estimated' ? { dateConfidence: word }
      : date < prior.from ? { dateConfidence: 'estimated' } : {};
  }
  function occurrenceTrustFields(event) {
    const fields = { confidence: suppliedConfidence(event && event.confidence) };
    if (event && (event.dateConfidence === 'confirmed' || event.dateConfidence === 'estimated')) {
      fields.dateConfidence = event.dateConfidence;
    }
    return fields;
  }
  function minimumStateIfAny(plan, asOf, opts) {
    if (!(plan?.obligations || []).some(row => row?.sentPayments != null)
        && !minimumCategoryEvidence(plan, asOf)?.payments.length) return null;
    return cardMinimumState(plan, asOf, opts);
  }
  // One loop over events of a single (plan, asOf, opts) asks the same
  // question for every event. Evaluate it at most once for that loop and
  // drop it with the loop: nothing is stored beyond the caller's frame,
  // so no statement or financial state is memoized across calls.
  function minimumStateForLoop(plan, asOf, opts) {
    let evaluated = false, value = null;
    return () => {
      if (!evaluated) { value = minimumStateIfAny(plan, asOf, opts); evaluated = true; }
      return value;
    };
  }
  function minimumPaymentFor(plan, event, asOf, opts, loopState) {
    if (!event || event.kind !== 'obligation' || event.effect !== 'payment') return null;
    const minimums = loopState ? loopState() : minimumStateIfAny(plan, asOf, opts);
    if (!minimums) return null;
    const matches = minimums.payments.filter(row => row.id === event.id
      && row.scheduledDate === (event.scheduledDate || event.date));
    if (!matches.length) return null;
    const amount = roundCent(matches.reduce((sum, row) => sum + row.cashPaid, 0));
    // Household payment action is separate from issuer satisfaction and cash
    // inclusion. Only validated, posted minimum-intent allocations reach here.
    const required = event.minimumAmount != null ? event.minimumAmount : -event.amount;
    const established = event.confidence === 'confirmed' && Number.isFinite(required) && required > 0;
    const complete = established
      && Math.round(amount * 100) >= Math.round(required * 100);
    return { ...matches[0], cashPaid: amount,
      householdPaymentStatus: matches.some(row => row.householdPaymentEvidence === 'conflict')
        ? 'unconfirmed' : !established ? 'sent' : complete ? 'paid' : 'partial',
      cashSentDates: Array.from(new Set(matches.map(row => row.cashSentOn))).sort(),
      cashInclusionStatus: matches.every(row => row.cashInclusionStatus === 'included') ? 'included' : 'unconfirmed',
      additionalCashRequired: matches.every(row => row.additionalCashRequired === 0) ? 0 : null };
  }
  function applyMinimumSent(events, plan, start, opts) {
    if (!(plan?.obligations || []).some(row => row?.sentPayments != null)
        && !minimumCategoryEvidence(plan, start)?.payments.length) return events;
    const loopState = minimumStateForLoop(plan, start, opts);
    return events.map(event => {
      const sent = minimumPaymentFor(plan, event, start, opts, loopState);
      return sent ? { ...event, amount: 0,
        minimumAmount: event.minimumAmount != null ? event.minimumAmount : -event.amount,
        minimumPayment: sent } : event;
    });
  }

  // The household CASH minimum on a capitalising obligation (the HELOC).
  // The interest itself is a non-cash `capitalise` event in expandEvents;
  // the cash minimum is a separate planned outflow keyed by `cashDay` /
  // `cashFirstDue`. One rule: expandEvents emits that cash as `kind:
  // obligation` (Forecast Required debt), the Plan bills list prints it
  // once, and the Credit page reads `nextCashMinimum`, so those surfaces
  // cannot invent different dates or amounts. Empty when the obligation
  // is not capitalising or declares no cash minimum.
  // A dated amountSchedule resolves each cash date's amount from the cycle it
  // pays (capitalisingCashLegAmount); an invalid schedule or an unresolvable
  // cycle emits nothing for the row, and capitalisingCashMinimumUnknowns
  // names it so dependent answers withhold.
  // The cash leg's own schedule: the row's cadence and bounds (lastDue,
  // month, anchor) with the cash day and cash first due. An ended row's
  // cash minimum stops at its last cash date on or before lastDue, the same
  // filter every other recurring schedule applies.
  function capitalisingCashSchedule(o) {
    const schedule = {
      frequency: o.frequency,
      day: o.cashDay,
      firstDue: o.cashFirstDue || o.firstDue || null,
      // E1 cutover for the cash leg: earlier cash days stay on their own day.
      ...(o.cashTimingBefore ? { timingBefore: o.cashTimingBefore } : {}),
    };
    for (const field of ['lastDue', 'month', 'anchor']) {
      if (Object.prototype.hasOwnProperty.call(o, field)) schedule[field] = o[field];
    }
    return schedule;
  }
  function capitalisingCashMinimumDates(o, start, end) {
    return outflowDates(capitalisingCashSchedule(o), start, end);
  }
  function capitalisingCashMinimumUnknowns(o, start, end) {
    // Gated on applicability (a scheduled capitalising row with a cash day),
    // never on whether some raw cash amount looks positive: a selected term
    // that declares its cash minimum unknown is unknown even when the regular
    // cash amount is zero or omitted. A known zero emits nothing here.
    if (!o || !o.nonCash || o.cashDay == null || !obligationHasAmountSchedule(o)) return [];
    const legs = capitalisingCashMinimumDates(o, start, end).map(date => ({ date, leg: capitalisingCashLegAmount(o, date) }));
    if (legs.some(row => row.leg.invalid)) return legs.length ? [legs[0].date] : [start];
    return legs.filter(row => row.leg.amount == null).map(row => row.date);
  }
  function capitalisingCashMinimumOccurrences(o, start, end) {
    if (o && obligationHasAmountSchedule(o)) {
      if (!o.nonCash || o.cashDay == null || !capitalisingCashLegMayBePositive(o)) return [];
      const legs = capitalisingCashMinimumDates(o, start, end).map(date => ({ date, leg: capitalisingCashLegAmount(o, date) }));
      if (legs.some(row => row.leg.invalid)) return [];
      return legs.filter(row => row.leg.amount != null && row.leg.amount > EPSILON).map(({ date, leg }) => ({
        date,
        amount: roundCent(leg.amount),
        label: o.cashLabel || o.label,
        confidence: leg.term && leg.term.confidence === 'estimated' ? 'estimated'
          : confidenceOrEstimated(o.cashConfidence ?? o.confidence),
        payingAccount: o.payingAccount || null,
        debtId: o.debtId || null,
        id: o.id,
      }));
    }
    const cashAmt = capitalisingCashLegAmount(o, null).amount;
    if (!o || !o.nonCash || !(cashAmt > EPSILON) || o.cashDay == null) return [];
    const dates = capitalisingCashMinimumDates(o, start, end);
    return dates.map(date => ({
      date,
      amount: roundCent(cashAmt),
      label: o.cashLabel || o.label,
      confidence: confidenceOrEstimated(o.cashConfidence ?? o.confidence),
      payingAccount: o.payingAccount || null,
      debtId: o.debtId || null,
      id: o.id,
    }));
  }

  /* --------------------------------------------------------------- money */
  // Half a cent. Balances are built by adding and subtracting floats, so a
  // figure that is exactly the buffer can land at 499.9999999999999. Comparing
  // that with `<` reports a breach that does not exist, and the recommender
  // then answers $0. Every buffer comparison goes through these two —
  // simulate's breachesBuffer and each week's belowBuffer included, so a
  // float landing a hair under the buffer is not a breach on one published
  // fact and on-plan on another. A real breach of a cent or more still is.
  // The page reads the same helper as Forecast.below.
  const EPSILON = 0.005;
  const atLeast = (value, floor) => value >= floor - EPSILON;
  const below = (value, floor) => value < floor - EPSILON;
  // Float noise floor for an UNROUNDED remainder: the debt walk's
  // additions and subtractions leave dust around 1e-13 on household
  // magnitudes, so a leftover at or below this is the walk's own
  // arithmetic noise, not money. A real remainder — a sub-cent tail
  // like 0.004 included — sits orders of magnitude above it.
  const REMAINDER_DUST = 1e-9;

  // What a facility owes TODAY. Pending charges are ALREADY INCURRED, so they
  // belong to the opening balance: a card whose posted balance is under its
  // limit but whose pending charges take it over is over its limit, and the
  // settlement is bookkeeping rather than a decision.
  //
  // One rule, three consumers — the debt walk opens on it, headroom is measured
  // against it, and the renewal compounds from it. It is a function rather than
  // three copies of one expression because two copies had already disagreed
  // once: the Travel Visa published $0 available beside a derived $21.69,
  // because one of them knew about $165.13 of pending charges and the other
  // did not.
  function postedPlusPending(posted, pending) {
    const amount = pending || 0;
    // Add bank-reported cent amounts as cents before comparing to a limit.
    // Preserve finer precision if a caller supplies a modelled balance.
    if (roundCent(posted) === posted && roundCent(amount) === amount) {
      return (Math.round(posted * 100) + Math.round(amount * 100)) / 100;
    }
    return posted + amount;
  }
  const openingBalance = debt => postedPlusPending(debt.balance, debt.pending);
  const pendingUnknown = x => !!(x && (x.pendingUnknown === true || x.unknownPending === true));
  // The balance a facility is known to owe. With pending unknown it is the
  // posted balance alone, as utilisation reads it: a stale dated pending value
  // is not a known exposure and is never added to a published balance.
  const knownOwed = debt => (pendingUnknown(debt) ? postedPlusPending(debt.balance, 0) : openingBalance(debt));
  // Published headroom and over-limit. Known pending is already inside
  // `openingBalance`. Unknown pending is not $0: posted room is not published,
  // and under-limit is not claimed, until pending is observed. A posted
  // balance already over the limit is over regardless of pending.
  function publishedAvailable(limit, used, unknownPending) {
    if (limit == null) return null;
    if (unknownPending && !(used > limit)) return null;
    return Math.max(0, limit - used);
  }
  function publishedOverLimit(limit, used, unknownPending) {
    if (limit == null) return false;
    if (used > limit) return true;
    if (unknownPending) return null;
    return false;
  }
  function publishedOverLimitBy(limit, used, unknownPending) {
    if (limit == null) return 0;
    if (unknownPending && !(used > limit)) return null;
    return Math.max(0, used - limit);
  }

  // Live cash balances live on `plan.startingCash.breakdown` /
  // `heldElsewhere`. The published opening total, the matching `assets[]`
  // cash rows, and Chequing B overdraft usage are derived from those
  // rows. Synthetic fixtures may still pass `startingCash.amount` or
  // `revolvingExtra[].used` with no cash id.
  function cashAccount(plan, id) {
    const cash = (plan && plan.startingCash) || {};
    const rows = (cash.breakdown || []).concat(cash.heldElsewhere || []);
    return rows.find(r => r.id === id) || null;
  }
  // Live Current Balance on the payday operating sheet is posted cash in
  // the planning hub only: canonical `chequing-a` / BILLS ACCOUNT.
  // Chequing B / WEEKLY SPENDING, designated savings, TENNIS INCOME, and
  // every other cash-type row stay out of that headline. Owner 2026-09-21:
  // that hub is the current-pay-period planning account; other accounts
  // are allocation destinations and deduction evidence, not Current
  // Balance. Fail closed when the hub row is missing or untrusted — do
  // not substitute Weekly, a pooled A+B sum, or startingCash.amount.
  // Owner 2026-09-18: Forecast walk and paydayAllocation spendable opening
  // (`startingCashAmount`) is still the chequing-only pool (A+B).
  // Designated reserve is the incumbent `savings` / EMERGENCY SAVING row
  // only — it stays on the breakdown as household asset / reserve
  // evidence and is not ordinary spendable opening. Case K: the walk must
  // not silently spend that reserve. Synthetic fixtures may still pass
  // startingCash.amount with no cash id.

  const HOUSEHOLD_CHEQUING_IDS = ['chequing-a', 'chequing-b'];
  const DESIGNATED_RESERVE_ID = 'savings';
  // Confirmed purpose only. The observer owns the ephemeral cash evidence;
  // Forecast reconciles it. Neither history nor a proposal is a balance.
  const SAVINGS_INSTRUCTIONS_HELD = 'Additional savings proposals are withheld until the funding plan accounts for existing assignments and the cash used to pay each cost.';
  const SAVINGS_ALIAS = /^[a-z][a-z0-9-]{0,63}$/;
  // The one money qualification for a card row: explicit CAD, no currency conflict or unconfirmed settlement, and
  // strict signed cents, else null. The card publication reads it as its money primitive and
  // pendingHoldReleases reads it for every leg and final, so a row the card would withhold never drops a hold.
  function cardMoneyCents(tx) {
    return tx?.coverageCurrencyConflict !== true && tx?.currencySettlementUnconfirmed !== true
      && typeof tx?.currency === 'string' && tx.currency.trim().toLowerCase() === 'cad' ? savingsCents(tx.amount, true) : null;
  }
  // Savings Phase 2 (ATLAS-080): settlement relief derived from ONE Phase 1
  // effectiveEvidence output. The contract stays the sole evidence writer;
  // this is a pure read — shape-validated, never mutating the evidence, the
  // plan, or any plan row, and never writing settledOn. Returns null when no
  // usable evidence was supplied, in which case every caller behaves exactly
  // as before this seam existed. The index is keyed by commitment id over
  // links effective on or before `cutoff`: linkedPaidCents sums the
  // qualifying assignments; a link carrying any reversal — or a malformed
  // assignment — contributes nothing and marks the commitment uncertain
  // instead (a reversal establishes neither re-owed nor cancelled, so gross
  // assigned is never read as net).
  function settlementReliefIndex(evidence, cutoff) {
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)
        || !Array.isArray(evidence.commitments) || !savingsDate(cutoff)) return null;
    const index = new Map();
    for (const entry of evidence.commitments) {
      if (!entry || typeof entry !== 'object' || typeof entry.goalId !== 'string'
          || !entry.goalId.startsWith('commitment:') || !Array.isArray(entry.links)) continue;
      const id = entry.goalId.slice('commitment:'.length);
      if (!id) continue;
      let linkedPaidCents = 0, uncertain = false, seen = false, completedOn = null;
      for (const link of entry.links) {
        if (!link || typeof link !== 'object' || !savingsDate(link.effectiveDate)
            || link.effectiveDate > cutoff) continue;
        seen = true;
        if (Array.isArray(link.reversals) && link.reversals.length) { uncertain = true; continue; }
        if (!Number.isSafeInteger(link.assignedCents) || link.assignedCents < 0) { uncertain = true; continue; }
        linkedPaidCents += link.assignedCents;
        if (link.assignedCents > 0 && (!completedOn || link.effectiveDate > completedOn)) completedOn = link.effectiveDate;
        if (!Number.isSafeInteger(linkedPaidCents)) { uncertain = true; linkedPaidCents = 0; }
      }
      if (!seen) continue;
      const prior = index.get(id);
      if (prior) {
        prior.uncertain = prior.uncertain || uncertain;
        prior.linkedPaidCents += linkedPaidCents;
        if (completedOn && (!prior.completedOn || completedOn > prior.completedOn)) prior.completedOn = completedOn;
        if (!Number.isSafeInteger(prior.linkedPaidCents)) prior.uncertain = true;
      } else index.set(id, { linkedPaidCents, uncertain, completedOn });
    }
    return index;
  }
  // Judge one commitment row against the index. null = the commitment has
  // no qualifying links, so no relief surface applies and the caller keeps
  // its existing figures untouched. Otherwise either an exact remaining for
  // a fixed-cost row, or uncertain: v1 withholds the remaining figure (and
  // dependent calculations withhold with it) for ranged rows,
  // over-assignment (never silently capped to the row amount), and
  // reversal-tainted or malformed link evidence.
  // A4a: an adapter to Forecast.savingsItemLedger's entry core, which owns
  // P and U. Its legacy withholding is preserved exactly (effects inactive):
  // unknown paid/unpaid or any overspend disclosure reads uncertain.
  function settlementRowRelief(index, row, amountCents) {
    if (!index || !row || row.id == null) return null;
    const entry = index.get(row.id);
    if (!entry) return null;
    // A4b: an entry the item ledger owns is already its judged P and U.
    // Overspend there is a disclosure, not another debit: U is 0.
    if (entry.source === SAVINGS_LEDGER_SOURCE) return entry.uncertain ? { uncertain: true }
      : entry.ownerPaidCents != null ? { linkedPaidCents: entry.paidCents - entry.ownerPaidCents,
        ownerPaidCents: entry.ownerPaidCents, ownerConfirmedOn: entry.confirmedOn, remainingCents: entry.unpaidCents }
      : { linkedPaidCents: entry.paidCents, remainingCents: entry.unpaidCents };
    // A5: owner-only partial proof is P = C; U = max(L - P, 0). Never closes.
    if (entry.source === OWNER_PAID_SOURCE) {
      const owned = savingsLedgerEntry({ plannedCents: row.amount == null ? null : amountCents,
        owner: { status: 'partial', cents: entry.ownerPaidCents, confirmedOn: entry.confirmedOn } });
      if (owned.paid.cents == null || owned.unpaid.cents == null || owned.overspend.cents !== 0) return { uncertain: true };
      return { linkedPaidCents: 0, ownerPaidCents: owned.paid.cents, ownerConfirmedOn: entry.confirmedOn,
        remainingCents: owned.unpaid.cents };
    }
    const judged = savingsLedgerEntry({ plannedCents: row.amount == null ? null : amountCents,
      transactions: entry.uncertain ? { status: 'unknown', reason: 'settlement-uncertain' }
        : { status: 'known', chargeCents: entry.linkedPaidCents, refundCents: 0 } });
    if (judged.paid.cents == null || judged.unpaid.cents == null || judged.overspend.cents !== 0) return { uncertain: true };
    return { linkedPaidCents: judged.paid.cents, remainingCents: judged.unpaid.cents };
  }
  // Payment lifecycle derives only from the same effective evidence as relief.
  // Keep Paid in its effective transaction's native pay period; retire only
  // at a later opening. No calendar, ambiguous identity or uncertain relief
  // can retire a requirement. This never writes or substitutes settledOn.
  function commitmentPaymentLifecycle(plan, row, asOf, index, mode) {
    // A5 (R1/R5): a valid settledOn is the owner's full confirmation. The
    // item is Paid for the rest of the pay period holding that confirmation
    // date and retires at the next opening. confirmedOn is a confirmation
    // date, never a payment date: paidOn stays null. Opt-in (display roster
    // only): every incumbent caller keeps its settled-row handling.
    if (mode?.owner) {
      const confirmedOn = row && commitmentSettledBy(row, asOf) ? commitmentSettledOn(row) : null;
      if (!confirmedOn || (plan.commitments || []).filter(c => c?.id === row.id).length !== 1
          || [...(plan.bills || []), ...(plan.budget?.categories || [])].some(c => c?.id === row.id)) return null;
      const cycle = spendingCycle(plan, asOf);
      return { paymentStatus: 'paid', paymentSource: 'owner-confirmed', confirmedOn, paidOn: null,
        paymentRetired: !cycle || confirmedOn < cycle.start };
    }
    // A4b: the item ledger feeds need and cost only. Paid / retirement from
    // that evidence is the owner lifecycle's (A5); no payment date is read.
    if (row && index?.get(row.id)?.source === SAVINGS_LEDGER_SOURCE) return null;
    const relief = settlementRowRelief(index, row, savingsCents(commitmentNeed(row)));
    if (!relief || relief.uncertain || relief.remainingCents !== 0 || relief.linkedPaidCents <= 0
        || (plan.commitments || []).filter(c => c?.id === row.id).length !== 1
        || [...(plan.bills || []), ...(plan.budget?.categories || [])].some(c => c?.id === row.id)) return null;
    const paidOn = index.get(row.id).completedOn, cycle = spendingCycle(plan, asOf);
    return { paymentStatus: 'paid', paidOn, paymentRetired: !!(cycle && paidOn < cycle.start) };
  }
  // Publication only: original stated cost of the eligible native commitment,
  // linked-paid evidence at the opening, and the relief authority's unpaid cost.
  // None is Saved or feasibility shortfall. Ranges have no point amount.
  function unavailableCommitmentCost(asOf) {
    const unknown = () => ({ status: 'unavailable', amount: null, range: null });
    return { asOf, originalCost: unknown(), confirmedLinkedPaid: unknown(), unpaidCost: unknown() };
  }
  function commitmentPublicationCost(plan, row, asOf, index, configured, opts) {
    const result = unavailableCommitmentCost(asOf);
    if (!savingsDate(asOf) || !row || typeof row.id !== 'string' || !row.id
        || (plan.commitments || []).filter(c => c && c.id === row.id).length !== 1
        || (plan.bills || []).some(b => b && b.id === row.id)
        || (plan.budget?.categories || []).some(c => c && c.id === row.id)
        || row.group && (plan.groups || []).filter(g => g && g.id === row.group).length > 1
        || commitmentSettledBy(row, asOf)) return result;
    const point = savingsCents(commitmentNeed(row)), low = savingsCents(row.amountMin), high = savingsCents(row.amountMax);
    if (point != null) result.originalCost = { status: 'known', amount: point / 100, range: null };
    else if (row.amount == null && low != null && high != null && high >= low)
      result.originalCost = { status: 'known', amount: null, range: { min: low / 100, max: high / 100 } };
    const taggedSpend = savingsCommitmentTaggedSpend(plan, row, asOf, opts);
    if (taggedSpend) result.taggedSpend = taggedSpend;
    // No evidence is distinct from confirmed zero. Malformed configured input
    // and uncertain relief withhold paid/unpaid facts rather than inventing zero.
    if (index && !index.has(row.id) && savingsLedgerNamedIds.get(index)?.has(row.id)) return result;
    if (!index || savingsLedgerOnlyIndexes.has(index) && !index.has(row.id)) {
      if (!configured) for (const key of ['confirmedLinkedPaid', 'unpaidCost']) result[key].status = 'unconfigured';
      return result;
    }
    const relief = settlementRowRelief(index, row, point);
    if (relief?.uncertain) return result;
    result.confirmedLinkedPaid = { status: 'known', amount: relief ? relief.linkedPaidCents / 100 : 0, range: null };
    if (relief?.ownerPaidCents != null) {
      // A5: the owner's word, labelled as owner-confirmed. Its date is the
      // confirmation date. Paid is that amount; no transaction cents beside it.
      result.ownerConfirmation = { status: 'partial', amount: relief.ownerPaidCents / 100, confirmedOn: relief.ownerConfirmedOn,
        dateRole: 'owner-confirmation' };
      result.paid = { status: 'known', amount: (relief.linkedPaidCents + relief.ownerPaidCents) / 100, range: null };
    }
    result.unpaidCost = relief ? { status: 'known', amount: relief.remainingCents / 100, range: null }
      : { ...result.originalCost };
    return result;
  }
  // Aggregate only exact native members through the incumbent cents validator.
  // Missing or ambiguous membership withholds the fact, never a subtotal.
  // Projected survivors retain their actual opening asOf, never future payment.
  function aggregateCommitmentCost(members, asOf, unresolvedTag = false) {
    // Historical backing retains inactive intent in its roster. Only the new
    // facts exclude those incumbent retired/disabled occurrences; old roster,
    // needed and saved publications keep their existing semantics.
    members = members.filter(member => !member.inactive);
    const result = unavailableCommitmentCost(asOf);
    if (!members.length || new Set(members.map(i => i.key || i.id)).size !== members.length
        || members.some(i => !i.commitmentCost || i.commitmentCost.asOf !== asOf)) return result;
    for (const key of ['originalCost', 'confirmedLinkedPaid', 'unpaidCost']) {
      const facts = members.map(i => i.commitmentCost[key]);
      if (facts.some(f => !f || f.status === 'unavailable')) continue;
      if (facts.some(f => f.status === 'unconfigured')) { result[key].status = 'unconfigured'; continue; }
      let min = 0, max = 0, ranged = false, known = true;
      for (const fact of facts) {
        const point = savingsCents(fact.amount), low = savingsCents(fact.range?.min), high = savingsCents(fact.range?.max);
        if (fact.status !== 'known' || point == null && (low == null || high == null || high < low)) { known = false; break; }
        min += point ?? low; max += point ?? high; ranged ||= point == null;
      }
      if (known && Number.isSafeInteger(min) && Number.isSafeInteger(max)) result[key] = {
        status: 'known', amount: ranged ? null : min / 100, range: ranged ? { min: min / 100, max: max / 100 } : null };
    }
    const tagged = members.map(i => i.commitmentCost.taggedSpend).filter(Boolean);
    if (unresolvedTag || tagged.some(fact => fact.status === 'withheld')) {
      result.taggedSpend = { status: 'withheld', amount: null, range: null, reason: 'tag-tally-withheld' };
    } else if (tagged.length && tagged.every(fact => fact.status === 'known'
        && Number.isSafeInteger(savingsCents(fact.amount)))) {
      const total = tagged.reduce((sum, fact) => sum + savingsCents(fact.amount), 0);
      const pendingOf = key => tagged.reduce((sum, fact) => sum + (savingsCents(fact[key] || 0) || 0), 0);
      const pending = pendingOf('pendingAmount'), pendingRefund = pendingOf('pendingRefundAmount');
      const recon = tagged.flatMap(fact => fact.recon || []);
      if ([total, pending, pendingRefund].every(Number.isSafeInteger)) result.taggedSpend = savingsTaggedSpendFact({
        cents: total, pendingCents: pending, pendingRefundCents: pendingRefund, recon });
    }
    // A5: with any owner-confirmed member, Paid is each member's own Paid
    // fact (owner amount; Unknown for an unstated full amount; otherwise the
    // linked assignment), summed once. One member keeps its confirmation.
    const owned = members.map(i => i.commitmentCost.ownerConfirmation).filter(Boolean);
    if (owned.length) {
      const facts = members.map(i => i.commitmentCost.ownerConfirmation ? i.commitmentCost.paid : i.commitmentCost.confirmedLinkedPaid);
      const cents = facts.map(f => f?.status === 'known' ? savingsCents(f.amount) : null);
      const sum = cents.every(c => c != null) ? cents.reduce((a, b) => a + b, 0) : null;
      result.paid = sum != null && Number.isSafeInteger(sum) ? { status: 'known', amount: sum / 100, range: null }
        : { status: 'unavailable', amount: null, range: null };
      if (members.length === 1 && members[0].commitmentCost.observedLinked) result.observedLinked = { ...members[0].commitmentCost.observedLinked };
      if (members.length === 1 && members[0].commitmentCost.overspend) result.overspend = { ...members[0].commitmentCost.overspend };
      result.ownerConfirmation = members.length === 1 ? { ...owned[0] }
        : { status: owned.length === members.length && owned.every(o => o.status === 'full') ? 'full' : 'members',
          amount: null, confirmedOn: null, dateRole: 'owner-confirmation', members: owned.length };
    }
    return result;
  }
  // A5: a full owner confirmation's display cost. Original cost as stated;
  // U = 0; the actual amount and date paid are Unknown (no amount is
  // invented and no transaction is read as the owner's).
  function ownerConfirmedCommitmentCost(plan, row, asOf, confirmedOn, index, opts) {
    const result = unavailableCommitmentCost(asOf), point = savingsCents(row.amount);
    // Linked spending the item ledger observed is shown beside the
    // confirmation as its own fact; it never becomes the owner's amount.
    const entry = index?.get(row.id), observed = entry?.source === SAVINGS_LEDGER_SOURCE ? entry.observedNetCents : null;
    const taggedSpend = savingsCommitmentTaggedSpend(plan, row, asOf, opts);
    if (taggedSpend) result.taggedSpend = taggedSpend;
    if (Number.isSafeInteger(observed) && observed > 0) result.observedLinked = { status: 'known', amount: observed / 100, range: null };
    if (point != null) result.originalCost = { status: 'known', amount: point / 100, range: null };
    result.unpaidCost = { status: 'known', amount: 0, range: null };
    result.ownerConfirmation = { status: 'full', amount: null, confirmedOn, dateRole: 'owner-confirmation' };
    result.paid = { status: 'unavailable', amount: null, range: null };
    // Paid and overspend are the item ledger's (Forecast.savingsItemLedger,
    // the sole authority): read here, never decided. Unknown stays Unknown.
    const ledgerPaid = entry?.source === SAVINGS_LEDGER_SOURCE && !entry.uncertain ? entry.paidCents : null;
    if (Number.isSafeInteger(ledgerPaid)) {
      result.paid = { status: 'known', amount: ledgerPaid / 100, range: null };
      if (Number.isSafeInteger(entry.overspendCents))
        result.overspend = { status: 'known', amount: entry.overspendCents / 100, range: null };
    }
    return result;
  }
  function withholdCommitmentCost(row, asOf) {
    // Selected historical/scenario wrappers cannot claim an actual Paid
    // lifecycle from today's effective evidence. Roster selection uses the
    // original opening items before this publication-only withholding.
    const { paymentStatus, paidOn, paymentRetired, ...copy } = row;
    return row.commitmentCost ? { ...copy, commitmentCost: unavailableCommitmentCost(asOf) } : copy;
  }

  // Sum only dated, reconciled excess payments in this cycle (Plan #6).
  function manualCardBeyondMinimumCycle(coverage, cycle, asOf) {
    const out = { cents: 0, rows: [] };
    if (!coverage || !cycle || !savingsDate(cycle.start)) return out;
    const through = savingsDate(cycle.end) && cycle.end < asOf ? cycle.end : asOf;
    const byCard = new Map();
    for (const row of Array.isArray(coverage.payDownBeyondMinimum) ? coverage.payDownBeyondMinimum : []) {
      if (!row || !savingsDate(row.date) || row.date < cycle.start || row.date > through) continue;
      const cents = savingsCents(row.amount, true);
      if (cents == null) return null;
      if (!(cents > 0)) continue;
      out.cents += cents;
      if (row.spendingCardExcess === true) {
        out.spendingCardExcess = (out.spendingCardExcess || 0) + cents;
        (out.spendingCards ||= new Set()).add(row.account);
      }
      const entry = byCard.get(row.account) || { account: row.account, accountLabel: row.accountLabel || null, cents: 0, count: 0 };
      entry.cents += cents; entry.count += 1;
      byCard.set(row.account, entry);
    }
    if (!Number.isSafeInteger(out.cents)) return null;
    out.rows = Array.from(byCard.values()).sort((a, b) => a.account.localeCompare(b.account))
      .map(({ cents, ...row }) => ({ ...row, amount: cents / 100 }));
    return out;
  }

  // Consume the existing inventory and sequence, never infer purpose from cash.
  // Group assignments follow the incumbent sequence; surplus assignment stays
  // assigned. Only the next exact payment occurrence may consume a seed.
  function reserveFundingState(plan, asOf, opts, inventory) {
    const unavailable = reason => ({ status: 'unavailable', asOf, reason, payments: [] });
    // Only the daily publisher can mint this private, derived walk context.
    // Public options never impersonate confirmed intent or alter other callers.
    if (savingsDailyReserveContexts.has(plan)) return savingsDailyReserveContexts.get(plan);
    if (!inventory && savingsCombinedPolicy(plan?.savingsEarmarks?.allocationPolicy, asOf))
      return savingsPolicyBacking(plan, asOf, opts || {}).funding;
    if (!savingsEarmarksEnabled(plan)) return { status: 'incumbent', payments: [] };
    if (!Array.isArray(plan.savingsEarmarks.pools) || plan.savingsEarmarks.pools.some(pool => !pool || pool.role !== 'purpose-reserve')) {
      return unavailable(SAVINGS_INSTRUCTIONS_HELD);
    }
    inventory = inventory || savingsInventory(plan, asOf);
    if (inventory.status !== 'ready' || !plan.savingsPoolObservation
        || plan.savingsPoolObservation.asOf !== asOf
        || inventory.pools.some(pool => pool.status !== 'backed')) {
      return unavailable('Confirmed assignments and current, clear backing are required before proposing additional savings. Unknown funding is not zero saved.');
    }
    const seq = fundingSequence(plan, asOf, opts || {});
    const disabled = new Set(opts && opts.disabled || []);
    const payments = new Map();
    for (const pool of inventory.pools) {
      for (const allocation of pool.allocations) {
        let left = savingsCents(allocation.backed);
        if (left == null) return unavailable('An assignment has no independently backed exact-cent amount.');
        if (!left) continue;
        const goal = savingsGoal(plan, allocation.goalRef, asOf);
        if (!goal.resolved) return unavailable('An assigned goal no longer has one authoritative requirement.');
        const ids = goal.members.map(member => member.slice('goal:'.length));
        const candidates = seq.filter(row => ids.includes(row.id) && !disabled.has(row.id));
        // Settled/disabled goals retain intent, but cannot finance another cost.
        const outstanding = ids.filter(id => !disabled.has(id) && !((plan.commitments || [])
          .some(c => c.id === id && commitmentSettledBy(c, asOf))));
        if (!outstanding.length) continue;
        if (candidates.length !== outstanding.length || candidates.some(row => !row.date
            || row.date < asOf || row.need == null || row.flexibility === 'optional'
            || savingsCents(row.need) == null || savingsCents(row.bounds && row.bounds.floor) !== savingsCents(row.need))) {
          return unavailable('An assigned requirement lacks one supported dated payment. Its funding remains reserved; no payment or contribution is invented.');
        }
        for (const row of candidates.sort((a, b) => a.date.localeCompare(b.date) || a.rank - b.rank)) {
          const key = row.id + '@' + row.date;
          const required = savingsCents(row.need);
          const payment = payments.get(key) || { id: row.id, date: row.date,
            requirement: required / 100, backed: 0, parts: [] };
          const available = required - savingsCents(payment.backed);
          const take = Math.min(left, available);
          if (take > 0) {
            payment.backed = (savingsCents(payment.backed) + take) / 100;
            payment.parts.push({ poolId: pool.id, accountId: pool.accountId,
              label: pool.label, goalKey: allocation.goalKey, amount: take / 100 });
            payments.set(key, payment);
            left -= take;
          }
          if (!left) break;
        }
      }
    }
    return { status: 'ready', asOf, revision: inventory.revision,
      source: 'Forecast.savingsInventory', payments: Array.from(payments.values()) };
  }
  function reserveFundedAmount(event) {
    return event && event.reserveFunding ? event.reserveFunding.amount : 0;
  }
  function operatingEventAmount(event) {
    const protectedPurchase = event && event.cardPurchaseProtection
      ? event.cardPurchaseProtection.amount : 0;
    const funded = reserveFundedAmount(event) + protectedPurchase;
    return funded ? roundCent(event.amount + funded) : event.amount;
  }
  function residualEventAmount(event) {
    if (event.kind === 'noncash') return 0;
    return event.jointCash === false ? (event.cardPaid ? reserveFundedAmount(event) : 0) : operatingEventAmount(event);
  }
  function reservePaymentEventMatch(event, payment) {
    return event.id === payment.id
        && event.date === payment.date
        && ['commitment', 'bill', 'reserve'].includes(event.kind)
        && savingsCents(-event.amount) === savingsCents(payment.requirement)
        && (event.jointCash !== false || event.cardPaid);
  }
  function applyReserveFunding(events, plan, start, end, opts) {
    const funding = reserveFundingState(plan, start, opts);
    if (funding.status !== 'ready') return events;
    const relevant = funding.payments.filter(payment => payment.date >= start && payment.date <= end);
    // One matched expense is necessary for every in-window seed. A missing,
    // represented, duplicated or changed occurrence withholds all components.
    if (relevant.some(payment => events.filter(event => reservePaymentEventMatch(event, payment)).length !== 1)) return events;
    // Annotate only the uniquely matched expense. A same-key income or a
    // differently priced bill must never acquire the reserve component.
    return events.map(event => {
      const payment = relevant.find(row => reservePaymentEventMatch(event, row));
      return payment ? Object.assign({}, event, { reserveFunding: {
        amount: payment.backed, parts: payment.parts, asOf: start, revision: funding.revision,
        source: funding.source, projected: true,
      } }) : event;
    });
  }
  // Early posted bill evidence may settle after the cash-walk start. Keep
  // purchase coverage in full and credit only its duplicate scheduled hold.
  // This changes neither the planned Budget amount nor payment allocations.
  function applyPostedCardPurchaseProtection(events, plan, start, opts) {
    const packet = currentPeriodActualsPacket(opts);
    const actuals = packet && packet.representedActuals;
    if (!Array.isArray(actuals) || !actuals.length
        || !events.some(event => event.kind === 'bill' && event.cardPaid
          && actuals.some(row => row && row.id === event.id
            && row.date === event.date && row.transactionId))) return events;
    const transactions = Array.isArray(packet.transactions) ? packet.transactions : [];
    const coverage = reconcileCardPurchases(transactions, {
      plan, asOf: start, packet, debts: opts?.debts, observedCash: opts?.observedCash, cardLiveOverlay: opts?.cardLiveOverlay,
    });
    if (coverage.publication.status !== 'ready'
        || cardMinimumState(plan, start, opts).status === 'unavailable') return events;
    return events.map(event => {
      if (event.kind !== 'bill' || !event.cardPaid) return event;
      const links = actuals.filter(row => row && row.id === event.id && row.date === event.date);
      if (links.length !== 1 || !links[0].transactionId
          || events.filter(other => other.id === event.id && other.date === event.date).length !== 1) return event;
      const link = links[0];
      const matches = transactions.filter(tx => tx && tx.id === link.transactionId);
      if (matches.length !== 1
          || actuals.filter(row => row && row.transactionId === link.transactionId).length !== 1) return event;
      const tx = matches[0];
      const accountIds = [tx.atlasAccountId, tx.accountId, tx.account].filter(Boolean);
      if (transactionPendingState(tx) !== 'posted' || !isRevolvingCardAccount(tx)
          || !accountIds.length || accountIds.some(id => id !== event.payingAccount)
          || savingsCents(tx.amount) !== savingsCents(-event.amount)
          || savingsCents(link.actual) !== savingsCents(-event.amount)) return event;
      const held = coverage.annotations.get(tx.coverageRef);
      // A confirmed backfill is already spent only in the current dated
      // cash opening. Then the whole posted purchase replaces this hold,
      // including its covered portion. Older/undated cash keeps that portion
      // reserved; the reconciled remaining coverage still protects the rest.
      const cashIncluded = plan.opening && plan.opening.asOf === start
        && cashSnapshotDate(plan, start) === start;
      const amount = held && ['awaiting-coverage', 'resolved'].includes(held.status)
        && held.remaining != null
        ? roundCent(Math.min(cashIncluded ? -event.amount : held.remaining,
          Math.max(0, -operatingEventAmount(event)))) : 0;
      return amount > 0 ? { ...event, cardPurchaseProtection: {
        amount, asOf: start, source: 'Forecast.visaPaymentReconciliation',
      } } : event;
    });
  }
  // The one reader of a household chequing row's numeric evidence
  // (ATLAS-078 rulings A/B). The raw row value is the evidence; test it
  // BEFORE any Number() coercion can flatten it — Number(null),
  // Number('') and Number(true) are all finite, so a row carrying no
  // numeric evidence (or one flagged unknown) would otherwise count as a
  // figure. A — `unknown: true` is unknown even with a numeric value.
  // B — finite numbers and valid numeric strings (zero and negatives
  // included) are evidence; null/absent, blank strings, booleans,
  // objects, nonnumeric and non-finite values are not. Returns the
  // number, or null for unknown.
  function householdChequingRowValue(row) {
    if (!row || row.unknown === true) return null;
    const raw = row.value;
    if (raw == null || typeof raw === 'boolean' || typeof raw === 'object') return null;
    if (typeof raw === 'string' && raw.trim() === '') return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  }
  function householdChequingOpeningRows(cash) {
    const rows = Array.isArray(cash.breakdown) ? cash.breakdown : [];
    return HOUSEHOLD_CHEQUING_IDS.map(id => {
      const matching = rows.filter(row => row && row.id === id);
      return { id, value: matching.length === 1 ? householdChequingRowValue(matching[0]) : null };
    });
  }
  // An explicit breakdown needs both operating accounts exactly once,
  // with a known balance on each. Other accounts cannot fill a missing row.
  // Without a breakdown the opening is the single starting-cash amount: a
  // null, missing or non-finite amount is unknown, never ready at 0. A known
  // 0 is a real opening and stays ready.
  function knownOpeningAmount(amount) {
    if (typeof amount === 'number') return Number.isFinite(amount);
    return typeof amount === 'string' && amount.trim() !== '' && Number.isFinite(Number(amount));
  }
  function openingCashState(plan) {
    const cash = (plan && plan.startingCash) || {};
    const unknown = Object.hasOwn(cash, 'breakdown')
      ? householdChequingOpeningRows(cash).filter(row => row.value == null).map(row => row.id)
      : knownOpeningAmount(cash.amount) ? [] : ['startingCash'];
    const asOf = (plan && plan.opening && plan.opening.asOf) || null;
    if (!unknown.length) return { status: 'ready', asOf, accounts: [], reason: null };
    return { status: 'unavailable', asOf, accounts: unknown,
      reason: 'A household chequing opening balance is unknown. Spendable household cash and the cash plan built on it are unavailable until that balance is known.' };
  }
  // INTERNAL WALK SEED ONLY. Always a number so the cash walk can run. A
  // walk seeded while openingCashState is unavailable is withheld at every
  // publication boundary (simulate, recommend, paydayAllocation). No page
  // calls this or startingCashAmount: the published spendable figure is
  // spendableHouseholdCash (null when unknown). A test pins that no
  // public/*.js page file calls startingCashAmount.
  function postedHouseholdChequingCash(plan) {
    const cash = (plan && plan.startingCash) || {};
    if (!Object.hasOwn(cash, 'breakdown')) return Number(cash.amount) || 0;
    return householdChequingOpeningRows(cash).reduce((sum, row) => sum + (row.value ?? 0), 0);
  }
  // The exported starting cash: the walk seed only when the opening gate
  // holds, else null (Unknown). Outside the walk no caller (scripts,
  // validators, previews) ever sees a seed built on an incomplete opening;
  // the walk itself reads postedHouseholdChequingCash directly.
  function startingCashAmount(plan) {
    return openingCashState(plan).status === 'unavailable' ? null : postedHouseholdChequingCash(plan);
  }
  // Published "Spendable household cash": the same gated opening.
  function spendableHouseholdCash(plan) {
    return startingCashAmount(plan);
  }
  // Actual designated-reserve evidence is the incumbent `savings` /
  // EMERGENCY SAVING breakdown row only. Held-elsewhere cash (TENNIS
  // INCOME, SAVINGS-DONT TOUCH, Wise) is not this reserve. Planned
  // contributions are intent, not funded. A household chequing opening
  // that omits or cannot trust that row fails closed rather than
  // inventing $0 funded. Synthetic fixtures without household chequing
  // ids do not invent a designated reserve.
  function designatedReserveEvidence(plan) {
    if (savingsEarmarksEnabled(plan)) {
      const configured = savingsEarmarksState(plan, '9999-12-31');
      if (configured.status !== 'ready') return { status: 'unavailable', reason: 'Savings configuration is unproven; implicit deficit backing is withheld.' };
      if (configured.pools.some(p => p.accountId === DESIGNATED_RESERVE_ID && p.role === 'purpose-reserve')) {
        return { status: 'unavailable', reason: 'Purpose savings are reserved for planned goals and do not implicitly back generic cash shortfalls.' };
      }
      const observation = plan.savingsPoolObservation;
      const rows = (observation && observation.accounts || []).filter(r => r && r.accountId === DESIGNATED_RESERVE_ID);
      const row = rows.length === 1 ? rows[0] : null;
      const date = observation && observation.asOf;
      if (row && savingsCents(row.value, true) != null && row.currency === 'CAD'
          && savingsDate(date) && row.evidenceDate === date && row.pendingState === 'clear'
          && row.source === 'provider-observe:lunchmoney') {
        return { status: 'ready', amount: Math.max(0, row.value), present: true, nonAdditive: true };
      }
      return { status: 'unavailable', reason: 'Current designated reserve evidence is unproven; goal earmarks are a non-additive breakdown of the same cash.' };
    }
    const cash = (plan && plan.startingCash) || {};
    const rows = Array.isArray(cash.breakdown) ? cash.breakdown : [];
    const matches = rows.filter(row => row && row.id === DESIGNATED_RESERVE_ID);
    if (matches.length > 1) {
      return {
        status: 'unavailable',
        reason: 'Designated savings evidence is not uniquely identified on the opening breakdown.',
      };
    }
    const hasHouseholdChequing = rows.some(
      row => row && HOUSEHOLD_CHEQUING_IDS.indexOf(row.id) !== -1
    );
    if (!matches.length) {
      if (hasHouseholdChequing) {
        return {
          status: 'unavailable',
          reason: 'Designated savings evidence is missing from the opening breakdown.',
        };
      }
      return { status: 'ready', amount: 0, present: false };
    }
    const raw = matches[0].value;
    if (raw == null || raw === '' || typeof raw === 'boolean'
        || (typeof raw === 'object') || !isFinite(Number(raw))) {
      return {
        status: 'unavailable',
        reason: 'Designated savings evidence is untrusted.',
      };
    }
    return {
      status: 'ready',
      amount: roundCent(Math.max(0, Number(raw))),
      present: true,
    };
  }
  function extraFacilityUsed(facility, plan) {
    if (facility && facility.cash) {
      const row = cashAccount(plan, facility.cash);
      return Math.max(0, -((row && Number(row.value)) || 0));
    }
    return Number(facility && facility.used) || 0;
  }
  function resolveExtraFacilities(extra, plan) {
    return (extra || []).map(e => e.cash
      ? Object.assign({}, e, { used: extraFacilityUsed(e, plan) })
      : e);
  }
  function extraFacilityAvailable(facility) {
    if (!facility || facility.limit == null) return 0;
    const used = (Number(facility.used) || 0) + (Number(facility.pending) || 0);
    return Math.max(0, facility.limit - used);
  }
  // Funding-option availability is a view of current cash / utilisation, not a
  // second current-state balance stored on the option. A `cash` locator is an
  // extra facility (overdraft: max(0, limit − used)). A held-elsewhere cash
  // row is observational identity only: Q25 is OPEN, so the raw Amanda /
  // TENNIS INCOME balance is not household `available`. Breakdown cash is
  // overdraft usage, not a funding pot. A `debtId` locator is that facility's
  // published utilisation available; stored `available` is ignored for
  // locators when current state is supplied. A display-only option with
  // neither locator (`unusable`, the cards aggregate) is the residual of
  // unclaimed utilisation. A usable option with a declared planning available
  // and no locator keeps that figure (fixtures, a counterfactual top-up).
  // Chequing B remains the overdraft usage authority.
  // Borrowing headroom from an extra facility or from residual (unclaimed) utilisation: never cash for an opening gap.
  const EXTRA_FACILITY_HEADROOM = Symbol('extraFacilityHeadroom');

  function resolveFundingSources(sources, extra, plan, debts) {
    extra = resolveExtraFacilities(extra, plan);
    const list = sources || [];
    const byId = new Map();
    const byCash = new Map();
    for (const e of extra || []) {
      byId.set(e.id, e);
      if (e.cash) byCash.set(e.cash, e);
    }
    const claimedDebt = new Set();
    const claimedExtra = new Set();
    for (const src of list) {
      if (src && src.debtId) claimedDebt.add(src.debtId);
      if (src && src.cash) {
        const facility = byCash.get(src.cash) || byId.get(src.id);
        if (facility && facility.id) claimedExtra.add(facility.id);
      }
    }
    const util = debts ? utilisation(debts, extra, plan) : null;
    function derivedAvailable(src, markExtraHeadroom) {
      if (!src) return null;
      if (src.cash) {
        const facility = byCash.get(src.cash) || byId.get(src.id);
        if (facility) {
          markExtraHeadroom();
          return extraFacilityAvailable(facility);
        }
        const row = cashAccount(plan, src.cash);
        const isBreakdown = ((plan && plan.startingCash && plan.startingCash.breakdown) || [])
          .some(r => r && r.id === src.cash);
        // Breakdown cash is overdraft usage, not a funding pot. Held-elsewhere
        // cash (Amanda / TENNIS INCOME) is observational: Q25 is OPEN, and
        // the raw balance is not household funding. An explicit owner-authorized
        // `available` on the option may fund; otherwise 0. Missing extra
        // facilities must not treat Chequing B as overdraft headroom.
        if (row && !isBreakdown) {
          return Number.isFinite(src.available) ? Number(src.available) : 0;
        }
        return src.available;
      }
      if (!util) return src.available;
      if (src.debtId) {
        const row = (util.rows || []).find(r => r.id === src.debtId);
        if (!row) return 0;
        return row.available;
      }
      // Usable options with a declared planning available (fixtures, a
      // counterfactual top-up) keep that figure. The live cards aggregate is
      // display-only (`unusable`) and has no locator — its headroom is the
      // residual of unclaimed utilisation, including when a stale number was
      // stored on the row.
      if (src.unusable !== true && Number.isFinite(src.available)) return src.available;
      let sum = 0;
      for (const row of util.rows || []) {
        if (!row || row.limit == null) continue;
        if (claimedDebt.has(row.id) || claimedExtra.has(row.id)) continue;
        if (row.available == null) continue;
        const available = Number(row.available) || 0;
        // Every residual row is borrowing room (an extra facility or an unclaimed card limit), so any residual-derived
        // source is marked as borrowing headroom and can never auto-cover an opening gap, whatever its `unusable` flag
        // says (B70; Neon on #1624, #1607 7141215801). Its visible headroom is unchanged.
        if (available > 0) markExtraHeadroom();
        sum += available;
      }
      return sum;
    }
    return list.map(src => {
      if (!src) return src;
      // Keep provenance in memory for counterfactual reruns, not in serialized advice.
      const resolved = Object.assign({}, src);
      resolved.available = derivedAvailable(src, () => { resolved[EXTRA_FACILITY_HEADROOM] = true; });
      return resolved;
    });
  }

  // Opening-gap recovery may spend household cash the plan already owns.
  // Debt and extra-facility headroom are borrowing capacity, not available cash.
  // Planned borrowing stays opt-in on Forecast.plannedDebt.
  function canAutoCoverOpeningGap(src) {
    if (!src || src.unusable === true) return false;
    if (src.debtId || src[EXTRA_FACILITY_HEADROOM]) return false;
    return Number(src.available) > 0;
  }

  // Owner-policy action status stays on the row. A `debtId` means current
  // over-limit / pending-unknown satisfaction is derived from utilisation:
  // unknown pending or over-limit → open; otherwise done. Stored status is
  // ignored for those rows.
  function resolveActions(plan, debts, extra) {
    const actions = ((plan && plan.actions) || []).slice();
    if (!debts) return actions;
    const util = utilisation(debts, extra, plan);
    return actions.map(action => {
      if (!action || !action.debtId) return action;
      const row = (util.rows || []).find(r => r.id === action.debtId);
      let status = action.status;
      if (!row || row.pendingUnknown === true || row.balanceUnknown === true || row.overLimit === true) status = 'open';
      else status = 'done';
      return Object.assign({}, action, { status });
    });
  }
  // An asset whose value is missing, non-numeric, or points at a cash row that is absent is Unknown (null), never $0.
  // Totals over these rows become Unknown rather than silently dropping the row. #1884: so is a blank or whitespace-only
  // string, and any value that is neither a number nor a string (true, [], {}): Number() reads those as 0 or 1.
  function knownAmount(value) {
    if (typeof value === 'string' ? value.trim() === '' : typeof value !== 'number') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  function assetValue(asset, plan) {
    if (asset && asset.cash) {
      const row = cashAccount(plan, asset.cash);
      return row ? knownAmount(row.value) : null;
    }
    return knownAmount(asset && asset.value);
  }
  function assetRows(data) {
    return (data.assets || []).map(a => Object.assign({}, a, { value: assetValue(a, data.plan) }));
  }
  function historicalIncomePerMonth(row, months) {
    if (!row) return null;
    if (row.perMonth === null) return null;
    if (typeof row.perMonth === 'number') return row.perMonth;
    const window = Number(months);
    if (!(window > 0) || row.total == null) return null;
    return Math.round(Number(row.total) / window);
  }

  /* --------------------------------------------------------------- events */
  // opts: { scenario, incomeOverrides: {id: monthlyAmount}, disabled: [ids],
  //         injections: [{date, amount}] — one-off cash arriving from outside
  //         the plan, used to model covering an opening gap,
  //         representedEvents: [{id, date, effectiveAsOf?}] — dated occurrences already
  //         inside the opening observation; those are not replayed,
  //         notReliedUponEvents: [{id, date, reason}] — live-overlay
  //         same-day inbound that is not proven represented; omitted from
  //         the cash walk without claiming it posted }
  //
  // Represented events are SCHEDULED occurrences that settlement evidence
  // shows are already inside the opening cash/debt state. Forecast remains
  // authority for what should occur; the list is authority for what has
  // already occurred. Cutover normally uses only the opening date, or the
  // (priorAsOf, asOf] interval when plan.opening.priorAsOf names the previous
  // opening. One narrow historical case is also valid: an exact represented
  // id+date may settle a past once joint-cash outflow that Forecast is still
  // carrying at this start. It cannot settle income, a non-cash charge, a
  // commitment, or an event that is merely similar. A future represented
  // date is ignored for those classes. One prepaid case is also valid: an
  // exact represented id+date may settle a future joint-cash obligation or
  // bill occurrence when that date is a real scheduled outflow after this
  // start. The income mirror is valid too: an exact represented id+date that
  // carries postedOn and effectiveAsOf on or before this start may settle a
  // future scheduled income occurrence that already posted early
  // (identity-linked receipt, or the unique child-benefit pairing), so the
  // walk does not add cash the opening already holds. Commitments still use
  // settledOn, not this list. This is not a
  // date-wide skip: an unrepresented same-day event still fires.
  //
  // notReliedUponEvents is a separate live-overlay → Forecast input. It is
  // not representedEvents. An unproven or ambiguous same-day inbound must
  // not be added on top of observed cash, and must not be labelled received.
  // The occurrence is omitted from the cash walk and surfaced as
  // unresolved / not relied upon. A future date on this list is ignored.
  // Failure to find a transaction is not proof the inbound is still
  // future. Incomplete current cash remains a live-overlay fail-closed
  // condition, not this list.
  //
  // Owner policy 2026-09-11 is Forecast recognition, not a deposit invent:
  // on a Seaspan payday (household date in America/Vancouver), Dale's
  // Seaspan salary is relied upon for planning from 00:00 PT that day
  // even when this list still names it. Amanda salary is not recognized
  // that way and stays unconfirmed until settlement evidence.
  //
  // A future-dated commitment paid on a known date is a different fact.
  // That lives on the commitment as settledOn and is not expressed
  // through representedEvents. Settlement is opening-relative: the cash
  // requirement is already satisfied only when settledOn <= start.
  // effectiveAsOf is the earliest cash opening proven to include this debit
  // (or receipt), not the scheduled due date or the date intent was confirmed.
  // Explicit later/invalid dates cannot settle an older opening. Legacy
  // id+date rows retain their contract: already inside the attached opening.
  // This guard qualifies evidence only; the existing occurrence/class rules
  // below still decide whether that evidence can suppress replay.
  function representedEventEffectiveBy(item, start) {
    if (!item || !Object.prototype.hasOwnProperty.call(item, 'effectiveAsOf')) return true;
    const date = item.effectiveAsOf;
    return typeof date === 'string' && ISO_CALENDAR_DATE.test(date)
      && new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) === date
      && typeof start === 'string' && ISO_CALENDAR_DATE.test(start) && date <= start;
  }
  function representedKeySet(plan, opts, start) {
    // Occurrence replay remains independent of the reconciliation publication gate.
    const keys = new Set();
    const opening = plan && plan.opening;
    const prior = opening && opening.asOf === start && opening.priorAsOf
      && opening.priorAsOf < start ? opening.priorAsOf : null;
    const take = item => {
      if (!item || !item.id || !item.date || !representedEventEffectiveBy(item, start)) return;
      item = { ...item, date: statementOccurrenceDate(plan, item.id, item.date) };
      if (item.date === start) keys.add(item.id + '@' + item.date);
      else if (prior && item.date >= prior && item.date < start) {
        keys.add(item.id + '@' + item.date);
      } else if (carriedOnceJointCashOutflow(plan, item.id, item.date, start)) {
        keys.add(item.id + '@' + item.date);
      } else if (prepaidJointCashOutflow(plan, item.id, item.date, start)) {
        keys.add(item.id + '@' + item.date);
      } else if (earlyIncomeReceiptProven(item, start)
          && prepaidIncomeOccurrence(plan, item.id, item.date, start)) {
        keys.add(item.id + '@' + item.date);
      }
    };
    for (const item of (opts && opts.representedEvents) || []) take(item);
    for (const item of minimumCategoryEvidence(plan, start)?.receipts || []) take(item);
    if (opening && opening.asOf === start) {
      for (const item of opening.representedEvents || []) take(item);
    }
    // The unique child-benefit weekend pairing is the same settlement fact
    // the Budget income row shows as received. When it names a scheduled
    // occurrence after this opening, the posting is already in opening cash:
    // the walk must not add it again. Derived keys are tagged so the Budget
    // pairing can still attach its observed actual to that occurrence.
    // H2-6: a card-paid bill's future occurrence that the ledger already ties to one early card posting
    // (currentPeriodActuals.representedActuals) is settled from that tie itself. Its postedOn is the posting proof, on
    // or before this start and before the scheduled date, and it counts only against the current opening (the opening
    // dated this start), the one proven to include that posting; a stale or missing opening credits nothing. No plan
    // receipt is added for a future card purchase (the overlay adds no cash-omit receipt,
    // test-card-bill-protection-lifecycle); prepaidCardPaidBill holds every check.
    const tiePacket = opening && opening.asOf === start ? currentPeriodActualsPacket(opts) : null;
    for (const row of (tiePacket && Array.isArray(tiePacket.representedActuals) ? tiePacket.representedActuals : [])) {
      if (!row || !row.id || !row.date || !start || row.date <= start) continue;
      const proof = { id: row.id, date: row.date, postedOn: row.postedOn, effectiveAsOf: start };
      if (earlyIncomeReceiptProven(proof, start) && prepaidCardPaidBill(plan, row.id, row.date, start, opts)) {
        keys.add(row.id + '@' + row.date);
      }
    }
    const earlyChildBenefit = childBenefitPrepaidKeys(plan, opts, start, keys);
    if (earlyChildBenefit.size) {
      for (const key of earlyChildBenefit) keys.add(key);
      childBenefitPrepaidTags.set(keys, earlyChildBenefit);
    }
    return keys;
  }
  // Early income needs its own posting proof on the row: an explicit
  // effectiveAsOf and a postedOn on or before this start and before the
  // scheduled date. Legacy id+date rows never settle future income.
  function earlyIncomeReceiptProven(item, start) {
    const valid = d => typeof d === 'string' && ISO_CALENDAR_DATE.test(d)
      && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
    return !!(item && Object.prototype.hasOwnProperty.call(item, 'effectiveAsOf')
      && valid(item.effectiveAsOf) && item.effectiveAsOf <= start
      && valid(item.postedOn) && item.postedOn <= start && item.postedOn < item.date);
  }
  const childBenefitPrepaidTags = new WeakMap();
  function childBenefitPrepaidKeys(plan, opts, start, base) {
    const out = new Set();
    const opening = plan && plan.opening;
    if (!opening || opening.asOf !== start || !currentPeriodActualsPacket(opts)) return out;
    for (const pair of overlayChildBenefitMatches(plan, opts, base)) {
      if (pair && pair.date > start && pair.postedOn && pair.postedOn <= start
          && prepaidIncomeOccurrence(plan, CHILD_BENEFIT_STREAM_ID, pair.date, start)) {
        out.add(CHILD_BENEFIT_STREAM_ID + '@' + pair.date);
      }
    }
    return out;
  }
  // Same-day inbound the live overlay will not add to available cash, and
  // will not call represented. Owned at plan.opening / opts, consumed here.
  // One future-dated class is also honoured: a scheduled income occurrence
  // whose early posting is already in opening cash but whose identity is
  // ambiguous (EARLY_INBOUND_AMBIGUOUS). Counting it again could double it,
  // so it is withheld: never added, never called received.
  const EARLY_INBOUND_AMBIGUOUS = 'early-inbound-ambiguous';
  function notReliedUponKeySet(plan, opts, start) {
    const keys = new Set();
    const opening = plan && plan.opening;
    const take = item => {
      if (!item || !item.id || !item.date) return;
      if (item.date === start) keys.add(item.id + '@' + item.date);
      else if (item.reason === EARLY_INBOUND_AMBIGUOUS
          && prepaidIncomeOccurrence(plan, item.id, item.date, start)) {
        keys.add(item.id + '@' + item.date);
      }
    };
    for (const item of (opts && opts.notReliedUponEvents) || []) take(item);
    if (opening && opening.asOf === start) {
      for (const item of opening.notReliedUponEvents || []) take(item);
    }
    for (const key of childBenefitAmbiguousKeys(plan, opts, start)) keys.add(key);
    return keys;
  }
  function childBenefitAmbiguousKeys(plan, opts, start) {
    const out = new Set();
    const opening = plan && plan.opening;
    if (!opening || opening.asOf !== start || !currentPeriodActualsPacket(opts)) return out;
    const represented = representedKeySet(plan, opts, start);
    for (const row of overlayChildBenefitPairing(plan, opts, represented).ambiguous) {
      const key = CHILD_BENEFIT_STREAM_ID + '@' + row.date;
      if (row.date > start && row.postedOn <= start && !represented.has(key)
          && prepaidIncomeOccurrence(plan, CHILD_BENEFIT_STREAM_ID, row.date, start)) out.add(key);
    }
    return out;
  }
  function notReliedUponReason(plan, opts, id, date) {
    const start = plan && plan.opening && plan.opening.asOf;
    if (id === CHILD_BENEFIT_STREAM_ID && start
        && childBenefitAmbiguousKeys(plan, opts, start).has(id + '@' + date)) {
      return EARLY_INBOUND_AMBIGUOUS;
    }
    const want = item => item && item.id === id && item.date === date && item.reason;
    for (const item of (opts && opts.notReliedUponEvents) || []) {
      if (want(item)) return String(item.reason);
    }
    const opening = plan && plan.opening;
    if (opening && opening.asOf) {
      for (const item of opening.notReliedUponEvents || []) {
        if (want(item)) return String(item.reason);
      }
    }
    return 'same-day-inbound-unproven';
  }
  function incomeReconciliationState(plan, asOf) {
    const opening = plan && plan.opening, packet = opening && opening.incomeReconciliation;
    if (!packet || asOf < opening.asOf) return { status: 'incumbent', asOf, issues: [], reason: null };
    const valid = packet.asOf === opening.asOf && Array.isArray(packet.issues)
      && packet.issues.every(row => row && typeof row.id === 'string' && row.id && row.id.length <= 120
        && row.reason === 'posted-income-occurrence-unresolved' && financialDate(row.date) === row.date
        && row.date > packet.asOf);
    if (valid && packet.status === 'ready' && !packet.issues.length) {
      return { status: 'ready', asOf: packet.asOf, issues: [], reason: null };
    }
    const issues = valid ? packet.issues.map(row => ({ id: row.id, date: row.date, reason: row.reason })) : [];
    const dates = Array.from(new Set(issues.map(row => row.date))).sort();
    // Never blank: the page names the reason. The deposit counts once, as money already in; the
    // hold lifts only when the ledger links the receipt to its occurrence, or on a mark Dale approves.
    return { status: 'unavailable', asOf: opening.asOf, issues,
      reason: 'Early deposit to confirm: income that already posted counts once, as money in. Its scheduled occurrence'
        + (dates.length ? ' on ' + dates.join(', ') : '')
        + ' is unresolved, so future cash and spending stay unavailable until the ledger links that receipt to its occurrence or Dale approves a mark for it.' };
  }
  function omitRepresented(events, plan, opts, start, callerOpts) {
    if (opts && opts.keepRepresented) return events;
    const represented = representedKeySet(plan, opts, start);
    const notRelied = notReliedUponKeySet(plan, opts, start);
    const held = heldOtherIncomeKeys(plan, opts, start, events, callerOpts);
    if (!represented.size && !notRelied.size && !held.size) return events;
    const observed = represented.size ? representedActualMap(opts) : null;
    const out = [];
    for (const e of events) {
      const key = e.id + '@' + e.date;
      if (notRelied.has(key) || (e.kind === 'income' && held.has(key))) continue;
      if (!represented.has(key)) { out.push(e); continue; }
      // D2: the paid part is already in opening cash; only the remainder of a
      // fixed bill paid in part is still to leave.
      const remainder = partlyPaidRemainderEvent(e, observed);
      if (remainder) out.push(remainder);
    }
    return out;
  }
  // D2: the cash event still owed on a represented fixed bill paid in part:
  // its remainder only (the paid part is already in opening cash), or null.
  function partlyPaidRemainderEvent(event, observed) {
    if (!event || !(event.amount < 0)) return null;
    // Already the remainder: never measured against the payment again.
    if (event.partlyPaidRemainder === true) return event;
    // An obligation's cash event may already be capped by the debt walk to
    // the remainder it absorbed. Measure against the scheduled payment, then
    // never hold more than that cap (Codex P1 on #1369).
    const planned = event.fixedPlannedAmount != null ? event.fixedPlannedAmount : -event.amount;
    const partPaid = fixedBillPartialPayment(event, planned, observed);
    if (!partPaid) return null;
    const remainderCents = Math.min(partPaid.remainderCents, Math.round(-event.amount * 100));
    return remainderCents > 0 ? { ...event, amount: -remainderCents / 100, partlyPaidRemainder: true } : null;
  }

  // C3: the forward walk excludes exactly the expected Other Income that
  // calendarIncomeSections holds To confirm, or has already settled early
  // from #927's posted settlement credit inside the opening cash (#857
  // finding; Grok Bot's conditions on the Plan #6 thread). There is no second settle/hold
  // implementation: this runs calendarIncomeSections itself, with the
  // walk's own plan and options, and reads back the rows it marked
  // toConfirm. It is recomputed on every call (no cache), so every input
  // the calendar reads, including income overrides and scenarios, reaches
  // the walk's hold set. Windows are the distinct pay periods that contain
  // an unlinked receipt: a held expectation shares its pay period with an
  // unlinked receipt. When no pay period can be established (no payroll
  // stream), one fallback window runs from the earliest unlinked receipt to
  // the walk end, so the hold stays conservative and nothing is counted twice.
  let heldOtherIncomeDepth = 0;
  // One payday cent search (maxFeasiblePaydayRemoval) asks for this hold set
  // on every probe, with options that differ only in the probe's own
  // plannedFlows / injections entry. Neither reaches the hold set: within
  // this computation they are read only by expandEvents, which turns them
  // into `injection` / `planned-debt` events, and calendarIncomeSections
  // takes only `income` events from that expansion. The search therefore
  // hands its probes one holder, and a hold set computed for the same plan
  // object, the same start and options identical in every other field is
  // reused. This is not a cache across forecasts: the holder lives only for
  // that one search, any differing option (an income override, a scenario,
  // a disabled id, a different packet) is a miss and recomputes, and a call
  // without a holder computes exactly as before.
  // What is matched is the options as the walk's caller passed them
  // (`callerOpts`), before expandEvents resolves `dalePayrollWalk`: that
  // resolution is a function of the caller's options alone (the walk data,
  // income overrides and additional income events), but it returns a new
  // object and a new closure each time, which could never match by identity.
  // The hold set itself is still computed from the resolved options.
  // The weekly cap search (recommendWeekly) hands its probes a holder too.
  // Its probes differ only in `weeklyVariable`, which the walk spends day by
  // day in simulateModel and which neither expandEvents nor
  // calendarIncomeSections reads; its `seq` is one object for the whole
  // search, so it matches by identity. test/test-weekly-search-held-income.js
  // varies weeklyVariable alone and checks the expansion and the hold set
  // are unchanged.
  const HELD_OTHER_INCOME_PROBE_ONLY = new Set(
    ['plannedFlows', 'injections', 'cardCoverageReuse', 'heldOtherIncomeReuse', 'weeklyVariable']);
  function heldOtherIncomeInputsMatch(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    const keys = new Set(Object.keys(a).concat(Object.keys(b)));
    for (const key of keys) {
      if (HELD_OTHER_INCOME_PROBE_ONLY.has(key)) continue;
      const x = a[key], y = b[key];
      if (x === y) continue;
      // Each probe builds its own `disabled` array; compare what it lists.
      if (key === 'disabled' && Array.isArray(x) && Array.isArray(y)
          && x.length === y.length && x.every((id, i) => id === y[i])) continue;
      return false;
    }
    return true;
  }
  function heldOtherIncomeKeys(plan, opts, start, events, callerOpts) {
    const none = new Set();
    const packet = currentPeriodActualsPacket(opts);
    const txs = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
    if (!plan || !txs.length || !start || heldOtherIncomeDepth > 0) return none;
    const given = callerOpts || opts;
    const reuse = given && given.heldOtherIncomeReuse;
    const holder = reuse && reuse.plan === plan && Array.isArray(reuse.entries) ? reuse : null;
    if (holder) {
      for (const entry of holder.entries) {
        if (entry.start === start && heldOtherIncomeInputsMatch(entry.opts, given)) return new Set(entry.keys);
      }
    }
    const computed = computeHeldOtherIncomeKeys(plan, opts, start, events, txs);
    // The fallback window reads the caller's events, which are not part of
    // the match above, so that one result is never kept.
    if (holder && !computed.fromEvents) holder.entries.push({ start, opts: given, keys: new Set(computed.keys) });
    return computed.keys;
  }
  function computeHeldOtherIncomeKeys(plan, opts, start, events, txs) {
    const none = new Set();
    const linked = representedIncomeTransactionIds(opts, plan);
    // One pass over the receipts: the earliest unlinked date, and each
    // distinct unlinked date once, in first-seen order. savingsDate is a
    // pure check of the date text, so each distinct text is checked once.
    const validDate = new Map();
    const unlinkedDates = new Set();
    let first = null;
    for (const tx of txs) {
      if (!tx) continue;
      let valid = validDate.get(tx.date);
      if (valid === undefined) {
        valid = savingsDate(tx.date);
        validDate.set(tx.date, valid);
      }
      if (!valid || (tx.id != null && linked.has(String(tx.id)))) continue;
      if (!first || tx.date < first) first = tx.date;
      unlinkedDates.add(tx.date);
    }
    if (!first) return { keys: none, fromEvents: false };
    // One window per distinct pay period that holds an unlinked receipt: a
    // held expectation shares its period with such a receipt, so these
    // windows cover every possible hold exactly, whatever the packet's age
    // or spread, with work bounded by the receipts (no cap to exhaust).
    const windows = [];
    const seen = new Set();
    // The plan is fixed for this computation. Resolve a calendar date once,
    // including dates with no cycle; transaction identity/receipt evidence is
    // still consumed unchanged by calendarIncomeSections below. Keep this
    // local so a later call with edited payroll or evidence computes afresh.
    for (const date of unlinkedDates) {
      const cycle = spendingCycle(plan, date);
      if (!cycle || seen.has(cycle.start)) continue;
      seen.add(cycle.start);
      windows.push({ id: 'held-' + cycle.start, start: cycle.start, end: cycle.end });
    }
    windows.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    const last = spendingCycle(plan, start);
    let fromEvents = false;
    if (!windows.length && !last) {
      let end = start;
      for (const e of events || []) if (e && savingsDate(e.date) && e.date > end) end = e.date;
      windows.push({ id: 'held-fallback', start: first < start ? first : start, end });
      fromEvents = true;
    }
    const keys = new Set();
    if (!windows.length) return { keys, fromEvents };
    // Both ways a calendar row can enter this hold set need an unlinked
    // credit: an Other Income receipt or an expected-income settlement
    // credit. If none exists the calendar cannot add a key. When one does
    // exist, keep the original windows and the complete transaction packet.
    if (typeof opts?.incomeOccurrenceAdjust !== 'function'
        && !txs.some(tx => tx && (tx.accountRole === 'household-cash' || tx.accountRole === 'household-reserve')
        && txInflowAmount(tx) > EPSILON && !(tx.id != null && linked.has(String(tx.id))))) {
      return { keys, fromEvents };
    }
    heldOtherIncomeDepth++;
    try {
      const sections = calendarIncomeSections(plan, start, windows, opts);
      for (const id of Object.keys(sections || {})) {
        for (const row of sections[id] || []) {
          if (!row || !row.id || !row.date) continue;
          // Held To confirm, or already received early: #927's unique
          // exact-amount credit settled it from a posted credit inside the
          // opening cash, on a date other than the planned one, so the walk
          // must not add the planned amount again. Only a posted credit
          // settles (a pending one is never a settlement credit), and a
          // credit that later drops out of the packet un-settles it on the
          // next call (no cache).
          if (row.toConfirm === true
              || (row.reconciledFrom === 'unique-exact-amount-credit'
                && row.status === 'received' && row.alreadyInCash === true)) {
            keys.add(row.id + '@' + row.date);
          }
        }
      }
    } finally {
      heldOtherIncomeDepth--;
    }
    return { keys, fromEvents };
  }

  // Machine-readable settlement fact on a dated commitment. A valid
  // YYYY-MM-DD records when the cash requirement was satisfied. The
  // commitment row stays; human-readable historical status is derived
  // from that date. Whether THIS Forecast still reserves the cash is
  // opening-relative: settledOn <= simulation start. Garbage, empty,
  // missing, or a start that is not a date are not settlement — fail
  // closed, so the commitment stays reserved.
  const SETTLED_ON = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
  // settledOn must be a real calendar day (savingsDate), not only date-shaped:
  // 2026-02-31 is malformed evidence and leaves the commitment unpaid.
  function commitmentSettledOn(c) {
    const d = c && c.settledOn;
    return typeof d === 'string' && SETTLED_ON.test(d) && savingsDate(d) ? d : null;
  }
  function commitmentSettledBy(c, start) {
    const d = commitmentSettledOn(c);
    return !!(d && typeof start === 'string' && SETTLED_ON.test(start) && savingsDate(start) && d <= start);
  }
  // A5: `ownerPaid: { amount, confirmedOn }` is an owner's PARTIAL payment
  // confirmation on a dated point commitment. settledOn stays the full
  // confirmation only. Valid only when 0 < amount < planned amount, the row
  // has no settledOn, and confirmedOn (a confirmation date, never a payment
  // date) is on or before asOf. Anything else is no confirmation: the row
  // stays unpaid with its full need (fail closed). Readers that do not know
  // the field also keep the full need.
  function commitmentOwnerPaid(c, asOf) {
    if (!c || typeof c !== 'object' || !Object.hasOwn(c, 'ownerPaid') || Object.hasOwn(c, 'settledOn')) return null;
    const o = c.ownerPaid;
    if (!o || typeof o !== 'object' || Array.isArray(o) || Object.keys(o).length !== 2
        || !Object.hasOwn(o, 'amount') || !Object.hasOwn(o, 'confirmedOn')) return null;
    const cents = savingsCents(o.amount), planned = savingsCents(c.amount);
    if (cents == null || planned == null || cents <= 0 || cents >= planned
        || typeof o.confirmedOn !== 'string' || !SETTLED_ON.test(o.confirmedOn) || !savingsDate(o.confirmedOn)
        || typeof asOf !== 'string' || !SETTLED_ON.test(asOf) || o.confirmedOn > asOf) return null;
    return { cents, confirmedOn: o.confirmedOn };
  }
  /* ------------------------------------------- one plan, many windows */
  // The knowledge horizon is how far the master forecast knows. Named
  // ranges are views of that same walk. A short display window cannot
  // drop a later dated commitment, and a longer display cannot invent
  // one. Rows with no cash date still emit no cash event (B95); they
  // participate in funding sequence and major-plan verdicts without a
  // fabricated day. Owner standing rule: a stored YYYY-MM-DD wins;
  // otherwise a single clear Mon YYYY / by Mon YYYY `when` is the 15th.
  const KNOWLEDGE_MIN_DAYS = 365;

  // One cash date for a plan.commitments row. Explicit valid `date` wins
  // over day-15. A garbage `date` fails closed and does not fall through
  // to `when`. Month-only `when` is the 15th only when the whole string
  // is `Mon YYYY` or `by Mon YYYY` (full or abbreviated English month,
  // including Sept). Spans, seasons, missing years, late/around/early
  // wording, TBD, Christmas-as-month, and annual are not dates.
  const COMMITMENT_MONTH_WHEN = /^(?:by\s+)?([a-z]+)\s+(\d{4})$/i;
  const COMMITMENT_MONTH_NUM = {
    january: 1, jan: 1,
    february: 2, feb: 2,
    march: 3, mar: 3,
    april: 4, apr: 4,
    may: 5,
    june: 6, jun: 6,
    july: 7, jul: 7,
    august: 8, aug: 8,
    september: 9, sept: 9, sep: 9,
    october: 10, oct: 10,
    november: 11, nov: 11,
    december: 12, dec: 12,
  };
  function commitmentMonthDay15FromWhen(when) {
    if (typeof when !== 'string') return null;
    const match = COMMITMENT_MONTH_WHEN.exec(when.trim());
    if (!match) return null;
    const month = COMMITMENT_MONTH_NUM[match[1].toLowerCase()];
    if (!month) return null;
    const year = Number(match[2]);
    if (!Number.isInteger(year) || year < 1000) return null;
    return `${year}-${String(month).padStart(2, '0')}-15`;
  }
  function commitmentCashDate(c) {
    return c ? scheduledInputState(c, 'commitment').date : null;
  }

  // Owner-stated point amount only. A range is not collapsed to its floor,
  // a midpoint, or any other stand-in. No point amount → no point need.
  // Range bounds stay on the row and are read separately.
  function commitmentNeed(c) {
    return c ? scheduledInputState(c, 'commitment').amount : null;
  }

  function commitmentRange(c) {
    if (!c) return { amountMin: null, amountMax: null };
    return {
      amountMin: c.amountMin != null && isFinite(Number(c.amountMin)) ? Number(c.amountMin) : null,
      amountMax: c.amountMax != null && isFinite(Number(c.amountMax)) ? Number(c.amountMax) : null,
    };
  }

  // required / bounded-flex / optional. Derived from owner-stated fields;
  // never written onto live rows. `adjustable` alone is bounded-flex, not
  // optional. An explicit flexibility value wins when present.
  function commitmentFlexibility(c) {
    if (!c) return 'required';
    if (c.flexibility === 'required' || c.flexibility === 'bounded-flex'
      || c.flexibility === 'optional') return c.flexibility;
    if (c.optional === true) return 'optional';
    if (c.adjustable) return 'bounded-flex';
    return 'required';
  }

  function commitmentHasRange(c) {
    if (!c) return false;
    const range = commitmentRange(c);
    return range.amountMin != null || range.amountMax != null;
  }

  function commitmentBounds(c) {
    const flexibility = commitmentFlexibility(c);
    const point = commitmentNeed(c);
    const range = commitmentRange(c);
    const floor = point != null ? point : (range.amountMin != null ? range.amountMin : 0);
    const ceiling = point != null ? point
      : (range.amountMax != null ? range.amountMax : floor);
    return { floor, ceiling, flexibility };
  }

  function knowledgeHorizon(plan, asOf, opts) {
    opts = opts || {};
    const disabled = new Set(opts.disabled || []);
    let lastDated = 0;
    for (const c of plan.commitments || []) {
      if (disabled.has(c.id)) continue;
      if (commitmentSettledBy(c, asOf)) continue;
      // A dated range still has a deadline. Skipping it because it has no
      // point amount would let later income fund a cost that was due earlier.
      const cashDate = commitmentCashDate(c);
      if (!cashDate || cashDate < asOf) continue;
      if (commitmentNeed(c) == null && !commitmentHasRange(c)) continue;
      lastDated = Math.max(lastDated, diffDays(asOf, cashDate) + 1);
    }
    // Knowledge does not follow the visible range. Every plan knows at
    // least twelve months, whether or not recurring streams exist.
    // A later dated commitment can extend that. 7/14/91-day windows
    // remain views of that same walk.
    const days = Math.max(KNOWLEDGE_MIN_DAYS, lastDated);
    return { start: asOf, end: addDays(asOf, days - 1), days };
  }

  function seaspanPaydayFromCycle(plan, asOf) {
    const cycle = spendingCycle(plan, asOf);
    const day = financialDate(asOf);
    if (!cycle || !cycle.start || !cycle.end || !cycle.nextPayday || !day) {
      return null;
    }
    return { cycle, day, todayIsPayday: cycle.start === day };
  }

  function incomeFloorNextPaydayDate(plan, asOf, opts) {
    opts = opts || {};
    const floor = opts.paydayFloor != null ? opts.paydayFloor : 1000;
    const probeEnd = addDays(asOf, Math.max(60, (plan.windowDays || 91) - 1));
    const events = expandEvents(plan, asOf, probeEnd, opts);
    const hit = events.find(e => e.kind === 'income' && e.amount >= floor && e.date >= asOf);
    return hit ? hit.date : null;
  }

  function nextPaydayDate(plan, asOf, opts) {
    const seaspan = seaspanPaydayFromCycle(plan, asOf);
    if (seaspan) {
      return seaspan.todayIsPayday ? seaspan.cycle.start : seaspan.cycle.nextPayday;
    }
    return incomeFloorNextPaydayDate(plan, asOf, opts);
  }

  function previousPaydayDate(plan, asOf, opts) {
    const seaspan = seaspanPaydayFromCycle(plan, asOf);
    if (seaspan) {
      if (!seaspan.todayIsPayday) return seaspan.cycle.start;
      const prior = spendingCycle(plan, addDays(seaspan.cycle.start, -1));
      return (prior && prior.start) || null;
    }
    opts = opts || {};
    const floor = opts.paydayFloor != null ? opts.paydayFloor : 1000;
    const probeStart = addDays(asOf, -Math.max(60, (plan.windowDays || 91) - 1));
    if (!probeStart || probeStart >= asOf) return null;
    const events = expandEvents(plan, probeStart, addDays(asOf, -1), opts);
    let hit = null;
    for (const e of events || []) {
      if (e.kind !== 'income' || !(e.amount >= floor) || e.date >= asOf) continue;
      if (!hit || e.date > hit) hit = e.date;
    }
    return hit;
  }

  // Current payday-period start: this Seaspan payday, else the previous
  // Seaspan payday. Amanda salary and other large inflows do not reset it.
  // Distinct from periodOriginDate, which stays as-of unless a live overlay
  // named priorAsOf. Observation reconciliation uses this so a recurring
  // bill due earlier in the payday period cannot fall out of the bill list.
  function paydayPeriodOrigin(plan, asOf, opts) {
    const seaspan = seaspanPaydayFromCycle(plan, asOf);
    if (seaspan) return seaspan.cycle.start;
    opts = opts || {};
    const cal = opts.paydayCalendar || paydayCalendar(plan, asOf, opts);
    if (cal.todayIsPayday) return asOf;
    return previousPaydayDate(plan, asOf, opts)
      || periodOriginDate(plan, asOf, cal.todayIsPayday);
  }

  function viewRange(plan, asOf, spec, opts) {
    opts = opts || {};
    const knowledge = knowledgeHorizon(plan, asOf, opts);
    let id = 'custom';
    let requestedDays = knowledge.days;
    if (spec == null || spec === '13-week') {
      id = '13-week';
      requestedDays = 91;
    } else if (spec === 'week') {
      id = 'week';
      requestedDays = 7;
    } else if (spec === 'payday') {
      id = 'payday';
      const payday = nextPaydayDate(plan, asOf, opts);
      requestedDays = payday ? Math.max(1, diffDays(asOf, payday) + 1) : 14;
    } else if (spec === 'month') {
      id = 'month';
      const [y, m] = asOf.split('-').map(Number);
      const monthEnd = `${y}-${String(m).padStart(2, '0')}-${String(daysInMonth(y, m)).padStart(2, '0')}`;
      requestedDays = Math.max(1, diffDays(asOf, monthEnd) + 1);
    } else if (spec === '6-month') {
      id = '6-month';
      requestedDays = 183;
    } else if (spec === '1-year') {
      id = '1-year';
      requestedDays = 365;
    } else if (typeof spec === 'number' && spec > 0) {
      id = 'custom';
      requestedDays = Math.floor(spec);
    } else if (spec && spec.start && spec.end) {
      id = 'custom';
      let start = spec.start < asOf ? asOf : spec.start;
      if (start > knowledge.end) start = knowledge.end;
      let end = spec.end > knowledge.end ? knowledge.end : spec.end;
      if (end < start) end = start;
      return { id, start, end, days: Math.max(1, diffDays(start, end) + 1), knowledge };
    } else if (spec && spec.days > 0) {
      id = 'custom';
      requestedDays = Math.floor(spec.days);
    }
    const days = Math.min(requestedDays, knowledge.days);
    return { id, start: asOf, end: addDays(asOf, days - 1), days, knowledge };
  }

  function resolveViewDays(plan, asOf, opts) {
    opts = opts || {};
    if (opts.viewDays != null) return opts.viewDays;
    if (opts.view) return viewRange(plan, asOf, opts.view, opts).days;
    return plan.windowDays || 91;
  }

  /* ------------------------------------- scheduled-amount knowledge */
  // ATLAS-077: a scheduled amount that is present but unparseable —
  // null, NaN, a comma-grouped string like "1,900", a boolean, an
  // object — is UNKNOWN, never zero and never a NaN cash event.
  // Detection sits at effective-source selection: for obligations, the
  // occurrence amount AFTER statement replacement (a valid statement
  // minimum supersedes a bad row.amount fallback for that occurrence;
  // a later occurrence still falling back to the bad amount blocks),
  // before any coercion or cap. Supported amounts are finite numbers
  // and strings that parse in full ("1900"); blank strings and partial
  // parses are not amounts. No cent restriction is imposed here.
  function scheduledAmountValue(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    if (typeof raw === 'string' && raw.trim() !== '') {
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }

  // #726 / ATLAS-077: one input authority for bills and commitments. Keep
  // date validity separate from price validity, so a known amount survives
  // an unknown date without manufacturing an occurrence. Recurring day 31
  // still uses the established month-end clamp; explicit dates must exist.
  // Authored prices must be positive. Explicit no-pay evidence and a credit
  // applied to a valid price can still produce a known zero downstream.
  function scheduledInputState(row, carrier, effectiveAmount) {
    const raw = arguments.length >= 3 ? effectiveAmount : row && row.amount;
    row = row || {};
    const parsed = scheduledAmountValue(raw);
    const amount = parsed != null && parsed > 0
      ? parsed : null;
    const isoDay = value => typeof value === 'string' && realCalendarDate(value);
    // These declarations withhold the whole bill, regardless of which cadence term is active.
    const authoredUndated = carrier !== 'commitment' && !!row.needsDate;
    const invalidBillStart = carrier !== 'commitment' && row.firstDue != null && row.firstDue !== '' && !isoDay(row.firstDue);
    let date = null;
    let dateKnown = false;
    if (carrier === 'commitment') {
      date = row.date != null && row.date !== ''
        ? (isoDay(row.date) ? row.date : null)
        : commitmentMonthDay15FromWhen(row.when);
      dateKnown = date != null;
    } else if (!authoredUndated) {
      switch (row.frequency) {
        case 'once': dateKnown = isoDay(row.date); date = dateKnown ? row.date : null; break;
        case 'monthly': dateKnown = dayOk(row.day); break;
        case 'quarterly': dateKnown = dayOk(row.day)
          && isoDay(row.anchor != null && row.anchor !== '' ? row.anchor : row.firstDue); break;
        case 'yearly': dateKnown = dayOk(row.day) && dayOk(row.month) && Number(row.month) <= 12; break;
        case 'biweekly': dateKnown = isoDay(row.anchor); break;
        default: dateKnown = false;
      }
    }
    return { amount, amountUnknown: amount == null, date, dateUnknown: !dateKnown || invalidBillStart,
      wholeBillDateUnknown: authoredUndated || invalidBillStart,
      from: carrier === 'bill' && isoDay(row.firstDue) ? row.firstDue : null };
  }

  // The cadences `occurrences()` can expand. Any other value (a capital
  // letter, a trailing space, a typo, blank, a number) yields no dates.
  const PLAN_FREQUENCIES = new Set(['once', 'biweekly', 'monthly', 'quarterly', 'yearly']);
  // The calendar checks active declarations here. A missing amount can
  // still have a per-occurrence basis, checked separately in each walk.
  function planIncomeInvalidReason(stream, start, end, opts) {
    if (!PLAN_FREQUENCIES.has(stream.frequency)) return 'plan-frequency-invalid';
    // An unusable day or anchor matters only in the cadence term active in this window.
    if (['biweekly', 'monthly'].includes(stream.frequency) || ['biweekly', 'monthly'].includes(stream.timingBefore?.frequency)) {
      const first = isoDay(stream.firstDue) && stream.firstDue > start ? stream.firstDue : start;
      const last = isoDay(stream.lastDue) && stream.lastDue < end ? stream.lastDue : end;
      const prior = stream.timingBefore;
      const cutover = typeof prior?.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(prior.from) ? prior.from : null;
      if (first <= last) {
        const currentActive = !cutover || last >= cutover;
        if (currentActive && stream.frequency === 'biweekly' && !isoDay(stream.anchor)) return 'income-anchor-invalid';
        if (cutover && first < cutover && prior.frequency === 'biweekly' && !isoDay(prior.anchor)) return 'income-anchor-invalid';
        if ((currentActive && stream.frequency === 'monthly' && !dayOk(stream.day))
            || (cutover && first < cutover && prior.frequency === 'monthly' && !dayOk(prior.day))) return 'income-monthly-day-invalid';
      }
    }
    // H2-12: a yearly income stream on a day its month never has is unknown, not silently dropped.
    if (impossibleYearlyDates(stream, start, end).size > 0) return 'plan-date-invalid';
    // Prices depend on the occurrence. The walk and the waterfall each
    // check the effective receipt after an omission or replacement.
    return null;
  }

  // Every scheduled amount in the window the walk cannot quantify,
  // named by carrier. Commitments are point requirements of the plan
  // rather than occurrences of one window: a dated protected
  // (non-optional, unsettled) requirement is scanned without an end
  // bound, because a short display window — and a knowledge horizon
  // that only extends for rows carrying a need or a range — cannot
  // drop it. Rows the incumbent helpers already excuse (settled,
  // disabled, optional, valid-range) retain their existing exemptions.
  // Missing or invalid dates cannot silently remove a protected requirement.
  function scheduledAmountUnknowns(plan, start, end, opts) {
    opts = opts || {};
    const unknowns = [];
    if (!plan || !start || !end) return unknowns;
    const disabled = new Set(opts.disabled || []);
    const represented = representedKeySet(plan, opts, start);
    const periodStart = spendingCycle(plan, start)?.start;
    for (const b of qualifiedBillTerms(plan.bills, start, end, disabled)) {
      if (!b || !billIsHouseholdObligation(b)) continue;
      if (billNeedsDate(b)) {
        // A6 (#726): an undated bill could fall on any day from its
        // earliest possible date, so every walk reaching that day cannot
        // quantify it. The lower bound stays metadata, never a guessed due day.
        const from = billUndatedEarliest(b);
        const through = b.frequency === 'biweekly' && b.timingBefore && isoDay(b.lastDue) ? b.lastDue : null;
        if ((!from || from <= end) && (!through || through >= start)) {
          unknowns.push({ carrier: 'bill', id: b.id || null, date: null,
            dateUnknown: true, from, ...(through ? { through } : {}), reason: 'bill-date-unknown' });
        }
        continue;
      }
      const scheduled = billPricedPerOccurrence(b);
      if (!scheduled && !scheduledInputState(b, 'bill').amountUnknown) continue;
      for (const date of outflowDates(b, start, end, periodStart)) {
        if (Array.isArray(b.noPaymentRequiredOn)
          && b.noPaymentRequiredOn.includes(date)) continue;
        if (!opts.keepRepresented && date < start
          && represented.has(b.id + '@' + date)) continue;
        // ATLAS-075: a scheduled bill is judged per occurrence price.
        const priced = scheduled ? billOccurrenceAmount(b, date) : null;
        if (priced && priced.amount != null) continue;
        unknowns.push({ carrier: 'bill', id: b.id || null, date,
          reason: priced ? priced.reason : 'scheduled-amount-unknown' });
      }
    }
    // #2480: judge only missing receipts that would enter this walk. Keep
    // #723's strict override rule and #821's invalid schedule reasons.
    for (const s of plan.income || []) {
      if (!s || disabled.has(s.id)) continue;
      const reason = planIncomeInvalidReason(s, start, end, opts);
      if (reason) unknowns.push({ carrier: 'income', id: s.id || null, date: start, reason });
      const per = streamAmount(s, opts, plan);
      if (per != null && opts.incomeOccurrenceAdjust == null) continue;
      const badOverride = incomeOverrideState(opts, s.id).invalid;
      // #823 owns a refused replacement even when its declared price is readable.
      if (!badOverride && (reason || (oneOffSupersedeRefused(plan, s) && scheduledAmountValue(s.amount) != null))) continue;
      const excluded = opts.keepRepresented ? null : notReliedUponKeySet(plan, opts, start);
      const { incomeOccurrenceAdjust } = resolveDalePayrollWalk(opts);
      for (const date of occurrences(s, start, end)) {
        if (!badOverride) {
          const key = s.id + '@' + date;
          if (excluded && (represented.has(key) || excluded.has(key))) continue;
          const adj = typeof incomeOccurrenceAdjust === 'function' ? incomeOccurrenceAdjust(s, date, per) : null;
          if (adj?.omit || (adj?.amount == null ? per != null : Number.isFinite(adj.amount) && adj.amount >= 0)) continue;
        }
        unknowns.push({ carrier: 'income', id: s.id || null, date,
          reason: badOverride ? 'income-override-invalid' : 'plan-amount-invalid' });
        break;
      }
    }
    for (const o of plan.obligations || []) {
      if (!o) continue;
      // The same slice for an obligation: a frequency the engine cannot
      // expand made the payment vanish from every figure and read as ready.
      if (!PLAN_FREQUENCIES.has(o.frequency)) {
        unknowns.push({ carrier: 'obligation', id: o.id || null, date: start,
          dateUnknown: true, reason: 'plan-frequency-invalid' });
        continue;
      }
      // H2-12: a yearly obligation on a day its month never has (April 31) has no real date. An occurrence in this
      // window that still falls back to that day (no statement replaces it) is unknown, never quietly paid on another
      // day. A statement-replaced occurrence keeps the statement's own date and amount, and an ended or not yet
      // started row has no occurrence here, so neither withholds. Each date is judged by the term that produced it, so a
      // timing cutover is read date by date (ChatGPT 7098708528, 7099423097, 7100106374).
      const impossibleDates = impossibleYearlyDates(o, start, end);
      let impossibleDayReported = false;
      const statementState = {}; CardMinimumContract.statementRows(o, occurrences, statementState);
      if (statementState.dateUnknown) unknowns.push({ carrier: 'obligation', id: o.id || null, date: start, dateUnknown: true, reason: 'statement-occurrence-invalid' });
      for (const occurrence of obligationOccurrences(o, start, end, periodStart)) {
        if (occurrence.statement !== true && !impossibleDayReported
          && impossibleDates.has(occurrence.scheduledDate || occurrence.date)) {
          unknowns.push({ carrier: 'obligation', id: o.id || null, date: occurrence.date,
            scheduledDate: occurrence.scheduledDate || null, dateUnknown: true, reason: 'plan-date-invalid' });
          impossibleDayReported = true;
        }
        if (scheduledAmountValue(occurrence.amount) != null) continue;
        if (!opts.keepRepresented && occurrence.date < start
          && represented.has(o.id + '@' + occurrence.date)) continue;
        unknowns.push({ carrier: 'obligation', id: o.id || null,
          date: occurrence.date, scheduledDate: occurrence.scheduledDate || null,
          reason: occurrence.invalidStatement ? 'statement-occurrence-invalid' : 'scheduled-amount-unknown' });
      }
      // A dated schedule's cash leg: a malformed schedule, an unresolvable
      // cycle or an unknown term cashPayment is unknown, never the regular.
      for (const date of capitalisingCashMinimumUnknowns(o, start, end)) {
        unknowns.push({ carrier: 'obligation', id: o.id || null, date,
          scheduledDate: null, cashMinimum: true, reason: 'scheduled-amount-unknown' });
      }
      // A dated principal-share schedule that fails closed: from the first
      // payment whose split is unknown, that debt's remaining balance is
      // unknown, so how much each later payment can absorb is unknown too.
      // Only a debt that authors a principalShareSchedule can reach this.
      for (const date of principalShareUnknownPaymentDates(o, start, end, periodStart, opts)) {
        unknowns.push({ carrier: 'obligation', id: o.id || null, date,
          scheduledDate: null, principalShareUnknown: true, reason: 'scheduled-amount-unknown' });
      }
    }
    // Phase 2 (ATLAS-080): the settlement relief index is judged at this
    // scan's own start — the same pin expandEvents applies to the walk
    // being classified. A link effective on or before the walk opens
    // either relieves the commitment's event exactly or withholds it as
    // uncertain; a later link does not reach this walk at all. Null when
    // no evidence was supplied, in which case nothing below changes.
    const reliefIndex = savingsReliefIndex(plan, start, opts);
    for (const c of plan.commitments || []) {
      if (!c || disabled.has(c.id)) continue;
      if (commitmentSettledBy(c, start)) continue;
      if (commitmentFlexibility(c) === 'optional') continue;
      const input = scheduledInputState(c, 'commitment');
      const cashDate = input.date;
      if (input.dateUnknown) {
        unknowns.push({ carrier: 'commitment', id: c.id || null, date: null,
          dateUnknown: true, reason: 'commitment-date-unknown' });
        continue;
      }
      // Settlement uncertainty is judged BEFORE the range exemption
      // below (repair round 3): the exemption excuses an incumbent
      // no-evidence range, but a valid ranged commitment carrying an
      // effective link has an uncertain remaining under v1, and letting
      // the exemption swallow the judgment let the walk publish as
      // though that remaining were zero. The judgment runs for exactly
      // the rows this gate can quantify — a finite amount, judged on
      // the amount, or a range, judged as a range (any qualifying link
      // makes a ranged remaining uncertain) — and only when a
      // qualifying link actually judges the row; an unlinked row, and
      // every row when no evidence was supplied, falls through to
      // exactly its incumbent treatment.
      if (reliefIndex) {
        const amount = input.amount;
        if (amount != null || commitmentHasRange(c)) {
          const judged = settlementRowRelief(reliefIndex, c,
            amount != null ? savingsCents(amount) : null);
          if (judged && judged.uncertain) {
            // A commitment whose settlement remaining is uncertain
            // emits no cash event — neither the original amount nor
            // zero is a known remaining — so the walk cannot quantify
            // it. Name it unknown here; otherwise the walk would
            // publish a numeric result as though the remaining cost
            // were zero while the goal and sequence say unknown.
            unknowns.push({ carrier: 'commitment', id: c.id || null, date: cashDate,
              reason: 'settlement-remaining-unknown' });
            continue;
          }
        }
      }
      if (c.amount == null && commitmentHasRange(c)) continue;
      if (!input.amountUnknown) continue;
      unknowns.push({ carrier: 'commitment', id: c.id || null, date: cashDate,
        reason: 'scheduled-amount-unknown' });
    }
    // Unknown bill and minimum amounts follow the same lookback as finite
    // ones. A missing amount in a closed period cannot hold a later period.
    const opening = plan.opening;
    if (opening && opening.asOf === start && opening.priorAsOf
      && opening.priorAsOf < start) {
      const prior = opening.priorAsOf;
      // The opening date itself is included: a bill dated on it has no
      // payment evidence in the opening cash, so it is carried like any other
      // unresolved occurrence (see carriedUnresolvedJointCashOutflows).
      const from = periodStart && periodStart > prior ? periodStart : prior;
      const to = addDays(start, -1);
      if (from && to && from <= to) {
        const seen = new Set(unknowns.map(u => u.carrier + '|' + u.id + '|' + u.date));
        const pushLookback = (carrier, id, date, scheduledDate, reason) => {
          if (!(date >= from && date < start)) return;
          if (represented.has(id + '@' + date)) return;
          const key = carrier + '|' + id + '|' + date;
          if (seen.has(key)) return;
          seen.add(key);
          if (carrier === 'obligation') {
            unknowns.push({ carrier, id: id || null, date,
              scheduledDate: scheduledDate || null,
              reason: reason || 'scheduled-amount-unknown' });
          } else {
            unknowns.push({ carrier, id: id || null, date,
              reason: 'scheduled-amount-unknown' });
          }
        };
        for (const b of plan.bills || []) {
          if (!b || !billIsHouseholdObligation(b) || billNeedsDate(b)) continue;
          const scheduled = billPricedPerOccurrence(b);
          if (!scheduled && !scheduledInputState(b, 'bill').amountUnknown) continue;
          if (billAffectsJointCash(b, plan) === false
            && !isCardPaidBill(b, plan)) continue;
          for (const date of outflowDates(b, from, to)) {
            if (Array.isArray(b.noPaymentRequiredOn)
              && b.noPaymentRequiredOn.includes(date)) continue;
            if (scheduled && billOccurrenceAmount(b, date).amount != null) continue;
            pushLookback('bill', b.id || null, date);
          }
        }
        for (const o of plan.obligations || []) {
          if (!o || o.nonCash) continue;
          for (const occurrence of obligationOccurrences(o, from, to)) {
            if (scheduledAmountValue(occurrence.amount) != null) continue;
            pushLookback('obligation', o.id || null, occurrence.date,
              occurrence.scheduledDate, occurrence.invalidStatement ? 'statement-occurrence-invalid' : null);
          }
        }
      }
    }
    for (const u of planInputUnknowns(plan, opts)) unknowns.push(u);
    return unknowns;
  }

  // #821 audit finding 17 (first slice): the one type check on the plan's own
  // declared amounts that no scheduled row covers: the household budget
  // targets and the cash buffer. A declared amount is a finite number of zero
  // or more. Anything else (text, blank, true, an array, NaN, a negative) has
  // no quantity, so it is named unknown here and every consumer of
  // scheduledAmountState withholds, exactly as for an unreadable bill amount.
  // Before this, "tbd" or a blank target read as a $0 hold (Balance After
  // Deductions rose by the target) and a text buffer was string-concatenated
  // into the cash floor. A null or absent field is "not declared" and is
  // unchanged. Bill and commitment amounts, and a bill's frequency, are
  // already judged by scheduledAmountUnknowns above (an unsupported frequency
  // reads as an unknown date); this adds nothing for them.
  // The buffer a plan declares. An absent (null/undefined) buffer reads as 0,
  // as it always did; any other declared value is returned as written, so an
  // invalid one (text, blank, NaN, true) reaches the plan-input check instead
  // of being coerced to 0 by `|| 0`. Identical for every valid buffer.
  function declaredBuffer(plan) {
    const buffer = plan && plan.defaults ? plan.defaults.targetBuffer : null;
    return buffer == null ? 0 : buffer;
  }
  const PLAN_TARGET_FIELDS = ['plannedWeekly', 'plannedPayday', 'plannedMonthly'];
  function declaredPlanAmountOk(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
  }
  function planInputUnknowns(plan, opts) {
    const unknowns = [];
    if (!plan) return unknowns;
    // The buffer the engine will read: the caller's override when given, else
    // the plan default (the same precedence every consumer applies).
    const buffer = opts && opts.targetBuffer != null ? opts.targetBuffer
      : (plan.defaults && plan.defaults.targetBuffer);
    if (buffer != null && !declaredPlanAmountOk(buffer)) {
      unknowns.push({ carrier: 'buffer', id: 'targetBuffer', date: null,
        reason: 'plan-amount-invalid' });
    }
    const categories = (plan.budget && plan.budget.categories) || [];
    for (const cat of Array.isArray(categories) ? categories : []) {
      if (!cat || typeof cat !== 'object') continue;
      if (planCategoryTargetInvalid(cat)) {
        unknowns.push({ carrier: 'target', id: cat.id || null, date: null,
          reason: 'plan-amount-invalid' });
      } else if (otherSpendTargetUndated(cat)) {
        unknowns.push({ carrier: 'target', id: cat.id, date: null,
          reason: 'plan-target-undated' });
      }
    }
    return unknowns;
  }
  // #962 C4: an Other payday target is applied only from its
  // targetEffectiveFrom (otherSpendPayPeriodTarget). Declared without a real
  // date it can never apply, so it is unknown, never dropped as if absent.
  // No date is assumed. A category with no plannedPayday has no target.
  function otherSpendTargetUndated(cat) {
    return !!cat && typeof cat === 'object' && cat.id === OTHER_SPEND_ID
      && cat.plannedPayday != null && !savingsDate(cat.targetEffectiveFrom);
  }
  // True when a category declares a target (or a dated prior target) that is
  // not a real amount. Shared by the scheduled-amount gate and the household
  // budget printer, so both read the same rule.
  function planCategoryTargetInvalid(cat) {
    if (!cat || typeof cat !== 'object') return false;
    const rows = [cat].concat(Array.isArray(cat.targetHistory) ? cat.targetHistory : []);
    return rows.some(row => row && typeof row === 'object'
      && PLAN_TARGET_FIELDS.some(field => row[field] != null && !declaredPlanAmountOk(row[field])));
  }

  // The one named state every public consumer reads (ATLAS-077 ruling:
  // the existing issue/unavailable publication pattern, carried through
  // the actual consumers — never a new throw, NaN event, or silent
  // skip). Malformed statement-contract entries are strictly refused per
  // occurrence and surfaced here so unrelated cash and obligations advance.
  function scheduledAmountState(plan, start, end, opts) {
    const unknowns = scheduledAmountUnknowns(plan, start, end, opts);
    if (!unknowns.length) {
      return { status: 'ready', start, end, source: 'Forecast.scheduledAmountState',
        unknowns: [], issues: [], reason: null };
    }
    const issues = Array.from(new Set(unknowns.map(u => u.reason)));
    return { status: 'unavailable', start, end, source: 'Forecast.scheduledAmountState',
      unknowns, issues,
      // The published reason names the actual cause: a settlement-
      // remaining unknown is neither missing nor unparseable — its
      // original amount is finite and its remaining is uncertain.
      reason: unknowns.every(u => u.reason === 'income-override-invalid')
        ? 'An income override is not a real number, so the totals and plan verdicts that depend on that income are unknown.'
        : unknowns.every(u => u.reason === 'settlement-remaining-unknown')
        ? 'A dated commitment\u2019s remaining cost is uncertain on its settlement evidence, so the totals and spending claims that depend on it are unknown.'
        : unknowns.every(u => u.reason === 'plan-amount-invalid' && (u.carrier === 'buffer' || u.carrier === 'target'))
        ? 'A household budget target or the cash buffer is not a valid amount, so the totals and plan verdicts that depend on it are unknown.'
        : unknowns.every(u => u.reason === 'plan-target-undated')
        ? 'The Other spending target has no valid effective date, so the totals and plan verdicts that depend on it are unknown.'
        : unknowns.every(u => u.reason === 'plan-frequency-invalid' || u.reason === 'plan-amount-invalid')
        ? 'An income or obligation has a frequency or amount Forecast cannot read, so the totals and plan verdicts that depend on it are unknown.'
        : issues.length === 1 && issues[0] === 'income-anchor-invalid'
        ? 'A biweekly income has no valid anchor date, so totals that depend on its schedule are unknown.'
        : unknowns.every(u => u.reason === 'plan-date-invalid')
        ? 'An income or obligation is scheduled on a day its month never has (such as April 31), so the totals and plan verdicts that depend on it are unknown.'
        : unknowns.every(u => u.reason === 'statement-occurrence-invalid')
        ? 'A card statement minimum override is invalid, so that minimum and the totals that depend on it are unknown.'
        : unknowns.every(u => u.dateUnknown)
        ? 'A scheduled bill or commitment has a missing or invalid date, so its dependent totals and spending claims are unknown.'
        : 'A scheduled amount or date is missing or invalid, so its dependent totals and spending claims are unknown.' };
  }

  function walkDays(plan, asOf, opts) {
    opts = opts || {};
    if (opts.horizonDays != null) return opts.horizonDays;
    if (opts.viewDays != null) return opts.viewDays;
    return plan.windowDays || 91;
  }

  // Undated current-regime recurring cost. Owner targets beat it and stay
  // cap remainders. This is not a due date, a second bill engine, or a
  // card-charge router: simulate reserves the monthly amount as daily cash
  // so a card-paid service still has gravity without a fabricated day.
  function currentRegimeMonthly(plan) {
    return ((plan && plan.budget && plan.budget.categories) || []).reduce((sum, c) => {
      if (!c || c.plannedMonthly != null || c.currentMonthly == null) return sum;
      const n = Number(c.currentMonthly);
      return isFinite(n) ? sum + n : sum;
    }, 0);
  }

  function sliceSimulationFrom(full, asOf, viewStart, viewDays, plan, opts) {
    const startIdx = full.daily.findIndex(d => d.date >= viewStart);
    if (startIdx < 0) return full;
    const take = viewDays == null ? full.daily.length - startIdx : Math.max(1, viewDays);
    const daily = full.daily.slice(startIdx, startIdx + take);
    if (!daily.length) return full;
    if (startIdx === 0 && daily.length === full.daily.length) return full;
    const start = daily[0].date;
    const end = daily[daily.length - 1].date;
    const walkStart = full.start;
    const events = (full.events || []).filter(e => {
      const apply = cashWalkDate(e, walkStart);
      return apply >= start && apply <= end;
    });
    const weeks = (full.weeks || []).filter(w => w.start <= end && w.end >= start).map(w => {
      const copy = Object.assign({}, w);
      if (copy.start < start) copy.start = start;
      if (copy.end > end) copy.end = end;
      const weekEvents = (full.events || []).filter(e => {
        const apply = cashWalkDate(e, walkStart);
        return apply >= copy.start && apply <= copy.end;
      });
      copy.events = weekEvents;
      if (full.reserveFunding) copy.reserveFunding = weekEvents.reduce((sum, event) => sum + reserveFundedAmount(event), 0);
      copy.confirmedIncome = weekEvents.filter(e => e.kind === 'income' && e.confidence === 'confirmed')
        .reduce((s, e) => s + e.amount, 0);
      copy.estimatedIncome = weekEvents.filter(e => e.kind === 'income' && e.confidence !== 'confirmed')
        .reduce((s, e) => s + e.amount, 0);
      copy.injections = weekEvents.filter(e => e.kind === 'injection').reduce((s, e) => s + e.amount, 0);
      copy.obligations = weekEvents.filter(e => e.kind === 'obligation').reduce((s, e) => s + -e.amount, 0);
      copy.bills = weekEvents.filter(e => e.kind === 'bill' && e.jointCash !== false && !e.cardPaid)
        .reduce((s, e) => s + -e.amount, 0);
      copy.noncash = weekEvents.filter(e => e.kind === 'noncash').reduce((s, e) => s + -e.amount, 0);
      copy.commitments = weekEvents.filter(e => e.kind === 'commitment').reduce((s, e) => s + -e.amount, 0);
      copy.reservePlanning = weekEvents.filter(e => e.kind === 'reserve' && e.planningLump === true)
        .reduce((s, e) => s + -e.amount, 0);
      copy.extra = weekEvents.filter(e => e.kind === 'extra' || e.kind === 'planned-debt')
        .reduce((s, e) => s + -e.amount, 0);
      const weekDays = daily.filter(d => d.date >= copy.start && d.date <= copy.end);
      const fullIdx = full.daily.findIndex(d => d.date === copy.start);
      copy.opening = fullIdx > 0 ? full.daily[fullIdx - 1].balance : postedHouseholdChequingCash(plan);
      copy.closing = weekDays.length ? weekDays[weekDays.length - 1].balance : copy.closing;
      const residual = weekDays.reduce((s, p, i) => {
        const prev = i ? weekDays[i - 1].balance : copy.opening;
        const eventNet = weekEvents.filter(e => cashWalkDate(e, walkStart) === p.date)
          .reduce((n, e) => n + residualEventAmount(e), 0);
        return s + Math.max(0, prev + eventNet - p.balance);
      }, 0);
      // Residual is weekly-cap variable plus reserved current-regime cash
      // (undated daily smear and dated card-paid planning days). Keep them
      // apart so a sliced Budget column is still the cap.
      copy.reserved = currentRegimeMonthly(plan) * 12 / 365.25 * weekDays.length
        + cardPaidReservedIn(weekEvents, copy.start, copy.end, walkStart);
      copy.variable = Math.max(0, residual - copy.reserved);
      const low = Math.min(copy.opening, ...weekDays.map(d => d.balance));
      copy.low = low;
      copy.belowBuffer = below(low, full.buffer);
      copy.negative = below(low, 0);
      return copy;
    });
    const measureFrom = (opts && opts.measureFrom && opts.measureFrom > start)
      ? opts.measureFrom : start;
    let min = { date: measureFrom, balance: Infinity };
    for (const p of daily) {
      if (p.date >= measureFrom && p.balance < min.balance) min = { date: p.date, balance: p.balance };
    }
    if (min.balance === Infinity) min = { date: start, balance: daily[0].balance };
    const buffer = full.buffer;
    const totals = {
      confirmedIncome: events.filter(e => e.kind === 'income' && e.confidence === 'confirmed')
        .reduce((s, e) => s + e.amount, 0),
      estimatedIncome: events.filter(e => e.kind === 'income' && e.confidence !== 'confirmed')
        .reduce((s, e) => s + e.amount, 0),
      injections: events.filter(e => e.kind === 'injection').reduce((s, e) => s + e.amount, 0),
      obligations: events.filter(e => e.kind === 'obligation').reduce((s, e) => s + -e.amount, 0),
      bills: events.filter(e => e.kind === 'bill' && e.jointCash !== false && !e.cardPaid)
        .reduce((s, e) => s + -e.amount, 0),
      noncash: events.filter(e => e.kind === 'noncash').reduce((s, e) => s + -e.amount, 0),
      commitments: events.filter(e => e.kind === 'commitment').reduce((s, e) => s + -e.amount, 0),
      reservePlanning: events.filter(e => e.kind === 'reserve' && e.planningLump === true)
        .reduce((s, e) => s + -e.amount, 0),
      variable: 0,
      reserved: 0,
      extra: events.filter(e => e.kind === 'extra' || e.kind === 'planned-debt')
        .reduce((s, e) => s + -e.amount, 0),
    };
    const opening = startIdx > 0 ? full.daily[startIdx - 1].balance : postedHouseholdChequingCash(plan);
    const residual = daily.reduce((s, p, i) => {
      const prev = i ? daily[i - 1].balance : opening;
      const eventNet = events.filter(e => cashWalkDate(e, walkStart) === p.date)
        .reduce((n, e) => n + residualEventAmount(e), 0);
      return s + Math.max(0, prev + eventNet - p.balance);
    }, 0);
    totals.reserved = currentRegimeMonthly(plan) * 12 / 365.25 * daily.length
      + cardPaidReservedIn(events, start, end, walkStart);
    totals.variable = Math.max(0, residual - totals.reserved);
    totals.income = totals.confirmedIncome + totals.estimatedIncome;
    const ending = daily[daily.length - 1].balance;
    if (full.reserveFunding) totals.reserveFunding = events.reduce((sum, event) => sum + reserveFundedAmount(event), 0);
    return Object.assign({}, full, {
      start, end, daily, weeks, events, totals, min, ending,
      shortfall: additionalCashRequiredFromWalkMin(min.balance),
      additionalCashRequired: additionalCashRequiredFromWalkMin(min.balance),
      breachesBuffer: below(min.balance, buffer),
      // Lead ruling on #1358 (B2): withheld under an estimated card coverage too.
      endingSurplus: full.cardPurchaseCoverage?.status === 'unavailable' || cardCoverageTrust(full.cardPurchaseCoverage) === 'estimated'
        ? null : ending - simulationCashFloor(full),
      extraDebtCapacity: full.cardPurchaseCoverage?.status === 'unavailable' || cardCoverageTrust(full.cardPurchaseCoverage) === 'estimated'
        ? null : Math.max(0, ending - simulationCashFloor(full)),
      knowledge: {
        start: full.start, end: full.end, days: full.daily.length,
        min: full.min, ending: full.ending, events: full.events, totals: full.totals,
      },
    });
  }

  // Per-week event totals with the same classification simulate()'s walk
  // applies day by day: non-cash and card-paid rows are not cash totals,
  // and a row held outside the joint pool stays schedule-only.
  function weekEventTotals(events) {
    const t = { confirmedIncome: 0, estimatedIncome: 0, injections: 0, obligations: 0, bills: 0,
      noncash: 0, commitments: 0, reservePlanning: 0, extra: 0 };
    for (const e of events || []) {
      if (e.kind === 'noncash') { t.noncash += -e.amount; continue; }
      if (e.cardPaid || e.jointCash === false) continue;
      if (e.kind === 'income') {
        if (e.confidence === 'confirmed') t.confirmedIncome += e.amount;
        else t.estimatedIncome += e.amount;
      } else if (e.kind === 'injection') t.injections += e.amount;
      else if (e.kind === 'obligation') t.obligations += -e.amount;
      else if (e.kind === 'bill') t.bills += -e.amount;
      else if (e.kind === 'commitment') t.commitments += -e.amount;
      else if (e.kind === 'reserve' && e.planningLump === true) t.reservePlanning += -e.amount;
      else if (e.kind === 'extra' || e.kind === 'planned-debt') t.extra += -e.amount;
    }
    return t;
  }

  function sliceSimulation(full, asOf, viewDays, plan, opts, walk) {
    const variableByDate = walk && walk.variableByDate;
    const lowSeedByStart = walk && walk.lowSeedByStart;
    if (!full || !full.daily || !full.daily.length) return full;
    const viewStart = (opts && opts.viewStart && opts.viewStart > asOf) ? opts.viewStart : asOf;
    if (viewStart > asOf) return sliceSimulationFrom(full, asOf, viewStart, viewDays, plan, opts);
    if (viewDays == null || viewDays >= full.daily.length) return full;
    const end = addDays(asOf, viewDays - 1);
    const daily = full.daily.slice(0, viewDays);
    const events = (full.events || []).filter(e => e.date <= end);
    const weeks = (full.weeks || []).filter(w => w.start <= end).map(w => {
      const copy = Object.assign({}, w);
      if (full.reserveFunding) copy.reserveFunding = events.filter(event => event.date >= copy.start && event.date <= end)
        .reduce((sum, event) => sum + reserveFundedAmount(event), 0);
      if (copy.end > end) {
        const closingRow = daily[daily.length - 1];
        copy.end = end;
        // C7: the clipped week keeps only events applied inside the view,
        // and only the household allowance walked on its retained days.
        // Without this a 5-day view summed the whole 7-day week.
        copy.events = (w.events || []).filter(e => cashWalkDate(e, asOf) <= end);
        Object.assign(copy, weekEventTotals(copy.events));
        if (variableByDate instanceof Map) {
          copy.variable = daily.filter(d => d.date >= copy.start && d.date <= end)
            .reduce((s, d) => s + (variableByDate.get(d.date) || 0), 0);
        }
        copy.closing = closingRow ? closingRow.balance : copy.closing;
        // Same retained-day identity as sliceSimulationFrom: a midweek
        // 1-day/month/payday/custom cut must not keep a full 7-day reserve.
        const weekDays = daily.filter(d => d.date >= copy.start && d.date <= copy.end);
        copy.reserved = currentRegimeMonthly(plan) * 12 / 365.25 * weekDays.length
          + cardPaidReservedIn(copy.events, copy.start, copy.end, asOf);
        // The low and its flags cover only the retained days too, from the
        // same seed simulate() used, so a balance after the view end never
        // makes the clipped week read negative or below buffer.
        if (lowSeedByStart instanceof Map && lowSeedByStart.has(copy.start)) {
          const low = Math.min(lowSeedByStart.get(copy.start), ...weekDays.map(d => d.balance));
          copy.low = low;
          copy.belowBuffer = below(low, full.buffer);
          copy.negative = below(low, 0);
        }
      }
      return copy;
    });
    const measureFrom = (opts && opts.measureFrom) || asOf;
    let min = { date: measureFrom, balance: Infinity };
    for (const p of daily) {
      if (p.date >= measureFrom && p.balance < min.balance) min = { date: p.date, balance: p.balance };
    }
    if (min.balance === Infinity) min = { date: asOf, balance: postedHouseholdChequingCash(plan) };
    const buffer = full.buffer;
    const totals = {
      confirmedIncome: weeks.reduce((s, w) => s + w.confirmedIncome, 0),
      estimatedIncome: weeks.reduce((s, w) => s + w.estimatedIncome, 0),
      injections: weeks.reduce((s, w) => s + w.injections, 0),
      obligations: weeks.reduce((s, w) => s + w.obligations, 0),
      bills: weeks.reduce((s, w) => s + w.bills, 0),
      noncash: weeks.reduce((s, w) => s + w.noncash, 0),
      commitments: weeks.reduce((s, w) => s + w.commitments, 0),
      reservePlanning: weeks.reduce((s, w) => s + (w.reservePlanning || 0), 0),
      variable: weeks.reduce((s, w) => s + w.variable, 0),
      reserved: weeks.reduce((s, w) => s + (w.reserved || 0), 0),
      extra: weeks.reduce((s, w) => s + w.extra, 0),
    };
    totals.income = totals.confirmedIncome + totals.estimatedIncome;
    const ending = daily.length ? daily[daily.length - 1].balance : postedHouseholdChequingCash(plan);
    if (full.reserveFunding) totals.reserveFunding = events.reduce((sum, event) => sum + reserveFundedAmount(event), 0);
    const delta = daily.map((p, i) => p.balance - (i ? daily[i - 1].balance : postedHouseholdChequingCash(plan)));
    const suffixMin = new Array(viewDays).fill(Infinity);
    for (let i = viewDays - 1; i >= 0; i--) {
      const later = i + 1 < viewDays ? Math.min(0, suffixMin[i + 1]) : 0;
      suffixMin[i] = delta[i] + later;
    }
    weeks.forEach((w, i) => {
      const next = (i + 1) * 7;
      w.requiredClosing = next < viewDays ? simulationCashFloor(full) - Math.min(0, suffixMin[next]) : simulationCashFloor(full);
    });
    return Object.assign({}, full, {
      start: asOf, end, daily, weeks, events, totals, min, ending,
      shortfall: additionalCashRequiredFromWalkMin(min.balance),
      additionalCashRequired: additionalCashRequiredFromWalkMin(min.balance),
      breachesBuffer: below(min.balance, buffer),
      // Lead ruling on #1358 (B2): withheld under an estimated card coverage too.
      endingSurplus: full.cardPurchaseCoverage?.status === 'unavailable' || cardCoverageTrust(full.cardPurchaseCoverage) === 'estimated'
        ? null : ending - simulationCashFloor(full),
      extraDebtCapacity: full.cardPurchaseCoverage?.status === 'unavailable' || cardCoverageTrust(full.cardPurchaseCoverage) === 'estimated'
        ? null : Math.max(0, ending - simulationCashFloor(full)),
      knowledge: {
        start: full.start, end: full.end, days: full.daily.length,
        min: full.min, ending: full.ending, events: full.events, totals: full.totals,
      },
    });
  }

  // Household obligation and paying account are separate facts (B91 D4/D5).
  // A bill is a household obligation unless it is explicitly marked false.
  // Paying-account metadata never flips that by itself.
  function billIsHouseholdObligation(bill) {
    return !!(bill && bill.householdObligation !== false);
  }

  // Carrier adapters read the shared scheduled input authority; they do not
  // define a second date contract for individual consumers.
  function billNeedsDate(bill) {
    return !!bill && scheduledInputState(bill, 'bill').dateUnknown;
  }

  function billUndatedEarliest(bill) {
    return scheduledInputState(bill, 'bill').from;
  }

  // Optional, owner-authorized Bills funding for a held-elsewhere payment
  // route. The bill remains the only amount/date authority. This declares a
  // planned cash requirement, not a transfer instruction or paid occurrence.
  // Absent-field behavior is unchanged; contradictory contracts fail loudly.
  function billFundingAccount(bill, plan) {
    if (!bill || !Object.prototype.hasOwnProperty.call(bill, 'fundingAccount')) return null;
    const cash = plan && plan.startingCash || {};
    const source = (cash.breakdown || []).filter(r => r && r.id === bill.fundingAccount);
    const held = (cash.heldElsewhere || []).filter(r => r && r.id === bill.payingAccount);
    if (bill.fundingAccount !== BILLS_ACCOUNT_ID || source.length !== 1
        || (cash.heldElsewhere || []).some(r => r && r.id === bill.fundingAccount)
        || held.length !== 1 || !bill.payingAccount
        || (cash.breakdown || []).some(r => r && r.id === bill.payingAccount)
        || billPaysFromKnownDebt(bill, plan) || !billIsHouseholdObligation(bill)
        || bill.jointCash !== false || bill.cardPaid === true || bill.nonCash === true) {
      throw new Error('Invalid bill fundingAccount contract: ' + (bill.id || 'unnamed bill'));
    }
    return bill.fundingAccount;
  }

  function billCashPayingAccount(bill, plan) {
    return billFundingAccount(bill, plan) || bill && bill.payingAccount || null;
  }

  // Joint-cash deduction is a separate fact from household obligation.
  // Held-elsewhere payers sit outside the joint pool. A card-paid dated
  // bill — payingAccount is a known obligation debtId, or explicit
  // jointCash: false that is not held-elsewhere — also does not deduct
  // chequing. No payingAccount, a breakdown payer, or an unknown/typo id
  // fail closed and still deduct. That does not invent an account
  // registry or treat held-elsewhere cash as spendable.
  function billIsHeldElsewhere(bill, plan) {
    if (!bill || !bill.payingAccount) return false;
    const cash = (plan && plan.startingCash) || {};
    return (cash.heldElsewhere || []).some(r => r && r.id === bill.payingAccount);
  }
  function billPaysFromKnownDebt(bill, plan) {
    if (!bill || !bill.payingAccount) return false;
    return ((plan && plan.obligations) || []).some(o => o && o.debtId === bill.payingAccount);
  }
  function isCardPaidBill(bill, plan) {
    if (billFundingAccount(bill, plan)) return false;
    if (!bill || !billIsHouseholdObligation(bill)) return false;
    if (billIsHeldElsewhere(bill, plan)) return false;
    if (bill.jointCash === false) return true;
    return billPaysFromKnownDebt(bill, plan);
  }
  // The payday-waterfall exclusion for a plan bill, by the same authorities
  // calendarBillSections applies to its events (jointCash false and not
  // card-paid): a bill off joint cash that no card pays (held elsewhere, or
  // not a household obligation). A card-paid bill stays on the waterfall
  // however it is written (jointCash:false alone, cardPaid:true, or a debt
  // payingAccount). Raw jointCash/cardPaid flags are never read for this.
  function billOffPaydayWaterfall(bill, plan) {
    return billAffectsJointCash(bill, plan) === false && !isCardPaidBill(bill, plan);
  }
  function billAffectsJointCash(bill, plan) {
    if (billFundingAccount(bill, plan)) return true;
    if (!billIsHouseholdObligation(bill)) return false;
    if (isCardPaidBill(bill, plan)) return false;
    if (!bill.payingAccount) return true;
    const cash = (plan && plan.startingCash) || {};
    if ((cash.breakdown || []).some(r => r.id === bill.payingAccount)) return true;
    if ((cash.heldElsewhere || []).some(r => r.id === bill.payingAccount)) return false;
    return true;
  }
  function cardPaidReservedIn(events, start, end, walkStart) {
    return (events || []).reduce((sum, e) => {
      if (!e || !e.cardPaid) return sum;
      const apply = cashWalkDate(e, walkStart || e.date);
      if (start && apply < start) return sum;
      if (end && apply > end) return sum;
      const amt = -Number(e.amount);
      return sum + (isFinite(amt) ? amt : 0);
    }, 0);
  }

  // A trusted posting can settle an exact historical once outflow, including
  // one in a closed period. Forecast and the live overlay use this predicate
  // for evidence eligibility. The walk separately limits scheduled deductions
  // to the operating pay period.
  function carriedOnceJointCashOutflow(plan, id, date, start) {
    if (!plan || !id || !date || !start || date >= start) return false;
    // Finding 2 (Gemini hunt 4): representedKeySet passes the date already
    // moved to the statement's due date; the provider settlement lookup and
    // the live overlay pass the row's original date. Either names this one
    // occurrence; its identity stays the original date.
    const obligation = (plan.obligations || []).find(item => item && item.id === id
      && item.frequency === 'once' && item.date
      && (item.date === date || statementOccurrenceDate(plan, item.id, item.date) === date)
      && item.nonCash !== true
      && (obligationHasAmountSchedule(item) || obligationRegularAmountUnknown(item) || obligationMayBePositive(item)));
    if (obligation) return true;
    const bill = (plan.bills || []).find(item => {
      if (!item || item.id !== id || item.frequency !== 'once' || item.date !== date
          || billNeedsDate(item)) return false;
      const amount = billOccurrenceCashAmount(item, date);
      return amount == null || amount > 0;
    });
    return !!(bill && billAffectsJointCash(bill, plan));
  }

  // Early settlement of a still-upcoming joint-cash obligation or bill.
  // The scheduled date is after this Forecast start, and identity has
  // already named that exact occurrence. Commitments stay on settledOn.
  // A capitalising obligation
  // (nonCash interest) is not itself prepaid; its encoded cash minimum
  // shares that same id and is a joint-cash occurrence on cashDay /
  // cashFirstDue. The non-cash capitalise date is not this path.
  // Early income uses prepaidIncomeOccurrence below, not this helper.
  function prepaidJointCashOutflow(plan, id, date, start) {
    date = statementOccurrenceDate(plan, id, date);
    if (!plan || !id || !date || !start || date <= start) return false;
    const obligation = (plan.obligations || []).find(item => item && item.id === id
      && item.nonCash !== true && obligationMayBePositive(item));
    if (obligation) {
      return obligationOccurrences(obligation, date, date)
        .some(occ => occ.date === date && obligationOccurrencePositive(obligation, occ));
    }
    const capitalising = (plan.obligations || []).find(item => item && item.id === id
      && item.nonCash === true && capitalisingCashLegMayBePositive(item));
    if (capitalising) {
      return capitalisingCashMinimumOccurrences(capitalising, date, date)
        .some(occ => occ && occ.date === date);
    }
    const bill = (plan.bills || []).find(item => item && item.id === id
      && (billPricedPerOccurrence(item)
        ? billOccurrenceAmount(item, date).amount > 0
        : Number(item.amount) > 0));
    if (!bill || !billAffectsJointCash(bill, plan) || billNeedsDate(bill)) return false;
    return outflowDates(bill, date, date).some(d => d === date);
  }

  // H2-6 (Grok Bot's answer, Plan #6, relayed by the lead 2026-11-23): an early card posting of a card-paid bill settles
  // that bill's next scheduled occurrence only when every condition holds. Nothing is matched here: the ledger's own
  // link (currentPeriodActuals.representedActuals) names the occurrence and its posting.
  //   1. The tied row is posted (not pending) on the bill's own card, and the ledger already ties it to this occurrence.
  //      Posted means the native posting evidence, as #1578's finals read it: pending false and
  //      savingsPostingEvidence 'posted'.
  //   2. One posting settles one occurrence: its transaction is tied to no other occurrence. A refund or reversal
  //      un-settles it when the ledger removes or changes that tie; Atlas never infers a refund of this charge from an
  //      amount (ChatGPT review 7094928044; the ledger names no refund-to-charge link).
  //   3. Only the card charge settles it: a card-payment transfer from chequing is not a row on the bill's card, so it
  //      never does.
  //   4. Exact means the occurrence's identity: the tie names this bill and this occurrence date. A key at any other
  //      date matches no scheduled occurrence, so a nearby date settles nothing.
  // It settles the occurrence (Paid, nothing remaining) only; the Stack "confirmed paid" check is unchanged.
  function prepaidCardPaidBill(plan, id, date, start, opts) {
    if (!plan || !id || !date || !start || date <= start) return false;
    const bill = (plan.bills || []).find(item => item && item.id === id && Number(item.amount) > 0);
    if (!bill || !isCardPaidBill(bill, plan) || billNeedsDate(bill)) return false;
    const packet = currentPeriodActualsPacket(opts);
    const ties = (packet && Array.isArray(packet.representedActuals) ? packet.representedActuals : [])
      .filter(row => row && row.id === id && row.date === date);
    // Only the provider's own matched occurrence (the observer's closed occurrenceLink label) is the ledger's tie;
    // an Atlas payee or early-date inference shares the row shape and never settles it (ChatGPT 7095651061).
    if (ties.length !== 1 || ties[0].occurrenceLink !== 'provider-matched' || ties[0].transactionId == null
      || Array.isArray(ties[0].transactionIds)) return false;
    const txId = String(ties[0].transactionId);
    const transactions = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
    const rows = transactions.filter(tx => tx && tx.id != null && String(tx.id) === txId);
    if (rows.length !== 1) return false;
    const tx = rows[0];
    const account = tx.atlasAccountId || tx.accountId || tx.account;
    if (tx.pending !== false || tx.savingsPostingEvidence !== 'posted' || !isRevolvingCardAccount(tx)
      || !account || String(account) !== String(bill.payingAccount)) return false;
    const cents = savingsCents(Number(tx.amount), true);
    if (cents == null || cents <= 0 || !savingsDate(tx.date) || tx.date > start) return false;
    const elsewhere = (packet.representedActuals || []).filter(row => row && (String(row.transactionId) === txId
      || (Array.isArray(row.transactionIds) && row.transactionIds.map(String).includes(txId))));
    return elsewhere.length === 1;
  }

  // Early receipt of a still-upcoming scheduled income occurrence: the
  // income mirror of prepaidJointCashOutflow. The scheduled date is after
  // this Forecast start and settlement evidence (an identity-linked
  // posting, or the unique child-benefit pairing) has already named that
  // exact occurrence, so its cash is inside the opening observation and the
  // walk must not add it a second time. Only an exact scheduled occurrence
  // of a declared income stream qualifies; a similar date or amount does not.
  function prepaidIncomeOccurrence(plan, id, date, start) {
    if (!plan || !id || !date || !start || date <= start) return false;
    const stream = (plan.income || []).find(item => item && item.id === id);
    if (!stream) return false;
    return occurrences(stream, date, date).some(d => d === date);
  }

  function isJointCashOutflow(event) {
    return !!(event && (event.amount < 0 || event.minimumAmount > 0) && event.kind !== 'noncash'
      && event.jointCash !== false);
  }
  // Past unresolved joint-cash outflows still bind the walk. The scheduled
  // date stays on the event; only application lands on this opening. simulate
  // and projectDebts share this helper so cash out and debt down stay coupled.
  // Absorption still keys the original scheduled date. That is not a second
  // calendar and not a rewritten due date.
  function cashWalkDate(event, start) {
    if (event && start && event.date < start && isJointCashOutflow(event)) return start;
    // Recurring card-paid reserved gravity uses the same priorAsOf carry
    // boundary as joint-cash. The carry helper tags those events so a
    // once card-paid row that already stays on expandEvents via
    // onceOutflowDates keeps its existing application rule.
    if (event && start && event.date < start && event.cardPaid === true
      && event.carriedUnresolved === true) return start;
    return event && event.date;
  }

  // Find unresolved outflows between the previous cash observation and
  // this opening. A bill or minimum stays eligible only in its own pay
  // period. Commitments still require their own settlement evidence at
  // this opening, even when the previous observation was before payday.
  // Nested expansion starts before opening.asOf, so it cannot re-enter.
  function carriedUnresolvedJointCashOutflows(plan, start, opts, already, trace, periodStart) {
    const opening = plan && plan.opening;
    if (!opening || opening.asOf !== start || !opening.priorAsOf) return [];
    const prior = opening.priorAsOf;
    if (prior >= start) return [];
    // Opening date: the window includes the opening date itself. An
    // occurrence dated exactly on it is not proven paid by the dated opening
    // cash (a bill row on that date reads "To confirm"), so it counts once
    // here unless a posting that pays it is named represented.
    const from = prior;
    const to = addDays(start, -1);
    if (!from || from > to) return [];
    const represented = representedKeySet(plan, opts, start);
    const observed = represented.size ? representedActualMap(opts) : null;
    const innerTrace = trace ? {} : null;
    const inner = expandEventsInternal(plan, from, to, opts, innerTrace);
    const extra = [];
    const selected = trace ? new Map() : null;
    for (const event of inner) {
      const cardPaidReserved = event && event.cardPaid === true
        && event.amount < 0 && event.kind !== 'noncash';
      if (!isJointCashOutflow(event) && !cardPaidReserved) continue;
      // Commitments and dated reserves have their own funding rules. Only
      // scheduled bills and debt payments stop at the payday boundary.
      if (periodStart && event.date < periodStart && (event.kind === 'bill' || event.kind === 'obligation')) continue;
      if (event.date < from || event.date > to) continue;
      if (event.kind === 'commitment') {
        const row = (plan.commitments || []).find(c => c && c.id === event.id);
        if (row && commitmentSettledBy(row, start)) continue;
      }
      const key = event.id + '@' + event.date;
      if (already && already.has(key)) continue;
      if (represented.has(key)) {
        // D2: only the remainder of a fixed bill paid in part is still owed.
        const remainder = partlyPaidRemainderEvent(event, observed);
        if (remainder) { extra.push(remainder); if (selected) selected.set(event, remainder); }
        continue;
      }
      const carried = cardPaidReserved
        ? Object.assign({}, event, { carriedUnresolved: true })
        : event;
      extra.push(carried);
      if (selected) selected.set(event, carried);
    }
    if (trace) trace.items = (innerTrace.items || []).flatMap(item => {
      if (!item.omittedRepayment) return selected.has(item) ? [selected.get(item)] : [];
      const key = item.id + '@' + item.date;
      return item.date >= from && (!periodStart || item.date >= periodStart) && item.date <= to && !represented.has(key)
        && !(already && already.has(key)) && !trace.already.has(key) ? [item] : [];
    });
    return extra;
  }

  const INCOME_OVERRIDE_INVALID_REASON = 'An income override is not a real number, so this income is unknown.';
  // #723: the one reader of a household income override.
  function incomeOverrideState(opts, id) {
    const value = opts && opts.incomeOverrides && opts.incomeOverrides[id];
    if (value == null) return { present: false, invalid: false, value: null };
    return typeof value === 'number' && Number.isFinite(value)
      ? { present: true, invalid: false, value }
      : { present: true, invalid: true, value: null };
  }

  function streamAmount(stream, opts, plan) {
    if (!stream || typeof stream !== 'object') return null;
    if (declaresOneOffSupersede(stream)
        && (!oneOffSupersedeShapeKey(stream) || (plan && oneOffSupersedeRefused(plan, stream)))) return null;
    // #723 overrides stay strictly numeric. Parse the selected scheduled
    // amount once before any scaling or addition (#2480).
    const override = incomeOverrideState(opts, stream.id);
    if (override.invalid) return null;
    const monthly = override.value ?? stream.scenarioMonthly?.[opts?.scenario || 'expected'];
    if (monthly == null) return scheduledAmountValue(stream.amount);
    const amount = scheduledAmountValue(monthly);
    if (amount == null || stream.frequency !== 'biweekly') return amount;
    const per = amount * 12 / 26;
    return Number.isFinite(per) ? per : null;
  }

  // Utility-account credit on a recurring bill. This is not chequing
  // income and not a second planner: it only reduces the cash outflow
  // of the first cadence occurrence (`firstDue`). Later occurrences
  // keep the scheduled equal-payment amount.
  function billUtilityAccountCreditAmount(bill) {
    const raw = bill && bill.utilityAccountCredit;
    if (raw == null) return 0;
    const n = typeof raw === 'number' ? Number(raw)
      : raw && typeof raw === 'object' ? Number(raw.amount) : NaN;
    if (!isFinite(n) || n <= 0) return 0;
    return roundCent(n);
  }
  // ATLAS-075: bounded promotional pricing with automatic restoration.
  // bill.amount stays the REGULAR price. An optional bill.amountSchedule is
  // 1..24 terms { from, until, amount, confidence? }: `from` INCLUSIVE,
  // `until` EXCLUSIVE (the first date the regular price applies again).
  // The ACTUAL occurrence date selects the term; asOf never does. Gaps and
  // dates on/after `until` take the regular price with no data edit.
  // Invalid schedules (shape, keys, dates, from >= until, overlap, bad
  // confidence) fail closed: every occurrence is unknown, never the regular
  // fallback. A term may only lower confidence ('estimated'); it never
  // promotes it. Undated (needsDate) bills ignore schedules. Unscheduled
  // bills take exactly the incumbent path.
  const AMOUNT_SCHEDULE_MAX_TERMS = 24;
  const AMOUNT_SCHEDULE_TERM_KEYS = ['from', 'until', 'amount', 'confidence'];
  function billHasAmountSchedule(bill) {
    return !!(bill && bill.amountSchedule !== undefined && !billNeedsDate(bill));
  }
  function amountScheduleDay(value) {
    return typeof value === 'string' && ISO_CALENDAR_DATE.test(value) && savingsDate(value);
  }
  // #1583 (desk ruling (b)): a provider price cutover, set only on the served plan from a reviewed Lunch Money item that
  // is linked from a date (scripts/provider-observe.js applyRecurringAmount). `bill.amount` is the item's price, which
  // applies from `from` on; `amountBefore` is the plan's own price for an occurrence before `from`. It is separate from the
  // owner's authored amountSchedule, which keeps precedence: a bill with one ignores the cutover. A malformed cutover
  // fails closed (every occurrence unknown). It never changes confidence: each occurrence keeps the bill's own tag.
  const PRICE_CUTOVER_KEYS = ['from', 'amountBefore'];
  function billPriceCutover(bill) {
    if (!bill || bill.providerPriceCutover === undefined || bill.amountSchedule !== undefined || billNeedsDate(bill)) return null;
    const cut = bill.providerPriceCutover;
    if (!cut || typeof cut !== 'object' || Array.isArray(cut) || Object.getPrototypeOf(cut) !== Object.prototype
        || !Object.keys(cut).every(key => PRICE_CUTOVER_KEYS.includes(key)) || !Object.hasOwn(cut, 'amountBefore')
        || !amountScheduleDay(cut.from)) return { invalid: true };
    return { from: cut.from, amountBefore: cut.amountBefore };
  }
  // A bill priced per occurrence: an owner amountSchedule (ATLAS-075) or a provider price cutover.
  function billPricedPerOccurrence(bill) {
    return billHasAmountSchedule(bill) || !!billPriceCutover(bill);
  }
  // Whether the occurrence pricing itself is well formed (a malformed one leaves every occurrence unknown).
  function billOccurrencePricingValid(bill) {
    if (billHasAmountSchedule(bill)) return !!billAmountScheduleTerms(bill);
    const cut = billPriceCutover(bill);
    return !cut || !cut.invalid;
  }
  // The ONE interval validator (desk ruling on dated obligation amounts):
  // bills and obligations share shape, key allow-list, real calendar dates,
  // inclusive `from` / exclusive `until`, the size bound, sort and the
  // non-overlap rule. Null means invalid; callers fail closed.
  // `valueKey` names the one required value key of a term: 'amount' for
  // bills and obligations (the default), 'principalShare' for a debt's
  // dated principal-share terms. The interval rules are identical.
  function amountScheduleTermsFrom(raw, allowedKeys, valueKey) {
    const requiredKey = valueKey === undefined ? 'amount' : valueKey;
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > AMOUNT_SCHEDULE_MAX_TERMS) return null;
    const terms = [];
    for (const term of raw) {
      if (!term || typeof term !== 'object' || Array.isArray(term)
          || Object.getPrototypeOf(term) !== Object.prototype) return null;
      if (!Object.keys(term).every(key => allowedKeys.includes(key))) return null;
      if (!Object.hasOwn(term, requiredKey)) return null;
      if (!amountScheduleDay(term.from) || !amountScheduleDay(term.until) || !(term.from < term.until)) return null;
      if (Object.hasOwn(term, 'confidence')
          && term.confidence !== 'confirmed' && term.confidence !== 'estimated') return null;
      terms.push(term);
    }
    const sorted = terms.slice().sort((a, b) => a.from < b.from ? -1 : a.from > b.from ? 1 : 0);
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].from < sorted[i - 1].until) return null;
    }
    return sorted;
  }
  function billAmountScheduleTerms(bill) {
    return amountScheduleTermsFrom(bill && bill.amountSchedule, AMOUNT_SCHEDULE_TERM_KEYS);
  }
  // Dated obligation amounts: plan.obligations[].amountSchedule reuses the
  // bill interval contract above (same validator and selector rule). The
  // row's `amount` / `cashPayment` stay the REGULAR values that apply outside
  // every term. A term is { from, until, amount, cashPayment?, confidence? }:
  // `amount` is the occurrence amount (the capitalised interest on a nonCash
  // row); `cashPayment` is the cash minimum of a capitalising row's cycle.
  // The ORIGINAL scheduled date selects the term (never asOf, never a
  // statement-moved due date). Fail closed, never the regular fallback, when
  // the schedule is malformed, on a `once` row, or combined with
  // `fixedInterestMinimum` (that combination is not yet defined).
  const OBLIGATION_AMOUNT_SCHEDULE_TERM_KEYS = ['from', 'until', 'amount', 'cashPayment', 'confidence'];
  function obligationHasAmountSchedule(o) {
    return !!(o && o.amountSchedule !== undefined);
  }
  function obligationAmountScheduleTerms(o) {
    if (!obligationHasAmountSchedule(o) || o.frequency === 'once' || o.fixedInterestMinimum != null) return null;
    return amountScheduleTermsFrom(o.amountSchedule, OBLIGATION_AMOUNT_SCHEDULE_TERM_KEYS);
  }
  // { invalid } | { term } | { regular } for one ORIGINAL scheduled date.
  function obligationAmountScheduleSelect(o, scheduledDate) {
    if (!obligationHasAmountSchedule(o)) return { regular: true };
    const terms = obligationAmountScheduleTerms(o);
    if (!terms) return { invalid: true };
    const day = String(scheduledDate || '');
    const term = day ? terms.find(t => t.from <= day && day < t.until) : null;
    return term ? { term } : { regular: true };
  }
  // A term value is a known amount only as a finite number of at least zero;
  // anything else (null, a string, a negative) is unknown, never zero.
  // Strict cents contract (the same one the operating scan uses): a known
  // amount is a finite number of at least zero in whole cents. A sub-cent,
  // a string or a negative is unknown, never silently zero or rounded.
  function obligationTermValue(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && savingsCents(value) != null ? value : null;
  }
  // Dated principal share (the ONE home for dated principal-share terms).
  // An `interestByEvent` debt's payment is part interest, part principal;
  // debt.principalShare is the REGULAR split. debt.principalShareSchedule is
  // 1..24 terms { from, until, principalShare, confidence? } validated by the
  // shared interval validator above (from inclusive, until exclusive, real
  // dates, non-overlap, size bound). The PAYMENT EVENT's date selects the
  // term: for a blended amortising payment the lender sets the split per
  // payment, so the date of payment chooses the term (desk ruling: only
  // where the lender contract says so; a schedule is authored only then).
  // Outside every term the regular share applies. Fail closed: a malformed
  // schedule, a term share that is not a finite number in [0, 1], or a
  // schedule on a debt that is not interestByEvent makes that payment's
  // split UNKNOWN, never the regular share. No share is ever inferred from
  // `rate`. An 'estimated' term lowers trust; it never promotes.
  const PRINCIPAL_SHARE_SCHEDULE_TERM_KEYS = ['from', 'until', 'principalShare', 'confidence'];
  // { share, estimated } | { unknown: true }. share null = no split (the
  // whole payment is principal), exactly the incumbent unscheduled rule.
  // Payment dates of obligation `o` from the first one whose dated split is
  // unknown. Empty unless the debt it pays (in opts.debts) authors a
  // principalShareSchedule, so unscheduled households are untouched.
  // Payment dates of obligation `o` whose absorbed amount the debt walk
  // published as UNKNOWN (an explicit null in opts.obligationAbsorbed, from a
  // dated principal split that failed closed). This reads the walk's own
  // qualified result, so a debt the walk proves paid off (a known zero) is
  // never withheld, and a household with no schedule has no null caps.
  function principalShareUnknownPaymentDates(o, start, end, periodStart, opts) {
    const caps = opts && opts.obligationAbsorbed;
    if (!caps || !o || o.nonCash || !o.debtId) return [];
    return obligationOccurrences(o, start, end, periodStart).map(occ => occ.date)
      .filter(date => date && Object.prototype.hasOwnProperty.call(caps, date + ':' + o.id) && caps[date + ':' + o.id] === null);
  }
  function debtPrincipalShareFor(debt, date) {
    const regular = debt ? debt.principalShare : undefined;
    const regularShare = regular != null ? regular : null;
    if (!debt || debt.principalShareSchedule === undefined) return { share: regularShare, estimated: false };
    if (!debt.interestByEvent) return { unknown: true };
    const terms = amountScheduleTermsFrom(debt.principalShareSchedule,
      PRINCIPAL_SHARE_SCHEDULE_TERM_KEYS, 'principalShare');
    if (!terms) return { unknown: true };
    const day = String(date || '');
    if (!ISO_CALENDAR_DATE.test(day)) return { unknown: true };
    const term = terms.find(t => t.from <= day && day < t.until);
    if (!term) {
      // An authored schedule never falls back to an invalid regular share:
      // outside every term the regular split must itself be null (no split)
      // or a finite number in [0, 1]. Unscheduled rows keep the incumbent rule.
      if (regularShare != null && (typeof regularShare !== 'number' || !Number.isFinite(regularShare)
          || regularShare < 0 || regularShare > 1)) return { unknown: true };
      return { share: regularShare, estimated: false };
    }
    const share = term.principalShare;
    if (typeof share !== 'number' || !Number.isFinite(share) || share < 0 || share > 1) return { unknown: true };
    return { share, estimated: term.confidence === 'estimated' };
  }
  // The base (pre-statement) amount and confidence of one occurrence. With no
  // schedule this is exactly the row's regular amount and confidence.
  function obligationScheduledBase(o, scheduledDate) {
    const sel = obligationAmountScheduleSelect(o, scheduledDate);
    if (sel.invalid) return { invalid: true, amount: null, confidence: o.confidence };
    if (sel.term) return { term: sel.term, amount: obligationTermValue(sel.term.amount),
      confidence: sel.term.confidence === 'estimated' ? 'estimated' : o.confidence };
    return { amount: o.amount, confidence: o.confidence };
  }
  // The cash minimum of a capitalising row for one cash date. The CYCLE the
  // cash pays selects the term: the latest capitalise occurrence of the row's
  // own schedule on or before the cash date. Term cashPayment wins (explicit
  // 0 is no payment); omitted takes the documented default, the row's regular
  // cashPayment. { amount } known, { amount: null } unknown, { invalid } when
  // the schedule is malformed or the cycle cannot be resolved.
  function capitalisingCashLegAmount(o, cashDate) {
    const regular = Number(o && o.cashPayment) || 0;
    if (!obligationHasAmountSchedule(o)) return { amount: regular };
    if (!obligationAmountScheduleTerms(o)) return { invalid: true };
    const cycles = outflowDates(o, addDays(cashDate, -400), cashDate);
    const cycle = cycles.length ? cycles[cycles.length - 1] : null;
    if (!cycle) return { invalid: true };
    const sel = obligationAmountScheduleSelect(o, cycle);
    if (sel.invalid) return { invalid: true };
    if (sel.term && Object.hasOwn(sel.term, 'cashPayment')) {
      return { amount: obligationTermValue(sel.term.cashPayment), cycle, term: sel.term };
    }
    return { amount: regular, cycle, ...(sel.term ? { term: sel.term } : {}) };
  }
  // Row-level presence gates. With no schedule they are exactly the incumbent
  // regular-field tests; with one, presence is decided per occurrence.
  function obligationMayBePositive(o) {
    return obligationHasAmountSchedule(o) ? true : Number(o.amount) > 0;
  }
  function obligationOccurrencePositive(o, occ) {
    if (!occ || occ.amount == null) return false;
    return obligationHasAmountSchedule(o) ? Number(occ.amount) > 0 : Number(o.amount) > 0;
  }
  function capitalisingCashLegMayBePositive(o) {
    if (!obligationHasAmountSchedule(o)) return Number(o.cashPayment) > 0;
    return Number(o.cashPayment) > EPSILON
      || (Array.isArray(o.amountSchedule) && o.amountSchedule.some(t => t && Number(t.cashPayment) > EPSILON));
  }
  // Raw-row knownness for scans that gate on the authored row as a whole.
  function obligationRegularAmountUnknown(o) {
    return scheduledAmountValue(o.amount) == null;
  }
  // The operating answer's amount-evidence scan. With no schedule: the
  // incumbent regular-amount test, unchanged. With one: a malformed schedule
  // is unavailable; otherwise only the occurrences the answer depends on,
  // those dated in [from, through] on both legs (the planned amount and a
  // capitalising row's cash minimum), are resolved, and only an unknown one
  // among them withholds. Unknown evidence outside that window cannot change
  // the answer (desk ruling: withhold only dependent outputs).
  // `unknownIds` is the walk's own unknown-amount decision for the answer
  // window (scheduledAmountState from the answer day): represented and
  // settled occurrences are already excluded there, so the scan never
  // reopens an occurrence the walk has resolved.
  function obligationAmountEvidenceUnavailable(o, unknownIds) {
    if (!obligationHasAmountSchedule(o)) return o.amount == null || savingsCents(o.amount) == null;
    if (!obligationAmountScheduleTerms(o) || !unknownIds) return true;
    return unknownIds.has(o.id || null);
  }
  // The regular per-cycle amount of a row WITHOUT a schedule: the incumbent
  // raw field, unchanged (a scheduled row uses obligationNamedCycle).
  function obligationCycleAmount(o) {
    return o.amount;
  }
  // The named cycle a dated risk speaks about: the row's latest occurrence on
  // or before `onDate` (the cycle whose charge reached that date), else the
  // first on or after `from`. Returns { amount, date, confidence }; amount is
  // null when unknown, never a substituted regular value.
  function obligationNamedCycle(o, from, onDate) {
    if (!from) return { amount: null, date: null, confidence: 'unknown' };
    const end = onDate && onDate >= from ? onDate : addDays(from, 400);
    const list = obligationOccurrences(o, from, end);
    const occ = onDate && onDate >= from ? list.filter(row => row.date <= onDate).pop() || list[0] : list[0];
    if (!occ) return { amount: null, date: null, confidence: 'unknown' };
    const amount = scheduledAmountValue(occ.amount);
    return { amount, date: occ.scheduledDate || occ.date, confidence: amount == null ? 'unknown' : occ.confidence };
  }
  // { invalid } | { term } | { regular } for one occurrence date.
  function billAmountScheduleSelect(bill, date) {
    if (!billHasAmountSchedule(bill)) {
      // The provider cutover (#1583): an occurrence before `from` takes the plan's own price.
      const cut = billPriceCutover(bill);
      if (!cut) return { regular: true };
      if (cut.invalid) return { invalid: true, cutover: true };
      const day = String(date || '');
      return day && day < cut.from ? { term: { amount: cut.amountBefore }, cutover: true } : { regular: true };
    }
    const terms = billAmountScheduleTerms(bill);
    if (!terms) return { invalid: true };
    const day = String(date || '');
    const term = day ? terms.find(t => t.from <= day && day < t.until) : null;
    return term ? { term } : { regular: true };
  }
  function billOccurrenceInTerm(bill, date) {
    const sel = billAmountScheduleSelect(bill, date);
    return !!(sel.invalid || sel.term);
  }
  // The selected (pre-credit, pre-no-pay) occurrence price.
  function billOccurrenceAmount(bill, date) {
    const confidence = bill ? bill.confidence : undefined;
    const sel = billAmountScheduleSelect(bill, date);
    if (sel.invalid) {
      return { amount: null, source: sel.cutover ? 'cutover-before' : 'schedule', confidence,
        reason: sel.cutover ? 'price-cutover-invalid' : 'amount-schedule-invalid' };
    }
    if (sel.term) {
      const v = scheduledInputState(bill, 'bill', sel.term.amount).amount;
      return {
        amount: v == null || v < 0 ? null : v,
        source: sel.cutover ? 'cutover-before' : 'schedule',
        confidence: sel.term.confidence === 'estimated' ? 'estimated' : confidence,
        reason: v == null || v < 0 ? 'scheduled-amount-unknown' : null,
      };
    }
    const v = scheduledInputState(bill, 'bill').amount;
    return { amount: v, source: 'regular', confidence,
      reason: v == null ? 'scheduled-amount-unknown' : null };
  }
  // Site-specific requirement gate for a scheduled bill: the site's own
  // knownness test runs on the selected RAW amount, so each incumbent gate
  // keeps its strictness; an invalid schedule is always unknown.
  function billOccurrenceRequirementUnknown(bill, date, known) {
    // noPaymentRequiredOn keeps precedence: a waived occurrence is a known
    // zero requirement before any term/regular selection or validity check
    // (same order as billOccurrenceCashAmount and scheduledAmountUnknowns).
    if (date && Array.isArray(bill && bill.noPaymentRequiredOn)
        && bill.noPaymentRequiredOn.includes(date)) return false;
    const sel = billAmountScheduleSelect(bill, date);
    if (sel.invalid) return true;
    if (sel.term) {
      const v = scheduledInputState(bill, 'bill', sel.term.amount).amount;
      if (v == null || v < 0) return true;
      return !known(scheduledAmountValue(sel.term.amount));
    }
    // #726: a numeric string is read as its number by the one parser
    // (scheduledAmountValue); the caller's strict number predicate then
    // sees that value, so "120.50" publishes the same as 120.5.
    return scheduledInputState(bill, 'bill').amountUnknown || !known(scheduledAmountValue(bill && bill.amount));
  }
  // Dependency-specific normalization (roster monthly / budget billMonthly):
  // unavailable when the schedule is invalid, asOf is unknown, or any
  // relevant occurrence in [start, lastIncluded] is in a term.
  function billScheduleBlocksNormalization(bill, start, lastIncluded) {
    if (!billHasAmountSchedule(bill)) return false;
    if (!billAmountScheduleTerms(bill)) return true;
    if (!start || !lastIncluded) return true;
    return outflowDates(bill, start, lastIncluded).some(date => billOccurrenceInTerm(bill, date));
  }

  function billOccurrenceCashAmount(bill, date) {
    // An owner-confirmed no-pay statement removes only its named modeled
    // occurrence. It is not a payment, bank credit or future credit application.
    if (date && Array.isArray(bill && bill.noPaymentRequiredOn)
        && bill.noPaymentRequiredOn.includes(date)) return 0;
    // ATLAS-077 (B2): the effective source is classified BEFORE any
    // coercion or utility-credit adjustment, under the same contract
    // as the named state — a boolean, array or nonfinite amount is
    // unknown (null), never Number()-coerced into a fabricated figure
    // (true -> 1, [475] -> 475, Infinity -> Infinity).
    // ATLAS-075: a scheduled bill's selected occurrence price is the source.
    const scheduled = billPricedPerOccurrence(bill)
      ? billOccurrenceAmount(bill, date).amount
      : scheduledInputState(bill, 'bill').amount;
    if (scheduled == null || scheduled <= 0) return scheduled;
    const credit = billUtilityAccountCreditAmount(bill);
    if (!(credit > 0) || !date) return scheduled;
    const first = bill.firstDue || null;
    if (!first || String(date) !== String(first)) return scheduled;
    return roundCent(Math.max(0, scheduled - credit));
  }

  function expandEvents(plan, start, end, opts) {
    return expandEventsInternal(plan, start, end, opts, null);
  }
  // Private provenance for adjustment-substituted events: an event whose
  // amount came from an incomeOccurrenceAdjust declaration that is not a
  // finite non-negative number must not gain a numeric contribution
  // through the sections layer's coercion. Identity is the exact event
  // object (never id/date, which other events can share); nothing is
  // written onto the event or the plan, and the sets are module-private.
  // Rows built from a marked event (while unpaid) are registered in the
  // second set so the sections layer can let independent reconciliation
  // replace or retire their figures, and the waterfall detector can deny
  // them coverage while they remain unresolved.
  const invalidAdjustedEvents = new WeakSet();
  const invalidAdjustedRows = new WeakSet();
  // The debt walk's amount-free trace stays private; every public caller
  // still uses the same four-argument schedule authority above.
  function expandEventsInternal(plan, start, end, opts, debtTrace) {
    // The options exactly as the caller passed them. resolveDalePayrollWalk
    // returns a new object with a new occurrence-adjustment closure on every
    // call, so only these can be recognised again by a payday search's
    // held-income holder (heldOtherIncomeKeys).
    const callerOpts = opts || {};
    opts = resolveDalePayrollWalk(callerOpts);
    const disabled = new Set(opts.disabled || []);
    const events = [];
    const periodStart = spendingCycle(plan, start)?.start;
    // Private provenance for projectDebts only. An omitted repayment has
    // no amount and never enters the public numeric event stream. Its
    // insertion position is recorded where source selection omits it.
    const omissions = debtTrace ? new Map() : null;
    const adjustIncome = typeof opts.incomeOccurrenceAdjust === 'function';
    for (const s of plan.income) {
      if (!s || typeof s !== 'object') continue; // #2042: malformed entry
      const per = streamAmount(s, opts, plan);
      if (!per && !adjustIncome) continue;
      for (const date of occurrences(s, start, end)) {
        let amount = per;
        let confidence = s.confidence;
        let invalidAdjustment = false;
        if (adjustIncome) {
          const adj = opts.incomeOccurrenceAdjust(s, date, per);
          if (adj && adj.omit) continue;
          if (adj && adj.amount != null) {
            amount = adj.amount;
            invalidAdjustment = !(typeof adj.amount === 'number'
              && Number.isFinite(adj.amount) && adj.amount >= 0);
          }
          if (adj && adj.confidence) confidence = adj.confidence;
        }
        if (!amount) continue;
        const event = { date, amount, kind: 'income', label: s.label, id: s.id, confidence };
        // #823: the declaration travels with the event so a label-based
        // payroll check on the event never claims an owner one-off.
        if (declaresOneOffSupersede(s)) event.supersedesOccurrence = s.supersedesOccurrence;
        if (invalidAdjustment) invalidAdjustedEvents.add(event);
        events.push(event);
      }
    }
    for (const extra of opts.additionalIncomeEvents || []) {
      if (!extra || extra.kind !== 'income' || !extra.date) continue;
      if (extra.date < start || extra.date > end) continue;
      const amount = Number(extra.amount);
      if (!isFinite(amount) || !amount) continue;
      events.push({
        date: extra.date,
        amount,
        kind: 'income',
        label: extra.label,
        id: extra.id,
        confidence: confidenceOrEstimated(extra.confidence),
      });
    }
    const obligationMinimumState = minimumStateForLoop(plan, start, opts);
    for (const o of plan.obligations) {
      for (const occurrence of obligationOccurrences(o, start, end, periodStart)) {
        const date = occurrence.date;
        const evidenceEvent = { id: o.id, date, scheduledDate: occurrence.scheduledDate,
          kind: 'obligation', effect: o.effect };
        const sent = minimumPaymentFor(plan, evidenceEvent, start, opts, obligationMinimumState);
        // A minimum on a card that has been paid off is not a payment anybody
        // makes — the bank does not take it, because there is nothing to take
        // it against. Capping extras but not these left the two projections
        // still disagreeing by $693.11 at a large enough entered payment, and
        // "a scheduled minimum is contractual" was the wrong reason to leave
        // it: the obligation is to a BALANCE, and the balance is gone.
        //
        // Same authority and same application point as the extra payments, so
        // there is one rule for "a payment cannot exceed the debt it pays"
        // rather than two that can drift apart.
        const cap = opts.obligationAbsorbed;
        // An explicit null cap is UNKNOWN (a dated principal split failed
        // closed upstream), never zero: the occurrence goes on the same
        // omission path as an unknown amount, and scheduledAmountState names
        // it, so only its dependent claims are withheld.
        const capUnknown = !sent && !!cap && Object.prototype.hasOwnProperty.call(cap, date + ':' + o.id)
          && cap[date + ':' + o.id] === null;
        const amount = sent ? 0 : cap ? (cap[date + ':' + o.id] || 0) : occurrence.amount;
        // The effective amount at source selection: the occurrence amount
        // after statement replacement, before coercion or caps (ATLAS-077).
        const occurrenceAmount = scheduledAmountValue(occurrence.amount);
        // A non-cash charge (HELOC interest capitalising onto the balance) is
        // shown on the calendar but never deducted from cash. Capping never
        // applies to it — it adds to a balance rather than reducing one.
        if (o.nonCash) {
          // The resolved occurrence (dated schedule term or regular amount).
          const nonCashAmount = scheduledAmountValue(occurrence.amount);
          // An unparseable amount is never emitted as a NaN event;
          // scheduledAmountState names it unknown and consumers withhold.
          if (nonCashAmount == null) continue;
          events.push({ date, amount: -nonCashAmount, kind: 'noncash',
            label: o.label, id: o.id, confidence: occurrence.confidence,
            debtId: o.debtId || null, effect: o.effect || null });
          continue;
        }
        // Same rule at the cash push: an unparseable effective amount is
        // excluded loudly via scheduledAmountState, never pushed as NaN
        // and never silently treated as a deleted row. A sent minimum
        // still records its (already moved) cash at 0 below.
        if ((occurrenceAmount == null || capUnknown) && !sent) {
          if (omissions) {
            const before = events.length;
            if (!omissions.has(before)) omissions.set(before, []);
            omissions.get(before).push({ ...evidenceEvent,
              debtId: o.debtId || null, omittedRepayment: true });
          }
          continue;
        }
        if (amount <= 0 && !sent) continue;      // nothing left for this payment to pay
        events.push({ date, amount: -amount, kind: 'obligation',
          label: o.label, id: o.id, ...occurrenceTrustFields(occurrence),
          ...(occurrence.statement ? { scheduledDate: occurrence.scheduledDate,
            occurrenceKey: o.id + '@' + occurrence.scheduledDate } : {}),
          ...(sent ? { ...(occurrenceAmount != null
              ? { minimumAmount: occurrence.amount } : {}), minimumPayment: sent } : {}),
          debtId: o.debtId || null, effect: o.effect || null,
          payingAccount: o.payingAccount || null,
          // D2 for obligations (lead ruling on #1355): set only by the derivation (Rule 17, #1832).
          // fixedPlannedAmount is the scheduled payment before the debt walk's cap,
          // so a remainder is measured against it, never against a cap that
          // already is the remainder (Codex P1 on #1369).
          ...(o.amountFixed === true && occurrenceAmount != null
            ? { amountFixed: true, fixedPlannedAmount: occurrenceAmount } : {}) });
      }
      // Capitalising interest stays noncash above. The encoded cash
      // minimum is a separate chequing obligation (Required debt), not a
      // second copy of the capitalise row and not a Forecast bill.
      for (const occ of capitalisingCashMinimumOccurrences(o, start, end)) {
        const cashCap = opts.obligationAbsorbed;
        // An explicit null cap is unknown, never zero (see the payment leg).
        if (cashCap && Object.prototype.hasOwnProperty.call(cashCap, occ.date + ':' + o.id)
          && cashCap[occ.date + ':' + o.id] === null) continue;
        const cashAmount = cashCap ? (cashCap[occ.date + ':' + o.id] || 0) : occ.amount;
        if (cashAmount <= 0) continue;
        events.push({
          date: occ.date, amount: -cashAmount, kind: 'obligation',
          label: occ.label, id: o.id, confidence: occ.confidence,
          debtId: occ.debtId || o.debtId || null, effect: 'payment',
          payingAccount: occ.payingAccount || null,
          cashMinimum: true,
        });
      }
    }
    for (const b of qualifiedBillTerms(plan.bills, start, end, disabled)) {
      // Paying account never erases household-obligation status. Only an
      // explicit householdObligation: false drops the bill from the schedule.
      // A bill that still needs a date is printed by calendarBillSections;
      // it is not given a fabricated day here.
      const fundingAccount = billFundingAccount(b, plan);
      if (!billIsHouseholdObligation(b)) continue;
      if (billNeedsDate(b)) continue;
      for (const date of outflowDates(b, start, end, periodStart)) {
        const cash = billOccurrenceCashAmount(b, date);
        // An unknown amount (null from the classifier) emits no event:
        // scheduledAmountState names it and consumers withhold.
        if (cash == null || !(cash > 0)) continue;
        const jointCash = billAffectsJointCash(b, plan);
        const cardPaid = isCardPaidBill(b, plan);
        const priced = billPricedPerOccurrence(b) ? billOccurrenceAmount(b, date) : null;
        events.push({
          date, amount: -cash, kind: 'bill', label: b.label, id: b.id,
          confidence: priced ? priced.confidence : b.confidence,
          ...billCutoverDateTrust(b, date),
          ...(priced ? { amountSource: priced.source } : {}),
          householdObligation: true,
          payingAccount: billCashPayingAccount(b, plan),
          ...(fundingAccount ? { fundingAccount, merchantPayingAccount: b.payingAccount,
            payerLabel: plannedPayerLabel(fundingAccount, b.payingAccount, plan) } : {}),
          jointCash,
          cardPaid,
          // D2: amountFixed is set only by the derivation (Rule 17, #1832: history names no bill);
          // (provider-observe derivedAmountFixedBills, applied by live-plan); never a hand mark.
          ...(b.amountFixed === true ? { amountFixed: true } : {}),
        });
      }
    }
    // Settlement relief for cash math is pinned to this walk's start: only
    // links effective on or before the walk opens relieve its events.
    const reliefIndex = savingsReliefIndex(plan, start, opts);
    for (const c of plan.commitments) {
      if (disabled.has(c.id)) continue;
      // A settled commitment keeps its history and its scheduled date.
      // It produces no future cash event only when settlement is on or
      // before this Forecast opening. A later settledOn is still unpaid
      // relative to this start. This is not a date-wide skip: a sibling
      // on the same date still fires.
      if (commitmentSettledBy(c, start)) continue;
      // Rows with no cash date stay on the plan. They are not given a
      // fabricated day and they do not become cash events. A clear
      // month-only `when` is already a cash date via commitmentCashDate.
      const cashDate = commitmentCashDate(c);
      if (!cashDate || c.amount == null) continue;
      // Optional items are residual funding, not a protected cash outflow.
      if (commitmentFlexibility(c) === 'optional') continue;
      if (cashDate >= start && cashDate <= end) {
        // An unparseable point amount is never emitted as a NaN event;
        // scheduledAmountState names it unknown and consumers withhold.
        const amount = scheduledInputState(c, 'commitment').amount;
        if (amount == null) continue;
        const judged = settlementRowRelief(reliefIndex, c, savingsCents(amount));
        // Uncertain relief emits no event: neither the original amount nor
        // zero is a known remaining, and consumers withhold on the absent
        // match. Full relief also emits no event — the commitment is NOT
        // settled (settledOn is never written); the linked payment stays
        // the single observed transaction fact and is not deducted again.
        if (judged && (judged.uncertain || !judged.remainingCents)) continue;
        if (judged) {
          events.push({ date: cashDate, amount: -judged.remainingCents / 100, kind: 'commitment', label: c.label, id: c.id, confidence: c.confidence, plannedAmount: amount, linkedPaid: judged.linkedPaidCents / 100 });
          continue;
        }
        events.push({ date: cashDate, amount: -amount, kind: 'commitment', label: c.label, id: c.id, confidence: c.confidence });
      }
    }
    // Dated reserve planning lumps (property tax). One cash outflow on the
    // household planning date. Not a plan.commitments row, not a bill, and
    // not a monthly smear of plannedAmount.
    for (const lump of datedReservePlanningCategories(plan)) {
      if (disabled.has(lump.id)) continue;
      if (lump.date < start || lump.date > end) continue;
      events.push({
        date: lump.date,
        amount: -lump.amount,
        kind: 'reserve',
        planningLump: true,
        label: lump.label,
        id: lump.id,
        confidence: lump.confidence,
      });
    }
    // Cash arriving from outside the plan — modelled gap-funding injections,
    // historically including a transfer from Amanda's account or a HELOC draw
    // covering an opening gap. This injection path is not salary income.
    // Confirmed Tennis BC salary is plan.income; a later BILLS transfer of
    // those dollars is posting proof, not a second inflow. Positive, so it
    // sorts with income and lands before the payments it is there to cover.
    // Grouped by date, so a top-up drawn from two sources is ONE cash movement.
    // Emitting them separately let the daily floor be measured half-way through
    // the transfer: at a $3,000 buffer the first $2,691.85 recorded a $2,771.69
    // floor before the $851.31 arrived, and the recommender answered $0/week
    // for a day that actually closes exactly on the buffer. The parts are kept
    // on the event because the DEBT side still needs to know which facility
    // each portion came from — one movement of cash, several origins.
    const byInjectionDate = new Map();
    for (const inj of opts.injections || []) {
      if (!(inj.amount > 0 && inj.date >= start && inj.date <= end)) continue;
      const g = byInjectionDate.get(inj.date)
        || { date: inj.date, amount: 0, parts: [], id: inj.id || 'gapFunding' };
      g.amount += inj.amount;
      g.parts.push({ amount: inj.amount, debtId: inj.debtId || null,
        label: inj.label || 'Gap funding' });
      byInjectionDate.set(inj.date, g);
    }
    for (const g of byInjectionDate.values()) {
      events.push({ date: g.date, amount: g.amount, kind: 'injection', id: g.id,
        label: g.parts.length === 1 ? g.parts[0].label
          : `Gap funding — ${g.parts.length} sources`,
        parts: g.parts,
        // Only meaningful when the whole movement came from one place; the
        // debt projection reads `parts` regardless.
        debtId: g.parts.length === 1 ? g.parts[0].debtId : null,
        confidence: 'planned' });
    }
    // Purpose-specific planned-debt cash flows on the same ledger as the
    // master walk. Positive draws arrive through `injections` above.
    // Negative amounts here are required repayment leaving cash.
    for (const flow of opts.plannedFlows || []) {
      if (!flow || !flow.date || flow.date < start || flow.date > end) continue;
      const amt = Number(flow.amount);
      if (!isFinite(amt) || amt === 0) continue;
      events.push({
        date: flow.date,
        amount: amt,
        kind: amt > 0 ? 'injection' : 'planned-debt',
        label: flow.label || 'Planned debt',
        id: flow.id || 'planned-debt',
        debtId: flow.debtId || null,
        confidence: 'planned',
      });
    }
    if (opts.extraDebtMonthly > 0) {
      // Applied mid-month, the day after the usual payday pattern.
      //
      // A payment can only be as large as the debt left to receive it. Once
      // every facility in the cascade is at zero there is nothing to pay, and
      // continuing to take the money out of cash would recreate exactly the
      // mismatch the cascade removes — the money would leave the account and
      // reduce nothing. At $80,000/month the third payment had $7,584.05 with
      // nowhere to go while cash lost all of it.
      //
      // `projectDebts` is the authority on what a payment actually absorbed,
      // and it hands the answer back as `extraAbsorbed`. Applying it HERE,
      // where the event is created, is what keeps the two sides honest: cash
      // and debt read the same event, so neither can hold a different idea of
      // how much was paid. Capping in one and not the other is the whole bug.
      const absorbed = opts.extraAbsorbed || null;
      for (const date of monthlyDates(15, start, end)) {
        const amount = absorbed ? (absorbed[date] || 0) : opts.extraDebtMonthly;
        if (amount <= 0) continue;      // no debt left — the payment stops
        events.push({ date, amount: -amount, kind: 'extra', label: 'Extra debt payment', id: 'extra', confidence: 'planned' });
      }
    }
    // One caller-supplied hypothetical extra, on one date. Not monthly
    // extraDebtMonthly, not a second event engine: same kind:'extra' the
    // coupled walk already applies. Production recommend/simulate never
    // set this option.
    if (opts.hypotheticalExtra && opts.hypotheticalExtra.amount > 0) {
      const hyp = opts.hypotheticalExtra;
      const date = hyp.date;
      if (date && date >= start && date <= end) {
        // Do not share monthly extraAbsorbed[date] with this one-shot extra.
        // A missing household cap must not zero the hypothetical.
        const amount = opts.hypotheticalExtraAbsorbed != null
          ? opts.hypotheticalExtraAbsorbed : hyp.amount;
        if (amount > 0) {
          events.push({
            date, amount: -amount, kind: 'extra',
            label: 'Hypothetical extra debt payment',
            id: 'hypothetical-extra',
            debtId: hyp.debtId || null,
            confidence: 'planned',
          });
        }
      }
    }
    // Deposits land before payments due the same day — payday-timed bills are
    // arranged on exactly that assumption. Sort: date, then income first.
    const order = (a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 :
      (b.amount > 0 ? 1 : 0) - (a.amount > 0 ? 1 : 0);
    let traceItems = [];
    if (debtTrace) {
      for (let i = 0; i <= events.length; i++) {
        traceItems.push(...(omissions.get(i) || []));
        if (i < events.length) traceItems.push(events[i]);
      }
      traceItems.sort(order);
      traceItems = omitRepresented(traceItems, plan, opts, start, callerOpts);
    }
    events.sort(order);
    const kept = omitRepresented(events, plan, opts, start, callerOpts);
    const already = new Set(kept.map(e => e.id + '@' + e.date));
    const carryTrace = debtTrace ? {
      already: new Set(traceItems.map(e => e.id + '@' + e.date)),
    } : null;
    const carried = carriedUnresolvedJointCashOutflows(plan, start, opts, already, carryTrace, periodStart);
    const out = kept.concat(carried);
    out.sort(order);
    const annotated = applyPostedCardPurchaseProtection(
      applyReserveFunding(applyMinimumSent(out, plan, start, opts), plan, start, end, opts), plan, start, opts);
    if (debtTrace) {
      // These publication helpers map events in place/order; retain their
      // resulting objects so the trace and the numeric walk share identity.
      const annotatedByEvent = new Map(out.map((event, i) => [event, annotated[i]]));
      debtTrace.items = traceItems.concat(carryTrace.items || []).sort(order)
        .map(item => item.omittedRepayment ? item : annotatedByEvent.get(item));
    }
    return annotated;
  }

  // Additional cash needed to keep this walk's measured trajectory at or
  // above $0. Owner 2026-09-18 funding floor is $0 — not targetBuffer, and
  // not a new emergency buffer. Equivalent to the incumbent zero-floor
  // simulate.shortfall. Period month/pay-period stage*.result deficits must
  // never be summed to derive this requirement: intervening surplus on the
  // carry-forward walk already nets them.
  function additionalCashRequiredFromWalkMin(minBalance) {
    // Half-cent noise under $0 is not a shortfall: the same `below` the
    // buffer flags and the status band use, so every overdraft fact agrees.
    const n = Number(minBalance);
    return below(n, 0) ? -n : 0;
  }

  function additionalCashRequiredUnavailable(reason) {
    const why = reason || 'Additional cash required is unavailable.';
    const closed = { status: 'unavailable', reason: why, amount: null };
    return {
      amount: null,
      status: 'unavailable',
      reason: why,
      fundingFloor: 0,
      identity: 'max(0, 0 - simulate.min.balance)',
      source: 'simulate',
      periodStageDeficits: 'must-not-be-summed',
      designatedReserveId: DESIGNATED_RESERVE_ID,
      fundedByDesignatedSavings: Object.assign({
        identity: 'min(amount, max(0, designated-savings-balance))',
        source: 'startingCash.breakdown savings',
        plannedContribution: 'not-used',
      }, closed),
      remainingAdditionalCashRequired: Object.assign({
        identity: 'max(0, amount - fundedByDesignatedSavings)',
      }, closed),
    };
  }

  // Forecast-owned decomposition of the chequing-only walk shortfall:
  // total required → backed by actual designated savings evidence →
  // remaining need floored at $0. Does not spend the reserve on the
  // ordinary walk (Case K). Does not treat planned contributions as
  // funded. Does not release reserve into the deficit.
  function additionalCashRequiredPacket(plan, minBalance) {
    if (minBalance == null || !isFinite(Number(minBalance))) {
      return additionalCashRequiredUnavailable(
        'Forecast could not read the chequing-only walk minimum.'
      );
    }
    const required = roundCent(additionalCashRequiredFromWalkMin(minBalance));
    const reserve = designatedReserveEvidence(plan);
    const base = {
      amount: required,
      status: 'calculated',
      fundingFloor: 0,
      identity: 'max(0, 0 - simulate.min.balance)',
      source: 'simulate',
      periodStageDeficits: 'must-not-be-summed',
      designatedReserveId: DESIGNATED_RESERVE_ID,
    };
    if (!reserve || reserve.status !== 'ready' || !isFinite(Number(reserve.amount))) {
      const why = (reserve && reserve.reason)
        || 'Designated savings evidence is unavailable.';
      return Object.assign({}, base, {
        fundedByDesignatedSavings: {
          amount: null,
          status: 'unavailable',
          reason: why,
          identity: 'min(amount, max(0, designated-savings-balance))',
          source: 'startingCash.breakdown savings',
          plannedContribution: 'not-used',
        },
        remainingAdditionalCashRequired: {
          amount: null,
          status: 'unavailable',
          reason: why,
          identity: 'max(0, amount - fundedByDesignatedSavings)',
        },
      });
    }
    const funded = roundCent(Math.min(required, Number(reserve.amount)));
    return Object.assign({}, base, {
      fundedByDesignatedSavings: {
        amount: funded,
        status: 'calculated',
        identity: 'min(amount, max(0, designated-savings-balance))',
        source: 'startingCash.breakdown savings',
        plannedContribution: 'not-used',
      },
      remainingAdditionalCashRequired: {
        amount: roundCent(Math.max(0, required - funded)),
        status: 'calculated',
        identity: 'max(0, amount - fundedByDesignatedSavings)',
      },
    });
  }


  /* ------------------------------------------------------------- simulate */
  // opts adds:
  //   weeklyVariable — spread evenly across the 7 days of each week
  //   weeklyVariableBasis — optional Forecast-published rate, trust and source
  //   variableFrom   — variable spending starts on this date, not at the window
  //                    opening. During an opening squeeze there is nothing to
  //                    spend, and pretending otherwise understates the recovery.
  //   measureFrom    — the floor (`min`) is measured from this date onward. The
  //                    days before it are an acknowledged squeeze being solved
  //                    separately; holding the buffer through them is not the
  //                    test the recommendation is answering.
  // Opening cash is startingCashAmount: chequing-only when household
  // chequing identities exist. Designated savings is not spent here.
  function simulateModel(plan, asOf, opts) {
    opts = opts || {};
    const coverageHolder = cardCoverageHolderFor(plan, asOf, opts);
    const coverage = probeCardCoverage(plan, asOf, { ...opts, cardCoverageReuse: coverageHolder });
    const days = walkDays(plan, asOf, opts);
    const viewDays = (opts.viewDays != null && opts.horizonDays != null)
      ? Math.min(opts.viewDays, days)
      : days;
    const viewStart = (opts.viewStart && opts.viewStart > asOf) ? opts.viewStart : asOf;
    const start = asOf;
    const end = addDays(asOf, days - 1);
    // A card minimum the card ledger covered with a posted payment already
    // left cash in the opening; only an uncovered remainder is walked (A4).
    // Invalid substitutions remain in the calendar for reconciliation, but
    // must never enter cash arithmetic, even with a readable original.
    const numericEvents = [];
    for (const event of expandEvents(plan, start, end, opts)) if (!invalidAdjustedEvents.has(event)) numericEvents.push(event);
    const scheduled = withCoveredCardMinimums(plan, asOf, numericEvents,
      { ...opts, cardCoverageReuse: coverageHolder }, { start, end });
    const events = withPendingBillCashHolds(plan, start, scheduled, opts);
    const dailyVariable = (opts.weeklyVariable || 0) / 7;
    // Calendar month, the same 365.25/12 identity budgetBreakdown uses.
    const reservedDaily = currentRegimeMonthly(plan) * 12 / 365.25;
    const variableFrom = opts.variableFrom || start;
    const measureFrom = opts.measureFrom || start;

    const byDate = new Map();
    for (const e of events) {
      const applyOn = cashWalkDate(e, start);
      if (!byDate.has(applyOn)) byDate.set(applyOn, []);
      byDate.get(applyOn).push(e);
    }
    for (const list of byDate.values()) {
      list.sort((a, b) => (b.amount > 0 ? 1 : 0) - (a.amount > 0 ? 1 : 0));
    }

    const openingCash = postedHouseholdChequingCash(plan);
    let balance = openingCash;
    const daily = [];
    // Seeded from the opening balance only when the whole window is being
    // measured; otherwise the first in-range day sets it. A same-day gap
    // injection below lifts this seed: deposits land before the payments
    // they fund, and the pre-injection opening is not a measured floor.
    let min = measureFrom <= start ? { date: start, balance } : { date: measureFrom, balance: Infinity };
    const weeks = [];
    let week = null;
    const variableByDate = new Map();
    const lowSeedByStart = new Map();

    const walkDates = walkDateList(start, days);
    for (let i = 0; i < days; i++) {
      const date = walkDates[i];
      const measured = date >= measureFrom;
      if (i % 7 === 0) {
        week = {
          n: weeks.length + 1, start: date, end: addDays(date, 6),
          opening: balance, confirmedIncome: 0, estimatedIncome: 0,
          obligations: 0, bills: 0, commitments: 0, reservePlanning: 0, variable: 0, reserved: 0, extra: 0, noncash: 0,
          injections: 0, closing: balance, events: [], belowBuffer: false, negative: false,
        };
        weeks.push(week);
      }
      const todays = byDate.get(date) || [];
      for (const e of todays) {
        if (e.kind === 'noncash') { week.noncash += -e.amount; week.events.push(e); continue; }
        if (reserveFundedAmount(e)) week.reserveFunding = (week.reserveFunding || 0) + reserveFundedAmount(e);
        // Card-paid dated service: planning gravity on the reserved
        // ledger for that day, not a chequing bill and not a card
        // capitalisation. Travel Visa settlement stays a separate
        // payment obligation.
        if (e.cardPaid) {
          balance += operatingEventAmount(e);
          week.reserved += -e.amount - (e.cardPurchaseProtection ? e.cardPurchaseProtection.amount : 0);
          week.events.push(e);
          continue;
        }
        // Household obligation paid outside the joint-cash pool: still on
        // the schedule (week.events) so it does not disappear, but it is
        // not deducted from joint cash and is not a week.bills cash total.
        if (e.jointCash === false) { week.events.push(e); continue; }
        balance += operatingEventAmount(e);
        if (e.kind === 'income') {
          if (e.confidence === 'confirmed') week.confirmedIncome += e.amount;
          else week.estimatedIncome += e.amount;
        } else if (e.kind === 'injection') {
          week.injections += e.amount;
          // Same defect grouping two sources into one event was written to
          // stop, when the injection falls on as-of rather than a later gap
          // day: the opening seed stays at starting cash, the transfer
          // raises the close, and recommendWeekly answers $0/week for a
          // day that actually closes on the buffer.
          if (date === start && measureFrom <= start && min.date === start) {
            min = { date, balance };
            // week.opening stays at unfunded cash so the ledger still
            // reconciles opening + injections = close. The weekly low must
            // use this same post-injection boundary, or week 1 reports the
            // unfunded opening as a below-buffer dip the recommendation
            // already treated as funded.
            week.measuredOpening = balance;
          }
        }
        else if (e.kind === 'obligation') week.obligations += -e.amount;
        else if (e.kind === 'bill') week.bills += -e.amount;
        else if (e.kind === 'commitment') week.commitments += -e.amount;
        else if (e.kind === 'reserve' && e.planningLump === true) week.reservePlanning += -e.amount;
        else if (e.kind === 'extra' || e.kind === 'planned-debt') week.extra += -e.amount;
        week.events.push(e);
        // The intra-day low matters: a big payment can dip below the buffer
        // even when the day closes fine. Income sorts first, so this is the
        // cautious reading of the day.
        if (measured && balance < min.balance) min = { date, balance };
      }
      // Undated current-regime is an obligation, not optional variable: it
      // still drains during an opening squeeze. It has its own reserved
      // ledger total so the Budget / weekly-cap column stays the cap.
      if (reservedDaily) {
        balance -= reservedDaily;
        week.reserved += reservedDaily;
      }
      if (date >= variableFrom) {
        // Budget's selected-period funding composes this same walk with
        // Forecast-published household holds, rather than the searched cap.
        // This in-memory map is constructed in Forecast, never by a page.
        const variable = opts.budgetHouseholdDaily instanceof Map
          ? opts.budgetHouseholdDaily.get(date) : dailyVariable;
        if (typeof variable !== 'number' || !Number.isFinite(variable) || variable < 0) {
          throw new Error('The household cash-walk allowance is unavailable.');
        }
        balance -= variable;
        week.variable += variable;
        variableByDate.set(date, variable);
      }
      if (measured && balance < min.balance) min = { date, balance };
      daily.push({ date, balance });
      week.closing = balance;
    }

    const buffer = opts.targetBuffer != null ? opts.targetBuffer : declaredBuffer(plan);
    const cashFloor = buffer + (coverage.status === 'ready' ? coverage.reservedCash : 0);
    // Each week's low is the least of its seed and its own days. The day loop
    // above pushes exactly one row per walked day, in order, and week wi
    // starts on row 7 * wi, so its days are rows 7 * wi .. 7 * wi + 6 (fewer
    // in a short final week): the same rows a date-range filter over every
    // day would pick, read directly. test/test-week-low-own-days.js holds
    // the one-row-per-day invariant at every walk.
    for (let wi = 0; wi < weeks.length; wi++) {
      const w = weeks[wi];
      const seed = w.measuredOpening != null ? w.measuredOpening : w.opening;
      lowSeedByStart.set(w.start, seed);
      let low = seed;
      for (let j = wi * 7, stop = Math.min(wi * 7 + 7, daily.length); j < stop; j++) low = Math.min(low, daily[j].balance);
      w.low = low;
      w.belowBuffer = below(low, buffer);
      w.negative = below(low, 0);
      delete w.measuredOpening;
    }

    // The week-by-week track: the closing balance below which the REST of the
    // window breaches the buffer even with everything going to plan. Backward
    // pass over daily net changes: requiredClosing = buffer − (the most the
    // balance ever sits below this week's closing at any later day).
    const delta = daily.map((p, i) => p.balance - (i ? daily[i - 1].balance : postedHouseholdChequingCash(plan)));
    const suffixMin = new Array(days).fill(Infinity);
    for (let i = days - 1; i >= 0; i--) {
      const later = i + 1 < days ? Math.min(0, suffixMin[i + 1]) : 0;
      suffixMin[i] = delta[i] + later;
    }
    weeks.forEach((w, i) => {
      const next = (i + 1) * 7;
      w.requiredClosing = next < days ? cashFloor - Math.min(0, suffixMin[next]) : cashFloor;
    });

    const totals = {
      confirmedIncome: weeks.reduce((s, w) => s + w.confirmedIncome, 0),
      estimatedIncome: weeks.reduce((s, w) => s + w.estimatedIncome, 0),
      injections: weeks.reduce((s, w) => s + w.injections, 0),
      obligations: weeks.reduce((s, w) => s + w.obligations, 0),
      bills: weeks.reduce((s, w) => s + w.bills, 0),
      noncash: weeks.reduce((s, w) => s + w.noncash, 0),
      commitments: weeks.reduce((s, w) => s + w.commitments, 0),
      reservePlanning: weeks.reduce((s, w) => s + (w.reservePlanning || 0), 0),
      variable: weeks.reduce((s, w) => s + w.variable, 0),
      reserved: weeks.reduce((s, w) => s + w.reserved, 0),
      extra: weeks.reduce((s, w) => s + w.extra, 0),
    };
    totals.income = totals.confirmedIncome + totals.estimatedIncome;

    const full = {
      start, end, daily, weeks, events, totals,
      min, ending: balance, buffer,
      ...(coverage.status !== 'incumbent' ? { requiredCashFloor: cashFloor, cardPurchaseCoverage: coverage } : {}),
      shortfall: additionalCashRequiredFromWalkMin(min.balance),
      additionalCashRequired: additionalCashRequiredFromWalkMin(min.balance),
      breachesBuffer: below(min.balance, buffer),
      // Lead ruling on #1358 (B2): under an estimated card coverage the walk
      // spends the lower, cautious cap, so its forward surplus can exceed the
      // truth. Withheld exactly as when coverage is unavailable.
      endingSurplus: coverage.status === 'unavailable' || cardCoverageTrust(coverage) === 'estimated' ? null : balance - cashFloor,
      // Room for extra repayment, measured at the end of the window — cash
      // above the buffer once everything has cleared. Bounded by zero.
      extraDebtCapacity: coverage.status === 'unavailable' || cardCoverageTrust(coverage) === 'estimated' ? null : Math.max(0, balance - cashFloor),
    };
    if (savingsEarmarksEnabled(plan) && Array.isArray(plan.savingsEarmarks.pools)
        && plan.savingsEarmarks.pools.some(pool => pool && pool.role === 'purpose-reserve')) {
      full.reserveFunding = reserveFundingState(plan, asOf, opts);
      totals.reserveFunding = weeks.reduce((sum, week) => sum + (week.reserveFunding || 0), 0);
    }
    if (Object.hasOwn(opts, 'weeklyVariableBasis')) {
      const basis = opts.weeklyVariableBasis;
      const valid = basis && typeof basis.amount === 'number'
        && Number.isFinite(basis.amount) && basis.amount >= 0
        && basis.amount === Number(opts.weeklyVariable || 0)
        && !(opts.budgetHouseholdDaily instanceof Map)
        && (basis.status === 'calculated' || basis.status === 'estimated')
        && typeof basis.source === 'string' && basis.source.length > 0;
      // Publish provenance for the rate actually walked. Missing trust or
      // mismatched inputs stay unavailable; legacy cap callers omit it.
      full.weeklyVariableBasis = valid
        ? { amount: basis.amount, status: basis.status, source: basis.source }
        : { amount: null, status: 'unavailable', source: 'Forecast.simulate',
          reason: 'The selected weekly spending basis is unavailable or does not match the cash walk.' };
    }
    return (viewStart > asOf || viewDays < days)
      ? sliceSimulation(full, asOf, viewDays, plan, opts, { variableByDate, lowSeedByStart }) : full;
  }

  // Internal walks may compute a conditional path to construct the incumbent
  // result shell. Public cash publications cannot promote that path when a
  // sent minimum's inclusion or issuer treatment remains unknown.
  function publishUnavailableCashWalk(sim, state, field) {
    if (state.status !== 'unavailable') return sim;
    const cashFields = ['opening', 'closing', 'low', 'requiredClosing', 'measuredOpening'];
    // #2483: both slices retain a full walk from the same unresolved opening.
    const nested = field === 'incomeReconciliation' && sim.knowledge;
    return { ...sim, status: 'unavailable', reason: state.reason,
      ...(nested ? { knowledge: { ...nested, status: 'unavailable', reason: state.reason, [field]: state,
        min: { date: null, balance: null }, ending: null } } : {}),
      [field]: state, ending: null, min: { date: null, balance: null },
      shortfall: null, additionalCashRequired: null, breachesBuffer: null,
      endingSurplus: null, extraDebtCapacity: null,
      daily: (sim.daily || []).map(row => ({ ...row, balance: null })),
      weeks: (sim.weeks || []).map(row => {
        const copy = { ...row, belowBuffer: null, negative: null };
        for (const key of cashFields) if (Object.hasOwn(copy, key)) copy[key] = null;
        return copy;
      }) };
  }
  // An incomplete opening (openingCashState) seeds a walk that is not a
  // figure. Beyond the generic withholding, every number the seed shapes is
  // withheld too: the weekly variable spending the cash-derived cap set, and
  // the nested full-horizon `knowledge` walk (its ending, low and daily
  // balances). Applied only for the opening state, so other states keep
  // their incumbent publications.
  function publishOpeningCashWalk(sim, state) {
    if (!sim || !state || state.status !== 'unavailable') return sim;
    const out = publishUnavailableCashWalk(sim, state, 'openingCash');
    out.weeks = (out.weeks || []).map(row => (Object.hasOwn(row, 'variable') ? { ...row, variable: null } : row));
    if (out.totals && Object.hasOwn(out.totals, 'variable')) out.totals = { ...out.totals, variable: null };
    if (out.knowledge && typeof out.knowledge === 'object') out.knowledge = publishOpeningCashWalk(out.knowledge, state);
    return out;
  }
  function publishMinimumCashWalk(sim, minimums) {
    return publishUnavailableCashWalk(sim, minimums, 'cardMinimumPayments');
  }
  // ATLAS-077: withhold only affected totals. Capitalising obligations
  // feed noncash, so an unreadable one cannot publish a noncash zero.
  function scheduledAmountAffectedFields(plan, unknowns) {
    const fields = new Set();
    for (const u of unknowns || []) {
      if (u.carrier === 'bill') fields.add('bills');
      else if (u.carrier === 'commitment') fields.add('commitments');
      else if (u.carrier === 'income') fields.add('income');
      else if (u.carrier === 'obligation') {
        const row = ((plan && plan.obligations) || [])
          .find(o => o && (o.id || null) === u.id);
        fields.add(row && row.nonCash ? 'noncash' : 'obligations');
      }
    }
    return Array.from(fields);
  }
  function publishScheduledAmountCashWalk(sim, plan, opts) {
    if (!sim || !sim.start || !sim.end) return sim;
    let out = sim;
    const state = scheduledAmountState(plan, sim.start, sim.end, opts);
    if (state.status === 'unavailable') {
      out = publishUnavailableCashWalk(sim, state, 'scheduledAmounts');
      // An invalid declared buffer is not republished as the buffer.
      if (state.unknowns.some(u => u.carrier === 'buffer')) out = { ...out, buffer: null };
      const affected = scheduledAmountAffectedFields(plan, state.unknowns);
      if (out.totals) {
        out.totals = { ...out.totals };
        for (const field of affected) out.totals[field] = null;
      }
      out.weeks = (out.weeks || []).map(row => {
        const copy = { ...row };
        for (const field of affected) if (Object.hasOwn(copy, field)) copy[field] = null;
        return copy;
      });
    }
    // A sliced publication nests the full-horizon walk as `knowledge`.
    // An unknown dated beyond the visible slice still withholds the
    // knowledge walk's own affected totals and ending/min claims,
    // while the genuinely independent slice above stays published (B1).
    const knowledge = out.knowledge;
    if (knowledge && knowledge.start && knowledge.end) {
      const knowledgeState = scheduledAmountState(plan, knowledge.start, knowledge.end, opts);
      if (knowledgeState.status === 'unavailable') {
        // A later slice inherits its opening from the preceding walk. A
        // missing receipt before that slice affects cash, not its own income.
        for (const u of knowledgeState.unknowns) {
          if (u.carrier !== 'income' || u.date >= sim.start || state.status === 'unavailable') continue;
          out = publishUnavailableCashWalk(out, knowledgeState, 'scheduledAmounts');
          break;
        }
        const affected = scheduledAmountAffectedFields(plan, knowledgeState.unknowns);
        const totals = knowledge.totals ? { ...knowledge.totals } : knowledge.totals;
        if (totals) for (const field of affected) totals[field] = null;
        out = { ...out, knowledge: { ...knowledge, totals,
          scheduledAmounts: knowledgeState,
          min: { date: null, balance: null }, ending: null } };
      }
    }
    return out;
  }
  function simulate(plan, asOf, opts) {
    return publishOpeningCashWalk(publishUnavailableCashWalk(
      publishMinimumCashWalk(
        publishScheduledAmountCashWalk(simulateModel(plan, asOf, opts), plan, opts),
        cardMinimumState(plan, asOf, opts)),
      incomeReconciliationState(plan, asOf), 'incomeReconciliation'),
    openingCashState(plan));
  }
  /* ---------------------------------------- funding sequence + verdicts */
  // Presentation order only — not the allocator. Protected items are
  // feasible simultaneously or not at all. Owner priority ranks residual
  // (optional) allocation after that: among optional items, explicit
  // owner priority wins over date. Undated rows sort after dated ones
  // inside the protected band. Clear month-only `when` already has a cash
  // date via commitmentCashDate; spans, seasons, and TBD still invent no
  // day. No commitment id is special. Yearly card-paid bills (Square One)
  // already expand once as kind:'bill'; they join this sequence so Plan
  // Spend can reprint that same dated obligation, not a second commitment.
  function isYearlyCardPaidBill(bill, plan) {
    return !!(bill && bill.frequency === 'yearly' && isCardPaidBill(bill, plan));
  }
  function isYearlyCardPaidBillEvent(event, plan) {
    if (!event || event.kind !== 'bill' || event.cardPaid !== true) return false;
    const bill = ((plan && plan.bills) || []).find(b => b && b.id === event.id);
    return isYearlyCardPaidBill(bill, plan);
  }
  // Savings funding is explicit purpose-reserve intent, not an inference from
  // annual cadence or card payment. Square One has this existing goal ref;
  // unrelated annual card fees retain their owner-directed paycheck Bills.
  function isSavingsFundedPaydayBill(bill, plan) {
    return isYearlyCardPaidBill(bill, plan) && plan?.savingsEarmarks?.version === 1
      && plan.savingsEarmarks.currency === 'CAD' && Array.isArray(plan.savingsEarmarks.pools)
      && plan.savingsEarmarks.pools.some(pool => pool?.role === 'purpose-reserve'
        && Array.isArray(pool.goalRefs)
        && pool.goalRefs.some(ref => ref?.kind === 'yearly-bill' && ref.id === bill.id));
  }
  function isSavingsFundedPaydayBillEvent(event, plan) {
    return isYearlyCardPaidBillEvent(event, plan)
      && isSavingsFundedPaydayBill((plan.bills || []).find(b => b?.id === event.id), plan);
  }
  // One dated cash lump on a reserve category. plannedAmount is the exact
  // future planning figure; planningDate is the household planning/funding
  // date, not a municipal statutory due date and not a yearly recurrence.
  // A matching plan.commitments or plan.bills id would be a second store,
  // so that category emits nothing.
  function datedReservePlanningCategories(plan) {
    const competing = new Set();
    for (const row of (plan && plan.commitments) || []) {
      if (row && row.id) competing.add(row.id);
    }
    for (const row of (plan && plan.bills) || []) {
      if (row && row.id) competing.add(row.id);
    }
    const out = [];
    for (const cat of (plan && plan.budget && plan.budget.categories) || []) {
      if (!cat || cat.class !== 'reserve' || !cat.id || competing.has(cat.id)) continue;
      const amount = Number(cat.plannedAmount);
      const date = typeof cat.planningDate === 'string' ? cat.planningDate : '';
      if (!(amount > 0) || !isFinite(amount) || !ISO_CALENDAR_DATE.test(date)) continue;
      out.push({
        id: cat.id,
        label: cat.label || cat.id,
        date,
        amount,
        confidence: cat.confidence === 'confirmed' ? 'confirmed' : 'estimated',
      });
    }
    return out;
  }
  function isDatedReservePlanningEvent(event) {
    return !!(event && event.kind === 'reserve' && event.planningLump === true);
  }
  function datedReservePlanningFundingRows(plan, asOf, opts) {
    opts = opts || {};
    if (!plan || !asOf) return [];
    const horizon = knowledgeHorizon(plan, asOf, opts);
    const rows = [];
    let index = (plan.commitments || []).length + (plan.bills || []).length;
    for (const lump of datedReservePlanningCategories(plan)) {
      if (lump.date < asOf || lump.date > horizon.end) continue;
      rows.push({
        id: lump.id,
        label: lump.label,
        date: lump.date,
        when: null,
        tripWindow: null,
        group: null,
        groupLabel: null,
        planSpendSummary: false,
        need: lump.amount,
        amountMin: null,
        amountMax: null,
        bounds: { floor: lump.amount, ceiling: lump.amount, flexibility: 'required' },
        flexibility: 'required',
        confidence: lump.confidence,
        adjustable: false,
        priority: null,
        index: index++,
        source: 'dated-reserve-planning',
      });
    }
    return rows;
  }
  function yearlyCardPaidSearchEnd(bill, asOf) {
    let latest = asOf;
    if (savingsDate(bill && bill.firstDue) && bill.firstDue > latest) latest = bill.firstDue;
    for (const date of Array.isArray(bill && bill.noPaymentRequiredOn) ? bill.noPaymentRequiredOn : []) {
      if (savingsDate(date) && date > latest) latest = date;
    }
    // Named waivers are finite occurrence evidence. One complete annual
    // cycle beyond the last exclusion/firstDue contains a native payable
    // date; an arbitrary fixed lookahead must not erase that requirement.
    return addDays(latest, 366);
  }
  // First native yearly card-paid occurrence after asOf that is not waived
  // or known zero. Unknown amount or needsDate stays unresolved; no date
  // is invented when every in-window occurrence is ineligible.
  function firstEligibleYearlyCardPaidOccurrence(bill, plan, asOf, end) {
    if (!bill || !asOf || !isYearlyCardPaidBill(bill, plan)) return null;
    if (billPricedPerOccurrence(bill)) {
      // ATLAS-075: requirement knowledge and need come from each occurrence.
      const through = end || yearlyCardPaidSearchEnd(bill, asOf);
      for (const date of outflowDates(bill, asOf, through)) {
        if (Array.isArray(bill.noPaymentRequiredOn) && bill.noPaymentRequiredOn.includes(date)) continue;
        const priced = billOccurrenceAmount(bill, date);
        const occurrenceNeed = savingsCents(priced.amount) == null ? null : priced.amount;
        if (occurrenceNeed === 0) continue;
        const cashNeed = occurrenceNeed == null ? null : billOccurrenceCashAmount(bill, date);
        if (cashNeed === 0) continue;
        return { date, need: cashNeed, confidence: priced.confidence };
      }
      return null;
    }
    const amount = scheduledInputState(bill, 'bill').amount;
    const need = savingsCents(amount) == null ? null : amount;
    if (billNeedsDate(bill)) return { date: null, need };
    const through = end || yearlyCardPaidSearchEnd(bill, asOf);
    for (const date of outflowDates(bill, asOf, through)) {
      if (Array.isArray(bill.noPaymentRequiredOn) && bill.noPaymentRequiredOn.includes(date)) continue;
      // The native cash primitive coerces some malformed amounts to zero.
      // Strict requirement knowledge must survive before testing cash zero.
      const cashNeed = need == null ? null : billOccurrenceCashAmount(bill, date);
      if (cashNeed === 0) continue;
      return { date, need: cashNeed };
    }
    return null;
  }
  function yearlyCardPaidFundingRows(plan, asOf, opts) {
    opts = opts || {};
    if (!plan || !asOf) return [];
    const commitmentIds = new Set(
      (plan.commitments || []).map(c => c && c.id).filter(Boolean));
    const horizon = knowledgeHorizon(plan, asOf, opts);
    const rows = [];
    let index = (plan.commitments || []).length;
    for (const b of plan.bills || []) {
      if (!isYearlyCardPaidBill(b, plan) || !b.id || commitmentIds.has(b.id)) continue;
      const selected = firstEligibleYearlyCardPaidOccurrence(b, plan, asOf, horizon.end);
      if (!selected || !selected.date) continue;
      const date = selected.date;
      const need = selected.need;
      if (!(need > 0) || !isFinite(need)) continue;
      rows.push({
        id: b.id,
        label: b.label,
        date,
        when: null,
        tripWindow: null,
        group: null,
        groupLabel: null,
        planSpendSummary: false,
        need,
        amountMin: null,
        amountMax: null,
        bounds: { floor: need, ceiling: need, flexibility: 'required' },
        flexibility: 'required',
        confidence: suppliedConfidence(Object.hasOwn(selected, 'confidence') ? selected.confidence : b.confidence),
        adjustable: false,
        priority: null,
        index: index++,
        source: 'yearly-card-paid-bill',
      });
    }
    return rows;
  }
  function commitmentGroupMeta(plan) {
    const labels = new Map();
    const summary = new Set();
    for (const g of (plan && plan.groups) || []) {
      if (!g || !g.id) continue;
      if (typeof g.label === 'string' && g.label) labels.set(g.id, g.label);
      if (g.planSpendSummary === true) summary.add(g.id);
    }
    return { labels, summary };
  }

  function fundingSequence(plan, asOf, opts) {
    opts = opts || {};
    const disabled = new Set(opts.disabled || []);
    const groupMeta = commitmentGroupMeta(plan);
    const reliefIndex = savingsReliefIndex(plan, asOf, opts);
    const rows = [];
    (plan.commitments || []).forEach((c, index) => {
      if (disabled.has(c.id)) return;
      if (commitmentSettledBy(c, asOf)) return;
      let need = commitmentNeed(c);
      const range = commitmentRange(c);
      if (need == null && range.amountMin == null && range.amountMax == null) return;
      let bounds = commitmentBounds(c);
      // Settlement relief lands at this derivation, never per consumer:
      // need and bounds.floor move together so reserve funding's
      // floor === need coherence survives relief. Uncertain relief
      // withholds the point need (bounds stay the owner's stated range).
      const judged = settlementRowRelief(reliefIndex, c, savingsCents(commitmentNeed(c)));
      const lifecycle = commitmentPaymentLifecycle(plan, c, asOf, reliefIndex);
      if (lifecycle?.paymentRetired) return;
      let settlementMark = null;
      if (judged) {
        if (judged.uncertain) { need = null; settlementMark = { settlementUncertain: true }; }
        else {
          need = judged.remainingCents / 100;
          bounds = { floor: need, ceiling: need, flexibility: bounds.flexibility };
          settlementMark = { linkedPaid: judged.linkedPaidCents / 100 };
        }
      }
      const groupId = typeof c.group === 'string' && c.group ? c.group : null;
      rows.push({
        id: c.id,
        label: c.label,
        date: commitmentCashDate(c),
        // Preserve approximate or unresolved timing as stated. Cash dates
        // come from commitmentCashDate, not from this display field.
        when: c.when || null,
        tripWindow: typeof c.tripWindow === 'string' && c.tripWindow.trim()
          ? c.tripWindow.trim() : null,
        group: groupId,
        groupLabel: groupId ? (groupMeta.labels.get(groupId) || null) : null,
        planSpendSummary: !!(groupId && groupMeta.summary.has(groupId)),
        need,
        commitmentCost: commitmentPublicationCost(plan, c, asOf, reliefIndex, opts.settlementEvidence != null, opts),
        amountMin: range.amountMin,
        amountMax: range.amountMax,
        bounds,
        ...(settlementMark || {}),
        ...(lifecycle || {}),
        flexibility: bounds.flexibility,
        confidence: suppliedConfidence(c.confidence),
        adjustable: !!c.adjustable,
        priority: typeof c.priority === 'number' ? c.priority : null,
        index,
      });
    });
    yearlyCardPaidFundingRows(plan, asOf, opts).forEach(row => rows.push(row));
    datedReservePlanningFundingRows(plan, asOf, opts).forEach(row => rows.push(row));
    const certaintyRank = c => c.confidence === 'confirmed' ? 0
      : c.confidence === 'estimated' ? 1 : 2;
    const flexRank = c => c.flexibility === 'required' ? 0
      : c.flexibility === 'bounded-flex' ? 1 : 2;
    rows.sort((a, b) => {
      if (flexRank(a) !== flexRank(b)) return flexRank(a) - flexRank(b);
      const aOpt = a.flexibility === 'optional';
      const bOpt = b.flexibility === 'optional';
      const pa = a.priority == null ? Infinity : a.priority;
      const pb = b.priority == null ? Infinity : b.priority;
      if (aOpt && bOpt && pa !== pb) return pa - pb;
      const ta = a.date || '\uffff';
      const tb = b.date || '\uffff';
      if (ta !== tb) return ta < tb ? -1 : 1;
      if (certaintyRank(a) !== certaintyRank(b)) return certaintyRank(a) - certaintyRank(b);
      if (pa !== pb) return pa - pb;
      return a.index - b.index;
    });
    return rows.map((c, i) => Object.assign({}, c, { rank: i + 1 }));
  }

  function leftoverAfterBuffer(sim) {
    return (sim && sim.ending != null && sim.buffer != null) ? sim.ending - simulationCashFloor(sim) : 0;
  }

  function isCashEventItem(item) {
    return !!(item && item.date && item.need != null && item.flexibility !== 'optional');
  }

  // A dated point amount whose scheduled date has already passed is still
  // protected until settlement or authorized release. Passing the due date
  // does not turn unpaid principal into spendable cash. The original date
  // is kept; a new due date is not invented.
  function isOverduePointItem(item, asOf) {
    return !!(isCashEventItem(item) && asOf && item.date < asOf);
  }

  // A dated range is not a cash event (no midpoint is invented) but it
  // still has a deadline. Capacity is tested at that date, not at the
  // horizon end. Once that date has passed, the range stays a range and
  // is tested against as-of surplus like an overdue point amount.
  function isDatedReserve(item) {
    return !!(item && item.date && item.need == null && item.flexibility !== 'optional'
      && item.bounds && (item.bounds.floor > 0 || item.bounds.ceiling > 0
        || item.amountMin != null || item.amountMax != null));
  }

  function isOverdueDatedReserve(item, asOf) {
    return !!(isDatedReserve(item) && asOf && item.date < asOf);
  }

  function isOverdueProtectedItem(item, asOf) {
    return isOverduePointItem(item, asOf) || isOverdueDatedReserve(item, asOf);
  }

  function surplusOn(sim, date) {
    if (!sim || !date) return null;
    const day = (sim.daily || []).find(d => d.date === date);
    if (!day) return null;
    return day.balance - simulationCashFloor(sim);
  }

  function datedReserveBy(seq, date) {
    let floor = 0, ceiling = 0;
    for (const item of seq || []) {
      if (!isDatedReserve(item) || item.date > date) continue;
      floor += item.bounds ? item.bounds.floor : 0;
      ceiling += item.bounds ? item.bounds.ceiling : 0;
    }
    return { floor, ceiling };
  }

  // Overdue protected point amounts and overdue dated-range floors are one
  // as-of constraint. Original scheduled dates are kept and ranges stay
  // ranges. The same current dollar cannot fund two of them, and later
  // horizon income cannot repair a past deadline.
  function overdueProtectedBy(seq, asOf) {
    let floor = 0, ceiling = 0;
    const items = [];
    for (const item of seq || []) {
      if (!isOverdueProtectedItem(item, asOf)) continue;
      floor += item.bounds ? item.bounds.floor : 0;
      ceiling += item.bounds ? item.bounds.ceiling : 0;
      items.push(item);
    }
    return { floor, ceiling, items };
  }

  // Spoken-for principal that has not left the walk as a cash event.
  // Future dated point amounts already leave the walk; double-counting them
  // would treat paid-out cash as still reserved. An overdue unsettled point
  // amount never left the walk, so it stays spoken for until settlement.
  // A dated range has no cash event, so its floor stays encumbered from
  // the point it is funded or due until settlement or authorized release,
  // including after the stated date has passed.
  // Optional items are residual after that still-encumbered protected
  // principal.
  function protectedEncumbered(seq, asOf) {
    let floor = 0, ceiling = 0;
    for (const item of seq || []) {
      if (!item || item.flexibility === 'optional') continue;
      if (isCashEventItem(item) && !isOverduePointItem(item, asOf)) continue;
      floor += item.bounds ? item.bounds.floor : 0;
      ceiling += item.bounds ? item.bounds.ceiling : 0;
    }
    return { floor, ceiling };
  }

  // One protected-feasibility predicate for the weekly search and for
  // planned-debt validation. Buffer path, overdue protected point amounts
  // and overdue dated-range floors against as-of surplus (model buffer and
  // same-day authoritative cash, not later income), still-encumbered
  // principal, and every still-future dated-reserve deadline. A later
  // income that repairs the ending leftover does not excuse a missed or
  // already-passed deadline, and a passed due date does not drop an unpaid
  // point or range obligation. Authorized planned debt may close an overdue
  // current gap only through the same-walk financing path.
  function protectedPlanCheck(plan, asOf, opts) {
    opts = opts || {};
    const buffer = opts.targetBuffer != null ? opts.targetBuffer
      : declaredBuffer(plan);
    const sim = opts.sim || simulateModel(plan, asOf, opts);
    const seq = opts.seq || fundingSequence(plan, asOf, opts);
    const leftover = leftoverAfterBuffer(sim);
    const enc = protectedEncumbered(seq, asOf);
    const failures = [];

    if (sim.cardPurchaseCoverage && sim.cardPurchaseCoverage.status === 'unavailable') {
      failures.push({ kind: 'card-coverage', date: asOf, shortfall: null, id: null,
        label: sim.cardPurchaseCoverage.reason });
    } else if (cardStrictEstimateBasis(sim.cardPurchaseCoverage)) {
      // A strict card estimate supports no weekly figure, so no walk at one is a plan.
      failures.push({ kind: 'card-coverage', date: asOf, shortfall: null, id: null,
        label: sim.cardPurchaseCoverage.estimateReason });
    }
    if (!atLeast(sim.min.balance, simulationCashFloor(sim))) {
      failures.push({
        kind: simulationCashFloor(sim) > buffer ? 'card-coverage' : 'buffer',
        date: sim.min.date,
        shortfall: simulationCashFloor(sim) - sim.min.balance,
        id: null,
        label: 'cash buffer',
      });
    }

    const seenDates = new Set();
    for (const item of seq) {
      // A passed ranged deadline is an as-of constraint. surplusOn() has
      // no day before the walk starts, so testing item.date here would
      // treat every overdue range as a full-floor gap.
      if (!isDatedReserve(item) || item.date < asOf || seenDates.has(item.date)) continue;
      seenDates.add(item.date);
      const surplus = surplusOn(sim, item.date);
      const due = datedReserveBy(seq, item.date);
      if (surplus == null || !atLeast(surplus, due.floor)) {
        const have = surplus == null ? 0 : surplus;
        failures.push({
          kind: 'dated-reserve',
          date: item.date,
          shortfall: due.floor - have,
          id: item.id,
          label: item.label,
        });
      }
    }

    const overdueDue = overdueProtectedBy(seq, asOf);
    if (overdueDue.floor > 0) {
      const surplus = surplusOn(sim, asOf);
      const have = surplus == null ? 0 : surplus;
      if (!atLeast(have, overdueDue.floor)) {
        const named = overdueDue.items[0];
        failures.push({
          kind: 'overdue',
          date: named.date,
          shortfall: overdueDue.floor - have,
          id: named.id,
          label: named.label,
          ids: overdueDue.items.map(i => i.id),
        });
      }
    }

    if (!atLeast(leftover, enc.floor)) {
      const overdue = seq.find(i => isOverdueProtectedItem(i, asOf));
      const undated = seq.find(i => i.flexibility !== 'optional'
        && !isCashEventItem(i) && !isDatedReserve(i))
        || seq.find(i => i.flexibility !== 'optional' && !isCashEventItem(i));
      const named = overdue || undated;
      failures.push({
        kind: overdue ? 'overdue' : 'encumbered',
        date: overdue ? overdue.date : sim.end,
        shortfall: enc.floor - leftover,
        id: named ? named.id : null,
        label: named ? named.label : 'protected principal',
      });
    }

    failures.sort((a, b) => {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      const order = { buffer: 0, overdue: 1, 'dated-reserve': 2, encumbered: 3 };
      return (order[a.kind] || 9) - (order[b.kind] || 9);
    });
    return { feasible: failures.length === 0, failures, first: failures[0] || null };
  }

  function datedCommitmentFunded(sim, date, buffer) {
    if (!sim || !date) return false;
    const day = (sim.daily || []).find(d => d.date === date);
    if (!day) return false;
    return atLeast(day.balance, buffer);
  }

  function datedMargin(sim, date, buffer) {
    if (!sim || !date) return null;
    const day = (sim.daily || []).find(d => d.date === date);
    if (!day) return null;
    return day.balance - buffer;
  }

  // ON TRACK / AT RISK / FUNDING GAP for major future plans only.
  // Ordinary transactions and budget categories are not graded here.
  // Feasibility → margin → residual:
  //   ON TRACK     the authoritative/base case is jointly feasible
  //   AT RISK      base remains feasible; an explicit protected
  //                uncertainty case (a range ceiling) is not
  //   FUNDING GAP  the authoritative/base case is infeasible on this path
  // A dollar margin (surplus after protected principal) or gap travels
  // with the verdict. Weekly = 0 is not the AT RISK test.
  function majorPlans(plan, asOf, opts) {
    opts = opts || {};
    const horizon = knowledgeHorizon(plan, asOf, opts);
    const seq = fundingSequence(plan, asOf, opts);
    const income = incomeReconciliationState(plan, asOf);
    // cardCoverageState already folds in an unknown card minimum; it also
    // withholds when uncovered card purchases are unknown (cash held for them
    // cannot be measured, so no verdict can assert feasibility).
    const coverageState = cardCoverageState(plan, asOf, opts);
    // Lead ruling on #1358 (B2): an estimated card coverage walks at the lower
    // cap, so a plan could read funded earlier than the truth: no verdict.
    const coverageEstimated = cardCoverageTrust(coverageState) === 'estimated';
    const fundingUnknown = coverageState.status === 'unavailable' || coverageEstimated
      || income.status === 'unavailable'
      || scheduledAmountState(plan, asOf, horizon.end, opts).status === 'unavailable';
    const weekly = opts.weeklyVariable != null ? opts.weeklyVariable : 0;
    const masterOpts = Object.assign({}, opts, {
      horizonDays: horizon.days, viewDays: horizon.days,
    });
    const rec = simulateModel(plan, asOf, Object.assign({}, masterOpts, { weeklyVariable: weekly }));
    const leftover = leftoverAfterBuffer(rec);
    const enc = protectedEncumbered(seq, asOf);
    const fundingMargin = leftover - enc.floor;
    const uncertaintyMargin = leftover - enc.ceiling;
    const baseJoint = atLeast(leftover, enc.floor);
    const uncertaintyJoint = atLeast(leftover, enc.ceiling);
      let residualPool = leftover - enc.floor;

    return seq.map(item => {
      const floor = item.bounds ? item.bounds.floor : 0;
      const ceiling = item.bounds ? item.bounds.ceiling : 0;
      let funded = false;
      let uncertaintyFunded = false;
      let margin = fundingMargin;
      let remaining = 0;
      let verdict = 'FUNDING GAP';
      let encumbered = 0;
      // Overdue protected rows share one as-of shortfall. The number is
      // already the joint pool; this names that identity so a page cannot
      // read it as this row's private gap. No per-plan split is computed.
      let remainingIdentity = null;

      if (item.flexibility === 'optional') {
        const take = Math.max(0, Math.min(residualPool, floor));
        residualPool -= take;
        funded = atLeast(take, floor);
        uncertaintyFunded = funded;
        margin = take - floor;
        remaining = Math.max(0, floor - take);
        verdict = funded ? 'ON TRACK' : 'FUNDING GAP';
        encumbered = 0;
      } else if (isOverdueProtectedItem(item, asOf)) {
        const surplus = surplusOn(rec, asOf);
        const due = overdueProtectedBy(seq, asOf);
        const have = surplus == null ? 0 : surplus;
        const baseMargin = have - due.floor;
        const rangeMargin = have - due.ceiling;
        funded = atLeast(have, due.floor);
        uncertaintyFunded = atLeast(have, due.ceiling);
        encumbered = floor;
        if (funded && uncertaintyFunded) {
          verdict = 'ON TRACK';
          margin = rangeMargin;
          remaining = 0;
        } else if (funded) {
          verdict = 'AT RISK';
          margin = baseMargin;
          remaining = Math.max(0, -rangeMargin);
        } else {
          verdict = 'FUNDING GAP';
          margin = baseMargin;
          remaining = Math.max(0, -baseMargin);
        }
        remainingIdentity = 'joint-protected-overdue-shortfall';
      } else if (isCashEventItem(item) && item.date >= asOf) {
        // The day's protected floor is the simulation's one cash floor: the
        // buffer plus cash held for uncovered card purchases. Testing the bare
        // buffer here published ON TRACK while the joint funding margin was
        // negative.
        const dayMargin = datedMargin(rec, item.date, simulationCashFloor(rec));
        funded = datedCommitmentFunded(rec, item.date, simulationCashFloor(rec));
        uncertaintyFunded = funded;
        margin = dayMargin == null ? (funded ? 0 : -floor) : dayMargin;
        remaining = funded ? 0 : Math.max(0, -margin);
        verdict = funded ? 'ON TRACK' : 'FUNDING GAP';
        encumbered = 0;
      } else if (isDatedReserve(item)) {
        const surplus = surplusOn(rec, item.date);
        const due = datedReserveBy(seq, item.date);
        const baseMargin = surplus == null ? -due.floor : surplus - due.floor;
        const rangeMargin = surplus == null ? -due.ceiling : surplus - due.ceiling;
        funded = surplus != null && atLeast(surplus, due.floor);
        uncertaintyFunded = surplus != null && atLeast(surplus, due.ceiling);
        encumbered = floor;
        if (funded && uncertaintyFunded) {
          verdict = 'ON TRACK';
          margin = rangeMargin;
          remaining = 0;
        } else if (funded) {
          verdict = 'AT RISK';
          margin = baseMargin;
          remaining = Math.max(0, -rangeMargin);
        } else {
          verdict = 'FUNDING GAP';
          margin = baseMargin;
          remaining = Math.max(0, -baseMargin);
        }
      } else {
        encumbered = floor;
        const othersFloor = enc.floor - floor;
        const othersCeil = enc.ceiling - ceiling;
        const availableFloor = leftover - othersFloor;
        const availableCeil = leftover - othersCeil;
        funded = baseJoint;
        uncertaintyFunded = uncertaintyJoint;
        if (funded && uncertaintyFunded) {
          verdict = 'ON TRACK';
          margin = uncertaintyMargin;
          remaining = 0;
        } else if (funded) {
          verdict = 'AT RISK';
          margin = fundingMargin;
          remaining = Math.max(0, ceiling - Math.max(0, availableCeil));
        } else {
          verdict = 'FUNDING GAP';
          margin = fundingMargin;
          remaining = Math.max(0, floor - Math.max(0, availableFloor));
        }
      }

      return {
        id: item.id,
        label: item.label,
        date: item.date,
        scheduledDate: item.date,
        when: item.when,
        tripWindow: item.tripWindow || null,
        group: item.group || null,
        groupLabel: item.groupLabel || null,
        planSpendSummary: item.planSpendSummary === true,
        need: item.need,
        ...(item.commitmentCost ? { commitmentCost: item.commitmentCost } : {}),
        amountMin: item.amountMin,
        amountMax: item.amountMax,
        flexibility: item.flexibility,
        confidence: item.confidence,
        adjustable: item.adjustable,
        rank: item.rank,
        verdict,
        funded,
        encumbered,
        margin,
        remaining,
        remainingIdentity,
        fundingMargin,
        // Flexible items may yield. Non-flexible dates are never rewritten.
        deferred: !!(item.adjustable && verdict !== 'ON TRACK'),
        ...(fundingUnknown ? { verdict: null, funded: null, margin: null, remaining: null,
          fundingMargin: null, remainingIdentity: null, deferred: null,
          fundingStatus: 'unavailable',
          ...(income.status === 'unavailable' ? { fundingReason: income.reason }
            : coverageState.status === 'unavailable' && coverageState.reason ? { fundingReason: coverageState.reason }
              : coverageEstimated ? { fundingReason: coverageState.estimateReason } : {}) } : {}),
      };
    });
  }

  // Serial protection on the incumbent master cash walk. A contribution is an
  // earmark, never an event in simulate. Point payments already occur once in
  // that walk; consuming protection only changes this projection's balance.
  // The period capacity is the walk's net change with those point payments
  // added back. The first period also has the unprotected opening above the
  // buffer. This is a cash-path identity, not a sum of Road Ahead cards.
  // Later contributions are capped by their own period capacity, so a weak
  // later payday can require an earlier contribution. Daily cash headroom
  // caps carried protection between paydays.
  // All current consumers qualify the same publication against the native
  // opening and period, never against a date/window taken from the packet.
  // This selector performs no financial calculation and never borrows aliases.
  function savingsFundingPublication(publication, context = {}) {
    const asOf = context.asOf || context.advice?.defaultView?.asOf;
    const periods = Array.isArray(context.advice?.payPeriodViews) ? context.advice.payPeriodViews : [];
    const current = context.period || periods.find(row => row.timelineRole === 'current');
    const plannedValid = (packet, period) => packet.plannedRequirements == null ? packet.forecastClosing == null : (() => {
      const p = packet.plannedRequirements;
      return packet.period?.kind === 'projected' && p.source === 'Forecast.recommend.savingsFunding'
        && p.basis === 'planned-requirements-after-period-close' && p.asOf === asOf && p.currency === 'CAD'
        && p.start === period?.start && p.end === period?.end && p.actualSaved === null
        && p.actionPermission === 'not-granted' && p.moneyMovementPermission === 'not-granted'
        && Array.isArray(p.items) && Array.isArray(p.rows)
        && p.items.every(i => typeof i.key === 'string' && i.saved === null && i.actualSaved === null
          && i.forecastSaved === null && i.forecastContribution === null && i.contribution === null)
        && new Set(p.items.map(i => i.key)).size === p.items.length
        && new Set(p.rows.map(r => r.key)).size === p.rows.length
        && p.rows.every(r => Array.isArray(r.members) && r.saved === null && r.thisPeriod === null
          && r.forecastSaved === null && r.forecastContribution === null && r.actualContribution === null
          && new Set(r.members).size === r.members.length
          && r.members.every(key => p.items.some(i => i.key === key)));
    })();
    const closingValid = (packet, period) => packet.forecastClosing == null || (() => {
      const c = packet.forecastClosing;
      if (packet.period?.kind !== 'projected' || c.asOf !== asOf || c.currency !== 'CAD'
          || c.start !== period?.start || c.end !== period?.end
          || c.source !== 'Forecast.recommend.savingsFunding' || c.actualSaved !== null
          || c.actionPermission !== 'not-granted' || c.moneyMovementPermission !== 'not-granted'
          || !Array.isArray(c.items) || !Array.isArray(c.rows)) return false;
      if (c.status === 'unavailable') return c.stock === null && c.trust === 'unknown'
        && c.items.length === 0 && c.rows.length === 0
        && (c.gap == null || savingsDate(c.gap.date) && savingsCents(c.gap.shortBy) != null && c.gap.trust === 'estimated');
      // Decision 1: the reported-balance estimate must name its balance date,
      // its assumptions and the withheld verified reason.
      const estimateShape = c.nature === 'reported-balance-estimate' && savingsDate(c.balanceAsOf)
        && Array.isArray(c.assumptions) && c.assumptions.length > 0 && c.assumptions.every(a => typeof a === 'string')
        && typeof c.verifiedReason === 'string' && c.verifiedReason.length > 0;
      return c.status === 'ready' && c.trust === 'estimated'
        && (c.nature === 'if-eligible-surplus-saved' && c.verifiedReason == null || estimateShape)
        && c.cashBasis === 'opening-savings-plus-eligible-surplus-minus-goal-costs'
        && [c.stock, c.contribution, c.unallocated, c.projectedContributions, c.projectedDraws, c.projectedDeficitCoverage].every(n => savingsCents(n) != null)
        && savingsCents(c.operatingCash, true) != null && Array.isArray(c.allocations)
        && (c.gap == null || savingsDate(c.gap.date) && savingsCents(c.gap.shortBy) != null
          && savingsCents(c.gap.signedOperatingCash, true) != null && savingsCents(c.gap.cashFloor, true) != null
          && c.gap.trust === 'estimated')
        && c.items.every(i => typeof i.key === 'string' && savingsCents(i.forecastSaved) != null
          && savingsCents(i.needed) != null && i.forecastSaved <= i.needed && i.saved === null)
        && new Set(c.items.map(i => i.key)).size === c.items.length
        && c.rows.every(r => Array.isArray(r.members) && savingsCents(r.forecastSaved) != null
          && savingsCents(r.forecastContribution) != null && r.saved === null)
        && c.allocations.every(a => typeof a.id === 'string' && savingsCents(a.amount) != null);
    })();
    const valid = (packet, period) => packet?.source === 'Forecast.savingsDailyFunding'
      && savingsDate(asOf) && packet.asOf === asOf && packet.currency === 'CAD'
      && packet.actionPermission === 'not-granted' && packet.moneyMovementPermission === 'not-granted'
      && ['ready', 'unavailable'].includes(packet.status) && Array.isArray(packet.rows)
      && Array.isArray(packet.backing?.items) && Array.isArray(packet.backing?.pools)
      && closingValid(packet, period)
      && plannedValid(packet, period)
      && (packet.periodViews == null || Array.isArray(packet.periodViews))
      && (packet.schedule == null || packet.schedule.status === 'unavailable'
        || ['ready', 'funding-gap'].includes(packet.schedule.status)
          && packet.schedule.source === 'Forecast.planSpendPaydayFunding' && packet.schedule.asOf === asOf
          && [packet.schedule.paydays, packet.schedule.costs, packet.schedule.groups].every(Array.isArray))
      && (packet.status !== 'ready' || packet.period?.status === 'ready'
        && packet.period.basis === 'operating-surplus-before-proposals'
        && savingsDate(period?.start) && savingsDate(period?.end)
        && packet.period.start === period.start && packet.period.end === period.end
        && [packet.period.allocations, packet.period.cycleAllocations].every(parts => Array.isArray(parts)
          && parts.every(part => typeof part?.id === 'string' && savingsCents(part.amount) != null)));
    if (!valid(publication, current)) return null;
    if (context.periodId == null) return publication;
    const view = publication.periodViews?.find(row => row?.id === context.periodId);
    const native = periods.find(row => row?.id === context.periodId);
    if (!view || !native || view.start !== native.start || view.end !== native.end
        || view.role !== native.timelineRole) return null;
    if (view.role === 'current') return publication;
    return valid(view.packet, native) ? view.packet : null;
  }

  function planSpendPaydayFunding(plan, asOf, sim, seq, plans, incumbentAllocation, periodBasis) {
    const unavailable = reason => ({ status: 'unavailable', reason,
      source: 'Forecast.planSpendPaydayFunding', paydays: [], costs: [], gap: null });
    const unavailableWithRoster = reason => ({ ...unavailable(reason),
      costs: (Array.isArray(seq) ? seq : []).filter(row => row && row.date && row.flexibility !== 'optional')
        .map(row => ({ id: row.id, label: row.label, date: row.date,
          baseRequirement: Number.isFinite(row.bounds?.floor) ? row.bounds.floor : null,
          confidence: suppliedConfidence(row.confidence), nextContribution: null,
          projectedFullyFunded: null, protectedNow: null, contributions: [] })),
      unscheduled: (Array.isArray(seq) ? seq : []).filter(row => row && !row.date && row.flexibility !== 'optional')
        .map(row => ({ id: row.id, reason: 'cash-date-not-established' })),
    });
    const income = incomeReconciliationState(plan, asOf);
    if (income.status === 'unavailable') return unavailableWithRoster(income.reason);
    // Each contribution depends on the opening and the cash walk.
    const openingCash = openingCashState(plan);
    if (openingCash.status === 'unavailable') return unavailableWithRoster(openingCash.reason);
    if (!plan || !asOf || !sim || sim.start !== asOf || !Array.isArray(sim.daily)
        || !Array.isArray(sim.events) || !Array.isArray(seq)) {
      return unavailable('Funding plan unavailable.');
    }
    // Keep known costs and dates when the cash walk cannot support a contribution.
    if (sim.scheduledAmounts?.status === 'unavailable') {
      return unavailableWithRoster(sim.scheduledAmounts.reason);
    }
    const cardCash = sim.cardPurchaseCoverage;
    if (cardCash?.status === 'unavailable') return unavailableWithRoster(cardCash.reason);
    if (cardCash?.unresolvedArrears?.length)
      return unavailableWithRoster('Confirm whether the later card minimum includes the earlier amount still owing.');
    if (savingsCombinedPolicy(plan?.savingsEarmarks?.allocationPolicy, asOf)) seq = [...seq]
      .sort((a,b)=>(a.date||'\uffff').localeCompare(b.date||'\uffff')||a.rank-b.rank||a.id.localeCompare(b.id));
    const reserves = savingsEarmarksEnabled(plan) ? sim.reserveFunding : null;
    if (savingsEarmarksEnabled(plan) && (!reserves || reserves.status !== 'ready' || reserves.asOf !== asOf)) {
      return unavailable(reserves && reserves.reason || SAVINGS_INSTRUCTIONS_HELD);
    }
    const hasSpendingBasis = Object.hasOwn(sim, 'weeklyVariableBasis');
    const spendingBasis = sim.weeklyVariableBasis;
    if (hasSpendingBasis && (!spendingBasis
        || (spendingBasis.status !== 'calculated' && spendingBasis.status !== 'estimated'))) {
      return unavailable('Funding plan unavailable.');
    }
    const payroll = seaspanPayroll(plan);
    if (!payroll || !payroll.anchor || payroll.frequency !== 'biweekly') {
      return unavailable('Funding plan unavailable.');
    }
    const cents = amount => Math.round(Number(amount) * 100);
    const dollars = amount => amount / 100;
    const floorCents = amount => Math.floor(Number(amount) * 100 + 0.000001);
    const fromToday = periodBasis && periodBasis.get(asOf)?.fromToday === true;
    const paydayDates = occurrences(payroll, asOf, sim.end);
    // Budget may seed this same serial allocator with evidenced cash today.
    // This is a proposal date, never a fabricated payroll occurrence.
    if (fromToday && paydayDates[0] !== asOf) paydayDates.unshift(asOf);
    if (!paydayDates.length) return unavailable('Funding plan unavailable.');
    const published = new Map((plans || []).map(row => [row.id, row]));
    const candidates = seq.filter(row => row && row.date && row.date >= asOf
      && row.date <= sim.end && row.flexibility !== 'optional');
    const costs = [];
    for (const row of candidates) {
      const amount = row.bounds && row.bounds.floor;
      if (!Number.isFinite(amount) || amount < 0) {
        return unavailable('Funding plan unavailable.');
      }
      const point = row.need != null;
      const matching = point ? sim.events.filter(event => event && event.id === row.id
        && event.date === row.date && cents(-event.amount) === cents(row.need)
        && (event.kind === 'commitment' || event.kind === 'bill' || event.kind === 'reserve')) : [];
      // Full qualified relief intentionally emits no future expense. Consume
      // that native sequence publication only for an exact zero obligation;
      // zero alone, ambiguous identity, tainted relief or an unexpected event
      // cannot excuse the existing positive-payment/event reconciliation.
      const native = (plan.commitments || []).filter(c => c?.id === row.id);
      const fullyPaidWithoutEvent = amount === 0 && row.need === 0
        && row.paymentStatus === 'paid' && row.paymentRetired === false && !row.settlementUncertain
        && savingsDate(row.paidOn) && row.paidOn <= asOf
        && native.length === 1 && commitmentCashDate(native[0]) === row.date
        && savingsCents(native[0].amount) > 0 && savingsCents(native[0].amount) === savingsCents(row.linkedPaid)
        && seq.filter(candidate => candidate?.id === row.id).length === 1
        && ![...(plan.bills || []), ...(plan.budget?.categories || [])].some(c => c?.id === row.id)
        && !sim.events.some(event => event?.id === row.id && event.date === row.date);
      if (point && matching.length !== 1 && !fullyPaidWithoutEvent) {
        return unavailable('Funding plan unavailable.');
      }
      const backing = reserves && reserves.payments.find(payment => payment.id === row.id && payment.date === row.date);
      const seed = backing ? savingsCents(backing.backed) : 0;
      if (seed == null || seed > cents(amount) || seed < 0
          || seed && (!matching[0] || savingsCents(reserveFundedAmount(matching[0])) !== seed
            || matching[0].reserveFunding.asOf !== asOf
            || matching[0].reserveFunding.parts.reduce((sum, part) => sum + savingsCents(part.amount), 0) !== seed)) {
        return unavailable('Funding plan unavailable.');
      }
      costs.push({ id: row.id, label: row.label, date: row.date,
        group: row.group || null, baseRequirement: cents(amount),
        actualSaved: reserves ? seed : null,
        reserveParts: backing ? backing.parts : [],
        ceiling: row.bounds && row.bounds.ceiling != null ? cents(row.bounds.ceiling) : cents(amount),
        kind: point ? 'payment' : 'range-reserve',
        confidence: suppliedConfidence(row.confidence), verdict: (published.get(row.id) || {}).verdict || null,
        rank: row.rank });
    }
    costs.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.rank - b.rank);
    const prePayday = costs.filter(row => row.date < paydayDates[0] && row.baseRequirement > (row.actualSaved || 0));
    const schedulable = costs.filter(row => row.date >= paydayDates[0]);
    const paidOn = new Map();
    for (const cost of schedulable) {
      if (cost.kind === 'payment') paidOn.set(cost.date,
        (paidOn.get(cost.date) || 0) + cost.baseRequirement - (cost.actualSaved || 0));
    }
    const periods = paydayDates.map((date, index) => ({
      date, end: index + 1 < paydayDates.length
        ? addDays(paydayDates[index + 1], -1) : sim.end,
    }));
    let before = cents(postedHouseholdChequingCash(plan));
    if (periodBasis && paydayDates[0] > asOf) {
      const tail = sim.daily.filter(day => day.date < paydayDates[0]);
      const boundary = tail.at(-1);
      if (!boundary || !Number.isFinite(boundary.balance)
          || tail.some(day => !Number.isFinite(day.balance) || day.balance < simulationCashFloor(sim) - EPSILON)) {
        return unavailable('Funding plan unavailable.');
      }
      // The partial current cycle has already consumed cash. Its change is
      // not the next full period's income, allowance or contribution basis.
      before = cents(boundary.balance);
    }
    let paidCumulative = 0;
    let dueCumulative = 0;
    for (let i = 0; i < periods.length; i++) {
      const period = periods[i];
      const days = sim.daily.filter(day => day.date >= period.date && day.date <= period.end);
      if (!days.length) return unavailable('Funding plan unavailable.');
      let paidHere = 0;
      let upper = Infinity;
      let upperDate = null;
      for (const day of days) {
        const paid = paidOn.get(day.date) || 0;
        paidHere += paid;
        paidCumulative += paid;
        // S is cumulative contributions; S - paidCumulative is the
        // protection still held on this day. Reserve protection has no
        // economic payment and therefore is never added to paidCumulative.
        const dayUpper = floorCents(day.balance - simulationCashFloor(sim)) + paidCumulative;
        if (dayUpper < upper) { upper = dayUpper; upperDate = day.date; }
      }
      const endCash = cents(days[days.length - 1].balance);
      const fresh = endCash - before + paidHere;
      period.capacity = Math.max(0, i === 0
        ? fresh + before - cents(simulationCashFloor(sim)) : fresh);
      if (periodBasis) {
        const basis = periodBasis.get(period.date);
        if (!basis || basis.end !== period.end || !Number.isFinite(basis.capacity)
            || Math.abs(fresh - cents(basis.walkCapacity ?? basis.capacity)) > 1) {
          // Kept verbatim: captured period-history records carry this reason
          // text and test-private-period-history-completeness pins it.
          return unavailable('The funding cash walk does not reconcile to the selected Budget period.');
        }
        // Future rows assign period income. Only the explicit from-today
        // seed can assign evidenced opening cash; neither invents savings.
        period.capacity = Math.max(0, cents(basis.capacity));
      }
      period.cashUpper = upper;
      period.cashUpperDate = upperDate;
      period.paymentTotal = paidHere;
      before = endCash;
      for (const cost of schedulable) {
        if (cost.date >= period.date && cost.date <= period.end) dueCumulative += cost.baseRequirement - (cost.actualSaved || 0);
      }
      period.dueCumulative = dueCumulative;
    }
    // Reserve the incumbent undated protected floor at the horizon end.
    // Undated rows themselves receive no invented payday or allocation.
    const undatedFloor = seq.filter(row => row && !row.date
      && row.flexibility !== 'optional').reduce((sum, row) =>
      sum + cents(row.bounds && row.bounds.floor || 0), 0);
    const lastPeriod = periods[periods.length - 1];
    const endingUpper = floorCents(sim.ending - simulationCashFloor(sim)) + paidCumulative - undatedFloor;
    if (endingUpper < lastPeriod.cashUpper) {
      lastPeriod.cashUpper = endingUpper;
      lastPeriod.cashUpperDate = sim.end;
    }

    // Backward latest-feasible lower envelope. L[i] is the least cumulative
    // protection required by this payday if every later payday contributes
    // up to its own cash-path capacity. Forward differences are therefore
    // minimum-now; lowering a positive difference makes a future deadline
    // miss even with maximum subsequent contributions.
    let later = 0;
    for (let i = periods.length - 1; i >= 0; i--) {
      const nextCapacity = i + 1 < periods.length ? periods[i + 1].capacity : 0;
      periods[i].minimumCumulative = Math.max(periods[i].dueCumulative, later - nextCapacity, 0);
      later = periods[i].minimumCumulative;
    }
    const allocated = new Map(costs.map(cost => [cost.id, cost.actualSaved || 0]));
    const active = new Map(costs.map(cost => [cost.id, 0]));
    const fullyFundedOn = new Map();
    for (const cost of costs) if (reserves && cost.actualSaved === cost.baseRequirement) fullyFundedOn.set(cost.id, asOf);
    const rows = [];
    let cumulative = 0;
    let protectedBalance = 0;
    let gap = null;
    // Captured live-row trust: the live contribution is one leg of the
    // serial funding-status figures, so its trust feeds fundingTrust below.
    let liveRowTrust = null;
    for (const period of periods) {
      const required = Math.max(0, period.minimumCumulative - cumulative);
      const available = Math.max(0, Math.min(period.capacity, period.cashUpper - cumulative));
      const contribution = Math.min(required, available);
      // Validate each proposed prefix against ALL known later cash limits,
      // including beyond the first protected gap where the allocator stops.
      // This is a publication guard, not a redistribution or priority policy.
      const operatingBarrier = fromToday && cumulative + contribution > 0
        && periods.find(later => later.date >= period.date
          && cumulative + contribution > later.cashUpper);
      if (operatingBarrier) return unavailable(
        'Known operating cash needs on ' + operatingBarrier.cashUpperDate + ' leave earlier proposals $'
        + dollars(cumulative + contribution - operatingBarrier.cashUpper).toFixed(2)
        + ' short of the protected $' + Number(simulationCashFloor(sim)).toFixed(2)
        + ' cash floor. From-today contributions are unavailable until this operating gap is resolved.');
      if (cumulative > period.cashUpper && !gap) {
        gap = { payday: period.date, required: dollars(cumulative),
          available: dollars(Math.max(0, period.cashUpper)),
          shortBy: dollars(cumulative - period.cashUpper),
          affected: schedulable.filter(cost => (active.get(cost.id) || 0) > 0)
            .map(cost => cost.id), cashDate: period.date };
      }
      if (required > available && !gap) {
        let maximum = cumulative + available;
        let binding = periods.findIndex(candidate => candidate === period);
        for (let j = binding; j < periods.length; j++) {
          if (j > binding) maximum += periods[j].capacity;
          if (maximum < periods[j].dueCumulative) { binding = j; break; }
        }
        const deadline = periods[binding].end;
        const affected = schedulable.filter(cost => cost.date <= deadline
          && (allocated.get(cost.id) || 0) < cost.baseRequirement).map(cost => cost.id);
        gap = { payday: period.date, required: dollars(required),
          available: dollars(available), shortBy: dollars(required - available),
          affected, cashDate: schedulable.find(cost => affected.includes(cost.id))?.date || null };
      }
      const openingProtected = protectedBalance;
      protectedBalance += contribution;
      cumulative += contribution;
      let left = contribution;
      const allocations = [];
      // On the live payday, the incumbent paydayAllocation is already the
      // named authority for these same dollars. Reuse its attribution rather
      // than issuing a second FIFO instruction for the current payday.
      // The incumbent authority has two parts: named futureCosts allocations
      // (ordinary commitments) and the calculated protectedPath (reserve-
      // planning / yearly-bill protection via the cash path). Both must
      // reconcile to the schedule contribution; neither may be double-counted.
      const isLivePayday = !periodBasis && period.date === asOf && incumbentAllocation
        && Array.isArray(incumbentAllocation.futureCosts);
      const incumbentParts = isLivePayday
        ? incumbentAllocation.futureCosts.filter(part => part && Number(part.allocated) > EPSILON
          && allocated.has(part.id)) : [];
      const incumbentTotal = incumbentParts.reduce((sum, part) => sum + cents(part.allocated), 0);
      const pathAllocated = isLivePayday && incumbentAllocation.protectedPath
        && incumbentAllocation.protectedPath.status === 'calculated'
        ? cents(incumbentAllocation.protectedPath.allocated || 0) : 0;
      // Determine only the portion of protectedPath attributable to this
      // payday's schedulable Plan Spend costs: the schedule contribution
      // minus the incumbent named allocation. protectedPath is a general
      // cash-protection authority (target buffer, pending debits, reserve
      // and yearly-bill protection) — not a Plan-Spend-only bucket — so the
      // whole amount must never be assigned to Plan Spend merely because a
      // schedulable cost exists. The attributable portion must be
      // non-negative (a negative value means the incumbent named allocation
      // already exceeds the schedule contribution) and must not exceed what
      // the incumbent actually protects via the path (otherwise the schedule
      // needs cash the incumbent does not protect). Both violations fail
      // closed. The attribution loop below then proves the portion lands on
      // real schedulable Plan Spend costs; any unattributable remainder
      // fails closed as well.
      const incumbentIds = new Set(incumbentParts.map(part => part.id));
      const expectedPath = contribution - incumbentTotal;
      // Forecast-owned non-overlapping decomposition of the live payday's
      // protectedPath keep-in-chequing hold. The schedule contribution is
      // the Plan-Spend-attributable part (named incumbent parts plus the
      // path-attributable portion); nonPlanSpendProtected is the rest of
      // that hold (pending debits, reserve / yearly-bill protection,
      // buffer-path needs) — never Plan Spend money. The page reprints
      // both; it must never derive one from the other by subtraction.
      let pathForPlanSpend = 0;
      if (incumbentParts.length || pathAllocated > 0) {
        if (expectedPath < 0 || expectedPath > pathAllocated) {
          return unavailable('Funding plan unavailable.');
        }
        pathForPlanSpend = expectedPath;
        for (const part of incumbentParts) {
          const cost = schedulable.find(row => row.id === part.id);
          const amount = cents(part.allocated);
          if (!cost || amount > cost.baseRequirement - allocated.get(cost.id)) {
            return unavailable('Funding plan unavailable.');
          }
          allocated.set(cost.id, allocated.get(cost.id) + amount);
          active.set(cost.id, active.get(cost.id) + amount);
          left -= amount;
          allocations.push({ id: cost.id, label: cost.label, amount: dollars(amount) });
          if (allocated.get(cost.id) === cost.baseRequirement) fullyFundedOn.set(cost.id, period.date);
        }
        // Attribute the protected-path remainder in schedule order, capped at
        // each cost's remaining base requirement, skipping costs already
        // satisfied by the incumbent named allocation. No dollar twice.
        // Costs in the incumbent are the incumbent's authority; the path
        // remainder belongs to the other schedulable costs.
        let pathLeft = pathForPlanSpend;
        for (const cost of schedulable) {
          if (pathLeft <= 0) break;
          if (incumbentIds.has(cost.id)) continue;
          const remainingNeed = cost.baseRequirement - allocated.get(cost.id);
          if (remainingNeed <= 0) continue;
          const amount = Math.min(pathLeft, remainingNeed);
          allocated.set(cost.id, allocated.get(cost.id) + amount);
          active.set(cost.id, active.get(cost.id) + amount);
          left -= amount;
          pathLeft -= amount;
          allocations.push({ id: cost.id, label: cost.label, amount: dollars(amount) });
          if (allocated.get(cost.id) === cost.baseRequirement) fullyFundedOn.set(cost.id, period.date);
        }
        if (pathLeft > 0) {
          return unavailable('Funding plan unavailable.');
        }
        const namedSum = allocations.reduce((sum, row) => sum + cents(row.amount), 0);
        if (namedSum !== contribution) {
          return unavailable('Funding plan unavailable.');
        }
      } else {
        const serial = serialFundingAllocations(schedulable, allocated, left);
        left = serial.remaining;
        for (const part of serial.allocations) {
          const cost = schedulable.find(row => row.id === part.id);
          active.set(cost.id, active.get(cost.id) + cents(part.amount));
          allocations.push(part);
          if (allocated.get(cost.id) === cost.baseRequirement) fullyFundedOn.set(cost.id, period.date);
        }
      }
      const afterPayday = protectedBalance;
      const payments = [];
      for (const cost of schedulable) {
        if (cost.kind !== 'payment' || cost.date < period.date || cost.date > period.end) continue;
        const operatingPayment = cost.baseRequirement - (cost.actualSaved || 0);
        const consumed = Math.min(operatingPayment, active.get(cost.id) || 0);
        active.set(cost.id, (active.get(cost.id) || 0) - consumed);
        protectedBalance -= consumed;
        payments.push({ id: cost.id, label: cost.label, date: cost.date,
          amount: dollars(cost.baseRequirement), protectedConsumed: dollars(consumed),
          ...(reserves ? { reserveFunded: dollars(cost.actualSaved), operatingPayment: dollars(operatingPayment), reserveParts: cost.reserveParts } : {}) });
        if (consumed < operatingPayment && !gap) {
          gap = { payday: period.date, required: dollars(operatingPayment),
            available: dollars(consumed), shortBy: dollars(operatingPayment - consumed),
            affected: [cost.id], cashDate: cost.date };
        }
      }
      // Live-row trust (AMANDA SLICE 1): the live row's figures are only as
      // strong as their weakest input. Captured for fundingTrust below —
      // the live contribution is one leg of the serial funding figures.
      // At most one live payday exists.
      const rowTrust = isLivePayday ? trajectoryWeakerStatus(
        (incumbentAllocation && incumbentAllocation.paydayShellTrust
          && incumbentAllocation.paydayShellTrust.available) || 'calculated',
        trajectoryEventsStatus(incumbentParts),
        trajectoryEventsStatus(
          (sim.events || []).filter(e => e && e.kind === 'income'))) : null;
      if (isLivePayday) liveRowTrust = rowTrust;
      rows.push({ payday: period.date, through: period.end,
        capacity: dollars(period.capacity), cashCapacity: dollars(Math.max(0, period.cashUpper - (cumulative - contribution))),
        required: dollars(required), contribution: dollars(contribution), allocations,
        // The live payday's protectedPath hold, decomposed by Forecast:
        // contribution is the Plan-Spend-attributable part, and
        // nonPlanSpendProtected is the non-overlapping remainder of that
        // same hold. Null on non-live rows, where the concept does not
        // apply. Unknown is not $0.
        nonPlanSpendProtected: isLivePayday ? dollars(pathAllocated - pathForPlanSpend) : null,
        // Trust tag for the payday instruction shell (AMANDA SLICE 1): the
        // live row's figures (contribution, named allocations,
        // nonPlanSpendProtected) are only as strong as their weakest input
        // — the incumbent allocation's income trust (which already detects
        // the 2027 Dale-payroll projection), the named allocation parts'
        // confidences, and the walk's income confidences. Null on non-live
        // rows, where the concept does not apply. This stamp is NOT the
        // authority for the serial funding-status figures
        // (protectedAfterPayday, stillToFund, funding gap) — those carry
        // schedule.fundingTrust (AMANDA SLICE 4 P1 repair).
        trust: rowTrust,
        openingProtected: dollars(openingProtected), protectedAfterPayday: dollars(afterPayday),
        payments, protectedAfterPayments: dollars(protectedBalance),
        stillToFund: dollars(schedulable.reduce((sum, cost) =>
          sum + cost.baseRequirement - (allocated.get(cost.id) || 0), 0)) });
      if (gap) break;
    }
    const costPublication = costs.map(cost => {
      const contributions = rows.flatMap(row => row.allocations
        .filter(allocation => allocation.id === cost.id)
        .map(allocation => ({ payday: row.payday, amount: allocation.amount })));
      return { id: cost.id, label: cost.label, date: cost.date,
        kind: cost.kind, group: cost.group, baseRequirement: dollars(cost.baseRequirement),
        ceiling: dollars(cost.ceiling), uncertaintyAdditional: dollars(Math.max(0, cost.ceiling - cost.baseRequirement)),
        protectedNow: cost.actualSaved == null ? null : dollars(cost.actualSaved),
        ...(reserves ? { actualSaved: savingsCombinedPolicy(plan?.savingsEarmarks?.allocationPolicy, asOf) ? null : dollars(cost.actualSaved),
          backingBasis: savingsCombinedPolicy(plan?.savingsEarmarks?.allocationPolicy, asOf) ? 'policy-derived-observed-backing' : 'confirmed-assignment',
          reserveParts: cost.reserveParts } : {}),
        protectedAfterNextPayday: contributions.length && rows.length
          && contributions[0].payday === rows[0].payday ? contributions[0].amount : 0,
        stillToFund: dollars(cost.baseRequirement - (cost.actualSaved || 0)),
        remainingAfterSchedule: dollars(cost.baseRequirement - (allocated.get(cost.id) || 0)),
        nextContribution: contributions[0] || null,
        contributions,
        projectedFullyFunded: fullyFundedOn.get(cost.id) || null,
        verdict: cost.verdict, confidence: cost.confidence,
      };
    });
    const groups = [];
    const seenGroups = new Set();
    for (const item of seq) {
      if (!item || !item.planSpendSummary || !item.group || seenGroups.has(item.group)) continue;
      seenGroups.add(item.group);
      const members = costPublication.filter(cost => cost.group === item.group);
      if (!members.length) continue;
      const groupContributions = rows.map(row => ({
        payday: row.payday,
        amount: roundCent(row.allocations.filter(a => members.some(m => m.id === a.id))
          .reduce((sum, a) => sum + a.amount, 0)),
      })).filter(row => row.amount > 0);
      groups.push({ id: item.group, label: item.groupLabel || item.label,
        members: members.map(member => member.id),
        ...(reserves ? { actualSaved: members.every(member => member.actualSaved != null)
          ? roundCent(members.reduce((sum, member) => sum + member.actualSaved, 0)) : null,
          backingBasis: members.every(member => member.backingBasis === 'policy-derived-observed-backing')
            ? 'policy-derived-observed-backing' : 'confirmed-assignment' } : {}),
        baseRequirement: roundCent(members.reduce((sum, member) => sum + member.baseRequirement, 0)),
        protectedNow: reserves ? roundCent(members.reduce((sum, member) => sum + member.protectedNow, 0)) : null,
        stillToFund: roundCent(members.reduce((sum, member) => sum + member.stillToFund, 0)),
        nextContribution: groupContributions[0] || null,
        projectedFullyFunded: members.every(member => member.projectedFullyFunded)
          ? members.map(member => member.projectedFullyFunded).sort().at(-1) : null,
      });
    }
    return { status: gap || prePayday.length ? 'funding-gap' : 'ready',
      source: 'Forecast.planSpendPaydayFunding', asOf,
      ...(hasSpendingBasis ? { weeklyVariableBasis: Object.assign({}, spendingBasis) } : {}),
      openingProtected: null, projectionOpeningProtected: 0,
      identity: 'cash-walk-period-capacity; latest-feasible cumulative protection',
      // Trust authority for the funding-status figures (AMANDA SLICE 4 P1
      // repair): protectedAfterPayday, stillToFund, and the funding-gap
      // shortfall/status path are serial schedule outputs — a future
      // estimated planned cost can pull a contribution forward or drive a
      // future gap, so the live row's Slice 1 stamp must not be reused for
      // them. Weakest of every dated planned cost's confidence, the undated
      // protected floor's confidence, cash-walk income and pending bill holds, and
      // the live row's own trust (identity 'calculated' when no live row
      // exists, since the incumbent leg then does not apply). plan.js
      // reprints this tag only; it never derives trust page-side. A supplied
      // secondary spending basis is another input to this same weakest trust.
      ...(() => {
        const terms = [
          trajectoryEventsStatus(costs),
          trajectoryEventsStatus(seq.filter(row => row && !row.date && row.flexibility !== 'optional')),
          plannedCostTrustWordStatus(costs.concat(seq.filter(row => row && !row.date && row.flexibility !== 'optional'))),
          trajectoryEventsStatus((sim.events || []).filter(e => e && (e.kind === 'income' || e.pendingBillHold))),
          liveRowTrust || 'calculated',
          hasSpendingBasis ? spendingBasis.status : 'calculated'];
        // Lead dispatch 2026-11-18 (Dale): an unconfirmed card-payment
        // destination makes every figure on this card coverage an estimate.
        // The same trust without that term says whether card coverage is the
        // estimate's only cause (Dale, 2026-11-18: the page then shows the
        // bank data's date instead of the estimate word).
        // Published only under a card estimate, so every other schedule's
        // shape is unchanged.
        const card = cardCoverageTrust(sim.cardPurchaseCoverage);
        return { fundingTrust: trajectoryWeakerStatus(...terms, card),
          ...(card === 'estimated' ? { fundingTrustExceptCard: trajectoryWeakerStatus(...terms) } : {}) };
      })(),
      paydays: rows, gap: gap || (prePayday.length ? (() => {
        const overdueRequirement = prePayday.reduce((sum, row) => sum + row.baseRequirement - (row.actualSaved || 0), 0);
        return {
          payday: null, cashDate: prePayday.map(row => row.date).sort()[0],
          required: dollars(overdueRequirement), available: 0,
          shortBy: dollars(overdueRequirement), affected: prePayday.map(row => row.id),
        };
      })() : null),
      // These uniquely matched native payments occur before the first future
      // payday. No future contribution can fund them; their observed reserve
      // component remains a draw from current stock, not a missing schedule row.
      ...(savingsCombinedPolicy(plan?.savingsEarmarks?.allocationPolicy, asOf) ? {
      currentPayments: costs.filter(cost => cost.kind === 'payment' && cost.date < paydayDates[0])
        .map(cost => ({ id: cost.id, label: cost.label, date: cost.date,
          amount: dollars(cost.baseRequirement), protectedConsumed: 0,
          ...(reserves ? { reserveFunded: dollars(cost.actualSaved),
            operatingPayment: dollars(cost.baseRequirement - cost.actualSaved), reserveParts: cost.reserveParts } : {}) })),
      } : {}),
      costs: costPublication, groups,
      unscheduled: seq.filter(row => row && !row.date).map(row => ({
        id: row.id, reason: 'cash-date-not-established', when: row.when || null,
      })),
    };
  }

  function facilityCapacity(facility, opts) {
    if (!facility) return 0;
    // Unknown pending is not $0. Posted room is not usable capacity. #1884: nor is a limit beside an unreadable balance.
    if (pendingUnknown(facility) || knownAmount(facility.balance) === null) return 0;
    const used = openingBalance(facility);
    const headroom = Math.max(0, (Number(facility.limit) || 0) - used);
    if (opts && opts.plannedDebtMax != null && isFinite(Number(opts.plannedDebtMax))) {
      return Math.max(0, Math.min(headroom, Number(opts.plannedDebtMax)));
    }
    return headroom;
  }

  function plannedDebtPurposeIds(opts) {
    const ids = [];
    if (Array.isArray(opts.plannedDebtPurposes)) ids.push.apply(ids, opts.plannedDebtPurposes);
    if (opts.plannedDebtPurpose) ids.push(opts.plannedDebtPurpose);
    return new Set(ids.filter(Boolean));
  }

  function plannedDebtAuthorizedAmount(opts, id) {
    if (!opts || !id) return null;
    const map = opts.plannedDebtAmounts;
    if (map && Object.prototype.hasOwnProperty.call(map, id) && map[id] != null) {
      const n = Number(map[id]);
      if (isFinite(n) && n > 0) return n;
    }
    return null;
  }

  // Planned borrowing is opt-in. Default invents neither permission nor a
  // facility. Naming the HELOC still has to be explicit; this function will
  // not treat a draw as the default cash path. Remaining August HELOC cash
  // impact is answered in Q19 and is not a planned-debt default.
  // A permitted draw is purpose-specific, capped by facility capacity, and
  // inserted into the same Forecast projection as proceeds, interest from
  // the draw date, and required repayment cash flows. An owner-authorized
  // amount may finance a named purpose even when the cash path is already
  // feasible; a cash shortfall is one reason, not the only one. Feasible
  // means a repayment cadence is supplied, the post-financing walk still
  // holds the protected plan, and the named facility never crosses its
  // limit on that walk — not only that the ending balance is under.
  function plannedDebt(plan, asOf, opts) {
    opts = opts || {};
    const denied = {
      permitted: false, borrowed: 0, facilityId: null, interest: 0,
      repayment: null, items: [], draws: [], feasible: false, capacity: 0,
    };
    if (!opts.allowPlannedDebt) return denied;
    const income = incomeReconciliationState(plan, asOf);
    if (income.status === 'unavailable') return { ...denied, status: 'unavailable',
      reason: income.reason, permitted: null, borrowed: null, interest: null,
      feasible: null, capacity: null };
    // Lead ruling on #1358 (B2): no planned borrowing on an estimated card coverage.
    const debtCoverage = cardCoverageState(plan, asOf, opts);
    if (cardCoverageTrust(debtCoverage) === 'estimated') return { ...denied, status: 'unavailable',
      reason: debtCoverage.estimateReason, permitted: null, borrowed: null, interest: null,
      feasible: null, capacity: null };

    const facilityId = opts.plannedDebtFacility || null;
    const debts = withCardBalanceFreshness(opts.debts || [], plan, asOf);
    const facility = facilityId ? debts.find(d => d.id === facilityId) : null;
    if (facility && knownAmount(facility.balance) === null) return { ...denied, status: 'unavailable', reason: 'facility-balance-unknown', facilityId, permitted: null, borrowed: null, interest: null, feasible: null, capacity: null, endingBalance: null }; // #1884: an unreadable facility balance (the knownAmount rule) leaves its room, any draw and the ending verdict unknown, decided before any draw is sized
    const capacity = facilityCapacity(facility, opts);
    const plans = opts.majorPlans || majorPlans(plan, asOf, opts);
    const purposes = plannedDebtPurposeIds(opts);
    const named = plans.filter(p => purposes.has(p.id));
    const gapItems = plans.filter(p => p.verdict === 'FUNDING GAP' && p.remaining > 0)
      .map(p => ({ id: p.id, remaining: p.remaining, date: p.date, label: p.label }));

    if (!facility) {
      return {
        permitted: true, borrowed: 0, facilityId, interest: 0, repayment: null,
        items: gapItems, draws: [], feasible: false, capacity: 0, endingBalance: null,
      };
    }

    let remainingCap = capacity;
    const seq = fundingSequence(plan, asOf, opts);
    const overdueProtected = overdueProtectedBy(seq, asOf);
    const overdueProtectedIds = new Set(overdueProtected.items.map(item => item.id));
    const overdueFloorById = new Map();
    for (const item of overdueProtected.items) {
      overdueFloorById.set(item.id, item.bounds ? item.bounds.floor : 0);
    }
    // majorPlans reports the joint protected overdue remaining on every
    // protected overdue row. Automatic draws consume that shared shortfall
    // once, but only up to the base floors of the named auto-eligible
    // protected overdue purposes. Naming A does not authorize financing B.
    // Optional residual purposes are not in this set and keep independent
    // remaining. Explicit amounts still occur exactly as authorized, and a
    // draw that belongs to the protected overdue pool reduces the shared
    // remainder before any auto-sized draw is added.
    let protectedOverdueAutoLeft = 0;
    for (const p of plans) {
      if (overdueProtectedIds.has(p.id) && p.verdict === 'FUNDING GAP' && p.remaining > 0) {
        protectedOverdueAutoLeft = p.remaining;
        break;
      }
    }
    let namedAutoProtectedFloor = 0;
    for (const g of named) {
      if (!overdueProtectedIds.has(g.id)) continue;
      if (plannedDebtAuthorizedAmount(opts, g.id) != null) continue;
      namedAutoProtectedFloor += overdueFloorById.get(g.id) || 0;
    }
    protectedOverdueAutoLeft = Math.min(protectedOverdueAutoLeft, namedAutoProtectedFloor);
    const draws = [];
    const takeDraw = (g, want) => {
      const amount = Math.min(want, remainingCap);
      if (!(amount > 0)) return 0;
      const date = g.date && g.date >= asOf ? g.date : asOf;
      draws.push({ id: g.id, amount, date, purpose: g.label || g.id });
      remainingCap -= amount;
      return amount;
    };
    for (const g of named) {
      const authorized = plannedDebtAuthorizedAmount(opts, g.id);
      if (authorized == null) continue;
      const amount = takeDraw(g, authorized);
      if (overdueProtectedIds.has(g.id)) {
        protectedOverdueAutoLeft = Math.max(0, protectedOverdueAutoLeft - amount);
      }
    }
    for (const g of named) {
      if (plannedDebtAuthorizedAmount(opts, g.id) != null) continue;
      let want = 0;
      if (overdueProtectedIds.has(g.id)) {
        const purposeFloor = overdueFloorById.get(g.id) || 0;
        want = Math.min(protectedOverdueAutoLeft, purposeFloor);
      } else if (g.verdict === 'FUNDING GAP' && g.remaining > 0) {
        want = g.remaining;
      }
      const amount = takeDraw(g, want);
      if (overdueProtectedIds.has(g.id)) {
        protectedOverdueAutoLeft = Math.max(0, protectedOverdueAutoLeft - amount);
      }
    }
    const borrowed = draws.reduce((s, d) => s + d.amount, 0);
    const horizon = knowledgeHorizon(plan, asOf, opts);
    const rate = Number(facility.rate) || 0;

    const monthlyPayment = opts.plannedDebtPayment != null ? Number(opts.plannedDebtPayment) : null;
    let months = null;
    const plannedFlows = [];
    if (monthlyPayment > 0 && borrowed > 0) {
      const r = rate / 100 / 12;
      if (r <= 0) months = Math.ceil(borrowed / monthlyPayment);
      else {
        const factor = 1 - (r * borrowed) / monthlyPayment;
        months = factor <= 0 ? null : Math.ceil(-Math.log(factor) / Math.log(1 + r));
      }
      const firstDraw = draws.reduce((min, d) => d.date < min ? d.date : min, draws[0].date);
      const startPay = addDays(firstDraw, 1);
      const day = Number(firstDraw.split('-')[2]) || 15;
      const payDates = monthlyDates(day, startPay, horizon.end, startPay);
      const limit = months != null ? Math.min(months, payDates.length) : payDates.length;
      for (let i = 0; i < limit; i++) {
        plannedFlows.push({
          date: payDates[i],
          amount: -monthlyPayment,
          label: 'Planned debt repayment',
          id: 'planned-debt-repay-' + i,
          debtId: facility.id,
        });
      }
    }

    const injections = (opts.injections || []).concat(draws.map(d => ({
      date: d.date,
      amount: d.amount,
      debtId: facility.id,
      label: 'Planned draw — ' + d.purpose,
      id: 'planned-debt-' + d.id,
    })));
    const walkOpts = Object.assign({}, opts, {
      horizonDays: horizon.days, viewDays: horizon.days,
      debtHorizonDays: horizon.days,
      weeklyVariable: opts.weeklyVariable != null ? opts.weeklyVariable : 0,
      injections, plannedFlows, debts,
    });
    const post = simulateModel(plan, asOf, walkOpts);
    const hasCadence = monthlyPayment > 0 && plannedFlows.length > 0;
    const debtWalk = projectDebts(plan, debts, asOf, walkOpts);
    const state = debtWalk.byId && debtWalk.byId[facility.id];
    const baseWalk = projectDebts(plan, debts, asOf, Object.assign({}, walkOpts, {
      injections: opts.injections || [], plannedFlows: [],
    }));
    const baseState = baseWalk.byId && baseWalk.byId[facility.id];
    // ATLAS-077 (consolidated closure, family 4): the facility's
    // published ending state can be withheld — projectDebts nulls a
    // tainted debt's balance and interest when a scheduled amount
    // the walk depends on is unknown (an unknown capitalisation on
    // the facility, say). Claims derived from those fields qualify
    // with them: interest computed from a withheld figure is not 0,
    // and a limit verdict read off a withheld balance is not
    // feasible — the same fixture that publishes ending 950 as
    // feasible at capitalisation 0 publishes ending 5950 as
    // infeasible at 5000, so the unknown case can state neither.
    // Null is this function's own representation for an unknowable
    // planned-debt answer (the income-unavailable return above).
    // Known inputs and independent outputs — permitted, borrowed,
    // capacity, draws, the repayment cadence — are untouched, and
    // recommend.plannedDebt embeds this same object, so both
    // surfaces qualify together.
    const endingUnknown = !state || state.balance == null;
    const interest = (!state || !baseState || state.interest == null
      || baseState.interest == null)
      ? null : state.interest - baseState.interest;
    const endingBalance = state ? state.balance : null;
    const crossedLimit = !!(state && state.firstOver);
    const endingOver = facility.limit != null && state && state.balance > facility.limit + EPSILON;
    const withinLimit = !crossedLimit && !endingOver;
    const protectedOk = protectedPlanCheck(plan, asOf, Object.assign({}, walkOpts, {
      seq, sim: post,
    })).feasible;
    const cashOk = borrowed > 0 && protectedOk;
    const feasible = endingUnknown ? null : (hasCadence && cashOk && withinLimit);

    return {
      permitted: true,
      borrowed,
      facilityId: facility.id,
      rate,
      capacity,
      interest,
      endingBalance,
      draws,
      feasible,
      repayment: {
        facilityId: facility.id,
        monthlyPayment,
        months,
        flows: plannedFlows.length,
        path: hasCadence
          ? 'stated monthly repayment on the named facility, from each draw date'
          : 'amount borrowed is known; no repayment cadence was supplied',
      },
      items: draws.map(d => ({ id: d.id, remaining: d.amount, date: d.date })),
    };
  }

  /* ---------------------------------------------------- budget recommender */
  // The largest weekly variable spend, to the nearest $5, that keeps the
  // protected plan feasible: cash buffer, overdue protected point amounts
  // and overdue dated-range floors against as-of surplus, still-encumbered
  // principal, and every still-future dated-reserve deadline. Same
  // predicate as planned-debt validation.
  // Monotonic in W, so binary search is exact.
  const CALENDAR_MONTH_DAYS = 365.25 / 12;
  function roundCent(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  // Essential monthly need from incumbent budget classifications. Owner
  // target wins, then current-regime, matching budgetBreakdown. Dated bills
  // are not included — they sit in required obligations. No new taxonomy.
  // Categories with nothing left after dated netting are omitted: they are
  // not a second copy of a bill already reserved as an obligation.
  function essentialNeedBreakdown(plan, periods, opts) {
    const items = [];
    if (periods) {
      const bd = budgetBreakdown(plan, periods, opts || {});
      if (bd && Array.isArray(bd.categories)) {
        for (const c of bd.categories) {
          if (!c || c.class !== 'essential') continue;
          const monthly = roundCent((Number(c.planned) || 0) + (Number(c.reserved) || 0));
          if (!(monthly > EPSILON)) continue;
          items.push({
            id: c.id,
            label: c.label,
            monthly,
            dated: c.dated,
            source: c.source || null,
          });
        }
        // A withheld Other target (budgetBreakdown withheldReason) is not
        // a $0 need: the monthly need is unknown and the state rides on
        // the result so the allocation withholds instead of dropping it.
        const withheldRow = bd.categories.find(c => c && c.withheldReason);
        if (withheldRow) {
          return { monthly: null, items, withheld: budgetTargetWithheldState(withheldRow.withheldReason) };
        }
        for (const c of (plan.budget && plan.budget.categories) || []) {
          if (c && c.class === 'essential' && c.ledgerTargetUnavailable) {
            return { monthly: null, items, withheld: budgetTargetWithheldState('ledger-budget-unavailable') };
          }
        }
        return {
          monthly: Number(bd.essentialMonthly) || 0,
          items,
        };
      }
    }
    let monthly = 0;
    let withheldReason = null;
    const targetDate = opts && (opts.budgetTargetAsOf || opts.asOf) || plan.opening && plan.opening.asOf;
    for (const c of (plan.budget && plan.budget.categories) || []) {
      if (!c || c.class !== 'essential') continue;
      // A withheld Other target makes the total unknown; the other
      // categories' items are still collected, whatever their order.
      const reason = c.ledgerTargetUnavailable ? 'ledger-budget-unavailable'
        : monthlyOtherTargetWithheldReason(c, targetDate);
      if (reason) { withheldReason = withheldReason || reason; continue; }
      let amount = 0;
      let source = null;
      const targetMonthly = ownerTargetMonthly(c, targetDate);
      if (targetMonthly != null) {
        amount = targetMonthly;
        source = 'owner-target';
      } else if (c.currentMonthly != null) {
        amount = Number(c.currentMonthly) || 0;
        source = 'current-regime';
      }
      if (!(amount > EPSILON)) continue;
      monthly += amount;
      items.push({
        id: c.id,
        label: c.label,
        monthly: roundCent(amount),
        source,
      });
    }
    if (withheldReason) return { monthly: null, items, withheld: budgetTargetWithheldState(withheldReason) };
    return { monthly, items };
  }
  function essentialMonthlyNeed(plan, periods, opts) {
    return essentialNeedBreakdown(plan, periods, opts).monthly;
  }
  function paydaySettlementState(date, asOf) {
    if (date && asOf && date >= asOf) return 'upcoming';
    return 'unverified';
  }

  function uniquePaydayDates(events, asOf, floor) {
    const out = [];
    const seen = new Set();
    for (const e of events || []) {
      if (e.kind !== 'income' || !(e.amount >= floor) || e.date < asOf) continue;
      if (seen.has(e.date)) continue;
      seen.add(e.date);
      out.push(e.date);
    }
    return out;
  }

  // Closed labels from provider category identity, not merchant guessing.
  // Lunch Money's transfer/payment category and equivalent names are
  // account-to-account movement, not household category spending.
  const TRANSFER_CATEGORY_LABELS = new Set([
    'transfer',
    'payment',
    'payment, transfer',
    'credit card payment',
    'cc payment',
  ]);

  // Seaspan payday cycle is the operating payday. uniquePaydayDates of any
  // income ≥ floor is only the fallback when no Seaspan stream exists:
  // Amanda salary must not start payday mode or truncate nextPeriodView.
  function paydayCalendar(plan, asOf, opts) {
    opts = opts || {};
    const seaspan = seaspanPaydayFromCycle(plan, asOf);
    if (seaspan) {
      const cycle = seaspan.cycle;
      const todayIsPayday = seaspan.todayIsPayday;
      return {
        todayIsPayday,
        mode: todayIsPayday ? 'payday' : 'between-paydays',
        subsequent: cycle.nextPayday,
        paydayDates: todayIsPayday
          ? [cycle.start, cycle.nextPayday]
          : [cycle.nextPayday],
        periodLast: cycle.end,
        periodEndExclusive: cycle.nextPayday,
      };
    }
    const payFloor = opts.paydayFloor != null ? opts.paydayFloor : 1000;
    const horizon = knowledgeHorizon(plan, asOf, opts);
    const allEvents = expandEvents(plan, asOf, horizon.end, opts);
    const paydayDates = uniquePaydayDates(allEvents, asOf, payFloor);
    const todayIsPayday = paydayDates[0] === asOf;
    const subsequent = todayIsPayday ? (paydayDates[1] || null) : (paydayDates[0] || null);
    const periodEndExclusive = subsequent || addDays(asOf, 1);
    const periodLast = addDays(periodEndExclusive, -1);
    return {
      todayIsPayday,
      mode: todayIsPayday ? 'payday' : 'between-paydays',
      subsequent,
      paydayDates,
      periodLast,
      periodEndExclusive,
    };
  }

  // Between paydays, a live overlay that advanced as-of keeps the original
  // opening as the plan-period origin so elapsed actuals are subtracted from
  // that plan rather than from a remaining-days reslice that would double-count.
  function periodOriginDate(plan, asOf, todayIsPayday) {
    if (todayIsPayday) return asOf;
    const opening = plan && plan.opening;
    if (opening && opening.asOf === asOf && opening.priorAsOf && opening.priorAsOf < asOf) {
      return opening.priorAsOf;
    }
    return asOf;
  }

  function normalizeCategoryLabel(value) {
    return String(value == null ? '' : value).trim().toLowerCase();
  }

  function transactionPendingState(tx) {
    if (!tx || tx.pending !== true) return 'posted';
    const treatment = tx.pendingTreatment;
    if (treatment === 'confirmed-settled'
      || treatment === 'presumed-settled-for-current-forecast') return 'posted';
    return 'pending';
  }

  // Dog food name fallback for rows Lunch Money has not linked to the dog
  // food recurring item (see isLunchMoneyLinkedDogFood). Owner-confirmed
  // name only: SURREY MEAT. A second merchant spelling was dropped on
  // Grok Bot's ruling (2026-11-11, rule 17): no new name matching.
  const DOG_FOOD_MERCHANT_RE = /\bSURREY\s+MEAT\b/;
  const CONVENIENCE_STORE_RE =
    /7[\s-]*eleven|\b7-11\b|\b7eleven\b|circle\s*k|mac'?s\s*(convenience)?|on\s*the\s*run/i;
  const FUEL_EVIDENCE_RE = /\b(fuel|gas|petrol|gasoline)\b/i;
  const CANADIAN_TIRE_RE = /canadian\s*tire/i;
  const REFUND_LABELS = new Set(['refund', 'refunds', 'reimbursement']);

  function txTextBlob(tx) {
    if (!tx) return '';
    const parts = [
      tx.displayedPayee, tx.originalMerchant, tx.payee,
      tx.note, tx.notes, tx.tag, tx.tags, tx.kindHint, tx.mcc, tx.kind,
    ];
    return parts.map(value => {
      if (value == null) return '';
      if (Array.isArray(value)) {
        return value.map(item => {
          if (item == null) return '';
          if (typeof item === 'string' || typeof item === 'number') return String(item);
          return String(item.name || item.label || item.id || '');
        }).join(' ');
      }
      return String(value);
    }).join(' ');
  }

  function txMerchantExact(tx) {
    if (!tx) return '';
    if (tx.originalMerchant != null && String(tx.originalMerchant).trim() !== '') {
      return String(tx.originalMerchant).trim();
    }
    if (tx.displayedPayee != null && String(tx.displayedPayee).trim() !== '') {
      return String(tx.displayedPayee).trim();
    }
    if (tx.payee != null && String(tx.payee).trim() !== '') {
      return String(tx.payee).trim();
    }
    return '';
  }

  function txHasMerchantIdentity(tx) {
    if (tx && tx.merchantKnown === true) return true;
    return txMerchantExact(tx) !== '';
  }

  function isConvenienceStoreMerchant(tx) {
    if (tx && tx.convenienceStore === true) return true;
    return CONVENIENCE_STORE_RE.test(txTextBlob(tx));
  }

  function hasExplicitFuelEvidence(tx) {
    if (tx && tx.fuelEvidence === true) return true;
    // Dale 2026-10-14: an exact Lunch Money "Fuel" category is itself
    // explicit fuel evidence. This supersedes the 2026-09-23 rule that
    // held a convenience-store Fuel row for confirmation unless a note,
    // tag, MCC, or kind hint corroborated it.
    if (normalizeCategoryLabel(tx && tx.categoryLabel) === 'fuel') return true;
    const hint = normalizeCategoryLabel(tx && tx.kindHint);
    if (hint === 'gas' || hint === 'fuel' || hint === 'petrol') return true;
    const mcc = String((tx && tx.mcc) || '');
    if (mcc === '5541' || mcc === '5542') return true;
    const blob = [
      tx && tx.note, tx && tx.notes, tx.tag, tx && tx.tags,
    ].map(v => {
      if (v == null) return '';
      if (Array.isArray(v)) return v.map(item => String(item && (item.name || item.label || item) || '')).join(' ');
      return String(v);
    }).join(' ');
    return FUEL_EVIDENCE_RE.test(blob);
  }

  function isUncertainGroceryMerchant(tx) {
    // Dale 2026-09-02: Iron Butcher is owner-confirmed Groceries, not this
    // fail-closed. No other merchant is grocery-uncertain by regex.
    return !!(tx && tx.groceryUncertain === true);
  }

  function hasGroceryMixedEvidence(tx) {
    if (tx && tx.groceryMixed === true) return true;
    const noteBlob = [tx && tx.note, tx && tx.notes, tx && tx.tag, tx && tx.tags]
      .map(v => String(v || '')).join(' ');
    if (!/\b(split|mixed|household|restaurants?|eating\s*out)\b/i.test(noteBlob)) {
      return false;
    }
    return !/save-?on/i.test(txTextBlob(tx));
  }

  // The flag stamp and the classifier each ask several independent merchant
  // questions about one transaction. Reuse the last primitive input only
  // during that synchronous call; a changed field is read and keyed afresh.
  let merchantKeyMemo = null;
  function withMerchantKeyMemo(evaluate, tx, plan, opts) {
    if (merchantKeyMemo) return evaluate(tx, plan, opts);
    merchantKeyMemo = {};
    try { return evaluate(tx, plan, opts); }
    finally { merchantKeyMemo = null; }
  }
  function normalizeMerchantKey(value) {
    const text = String(value == null ? '' : value);
    if (merchantKeyMemo && merchantKeyMemo.text === text) return merchantKeyMemo.key;
    const key = text.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
    if (merchantKeyMemo) {
      merchantKeyMemo.text = text;
      merchantKeyMemo.key = key;
    }
    return key;
  }

  function spendDuplicateKey(tx) {
    if (!tx || !tx.date) return null;
    const account = tx.atlasAccountId || tx.account;
    const amt = Number(tx.amount);
    const merchant = normalizeMerchantKey(txMerchantExact(tx));
    if (account == null || account === '' || !isFinite(amt) || !merchant) return null;
    return [tx.date, String(account), Number(amt).toFixed(2), merchant].join('|');
  }

  function pendingHoldReleaseLeg(tx, packet) {
    return !!(tx && tx.id != null && transactionPendingState(tx) === 'pending'
      && pendingHoldReleases(packet).legs.has(String(tx.id)));
  }

  function isPossibleReplacementPending(tx, duplicateIds) {
    if (!tx || transactionPendingState(tx) !== 'pending') return false;
    if (tx.id == null || !duplicateIds) return false;
    return duplicateIds.has(String(tx.id));
  }

  function confirmedHouseholdAmount(tx, duplicateIds) {
    // Withhold the pending side of every possible replacement.
    if (isPossibleReplacementPending(tx, duplicateIds)) return 0;
    const amt = Number(tx && tx.amount);
    return isFinite(amt) ? amt : 0;
  }

  function isDogFoodMerchant(tx) {
    if (tx && (tx.dogFood === true || tx.dogFoodLunchMoneyLink === true)) return true;
    return DOG_FOOD_MERCHANT_RE.test(normalizeMerchantKey(txMerchantExact(tx)));
  }

  // Dog food from the Lunch Money ledger itself (Dale 2026-11-11; CLAUDE.md
  // rule 17): the row's Lunch Money recurring-item link is the primary
  // signal. The ids live in the pets budget category config
  // (dogFoodLunchMoneyRecurringIds / dogFoodLunchMoneyCategoryIds), never as
  // literals here. Lunch Money's category is only a second condition, never
  // enough alone (Pet supplies has been misfiled, scripts/periods.js): the
  // linked row must also be filed under a configured dog-food category, a
  // category the plan maps to pets, or left uncategorised. A linked row
  // Lunch Money filed elsewhere (e.g. Groceries) keeps that category. The
  // observer stamps the boolean dogFoodLunchMoneyLink so the served packet
  // carries no raw ids; raw rows may carry recurringId / categoryId.
  function dogFoodLunchMoneyConfig(plan) {
    const cats = (plan && plan.budget && plan.budget.categories) || [];
    const pets = cats.find(c => c && c.id === 'pets');
    const ids = list => (Array.isArray(list) ? list : [])
      .filter(id => id != null && String(id).trim() !== '').map(id => String(id).trim());
    return {
      recurringIds: ids(pets && pets.dogFoodLunchMoneyRecurringIds),
      categoryIds: ids(pets && pets.dogFoodLunchMoneyCategoryIds),
    };
  }
  function isLunchMoneyLinkedDogFood(tx, plan) {
    if (!tx) return false;
    if (tx.dogFoodLunchMoneyLink === true) return true;
    if (tx.recurringId == null || String(tx.recurringId).trim() === '') return false;
    const cfg = dogFoodLunchMoneyConfig(plan);
    if (cfg.recurringIds.indexOf(String(tx.recurringId).trim()) < 0) return false;
    const categoryId = tx.categoryId == null ? '' : String(tx.categoryId).trim();
    if (categoryId && cfg.categoryIds.indexOf(categoryId) >= 0) return true;
    const label = normalizeCategoryLabel(tx.categoryLabel);
    if (!categoryId && lunchMoneyLeftUncategorised(label)) return true;
    return lunchMoneyHouseholdCategory(tx, plan) === 'pets';
  }

  // Owner-confirmed grocery identity. Exact merchant keys only: WALMART /
  // WALMARTCA, MERIDIAN FARM, and IRON BUTCHER (Dale 2026-09-02). Not a
  // generic "Farm" / butcher / meat rule and not a second categorizer.
  // Surrey Meat stays Dog food via isDogFoodMerchant. Incumbent
  // plan.budget.excluded / Business still wins: this helper identifies
  // the merchant only.
  function isConfirmedGroceryMerchant(tx) {
    if (tx && tx.confirmedGrocery === true) return true;
    const key = normalizeMerchantKey(txMerchantExact(tx));
    if (!key) return false;
    if (key === 'WALMART' || key === 'WALMARTCA' || key.startsWith('WALMART ')) {
      return true;
    }
    if (key === 'IRON BUTCHER' || key === 'IRONBUTCHER'
      || key.startsWith('IRON BUTCHER ')) {
      return true;
    }
    return key === 'MERIDIAN FARM' || key === 'MERIDIANFARM'
      || key.startsWith('MERIDIAN FARM ');
  }

  // Owner-confirmed Dale guilt-free identity. Exact merchant key CURSOR
  // only (Dale 2026-09-02). Not software, subscriptions, developer tools,
  // or AI services in general.
  function isDaleGuiltFreeMerchant(tx) {
    if (tx && tx.daleGuiltFreeMerchant === true) return true;
    const key = normalizeMerchantKey(txMerchantExact(tx));
    if (!key) return false;
    return key === 'CURSOR' || key.startsWith('CURSOR ');
  }

  // Established Amazon purchase identity. First merchant token AMAZON /
  // AMZN / AMAZONCA / AMAZONCOM only (Dale 2026-09-03). Not a substring
  // match, not "contains Amazon", and not Amazon.ca Rewards Mastercard /
  // payment payees. Amazon Prime is Amazon merchant identity, not a bill.
  function isAmazonMerchant(tx) {
    if (tx && tx.amazonMerchant === true) return true;
    const key = normalizeMerchantKey(txMerchantExact(tx));
    if (!key) return false;
    const first = key.split(' ')[0];
    if (first !== 'AMAZON' && first !== 'AMZN'
      && first !== 'AMAZONCA' && first !== 'AMAZONCOM') {
      return false;
    }
    if (/\b(REWARDS|MASTERCARD|PAYMENT|PMT|AUTOPAY)\b/.test(key)) return false;
    return true;
  }

  // Canonical Atlas account identity only. Display names are not a second
  // Travel Visa detector: `travelvisa` / `TRAVEL VISA` normalize to the
  // same id, and nothing else does.
  function isTravelVisaAccount(tx) {
    if (!tx) return false;
    for (const value of [tx.atlasAccountId, tx.accountId, tx.account]) {
      if (value == null || value === '') continue;
      const norm = String(value).trim().toLowerCase().replace(/[\s_-]+/g, '');
      if (norm === 'travelvisa') return true;
    }
    return false;
  }

  // Standing owner rule (Dale 2026-09-03): Amazon merchant identity AND
  // canonical travelvisa → Amanda guilt-free. Not all Amazon, not all
  // Travel Visa, not MBNA card branding, not Prime-as-bill. A current
  // Lunch Money category named Dale or Amanda is a different identity and
  // is applied first in classifyCurrentPeriodTransaction.
  function isAmandaAmazonTravelVisa(tx) {
    if (!tx) return false;
    return isAmazonMerchant(tx) && isTravelVisaAccount(tx);
  }

  function amountCents(value) {
    const n = Number(value);
    if (!isFinite(n)) return null;
    return Math.round(n * 100);
  }

  function canonicalAccountKey(tx) {
    if (!tx) return '';
    for (const value of [tx.atlasAccountId, tx.accountId, tx.account]) {
      if (value == null || value === '') continue;
      return String(value).trim().toLowerCase().replace(/[\s_-]+/g, '');
    }
    return '';
  }

  function ownerMerchantKey(tx) {
    const named = txMerchantExact(tx);
    if (named) return normalizeMerchantKey(named);
    return normalizeMerchantKey(tx && (tx.originalName || tx.original_name || tx.payee));
  }

  // Owner 2026-09-23: two exact transactions are Fuel. Not every 7-Eleven,
  // not every $20, and not every $75. A provider-directed posted replacement
  // of the pending row keeps ownerConfirmedFuel; amount or date drift is
  // not itself identity.
  function isOwnerConfirmedFuelTransaction(tx) {
    if (!tx || tx.ownerConfirmedFuel === true) return tx && tx.ownerConfirmedFuel === true;
    const key = ownerMerchantKey(tx);
    if (key !== '7 ELEVEN') return false;
    const cents = amountCents(tx.amount);
    const account = canonicalAccountKey(tx);
    if (tx.date === '2026-09-20' && cents === 2000 && account === 'travelvisa') return true;
    return tx.date === '2026-09-22' && cents === 7500 && account === 'chequingb';
  }

  // Owner 2026-09-23: this one PAYPAL MSP debit is the September Spotify
  // occurrence. The merchant string is a payment rail, not a Spotify alias.
  function isOwnerConfirmedSpotifyTransaction(tx) {
    if (!tx) return false;
    if (tx.ownerConfirmedSpotify === true) return true;
    if (tx.date !== '2026-09-22') return false;
    if (ownerMerchantKey(tx) !== 'PAYPAL MSP') return false;
    if (amountCents(tx.amount) !== 2687) return false;
    return canonicalAccountKey(tx) === 'chequinga';
  }

  // Owner 2026-09-23: the already-observed 21 Sep Noble Dispo debit is the
  // noble-garbage occurrence that the 18 Sep pending form already settled.
  // Not every Noble merchant, and not a later Noble charge.
  function isOwnerConfirmedNobleOccurrence(tx) {
    if (!tx) return false;
    if (tx.ownerConfirmedNobleOccurrence === true) return true;
    if (tx.date !== '2026-09-21') return false;
    if (amountCents(tx.amount) !== 9585) return false;
    if (canonicalAccountKey(tx) !== 'chequingb') return false;
    const key = ownerMerchantKey(tx);
    return key === 'NOBLE DISPO' || key === 'NOBLE DISPO V';
  }

  // Owner-confirmed Fuel identity. Exact merchant key PITT MEADOWS CE /
  // PITTMEADOWSCE only (Dale 2026-09-02; the same identity the historical
  // chequing library carries as Fuel & transport), plus the two exact
  // 7-Eleven transactions above. Not a generic Pitt Meadows rule: PITT
  // MEADOWS AR and other Pitt Meadows merchants do not inherit it.
  // H1 (2026-11-07): applies only when Lunch Money left the row
  // uncategorised; an explicit Lunch Money label wins. Incumbent
  // plan.budget.excluded / Business still wins.
  function isConfirmedFuelMerchant(tx) {
    if (tx && (tx.confirmedFuel === true || tx.ownerConfirmedFuel === true)) return true;
    if (isOwnerConfirmedFuelTransaction(tx)) return true;
    const key = normalizeMerchantKey(txMerchantExact(tx));
    if (!key) return false;
    return key === 'PITT MEADOWS CE' || key === 'PITTMEADOWSCE'
      || key.startsWith('PITT MEADOWS CE ');
  }

  // H1 (lead decision 2026-11-07 under the owner's standing rule; the
  // 2026-10-14 owner rule wins over the 2026-09-02 merchant identity):
  // Lunch Money owns purchase categories. An explicit Lunch Money category
  // is authoritative; an owner-confirmed merchant rule may only categorize
  // a row Lunch Money left uncategorised. This holds for every merchant
  // category rule in classifyCurrentPeriodTransaction: Fuel, Dog food,
  // Groceries and the Dale / Amanda guilt-free merchant rules. The packet's
  // confirmedFuel, dogFood, confirmedGrocery, daleGuiltFreeMerchant and
  // amazonMerchant flags are those merchant rules, stamped by the observer,
  // so they are gated the same way. Only the exact owner-confirmed transactions
  // (ownerConfirmedFuel) are transaction-level owner evidence and still apply.
  function lunchMoneyLeftUncategorised(label) {
    return !label || label === 'uncategorised' || label === 'uncategorized';
  }

  // Display-only (Grok Bot, Plan #6 thread): a Mortgage-labelled debit in a
  // cycle with no planned mortgage occurrence is Other spending, to confirm.
  // When the plan's latest mortgage occurrence before the debit is not marked
  // paid, the row names it ("the mortgage due <date> is still To confirm").
  // No figure reads this, and it matches nothing: it only names a date the
  // plan's own schedule holds.
  function mortgageDueStillToConfirm(plan, txDate, opts) {
    const day = financialDate(txDate);
    if (!day) return null;
    const from = addDays(day, -45), to = addDays(day, -1);
    if (!from || !to) return null;
    const packet = currentPeriodActualsPacket(opts) || ((opts && opts.packet && typeof opts.packet === 'object') ? opts.packet : null);
    const settled = new Set();
    for (const row of (packet && Array.isArray(packet.representedActuals) ? packet.representedActuals : [])) {
      if (row && row.id && row.date && row.pending !== true) settled.add(row.id + '@' + row.date);
    }
    for (const row of ((plan && plan.opening && plan.opening.representedEvents) || [])) {
      if (row && row.id && row.date) settled.add(row.id + '@' + row.date);
    }
    let latest = null;
    for (const o of ((plan && plan.obligations) || [])) {
      if (!o || !(o.debtId === 'mortgage' || o.id === 'mortgage') || !obligationMayBePositive(o)) continue;
      for (const r of obligationOccurrences(o, from, to)) {
        if (!r || !r.date || r.date < from || r.date > to || !obligationOccurrencePositive(o, r)) continue;
        if (!latest || r.date > latest.date) latest = { date: r.date, key: (o.id || '') + '@' + (r.scheduledDate || r.date) };
      }
    }
    return latest && !settled.has(latest.key) ? latest.date : null;
  }

  // The household budget category Lunch Money filed this row under, by the
  // plan's own category ids, labels and `from` aliases; null when the label
  // names no household category (uncategorised, transfer, income, Business).
  function lunchMoneyHouseholdCategory(tx, plan) {
    const label = normalizeCategoryLabel(tx && tx.categoryLabel);
    if (lunchMoneyLeftUncategorised(label)) return null;
    for (const row of ((plan && plan.budget && plan.budget.excluded) || [])) {
      if (normalizeCategoryLabel(row && (row.from || row.label)) === label) return null;
    }
    for (const c of ((plan && plan.budget && plan.budget.categories) || [])) {
      if (!c || !c.id) continue;
      if ([c.id, c.label].concat(c.from || []).some(a => normalizeCategoryLabel(a) === label)) return c.id;
    }
    return null;
  }

  // Canadian Tire Mastercard payment identity. The exact TD payee
  // CAN TIRE MC is debt servicing (Dale 2026-09-02), the same identity the
  // historical chequing DEBT pattern already excludes from spending. It is
  // never household consumption. Ordinary Canadian Tire retail
  // (CANADIAN TIRE ...) is not this identity and stays on
  // isCanadianTireMerchant. Amount and date are not part of the rule.
  function isCanadianTireMastercardPayment(tx) {
    if (tx && tx.cardPaymentIdentity === true) return true;
    const key = normalizeMerchantKey(txMerchantExact(tx));
    if (!key) return false;
    return key === 'CAN TIRE MC' || key.startsWith('CAN TIRE MC ');
  }

  // Canonical revolving-card identities. Display names are not a second
  // detector: `cashback` / `CASH BACK` normalize to the same id.
  const REVOLVING_CARD_ACCOUNT_IDS = new Set([
    'cashback', 'tdcc', 'mbna', 'travelvisa', 'triangle',
  ]);
  // Stack Wallet Credit line (owner decision, Dale: the Credit line lists the
  // household's credit lines by name, the HELOC among them; lead ruling
  // 2026-11-19): the revolving cards plus the HELOC.
  const STACK_CREDIT_LINE_IDS = new Set([...REVOLVING_CARD_ACCOUNT_IDS, 'heloc']);
  const isStackCreditLine = debtId => debtId != null && debtId !== ''
    && STACK_CREDIT_LINE_IDS.has(String(debtId).trim().toLowerCase().replace(/[\s_-]+/g, ''));
  const REVOLVING_FINANCE_CHARGE_LABELS = new Set([
    'interest charge',
    'purchase interest',
    'cash advance interest',
    'cash-advance interest',
    'balance transfer interest',
    'bt interest',
    'retail interest',
    'cash interest',
    'finance charge',
  ]);

  function isRevolvingCardAccount(tx) {
    if (!tx) return false;
    if (tx.accountRole === 'revolving-credit') return true;
    for (const value of [tx.atlasAccountId, tx.accountId, tx.account]) {
      if (value == null || value === '') continue;
      const norm = String(value).trim().toLowerCase().replace(/[\s_-]+/g, '');
      if (REVOLVING_CARD_ACCOUNT_IDS.has(norm)) return true;
    }
    return false;
  }

  // Issuer-posted revolving finance-charge identity (Dale 2026-09-09).
  // Lunch Money `Interest charge` and issuer payees such as
  // INTEREST CHARGE -PURCHASE / RETAIL INTEREST / CASH INTEREST / BT
  // interest. Exact merchant keys and closed labels only — not a
  // substring of ordinary merchants, not overdraft, not annual fee.
  function revolvingCardFinanceChargeEvidence(tx) {
    if (!tx) return false;
    const hint = normalizeCategoryLabel(tx.kindHint);
    if (hint === 'interest' || hint === 'finance-charge' || hint === 'interest-charge') {
      return true;
    }
    const label = normalizeCategoryLabel(tx.categoryLabel);
    if (REVOLVING_FINANCE_CHARGE_LABELS.has(label)) return true;
    const key = normalizeMerchantKey(txMerchantExact(tx));
    if (!key) return false;
    if (key === 'INTEREST CHARGES') return true;
    if (key === 'INTEREST CHARGE' || key.startsWith('INTEREST CHARGE ')) return true;
    if (key === 'RETAIL INTEREST' || key.startsWith('RETAIL INTEREST ')) return true;
    if (key === 'CASH INTEREST' || key.startsWith('CASH INTEREST ')) return true;
    if (key === 'PURCHASE INTEREST' || key.startsWith('PURCHASE INTEREST ')) return true;
    if (key === 'CASH ADVANCE INTEREST' || key.startsWith('CASH ADVANCE INTEREST ')) return true;
    if (key === 'BALANCE TRANSFER INTEREST' || key.startsWith('BALANCE TRANSFER INTEREST ')) {
      return true;
    }
    if (key === 'BT INTEREST' || key.startsWith('BT INTEREST ')) return true;
    if (key === 'FINANCE CHARGE' || key.startsWith('FINANCE CHARGE ')) return true;
    return key === 'INTEREST';
  }

  function isRevolvingCardFinanceCharge(tx) {
    if (tx && tx.cardFinanceChargeIdentity === true) return true;
    return isRevolvingCardAccount(tx) && revolvingCardFinanceChargeEvidence(tx);
  }

  function isHelocFinanceCharge(tx) {
    return !!tx && tx.accountRole === 'heloc'
      && (tx.helocFinanceChargeIdentity === true || revolvingCardFinanceChargeEvidence(tx));
  }

  function isCanadianTireMerchant(tx) {
    if (tx && tx.canadianTire === true) return true;
    if (isCanadianTireMastercardPayment(tx)) return false;
    return CANADIAN_TIRE_RE.test(txTextBlob(tx));
  }

  // Unique local id only. Date-plus-amount is not identity: a grocery with
  // the same date and amount as a represented bill stays Groceries.
  // Ambiguous or missing linkage fails closed (not a bill).
  function txMatchesRepresentedBill(tx, opts) {
    if (!tx) return false;
    if (tx.representedBill === true) return true;
    const packet = opts && opts.currentPeriodActuals
      ? opts.currentPeriodActuals
      : (opts && opts.packet);
    const rows = packet && Array.isArray(packet.representedActuals)
      ? packet.representedActuals : [];
    const id = tx.id;
    if (!id || !rows.length) return false;
    return rows.some(row => row && row.transactionId && row.transactionId === id);
  }

  function confirmationResult(reason, includeReason) {
    return {
      kind: 'unclassified',
      categoryId: 'uncategorised',
      householdSpending: true,
      reason,
      needsConfirmation: true,
      includeReason: includeReason || reason,
      atlasRow: null,
    };
  }

  // Rank 18 (lead ruling, OD-021): a loan/mortgage payment or a reversed
  // income deposit is never household consumption. When no other owner
  // (represented bill, obligation, debt or card payment, transfer) claims it,
  // it is held: To confirm, out of every spending category, Other and budget
  // progress. Its cash still leaves once: the observed balance holds a posted
  // row, and a pending household-cash row joins pendingCash.
  function heldOutflowResult(reason, extra) {
    return Object.assign({
      kind: 'held-outflow',
      categoryId: null,
      householdSpending: false,
      reason,
      needsConfirmation: true,
      includeReason: reason,
      atlasRow: null,
    }, extra || {});
  }

  function cancelledServiceForTransaction(tx, plan) {
    // Posted-debit contract only: raw provider pending rows never qualify,
    // even when Forecast's derived pendingTreatment would treat them as settled.
    if (!tx || tx.pending === true) return null;
    const txDate = String(tx.date || '');
    if (!ISO_CALENDAR_DATE.test(txDate)) return null;
    const merchant = normalizeMerchantKey(txMerchantExact(tx));
    if (!merchant) return null;
    for (const service of (plan && plan.cancelledServices) || []) {
      if (!service || !service.id || !service.label) continue;
      const boundary = String(service.confirmedCancelledAsOf || '');
      // The confirmation date is an intentionally conservative lower bound,
      // not an inferred cancellation date. Same-day and earlier charges stay
      // historical because transaction dates have no time-of-day ordering.
      if (!ISO_CALENDAR_DATE.test(boundary) || txDate <= boundary) continue;
      const keys = Array.isArray(service.merchantKeys) ? service.merchantKeys : [];
      const matched = keys.some(value => {
        const key = normalizeMerchantKey(value);
        return key && (merchant === key || merchant.startsWith(key + ' '));
      });
      if (matched) return service;
    }
    return null;
  }

  function spendResult(categoryId, includeReason) {
    return {
      kind: 'spend',
      categoryId,
      householdSpending: true,
      reason: null,
      needsConfirmation: false,
      includeReason: includeReason || ('category:' + categoryId),
      atlasRow: categoryId,
    };
  }

  // Current-period classification contract (the "gatekeeper" wording is
  // this admission order, not a second runtime). Forecast remains the
  // sole classifier. Other spending is only the final fail-closed residual
  // after incumbent known rules:
  //   1. account / scope (household-external, unmapped)
  //   2. proven household-internal cash movement (unique TD TFR pair
  //      between household cash locations) — one economic movement,
  //      not income and not consumption
  //   3. non-consumption (income, refund, transfer, card/debt payment,
  //      issuer revolving finance charge, represented bill)
  //   4. Lunch Money Dale / Amanda category (owner 2026-09-08): the
  //      ingested category name assigns the corresponding guilt-free
  //      owner-target row. Fresh categoryLabel wins over incidental
  //      tag / note / personalOwner mapping.
  //   5. owner-confirmed merchant / financial identity (CAN TIRE MC,
  //      Cursor, Fuel, Dog food, confirmed groceries)
  //   6. owner account+merchant identity (Amazon + travelvisa → Amanda)
  //   7. trusted incumbent budget-category mapping
  //   8. contradiction / ambiguity fail-closed
  //   9. needsConfirmation / Other
  // Surrey Meat is Dog food, never Groceries. The incumbent
  // plan.budget.excluded / Business boundary stays ahead of the confirmed
  // grocery merchant override: Walmart, Meridian Farm, and Iron Butcher
  // (Dale 2026-09-02) are Groceries only when otherwise eligible household
  // spending. Cursor (Dale 2026-09-02) is Dale guilt-free, never Other,
  // when the Lunch Money category is not Amanda. PITT MEADOWS CE
  // (Dale 2026-09-02) is Fuel. CAN TIRE MC (Dale 2026-09-02) is the
  // Canadian Tire Mastercard payment: card-payment, never Household
  // Budget, never Other. Issuer-posted revolving finance charges
  // (Dale 2026-09-09: INTEREST CHARGE -PURCHASE and the Lunch Money
  // Interest charge category on cashback / tdcc / mbna / travelvisa /
  // triangle) are debt/interest cost, never Household Budget, Other,
  // merchant-category spend, or payday household-spend. Amazon merchant + canonical travelvisa
  // (Dale 2026-09-03) is Amanda guilt-free when the Lunch Money category
  // is not Dale, never a Prime bill, and never Amanda merely because the
  // card is MBNA. Eating out is Restaurants + Fast Food + Food Delivery
  // + Coffee Shops (ATLAS-043: the owner-confirmed Lunch Money Coffee
  // Shops label is an Eating Out alias; labels stay owned by Lunch
  // Money, no merchant or amount rule is added here).
  // Ordinary Canadian Tire retail is not Household. An exact Lunch
  // Money Fuel category is itself tx-level fuel evidence
  // (Dale 2026-10-14, superseding the 2026-09-23 convenience-store
  // hold): purchase categories are controlled in Lunch Money and Atlas
  // reflects them — no Atlas-side merchant or amount rule reclassifies
  // a purchase into Fuel (an earlier same-day amount override was
  // superseded by this direction before release). The two exact
  // owner-confirmed September 2026 transactions remain Fuel by
  // identity. Other uncertain txs go to confirmation, not a named
  // household-budget row.
  // H1 repair (Atlas blocker 1 on #902): when Lunch Money's explicit label
  // overrides a merchant category rule, the label wins, but a row it sends
  // somewhere the Household Budget does not count (a category with no
  // calendar Budget row, or a bill label with no represented bill) must not
  // silently leave the household deduction. Before H1 the merchant rule
  // counted it; it now stays visible in confirmation / Other spending.
  // A near-due bill hold (#962 D3) is kept too: it fires only when the
  // occurrence is in the debit's own spending cycle, so that occurrence's
  // reserve already deducts the money once. Sending it to confirmation as
  // well would count the same debit twice (D3 merchant-identity follow-up).
  const MERCHANT_LABEL_KEPT_BILL_REASONS = new Set(['represented-bill',
    'pending-matching-card-paid-bill', 'owner-confirmed-spotify', 'owner-confirmed-noble-occurrence',
    'near-due-bill-unconfirmed']);
  function merchantCategoryIdentity(tx) {
    return isConfirmedFuelMerchant(tx) || isDogFoodMerchant(tx) || isConfirmedGroceryMerchant(tx)
      || isDaleGuiltFreeMerchant(tx) || isAmandaAmazonTravelVisa(tx);
  }
  function merchantLabelUnbudgetedResult(tx, cls) {
    if (!tx || !cls || lunchMoneyLeftUncategorised(normalizeCategoryLabel(tx.categoryLabel))) return cls;
    const amt = Number(tx.amount);
    if (!(isFinite(amt) && amt > 0)) return cls;
    const droppedSpend = cls.kind === 'spend' && cls.householdSpending === true
      && !householdBudgetSupportingSpendEligible(cls);
    const droppedBill = cls.kind === 'bill' && !MERCHANT_LABEL_KEPT_BILL_REASONS.has(cls.reason);
    if (!(droppedSpend || droppedBill)) return cls;
    if (!merchantCategoryIdentity(tx)) return cls;
    return confirmationResult('lunchmoney-label-unbudgeted-merchant-row');
  }
  // Savings audit (PR 1): an unlinked debit paid from the Savings (reserve)
  // account is still household spending, but no Bills cash moved: the
  // observed Savings balance already holds it. It stays visible on the
  // Budget as "paid from Savings" and never enters the household hold,
  // Balance After Deductions, the Bills close or the sweep. Linked item
  // charges keep their own kind ('savings-item'); every non-spend kind
  // (transfers, card payments, refunds, income) is untouched. It applies
  // after the H1 label rule, so a Savings debit H1 sends to confirmation
  // (household spending) is still counted once.
  function classifyCurrentPeriodTransaction(tx, plan, opts) {
    // Reprints of one observation classify the very same row repeatedly.
    // The classifier reads the plan and these two packet options. Only index
    // the original caller rows; synthetic adjusted rows take the ordinary path.
    const scope = recommendationReads;
    if (!scope || !tx || plan !== scope.plan || opts?.currentPeriodActuals !== scope.packet
        || (opts.packet && opts.packet !== scope.packet) || !scope.classifications.has(tx)) {
      return withMerchantKeyMemo(classifyTransaction, tx, plan, opts);
    }
    const known = scope.classifications.get(tx);
    if (known) return { ...known };
    const cls = withMerchantKeyMemo(classifyTransaction, tx, plan, opts);
    // Keep independent return objects. A rare nested diagnostic can continue
    // to build its fresh children on each call.
    if (Object.values(cls).every(value => value == null || typeof value !== 'object')) {
      scope.classifications.set(tx, { ...cls });
    }
    return cls;
  }
  function classifyTransaction(tx, plan, opts) {
    // A pending hold and its release (pendingHoldReleases) are not spending in any view.
    if (pendingHoldReleaseLeg(tx, opts && (opts.packet || opts.currentPeriodActuals))) {
      return { kind: 'hold-release', categoryId: null, householdSpending: false, atlasRow: null,
        reason: 'pending-hold-release', includeReason: 'pending-hold-release' };
    }
    const cls = ownerAllowanceListing(tx, withMortgageDueNote(tx, plan, opts,
      merchantLabelUnbudgetedResult(tx, classifyCurrentPeriodTransactionCore(tx, plan, opts))));
    if (cls && cls.householdSpending === true && tx && tx.accountRole === 'household-reserve'
        && Number(tx.amount) > 0) {
      // Atlas finding on 89fbdff: keep the core's warnings (cancelled-service
      // charge) so the row still discloses them.
      return { kind: 'savings-paid', categoryId: null, householdSpending: false,
        reason: 'paid-from-savings', includeReason: 'paid-from-savings', atlasRow: null,
        spendCategoryId: cls.atlasRow || cls.categoryId || null,
        ...(cls.unexpectedStatus ? { unexpectedStatus: cls.unexpectedStatus } : {}),
        ...(cls.cancelledServiceId ? { cancelledServiceId: cls.cancelledServiceId } : {}),
        ...(cls.cancelledServiceLabel ? { cancelledServiceLabel: cls.cancelledServiceLabel } : {}) };
    }
    return cls;
  }
  // A Mortgage-labelled debit that would otherwise be household spending is
  // a loan payment no owner claimed: held, never consumption (rank 18). The
  // Grok Bot note stays display-only: it names the plan's latest unsettled
  // mortgage occurrence before the debit, when there is one.
  function withMortgageDueNote(tx, plan, opts, cls) {
    // Household cash only: the held term deducts household-cash rows, so a
    // card or Savings row keeps its incumbent owner (never held and dropped).
    if (!cls || cls.householdSpending !== true || !tx || tx.accountRole !== 'household-cash'
        || (cls.kind !== 'spend' && cls.kind !== 'unclassified')
        || normalizeCategoryLabel(tx.categoryLabel) !== 'mortgage') return cls;
    const amt = Number(tx.amount);
    if (!(isFinite(amt) && amt > 0)) return cls;
    const due = mortgageDueStillToConfirm(plan, tx.date, opts);
    return heldOutflowResult('mortgage-labelled-debit', due ? { mortgageDueToConfirm: due } : null);
  }
  // Rank 18, Transfer / Payment (Grok Bot's rule 17 answer on transfers and
  // its #1149 conditions; lead, 2026-11-18). A POSTED debit from a household
  // chequing account that the ledger files as Transfer or Payment (its label,
  // or a generic transfer / payment kind hint) but whose other side the ledger
  // does not prove really left household cash. It is held: To confirm, out of
  // every category, Other and the hold, and deducted once by the held term.
  // Everything that proves the other side keeps its own owner and is never
  // held here a second time: a Lunch Money group or link (the classifier's
  // proven internal movement, or a grouped row), a represented bill, a card
  // payment by its own identity or its contract-card note (never a category
  // alone), a debit the card-minimum owner
  // counts (Forecast.cardMinimumOwnedDebits, carried by the observer as the
  // boolean cardMinimumOwned), a near-due bill hold, and a cash leg the card
  // reconciler accepted. Names and amounts never prove anything here. A
  // pending row is unchanged (excluded as before). Returns the held result
  // (marked cardMinimumUnknown when the card-minimum owner cannot say whether
  // it owns this debit), or null.
  // The one test of a debit's own card-payment evidence, shared by the held
  // reader (unprovenTransferDebit) and the card ledger's To-confirm listing
  // (reconcileCardPurchases; lead ruling, ATLAS LEAD 11, 2026-11-19): a Lunch
  // Money group, the payment's own identity (the observer's payee identities
  // and its 'card-payment' stamp), or a "card payment: <card>" note naming a
  // contract card (the fixed table, MBNA and Triangle included). A
  // card-payment or debt-payment CATEGORY alone is not proof (Grok Bot, Plan
  // #6; lead, #1388), and neither is an 'unknown' card or a renamed payee with
  // no note. A noted debit's card minimum stays in the bill load until
  // confirmed, so holding it too would count it twice (lead blocker on #1388).
  // BACKLOG obs 4 (b) (#1298 review; lead ruling, ATLAS LEAD 11, 2026-11-19):
  // the "card payment: <card>" note is the bank-side identity (operating
  // contract). A debit whose payee identity names one manual card (the
  // observer's cardPaymentDestination: MBNA, Triangle) while its note names a
  // different contract card is contradictory: neither wins silently. It pays no
  // card, its minimum stays to confirm, and it is held To confirm (counted once
  // as money out) with the reason 'card-payment-destination-conflict'. An
  // 'unknown' or two-card note is not a definite other card.
  // Three definite card identities can name where a debit went: the payee
  // identity's card, the posted "Minimum payment - <card>" category's card, and
  // the note's card. Lead rulings (ATLAS LEAD 11, 2026-11-19; Atlas blocker on
  // #1412): any two that disagree are a conflict, with or without a note, and
  // pay neither card. No precedence: a payee that agrees with the note never
  // masks a category that contradicts it.
  function cardPaymentDestinationConflict(tx) {
    if (!tx) return false;
    const cards = [tx.cardPaymentDestination, tx.minimumCategoryDebt, definiteNotedCard(tx)]
      .filter(card => typeof card === 'string' && card !== '');
    return new Set(cards).size > 1;
  }
  // The one reading of a "card payment: <card>" note as a definite contract
  // card (the fixed table, MBNA and Triangle included), or null: no note, an
  // 'unknown' card or a two-card note names no definite card.
  function definiteNotedCard(tx) {
    const noted = cardPaymentNoteDestination(tx);
    return CARD_PAYMENT_NOTE_IDS.has(noted) ? noted : null;
  }
  // What the card-minimum owner could not read, for the held term's
  // Unavailable note: an obligation label and a word, never an identity.
  function cardMinimumUnreadableNames(packet) {
    return (packet && Array.isArray(packet.cardMinimumUnreadable) ? packet.cardMinimumUnreadable : [])
      .filter(item => item && typeof item.what === 'string')
      .map(item => ({ label: typeof item.label === 'string' ? item.label : null, what: item.what }));
  }

  function currentPeriodActualsPacket(opts) {
    const raw = opts && opts.currentPeriodActuals;
    return raw && typeof raw === 'object' ? raw : null;
  }

  function pendingCoverageStatus(packet) {
    const cov = packet && packet.pendingCoverage;
    if (cov === 'complete' || (cov && cov.complete === true && cov.status !== 'insufficient')) {
      return 'complete';
    }
    if (cov === 'partial' || (cov && cov.status === 'bounded-window')) return 'partial';
    if (cov === 'unknown' || cov == null) return 'unknown';
    if (cov && cov.complete === false) return 'unknown';
    return 'unknown';
  }

  // PA-4a-2a (Astra #787 6534140193 §3): one strict completeness reading of
  // coverage evidence, shared by every dependent card/Savings verdict so that
  // equivalent evidence gets an equal verdict on every path. Accepts the
  // explicit 'complete' stamp or a supported object with complete:true, an
  // absent or 'complete' status, no truncation/continuation flag, and (when
  // it declares a window) a window equal to the packet's coverage dates.
  // Contradictions win over positive flags; absence is never completeness.
  // The incumbent lenient selectors below keep their own legacy callers.
  function coverageEvidenceComplete(value, packet) {
    if (value === 'complete') return true;
    if (value == null || typeof value !== 'object' || Array.isArray(value) || value.complete !== true) return false;
    if (Object.hasOwn(value, 'status') && value.status !== 'complete') return false;
    if (['truncated', 'hasMore', 'has_more'].some(key => Object.hasOwn(value, key)
      && value[key] != null && value[key] !== false)) return false;
    // A declared window qualifies only as a valid calendar date equal to the
    // packet's own bound; equality to an invalid packet date is not proof.
    const declared = key => Object.hasOwn(value, key) && value[key] != null;
    if (declared('startDate') && (!packet || !savingsDate(value.startDate) || value.startDate !== packet.coverageStart)) return false;
    if (declared('endDate') && (!packet || !savingsDate(value.endDate) || value.endDate !== packet.coverageThrough)) return false;
    return true;
  }

  // C2: absence is not completeness. 'complete' only when the packet's stamp is the plain
  // string 'complete' or an object that qualifies under coverageEvidenceComplete. A missing,
  // null, unknown, unrecognised or contradictory stamp ('complete' alongside hasMore) is not
  // established, and reads as not complete for every dependent reader.
  function transactionCoverageStatus(packet) {
    const cov = packet && packet.transactionCoverage;
    return coverageEvidenceComplete(cov, packet) ? 'complete' : 'truncated';
  }

  // The legacy completeness selector above withholds every unqualified stamp.
  // Its internal 'truncated' verdict is not proof that pagination stopped early:
  // dropped rows, failed sync evidence and absent stamps also fail that gate.
  // Keep the gate unchanged and describe truncation only when it is declared.
  function postedCoverageFailureReason(packet, historical) {
    const cov = packet && packet.transactionCoverage;
    const truncated = cov === 'truncated' || [cov, packet && packet.transactionWindow].some(value =>
      value && typeof value === 'object' && !Array.isArray(value)
        && (value.truncated === true || value.hasMore === true || value.has_more === true));
    const reason = truncated ? 'Posted transaction coverage is truncated. '
      : 'Posted transaction evidence is incomplete. ';
    return reason + (historical ? 'Historical spent withheld.' : 'Current remaining amounts unavailable.');
  }

  // #821 (owner decision 2026-11-08): a bank feed that synced but imported
  // nothing must not read as zero spending. The verdict reads only the
  // sanitized packet the page already receives: the newest transaction date
  // on a household spending account (household chequing or a credit card;
  // pending rows count as imported), compared with the packet's own
  // observation date. A provider sync timestamp is not evidence that
  // transactions arrived, so it is not read here. Stale when no spending
  // transaction is dated within BANK_FEED_STALE_DAYS - 1 days of the
  // observation, i.e. nothing dated today or yesterday. The household
  // transacts on most days and pending rows import within a day, so a gap of
  // two days already means the period may be missing spending; a weekend
  // false alarm costs a dated caution, a missed gap presents an incomplete
  // period as final. Presentation evidence only: no figure changes here.
  const BANK_FEED_STALE_DAYS = 2;
  const BANK_FEED_SPENDING_ROLES = new Set(['household-cash', 'revolving-credit']);
  function bankFeedFreshness(packet) {
    const asOf = packet && savingsDate(packet.observationAsOf) ? packet.observationAsOf : null;
    const txs = packet && Array.isArray(packet.transactions) ? packet.transactions : null;
    if (!asOf || !txs) return { status: 'unknown', asOf, newestTransactionDate: null, windowStart: null, thresholdDays: BANK_FEED_STALE_DAYS };
    let newest = null;
    for (const tx of txs) {
      if (!tx || !BANK_FEED_SPENDING_ROLES.has(tx.accountRole) || !savingsDate(tx.date) || tx.date > asOf) continue;
      if (!newest || tx.date > newest) newest = tx.date;
    }
    const windowStart = packet.transactionWindow && savingsDate(packet.transactionWindow.startDate)
      ? packet.transactionWindow.startDate : null;
    const stale = !newest || diffDays(newest, asOf) >= BANK_FEED_STALE_DAYS;
    return { status: stale ? 'stale' : 'fresh', asOf, newestTransactionDate: newest, windowStart, thresholdDays: BANK_FEED_STALE_DAYS };
  }

  function hasUnresolvedAccountActuals(packet) {
    const txs = packet && packet.transactions;
    if (!Array.isArray(txs)) return false;
    // A group parent whose children are present is skipped by every consumer
    // (skipSplitParent); the observer's coverage stamp already withholds when
    // any listed child is missing or unmapped (U5).
    return txs.some(tx => tx && tx.accountRole === 'unmapped' && !skipSplitParent(tx, packet));
  }

  function actualsCoverageState(asOf, periodStart, opts, failures) {
    const packet = currentPeriodActualsPacket(opts);
    if (!packet) {
      if (failures) failures.push({ code: 'actuals-missing',
        message: 'No current-period transaction actuals were supplied.' });
      return {
        status: 'absent',
        remainingClaim: 'unavailable',
        pendingStatus: 'unknown',
        observationAsOf: null,
        coverageStart: null,
        coverageThrough: null,
        reason: 'No current-period transaction actuals were supplied.',
      };
    }
    const coverageStart = packet.coverageStart || null;
    const coverageThrough = packet.coverageThrough || null;
    const observationAsOf = packet.observationAsOf || null;
    const pendingStatus = pendingCoverageStatus(packet);
    // Collect the same checks for savings disclosure without changing the
    // incumbent first-failure coverage state or its remaining-claim decision.
    const checks = [
      [Array.isArray(packet.currencyUnconfirmed) && packet.currencyUnconfirmed.length > 0,
        'actuals-currency-unconfirmed', 'incomplete',
        'Transaction currency is unconfirmed for bill evidence. Current remaining amounts unavailable.'],
      [!coverageThrough || coverageThrough < asOf, 'actuals-stale', 'stale',
        'Transaction actuals are not current through the financial as-of.'],
      [coverageStart && periodStart && coverageStart > periodStart, 'actuals-period-coverage', 'incomplete',
        'Transaction coverage starts after the current period origin.'],
      [hasUnresolvedAccountActuals(packet), 'actuals-unmapped-account', 'incomplete',
        'Current-period transactions include an unresolved provider account. Remaining amounts unavailable.'],
      [transactionCoverageStatus(packet) === 'truncated'
        && !(packet.transactionCoverage === 'incomplete'
          && Array.isArray(packet.currencyUnconfirmed) && packet.currencyUnconfirmed.length),
        'actuals-posted-incomplete', 'incomplete',
        postedCoverageFailureReason(packet, false)],
      [pendingStatus !== 'complete', 'actuals-pending-incomplete', 'current',
        'Pending coverage is not complete. Observed pending still constrains remaining; additional unknown pending may exist.'],
    ].filter(row => row[0]);
    // C1 (acceptance 7.6): the observer stamps coverage 'incomplete' when it
    // drops a row, and publishes droppedCategoryRows only when that is the
    // sole gap and each row's one budget category is certain. Only a caller
    // that withholds those categories itself opts in (localizedDrops); every
    // other caller keeps the global withhold.
    const localized = opts && opts.localizedDrops === true ? localizedDroppedCategoryRows(packet) : null;
    if (localized) {
      const at = checks.findIndex(row => row[1] === 'actuals-posted-incomplete');
      if (at >= 0) checks.splice(at, 1);
    }
    if (failures) for (const [, code, , message] of checks) failures.push({ code, message });
    if (checks.length) {
      const [, code, status, reason] = checks[0];
      return {
        status,
        remainingClaim: code === 'actuals-pending-incomplete' ? 'posted-only' : 'unavailable',
        pendingStatus,
        observationAsOf,
        coverageStart,
        coverageThrough,
        reason,
        ...(localized && code === 'actuals-pending-incomplete' ? { droppedCategoryRows: localized } : {}),
      };
    }
    return {
      status: 'current',
      // Provider/account coverage completeness, not named-category remaining
      // precision. Unclassified household spend is a separate claim.
      remainingClaim: 'precise',
      pendingStatus,
      observationAsOf,
      coverageStart,
      coverageThrough,
      reason: null,
      ...(localized ? { droppedCategoryRows: localized } : {}),
    };
  }

  // C1: the observer's localised drops, or null when they cannot be relied
  // on (any malformed row means the global withhold stands).
  function localizedDroppedCategoryRows(packet) {
    if (!packet || packet.coverageExceptCategories !== true || packet.transactionCoverage !== 'incomplete') return null;
    const rows = packet.droppedCategoryRows;
    if (!Array.isArray(rows) || !rows.length) return null;
    const out = [];
    for (const row of rows) {
      if (!row || typeof row.date !== 'string' || !ISO_CALENDAR_DATE.test(row.date) || !realCalendarDate(row.date)
        || typeof row.categoryId !== 'string' || !row.categoryId
        || row.categoryId === 'uncategorised' || row.categoryId === OTHER_SPEND_ID) return null; // 'other-spending' (no category) is allowed
      out.push({ date: String(row.date), categoryId: row.categoryId });
    }
    return out;
  }

  // Completed-window coverage only. A packet that covers the lookback
  // span may classify that window's actuals even when it is not the
  // current operating packet. Fail closed when the window is not
  // covered; do not invent spent.
  function lookbackActualsCoverageState(windowStart, windowEnd, opts) {
    const packet = currentPeriodActualsPacket(opts);
    if (!packet) {
      return {
        status: 'absent',
        remainingClaim: 'unavailable',
        pendingStatus: 'unknown',
        observationAsOf: null,
        coverageStart: null,
        coverageThrough: null,
        reason: 'No current-period transaction actuals were supplied.',
      };
    }
    const coverageStart = packet.coverageStart || null;
    const coverageThrough = packet.coverageThrough || null;
    const observationAsOf = packet.observationAsOf || null;
    const pendingStatus = pendingCoverageStatus(packet);
    if (!coverageThrough || !windowEnd || coverageThrough < windowEnd) {
      return {
        status: 'incomplete',
        remainingClaim: 'unavailable',
        pendingStatus,
        observationAsOf,
        coverageStart,
        coverageThrough,
        reason: 'Transaction actuals do not cover the completed pay period.',
      };
    }
    if (coverageStart && windowStart && coverageStart > windowStart) {
      return {
        status: 'incomplete',
        remainingClaim: 'unavailable',
        pendingStatus,
        observationAsOf,
        coverageStart,
        coverageThrough,
        reason: 'Transaction coverage starts after the completed pay period.',
      };
    }
    if (hasUnresolvedAccountActuals(packet)) {
      return {
        status: 'incomplete',
        remainingClaim: 'unavailable',
        pendingStatus,
        observationAsOf,
        coverageStart,
        coverageThrough,
        reason: 'Unresolved account actuals. Historical spent withheld.',
      };
    }
    const billsOutsideOnly = opts && opts.billsOutsideOmission === true && packet.transactionCoverage === 'incomplete' && packet.coverageOutsideBills === true; // #2433
    if (!billsOutsideOnly && transactionCoverageStatus(packet) === 'truncated') {
      return {
        status: 'incomplete',
        remainingClaim: 'unavailable',
        pendingStatus,
        observationAsOf,
        coverageStart,
        coverageThrough,
        reason: Array.isArray(packet.currencyUnconfirmed) && packet.currencyUnconfirmed.length
          ? 'Transaction currency is unconfirmed for bill evidence. Historical spent withheld.'
          : postedCoverageFailureReason(packet, true),
      };
    }
    if (pendingStatus === 'complete') {
      return {
        status: 'current',
        remainingClaim: 'precise',
        pendingStatus,
        observationAsOf,
        coverageStart,
        coverageThrough,
        reason: null,
      };
    }
    return {
      status: 'current',
      remainingClaim: 'posted-only',
      pendingStatus,
      observationAsOf,
      coverageStart,
      coverageThrough,
      reason: 'Pending coverage is not complete. Observed posted actuals still classify.',
    };
  }

  // Named-category remaining precision. Provider coverage can be complete
  // while household spending is still unclassified; that must not publish a
  // precise named-remaining claim. The incumbent `uncategorised` remainder
  // bucket is not a trusted named Atlas category, so spend assigned there
  // is also classification-incomplete. Transfers, card payments, income,
  // business-excluded, and household-external amounts never reach
  // `unclassified` and do not degrade this claim.
  function categoryRemainingClaimFrom(coverageClaim, unclassified) {
    if (coverageClaim !== 'precise' && coverageClaim !== 'posted-only') {
      return 'unavailable';
    }
    const count = unclassified && Number(unclassified.count) || 0;
    const posted = unclassified && Number(unclassified.posted) || 0;
    const pending = unclassified && Number(unclassified.pending) || 0;
    if (count > 0 || Math.abs(posted) > EPSILON || Math.abs(pending) > EPSILON) {
      return 'classified-incomplete';
    }
    return coverageClaim;
  }

  function emptyCategoryActuals() {
    return {
      byId: new Map(),
      pendingCash: 0,
      unclassified: { posted: 0, pending: 0, count: 0 },
      excluded: {
        transfers: 0, cardPayments: 0, income: 0, business: 0, external: 0,
        bills: 0, refunds: 0, interest: 0,
      },
      // Fail-closed default for the outgoing e-transfer review publication:
      // no collector ran, so there is no list and no count — never a zero
      // that reads as "none found". currentPeriodAction stamps the
      // coverage-derived state onto this shape before publishing.
      outgoingETransfers: { status: 'unavailable-missing', coverage: null, count: null, items: null },
    };
  }

  // Coverage state for the outgoing e-transfer publication. Stricter than
  // actualsCoverageState's legacy defaults: an all-clear requires an
  // explicit observation date, period-covering date bounds, and explicit
  // complete transaction + pending evidence. A missing transactionCoverage
  // field reads 'complete' in the incumbent state and must not manufacture
  // completeness here; the same holds for bounds the incumbent treats as
  // passing when absent. Partial counts stay labelled by the state itself:
  // they are observed subsets, never a complete queue.
  function outgoingETransfersPublication(collectedItems, coverage, opts, asOf, periodStart) {
    const packet = currentPeriodActualsPacket(opts);
    const cov = coverage ? {
      status: coverage.status || null,
      reason: coverage.reason || null,
      observationAsOf: coverage.observationAsOf || null,
      coverageStart: coverage.coverageStart || null,
      coverageThrough: coverage.coverageThrough || null,
      pendingStatus: coverage.pendingStatus || null,
    } : null;
    const fail = status => ({ status, coverage: cov, count: null, items: null });
    if (!packet || !Array.isArray(packet.transactions)) return fail('unavailable-missing');
    if (!coverage || coverage.status === 'absent') return fail('unavailable-missing');
    if (!cov.coverageThrough || (asOf && cov.coverageThrough < asOf)) return fail('unavailable-stale');
    const txCov = packet.transactionCoverage;
    const txComplete = txCov === 'complete'
      || (txCov != null && typeof txCov === 'object' && txCov.complete === true
        && txCov.truncated !== true && txCov.hasMore !== true);
    const pendCov = packet.pendingCoverage;
    const pendComplete = pendCov === 'complete'
      || (pendCov != null && typeof pendCov === 'object' && pendCov.complete === true
        && pendCov.status !== 'insufficient');
    const explicitBounds = !!cov.observationAsOf && !!cov.coverageStart
      && (!periodStart || cov.coverageStart <= periodStart) && txComplete;
    // Provenance (Atlas repair, 2026-10-12): the coverage echo alone cannot
    // carry an all-clear. The observation date must be a real calendar date
    // that does not predate the coverage it claims and is not after the
    // financial as-of; an old or invalidly-dated observation fails closed.
    // The packet's own transaction window must also be present, complete,
    // and actually span the period: coverage derived by falling back to the
    // transactions' own min/max dates, or a window that starts after the
    // period origin or ends before the as-of, is out-of-window evidence and
    // must not produce an all-clear either.
    const win = packet.transactionWindow;
    const provenanceOk = savingsDate(cov.observationAsOf)
      && savingsDate(cov.coverageStart) && savingsDate(cov.coverageThrough)
      && cov.coverageThrough <= cov.observationAsOf
      && (!asOf || cov.observationAsOf <= asOf)
      && !!win && typeof win === 'object'
      && savingsDate(win.startDate) && savingsDate(win.endDate)
      && win.complete === true && win.truncated !== true && win.hasMore !== true
      && (!periodStart || win.startDate <= periodStart)
      && (!asOf || win.endDate >= asOf)
      && cov.coverageStart >= win.startDate && cov.coverageThrough <= win.endDate;
    const items = Array.isArray(collectedItems) ? collectedItems : null;
    // P1 4253396900: the packet's sanitized dates-only evidence of an
    // outgoing e-transfer candidate whose amount could not be qualified
    // (dropped upstream before identity detection). A candidate dated
    // inside this period withholds the all-clear: the publication falls
    // through to available-incomplete with the observed items. Entries
    // dated outside the period do not degrade this period's state.
    const unconfirmed = Array.isArray(packet.outgoingETransferUnconfirmed)
      ? packet.outgoingETransferUnconfirmed : [];
    const unconfirmedInPeriod = unconfirmed.some(entry => entry
      && typeof entry.date === 'string'
      && (!periodStart || entry.date >= periodStart)
      && (!asOf || entry.date <= asOf));
    if (coverage.status === 'current' && coverage.remainingClaim === 'precise'
      && explicitBounds && provenanceOk && pendComplete && !unconfirmedInPeriod) {
      return { status: 'available-complete', coverage: cov, count: items ? items.length : 0, items: items || [] };
    }
    if (coverage.status === 'current' && coverage.remainingClaim === 'posted-only'
      && explicitBounds && provenanceOk && !unconfirmedInPeriod) {
      // posted-only is produced only when pending coverage is the sole
      // failing check, so the observed items are a truthful subset whose
      // only known gap is pending evidence.
      return { status: 'available-posted-only', coverage: cov, count: items ? items.length : null, items };
    }
    return { status: 'available-incomplete', coverage: cov, count: items ? items.length : null, items };
  }

  // Confidence only. Category amount accounting still uses `byId`.
  // Canonical `uncategorised` is a remainder bucket, not a trusted named
  // category, so spend assigned there is classification-incomplete.
  function classificationIncompleteHouseholdSpend(cls) {
    if (!cls) return false;
    if (cls.needsConfirmation) return true;
    if (cls.kind === 'unclassified' || cls.kind === 'unmapped') return true;
    return cls.kind === 'spend' && (cls.categoryId || 'uncategorised') === 'uncategorised';
  }

  function skipSplitParent(tx, packet) {
    if (!tx || tx.isGroup !== true) return false;
    const txs = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
    const id = tx.id != null ? String(tx.id) : null;
    if (!id) {
      return txs.some(child => child && child !== tx && child.parentId);
    }
    return txs.some(child => child && child.parentId != null && String(child.parentId) === id);
  }

  // G3a: the named household category a refund reverses, or null. The
  // refund must be an inbound row (negative amount, reason 'refund') on a
  // household cash or card account, carry no kind hint, and the same row as
  // a charge must classify as confirmed spend in one named budget category
  // (not uncategorised, not needing confirmation, not Other). An
  // unidentified inbound credit returns null and stays excluded.
  function identifiedCategoryRefund(tx, cls, plan, opts) {
    if (!tx || !cls || cls.kind !== 'refund' || cls.reason !== 'refund') return null;
    if (tx.kindHint) return null;
    // A refund that may reverse a linked item purchase (provider-observe
    // linkedItemRefundUnresolved) belongs to no household category: the
    // item's evidence is unresolved instead.
    if (tx.linkedItemRefundUnresolved === true) return null;
    if (tx.accountRole !== 'household-cash' && tx.accountRole !== 'revolving-credit') return null;
    if (tx.currency && String(tx.currency).toLowerCase() !== 'cad') return null;
    if (tx.excludeFromTotals === true || tx.isIncome === true) return null;
    const amt = Number(tx.amount);
    if (!isFinite(amt) || !(amt < 0)) return null;
    const asCharge = classifyCurrentPeriodTransaction(Object.assign({}, tx, { amount: -amt }), plan, opts);
    if (!asCharge || asCharge.kind !== 'spend' || asCharge.householdSpending !== true) return null;
    if (asCharge.needsConfirmation || classificationIncompleteHouseholdSpend(asCharge)) return null;
    const catId = asCharge.categoryId;
    if (!catId || catId === 'uncategorised' || catId === OTHER_SPEND_ID) return null;
    return catId;
  }

  // LEDGER A item 3 (Grok Bot, rule 17; lead option A, 2026-11-16): a refund nets against its
  // category only when the ledger links it to its purchase. A grouped purchase and refund
  // return as one group-parent row (isGroup), the linked form; a standalone refund is
  // unlinked — it never nets, never joins Other, and lists on its own (unlinkedCategoryRefundRows).
  // identifiedCategoryRefund stays the classification, so an unlinked refund never settles
  // expected income. #2048 (LEAD 15 ruling): a group counts once however its child rows
  // change, so a child the ledger grouped under a group parent present in this packet (the
  // parentId link, from Lunch Money's parent_id / group_parent_id) is linked exactly as the
  // parent row is — superseding option A's interim member treatment. Atlas pairs nothing itself; it follows the ledger's link.
  function linkedCategoryRefund(tx, cls, plan, opts) { let linked = !!tx && tx.isGroup === true;
    if (!linked && tx && tx.parentId != null) {
      const packet = opts && (opts.packet || opts.currentPeriodActuals), txs = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
      for (const row of txs) if (row && row !== tx && row.id != null && String(row.id) === String(tx.parentId)) { linked = row.isGroup === true; break; } }
    return linked ? identifiedCategoryRefund(tx, cls, plan, opts) : null;
  }

  function unlinkedCategoryRefund(tx, cls, plan, opts) { return !!identifiedCategoryRefund(tx, cls, plan, opts) && !linkedCategoryRefund(tx, cls, plan, opts); }


  function categoryCommittedActual(row) {
    if (!row) return { posted: 0, pending: 0, committed: 0 };
    const posted = roundCent(row.posted);
    const pending = roundCent(row.pending);
    return { posted, pending, committed: roundCent(posted + pending) };
  }

  const SCHEDULE_TRUST_SETTLEMENT_BASIS = 'schedule-trust-on-due';

  function representedActualMap(opts) {
    const packet = currentPeriodActualsPacket(opts);
    const map = new Map();
    const rows = packet && Array.isArray(packet.representedActuals)
      ? packet.representedActuals : [];
    for (const row of rows) {
      if (!row || !row.id || !row.date) continue;
      // A pending linked debit is not a payment: it never settles an occurrence (see pendingBillKeys).
      if (row.pending === true) continue;
      const amt = row.actual;
      if (typeof amt !== 'number' || !isFinite(amt)) continue;
      const postedOn = row.postedOn && ISO_CALENDAR_DATE.test(String(row.postedOn))
        ? String(row.postedOn) : null;
      const prior = map.get(row.id + '@' + row.date);
      map.set(row.id + '@' + row.date, {
        actual: roundCent(amt),
        postedOn,
        // How many linked posted entries name this occurrence (D2 reads one).
        entries: (prior ? prior.entries : 0) + 1,
        // The bill-paid tie (observer billPaidTie) on every linked posted entry of the occurrence.
        ...(row.paidTie === true && (!prior || prior.paidTie === true) ? { paidTie: true } : {}),
        ...(row.settlementBasis === SCHEDULE_TRUST_SETTLEMENT_BASIS
          ? { settlementBasis: SCHEDULE_TRUST_SETTLEMENT_BASIS } : {}),
      });
    }
    return map;
  }

  function observedActual(observed, id, date) {
    const row = observed && id && date ? observed.get(id + '@' + date) : null;
    if (!row || row.actual == null) return null;
    return row.actual;
  }

  // "Trusted on due date (not seen)": the owner's schedule-trust rule
  // settled this occurrence at its scheduled amount with no bank
  // transaction. A row that prints PAID from such an entry carries the
  // marker; it is never presented as a seen or verified payment.
  function observedSettlementBasis(observed, id, date) {
    const row = observed && id && date ? observed.get(id + '@' + date) : null;
    return row && row.settlementBasis === SCHEDULE_TRUST_SETTLEMENT_BASIS ? row.settlementBasis : null;
  }

  function observedPostedOn(observed, id, date, fallback) {
    const row = observed && id && date ? observed.get(id + '@' + date) : null;
    return (row && row.postedOn) || fallback || null;
  }

  function householdMovement(amount, direction) {
    const mag = Math.abs(Number(amount) || 0);
    if (mag < EPSILON) return 0;
    return direction === 'in' ? roundCent(mag) : roundCent(-mag);
  }

  // Kitchen-counter bill status for the default Plan view. Represented is
  // PAID. Everything else is still due: a bill that is merely due on the
  // as-of day has no bank evidence, so it is never 'pending'. A pending
  // status needs a matched pending debit, which is #907's authority, not a
  // date coincidence. The page must not print settlement code words.
  function glanceBillStatus(settlement, asOf, date) {
    if (settlement === 'represented') return 'PAID';
    return 'still due';
  }

  // Owner-target household lines Dale asked the default view to print.
  // Print only categories that already exist as Atlas plan.budget owner
  // targets. Dale/Amanda guilt-free exist as owner-target ids on the
  // calendar waterfall (Budget → Household budget Q06). Other spend
  // ($800/month plannedMonthly) is a Forecast / Road Ahead planning
  // assumption, not a calendar hold. This kitchen-counter glance is
  // the More-views ten-block, not that Budget print; do not invent
  // further personal rows here.
  const DEFAULT_VIEW_BUDGET_IDS = ['groceries', 'fuel', 'pets', 'restaurants'];
  // Variable owner-target lines the calendar waterfall holds. Medical,
  // children/sports, combined Personal/shopping, and subscriptions are not
  // holds: subscriptions are itemized bills; Lunch Money Dale / Amanda
  // categories map directly to the two guilt-free ids; Shopping/Personal
  // actuals count there too (account/payee/note/tag evidence) and list in Shopping.
  // Other spend (`other-spend`, plannedMonthly 800) is not a calendar
  // hold: owner policy 2026-09-18 keeps that $800/month on Forecast /
  // Road Ahead / trajectory via budgetBreakdown. Owner 2026-09-26 reserves
  // futurePayPeriodReserve on that same category for future pay periods
  // only. calendarHouseholdBudget appends that amount once. It is not a
  // member of this allowlist, not a paydayCyclePlanned smear of $800, and
  // not confirmation Other spending (OTHER_SPENDING_ID).
  const CALENDAR_PERIOD_BUDGET_IDS = [
    'groceries', 'fuel', 'household', 'pets', 'restaurants',
    'dale-guilt-free', 'amanda-guilt-free',
  ];

  // Explicit Lunch Money category Uncategorised matches the incumbent
  // remainder category as spend. That assignment is not a trusted named
  // Household Budget row. The payday sheet counts it once in Other
  // Spending, the same residual blank and needsConfirmation rows already
  // use. Named non-calendar categories stay out.
  function isUncategorisedRemainderSpend(cls) {
    if (!cls || cls.kind !== 'spend') return false;
    if (cls.needsConfirmation) return false;
    const catId = cls.atlasRow || cls.categoryId;
    return catId === 'uncategorised';
  }

  // Incumbent Household Budget supporting-row predicate. calendarHouseholdBudget
  // and the overlay sanitizer share this so merchant identity is not a second
  // membership authority.
  function householdBudgetSupportingSpendEligible(cls) {
    if (!cls) return false;
    if (cls.kind === 'transfer' || cls.kind === 'internal-movement'
      || cls.kind === 'card-payment' || cls.kind === 'income'
      || cls.kind === 'business' || cls.kind === 'external' || cls.kind === 'bill'
      || cls.kind === 'refund' || cls.kind === 'interest' || cls.kind === 'unmapped'
      || cls.kind === 'savings-item' || cls.kind === 'savings-paid'
      || cls.kind === 'held-outflow' || cls.kind === 'hold-release') {
      return false;
    }
    if (cls.needsConfirmation || cls.kind === 'unclassified') return true;
    if (isUncategorisedRemainderSpend(cls)) return true;
    const catId = cls.atlasRow || cls.categoryId;
    return !!(catId && (CALENDAR_PERIOD_BUDGET_IDS.indexOf(catId) >= 0 || catId === SHOPPING_ROW_ID));
  }
  function otherSpendingEvidenceEligible(cls) {
    return householdBudgetSupportingSpendEligible(cls)
      && (cls.needsConfirmation || cls.kind === 'unclassified'
        || isUncategorisedRemainderSpend(cls));
  }
  const DEFAULT_VIEW_BUDGET_LABELS = {
    groceries: 'Groceries',
    fuel: 'Fuel',
    pets: 'Dog food',
    restaurants: 'Eating out',
    household: 'Household',
    'dale-guilt-free': 'Dale guilt-free spending',
    'amanda-guilt-free': 'Amanda guilt-free spending',
    'other-spend': 'Other spend',
  };
  const OTHER_SPENDING_ID = 'other-spending', SHOPPING_ROW_ID = 'shopping'; // #1760: Shopping, a printed row, no target
  const OTHER_SPEND_ID = 'other-spend';
  const FUTURE_OTHER_SPEND_LABEL = 'Other Spend';

  // Owner planning assumption on the incumbent other-spend category.
  // futurePayPeriodReserve is a future pay-period Household Budget hold.
  // It is not plannedMonthly, not plannedPayday, and not a historical
  // average. Absent, non-finite, or non-positive publishes nothing.
  // Owner 2026-10-04: one dated, every-Seaspan Other target. The existing
  // Other reconciliation remains its actual; a budget does not assign merchants.
  function otherSpendPayPeriodTarget(plan, periodStart) {
    const cat = ((plan && plan.budget && plan.budget.categories) || []).find(row => row && row.id === OTHER_SPEND_ID);
    if (!cat || !savingsDate(cat.targetEffectiveFrom) || !savingsDate(periodStart)
        || periodStart < cat.targetEffectiveFrom || cat.plannedPayday == null) return null;
    const amount = cat.plannedPayday;
    return typeof amount === 'number' && isFinite(amount) && amount >= 0 ? roundCent(amount) : null;
  }

  function futurePayPeriodOtherSpend(plan, periodStart) {
    const cats = (plan && plan.budget && plan.budget.categories) || [];
    let cat = null;
    for (let i = 0; i < cats.length; i++) {
      if (cats[i] && cats[i].id === OTHER_SPEND_ID) cat = cats[i];
    }
    if (!cat) return null;
    const current = otherSpendPayPeriodTarget(plan, periodStart);
    if (current != null) return current;
    // Retired targets are dated history only; they are never added to the new target.
    const prior = Array.isArray(cat.targetHistory) && cat.targetHistory.find(row => row
      && savingsDate(periodStart) && savingsDate(row.effectiveThrough) && periodStart <= row.effectiveThrough);
    const reserve = prior ? prior.futurePayPeriodReserve : cat.futurePayPeriodReserve;
    if (reserve == null) return null;
    const amount = Number(reserve);
    if (!isFinite(amount) || !(amount > 0)) return null;
    return roundCent(amount);
  }

  function currentPeriodBills(plan, asOf, origin, periodLast, opts) {
    const represented = representedKeySet(plan, opts, asOf);
    const observed = representedActualMap(opts);
    const cycle = spendingCycle(plan, asOf);
    const events = expandEvents(plan, origin, periodLast,
      Object.assign({}, opts || {}, { keepRepresented: true }));
    // H2-9: the card ledger's covered minimums, read once through the same holder the
    // Bills rows use (coveredCardMinimum), so this list never asks to pay a covered minimum.
    const coverageRead = { ...(opts || {}), cardCoverageReuse: cardCoverageHolderFor(plan, asOf, opts || {}) };
    const coverageKnown = probeCardCoverage(plan, asOf, coverageRead);
    events.push(...carriedCardRemainderEvents(plan, asOf, coverageKnown, origin, periodLast));
    const items = [];
    const seen = new Set();
    for (const e of events) {
      if (!isJointCashOutflow(e)) continue;
      if (e.kind !== 'obligation' && e.kind !== 'bill' && e.kind !== 'commitment') continue;
      // The evidence lookback can span several paydays. Keep its commitment
      // history, but never list a prior bill or minimum as still due today.
      if (e.kind !== 'commitment' && cycle && e.date < cycle.start
          && !represented.has(e.id + '@' + e.date)) continue;
      // expandEvents checks settlement against its lookback start. This
      // action list instead answers what is still required at asOf. A
      // commitment satisfied since that earlier start must not reappear as
      // unverified; keep its dated history and the existing cash walk intact.
      let settlementLinkedPaid, settlementRemaining, plannedOverride;
      if (e.kind === 'commitment') {
        const row = (plan.commitments || []).find(c => c && c.id === e.id);
        if (row && commitmentSettledBy(row, asOf)) continue;
        // Settlement relief for this list is pinned to asOf, not to the
        // walk start the event was expanded from: a link effective between
        // origin and asOf still relieves here. Planned stays the original
        // stated cost (the event carries it as plannedAmount when the walk
        // already relieved it); only remaining moves. Uncertain evidence
        // withholds remaining (null) rather than printing a known figure.
        // A4b: the gate is the relief reading itself (evidence or links).
        const reliefNow = row && opts ? savingsReliefIndex(plan, asOf, opts) : null;
        if (reliefNow) {
          const plannedCents = e.plannedAmount != null ? savingsCents(e.plannedAmount) : savingsCents(-e.amount);
          const judged = settlementRowRelief(reliefNow, row, plannedCents);
          if (judged) {
            if (plannedCents != null) plannedOverride = plannedCents / 100;
            if (judged.uncertain) { settlementLinkedPaid = null; settlementRemaining = null; }
            else if (!judged.remainingCents) continue; // fully relieved by asOf: like settled, it does not reappear
            else { settlementLinkedPaid = judged.linkedPaidCents / 100; settlementRemaining = judged.remainingCents / 100; }
          }
        }
      }
      const amt = e.minimumAmount != null ? e.minimumAmount : -e.amount;
      if (!(amt > EPSILON)) continue;
      const key = (e.id || e.label) + '@' + e.date;
      if (seen.has(key)) continue;
      seen.add(key);
      const paid = !!(e.id && represented.has(e.id + '@' + e.date));
      // D2: the same owner as the Bills rows: a fixed bill paid in part is
      // still required at asOf for its remainder.
      const partPaid = paid ? fixedBillPartialPayment(e, amt, observed) : null;
      if (partPaid && cycle && e.date < cycle.start) continue;
      let settlement;
      let actual;
      let remaining;
      if (paid) {
        settlement = 'represented';
        actual = observedActual(observed, e.id, e.date);
        remaining = partPaid ? partPaid.remainderCents / 100 : 0;
      } else if (e.date >= asOf) {
        settlement = 'upcoming';
        actual = 0;
        remaining = settlementRemaining !== undefined ? settlementRemaining : roundCent(amt);
      } else {
        settlement = 'unverified';
        actual = null;
        remaining = settlementRemaining !== undefined ? settlementRemaining : roundCent(amt);
      }
      const sent = minimumPaymentFor(plan, e, asOf, opts);
      const coveredRaw = !paid && !sent && e.kind === 'obligation' && savingsCents(amt) != null
        ? coveredCardMinimum(plan, e, asOf, coverageRead, coverageKnown) : null;
      const covered = coveredRaw && coveredRaw.due === savingsCents(amt) ? coveredRaw : null;
      items.push({
        id: e.id,
        label: e.label,
        kind: e.kind,
        date: e.date,
        planned: roundCent(plannedOverride !== undefined ? plannedOverride : amt),
        ...(settlementLinkedPaid !== undefined ? { linkedPaid: settlementLinkedPaid } : {}),
        actual,
        remaining,
        settlement,
        evidenceDate: paid ? observedPostedOn(observed, e.id, e.date, e.date) : null,
        ...(partPaid ? { partlyPaidRemainder: true } : {}),
        ...(paid && observedSettlementBasis(observed, e.id, e.date)
          ? { settlementBasis: observedSettlementBasis(observed, e.id, e.date) } : {}),
        ...(e.fundingAccount ? { fundingAccount: e.fundingAccount,
          payingAccount: e.payingAccount, merchantPayingAccount: e.merchantPayingAccount,
          payerLabel: e.payerLabel } : {}),
        ...(e.occurrenceKey ? { occurrenceKey: e.occurrenceKey, scheduledDate: e.scheduledDate } : {}),
        ...(sent ? { ...sent, date: e.date, actual: null,
          remaining: sent.issuerMinimumStatus === 'satisfied' ? 0 : null,
          settlement: sent.issuerMinimumStatus === 'satisfied' ? 'represented' : 'unverified' } : {}),
        ...(covered ? covered.full
          ? { actual: covered.evidence.paid ?? covered.evidence.covered, remaining: 0, settlement: 'represented', minimumCoverage: covered.evidence }
          : { actual: covered.evidence.covered, remaining: (covered.due - covered.covered) / 100,
            minimumCoverage: covered.evidence } : {}),
        ...occurrenceTrustFields(e),
      });
    }
    // A settlement-uncertain commitment whose link was already effective
    // at the walk origin emitted no event at all (expandEvents withholds
    // it), so the loop above never saw it: without this pass it would
    // vanish from the action list as though nothing were owed. Name it
    // here with its original planned cost and an unknown (null)
    // remaining — the same fail-closed shape the asOf recheck gives an
    // uncertain row that did emit an event. Known full relief stays
    // absent, exactly like settled; represented payment stays the
    // incumbent publication and is not re-opened here.
    {
      const reliefAtAsOf = opts ? savingsReliefIndex(plan, asOf, opts) : null;
      if (reliefAtAsOf) {
        // The disabled exclusion expandEvents applies binds this pass
        // too (repair round 3): a disabled commitment is omitted from
        // expansion, and the fallback must not resurrect it.
        const disabled = new Set(opts.disabled || []);
        for (const row of plan.commitments || []) {
          if (!row || row.id == null) continue;
          if (disabled.has(row.id)) continue;
          if (commitmentSettledBy(row, asOf)) continue;
          if (commitmentFlexibility(row) === 'optional') continue;
          const cashDate = commitmentCashDate(row);
          if (!cashDate || cashDate < origin || cashDate > periodLast) continue;
          if (represented.has(row.id + '@' + cashDate)) continue;
          const amount = commitmentNeed(row);
          // Settlement uncertainty is judged BEFORE the absent-amount
          // skip (repair round 3): a ranged commitment has no fixed
          // amount to price, but a qualifying link still makes its
          // remaining uncertain under v1, and skipping on the absent
          // amount dropped it from the action list entirely. Judged
          // with no amount, an unpriced row is uncertain exactly when
          // a qualifying link names it; unlinked rows keep their
          // incumbent absence, and planned publishes null for a row
          // with no single stated cost.
          const judged = settlementRowRelief(reliefAtAsOf, row,
            amount != null ? savingsCents(amount) : null);
          if (!judged || !judged.uncertain) continue;
          const key = (row.id || row.label) + '@' + cashDate;
          if (seen.has(key)) continue;
          seen.add(key);
          items.push({
            id: row.id,
            label: row.label,
            kind: 'commitment',
            date: cashDate,
            planned: amount != null ? roundCent(amount) : null,
            linkedPaid: null,
            actual: cashDate >= asOf ? 0 : null,
            remaining: null,
            settlement: cashDate >= asOf ? 'upcoming' : 'unverified',
            evidenceDate: null,
            ...occurrenceTrustFields({ confidence: row.confidence }),
          });
        }
      }
    }
    return items;
  }

  // Represented income already inside this pay period. Same keepRepresented
  // walk as currentPeriodBills; this is not a second calendar. Upcoming
  // income is not already paid and is omitted. The default glance does not
  // print this whole period set: currentPeriodAction.thisPaydayPaid keeps
  // only the payday date.
  function currentPeriodInflows(plan, asOf, origin, periodLast, opts) {
    const represented = representedKeySet(plan, opts, asOf);
    const notRelied = notReliedUponKeySet(plan, opts, asOf);
    const observed = representedActualMap(opts);
    applyOverlayChildBenefitRepresentation(plan, opts, represented, observed);
    const events = expandEvents(plan, origin, periodLast,
      Object.assign({}, opts || {}, { keepRepresented: true }));
    const items = [];
    const seen = new Set();
    for (const e of events) {
      if (!e || e.kind !== 'income') continue;
      const amt = e.amount;
      if (!(amt > EPSILON)) continue;
      const key = (e.id || e.label) + '@' + e.date;
      if (seen.has(key)) continue;
      seen.add(key);
      if (e.id && notRelied.has(e.id + '@' + e.date)) {
        items.push({
          id: e.id,
          label: e.label,
          kind: 'income',
          date: e.date,
          planned: roundCent(amt),
          actual: null,
          remaining: 0,
          settlement: 'not-relied-upon',
          evidenceDate: null,
          confidence: e.confidence || null,
          notReliedUpon: true,
          notReliedUponReason: notReliedUponReason(plan, opts, e.id, e.date),
        });
        continue;
      }
      if (!(e.id && represented.has(e.id + '@' + e.date))) continue;
      items.push({
        id: e.id,
        label: e.label,
        kind: 'income',
        date: e.date,
        planned: roundCent(amt),
        actual: observedActual(observed, e.id, e.date),
        remaining: 0,
        settlement: 'represented',
        evidenceDate: observedPostedOn(observed, e.id, e.date, e.date),
        confidence: e.confidence || null,
      });
    }
    return items;
  }

  // Settlement classification only: represented / upcoming / unverified for
  // current-period joint-cash bills. Does not compute recommend, weekly cap,
  // or paydayAllocation. currentPeriodAction remains the household action
  // surface and consumes this same bill list.
  function currentPeriodObligationStates(plan, asOf, opts) {
    opts = opts || {};
    const cal = opts.paydayCalendar || paydayCalendar(plan, asOf, opts);
    const origin = opts.periodOrigin
      || (opts.preservePaydayPeriodOrigin
        ? paydayPeriodOrigin(plan, asOf, Object.assign({}, opts, { paydayCalendar: cal }))
        : periodOriginDate(plan, asOf, cal.todayIsPayday));
    return {
      asOf,
      mode: cal.mode,
      periodStart: origin,
      periodEnd: cal.periodLast,
      nextPayday: cal.subsequent,
      bills: currentPeriodBills(plan, asOf, origin, cal.periodLast, opts),
    };
  }

  // The payday whose cheque is in play: the current Seaspan cycle start.
  // Distinct from periodOriginDate, which may reach back through a live
  // overlay priorAsOf so elapsed actuals still subtract from that opening.
  // Amanda salary and other income ≥ the payday floor do not become thisPayday.
  function thisPaydayDate(plan, asOf, opts, cal) {
    const seaspan = seaspanPaydayFromCycle(plan, asOf);
    if (seaspan) return seaspan.cycle.start;
    cal = cal || paydayCalendar(plan, asOf, opts);
    if (cal.todayIsPayday) return asOf;
    return previousPaydayDate(plan, asOf, opts) || asOf;
  }

  function onceBillIdsBeforePayday(plan, paydayDate) {
    const ids = new Set();
    for (const bill of (plan && plan.bills) || []) {
      if (bill && bill.frequency === 'once' && bill.id && bill.date
        && bill.date < paydayDate) {
        ids.add(bill.id);
      }
    }
    return ids;
  }

  // Already paid from this payday's cheque: represented inflows and bills
  // whose scheduled date or posting date is the payday itself. A card min
  // due earlier in the period can land here when an identified extra
  // payment posted on payday. Mid-period child benefit and previous-cycle
  // once stubs are period history, not this payday.
  function glanceRowOnPayday(row, paydayDate) {
    if (!row || !paydayDate) return false;
    return row.date === paydayDate || row.evidenceDate === paydayDate;
  }

  function thisPaydayPaidFrom(inflows, bills, paydayDate) {
    const paidIn = (inflows || []).filter(row => glanceRowOnPayday(row, paydayDate)
      && row.settlement !== 'not-relied-upon'
      && row.notReliedUpon !== true)
      .map(row => {
        const displayDate = (row.evidenceDate && row.evidenceDate === paydayDate)
          ? row.evidenceDate : (row.date || row.evidenceDate);
        const raw = row.actual != null ? row.actual : row.planned;
        return Object.assign({}, row, {
          date: displayDate || row.date,
          movement: householdMovement(raw, 'in'),
        });
      });
    const paidOut = (bills || []).filter(row => row
        && row.settlement === 'represented'
        && glanceRowOnPayday(row, paydayDate))
      .map(row => {
        const displayDate = (row.evidenceDate && row.evidenceDate === paydayDate)
          ? row.evidenceDate : (row.date || row.evidenceDate);
        const raw = row.actual != null ? row.actual : row.planned;
        return Object.assign({}, row, {
          date: displayDate || row.date,
          movement: householdMovement(raw, 'out'),
        });
      });
    return {
      payday: paydayDate,
      inflows: paidIn,
      bills: paidOut,
    };
  }

  // Still due from this payday's leftover cash. Drops carried once-rows
  // dated before this payday (previous cheque / posting-unknown stubs).
  // Keeps overdue recurring obligations (Travel Visa min) and bills due
  // on or after this payday (TD fees). Amounts copy paydayAllocation /
  // current-period remaining; this does not invent a payee. Glance
  // movement is money out (−) without flipping allocation math.
  function thisPaydayDueFrom(plan, paydayDate, alloc, bills) {
    const skip = onceBillIdsBeforePayday(plan, paydayDate);
    const byKey = new Map();
    for (const row of bills || []) {
      if (row && row.id && row.date) byKey.set(row.id + '@' + row.date, row);
    }
    const items = [];
    // At the calendar cutover the cash allocation still belongs to the bank
    // day. The new window can list its own scheduled dues without allocations.
    const due = alloc ? alloc.obligations?.items || [] : bills || [];
    for (const item of due) {
      if (!item) continue;
      if (item.settlement === 'represented' && (alloc || item.partlyPaidRemainder !== true)) continue;
      if (item.id && skip.has(item.id)) continue;
      const bill = byKey.get((item.id || '') + '@' + item.date);
      // D2: a fixed bill paid in part is still due this payday for its remainder.
      if (bill && bill.settlement === 'represented' && bill.partlyPaidRemainder !== true) continue;
      const amount = roundCent(alloc ? item.amount : item.planned);
      const remaining = bill && bill.remaining != null ? bill.remaining : amount;
      items.push({
        id: item.id,
        label: item.label,
        kind: item.kind,
        date: item.date,
        planned: amount,
        amount,
        allocated: item.allocated != null ? item.allocated : null,
        remaining,
        actual: bill && (alloc || bill.settlement === 'represented') && bill.actual != null ? bill.actual : null,
        settlement: (bill && bill.settlement) || item.settlement,
        ...(item.fundingAccount ? { fundingAccount: item.fundingAccount,
          payingAccount: item.payingAccount, merchantPayingAccount: item.merchantPayingAccount,
          payerLabel: item.payerLabel } : {}),
        ...occurrenceTrustFields({
          confidence: item.confidence || (bill && bill.confidence) || null,
          dateConfidence: item.dateConfidence || (bill && bill.dateConfidence)
        }),
        movement: householdMovement(remaining != null ? remaining : amount, 'out'),
      });
    }
    return items;
  }

  // Bills this pay period for the default glance: from this payday date
  // through this pay period's bills. Paid stay listed. Previous-cycle
  // once stubs and mid-period inflows before this payday stay off the
  // glance. Combines thisPaydayPaid + thisPaydayDue plus later-in-period
  // represented bills; it does not dump current-period history.
  function thisPeriodGlanceFrom(plan, paydayDate, periodLast, asOf, alloc, inflows, bills) {
    const paid = thisPaydayPaidFrom(inflows, bills, paydayDate);
    const due = thisPaydayDueFrom(plan, paydayDate, alloc, bills);
    const skip = onceBillIdsBeforePayday(plan, paydayDate);
    const seen = new Set();
    const items = [];
    const push = row => {
      if (!row) return;
      const key = (row.id || row.label || '') + '@' + (row.date || '');
      if (seen.has(key)) return;
      seen.add(key);
      items.push(row);
    };
    for (const row of paid.inflows || []) {
      push(Object.assign({}, row, {
        status: 'in',
        glanceKind: 'in',
      }));
    }
    for (const row of paid.bills || []) {
      push(Object.assign({}, row, {
        status: 'PAID',
        glanceKind: 'paid',
      }));
    }
    for (const row of bills || []) {
      if (!row || row.settlement !== 'represented') continue;
      if (row.id && skip.has(row.id)) continue;
      if (!(row.date && paydayDate && row.date > paydayDate && periodLast
          && row.date <= periodLast)) continue;
      const raw = row.actual != null ? row.actual : row.planned;
      push(Object.assign({}, row, {
        status: 'PAID',
        glanceKind: 'paid',
        movement: householdMovement(raw, 'out'),
      }));
    }
    for (const row of due) {
      push(Object.assign({}, row, {
        status: glanceBillStatus(row.settlement, asOf, row.date),
        glanceKind: 'still-due',
      }));
    }
    items.sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))
      || String(a.label || '').localeCompare(String(b.label || '')));
    return items;
  }

  function householdBudgetGlance(plan, alloc) {
    const byId = new Map();
    for (const row of ((alloc && alloc.essentials && alloc.essentials.items) || [])) {
      if (row && row.id) byId.set(row.id, row);
    }
    const items = [];
    for (const cat of (plan && plan.budget && plan.budget.categories) || []) {
      if (!cat || DEFAULT_VIEW_BUDGET_IDS.indexOf(cat.id) < 0) continue;
      if (cat.plannedMonthly == null && cat.plannedWeekly == null
        && cat.plannedPayday == null && !cat.ownerLine) continue;
      const hold = byId.get(cat.id);
      const monthly = ownerTargetMonthly(cat, alloc && alloc.asOf);
      const amount = hold && hold.required != null
        ? hold.required
        : (monthly != null ? monthly : null);
      // Null only. A fully spent Groceries / Fuel / Pets / Eating-out
      // line still belongs on the kitchen-counter glance at $0.
      // Household is not in DEFAULT_VIEW_BUDGET_IDS; its explicit $0
      // monthly baseline is omitted by paydayCyclePlanned, not here.
      if (amount == null) continue;
      items.push({
        id: cat.id,
        label: DEFAULT_VIEW_BUDGET_LABELS[cat.id] || cat.ownerLine || cat.label,
        amount: roundCent(amount),
        monthly: monthly != null
          ? monthly
          : (hold && hold.monthly != null ? hold.monthly : null),
        inEssentialHold: !!hold,
      });
    }
    return items;
  }

  function revolvingCardsGlance(plan, debts, extraDebt) {
    const priority = debtPriority(plan, debts || []);
    const byId = new Map((debts || []).map(d => [d.id, d]));
    const revolving = (priority.order || []).filter(row => {
      if (!row || row.id === 'heloc' || row.id === 'mortgage') return false;
      const d = byId.get(row.id);
      return d && !d.secured;
    });
    const extra = extraDebt || {};
    const targetId = extra.target && extra.target.id;
    const first = (targetId && revolving.find(row => row.id === targetId))
      || revolving[0]
      || null;
    const firstDebt = first ? byId.get(first.id) : null;
    const extraAmount = extra.allocated != null ? Number(extra.allocated) || 0 : 0;
    const firstCard = first ? {
      id: first.id,
      label: first.label,
      balance: first.balance,
      rate: first.rate,
      minimum: firstDebt && firstDebt.payment != null
        ? roundCent(firstDebt.payment) : null,
      extraThisPayday: roundCent(extraAmount),
      ...staleBalanceFields(firstDebt),
    } : null;
    const otherCards = revolving
      .filter(row => !first || row.id !== first.id)
      .map(row => {
        const d = byId.get(row.id);
        return {
          id: row.id,
          label: row.label,
          balance: row.balance,
          rate: row.rate,
          minimum: d && d.payment != null ? roundCent(d.payment) : null,
          ...staleBalanceFields(d),
        };
      });
    return { firstCard, otherCards };
  }

  function bigPurchasesGlance(plans, alloc, range) {
    const byId = new Map();
    for (const row of (alloc && alloc.futureCosts) || []) {
      if (row && row.id) byId.set(row.id, row);
    }
    return (plans || [])
      .filter(row => {
        if (!row || row.flexibility === 'optional') return false;
        if (!range) return true;
        if (!row.date) return false;
        return row.date >= range.start && row.date <= range.end;
      })
      .map(row => {
        const payday = byId.get(row.id);
        return {
          id: row.id,
          label: row.label,
          date: row.date || null,
          when: row.when || null,
          cost: row.need != null ? roundCent(row.need) : null,
          savedSoFar: 0,
          setAsideThisPayday: payday && payday.allocated != null
            ? roundCent(payday.allocated) : 0,
        };
      });
  }

  // Presentation leftover after the default-view consuming blocks, from
  // already-allocated paydayAllocation amounts. Does not re-run the
  // waterfall or flip leftover math. Protected-path cash stays inside
  // leftover because that block is not on the default view.
  function runningLeftoverFromAlloc(available, allocatedObligations, allocatedEssentials,
      allocatedExtraDebt, futureTaken) {
    const currentBalance = roundCent(available);
    const afterBills = roundCent(currentBalance - (Number(allocatedObligations) || 0));
    const afterHouseholdBudget = roundCent(afterBills - (Number(allocatedEssentials) || 0));
    const afterDebtRepayment = roundCent(afterHouseholdBudget - (Number(allocatedExtraDebt) || 0));
    const afterBigPurchases = roundCent(afterDebtRepayment - (Number(futureTaken) || 0));
    return {
      currentBalance,
      afterBills,
      afterHouseholdBudget,
      afterDebtRepayment,
      afterBigPurchases,
    };
  }

  // Start-of-day cash the existing walk already produced. First simulated
  // day uses that week's opening (cash before that day's events). Later
  // days use the previous close. Null when the walk does not cover the
  // date — callers must not invent a second cash engine.
  function startOfDayCash(sim, date) {
    if (!sim || !date || !Array.isArray(sim.daily)) return null;
    const idx = sim.daily.findIndex(d => d.date === date);
    if (idx < 0) return null;
    if (idx === 0) {
      const week = (sim.weeks || []).find(w => w && w.start === date);
      if (week && week.opening != null && isFinite(Number(week.opening))) {
        return roundCent(week.opening);
      }
      return null;
    }
    const prev = sim.daily[idx - 1];
    if (!prev || prev.balance == null || !isFinite(Number(prev.balance))) return null;
    return roundCent(prev.balance);
  }

  function incomeOnDate(plan, date, opts) {
    if (!date) return 0;
    const events = expandEvents(plan, date, date, opts);
    let sum = 0;
    for (const e of events || []) {
      if (!e || e.kind !== 'income' || e.date !== date) continue;
      if (e.amount > EPSILON) sum += e.amount;
    }
    return roundCent(sum);
  }

  function unpaidJointCashInRange(plan, start, end, opts, walkEvents) {
    if (!start || !end) return 0;
    const events = walkEvents || expandEvents(plan, start, end, opts);
    const skipOnce = onceBillIdsBeforePayday(plan, start);
    let sum = 0;
    for (const e of events || []) {
      if (!e || !e.date || e.date < start || e.date > end) continue;
      if (!isJointCashOutflow(e) && !e.cardPaid) continue;
      if (e.kind !== 'obligation' && e.kind !== 'bill' && e.kind !== 'commitment') continue;
      if (e.id && skipOnce.has(e.id)) continue;
      // A savings-funded yearly cost (home insurance) is a savings item only,
      // never a Bills occurrence in a pay-period or week view.
      if (isSavingsFundedPaydayBillEvent(e, plan)) continue;
      const amt = -operatingEventAmount(e);
      if (amt > EPSILON) sum += amt;
    }
    return roundCent(sum);
  }

  // Planned bills and inflows for a span Forecast already owns. Settlement
  // is judged against the live as-of, so a future span is still due / in.
  // Date-clipped so a carried once stub cannot appear as that span's bill.
  function layoutGlanceFrom(plan, start, end, asOf, opts) {
    const represented = representedKeySet(plan, opts, asOf);
    const observed = representedActualMap(opts);
    const events = expandEvents(plan, start, end,
      Object.assign({}, opts || {}, { keepRepresented: true }));
    const skipOnce = onceBillIdsBeforePayday(plan, start);
    const items = [];
    const seen = new Set();
    const push = row => {
      if (!row) return;
      const key = (row.id || row.label || '') + '@' + (row.date || '');
      if (seen.has(key)) return;
      seen.add(key);
      items.push(row);
    };
    for (const e of events || []) {
      if (!e || !e.date || e.date < start || e.date > end) continue;
      if (e.kind === 'income') {
        const amt = e.amount;
        if (!(amt > EPSILON)) continue;
        const paid = !!(e.id && represented.has(e.id + '@' + e.date));
        const actual = paid ? observedActual(observed, e.id, e.date) : null;
        const raw = actual != null ? actual : amt;
        push({
          id: e.id,
          label: e.label,
          kind: 'income',
          date: e.date,
          planned: roundCent(amt),
          actual,
          remaining: paid ? 0 : roundCent(amt),
          settlement: paid ? 'represented' : paydaySettlementState(e.date, asOf),
          status: 'in',
          glanceKind: 'in',
          movement: householdMovement(raw, 'in'),
          confidence: e.confidence || null,
        });
        continue;
      }
      if (!isJointCashOutflow(e) && !e.cardPaid) continue;
      if (e.kind !== 'obligation' && e.kind !== 'bill' && e.kind !== 'commitment') continue;
      if (e.id && skipOnce.has(e.id)) continue;
      // Same rule as unpaidJointCashInRange above: a savings-funded yearly
      // cost is not a Bills row, so these rows and that total agree.
      if (isSavingsFundedPaydayBillEvent(e, plan)) continue;
      const amt = -e.amount;
      if (!(amt > EPSILON)) continue;
      const paid = !!(e.id && represented.has(e.id + '@' + e.date));
      let settlement;
      let actual;
      let remaining;
      if (paid) {
        settlement = 'represented';
        actual = observedActual(observed, e.id, e.date);
        remaining = 0;
      } else if (e.date >= asOf) {
        settlement = 'upcoming';
        actual = 0;
        remaining = roundCent(amt);
      } else {
        settlement = 'unverified';
        actual = null;
        remaining = roundCent(amt);
      }
      const raw = paid && actual != null ? actual : (remaining != null ? remaining : amt);
      const status = glanceBillStatus(settlement, asOf, e.date);
      const trustedBasis = paid ? observedSettlementBasis(observed, e.id, e.date) : null;
      push({
        id: e.id,
        label: e.label,
        kind: e.kind,
        date: e.date,
        planned: roundCent(amt),
        actual,
        remaining,
        settlement,
        status,
        glanceKind: status === 'PAID' ? 'paid' : 'still-due',
        movement: householdMovement(raw, 'out'),
        ...(trustedBasis ? { settlementBasis: trustedBasis } : {}),
        ...occurrenceTrustFields(e),
        // #821 finding 11: paid on an owner trust rule, not seen. Only a
        // confirmed tag weakens to estimated; a less certain one stays.
        ...(trustedBasis ? trustWeakenedConfidence(e) : {}),
      });
    }
    items.sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))
      || String(a.label || '').localeCompare(String(b.label || '')));
    return items;
  }

  function seaspanPaydaysInSpan(plan, start, end) {
    const from = financialDate(start);
    const to = financialDate(end);
    if (!from || !to) return [];
    const stream = seaspanPayroll(plan);
    const anchor = stream && financialDate(stream.anchor);
    if (!anchor) return [];
    return biweeklyDates(anchor, from, to);
  }

  // Owner payday cadence. Absent/unknown stays every Seaspan payday — the
  // incumbent plannedPayday meaning. first-seaspan-of-month assigns the
  // payday amount to the earliest Seaspan pay-period start in that
  // YYYY-MM only. Year is part of the month identity.
  // every-other-seaspan assigns the payday amount to alternating
  // Seaspan period starts from Forecast.spendingCycle. The ON phase is
  // the cycle that contains paydayCadenceAnchor. Periods 0, 2, 4… 14-day
  // steps from that ON start hold; 1, 3, 5… do not. An owner-maintained
  // paydayCadenceRestarts entry can move the phase origin forward (see
  // everyOtherSeaspanPhaseStart). Hold cadence only — not a second
  // payroll calendar.
  const FIRST_SEASPAN_OF_MONTH = 'first-seaspan-of-month';
  const EVERY_OTHER_SEASPAN = 'every-other-seaspan';
  function paydayCadence(cat) {
    return cat && typeof cat.paydayCadence === 'string' ? cat.paydayCadence : null;
  }
  function isFirstSeaspanOfMonthCadence(cat) {
    return paydayCadence(cat) === FIRST_SEASPAN_OF_MONTH;
  }
  function isEveryOtherSeaspanCadence(cat) {
    return paydayCadence(cat) === EVERY_OTHER_SEASPAN;
  }
  function everyOtherSeaspanOnStart(plan, cat) {
    if (!isEveryOtherSeaspanCadence(cat)) return null;
    const raw = financialDate(cat.paydayCadenceAnchor);
    if (!raw || !plan) return null;
    const cycle = spendingCycle(plan, raw);
    return (cycle && cycle.start) || null;
  }
  // Owner-maintained cadence restarts (paydayCadenceRestarts: date,
  // reason, source; never an amount). Each entry names a pay-period start
  // that is ON, and from that period forward the alternating cadence is
  // measured from it instead of the previous phase origin. The phase
  // origin for a period is the latest of the anchor and any restart at or
  // before it, so periods earlier than a restart keep the previous phase.
  // No ledger evidence is read for the cadence: the owner maintains the
  // list (lead replacement decision on PR #1127, 2026-11-13).
  function everyOtherSeaspanPhaseStart(plan, cat, day) {
    const anchorStart = everyOtherSeaspanOnStart(plan, cat);
    if (!anchorStart) return null;
    let phaseStart = anchorStart <= day ? anchorStart : null;
    const restarts = cat && Array.isArray(cat.paydayCadenceRestarts)
      ? cat.paydayCadenceRestarts : [];
    for (const row of restarts) {
      const raw = row && financialDate(row.periodStart);
      if (!raw) continue;
      const cycle = spendingCycle(plan, raw);
      const start = cycle && cycle.start;
      if (start && start <= day && (!phaseStart || start > phaseStart)) {
        phaseStart = start;
      }
    }
    return phaseStart || anchorStart;
  }
  function isEveryOtherSeaspanOnPayday(plan, iso, cat) {
    const day = financialDate(iso);
    const phaseStart = day && everyOtherSeaspanPhaseStart(plan, cat, day);
    if (!day || !phaseStart) return false;
    const delta = diffDays(phaseStart, day);
    if (delta % 14 !== 0) return false;
    return (delta / 14) % 2 === 0;
  }
  function calendarMonthBounds(iso) {
    const day = financialDate(iso);
    if (!day) return null;
    const [y, m] = day.split('-').map(Number);
    if (!y || !m) return null;
    const start = `${y}-${String(m).padStart(2, '0')}-01`;
    const end = `${y}-${String(m).padStart(2, '0')}-${String(daysInMonth(y, m)).padStart(2, '0')}`;
    return { start, end };
  }
  function firstSeaspanPaydayInCalendarMonth(plan, iso) {
    const month = calendarMonthBounds(iso);
    if (!month) return null;
    const dates = seaspanPaydaysInSpan(plan, month.start, month.end);
    return dates.length ? dates[0] : null;
  }
  function isFirstSeaspanPaydayOfCalendarMonth(plan, iso) {
    const day = financialDate(iso);
    const first = firstSeaspanPaydayInCalendarMonth(plan, day);
    return !!(day && first && day === first);
  }

  // Discrete payday targets are whole-or-not-applicable. A 7-day week
  // never receives half of $100. Missing dates on a non-14-day span
  // omit the row rather than inventing a prorated half-target.
  // first-seaspan-of-month counts only the earliest Seaspan start in
  // each calendar month, so a later payday week does not hold another
  // $100 obligation. every-other-seaspan counts only ON period starts.
  function paydayHoldForSpan(cat, plan, days, start, end) {
    if (start && end) {
      const dates = seaspanPaydaysInSpan(plan, start, end);
      // A span can cross a restatement. Each payday owns its dated target;
      // multiplying the span-start amount would rewrite later periods.
      const holds = dates.map(date => {
        const target = ownerTargetCategoryAt(cat, date);
        if (!target || target.plannedPayday == null) return null;
        if (isFirstSeaspanOfMonthCadence(target)
            && !isFirstSeaspanPaydayOfCalendarMonth(plan, date)) return null;
        if (isEveryOtherSeaspanCadence(target)
            && !isEveryOtherSeaspanOnPayday(plan, date, target)) return null;
        return roundCent(Number(target.plannedPayday) || 0);
      }).filter(amount => amount != null);
      return holds.length ? roundCent(holds.reduce((sum, amount) => sum + amount, 0)) : null;
    }
    cat = ownerTargetCategoryAt(cat, start);
    if (!cat || cat.plannedPayday == null) return null;
    const payday = roundCent(Number(cat.plannedPayday) || 0);
    const d = Math.max(0, Number(days) || 0);
    if (isFirstSeaspanOfMonthCadence(cat) || isEveryOtherSeaspanCadence(cat)) return null;
    return d === 14 ? payday : null;
  }

  // Named spans apply each dated policy only within its effective bounds:
  // retired monthly days first, then authorized whole payday starts.
  function datedOtherHoldAcrossBoundary(cat, plan, start, end) {
    if (!cat || cat.id !== OTHER_SPEND_ID || !financialDate(cat.targetEffectiveFrom)
        || !financialDate(start) || !financialDate(end)
        || !(start < cat.targetEffectiveFrom && end >= cat.targetEffectiveFrom)) return null;
    const priorMonthly = ownerTargetMonthly(cat, start);
    const target = otherSpendPayPeriodTarget(plan, cat.targetEffectiveFrom);
    if (priorMonthly == null || target == null) return null;
    const priorDays = diffDays(start, cat.targetEffectiveFrom);
    const futureCount = seaspanPaydaysInSpan(plan, cat.targetEffectiveFrom, end).length;
    return roundCent(priorMonthly * priorDays / CALENDAR_MONTH_DAYS + target * futureCount);
  }

  function householdBudgetScaled(plan, days, spanStart, spanEnd) {
    const scale = Math.max(0, Number(days) || 0) / CALENDAR_MONTH_DAYS;
    const items = [];
    for (const cat of (plan && plan.budget && plan.budget.categories) || []) {
      if (!cat || DEFAULT_VIEW_BUDGET_IDS.indexOf(cat.id) < 0) continue;
      const target = ownerTargetCategoryAt(cat, spanStart);
      const weekly = target.plannedWeekly != null ? Number(target.plannedWeekly) : null;
      const monthly = ownerTargetMonthly(cat, spanStart);
      if (weekly != null) {
        items.push({
          id: cat.id,
          label: DEFAULT_VIEW_BUDGET_LABELS[cat.id] || cat.ownerLine || cat.label,
          amount: roundCent(weekly * Math.max(0, Number(days) || 0) / 7),
          monthly,
          inEssentialHold: false,
        });
        continue;
      }
      if (target.plannedPayday != null) {
        const amount = paydayHoldForSpan(cat, plan, days, spanStart, spanEnd);
        if (amount == null) continue;
        items.push({
          id: cat.id,
          label: DEFAULT_VIEW_BUDGET_LABELS[cat.id] || cat.ownerLine || cat.label,
          amount,
          monthly,
          inEssentialHold: false,
        });
        continue;
      }
      if (monthly == null || monthly === 0) continue;
      items.push({
        id: cat.id,
        label: DEFAULT_VIEW_BUDGET_LABELS[cat.id] || cat.ownerLine || cat.label,
        amount: roundCent(monthly * scale),
        monthly,
        inEssentialHold: false,
      });
    }
    return items;
  }

  // Owner-target hold for a named span. Weekly targets use days/7.
  // Payday targets are whole-or-not-applicable on the Seaspan dates in
  // the span. Monthly targets use days / calendar month. Not leftover
  // remaining-cap, not a second budget engine.
  function ownerTargetHoldForSpan(plan, days, spanStart, spanEnd) {
    const scale = Math.max(0, Number(days) || 0) / CALENDAR_MONTH_DAYS;
    const items = [];
    for (const cat of (plan && plan.budget && plan.budget.categories) || []) {
      if (!cat || !cat.id) continue;
      const target = ownerTargetCategoryAt(cat, spanStart);
      const weekly = target.plannedWeekly != null ? Number(target.plannedWeekly) : null;
      const monthly = ownerTargetMonthly(cat, spanStart);
      const boundaryAmount = datedOtherHoldAcrossBoundary(cat, plan, spanStart, spanEnd);
      if (boundaryAmount != null) {
        items.push({ id: cat.id, label: DEFAULT_VIEW_BUDGET_LABELS[cat.id] || cat.ownerLine || cat.label,
          planned: boundaryAmount, monthly });
        continue;
      }
      if (weekly != null) {
        items.push({
          id: cat.id,
          label: DEFAULT_VIEW_BUDGET_LABELS[cat.id] || cat.ownerLine || cat.label,
          monthly,
          planned: roundCent(weekly * Math.max(0, Number(days) || 0) / 7),
        });
        continue;
      }
      if (target.plannedPayday != null) {
        const planned = paydayHoldForSpan(cat, plan, days, spanStart, spanEnd);
        if (planned == null) continue;
        items.push({
          id: cat.id,
          label: DEFAULT_VIEW_BUDGET_LABELS[cat.id] || cat.ownerLine || cat.label,
          monthly,
          planned,
        });
        continue;
      }
      if (monthly == null || monthly === 0) continue;
      items.push({
        id: cat.id,
        label: DEFAULT_VIEW_BUDGET_LABELS[cat.id] || cat.ownerLine || cat.label,
        monthly,
        planned: roundCent(monthly * scale),
      });
    }
    return items;
  }

  // Planned vs spent for the selected Plan span. Spent is classified live
  // overlay actuals in that span. Planned is the owner-target hold for the
  // same days. Remaining-cap / leftover is not published here.
  function householdBudgetDigest(plan, asOf, spanStart, spanEnd, opts) {
    opts = opts || {};
    const start = spanStart || null;
    const end = spanEnd || null;
    const days = start && end ? Math.max(1, diffDays(start, end) + 1) : 0;
    const coverageOrigin = start && asOf && start <= asOf ? start : asOf;
    const coverage = actualsCoverageState(asOf, coverageOrigin, opts);
    const useActuals = coverage.remainingClaim === 'precise'
      || coverage.remainingClaim === 'posted-only';
    const through = end && asOf && end < asOf ? end : asOf;
    const actuals = useActuals
      ? sumCategoryActuals(plan, through, start, opts)
      : emptyCategoryActuals();
    const namedClaim = categoryRemainingClaimFrom(
      coverage.remainingClaim, actuals.unclassified);
    const historyAsOf = opts.periods && opts.periods.asOf ? opts.periods.asOf : null;
    const historyStale = !!(historyAsOf && asOf && historyAsOf < asOf);
    const rows = ownerTargetHoldForSpan(plan, days, start, end).map(row => {
      const act = categoryCommittedActual(actuals.byId.get(row.id));
      return {
        id: row.id,
        label: row.label,
        planned: row.planned,
        spent: useActuals ? act.committed : null,
      };
    });
    return {
      periodStart: start,
      periodEnd: end,
      spentReady: useActuals,
      actualsIncomplete: !useActuals || namedClaim !== 'precise',
      historyThrough: historyStale ? historyAsOf : null,
      rows,
    };
  }

  function budgetAmountTotal(rows) {
    return roundCent((rows || []).reduce((s, r) => s + (Number(r && r.amount) || 0), 0));
  }

  function layoutViewFrom(plan, asOf, debts, leftover, bills, householdBudget,
      extraDebt, plans, copy, purchaseRange, opts) {
    const cards = revolvingCardsGlance(plan, debts, extraDebt);
    return {
      asOf: copy.asOf || asOf,
      span: copy.span,
      title: copy.title,
      billsHeading: copy.billsHeading,
      extraLabel: copy.extraLabel,
      cashNote: copy.cashNote || null,
      periodStart: copy.periodStart || null,
      periodEnd: copy.periodEnd || null,
      currentBalance: leftover.currentBalance,
      afterBills: leftover.afterBills,
      afterHouseholdBudget: leftover.afterHouseholdBudget,
      afterDebtRepayment: leftover.afterDebtRepayment,
      afterBigPurchases: leftover.afterBigPurchases,
      bills: bills || [],
      householdBudget: householdBudget || [],
      budgetDigest: householdBudgetDigest(
        plan, asOf, copy.periodStart, copy.periodEnd, opts),
      firstCard: cards.firstCard,
      otherCards: cards.otherCards,
      bigPurchases: bigPurchasesGlance(plans, extraDebt, purchaseRange),
    };
  }

  const BILLS_ACCOUNT_ID = 'chequing-a';
  const WEEKLY_ACCOUNT_ID = 'chequing-b';
  const BILLS_ACCOUNT_LABEL = 'BILLS ACCOUNT (Chequing A)';

  function plannedPayerLabel(payingAccount, merchantPayingAccount, plan) {
    if (payingAccount === BILLS_ACCOUNT_ID) {
      if (merchantPayingAccount) {
        const held = ((plan && plan.startingCash && plan.startingCash.heldElsewhere) || [])
          .find(row => row && row.id === merchantPayingAccount);
        return BILLS_ACCOUNT_LABEL + ' funding; merchant payment via ' + (held && held.label || merchantPayingAccount);
      }
      return BILLS_ACCOUNT_LABEL;
    }
    return null;
  }

  // Calendar-month half (1st–15th vs 16th–end). Not the household operating
  // Pay Period. Retained for non-operating calendar-month reporting.
  function billCalendarHalf(iso) {
    if (!iso || !ISO_CALENDAR_DATE.test(String(iso))) return null;
    const day = Number(String(iso).slice(8, 10));
    if (!(day >= 1)) return null;
    return day <= 15 ? 1 : 2;
  }

  function planCashRowById(plan, id) {
    if (!id) return null;
    const bill = ((plan && plan.bills) || []).find(b => b && b.id === id);
    if (bill) return bill;
    return ((plan && plan.obligations) || []).find(o => o && o.id === id) || null;
  }

  // Once-rows that reserve a skipped monthly occurrence keep the posting
  // window on `date`. That real date is the occurrence: it alone decides
  // the pay period, the bill load and settlement. The sibling's monthly
  // `day` is only the scheduled due printed on the row.
  function monthlyCadenceSibling(plan, row) {
    if (!row || row.frequency !== 'once' || !row.id) return null;
    const recs = ((plan && plan.bills) || []).concat((plan && plan.obligations) || []);
    let best = null;
    for (const rec of recs) {
      if (!rec || !rec.id || rec.frequency === 'once' || rec.day == null) continue;
      if (row.id === rec.id) continue;
      if (row.id.startsWith(rec.id + '-')
          && (!best || rec.id.length > best.id.length)) best = rec;
    }
    return best;
  }

  function calendarBillScheduleDate(plan, event) {
    if (!event || !event.date) return event && event.date || null;
    const row = planCashRowById(plan, event.id);
    if (!row || row.frequency !== 'once') return event.date;
    const sibling = monthlyCadenceSibling(plan, row);
    if (!sibling || sibling.day == null) return event.date;
    const [y, m, postedDay] = String(event.date).split('-').map(Number);
    if (!(y > 0) || !(m >= 1) || !(postedDay >= 1)) return event.date;
    const dueDay = Number(sibling.day);
    if (!(dueDay >= 1)) return event.date;
    const siblingDueOn = (yy, mm) => `${yy}-${String(mm).padStart(2, '0')}-`
      + String(Math.min(dueDay, daysInMonth(yy, mm))).padStart(2, '0');
    const sameMonth = siblingDueOn(y, m);
    // A once row stands in for a cadence occurrence only when the recurring
    // row itself skips that occurrence. Otherwise it is a one-off beside
    // the recurring bill and keeps its real date.
    const emits = d => occurrences(sibling, d, d).length > 0;
    // Dated on or after this month's cadence day: this month's occurrence.
    if (event.date >= sameMonth) return emits(sameMonth) ? event.date : sameMonth;
    // Dated before it: the previous month's occurrence (a month-end due
    // reserved early the next month), and only when the recurring row
    // emits this month's occurrence, so this once row cannot be that one.
    const prev = m === 1 ? siblingDueOn(y - 1, 12) : siblingDueOn(y, m - 1);
    return emits(sameMonth) && !emits(prev) ? prev : event.date;
  }

  function cashSnapshotDate(plan, asOf) {
    const opening = plan && plan.opening;
    if (opening && opening.asOf && ISO_CALENDAR_DATE.test(String(opening.asOf))) {
      return opening.asOf;
    }
    return asOf;
  }

  function settlementOpeningDate(plan, asOf) {
    const opening = plan && plan.opening;
    const current = cashSnapshotDate(plan, asOf);
    // A live cash date proves observation freshness, not settlement of every
    // intervening schedule occurrence. Keep the original dated boundary.
    return opening && opening.priorAsOf
      && ISO_CALENDAR_DATE.test(String(opening.priorAsOf))
      && opening.priorAsOf < current ? opening.priorAsOf : current;
  }

  // Live overlay advanced as-of past the dated opening. That later cash is
  // today's live Current Balance, not a reconstructed payday-morning opening.
  function liveOpeningAdvanced(plan, asOf) {
    const opening = plan && plan.opening;
    return !!(opening && opening.asOf === asOf && opening.priorAsOf && opening.priorAsOf < asOf);
  }

  // Optional payday-morning snapshot on the incumbent opening. periodStart
  // and asOf must be that payday; a mid-period cash figure is not accepted.
  function finiteRecordedOpening(value) {
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value === 'string' && value.trim() !== '') {
      return Number.isFinite(Number(value));
    }
    return false;
  }

  function paydaySnapshotRecord(plan, opts, periodStart) {
    const snap = (opts && opts.paydaySnapshot)
      || (plan && plan.opening && plan.opening.paydaySnapshot)
      || null;
    if (!snap || !periodStart) return null;
    if (String(snap.periodStart) !== String(periodStart)) return null;
    if (String(snap.asOf) !== String(periodStart)) return null;
    // Number(null) and Number('') are 0. A missing opening is not $0.
    if (!finiteRecordedOpening(snap.opening)) return null;
    return {
      periodStart: String(snap.periodStart),
      asOf: String(snap.asOf),
      opening: roundCent(snap.opening),
    };
  }

  // Observed posted balance for one canonical household-cash account whose
  // provider evidence household date equals a Seaspan payday. This is not
  // payday-morning opening, not pooled A+B, not leftover, and not Current
  // Balance. Display names are labels only. Missing evidence fails closed
  // rather than $0. A later live overlay does not relabel a same-day
  // observation as a pre-transaction opening.
  const PAYDAY_BOUNDARY_TEMPORAL_CLAIM = 'posted-balance-observed-on-household-date';
  const PAYDAY_BOUNDARY_BILLS_ACCOUNT_ID = 'chequing-a';

  function paydayBoundaryObservationRow(accountId, value, paydayDate, source) {
    if (!accountId || !paydayDate) return null;
    if (!finiteRecordedOpening(value)) return null;
    return {
      accountId: String(accountId),
      value: roundCent(value),
      evidenceDate: String(paydayDate),
      paydayDate: String(paydayDate),
      temporalClaim: PAYDAY_BOUNDARY_TEMPORAL_CLAIM,
      isPaydayMorningOpening: false,
      isPooledChequing: false,
      source: source || null,
    };
  }

  function recordedPaydayAccountObservation(plan, accountId, paydayDate, opts) {
    if (!accountId || !paydayDate) return null;
    const packet = (opts && opts.paydayAccountObservations)
      || (plan && plan.opening && plan.opening.paydayAccountObservations)
      || null;
    if (!packet) return null;
    if (String(packet.periodStart) !== String(paydayDate)) return null;
    if (String(packet.asOf) !== String(paydayDate)) return null;
    const rows = Array.isArray(packet.accounts) ? packet.accounts : [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row || String(row.id) !== String(accountId)) continue;
      const evidenceDate = financialDate(row.evidenceDate);
      if (evidenceDate !== String(paydayDate)) return null;
      if (row.temporalClaim
        && String(row.temporalClaim) !== PAYDAY_BOUNDARY_TEMPORAL_CLAIM) {
        return null;
      }
      const built = paydayBoundaryObservationRow(
        accountId, row.value, paydayDate, row.source || 'recorded');
      return built;
    }
    return null;
  }

  function observedCashPaydayAccountObservation(accountId, paydayDate, opts) {
    const packet = opts && opts.observedCash;
    if (!packet || !accountId || !paydayDate) return null;
    const packetAsOf = financialDate(packet.asOf);
    if (packetAsOf && packetAsOf !== String(paydayDate)) return null;
    const rows = Array.isArray(packet.accounts) ? packet.accounts : [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!row || String(row.id) !== String(accountId)) continue;
      const evidenceDate = financialDate(row.evidenceDate);
      if (evidenceDate !== String(paydayDate)) return null;
      return paydayBoundaryObservationRow(
        accountId, row.value, paydayDate, 'provider-observation');
    }
    return null;
  }

  function canonicalPaydayAccountObservation(plan, accountId, paydayDate) {
    if (!plan || !accountId || !paydayDate) return null;
    const opening = plan.opening;
    if (!opening || String(opening.asOf) !== String(paydayDate)) return null;
    if (liveOpeningAdvanced(plan, paydayDate)) return null;
    const row = cashAccount(plan, accountId);
    if (!row) return null;
    return paydayBoundaryObservationRow(
      accountId, row.value, paydayDate, 'canonical-opening');
  }

  function paydayBoundaryAccountObservation(plan, accountId, paydayDate, opts) {
    const id = accountId == null || String(accountId).trim() === ''
      ? PAYDAY_BOUNDARY_BILLS_ACCOUNT_ID
      : String(accountId).trim();
    const recorded = recordedPaydayAccountObservation(plan, id, paydayDate, opts);
    if (recorded) return recorded;
    const observed = observedCashPaydayAccountObservation(id, paydayDate, opts);
    if (observed) return observed;
    return canonicalPaydayAccountObservation(plan, id, paydayDate);
  }

  function paydayBoundaryBillsObservation(plan, paydayDate, opts) {
    return paydayBoundaryAccountObservation(
      plan, PAYDAY_BOUNDARY_BILLS_ACCOUNT_ID, paydayDate, opts);
  }

  // Posted movements that affected one canonical household-cash account
  // during a caller-supplied evidence window. This slice captures
  // chequing-a only. Identity is the canonical id, never a display name.
  // Source is incumbent currentPeriodActuals posted transactions — not
  // the bill schedule, not representedActuals as a second ledger, and
  // not a balancing plug. Pending is not posted. Missing coverage fails
  // closed rather than claiming completeness. Unknown purpose stays
  // UNKNOWN. Not leftover, not Current Balance, not Prepare Ahead, and
  // not the BILLS dollar-for-dollar walk.
  const POSTED_ACCOUNT_MOVEMENTS_ACCOUNT_ID = 'chequing-a';
  const POSTED_ACCOUNT_MOVEMENTS_CLAIM = 'posted-window-complete';

  function postedAccountMovementWindow(window) {
    if (!window) return null;
    const start = financialDate(window.start || window.from || window.coverageStart);
    const through = financialDate(window.through || window.end || window.coverageThrough);
    if (!start || !through || String(through) < String(start)) return null;
    return { start, through };
  }

  function postedAccountMovementsIncomplete(accountId, window, reason) {
    return {
      accountId: String(accountId),
      windowStart: window && window.start || null,
      windowThrough: window && window.through || null,
      complete: false,
      completenessClaim: null,
      reason: reason || 'unavailable',
      movements: [],
      provenance: {
        calculator: 'Forecast',
        source: 'Forecast.postedAccountMovements',
        evidence: 'currentPeriodActuals.posted-transactions',
      },
    };
  }

  function movementEconomicClassification(cls) {
    if (!cls) return { classification: 'UNKNOWN', categoryId: null };
    if (cls.kind === 'internal-movement') {
      return { classification: 'internal-transfer', categoryId: null };
    }
    if (cls.needsConfirmation || cls.kind === 'unclassified' || cls.kind === 'unmapped') {
      return { classification: 'UNKNOWN', categoryId: null };
    }
    if (cls.kind === 'income') return { classification: 'income', categoryId: null };
    if (cls.kind === 'refund') return { classification: 'refund', categoryId: null };
    if (cls.kind === 'bill') {
      return { classification: 'bill', categoryId: cls.categoryId || null };
    }
    if (cls.kind === 'spend') {
      const cat = cls.categoryId || null;
      if (!cat || cat === 'uncategorised') {
        return { classification: 'UNKNOWN', categoryId: null };
      }
      return { classification: 'spend', categoryId: cat };
    }
    if (cls.kind === 'card-payment') {
      return { classification: 'card-payment', categoryId: null };
    }
    if (cls.kind === 'interest') return { classification: 'interest', categoryId: null };
    // A Savings-paid purchase keeps the spend reading it had before PR 1.
    if (cls.kind === 'savings-paid') {
      const cat = cls.spendCategoryId || null;
      return cat && cat !== 'uncategorised' ? { classification: 'spend', categoryId: cat }
        : { classification: 'UNKNOWN', categoryId: null };
    }
    return { classification: 'UNKNOWN', categoryId: null };
  }

  function postedAccountMovements(plan, accountId, window, opts) {
    const id = accountId == null || String(accountId).trim() === ''
      ? POSTED_ACCOUNT_MOVEMENTS_ACCOUNT_ID
      : String(accountId).trim();
    const bounds = postedAccountMovementWindow(window);
    if (!bounds) return null;
    if (id !== POSTED_ACCOUNT_MOVEMENTS_ACCOUNT_ID) {
      return postedAccountMovementsIncomplete(id, bounds, 'account-not-in-scope');
    }
    const packet = currentPeriodActualsPacket(opts);
    if (!packet || !Array.isArray(packet.transactions)) {
      return postedAccountMovementsIncomplete(id, bounds, 'missing-actuals');
    }
    if (!packet.coverageStart || !packet.coverageThrough) {
      return postedAccountMovementsIncomplete(id, bounds, 'coverage-incomplete');
    }
    if (String(packet.coverageStart) > String(bounds.start)
      || String(packet.coverageThrough) < String(bounds.through)) {
      return postedAccountMovementsIncomplete(id, bounds, 'coverage-incomplete');
    }
    const coverage = lookbackActualsCoverageState(bounds.start, bounds.through, opts);
    if (!coverage || coverage.status !== 'current') {
      return postedAccountMovementsIncomplete(id, bounds,
        (coverage && coverage.reason) || 'coverage-incomplete');
    }
    const txs = packet.transactions;
    const classifyOpts = Object.assign({}, opts || {}, {
      packet,
      currentPeriodActuals: packet,
    });
    const seen = new Set();
    const movements = [];
    for (const tx of txs) {
      if (!tx || !tx.date) continue;
      if (String(tx.date) < bounds.start || String(tx.date) > bounds.through) continue;
      // Pending is not posted. Forecast settlement treatment
      // (presumed-settled-for-current-forecast) must not masquerade here.
      if (tx.pending === true) continue;
      if (skipSplitParent(tx, packet)) continue;
      const loc = householdCashLocationId(tx);
      if (loc !== id) continue;
      const debit = Number(tx.amount);
      if (!Number.isFinite(debit)) {
        return postedAccountMovementsIncomplete(id, bounds, 'amount-untrusted');
      }
      if (debit === 0) continue;
      if (tx.id == null || tx.id === '') {
        return postedAccountMovementsIncomplete(id, bounds, 'identity-missing');
      }
      const txId = String(tx.id);
      if (seen.has(txId)) {
        return postedAccountMovementsIncomplete(id, bounds, 'duplicate-identity');
      }
      seen.add(txId);
      const amount = roundCent(-debit);
      const cls = classifyCurrentPeriodTransaction(tx, plan, classifyOpts);
      const econ = movementEconomicClassification(cls);
      const proven = provenInternalMovementForTx(tx, classifyOpts);
      const counterpartAccountId = proven && proven.movement
        ? (proven.role === 'source'
          ? proven.movement.destinationAccountId
          : proven.movement.sourceAccountId)
        : null;
      const counterpartTransactionId = proven && proven.movement
        ? (proven.role === 'source'
          ? proven.movement.destinationTransactionId
          : proven.movement.sourceTransactionId)
        : null;
      movements.push({
        id: txId,
        accountId: id,
        date: String(tx.date),
        amount,
        direction: amount > 0 ? 'inflow' : 'outflow',
        evidenceState: 'posted',
        pending: false,
        internalTransfer: !!(proven && proven.movement),
        counterpartAccountId,
        counterpartTransactionId,
        tfrReference: proven && proven.movement ? proven.movement.tfrReference : null,
        householdIncome: proven && proven.movement ? 0 : null,
        householdConsumption: proven && proven.movement ? 0 : null,
        classification: econ.classification,
        categoryId: econ.categoryId,
        representedBill: txMatchesRepresentedBill(tx, classifyOpts),
      });
    }
    movements.sort((a, b) => {
      if (a.date < b.date) return -1;
      if (a.date > b.date) return 1;
      if (a.id < b.id) return -1;
      if (a.id > b.id) return 1;
      return 0;
    });
    return {
      accountId: id,
      windowStart: bounds.start,
      windowThrough: bounds.through,
      complete: true,
      completenessClaim: POSTED_ACCOUNT_MOVEMENTS_CLAIM,
      reason: null,
      movements,
      provenance: {
        calculator: 'Forecast',
        source: 'Forecast.postedAccountMovements',
        evidence: 'currentPeriodActuals.posted-transactions',
      },
    };
  }

  // Income already inside the payday-opening cash, not income already
  // inside today's live bank balance. Received-vs-live is settlement
  // status; it must not erase a pay-period income row from the
  // payday-boundary income term. A recorded paydaySnapshot's opening
  // is that frozen morning figure. Live overlay representedEvents
  // prove settlement against today's cash and must not treat
  // snapshot-period income as already inside that recorded opening.
  function incomeAlreadyInPaydayOpening(row, openingAsOf, plan, opts, openingSource) {
    if (!row || !openingAsOf) return false;
    if (row.notReliedUpon === true || row.settlement === 'not-relied-upon') return false;
    if (row.date && row.date < openingAsOf) return true;
    if (row.date === openingAsOf) {
      if (openingSource === 'snapshot') return false;
      const represented = representedKeySet(plan, opts, openingAsOf);
      const key = (row.id || '') + '@' + row.date;
      if (row.id && represented.has(key)) return true;
      if (recurringInsideOpening(plan, { id: row.id, date: row.date }, openingAsOf)) {
        return true;
      }
    }
    return false;
  }

  // Living-prediction income term: household-income dollars belonging to
  // the period and not already inside the payday-boundary opening.
  // Observed `actual` is the incumbent representedActuals / Lunch Money
  // signed observation (credit negative, debit positive). PEB needs
  // inflow magnitude — the same abs treatment householdMovement and
  // historical settlement already use — not that ledger sign.
  // not-relied-upon is live-cash settlement status. It does not drop
  // period income from the displayed Payday balance / Balance After
  // Deductions income term.

  function householdIncomeAmount(value) {
    const n = Number(value);
    if (!isFinite(n) || n === 0) return 0;
    return roundCent(Math.abs(n));
  }

  // Held early-receipt legs against the cash that seeds a close (Atlas
  // ruling, Plan #6, on #1405). Each leg of a scheduled occurrence (see
  // calendarIncomeSections) is decided against the seed that actually
  // produces the close or carry, in one of three outcomes:
  //  - inside: the seed provably holds the leg, so the close adds only the
  //    rest of the occurrence;
  //  - outside: the seed provably does not hold it, so the occurrence is
  //    added in full and an otherwise known close stays known;
  //  - unproven: anything else. The close, and every seed, carry or sweep
  //    built from the same cash, is withheld rather than guessed.
  // A seed is { kind, asOf, accounts } (and base for a walk):
  //  frozen  a recorded morning snapshot: cash before asOf's flows;
  //  walk    a completeness walk from posted cash at base to the morning of
  //          asOf. Its gap movements carry no transaction identity, so only
  //          a leg before base is provably inside it;
  //  posted  a posted balance on asOf, which may or may not hold that day;
  //  stock   current qualified Bills stock on asOf, reconciled through asOf
  //          (reconciled) or a direct posted balance;
  //  swept   a carry after a positive sweep: only its accounts are known, so
  //          a leg on another account is outside and an in-scope one unproven.
  // A pending leg is never in posted or frozen cash. A leg with a missing or
  // ambiguous account is not proof of anything.
  function earlyReceiptLegMembership(leg, seed) {
    if (!leg || !leg.date) return 'unproven';
    // Facts that are outside on their own come first: pending cash is in no
    // posted or frozen seed, and every seed is household chequing or a
    // narrowing of it, so a known non-chequing (Savings) leg is outside all.
    if (leg.pending === true) return 'outside';
    if (leg.pending !== false || !leg.account) return 'unproven';
    if (!HOUSEHOLD_CHEQUING_IDS.includes(leg.account)) return 'outside';
    if (!seed || !Array.isArray(seed.accounts)) return 'unproven';
    if (!seed.accounts.includes(leg.account)) return 'outside';
    // A swept seed keeps only its account scope: an in-scope leg's date
    // proof did not survive the cash that left (falls through to unproven).
    if (!seed.asOf) return 'unproven';
    const d = leg.date;
    if (seed.kind === 'frozen') return d < seed.asOf ? 'inside' : 'outside';
    if (seed.kind === 'posted') return d < seed.asOf ? 'inside' : d === seed.asOf ? 'unproven' : 'outside';
    if (seed.kind === 'walk' && seed.base) {
      if (d >= seed.asOf) return 'outside';
      return d < seed.base ? 'inside' : 'unproven';
    }
    if (seed.kind === 'stock') {
      if (d < seed.asOf) return 'inside';
      if (d === seed.asOf) return seed.reconciled === true ? 'inside' : 'unproven';
      return 'outside';
    }
    return 'unproven';
  }
  // A seed after a positive sweep: the cash that left takes the date proof
  // with it, not the account scope. An untraced (null) seed stays null.
  function earlyReceiptSweptSeed(seed) {
    return seed && Array.isArray(seed.accounts) ? { kind: 'swept', accounts: seed.accounts.slice() } : null;
  }
  // One occurrence row against a seed: the amount its legs already hold in
  // that cash, and whether any leg's membership is unproven.
  function earlyReceiptSeedOverlap(row, seed) {
    const legs = row && Array.isArray(row.earlyReceiptLegs) ? row.earlyReceiptLegs : [];
    let inside = 0, unproven = false;
    for (const leg of legs) {
      const m = earlyReceiptLegMembership(leg, seed);
      if (m === 'inside') inside += Number(leg.amount) || 0;
      else if (m === 'unproven') unproven = true;
    }
    return { inside: roundCent(inside), unproven };
  }
  // The seed a period's own opening is: its source decides the kind.
  function earlyReceiptOpeningSeed(plan, asOf, role, openingKnown, openingAsOf, openingSource, carried) {
    if (!openingKnown || !openingAsOf) return null;
    const accounts = HOUSEHOLD_CHEQUING_IDS.slice();
    if (openingSource === 'carry-forward') return carried || null;
    if (openingSource === 'snapshot') return { kind: 'frozen', asOf: openingAsOf, accounts };
    if (openingSource === 'cutover-walk') {
      // A future walk is the projected cash walk from the dated posted cash.
      if (role === 'future') return { kind: 'posted', asOf: cashSnapshotDate(plan, asOf), accounts };
      const base = plan && plan.opening && plan.opening.asOf;
      if (!base) return null;
      // A zero-gap walk is the dated posted balance itself.
      if (base === openingAsOf) return { kind: 'posted', asOf: openingAsOf, accounts };
      // Only a walk from dated posted cash reconstructs morning cash here;
      // a bank-anchor reconstruction proves no leg's membership.
      if (Object.prototype.hasOwnProperty.call(plan.opening, 'cashReconstructionAnchor')) return null;
      return { kind: 'walk', base, asOf: openingAsOf, accounts };
    }
    if (openingSource === 'payday-morning' || openingSource === 'cutover-opening'
        || openingSource === 'dated-opening') return { kind: 'posted', asOf: openingAsOf, accounts };
    return null;
  }
  // The leg's one account: every account alias agrees, and it names a
  // household cash location; otherwise null (unknown).
  function earlyReceiptLegAccount(tx) {
    if (!tx) return null;
    const aliases = [tx.atlasAccountId, tx.accountId, tx.account].filter(id => id != null && id !== '');
    if (!aliases.length || aliases.some(a => String(a) !== String(aliases[0]))) return null;
    return householdCashLocationId(tx);
  }
  // A close withheld for an unproven leg names that reason.
  function earlyReceiptCloseReason(unproven, publication) {
    if (!unproven || !publication || publication.plannedPeriodClose != null) return publication;
    return { ...publication, plannedPeriodCloseReason: EARLY_RECEIPT_MEMBERSHIP_REASON };
  }
  const EARLY_RECEIPT_MEMBERSHIP_REASON = 'The planned period close is unavailable: an early salary receipt '
    + 'may already be inside the cash this close starts from (early-receipt-membership-unproven).';

  function calendarIncomeContribution(row) {
    if (!row) return 0;
    // C3: an expectation held To confirm beside an unlinked receipt in its
    // window keeps its planned amount on row.planned but contributes
    // nothing, so the receipt and the expectation are never both counted.
    if (row.toConfirm === true) return 0;
    if (row.actual != null && isFinite(Number(row.actual))) {
      return householdIncomeAmount(row.actual);
    }
    return householdIncomeAmount(row.amount)
      || householdIncomeAmount(row.planned);
  }

  // Received detail is a receipt claim, so it cannot use the contribution
  // selector's ordinary planned fallback or a previously authored movement.
  function incomeReceivedAmount(row) {
    if (!row || row.status !== 'received' || row.notReliedUpon === true
        || ['unverified', 'pending', 'unknown', 'unavailable', 'not-relied-upon', 'relied-upon'].includes(row.settlement)
        || (row.actualTrust != null && !['calculated', 'estimated'].includes(row.actualTrust))
        || typeof row.actual !== 'number' || !isFinite(row.actual)) return null;
    return calendarIncomeContribution(row);
  }

  // Explicit complete household-cash evidence for (openingAsOf, morningDate).
  // complete:true without coverage of every gap day is not completeness.
  // A scheduled-only plan walk is not completeness: unscheduled groceries,
  // fuel, restaurants, or transfers in that gap would still be assumed zero.
  function paydayGapCashPacket(opts) {
    const packet = opts && opts.paydayGapCash;
    return packet && typeof packet === 'object' ? packet : null;
  }

  function paydayGapCashComplete(plan, morningDate, opts) {
    const packet = paydayGapCashPacket(opts);
    if (!packet || packet.complete !== true) return false;
    if (!Array.isArray(packet.movements)) return false;
    const openingAsOf = plan && plan.opening && plan.opening.asOf;
    if (!openingAsOf || !morningDate) return false;
    if (String(openingAsOf) === String(morningDate)) return true;
    const firstGapDay = addDays(openingAsOf, 1);
    const lastGapDay = addDays(morningDate, -1);
    if (!firstGapDay || !lastGapDay) return false;
    if (String(lastGapDay) < String(firstGapDay)) return true;
    const covStart = packet.coverageStart;
    const covThrough = packet.coverageThrough;
    if (!covStart || !covThrough) return false;
    if (String(covStart) > String(firstGapDay)) return false;
    if (String(covThrough) < String(lastGapDay)) return false;
    return true;
  }

  function gapMovementAffectsJointCash(mov) {
    if (!mov) return false;
    if (mov.jointCash === false || mov.kind === 'noncash') return false;
    if (mov.accountRole && String(mov.accountRole) !== 'household-cash') return false;
    return true;
  }

  function gapMovementAccountId(mov) {
    if (!mov) return '';
    if (mov.atlasAccountId != null && String(mov.atlasAccountId) !== '') {
      return String(mov.atlasAccountId);
    }
    if (mov.accountId != null && String(mov.accountId) !== '') {
      return String(mov.accountId);
    }
    if (mov.account != null && String(mov.account) !== '') {
      return String(mov.account);
    }
    return '';
  }

  // Spendable reconstruction is chequing-only when household chequing
  // identities exist. Designated savings / EMERGENCY SAVING stays reserve
  // evidence: a savings credit, debit, or internal-transfer savings leg
  // must not change the reconstructed payday-morning opening. Completeness
  // of the household-cash gap is a separate fail-closed question.
  function gapMovementAffectsSpendableOpening(mov, plan) {
    if (!gapMovementAffectsJointCash(mov)) return false;
    const id = gapMovementAccountId(mov);
    if (isRecognizedHouseholdReserve(plan, id)) return false;
    if (!id) return true;
    const rows = ((plan && plan.startingCash && plan.startingCash.breakdown) || []);
    const hasChequing = rows.some(
      b => b && HOUSEHOLD_CHEQUING_IDS.indexOf(b.id) !== -1
    );
    if (hasChequing) return HOUSEHOLD_CHEQUING_IDS.indexOf(id) !== -1;
    return true;
  }

  function gapMovementIdentified(mov) {
    return gapMovementAccountId(mov) !== '';
  }

  // A separately approved bank end-of-day basis may support the cash walk
  // without rewriting the original observation or its dated history. This
  // receipt is reconstruction-only, same-date, and the complete A+B pool.
  // It is neither today's cash nor a claim about the original intraday
  // cutoff. Explicit invalid evidence holds; it cannot silently fall back.
  function bankCashReconstructionOpening(plan, morningDate) {
    const opening = plan && plan.opening;
    const anchor = opening && opening.cashReconstructionAnchor;
    if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)
        || anchor.source !== 'bank-statement' || anchor.ownerApproved !== true
        || typeof anchor.approvalRef !== 'string' || !anchor.approvalRef.trim()
        || anchor.includedThrough !== 'end-of-household-day'
        || anchor.timezone !== HOUSEHOLD_TIMEZONE || anchor.currency !== 'CAD'
        || typeof anchor.asOf !== 'string' || !realCalendarDate(anchor.asOf) || anchor.asOf !== opening.asOf
        || anchor.asOf >= morningDate || !Array.isArray(anchor.accounts)
        || anchor.accounts.length !== HOUSEHOLD_CHEQUING_IDS.length) return null;
    const original = plan.startingCash && plan.startingCash.breakdown;
    if (!Array.isArray(original) || HOUSEHOLD_CHEQUING_IDS.some(
      id => original.filter(row => row && row.id === id).length !== 1
    )) return null;
    let cents = 0;
    for (const id of HOUSEHOLD_CHEQUING_IDS) {
      const rows = anchor.accounts.filter(row => row && row.id === id);
      if (rows.length !== 1) return null;
      const row = rows[0];
      if (row.unknown === true || typeof row.statementRef !== 'string' || !row.statementRef.trim()
          || typeof row.value !== 'number' || !Number.isFinite(row.value)) return null;
      const amount = Math.round(row.value * 100);
      if (!Number.isSafeInteger(amount) || Math.abs(row.value * 100 - amount) > 0.000001) return null;
      cents += amount;
      if (!Number.isSafeInteger(cents)) return null;
    }
    return cents / 100;
  }

  // Trusted dated opening plus every spendable (chequing-pool) movement in
  // the gap, only when that interval is completeness-proven. Not live cash
  // walked backward, not weekly-variable spend, not reserved-daily drain,
  // not designated-savings rescue, not a transfer-history total mistaken
  // for a stock, and not scheduled income/outflows with unscheduled
  // spending assumed zero. Unidentified household-cash movements mixed
  // with identified chequing ids fail closed rather than being treated
  // as spendable opening (a transaction total is not a payday-morning
  // stock).
  function completeCashAtMorning(plan, morningDate, opts) {
    if (!plan || !morningDate) return null;
    const openingAsOf = plan.opening && plan.opening.asOf;
    if (!openingAsOf || openingAsOf > morningDate) return null;
    const hasBankAnchor = Object.prototype.hasOwnProperty.call(plan.opening, 'cashReconstructionAnchor');
    const openingCash = hasBankAnchor
      ? bankCashReconstructionOpening(plan, morningDate) : spendableHouseholdCash(plan);
    if (openingCash == null) return null;
    if (!Number.isFinite(Number(openingCash))) return null;
    if (openingAsOf === morningDate) return roundCent(openingCash);
    if (!paydayGapCashComplete(plan, morningDate, opts)) return null;
    const packet = paydayGapCashPacket(opts);
    const inGap = [];
    for (const mov of packet.movements) {
      if (!mov || !mov.date) continue;
      if (String(mov.date) <= String(openingAsOf)
          || String(mov.date) >= String(morningDate)) {
        continue;
      }
      if (!gapMovementAffectsJointCash(mov)) continue;
      inGap.push(mov);
    }
    const rows = ((plan.startingCash && plan.startingCash.breakdown) || []);
    const hasChequing = rows.some(
      b => b && HOUSEHOLD_CHEQUING_IDS.indexOf(b.id) !== -1
    );
    if (hasChequing) {
      const anyIdentified = inGap.some(gapMovementIdentified);
      const anyUnidentified = inGap.some(mov => !gapMovementIdentified(mov));
      if (anyIdentified && anyUnidentified) return null;
    }
    let balance = roundCent(openingCash);
    for (const mov of inGap) {
      if (!gapMovementAffectsSpendableOpening(mov, plan)) continue;
      const amt = Number(mov.amount);
      if (!Number.isFinite(amt)) return null;
      balance = roundCent(balance + amt);
    }
    return balance;
  }

  // Establish or reuse the frozen payday-morning figure. A recorded
  // matching snapshot wins. Otherwise the last trusted dated opening
  // whose starting cash still belongs to that opening (not a
  // live-advanced mid-period overlay) may walk to that payday morning
  // only when the gap is complete enough to reconcile every
  // chequing-pool spendable movement that can change that balance.
  // Designated savings movements in the gap do not rescue or reduce
  // the reconstructed opening. Live
  // mid-period cash never substitutes. Null when completeness cannot
  // be proven.
  function establishPaydaySnapshot(plan, paydayDate, opts) {
    const existing = paydaySnapshotRecord(plan, opts, paydayDate);
    if (existing) return existing;
    if (!plan || !paydayDate) return null;
    const openingAsOf = plan.opening && plan.opening.asOf;
    if (!openingAsOf) return null;
    if (liveOpeningAdvanced(plan, openingAsOf)) return null;
    if (openingAsOf > paydayDate) return null;
    const opening = completeCashAtMorning(plan, paydayDate, opts);
    if (!finiteRecordedOpening(opening)) return null;
    return {
      periodStart: String(paydayDate),
      asOf: String(paydayDate),
      opening: roundCent(opening),
    };
  }

  // Payday-snapshot opening. Distinct from live Current Balance
  // (postedBillsAccountCash / paydayAllocation.liveCurrentBalance, hub
  // chequing-a only). Fail closed rather than invent a historical
  // payday-morning cash Atlas never recorded.

  function resolvePaydayPeriodOpening(plan, asOf, window, opts, previousEnding, sim) {
    const role = window && window.role;
    if (role === 'future') {
      if (previousEnding != null && Number.isFinite(Number(previousEnding))) {
        return {
          opening: roundCent(previousEnding),
          openingKnown: true,
          openingAsOf: window.start,
          source: 'carry-forward',
        };
      }
      const projected = startOfDayCash(sim, window.start);
      if (projected != null && Number.isFinite(Number(projected))) {
        return {
          opening: roundCent(projected),
          openingKnown: true,
          openingAsOf: window.start,
          source: 'cutover-walk',
        };
      }
      return { opening: null, openingKnown: false, openingAsOf: null, source: null };
    }
    if (role !== 'active') {
      return { opening: null, openingKnown: false, openingAsOf: null, source: null };
    }
    const snap = paydaySnapshotRecord(plan, opts, window.start);
    if (snap) {
      return {
        opening: snap.opening,
        openingKnown: true,
        openingAsOf: snap.asOf,
        source: 'snapshot',
      };
    }
    // Same calendar date is not payday-morning cash once live overlay has
    // already advanced the opening. Prefer a recorded snapshot above; without
    // one, fail closed rather than freezing post-event live cash.
    // An unknown household chequing opening is never a known period opening.
    // A recorded snapshot (above) and a completeness-proven walk (below,
    // which reads a bank reconstruction anchor or the same Unknown-aware
    // figure) remain their own evidence.
    const datedCashKnown = spendableHouseholdCash(plan) != null;
    if (datedCashKnown && asOf === window.start && !liveOpeningAdvanced(plan, asOf)) {
      return {
        opening: roundCent(postedHouseholdChequingCash(plan)),
        openingKnown: true,
        openingAsOf: asOf,
        source: 'payday-morning',
      };
    }
    if (datedCashKnown && !liveOpeningAdvanced(plan, asOf) && plan && plan.opening && plan.opening.asOf === asOf) {
      return {
        opening: roundCent(postedHouseholdChequingCash(plan)),
        openingKnown: true,
        openingAsOf: asOf,
        source: 'cutover-opening',
      };
    }
    // Dated opening still owns starting cash and predates this payday:
    // Forecast walks only a completeness-proven household-cash gap.
    // Scheduled-only reconstruction is not completeness. Live overlay
    // that already replaced starting cash cannot use this path.
    if (!liveOpeningAdvanced(plan, asOf)) {
      const established = establishPaydaySnapshot(plan, window.start, opts);
      if (established) {
        return {
          opening: established.opening,
          openingKnown: true,
          openingAsOf: established.asOf,
          source: 'cutover-walk',
        };
      }
    }
    return { opening: null, openingKnown: false, openingAsOf: null, source: null };
  }

  // The cash leftover that opens the next period may use only a genuine
  // payday-boundary opening. Balance After Deductions does not require
  // that opening. A mid-period cutover-opening is dated cash: it already
  // reflects pre-cutover household spending, and Household Budget hold
  // has no already-in-opening exclusion, so treating that cash as the
  // payday opening would deduct the same spending twice. Income and
  // paid bills already exclude amounts inside the opening. Fail closed
  // rather than invent a remaining-budget or prorated-hold rule.

  function isPaydayBoundaryOpening(source, openingAsOf, windowStart) {
    if (!source || openingAsOf == null || !windowStart) return false;
    if (source === 'snapshot'
      || source === 'payday-morning'
      || source === 'cutover-walk'
      || source === 'carry-forward') {
      return true;
    }
    if (source === 'cutover-opening') {
      return String(openingAsOf) === String(windowStart);
    }
    return false;
  }

  // Spendable cash at a payday morning. This is the completed period's
  // payday carryover — cash carried into the next period — when a recorded
  // snapshot, payday-morning cash, or completeness-proven walk names it.
  // Not projected leftover, not today's live mid-period cash, not income.
  function paydayBoundaryCash(plan, paydayDate, asOf, opts) {
    if (!paydayDate) {
      return { known: false, amount: null, asOf: null, source: null };
    }
    const snap = paydaySnapshotRecord(plan, opts, paydayDate);
    if (snap) {
      return {
        known: true,
        amount: snap.opening,
        asOf: snap.asOf,
        source: 'snapshot',
      };
    }
    if (asOf === paydayDate && !liveOpeningAdvanced(plan, asOf)) {
      const cash = spendableHouseholdCash(plan);
      if (finiteRecordedOpening(cash)) {
        return {
          known: true,
          amount: roundCent(cash),
          asOf: paydayDate,
          source: 'payday-morning',
        };
      }
    }
    const established = establishPaydaySnapshot(plan, paydayDate, opts);
    if (established && finiteRecordedOpening(established.opening)) {
      return {
        known: true,
        amount: established.opening,
        asOf: established.asOf || paydayDate,
        source: 'cutover-walk',
      };
    }
    return { known: false, amount: null, asOf: null, source: null };
  }

  // Owner policy 2026-09-11: Dale Seaspan salary is relied upon for
  // planning at 00:00 America/Vancouver on that Seaspan payday, and
  // remains relied upon after that payday. asOf is the household
  // financial date (already converted, or an instant that financialDate
  // maps). This is not represented settlement and does not invent a
  // Lunch Money deposit. Amanda salary is never recognized here.
  function isDaleSeaspanPaydayRecognition(plan, event, asOf) {
    const day = financialDate(asOf);
    if (!event || !day || !event.date || event.date > day) return false;
    if (incomeClassForEvent(plan, event) !== 'dale') return false;
    const cycle = spendingCycle(plan, event.date);
    return !!(cycle && cycle.start === event.date);
  }

  // A posted receipt the observer identity-matched to exactly this income
  // occurrence in the current spending cycle, on or before the as-of day
  // (the same one-to-one standard a completed window uses). Such a receipt
  // is received income even when its date falls outside the represented
  // replay window: a deposit on the prior opening day is inside that
  // opening's cash and is never represented by the window rule. Completed
  // windows keep their own path (qualifyHistoricalScheduledIncome).
  function postedIdentityIncomeReceipt(plan, event, asOf, opts) {
    if (!event || !event.id || !event.date || !asOf || event.date > asOf) return false;
    if (incomeClassForEvent(plan, event) === 'other') return false;
    const cycle = spendingCycle(plan, asOf);
    if (!cycle || !cycle.start || event.date < cycle.start) return false;
    const entry = singleIdentityIncomeReceipt(event.id, event.date, currentPeriodActualsPacket(opts), cycle.start, asOf);
    return !!entry && entry.actual < 0;
  }

  // Missing current-period deposit (audit finding 5b; Dale set N = 2 business days, Grok Bot's rule).
  // A scheduled income of the CURRENT spending cycle with no posted deposit reads "To confirm" once N
  // business days have passed since its date: its amount stays the planned figure, tagged estimated
  // (never calculated or received), and it goes back to calculated when the posted deposit is seen.
  // A pending credit near it never changes that: it only adds the hint "Possible pending deposit". Business days are
  // Monday to Friday by the household's America/Vancouver date: the repository holds no BC holiday
  // calendar, so a statutory holiday counts as a business day here (the earlier the hold, the more cautious).
  const MISSING_DEPOSIT_BUSINESS_DAYS = 2;
  function businessDaysAfter(date, asOf) {
    if (!date || !asOf || asOf <= date) return 0;
    let count = 0;
    for (let i = 1, day = addDays(date, 1); day && day <= asOf && i <= 62; i += 1, day = addDays(day, 1)) {
      const weekday = new Date(day + 'T12:00:00Z').getUTCDay();
      if (weekday !== 0 && weekday !== 6) count += 1;
    }
    return count;
  }
  // A HINT, never a settlement (Grok Bot's ruling): a pending credit into household cash that could be this
  // paycheque. The packet names no income for a pending credit, so each pending credit is assigned to at most ONE
  // expected income of the current spending cycle, the one nearest in date within SCHEDULED_INCOME_HOLD_DAYS (a tie
  // assigns it to none), and the credits assigned to an income count toward it only when together they reach
  // SCHEDULED_INCOME_HOLD_SHARE of its planned amount (the standard the held expectation already uses). Nothing
  // here matches a name or settles anything: the row's To confirm state and estimated tag do not depend on it.
  function pendingIncomeHint(plan, event, asOf, opts, cycle) {
    const packet = currentPeriodActualsPacket(opts);
    const txs = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
    const planned = Number(event && event.amount);
    if (!(planned > EPSILON) || !txs.length) return false;
    const credits = txs.filter(tx => tx && tx.pending === true && tx.accountRole === 'household-cash'
      && Number(tx.amount) < 0 && savingsDate(tx.date));
    if (!credits.length) return false;
    const candidates = expandEvents(plan, cycle.start, asOf, Object.assign({}, opts || {}, { keepRepresented: true }))
      .filter(e => e && e.kind === 'income' && e.date && e.date >= cycle.start && e.date <= asOf
        && Number(e.amount) > EPSILON && incomeClassForEvent(plan, e) !== 'other');
    const mine = event.id + '@' + event.date;
    let total = 0;
    for (const tx of credits) {
      const near = candidates.map(e => ({ key: e.id + '@' + e.date, gap: Math.abs(diffDays(e.date, tx.date)) }))
        .filter(c => c.gap <= SCHEDULED_INCOME_HOLD_DAYS).sort((a, b) => a.gap - b.gap);
      if (!near.length || (near.length > 1 && near[1].gap === near[0].gap)) continue;
      if (near[0].key === mine) total += Math.abs(Number(tx.amount));
    }
    return total >= planned * SCHEDULED_INCOME_HOLD_SHARE - EPSILON;
  }

  // The deposit state of one unreceived scheduled income of the current spending cycle:
  // { depositStatus: 'to-confirm', businessDaysLate } once two business days have passed, and
  // { pendingDepositHint: true } when a pending credit may be it (the status and tag do not depend on the hint).
  function missingDepositState(plan, event, asOf, opts, settled) {
    if (settled || !event || !event.date || !asOf || event.date > asOf) return {};
    // Other income (an expected one-off or gift) is outside this rule: its receipt reconciliation runs after this row
    // is built and would leave a stale deposit status on a received row.
    if (incomeClassForEvent(plan, event) === 'other') return {};
    const cycle = spendingCycle(plan, asOf);
    if (!cycle || !cycle.start || event.date < cycle.start) return {};
    const late = businessDaysAfter(event.date, asOf);
    return {
      ...(late >= MISSING_DEPOSIT_BUSINESS_DAYS ? { depositStatus: 'to-confirm', businessDaysLate: late } : {}),
      ...(pendingIncomeHint(plan, event, asOf, opts, cycle) ? { pendingDepositHint: true } : {}),
    };
  }

  function calendarIncomeRowFromEvent(plan, event, asOf, represented, observed, cashAsOf, notRelied, opts) {
    const amt = event.amount;
    if (!(amt > EPSILON)) return null;
    const key = event.id + '@' + event.date;
    const incomeClass = incomeClassForEvent(plan, event);
    const paid = !!(event.id && (represented.has(key)
      || postedIdentityIncomeReceipt(plan, event, asOf, opts)));
    const receipt = currentPeriodActualsPacket(opts)?.salarySourceReceipts?.[key];
    if (receipt && savingsDate(receipt.postedOn) && receipt.postedOn <= asOf
      && Number.isFinite(receipt.actual) && receipt.actual < 0) {
      // Household income is proven at source. Only the destination receipt puts it in Bills cash.
      const amount = householdIncomeAmount(receipt.actual);
      return applyIncomeClass(plan, {
        id: event.id, label: event.label, kind: 'income', date: event.date,
        planned: roundCent(amt), amount, actual: receipt.actual, remaining: paid ? 0 : amount,
        settlement: paid ? 'represented' : 'received-at-source', status: 'received',
        glanceKind: 'in', movement: householdMovement(amount, 'in'),
        confidence: suppliedConfidence(event.confidence), alreadyInCash: paid,
      }, event);
    }
    const inside = recurringInsideOpening(plan, event, cashAsOf);
    const stream = ((plan && plan.income) || []).find(s => s && s.id === event.id);
    const otherOnce = incomeClass === 'other'
      && (!stream || stream.frequency === 'once');
    const datePassed = !!(event.date && cashAsOf && event.date < cashAsOf);
    const received = paid || inside || (datePassed && !otherOnce);
    // Dale recognition is the LM-lag exception. It does not rewrite a
    // salary that is already inside the dated opening / cash snapshot
    // (represented, inside-opening, or date-passed). After payday that
    // already-in-cash path stays received; persist-after-payday only
    // keeps an unpaid Dale row relied-upon instead of not-relied-upon.
    const dalePaydayRecognized = !paid && !received
      && isDaleSeaspanPaydayRecognition(plan, event, asOf);
    // Advancing live cash past an unproven inbound must not turn it into
    // received income in the payday snapshot. Preserve the incumbent
    // not-relied-upon treatment; future salary remains ordinary income.
    // Expected Other Income retains its owner-authorized arriving semantics.
    // Dale Seaspan payday recognition (2026-09-11) is the one exception:
    // LM lag on that payday is not a reason to leave it not-relied-upon.
    const elapsedUnproven = !paid && !dalePaydayRecognized && incomeClass !== 'other'
      && liveOpeningAdvanced(plan, asOf)
      && event.date > cashAsOf && event.date < asOf;
    if (!dalePaydayRecognized
        && ((event.id && notRelied && notRelied.has(key)) || elapsedUnproven)) {
      return applyIncomeClass(plan, {
        id: event.id,
        label: event.label,
        kind: 'income',
        date: event.date,
        planned: roundCent(amt),
        amount: roundCent(amt),
        actual: null,
        remaining: 0,
        settlement: 'not-relied-upon',
        status: 'unresolved',
        ...missingDepositState(plan, event, asOf, opts, paid || incomeClass !== 'amanda'),
        glanceKind: 'in',
        movement: householdMovement(amt, 'in'),
        confidence: suppliedConfidence(event.confidence),
        alreadyInCash: false,
        notReliedUpon: true,
        notReliedUponReason: elapsedUnproven ? 'elapsed-inbound-unproven'
          : notReliedUponReason(plan, opts, event.id, event.date),
        incomeClass,
        otherIncome: incomeClass === 'other',
      }, event);
    }
    if (dalePaydayRecognized) {
      const row = applyIncomeClass(plan, {
        id: event.id,
        label: event.label,
        kind: 'income',
        date: event.date,
        planned: roundCent(amt),
        amount: roundCent(amt),
        actual: null,
        remaining: 0,
        settlement: 'relied-upon',
        status: 'relied-upon',
        ...missingDepositState(plan, event, asOf, opts, false),
        glanceKind: 'in',
        movement: householdMovement(amt, 'in'),
        confidence: suppliedConfidence(event.confidence),
        alreadyInCash: false,
        notReliedUpon: false,
        incomeRecognition: 'owner-policy-2026-09-11-seaspan-payday',
        incomeClass,
        otherIncome: false,
      }, event);
      if (invalidAdjustedEvents.has(event)) invalidAdjustedRows.add(row);
      return row;
    }
    const confidence = suppliedConfidence(event.confidence);
    const awaitingPaydayEvidence = !received && event.date === opts?.paydayViewAsOf;
    const finalRow = applyIncomeClass(plan, {
      id: event.id,
      label: event.label,
      kind: 'income',
      date: event.date,
      planned: roundCent(amt),
      amount: roundCent(amt),
      actual: paid ? observedActual(observed, event.id, event.date) : null,
      remaining: received ? 0 : roundCent(amt),
      settlement: paid ? 'represented' : (inside ? 'opening' : paydaySettlementState(event.date, asOf)),
      status: received ? 'received' : 'arriving',
      ...missingDepositState(plan, event, asOf, opts, paid || received),
      glanceKind: 'in',
      movement: householdMovement(amt, 'in'),
      confidence: awaitingPaydayEvidence && PERIOD_WATERFALL_ROW_TRUST.has(confidence) ? 'estimated' : confidence,
      alreadyInCash: received,
      incomeClass,
      otherIncome: incomeClass === 'other',
    }, event);
    // A paid row's contribution is the independently qualified observed
    // actual; only an unpaid row still rests on the substituted amount.
    if (!paid && invalidAdjustedEvents.has(event)) invalidAdjustedRows.add(finalRow);
    return finalRow;
  }

  function incomeClassOfStream(stream) {
    if (!stream) return 'other';
    if (stream.incomeClass === 'other' || stream.group === 'other') return 'other';
    if (isDalePayrollStream(stream)) return 'dale';
    if (isAmandaSalaryStream(stream)) return 'amanda';
    if (/^other-income:/.test(stream.id || '')) return 'other';
    return 'named';
  }

  function incomeClassForEvent(plan, event) {
    if (!event) return 'other';
    if (event.otherIncome === true || event.incomeClass === 'other' || event.group === 'other') {
      return 'other';
    }
    const stream = ((plan && plan.income) || []).find(s => s && s.id === event.id);
    return incomeClassOfStream(stream || event);
  }

  function applyIncomeClass(plan, row, event) {
    if (!row) return row;
    const cls = incomeClassForEvent(plan, event || row);
    row.incomeClass = cls;
    row.otherIncome = cls === 'other';
    return row;
  }

  // TD ledger types, not merchant guesses. Internal TFR-(TO|FR) pairs on the
  // five-character reference ACCOUNT_FACTS already records; ATM DEP is a cash
  // deposit into the posted account, not a TFR leg. Overlay sanitizer stamps
  // these as flags before stripping merchant text. Proven household-internal
  // movement is a higher bar than TFR identity: unique opposite TO/FR legs
  // of the same reference, matching amount, both household cash locations.
  const TD_INTERNAL_TRANSFER_RE = /\b([A-Z]{2}\d{3})\s+TFR-(TO|FR)\b/i;
  const TD_BANK_TRANSFER_RE = /^([A-Z]{2}\d{3})\s+TFR-(TO|FR)(?:\s+(.+))?$/i;
  // Dale's recorded Q2 answer identifies this bank form as payment to a known
  // card. It identifies recipient class only, never an individual card/purpose.
  const TD_CARD_RECIPIENT_RE = /^\s*([A-Z]{2}\d{3})\s+TFR-TO\s+C\/C\s*$/i;
  const TD_ATM_DEPOSIT_RE = /\bATM\s*DEP\b/i;
  const TD_CASH_WITHDRAWAL_RE = /\bATM\s*W\/D\b|\bCASH\s+WITHDRA/i;
  const internalMovementIndexCache = new WeakMap();

  function txTypeIdentityBlob(tx) {
    if (!tx) return '';
    return [txMerchantExact(tx), txTextBlob(tx)].filter(Boolean).join(' ');
  }

  function parseTdInternalTransferIdentity(tx) {
    if (!tx) return null;
    const stampedRef = tx.tfrReference != null
      ? String(tx.tfrReference).trim().toUpperCase() : '';
    const stampedDir = tx.tfrDirection != null
      ? String(tx.tfrDirection).trim().toUpperCase() : '';
    if (/^[A-Z]{2}\d{3}$/.test(stampedRef)
        && (stampedDir === 'TO' || stampedDir === 'FR')) {
      return { tfrReference: stampedRef, tfrDirection: stampedDir };
    }
    const original = [tx.original_name, tx.originalName]
      .find(value => typeof value === 'string' && value.trim() !== '');
    const match = original ? bankTdTransferDescriptor(original)
      : Object.hasOwn(tx, 'tfrReference') ? null : TD_INTERNAL_TRANSFER_RE.exec(txTypeIdentityBlob(tx));
    if (!match) return null;
    return {
      tfrReference: match[1].toUpperCase(),
      tfrDirection: match[2].toUpperCase(),
    };
  }

  function bankTdTransferDescriptor(original) {
    return typeof original === 'string' ? TD_BANK_TRANSFER_RE.exec(original.trim()) : null;
  }

  function isInternalTransferIdentity(tx) {
    if (!tx) return false;
    if (tx.internalTransferIdentity === true) return true;
    return !!parseTdInternalTransferIdentity(tx);
  }

  function isTdCardPaymentIdentity(tx) {
    const parsed = parseTdInternalTransferIdentity(tx);
    if (!parsed || parsed.tfrDirection !== 'TO' || !(Number(tx.amount) > EPSILON)) return false;
    // Raw source normalization has original_name/Name. A displayed payee or
    // note cannot establish this class. Sanitized packets carry only the flag.
    const original = tx.original_name ?? tx.originalName;
    if (original != null) {
      const match = typeof original === 'string' && TD_CARD_RECIPIENT_RE.exec(original);
      return !!match && match[1].toUpperCase() === parsed.tfrReference
        && (!Object.hasOwn(tx, 'tdCardPaymentIdentity') || tx.tdCardPaymentIdentity === true);
    }
    return tx.tdCardPaymentIdentity === true;
  }

  // Grok Bot ruling (Plan #6, rule 17, 2026-11-17): a credit on a mapped TD
  // card whose ORIGINAL bank description is exactly "PAYMENT - THANK YOU"
  // (case and surrounding spaces ignored) is a payment onto that card. The
  // posted-only condition is applied where the leg is counted. A displayed
  // payee, note or category cannot establish this; sanitized packets carry
  // only the flag.
  const TD_PAYMENT_CREDIT_CARD_IDS = new Set(['tdcc', 'cashback', 'travelvisa']);
  function isTdCardPaymentCredit(tx) {
    if (!tx || !(Number(tx.amount) < -EPSILON)) return false;
    const ids = [tx.atlasAccountId, tx.accountId, tx.account].filter(Boolean);
    if (!ids.length || !ids.every(id => id === ids[0]) || !TD_PAYMENT_CREDIT_CARD_IDS.has(ids[0])) return false;
    const original = tx.original_name ?? tx.originalName;
    if (original != null) {
      return typeof original === 'string' && original.trim().toUpperCase() === 'PAYMENT - THANK YOU'
        && (!Object.hasOwn(tx, 'tdCardPaymentCredit') || tx.tdCardPaymentCredit === true);
    }
    return tx.tdCardPaymentCredit === true;
  }

  // Grok Bot ruling (Plan #6, rule 17, 2026-11-17): a credit on a mapped TD
  // card whose ORIGINAL bank description is exactly "REWARDS REDEMPTION" or
  // "TD Points Redemption" (case and surrounding spaces ignored) is a known
  // non-payment credit: it covers no purchase, pays no minimum and raises no
  // coverage issue. The posted-only condition is applied where it is read.
  // Sanitized packets carry only the flag.
  const TD_REWARDS_REDEMPTION_DESCRIPTIONS = new Set(['REWARDS REDEMPTION', 'TD POINTS REDEMPTION']);
  function isTdRewardsRedemptionCredit(tx) {
    if (!tx || !(Number(tx.amount) < -EPSILON)) return false;
    const ids = [tx.atlasAccountId, tx.accountId, tx.account].filter(Boolean);
    if (!ids.length || !ids.every(id => id === ids[0]) || !TD_PAYMENT_CREDIT_CARD_IDS.has(ids[0])) return false;
    const original = tx.original_name ?? tx.originalName;
    if (original != null) {
      return typeof original === 'string' && TD_REWARDS_REDEMPTION_DESCRIPTIONS.has(original.trim().toUpperCase())
        && (!Object.hasOwn(tx, 'tdRewardsRedemptionCredit') || tx.tdRewardsRedemptionCredit === true);
    }
    return tx.tdRewardsRedemptionCredit === true;
  }

  // Grok Bot ruling: an existing "card payment: <card>" note on the debit wins.
  // Lead-approved fixed name table (exact name, case-insensitive, trailing
  // " ...NNNN" ignored, never matched by the digits). Any other named card is
  // 'unknown' and pairs with nothing until its spelling is confirmed.
  // Grok Bot (Plan #6, 2026-11-17): "card payment: TD Personal Credit Card".
  // Triangle and MBNA names: lead dispatch U4 (the lead writes the ledger
  // contract while Grok consultation is paused, #821 6964009921).
  const CARD_PAYMENT_NOTE_CARDS = Object.freeze({ 'td cash back visa': 'cashback', 'travel visa': 'travelvisa',
    'td personal credit card': 'tdcc', 'triangle mastercard': 'triangle', 'mbna': 'mbna' });
  const CARD_PAYMENT_NOTE_IDS = new Set(Object.values(CARD_PAYMENT_NOTE_CARDS));
  // The paying side alone also reads the HELOC (Dale, #821 7161929211: "It can be counted when it leaves the bills account";
  // Grok Bot, rule 17, Plan #6: Grok notes each HELOC payment leaving Bills with the line `card payment: HELOC`, Dale-confirmed).
  // The table above is for spend-card coverage. The HELOC hold reads the paying-side publication.
  const PAYING_SIDE_NOTE_CARDS = Object.freeze({ ...CARD_PAYMENT_NOTE_CARDS, 'heloc': 'heloc' });
  const PAYING_SIDE_NOTE_IDS = new Set(Object.values(PAYING_SIDE_NOTE_CARDS));
  // Card coverage's note path is for TD "TFR-TO C/C" transfers, which pay a TD
  // card: a Triangle or MBNA name on one is contradictory and stays unconfirmed
  // (#1316 pre-review). Those names exist for the destination, not this path.
  const CARD_PAYMENT_NOTE_CARD_IDS = new Set(['cashback', 'travelvisa', 'tdcc']
    .filter(id => CARD_PAYMENT_NOTE_IDS.has(id)));
  // A note may carry a trailing comment after the card (lead, OD-021: notes
  // are only ever appended to): "<card>[ ...NNNN] - <text>" or
  // "<card>[ ...NNNN] (<text>)". A comment naming a different table card
  // makes the segment 'unknown'. "(by amount)" records how the card was named. Any other
  // words after the name, without that separator, stay 'unknown'. Runs of
  // whitespace in the name and the comment count as one space.
  const CARD_PAYMENT_NOTE_COMMENT = /\s(?:-\s|\()/;
  function cardPaymentNoteNames(text, name) {
    return new RegExp('(^|[^a-z0-9])' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z0-9])').test(text);
  }
  function cardPaymentNoteEvidence(tx) {
    const raw = tx && (tx.notes ?? tx.note);
    if (typeof raw !== 'string') {
      if (typeof tx?.cardPaymentNoteDestination !== 'string') return null;
      // Older packets retained the destination but discarded the source of its attribution.
      const byAmount = typeof tx.cardPaymentNoteByAmount === 'boolean' ? tx.cardPaymentNoteByAmount : null;
      return { destination: tx.cardPaymentNoteDestination, byAmount };
    }
    const found = new Set();
    let byAmount = false;
    for (const segment of raw.split(/[;\n\r]/)) {
      const m = /^\s*card payment:\s*(.*)$/i.exec(segment);
      if (!m) continue;
      const cut = m[1].search(CARD_PAYMENT_NOTE_COMMENT);
      const head = cut === -1 ? m[1] : m[1].slice(0, cut);
      const comment = cut === -1 ? '' : m[1].slice(cut).replace(/\s+/g, ' ').toLowerCase();
      const name = head.replace(/\s*\.{3}\s*\d+\s*$/, '').replace(/\s+/g, ' ').trim().toLowerCase();
      let id = Object.hasOwn(PAYING_SIDE_NOTE_CARDS, name) ? PAYING_SIDE_NOTE_CARDS[name] : 'unknown';
      // A comment naming another spend card makes the segment 'unknown'; one mentioning the HELOC does not (a spend-card
      // payment's note may say where the money came from).
      if (id !== 'unknown' && Object.keys(CARD_PAYMENT_NOTE_CARDS)
        .some(other => CARD_PAYMENT_NOTE_CARDS[other] !== id && cardPaymentNoteNames(comment, other))) id = 'unknown';
      found.add(id);
      if (/\(\s*by\s+amount\s*\)/i.test(comment)) byAmount = true;
    }
    if (!found.size) return null;
    return { destination: found.size === 1 ? [...found][0] : 'unknown', byAmount };
  }
  function cardPaymentNoteDestination(tx) {
    return cardPaymentNoteEvidence(tx)?.destination ?? null;
  }

  // A proved payer receipt is the earlier observation that this same receipt (coverage reference, or a
  // direct-packet id when no coverage reference exists), paying account and signed amount already qualified
  // as one card's payment. The ledger note is not durable (Grok Bot, #1620 7201859819): linking a row can
  // wipe it. The note alone never becomes this authority. No note text is stored.
  const PROVED_PAYER_RECEIPT_KEYS = new Set(['coverageRef', 'id', 'account', 'amountCents', 'cardId', 'trust', 'reason']);
  function proofToken(value, pattern) {
    return typeof value === 'string' && pattern.test(value) ? value : '';
  }
  function cleanProvedPayerReceipt(proof) {
    if (!proof || typeof proof !== 'object' || Array.isArray(proof)) return null;
    if (Object.keys(proof).some(key => !PROVED_PAYER_RECEIPT_KEYS.has(key))) return null;
    const coverageRef = proof.coverageRef == null ? '' : proofToken(proof.coverageRef, /^pc-[a-f0-9]{24}$/);
    const id = proof.id == null ? '' : proofToken(proof.id, /^[A-Za-z0-9:_-]{1,80}$/);
    if ((proof.coverageRef != null && !coverageRef) || (proof.id != null && !id) || (!coverageRef && !id)) return null;
    if (typeof proof.account !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(proof.account)) return null;
    if (!Number.isSafeInteger(proof.amountCents) || proof.amountCents === 0) return null;
    if (typeof proof.cardId !== 'string' || !PAYING_SIDE_NOTE_IDS.has(proof.cardId)) return null;
    if (proof.trust !== 'calculated' && proof.trust !== 'estimated') return null;
    // Legacy amount-only card suggestions were saved as an estimated
    // receipt without independent provenance. They cannot become proof
    // just because the underlying note later disappears.
    if (proof.cardId !== 'heloc' && proof.trust === 'estimated' && !proof.reason) return null;
    if (proof.reason != null && !proofToken(proof.reason, /^[a-z0-9-]{1,80}$/)) return null;
    const out = { account: proof.account, amountCents: proof.amountCents, cardId: proof.cardId, trust: proof.trust };
    if (coverageRef) out.coverageRef = coverageRef;
    if (id) out.id = id;
    if (proof.reason) out.reason = proof.reason;
    return out;
  }
  function provedPayerReceiptMatches(tx) {
    const proof = cleanProvedPayerReceipt(tx && tx.provedPayerReceipt);
    if (!proof) return null;
    const account = String(tx.atlasAccountId || tx.account || tx.accountId || '').trim();
    if (proof.account !== account) return null;
    if (cardMoneyCents(tx) !== proof.amountCents) return null;
    const coverageRef = typeof tx.coverageRef === 'string' ? tx.coverageRef.trim() : '';
    const id = tx.id == null ? '' : String(tx.id).trim();
    if ((proof.coverageRef && proof.coverageRef !== coverageRef) || (proof.id && proof.id !== id)) return null;
    return proof;
  }
  function provedPayerReceiptDisagrees(tx, proof) {
    if (cardPaymentDestinationConflict(tx)) return true;
    const noted = cardPaymentNoteDestination(tx);
    // A vanished note is not a disagreement: the proved receipt still counts.
    // Any current card-payment note that does not name exactly this card — a
    // different card, two cards, or an unknown name — does. Trust stays no
    // stronger than that current note.
    if (noted != null && noted !== proof.cardId) return true;
    return [tx.cardPaymentDestination, tx.minimumCategoryDebt]
      .some(card => typeof card === 'string' && card !== '' && card !== proof.cardId);
  }
  function provedPayerReceiptFrom(tx) {
    const payment = payingSidePayment(tx);
    if (!payment || !PAYING_SIDE_NOTE_IDS.has(payment.cardId)) return null;
    if (payment.trust !== 'calculated' && payment.trust !== 'estimated') return null;
    const cents = cardMoneyCents(tx);
    if (!Number.isSafeInteger(cents) || cents === 0) return null;
    const account = String(tx.atlasAccountId || tx.account || tx.accountId || '').trim();
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(account)) return null;
    const coverageRef = typeof tx.coverageRef === 'string' ? tx.coverageRef.trim() : '';
    const id = tx.id == null ? '' : String(tx.id).trim();
    // A served row's local id is assigned per observation. Only the coverage reference travels.
    const proof = coverageRef ? { coverageRef, account, amountCents: cents, cardId: payment.cardId, trust: payment.trust }
      : id ? { id, account, amountCents: cents, cardId: payment.cardId, trust: payment.trust } : null;
    if (!proof || !cleanProvedPayerReceipt(proof)) return null;
    if (payment.reason) proof.reason = payment.reason;
    return proof;
  }
  // Stamp only when the live gate would not already name this card, including when the carried card
  // now conflicts with the row. A row the gate already names is left untouched.
  function carriedPayerReceipt(tx, proofs) {
    if (!tx || !Array.isArray(proofs)) return null;
    let matched = null;
    for (const candidate of proofs) {
      matched = provedPayerReceiptMatches(Object.assign({}, tx, { provedPayerReceipt: candidate }));
      if (matched) break;
    }
    if (!matched) return null;
    const current = payingSidePayment(tx);
    if (current && current.cardId === matched.cardId) return null;
    const named = payingSidePayment(Object.assign({}, tx, { provedPayerReceipt: matched }));
    if (named && (named.reason === 'card-payment-destination-conflict' || named.cardId === matched.cardId)) return matched;
    return null;
  }
  function nextProvedPayerReceipts(transactions, prior) {
    const rows = Array.isArray(transactions) ? transactions.filter(Boolean) : [];
    const out = [];
    const seen = new Set();
    const remember = proof => {
      const key = [proof.coverageRef || '', proof.id || '', proof.account, String(proof.amountCents), proof.cardId].join('\n');
      if (seen.has(key)) return;
      seen.add(key);
      out.push(proof);
    };
    for (const tx of rows) {
      const proof = provedPayerReceiptFrom(tx);
      if (proof) remember(proof);
    }
    for (const candidate of Array.isArray(prior) ? prior : []) {
      const clean = cleanProvedPayerReceipt(candidate);
      if (!clean) continue;
      for (const tx of rows) {
        const trial = Object.assign({}, tx, { provedPayerReceipt: clean });
        if (!provedPayerReceiptMatches(trial)) continue;
        if (payingSidePayment(trial)?.reason === 'card-payment-destination-conflict') remember(clean);
        break;
      }
    }
    return out;
  }

  // The payer supplies the transfer. The ledger note names the card when this row still qualifies.
  // A receipt already proved for that card keeps the card when only the category changed, or when the
  // note is gone. A row with neither proof stays unconfirmed. Posting, direction, window and row
  // identity are checked by the period publisher.
  function payingSidePayment(tx) {
    if (!tx || !['household-cash', 'household-reserve'].includes(tx.accountRole)) return null;
    const payer = tx.atlasAccountId || tx.account || tx.accountId;
    if (typeof payer !== 'string' || !payer.trim()) return null;
    const label = normalizeCategoryLabel(tx.categoryLabel);
    const hint = normalizeCategoryLabel(tx.kindHint || tx.kind);
    const payment = (TRANSFER_CATEGORY_LABELS.has(label) && label !== 'transfer')
      || hint === 'card-payment' || tx.payingSideCardPaymentKind === true
      || tx.cardPaymentIdentity === true || tx.tdCardPaymentIdentity === true
      || CARD_PAYMENT_NOTE_IDS.has(tx.minimumCategoryDebt);
    const transfer = label === 'transfer' || ['transfer', 'internal-transfer', 'payment', 'bill-payment'].includes(hint)
      || tx.internalTransferIdentity === true;
    if ([tx.atlasAccountId, tx.account, tx.accountId].some(isStackCreditLine)) return null;
    if (cardPaymentDestinationConflict(tx)) {
      return { cardId: null, trust: 'estimated', reason: 'card-payment-destination-conflict' };
    }
    const proof = provedPayerReceiptMatches(tx);
    if (proof) {
      if (provedPayerReceiptDisagrees(tx, proof)) {
        return { cardId: null, trust: 'estimated', reason: 'card-payment-destination-conflict' };
      }
      return { cardId: proof.cardId, trust: proof.trust, ...(proof.reason ? { reason: proof.reason } : {}) };
    }
    // A never-proved row in another category is not a payment. The note is not read.
    if (!payment && !transfer) return null;
    const note = cardPaymentNoteEvidence(tx);
    // The shared conflict rule above reads the spend-card table only, so a HELOC note is checked here against the same
    // two other destinations: a payee identity or minimum category naming another line pays neither (Codex on #1641).
    if (note?.destination === 'heloc' && [tx.cardPaymentDestination, tx.minimumCategoryDebt]
      .some(card => typeof card === 'string' && card !== '' && card !== 'heloc')) {
      return { cardId: null, trust: 'estimated', reason: 'card-payment-destination-conflict' };
    }
    if (PAYING_SIDE_NOTE_IDS.has(note?.destination)) {
      // A legacy amount-only suggestion cannot identify a card payment.
      if (note.byAmount === true && note.destination !== 'heloc' && !tx.cardMinimumOwned)
        return { cardId: null, trust: 'estimated' };
      return { cardId: note.destination, trust: note.byAmount === false ? 'calculated' : 'estimated',
        ...(note.byAmount === null ? { reason: 'card-payment-note-provenance-unconfirmed' } : {}) };
    }
    return note || payment ? { cardId: null, trust: 'estimated' } : null;
  }

  // An incoming paying-side row is a possible card reversal only when the row
  // itself names a card. A payment-category deposit with none of this identity
  // (an Interac or e-transfer from outside the household, and no household
  // counterpart) is neither paid nor a reversal. Outgoing debits are unchanged.
  function incomingCardReversalIdentity(tx) {
    if (!tx) return false;
    if (tx.cardPaymentIdentity === true || tx.tdCardPaymentIdentity === true || tx.payingSideCardPaymentKind === true) return true;
    const hint = normalizeCategoryLabel(tx.kindHint || tx.kind);
    if (hint === 'card-payment') return true;
    const label = normalizeCategoryLabel(tx.categoryLabel);
    if (label === 'credit card payment' || label === 'cc payment') return true;
    if (cardPaymentNoteEvidence(tx)) return true;
    if (typeof tx.cardPaymentDestination === 'string' && tx.cardPaymentDestination !== '') return true;
    if (isStackCreditLine(tx.minimumCategoryDebt)) return true;
    return /^\s*[A-Z]{2}\d{3}\s+TFR-(?:TO|FR)\s+C\/C\s*$/i.test(txBankDescriptor(tx));
  }

  function competingTransferCardEvidence(tx) {
    // The paying-side credit reader already names the explicit card signals.
    // The matched payer receipt and owned minimum can also survive a rename.
    return incomingCardReversalIdentity(tx) || !!provedPayerReceiptMatches(tx) || tx.cardMinimumOwned === true
      || (typeof tx.minimumCategoryDebt === 'string' && tx.minimumCategoryDebt !== '');
  }

  function householdCashLocationId(tx) {
    if (!tx) return null;
    if (tx.accountRole === 'household-external' || tx.accountRole === 'unmapped') {
      return null;
    }
    if (tx.accountRole && tx.accountRole !== 'household-cash' && tx.accountRole !== 'household-reserve') return null;
    const id = String(tx.atlasAccountId || tx.accountId || tx.account || '').trim();
    if (tx.accountRole === 'household-reserve' && SAVINGS_ALIAS.test(id)) return id;
    if (HOUSEHOLD_CHEQUING_IDS.indexOf(id) !== -1) return id;
    if (id === DESIGNATED_RESERVE_ID) return id;
    return null;
  }

  // Resolve original bank suffixes before the observer strips transaction
  // text. The suffix is never stored in the packet. An earlier pair teaches
  // the mapping and any conflicting pair in the observation invalidates it.
  function observeTdTransferCounterparties(transactions, originalDescriptors) {
    const descriptors = new Map();
    const originalLegs = new Set();
    for (const tx of transactions) {
      const match = bankTdTransferDescriptor(originalDescriptors.get(tx));
      const native = match && match[1].toUpperCase() === tx.tfrReference
        && match[2].toUpperCase() === tx.tfrDirection && !tx.outgoingETransferIdentity;
      if (!native) continue;
      originalLegs.add(tx);
      const id = String(tx.id);
      // Learn a literal account suffix. Generic labels such as SAVINGS,
      // ACCT, CHQ, LOC and CC carry no account-specific ending digits.
      const suffix = native && match[3];
      if (suffix && /^(?=.{3,24}$)[A-Z0-9.*-]*\d{3}$/i.test(suffix)) {
        descriptors.set(id, suffix.toUpperCase());
      }
    }
    const suffixes = new Map();
    const learn = (suffix, accountId, date) => {
      if (!suffix) return;
      const prior = suffixes.get(suffix);
      if (!prior || prior.accountId !== accountId) {
        suffixes.set(suffix, { accountId: prior ? null : accountId, date });
      } else if (date < prior.date) prior.date = date;
    };
    // Preserve all candidates, including display-only descriptions. Only
    // the pair left after uniqueness can qualify as original bank evidence.
    const { movements, contradictedSources } = pairHouseholdInternalMovements(transactions, { originalLegs });
    for (const pair of movements) {
      learn(descriptors.get(pair.sourceTransactionId), pair.destinationAccountId, pair.date);
      learn(descriptors.get(pair.destinationTransactionId), pair.sourceAccountId, pair.date);
    }
    for (const id of contradictedSources) suffixes.delete(descriptors.get(id));
    const counterparties = new Map();
    for (const leg of originalLegs) {
      if (!householdCashLocationId(leg) || leg.pending || leg.savingsPostingEvidence !== 'posted' || leg.representedBill
          || competingTransferCardEvidence(leg)) continue;
      const known = suffixes.get(descriptors.get(String(leg.id)));
      if (known?.accountId && known.date < leg.date) counterparties.set(leg.id, known.accountId);
    }
    return counterparties;
  }

  function householdInternalMovementIndex(opts) {
    const packet = currentPeriodActualsPacket(opts);
    const txs = packet && Array.isArray(packet.transactions) ? packet.transactions : null;
    if (!txs) return { movements: [], byTxId: new Map() };
    const cached = internalMovementIndexCache.get(txs);
    if (cached) return cached;
    const index = pairHouseholdInternalMovements(txs);
    internalMovementIndexCache.set(txs, index);
    return index;
  }

  function householdInternalMovements(plan, opts) {
    return householdInternalMovementIndex(opts).movements.slice();
  }

  function provenInternalMovementForTx(tx, opts) {
    if (!tx || tx.id == null || tx.id === '') return null;
    return householdInternalMovementIndex(opts).byTxId.get(String(tx.id)) || null;
  }

  function isCashWithdrawalIdentity(tx) {
    if (!tx) return false;
    if (tx.cashWithdrawalIdentity === true) return true;
    if (isInternalTransferIdentity(tx)) return false;
    return TD_CASH_WITHDRAWAL_RE.test(txTypeIdentityBlob(tx));
  }

  // The bank's own descriptor only: a note, tag or kind hint that happens to
  // say "ATM DEP" is not a ledger type (finish-line audit finding 4).
  function txBankDescriptor(tx) {
    if (!tx) return '';
    const original = tx.original_name ?? tx.originalName;
    if (original != null && String(original).trim() !== '') return String(original).trim();
    return txMerchantExact(tx);
  }

  function isExternalCashDepositIdentity(tx) {
    if (!tx) return false;
    if (tx.externalCashDeposit === true) return !isInternalTransferIdentity(tx);
    if (isInternalTransferIdentity(tx)) return false;
    return TD_ATM_DEPOSIT_RE.test(txBankDescriptor(tx));
  }

  function isInternalHouseholdTransfer(tx) {
    if (!tx) return false;
    // Keep the incumbent broad TFR exclusion for income/spending identity.
    // Savings distinguishes the proven non-cash recipient at its own boundary.
    if (isInternalTransferIdentity(tx)) return true;
    const hint = normalizeCategoryLabel(tx.kindHint);
    if ((hint === 'transfer' || hint === 'internal-transfer')
        && !isExternalCashDepositIdentity(tx)) {
      return true;
    }
    return false;
  }

  function hasMatchingCashWithdrawal(tx, opts) {
    if (!tx) return false;
    const inflow = txInflowAmount(tx);
    if (!(inflow > EPSILON)) return false;
    const packet = currentPeriodActualsPacket(opts);
    const txs = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
    for (const other of txs) {
      if (!other || other === tx) continue;
      if (tx.id != null && other.id != null && String(other.id) === String(tx.id)) continue;
      if (other.accountRole === 'household-external' || other.accountRole === 'unmapped') continue;
      if (other.accountRole && other.accountRole !== 'household-cash') continue;
      if (!isCashWithdrawalIdentity(other)) continue;
      const out = Number(other.amount);
      if (!isFinite(out) || !(out > EPSILON)) continue;
      if (roundCent(out) !== roundCent(inflow)) continue;
      if (tx.date && other.date && tx.date !== other.date) continue;
      return true;
    }
    return false;
  }

  // Only a credit is an inflow. Lunch Money publishes credits as negative
  // amounts; a positive amount is money leaving the account even when its
  // category is flagged income (a reversed paycheque, a clawback). Income
  // category never flips the sign.
  function txInflowAmount(tx) {
    const amt = Number(tx && tx.amount);
    if (!isFinite(amt) || !(amt < 0)) return 0;
    return roundCent(-amt);
  }

  // Canada Child Benefit posts to WEEKLY (chequing-b). Live overlay income
  // rows have payee/merchant stripped, so Forecast cannot rely only on the
  // CHILD TAX BEN / CCB blob. Amount + chequing-b + the Fri-before-Sun /
  // same-day window around scheduled day 20 is the privacy-stripped match.
  // Unique pairing only; two credits or a miss fail closed. Not a second
  // income stream: the hit represents plan.income.childBenefit.
  const CHILD_BENEFIT_STREAM_ID = 'childBenefit';
  const CHILD_BENEFIT_ACCOUNT_ID = 'chequing-b';
  // The one home for which household account a scheduled income stream lands in. The Canada Child Benefit lands in
  // Weekly (chequing-b), as above; every other stream lands in Bills (chequing-a), which is what Forecast has always
  // assumed for scheduled income (the Bills close and Current Balance). Read by billsAccountPeriodBalance (H2-8a).
  function incomeDepositAccountId(streamId) {
    return streamId === CHILD_BENEFIT_STREAM_ID ? CHILD_BENEFIT_ACCOUNT_ID : BILLS_ACCOUNT_ID;
  }

  function weekdayUtc(iso) {
    if (!iso || !ISO_CALENDAR_DATE.test(String(iso))) return null;
    return new Date(String(iso) + 'T00:00:00Z').getUTCDay();
  }

  function childBenefitPostingMatchesScheduled(postedDate, scheduledDate) {
    if (!postedDate || !scheduledDate) return false;
    if (postedDate === scheduledDate) return true;
    const weekday = weekdayUtc(scheduledDate);
    if (weekday === 0) return postedDate === addDays(scheduledDate, -2);
    if (weekday === 6) return postedDate === addDays(scheduledDate, -1);
    return false;
  }

  function sameOperatingPayPeriod(plan, a, b) {
    const left = spendingCycle(plan, a);
    const right = spendingCycle(plan, b);
    if (left && right) return left.start === right.start;
    return true;
  }

  function isChildBenefitCashAccount(tx) {
    if (!tx) return false;
    if (tx.accountRole === 'household-external' || tx.accountRole === 'unmapped') {
      return false;
    }
    if (tx.accountRole && tx.accountRole !== 'household-cash') return false;
    const id = String(tx.atlasAccountId || tx.account || '').trim();
    if (id === CHILD_BENEFIT_ACCOUNT_ID) return true;
    return isWeeklySpendingAccount(personalAccountText(tx));
  }

  function overlayChildBenefitMatches(plan, opts, alreadyRepresented) {
    return overlayChildBenefitPairing(plan, opts, alreadyRepresented).pairs;
  }
  // pairs: unique occurrence <-> credit matches. ambiguous: occurrences with
  // at least one compatible credit that is not a unique pair (two credits,
  // or one credit fitting two occurrences). Ambiguous is never settlement.
  function overlayChildBenefitPairing(plan, opts, alreadyRepresented) {
    const none = { pairs: [], ambiguous: [] };
    const stream = ((plan && plan.income) || [])
      .find(s => s && s.id === CHILD_BENEFIT_STREAM_ID);
    if (!stream) return none;
    // #723: an unusable override is unknown, never the base amount: no
    // credit is paired (and so none is settled) against an unknown amount.
    if (incomeOverrideState(opts, stream.id).invalid) return none;
    const scheduledAmt = roundCent(
      Number(streamAmount(stream, opts)) || Number(stream.amount) || 0);
    if (!(scheduledAmt > EPSILON)) return none;
    const packet = currentPeriodActualsPacket(opts);
    if (!packet || !Array.isArray(packet.transactions)) return none;
    const representedOcc = new Set(alreadyRepresented || []);
    const linkedTxIds = new Set();
    const rows = Array.isArray(packet.representedActuals)
      ? packet.representedActuals : [];
    for (const row of rows) {
      if (!row) continue;
      if (row.id && row.date) representedOcc.add(String(row.id) + '@' + String(row.date));
      if (row.transactionId != null) linkedTxIds.add(String(row.transactionId));
    }
    const opening = plan && plan.opening;
    for (const item of (opening && opening.representedEvents) || []) {
      if (item && item.id && item.date && representedEventEffectiveBy(item, opening.asOf)) {
        representedOcc.add(String(item.id) + '@' + String(item.date));
      }
    }
    const candidates = [];
    for (const tx of packet.transactions) {
      if (!tx || !tx.date || tx.pending === true || tx.id == null) continue;
      if (linkedTxIds.has(String(tx.id))) continue;
      if ((tx.isGroup === true && tx.isLedgerGroup === true) || skipSplitParent(tx, packet)) continue; // a native group header never proves receipt
      if (!isChildBenefitCashAccount(tx)) continue;
      if (isInternalHouseholdTransfer(tx)) continue;
      const inflow = txInflowAmount(tx);
      if (!(inflow > EPSILON) || roundCent(inflow) !== scheduledAmt) continue;
      candidates.push(tx);
    }
    if (!candidates.length) return none;
    let start = packet.coverageStart || null;
    let end = packet.coverageThrough || null;
    for (const tx of candidates) {
      if (!start || tx.date < start) start = tx.date;
      if (!end || tx.date > end) end = tx.date;
    }
    if (!start || !end) return none;
    const occStart = addDays(start, -2);
    const occEnd = addDays(end, 2);
    const dates = occurrences(stream, occStart, occEnd);
    const occToTxs = new Map();
    const txToOccs = new Map();
    for (const date of dates) {
      const key = CHILD_BENEFIT_STREAM_ID + '@' + date;
      if (representedOcc.has(key)) continue;
      for (const tx of candidates) {
        if (!childBenefitPostingMatchesScheduled(tx.date, date)) continue;
        if (!sameOperatingPayPeriod(plan, tx.date, date)) continue;
        const list = occToTxs.get(date) || [];
        list.push(tx);
        occToTxs.set(date, list);
        const tid = String(tx.id);
        const occs = txToOccs.get(tid) || [];
        occs.push(date);
        txToOccs.set(tid, occs);
      }
    }
    const pairs = [];
    const ambiguous = [];
    occToTxs.forEach((txsForOcc, date) => {
      if (!txsForOcc || !txsForOcc.length) return;
      const tx = txsForOcc[0];
      const occsForTx = txToOccs.get(String(tx.id)) || [];
      if (txsForOcc.length !== 1 || occsForTx.length !== 1) {
        ambiguous.push({ date, postedOn: txsForOcc.map(t => t.date).sort()[0],
          candidateCount: txsForOcc.length });
        return;
      }
      pairs.push({
        date,
        tx,
        actual: roundCent(txInflowAmount(tx)),
        postedOn: tx.date,
      });
    });
    return { pairs, ambiguous };
  }

  function applyOverlayChildBenefitRepresentation(plan, opts, represented, observed) {
    // representedKeySet may already hold this pairing's own early keys;
    // they are not a competing settlement, so pair against the base set.
    const derived = represented && childBenefitPrepaidTags.get(represented);
    const base = derived ? new Set([...represented].filter(key => !derived.has(key))) : represented;
    const pairs = overlayChildBenefitMatches(plan, opts, base);
    for (const pair of pairs) {
      const key = CHILD_BENEFIT_STREAM_ID + '@' + pair.date;
      if (represented) represented.add(key);
      if (observed && !observed.has(key)) {
        observed.set(key, { actual: pair.actual, postedOn: pair.postedOn });
      }
    }
    return pairs;
  }

  function representedIncomeTransactionIds(opts, plan) {
    const ids = new Set();
    const packet = currentPeriodActualsPacket(opts);
    const rows = packet && Array.isArray(packet.representedActuals)
      ? packet.representedActuals : [];
    for (const row of rows) {
      if (row && row.transactionId != null) ids.add(String(row.transactionId));
    }
    if (plan) {
      for (const pair of overlayChildBenefitMatches(plan, opts)) {
        if (pair.tx && pair.tx.id != null) ids.add(String(pair.tx.id));
      }
    }
    return ids;
  }

  function txMatchesScheduledIncome(tx, plan, opts) {
    if (!tx) return false;
    const linked = representedIncomeTransactionIds(opts, plan);
    if (tx.id != null && linked.has(String(tx.id))) return true;
    const blob = txTextBlob(tx);
    const account = personalAccountText(tx);
    if (isTennisIncomeAccount(account + ' ' + blob)) return true;
    if (/seaspan/i.test(blob)) return true;
    if (/child tax ben|\bccb\b/i.test(blob)) return true;
    return false;
  }

  // Other income is a credit into a household account (cash, or a household
  // reserve such as Savings: income deposited straight into Savings) that
  // Lunch Money flags as income, or the automatic external cash-deposit
  // identity. A card credit, an external or unmapped account, or a credit
  // Forecast classifies as a refund is never income received: a refund nets against its purchase
  // (G3a) or stays excluded. Category wording (Gifts, Rebate,
  // Reimbursement) never makes a refund income.
  function isGenuineOtherIncomeTransaction(tx, plan, opts) {
    if (!tx) return false;
    if (tx.accountRole !== 'household-cash' && tx.accountRole !== 'household-reserve') return false;
    if (!(txInflowAmount(tx) > EPSILON)) return false;
    if (isTennisIncomeAccount(personalAccountText(tx))) return false;
    // Account-identity invariant: a TFR-(TO|FR) leg is not new household
    // resources, even when Lunch Money labels it Income.
    if (isInternalHouseholdTransfer(tx)) return false;
    const packet = currentPeriodActualsPacket(opts);
    const classifyOpts = Object.assign({}, opts || {}, {
      packet,
      currentPeriodActuals: packet,
    });
    const cls = classifyCurrentPeriodTransaction(tx, plan, classifyOpts);
    if (cls.kind === 'card-payment' || cls.kind === 'bill'
        || cls.kind === 'external' || cls.kind === 'unmapped' || cls.kind === 'business'
        || cls.kind === 'interest' || cls.kind === 'internal-movement'
        || cls.kind === 'savings-item') {
      return false;
    }
    if (cls.kind === 'transfer' && !isExternalCashDepositIdentity(tx)) return false;
    if (!savingsDate(tx.unassignedPayrollPrior) && txMatchesScheduledIncome(tx, plan, opts)) return false;
    // Automatic path: TD ATM deposit into household-cash, with no same-day
    // cash withdrawal of the same amount. A matching ATM W/D is ambiguous
    // (own cash redeposited) and fails closed to the Lunch Money Income path.
    // Lunch Money's category wins (finish-line audit finding 4): a deposit it
    // filed under a household category is that category's refund, not
    // automatic Other income.
    if (isExternalCashDepositIdentity(tx) && lunchMoneyHouseholdCategory(tx, plan)) {
      return false;
    }
    if (isExternalCashDepositIdentity(tx)) {
      if (hasMatchingCashWithdrawal(tx, classifyOpts) && tx.isIncome !== true) {
        return false;
      }
      return true;
    }
    return tx.isIncome === true && cls.kind === 'income';
  }

  // A credit that may settle an owner-expected one-off income row (incomeClass
  // 'other') although Lunch Money does not flag its category as income, e.g. a
  // tax refund or reimbursement the owner planned for. It is never Other
  // income on its own: calendarIncomeSections uses it only to discharge one
  // expected row of exactly its amount, so cash already in the balance is not
  // also counted as a future receipt. A refund of a named budget category
  // belongs to that category (G3a) and never settles income.
  function isExpectedIncomeSettlementCredit(tx, plan, opts) {
    if (!tx || tx.accountRole !== 'household-cash' || tx.isIncome === true || (tx.isGroup === true && tx.isLedgerGroup === true)) return false;
    if (!(txInflowAmount(tx) > EPSILON) || isInternalHouseholdTransfer(tx)) return false;
    if (isTennisIncomeAccount(personalAccountText(tx))) return false;
    if (tx.kindHint || tx.excludeFromTotals === true) return false;
    const packet = currentPeriodActualsPacket(opts);
    const classifyOpts = Object.assign({}, opts || {}, { packet, currentPeriodActuals: packet });
    const cls = classifyCurrentPeriodTransaction(tx, plan, classifyOpts);
    if (cls.kind !== 'refund' || cls.reason !== 'refund') return false;
    // A possible refund of a linked item purchase belongs to that item (its
    // Paid is Unknown), never to an unrelated expected income row.
    if (tx.linkedItemRefundUnresolved === true) return false;
    if (identifiedCategoryRefund(tx, cls, plan, classifyOpts)) return false;
    return !txMatchesScheduledIncome(tx, plan, opts);
  }

  function attachObservedOtherIncome(expectedRow, tx, asOf, cashAsOf, reason) {
    const inflow = txInflowAmount(tx);
    const pending = tx.pending === true;
    const received = !pending && !!(tx.date && cashAsOf && tx.date <= cashAsOf);
    expectedRow.settlement = pending ? (expectedRow.settlement || paydaySettlementState(tx.date, asOf)) : 'represented';
    expectedRow.status = received ? 'received' : 'arriving';
    expectedRow.actual = inflow;
    expectedRow.remaining = received ? 0 : roundCent(inflow);
    expectedRow.alreadyInCash = received;
    expectedRow.reconciledFrom = reason;
    expectedRow.recon = [reconTxFrom(tx, {
      kind: 'income', reason: 'other-income', includeReason: 'other-income',
    })];
    if (pending) {
      expectedRow.confidence = confidenceOrEstimated(expectedRow.confidence);
      expectedRow.alreadyInCash = false;
      expectedRow.status = 'arriving';
    }
    return expectedRow;
  }

  // Days either side of a scheduled income occurrence within which an
  // unlinked income credit is held To confirm (finish-line audit finding 1).
  const SCHEDULED_INCOME_HOLD_DAYS = 3;
  // Unlinked credits near that occurrence are held only when together they
  // reach this share of its planned amount, i.e. could be the paycheque.
  const SCHEDULED_INCOME_HOLD_SHARE = 0.5;
  // The furthest back a salary occurrence's run-up can reach (a monthly or
  // quarterly cadence is shorter than this).
  const SCHEDULED_INCOME_RUN_UP_MAX_DAYS = 100;
  // LEDGER B (ATLAS LEAD 11, 2026-11-19; BACKLOG "Amanda's early pay can still
  // count twice"): the first day a credit can be an early receipt of this
  // salary occurrence. Her pay can arrive anywhere in the run-up, so the hold
  // starts the day after the income's previous occurrence (or, with none in
  // the data, one cadence interval back from the date), never only 3 days
  // before. The late side (3 days after) is unchanged. A once income keeps
  // the 3-day window.
  // How far back any of this plan's salary run-ups can reach: its longest
  // recurring income cadence (a previous occurrence is never further back),
  // within the 100-day cap. Bounds the hold's scan to what can matter.
  const RUN_UP_CADENCE_DAYS = { biweekly: 14, monthly: 31, quarterly: 92 };
  function scheduledIncomeRunUpReach(plan) {
    let reach = SCHEDULED_INCOME_HOLD_DAYS;
    for (const stream of (plan && plan.income) || []) {
      if (!stream || stream.frequency === 'once') continue;
      reach = Math.max(reach, RUN_UP_CADENCE_DAYS[stream.frequency] || SCHEDULED_INCOME_RUN_UP_MAX_DAYS);
    }
    return Math.min(reach, SCHEDULED_INCOME_RUN_UP_MAX_DAYS);
  }
  function scheduledIncomeRunUpStart(plan, event) {
    const fallback = addDays(event.date, -SCHEDULED_INCOME_HOLD_DAYS);
    const stream = ((plan && plan.income) || []).find(row => row && row.id === event.id);
    if (!stream || stream.frequency === 'once') return fallback;
    const from = addDays(event.date, -SCHEDULED_INCOME_RUN_UP_MAX_DAYS), to = addDays(event.date, -1);
    if (!from || !to) return fallback;
    const prior = occurrences(stream, from, to);
    const previous = prior.length ? prior[prior.length - 1]
      : cadenceOccurrences({ ...stream, firstDue: undefined }, from, to).slice(-1)[0];
    const start = previous ? addDays(previous, 1) : null;
    return start && start < fallback ? start : fallback;
  }

  // One recommend() derives calendarIncomeSections' packet facts (the
  // pending/posted twin ids and the count of each transaction id) once per
  // packet, instead of once per hold-set computation. Reuse needs an
  // exported Forecast.recommend() in progress, the same packet object and transactions array,
  // the same row objects, and every field those facts read strictly equal,
  // row by row, to when they were derived. Any difference, or a row or field
  // that is not a plain value, derives them afresh. Nothing outlives the
  // outermost recommend(); outside one they are derived on every call.
  let incomeTxFactsDepth = 0;
  let incomeTxFactsMemo = null;
  const INCOME_TX_FACT_FIELDS = Object.freeze(['id', 'pendingPostedDuplicate', 'date', 'atlasAccountId',
    'account', 'amount', 'originalMerchant', 'displayedPayee', 'payee', 'pending', 'pendingTreatment']);
  function incomeTxFactValues(txs) {
    const values = [];
    for (const tx of txs) {
      values.push(tx);
      if (!tx) continue;
      if (typeof tx !== 'object') return null;
      for (const field of INCOME_TX_FACT_FIELDS) {
        const value = tx[field];
        if ((value !== null && typeof value === 'object') || typeof value === 'function') return null;
        values.push(value);
      }
    }
    return values;
  }
  function incomeTxFactValuesMatch(values, txs) {
    let k = 0;
    for (const tx of txs) {
      if (values[k++] !== tx) return false;
      if (!tx) continue;
      for (const field of INCOME_TX_FACT_FIELDS) {
        if (values[k++] !== tx[field]) return false;
      }
    }
    return k === values.length;
  }
  function incomeTxIdCounts(packet) {
    const idCounts = new Map();
    for (const tx of (packet && Array.isArray(packet.transactions) ? packet.transactions : [])) {
      if (tx && tx.id != null) idCounts.set(String(tx.id), (idCounts.get(String(tx.id)) || 0) + 1);
    }
    return idCounts;
  }
  // Ordinary server and Budget inputs are data. A custom callback or getter
  // can change even an identically referenced packet in the middle of a walk.
  // Check the caller's graph without invoking getters before reusing a ledger.
  function plainRecommendationInputs(plan, asOf, opts) {
    const pending = [plan, asOf, opts];
    const seen = new Set();
    while (pending.length) {
      const value = pending.pop();
      if (typeof value === 'function' || typeof value === 'symbol') return false;
      if (!value || typeof value !== 'object' || seen.has(value)) continue;
      const proto = Object.getPrototypeOf(value);
      if (proto !== null && proto !== Object.prototype && proto !== Array.prototype) return false;
      seen.add(value);
      for (const key of Reflect.ownKeys(value)) {
        const desc = Object.getOwnPropertyDescriptor(value, key);
        if (!desc || !Object.hasOwn(desc, 'value')) return false;
        pending.push(desc.value);
      }
    }
    return true;
  }
  let recommendationReads = null;
  function openRecommendationReads(plan, asOf, opts) {
    const packet = opts && Object.getOwnPropertyDescriptor(opts, 'currentPeriodActuals')?.value;
    if (!packet || typeof structuredClone !== 'function' || !plainRecommendationInputs(plan, asOf, opts)
        || !Array.isArray(packet.transactions)) return null;
    const classifications = new WeakMap();
    for (const tx of packet.transactions) {
      if (tx && typeof tx === 'object') classifications.set(tx, null);
    }
    return { plan, packet, classifications, ledger: {} };
  }
  // The exported recommend(): opens the scope above around one recommend()
  // call and drops it when the outermost call returns or throws.
  function recommendWithIncomeTxFacts(plan, asOf, opts) {
    const estimatedDisplay = opts?.retainedFigureTrust === 'estimated';
    if (estimatedDisplay) {
      opts = { ...opts };
      delete opts.retainedFigureTrust;
    }
    if (incomeTxFactsDepth === 0) incomeTxFactsMemo = new WeakMap();
    const outer = recommendationReads;
    incomeTxFactsDepth++;
    try {
      recommendationReads = openRecommendationReads(plan, asOf, opts);
      const result = publishReconMatchesSpent(publishBillHistory(publishBillPaidStates(publishStackSummary(recommend(plan, asOf, opts), plan, asOf, opts))));
      if (!estimatedDisplay) return publishUnconfirmedBillPayments(result, asOf, opts, budgetBillPostedLink);
      // These are inputs when the caller re-simulates with an override.
      const { simOptions, planOptions, ...published } = result;
      return { ...estimateRetainedFigures(published), simOptions, planOptions };
    } finally {
      recommendationReads = outer;
      incomeTxFactsDepth--;
      if (incomeTxFactsDepth === 0) incomeTxFactsMemo = null;
    }
  }

  // A retained income-hold picture carries the old numbers and at most
  // estimated display trust. Keep the dated evidence that qualifies those
  // numbers for display, including Savings stock and the pending-debit floor.
  function estimateRetainedFigures(node, seen = new WeakMap(), trustFields = false) {
    if (!node || typeof node !== 'object') return node;
    if (node.basis === 'observed-savings-stock' || node.basis === 'reported-savings-stock'
      || node.basis === PENDING_CASH_FLOOR_BASIS) return node;
    const array = Array.isArray(node), prototype = Object.getPrototypeOf(node);
    if (!array && prototype !== Object.prototype && prototype !== null) return node;
    if (seen.has(node)) return seen.get(node);
    const copy = array ? node.slice() : { ...node };
    if (prototype === null) Object.setPrototypeOf(copy, null);
    seen.set(node, copy);
    for (const [key, value] of Object.entries(copy)) {
      const tag = trustFields || /(?:trust|confidence)$/i.test(key);
      const evidence = key === 'evidenceTrust' || key === 'observedTrust' || key === 'backedTrust';
      copy[key] = tag && !evidence && (value === 'verified' || value === 'calculated' || value === 'confirmed')
        ? 'estimated' : estimateRetainedFigures(value, seen, tag);
    }
    return copy;
  }

  function calendarIncomeTxFacts(packet) {
    const txs = packet && Array.isArray(packet.transactions) ? packet.transactions : null;
    const memo = incomeTxFactsDepth > 0 && txs ? incomeTxFactsMemo : null;
    if (memo) {
      const entry = memo.get(packet);
      if (entry && entry.txs === txs && incomeTxFactValuesMatch(entry.values, txs)) return entry.facts;
      memo.delete(packet);
    }
    const values = memo ? incomeTxFactValues(txs) : null;
    const facts = { duplicateIds: pendingPostedDuplicateIdSet(packet), idCounts: incomeTxIdCounts(packet) };
    if (memo && values) memo.set(packet, { txs, values, facts });
    return facts;
  }

  function calendarIncomeSections(plan, asOf, windows, opts) {
    const span = coveringSpan(windows);
    if (!span) return {};
    const represented = representedKeySet(plan, opts, asOf);
    const notRelied = notReliedUponKeySet(plan, opts, asOf);
    const observed = representedActualMap(opts);
    applyOverlayChildBenefitRepresentation(plan, opts, represented, observed);
    const cashAsOf = cashSnapshotDate(plan, asOf);
    const settlementAsOf = settlementOpeningDate(plan, asOf);
    const events = expandEvents(plan, span.start, span.end,
      Object.assign({}, opts || {}, { keepRepresented: true }));
    const seen = new Set();
    const buckets = {};
    for (let i = 0; i < (windows || []).length; i++) {
      buckets[windows[i].id] = [];
    }
    const push = (window, row) => {
      if (!row || !window) return;
      const key = (row.id || row.label || '') + '@' + (row.date || '');
      if (seen.has(key)) return;
      seen.add(key);
      buckets[window.id].push(row);
    };
    for (const event of events || []) {
      if (!event || event.kind !== 'income' || !event.date) continue;
      if (event.date < span.start || event.date > span.end) continue;
      push(windowContainingDate(windows, event.date),
        calendarIncomeRowFromEvent(plan, event, asOf, represented, observed, settlementAsOf, notRelied, opts));
    }
    for (const stream of (plan && plan.income) || []) {
      if (!stream || !stream.firstDue || stream.frequency !== 'monthly' || stream.day == null
          || declaresOneOffSupersede(stream)) {
        continue;
      }
      // #723: an unusable override is unknown, never the stream's base amount.
      if (incomeOverrideState(opts, stream.id).invalid) continue;
      const dates = monthlyDates(stream.day, span.start, span.end, null);
      for (const date of dates) {
        if (date >= stream.firstDue || date >= settlementAsOf || date > asOf) continue;
        const window = windowContainingDate(windows, date);
        if (!window) continue;
        const amt = roundCent(Number(streamAmount(stream, opts)) || Number(stream.amount) || 0);
        if (!(amt > EPSILON)) continue;
        push(window, applyIncomeClass(plan, {
          id: stream.id,
          label: stream.label,
          kind: 'income',
          date,
          planned: amt,
          amount: amt,
          actual: null,
          remaining: 0,
          settlement: 'opening',
          status: 'received',
          glanceKind: 'in',
          movement: householdMovement(amt, 'in'),
          confidence: suppliedConfidence(stream.confidence),
          alreadyInCash: true,
        }, stream));
      }
    }
    const packet = currentPeriodActualsPacket(opts);
    // A duplicate credit identity cannot settle an expected receipt.
    const { duplicateIds, idCounts } = calendarIncomeTxFacts(packet);
    const linkedIds = representedIncomeTransactionIds(opts, plan);
    const actualCandidates = [], unassignedPayrollDates = new Set();
    // The same credits, also over one run-up before the span: an early salary
    // credit there is already in this span's opening cash.
    const runUpCandidates = [];
    const runUpReach = scheduledIncomeRunUpReach(plan);
    const runUpFrom = addDays(span.start, -runUpReach);
    const settlementCredits = [];
    const oneOffStreamIds = new Set(((plan && plan.income) || [])
      .filter(stream => stream && stream.id != null && stream.frequency === 'once')
      .map(stream => String(stream.id)));
    if (packet && Array.isArray(packet.transactions)) {
      for (const tx of packet.transactions) {
        if (!tx || !tx.date) continue;
        if (tx.date < runUpFrom || tx.date > span.end) continue;
        if (skipSplitParent(tx, packet)) continue;
        if (tx.id != null && duplicateIds.has(String(tx.id)) && tx.pending === true) continue;
        if (tx.id != null && linkedIds.has(String(tx.id))) continue;
        if (isGenuineOtherIncomeTransaction(tx, plan, opts)) {
          if (tx.date >= span.start) actualCandidates.push(tx);
          // An unassigned deposit is dated cash, never an early-pay leg.
          if (!savingsDate(tx.unassignedPayrollPrior)) runUpCandidates.push(tx);
          else {
            unassignedPayrollDates.add((tx.unassignedSalaryStream || 'payroll') + '@' + tx.unassignedPayrollPrior);
            if (savingsDate(tx.unassignedSalaryNext)) unassignedPayrollDates.add('amanda@' + tx.unassignedSalaryNext);
          }
        }
        else if (tx.date >= span.start && tx.id != null && tx.pending !== true && idCounts.get(String(tx.id)) === 1
            && isExpectedIncomeSettlementCredit(tx, plan, opts)) settlementCredits.push(tx);
      }
    }
    const expected = [];
    for (const windowId of Object.keys(buckets)) {
      for (const row of buckets[windowId] || []) {
        if (row && row.otherIncome === true
            && row.settlement !== 'represented'
            && row.status !== 'received'
            && row.notReliedUpon !== true) {
          expected.push({ windowId, row });
        }
      }
    }
    // C3 (lead ruling on #857): an expected one-off income is settled by
    // 1. an identity-rule link (provider-observe source payee, Atlas
    //    account, posting-date window) to exactly one transaction on
    //    representedActuals; else
    // 2. exactly one posted, unlinked Other Income receipt on the same date
    //    for the same amount to the cent, in the same window, that is not
    //    also exact for another expectation. A coincidental exact match can
    //    only under-count.
    // 3. Any other unlinked Other Income receipt in its window (different
    //    amount or date, pending, or several exact candidates) never
    //    settles it: the expectation stays listed at its planned amount but
    //    is not relied upon, and the receipt counts once as its own row.
    //    The expectation and an unlinked receipt are never both relied upon.
    // 4. With no unlinked receipt in its window it is relied upon as planned.
    const pairedTxIds = new Set();
    const qualifiedByKey = new Map();
    for (const row of (packet && Array.isArray(packet.representedActuals)
      ? packet.representedActuals : [])) {
      if (!row || !row.id || !row.date || row.transactionId == null) continue;
      const key = row.id + '@' + row.date;
      const list = qualifiedByKey.get(key) || [];
      list.push(String(row.transactionId));
      qualifiedByKey.set(key, list);
    }
    const packetTxs = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
    for (const item of expected) {
      const ids = qualifiedByKey.get(item.row.id + '@' + item.row.date) || [];
      if (ids.length !== 1 || pairedTxIds.has(ids[0])) continue;
      const matches = packetTxs.filter(tx => tx && tx.id != null && String(tx.id) === ids[0]
        && !skipSplitParent(tx, packet) && !(tx.isGroup === true && tx.isLedgerGroup === true));
      if (matches.length !== 1 || !(txInflowAmount(matches[0]) > EPSILON)) continue;
      pairedTxIds.add(ids[0]);
      attachObservedOtherIncome(item.row, matches[0], asOf, cashAsOf, 'identity-qualified-receipt');
    }
    const unlinked = () => actualCandidates.filter(tx => !savingsDate(tx.unassignedPayrollPrior)
      && !(tx.id != null && pairedTxIds.has(String(tx.id))));
    const open = expected.filter(item => item.row.reconciledFrom == null);
    // An invalid occurrence adjustment is not a planned amount; the
    // stream's own scheduled amount is the only one an exact match may use.
    const exactAmount = row => {
      if (!invalidAdjustedRows.has(row)) return Number(row.planned);
      const stream = ((plan && plan.income) || []).find(s => s && s.id === row.id);
      return stream ? Number(stream.amount) : NaN;
    };
    const exactFor = item => unlinked().filter(tx => tx.pending !== true && !(tx.isGroup === true && tx.isLedgerGroup === true)
      && tx.date === item.row.date
      && Math.abs(txInflowAmount(tx) - exactAmount(item.row)) < 0.005);
    const exactUse = new Map();
    for (const item of open) {
      for (const tx of exactFor(item)) {
        const id = String(tx.id);
        exactUse.set(id, (exactUse.get(id) || 0) + 1);
      }
    }
    for (const item of open) {
      const exact = exactFor(item);
      if (exact.length !== 1 || exact[0].id == null || exactUse.get(String(exact[0].id)) !== 1) continue;
      pairedTxIds.add(String(exact[0].id));
      attachObservedOtherIncome(item.row, exact[0], asOf, cashAsOf, 'unique-unmatched-same-date');
    }
    // An expected one-off still unreconciled may be discharged by a posted,
    // unflagged household-cash credit of exactly its amount in its window,
    // when that pairing is unique both ways. Unpaired settlement credits are
    // refunds: they are never published as income.
    for (let i = 0; i < (windows || []).length; i++) {
      const window = windows[i];
      const inWindow = tx => {
        const containing = windowContainingDate(windows, tx.date);
        return containing && containing.id === window.id;
      };
      // Only a planned one-off (a 'once' stream) may be settled this way; a
      // recurring stream needs its own receipt identity.
      const expLeft = expected.filter(item => item.windowId === window.id
        && item.row.reconciledFrom == null && item.row.settlement !== 'represented'
        && oneOffStreamIds.has(String(item.row.id)));
      const credits = settlementCredits.filter(tx => inWindow(tx));
      const cents = v => Math.round(Number(v) * 100);
      for (const item of expLeft) {
        const amount = cents(item.row.amount);
        if (!Number.isSafeInteger(amount) || !(amount > 0)) continue;
        const hits = credits.filter(tx => !pairedTxIds.has(String(tx.id))
          && cents(txInflowAmount(tx)) === amount);
        const rivals = expLeft.filter(other => cents(other.row.amount) === amount);
        if (hits.length !== 1 || rivals.length !== 1) continue;
        pairedTxIds.add(String(hits[0].id));
        attachObservedOtherIncome(item.row, hits[0], asOf, cashAsOf, 'unique-exact-amount-credit');
      }
    }
    // C3 rule 3 runs last, after every settlement path (identity link,
    // exact same-date receipt, unique exact-amount settlement credit), so a
    // hold never sticks to an expectation that one of them settled.
    for (const item of open) {
      if (item.row.reconciledFrom != null) continue;
      const inWindow = unlinked().some(tx => {
        const containing = windowContainingDate(windows, tx.date);
        return containing && containing.id === item.windowId;
      });
      if (!inWindow) continue;
      Object.assign(item.row, {
        actual: null,
        remaining: 0,
        settlement: 'not-relied-upon',
        status: 'unresolved',
        alreadyInCash: false,
        notReliedUpon: true,
        notReliedUponReason: 'unlinked-receipt-in-window',
        toConfirm: true,
      });
    }
    // Finish-line audit finding 1 (#821): a paycheque is counted once. An
    // unlinked income-category credit within SCHEDULED_INCOME_HOLD_DAYS of a
    // scheduled (non-Other) income occurrence that no identity has proven may
    // be that paycheque: paid early or late, into the other account, in two
    // legs, or under bank text no rule matches, when those credits together
    // reach SCHEDULED_INCOME_HOLD_SHARE of its plan. The scheduled occurrence
    // stays relied upon at its planned amount; the credit is listed To
    // confirm and adds nothing, so the two are never both counted and Balance
    // After Deductions is never a paycheque high. An occurrence an identity
    // has proven (its receipt is linked) holds nothing.
    // Proof is read the way each settlement path reads it, in every role: a
    // represented occurrence; the current cycle's posted identity receipt;
    // and, for an occurrence in a completed (lookback) window, the same
    // one-to-one receipt qualification that window's income rows use
    // (qualifyHistoricalScheduledIncome). No second proof rule.
    const scheduledIncomeProven = event => {
      // A receipt the packet links to the occurrence (representedActuals) is
      // its proof too: a received payday never claims another credit.
      if (represented.has(event.id + '@' + event.date) || observed.has(event.id + '@' + event.date)
          || postedIdentityIncomeReceipt(plan, event, asOf, opts)) return true;
      const window = windowContainingDate(windows, event.date);
      if (!window || window.role !== 'lookback') return false;
      const probe = { id: event.id, date: event.date, actual: null, incomeClass: incomeClassForEvent(plan, event) };
      const [qualified] = qualifyHistoricalScheduledIncome([probe], window, opts);
      return !!(qualified && qualified.historicalReceipt === 'identity-matched');
    };
    // id@date of a held occurrence -> its held credits' dates and amounts.
    const scheduledIncomeHeldLegs = new Map();
    const scheduledIncomeHeldIds = (() => {
      const held = new Set();
      // An occurrence up to one run-up after the span can claim a credit in it.
      const from = runUpFrom;
      const to = addDays(span.end, runUpReach);
      if (!from || !to) return held;
      const credits = runUpCandidates.filter(tx => tx && tx.id != null && tx.date
        && !pairedTxIds.has(String(tx.id)) && txInflowAmount(tx) > EPSILON);
      if (!credits.length && typeof opts?.incomeOccurrenceAdjust !== 'function') return held;
      // Each unproven salary occurrence's window: its run-up (the day after
      // the income's previous occurrence) to 3 days after its date.
      const windowsOf = [];
      for (const event of expandEvents(plan, from, to, Object.assign({}, opts || {}, { keepRepresented: true })) || []) {
        if (!event || event.kind !== 'income' || !event.id || !event.date) continue;
        const planned = Number(event.amount);
        if (!(planned > EPSILON) || incomeClassForEvent(plan, event) === 'other') continue;
        if (scheduledIncomeProven(event)) continue;
        windowsOf.push({ event, planned, start: scheduledIncomeRunUpStart(plan, event),
          end: addDays(event.date, SCHEDULED_INCOME_HOLD_DAYS), credits: [] });
      }
      // Two incomes never take each other's credits: a credit belongs to the
      // one occurrence whose date is nearest it (ties: the earlier date, then
      // the income id), among the windows that contain it.
      const containing = tx => windowsOf.filter(w => tx.date >= w.start && tx.date <= w.end)
        .sort((x, y) => Math.abs(diffDays(x.event.date, tx.date)) - Math.abs(diffDays(y.event.date, tx.date))
          || x.event.date.localeCompare(y.event.date) || String(x.event.id).localeCompare(String(y.event.id)));
      for (const tx of credits) {
        const owner = containing(tx)[0];
        if (owner) owner.credits.push(tx);
      }
      for (const w of windowsOf) {
        // Only credits that together could be this paycheque (whole, or in
        // legs) are held; a small gift or rebate near payday is not it and
        // stays ordinary Other income.
        const total = w.credits.reduce((sum, tx) => sum + txInflowAmount(tx), 0);
        if (total >= w.planned * SCHEDULED_INCOME_HOLD_SHARE - EPSILON) {
          for (const tx of w.credits) held.add(String(tx.id));
        }
      }
      // The close's legs: each held credit counts against its owner up to the
      // owner's planned amount; any excess counts against the next nearest
      // unproven occurrence whose run-up contains it, so a credit larger than
      // the nearer paycheque never leaves its excess counted again.
      const room = new Map(windowsOf.map(w => [w, w.planned]));
      const legsOf = new Map();
      for (const tx of credits.filter(c => held.has(String(c.id)))
        .sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)))) {
        let left = txInflowAmount(tx);
        for (const w of containing(tx)) {
          if (!(left > EPSILON)) break;
          const take = Math.min(left, room.get(w));
          if (!(take > EPSILON)) continue;
          room.set(w, room.get(w) - take);
          left -= take;
          if (!legsOf.has(w)) legsOf.set(w, []);
          legsOf.get(w).push({ date: tx.date, amount: roundCent(take),
            pending: tx.pending === true ? true : tx.pending === false ? false : null,
            account: earlyReceiptLegAccount(tx) });
        }
      }
      for (const [w, legs] of legsOf) scheduledIncomeHeldLegs.set(w.event.id + '@' + w.event.date, legs);
      return held;
    })();
    for (const tx of actualCandidates) {
      if (tx.id != null && pairedTxIds.has(String(tx.id))) continue;
      const inflow = txInflowAmount(tx);
      if (!(inflow > EPSILON)) continue;
      const pending = tx.pending === true;
      const received = !pending && !!(tx.date && cashAsOf && tx.date <= cashAsOf);
      const payee = reconIdentityField(tx.displayedPayee)
        || reconIdentityField(tx.originalMerchant)
        || reconIdentityField(tx.payee)
        || 'Other income';
      if (tx.id != null && scheduledIncomeHeldIds.has(String(tx.id))) {
        push(windowContainingDate(windows, tx.date), applyIncomeClass(plan, {
          id: 'other-income:' + (tx.id || tx.date),
          label: payee,
          kind: 'income',
          date: tx.date,
          planned: 0,
          amount: inflow,
          actual: null,
          remaining: 0,
          settlement: 'not-relied-upon',
          status: 'unresolved',
          glanceKind: 'in',
          movement: householdMovement(inflow, 'in'),
          confidence: 'estimated',
          alreadyInCash: false,
          notReliedUpon: true,
          notReliedUponReason: 'possible-scheduled-income-receipt',
          toConfirm: true,
          otherIncome: true,
          incomeClass: 'other',
          recon: [reconTxFrom(tx, {
            kind: 'income', reason: 'other-income', includeReason: 'other-income',
          })],
        }, { otherIncome: true, incomeClass: 'other' }));
        continue;
      }
      push(windowContainingDate(windows, tx.date), applyIncomeClass(plan, {
        id: 'other-income:' + (tx.id || tx.date),
        label: payee,
        kind: 'income',
        date: tx.date,
        planned: 0,
        amount: inflow,
        actual: inflow,
        remaining: received ? 0 : inflow,
        settlement: pending ? paydaySettlementState(tx.date, asOf) : 'represented',
        status: received ? 'received' : 'arriving',
        glanceKind: 'in',
        movement: householdMovement(inflow, 'in'),
        confidence: pending ? 'estimated' : 'confirmed',
        alreadyInCash: received,
        otherIncome: true,
        incomeClass: 'other',
        recon: [reconTxFrom(tx, {
          kind: 'income', reason: 'other-income', includeReason: 'other-income',
        })],
      }, { otherIncome: true, incomeClass: 'other' }));
    }
    // ATLAS-026 provenance resolution: independent reconciliation has
    // now been considered for every marked row. In non-lookback windows,
    // a marked row with a genuine attached actual publishes from that
    // actual (the actual replaces the coerced figures); a marked row
    // still unresolved takes the incumbent unknown-amount row shape
    // (figures null, identity preserved) and stays marked so the
    // waterfall detector denies it coverage. Sealed lookback windows keep
    // incumbent row figures (historical sealing substitutes the actual),
    // but #723 gap (5) runs the detector there too, so a lookback row
    // with an independently reconciled actual is discharged here as well;
    // a lookback row still unresolved stays marked and withholds.
    const roleByWindowId = new Map();
    for (const w of windows || []) if (w && w.id) roleByWindowId.set(w.id, w.role || null);
    for (const windowId of Object.keys(buckets)) {
      const sealed = roleByWindowId.get(windowId) === 'lookback';
      for (const row of buckets[windowId] || []) {
        if (!row || !invalidAdjustedRows.has(row)) continue;
        if (sealed) {
          if (typeof row.actual === 'number' && Number.isFinite(row.actual)) {
            invalidAdjustedRows.delete(row);
          }
          continue;
        }
        if (typeof row.actual === 'number' && Number.isFinite(row.actual)) {
          row.amount = roundCent(row.actual);
          row.planned = roundCent(row.actual);
          row.movement = householdMovement(row.actual, 'in');
          invalidAdjustedRows.delete(row);
        } else {
          row.planned = null;
          row.amount = null;
          row.remaining = null;
          row.movement = null;
        }
      }
    }
    const sortRows = rows => rows.sort((a, b) =>
      String(a.date || '').localeCompare(String(b.date || ''))
      || String(a.label || '').localeCompare(String(b.label || '')));
    const out = {};
    for (let i = 0; i < (windows || []).length; i++) {
      const id = windows[i].id;
      out[id] = sortRows(buckets[id] || []);
      // A held early credit is this occurrence's cash. The close reads its
      // legs (earlyReceiptInOpening) so a leg already inside the opening is
      // not added again.
      for (const row of out[id]) {
        // Exclude the unproved assumption beside the posted amount.
        if (row && (unassignedPayrollDates.has(row.id + '@' + row.date) || unassignedPayrollDates.has(row.incomeClass + '@' + row.date))
            && row.actual == null && row.status !== 'received') {
          Object.assign(row, { status: 'unresolved', settlement: 'not-relied-upon', alreadyInCash: false,
            depositStatus: 'to-confirm',
            remaining: 0, notReliedUpon: true, notReliedUponReason: 'unassigned-posted-payroll-receipt', toConfirm: true });
        }
        const legs = row && row.id && scheduledIncomeHeldLegs.get(row.id + '@' + row.date);
        if (legs) row.earlyReceiptLegs = legs;
      }
    }
    return out;
  }

  function calendarPeriodRole(asOfHalf, half) {
    if (!asOfHalf) return 'future';
    if (half < asOfHalf) return 'lookback';
    if (half === asOfHalf) return 'active';
    return 'future';
  }

  // OD-018 / #1879: a missing group has an unknown target. A group the ledger never set
  // keeps the Atlas plan target (the owner's target); with no plan target, it is unknown.
  // A prior set monthly budget carries as estimated. The containing ledger period supplies
  // the dated target. Ordinary payday rows convert monthly to a 14-day share, while
  // first- or alternate-payday rows apply the full amount on their scheduled payday.
  const LUNCH_MONEY_BUDGET_CARRIED = 'lunch-money-budget-carried-forward';
  function lunchMoneyTargetFields(cat, budgeted) {
    const amount = roundCent(Number(budgeted));
    if (cat && cat.plannedPayday != null) {
      return { plannedWeekly: null, plannedMonthly: null,
        plannedPayday: isFirstSeaspanOfMonthCadence(cat) || isEveryOtherSeaspanCadence(cat)
          ? amount : roundCent(amount * 14 / CALENDAR_MONTH_DAYS) };
    }
    return { plannedWeekly: null, plannedPayday: null, plannedMonthly: amount };
  }
  function lunchMoneyTargetSeries(cat, entry) {
    if (!entry || entry.status !== 'read' || !Array.isArray(entry.periods)) return null;
    const periods = entry.periods
      .filter(p => p && financialDate(p.start) && financialDate(p.end) && p.end >= p.start)
      .slice().sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    const series = [];
    let lastSet = null;
    let allUnset = periods.length > 0 && periods.length === entry.periods.length;
    for (const p of periods) {
      const set = typeof p.budgeted === 'number' && Number.isFinite(p.budgeted) && p.budgeted >= 0;
      if (p.budgeted !== null) allUnset = false;
      if (set) lastSet = p.budgeted;
      if (lastSet == null) continue;
      series.push(Object.assign({ from: p.start, through: p.end, carried: !set },
        lunchMoneyTargetFields(cat, lastSet)));
    }
    if (!series.length) return allUnset ? [] : null;
    const last = series[series.length - 1];
    series.push(Object.assign({ from: addDays(last.through, 1), through: null, carried: true },
      lunchMoneyTargetFields(cat, lastSet)));
    return series;
  }
  function lunchMoneyTargetAt(cat, date) {
    const day = financialDate(date);
    if (!cat || !day || !Array.isArray(cat.lunchMoneyTargets)) return null;
    return cat.lunchMoneyTargets.find(t => day >= t.from && (t.through == null || day <= t.through)) || null;
  }
  // The plan with each resolved row's Lunch Money targets attached. The row's
  // top-level target fields read the period containing asOf, so an undated
  // reader sees today's budget; dated readers go through
  // ownerTargetCategoryAt. Returns the plan unchanged when there is nothing to
  // apply. Never mutates its input.
  function withLunchMoneyBudgets(plan, block, asOf) {
    if (!plan || !plan.budget || !Array.isArray(plan.budget.categories)) return plan;
    if (!block || block.status !== 'read' || block.granularity !== 'month' || block.quantity !== 1
      || !block.byRow || typeof block.byRow !== 'object') return plan;
    let changed = false;
    const categories = plan.budget.categories.map(cat => {
      if (!cat || typeof cat.id !== 'string' || !Object.hasOwn(block.byRow, cat.id)) return cat;
      if (planCategoryTargetInvalid(cat)) return cat;
      const entry = block.byRow[cat.id];
      const series = lunchMoneyTargetSeries(cat, entry);
      if (series?.length === 0 && (cat.plannedWeekly != null || cat.plannedPayday != null || cat.plannedMonthly != null)) return cat;
      if (entry?.reason === 'group-id-missing' || series?.length === 0) {
        changed = true;
        return { ...cat, plannedMonthly: null, plannedWeekly: null, plannedPayday: null,
          ledgerTargetUnavailable: true };
      }
      if (!series) return cat;
      changed = true;
      const planTarget = Object.assign({}, cat);
      const out = Object.assign({}, cat, { lunchMoneyTargets: series, lunchMoneyPlanTarget: planTarget });
      const today = lunchMoneyTargetAt(out, asOf);
      if (today) Object.assign(out, { plannedWeekly: today.plannedWeekly, plannedPayday: today.plannedPayday,
        plannedMonthly: today.plannedMonthly });
      return out;
    });
    if (!changed) return plan;
    return Object.assign({}, plan, { budget: Object.assign({}, plan.budget, { categories }) });
  }
  // True when the target in effect for cat on date is a Lunch Money budget
  // carried forward from an earlier period (estimated, with a reason).
  function lunchMoneyTargetCarried(cat, date) {
    const hit = lunchMoneyTargetAt(cat, date);
    return !!(hit && hit.carried);
  }

  // A dated restatement is not retroactive. Keep the retired policy bounded
  // and select it before reading any cadence/monthly/payday target. Without
  // a valid date the new target cannot be asserted.
  // A Lunch Money target for the date wins (above); before the first set
  // budget the row's own plan target and its dated history apply as before.
  function ownerTargetCategoryAt(cat, date) {
    if (cat && Array.isArray(cat.lunchMoneyTargets)) {
      const hit = lunchMoneyTargetAt(cat, date);
      if (hit) return Object.assign({}, cat, { plannedWeekly: hit.plannedWeekly,
        plannedPayday: hit.plannedPayday, plannedMonthly: hit.plannedMonthly });
      return ownerTargetCategoryAt(cat.lunchMoneyPlanTarget, date);
    }
    if (!cat || !cat.targetEffectiveFrom) return cat;
    if (!financialDate(cat.targetEffectiveFrom)) return Object.assign({}, cat,
      { plannedWeekly: null, plannedPayday: null, plannedMonthly: null });
    const day = financialDate(date);
    if (day && day >= cat.targetEffectiveFrom) return cat;
    const prior = (cat.targetHistory || []).find(row => row
      && row.effectiveThrough < cat.targetEffectiveFrom
      && (!day || day <= row.effectiveThrough)
      && (!row.effectiveFrom || !day || day >= row.effectiveFrom));
    return Object.assign({}, cat, { plannedWeekly: null, plannedPayday: null,
      plannedMonthly: null }, prior || {});
  }

  // Monthly-view counterpart of #962 C4. A declared Other payday target is
  // applied only from its targetEffectiveFrom; without a real date it can be
  // neither applied (as if always in effect) nor ruled out, so the monthly
  // Budget reads it as unknown. No date is assumed. A declared target that is
  // not a real amount ('tbd') is unknown too, never $0. Other categories,
  // and an Other category with no plannedPayday, are untouched: an undated
  // target there is an always-in-effect target, as before.
  function monthlyOtherTargetWithheldReason(cat, date) {
    if (!cat || typeof cat !== 'object' || cat.id !== OTHER_SPEND_ID
      || cat.plannedPayday == null) return null;
    if (!savingsDate(cat.targetEffectiveFrom)) return 'target-undated';
    const inEffect = ownerTargetCategoryAt(cat, date);
    return PLAN_TARGET_FIELDS.some(field => inEffect[field] != null
      && !declaredPlanAmountOk(inEffect[field])) ? 'target-invalid' : null;
  }

  function budgetTargetWithheldState(withheldReason) {
    return { status: 'unavailable', source: 'Forecast.budgetBreakdown', withheldReason,
      reason: withheldReason === 'target-undated'
        ? 'The Other spending target has no valid effective date, so the totals and plan verdicts that depend on it are unknown.'
        : withheldReason === 'ledger-budget-unavailable'
          ? 'An essential household budget target is unavailable from Lunch Money, so the totals and plan verdicts that depend on it are unknown.'
          : 'A household budget target is not a valid amount, so the totals and plan verdicts that depend on it are unknown.' };
  }

  function ownerTargetMonthly(cat, date) {
    cat = ownerTargetCategoryAt(cat, date);
    if (!cat) return null;
    if (cat.plannedWeekly != null) {
      return roundCent(Number(cat.plannedWeekly) * CALENDAR_MONTH_DAYS / 7);
    }
    // An explicit calendar-month owner target wins the month surface when a
    // payday hold is also declared. Payday-only categories (plannedMonthly
    // null, including groceries after the 2026-09-22 payday restatement)
    // annualize plannedPayday. first-seaspan-of-month and every-other-seaspan
    // stay $N per calendar month. Do not store a second derived monthly figure
    // beside plannedPayday.
    if (cat.plannedMonthly != null && cat.plannedPayday != null) {
      return roundCent(Number(cat.plannedMonthly) || 0);
    }
    if (cat.plannedPayday != null) {
      // Once-per-month payday assignment is $N per calendar month, not
      // $N annualized over 26 Seaspan cycles. every-other-seaspan is the
      // same monthly equivalent: one $N hold about once a month, not a
      // 14-day smear that would print $50 on an OFF cycle.
      if (isFirstSeaspanOfMonthCadence(cat) || isEveryOtherSeaspanCadence(cat)) {
        return roundCent(Number(cat.plannedPayday) || 0);
      }
      return roundCent(Number(cat.plannedPayday) * CALENDAR_MONTH_DAYS / 14);
    }
    if (cat.plannedMonthly != null) return roundCent(Number(cat.plannedMonthly) || 0);
    return null;
  }

  // 14-day Seaspan-cycle planned amount from the declared cadence. Monthly
  // targets use the same calendar month as ownerTargetMonthly
  // (365.25/12), not monthly/2. Halving would make $300/month × 26 =
  // $3,900/year instead of $3,600. first-seaspan-of-month uses the
  // cycle start against Forecast's Seaspan payday schedule: $N on the
  // earliest start in that YYYY-MM, else $0. every-other-seaspan holds
  // $N on the ON start and omits the row on OFF starts so Budget does
  // not print a this-cycle hold. Missing cycle identity fails closed
  // rather than inventing a second copy.
  function paydayCyclePlanned(cat, cycleStart, plan) {
    cat = ownerTargetCategoryAt(cat, cycleStart);
    if (!cat) return null;
    if (cat.plannedWeekly != null) return roundCent(Number(cat.plannedWeekly) * 2);
    if (cat.plannedPayday != null) {
      const payday = roundCent(Number(cat.plannedPayday) || 0);
      if (isFirstSeaspanOfMonthCadence(cat)) {
        if (!cycleStart || !plan) return 0;
        return isFirstSeaspanPaydayOfCalendarMonth(plan, cycleStart) ? payday : 0;
      }
      if (isEveryOtherSeaspanCadence(cat)) {
        if (!cycleStart || !plan) return null;
        return isEveryOtherSeaspanOnPayday(plan, cycleStart, cat) ? payday : null;
      }
      return payday;
    }
    if (cat.plannedMonthly != null) {
      const monthly = Number(cat.plannedMonthly) || 0;
      // An explicit $0 monthly owner target is a planning baseline of
      // zero — historical actuals do not re-enter required essentials.
      // It is not a payday-cycle hold, so the payday sheet omits the
      // row rather than printing $0.
      if (monthly === 0) return null;
      return roundCent(monthly * 14 / CALENDAR_MONTH_DAYS);
    }
    return null;
  }

  // Essential cash reserve for every-other-seaspan must use the same
  // discrete paydayCyclePlanned amount as Household Budget. The
  // master-plan monthly equivalent stays on ownerTargetMonthly;
  // smearing that equivalent across remaining days would protect cash
  // on an owner-declared OFF cycle. Null means the caller keeps the
  // incumbent monthly remaining-days scale.
  function essentialCadencePeriodPlanned(plan, cat, cycleStart) {
    if (!isEveryOtherSeaspanCadence(cat)) return null;
    const planned = paydayCyclePlanned(cat, cycleStart, plan);
    return planned == null ? 0 : roundCent(planned);
  }

  // Authoritative payday-cycle essential hold: cadence first (pets ON/OFF),
  // then paydayCyclePlanned when the category declares plannedPayday
  // (a declared plannedPayday), else remaining-days smear of the monthly equivalent.
  // plannedWeekly / plannedMonthly-only keep the smear so incomplete-coverage
  // remaining-days and monthly-only fixtures are not rewritten.
  function essentialPeriodPlanned(plan, cat, monthly, cycleStart, periodScale, dated) {
    // A monthly Lunch Money target uses the budget whose period contains the
    // cycle start (C3), the same target the Budget period prints; the
    // caller's monthly is read at as-of and can be the next month's budget.
    // It is netted of the category's dated items exactly as budgetBreakdown
    // nets an owner target (max(0, target - dated); an owner target reserves
    // no current-regime cash), so a dated bill held as an obligation is never
    // held again here.
    const lunchMoneyTarget = lunchMoneyTargetAt(cat, cycleStart);
    cat = ownerTargetCategoryAt(cat, cycleStart);
    const cadencePlanned = essentialCadencePeriodPlanned(plan, cat, cycleStart);
    if (cadencePlanned != null) return cadencePlanned;
    if (cat && cat.plannedPayday != null) {
      const cyclePlanned = paydayCyclePlanned(cat, cycleStart, plan);
      if (cyclePlanned != null) return roundCent(cyclePlanned);
    }
    const base = lunchMoneyTarget && lunchMoneyTarget.plannedMonthly != null
      ? Math.max(0, Number(lunchMoneyTarget.plannedMonthly) - (Number(dated) || 0)) : monthly;
    return roundCent((Number(base) || 0) * periodScale);
  }

  function essentialPeriodUsesCyclePlanned(plan, cat, cycleStart) {
    // A monthly Lunch Money target is cycle-planned: its amount is the budget
    // whose period contains the cycle start, not the as-of month's.
    const lunchMoneyTarget = lunchMoneyTargetAt(cat, cycleStart);
    if (lunchMoneyTarget && lunchMoneyTarget.plannedMonthly != null) return true;
    cat = ownerTargetCategoryAt(cat, cycleStart);
    if (essentialCadencePeriodPlanned(plan, cat, cycleStart) != null) return true;
    if (!(cat && cat.plannedPayday != null)) return false;
    return paydayCyclePlanned(cat, cycleStart, plan) != null;
  }

  function calendarHalfThrough(asOf, end) {
    if (end && asOf) return asOf < end ? asOf : end;
    return end || asOf || null;
  }

  function evidenceBlob(value) {
    if (value == null) return '';
    if (Array.isArray(value)) {
      return value.map(item => {
        if (item == null) return '';
        if (typeof item === 'string' || typeof item === 'number') return String(item);
        return String(item.name || item.label || item.id || '');
      }).join(' ');
    }
    if (typeof value === 'object') {
      return String(value.name || value.label || value.id || '');
    }
    return String(value);
  }

  function personalAccountText(tx) {
    if (!tx) return '';
    return [
      tx.atlasAccountId, tx.accountId, tx.account,
      tx.accountLabel, tx.accountName, tx.payerLabel,
    ].map(evidenceBlob).join(' ');
  }

  function isTennisIncomeAccount(text) {
    return /amanda-debt-payments|tennis\s*income/i.test(text || '');
  }

  function isWeeklySpendingAccount(text) {
    return /chequing-b|weekly\s*spending/i.test(text || '');
  }

  // Map a personal/shopping tx to Dale or Amanda only with account, payee,
  // note, or tag evidence, the Dale 2026-09-02 Cursor merchant identity,
  // or the Dale 2026-09-03 Amazon + travelvisa standing owner rule.
  // Dedicated Lunch Money categories named Dale / Amanda are classified
  // before this helper. Chequing B / WEEKLY SPENDING is not Dale.
  // TENNIS INCOME / amanda-debt-payments is not guilt-free spending.
  // Merchant + card is not owner evidence except those exact standing
  // rules. No evidence, or both names, fails closed to unassigned.
  // Cursor is never Amanda unless the current Lunch Money category is
  // Amanda. Amazon on MBNA or another card is not Amanda.
  function personalSpendOwner(tx) {
    if (!tx) return null;
    if (isDaleGuiltFreeMerchant(tx)) return 'dale';
    if (isAmandaAmazonTravelVisa(tx)) return 'amanda';
    if (tx.personalOwner === 'dale' || tx.personalOwner === 'amanda'
      || tx.personalOwner === 'excluded') {
      return tx.personalOwner;
    }
    const accountText = personalAccountText(tx);
    if (isTennisIncomeAccount(accountText)) return 'excluded';
    const accountEvidence = isWeeklySpendingAccount(accountText) ? '' : accountText;
    const blob = [
      accountEvidence,
      evidenceBlob(tx.displayedPayee),
      evidenceBlob(tx.originalMerchant),
      evidenceBlob(tx.payee),
      evidenceBlob(tx.note),
      evidenceBlob(tx.notes),
      evidenceBlob(tx.tags),
      evidenceBlob(tx.tag),
    ].join(' ');
    const dale = /\bdale\b/i.test(blob);
    const amanda = /\bamanda\b/i.test(blob);
    if (dale && amanda) return null;
    if (dale) return 'dale';
    if (amanda) return 'amanda';
    return null;
  }

  // Classify merchant-sensitive facts before publication. The served packet
  // still carries these flags instead of raw payee, notes, or tags. Sanitized
  // displayedPayee / originalMerchant may also travel as household-facing
  // merchant identity; they do not reclassify spend.
  function derivedCardFlags(tx) {
    const tdCardPaymentIdentity = isTdCardPaymentIdentity(tx);
    return {
      cardPaymentIdentity: isCanadianTireMastercardPayment(tx) || tdCardPaymentIdentity,
      tdCardPaymentIdentity,
      cardFinanceChargeIdentity: isRevolvingCardAccount(tx) && revolvingCardFinanceChargeEvidence(tx),
    };
  }

  function derivedTransactionFlags(tx, plan) {
    const empty = {
      dogFood: false,
      dogFoodLunchMoneyLink: false,
      convenienceStore: false,
      canadianTire: false,
      groceryUncertain: false,
      groceryMixed: false,
      merchantKnown: false,
      fuelEvidence: false,
      confirmedGrocery: false,
      confirmedFuel: false,
      daleGuiltFreeMerchant: false,
      amazonMerchant: false,
      cardPaymentIdentity: false,
      tdCardPaymentIdentity: false,
      tdCardPaymentCredit: false,
      tdRewardsRedemptionCredit: false,
      cardPaymentNoteDestination: null,
      cardFinanceChargeIdentity: false,
      helocFinanceChargeIdentity: false,
      internalTransferIdentity: false,
      externalCashDeposit: false,
      cashWithdrawalIdentity: false,
      tfrReference: null,
      tfrDirection: null,
      personalOwner: null,
    };
    if (!tx) return empty;
    const daleGuiltFreeMerchant = isDaleGuiltFreeMerchant(tx);
    const amazonMerchant = isAmazonMerchant(tx);
    const confirmedGrocery = isConfirmedGroceryMerchant(tx);
    const amandaAmazonTravelVisa = amazonMerchant && isTravelVisaAccount(tx);
    const parsedTfr = parseTdInternalTransferIdentity(tx);
    const bankTfr = bankTdTransferDescriptor(tx.original_name ?? tx.originalName);
    const internalTransferIdentity = isInternalTransferIdentity(tx);
    const card = derivedCardFlags(tx);
    const paymentNote = cardPaymentNoteEvidence(tx);
    const cashWithdrawalIdentity = isCashWithdrawalIdentity(tx);
    const externalCashDeposit = isExternalCashDepositIdentity(tx);
    const dogFoodLunchMoneyLink = isLunchMoneyLinkedDogFood(tx, plan);
    return {
      dogFood: dogFoodLunchMoneyLink || isDogFoodMerchant(tx),
      dogFoodLunchMoneyLink,
      convenienceStore: isConvenienceStoreMerchant(tx),
      canadianTire: isCanadianTireMerchant(tx),
      groceryUncertain: !confirmedGrocery && isUncertainGroceryMerchant(tx),
      groceryMixed: hasGroceryMixedEvidence(tx),
      merchantKnown: txHasMerchantIdentity(tx),
      fuelEvidence: hasExplicitFuelEvidence(tx),
      confirmedGrocery,
      confirmedFuel: isConfirmedFuelMerchant(tx),
      daleGuiltFreeMerchant,
      amazonMerchant,
      cardPaymentIdentity: card.cardPaymentIdentity,
      tdCardPaymentIdentity: card.tdCardPaymentIdentity,
      tdCardPaymentCredit: isTdCardPaymentCredit(tx),
      tdRewardsRedemptionCredit: isTdRewardsRedemptionCredit(tx),
      cardPaymentNoteDestination: paymentNote?.destination ?? null,
      ...(PAYING_SIDE_NOTE_IDS.has(paymentNote?.destination) && typeof paymentNote.byAmount === 'boolean'
        ? { cardPaymentNoteByAmount: paymentNote.byAmount } : {}),
      cardFinanceChargeIdentity: card.cardFinanceChargeIdentity,
      helocFinanceChargeIdentity: isHelocFinanceCharge(tx),
      internalTransferIdentity,
      externalCashDeposit,
      cashWithdrawalIdentity,
      tfrReference: parsedTfr ? parsedTfr.tfrReference : null,
      tfrDirection: parsedTfr ? parsedTfr.tfrDirection : null,
      ...(bankTfr?.[2].toUpperCase() === 'FR' && parsedTfr?.tfrDirection === 'FR'
        && bankTfr[1].toUpperCase() === parsedTfr.tfrReference ? { bankTfrReceipt: true } : {}),
      personalOwner: daleGuiltFreeMerchant ? 'dale'
        : (amandaAmazonTravelVisa ? 'amanda' : personalSpendOwner(tx)),
    };
  }

  classifyCurrentPeriodTransaction.ownerConfirmedFuel = isOwnerConfirmedFuelTransaction;
  classifyCurrentPeriodTransaction.ownerConfirmedSpotify = isOwnerConfirmedSpotifyTransaction;
  classifyCurrentPeriodTransaction.ownerConfirmedNoble = isOwnerConfirmedNobleOccurrence;
  classifyCurrentPeriodTransaction.derivedFlags = (tx, plan) =>
    withMerchantKeyMemo(derivedTransactionFlags, tx, plan);
  classifyCurrentPeriodTransaction.derivedCardFlags = derivedCardFlags;
  classifyCurrentPeriodTransaction.spendDuplicateKey = spendDuplicateKey;
  // #965: the classifier's own near-due hold test, read by the bill detail.
  classifyCurrentPeriodTransaction.nearDueBillCandidateHeld = nearDueBillCandidateHeld;
  classifyCurrentPeriodTransaction.cancelledServiceForTransaction = cancelledServiceForTransaction;
  // #962 C1: the classifier's own category-refund test (G3a), read by the observer to keep a bank
  // description on category refunds only.
  classifyCurrentPeriodTransaction.identifiedCategoryRefund = identifiedCategoryRefund;
  // The observer keeps a refund's bank description only where it prints: a ledger-linked category refund.
  classifyCurrentPeriodTransaction.linkedCategoryRefund = linkedCategoryRefund;
  classifyCurrentPeriodTransaction.householdBudgetSupportingSpendEligible =
    householdBudgetSupportingSpendEligible;
  classifyCurrentPeriodTransaction.skipSplitParent = skipSplitParent;

  function reconIdentityField(value) {
    if (typeof value === 'number' && isFinite(value)) value = String(value);
    if (typeof value !== 'string') return null;
    const text = value.trim();
    return text || null;
  }

  function reconTxFrom(tx, cls, extra) {
    const displayIdentity = {
      displayedPayee: reconIdentityField(tx.displayedPayee),
      originalMerchant: reconIdentityField(tx.originalMerchant),
      // Display-only. Bounded server-side (displayedItemNote); no math or
      // classification reads it.
      ...(typeof tx.displayedNote === 'string' && tx.displayedNote.trim()
        ? { displayedNote: tx.displayedNote.trim() } : {}),
      // Display-only (#962 C1): a refund's bank description. The observer keeps it on refunds only and the
      // sanitizer allows it only on a credit; no math or classification reads it.
      ...(Number(tx.amount) < 0 && typeof tx.bankDescription === 'string' && tx.bankDescription.trim()
        ? { bankDescription: tx.bankDescription.trim() } : {}),
    };
    if (extra?.displayIdentityOnly === true) return displayIdentity;
    const pending = transactionPendingState(tx) === 'pending';
    const duplicate = extra && extra.pendingPostedDuplicate === true;
    return {
      id: tx.id || null,
      date: tx.date || null,
      account: tx.account || tx.atlasAccountId || null,
      amount: roundCent(Number(tx.amount) || 0),
      categoryLabel: tx.categoryLabel || null,
      ...displayIdentity,
      atlasRow: (cls && (cls.atlasRow || cls.categoryId)) || null,
      includeReason: duplicate
        ? 'pending-posted-duplicate'
        : ((cls && (cls.includeReason || cls.reason)) || null),
      pending,
      pendingPostedDuplicate: duplicate,
      ...(extra && extra.pendingAmountEstimated === true ? { pendingAmountEstimated: true } : {}),
      unexpectedStatus: (cls && cls.unexpectedStatus) || null,
      cancelledServiceId: (cls && cls.cancelledServiceId) || null,
      cancelledServiceLabel: (cls && cls.cancelledServiceLabel) || null,
      ...(cls && cls.mortgageDueToConfirm ? { mortgageDueToConfirm: cls.mortgageDueToConfirm } : {}),
      // Display-only (Grok Bot, #1149 conditions 2 and 3): why an unproven
      // Transfer / Payment debit is held. Nothing reads these for math.
      ...(cls && cls.kind === 'held-outflow' && cls.cardMinimumDisagreement === true ? { cardMinimumDisagreement: true } : {}),
      ...(cls && cls.kind === 'held-outflow' && cls.cardMinimumUnknown === true ? { cardMinimumUnknown: true } : {}),
      // Display-only: a pending card charge whose payee identifies a
      // still-due card-paid bill at a different amount. It is counted here
      // and the bill stays due; nothing reads this for math.
      ...(pending && cls && cls.householdSpending === true && tx.pendingPossibleCardPaidBill
        && typeof tx.pendingPossibleCardPaidBill.id === 'string'
        ? { possibleCardPaidBill: { id: tx.pendingPossibleCardPaidBill.id,
          label: reconIdentityField(tx.pendingPossibleCardPaidBill.label) } } : {}),
      ...(extra && extra.cardPurchaseCoverage ? { cardPurchaseCoverage: extra.cardPurchaseCoverage } : {}),
      // Display-only: a posted row linked to one bill that doesn't fit it.
      // It is counted here as ordinary money out and the bill stays To
      // confirm; nothing reads this for math.
      ...(linkedBillMisfitFrom(tx) ? { linkedBillMisfit: linkedBillMisfitFrom(tx) } : {}),
    };
  }

  // 'links disagree' names both bills; 'category' names the claimed category as it now reads,
  // or, once removed, the last name Dale confirmed for it.
  // The one home for these names: the Budget page reads this export, and
  // test/test-linked-bill-misfit-check-parity.js keeps the observer's
  // emitted checks (provider-observe linkedBillMisfitIds) equal to it.
  const LINKED_BILL_MISFIT_CHECKS = Object.freeze(['account', 'currency', 'direction', 'date', 'amount', 'links disagree', 'category']);
  function linkedBillMisfitFrom(tx) {
    const misfit = tx && tx.representedBill !== true && tx.linkedBillMisfit;
    if (!misfit || typeof misfit.id !== 'string' || !misfit.id
      || !LINKED_BILL_MISFIT_CHECKS.includes(misfit.check)) return null;
    if (misfit.check === 'links disagree' && !(typeof misfit.otherId === 'string' && misfit.otherId)) return null;
    return { id: misfit.id, label: reconIdentityField(misfit.label), check: misfit.check,
      ...(misfit.check === 'links disagree' ? { otherId: misfit.otherId, otherLabel: reconIdentityField(misfit.otherLabel) } : {}),
      ...(misfit.check === 'category' ? { categoryName: reconIdentityField(misfit.categoryName),
        ...(misfit.categoryName ? {} : { confirmedCategoryName: reconIdentityField(misfit.confirmedCategoryName) }) } : {}) };
  }

  // The category recon and the card-carry fallback use one membership rule.
  // A transaction merely present in the provider packet is not necessarily
  // printed: its period, split status and published category must qualify.
  function householdBudgetSupportingRows(plan, packet, windowStart, through, opts) {
    if (!windowStart || !packet || !Array.isArray(packet.transactions)) return [];
    const classifyOpts = Object.assign({}, opts, { packet, currentPeriodActuals: packet });
    const categories = new Map(((plan && plan.budget && plan.budget.categories) || [])
      .filter(cat => cat && cat.id).map(cat => [cat.id, cat]));
    const visibleCategories = new Set(Array.from(categories.values()).filter(cat =>
      CALENDAR_PERIOD_BUDGET_IDS.indexOf(cat.id) >= 0
      && (cat.ledgerTargetUnavailable || paydayCyclePlanned(cat, windowStart, plan) != null)).map(cat => cat.id));
    // Owner (Dale, 2026-11-11): what fits no budget category lands in Other
    // spending and counts as spend. A calendar category with no target this
    // pay period (OFF cycle, explicit $0 monthly, target not yet in effect,
    // or absent from the plan) prints no row of its own, so its confirmed
    // spend, and its identified refund, joins the Other spending residual
    // once. Other's hold is max(Other target, Other spent), so an Other
    // target absorbs it.
    const calendarWithoutRow = id => !!id && CALENDAR_PERIOD_BUDGET_IDS.indexOf(id) >= 0
      && !visibleCategories.has(id);
    const result = [];
    const { unposted: unpostedGroupRows, add: addSupportingRow } = budgetSupportingRowSink(packet, opts, result);
    for (const tx of packet.transactions) {
      if (!tx || !tx.date || tx.date < windowStart || (through && tx.date > through)
        || skipSplitParent(tx, packet)) continue;
      const amount = Number(tx.amount);
      if (!isFinite(amount) || amount === 0) continue;
      const cls = classifyCurrentPeriodTransaction(tx, plan, classifyOpts);
      // G3a: only the category budget asks for refunds. An identified,
      // posted refund of one named category joins that category's rows
      // as a negative amount; every other refund stays out.
      if (opts && opts.categoryRefunds === true && cls.kind === 'refund'
          && (transactionPendingState(tx) === 'posted' || unpostedGroupRows.has(tx))) {
        const share = groupedRefundShare(tx, packet, plan, classifyOpts), shown = share ? -share.matched : amount, linked = linkedCategoryRefund(tx, cls, plan, classifyOpts), refundCat = share && share.matched <= 0 ? null : linked; if (linked && share && share.excess > 0) opts.recordBudgetGroupToConfirm?.(share.parent, visibleCategories.has(linked) ? { atlasRow: linked } : confirmationResult('no-row-category-refund'), tx, false); // unmatched part: existing To confirm
        if (refundCat && visibleCategories.has(refundCat)) {
          addSupportingRow(tx, Object.assign(spendResult(refundCat, 'category-refund'), { direction: 'refund' }), shown);
        } else if (refundCat) {
          // A refund inherits its original bucket: here, the Other residual
          // (a calendar category with no row, or a named non-calendar one).
          addSupportingRow(tx, confirmationResult('no-row-category-refund'), shown);
        }
        continue;
      }
      if (!householdBudgetSupportingSpendEligible(cls)) {
        // Owner (Dale, 2026-11-11): what fits no budget category lands in
        // Other spending and counts as spend. A named household category
        // that is not a calendar Budget category (Health, Sport, ...) has no
        // row to print on, so its spend joins the Other residual once.
        if (cls.kind === 'spend' && cls.householdSpending === true && amount > 0) {
          addSupportingRow(tx, confirmationResult('non-calendar-category-spend'), amount);
        }
        continue;
      }
      if (otherSpendingEvidenceEligible(cls) || visibleCategories.has(cls.atlasRow || cls.categoryId) || (cls.atlasRow || cls.categoryId) === SHOPPING_ROW_ID) {
        addSupportingRow(tx, cls, amount);
      } else if (calendarWithoutRow(cls.atlasRow || cls.categoryId)
          && !merchantLabelHasNoVisibleRow(tx, cls)) {
        addSupportingRow(tx, confirmationResult('no-target-category-spend'), amount);
      } else if (merchantLabelHasNoVisibleRow(tx, cls)) {
        // H1 repair round 2 (Atlas 6712117910 on #902): an explicitly
        // labelled merchant-identity purchase whose category prints no row
        // in this window ($0 target, category absent from the plan, target
        // not yet effective) stays deducted in Other spending.
        addSupportingRow(tx, confirmationResult('lunchmoney-label-unbudgeted-merchant-row'), amount);
      }
    }
    return result;
  }
  function merchantLabelHasNoVisibleRow(tx, cls) {
    if (!tx || !cls || cls.kind !== 'spend' || cls.householdSpending !== true) return false;
    if (lunchMoneyLeftUncategorised(normalizeCategoryLabel(tx.categoryLabel))) return false;
    const amt = Number(tx.amount);
    return isFinite(amt) && amt > 0 && merchantCategoryIdentity(tx);
  }

  function calendarPeriodPurchases(plans, room, role) {
    const items = (plans || [])
      .filter(row => row && row.flexibility !== 'optional')
      .map(row => ({
        id: row.id,
        label: row.label,
        date: row.date || null,
        when: row.when || null,
        cost: row.need != null ? roundCent(row.need) : null,
        savedSoFar: 0,
        setAsideThisPayday: 0,
        allocation: 0,
        projected: role === 'future',
      }));
    let leftover = roundCent(Math.max(0, Number(room) || 0));
    if (role !== 'lookback') {
      for (const row of items) {
        const want = Number(row.cost) || 0;
        if (!(want > EPSILON) || !(leftover > EPSILON)) continue;
        const got = roundCent(Math.min(leftover, want));
        row.allocation = got;
        row.setAsideThisPayday = got;
        leftover = roundCent(leftover - got);
      }
    }
    return {
      items,
      taken: roundCent(items.reduce((s, r) => s + (Number(r.allocation) || 0), 0)),
    };
  }

  // Assigned amount the payday plan deducts for a printed bill row.
  // Finding 6 (#821 6788704527): once a paid occurrence's observed actual is
  // known, the plan deducts what actually left, once, so Balance After
  // Deductions and the paid disclosure agree. An actual at or above the plan
  // replaces it. An actual below the plan keeps the plan: a cheaper bill and
  // a partial payment look the same here (#962 6.4/6.17), and the cautious
  // reading never raises the remainder on evidence that may be partial. A
  // row with no finite amount stays unknown through the callers' unknown-load
  // gates; this function never invents one.
  //
  // The observed actual counts only on exactly the evidence the published row
  // calls posted (budgetBillHasPostedActual, the same test that sets the row's
  // displayAmountBasis to 'posted-actual'). A pending or otherwise unconfirmed
  // payment, or a row that publishes unverified, deducts its plan. Without the
  // packet (asOf/opts absent) nothing is posted and the plan is kept.
  function billObservedPaidAmount(row, asOf, opts) {
    if (!row || row.status !== 'PAID' || row.settlement !== 'represented') return null;
    if (typeof row.actual !== 'number' || !Number.isFinite(row.actual)) return null;
    if (asOf == null || !budgetBillHasPostedActual(row, asOf, opts)) return null;
    return Math.abs(row.actual);
  }
  // Whether the occurrence's posted payment carries Grok Bot's "bill verified" marker (budgetBillPostedLink). Only a
  // fully posted, uniquely linked payment can be verified: a partly posted occurrence, or one with a pending linked
  // row, has no posted link at all.
  function billPaymentVerified(row, asOf, opts) {
    if (!row || row.status !== 'PAID' || row.settlement !== 'represented') return false;
    if (typeof row.actual !== 'number' || !Number.isFinite(row.actual) || asOf == null) return false;
    const link = budgetBillPostedLink(row, asOf, opts);
    // Grok Bot's "bill verified" note, or the bill-paid tie on an ordinary bill (Dale, #821 7168507103): either way the
    // posted payment is the occurrence's amount, settled in full, above or below the plan.
    return !!(link && (link.verified || (link.tied && row.kind === 'bill' && row.cardPaid !== true)));
  }
  // The amount an assigned bill row deducts. A verified posted payment IS the occurrence's amount, above or below
  // the plan (owner, Dale, 2026-11-20, #821 7046237901; Grok Bot's "bill verified" marker; lead ruling (A)): the
  // check then always stands beside what was paid. Otherwise unchanged: the plan, or a posted payment above it.
  function billAssignedAmount(row, asOf, opts) {
    if (!row) return 0;
    let planned = null;
    if (row.planned != null && isFinite(Number(row.planned))) planned = Math.abs(Number(row.planned));
    else if (row.amount != null && isFinite(Number(row.amount))) planned = Math.abs(Number(row.amount));
    const actual = billObservedPaidAmount(row, asOf, opts);
    if (actual != null && billPaymentVerified(row, asOf, opts)) return actual;
    if (planned == null) return actual != null ? actual : 0;
    return actual != null && actual > planned ? actual : planned;
  }

  function rowIsSettledBill(row) {
    return !!(row && (row.status === 'PAID' || row.settlement === 'represented'));
  }

  // A represented PAID bill already inside the opening cash must not be
  // deducted again. Morning snapshot / completeness walk / carry-forward
  // are cash before that day's assigned bills. Mid-period posted cutover
  // or payday-morning cash may already include a same-day settlement.
  function paidBillAlreadyInPaydayOpening(row, openingAsOf, openingSource) {
    if (!row || !openingAsOf || !row.date) return false;
    if (!rowIsSettledBill(row)) return false;
    // Prepaid on or before the Forecast as-of: a later opening holds it.
    const prepaidBy = prepaidBillSettledBy.get(row);
    if (prepaidBy && prepaidBy < openingAsOf) return true;
    if (row.date < openingAsOf) return true;
    if (row.date > openingAsOf) return false;
    return openingMayHoldSameDayCash(openingSource);
  }
  // The one opening-source contract for same-day cash: a snapshot, a
  // completeness walk and a carry-forward are cash before that day's flows;
  // any other opening (payday-morning, posted cutover) may already include a
  // same-day posted debit.
  function openingMayHoldSameDayCash(openingSource) {
    return !(openingSource === 'snapshot' || openingSource === 'cutover-walk'
      || openingSource === 'carry-forward');
  }

  // Cash-close membership: the rows a cash close deducts from ITS OWN
  // opening. An occurrence assumed inside the dated cash (settlement
  // 'opening', measured against the plan's settlement date) is left out
  // only when it is also dated before this close's opening; a payday
  // snapshot taken earlier never contained it. Balance After Deductions
  // does not use this filter (billInPeriodAssignedLoad).
  function billBelongsOnPaydayWaterfall(row, openingAsOf, openingSource) {
    if (!row || row.needsDate) return false;
    if (row.settledInOpening === true || row.settlement === 'opening') {
      return !(openingAsOf && row.date && row.date < openingAsOf);
    }
    if (paidBillAlreadyInPaydayOpening(row, openingAsOf, openingSource)) return false;
    return true;
  }

  // Balance After Deductions membership: every dated occurrence assigned to
  // the period, once. BAD has no opening term (displayed period income −
  // assigned bills − Household Budget), so no opening exclusion applies:
  // the income that paid a bill is in the period, so the bill is too.
  // Payment, opening settlement and the viewing date never change it.
  // A settledInOpening stub is not an assigned occurrence: the plan's own
  // firstDue starts the schedule later, and the stub only discloses the
  // earlier minimum already inside the opening month's cash.
  function billInPeriodAssignedLoad(row) {
    return !!(row && !row.needsDate && row.settledInOpening !== true);
  }

  // amountOf (optional) reads the deducted amount; membership always comes
  // from the row itself. A completed period passes its qualified settlement
  // copy so rejected evidence never changes the deduction (finding 6).
  function periodAssignedBillLoad(bills, amountOf) {
    const amount = amountOf || billAssignedAmount;
    return roundCent((bills || []).reduce((sum, row) => {
      if (!billInPeriodAssignedLoad(row)) return sum;
      return sum + (row.scheduledFeeAllowance
        ? row.scheduledFeeAllowance.periodCost : amount(row));
    }, 0));
  }

  // Stack Wallet bills split (owner decision, Dale, waterfall reshape): the
  // same rows and the same amount as periodAssignedBillLoad, each counted in
  // exactly one part. Mortgage is the planHasMortgagePayment obligation family
  // (debtId or id 'mortgage'); a credit-line minimum is a payment row on a
  // STACK_CREDIT_LINE_IDS debt (effect 'payment', not nonCash: the cards), or
  // the cash-minimum row of a capitalising credit line (the HELOC), summed
  // per debt. Everything else, card-paid bills and scheduled-fee allowances
  // included, is `other`, taken as the remainder of the published total so
  // the three parts equal periodBillLoad to the cent by construction. A
  // covered or pending minimum keeps its full scheduled amount, as the load
  // does. Null when the load is null.
  // The one owner of a bill row's part (Stack Wallet bills split): 'mortgage',
  // 'cardMinimum' (with its credit line's debtId), 'other', or null when the
  // row is not in the period's assigned load.
  function stackBillPartContext(plan) {
    const obligations = ((plan && plan.obligations) || []).filter(o => o && o.id != null);
    return {
      mortgageIds: new Set(obligations.filter(o => o.debtId === 'mortgage' || o.id === 'mortgage').map(o => String(o.id))),
      cardOf: new Map(obligations.filter(o => o.effect === 'payment' && o.debtId != null && !o.nonCash
        && isStackCreditLine(o.debtId)).map(o => [String(o.id), String(o.debtId)])),
      // A credit line whose plan obligation capitalises (the HELOC) pays its
      // minimum as a separate cash row (capitalisingCashMinimumOccurrences,
      // cashMinimum: true): that row is the line's minimum.
      cashMinimumOf: new Map(obligations.filter(o => o.nonCash && o.debtId != null && isStackCreditLine(o.debtId))
        .map(o => [String(o.id), String(o.debtId)])),
    };
  }
  function stackBillPartOf(row, context) {
    if (!billInPeriodAssignedLoad(row)) return null;
    if (row.scheduledFeeAllowance || row.kind !== 'obligation' || row.id == null) return { part: 'other', debtId: null };
    const id = String(billRowObligationId(row));
    if (context.mortgageIds.has(id)) return { part: 'mortgage', debtId: null };
    const line = row.cashMinimum === true ? context.cashMinimumOf.get(id) : context.cardOf.get(id);
    return line ? { part: 'cardMinimum', debtId: line } : { part: 'other', debtId: null };
  }

  // Count each assigned row once. Keep Other's itemised rows only when they match the remainder.
  function periodAssignedBillParts(bills, amountOf, plan, total, localBillsOnly) {
    if (!localBillsOnly && (typeof total !== 'number' || !Number.isFinite(total))) return null;
    const amount = amountOf || billAssignedAmount;
    const context = stackBillPartContext(plan);
    let mortgageCents = 0, otherRowCents = 0;
    const cardCents = new Map();
    const rows = [];
    for (const row of bills || []) {
      const place = stackBillPartOf(row, context);
      if (!place || (localBillsOnly && place.part !== 'other')) continue;
      const cents = Math.round(Number(row.scheduledFeeAllowance ? row.scheduledFeeAllowance.periodCost : amount(row)) * 100);
      if (localBillsOnly) {
        // Membership is still authoritative. Never display the numeric fallback
        // zero for a row with an unknown price.
        const knownPrice = ((row.confidence == null || PERIOD_WATERFALL_ROW_TRUST.has(row.confidence))
          && (Number.isFinite(row.planned) || Number.isFinite(row.amount)))
          || row.billPaymentVerified === true && Number.isFinite(row.actual);
        rows.push({ row, part: place.part, cents: knownPrice && Number.isSafeInteger(cents) ? cents : null });
        continue;
      }
      if (!Number.isFinite(cents)) {
        if (place.part === 'other') { rows.push(null); continue; }
        return null;
      }
      if (place.part === 'mortgage') mortgageCents += cents;
      else if (place.part === 'cardMinimum') cardCents.set(place.debtId, (cardCents.get(place.debtId) || 0) + cents);
      else otherRowCents += cents;
      rows.push({ row, part: place.part, debtId: place.debtId, cents });
    }
    if (localBillsOnly) return { localBillsOnly: true, rows };
    const totalCents = Math.round(total * 100);
    const minimumsCents = [...cardCents.values()].reduce((a, b) => a + b, 0);
    const otherCents = totalCents - mortgageCents - minimumsCents;
    const cardMinimums = [...cardCents].map(([debtId, cents]) => ({ debtId, amount: cents / 100 }));
    CardPeriodMovement?.rememberMinimumBillRows(cardMinimums, rows);
    return {
      mortgage: mortgageCents / 100,
      cardMinimums,
      other: otherCents / 100,
      rows: rows.every(Boolean) && otherRowCents === otherCents ? rows : null,
    };
  }
  // Each published waterfall period's bills split, for publishStackSummary
  // only. Keyed by the period object, so a period rebuilt as a copy finds
  // none and its split is withheld, never guessed.
  const periodBillLoadPartsByPeriod = new WeakMap();
  // Desk ruling (E) (#1573): each current or upcoming view's card-target publication, read by publishStackSummary.
  const periodCardCreditByPeriod = new WeakMap();
  // Each view's Balance After Deductions trust with and without the card-target term's trust (#1573, lead 2026-11-23):
  // beside a card payment to confirm, the card targets are a card cause too, so card coverage can stay the only cause.
  const periodBadTrustCardPart = new WeakMap();

  // Authoritative frozen-waterfall bill load: each assigned period
  // occurrence once, including subsequently PAID rows that are not
  // already inside the opening. Remaining is settlement status, not
  // the deduction.
  function periodWaterfallBillLoad(bills, openingAsOf, openingSource, amountOf) {
    const amount = amountOf || billAssignedAmount;
    return roundCent((bills || []).reduce((sum, row) => {
      if (!billBelongsOnPaydayWaterfall(row, openingAsOf, openingSource)) {
        // D2: a fixed bill paid in part whose paid part is already inside
        // this opening: the opening holds the paid part, not the remainder.
        return row && row.partlyPaidRemainder === true && !row.needsDate
          && paidBillAlreadyInPaydayOpening(row, openingAsOf, openingSource)
          && typeof row.remaining === 'number' && Number.isFinite(row.remaining)
          ? sum + Math.abs(row.remaining) : sum;
      }
      return sum + (row.scheduledFeeAllowance
        ? row.scheduledFeeAllowance.periodCost : amount(row));
    }, 0));
  }

  // Trust for an already-published period term. This does not recompute its
  // amount. Missing confidence stays estimated; an absent/invalid amount
  // cannot acquire precision from the existing numeric fallback. A trust
  // word outside the published vocabulary is unknown, never estimated: it
  // fails closed exactly as an explicit 'unknown' does.
  const PERIOD_WATERFALL_ROW_TRUST = new Set(['confirmed', 'verified', 'calculated', 'estimated', 'planned']);
  function periodWaterfallTotalTrust(rows, total, amountOf) {
    if (typeof total !== 'number' || !Number.isFinite(total)) return 'unavailable';
    let trust = 'calculated';
    for (const row of rows) {
      const amount = row && amountOf(row);
      if (typeof amount !== 'number' || !Number.isFinite(amount)) return 'unavailable';
      if (row.confidence != null && !PERIOD_WATERFALL_ROW_TRUST.has(row.confidence)) return 'unavailable';
      if (row.confidence !== 'confirmed' || row.status === 'estimated'
          || row.settlement === 'estimated' || row.incomeRegime === '2027-estimated'
          || row.depositStatus === 'to-confirm') {
        trust = 'estimated';
      }
    }
    return trust;
  }

  // A completed (lookback) period's income row that was planned but never
  // proven received: it still contributes its planned amount, so a total built
  // on it is an estimate, not a calculation. Only these statuses and
  // settlements qualify; a proven receipt (status received) never does.
  function historicalIncomeRowUnproven(row) {
    return !!row && (row.notReliedUpon === true || row.status === 'planned' || row.status === 'unresolved'
      || row.settlement === 'unverified' || row.settlement === 'not-relied-upon' || row.settlement === 'pending');
  }

  // PA-4: the startingCash rows behind a pooled active opening, and their
  // qualification under the S1 stock qualifier's tag rule.
  function startingCashOpeningRows(plan) {
    const cash = (plan && plan.startingCash) || {};
    const rows = cash.breakdown || [];
    if (!rows.length) return [{ value: cash.amount }];
    if (rows.some(b => b && HOUSEHOLD_CHEQUING_IDS.includes(b.id))) {
      return rows.filter(b => b && HOUSEHOLD_CHEQUING_IDS.includes(b.id));
    }
    const pools = Array.isArray(plan.savingsEarmarks && plan.savingsEarmarks.pools) ? plan.savingsEarmarks.pools : [];
    return rows.filter(b => b && b.id !== DESIGNATED_RESERVE_ID && !pools.some(p => p && p.accountId === b.id));
  }
  function startingCashRowTrust(row) {
    if (!row || row.unknown === true || row.value == null || !Number.isFinite(Number(row.value))) return 'unavailable';
    const tags = [row.confidence, row.status].filter(tag => tag != null);
    if (tags.some(tag => tag === 'unknown' || tag === 'unavailable')) return 'unavailable';
    return tags.every(tag => ['verified', 'confirmed', 'calculated'].includes(tag)) ? 'calculated' : 'estimated';
  }

  function periodWaterfallCombinedTrust(...terms) {
    if (terms.some(trust => trust !== 'calculated' && trust !== 'estimated')) return 'unavailable';
    return terms.includes('estimated') ? 'estimated' : 'calculated';
  }

  // Desk ruling (E) (#1573, Plan #6): "Forecast owns one card-target publication per view. The Credit tile and the income
  // dropdown read the same per-card targets. The Credit deduction is their sum minus the qualifying charges already counted
  // above, each deducted from that sum only once." One cardPeriodMovements publication for the view's window and its
  // Credit lines (stackCreditLines, the targets and each card's deduction), plus the adjustment Balance After Deductions
  // takes: Credit − the card minimums the bills already deduct, in cents (either sign). A card minimum the publication has
  // no line for keeps its minimum as its deduction (no evidence of more), so with no card evidence the adjustment is 0 and
  // the remainder is main's. A withheld deduction withholds the adjustment (null): never zero, never more certain.
  // Plan #6: only posted cash tied to this card and pay period can
  // offset a deduction. Preserve its purpose and any unresolved arrears.
  // The actual payment and its dated cash movement never change.
  function cardTargetBeyondMinimum(cardCoverage, window, asOf) {
    const terms = window && manualCardBeyondMinimumCycle(cardCoverage, window, asOf);
    if (terms) terms.unresolvedArrears = cardCoverage?.unresolvedArrears;
    return terms;
  }
  // The trust the Credit deduction lends Balance After Deductions and the Surplus (#1573 review 7106640633; the lead's
  // option (c)): the weakest deduction of the lines that can carry uncertainty. Each card the household holds counts,
  // including a feed card whose sync failed and a fall-back target (a minimum standing in for unknown new charges). Two
  // kinds count no uncertainty, because nothing here can see them: a card the household does not hold, and a manual card
  // with no minimum due this period (Dale's decision that an unseen manual card counts $0 in normal font), each only while
  // its deduction is 0. A line that deducts anything still counts.
  function cardCreditTrust(credit, publication, debts) {
    const held = new Set((Array.isArray(debts) ? debts : []).map(debt => debt && String(debt.id)));
    const manual = new Set(((publication && publication.cards) || []).filter(card => card && card.manualStatement === true)
      .map(card => String(card.id)));
    const RANK = { calculated: 0, estimated: 1, unavailable: 2 };
    let worst = 'calculated';
    for (const line of credit.lines) {
      const id = String(line.id);
      const noneDue = line.minimum.amount === null && line.minimum.reasons.includes('no-minimum-due-in-period');
      // Both exemptions are for a zero line only (review 7110654511): a line that still deducts something (a manual card's
      // over-limit amount, say) lends its trust like any other.
      const zero = line.deduction.amount === 0;
      if (zero && (!held.has(id) || (manual.has(id) && noneDue))) continue;
      const t = Object.hasOwn(RANK, line.deduction.trust) ? line.deduction.trust : 'unavailable';
      if (RANK[t] > RANK[worst]) worst = t;
    }
    return worst;
  }
  function periodCardCredit(plan, debts, asOf, window, opts, cardMinimums, splitTrust, beyondMinimum, otherCardCharges, unconfirmedCards, displayMinimums) {
    // A harness without the Card module publishes no card target.
    if (!CardPeriodMovement || !Array.isArray(debts) || !window) return null;
    const minimums = Array.isArray(cardMinimums) ? cardMinimums : null;
    const publication = cardPeriodMovements(plan, debts, asOf, { start: window.start, end: window.end }, {
      currentPeriodActuals: opts.currentPeriodActuals,
      cardPeriodBalanceEvidence: opts.cardPeriodBalanceEvidence || null,
      liveOverlay: opts.cardLiveOverlay || null,
      otherCardCharges,
    });
    const shownMinimums = minimums || displayMinimums;
    const split = shownMinimums ? { cardMinimums: minimums ? minimums.map(card => ({ debtId: card.debtId, amount: card.amount })) : shownMinimums,
      trust: minimums ? splitTrust || 'calculated' : 'unavailable', displayOnly: !minimums,
      spendingExcess: beyondMinimum?.spendingCards,
      occurrencePaid: CardPeriodMovement.earlyMinimumPayments(shownMinimums, window.start,
        spendingCycle.bind(null, plan), expectedCreditLineMinimumCents.bind(null, plan), beyondMinimum?.unresolvedArrears) } : null;
    const beyond = new Map();
    for (const row of (beyondMinimum && Array.isArray(beyondMinimum.rows) ? beyondMinimum.rows : [])) {
      const c = savingsCents(row && row.amount, true);
      if (row && row.account != null && c != null && c > 0) beyond.set(String(row.account), (beyond.get(String(row.account)) || 0) + c);
    }
    const util = utilisation(debts, opts.extraFacilities || opts.revolvingExtra, plan);
    const credit = CardPeriodMovement.stackCreditLines(publication, split, util ? util.rows : null, beyond,
      CardPeriodMovement.heldCardIds(unconfirmedCards));
    if (!credit) return null;
    if (!minimums) return { credit, adjustmentCents: null, trust: 'unavailable', remainderTrust: 'unavailable' };
    const lineIds = new Set(credit.lines.map(line => String(line.id)));
    let minimumCents = 0, unlinedCents = 0;
    for (const card of minimums) {
      const c = savingsCents(card.amount, true);
      if (c == null) return { credit, adjustmentCents: null, trust: 'unavailable', remainderTrust: 'unavailable' };
      minimumCents += c;
      if (!lineIds.has(String(card.debtId))) unlinedCents += c;
    }
    const deduction = credit.totals.deduction;
    if (!deduction || deduction.amount === null) return { credit, adjustmentCents: null, trust: 'unavailable', remainderTrust: 'unavailable' };
    const creditCents = Math.round(deduction.amount * 100) + unlinedCents;
    // trust: the publication's own (the breakdown and its rows); remainderTrust: what it lends the remainder (option (c)).
    return { credit, creditCents, adjustmentCents: creditCents - minimumCents, trust: deduction.trust,
      remainderTrust: cardCreditTrust(credit, publication, debts) };
  }

  function composeBalanceAfterDeductionsTerms(
    periodIncome, assignedBills, householdBudgetHold, balanceAfterDeductions, savingsItemSpending = 0,
    heldOutflowSpending = 0, manualCardPaymentBeyondMinimum = 0, cardRepaymentAdjustment = 0
  ) {
    if (periodIncome == null || assignedBills == null
        || householdBudgetHold == null || balanceAfterDeductions == null) {
      return null;
    }
    if (![periodIncome, assignedBills, householdBudgetHold,
      balanceAfterDeductions].every(v => isFinite(Number(v)))) {
      return null;
    }
    const income = roundCent(periodIncome);
    const bills = roundCent(assignedBills);
    const hold = roundCent(householdBudgetHold);
    const remainder = roundCent(balanceAfterDeductions);
    const item = roundCent(Number(savingsItemSpending) || 0);
    const held = roundCent(Number(heldOutflowSpending) || 0);
    const beyond = roundCent(Number(manualCardPaymentBeyondMinimum) || 0);
    const cardAdjustment = roundCent(Number(cardRepaymentAdjustment) || 0);
    const reconstructed = roundCent(income - bills - hold - item - held - beyond - cardAdjustment);
    return {
      periodIncome: income,
      assignedBills: bills,
      householdBudgetHold: hold,
      ...(item > 0 ? { savingsItemSpending: item } : {}),
      ...(held > 0 ? { heldOutflowSpending: held } : {}),
      ...(beyond > 0 ? { manualCardPaymentBeyondMinimum: beyond } : {}),
      // Desk ruling (E): the Credit deduction less the card minimums the bills already hold (either sign).
      ...(cardAdjustment !== 0 ? { cardRepaymentAdjustment: cardAdjustment } : {}),
      balanceAfterDeductions: remainder,
      identity: 'balance-after-deductions',
      closes: Math.abs(reconstructed - remainder) <= 0.005,
    };
  }

  function composePredictedEndingBalanceTerms(
    paydayBoundaryPosition, periodIncome, assignedBills, householdBudgetHold, predictedEndingBalance
  ) {
    if (paydayBoundaryPosition == null || periodIncome == null
        || assignedBills == null || householdBudgetHold == null
        || predictedEndingBalance == null) {
      return null;
    }
    if (![paydayBoundaryPosition, periodIncome, assignedBills,
      householdBudgetHold, predictedEndingBalance].every(v => isFinite(Number(v)))) {
      return null;
    }
    const position = roundCent(paydayBoundaryPosition);
    const income = roundCent(periodIncome);
    const bills = roundCent(assignedBills);
    const hold = roundCent(householdBudgetHold);
    const peb = roundCent(predictedEndingBalance);
    const reconstructed = roundCent(position + income - bills - hold);
    return {
      paydayBoundaryPosition: position,
      periodIncome: income,
      assignedBills: bills,
      householdBudgetHold: hold,
      predictedEndingBalance: peb,
      identity: 'predicted-ending-balance',
      closes: Math.abs(reconstructed - peb) <= 0.005,
    };
  }


  function periodPaidBillDisclosure(bills) {
    // A6: a settled row whose paid amount is unknown leaves the disclosure
    // unknown rather than counting it as $0.
    if ((bills || []).some(row => row && row.amountUnknown === true && rowIsSettledBill(row)
      && !(row.actual != null && isFinite(Number(row.actual))))) return null;
    return roundCent((bills || []).reduce((sum, row) => {
      if (!row || row.needsDate || !rowIsSettledBill(row)) return sum;
      // Settlement disclosure follows the printed PAID amount. The
      // assigned deduction still belongs to periodWaterfallBillLoad.
      return sum + periodDisplayedBillAbs(row);
    }, 0));
  }

  // Operating-cash explanation for diagnostics, Talk, and tests.
  // Household remaining is Balance After Deductions (income − bills −
  // Household Budget). Current Balance is posted planning-hub cash
  // (canonical chequing-a / BILLS ACCOUNT). They are different
  // contracts. Proven household-internal movements explain location of
  // cash — including Bills → Savings — without becoming leftover income,
  // leftover spending, or a balancing plug. Not a leftover rewrite, not
  // a savings-purpose assignment, not a second cash engine. The household
  // Plan print does not show this packet.
  function isOperatingCashAccount(id) {
    return HOUSEHOLD_CHEQUING_IDS.indexOf(id) !== -1;
  }

  function configuredPurposeReserveAccountIds(plan) {
    const asOf = (plan && plan.opening && plan.opening.asOf) || '9999-12-31';
    const configured = savingsEarmarksState(plan, asOf);
    if (!configured || configured.status !== 'ready') return [];
    const ids = [];
    for (const pool of configured.pools || []) {
      if (!pool || pool.role !== 'purpose-reserve') continue;
      const id = String(pool.accountId || '').trim();
      if (SAVINGS_ALIAS.test(id)) ids.push(id);
    }
    return ids;
  }

  function isRecognizedHouseholdReserve(plan, accountId) {
    const id = accountId == null ? '' : String(accountId).trim();
    if (!id) return false;
    if (id === DESIGNATED_RESERVE_ID) return true;
    return configuredPurposeReserveAccountIds(plan).indexOf(id) !== -1;
  }

  function householdCashLocationLabel(plan, id) {
    const cash = (plan && plan.startingCash) || {};
    const rows = (cash.breakdown || []).concat(cash.heldElsewhere || []);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row && row.id === id && row.label) return String(row.label);
    }
    if (id === 'chequing-a') return 'BILLS ACCOUNT';
    if (id === 'chequing-b') return 'WEEKLY SPENDING';
    if (id === DESIGNATED_RESERVE_ID) return 'designated savings';
    if (!isRecognizedHouseholdReserve(plan, id)) return null;
    const asOf = (plan && plan.opening && plan.opening.asOf) || '9999-12-31';
    const configured = savingsEarmarksState(plan, asOf);
    const pool = ((configured && configured.pools) || []).find(row => (
      row && row.role === 'purpose-reserve' && row.accountId === id
    ));
    if (pool && pool.label) return String(pool.label);
    if (pool && pool.purpose) return String(pool.purpose);
    return null;
  }

  function operatingCashEffectForMovement(movement, plan) {
    if (!movement) return null;
    const srcOp = isOperatingCashAccount(movement.sourceAccountId);
    const dstOp = isOperatingCashAccount(movement.destinationAccountId);
    const srcSav = isRecognizedHouseholdReserve(plan, movement.sourceAccountId);
    const dstSav = isRecognizedHouseholdReserve(plan, movement.destinationAccountId);
    if (srcOp && dstOp) return 'stays-in-operating-cash';
    if (srcOp && dstSav) return 'leaves-operating-cash';
    if (srcSav && dstOp) return 'enters-operating-cash';
    return null;
  }

  // C5: true when the single Bills opening row carries the owner-entered
  // estimate rather than a provider observation. Reprints the row's own
  // confidence; never promotes it.
  function billsAccountRowEstimated(plan) {
    const rows = (plan && plan.startingCash && plan.startingCash.breakdown) || [];
    const matches = rows.filter(row => row && row.id === BILLS_ACCOUNT_ID);
    return matches.length === 1 && matches[0].confidence === 'estimated';
  }

  // Posted BILLS ACCOUNT cash is the incumbent chequing-a breakdown
  // row — the current-pay-period planning hub. Missing or non-finite
  // evidence fails closed. Normally this is Current Balance. It is not
  // leftover, not pooled A+B, and not a second balance engine. On a
  // scheduled Dale/Seaspan payday, householdCurrentBalance may publish
  // the pre-payday hub balance plus that one planned payroll until
  // representation proves the deposit.
  function postedBillsAccountCash(plan) {
    const rows = (plan && plan.startingCash && plan.startingCash.breakdown) || [];
    const matches = rows.filter(row => row && row.id === BILLS_ACCOUNT_ID);
    if (matches.length !== 1) return null;
    const value = householdChequingRowValue(matches[0]);
    return value == null ? null : roundCent(value);
  }


  // The Bills account card's own ledger transactions for each billsAccountPeriodBalance publication (Dale's decision
  // recorded on #821; lead brief #1620 7181064255), kept beside the publication, never on it: the close and every saved
  // record of it stay exactly as before. Read only by stackBillsAccount; a publication without an entry (a copy, a saved
  // record) has no list.
  const billsAccountTransactionsByPublication = new WeakMap();
  // Whether the Bills account has its own chequing observation for each publication, kept beside it for the same reason
  // (the close and its saved records stay exact). The plan's Bills row alone is not a bank reading.
  const billsAccountReadingByPublication = new WeakMap();

  // Only the Bills account's own ledger transactions for the current pay period, newest first, straight from the
  // transaction packet Forecast already has (no matching or pairing, rule 17). Fails closed when the period, plan,
  // posted coverage, pending coverage, or a Bills transaction's identity, date, amount or currency is unreadable.
  function billsAccountLedgerTransactions(packet, cycle, day, posted, opts) {
    if (!cycle || !cycle.start || !cycle.end || !day) {
      return { status: 'unavailable', transactions: null, reason: 'The active pay period is unavailable.' };
    }
    if (opts && opts.operatingPlan === 'unavailable') {
      return { status: 'unavailable', transactions: null,
        reason: opts.operatingPlanNote || 'The current cash observation is untrusted.' };
    }
    if (!packet || !Array.isArray(packet.transactions)) {
      return { status: 'unavailable', transactions: null, reason: 'Bills account transactions are unavailable.' };
    }
    if (!posted || posted.complete !== true) {
      return { status: 'unavailable', transactions: null, reason: 'Posted Bills movements do not cover this pay period completely.' };
    }
    if (pendingCoverageStatus(packet) !== 'complete') {
      return { status: 'unavailable', transactions: null, reason: 'Pending cash coverage is incomplete.' };
    }
    const seen = new Set();
    const rows = [];
    for (const tx of packet.transactions) {
      if (!tx || skipSplitParent(tx, packet)) continue;
      const aliases = [tx.atlasAccountId, tx.accountId, tx.account]
        .filter(v => v != null && String(v).trim() !== '').map(v => String(v).trim());
      if (aliases.includes(BILLS_ACCOUNT_ID) && new Set(aliases).size > 1) {
        return { status: 'unavailable', transactions: null, reason: 'Bills account transaction identity is conflicting.' };
      }
      const loc = householdCashLocationId(tx);
      if (loc !== BILLS_ACCOUNT_ID) continue;
      if (!savingsDate(tx.date)) {
        return { status: 'unavailable', transactions: null, reason: 'A Bills account transaction date is unreadable.' };
      }
      if (tx.date < cycle.start || tx.date > cycle.end) continue;
      const id = tx.id == null ? '' : String(tx.id).trim();
      if (!id || seen.has(id)) {
        return { status: 'unavailable', transactions: null, reason: 'A Bills account transaction identity is missing or duplicated.' };
      }
      seen.add(id);
      if (typeof tx.amount !== 'number' || !Number.isFinite(tx.amount)
        || String(tx.currency || '').trim().toLowerCase() !== 'cad'
        || tx.contradictoryEvidence === true) {
        return { status: 'unavailable', transactions: null, reason: 'A Bills account transaction amount or currency is untrusted.' };
      }
      const pending = tx.pending === true;
      const label = typeof tx.displayedPayee === 'string' && tx.displayedPayee.trim() ? tx.displayedPayee.trim()
        : typeof tx.originalMerchant === 'string' && tx.originalMerchant.trim() ? tx.originalMerchant.trim()
        : 'Transaction';
      rows.push({
        id,
        label,
        date: tx.date,
        amount: roundCent(Math.abs(tx.amount)),
        direction: tx.amount < 0 ? 'in' : 'out',
        pending,
        trust: pending ? 'estimated' : 'calculated',
      });
    }
    rows.sort((a, b) => b.date.localeCompare(a.date)
      || (a.pending === b.pending ? 0 : a.pending ? -1 : 1)
      || a.id.localeCompare(b.id));
    return { status: 'ready', transactions: rows, reason: null };
  }

  // Owner 2026-10-07: expected period-end stock of BILLS only. This
  // derives a separate estimate; it never replaces the period-income BAD,
  // Savings capacity, Month, or the signed A+B simulation opening.
  function billsAccountPeriodBalance(plan, asOf, opts) {
    opts = opts || {};
    const day = financialDate(asOf), cycle = spendingCycle(plan, day);
    const issues = [], issue = (code, message) => {
      if (!issues.some(row => row.code === code && row.message === message)) issues.push({ code, message });
    };
    const finite = value => typeof value === 'number' && Number.isFinite(value);
    const rows = (plan && plan.startingCash && plan.startingCash.breakdown) || [];
    const cashRows = rows.filter(row => row && row.id === BILLS_ACCOUNT_ID);
    const cashRow = cashRows.length === 1 ? cashRows[0] : null;
    const cash = cashRow && finite(cashRow.value) && cashRow.unknown !== true
      ? postedBillsAccountCash(plan) : null;
    const observedRows = (opts.observedCash && opts.observedCash.accounts || [])
      .filter(row => row && (row.accountId || row.id) === BILLS_ACCOUNT_ID);
    const observedRow = observedRows.length === 1 ? observedRows[0] : null;
    // The printed balance is the plan's Bills value, so its date is that value's own
    // row: the observed row's date only when that row carries the same amount.
    // A newer observation that disagrees never lends its date to the older value.
    const observedDate = financialDate(observedRow && (observedRow.evidenceDate || observedRow.asOf || observedRow.observedAsOf));
    const observedAligned = !!observedRow && finite(observedRow.value) && cash != null
      && savingsCents(observedRow.value, true) === savingsCents(cash, true);
    // With no plan opening date, a misaligned observation's date is never lent to the plan's
    // value: the date is unavailable and so is the balance that would carry it.
    const cashDate = (observedAligned ? observedDate : null)
      || financialDate(plan && plan.opening && plan.opening.asOf);
    if (cash == null || !cashDate || !day || cashDate > day) {
      issue('bills-cash-unavailable', 'A dated posted Bills account balance is unavailable.');
    }
    if (observedRows.length > 1 || observedRow && (!finite(observedRow.value)
      || savingsCents(observedRow.value, true) !== savingsCents(cash, true))) {
      issue('cash-observation-misaligned', 'The Bills plan row does not match its native cash observation.');
    }
    if (!cycle || !cycle.start || !cycle.end) issue('period-unavailable', 'The active pay period is unavailable.');
    if (opts.operatingPlan === 'unavailable') issue('operating-plan-unavailable', opts.operatingPlanNote || 'The current cash observation is untrusted.');
    const packet = currentPeriodActualsPacket(opts);
    const through = cycle && day < cycle.end ? day : cycle && cycle.end;
    const posted = cycle && postedAccountMovements(plan, BILLS_ACCOUNT_ID, { start: cycle.start, through }, opts);
    if (!posted || posted.complete !== true) issue('posted-window-incomplete', 'Posted Bills movements do not cover this pay period completely.');
    if (posted?.movements?.some(row => cashDate && row.date > cashDate)) {
      issue('cash-observation-misaligned', 'Newer posted Bills movements are not proven inside the dated balance.');
    }
    if (!packet || pendingCoverageStatus(packet) !== 'complete') issue('pending-coverage-incomplete', 'Pending cash coverage is incomplete.');
    const budget = cycle ? calendarHouseholdBudget(plan, day, cycle.start, cycle.end, 'active', opts) : null;
    if (!budget || !budget.spentReady || !finite(budget.hold)) issue('household-actuals-incomplete', 'Household target and actual evidence is incomplete.');
    // One card-coverage computation, held for the calendar below so its card
    // minimum rows read the owner's minimumCoverage[] without recomputing it.
    const coverageHolder = cardCoverageHolderFor(plan, day, opts);
    const coverage = probeCardCoverage(plan, day, { ...opts, cardCoverageReuse: coverageHolder });
    if (coverage.status === 'unavailable') issue('card-coverage-unavailable', coverage.reason);
    const incomeState = incomeReconciliationState(plan, day, opts);
    if (incomeState.status === 'unavailable') issue('income-unavailable', incomeState.reason);
    const transactions = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
    const nativeIds = new Set(), byId = new Map(), byRef = new Map();
    for (const tx of transactions) {
      if (!tx || skipSplitParent(tx, packet)) continue;
      const id = tx.id == null ? '' : String(tx.id);
      if (!id || nativeIds.has(id)) issue('posted-window-incomplete', 'A cash transaction identity is missing or duplicated.');
      nativeIds.add(id); byId.set(id, tx);
      if (tx.coverageRef) byRef.set(tx.coverageRef, tx);
      if (tx.accountRole !== 'household-external' && (householdCashLocationId(tx) || isRevolvingCardAccount(tx))
        && (!finite(tx.amount) || !savingsDate(tx.date) || tx.currency?.trim().toLowerCase() !== 'cad'
          || tx.pendingPostedAmbiguous || (tx.pendingPostedDuplicate && !pendingBillReplacement(tx)) || tx.contradictoryEvidence)) {
        issue('cash-evidence-untrusted', 'Transaction dates, CAD units or pending identity are untrusted.');
      }
    }
    // Category refunds and D6 cash consume the same Budget reserve on both paths.
    const supporting = cycle ? householdBudgetSupportingRows(plan, packet, cycle.start, through,
      Object.assign({}, opts, { categoryRefunds: true, includePendingGroupCash: true })) : [];
    const eligibleIds = new Set(supporting.map(({ tx }) => String(tx.id)));
    const eligibleCardRefs = new Set(supporting.filter(({ tx, amount }) => amount > 0 && isRevolvingCardAccount(tx))
      .map(({ tx }) => tx.coverageRef));
    const recon = reconcileCardPurchases(transactions, {
      plan, asOf: day, packet: packet || {}, debts: opts.debts, observedCash: opts.observedCash, cardLiveOverlay: opts.cardLiveOverlay,
    });
    let weeklyFunding = 0, directFunding = 0, cardFunding = 0, pendingBillsHousehold = 0, categoryCardCash = 0, sortedPendingOut = 0;
    let weeklyCardOutside = 0;
    let fundingEventCount = 0;
    const usedCash = new Set();
    const takeFunding = id => {
      if (usedCash.has(id)) { issue('funding-identity-reused', 'One posted cash event cannot fund two household purposes.'); return false; }
      usedCash.add(id); fundingEventCount++; return true;
    };
    for (const mov of posted && posted.movements || []) {
      const tx = byId.get(String(mov.id));
      if (mov.internalTransfer && mov.counterpartAccountId === 'chequing-b') {
        if (takeFunding(String(mov.id))) weeklyFunding = roundCent(weeklyFunding - mov.amount);
      } else if (eligibleIds.has(String(mov.id))) {
        if (takeFunding(String(mov.id))) directFunding = roundCent(directFunding - mov.amount);
      } else if (mov.amount < 0 && tx && isInternalTransferIdentity(tx) && !mov.internalTransfer
        && ['UNKNOWN', 'transfer'].includes(mov.classification)) {
        issue('unpaired-bills-transfer', 'A Bills transfer has no proven destination and funding purpose.');
      } else if (budget?.movedCash?.has(tx)) {
        const cents = budget.movedCash.get(tx).cents;
        if (mov.amount >= 0 || savingsCents(-mov.amount) < cents) issue('cash-evidence-untrusted', 'Other Spending does not match the posted cash debit.');
        else if (takeFunding(String(mov.id))) directFunding = roundCent(directFunding + cents / 100);
      }
    }
    for (const { tx, amount } of supporting) {
      if (tx.pending === true && householdCashLocationId(tx) === BILLS_ACCOUNT_ID) {
        pendingBillsHousehold = roundCent(pendingBillsHousehold + amount);
      }
      if (eligibleCardRefs.has(tx.coverageRef) && coverage.status !== 'unavailable') {
        const annotation = recon.annotations.get(tx.coverageRef);
        if (!annotation || !finite(annotation.remaining)) issue('card-coverage-unavailable', 'Current household card funding is unconfirmed.');
        else categoryCardCash = roundCent(categoryCardCash + annotation.remaining);
      }
    }
    // Only the incumbent reconciler's ready result permits reading these
    // confirmed existing policy allocations. Its native pair/intent validation
    // owns this proof; no date/amount heuristic assigns backfill purpose here.
    if (coverage.status === 'ready') {
      // Under the aggregate rule the reconciler derives these allocations
      // from posted pairs (recon.coveragePolicy); none is read from intent.
      const policy = recon.coveragePolicy || plan.cardPurchaseCoverage;
      const countParts = (record, cashRef, sign) => {
        const leg = byRef.get(cashRef);
        if (!leg || !cycle || leg.date < cycle.start || leg.date > through) return;
        // A Bills leg funds the hold from Bills; a Savings leg funds it from
        // outside Bills. Either way that purchase no longer needs Bills cash.
        // A Weekly leg spends money Bills already sent to Weekly: its held
        // purchases were funded by that transfer (weeklyFunding), and the rest
        // (a minimum, older debt) left the hold, so it comes off weeklyFunding.
        const location = householdCashLocationId(leg);
        const amount = roundCent((record.allocations || []).filter(part => eligibleCardRefs.has(part.purchaseRef))
          .reduce((sum, part) => sum + part.amount, 0));
        if (location === WEEKLY_ACCOUNT_ID && sign === 1) {
          const debit = savingsCents(leg.amount, true);
          if (debit == null) { issue('card-coverage-unavailable', 'A Weekly card payment amount is unconfirmed.'); return; }
          weeklyCardOutside = roundCent(weeklyCardOutside + Math.max(0, Math.abs(debit) / 100 - amount));
          return;
        }
        if (![BILLS_ACCOUNT_ID, DESIGNATED_RESERVE_ID].includes(location)) return;
        if (amount && takeFunding(String(leg.id))) cardFunding = roundCent(cardFunding + sign * amount);
      };
      for (const record of policy && policy.payments || []) countParts(record, record.debitRef, 1);
      for (const record of policy && policy.reversals || []) countParts(record, record.cashCreditRef, -1);
    }
    // Weekly card payments' non-household share reduces the Bills-to-Weekly
    // funding counted against the hold, never below zero: money Bills did not
    // send this cycle is not taken back from the hold.
    if (weeklyCardOutside > 0) weeklyFunding = roundCent(weeklyFunding - Math.min(weeklyCardOutside, Math.max(0, weeklyFunding)));
    for (const tx of transactions) {
      if (tx?.pending !== true || householdCashLocationId(tx) !== BILLS_ACCOUNT_ID || !(tx.amount > 0)) continue;
      const settles = settlesSortedPendingBill(packet, tx);
      if (settles === 'sorted') sortedPendingOut = roundCent(sortedPendingOut + tx.amount);
      if (!eligibleIds.has(String(tx.id)) && tx.pendingMatchingCardPaidBill !== true && !settles) issue('pending-bills-purpose-unconfirmed', 'A pending Bills debit is not assigned to a known remaining cash requirement.');
    }
    const target = budget && finite(budget.hold) ? budget.hold : null;
    const funded = roundCent(weeklyFunding + directFunding + cardFunding);
    const requiredCashFloor = roundCent(pendingBillsHousehold + categoryCardCash);
    const remainingHousehold = target == null ? null : roundCent(Math.max(0, target - funded, requiredCashFloor));
    // Current-cycle category card purchases already enter H. Only uncovered
    // carry / noncategory card bills enter this separate cash term.
    const additionalCardCash = coverage.status === 'ready' && finite(coverage.reservedCash)
      ? roundCent(Math.max(0, coverage.reservedCash - categoryCardCash)) : coverage.status === 'incumbent' ? 0 : null;
    let futureIncome = 0, remainingBills = 0, otherOutflows = sortedPendingOut; // a sorted pending bill payment: out of Bills at posting
    const futureCashKeys = new Set(), evidence = [], coveredMinimums = [], datedCash = [];
    const addCash = (key, amount, kind, source, date) => {
      if (futureCashKeys.has(key)) { issue('future-cash-identity-reused', 'A remaining cash occurrence is duplicated.'); return; }
      futureCashKeys.add(key);
      if (!finite(amount) || amount < 0) { issue('remaining-cash-unknown', 'A remaining cash requirement is unknown.'); return; }
      if (kind === 'income') futureIncome = roundCent(futureIncome + amount);
      else if (kind === 'bill') remainingBills = roundCent(remainingBills + amount);
      else otherOutflows = roundCent(otherOutflows + amount);
      evidence.push({ kind, amount, source });
      if (amount > 0) datedCash.push({ date, amount: kind === 'income' ? amount : -amount });
    };
    // The calendar owns joint household costs, not an account's stock.
    // An explicit other cash payer does not imply a new Bills transfer.
    // A bill's validated fundingAccount is the exception: native validation,
    // expanded events and calendar rows attribute its one cash requirement
    // to Bills, retaining the merchant route separately.
    // Unassigned household costs retain the owner's Bills funding anchor;
    // unknown explicit account ids cannot establish Bills cash attribution.
    const cashAccounts = new Set([...rows, ...(plan?.startingCash?.heldElsewhere || [])].map(row => row?.id));
    const billsCashScope = row => {
      const payer = row && row.payingAccount;
      if (!payer || payer === BILLS_ACCOUNT_ID) return true;
      if (cashAccounts.has(payer)) return false;
      if (row.cardPaid === true) return true; // incumbent card funding/coverage still owns this cash
      issue('remaining-cash-account-unconfirmed', 'The paying account for a remaining cash requirement is unconfirmed.');
      return false;
    };
    const validateNativeRemainingCash = () => {
      if (!cycle) return;
      const represented = representedKeySet(plan, opts, day), observed = representedActualMap(opts);
      const settled = (id, date) => calendarOccurrenceRepresented(represented, observed, id, date);
      // Check eligible native occurrences before expandEvents can omit null,
      // missing or invalid amounts. Only named no-pay/settlement evidence or
      // relief against a valid positive price can establish zero.
      for (const bill of plan.bills || []) {
        if (!billIsHouseholdObligation(bill)) continue;
        if (billNeedsDate(bill)) {
          // A6 (#726): an undated Bills-paid household bill could fall in
          // this cycle (from its earliest possible date), so the remaining
          // cash it needs is unknown, never $0.
          const from = billUndatedEarliest(bill);
          if ((!from || from <= cycle.end) && billsCashScope({ ...bill,
            payingAccount: billCashPayingAccount(bill, plan), cardPaid: isCardPaidBill(bill, plan) })) {
            issue('remaining-cash-unknown', 'A remaining bill date is unknown.');
          }
          continue;
        }
        for (const date of occurrences(bill, cycle.start, cycle.end)) {
          if (settled(bill.id, date) || bill.noPaymentRequiredOn?.includes(date)) continue;
          // ATLAS-075: a scheduled bill is judged on this occurrence's price.
          const unknownHere = billOccurrenceRequirementUnknown(bill, date,
            value => !scheduledInputState(bill, 'bill', value).amountUnknown && finite(value));
          if (!unknownHere && billOccurrenceCashAmount(bill, date) === 0) continue;
          if (!billsCashScope({ ...bill, payingAccount: billCashPayingAccount(bill, plan),
            cardPaid: isCardPaidBill(bill, plan) })) continue;
          if (unknownHere) issue('remaining-cash-unknown', 'A remaining bill amount is unknown.');
        }
      }
      for (const obligation of plan.obligations || []) {
        if (obligation.nonCash) continue;
        const st = {}; CardMinimumContract.statementRows(obligation, occurrences, st);
        if (st.dateUnknown && billsCashScope(obligation)) issue('remaining-cash-unknown', 'A remaining obligation statement date is unknown.');
        for (const occurrence of obligationOccurrences(obligation, cycle.start, cycle.end, cycle.start)) {
          if (settled(obligation.id, occurrence.date) || occurrence.amount === 0) continue;
          if (!billsCashScope(obligation)) continue;
          if (!finite(occurrence.amount) || occurrence.amount < 0) issue('remaining-cash-unknown', 'A remaining obligation amount is unknown.');
        }
      }
      const disabled = new Set(opts.disabled || []);
      const prior = plan.opening?.asOf === day && plan.opening.priorAsOf < day ? plan.opening.priorAsOf : null;
      for (const commitment of plan.commitments || []) {
        const input = scheduledInputState(commitment, 'commitment');
        const date = input.date;
        if (disabled.has(commitment.id) || commitmentSettledBy(commitment, day)
          || commitmentFlexibility(commitment) === 'optional') continue;
        if (!billsCashScope(commitment)) continue;
        if (input.dateUnknown) {
          issue('remaining-cash-unknown', 'A remaining commitment date is unknown.');
          continue;
        }
        if (date > cycle.end
          || date < day && !(prior && date >= prior) || settled(commitment.id, date)) continue;
        if (input.amountUnknown || !finite(commitment.amount)) issue('remaining-cash-unknown', 'A remaining commitment amount is unknown.');
      }
      const incomeOpts = resolveDalePayrollWalk(opts);
      for (const stream of plan.income || []) for (const date of occurrences(stream, day, cycle.end)) {
        if (date <= day || settled(stream.id, date) || incomeDepositAccountId(stream.id) !== BILLS_ACCOUNT_ID) continue;
        let amount = streamAmount(stream, opts, plan);
        const adjustment = typeof incomeOpts.incomeOccurrenceAdjust === 'function'
          ? incomeOpts.incomeOccurrenceAdjust(stream, date, amount) : null;
        if (adjustment?.omit) continue;
        if (adjustment?.amount != null) amount = adjustment.amount;
        if (!finite(amount) || amount < 0) issue('income-unavailable', 'A qualified future income amount is unknown.');
      }
      for (const extra of incomeOpts.additionalIncomeEvents || []) {
        if (extra?.kind !== 'income' || !extra.date || extra.date <= day || extra.date > cycle.end || settled(extra.id, extra.date)
          || incomeDepositAccountId(extra.id) !== BILLS_ACCOUNT_ID) continue;
        if (!finite(extra.amount) || extra.amount < 0) issue('income-unavailable', 'A qualified future income amount is unknown.');
      }
    };
    validateNativeRemainingCash();
    if (cycle) {
      const windows = [{ id: 'bills-closing-active', role: 'active', start: cycle.start, end: cycle.end }];
      const calendar = calendarBillSections(plan, day, { ...opts, periodWindows: windows,
        cardCoverageReuse: coverageHolder });
      for (const row of calendar.bills || []) {
        // A6: an unknown-amount row is judged once, by validateNativeRemainingCash
        // above (the native occurrence scan); it is not a second cash check here.
        if (row.amountUnknown === true) continue;
        if (row.minimumCoverage) coveredMinimums.push({ id: row.id, date: row.date,
          status: row.status === 'PAID' ? 'paid' : 'partial', due: row.minimumCoverage.due,
          covered: row.minimumCoverage.covered, remaining: row.remaining,
          paymentIds: row.minimumCoverage.paymentIds.slice(), source: row.minimumCoverage.source,
          trust: row.minimumCoverage.trust === 'estimated' ? 'estimated' : 'calculated' });
        // H2-8b: a scheduled fee allowance (tdfees) still holds its unspent
        // allowance after a fee posts, exactly as the period view's
        // remainingTotal reads it; being represented does not drop it.
        const feeAllowance = row.scheduledFeeAllowance && Number.isFinite(Number(row.scheduledFeeAllowance.remainingAllowance))
          ? row.scheduledFeeAllowance : null;
        const amount = feeAllowance ? roundCent(Number(feeAllowance.remainingAllowance))
          : Object.hasOwn(row, 'additionalCashRequired') ? row.additionalCashRequired : row.remaining;
        // D2: a fixed bill paid in part is represented for its paid part only;
        // its remainder is still cash Bills must hold.
        if ((row.settlement === 'represented' && !feeAllowance && !Object.hasOwn(row, 'additionalCashRequired')
          && row.partlyPaidRemainder !== true) || row.settlement === 'opening') {
          continue;
        }
        if (amount !== 0 && !billsCashScope(row)) continue;
        if (!['confirmed', 'estimated'].includes(row.confidence) && amount !== 0) {
          issue('remaining-cash-unknown', 'The confidence of a remaining bill cash requirement is unknown.'); continue;
        }
        addCash((row.occurrenceKey || row.id + '@' + row.date), amount, 'bill', 'Forecast.calendarBillSections', row.date);
      }
      const events = expandEvents(plan, day, cycle.end, opts);
      const representedIncome = representedKeySet(plan, opts, day);
      const observedIncome = representedActualMap(opts);
      for (const event of events) {
        if (event.kind === 'income') {
          // H2-8a: route by account first. Income that does not land in Bills (incomeDepositAccountId) can neither
          // add to nor withhold the Bills-only close, on its scheduled day or any other.
          if (incomeDepositAccountId(event.id) !== BILLS_ACCOUNT_ID) continue;
          if (calendarOccurrenceRepresented(representedIncome, observedIncome, event.id, event.date)) continue;
          // Today is already in posted cash or needs the incumbent payday
          // recognition proof. Never add an unrepresented earlier salary.
          if (event.date <= day) {
            if (event.amount > 0) issue('same-day-income-unconfirmed', 'Same-day income is not proven inside the posted Bills observation.');
            continue;
          }
          if (event.notReliedUpon || event.notReliedUponReason) continue;
          if (!['confirmed', 'estimated'].includes(event.confidence)) {
            issue('income-unavailable', 'A future income amount is not qualified by the existing plan.'); continue;
          }
          addCash(event.id + '@' + event.date, event.amount, 'income', 'Forecast.expandEvents', event.date);
        } else if (['commitment', 'reserve'].includes(event.kind) && event.jointCash !== false) {
          const amount = -operatingEventAmount(event);
          if (event.kind === 'commitment' && amount !== 0
            && !billsCashScope((plan.commitments || []).find(row => row.id === event.id) || event)) continue;
          if (amount > 0) addCash(event.id + '@' + event.date, amount, 'other', 'Forecast.expandEvents', event.date);
        }
      }
    }
    const amount = issues.length || cash == null || remainingHousehold == null || additionalCardCash == null ? null
      : roundCent(cash + futureIncome - remainingBills - remainingHousehold - otherOutflows - additionalCardCash);
    const publication = { source: 'Forecast.billsAccountPeriodBalance', scope: 'bills-only', accountId: BILLS_ACCOUNT_ID,
      currency: 'CAD', asOf: day, start: cycle && cycle.start, end: cycle && cycle.end,
      status: amount == null ? 'unavailable' : 'ready', trust: amount == null ? 'unknown' : 'estimated', amount,
      observedCash: cash, observedAsOf: cashDate, futureIncome, remainingBills, otherOutflows,
      ...(coveredMinimums.length ? { coveredMinimums } : {}),
      additionalCardCash, household: { target, funded, remaining: issues.length ? null : remainingHousehold,
        weeklyFunding, directFunding, cardFunding, requiredCashFloor, fundingEventCount,
        basis: 'active-budget-hold-less-observed-bills-funding', trust: 'estimated',
        assumption: 'Current-period household funding fulfills the aggregate period target; category allocation is not established.' },
      accountAssumption: 'Unassigned household outflows follow the owner\'s Bills funding anchor. Explicit other cash payers do not imply a Bills transfer.'
        + ((plan.bills || []).some(b => billFundingAccount(b, plan))
          ? ' Explicit bill fundingAccount attributes the individual planned funding requirement to Bills; merchant payment remains held elsewhere.' : ''),
      issues, reason: issues.length ? issues[0].message : null, evidence,
      provenance: ['Forecast.postedBillsAccountCash', 'Forecast.postedAccountMovements', 'Forecast.householdInternalMovements',
        'Forecast.calendarHouseholdBudget', 'Forecast.reconcileCardPurchases', 'Forecast.cardMinimumState', 'Forecast.expandEvents'],
      grantsSpendPermission: false };
    billsAccountTransactionsByPublication.set(publication, billsAccountLedgerTransactions(packet, cycle, day, posted, opts));
    const outsidePosted = cycle && posted && posted.complete !== true && packet ? postedAccountMovements(plan, BILLS_ACCOUNT_ID, { start: cycle.start, through }, { ...opts, billsOutsideOmission: true }) : null; // #2433: Bills-only proof when every omitted row is outside Bills; the strict `posted` (list, issues) is unchanged
    let newerMovements = false; for (const row of (outsidePosted && outsidePosted.movements) || []) if (cashDate && row.date > cashDate) newerMovements = true;
    // Only this in-memory reading retains the schedule behind its total.
    billsAccountReadingByPublication.set(publication, { observed: observedRows.length > 0, datedCash, sortedPendingOut,
      outsideOmission: outsidePosted && outsidePosted.complete === true ? { newerMovements } : null });
    return publication;
  }

  function billsLocationEffectForMovement(movement) {
    if (!movement) return null;
    const srcBills = movement.sourceAccountId === BILLS_ACCOUNT_ID;
    const dstBills = movement.destinationAccountId === BILLS_ACCOUNT_ID;
    if (srcBills && !dstBills) return 'leaves-bills';
    if (dstBills && !srcBills) return 'enters-bills';
    return null;
  }

  const OPERATING_CASH_EFFECT_NOTES = {
    'stays-in-operating-cash':
      'Still in Current Balance. Not leftover income or leftover spending.',
    'leaves-operating-cash':
      'Left Current Balance into designated savings. Not leftover spending. Household cash is conserved.',
    'enters-operating-cash':
      'Entered Current Balance from designated savings. Not leftover income. Household cash is conserved.',
  };

  const BILLS_LOCATION_EFFECT_NOTES = {
    'leaves-bills':
      'Left BILLS ACCOUNT. Does not change leftover.',
    'enters-bills':
      'Entered BILLS ACCOUNT. Not leftover income. Does not change leftover.',
  };

  // Explanation window is the active payday through the financial
  // as-of, or period end when that is earlier. currentPeriodActuals
  // may start before this payday; pairing still sees those legs.
  // This packet must not attribute an earlier transfer to this payday.
  function operatingCashExplanationWindow(period, asOf) {
    const start = period && financialDate(period.start);
    if (!start) return null;
    const periodEnd = period && financialDate(period.end);
    const asOfDay = financialDate(asOf);
    if (!periodEnd && !asOfDay) return null;
    let through = periodEnd || asOfDay;
    if (periodEnd && asOfDay && asOfDay < periodEnd) through = asOfDay;
    return { start, through };
  }

  function movementInOperatingCashWindow(movement, window) {
    if (!movement || !window) return false;
    const sourceDate = financialDate(movement.sourceDate);
    const destinationDate = financialDate(movement.destinationDate);
    if (!sourceDate || !destinationDate) return false;
    if (sourceDate < window.start || sourceDate > window.through) return false;
    if (destinationDate < window.start || destinationDate > window.through) return false;
    return true;
  }

  function operatingCashExplanation(plan, period, liveCurrentBalance, opts, asOf, publication) {
    if (!period || period.role !== 'active' || period.operatingPlanUnavailable === true) {
      return null;
    }
    if (opts && opts.operatingPlan === 'unavailable') return null;
    const leftover = period.afterHouseholdBudget;
    const operatingCash = liveCurrentBalance != null && isFinite(Number(liveCurrentBalance))
      ? roundCent(liveCurrentBalance) : null;
    const billsCash = postedBillsAccountCash(plan);
    // C5: the same Bills row, when owner-estimated, is never described as posted.
    const billsEstimated = billsCash != null && billsAccountRowEstimated(plan);

    const movements = [];
    const window = operatingCashExplanationWindow(period, asOf);
    const published = householdInternalMovements(plan, opts);
    for (let i = 0; i < published.length; i++) {
      const m = published[i];
      if (!window || !movementInOperatingCashWindow(m, window)) continue;
      const effect = operatingCashEffectForMovement(m, plan);
      if (!effect) continue;
      const billsEffect = billsLocationEffectForMovement(m);
      const sourceLabel = householdCashLocationLabel(plan, m.sourceAccountId);
      const destinationLabel = householdCashLocationLabel(plan, m.destinationAccountId);
      movements.push({
        amount: m.amount,
        date: m.date,
        sourceAccountId: m.sourceAccountId,
        destinationAccountId: m.destinationAccountId,
        sourceLabel,
        destinationLabel,
        tfrReference: m.tfrReference,
        householdIncome: m.householdIncome,
        householdConsumption: m.householdConsumption,
        householdAssetDelta: m.householdAssetDelta,
        operatingCashEffect: effect,
        operatingCashEffectNote: OPERATING_CASH_EFFECT_NOTES[effect],
        billsLocationEffect: billsEffect,
        billsLocationEffectNote: billsEffect ? BILLS_LOCATION_EFFECT_NOTES[billsEffect] : null,
      });
    }
    return {
      leftover: leftover != null && isFinite(Number(leftover)) ? roundCent(leftover) : null,
      leftoverIdentity: 'balance-after-deductions',
      leftoverLabel: 'Balance After Deductions',
      leftoverNote: 'Amount remaining from this pay period\'s Income after assigned bills and the Household Budget hold. Not posted cash in BILLS ACCOUNT or WEEKLY SPENDING. Money moved to Savings is still household money.',
      operatingCash,
      operatingCashIdentity: publication && publication.status === 'planned-dale-payday'
        ? 'planned-dale-payday'
        : 'posted-planning-hub',
      operatingCashLabel: 'Current Balance',
      operatingCashNote: publication && publication.note
        ? publication.note
        : 'Posted BILLS ACCOUNT (planning hub) only. Not Weekly, not Savings, not Balance After Deductions.',
      billsCash,
      billsCashIdentity: 'posted-bills-account',
      billsCashLabel: 'BILLS ACCOUNT',
      billsCashNote: billsEstimated
        ? 'Estimated BILLS ACCOUNT balance — the bank feed did not return this account. Not provider-confirmed.'
        : 'Posted cash currently in BILLS ACCOUNT. Same contract as Current Balance.',
      sameContract: false,
      leftoverSameAsBillsCash: false,
      movements,
    };
  }

  // Two payday-cycle waterfalls: this Seaspan payday through the day

  // before the next, then the next payday through the day before the
  // following one.
  // Payday balance (`available` / `incomeTotal`) stays the pay-period
  // planning income identity (Dale + Amanda + recognized Other Income).
  // Received-vs-live and not-relied-upon are settlement status: they do
  // not drop an income row from Payday balance.
  // Owner 2026-09-21: the household-facing remaining is Balance After
  // Deductions, an income-led planning remainder:
  //   displayed period income
  //   − assigned period bills
  //   − Household Budget hold
  // The payday-boundary opening is not a term. Current Balance is posted
  // chequing-a / BILLS ACCOUNT only. Cross-account spending still feeds
  // Household Budget. Fail closed when income or assigned bills are
  // unavailable; do not require a payday-boundary opening to publish
  // this remainder, and do not substitute pooled A+B cash.
  // paydayAllocation.runningLeftover remains the current-cash allocation
  // chain (what current cash must do). It is not Balance After Deductions.
  // The next period opens from this period's cash projected ending
  // (payday-boundary leftover when that opening is known), or from the
  // walk's start-of-day cash on that payday — never from Balance After
  // Deductions, which is not a cash stock.

  // Opening for the cash walk / next-period Q01 comes from a recorded
  // paydaySnapshot first, else payday-morning cash only when as-of is
  // that payday and live overlay has not already advanced, else a
  // completeness-proven household-cash walk
  // (`Forecast.establishPaydaySnapshot`) — never today's live posted
  // cash, never a mid-period cutover-opening, never a transfer-history
  // total, never chequing-a posted-balance-observed-on-household-date,
  // and never a scheduled-only reconstruction that assumes unscheduled
  // gap spending was zero. A cutover-opening is payday-boundary only
  // when its as-of is the period start. The payday-boundary opening is
  // posted Chequing A (BILLS) plus Chequing B (WEEKLY), including a
  // negative Weekly carry. That cash opening is not Current Balance and
  // is not a Balance After Deductions term. incomeAdded is the period
  // income not already inside that opening and is not the published
  // Payday balance. The Bills step subtracts the authoritative period
  // bill load assigned against that frozen snapshot, including
  // subsequently PAID rows that are not already inside the opening.
  // Paid/remaining is settlement disclosure. Household Budget uses the
  // same spendingCycle window. Owner 2026-09-04: that hold is
  // Σ max(planned, actual) for planned categories plus Other Spending
  // actual. Remaining-only leftover and planned-plus-actual are both
  // wrong. Owner 2026-09-26: a role-future window also includes
  // other-spend futurePayPeriodReserve once. Current and lookback do
  // not. That reserve is not the $800/month Road Ahead target.
  // Current Balance has one publisher. When paydayAllocation carries
  // currentBalancePublication, that amount is the figure, including a
  // deliberate null when a pre-payday BILLS base cannot be proved. Do not
  // refill that null from a same-day posted row.
  function publishedCurrentBalanceAmount(plan, alloc) {
    const publication = alloc && alloc.currentBalancePublication;
    if (publication) {
      const amount = Number(publication.amount);
      return publication.amount != null && isFinite(amount) ? roundCent(amount) : null;
    }
    if (alloc && alloc.liveCurrentBalance != null && isFinite(Number(alloc.liveCurrentBalance))) {
      return roundCent(alloc.liveCurrentBalance);
    }
    return postedBillsAccountCash(plan);
  }

  // Owner rule name for aggregate card coverage (docs/proof/CARD_PURCHASE_COVERAGE.md).
  const CARD_COVERAGE_AGGREGATE_RULE = 'aggregate-per-card-per-pay-period';
  // One evidence-qualified purchase/payment ledger. The historical API name
  // is retained for #491's consumer; it now covers mapped revolving cards.
  // A provider payment proves movement, never household allocation intent.
  // Listed once (lead ruling, ATLAS LEAD 11, 2026-11-19). A card-ledger
  // "which card did this pay?" row remembers its packet transaction privately
  // (never published), so a pay period can drop the rows its own Budget To
  // confirm already holds: the period's actual held rows are the one
  // authority, never a recomputation. The trust and estimate basis still read
  // every unconfirmed row, so no tag moves; a row the held list does not hold
  // (Savings, an earlier pay period) keeps its question.
  const COVERAGE_ROW_TRANSACTION = new WeakMap();
  function coverageRowFor(row, tx) {
    if (tx && tx.id != null) COVERAGE_ROW_TRANSACTION.set(row, String(tx.id));
    return row;
  }
  function coverageListedOnce(coverage, heldRows) {
    if (!coverage || coverage.trust !== 'estimated' || !Array.isArray(coverage.toConfirm)
      || !Array.isArray(heldRows) || !heldRows.length) return coverage;
    const held = new Set(heldRows.filter(row => row && row.id != null).map(row => String(row.id)));
    const listed = coverage.toConfirm.filter(row => row && row.basis === CARD_DESTINATION_ESTIMATE_BASIS
      && held.has(COVERAGE_ROW_TRANSACTION.get(row)));
    if (!listed.length) return coverage;
    return Object.assign({}, coverage, { toConfirmListedUnderHeld: listed.length,
      toConfirm: coverage.toConfirm.filter(row => !listed.includes(row)) });
  }
  function visaPaymentReconciliation(transactions, opts) {
    return reconcileCardPurchases(transactions, opts).publication;
  }
  // The debits card coverage paired, by their "card payment: <card>" note,
  // with a posted TD PAYMENT - THANK YOU credit on that card. The observer
  // reads this once to qualify a noted debit as minimum-payment evidence; the
  // pairing itself stays card coverage's (one authority).
  function cardNotePaymentReceipts(transactions, opts) {
    return reconcileCardPurchases(transactions, opts).notedCreditPairs || [];
  }

  // The private identity bridge never leaves Forecast. No merchant, amount,
  // date or page-side comparison is allowed to assign coverage to a purchase.
  function cardCoverageAnnotation(tx, coverage) {
    const row = coverage && coverage.annotations.get(tx.coverageRef);
    return row || { status: 'unconfirmed', remaining: null, accountLabel: 'Credit card' };
  }

  // The card ledger's closed set of reasons an unreconciled card payment row
  // may publish, with the one line the page prints for each (lead, 2026-11-19;
  // #1416). Any other reason publishes as 'payment-reason-unavailable', so the
  // page never receives a code it has no line for. Each line states the row's
  // state only; none claims a payment is settled or verified.
  const CARD_PAYMENT_REASONS = Object.freeze({
    'payment-intent-unconfirmed': 'Link the Bills debit and confirm which purchases this payment covers. Amount and timing do not prove its purpose.',
    'payment-reason-unavailable': 'Atlas cannot say why this payment is unmatched, so it is applied to no purchase.',
  });
  function cardPaymentPublishedReason(row) {
    if (row.status === 'reconciled') return row.reason || null;
    return Object.hasOwn(CARD_PAYMENT_REASONS, row.reason || '') ? row.reason : 'payment-reason-unavailable';
  }
  function visaPaymentPublication(row) {
    return row ? { id: row.id, date: row.date, accountLabel: row.accountLabel,
      status: row.status, reason: cardPaymentPublishedReason(row), amount: row.amount,
      backfill: row.backfill, cardPayment: row.cardPayment, otherPurpose: row.otherPurpose || null,
      purchases: (row.purchases || []).map(p => ({ date: p.date, amount: p.amount, categoryLabel: p.categoryLabel })) } : null;
  }
  // PA-4 (adopted packet #787 6526949494; Atlas classification 6527529634):
  // a card hold whose only causes are unresolved MATCHING (an unconfirmed
  // coverage opening, an unconfirmed payment/credit purpose, or a single
  // known Bills balance below the matching-derived reserve) may feed an
  // estimated planning projection. Missing amounts or history, an
  // unavailable card minimum, or an absent/invalid/unknown Bills balance
  // stay hard holds. Verified coverage and available-now are unchanged.
  // Lead dispatch 2026-11-18 (Dale): card coverage published as an estimate
  // because one or more card payments' destination card is unconfirmed.
  const CARD_DESTINATION_ESTIMATE_BASIS = 'card-payment-destination-unconfirmed';
  // Lead dispatch 2026-11-18 (Dale, stop 2): a posted card credit whose
  // purpose is unconfirmed is counted as neither payment nor refund.
  const CARD_CREDIT_PURPOSE_ESTIMATE_BASIS = 'card-credit-purpose-unconfirmed';
  // A posted card payment credit with no household cash leg (its source is
  // unconfirmed) is counted toward no card (lead dispatch 2026-11-18, Dale).
  const CARD_PAYMENT_SOURCE_ESTIMATE_BASIS = 'card-payment-source-unconfirmed';
  // More than one kind at once.
  const CARD_ROWS_ESTIMATE_BASIS = 'card-coverage-rows-unconfirmed';
  // A verified Bills balance can be insufficient to fund the card reserve.
  const CARD_BILLS_SHORTFALL_ESTIMATE_BASIS = 'card-bills-backing-shortfall';
  const CARD_BILLS_NOTE_ESTIMATE_BASIS = 'card-bills-note-first-evidence';
  const CARD_BILLS_SHORTFALL_ESTIMATE_REASON = 'Budget funding schedule unavailable.';
  // Hold both possible purchase-twin debits unpaid; the reason is the existing funding-schedule line.
  const CARD_PURCHASE_TWIN_ESTIMATE_BASIS = 'card-purchase-replacement-unresolved';
  const CARD_PURCHASE_TWIN_ESTIMATE_REASON = CARD_BILLS_SHORTFALL_ESTIMATE_REASON;
  // Strict estimates show cautious figures without authorizing spending or funding proposals.
  const CARD_STRICT_ESTIMATE_REASONS = Object.freeze({
    [CARD_BILLS_NOTE_ESTIMATE_BASIS]: 'The Bills debit already counts as the payment. Funding proposals that need an updated issuer balance are unavailable.',
    [CARD_BILLS_SHORTFALL_ESTIMATE_BASIS]: CARD_BILLS_SHORTFALL_ESTIMATE_REASON,
    [CARD_PURCHASE_TWIN_ESTIMATE_BASIS]: CARD_PURCHASE_TWIN_ESTIMATE_REASON,
  });
  function cardStrictEstimateBasis(coverage) {
    return !!coverage && Object.hasOwn(CARD_STRICT_ESTIMATE_REASONS, coverage.estimateBasis || '');
  }
  // No action prompts under a strict estimate or an unresolved replacement hold.
  function cardCoverageNoAdvice(coverage) {
    return cardStrictEstimateBasis(coverage) || (!!coverage && coverage.status === 'unavailable'
      && (coverage.issues || []).some(row => row?.code === 'coverage-replacement-ambiguous'));
  }
  // One fixed reason per unconfirmed card-payment or credit basis.
  const CARD_ESTIMATE_REASONS = Object.freeze({
    [CARD_DESTINATION_ESTIMATE_BASIS]: 'A card payment left a household account but its card is not confirmed, so it is applied to no card and every card purchase stays reserved as if unpaid.',
    [CARD_CREDIT_PURPOSE_ESTIMATE_BASIS]: 'A card credit is not confirmed as a payment or a refund, so it is counted as neither and every card purchase stays reserved as if unpaid.',
    [CARD_PAYMENT_SOURCE_ESTIMATE_BASIS]: 'A card payment reached a card but where it came from is not confirmed, so it counts toward no card and every card purchase stays reserved as if unpaid.',
    [CARD_ROWS_ESTIMATE_BASIS]: 'More than one card payment or credit is not confirmed, so none of them counts toward any card and every card purchase stays reserved as if unpaid.',
  });
  // The ledger reading (A3 step 6b): public/forecast-ledger-reading.js. It loads before the Savings and card
  // purchase matching modules, which look two of its readers up when they load.
  const {
    heldOutflowCycleSpend, postedUnassignedCashIds, pendingPostedDuplicateIdSet, pendingHoldReleases, heldOutflowReader,
    budgetSupportingRowSink, classifyCurrentPeriodTransactionCore, sumCategoryActuals, groupedRefundShare, pairHouseholdInternalMovements, householdRowSpent, ownerAllowanceListing, provenPendingSavingsMoves,
  } = registry.useModule(typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./forecast-ledger-reading') : root.ForecastLedgerReading);
  classifyCurrentPeriodTransaction.postedUnassignedCashIds = postedUnassignedCashIds;

  const {
    OWNER_PAID_SOURCE, SAVINGS_LEDGER_SOURCE, budgetSavingsCashSeed, savingsCents,
    savingsClosingProjection, savingsCombinedPolicy, savingsCommitmentTaggedSpend,
    savingsDailyBackingContexts, savingsDailyFunding, savingsDailyReserveContexts, savingsDate,
    savingsEarmarksEnabled, savingsEarmarksState, savingsFundingTimeline, savingsGoal,
    savingsInventory, savingsInventoryWithCommitmentCost, savingsItemCycleSpend, savingsItemLedger,
    savingsItemMember, savingsItemMembership, savingsLedgerEntry, savingsLedgerNamedIds,
    savingsLedgerOnlyIndexes, savingsLinkTarget, savingsPlannedRequirements, savingsPolicyBacking,
    savingsProjectedTopUp, savingsReliefIndex, savingsScheduleAgreesWithTopUp, savingsScheduleWithheld,
    savingsCommitmentId, savingsOccurrenceCutoff,
    savingsStillToFund, savingsTaggedSpendFact, savingsTaggedTalliesFor,
  } = registry.useModule(typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./forecast-savings') : root.ForecastSavings);

  // A display projection of current facts, built inside the qualified refresh
  // worker. The server joins the prior projection using its private attestation.
  // It returns dated transaction lists, never inputs to Forecast or Budget totals.
  savingsLinkTarget.taggedDisplay = function (data, advice) {
    const plan = data?.plan, asOf = budgetAsOf(data);
    const packet = data?.liveOverlay?.currentPeriodActuals;
    const { tagged, tallies } = savingsTaggedTalliesFor(plan, asOf, packet) || {};
    if (!tagged || !advice) return null;
    const publication = savingsFundingPublication(advice.savingsFunding, { asOf, advice });
    const current = advice.payPeriodViews.find(view => view.timelineRole === 'current');
    if (!publication || !current || current.capturedClose) return null;
    const candidates = [...publication.rows, ...(publication.backing?.items || []), ...(publication.unresolved || [])];
    const rows = [];
    for (const row of candidates) {
      const spend = row.commitmentCost?.taggedSpend;
      if (!spend || candidates.filter(other => other.key === row.key).length !== 1) continue;
      const members = [...(row.members || [row.key])].sort();
      if (new Set(members).size !== members.length) continue;
      const links = tagged.links.filter(link => members.includes(link.occurrenceKey) || link.goalKey === row.key);
      if (!links.length || links.some(link => link.status !== 'linked' || !members.includes(link.occurrenceKey))) continue;
      const scope = links.map(({ ref, goalKey, occurrenceKey, effectiveFrom, effectiveThrough }) =>
        ({ ref, goalKey, occurrenceKey, effectiveFrom, effectiveThrough })).sort((a, b) => a.ref.localeCompare(b.ref));
      const coverageGap = spend.status === 'withheld' && links.every(link => tallies.get(link.occurrenceKey)?.coverageIncomplete);
      rows.push({ key: row.key, members, scope, coverageGap, spend: spend.status === 'known' ? spend : null,
        ...savingsLinkTarget.rowEvidence(data, current, publication, row, scope) });
    }
    return { asOf, version: packet.savingsLinks.version, anchorRevision: packet.savingsLinks.anchorRevision, rows };
  };
  // Renderers may use a dated display row only to fill its own withheld tally.
  savingsLinkTarget.displaySpend = function (row, asOf, overlay) {
    const current = row?.commitmentCost?.taggedSpend;
    const retained = overlay?.retainedSavingsSpend;
    const links = overlay?.currentPeriodActuals?.savingsLinks;
    if (current?.status !== 'withheld' || !Array.isArray(retained?.rows) || retained.version !== links?.version
        || retained.anchorRevision !== links?.anchorRevision) return current;
    const members = [...(row.members || [row.key])].sort();
    const matching = retained.rows.filter(entry => entry.key === row.key && entry.members.length === members.length
      && entry.members.every((key, i) => key === members[i]) && savingsDate(entry.asOf)
      && entry.asOf <= asOf && entry.spend?.status === 'known');
    return matching.length === 1 ? { ...matching[0].spend, retainedAsOf: matching[0].asOf } : current;
  };


  // Give the card purchase matcher the incumbent Forecast helpers and policy constants.
  const reconcileCardPurchases = registry.useModule(typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./forecast-card-purchase-matching') : root.ForecastCardPurchaseMatching);
  classifyCurrentPeriodTransaction.payDownCardInterest = reconcileCardPurchases.payDownCardInterest;

  // The planned close's reason for each basis.
  const CARD_CLOSE_REASONS = Object.freeze({
    [CARD_BILLS_SHORTFALL_ESTIMATE_BASIS]: CARD_BILLS_SHORTFALL_ESTIMATE_REASON,
    [CARD_PURCHASE_TWIN_ESTIMATE_BASIS]: CARD_PURCHASE_TWIN_ESTIMATE_REASON,
    [CARD_DESTINATION_ESTIMATE_BASIS]: 'A card payment\'s card is not confirmed, so it is applied to no card and card purchases stay reserved.',
    [CARD_CREDIT_PURPOSE_ESTIMATE_BASIS]: 'A card credit is not confirmed as a payment or a refund, so it is counted as neither and card purchases stay reserved.',
    [CARD_PAYMENT_SOURCE_ESTIMATE_BASIS]: 'A card payment\'s source is not confirmed, so it counts toward no card and card purchases stay reserved.',
    [CARD_ROWS_ESTIMATE_BASIS]: 'More than one card payment or credit is not confirmed, so none counts toward any card and card purchases stay reserved.',
  });
  // The trust a figure built on this card coverage may carry: 'estimated'
  // while a payment's destination card is unconfirmed, else 'calculated'.
  // Dale, 2026-11-18 ("instead of an estimated tag show the last update
  // date"): a figure whose ONLY estimate cause is card coverage publishes
  // this cause, so the page can show the bank data's date in place of the
  // estimate word. The trust itself is unchanged (still 'estimated').
  // withoutCard is the same figure's trust with the card term removed.
  // The one cause code the page reads (Forecast.CARD_ESTIMATE_CAUSE).
  const CARD_ESTIMATE_CAUSE = 'card-coverage';
  function cardEstimateCause(coverage, trust, withoutCard) {
    return !cardStrictEstimateBasis(coverage)
      && trust === 'estimated' && withoutCard === 'calculated' ? CARD_ESTIMATE_CAUSE : null;
  }
  // The closed estimate basis of an estimated, ready card coverage, for every
  // consumer outside Forecast (assistant packet, operating answer): its own
  // basis when recognised, else the combined one; null when not estimated.
  function cardCoverageEstimateBasis(coverage) {
    if (!coverage || coverage.status !== 'ready' || coverage.trust !== 'estimated') return null;
    if (cardStrictEstimateBasis(coverage)) return coverage.estimateBasis;
    return Object.hasOwn(CARD_ESTIMATE_REASONS, coverage.estimateBasis || '')
      ? coverage.estimateBasis : CARD_ROWS_ESTIMATE_BASIS;
  }
  function cardCoverageTrust(coverage) {
    return coverage && coverage.status === 'ready' && coverage.trust === 'estimated' ? 'estimated' : 'calculated';
  }
  const CARD_MATCH_ISSUES = new Set(['coverage-opening-unconfirmed',
    'coverage-payment-or-credit-purpose-unconfirmed', 'coverage-bills-backing-unconfirmed']);
  function cardMatchOnlyHold(plan, coverage) {
    if (!coverage || coverage.status !== 'unavailable' || coverage.cardMinimumPayments) return false;
    const codes = (coverage.issues || []).map(issue => issue && issue.code);
    if (!codes.length || !codes.every(code => CARD_MATCH_ISSUES.has(code))) return false;
    if (codes.includes('coverage-bills-backing-unconfirmed')) {
      const bills = (plan?.startingCash?.breakdown || []).filter(row => row && row.id === BILLS_ACCOUNT_ID);
      if (bills.length !== 1 || typeof bills[0].value !== 'number' || !Number.isFinite(bills[0].value)
        || savingsCents(bills[0].value, true) == null || bills[0].unknown === true
        || [bills[0].confidence, bills[0].status].some(tag => tag != null
          && !['verified', 'confirmed', 'calculated', 'estimated'].includes(tag))) return false;
    }
    return true;
  }
  // Atlas 6538656590 (8): the below-reserve branch is soft for an estimate
  // only after S1 Bills stock qualification (recommend's qualified operating
  // cash, equal to the opening row). Absent or unequal support stays hard.
  function cardMatchEstimateEligible(plan, coverage, opts) {
    if (!cardMatchOnlyHold(plan, coverage)) return false;
    if (!(coverage.issues || []).some(issue => issue && issue.code === 'coverage-bills-backing-unconfirmed')) return true;
    const stock = opts && opts.s1BillsStockQualifiedCents;
    const bills = (plan.startingCash.breakdown || []).find(row => row && row.id === BILLS_ACCOUNT_ID);
    return Number.isSafeInteger(stock) && stock === savingsCents(bills.value, true);
  }
  // PA-4a-2b (Astra #787 6534140193 §1-2; Atlas 6531287856): under an eligible
  // card-MATCHING-only hold, a current-cycle card purchase inside H has not
  // left Bills cash unless a qualified settlement shows it. The remaining
  // household requirement relieves each row by its cash spending only
  // (the incumbent pooled scope otherwise unchanged), less qualified card
  // settlements F. With no qualified settlement evidence at all, complete
  // card coverage history establishes F = 0. A reconciled payment's confirmed
  // allocation to a purchase inside H is Bills funding of that purchase: its
  // cash already left the observed stock, so it relieves H once and is never
  // a second future debit. Any other unresolved payment, a reversal, or an
  // unidentifiable row leaves F, and so the requirement, unknown (null).
  // Atlas 6538656590 (6): an unresolved payment/credit is excluded from F only
  // when its card is unambiguous and holds no purchase inside H at all.
  // Atlas #787 6538656590 (1): a remaining scheduled card payment whose
  // possible overlap with this remaining H could change D, with no evidence
  // qualifying that overlap, leaves the requirement unknown. A payment row
  // whose card is a different, unambiguous card is disjoint and stays numeric;
  // one with no card identity is ambiguous and holds.
  // PA-4a-2b option (b) (Atlas #812 6540159717; Muse 6540609418): ONE
  // qualified result per accounting basis. `basis.rows` are exactly the rows
  // the consuming expression deducts (its own billBelongsOnPaydayWaterfall
  // membership, never a date approximation). `basis.kind` is 'cutover' (the
  // observed-stock S1 seed and the Savings walks: posted settlements are
  // already in the stock) or 'close' (the original-snapshot planned close:
  // posted settlements after the snapshot are period cash flows). Every
  // unsuccessful path returns status 'unknown' with its reason; only
  // 'qualified' may be published or carried.
  function cardMatchQualification(plan, coverage, budget, basis, opts) {
    const unknown = reason => ({ status: 'unknown', reason, remainingCents: null });
    if (!cardMatchEstimateEligible(plan, coverage, opts)) return unknown('card-hold-not-matching-only');
    if (!budget || !Array.isArray(budget.items)) return unknown('household-budget-unavailable');
    const rows = (basis && basis.rows) || [];
    const kind = basis && basis.kind;
    if (kind !== 'cutover' && kind !== 'close') return unknown('basis-unavailable');
    const obligations = new Map(((plan && plan.obligations) || []).filter(o => o && o.id).map(o => [o.id, o]));
    const cardPaymentRow = row => {
      const source = row && row.kind === 'obligation' ? obligations.get(billRowObligationId(row)) : null;
      return source && (source.effect === 'payment' || source.debtId != null) ? source : null;
    };
    // Each recon row is classified from its own packet transaction with the
    // reconciler's predicate (accountRole or a known card id) and one
    // unambiguous account identity. A row that cannot be traced holds.
    const packet = currentPeriodActualsPacket(opts || {});
    const transactions = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
    const byId = new Map();
    for (const tx of transactions) {
      if (!tx || tx.id == null) continue;
      const id = String(tx.id);
      byId.set(id, byId.has(id) && JSON.stringify(byId.get(id)) !== JSON.stringify(tx) ? null : tx);
    }
    const rowSource = r => {
      const tx = r && r.id != null ? byId.get(String(r.id)) : null;
      const ids = tx ? [tx.atlasAccountId, tx.accountId, tx.account].filter(id => id != null && id !== '') : [];
      if (!tx || !ids.length || ids.some(id => String(id) !== String(ids[0]))) return null;
      return { tx, account: String(ids[0]), card: isRevolvingCardAccount(tx),
        ref: tx.coverageRef == null ? null : String(tx.coverageRef) };
    };
    // heldRefs: each held card purchase reference and how many held recon
    // rows own it, under the same row-source validation and pending-twin
    // exclusion as the remaining-requirement loop below.
    const heldCards = new Set(), heldRefs = new Map();
    for (const row of budget.items) for (const r of (row && row.recon) || []) {
      if (r && r.pendingAmountEstimated === true) return unknown('household-budget-unavailable');
      if (!r || (r.pendingPostedDuplicate === true && r.pending === true)) continue;
      const source = rowSource(r);
      if (!source) return unknown('household-row-untraceable');
      if (source.card) heldCards.add(source.account);
      if (source.card && source.ref != null) heldRefs.set(source.ref, (heldRefs.get(source.ref) || 0) + 1);
    }
    const policy = plan && plan.cardPurchaseCoverage;
    // The matching-only estimate reads explicit records; an aggregate-rule
    // hold has none to qualify, so it stays a hard hold.
    if (policy && policy.rule === CARD_COVERAGE_AGGREGATE_RULE) return unknown('card-aggregate-coverage-held');
    if (policy && (policy.reversals || []).length) return unknown('card-reversal-unqualified');
    const records = policy && Array.isArray(policy.payments) ? policy.payments : [];
    const unresolved = (coverage.issues || [])
      .filter(issue => issue && issue.code === 'coverage-payment-or-credit-purpose-unconfirmed').length;
    // The incumbent reconciler's own diagnostic pass (identity and conflict
    // checks) is the only evidence read here; no date/amount heuristic
    // assigns settlement purpose or card identity.
    const diag = records.length || unresolved ? reconcileCardPurchases(transactions,
      { plan, asOf: financialDate(opts && opts.asOf || coverage.asOf), packet: packet || {}, debts: opts && opts.debts,
        paymentDiagnostics: true }) : null;
    if (diag && (!diag.paymentAllocations || JSON.stringify((diag.publication.issues || []).map(i => i.code))
      !== JSON.stringify((coverage.issues || []).map(i => i && i.code)))) return unknown('card-diagnostic-mismatch');
    if (unresolved) {
      // Atlas 6538656590 (6): each unresolved row raises one issue. Every one
      // must be an unpaired card-side credit whose own card is unambiguous
      // and holds no H purchase.
      const byRef = new Map();
      for (const tx of transactions) {
        if (tx && tx.coverageRef != null) byRef.set(String(tx.coverageRef),
          byRef.has(String(tx.coverageRef)) ? null : tx);
      }
      let proved = 0;
      for (const [ref, verdict] of diag.paymentAllocations) {
        if (!verdict || verdict.status === 'reconciled') continue;
        const tx = byRef.get(String(ref));
        const ids = tx ? [tx.atlasAccountId, tx.accountId, tx.account].filter(id => id != null && id !== '') : [];
        if (!tx || !ids.length || ids.some(id => String(id) !== String(ids[0]))
          || !isRevolvingCardAccount(tx) || heldCards.has(String(ids[0]))) return unknown('card-payment-purpose-unresolved');
        proved += 1;
      }
      if (proved !== unresolved) return unknown('card-payment-purpose-unresolved');
    }
    // Qualified settlements: their allocations (F) and the deducted rows their
    // own debit leg represents (identity across any card or bill shape).
    // Atlas 6541992380 (2): linkage is lossless and order-independent. Each
    // occurrence keeps the full set of distinct debit identities that
    // represent it; an exact duplicate entry adds no identity.
    const representedBy = new Map();
    for (const entry of (packet && packet.representedActuals) || []) {
      if (!entry || entry.transactionId == null) continue;
      const key = entry.id + '@' + entry.date;
      if (!representedBy.has(key)) representedBy.set(key, new Set());
      representedBy.get(key).add(String(entry.transactionId));
    }
    // Atlas 6542560178 (4): the occurrences each debit identity claims. A
    // settlement debit claimed by more than one occurrence cannot be
    // attributed once on either basis.
    const claimedBy = new Map();
    for (const [key, ids] of representedBy) for (const id of ids) {
      if (!claimedBy.has(id)) claimedBy.set(id, new Set());
      claimedBy.get(id).add(key);
    }
    // Atlas 6541992380 (1): on the close basis, whether the opening already
    // holds each settlement's cash is part of the basis. (3)/Q6: a non-H
    // share leaving after the opening is outside the scoped plan, so the
    // close may stand but its cash carry has no inspectable term.
    const openingAsOf = kind === 'close' ? basis.openingAsOf : null;
    if (kind === 'close' && !savingsDate(openingAsOf)) return unknown('basis-unavailable');
    // Atlas 6542560178 (3): a cutover-walk opening with no gap is the plan's
    // dated reading itself, not a reconstructed morning stock, so it may
    // already hold same-day posted cash.
    const zeroGapWalk = kind === 'close' && basis.openingSource === 'cutover-walk'
      && plan && plan.opening && plan.opening.asOf === openingAsOf;
    let carryReason = null;
    const settled = new Map();
    for (const record of records) {
      const verdict = record && diag.paymentAllocations.get(record.creditRef);
      if (!verdict || verdict.status !== 'reconciled' || verdict.kind !== 'payment') return unknown('card-settlement-unqualified');
      const parts = Array.isArray(record.allocations) ? record.allocations : [];
      const debit = transactions.filter(tx => tx && tx.coverageRef != null && String(tx.coverageRef) === String(record.debitRef));
      if (debit.length !== 1 || debit[0].id == null || !savingsDate(debit[0].date)) return unknown('card-settlement-unqualified');
      let alloc = 0, heldAlloc = 0;
      for (const part of parts) {
        const cents = part && savingsCents(part.amount);
        if (!part || part.purchaseRef == null || cents == null || cents <= 0) return unknown('card-settlement-unqualified');
        settled.set(String(part.purchaseRef), (settled.get(String(part.purchaseRef)) || 0) + cents);
        alloc += cents;
        const owners = heldRefs.get(String(part.purchaseRef)) || 0;
        // Ambiguous ownership cannot be attributed to H exactly once.
        if (owners > 1) return unknown('card-settlement-unqualified');
        if (owners === 1) heldAlloc += cents;
      }
      const debitCents = savingsCents(debit[0].amount, true);
      if (debitCents == null || Math.abs(debitCents) < alloc) return unknown('card-settlement-unqualified');
      // Only allocations to purchases this hold contains fund H. Everything
      // else (prior debt, purchases before the cycle or outside any budget
      // row) left Bills outside the scoped plan.
      const outsideH = Math.abs(debitCents) - heldAlloc;
      if (kind === 'close') {
        const day = debit[0].date;
        const inOpening = day < openingAsOf ? true : day > openingAsOf ? false
          : openingMayHoldSameDayCash(basis.openingSource) || zeroGapWalk ? null : false;
        // Ambiguous inclusion changes the close whenever the debit funds H.
        if (inOpening === null && heldAlloc > 0) return unknown('card-settlement-opening-ambiguous');
        // Known inclusion: the unreduced hold would deduct the funded H a
        // second time, and no qualified term restores it.
        if (inOpening === true && heldAlloc > 0) return unknown('card-settlement-opening-included');
        if (inOpening !== true && outsideH > 0) carryReason = 'card-settlement-carry-unreconciled';
      }
      // A deducted row represented by any of this settlement's debit
      // identities (one row or several) holds on either basis. Cutover: the
      // stock already holds this cash, so the row would be paid twice.
      // Original-snapshot close (pre-review of 0a152542): the row could be
      // counted in B and in unreduced H, and no inspectable term in the
      // published close identity carries a restoration, so the close is
      // unknown rather than adjusted. Unrepresented, the settlement's H share
      // is inside H and its non-H share is outside the scoped plan (Q6 above).
      if ((claimedBy.get(String(debit[0].id)) || new Set()).size > 1 || rows.some(row => {
        const ids = representedBy.get(row.id + '@' + row.date);
        return ids != null && ids.has(String(debit[0].id));
      })) return unknown('card-settlement-overlap-unresolved');
    }
    // Atlas Q3/C3 (6540253159; Muse 6540609418 requirement 3): the
    // accounting horizon decides overlap. A held-card (or card-less) payment
    // obligation with any occurrence after the as-of could pay purchases in
    // remaining H in a dependent later period; nothing qualifies that, so it
    // holds. A once-only payment dated before the as-of is judged by rows.
    if (heldCards.size) for (const o of (plan && plan.obligations) || []) {
      if (!o || !(o.effect === 'payment' || o.debtId != null)) continue;
      if (o.debtId != null && !heldCards.has(String(o.debtId))) continue;
      const asOf = financialDate(opts && opts.asOf || coverage.asOf);
      if (o.frequency === 'once' && savingsDate(o.date) && o.date < asOf) continue;
      // lastDue bounds the original cadence, not an issuer's statement replacement.
      if (o.frequency !== 'once' && asOf && savingsDate(o.lastDue) && o.lastDue < asOf) {
        const st = {};
        const after = CardMinimumContract.statementRows(o, occurrences, st).some(record => record.dueDate >= asOf) || st.rowInvalid || st.dateUnknown
          || [...st.invalid.values()].some(item => !item.dueDate || item.dueDate >= asOf);
        if (!after) continue;
      }
      return unknown('card-payment-overlap-unresolved');
    }
    // Atlas 6538656590 (1) on the consuming basis: a deducted held-card (or
    // card-less) payment row not represented by a qualified settlement could
    // overlap remaining H; nothing qualifies that overlap, so it holds.
    if (heldCards.size) for (const row of rows) {
      const source = cardPaymentRow(row);
      if (source && (source.debtId == null || heldCards.has(String(source.debtId)))) {
        return unknown('card-payment-overlap-unresolved');
      }
    }
    let remaining = 0;
    for (const row of budget.items) {
      const hold = savingsCents(row && row.hold), spent = savingsCents(row && householdRowSpent(row), true);
      if (hold == null || spent == null) return unknown('household-budget-unavailable');
      // F is posted cash spending plus qualified settlement allocations.
      // Pending cash has not left Bills, so it stays inside the requirement.
      let card = 0, funded = 0, pendingCash = 0, bound = 0;
      for (const r of (row.recon || [])) {
        if (!r || (r.pendingPostedDuplicate === true && r.pending === true)) continue;
        const source = rowSource(r);
        const cents = savingsCents(r.amount, true);
        if (!source || cents == null) return unknown('household-row-untraceable');
        if (!source.card) {
          if (r.pending === true) pendingCash += cents;
          continue;
        }
        card += cents;
        let share = 0;
        if (settled.size && source.ref != null && settled.has(source.ref)) {
          share = settled.get(source.ref);
          settled.delete(source.ref);
        }
        funded += share;
        if (cents > 0) bound += Math.max(0, cents - share);
      }
      const rowRemaining = Math.max(0, hold - (spent - card - pendingCash) - funded);
      // Atlas 6538656590 (9): each eligible purchase's unknown remaining is
      // bounded by its gross less qualified settlement. Only when this
      // maximum dominates pending cash plus that bound can the unknown
      // per-purchase floor not change it; otherwise it stays unknown.
      if (rowRemaining < Math.max(0, pendingCash) + bound) return unknown('card-floor-unqualified');
      remaining += rowRemaining;
    }
    if (!Number.isSafeInteger(remaining)) return unknown('cents-unsafe');
    return { status: 'qualified', reason: null, remainingCents: remaining, carryReason };
  }
  const CARD_MATCH_UNKNOWN_TEXT = {
    'card-payment-overlap-unresolved': 'a scheduled card payment this close deducts could also pay card purchases already in the household hold',
    'card-settlement-overlap-unresolved': 'a confirmed card settlement may also be a scheduled payment this close deducts, so it could be counted twice',
    'card-settlement-opening-ambiguous': 'a confirmed card settlement falls on the opening date, so whether the opening includes it is unknown',
    'card-settlement-opening-included': 'a confirmed card settlement is already inside the opening cash, so the household hold would count it a second time',
    'card-payment-purpose-unresolved': 'a card payment or credit has an unconfirmed purpose that could fund card purchases in the household hold',
  };
  // The cutover basis (observed stock at the as-of) for one period: rows it
  // deducts are exactly billBelongsOnPaydayWaterfall(row, asOf, 'cutover-opening').
  // A4b (Codex P1 on eb86af90): item card charges left the household rows
  // but are still owed to the card. The matching-only qualification reads
  // card protection from those rows, so this cycle's item-attributed card
  // charges join it as one row (hold = spent = their gross), exactly as the
  // household row held them before: the obligation cannot reappear as
  // transferable cash in a carry, seed or sweep.
  function withSavingsItemCardRow(plan, budget, asOf, opts) {
    const packet = currentPeriodActualsPacket(opts || {});
    const cycle = budget && budget.spendingCycle;
    const members = packet ? savingsItemMembership(plan, packet) : null;
    if (!members || !members.size || !cycle || !savingsDate(cycle.start) || !Array.isArray(budget.items)) return budget;
    const through = savingsDate(cycle.end) && cycle.end < asOf ? cycle.end : asOf;
    // One pending-replacement predicate with savingsItemCycleSpend (note 6).
    const duplicateIds = pendingPostedDuplicateIdSet(packet);
    const recon = packet.transactions.filter(tx => {
      if (!tx || !isRevolvingCardAccount(tx) || tx.date < cycle.start || tx.date > through
          || skipSplitParent(tx, packet) || !(savingsCents(Number(tx.amount), true) > 0)) return false;
      const member = savingsItemMember(tx, plan, { packet });
      return member && (member.tagged || !isPossibleReplacementPending(tx, duplicateIds));
    })
      .map(tx => ({ id: tx.id, amount: Number(tx.amount), pending: tx.pending === true }));
    if (!recon.length) return budget;
    const cents = recon.reduce((sum, r) => sum + savingsCents(r.amount, true), 0);
    return { ...budget, items: [...budget.items, { id: 'savings-item-card-charges', hold: cents / 100, spent: cents / 100, recon }] };
  }
  function cardMatchCutoverQualification(plan, coverage, period, asOf, opts) {
    return cardMatchQualification(plan, coverage, withSavingsItemCardRow(plan,
      { items: (period && period.householdBudget) || [], spendingCycle: period && period.spendingCycle }, asOf, opts),
      { kind: 'cutover', rows: ((period && period.bills) || []).filter(row => row
        && billBelongsOnPaydayWaterfall(row, asOf, 'cutover-opening')) }, { ...(opts || {}), asOf });
  }
  // What one household row still holds for the rest of the period: its hold less what is spent, never below
  // nothing and never above the hold. A net refund (spent below zero) returns money the row never held, so
  // it cannot raise the remainder past the hold. A row whose hold is itself negative (the Other row takes
  // its net refund as its hold when it has no target) holds nothing: its remainder is 0, never negative.
  function heldRemainder(row) {
    return Math.max(0, Math.min(row.hold, Math.max(0, row.hold - (householdRowSpent(row)))));
  }
  // What a household category row prints as Remaining: the same held remainder the from-today allowance sums,
  // so a net refund that takes spent below zero reads the hold, not planned - spent past it. A row over its
  // plan keeps its negative planned - spent, which the page reads as Over; its held remainder is 0, but the
  // overspent amount is still the fact the page shows, so that floor does not reach the printed figure.
  function budgetRowRemaining(row) {
    return row.spent > row.planned ? roundCent(row.planned - row.spent) : roundCent(heldRemainder(row));
  }
  // One card-corrected remaining household allowance (cents) for a period:
  // the S1 seed, the Savings daily walk and the closing walk share it.
  function cardMatchPeriodRemaining(plan, coverage, period, asOf, opts) {
    const result = cardMatchCutoverQualification(plan, coverage, period, asOf, opts);
    return result.status === 'qualified' ? result.remainingCents : null;
  }
  // PA-4 (Atlas 6527529634): when the only Bills issue is a known balance
  // below the matching-derived reserve, disclose that gap on its own. It is a
  // diagnostic, never deducted from the plan and never the plan deficit: the
  // reserve itself rests on unresolved matching, so it is estimated.
  function cardReserveShortfallDisclosure(plan, coverage) {
    if (!cardMatchOnlyHold(plan, coverage)
      || !(coverage.issues || []).some(issue => issue && issue.code === 'coverage-bills-backing-unconfirmed')) return null;
    const bills = (plan.startingCash.breakdown || []).find(row => row && row.id === BILLS_ACCOUNT_ID);
    const reserve = savingsCents(coverage.knownObservedReserve), cash = savingsCents(bills.value, true);
    if (reserve == null || cash == null || cash >= reserve) return null;
    return { status: 'disclosed', amount: (reserve - cash) / 100, trust: 'estimated', deducted: false,
      reason: 'The Bills balance is below the card purchases not yet matched to payments. Because matching is unresolved this gap is an estimate; it is shown, not deducted, and is not the plan deficit.' };
  }
  // R1: the ready ledger's uncovered card purchases that this active close
  // does not already deduct, in cents. The close deducts the household hold
  // (purchases visible in the cycle's household rows) and its own bill load
  // (including a scheduled bill a card purchase represents, wherever that
  // purchase is dated). Every other uncovered purchase is owed from the
  // opening cash and is deducted here once. Atlas #830 6584800595: the
  // ledger's earlierPeriods is not this set, because a mid-cycle opening can
  // carry an in-cycle purchase that represents a bill this close already
  // deducts. When a represented bill this close deducts names no
  // transaction, or names one the packet does not hold, and an uncovered
  // purchase is untraced or is itself a bill payment, the overlap is
  // unknown, so the result is unknown, not a guess.
  function readyCloseCardReserveCents(plan, asOf, opts, coverage, deductedBillRows, itemDeductedRefs) {
    if (!coverage || coverage.status !== 'ready') return 0;
    if (!(savingsCents(coverage.reservedCash, true) > 0)) return 0;
    const packet = currentPeriodActualsPacket(opts) || {};
    const recon = reconcileCardPurchases(packet.transactions, { plan, asOf, packet, debts: opts && opts.debts, observedCash: opts?.observedCash, cardLiveOverlay: opts?.cardLiveOverlay });
    if (!recon || !recon.publication || recon.publication.status !== 'ready') return null;
    const txByRef = new Map(), txIds = new Set();
    for (const tx of Array.isArray(packet.transactions) ? packet.transactions : []) {
      if (tx && tx.coverageRef) txByRef.set(tx.coverageRef, tx);
      if (tx && tx.id != null && tx.id !== '') txIds.add(String(tx.id));
    }
    const representing = new Set();
    let unresolvedBill = false;
    for (const row of deductedBillRows || []) {
      if (!row || row.settlement !== 'represented') continue;
      const ids = (Array.isArray(packet.representedActuals) ? packet.representedActuals : [])
        .filter(a => a && a.id === row.id && a.date === row.date && a.transactionId != null && a.transactionId !== '')
        .map(a => String(a.transactionId));
      // Atlas #830 6587037984: a named transaction that is absent from the
      // packet traces nothing, exactly as a missing name does.
      if (!ids.length || ids.some(id => !txIds.has(id))) unresolvedBill = true;
      ids.forEach(id => representing.add(id));
    }
    const visible = recon.householdVisibleRefs || new Set();
    let total = 0, ambiguous = false;
    for (const [ref, annotation] of recon.annotations) {
      const cents = savingsCents(annotation && annotation.remaining, true);
      if (cents == null || cents < 0) return null;
      if (!cents || visible.has(ref) || itemDeductedRefs?.has(ref)) continue;
      const tx = txByRef.get(ref);
      if (tx && tx.id != null && representing.has(String(tx.id))) continue;
      // Untraced, or itself a bill payment: it could be the purchase behind
      // a represented bill whose transaction is not named.
      if (!tx || txMatchesRepresentedBill(tx, { packet })) ambiguous = true;
      total += cents;
    }
    if (unresolvedBill && ambiguous) return null;
    return Number.isSafeInteger(total) ? total : null;
  }
  // R1: the ready ledger's whole uncovered reserve, in cents, for a seed whose
  // household term relieves card spending through max(hold - spent). The
  // ledger splits current from carried purchases on the spending cycle at
  // asOf; a seed whose budget reads a different cycle cannot pair them, so a
  // nonzero reserve there is unknown rather than guessed.
  function readyCardReserveCents(coverage, plan, asOf, budget) {
    if (!coverage || coverage.status !== 'ready') return 0;
    const reserve = savingsCents(coverage.reservedCash, true);
    if (reserve == null || reserve < 0) return null;
    if (reserve === 0) return 0;
    const cycle = spendingCycle(plan, asOf), held = budget && budget.spendingCycle;
    return cycle && held && held.start === cycle.start && held.end === cycle.end ? reserve : null;
  }
  // The probes and period printers ask for the same card ledger. Keep one
  // publication inside this synchronous recommend, keyed by every input to
  // this call. Each consumer still owns its copy, including the private link
  // from a To-confirm row to the transaction that also appears under Held.
  function recommendationCardPublication(plan, asOf, packet, debts, observedCash, cardLiveOverlay) {
    const scope = recommendationReads?.ledger;
    const txs = packet.transactions;
    if (!scope || !Array.isArray(txs)) return visaPaymentReconciliation(txs, { plan, asOf, packet, debts, observedCash, cardLiveOverlay });
    if (!scope.publication || scope.plan !== plan || scope.asOf !== asOf || scope.packet !== packet
        || scope.txs !== txs || scope.debts !== debts || scope.observedCash !== observedCash
        || scope.cardLiveOverlay !== cardLiveOverlay) {
      const publication = visaPaymentReconciliation(txs, { plan, asOf, packet, debts, observedCash, cardLiveOverlay });
      Object.assign(scope, { plan, asOf, packet, txs, debts, observedCash, cardLiveOverlay, publication });
    }
    return reconcileCardPurchases.clonePublication(scope.publication, COVERAGE_ROW_TRANSACTION);
  }
  function cardCoverageState(plan, asOf, opts) {
    const packet = currentPeriodActualsPacket(opts) || {};
    const coverage = recommendationCardPublication(plan, asOf, packet, opts?.debts, opts?.observedCash, opts?.cardLiveOverlay);
    const minimums = cardMinimumState(plan, asOf, opts);
    // Existing operating-cash gates also withhold permission when minimum
    // funding is unknown. Purchase reconciliation itself is left untouched.
    return minimums.status !== 'unavailable' ? coverage : { ...coverage,
      status: 'unavailable', reason: minimums.reason, reservedCash: null,
      cardMinimumPayments: minimums };
  }
  // One payday cent search (maxFeasiblePaydayRemoval) probes simulateModel
  // many times with options that differ only in disabled / plannedFlows /
  // injections. cardCoverageState reads none of those: it reads plan, asOf,
  // opts.currentPeriodActuals, opts.observedCash, opts.cardLiveOverlay, opts.debts and opts.representedEvents. The
  // search hands its probes a holder bound to exactly those inputs, so card
  // coverage is computed once per search. Any input that is not the identical
  // object/value falls through to a fresh computation. The holder lives only
  // for that one search and is never module state.
  function cardCoverageHolderMatches(reuse, plan, asOf, opts) {
    return !!reuse && reuse.plan === plan && reuse.asOf === asOf
      && reuse.currentPeriodActuals === opts.currentPeriodActuals
      && reuse.observedCash === opts.observedCash && reuse.cardLiveOverlay === opts.cardLiveOverlay && reuse.debts === opts.debts
      && reuse.representedEvents === opts.representedEvents;
  }
  // The caller's matching holder, else a fresh one bound to these inputs.
  function cardCoverageHolderFor(plan, asOf, opts) {
    if (cardCoverageHolderMatches(opts.cardCoverageReuse, plan, asOf, opts)) return opts.cardCoverageReuse;
    return { plan, asOf, currentPeriodActuals: opts.currentPeriodActuals, debts: opts.debts,
      observedCash: opts.observedCash, cardLiveOverlay: opts.cardLiveOverlay, representedEvents: opts.representedEvents, computed: false, value: null };
  }
  function probeCardCoverage(plan, asOf, opts) {
    const reuse = opts.cardCoverageReuse;
    if (cardCoverageHolderMatches(reuse, plan, asOf, opts)) {
      if (!reuse.computed) {
        reuse.value = cardCoverageState(plan, asOf, opts);
        reuse.computed = true;
      }
      return reuse.value;
    }
    return cardCoverageState(plan, asOf, opts);
  }
  function simulationCashFloor(sim) {
    return sim.requiredCashFloor != null ? sim.requiredCashFloor : sim.buffer;
  }
  function publishedVisaPayments(plan, asOf, opts) {
    return cardCoverageState(plan, asOf, opts).payments.map(visaPaymentPublication);
  }


  // PA-4a-2b (Atlas 6538656590, ruling 7): when the active seed rests on the
  // card-matching estimate, the published periods keep the seed unknown (the
  // same chain as any unknown seed). A private second pass carries the
  // estimated chain, attached beside each projected period, never as it.
  function attachCardMatchingChain(periods, chain) {
    const marked = periods.find(p => p.cardMatchingEstimate);
    const { basis, reason } = marked.cardMatchingEstimate;
    for (const period of periods) {
      if (!period.projected) continue;
      const twin = chain.find(row => row.id === period.id && row.start === period.start && row.end === period.end);
      period.cardMatchingEstimate = twin && twin.opening != null ? { trust: 'estimated', basis, reason,
        opening: twin.opening, paydaySweep: twin.paydaySweep ?? null,
        plannedPeriodClose: twin.plannedPeriodClose ?? null } : { trust: 'unknown', basis, reason,
        opening: null, paydaySweep: null, plannedPeriodClose: null };
    }
  }
  function uniqueSpendingCycle(plan, seedAsOf, heldStarts) {
    let cycle = spendingCycle(plan, seedAsOf);
    if (!cycle || !cycle.start) {
      return { cycle: null, alreadyHeld: false, unresolved: true };
    }
    let guard = 0;
    while (heldStarts.has(cycle.start) && cycle.nextPayday && guard < 24) {
      const next = spendingCycle(plan, cycle.nextPayday);
      if (!next || !next.start || next.start === cycle.start) break;
      cycle = next;
      guard += 1;
    }
    if (heldStarts.has(cycle.start)) {
      return { cycle, alreadyHeld: true, unresolved: false };
    }
    heldStarts.add(cycle.start);
    return { cycle, alreadyHeld: false, unresolved: false };
  }

  // Owner Dale, 2026-09-25 7:43 PM PT: "Use the 2027 estimated payroll
  // for 2027 pay periods, marked as estimated." Future, next, and
  // current rows read projectedDalePayroll until observed or represented
  // evidence for that occurrence supersedes it. They do not call the
  // statutory calculator themselves, and they do not read Road Ahead
  // results. Past rows and 2026 dates stay incumbent. When the regime
  // is unavailable those rows keep the incumbent amount and further
  // 2027 cycles are omitted. A ready regime with no deposit for one
  // unevidenced 2027 date omits that date rather than carrying the
  // 2026 net forward. A date that has merely passed does not supersede
  // the estimate, including when the calendar printer marks that row
  // received because it is inside the cash-snapshot date.
  // A caller may name an earlier end. A later end does not pass the
  // regime or the knowledge horizon.
  function timelineEstimatedDaleRegime(plan, asOf, opts) {
    const assumptions = readPayrollPlanningAssumptions(plan);
    if (!assumptions || !assumptions.estimatedThrough) return null;
    const projected = projectedDalePayroll(
      plan, DALE_PAYROLL_REGIME_FROM, assumptions.estimatedThrough,
      Object.assign({}, opts || {}, { asOf: asOf || DALE_PAYROLL_REGIME_FROM }));
    if (!projected || projected.status !== 'ready') return null;
    return {
      estimatedThrough: projected.estimatedThrough,
      deposits: projected.deposits || [],
    };
  }

  function futureTimelineDaleDepositMaps(regime) {
    const regular = new Map();
    const bonus = new Map();
    const through = regime && regime.estimatedThrough;
    for (const dep of (regime && regime.deposits) || []) {
      if (!dep || !dep.date || dep.date < DALE_PAYROLL_REGIME_FROM) continue;
      if (through && dep.date > through) continue;
      if (dep.kind === 'bonus') bonus.set(dep.date, dep);
      else if (dep.kind === 'regular') regular.set(dep.date, dep);
    }
    return { regular, bonus };
  }

  // One 2027 Dale payroll figure for the weekly-cap walk, the Plan chart
  // and the Plan next-period / week views. It reads the same regime and
  // the same per-date maps the Budget timeline rows read above, so the
  // walk cannot publish a second figure for one paycheque. Like those
  // rows: a represented occurrence keeps its incumbent event (evidence
  // wins), an unevidenced in-regime date takes the estimate tagged
  // estimated, and an in-regime date with no deposit is omitted. A 2026
  // date or unavailable regime keeps its prior behavior; beyond the
  // authorized year planned occurrences are omitted. Options stay
  // structured-cloneable; resolveDalePayrollWalk applies the adjustment.
  // Trust only moves toward estimated here, never toward confirmed.
  function dalePayrollWalkAdjustment(plan, asOf, opts) {
    opts = opts || {};
    const regime = timelineEstimatedDaleRegime(plan, asOf, opts);
    if (!regime || !regime.estimatedThrough) return null;
    const through = regime.estimatedThrough;
    const maps = futureTimelineDaleDepositMaps(regime);
    const streamDates = { regular: new Set(), bonus: new Set() };
    const regularIds = [];
    for (const s of (plan && plan.income) || []) {
      const kind = daleWalkKind(s);
      if (!kind) continue;
      if (kind === 'regular' && s.id) regularIds.push(s.id);
      for (const date of occurrences(s, DALE_PAYROLL_REGIME_FROM, through)) {
        streamDates[kind].add(date);
      }
    }
    const walk = { through, regular: {}, bonus: {}, extras: [], regularIds,
      represented: Array.from(representedKeySet(plan, opts, asOf)) };
    for (const kind of ['regular', 'bonus']) {
      maps[kind].forEach((dep, date) => {
        if (!isFinite(Number(dep.net))) return;
        const net = roundCent(dep.net);
        walk[kind][date] = net;
        if (streamDates[kind].has(date)) return;
        walk.extras.push({ kind: 'income', id: dep.id, label: dep.label, date,
          amount: net, confidence: 'estimated' });
      });
    }
    return walk;
  }

  // Dale payroll identification as the Budget timeline rows use it
  // (timelineDaleStream / timelineDaleRowIsBonus): the canonical
  // `payrollBonus` id is a Dale bonus whatever its label says.
  function daleWalkKind(row) {
    if (!row) return null;
    // #823: an owner one-off replacement is never Dale payroll here either.
    if (declaresOneOffSupersede(row)) return null;
    if (row.id === 'payrollBonus' || isDaleBonusStream(row)) return 'bonus';
    return isDalePayrollStream(row) ? 'regular' : null;
  }

  // Attach the shared 2027 walk data to caller options, unless the caller
  // already declares its own occurrence adjustment (the Budget funding
  // walk owns its own) or data.
  function withDalePayrollWalkAdjustment(options, walk) {
    if (!walk || !options || options.dalePayrollWalk
        || typeof options.incomeOccurrenceAdjust === 'function') {
      return options;
    }
    return Object.assign({}, options, { dalePayrollWalk: walk });
  }

  // Resolve dalePayrollWalk data into an occurrence adjustment plus extra
  // events, against this call's own household income overrides. An
  // explicit override on a Dale stream keeps its what-if amount (2027
  // dates tagged estimated). A zero override on the regular Dale stream is
  // the "payroll stops" what-if: it withholds every unevidenced estimated
  // 2027 payroll source (native bonus stream, caller-supplied, calculator)
  // unless that source carries its own explicit override; represented
  // (received) occurrences pass through. A non-zero override keeps the
  // estimated bonus. A caller's own adjustment always wins.
  function resolveDalePayrollWalk(opts) {
    const walk = opts && opts.dalePayrollWalk;
    if (!walk || typeof walk !== 'object' || typeof opts.incomeOccurrenceAdjust === 'function') {
      return opts;
    }
    const through = walk.through;
    const represented = new Set(walk.represented || []);
    const overrideOf = id => {
      const state = incomeOverrideState(opts, id);
      return state.present && !state.invalid ? state.value : null;
    };
    const stopped = (walk.regularIds || []).some(id => overrideOf(id) === 0);
    const regimeStarts = date => !!date && !!through && date >= DALE_PAYROLL_REGIME_FROM;
    const incomeOccurrenceAdjust = (stream, date) => {
      const kind = daleWalkKind(stream);
      if (!kind || !regimeStarts(date) || represented.has(stream.id + '@' + date)) return null;
      if (date > through) return { omit: true };
      // #723: an unusable override is an invalid declaration (unknown), not
      // a reason to fall back to the regime's net amount.
      if (incomeOverrideState(opts, stream.id).invalid) return { amount: NaN, confidence: 'estimated' };
      if (overrideOf(stream.id) != null) return { confidence: 'estimated' };
      if (stopped) return { omit: true };
      const net = (walk[kind] || {})[date];
      if (net == null || !isFinite(Number(net))) return { omit: true };
      return { amount: Number(net), confidence: 'estimated' };
    };
    // Caller-supplied Dale extras on in-regime dates are reconciled as the
    // Budget timeline rows reconcile them: one occurrence per kind and
    // date, at the regime amount, tagged estimated; no regime deposit on
    // that date omits it. A represented occurrence passes through as given.
    const supplied = [];
    const suppliedKeys = new Set();
    for (const row of opts.additionalIncomeEvents || []) {
      const kind = row && row.kind === 'income' ? daleWalkKind(row) : null;
      if (!kind || !regimeStarts(row.date) || represented.has(row.id + '@' + row.date)) {
        supplied.push(row);
        continue;
      }
      if (row.date > through) continue;
      const key = kind + ':' + row.date;
      if (stopped || suppliedKeys.has(key)) continue;
      const net = (walk[kind] || {})[row.date];
      if (net == null || !isFinite(Number(net))) continue;
      suppliedKeys.add(key);
      supplied.push(Object.assign({}, row, { amount: Number(net), confidence: 'estimated' }));
    }
    const extras = stopped ? []
      : (walk.extras || []).filter(row => !suppliedKeys.has(daleWalkKind(row) + ':' + row.date));
    const resolved = Object.assign({}, opts, {
      incomeOccurrenceAdjust,
      additionalIncomeEvents: supplied.concat(extras),
    });
    delete resolved.dalePayrollWalk;
    return resolved;
  }

  function timelineDaleStream(plan, row) {
    if (!row) return null;
    const listed = ((plan && plan.income) || []).find(s => s && s.id === row.id) || null;
    if (declaresOneOffSupersede(listed)) return null;
    if (isDalePayrollStream(listed) || isDalePayrollStream(row)) return listed || row;
    if (row.id === 'payrollBonus') return row;
    return null;
  }

  function timelineDaleRowIsBonus(row, stream) {
    if (!row) return false;
    if (row.id === 'payrollBonus') return true;
    return isDaleBonusStream(stream) || isDaleBonusStream(row);
  }

  function stampTimelineEstimatedDaleRow(row, dep) {
    const net = roundCent(dep.net);
    row.planned = net;
    row.amount = net;
    row.actual = null;
    row.remaining = net;
    row.movement = householdMovement(net, 'in');
    row.confidence = 'estimated';
    row.status = 'estimated';
    row.settlement = 'estimated';
    row.glanceKind = 'in';
    row.alreadyInCash = false;
    row.notReliedUpon = false;
    row.incomeClass = 'dale';
    row.otherIncome = false;
    row.incomeRegime = '2027-estimated';
    if (row.depositStatus !== 'to-confirm' || !Number.isInteger(row.businessDaysLate)) delete row.incomeRecognition;
    delete row.notReliedUponReason;
    return row;
  }

  function estimatedTimelineDaleIncomeRow(dep) {
    const net = roundCent(dep.net);
    const bonus = dep.kind === 'bonus';
    return stampTimelineEstimatedDaleRow({
      id: dep.id || (bonus ? 'payrollBonus' : 'payroll'),
      label: dep.label || (bonus ? 'Payroll bonus — Seaspan' : 'Payroll — Seaspan'),
      kind: 'income',
      date: dep.date,
    }, dep);
  }

  // Observed actual or a represented key supersedes the estimate.
  // The calendar printer's date-passed presentation does not: received
  // can be paid || inside || (datePassed && !otherOnce), and inside
  // stamps settlement 'opening' for a recurring date merely before the
  // cash snapshot. That is not an observed amount and not a represented
  // key. historicalSettlementProven already refuses that same
  // date-passed / inside-opening stamp. Payday recognition without a
  // represented key or actual does not supersede either.
  function timelineDaleRowHasEvidence(row) {
    if (!row) return false;
    if (row.settlement === 'represented') return true;
    if (row.actual != null && isFinite(Number(row.actual))) return true;
    return false;
  }

  function keepTimelineDaleEvidenceRow(row) {
    if (row.actual != null && isFinite(Number(row.actual))) {
      const observed = roundCent(Math.abs(Number(row.actual)));
      row.planned = observed;
      row.amount = observed;
      row.remaining = 0;
      row.movement = householdMovement(observed, 'in');
    }
    return row;
  }

  // Replace an unevidenced 2027 Dale payroll row — future, next, or
  // current — with the estimated regime. A 2026 date stays incumbent.
  // Evidence keeps one actual amount and does not also take the estimate.
  // A 2027 Dale date with no regime deposit and no evidence is omitted.
  function applyFutureTimelineDaleIncome(plan, window, income, maps) {
    const next = [];
    const seen = new Set();
    for (const row of income || []) {
      if (!row) continue;
      const stream = timelineDaleStream(plan, row);
      const inRegime = !!(stream && row.date && row.date >= DALE_PAYROLL_REGIME_FROM);
      if (!inRegime) {
        next.push(row);
        continue;
      }
      const bonus = timelineDaleRowIsBonus(row, stream);
      const kind = bonus ? 'bonus' : 'regular';
      if (timelineDaleRowHasEvidence(row)) {
        keepTimelineDaleEvidenceRow(row);
        seen.add(kind + ':' + row.date);
        next.push(row);
        continue;
      }
      const dep = bonus ? maps.bonus.get(row.date) : maps.regular.get(row.date);
      if (!dep) continue;
      stampTimelineEstimatedDaleRow(row, dep);
      // ATLAS-026: the authoritative regime replacement has supplied a
      // valid basis for this exact row, superseding the invalid adjusted
      // source — discharge its provenance mark. Unreplaced marked rows
      // keep theirs; nothing is cleared before this qualification.
      if (Number.isFinite(row.amount)) invalidAdjustedRows.delete(row);
      seen.add(kind + ':' + row.date);
      next.push(row);
    }
    const place = (store, kind) => {
      store.forEach((dep, date) => {
        if (!window || date < window.start || date > window.end) return;
        const key = kind + ':' + date;
        if (seen.has(key)) return;
        seen.add(key);
        next.push(estimatedTimelineDaleIncomeRow(dep));
      });
    };
    place(maps.regular, 'regular');
    place(maps.bonus, 'bonus');
    next.sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))
      || String(a.label || '').localeCompare(String(b.label || '')));
    return next;
  }

  // through = min(knowledge horizon end, 2027 estimated-regime end).
  // Full cycles only; the window helper omits a cycle that would be clipped.
  // incomeRegimeBoundary stays the 2026-12-31 modelled/estimated split.
  function payPeriodTimelineBound(plan, asOf, opts) {
    const horizon = knowledgeHorizon(plan, asOf, opts);
    const knowledgeEnd = horizon && horizon.end ? horizon.end : null;
    const incomeRegimeBoundary = DALE_NET_MODELLED_THROUGH;
    const regime = timelineEstimatedDaleRegime(plan, asOf, opts);
    const estimatedThrough = regime ? regime.estimatedThrough : null;
    const regimeCeiling = estimatedThrough || incomeRegimeBoundary;
    let authorityEnd = regimeCeiling;
    const requested = opts && opts.daleIncomeAuthorityEnd;
    const callerEarlier = typeof requested === 'string'
      && ISO_CALENDAR_DATE.test(requested)
      && requested < regimeCeiling;
    if (callerEarlier) authorityEnd = requested;
    let through = authorityEnd;
    let binding = estimatedThrough ? '2027-estimated-regime' : 'payroll-modelled';
    if (callerEarlier && authorityEnd === requested) binding = 'caller-authority-end';
    if (knowledgeEnd && knowledgeEnd < through) {
      through = knowledgeEnd;
      binding = 'knowledge-horizon';
    }
    return {
      through,
      knowledgeEnd,
      incomeRegimeBoundary,
      estimatedThrough,
      binding,
    };
  }

  function payPeriodTimelineHorizonReason(bound, futureAfterNext) {
    const boundary = (bound && bound.incomeRegimeBoundary) || 'unavailable';
    const stop = (bound && bound.through) || 'unavailable';
    const estimatedThrough = bound && bound.estimatedThrough;
    const binding = bound && bound.binding;
    const regime = estimatedThrough
      ? 'From 2027-01-01, future, next, and current Budget timeline rows use the owner-approved 2027 estimated payroll regime through '
        + estimatedThrough
        + ', marked estimated, until observed or represented evidence for that occurrence supersedes it. The 2026 modelled net is not carried into 2027. Road Ahead stage, trajectory, and month-close results are not read.'
      : 'The 2027 estimated payroll regime is unavailable for this plan, so further cycles stop at the payroll-modelled boundary and the 2026 modelled net is not carried into 2027.';
    const which = binding === 'knowledge-horizon'
      ? 'The binding boundary is the knowledge horizon.'
      : binding === '2027-estimated-regime'
        ? 'The binding boundary is the 2027 estimated-regime end.'
        : binding === 'caller-authority-end'
          ? 'The binding boundary is the caller Dale-income authority end.'
          : 'The binding boundary is the payroll-modelled Dale-income end.';
    const minimumUnmet = !(Number(futureAfterNext) >= 8);
    const minimum = minimumUnmet
      ? 'The owner minimum (next pay period plus 8 further future periods) is not met inside this through date.'
      : 'This as-of meets the owner minimum of the next pay period plus 8 further future periods.';
    return 'Payroll-modelled Dale-income authority ends ' + boundary
      + '. ' + regime + ' The timeline publishes full Seaspan cycles only, stopping at the last cycle whose end is on or before '
      + stop + '. ' + which + ' ' + minimum;
  }

  // One chronological Budget timeline. Past, current, and next are the
  // incumbent row objects. Further future rows are the same printer's
  // remaining objects. Thin labels only. Does not recompute waterfalls,
  // does not read Road Ahead, and does not sum extra-debt or big purchases.
  // #818: a completed pay period that has a captured `closing` in the
  // period-history archive (served sanitized projections) is shown as it
  // closed, not as today's plan would rebuild it. Reprint only: the captured
  // publication was Forecast's own at capture. Identity and timeline fields
  // stay today's; figures, terms and plan-defined rows come from the capture.
  // Malformed or unmatched records change nothing (fail closed to today's).
  const CAPTURED_IDENTITY_KEYS = new Set(['id', 'label', 'rangeLabel', 'start', 'end', 'role', 'projected',
    'lookback', 'timelineRole', 'timelineOffset', 'evidenceState']);
  const CAPTURED_ROW_KEYS = ['householdBudget', 'income', 'bills'];
  // What a captured row may borrow from today's row with the same id: plan
  // classification and wording only. Nothing that states a figure, a payment,
  // a settlement or an evidence qualifier is borrowed (a later payment must not
  // turn a captured unconfirmed bill into Paid). A field the capture did not
  // keep is absent, and the page reads it as unavailable. `recon` /
  // `pendingRecon` are the declared transaction-detail limitation (today's
  // fetch window); they never decide a status or a figure.
  const CAPTURED_ROW_DISPLAY_KEYS = Object.freeze({
    householdBudget: ['informational', 'note', 'otherSpending', 'recon', 'pendingRecon'],
    income: ['incomeClass', 'otherIncome', 'note'],
    bills: ['informational', 'note'],
  });
  // A figure the rebuild derives from TODAY's plan that the archive does not
  // keep. Left alone it survives onto the saved close and prints as the
  // close's own, beside saved rows it can contradict (today's bill amount
  // under a saved bill, today's after-bills cash beside the saved one). Each
  // reads as unavailable instead: the page already prints null as Unknown, and
  // a field the capture did not keep is absent, never today's. A key the
  // capture itself carries is never overwritten here. The fields that stay
  // today's on purpose (dates, labels and static notes; the recorded payday
  // carryover observation; the transaction-detail lists) are pinned, with
  // their reasons, in test-saved-close-no-todays-figures.js.
  const CAPTURED_WITHDRAWN_FIGURES = Object.freeze({
    unconfirmedBills: null,
    unconfirmedBillsTrust: 'unavailable',
    leftover: null,
    extraDebt: Object.freeze({ status: 'unavailable', allocated: null, absorbable: null, target: null,
      reason: 'A saved close keeps no extra-debt allocation.' }),
    firstCard: null,
    otherCards: null,
    bigPurchases: null,
  });
  // What a saved bill row prints on the Bills list. The archive keeps a bill
  // row's planned amount, actual, status, settlement and confidence, but not
  // its display amount (`movement`) or that amount's tag, which the page reads.
  // They are derived here from what the close saved, by the rule the live
  // builder uses (calendarBillRowFromEvent: an observed actual when the row is
  // paid, else the planned amount; publishBudgetBillDisplayTrust: the tag).
  // The tag is never more certain than the saved one: a saved row carries no
  // posting evidence, so an observed actual is 'estimated' (unconfirmed), never
  // 'calculated'; a scheduled amount keeps the tag its saved confidence word
  // gives. An amount the close did not save stays absent and prints Unavailable.
  function savedBillDisplay(row) {
    if (!row || typeof row !== 'object') return {};
    const finite = value => typeof value === 'number' && Number.isFinite(value);
    const observed = row.status === 'PAID' && row.settlement === 'represented' && finite(row.actual);
    const shown = observed ? row.actual : (row.planned != null ? row.planned : row.amount);
    // A trust-settled row (no transaction claimed) reads estimated, as on the
    // live path (trustWeakenedConfidence): it was never confirmed paid.
    const scheduled = billScheduleDisplayTrust(row.settlementBasis === SCHEDULE_TRUST_SETTLEMENT_BASIS
      ? { ...row, ...trustWeakenedConfidence(row) } : row);
    return {
      ...(finite(shown) ? { movement: householdMovement(shown, 'out') } : {}),
      displayAmountBasis: observed ? 'unconfirmed-actual' : 'schedule',
      // An observed actual is at most estimated; an unrecognised saved
      // confidence word stays unknown whatever the row says it paid.
      displayAmountTrust: observed ? (scheduled === 'unknown' ? 'unknown' : 'estimated') : scheduled,
    };
  }
  function capturedHistoryRecords(value) {
    const plain = item => !!item && typeof item === 'object' && !Array.isArray(item);
    return Array.isArray(value) ? value.filter(record => plain(record)
      && record.schema === 'atlas-private-period-history-projection/v1'
      && plain(record.content) && plain(record.content.period) && plain(record.content.publication)
      && typeof record.content.period.start === 'string' && typeof record.content.period.end === 'string'
      && typeof record.capturedAt === 'string') : [];
  }
  // A completed period whose saved close was expected but could not be read says so. The
  // rebuild from today's plan is never presented as the saved close: the page prints
  // "Saved history unavailable" for exactly these periods. Only a sanitized code is kept.
  function applyCapturedPeriodHistory(views, history, status) {
    const records = capturedHistoryRecords(history);
    if (!Array.isArray(views)) return;
    const unavailable = status && typeof status === 'object' && status.status === 'unavailable'
      ? { status: 'unavailable', reason: typeof status.reason === 'string' && /^history-[a-z-]+$/.test(status.reason)
        ? status.reason : 'history-unavailable' } : null;
    const markUnavailable = view => { if (unavailable && view && !view.capturedClose) view.savedHistoryUnavailable = { ...unavailable }; };
    if (!records.length) {
      for (const view of views) if (view && (view.timelineRole === 'past' || view.lookback === true)) markUnavailable(view);
      return;
    }
    const BASELINE_KINDS = ['original', 'first-observed', 'reconstructed', 'plan-amendment'];
    for (const view of views) {
      if (!view || !(view.timelineRole === 'past' || view.lookback === true)) continue;
      const same = records.filter(record => record.content.period.start === view.start && record.content.period.end === view.end);
      const closing = same.filter(record => record.content.kind === 'closing')
        .sort((a, b) => String(a.capturedAt).localeCompare(String(b.capturedAt)))[0];
      if (!closing) { markUnavailable(view); if (!unavailable) recordPeriodSnapshot(view, same, BASELINE_KINDS); continue; }
      const earlier = same.filter(record => BASELINE_KINDS.includes(record.content.kind)
        && String(record.capturedAt) <= String(closing.capturedAt))
        .sort((a, b) => String(a.capturedAt).localeCompare(String(b.capturedAt))).pop() || null;
      const fingerprint = record => record?.content?.provenance?.policyFingerprint;
      const pub = closing.content.publication;
      for (const [key, value] of Object.entries(pub)) {
        if (CAPTURED_IDENTITY_KEYS.has(key) || CAPTURED_ROW_KEYS.includes(key)) continue;
        view[key] = value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value;
      }
      for (const key of CAPTURED_ROW_KEYS) {
        if (!Array.isArray(pub[key])) continue;
        const today = new Map((Array.isArray(view[key]) ? view[key] : []).filter(Boolean).map(row => [row.id, row]));
        // Captured plan-defined rows only: a row today's plan added after the
        // close does not appear in the closed period.
        // Today's row lends only CAPTURED_ROW_DISPLAY_KEYS.
        const borrowed = row => Object.fromEntries(CAPTURED_ROW_DISPLAY_KEYS[key]
          .filter(field => row && Object.hasOwn(row, field) && typeof row[field] !== 'number')
          .map(field => [field, row[field]]));
        // #887: the archive keeps a bill row's occurrence `date` only. Today's
        // row for the same occurrence (id and date) lends its printed due.
        const todayRows = Array.isArray(view[key]) ? view[key].filter(Boolean) : [];
        const printedDue = row => {
          const same = key === 'bills' && todayRows.find(t => t.id === row.id && t.date === row.date);
          return same && typeof same.scheduledDue === 'string' ? { scheduledDue: same.scheduledDue } : {};
        };
        view[key] = pub[key].map(row => {
          const copy = { ...borrowed(today.get(row.id)), ...printedDue(row),
            ...(key === 'bills' ? savedBillDisplay(row) : {}), ...JSON.parse(JSON.stringify(row)) };
          delete copy.alsoCarriedToCurrent;
          delete copy.ledgerEntryUnbacked;
          // A budget row's saved trust tag is kept for saved-period trends
          // only. The reprint is unchanged by it: no trust word is re-raised
          // on a saved close's category rows.
          if (key === 'householdBudget') { delete copy.trust; delete copy.plannedTrust; }
          // A close saved with the bill Paid on Dale's mark (no bank payment
          // amount on the saved row) is never overwritten. A ledger
          // entry that today's rebuild finds for the same occurrence, with no
          // bank payment backing it, appeared after that close (the close
          // would otherwise have saved it To confirm). It is disclosed on the
          // row (display only, derived here, never saved) and counted nowhere
          // again (Grok Bot, Plan #6 thread; Dale's wording OK on #821).
          if (key === 'bills' && row && row.id && row.date && row.status === 'PAID'
              && row.actual == null
              && todayRows.some(t => t.id === row.id && t.date === row.date
                && t.settlementEvidence === 'not-established')) {
            copy.ledgerEntryUnbacked = true;
          }
          return copy;
        });
      }
      for (const [key, value] of Object.entries(CAPTURED_WITHDRAWN_FIGURES)) {
        if (!Object.hasOwn(pub, key)) view[key] = value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value;
      }
      // The archive keeps no period progress publication. Today's would
      // describe a different evidence window and plan, so it is withdrawn:
      // the aggregates it drives read Unavailable for this period.
      view.budgetProgress = null;
      // Today's Stack Wallet bills split is today's rows, not the saved
      // close's: the archive keeps the total only, so no split is published.
      periodBillLoadPartsByPeriod.delete(view);
      view.capturedClose = {
        source: 'period-history', kind: 'closing', capturedAt: closing.capturedAt,
        asOf: closing.content.asOf ?? null, closingState: closing.content.closingState ?? 'unknown',
        planBasis: closing.content.planBasis ?? null,
        // The close reflects the plan in force when it was captured. Say so
        // when that plan differs from this period's earlier capture.
        planChangedSinceEarlierCapture: earlier && fingerprint(earlier) && fingerprint(closing)
          ? fingerprint(earlier) !== fingerprint(closing) : null,
        earlierCapturedAt: earlier ? earlier.capturedAt : null,
      };
    }
  }

  // Every saved close stays on the timeline (owner direction, Dale,
  // 2026-11-18: saved periods are kept, and the household can scroll back
  // through all of them). The rebuilt lookback covers only the latest
  // completed windows; a closing record older than the earliest of them gets
  // its own historical view composed from the stored record alone, through
  // the same reprint as a rebuilt view (applyCapturedPeriodHistory), so every
  // reprint rule holds: stored figures only, progress withdrawn, no
  // per-category trust word re-raised. Nothing is rebuilt or estimated for
  // these periods; a field the record does not keep is absent. Only closing
  // records qualify, one per period (the first, as in the reprint). A saved
  // period that overlaps another, or a rebuilt view, is skipped.
  function prependSavedOnlyCloses(pack, history) {
    const views = pack && Array.isArray(pack.views) ? pack.views : null;
    if (!views) return;
    const closings = capturedHistoryRecords(history).filter(record => record.content.kind === 'closing');
    if (!closings.length) return;
    const shown = views.filter(Boolean);
    const earliest = shown.map(view => view.start).filter(start => typeof start === 'string').sort()[0];
    if (!earliest) return;
    const periods = new Map();
    for (const record of closings) {
      const { start, end } = record.content.period;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || start > end || end >= earliest) continue;
      if (!periods.has(start + '|' + end)) periods.set(start + '|' + end, { start, end });
    }
    const ordered = [...periods.values()].sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
    const kept = ordered.filter((period, i) => !ordered.some((other, j) => j !== i
      && other.start <= period.end && period.start <= other.end));
    if (!kept.length) return;
    const extra = kept.map(period => {
      const rangeLabel = formatSpendingCycleRange(period.start, period.end);
      return {
        id: 'past:' + period.start, label: rangeLabel, rangeLabel, start: period.start, end: period.end,
        role: 'lookback', lookback: true, projected: false, timelineRole: 'past', evidenceState: 'historical',
        spendingCycle: { start: period.start, end: period.end, nextPayday: addDays(period.end, 1), rangeLabel,
          label: 'Spending cycle: ' + rangeLabel },
      };
    });
    applyCapturedPeriodHistory(extra, history, null);
    const composed = extra.filter(view => view.capturedClose);
    if (!composed.length) return;
    for (const view of composed) view.capturedClose.savedOnly = true;
    views.unshift(...composed);
    const timeline = pack.timeline || (pack.timeline = {});
    const currentIndex = (Number.isInteger(timeline.currentIndex) ? timeline.currentIndex : 0) + composed.length;
    timeline.currentIndex = currentIndex;
    timeline.count = views.length;
    views.forEach((view, i) => { if (view) view.timelineOffset = i - currentIndex; });
  }

  function composePayPeriodTimeline(pastPeriodViews, calendarPeriods, futureRows, bound) {
    const past = (pastPeriodViews || []).slice().reverse().filter(Boolean);
    const periods = calendarPeriods || [];
    const current = periods.find(p => p && (p.id === 'this-pay-period' || p.role === 'active')) || null;
    const next = periods.find(p => p && p.id === 'next-pay-period') || null;
    const future = (futureRows || []).filter(Boolean);
    const views = past.concat(
      current ? [current] : [],
      next ? [next] : [],
      future
    );
    const currentIndex = current ? views.indexOf(current) : 0;
    for (let i = 0; i < views.length; i++) {
      const row = views[i];
      const offset = i - currentIndex;
      let timelineRole;
      let evidenceState;
      if (row === current) {
        timelineRole = 'current';
        evidenceState = 'live';
      } else if (row === next) {
        timelineRole = 'next';
        evidenceState = 'projected';
      } else if (offset < 0) {
        timelineRole = 'past';
        evidenceState = 'historical';
      } else {
        timelineRole = 'future';
        evidenceState = 'projected';
      }
      row.timelineRole = timelineRole;
      row.timelineOffset = offset;
      row.evidenceState = evidenceState;
      // The incumbent next row is Budget's Next Pay Period. Do not add a
      // second opening name on that shared object. Rows past it label the
      // printer opening as projected period cash, not Current Balance.
      if (timelineRole === 'future') {
        row.openingLabel = 'Projected period cash';
      }
    }
    const incomeRegimeBoundary = bound && bound.incomeRegimeBoundary
      ? bound.incomeRegimeBoundary : null;
    const through = bound && bound.through ? bound.through : null;
    return {
      views,
      timeline: {
        currentIndex,
        count: views.length,
        through,
        horizonReason: payPeriodTimelineHorizonReason(bound, future.length),
        incomeRegimeBoundary,
      },
    };
  }

  // Completed payday cycles behind the current operating window. Each view
  // is one lookback waterfall from the incumbent calendar printer, with
  // payday carryover attached only when payday-boundary cash is known.
  // The page selects these; it does not compute them.
  function attachPaydayCarryover(period, plan, asOf, window, opts) {
    if (!period) return period;
    const nextPayday = (window && window.nextPayday)
      || (window && window.cycle && window.cycle.nextPayday)
      || null;
    const carry = paydayBoundaryCash(plan, nextPayday, asOf, opts);
    period.paydayCarryoverKnown = carry.known === true;
    period.paydayCarryover = carry.known ? carry.amount : null;
    period.paydayCarryoverAsOf = carry.known ? (carry.asOf || nextPayday) : null;
    period.paydayCarryoverSource = carry.known ? carry.source : null;
    period.paydayCarryoverPayday = nextPayday;
    period.liveCurrentBalance = null;
    return period;
  }

  // Independent historical evidence only. Date-passed / inside-opening
  // is not settlement on a completed sheet. Represented occurrence or
  // an observed actual amount may stand; everything else is planned.
  // Audit #26: a row whose own transaction evidence is still pending is
  // not settled history, whatever amount it carries.
  function historicalEvidencePending(row) {
    return !!(row && Array.isArray(row.recon) && row.recon.some(tx => tx && tx.pending === true));
  }

  function historicalSettlementProven(row) {
    if (!row) return false;
    if (historicalEvidencePending(row)) return false;
    if (row.actual != null && isFinite(Number(row.actual))) return true;
    if (row.settlement === 'represented') return true;
    if (row.otherIncome === true && Array.isArray(row.recon) && row.recon.length) {
      return true;
    }
    return false;
  }

  function applyHistoricalObservedAmount(row, direction) {
    if (!row || row.actual == null || !isFinite(Number(row.actual))) return;
    const amt = roundCent(Math.abs(Number(row.actual)));
    row.amount = amt;
    row.movement = householdMovement(amt, direction);
  }

  // The observer's one identity-matched receipt for exactly this income
  // occurrence, or null: one representedActuals entry for (id, date), a
  // nonzero actual, one single-leg link that no other entry claims, and that
  // linked transaction posted inside [start, end] at exactly the entry's
  // amount. Shared by the completed-window and current-period paths.
  function singleIdentityIncomeReceipt(id, date, packet, start, end) {
    if (!id || !date || !packet || !start || !end) return null;
    const entries = Array.isArray(packet.representedActuals) ? packet.representedActuals : [];
    const txs = Array.isArray(packet.transactions) ? packet.transactions : [];
    const receiptCents = v => Math.round(Number(v) * 100);
    const claims = entry => {
      const ids = [];
      if (entry && entry.transactionId != null) ids.push(String(entry.transactionId));
      if (entry && Array.isArray(entry.transactionIds)) {
        for (const tid of entry.transactionIds) if (tid != null) ids.push(String(tid));
      }
      return [...new Set(ids)];
    };
    const matches = entries.filter(entry => entry && entry.id === id && entry.date === date);
    if (matches.length !== 1) return null;
    const entry = matches[0];
    if (typeof entry.actual !== 'number' || !isFinite(entry.actual) || receiptCents(entry.actual) === 0) return null;
    if (entry.transactionId == null || (entry.transactionIds != null && !Array.isArray(entry.transactionIds))) return null;
    const own = claims(entry);
    if (own.length !== 1 || own[0] !== String(entry.transactionId)) return null;
    const claimedBy = entries.filter(other => claims(other).includes(own[0])).length;
    if (claimedBy !== 1) return null;
    const posted = txs.filter(tx => tx && tx.id != null && String(tx.id) === own[0]);
    if (posted.length !== 1) return null;
    const tx = posted[0];
    if (tx.pending === true || transactionPendingState(tx) !== 'posted' || !tx.date || (tx.isGroup === true && tx.isLedgerGroup === true)
      || tx.date < start || tx.date > end || receiptCents(tx.amount) !== receiptCents(entry.actual)) return null;
    return entry;
  }

  // Only an existing, uniquely assigned posted payroll receipt qualifies.
  // Its posting date belongs to cash. Its scheduled date owns Income.
  function qualifiedEarlyPayrollLeg(row, entry, packet) {
    const day = entry?.postedOn;
    if (row.id !== 'payroll' || !savingsDate(day) || day >= row.date || entry.pending === true
        || singleIdentityIncomeReceipt(row.id, row.date, packet, day, day) !== entry) return null;
    const tx = packet.transactions.find(t => t?.id != null && String(t.id) === String(entry.transactionId));
    const account = earlyReceiptLegAccount(tx);
    const cents = savingsCents(entry.actual, true);
    if (tx.date !== day || cents == null || cents >= 0 || cents !== savingsCents(tx.amount, true)
        || tx.pending !== false || tx.savingsPostingEvidence !== 'posted' || tx.accountRole !== 'household-cash'
        || !HOUSEHOLD_CHEQUING_IDS.includes(account) || tx.currency !== 'cad'
        || tx.coverageCurrencyConflict === true || tx.pendingPostedAmbiguous === true
        || tx.pendingPostedDuplicate === true || tx.contradictoryEvidence === true) return null;
    return { date: day, pending: false, account, cents };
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
        if (early?.postedOn >= packet.coverageStart && qualifiedEarlyPayrollLeg(row, early, packet)) entry = early;
      }
      if (!entry) return row;
      return Object.assign({}, row, { actual: roundCent(entry.actual),
        ...(row.settlement === 'relied-upon' ? { settlement: 'represented' } : {}),
        historicalReceipt: 'identity-matched' });
    });
  }

  function sealHistoricalIncomeRow(row) {
    if (!row) return row;
    applyHistoricalObservedAmount(row, 'in');
    if (row.settlement === 'received-at-source') return row;
    if (row.notReliedUpon === true || row.settlement === 'not-relied-upon'
        || row.status === 'unresolved') {
      return row;
    }
    if (historicalSettlementProven(row)) {
      if (row.actual != null && isFinite(Number(row.actual))) {
        row.status = 'received';
        row.alreadyInCash = true;
        row.remaining = 0;
      }
      return row;
    }
    row.status = 'planned';
    row.alreadyInCash = false;
    if (row.settlement === 'opening') row.settlement = 'unverified';
    // A pending receipt is still expected: its observed amount, not a
    // zero unplanned figure, is what has not arrived.
    row.remaining = historicalEvidencePending(row)
      ? roundCent(Math.abs(Number(row.amount) || 0))
      : row.planned != null
        ? roundCent(Math.abs(Number(row.planned)))
        : roundCent(Math.abs(Number(row.amount) || 0));
    return row;
  }

  // H2: a completed period's bill settled from a currentPeriodActuals
  // representedActuals entry is PAID only when that entry is backed by
  // posted transactions in the same packet. The entry must be the only one
  // for its occurrence, name its transaction through transactionId (and,
  // for a multi-leg settlement, a transactionIds array that includes it),
  // claim transactions no other entry claims, and each claimed transaction
  // must appear exactly once in the packet, posted. A pending-only entry,
  // an entry with no transaction, or one whose transaction is missing keeps
  // no observed amount: the occurrence stays planned and the period's bill
  // actual is partial. The one explicit owner/trust provenance is an entry
  // the observer emitted under an owner-configured schedule-trust-on-due
  // rule (settlementBasis 'schedule-trust-on-due', no transaction claimed):
  // the owner's standing decision settles it on its due date, and the row
  // keeps PAID with that basis recorded so it is never read as seen.
  // Settlement owned elsewhere is untouched: the card
  // ledger's covered minimum and the minimum-payment contract carry their
  // own posting proof, and an occurrence the packet does not name keeps the
  // incumbent opening record. The observer owns amounts; this gate checks
  // only that the evidence it names exists and is posted.
  function historicalBillSettlementEvidence(opts) {
    const packet = currentPeriodActualsPacket(opts);
    const entries = packet && Array.isArray(packet.representedActuals) ? packet.representedActuals : [];
    const txs = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
    const claims = entry => {
      const ids = [];
      if (entry && entry.transactionId != null) ids.push(String(entry.transactionId));
      if (entry && Array.isArray(entry.transactionIds)) {
        for (const id of entry.transactionIds) if (id != null) ids.push(String(id));
      }
      return [...new Set(ids)];
    };
    // Identical repeated records count once, as the posted-actual display
    // contract counts them: a repeated entry or transaction must match its
    // twin exactly; any difference is a contest and proves nothing.
    const signature = entry => JSON.stringify([claims(entry).sort(), entry.actual, entry.postedOn,
      entry.transactionId == null ? null : String(entry.transactionId),
      entry.transactionIds == null ? null : entry.transactionIds, entry.settlementBasis || null]);
    const byKey = new Map();
    const claimKeys = new Map();
    for (const entry of entries) {
      if (!entry || !entry.id || !entry.date) continue;
      const key = entry.id + '@' + entry.date;
      byKey.set(key, (byKey.get(key) || []).concat([entry]));
      for (const id of claims(entry)) claimKeys.set(id, (claimKeys.get(id) || new Set()).add(key));
    }
    const txById = new Map();
    for (const tx of txs) {
      if (!tx || tx.id == null) continue;
      const id = String(tx.id);
      txById.set(id, (txById.get(id) || []).concat([tx]));
    }
    return key => {
      const matches = byKey.get(key) || [];
      if (!matches.length || matches.some(item => signature(item) !== signature(matches[0]))) return false;
      const entry = matches[0];
      if (entry.settlementBasis === SCHEDULE_TRUST_SETTLEMENT_BASIS) {
        return entry.transactionId == null && entry.transactionIds == null;
      }
      if (entry.transactionId == null) return false;
      if (entry.transactionIds != null && (!Array.isArray(entry.transactionIds)
        || !entry.transactionIds.some(id => id != null && String(id) === String(entry.transactionId)))) return false;
      const own = claims(entry);
      if (!own.length) return false;
      return own.every(id => {
        const owners = claimKeys.get(id);
        if (!owners || owners.size !== 1) return false;
        const found = txById.get(id) || [];
        if (!found.length || found.some(tx => JSON.stringify(tx) !== JSON.stringify(found[0]))) return false;
        return found[0].pending !== true;
      });
    };
  }

  function qualifyHistoricalBillSettlement(row, backed) {
    if (!row) return row;
    const copy = Object.assign({}, row);
    const key = billRowObservationKeys.get(row);
    if (!key || copy.settlement !== 'represented' || copy.minimumCoverage
      || copy.issuerMinimumStatus != null) return copy;
    if (backed(key)) return copy;
    const planned = copy.planned != null && isFinite(Number(copy.planned))
      ? Math.abs(Number(copy.planned)) : copy.amount != null ? Math.abs(Number(copy.amount)) : null;
    copy.actual = null;
    copy.settlement = 'unverified';
    copy.amount = planned == null ? null : roundCent(planned);
    copy.movement = planned == null ? null : householdMovement(planned, 'out');
    copy.settlementEvidence = 'not-established';
    return copy;
  }

  // A completed period is settlement evidence, not an amount due: its
  // actionable remainder stays 0. Unproven rows remain in that period's history.
  function historicalRemainingBills(bills) {
    return roundCent((bills || []).reduce((s, r) => {
      if (!r || r.needsDate) return s;
      if (r.status === 'PAID' || r.status === 'planned' || r.status === 'unknown' || r.partlyPaidRemainder === true) {
        return s;
      }
      const raw = r.remaining != null ? Math.abs(Number(r.remaining))
        : Math.abs(Number(r.amount) || 0);
      return s + raw;
    }, 0));
  }

  // What the completed period's evidence does NOT prove paid: every dated,
  // non-PAID row at its sealed remaining (else amount), so paid + this =
  // total. One unknown amount (or an `unknown` status) makes it unknown,
  // never a smaller known sum. Undated rows keep their own date-unknown
  // handling and are not summed here.
  function historicalUnconfirmedBills(bills) {
    let total = 0;
    for (const r of bills || []) {
      if (!r || r.needsDate || r.status === 'PAID') continue;
      if (r.status === 'unknown') return null;
      const raw = r.remaining != null ? r.remaining : r.amount;
      if (raw == null || !Number.isFinite(Number(raw))) return null;
      total += Math.abs(Number(raw));
    }
    return roundCent(total);
  }

  // The completed-period publication: the figure plus its amount trust.
  // A scheduled bill in the window with an unknown amount (never emitted
  // as a row) makes it unknown. An estimated contributing amount keeps
  // the aggregate estimated: "not confirmed paid" describes payment
  // evidence, not how well the amount itself is known.
  function historicalUnconfirmedBillsPublication(bills, scheduledAmountUnknown) {
    const amount = scheduledAmountUnknown ? null : historicalUnconfirmedBills(bills);
    if (amount == null) return { unconfirmedBills: null, unconfirmedBillsTrust: 'unavailable' };
    const contributing = (bills || []).filter(r => r && !r.needsDate && r.status !== 'PAID');
    const trust = periodWaterfallTotalTrust(contributing, amount,
      r => Number(r.remaining != null ? r.remaining : r.amount));
    if (trust === 'unavailable') return { unconfirmedBills: null, unconfirmedBillsTrust: 'unavailable' };
    const estimated = trust === 'estimated'
      || contributing.some(r => r.displayAmountTrust === 'estimated');
    return { unconfirmedBills: amount, unconfirmedBillsTrust: estimated ? 'estimated' : 'calculated' };
  }

  // D2: a fixed bill paid in part counts its paid movement and its remainder
  // in a bills total, so its full planned cost appears once.
  function partlyPaidRemainderAbs(row) {
    return row && row.partlyPaidRemainder === true && typeof row.remaining === 'number'
      && Number.isFinite(row.remaining) ? Math.abs(row.remaining) : 0;
  }
  function periodDisplayedBillAbs(row) {
    if (!row) return 0;
    if (row.movement != null && isFinite(Number(row.movement))) {
      return Math.abs(Number(row.movement));
    }
    const raw = row.actual != null ? row.actual
      : (row.amount != null ? row.amount : row.planned);
    return Math.abs(Number(raw) || 0);
  }

  // Where the household consistently goes over plan (owner direction, Dale,
  // 2026-11-18; lead ruling option C). Read from saved closes only. A saved
  // lookback row stores overspend null, so each over-plan amount is worked
  // out here as max(0, spent - planned) from the saved row's numbers, on
  // usable rows only (categoryTrendRow). Nothing is rebuilt from the ledger or
  // estimated. A close qualifies only when it was complete at capture
  // (closingState 'complete-at-capture') and has at least one usable row. One
  // close per period (the first captured, as in the reprint). The latest
  // `window` qualifying closes are used; with fewer than `minimum` there is
  // no trend, only the count.
  const CATEGORY_TREND_WINDOW = 6;
  const CATEGORY_TREND_MINIMUM = 3;
  // A saved category row the trend can use: its plan and spend are stored
  // numbers, and its stored plan trust is present and calculated (lead ruling,
  // option C: an estimated plan, such as a carried Lunch Money budget, and a
  // row saved before the store kept row trust are not counted). A saved
  // lookback row stores overspend null, so the over-plan amount is worked
  // out here from the stored planned and spent, never read from overspend.
  function categoryTrendRow(row) {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || row.informational === true) return false;
    // The store's reading rule (scripts/private-period-history-postgres.js,
    // beside ROWS): the plan's trust is plannedTrust ?? trust. The over-plan
    // amount also uses the row's spent, so the row's own trust must be
    // calculated too: a possible duplicate (trust estimated, plannedTrust
    // calculated) has a calculated plan but an estimated spent.
    if ((row.plannedTrust ?? row.trust) !== 'calculated' || row.trust !== 'calculated') return false;
    return typeof row.planned === 'number' && Number.isFinite(row.planned)
      && typeof row.spent === 'number' && Number.isFinite(row.spent);
  }
  function categorySpendingTrends(history) {
    const closings = capturedHistoryRecords(history).filter(record => record.content.kind === 'closing');
    const byPeriod = new Map();
    for (const record of closings.slice().sort((a, b) => String(a.capturedAt).localeCompare(String(b.capturedAt)))) {
      const key = record.content.period.start + '|' + record.content.period.end;
      if (!byPeriod.has(key)) byPeriod.set(key, record);
    }
    const saved = [...byPeriod.values()];
    // A qualifying close was saved complete at capture and has at least one
    // usable category row.
    const qualifying = saved.filter(record => record.content.closingState === 'complete-at-capture'
      && Array.isArray(record.content.publication.householdBudget)
      && record.content.publication.householdBudget.some(categoryTrendRow))
      .sort((a, b) => b.content.period.start.localeCompare(a.content.period.start));
    const used = qualifying.slice(0, CATEGORY_TREND_WINDOW);
    const base = { window: CATEGORY_TREND_WINDOW, minimum: CATEGORY_TREND_MINIMUM,
      savedCloses: saved.length, qualifyingCloses: qualifying.length, periodsUsed: used.length,
      from: used.length ? used[used.length - 1].content.period.start : null,
      through: used.length ? used[0].content.period.end : null };
    if (used.length < CATEGORY_TREND_MINIMUM) {
      return { ...base, status: 'insufficient', trust: 'unavailable', categories: [],
        reason: 'Not enough saved periods yet: a trend needs ' + CATEGORY_TREND_MINIMUM
          + ' pay periods saved complete at their close, with category plans saved as calculated.' };
    }
    const cents = value => Math.round(value * 100);
    const rows = new Map();
    for (const record of used) {
      for (const row of record.content.publication.householdBudget) {
        if (!categoryTrendRow(row)) continue;
        const entry = rows.get(row.id) || { id: row.id, label: null, labelFrom: '', periodsCounted: 0, periodsOver: 0, overCents: 0 };
        if (typeof row.label === 'string' && record.content.period.start > entry.labelFrom) {
          entry.label = row.label; entry.labelFrom = record.content.period.start;
        }
        const overCents = Math.max(0, cents(householdRowSpent(row)) - cents(row.planned));
        entry.periodsCounted += 1;
        if (overCents > 0) { entry.periodsOver += 1; entry.overCents += overCents; }
        rows.set(row.id, entry);
      }
    }
    const categories = [...rows.values()].map(entry => ({
      id: entry.id, label: entry.label, periodsCounted: entry.periodsCounted, periodsOver: entry.periodsOver,
      averageOverspend: entry.periodsOver ? Math.round(entry.overCents / entry.periodsOver) / 100 : null,
      trust: 'calculated',
    })).sort((a, b) => b.periodsOver - a.periodsOver
      || (b.averageOverspend || 0) - (a.averageOverspend || 0) || String(a.label).localeCompare(String(b.label)));
    return { ...base, status: 'ready', trust: 'calculated', categories, reason: null };
  }

  // Chronological projection of completed-period Payday carryover. Copies
  // the incumbent pastPeriodViews carryover fields; does not call
  // paydayBoundaryCash, invent $0, interpolate, or treat unknown as cash.
  // Oldest payday first so the household can see whether leftover at payday
  // has generally risen or fallen. Not income, savings, or a second engine.
  function planPaydayCarryoverTrend(views) {
    const points = [];
    for (let i = 0; i < (views || []).length; i++) {
      const view = views[i];
      if (!view || !view.start) continue;
      const known = view.paydayCarryoverKnown === true
        && view.paydayCarryover != null
        && Number.isFinite(Number(view.paydayCarryover));
      points.push({
        periodStart: view.start,
        periodEnd: view.end || null,
        rangeLabel: view.rangeLabel || null,
        payday: view.paydayCarryoverPayday || null,
        known,
        amount: known ? roundCent(Number(view.paydayCarryover)) : null,
        asOf: known ? (view.paydayCarryoverAsOf || view.paydayCarryoverPayday || null) : null,
        source: known ? (view.paydayCarryoverSource || null) : null,
      });
    }
    points.sort((a, b) => String(a.payday || a.periodEnd || a.periodStart || '')
      .localeCompare(String(b.payday || b.periodEnd || b.periodStart || '')));
    return { points };
  }

  // Same 10-block shape as defaultView, for the next Seaspan payday Forecast
  // already named. Current Balance is the walk's start-of-day cash plus that
  // payday's income — the paydayAllocation available identity, not a new
  // cash engine. Extra and big-purchase set-aside are $0: those are this
  // payday's surplus decisions, not a second future waterfall.
  // NOTE: `sim` must be the complete master walk (knowledgeSim), not the
  // clipped display slice: periodEnd is the full payday period and unpaid
  // joint cash is charged from sim.events, so a shortened display slice
  // would silently drop unpaid expenses from the leftover. PR #484 B1.
  function planNextPeriodView(plan, asOf, action, plans, debts, sim, opts) {
    const nextPayday = (action && action.nextPayday) || null;
    if (!nextPayday) return null;
    const nextCal = paydayCalendar(plan, nextPayday, opts);
    const periodLast = nextCal && nextCal.periodLast;
    if (!periodLast) return null;
    const opening = startOfDayCash(sim, nextPayday);
    if (opening == null) return null;
    const available = roundCent(opening + incomeOnDate(plan, nextPayday, opts));
    const unpaid = unpaidJointCashInRange(plan, nextPayday, periodLast, opts,
      sim && sim.events);
    const days = Math.max(1, diffDays(nextPayday, periodLast) + 1);
    const householdBudget = householdBudgetScaled(plan, days, nextPayday, periodLast);
    const leftover = runningLeftoverFromAlloc(
      available, unpaid, budgetAmountTotal(householdBudget), 0, 0);
    return layoutViewFrom(
      plan, asOf, debts, leftover,
      layoutGlanceFrom(plan, nextPayday, periodLast, asOf, opts),
      householdBudget, { allocated: 0, futureCosts: [] }, plans,
      {
        asOf: nextPayday,
        span: 'pay-period',
        title: 'Next pay period',
        billsHeading: 'Bills this pay period',
        extraLabel: 'Extra this payday',
        cashNote: 'Current Balance. Not credit. Opening this pay period.',
        periodStart: nextPayday,
        periodEnd: periodLast,
      },
      { start: nextPayday, end: periodLast },
      opts
    );
  }

  // One Forecast-owned week from the already-run walk. Opening is that
  // week's sim opening. Leftover subtracts that week's unpaid joint-cash
  // bills and a 7-day owner-target hold. Extra and set-aside stay $0 —
  // those are payday-period allocations, not a weekly leftover Forecast
  // does not compute.
  function planWeekView(plan, asOf, week, plans, debts, opts) {
    if (!week || !week.start || !week.end) return null;
    const opening = week.opening != null && isFinite(Number(week.opening))
      ? roundCent(week.opening) : null;
    if (opening == null) return null;
    const unpaid = unpaidJointCashInRange(plan, week.start, week.end, opts,
      week.events);
    const householdBudget = householdBudgetScaled(plan, 7, week.start, week.end);
    const leftover = runningLeftoverFromAlloc(
      opening, unpaid, budgetAmountTotal(householdBudget), 0, 0);
    return layoutViewFrom(
      plan, asOf, debts, leftover,
      layoutGlanceFrom(plan, week.start, week.end, asOf, opts),
      householdBudget, { allocated: 0, futureCosts: [] }, plans,
      {
        asOf: week.start,
        span: 'week',
        title: 'This week',
        billsHeading: 'Bills this week',
        extraLabel: 'Extra this week',
        cashNote: 'Current Balance. Not credit. Opening this week.',
        periodStart: week.start,
        periodEnd: week.end,
      },
      { start: week.start, end: week.end },
      opts
    );
  }

  function planWeekViews(plan, asOf, plans, debts, sim, opts) {
    return ((sim && sim.weeks) || []).map(week =>
      planWeekView(plan, asOf, week, plans, debts, opts)).filter(Boolean);
  }

  // The sole authority for the current extra-debt target. `plan.nextDollar`
  // states the household policy; this function applies it to current debt
  // facts. The page receives the answer and never compares rates itself.
  // Unknown or equal rates fail closed because the household supplied no
  // tie-breaker. Raw null, missing, or non-finite balances fail closed
  // before numeric coercion — Number(null) is 0 and must not omit a debt.
  // Unknown pending with no proven posted balance also fails. Unknown
  // pending on a positive posted balance keeps the target but is not $0
  // pending: leftover after that posted exposure is not true surplus.
  function debtPriority(plan, debts) {
    const policy = plan && plan.nextDollar;
    const unavailable = reason => ({
      status: 'unavailable', reason, policy: policy && policy.policy || null,
      provenance: policy && policy.provenance || null,
      target: null, nextTarget: null, order: [], consequence: null,
    });
    if (!policy || policy.policy !== OWNER_HIGHEST_INTEREST_POLICY
      || policy.provenance !== 'owner-stated') {
      return unavailable('No incumbent owner-stated extra-debt priority policy is available.');
    }

    const eligible = (debts || []).filter(d => d &&
      (d.id === 'heloc' || (!d.secured && /^Revolving\b/i.test(d.structure || ''))));
    const owing = [];
    for (const d of eligible) {
      if (knownAmount(d.balance) === null) {
        return unavailable(`${d.label || d.id} has an unknown balance.`);
      }
      if (pendingUnknown(d) && !(d.balance > EPSILON)) {
        return unavailable(`${d.label || d.id} may owe an unknown pending balance.`);
      }
      if (knownOwed(d) > EPSILON) owing.push(d);
    }
    for (const d of owing) {
      if (typeof d.rate !== 'number' || !isFinite(d.rate)) {
        return unavailable(`${d.label || d.id} has an unknown interest rate.`);
      }
    }
    for (let i = 0; i < owing.length; i++) {
      for (let j = i + 1; j < owing.length; j++) {
        if (owing[i].rate === owing[j].rate) {
          return unavailable(`${owing[i].label || owing[i].id} and ${owing[j].label || owing[j].id} have equal interest rates; no owner tie-breaker is recorded.`);
        }
      }
    }
    const order = owing.slice().sort((a, b) => b.rate - a.rate).map(d => ({
      id: d.id,
      label: d.label,
      rate: d.rate,
      confidence: d.confidence || null,
      balance: roundCent(knownOwed(d)),
      pendingUnknown: pendingUnknown(d),
    }));
    const target = order[0] || null;
    const nextTarget = order[1] || null;
    const unknownPendingHold = !!(target && order.some(row => row.pendingUnknown));
    return {
      status: target ? 'ready' : 'clear',
      reason: target
        ? (unknownPendingHold
          ? `${target.label || target.id} has unknown pending exposure; cash beyond the proven posted balance is not true surplus.`
          : 'Owner-stated policy sends true surplus to the highest-interest eligible revolving debt or HELOC.')
        : 'No eligible revolving debt or HELOC has a known balance to receive surplus.',
      policy: policy.policy,
      provenance: policy.provenance,
      target,
      nextTarget,
      order,
      consequence: target && nextTarget ? {
        kind: 'next-target',
        condition: 'after-current-target-clears',
        target,
        nextTarget,
      } : null,
    };
  }

  // A scheduled amount's display trust from its row word. A supplied word
  // outside the recognised set (blank, falsy, guessed) is unknown, never a
  // bare figure; an absent word keeps its existing unmarked display.
  function billScheduleDisplayTrust(row) {
    if (row.confidence === 'estimated') return 'estimated';
    if (row.confidence === 'confirmed') return 'calculated';
    return row.confidence != null && !PERIOD_WATERFALL_ROW_TRUST.has(row.confidence) ? 'unknown' : null;
  }

  /* ---------------------------------------------- income dependency date */
  // The latest useful date question for an expected income stream: if that
  // stream never arrives, when does the plan first fall below its cash buffer?
  //
  // The page used to answer this for Amanda by running its own second simulation
  // and selecting the first short day itself. That made a real household
  // deadline an untested page-script authority. Keep the counterfactual here,
  // next to the simulation it depends on, and let pages render the result.
  function incomeDeadline(plan, asOf, incomeId, opts) {
    const base = Object.assign({}, opts || {});
    const stream = (plan.income || []).find(s => s && s.id === incomeId); // #2042: skip a null or non-object entry when looking a stream up by id
    const buffer = base.targetBuffer != null
      ? base.targetBuffer : declaredBuffer(plan);
    const income = incomeReconciliationState(plan, asOf);
    if (income.status === 'unavailable') return { incomeId, status: 'unavailable', reason: income.reason,
      amount: stream ? streamAmount(stream, base) : null, neededBy: null, buffer,
      breachesWithout: null, endingWithout: null };
    if (!stream) {
      return { incomeId, amount: 0, neededBy: null, buffer,
        breachesWithout: false, endingWithout: null };
    }
    // #723: an unusable override is an unknown income, not a zero one, so no
    // "no deadline" answer is published for it.
    if (incomeOverrideState(base, stream.id).invalid) {
      return { incomeId, status: 'unavailable', reason: INCOME_OVERRIDE_INVALID_REASON,
        amount: null, neededBy: null, buffer, breachesWithout: null, endingWithout: null };
    }

    const amount = streamAmount(stream, base) || 0;
    if (!(amount > 0)) {
      return { incomeId, amount: 0, neededBy: null, buffer,
        breachesWithout: false, endingWithout: null };
    }

    const noIncome = simulateModel(plan, asOf, Object.assign({}, base, {
      incomeOverrides: Object.assign({}, base.incomeOverrides || {}, { [incomeId]: 0 }),
    }));
    const notBefore = base.notBefore || asOf;
    const firstShort = noIncome.daily.find(p =>
      p.date >= notBefore && below(p.balance, noIncome.buffer));

    return {
      incomeId,
      amount,
      neededBy: firstShort ? firstShort.date : null,
      buffer: noIncome.buffer,
      breachesWithout: !!firstShort,
      endingWithout: noIncome.ending,
    };
  }

  // Amanda's owner-confirmed Tennis BC salary is two monthly streams.
  // The Plan page still has one household-income deadline, so this
  // composer zeros every Amanda salary stream and reports their combined
  // monthly amount. It does not invent a cadence. Coaching is not a
  // salary stream. The retired amandaTransfer id is not household salary.
  function isAmandaSalaryStream(stream) {
    if (!stream || stream.id === 'amandaTransfer') return false;
    return /tennis\s*bc|amandaSalary|amanda-salary|amandaEmployment|amanda-employment|amanda.?pay/i
      .test(`${stream.id || ''} ${stream.label || ''}`);
  }

  function amandaHouseholdIncomeDeadline(plan, asOf, opts) {
    const base = Object.assign({}, opts || {});
    const streams = ((plan && plan.income) || []).filter(isAmandaSalaryStream);
    // #723: one unusable override makes the combined income unknown, never a
    // smaller or zero sum.
    if (streams.some(stream => incomeOverrideState(base, stream.id).invalid)) {
      const unknownBuffer = base.targetBuffer != null
        ? base.targetBuffer : declaredBuffer(plan);
      return { incomeId: null, status: 'unavailable', reason: INCOME_OVERRIDE_INVALID_REASON,
        amount: null, neededBy: null, buffer: unknownBuffer, breachesWithout: null, endingWithout: null };
    }
    const amount = Math.round(streams.reduce((sum, stream) =>
      sum + (streamAmount(stream, base) || 0), 0) * 100) / 100;
    const buffer = base.targetBuffer != null
      ? base.targetBuffer : declaredBuffer(plan);
    if (!streams.length || !(amount > 0)) {
      return {
        incomeId: null, amount: 0, neededBy: null, buffer,
        breachesWithout: false, endingWithout: null,
      };
    }
    const overrides = Object.assign({}, base.incomeOverrides || {});
    for (const stream of streams.slice(1)) overrides[stream.id] = 0;
    const dep = incomeDeadline(plan, asOf, streams[0].id, Object.assign({}, base, {
      incomeOverrides: overrides,
    }));
    return Object.assign({}, dep, {
      incomeId: streams.map(s => s.id).join(','),
      amount,
    });
  }

  // How much of a funding allocation is drawn on one facility. The page used
  // this to decide whether the HELOC risk names a draw; the HELOC alternative
  // uses the same sum to price the counterfactual. One helper, both callers.
  function drawnOn(funding, debtId) {
    return ((funding && funding.parts) || [])
      .filter(p => p.debtId === debtId)
      .reduce((s, p) => s + p.amount, 0);
  }

  /* ---- retired (old Atlas page) ----
     counterfactuals ran the "if the gap were covered" alternatives only public/plan.js showed. Removed with the old
     Plan page; this stand-in returns the unavailable shape that page already renders and carries no figure. Delete
     with public/plan.js. */
  function counterfactuals() {
    return { status: 'unavailable', reason: 'Plan alternatives are retired with the old Plan page.',
      fullGapCoverage: null, gapFundingAlternatives: [] };
  }

  /* ------------------------------------------------- household budget */
  // What the weekly household cap actually has to cover.
  //
  // Three concepts, kept apart because conflating them is how a plan ends up
  // double-counting its own bills:
  //
  //   DATED       a known bill or commitment sitting on the calendar with a
  //               real date. Already in the forecast as an event. NOT part of
  //               the weekly cap.
  //   ESSENTIAL   normal life that has no reliable date — groceries, fuel,
  //               phones. Owner-target and historical essential remainders
  //               come out of the weekly cap FIRST. Undated current-regime
  //               is reserved daily; dated card-paid services (Bell on the
  //               15th) are reserved on the planning day instead.

  //   DISCRETIONARY  dining, shopping, entertainment. What is left of the cap.
  //
  // Amounts are derived from the generated spending history in periods.json,
  // never copied into data.json — one fact, one home. data.json carries only
  // the classification, any owner override, and any explicit current-regime
  // assumption. A current-regime amount is not historical spending.
  //
  // Where a category also has dated items pointing at it (Shaw inside Telecom,
  // the lacrosse fees inside Sport), the dated amount is SUBTRACTED from the
  // gross (owner target, current-regime, or historical). Without that the
  // plan pays Shaw twice: once on the calendar and once inside the category.
  function budgetBreakdown(plan, periods, opts) {
    opts = opts || {};
    const budget = plan.budget;
    if (!budget || !periods) return null;
    const basis = opts.basis || budget.basis || 'ytd';
    const window = periods.periods && periods.periods[basis];
    if (!window) return null;

    const perMonth = label => {
      const row = (window.spending || []).find(s => s.label === label);
      return row ? row.total / window.months : 0;
    };
    // A month of window, for turning dated items into a monthly equivalent.
    const monthsInWindow = (plan.windowDays || 91) / (365.25 / 12);
    const billMonthly = b => b.frequency === 'biweekly' ? b.amount * 26 / 12
      : b.frequency === 'quarterly' ? b.amount / 3
      : b.frequency === 'yearly' ? b.amount / 12
      : b.frequency === 'once' ? b.amount / monthsInWindow : b.amount;

    // Dated items declare which variable category they would otherwise sit in.
    const datedByCategory = {};
    const addDated = (cat, amount, label, kind) => {
      if (!cat) return;
      (datedByCategory[cat] = datedByCategory[cat] || { total: 0, items: [] });
      datedByCategory[cat].total += amount;
      datedByCategory[cat].items.push({ label, amount, kind });
    };
    // ATLAS-075: a scheduled bill's billMonthly is a regular-price
    // normalization. It is refused (unknown, never averaged) when the
    // schedule is invalid, asOf is unknown, or any occurrence in the
    // window [asOf, asOf + windowDays) is promotional.
    const billEnd = b => b.frequency !== 'once' && typeof b.lastDue === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.lastDue)
      ? b.lastDue : null;
    const scheduleWindow = asOf => ({
      asOf,
      lastIncluded: asOf ? addDays(asOf, (plan.windowDays || 91) - 1) : null,
    });
    const explicitScheduleAsOf = opts.asOf || opts.start || null;
    const defaultSchedule = scheduleWindow(explicitScheduleAsOf);
    // Recommendation already carries its date as budgetTargetAsOf. If there
    // is no explicit window, use that date only for bounded bill schedules,
    // not for Savings relief, settled commitments, or unbounded bills.
    const boundedSchedule = !explicitScheduleAsOf && opts.budgetTargetAsOf
      ? scheduleWindow(opts.budgetTargetAsOf) : defaultSchedule;
    const billMonthlyRefused = (b, window) => billHasAmountSchedule(b)
      && billScheduleBlocksNormalization(b, window.asOf, window.lastIncluded);
    // #1583 (desk ruling (b)): a provider price cutover is never refused for being dated. A window wholly on one side of
    // it takes that side's monthly equivalent (before it: the plan's own price and, under a timing cutover, its own
    // cadence); a window that straddles it, or in which the bill ends, takes its own date-priced occurrences divided by
    // the window's months. A malformed cutover, an unknown window start or an unknown price on either side is unknown.
    const cutoverMonthly = (b, last, { asOf: scheduleAsOf, lastIncluded: scheduleLastIncluded }) => {
      const cut = billPriceCutover(b);
      if (!cut) return null;
      if (cut.invalid || !scheduleAsOf) return { amount: null, reason: cut.invalid ? 'price-cutover-invalid' : 'bill-date-unknown' };
      const endsInWindow = !!(last && last < scheduleLastIncluded);
      if (!endsInWindow && scheduleAsOf >= cut.from) return { amount: billMonthly(b) };
      if (!endsInWindow && scheduleLastIncluded < cut.from) {
        const before = { ...b, amount: cut.amountBefore };
        const prior = b.timingBefore;
        if (prior && typeof prior.from === 'string' && scheduleLastIncluded < prior.from) {
          for (const field of ['frequency', 'day', 'month', 'anchor']) {
            delete before[field];
            if (Object.hasOwn(prior, field)) before[field] = prior[field];
          }
        }
        const price = scheduledInputState(before, 'bill');
        return price.amountUnknown ? { amount: null, reason: 'scheduled-amount-unknown' }
          : { amount: billMonthly({ ...before, amount: price.amount }) };
      }
      // An undated bill never reaches here (billPriceCutover is null for it); the guard keeps the date authority explicit.
      if (billNeedsDate(b)) return { amount: null, reason: 'bill-date-unknown' };
      let total = 0;
      for (const date of occurrences(b, scheduleAsOf, scheduleLastIncluded)) {
        const priced = billOccurrenceAmount(b, date).amount;
        if (priced == null) return { amount: null, reason: 'scheduled-amount-unknown' };
        total += priced;
      }
      return { amount: total / monthsInWindow };
    };
    for (const b of plan.bills || []) {
      if (!billAffectsJointCash(b, plan) && !isCardPaidBill(b, plan)) continue;
      const last = billEnd(b);
      const schedule = last ? boundedSchedule : defaultSchedule;
      // A6 (#726): an undated bill is not dropped as $0 from its category;
      // the category's dated figure is unknown, like a refused schedule.
      const undated = billNeedsDate(b);
      const amountUnknown = scheduledInputState(b, 'bill').amountUnknown;
      if (b.budgetCategory && (undated || amountUnknown || billMonthlyRefused(b, schedule))) {
        addDated(b.budgetCategory, 0, b.label, 'bill');
        const acc = datedByCategory[b.budgetCategory];
        acc.items[acc.items.length - 1] = { label: b.label, amount: null, kind: 'bill',
          reason: undated ? 'bill-date-unknown' : amountUnknown ? 'scheduled-amount-unknown' : 'amount-schedule-unsupported' };
        acc.unknown = true;
        continue;
      }
      if (undated) continue;
      const cutover = cutoverMonthly(b, last, schedule);
      if (cutover) {
        if (!b.budgetCategory) continue;
        if (cutover.amount == null) {
          addDated(b.budgetCategory, 0, b.label, 'bill');
          const acc = datedByCategory[b.budgetCategory];
          acc.items[acc.items.length - 1] = { label: b.label, amount: null, kind: 'bill', reason: cutover.reason };
          acc.unknown = true;
        } else addDated(b.budgetCategory, cutover.amount, b.label, 'bill');
        continue;
      }
      // An ended schedule (lastDue, from an ended reviewed Lunch Money item)
      // is normalised from its own occurrences in the window, so a bill that
      // stops does not keep drawing its full monthly equivalent from the
      // category. Without a window start its share is unknown, like a refused
      // schedule.
      if (last && (!schedule.lastIncluded || last < schedule.lastIncluded)) {
        if (!schedule.asOf) {
          if (b.budgetCategory) {
            addDated(b.budgetCategory, 0, b.label, 'bill');
            const acc = datedByCategory[b.budgetCategory];
            acc.items[acc.items.length - 1] = { label: b.label, amount: null, kind: 'bill', reason: 'bill-date-unknown' };
            acc.unknown = true;
          }
          continue;
        }
        const count = billNeedsDate(b) ? 0 : occurrences(b, schedule.asOf, schedule.lastIncluded).length;
        addDated(b.budgetCategory, count * b.amount / monthsInWindow, b.label, 'bill');
        continue;
      }
      addDated(b.budgetCategory, billMonthly(b), b.label, 'bill');
    }
    // A dated commitment is NOT automatically a draw against the recurring
    // budget for its category. The household budgets ~$250/month of ordinary
    // sports and activities AND saves separately for the Fusion and Burrard
    // fees; netting the season fees off the recurring line concluded that
    // normal sports spending was $0, which is not what the household budgeted.
    // Sinking-fund commitments are therefore tracked apart, not subtracted.
    const sinking = { total: 0, items: [], unknown: false };
    const asOf = opts.asOf || opts.start || null;
    const targetAsOf = opts.budgetTargetAsOf || asOf || periods.asOf || plan.opening && plan.opening.asOf || null;
    const reliefIndex = savingsReliefIndex(plan, asOf, opts);
    for (const c of plan.commitments || []) {
      if ((opts.disabled || []).indexOf(c.id) >= 0) continue;
      if (commitmentSettledBy(c, asOf)) continue;
      const input = scheduledInputState(c, 'commitment');
      if (input.dateUnknown || input.amountUnknown && !(c.amount == null && commitmentHasRange(c))) {
        if (commitmentFlexibility(c) === 'optional') continue;
        if (c.sinkingFund) {
          sinking.unknown = true;
          sinking.items.push({ label: c.label, amount: null, category: c.budgetCategory });
        } else if (c.budgetCategory) {
          const acc = datedByCategory[c.budgetCategory]
            = datedByCategory[c.budgetCategory] || { total: 0, items: [] };
          acc.unknown = true;
          acc.items.push({ label: c.label, amount: null, kind: 'commitment' });
        }
        continue;
      }
      // Settlement uncertainty is judged BEFORE the absent-amount
      // exclusion below (repair round 4, mirroring the round-3 gate and
      // action-list ordering): the exclusion excuses an incumbent
      // no-evidence range, but a valid ranged commitment carrying an
      // effective link has an uncertain remaining under v1, and letting
      // the exclusion swallow the judgment made the linked range vanish
      // from the aggregates — the sinking publication printed the known
      // members' subtotal as the total and a dated range left its
      // category figures numeric. The judgment runs for exactly the rows
      // this loop can judge — a fixed amount judged on the amount, a
      // range judged as a range — and only when a qualifying link
      // actually judges the row; an unlinked row, a row whose links are
      // not yet effective, and every row when no evidence was supplied
      // falls through to exactly its incumbent treatment.
      // A linked payment reduces the future dated draw this figure stands
      // for. Uncertain relief neither smears a figure that is not known
      // nor drops the row (repair round 3): the row keeps its identity
      // with an unknown amount, and the aggregate it feeds is withheld
      // below rather than published as the known items' subtotal.
      const judged = settlementRowRelief(reliefIndex, c,
        c.amount == null ? null : savingsCents(c.amount));
      if (judged && judged.uncertain) {
        if (c.sinkingFund) {
          sinking.unknown = true;
          sinking.items.push({ label: c.label, amount: null, category: c.budgetCategory });
        } else if (c.budgetCategory) {
          const acc = (datedByCategory[c.budgetCategory]
            = datedByCategory[c.budgetCategory] || { total: 0, items: [] });
          acc.unknown = true;
          acc.items.push({ label: c.label, amount: null, kind: 'commitment' });
        }
        continue;
      }
      // Unpriced rows are on the master plan: with no judgment above,
      // a ranged row keeps exactly its incumbent exclusion here.
      if (c.amount == null) continue;
      const perMonth = (judged ? judged.remainingCents / 100 : c.amount) / monthsInWindow;
      if (c.sinkingFund) {
        sinking.total += perMonth;
        sinking.items.push({ label: c.label, amount: perMonth, category: c.budgetCategory });
        continue;
      }
      addDated(c.budgetCategory, perMonth, c.label, 'commitment');
    }

    const categories = (budget.categories || []).map(c => {
      const historical = (c.from || []).reduce((s, label) =>
        s + (label === '@paypal' ? (opts.paypalPerMonth || 0) : perMonth(label)), 0);
      const dated = datedByCategory[c.id] || { total: 0, items: [] };
      // An owner target, when one exists, beats both a current-regime
      // assumption and the historical average. Known current recurring
      // services outrank a blended historical average. The household's
      // next 90 days are better described by what it intends to spend,
      // then by what it currently pays, than by the last eighteen months.
      // A declared Other target with no usable start date, or no real
      // amount, is unknown here: its target and every figure built on it
      // withhold (null), as a withheld dated aggregate does below. It is
      // never applied as if always in effect and never falls back to the
      // historical average or to $0.
      const withheldReason = monthlyOtherTargetWithheldReason(c, targetAsOf);
      const target = withheldReason ? null : ownerTargetMonthly(c, targetAsOf);
      // currentMonthly is the undated current-regime amount — services
      // already on the calendar stay in dated and are not added again.
      // Dated card-paid bills are also current-regime: they occupy dated
      // so historical Telus cannot re-enter the cap, and simulate()
      // reserves them on the planning day instead of a daily smear.
      // This is not a spending-intent target and not a second bill engine.
      const undatedCurrent = c.currentMonthly != null ? Number(c.currentMonthly) : null;
      let cardPaidRefused = false;
      const cardPaidMonthly = ((plan && plan.bills) || []).reduce((sum, b) => {
        if (!b || b.budgetCategory !== c.id) return sum;
        if (!isCardPaidBill(b, plan)) return sum;
        const last = billEnd(b);
        const schedule = last ? boundedSchedule : defaultSchedule;
        if (billNeedsDate(b) || scheduledInputState(b, 'bill').amountUnknown || billMonthlyRefused(b, schedule)) { cardPaidRefused = true; return sum; }
        // A provider price cutover (#1583) takes the same window rule as the dated figure.
        const cutover = cutoverMonthly(b, last, schedule);
        if (cutover && cutover.amount == null) { cardPaidRefused = true; return sum; }
        return sum + (cutover ? cutover.amount : billMonthly(b));
      }, 0);
      // ATLAS-075: a refused card-paid scheduled bill keeps the regime
      // (so gross withholds via the unknown dated total) without a
      // fabricated current figure or a historical-source mislabel.
      const current = undatedCurrent != null ? undatedCurrent
        : cardPaidRefused ? null
        : cardPaidMonthly > 0 ? cardPaidMonthly
        : null;
      const regime = current != null || (undatedCurrent == null && cardPaidRefused);
      // A dated aggregate containing an unknown item is itself unknown:
      // it publishes null, and the figures that consume it (the regime
      // gross that adds it, the planned remainder that nets it off)
      // withhold with it rather than treating the unknown as zero.
      // Independent bases — an owner target, the historical average —
      // stay known (repair round 3).
      const datedTotal = dated.unknown ? null : dated.total;
      const gross = target != null ? target
        : regime ? (datedTotal == null ? null : (undatedCurrent || 0) + datedTotal)
        : historical;
      // A withheld Other target withholds the gross it would have set; the
      // regime or historical fallback above never stands in for it.
      const monthlyGross = withheldReason ? null : gross;
      const reserved = !withheldReason && target == null && undatedCurrent != null ? undatedCurrent : 0;
      const planned = datedTotal == null || monthlyGross == null ? null
        : Math.max(0, monthlyGross - datedTotal - reserved);
      const sinkingHereItems = sinking.items.filter(s => s.category === c.id);
      const sinkingHere = sinkingHereItems.some(s => s.amount == null) ? null
        : sinkingHereItems.reduce((a, s) => a + s.amount, 0);
      // A Lunch Money budget carried forward from an earlier month is an
      // estimate (Q2); the monthly target says so, with its reason.
      const targetCarried = target != null && lunchMoneyTargetCarried(c, targetAsOf);
      return Object.assign({}, c, {
        historical, dated: datedTotal, datedItems: dated.items, target,
        ...(targetCarried ? { targetTrust: 'estimated', targetEstimateReason: LUNCH_MONEY_BUDGET_CARRIED } : {}),
        current,
        // gross is the pre-dated monthly amount — owner target if one exists,
        // else current-regime (undated current + dated), else the historical
        // average. planned is that amount after dated items and reserved
        // current-regime cash are netted off, and is what the weekly cap
        // consumes. reserved stays in essential/required totals and coverage
        // so a card-paid service is not published as if it cost nothing.
        // Cap comparison uses planned only; counting reserved there would
        // overstate the essential need / shortfall against the cap.
        gross: monthlyGross, planned, reserved,
        // Dated commitments saved for separately. Reported, never netted off
        // the recurring line for the same category.
        sinking: sinkingHere,
        // A category whose dated items already exceed its historical average is
        // fully accounted for on the calendar — the dated figure is the better
        // current authority and nothing extra belongs in the weekly cap.
        fullyDated: datedTotal != null && monthlyGross != null && datedTotal > 0 && monthlyGross - datedTotal <= 0,
        ...(withheldReason ? { withheldReason } : {}),
        source: withheldReason || target != null ? 'owner-target'
          : regime ? 'current-regime'
          : 'historical-actual',
      });
    });

    // A category whose planned figure is withheld (its dated aggregate
    // is unknown) withholds the totals it feeds rather than contributing
    // a silent zero (repair round 3). With no withheld figure — every
    // plan without an uncertain dated item — these sums are exactly the
    // incumbent ones.
    const spend = c => c.planned == null ? null : c.planned + (c.reserved || 0);
    const sum = (pred, field) => {
      let total = 0;
      for (const c of categories.filter(pred)) {
        const value = field ? c[field] : spend(c);
        if (value == null) return null;
        total += value;
      }
      return total;
    };
    const isClass = k => c => c.class === k;
    const isRequired = c => c.class === 'essential' || c.class === 'unknown';

    const discretionaryMonthly = sum(isClass('discretionary'));
    // Coverage: essentials + unknown, including reserved current-regime.
    const requiredMonthly = sum(isRequired);
    // What the weekly cap must cover before anything optional happens.
    // Reserved cash is already walked on its own ledger; counting it here
    // overstates the essential need / shortfall against the cap.
    const inCapRequiredMonthly = sum(isRequired, 'planned');
    const inCapDiscretionaryMonthly = sum(isClass('discretionary'), 'planned');

    return {
      basis, basisLabel: window.label, months: window.months, categories,
      essentialMonthly: sum(isClass('essential')),
      discretionaryMonthly,
      unknownMonthly: sum(isClass('unknown')),
      reserveMonthly: sum(isClass('reserve')),
      datedMonthly: categories.some(c => c.dated == null) ? null
        : categories.reduce((s, c) => s + c.dated, 0),
      historicalMonthly: categories.reduce((s, c) => s + c.historical, 0),
      // Major dated commitments the household saves for rather than absorbing
      // into a monthly line — the lacrosse season, camps, registrations.
      sinkingMonthly: sinking.unknown ? null : sinking.total,
      sinkingItems: sinking.items,
      ownerTargetCount: categories.filter(c => c.target != null).length,
      requiredMonthly,
      // The weekly cap measured against the in-cap planned remainder, when a
      // caller says which cap is on screen. Null when none was given — a
      // caller that has not named a cap is asking about the categories, not
      // for a verdict on one.
      cap: categories.some(c => c.planned == null) ? null
        : againstCap(categories, inCapRequiredMonthly, inCapDiscretionaryMonthly, opts),
    };
  }

  /* ------------------------------- the cap in weeks and months, and the room */
  // The household reads a WEEKLY figure; the budget is derived in MONTHS. One
  // conversion sits between them, and it decides a published verdict:
  // "Discretionary room — nothing left. The cap is below what normal life
  // costs."
  //
  // `public/plan.js` owned all of it — its own `WEEKS_PER_MONTH`, `perWeek()`,
  // `recMonthly`, `optional` and `short` — so no test could reach any of it. The
  // constant could be changed from 4.35 to 4.00, moving every budget-derived
  // /wk figure the page publishes by about 8%, and `npm test` stayed green.
  //
  // A month is a year divided by twelve and a week is seven days, so the only
  // honest conversion is the calendar's own: 365.25 / 12 / 7 ≈ 4.3482 weeks a
  // month, Gregorian leap years included.
  //
  // The constant is deliberately NOT exported. A test importing it would prove
  // the engine agrees with itself; the suites re-derive it from the calendar,
  // which is what makes them able to disagree.
  const WEEKS_PER_MONTH = 365.25 / 12 / 7;

  // A weekly cap said in months. Separate from the block below because it needs
  // no budget: `budgetBreakdown` returns null when the spending history has not
  // loaded, and both the Plan page's cap tile and the published-figures
  // snapshot state the monthly equivalent whether or not that history is there.
  // Without this they would each need the constant back.
  function monthlyFromWeekly(weekly) { return weekly * WEEKS_PER_MONTH; }

  function againstCap(categories, requiredMonthly, discretionaryMonthly, opts) {
    const weekly = opts.weeklyCap;
    if (weekly == null) return null;
    const perWeek = m => m / WEEKS_PER_MONTH;
    const monthly = monthlyFromWeekly(weekly);

    const cat = id => categories.find(c => c.id === id)
      || { planned: 0, historical: 0, gross: 0, source: 'historical-actual' };
    const groceries = cat('groceries'), fuel = cat('fuel');
    const foodFuelPlannedMonthly = groceries.planned + fuel.planned;
    const foodFuelHistoricalMonthly = groceries.historical + fuel.historical;
    // Pre-dated monthly amounts and owner-target state are already decided
    // on each category. This block publishes the grocery/fuel pair; it does
    // not choose target vs historical again. planned stays the post-dated
    // amount the weekly cap uses.
    const groceriesMonthly = groceries.gross;
    const fuelMonthly = fuel.gross;
    const groceriesHasOwnerTarget = groceries.source === 'owner-target';

    // Whether the cap leaves anything once the essentials are paid. Measured
    // with the engine's own epsilon rather than the page's bare comparison of
    // two unrounded monthly sums: a cap a hundredth of a cent under the
    // essential need published "nothing left — the cap is below what normal
    // life costs" beside a shortfall of $0/week. Half a cent is finer than any
    // of these figures is published to, so within it the cap MEETS the need.
    const hasDiscretionaryRoom = atLeast(monthly, requiredMonthly);
    const discretionaryRoomMonthly = Math.max(0, monthly - requiredMonthly);
    const essentialShortfallMonthly = Math.max(0, requiredMonthly - monthly);
    const householdDiscretionaryWeekly = perWeek(discretionaryMonthly);

    // The room the cap leaves, against what the household budgets for those
    // categories. This was a SIGNED difference, and that was the wrong shape:
    // the page rendered it unconditionally as "the plan is $Y/wk short of it
    // and something has to give", so a cap leaving MORE room than the budget
    // published "the plan is −$28/wk short of it". Not theoretical — the
    // weekly box has no upper bound, and on the published plan any setting
    // above about $1,771/week reaches it.
    //
    // So: a magnitude that is never negative, and a verdict naming which side
    // it falls on. The page cannot pick the wrong sentence because it is not
    // handed a number whose sign it has to interpret. `meets` is the
    // half-cent band, compared in the unit this sentence publishes.
    const roomWeekly = perWeek(discretionaryRoomMonthly);
    const roomVersusHousehold = {
      verdict: below(roomWeekly, householdDiscretionaryWeekly) ? 'short'
        : below(householdDiscretionaryWeekly, roomWeekly) ? 'exceeds'
          : 'meets',
      weekly: Math.abs(householdDiscretionaryWeekly - roomWeekly),
    };

    const inCapMonthly = requiredMonthly + discretionaryMonthly;

    return {
      // The figure on screen, and the one the recommender solved for. They
      // differ whenever the household has set its own weekly figure, and the
      // budget must be measured against what is being SHOWN — comparing the
      // essentials against a recommendation the page is not displaying
      // describes a plan nobody is looking at.
      weekly,
      recommendedWeekly: opts.recommendedWeekly != null ? opts.recommendedWeekly : null,
      isOverride: opts.recommendedWeekly != null && weekly !== opts.recommendedWeekly,
      monthly,

      essentialMonthly: requiredMonthly,
      essentialWeekly: perWeek(requiredMonthly),

      hasDiscretionaryRoom,
      discretionaryRoomMonthly,
      discretionaryRoomWeekly: perWeek(discretionaryRoomMonthly),
      essentialShortfallMonthly,
      essentialShortfallWeekly: perWeek(essentialShortfallMonthly),

      groceriesPlannedWeekly: perWeek(groceries.planned),
      fuelPlannedWeekly: perWeek(fuel.planned),
      foodFuelPlannedMonthly, foodFuelPlannedWeekly: perWeek(foodFuelPlannedMonthly),
      foodFuelHistoricalMonthly,
      foodFuelHistoricalWeekly: perWeek(foodFuelHistoricalMonthly),
      groceriesMonthly, fuelMonthly, groceriesHasOwnerTarget,

      // What the household's own discretionary budget asks for, and how the
      // room the cap leaves compares with it.
      householdDiscretionaryWeekly,
      roomVersusHousehold,

      inCapMonthly,
      overCapMonthly: Math.max(0, inCapMonthly - monthly),
    };
  }

  /* ------------------------------------------------------ debt projection */
  // Cash and debt are the same story told from two sides, so they are walked
  // together over one event stream. A payment that leaves the chequing account
  // must arrive somewhere: every obligation names the debt it moves and what it
  // does to it, and an "extra debt payment" that only reduced cash would be a
  // rounding error dressed up as progress.
  //
  //   payment     leaves cash, reduces the named balance
  //   capitalise  moves no cash, INCREASES the named balance (the HELOC)
  //
  // Interest: the mortgage and the HELOC already carry theirs as events — the
  // mortgage inside its payment, the HELOC as the monthly capitalising charge —
  // so accruing on top would count it twice. The cards do not, so theirs is
  // accrued daily at the card rate.
  //
  // The projection assumes NO new card spending: the weekly cap is a cash
  // instruction, and these balances only fall if it is honoured in cash.
  //
  // Represented prepaid joint-cash obligation payments are omitted from the
  // cash calendar so they are not reserved again. Opening debt on a dated
  // start does not yet include that principal reduction, so this walk still
  // applies the same scheduled payment. A live-advanced opening overlays
  // posted debt, so those names stay omitted here. Cash-only represented
  // bills never move a facility.
  function expandEventsForDebtWalk(plan, start, end, opts, trace) {
    const represented = representedKeySet(plan, opts, start);
    if (!represented.size || liveOpeningAdvanced(plan, start)) {
      return expandEventsInternal(plan, start, end, opts, trace);
    }
    const kept = expandEventsInternal(plan, start, end, Object.assign({}, opts, {
      keepRepresented: true,
    }), trace);
    const eligible = event => {
      if (!event || !event.id || !event.date) return true;
      if (!represented.has(event.id + '@' + event.date)) return true;
      if (event.kind !== 'obligation' || event.effect === 'capitalise') return false;
      // A receipt identifies a satisfied minimum, not the principal sent.
      // Replaying the contractual minimum would invent another debt reduction
      // when the optional contract has no accepted minimum-intent allocation.
      const original = statementOccurrenceIdentity(plan, event.id, event.scheduledDate || event.date);
      const row = (plan?.obligations || []).find(row => row && row.id === event.id);
      // Optional records on another cycle must not reclassify an older legacy
      // prepaid payment. expandEvents has validated statement records; state
      // supplies only accepted, posted minimum allocations for this as-of.
      const contracted = (row ? CardMinimumContract.statementRows(row, occurrences) : []).some(record => record.scheduledDate === original)
        || cardMinimumState(plan, start, opts).payments.some(payment => payment.id === event.id
          && payment.scheduledDate === original);
      if (contracted && [...(plan?.opening?.representedEvents || []), ...(opts?.representedEvents || [])]
          .some(item => cardMinimumReceiptIdentity(plan, item) === original && item.id === event.id
            && representedEventEffectiveBy(item, start))) return false;
      return prepaidJointCashOutflow(plan, event.id, event.date, start);
    };
    if (trace) trace.items = trace.items.filter(eligible);
    return kept.filter(eligible);
  }

  /* ------------------------------------------------ next due obligation */
  // Which named cash obligation the household owes next, from the SAME
  // expandEvents stream the Plan calendar and nextPaymentOut already read.
  //
  // This used to select from a hand-kept `upcoming` list. That list drifted
  // from the Plan — HELOC 21st vs month-end, Fortis 1st vs 3rd — which is the
  // B74 defect. Eligibility is now the cash-outflow rule, identical to
  // nextPaymentOut:
  //
  //   INFLOW     amount >= 0. Money arriving is not a payment due.
  //   NONCASH    capitalised interest. A real cost, but no cash leaves.
  //   EXTERNAL   jointCash === false is still eligible: the household still
  //              owes it. nextPaymentOut excludes those events because they
  //              are not cash leaving the joint-cash pool.
  //   BEFORE     date < as-of. The tile answers what is next, not what already
  //              left — UNLESS the cash walk still carries it (below).
  //
  // CARRIED    an unpaid or unverified past-due outflow the walk still
  //            deducts at this opening (cashWalkDate moves it to as-of:
  //            onceOutflowDates, or carriedUnresolvedJointCashOutflows for
  //            the priorAsOf gap). It is still owed, so it is due TODAY and
  //            marked overdue with its original scheduled date. Skipping it
  //            told the household the next payment was a later one while
  //            the walk had already taken this one out of today's cash.
  //
  // Earliest eligible date wins. Where two share that date, stream order
  // decides — the forward scan keeps the first and a later equal date never
  // displaces it. That is ONE named obligation. What the whole day costs is
  // nextPaymentOut, which sums every eligible event on that same date.
  // The one rule for "an event dated before as-of that the walk still
  // deducts at as-of". The walk's own date helper decides it, so these
  // lookups cannot disagree with what the cash walk subtracts today.
  // Carried means the walk actually deducts cash for it today: a sent or
  // ledger-covered minimum walks at $0 (applyMinimumSent /
  // withCoveredCardMinimums) and is paid, not overdue. A partly covered
  // one is carried for its uncovered remainder only.
  function carriedPastDue(event, asOf) {
    return !!(event && asOf && event.date < asOf && event.amount < -EPSILON
      && cashWalkDate(event, asOf) === asOf);
  }
  // The date a lookup should treat the event as due: its own date, or
  // as-of when the walk carries it. null = not due on or after as-of.
  function dueOnOrAfter(event, asOf) {
    if (!event) return null;
    if (event.date >= asOf) return event.date;
    return carriedPastDue(event, asOf) ? asOf : null;
  }
  function nextDue(events, asOf) {
    let best = null;
    let bestDate = null;
    for (const event of events || []) {
      if (!(event.amount < 0) || event.kind === 'noncash') continue;
      const date = dueOnOrAfter(event, asOf);
      if (date == null) continue;
      if (!best || date < bestDate) { best = event; bestDate = date; }
    }
    if (!best) return null;
    const overdue = bestDate !== best.date;
    return {
      due: bestDate,
      what: best.label,
      amount: -best.amount,
      daysUntil: diffDays(asOf, bestDate),
      ...(overdue ? { overdue: true, scheduledDate: best.date } : {}),
    };
  }

  /* ------------------------------------------ next payment out */
  // The Plan page tile: the next day cash leaves the household accounts, and
  // ALL of it. Two registrations on one day are one payment as far as the
  // account is concerned; showing the larger of them understates what has to
  // be there.
  //
  // `public/plan.js` used to decide this from `sim.events`: it filtered cash
  // outflows on or after as-of, took the earliest date, and summed every event
  // on that date. Mutating the sum to the single largest outflow left
  // `npm test` green — the mutation B73 recorded, because no test could reach
  // the page expression.
  //
  // Eligibility, unchanged from what the page already meant:
  //
  //   INFLOW     amount >= 0. Money arriving is not a payment out.
  //   NONCASH    capitalised interest. A real cost, but no cash leaves.
  //   EXTERNAL   jointCash === false. A household obligation paid outside
  //              the joint-cash pool is still nextDue, but it is not cash
  //              leaving the household accounts this tile measures.
  //   BEFORE     date < as-of. The tile answers what is next, not what already
  //              left — unless the walk still carries it: then it is cash
  //              leaving TODAY, counted in today's total and marked overdue
  //              (see nextDue, CARRIED). `overdueCount` and `overdueSince`
  //              say how much of the day is carried and since when.
  //
  // Earliest eligible date wins. The day's cash-out is the sum of every
  // eligible event on that date, as a positive amount. One event keeps its
  // own label; several share a count-and-stem label taken from the first
  // event in stream order. Distinct from `nextDue`, which names one
  // obligation from this same stream rather than the day's cash-out total.
  function nextPaymentOut(events, asOf) {
    let date = null;
    const sameDay = [];
    for (const event of events || []) {
      if (!isJointCashOutflow(event)) continue;
      const due = dueOnOrAfter(event, asOf);
      if (due == null) continue;
      if (date == null || due < date) {
        date = due;
        sameDay.length = 0;
        sameDay.push(event);
      } else if (due === date) {
        sameDay.push(event);
      }
    }
    if (!date) return null;
    const dayTotal = sameDay.reduce((cash, event) => cash + event.amount, 0);
    const carried = sameDay.filter(event => event.date !== date);
    return {
      ...(carried.length ? {
        overdueCount: carried.length,
        overdueSince: carried.reduce((min, event) => event.date < min ? event.date : min, carried[0].date),
      } : {}),
      date,
      amount: -dayTotal,
      count: sameDay.length,
      label: sameDay.length === 1
        ? sameDay[0].label
        : `${sameDay.length} payments — ${sameDay[0].label.replace(/ —.*$/, '')} and others`,
      daysUntil: diffDays(asOf, date),
    };
  }

  /* ------------------------------------------------ revolving utilisation */
  // Every facility with a limit, and what is really left on it TODAY.
  //
  // This used to be a second hand-maintained list beside `debts`, and the two
  // had already disagreed: the Travel Visa row said $0 available while the
  // same numbers elsewhere derived $21.69, because one of them knew about the
  // $165.13 of pending charges and the other did not. Derived from the debt
  // records plus the facilities that are not debts (the chequing overdraft),
  // so there is nothing left to drift.
  // A card balance older than the card's current statement cycle is not a
  // current balance (lead dispatch T2, 2026-11-18). The cycle starts on the
  // card's latest statement close day on or before the as-of day, the same
  // monthly cycle the owner-approved statement cadence accepts. The balance
  // date is the card's own stamped balanceAsOf, else the plan opening it was
  // recorded at. A stale balance is still the best known figure, so it is
  // kept and tagged estimated with its date; it is never promoted. A debt
  // with no statement close day is not assessed here.
  function cardStatementCycleStart(asOf, closeDay) {
    const day = Number(closeDay);
    if (!financialDate(asOf) || !Number.isInteger(day) || day < 1 || day > 31) return null;
    const [y, m] = asOf.split('-').map(Number);
    const at = (year, month) => `${year}-${String(month).padStart(2, '0')}-${
      String(Math.min(day, daysInMonth(year, month))).padStart(2, '0')}`;
    const thisMonth = at(y, m);
    return thisMonth <= asOf ? thisMonth : (m === 1 ? at(y - 1, 12) : at(y, m - 1));
  }
  function cardBalanceFreshness(debt, plan, asOf) {
    if (!debt || debt.secured || debt.statementCloseDay == null) return null;
    const cycleStart = cardStatementCycleStart(asOf, debt.statementCloseDay);
    if (!cycleStart) return null;
    const balanceAsOf = financialDate(debt.balanceAsOf)
      || (debt.balanceAsOfUnknown === true ? null : financialDate(plan && plan.opening && plan.opening.asOf));
    if (balanceAsOf && balanceAsOf >= cycleStart) return null;
    return {
      status: 'stale', trust: 'estimated', balanceAsOf: balanceAsOf || null, cycleStart,
      reason: balanceAsOf
        ? `estimate — balance dated ${balanceAsOf}, before this statement cycle (from ${cycleStart}).`
        : `estimate — balance date unknown; this statement cycle started ${cycleStart}.`,
    };
  }
  // The Stack credit lines' verdict on the balance snapshot they publish
  // (Atlas, #1447): the same statement-cycle boundary as cardBalanceFreshness,
  // applied to the published snapshot's own date, never to a separate stamp or
  // the plan opening. 'undated' and 'after-as-of' (a date later than the as-of
  // day) never earn current trust; 'stale' is before this statement cycle;
  // 'current' is inside it; 'not-assessed' has no statement close day.
  function cardBalanceAssessment(debt, plan, asOf, shownDate) {
    const day = financialDate(shownDate);
    if (!day) return { status: 'undated' };
    if (!financialDate(asOf) || day > asOf) return { status: 'after-as-of' };
    const cycleStart = debt && !debt.secured && debt.statementCloseDay != null
      ? cardStatementCycleStart(asOf, debt.statementCloseDay) : null;
    if (!cycleStart) return { status: 'not-assessed' };
    return day >= cycleStart ? { status: 'current', cycleStart }
      : { status: 'stale', trust: 'estimated', balanceAsOf: day, cycleStart };
  }
  function staleCardBalanceList(debts) {
    return (Array.isArray(debts) ? debts : []).filter(d => d && d.balanceTrust === 'estimated' && d.balanceFreshness)
      .map(d => ({ id: d.id, balanceAsOf: d.balanceFreshness.balanceAsOf, cycleStart: d.balanceFreshness.cycleStart }));
  }
  // The tag and date a stale card balance carries wherever it is printed.
  function staleBalanceFields(debt) {
    const f = debt && debt.balanceTrust === 'estimated' && debt.balanceFreshness;
    return f ? { balanceTrust: 'estimated', balanceAsOf: f.balanceAsOf, balanceReason: f.reason } : {};
  }
  // Copies only the debts whose balance is stale.
  function withCardBalanceFreshness(debts, plan, asOf) {
    if (!Array.isArray(debts)) return debts; let changed = false;
    const out = debts.map(d => {
      const freshness = cardBalanceFreshness(d, plan, asOf);
      if (!freshness || (d && d.balanceFreshness)) return d;
      changed = true;
      return { ...d, balanceTrust: 'estimated', balanceFreshness: freshness };
    });
    return changed ? out : debts;
  }

  function utilisation(debts, extra, plan) {
    extra = resolveExtraFacilities(extra, plan);
    debts = withCardBalanceFreshness(debts, plan, plan && plan.opening && plan.opening.asOf);
    const rows = (debts || []).filter(x => x.limit != null).map(x => {
      const unknownPending = pendingUnknown(x);
      const pending = unknownPending ? null : (x.pending || 0);
      if (knownAmount(x.balance) === null) return { id: x.id, label: x.label, posted: null, pending, used: null, limit: x.limit, pendingUnknown: unknownPending, balanceUnknown: true, available: null, overLimit: null, overLimitBy: null, pct: null }; // #1884: limit minus an unreadable balance (the knownAmount rule) has no known answer, never the whole limit; the limit and a known pending stand
      const used = unknownPending ? x.balance : openingBalance(x);
      return {
        id: x.id, label: x.label, posted: x.balance, pending, used, limit: x.limit,
        pendingUnknown: unknownPending,
        available: publishedAvailable(x.limit, used, unknownPending),
        overLimit: publishedOverLimit(x.limit, used, unknownPending),
        overLimitBy: publishedOverLimitBy(x.limit, used, unknownPending),
        pct: x.limit ? (used / x.limit) * 100 : null,
        ...staleBalanceFields(x),
      };
    });
    for (const e of extra || []) {
      const pending = e.pending || 0;
      const used = postedPlusPending(e.used, pending);
      rows.push({
        id: e.id, label: e.label, posted: e.used, pending, used, limit: e.limit,
        available: Math.max(0, e.limit - used),
        overLimit: used > e.limit, overLimitBy: Math.max(0, used - e.limit),
        pct: e.limit ? (used / e.limit) * 100 : null, note: e.note,
        pendingUnknown: false,
      });
    }
    const roomUnknownFrom = [], overLimitUnknownFrom = []; let overLimitKnownCount = 0; // #1884: an unreadable balance may or may not be over its limit, so the over-limit count is unknown, never one that leaves the card out; the count over readable cards is published beside it, qualified
    for (const r of rows) { if ((r.pendingUnknown || r.balanceUnknown) && r.available == null) roomUnknownFrom.push(r.id); if (r.balanceUnknown) overLimitUnknownFrom.push(r.id); else if (r.overLimit === true) overLimitKnownCount += 1; }
    return {
      rows,
      // The headline the Plan quotes. Pending is already inside `used`, so a card that is economically full contributes nothing here. A card
      // whose pending or posted balance is unknown has unpublished room (available null), unknown, not $0: so is the total.
      totalAvailable: roomUnknownFrom.length ? null : rows.reduce((s, r) => s + (r.available || 0), 0),
      ...(roomUnknownFrom.length ? { totalAvailableUnknownFrom: roomUnknownFrom } : {}),
      totalPending: rows.reduce((s, r) => s + (r.pending || 0), 0),
      overLimitCount: overLimitUnknownFrom.length ? null : overLimitKnownCount, ...(overLimitUnknownFrom.length ? { overLimitKnownCount, overLimitUnknownFrom } : {}),
      ...(rows.some(r => r.balanceTrust === 'estimated')
        ? { totalAvailableTrust: 'estimated',
          totalAvailableEstimatedFrom: rows.filter(r => r.balanceTrust === 'estimated').map(r => r.id) } : {}),
    };
  }


  // Planned weekly variable spend from Household Budget / budgetBreakdown.
  // Owner-target and current-regime planned remainders only. Historical
  // actuals are later variance and never become this baseline number.
  // Null when the breakdown cannot be formed — unavailable, not $0.
  function plannedWeeklyVariable(plan, periods, opts) {
    const bd = budgetBreakdown(plan, periods, opts || {});
    if (!bd || !Array.isArray(bd.categories)) return null;
    let monthly = 0;
    for (const c of bd.categories) {
      if (!c) continue;
      // A withheld Other target is unknown, never a $0 contribution.
      if (c.withheldReason) return null;
      if (c.class === 'reserve') continue;
      if (c.source === 'historical-actual') continue;
      const planned = Number(c.planned);
      if (isFinite(planned)) monthly += planned;
    }
    return roundCent(monthly / WEEKS_PER_MONTH);
  }

  function calendarMonthsIntersecting(start, end) {
    const months = [];
    if (!start || !end || start > end) return months;
    let [y, m] = start.split('-').map(Number);
    const [endY, endM] = end.split('-').map(Number);
    while (y < endY || (y === endY && m <= endM)) {
      const last = daysInMonth(y, m);
      const monthStart = `${y}-${String(m).padStart(2, '0')}-01`;
      const monthEnd = `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
      months.push({
        month: `${y}-${String(m).padStart(2, '0')}`,
        year: y,
        start: start > monthStart ? start : monthStart,
        end: end < monthEnd ? end : monthEnd,
      });
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }
    return months;
  }

  // Seaspan payday-to-payday windows intersecting [start, end], clipped
  // to that range the same way the monthly series clips calendar months.
  // Identity is the cycle payday; start/end are the published walk
  // window. Amanda salary does not start or end a window. Fail closed
  // to [] when the incumbent Seaspan payroll stream / biweekly anchor
  // cannot be established.
  //
  // A span that starts after its payday is the as-of residual of that
  // Seaspan cycle — remaining through next payday — not Budget's full
  // This Pay Period. start/end/rangeLabel stay the clipped walk window
  // so stage math is unchanged. cycleStart/cycleEnd/cycleRangeLabel name
  // the full payday-to-payday cycle. displayIdentity is never
  // "This Pay Period".
  function seaspanPayPeriodIdentity(payday, cycleEnd, spanStart, spanEnd) {
    const cycleRangeLabel = formatSpendingCycleRange(payday, cycleEnd);
    let windowKind = 'full-cycle';
    if (spanStart > payday) windowKind = 'as-of-residual';
    else if (spanEnd < cycleEnd) windowKind = 'horizon-clipped';
    return {
      cycleStart: payday,
      cycleEnd,
      cycleRangeLabel,
      windowKind,
      displayIdentity: windowKind === 'as-of-residual'
        ? 'Remaining through next payday'
        : 'Pay period',
    };
  }
  function seaspanPayPeriodsIntersecting(plan, start, end) {
    const from = financialDate(start);
    const to = financialDate(end);
    if (!from || !to || from > to) return [];
    const stream = seaspanPayroll(plan);
    const anchor = stream && financialDate(stream.anchor);
    if (!stream || !anchor) return [];
    const dates = biweeklyDates(anchor, addDays(from, -14), addDays(to, 14));
    const periods = [];
    for (let i = 0; i < dates.length; i++) {
      const payday = dates[i];
      const nextPayday = dates[i + 1] || addDays(payday, 14);
      if (nextPayday <= payday) continue;
      const cycleEnd = addDays(nextPayday, -1);
      if (cycleEnd < from || payday > to) continue;
      const spanStart = payday < from ? from : payday;
      const spanEnd = cycleEnd > to ? to : cycleEnd;
      if (spanStart > spanEnd) continue;
      const identity = seaspanPayPeriodIdentity(payday, cycleEnd, spanStart, spanEnd);
      periods.push({
        payday,
        nextPayday,
        start: spanStart,
        end: spanEnd,
        days: diffDays(spanStart, spanEnd) + 1,
        rangeLabel: formatSpendingCycleRange(spanStart, spanEnd),
        cycleStart: identity.cycleStart,
        cycleEnd: identity.cycleEnd,
        cycleRangeLabel: identity.cycleRangeLabel,
        windowKind: identity.windowKind,
        displayIdentity: identity.displayIdentity,
      });
    }
    return periods;
  }

  function trajectoryUnavailable(reason) {
    return {
      status: 'unavailable',
      reason,
      calculator: 'Forecast',
      writesCanonicalState: false,
      productionWrite: false,
      actionPermission: 'not-granted',
      recommendation: null,
      ranking: null,
      affordability: null,
      payPeriods: [],
      additionalCashRequired: additionalCashRequiredUnavailable(reason),
    };
  }

  // Estimated Dale/Seaspan payroll calculator. Does not change default
  // expandEvents / simulate / recommend semantics. 2026 regular net on
  // the operating plan stays the incumbent modelled amount. 2027 Dale
  // deposits are estimated from salary evidence,
  // plan.payrollPlanningAssumptions, and last-published CRA statutory
  // tables. After the owner-authorized year the regime fails closed
  // until a later year is authorized and independently proved.
  // projectedDalePayroll is the one projected source both the Road Ahead
  // walk and Budget timeline rows consume, including the current row
  // until evidence supersedes the estimate. This function
  // remains the only statutory calculator.
  const SEASPAN_CURRENT_ANNUAL = 158091;
  // Raise date (lead ruling 2026-11-18): Dale's raise anniversary
  // is 1 March (household interview 2026-08-12). Payroll applied the 2026
  // raise from Sun 2026-02-22, the start of the 14-day pay period that
  // contains 1 March (source_intake EMPLOYMENT_PENSION_FACTS_2026-08-13).
  // NEXT_EFFECTIVE is that observed date rolled forward one year. It lands
  // the estimated raise on the cheque whose pay period contains the 1 March
  // anniversary. Do not replace it with the literal 1 March: under the
  // period-start rule below that would move the raise one cheque later.
  // The regime lookup takes a cheque's period start as payday minus 13
  // days, which is not payroll's own period (about payday minus 19 to
  // minus 6); the two agree on which cheque first carries the raise.
  const SEASPAN_RAISE_LAST_EFFECTIVE = '2026-02-22';
  const SEASPAN_RAISE_NEXT_EFFECTIVE = '2027-02-22';
  const SEASPAN_OPTIONAL_PENSION_FROM = '2026-06-19';
  const SEASPAN_BONUS_LAST_DEPOSIT = '2026-02-25';
  const DALE_NET_MODELLED_THROUGH = '2026-12-31';
  const DALE_PAYROLL_REGIME_FROM = '2027-01-01';
  // Owner Dale, 2026-09-25 7:43 PM PT: "Use the 2027 estimated payroll
  // for 2027 pay periods, marked as estimated." projectedDalePayroll
  // publishes that estimate from DALE_PAYROLL_REGIME_FROM through the
  // assumption year. The Road Ahead walk and future/projected Budget
  // timeline rows, including the current row until evidence supersedes
  // it, both consume it. Do not point either path at the
  // other's results. Past rows stay on expandEvents.
  // A later year stays unpublished until a later regime is authorized.

  const SEASPAN_OBSERVED_SALARY_REGIMES = [
    { from: '2025-03-01', annual: 151283, trust: 'observed' },
    { from: SEASPAN_RAISE_LAST_EFFECTIVE, annual: SEASPAN_CURRENT_ANNUAL, trust: 'observed' },
  ];
  const SEASPAN_OBSERVED_BONUS_GROSS = {
    '2024-02-26': 23640.11,
    '2025-02-26': 26441.46,
    '2026-02-25': 29168.11,
  };

  // Incumbent 2026 statutory inputs and the unchanged provincial-credit
  // planning assumption. Do not infer a later year's unpublished figures.
  const CRA_2026_STATUTORY = {
    year: 2026,
    ybe: 3500,
    ympe: 74600,
    yampe: 85000,
    cppRate: 0.0595,
    cppMax: 4230.45,
    cppBaseMax: 3519.45,
    cppBaseShare: 0.0495 / 0.0595,
    cpp2Rate: 0.04,
    cpp2Max: 416,
    eiRate: 0.0163,
    eiMie: 68900,
    eiMax: 1123.07,
    payPeriods: 26,
    federalLowRate: 0.14,
    bpaf: 16452,
    cea: 1501,
    bcBpa: 13216,
    federalBrackets: [
      { upTo: 58523, rate: 0.14, k: 0 },
      { upTo: 117045, rate: 0.205, k: 3804 },
      { upTo: 181440, rate: 0.26, k: 10241 },
      { upTo: 258482, rate: 0.29, k: 15685 },
      { upTo: Infinity, rate: 0.33, k: 26024 },
    ],
    source: 'cra-2026-published',
  };
  // CRA 2027 contribution limits, published (each CRA page shows a "New
  // 2027" row; verified by the lead from the CRA pages, 2026-11-16): CPP
  // YMPE 76,700, basic exemption 3,500, rate 5.75% (base 4.75% + first
  // enhancement 1%), max 4,209.00 = (76,700 - 3,500) x 5.75%; CPP2 YAMPE
  // 87,400, rate 4%, max 428 = (87,400 - 76,700) x 4%; EI outside Quebec
  // MIE 70,800, rate 1.64%, max 1,161.12 = 70,800 x 1.64%.
  const CRA_2027_CONTRIBUTIONS = {
    year: 2027,
    ybe: 3500,
    ympe: 76700,
    yampe: 87400,
    cppRate: 0.0575,
    cppMax: 4209.00,
    cpp2Rate: 0.04,
    cpp2Max: 428,
    eiRate: 0.0164,
    eiMie: 70800,
    eiMax: 1161.12,
    payPeriods: 26,
    source: 'cra-2027-published',
  };
  const BC_BRACKETS_2026_H1 = [
    { upTo: 50363, rate: 0.0506, k: 0 },
    { upTo: 100728, rate: 0.077, k: 1330 },
    { upTo: 115648, rate: 0.105, k: 4150 },
    { upTo: 140430, rate: 0.1229, k: 6220 },
    { upTo: 190405, rate: 0.147, k: 9604 },
    { upTo: 265545, rate: 0.168, k: 13603 },
    { upTo: Infinity, rate: 0.205, k: 23428 },
  ];
  const BC_BRACKETS_2026_H2 = [
    { upTo: 50363, rate: 0.0614, k: 0 },
    { upTo: 100728, rate: 0.077, k: 786 },
    { upTo: 115648, rate: 0.105, k: 3606 },
    { upTo: 140430, rate: 0.1229, k: 5676 },
    { upTo: 190405, rate: 0.147, k: 9061 },
    { upTo: 265545, rate: 0.168, k: 13059 },
    { upTo: Infinity, rate: 0.205, k: 22884 },
  ];
  const BC_BRACKETS_2027 = [
    { upTo: 50363, rate: 0.056, k: 0 },
    { upTo: 100728, rate: 0.077, k: 1058 },
    { upTo: 115648, rate: 0.105, k: 3878 },
    { upTo: 140430, rate: 0.1229, k: 5948 },
    { upTo: 190405, rate: 0.147, k: 9332 },
    { upTo: 265545, rate: 0.168, k: 13331 },
    { upTo: Infinity, rate: 0.205, k: 23156 },
  ];

  function isSeaspanPayrollEvidenceStream(stream) {
    if (!isDalePayrollStream(stream)) return false;
    return /seaspan/i.test(`${stream.id || ''} ${stream.label || ''}`);
  }
  function isDaleBonusStream(stream) {
    if (!isDalePayrollStream(stream)) return false;
    return /bonus/i.test(`${stream.id || ''} ${stream.label || ''}`);
  }
  function incomeStreamFor(plan, event) {
    if (!event) return null;
    const rows = (plan && plan.income) || [];
    return rows.find(s => s && s.id === event.id) || event;
  }
  function seaspanBiweeklyGross(annual) {
    return roundCent(Number(annual) / 26);
  }
  function readPayrollPlanningAssumptions(plan) {
    const row = plan && plan.payrollPlanningAssumptions;
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
    const salaryRaiseFactor = Number(row.salaryRaiseFactor);
    const bonusRate = Number(row.bonusRate);
    const authorizedThroughYear = Number(row.authorizedThroughYear);
    if (!Number.isFinite(salaryRaiseFactor) || salaryRaiseFactor <= 0) return null;
    if (!Number.isFinite(bonusRate) || bonusRate < 0) return null;
    if (!Number.isInteger(authorizedThroughYear) || authorizedThroughYear < 1000) return null;
    return {
      salaryRaiseFactor,
      bonusRate,
      authorizedThroughYear,
      estimatedThrough: `${authorizedThroughYear}-12-31`,
      unavailableFrom: `${authorizedThroughYear + 1}-01-01`,
      trust: 'estimated',
      source: 'plan.payrollPlanningAssumptions',
    };
  }
  function seaspanSalaryRegimes(assumptions) {
    const rows = SEASPAN_OBSERVED_SALARY_REGIMES.slice();
    if (assumptions) {
      rows.push({
        from: SEASPAN_RAISE_NEXT_EFFECTIVE,
        annual: roundCent(SEASPAN_CURRENT_ANNUAL * assumptions.salaryRaiseFactor),
        trust: 'estimated',
        planningAssumption: 'plan.payrollPlanningAssumptions.salaryRaiseFactor',
      });
    }
    return rows;
  }
  function seaspanSalaryOnPeriodStart(periodStart, assumptions) {
    const through = assumptions && assumptions.estimatedThrough;
    if (!periodStart || (through && periodStart > through)) return null;
    let found = null;
    for (const row of seaspanSalaryRegimes(assumptions)) {
      if (periodStart >= row.from) found = row;
    }
    return found;
  }
  function seaspanEmployeePensionRate(date) {
    return date >= SEASPAN_OPTIONAL_PENSION_FROM ? 0.06 : 0.05;
  }
  function payrollStatutoryForDate(date) {
    const year = Number(String(date).slice(0, 4));
    const bc = date < '2026-07-01'
      ? { brackets: BC_BRACKETS_2026_H1, low: 0.0506, label: 'bc-2026-h1' }
      : date < '2027-01-01'
        ? { brackets: BC_BRACKETS_2026_H2, low: 0.0614, label: 'bc-2026-h2-prorated' }
        : { brackets: BC_BRACKETS_2027, low: 0.056, label: 'bc-2027-subsequent-paused-indexation' };
    // Contribution deductions and the federal table select the pay date.
    // Keep the existing provincial addend and withholding approximation.
    const contributions2027 = year === 2027;
    return {
      year: year,
      tableYear: contributions2027 ? 2027 : 2026,
      params: contributions2027 ? CRA_2027_CONTRIBUTIONS : CRA_2026_STATUTORY,
      taxParams: CRA_2026_STATUTORY,
      federalTaxParams: year === 2027 ? CRA_2027_FEDERAL : CRA_2026_STATUTORY,
      bc,
      source: year <= 2026
        ? 'cra-2026-published'
        : contributions2027
          ? 'cra-2027-published-contributions;tax-cra-2027-published'
          : 'cra-2026-last-published-planning-assumption',
    };
  }
  function taxBracket(table, amount) {
    for (const row of table) {
      if (amount <= row.upTo) return row;
    }
    return table[table.length - 1];
  }
  function t4127AnnualTax(A, statutory, cppExhausted, eiExhausted) {
    const p = statutory.taxParams || statutory.params;
    const credit = statutory.federalTaxParams || p; // the pay year's CPP/EI maximums (#2299)
    const federal = t4127FederalAnnualTax(A, credit);
    const pb = taxBracket(statutory.bc.brackets, A);
    const provincial = Math.max(0, pb.rate * A - pb.k
      - statutory.bc.low * p.bcBpa
      - statutory.bc.low * (credit.cppBaseMax + credit.eiMax));
    return federal + provincial;
  }
  function t4127RegularTax(gross, pension, statutory) {
    const p = statutory.taxParams || statutory.params;
    const A = p.payPeriods * (gross - pension);
    return roundCent(t4127AnnualTax(A, statutory) / p.payPeriods);
  }
  function t4127BonusTax(regularGross, regularPension, bonusGross, statutory) {
    const p = statutory.taxParams || statutory.params;
    const A0 = p.payPeriods * (regularGross - regularPension);
    const A1 = A0 + bonusGross;
    return roundCent(t4127AnnualTax(A1, statutory) - t4127AnnualTax(A0, statutory));
  }
  function newPayrollAccumulator() {
    return { ytdPen: 0, ytdIns: 0, cppPaid: 0, cpp2Paid: 0, eiPaid: 0 };
  }
  function applyStatutoryDeductions(acc, gross, kind, statutory) {
    const p = statutory.params;
    const exemption = kind === 'regular' ? (p.ybe / p.payPeriods) : 0;
    const roomYmpe = Math.max(0, p.ympe - acc.ytdPen);
    const firstCeiling = Math.min(gross, roomYmpe);
    const cppContrib = Math.max(0, firstCeiling - Math.min(exemption, firstCeiling));
    let cpp = roundCent(cppContrib * p.cppRate);
    cpp = Math.min(cpp, roundCent(Math.max(0, p.cppMax - acc.cppPaid)));

    const ytdPenAfter = acc.ytdPen + gross;
    const cpp2Earn = Math.max(0, Math.min(ytdPenAfter, p.yampe) - Math.max(acc.ytdPen, p.ympe));
    let cpp2 = roundCent(cpp2Earn * p.cpp2Rate);
    cpp2 = Math.min(cpp2, roundCent(Math.max(0, p.cpp2Max - acc.cpp2Paid)));

    const roomMie = Math.max(0, p.eiMie - acc.ytdIns);
    let ei = roundCent(Math.min(gross, roomMie) * p.eiRate);
    ei = Math.min(ei, roundCent(Math.max(0, p.eiMax - acc.eiPaid)));

    acc.ytdPen = ytdPenAfter;
    acc.ytdIns = acc.ytdIns + gross;
    acc.cppPaid = roundCent(acc.cppPaid + cpp);
    acc.cpp2Paid = roundCent(acc.cpp2Paid + cpp2);
    acc.eiPaid = roundCent(acc.eiPaid + ei);
    return { cpp, cpp2, ei };
  }
  function bonusGrossForYear(year, assumptions) {
    const observed = Object.keys(SEASPAN_OBSERVED_BONUS_GROSS).find(d => d.slice(0, 4) === String(year));
    if (observed) return { gross: SEASPAN_OBSERVED_BONUS_GROSS[observed], date: observed, trust: 'observed' };
    if (!assumptions) return null;
    if (Number(year) > 2026 && Number(year) <= assumptions.authorizedThroughYear) {
      const monthDay = SEASPAN_BONUS_LAST_DEPOSIT.slice(5);
      return {
        gross: roundCent(SEASPAN_CURRENT_ANNUAL * assumptions.bonusRate),
        date: `${year}-${monthDay}`,
        trust: 'estimated',
      };
    }
    return null;
  }
  function daleEstimatedPayrollDeposits(plan, start, end, savingsProjectionBonusMonthEnd) {
    const rows = (plan && plan.income) || [];
    const stream = rows.find(row => row
      && isSeaspanPayrollEvidenceStream(row)
      && row.frequency === 'biweekly'
      && row.anchor) || null;
    if (!isSeaspanPayrollEvidenceStream(stream)) {
      return {
        status: 'unavailable',
        reason: 'Seaspan payroll evidence is required to estimate a Dale net.',
        deposits: [],
      };
    }
    const assumptions = readPayrollPlanningAssumptions(plan);
    if (!assumptions) {
      return {
        status: 'unavailable',
        reason: 'Owner payroll planning assumptions are required to estimate a Dale net.',
        deposits: [],
      };
    }
    const anchor = financialDate(stream.anchor);
    if (!anchor || !start || !end || start > end) {
      return {
        status: 'unavailable',
        reason: 'A Seaspan payday calendar is required to estimate a Dale net.',
        deposits: [],
      };
    }
    const walkStart = `${start.slice(0, 4)}-01-01`;
    const paydays = biweeklyDates(anchor, walkStart, end);
    const byDate = [];
    const years = new Set(paydays.map(d => d.slice(0, 4)));
    if (end >= DALE_PAYROLL_REGIME_FROM || start < DALE_PAYROLL_REGIME_FROM) {
      for (let y = Number(walkStart.slice(0, 4)); y <= Number(end.slice(0, 4)); y++) years.add(String(y));
    }
    const bonusByDate = new Map();
    for (const y of years) {
      const bonus = bonusGrossForYear(Number(y), assumptions);
      // Read-only savings projection timing. Move the estimate before payroll
      // statutory accumulation so later regular nets use the same dated walk.
      if (bonus && bonus.trust === 'estimated' && y === '2027' && savingsProjectionBonusMonthEnd === true) {
        // #823: keep the default-basis date as the occurrence identity.
        bonus.scheduledDate = bonus.date;
        bonus.date = '2027-02-28';
      }
      if (bonus && bonus.date >= walkStart && bonus.date <= end) bonusByDate.set(bonus.date, bonus);
    }
    const dates = Array.from(new Set(paydays.concat(Array.from(bonusByDate.keys())))).sort();
    const accByYear = new Map();
    const deposits = [];
    let currentRegular = null;
    for (const date of dates) {
      if (date > end) break;
      if (date > assumptions.estimatedThrough) continue;
      const year = date.slice(0, 4);
      if (!accByYear.has(year)) accByYear.set(year, newPayrollAccumulator());
      const acc = accByYear.get(year);
      const statutory = payrollStatutoryForDate(date);
      const bonus = bonusByDate.get(date);
      if (bonus) {
        const regular = currentRegular || {
          gross: seaspanBiweeklyGross(SEASPAN_CURRENT_ANNUAL),
          pension: roundCent(seaspanBiweeklyGross(SEASPAN_CURRENT_ANNUAL) * seaspanEmployeePensionRate(date)),
        };
        const deds = applyStatutoryDeductions(acc, bonus.gross, 'bonus', statutory);
        const tax = t4127BonusTax(regular.gross, regular.pension, bonus.gross, statutory);
        const net = roundCent(bonus.gross - tax - deds.cpp - deds.cpp2 - deds.ei);
        deposits.push({
          date,
          kind: 'bonus',
          id: 'payrollBonus',
          ...(bonus.scheduledDate ? { scheduledDate: bonus.scheduledDate } : {}),
          label: 'Payroll bonus — Seaspan',
          gross: bonus.gross,
          pension: 0,
          tax, cpp: deds.cpp, cpp2: deds.cpp2, ei: deds.ei, net,
          confidence: 'estimated',
          trust: bonus.trust === 'observed' ? 'estimated' : 'estimated',
          salaryAnnual: SEASPAN_CURRENT_ANNUAL,
          statutoryYear: statutory.year,
          statutorySource: statutory.source,
        });
      }
      if (paydays.indexOf(date) < 0) continue;
      const periodStart = addDays(date, -13);
      const salary = seaspanSalaryOnPeriodStart(periodStart, assumptions);
      if (!salary) continue;
      const gross = seaspanBiweeklyGross(salary.annual);
      const pension = roundCent(gross * seaspanEmployeePensionRate(date));
      currentRegular = { gross, pension, annual: salary.annual };
      const deds = applyStatutoryDeductions(acc, gross, 'regular', statutory);
      const tax = t4127RegularTax(gross, pension, statutory);
      const net = roundCent(gross - tax - deds.cpp - deds.cpp2 - deds.ei - pension);
      deposits.push({
        date,
        kind: 'regular',
        id: stream.id || 'payroll',
        label: stream.label || 'Payroll — Seaspan',
        gross, pension, tax,
        cpp: deds.cpp, cpp2: deds.cpp2, ei: deds.ei, net,
        confidence: 'estimated',
        trust: 'estimated',
        salaryAnnual: salary.annual,
        salaryTrust: salary.trust,
        statutoryYear: statutory.year,
        statutorySource: statutory.source,
      });
    }
    return {
      status: 'ready',
      deposits: deposits.filter(d =>
        d.date >= start && d.date <= end && d.date <= assumptions.estimatedThrough),
      allDeposits: deposits,
      calendarAnchor: anchor,
      planningAssumptions: {
        salaryRaiseFactor: assumptions.salaryRaiseFactor,
        salaryRaiseEffective: SEASPAN_RAISE_NEXT_EFFECTIVE,
        salaryRaiseDerivedFrom: SEASPAN_RAISE_LAST_EFFECTIVE,
        bonusRate: assumptions.bonusRate,
        bonusEligibleBasis: SEASPAN_CURRENT_ANNUAL,
        authorizedThroughYear: assumptions.authorizedThroughYear,
        estimatedThrough: assumptions.estimatedThrough,
        unavailableFrom: assumptions.unavailableFrom,
        source: assumptions.source,
        trust: 'estimated',
      },
    };
  }

  // One Forecast-owned projected Dale payroll source. daleEstimatedPayrollDeposits
  // remains the only statutory calculator, including the deposit-year CPP/EI
  // reset and the February bonus. This wrapper does not mint a second net.
  // Deposits before 2027-01-01 are not projected. A key already represented
  // at this financial date is omitted so the same cheque is not counted
  // twice. The Road Ahead walk and Budget timeline rows, including the
  // current row until evidence supersedes the estimate, both consume the
  // returned deposits. .regime is the untouched calculator
  // result, so the walk's published regime object stays the same object
  // the calculator returned.
  function projectedDalePayroll(plan, start, end, opts) {
    const regime = daleEstimatedPayrollDeposits(plan, start, end, opts && opts.savingsProjectionBonusMonthEnd);
    const regimeReady = !!(regime && regime.status === 'ready');
    const planning = regimeReady ? regime.planningAssumptions : null;
    const estimatedThrough = planning && planning.estimatedThrough;
    const unavailableFrom = planning && planning.unavailableFrom;
    const asOf = (opts && opts.asOf) || start;
    const superseded = representedKeySet(plan, opts || {}, asOf);
    // #823: an accepted owner one-off replacement drops exactly the one
    // modelled occurrence it names (default-basis date), once, here.
    const replaced = oneOffSupersedeAudit(plan).accepted;
    const deposits = [];
    if (regimeReady) {
      for (const dep of regime.deposits || []) {
        if (!dep || !dep.date || dep.date < DALE_PAYROLL_REGIME_FROM) continue;
        if (estimatedThrough && dep.date > estimatedThrough) continue;
        if (superseded.has(dep.id + '@' + dep.date)) continue;
        if (replaced.has(dep.id + '@' + (dep.scheduledDate || dep.date))) continue;
        deposits.push(dep);
      }
    }
    return {
      status: regimeReady ? 'ready' : 'unavailable',
      deposits,
      estimatedThrough: regimeReady ? estimatedThrough : null,
      unavailableFrom: regimeReady ? unavailableFrom : null,
      regime,
    };
  }

  // Road Ahead normal-spending input only. Owner Household Budget
  // targets stay on the plan. Income, bills, obligations, and dated
  // commitments stay on expandEvents. This is not a second planner,
  // not a historical store, and not an established household average.
  // Up to the engine's standard six-period lookback of closed pay periods
  // feeds the estimate (lead dispatch T3): the most recent closed periods,
  // newest first, while each one's transaction coverage establishes it.
  const NORMAL_SPENDING_CLOSED_PERIODS = 6;
  const provisionalNormalSpendingPhrase = closed =>
    `Normal spending estimate based on ${closed + 1} pay periods — ${closed} completed actual${closed === 1 ? '' : 's'} + current-period estimate.`;
  const PROVISIONAL_NORMAL_SPENDING_RULE =
    'provisional pay-period normal spending = (completed posted actual + current full-period estimate) / 2';
  const provisionalNormalSpendingRule = closed => closed === 1 ? PROVISIONAL_NORMAL_SPENDING_RULE
    : `provisional pay-period normal spending = (sum of ${closed} completed posted actuals + current full-period estimate) / ${closed + 1}`;

  function normalSpendingCoverageUsable(state) {
    return !!(state && (state.remainingClaim === 'precise'
      || state.remainingClaim === 'posted-only'));
  }

  function representedCommitmentTransaction(tx, plan, packet) {
    if (!tx || tx.id == null) return false;
    const id = String(tx.id);
    const commitmentIds = new Set();
    for (const row of (plan && plan.commitments) || []) {
      if (row && row.id) commitmentIds.add(row.id);
    }
    if (!commitmentIds.size) return false;
    const rows = packet && Array.isArray(packet.representedActuals)
      ? packet.representedActuals : [];
    for (const row of rows) {
      if (!row || !commitmentIds.has(row.id)) continue;
      if (row.transactionId != null && String(row.transactionId) === id) return true;
      if (Array.isArray(row.transactionIds)
        && row.transactionIds.some(value => value != null && String(value) === id)) {
        return true;
      }
    }
    return false;
  }

  // Eligible normal household consumption for one Seaspan window.
  // Membership is classifyCurrentPeriodTransaction plus the incumbent
  // Household Budget supporting-spend predicate, so unassigned Other
  // Spending counts and the owner other-spend target is not a substitute
  // for it. Posted-only drops pending. Current-period pending counts only
  // when pending coverage is precise, and a pending→posted twin counts once.
  function eligibleNormalSpendInWindow(plan, packet, start, end, mode) {
    const classifyOpts = {
      packet,
      currentPeriodActuals: packet,
    };
    const duplicateIds = pendingPostedDuplicateIdSet(packet);
    const countPending = mode === 'current-precise';
    const byCategory = new Map();
    let total = 0;
    const txs = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
    for (const tx of txs) {
      if (!tx || !tx.date || tx.date < start || tx.date > end) continue;
      if (skipSplitParent(tx, packet)) continue;
      if (representedCommitmentTransaction(tx, plan, packet)) continue;
      const cls = classifyCurrentPeriodTransaction(tx, plan, classifyOpts);
      if (!householdBudgetSupportingSpendEligible(cls)) continue;
      const state = transactionPendingState(tx);
      if (state !== 'posted') {
        if (!countPending) continue;
        if (isPossibleReplacementPending(tx, duplicateIds)) continue;
      }
      const amt = Number(tx.amount);
      if (!isFinite(amt) || !(amt > EPSILON)) continue;
      const catId = cls.atlasRow || cls.categoryId;
      const named = !!(catId
        && CALENDAR_PERIOD_BUDGET_IDS.indexOf(catId) >= 0
        && !cls.needsConfirmation
        && cls.kind !== 'unclassified'
        && !isUncategorisedRemainderSpend(cls));
      if (named) {
        byCategory.set(catId, roundCent((byCategory.get(catId) || 0) + amt));
      }
      total = roundCent(total + amt);
    }
    return { byCategory, total };
  }

  function currentPeriodRemainingReserve(plan, cycleStart, byCategory) {
    let remaining = 0;
    for (const cat of (plan && plan.budget && plan.budget.categories) || []) {
      if (!cat || !cat.id) continue;
      if (CALENDAR_PERIOD_BUDGET_IDS.indexOf(cat.id) < 0) continue;
      const planned = paydayCyclePlanned(cat, cycleStart, plan);
      if (planned == null || !isFinite(planned)) continue;
      const spent = byCategory && byCategory.get(cat.id) || 0;
      remaining = roundCent(remaining + Math.max(0, planned - spent));
    }
    return remaining;
  }

  function unavailableNormalSpending(reason, completedPeriod, currentPeriod) {
    return {
      status: 'unavailable',
      fallback: 'planned-household-budget',
      reason,
      phrase: null,
      rule: PROVISIONAL_NORMAL_SPENDING_RULE,
      payPeriodAmount: null,
      weeklyVariable: null,
      trust: 'unavailable',
      establishedHouseholdAverage: false,
      completedPeriod: completedPeriod || null,
      currentPeriod: currentPeriod || null,
    };
  }

  function periodWindow(cycle, role) {
    if (!cycle) return null;
    return {
      role,
      start: cycle.start,
      end: cycle.end,
      rangeLabel: cycle.rangeLabel || formatSpendingCycleRange(cycle.start, cycle.end),
    };
  }

  // Same two windows as the provisional baseline, split by the category
  // cents already inside that blend. Named rows are classified Household
  // Budget categories. Eligible spend that is in the total and not in a
  // named category is the incumbent Other spending residual. Owner-target
  // amounts are not added on top. Returns null when the split does not
  // equal the published 14-day amount — the caller keeps one estimate line.
  function normalSpendingCategoryAttribution(plan, completedSpends, currentSpend, cycleStart, payPeriodAmount) {
    const completedMaps = (completedSpends || []).map(row => row && row.byCategory);
    const currentMap = currentSpend && currentSpend.byCategory;
    if (!completedMaps.length || completedMaps.some(map => !map) || !currentMap) return null;
    const divisor = completedMaps.length + 1;
    const rows = [];
    let named = 0;
    for (const cat of (plan && plan.budget && plan.budget.categories) || []) {
      if (!cat || !cat.id || cat.class === 'reserve') continue;
      const completed = roundCent(completedMaps.reduce((sum, map) => sum + (map.get(cat.id) || 0), 0));
      const spent = roundCent(currentMap.get(cat.id) || 0);
      let remaining = 0;
      if (CALENDAR_PERIOD_BUDGET_IDS.indexOf(cat.id) >= 0) {
        const planned = paydayCyclePlanned(cat, cycleStart, plan);
        if (planned != null && isFinite(planned)) {
          remaining = roundCent(Math.max(0, planned - spent));
        }
      }
      const amount = roundCent((completed + roundCent(spent + remaining)) / divisor);
      if (!(amount > 0)) continue;
      named = roundCent(named + amount);
      rows.push({
        id: cat.id,
        label: cat.ownerLine || cat.label || DEFAULT_VIEW_BUDGET_LABELS[cat.id] || cat.id,
        amount,
      });
    }
    const unassigned = roundCent(payPeriodAmount - named);
    if (unassigned < 0) return null;
    if (unassigned > 0) {
      rows.push({
        id: OTHER_SPENDING_ID,
        label: 'Other spending',
        amount: unassigned,
      });
      named = roundCent(named + unassigned);
    }
    if (!rows.length || named !== roundCent(payPeriodAmount)) return null;
    return rows;
  }

  // Provisional baseline for the Road Ahead walk: covered closed periods plus the current estimate.
  // Input A is posted actuals on the previous Seaspan cycle.
  // Input B is this cycle's eligible actual-to-date plus the unspent
  // incumbent payday reserve (max(planned, spent) − spent). Not a
  // partial-period extrapolation and not the owner other-spend target.
  // Incomplete coverage returns unavailable with no amount, never $0.
  function provisionalRecentNormalSpending(plan, asOf, opts) {
    const day = financialDate(asOf);
    const current = day && spendingCycle(plan, day);
    const previousList = day ? completedPayPeriodWindows(plan, day, NORMAL_SPENDING_CLOSED_PERIODS) : [];
    const previous = previousList && previousList[0];
    const completedWindow = periodWindow(previous, 'completed-actual');
    const currentWindow = periodWindow(current, 'current-full-period-estimate');
    if (!day || !current || !current.start || !previous || !previous.start) {
      return unavailableNormalSpending(
        'Recent pay-period normal spending is unavailable because Forecast could not name the current and previous Seaspan pay periods. Road Ahead is using the planned Household Budget trajectory. Not $0.',
        completedWindow,
        currentWindow);
    }
    const packet = currentPeriodActualsPacket(opts);
    if (!packet || !Array.isArray(packet.transactions)) {
      return unavailableNormalSpending(
        'Recent pay-period normal spending is unavailable because no transaction actuals were supplied. Road Ahead is using the planned Household Budget trajectory. Not $0.',
        completedWindow,
        currentWindow);
    }
    const completedCoverage = lookbackActualsCoverageState(previous.start, previous.end, opts);
    if (!normalSpendingCoverageUsable(completedCoverage)) {
      return unavailableNormalSpending(
        'Recent pay-period normal spending is unavailable because transaction coverage does not establish the completed Seaspan pay period '
        + (completedWindow.rangeLabel || '')
        + '. Partial history is not treated as that completed period. Road Ahead is using the planned Household Budget trajectory. Not $0.',
        Object.assign({}, completedWindow, {
          status: 'unavailable',
          amount: null,
          evidence: 'posted-actual',
          trust: 'unavailable',
          provisional: false,
          reason: completedCoverage && completedCoverage.reason,
        }),
        currentWindow);
    }
    const currentCoverage = actualsCoverageState(day, current.start, opts);
    if (!normalSpendingCoverageUsable(currentCoverage)) {
      return unavailableNormalSpending(
        'Recent pay-period normal spending is unavailable because transaction coverage does not establish the current Seaspan pay period '
        + (currentWindow.rangeLabel || '')
        + '. Road Ahead is using the planned Household Budget trajectory. Not $0.',
        Object.assign({}, completedWindow, { status: 'ready' }),
        Object.assign({}, currentWindow, {
          status: 'unavailable',
          trust: 'unavailable',
          provisional: true,
          completedHistoricalPeriod: false,
          fullPeriodEstimate: null,
          reason: currentCoverage && currentCoverage.reason,
        }));
    }
    // The most recent closed period is established above. Earlier closed
    // periods join, newest first, while their coverage establishes them; the
    // first one that does not ends the run (partial history never counts).
    // An older period also needs the packet to name where its coverage
    // starts: a missing coverageStart is absence, never complete history,
    // and must not add $0 periods to the average.
    const coveredFrom = financialDate(packet.coverageStart);
    const closedWindows = [previous];
    for (let i = 1; i < previousList.length; i++) {
      const w = previousList[i];
      if (!w || !coveredFrom || coveredFrom > w.start) break;
      if (!normalSpendingCoverageUsable(lookbackActualsCoverageState(w.start, w.end, opts))) break;
      closedWindows.push(w);
    }
    const completedSpends = closedWindows.map(w => eligibleNormalSpendInWindow(
      plan, packet, w.start, w.end, 'posted-only'));
    const completedSpend = completedSpends[0];
    const completedTotal = roundCent(completedSpends.reduce((sum, row) => sum + row.total, 0));
    const currentMode = currentCoverage.remainingClaim === 'precise'
      ? 'current-precise' : 'posted-only';
    const through = day < current.end ? day : current.end;
    const currentSpend = eligibleNormalSpendInWindow(
      plan, packet, current.start, through, currentMode);
    const actualToDate = currentSpend.total;
    const remainingExpected = currentPeriodRemainingReserve(
      plan, current.start, currentSpend.byCategory);
    const fullPeriodEstimate = roundCent(actualToDate + remainingExpected);
    const payPeriodAmount = roundCent((completedTotal + fullPeriodEstimate) / (completedSpends.length + 1));
    // The 14-day amount is the published figure. Keep the weekly walk
    // rate exact so a full Seaspan cycle applies payPeriodAmount, not a
    // second-rounded weekly * 2 that can drift by one cent.
    const weeklyVariable = payPeriodAmount / 2;
    const categories = normalSpendingCategoryAttribution(
      plan, completedSpends, currentSpend, current.start, payPeriodAmount);
    return {
      status: 'ready',
      fallback: null,
      reason: null,
      phrase: provisionalNormalSpendingPhrase(completedSpends.length),
      rule: provisionalNormalSpendingRule(completedSpends.length),
      payPeriodAmount,
      weeklyVariable,
      trust: 'estimated',
      establishedHouseholdAverage: false,
      categories,
      completedPeriod: Object.assign({}, completedWindow, {
        status: 'ready',
        amount: completedSpend.total,
        evidence: 'posted-actual',
        trust: 'calculated',
        provisional: false,
      }),
      completedPeriods: closedWindows.map((w, i) => Object.assign({}, periodWindow(w, 'completed-actual'), {
        status: 'ready',
        amount: completedSpends[i].total,
        evidence: 'posted-actual',
        trust: 'calculated',
        provisional: false,
      })),
      currentPeriod: Object.assign({}, currentWindow, {
        status: 'estimated',
        actualToDate,
        remainingExpected,
        fullPeriodEstimate,
        evidence: 'actual-to-date-plus-remaining-reserve',
        trust: 'estimated',
        provisional: true,
        completedHistoricalPeriod: false,
      }),
    };
  }

  // One serial cents attribution: the incumbent allocator and daily policy
  // publisher supply their own native capacity, preserving the same order.
  function serialFundingAllocations(costs, allocated, capacity) {
    let left = capacity;
    const allocations = [];
    for (const cost of costs) {
      if (!left) break;
      const amount = Math.min(left, Math.max(0, cost.baseRequirement - allocated.get(cost.id)));
      if (!amount) continue;
      allocated.set(cost.id, allocated.get(cost.id) + amount); left -= amount;
      allocations.push({ id: cost.id, label: cost.label, amount: amount / 100 });
    }
    return { remaining: left, allocations };
  }
  function budgetAllowanceDays(daily, from, through, amount, bills) {
    const days = diffDays(from, through) + 1, cents = Math.round((amount + scheduledFeeReserve(bills)) * 100);
    for (let i = 0; i < days; i++) daily.set(addDays(from, i),
      (Math.floor(cents * (i + 1) / days) - Math.floor(cents * i / days)) / 100);
  }

  // Weaker of calculated / estimated / unavailable. Missing confidence
  // is not confirmed: do not promote an estimate. Fails closed: any input
  // outside those three words (unknown, undefined, blank, unrecognised)
  // yields 'unavailable', never 'calculated' (owner 2026-11-08). No
  // inputs is the identity 'calculated'.
  function trajectoryWeakerStatus() {
    const list = Array.prototype.slice.call(arguments);
    if (list.some(status => status !== 'calculated' && status !== 'estimated')) return 'unavailable';
    if (list.some(status => status === 'estimated')) return 'estimated';
    return 'calculated';
  }

  // A planned cost that supplies a trust word outside the recognised set
  // (blank, falsy, unknown, guessed) makes the funding trust unavailable;
  // an absent word stays on the estimated path above.
  function plannedCostTrustWordStatus(rows) {
    return rows.some(row => row && row.confidence != null && !PERIOD_WATERFALL_ROW_TRUST.has(row.confidence))
      ? 'unavailable' : 'calculated';
  }

  function trajectoryEventsStatus(events) {
    if (!events || !events.length) return 'calculated';
    for (const event of events) {
      if (!event || event.confidence !== 'confirmed') return 'estimated';
    }
    return 'calculated';
  }

  function trajectoryFundingUnavailable(reason) {
    const row = { status: 'unavailable', reason };
    return {
      stage1: Object.assign({ id: 'normal-life', label: 'Normal life' }, row),
      stage2: Object.assign({ id: 'after-planned-spending', label: 'After planned spending' }, row),
      stage3: Object.assign({ id: 'after-debt-strategy', label: 'After debt strategy' }, row),
    };
  }

  // Three-stage selected-period funding from the same baselineTrajectory
  // walk already built for this calendar month. Not a second calculator.
  // Stage 1 = income − joint-cash bills − required obligations − planned
  // Household Budget already applied by incumbent simulate (weeklyVariable
  // / 7 on each walk day in the published month). Stage 2 = stage1
  // − dated non-optional commitments − yearly card-paid bills in the
  // span (the Square One class; already expanded once as kind:'bill',
  // not a second commitment row, not Stage 1 joint-cash bills). Stage 3
  // = stage2 − walk kind:'extra' from plan.defaults.extraDebtMonthly /
  // extraAbsorbed only. Scenario hypothetical extras, owner surplus-target
  // policy, payday leftover, reserved current-regime smear, ordinary
  // monthly card-paid bills, optional commitments, and planned-debt flows
  // are not Stage 3 and not a balancing bucket. Household Budget is not a
  // separate calendar-month smear and is not a residual of the cash close.
  // Each stage result is this span's own funding. Prior-period surplus
  // and the cumulative walk close are not added. A later deficit stays
  // visible when an earlier span was in surplus.
  // Fail closed when this month's income or cash walk is unavailable.
  // Stage 1 income publishes attributable named lines from the same span
  // income events already used for the rollup: Dale (Seaspan payroll
  // identity) and Amanda (Tennis BC salary identity) when those sources
  // contribute, plus remaining modelled income so sum(lines) equals the
  // unchanged income.amount. Coaching/gravy is not a Dale or Amanda
  // salary line. Stage 1 bills and obligations publish attributable
  // named lines grouped by id/label from the same span events already
  // used for those rollups (joint-cash non-card-paid bills; required
  // debt obligations). Line amount is the absolute outflow sum; status
  // is trajectoryEventsStatus of that group. Stage 1 householdBudget
  // publishes attributable lines from plan.budget.categories that feed
  // planned weeklyVariable (budgetBreakdown owner-target /
  // current-regime planned remainder, not historical actuals): each
  // contributing category receives a monotonic share of the same
  // walk-boundary spending pennies. every-other-seaspan keeps that share
  // only on ON-cycle days; the OFF-cycle share is an explicit Normal
  // spending estimate residual and is not renamed onto another category.
  // A ready provisional baseline publishes the
  // category cents already inside that 14-day blend when they sum to
  // it, and otherwise one Normal spending estimate line. A single
  // Household budget smear line is published only when the walk-applied
  // total is non-zero and no contributing category can be named. A
  // nonzero total whose named shares are all absent is that same
  // Normal spending estimate residual, not an empty breakdown. Empty
  // sets omit lines.
  // sum(lines) equals the unchanged component amount. Stage arithmetic
  // is otherwise unchanged.
  function isCoachingOrGravyIncome(stream) {
    if (!stream) return false;
    return /coach|gravy/i.test(`${stream.id || ''} ${stream.label || ''}`);
  }
  function baselineTrajectoryIncomeLines(plan, events, incomeAmount) {
    const incomeEvents = (events || []).filter(e => e && e.kind === 'income');
    if (!incomeEvents.length) return [];
    const dale = [];
    const amanda = [];
    const other = [];
    for (const event of incomeEvents) {
      const stream = incomeStreamFor(plan, event) || event;
      if (isCoachingOrGravyIncome(stream) || isCoachingOrGravyIncome(event)) {
        other.push(event);
        continue;
      }
      if (isDalePayrollStream(stream) || isDalePayrollStream(event)) {
        dale.push(event);
        continue;
      }
      if (isAmandaSalaryStream(stream) || isAmandaSalaryStream(event)) {
        amanda.push(event);
        continue;
      }
      other.push(event);
    }
    function sumAmt(rows) {
      return roundCent(rows.reduce((s, e) => s + (Number(e.amount) || 0), 0));
    }
    const lines = [];
    if (dale.length) {
      lines.push({
        label: 'Dale — Seaspan payroll',
        amount: sumAmt(dale),
        status: trajectoryEventsStatus(dale),
      });
    }
    if (amanda.length) {
      lines.push({
        label: 'Amanda — Tennis BC salary',
        amount: sumAmt(amanda),
        status: trajectoryEventsStatus(amanda),
      });
    }
    const namedOther = [];
    const coachingOther = [];
    for (const event of other) {
      const stream = incomeStreamFor(plan, event) || event;
      if (isCoachingOrGravyIncome(stream) || isCoachingOrGravyIncome(event)) {
        coachingOther.push(event);
      } else {
        namedOther.push(event);
      }
    }
    const otherById = new Map();
    for (const event of namedOther) {
      const key = event.id || event.label || 'other';
      if (!otherById.has(key)) otherById.set(key, []);
      otherById.get(key).push(event);
    }
    const otherIds = Array.from(otherById.keys()).sort();
    for (const id of otherIds) {
      const rows = otherById.get(id);
      const stream = incomeStreamFor(plan, rows[0]) || rows[0];
      const label = (stream && stream.label) || rows[0].label || 'Other income';
      lines.push({
        label,
        amount: sumAmt(rows),
        status: trajectoryEventsStatus(rows),
      });
    }
    if (coachingOther.length) {
      lines.push({
        label: 'Other income',
        amount: sumAmt(coachingOther),
        status: trajectoryEventsStatus(coachingOther),
      });
    }
    if (!lines.length) return [];
    const total = roundCent(lines.reduce((s, row) => s + row.amount, 0));
    const target = roundCent(incomeAmount);
    if (total !== target) {
      const last = lines[lines.length - 1];
      last.amount = roundCent(last.amount + (target - total));
    }
    return lines;
  }

  function reconcileTrajectoryLineAmounts(lines, targetAmount) {
    if (!lines || !lines.length) return lines || [];
    const total = roundCent(lines.reduce((s, row) => s + row.amount, 0));
    const target = roundCent(targetAmount);
    if (total !== target) {
      const last = lines[lines.length - 1];
      last.amount = roundCent(last.amount + (target - total));
    }
    return lines;
  }

  // Group the same span events already used for a Stage 1 outflow
  // rollup (joint-cash non-card-paid bills, or required obligations)
  // or a Stage 2 planned-spending rollup (dated commitments plus yearly
  // card-paid bills) by id/label. Each line carries
  // id / label / date / amount / status. Date is the shared event
  // date when the group has one; mixed dates omit date rather than
  // inventing a day. Empty sets return [] so the caller omits `lines`.
  function baselineTrajectoryEventLines(events, rollupAmount) {
    if (!events || !events.length) return [];
    const byId = new Map();
    for (const event of events) {
      const key = event.id || event.label || 'untitled';
      if (!byId.has(key)) byId.set(key, []);
      byId.get(key).push(event);
    }
    const lines = [];
    const ids = Array.from(byId.keys()).sort();
    for (const id of ids) {
      const rows = byId.get(id);
      const dates = [];
      for (const event of rows) {
        if (event && event.date && dates.indexOf(event.date) === -1) dates.push(event.date);
      }
      const line = {
        id: rows[0].id || id,
        label: rows[0].label || id,
        amount: roundCent(rows.reduce((s, e) => s + (-Number(operatingEventAmount(e)) || 0), 0)),
        status: trajectoryEventsStatus(rows),
      };
      if (rows.some(event => event.reserveFunding)) {
        line.fullRequirement = roundCent(rows.reduce((sum, event) => sum - event.amount, 0));
        line.reserveFunded = roundCent(rows.reduce((sum, event) => sum + reserveFundedAmount(event), 0));
      }
      if (dates.length === 1) line.date = dates[0];
      lines.push(line);
    }
    return reconcileTrajectoryLineAmounts(lines, rollupAmount);
  }

  function dateInEveryOtherOnCycle(plan, iso, cat) {
    const cycle = spendingCycle(plan, iso);
    if (!cycle || !cycle.start) return false;
    return isEveryOtherSeaspanOnPayday(plan, cycle.start, cat);
  }

  function trajectoryBudgetLineLabel(cat) {
    if (!cat) return 'Household budget';
    return cat.ownerLine || cat.label || DEFAULT_VIEW_BUDGET_LABELS[cat.id] || cat.id || 'Household budget';
  }

  const TRAJECTORY_BUDGET_RESIDUAL_LABEL = 'Normal spending estimate';

  // Attribute the walk-applied Household Budget smear. Planned rows use
  // the same budgetBreakdown categories as planned weeklyVariable.
  // every-other-seaspan keeps its own weight share only on ON-cycle days.
  // The smoothed share on OFF-cycle days stays an explicit residual. It is
  // not renamed onto another category. A provisional normal-spending
  // baseline is attributed only when its own category cents already sum to
  // the published 14-day amount. Otherwise one estimate line is kept.
  function baselineTrajectoryHouseholdBudgetLines(input, walkDays, householdBudgetAmount, priorWalkDays) {
    const target = roundCent(householdBudgetAmount);
    if (!(walkDays > 0)) return [];
    const normal = input.normalSpending;
    if (normal && normal.status === 'ready') {
      const categories = Array.isArray(normal.categories) ? normal.categories : null;
      const named = categories
        ? roundCent(categories.reduce((s, row) => s + (Number(row.amount) || 0), 0))
        : null;
      if (!categories || !categories.length || named !== roundCent(normal.payPeriodAmount)) {
        return [{
          label: 'Normal spending estimate',
          amount: target,
          status: 'estimated',
        }];
      }
      const weights = categories.map(row => Math.round(Number(row.amount) * 100));
      const after = trajectoryCategoryCentsThroughDays(
        weights, input.weeklyVariable, priorWalkDays + walkDays);
      const before = trajectoryCategoryCentsThroughDays(
        weights, input.weeklyVariable, priorWalkDays);
      const lines = [];
      for (let i = 0; i < categories.length; i++) {
        const amount = (after.seats[i] - before.seats[i]) / 100;
        if (!amount) continue;
        const row = categories[i];
        lines.push({
          id: row.id,
          label: row.label,
          amount,
          status: 'estimated',
        });
      }
      if (!lines.length) return [];
      return reconcileTrajectoryLineAmounts(lines, target);
    }
    const bd = budgetBreakdown(input.plan, input.periods, input.breakdownOpts || {});
    const contributing = [];
    // A withheld Other target leaves the category split unknown; the total
    // stays one rollup line rather than being shared among the rest.
    if (bd && Array.isArray(bd.categories) && !bd.categories.some(c => c && c.withheldReason)) {
      for (const c of bd.categories) {
        if (!c) continue;
        if (c.class === 'reserve') continue;
        if (c.source === 'historical-actual') continue;
        const planned = Number(c.planned);
        if (!isFinite(planned) || planned <= 0) continue;
        contributing.push(c);
      }
    }
    const lines = [];
    if (contributing.length) {
      const weights = contributing.map(c => Math.round(Number(c.planned) * 100));
      const dates = (Array.isArray(input.walkDaily) ? input.walkDaily : [])
        .map(row => row && row.date);
      const withholdAtDay = (dayIndex, categoryIndex) => {
        const cat = contributing[categoryIndex];
        if (!isEveryOtherSeaspanCadence(cat)) return false;
        return !dateInEveryOtherOnCycle(input.plan, dates[dayIndex], cat);
      };
      const after = trajectoryCategoryCentsThroughDays(
        weights, input.weeklyVariable, priorWalkDays + walkDays, withholdAtDay);
      const before = trajectoryCategoryCentsThroughDays(
        weights, input.weeklyVariable, priorWalkDays, withholdAtDay);
      let residualCents = 0;
      for (let i = 0; i < contributing.length; i++) {
        const named = after.seats[i] - before.seats[i];
        residualCents += after.withheld[i] - before.withheld[i];
        const c = contributing[i];
        // A zero every-other line is absent: its smoothed cents are the
        // residual, or the category does not apply on this span. A zero
        // share of any other contributing category stays, so a positive
        // tail that rounds to no pennies in a short span is still a member.
        if (!named && isEveryOtherSeaspanCadence(c)) continue;
        lines.push({
          id: c.id,
          label: trajectoryBudgetLineLabel(c),
          amount: named / 100,
          status: 'calculated',
        });
      }
      if (residualCents) {
        lines.push({
          label: TRAJECTORY_BUDGET_RESIDUAL_LABEL,
          amount: residualCents / 100,
          status: 'calculated',
        });
      }
    } else if (target !== 0) {
      lines.push({
        label: 'Household budget',
        amount: target,
        status: 'calculated',
      });
    }
    if (!lines.length && target !== 0) {
      lines.push({
        label: TRAJECTORY_BUDGET_RESIDUAL_LABEL,
        amount: target,
        status: 'calculated',
      });
    }
    if (!lines.length) return [];
    return reconcileTrajectoryLineAmounts(lines, target);
  }

  // One cent allocation along the existing normal-spending walk, independent
  // of the display partition. Its weekly input is either whole-cent planned
  // weekly spending or exactly half a whole-cent recent 14-day baseline.
  // Integer fortnight cents avoid binary half-cent ties. This is spending
  // attribution only: neither opening cash nor prior surplus is an operand.
  function trajectoryVariableThrough(weekly, days) {
    return Math.floor((Math.round(weekly * 200) * days + 7) / 14) / 100;
  }

  // Cumulative category pennies after `days` of the same daily stream
  // that funds trajectoryVariableThrough. Each day's pennies are split
  // by largest remainder of owner-target weight, so a later day never
  // takes a penny back and a positive tail cannot go negative.
  function trajectoryCategoryCentsThroughDays(weights, weekly, days, withholdAtDay) {
    const n = weights.length;
    const seats = new Array(n).fill(0);
    const withheld = new Array(n).fill(0);
    const totalWeight = weights.reduce((s, w) => s + (Number(w) || 0), 0);
    if (!(days > 0) || !n || !(totalWeight > 0)) return { seats, withheld };
    const fortnightCents = Math.round(weekly * 200);
    let remainder = 7;
    for (let d = 0; d < days; d++) {
      remainder += fortnightCents;
      const pennies = Math.floor(remainder / 14);
      remainder %= 14;
      if (pennies <= 0) continue;
      let given = 0;
      const parts = new Array(n);
      const daySeats = new Array(n).fill(0);
      for (let i = 0; i < n; i++) {
        const num = pennies * (Number(weights[i]) || 0);
        const floor = Math.floor(num / totalWeight);
        daySeats[i] = floor;
        given += floor;
        parts[i] = { i, rem: num % totalWeight };
      }
      parts.sort((a, b) => b.rem - a.rem || a.i - b.i);
      const leftover = pennies - given;
      for (let k = 0; k < leftover; k++) daySeats[parts[k].i] += 1;
      for (let i = 0; i < n; i++) {
        if (withholdAtDay && withholdAtDay(d, i)) withheld[i] += daySeats[i];
        else seats[i] += daySeats[i];
      }
    }
    return { seats, withheld };
  }

  function baselineTrajectoryWalkVariableDays(daily, span) {
    if (!span || !span.start || !span.end || !Array.isArray(daily)) return 0;
    let days = 0;
    for (const row of daily) {
      if (row && row.date >= span.start && row.date <= span.end) days += 1;
    }
    return days;
  }

  // Forecast-owned debt attribution for one span's extra-debt payment(s):
  // the ordered per-debt split the coupled debt walk actually applied,
  // joined by extra event date — the same key the walk recorded. Every
  // extra event in the span must have a complete walk record, or the
  // attribution is withheld entirely: a partial target list would look
  // complete while concealing a destination. The published amount stays
  // authoritative; pages reprint these lines and never sum them.
  function extraDebtSpanAttribution(extras, input) {
    const events = Array.isArray(extras) ? extras : [];
    if (!events.length) return {};
    const byDate = (input && input.extraDebtAllocation) || null;
    if (!byDate) return {};
    const validLine = line => line && typeof line.debtId === 'string' && line.debtId
      && typeof line.label === 'string' && line.label
      && typeof line.amount === 'number' && Number.isFinite(line.amount)
      && (line.status === 'calculated' || line.status === 'estimated');
    const validNext = nt => nt && typeof nt.debtId === 'string' && nt.debtId
      && typeof nt.label === 'string' && nt.label
      && (nt.status === 'calculated' || nt.status === 'estimated');
    const allocations = [];
    let nextTarget = null;
    for (const e of events) {
      const record = e && byDate[e.date];
      if (!record || !Array.isArray(record.allocations)
          || !record.allocations.length
          || !record.allocations.every(validLine)) {
        return {};
      }
      for (const line of record.allocations) {
        allocations.push({
          debtId: line.debtId,
          label: line.label,
          amount: line.amount,
          status: line.status,
        });
      }
      const nt = record.nextTarget || null;
      nextTarget = validNext(nt) ? { debtId: nt.debtId, label: nt.label, status: nt.status } : null;
    }
    const out = { allocations };
    if (nextTarget) out.nextTarget = nextTarget;
    return out;
  }

  function baselineTrajectoryMonthFunding(input) {
    input = input || {};
    const income = input.income;
    const cash = input.cash;
    const span = input.span;
    const weekly = input.weeklyVariable;
    const spanNoun = input.spanNoun || 'month';
    const householdBudgetIdentity = input.householdBudgetIdentity
      || 'simulate weeklyVariable applied days in month';
    if (!income || income.status === 'unavailable'
        || income.amount == null || !isFinite(Number(income.amount))) {
      return trajectoryFundingUnavailable(
        (income && income.reason)
        || ('Projected income for this ' + spanNoun + ' is unavailable. Not $0.'));
    }
    if (!cash || cash.status === 'unavailable') {
      return trajectoryFundingUnavailable(
        (cash && cash.reason)
        || ('Cash for this ' + spanNoun + ' is unavailable. Not $0.'));
    }
    if (weekly == null || !isFinite(weekly) || weekly < 0) {
      return trajectoryFundingUnavailable(
        'The planned Household Budget amount is unavailable. Not $0.');
    }
    if (!span || !span.start || !span.end) {
      return trajectoryFundingUnavailable(
        'The dates for this ' + spanNoun + ' are unavailable. Not $0.');
    }
    const walkDaily = Array.isArray(input.walkDaily) ? input.walkDaily : null;
    if (!walkDaily) {
      return trajectoryFundingUnavailable(
        'Cash days for this ' + spanNoun + ' are unavailable. Not $0.');
    }
    const walkDays = baselineTrajectoryWalkVariableDays(walkDaily, span);
    const priorWalkDays = walkDaily.filter(row => row && row.date < span.start).length;
    if (!(walkDays > 0)) {
      return trajectoryFundingUnavailable(
        'Household Budget days for this '
        + spanNoun + ' are unavailable. Not $0.');
    }

    const events = Array.isArray(input.events) ? input.events : [];
    const incomeAmount = roundCent(Number(income.amount));
    const incomeStatus = income.status === 'estimated' ? 'estimated' : 'calculated';
    const bills = events.filter(e =>
      e && e.kind === 'bill' && e.jointCash !== false && !e.cardPaid);
    const obligations = events.filter(e => e && e.kind === 'obligation');
    const commitments = events.filter(e =>
      e && (e.kind === 'commitment' || isYearlyCardPaidBillEvent(e, input.plan)
        || isDatedReservePlanningEvent(e)));
    const extras = events.filter(e =>
      e && e.kind === 'extra' && e.id !== 'hypothetical-extra');
    const sumOut = rows => roundCent(rows.reduce((s, e) => s + (-Number(operatingEventAmount(e)) || 0), 0));
    const billsAmount = sumOut(bills);
    const obligationsAmount = sumOut(obligations);
    const commitmentsAmount = sumOut(commitments);
    const extrasAmount = sumOut(extras);
    const householdBudgetAmount = roundCent(
      trajectoryVariableThrough(weekly, priorWalkDays + walkDays)
      - trajectoryVariableThrough(weekly, priorWalkDays));
    const billsStatus = trajectoryEventsStatus(bills);
    const obligationsStatus = trajectoryEventsStatus(obligations);
    const commitmentsStatus = trajectoryEventsStatus(commitments);
    const extrasStatus = 'calculated';
    const householdBudgetStatus = input.householdBudgetStatus === 'estimated'
      ? 'estimated' : 'calculated';
    const stage1Status = trajectoryWeakerStatus(
      incomeStatus, billsStatus, obligationsStatus, householdBudgetStatus);
    const stage1Amount = roundCent(
      incomeAmount - billsAmount - obligationsAmount - householdBudgetAmount);
    const stage2Status = trajectoryWeakerStatus(stage1Status, commitmentsStatus);
    const stage2Amount = roundCent(stage1Amount - commitmentsAmount);
    const stage3Status = trajectoryWeakerStatus(stage2Status, extrasStatus);
    const stage3Amount = roundCent(stage2Amount - extrasAmount);
    function component(amount, status, lines) {
      const row = { amount: roundCent(amount), status };
      if (lines && lines.length) row.lines = lines;
      return row;
    }
    function incomeComponent(amount, status) {
      const row = component(amount, status);
      const lines = baselineTrajectoryIncomeLines(input.plan, events, amount);
      if (lines.length) row.lines = lines;
      return row;
    }
    // Standalone period funding. Prior-period surplus and the cumulative
    // walk close are not operands. A positive result is surplus this
    // period can set aside; a negative result is funding this period
    // needs before it arrives.
    function standalonePeriodResult(amount, status) {
      return {
        amount: roundCent(amount),
        status,
        identity: 'standalone-period-surplus-deficit',
        priorPeriodSurplus: 'excluded',
      };
    }
    function standalonePeriodPhrase(amount) {
      const n = roundCent(amount);
      if (n > 0) {
        return 'This period can set aside this surplus for future needs. Earlier surplus is not included.';
      }
      if (n < 0) {
        return 'This period needs this amount saved before it arrives. Earlier surplus is not applied.';
      }
      return 'This period funds itself exactly. Earlier surplus is not included.';
    }
    const householdBudget = {
      amount: householdBudgetAmount,
      status: householdBudgetStatus,
      weeklyVariable: roundCent(weekly),
      walkDays,
      identity: householdBudgetIdentity,
    };
    const householdBudgetLines = baselineTrajectoryHouseholdBudgetLines(
      input, walkDays, householdBudgetAmount, priorWalkDays);
    if (householdBudgetLines.length) householdBudget.lines = householdBudgetLines;
    return {
      stage1: {
        id: 'normal-life',
        label: 'Normal life',
        status: stage1Status,
        income: incomeComponent(incomeAmount, incomeStatus),
        bills: component(
          billsAmount, billsStatus, baselineTrajectoryEventLines(bills, billsAmount)),
        obligations: component(
          obligationsAmount, obligationsStatus,
          baselineTrajectoryEventLines(obligations, obligationsAmount)),
        householdBudget,
        result: standalonePeriodResult(stage1Amount, stage1Status),
      },
      stage2: {
        id: 'after-planned-spending',
        label: 'After planned spending',
        status: stage2Status,
        commitments: component(
          commitmentsAmount, commitmentsStatus,
          baselineTrajectoryEventLines(commitments, commitmentsAmount)),
        result: standalonePeriodResult(stage2Amount, stage2Status),
      },
      stage3: {
        id: 'after-debt-strategy',
        label: 'After debt strategy',
        status: stage3Status,
        // The amount stays authoritative. `allocations` is the walk-owned
        // ordered per-debt split of this span's extra payment(s), published
        // only when the coupled walk recorded every one of them; a partial
        // record is withheld entirely rather than looking complete.
        // `nextTarget` is the walk's own continuity conclusion once every
        // debt this span's payment touched is clear, or null. Pages reprint;
        // they never sum allocations into the amount.
        extras: Object.assign({
          amount: extrasAmount,
          status: extrasStatus,
          source: 'plan.defaults.extraDebtMonthly',
        }, extraDebtSpanAttribution(extras, input)),
        result: Object.assign(standalonePeriodResult(stage3Amount, stage3Status), {
          phrase: standalonePeriodPhrase(stage3Amount),
        }),
      },
    };
  }

  // Same walk-owned income / cash / three-stage funding picture the
  // monthly series already publishes, for one dated span. Trust follows
  // span-end Dale-payroll rules: unavailable is not $0. Household Budget
  // is walk-applied weeklyVariable / 7 on simulate days in the span.
  function baselineTrajectorySpanPicture(input) {
    input = input || {};
    const plan = input.plan;
    const span = input.span;
    const allEvents = Array.isArray(input.allEvents) ? input.allEvents : [];
    const isDalePayrollOrBonusIncome = input.isDalePayrollOrBonusIncome
      || function () { return false; };
    const regimeReady = !!input.regimeReady;
    const estimatedThrough = input.estimatedThrough;
    const unavailableAfter = input.unavailableAfter;
    const close = input.close || null;
    const closeMissingReason = input.closeMissingReason
      || 'Forecast could not read month-end cash.';
    // Same application date simulate / projectDebts already use. A carried
    // unresolved joint-cash outflow keeps event.date; only cash application
    // lands on the walk opening. Filtering the span on scheduled date would
    // drop that outflow from Stage 1 while span-end cash still deducts it.
    // Income, non-cash, and in-window events keep scheduled-date semantics.
    const walkStart = input.walkStart;
    const spanEvents = allEvents.filter(e => {
      if (!e || !span) return false;
      const apply = cashWalkDate(e, walkStart);
      return apply >= span.start && apply <= span.end;
    }).map(e => Object.assign({}, e, {
      // Absorbed debt payments may contain fractional accrued interest.
      // Publish each dated amount in cents before grouping it: rounding a
      // month's sum but a pay period's smaller sum can create a penny that
      // belongs to no payment. Keep the coupled walk's precision unchanged.
      amount: e.amount < 0 ? -roundCent(-e.amount) : roundCent(e.amount),
    }));
    const incomeEvents = spanEvents.filter(e => e.kind === 'income');
    const dale2027Events = incomeEvents.filter(e =>
      isDalePayrollOrBonusIncome(e)
      && e.date >= DALE_PAYROLL_REGIME_FROM
      && (!estimatedThrough || e.date <= estimatedThrough)
    );
    const withheldLaterDale = !!(regimeReady && estimatedThrough && span && span.end > estimatedThrough);
    const withheldDale = !regimeReady && incomeEvents.some(e =>
      isDalePayrollOrBonusIncome(e) && e.date >= DALE_PAYROLL_REGIME_FROM
      && !isDaleBonusStream(incomeStreamFor(plan, e))
    );
    const withheldDaleThroughSpanEnd = !regimeReady && allEvents.some(e =>
      e && e.kind === 'income' && e.date >= DALE_PAYROLL_REGIME_FROM
      && span && e.date <= span.end && isDalePayrollOrBonusIncome(e)
      && !isDaleBonusStream(incomeStreamFor(plan, e))
    );
    const modelledIncomeEvents = withheldDale
      ? incomeEvents.filter(e =>
        !(isDalePayrollOrBonusIncome(e) && e.date >= DALE_PAYROLL_REGIME_FROM
          && !isDaleBonusStream(incomeStreamFor(plan, e))))
      : incomeEvents;
    const daleEstimatedInSpan = regimeReady && dale2027Events.length > 0;
    const daleEstimatedThroughSpanEnd = regimeReady && allEvents.some(e =>
      e && e.kind === 'income' && e.date >= DALE_PAYROLL_REGIME_FROM
      && span && e.date <= span.end && isDalePayrollOrBonusIncome(e)
      && (!estimatedThrough || e.date <= estimatedThrough)
    );
    const daleModelledInSpan = incomeEvents.some(e =>
      isDalePayrollOrBonusIncome(e) && e.date <= DALE_NET_MODELLED_THROUGH
    );
    const incomeSum = modelledIncomeEvents.reduce((s, e) => s + (Number(e.amount) || 0), 0);
    const estimated = modelledIncomeEvents.some(e => e.confidence !== 'confirmed');
    const dalePayrollMarker = withheldDale || withheldDaleThroughSpanEnd
      ? {
          status: 'unavailable',
          from: DALE_PAYROLL_REGIME_FROM,
          boundary: 'deposit-year-cpp-ei-reset',
        }
      : withheldLaterDale
        ? {
            status: 'unavailable',
            from: unavailableAfter,
            through: estimatedThrough,
            boundary: 'authorized-2027-regime-ends',
          }
      : daleEstimatedInSpan || daleEstimatedThroughSpanEnd
        ? {
            status: 'estimated',
            from: DALE_PAYROLL_REGIME_FROM,
            through: estimatedThrough,
            trust: 'estimated',
            boundary: 'deposit-year-cpp-ei-reset',
          }
      : daleModelledInSpan
        ? { status: 'modelled', through: DALE_NET_MODELLED_THROUGH }
        : { status: 'not-applicable' };
    let income;
    let cash;
    if (withheldDale || withheldLaterDale) {
      income = {
        status: 'unavailable',
        reason: withheldLaterDale
          ? 'Dale payroll/bonus after 2027-12-31 is unmodelled until a later regime is authorized and independently proved. Not $0 and not the 2027 estimated raise, bonus, or last-published statutory carry-forward.'
          : 'Dale payroll/bonus from 2027-01-01 is unmodelled (deposit-year CPP/EI reset). Not $0 and not expandEvents-carried 2026 post-CPP/EI-max net.',
        dalePayroll: dalePayrollMarker,
      };
    } else {
      income = {
        status: estimated ? 'estimated' : 'calculated',
        amount: roundCent(incomeSum),
        dalePayroll: dalePayrollMarker,
      };
      // Calendar-month income is the dated events in the month. It is not
      // the pay-period-close funding total on stage1. Named lines are the
      // same attribution helper Stage 1 already uses; Planning reprints them.
      if (input.spanNoun === 'month') {
        income.identity = 'calendar-dated-income';
        const lines = baselineTrajectoryIncomeLines(plan, modelledIncomeEvents, income.amount);
        if (lines.length) income.lines = lines;
      }
    }
    if (withheldDaleThroughSpanEnd || withheldLaterDale) {
      cash = {
        status: 'unavailable',
        reason: withheldLaterDale
          ? 'Cash after 2027-12-31 is unavailable until a later Dale net is authorized and independently proved. Not a $0 or carried 2027 estimated net.'
          : 'Cash after 2027-01-01 is unavailable until a modelled 2027 Dale net exists. Not a $0 or carried 2026 post-CPP/EI-max net.',
      };
    } else if (daleEstimatedThroughSpanEnd) {
      cash = close
        ? {
            status: 'estimated',
            amount: roundCent(close.balance),
            asOf: close.date,
            trust: 'estimated',
            identity: 'cumulative-walk-close',
            roadAheadFunding: false,
          }
        : { status: 'unavailable', reason: closeMissingReason };
    } else {
      cash = close
        ? {
            status: 'calculated',
            amount: roundCent(close.balance),
            asOf: close.date,
            identity: 'cumulative-walk-close',
            roadAheadFunding: false,
          }
        : { status: 'unavailable', reason: closeMissingReason };
    }
    const funding = baselineTrajectoryMonthFunding({
      plan,
      span,
      weeklyVariable: input.weeklyVariable,
      events: spanEvents,
      income,
      cash,
      walkDaily: input.walkDaily,
      extraDebtAllocation: input.extraDebtAllocation,
      householdBudgetIdentity: input.householdBudgetIdentity,
      spanNoun: input.spanNoun,
      periods: input.periods,
      breakdownOpts: input.breakdownOpts,
      normalSpending: input.normalSpending,
      householdBudgetStatus: input.householdBudgetStatus,
    });
    return {
      income,
      cash,
      stage1: funding.stage1,
      stage2: funding.stage2,
      stage3: funding.stage3,
    };
  }

  // Household Road Ahead Month funding. Cash, debt, and the
  // pay-period series stay on the calendar walk. This replaces only the
  // month stage card: surplus becomes available in the month the Seaspan
  // cycle closes, and a dated requirement cannot use a close that is
  // still in the future. Horizon-clipped cycles have not closed.
  function payPeriodSurplusCloseDate(period) {
    if (!period || period.windowKind === 'horizon-clipped') return null;
    const close = period.cycleEnd || period.end;
    if (!close) return null;
    if (period.end && period.end < close) return null;
    return close;
  }

  function trajectoryMonthOf(iso) {
    return iso && iso.length >= 7 ? iso.slice(0, 7) : null;
  }

  function trajectorySumCents(amounts) {
    return roundCent(amounts.reduce((sum, amount) => sum + (Number(amount) || 0), 0));
  }

  // mode 'occurrence' keeps each id+label+date as its own row. Bills and
  // required payments that fall in two closing pay periods stay dated.
  // Income and Household Budget keep the id/label merge.
  function trajectoryMergeFundingLines(groups, mode) {
    const byOccurrence = mode === 'occurrence';
    const byKey = new Map();
    for (const group of groups) {
      for (const line of (group && group.lines) || []) {
        const key = byOccurrence
          ? (line.id || '') + '\n' + (line.label || '') + '\n' + (line.date || '')
          : (line.id || '') + '\n' + (line.label || '');
        if (!byKey.has(key)) {
          byKey.set(key, {
            id: line.id,
            label: line.label,
            amount: 0,
            status: line.status,
            dates: [],
          });
        }
        const row = byKey.get(key);
        row.amount = roundCent(row.amount + (Number(line.amount) || 0));
        // A line without a trust word is not confirmed: it fails closed.
        row.status = trajectoryWeakerStatus(row.status, line.status);
        if (line.date && row.dates.indexOf(line.date) === -1) row.dates.push(line.date);
      }
    }
    return Array.from(byKey.values()).sort((a, b) => {
      const ad = (a.dates[0] || '');
      const bd = (b.dates[0] || '');
      if (byOccurrence && ad !== bd) return ad < bd ? -1 : 1;
      return String(a.id || a.label).localeCompare(String(b.id || b.label));
    }).map(row => {
      const line = {
        label: row.label,
        amount: row.amount,
        status: row.status,
      };
      if (row.id) line.id = row.id;
      if (row.dates.length === 1) line.date = row.dates[0];
      return line;
    });
  }

  function trajectoryMergedComponent(parts, noun, mode) {
    if (!parts.length) {
      return { amount: 0, status: 'calculated' };
    }
    // A part whose trust word is not calculated or estimated (unavailable,
    // unknown, missing) publishes no amount: it fails closed, not $0.
    if (parts.some(part => !part || (part.status !== 'calculated' && part.status !== 'estimated')
        || part.amount == null
        || !isFinite(Number(part.amount)))) {
      return {
        status: 'unavailable',
        reason: 'A Seaspan pay period closing in this ' + noun
          + ' has unavailable funding. Not $0.',
      };
    }
    const row = {
      amount: trajectorySumCents(parts.map(part => part.amount)),
      status: trajectoryWeakerStatus.apply(null, parts.map(part => part.status)),
    };
    const lines = trajectoryMergeFundingLines(parts, mode);
    if (lines.length) row.lines = lines;
    return row;
  }

  function trajectoryAvailableResult(amount, status) {
    return {
      amount: roundCent(amount),
      status,
      identity: 'pay-period-close-available-surplus',
      priorPeriodSurplus: 'excluded',
      futurePeriodSurplus: 'excluded',
    };
  }

  // Dated planned spending stays on its own date. Surplus from a pay
  // period is usable only on and after that period's close. Later
  // surplus is not borrowed backward. Each line records the shortfall that
  // existed on its date. The month result also retains any net deficit from
  // the closing pay periods.
  function trajectoryTimeCommitments(stage1Amount, commitments, closes) {
    const lines = (commitments.lines || []).map(line => Object.assign({}, line));
    const dated = lines.filter(line => line.date).sort((a, b) =>
      a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
    const undated = lines.filter(line => !line.date);
    let available = 0;
    let closeIndex = 0;
    const orderedCloses = closes.slice().sort((a, b) =>
      a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
    function releaseThrough(date) {
      while (closeIndex < orderedCloses.length && orderedCloses[closeIndex].date <= date) {
        available = roundCent(available + orderedCloses[closeIndex].amount);
        closeIndex += 1;
      }
    }
    for (const line of dated) {
      releaseThrough(line.date);
      const need = roundCent(Math.abs(Number(line.amount) || 0));
      const covered = roundCent(Math.min(Math.max(available, 0), need));
      line.coveredByClosedSurplus = covered;
      line.shortfall = roundCent(need - covered);
      available = roundCent(available - covered);
    }
    for (const line of undated) {
      const need = roundCent(Math.abs(Number(line.amount) || 0));
      line.coveredByClosedSurplus = 0;
      line.shortfall = need;
    }
    // Surplus that closes after the last dated requirement stays
    // available. It does not repay an earlier shortfall.
    while (closeIndex < orderedCloses.length) {
      available = roundCent(available + orderedCloses[closeIndex].amount);
      closeIndex += 1;
    }
    const shortfall = trajectorySumCents(lines.map(line => line.shortfall || 0));
    if (lines.length) commitments.lines = lines;
    commitments.unfundedOnDate = shortfall;
    commitments.surplusAfterRequirements = available;
    // Household-facing Month result is the amount that was actually
    // available in date order. A shortfall on an earlier requirement is
    // never erased by a pay-period surplus that closes later in the month.
    const netAmount = roundCent(Number(stage1Amount) - Number(commitments.amount || 0));
    const resultAmount = shortfall > 0 ? Math.min(netAmount, -shortfall) : netAmount;
    return Object.assign(trajectoryAvailableResult(
      roundCent(resultAmount),
      commitments.status || 'calculated'), {
      identity: 'date-order-month-funding',
    });
  }

  function applyRoadAheadMonthCloseFunding(months, payPeriods, events, walkStart, plan) {
    const completed = [];
    for (const period of payPeriods || []) {
      const close = payPeriodSurplusCloseDate(period);
      if (!close || !period.stage1 || period.stage1.status === 'unavailable') {
        if (close && period.stage1 && period.stage1.status === 'unavailable') {
          completed.push({ period, close, unavailable: true });
        }
        continue;
      }
      completed.push({ period, close, unavailable: false });
    }
    const planned = (events || []).filter(event =>
      event && (event.kind === 'commitment'
        || isYearlyCardPaidBillEvent(event, plan)
        || isDatedReservePlanningEvent(event)));
    for (const month of months || []) {
      const closing = completed.filter(row => trajectoryMonthOf(row.close) === month.month);
      if (closing.some(row => row.unavailable)) {
        const blocked = closing.find(row => row.unavailable);
        const unavailable = trajectoryFundingUnavailable(
          (blocked.period.stage1 && blocked.period.stage1.reason)
          || 'A Seaspan pay period closing in this month has unavailable funding. Not $0.');
        month.stage1 = unavailable.stage1;
        month.stage2 = unavailable.stage2;
        month.stage3 = unavailable.stage3;
        month.roadAheadMonthFunding = 'pay-period-close';
        continue;
      }
      // A month in which no pay period closes has no funding decomposition to
      // sum. An empty sum is not a known $0: a payday can still fall inside
      // the month (its period closes after the month ends or past the window
      // Forecast can read). Publish Unknown, with the reason, rather than a
      // confident $0.00 calculated for income, bills, required debt and the
      // result.
      if (!closing.length) {
        const unknown = trajectoryFundingUnavailable(
          'No Seaspan pay period closes in this month within the window Forecast can read, '
          + 'so this month\u2019s income, bills, required debt payments and result are not known yet.');
        month.stage1 = unknown.stage1;
        month.stage2 = unknown.stage2;
        month.stage3 = unknown.stage3;
        month.roadAheadMonthFunding = 'pay-period-close';
        continue;
      }
      const periods = closing.map(row => row.period);
      const income = trajectoryMergedComponent(periods.map(p => p.stage1.income), 'month');
      const bills = trajectoryMergedComponent(periods.map(p => p.stage1.bills), 'month', 'occurrence');
      const obligations = trajectoryMergedComponent(periods.map(p => p.stage1.obligations), 'month', 'occurrence');
      const budgets = periods.map(p => p.stage1.householdBudget);
      const householdBudget = trajectoryMergedComponent(budgets, 'month');
      if (budgets.length && budgets[0].weeklyVariable != null) {
        householdBudget.weeklyVariable = budgets[0].weeklyVariable;
      }
      householdBudget.walkDays = budgets.reduce((sum, row) => sum + (Number(row.walkDays) || 0), 0);
      householdBudget.identity = 'seaspan pay periods closing in month';
      const blocked = [income, bills, obligations, householdBudget].find(row => row.status === 'unavailable');
      if (blocked) {
        const unavailable = trajectoryFundingUnavailable(blocked.reason);
        month.stage1 = unavailable.stage1;
        month.stage2 = unavailable.stage2;
        month.stage3 = unavailable.stage3;
        month.roadAheadMonthFunding = 'pay-period-close';
        continue;
      }
      const stage1Amount = trajectorySumCents(periods.map(p => p.stage1.result.amount));
      const stage1Status = periods.length
        ? trajectoryWeakerStatus.apply(null, periods.map(p => p.stage1.result.status))
        : 'calculated';
      const monthEvents = planned.filter(event => {
        const apply = cashWalkDate(event, walkStart);
        return apply && trajectoryMonthOf(apply) === month.month;
      }).map(event => Object.assign({}, event, {
        amount: event.amount < 0 ? -roundCent(-event.amount) : roundCent(event.amount),
      }));
      const commitmentsAmount = roundCent(monthEvents.reduce((sum, event) =>
        sum + (-Number(operatingEventAmount(event)) || 0), 0));
      const commitmentsStatus = trajectoryEventsStatus(monthEvents);
      const commitments = {
        amount: commitmentsAmount,
        status: commitmentsStatus,
      };
      const commitmentLines = baselineTrajectoryEventLines(monthEvents, commitmentsAmount);
      if (commitmentLines.length) commitments.lines = commitmentLines;
      const closes = closing.filter(row => !row.unavailable).map(row => ({
        date: row.close,
        amount: roundCent(row.period.stage1.result.amount),
      }));
      const resultStatus = trajectoryWeakerStatus(stage1Status, commitmentsStatus);
      const dateOrderResult = trajectoryTimeCommitments(stage1Amount, commitments, closes);
      dateOrderResult.status = resultStatus;
      // Visible Month rows must not pretend Stage 1 minus planned spending
      // equals the date-order result when a later close could not fund an
      // earlier requirement. Publish that gap explicitly. Planning reprints
      // it and does not invent a plug.
      const arithmeticAmount = roundCent(stage1Amount - commitmentsAmount);
      const timingGap = roundCent(dateOrderResult.amount - arithmeticAmount);
      if (timingGap !== 0) {
        dateOrderResult.unavailableByDueDate = {
          amount: timingGap,
          status: resultStatus,
          identity: 'date-order-unavailable-by-due-date',
          label: 'Not available by due date',
        };
      }
      // The existing Stage 2 result remains the standalone arithmetic
      // identity used by other consumers. The Month decision surface reads
      // the separate Forecast-owned date-order result.
      const stage2Result = trajectoryAvailableResult(
        roundCent(stage1Amount - commitmentsAmount), resultStatus);
      const extrasParts = periods.map(p => p.stage3 && p.stage3.extras).filter(Boolean);
      const extras = trajectoryMergedComponent(extrasParts, 'month');
      extras.source = 'plan.defaults.extraDebtMonthly';
      const stage3Amount = extras.status === 'unavailable'
        ? null
        : roundCent(stage2Result.amount - (Number(extras.amount) || 0));
      const stage3DateOrderAmount = extras.status === 'unavailable'
        ? null
        : roundCent(dateOrderResult.amount - (Number(extras.amount) || 0));
      month.stage1 = {
        id: 'normal-life',
        label: 'Normal life',
        status: stage1Status,
        income,
        bills,
        obligations,
        householdBudget,
        result: trajectoryAvailableResult(stage1Amount, stage1Status),
        source: 'seaspan-pay-periods-closing-in-month',
      };
      month.stage2 = {
        id: 'after-planned-spending',
        label: 'After planned spending',
        status: stage2Result.status,
        commitments,
        result: stage2Result,
        dateOrderResult,
      };
      month.stage3 = extras.status === 'unavailable'
        ? Object.assign({ id: 'after-debt-strategy', label: 'After debt strategy' }, {
          status: 'unavailable',
          reason: extras.reason,
        })
        : {
          id: 'after-debt-strategy',
          label: 'After debt strategy',
          status: trajectoryWeakerStatus(stage2Result.status, extras.status),
          extras,
          result: trajectoryAvailableResult(
            stage3Amount,
            trajectoryWeakerStatus(stage2Result.status, extras.status)),
          dateOrderResult: Object.assign(trajectoryAvailableResult(
            stage3DateOrderAmount,
            trajectoryWeakerStatus(dateOrderResult.status, extras.status)), {
            identity: 'date-order-month-funding',
          }),
        };
      month.roadAheadMonthFunding = 'pay-period-close';
      month.closingPayPeriods = periods.map(p => ({
        payday: p.payday,
        close: payPeriodSurplusCloseDate(p),
        stage1: p.stage1.result.amount,
        status: p.stage1.result.status,
        displayRange: p.windowKind === 'full-cycle'
          ? (p.cycleRangeLabel || p.rangeLabel || '')
          : (p.rangeLabel || p.cycleRangeLabel || ''),
      }));
    }
  }

  // PA-5 (#775): a refresh that failed before any household date was
  // observed leaves only the dated opening, which is the last-good dated
  // baseline, never the current operating plan. Both consumers read this one
  // verdict.
  function liveOperatingPlanUnavailable(advice, liveOverlay) {
    return (advice && advice.operatingPlanUnavailable === true)
      || (liveOverlay && liveOverlay.operatingPlan === 'unavailable')
      || (!!liveOverlay && liveOverlay.applied === false
        && liveOverlay.operatingPlan === 'dated-opening'
        && !liveOverlay.observedAsOf && !liveOverlay.effectiveAsOf
        && typeof liveOverlay.reason === 'string' && liveOverlay.reason.length > 0);
  }

  // The as-of every Budget engine call uses: the served meta.asOf (the page's
  // own), which the live overlay sets to its effective date when a refresh
  // applies; a document with no meta falls back to its opening date.
  function budgetAsOf(data) {
    return (data && data.meta && data.meta.asOf)
      || (data && data.plan && data.plan.opening && data.plan.opening.asOf)
      || null;
  }

  // Only the incumbent live income hold can request a saved Budget display.
  // A warm retained picture already has precedence. The incomplete-refresh
  // path sets its own operating note, even if it happens to carry income data.
  function budgetIncomeHoldWithoutPicture(data) {
    const overlay = data?.liveOverlay;
    const day = data?.meta?.asOf;
    if (!day || overlay?.applied !== true || overlay.retainedRefresh
      || overlay.operatingPlan !== 'unavailable' || overlay.effectiveAsOf !== day
      || overlay.currentPeriodActuals?.transactionCoverage !== 'complete') return false;
    const income = incomeReconciliationState(data.plan, day);
    return income.issues.length > 0 && overlay.operatingPlanNote === income.reason;
  }

  // A closed period may stand in for the missing display, with its own dates
  // and saved figures. Reprint into an empty view so nothing from the rebuild
  // or the held observation becomes part of the saved picture.
  function savedBudgetCloseDisplay(data, advice) {
    if (!budgetIncomeHoldWithoutPicture(data) || data.periodHistoryStatus?.status === 'unavailable') return null;
    const records = capturedHistoryRecords(data.periodHistory);
    const day = data.meta.asOf;
    const views = advice?.payPeriodViews || [];
    const known = (amount, trust) => typeof amount === 'number' && Number.isFinite(amount) && ['calculated', 'estimated'].includes(trust);
    for (const period of views.slice().reverse()) {
      const saved = period?.capturedClose;
      if (saved?.source !== 'period-history' || saved.closingState !== 'complete-at-capture'
        || !realCalendarDate(period.start) || !realCalendarDate(period.end)
        || period.start > period.end || period.end >= day) continue;
      const record = records.find(row => row.content.kind === 'closing'
        && row.capturedAt === saved.capturedAt && row.content.period.start === period.start
        && row.content.period.end === period.end && row.content.period.timezone === HOUSEHOLD_TIMEZONE);
      if (!record) continue;
      const capturedDay = financialDate(record.capturedAt);
      const { asOf, publication } = record.content;
      if (!capturedDay || capturedDay <= period.end || capturedDay > day
        || !realCalendarDate(asOf) || asOf < period.end || asOf > capturedDay
        || publication.operatingPlanUnavailable === true
        || !known(publication.incomeTotal, publication.incomeTrust)
        || !known(publication.budgetHold, publication.budgetHoldTrust ?? 'calculated')
        || !known(publication.balanceAfterDeductions, publication.balanceAfterDeductionsTrust ?? 'calculated')) continue;
      const { id, label, rangeLabel, start, end } = period;
      const view = { id, label, rangeLabel, start, end,
        role: 'lookback', lookback: true, projected: false, timelineRole: 'past' };
      applyCapturedPeriodHistory([view], [record]);
      const display = estimateRetainedFigures(view);
      // The historical opening needs its own date. A record's balance at the
      // time of capture cannot stand in for that opening.
      display.openingKnown = display.openingKnown === true && typeof display.opening === 'number' && Number.isFinite(display.opening)
        && realCalendarDate(display.openingAsOf) && display.openingAsOf <= start;
      // The older publication format leaves these two calculated tags unset.
      display.budgetHoldTrust ??= 'estimated';
      display.balanceAfterDeductionsTrust ??= 'estimated';
      display.displayFigureTrust = 'estimated';
      return display;
    }
    return null;
  }

  // The Budget page's input adapters (A3 step 6a): public/forecast-budget-inputs.js.
  const {
    budgetKnobInputs, budgetCurrentActuals, budgetRecommendInputs, budgetTrajectoryInputs, budgetBreakdownInputs,
  } = registry.useModule(typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./forecast-budget-inputs') : root.ForecastBudgetInputs);

  const {
    billPaymentState, billPaymentHistorySummary, fixedBillPartialPayment, recurringInsideOpening,
    calendarOccurrenceRepresented, coveredCardMinimum, carriedCardRemainderEvents, billRowObligationId, TRAJECTORY_MINIMUM_ACTUALS,
    withCoveredCardMinimums, billRowObservationKeys, prepaidBillSettledBy, scheduledFeeReserve,
    qualifiedBillTerms, billRowsAmountUnknown, isCarriedBillRow, calendarBillSections, settlesSortedPendingBill, pendingBillReplacement, withPendingBillCashHolds,
  } = registry.useModule(typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./forecast-bills') : root.ForecastBills);

  const {
    billPaidState, cardDisplaySnapshot, heldCardLineCoversPayerGap, publishBillHistory, publishBillPaidStates, publishUnconfirmedBillPayments, recordPeriodSnapshot,
    publishReconMatchesSpent, publishStackSummary, stackCreditBreakdown,
  } = registry.useModule(typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./forecast-page-publication') : root.ForecastPagePublication);

  // Pay-period waterfall (A3 step 6d): public/forecast-period-waterfall.js.
  const { calendarHouseholdBudget, calendarPeriodWaterfalls } = registry.useModule(typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./forecast-period-waterfall') : root.ForecastPeriodWaterfall);

  // The owner policy that sends the true surplus to the highest-interest debt (A3 step 6e: shared by projectDebts and the
  // recommend module, so it lives here and each reads it through the registry).
  const OWNER_HIGHEST_INTEREST_POLICY = 'true-surplus-highest-interest';

  // Baseline trajectory (A3 step 6e): public/forecast-trajectory.js.
  const {
    projectDebts, baselineTrajectory, CRA_2027_FEDERAL, t4127FederalAnnualTax, baselineTrajectoryWalk: prepareBaselineTrajectoryWalk,
  } = registry.useModule(typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./forecast-trajectory') : root.ForecastTrajectory);

  // Recommendation and plan status (A3 step 6c): public/forecast-recommend.js.
  const {
    currentPeriodAction, paydayExtraDebtAbsorbable, PENDING_CASH_FLOOR_BASIS,
    prePaydayBillsAccountCash, paydayAllocation, STEP, recommendWeekly, estimateUnconfirmedOpeningPeriod,
    budgetPeriodProgress, budgetBillHasPostedActual, budgetBillPostedLink, periodBankCheck, recommend,
    unallocatedCash, compactSnapshot, publicationTotals, publishedSpendType, rollupSpending, planStatus, mission,
    planPhases, nextMove,
  } = registry.useModule(typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./forecast-recommend') : root.ForecastRecommend);

  const Forecast = { ...registry.publicExports() };
  if (typeof module !== 'undefined' && module.exports) module.exports = Forecast;
  else root.Forecast = Forecast;
  // The exported recommend opens the packet-facts reuse scope around it.
  Forecast.recommend = recommendWithIncomeTxFacts;
  Forecast.billPaidState = billPaidState;
  registry.admitPublicDebtInputs(Forecast, knownAmount);

})(typeof window !== 'undefined' ? window : globalThis);
