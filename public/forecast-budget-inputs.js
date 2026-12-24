'use strict';
/* Forecast's Budget page input adapters (A3 step 6a): the Forecast inputs the page and the server read from a served
   document. */
(function (root, factory) {
  factory.publicExports = ['budgetKnobInputs', 'budgetRecommendInputs', 'budgetTrajectoryInputs', 'budgetBreakdownInputs'];
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') module.exports = factory;
  else root.ForecastBudgetInputs = factory;
})(typeof window !== 'undefined' ? window : globalThis, function createForecastBudgetInputs({
  budgetIncomeHoldWithoutPicture, debtPriority, liveOperatingPlanUnavailable,
}) {
  function budgetKnobInputs(data, opts) {
    opts = opts || {};
    const plan = (data && data.plan) || {};
    const defaults = plan.defaults || {};
    const knobs = opts.knobs || {};
    // A knob the caller holds (even null) passes through as the page always
    // passed it; only an absent knob (the packet holds none) takes the default.
    const pick = (k, fallback) => (Object.prototype.hasOwnProperty.call(knobs, k) ? knobs[k] : fallback);
    const priority = debtPriority(plan, data && data.debts);
    const base = {
      scenario: pick('scenario', defaults.scenario),
      targetBuffer: pick('targetBuffer', defaults.targetBuffer),
      extraDebtMonthly: pick('extraDebtMonthly', defaults.extraDebtMonthly),
      incomeOverrides: pick('incomeOverrides', {}),
      disabled: pick('disabled', []),
      debts: data && data.debts,
      extraDebtTarget: priority && priority.target && priority.target.id,
      extraFacilities: data && data.revolvingExtra,
    };
    if (opts.settlementEvidence) base.settlementEvidence = opts.settlementEvidence;
    return base;
  }

  function budgetCurrentActuals(data) {
    const overlay = data && data.liveOverlay;
    return overlay && overlay.applied === true ? overlay.currentPeriodActuals : null;
  }

  function budgetRecommendInputs(data, opts) {
    opts = opts || {};
    const plan = (data && data.plan) || {};
    const overlay = data && data.liveOverlay;
    return Object.assign(budgetKnobInputs(data, opts), {
      fundingSources: plan.funding && plan.funding.options,
      periods: opts.periods,
      currentPeriodActuals: budgetCurrentActuals(data),
      // A kept picture has its own reading's time, never that of the attempt that failed after it.
      ...(overlay?.applied === true && !liveOperatingPlanUnavailable(null, overlay)
        && (overlay.retainedRefresh ? overlay.retainedRefresh.observedAt : overlay.fetchedAt)
        ? { paydayTransferReadAt: overlay.retainedRefresh ? overlay.retainedRefresh.observedAt : overlay.fetchedAt } : {}),
      ...(overlay?.applied === true && overlay.paydayViewAsOf ? { paydayViewAsOf: overlay.paydayViewAsOf } : {}),
      // The card-target publication's own evidence (desk ruling (E)): the inputs the Credit tile read for itself.
      cardPeriodBalanceEvidence: overlay && overlay.applied === true ? overlay.cardPeriodBalanceEvidence || null : null,
      // Only what the card publication reads of the overlay (its applied flag and per-account overlays).
      cardLiveOverlay: overlay && overlay.applied === true ? { applied: true, overlays: overlay.overlays,
        ...(overlay.scopedCardRefresh === true ? { scopedCardRefresh: true } : {}) } : null,
      ...(overlay?.lastKnownCardActivity ? { lastKnownCardActivity: overlay.lastKnownCardActivity } : {}),
      ...(overlay?.applied === true && !overlay.retainedRefresh && overlay.previousBudgetReview
        ? { previousBudgetReview: overlay.previousBudgetReview } : {}),
      // Dated figures of periods already ended: a later picture that could not refresh does not make them wrong.
      ...(overlay?.applied === true && overlay.closedPeriods ? { closedPeriods: overlay.closedPeriods } : {}),
      // Receipt-only identity for the Other income list: a live, applied overlay only (a retained or restored view carries none).
      ...(overlay?.applied === true && !overlay.retainedRefresh && Array.isArray(overlay.otherIncomeReceipts)
        ? { otherIncomeReceipts: overlay.otherIncomeReceipts } : {}),
      ...(overlay?.applied === true && !overlay.retainedRefresh && overlay.savingsItemOpenings
        ? { savingsItemOpenings: overlay.savingsItemOpenings } : {}),
      operatingPlan: overlay && (liveOperatingPlanUnavailable(null, overlay)
        ? 'unavailable' : overlay.operatingPlan),
      observedCash: overlay && overlay.observedCash,
      operatingPlanNote: overlay && overlay.operatingPlanNote,
      ...(budgetIncomeHoldWithoutPicture(data) ? { coldIncomeHold: true } : {}),
      // The retained amount/date stay with the accepted historical picture. An income hold only adds a notice.
      ...(overlay?.applied === true && overlay.retainedRefresh?.figureTrust === 'estimated'
        && overlay.retainedRefresh.attempt?.qualified === false && overlay.retainedRefresh.attempt.reason === 'current-plan-withheld'
        ? { retainedEarlyDepositNotice: true } : {}),
      ...(overlay?.retainedRefresh?.figureTrust === 'estimated' ? { retainedFigureTrust: 'estimated' } : {}),
      periodHistory: Array.isArray(data && data.periodHistory) ? data.periodHistory : null,
      periodHistoryStatus: data && data.periodHistoryStatus && typeof data.periodHistoryStatus === 'object'
        ? data.periodHistoryStatus : null,
    });
  }

  // The Month lens trajectory: the same selected plan as the pay-period lens,
  // at the weekly figure on screen (the recommendation unless the household
  // has its own setting).
  function budgetTrajectoryInputs(data, advice, opts) {
    opts = opts || {};
    return Object.assign(budgetKnobInputs(data, opts), {
      weeklyVariable: opts.weekly,
      weeklyVariableIsRecommendation: opts.weeklyOverride == null,
      weeklyCapHolds: advice && advice.holds,
      cardCoverageInputs: budgetRecommendInputs(data, opts),
      periods: opts.periods || null,
      extraFacilities: data && data.revolvingExtra,
      currentPeriodActuals: budgetCurrentActuals(data),
    });
  }

  function budgetBreakdownInputs(data, advice, opts) {
    opts = opts || {};
    return {
      paypalPerMonth: data && data.paypal ? data.paypal.perMonth : 0,
      disabled: (opts.knobs && opts.knobs.disabled) || [],
      weeklyCap: opts.weekly,
      recommendedWeekly: advice && advice.weekly,
      asOf: opts.asOf,
    };
  }

  return { budgetKnobInputs, budgetCurrentActuals, budgetRecommendInputs, budgetTrajectoryInputs, budgetBreakdownInputs };
});
