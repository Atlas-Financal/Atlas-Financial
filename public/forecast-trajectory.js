'use strict';
/* Forecast's baseline trajectory (A3 step 6e): baselineTrajectory, the walk it composes (prepareBaselineTrajectoryWalk) and
   projectDebts, the debt walk both read. Moved from public/forecast.js unchanged; every body is byte-identical. Forecast
   supplies the helpers below through its registry. forecast-savings.js receives prepareBaselineTrajectoryWalk through a lazy
   wrapper Forecast registers under that name (the same hand-off as reconcileCardPurchases), because the Savings module's
   factory runs before this one; this module exports the real function as baselineTrajectoryWalk. */
(function (root, factory) {
  factory.publicExports = [
    'projectDebts', 'baselineTrajectory',
  ];
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') module.exports = factory;
  else root.ForecastTrajectory = factory;
})(typeof window !== 'undefined' ? window : globalThis, function createForecastTrajectory({
  CRA_2027_CONTRIBUTIONS, DALE_PAYROLL_REGIME_FROM, EPSILON, OWNER_HIGHEST_INTEREST_POLICY, REMAINDER_DUST, TRAJECTORY_MINIMUM_ACTUALS,
  addDays, additionalCashRequiredPacket, applyRoadAheadMonthCloseFunding, baselineTrajectorySpanPicture,
  billRowObligationId, calendarMonthsIntersecting, cardCoverageState, cardMinimumState, cashWalkDate, currentPeriodActualsPacket,
  debtPrincipalShareFor, debtPriority, declaresOneOffSupersede, diffDays, expandEvents, expandEventsForDebtWalk,
  financialDate, incomeReconciliationState, incomeStreamFor, isDaleBonusStream, isDalePayrollStream,
  isSeaspanPayrollEvidenceStream, isoDay, knowledgeHorizon, minimumPaymentFor, obligationHasAmountSchedule,
  obligationRegularAmountUnknown, occurrences, oneOffSupersedeAudit, openingBalance, openingCashState,
  knownAmount, pendingUnknown, plannedWeeklyVariable, postedPlusPending, projectedDalePayroll, provisionalRecentNormalSpending,
  publishedAvailable, publishedOverLimit, publishedOverLimitBy, representedKeySet, resolveExtraFacilities, roundCent,
  savingsFundingTimeline, scheduledAmountState, seaspanPayPeriodsIntersecting, simulate, staleCardBalanceList,
  taxBracket, trajectoryUnavailable, withCardBalanceFreshness, withCoveredCardMinimums,
}) {
  // CRA T4127, 124th edition (effective 2027-01-01), chapters 2, 4 and 8.
  // Federal-only inputs for the existing annualized planning estimate.
  const CRA_2027_FEDERAL = {
    federalLowRate: 0.14,
    bpaf: 16879,
    bpafPhaseOut: { from: 186157, through: 265203, minimum: 15214 },
    cppBaseMax: 3477,
    eiMax: CRA_2027_CONTRIBUTIONS.eiMax,
    cea: 1540,
    federalBrackets: [
      { upTo: 60044, rate: 0.14, k: 0 },
      { upTo: 120088, rate: 0.205, k: 3903 },
      { upTo: 186157, rate: 0.26, k: 10508 },
      { upTo: 265203, rate: 0.29, k: 16092 },
      { upTo: Infinity, rate: 0.33, k: 26701 },
    ],
  };
  function t4127FederalAnnualTax(A, p) {
    const fb = taxBracket(p.federalBrackets, A);
    const phase = p.bpafPhaseOut;
    // The estimate has no HD deductions, so its modeled NI is A.
    let bpaf = p.bpaf;
    if (phase && A >= phase.through) bpaf = phase.minimum;
    else if (phase && A > phase.from) {
      bpaf = roundCent(p.bpaf - (A - phase.from) * (p.bpaf - phase.minimum) / (phase.through - phase.from));
    }
    return Math.max(0, fb.rate * A - fb.k
      - p.federalLowRate * bpaf
      - p.federalLowRate * (p.cppBaseMax + p.eiMax)
      - p.federalLowRate * p.cea);
  }
  function projectDebts(plan, debts, asOf, opts) {
    opts = opts || {};
    debts = withCardBalanceFreshness(debts, plan, asOf);
    const staleCardBalances = staleCardBalanceList(debts);
    const priority = debtPriority(plan, debts || []);
    // Facilities that are not debt records but do carry revolving headroom —
    // the chequing overdraft. Held CONSTANT across the window on purpose: its
    // usage tracks the Chequing B balance, which the cash simulation already
    // governs, so projecting it here would model the same money twice. It is
    // included so that "revolving credit left" means the same thing in the
    // Today tile and in the scoreboard; omitting it made those disagree by
    // $82.28 under one label.
    const extraFacilities = resolveExtraFacilities(opts.extraFacilities, plan);
    const extraAvailable = extraFacilities
      .reduce((s, e) => s + Math.max(0, e.limit - postedPlusPending(e.used, e.pending)), 0);
    // Cash `horizonDays` on simOptions is not a debt-walk length. Planned
    // debt asks for the master span explicitly via debtHorizonDays so the
    // 91-day coupled identity is not silently stretched.
    const days = opts.debtHorizonDays != null ? opts.debtHorizonDays : (plan.windowDays || 91);
    const start = asOf;
    const end = addDays(asOf, days - 1);
    const scheduledAmounts = scheduledAmountState(plan, start, end, opts);
    const omissionTrace = scheduledAmounts.unknowns.some(u => u.carrier === 'obligation') ? {} : null;
    const events = withCoveredCardMinimums(plan, asOf,
      expandEventsForDebtWalk(plan, start, end, opts, omissionTrace), opts, { start, end });
    // The walk below reads the omission trace when one is active; the card ledger's carried lines are added there
    // too (withCoveredCardMinimums adds them to the events only), in the same stable date order, so an unrelated
    // unknown obligation never drops a carried remainder from the debt walk.
    if (omissionTrace && Array.isArray(omissionTrace.items)) {
      const carriedLines = events.filter(e => e && e.carriedRemainder);
      if (carriedLines.length) {
        omissionTrace.items = omissionTrace.items.concat(carriedLines).map((e, i) => [e, i])
          .sort((a, b) => String(a[0] && a[0].date).localeCompare(String(b[0] && b[0].date)) || a[1] - b[1]).map(p => p[0]);
      }
    }
    const byId = {};
    const state = (debts || []).map(x => {
      // Carrying pending charges from the opening balance is what makes
      // headroom, over-limit state and interest all agree with what the
      // institution would say today. The rule itself is `openingBalance`.
      const unknownPending = pendingUnknown(x);
      const pending = unknownPending ? null : (x.pending || 0);
      const opening = openingBalance(x);
      const s = {
        id: x.id, label: x.label, secured: !!x.secured, rate: x.rate || 0,
        limit: x.limit, opening, balance: opening,
        postedBalance: x.balance, pending, pendingUnknown: unknownPending,
        // OD-045 (#1727 item 1): the live overlay's date for a last known pending it still stands behind.
        pendingCarriedAsOf: unknownPending && typeof x.pendingCarriedAsOf === 'string'
          && /^\d{4}-\d{2}-\d{2}$/.test(x.pendingCarriedAsOf) ? x.pendingCarriedAsOf : null,
        interestByEvent: !!x.interestByEvent,
        // Every split read goes through the one resolver (never x.principalShare).
        shareFor: date => debtPrincipalShareFor(x, date),
        interest: 0, paid: 0, capitalised: 0, drawn: 0,
        // The day the balance actually crosses the limit. Tracked on the daily
        // walk, not read off the 30-day snapshots — a month-end capitalisation
        // can fall between marks, so reporting the next snapshot puts the
        // breach in the wrong month and on the wrong side of the plan's own
        // deadline.
        firstOver: null,
        // For a card whose pending is unknown: the day its POSTED position
        // (the walked balance less the retained pending it opened with)
        // crosses the limit. Pending only adds, so the card is over by then
        // whatever the pending is; the exact day may be earlier.
        firstOverPosted: null,
      };
      byId[x.id] = s;
      return s;
    });

    const targetFor = id => {
      const o = (plan.obligations || []).find(x => x.id === id);
      return o && o.debtId ? byId[o.debtId] : null;
    };
    // An extra payment must name its target, or it is not a debt payment.
    // Owner-policy plans receive that target from debtPriority. An explicit
    // option remains only for older synthetic callers without that policy.
    const priorityTargetId = priority.status === 'ready' && priority.target
      ? priority.target.id : null;
    const ownerPolicyApplies = priority.policy === OWNER_HIGHEST_INTEREST_POLICY
      && priority.provenance === 'owner-stated';
    const honorCallerExtraTarget = !!opts.honorCallerExtraDebtTarget;
    const policyExtraTarget = priorityTargetId ? byId[priorityTargetId]
      : (!ownerPolicyApplies && opts.extraDebtTarget ? byId[opts.extraDebtTarget] : null);
    const hypExtraTarget = honorCallerExtraTarget && opts.extraDebtTarget
      ? byId[opts.extraDebtTarget] : null;
    const extraTarget = hypExtraTarget || policyExtraTarget;

    // Where a payment goes once the debt it names is gone.
    //
    // `simulate` has ALREADY taken the full amount out of cash by the time this
    // runs, so clamping a balance at zero here does not save the money — it
    // deletes it. Represented prepaid debt payments are the exception: cash
    // omit means simulate did not take them, and this walk still applies the
    // principal reduction on a dated opening. At $2,000/month against the Cash Back Visa, $6,340.00 left
    // the account and only $5,737.68 of card and interest existed to receive
    // it; the remaining $602.32 reduced nothing, and the forecast reported both
    // a lower cap and a lower ending balance for a household that had in fact
    // cleared the card early. Cash out and debt down are the same money seen
    // from two sides, which is the coupling this engine exists to hold.
    //
    // The order is not invented here. Forecast.debtPriority applies the
    // owner-stated highest-interest policy across eligible revolving cards and
    // the HELOC. Nothing is ever discarded, so the identity holds however
    // large the payment is.
    const chainFrom = head => {
      if (priority.status === 'ready') {
        return priority.order.map(row => byId[row.id]).filter(Boolean);
      }
      const rest = state
        .filter(s => !s.secured && s !== head)
        .sort((a, b) => (b.rate || 0) - (a.rate || 0));
      return [head, ...rest, byId.heloc].filter(Boolean);
    };
    // Pays `amount` down `chain`, absorbing what each balance can take and
    // passing the rest on. Returns whatever no facility could absorb, which is
    // only ever non-zero when the household has no debt left at all.
    // When `applied` is an array, each take is recorded on it in chain order.
    const payDown = (chain, amount, applied) => {
      let left = amount;
      for (const s of chain) {
        if (left <= 0) break;
        const take = Math.min(left, s.balance);
        if (take <= 0) continue;
        s.balance -= take;
        s.paid += take;
        left -= take;
        // Walk-owned record of where the money actually went, in chain
        // order, so debt attribution never replays this cascade.
        if (applied) applied.push({ state: s, amount: take });
      }
      return left;
    };

    // Builds the publishable attribution for one applied monthly extra
    // payment from the payDown takes recorded above. `chain` is the same
    // chain the cascade walked; `applied` is its per-debt takes in chain
    // order. Amounts publish in cents. Each line's trust comes from that
    // receiving debt's own input confidence — verified/confirmed balances
    // calculate, anything else stays estimated and is never promoted —
    // the debt-vocabulary analog of the incumbent trajectoryEventsStatus
    // rule. Trust is ROUTING-CUMULATIVE through the chain: the payment
    // reaches chain position N only if every chain state at-or-before N is
    // truly at its modeled balance, so a line is calculated only while
    // every chain state through its position is calculated. A skipped
    // zero-balance state still determines routing — payDown `continue`s
    // past it without recording a take, but whether the payment reaches
    // the debts behind it depends on that modeled-cleared state. Once any
    // routing dependency is estimated, the line and everything downstream
    // stays estimated, never promoted. nextTarget carries the same
    // dependency through its own chain position: the continuity conclusion
    // is calculated only when every chain state through the target is
    // calculated. nextTarget is the first chain debt after the last debt
    // this payment touched that still has balance once this payment
    // landed — Forecast's own continuity conclusion for this payment —
    // or null.
    const buildExtraDebtAllocation = (chain, applied) => {
      const lineTrust = id => (debtInputConfidence[id] === 'verified'
          || debtInputConfidence[id] === 'confirmed') ? 'calculated' : 'estimated';
      // True when any chain state at-or-before position `idx` is
      // estimated-grade: the routing to reach that position depends on
      // modeled state that is not verified, whether the state absorbed
      // money in this payment or was skipped at a modeled zero balance.
      const routingEstimatedThrough = idx => {
        for (let i = 0; i <= idx; i++) {
          const s = chain[i];
          if (!s || lineTrust(s.id) !== 'calculated') return true;
        }
        return false;
      };
      const allocations = applied.map(({ state, amount }) => {
        const idx = chain.findIndex(s => s && s.id === state.id);
        const estimated = idx === -1 || routingEstimatedThrough(idx);
        return {
          debtId: state.id,
          label: state.label,
          amount: roundCent(amount),
          status: estimated ? 'estimated' : 'calculated',
        };
      });
      let nextTarget = null;
      const last = applied.length ? applied[applied.length - 1].state : null;
      if (last) {
        const idx = chain.findIndex(s => s && s.id === last.id);
        for (let i = idx + 1; i < chain.length; i++) {
          const s = chain[i];
          if (s && s.balance > EPSILON) {
            // Choosing this target depends on the modeled balances of
            // every chain state through it — including estimated debts
            // skipped at zero on the way here.
            nextTarget = {
              debtId: s.id,
              label: s.label,
              status: routingEstimatedThrough(i) ? 'estimated' : 'calculated',
            };
            break;
          }
        }
      }
      return { allocations, nextTarget };
    };

    const marks = [];
    // Cash that left the account for debt and found no balance to reduce —
    // only possible once every facility is at zero. Reported rather than
    // swallowed, because a non-zero value here means cash out and debt down
    // have stopped agreeing and the caller needs to know which way.
    let unabsorbed = 0;
    // Remainder dependence follows execution order, not just dates. A
    // later omission cannot invalidate an earlier determined remainder.
    // This provenance qualifies publication only; it never changes a
    // balance, payment, cap, or the unrounded numeric aggregate.
    let unabsorbedUnknown = false;
    const remainderDependent = new Set();
    const arrivalAt = (entry, pos) => {
      if (!entry.flow) return Infinity;
      let arrived = entry.flow.total;
      for (let j = 0; j < pos; j++) {
        arrived -= entry.flow.takes[entry.ids[j]] || 0;
      }
      return arrived;
    };
    // How much of each extra payment found a balance, by date. Handed back so
    // the cash simulation can spend exactly this and not the amount asked for.
    const extraAbsorbed = {};
    // How much of each date's real (non-hypothetical) extra payment
    // no chain facility could absorb — the walk's own leftover from
    // the payDown cascade, kept UNROUNDED per date. Split
    // completeness is decided from this in the publication pass,
    // never from the cent-rounded allocation lines: a sub-cent tail
    // rounds to zero in the published lines, but where it would
    // have landed can still be uncertain.
    const extraRemainderByDate = {};
    // Each extra payment's own flow, keyed by the event object: the
    // total asked and the walk's recorded per-debt takes (unrounded,
    // from the same payDown cascade — never replayed). The
    // publication pass's taint fixpoint reads this to decide whether
    // an extra's value actually ARRIVES at a chain position: a
    // cascade exhausted by the takes before a position delivers
    // exactly zero past them in every resolution, so dependency
    // cannot cross a position the money never reaches.
    const extraFlowByEvent = new Map();
    // Walk-owned debt attribution for each applied monthly extra payment, by
    // event date like extraAbsorbed. Each entry is
    // { allocations: [{ debtId, label, amount, status }], nextTarget } —
    // the ordered per-debt split the payDown cascade below actually applied,
    // recorded from that same cascade, never replayed afterward. Handed back
    // so the trajectory can publish where a pay period's extra debt goes.
    const extraDebtAllocation = {};
    // Input confidence per debt id, for the allocation lines' trust lineage:
    // a line is calculated only when the receiving debt's input balance
    // arrived verified or confirmed; anything else stays estimated.
    const debtInputConfidence = {};
    for (const d of (debts || [])) {
      if (d && d.id && !(d.id in debtInputConfidence)) debtInputConfidence[d.id] = d.balanceTrust === 'estimated' ? 'estimated' : d.confidence;
    }
    // The same, for dated minimums, keyed by date and obligation id — one
    // obligation can fall several times in a window.
    const obligationAbsorbed = {};
    // Debts whose payment split is unknown (dated principal share failed
    // closed), by the first walk date it applies; and debts that used an
    // estimated principal-share term.
    const principalShareUnknownFrom = {};
    const principalShareEstimated = new Set();
    const snapshot = (day, date) => ({
      day, date,
      debts: state.map(s => ({
        id: s.id, label: s.label, secured: s.secured, balance: s.balance,
        limit: s.limit, postedBalance: s.postedBalance, pending: s.pending,
        pendingUnknown: !!s.pendingUnknown,
        available: publishedAvailable(s.limit, s.balance, s.pendingUnknown),
        overLimit: publishedOverLimit(s.limit, s.balance, s.pendingUnknown),
        overLimitBy: publishedOverLimitBy(s.limit, s.balance, s.pendingUnknown),
        interest: s.interest, paid: s.paid, drawn: s.drawn, firstOver: s.firstOver,
      })),
      consumer: state.filter(s => !s.secured).reduce((a, s) => a + s.balance, 0),
      secured: state.filter(s => s.secured).reduce((a, s) => a + s.balance, 0),
      heloc: byId.heloc ? byId.heloc.balance : 0,
      // Revolving headroom across every facility that has a limit.
      // Unknown pending contributes nothing here — posted room is not
      // published until pending is observed.
      headroom: state.filter(s => s.limit != null)
        .reduce((a, s) => a + (publishedAvailable(s.limit, s.balance, s.pendingUnknown) || 0), 0)
        + extraAvailable,
      overLimitCount: state.filter(s => publishedOverLimit(s.limit, s.balance, s.pendingUnknown) === true).length,
      interestToDate: state.reduce((a, s) => a + s.interest, 0),
    });
    marks.push(snapshot(0, start));

    // Same application date as simulate(). A carried once cash obligation
    // keeps e.date, so obligationAbsorbed still keys the original schedule.
    const byDate = new Map();
    const unknownObligations = new Set(scheduledAmounts.unknowns
      .filter(u => u.carrier === 'obligation').map(u => u.id + '@' + u.date));
    const noncashUnknownByDate = new Map();
    for (const u of scheduledAmounts.unknowns) {
      if (u.carrier !== 'obligation') continue;
      const row = (plan.obligations || []).find(o => o && (o.id || null) === u.id);
      if (row && row.nonCash && !u.cashMinimum && (obligationHasAmountSchedule(row)
        ? u.reason === 'scheduled-amount-unknown' : obligationRegularAmountUnknown(row))) {
        const applyOn = u.date < start ? start : u.date;
        if (!noncashUnknownByDate.has(applyOn)) noncashUnknownByDate.set(applyOn, []);
        noncashUnknownByDate.get(applyOn).push(row.debtId);
      }
    }
    for (const e of omissionTrace ? omissionTrace.items : events) {
      if (e.omittedRepayment) {
        if (!byId[e.debtId] || !unknownObligations.has((e.id || null) + '@' + e.date)) continue;
        // Lookback expansion used its earlier opening. A validated send
        // posted since then is evidence at this opening, not an omission.
        if (minimumPaymentFor(plan, e, start, opts)) continue;
      }
      // A selected cash omission has no numeric amount to give
      // cashWalkDate. Its carried occurrence applies at the opening,
      // while its original date and source position remain intact.
      const applyOn = e.omittedRepayment && e.date < start ? start : cashWalkDate(e, start);
      if (!byDate.has(applyOn)) byDate.set(applyOn, []);
      byDate.get(applyOn).push(e);
    }
    for (const list of byDate.values()) {
      list.sort((a, b) => (b.amount > 0 ? 1 : 0) - (a.amount > 0 ? 1 : 0));
    }

    for (let i = 0; i < days; i++) {
      const date = addDays(start, i);
      // Noncash amounts may be negative; a resolved credit sorts before
      // payments even when its row follows them. Do not guess its sign
      // or certify an earlier same-day remainder from source row order.
      for (const id of noncashUnknownByDate.get(date) || []) remainderDependent.add(id);
      // Card interest accrues daily; the two secured debts carry theirs as
      // events and are skipped here so nothing is charged twice.
      for (const s of state) {
        if (s.interestByEvent || !s.rate) continue;
        // Borrowing interest accrues only on money owed. A credit balance
        // (overpayment or refund, below zero) earns no borrower APR.
        const daily = Math.max(0, s.balance) * (s.rate / 100) / 365;
        s.balance += daily;
        s.interest += daily;
      }
      for (const e of byDate.get(date) || []) {
        // Capture the balance at the actual omitted source position,
        // after earlier charges/draws/payments. This private marker
        // changes no balance, cap, remainder, or cash event.
        if (e.omittedRepayment) {
          if (remainderDependent.has(e.debtId) || byId[e.debtId].balance > EPSILON) {
            unabsorbedUnknown = true;
            remainderDependent.add(e.debtId);
          }
          continue;
        }
        if (e.kind === 'injection') {
          // Cash arriving from outside the plan. One movement, but possibly
          // several origins — each borrowed portion has to land on the facility
          // it was drawn from.
          for (const part of e.parts || [{ amount: e.amount, debtId: e.debtId }]) {
            if (part.debtId && byId[part.debtId]) {
              byId[part.debtId].balance += part.amount;
              byId[part.debtId].drawn += part.amount;
            }
          }
          continue;
        }
        if (e.kind === 'noncash') {
          const t = targetFor(e.id);
          // A capitalising charge grows the balance it is charged on.
          if (t) { t.balance += -e.amount; t.capitalised += -e.amount; t.interest += -e.amount; }
          continue;
        }
        if (e.kind === 'obligation') {
          const t = targetFor(billRowObligationId(e));
          if (!t) continue;
          if (e.minimumPayment) {
            // Bank-side sent evidence supplies no receiving-side credit or
            // principal reduction. Keep the occurrence's cash cap separate.
            obligationAbsorbed[e.date + ':' + e.id] = e.minimumAmount;
            continue;
          }
          if (remainderDependent.has(t.id)) unabsorbedUnknown = true;
          const amount = -e.amount;
          // A named minimum is a demand against one remaining balance.
          // After that named balance is gone, later scheduled installments
          // — including a fixed interestByEvent / principalShare split —
          // are not payments anyone makes. Applying the interest share
          // first, then only capping the principal remainder, left later
          // interest draining cash after payoff.
          // An earlier payment's unknown split makes this debt's balance
          // unknown, so a payoff the placeholder walk reached is not evidence:
          // check the inherited unknown BEFORE certifying "nothing left to pay".
          if (principalShareUnknownFrom[t.id] != null && e.date >= principalShareUnknownFrom[t.id]) {
            obligationAbsorbed[e.date + ':' + e.id] = null;
            remainderDependent.add(t.id);
            unabsorbedUnknown = true;
            continue;
          }
          if (!(t.balance > EPSILON)) {
            obligationAbsorbed[e.date + ':' + e.id] = 0;
            continue;
          }
          // An amortising payment is part interest, part principal; only the
          // principal share moves the balance. The interest share is a real
          // cost, so it is not carried on to another debt.
          // The PAYMENT EVENT's date selects a dated principal-share term.
          const split = principalShareUnknownFrom[t.id] != null && e.date >= principalShareUnknownFrom[t.id]
            ? { unknown: true } : t.shareFor(e.date);
          if (split.unknown) {
            // How much this payment (and every later one on this debt)
            // absorbs is unknown: recorded as an explicit null, never a
            // number from the placeholder walk, so the cash walk withholds
            // the dependent claim instead of reading a missing cap as zero.
            obligationAbsorbed[e.date + ':' + e.id] = null;
            // Fail closed: the split is unknown, so this debt's balance,
            // paid and interest from this date are withheld in the
            // publication pass below, and the remainder is not certified.
            // The internal walk carries the whole payment as principal only
            // so it can continue; that number is never published.
            if (principalShareUnknownFrom[t.id] == null || date < principalShareUnknownFrom[t.id]) {
              principalShareUnknownFrom[t.id] = date;
            }
            remainderDependent.add(t.id);
            unabsorbedUnknown = true;
          } else if (split.estimated) {
            principalShareEstimated.add(t.id);
          }
          const share = split.unknown ? null : split.share;
          const principal = share != null ? amount * share : amount;
          // The interest share of an amortising payment is a real cost and is
          // genuinely paid, so it counts as absorbed even though it moves no
          // balance. Only the principal has to find somewhere to land.
          const interestShare = share != null ? amount - principal : 0;
          if (interestShare) { t.interest += interestShare; t.paid += interestShare; }
          // Its NAMED balance only — never the cascade. A minimum is a demand
          // from one lender about one account: when that account is paid off
          // the bank does not take the payment, and it certainly does not move
          // it to a different card. Redirecting it here paid $170 to the TD
          // credit card on 1 November for a Cash Back Visa that had been at
          // zero since 30 October, which is a decision no one made.
          //
          // The cascade is for EXTRA payments, where the household has chosen
          // to put surplus at debt and `plan.nextDollar` says where it should
          // go next. The two look alike in the ledger and are not alike at all.
          const left = payDown([t], principal);
          unabsorbed += left;
          if (!split.unknown) obligationAbsorbed[e.date + ':' + e.id] = amount - left;
        } else if (e.kind === 'extra') {
          const isHyp = e.id === 'hypothetical-extra';
          const target = isHyp ? (hypExtraTarget || policyExtraTarget) : policyExtraTarget;
          if (!target) continue;
          // A hypothetical extra names one debt. Overflow must not follow
          // owner next-dollar priority. Monthly extras keep the policy chain.
          const chain = isHyp && honorCallerExtraTarget
            ? [target].filter(Boolean) : chainFrom(target);
          // Record the split from this same cascade — never replayed.
          const applied = [];
          const left = payDown(chain, -e.amount, applied);
          const flowTakes = {};
          for (const a of applied) {
            flowTakes[a.state.id] = (flowTakes[a.state.id] || 0) + a.amount;
          }
          const flow = { total: -e.amount, takes: flowTakes };
          extraFlowByEvent.set(e, flow);
          const ids = chain.map(s => s.id);
          const firstDependent = ids.findIndex(id => remainderDependent.has(id));
          if (firstDependent >= 0 && arrivalAt({ ids, flow }, firstDependent) > REMAINDER_DUST) {
            // Dependence reaches only positions this actual extra can
            // reach. Exhaustion upstream leaves downstream remainders
            // determined. Preserve the incumbent raw hypothetical policy.
            if (!isHyp) unabsorbedUnknown = true;
            for (let j = firstDependent + 1; j < ids.length; j++) remainderDependent.add(ids[j]);
          }
          unabsorbed += left;
          if (!isHyp) {
            extraRemainderByDate[e.date] = (extraRemainderByDate[e.date] || 0) + left;
          }
          // What this payment could actually land, for the cash side to match.
          extraAbsorbed[e.date] = -e.amount - left;
          // The walk-owned attribution for this payment, for the trajectory
          // to publish. Hypothetical extras stay out of stage3 entirely.
          if (!isHyp && applied.length) {
            extraDebtAllocation[e.date] = buildExtraDebtAllocation(chain, applied);
          }
        } else if (e.kind === 'planned-debt') {
          const t = e.debtId ? byId[e.debtId] : null;
          if (!t) continue;
          if (remainderDependent.has(t.id)) unabsorbedUnknown = true;
          const left = payDown([t], -e.amount);
          unabsorbed += left;
        }
      }
      for (const s2 of state) {
        if (s2.firstOver == null && s2.limit != null && s2.balance > s2.limit) s2.firstOver = date;
        if (s2.pendingUnknown && s2.firstOverPosted == null && s2.limit != null
          && s2.balance - (s2.opening - s2.postedBalance) > s2.limit) s2.firstOverPosted = date;
      }
      const dayNo = i + 1;
      if (dayNo === 30 || dayNo === 60 || dayNo === 90 || dayNo === days) {
        if (!marks.some(m => m.date === date)) marks.push(snapshot(dayNo, date));
      }
    }

    // Every facility that is over its limit at some point, on the day it
    // actually happens rather than at the next 30-day snapshot. A facility
    // already over the limit today is a different problem from one that
    // crosses on its own inside the window, so they are marked apart.
    // A card whose current pending is unknown cannot establish a crossing
    // from the retained pending the walk opened with: the opening mark
    // already leaves its over-limit state unknown unless the card is over
    // on posted alone. Over on posted alone today is known (already over).
    // A later crossing the posted position alone reaches is known to happen
    // on or before that day, and is published as such (onOrBefore). A
    // crossing that needs the unknown pending is withheld and the card named.
    const crossingUnknown = s => !s.secured && s.pendingUnknown && s.limit != null
      && !(s.postedBalance > s.limit);
    const crossingsUnknownFrom = state.filter(s => crossingUnknown(s) && !s.firstOverPosted).map(s => s.id);
    let crossings = state.filter(s => crossingUnknown(s) ? s.firstOverPosted : s.firstOver)
      .map(s => crossingUnknown(s)
        ? { id: s.id, label: s.label, date: s.firstOverPosted, limit: s.limit,
          day: diffDays(start, s.firstOverPosted), alreadyOver: false,
          pendingUnknown: true, onOrBefore: true }
        : { id: s.id, label: s.label, date: s.firstOver, limit: s.limit,
          day: diffDays(start, s.firstOver),
          alreadyOver: s.limit != null && s.opening > s.limit,
          pendingUnknown: !!s.pendingUnknown })
      .sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
    let pubMarks = marks, pubById = byId, pubExtraDebtAllocation = extraDebtAllocation;
    const pubUnabsorbed = unabsorbedUnknown ? null : unabsorbed;
    const pubExtraAbsorbedUnknown = {};
    if (scheduledAmounts.status === 'unavailable' || Object.keys(principalShareUnknownFrom).length) {
      // The marker alone does not withhold (B1): an unknown scheduled
      // payment leaves the affected debt's post-due balance, paid and
      // headroom claims unknown — publishing them unchanged is
      // byte-identical to deleting the payment. Day-zero stocks (the
      // opening mark, opening balances) are independently known and
      // stay; so do marks dated before the first unknown occurrence.
      const unknownFrom = {};
      for (const u of scheduledAmounts.unknowns) {
        if (u.carrier !== 'obligation') continue;
        const row = (plan.obligations || []).find(o => o && (o.id || null) === u.id);
        if (!row || !row.debtId || !byId[row.debtId]) continue;
        if (unknownFrom[row.debtId] == null || u.date < unknownFrom[row.debtId]) {
          unknownFrom[row.debtId] = u.date;
        }
      }
      // An unknown payment split withholds the same dependent outputs as an
      // unknown scheduled amount, from the payment's walk date.
      for (const [id, date] of Object.entries(principalShareUnknownFrom)) {
        if (unknownFrom[id] == null || date < unknownFrom[id]) unknownFrom[id] = date;
      }
      const affectedIds = Object.keys(unknownFrom);
      if (affectedIds.length) {
        // B1b: the taint follows the routing dependency — in the
        // cascade's own direction. An extra payment's payDown
        // distributes a fixed total in chain order, so a member's
        // take depends on the balances at-or-before its own chain
        // position, never on members after it: once a member's
        // balance is unknown, the shares of members AFTER it in
        // the chain — and every downstream balance the cascade
        // touches — are dependent unknowns, while members before
        // it are determined by data upstream of the unknown and
        // stay known, even for debts with no unknown obligation
        // of their own. Spread the direct taints through the
        // walk's own extra-payment chains (same target/chain
        // resolution as the walk itself) to a fixpoint: from an
        // extra payment's date, taint crosses to the chain
        // positions after the first position already tainted on
        // or before that date — but only when the payment's value
        // actually ARRIVES at that position. A cascade exhausted
        // by the determined takes before the tainted position
        // delivers exactly zero to it and past it in every
        // resolution, so members beyond it owe nothing to the
        // unknown and stay known: dependency follows the routing
        // that can actually reach the unknown, not chain position
        // alone. Arrival is computed from the walk's own recorded
        // takes (extraFlowByEvent), never a replayed cascade; an
        // extra with no recorded flow is treated as reaching
        // (fail closed).
        const extraChains = [];
        for (const e of events) {
          if (e.kind !== 'extra') continue;
          const isHyp = e.id === 'hypothetical-extra';
          const target = isHyp ? (hypExtraTarget || policyExtraTarget) : policyExtraTarget;
          if (!target) continue;
          const chain = isHyp && honorCallerExtraTarget ? [target] : chainFrom(target);
          extraChains.push({ date: e.date, isHyp,
            ids: chain.map(s => s && s.id).filter(Boolean),
            flow: extraFlowByEvent.get(e) || null });
        }
        const taintedFrom = { ...unknownFrom };
        const firstTaintedPosition = (ids, date) => {
          for (let i = 0; i < ids.length; i++) {
            if (taintedFrom[ids[i]] != null && taintedFrom[ids[i]] <= date) return i;
          }
          return -1;
        };
        // How much of this extra is still in hand when the cascade
        // reaches chain position `pos`: the total asked minus the
        // walk's recorded takes at the positions before it. Those
        // takes precede the first tainted position, so they are
        // determined figures and the arrival is exact.
        let spreading = true;
        while (spreading) {
          spreading = false;
          for (const entry of extraChains) {
            const { date, ids } = entry;
            const first = firstTaintedPosition(ids, date);
            if (first < 0) continue;
            if (arrivalAt(entry, first) <= REMAINDER_DUST) continue;
            for (let i = first + 1; i < ids.length; i++) {
              const id = ids[i];
              if (taintedFrom[id] == null || date < taintedFrom[id]) {
                taintedFrom[id] = date;
                spreading = true;
              }
            }
          }
        }
        const taintedIds = Object.keys(taintedFrom);
        pubMarks = marks.map(mark => {
          // The day-zero mark is the PRE-EVENT opening snapshot,
          // taken before any event applies: an unknown due on the
          // as-of date itself cannot make that known stock unknown.
          if (mark.day === 0) return mark;
          const hit = taintedIds.filter(id => mark.date >= taintedFrom[id]);
          if (!hit.length) return mark;
          const copy = { ...mark, debts: mark.debts.map(d => hit.includes(d.id)
            ? { ...d, balance: null, paid: null, interest: null,
                available: null, overLimit: null, overLimitBy: null }
            : d) };
          if (hit.some(id => !byId[id].secured)) copy.consumer = null;
          if (hit.some(id => byId[id].secured)) copy.secured = null;
          if (hit.includes('heloc')) copy.heloc = null;
          if (hit.some(id => byId[id].limit != null)) {
            copy.headroom = null;
            copy.overLimitCount = null;
          }
          copy.interestToDate = null;
          return copy;
        });
        pubById = { ...byId };
        for (const id of taintedIds) {
          pubById[id] = { ...byId[id], balance: null, paid: null,
            interest: null, capitalised: null,
            // A crossing already established before the first unknown
            // occurrence is a known fact; a later one is not.
            firstOver: byId[id].firstOver != null && byId[id].firstOver >= taintedFrom[id]
              ? null : byId[id].firstOver };
        }
        crossings = crossings.filter(c => taintedFrom[c.id] == null
          || c.date < taintedFrom[c.id]);
        // The allocation record follows the same direction. A
        // take at a chain position before the first tainted
        // position is determined by upstream data alone, so when
        // every recorded take sits before it, those takes
        // publish; only the nextTarget conclusion is withheld
        // when its own position reaches the taint (whether that
        // debt still holds a balance is exactly what is unknown).
        // A take at-or-after the first tainted position depends
        // on an unknown balance, so the entry is withheld
        // entirely, the same fail-closed shape the trajectory's
        // span attribution already applies to a missing walk
        // record. Determined takes publishing is not the split
        // being complete, though: the remainder qualification
        // below governs that claim. (Hypothetical extras never
        // record an allocation; their chains still spread taint
        // above.)
        pubExtraDebtAllocation = { ...extraDebtAllocation };
        for (const { date, ids, isHyp } of extraChains) {
          if (isHyp) continue;
          const first = firstTaintedPosition(ids, date);
          if (first < 0) continue;
          const record = pubExtraDebtAllocation[date];
          const position = id => ids.indexOf(id);
          const lines = record ? (record.allocations || []) : [];
          const splitDetermined = lines
            .every(line => position(line.debtId) >= 0
              && position(line.debtId) < first);
          if (!splitDetermined) {
            if (record) delete pubExtraDebtAllocation[date];
          } else if (record && record.nextTarget) {
            const targetPosition = position(record.nextTarget.debtId);
            if (targetPosition < 0 || targetPosition >= first) {
              pubExtraDebtAllocation[date] = { ...record, nextTarget: null };
            }
          }
          // B1b remainder: a determined split is a COMPLETE split
          // only when its takes exhaust the fixed extra. When a
          // taint-blocked downstream position could have absorbed
          // part of the remainder (the walk's leftover is nonzero),
          // or a recorded take itself sits at-or-after the taint
          // (the entry is withheld above), the absorbed total for
          // the date is not exactly known and the aggregate
          // unabsorbed carries an unknown component: the surviving
          // record is stamped 'partial' rather than left
          // byte-identical to a genuinely complete split and the date
          // is named in extraAbsorbedUnknown. Aggregate remainder
          // dependence is recorded in execution order above, so this
          // date-based allocation stamp cannot erase an earlier known
          // remainder. extraAbsorbed itself keeps its numeric
          // value: capsFor/applyCaps hand that map to the cash
          // walk, which spends exactly the capped value per date
          // (a missing date defaults to zero), so nulling or
          // deleting the entry would erase the determined cash
          // outflow and invent a zero the ruling forbids.
          // The remainder is the walk's UNROUNDED leftover for the
          // date, not a figure rebuilt from the published lines:
          // the lines publish in cents, so a sub-cent tail (an
          // extra of 1000.004 against a known 1000 take) rounds to
          // zero there while its destination — a tainted balance
          // that could have taken it — stays uncertain. Deciding
          // completeness on the rounded figure certified that
          // split complete. Any leftover above float dust
          // (REMAINDER_DUST) is a real remainder, however small.
          const remainder = extraRemainderByDate[date] || 0;
          if (!splitDetermined || remainder > REMAINDER_DUST) {
            pubExtraAbsorbedUnknown[date] = true;
            if (splitDetermined && record) {
              pubExtraDebtAllocation[date] = {
                ...pubExtraDebtAllocation[date], status: 'partial' };
            }
          }
        }
      }
    }
    // An unsecured card whose current pending is unknown has an unknown
    // opening exposure: its posted balance plus an unknown amount. The
    // published consumer-debt total is then unknown on every mark, the
    // pre-event day-zero opening included. The walk itself (schedule,
    // payments, every other published field) is unchanged.
    // OD-045 (#1727 item 1; lead ruling 7278152521): when every such card's
    // last known pending still stands (the overlay dated it), the day-zero
    // reading of the consumer total from that pending is published beside
    // the mark as `consumerLastKnown`, estimated, with each card's date in
    // `carriedPending`. `consumer` itself stays unknown, so every reader of
    // the walk (the monthly trajectory, the phase verdict, the scoreboard,
    // known owed and the pay-down order) keeps its base answer; only the
    // dated Consumer debt reading reads the new field.
    const unknownCards = state.filter(s => !s.secured && s.pendingUnknown);
    const carriedPending = unknownCards.length && unknownCards.every(s => s.pendingCarriedAsOf)
      ? unknownCards.map(s => ({ id: s.id, asOf: s.pendingCarriedAsOf })) : [];
    if (unknownCards.length) {
      // The same card's own balance is posted plus that unknown amount, and
      // its unpublished room (available null) is not $0 of room: the card's
      // balance and the revolving headroom are unknown on that mark, never
      // posted + retained pending, and never that room counted as 0.
      // Room and over-limit follow `utilisation`: they are measured on the
      // card's posted position (the walked balance less the retained pending
      // the walk opened with), since the walked balance also carries that
      // stale pending. Over the limit on posted alone is known; otherwise the
      // room is unknown.
      pubMarks = pubMarks.map(mark => {
        const debts = (mark.debts || []).map(d => {
          if (!(d && d.pendingUnknown && !d.secured) || !byId[d.id]) return d;
          const s = byId[d.id];
          const posted = d.balance == null ? null : d.balance - (s.opening - s.postedBalance);
          return { ...d, balance: null,
            ...(crossingUnknown(s) ? { firstOver: d.firstOver != null && s.firstOverPosted != null
              && s.firstOverPosted <= mark.date ? s.firstOverPosted : null } : {}),
            available: posted == null ? null : publishedAvailable(d.limit, posted, true),
            overLimit: posted == null ? null : publishedOverLimit(d.limit, posted, true),
            overLimitBy: posted == null ? null : publishedOverLimitBy(d.limit, posted, true) };
        });
        const roomUnknown = debts.some(d => d && d.pendingUnknown && d.limit != null && d.available == null);
        // A count the scheduled-amount taint already left unknown stays unknown.
        // The cards whose unknown pending leaves the room unknown are named.
        const roomUnknownFrom = debts.filter(d => d && d.pendingUnknown && d.limit != null && d.available == null)
          .map(d => d.id);
        const lastKnown = carriedPending.length && mark.day === 0 && Number.isFinite(mark.consumer)
          ? { consumerLastKnown: mark.consumer, consumerLastKnownTrust: 'estimated' } : {};
        return { ...mark, debts, consumer: null, ...lastKnown,
          overLimitCount: mark.overLimitCount == null ? null
            : debts.filter(d => d && d.overLimit === true).length,
          ...(roomUnknown ? { headroom: null, headroomUnknownFrom: roomUnknownFrom } : {}) };
      });
    }
    // #1884: an unsecured debt whose posted balance is missing or unreadable (the knownAmount rule) opened the walk at
    // $0, because openingBalance reads a missing balance as 0. What it owes, its room, its over-limit state and its
    // crossing are unknown on every mark, and so are consumer debt and the revolving headroom: its limit is never
    // published as room. The card is named; every other debt's row is unchanged.
    const balanceUnknownIds = new Set((debts || [])
      .filter(x => x && !x.secured && knownAmount(x.balance) === null).map(x => x.id));
    if (balanceUnknownIds.size) {
      // The interest it accrued and the payments it took were walked from that $0 too, so they and the interest total
      // are unknown. Whether it is over its limit is unknown, so the over-limit count is unknown, never a count that
      // leaves it out: the count over the readable cards is published beside it as overLimitKnownCount, qualified.
      pubMarks = pubMarks.map(mark => {
        const debts = (mark.debts || []).map(d => (d && balanceUnknownIds.has(d.id)
          ? { ...d, balance: null, postedBalance: null, available: null, overLimit: null, overLimitBy: null, firstOver: null,
            interest: null, paid: null }
          : d));
        const roomUnknownFrom = debts.filter(d => d && d.limit != null && d.available == null
          && (balanceUnknownIds.has(d.id) || d.pendingUnknown)).map(d => d.id);
        const overLimitUnknownFrom = debts.filter(d => d && d.limit != null && balanceUnknownIds.has(d.id)).map(d => d.id);
        // A last known consumer reading (OD-045) was summed with this card at $0, so it is not carried either.
        const rest = { ...mark };
        delete rest.consumerLastKnown;
        delete rest.consumerLastKnownTrust;
        return { ...rest, debts, consumer: null, interestToDate: null,
          overLimitCount: mark.overLimitCount == null || overLimitUnknownFrom.length ? null
            : debts.filter(d => d && d.overLimit === true).length,
          ...(overLimitUnknownFrom.length ? { overLimitKnownCount: mark.overLimitCount == null ? null
            : debts.filter(d => d && d.overLimit === true).length, overLimitUnknownFrom } : {}),
          ...(roomUnknownFrom.length ? { headroom: null, headroomUnknownFrom: roomUnknownFrom } : {}) };
      });
      for (const s of state) {
        if (balanceUnknownIds.has(s.id) && s.limit != null && !crossingsUnknownFrom.includes(s.id)) crossingsUnknownFrom.push(s.id);
      }
      crossings = crossings.filter(c => !balanceUnknownIds.has(c.id));
      // The walk's ending state for the card (what plannedDebt and every byId reader take as its ending balance and
      // limit verdict) is unknown the same way; a separate copy, so the walk's own state is untouched.
      pubById = { ...pubById };
      for (const id of balanceUnknownIds) {
        if (pubById[id]) pubById[id] = { ...pubById[id], balance: null, postedBalance: null, paid: null, interest: null, firstOver: null };
      }
    }
    return {
      marks: pubMarks, byId: pubById, end, unabsorbed: pubUnabsorbed,
      extraAbsorbed, extraAbsorbedUnknown: pubExtraAbsorbedUnknown,
      obligationAbsorbed,
      scheduledAmounts,
      extraDebtPriority: priority, extraDebtAllocation: pubExtraDebtAllocation,
      crossings,
      ...(crossingsUnknownFrom.length ? { crossingsUnknownFrom } : {}),
      // Everything an extra payment did NOT reach, so an untargeted one is
      // visible rather than silently vanishing into cash.
      untargetedExtra: opts.extraDebtMonthly > 0 && !extraTarget,
      // A walk from a stale card balance is an estimate (marks, headroom,
      // consumer totals, interest and crossings all start from it).
      ...(staleCardBalances.length ? { trust: 'estimated', staleBalances: staleCardBalances } : {}),
      // The cards and dates behind a day-zero consumerLastKnown (OD-045). The
      // walk's own trust is unchanged; the reading carries its own estimated tag.
      ...(carriedPending.length ? { carriedPending } : {}),
      // A dated principal-share split that failed closed, or an estimated
      // term, is named; an estimated term lowers the walk's trust.
      ...(Object.keys(principalShareUnknownFrom).length
        ? { principalShareUnknownFrom: { ...principalShareUnknownFrom } } : {}),
      ...(principalShareEstimated.size
        ? { trust: 'estimated', principalShareEstimated: [...principalShareEstimated] } : {}),
    };
  }

  // The walk baselineTrajectory composes.
  // Normal spending is the provisional two-period baseline when both
  // Seaspan windows are covered; otherwise the incumbent planned
  // Household Budget weeklyVariable. Not a second engine and not
  // exported. Fail closed: unavailable, not $0.
  function prepareBaselineTrajectoryWalk(plan, debts, asOf, opts, savingsProjectionBonusMonthEnd) {
    opts = opts || {};
    if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
      return { status: 'unavailable', reason: 'A plan baseline is required.' };
    }
    const day = financialDate(asOf);
    if (!day) return { status: 'unavailable', reason: 'A dated plan baseline is required.' };
    const income = incomeReconciliationState(plan, day);
    if (income.status === 'unavailable') return { status: 'unavailable', reason: income.reason };
    // An unknown household chequing opening seeds a withheld walk: its
    // null daily balances must never read as calculated $0 months.
    const openingCash = openingCashState(plan);
    if (openingCash.status === 'unavailable') return { status: 'unavailable', reason: openingCash.reason };
    const minimums = cardMinimumState(plan, day, opts);
    if (minimums.status === 'unavailable') return { status: 'unavailable', reason: minimums.reason };
    const scheduledAmounts = scheduledAmountState(plan, day,
      knowledgeHorizon(plan, day, opts).end, opts);
    if (scheduledAmounts.status === 'unavailable') {
      return { status: 'unavailable', reason: scheduledAmounts.reason };
    }
    const periods = opts.periods;
    const normalSpending = provisionalRecentNormalSpending(plan, day, opts);
    const plannedWeekly = plannedWeeklyVariable(plan, periods, Object.assign({}, opts, { asOf: day }));
    // AMANDA SLICE 3 repair (Systems Review BLOCKING on PR #441): the Month
    // lens must describe the same currently selected plan as the Pay Period
    // lens, so an explicit caller weeklyVariable (the active Budget weekly
    // spending control) wins over the provisional/planned basis. Opts-wins
    // with incumbent fallback, the same pattern simulate() uses for its
    // own option-vs-default reads.
    // A recommended zero can be the protected-plan failure sentinel, not
    // an owner instruction to spend nothing. Budget supplies the incumbent
    // cap verdict separately; only a supported recommendation can override
    // this baseline with zero. An explicit owner zero keeps its meaning.
    const unsupportedRecommendedZero = opts.weeklyVariableIsRecommendation === true
      && opts.weeklyVariable === 0 && opts.weeklyCapHolds !== true;
    const weeklyOverride = !unsupportedRecommendedZero && opts.weeklyVariable != null
      ? Number(opts.weeklyVariable) : null;
    const weekly = weeklyOverride != null && isFinite(weeklyOverride) && weeklyOverride >= 0
      ? weeklyOverride
      : normalSpending && normalSpending.status === 'ready'
        ? normalSpending.weeklyVariable
        : plannedWeekly;
    if (weekly == null || !isFinite(weekly) || weekly < 0) {
      return { status: 'unavailable', reason: 'A planned Household Budget breakdown is required.' };
    }

    const horizon = knowledgeHorizon(plan, day, opts);
    if (!horizon || !horizon.start || !horizon.end || !(horizon.days > 0)) {
      return { status: 'unavailable', reason: 'Forecast could not establish the knowledge horizon.' };
    }
    // #823 refusal, the same answer Budget gives: a refused one-off
    // replacement inside the horizon has an unknown amount and its modelled
    // occurrence is not suppressed, so the walk withholds rather than
    // publishing the modelled figure as if the owner had entered nothing.
    const refusedReplacements = oneOffSupersedeAudit(plan).refused;
    for (const row of refusedReplacements) {
      if (!isoDay(row.date) || occurrences(row, horizon.start, horizon.end).length) {
        return { status: 'unavailable',
          reason: 'A one-off income replacement is malformed or conflicts with another entry, so its amount is unknown.' };
      }
    }

    const projectedPayroll = projectedDalePayroll(
      plan, horizon.start, horizon.end, Object.assign({}, opts, { asOf: day,
        savingsProjectionBonusMonthEnd: savingsProjectionBonusMonthEnd === true }));
    const regime = projectedPayroll.regime;
    const regimeReady = projectedPayroll.status === 'ready';
    const estimatedThrough = projectedPayroll.estimatedThrough;
    const unavailableAfter = projectedPayroll.unavailableFrom;
    const estimatedByDate = new Map();
    const superseded = representedKeySet(plan, opts, day);
    for (const dep of projectedPayroll.deposits || []) {
      estimatedByDate.set(dep.kind + ':' + dep.date, dep);
    }
    const replacedBonus = oneOffSupersedeAudit(plan).accepted;
    const planDaleBonusDates = new Set();
    for (const s of (plan && plan.income) || []) {
      if (!isDaleBonusStream(s)) continue;
      for (const date of occurrences(s, horizon.start, horizon.end)) {
        if (date >= DALE_PAYROLL_REGIME_FROM
            && !(savingsProjectionBonusMonthEnd === true && date.slice(0, 4) === '2027' && s.confidence !== 'confirmed')) {
          planDaleBonusDates.add(date);
        }
      }
    }

    const walkOpts = {
      weeklyVariable: weekly,
      horizonDays: horizon.days,
      viewDays: horizon.days,
      debts: Array.isArray(debts) ? debts : [],
      extraFacilities: opts.extraFacilities,
      [TRAJECTORY_MINIMUM_ACTUALS]: opts[TRAJECTORY_MINIMUM_ACTUALS],
      // AMANDA SLICE 3 repair (Systems Review BLOCKING on PR #441): the
      // active Budget controls (scenario, income overrides, extra debt,
      // target buffer) flow through the walk via the caller opts, with the
      // incumbent plan-defaults fallback when the caller passes none. This
      // is the same opts-wins pattern simulate() uses for its own reads.
      extraDebtMonthly: opts.extraDebtMonthly != null
        ? opts.extraDebtMonthly
        : ((plan.defaults && plan.defaults.extraDebtMonthly) || 0),
      extraDebtTarget: opts.extraDebtTarget,
      targetBuffer: opts.targetBuffer != null
        ? opts.targetBuffer
        : (plan.defaults && plan.defaults.targetBuffer),
      scenario: opts.scenario != null
        ? opts.scenario
        : ((plan.defaults && plan.defaults.scenario) || 'expected'),
      disabled: opts.disabled,
      incomeOverrides: opts.incomeOverrides,
      representedEvents: opts.representedEvents,
      paypalPerMonth: opts.paypalPerMonth,
      settlementEvidence: opts.settlementEvidence,
      periods,
      incomeOccurrenceAdjust: (stream, date) => {
        // #823: a plan-supplied bonus row on an accepted replacement's
        // occurrence is the replaced bonus too; Budget drops it the same way.
        if (date >= DALE_PAYROLL_REGIME_FROM && !declaresOneOffSupersede(stream)
            && (stream.id === 'payrollBonus' || isDaleBonusStream(stream))
            && replacedBonus.has('payrollBonus@' + date)) {
          return { omit: true };
        }
        if (!isDalePayrollStream(stream) || date < DALE_PAYROLL_REGIME_FROM) return null;
        if (isDaleBonusStream(stream)) return savingsProjectionBonusMonthEnd === true
          && date.slice(0, 4) === '2027' && stream.confidence !== 'confirmed' ? { omit: true } : null;
        if (!isSeaspanPayrollEvidenceStream(stream) || !regimeReady) return null;
        const dep = estimatedByDate.get('regular:' + date);
        if (!dep) return { omit: true };
        return { amount: dep.net, confidence: 'estimated' };
      },
      additionalIncomeEvents: (() => {
        if (!regimeReady) return [];
        const extra = [];
        for (const dep of estimatedByDate.values()) {
          if (dep.kind !== 'bonus') continue;
          if (planDaleBonusDates.has(dep.date)) continue;
          if (superseded.has(dep.id + '@' + dep.date)) continue;
          extra.push({
            date: dep.date,
            amount: dep.net,
            kind: 'income',
            id: dep.id,
            label: dep.label,
            confidence: 'estimated',
          });
        }
        return extra;
      })(),
    };
    let debtWalk = null;
    if (walkOpts.debts.length) {
      debtWalk = projectDebts(plan, walkOpts.debts, day, Object.assign({}, walkOpts, {
        debtHorizonDays: horizon.days,
        extraAbsorbed: null,
        obligationAbsorbed: null,
      }));
      if (debtWalk) {
        walkOpts.extraAbsorbed = debtWalk.extraAbsorbed;
        walkOpts.obligationAbsorbed = debtWalk.obligationAbsorbed;
      }
    }

    const sim = simulate(plan, day, walkOpts);
    if (!sim || !Array.isArray(sim.daily)) {
      return { status: 'unavailable', reason: 'Forecast could not establish the cash walk.' };
    }
    const events = expandEvents(plan, horizon.start, horizon.end, walkOpts);
    return {
      status: 'ready',
      plan,
      debts: walkOpts.debts,
      opts,
      day,
      weekly,
      weeklyOverride,
      normalSpending,
      horizon,
      walkOpts,
      debtWalk,
      sim,
      events,
      regime,
      regimeReady,
      estimatedThrough,
      unavailableAfter,
    };
  }

  // The one withheld card coverage that does not withhold the trajectory (owner decision on #821): a single
  // unmatched pending/posted PURCHASE twin on one card, with nothing posted since the dated opening, so the card's
  // last known pending is carried (scripts/live-plan.js carriedPendingDate sets pendingCarriedAsOf). The walk already
  // keeps that card's consumer reading unknown on every mark. The twin is verified structurally by the card-coverage
  // authority, never inferred from issue codes: coverage names it (purchaseTwinHeld) only when its two
  // withheld rows are one same-card, positive, household-spending pendingPostedDuplicate purchase pair with
  // no payment, refund or credit leg anywhere in the ambiguity, and nothing else is withheld. Beside that, the
  // card minimums are known, the twin's card is the one carried card and the only one whose pending is unknown,
  // and the live overlay moved no card's posted balance since the opening. Anything else keeps the trajectory
  // withheld, and the exempt trajectory keeps the tags the walk gives it.
  function carriedSingleTwinHold(plan, day, coverage, debts, opts) {
    const issues = coverage && coverage.issues;
    const cardId = coverage && coverage.purchaseTwinHeld && coverage.purchaseTwinHeld.cardId;
    if (!cardId || !Array.isArray(issues) || issues.length !== 2
      || !issues.every(row => row && row.code === 'coverage-replacement-ambiguous')) return false;
    if (cardMinimumState(plan, day, opts).status === 'unavailable') return false;
    const live = opts && opts.cardLiveOverlay;
    if (!live || live.applied !== true || !Array.isArray(live.overlays)
      || live.overlays.some(row => row && String(row.locator).startsWith('debts:') && row.field === 'balance')) return false;
    const unknown = (Array.isArray(debts) ? debts : []).filter(row => row && (row.pendingUnknown === true || row.unknownPending === true));
    const carried = unknown.length === 1 ? unknown[0] : null;
    const carriedOn = carried && financialDate(carried.pendingCarriedAsOf);
    return !!carried && carried.id === cardId && carried.pendingUnknown === true && !!carriedOn && carriedOn <= day;
  }

  // Read-only baseline cash+debt trajectory over the incumbent
  // knowledgeHorizon. Normal spending is the provisional recent
  // pay-period baseline when both Seaspan windows are covered, otherwise
  // budgetBreakdown planned weeklyVariable. Composes simulate,
  // projectDebts, and trajectory-local estimated Dale/Seaspan
  // payroll from 2027-01-01 through the owner-authorized year in
  // plan.payrollPlanningAssumptions. Does not search Forecast.recommend,
  // does not extend the horizon, and does not change default expandEvents /
  // simulate / recommend payroll semantics. 2026 Dale net stays the
  // incumbent modelled stream. 2027 Dale payroll/bonus is evidence-derived
  // ESTIMATED, not verified future pay, not $0, and not expandEvents-
  // carried 2026 post-CPP/EI-max net. After the authorized year the path
  // fails closed. Owner raise/bonus rates are read from the plan; they
  // are not Forecast constants. It does not invent a household minimum,
  // breathing-room, safe-to-spend, RYG, risk-score, or affordability
  // threshold. Planned weeklyVariable does not invent future card
  // borrowing. Available credit is not cash. Each published calendar
  // month keeps cash and debt on that window. Its Road Ahead stages sum the
  // Seaspan pay periods whose cycle closes in the month. Stage 1 is
  // their standalone normal-life surplus. Stage 2 subtracts dated
  // planned spending. Its incumbent net result stays available to other
  // consumers; the Month dateOrderResult preserves shortfalls that cannot
  // use a later close. Stage 3 applies the closing periods' extra-debt
  // amounts to both results. A
  // closing period with unavailable funding fails the month closed.
  // The same walk also publishes a Seaspan
  // payday-to-payday series (`payPeriods`) with the same three-stage
  // funding helpers and trust rules: Month and Pay Period are two views
  // of one baselineTrajectory walk. Pay-period spans are incumbent
  // spendingCycle windows clipped to the knowledge horizon, not calendar
  // halves and not a second cash engine. A first period whose start is
  // after payday is remaining through next payday, not Budget's This
  // Pay Period; start/end stay the clipped walk window. Owner surplus-target
  // policy and payday leftover are not Stage 3.
  // Each published stage result is the standalone period identity
  // standalone-period-surplus-deficit (priorPeriodSurplus excluded).
  // It does not add the prior month or pay period surplus, and it is
  // not the cumulative walk close on cash. roadAheadSurplusDeficit
  // names that contract; stage3.result is the household Road Ahead
  // funding result. cash stays the cumulative walk close for internals.
  // additionalCashRequired is the same walk's zero-floor shortfall
  // (max(0, 0 − sim.min.balance)) plus Forecast-owned designated-savings
  // backing: fundedByDesignatedSavings is actual savings-row evidence,
  // remainingAdditionalCashRequired is max(0, amount − funded). Period
  // stage deficits must not be summed to obtain the total. Funding floor
  // is $0, not targetBuffer. Planned contributions are not funded.
  // Unavailable walk min or untrusted savings evidence fails closed.
  function baselineTrajectory(plan, debts, asOf, opts) {
    debts = withCardBalanceFreshness(debts, plan, asOf);
    const ctx = prepareBaselineTrajectoryWalk(plan, debts, asOf, {
      ...opts, [TRAJECTORY_MINIMUM_ACTUALS]: currentPeriodActualsPacket(opts),
    });
    if (!ctx || ctx.status !== 'ready') {
      return trajectoryUnavailable(ctx && ctx.reason || 'Forecast could not establish the baseline trajectory.');
    }
    // Check the current observation. Two refreshes on the same day can have
    // different holds, even when the caller still has the earlier weekly advice.
    const coverageOpts = { ...opts?.cardCoverageInputs, ...opts, debts };
    const coverage = cardCoverageState(plan, ctx.day, coverageOpts);
    if (coverage.status === 'unavailable' && !carriedSingleTwinHold(plan, ctx.day, coverage, debts, coverageOpts)) {
      return trajectoryUnavailable(coverage.reason);
    }
    // The projected cash would include a credit nobody has identified (Amendment 3.3, decision 4).
    if (coverage.unidentifiedReturn === true) return trajectoryUnavailable('A credit into Bills is not identified yet.');
    const day = ctx.day;
    const weekly = ctx.weekly;
    const horizon = ctx.horizon;
    const walkOpts = ctx.walkOpts;
    const debtWalk = ctx.debtWalk;
    // A debt picture walked from a stale card balance is an estimate.
    const staleCardBalances = staleCardBalanceList(walkOpts.debts);
    const debtPictureStatus = staleCardBalances.length ? 'estimated' : 'calculated';
    const staleCardBalanceNote = staleCardBalances.length ? { staleBalances: staleCardBalances } : {};
    const sim = ctx.sim;
    // Attribute the period's costs from the events the cash walk applied.
    const events = sim.events;
    const regime = ctx.regime;
    const regimeReady = ctx.regimeReady;
    const estimatedThrough = ctx.estimatedThrough;
    const unavailableAfter = ctx.unavailableAfter;

    function isDalePayrollOrBonusIncome(event) {
      if (!event || event.kind !== 'income') return false;
      return isDalePayrollStream(incomeStreamFor(plan, event));
    }

    const normalSpending = ctx.normalSpending;
    const recentBaseline = !!(normalSpending && normalSpending.status === 'ready');
    const weeklyWasOverridden = ctx.weeklyOverride != null;
    const spendPublication = {
      weeklyVariable: weekly,
      status: weeklyWasOverridden ? 'calculated' : (recentBaseline ? 'estimated' : 'calculated'),
      source: weeklyWasOverridden
        ? 'user-planning-setting'
        : (recentBaseline ? 'provisional-recent-pay-period' : 'budgetBreakdown.planned'),
      historicalActuals: recentBaseline ? 'recent-two-period-baseline' : 'excluded',
    };
    const byDate = new Map(sim.daily.map(row => [row.date, row]));
    const spanPictureInput = {
      plan,
      allEvents: events,
      weeklyVariable: weekly,
      walkDaily: sim.daily,
      walkStart: day,
      // Walk-owned per-payment debt attribution, keyed by extra event date.
      // The span picture joins it to this span's extra events by date — the
      // same key the walk recorded — so a pay period reprints where its own
      // extra payment actually went. Absent when the walk did not run.
      extraDebtAllocation: (debtWalk && debtWalk.extraDebtAllocation) || null,
      isDalePayrollOrBonusIncome,
      regimeReady,
      estimatedThrough,
      unavailableAfter,
      periods: opts.periods,
      breakdownOpts: Object.assign({}, opts, { asOf: day }),
      normalSpending,
      householdBudgetStatus: spendPublication.status,
    };
    const months = calendarMonthsIntersecting(horizon.start, horizon.end);
    const monthEndAmount = value => value == null ? null : roundCent(value);
    const series = months.map(span => {
      const close = byDate.get(span.end) || null;
      const picture = baselineTrajectorySpanPicture(Object.assign({}, spanPictureInput, {
        span,
        close,
        householdBudgetIdentity: recentBaseline
          ? 'simulate provisional recent pay-period normal spending applied days in month'
          : 'simulate weeklyVariable applied days in month',
        spanNoun: 'month',
        closeMissingReason: 'Forecast could not read month-end cash.',
      }));
      let debtPicture = {
        status: 'unavailable',
        reason: 'No coupled debt walk was available for this month.',
      };
      if (walkOpts.debts.length) {
        const monthDays = diffDays(day, span.end) + 1;
        if (monthDays > 0) {
          const walked = projectDebts(plan, walkOpts.debts, day, Object.assign({}, walkOpts, {
            debtHorizonDays: monthDays,
          }));
          const mark = walked && walked.marks && walked.marks.length
            ? walked.marks[walked.marks.length - 1] : null;
          if (mark) {
            debtPicture = {
              status: debtPictureStatus, ...staleCardBalanceNote,
              asOf: mark.date,
              consumer: monthEndAmount(mark.consumer),
              secured: monthEndAmount(mark.secured),
              heloc: monthEndAmount(mark.heloc),
              headroom: monthEndAmount(mark.headroom),
              interestToDate: monthEndAmount(mark.interestToDate),
              debts: (mark.debts || []).map(d => ({
                id: d.id,
                label: d.label,
                balance: monthEndAmount(d.balance),
                paid: monthEndAmount(d.paid),
                interest: monthEndAmount(d.interest),
              })),
            };
          }
        }
      } else {
        debtPicture = {
          status: debtPictureStatus, ...staleCardBalanceNote,
          asOf: span.end,
          consumer: 0,
          secured: 0,
          heloc: 0,
          headroom: 0,
          interestToDate: 0,
          debts: [],
        };
      }

      return {
        month: span.month,
        start: span.start,
        end: span.end,
        spend: Object.assign({}, spendPublication),
        debt: debtPicture,
        income: picture.income,
        cash: picture.cash,
        stage1: picture.stage1,
        stage2: picture.stage2,
        stage3: picture.stage3,
      };
    });

    const payPeriodSpans = seaspanPayPeriodsIntersecting(plan, horizon.start, horizon.end);
    const payPeriods = payPeriodSpans.map(span => {
      const close = byDate.get(span.end) || null;
      const picture = baselineTrajectorySpanPicture(Object.assign({}, spanPictureInput, {
        span,
        close,
        householdBudgetIdentity: recentBaseline
          ? 'simulate provisional recent pay-period normal spending applied days in pay-period'
          : 'simulate weeklyVariable applied days in pay-period',
        spanNoun: 'pay period',
        closeMissingReason: 'Forecast could not read pay-period-end cash.',
      }));
      return {
        id: span.payday,
        payday: span.payday,
        nextPayday: span.nextPayday,
        start: span.start,
        end: span.end,
        rangeLabel: span.rangeLabel,
        cycleStart: span.cycleStart,
        cycleEnd: span.cycleEnd,
        cycleRangeLabel: span.cycleRangeLabel,
        windowKind: span.windowKind,
        displayIdentity: span.displayIdentity,
        calendar: 'seaspan-spending-cycle',
        spend: Object.assign({}, spendPublication),
        income: picture.income,
        cash: picture.cash,
        stage1: picture.stage1,
        stage2: picture.stage2,
        stage3: picture.stage3,
      };
    });

    applyRoadAheadMonthCloseFunding(series, payPeriods, events, day, plan);


    return {
      status: 'ready',
      calculator: 'Forecast',
      writesCanonicalState: false,
      productionWrite: false,
      actionPermission: 'not-granted',
      recommendation: null,
      ranking: null,
      affordability: null,
      asOf: day,
      horizon: { start: horizon.start, end: horizon.end, days: horizon.days },
      weeklyVariable: {
        amount: weekly,
        status: spendPublication.status,
        source: spendPublication.source,
        historicalActuals: spendPublication.historicalActuals,
      },
      normalSpending,
      roadAheadSurplusDeficit: {
        identity: 'standalone-period-surplus-deficit',
        priorPeriodSurplus: 'excluded',
        source: 'stage3.result',
        cumulativeCash: 'not-this-result',
        monthFunding: 'pay-period-close-available-surplus',
        monthFuturePeriodSurplus: 'excluded',
      },
      incomeRegimes: [
        {
          id: 'current-modelled-dale-net',
          through: '2026-12-31',
          status: 'modelled',
          note: 'Current modelled Dale net through 2026-12-31. January deposit-year CPP/EI reset is the evidenced boundary.',
        },
        {
          id: '2027-payroll-bonus',
          from: '2027-01-01',
          through: estimatedThrough || null,
          status: regimeReady ? 'estimated' : 'unavailable',
          boundary: 'deposit-year-cpp-ei-reset',
          reason: regimeReady
            ? 'From 2027-01-01 through the owner-authorized year, Dale/Seaspan payroll and bonus are an evidence-derived ESTIMATED regime. Planning estimate — not verified future pay. Not $0 and not expandEvents-carried 2026 post-CPP/EI-max net.'
            : 'From 2027-01-01, Dale payroll/bonus remain unmodelled. Not $0 and not expandEvents-carried 2026 post-CPP/EI-max net. January deposit-year CPP/EI reset is the evidenced boundary.',
        },
        {
          id: '2027-dated-income-regimes',
          from: '2027-01-01',
          through: estimatedThrough || null,
          status: regimeReady ? 'estimated' : 'unavailable',
          reason: regimeReady
            ? 'Dated 2027 Dale/Seaspan income is estimated from salary evidence, plan.payrollPlanningAssumptions, and last-published CRA statutory tables. The estimate is authorized only through that owner-stated year.'
            : 'Dated 2027 income regimes are named and fail-closed. No 2027 Dale net is modelled.',
        },
        {
          id: 'after-2027-payroll-bonus',
          from: unavailableAfter || '2028-01-01',
          status: 'unavailable',
          boundary: 'authorized-2027-regime-ends',
          reason: 'After the owner-authorized payroll year, Dale/Seaspan payroll and bonus remain unmodelled until a later regime is authorized and independently proved. Not $0 and not the authorized estimated raise, bonus, or last-published statutory carry-forward.',
        },
      ],
      savingsFundingTimeline: savingsFundingTimeline(plan, debts, day, opts),
      months: series,
      payPeriods,
      additionalCashRequired: additionalCashRequiredPacket(plan, sim.min && sim.min.balance),
      provenance: {
        calculator: 'Forecast',
        primitives: ['knowledgeHorizon', 'budgetBreakdown', 'simulate', 'projectDebts', 'daleEstimatedPayrollDeposits', 'classifyCurrentPeriodTransaction', 'spendingCycle'],
        cashBaseline: recentBaseline
          ? 'provisional-recent-pay-period'
          : 'budgetBreakdown-planned-weekly',
        historicalActuals: recentBaseline ? 'recent-two-period-baseline' : 'excluded',
        recommendWeeklyCap: 'not-used',
        knowledgeHorizon: 'incumbent-unmodified',
        availableCreditIsNotCash: true,
        fundingStages: 'walk-derived',
        fundingStagesPolicyThresholds: 'none',
        fundingStage3: 'plan.defaults.extraDebtMonthly',
        fundingStage3Scenario: 'not-used',
        fundingStage3NextDollar: 'not-used',
        additionalCashRequired: 'simulate-zero-floor-walk-min',
        additionalCashRequiredFundingFloor: 0,
        additionalCashRequiredPeriodStageDeficits: 'must-not-be-summed',
        additionalCashRequiredFundedBy: 'designated-savings-balance-evidence',
        additionalCashRequiredPlannedContribution: 'not-used',
        additionalCashRequiredRemaining: 'max(0, amount - fundedByDesignatedSavings)',
        payPeriodSeries: payPeriodSpans.length ? 'seaspan-spending-cycle' : 'unavailable',
        payPeriodFundingStages: 'walk-derived',
        monthFunding: 'seaspan-pay-period-close',
        monthFundingCalendarTrajectory: 'retained-on-cash-debt-pressure',
        monthFundingFutureSurplus: 'excluded-until-pay-period-closes',
        incomeRegimesImplemented: regimeReady,
        incomeRegimesNamedFailClosed: !regimeReady,
        incomeRegimesDollarModel: regimeReady,
        dalePayrollModelledThrough: '2026-12-31',
        dalePayrollEstimatedFrom: regimeReady ? '2027-01-01' : null,
        dalePayrollEstimatedThrough: regimeReady ? estimatedThrough : null,
        dalePayrollUnavailableFrom: regimeReady ? unavailableAfter : '2027-01-01',
        dalePayrollBoundary: 'deposit-year-cpp-ei-reset',
        dalePayrollTrust: regimeReady ? 'estimated' : 'unavailable',
        expandEvents2027DaleIncome: regimeReady ? 'replaced-trajectory-local' : 'not-published',
        statutory2027: regimeReady ? 'cra-2027-published-contributions;tax-cra-2027-published' : null,
        planningAssumptions: regimeReady ? regime.planningAssumptions : null,
        ranking: null,
        recommendation: null,
        affordability: null,
      },
    };
  }

  // ---------------------------------------------------------------- budget inputs
  // Finish-line audit finding 12 (#821 6788704527): the Budget page
  // (public/plan.js) and the assistant packet (scripts/assistant-packet.js,
  // read by other AI tools that then advise the household) must answer the
  // same question. These builders are the ONE place either consumer forms
  // its Forecast inputs, so the same served data gives both the same
  // recommend, trajectory and budgetBreakdown calls. `knobs` are the
  // worksheet inputs (always plan.defaults since #1068; the page passes its
  // in-session state, the packet passes none).

  return {
    projectDebts, baselineTrajectory, CRA_2027_FEDERAL, t4127FederalAnnualTax, baselineTrajectoryWalk: prepareBaselineTrajectoryWalk,
  };
});
