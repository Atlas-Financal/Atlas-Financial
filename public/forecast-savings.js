'use strict';

// Savings owns its ledger, inventory and funding projections inside Forecast.
// The factory receives the incumbent cash, evidence and settlement functions.
(function (root, factory) {
  // A3 step 6a: this module's exports that Forecast publishes (public/forecast-registry.js).
  factory.publicExports = ['savingsLinkTarget', 'savingsItemLedger', 'savingsInventory', 'savingsFundingTimeline', 'savingsDailyFunding', 'savingsEarmarksState'];
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') module.exports = factory;
  else root.ForecastSavings = factory;
})(typeof window !== 'undefined' ? window : globalThis, function createForecastSavings(lookup) {
  const {
  BILLS_ACCOUNT_ID, CARD_COVERAGE_AGGREGATE_RULE, DESIGNATED_RESERVE_ID, HOUSEHOLD_CHEQUING_IDS,
  SAVINGS_ALIAS, SAVINGS_INSTRUCTIONS_HELD, addDays, aggregateCommitmentCost: aggregateNativeCommitmentCost, below,
  billBelongsOnPaydayWaterfall, billOccurrencePricingValid, billOccurrenceRequirementUnknown,
  billOccurrenceAmount, billPricedPerOccurrence, budgetAllowanceDays, calendarPeriodWaterfallsLate: calendarPeriodWaterfalls, cardCoverageState,
  cardCoverageTrust, cardMatchEstimateEligible, cardMatchPeriodRemaining, cardStrictEstimateBasis,
  cashWalkDate, classifyCurrentPeriodTransaction, commitmentCashDate, commitmentFlexibility, commitmentNeed, commitmentOwnerPaid,
  commitmentPaymentLifecycle, commitmentPublicationCost, commitmentRange, commitmentSettledBy,
  commitmentSettledOn, coverageEvidenceComplete, currentPeriodActualsPacket, diffDays,
  earlyReceiptSeedOverlap, establishPaydaySnapshot, expandEvents, financialDate,
  firstEligibleYearlyCardPaidOccurrence, fundingSequence, householdCashLocationId,
  householdInternalMovements, incomeReconciliationState, incomeStreamFor, isDaleBonusStream,
  isGenuineOtherIncomeTransaction, isInternalHouseholdTransfer, isInternalTransferIdentity,
  isPossibleReplacementPending, isRevolvingCardAccount, isTdCardPaymentCredit, isTdCardPaymentIdentity,
  isTdRewardsRedemptionCredit, isYearlyCardPaidBill, knowledgeHorizon,
  obligationAmountEvidenceUnavailable, obligationHasAmountSchedule, occurrences, operatingEventAmount,
  ownerConfirmedCommitmentCost, parseTdInternalTransferIdentity, payPeriodTimelineBound,
  payingSidePayment, pendingCoverageStatus, pendingHoldReleaseLeg, pendingPostedDuplicateIdSet,
  periodWaterfallCombinedTrust, postedHouseholdChequingCash, prepareBaselineTrajectoryWalk,
  provenInternalMovementForTx, provenPendingSavingsMoves, realCalendarDate, reconTxFrom, reconcileCardPurchases,
  householdRowSpent, representedKeySet, reserveFundingState, roundCent, scheduledAmountState, scheduledInputState,
  seaspanPayPeriodsIntersecting, serialFundingAllocations, settlementReliefIndex, settlementRowRelief,
  simulate, simulationCashFloor, skipSplitParent, spendableHouseholdCash, spendingCycle,
  timelinePayPeriodWindows, transactionCoverageStatus, txMatchesScheduledIncome,
  unavailableCommitmentCost, withholdCommitmentCost, yearlyCardPaidSearchEnd,
  } = lookup;

  function savingsCents(value, signed) {
    if (typeof value !== 'number' || !Number.isFinite(value) || (value < 0 && !signed)) return null;
    const cents = Math.round(value * 100);
    return Number.isSafeInteger(cents) && Math.abs(value * 100 - cents) < 0.000001 ? cents : null;
  }

  // Decision 2 (owner 2026-10-29): Still to fund = max(0, Needed - Saved),
  // tagged estimated, published only when both are known point values. It is
  // a planning gap, never an unpaid balance or verified figure. A missing
  // Saved or a ranged/unknown Needed publishes no number, with the reason.
  function savingsStillToFund(needed, saved) {
    const need = savingsCents(needed), have = savingsCents(saved);
    if (need == null || have == null) {
      return { stillToFund: null, stillToFundTrust: 'unknown',
        stillToFundReason: need == null
          ? 'Still to fund is unavailable: the goal amount needed is not a known point value.'
          : 'Still to fund is unavailable: the amount saved for this goal is not known.' };
    }
    // A4a: the gap is the ledger's Still to fund, max(U - A, 0), with the
    // published need as U and the published share as A. One formula.
    const gap = savingsLedgerEntry({ plannedCents: need, shareCents: have,
      transactions: { status: 'known', chargeCents: 0, refundCents: 0 } }).stillToFund.cents;
    return { stillToFund: gap / 100, stillToFundTrust: 'estimated', stillToFundReason: null };
  }
  function savingsKeys(value, allowed) {
    return value && typeof value === 'object' && !Array.isArray(value)
      && Object.keys(value).every(key => allowed.includes(key));
  }
  function savingsDate(value) {
    return typeof value === 'string' && realCalendarDate(value);
  }
  // One dated plan roster. Resolve early purchase proof against the raw plan
  // before the commitment is removed; thereafter every consumer sees the
  // same commitment/earmark projection, never a second visibility list.
  // Early activation is current qualified proof only: losing it before the
  // scheduled start hides the goal again. No onset is inferred from display history.
  // Each projected plan keeps the plan it came from: a later pay period's Savings card asks it for the goals that open by then.
  const savingsProjectedPlans = new WeakMap(), savingsProjectionReads = new WeakSet();
  function savingsPlanAt(plan, asOf, opts) {
    if (!plan || !Array.isArray(plan.commitments) || !asOf
        || savingsProjectedPlans.has(plan) || savingsProjectionReads.has(plan)) return plan;
    const day = financialDate(asOf);
    if (!savingsDate(day)) return plan;
    const delayed = plan.commitments.filter(c => c?.sinkingFund === true && savingsDate(c.savingsFrom) && day < c.savingsFrom);
    if (!delayed.length) return plan;
    const packet = currentPeriodActualsPacket(opts);
    let tagged;
    if (packet?.savingsLinks) {
      savingsProjectionReads.add(plan);
      try { tagged = savingsTaggedEvidence(plan, day, packet); }
      finally { savingsProjectionReads.delete(plan); }
    }
    const hidden = new Set(delayed.filter(c => !tagged?.evidence.some(row =>
      row.occurrenceKey === c.id + '@' + commitmentCashDate(c) && row.direction === 'charge'
      && row.state === 'posted' && savingsDate(row.date) && row.date <= day)));
    if (!hidden.size) return plan;
    const commitments = plan.commitments.filter(c => !hidden.has(c));
    const absent = ref => ref?.kind === 'commitment'
      ? !commitments.some(c => c?.id === ref.id) && delayed.some(c => c.id === ref.id)
      : ref?.kind === 'group' && !commitments.some(c => c?.group === ref.id)
        && delayed.some(c => c.group === ref.id);
    const block = plan.savingsEarmarks;
    const projected = { ...plan, commitments, ...(block ? { savingsEarmarks: { ...block,
      ...(Array.isArray(block.pools) ? { pools: block.pools.map(pool => Array.isArray(pool?.goalRefs)
        ? { ...pool, goalRefs: pool.goalRefs.filter(ref => !absent(ref)) } : pool) } : {}),
      ...(Array.isArray(block.history) ? { history: block.history.map(revision => Array.isArray(revision?.pools)
        ? { ...revision, pools: revision.pools.map(pool => Array.isArray(pool?.allocations)
          ? { ...pool, allocations: pool.allocations.filter(row => !absent(row?.goalRef)) } : pool) } : revision) } : {}),
    } } : {}) };
    savingsProjectedPlans.set(projected, plan);
    return projected;
  }
  function savingsEarmarksEnabled(plan) {
    const block = plan && plan.savingsEarmarks;
    return block != null && !(savingsKeys(block, ['version', 'currency', 'pools', 'history', 'allocationPolicy'])
      && block.version === 1 && block.currency === 'CAD' && Array.isArray(block.pools) && !block.pools.length
      && Array.isArray(block.history) && !block.history.length);
  }

  // A4b (#820/#722): the one relief reading every need, cost, cash-event and
  // closing consumer uses. ATLAS-080 settlement evidence as before, plus
  // each linked native commitment's Forecast.savingsItemLedger P and U
  // (which already combined that evidence where it was the sole source).
  // No links: exactly the settlement index, so production is unchanged.
  const SAVINGS_LEDGER_SOURCE = 'Forecast.savingsItemLedger';
  const savingsLedgerOnlyIndexes = new WeakSet();
  // Commitments a configured link names whose item the ledger could not
  // resolve (no unique dated occurrence): their Paid is Unknown, never
  // "unconfigured" (lead check note 4).
  const savingsLedgerNamedIds = new WeakMap();
  const savingsReliefCache = new WeakMap();
  function savingsReliefIndexBase(plan, cutoff, opts) {
    const evidence = opts ? opts.settlementEvidence : undefined;
    const base = settlementReliefIndex(evidence, cutoff);
    const packet = currentPeriodActualsPacket(opts);
    if (!packet?.savingsLinks || !plan || typeof plan !== 'object' || !savingsDate(cutoff)) return base;
    let byPlan = savingsReliefCache.get(packet);
    if (!byPlan) { byPlan = new WeakMap(); savingsReliefCache.set(packet, byPlan); }
    let byCutoff = byPlan.get(plan);
    if (!byCutoff) { byCutoff = new Map(); byPlan.set(plan, byCutoff); }
    // Owner confirmations reach the ledger only through opts.savingsConfirmations
    // (the A5 owner lifecycle supplies them; nothing in the page does yet).
    const confirmations = opts ? opts.savingsConfirmations : undefined;
    const cached = byCutoff.get(cutoff);
    if (cached && cached.evidence === evidence && cached.confirmations === confirmations) return cached.index;
    const ledger = savingsItemLedger(plan, cutoff, { currentPeriodActuals: packet, settlementEvidence: evidence, confirmations });
    let index = base;
    for (const item of ledger.status === 'available' ? ledger.items : []) {
      const id = savingsLedgerCommitmentId(plan, item.occurrenceKey);
      if (!id) continue;
      if (index === base) {
        index = new Map(base || []);
        if (!base) savingsLedgerOnlyIndexes.add(index);
      }
      const uncertain = item.paid.cents == null || item.unpaid.cents == null;
      // A5: owner-only partial proof (no transaction cents) stays named as
      // the owner's, never as a linked payment assignment.
      const ownerOnly = !uncertain && item.owner.status === 'partial' && item.paid.cents === item.owner.cents
        && !(item.charges.cents > 0) && !(item.refunds.cents > 0);
      index.set(id, { source: SAVINGS_LEDGER_SOURCE, occurrenceKey: item.occurrenceKey, uncertain,
        paidCents: uncertain ? null : item.paid.cents, unpaidCents: uncertain ? null : item.unpaid.cents,
        linkedPaidCents: uncertain ? 0 : ownerOnly ? 0 : item.paid.cents, completedOn: null,
        observedNetCents: item.net.cents, overspendCents: uncertain ? null : item.overspend.cents,
        ...(ownerOnly ? { ownerPaidCents: item.owner.cents, confirmedOn: item.owner.confirmedOn } : {}) });
    }
    const named = new Set();
    for (const link of Array.isArray(packet.savingsLinks.links) ? packet.savingsLinks.links : []) {
      const ref = link && link.goalRef;
      if (ref?.kind === 'commitment' && typeof ref.id === 'string') named.add(ref.id);
      if (ref?.kind === 'group' && typeof ref.id === 'string')
        for (const c of plan.commitments || []) if (c && c.group === ref.id && typeof c.id === 'string') named.add(c.id);
    }
    // Atlas P1 on 4d90a156: a commitment a configured link names, but whose
    // item the ledger could not resolve, has Unknown P and U. The judgment
    // is the shared relief reading's, so every need, allocation and cost
    // consumer withholds it, while its original cost and the stock stay.
    const unresolved = [...named].filter(id => !(index && index.has(id)));
    if (unresolved.length) {
      if (index === base) {
        index = new Map(base || []);
        if (!base) savingsLedgerOnlyIndexes.add(index);
      }
      for (const id of unresolved) index.set(id, { source: SAVINGS_LEDGER_SOURCE, occurrenceKey: null, uncertain: true,
        paidCents: null, unpaidCents: null, linkedPaidCents: 0, completedOn: null, reason: 'named-item-unresolved' });
      savingsLedgerNamedIds.set(index, new Set(unresolved));
    }
    byCutoff.set(cutoff, { evidence, confirmations, index });
    return index;
  }
  // A5: an owner's partial payment confirmation (`ownerPaid`) joins the one
  // relief reading every need, cash and cost consumer shares. A row the item
  // ledger owns took the owner fact inside the ledger. A legacy linked entry
  // with any paid cents beside it is an unknown overlap: Unknown, never a sum.
  const OWNER_PAID_SOURCE = 'Forecast.commitmentOwnerPaid';
  const ownerPaidIndexCache = new WeakMap();
  function savingsReliefIndex(plan, cutoff, opts) {
    const base = savingsReliefIndexBase(plan, cutoff, opts);
    if (!plan || typeof plan !== 'object' || !savingsDate(cutoff)) return base;
    const owned = (plan.commitments || []).filter(c => c && commitmentOwnerPaid(c, cutoff)
      && savingsLedgerCommitmentId(plan, c.id + '@' + commitmentCashDate(c)) === c.id);
    if (!owned.length) return base;
    let byCutoff = ownerPaidIndexCache.get(plan);
    if (!byCutoff) { byCutoff = new Map(); ownerPaidIndexCache.set(plan, byCutoff); }
    const cached = byCutoff.get(cutoff);
    if (cached && cached.base === base) return cached.index;
    const index = new Map(base || []);
    if (!base || savingsLedgerOnlyIndexes.has(base)) savingsLedgerOnlyIndexes.add(index);
    if (base && savingsLedgerNamedIds.has(base)) savingsLedgerNamedIds.set(index, savingsLedgerNamedIds.get(base));
    for (const c of owned) {
      const prior = index.get(c.id), owner = commitmentOwnerPaid(c, cutoff);
      if (prior?.source === SAVINGS_LEDGER_SOURCE) continue;
      if (prior && (prior.uncertain || prior.linkedPaidCents !== 0)) {
        index.set(c.id, { ...prior, uncertain: true, reason: 'owner-transaction-overlap-unknown' });
        continue;
      }
      index.set(c.id, { source: OWNER_PAID_SOURCE, uncertain: false, linkedPaidCents: 0,
        ownerPaidCents: owner.cents, confirmedOn: owner.confirmedOn, completedOn: null });
    }
    byCutoff.set(cutoff, { base, index });
    return index;
  }

  function aggregateCommitmentCost(members, asOf, unresolvedTag) {
    const cost = aggregateNativeCommitmentCost(members, asOf, unresolvedTag);
    // A zero from a tagged member cannot establish zero for a whole group.
    if (cost.taggedSpend?.amount === 0 && members.some(member => !member.inactive
        && member.commitmentCost?.taggedSpend?.status !== 'known')) {
      cost.taggedSpend = { status: 'withheld', amount: null, range: null, reason: 'tag-tally-withheld' };
    }
    // #1798: the aggregate rebuilds the tally fact from its members' counts. A yearly-bill or reserve member's fact names its weaker
    // proof (a pending part) with trust 'estimated'; carry that, and only that, so Remaining stays an estimate until the part posts.
    // Commitment members never carry a trust on their tally, so their aggregate is unchanged.
    if (cost.taggedSpend?.status === 'known' && members.some(member => member.commitmentCost?.taggedSpend?.sheetOnly === true)) {
      cost.taggedSpend = { ...cost.taggedSpend, sheetOnly: true,
        ...(members.some(member => member.commitmentCost?.taggedSpend?.trust === 'estimated') ? { trust: 'estimated' } : {}) };
    }
    // #2836: several members of a group may now have their own distinct paid-by-us purchases.
    const payParts = members.map(member => member.commitmentCost?.taggedSpend?.fromPay).filter(Boolean);
    const payCents = payParts.reduce((sum, part) => sum + part.cents, 0);
    const fromPay = payParts.length > 1 ? payParts.every(part => Number.isSafeInteger(part.cents)) && Number.isSafeInteger(payCents)
      ? { cents: payCents, recon: payParts.flatMap(part => part.recon) } : { cents: null, recon: [] } : payParts[0];
    if (cost.taggedSpend && fromPay) cost.taggedSpend = { ...cost.taggedSpend, fromPay };
    return cost;
  }

  function savingsTaggedSpendFact(tally) {
    if (!tally) return null;
    if (tally.withheld) return { status: 'withheld', amount: null, range: null, reason: 'tag-tally-withheld',
      ...(tally.fromPay ? { fromPay: tally.fromPay } : {}) };
    return { status: 'known', amount: tally.cents / 100, range: null,
      ...(tally.pendingCents > 0 ? { pendingAmount: tally.pendingCents / 100 } : {}),
      ...(tally.pendingRefundCents > 0 ? { pendingRefundAmount: tally.pendingRefundCents / 100 } : {}),
      ...(tally.recon.length ? { recon: tally.recon, hasPurchases: tally.recon.some(row => row.amount > 0) } : {}),
      ...(tally.fromPay ? { fromPay: tally.fromPay } : {}) };
  }
  // #2755: what the goal's purchases with the from-pay tag cost, less what came back. They were paid out of their pay period, so this
  // stands beside the Savings tally and never in it: no need, share, balance or Remaining reads it, only the displayed Spent below.
  // An amount that nothing settles is unknown (cents null).
  function savingsFromPayTally(link, txById, packet) {
    const own = (packet.savingsLinks.fromPay || []).filter(row => row?.linkRef === link.ref && savingsDate(row.date)
      && row.date >= link.effectiveFrom && row.date <= link.effectiveThrough);
    const rows = own.map(row => ({ row, tx: txById.get(row.transactionRef) })).filter(({ tx }) => !(tx && (tx.representedBill === true
      || tx.cardMinimumOwned === true || isInternalTransferIdentity(tx) || isTdCardPaymentCredit(tx) || isTdRewardsRedemptionCredit(tx)
      || payingSidePayment(tx)?.cardId || provenInternalMovementForTx(tx, { currentPeriodActuals: packet }))));
    if (!rows.length) return null;
    let cents = 0;
    const recon = [];
    for (const { row, tx } of rows) {
      const amount = savingsCents(tx?.amount, true);
      if (amount == null || !['posted', 'pending'].includes(row.state)) return { cents: null, recon: [] };
      const pending = row.state === 'pending';
      if (amount > 0 || !pending) cents += amount;
      recon.push({ date: row.date, amount: amount / 100, pending, fromPay: true, ...reconTxFrom(tx, null, { displayIdentityOnly: true }) });
    }
    return { cents: Number.isSafeInteger(cents) ? cents : null, recon };
  }
  // The one Spent of a goal on its row, its sheet and in the assistant: what Savings paid and what was paid from pay.
  savingsLinkTarget.withFromPay = function (spend) {
    if (!spend?.fromPay) return spend;
    const { fromPay, ...own } = spend;
    const savings = spend.status === 'known' ? savingsCents(spend.amount) : null;
    const pay = Number.isSafeInteger(fromPay.cents) ? fromPay.cents : null;
    const combinedCents = savings == null || pay == null ? null : savings + pay;
    // #2833: expose the two inputs to this display, never a new funding fact.
    // A net refund which makes the combined Spent negative cannot prove a
    // displayed paid-by-us amount; retain the independently known Savings part.
    const breakdown = { fromSavings: savings == null ? null : savings / 100,
      paidByUs: pay == null || (pay < 0 && (combinedCents == null || combinedCents < 0)) ? null : pay / 100 };
    return Number.isSafeInteger(combinedCents) && combinedCents >= 0 ? { ...own, amount: combinedCents / 100, breakdown, recon: [...(own.recon || []), ...fromPay.recon] }
      : { status: 'withheld', amount: null, range: null, reason: 'tag-tally-withheld', breakdown };
  };
  function savingsCommitmentTaggedSpend(plan, row, asOf, opts) {
    const tallies = savingsTaggedTalliesFor(plan, asOf, currentPeriodActualsPacket(opts))?.tallies;
    return savingsTaggedSpendFact(tallies?.get(row.id + '@' + commitmentCashDate(row)));
  }

  // #1798 (Dot's revised FINISH, #2307 7620471387): a native yearly-bill or budget-reserve occurrence shows the existing qualified tag tally
  // and its planned cost in the item detail, nothing else. Only the two facts the sheet prints (planned cost, tagged Spent) are set; every
  // other cost fact stays unavailable, so no paid, unpaid, relief or owner fact is implied. The tally is the incumbent one (resolved
  // anchor-free from the exact tag, native occurrence and complete window): it is read, never recomputed, and it does not shrink the need
  // (the pour, Funded and the allocation are unchanged). The shared item membership and settlement gates are untouched.
  function savingsTaggedOnlyCost(plan, row, key, day, opts) {
    if (!['yearly-card-paid-bill', 'dated-reserve-planning'].includes(row?.source) || !savingsDate(row.date)) return null;
    const taggedSpend = savingsTaggedSpendFact(savingsTaggedTalliesFor(plan, day, currentPeriodActualsPacket(opts))?.tallies?.get(key));
    // Only a qualified tally is published here, unless an independently named paid-by-us part needs its split beside the unknown part.
    // Other absent, incomplete or ambiguous tallies keep their detail exactly as it was; no invented zero or newly dashed Goal.
    if (taggedSpend?.status !== 'known' && !taggedSpend?.fromPay) return null;
    const result = unavailableCommitmentCost(day), point = savingsCents(row.need);
    if (point != null) result.originalCost = { status: 'known', amount: point / 100, range: null };
    // A pending part (a charge or a refund) has not settled: Remaining is no stronger than an estimate until it posts and replaces it.
    // The incumbent tally arithmetic is unchanged; only this display fact names the weaker proof (commitment goals are not changed).
    // sheetOnly: the authenticated Savings sheet reads this tally; the assistant projection does not (Atlas's scope ruling, #2307 7621519937).
    result.taggedSpend = { ...taggedSpend, sheetOnly: true, ...(taggedSpend.pendingAmount > 0 || taggedSpend.pendingRefundAmount > 0 ? { trust: 'estimated' } : {}) };
    return result;
  }
  function savingsGoal(plan, ref, asOf, evidence, disabled, opts) {
    const key = ref.kind + ':' + ref.id;
    const commitments = (plan && plan.commitments) || [];
    let rows = [];
    if (ref.kind === 'commitment') rows = commitments.filter(c => c && c.id === ref.id);
    if (ref.kind === 'yearly-bill') rows = ((plan && plan.bills) || [])
      .filter(b => b && b.id === ref.id && b.frequency === 'yearly');
    if (ref.kind === 'budget-reserve') rows = ((plan && plan.budget && plan.budget.categories) || [])
      .filter(c => c && c.id === ref.id);
    if (ref.kind === 'group') rows = commitments.filter(c => c && c.group === ref.id);
    const group = ((plan && plan.groups) || []).filter(g => g && g.id === ref.id);
    const resolved = rows.length > 0 && (ref.kind === 'group' || rows.length === 1)
      && (ref.kind !== 'yearly-bill' || !commitments.some(c => c && c.id === ref.id))
      && (ref.kind !== 'budget-reserve' || rows[0]?.class === 'reserve'
        && !commitments.some(c => c && c.id === ref.id)
        && !((plan && plan.bills) || []).some(b => b && b.id === ref.id))
      && group.length <= 1 && new Set(rows.map(r => r.id)).size === rows.length;
    const members = rows.map(row => 'goal:' + row.id);
    // Settlement evidence relieves commitment/group goals only; the relief
    // cutoff for a goal is its own asOf. Other goal kinds never see it.
    // A4b: with opts, the item ledger's linked commitments relieve too.
    const reliefIndex = !['commitment', 'group'].includes(ref.kind) ? null
      : opts ? savingsReliefIndex(plan, asOf, { ...opts, settlementEvidence: evidence })
        : evidence != null ? settlementReliefIndex(evidence, asOf) : null;
    const lifecycle = rows.map(row => commitmentPaymentLifecycle(plan, row, asOf, reliefIndex));
    const paymentRetired = resolved && lifecycle.length > 0 && lifecycle.every(state => state?.paymentRetired);
    rows = rows.filter((row, i) => !lifecycle[i]?.paymentRetired);
    let targetCents = 0, ceilingCents = 0, targetKnown = resolved, estimated = false;
    let linkedPaidCents = 0, ownerPaidCents = 0, reliefUncertain = false;
    // M11: what payments relieve from the goal's remaining, counted per row
    // and capped at that row's own low / high target. An item overspent
    // through the ledger (paid above its planned cost) is a disclosure: it
    // relieves its own item fully and never a sibling's need, so remaining
    // never goes negative. linkedPaid / ownerPaid stay the full paid facts.
    let reliefLowCents = 0, reliefHighCents = 0;
    for (const row of rows) {
      const settled = ['commitment', 'group'].includes(ref.kind) && commitmentSettledBy(row, asOf);
      // Reserve requirements retain their existing Budget home. Reading the
      // target never emits another event or treats the planning date as paid.
      const point = ref.kind === 'budget-reserve' ? row.plannedAmount
        : scheduledInputState(row, ref.kind === 'yearly-bill' ? 'bill' : 'commitment').amount;
      const low = ref.kind === 'budget-reserve' ? point
        : settled ? 0 : (row.amount != null ? point : row.amountMin);
      const high = ref.kind === 'budget-reserve' ? point
        : settled ? 0 : (row.amount != null ? point : row.amountMax);
      const a = savingsCents(low), b = savingsCents(high);
      if (a == null || b == null || b < a) targetKnown = false;
      else {
        targetCents += a; ceilingCents += b;
        if (!Number.isSafeInteger(targetCents) || !Number.isSafeInteger(ceilingCents)) targetKnown = false;
      }
      if (row.confidence !== 'confirmed') estimated = true;
      if (reliefIndex && !settled) {
        const judged = settlementRowRelief(reliefIndex, row, savingsCents(point));
        if (judged) {
          if (judged.uncertain) reliefUncertain = true;
          else {
            linkedPaidCents += judged.linkedPaidCents; ownerPaidCents += judged.ownerPaidCents || 0;
            const rowPaid = judged.linkedPaidCents + (judged.ownerPaidCents || 0);
            if (a != null && b != null) {
              reliefLowCents += Math.max(0, Math.min(rowPaid, a));
              reliefHighCents += Math.max(0, Math.min(rowPaid, b));
            }
          }
        }
      }
    }
    const goal = { key, ref: { kind: ref.kind, id: ref.id }, resolved,
      members: members.filter(member => rows.some(row => member === 'goal:' + row.id)),
      label: ref.kind === 'group' ? group[0]?.label || rows[0]?.groupLabel || ref.id : rows[0]?.label || ref.id,
      target: targetKnown ? targetCents / 100 : null,
      targetMax: targetKnown ? ceilingCents / 100 : null,
      targetTrust: targetKnown ? (estimated ? 'estimated' : 'calculated') : 'unknown',
      settled: resolved && rows.length > 0 && ['commitment', 'group'].includes(ref.kind) && rows.every(r => commitmentSettledBy(r, asOf)),
      ...(lifecycle.some(Boolean) ? { paymentRetired,
        ...(lifecycle.every(state => state?.paymentStatus === 'paid') ? { paymentStatus: 'paid',
          paidOn: lifecycle.map(state => state.paidOn).sort().at(-1) } : {}) } : {}),
    };
    // Beside the untouched original target: linked paid and remaining are
    // their own figures, present only when evidence was supplied to this
    // call. Uncertain relief publishes neither as a known amount.
    if (reliefIndex && (!savingsLedgerOnlyIndexes.has(reliefIndex) || rows.some(row => reliefIndex.has(row.id)))) {
      // A5: an owner's partial confirmation lowers remaining exactly as the
      // shared relief does for need and cash; it stays its own fact, never
      // a linked payment.
      goal.linkedPaid = reliefUncertain ? null : linkedPaidCents / 100;
      if (ownerPaidCents) goal.ownerPaid = reliefUncertain ? null : ownerPaidCents / 100;
      goal.remaining = !reliefUncertain && targetKnown ? (targetCents - reliefLowCents) / 100 : null;
      goal.remainingMax = !reliefUncertain && targetKnown ? (ceilingCents - reliefHighCents) / 100 : null;
      goal.settlementUncertain = reliefUncertain;
    }
    if (['commitment', 'group'].includes(ref.kind)) goal.commitmentCost = resolved
      ? aggregateCommitmentCost(rows.filter(row => !commitmentSettledBy(row, asOf) && !(disabled || []).includes(row.id)).map(row => ({ id: row.id,
        commitmentCost: commitmentPublicationCost(plan, row, asOf, reliefIndex, evidence != null, opts) })), asOf)
      : unavailableCommitmentCost(asOf);
    return goal;
  }
  function savingsEarmarksState(plan, asOf) {
    const block = plan && plan.savingsEarmarks;
    const invalid = reason => ({ status: 'invalid', reason, pools: [], history: [], latest: null });
    if (!savingsEarmarksEnabled(plan)) return { status: 'setup-unknown', reason: 'The two savings accounts and starting goal assignments have not been confirmed.', pools: [], history: [], latest: null };
    if (!savingsKeys(block, ['version', 'currency', 'pools', 'history', 'allocationPolicy']) || block.version !== 1
        || block.currency !== 'CAD' || !Array.isArray(block.pools) || block.pools.length !== 2
        || !Array.isArray(block.history)) return invalid('Savings configuration requires version 1, CAD, two explicit pools and confirmation history.');
    if (block.allocationPolicy != null && !savingsCombinedPolicy(block.allocationPolicy))
      return invalid('Savings allocation policy requires one dated owner source and combined chronological ordering.');
    const poolIds = new Set(), accounts = new Set();
    const held = ((plan.startingCash && plan.startingCash.heldElsewhere) || []).map(r => r && r.id);
    for (const pool of block.pools) {
      if (!pool || typeof pool !== 'object' || Array.isArray(pool)) return invalid('Each pool requires an explicit reserve identity.');
      const purposeReserve = pool.role === 'purpose-reserve';
      const heldRows = ((plan.startingCash && plan.startingCash.heldElsewhere) || []).filter(r => r && r.id === pool.accountId);
      const stagingCutover = purposeReserve && pool.accountId === 'savings-dont-touch'
        && savingsDate(pool.reconciledOn) && heldRows.length === 1 && heldRows[0].class === 'purpose-reserve';
      if (!savingsKeys(pool, ['id', 'accountId', 'label', 'role', 'purpose', 'goalRefs', 'reconciledOn']) || !SAVINGS_ALIAS.test(pool.id || '')
          || !SAVINGS_ALIAS.test(pool.accountId || '') || poolIds.has(pool.id) || accounts.has(pool.accountId)
          || HOUSEHOLD_CHEQUING_IDS.includes(pool.accountId) || held.includes(pool.accountId) && !stagingCutover
          || pool.accountId === 'savings-dont-touch' && !stagingCutover || pool.accountId === 'amanda-debt-payments'
          || (pool.role != null && !purposeReserve)
          || (purposeReserve && (!['savings', 'savings-dont-touch'].includes(pool.accountId)
            || typeof pool.purpose !== 'string' || !pool.purpose.trim() || pool.purpose.length > 160))
          || (pool.reconciledOn != null && !stagingCutover)
          || (pool.label != null && (typeof pool.label !== 'string' || !pool.label.trim() || pool.label.length > 160))) {
        return invalid('Each savings pool needs one distinct reserve identity; operating and excluded staging accounts cannot be repurposed.');
      }
      const cashRows = ((plan.startingCash && plan.startingCash.breakdown) || []).filter(r => r && r.id === pool.accountId);
      if (cashRows.length > 1 || (cashRows.length && pool.accountId !== DESIGNATED_RESERVE_ID)) return invalid('A pool alias conflicts with an existing cash identity.');
      if (stagingCutover && cashRows.length) return invalid('A reconciled reserve cannot also appear in the opening breakdown.');
      if (pool.goalRefs != null) {
        if (!purposeReserve || !Array.isArray(pool.goalRefs)) return invalid('Planned goal references require an explicit purpose reserve.');
        const goals = new Set(), members = new Set();
        for (const ref of pool.goalRefs) {
          if (!savingsKeys(ref, ['kind', 'id']) || !['commitment', 'yearly-bill', 'group', 'budget-reserve'].includes(ref.kind)
              || !SAVINGS_ALIAS.test(ref.id || '')) return invalid('Planned goals must reference existing requirements without amounts.');
          const goal = savingsGoal(plan, ref, asOf);
          if (goals.has(goal.key) || goal.members.some(m => members.has(m))) return invalid('Planned goal identity is duplicated.');
          goals.add(goal.key); goal.members.forEach(m => members.add(m));
        }
      }
      poolIds.add(pool.id); accounts.add(pool.accountId);
    }
    let lastDate = '';
    for (let i = 0; i < block.history.length; i++) {
      const revision = block.history[i];
      if (!savingsKeys(revision, ['revision', 'confirmedAt', 'source', 'pools']) || revision.revision !== i + 1
          || !savingsDate(revision.confirmedAt) || revision.confirmedAt < lastDate
          || typeof revision.source !== 'string' || !revision.source.trim() || revision.source.length > 200
          || !Array.isArray(revision.pools)) return invalid('Savings history needs ordered full confirmation snapshots with date, source and revision.');
      lastDate = revision.confirmedAt;
      const seenPools = new Set(), claims = new Map();
      let revisionTotal = 0;
      for (const snapshot of revision.pools) {
        if (!savingsKeys(snapshot, ['poolId', 'allocations']) || !poolIds.has(snapshot.poolId)
            || seenPools.has(snapshot.poolId) || !Array.isArray(snapshot.allocations)) return invalid('A confirmation must identify each supplied pool once.');
        seenPools.add(snapshot.poolId);
        const seenGoals = new Set();
        let total = 0;
        for (const allocation of snapshot.allocations) {
          const ref = allocation && allocation.goalRef;
          const cents = savingsCents(allocation && allocation.amount);
          if (!savingsKeys(allocation, ['goalRef', 'amount']) || !savingsKeys(ref, ['kind', 'id'])
              || !['commitment', 'yearly-bill', 'group', 'budget-reserve'].includes(ref.kind) || !SAVINGS_ALIAS.test(ref.id || '')
              || cents == null) return invalid('An earmark must reference an existing goal and contain a nonnegative whole-cent confirmed amount.');
          const goal = savingsGoal(plan, ref, asOf);
          if (seenGoals.has(goal.key)) return invalid('A goal is repeated inside one pool.');
          seenGoals.add(goal.key); total += cents; revisionTotal += cents;
          if (!Number.isSafeInteger(total) || !Number.isSafeInteger(revisionTotal)) return invalid('Confirmed amounts exceed exact-cent arithmetic.');
          for (const member of goal.members) {
            if (claims.has(member) && claims.get(member) !== goal.key) return invalid('A group and its member cannot pledge the same purpose twice.');
            claims.set(member, goal.key);
          }
        }
      }
    }
    const latest = block.history[block.history.length - 1] || null;
    return { status: 'ready', currency: block.currency, pools: block.pools, history: block.history, latest };
  }
  // Observed stock is context, never another operating balance or assignment.
  // Independently verify account identities even though configuration also
  // rejects aliases. No partial sum, opening fallback or inferred allocation.
  const savingsReportedCents = Symbol('validated-reported-savings-cents');
  // G2 (#725): live-plan's withCarriedSavingsEvidence stamps the last good
  // dated Savings observation it keeps after a failed refresh.
  const SAVINGS_CARRIED = 'last-good-refresh';
  const SAVINGS_CARRIED_REASON = 'The latest refresh failed. The Savings balance is shown as of its date; current backing and goal allocation from it are Unknown.';
  function savingsObservedStock(config, observation, asOf, reported = false) {
    const result = { status: 'unavailable', asOf, currency: config.currency || 'CAD',
      basis: 'observed-savings-stock', nonAdditive: true, amount: null,
      trust: 'unknown', evidenceTrust: 'unknown', accountIds: [], pendingState: 'unknown',
      reason: 'Current observations for both distinct savings accounts are required.' };
    if (reported) Object.assign(result, { basis: 'reported-savings-stock',
      balanceFrom: null, balanceThrough: null, balanceDates: [], checkedAsOf: null, freshness: 'unknown',
      reason: 'Valid dated reported balances for both distinct savings accounts are required.' });
    if (config.status !== 'ready' || !savingsDate(asOf) || !observation
        || typeof observation !== 'object' || Array.isArray(observation)
        // G2 (#725): carried evidence may postdate a failed refresh's
        // canonical opening; it is published only as dated evidence.
        || (reported ? !savingsDate(observation.asOf)
          || observation.asOf > asOf && observation.carried !== SAVINGS_CARRIED : observation.asOf !== asOf)
        || !Array.isArray(observation.accounts)
        || !Array.isArray(config.pools) || config.pools.length !== 2) return result;
    const accounts = new Set();
    let totalCents = 0, pendingClear = true;
    const balanceDates = [];
    for (const pool of config.pools) {
      if (!pool || typeof pool.accountId !== 'string' || !SAVINGS_ALIAS.test(pool.accountId)
          || accounts.has(pool.accountId)) return result;
      accounts.add(pool.accountId);
      const rows = observation.accounts.filter(row => row && row.accountId === pool.accountId);
      const cash = rows.length === 1 ? rows[0] : null;
      const cents = savingsCents(cash && cash.value, true);
      if (!cash || typeof cash !== 'object' || Array.isArray(cash)
          || cash.source !== 'provider-observe:lunchmoney' || cash.currency !== config.currency
          || !(reported ? savingsDate(cash.evidenceDate) && cash.evidenceDate <= observation.asOf : cash.evidenceDate === asOf)
          || cents == null || !reported && config.latest && config.latest.confirmedAt > cash.evidenceDate) return result;
      balanceDates.push({ accountId: pool.accountId, date: cash.evidenceDate });
      totalCents += cents;
      if (!Number.isSafeInteger(totalCents)) return result;
      pendingClear = pendingClear && cash.pendingState === 'clear';
    }
    // Owner policy: dated reported stock may support calculated goal allocation.
    // Its actual check/balance dates do not earn current payment backing.
    const dates = balanceDates.map(row => row.date).sort();
    const stock = { ...result, ...(reported ? { balanceFrom: dates[0], balanceThrough: dates.at(-1),
      balanceDates, checkedAsOf: observation.asOf,
      // G2 (#725): evidence carried from the last good refresh after a
      // failed one stays dated evidence; it is never current.
      freshness: observation.carried === SAVINGS_CARRIED ? 'carried'
        : dates.every(date => date === asOf) ? 'current' : 'dated' } : {}),
      status: 'ready', amount: totalCents / 100, trust: 'calculated',
      evidenceTrust: reported ? 'provider-reported' : 'verified', accountIds: Array.from(accounts),
      pendingState: pendingClear ? 'clear' : 'unresolved', reason: null };
    // Keep the validator's exact integer for the same-run allocator. A dollars
    // round trip can change a cent; this private scalar is neither serialized
    // nor an observation/allocation cache or a second stock calculation.
    if (reported) Object.defineProperty(stock, savingsReportedCents, { value: totalCents });
    return stock;
  }
  // PR1 attribution only. The native goal/schedule and confirmed history remain
  // the authorities. This never returns an allocation, paid amount or relief.
  // `once`: an empty object that the links of one publication share. What depends on the plan and the day alone is then worked out for the
  // first of them, not for each: the configuration, and which goals it names, in the order they are named and only as far as needed.
  function savingsLinkTarget(plan, ref, occurrenceDate, anchorRevision, asOf, once = {}) {
    const unresolved = reason => ({ status: 'unresolved', reason, goalRef: null,
      goalKey: null, occurrenceKey: null, anchorConfirmedAt: null });
    if (!savingsKeys(ref, ['kind', 'id']) || !['commitment', 'group', 'yearly-bill', 'budget-reserve'].includes(ref.kind)
        || !SAVINGS_ALIAS.test(ref.id || '') || !savingsDate(asOf) || !savingsDate(occurrenceDate)) return unresolved('native-target-unresolved');
    const goal = savingsGoal(plan, ref, asOf), config = once.config ||= savingsEarmarksState(plan, asOf);
    if (!goal.resolved || goal.members.length !== 1 || config.status !== 'ready') return unresolved('native-target-unresolved');
    const id = goal.members[0].slice(5);
    const refs = once.refs ||= [...config.pools.flatMap(pool => pool.goalRefs || []),
      ...config.history.flatMap(anchor => anchor.pools.flatMap(pool => pool.allocations.map(a => a.goalRef)))];
    const named = once.named ||= new Set();
    for (once.read ??= 0; !named.has('goal:' + id) && once.read < refs.length; once.read++) {
      for (const member of savingsGoal(plan, refs[once.read], asOf).members) named.add(member);
    }
    if (!named.has('goal:' + id)) return unresolved('native-target-unresolved');
    const canonical = { goalRef: { kind: ref.kind, id: ref.id }, goalKey: goal.key,
      occurrenceKey: null, anchorConfirmedAt: null };
    // A4a: the mapping names its confirmed anchor revision. A later anchor
    // does not erase that mapping; an unconfirmed or missing one still does.
    const anchors = config.history.filter(row => row.revision === anchorRevision && row.confirmedAt <= asOf);
    if (anchors.length !== 1) return { ...canonical, status: 'unresolved', reason: 'anchor-unconfirmed' };
    const anchor = anchors[0];
    // Resolve against the retained native identity, not only future cash
    // events, so a settled or relieved item keeps its late spend and refunds.
    const retained = (plan.commitments || []).filter(c => c && c.id === id);
    const events = retained.length ? retained.filter(c => commitmentCashDate(c) === occurrenceDate)
      : expandEvents(plan, occurrenceDate, occurrenceDate, {}).filter(event => event.id === id
        && ['bill', 'reserve'].includes(event.kind));
    if (events.length !== 1) return { ...canonical, status: 'unresolved', reason: 'occurrence-unresolved' };
    return { ...canonical, status: 'linked', reason: null, occurrenceKey: id + '@' + occurrenceDate,
      anchorConfirmedAt: anchor.confirmedAt };
  }
  // The opened item's funding is the share observed before its first tagged
  // purchase. Today's allocation can already reflect both the purchase and
  // a later withdrawal. Only the card continues to use that allocation.
  // True when the combined-pot policy is effective and no physical pool (or confirmed allocation) names a member of the row.
  // False when unproved: no claim without a ready Savings configuration. Reads nothing else; it adds no figure.
  savingsLinkTarget.unpooled = function (plan, asOf, memberKeys) {
    if (!savingsCombinedPolicy(plan?.savingsEarmarks?.allocationPolicy, asOf) || !Array.isArray(memberKeys) || !memberKeys.length) return false;
    const config = savingsEarmarksState(plan, asOf);
    if (config.status !== 'ready') return false;
    const refs = [...config.pools.flatMap(pool => pool.goalRefs || []),
      ...config.history.flatMap(anchor => anchor.pools.flatMap(pool => pool.allocations.map(a => a.goalRef)))];
    const named = new Set(refs.flatMap(ref => savingsKeys(ref, ['kind', 'id']) ? savingsGoal(plan, ref, asOf).members : []));
    return memberKeys.every(key => typeof key === 'string' && !named.has('goal:' + key.split('@')[0]));
  };
  // The trust of an item's goal: its commitments' own confidence (#2388). A commitment that is not confirmed, or is missing,
  // makes the goal an estimate; Remaining is no stronger than it.
  savingsLinkTarget.goalTrust = function (plan, memberKeys) {
    const keys = (Array.isArray(memberKeys) ? memberKeys : []).map(String), ids = keys.map(key => key.split('@')[0]);
    // #1798: a native yearly bill or budget reserve (no commitment of that id) carries its own stated confidence, never a commitment's.
    // A yearly bill's cost is the SELECTED occurrence's price: an estimated term on a confirmed bill makes that occurrence an estimate.
    const rows = ids.map((id, i) => {
      const own = (plan?.commitments || []).filter(item => item?.id === id);
      if (own.length) return own;
      const bills = (plan?.bills || []).filter(bill => bill?.id === id && bill.frequency === 'yearly');
      const reserves = (plan?.budget?.categories || []).filter(category => category?.id === id && category.class === 'reserve');
      if (bills.length + reserves.length !== 1 || bills.length && (plan?.budget?.categories || []).some(category => category?.id === id)) return own;
      if (!bills.length) return reserves;
      const date = keys[i].slice(id.length + 1);
      return [{ ...bills[0], confidence: savingsDate(date) ? billOccurrenceAmount(bills[0], date).confidence : bills[0].confidence }];
    });
    return ids.length && rows.every(match => match.length === 1 && match[0].confidence === 'confirmed') ? 'calculated' : 'estimated';
  };
  // SR2 (owner decision 2026-12-16, superseding OD-028 for this figure): Remaining/Left is the manual's gross
  // Funded less the tagged Spent, floored at zero, including partial and unfunded goals. The funding shortfall
  // (goal less funded, stillToFund) is a separate figure and is not merged here. A dash where Funded or Spent is
  // unknown (retained Spent counts as unknown), never zero, and no stronger than the weaker input. It does not
  // move Funded, the allocation or still-to-fund.
  function savingsItemRemaining(funded, spend) {
    const fundedCents = funded?.status === 'known' ? savingsCents(funded.amount) : null;
    const spentCents = spend?.status === 'known' && !spend.retainedAsOf ? savingsCents(spend.amount) : null;
    if (fundedCents == null || spentCents == null) return { amount: null, trust: 'unknown' };
    const weaker = [funded.trust, spend.trust].includes('estimated') ? 'estimated' : 'calculated';
    return { amount: Math.max(0, fundedCents - spentCents) / 100, trust: weaker };
  }
  // The one single-item Remaining rule, shared with the group display (#2409): each open member's own Remaining is read through it.
  savingsLinkTarget.itemRemaining = savingsItemRemaining;
  // SR2: the manual's Funded is money set aside INCLUDING what was spent. The pour share is of the REDUCED claim
  // (goal less Spent), so gross Funded = share + Spent, never above the goal. Unknown share or Spent stays unknown.
  // Remaining fed this gross figure equals the share for every pour-reachable state.
  function savingsGrossFunded(share, spend, goal) {
    const shareCents = share?.status === 'known' ? savingsCents(share.amount) : null;
    const spentCents = spend?.status === 'known' && !spend.retainedAsOf ? savingsCents(spend.amount) : null;
    if (shareCents == null || spentCents == null) return { status: 'unknown', amount: null, trust: 'unknown' };
    const goalCents = goal?.status === 'known' ? savingsCents(goal.amount) : null;
    const gross = shareCents + spentCents;
    return { status: 'known', amount: (goalCents == null ? gross : Math.min(gross, goalCents)) / 100, trust: share.trust };
  }
  savingsLinkTarget.grossFunded = savingsGrossFunded;
  function savingsFundedFigure(gross) {
    return gross?.status === 'known' ? { amount: gross.amount, trust: gross.trust } : { amount: null, trust: 'unknown' };
  }
  savingsLinkTarget.itemFunding = function (row, spend, allocation, asOf, opts) {
    const unknown = { amount: null, trust: 'unknown' };
    const openings = opts?.savingsItemOpenings;
    const links = currentPeriodActualsPacket(opts)?.savingsLinks;
    const members = [...row.members].sort();
    const candidates = Array.isArray(openings?.rows) && openings.asOf === asOf && links && openings.version === links.version
      && openings.anchorRevision === links.anchorRevision && links.asOf === asOf
      ? openings.rows.filter(entry => entry?.key === row.key && savingsDate(entry.asOf) && entry.asOf < asOf
        && (entry.tallyOnly === true) === (row.tallyOnly === true)
        && Array.isArray(entry.members) && entry.members.length === members.length
        && entry.members.every((member, i) => member === members[i])) : [];
    // Dale's rule (#821 7563782364) and Dot (#2307 7566070356): a finished goal supplies no current Funded; an open goal's Funded is
    // the current published share (never a stored opening, so a warm and a cold read agree), read only beside a known, current Spent.
    // A held or unknown share stays a dash. The goal, Spent and the tagged transactions remain readable.
    const opening = candidates.length === 1 ? candidates[0] : null;
    if (row.tallyOnly === true) {
      // SR2 completed goal: it stops reserving, and its figures are funded/spent (not the planned goal) when
      // funded evidence exists — a current share, else a stored opening (already gross). No such evidence, or
      // unknown/retained Spent, stays a dash. The original close (tallyOnly) itself is unchanged.
      if (savingsCents(allocation?.saved) != null && ['calculated', 'estimated'].includes(allocation?.trust)
          && spend?.status === 'known' && !spend.retainedAsOf) {
        const net = { amount: allocation.saved, trust: allocation.trust };
        const gross = savingsGrossFunded({ status: 'known', amount: allocation.saved, trust: allocation.trust }, spend, row.goal);
        return { funded: net, fundedNet: net, fundedGross: savingsFundedFigure(gross), remaining: savingsItemRemaining(gross, spend) };
      }
      const openingCents = savingsCents(opening?.amount);
      if (openingCents != null && ['calculated', 'estimated'].includes(opening.trust)
          && spend?.status === 'known' && !spend.retainedAsOf) {
        const openingFigure = { amount: openingCents / 100, trust: opening.trust, asOf: opening.asOf };
        const spentCents = savingsCents(spend.amount);
        return { funded: openingFigure, fundedNet: openingFigure,
          fundedGross: { amount: openingCents / 100, trust: opening.trust },
          remaining: savingsItemRemaining({ status: 'known', amount: openingCents / 100, trust: opening.trust }, spend),
          ...(openingCents - spentCents < 0 ? { overspend: { amount: (spentCents - openingCents) / 100, trust: opening.trust === 'estimated' ? 'estimated' : 'calculated' } } : {}) };
      }
      return { funded: unknown, fundedNet: unknown, fundedGross: unknown, remaining: savingsItemRemaining(unknown, spend) };
    }
    if (savingsCents(allocation?.saved) != null && ['calculated', 'estimated'].includes(allocation?.trust)
        && spend?.status === 'known' && !spend.retainedAsOf) {
      // The over-spend notice keeps its own separately proved pre-spend basis (the stored opening); Funded never reads it. Without
      // that basis the notice is withheld: spending beyond the REDUCED current share is no evidence of an over-funded spend.
      const pre = opening && ['calculated', 'estimated'].includes(opening.trust) ? savingsCents(opening.amount) : null;
      const spentNow = savingsCents(spend.amount);
      const net = { amount: allocation.saved, trust: allocation.trust };
      const gross = savingsGrossFunded({ status: 'known', amount: allocation.saved, trust: allocation.trust }, spend, row.goal);
      return { funded: net, fundedNet: net, fundedGross: savingsFundedFigure(gross),
        remaining: savingsItemRemaining(gross, spend),
        ...(pre != null && spentNow > pre ? { overspend: { amount: (spentNow - pre) / 100, trust: opening.trust === 'estimated' ? 'estimated' : 'calculated' } } : {}) };
    }
    const cents = savingsCents(opening?.amount);
    const spent = spend?.status === 'known' && !spend.retainedAsOf ? savingsCents(spend.amount) : null;
    if (cents == null || !['calculated', 'estimated'].includes(opening.trust) || spent == null
        || (row.tallyOnly !== true && savingsCents(allocation?.saved) == null)) {
      // Before any tagged activity the current share is still the ordinary
      // Funded reading. It cannot establish Remaining on a cold start.
      const unspent = spent === 0 && !spend.recon?.length && !spend.hasPurchases;
      // Combined pot (owner, 2026-10-07): a goal no pool names has the published share all the same, whether its Spent is
      // held or known (#2378 made it known; the share must not go to a dash). It is no opening, so Remaining stays unknown
      // unless that published share and a known Spent both stand (SR2: Remaining reads gross Funded, not the goal).
      const unpooledShare = row.unpooled === true && ['calculated', 'estimated'].includes(allocation?.trust);
      const published = (unspent || unpooledShare) && savingsCents(allocation?.saved) != null;
      const net = published ? { amount: allocation.saved, trust: allocation.trust } : unknown;
      const gross = published ? savingsGrossFunded({ status: 'known', amount: allocation.saved, trust: allocation.trust }, spend, row.goal) : null;
      return { funded: net, fundedNet: net, fundedGross: savingsFundedFigure(gross),
        remaining: savingsItemRemaining(gross, spend) };
    }
    // OD-089: a sorted pending charge counts as the posted one does; it adds no estimate.
    // The stored opening is already a gross pre-spend figure, so Remaining is opening less Spent (kept, SR2).
    const trust = opening.trust === 'estimated' ? 'estimated' : 'calculated';
    const remainingCents = cents - spent;
    const openingFigure = { amount: cents / 100, trust: opening.trust, asOf: opening.asOf };
    return { funded: openingFigure, fundedNet: openingFigure,
      fundedGross: { amount: cents / 100, trust: opening.trust },
      remaining: savingsItemRemaining({ status: 'known', amount: cents / 100, trust: opening.trust }, spend),
      ...(remainingCents < 0 ? { overspend: { amount: -remainingCents / 100, trust } } : {}) };
  };
  // A4a: the single resolution of one transaction's matched links. Every
  // matched link must be linked. A unique tag decides, provided any category
  // candidates include it; otherwise one category occurrence decides. Two
  // tags, disjoint candidates or an unlinked hit stay unresolved: no guess.
  savingsLinkTarget.resolve = function resolveSavingsLinkHits(hits) {
    const unresolved = { status: 'unresolved', reason: 'conflicting-links', occurrenceKey: null };
    if (!Array.isArray(hits) || !hits.length || hits.some(hit => !hit || hit.status !== 'linked'
        || typeof hit.occurrenceKey !== 'string' || !['category', 'tag'].includes(hit.type))) return unresolved;
    const keys = type => [...new Set(hits.filter(hit => hit.type === type).map(hit => hit.occurrenceKey))];
    const tags = keys('tag'), categories = keys('category');
    const key = tags.length === 1 && (!categories.length || categories.includes(tags[0])) ? tags[0]
      : !tags.length && categories.length === 1 ? categories[0] : null;
    return key ? { status: 'linked', reason: null, occurrenceKey: key } : unresolved;
  };
  // Publish a fresh allowlisted copy, rechecking native/anchor identity. Never
  // expose provider IDs or treat exact attribution as financial consumption.
  // A4a: one resolution (savingsLinkTarget.resolve), signed direction, a
  // per-link history-coverage check against this packet, and a visible
  // unresolved list. A reason always means unresolved; posted never has one.
  function savingsLinkPublication(plan, asOf, packet) {
    const raw = packet?.savingsLinks;
    if (!raw) return null;
    const result = { source: 'Forecast.savingsLinks', mode: 'foundation', asOf,
      status: 'unavailable', version: null, anchorRevision: null, links: [], evidence: [],
      unresolved: { links: [], evidence: [], total: 0 } };
    if (raw.source !== 'provider-observe:lunchmoney' || raw.mode !== 'foundation'
        || raw.asOf !== packet.observationAsOf || !savingsDate(raw.asOf) || raw.asOf > asOf
        || !Number.isSafeInteger(raw.version) || raw.version < 1
        || !Number.isSafeInteger(raw.anchorRevision) || raw.anchorRevision < 1
        || !Array.isArray(raw.links) || !Array.isArray(raw.evidence)) return result;
    result.version = raw.version; result.anchorRevision = raw.anchorRevision;
    const window = packet.transactionWindow;
    const windowComplete = !!window && window.complete === true && window.hasMore === false
      && window.truncated === false && packet.transactionCoverage === 'complete'
      && savingsDate(window.startDate) && savingsDate(window.endDate);
    const once = {};
    for (const link of raw.links) {
      if (!/^link-[1-9][0-9]*$/.test(link?.ref) || result.links.some(row => row.ref === link.ref)
          || !['category', 'tag'].includes(link.type) || !savingsDate(link.effectiveFrom)
          || !savingsDate(link.effectiveThrough) || link.effectiveThrough < link.effectiveFrom
          || !savingsDate(link.occurrenceDate)) return result;
      const target = savingsLinkTarget(plan, link.goalRef, link.occurrenceDate, raw.anchorRevision, asOf, once);
      // A current-period window cannot establish an item's lifetime totals.
      const through = link.effectiveThrough < raw.asOf ? link.effectiveThrough : raw.asOf;
      const history = windowComplete && window.startDate <= link.effectiveFrom && window.endDate >= through
        ? 'complete' : 'incomplete';
      result.links.push({ ref: link.ref, type: link.type, ...target, occurrenceDate: link.occurrenceDate,
        effectiveFrom: link.effectiveFrom, effectiveThrough: link.effectiveThrough, history });
    }
    let byId = null;
    for (const row of raw.evidence) {
      if (!byId) {
        byId = new Map();
        for (const tx of packet.transactions || []) byId.has(tx.id) ? byId.get(tx.id).push(tx) : byId.set(tx.id, [tx]);
      }
      const txs = byId.get(row?.transactionRef) || [];
      const cents = txs.length === 1 ? savingsCents(txs[0].amount, true) : null;
      if (!/^tx-[1-9][0-9]*$/.test(row?.transactionRef) || txs.length !== 1 || txs[0].date !== row.date
          || !savingsDate(row.date) || row.date > raw.asOf || cents == null
          || !Array.isArray(row.linkRefs) || !row.linkRefs.length
          || new Set(row.linkRefs).size !== row.linkRefs.length
          || result.evidence.some(item => item.transactionRef === row.transactionRef)
          || row.linkRefs.some(ref => !result.links.some(link => link.ref === ref))
          || !['posted', 'pending', 'unresolved'].includes(row.state)
          || !['charge', 'refund'].includes(row.direction)
          || (row.state === 'unresolved') !== (row.reason !== null)
          || ![null, 'conflicting-links', 'nonconsumption', 'replacement-unresolved', 'posting-unconfirmed', 'refund-unlinked'].includes(row.reason)) return result;
      const links = result.links.filter(link => row.linkRefs.includes(link.ref));
      const resolution = savingsLinkTarget.resolve(links);
      const direction = cents > 0 ? 'charge' : cents < 0 ? 'refund' : null;
      const qualified = row.state !== 'unresolved' && resolution.status === 'linked'
        && resolution.occurrenceKey === row.occurrenceKey && row.direction === direction
        && links.every(link => row.date >= link.effectiveFrom && row.date <= link.effectiveThrough);
      const reason = row.state === 'unresolved' ? row.reason : qualified ? null : 'conflicting-links';
      result.evidence.push({ transactionRef: row.transactionRef, date: row.date, linkRefs: [...row.linkRefs],
        direction: row.direction, state: reason ? 'unresolved' : row.state, reason,
        occurrenceKey: reason ? null : row.occurrenceKey });
    }
    qualifySavingsRefundLinks(result, raw, packet.transactions || []);
    // goalKey: null (or any unlinked target) must stay visible, never vanish.
    result.unresolved.links = result.links.filter(link => link.status !== 'linked')
      .map(link => ({ ref: link.ref, type: link.type, reason: link.reason }));
    result.unresolved.evidence = result.evidence.filter(item => item.state === 'unresolved')
      .map(item => ({ transactionRef: item.transactionRef, date: item.date, reason: item.reason }));
    result.unresolved.total = result.unresolved.links.length + result.unresolved.evidence.length;
    result.status = 'available';
    return result;
  }
  // #1834: a category names the item, not the purchase, so only the provider's explicit group links such a refund, never a merchant/amount resemblance.
  // The goal's own tag does say what came back: OD-062 counts the tagged purchases "minus tagged refunds", grouped or not (#2511).
  function qualifySavingsRefundLinks(result, raw, transactions) {
    const itemRefs = new Set(raw.links.filter(link => ['commitment', 'group'].includes((link.goalRef || link.tagGoalRef)?.kind)).map(link => link.ref));
    const candidates = result.evidence.filter(row => row.direction === 'refund' && row.linkRefs.some(ref => itemRefs.has(ref))
      && (row.state === 'posted' || row.reason === 'refund-unlinked' || row.reason === 'conflicting-links'));
    if (!candidates.length) return;
    const byId = new Map(), members = new Map();
    for (const tx of transactions) {
      if (!tx || tx.id == null) continue;
      const id = String(tx.id);
      byId.set(id, byId.has(id) ? null : tx);
      if (tx.parentId == null) continue;
      const key = String(tx.parentId);
      if (!members.has(key)) members.set(key, []);
      members.get(key).push(tx);
    }
    const byRef = new Map(result.evidence.map(row => [row.transactionRef, row]));
    const tagRefs = new Set(result.links.filter(link => link.type === 'tag' && itemRefs.has(link.ref)).map(link => link.ref));
    const rawByRef = new Map(raw.evidence.map(row => [row.transactionRef, row]));
    const posted = tx => tx?.savingsPostingEvidence === 'posted' && tx.pending === false
      && tx.currency?.toLowerCase() === 'cad' && !tx.pendingPostedAmbiguous
      && !tx.pendingPostedDuplicate && !tx.coverageCurrencyConflict;
    const loose = [], given = []; // what came back already: of a purchase of which goal and day, and how much
    for (const row of candidates) {
      const refund = byId.get(row.transactionRef), own = row.linkRefs.filter(ref => tagRefs.has(ref));
      // An unsettled refund cannot affect cash, even with native membership.
      if (!posted(refund)) continue;
      const key = refund.parentId == null ? null : String(refund.parentId);
      const parent = byId.get(key), parts = members.get(key) || [];
      const account = householdCashLocationId(refund) || refund.atlasAccountId;
      const sameAccount = tx => account && tx.accountRole === refund.accountRole
        && (householdCashLocationId(tx) || tx.atlasAccountId) === account;
      const purchases = parts.filter(tx => savingsCents(tx.amount, true) > 0);
      const charge = purchases.length === 1 ? purchases[0] : null;
      const purchase = charge && byRef.get(String(charge.id));
      const tag = purchase?.linkRefs.filter(ref => tagRefs.has(ref)) || [];
      const sameItem = tag.length === 1 && (row.linkRefs.includes(tag[0])
        || !!row.occurrenceKey && row.occurrenceKey === purchase.occurrenceKey);
      // The complete, reconciled group attests the relationship. Test its
      // signed total before the occurrence combines other same-tag purchases.
      const total = parts.reduce((sum, tx) => sum + (savingsCents(tx.amount, true) ?? NaN), 0);
      const proved = parent?.isGroup === true && parent.isLedgerGroup === true && !parent.groupMembersIncomplete
        && parts.includes(refund) && posted(charge) && charge.date <= refund.date
        && parts.every(tx => byId.get(String(tx.id)) === tx && !tx.isGroup && posted(tx) && sameAccount(tx))
        && Number.isSafeInteger(total) && total === savingsCents(parent.amount, true)
        && purchase?.direction === 'charge' && (purchase.state === 'posted'
          || purchase.reason === 'conflicting-links' && rawByRef.get(purchase.transactionRef)?.tagPostingState === 'posted') && sameItem;
      if (!proved && own.length === 1 && row.reason !== 'refund-unlinked') loose.push({ row, tag: own[0], cents: -savingsCents(refund.amount, true) });
      else if (!proved) Object.assign(row, { state: 'unresolved', reason: 'refund-unlinked', occurrenceKey: null });
      else {
        given.push({ tag: tag[0], date: charge.date, cents: -savingsCents(refund.amount, true) });
        if (row.state === 'posted' && !row.linkRefs.includes(tag[0])) row.linkRefs.push(tag[0]);
        // Exactly one posted purchase. Its refunds in aggregate cannot
        // consume a different purchase to make an excess look resolved.
        if (total < 0) Object.assign(row, { state: 'unresolved', reason: 'refund-exceeds-charges', occurrenceKey: null });
      }
    }
    // A return with the goal's tag and no group: it gives back what the goal bought until that day and has not had back yet, and no more.
    // refundCents is the part that counts, where that is not the whole return. Nothing left to give back: it stays an unlinked refund.
    for (const { row, tag, cents } of loose.sort((a, b) => a.row.date.localeCompare(b.row.date))) {
      const bought = result.evidence.reduce((sum, item) => sum + (item.direction === 'charge' && item.date <= row.date && item.linkRefs.includes(tag)
        && (item.state === 'posted' || rawByRef.get(item.transactionRef)?.tagPostingState === 'posted') ? savingsCents(byId.get(item.transactionRef)?.amount, true) || 0 : 0), 0);
      const counted = Math.min(cents, bought - given.reduce((sum, back) => sum + (back.tag === tag && back.date <= row.date ? back.cents : 0), 0));
      if (!(counted > 0)) { Object.assign(row, { state: 'unresolved', reason: 'refund-unlinked', occurrenceKey: null }); continue; }
      given.push({ tag, date: row.date, cents: counted });
      if (counted < cents) row.refundCents = counted;
    }
  }

  // The one cutoff for a savings item's tally and its place on the Savings
  // card (OD-061/062; lead ruling on #1805): the item counts and stays through
  // its date plus 14 days inclusive and leaves the day after. OD-061/062 name
  // Christmas 2026's own window, through 2027-01-10.
  function savingsOccurrenceCutoff(occurrenceKey, date, isCommitment) {
    return isCommitment && occurrenceKey === 'christmas-2026@2026-12-25' ? '2027-01-10' : addDays(date, 14);
  }
  // Dale (#821 7566240924): a goal given a month and no day finishes at the END of that month; its 15th is only the planning day. The one
  // provenance check (the occurrence's date came from the recognised month wording, with no exact date of its own) and the month end it
  // yields, shared by the item's finish (append) and the tally window (savingsTaggedEvidence). Null for any other commitment or date.
  function savingsMonthOnlyFinish(commitment, date) {
    if (!commitment || !savingsDate(date) || !date.endsWith('-15') || savingsDate(commitment.date)
        || scheduledInputState(commitment, 'commitment').date !== date) return null;
    return date.slice(0, 8) + String(new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0');
  }
  // The tally window's month end for one tag link (#2410; group follow-up, Dot FINISH #2307 7609894018). A commitment link, or a group link
  // whose existing resolver found exactly one eligible commitment occurrence on the link date, reaches month end only when that one
  // commitment is itself month-only. Exact-day, multi-match, unresolved, yearly-bill and budget-reserve links get null (incumbent window).
  function savingsMonthOnlyLinkFinish(plan, kind, ids, date) {
    if ((kind !== 'commitment' && kind !== 'group') || ids.length !== 1) return null;
    return savingsMonthOnlyFinish((plan.commitments || []).find(row => row?.id === ids[0]), date);
  }
  // A plan commitment that is not also a bill or a budget category: the
  // commitment kind of a savings item.
  function savingsCommitmentId(plan, id) {
    return (plan?.commitments || []).some(row => row?.id === id)
      && !(plan?.bills || []).some(bill => bill?.id === id)
      && !(plan?.budget?.categories || []).some(category => category?.id === id);
  }
  // Exact tag and native occurrence qualify the display independently of
  // the pool and anchor. Keep the observer's one posting/duplicate decision.
  function savingsTaggedEvidence(plan, asOf, packet, publication = savingsLinkPublication(plan, asOf, packet)) {
    if (!savingsDate(asOf) || publication?.status !== 'available') return null;
    const raw = packet.savingsLinks;
    const pendingComplete = coverageEvidenceComplete(packet.pendingCoverage, packet);
    const configuredTags = publication.links.filter(link => link.type === 'tag');
    const links = configuredTags.map(link => {
      const input = raw.links.find(row => row.ref === link.ref);
      const ref = input.goalRef ?? input.tagGoalRef;
      const date = link.occurrenceDate;
      const validRef = savingsKeys(ref, ['kind', 'id']) && SAVINGS_ALIAS.test(ref.id || '')
        && ['commitment', 'group', 'yearly-bill', 'budget-reserve'].includes(ref.kind);
      const goal = validRef ? savingsGoal(plan, ref, asOf) : null;
      let ids = [];
      if (goal?.resolved) {
        const members = new Set(goal.members.map(member => member.slice(5)));
        if (ref.kind === 'yearly-bill') {
          ids = expandEvents(plan, date, date, {}).filter(event => event.kind === 'bill' && members.has(event.id)).map(event => event.id);
        } else if (ref.kind === 'budget-reserve') {
          ids = (plan.budget?.categories || []).filter(row => members.has(row?.id) && row.planningDate === date).map(row => row.id);
        } else {
          ids = (plan.commitments || []).filter(row => members.has(row?.id) && commitmentCashDate(row) === date
            && !(plan.bills || []).some(bill => bill?.id === row.id)
            && !(plan.budget?.categories || []).some(category => category?.id === row.id)).map(row => row.id);
        }
      }
      const occurrenceKey = ids.length === 1 ? ids[0] + '@' + date : null;
      // #2410 (Dot, #2307 7598044297): a month-only goal stays open to the END of its month, so its tally may reach month end even when the
      // 15th-based cutoff (planning day plus 14 days) falls before it. Never shortens the incumbent cutoff and starts no new 14 days after
      // month end; the link's effective-through date, the as-of day and complete fetch coverage still bound the window. Only for a
      // uniquely resolved commitment occurrence, directly or through a group (savingsMonthOnlyLinkFinish).
      const incumbentCutoff = savingsOccurrenceCutoff(occurrenceKey, date, ref.kind === 'commitment');
      const monthEnd = savingsMonthOnlyLinkFinish(plan, ref.kind, ids, date);
      // SG3 (OD-062 settled owner decision, supersedes SG2's completed-goal lift): the tally
      // window is the occurrence cutoff above for every goal, completed or not -- a purchase
      // after occurrence+14 (Christmas 2026: after 2027-01-10) is an expired tag and stays in
      // ordinary Budget spending. The month-end extension (never monthEnd+14) still applies.
      const cutoff = monthEnd && monthEnd > incumbentCutoff ? monthEnd : incumbentCutoff;
      const effectiveThrough = link.effectiveThrough < cutoff ? link.effectiveThrough : cutoff;
      const through = effectiveThrough < raw.asOf ? effectiveThrough : raw.asOf;
      const window = packet.transactionWindow;
      const history = pendingComplete && packet.transactionCoverage === 'complete' && window?.complete === true
        && window.hasMore === false && window.truncated === false && savingsDate(window.startDate)
        && savingsDate(window.endDate) && window.startDate <= link.effectiveFrom && window.endDate >= through
        ? 'complete' : 'incomplete';
      const linked = occurrenceKey != null && effectiveThrough >= link.effectiveFrom;
      return { ref: link.ref, type: link.type, goalKey: goal?.key ?? null, occurrenceKey,
        effectiveFrom: link.effectiveFrom, effectiveThrough, history,
        status: linked ? 'linked' : 'unresolved', reason: linked ? null : 'occurrence-unresolved' };
    });
    const counts = new Map();
    for (const { occurrenceKey } of links) if (occurrenceKey) counts.set(occurrenceKey, (counts.get(occurrenceKey) || 0) + 1);
    for (const link of links) if (counts.get(link.occurrenceKey) > 1) {
      link.status = 'unresolved';
      link.reason = 'conflicting-links';
    }
    const configuredTagByRef = new Map(configuredTags.map(link => [link.ref, link]));
    const tagByRef = new Map(links.map(link => [link.ref, link]));
    const rawByRef = new Map(raw.evidence.map(row => [row.transactionRef, row]));
    const txByRef = new Map((packet.transactions || []).map(tx => [tx?.id, tx]));
    // SG4 (refund straddle, SG3v F1): a proved ledger-group refund keys on its
    // PURCHASE date, not its own. Purchases still obey the occurrence cutoff
    // above (no re-lift); a refund posted after occurrence+14 still nets
    // against a goal when the single purchase it reverses was inside
    // [effectiveFrom .. effectiveThrough]. Linkage proof is the incumbent
    // group proof (qualifySavingsRefundLinks): complete reconciled group,
    // exactly one posted purchase, same cash account, charge date <= refund
    // date, same tag/item. Anything else (standalone, two purchases,
    // different tag, backwards, exceeds-charges total) keeps incumbent
    // handling. A pending refund keeps pending treatment.
    const pubByRef = new Map(publication.evidence.map(row => [row.transactionRef, row]));
    const refundPurchaseDate = (row, link) => {
      if (row.direction !== 'refund') return null;
      const tx = txByRef.get(row.transactionRef);
      if (!tx || tx.parentId == null || !savingsDate(tx.date)) return null;
      const key = String(tx.parentId);
      const parent = txByRef.get(key);
      const parts = (packet.transactions || []).filter(item => item && item.parentId != null && String(item.parentId) === key);
      const purchases = parts.filter(item => (savingsCents(item.amount, true) ?? 0) > 0);
      if (purchases.length !== 1 || !parts.includes(tx)) return null;
      const purchase = purchases[0];
      if (!savingsDate(purchase.date) || purchase.date < link.effectiveFrom || purchase.date > link.effectiveThrough
        || purchase.date > tx.date) return null;
      const pubPurchase = pubByRef.get(String(purchase.id));
      if (!pubPurchase || pubPurchase.direction !== 'charge' || !pubPurchase.linkRefs.includes(link.ref)) return null;
      if (!(pubPurchase.state === 'posted'
        || pubPurchase.reason === 'conflicting-links' && rawByRef.get(pubPurchase.transactionRef)?.tagPostingState === 'posted')) return null;
      if (!row.linkRefs.includes(link.ref) && row.occurrenceKey !== pubPurchase.occurrenceKey) return null;
      const posted = item => item?.savingsPostingEvidence === 'posted' && item.pending === false
        && item.currency?.toLowerCase() === 'cad' && !item.pendingPostedAmbiguous
        && !item.pendingPostedDuplicate && !item.coverageCurrencyConflict;
      const refundSettled = posted(tx) || (tx.pending === true && tx.savingsPostingEvidence === 'pending');
      if (!refundSettled) return null;
      const account = householdCashLocationId(tx) || tx.atlasAccountId;
      const sameAccount = item => account && item.accountRole === tx.accountRole
        && (householdCashLocationId(item) || item.atlasAccountId) === account;
      const total = parts.reduce((sum, item) => sum + (savingsCents(item.amount, true) ?? NaN), 0);
      const proved = parent?.isGroup === true && parent.isLedgerGroup === true && !parent.groupMembersIncomplete
        && posted(purchase) && parts.every(item => (item !== tx && posted(item)) || (item === tx && refundSettled))
        && parts.every(item => !item.isGroup && sameAccount(item))
        && new Set(parts.map(item => String(item.id))).size === parts.length
        && Number.isSafeInteger(total) && total >= 0 && total === savingsCents(parent.amount, true);
      return proved ? purchase.date : null;
    };
    const evidence = [];
    for (const row of publication.evidence) {
      const configuredHits = row.linkRefs.map(ref => configuredTagByRef.get(ref))
        .filter(link => link && row.date >= link.effectiveFrom && row.date <= link.effectiveThrough);
      const tagConflict = configuredHits.length > 1 && row.reason !== 'refund-unlinked';
      const hits = configuredHits.map(link => tagByRef.get(link.ref))
        .filter(link => tagConflict || row.date <= link.effectiveThrough);
      let rescuedPurchaseDate = null;
      if (!hits.length && !tagConflict && row.direction === 'refund'
        && row.reason !== 'refund-unlinked' && row.reason !== 'refund-exceeds-charges') {
        for (const ref of row.linkRefs) {
          const link = tagByRef.get(ref);
          if (!link || !configuredTagByRef.has(ref) || link.status !== 'linked' || !link.occurrenceKey) continue;
          rescuedPurchaseDate = refundPurchaseDate(row, link);
          if (rescuedPurchaseDate) { hits.push(link); break; }
        }
      }
      if (!hits.length) continue;
      const input = rawByRef.get(row.transactionRef), tx = txByRef.get(row.transactionRef);
      // Use established owners before examining retail signs or tag ambiguity.
      // A transfer hint without identity still leaves the tagged total withheld.
      if (tx.representedBill === true || tx.cardMinimumOwned === true || isInternalTransferIdentity(tx)
          || isTdCardPaymentCredit(tx) || isTdRewardsRedemptionCredit(tx) || payingSidePayment(tx)?.cardId
          || provenInternalMovementForTx(tx, { currentPeriodActuals: packet })) continue;
      const retailAccount = ['household-cash', 'household-reserve', 'household-external', 'revolving-credit'].includes(tx.accountRole);
      const extraState = row.reason !== 'refund-exceeds-charges' && input.reason === 'conflicting-links'
        && row.direction === (tx.amount > 0 ? 'charge' : 'refund')
        && ['posted', 'pending'].includes(input.tagPostingState) && input.tagPostingState === tx.savingsPostingEvidence
        ? input.tagPostingState : null;
      let state = extraState || row.state;
      if (rescuedPurchaseDate && state === 'unresolved') state = tx.pending === true ? 'pending' : 'posted';
      const key = hits[0].occurrenceKey;
      const resolved = retailAccount && !tagConflict && hits.length === 1 && hits[0].status === 'linked' && state !== 'unresolved'
        && (extraState || rescuedPurchaseDate || row.occurrenceKey === key);
      const qualified = resolved && hits[0].history === 'complete';
      evidence.push({ transactionRef: row.transactionRef, date: row.date, direction: row.direction,
        ...(rescuedPurchaseDate ? { refundPurchaseDate: rescuedPurchaseDate } : {}), ...(row.refundCents ? { refundCents: row.refundCents } : {}),
        linkRefs: hits.map(link => link.ref), occurrenceKey: qualified ? key : null, state: qualified ? state : 'unresolved',
        reason: qualified ? null : resolved ? 'tag-coverage-incomplete'
          : tagConflict ? 'conflicting-links' : row.reason || 'conflicting-links' });
    }
    return { links, evidence };
  }
  savingsLinkTarget.taggedEvidence = savingsTaggedEvidence;

  // Private bridge: the opening proof uses the exact reservation reading
  // that governed this Stack pour, not a second pass with different inputs.
  const stackCardReserveEvidence = new WeakMap();
  savingsLinkTarget.bindStackCardReserves = function (stack, reserves) {
    stackCardReserveEvidence.set(stack, reserves);
    // R40 revision: a Stack poured from a report with a pending Savings movement publishes no unallocated figure (no new row).
    if (stack && stack.totals && stackReservesPendingMovement.has(reserves)) stack.totals.unallocated = null;
    return stack;
  };

  // A goal the owner closed has left the pool as a finished one has, so its already proved opening is carried and served the same way.
  // Its Completed row asks for that opening as tally-only (completedFunded, forecast-page-publication.js).
  savingsLinkTarget.isTallyOnly = function (current, row) {
    return current.stackSummary?.savings?.details?.some(detail => detail.key === row.key
      && (detail.tallyOnly === true || detail.ownerPaid === true)) === true;
  };

  // What the tagged display publishes beside a row's tally: the funding proof,
  // and the tally-only flag when its members have all aged out of the pool.
  savingsLinkTarget.rowEvidence = function (data, current, funding, row, scope) {
    const fundingProof = savingsLinkTarget.fundingProof(data, current, funding, row, scope);
    return { ...(savingsLinkTarget.isTallyOnly(current, row) ? { tallyOnly: true } : {}),
      ...(fundingProof ? { fundingProof } : {}) };
  };

  // The detail sheet's opening is the actual nearest-first share from a clear
  // observation before this occurrence was spent. Keep the inputs that could
  // change its priority. A later withdrawal cannot change that earlier share.
  savingsLinkTarget.fundingProof = function (data, current, funding, row, scope) {
    const overlay = data.liveOverlay, packet = overlay?.currentPeriodActuals;
    const stock = funding.stock?.reportedStock, day = packet?.observationAsOf;
    const spend = row.commitmentCost.taggedSpend;
    const stack = current.stackSummary?.savings;
    const item = stack?.items.find(entry => entry.id === row.key);
    const detail = stack?.details?.find(entry => entry.key === row.key);
    const fundedCents = savingsCents(item?.saved);
    const members = new Set(row.members);
    if (!detail || detail.ownerPaid || detail.members.length !== members.size || detail.members.some(key => !members.has(key))
        || fundedCents == null || !['calculated', 'estimated'].includes(item.trust)
        || spend.status !== 'known' || overlay.applied !== true || overlay.retainedRefresh
        || stock?.status !== 'ready' || stock.freshness !== 'current' || stock.pendingState !== 'clear'
        || stock.checkedAsOf !== day || !savingsDate(day) || !Array.isArray(packet.transactions)
        || packet.transactionCoverage !== 'complete' || packet.pendingCoverage !== 'complete'
        || packet.savingsFetchCoverage?.complete !== true || packet.savingsFetchCoverage.endDate !== day
        || !Array.isArray(packet.savingsMovementUnconfirmed) || packet.savingsMovementUnconfirmed.some(flag =>
          !flag?.accountId || stock.accountIds.includes(flag.accountId))) return null;
    const from = scope.map(link => link.effectiveFrom).sort()[0];
    if (!savingsDate(from) || from > day || !savingsDate(packet.savingsFetchCoverage.startDate)
        || packet.savingsFetchCoverage.startDate > from) return null;

    // Bind every need in the pour through the last member. The target's own
    // current need legitimately falls with its spending; bind its original cost.
    const ordered = [...(funding.backing?.items || []), ...(funding.unresolved || [])]
      .filter(part => part.paymentStatus !== 'paid' && (!part.date || part.date >= current.start))
      .sort((a, b) => (a.date || '\uffff').localeCompare(b.date || '\uffff'));
    const last = ordered.findLastIndex(part => members.has(part.key));
    const prefix = ordered.slice(0, last + 1);
    if (prefix.filter(part => members.has(part.key)).length !== members.size) return null;
    const cardReserves = stackCardReserveEvidence.get(stack);
    const neutralRefs = new Set();
    const basis = prefix.map(part => {
      const own = members.has(part.key), cost = part.commitmentCost;
      let need = savingsCents(own ? cost?.originalCost?.amount : part.needed);
      const reserve = !own && cardReserves?.get(part.key);
      // An earlier item's fully reserved card activity never released priority
      // cash. Preserve the historical activity check for every other row.
      const original = savingsCents(cost?.originalCost?.amount);
      if (reserve?.cents > 0 && reserve.cents === Math.min(reserve.net, original) && need != null
          && need + reserve.cents === original) {
        need += reserve.cents;
        for (const ref of reserve.evidence) neutralRefs.add(ref);
      }
      return [part.key, part.date, need, part.trust, cost?.ownerConfirmation || null];
    });
    if (basis.some(part => part[2] == null)) return null;
    // A charge against an earlier goal can free up cash for this item, then a
    // refund can restore the old need before the next refresh. Retain the
    // dated activity as well as the two endpoint needs.
    const priorKeys = new Set(prefix.filter(part => !members.has(part.key)).map(part => part.key));
    const links = row.savingsLinks || savingsLinkPublication(data.plan, day, packet);
    if (links?.status !== 'available') return null;
    const tagLinks = savingsTaggedTalliesFor(data.plan, day, packet)?.tagged?.links || [];
    const priorLinks = [...links.links, ...tagLinks].filter(link => priorKeys.has(link.occurrenceKey));
    if (priorLinks.some(link => link.history !== 'complete')) return null;
    const priorRefs = new Set(priorLinks.map(link => link.ref));
    const priorityActivity = links.evidence.filter(event => !neutralRefs.has(event.transactionRef)
      && event.linkRefs.some(ref => priorRefs.has(ref)))
      .map(event => {
        const tx = packet.transactions.find(candidate => candidate.id === event.transactionRef);
        return [event.date, event.linkRefs.filter(ref => priorRefs.has(ref)).sort().join(','), savingsCents(tx?.amount, true), event.state];
      }).sort();
    const accounts = data.plan.savingsPoolObservation?.accounts || [];
    const balances = stock.accountIds.map(id => ({ id, cents: savingsCents(accounts.find(a => a.accountId === id)?.value) }))
      .sort((a, b) => a.id.localeCompare(b.id));
    if (balances.some(a => a.cents == null)) return null;
    const reserveRows = packet.transactions.filter(tx => tx?.accountRole === 'household-reserve'
      || stock.accountIds.includes(householdCashLocationId(tx)));
    const tagged = new Set((spend.recon || []).map(tx => tx.id));
    const movements = [];
    const seen = new Set();
    for (const tx of reserveRows) {
      const cents = savingsCents(tx.amount, true), account = householdCashLocationId(tx);
      if (!savingsDate(tx.date) || !stock.accountIds.includes(account) || tx.accountRole !== 'household-reserve'
          || cents == null || !tx.id || seen.has(tx.id)) return null;
      seen.add(tx.id);
      if (tx.date < from || cents === 0) continue;
      // OD-089: a sorted pending item charge is not in the posted balance and is
      // never an opening; any other pending Savings row still stops the proof.
      const pendingItem = tx.pending === true && tx.savingsPostingEvidence === 'pending' && cents > 0
        && savingsSortedPendingCharge(tx, data.plan, packet);
      if (tx.date > day || !(pendingItem || tx.savingsPostingEvidence === 'posted' && tx.pending === false)
          || tx.currency?.toUpperCase() !== 'CAD' || tx.coverageCurrencyConflict || tx.pendingPostedAmbiguous
          || tx.pendingPostedDuplicate || tx.isGroup || tx.parentId) return null;
      // A posted payment explicitly naming its destination establishes where
      // that later withdrawal went. It need not allocate money to this purchase.
      const payment = cents > 0 ? payingSidePayment(tx) : null;
      const namedCardPayment = payment?.trust === 'calculated' && payment.cardId === tx.cardPaymentNoteDestination
        && tx.cardPaymentNoteByAmount === false;
      movements.push({ date: tx.date, account, cents, tagged: tagged.has(tx.id), namedCardPayment, ...(pendingItem ? { pending: true } : {}) });
    }
    const anchorEligible = spend.amount === 0 && !spend.recon?.length && movements.every(tx => tx.cents < 0);
    return { asOf: day, trust: item.trust, fundedCents, anchorEligible, basis, balances, movements, priorityActivity };
  };

  savingsLinkTarget.openingFunding = function (opening, now, firstPurchase) {
    if (!opening?.anchorEligible || !now || opening.asOf >= now.asOf || opening.balances.length !== now.balances.length
        || JSON.stringify(opening.basis) !== JSON.stringify(now.basis)) return null;
    if (firstPurchase === null) {
      return now.anchorEligible && now.fundedCents === opening.fundedCents
        && JSON.stringify(opening.balances) === JSON.stringify(now.balances)
        && JSON.stringify(opening.movements) === JSON.stringify(now.movements)
        && JSON.stringify(opening.priorityActivity) === JSON.stringify(now.priorityActivity) ? opening.fundedCents : null;
    }
    if (!savingsDate(firstPurchase) || opening.asOf >= firstPurchase || firstPurchase > now.asOf) return null;
    const priorActivity = now.priorityActivity.filter(([date]) => date <= firstPurchase);
    if (JSON.stringify(priorActivity) !== JSON.stringify(opening.priorityActivity)) return null;
    // A provider date has no time of day. A contribution, or a withdrawal
    // without an item allocation, cannot establish the pre-purchase share.
    const since = now.movements.filter(tx => tx.date > opening.asOf);
    if (now.movements.some(tx => tx.date <= opening.asOf && tx.cents > 0)
        || since.some(tx => tx.date < firstPurchase || tx.date === firstPurchase && !tx.tagged
          || tx.cents > 0 && !tx.tagged && !tx.namedCardPayment)) return null;
    for (const account of opening.balances) {
      // A pending charge is not yet in the posted balance, so it nets nothing here.
      const net = since.filter(tx => tx.account === account.id && !tx.pending).reduce((sum, tx) => sum + tx.cents, 0);
      if (!Number.isSafeInteger(net) || account.cents - net !== now.balances.find(a => a.id === account.id)?.cents) return null;
    }
    return opening.fundedCents;
  };

  const savingsTaggedTallyCache = new WeakMap();
  function savingsTaggedTalliesFor(plan, asOf, packet, publication) {
    if (!packet?.savingsLinks || !plan || !savingsDate(asOf)) return null;
    let plans = savingsTaggedTallyCache.get(packet);
    if (!plans) { plans = new WeakMap(); savingsTaggedTallyCache.set(packet, plans); }
    let dates = plans.get(plan);
    if (!dates) { dates = new Map(); plans.set(plan, dates); }
    if (!dates.has(asOf)) {
      const tagged = savingsTaggedEvidence(plan, asOf, packet, publication);
      const txById = new Map((packet.transactions || []).map(tx => [tx?.id, tx]));
      dates.set(asOf, { tagged, tallies: savingsTaggedTallies(tagged, txById, plan, asOf, packet) });
    }
    return dates.get(asOf);
  }
  function savingsTaggedTallies(tagged, txById, plan, asOf, packet) {
    const byRef = new Map((tagged?.evidence || []).map(row => [row.transactionRef, row]));
    const uncertain = [];
    if (tagged?.links.some(link => link.status === 'linked' && link.history === 'complete')) {
      for (const tx of txById.values()) {
        if (!tx || !['household-cash', 'household-reserve', 'household-external', 'revolving-credit'].includes(tx.accountRole)
            || tx.isGroup === true || tx.representedBill === true || tx.cardMinimumOwned === true
            || tx.pending === true && tx.pendingPostedDuplicate === true && tx.pendingPostedAmbiguous !== true
            || isInternalTransferIdentity(tx) || isTdCardPaymentCredit(tx) || isTdRewardsRedemptionCredit(tx)
            || payingSidePayment(tx)?.cardId || provenInternalMovementForTx(tx, { currentPeriodActuals: packet })) continue;
        const evidence = byRef.get(tx.id);
        const taggedOwner = evidence && evidence.state !== 'unresolved' ? evidence.occurrenceKey : null;
        // The Savings tag is the trigger (Dale, #1877 lane S3): a row tagged to a pot counts toward its Spent whether or not
        // its ledger status is reviewed, and a row no pot tag owns neither counts nor withholds, reviewed or not. A tagged
        // row that is pending-ambiguous or whose pending twin is unproven still withholds.
        if (taggedOwner && (tx.pendingPostedAmbiguous === true || savingsPendingTwinUnproven(tx, packet))) {
          uncertain.push({ date: tx.date, taggedOwner });
        }
      }
    }
    const tallies = new Map();
    const withheld = { ...ledgerFact(null), withheld: true };
    for (const link of tagged?.links || []) {
      const key = link.occurrenceKey;
      if (!key) continue;
      // An unlinked refund is visible as unresolved evidence, not an
      // unknown purchase: it cannot change or blank the existing tally.
      const rows = tagged.evidence.filter(row => row.reason !== 'refund-unlinked'
        && row.linkRefs.includes(link.ref) && (row.date <= link.effectiveThrough
          || row.refundPurchaseDate && row.refundPurchaseDate >= link.effectiveFrom && row.refundPurchaseDate <= link.effectiveThrough));
      if (link.status !== 'linked' || link.history !== 'complete') {
        const coverageIncomplete = link.status === 'linked' && rows.every(row => row.reason === 'tag-coverage-incomplete');
        const fromPay = savingsFromPayTally(link, txById, packet);
        tallies.set(key, { ...withheld, ...(coverageIncomplete ? { coverageIncomplete } : {}),
          ...(fromPay ? { fromPay: { cents: null, recon: [] } } : {}) });
        continue;
      }
      const couldBelong = row => (!row.taggedOwner || row.taggedOwner === key)
        && (!savingsDate(row.date) || row.date >= link.effectiveFrom && row.date <= link.effectiveThrough
          || row.refundPurchaseDate && row.refundPurchaseDate >= link.effectiveFrom && row.refundPurchaseDate <= link.effectiveThrough);
      const fromPay = savingsFromPayTally(link, txById, packet);
      const withheldHere = fromPay ? { ...withheld, fromPay } : withheld;
      if (uncertain.some(couldBelong)) { tallies.set(key, withheldHere); continue; }
      let charges = 0, refunds = 0, pendingCharges = 0, pendingRefunds = 0;
      const recon = [];
      for (const row of rows) {
        if (row.state === 'unresolved') break;
        const tx = txById.get(row.transactionRef);
        const cents = row.refundCents ? -row.refundCents : savingsCents(tx?.amount, true);
        if (cents == null) break;
        const pending = row.state === 'pending';
        if (cents > 0) { charges += cents; if (pending) pendingCharges += cents; }
        else if (pending) pendingRefunds -= cents;
        else refunds -= cents;
        recon.push({ id: row.transactionRef, date: row.date, amount: cents / 100, pending,
          ...reconTxFrom(tx, null, { displayIdentityOnly: true }) });
      }
      const known = recon.length === rows.length && refunds <= charges
        && (charges !== refunds || packet.savingsLinks.asOf === asOf)
        && [charges, refunds, pendingCharges, pendingRefunds].every(Number.isSafeInteger);
      tallies.set(key, known ? { ...ledgerFact(charges - refunds, 'calculated'),
        pendingCents: pendingCharges, pendingRefundCents: pendingRefunds, recon, ...(fromPay ? { fromPay } : {}) } : withheldHere);
    }
    return tallies;
  }
  function savingsUnresolvedGroupTag(tagged, key) {
    return key?.startsWith('group:') && tagged?.links.some(link => link.goalKey === key && !link.occurrenceKey);
  }

  // Descriptive metadata belongs to its existing goal row. Keep the governed
  // Forecast packet roots unchanged, including with the foundation enabled.
  // A4a: an unresolved link that names no goal row is attached to every row,
  // so it stays visible instead of attaching nowhere.
  function savingsLinkRow(row, links) {
    return links?.links.some(link => link.goalKey === row.key || link.goalKey == null
      || link.occurrenceKey && row.members?.includes(link.occurrenceKey))
      ? { ...row, savingsLinks: links } : row;
  }
  // A4a (#820): Forecast.savingsItemLedger is the sole authority for an
  // item's signed spending and remaining need, in integer cents. Effects are
  // inactive: settlementRowRelief adapts to the entry core with identical
  // results, and no published figure reads the plan-level ledger yet (A4b).
  // L planned, S charges, R refunds, N = S - R, C owner status/amount,
  // X evidenced overlap, P paid, U unpaid, A share; Still to fund = U - A.
  const ledgerFact = (cents, trust) => cents == null ? { cents: null, trust: 'unknown' } : { cents, trust };
  const ledgerInt = value => Number.isSafeInteger(value);
  function savingsLedgerEntry(input = {}) {
    const reasons = [];
    const planned = ledgerInt(input.plannedCents) && input.plannedCents >= 0 ? input.plannedCents : null;
    if (planned == null) reasons.push('planned-unknown');
    const tx = input.transactions == null ? null : input.transactions;
    let charges = null, refunds = null, net = null;
    if (tx && tx.status === 'known' && ledgerInt(tx.chargeCents) && ledgerInt(tx.refundCents)
        && tx.chargeCents >= 0 && tx.refundCents >= 0) {
      charges = tx.chargeCents; refunds = tx.refundCents; net = charges - refunds;
      // An unpaired reversal or refund cannot make a negative paid amount.
      if (net < 0) { net = null; reasons.push('refund-exceeds-charges'); }
    } else if (tx) reasons.push(tx.reason || 'transactions-unknown');
    const ownerIn = input.owner || { status: 'none' };
    const ownerStatus = ['none', 'partial', 'full'].includes(ownerIn.status) ? ownerIn.status : null;
    const ownerCents = ownerStatus && ownerStatus !== 'none' && ledgerInt(ownerIn.cents) && ownerIn.cents >= 0 ? ownerIn.cents : null;
    const confirmedOn = ownerStatus && ownerStatus !== 'none' && savingsDate(ownerIn.confirmedOn) ? ownerIn.confirmedOn : null;
    if (ownerStatus == null || ownerStatus === 'partial' && ownerCents == null) reasons.push('owner-unknown');
    const overlapIn = input.overlap || { status: 'none', cents: 0 };
    // P = N + C - X only when coverage and overlap are established.
    let paid = null, paidTrust = 'calculated';
    const txSource = tx != null, txActive = net != null && net !== 0 || charges > 0;
    if (ownerStatus === 'none' || ownerStatus === 'full' && ownerCents == null) {
      // A full confirmation with no owner amount contributes no number and no
      // overlap, so P = N, but only on qualified evidence: every row a posted,
      // unique, positive debit from the Savings account, none refunded
      // (2.6/2.7; blueprint #787 6620986508). Otherwise P stays Unknown.
      const qualified = ownerStatus === 'full' && tx?.savingsPostedDebits === true
        && charges > 0 && refunds === 0 && net === charges;
      paid = ownerStatus === 'none' ? txSource ? net : null : qualified ? net : null;
      if (ownerStatus === 'full' && ownerCents == null && !qualified) reasons.push('owner-amount-unstated');
    } else if (ownerCents != null) {
      if (!txSource || net === 0 && !txActive) { paid = ownerCents; paidTrust = 'verified'; }
      else if (net == null) paid = null;
      else if (overlapIn.status === 'known' && ledgerInt(overlapIn.cents) && overlapIn.cents >= 0
          && overlapIn.cents <= ownerCents && overlapIn.cents <= charges) paid = net + ownerCents - overlapIn.cents;
      else { paid = null; reasons.push('overlap-unknown'); }
    }
    if (paid != null && !ledgerInt(paid)) paid = null;
    // Full confirmation closes the item; a partial one never does.
    const closed = ownerStatus === 'full';
    const unpaid = closed ? 0 : planned != null && paid != null ? Math.max(planned - paid, 0) : null;
    const overspend = planned != null && paid != null ? Math.max(paid - planned, 0) : null;
    const variance = closed && planned != null && paid != null ? planned - paid : null;
    const share = ledgerInt(input.shareCents) && input.shareCents >= 0 ? input.shareCents : null;
    const still = unpaid != null && share != null ? Math.max(unpaid - share, 0) : null;
    return { planned: ledgerFact(planned, 'estimated'), charges: ledgerFact(charges, 'verified'),
      refunds: ledgerFact(refunds, 'verified'), net: ledgerFact(net, 'calculated'),
      owner: { status: ownerStatus || 'unknown', cents: ownerCents, confirmedOn, dateRole: 'owner-confirmation' },
      overlap: overlapIn.status === 'known' && paid != null ? ledgerFact(overlapIn.cents, 'calculated') : ledgerFact(null),
      paid: ledgerFact(paid, paidTrust), unpaid: ledgerFact(unpaid, closed ? 'verified' : 'estimated'),
      overspend: ledgerFact(overspend, 'calculated'), variance: ledgerFact(variance, 'calculated'),
      share: ledgerFact(share, 'calculated'), stillToFund: ledgerFact(still, 'estimated'), closed, reasons };
  }
  // A tagged card charge is money the pot already owes the card, whichever item it is tagged to. Every known charge
  // leaves the pot before the first share (savingsAfterReserves), so the shares plus the charges never exceed the pot.
  // It is not a withdrawal from stock or a new payment. An unknown charge still stops the pour at its own item.
  function savingsAfterReserves(cash, reserves) {
    return reserves.reduce((left, cents) => ledgerInt(cents) && cents > 0 ? Math.max(0, left - cents) : left, cash);
  }
  function savingsPoolShare(unpaid, left, cardReserve) {
    if (!ledgerInt(unpaid) || unpaid < 0 || !ledgerInt(cardReserve) || cardReserve < 0) return null;
    const saved = Math.min(unpaid, left);
    return { saved, left: left - saved };
  }
  savingsLinkTarget.poolShare = savingsPoolShare;
  savingsLinkTarget.afterReserves = savingsAfterReserves;

  // Once a yearly bill has come, its next occurrence is no savings item until the first day of the month six months before it is due
  // (asked for by the owner, January 1, 2027; the six months are the lead's choice: one due in February opens on August 1).
  // The first one to be paid (a waived one before it does not count), or a bill without firstDue, is never held back. Forecast's funding rows ask here too.
  const yearlyNotYetOpen = savingsLinkTarget.yearlyNotYetOpen = function (bill, plan, date, day) {
    if (bill.savingsGoal === false || !savingsDate(date) || !savingsDate(bill.firstDue)
        || !firstEligibleYearlyCardPaidOccurrence(bill, plan, bill.firstDue, addDays(date, -1))) return false;
    return day < new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 7, 1)).toISOString().slice(0, 10);
  };
  // The cash sequence never sees a past yearly occurrence. In the Savings roster its claim
  // is the unsatisfied part of that occurrence only, using the ledger's existing posted proof.
  const yearlyBillClaim = (plan, bill, occurrence, day, opts) => {
    const need = savingsCents(occurrence.need), packet = currentPeriodActualsPacket(opts);
    if (need == null) return null;
    const ties = (packet?.representedActuals || []).filter(row => row.id === bill.id && row.date === occurrence.date
      && row.pending !== true && row.transactionId && row.actual > 0 && savingsDate(row.postedOn) && row.postedOn <= day);
    if (ties.some(row => row.paidTie === true)) return 0;
    // The observer's provider-matched label names a settled invoice even where its actual price is below the plan.
    if (ties.length === 1 && ties[0].occurrenceLink === 'provider-matched' && !ties[0].transactionIds && !ties[0].morePieces) {
      const tie = ties[0], rows = (packet?.transactions || []).filter(tx => tx.id === tie.transactionId);
      const tx = rows[0];
      if (rows.length === 1 && tx.pending === false && tx.savingsPostingEvidence === 'posted' && tx.date === tie.postedOn
          && (tx.atlasAccountId || tx.account) === bill.payingAccount && savingsCents(tx.amount) === savingsCents(tie.actual)
          && packet.representedActuals.filter(row => row.transactionId === tx.id || row.transactionIds?.includes(tx.id)).length === 1) return 0;
    }
    const tally = savingsTaggedTalliesFor(plan, day, packet)?.tallies?.get(bill.id + '@' + occurrence.date);
    return tally && !tally.withheld ? Math.max(0, need - Math.max(0, tally.cents - (tally.pendingCents || 0))) : need;
  };
  savingsLinkTarget.yearlyCardSelection = function (bill, plan, day, opts) {
    const recent = bill.savingsGoal === false ? null : firstEligibleYearlyCardPaidOccurrence(bill, plan, addDays(day, -14), addDays(day, -1));
    return recent?.date && recent.date < day && yearlyBillClaim(plan, bill, recent, day, opts) !== 0 ? recent : null;
  };
  const yearlyBillItem = (bill, next) => {
    const confidence = Object.hasOwn(next, 'confidence') ? next.confidence : bill.confidence;
    return { key: bill.id + '@' + next.date, id: bill.id, label: bill.label, date: next.date, source: 'yearly-card-paid-bill',
      needed: savingsCents(next.need) == null ? null : next.need,
      trust: confidence === 'confirmed' ? 'calculated' : confidence === 'estimated' ? 'estimated' : 'unknown' };
  };
  // Presentation only: the shared backing/payments fed into the cash walk stay untouched.
  savingsLinkTarget.yearlyGraceRoster = function (plan, asOf, opts, funding, projected = false) {
    const day = financialDate(asOf);
    if (!funding || !savingsCombinedPolicy(plan?.savingsEarmarks?.allocationPolicy, day)) return funding;
    const disabled = new Set(opts?.disabled || []);
    let items = funding.backing?.items || [], rows = funding.rows || [];
    for (const bill of plan.bills || []) {
      if (!isYearlyCardPaidBill(bill,plan) || bill.savingsGoal === false || disabled.has(bill.id)
          || (plan.commitments || []).some(row => row.id === bill.id)) continue;
      const selected = savingsLinkTarget.yearlyCardSelection(bill,plan,day,opts);
      if (!selected?.date || selected.date >= day
          || items.some(row => row.id === bill.id && row.date === selected.date)) continue;
      const key = 'yearly-bill:' + bill.id, item = yearlyBillItem(bill,selected), used = savingsTaggedOnlyCost(plan,
        {id:bill.id,source:item.source,date:item.date,need:selected.need},item.key,day,opts);
      const claim = yearlyBillClaim(plan,bill,selected,day,opts);
      item.needed = claim == null ? null : claim / 100;
      item.finishDate = projected ? item.date : addDays(item.date, 14);
      if (used) item.commitmentCost = used;
      items = [...items.filter(row => !(row.source === item.source && row.id === bill.id)),item];
      rows = [...rows.filter(row => row.key !== key),{key,label:bill.label,members:[item.key],...(used ? { commitmentCost: used } : {})}];
    }
    return { ...funding, backing: { ...funding.backing, items }, rows };
  };
  // A yearly bill held back today (yearlyNotYetOpen) is in no roster of today: a card that starts on or after its opening day adds it.
  savingsLinkTarget.openedBy = function (plan, asOf, opts, funding, start) {
    const day = financialDate(asOf), items = funding?.backing?.items || [];
    if (!funding || !savingsCombinedPolicy(plan?.savingsEarmarks?.allocationPolicy, day)) return funding;
    const taken = new Set([...(opts?.disabled || []), ...[...items, ...(funding.unresolved || []), ...(plan.commitments || [])].map(row => row?.id)]);
    const opened = (plan.bills || []).flatMap(bill => {
      if (!isYearlyCardPaidBill(bill, plan) || taken.has(bill.id)) return [];
      const next = firstEligibleYearlyCardPaidOccurrence(bill, plan, day, yearlyCardPaidSearchEnd(bill, day));
      return next?.date && yearlyNotYetOpen(bill, plan, next.date, day) && !yearlyNotYetOpen(bill, plan, next.date, start)
        ? [yearlyBillItem(bill, next)] : [];
    });
    return !opened.length ? funding : { ...funding, backing: { ...funding.backing, items: [...items, ...opened] },
      rows: [...(funding.rows || []), ...opened.map(item => ({ key: 'yearly-bill:' + item.id, label: item.label, members: [item.key] }))] };
  };

  // Savings of a later pay period (owner, amendment 3.31), part one: which goals stand on that period's card. Today's own items and
  // rows, plus the goals whose savingsFrom that period has reached, read by the ordinary backing with only that start day lifted.
  // A yearly bill paid by then is followed by the plan's own next occurrence, chosen as the card chooses it on that day.
  savingsLinkTarget.rosterAhead = function (plan, asOf, opts, funding, start, cache) {
    const raw = savingsProjectedPlans.get(plan);
    const opening = !raw ? [] : raw.commitments.filter(c => c?.sinkingFund === true && savingsDate(c.savingsFrom)
      && c.savingsFrom <= start && !plan.commitments.includes(c));
    const opensOn = new Map(opening.map(c => [c.id, c.savingsFrom]));
    if (!funding) return { funding, plan, opensOn };
    let own = plan, items = funding.backing?.items || [], unresolved = funding.unresolved || [], rows = funding.rows || [];
    if (opening.length) {
      const key = opening.length; // ordered by nothing but their start day, so the count names the set
      if (!cache.has(key)) {
        const open = { ...raw, commitments: raw.commitments.map(c => {
          if (!opening.includes(c)) return c;
          const { savingsFrom, ...rest } = c;
          return rest;
        }) };
        cache.set(key, { plan: open, derived: savingsPolicyBacking(open, financialDate(asOf), opts) });
      }
      const { plan: open, derived } = cache.get(key);
      own = open; items = derived.items; unresolved = derived.unresolved || []; rows = derived.rows || [];
    }
    const card = savingsLinkTarget.yearlyGraceRoster(own, asOf, opts, { ...funding, backing: { ...funding.backing, items }, unresolved, rows }, true);
    const opened = savingsLinkTarget.openedBy(own, asOf, opts, card, start);
    items = opened.backing.items; rows = opened.rows;
    const later = [];
    for (const item of items) {
      if (item?.source !== 'yearly-card-paid-bill' || !savingsDate(item.date) || (item.finishDate || item.date) >= start) continue;
      const bill = (own.bills || []).find(row => row?.id === item.id);
      for (let paid = item.date; bill && paid < start;) {
        const from = addDays(paid, 1), next = firstEligibleYearlyCardPaidOccurrence(bill, own, from, yearlyCardPaidSearchEnd(bill, from));
        if (!next?.date || yearlyNotYetOpen(bill, own, next.date, start)) break;
        later.push({ ...yearlyBillItem(bill, next), follows: item.key });
        paid = next.date;
      }
    }
    if (later.length) {
      items = [...items, ...later];
      rows = rows.map(row => {
        const more = later.filter(item => row?.members?.includes(item.follows)).map(item => item.key);
        return more.length ? { ...row, members: [...row.members, ...more] } : row;
      });
    }
    return { plan: own, opensOn, funding: { ...funding, backing: { ...funding.backing, items }, unresolved, rows } };
  };

  // Part two: the money. `funds` cents today, walked to the first day of the period (`until`), in date order:
  //   surplus  each period's own Surplus, on the first day after it. A short period adds to the shortage, a later Surplus pays that down
  //            first, and only the rest is saved. A shortage never lowers Savings.
  //   bonus    saved whole on its own date, and taken out of its period's Surplus (`counted`) so that it counts once.
  //   goals    one whose last day is before `until` is paid: its reserve and its nearest-first share of what is there that day leave.
  //            What it costs beyond that is a shortage like a short period's (#2926): later Surpluses pay it before anything is saved.
  // Null when a Surplus, a bonus or the need of a goal on the way is not known: never a zero.
  savingsLinkTarget.projectAhead = function ({ funds, goals, periods, until, today }) {
    if (!ledgerInt(funds) || funds < 0 || !Array.isArray(periods) || !periods.length) return null;
    const moves = [];
    for (const period of periods) {
      let surplus = period.surplus;
      for (const bonus of period.bonuses) {
        if (!ledgerInt(bonus.counted) || !ledgerInt(bonus.saved)) return null;
        surplus = ledgerInt(surplus) ? surplus - bonus.counted : null;
        if (bonus.saved > 0) moves.push({ day: bonus.date < today ? today : bonus.date, cents: bonus.saved });
      }
      if (!ledgerInt(surplus)) return null;
      moves.push({ day: period.after, surplus });
    }
    const open = goals.slice().sort((a, b) => (a.date || '\uffff').localeCompare(b.date || '\uffff'));
    for (const goal of open) if (goal.lastDay && goal.lastDay < until) moves.push({ day: goal.lastDay < today ? today : goal.lastDay, goal });
    // Money that arrives on a goal's last day is there for it.
    moves.sort((a, b) => a.day.localeCompare(b.day) || (a.goal ? 1 : 0) - (b.goal ? 1 : 0));
    let left = funds, short = 0;
    for (const { day, cents, surplus, goal } of moves) {
      if (!goal) {
        const saved = surplus === undefined ? cents : Math.max(0, surplus - short);
        if (surplus !== undefined) short = Math.max(0, short - surplus);
        left += saved;
        continue;
      }
      if (goal.opensOn && goal.opensOn > day) { open.splice(open.indexOf(goal), 1); continue; }
      const reserves = open.map(row => row.reserve);
      if (!reserves.every(ledgerInt)) return null;
      let pour = savingsAfterReserves(left, reserves), share = null;
      for (const row of open) {
        if (row.opensOn && row.opensOn > day) continue;
        share = ledgerInt(row.need) ? savingsPoolShare(row.need, pour, 0) : null;
        if (!share) return null;
        if (row === goal) break;
        pour = share.left;
      }
      const out = Math.min(left, share.saved + goal.reserve);
      left -= out;
      short += goal.need + goal.reserve - out;
      open.splice(open.indexOf(goal), 1);
    }
    return { left };
  };

  // F = B - E, then need-date allocation. B is dated observed cash and is
  // never reduced by historic N; each liability ref is deducted once.
  // B + deficit = E + sum(A) + unallocated. Unknown dates or needs stop the
  // walk: no zero and no invented priority.
  function savingsLedgerPool(input = {}) {
    const needs = Array.isArray(input.needs) ? input.needs : [];
    const poolUnknown = reason => ({ status: 'unavailable', reason, cash: ledgerFact(null), liability: ledgerFact(null),
      funds: ledgerFact(null), deficit: ledgerFact(null), unallocated: ledgerFact(null),
      shares: needs.map(need => ({ key: need?.key ?? null, cents: null })) });
    const cash = input.cashCents;
    if (!ledgerInt(cash)) return poolUnknown('cash-unknown');
    // Missing or malformed liability evidence is never zero liabilities:
    // independently known cash stays visible; allocation is withheld.
    const liabilityUnknown = () => ({ ...poolUnknown('liability-unknown'), cash: ledgerFact(cash, 'verified') });
    if (!Array.isArray(input.liabilities) || !Array.isArray(input.needs)) return liabilityUnknown();
    const refs = new Set();
    let liability = 0;
    for (const row of input.liabilities) {
      if (!row || typeof row.ref !== 'string' || !row.ref || refs.has(row.ref)
          || !ledgerInt(row.cents) || row.cents < 0 || !ledgerInt(liability + row.cents)) return liabilityUnknown();
      refs.add(row.ref); liability += row.cents;
    }
    const funds = cash - liability;
    if (!ledgerInt(funds)) return liabilityUnknown();
    const order = needs.map((need, i) => ({ need, i }));
    const dated = order.every(({ need }) => need && savingsDate(need.needDate) && typeof need.key === 'string');
    const shares = needs.map(need => ({ key: need?.key ?? null, cents: null }));
    const reserveOf = need => need && Object.hasOwn(need, 'cardReserveCents') ? need.cardReserveCents : 0;
    let left = savingsAfterReserves(Math.max(funds, 0), needs.map(reserveOf)), known = dated;
    // A caller's integer rank (its own funding order) breaks a same-date tie
    // before the key; without one the order is unchanged.
    const rankOf = need => ledgerInt(need.rank) ? need.rank : Number.MAX_SAFE_INTEGER;
    if (dated) order.sort((a, b) => a.need.needDate < b.need.needDate ? -1 : a.need.needDate > b.need.needDate ? 1
      : rankOf(a.need) - rankOf(b.need) || (a.need.key < b.need.key ? -1 : a.need.key > b.need.key ? 1 : a.i - b.i));
    for (const { need, i } of dated ? order : []) {
      const share = savingsPoolShare(need.unpaidCents, left, reserveOf(need));
      if (!share) { known = false; break; }
      shares[i].cents = share.saved; left = share.left;
    }
    return { status: known ? 'ready' : 'partial', reason: known ? null : dated ? 'need-unknown' : 'need-date-unknown',
      cash: ledgerFact(cash, 'verified'), liability: ledgerFact(liability, 'calculated'),
      funds: ledgerFact(funds, 'calculated'), deficit: ledgerFact(Math.max(-funds, 0), 'calculated'),
      unallocated: ledgerFact(known ? left : null, 'calculated'), shares };
  }
  // Plan-level ledger over the re-validated link publication. Inactive in
  // A4a: no published figure reads it. Missing coverage, pending or
  // unresolved evidence, or two uncombined sources make that item Unknown;
  // independent facts (the pool, other items) stay visible.
  // OD-089: a sorted pending charge counts as paid. The one case it cannot is a
  // pending row that shares its date, account, amount and bank description with
  // a posted row the observer did not pair with it: it may be that row's
  // authorization or a second purchase, and nothing here proves which. That
  // holds only the item it is sorted to, never the pour. A pending row the
  // observer proved replaced is not evidence at all, so it never reaches here.
  // A pending debit the ledger sorted to a savings item (posted or pending item
  // evidence, never unresolved), not a replaced or mismatch-flagged row. It
  // counts as paid on its item and as money leaving the pot, once.
  function savingsSortedPendingCharge(tx, plan, packet) {
    if (!tx || tx.pending !== true || !(savingsCents(tx.amount, true) > 0)
        || tx.pendingPostedAmbiguous || tx.pendingPostedDuplicate || tx.isGroup || tx.parentId) return false;
    const member = savingsItemMember(tx, plan, { packet }, true);
    return !!member && member.direction === 'charge';
  }
  // OD-094 item 3 / #2209: a pending credit into a pool only adds to a balance the posted stock excludes, so it never
  // overstates that stock. It holds no backing only when a posted Bills-side debit, paired on account identity, proves it
  // (provenPendingSavingsMoves, the one authority; Grok Bot 2026-12-06). Any other pending row still holds it.
  function savingsPendingMoveIn(tx, transactions) {
    return !!tx && tx.pending === true && Number.isFinite(tx.amount) && tx.amount < 0
      && !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate && !tx.isGroup && tx.parentId == null
      && provenPendingSavingsMoves(transactions).has(String(tx.id));
  }
  // The Savings-account money a sorted pending item charge has already taken
  // out of the pot but the posted balance does not show yet. The Stack pour
  // subtracts it from the observed balance, so the charge reduces the item's
  // need and the pot together: once, never twice and never only the need.
  // FL-S3b: what cardReserves last found paid from Savings after the reading and received by no tagged purchase (cents; null = unknown). It has left
  // the pot like a sorted pending charge, so the Stack pour takes it off the pot once, at the front. Written by the Stack read of cardReserves.
  const savingsUnplacedOutflow = new WeakMap();
  savingsLinkTarget.pendingItemOutflowCents = function (plan, opts) {
    const packet = currentPeriodActualsPacket(opts);
    if (!packet || !Array.isArray(packet.transactions)) return 0;
    const unplaced = savingsUnplacedOutflow.get(packet);
    if (unplaced === null) return null;
    let total = unplaced || 0;
    for (const tx of packet.transactions) {
      const account = String(tx?.atlasAccountId || tx?.accountId || tx?.account || '');
      if (!['savings', 'savings-dont-touch'].includes(account) || !savingsSortedPendingCharge(tx, plan, packet)) continue;
      total += savingsCents(tx.amount, true);
    }
    return Number.isSafeInteger(total) ? total : null;
  };
  function savingsPendingTwinUnproven(tx, packet) {
    if (!tx || tx.pending !== true) return false;
    const account = row => String(row?.atlasAccountId || row?.accountId || row?.account || '');
    const merchant = row => typeof row?.originalMerchant === 'string' ? row.originalMerchant.trim() : '';
    const cents = savingsCents(tx.amount, true);
    return !!merchant(tx) && (packet?.transactions || []).some(other => other && other !== tx && other.pending !== true
      && other.date === tx.date && account(other) === account(tx) && savingsCents(other.amount, true) === cents
      && merchant(other) === merchant(tx));
  }
  function savingsItemLedger(plan, asOf, opts = {}) {
    plan = savingsPlanAt(plan, asOf, opts);
    const packet = currentPeriodActualsPacket(opts);
    const links = savingsLinkPublication(plan, asOf, packet);
    const result = { source: 'Forecast.savingsItemLedger', mode: 'inactive', asOf,
      status: links?.status === 'available' ? 'available' : 'unavailable',
      reason: !links ? 'no-savings-links' : links.status !== 'available' ? 'link-publication-unavailable' : null,
      items: [], unresolved: links?.unresolved || { links: [], evidence: [], total: 0 }, pool: null };
    const confirmations = Array.isArray(opts.confirmations) ? opts.confirmations : [];
    const relief = savingsDate(asOf) ? settlementReliefIndex(opts.settlementEvidence, asOf) : null;
    const keys = result.status !== 'available' ? []
      : [...new Set(links.links.filter(link => link.status === 'linked').map(link => link.occurrenceKey))];
    const txById = new Map((packet?.transactions || []).map(tx => [tx?.id, tx]));
    const tallies = savingsTaggedTalliesFor(plan, asOf, packet, links)?.tallies;
    for (const key of keys) {
      const at = key.lastIndexOf('@'), id = key.slice(0, at), date = key.slice(at + 1);
      const own = links.links.filter(link => link.occurrenceKey === key);
      const ownRefs = new Set(own.map(link => link.ref));
      const commitments = (plan.commitments || []).filter(c => c && c.id === id);
      let plannedCents = null;
      if (commitments.length === 1) {
        const input = commitments[0];
        plannedCents = typeof input.amount === 'number'
          && !scheduledInputState(input, 'commitment').amountUnknown ? savingsCents(input.amount) : null;
      }
      else if (!commitments.length) {
        const events = expandEvents(plan, date, date, {}).filter(event => event.id === id && ['bill', 'reserve'].includes(event.kind));
        plannedCents = events.length === 1 ? savingsCents(-events[0].amount) : null;
      }
      // Resolved rows belong only to their resolved occurrence; an unresolved
      // row touching any of this item's links makes it Unknown.
      // OD-062: a goal of the plan counts only purchases that carry its own tag. One known by its category alone is ordinary
      // spending in the Budget, so it never lowers what the goal still needs. Yearly bills and reserves keep their category links.
      const ownTags = commitments.length ? new Set(own.filter(link => link.type === 'tag').map(link => link.ref)) : null;
      const rows = links.evidence.filter(item => item.reason !== 'refund-unlinked'
        && (!ownTags || item.linkRefs.some(ref => ownTags.has(ref)))
        && (item.state === 'unresolved' ? item.linkRefs.some(ref => ownRefs.has(ref)) : item.occurrenceKey === key));
      let transactions;
      if (own.some(link => link.history !== 'complete')) transactions = { status: 'unknown', reason: 'history-incomplete' };
      else if (rows.some(item => item.state === 'unresolved')) transactions = { status: 'unknown', reason: 'unresolved-evidence' };
      else if (rows.some(item => item.state === 'pending' && savingsPendingTwinUnproven(txById.get(item.transactionRef), packet))) {
        transactions = { status: 'unknown', reason: 'pending-twin-unresolved' };
      } else {
        // OD-089: a ledger-sorted pending charge counts as paid, as a posted one
        // does; it is never a hold. A pending refund has not settled, so it is
        // never credited. An unsorted or mismatch-flagged pending row never
        // reaches these rows (the observer leaves it unresolved above).
        let chargeCents = 0, refundCents = 0;
        for (const item of rows) {
          const cents = item.refundCents ? -item.refundCents : savingsCents(txById.get(item.transactionRef)?.amount, true);
          if (cents > 0) chargeCents += cents;
          else if (item.state !== 'pending') refundCents -= cents;
        }
        // Qualified for an owner-confirmed P = N: every row posted and
        // resolving to exactly one positive transaction on this item's own
        // Savings account: the accountId of the one savingsEarmarks pool whose
        // goalRefs name this commitment. Any other account (chequing, a held
        // reserve, no or several pools) never qualifies.
        const pools = (plan.savingsEarmarks?.pools || []).filter(pool => Array.isArray(pool?.goalRefs)
          && pool.goalRefs.some(ref => ref?.kind === 'commitment' && ref.id === id));
        const poolAccount = pools.length === 1 && typeof pools[0].accountId === 'string' && pools[0].accountId ? pools[0].accountId : null;
        const txAccount = tx => String(tx?.atlasAccountId || tx?.accountId || tx?.account || '').trim();
        const savingsPostedDebits = poolAccount != null && rows.length > 0 && rows.every(item => item.state === 'posted'
          && (packet?.transactions || []).filter(tx => tx?.id === item.transactionRef).length === 1
          && txById.get(item.transactionRef)?.accountRole === 'household-reserve'
          && txAccount(txById.get(item.transactionRef)) === poolAccount
          && savingsCents(txById.get(item.transactionRef)?.amount, true) > 0);
        transactions = { status: 'known', chargeCents, refundCents, ...(savingsPostedDebits ? { savingsPostedDebits } : {}) };
      }
      // ATLAS-080 linked-paid evidence is a second transaction source; it is
      // combined only where it is the sole source. No blind sum or max.
      // A coverage, pending or unresolved hold is never lifted by it.
      const settled = relief?.get(id);
      if (settled && transactions.status !== 'known') transactions = { ...transactions };
      else if (settled && rows.length) transactions = { status: 'unknown', reason: 'sources-overlap-unknown' };
      else if (settled) transactions = settled.uncertain ? { status: 'unknown', reason: 'settlement-uncertain' }
        : { status: 'known', chargeCents: settled.linkedPaidCents, refundCents: 0 };
      const confirmation = confirmations.filter(row => row?.occurrenceKey === key);
      const settledOn = commitments.length === 1 && commitmentSettledBy(commitments[0], asOf) ? commitmentSettledOn(commitments[0]) : null;
      let owner = { status: 'none' }, overlap = { status: 'none', cents: 0 };
      if (confirmation.length > 1) owner = { status: 'unknown' };
      else if (confirmation.length === 1) {
        const c = confirmation[0];
        // A confirmation applies only once it is validly dated by asOf.
        const effective = ['partial', 'full'].includes(c.status) && savingsDate(c.confirmedOn) && c.confirmedOn <= asOf;
        owner = settledOn ? { status: 'full', cents: effective ? c.cents : null, confirmedOn: settledOn }
          : effective ? { status: c.status, cents: c.cents, confirmedOn: c.confirmedOn } : { status: 'unknown' };
        if (Array.isArray(c.overlapRefs)) {
          const refs = new Set(c.overlapRefs), matched = rows.filter(item => refs.has(item.transactionRef) && item.state === 'posted');
          overlap = matched.length === refs.size && refs.size === c.overlapRefs.length
            ? { status: 'known', cents: matched.reduce((sum, item) => sum + Math.max(savingsCents(txById.get(item.transactionRef)?.amount, true), 0), 0) }
            : { status: 'unknown' };
        } else overlap = { status: 'unknown' };
      } else if (settledOn) owner = { status: 'full', cents: null, confirmedOn: settledOn };
      else {
        // A5: the plan's own partial confirmation. No overlap is evidenced,
        // so any transaction cents beside it make P Unknown (never a sum).
        const ownerPaid = commitments.length === 1 ? commitmentOwnerPaid(commitments[0], asOf) : null;
        if (ownerPaid) owner = { status: 'partial', cents: ownerPaid.cents, confirmedOn: ownerPaid.confirmedOn };
      }
      result.items.push({ occurrenceKey: key, goalKey: own[0].goalKey, needDate: date,
        evidence: rows.map(item => ({ transactionRef: item.transactionRef, direction: item.direction, state: item.state })),
        ...savingsLedgerEntry({ plannedCents, transactions, owner, overlap }),
        spent: tallies?.get(key) || ledgerFact(null) });
    }
    if (opts.pool) {
      result.pool = savingsLedgerPool({ cashCents: opts.pool.cashCents, liabilities: opts.pool.liabilities,
        needs: result.items.map(item => ({ key: item.occurrenceKey, needDate: item.needDate, unpaidCents: item.unpaid.cents })) });
      result.items = result.items.map((item, i) => {
        const share = result.pool.shares[i].cents;
        return { ...item, share: ledgerFact(share, 'calculated'),
          stillToFund: ledgerFact(item.unpaid.cents != null && share != null ? Math.max(item.unpaid.cents - share, 0) : null, 'estimated') };
      });
    }
    return result;
  }
  savingsItemLedger.entry = savingsLedgerEntry;
  savingsItemLedger.pool = savingsLedgerPool;
  // A4b: effects are routed for native commitment items, the rows whose
  // need, cost and cash event read the relief adapter. A key naming a bill,
  // a budget row or a duplicated commitment gets no effect (no membership
  // and no relief), so its spending stays where it was: never half-routed.
  function savingsLedgerCommitmentId(plan, occurrenceKey) {
    if (typeof occurrenceKey !== 'string') return null;
    const id = occurrenceKey.slice(0, occurrenceKey.lastIndexOf('@'));
    const rows = (plan?.commitments || []).filter(c => c && c.id === id);
    return id && rows.length === 1 && commitmentCashDate(rows[0]) === occurrenceKey.slice(id.length + 1)
      && !(plan.bills || []).some(b => b && b.id === id)
      && !(plan.budget?.categories || []).some(c => c && c.id === id) ? id : null;
  }
  // #1798: a native yearly bill or reserve already publishes its own tag tally, but unlike a commitment it has no item-ledger
  // relief adapter. Route only the spending side of a posted, exactly tagged cash payment whose pool-to-chequing movement is
  // separately proved. The transfer and debit must be unique within the link window; neither a tag alone nor a matching amount
  // on an unproved movement releases household cash. A partial or ambiguous route remains in the household until it is proved.
  function savingsRoutedNativeTagSpending(plan, packet, tagged, spending, publication, settlement, unpooledCard) {
    const links = new Map((tagged?.links || []).filter(link => link.status === 'linked' && link.history === 'complete'
      && /^(yearly-bill|budget-reserve):/.test(link.goalKey || '')).map(link => [link.occurrenceKey, link]));
    if (!links.size || !Array.isArray(packet.transactions)) return;
    const config = savingsEarmarksState(plan, packet.observationAsOf);
    if (config.status !== 'ready') return;
    const txs = packet.transactions, opts = { currentPeriodActuals: packet };
    const movements = householdInternalMovements(plan, opts);
    // Count plausible claims by occurrence, across the entire observed packet.
    // A tagged part (including a pending or grouped part) may have used some
    // of a movement, so equal amounts are NOT required to establish rivalry.
    // Equality is required only when finally admitting the one native debit.
    const allLinks = new Map([...(tagged?.links || []), ...(publication?.links || [])].map(link => [link.ref, link]));
    // The exact native tag may prove the occurrence without a confirmed pool
    // anchor. An unresolved legacy publication must not discard that proof.
    // Keep the configured (possibly wider) rival window, and do not override
    // a conflicting resolved occurrence or accept an unproved tag identity.
    for (const tag of tagged?.links || []) {
      const link = allLinks.get(tag.ref);
      if (tag.status === 'linked' && tag.history === 'complete' && tag.occurrenceKey
          && link?.status !== 'linked') allLinks.set(tag.ref, { ...link, occurrenceKey: tag.occurrenceKey });
    }
    const poolAccounts = new Set(config.pools.map(pool => pool.accountId));
    // A reserved source pool can fund only its named goals. Read native group
    // membership rather than the display's remaining members, since a finished
    // occurrence can still be a rival. Unknown identities remain conservative.
    const goalIdentities = new Map();
    function goalIdentity(key) {
      if (goalIdentities.has(key)) return goalIdentities.get(key);
      let identity = null;
      if (typeof key === 'string') {
        const split = key.indexOf(':'), kind = key.slice(0, split), id = key.slice(split + 1);
        if (split > 0 && ['commitment', 'group', 'yearly-bill', 'budget-reserve'].includes(kind)) {
          const goal = savingsGoal(plan, { kind, id }, packet.observationAsOf);
          if (goal.resolved && goal.key === key) {
            const members = kind === 'group' ? (plan.commitments || []).filter(row => row?.group === id).map(row => row.id) : [id];
            if (members.length) identity = { key, members: new Set(members) };
          }
        }
      }
      goalIdentities.set(key, identity);
      return identity;
    }
    const namedPools = new Map(config.pools.filter(pool => pool.goalRefs?.length).map(pool => [pool.accountId,
      pool.goalRefs.map(ref => goalIdentity(ref.kind + ':' + ref.id))]));
    const tagByRef = new Map((tagged?.links || []).map(link => [link.ref, link]));
    function sourceAllowsRival(move, link) {
      const owned = namedPools.get(move.sourceAccountId);
      if (!owned || owned.some(identity => !identity)) return true;
      const tag = tagByRef.get(link.ref);
      const tagGoal = tag?.status === 'linked' && tag.history === 'complete' ? tag.goalKey : null;
      if (link.goalKey && tagGoal && link.goalKey !== tagGoal) return true;
      const rival = goalIdentity(link.goalKey || tagGoal);
      if (!rival) return true;
      return owned.some(identity => identity.key === rival.key || [...rival.members].some(id => identity.members.has(id)));
    }
    const claims = new Map();
    const inside = (link, date) => savingsDate(date) && date >= link.effectiveFrom
      && date <= link.effectiveThrough && date <= packet.observationAsOf;
    const moveKey = move => move.sourceTransactionId;
    const holdsMove = (move, link) => poolAccounts.has(move.sourceAccountId)
      && inside(link, move.sourceDate || move.date) && inside(link, move.destinationDate || move.date);
    // A rival's relief needs no route proof. A move whose two bank dates
    // straddle that occurrence's window may still have funded it. The native
    // admission below continues to require both dates and an exact amount.
    const overlapsMove = (move, link) => poolAccounts.has(move.sourceAccountId)
      && (inside(link, move.sourceDate || move.date) || inside(link, move.destinationDate || move.date));
    // The incumbent maps already relieve goal charges independently of where
    // or when a card is repaid. Such an occurrence is a rival for every move
    // in its linked window, even if the charge was not in the destination
    // account. These maps are read before adding any new native relief.
    const relievedOccurrences = new Set([spending, settlement, unpooledCard]
      .flatMap(map => [...(map?.values() || [])]).filter(member => member?.direction === 'charge')
      .map(member => member.occurrenceKey));
    // The observer omits tagged group headers from spending evidence when
    // children are present. Its separate possible-claim refs count rivalry,
    // not consumption; an unrecognized or invalid claim fails closed.
    const groupClaims = packet.savingsLinks.routeClaims;
    if (groupClaims != null && (!Array.isArray(groupClaims) || publication?.status !== 'available')) return;
    const groupEvidence = [];
    for (const claim of groupClaims || []) {
      const [row, duplicate] = txs.filter(tx => String(tx?.id) === String(claim?.transactionRef));
      if (!row || duplicate || row.isGroup !== true || row.date !== claim.date || !(savingsCents(row.amount, true) > 0)
          || !txs.some(child => child?.parentId != null && String(child.parentId) === String(row.id))
          || !Array.isArray(claim.linkRefs) || !claim.linkRefs.length || claim.linkRefs.some(ref => !allLinks.has(ref))) return;
      groupEvidence.push({ ...claim, direction: 'charge' });
    }
    const evidence = [...(publication?.evidence || []), ...(tagged?.evidence || []), ...groupEvidence];
    for (const item of evidence) {
      if (item.direction !== 'charge') continue;
      const rows = txs.filter(tx => String(tx?.id) === String(item.transactionRef));
      for (const row of rows) {
        if (!(savingsCents(row?.amount, true) > 0) || provenInternalMovementForTx(row, opts)) continue;
        // A tagged ledger header may name the occurrence while its cash account
        // is on a child; the group is only a rival, never a new relief lane.
        const participants = row.isGroup ? [row, ...txs.filter(child => child?.parentId != null
          && String(child.parentId) === String(row.id))] : [row];
        const accounts = new Set(participants.filter(member => member?.accountRole === 'household-cash'
          && savingsCents(member.amount, true) > 0).map(householdCashLocationId).filter(account => HOUSEHOLD_CHEQUING_IDS.includes(account)));
        for (const ref of item.linkRefs || []) {
          const link = allLinks.get(ref);
          if (!link || !inside(link, row.date)) continue;
          // An unresolved link cannot prove uniqueness. Keep it separate from
          // all known occurrences; it may still prevent a guessed release.
          const occurrence = link.occurrenceKey || `unresolved:${ref}:${item.transactionRef}`;
          // Direct reserve purchases are outside household spending already;
          // treat those too as rival relief, not as another native route.
          const relievedAnywhere = relievedOccurrences.has(occurrence) || participants.some(member =>
            member?.accountRole === 'household-reserve' && savingsCents(member.amount, true) > 0);
          for (const move of movements) if (sourceAllowsRival(move, link) && (relievedAnywhere ? overlapsMove(move, link)
              : holdsMove(move, link) && accounts.has(move.destinationAccountId))) {
            const key = moveKey(move);
            if (!key) continue;
            if (!claims.has(key)) claims.set(key, new Map());
            const occurrences = claims.get(key);
            if (!occurrences.has(occurrence)) occurrences.set(occurrence, new Set());
            occurrences.get(occurrence).add(String(item.transactionRef));
          }
        }
      }
    }
    // The old equal-amount cash-rival check must still refuse unknown,
    // ambiguous, mixed or pending payments. Only a posted debit with a single
    // independently proved occurrence, every link known outside this source
    // pool, may be excluded from that local check as well as the global census.
    function provedOutsidePool(row, move) {
      if (row.pending !== false || row.savingsPostingEvidence !== 'posted') return false;
      const items = evidence.filter(item => item.direction === 'charge' && String(item.transactionRef) === String(row.id));
      const proved = new Set(items.filter(item => item.state === 'posted' && item.occurrenceKey).map(item => item.occurrenceKey));
      if (proved.size !== 1) return false;
      const [occurrence] = proved;
      const refs = new Set(items.flatMap(item => item.linkRefs || []));
      return refs.size > 0 && [...refs].every(ref => {
        const link = allLinks.get(ref);
        return link?.occurrenceKey === occurrence && !sourceAllowsRival(move, link);
      });
    }
    const refunded = new Set((tagged?.evidence || []).filter(item => item.direction === 'refund').map(item => item.occurrenceKey));
    for (const item of tagged?.evidence || []) {
      const link = links.get(item.occurrenceKey);
      if (!link || item.state !== 'posted' || item.direction !== 'charge' || refunded.has(item.occurrenceKey)) continue;
      const [kind, id] = [link.goalKey.slice(0, link.goalKey.indexOf(':')), link.goalKey.slice(link.goalKey.indexOf(':') + 1)];
      // A scheduled joint-cash bill has its own owner and must not be relieved here.
      if (kind === 'yearly-bill' && !(plan.bills || []).some(bill => bill?.id === id && bill.jointCash === false)) continue;
      const pools = new Set(config.pools.filter(pool => (pool.goalRefs || []).some(ref => ref.kind === kind && ref.id === id))
        .map(pool => pool.accountId));
      const rows = txs.filter(tx => String(tx?.id) === String(item.transactionRef));
      const tx = rows[0], account = householdCashLocationId(tx), cents = savingsCents(tx?.amount, true);
      if (rows.length !== 1 || tx.pending !== false || tx.savingsPostingEvidence !== 'posted' || tx.accountRole !== 'household-cash'
          || !HOUSEHOLD_CHEQUING_IDS.includes(account) || !(cents > 0) || tx.isGroup || tx.parentId != null) continue;
      const inWindow = date => date >= link.effectiveFrom && date <= link.effectiveThrough && date <= packet.observationAsOf;
      const matched = movements.filter(move => pools.has(move.sourceAccountId) && move.destinationAccountId === account
        && savingsCents(move.amount) === cents && inWindow(move.sourceDate || move.date) && inWindow(move.destinationDate || move.date));
      if (matched.length !== 1) continue;
      const claimants = claims.get(moveKey(matched[0]));
      const claimedRows = claimants?.get(item.occurrenceKey);
      if (claimants?.size !== 1 || claimedRows?.size !== 1 || !claimedRows.has(String(item.transactionRef))) continue;
      // A same-amount outgoing transfer can also have carried the released cash away.
      // Do not treat it as a new expense, but it prevents an inferred payment route.
      const possibleDebits = txs.filter(row => row && householdCashLocationId(row) === account && savingsCents(row.amount, true) === cents
        && inWindow(row.date) && !provedOutsidePool(row, matched[0]));
      if (possibleDebits.length !== 1 || possibleDebits[0] !== tx) continue;
      spending.set(item.transactionRef, { occurrenceKey: item.occurrenceKey, direction: item.direction, date: item.date, tagged: true });
    }
  }
  // One membership reading per (packet, plan): the publication at the
  // packet's own observation date, so every classifier caller agrees.
  const savingsItemMembershipCache = new WeakMap();
  function savingsItemMembership(plan, packet, settlementOnly = false) {
    if (!packet || typeof packet !== 'object' || !packet.savingsLinks || !plan || typeof plan !== 'object') return null;
    let byPlan = savingsItemMembershipCache.get(packet);
    if (!byPlan) { byPlan = new WeakMap(); savingsItemMembershipCache.set(packet, byPlan); }
    if (!byPlan.has(plan)) {
      const links = savingsDate(packet.observationAsOf) ? savingsLinkPublication(plan, packet.observationAsOf, packet) : null;
      const settlement = new Map();
      const spending = new Map();
      const unpooledCard = new Map();
      const categoryLinks = new Map((links?.links || []).filter(link => link.type === 'category')
        .map(link => [link.ref, link]));
      for (const item of links?.status === 'available' ? links.evidence : []) {
        if (item.state === 'unresolved' || !savingsLedgerCommitmentId(plan, item.occurrenceKey)) continue;
        const member = { occurrenceKey: item.occurrenceKey, direction: item.direction, date: item.date };
        settlement.set(item.transactionRef, member);
        const categories = item.linkRefs.filter(ref => categoryLinks.has(ref)).map(ref => categoryLinks.get(ref));
        if (savingsLinkTarget.resolve(categories).occurrenceKey === item.occurrenceKey) {
          spending.set(item.transactionRef, member);
        }
      }
      // The shared tag reader owns tag-only spending; native cash routes still require separate proof.
      const tagged = savingsLinkTarget.taggedEvidence(plan, packet.observationAsOf, packet);
      // A goal with any tagged refund keeps its earlier behaviour: its charge and refund are offset together or not at all.
      const refunded = new Set((tagged?.evidence || []).filter(item => item.direction === 'refund').map(item => item.occurrenceKey));
      for (const item of tagged?.evidence || []) {
        if (item.state !== 'posted' && item.state !== 'pending') continue;
        const member = { occurrenceKey: item.occurrenceKey,
          direction: item.direction, date: item.date, tagged: true };
        if (!savingsLedgerCommitmentId(plan, item.occurrenceKey)) {
          const native = tagged.links.find(link => item.linkRefs.includes(link.ref) && /^(yearly-bill|budget-reserve):/.test(link.goalKey || ''))?.goalKey.split(':')[0];
          const row = (packet.transactions || []).find(tx => tx && String(tx.id) === String(item.transactionRef));
          if (native && row && isRevolvingCardAccount(row)) spending.set(item.transactionRef, { ...member, native });
          continue;
        }
        spending.set(item.transactionRef, member);
        // A goal no Savings pool names has no item-ledger link, so its settled
        // cash would never reach the after-reading liabilities. Posted tagged
        // evidence with exact goal proof qualifies; pending never does.
        if (item.state === 'posted' && item.direction === 'charge' && !refunded.has(item.occurrenceKey) && !settlement.has(item.transactionRef)
            && savingsLinkTarget.unpooled(plan, packet.observationAsOf,
              [String(item.occurrenceKey).replace(/^goal:/, '')])) {
          // An unpooled goal's CARD purchase is kept apart: it counts only through a payment the card ledger proves came from Savings.
          const row = (packet.transactions || []).find(tx => tx && String(tx.id) === String(item.transactionRef));
          (row && isRevolvingCardAccount(row) ? unpooledCard : settlement).set(item.transactionRef, member);
        }
      }
      savingsRoutedNativeTagSpending(plan, packet, tagged, spending, links, settlement, unpooledCard);
      byPlan.set(plan, { settlement, spending, unpooledCard });
    }
    const membership = byPlan.get(plan);
    return settlementOnly === 'unpooled-card' ? membership.unpooledCard : settlementOnly ? membership.settlement : membership.spending;
  }
  // @param settlementOnly false: tagged spending; true: item-ledger settlement; 'unpooled-card': a goal no pool names, card purchase.
  function savingsItemMember(tx, plan, opts, settlementOnly = false) {
    const packet = opts && (opts.packet || opts.currentPeriodActuals);
    // A stamped payer receipt is that card payment, including when the current note conflicts.
    // It is not also a savings-item charge.
    if (tx && tx.provedPayerReceipt) return null;
    if (pendingHoldReleaseLeg(tx, packet)) return null;
    const member = tx && tx.id != null ? savingsItemMembership(plan, packet, settlementOnly)?.get(String(tx.id)) : null;
    return member && member.date === tx.date ? member : null;
  }
  // The card rule (#2923) is for goals, yearly bills and reserves dated from this day on. Earlier ones were paid with round transfers that name
  // the card and no purchase, so the card ledger cannot prove them paid: they stay exactly as they were.
  const SAVINGS_CARD_OWED_FROM = '2027-01-01';
  // #2181: only card activity that both the tag and the governed item ledger
  // attribute to this occurrence can reserve cash in the Savings pour. A
  // descriptive tag alone does not change funding. Use the incumbent payment
  // allocations to release reservations already covered from Savings; never
  // use an amount/date coincidence or an unlinked refund.
  savingsLinkTarget.cardReserves = function (plan, day, opts, reported, datedLiabilities = false) {
    const packet = currentPeriodActualsPacket(opts), out = new Map();
    if (!packet?.savingsLinks || !Array.isArray(packet.transactions)) return out;
    if (!datedLiabilities) savingsUnplacedOutflow.set(packet, 0);
    const relief = savingsReliefIndex(plan, day, opts);
    const reserves = new Map(), purchases = new Map();
    for (const tx of packet.transactions) {
      if (!tx || !isRevolvingCardAccount(tx) || tx.date > day) continue;
      const tag = savingsItemMember(tx, plan, { packet });
      const settled = savingsItemMember(tx, plan, { packet }, true);
      const looseCard = !settled && savingsItemMember(tx, plan, { packet }, 'unpooled-card');
      // A yearly bill or dated reserve has its tag alone. Only the Stack reads what it still owes the card (#2923); the native pool is unchanged.
      // While the charge is pending the bill's own claim still holds it.
      const native = !datedLiabilities && tag?.native || null;
      if (!tag?.tagged || native && tx.pending !== false || !native && (settled || looseCard)?.occurrenceKey !== tag.occurrenceKey) continue;
      const id = savingsLedgerCommitmentId(plan, tag.occurrenceKey);
      // A goal no Savings pool names has no relief owner; its exact tagged card purchase still reserves (paid so far is unknown to the pool: 0).
      const owner = native ? { occurrenceKey: tag.occurrenceKey, paidCents: 0 } : relief?.get(id) || (savingsLinkTarget.unpooled(plan, day, [String(tag.occurrenceKey).replace(/^goal:/, '')])
        ? { occurrenceKey: tag.occurrenceKey, paidCents: 0 } : null);
      if (owner?.occurrenceKey !== tag.occurrenceKey || owner.uncertain) continue;
      const cents = savingsCents(tx.amount, true);
      if (tag.direction === 'refund' && tx.pending !== false) continue;
      // A charge dated after its goal's last day is that goal's record only and keeps no money back (owner, #821 7563806796). Nor does one of
      // a goal finished before the rule. A dated reserve is never finished by its date: its own claim stands until a charge is proved paid.
      const due = tag.occurrenceKey.slice(tag.occurrenceKey.lastIndexOf('@') + 1);
      const last = id && savingsMonthOnlyFinish((plan.commitments || []).find(item => item?.id === id), due) || due;
      const late = !datedLiabilities && native !== 'budget-reserve' && tag.direction === 'charge' && tx.date > last;
      const reserveKey = tag.occurrenceKey + (late ? '#late' : '');
      const reserve = reserves.get(reserveKey) || { occurrence: tag.occurrenceKey, record: late || last < SAVINGS_CARD_OWED_FROM, cents: 0, net: 0, paid: owner.paidCents, unpooled: !!looseCard, native,
        planned: native ? 0 : savingsCents(commitmentNeed((plan.commitments || []).find(item => item?.id === id))),
        evidence: [], accounts: new Set(), firstDate: null };
      reserve.evidence.push(tx.id);
      reserve.net = cents == null || !ledgerInt(reserve.net + cents) ? NaN : reserve.net + cents;
      if (cents > 0) {
        const account = tx.atlasAccountId || tx.accountId || tx.account;
        if (typeof account === 'string') reserve.accounts.add(account);
        if (!reserve.firstDate || tx.date < reserve.firstDate) reserve.firstDate = tx.date;
        if (tx.coverageRef) purchases.set(tx.coverageRef, reserve);
      }
      reserves.set(reserveKey, reserve);
    }
    if (!reserves.size) return out;
    const dates = new Map((reported?.balanceDates || []).map(row => [row.accountId, row.date]));
    const debits = packet.transactions.filter(tx => tx?.pending === false && savingsCents(tx.amount, true) > 0
      && savingsDate(tx.date) && tx.date <= day && dates.has(householdCashLocationId(tx)));
    const cashDebits = packet.transactions.filter(tx => tx?.pending === false && tx.savingsPostingEvidence === 'posted'
      && savingsCents(tx.amount, true) > 0 && savingsDate(tx.date) && tx.date <= day
      && !dates.has(householdCashLocationId(tx)) && tx.accountRole === 'household-cash'
      && HOUSEHOLD_CHEQUING_IDS.includes(householdCashLocationId(tx)));
    const recon = debits.length || cashDebits.length ? reconcileCardPurchases(packet.transactions,
      { plan, asOf: day, packet, debts: opts?.debts, observedCash: opts?.observedCash, cardLiveOverlay: opts?.cardLiveOverlay }) : null;
    const allocated = new Set(), bare = new Set(), payLegs = new Set(), restLegs = new Map();
    // A card payment dated on the reading day may or may not be in the reading. The pot stays the bank's figure, what the payment paid is
    // released, and Stack shows only a goal the pot still covers with every such debit gone (datedBadgeMargin). Not for a pot already
    // netted for a later debit: this payment has come off that one too.
    const mark = datedLiabilities ? null : savingsReportBeforeTaggedDebit.get(reported);
    const sameDay = tx => !datedLiabilities && !!tx && tx.date === dates.get(householdCashLocationId(tx))
      && !Number.isSafeInteger(mark) && mark !== 'savings-transfer-overlap';
    const holdOrder = () => savingsReportBeforeTaggedDebit.set(reported, 'savings-balance-card-payment-order-unconfirmed');
    // Allocations missing (not a complete empty list) with a candidate Savings debit on/after its reading: an unpooled goal's after-reading
    // payment is UNKNOWN, never zero (the native reader holds the same case).
    if (!Array.isArray(recon?.coveragePolicy?.payments) && debits.some(tx => tx.date >= dates.get(householdCashLocationId(tx))))
      for (const held of reserves.values()) if (held.unpooled) held.after = NaN;
    for (const payment of recon?.coveragePolicy?.payments || []) {
      const [leg, duplicate] = packet.transactions.filter(tx => tx?.coverageRef === payment.debitRef);
      const loc = householdCashLocationId(leg);
      const cutoff = dates.get(loc);
      if (leg) payLegs.add(leg);
      // A payment the card ledger could not place on any purchase may still have paid this one (an unpooled goal's purchase is not matched).
      if (leg && !(payment.allocations || []).length) bare.add(leg);
      const householdCashLeg = !!leg && !duplicate && leg.pending === false
        && leg.savingsPostingEvidence === 'posted' && payment.confirmed === true
        && !dates.has(loc) && leg.accountRole === 'household-cash'
        && HOUSEHOLD_CHEQUING_IDS.includes(loc);
      if (householdCashLeg) {
        for (const part of payment.allocations || []) {
          const reserve = purchases.get(part.purchaseRef);
          if (!reserve) continue;
          const cents = savingsCents(part.amount);
          const proven = ['resolved', 'awaiting-coverage'].includes(recon.annotations?.get(part.purchaseRef)?.status);
          if (cents == null || !proven || !ledgerInt(reserve.cents + cents)) reserve.cents = NaN;
          else reserve.cents += cents;
        }
        allocated.add(leg);
        continue;
      }
      // A proved payment from Savings on or after the balance date is NOT in the reported stock. Keep it apart from the item's own reserve:
      // a finished goal holds no reserve of its own but still owes this payment once (Codex P1 on #2395). Same-day order is unknown.
      // When Stack reads the net allocation, the pool has already charged
      // this payment. Do not hold its linked portion again at the goal.
      const netted = leg && savingsDate(cutoff) && leg.date > cutoff
        && Number.isSafeInteger(savingsReportBeforeTaggedDebit.get(reported));
      if (leg && !duplicate && leg.pending === false && sameDay(leg)) holdOrder();
      else if (leg && !duplicate && leg.pending === false && savingsDate(cutoff) && !datedLiabilities && !netted && leg.date >= cutoff) {
        // FL-S3b: whatever part of this payment no tagged purchase received (no allocation, a split, a payment before the purchase, an untagged
        // excess) still left Savings once and nothing else here takes it off the pot. rest = that part in cents (null = unknown: unreadable or
        // over-placed amount, or the same-day order is unknown); card = the card it went to (card note, else the paired receipt's account).
        let placed = 0, whole = true;
        for (const part of payment.allocations || []) {
          if (!purchases.has(part.purchaseRef)) continue;
          const placedCents = savingsCents(part.amount);
          if (placedCents == null) whole = false; else placed += placedCents;
        }
        const paidCents = savingsCents(leg.amount, true);
        const rest = !whole || paidCents == null || paidCents < placed || leg.date === cutoff ? null : paidCents - placed;
        if (rest !== 0) {
          const credit = payment.creditRef == null ? null : packet.transactions.find(tx => tx?.coverageRef === payment.creditRef);
          const own = credit && (credit.atlasAccountId || credit.accountId || credit.account);
          restLegs.set(leg, { rest, date: leg.date, card: typeof leg.cardPaymentNoteDestination === 'string' ? leg.cardPaymentNoteDestination
            : typeof own === 'string' ? own : null });
        }
        for (const part of payment.allocations || []) {
          const target = purchases.get(part.purchaseRef);
          if (!target) continue;
          const amt = savingsCents(part.amount), ok = ['resolved', 'awaiting-coverage'].includes(recon.annotations?.get(part.purchaseRef)?.status);
          // Unknown stays unknown: a later proved part never resolves an earlier same-day or unproved one.
          const running = Number.isNaN(target.after) ? NaN : (target.after || 0) + (amt || 0);
          target.after = amt == null || !ok || leg.date === cutoff || !ledgerInt(running) ? NaN : running;
        }
      }
      // Backing also deducts approved dated liabilities; Stack uses its own
      // reported-stock basis, so only a debit reflected by that date releases.
      if (!leg || duplicate || leg.pending !== false || !savingsDate(cutoff) || (!datedLiabilities && !netted && leg.date > cutoff)) continue;
      for (const part of payment.allocations || []) {
        const reserve = purchases.get(part.purchaseRef);
        if (!reserve) continue;
        const cents = savingsCents(part.amount);
        const proven = ['resolved', 'awaiting-coverage'].includes(recon.annotations?.get(part.purchaseRef)?.status);
        // A same-day posted withdrawal may or may not be in the dated
        // Stack balance. Never reserve it again or release it as a guess.
        if (cents == null || !proven || (!datedLiabilities && leg.date === cutoff && !sameDay(leg)) || !ledgerInt(reserve.cents + cents))
          reserve.cents = NaN;
        else reserve.cents += cents;
      }
      allocated.add(leg);
    }
    // FL-S3b: a posted Savings payment to a card on or after the reading for which the card ledger derived no payment at all (its card holds no
    // purchase to place it on). It left Savings once too: its whole amount is rest; its card is the note's card, else unknown.
    if (!datedLiabilities) for (const tx of debits) {
      const place = dates.get(householdCashLocationId(tx));
      if (payLegs.has(tx) || tx.pending !== false || !savingsDate(place) || tx.date < place
          || !(typeof tx.cardPaymentNoteDestination === 'string' || isTdCardPaymentIdentity(tx))) continue;
      if (tx.date > place && Number.isSafeInteger(savingsReportBeforeTaggedDebit.get(reported))) continue;
      if (sameDay(tx)) { holdOrder(); continue; }
      const cents = savingsCents(tx.amount, true);
      restLegs.set(tx, { rest: cents == null || cents <= 0 || tx.date === place ? null : cents, date: tx.date,
        card: typeof tx.cardPaymentNoteDestination === 'string' && tx.cardPaymentNoteDestination !== 'unknown' ? tx.cardPaymentNoteDestination : null });
    }
    for (const [key, row] of reserves) {
      const unplaced = debits.some(tx => !allocated.has(tx) && !sameDay(tx) && row.firstDate && tx.date >= row.firstDate
        && (datedLiabilities || tx.date <= dates.get(householdCashLocationId(tx)))
        && (typeof tx.cardPaymentNoteDestination === 'string'
          ? row.accounts.has(tx.cardPaymentNoteDestination) : isTdCardPaymentIdentity(tx)));
      // Unpooled: positive evidence the charge is unpaid is that no Savings payment to its card went unplaced since the charge. Such a
      // payment may have paid it (it is already in the reported stock or deducted as a later liability), so no reserve is added then.
      const unplacedPaid = row.unpooled && debits.some(tx => bare.has(tx) && !sameDay(tx) && row.firstDate && tx.date >= row.firstDate
        && (typeof tx.cardPaymentNoteDestination === 'string' ? row.accounts.has(tx.cardPaymentNoteDestination) : isTdCardPaymentIdentity(tx)));
      // S2 fail-safe: a Savings payment to this card on/after the reading that no purchase received (a split or multi-purchase payment) may
      // be owed by this item. "Paid after the reading" is then UNKNOWN, never 0: a blank (NaN) rather than a figure that leaves it out.
      const unplacedAfter = debits.some(tx => bare.has(tx) && !sameDay(tx) && row.firstDate && tx.date >= row.firstDate && tx.date >= dates.get(householdCashLocationId(tx))
        && (typeof tx.cardPaymentNoteDestination === 'string' ? row.accounts.has(tx.cardPaymentNoteDestination) : isTdCardPaymentIdentity(tx)));
      // FL-S3b: a payment of unknown amount blanks the open-goal reserves on its card; one to an unknown card blanks every one (any could be its card).
      // A payment to a known card with a known rest is counted against the pot instead (below) and blanks nothing.
      const restUnknown = [...restLegs.values()].some(info => (info.rest === null || info.card === null) && (info.card === null || row.accounts.has(info.card)));
      // FL-S4: the reserve of an unpooled goal's unpaid tagged charge only makes sense beside a KNOWN Spent (Funded = share + Spent). While the goal's
      // tagged Spent is withheld the sheet shows a dash for Spent and Remaining, and Funded must stay the share it was (a Funded net of a spend the
      // same sheet withholds would break 3.1-1: show each figure supported by its own evidence). Keep the previous reading then.
      const spentKnown = (() => { const tally = savingsTaggedTalliesFor(plan, day, packet)?.tallies?.get(row.occurrence); return !!tally && !tally.withheld; })();
      out.set(key, { net: row.net, evidence: row.evidence, occurrence: row.occurrence, native: row.native, record: row.record, afterCents: row.after === undefined ? (unplacedAfter ? NaN : 0) : row.after,
        // An unpooled goal has no pool relief (paid is 0), yet its unpaid tagged charge leaves the pot once: reserve the charge
        // less what a proved Savings payment already took from the reported stock, so the share is not counted again as Spent
        // (Funded = share + Spent). Never below the old reading (a proved after-reading payment). Unknown cents or after-reading payment stay unknown.
        cents: restUnknown ? null : row.unpooled && spentKnown ? (Number.isNaN(row.after) || ![row.net, row.cents, row.planned].every(ledgerInt) ? null
          : unplacedPaid ? row.after || 0 : Math.max(row.after || 0, row.net - row.cents, 0)) : !unplaced && [row.net, row.cents, row.paid, row.planned].every(ledgerInt)
          // The whole unpaid charge is owed, also the part above the item's own plan: nothing else on the page deducts that part.
          // An unpooled goal whose Spent is withheld proves no charge beyond its pool relief: it keeps the previous reading.
          ? Math.max(0, (row.unpooled ? Math.min(row.paid, row.net) : row.net) - row.cents) : null });
    }
    if (!datedLiabilities && restLegs.size) {
      // What each row's card already holds for its unpaid purchases (cents), usable only by a payment dated on or after the row's first purchase.
      const held = [...reserves].map(([key, row]) => ({ row, left: Number.isSafeInteger(out.get(key)?.cents) && out.get(key).cents > 0 ? out.get(key).cents : 0 }));
      let outflow = 0;
      for (const info of [...restLegs.values()].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0)) {
        if (info.rest === null) { outflow = null; break; }
        let covered = 0;
        if (info.card !== null) for (const slot of held) {
          if (!slot.left || !slot.row.accounts.has(info.card) || !slot.row.firstDate || slot.row.firstDate > info.date) continue;
          const take = Math.min(info.rest - covered, slot.left);
          slot.left -= take; covered += take;
        }
        outflow += info.rest - covered;
      }
      savingsUnplacedOutflow.set(packet, Number.isSafeInteger(outflow) ? outflow : null);
    }
    return out;
  };
  // R40 revision: the reserves read for a report with a pending Savings movement mark the Stack they are bound to.
  const savingsPendingMovementReports = new WeakSet(), stackReservesPendingMovement = new WeakSet();
  const savingsCardReservesOwn = savingsLinkTarget.cardReserves;
  savingsLinkTarget.cardReserves = function (plan, day, opts, reported, datedLiabilities = false) {
    const out = savingsCardReservesOwn(plan, day, opts, reported, datedLiabilities);
    if (reported && typeof reported === 'object' && savingsPendingMovementReports.has(reported)) stackReservesPendingMovement.add(out);
    return out;
  };
  // A4b: the snapshot close's item term. Item charges this cycle that left
  // household cash or went on a card, on the population the household hold
  // used before they became item members (posted and pending, gross, split
  // parents and replaced pendings excluded). A Savings-account purchase is
  // already in observed Savings cash, never a household deduction. These
  // card refs are the close's to deduct once; the card-reserve term skips
  // them. Unknown cents make the term (and the close) unknown.
  function savingsItemUnpaidCardCharge(plan, asOf, opts) {
    const packet = currentPeriodActualsPacket(opts);
    const members = savingsItemMembership(plan, packet, true);
    if (!members || !members.size) return false;
    const charges = packet.transactions.filter(tx => tx && isRevolvingCardAccount(tx)
      && savingsItemMember(tx, plan, { packet }, true) && savingsCents(Number(tx.amount), true) > 0);
    if (!charges.length) return false;
    const recon = reconcileCardPurchases(packet.transactions, { plan, asOf, packet, debts: opts && opts.debts, observedCash: opts?.observedCash, cardLiveOverlay: opts?.cardLiveOverlay });
    return charges.some(tx => {
      const remaining = tx.coverageRef ? recon?.annotations?.get(tx.coverageRef)?.remaining : null;
      return savingsCents(remaining, true) !== 0;
    });
  }
  // #843 finding 11: an item card charge that a Savings→card payment covered
  // already reduced the Savings pool once; the Bills close does not deduct it
  // again. Only the card ledger's qualified coverage says so; unknown coverage
  // keeps the gross (conservative) deduction.
  function savingsItemCycleSpend(plan, asOf, opts, cycle, taggedOnly = false) {
    const packet = currentPeriodActualsPacket(opts);
    const out = { cents: 0, refs: new Set(), savingsFundedCents: 0 };
    if (!packet || !Array.isArray(packet.transactions) || !cycle || !savingsDate(cycle.start)) return out;
    const members = savingsItemMembership(plan, packet);
    if (!members || !members.size) return out;
    const through = savingsDate(cycle.end) && cycle.end < asOf ? cycle.end : asOf;
    const duplicateIds = pendingPostedDuplicateIdSet(packet);
    const recon = plan?.cardPurchaseCoverage?.rule === CARD_COVERAGE_AGGREGATE_RULE
      ? reconcileCardPurchases(packet.transactions, { plan, asOf, packet, debts: opts && opts.debts, observedCash: opts?.observedCash, cardLiveOverlay: opts?.cardLiveOverlay }) : null;
    const cashFundedByRef = new Map();
    if (recon) {
      for (const payment of recon?.coveragePolicy?.payments || []) {
        if (payment?.confirmed !== true) continue;
        const [leg, duplicate] = packet.transactions.filter(row => row && row.coverageRef === payment.debitRef);
        const loc = householdCashLocationId(leg);
        if (!leg || duplicate || leg.pending !== false || leg.savingsPostingEvidence !== 'posted'
            || leg.accountRole !== 'household-cash' || !HOUSEHOLD_CHEQUING_IDS.includes(loc)) continue;
        for (const part of payment.allocations || []) {
          if (!['resolved', 'awaiting-coverage'].includes(recon.annotations?.get(part?.purchaseRef)?.status)) continue;
          const cents = savingsCents(part.amount);
          if (cents == null || cents <= 0) continue;
          cashFundedByRef.set(part.purchaseRef, (cashFundedByRef.get(part.purchaseRef) || 0) + cents);
        }
      }
    }
    // Savings audit (PR 2): a linked refund this cycle returned cash the
    // close had deducted, exactly as the item ledger nets it. Net per item,
    // floored at zero: a refund never makes an item add cash beyond its own
    // charges this cycle.
    const netByItem = new Map();
    for (const tx of packet.transactions) {
      const member = tx ? savingsItemMember(tx, plan, { packet }) : null;
      if (!member || (taggedOnly && !member.tagged) || tx.accountRole === 'household-reserve') continue;
      if (tx.date < cycle.start || tx.date > through || skipSplitParent(tx, packet)
          || (!member.tagged && isPossibleReplacementPending(tx, duplicateIds))) continue;
      const cents = savingsCents(Number(tx.amount), true);
      if (cents == null) return null;
      if (cents === 0) continue;
      // A pending refund has not settled: never credit it (a pending charge
      // stays deducted, the conservative side).
      if (cents < 0 && tx.pending === true) continue;
      // Confirmed Surplus/Bills funding hits Surplus once (direct posted household-cash
      // debit, or card charge covered by a confirmed posted household-cash repayment);
      // unpaid card charges deduct 0 from Surplus, and Savings-funded charges deduct 0.
      if (member.tagged) {
        let net = 0;
        if (isRevolvingCardAccount(tx)) {
          if (cents > 0 && tx.coverageRef) {
            out.refs.add(tx.coverageRef);
            const funded = recon ? savingsCents(recon.annotations?.get(tx.coverageRef)?.savingsFunded, true) : 0;
            const fundedCents = funded != null && funded > 0 ? Math.min(funded, cents) : 0;
            out.savingsFundedCents += fundedCents;
            const cashPaid = Math.min(cents, cashFundedByRef.get(tx.coverageRef) || 0);
            if (cashPaid > 0) net = cashPaid;
          }
        } else if (tx.accountRole === 'household-cash' && HOUSEHOLD_CHEQUING_IDS.includes(householdCashLocationId(tx))
            && tx.pending === false && !isPossibleReplacementPending(tx, duplicateIds)) {
          net = cents;
        }
        if (net !== 0) {
          const key = member.occurrenceKey;
          netByItem.set(key, (netByItem.get(key) || 0) + net);
          if (!Number.isSafeInteger(netByItem.get(key))) return null;
        }
        continue;
      }
      let net = cents;
      if (cents > 0) {
        const funded = recon && tx.coverageRef && isRevolvingCardAccount(tx)
          ? savingsCents(recon.annotations?.get(tx.coverageRef)?.savingsFunded, true) : 0;
        const fundedCents = funded != null && funded > 0 ? Math.min(funded, cents) : 0;
        net = cents - fundedCents;
        out.savingsFundedCents += fundedCents;
        if (tx.coverageRef) out.refs.add(tx.coverageRef);
      }
      const key = member.occurrenceKey;
      netByItem.set(key, (netByItem.get(key) || 0) + net);
      if (!Number.isSafeInteger(netByItem.get(key))) return null;
    }
    // CORE1-r4 R13 (amendment 3.5 rules 1 and 3): a goal purchase is paid by Savings and has no Surplus term; the separate
    // "Savings items" deduction is removed. The walk above still yields the card-charge refs the close's card reserve skips
    // (no new reserve appears) and keeps its unknown-amount refusal; the term itself is always 0.
    for (const net of netByItem.values()) if (!Number.isSafeInteger(net)) return null;
    return out;
  }

  function savingsInventory(plan, asOf, opts) {
    plan = savingsPlanAt(plan, asOf, opts);
    const settlementEvidence = opts ? opts.settlementEvidence : null;
    const config = savingsEarmarksState(plan, asOf);
    const packet = { status: config.status, asOf, currency: config.currency || 'CAD', reason: config.reason || null,
      source: 'Forecast.savingsInventory', nonAdditive: true, intentSource: 'plan.savingsEarmarks',
      incrementalInstructions: savingsEarmarksEnabled(plan) ? 'withheld' : 'incumbent',
      instructionReason: savingsEarmarksEnabled(plan) ? SAVINGS_INSTRUCTIONS_HELD : null,
      revision: config.latest && config.latest.revision || null, pools: [], goals: [],
      observedStock: savingsObservedStock(config, plan && plan.savingsPoolObservation, asOf),
      // Preserve the incumbent publication when no observation was supplied.
      ...(plan && Object.hasOwn(plan, 'savingsPoolObservation')
        ? { reportedStock: savingsObservedStock(config, plan.savingsPoolObservation, asOf, true) } : {}) };
    if (config.status !== 'ready') return packet;
    const observation = plan.savingsPoolObservation;
    const observationDate = observation && observation.asOf;
    const checkDate = savingsDate(observationDate) && observationDate > asOf ? observationDate : asOf;
    const allGoals = new Map();
    for (const pool of config.pools) {
      const snapshot = config.latest && config.latest.pools.find(r => r.poolId === pool.id);
      const intentKnown = !!snapshot;
      const allocations = (snapshot && snapshot.allocations) || [];
      const total = allocations.reduce((sum, row) => sum + savingsCents(row.amount), 0);
      const observed = (observation && Array.isArray(observation.accounts) ? observation.accounts : [])
        .filter(r => r && r.accountId === pool.accountId);
      const cash = observed.length === 1 ? observed[0] : null;
      const valueCents = savingsCents(cash && cash.value, true);
      const trusted = cash && cash.source === 'provider-observe:lunchmoney' && cash.currency === config.currency
        && valueCents != null && savingsDate(cash.evidenceDate) && cash.evidenceDate === checkDate
        && (!config.latest || config.latest.confirmedAt <= cash.evidenceDate);
      const pendingClear = trusted && cash.pendingState === 'clear';
      const resolved = allocations.every(a => savingsGoal(plan, a.goalRef, asOf).resolved);
      const deficit = trusted && intentKnown ? Math.max(0, total - valueCents) : null;
      let status = !trusted ? (cash && savingsDate(cash.evidenceDate)
        && (cash.evidenceDate < checkDate || config.latest && config.latest.confirmedAt > cash.evidenceDate) ? 'stale' : 'cash-unknown')
        : !intentKnown ? 'intent-unknown' : deficit > 0 ? 'deficit' : !pendingClear ? 'pending-evidence'
          : !resolved ? 'goal-unresolved' : 'backed';
      const reasons = { stale: 'Pool balance is stale. Confirmed intent is retained.',
        'cash-unknown': 'Current pool cash, currency or account identity is unproven. Confirmed intent is retained.',
        'intent-unknown': 'Starting allocations are unknown. Observed cash is not yet labelled unallocated.',
        deficit: 'Observed cash cannot cover all confirmed earmarks. Intent is retained; individual funded claims are withheld.',
        'pending-evidence': 'Pending pool movements or pending coverage are unresolved. Current backing is withheld.',
        'goal-unresolved': 'An existing goal reference is unavailable. Intent is retained until that reference is reconciled.',
        backed: 'All confirmed earmarks are backed by current observed pool cash.' };
      const row = { id: pool.id, accountId: pool.accountId, label: pool.label || pool.id, status, reason: reasons[status],
        purpose: pool.purpose || null,
        plannedGoals: (pool.goalRefs || []).map(ref => ({ ...savingsGoal(plan, ref, asOf, settlementEvidence, opts?.disabled, opts), intent: null, backed: null, backedTrust: 'unknown' })).filter(goal => !goal.paymentRetired),
        observedCash: trusted ? valueCents / 100 : null, observedTrust: trusted ? 'verified' : 'unknown',
        observedAsOf: cash && cash.evidenceDate || null, currency: config.currency,
        intentKnown, intent: intentKnown ? total / 100 : null, intentTrust: intentKnown ? 'calculated' : 'unknown',
        deficit: deficit == null ? null : deficit / 100, deficitTrust: deficit == null ? 'unknown' : 'calculated',
        unallocated: status === 'backed' ? (valueCents - total) / 100 : null,
        unallocatedTrust: status === 'backed' ? 'calculated' : 'unknown',
        revision: config.latest && config.latest.revision || null,
        confirmedAt: intentKnown ? config.latest.confirmedAt : null,
        confirmationSource: intentKnown ? config.latest.source : null, allocations: [] };
      for (const allocation of allocations) {
        const goal = savingsGoal(plan, allocation.goalRef, asOf, settlementEvidence, opts?.disabled, opts);
        const funded = status === 'backed' ? allocation.amount : null;
        const entry = { goalKey: goal.key, goalRef: goal.ref, label: goal.label, intent: allocation.amount,
          confirmedAt: row.confirmedAt, source: row.confirmationSource, revision: row.revision,
          backed: funded, backedTrust: funded == null ? 'unknown' : 'calculated' };
        row.allocations.push(entry);
        if (!allGoals.has(goal.key)) allGoals.set(goal.key, { ...goal, intentCents: 0, backedCents: 0, backingKnown: true, pools: [] });
        const sum = allGoals.get(goal.key);
        sum.intentCents += savingsCents(allocation.amount);
        if (funded == null) sum.backingKnown = false; else sum.backedCents += savingsCents(funded);
        sum.pools.push(pool.id);
      }
      packet.pools.push(row);
    }
    packet.goals = Array.from(allGoals.values()).filter(goal => !goal.paymentRetired).map(goal => ({ key: goal.key, goalRef: goal.ref, label: goal.label,
      target: goal.target, targetMax: goal.targetMax, targetTrust: goal.targetTrust, settled: goal.settled,
      ...(goal.paymentStatus ? { paymentStatus: goal.paymentStatus, paidOn: goal.paidOn, paymentRetired: false } : {}),
      ...(goal.commitmentCost ? { commitmentCost: goal.commitmentCost } : {}),
      intent: goal.intentCents / 100, backed: goal.backingKnown ? goal.backedCents / 100 : null,
      backedTrust: goal.backingKnown ? 'calculated' : 'unknown', pools: goal.pools,
      release: 'Confirmation required; paying or reducing a goal never releases its earmark automatically.' }));
    const funding = reserveFundingState(plan, asOf, opts || {}, packet);
    // Nothing backed, nothing to match: a ready state with no payment (for example every goal already finished) proposes nothing, so the
    // label stays withheld (Lead, #2307).
    if (funding.status === 'ready' && (!Array.isArray(funding.payments) || funding.payments.length)) {
      packet.incrementalInstructions = 'eligible';
      packet.instructionReason = 'Funding proposals require matching payments and count backed assignments once. New contributions are proposals, not saved balances or transfers.';
    } else packet.instructionReason = funding.status === 'ready' ? 'No backed payment to match, so no funding proposal is made.' : funding.reason;
    return packet;
  }

  // Recommendation historically evaluated this inventory without funding opts.
  // Annotate only the new facts AFTER that evaluation: evidence/disabled opts
  // must not flow into its incumbent eligibility or change any old field.
  function savingsInventoryWithCommitmentCost(plan, asOf, opts) {
    const packet = savingsInventory(plan, asOf), facts = new Map();
    const links = savingsLinkPublication(plan, asOf, currentPeriodActualsPacket(opts));
    const annotate = (row, ref) => {
      if (!facts.has(row.key)) facts.set(row.key,
        savingsGoal(plan, ref, asOf, opts?.settlementEvidence, opts?.disabled, opts));
      const goal = facts.get(row.key);
      if (row.commitmentCost) row.commitmentCost = goal.commitmentCost;
      if (goal.paymentRetired != null) {
        Object.assign(row, { target: goal.target, targetMax: goal.targetMax, targetTrust: goal.targetTrust });
        if (row.members) row.members = goal.members;
      }
      if (goal.paymentStatus) Object.assign(row, { paymentStatus: goal.paymentStatus,
        paidOn: goal.paidOn, paymentRetired: goal.paymentRetired });
      if (links) Object.assign(row, savingsLinkRow(row, links));
      return !goal.paymentRetired;
    };
    for (const pool of packet.pools) pool.plannedGoals = pool.plannedGoals.filter(goal => annotate(goal, goal.ref));
    packet.goals = packet.goals.filter(goal => annotate(goal, goal.goalRef));
    return packet;
  }

  function budgetSavingsCashSeed(plan, asOf, through, remaining, sim, seq) {
    const events = sim.events.filter(e => cashWalkDate(e, asOf) <= through);
    const ids = new Set(seq.filter(c => c.date >= asOf && c.date <= through
      && c.need != null && c.flexibility !== 'optional').map(c => c.id));
    const cash = postedHouseholdChequingCash(plan);
    const payments = events.filter(e => ids.has(e.id) && ['commitment', 'bill', 'reserve'].includes(e.kind));
    const paid = roundCent(payments.reduce((s, e) => s - operatingEventAmount(e), 0));
    const income = roundCent(events.filter(e => e.kind === 'income').reduce((s, e) => s + e.amount, 0));
    const closing = sim.daily.find(d => d.date === through).balance;
    const walkCapacity = roundCent(closing - cash + paid);
    const capacity = roundCent(cash + walkCapacity - income - simulationCashFloor(sim));
    const deductions = roundCent(income - walkCapacity);
    return { cash, income, walkCapacity, capacity, deductions, bills: roundCent(deductions - remaining) };
  }
  function savingsCombinedPolicy(policy, day) {
    return savingsKeys(policy, ['order', 'effectiveFrom', 'source'])
      && policy.order === 'due-date-first-combined-pool'
      && savingsDate(policy.effectiveFrom) && (!day || policy.effectiveFrom <= day)
      && typeof policy.source === 'string' && !!policy.source.trim() && policy.source.length <= 200;
  }
  const savingsDailyBackingContexts = new WeakMap();
  const savingsReportBeforeTaggedDebit = new WeakMap(), savingsReportWithdrawalMargins = new WeakMap();
  savingsLinkTarget.reportedWithdrawalMargin = reported => savingsReportWithdrawalMargins.get(reported);
  savingsLinkTarget.reportedFundsAfterTaggedDebit = reported =>
    reported ? savingsReportBeforeTaggedDebit.get(reported) : undefined;
  // One account boundary: qualify posted evidence and compare its own cutoff.
  // The incumbent owns pair identity; never reconstruct or adjust a report.
  // Did the bank's balance already hold that day's withdrawals? Earlier balances of the same account, dated before that day
  // (server-observation-memory.js), are rolled forward with the posted rows. A balance's date says nothing about the rows of the days just
  // before it: a row is in the first balance of the chain, enters at a later one, or is in none yet. Every way the figures allow is
  // followed. 'in' or 'out' only when they all agree about every withdrawal, with each one from before that day in the balance; anything
  // else is null. They may differ about a deposit or interest: a balance without it only shows less.
  // A row can be missing for 7 days: five from the last bank day before a four-day closure to the next, and two bank days to post. An amount
  // that repeats counts from its first date, at most the five days a closure can repeat it, and by those five when that date isn't known.
  // The bank may stand up to a dollar higher for interest it has not posted as a row; a way that misses by up to two dollars more still
  // counts as a doubt.
  // Without such a chain the provider's own times can say it: this balance holds every posted row of its read (holdsPosted,
  // provider-observe.js). That stands unless a chain that can judge leaves no way with every withdrawal in the balance.
  const SAVINGS_INTEREST_CENTS = 100, SAVINGS_LATE_DAYS = 7, SAVINGS_REPEAT_DAYS = 5, SAVINGS_OPEN_ROWS = 8;
  function savingsDayOrder(plan, packet, accountId, qualified) {
    const cash = (plan.savingsPoolObservation?.accounts || []).filter(row => row?.accountId === accountId), { value, evidenceDate: date, earlier, holdsPosted } = cash[0] || {};
    const now = { date, cents: savingsCents(value, true) };
    if (cash.length !== 1 || now.cents == null || !savingsDate(date) || date > packet.coverageThrough) return null;
    const rows = [], seen = new Map();
    for (const tx of packet.transactions) {
      const ids = [householdCashLocationId(tx), tx?.atlasAccountId, tx?.accountId, tx?.account].filter(id => id != null && id !== '');
      if (tx?.amount === 0 || !ids.includes(accountId) && (ids.length || tx?.accountRole !== 'household-reserve')) continue;
      // A row that is not plainly posted leaves the order open.
      if (tx.pending !== false || !tx.coverageRef || seen.has(tx.coverageRef)) return null;
      seen.set(tx.coverageRef, tx);
      if (tx.date <= date) rows.push({ tx, date: tx.date, cents: savingsCents(tx.amount, true) });
    }
    const doubtful = ({ tx }) => !qualified(tx, accountId) || tx.isGroup || tx.parentId != null || tx.contradictoryEvidence || tx.pendingPostedAmbiguous || tx.pendingPostedDuplicate;
    const byTimes = holdsPosted === true && !plan.savingsPoolObservation.carried && !rows.some(row => row.date === date && doubtful(row)) ? 'in' : null;
    if (byTimes && savingsBalanceUnmoved(now.cents, earlier, rows)) return null;
    const chain = [now];
    for (const row of Array.isArray(earlier) ? earlier : []) {
      const first = { date: row.date, cents: savingsCents(row.value, true) };
      if (first.cents == null || !savingsDate(row.date) || row.since !== null && (!savingsDate(row.since) || row.since > row.date) || !(row.date < chain[0].date)) return byTimes;
      chain.unshift(first);
      // Of an amount that repeats, its first day is a balance of its own: it cannot hold what came later. Only against the times.
      if (byTimes && savingsDate(row.first) && row.first < row.date) chain.unshift({ ...first, date: row.first });
      const longest = addDays(row.date, -SAVINGS_REPEAT_DAYS), from = addDays(row.since !== null && row.since > longest ? row.since : longest, -SAVINGS_LATE_DAYS);
      if (from < packet.coverageStart) return byTimes;
      // Nor may a row it knew have changed its day or amount since, or be gone.
      const known = new Set(row.rows.map(([ref]) => ref));
      if (row.rows.some(([ref, on, cents]) => { const tx = seen.get(ref); return tx ? tx.date !== on || savingsCents(tx.amount, true) !== cents : on >= packet.coverageStart; })) return byTimes;
      const open = rows.filter(({ tx }) => tx.date >= from || !known.has(tx.coverageRef));
      if (open.some(doubtful)) return byTimes;
      const found = open.length <= SAVINGS_OPEN_ROWS ? savingsRowsOrder(chain, open) : null;
      if (byTimes ? found && !found.whole : found?.order) return byTimes ? null : found.order;
    }
    return byTimes;
  }
  // The amount is still the one an earlier reading showed first (the memory joins equal amounts and keeps the rows of the first), although
  // rows have come since that do not cancel out: the balance has not moved with them, whatever its times say. A row keeps its reference from
  // pending to posted and when its amount is corrected; one that comes back under another reference counts as new.
  function savingsBalanceUnmoved(cents, earlier, rows) {
    const last = Array.isArray(earlier) ? earlier[0] : null;
    if (!last || !Array.isArray(last.rows) || savingsCents(last.value, true) !== cents) return false;
    const known = new Set(last.rows.map(([ref]) => ref)), came = rows.filter(({ tx }) => !known.has(tx.coverageRef)).map(row => row.cents);
    return came.reduce((sum, row) => sum + row, 0) !== 0;
  }
  // How the open rows can lie in this chain of balances: `order` is 'in' or 'out' for the withdrawals of the last day, `whole` says that one
  // way has every withdrawal in the last balance.
  function savingsRowsOrder(chain, open) {
    const last = chain[chain.length - 1].date, size = 2 ** open.length;
    const until = day => open.reduce((bits, row, i) => row.date <= day ? bits | 1 << i : bits, 0);
    const within = (held, day) => (held & ~until(day)) === 0;
    // Which rows a balance holds => whether the figures fit exactly all the way (else only nearly).
    let ways = new Map();
    for (let held = 0; held < size; held++) if (within(held, chain[0].date)) ways.set(held, true);
    for (let i = 1; i < chain.length; i++) {
      const next = new Map();
      for (const [held, exact] of ways) for (let then = held; then < size; then++) {
        if ((then & held) !== held || !within(then, chain[i].date)) continue;
        const off = chain[i].cents - open.reduce((sum, row, k) => (then & ~held) >> k & 1 ? sum - row.cents : sum, chain[i - 1].cents);
        if (off < -2 * SAVINGS_INTEREST_CENTS || off > 3 * SAVINGS_INTEREST_CENTS) continue;
        next.set(then, next.get(then) === true || exact && off >= 0 && off <= SAVINGS_INTEREST_CENTS);
      }
      ways = next;
    }
    const taken = [...ways.keys()].map(held => open.flatMap((row, i) => row.cents > 0 ? [{ date: row.date, in: held >> i & 1 }] : []));
    const whole = [...ways.values()].some((exact, i) => exact && taken[i].every(row => row.in));
    if (![...ways.values()].includes(true) || taken.some(way => way.some((row, i) => row.in !== taken[0][i].in || row.date < last && !row.in))) return { order: null, whole };
    const day = taken[0].filter(row => row.date === last);
    return { order: day.every(row => row.in) ? 'in' : day.some(row => row.in) ? null : 'out', whole };
  }
  function savingsReportedMovementCoherence(plan, day, opts, reported, withdrawals) {
    const packet = currentPeriodActualsPacket(opts), transactions = packet?.transactions;
    const accounts = new Set(reported.accountIds), byId = new Map();
    const unknown = 'A savings movement lacks unique, qualified posted evidence. Balance-cutoff inclusion is unproven; bank backing and new contributions are withheld.';
    // Legacy v1 packets did not retain account-scoped dropped-row provenance.
    // They remain readable elsewhere, but cannot prove this Savings boundary.
    if (!packet || !Object.hasOwn(packet, 'savingsMovementUnconfirmed')) {
      return 'Savings movement provenance is unavailable in this legacy or missing observation packet. Bank backing and new contributions are withheld.';
    }
    const flags = packet.savingsMovementUnconfirmed;
    const reasons = ['transaction-amount-or-date-unconfirmed', 'native-plan-currency-unconfirmed',
      'transaction-evidence-sanitization-failed', 'transaction-posting-status-unconfirmed'];
    if (!Array.isArray(transactions) || !Array.isArray(flags) || flags.some(row =>
      !savingsKeys(row, ['accountId', 'reason'])
      || !['savings', 'savings-dont-touch', ...HOUSEHOLD_CHEQUING_IDS].includes(row.accountId)
      || !reasons.includes(row.reason)) || flags.some(row => accounts.has(row.accountId))
      || Object.hasOwn(packet, 'currency') && (typeof packet.currency !== 'string' || packet.currency.toUpperCase() !== 'CAD')) return unknown;
    // The observer distinguishes fetch truncation from row-level uncertainty.
    // Savings uncertainty remains account-scoped; unrelated card/unmapped rows
    // do not invalidate a complete fetch. An unexplained incomplete packet does.
    const coverage = packet.transactionCoverage;
    const rowIncomplete = coverage === 'incomplete' && (
      Array.isArray(packet.cardCoverageUnconfirmed) && packet.cardCoverageUnconfirmed.length > 0
      || Array.isArray(packet.currencyUnconfirmed) && packet.currencyUnconfirmed.length > 0
      || transactions.some(row => row?.accountRole === 'unmapped' && !skipSplitParent(row, packet)));
    const fetchComplete = (coverage === 'complete' || coverage?.complete === true)
      && transactionCoverageStatus(packet) === 'complete' || rowIncomplete;
    const sourceWindow = packet.savingsFetchCoverage;
    if (packet.schema !== 'atlas-current-period-actuals/v1' || !fetchComplete
      || !savingsKeys(sourceWindow, ['complete', 'startDate', 'endDate']) || sourceWindow.complete !== true
      || !savingsDate(sourceWindow.startDate) || !savingsDate(sourceWindow.endDate)
      || sourceWindow.startDate !== packet.coverageStart || sourceWindow.endDate !== packet.coverageThrough
      || coverage?.status != null && coverage.status !== 'complete'
      || pendingCoverageStatus(packet) !== 'complete'
      || packet.pendingCoverage?.status != null && packet.pendingCoverage.status !== 'complete'
      || !savingsDate(packet.observationAsOf) || packet.observationAsOf > day
      || packet.observationAsOf !== reported.checkedAsOf
      || !savingsDate(packet.coverageStart) || !savingsDate(packet.coverageThrough)
      || packet.coverageStart > packet.coverageThrough || packet.coverageThrough !== packet.observationAsOf) {
      return 'Savings observation or transaction-window provenance is unconfirmed. Bank backing and new contributions are withheld.';
    }
    for (const tx of transactions) if (tx?.id != null) {
      const id = String(tx.id), rows = byId.get(id) || []; rows.push(tx); byId.set(id, rows);
    }
    const uncertain = 'Reported balance cutoffs cannot establish inclusion of the savings movement. Bank backing and new contributions are withheld.';
    const validId = id => typeof id === 'string' && !!id.trim() && id === id.trim()
      || typeof id === 'number' && Number.isSafeInteger(id) && id >= 0;
    const unconfirmed = row => packet.currencyUnconfirmed != null && (!Array.isArray(packet.currencyUnconfirmed)
      || packet.currencyUnconfirmed.some(flag => !flag || !validId(flag.id) || String(flag.id) === String(row.id)));
    const covered = row => row.date >= packet.coverageStart && row.date <= packet.coverageThrough
      && row.date <= packet.observationAsOf;
    const qualified = (row, accountId) => {
      const id = row?.id, cents = savingsCents(row?.amount, true), ids = [row?.atlasAccountId, row?.accountId, row?.account];
      const role = accounts.has(accountId) || !HOUSEHOLD_CHEQUING_IDS.includes(accountId) ? 'household-reserve' : 'household-cash';
      return validId(id)
        && byId.get(String(id))?.length === 1 && row.pending === false && row.savingsPostingEvidence === 'posted'
        && typeof row.currency === 'string' && row.currency.toUpperCase() === 'CAD' && !unconfirmed(row)
        && row.accountRole === role && householdCashLocationId(row) === accountId && ids.some(id => id === accountId)
        && ids.every(id => id == null || id === '' || id === accountId)
        && cents != null && cents !== 0 && savingsDate(row.date) && row.date <= day && covered(row);
    };
    const balanceDate = accountId => reported.balanceDates.find(item => item.accountId === accountId)?.date;
    const inclusion = (row, accountId) => {
      const cutoff = balanceDate(accountId);
      return !savingsDate(cutoff) || cutoff === row.date ? null : cutoff > row.date;
    };
    // A dated reading may move without incorporating every new debit. Only
    // a complete prior reading before ALL of the account's listed movements
    // can witness this narrow contradiction: no inferred opening stock,
    // deposits, split heads, transfers, pending or linked goal/card debits.
    // Do not infer which of the debits the bank actually included.
    const reserveRows = transactions.filter(tx => tx?.accountRole === 'household-reserve'
      || accounts.has(householdCashLocationId(tx)));
    const positive = reserveRows.filter(tx => tx.amount !== 0);
    if (positive.length > 1 && !plan.savingsPoolObservation?.carried) {
      const id = householdCashLocationId(positive[0]), cutoff = balanceDate(id);
      const reading = plan.savingsPoolObservation?.accounts?.find(row => row.accountId === id);
      if (accounts.has(id) && savingsDate(cutoff) && reading && Array.isArray(reading.earlier)
          && positive.every(tx => qualified(tx, id) && savingsCents(tx.amount, true) > 0
            && tx.date < cutoff && !tx.isGroup && tx.parentId == null && !tx.isLedgerGroup
            && !tx.contradictoryEvidence && !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate
            && !tx.coverageCurrencyConflict && !pendingHoldReleaseLeg(tx, packet)
            && !isInternalHouseholdTransfer(tx) && !isTdCardPaymentIdentity(tx)
            && !payingSidePayment(tx) && !tx.provedPayerReceipt
            && !savingsItemMember(tx, plan, { packet }) && !savingsItemMember(tx, plan, { packet }, true))) {
        const total = positive.reduce((sum, tx) => sum + savingsCents(tx.amount), 0);
        const anchor = reading.earlier.find(row => savingsDate(row.date) && row.date >= packet.coverageStart
          && Array.isArray(row.rows) && row.rows.length === 0 && positive.every(tx => tx.date > row.date)
          && savingsCents(row.value, true) != null);
        const value = savingsCents(reading.value, true);
        if (anchor && value != null && ledgerInt(total)) {
          const moved = savingsCents(anchor.value, true) - value;
          // Partial movement, and more than the existing unlisted interest
          // allowance: the account cannot prove its reported amount backs
          // every listed debit. The range uses ALL candidates, not the
          // amount difference as a guessed missing single withdrawal.
          if (moved > 0 && moved < total - SAVINGS_INTEREST_CENTS) {
            withdrawals.reason = uncertain;
            savingsReportBeforeTaggedDebit.set(reported, 'savings-balance-withdrawal-order-unconfirmed');
            savingsReportWithdrawalMargins.set(reported, total);
            return uncertain;
          }
        }
      }
    }
    // Keep the bank reading and the proved purchase. A same-day date does
    // not say whether the reading includes the debit, so no current share
    // can use either ordering as fact, unless an earlier balance proves it
    // (savingsDayOrder). A later debit uses the existing netting. Bank
    // backing and new contributions stay withheld that day either way.
    const orders = new Map();
    for (const id of accounts) if (transactions.some(tx => householdCashLocationId(tx) === id && tx.date === balanceDate(id) && tx.amount > 0)) {
      const order = savingsDayOrder(plan, packet, id, qualified);
      if (order) orders.set(id, order);
      if (order === 'in') withdrawals.included.add(id);
      if (order === 'out') withdrawals.leaving.set(id, transactions.reduce((sum, tx) => householdCashLocationId(tx) === id
        && tx.date === balanceDate(id) && tx.amount > 0 ? sum + savingsCents(tx.amount) : sum, 0));
    }
    for (const tx of transactions) {
      const accountId = householdCashLocationId(tx);
      const onDay = balanceDate(accountId) === tx?.date, sameDay = onDay && !orders.has(accountId);
      if (!accounts.has(accountId) || !qualified(tx, accountId) || (!onDay && inclusion(tx, accountId) !== false)
          || !(savingsCents(tx.amount, true) > 0) || tx.isGroup || tx.parentId != null
          || tx.contradictoryEvidence || tx.pendingPostedAmbiguous || tx.pendingPostedDuplicate) continue;
      // Only a proved pair can take money out through a transfer. Both
      // accounts in the pot remain under the existing paired-cutoff rule.
      const movement = provenInternalMovementForTx(tx, opts)?.movement;
      if (movement) {
        const credit = byId.get(movement.destinationTransactionId)?.[0];
        if (movement.sourceTransactionId !== String(tx.id) || movement.sourceAccountId !== accountId
            || !HOUSEHOLD_CHEQUING_IDS.includes(movement.destinationAccountId)
            || accounts.has(movement.destinationAccountId) || !qualified(credit, movement.destinationAccountId)
            || savingsCents(credit.amount, true) !== -savingsCents(tx.amount)
            || savingsCents(movement.amount) !== savingsCents(tx.amount)) continue;
      } else if (isInternalHouseholdTransfer(tx) || isTdCardPaymentIdentity(tx) || payingSidePayment(tx) || tx.provedPayerReceipt) {
        // This is only a candidate. The card ledger must confirm the debit
        // independently of a tag, name, amount or payment-like description.
        if (tx.coverageRef && !tx.isLedgerGroup && !tx.coverageCurrencyConflict) withdrawals.cardDebits.add(tx);
        continue;
      }
      if (onDay && orders.get(accountId) === 'in') continue;
      const item = savingsItemMember(tx, plan, { packet });
      // The category link must also be the same proved settlement
      // membership that the net backing allocation uses.
      const settled = savingsItemMember(tx, plan, { packet }, true);
      const linkedCharge = item?.direction === 'charge' && (item.tagged === true
        || settled?.occurrenceKey === item.occurrenceKey);
      // #2415. The posted withdrawal changes available backing even if no
      // goal owns it. Leave item charges, transfers and card payments with
      // their existing readers. Never assign this cash to an item or net
      // it against an unrelated item refund.
      const direct = !item && !settled && !tx.isLedgerGroup && !tx.coverageCurrencyConflict
        && !pendingHoldReleaseLeg(tx, packet);
      if (direct) {
        const sum = withdrawals.cents + savingsCents(tx.amount);
        if (sameDay || !ledgerInt(sum)) withdrawals.reason = uncertain;
        else withdrawals.cents = sum;
      }
      if (withdrawals.leaving.has(accountId) && onDay && (direct || settled?.direction === 'charge')) withdrawals.leaving.set(accountId, withdrawals.leaving.get(accountId) - savingsCents(tx.amount));
      if ((linkedCharge || direct) && (sameDay || !savingsReportBeforeTaggedDebit.has(reported))) {
        savingsReportBeforeTaggedDebit.set(reported, sameDay ? 'savings-balance-withdrawal-order-unconfirmed' : null);
      }
    }
    // Still to leave, yet not all of it is taken off by the netting: as if nothing were proved.
    if ([...withdrawals.leaving.values()].some(cents => cents > 0)) {
      withdrawals.reason = uncertain;
      savingsReportBeforeTaggedDebit.set(reported, 'savings-balance-withdrawal-order-unconfirmed');
    }
    const checked = new Set();
    for (const tx of transactions) {
      const aliases = [tx?.atlasAccountId, tx?.accountId, tx?.account];
      const location = householdCashLocationId(tx);
      const accountId = aliases.find(id => accounts.has(id)) || (accounts.has(location) ? location : null);
      if (tx?.amount === 0) continue;
      // OD-089: a sorted pending item charge is liability evidence (counted once by
      // the item-payment term), not a movement whose posted inclusion must be proven.
      if (accountId && savingsSortedPendingCharge(tx, plan, packet)) continue;
      // OD-094 / #2209: a plain pending credit into the pot is not in the posted balance, so no cutoff question arises.
      if (accountId && savingsPendingMoveIn(tx, transactions)) continue;
      if (!accountId) {
        if (tx?.accountRole === 'household-reserve' && aliases.every(id => id == null || id === '')) return unknown;
        continue;
      }
      if (!qualified(tx, accountId)) return unknown;
      if (isTdCardPaymentIdentity(tx)) {
        // A repeated reference at another cash location contradicts this typed
        // recipient. Do not reinterpret it as a pair or admit a replayed debit.
        const reference = parseTdInternalTransferIdentity(tx).tfrReference;
        if (transactions.some(other => other !== tx && householdCashLocationId(other)
          && parseTdInternalTransferIdentity(other)?.tfrReference === reference)) return unknown;
      }
      if (isTdCardPaymentIdentity(tx) || !isInternalHouseholdTransfer(tx)) {
        if (inclusion(tx, accountId) !== true) return uncertain;
        continue;
      }
      const movement = provenInternalMovementForTx(tx, opts)?.movement;
      if (!movement) return unknown;
      if (checked.has(movement)) continue; checked.add(movement);
      const source = byId.get(movement.sourceTransactionId), destination = byId.get(movement.destinationTransactionId);
      if (source?.length !== 1 || destination?.length !== 1) return unknown;
      const debit = source[0], credit = destination[0];
      if (!qualified(debit, movement.sourceAccountId) || !qualified(credit, movement.destinationAccountId)
          || savingsCents(debit.amount, true) <= 0 || savingsCents(credit.amount, true) >= 0
          || savingsCents(debit.amount, true) !== -savingsCents(credit.amount, true)
          || savingsCents(movement.amount) !== savingsCents(debit.amount, true)) return unknown;
      const included = [[debit, movement.sourceAccountId], [credit, movement.destinationAccountId]]
        .filter(([, id]) => accounts.has(id)).map(([row, id]) => inclusion(row, id));
      if (included.some(value => value == null) || (included.length === 2
          ? included[0] !== included[1] : included[0] !== true)) return uncertain;
    }
    return null;
  }
  // Independently known reports do not need a reconstructed movement history.
  // Retain only a demonstrated double representation of the same inter-reserve
  // money: a qualified pair with donor report before debit and recipient report
  // after credit. It is an account-cohort contradiction, not payment permission.
  function savingsReportedStockOverlap(opts, reported, day) {
    const packet = currentPeriodActualsPacket(opts), transactions = packet?.transactions;
    // A positive contradiction needs explicit proof. The incumbent generic
    // coverage helpers tolerate legacy omissions elsewhere; that fallback is
    // not evidence for this narrow reported-stock overlap hold.
    const complete = coverage => coverage === 'complete' || coverage != null
      && typeof coverage === 'object' && !Array.isArray(coverage)
      && Object.hasOwn(coverage, 'complete') && coverage.complete === true
      && (!Object.hasOwn(coverage, 'status') || coverage.status === 'complete')
      && ['truncated', 'hasMore', 'has_more'].every(key => !Object.hasOwn(coverage, key) || coverage[key] === false);
    if (!Array.isArray(transactions) || !Object.hasOwn(packet, 'transactionCoverage')
        || !Object.hasOwn(packet, 'pendingCoverage') || !complete(packet.transactionCoverage)
        || !complete(packet.pendingCoverage)
        || packet.currency != null && (typeof packet.currency !== 'string' || packet.currency.toUpperCase() !== 'CAD')) return null;
    const window = packet.savingsFetchCoverage;
    if (packet.schema !== 'atlas-current-period-actuals/v1' || !complete(window)
        || !savingsDate(window.startDate) || !savingsDate(window.endDate)
        || window.startDate !== packet.coverageStart || window.endDate !== packet.coverageThrough
        || packet.coverageThrough !== packet.observationAsOf
        || ['startDate', 'endDate'].some(key => Object.hasOwn(packet.transactionCoverage, key)
          && packet.transactionCoverage[key] !== window[key])
        || packet.transactionWindow != null && (!complete(packet.transactionWindow)
          || packet.transactionWindow.startDate !== window.startDate || packet.transactionWindow.endDate !== window.endDate)) return null;
    const accounts = new Set(reported.accountIds), byId = new Map();
    for (const tx of transactions) if (tx?.id != null) {
      const rows = byId.get(String(tx.id)) || []; rows.push(tx); byId.set(String(tx.id), rows);
    }
    const validId = id => typeof id === 'string' && !!id.trim() && id === id.trim()
      || typeof id === 'number' && Number.isSafeInteger(id) && id >= 0;
    const qualified = (tx, id) => tx && validId(tx.id) && byId.get(String(tx.id))?.length === 1
      && tx.pending === false && tx.savingsPostingEvidence === 'posted'
      && typeof tx.currency === 'string' && tx.currency.toUpperCase() === 'CAD'
      && savingsDate(tx.date) && tx.date <= day && savingsCents(tx.amount, true) != null
      && savingsDate(packet.coverageStart) && savingsDate(packet.coverageThrough)
      && tx.date >= packet.coverageStart && tx.date <= packet.coverageThrough
      && savingsDate(packet.observationAsOf) && packet.observationAsOf === reported.checkedAsOf
      && (packet.currencyUnconfirmed == null || Array.isArray(packet.currencyUnconfirmed)
        && !packet.currencyUnconfirmed.some(flag => !validId(flag?.id) || String(flag.id) === String(tx.id)))
      && tx.accountRole === 'household-reserve' && householdCashLocationId(tx) === id
      && [tx.atlasAccountId, tx.accountId, tx.account].every(alias => alias == null || alias === '' || alias === id);
    for (const pair of householdInternalMovements(null, opts)) {
      if (!accounts.has(pair.sourceAccountId) || !accounts.has(pair.destinationAccountId)) continue;
      const debit = byId.get(pair.sourceTransactionId)?.[0], credit = byId.get(pair.destinationTransactionId)?.[0];
      if (!qualified(debit, pair.sourceAccountId) || !qualified(credit, pair.destinationAccountId)
          || savingsCents(debit.amount, true) <= 0 || savingsCents(credit.amount, true) >= 0
          || savingsCents(debit.amount, true) !== -savingsCents(credit.amount, true)
          || savingsCents(pair.amount) !== savingsCents(debit.amount, true)) continue;
      const sourceDate = reported.balanceDates.find(row => row.accountId === pair.sourceAccountId)?.date;
      const destinationDate = reported.balanceDates.find(row => row.accountId === pair.destinationAccountId)?.date;
      if (sourceDate < debit.date && destinationDate > credit.date)
        return 'Reported balances include the same proven reserve transfer in both accounts. A coherent reported balance update is required before earmarking that pot.';
    }
    return null;
  }
  // E term for the dated reported pool (blueprint #787 6620986508 §2). A
  // linked item's U already counts each of its charges, whatever the Savings
  // balance date; a dated balance does not yet show money that left Savings on
  // or after that date. That money is deducted from B once, here: a linked
  // purchase on a Savings account, and the Savings leg of a card payment that
  // covered a linked item card charge. Same-day is treated as not included
  // (conservative). A posted linked refund to Savings after the date offsets only that
  // account's direct and card-payment amounts. Any row that cannot be placed against its account's
  // balance date withholds the goal allocation; it is never a zero.
  function savingsReportedItemLiabilities(plan, day, opts, reported, withheld, finishedKeys, { cardDebits, included }) {
    const packet = currentPeriodActualsPacket(opts), transactions = packet?.transactions;
    // A finished goal's tagged transactions are only its record (Dale, #821 7563806796): the observed balance alone funds the
    // goals that remain, so money attributed to a finished occurrence is not subtracted from it again.
    const finishedOwner = finishedKeys && finishedKeys.size
      ? new Map((savingsTaggedTalliesFor(plan, day, packet)?.tagged?.evidence || [])
        .filter(row => finishedKeys.has(row.occurrenceKey)).map(row => [row.transactionRef, row.occurrenceKey])) : null;
    const members = savingsItemMembership(plan, packet, true);
    const rows = [];
    const looseMembers = savingsItemMembership(plan, packet, 'unpooled-card');
    if (!(members?.size || looseMembers?.size || cardDebits.size) || !Array.isArray(transactions)) return { rows, reason: null };
    const hold = { rows: null, reason: withheld
      || 'A linked item payment from Savings cannot be placed against the Savings balance date. Goal allocation is withheld.' };
    const accounts = new Set(reported.accountIds);
    const cutoffOf = id => reported.balanceDates.find(row => row.accountId === id)?.date;
    const charges = new Map(), refunds = new Map(), cardRefs = new Set();
    const unpooledRefs = new Set();
    for (const tx of transactions) {
      if (tx && isRevolvingCardAccount(tx) && !savingsItemMember(tx, plan, { packet }, true) && savingsItemMember(tx, plan, { packet }, 'unpooled-card')) {
        const owed = savingsCents(tx.amount, true);
        if (owed > 0 && tx.coverageRef) unpooledRefs.add(tx.coverageRef);
        continue;
      }
      if (!tx || !savingsItemMember(tx, plan, { packet }, true)) continue;
      const cents = savingsCents(tx.amount, true);
      if (cents == null) return hold;
      // A finished goal's tagged row is its record only, EXCEPT a physical debit from a reported Savings account that is pending or dated
      // on or after that account's balance date: that cash left the pot after the reading and counts once (Lead, #2307).
      // A finished goal's CARD purchase keeps its coverage reference for payment reconciliation: a Savings payment for it made after the
      // balance date left the pot once, although the finished goal itself claims nothing (Codex P1 on #2395).
      if (finishedOwner && finishedOwner.has(tx.id) && !isRevolvingCardAccount(tx)) {
        const fid = householdCashLocationId(tx), fcut = cutoffOf(fid);
        if (!(cents > 0) || !(tx.accountRole === 'household-reserve' || accounts.has(fid))
          || !(tx.pending === true || !savingsDate(fcut) || tx.date >= fcut)) continue;
      }
      if (isRevolvingCardAccount(tx)) { if (cents > 0 && tx.coverageRef) cardRefs.add(tx.coverageRef); continue; }
      const id = householdCashLocationId(tx), cutoff = cutoffOf(id);
      if (tx.accountRole !== 'household-reserve' && !accounts.has(id)) continue;
      if (!accounts.has(id) || !savingsDate(cutoff) || !savingsDate(tx.date)) return hold;
      // A pending debit is not in the posted balance whatever its date, so it leaves the pot once here.
      // Nor is one of the balance's own day, unless the balance is proved to hold that day's withdrawals (savingsDayOrder).
      if (cents > 0 && (tx.date > cutoff || tx.date === cutoff && !included.has(id) || tx.pending === true)) charges.set(id, (charges.get(id) || 0) + cents);
      if (cents < 0 && tx.date > cutoff && tx.pending === false && tx.savingsPostingEvidence === 'posted') {
        refunds.set(id, (refunds.get(id) || 0) - cents);
      }
    }
    const paid = new Map();
    if (cardRefs.size || unpooledRefs.size || cardDebits.size) {
      const recon = reconcileCardPurchases(transactions, { plan, asOf: day, packet, debts: opts && opts.debts,
        paymentDiagnostics: cardDebits.size > 0 });
      const payments = recon?.coveragePolicy?.payments;
      const reserveDebitAfter = transactions.some(tx => {
        if (!tx || !(savingsCents(tx.amount, true) > 0)) return false;
        const id = householdCashLocationId(tx), cutoff = cutoffOf(id);
        if (tx.accountRole !== 'household-reserve' && !accounts.has(id)) return false;
        return !savingsDate(cutoff) || !savingsDate(tx.date) || tx.date >= cutoff;
      });
      // Without the aggregate ledger's payment allocations, a Savings debit on
      // or after the balance date may be an item card payment: withhold.
      // Otherwise no card leg is attributed and the direct rows still apply.
      if (!Array.isArray(payments) && reserveDebitAfter && (cardRefs.size || unpooledRefs.size)) return hold;
      let otherCardCents = 0;
      for (const payment of Array.isArray(payments) ? payments : []) {
        const parts = (payment?.allocations || []).filter(part => cardRefs.has(part?.purchaseRef));
        // An unpooled goal's card purchase never holds: it counts only when this proved payment leg is a Savings debit after its reading.
        const loose = (payment?.allocations || []).filter(part => unpooledRefs.has(part?.purchaseRef) && !cardRefs.has(part?.purchaseRef));
        if (!parts.length && !loose.length && !cardDebits.size) continue;
        const legs = transactions.filter(tx => tx && tx.coverageRef === payment.debitRef);
        if (legs.length !== 1) { if (parts.length) return hold; continue; }
        const leg = legs[0];
        if (leg.accountRole !== 'household-reserve' && !accounts.has(householdCashLocationId(leg))) continue;
        const id = householdCashLocationId(leg), cutoff = cutoffOf(id);
        if (!accounts.has(id) || !savingsDate(cutoff) || !savingsDate(leg.date)) { if (parts.length) return hold; continue; }
        if (leg.date < cutoff) continue;
        // Same-day order against the reading is unknown (the card path holds it too): never publish a native amount for it.
        if (leg.date === cutoff && loose.length) return hold;
        let linked = 0;
        for (const part of parts.concat(loose)) {
          const cents = savingsCents(part.amount);
          if (cents == null || cents < 0) { if (cardRefs.has(part?.purchaseRef)) return hold; continue; }
          linked += cents;
          paid.set(id, (paid.get(id) || 0) + cents);
        }
        // #2415. The debit is physical cash. Only its already-attributed
        // part is in paid, so keep the rest outside item and refund totals.
        if (!cardDebits.has(leg) || payment.confirmed !== true || payment.derived !== true
            || recon.paymentAllocations?.get(payment.creditRef)?.status !== 'reconciled'
            || savingsItemMember(leg, plan, { packet }, true)) continue;
        const rest = savingsCents(leg.amount) - linked;
        // Even a fully tagged payment must reduce the pot BEFORE its
        // first goal. Its own goal can be later in the allocation order.
        if (leg.date > cutoff && !savingsReportBeforeTaggedDebit.has(reported))
          savingsReportBeforeTaggedDebit.set(reported, null);
        if (rest === 0) continue;
        if (leg.date === cutoff) {
          savingsReportBeforeTaggedDebit.set(reported, 'savings-balance-withdrawal-order-unconfirmed');
          return hold;
        }
        if (rest < 0 || !ledgerInt(otherCardCents + rest)) return hold;
        otherCardCents += rest;
      }
      if (otherCardCents) rows.push({ ref: 'other-card-payments-after-balance', cents: otherCardCents });
    }
    // One E row per Savings account: its linked item money out on or after
    // the balance date (direct and card-payment legs), less linked refunds in
    // after it, floored at 0.
    for (const id of reported.accountIds) {
      const net = (charges.get(id) || 0) + (paid.get(id) || 0) - (refunds.get(id) || 0);
      if (!ledgerInt(net)) return hold;
      if (net > 0) rows.push({ ref: 'linked-item-payments-after-balance:' + id, cents: net });
    }
    return { rows, reason: null };
  }
  // The existing daily publisher owns this combined branch. Physical account
  // links remain evidence/history, never separate priority or goal eligibility.
  function savingsCombinedBacking(plan, day, opts) {
    opts = opts || {};
    const block = plan.savingsEarmarks;
    const pools = (Array.isArray(block?.pools) ? block.pools : []).map(pool => !Array.isArray(pool?.goalRefs) ? pool : ({ ...pool,
      goalRefs: pool.goalRefs.filter(ref => !(ref?.kind === 'commitment' && pool.goalRefs.some(other =>
        other?.kind === 'group' && savingsGoal(plan, other, day).members.includes('goal:' + ref.id)))) }));
    const normalized = { ...plan, savingsEarmarks: { ...block, pools } };
    const config = savingsEarmarksState(normalized, day), disabled = new Set(opts.disabled || []);
    const inventory = savingsInventory(normalized, day);
    const observations = plan.savingsPoolObservation;
    const safeObservation = config.status === 'ready' && config.pools.every(p => p.role === 'purpose-reserve')
      && observations?.asOf === day && Array.isArray(observations.accounts) && observations.accounts.length === 2
      && inventory.pools.length === 2 && inventory.pools.every(pool => pool.observedAsOf === day
        && pool.observedTrust === 'verified' && savingsCents(pool.observedCash, true) != null
        && observations.accounts.filter(r => r.accountId === pool.accountId).length === 1);
    // Posted stock truth is independent of permission to use that stock.
    // Pending movement never changes the known posted cents into unknown/zero,
    // but it still withholds every backing allocation and funding proposal.
    const actualTransactions = currentPeriodActualsPacket(opts)?.transactions;
    const unresolvedPendingSavings = Array.isArray(observations?.accounts)
      && observations.accounts.some(row => row?.pendingState === 'pending')
      || Array.isArray(actualTransactions) && actualTransactions.some(tx =>
        tx?.pending === true && (!savingsDate(tx.date) || tx.date <= day)
        && ['savings', 'savings-dont-touch'].includes(String(tx.atlasAccountId || tx.accountId || tx.account))
        && !savingsSortedPendingCharge(tx, plan, currentPeriodActualsPacket(opts))
        && !savingsPendingMoveIn(tx, actualTransactions));
    const pendingMovement = !Array.isArray(observations?.accounts)
      || observations.accounts.some(row => row?.pendingState !== 'clear')
      || actualTransactions != null && (!Array.isArray(actualTransactions)
        || actualTransactions.some(tx => tx?.pending === true && (!savingsDate(tx.date) || tx.date <= day)
          && ['savings', 'savings-dont-touch'].includes(String(tx.atlasAccountId || tx.accountId || tx.account))
          && !savingsSortedPendingCharge(tx, plan, currentPeriodActualsPacket(opts)) && !savingsPendingMoveIn(tx, actualTransactions)));
    const stockCents = safeObservation ? inventory.pools.reduce((sum,p) => sum + savingsCents(p.observedCash,true),0) : null;
    const stockKnown = safeObservation && Number.isSafeInteger(stockCents);
    const stock = { status: stockKnown ? 'ready' : 'unavailable', asOf: day, currency: 'CAD',
      amount: stockKnown ? stockCents / 100 : null, trust: stockKnown ? 'calculated' : 'unknown',
      evidenceTrust: stockKnown ? 'verified' : 'unknown', basis: 'observed-savings-stock', nonAdditive: true,
      accountIds: ['savings', 'savings-dont-touch'], pendingState: pendingMovement ? 'unresolved' : 'clear',
      reportedStock: inventory.reportedStock || null };
    const reported = inventory.reportedStock;
    const reportedKnown = config.status === 'ready' && config.pools.every(p => p.role === 'purpose-reserve')
      && observations?.accounts?.length === 2 && reported?.status === 'ready'
      && Number.isSafeInteger(reported[savingsReportedCents]);
    const withdrawals = { cents: 0, reason: null, cardDebits: new Set(), included: new Set(), leaving: new Map() };
    const coherenceReason = reportedKnown ? savingsReportedMovementCoherence(plan, day, opts, reported, withdrawals) : null;
    // Requirement knowledge can extend beyond permission to project payroll.
    // Reuse native recurrence and funding rows; do not import a PDF scenario.
    let end = knowledgeHorizon(plan, day, opts).end;
    for (const row of plan.commitments || []) { const date=commitmentCashDate(row); if (date && date>end) end=date; }
    for (const row of plan.budget?.categories || []) if (savingsDate(row.planningDate) && row.planningDate>end) end=row.planningDate;
    for (const bill of plan.bills || []) if (isYearlyCardPaidBill(bill,plan)) {
      const next = firstEligibleYearlyCardPaidOccurrence(bill,plan,day,yearlyCardPaidSearchEnd(bill,day));
      if (next && next.date && next.date>end) end=next.date;
    }
    const rosterOpts = { ...opts, horizonDays: diffDays(day,end)+1, viewDays: diffDays(day,end)+1 };
    // Owner fact (Dale, 2026-11-21): a bill marked savingsGoal: false is not a
    // savings item. It stays a bill everywhere else; only the savings list
    // (this backing and its goal rows) leaves it out.
    const notSavingsGoal = new Set((plan.bills || []).filter(bill => bill && bill.savingsGoal === false).map(bill => bill.id));
    const seq = fundingSequence(plan,day,rosterOpts).filter(row => !disabled.has(row.id) && !notSavingsGoal.has(row.id)
      && row.flexibility !== 'optional' && (row.source || (plan.commitments || []).some(c => c.id === row.id && c.sinkingFund === true)));
    // Inspect raw occurrence identity without recursively deriving its backing.
    const occurrencePlan = { ...plan };
    savingsDailyReserveContexts.set(occurrencePlan, { status: 'incumbent', payments: [] });
    const events = expandEvents(occurrencePlan,day,end,{ ...rosterOpts, savingsAllocationPolicy: undefined });
    const items=[], unresolved=[], seen=new Set();
    // Dale (#821 7563782364), Dot's FINISH (#2307 7563892628): a goal is finished the day after its own date (or by an owner
    // close, which already leaves it inactive); a finished goal claims nothing and takes no share, and its tagged
    // transactions are only its record. An open goal claims max(0, goal less tagged Spent), the same facts Remaining reads;
    // an unknown, withheld or retained operand leaves the existing claim (never a newly exact or smaller one).
    let goalRelief = null;
    const goalCost = id => {
      const c = (plan.commitments || []).filter(item => item?.id === id);
      return c.length === 1 && c[0].sinkingFund === true
        ? { commitment: c[0], cost: commitmentPublicationCost(plan, c[0], day,
          goalRelief ??= savingsReliefIndex(plan, day, opts), opts.settlementEvidence != null, opts) } : null;
    };
    const append = row => {
      const key=row.id+'@'+(row.date||'undated'); if(seen.has(key))return; seen.add(key);
      const matches=events.filter(e => e.id===row.id && e.date===row.date && ['commitment','bill','reserve'].includes(e.kind));
      const goal = !row.source || row.source === 'commitment' ? goalCost(row.id) : null;
      let need=savingsCents(row.need), claimsFromSpend = false;
      // Only a proved occurrence finishes: a known requirement and a stated confidence. An unknown or zero amount, a colliding
      // identity or an unconfirmed requirement never retires by date; it stays unresolved and keeps withholding allocation.
      // Dale (#821 7566240924): a goal given a month and no day finishes at the END of that month. Its 15th is only the planning
      // day; an exact date, when the owner gives one, replaces it.
      // Provenance: the row's date came from the recognised month wording (no exact date of its own), the same reading the plan uses.
      const monthEnd = goal ? savingsMonthOnlyFinish(goal.commitment, row.date) : null;
      const monthOnly = monthEnd != null;
      const finishDate = monthOnly ? monthEnd : row.date;
      const finished = !!goal && savingsDate(row.date) && finishDate < day && need != null
        && (row.confidence === 'confirmed' || row.confidence === 'estimated');
      const goalCents = goal?.cost.originalCost?.status === 'known' ? savingsCents(goal.cost.originalCost.amount) : null;
      const tally = goal?.cost.taggedSpend, spentCents = tally?.status === 'known' && !tally.retainedAsOf ? savingsCents(tally.amount) : null;
      if (finished) need = 0;
      else if (goalCents != null && spentCents != null && need != null) {
        const claim = Math.max(0, goalCents - spentCents);
        if (claim < need) { need = claim; }
        claimsFromSpend = true;
      }
      const trust=row.confidence==='confirmed'?'calculated'
        : row.confidence==='estimated'?'estimated':'unknown';
      const taggedOnly = savingsTaggedOnlyCost(plan, row, key, day, opts);
      const item={key,id:row.id,label:row.label,date:row.date||null,scheduledDate:row.date||null,
        when:row.when||null,group:row.group||null,groupLabel:row.groupLabel||null,source:row.source||null,
        rank:row.rank || Number.MAX_SAFE_INTEGER,needed:need==null?null:need/100,
        neededRange:need==null&&!row.settlementUncertain&&row.amountMin!=null&&row.amountMax!=null?{min:row.amountMin,max:row.amountMax}:null,
        ...(row.commitmentCost ? {commitmentCost:row.commitmentCost} : finished ? {commitmentCost:goal.cost}
          : taggedOnly ? {commitmentCost:taggedOnly} : {}),
        ...(row.paymentStatus ? {paymentStatus:row.paymentStatus,paidOn:row.paidOn,paymentRetired:false} : {}),
        ...(monthOnly ? { finishDate } : {}),
        ...(finished ? { finished: true } : claimsFromSpend ? { claimsFromSpend: true } : {}),
        saved:null,inactive:false,trust,poolId:'combined-savings',needCents:need,savedCents:0,
        event:matches.length===1?matches[0]:null,dateBasis:'cash-planning-date'};
      if(!finished && (!row.date || need==null || trust==='unknown')) unresolved.push({...item,saved:null,contribution:null,
        reason:!row.date?'Planning date not established.':'Point requirement or evidence not established.'});
      else items.push(item);
    };
    seq.forEach(append);
    // A5 (R5): an owner-confirmed paid item stays on this pay period's
    // display rows as Paid and retires at the next opening. It is a display
    // row only, never a backing item: it is not in the funding sequence, so
    // no need, share, contribution or cash consumer sees it (U = 0). A
    // grouped member keeps the incumbent group roster (follow-up).
    const paidDisplay = [], ownerIndex = savingsReliefIndex(plan, day, opts);
    for (const c of plan.commitments || []) {
      if (!c || c.sinkingFund !== true || disabled.has(c.id) || commitmentFlexibility(c) === 'optional'
          || typeof c.group === 'string' && c.group || seq.some(row => row.id === c.id)) continue;
      const life = commitmentPaymentLifecycle(plan, c, day, null, { owner: true }), date = commitmentCashDate(c);
      if (!life || !date) continue;
      const paidCost = ownerConfirmedCommitmentCost(plan, c, day, life.confirmedOn, ownerIndex, opts);
      // SG1 owner rule: a retired owner-closed goal stays closed (need 0, never in the pour), but a valid tagged
      // tagged purchase against it is shown once -- after, on, or before the close (SG2 pre/at-close orphan fix). No known tagged purchase: it retires as before.
      if (life.paymentRetired && !(paidCost.taggedSpend?.status === 'known'
          && [...(paidCost.taggedSpend.recon || []), ...(paidCost.taggedSpend.fromPay?.recon || [])].some(row => row.amount > 0 && savingsDate(row.date)))) continue;
      const key = c.id + '@' + date; if (seen.has(key)) continue; seen.add(key);
      paidDisplay.push({ key, id: c.id, label: c.label, date, scheduledDate: date, when: c.when || null, group: null,
        groupLabel: null, source: null, rank: Number.MAX_SAFE_INTEGER,
        needed: 0, neededRange: null, commitmentCost: paidCost,
        paymentStatus: 'paid', paymentSource: 'owner-confirmed', confirmedOn: life.confirmedOn, paidOn: null, paymentRetired: false,
        saved: null, inactive: false, trust: c.confidence === 'confirmed' ? 'calculated' : c.confidence === 'estimated' ? 'estimated' : 'unknown',
        poolId: 'combined-savings', needCents: 0, savedCents: 0, event: null, dateBasis: 'cash-planning-date' });
    }
    // Native funding rows intentionally omit unresolved requirements. Preserve
    // those native records as unknown, without inventing an amount or date.
    const competing = new Set((plan.commitments || []).map(row => row.id));
    for (const bill of plan.bills || []) {
      if (!isYearlyCardPaidBill(bill,plan) || disabled.has(bill.id) || notSavingsGoal.has(bill.id) || competing.has(bill.id)
          || seq.some(row => row.id === bill.id)) continue;
      const selected = firstEligibleYearlyCardPaidOccurrence(bill,plan,day,end);
      if (!selected || yearlyNotYetOpen(bill,plan,selected.date,day)) continue;
      append({id:bill.id,label:bill.label,date:selected.date,need:selected.need,
        confidence:Object.hasOwn(selected,'confidence')?selected.confidence:bill.confidence,source:'yearly-card-paid-bill'});
    }
    for (const category of plan.budget?.categories || []) {
      if (category.class !== 'reserve' || disabled.has(category.id) || competing.has(category.id)
          || (plan.bills || []).some(row => row.id === category.id) || seq.some(row => row.id === category.id)
          || !Object.hasOwn(category,'plannedAmount') && !Object.hasOwn(category,'planningDate')) continue;
      if (category.plannedAmount === 0) continue;
      append({id:category.id,label:category.label,date:savingsDate(category.planningDate)?category.planningDate:null,
        need:savingsCents(category.plannedAmount)==null?null:category.plannedAmount,
        confidence:category.confidence,source:'dated-reserve-planning'});
    }
    const reliefIndex = savingsReliefIndex(plan, day, opts);
    for(const c of plan.commitments || []) if(c.sinkingFund===true && !disabled.has(c.id)
        && commitmentFlexibility(c) !== 'optional' && !commitmentSettledBy(c,day)
        && !commitmentPaymentLifecycle(plan,c,day,reliefIndex)?.paymentRetired && !seq.some(r=>r.id===c.id)) {
          // Same relief judgement as the sequence rows above: this fallback
          // derives the need from the row itself, so it must not resurrect
          // a relieved or uncertain amount the sequence already withheld.
          const judged = settlementRowRelief(reliefIndex, c, savingsCents(commitmentNeed(c)));
          append({id:c.id,label:c.label,
            date:commitmentCashDate(c),when:c.when,group:c.group,confidence:c.confidence,
            commitmentCost:commitmentPublicationCost(plan,c,day,reliefIndex,opts.settlementEvidence!=null,opts),
            need: judged ? (judged.uncertain ? null : judged.remainingCents / 100) : commitmentNeed(c),
            ...(judged && judged.uncertain ? { settlementUncertain: true } : {}),
            ...commitmentRange(c)});
        }
    items.sort((a,b)=>a.date.localeCompare(b.date)||a.rank-b.rank||a.key.localeCompare(b.key));
    // A4b guard (owner fact: Savings pays a card used for item purchases).
    // Until the card ledger can record a Savings-funded payment, an item
    // card charge the card ledger does not show as fully covered or
    // refunded is a Savings liability of unknown settlement: the dependent
    // allocation is withheld; known stock stays visible.
    const itemCardHold = savingsItemUnpaidCardCharge(plan, day, opts)
      ? 'An unpaid card charge attributed to a Savings item withholds allocation until its payment from Savings is recorded.' : null;
    const carried = observations?.carried === SAVINGS_CARRIED;
    let reason=itemCardHold&&config.status==='ready'?itemCardHold:config.status!=='ready'?config.reason
      :carried?SAVINGS_CARRIED_REASON:!stockKnown?'Both savings accounts require current, clear CAD cents evidence.'
      :inventory.pools.some(p=>p.observedCash<0)?'Negative savings stock remains a protected deficit.'
      :pendingMovement?'Pending savings movement withholds backing and contributions; known posted stock is retained.'
      :coherenceReason ? coherenceReason
      :unresolved.length?'Unresolved protected requirements withhold allocation and contributions; no date or priority is invented.':null;
    // Keep each dated report intact. A proved double representation of
    // the same transfer also disqualifies the Stack's combined balance.
    const overlap = reportedKnown ? savingsReportedStockOverlap(opts, reported, day) : null;
    if (overlap) savingsReportBeforeTaggedDebit.set(reported, 'savings-transfer-overlap');
    // SAV1 Patch B (owner rule: an unknown changes nothing; the last known value keeps showing until a new one is known):
    // a pending movement on a Savings account is not a reason to blank the dated allocation. The Stack pours the last
    // known reported balance exactly as it did before the movement. Backing, contributions and proposals stay withheld.
    // R40 revision (TL ruling 2026-12-19): no Unallocated figure while the movement is pending: it would ignore the pending debit.
    else if (!carried && reportedKnown && unresolvedPendingSavings) savingsPendingMovementReports.add(reported);
    const allocationReason = itemCardHold && config.status === 'ready' ? itemCardHold
      : config.status !== 'ready' ? config.reason : carried ? SAVINGS_CARRIED_REASON : !reportedKnown
      ? 'Both savings accounts require valid dated reported CAD cents evidence.'
      : observations.accounts.some(row => row.value < 0) ? 'Negative savings stock remains a protected deficit.'
      : overlap || (unresolved.length ? 'Unresolved protected requirements withhold allocation; no date or priority is invented.' : null);
    const itemLiabilities = allocationReason ? { rows: null, reason: null }
      : savingsReportedItemLiabilities(plan, day, opts, reported, coherenceReason,
        new Set(items.filter(item => item.finished).map(item => item.key)), withdrawals);
    const allocationHold = allocationReason || itemLiabilities.reason || withdrawals.reason;
    const allocationReady = !allocationHold;
    // Decision 1 (owner 2026-10-29): a hold caused only by the movement
    // coherence check (a movement that cannot be uniquely qualified) is
    // marked so future periods may publish a separate reported-balance
    // ESTIMATE. An unresolved pending state stays withheld. The verified
    // reason, status and payments below are unchanged; internal signal only.
    const holdKind = config.status === 'ready' && stockKnown && allocationReady
      && !inventory.pools.some(p => p.observedCash < 0) && !unresolved.length
      && !pendingMovement && coherenceReason ? 'movement-qualification' : null;
    // Owner 2026-10-07/12: present earmarks use the latest known combined
    // reported stock. Historical/pending movement and Bills/card reconciliation
    // qualify payment backing and new contributions, not this dated allocation.
    // No transaction is subtracted from a reported balance a second time.
    // One chronological allocator serves Saved; payment seeds still require
    // the incumbent same-day readiness below, before any cash walk.
    // A4b: the pool is Forecast.savingsItemLedger's B/E/F allocation. B is the
    // dated reported stock; E holds the linked item payments from Savings on
    // or after its balance date (savingsReportedItemLiabilities), which U
    // already counts and B does not yet show. Unpaid card charges belong to
    // the card ledger's deduction, never also here. Needs are each item's U
    // (relief-adapted), in this branch's own date/rank order.
    const ready=!reason; let left=null;
    if (allocationReady) {
      const cardReserves = savingsLinkTarget.cardReserves(plan, day, opts, reported, true);
      if (withdrawals.cents) itemLiabilities.rows.push({ ref: 'withdrawals-after-balance', cents: withdrawals.cents });
      const pool = savingsLedgerPool({ cashCents: reported[savingsReportedCents], liabilities: itemLiabilities.rows,
        needs: items.map((item, rank) => ({ key: item.key, needDate: item.date, rank, unpaidCents: item.needCents,
          // Finished: no item-attributed reserve. Open goals keep unresolved card reserves
          // until confirmed payment resolves (whether or not claim already netted Spent).
          cardReserveCents: item.finished ? 0 : !cardReserves.has(item.key) ? 0
            : cardReserves.get(item.key).cents })) });
      // A consumer that displays this dated cohort must use the same known
      // funds. E already accounts for applicable pending rows and refunds.
      if (savingsReportBeforeTaggedDebit.get(reported) === null)
        savingsReportBeforeTaggedDebit.set(reported, pool.funds.cents);
      items.forEach((item, i) => { const take = pool.shares[i].cents; item.savedCents = take ?? 0; item.saved = take == null ? null : take / 100; });
      // Savings audit (PR 3): each share depends on its own need and every
      // need allocated before it; any estimated (or unknown) one makes it estimated.
      let estimatedSoFar = false;
      // Published only when estimated: an absent tag reads as calculated, so
      // an all-confirmed publication keeps its exact incumbent shape.
      for (const item of items) { estimatedSoFar = estimatedSoFar || item.trust === 'estimated' || item.trust === 'unknown';
        if (estimatedSoFar) item.savedTrust = 'estimated'; }
      left = pool.unallocated.cents;
    }
    // Without an allocation there are no funds to show after a proved withdrawal: pour both ways, as when nothing is proved.
    else if (withdrawals.leaving.size && savingsReportBeforeTaggedDebit.get(reported) === null)
      savingsReportBeforeTaggedDebit.set(reported, 'savings-balance-withdrawal-order-unconfirmed');
    // A paid display row holds no share: Saved is a known 0 exactly when the
    // allocation is known.
    for (const item of paidDisplay) { item.savedCents = 0; item.saved = allocationReady ? 0 : null; }
    const rows=[], groups=new Map();
    // Display order only: an owner-paid item takes its place by date among the
    // listed items instead of after all of them. No figure reads this order.
    const listOrder=[...items,...unresolved];
    for(const item of paidDisplay){
      const at=listOrder.findIndex(other=>other.date&&other.date>item.date);
      listOrder.splice(at<0?listOrder.length:at,0,item);
    }
    for(const item of listOrder) {
      const key=item.group?'group:'+item.group:(item.source==='yearly-card-paid-bill'?'yearly-bill:'
        :item.source==='dated-reserve-planning'?'budget-reserve:':'commitment:')+item.id;
      let row=groups.get(key); if(!row){row={key,label:item.groupLabel||item.label,poolId:'combined-savings',members:[],
        saved:null,needed:null,thisPeriod:null,remainingThisPeriod:null,actualContribution:null,trust:item.trust};groups.set(key,row);rows.push(row);}
      row.members.push(item.key);
    }
    for(const row of rows){const members=[...items,...unresolved,...paidDisplay].filter(item=>row.members.includes(item.key));
      if (members.length && members.every(i => i.paymentStatus === 'paid')) Object.assign(row,
        { paymentStatus: 'paid', paidOn: members.map(i => i.paidOn).sort().at(-1), paymentRetired: false,
          ...(members.every(i => i.paymentSource === 'owner-confirmed') ? { paymentSource: 'owner-confirmed',
            confirmedOn: members.length === 1 ? members[0].confirmedOn : null } : {}) });
      if(members.some(i=>i.commitmentCost)) row.commitmentCost=aggregateCommitmentCost(members,day,
        savingsUnresolvedGroupTag(savingsTaggedTalliesFor(plan, day, currentPeriodActualsPacket(opts))?.tagged, row.key));
      row.saved=members.every(i=>i.saved!=null)?members.reduce((sum,i)=>sum+savingsCents(i.saved),0)/100:null;
      row.needed=members.every(i=>i.needCents!=null)?members.reduce((sum,i)=>sum+i.needCents,0)/100:null;
      row.trust=members.some(i=>i.trust==='unknown')?'unknown':members.some(i=>i.trust==='estimated')?'estimated':'calculated';
      if (row.needed == null && members.every(i => i.needed != null || i.neededRange)) row.neededRange = {
        min: members.reduce((sum,i) => sum + Math.round((i.needed ?? i.neededRange.min)*100),0)/100,
        max: members.reduce((sum,i) => sum + Math.round((i.needed ?? i.neededRange.max)*100),0)/100 };
      // Savings audit (PR 3): Saved is this row's share of one pool filled
      // in need-date order, so it depends on its own need and on every need
      // allocated before it. Any of those estimated makes Saved estimated
      // (an unknown-trust need, too: never more trusted than its inputs).
      const lastAllocated=Math.max(-1,...members.map(i=>items.indexOf(i)));
      const savedFromEstimate=items.slice(0,lastAllocated+1).some(i=>i.trust==='estimated'||i.trust==='unknown');
      row.savedTrust=row.saved==null?'unknown':savedFromEstimate?'estimated':'calculated';row.neededTrust=row.needed==null&&!row.neededRange?'unknown':row.trust;
    }
    const packetPools=inventory.pools.map(pool=>({id:pool.id,accountId:pool.accountId,label:pool.label,
      status:ready?'ready':'unavailable',observedCash:pool.observedCash,observedAsOf:pool.observedAsOf,
      deficit:pool.observedCash<0?-pool.observedCash:0,unallocated:null,encumberedManual:null}));
    const paymentReason = ready && items.some(i => i.saved > 0 && !i.event)
      ? 'A backed requirement lacks one uniquely matched dated payment.' : reason;
    const payments=ready?items.filter(i=>i.saved>0&&i.event).map(i=>({id:i.id,date:i.scheduledDate,
      requirement:i.needed,backed:i.saved,parts:[{poolId:'combined-savings',accountId:null,
        goalKey:rows.find(r=>r.members.includes(i.key))?.key,amount:i.saved,location:'combined-observed-reserves'}]})):[];
    return {status:ready?'ready':'unavailable',reason,stock,items,unresolved,rows,pools:packetPools,
      allocationDescription: coherenceReason, holdKind,
      unallocated:ready&&left!=null?left/100:null,basis:'policy-derived-combined-observed-backing',trust:ready?'calculated':'unknown',
      goalAllocation: { status: allocationReady ? 'ready' : 'unavailable', reason: allocationHold,
        basis: 'latest-validated-provider-reported-balances', evidenceTrust: reportedKnown ? 'provider-reported' : 'unknown',
        checkedAsOf: reported?.checkedAsOf || null, balanceDates: reported?.balanceDates || [] },
      funding:{status:paymentReason?'unavailable':'ready',asOf:day,reason:paymentReason,revision:null,source:'Forecast.savingsDailyFunding',payments}};
  }
  function savingsDailyPolicy(policy, day) {
    return savingsKeys(policy, ['schema', 'confirmedAt', 'source', 'order', 'periodBasis'])
      && policy.schema === 'atlas-savings-daily-policy/v1'
      && savingsDate(policy.confirmedAt) && policy.confirmedAt <= day
      && typeof policy.source === 'string' && !!policy.source.trim() && policy.source.length <= 200
      && policy.order === 'due-date-first-within-pool'
      && policy.periodBasis === 'operating-surplus-before-proposals';
  }
  const savingsDailyReserveContexts = new WeakMap();
  function savingsPolicyBacking(plan, day, opts) {
    plan = savingsPlanAt(plan, day, opts);
    opts = opts || {};
    if (plan?.savingsEarmarks?.allocationPolicy != null
        && (!savingsCombinedPolicy(plan.savingsEarmarks.allocationPolicy)
          || plan.savingsEarmarks.allocationPolicy.effectiveFrom <= day)) return savingsCombinedBacking(plan, day, opts);
    if (savingsCombinedPolicy(plan?.savingsEarmarks?.allocationPolicy) && day >= '2026-10-05') opts = { ...opts,
      savingsAllocationPolicy: { schema: 'atlas-savings-daily-policy/v1', confirmedAt: '2026-10-05',
        source: 'Historical owner policy, PR #511', order: 'due-date-first-within-pool',
        periodBasis: 'operating-surplus-before-proposals' } };
    const unavailable = reason => ({ status: 'unavailable', reason, items: [], pools: [], rows: [],
      funding: { status: 'unavailable', asOf: day, reason, payments: [] },
      stock: { status: 'unavailable', asOf: day, amount: null, trust: 'unknown', evidenceTrust: 'unknown',
        currency: 'CAD', basis: 'observed-savings-stock', nonAdditive: true } });
    if (!plan || !savingsDate(day)) return unavailable('A dated plan is required.');
    const block = plan.savingsEarmarks;
    if (!block || !Array.isArray(block.pools)) return unavailable('Configured purpose pools are required.');
    // Redundant direct/group member links are views, not two pledges. Only this
    // policy normalizes links; incumbent manual validation and inputs stay intact.
    const pools = block.pools.map(pool => !pool || !Array.isArray(pool.goalRefs) ? pool : ({ ...pool,
      goalRefs: pool.goalRefs.filter(ref => !(ref?.kind === 'commitment' && pool.goalRefs.some(other =>
        other?.kind === 'group' && savingsGoal(plan, other, day).members.includes('goal:' + ref.id)))) }));
    const normalized = { ...plan, savingsEarmarks: { ...block, pools } };
    const config = savingsEarmarksState(normalized, day);
    if (config.status !== 'ready' || config.pools.some(pool => pool.role !== 'purpose-reserve')) return unavailable(config.reason || 'Explicit purpose pools are required.');
    if (!Array.isArray(plan.savingsPoolObservation?.accounts)) return unavailable('Savings observations are unavailable.');
    const inventory = savingsInventory({ ...normalized, savingsEarmarks: { ...normalized.savingsEarmarks,
      history: config.history.filter(revision => revision.confirmedAt <= day) } }, day);
    const stockKnown = plan.savingsPoolObservation.asOf === day && inventory.pools.length === 2
      && inventory.pools.every(pool => pool.observedAsOf === day && pool.observedTrust === 'verified' && savingsCents(pool.observedCash, true) != null);
    const stockCents = stockKnown ? inventory.pools.reduce((sum, pool) => sum + savingsCents(pool.observedCash, true), 0) : null;
    const safeStock = stockKnown && Number.isSafeInteger(stockCents);
    const stock = { status: safeStock ? 'ready' : 'unavailable', asOf: day, amount: safeStock ? stockCents / 100 : null,
      trust: safeStock ? 'calculated' : 'unknown', evidenceTrust: safeStock ? 'verified' : 'unknown', currency: 'CAD',
      basis: 'observed-savings-stock', nonAdditive: true, accountIds: config.pools.map(pool => pool.accountId) };
    const policyKnown = savingsDailyPolicy(opts.savingsAllocationPolicy, day);
    const reliefIndex = savingsReliefIndex(plan, day, opts);
    const rawOpts = { ...opts, savingsAllocationPolicy: undefined };
    const horizon = knowledgeHorizon(normalized, day, rawOpts), events = expandEvents(normalized, day, horizon.end, rawOpts);
    const seq = fundingSequence(normalized, day, rawOpts), disabled = new Set(opts.disabled || []);
    const byKey = new Map(), rows = [], packetPools = [], claimed = new Set();
    let identityUnknown = false;
    let reason = !policyKnown ? 'The approved savings policy is unavailable or not yet effective.'
      : !safeStock ? 'Both savings accounts require current verified stock.' : null;
    const compare = (a, b) => (a.date || '\uffff').localeCompare(b.date || '\uffff') || a.rank - b.rank || a.key.localeCompare(b.key);
    const occurrencesFor = goal => {
      const result = [];
      for (const member of goal.members) {
        const id = member.slice(5), commitment = (plan.commitments || []).find(c => c.id === id);
        if (commitmentPaymentLifecycle(plan, commitment, day, reliefIndex)?.paymentRetired) continue;
        const reserve = (plan.budget?.categories || []).find(c => c.id === id && c.class === 'reserve');
        const source = commitment || reserve || (plan.bills || []).find(b => b.id === id);
        const matched = events.filter(e => e.id === id && ['commitment', 'bill', 'reserve'].includes(e.kind));
        const dates = matched.length ? matched.map(e => e.date) : [commitmentCashDate(commitment) || reserve?.planningDate || null];
        for (const date of dates) {
          const key = id + '@' + (date || 'undated');
          if (byKey.has(key)) { result.push(byKey.get(key)); continue; }
          const inactive = commitment && commitmentSettledBy(commitment, day) || disabled.has(id);
          const amount = inactive ? 0 : reserve ? reserve.plannedAmount
            : scheduledInputState(source, commitment ? 'commitment' : 'bill').amount;
          let need = savingsCents(amount),
            low = need ?? (source?.amount == null ? savingsCents(source?.amountMin) : null),
            high = need ?? (source?.amount == null ? savingsCents(source?.amountMax) : null);
          // This loop derives the requirement a fourth time, from the row
          // itself; settlement relief must land here too or backing would
          // reserve against the relieved cash events. Uncertain relief
          // leaves need and range null, so the item stays encumbering and
          // the pool withholds — the same treatment as an unknown amount.
          if (!inactive && commitment) {
            const judged = settlementRowRelief(reliefIndex, commitment, savingsCents(amount));
            if (judged) {
              if (judged.uncertain) { need = null; low = null; high = null; }
              else need = judged.remainingCents;
            }
          }
          const matches = matched.filter(e => e.date === date);
          const item = { key, id, label: source?.label || id, date: matches.length === 1 ? cashWalkDate(matches[0], day) : date,
            ...(commitmentPaymentLifecycle(plan, commitment, day, reliefIndex) || {}),
            ...(commitment ? { commitmentCost: inactive ? unavailableCommitmentCost(day)
              : commitmentPublicationCost(plan, commitment, day, reliefIndex, opts.settlementEvidence != null, opts) } : {}),
            scheduledDate: date, rank: seq.find(c => c.id === id)?.rank || Number.MAX_SAFE_INTEGER,
            needed: need == null ? null : need / 100, neededRange: need == null && low != null && high != null ? { min: low / 100, max: high / 100 } : null,
            saved: 0, inactive: !!inactive, trust: source?.confidence === 'confirmed' ? 'calculated'
              : ['unknown', 'unavailable', 'unconfirmed', 'missing'].includes(source?.confidence) ? 'unknown' : 'estimated',
            needCents: need, savedCents: 0, poolId: null, event: matches[0] || null };
          byKey.set(key, item); result.push(item);
        }
      }
      return result.sort(compare);
    };
    const manual = config.history.filter(r => r.confirmedAt <= day).at(-1);
    // Bind membership and observations by pool/account identity before any
    // earmark or derived fill so array order cannot move backing between pools.
    const bound = [];
    for (const pool of config.pools) {
      const members = new Map();
      for (const ref of pool.goalRefs || []) {
        const goal = savingsGoal(normalized, ref, day), items = occurrencesFor(goal);
        if (!items.length && goal.members.length) continue;
        if (!goal.resolved) { identityUnknown = true; reason ||= 'A linked requirement has no unique authoritative identity.'; }
        for (const item of items) {
          if (item.poolId && item.poolId !== pool.id) { identityUnknown = true; reason ||= 'A requirement belongs to more than one pool.'; }
          item.poolId = pool.id; members.set(item.key, item);
        }
        rows.push({ key: goal.key, label: goal.label, poolId: pool.id, members: items.map(item => item.key),
          saved: null, needed: null, thisPeriod: null, remainingThisPeriod: null, trust: goal.targetTrust });
      }
      bound.push({ pool, members });
    }
    for (const { pool, members } of bound) {
      const observed = inventory.pools.find(row => row.id === pool.id && row.accountId === pool.accountId);
      if (safeStock && !observed) { identityUnknown = true; reason ||= 'Observed backing must bind to one pool and account identity.'; }
      let left = Math.max(0, savingsCents(observed?.observedCash, true) || 0), encumbered = 0;
      const snapshot = manual?.pools.find(p => p.poolId === pool.id);
      const pendingDebit = (currentPeriodActualsPacket(opts)?.transactions || []).some(tx => tx?.pending === true
        && tx.date <= day && String(tx.atlasAccountId || tx.accountId || tx.account) === pool.accountId
        && !savingsSortedPendingCharge(tx, plan, currentPeriodActualsPacket(opts)));
      let poolKnown = safeStock && policyKnown && !pendingDebit && !!observed
        && plan.savingsPoolObservation.accounts.find(r => r.accountId === pool.accountId)?.pendingState === 'clear';
      if (!poolKnown) reason ||= 'Clear current pool movements are required for derived backing.';
      if (manual && !snapshot) { poolKnown = false; reason ||= 'An incomplete manual confirmation remains encumbering.'; }
      for (const allocation of snapshot?.allocations || []) {
        encumbered += savingsCents(allocation.amount);
        const goal = savingsGoal(normalized, allocation.goalRef, day);
        const goalItems = occurrencesFor(goal);
        if (!goal.resolved || encumbered > left) {
          poolKnown = false; reason ||= 'Manual earmarks are unresolved or exceed observed stock.';
        }
        if (goalItems.some(item => item.poolId !== pool.id)) {
          poolKnown = false; identityUnknown = true;
          reason ||= 'Confirmed assignments must bind to the same pool and account identity.';
        }
      }
      if (poolKnown) {
        for (const allocation of snapshot?.allocations || []) {
          let pinned = savingsCents(allocation.amount);
          for (const item of occurrencesFor(savingsGoal(normalized, allocation.goalRef, day))) {
            if (item.poolId !== pool.id || item.inactive || item.needCents == null) continue;
            const take = Math.min(pinned, Math.max(0, item.needCents - item.savedCents));
            item.savedCents += take; pinned -= take;
          }
        }
        left -= encumbered;
        for (const item of Array.from(members.values()).sort(compare)) {
          if (item.inactive) continue;
          if (item.needCents == null || !item.date || item.trust === 'unknown') { poolKnown = false; reason ||= 'Unknown, ranged or undated protected requirements remain encumbering.'; break; }
          const take = Math.min(left, Math.max(0, item.needCents - item.savedCents));
          item.savedCents += take; left -= take;
        }
      }
      const observedCents = Math.max(0, savingsCents(observed?.observedCash, true) || 0);
      const assigned = Array.from(members.values()).reduce((sum, item) => sum + item.savedCents, 0);
      if (poolKnown && assigned > observedCents) {
        poolKnown = false; identityUnknown = true;
        reason ||= 'A pool allocation exceeds its observed available stock.';
      }
      for (const item of members.values()) { item.saved = poolKnown ? item.savedCents / 100 : null; claimed.add(item.key); }
      packetPools.push({ id: pool.id, accountId: pool.accountId, status: poolKnown ? 'ready' : 'unavailable',
        observedCash: observed?.observedCash ?? null, encumberedManual: encumbered / 100,
        deficit: Math.max(0, -(savingsCents(observed?.observedCash, true) || 0)) / 100, unallocated: poolKnown ? left / 100 : null });
    }
    const items = Array.from(byKey.values()).filter(item => claimed.has(item.key));
    if (identityUnknown) {
      for (const item of items) item.saved = null;
      for (const pool of packetPools) { pool.status = 'unavailable'; pool.unallocated = null; }
    }
    for (const row of rows) {
      const members = items.filter(item => row.members.includes(item.key));
      if (members.some(item => item.commitmentCost)) row.commitmentCost = aggregateCommitmentCost(members, day,
        savingsUnresolvedGroupTag(savingsTaggedTalliesFor(plan, day, currentPeriodActualsPacket(opts))?.tagged, row.key));
      row.saved = members.every(item => item.saved != null) ? members.reduce((sum, item) => sum + savingsCents(item.saved), 0) / 100 : null;
      row.needed = members.every(item => item.needCents != null) ? members.reduce((sum, item) => sum + item.needCents, 0) / 100 : null;
      if (row.needed == null && members.every(item => item.needed != null || item.neededRange)) row.neededRange = {
        min: members.reduce((sum, item) => sum + Math.round((item.needed ?? item.neededRange.min) * 100), 0) / 100,
        max: members.reduce((sum, item) => sum + Math.round((item.needed ?? item.neededRange.max) * 100), 0) / 100 };
    }
    const payments = items.filter(item => item.saved > 0 && !item.inactive && item.event).map(item => ({
      id: item.id, date: item.scheduledDate, requirement: item.needed, backed: item.saved,
      parts: [{ poolId: item.poolId, accountId: config.pools.find(pool => pool.id === item.poolId).accountId,
        goalKey: rows.find(row => row.members.includes(item.key))?.key, amount: item.saved }] }));
    return { status: reason ? 'unavailable' : 'ready', reason, stock, items, pools: packetPools, rows,
      basis: 'policy-derived-observed-backing', trust: reason ? 'unknown' : 'calculated', actualTransferred: null,
      funding: { status: reason ? 'unavailable' : 'ready', reason, asOf: day, revision: inventory.revision,
        source: 'Forecast.savingsDailyFunding', payments } };
  }

  // Planned identities survive independently of cash qualification. A unique
  // native expense retires at this inclusive future close in the plan only:
  // it is neither actual settlement nor evidence of funded/available money.
  // Undated and ambiguous unproved requirements remain visible. A dated
  // requirement that has elapsed (before asOf) is not re-listed here (PA-3);
  // it stays on the current period until settlement evidence exists.
  // One authority for a projected period's top-up (lead dispatch 2026-11-19):
  // the Budget's own selected-period funding, payPeriodViews[i].plannedCostFunding,
  // which the period waterfall prints. The Savings reprints of that same top-up
  // (the projected packet's proposal, allocations and row "This period", and the
  // payday lens) are read from it, never from a second cash-walk schedule. A
  // funding-gap period still publishes its capped contribution, so it is read
  // as the waterfall reads it. Anything else is withheld: no zero, no re-walk.
  // Whether a published payday schedule's first payday reprints the payday
  // lens's Budget top-up exactly: the same payday date, the same contribution
  // and the same named allocations, compared in cents.
  function savingsScheduleAgreesWithTopUp(schedule, topUp, period) {
    if (!schedule || schedule.status === 'unavailable') return true;
    const first = Array.isArray(schedule.paydays) ? schedule.paydays[0] : null;
    if (!topUp || !topUp.ready || !first || !period || first.payday !== period.start) return false;
    if (savingsCents(first.contribution) !== savingsCents(topUp.contribution)) return false;
    const parts = list => new Map((Array.isArray(list) ? list : [])
      .filter(part => part && savingsCents(part.amount) > 0).map(part => [part.id, savingsCents(part.amount)]));
    const a = parts(first.allocations), b = parts(topUp.allocations);
    return a.size === b.size && [...a].every(([id, cents]) => b.get(id) === cents);
  }
  // A payday schedule whose payday detail is withheld: its payday rows and its
  // gap are removed, so nothing prints a payday figure the Budget did not
  // publish. Its costs, groups, status and as-of stay: the current backing
  // they carry (Protected now) is not the payday top-up, and the publication
  // validator still checks the schedule.
  function savingsScheduleWithheld(schedule, reason) {
    return { ...schedule, paydays: [], gap: null, paydayReason: reason };
  }
  function savingsProjectedTopUp(view) {
    const funding = view && view.funding;
    const withheld = reason => ({ ready: false, contribution: null, allocations: [], remaining: null,
      trust: 'unknown', gap: null, reason });
    if (!funding || (funding.status !== 'ready' && funding.status !== 'funding-gap')) {
      return withheld(funding && typeof funding.reason === 'string' && funding.reason
        ? funding.reason : 'This selected period has no qualified projected top-up.');
    }
    if (funding.start !== view.start || funding.end !== view.end
        || (funding.trust !== 'calculated' && funding.trust !== 'estimated') || !Array.isArray(funding.items)) {
      return withheld('The selected period funding does not qualify for this period.');
    }
    const total = savingsCents(funding.contribution);
    if (total == null) return withheld('The selected period funding has no qualified contribution.');
    const seen = new Set(), allocations = [];
    let sum = 0, remaining = 0;
    for (const item of funding.items) {
      const cents = item ? savingsCents(item.contribution) : null;
      const left = item ? savingsCents(item.remainingGap, true) : null;
      if (!item || typeof item.id !== 'string' || !item.id || seen.has(item.id) || cents == null || left == null) {
        return withheld('The selected period funding items do not qualify.');
      }
      seen.add(item.id);
      sum += cents;
      remaining += Math.max(0, left);
      if (cents > 0) allocations.push({ id: item.id, label: item.label, amount: cents / 100 });
    }
    if (sum !== total) return withheld('The selected period funding items do not close to its contribution.');
    return { ready: true, contribution: total / 100, allocations, remaining: remaining / 100,
      trust: funding.trust, gap: funding.gap || null, reason: null };
  }

  function savingsPlannedRequirements(funding, events, asOf, period) {
    const all = [...funding.backing.items, ...funding.unresolved];
    const counts = new Map();
    for (const item of all) counts.set(item.key, (counts.get(item.key) || 0) + 1);
    const items = all.filter(item => {
      if (item.paymentStatus === 'paid' && item.paidOn < period.start) return false;
      // PA-3 (Decision 1): a dated requirement that has already elapsed is
      // not re-listed in later projected periods. It stays on the current
      // period as unpaid until settlement evidence exists; the closing-basis
      // gate for unpaid past requirements is unchanged.
      if (savingsDate(item.date) && item.date < asOf) return false;
      if (counts.get(item.key) !== 1 || !savingsDate(item.date)
          || item.date > period.end || savingsCents(item.needed) == null) return true;
      const matches = events.filter(e => e.id === item.id && e.date === item.date
        && ['commitment', 'bill', 'reserve'].includes(e.kind));
      return matches.length !== 1 || savingsCents(-matches[0].amount) !== savingsCents(item.needed);
    }).map(item => ({ ...item, saved: null, savedTrust: 'unknown', actualSaved: null,
      contribution: null, forecastSaved: null, forecastContribution: null, ...savingsStillToFund(item.needed, null) }));
    const rows = funding.rows.filter(row => row.members.some(key => items.some(i => i.key === key))).map(row => {
      const members = row.members.filter(key => items.some(i => i.key === key));
      const selected = members.map(key => items.find(i => i.key === key));
      const needed = selected.every(i => savingsCents(i.needed) != null)
        ? selected.reduce((sum, i) => sum + savingsCents(i.needed), 0) / 100 : null;
      const result = { ...row, members, label: selected.length === 1 ? selected[0].label : row.label,
        needed, saved: null, savedTrust: 'unknown', thisPeriod: null, thisPeriodTrust: 'unknown',
        remainingThisPeriod: null, actualContribution: null, forecastSaved: null, forecastContribution: null,
        ...savingsStillToFund(needed, null) };
      if (row.commitmentCost) result.commitmentCost = aggregateCommitmentCost(selected, asOf);
      delete result.neededRange;
      if (needed == null && selected.every(i => savingsCents(i.needed) != null || i.neededRange)) result.neededRange = {
        min: selected.reduce((sum, i) => sum + Math.round((i.needed ?? i.neededRange.min) * 100), 0) / 100,
        max: selected.reduce((sum, i) => sum + Math.round((i.needed ?? i.neededRange.max) * 100), 0) / 100 };
      return result;
    });
    return { source: 'Forecast.recommend.savingsFunding', basis: 'planned-requirements-after-period-close',
      asOf, start: period.start, end: period.end, currency: 'CAD', items, rows, actualSaved: null,
      actionPermission: 'not-granted', moneyMovementPermission: 'not-granted' };
  }

  // Owner's closing Savings ledger, qualified by the incumbent Budget walk.
  // Operating carry is never an addition to this headline. Full goal costs
  // debit once; negative diagnostics are not publishable bank balances.
  function savingsClosingProjection(funding, context, asOf) {
    const result = new Map();
    const periods = (context?.periods || funding.periodViews || []).filter(p => p.end >= asOf);
    const hold = reason => {
      for (const p of periods) result.set(p.end, { status: 'unavailable', reason,
        stock: null, items: [], rows: [], actualSaved: null, trust: 'unknown', start: p.start, end: p.end,
        asOf, currency: 'CAD', source: 'Forecast.recommend.savingsFunding',
        actionPermission: 'not-granted', moneyMovementPermission: 'not-granted' });
      return result;
    };
    const planning = context?.currentPlanning;
    // Decision 1 (owner 2026-10-29): under a movement-only hold the same
    // conserved walk runs from the dated REPORTED balance and each close is
    // published as a named estimate. Verified backing stays withheld.
    const reported = funding.stock?.reportedStock;
    const movementBasis = ['reported-balance-movement-hold', 'reported-balance-movement-and-card-matching']
      .includes(planning?.estimateBasis);
    const estimate = funding.backing.status !== 'ready' && movementBasis
      && reported?.status === 'ready' && savingsDate(reported.balanceThrough || reported.checkedAsOf);
    // PA-4a-2b: a card-matching estimate needs the Budget walk built from the
    // same card-corrected allowance; either side alone holds.
    const cardBasis = ['card-matching-unresolved', 'reported-balance-movement-and-card-matching']
      .includes(planning?.estimateBasis);
    if (planning?.status === 'ready' && context?.sim && (cardBasis !== (context?.estimateBasis === 'card-matching-unresolved')
        || cardBasis && (!Number.isSafeInteger(planning.cardRemainingHouseholdCents)
          || planning.cardRemainingHouseholdCents !== context.cardRemainingHouseholdCents))) {
      return hold('The card-matching estimate and the Budget cash walk do not share one remaining household allowance.');
    }
    if (funding.allocationMode !== 'combined' || (funding.backing.status !== 'ready' && !estimate)
        || planning?.status !== 'ready') return hold(planning?.reason || funding.period.reason || funding.backing.reason
          || 'Current-period receipt inclusion is not proved; a remaining surplus cannot be added to reported savings.');
    if (context.openingQualified !== true || !context.sim || !['calculated', 'estimated'].includes(context.trust))
      return hold('The native Budget cash walk is unavailable.');
    const { sim, through } = context;
    const stock = savingsCents(estimate ? reported.amount : funding.stock.amount),
      floor = savingsCents(simulationCashFloor(sim), true);
    if (stock == null || floor == null)
      return hold('Reported stock, remaining current-period receipt evidence or cash floor is unavailable.');
    const items = funding.backing.items;
    if (funding.unresolved.length || items.some(i => savingsCents(i.needed) == null || !savingsDate(i.date)))
      return hold('A required Savings amount or planning date is unavailable.');
    const reliefIndex = context.reliefIndex !== undefined ? context.reliefIndex
      : settlementReliefIndex(context.settlementEvidence, asOf);
    const events = [];
    for (const item of items.filter(i => i.date <= through)) {
      const matches = sim.events.filter(e => e.id === item.id && e.date === item.date
        && ['commitment', 'bill', 'reserve'].includes(e.kind));
      // Full relief deliberately emits no future expense. Reuse the same
      // effective settlement judgement, bound to one original commitment;
      // zero alone, missing evidence or an ambiguous identity cannot excuse
      // the native-expense match. The reported stock already includes paid
      // transactions, so there is no second draw to put into this ledger.
      if (!matches.length && savingsCents(item.needed) === 0) {
        const sources = (context.plan?.commitments || []).filter(row => row?.id === item.id);
        const competing = [...(context.plan?.bills || []), ...(context.plan?.budget?.categories || [])]
          .some(row => row?.id === item.id);
        const source = sources.length === 1 && !competing
          && commitmentCashDate(sources[0]) === item.date ? sources[0] : null;
        const relief = settlementRowRelief(reliefIndex, source, savingsCents(commitmentNeed(source)));
        if (relief && !relief.uncertain && relief.linkedPaidCents > 0 && relief.remainingCents === 0) continue;
      }
      if (matches.length !== 1 || savingsCents(-matches[0].amount) !== savingsCents(item.needed))
        return hold('A Savings requirement has no unique matching native expense.');
      const e = matches[0], seeded = e.reserveFunding ? savingsCents(e.reserveFunding.amount) : 0;
      if (seeded == null) return hold('A native Savings payment has unavailable cents.');
      events.push({ key: item.key, id: item.id, date: cashWalkDate(e, asOf),
        amount: savingsCents(item.needed), seeded });
    }
    if (sim.events.some(e => e.reserveFunding && !events.some(p => p.id === e.id && p.date === cashWalkDate(e, asOf))))
      return hold('A native reserve draw cannot be located uniquely in this Savings pot.');
    const days = sim.daily.filter(d => d.date <= through);
    if (!days.length || days.at(-1).date !== through || days.some(d => savingsCents(d.balance, true) == null))
      return hold('The native closing cash path is incomplete.');
    const transfers = new Map();
    // This is an allocation ledger, not physical withdrawal routing. Debit
    // each full native cost, including its unbacked portion, and retain signed
    // deficits. The native household total supplies the operating residual;
    // it is not a source of additional Savings contributions.
    // Owner direction 2026-10-14: a period's eligible surplus moves into this
    // ledger on the FOLLOWING payday (the next period's start), in full.
    // Nothing is retained in Bills for future operating need, and the ledger
    // never pays a routine Bills deficit: operating keeps its signed balance
    // and the close publishes the shortfall for the owner to act on.
    // S1 (2026-10-14, via Atlas): for future periods the eligible amount is
    // the Budget waterfall's published paydaySweep — the period's full
    // positive available Bills remainder, inherited opening cash included —
    // consumed unchanged here, so this ledger and the Budget opening that
    // deducted the same sweep agree by construction.
    const walk = (selectedTransfers) => {
      let pot = stock, sent = 0, draws = 0, restored = 0, nativeStockDrawn = 0;
      const paid = new Set(), daily = [], payments = [];
      for (const day of days) {
        for (const payment of events.filter(p => p.date === day.date)) {
          const draw = payment.amount;
          pot -= draw; draws += draw; restored += draw - payment.seeded;
          nativeStockDrawn += payment.seeded; paid.add(payment.key);
          payments.push({ ...payment, draw });
        }
        const addition = selectedTransfers.get(day.date) || 0;
        pot += addition; sent += addition;
        // The source walk deliberately excludes today's/elapsed unreceived
        // salary. In this hypothetical scenario it arrives by this cycle's
        // close, without becoming an observed receipt or usable cash today.
        const forecastIncome = day.date >= planning.end ? planning.unreceivedCents : 0;
        const native = savingsCents(day.balance, true) + forecastIncome;
        const operating = native - sent + restored;
        if (![pot, sent, draws, operating, nativeStockDrawn].every(Number.isSafeInteger)
            || !Number.isSafeInteger(operating + pot) || !Number.isSafeInteger(native + stock - nativeStockDrawn)
            || operating + pot !== native + stock - nativeStockDrawn) return null;
        // The qualified path is native cash bounded by the conserved
        // household total, preventing reuse of stock consumed by goal costs.
        // It is diagnostic only: a Bills shortfall no longer withholds or
        // draws on this ledger.
        const qualifiedCash = Math.min(native, operating + Math.min(0, pot));
        if (!Number.isSafeInteger(qualifiedCash)) return null;
        daily.push({ date: day.date, pot, operating, sent, draws, deficitCoverage: 0, qualifiedCash, paid: new Set(paid) });
      }
      return { daily, payments };
    };
    let path = walk(transfers);
    if (!path) return hold('The Savings ledger cannot conserve supported cash cents.');
    // Pot state at the previous period's close (the opening stock before the
    // first period): the baseline for how much of an arrived sweep a due goal
    // has already consumed (Systems Review 2026-10-14, PR #616 finding 2).
    let priorClose = { pot: stock, draws: 0 };
    const ordered = [...periods].sort((a,b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
    for (const [index, period] of ordered.entries()) {
      if (period.end > through) continue;
      const current = period.start <= asOf;
      let overlap = 0;
      for (const payment of events.filter(p => p.date >= (current ? asOf : period.start) && p.date <= period.end)) {
        const deducted = (period.bills || []).filter(b => b.id === payment.id && b.date === payment.date
          && billBelongsOnPaydayWaterfall(b, period.openingAsOf, period.openingSource));
        if (deducted.length > 1) return hold('A goal cost has ambiguous native Budget deductions.');
        if (deducted.length) {
          const cents = savingsCents(deducted[0].planned != null ? deducted[0].planned : deducted[0].amount);
          if (cents == null) return hold('A goal cost has an unavailable native Budget deduction.');
          overlap += cents;
        }
      }
      // Budget already deducts annual goal bills. Restore that exact deduction
      // to the pre-goal quota, then debit the full cost once in this ledger.
      // Qualified opening and matched receipt/transfer evidence locate amounts
      // already in Savings. The remaining current-period PLANNING surplus is
      // independent of today's transfer capacity and later operating needs.
      const net = current ? planning.netCents : savingsCents(period.balanceAfterDeductions, true);
      const saved = current ? planning.savedCents : 0;
      const transferred = current ? planning.transferredCents : 0;
      if ([net, saved, transferred].some(n => n == null) || !Number.isSafeInteger(overlap))
        return hold('A native period surplus or receipt inclusion is unavailable.');
      // S1: a future period's sweep is the single figure the Budget
      // waterfall published on the period (paydaySweep — its full positive
      // available remainder, inherited opening cash included), so Savings
      // credits the sweep the Budget opening deducted; the two
      // publications cannot disagree.
      // S1 repair (Systems Review 2026-10-15, PR #620 blockers 1 and 1b):
      // on the published-sweep path the credit is the published sweep
      // exactly — no overlap added and no operating cap applied here.
      // The waterfall's remainder now restores the goal-bill overlap
      // itself (the ledger still debits the full goal cost once, below),
      // and the chain seed is net of the current period's boundary
      // credit, so the walk's operating position at this close equals
      // the remainder the sweep was published from. Adding the overlap or
      // re-capping here (the pre-repair shape) made the accepted credit
      // differ from the sweep Budget had already published and consumed,
      // and the discrepancy changed the next sweep basis. Unknown Bills
      // now withholds the dependent closes; net surplus is not a fallback.
      // Current-period expected salary remains a hypothetical planning input;
      // matched received/transferred amounts are already in the observed pot.
      // PA-4a-2b: under the card-matching estimate the published sweep is
      // withheld; the close reads the typed estimated sweep beside it.
      const sweepValue = cardBasis ? period.cardMatchingEstimate?.trust === 'estimated'
        && period.cardMatchingEstimate.paydaySweep : period.paydaySweep;
      const publishedSweep = typeof sweepValue === 'number'
        ? savingsCents(sweepValue) : null;
      if (!current && (publishedSweep == null || (context.livePayday && !transfers.has(period.start)))) {
        for (const dependent of ordered.slice(index)) result.set(dependent.end, {
          status: 'unavailable', reason: 'The shared Bills sweep is unavailable.',
          stock: null, items: [], rows: [], actualSaved: null, trust: 'unknown',
          start: dependent.start, end: dependent.end, asOf, currency: 'CAD',
          source: 'Forecast.recommend.savingsFunding', actionPermission: 'not-granted',
          moneyMovementPermission: 'not-granted' });
        return labelEstimates();
      }
      let eligible = current && publishedSweep == null && !context.livePayday ? net + overlap - saved - transferred
        : publishedSweep;
      const unknownTransfer = current && context.livePayday && eligible == null;
      if (!unknownTransfer && !Number.isSafeInteger(eligible)) return hold('A native period surplus is unavailable.');
      if (!unknownTransfer) eligible = Math.max(0, eligible);
      // Future periods consume the published S1 sweep unchanged. Owner
      // 2026-10-16: the current PLANNING contribution does not inherit the
      // bank-transfer cash-floor cap. Negative net remains in the operating
      // walk and signed diagnostics; it never authorizes a reverse transfer.
      const preClose = path.daily.find(d => d.date === period.end);
      if (!preClose) return hold('The selected native closing date is unavailable.');
      // The full eligible surplus sweeps on the next period's payday (its
      // start date), never at this period's own close and never reduced by a
      // later period's operating need. Future income is never used before it
      // lands: the sweep is this period's own settled surplus only.
      const next = ordered[index + 1];
      if (next && next.start > period.end && !unknownTransfer) transfers.set(next.start, eligible);
      path = walk(transfers);
      if (!path) return hold('The Savings ledger cannot conserve supported cash cents.');
      const closing = path.daily.find(d => d.date === period.end);
      if (!closing) return hold('The selected native closing date is unavailable.');
      const previousClose = priorClose; priorClose = closing;
      const arrived = transfers.get(period.start) || 0;
      // #2485. Save just this period's conserved operating path for the
      // Budget assessment. The pot is never added to operating cash. The
      // next sweep is on a later day and cannot affect this slice. Do not
      // publish a path if a later reconciliation invalidates its close.
      // Savings may hypothesize an elapsed receipt at the close, but
      // operating cash cannot assume either its arrival or a recovery
      // date. A following sweep built on that hypothesis is unsupported.
      if (context.operatingPaths && !estimate && !cardBasis && (current || !planning.unreceivedCents)) {
        const opening = current ? savingsCents(sim.weeks?.[0]?.opening, true) : previousClose.operating - arrived;
        const periodDays = path.daily.filter(day => day.date >= period.start && day.date <= period.end);
        context.operatingPaths.set(period.end, {
          opening, sweep: arrived, floor,
          days: periodDays.map(day => ({ date: day.date, cents: day.operating
            - (day.date >= planning.end ? planning.unreceivedCents : 0) })),
          backingGap: periodDays.find(day => day.pot < 0)?.date || null,
        });
      }
      const nativeClosing = savingsCents(days.find(d => d.date === period.end).balance, true);
      const diagnostics = { signedSavings: closing.pot / 100, operatingResidual: closing.operating / 100,
        nativeOperatingCash: nativeClosing / 100, qualifiedOperatingCash: closing.qualifiedCash / 100,
        deficitCoverage: closing.deficitCoverage / 100, trust: 'estimated',
        currentPeriodSurplusDeficit: planning.netCents / 100 };
      if (closing.pot < 0) {
        result.set(period.end, { status: 'unavailable', stock: null, items: [], rows: [], actualSaved: null,
          trust: 'unknown', start: period.start, end: period.end, asOf, currency: 'CAD', diagnostics,
          source: 'Forecast.recommend.savingsFunding', actionPermission: 'not-granted', moneyMovementPermission: 'not-granted',
          gap: { date: period.end, shortBy: -closing.pot / 100, signedOperatingCash: nativeClosing / 100,
            signedSavings: closing.pot / 100, cashFloor: floor / 100, trust: 'estimated' },
          reason: 'Funding gap on ' + period.end + ': $' + (-closing.pot / 100).toFixed(2) + '.' });
        continue;
      }
      // A routine Bills shortfall inside this period is published, not
      // covered: the first day operating cash breaches its floor, with the
      // signed balance that day, rides on the ready close as its gap.
      const deficitDay = path.daily.find(d => d.date >= period.start && d.date <= period.end && d.operating < floor);
      const deficit = deficitDay ? { gap: { date: deficitDay.date, shortBy: (floor - deficitDay.operating) / 100,
        signedOperatingCash: deficitDay.operating / 100, cashFloor: floor / 100, trust: 'estimated' } } : {};
      const active = items.filter(i => !closing.paid.has(i.key)
        && !(i.paymentStatus === 'paid' && i.paidOn < period.start));
      const amounts = new Map(); let left = closing.pot;
      for (const item of active) { const amount = Math.min(left, savingsCents(item.needed)); amounts.set(item.key, amount); left -= amount; }
      const projectedItems = active.map(i => ({ ...withholdCommitmentCost(i, asOf), saved: null, forecastSaved: amounts.get(i.key) / 100,
        savedTrust: 'unknown', forecastTrust: 'estimated', ...savingsStillToFund(i.needed, amounts.get(i.key) / 100) }));
      const costs = active.map(i => ({ id: i.key, label: i.label, baseRequirement: savingsCents(i.needed) }));
      const beforeAddition = new Map(costs.map(c => [c.id, 0]));
      // Only the UNSPENT sweep can be attributed to remaining goals: draws
      // in this period consume prior funds first, and any draw beyond them
      // (including filling a prior negative pot) consumes the arrived sweep
      // before it can contribute. The non-sweep remainder at the close is
      // therefore max(0, prior pot - period draws) and never negative.
      const periodDraws = closing.draws - previousClose.draws;
      const unspent = Math.max(0, Math.min(arrived, closing.pot - Math.max(0, previousClose.pot - periodDraws)));
      serialFundingAllocations(costs, beforeAddition, closing.pot - unspent);
      const allocations = serialFundingAllocations(costs, beforeAddition, unspent).allocations;
      const rows = funding.rows.filter(r => r.members.some(key => amounts.has(key))).map(r => {
        const members = r.members.filter(key => amounts.has(key));
        return { ...withholdCommitmentCost(r, asOf), members, label: members.length === 1 ? active.find(i => i.key === members[0]).label : r.label,
          saved: null, savedTrust: 'unknown', forecastTrust: 'estimated',
          forecastSaved: members.reduce((sum,key) => sum + amounts.get(key), 0) / 100,
          needed: active.filter(i => members.includes(i.key)).reduce((sum,i) => sum + savingsCents(i.needed),0) / 100,
          neededTrust: r.neededTrust, forecastContribution: allocations.filter(a => members.includes(a.id))
            .reduce((sum,a) => sum + savingsCents(a.amount),0) / 100 };
      }).map(r => ({ ...r, ...savingsStillToFund(r.needed, r.forecastSaved) }));
      result.set(period.end, { status: 'ready', source: 'Forecast.recommend.savingsFunding',
        asOf, currency: 'CAD',
        nature: 'if-eligible-surplus-saved', cashBasis: 'opening-savings-plus-eligible-surplus-minus-goal-costs',
        trust: 'estimated', start: period.start, end: period.end,
        stock: closing.pot / 100, operatingCash: closing.operating / 100, diagnostics, ...deficit,
        contribution: arrived / 100, projectedContributions: closing.sent / 100,
        projectedDraws: closing.draws / 100, projectedDeficitCoverage: closing.deficitCoverage / 100, unallocated: left / 100,
        items: projectedItems, rows, allocations, actualSaved: null,
        actionPermission: 'not-granted', moneyMovementPermission: 'not-granted',
        reason: 'Forecast at period close. Each period\'s eligible surplus is swept into Savings on the following payday; routine Bills deficits are shown, not covered from Savings. Current-tail receipts are qualified separately; expenses occur once in the native cash walk.' });
    }
    return labelEstimates();
    // Every return of computed closes passes through here, so a ready close
    // never escapes its estimate labels (Codex P1 on #812: the missing-sweep
    // return below skipped them, for the movement estimate too).
    function labelEstimates() {
      if (estimate) {
        const balanceAsOf = reported.balanceThrough || reported.checkedAsOf;
        const assumptions = [
          'Starts from the reported Savings balance dated ' + balanceAsOf + '.',
          'An unqualified Savings movement may or may not already be included in that reported balance.',
          'The current-period sweep counts proven household transfers only.',
        ];
        for (const [end, row] of result) if (row.status === 'ready') result.set(end, { ...row,
          nature: 'reported-balance-estimate', balanceAsOf, assumptions, verifiedReason: planning.verifiedReason,
          reason: 'Estimated from the reported Savings balance dated ' + balanceAsOf
            + '. Verified backing is withheld: ' + planning.verifiedReason });
      }
      if (cardBasis) {
        // Never the clean nature: card purchases whose payment matching is
        // unconfirmed are funded from the household allowance, not as Bills cash
        // already spent. Atlas 6538656590 (7): until the sequenced consumer
        // recognises this nature, the published close stays unknown and the
        // typed estimate rides beside it, never as the close's own total.
        const cardAssumption = 'Card purchases whose payment matching is unconfirmed are funded from the remaining household allowance; card spending is not counted as Bills cash already spent.';
        // C1 (Atlas 6540253159): a computed negative-pot close (status
        // unavailable with a gap) carries money in its gap, diagnostics and
        // reason. It crosses the same boundary as a ready close.
        for (const [end, row] of result) if (row.status === 'ready' || row.gap) {
          const typed = { ...row,
            nature: estimate ? 'reported-balance-and-card-matching-estimate' : 'card-matching-estimate',
            estimateBasis: planning.estimateBasis, estimateReasons: planning.estimateReasons.slice(),
            assumptions: [...(row.assumptions || []), cardAssumption],
            verifiedReason: planning.verifiedReason,
            reason: (estimate ? row.reason + ' ' : '') + 'Card purchase matching is unconfirmed: '
              + planning.estimateReasons.at(-1) };
          result.set(end, { status: 'unavailable', stock: null, items: [], rows: [], actualSaved: null,
            trust: 'unknown', start: row.start, end: row.end, asOf, currency: 'CAD',
            source: 'Forecast.recommend.savingsFunding',
            actionPermission: 'not-granted', moneyMovementPermission: 'not-granted',
            estimateBasis: typed.estimateBasis, estimateReasons: typed.estimateReasons.slice(),
            // No amount crosses into the published reason.
            reason: 'The estimated close is withheld until card purchase matching is recognised here. Card purchase matching is unconfirmed: '
              + planning.estimateReasons.at(-1),
            cardMatchingEstimate: typed });
        }
      }
      return result;
    }
  }

  // Private current-period planning basis, reached only after the incumbent
  // reserve, original-opening, complete-movement and native Budget gates.
  // Receipt identity is evidence; the calendar's alreadyInCash flag alone is
  // not. No planned salary here becomes a posted receipt or transfer quota.
  function currentSavingsPlanningBasis(plan, day, facts) {
    const { current, packet, unique, opts, nativePeriodSurplus, nativeReceived,
      evidencedIncome, alreadySavedIncome, transferred } = facts;
    const unknown = reason => ({ status: 'unavailable', reason });
    if (![nativePeriodSurplus, nativeReceived, evidencedIncome, alreadySavedIncome, transferred]
      .every(Number.isSafeInteger)) return unknown('Current planning cents are unavailable.');
    const represented = representedKeySet(plan, opts, day);
    const used = new Set();
    let earlyReceived = 0;
    let unreceivedCents = 0, calendarReceivedWithoutReceipt = 0, matchedIncome = 0;
    for (const row of current.income || []) {
      const amount = savingsCents(row.amount);
      if (amount == null || !savingsDate(row.date)) return unknown('Current planning income is unavailable.');
      if (!amount) continue;
      // A live cash omission is not a cancellation of supported planned
      // salary. Only these two receipt-unproved states may remain forecast;
      // unsupported income authority and claimed receipt ambiguity still hold.
      if ((row.notReliedUpon || row.settlement === 'not-relied-upon')
          && !['same-day-inbound-unproven', 'elapsed-inbound-unproven'].includes(row.notReliedUponReason)) {
        return unknown('Current planning income authority is unavailable.');
      }
      const actuals = (packet.representedActuals || []).filter(r => r.id === row.id && r.date === row.date);
      const ids = new Set((row.recon || []).map(r => String(r.id)));
      for (const actual of actuals) if (actual.transactionId != null) ids.add(String(actual.transactionId));
      const receipts = Array.from(ids).map(id => unique.get(id));
      if (receipts.some(tx => !tx || tx.pending !== false || tx.amount >= 0
          || tx.savingsPostingEvidence !== 'posted')) return unknown('A current income receipt has incomplete inclusion evidence.');
      if (receipts.length) {
        const received = receipts.reduce((sum, tx) => sum - savingsCents(tx.amount, true), 0);
        if (!Number.isSafeInteger(received) || received !== amount
          || receipts.some(tx => used.has(String(tx.id)))) return unknown('Current income receipt identity is ambiguous.');
        receipts.forEach(tx => used.add(String(tx.id)));
        // This receipt belongs to the payday being planned but was posted
        // before it. Bills stock already includes the cash. Reconcile only
        // this row, never widen the posting window or change funding evidence.
        if (row.id === 'payroll' && receipts.some(tx => tx.date < current.start)) {
          const read = packet.transactionWindow;
          const leg = actuals.length === 1 && lookup.qualifiedEarlyPayrollLeg(row, actuals[0], packet);
          if (!leg || leg.account !== BILLS_ACCOUNT_ID || receipts.length !== 1
              || row.date !== current.start || row.settlement !== 'represented' || row.alreadyInCash !== true
              || read?.complete !== true || read.hasMore !== false || read.truncated !== false
              || !savingsDate(read.startDate) || read.startDate > leg.date || read.endDate !== day
              || leg.date < packet.coverageStart || packet.coverageThrough !== day
              || received !== -leg.cents || savingsCents(row.actual, true) !== leg.cents
              || !txMatchesScheduledIncome(receipts[0], plan, opts) || isInternalHouseholdTransfer(receipts[0])) {
            return unknown('Early payroll inclusion is unproved.');
          }
          earlyReceived += received;
        }
        matchedIncome += received;
      } else if (row.date <= day) {
        if (actuals.length || represented.has(row.id + '@' + row.date)
            || row.settlement === 'represented'
            || !(plan.income || []).some(stream => stream.id === row.id)) {
          return unknown('Current income inclusion in the opening or reported Savings is unproved.');
        }
        // H2-1b: a held early credit is this occurrence's cash (calendarIncomeSections, earlyReceiptLegs). The part
        // its legs provably hold inside current Bills stock (the stock seed the period close reads) is already in the
        // walk's cash, so it is not unreceived again; an unproven leg withholds the basis, as it withholds the close
        // (earlyReceiptLegMembership). The same membership reader as the close (earlyReceiptSeedOverlap), so the
        // boundary credit and the close agree.
        let held = 0;
        if (Array.isArray(row.earlyReceiptLegs) && row.earlyReceiptLegs.length) {
          const overlap = earlyReceiptSeedOverlap(row, { kind: 'stock', asOf: day, accounts: [BILLS_ACCOUNT_ID],
            reconciled: false });
          if (overlap.unproven) return unknown('A held early income credit is not proven inside current cash.');
          held = savingsCents(overlap.inside);
          if (held == null || held < 0 || held > amount) return unknown('A held early income credit does not reconcile.');
        }
        unreceivedCents += amount - held;
        if (row.alreadyInCash === true || ['represented', 'opening'].includes(row.settlement))
          calendarReceivedWithoutReceipt += amount;
      }
    }
    const planningReceipts = evidencedIncome + earlyReceived;
    if (!Number.isSafeInteger(planningReceipts) || matchedIncome !== planningReceipts
        || nativeReceived - planningReceipts !== calendarReceivedWithoutReceipt
        || ![unreceivedCents, matchedIncome, calendarReceivedWithoutReceipt].every(Number.isSafeInteger)) {
      return unknown('Current income and receipt inclusion do not reconcile.');
    }
    return { status: 'ready', start: current.start, end: current.end,
      netCents: nativePeriodSurplus, savedCents: alreadySavedIncome,
      transferredCents: transferred, unreceivedCents };
  }

  // Replacement funding packet only. An observation/earmark is never transfer
  // evidence; no canonical history, observations or real money are changed.
  function savingsDailyFunding(plan, debts, asOf, opts, planningContext) {
    plan = savingsPlanAt(plan, asOf, opts);
    opts = { ...(opts || {}), debts: Array.isArray(debts) ? debts : [] };
    const day = financialDate(asOf), derived = savingsDailyBackingContexts.get(plan) || savingsPolicyBacking(plan, day, opts);
    const links = savingsLinkPublication(plan, day, currentPeriodActualsPacket(opts));
    const shell = { source: 'Forecast.savingsDailyFunding', asOf: day, currency: 'CAD',
      actionPermission: 'not-granted', moneyMovementPermission: 'not-granted', stock: derived.stock,
      backing: { status: derived.status, reason: derived.reason, basis: derived.basis, trust: derived.trust,
        actualTransferred: null, pools: derived.pools,
        items: derived.items.map(({ needCents, savedCents, event, rank, ...item }) => ({ ...item, ...savingsStillToFund(item.needed, item.saved) })),
        unallocated: derived.unallocated ?? null },
      ...(derived.goalAllocation ? { goalAllocation: derived.goalAllocation } : {}),
      allocationDescription: derived.goalAllocation?.status === 'ready'
        ? 'Latest reported balances checked ' + derived.goalAllocation.checkedAsOf + ', with balance dates '
          + [...new Set(derived.goalAllocation.balanceDates.map(row => row.date))].sort().join(' / ')
          + ', allocated by due date. Payment backing is qualified separately.'
        : derived.basis === 'policy-derived-combined-observed-backing'
        ? derived.goalAllocation?.reason || derived.allocationDescription || 'Goal allocation requires validated dated reported Savings balances.'
        : 'Historical allocation policy applies to the dated pool evidence.',
      unresolved: (derived.unresolved || []).map(({ needCents, savedCents, event, rank, ...item }) => ({ ...item, ...savingsStillToFund(item.needed, item.saved) })),
      // Decision 2: every published goal row carries Still to fund beside its
      // Saved, whether the packet is ready or withheld.
      rows: (derived.rows || []).map(row => savingsLinkRow({ ...row, ...savingsStillToFund(row.needed, row.saved) }, links)) };
    // PA-4a-2b: once an eligible card-matching hold is admitted below, the
    // published packet keeps the incumbent card reason on every later return.
    let heldReason = null;
    const unknown = reason => (reason = heldReason || reason, { ...shell, status: 'unavailable', reason,
      period: { status: 'unavailable', reason, entitlement: null, transferred: null,
        remainingEntitlement: null, availableNow: null, proposal: null, unassigned: null, actualSaved: null } });
    const income = incomeReconciliationState(plan, day);
    if (income.status === 'unavailable') return unknown(income.reason);
    // Decision 1: under a movement-only hold the published packet stays
    // unavailable exactly as before; the remaining gates still run so a
    // private ESTIMATED current-period planning basis can feed future
    // reported-balance estimates. Every other hold returns here unchanged.
    const movementEstimate = derived.status !== 'ready' && derived.holdKind === 'movement-qualification'
      && derived.goalAllocation?.status === 'ready';
    if (derived.status !== 'ready' && !movementEstimate) return unknown(derived.reason);
    if (derived.funding.status !== 'ready' && !movementEstimate) return unknown(derived.funding.reason);
    if (derived.pools.some(pool => pool.deficit > 0)) return unknown('Negative savings stock remains a protected deficit.');
    if (plan.opening?.asOf !== day || opts.operatingPlan === 'unavailable') return unknown('A matching available operating opening is required.');
    // Ordinary protected costs may not belong to a Savings pool. Their
    // unresolved inputs still constrain every new operating contribution.
    const scheduled = scheduledAmountState(plan, day, knowledgeHorizon(plan, day, opts).end, opts);
    if (scheduled.status === 'unavailable') return unknown(scheduled.reason);
    const cashRows = plan.startingCash?.breakdown;
    const trustedCash = row => savingsCents(row.value, true) != null && row.unknown !== true
      && [row.confidence, row.status].every(tag => tag == null || ['verified', 'confirmed', 'calculated', 'estimated'].includes(tag))
      && (row.evidenceDate == null || financialDate(row.evidenceDate) === day);
    if (!Array.isArray(cashRows) || HOUSEHOLD_CHEQUING_IDS.some(id => {
      const rows = cashRows.filter(row => row?.id === id);
      return rows.length !== 1 || !trustedCash(rows[0]);
    })) return unknown('Both operating cash balances require unique current cents evidence.');
    if (opts.observedCash || opts.operatingPlan === 'live') {
      const observed = opts.observedCash;
      if (!observed || observed.complete !== true || financialDate(observed.asOf) !== day
          || !Array.isArray(observed.accounts) || HOUSEHOLD_CHEQUING_IDS.some(id => {
            const matches = observed.accounts.filter(row => row?.id === id);
            return matches.length !== 1 || !trustedCash(matches[0]) || financialDate(matches[0].evidenceDate) !== day
              || savingsCents(matches[0].value, true) !== savingsCents(cashRows.find(row => row.id === id).value, true);
          })) return unknown('Current observations do not uniquely back both operating openings.');
    }
    const cycle = spendingCycle(plan, day), packet = currentPeriodActualsPacket(opts);
    if (!cycle || !packet || packet.observationAsOf !== day || packet.currency != null && String(packet.currency).toUpperCase() !== 'CAD'
        || !savingsDate(packet.coverageStart) || packet.coverageStart > cycle.start
        || !savingsDate(packet.coverageThrough) || packet.coverageThrough < day
        || !coverageEvidenceComplete(packet.transactionCoverage, packet)
        || !coverageEvidenceComplete(packet.pendingCoverage, packet) || !Array.isArray(packet.transactions)
        || !Array.isArray(packet.representedActuals)) return unknown('Explicit complete current-cycle cash and transaction evidence is required.');
    const allowedRoles = ['household-cash', 'household-reserve', 'revolving-credit', 'household-external'];
    const diagnosticRoles = [...allowedRoles, 'heloc', 'mortgage', 'unmapped'];
    const rowUnavailable = (tx, code) => ({
      ...unknown('A transaction has unavailable date, currency, amount or account identity.'),
      // Assistant-only status diagnostic. Never place row fields or raw role
      // text here, and leave the ordinary funding/period wording as it was.
      transactionDiagnostic: code + ':' + (diagnosticRoles.includes(tx?.accountRole) ? tx.accountRole : 'unknown'),
    });
    const unique = new Map();
    const rowCounts = new Map(), groupChildren = new Map(), groupHeaders = new Set();
    const isAccountlessGroup = tx => tx?.accountRole === 'unmapped' && tx.isGroup === true && tx.isLedgerGroup === true;
    if (packet.transactions.some(tx => isAccountlessGroup(tx) || tx?.savingsItemMarkersAbsent === true)) for (const tx of packet.transactions) {
      if (tx?.id != null) {
        const id = String(tx.id);
        rowCounts.set(id, (rowCounts.get(id) || 0) + 1);
      }
      if (tx?.parentId != null) {
        const id = String(tx.parentId);
        if (!groupChildren.has(id)) groupChildren.set(id, []);
        groupChildren.get(id).push(tx);
      }
    }
    for (const tx of packet.transactions) {
      if (!tx || tx.id == null || tx.id === '') return rowUnavailable(tx, 'row-identity-unavailable');
      if (!savingsDate(tx.date) || tx.date > day) return rowUnavailable(tx, 'row-date-unavailable');
      if (savingsCents(tx.amount, true) == null) return rowUnavailable(tx, 'row-amount-unavailable');
      if (typeof tx.currency !== 'string' || tx.currency.toUpperCase() !== 'CAD') return rowUnavailable(tx, 'row-currency-unavailable');
      const id = String(tx.id), prior = unique.get(id);
      const aliases = [tx.atlasAccountId, tx.accountId, tx.account];
      const identity = tx.atlasAccountId || tx.accountId || tx.account;
      // With complete observer coverage, an unmapped ledger group can only
      // be a header for the full, independently mapped child roster. Keep it
      // for Budget group context, but do not treat it as another movement.
      const children = groupChildren.get(id);
      if (isAccountlessGroup(tx)
          && tx.groupMembersIncomplete !== true && tx.parentId == null && rowCounts.get(id) === 1
          && aliases.every(account => account == null) && children?.length
          && children.every(child => child.id != null && child.id !== '' && rowCounts.get(String(child.id)) === 1
            && child.isGroup !== true && child.accountRole !== 'unmapped')
          && children.reduce((sum, child) => sum + (savingsCents(child.amount, true) ?? NaN), 0) === savingsCents(tx.amount, true)) {
        groupHeaders.add(id);
        unique.set(id, tx);
        continue;
      }
      // A proved debt-side interest posting is not an operating/reserve
      // movement. Keep it in the packet; waive only this Savings role veto.
      const independentHelocInterest = tx.accountRole === 'heloc' && identity === 'heloc'
        && aliases.every(account => account == null || account === identity)
        && !derived.pools.some(pool => pool.accountId === identity) && rowCounts.get(id) === 1 && !children?.length
        && tx.helocFinanceChargeIdentity === true && tx.savingsItemMarkersAbsent === true
        && savingsCents(tx.amount, true) > 0 && tx.currency.toUpperCase() === 'CAD'
        && tx.pending === false && tx.savingsPostingEvidence === 'posted'
        && !tx.coverageCurrencyConflict && !tx.pendingPostedDuplicate && !tx.pendingPostedAmbiguous
        && !tx.isGroup && !tx.isLedgerGroup && tx.parentId == null
        && !tx.recurringId && !tx.representedBill && !tx.billVerifiedNote
        && !tx.isIncome && !tx.externalCashDeposit && !tx.cashWithdrawalIdentity && !tx.kindHint && !tx.cardPaymentIdentity && !tx.cardPaymentDestination
        && !tx.cardPaymentNoteDestination && !tx.minimumCategoryDebt && !tx.provedPayerReceipt
        && !tx.payingSideCardPaymentKind && !tx.internalTransferIdentity && !tx.tfrReference
        && !tx.tfrDirection && !tx.bankTfrReceipt && !isInternalHouseholdTransfer(tx)
        && !links?.evidence.some(item => item.transactionRef === id);
      if (independentHelocInterest) {
        unique.set(id, tx);
        continue;
      }
      if (!allowedRoles.includes(tx.accountRole)) {
        return rowUnavailable(tx, isAccountlessGroup(tx) ? 'row-group-unproven' : 'row-role-unavailable');
      }
      // The observer emits household-external rows with null aliases. Only that
      // explicit role may omit identity; it stays external and gains none.
      const externalWithoutAlias = tx.accountRole === 'household-external'
        && aliases.every(account => account == null || account === '');
      if (!identity && !externalWithoutAlias || aliases.some(account => account != null
          && account !== '' && String(account) !== String(identity))) return unknown('Transaction account aliases are missing or contradictory.');
      const operating = !externalWithoutAlias && HOUSEHOLD_CHEQUING_IDS.includes(String(identity));
      const reserve = !externalWithoutAlias && derived.pools.some(pool => pool.accountId === String(identity));
      if (operating && tx.accountRole !== 'household-cash'
          || reserve && !['household-cash', 'household-reserve'].includes(tx.accountRole)
          || ['household-cash', 'household-reserve'].includes(tx.accountRole) && !operating && !reserve) {
        return unknown('A cash location has contradictory or unconfigured household purpose.');
      }
      if (prior && JSON.stringify(prior) !== JSON.stringify(tx)) return unknown('Repeated transaction identity has contradictory evidence.');
      unique.set(id, tx);
    }
    opts = { ...opts, currentPeriodActuals: { ...packet, transactions: Array.from(unique.values()) } };
    const snapshot = establishPaydaySnapshot(plan, cycle.start, opts);
    if (!snapshot) return unknown('No original payday cash observation supports the cycle bridge.');
    let bridgedCash = savingsCents(snapshot.opening, true);
    const bridgePacket = { transactions: Array.from(unique.values()) };
    for (const tx of unique.values()) if (tx.date >= cycle.start && tx.date <= day && tx.pending !== true
        && HOUSEHOLD_CHEQUING_IDS.includes(String(tx.atlasAccountId || tx.accountId || tx.account))
        // Same qualified parent exclusion as postedAccountMovements: a
        // split group parent is skipped only when matching children
        // exist in the packet; otherwise the parent counts itself.
        && !skipSplitParent(tx, bridgePacket)) {
      bridgedCash -= savingsCents(tx.amount, true);
    }
    if (!Number.isSafeInteger(bridgedCash) || bridgedCash !== savingsCents(spendableHouseholdCash(plan), true)) {
      return unknown('The original payday opening and posted operating legs do not reconcile to current cash.');
    }
    const transfers = householdInternalMovements(plan, opts);
    const paired = new Set(transfers.flatMap(t => [t.sourceTransactionId, t.destinationTransactionId]));
    if (opts.currentPeriodActuals.transactions.some(tx => tx.date >= cycle.start && !groupHeaders.has(String(tx.id))
      && (isInternalHouseholdTransfer(tx) && !isTdCardPaymentIdentity(tx)
        && (!paired.has(String(tx.id)) || tx.pending === true)
        // OD-089: a sorted pending item charge from a Savings pool account is the item's
        // paid evidence (and counted out of the pot once), not an encumbering cash movement.
        || tx.accountRole === 'household-cash' && tx.pending === true
          && !(derived.pools.some(pool => pool.accountId === String(tx.atlasAccountId || tx.accountId || tx.account))
            && savingsSortedPendingCharge(tx, plan, packet))))) return unknown('A pending or unmatched household transfer/cash movement remains encumbering.');
    if (transfers.some(t => t.date >= cycle.start && (t.sourceDate !== t.destinationDate
      || t.sourceDate > day || t.destinationDate > day))) return unknown('Transfer legs do not share compatible settled dates.');
    const accounts = new Set(derived.pools.map(pool => pool.accountId));
    const transferred = transfers.filter(t => t.date >= cycle.start && t.date <= day
      && HOUSEHOLD_CHEQUING_IDS.includes(t.sourceAccountId) && accounts.has(t.destinationAccountId))
      .reduce((sum, t) => sum + savingsCents(t.amount), 0);
    if (!Number.isSafeInteger(transferred)) return unknown('Transferred cents exceed exact arithmetic.');
    const seq = fundingSequence(plan, day, opts);
    if (seq.some(c => c.flexibility !== 'optional' && c.date && c.date < day && (c.need ?? c.bounds?.floor) > 0)) return unknown('Unpaid past requirements remain protected until evidenced settlement.');
    const coverage = cardCoverageState(plan, day, opts);
    // The same unresolved minimum that blocks the payday schedule
    // also blocks this period's proposal. Keep the goal rows in shell.
    if (coverage.unresolvedArrears?.length)
      return unknown('Confirm whether the later card minimum includes the earlier amount still owing.');
    if (cardStrictEstimateBasis(coverage) || coverage.unidentifiedReturn === true) return unknown(coverage.estimateReason);
    // PA-4a-2b: an eligible matching-only card hold may still supply a private
    // ESTIMATED planning basis. Every other card hold returns here unchanged.
    const cardEstimate = coverage.status === 'unavailable' && cardMatchEstimateEligible(plan, coverage, opts);
    if (!['incumbent', 'ready'].includes(coverage.status) && !cardEstimate) return unknown(coverage.reason);
    if (cardEstimate) heldReason = coverage.reason;
    const bound = payPeriodTimelineBound(plan, day, opts);
    const windows = timelinePayPeriodWindows(plan, day, bound.through).filter(window => window.end <= bound.through);
    if (!windows.some(window => window.start === cycle.start)) return unknown('The current full cycle lies beyond supported income authority.');
    const periods = calendarPeriodWaterfalls(plan, day, null, [], opts.debts, { ...opts, periodWindows: windows }).calendarPeriods;
    const current = periods.find(p => p.start === cycle.start);
    if (!current || savingsCents(current.balanceAfterDeductions, true) == null
        || periodWaterfallCombinedTrust(current.incomeTrust, current.periodBillLoadTrust,
          current.budgetHoldTrust ?? 'calculated', current.balanceAfterDeductionsTrust ?? 'calculated') === 'unavailable') return unknown('The native Budget period basis is unavailable.');
    if (!periods.every(p => savingsCents(p.incomeTotal, true) != null && savingsCents(p.periodBillLoad) != null
      && savingsCents(p.budgetHold) != null && p.householdBudget.every(r => (p.start > day || savingsCents(r.spent, true) != null)
        && savingsCents(r.hold) != null))) return unknown('Native Budget deductions or household spending are unavailable.');
    if ((plan.bills || []).some(b => billPricedPerOccurrence(b)
      // ATLAS-075: a scheduled bill blocks only on an unknown occurrence
      // price inside the supported funding timeline. noPaymentRequiredOn
      // keeps precedence inside billOccurrenceRequirementUnknown, so a
      // waived occurrence of a malformed schedule is a known zero while a
      // non-waived one stays unknown. A malformed schedule with no
      // resolvable occurrence in the timeline stays unavailable.
      ? ((dates) => (!dates.length && !billOccurrencePricingValid(b))
        || dates.some(date => billOccurrenceRequirementUnknown(b, date, value => value != null && savingsCents(value) != null)))(
        occurrences(b, cycle.start, bound.through))
      : b.amount == null || savingsCents(b.amount) == null)) return unknown('A required operating bill amount is unavailable.');
    const obligationUnknownIds = (plan.obligations || []).some(o => o && obligationHasAmountSchedule(o))
      ? (() => { try {
          return new Set(scheduledAmountState(plan, day, bound.through, opts).unknowns
            .filter(u => u.carrier === 'obligation').map(u => u.id || null));
        } catch (_) { return null; } })()
      : null;
    if ((plan.obligations || []).some(o => obligationAmountEvidenceUnavailable(o, obligationUnknownIds))
        || (plan.commitments || []).some(c => !commitmentSettledBy(c, day) && !(opts.disabled || []).includes(c.id)
          && c.flexibility !== 'optional' && savingsCents(c.amount) == null
          && (savingsCents(c.amountMin) == null || savingsCents(c.amountMax) == null || c.amountMax < c.amountMin))) {
      return unknown('An existing protected obligation has unavailable amount evidence.');
    }
    // Native Budget already raises its hold to observed overspending. Receipts
    // proven to have landed outside operating cash are already located savings,
    // not a second operating transfer quota. Match native income evidence only.
    let alreadySavedIncome = 0, payrollReceiptUnproved = false;
    for (const row of current.income || []) {
      const ids = new Set((row.recon || []).map(r => String(r.id)));
      const assignments = packet.representedActuals.filter(entry => entry?.id === row.id && entry.date === row.date);
      for (const entry of assignments) if (entry.transactionId != null) ids.add(String(entry.transactionId));
      const receipts = Array.from(ids).map(id => unique.get(id)).filter(tx => tx && tx.amount < 0);
      // Funding requires posted evidence inside this window. A payroll
      // receipt before it can support the separate plan, but an equal
      // deposit for another payday cannot stand in for that receipt.
      // An assignment missing its transaction ID is still a claim to check.
      if (row.id === 'payroll' && (row.settlement === 'represented' || assignments.length
          || receipts.some(tx => tx.date < cycle.start))) {
        const receipt = lookup.singleIdentityIncomeReceipt(row.id, row.date, packet, cycle.start, day);
        if (!receipt || receipts.length !== 1 || receipt.pending === true
            || (receipt.postedOn != null && receipt.postedOn !== receipts[0].date)
            || savingsCents(receipt.actual, true) !== savingsCents(row.actual, true)) payrollReceiptUnproved = true;
      }
      const saved = receipts.filter(tx => accounts.has(String(tx.atlasAccountId || tx.accountId || tx.account)));
      if (!saved.length) continue;
      if (receipts.some(tx => tx.pending === true) || receipts.reduce((sum, tx) => sum - savingsCents(tx.amount, true), 0) !== savingsCents(row.amount)) {
        return unknown('Income destination evidence does not reconcile to the native period receipt.');
      }
      alreadySavedIncome += saved.reduce((sum, tx) => sum - savingsCents(tx.amount, true), 0);
    }
    const nativePeriodSurplus = savingsCents(current.balanceAfterDeductions, true);
    const nativeReceived = (current.income || []).filter(row => row.alreadyInCash === true
      || ['represented', 'opening'].includes(row.settlement)).reduce((sum, row) => sum + savingsCents(row.amount), 0);
    // A credit that discharged an owner-expected one-off row is that row's
    // receipt (calendarIncomeSections, unique-exact-amount-credit).
    const settledByExpectedRow = new Set((current.income || [])
      .filter(row => row && row.reconciledFrom === 'unique-exact-amount-credit')
      .flatMap(row => (row.recon || []).map(r => String(r.id))));
    const evidencedIncome = Array.from(unique.values()).filter(tx => tx.date >= cycle.start && tx.date <= day
      && tx.amount < 0 && tx.pending !== true && !isInternalHouseholdTransfer(tx)
      && ['household-cash', 'household-reserve'].includes(tx.accountRole)
      && (txMatchesScheduledIncome(tx, plan, opts) || isGenuineOtherIncomeTransaction(tx, plan, opts)
        || settledByExpectedRow.has(String(tx.id))))
      .reduce((sum, tx) => sum - savingsCents(tx.amount, true), 0);
    if (planningContext) planningContext.current = currentSavingsPlanningBasis(plan, day, {
      current, packet, unique, opts, nativePeriodSurplus, nativeReceived, evidencedIncome, alreadySavedIncome, transferred });
    if (movementEstimate || cardEstimate) {
      // Transfers above are the proven pairs only (an unmatched household
      // transfer already returned unknown), so the boundary credit cannot
      // count a Bills transfer twice. The remaining uncertainty is whether
      // the dated reported balance includes the unqualified movement; the
      // estimate names that assumption and never becomes verified backing.
      // PA-4a-2b: a card-matching hold adds its own named uncertainty and the
      // one card-corrected remaining allowance the walks below must reuse.
      const cardRemaining = cardEstimate ? cardMatchPeriodRemaining(plan, coverage, current, day, opts) : null;
      const reasons = [movementEstimate ? derived.reason : null, cardEstimate ? coverage.reason : null].filter(Boolean);
      if (planningContext?.current?.status === 'ready' && nativeReceived === evidencedIncome
          && (!cardEstimate || cardRemaining != null)) {
        planningContext.current = { ...planningContext.current,
          estimateBasis: !cardEstimate ? 'reported-balance-movement-hold'
            : movementEstimate ? 'reported-balance-movement-and-card-matching' : 'card-matching-unresolved',
          verifiedReason: reasons[0],
          ...(cardEstimate ? { estimateReasons: reasons, cardRemainingHouseholdCents: cardRemaining } : {}) };
      } else if (planningContext) planningContext.current = { status: 'unavailable',
        reason: cardEstimate && cardRemaining == null ? coverage.reason : reasons[0] };
      return unknown(derived.reason);
    }
    // A credit held To confirm beside an unproven scheduled pay (finish-line
    // audit finding 1) is not receipt evidence either way: funding withholds
    // until that pay is proven, never counting the paycheque as backed.
    // The scheduled amount can still be in the calendar when payroll is overdue.
    // Match the current Surplus hold after preserving the separate planning estimate.
    if ((current.income || []).some(row => row
        && row.incomeRecognition === 'owner-policy-2026-09-11-seaspan-payday'
        && row.depositStatus === 'to-confirm' && row.actual == null
        && !(row.toConfirm && row.notReliedUponReason === 'unassigned-posted-payroll-receipt'))) {
      const held = unknown('Confirm the overdue payroll deposit before planning a Savings transfer.');
      // An evidenced transfer already made is independent of the proposed top-up.
      if (!heldReason && transferred > 0) held.period.transferred = transferred / 100;
      return held;
    }
    const heldIncomeReceipt = (current.income || [])
      .some(row => row && row.notReliedUponReason === 'possible-scheduled-income-receipt');
    if (heldIncomeReceipt || payrollReceiptUnproved || nativeReceived !== evidencedIncome) return unknown('Native received income does not reconcile to the complete posted receipt evidence.');
    const entitlement = nativePeriodSurplus - alreadySavedIncome, remainingEntitlement = Math.max(0, entitlement - transferred);
    if (!Number.isSafeInteger(entitlement) || !Number.isSafeInteger(remainingEntitlement)) return unknown('Period cents exceed exact arithmetic.');
    const daily = new Map(), incomes = new Map();
    for (const p of periods) {
      const remaining = p.start <= day ? p.householdBudget.reduce((sum, row) => sum + Math.max(0, savingsCents(row.hold) - savingsCents(householdRowSpent(row), true)), 0) / 100 : p.budgetHold;
      budgetAllowanceDays(daily, p.start <= day ? day : p.start, p.end, remaining, p.bills);
      for (const row of p.income || []) if (row.date >= day) incomes.set(row.id + '@' + row.date, row);
    }
    const end = windows.at(-1).end, ordinary = new Set();
    for (const stream of plan.income || []) for (const date of occurrences(stream, day, end)) ordinary.add(stream.id + '@' + date);
    const walkOpts = { ...opts, horizonDays: diffDays(day, end) + 1, viewDays: diffDays(day, end) + 1,
      weeklyVariable: 0, budgetHouseholdDaily: daily, injections: [],
      plannedFlows: (opts.plannedFlows || []).filter(flow => Number(flow?.amount) < 0),
      incomeOccurrenceAdjust: (stream, date) => {
        const row = incomes.get(stream.id + '@' + date);
        return date === day || row?.alreadyInCash === true || row?.notReliedUpon === true || ['represented', 'opening', 'not-relied-upon'].includes(row?.settlement)
          ? { amount: 0, confidence: 'confirmed' } : row ? { amount: row.amount, confidence: row.confidence } : null;
      }, additionalIncomeEvents: Array.from(incomes.entries()).filter(([key, row]) => !ordinary.has(key)
        && row.date > day && !row.alreadyInCash && !row.notReliedUpon && !['represented', 'opening', 'not-relied-upon'].includes(row.settlement))
        .map(([, row]) => ({ ...row, kind: 'income' })) };
    const walkPlan = { ...plan };
    savingsDailyReserveContexts.set(walkPlan, derived.funding);
    const sim = simulate(walkPlan, day, walkOpts), linked = new Set(derived.items.map(item => item.id));
    const linkedSeq = seq.filter(c => linked.has(c.id));
    const remainingHousehold = current.householdBudget.reduce((sum, row) => sum + Math.max(0, savingsCents(row.hold) - savingsCents(householdRowSpent(row), true)), 0) / 100;
    const seed = budgetSavingsCashSeed(plan, day, current.end, remainingHousehold, sim, linkedSeq);
    let paid = 0, capacity = savingsCents(seed.capacity, true), laterCapacity = Infinity;
    const payments = sim.events.filter(e => linked.has(e.id) && ['commitment', 'bill', 'reserve'].includes(e.kind));
    for (const row of sim.daily) {
      paid += payments.filter(e => cashWalkDate(e, day) === row.date).reduce((sum, e) => sum + Math.round(-operatingEventAmount(e) * 100), 0);
      capacity = Math.min(capacity, Math.floor((row.balance - simulationCashFloor(sim)) * 100 + 0.000001) + paid);
      if (row.date >= current.end) laterCapacity = Math.min(laterCapacity,
        Math.floor((row.balance - simulationCashFloor(sim)) * 100 + 0.000001) + paid);
    }
    const undated = seq.filter(c => !c.date && c.flexibility !== 'optional').reduce((sum, c) => sum + savingsCents(c.bounds?.floor), 0);
    capacity = Math.min(capacity, Math.floor((sim.ending - simulationCashFloor(sim)) * 100 + 0.000001) + paid - undated);
    laterCapacity = Math.min(laterCapacity, Math.floor((sim.ending - simulationCashFloor(sim)) * 100 + 0.000001) + paid - undated);
    const plannedCapacity = Math.max(0, Math.min(remainingEntitlement, Math.round((seed.capacity + seed.income) * 100), laterCapacity));
    const gap = sim.daily.find(row => below(row.balance, simulationCashFloor(sim)));
    if (plannedCapacity > 0 && gap) return unknown('Known operating cash on ' + gap.date + ' cannot preserve the existing cash/card floor.');
    const availableNow = Math.max(0, Math.min(remainingEntitlement, capacity));
    const costs = derived.items.filter(item => !item.inactive && item.needCents != null && item.saved != null)
      .sort((a, b) => a.date.localeCompare(b.date) || a.rank - b.rank || a.key.localeCompare(b.key))
      .map(item => ({ id: item.key, label: item.label, baseRequirement: item.needCents }));
    const assigned = new Map(derived.items.map(item => [item.key, savingsCents(item.saved) || 0]));
    const today = serialFundingAllocations(costs, new Map(assigned), availableNow);
    const planned = serialFundingAllocations(costs, new Map(assigned), plannedCapacity);
    const fundingTrust = periodWaterfallCombinedTrust(...periods.flatMap(p => [p.incomeTrust, p.periodBillLoadTrust,
      p.budgetHoldTrust ?? 'calculated']), ...cashRows.filter(r => HOUSEHOLD_CHEQUING_IDS.includes(r.id))
      .map(r => r.confidence === 'estimated' || r.status === 'estimated' ? 'estimated' : 'calculated'),
      ...derived.items.map(item => item.trust),
      // Lead dispatch 2026-11-18 (Dale): an unconfirmed card-payment destination.
      cardCoverageTrust(coverage));
    if (fundingTrust === 'unavailable') return unknown('The protected funding path has unavailable trust evidence.');
    // Savings audit (PR 3): keep the backing's Saved tag when it is weaker
    // than the row's own need tag; never upgrade it.
    const weakerTrust = (a, b) => [a, b].includes('unknown') ? 'unknown' : [a, b].includes('estimated') ? 'estimated' : 'calculated';
    const rows = shell.rows.map(row => ({ ...row, savedTrust: row.saved == null ? 'unknown' : weakerTrust(row.trust, row.savedTrust),
      neededTrust: row.needed == null ? 'unknown' : row.trust, thisPeriodTrust: fundingTrust, remainingThisPeriodTrust: fundingTrust,
      thisPeriod: planned.allocations.filter(a => row.members.includes(a.id)).reduce((sum, a) => sum + savingsCents(a.amount), 0) / 100,
      remainingThisPeriod: today.allocations.filter(a => row.members.includes(a.id)).reduce((sum, a) => sum + savingsCents(a.amount), 0) / 100 }));
    return { ...shell, rows, status: 'ready', period: { status: 'ready', basis: 'operating-surplus-before-proposals',
      start: cycle.start, end: cycle.end, entitlement: entitlement / 100, transferred: transferred / 100,
      nativePeriodSurplus: nativePeriodSurplus / 100, alreadySavedIncome: alreadySavedIncome / 100,
      remainingEntitlement: remainingEntitlement / 100, availableNow: availableNow / 100,
      proposal: (availableNow - today.remaining) / 100, unassigned: today.remaining / 100,
      projectedRemainingCapacity: plannedCapacity / 100,
      currentCash: seed.cash, futureIncome: seed.income, cashCapacity: Math.max(0, capacity) / 100,
      trust: fundingTrust, cashThrough: end, incomeAuthorityThrough: bound.through, completeness: 'bounded',
      allocations: today.allocations, cycleAllocations: planned.allocations, actualSaved: null, originalPaydayPlan: null } };
  }

  // Hypothetical pool locations on the incumbent Forecast walk. Neither
  // observed balances nor these projected transfers establish actual purpose.
  function savingsFundingTimeline(plan, debts, asOf, opts) {
    plan = savingsPlanAt(plan, asOf, opts);
    opts = opts || {};
    const day = financialDate(asOf);
    if (savingsCombinedPolicy(plan?.savingsEarmarks?.allocationPolicy, day)) return {
      source: 'Forecast.savingsFundingTimeline', asOf: day, currency: 'CAD', status: 'unavailable',
      reason: 'Read the single recommend.savingsFunding publication; a separate location projection is withheld.',
      nature: 'hypothetical-projection', pools: [], goals: [], payPeriods: [], daily: [], actualContributions: null,
      actionPermission: 'not-granted', moneyMovementPermission: 'not-granted' };
    const shell = { source: 'Forecast.savingsFundingTimeline', asOf: day, currency: 'CAD',
      nature: 'hypothetical-projection', trust: 'estimated', actualContributions: null,
      actionPermission: 'not-granted', incrementalInstructions: 'withheld',
      recommendation: null, ranking: null, affordability: null,
      writesCanonicalState: false, productionWrite: false, pools: [], goals: [], payPeriods: [], daily: [] };
    const unavailable = reason => ({ ...shell, status: 'unavailable', reason });
    const income = incomeReconciliationState(plan, day);
    if (income.status === 'unavailable') return unavailable(income.reason);
    if (!day || plan?.opening?.asOf !== day || opts.operatingPlan === 'unavailable') {
      return unavailable('A matching, available operating opening is required; older cash is not substituted.');
    }
    // Validate the two required operating inputs before the incumbent helper
    // can coerce missing/nonnumeric values to zero or omit an absent account.
    const cash = plan.startingCash, cashRows = cash?.breakdown;
    if (!cash || typeof cash !== 'object' || Array.isArray(cash)
        || !Array.isArray(cashRows) || HOUSEHOLD_CHEQUING_IDS.some(id => {
      const rows = cashRows.filter(row => row?.id === id);
      return rows.length !== 1 || !Object.prototype.hasOwnProperty.call(rows[0], 'value')
        || savingsCents(rows[0].value, true) == null;
    })) {
      return unavailable('Both operating accounts require one explicit finite numeric cash value in cents; unknown cash is not zero.');
    }
    // spendableHouseholdCash is null when a row is flagged unknown (ruling A).
    const opening = savingsCents(spendableHouseholdCash(plan), true);
    if (opening == null) return unavailable('The validated operating opening is unknown or outside supported cents.');
    const coverage = cardCoverageState(plan, day, opts);
    if (!['incumbent', 'ready'].includes(coverage.status)) return unavailable(coverage.reason);
    if (cardStrictEstimateBasis(coverage) || coverage.unidentifiedReturn === true) return unavailable(coverage.estimateReason);
    const inventory = savingsInventory(plan, day);
    if (inventory.status !== 'ready' || plan.savingsPoolObservation?.asOf !== day
        || !Array.isArray(plan.savingsPoolObservation?.accounts)
        || plan.savingsPoolObservation.accounts.some(row => row?.pendingState !== 'clear')
        || plan.savingsEarmarks.pools.some(pool => pool.role !== 'purpose-reserve')
        || inventory.pools.some(pool => pool.observedTrust !== 'verified'
          || savingsCents(pool.observedCash) == null || pool.observedAsOf !== day
          || !['intent-unknown', 'backed'].includes(pool.status))) {
      return unavailable('Both pools require current, clear observed cash. Unknown or pending cash is not zero.');
    }
    // Deliberately bounded to the owner's still-unconfirmed setup. The next
    // reconciliation slice must preserve confirmed intent, not reallocate it.
    if (inventory.revision != null) return unavailable('Confirmed assignments require the existing purpose allocator; this projection does not reassign them.');
    const ctx = prepareBaselineTrajectoryWalk(plan, debts, day, opts, true);
    if (ctx.status !== 'ready') return unavailable(ctx.reason);
    const targetBuffer = savingsCents(ctx.walkOpts.targetBuffer ?? 0);
    const cardHold = savingsCents(coverage.reservedCash);
    if (opening == null || targetBuffer == null || cardHold == null) return unavailable('Opening cash or the existing cash/card hold is not established in cents.');
    const buffer = targetBuffer + cardHold;
    if (!Number.isSafeInteger(buffer)) return unavailable('The combined cash/card hold is outside supported cents.');
    // Owner timing is end February; Forecast's payroll helper applies that
    // assumption before the coupled cash/debt walk, leaving the base untouched.
    const bonus = ctx.events.filter(e => e.kind === 'income' && e.date.slice(0, 4) === '2027'
      && (e.id === 'payrollBonus' || isDaleBonusStream(incomeStreamFor(plan, e))));
    if (bonus.length > 1 || bonus.some(e => e.confidence !== 'estimated'
        || e.date < day || e.date > '2027-02-28')) {
      return unavailable('The future bonus lacks one supported end-February estimated occurrence.');
    }
    if (bonus.some(e => e.date !== '2027-02-28')) return unavailable('The future bonus has not been deferred to end February.');
    const end = ctx.regimeReady ? ctx.estimatedThrough || ctx.horizon.end : '2026-12-31';
    const walkDays = ctx.sim.daily.filter(row => row.date <= end);
    if (!walkDays.length) return unavailable('No supported projected income horizon is available.');
    const spans = seaspanPayPeriodsIntersecting(plan, day, walkDays[walkDays.length - 1].date);
    if (!spans.length) return unavailable('A selected-pay-period calendar is required.');
    const pools = inventory.pools.map(pool => ({ ...pool, balance: savingsCents(pool.observedCash), protection: 0 }));
    const payments = [], goals = [], claimed = new Set(), gaps = [];
    for (const pool of pools) {
      for (const ref of plan.savingsEarmarks.pools.find(row => row.id === pool.id).goalRefs || []) {
        const goal = savingsGoal(plan, ref, day, opts.settlementEvidence, undefined, opts);
        // The targetMax fallback is valid only when the settlement
        // fields are ABSENT (no evidence was supplied for this goal).
        // Evidence that makes the remaining explicitly unknown publishes
        // remainingMax as a present null; falling back on null would
        // resurrect the original cost as a known requirement.
        const requirement = savingsCents(Object.hasOwn(goal, 'remainingMax') ? goal.remainingMax : goal.targetMax);
        if (!goal.resolved || requirement == null) return unavailable('A configured goal requirement is unknown; the projection is withheld.');
        if (goal.members.some(id => claimed.has(id))) return unavailable('A goal belongs to more than one pool; projected location is ambiguous.');
        goal.members.forEach(id => claimed.add(id));
        const matches = ctx.events.filter(e => goal.members.includes('goal:' + e.id)
          && ['commitment', 'bill', 'reserve'].includes(e.kind));
        const seen = new Set();
        let dated = 0;
        for (const event of matches) {
          const date = cashWalkDate(event, day), amount = savingsCents(-event.amount);
          const key = event.id + '@' + event.date;
          if (amount == null || seen.has(key) || (event.jointCash === false && !event.cardPaid)) {
            return unavailable('A planned cost lacks one uniquely matched walk cash component.');
          }
          seen.add(key);
          if (date < day || date > walkDays[walkDays.length - 1].date) continue;
          dated += amount;
          if (!Number.isSafeInteger(dated)) return unavailable('Planned costs are outside supported cents.');
          payments.push({ key, id: event.id, label: event.label, date, scheduledDate: event.date,
            amount, poolId: pool.id, goalKey: goal.key });
        }
        const protection = Math.max(0, requirement - dated);
        pool.protection += protection;
        if (!Number.isSafeInteger(pool.protection)) return unavailable('Protected requirements are outside supported cents.');
        if (protection) gaps.push({ goalKey: goal.key, reason: 'Requirement without an in-horizon cash component stays protected; no payment date is invented.' });
        goals.push({ key: goal.key, label: goal.label, poolId: pool.id, requirement: Object.hasOwn(goal, 'remaining') ? goal.remaining : goal.target,
          requirementMax: Object.hasOwn(goal, 'remainingMax') ? goal.remainingMax : goal.targetMax, requirementTrust: goal.targetTrust,
          actualSaved: null, actualContribution: null, actualTrust: 'unknown', protectedRequirement: protection / 100 });
      }
    }
    payments.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
    const dueOn = date => payments.filter(p => p.date === date);
    // Native changes retain every ordinary deduction. Remove only these
    // matched draws, then pay them from their pool exactly once.
    let priorNative = opening;
    const movements = walkDays.map(row => {
      const native = Math.round(row.balance * 100);
      const movement = native - priorNative + dueOn(row.date).reduce((sum, p) => sum + p.amount, 0);
      priorNative = native;
      return { date: row.date, native, movement };
    });
    const routineHold = (after, through) => {
      let cumulative = 0, required = 0;
      for (const row of movements.filter(row => row.date > after && row.date <= through)) {
        cumulative += row.movement; required = Math.max(required, -cumulative);
      }
      return buffer + required;
    };
    const openingPools = pools.reduce((sum, pool) => sum + pool.balance, 0);
    if (!Number.isSafeInteger(openingPools) || !Number.isSafeInteger(opening + openingPools)) {
      return unavailable('Combined observed cash is outside supported cents.');
    }
    let operating = opening, normal = 0, draws = 0, contributed = 0;
    let periodOpening = pools.map(pool => ({ id: pool.id, amount: pool.balance / 100 }));
    const transfers = [], daily = [], payPeriods = [], fundingGaps = [];
    const transfer = (date, pool, amount, goalKey, timing) => {
      if (amount <= 0) return;
      pool.balance += amount; operating -= amount; contributed += amount;
      transfers.push({ date, poolId: pool.id, goalKey, amount: amount / 100, timing,
        nature: 'hypothetical', trust: 'estimated', actionPermission: 'not-granted' });
    };
    for (const row of movements) {
      const span = spans.find(span => span.start <= row.date && span.end >= row.date);
      operating += row.movement; normal += row.movement;
      for (const payment of dueOn(row.date)) {
        const pool = pools.find(pool => pool.id === payment.poolId);
        const need = Math.max(0, pool.protection + payment.amount - pool.balance);
        transfer(row.date, pool, Math.min(need, Math.max(0, operating - routineHold(row.date, span.end))),
          payment.goalKey, 'before-dated-draw');
        pool.balance -= payment.amount; draws += payment.amount;
        if (pool.balance < pool.protection) fundingGaps.push({ date: row.date, poolId: pool.id,
          amount: (pool.protection - pool.balance) / 100, goalKey: payment.goalKey });
      }
      if (span.end === row.date) {
        const next = spans.find(other => other.start > row.date);
        // Horizon-clipped cycles have not closed. Advance contributions count
        // once; future-period surplus is not today's contribution capacity.
        let available = span.end === span.cycleEnd ? Math.min(Math.max(0, normal - contributed),
          Math.max(0, operating - routineHold(row.date, next ? next.end : row.date))) : 0;
        const deficits = [];
        for (const pool of pools) {
          let backing = pool.balance - pool.protection;
          for (const payment of payments.filter(p => p.poolId === pool.id && p.date > row.date)) {
            const need = Math.max(0, payment.amount - backing);
            if (need) deficits.push({ pool, payment, need });
            backing = Math.max(0, backing - payment.amount);
          }
        }
        deficits.sort((a, b) => a.payment.date.localeCompare(b.payment.date) || a.payment.key.localeCompare(b.payment.key));
        for (const deficit of deficits) {
          const amount = Math.min(available, deficit.need);
          transfer(row.date, deficit.pool, amount, deficit.payment.goalKey, 'pay-period-close'); available -= amount;
        }
        const within = item => item.date >= span.start && item.date <= span.end;
        payPeriods.push({ id: span.payday, start: span.start, end: span.end, cycleStart: span.cycleStart,
          cycleEnd: span.cycleEnd, windowKind: span.windowKind, nature: 'hypothetical-projection', trust: 'estimated',
          normalResidual: normal / 100, afterKnownDeductions: (normal - draws) / 100,
          contribution: contributed / 100, plannedDraws: draws / 100, operatingClose: operating / 100,
          pools: pools.map(pool => ({ id: pool.id, opening: periodOpening.find(p => p.id === pool.id).amount,
            contribution: transfers.filter(t => t.poolId === pool.id && within(t)).reduce((sum, t) => sum + savingsCents(t.amount), 0) / 100,
            draws: payments.filter(p => p.poolId === pool.id && within(p)).reduce((sum, p) => sum + p.amount, 0) / 100,
            closing: pool.balance / 100 })),
          goals: goals.map(goal => ({ key: goal.key, actualSaved: null, actualContribution: null,
            projectedContribution: goal.protectedRequirement > 0 ? null
              : transfers.filter(t => t.goalKey === goal.key && within(t)).reduce((sum, t) => sum + savingsCents(t.amount), 0) / 100,
            trust: goal.protectedRequirement > 0 ? 'unknown' : 'estimated',
            reason: goal.protectedRequirement > 0 ? 'A complete proposal requires the missing dated cash component.' : null })) });
        periodOpening = pools.map(pool => ({ id: pool.id, amount: pool.balance / 100 }));
        normal = 0; draws = 0; contributed = 0;
      }
      const combined = operating + pools.reduce((sum, pool) => sum + pool.balance, 0);
      if (![row.native, operating, combined, row.native + openingPools, ...pools.map(pool => pool.balance)].every(Number.isSafeInteger)
          || combined !== row.native + openingPools) return unavailable('The projected cash ledger does not conserve supported household cents.');
      if (operating < 0) fundingGaps.push({ date: row.date, poolId: null, amount: -operating / 100 });
      daily.push({ date: row.date, operating: operating / 100,
        pools: pools.map(pool => ({ id: pool.id, amount: pool.balance / 100 })), combined: combined / 100,
        nativeOperating: row.native / 100, reconciliationDelta: 0 });
    }
    return { ...shell, status: 'ready', horizon: { start: day, end: daily[daily.length - 1].date },
      completeness: gaps.length ? 'partial' : 'known-dated-inputs', gaps, fundingGaps,
      pools: pools.map(pool => ({ id: pool.id, label: pool.label, observedOpening: pool.observedCash,
        openingTrust: 'verified', observedAsOf: pool.observedAsOf, projectedClosing: pool.balance / 100,
        actualAssignments: 'unknown', protectedRequirement: pool.protection / 100 })),
      goals, payPeriods, daily, transfers,
      payments: payments.map(p => ({ ...p, amount: p.amount / 100, nature: 'projected-draw', trust: 'estimated' })),
      assumptions: { bonus: bonus.length ? { date: '2027-02-28', amount: bonus[0].amount, trust: 'estimated' } : null,
        cashBaseline: 'prepareBaselineTrajectoryWalk', savingsOpening: 'observed-pools-once', silver: 'already-inside-observed-cash',
        contributionBasis: 'walk-residual-after-routine-holds', protectedOperatingFloor: buffer / 100,
        residualWithoutKnownNeed: 'retained-in-operating',
        actualAssignments: 'not-inferred', historicalContributions: 'not-inferred', transferSafety: 'unchanged' } };
  }

  return {
    OWNER_PAID_SOURCE, SAVINGS_LEDGER_SOURCE, budgetSavingsCashSeed, savingsCents,
    savingsClosingProjection, savingsCombinedPolicy, savingsCommitmentTaggedSpend,
    savingsDailyBackingContexts, savingsDailyFunding, savingsDailyReserveContexts, savingsDate,
    savingsEarmarksEnabled, savingsEarmarksState, savingsFundingTimeline, savingsGoal,
    savingsInventory, savingsInventoryWithCommitmentCost, savingsItemCycleSpend, savingsItemLedger,
    savingsItemMember, savingsItemMembership, savingsLedgerEntry, savingsLedgerNamedIds,
    savingsLedgerOnlyIndexes, savingsLinkTarget, savingsPlannedRequirements, savingsPolicyBacking,
    savingsProjectedTopUp, savingsReliefIndex, savingsScheduleAgreesWithTopUp, savingsScheduleWithheld,
    savingsCommitmentId, savingsOccurrenceCutoff,
    savingsStillToFund, savingsTaggedSpendFact, savingsTaggedTalliesFor, savingsPlanAt,
  };
});
