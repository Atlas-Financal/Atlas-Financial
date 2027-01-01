'use strict';
/* Forecast page publications, using the shared helpers supplied by Forecast. */
(function (root, factory) {
  // A3 step 6a: this module's exports that Forecast publishes (public/forecast-registry.js).
  factory.publicExports = ['stackCreditBreakdown', 'heldCardLineCoversPayerGap', 'budgetSettlementIndependentFacts', 'otherIncomeReceiptScope'];
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') module.exports = factory;
  else root.ForecastPagePublication = factory;
})(typeof window !== 'undefined' ? window : globalThis, function createPagePublication(lookup) {
  const {
    addDays, aggregateCommitmentCost, BILLS_ACCOUNT_ID, CardPeriodMovement, DESIGNATED_RESERVE_ID, billScheduleDisplayTrust, billsAccountReadingByPublication,
    missingPayBusinessDaysAfter, MISSING_DEPOSIT_BUSINESS_DAYS, incomeReceivedAmount, incomeClassOfStream,
    billsAccountTransactionsByPublication, calendarIncomeContribution, currentPeriodActualsPacket, historicalIncomeRowUnproven,
    expandEvents, financialDate, periodBillLoadPartsByPeriod, periodCardCredit, periodCardCreditByPeriod, periodWaterfallTotalTrust,
    householdInternalMovements, householdRowSpent, independentCardPlan, closeCardHold, roundCent, savingsCommitmentId, savingsDate, savingsLinkTarget, savingsOccurrenceCutoff, skipSplitParent,
    billAssignedAmount, stackBillPartContext, stackBillPartOf, provedPostedPaymentSuccessor, moneyBackShare,
  } = lookup;
  // Stack Wallet (owner decision, Dale, #821 7013976545, waterfall option 3;
  // reshaped by Dale to Income − Bills − Budget − Mortgage − Credit). The one
  // home of each pay period's `stackSummary`: it runs on the exported result
  // after every withholding pass, so each key is read from the period's final
  // published figures and can never disagree with them. Each key has its own
  // builder (income, bills and surplus here; the cards key of the same build
  // adds its builder beside them). The plan, as-of and options are passed for
  // a builder that needs them.
  // OD-045 for the Credit rows (BUILD 7 amendment, #1611 7176284777; lead dispositions and review on #1671). A held card line
  // from an earlier reading of the same household, context and period stands in for the current one only when the two are
  // the same reading in every figure the current one still knows:
  //   * the held line's target, Paid back and Still to pay back are all known;
  //   * the current minimum equals the held one (a changed minimum never shows a stale minimum or minimum tick);
  //   * nothing current contradicts the paying side: no unidentified return or destination conflict among the unconfirmed
  //     payments, and no reversal, conflict, unreadable, duplicate or uninspected row in the card's Paid back or Still to pay
  //     back reasons (these withhold the current figures and must not be papered over by an older reading);
  //   * the charges side: withheld now (#1669's thin card feed, where a known current Paid back keeps #1669's rule of one
  //     coherent dated reading, and a withheld one must be the payer gap alone), or unchanged in charges and target while
  //     the paid side is withheld for the payer gap alone.
  // heldCardLineCoversPayerGap is the payer-gap case the memory uses to keep the held line instead of letting the gap
  // reading evict it; heldCardLineStandsIn is the whole rule publishStackSummary applies before showing it, estimated.
  const PAYER_COVERAGE_GAPS = new Set(['paying-side-coverage-incomplete', 'paying-account-not-observed']);
  const heldCents = figure => (figure && Number.isFinite(figure.amount) ? Math.round(figure.amount * 100) : null);
  function payerGapOnly(paid) {
    return !!paid && paid.amount === null && Array.isArray(paid.reasons)
      && paid.reasons.some(reason => PAYER_COVERAGE_GAPS.has(reason))
      && paid.reasons.every(reason => reason === 'paid-unavailable' || PAYER_COVERAGE_GAPS.has(reason));
  }
  // A silent card feed also takes away the proof that nothing was repaid (card-period's repayment-zero-unproved). That is a gap in this
  // reading, not a contradiction of the held spending. It proves no payment either (currentMinimumOnDatedActivity).
  const UNPROVED_ZERO = new Set(['paid-unavailable', 'repayment-zero-unproved', 'no-confirmed-paying-side-payments']);
  function unprovedZeroOnly(paid) {
    return !!paid && paid.amount === null && Array.isArray(paid.reasons) && paid.reasons.includes('repayment-zero-unproved')
      && paid.reasons.every(reason => UNPROVED_ZERO.has(reason) || PAYER_COVERAGE_GAPS.has(reason));
  }
  function heldLineComplete(line, held) {
    return !!held && [held.target, held.stillToPayBack, held.paidBack].every(figure => heldCents(figure) !== null)
      && heldCents(line && line.minimum) === heldCents(held.minimum);
  }
  // Display veto only. Consume each dated purchase once so an identical
  // second purchase is visible even when a separate credit hides net Spent. A purchase whose category is not confirmed yet is one too.
  function hasNewPostedCharge(line, held) {
    const charges = rows => (Array.isArray(rows) ? rows : []).filter(row =>
      (row?.kind === 'charge' || (row?.kind === 'movement-unconfirmed' && row.amount > 0)) && !row.pending && Number.isFinite(row.amount));
    const key = row => JSON.stringify([row.date, row.name, Math.round(row.amount * 100)]);
    const counts = new Map();
    for (const row of charges(held.transactions)) {
      const id = key(row);
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    for (const row of charges(line.transactions)) {
      const id = key(row);
      if (!counts.get(id)) return true;
      counts.set(id, counts.get(id) - 1);
    }
    return false;
  }
  function heldCardLineCoversPayerGap(line, held) {
    return heldLineComplete(line, held) && payerGapOnly(line && line.paidBack) && !hasNewPostedCharge(line, held)
      && heldCents(line.spent) !== null && heldCents(line.spent) === heldCents(held.spent)
      && heldCents(line.target) !== null && heldCents(line.target) === heldCents(held.target);
  }
  const PAYING_SIDE_CONTRADICTIONS = new Set(['payment-direction-unresolved', 'card-payment-destination-conflict',
    'paying-side-evidence-unconfirmed', 'duplicate-identity', 'transaction-date-unqualified', 'transaction-amount-unqualified',
    'paying-side-rows-uninspected']);
  function heldCardLineStandsIn(line, held, unconfirmedPayments) {
    if (!heldLineComplete(line, held)) return false;
    // A credit that could be a refund or a receipt is evidence against
    // the old net amount, even when no other purchase has appeared.
    if (line.spent?.reasons?.includes('card-credit-purpose-unconfirmed')) return false;
    const reasons = [].concat((line.paidBack && line.paidBack.reasons) || [], (line.stillToPayBack && line.stillToPayBack.reasons) || []);
    if (reasons.some(reason => PAYING_SIDE_CONTRADICTIONS.has(reason))
      || (unconfirmedPayments || []).some(payment => payment && (payment.amount < 0 || payment.reason === 'card-payment-destination-conflict'))) return false;
    if (line.spent.amount !== null) return heldCardLineCoversPayerGap(line, held);
    return !hasNewPostedCharge(line, held) && (heldCents(line.paidBack) !== null || payerGapOnly(line.paidBack)
      || unprovedZeroOnly(line.paidBack));
  }
  function estimateStackCredit(node) {
    if (Array.isArray(node)) return node.map(estimateStackCredit);
    if (!node || typeof node !== 'object') return node;
    return Object.fromEntries(Object.entries(node).map(([k, v]) => [k,
      /trust$/i.test(k) && (v === 'calculated' || v === 'verified') ? 'estimated' : estimateStackCredit(v)]));
  }

  // Keep the prior purchase pair together. A separate complete payer read
  // still owns its sent list and the current statement minimum. Neither
  // grants proof that a given purchase was repaid.
  function currentMinimumOnDatedActivity(line, held) {
    const { observedAt, asOf: _asOf, ...datedLine } = held;
    const shown = { ...estimateStackCredit(datedLine), ...(line.noFeed === true ? { noFeed: true } : {}),
      deduction: line.deduction, activityObservedAt: observedAt };
    // Yesterday's spending may stand; what was paid is today's to say, whichever other card is unread. No payment seen counts as
    // an estimated zero, as on any line. Only a paying account nobody read today (the payer gap) leaves yesterday's payment.
    if (line.activity && shown.activity) {
      // The payments from other own accounts are today's too: they do not wait for the card.
      if (line.activity.otherAccounts) shown.activity.otherAccounts = line.activity.otherAccounts;
      else delete shown.activity.otherAccounts;
    }
    const unproved = unprovedZeroOnly(line.paidBack);
    const paidToday = unproved ? 0 : heldCents(line.paidBack);
    const own = keys => { for (const key of keys) { if (Object.hasOwn(line, key)) shown[key] = line[key]; else delete shown[key]; } };
    if (unproved || (paidToday !== null && paidToday !== heldCents(held.paidBack))) own(['minimumPaid', 'minimumCovered', 'minimumRemainder']);
    if (paidToday !== null && paidToday !== heldCents(held.paidBack)) {
      const owed = heldCents(held.target), bought = heldCents(held.spent), figure = cents => ({ amount: cents / 100, trust: 'estimated', reasons: [] });
      own(['postedPaymentSent']);
      for (const key of ['confirmedPaymentTotal', 'paymentAboveSpending', 'displayRepayment']) delete shown[key];
      Object.assign(shown, { paidBack: figure(paidToday), paidToward: figure(paidToday), stillToPayBack: figure(Math.max(0, owed - paidToday)),
        targetCovered: { value: paidToday >= owed, trust: 'estimated', reasons: [] } });
      if (held.currentPurchaseRepayment && bought >= 0) {
        shown.currentPurchaseRepayment = figure(Math.min(paidToday, bought));
        shown.currentPurchaseRemainder = CardPeriodMovement.currentPurchaseRemainder(shown.spent, shown.currentPurchaseRepayment);
        if (paidToday > 0) shown.confirmedPaymentTotal = figure(paidToday);
      }
      if (shown.activity) Object.assign(shown.activity, { payments: line.activity?.payments || [], pendingPayments: line.activity?.pendingPayments || [],
        cardSide: line.activity?.cardSide || [] });
    }
    if (!Array.isArray(line.activity?.payments) || !shown.activity
        || heldCents(line.paidToward) === null || line.paidToward.reasons?.includes('paid-unavailable-counted-as-zero')
        || heldCents(line.minimumPaid) === null || typeof line.minimumCovered?.value !== 'boolean') return shown;
    shown.minimum = line.minimum;
    shown.minimumCovered = line.minimumCovered;
    shown.minimumPaid = line.minimumPaid;
    shown.paidToward = line.paidToward;
    if (line.postedPaymentSent) shown.postedPaymentSent = line.postedPaymentSent;
    else delete shown.postedPaymentSent;
    shown.activity.payments = line.activity.payments;
    shown.activity.pendingPayments = line.activity.pendingPayments;
    shown.activity.paymentsAsOf = line.activity.paymentsAsOf || line.activity.asOf;
    return shown;
  }

  // Never blank (owner rule): a Credit line whose card's own activity is To confirm (built in card-period's stackCreditLines) is
  // never swapped for an earlier reading of that card.
  const cardLineUnconfirmed = line => !!line && Array.isArray(line.stillToPayBack && line.stillToPayBack.reasons)
    && line.stillToPayBack.reasons.includes('card-activity-unexpected');

  // The retained line is a dated display only. It cannot contribute to the
  // current Credit term, head totals or the future cash walk.
  const cardHoldReason = 'card-purchase-coverage-unconfirmed';
  const cardHoldAmount = () => ({ amount: null, trust: 'unavailable', reasons: [cardHoldReason] });
  // SEAM1-r3 fix 1 (THE ONE RULE): a held card's own deduction that does not contain the unknown. It is supported and counts
  // none of the card's own (held) purchases as already counted in the Budget, so an unresolved credit or receipt on that
  // card, which can only lower it, cannot change it.
  const heldCardDeductionStands = line => !!line && line.id !== 'heloc' && Number.isFinite(line.deduction?.amount)
    && ['calculated', 'estimated'].includes(line.deduction.trust)
    && (line.deduction.alreadyCounted ?? 0) === 0 && (line.deduction.countedOffset ?? 0) === 0;
  const cardHoldCheck = () => ({ value: 'unknown', trust: 'unavailable', reasons: [cardHoldReason] });
  function scopedCreditLine(line, held) {
    if (heldLineComplete(line, held) && savingsDate(held.asOf)) {
      const { observedAt, asOf, ...dated } = held;
      return { ...estimateStackCredit(dated), ...(line.noFeed === true ? { noFeed: true } : {}), deduction: cardHoldAmount(), currentPurchaseRepayment: cardHoldAmount(), cardActivityHold: true,
        targetCovered: cardHoldCheck(), minimumCovered: cardHoldCheck(), status: null,
        activityObservedAt: observedAt, cardActivityAsOf: asOf };
    }
    return { id: line.id, label: line.label, ...(line.noFeed === true ? { noFeed: true } : {}), status: null, statusReasons: [cardHoldReason],
      cardActivityHold: true, transactions: [],
      ...Object.fromEntries(['paid', 'spent', 'net', 'balance', 'minimum', 'target', 'deduction', 'paidToward',
        'paidBack', 'stillToPayBack', 'toGo', 'minimumPaid', 'currentPurchaseRepayment'].map(key => [key, cardHoldAmount()])),
      targetCovered: cardHoldCheck(), minimumCovered: cardHoldCheck() };
  }
  // `subtotal` is the partial head's display-only subtotal recomputed over the scoped lines by the one rule (creditHeadTotals): only a
  // card-local hold passes one, and only over lines the hold left untouched; a shared hold passes none.
  function scopedCreditTotals(totals, subtotal = null) {
    return Object.fromEntries(Object.entries(totals).map(([key, value]) => {
      if (key === 'completeness') return [key, 'none'];
      if (key === 'reasons') return [key, [cardHoldReason]];
      if (key === 'currentSubtotal') return [key, subtotal];
      if (/Trust$|^trust$/.test(key)) return [key, 'unavailable'];
      if (typeof value === 'number') return [key, null];
      if (value && Object.hasOwn(value, 'amount')) return [key, cardHoldAmount()];
      if (value && Object.hasOwn(value, 'value')) return [key, cardHoldCheck()];
      return [key, value];
    }));
  }

  function datedCardBalance(balance, asOf) {
    return heldCents(balance) !== null && savingsDate(balance.asOf) && balance.asOf <= asOf
      && ['calculated', 'estimated', 'verified'].includes(balance.trust);
  }
  // Only a line built from this observation can enter memory. A dated
  // replay can look identical but never receives this process-local mark.
  const delayedCardReads = new WeakSet();
  // An independent balance still advances when movement coverage thins.
  // Never capture a displayed fallback as a new observation.
  function cardDisplaySnapshot(lines, period, asOf, views, data) {
    const balances = lines.filter(line => line.id !== 'heloc' && !line.balance?.observedAt && datedCardBalance(line.balance, asOf))
      .map(({ id, balance }) => ({ id, balance }));
    const cards = lines.filter(card => (!card.activityObservedAt || delayedCardReads.has(card))
      && !card.cardActivityHold && Number.isFinite(card.spent.amount))
      .map(({ deduction, activityObservedAt, ...line }) => line);
    // Reuse the worker's Forecast result. Only the private observation
    // slot receives these local row references. No second Forecast walk.
    const prior = views?.find(row => row.end === addDays(period.start, -1) && !row.capturedClose);
    const budget = prior?.householdBudget?.filter(item => !item.informational && item.reconMatchesSpent === true
      && !item.withheldReason && !item.projected && !item.alsoCounted?.length && Number.isFinite(item.spent)
      && item.spent === item.hold && Number.isFinite(item.planned)).map(item => ({
        id: item.id, planned: item.planned, spent: item.spent,
        entries: (item.recon || []).filter(reconRowCounted).map(({ id, date, amount }) => ({ id, date, amount })),
      }));
    // The finished period as this whole read has it, for a purchase that comes in late: what each category spent, each card's row as the
    // page draws it with what was bought on it, and the card payments nobody named. Nothing while one category's rows and its figure disagree.
    const bought = line => (line.transactions || []).reduce((sum, tx) => sum + (!tx.pending && ['charge', 'interest', 'refund'].includes(tx.kind) ? Math.round(tx.amount * 100) : 0), 0);
    const wholeOf = view => {
      const spentRows = (view?.householdBudget || []).filter(item => item && !item.informational);
      if (!spentRows.length || !spentRows.every(item => item.reconMatchesSpent === true && !item.withheldReason && !item.projected
        && Number.isFinite(item.spent))) return null;
      const drawn = CardPeriodMovement.creditDisplayView(view)?.stackSummary?.credit;
      const beside = besideByPeriod.get(view), besideHeld = besideHeldByPeriod.get(view), besidePayDown = besidePayDownByPeriod.get(view);
      // The same Budget return rule publishes its proved original purchase. A category-only or cross-card credit proves no movement of a paid purchase into this card's Credit term.
      const packet = data?.liveOverlay?.currentPeriodActuals, byId = new Map((packet?.transactions || []).map(tx => [String(tx.id), tx]));
      const cardCategoryReturns = [];
      const cardReturnProofs = spentRows.flatMap(item => (item.recon || []).filter(reconRowCounted).flatMap(row => {
        const tx = byId.get(String(row.id)), cents = stackCents(-row.amount);
        if (!(cents > 0) || tx?.accountRole !== 'revolving-credit' || tx.savingsPostingEvidence !== 'posted' || tx.currency !== 'cad'
            || tx.pendingPostedAmbiguous || tx.pendingPostedDuplicate || tx.contradictoryEvidence) return [];
        const share = moneyBackShare(tx, packet, data.plan, {}, view.start, view.end), original = share?.purchases?.length === 1 && share.purchases[0];
        // The category-only fallback may show money back on a Budget line, but it proves no card purchase.
        // A late card-side credit must not release cash from a saved period on that answer alone.
        if (share?.purchases?.length === 0 && !share.linked && !share.parent && stackCents(share.matched) === cents) cardCategoryReturns.push([String(row.id), cents]);
        return original && original.account === tx.atlasAccountId && original.late === false && original.cents === cents && stackCents(share.matched) === cents
          && share.excess === 0 ? [[String(row.id), original.ref, tx.atlasAccountId, cents]] : [];
      }));
      const ownMoves = (drawn?.unconfirmedPayments || []).reduce((sum, row) => sum + (row?.ownMove === true && !row.fromSavings && row.amount > 0 ? stackCents(row.amount) : 0), 0);
      return { unnamed: unidentifiedPaymentCents(drawn), ...(cardReturnProofs.length ? { cardReturnProofs } : {}), ...(cardCategoryReturns.length ? { cardCategoryReturns } : {}), ...(ownMoves > 0 ? { ownMoves } : {}), ...(Number.isSafeInteger(beside) ? { beside, besideHeld, ...(besidePayDown ? { besidePayDown } : {}) } : {}),
        rows: spentRows.map(({ id, label, spent, recon }) => ({ id, label, spent, entries: (recon || []).filter(reconRowCounted).map(({ id, amount }) => ({ id, amount })) })),
        credit: { paid: drawn?.totals?.rowTotals?.paid ?? null, rows: (drawn?.lines || []).filter(line => line?.creditRow).map(line => [line.id, line.creditRow.paid, line.creditRow.total > (line.minimum?.amount || 0) ? line.creditRow.total : line.spent?.amount || 0, bought(line),
          line.id !== 'heloc' && line.minimumPaidBefore || 0]) } };
    };
    const whole = wholeOf(prior);
    // The finished periods before it, for a server that begins without its kept picture (closed-period-display.js).
    const older = (views || []).filter(row => row.end < prior?.start && !row.capturedClose)
      .map(row => ({ start: row.start, end: row.end, whole: wholeOf(row) })).filter(row => row.whole);
    const actual = prior?.stackSummary?.surplus;
    const transferred = actual?.basis === 'posted-payday-transfer' && actual.trust === 'calculated'
      ? paydayPairs(data.plan, data.liveOverlay).filter(row => row.date === actual.asOf)
        .map(row => [row.sourceTransactionId, row.destinationTransactionId, row.amount]) : [];
    return { start: period.start, end: period.end, cards, balances,
      ...(budget?.length || transferred.length || whole ? { previousBudget: { start: prior.start, end: prior.end, budget: budget || [], whole, older,
        ...(transferred.length ? { transfer: { date: actual.asOf, total: actual.amount, pairs: transferred } } : {}) } } : {}) };
  }
  // Stock and period activity have separate clocks. Use the latest dated
  // balance for display only, after deductions and totals have been decided.
  function latestCardBalances(credit, currentLines, activity, asOf) {
    const prior = Array.isArray(activity?.balances) ? activity.balances : [];
    const lines = credit.lines.map((line, i) => {
      if (line.id === 'heloc' || currentLines[i]?.id !== line.id) return line;
      const current = currentLines[i].balance;
      const held = prior.find(row => row?.id === line.id);
      let balance = current;
      const dated = datedCardBalance(current, asOf);
      if (datedCardBalance(held?.balance, asOf) && Number.isFinite(Date.parse(held.observedAt))
        && (!dated || held.balance.asOf > current.asOf)) {
        balance = { ...held.balance, trust: 'estimated', observedAt: held.observedAt };
      } else if (!dated && line.activityObservedAt && datedCardBalance(line.balance, asOf)) {
        balance = { ...line.balance, trust: 'estimated', observedAt: line.activityObservedAt };
      } else if (!dated && line.cardActivityHold) {
        return line;
      }
      return balance === line.balance ? line : { ...line, balance };
    });
    // A scoped coverage hold deliberately suppresses totals. Only rebuild
    // an admitted balance summary, never lift a hold or change spending.
    const totals = credit.totals.balance?.completeness
      ? { ...credit.totals, balance: CardPeriodMovement.cardBalanceTotal(lines) } : credit.totals;
    return { ...credit, lines, totals };
  }

  // A dated card total describes the feed, not the day the page loaded.
  // Apply the date after allocation and prior-picture selection. Never change
  // a deduction, re-date a saved close or replace the independent payer read.
  function dateDelayedCards(credit, view, packet, asOf, prior) {
    if (!credit?.lines || view.role !== 'active' || view.capturedClose
        || packet?.observationAsOf !== asOf || !Array.isArray(packet.syncEvidence)
        || !savingsDate(packet.coverageThrough) || !savingsDate(asOf)
        || !(view.start <= asOf && asOf <= view.end)) return credit;
    const delayed = new Map();
    for (const row of packet.syncEvidence) {
      if (row?.role !== 'revolving-credit' || row.syncEvidence !== 'proven' || row.reason
          || !Number.isSafeInteger(row.cardLagDays) || row.cardLagDays <= 0 || row.cardLagDays > 3660000
          || packet.syncEvidence.filter(other => other?.id === row.id).length !== 1) continue;
      const day = addDays(packet.coverageThrough, -row.cardLagDays);
      if (savingsDate(day) && day < asOf) delayed.set(row.id, day);
    }
    if (!delayed.size) return credit;
    const cap = trust => trust == null || trust === 'calculated' || trust === 'verified' ? 'estimated' : trust;
    const reason = 'card-activity-delayed';
    const dated = (figure, withhold = false) => {
      if (!Number.isFinite(figure?.amount)) return figure;
      const reasons = [...new Set([...(figure.reasons || []), reason])];
      return withhold ? { amount: null, trust: 'unavailable', reasons } : { ...figure, trust: cap(figure.trust), reasons };
    };
    let changed = false;
    const lines = credit.lines.map(line => {
      const day = delayed.get(line.id);
      if (!day || line.cardActivityHold || line.activityObservedAt || !line.activity) return line;
      changed = true;
      const a = line.activity;
      const newer = rows => Array.isArray(rows) && rows.some(row => row.date > day);
      // A posted purchase can arrive before the account's next success
      // stamp. Keep the observed rows, but don't treat the gap as synced.
      const chargesThrough = (a.charges || []).reduce((latest, row) =>
        savingsDate(row.date) && row.date > latest && row.date <= asOf ? row.date : latest, day);
      const outside = chargesThrough < view.start;
      const missing = outside || line.spent?.amount === 0;
      // A later fetch can return an earlier feed cutoff. Keep the more
      // recent dated display only if the shorter read adds no contrary
      // evidence. The current payer, minimum, balance and deduction stand.
      const held = prior?.start === view.start && prior.end === view.end
        && prior.cards?.find(card => card.id === line.id);
      if (held && held.asOf <= asOf && (held.asOf > chargesThrough || (missing && held.asOf === chargesThrough))
          && Array.isArray(held.activity?.charges) && !cardLineUnconfirmed(line)
          && heldCardLineStandsIn({ ...line, spent: cardHoldAmount() }, held, credit.unconfirmedPayments)
          && ((missing && !a.charges?.length)
            || JSON.stringify(a.charges) === JSON.stringify(held.activity.charges.filter(row => row.date <= chargesThrough)))) {
        return { ...currentMinimumOnDatedActivity(line, held), balance: line.balance };
      }
      const cannotCompare = missing || chargesThrough !== day || newer(a.cardSide)
        || newer(a.payments) || newer(a.pendingPayments)
        || line.currentPurchaseRepayment?.amount === 0;
      const spent = dated(line.spent, missing);
      const repaid = dated(line.currentPurchaseRepayment, cannotCompare);
      // SEAM1-r4 (Amendment 3.1-1): a payment total rests on the card's own receipts; a delayed card feed keeps today's display.
      const { confirmedPaymentTotal: delayedFeedTotal, ...undatedLine } = line;
      const datedLine = { ...undatedLine, spent, currentPurchaseRepayment: repaid,
        currentPurchaseRemainder: CardPeriodMovement.currentPurchaseRemainder(spent, repaid),
        activityObservedAt: day, activity: { ...a, asOf: chargesThrough, paymentsAsOf: a.asOf,
          charges: missing ? null : a.charges },
        balance: line.balance?.asOf < asOf ? dated(line.balance) : line.balance,
        paid: dated(line.paid, outside || line.paid?.amount === 0),
        ...(missing ? { state: null, stateReasons: [reason], status: null, statusReasons: [reason] } : {}),
        net: dated(line.net, missing), toGo: dated(line.toGo, missing), target: dated(line.target),
        targetCovered: { ...line.targetCovered, trust: cap(line.targetCovered.trust) },
        stillToPayBack: dated(line.stillToPayBack, missing), deduction: dated(line.deduction) };
      delayedCardReads.add(datedLine);
      return datedLine;
    });
    if (!changed) return credit;
    // A missing purchase could affect any spending category. Keep every
    // supported amount and the original plan. Never upgrade an unknown tag.
    if (Number.isFinite(view.budgetHold)) view.budgetHoldTrust = cap(view.budgetHoldTrust);
    const hh = view.budgetProgress?.household;
    if (Number.isFinite(hh?.actual?.amount)) {
      view.budgetProgress = { ...view.budgetProgress, household: { ...hh,
        actual: { ...hh.actual, trust: cap(hh.actual.trust) },
        ...(Number.isFinite(hh.delta?.amount) ? { delta: { ...hh.delta, trust: cap(hh.delta.trust) } } : {}) } };
    }
    if (Number.isFinite(view.balanceAfterDeductions)) view.balanceAfterDeductionsTrust = cap(view.balanceAfterDeductionsTrust);
    if (Array.isArray(view.householdBudget)) view.householdBudget = view.householdBudget.map(row =>
      Number.isFinite(row.spent) ? { ...row, spentTrust: cap(row.spentTrust ?? row.trust), trust: cap(row.trust) } : row);
    const totals = credit.totals;
    const { currentSpent, currentRepaid, currentSubtotal } = CardPeriodMovement.creditHeadTotals(lines, credit.unconfirmedPayments);
    return { ...credit, lines, totals: { ...totals, trust: cap(totals.trust), target: dated(totals.target),
      targetCovered: { ...totals.targetCovered, trust: cap(totals.targetCovered.trust) },
      currentSpent, currentRepaid, currentSubtotal } };
  }

  const cashAssessmentByPeriod = new WeakMap();
  const laggedPeriodTerms = new WeakMap();
  // SEAM1 (Amendment 3.1-2): the active period's plan terms kept by recommend when a hold withholds the
  // cash terms. Read only to publish the supported deduction lines; never a Surplus amount on its own.
  const planTermsUnderHold = new WeakMap();
  function publishStackSummary(result, plan, asOf, opts) {
    // CORE1-r4 R48 (C): the page's figures need the reference calculator (public/forecast-core-figures.js). A page whose
    // calculator script did not load is a build mismatch: it fails loudly, before any figure is published, and the
    // Budget page shows its build-mismatch state (stack-shell.js). It never publishes partial figures without it.
    if (!CoreCalculator) {
      const error = new Error('forecast-build-mismatch: public/forecast-core-figures.js did not load');
      error.code = 'forecast-build-mismatch';
      throw error;
    }
    for (const view of (result && Array.isArray(result.payPeriodViews) ? result.payPeriodViews : [])) {
      if (!view || typeof view !== 'object') continue;
      // Exact oldest-first reallocation changes the two live occurrence
      // disclosures, not the amount the waterfall took or any saved close.
      // The row marks retain their original object identity and assigned cost.
      const reordered = !view.capturedClose&&!view.lookback&&['active','future'].includes(view.role)
        ? periodCardCreditByPeriod.get(view)?.reorderedFacts||[] : [];
      const reorderedDisplay=new Map();
      for(const row of reordered.length?(view.bills||[]):[]) {
        const carried=row.carriedRemainder, matches=reordered.filter(fact=>carried
          ? fact.reorderedAt===view.start&&fact.obligationId===carried.obligationId&&fact.due===carried.from&&fact.scheduled===carried.scheduledDate
          : row.id===fact.obligationId&&row.date===fact.due&&(row.scheduledDate||row.date)===fact.scheduled);
        if(matches.length!==1)continue;
        const fact=matches[0],due=stackCents(carried?.due??row.planned),left=Math.min(due,fact.left),covered=due-left;
        const sends=fact.provedSends.filter(send=>!carried||send.date>=view.start&&send.date<=view.end);
        if(!(due>0)||covered<=0||sends.reduce((sum,send)=>sum+send.cents,0)<covered)continue;
        const before=carried?0:Math.min(covered,sends.filter(send=>send.date<view.start).reduce((sum,send)=>sum+send.cents,0));
        const previous=row.status==='PAID'?0:isStackFigure(row.remaining)?stackCents(row.remaining):null;
        if(previous!==null&&isStackFigure(view.remainingBills))view.remainingBills=roundCent(view.remainingBills+(left-previous)/100);
        Object.assign(row,{actual:covered/100,remaining:left/100,status:left?'still due':'PAID',settlement:left?'upcoming':'represented',
          glanceKind:left?'still-due':'paid',householdPaymentStatus:left?'partial':'paid',issuerMinimumStatus:left?'unconfirmed':'satisfied',
          cashPaid:covered/100,cashSentDates:[...new Set(sends.map(send=>send.date))].sort(),cashInclusionStatus:'included',additionalCashRequired:left/100});
        if(left)delete row.cashPaymentStatus;
        if(row.minimumCoverage)row.minimumCoverage={...row.minimumCoverage,covered:covered/100,due:due/100,status:left?'partial':'covered-by-payment'};
        if(carried)row.carriedRemainder={...carried,covered:covered/100,left:left/100};
        const items=reorderedDisplay.get(fact.card)||[];items.push({due,left,before});reorderedDisplay.set(fact.card,items);
      }
      if(reorderedDisplay.size)view.paidBills=lookup.periodPaidBillDisclosure(view.bills);
      const bills = stackBills(view, asOf, opts);
      publishStackBillParts(view, bills, asOf, opts);
      stackBillsPaid(view, bills);
      // The view's one card-target publication (desk ruling (E)): built in the period loop; a view composed after it (a
      // saved close) gets its lines here, from its own bills split, for display only (its remainder is the saved one).
      if (!periodCardCreditByPeriod.has(view) && opts && view.start && view.end && view.operatingPlanUnavailable !== true) {
        const own = periodCardCredit(plan, opts.debts, asOf, { start: view.start, end: view.end }, opts,
          bills && Array.isArray(bills.cardMinimums) ? bills.cardMinimums : null, bills && bills.trust, null, undefined,
          result && result.cardPurchaseCoverage && Array.isArray(result.cardPurchaseCoverage.unconfirmedCards)
            ? result.cardPurchaseCoverage.unconfirmedCards : []);
        if (own) periodCardCreditByPeriod.set(view, { credit: own.credit, displayOnly: true });
      }
      let cardCredit = periodCardCreditByPeriod.get(view) || null;
      if(cardCredit?.credit&&reorderedDisplay.size){
        const lines=cardCredit.credit.lines.map(line=>{
          const pieces=reorderedDisplay.get(String(line.id));if(pieces?.length!==1)return line;
          const {due,left,before}=pieces[0];
          const next={...line,minimum:{...line.minimum,amount:due/100},minimumPaidBefore:before/100,minimumSettledBeforePeriod:before===due,
            minimumRemainder:{...line.minimumRemainder,amount:left/100,trust:line.minimumRemainder?.trust||'estimated',reasons:line.minimumRemainder?.reasons||[]}};
          if(next.deduction?.potFundedOffset!=null)next.deduction={...next.deduction,potFundedOffset:Math.min(next.deduction.potFundedOffset,before/100)};
          return next;
        });
        cardCredit={...cardCredit,credit:{...cardCredit.credit,lines}};periodCardCreditByPeriod.set(view,cardCredit);
      }
      // A later period estimated because today's cash is unconfirmed (estimateUnconfirmedOpeningPeriod, OD-022): its card
      // publication is capped the same way, so no figure in it reads more certain than the period allows.
      if (cardCredit && view.currentCashUnconfirmed && view.currentCashUnconfirmed.status === 'estimated') {
        const capTrust = t => t === 'unavailable' ? 'unavailable' : 'estimated';
        cardCredit = { ...cardCredit, credit: estimateStackCredit(cardCredit.credit), trust: capTrust(cardCredit.trust),
          ...(Object.hasOwn(cardCredit, 'remainderTrust') ? { remainderTrust: capTrust(cardCredit.remainderTrust) } : {}) };
        periodCardCreditByPeriod.set(view, cardCredit);
      }
      let credit = cardCredit?.credit || null;
      const currentLines = credit?.lines;
      if (credit && view.role === 'active' && !view.capturedClose && !result?.sharedCardRefresh
        && !result?.operatingPlanUnavailable && !result?.cardPurchaseCoverage?.unconfirmedCards?.length) {
        credit = CardPeriodMovement.withIndependentProgress(credit);
      }
      let creditBreakdown = stackCreditBreakdown(cardCredit, bills);
      const activity = opts?.lastKnownCardActivity;
      // Keep the current deduction and its trust. If the dropdown cannot
      // publish, a retained line would disagree with its minimum-only fallback.
      // Current and upcoming views only (basis 'targets'): a completed view's minimums breakdown (BUILD 7) never takes
      // retained lines, as before it published none.
      const scopedIds = new Set(result?.scopedCardRefresh === true
        ? (result.cardPurchaseCoverage?.refreshHoldCards || []).filter(card => card.periodStart === view.start).map(card => card.cardId) : []);
      // SEAM1 (Amendment 3.1-1): a scoped hold applies to the cards the calculation names, never to
      // their peers. The current period only; saved closes keep what they recorded.
      if (result?.scopedCardRefresh === true && !result.sharedCardRefresh && view.role === 'active' && !view.capturedClose) {
        for (const card of result.cardPurchaseCoverage?.holdAffectedCards || []) scopedIds.add(card.cardId);
      }
      // SEAM1-r3 fix 3 (walk line 4; Manual pp. 8, 17): a pending uncategorized card purchase counts once, right away, in
      // Other spending, in the card's spent and in what is still owing. It does not hold the card (the matcher no longer
      // publishes a pendingUnsortedCards hold list).
      const sharedHold = result?.sharedCardRefresh === true && view.role !== 'lookback' && !view.capturedClose;
      if (credit && (sharedHold || scopedIds.size)) {
        const dated = activity?.start === view.start && activity.end === view.end
          && Array.isArray(activity.cards) ? activity.cards : [];
        const gap = sharedHold && view.role === 'active'
          && (result.cardPurchaseCoverage?.pendingCreditDisplay || result.cardPurchaseCoverage?.pendingCreditPeers);
        const independent = sharedHold && view.role === 'active' && cardCredit?.independentPurchaseCards;
        const evidence = (gap || independent) && currentPeriodActualsPacket(opts);
        const observed = (gap ? gap.start === view.start : independent) && evidence?.transactionCoverage === 'complete'
          && evidence?.pendingCoverage === 'complete' && evidence.observationAsOf === asOf
          && !result.operatingPlanUnavailable
          && !credit.unconfirmedPayments.some(payment => payment.amount < 0)
          ? credit.lines.filter(line => (gap ? !(gap.excluded || [gap.cardId]).includes(line.id) : independent.has(line.id))
            && line.id !== 'heloc' && !line.noFeed
            && !line.activityObservedAt && !line.cardActivityHold && line.spent?.amount > 0
            && ['calculated', 'estimated'].includes(line.spent.trust)
            && Array.isArray(line.spent.reasons)
            && line.spent.reasons.every(reason => ['includes-pending', 'charge-category-unconfirmed'].includes(reason))
            && evidence.syncEvidence?.filter(row => row.id === line.id).length === 1
            && evidence.syncEvidence.some(row => row.id === line.id && row.syncEvidence === 'proven'
              && !row.reason && !row.cardLagDays)) : [];
        // Minimum ambiguity can affect repayment allocation, not a separately proved purchase.
        const peers = result.cardMinimumPayments?.status === 'unavailable' ? [] : observed.filter(line => Number.isFinite(line.currentPurchaseRepayment?.amount)
          && ['calculated', 'estimated'].includes(line.currentPurchaseRepayment.trust)
          && !line.currentPurchaseRepayment.reasons?.length);
        // Do not infer payment application from a bank debit. Preserve
        // known charges separately from net spend on a pending-credit card.
        const chargeRows = line => {
          const rows = line.activity?.charges;
          if (!gap?.excluded?.includes(line.id) || line.id === 'heloc' || line.noFeed || line.activityObservedAt
              || !Array.isArray(rows) || !rows.length || !line.spent?.reasons?.includes('card-credit-purpose-unconfirmed')
              || line.spent.reasons.some(k => !['card-credit-purpose-unconfirmed','includes-pending'].includes(k))
              || evidence?.transactionCoverage !== 'complete' || evidence.pendingCoverage !== 'complete'
              || evidence.observationAsOf !== asOf || gap.start !== view.start || result.operatingPlanUnavailable
              || !evidence.syncEvidence?.some(s => s.id === line.id && s.syncEvidence === 'proven' && !s.reason && !s.cardLagDays)
              || evidence.syncEvidence.filter(s => s.id === line.id).length !== 1
              || !rows.every(t => t.date >= view.start && t.date <= asOf && !t.pending
                && ['interest','charge'].includes(t.kind) && Number.isFinite(t.amount) && t.amount > 0)) return null;
          const total = rows.reduce((sum,t) => sum + stackCents(t.amount), 0);
          return Number.isSafeInteger(total) && total > 0 ? {amount:total/100,trust:'estimated'} : null;
        };
        // SEAM1-r3 fix 1 (Amendment 3.1-1; Manual p.25): pairing never changes what was spent, so a card held for a pairing
        // ambiguity alone keeps its own spent (pending purchases included, fix 3); only its paid-back side is dashed.
        const refreshHeld = new Set(result?.scopedCardRefresh === true ? (result.cardPurchaseCoverage?.refreshHoldCards || [])
          .filter(card => card.periodStart === view.start).map(card => card.cardId) : []);
        const pairOnlyIds = new Set(sharedHold ? [] : (result?.cardPurchaseCoverage?.holdAffectedCards || [])
          .filter(card => card && card.pairOnly === true && !refreshHeld.has(card.cardId)).map(card => card.cardId));
        const scopedLines = credit.lines.map(line => {
          if (!sharedHold && !scopedIds.has(line.id)) return line;
          const held = scopedCreditLine(line, sharedHold ? null : dated.find(card => card.id === line.id));
          if (pairOnlyIds.has(line.id) && line.id !== 'heloc' && Number.isFinite(line.spent?.amount)
            && ['calculated', 'estimated'].includes(line.spent.trust)) {
            return { ...held, spent: line.spent, activity: line.activity, transactions: line.transactions, independentSpend: true };
          }
          // This establishes what was sent, not how much ultimately
          // remained paid back or what was owed. Do not reuse it in totals.
          const sent = sharedHold && view.role === 'active' ? CardPeriodMovement.confirmedPaymentSent(line) : null;
          if (peers.includes(line)) return { ...held, spent: line.spent,
            ...(sent ? { confirmedPaymentSent: sent } : {}),
            currentPurchaseRepayment: line.currentPurchaseRepayment,
            currentPurchaseRemainder: line.currentPurchaseRemainder, activity: line.activity,
            transactions: line.transactions, independentPurchaseProgress: true };
          if (observed.includes(line)) return { ...held, spent: line.spent,
            activity: line.activity, transactions: line.transactions, independentSpend: true,
            ...(sent ? { confirmedPaymentSent: sent } : {}) };
          const charges = sharedHold && sent && chargeRows(line);
          if (charges) return { ...held, confirmedPaymentSent: sent, observedCharges: charges, activity: line.activity, transactions: line.transactions };
          // CR1 (owner direction): preserve independently proved spend/repayment through the
          // hold. The line keeps cardActivityHold and its dependent figures (deduction,
          // minimum, targetCovered) withheld; only line-local proved figures survive:
          // spent whose only reasons are includes-pending / charge-category-unconfirmed
          // (when a pending purchase is inside it, only POSTED charges are asserted; a
          // pending-only card asserts no spend) and a published repayment allocation with
          // no withholding reasons. No blanket unlock: every other figure stays held.
          const spendReasonsOk = Array.isArray(line.spent?.reasons)
            && line.spent.reasons.every(reason => ['includes-pending', 'charge-category-unconfirmed'].includes(reason));
          let keptSpent = null;
          if (line.id !== 'heloc' && !line.noFeed && Number.isFinite(line.spent?.amount)
            && ['calculated', 'estimated'].includes(line.spent.trust) && spendReasonsOk) {
            if (!line.spent.reasons.includes('includes-pending')) keptSpent = line.spent;
            else if (Array.isArray(line.activity?.charges)) {
              // activity.charges is already the outgoing (charge-like) subset; posted rows
              // of it are the proved posted spend (pending rows in the same list are not).
              const postedCents = line.activity.charges
                .filter(row => !row.pending && Number.isFinite(row.amount) && row.amount !== 0
                  && ['charge', 'interest', 'refund', 'movement-unconfirmed'].includes(row.kind))
                .reduce((sum, row) => sum + stackCents(row.amount), 0);
              if (Number.isSafeInteger(postedCents) && postedCents > 0) keptSpent = { amount: postedCents / 100, trust: 'estimated', reasons: [] };
            }
          }
          // A zero allocation is preserved only when a repayment is proved (paidBack > 0):
          // under the hold, an estimated $0 with no repayment evidence stays a dash.
          const repayOk = line.id !== 'heloc' && Number.isFinite(line.currentPurchaseRepayment?.amount)
            && ['calculated', 'estimated'].includes(line.currentPurchaseRepayment.trust)
            && Array.isArray(line.currentPurchaseRepayment.reasons) && !line.currentPurchaseRepayment.reasons.length
            && (line.currentPurchaseRepayment.amount > 0 || Number.isFinite(line.paymentAboveSpending?.amount)
              || (Number.isFinite(line.paidBack?.amount) && line.paidBack.amount > 0
                && ['calculated', 'estimated'].includes(line.paidBack.trust)));
          if (keptSpent || repayOk) return { ...held,
            ...(keptSpent ? { spent: keptSpent } : {}),
            ...(repayOk ? { currentPurchaseRepayment: line.currentPurchaseRepayment,
              currentPurchaseRemainder: line.currentPurchaseRemainder,
              ...(Number.isFinite(line.paidBack?.amount) ? { paidBack: line.paidBack } : {}),
              ...(line.paymentAboveSpending ? { paymentAboveSpending: line.paymentAboveSpending } : {}) } : {}),
            activity: line.activity, transactions: line.transactions,
            ...(keptSpent && repayOk ? { independentPurchaseProgress: true } : {}),
            ...(keptSpent && !repayOk ? { independentSpend: true } : {}),
            ...(repayOk && !keptSpent ? { independentPurchaseProgress: true } : {}),
            ...(sent ? { confirmedPaymentSent: sent } : {}) };
          return sent ? { ...held, confirmedPaymentSent: sent } : held;
        });
        // A card-local hold leaves an unaffected peer's own published pair as it was, so the partial subtotal over the untouched, fresh
        // lines survives (the held line never joins it); a shared hold, which invalidates every pair, withholds it.
        const peerSubtotal = sharedHold ? (peers.length
          ? CardPeriodMovement.creditHeadTotals(peers, credit.unconfirmedPayments, true).currentSubtotal : null) : CardPeriodMovement.creditHeadTotals(scopedLines, credit.unconfirmedPayments).currentSubtotal;
        // SEAM1-r3 fix 1 (Amendment 3.1-1, THE ONE RULE): the Credit deduction is withheld only when a held card's own
        // deduction enters it unsupported (the kept rule the Surplus terms already apply below). A card-local hold whose
        // cards all keep a supported deduction of their own leaves the deduction published; the held line keeps it too.
        const keptDeductionIds = !sharedHold && view.role === 'active' && !view.capturedClose
          && result?.scopedCardRefresh === true && !result.sharedCardRefresh
          && !(result.cardPurchaseCoverage?.refreshHoldCards || []).some(card => card.periodStart === view.start)
          && Number.isFinite(credit.totals?.deduction?.amount) && ['calculated', 'estimated'].includes(credit.totals.deduction.trust)
          ? [...scopedIds].filter(id => (currentLines || []).some(line => line.id === id && heldCardDeductionStands(line))) : [];
        const deductionKept = keptDeductionIds.length > 0 && keptDeductionIds.length === scopedIds.size;
        const keptLines = deductionKept ? scopedLines.map(line => {
          const own = (currentLines || []).find(row => row.id === line.id);
          return scopedIds.has(line.id) && own ? { ...line, deduction: own.deduction } : line;
        }) : scopedLines;
        credit = { ...credit, lines: keptLines, totals: { ...scopedCreditTotals(credit.totals, peerSubtotal),
          ...(deductionKept ? { deduction: credit.totals.deduction } : {}) } };
        // CR1: the combined head pair is recomputed over the lines actually shown (preserved
        // proved figures included, held figures still null), so the head can show the
        // supported part ("$paid / —" or "— / $spent") while every dependent total above
        // stays withheld exactly as scopedCreditTotals left it.
        const recomputedCombined = CardPeriodMovement.creditHeadTotals(scopedLines, credit.unconfirmedPayments);
        credit.totals.combinedRepaid = recomputedCombined.combinedRepaid;
        credit.totals.combinedSpent = recomputedCombined.combinedSpent;
        if (gap?.excluded && view.role === 'active' && !view.capturedClose) {
          const known = scopedLines.filter(l => (l.independentSpend || l.observedCharges)
            && (l.observedCharges || l.spent)?.amount > 0 && l.confirmedPaymentSent?.amount > 0);
          if (!peerSubtotal && known.length && new Set(known.map(l => l.id)).size === known.length) {
            const sent = known.reduce((n,l) => n + stackCents(l.confirmedPaymentSent.amount),0);
            const charged = known.reduce((n,l) => n + stackCents((l.observedCharges || l.spent).amount),0);
            if (Number.isSafeInteger(sent) && Number.isSafeInteger(charged))
              credit.observedPair = {sent:sent/100,charged:charged/100,ids:known.map(l=>l.id)};
          }
          const unmatched = result.cardPurchaseCoverage.issues.some(issue => issue.code === 'coverage-payment-destination-unconfirmed');
          credit.holdDetail = unmatched
            ? 'Some payments have no confirmed card. Pending credits also need confirmation before Surplus can be calculated.'
            : 'Pending card credits need confirmation before Surplus can be calculated.';
        }
        // Still list the independent and affected rows, but never add dated
        // and current values together into a newly dated Credit deduction.
        creditBreakdown = { basis: 'targets', total: cardHoldAmount(), stillToPayBack: cardHoldAmount(),
          rows: credit.lines.map(line => ({ debtId: line.id, amount: line.stillToPayBack?.amount ?? null,
            trust: line.stillToPayBack?.trust || 'unavailable' })) };
      } else if (credit && activity?.start === view.start && activity.end === view.end && (creditBreakdown ? creditBreakdown.basis === 'targets'
        // Another card with no reading leaves the whole deduction (and the breakdown) unpublished. It says nothing about this card's reading.
        : cardCredit.adjusts === true && view.role === 'active' && !view.capturedClose)) {
        credit = { ...credit, lines: credit.lines.map(line => {
          const candidate = activity.cards.find(card => card.id === line.id);
          // #1669's thin card feed and BUILD 7's payer gap, under one rule (heldCardLineStandsIn above).
          const held = candidate && !cardLineUnconfirmed(line) && heldCardLineStandsIn(line, candidate, credit.unconfirmedPayments) ? candidate : null;
          if (!held) return line;
          return currentMinimumOnDatedActivity(line, held);
        }) };
        // The Credit head sums the lines the page shows, a retained line included (OD-052, BUILD 7).
        credit = { ...credit, totals: { ...credit.totals, ...CardPeriodMovement.creditHeadTotals(credit.lines, credit.unconfirmedPayments) } };
        creditBreakdown = stackCreditBreakdown(cardCredit, bills, credit);
      }
      if (credit && view.role === 'active' && !view.capturedClose && (credit.lines !== currentLines || activity)) {
        const samePeriod = activity?.start === view.start && activity.end === view.end;
        credit = latestCardBalances(credit, currentLines, samePeriod ? activity : null, asOf);
      }
      const datedCredit = dateDelayedCards(credit, view, currentPeriodActualsPacket(opts), asOf, activity);
      if (datedCredit !== credit && !sharedHold && !scopedIds.size && creditBreakdown?.basis === 'targets') {
        creditBreakdown = stackCreditBreakdown(cardCredit, bills, datedCredit);
      }
      credit = datedCredit;
      // The payday assumption still serves planning. Once the active payroll is
      // To confirm, its unverified amount cannot support the Stack waterfall.
      const overduePayroll = view.timelineRole === 'current' && (view.income || []).some(row => row
        && row.incomeRecognition === 'owner-policy-2026-09-11-seaspan-payday'
        && row.depositStatus === 'to-confirm' && row.actual == null
        && !(row.toConfirm && row.notReliedUponReason === 'unassigned-posted-payroll-receipt'));
      const stackIncomeView = overduePayroll ? { ...view, incomeTotal: null } : view;
      const actual = paydayTransferSurplus(view, plan, asOf, opts);
      if (actual) {
        // A close is saved from these same published fields. Its projected formula
        // cannot explain a posted transfer, even when the amounts happen to agree.
        view.balanceAfterDeductions = view.afterHouseholdBudget = actual.amount;
        view.balanceAfterDeductionsTrust = actual.trust;
        view.paydayTransferDate = actual.asOf;
        view.predictedEndingBalanceTerms = null;
      }
      const planTerms = result?.scopedCardRefresh && !view.householdActualsUnavailable
        && opts?.openingCash?.status !== 'unavailable' && opts?.scheduledAmounts?.status !== 'unavailable'
        && result.cardMinimumPayments?.status !== 'unavailable' && opts?.incomeReconciliation?.status !== 'unavailable'
        ? cardCredit?.independentTerms : null;
      // SEAM1 (Amendment 3.1-2): under a hold the supported plan terms still publish the deduction lines.
      // The amount built from them is withheld below; only an independent proof may keep one.
      // #2743: a later period's too, while Bills' cash is the only doubt. They are that period's own income less its own deductions: what
      // Bills lacks today was taken off the period that bought it, so it is no part of them, and filling Bills up again moves nothing here.
      const coverageIssues = result?.cardPurchaseCoverage?.issues || [];
      const backingOnly = coverageIssues.length > 0 && coverageIssues.every(issue => issue?.code === 'coverage-bills-backing-unconfirmed');
      const heldPlanTerms = !actual && !planTerms && (view.role === 'active' || (view.role === 'future' && backingOnly)) && !view.capturedClose
        ? planTermsUnderHold.get(view) || null : null;
      keepBesideBudget(view, bills, credit, result?.cardPurchaseCoverage, opts);
      const saved = actual || closedLessUnidentified(view, lastDaySurplus(view, stackSurplus(view, bills, planTerms || heldPlanTerms, payDownExtraCents(view, credit, result?.cardPurchaseCoverage), opts?.waitingEstimateEnds?.includes(view.end)), opts), credit, opts);
      const surplus = revisedBudget(view, saved, opts, asOf, plan) || saved;
      // #1980: a card purchase Forecast cannot match holds the whole operating
      // answer. The page reaches this view only when no earlier reliable picture
      // replaced it, so the surplus is withheld, never a figure that a pay-down
      // card's new purchase could push above what the last good read supports.
      // A lookback period is already closed: today's unmatched purchase cannot move it, so it keeps its figure.
      // A closed group of named payments can leave only the receipt
      // links unknown. Read the engine's private proof and its existing
      // figures. Never restore a cash projection or a transfer from it.
      const proof = result?.cardCoverageUnavailable && view.role === 'active'
        && !view.capturedClose && independentCardPlan(result.cardPurchaseCoverage);
      const provedLine = proof && proof.start === view.start && currentLines?.find(line => line.id === proof.account);
      const independent = provedLine && cardCredit?.adjusts && provedLine.minimumCovered?.value === true
        && provedLine.deduction?.amount === 0 && provedLine.deduction.trust === 'calculated'
        && stackCents(provedLine.spent?.amount) === proof.purchased
        && stackCents(provedLine.currentPurchaseRepayment?.amount) === proof.paidIn
        // CORE1-r4 (amendment 3.3): an unassigned card credit of unknown purpose never moves the Surplus.
        && !(credit?.unconfirmedPayments || []).some(payment => payment && payment.amount < 0)
        && (planTerms || view.predictedEndingBalanceTerms)?.closes === true && Number.isFinite(surplus.amount)
        && (planTerms?.balanceAfterDeductions ?? view.balanceAfterDeductions) === surplus.amount
        && surplus.trust !== 'unavailable' && !actual;
      if (independent) {
        surplus.trust = 'estimated';
        surplus.basis = 'independent-budgeted-card-payments';
      }
      // SEAM1 (Amendment 3.1-2): a hold whose only issue is the Bills cash backing touches no card
      // and no deduction. Cash (available now, sweep, permissions) stays withheld upstream; the
      // projected Surplus built from the supported plan terms stays.
      const cashOnlyHold = result?.cardCoverageUnavailable === true && ['active', 'future'].includes(view.role) && !view.capturedClose && backingOnly
        && Array.isArray(result.cardPurchaseCoverage?.holdAffectedCards) && result.cardPurchaseCoverage.holdAffectedCards.length === 0
        && !result.sharedCardRefresh && Number.isFinite(surplus.amount) && surplus.terms?.credit != null;
      // The kept plan terms are the view's own; their trust is the one they carried before cash was withheld.
      if (cashOnlyHold && heldPlanTerms && !planTerms && ['calculated', 'estimated'].includes(heldPlanTerms.sourceTrust)) {
        // CROSS-1: while a cash account lags, the unscoped calculation says 'estimated'. Two labels for one figure would keep yesterday's page.
        surplus.trust = result.openingCash?.lagOnly === true ? 'estimated' : heldPlanTerms.sourceTrust;
      }
      // CORE1-r4 R43 (TL item 3): cold start. The display is held (no earlier picture) by a card hold that names no card and an UNSCOPED
      // credit (an unconfirmed payment row that is a credit, purpose unknown: amendment 3.3): the current Surplus withheld here stays
      // withheld, so the waterfall prints no Surplus amount. Any other hold (a scoped hold, C1T; a hold with no unscoped credit) is unchanged.
      let coldCardHold = false;
      if (result && result.cardCoverageUnavailable === true && view.role !== 'lookback' && !laggedPeriodTerms.has(view) && !independent && !cashOnlyHold) {
        coldCardHold = view.role === 'active' && result.scopedCardRefresh !== true
          && (credit?.unconfirmedPayments || []).some(payment => payment && payment.amount < 0);
        // The terms stay: the waterfall reads its independent deductions (Credit, bills) from them.
        surplus.amount = null;
        surplus.trust = 'unavailable';
        if (view.role === 'active' && result.sharedCardRefresh && !view.operatingPlanUnavailable
            && !view.householdActualsUnavailable && !surplus.terms && Number.isFinite(cardCredit?.displayBudgetReserve))
          surplus.budgetReserve = cardCredit.displayBudgetReserve;
        const issues = result.cardPurchaseCoverage?.issues || [];
        if (view.role === 'active' && (result.cardPurchaseCoverage?.pendingCreditDisplay || result.cardPurchaseCoverage?.pendingCreditPeers))
          surplus.paymentHold = issues.some(issue => issue.code === 'coverage-payment-destination-unconfirmed')
            ? 'Card payments to match' : issues.some(issue => issue.code === 'coverage-payment-or-credit-purpose-unconfirmed')
              && currentPeriodActualsPacket(opts)?.transactions.some(tx => tx?.pending === false && tx.amount < 0
                && issues.some(issue => issue.code === 'coverage-payment-or-credit-purpose-unconfirmed' && issue.ref === tx.coverageRef))
              ? 'Card credit to confirm' : 'Card credit pending';
        surplus.reason = issues.some(issue => issue.code === 'coverage-history-incomplete')
          ? 'The card history is incomplete for this period.'
          : issues.length === 1 && issues[0].code === 'coverage-bills-backing-unconfirmed'
            ? 'The Bills balance cannot confirm card coverage.' : STACK_SURPLUS_CARD_HOLD;
        // SEAM1 (Amendment 3.1-1): the Credit deduction is withheld only when a held card's own
        // deduction enters it unsupported, or the hold's scope is shared.
        const heldDeductionOpen = (currentLines || []).some(line => scopedIds.has(line.id)
          && !Number.isFinite(line.deduction?.amount));
        if (result.scopedCardRefresh === true && surplus.terms && (result.sharedCardRefresh || heldDeductionOpen)) delete surplus.terms.credit;
      }
      // An unresolved unnamed authorization is not proof that no cash left.
      // Preserve the earlier fail-closed gate only for this unknown payer.
      // Where the server's fresh figure of the waiting period holds that cash whole (waitingCashFigures), or the finished page's own reserve does
      // (finishedPendingSurplus below), it is off already. One whose posted copy the bank has linked is that copy.
      const pendingUnknownPayer = !view.capturedClose && view.role==='lookback' && opts?.finishedPendingPage !== true
        && !(opts?.closedPeriods?.waitingPaymentFigures || []).some(row=>row?.end===view.end && isStackFigure(row.amount) && row.terms)
        && (currentPeriodActualsPacket(opts)?.transactions || []).some(tx=>{
          if(tx.pending!==true || !(tx.amount>0) || tx.date<view.start || tx.date>view.end
            || !['household-cash','household-reserve'].includes(tx.accountRole) || tx.pendingTreatment==='confirmed-settled'
            || provedPostedPaymentSuccessor(tx, currentPeriodActualsPacket(opts)))return false;
          const payer=lookup.payingSidePayment(tx);
          // Native own-account TO transfer classification is not a card
          // payment merely because the ledger gave it a transfer category.
          // Conflicting or competing card evidence remains unresolved.
          if(tx.internalTransferIdentity===true && tx.tfrDirection==='TO' && !!tx.tfrReference
            && tx.outgoingETransferIdentity!==true && tx.eTransferDescriptor!==true
            && !tx.contradictoryEvidence && !tx.pendingPostedAmbiguous
            && payer?.reason!=='card-payment-destination-conflict'
            && !tx.cardPaymentDestination && !tx.minimumCategoryDebt
            && !lookup.competingTransferCardEvidence(tx))return false;
          return !!payer && !payer.cardId && !payer.byAmountCard;
        });
      if (!view.capturedClose && view.role === 'lookback' && (pendingUnknownPayer || closeCardHold(result?.cardPurchaseCoverage, view.start))) {
        surplus.cardCloseHeld = true;
        if (pendingUnknownPayer || !actual && surplus.basis !== 'last-recorded-snapshot') {
          surplus.amount = null;
          surplus.terms = null;
          surplus.trust = 'unavailable';
          surplus.reason = 'Card activity was unresolved at close.';
        }
      }
      if (!actual && view.role === 'active' && !view.capturedClose
          && result?.cardPurchaseCoverage?.competingPaymentPeriod === view.start) {
        surplus.amount = null;
        surplus.trust = 'unavailable';
        surplus.status = 'to-confirm';
        surplus.paymentHold = 'Card payments to match';
        surplus.reason = 'Which card was paid can change the deduction.';
        if (surplus.terms) delete surplus.terms.credit;
        // SEAM1-r3 fix 1: the kept competing-payment rule withholds the Credit DEDUCTION (published total included), nothing else.
        if (credit?.totals && Object.hasOwn(credit.totals, 'deduction')) credit = { ...credit, totals: { ...credit.totals, deduction: cardHoldAmount() } };
      }
      // SEAM1 (Amendment 3.1-3): a card payment with no confirmed card in this period leaves Surplus
      // without unique support whatever account paid it. The deduction terms stay; no amount.
      const coverageNow = result?.cardPurchaseCoverage;
      if (!actual && view.role === 'active' && !view.capturedClose && surplus.amount !== null
          && coverageNow?.unassignedPaymentPeriod === view.start) {
        surplus.amount = null;
        surplus.trust = 'unavailable';
        surplus.status = 'to-confirm';
        surplus.paymentHold = 'Card payments to match';
        surplus.reason = 'A card payment has no confirmed card yet.';
      }
      // Plan terms kept under a hold never publish an amount by themselves.
      if (heldPlanTerms && surplus.amount !== null && !independent && !cashOnlyHold) {
        surplus.amount = null;
        surplus.trust = 'unavailable';
        surplus.reason = surplus.reason || STACK_SURPLUS_CARD_HOLD;
      }
      // SEAM1-r3 fix 3 (Manual pp. 8, 17): Surplus is exact only when every deduction it depends on is published. A
      // current Surplus never stands beside a withheld Budget or Credit deduction (no "at least" figure).
      if (!actual && !independent && view.role === 'active' && !view.capturedClose && Number.isFinite(surplus.amount)) {
        const budgetOpen = !Number.isFinite(view.budgetHold);
        const creditOpen = !!credit?.totals && Object.hasOwn(credit.totals, 'deduction') && !Number.isFinite(credit.totals.deduction?.amount);
        if (budgetOpen || creditOpen) {
          surplus.amount = null;
          surplus.trust = 'unavailable';
          surplus.reason = surplus.reason || (budgetOpen ? STACK_SURPLUS_UNAVAILABLE : STACK_SURPLUS_CARD_HOLD);
        }
      }
      // SEAM1: what a withheld current Surplus waits on (data-free names, for the page and staging).
      if (!actual && view.role === 'active' && !view.capturedClose && surplus.amount === null) {
        const dependsOn = [];
        if (coverageNow?.unassignedPaymentPeriod === view.start) dependsOn.push('credit.unassigned');
        if (coverageNow?.competingPaymentPeriod === view.start) dependsOn.push('credit.competing');
        // SEAM1-r3 fix 1: a card held for its own paid-back / spent pair only (a pairing ambiguity) is not a deduction
        // Surplus waits on; the kept competing-payment rule names the payments themselves (credit.competing).
        // A held card whose own deduction is supported, with the Budget complete, is not something Surplus waits on either.
        for (const card of Array.isArray(coverageNow?.holdAffectedCards) ? coverageNow.holdAffectedCards : []) {
          if (card.pairOnly === true) continue;
          const own = (currentLines || []).find(line => line.id === card.cardId);
          if (Number.isFinite(view.budgetHold) && !result.sharedCardRefresh && heldCardDeductionStands(own)) continue;
          dependsOn.push('card:' + card.cardId);
        }
        if (result?.cardCoverageUnavailable && (result.sharedCardRefresh || !Array.isArray(coverageNow?.holdAffectedCards))) dependsOn.push('card-coverage');
        if (!Number.isFinite(view.budgetHold)) dependsOn.push('budget');
        if (dependsOn.length) surplus.dependsOn = dependsOn;
        // SEAM1-r3 fix 5: when the only thing Surplus waits on is a card payment with no confirmed card, the reason says so.
        if (dependsOn.length === 1 && dependsOn[0] === 'credit.unassigned' && !surplus.budgetTargetMissing) {
          surplus.reason = 'A card payment has no confirmed card yet.';
        }
      }
      if (overduePayroll && surplus.terms) {
        // The waterfall also reads its independent deductions here. Keep
        // those terms, withhold the income term and the result.
        // CORE1-r4 R8: option (b) applies only to a Surplus that reached this point as a figure with no other hold (a card
        // hold, an unassigned payment, a payment hold or a planning estimate keeps it withheld, option (a)). It keeps the trust
        // that figure carried (calculated, or estimated where its deduction terms are plan terms): never stronger.
        // Amendment 3.3(1), 3.3(2): when a card payment nobody named is all it waits on, that payment counts once in full (below).
        const unnamedCents = surplus.dependsOn?.length === 1 && surplus.dependsOn[0] === 'credit.unassigned' && !surplus.budgetTargetMissing
          && (credit?.unconfirmedPayments?.some(p => p?.amount > 0) || credit?.lines?.every(({ paidBack, deduction: held }) => !(paidBack?.amount - held?.amount - held?.countedOffset - held?.beyondMinimumPaid - (held?.potFundedOffset || 0) > 0.004)))
          ? unidentifiedPaymentCents(credit) : null; // 0: only Savings paid, or Credit holds the payment on its card already (3.8): nothing comes off
        const keptTrust = unnamedCents !== null ? 'estimated' : surplus.trust;
        const unheldSurplus = unnamedCents !== null || Number.isFinite(surplus.amount) && ['calculated', 'estimated'].includes(keptTrust) && !surplus.dependsOn
          && !surplus.paymentHold && !surplus.planningEstimate && !surplus.basis && !Object.hasOwn(surplus, 'unassignedPayments');
        delete surplus.terms.income;
        surplus.amount = null;
        surplus.trust = 'unavailable';
        surplus.reason = STACK_SURPLUS_UNAVAILABLE;
        // CORE1-r4 R8 (TL option (b)): verified income only, the overdue payroll counted as 0. Every kept deduction term must be
        // a known amount, or the Surplus stays withheld exactly as above (option (a)).
        const centsOf = value => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) : null);
        const received = (view.income || []).map(row => (row ? incomeReceivedAmount(row) : null));
        const verifiedCents = received.reduce((sum, value) => sum + (centsOf(value) ?? 0), 0);
        const t = surplus.terms;
        const deductions = ['bills', 'household', 'mortgage', 'credit'].map(key => centsOf(t[key]));
        const extras = ['savingsItemSpending', 'unassignedPayments'].map(key => (Object.hasOwn(t, key) ? centsOf(t[key]) : 0));
        if (unheldSurplus && deductions.every(Number.isSafeInteger) && extras.every(Number.isSafeInteger)
          && Number.isSafeInteger(verifiedCents)) {
          t.income = verifiedCents / 100;
          surplus.amount = (verifiedCents - deductions.reduce((a, b) => a + b, 0) - extras.reduce((a, b) => a + b, 0) - unnamedCents) / 100;
          if (unnamedCents !== null) {
            if (unnamedCents > 0) surplus.unassignedPayments = unnamedCents / 100;
            for (const key of ['dependsOn', 'paymentHold', 'status']) delete surplus[key];
          }
          surplus.trust = keptTrust;
          surplus.incomeBasis = 'verified-only';
          surplus.reason = 'Income counts verified deposits only; the overdue payroll counts as $0 until it is received.';
        }
      }
      const income = stackIncome(stackIncomeView, opts);
      const estimate = cardCredit?.displayPlan;
      if (estimate && surplus.paymentHold && surplus.amount === null && !actual && !overduePayroll
          && view.role === 'active' && !view.capturedClose && !view.operatingPlanUnavailable
          && !view.householdActualsUnavailable && !opts?.coldIncomeHold
          && result?.cardMinimumPayments?.status !== 'unavailable'
          && opts?.scheduledAmounts?.status !== 'unavailable' && opts?.incomeReconciliation?.status !== 'unavailable'
          && opts?.openingCash?.status !== 'unavailable'
          && [income?.total?.amount, bills?.other, bills?.mortgage, surplus.budgetReserve,
            estimate.credit, estimate.savings, estimate.amount].every(Number.isFinite)
          && stackCents(income.total.amount) - stackCents(bills.other) - stackCents(bills.mortgage)
            - stackCents(surplus.budgetReserve) - stackCents(estimate.credit) - stackCents(estimate.savings)
              === stackCents(estimate.amount)) {
        surplus.planningEstimate = estimate;
      }
      if (opts?.coldIncomeHold && view.role === 'active' && view.operatingPlanUnavailable === true
        && result.incomeReconciliation?.issues.length) {
        // #1713: publish the held occurrence's schedule for display beside
        // the deposit notice, using the same payroll walk as the recommendation.
        // Recovery-run assumptions do not enter this display.
        const schedule = {
          ...result.planOptions, dalePayrollWalk: result.simOptions?.dalePayrollWalk, keepRepresented: true,
        };
        const planned = result.incomeReconciliation.issues.map(({ id, date }) => {
          const matches = expandEvents(plan, date, date, schedule)
            .filter(event => event.kind === 'income' && event.id === id);
          const amount = matches.length === 1 && isStackFigure(matches[0].amount) ? roundCent(matches[0].amount) : null;
          return { date, amount, trust: amount === null ? 'unavailable' : 'estimated' };
        });
        income.earlyDeposit = { status: 'to-confirm', planned };
      } else if (opts?.retainedEarlyDepositNotice === true && view.role === 'active') {
        income.earlyDeposit = { status: 'to-confirm', planned: [] };
      }
      // Replayed views can retain today's scalars for fields an older
      // close omitted. Read the selected record directly and keep the
      // recorded aggregate apart from the unavailable live split.
      if (opts?.periodHistoryStatus?.status !== 'unavailable') {
        const saved = savedCloseOf(view, opts);
        if (saved && ['calculated', 'estimated'].includes(saved.periodBillLoadTrust)) {
          bills.atClose = {
            assigned: isStackFigure(saved.periodBillLoad) ? saved.periodBillLoad : null,
            ...savedHouseholdBills(saved, plan),
            trust: saved.periodBillLoadTrust,
          };
        }
      }
      // CORE1 (scope 1, 2, 3, 5): the current period's Budget, Credit and Surplus display figures come from the reference
      // calculator arithmetic, fed by the engine's own ledger reading without the card hold. Display only: every cash,
      // permission, sweep, transfer and close figure above was computed before this point and is not read back.
      // CORE1-r4 R3 (C1T; amendment 3.1-1): a card hold's doubt stays on its card. When the period's payroll is overdue the
      // income term is withheld (owner policy, above) and so is the Surplus; the Budget does not read income, so a Budget the
      // card hold withheld is still shown from the same unheld reading as when the payroll is posted. Display only: the core
      // is told the income is withheld, writes no Surplus amount, and the plan-only mode (which writes only a Surplus) is not run.
      const incomeWithheldHeldBudget = overduePayroll && !view.householdActualsUnavailable
        && result?.cardCoverageUnavailable === true && !Number.isFinite(view.budgetHold);
      if (!actual && !independent && (!overduePayroll || incomeWithheldHeldBudget) && view.role === 'active' && !view.capturedClose
          && !view.paydayTransferDate && view.operatingPlanUnavailable !== true
          && surplus.basis !== 'last-recorded-snapshot') {
        // CORE1-r2 fix 2 (3.3(1) + D2): with household actuals unavailable the core still computes the Surplus, from plan
        // figures only (coreFigures' planOnly mode: the planned Budget as the reserve's floor, the cards' D2 deductions, the
        // unidentified posted payments once). It writes the Surplus and the two deductions P5 requires beside it, nothing else.
        const core = coreFigures(view, result, opts, bills, surplus, credit, currentLines, heldPlanTerms || planTerms,
          view.householdActualsUnavailable ? { plan } : null, incomeWithheldHeldBudget, coldCardHold);
        if (core) credit = core.credit;
        // The Budget it waited on is now shown; the Surplus still waits on the income term and the held card.
        if (core && incomeWithheldHeldBudget && Number.isFinite(view.budgetHold) && Array.isArray(surplus.dependsOn)) {
          surplus.dependsOn = surplus.dependsOn.filter(name => name !== 'budget');
          if (!surplus.dependsOn.length) delete surplus.dependsOn;
        }
      }
      // The closing period's saved Balance takes an unnamed payment off as its Surplus does (closedLessUnidentified).
      if (!actual && !independent && (view.role === 'active' || view.timelineRole === 'past' || view.lookback === true) && !view.capturedClose
          && !view.paydayTransferDate && coverageNow?.unassignedPaymentPeriod !== view.start) balanceLessUnidentified(view, credit, coverageNow, opts);
      // Even an unidentified cash debit already counted by the one-rule walk remains estimated.
      if (!view.capturedClose && !view.paydayTransferDate
          && (periodCardCreditByPeriod.get(view)?.unidentifiedCents>0 || unidentifiedPaymentCents(credit,false,view)>0
            || (credit?.unconfirmedPayments || []).some(payment=>payment.silentDestination===true && payment.amount>0 && !payment.fromSavings))) {
        if (Number.isFinite(surplus.amount)) surplus.trust='estimated';
        if (Number.isFinite(view.balanceAfterDeductions)) view.balanceAfterDeductionsTrust='estimated';
      }
      const closedBudget = savedBudgetFigures(view, opts);
      const budgetRows = budgetListRows(view);
      const categoryOverage = currentBudgetOverage(view, surplus, budgetRows);
      const unsortedShown = withUnsortedPostedCash(view, budgetRows, surplus); // CORE1-r4 R14 (B2b)
      // Show only the category estimate. It is never the cash hold, a
      // transfer, a saved term or a substitute for a confirmed deduction.
      let budgetEstimate = null;
      const hh = view.budgetProgress?.household;
      if (view.role === 'active' && !view.capturedClose && result?.sharedCardRefresh
          && result.cardPurchaseCoverage?.pendingCreditPeers && view.budgetHold == null
          && hh?.planned?.completeness === 'complete' && hh.actual?.completeness === 'complete'
          && Number.isFinite(hh.planned.amount) && Number.isFinite(hh.actual.amount)
          && budgetRows?.length && budgetRows.every(row => !row.withheldReason && !row.pendingAllocation
            && !row.groupsToConfirm?.length && Number.isFinite(row.planned) && Number.isFinite(row.spent)
            && row.planned >= 0 && row.spent >= 0 && reconMatchesSpent(row))) {
        let planned = 0, spent = 0, reserve = 0;
        for (const row of budgetRows) {
          const target = stackCents(row.planned), used = stackCents(householdRowSpent(row));
          planned += target; spent += used; reserve += Math.max(target, used);
        }
        if (Number.isSafeInteger(reserve) && planned === stackCents(hh.planned.amount) && spent === stackCents(hh.actual.amount))
          budgetEstimate = { amount: reserve / 100, trust: 'estimated' };
      }
      const savings = stackSavings(view, result, asOf, plan, opts);
      // A bank reading and a withdrawal can have the same date without
      // proving their order. The dated allocation is useful for viewing
      // goals. It cannot release payment backing, cash or contributions.
      const dated = savings?.totals?.reasons?.some(reason => SAVINGS_ORDER_UNKNOWN.includes(reason))
        && Number.isFinite(savings.totals.balance)
        ? stackSavings(view, result, asOf, plan, opts, true) : null;
      // The authenticated card and its sheet can omit a proved already-met
      // due-day claim. Use the same nearest-first display pour on that roster;
      // do not send a different backing, plan, archive or assistant packet.
      const paidToday = savings && !dated && !view.capturedClose && savings.totals.trust === 'calculated'
        && Number.isFinite(savings.totals.unallocated)
        ? savingsLinkTarget.pageDueDayPaid(plan, asOf, opts, result.savingsFunding) : null;
      const dueDayCandidate = paidToday?.size ? stackSavings(view, result, asOf, plan, { ...opts, [savingsPageDueDay]: paidToday }) : null;
      const dueDaySavings = dueDayPageOnly(savings, dueDayCandidate, result.savingsFunding, paidToday);
      ({ credit, creditBreakdown } = extraOnItsCard(view, credit, creditBreakdown, bills, surplus));
      // CORE1-r4 R29 (C8, TL prevention (a)): the page's current pay period (the active view, not a saved close) publishes the one
      // row model: each Credit line's {paid, total} and their sum. Display only; every other figure of the publication is unchanged,
      // and every other period keeps its Credit exactly as before.
      const creditShown = view.role === 'active' && !view.capturedClose && credit && Array.isArray(credit.lines)
        && typeof CardPeriodMovement.publishCreditRows === 'function' ? CardPeriodMovement.publishCreditRows(credit, unidentifiedPaymentCents(credit, true))
        : view.capturedClose ? CardPeriodMovement.cardPaymentsOnly(closedCredit(view, credit, opts, plan))
        : view.lookback ? finishedCredit(view, credit, opts) : credit;
      view.stackSummary = Object.assign(view.stackSummary || {},
        dated ? { savingsAtBalance: dated } : {},
        dueDaySavings ? { savingsOnDueDay: dueDaySavings } : {},
        closedBudget ? { closedBudget } : {},
        unsortedShown ? { budgetRows: unsortedShown.rows, budgetUnsorted: unsortedShown.unsorted } : budgetRows ? { budgetRows } : {},
        budgetEstimate ? { budgetEstimate } : {},
        categoryOverage ? { categoryOverage } : {},
        cashAssessmentByPeriod.has(view) ? { cashAssessment: cashAssessmentByPeriod.get(view) } : {},
        { income, bills, surplus, savings,
          billsAccount: stackBillsAccount(view, creditShown, opts), credit: creditShown, creditBreakdown });
      // TICKFAM4 item 6: a pending household-cash debit dated after the as-of that matches no bill is spending of this view's cycle (forecast-recommend
      // deductLinkedPendingBillAhead stamped it): the Surplus is lower by it, shown as its own term. Only ever lowers.
      if (Number(view.pendingSpendHeldAhead) > 0 && view.stackSummary.surplus && Number.isFinite(view.stackSummary.surplus.amount)) {
        const held = Number(view.pendingSpendHeldAhead), shown = view.stackSummary.surplus;
        shown.amount = Math.round((shown.amount - held) * 100) / 100;
        if (shown.terms) shown.terms = { ...shown.terms, pendingSpendAhead: held };
      }
      // A transient finished-page reserve. Keep the canonical figure (and
      // the retained read and both history writers) exactly as before.
      const transient = periodCardCreditByPeriod.get(view)?.finishedPendingPageCents;
      if (!view.capturedClose && (view.timelineRole === 'past' || view.lookback) && transient > 0
          && Number.isFinite(view.stackSummary.surplus?.amount)) {
        const canonical = view.stackSummary.surplus;
        // A dated snapshot may already contain the named payment from its
        // running day. Do not take it off that old amount again. Instead
        // derive today's independent equation where its terms are available,
        // then never raise the older figure while a close is still in doubt.
        const fresh = canonical.basis === 'last-recorded-snapshot'
          ? closedLessUnidentified(view, stackSurplus(view, bills, planTerms || heldPlanTerms,
            payDownExtraCents(view, credit, result?.cardPurchaseCoverage), true), credit, opts) : canonical;
        if (!fresh.basis && Number.isFinite(fresh.amount)) {
          const amount = (stackCents(fresh.amount) - (transient || 0)) / 100;
          if (amount <= canonical.amount) view.stackSummary.finishedPendingSurplus = { ...fresh,
            amount, trust: 'estimated', pendingCardPayments: (transient || 0) / 100,
            ...(Number.isFinite(fresh.terms?.credit) ? { creditDeduction: (stackCents(fresh.terms.credit)
              + stackCents(fresh.unassignedPayments || 0)) / 100 } : {}) };
        }
      }
      // A finished but not yet archived display still depends on the card feed covering its end.
      // Only the history reader's display is dated here: the two capture paths use their own
      // qualified reading and never consume this page-only cap. A saved or independent transfer
      // figure does not depend on this evidence. Keep every amount (including zero) unchanged.
      const packet = currentPeriodActualsPacket(opts);
      const finished = view.stackSummary.surplus;
      if (Array.isArray(opts?.periodHistory) && !view.capturedClose
          && (view.lookback === true || view.timelineRole === 'past')
          && Number.isFinite(finished?.amount) && !finished.basis && packet?.observationAsOf === asOf
          && Array.isArray(packet.syncEvidence)
          && packet.syncEvidence.some(row => row?.role === 'revolving-credit'
            && row.syncEvidence === 'proven' && !row.reason && savingsDate(row.transactionSyncDay)
            && row.transactionSyncDay < view.end
            && packet.syncEvidence.filter(other => other?.id === row.id).length === 1)) {
        const cap = trust => trust == null || trust === 'calculated' || trust === 'verified' ? 'estimated' : trust;
        view.stackSummary.surplus = { ...finished, trust: cap(finished.trust),
          reasons: [...new Set([...(finished.reasons || []), 'card-activity-delayed'])] };
        if (Number.isFinite(view.budgetHold)) view.budgetHoldTrust = cap(view.budgetHoldTrust);
      }
      // For the page's Credit line alone: where Surplus also takes off card payments no card is known for, all it takes off for Credit.
      const taken = view.stackSummary.surplus;
      if (Number.isFinite(taken?.terms?.credit) && taken.unassignedPayments > 0) {
        view.stackSummary.surplusCredit = { amount: (stackCents(taken.terms.credit) + stackCents(taken.unassignedPayments)) / 100 };
      }
      if (view.capturedClose && taken?.basis === 'period-formula' && opts?.periodHistoryStatus?.status !== 'unavailable') {
        const { held, credit: cents, savingsItem } = savedLinesTaken(savedCloseOf(view, opts), plan);
        if (held > 0 && isStackFigure(view.budgetHold)) view.stackSummary.surplusBudget = { amount: (stackCents(view.budgetHold) + held) / 100 };
        if (cents !== null) {
          view.stackSummary.surplusCredit = { amount: (cents + (revisedBeside.get(view) || 0)) / 100 };
          if (savingsItem > 0) view.stackSummary.surplusSavingsItem = { amount: savingsItem / 100, trust: taken.trust };
        }
      }
    }
    publishSavingsAhead(result, plan, asOf, opts);
    return result;
  }

  // Amendment 3.3(2): the posted card payments no evidence identifies, in cents, each once and in full. The current and the
  // closed period read this one total.
  // Not one from Savings: that was never this plan's cash (Amendment 3.11). The minimum stays held until the ledger names a card.
  // The Credit heading shows it all the same (`savingsToo`, Amendment 3.1-3).
  function unidentifiedPaymentCents(credit, savingsToo = false, view, opts) {
    const sum = rows => rows.filter(p => p?.amount > 0).reduce((total, p) => total + stackCents(p.amount), 0), named = view && periodCardCreditByPeriod.get(view)?.namedRefs;
    // One the card rule put on its card is no payment without a card, whatever the card's own page still asks.
    const rows = (credit?.unconfirmedPayments || []).filter(p => !named?.has(CardPeriodMovement.payerCoverageRefOf(p)));
    const known = named ? sum((credit?.unconfirmedPayments || []).filter(p => !rows.includes(p))) : 0;
    const gross = Math.max(0, (Number.isFinite(credit?.postedSent?.unassigned) ? stackCents(credit.postedSent.unassigned) : sum(credit?.unconfirmedPayments || [])) - known - (savingsToo ? 0 : sum(rows.filter(p => p?.fromSavings))));
    if (!(gross > 0) || !view?.lookback || view.capturedClose) return gross;
    // The debit may have come off already. Follow the payer's unique bank
    // reference to the exact transaction.
    const transactions = currentPeriodActualsPacket(opts)?.transactions || [], used = new Set(), debits = [];
    for (const payment of rows) {
      if (!(payment?.amount > 0) || payment.fromSavings) continue;
      const ref = CardPeriodMovement.payerCoverageRefOf(payment);
      const matches = ref && transactions.filter(tx => tx?.coverageRef === ref);
      if (matches?.length !== 1) continue;
      const [tx] = matches;
      if (!tx.id || used.has(tx.id) || tx.pending !== false || tx.savingsPostingEvidence !== 'posted'
          || tx.atlasAccountId !== BILLS_ACCOUNT_ID || tx.date !== payment.date || tx.amount !== payment.amount) continue;
      used.add(tx.id);
      debits.push(tx);
    }
    // #2786. As held posted cash, beside the Budget: a move of own money that the ledger files as a card payment. In the running period
    // the card's evidence keeps it out of there (budgetPayerEvidence); a finished one has no such evidence.
    const heldCash = view.heldOutflowsToConfirm, held = new Set((isStackFigure(heldCash?.unexplainedPostedCash) && heldCash.unexplainedPostedRefs || [])
      .filter(ref => ref?.id != null).map(ref => ref.id + ' ' + stackCents(ref.amount)));
    const twice = debits.reduce((sum, tx) => sum + (held.has(tx.id + ' ' + stackCents(tx.amount)) ? stackCents(tx.amount) : 0), 0);
    const left = twice > gross ? gross : gross - twice;
    // #2586. Or in Other spending, as the Budget counted it.
    const other = view.householdBudget?.find(row => row.id === 'other-spending');
    if (!other?.recon?.length || other.withheldReason || !Number.isFinite(other.hold) || other.hold < 0) return left;
    let included = 0;
    for (const tx of debits) {
      if (!other.recon.some(row => row.reclassifiedCashDebit && row.id === tx.id && row.account === tx.atlasAccountId
          && row.date === tx.date && row.pending === false && row.amount === tx.amount)) continue;
      included += stackCents(tx.amount);
    }
    // A linked return can reduce the hold below the debit. In that case require
    // the entire signed list to account for the hold before allowing the overlap.
    if (!included || included > left) return left;
    if (included > stackCents(other.hold)) {
      const net = other.recon.reduce((n, row) => n + (Number.isFinite(row?.amount) ? stackCents(row.amount) : NaN), 0);
      if (net !== stackCents(other.hold)) return left;
    }
    return left - included;
  }
  // TL D104/D107 (F2): a completed period's formula Surplus takes them off too, as the current period's does, so the close
  // saves it lower and never higher. A saved close, a posted payday transfer and a recorded snapshot are read as they stand.
  function closedLessUnidentified(view, figure, credit, opts) {
    if (!(view.timelineRole === 'past' || view.lookback === true) || view.capturedClose || figure.basis
        || !Number.isFinite(figure.amount) || !(unidentifiedPaymentCents(credit, false, view, opts) > 0)) return figure;
    const cents = unidentifiedPaymentCents(credit, false, view, opts);
    // Counting the debit in Other does not establish which card received it.
    return cents > 0 ? { ...figure, amount: (stackCents(figure.amount) - cents) / 100, trust: 'estimated', unassignedPayments: cents / 100 }
      : { ...figure, trust: 'estimated' };
  }
  // Manual 17.1, Amendment 3.11: what was paid on a card beyond its purchases and minimum stays with that card. The Credit term takes it
  // once; here the card's own deduction (paidBeyond) and the two totals say so too. Display only, and only where the lines then add up to
  // that term to the cent; otherwise, or with a line withheld, nothing is written.
  function extraOnItsCard(view, credit, breakdown, bills, surplus) {
    const extra = new Map((periodCardCreditByPeriod.get(view)?.extraRows || []).map(row => [String(row.account), stackCents(row.amount)]));
    const lines = extra.size && breakdown?.basis === 'targets' && credit?.lines || [], ids = new Set(lines.map(line => String(line.id)));
    const term = Number.isFinite(surplus?.terms?.credit) ? surplus.terms.credit : breakdown?.total;
    if (!lines.length || !Number.isFinite(term) || !lines.every(line => Number.isFinite(line.deduction?.amount))) return { credit, creditBreakdown: breakdown };
    const shown = lines.map(line => { const paid = extra.get(String(line.id)) || 0;
      return paid ? { ...line, deduction: { ...line.deduction, amount: (stackCents(line.deduction.amount) + paid) / 100, paidBeyond: paid / 100 } } : line; });
    const sum = shown.reduce((cents, line) => cents + stackCents(line.deduction.amount), 0);
    const unlined = (bills?.cardMinimums || []).reduce((cents, card) => cents + (ids.has(String(card.debtId)) ? 0 : stackCents(card.amount)), 0);
    if (sum + unlined !== stackCents(term)) return { credit, creditBreakdown: breakdown };
    return { credit: { ...credit, lines: shown, totals: { ...credit.totals, deduction: { ...credit.totals.deduction, amount: sum / 100 } } },
      creditBreakdown: { ...breakdown, total: term } };
  }
  // Amendment 3.11: what a pay-down card's payments take off this period beyond its purchases and minimum (forecast-period-waterfall
  // payDownCash), less the part of it the unidentified payments (`refs`) already take off in full. Never the same payment twice.
  function payDownExtraCents(view, credit, coverage, refs = null) {
    const extra = periodCardCreditByPeriod.get(view)?.payDownCents || 0;
    return extra > 0 ? extra - payDownUnidentifiedCents(extra, credit, coverage, view, refs) : 0;
  }
  // #2523. What a finished period's Surplus takes off besides its Budget and bills, in cents, each payment once: its Credit term, what nobody
  // named, and posted cash that belongs to no category, such as a payment on the line of credit. closed-period-display.js keeps the same of a
  // period's last reading, so that a later read shows what came in since.
  const besideByPeriod = new WeakMap(), besideHeldByPeriod = new WeakMap(), besidePayDownByPeriod = new WeakMap();
  function keepBesideBudget(view, bills, credit, coverage, opts) {
    if (!(view.timelineRole === 'past' || view.lookback === true) || view.capturedClose || !Array.isArray(bills?.cardMinimums)) return;
    // Money still pending is left out: it can yet post in the next period or vanish, and a kept read never lets go of what it once had (#2781).
    const { recon = [], unexplainedPostedRefs: refs = [], unexplainedPostedCash } = view.heldOutflowsToConfirm || {}, open = new Set(recon.filter(row => row?.pending === true).map(row => row.id));
    const held = stackCents(unexplainedPostedCash ?? ownerUnreadableResidual(view) ?? 0) - refs.reduce((sum, ref) => sum + (open.has(ref.id) ? stackCents(ref.amount) : 0), 0);
    const extra = payDownExtraCents(view, credit, coverage), unnamed = unidentifiedPaymentCents(credit, false, view, opts);
    const cents = bills.cardMinimums.reduce((sum, card) => sum + stackCents(card.amount), 0) - (periodCardCreditByPeriod.get(view)?.closedMinimumOffset || 0)
      + extra + unnamed + held;
    // The existing canonical allocation owns the per-card excess; keep its component only when it sums to the exact beside term.
    const paidDown = (periodCardCreditByPeriod.get(view)?.payDownRows || []).map(row => [String(row.account), stackCents(row.amount)]);
    if (!unnamed && paidDown.every(([, amount]) => Number.isSafeInteger(amount) && amount >= 0) && new Map(paidDown).size === paidDown.length
        && paidDown.reduce((sum, [, amount]) => sum + amount, 0) === extra) besidePayDownByPeriod.set(view, paidDown);
    if (Number.isSafeInteger(cents)) { besideByPeriod.set(view, cents); besideHeldByPeriod.set(view, held); }
  }
  function payDownUnidentifiedCents(extra, credit, coverage, view, refs = null) {
    const known = refs || new Set((credit?.unconfirmedPayments || []).map(p => CardPeriodMovement.payerCoverageRefOf(p)));
    return Math.min(extra, (coverage?.payDownPaid || []).filter(row => row.ref && known.has(row.ref) && row.date >= view.start && row.date <= view.end)
      .reduce((sum, row) => sum + stackCents(row.amount), 0));
  }
  // TL D125 (H1): while the card receipt is still pending no payment hold is open, so Balance After Deductions (and its two
  // aliases) had not taken the payment off as the Surplus does. With the hold open forecast-recommend already took it off once.
  // The part of the same payment the terms already carry as beyond the minimum is not taken off again.
  function balanceLessUnidentified(view, credit, coverage, opts) {
    const carried = payDownUnidentifiedCents(stackCents(view.predictedEndingBalanceTerms?.manualCardPaymentBeyondMinimum || 0), credit, coverage, view);
    if (!Number.isFinite(view.balanceAfterDeductions) || view.balanceAfterDeductionsTrust === 'unavailable'
        || !(unidentifiedPaymentCents(credit, false, view, opts) > carried)) return;
    view.balanceAfterDeductionsTrust = 'estimated';
    const cents = unidentifiedPaymentCents(credit, false, view, opts) - carried;
    if (!(cents > 0)) return;
    const less = value => (stackCents(value) - cents) / 100;
    for (const key of ['balanceAfterDeductions', 'afterHouseholdBudget', 'predictedEndingBalance']) if (Number.isFinite(view[key])) view[key] = less(view[key]);
    const terms = view.predictedEndingBalanceTerms;
    const term = view.role === 'active' ? 'heldOutflowSpending' : 'manualCardPaymentBeyondMinimum'; // a close keeps it as card money, which withEarlyPaid reads
    if (Number.isFinite(terms?.balanceAfterDeductions)) view.predictedEndingBalanceTerms = { ...terms,
      [term]: (stackCents(terms[term] || 0) + cents) / 100, balanceAfterDeductions: less(terms.balanceAfterDeductions) };
  }
  // CORE1: the reference calculator (public/forecast-core-figures.js), pure and stateless.
  const CoreCalculator = typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./forecast-core-figures') : (typeof window !== 'undefined' ? window : globalThis).ForecastCoreFigures;
  // A held card's own display figures, restored from the card's own reading. The hold flag and every held protection
  // figure (minimum covered, target covered, the minimum) stay as the hold left them.
  // CORE1-r4 R5: displaySpent, displayRepayment and creditDisplay (display only) travel with the figures they were read from.
  const CORE_LINE_FIGURES = ['spent', 'paidBack', 'currentPurchaseRepayment', 'currentPurchaseRemainder', 'paymentAboveSpending',
    'confirmedPaymentTotal', 'stillToPayBack', 'activity', 'transactions', 'displaySpent', 'displayRepayment', 'creditDisplay'];
  // CORE1 (scope 1, 2, 3, 5; owner defaults D1-D4, ADDENDUM-D2). The current period's page figures:
  //   Budget  = the engine's ledger reading without the card hold; engine-linked pending/posted pairs once at the larger
  //             amount; reserve = sum of max(plan, spent); the unsorted set counts once, in Other's spent (CORE1-r4 R32, N4-U).
  //   Credit  = each card's own reading against that Budget (overlap counted once); a held card shows its own pair.
  //   Surplus = income - Bills - mortgage - Budget - Credit - savings items - unidentified posted card payments (once).
  // Writes display fields of this view only. Returns null (and writes nothing) when the reading is not complete.
  function coreFigures(view, result, opts, bills, surplus, credit, currentLines, keptTerms, planOnly = null, incomeWithheld = false,
    surplusHeld = false) {
    const { coreUnheldBudgetByPeriod, coreD2BillPartsByPeriod, pendingPostedDuplicateIdSet } = lookup;
    const entry = coreUnheldBudgetByPeriod.get(view);
    const unheld = entry?.budget;
    if (!CoreCalculator || !unheld || !Array.isArray(unheld.items) || !Number.isFinite(unheld.hold)) return null;
    const cents = CoreCalculator.toCents;
    // Scope 2: only pairs the engine's own pendingPosted flags link. Look-alike rows without a flag stay two purchases.
    const packet = currentPeriodActualsPacket(opts);
    const txs = Array.isArray(packet?.transactions) ? packet.transactions.filter(Boolean) : [];
    const pairs = new Map();
    const duplicateIds = pendingPostedDuplicateIdSet(packet, null, pairs);
    const rowOf = new Map();
    for (const row of unheld.items) for (const t of row?.recon || []) {
      if (t?.id != null && !rowOf.has(String(t.id))) rowOf.set(String(t.id), row.id);
    }
    const groups = [];
    for (const tx of txs) {
      if (tx.pending !== true || tx.id == null || tx.contradictoryEvidence === true || !(tx.amount > 0)) continue;
      const id = String(tx.id);
      const mates = (tx.pendingPostedDuplicate === true && pairs.has(id)
        ? txs.filter(t => String(t.id) === pairs.get(id))
        // The engine's settlement link for an ambiguous group: its shared coverage reference (or the Plaid ids).
        : tx.pendingPostedAmbiguous === true
          ? txs.filter(t => t.pendingPostedAmbiguous === true && t.account === tx.account
            && ((typeof tx.coverageRef === 'string' && tx.coverageRef && t.coverageRef === tx.coverageRef)
              || (tx.plaidTransactionId && t.plaidPendingTransactionId === tx.plaidTransactionId))) : [])
        .filter(t => t.pending === false && t.amount > 0 && t.id != null && rowOf.has(String(t.id)));
      if (!mates.length) continue;
      groups.push({ pending: { cents: cents(tx.amount), row: rowOf.get(id),
        counted: rowOf.has(id) && !duplicateIds.has(id) ? cents(tx.amount) : 0 },
      posted: mates.map(t => ({ cents: cents(t.amount), row: rowOf.get(String(t.id)) })) });
    }
    const deltas = CoreCalculator.pairDeltas(groups);
    // The spending each row's hold stands for, as the reading's one pot counts it: Shopping with no plan is held on Other spending.
    const shopRow = unheld.items.some(row => row?.id === 'other-spending')
      && unheld.items.find(row => row?.id === 'shopping' && row.hold === 0) || null;
    const heldOf = row => (row === shopRow ? 0
      : cents(householdRowSpent(row)) + (shopRow && row?.id === 'other-spending' ? cents(householdRowSpent(shopRow)) : 0));
    const heldDelta = row => (row === shopRow ? 0
      : (deltas.get(row?.id) || 0) + (shopRow && row?.id === 'other-spending' ? deltas.get(shopRow.id) || 0 : 0));
    const rows = unheld.items.map(row => {
      const other = row?.id === 'other-spending';
      const unsorted = other ? (row.recon || []).filter(t => t?.includeReason === 'no-category' && t.amount > 0
        && !(t.pending === true && t.id != null && duplicateIds.has(String(t.id))))
        .reduce((sum, t) => sum + cents(t.amount), 0) : 0;
      const spent = cents(row?.spent);
      const delta = deltas.get(row?.id) || 0;
      return { id: row?.id, planned: cents(row?.planned), spent: spent === null ? null : spent + delta,
        hold: cents(row?.hold), adjusted: delta !== 0, repeat: cents(row?.repeatPaid) || 0, other, unsorted, folded: row === shopRow, held: heldOf(row) + heldDelta(row) };
    });
    // The reading held one pot when every row's hold, with the room it lent, is the larger of its plan and its spending.
    const onePot = unheld.spentReady === true && !unheld.coverageLost && !unheld.ledgerTargetWithheld && !unheld.holdDependsOnMissing
      && unheld.items.every((row, i) => rows[i].spent !== null && Number.isSafeInteger(rows[i].hold)
        && rows[i].hold + (cents(row.pooledRoomLent) || 0) === Math.max(row === shopRow ? 0 : Math.max(0, rows[i].planned || 0), heldOf(row) - rows[i].repeat) + rows[i].repeat);
    // The reading's own reserve is the same arithmetic before any core adjustment; otherwise the core does not publish.
    if (rows.reduce((sum, row) => sum + (row.hold || 0), 0) !== cents(unheld.hold)) return null;
    const budget = CoreCalculator.budgetReserve(rows, onePot);
    if (!budget) return null;
    // CORE1-r2 fix 2: plan-only reserve. Each Budget row holds max(its planned hold, the period's known household outflows
    // its plan category names: card and cash, posted and pending; unsorted rows in Other). Never below the plan, so the
    // Surplus can only read lower than the fully known reading would.
    const inPeriod = t => typeof t.date === 'string' && t.date >= view.start && t.date <= view.end;
    if (planOnly) {
      const categories = Array.isArray(planOnly.plan?.budget?.categories) ? planOnly.plan.budget.categories : [];
      const spentBy = new Map();
      for (const t of txs) {
        if (!(t.amount > 0) || !inPeriod(t) || t.cardPaymentIdentity === true || t.excludeFromTotals === true || t.excludeFromBudget === true
          || !['household-cash', 'revolving-credit'].includes(t.accountRole)) continue;
        const label = typeof t.categoryLabel === 'string' ? t.categoryLabel : '';
        const hits = label ? categories.filter(c => Array.isArray(c?.from) && c.from.includes(label)) : [];
        if (hits.length > 1) return null;
        const id = hits.length ? hits[0].id : 'other-spending';
        spentBy.set(id, (spentBy.get(id) || 0) + cents(t.amount));
      }
      let reserve = 0;
      for (const row of rows) {
        if (!Number.isSafeInteger(row.hold)) return null;
        reserve += Math.max(row.hold, spentBy.get(row.id) || 0);
        spentBy.delete(row.id);
      }
      if (spentBy.size || !Number.isSafeInteger(reserve)) return null;
      budget.reserve = reserve;
    }
    const heldRows = (view.householdBudget || []).some(row => row?.pendingAllocation || row?.withheldReason === 'card-purchase-coverage');
    // The held posted-cash residual (OD-095), from the same reading the reserve comes from.
    const unexplainedCents = entry.cardCredit || heldRows
      ? (Number.isSafeInteger(unheld.heldSpend?.unexplainedPostedCashCents) ? unheld.heldSpend.unexplainedPostedCashCents
        : unheld.heldSpend == null && Number.isSafeInteger(unheld.ownerUnreadableResidualCents) ? unheld.ownerUnreadableResidualCents : 0)
      : cents(view.heldOutflowsToConfirm?.unexplainedPostedCash ?? ownerUnreadableResidual(view) ?? 0);
    if (!Number.isSafeInteger(unexplainedCents) || unexplainedCents < 0) return null;
    const budgetChanged = heldRows || deltas.size > 0 || budget.unsortedReserve > 0
      || !Number.isFinite(view.budgetHold) || cents(view.budgetHold) !== budget.reserve;

    // Credit: the cards' own deductions against this Budget reading.
    const own = planOnly ? null : entry.cardCredit?.credit || null;
    // CORE1-r2 fix 1: the D2 plan-only split, read only when the published Bills split is withheld.
    const d2 = !isStackFigure(bills?.other) ? coreD2BillPartsByPeriod?.get(view) || null : null;
    const minimumParts = Array.isArray(bills?.cardMinimums) ? bills.cardMinimums : d2 ? d2.cardMinimums : null;
    const sourceLines = own ? own.lines : currentLines;
    const ruled = periodCardCreditByPeriod.get(view)?.ruled && !planOnly ? periodCardCreditByPeriod.get(view).creditCents : null;
    let payDownShared = 0, creditCents = ruled ?? (own ? cents(own.totals?.deduction?.amount) : cents(credit?.totals?.deduction?.amount));
    if (creditCents === null && Array.isArray(sourceLines)) {
      const deds = sourceLines.map(line => cents(line?.deduction?.amount));
      if (deds.every(Number.isSafeInteger)) creditCents = deds.reduce((a, b) => a + b, 0);
      else {
        // A card with no deduction at all: calculator fallback (charges not in Budget + its open or planned minimum).
        const minimums = minimumParts || [];
        // The card's own charges this period that the Budget reading above does not hold (target less already counted).
        const counted = new Set(rowOf.keys());
        const outside = id => txs.filter(t => t.account === id && t.amount > 0 && t.id != null && !counted.has(String(t.id))
          && (!planOnly || t.excludeFromBudget === true || t.excludeFromTotals === true)
          && t.cardPaymentIdentity !== true && typeof t.date === 'string' && t.date >= view.start && t.date <= view.end)
          .reduce((sum, t) => sum + cents(t.amount), 0);
        // CORE1-r4 R9 (count once): the HELOC's confirmed payment this period, already deducted as held posted cash
        // (unexplainedCents), covers that much of its planned minimum. Bounded by the held cash; never below 0.
        let heldLeft = unexplainedCents;
        const helocPaidOnce = line => {
          if (line?.id !== 'heloc' || line.paidBack?.trust !== 'calculated') return 0;
          const paid = cents(line.paidBack?.amount);
          const used = Number.isSafeInteger(paid) && paid > 0 ? Math.min(paid, heldLeft) : 0;
          heldLeft -= used;
          return used;
        };
        const plannedOf = line => {
          const planned = cents(minimums.find(card => card?.debtId === line?.id)?.amount ?? 0);
          return Number.isSafeInteger(planned) ? Math.max(0, planned - helocPaidOnce(line)) : planned;
        };
        const fallback = sourceLines.map((line, i) => Number.isSafeInteger(deds[i]) ? deds[i] : CoreCalculator.cardDeductionFallback({
          nonBudgetCharges: line?.id === 'heloc' ? 0 : outside(line?.id),
          minimumOpen: cents(line?.minimum?.amount),
          // D2: the planned minimum this period's Bills split carries for the card (none listed: none due this period).
          plannedMinimum: minimumParts ? plannedOf(line) : null }));
        if (fallback.every(Number.isSafeInteger)) creditCents = fallback.reduce((a, b) => a + b, 0);
        // Amendment 3.11: a pay-down card with no deduction of its own takes the larger of its payments and this fallback, not both.
        payDownShared = sourceLines.reduce((sum, line, i) => sum + (Number.isSafeInteger(deds[i]) ? 0 : Math.min(fallback[i] || 0,
          cents((periodCardCreditByPeriod.get(view)?.payDownRows || []).find(row => row.account === line?.id)?.amount ?? 0) || 0)), 0);
      }
    }
    const unassignedCents = planOnly
      // CORE1-r2 fix 2 (3.3(2)): every posted payment-like outflow this period that no authoritative note assigns, in full, once.
      ? txs.filter(t => t.pending !== true && inPeriod(t) && t.cardPaymentIdentity === true && t.amount > 0
        && !['revolving-credit', 'heloc', 'household-reserve'].includes(t.accountRole) && (t.atlasAccountId || t.account || t.accountId) !== DESIGNATED_RESERVE_ID
        && !(typeof t.cardPaymentNoteDestination === 'string' && t.cardPaymentNoteDestination && t.cardPaymentNoteByAmount === false))
        .reduce((sum, t) => sum + cents(t.amount), 0)
      : unidentifiedPaymentCents(credit, false, view, opts);

    // Surplus terms: the engine's own published (or kept) terms; Budget and Credit replaced by the core figures.
    const base = surplus.terms || keptTerms || null;
    const savingsItem = base ? cents(Number.isFinite(base.savingsItemSpending) ? base.savingsItemSpending : 0) : entry.itemSpendCents;
    // CORE1-r4 R3 (C1T): a withheld income term stays withheld (no Surplus amount), whatever the view's plan income says.
    // Amendment 3.11: a plan-only reading takes every payment no note names in full above, so those are not taken here again.
    const extraCents = ruled !== null ? 0 : Math.max(0, payDownExtraCents(view, credit, result?.cardPurchaseCoverage, planOnly ? new Set(txs.filter(t => t.cardPaymentIdentity === true
      && !(typeof t.cardPaymentNoteDestination === 'string' && t.cardPaymentNoteDestination && t.cardPaymentNoteByAmount === false)).map(t => t.coverageRef)) : null) - payDownShared)
      // An everyday card's proven excess (above its minimum, purchases and interest) is the same cash; Balance already takes it.
      + (planOnly ? 0 : periodCardCreditByPeriod.get(view)?.spendingExcessCents || 0);
    const terms = { income: incomeWithheld ? null : cents(base ? base.income : view.incomeTotal),
      bills: cents(base ? base.bills : isStackFigure(bills?.other) ? bills.other : d2 ? d2.other : null),
      mortgage: cents(base ? base.mortgage : isStackFigure(bills?.other) ? bills?.mortgage : d2 ? d2.mortgage : null), household: budget.reserve + unexplainedCents,
      credit: creditCents === null ? null : creditCents + extraCents, savingsItem, unassigned: unassignedCents };
    // A missing Bills or income term, or a Budget target never set, leaves the dash (not core figures).
    const amount = view.budgetTargetMissing || surplus.budgetTargetMissing ? null : CoreCalculator.surplus(terms);
    if (planOnly) {
      if (amount === null || !Number.isSafeInteger(creditCents) || !credit) return null;
      if (!Number.isFinite(view.budgetHold)) view.budgetHold = budget.reserve / 100;
      const nextCredit = { ...credit, totals: { ...credit.totals,
        deduction: { ...(credit.totals?.deduction || {}), amount: creditCents / 100, trust: 'estimated',
          reasons: (credit.totals?.deduction?.reasons || []).filter(r => r !== 'card-purchase-coverage-unconfirmed') } } };
      // CORE1-r4 R43 (TL item 3): a cold card hold that names no card keeps the Surplus amount withheld; its terms are written as before.
      surplus.amount = surplusHeld ? null : amount / 100;
      surplus.trust = surplusHeld ? 'unavailable' : 'estimated';
      surplus.terms = { income: terms.income / 100, bills: terms.bills / 100, household: terms.household / 100,
        mortgage: terms.mortgage / 100, credit: terms.credit / 100, ...(savingsItem > 0 ? { savingsItemSpending: savingsItem / 100 } : {}) };
      if (unassignedCents > 0) surplus.unassignedPayments = unassignedCents / 100;
      for (const key of surplusHeld ? ['budgetReserve', 'planningEstimate', 'deductions']
        : ['reason', 'dependsOn', 'paymentHold', 'status', 'budgetReserve', 'planningEstimate', 'deductions']) delete surplus[key];
      return { credit: nextCredit };
    }
    // The unidentified cash deduction remains estimated even when the one-rule amount already equals the core answer.
    if (unassignedCents > 0 && Number.isFinite(surplus.amount)) surplus.trust = 'estimated';
    if (unassignedCents > 0 && Number.isFinite(view.balanceAfterDeductions)) view.balanceAfterDeductionsTrust = 'estimated';
    const surplusChanged = amount !== null && (cents(surplus.amount) !== amount || budgetChanged);
    const creditChanged = Number.isSafeInteger(creditCents) && (cents(credit?.totals?.deduction?.amount) !== creditCents
      || (credit?.lines || []).some(line => line?.cardActivityHold === true));
    if (!budgetChanged && !surplusChanged && !creditChanged) return null;

    if (budgetChanged) {
      const byId = new Map(budget.rows.map(row => [row.id, row]));
      view.householdBudget = unheld.items.map(row => {
        const fig = byId.get(row?.id);
        const copy = { ...row };
        delete copy.pendingAllocation;
        if (copy.withheldReason === 'card-purchase-coverage') delete copy.withheldReason;
        if (fig && (deltas.get(row.id) || (fig.lent !== undefined && fig.hold !== cents(row.hold)))) {
          Object.assign(copy, { spent: fig.spent / 100, hold: fig.hold / 100 });
          if (fig.lent > 0) copy.pooledRoomLent = fig.lent / 100;
          else if (fig.lent === 0) delete copy.pooledRoomLent;
          if (copy.remaining != null) copy.remaining = fig.remaining === null ? null : fig.remaining / 100;
          if (copy.overspend != null) copy.overspend = fig.overspend === null ? null : fig.overspend / 100;
        }
        if (fig?.unsortedReserve > 0) copy.unsortedReserve = fig.unsortedReserve / 100;
        return copy;
      });
      view.budgetHold = budget.reserve / 100;
      view.budgetHoldTrust = unheld.holdTrust === 'estimated' ? 'estimated' : null;
      if (view.budgetHoldStatus === 'to-confirm') delete view.budgetHoldStatus;
      const hh = view.budgetProgress?.household;
      if (hh && hh.planned) {
        const actual = { ...(hh.actual || {}), amount: budget.spent / 100, completeness: 'complete', reason: null,
          trust: hh.actual?.trust && hh.actual.trust !== 'unavailable' ? hh.actual.trust : 'estimated' };
        delete actual.subtotal;
        const household = { ...hh, actual };
        delete household.knownSubtotal;
        // The category evidence the head is read from: the same rows the card lists.
        if (Array.isArray(actual.evidence)) actual.evidence = actual.evidence.map(item => {
          const row = view.householdBudget.find(r => r?.id === item?.id);
          return row ? { ...item, spent: row.spent, recon: row.recon || [] } : item;
        });
        view.budgetProgress = { ...view.budgetProgress, household };
      }
    }
    let nextCredit = credit;
    if (credit && Number.isSafeInteger(creditCents)) {
      const lines = (credit.lines || []).map(line => {
        const src = (sourceLines || []).find(row => row?.id === line?.id);
        if (!src) return line;
        const next = { ...line };
        if (own && Object.hasOwn(src, 'deduction')) next.deduction = src.deduction;
        if (line.cardActivityHold === true) {
          for (const key of CORE_LINE_FIGURES) if (Object.hasOwn(src, key)) next[key] = src[key];
          else delete next[key];
          if (!own && Object.hasOwn(src, 'deduction')) next.deduction = src.deduction;
          delete next.independentSpend;
          delete next.independentPurchaseProgress;
          delete next.observedCharges;
        }
        return next;
      });
      const head = CardPeriodMovement.creditHeadTotals(lines, credit.unconfirmedPayments);
      nextCredit = { ...credit, lines, totals: { ...credit.totals,
        deduction: { ...((own ? own.totals?.deduction : credit.totals?.deduction) || {}), amount: creditCents / 100, trust: 'estimated',
          reasons: ((own ? own.totals?.deduction : credit.totals?.deduction)?.reasons || []).filter(r => r !== 'card-purchase-coverage-unconfirmed') },
        combinedRepaid: head.combinedRepaid, combinedSpent: head.combinedSpent,
        currentSpent: head.currentSpent, currentRepaid: head.currentRepaid, currentSubtotal: head.currentSubtotal } };
      // CORE1-r4 R2 (C1/C4; Manual p.17: the heading sums its rows): the display-only paid-back head (currentPaidBack) is
      // recomputed with the other head totals over the same lines. It is read only by the Credit heading and the waterfall
      // Credit line; no allocation, deduction or minimum reads it.
      if (head.currentPaidBack) nextCredit.totals.currentPaidBack = head.currentPaidBack;
      else delete nextCredit.totals.currentPaidBack;
      delete nextCredit.holdDetail;
    }
    if (amount !== null && Number.isSafeInteger(creditCents)) {
      // CORE1-r4 R43 (TL item 3): a cold card hold that names no card keeps the Surplus amount withheld (the waterfall prints no amount);
      // its terms are written as before, so the waterfall still reads its deduction lines from them.
      surplus.amount = surplusHeld ? null : amount / 100;
      surplus.trust = surplusHeld ? 'unavailable' : 'estimated';
      surplus.terms = { income: terms.income / 100, bills: terms.bills / 100, household: terms.household / 100,
        mortgage: terms.mortgage / 100, credit: terms.credit / 100,
        ...(savingsItem > 0 ? { savingsItemSpending: savingsItem / 100 } : {}) };
      // Unidentified posted card payments, counted once in full (3.3): amount = income - every term - this figure.
      if (unassignedCents > 0) surplus.unassignedPayments = unassignedCents / 100;
      for (const key of surplusHeld ? ['budgetReserve', 'planningEstimate', 'deductions']
        : ['reason', 'dependsOn', 'paymentHold', 'status', 'budgetReserve', 'planningEstimate', 'deductions']) delete surplus[key];
    }
    return { credit: nextCredit };
  }
  // Stack Savings (owner rule, Dale 2026-11-20: "Savings is stupid simple. It
  // takes the grand total of what I have in my savings account and it funds
  // each savings item in order. That's all there is to it."). One balance and
  // one ordered pour, current and next period (the same balance today), and
  // every later period on the balance projected to its first day (amendment
  // 3.31, publishSavingsAhead). A finished period has no card.
  //   balance  savingsFunding.stock.reportedStock: the provider-reported
  //            balances of both savings pool accounts, summed (the grand
  //            total), as reported. Owner ruling (Dale, 2026-11-21, relayed by
  //            the lead on #1493): "For savings, all you need is the total
  //            amount in my savings account. That's it. ... Savings amount.
  //            Funds. Every savings item in order." So the card takes nothing
  //            off and adds no hold of the Savings allocator's (payments after
  //            a balance date, an unpaid card charge for a goal, one transfer
  //            in both balances): the allocator's own figures keep those.
  //            Trust is its freshness: current -> calculated; dated or carried
  //            -> estimated. Missing, unready or negative -> withheld.
  //   order    savingsFunding.backing.items and savingsFunding.unresolved,
  //            nearest due date first; equal dates keep the plan's order; an
  //            item with no date comes last.
  //   pour     each item is saved min(needed, what is left); an item whose
  //            need or date is unpublished stops the pour (everything from it
  //            on is withheld: the pour never skips an unknown).
  //   rows     savingsFunding.rows, each the sum of its member items, listed
  //            in pour order; unallocated is what is left after the last item.
  //            Paid goals leave the pour and the rows. A group keeps its
  //            unpaid members in their own pour order.
  // Every figure is null when withheld, never 0; the goal names always show.
  // A tag is never more certain than its inputs: an item's saved depends on
  // the balance and on every need poured before it, so it carries the
  // weakest of those (and of its own need).
  const STACK_TRUST_RANK = { calculated: 0, estimated: 1 };
  const isSavingsFigure = v => typeof v === 'number' && Number.isFinite(v);
  const savingsFigureCents = v => Math.round(v * 100);
  const stackWeakerTrust = (a, b) => a === 'unavailable' || b === 'unavailable' ? 'unavailable'
    : STACK_TRUST_RANK[b] > STACK_TRUST_RANK[a] ? b : a;
  // Private selector for a second *page* reading of the existing pour.
  // Canonical savings/backing remain exactly as published for every consumer.
  const savingsPageDueDay = Symbol('savings-page-due-day');
  // Display-only may release the met occurrence's own share; it must not
  // change a different goal's share, trust or sheet while its assistant
  // projection still reads the canonical pour. A scarce other goal calls
  // for an allocator/owner decision, not divergent page funding figures.
  function dueDayPageOnly(before, after, funding, paid) {
    if (!before || !after || !paid?.size || !Number.isFinite(after.totals.unallocated)
        || after.totals.unallocated <= before.totals.unallocated) return null;
    const keys = new Set((funding?.rows || []).filter(row => row.members?.length === 1 && paid.has(row.members[0])).map(row => row.key));
    if (!keys.size || !before.items.some(row => keys.has(row.id))) return null;
    const other = (stack, property, id) => (stack[property] || []).filter(row => !keys.has(row[id]));
    if (![['items', 'id'], ['details', 'key'], ['rowDetails', 'key']].every(([property, id]) =>
      JSON.stringify(other(before, property, id)) === JSON.stringify(other(after, property, id)))) return null;
    const amount = before.totals.saved - after.totals.saved;
    if (!(amount > 0) || savingsFigureCents(after.totals.unallocated - before.totals.unallocated) !== savingsFigureCents(amount)
        || !['balance', 'fundedGross', 'goal', 'spent', 'stillToFund', 'trust'].every(c => before.totals[c] === after.totals[c])) return null;
    return after;
  }
  const SAVINGS_ORDER_UNKNOWN = ['savings-balance-withdrawal-order-unconfirmed', 'savings-balance-card-payment-order-unconfirmed'];
  function stackSavingsBalance(funding, pendingOutflowCents = 0) {
    const stock = funding && funding.stock && funding.stock.reportedStock;
    if (!stock || typeof stock !== 'object') return { cents: null, pourCents: null, trust: 'unavailable', reason: 'balance-unavailable' };
    const fresh = { current: 'calculated', dated: 'estimated', carried: 'estimated' };
    if (stock.status !== 'ready' || !isSavingsFigure(stock.amount) || !Object.hasOwn(fresh, stock.freshness))
      return { cents: null, pourCents: null, trust: 'unavailable', reason: 'balance-unavailable' };
    // OD-089: a sorted pending charge from Savings has left the pot already.
    const cents = pendingOutflowCents == null ? null : savingsFigureCents(stock.amount) - pendingOutflowCents;
    if (!Number.isSafeInteger(cents) || cents < 0) return { cents: null, pourCents: null, trust: 'unavailable', reason: 'balance-negative' };
    const funds = savingsLinkTarget.reportedFundsAfterTaggedDebit(stock);
    if (funds === 'savings-transfer-overlap') return { cents: null, pourCents: null, trust: 'unavailable', reason: funds };
    return { cents, pourCents: funds === undefined ? cents
      : Number.isSafeInteger(funds) ? Math.max(0, funds) : null,
      trust: fresh[stock.freshness], reason: 'balance-' + stock.freshness,
      ...(funds === null ? { pourReason: 'savings-balance-before-posted-item-debit' }
        : typeof funds === 'string' ? { pourReason: funds } : {}) };
  }
  // Badge proof only. If the bank had yet to include every candidate
  // debit, would this goal still be fully backed? Count even ambiguous
  // debits against this test, never against cash or the allocator.
  function datedBadgeMargin(stock, asOf, opts) {
    const packet = currentPeriodActualsPacket(opts);
    if (packet?.transactionCoverage !== 'complete' || packet.observationAsOf !== asOf
        || !savingsDate(packet.coverageStart) || !savingsDate(packet.coverageThrough)
        || packet.coverageThrough < asOf
        || !Array.isArray(packet.transactions) || !Array.isArray(stock?.balanceDates)
        || packet.savingsMovementUnconfirmed?.length) return null;
    const dates = new Map(stock.balanceDates.map(row => [row.accountId, row.date]));
    if (dates.size !== stock.balanceDates.length || !dates.size) return null;
    let margin = 0;
    for (const tx of packet.transactions) {
      const account = tx?.atlasAccountId || tx?.account || tx?.accountId;
      if (!dates.has(account)) {
        if (tx?.accountRole === 'household-reserve') return null;
        continue;
      }
      const day = dates.get(account);
      if (!savingsDate(day) || !savingsDate(tx.date) || day < packet.coverageStart || !Number.isFinite(tx.amount)) return null;
      if (tx.amount <= 0 || tx.date < day) continue;
      margin += savingsFigureCents(tx.amount);
    }
    const earlierMargin = savingsLinkTarget.reportedWithdrawalMargin(stock);
    if (Number.isSafeInteger(earlierMargin) && earlierMargin > 0) margin = Math.max(margin, earlierMargin);
    return Number.isSafeInteger(margin) && margin > 0 ? margin : null;
  }

  // For the guarantee below, the reported pot must still be a lower
  // bound. Never increase it for a refund. Check each reserve separately
  // and count debits on the reading day, when the sequence is unknown.
  function savingsFloorIntact(stock, asOf, opts) {
    const packet = currentPeriodActualsPacket(opts);
    if (stock?.pendingState !== 'clear' || !Array.isArray(stock.balanceDates)
        || !stock.balanceDates.length || stock.balanceDates.some(row => !row?.accountId)
        || packet?.observationAsOf !== asOf || packet.transactionCoverage !== 'complete'
        || packet.pendingCoverage !== 'complete' || packet.savingsMovementUnconfirmed?.length !== 0
        || !savingsDate(packet.coverageStart) || packet.coverageThrough !== asOf || !Array.isArray(packet.transactions)) return false;
    const dates = new Map(stock.balanceDates.map(row => [row.accountId, row.date]));
    if (dates.size !== stock.balanceDates.length || [...dates.values()].some(date =>
      !savingsDate(date) || date < packet.coverageStart || date > asOf)) return false;
    const seen = new Set(), outflow = new Map();
    for (const tx of packet.transactions) {
      const id = tx?.atlasAccountId;
      if (!tx || (tx.account && tx.account !== id && dates.has(tx.account))) return false;
      if (!dates.has(id)) {
        if (tx?.accountRole === 'household-reserve') return false;
        continue;
      }
      if (!savingsDate(tx.date) || tx.date > asOf || tx.accountRole !== 'household-reserve'
          || (tx.account && tx.account !== id) || (tx.accountId && tx.accountId !== id)
          || tx.currency !== 'cad' || !isSavingsFigure(tx.amount) || !tx.coverageRef || seen.has(tx.coverageRef)) return false;
      seen.add(tx.coverageRef);
      const cutoff = dates.get(id);
      if (tx.date < cutoff) continue;
      if (tx.pending !== false || tx.savingsPostingEvidence !== 'posted' || tx.pendingPostedAmbiguous
          || tx.pendingPostedDuplicate || tx.contradictoryEvidence || tx.coverageCurrencyConflict) return false;
      if (skipSplitParent(tx, packet) || (tx.date === cutoff && tx.amount < 0)) continue;
      const cents = (outflow.get(id) || 0) + savingsFigureCents(tx.amount);
      if (!Number.isSafeInteger(cents)) return false;
      outflow.set(id, cents);
    }
    return [...outflow.values()].every(cents => cents <= 0);
  }

  // The payroll bonus is known by its canonical income id, or by an owner's one-off row that says it replaces that id: never by a label.
  const isPayrollBonus = (row, plan) => row?.id === 'payrollBonus' || (plan?.income || []).some(stream =>
    stream && stream.id === row?.id && stream.supersedesOccurrence?.id === 'payrollBonus');
  // What one pay period leaves over, for the later periods' Savings: its published Surplus, the first day after it, and its bonus.
  // `counted` is the part of the bonus inside that Surplus, and only that is saved: a bonus its period holds to confirm, or does not
  // count at all, is not. One already received went to savings on its date, so today's balance has it and it is not saved a second time.
  function savingsPeriodAhead(view, plan) {
    const surplus = view.stackSummary?.surplus, cents = value => Number.isFinite(value) ? stackCents(value) : null;
    return { surplus: cents(surplus?.amount), after: addDays(view.end, 1),
      bonuses: (Array.isArray(view.income) ? view.income : []).filter(row => isPayrollBonus(row, plan)).map(row => {
        const received = incomeReceivedAmount(row);
        const counted = surplus?.incomeBasis === 'verified-only' ? cents(received ?? 0) : cents(calendarIncomeContribution(row));
        return { date: row.date, counted, saved: received !== null || row.toConfirm === true ? 0 : Number.isFinite(row.amount) ? counted : null };
      }) };
  }
  // The Savings card of every pay period after the next one (owner, amendment 3.31): what Savings holds on its first day when every
  // period until then ends as its own Surplus says. It runs after every period's Surplus is final and writes those cards only.
  function publishSavingsAhead(result, plan, asOf, opts) {
    const views = (result && Array.isArray(result.payPeriodViews) ? result.payPeriodViews : []).filter(view => view && typeof view === 'object');
    const at = views.findIndex(view => view.timelineRole === 'current');
    const funding = result?.savingsFunding && typeof result.savingsFunding === 'object' ? result.savingsFunding : null;
    const rosters = new Map(), shared = {}, periods = [];
    let unbroken = at >= 0;
    for (let i = Math.max(at, 0); i < views.length; i++) {
      const view = views[i];
      if (view.timelineRole === 'future' && !view.capturedClose && view.stackSummary && savingsDate(view.start)) {
        const ahead = { ...savingsLinkTarget.rosterAhead(plan, asOf, opts, funding, view.start, rosters), shared,
          periods: unbroken ? periods : null };
        const savings = stackSavings(view, result, asOf, plan, opts, false, ahead);
        view.stackSummary.savings = savings?.totals.reasons.some(reason => SAVINGS_ORDER_UNKNOWN.includes(reason))
          && stackSavings(view, result, asOf, plan, opts, true, ahead) || savings;
      }
      // A gap between two periods hides what it would have left over.
      if (!savingsDate(view.start) || !savingsDate(view.end) || (periods.length && periods[periods.length - 1].after !== view.start)) unbroken = false;
      else periods.push(savingsPeriodAhead(view, plan));
    }
  }
  function stackSavings(view, result, asOf, plan, opts, atBalance = false, ahead = null) {
    const role = view.timelineRole;
    if (role !== 'current' && role !== 'next' && !ahead) return null;
    const funding = ahead ? ahead.funding : result && result.savingsFunding && typeof result.savingsFunding === 'object' ? result.savingsFunding : null;
    // When an item leaves the card (OD-062, Dale 2026-11-26; #1802): it stays
    // on the card, with its tally and list, through the tally's own cutoff
    // (savingsOccurrenceCutoff: its date plus 14 days inclusive), then leaves.
    // The current card reads today; the next card reads its own start. An
    // item with no date stays on the card.
    // Its money keeps the lead's ruling (#1505, ATLAS REVIEWER 7056773000):
    // while it can still be unpaid it keeps its nearest-first share of the
    // balance, in the period that holds its date and in the next period's card
    // too, because that card pours the same balance of today. Once it is dated
    // before the current period it is gone from the pour, because by then the
    // balance reflects the spend: it stays on the card with its tally only, no
    // saved or needed figure, and outside the card's totals.
    const current = role === 'current' ? view
      : (result && Array.isArray(result.payPeriodViews) ? result.payPeriodViews : []).find(v => v && v.timelineRole === 'current');
    const periodEnd = typeof view.end === 'string' ? view.end : null;
    const pourStart = current && typeof current.start === 'string' ? current.start : null;
    const shownOn = role === 'current' ? financialDate(asOf) : typeof view.start === 'string' ? view.start : null;
    const bounded = periodEnd !== null && pourStart !== null && shownOn !== null;
    const fundingItems = [...(funding && funding.backing && Array.isArray(funding.backing.items) ? funding.backing.items : []),
      ...(funding && Array.isArray(funding.unresolved) ? funding.unresolved : [])];
    // Settlement-paid goals may still have a backing item, including inside
    // a partly paid group. Owner-confirmed goals may have only a paid row.
    const paidKeys = new Set(fundingItems.filter(item => item?.paymentStatus === 'paid').map(item => item.key));
    const allItems = fundingItems.filter(item => item?.paymentStatus !== 'paid');
    const dated = item => item && typeof item.key === 'string' && typeof item.date === 'string';
    // A finished goal (its own date has passed, #2307 7563892628) is display-only for the rest of this pay period: its need and
    // reserve already left the backing's pour, and it leaves this one the same way. Open goals keep unresolved temporary card reserves
    // in the pot until confirmed payment resolves (SAV-G).
    const finishedKeys = new Set(allItems.filter(item => item?.finished === true).map(item => item.key));
    // A passed date alone retires an item only where the native backing itself carries a KNOWN ZERO claim for it (#2411): an unpaid dated
    // reserve the backing still carries keeps its claim in this pour across the period boundary, and an unknown claim stays unknown (never
    // freed as a known zero). Finished and paid retirement is unchanged (finishedKeys; paid items never reach allItems).
    // Only the native dated reserve (source 'dated-reserve-planning') is held this way, with one further case (#2415 call 2): an item whose
    // funding requirement is still unresolved (the very test the pour below uses to stop: no known need, or a trust the pour does not
    // rank). A passed date does not prove such a requirement finished or zero, so it keeps stopping the pour on the other side of payday,
    // exactly as it did the day before, and everything after it stays withheld. A proved finish (finishedKeys, a known zero claim), an owner
    // close or payment (paidKeys) and row visibility (offCard) are decided elsewhere and are unchanged.
    const nativeClaimKnownZero = item => isSavingsFigure(item?.needed) && savingsFigureCents(item.needed) === 0;
    const requirementUnresolved = item => !(isSavingsFigure(item?.needed) && item.needed >= 0 && Object.hasOwn(STACK_TRUST_RANK, item?.trust));
    const heldAcrossBoundary = item => item?.source === 'dated-reserve-planning' && !nativeClaimKnownZero(item)
      || item?.finished !== true && requirementUnresolved(item);
    // On a later period's card a goal whose last day has passed by its first day has been paid: it is in neither the pour nor the rows.
    const paidBefore = item => finishedKeys.has(item?.key) || dated(item) && (item.finishDate || item.date) < shownOn;
    const gone = new Set(!bounded ? [] : ahead ? allItems.filter(paidBefore).map(item => item.key) : allItems.filter(item => finishedKeys.has(item?.key)
      || dated(item) && (item.finishDate || item.date) < pourStart && !heldAcrossBoundary(item)).map(item => item.key));
    // SG2 owner rule: a finished goal leaves the card 14 days after its date UNLESS it carries a known
    // positive tagged tally, which stays shown (tally-only) against the completed goal regardless of age.
    // No/zero/withheld tally, and every non-finished item: the incumbent leaving is unchanged.
    const finishedWithTaggedSpend = item => role === 'current' && finishedKeys.has(item?.key)
      && item.commitmentCost?.taggedSpend?.status === 'known' && isSavingsFigure(item.commitmentCost.taggedSpend.amount)
      && item.commitmentCost.taggedSpend.amount > 0;
    const offCard = new Set(!bounded ? [] : ahead ? gone : allItems.filter(item => dated(item) && !finishedWithTaggedSpend(item)
      && savingsOccurrenceCutoff(item.key, item.finishDate || item.date, savingsCommitmentId(plan, item.id)) < shownOn).map(item => item.key));
    const readReserves = () => savingsLinkTarget.cardReserves(plan, asOf, opts, funding?.stock?.reportedStock);
    const cardReserves = ahead ? ahead.shared.reserves ??= readReserves() : readReserves();
    // A finished goal holds no reserve of its own, but a proved Savings payment for its card purchase made after the balance date is
    // not in the reported stock, so it still leaves the pot once (unknown order holds): Codex P1 on #2395.
    const afterPaid = key => { const cents = cardReserves.get(key).afterCents; return cents === undefined ? 0 : Number.isFinite(cents) ? cents : null; };
    const reserveCents = key => !cardReserves.has(key) ? 0 : finishedKeys.has(key) ? afterPaid(key) : cardReserves.get(key).cents;
    // The row's old need leaves this pour, but a tagged card reservation is
    // still cash in the pot until the card's payment is reflected in stock.
    const items = allItems.filter(item => !gone.has(item?.key) || !ahead && reserveCents(item.key) !== 0);
    const allRows = (funding && Array.isArray(funding.rows) ? funding.rows : [])
      .filter(row => row && typeof row.key === 'string' && row.paymentStatus !== 'paid')
      .map(row => paidKeys.size && Array.isArray(row.members)
        ? { ...row, members: row.members.filter(key => !paidKeys.has(key)) } : row);
    const readBalance = () => stackSavingsBalance(funding, savingsLinkTarget.pendingItemOutflowCents(plan, opts));
    const reported = !bounded ? { cents: null, pourCents: null, trust: 'unavailable', reason: 'period-bounds-unknown' }
      : ahead ? ahead.shared.balance ??= readBalance() : readBalance();
    const margin = atBalance ? datedBadgeMargin(funding?.stock?.reportedStock, asOf, opts) : null;
    // A later period: the money this card pours today, walked to its first day (a withdrawal the bank's balance lacks is gone by then).
    // When the order of that day's debits is unknown there are two walks, without them and with all of them still to leave. The balance
    // is known only where both end the same; the shares below are poured from each end, and one stands where both give it.
    const walk = funds => savingsLinkTarget.projectAhead({ funds, periods: ahead.periods, until: view.start, today: financialDate(asOf),
      goals: allItems.map(item => ({ date: dated(item) ? item.date : null, lastDay: dated(item) ? item.finishDate || item.date : null,
        need: isSavingsFigure(item?.needed) && item.needed >= 0 && Object.hasOwn(STACK_TRUST_RANK, item.trust) ? savingsFigureCents(item.needed) : null,
        reserve: reserveCents(item?.key), opensOn: ahead.opensOn.get(item?.id) || null })) });
    let balance = reported, lowFunds = margin === null ? null : Math.max(0, reported.cents - margin);
    if (ahead) {
      const walked = reported.cents === null ? null : walk(atBalance ? reported.cents : reported.pourCents);
      const low = lowFunds === null ? null : walk(lowFunds);
      const known = walked && (!atBalance || low?.left === walked.left);
      lowFunds = walked && low ? low.left : null;
      balance = { cents: known ? walked.left : null, pourCents: walked ? walked.left : null, trust: walked ? 'estimated' : 'unavailable',
        reason: known ? 'balance-projected' : 'balance-projection-unavailable',
        ...(reported.pourReason ? { pourReason: reported.pourReason } : {}) };
    }
    const reasons = ['owner-rule:balance-poured-nearest-due-first', balance.reason,
      ...(balance.pourReason ? [balance.pourReason] : []), ...(offCard.size && !ahead ? ['items-two-weeks-after-date-left'] : [])];
    // The unpaid rows must name every unpaid item exactly once. Check before
    // removing members by date, so a hidden mismatch still withholds figures.
    const members = allRows.flatMap(row => Array.isArray(row.members) ? row.members : [null]);
    const keys = allItems.map(item => item && item.key);
    const coherent = members.length === keys.length && new Set(members).size === members.length
      && keys.every(key => typeof key === 'string' && members.includes(key));
    if (!coherent) reasons.push('rows-items-mismatch');
    const rows = allRows
      .map(row => !Array.isArray(row.members) ? row : { ...row, members: row.members.filter(key => !offCard.has(key)) })
      .filter(row => !Array.isArray(row.members) || row.members.length > 0);
    const order = items.map((item, rank) => ({ item, rank }))
      .sort((a, b) => {
        const da = a.item && typeof a.item.date === 'string' ? a.item.date : '\uffff';
        const db = b.item && typeof b.item.date === 'string' ? b.item.date : '\uffff';
        return da < db ? -1 : da > db ? 1 : a.rank - b.rank;
      });
    const poured = new Map(), position = new Map();
    const balanceDates = atBalance ? funding?.stock?.reportedStock?.balanceDates?.map(row => row.date) : null;
    if (atBalance && (!coherent || !balanceDates?.length || !balanceDates.every(savingsDate)
        || !SAVINGS_ORDER_UNKNOWN.includes(balance.pourReason))) return null;
    let left = coherent ? (atBalance && !ahead ? balance.cents : balance.pourCents) : null;
    // Each tagged card charge leaves the pot before the first share. A share cut short that way is an estimate, as the charge's own is.
    const reserves = order.map(({ item }) => item ? reserveCents(item.key) : 0);
    const reservesHeld = left === null ? 0 : left - savingsLinkTarget.afterReserves(left, reserves);
    if (left !== null) left -= reservesHeld;
    const backed = new Set();
    // The bank may or may not have taken that day's debits out yet. Pour a second time with all of them still to leave: a
    // share is shown only when both pours give it, a zero included. What a goal needs is the same either way.
    let low = lowFunds === null ? null : savingsLinkTarget.afterReserves(lowFunds, reserves);
    // If a tagged tally fails, its own positive, confirmed goal can
    // still cap what that item needs. Reserve the whole cap and publish
    // only later shares fully covered even then. The total and spare
    // cash stay unknown, including when that item has left the card.
    let boundedHold = false;
    let running = atBalance ? 'estimated' : balance.trust;
    for (const [i, { item }] of order.entries()) {
      position.set(item && item.key, i);
      const need = gone.has(item?.key) || opts?.[savingsPageDueDay]?.has(item?.key) ? 0 : item?.needed;
      const known = left !== null && item && typeof item.date === 'string' && isSavingsFigure(need)
        && need >= 0 && Object.hasOwn(STACK_TRUST_RANK, item.trust);
      const cap = item?.commitmentCost?.originalCost;
      if (!known && !atBalance && left !== null && bounded && need === null && savingsDate(item?.date)
          && item.commitmentCost?.taggedSpend?.status === 'withheld' && cap?.status === 'known'
          && item.trust === 'calculated' && isSavingsFigure(cap.amount) && cap.amount > 0
          && Number.isSafeInteger(savingsFigureCents(cap.amount)) && !gone.has(item.key)
          && item.inactive !== true && !item.neededRange && reserveCents(item.key) === 0
          && (boundedHold || savingsFloorIntact(funding?.stock?.reportedStock, asOf, opts))) {
        reasons.push('pour-stopped-at-unknown-need');
        boundedHold = true;
        left = Math.max(0, left - savingsFigureCents(cap.amount));
        poured.set(item.key, null);
        continue;
      }
      if (!known) { if (left !== null) reasons.push('pour-stopped-at-unknown-need'); left = null; poured.set(item && item.key, null); continue; }
      const needed = savingsFigureCents(need);
      const hold = reserveCents(item.key);
      const share = savingsLinkTarget.poolShare(needed, left, hold);
      if (!share) { reasons.push('pour-stopped-at-unknown-need'); left = null; poured.set(item.key, null); continue; }
      left = share.left;
      const lowShare = low === null ? null : Math.min(needed, low);
      if (low !== null) low -= lowShare;
      const sameEitherWay = !atBalance || needed === 0 || lowShare === share.saved;
      if (hold > 0 && !reasons.includes('savings-card-reserve-held')) reasons.push('savings-card-reserve-held');
      if (margin !== null && left >= margin && share.saved === needed) backed.add(item.key);
      running = stackWeakerTrust(running, hold > 0 ? 'estimated' : item.trust);
      if (reservesHeld > 0 && share.saved < needed) running = stackWeakerTrust(running, 'estimated');
      poured.set(item.key, { saved: !sameEitherWay || boundedHold && share.saved !== needed ? null : share.saved, needed, trust: running });
    }
    // An item gone from the pour but still on the card sorts first, by date
    // (each is dated before every item still in the pour).
    allItems.filter(item => gone.has(item.key)).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0)
      .forEach((item, i, list) => position.set(item.key, i - list.length));
    const afterDate = new Set();
    const out = rows.map(row => {
      const members = Array.isArray(row.members) ? row.members : [];
      const pouring = members.filter(key => !gone.has(key));
      const parts = (Array.isArray(row.members) ? pouring : [undefined]).map(key => poured.get(key));
      const known = coherent && parts.length > 0 && parts.every(Boolean);
      const amountKnown = known && parts.every(p => p.saved !== null);
      const first = Math.min(...members.map(key => position.has(key) ? position.get(key) : Infinity));
      if (members.length && !pouring.length) afterDate.add(row.key);
      return { first, item: { id: row.key, label: typeof row.label === 'string' ? row.label : row.key,
        saved: amountKnown ? parts.reduce((s, p) => s + p.saved, 0) / 100 : null,
        needed: known ? parts.reduce((s, p) => s + p.needed, 0) / 100 : null,
        trust: amountKnown ? parts.reduce((t, p) => stackWeakerTrust(t, p.trust), balance.trust) : 'unavailable' } };
    }).sort((a, b) => a.first - b.first).map(entry => entry.item);
    // The rows that still share the pour carry the card's figures; a row whose
    // items are all gone from the pour shows its tally only.
    const pourOut = out.filter(item => !afterDate.has(item.id));
    const offCardPouring = items.some(item => item && !gone.has(item.key) && offCard.has(item.key))
      || allItems.some(item => item && finishedKeys.has(item.key) && offCard.has(item.key));
    // When no row still in the pour is visible, unpaid members off the card
    // still participate in it. The head shows the reported balance itself.
    const allDue = coherent && !pourOut.length && (offCardPouring || afterDate.size > 0 || !!ahead && (offCard.size > 0 || reported.cents !== null));
    const complete = !boundedHold && (allDue ? left !== null : pourOut.length > 0 && pourOut.every(item => item.saved !== null));
    if (!out.length && !allDue) reasons.push('no-savings-items');
    // Next uses today's tagged evidence for its visible roster too. Only
    // Current exposes full sheet details and owner-paid rows.
    const details = view.capturedClose ? [] : (funding?.rows || []).flatMap(row => {
      const visible = rows.find(item => item.key === row.key);
      const confirmed = row.commitmentCost?.ownerConfirmation?.confirmedOn;
      const ownerPaid = role === 'current' && row.paymentSource === 'owner-confirmed' && row.paymentStatus === 'paid'
        && savingsDate(confirmed) && confirmed <= periodEnd && confirmed <= shownOn;
      if ((!visible && !ownerPaid) || (funding.rows || []).filter(item => item.key === row.key).length !== 1) return [];
      const memberKeys = visible?.members || row.members || [];
      const taggedMembers = memberKeys.flatMap(key => {
        const matches = fundingItems.filter(item => item.key === key);
        if (matches.length !== 1 || !matches[0].commitmentCost?.taggedSpend) return [];
        return [matches[0]];
      });
      const memberDetails = taggedMembers.map(({ key, label, commitmentCost }) =>
        ({ key, label, commitmentCost: { taggedSpend: commitmentCost.taggedSpend } }));
      // When an expired sibling leaves, the group displays only the surviving
      // roster. Never carry over a wider tally or claim an unknown group tag.
      const visibleGroupCostsKnown = visible && !ownerPaid && row.key.startsWith('group:')
        && row.commitmentCost?.taggedSpend?.status === 'known'
        && taggedMembers.length > 0 && taggedMembers.length === memberKeys.length
        && taggedMembers.every(item => item.commitmentCost.taggedSpend.status === 'known');
      const cost = memberKeys.length === row.members?.length ? row.commitmentCost
        : visibleGroupCostsKnown ? aggregateCommitmentCost(taggedMembers, asOf) : null;
      // #1767: every visible item opens, tagged or not; an owner-paid row still needs its tagged tally.
      if (!cost?.taggedSpend && !memberDetails.length && (!visible || ownerPaid)) return [];
      const { taggedSpend, paid, originalCost, overspend, observedLinked, ownerConfirmation } = cost || {};
      const tallyOnly = role === 'current' && coherent && afterDate.has(row.key) && memberKeys.length === row.members?.length;
      const itemFunding = taggedSpend && !ownerPaid ? savingsLinkTarget.itemFunding({ key: row.key, members: memberKeys, tallyOnly, goal: originalCost && { ...originalCost, trust: savingsLinkTarget.goalTrust(ahead ? ahead.plan : plan, memberKeys) }, unpooled: savingsLinkTarget.unpooled(ahead ? ahead.plan : plan, asOf, memberKeys) },
        taggedSpend, out.find(item => item.id === row.key), asOf, opts) : null;
      if (role !== 'current' && !itemFunding) return [];
      const costCents = originalCost?.status === 'known' && isSavingsFigure(originalCost.amount)
        ? savingsFigureCents(originalCost.amount) : null;
      const fundedAmount = itemFunding?.fundedNet.amount;
      const fundedCents = isSavingsFigure(fundedAmount) ? savingsFigureCents(fundedAmount) : null;
      // The badge reads the same POSITIVE published claim the pour allocates (the card item's needed): a zero claim, an unknown one
      // or a finished goal is never badged funded.
      const publishedItem = out.find(item => item.id === row.key);
      const publishedClaim = publishedItem && isSavingsFigure(publishedItem.needed) ? savingsFigureCents(publishedItem.needed) : null;
      // Display only (Dot, #2307 7585636653, narrowed by Dot's #2422 ruling): an open goal whose exact roster has qualified tagged Spent at
      // or above its positive published Goal, and whose own published remaining claim is ZERO, is done by spending. This is a SEPARATE
      // current-page fact (spentGoal): the shared fundingBasis.funded (also read by the assistant packet and Next) is unchanged, no cash
      // backing is asserted and no allocation moves. A zero claim for any other reason (spent below the Goal) carries no fact.
      // A group total can lose the as-of marker when its members are aggregated.
      // Keep dated evidence on the member rows and withhold the current total.
      const retainedMember = memberKeys.length > 1 && taggedMembers.some(member => member.commitmentCost.taggedSpend.retainedAsOf);
      const displaySpend = retainedMember
        ? { status: 'withheld', amount: null, range: null, reason: 'tag-tally-withheld' } : taggedSpend;
      const spentCents = displaySpend?.status === 'known' && !displaySpend.retainedAsOf && isSavingsFigure(displaySpend.amount)
        ? savingsFigureCents(displaySpend.amount) : null;
      const reachedGoal = publishedClaim === 0 && costCents > 0 && spentCents != null && spentCents >= costCents;
      // A group's DISPLAYED Goal and Remaining come from its open members only: a finished or inactive sibling
      // supplies no Goal and no Remaining, and each open member's own Remaining (its gross Funded less its Spent, floored) is summed, so one
      // member's overspend never offsets another's. Display only: the shared funded flag, the badge, the overspend notice, the allocation
      // and Unallocated keep reading the whole-group claim. Every open member needs its own known Goal and qualified settled Spent, or
      // Remaining stays a dash (a missing or retained tally is never exact and never zero); no open member means no Goal or Remaining.
      const openMembers = memberKeys.length > 1 && taggedMembers.length === memberKeys.length && new Set(memberKeys).size === memberKeys.length
        ? taggedMembers.filter(member => !member.inactive && !finishedKeys.has(member.key)) : null;
      const groupDisplay = !openMembers ? null : (() => {
        if (!openMembers.length) return { none: true };
        const goals = openMembers.map(member => member.commitmentCost?.originalCost);
        if (!goals.every(goal => goal?.status === 'known' && isSavingsFigure(goal.amount))) return null;
        const goalCents = goals.reduce((sum, goal) => sum + savingsFigureCents(goal.amount), 0);
        const parts = openMembers.map(member => {
          const pouredPart = poured.get(member.key);
          const memberFunded = pouredPart && pouredPart.saved != null
            ? { status: 'known', amount: pouredPart.saved / 100, trust: pouredPart.trust }
            : { status: 'unknown', amount: null, trust: 'unknown' };
          const gross = savingsLinkTarget.grossFunded(memberFunded, member.commitmentCost.taggedSpend, member.commitmentCost?.originalCost);
          return { remaining: savingsLinkTarget.itemRemaining(gross, member.commitmentCost.taggedSpend), gross };
        });
        const known = parts.every(part => isSavingsFigure(part.remaining.amount));
        const remainingCents = known ? parts.reduce((sum, part) => sum + savingsFigureCents(part.remaining.amount), 0) : null;
        const trust = parts.some(part => part.remaining.trust === 'estimated') ? 'estimated' : 'calculated';
        const grossKnown = parts.every(part => part.gross?.status === 'known' && isSavingsFigure(part.gross.amount));
        const fundedGrossCents = grossKnown ? parts.reduce((sum, part) => sum + savingsFigureCents(part.gross.amount), 0) : null;
        return { goalCents, ...(fundedGrossCents != null && Number.isSafeInteger(fundedGrossCents) ? { fundedGrossCents } : {}),
          remaining: remainingCents != null && Number.isSafeInteger(goalCents) && Number.isSafeInteger(remainingCents)
          ? { amount: remainingCents / 100, trust } : { amount: null, trust: 'unknown' } };
      })();
      const fundingBasis = !tallyOnly && taggedSpend?.status === 'known' && currentPeriodActualsPacket(opts)?.savingsLinks?.asOf === asOf
        && memberKeys.length > 0 && memberDetails.length === memberKeys.length
        && memberDetails.every(member => member.commitmentCost.taggedSpend.status === 'known')
        && costCents > 0 && fundedCents != null
        ? { plannedCost: costCents / 100, funded: publishedClaim !== null && publishedClaim > 0 && fundedCents >= publishedClaim } : null;
      // PAGE-ONLY (#2409, Dot #2307 7594598005): the open-member Goal the sheet and card print. The shared fundingBasis above (read by the
      // assistant packet) keeps its whole-group planned cost unchanged. A roster whose open Goal is unknown, or with no open member, is
      // withheld (null), never the whole-group Goal. sameRoster is false when finished or inactive siblings left the Goal roster, so the
      // card never pairs the whole-group Spent with a narrower Goal.
      const goalDisplay = fundingBasis && memberKeys.length > 1 ? {
        plannedCost: groupDisplay?.goalCents > 0 ? groupDisplay.goalCents / 100 : null,
        sameRoster: !!groupDisplay && !groupDisplay.none && openMembers.length === taggedMembers.length } : null;
      // A goal whose share depends on that day's order keeps its Goal on the card. No funded verdict goes with it.
      const openGoalCents = memberKeys.length > 1 ? groupDisplay?.goalCents : costCents;
      const goalOnly = atBalance && !fundingBasis && publishedItem?.saved === null && publishedItem.needed !== null && openGoalCents > 0
        ? { goalDisplay: { plannedCost: openGoalCents / 100, sameRoster: true } } : {};
      // Both periods publish the same Funded figure for the chosen roster.
      // If the open-member gross is unknown, a whole-group total cannot replace it.
      const unknownFunded = { amount: null, trust: 'unknown' };
      const grossDisplay = groupDisplay
        ? groupDisplay.fundedGrossCents == null ? unknownFunded
          : { amount: groupDisplay.fundedGrossCents / 100, trust: groupDisplay.remaining.trust }
        : retainedMember ? unknownFunded : itemFunding?.fundedGross;
      // A separately published unpooled share can still be shown when there is no current tally.
      const displayFunded = groupDisplay || retainedMember || isSavingsFigure(grossDisplay?.amount)
        ? grossDisplay : itemFunding?.fundedNet;
      // The day the item has to be funded by (owner, December 30, 2026): its first date still open. A finished or closed one has none.
      const dueOn = ownerPaid || tallyOnly ? null : memberKeys.filter(key => !finishedKeys.has(key)).map(key => allItems.find(item => item?.key === key)?.date)
        .filter(savingsDate).sort()[0] || null;
      if (role !== 'current') return [{ key: row.key, members: memberKeys, ...(dueOn ? { dueOn } : {}), itemFunding: { funded: displayFunded }, ...goalOnly,
        ...(fundingBasis ? { fundingBasis } : {}),
        commitmentCost: { taggedSpend: { status: displaySpend.status, amount: displaySpend.amount,
          ...(displaySpend.retainedAsOf ? { retainedAsOf: displaySpend.retainedAsOf } : {}),
          ...(displaySpend.fromPay ? { fromPay: displaySpend.fromPay } : {}) } } }];
      // Remaining needs a published Goal and matching Funded and Spent figures.
      const remaining = fundingBasis && !groupDisplay?.none
        ? groupDisplay?.remaining ?? (retainedMember ? unknownFunded : itemFunding.remaining) : unknownFunded;
      const shownFunding = itemFunding
        ? { ...itemFunding, funded: displayFunded, fundedGross: grossDisplay, remaining } : null;
      // Completed (owner, #2307 7572227547): a single-goal row whose goal finished THIS pay period (its first day after the effective end
      // falls inside the shown period and not after the as-of day); SR2 figures are funded/spent (completedFigure below).
      // tallyOnly or a finished flag alone is not enough: an earlier period's goal also leaves the pour.
      const finishedItem = tallyOnly && !ownerPaid && memberKeys.length === 1 && row.members?.length === 1 && finishedKeys.has(memberKeys[0])
        ? allItems.find(item => item?.key === memberKeys[0]) : null;
      const doneOn = finishedItem && dated(finishedItem) ? addDays(finishedItem.finishDate || finishedItem.date, 1) : null;
      // A closed goal can use a proved opening. Paid is an independent spending fact.
      const completionFunding = ownerPaid
        ? savingsLinkTarget.itemFunding({ key: row.key, members: memberKeys, tallyOnly: true },
          displaySpend, null, asOf, opts) : itemFunding;
      const completedFunded = completionFunding?.fundedGross;
      // The completed detail alone carries the already-qualified Remaining.
      // Its open-pool fundingBasis is deliberately absent; do not borrow a new
      // share, a goal price, or a later reading to fill that gap.
      const completedFigure = { plannedCost: costCents == null ? null : costCents / 100,
        funded: completedFunded?.amount ?? null, spent: spentCents == null ? null : spentCents / 100,
        remaining: completionFunding?.remaining?.amount ?? null,
        remainingTrust: completionFunding?.remaining?.trust ?? 'unknown',
        trust: completedFunded?.amount != null ? completedFunded.trust : savingsLinkTarget.goalTrust(plan, memberKeys) };
      const completed = doneOn && pourStart && periodEnd && shownOn && doneOn >= pourStart && doneOn <= periodEnd && doneOn <= shownOn
        && costCents > 0 ? completedFigure : null;
      // An open goal can show the same Spent and Goal as its sheet even when a pending part rules out the badge.
      // Keep that caption separate from spentGoal and never pair the whole tally with a narrower open Goal.
      const openSpentGoal = role === 'current' && !ownerPaid && !tallyOnly && fundingBasis && reachedGoal;
      return [{ key: row.key, label: row.label, members: memberKeys, ownerPaid, ...(dueOn ? { dueOn } : {}),
        ...(atBalance && fundingBasis?.funded && memberKeys.every(key => backed.has(key))
          ? { fundedEitherOrder: true } : {}),
        ...(tallyOnly ? { tallyOnly: true } : {}),
        ...(completed ? { completed } : {}),
        ...(openSpentGoal && !taggedSpend.pendingAmount ? { spentGoal: { plannedCost: costCents / 100 } } : {}),
        ...(openSpentGoal && taggedSpend.pendingAmount && (!goalDisplay || goalDisplay.sameRoster) ? { showSpentOfGoal: true } : {}),
        // Owner-confirmed closes carry the same completion facts as dated finishes.
        ...(ownerPaid ? { completed: completedFigure } : {}),
        ...(shownFunding ? { itemFunding: shownFunding } : {}),
        ...(fundingBasis ? { fundingBasis } : {}),
        ...goalOnly,
        ...(role === 'current' && goalDisplay ? { goalDisplay } : {}),
        // A linked payment can shrink the current need without a tagged
        // tally. Keep the original single goal for display only.
        ...(role === 'current' && !ownerPaid && !taggedSpend && memberKeys.length === 1
          && cost?.confirmedLinkedPaid?.status === 'known' && cost.confirmedLinkedPaid.amount > 0
          ? { goalDisplay: { plannedCost: costCents > 0 ? costCents / 100 : null, sameRoster: true } } : {}),
        commitmentCost: { taggedSpend: displaySpend, ...(ownerPaid ? { paid, originalCost, overspend, observedLinked, ownerConfirmation } : {}) },
        memberDetails: memberKeys.length > 1 || !taggedSpend ? memberDetails : [] }];
    });
    // A linked settlement already proved Paid on the native backing item.
    // Show that occurrence, not the group, without returning it to the pour.
    if (role === 'current' && bounded && !view.capturedClose) {
      for (const item of fundingItems) {
        if (item?.paymentStatus !== 'paid' || !savingsDate(item.paidOn) || item.paidOn < pourStart
          || item.paidOn > periodEnd || item.paidOn > shownOn
          || fundingItems.filter(other => other?.id === item.id).length !== 1) continue;
        const { confirmedLinkedPaid, originalCost, taggedSpend } = item.commitmentCost || {};
        if (confirmedLinkedPaid?.status !== 'known' || !(savingsFigureCents(confirmedLinkedPaid.amount) > 0)) continue;
        const key = 'commitment:' + item.id;
        if (details.some(detail => detail.key === key) || out.some(row => row.id === key)) continue;
        details.push({ key, label: item.label, members: [item.key], ownerPaid: false, linkedPaid: true,
          commitmentCost: { paid: confirmedLinkedPaid, originalCost, taggedSpend }, memberDetails: [] });
      }
    }
    // #2414 (Dot's FINISH, #2307 7600690715): when every goal on the Current roster is explicitly owner-closed (an owner-paid detail is
    // owner-confirmed, paid and confirmed in this period), with exactly one matching detail each and nothing unpaid, the card shows the
    // same qualified Balance (same date context and trust) and nothing more. Unallocated, saved and needed stay unpublished, and the
    // broader all-due state is not set.
    const rosterRows = role === 'current' && funding && Array.isArray(funding.rows) ? funding.rows : [];
    const ownerPaidKeys = details.filter(detail => detail.ownerPaid).map(detail => detail.key);
    const ownerClosedRoster = coherent && !allItems.length && rosterRows.length > 0
      && rosterRows.every(row => ownerPaidKeys.filter(key => key === row.key).length === 1)
      && balance.cents !== null && balance.trust !== 'unavailable';
    // SAVF heading totals over the pour-out roster (the same roster as saved/needed):
    // goal is the sum of member original costs and stays known when spend is withheld;
    // fundedGross sums each member's gross funded through grossFunded (share + spent,
    // capped at that member's goal) and is null if any member's share or spend is
    // unknown; spent sums actual member spend (absent taggedSpend counts 0: no tagged
    // channel, and the published need already is the gross claim) and is null if any
    // member spend is withheld/retained. An empty pour roster publishes nulls.
    const headingTotals = (() => {
      if (!pourOut.length) return { fundedGross: null, goal: null, spent: null, stillToFund: null };
      let goalCents = 0, grossCents = 0, spentTotalCents = 0;
      let goalKnown = true, grossKnown = true, spentKnown = true;
      const seen = new Set();
      for (const item of pourOut) {
        const row = rows.find(entry => entry.key === item.id);
        const memberKeys = row && Array.isArray(row.members) ? row.members : [];
        if (!memberKeys.length) { goalKnown = false; grossKnown = false; spentKnown = false; continue; }
        for (const key of memberKeys) {
          if (seen.has(key)) { goalKnown = false; grossKnown = false; spentKnown = false; continue; }
          seen.add(key);
          const matches = fundingItems.filter(entry => entry && entry.key === key);
          const member = matches.length === 1 ? matches[0] : null;
          const originalCost = member?.commitmentCost?.originalCost;
          const goalMember = member && originalCost?.status === 'known' && isSavingsFigure(originalCost.amount)
            ? savingsFigureCents(originalCost.amount) : null;
          if (goalMember == null || !Number.isSafeInteger(goalMember)) goalKnown = false;
          else { goalCents += goalMember; if (!Number.isSafeInteger(goalCents)) goalKnown = false; }
          const taggedSpend = member?.commitmentCost?.taggedSpend;
          const spendMember = !member ? null : !taggedSpend ? 0
            : taggedSpend.status === 'known' && !taggedSpend.retainedAsOf && isSavingsFigure(taggedSpend.amount)
              ? savingsFigureCents(taggedSpend.amount) : null;
          if (spendMember == null || !Number.isSafeInteger(spendMember)) spentKnown = false;
          else { spentTotalCents += spendMember; if (!Number.isSafeInteger(spentTotalCents)) spentKnown = false; }
          const part = poured.get(key);
          const share = part && part.saved !== null
            ? { status: 'known', amount: part.saved / 100, trust: part.trust }
            : { status: 'unknown', amount: null, trust: 'unknown' };
          const gross = savingsLinkTarget.grossFunded(share,
            !member || taggedSpend ? taggedSpend : { status: 'known', amount: 0, trust: share.trust },
            goalMember == null ? null : { status: 'known', amount: goalMember / 100 });
          if (gross?.status !== 'known' || !isSavingsFigure(gross.amount)) grossKnown = false;
          else { grossCents += savingsFigureCents(gross.amount); if (!Number.isSafeInteger(grossCents)) grossKnown = false; }
        }
      }
      return {
        fundedGross: grossKnown ? grossCents / 100 : null,
        goal: goalKnown ? goalCents / 100 : null,
        spent: spentKnown ? spentTotalCents / 100 : null,
        stillToFund: goalKnown && grossKnown ? (goalCents - grossCents) / 100 : null,
      };
    })();
    return savingsLinkTarget.bindStackCardReserves({
      items: out,
      ...(atBalance && !ahead ? { balanceDates: [...new Set(balanceDates)].sort() } : {}),
      ...(details.length ? role !== 'current' ? { rowDetails: details } : { details } : {}),
      totals: {
        balance: coherent && balance.cents !== null ? balance.cents / 100 : null,
        ...(allDue || ownerClosedRoster ? { balanceHeadTrust: ahead && balance.cents === null ? 'unavailable' : balance.trust } : {}),
        saved: complete ? pourOut.reduce((s, item) => s + savingsFigureCents(item.saved), 0) / 100 : null,
        needed: complete || atBalance && pourOut.length > 0 && pourOut.every(item => item.needed !== null) ? pourOut.reduce((s, item) => s + savingsFigureCents(item.needed), 0) / 100 : null,
        fundedGross: headingTotals.fundedGross,
        goal: headingTotals.goal,
        spent: headingTotals.spent,
        stillToFund: headingTotals.stillToFund,
        unallocated: (!atBalance || ahead && balance.cents !== null) && complete && left !== null ? left / 100 : null,
        trust: complete ? running : 'unavailable',
        reasons,
      },
    }, cardReserves);
  }
  const isStackFigure = v => typeof v === 'number' && Number.isFinite(v);
  const stackCents = v => Math.round(v * 100);
  const STACK_BILLS_UNAVAILABLE = 'The bills split is unavailable: this period\'s bill total is withheld.';
  const STACK_BILLS_UNSPLIT = 'The bills split is unavailable: this period\'s bill total has no split from this calculation (a saved close keeps its total, not the split).';
  // The period's published bill total split into mortgage, card minimums and
  // other bills (periodAssignedBillParts). Published only while the period's
  // final periodBillLoad is a number and the split still sums to it to the
  // cent; otherwise every part is null. A period rebuilt from a saved close
  // carries its saved total but no split, so its split (and the surplus) is
  // withheld, never re-derived from today's rows. Trust is the bill total's own.
  // The parts are destructured, not read with a dot: test-invariants finds
  // a data.json key's reader by that text, and the plan's top-level `mortgage`
  // key has none.
  // Each bill row's place in that split, so a page groups rows by Forecast's
  // own membership and prints the amount the split counted, with no rule of
  // its own (one owner: stackBillPartOf, via periodAssignedBillParts). Set on
  // exactly the rows the split counts, and only while the split is published
  // and every counted row is one of this view's own published rows; otherwise
  // no row carries a mark unless the active plan supplies its own ordinary-bill
  // occurrences while a separate bill price is missing. Those local marks do
  // not publish a subtotal or supply mortgage/minimum figures. Presentation
  // only: no figure reads it, and the save boundary drops it.
  //   stackBillPart    'mortgage' | 'cardMinimum' | 'other'
  //   stackBillAmount  the amount that row adds to its part (billAssignedAmount,
  //                    or a scheduled fee's periodCost), to the cent
  //   stackBillDebtId  a card minimum's credit line (stackSummary.bills.cardMinimums[].debtId)
  //   stackBillPaymentEvidence  what the ledger shows for this occurrence's
  //                    payment: 'posted-equal' (a posted payment of exactly the
  //                    planned and counted amount), 'posted-differs' (a posted payment of
  //                    another amount: the plan stands until Grok Bot verifies
  //                    it, owner Dale 2026-11-20), 'pending' (seen paid, its
  //                    amount not posted), 'posted-verified' (a posted payment Grok
  //                    Bot verified with a "bill verified" note, counted at its own
  //                    amount) or 'none'. A page shows the paid check only for
  //                    'posted-equal' or 'posted-verified' (owner, Dale, on #1465 7046237901).
  //   stackBillPaid    true where the payment evidence confirms it paid
  //                    (stackBillPaidEvidence): the page's paid check, and
  //                    the rows stackSummary.bills.paid sums
  //   stackBillAmountTrust  the counted amount's own trust: the posted payment's
  //                    for 'posted-equal', otherwise the plan's (billScheduleDisplayTrust);
  //                    absent when that has no word (never defaulted to calculated)
  const STACK_BILL_MARKS = ['stackBillPart', 'stackBillAmount', 'stackBillDebtId', 'stackBillPaymentEvidence', 'stackBillAmountTrust', 'stackBillPaid'];
  // The planned amount, to the cent (the plan billAssignedAmount starts from), or null.
  function stackBillPlannedCents(row) {
    const plan = row.planned != null && isFinite(Number(row.planned)) ? row.planned
      : row.amount != null && isFinite(Number(row.amount)) ? row.amount : null;
    return plan == null ? null : Math.round(Math.abs(Number(plan)) * 100);
  }
  // 'posted-equal' needs the posted payment to equal the PLANNED amount and the counted one (owner, Dale
  // 2026-11-20 on #1465, 7046237901): an overpayment the count already took up is still 'posted-differs'.
  function stackBillPaymentEvidence(row, cents) {
    if (row.displayAmountBasis === 'posted-actual' && typeof row.actual === 'number' && Number.isFinite(row.actual)) {
      const posted = Math.round(Math.abs(row.actual) * 100);
      // Verified by Grok Bot's note: the counted amount is the posted payment (billAssignedAmount), so the check
      // stands beside what was paid. Any disagreement with the count withholds the check rather than guess.
      if (row.billPaymentVerified === true) return posted === cents ? 'posted-verified' : 'posted-differs';
      return posted === cents && posted === stackBillPlannedCents(row) ? 'posted-equal' : 'posted-differs';
    }
    // A sorted pending bill payment (OD-089) is paid. It is never more certain than estimated, and it draws no Pending mark.
    if (row.sortedPendingPayment === true) return 'sorted-pending';
    // A pending payment that carries the bill-paid tie (billPaymentPendingTie): paid, marked pending, estimated at most.
    if (row.billPaymentPendingTie === true) return 'pending-tied';
    // Owner decision #2005: a pending payment the single-bill category names (and the rule's amount test accepted) is paid at first
    // evidence, like a sorted one, and never more certain than estimated. It draws a tick and moves no figure.
    if (row.billPaymentPendingCategory === true) return 'pending-category';
    return billPaidState(row) === 'paid' ? 'pending' : 'none';
  }
  // The one rule for "confirmed paid" (owner, Dale, on #1465 7046237901; lead, 2026-11-20): the counted
  // amount's trust below, the page's paid check (stackBillPaid) and stackSummary.bills.paid all read it,
  // so paid is the sum of the checked rows by construction.
  function stackBillPaidEvidence(evidence) {
    return evidence === 'posted-equal' || evidence === 'posted-verified' || evidence === 'pending-tied' || evidence === 'sorted-pending' || evidence === 'pending-category';
  }
  // Owner decision (PATCH-TICK): a posted payment of another amount than the plan is paid too, and the row shows what was
  // really paid. Only when the amount the Bills figures already count IS the posted amount (the counted row, stackBillAmount,
  // billAssignedAmount): the check then stands beside exactly the figure the Bills total holds, so no total, Surplus or close
  // moves; only stackSummary.bills.paid, the sum of the checked rows, takes the row. A payment the count does not take up
  // (posted below the plan, which the plan still reserves) or one that disagrees with a verifying note keeps no check.
  function stackBillPostedOffPlanPaid(row, evidence, cents) {
    return evidence === 'posted-differs' && row.displayAmountBasis === 'posted-actual' && typeof row.actual === 'number'
      && Number.isFinite(row.actual) && Math.round(Math.abs(row.actual) * 100) === cents;
  }
  function publishStackBillParts(view, bills, asOf, opts) {
    const rows = Array.isArray(view.bills) ? view.bills : [];
    for (const row of rows) if (row && typeof row === 'object') for (const key of STACK_BILL_MARKS) delete row[key];
    const parts = periodBillLoadPartsByPeriod.get(view);
    if (!bills || !parts || !Array.isArray(parts.rows)
        || (bills.trust === 'unavailable' && !parts.localBillsOnly)
        || (parts.localBillsOnly && (view.role !== 'active' || view.capturedClose || view.operatingPlanUnavailable))) return;
    const own = new Set(rows);
    if (!parts.rows.every(mark => own.has(mark.row))) return;
    for (const mark of parts.rows) markStackBillPart(mark, asOf, opts);
  }
  // A bill the bank took in pieces from more than one account, all posted, together exactly the plan: paid, as one posted payment
  // of the plan is. Never one paid from a single account, such as a card's early payment, which keeps its own rule. Only the check: the counted amount is the plan either way, and its trust stays the plan's.
  function paidFromTwoAccounts(row, cents, asOf, opts) {
    return row.status === 'PAID' && row.settlement === 'represented' && row.displayAmountBasis === 'unconfirmed-actual'
      && row.settlementBasis == null && cents === stackBillPlannedCents(row) && stackCents(Math.abs(row.actual)) === cents
      && lookup.budgetBillPostedLink(row, asOf, opts, 'several') !== null; // the module that owns it loads later
  }
  function markStackBillPart(mark, asOf, opts) {
    mark.row.stackBillPart = mark.part;
    if (mark.cents == null) return;
    mark.row.stackBillAmount = mark.cents / 100;
    if (mark.part === 'cardMinimum') mark.row.stackBillDebtId = mark.debtId;
    const seen = stackBillPaymentEvidence(mark.row, mark.cents);
    const pieces = seen === 'pending' && paidFromTwoAccounts(mark.row, mark.cents, asOf, opts), evidence = pieces ? 'posted-equal' : seen;
    mark.row.stackBillPaymentEvidence = evidence;
    mark.row.stackBillPaid = stackBillPaidEvidence(evidence) || stackBillPostedOffPlanPaid(mark.row, evidence, mark.cents);
    // A tied pending payment is never more certain than estimated, nor than the plan it is counted at.
    const plan = billScheduleDisplayTrust(mark.row);
    const trust = evidence === 'pending-tied' || evidence === 'sorted-pending' || evidence === 'pending-category'
      ? (plan == null || plan === 'calculated' ? 'estimated' : plan)
      : mark.row.stackBillPaid && !pieces ? mark.row.displayAmountTrust : billScheduleDisplayTrust(mark.row);
    // Never more certain than the row's own word: no word stays no word.
    if (trust != null) mark.row.stackBillAmountTrust = trust;
  }
  function minimumGapBillRows(view, parts, asOf, opts) {
    const marks = new Map(parts.rows.filter(mark => mark.part === 'other').map(mark => [mark.row, mark]));
    const rows = [];
    for (const source of view.bills || []) {
      const mark = marks.get(source);
      if (!mark) continue;
      // The Budget renderer gets its own copy. Canonical row marks also feed the assistant.
      const row = { ...source };
      markStackBillPart({ ...mark, row }, asOf, opts);
      rows.push(row);
    }
    return rows;
  }
  // Dale, 2026-11-20: "bills needs the paid/owed". stackSummary.bills.paid is
  // the Bills part ('other': no mortgage, no card minimums) that the payment
  // evidence confirms paid: the sum of the counted amounts of exactly the rows
  // the page checks (stackBillPaid), and the posted piece of a bill part paid, in cents. Trust (lead ruling, 2026-11-20):
  //   - the split unpublished, or its rows unmarked: paid null, 'unavailable';
  //   - incomplete period coverage outside a later period: keep the positive
  //     sum of checked rows, estimated (OD-045). Withhold an unread or unknown
  //     zero (ATLAS REVIEWER 2, 7053664784);
  //   - no Bills row confirmed paid: 0 with the split's own trust ('estimated'
  //     in an estimated later period, never more certain than the split);
  //   - otherwise the weakest of the paid rows' own amount trust; a paid row
  //     with no trust word withholds paid, never defaulted to calculated.
  // Only payments marked paid by stackBillPaidEvidence enter the sum and trust.
  const STACK_BILLS_PAID_UNAVAILABLE = 'The Bills paid figure is unavailable: this period\'s bills split, or a paid row\'s trust, is not published.';
  const STACK_BILLS_PAID_UNREAD = 'The Bills paid figure is unavailable: this period\'s posted transaction evidence is not complete.';
  function stackBillsPaid(view, bills) {
    if (!bills || typeof bills !== 'object') return;
    const withhold = () => Object.assign(bills, { paid: null, paidTrust: 'unavailable', paidReason: STACK_BILLS_PAID_UNAVAILABLE });
    const rows = (Array.isArray(view.bills) ? view.bills : []).filter(row => row && row.stackBillPart === 'other');
    if (bills.trust === 'unavailable' || !isStackFigure(bills.other)
        || rows.some(row => !isStackFigure(row.stackBillAmount) || typeof row.stackBillPaid !== 'boolean')
        // The marked rows must be the whole Bills part: unmarked rows are unknown, never paid 0.
        || rows.reduce((sum, row) => sum + stackCents(row.stackBillAmount), 0) !== stackCents(bills.other)) return withhold();
    // A bill part paid (its row reads "Paid / Left") adds the piece that has posted. It gets no check until the rest is paid.
    const piece = row => !row.stackBillPaid && row.partlyPaidRemainder === true && row.paymentState === 'partly-paid'
      && row.shortfallTrust === 'calculated' && row.actual > 0 && row.actual < row.stackBillAmount;
    const paid = rows.filter(row => row.stackBillPaid || piece(row));
    const cents = paid.reduce((sum, row) => sum + stackCents(row.stackBillPaid ? row.stackBillAmount : row.actual), 0);
    // Complete coverage establishes a zero. Partial coverage only establishes
    // what the checked rows show. A later period's zero stands without evidence.
    const progress = view.budgetProgress;
    const incomplete = progress?.role !== 'future' && progress?.coverage?.complete !== true;
    if (!progress || typeof progress !== 'object' || (incomplete
        && (!progress.coverage || progress.coverage.status === 'absent' || cents === 0))) {
      return Object.assign(bills, { paid: null, paidTrust: 'unavailable', paidReason: STACK_BILLS_PAID_UNREAD });
    }
    if (paid.some(row => !Object.hasOwn(STACK_TRUST_RANK, row.stackBillAmountTrust))) return withhold();
    // Nothing paid is a zero only as sure as the split it reads: an estimated (later) period's zero is estimated.
    if (!paid.length && !Object.hasOwn(STACK_TRUST_RANK, bills.trust)) return withhold();
    const trust = paid.length ? paid.reduce((worst, row) => STACK_TRUST_RANK[row.stackBillAmountTrust] > STACK_TRUST_RANK[worst]
      ? row.stackBillAmountTrust : worst, 'calculated') : bills.trust;
    const paidTrust = incomplete ? 'estimated' : trust;
    Object.assign(bills, { paid: cents / 100, paidTrust });
  }
  function stackBills(view, asOf, opts) {
    const parts = periodBillLoadPartsByPeriod.get(view);
    const total = view.periodBillLoad;
    const { mortgage, cardMinimums, other } = parts || {};
    const sums = parts && !parts.localBillsOnly && !parts.minimumGapDisplay && isStackFigure(total) && view.operatingPlanUnavailable !== true
      && stackCents(mortgage) + cardMinimums.reduce((sum, card) => sum + stackCents(card.amount), 0)
        + stackCents(other) === stackCents(total);
    if (!sums) return { mortgage: null, cardMinimums: null, other: null, trust: 'unavailable',
      ...(parts?.minimumGapDisplay && !view.capturedClose && !view.operatingPlanUnavailable
        ? { minimumGapDisplay: { ...parts.minimumGapDisplay, rows: minimumGapBillRows(view, parts, asOf, opts) } } : {}),
      reason: !parts && isStackFigure(total) && view.operatingPlanUnavailable !== true ? STACK_BILLS_UNSPLIT : STACK_BILLS_UNAVAILABLE };
    return {
      mortgage,
      cardMinimums: cardMinimums.map(card => ({ debtId: card.debtId, amount: card.amount })),
      other,
      trust: view.periodBillLoadTrust || 'calculated',
    };
  }
  // A saved period's Bills head is the open period's: household bills only, no mortgage and no card minimums, each at
  // the amount the bills load counted (billAssignedAmount). Paid is where that amount is the payment that posted, and
  // the posted piece of a bill that closed part paid.
  // The close keeps no split, so its saved rows are sorted by the same rule (stackBillPartOf), with two marks a saved row
  // loses read back: a credit line's cash minimum (the row's id is that obligation) and a carried card minimum (its id is
  // '<obligation>#carried@<date>'). A short payment that was the whole bill (tied or verified) counted at what posted, and
  // the close keeps the load but not the mark: take the one reading of the short rows that adds back to the saved load.
  // A bill paid above its plan counted at what posted; its plan is the other reading tried.
  // A dash unless today's plan still knows every saved obligation and exactly one reading adds up.
  function savedHouseholdBills(saved, plan, minimums = new Map()) {
    const context = stackBillPartContext(plan);
    const known = new Set((plan?.obligations || []).map(o => String(o?.id)));
    let sortable = true, every = 0, total = 0, paid = 0, mortgage = 0;
    const short = [], listed = [];
    for (const row of saved.bills || []) {
      if (!row) continue;
      const id = String(row.id).split('#carried@')[0];
      if (row.kind === 'obligation' && !known.has(id)) sortable = false;
      const planned = stackCents(billAssignedAmount(row));
      const posted = row.status === 'PAID' && row.settlement === 'represented' && isStackFigure(row.actual)
        ? stackCents(row.actual) : null;
      const cents = Math.max(planned, posted ?? 0);
      every += cents;
      const { part, debtId } = stackBillPartOf({ ...row, id, cashMinimum: context.cashMinimumOf.has(id) }, context) || {}, household = part === 'other';
      if (debtId) minimums.set(debtId, (minimums.get(debtId) || 0) + planned);
      if (posted !== null && posted !== planned) short.push({ gave: Math.abs(planned - posted), posted: posted < planned ? posted : planned - posted, part });
      if (part === 'mortgage') mortgage += cents;
      if (!household) continue;
      listed.push(row.id + '@' + row.date);
      total += cents;
      if (posted === cents) paid += cents;
      // A bill that closed part paid: the close keeps 'still due' with a posted part only where that part is proven.
      if (row.status === 'still due' && row.settlement === 'represented' && isStackFigure(row.actual)
          && stackCents(row.actual) < cents) paid += stackCents(row.actual);
    }
    // By how much the short rows together gave up: what they add to the two heads, or null where two sets differ.
    const gap = isStackFigure(saved.periodBillLoad) ? every - stackCents(saved.periodBillLoad) : -1;
    const readings = new Map([[0, { total: 0, paid: 0, mortgage: 0 }]]);
    for (const { gave, posted, part } of short) {
      const household = part === 'other';
      for (const [given, reading] of [...readings]) {
        const sum = given + gave;
        if (sum > gap) continue;
        const next = reading && { total: reading.total - (household ? gave : 0), paid: reading.paid + (household ? posted : 0),
          mortgage: reading.mortgage - (part === 'mortgage' ? gave : 0) };
        const had = readings.get(sum);
        if (had === undefined) readings.set(sum, next);
        else if (!had || !next || had.total !== next.total || had.paid !== next.paid || had.mortgage !== next.mortgage) readings.set(sum, null);
      }
    }
    const read = sortable ? readings.get(gap) : null;
    const figure = (recorded, cents) => (read && isStackFigure(recorded) ? cents / 100 : null);
    return { paid: figure(saved.paidBills, paid + read?.paid), total: figure(saved.totalBillsThisPeriod, total + read?.total),
      ...(read ? { mortgage: (mortgage + read.mortgage) / 100 } : {}), ...(sortable ? { listed } : {}) };
  }

  // "Surplus after deductions": Income − Bills (other) − Budget (the Household
  // budget hold) − Mortgage − Credit (the card minimums), less savings-item
  // spending and qualifying unexplained posted cash debits (OD-072, #1758).
  // The posted cash debits are counted in the Budget term (terms.household is
  // the hold plus that residual), not as a term of their own (OD-095).
  // The remaining held outflows and manual card payments beyond the
  // minimum stay exclusive to Balance After Deductions. Withheld whenever
  // any term it sums is withheld, or Balance After Deductions (whose published
  // terms carry the item spending) is. Shape, shared with the other
  // stackSummary keys: { amount, trust, ... }, with `reason` only when
  // withheld (amount null, trust 'unavailable').
  // The waterfall's Credit rows (OD-033; OD-057): each card's Still to pay back from the view's one card publication, joined
  // by debt id, on every view that publishes card lines. total is the Credit term the Surplus takes: the targets' deduction
  // on a current or upcoming view (desk ruling (E), basis 'targets'), the period's card minimums on a completed or saved one
  // (its historical cash deduction, basis 'minimums'). stillToPayBack is the sum of the rows, withheld when any row is, so the
  // Credit line's two figures and the rows under it come from one publication (BUILD 7). displayCredit is the publication the
  // page shows (#1669: a current view's retained card lines); total stays on the view's own observation.
  function stackCreditBreakdown(entry, bills, displayCredit = entry?.credit) {
    if (!entry || !entry.credit) return null;
    if (entry.minimumDisclosure === true) {
      const rows = displayCredit.lines.filter(line => !line.minimum.reasons.includes('no-minimum-due-in-period'))
        .map(line => ({ debtId: line.id, amount: null, trust: 'unavailable' }));
      return { basis: 'minimums', rows, stillToPayBack: { amount: null, trust: 'unavailable' },
        total: null, trust: 'unavailable' };
    }
    const minimums = bills && Array.isArray(bills.cardMinimums) ? bills.cardMinimums : null;
    let basis, totalCents;
    if (entry.adjusts) {
      if (!Number.isSafeInteger(entry.creditCents)) return null;
      basis = 'targets';
      totalCents = entry.creditCents;
    } else {
      if (!minimums || !minimums.every(card => isStackFigure(card && card.amount))) return null;
      basis = 'minimums';
      totalCents = minimums.reduce((sum, card) => sum + stackCents(card.amount), 0) - (entry.displayClosedMinimumOffset ?? entry.closedMinimumOffset ?? 0);
    }
    const lines = displayCredit.lines;
    const lineIds = new Set(lines.map(line => String(line.id)));
    const rows = [];
    // Rows shown only because the stack prints a dash for the card (see below): they sit outside the Credit term's cohort.
    const dashOnly = new Set();
    for (const line of lines) {
      const still = line.stillToPayBack || { amount: null, trust: 'unavailable' };
      // Open targets with an unpublished remainder get a dash in the dropdown.
      // A $0 target published only because new charges are unknown is a dash in the stack: its card keeps its row here, with
      // the same unpublished remainder, never dropped as a quiet zero.
      const unknownZeroTarget = line.target && line.target.amount === 0 && Array.isArray(line.target.reasons)
        && line.target.reasons.includes('new-charges-unavailable');
      if (CardPeriodMovement.hasOpenCreditTarget(line)) rows.push({ debtId: line.id, amount: still.amount, trust: still.trust });
      else if (unknownZeroTarget) { rows.push({ debtId: line.id, amount: still.amount, trust: still.trust }); dashOnly.add(String(line.id)); }
    }
    for (const card of (minimums || [])) if (!lineIds.has(String(card.debtId)) && stackCents(card.amount) > 0) {
      rows.push({ debtId: card.debtId, amount: card.amount, trust: bills.trust || 'calculated' });
    }
    const RANK = { calculated: 0, estimated: 1, unavailable: 2 };
    // An unrecognised trust word is the weakest there is ('unavailable'), never published as itself.
    const worst = words => words.map(t => (Object.hasOwn(RANK, t) ? t : 'unavailable'))
      .reduce((w, t) => (RANK[t] > RANK[w] ? t : w), 'calculated');
    const trust = worst([(bills && bills.trust) || 'calculated', basis === 'targets' ? entry.trust || 'calculated' : 'calculated']);
    // The left figure covers the same cards as the Credit head (open targets): a dash-only row carries its own unknown amount.
    const counted = rows.filter(row => !dashOnly.has(String(row.debtId)));
    const heldRow = counted.some(row => !isStackFigure(row.amount));
    // Its trust follows the evidence: no more certain than its rows, the Credit term's own, or any shown line's target (a line
    // left out at a $0 target contributes that zero, so an estimated zero from unobserved charges stays estimated, on a
    // completed or saved view as on a current one).
    const evidence = counted.map(row => row.trust).concat(trust, lines.map(line => (line.target && line.target.trust) || 'unavailable'));
    const stillToPayBack = heldRow ? { amount: null, trust: 'unavailable' }
      : { amount: counted.reduce((sum, row) => sum + stackCents(row.amount), 0) / 100, trust: worst(evidence) };
    return { basis, rows, stillToPayBack, total: totalCents / 100, trust };
  }
  const STACK_SURPLUS_UNAVAILABLE = 'Surplus after deductions is unavailable: a term it sums (income, a bills part or the Household budget) is withheld for this period.';
  // A completed period with no saved close publishes a closing surplus only when its own dates' actuals are complete and
  // reconcile to the terms in cents; a scheduled amount or an unobserved zero cannot close it (#1704).
  function historicalStackSurplusKnown(view, billCents) {
    const progress = view.budgetProgress;
    // A bill still unpaid at the end is part of the period's cost: what was paid and what is still due make the Bills total.
    const unpaid = (progress?.bills?.actual?.evidence || []).reduce((sum, row) => sum + stackCents(row.unpaid || 0), 0);
    // Exact posted payer + issuer proof admitted at the missing minimum branch.
    // Prior sent cash explains the split; the rule's period deduction remains separate.
    const prepaid = (progress?.bills?.actual?.evidence || []).reduce((sum,row)=>sum+(row.kind==='minimum-carried'?stackCents(row.prepaid||0):0),0);
    // What the credit line was paid above its minimum is in the Bills actual and held as its own row, which Surplus takes off once. Read so
    // for the period that just ended only: in an older one nothing proves what else was paid beyond a minimum.
    const lineOver = (periodCardCreditByPeriod.get(view)?.justEnded && view.heldOutflowsToConfirm?.recon || []).reduce((sum, row) => sum
      + (row.includeReason === 'heloc-payment-above-minimum' && row.pending === false ? stackCents(row.amount) : 0), 0);
    if (progress?.source !== 'Forecast.budgetPeriodProgress' || progress.start !== view.start || progress.end !== view.end) return false;
    return [
      [progress.income?.actual, stackCents(view.incomeTotal)],
      [progress.bills?.actual, billCents - unpaid - prepaid + lineOver],
      [progress.household?.actual, stackCents(view.budgetHold)],
    ].every(([actual, cents]) => actual?.completeness === 'complete'
      && (actual.trust === 'calculated' || actual.trust === 'estimated')
      && isStackFigure(actual.amount) && stackCents(actual.amount) === cents);
  }
  // A completed period with no saved close: its latest usable baseline
  // (OD-045), dated and no stronger than estimated. A new baseline keeps
  // Stack Surplus separately, including when it was withheld. Legacy
  // balances cannot substitute when a separate card excess was deducted.
  const periodRecordedSnapshotByPeriod = new WeakMap();
  function recordPeriodSnapshot(view, records, baselineKinds) {
    let snapshot = null;
    for (const record of records) {
      const pub = record.content.publication;
      const separate = Object.hasOwn(pub, 'closeStackSurplus');
      const surplus = pub.closeStackSurplus;
      if (separate) {
        if (!surplus || !savingsDate(surplus.asOf)
            || !['period-formula', 'posted-payday-transfer'].includes(surplus.basis)
            || !['calculated', 'estimated'].includes(surplus.trust)) continue;
      }
      const day = savingsDate(record.content.asOf) ? record.content.asOf : financialDate(record.capturedAt);
      // A legacy balance can still contain a missing payday. Never
      // reintroduce that assumption as a recorded Surplus.
      if (!separate && Array.isArray(pub.income) && pub.income.some(row => row?.id === 'payroll'
          && row.settlement === 'relied-upon' && row.actual == null && savingsDate(row.date)
          && row.date >= view.start && row.date <= view.end && savingsDate(day)
          && missingPayBusinessDaysAfter(row.date, day) >= MISSING_DEPOSIT_BUSINESS_DAYS)) continue;
      const balanceOnly = !separate && pub.predictedEndingBalanceTerms?.manualCardPaymentBeyondMinimum > 0;
      const amount = separate ? surplus.amount : pub.balanceAfterDeductions;
      const kept = separate ? surplus.trust : pub.balanceAfterDeductionsTrust;
      if (baselineKinds.includes(record.content.kind) && typeof amount === 'number' && Number.isFinite(amount)
        && (kept == null || kept === 'calculated' || kept === 'estimated')
        && (!snapshot || String(record.capturedAt) > snapshot.capturedAt)) {
        snapshot = { amount, trust: 'estimated', capturedAt: record.capturedAt,
          budget: pub.budgetHold, asOf: separate ? surplus.asOf : day, ...(balanceOnly ? { balanceOnly: true } : {}) };
      }
    }
    if (snapshot) periodRecordedSnapshotByPeriod.set(view, snapshot);
  }
  const STACK_SURPLUS_CARD_HOLD = 'Surplus after deductions is unavailable: a card purchase is not yet matched and no earlier reliable picture is saved.';
  // Dale (#821 comment 7431852402, 2026-12-05): a paired, posted
  // Bills-to-savings move dated on payday or up to 3 days after it counts as
  // the closing surplus of the period that payday closes; anything later
  // leaves the chip blank. The earliest move in the window is the closing
  // transfer; moves on that one date sum, as before.
  const PAYDAY_TRANSFER_WINDOW_DAYS = 3;
  function paydayPairs(plan, opts) {
    return householdInternalMovements(plan, opts).filter(row => row.destinationTransactionId != null
      && row.provenance?.evidence === 'td-tfr-reference-pair'
      && row.sourceAccountId === BILLS_ACCOUNT_ID && row.destinationAccountId === DESIGNATED_RESERVE_ID);
  }
  function paydayTransferSurplus(view, plan, asOf, opts) {
    if (!(view.timelineRole === 'past' || view.lookback === true)) return null;
    const day = addDays(view.end, 1);
    if (!day || day < '2026-09-01' || day > asOf) return null;
    const lastDay = addDays(day, PAYDAY_TRANSFER_WINDOW_DAYS);
    const published = (amount, transferDate) => ({ amount, asOf: transferDate, basis: 'posted-payday-transfer', projected: false,
      terms: null, trust: 'calculated' });
    // A different amount alone cannot displace a saved transfer. A complete
    // reread can prove an additional pair alongside every original pair.
    const original = view.capturedClose && view.closeStackSurplus;
    const alreadyPosted = original?.basis === 'posted-payday-transfer';
    if (original && !alreadyPosted && original.basis !== 'period-formula') return null;
    const inWindow = date => typeof date === 'string' && date >= day && date <= lastDay;
    // Match the archive's paydayTransferAmount contract. A date on an
    // estimated planning balance does not prove a transfer.
    const proved = view.capturedClose && inWindow(view.paydayTransferDate) && view.balanceAfterDeductionsTrust === 'calculated'
      && Number.isFinite(view.balanceAfterDeductions) && view.balanceAfterDeductions > 0
      ? published(view.balanceAfterDeductions, view.paydayTransferDate) : null;
    const archivedRevision = proved && Date.parse(view.paydayTransferReadAt) > Date.parse(view.budgetCloseReadAt);
    const saved = alreadyPosted && !archivedRevision ? null : proved;
    const review = opts?.previousBudgetReview, extra = review?.transfer;
    if (alreadyPosted && (!extra || original.trust !== 'calculated' || review.start !== view.start || review.end !== view.end
        || review.originalReadAt !== (view.budgetCloseReadAt ?? view.paydayTransferReadAt)
        || extra.date !== original.asOf || extra.original !== original.amount || !(extra.total > original.amount))) return saved;
    // Only a later qualified observation can replace a sealed result, even if the
    // original had no transfer — and only with an earlier pair or a same-day
    // correction, never with a later pair while the earlier proof stands.
    // An older served record may have only its capture time.
    const sealedAt = view.paydayTransferReadAt ?? (proved ? null : view.capturedClose?.capturedAt);
    if (view.capturedClose && !(Date.parse(opts?.paydayTransferReadAt) > Date.parse(sealedAt))) return saved;
    const window = opts?.currentPeriodActuals?.transactionWindow;
    // A missing posted row could change the earliest sweep or its total.
    if (opts?.currentPeriodActuals?.transactionCoverage !== 'complete') return saved;
    if (!window || window.complete !== true || window.hasMore || window.truncated
        || !(window.startDate <= day && day <= window.endDate)) return saved;
    // Use the ledger's posted movement once. Its pairing already resolves card
    // notes, directions, duplicate identities and conflicting counterparties. Both sides of the Bills-to-savings
    // transfer must be posted and paired (Grok Bot, rule 17): a Bills debit whose receiving side is only inferred
    // from a learned destination (no destination transaction) is not proof of a surplus.
    const paired = paydayPairs(plan, opts).filter(row => inWindow(row.date));
    if (!paired.length) return saved;
    // The earliest move in the window closes the period; a later move in the
    // window cannot replace it, and the window must cover the move's own date.
    const transferDate = paired.reduce((earliest, row) => (row.date < earliest ? row.date : earliest), paired[0].date);
    if (!(window.startDate <= transferDate && transferDate <= window.endDate) || transferDate > asOf) return saved;
    // A retained earlier transfer is already proved: a newer cohort's later
    // in-window pair does not replace it. Only a superseding archive
    // correction moves the proved date; a same-day correction (same date, new
    // amount) and an even earlier pair (the earliest-move rule) still apply.
    if (proved && transferDate > view.paydayTransferDate) return saved;
    const cents = paired.filter(row => row.date === transferDate)
      .reduce((sum, row) => sum + Math.round(row.amount * 100), 0);
    if (alreadyPosted && (transferDate !== extra.date || cents / 100 !== extra.total)) return saved;
    return Number.isSafeInteger(cents) ? published(cents / 100, transferDate) : saved;
  }
  // An overrun belongs to its own category. Explain the higher reserve
  // only when both independent readings agree to the cent. No new limit,
  // no change to the cash walk, and no relabelling of unassigned debits.
  function currentBudgetOverage(view, surplus, displayRows) {
    if (view.role !== 'active' || view.capturedClose || !Array.isArray(view.householdBudget)) return null;
    const hh = view.budgetProgress?.household;
    const reserve = surplus?.terms?.household ?? surplus?.budgetReserve;
    const planned = hh?.planned?.amount, spent = hh?.actual?.amount;
    if (![reserve, planned, spent, view.budgetHold].every(Number.isFinite)
      || planned < 0 || spent < 0 || reserve <= planned || stackCents(view.budgetHold) !== stackCents(reserve)) return null;
    let excess = 0, left = 0;
    // BUD-F defect 1: read the display rows, where eligible Shopping is
    // already folded into Other spending, so it never counts as its own
    // over-limit category. Falls back to the raw rows when no merge ran.
    const rows = Array.isArray(displayRows) && displayRows.length ? displayRows : view.householdBudget;
    for (const row of rows) {
      if (!row || row.informational) continue;
      if (row.withheldReason || !Number.isFinite(row.spent)) return null;
      if (row.overspend != null) {
        if (!Number.isFinite(row.overspend) || row.overspend < 0) return null;
        excess += stackCents(row.overspend);
      }
      if (row.remaining != null) {
        if (!Number.isFinite(row.remaining)) return null;
        // A negative category remainder is already represented by its
        // overspend. Only positive balances are still reserved to spend.
        left += Math.max(0, stackCents(row.remaining));
      }
    }
    const total = stackCents(reserve);
    return Number.isSafeInteger(total) && excess > 0 && total === stackCents(planned) + excess
      && total === stackCents(spent) + left ? excess / 100 : null;
  }

  // Shopping has no separate budget. Keep its purchases reachable in
  // Other spending without recategorizing the ledger or moving a reserve.
  // CORE1-r4 R14 (B2b, owner ruling): the held posted-cash residual already folded into the Budget term is shown, one named row
  // per debit, in Other spending (the ledger payee, else "Transfer"; its date and amount). Display only: Other's hold grows by
  // exactly the residual (reserved in full, never absorbed by a target's room), so the rows' holds sum to the folded term. Only
  // where Stack folds it (a figure hold, no captured close, the held total a figure) and the debits sum to the residual exactly.
  // A finished period whose Budget term is not folded prints the hold itself at the top (stack-waterfall.js). Its list and head hold the
  // same, one Budget total on the page: the debit, a move to the line of credit or between two own accounts, is no spending of it.
  function withUnsortedPostedCash(view, displayRows, surplus) {
    if (view.role !== 'active' && !isStackFigure(surplus?.terms?.household) && !isStackFigure(surplus?.budgetReserve)) return null;
    const held = view.heldOutflowsToConfirm;
    const refs = held?.unexplainedPostedRefs;
    if (!Array.isArray(refs) || !refs.length || view.capturedClose || !isStackFigure(view.budgetHold)
        || !isStackFigure(held.total) || !isStackFigure(held.unexplainedPostedCash) || !(held.unexplainedPostedCash > 0)) return null;
    const total = refs.reduce((sum, ref) => sum + stackCents(ref?.amount), 0);
    if (!Number.isSafeInteger(total) || total !== stackCents(held.unexplainedPostedCash)) return null;
    const recon = Array.isArray(held.recon) ? held.recon : [];
    const lines = refs.map(ref => {
      const src = recon.find(row => row && row.id != null && ref.id != null && String(row.id) === String(ref.id)) || { id: ref.id };
      return { ...src, amount: ref.amount, displayedPayee: src.displayedPayee || src.originalMerchant || 'Transfer',
        atlasRow: 'other-spending', includeReason: 'unsorted-posted-cash', unsortedPostedCash: true };
    });
    const base = Array.isArray(displayRows) ? displayRows : view.householdBudget;
    if (!Array.isArray(base)) return null;
    const other = base.find(row => row?.id === 'other-spending');
    if (other && (other.withheldReason || !Number.isFinite(other.spent) || !Number.isFinite(other.hold))) return null;
    const amount = total / 100;
    const row = other
      ? { ...other, spent: roundCent(other.spent + amount), hold: roundCent(other.hold + amount), recon: [...(other.recon || []), ...lines],
        // CORE1-r4 R17 (O1): "Over" agrees with the shown total (display only; Left stays: the debit is reserved in full).
        ...(Number.isFinite(other.overspend) && Number.isFinite(other.planned)
          ? { overspend: roundCent(Math.max(0, other.spent + amount - other.planned)) } : {}) }
      : { id: 'other-spending', label: 'Other spending', note: 'Not yet assigned to a budget category', monthly: null,
        plannedPayday: null, planned: null, spent: amount, remaining: null, overspend: null, hold: amount,
        needsConfirmation: true, otherSpending: true, projected: false, recon: lines, pendingRecon: [] };
    row.reconMatchesSpent = reconMatchesSpent(row);
    return { rows: other ? base.map(r => (r === other ? row : r)) : base.concat(row), unsorted: { amount, count: lines.length } };
  }

  function budgetListRows(view) {
    const items = view.householdBudget;
    if (!Array.isArray(items)) return null;
    const shopping = items.find(row => row?.id === 'shopping');
    if (!shopping || shopping.planned > 0) return null;
    const rest = items.filter(row => row !== shopping);
    // In a saved close, shopping's spent includes purchases already counted in an allowance (#1760), while its
    // saved hold is what shopping itself counts (the archive does not store the cross-counted portion).
    const rowSpent = row => (view.capturedClose && row?.id === 'shopping' && !(row.planned > 0)
      && Number.isFinite(row.spent) && Number.isFinite(row.hold) ? row.hold : householdRowSpent(row));
    const amount = rowSpent(shopping);
    if (amount === 0 && !shopping.recon?.length && !shopping.groupsToConfirm?.length) return rest;
    const other = rest.find(row => row?.id === 'other-spending');
    const sources = other ? [other, shopping] : [shopping];
    const known = sources.every(row => Number.isFinite(row.spent) && !row.withheldReason);
    // A missing observation cannot create another household category.
    // Keep any supported spending visible without implying a complete sum.
    const observed = sources.filter(row => Number.isFinite(row.spent) && !row.withheldReason);
    const subtotal = roundCent(observed.reduce((sum, row) => sum + rowSpent(row), 0));
    const partial = !known && subtotal !== 0;
    const spent = known || partial ? subtotal : null;
    const planned = other?.planned ?? null;
    const comparable = known && Number.isFinite(planned) && spent !== null && !view.lookback;
    const merged = { ...(other || { trust: shopping.trust, projected: shopping.projected,
      ...(shopping.withheldReason ? { withheldReason: shopping.withheldReason } : {}) }),
      id: 'other-spending', label: partial ? 'Other spending · subtotal' : 'Other spending',
      planned, spent, remaining: comparable ? roundCent(Math.max(0, planned - spent)) : null,
      overspend: comparable ? roundCent(Math.max(0, spent - planned)) : null,
      recon: observed.flatMap(row => row.recon || []), pendingRecon: sources.flatMap(row => row.pendingRecon || []),
      groupsToConfirm: sources.flatMap(row => row.groupsToConfirm || []),
      alsoCounted: sources.flatMap(row => row.alsoCounted || []) };
    if (partial) merged.trust = "estimated";
    merged.reconMatchesSpent = reconMatchesSpent(merged);
    return rest.filter(row => row !== other).concat(merged);
  }

  // A close has no live budgetProgress. Reconcile its own dated category
  // rows to the period total, retaining the saved plan and confidence.
  // A category with no plan (Other spending with no target) is stored with a
  // null plan and 'unavailable' trust: what it spent still counts, and the
  // period's plan is unknown rather than a sum without it.
  function savedBudgetFigures(view, opts) {
    if (!view.capturedClose || view.budgetHoldTrust === 'unavailable' || !Array.isArray(opts?.periodHistory) || !view.householdBudget?.length
        || !Number.isFinite(view.budgetHold)) return null;
    const source = opts.periodHistory.find(record => record?.capturedAt === view.capturedClose.capturedAt
      && record.content?.kind === 'closing' && record.content.period?.start === view.start
      && record.content.period?.end === view.end)?.content.publication?.householdBudget;
    // The rows a late purchase added come after the record's own, and had no plan in it.
    const added = view.householdBudget.slice(view.householdBudget.length - (view.budgetRevision?.added || 0));
    if (!Array.isArray(source) || source.length + added.length !== view.householdBudget.length) return null;
    const seen = new Set();
    let spent = added.reduce((sum, row) => sum + Math.round(row.spent * 100), 0), planned = 0, everyPlan = true, estimate = view.budgetHoldTrust === 'estimated';
    for (const [i, row] of source.entries()) {
      const actual = view.householdBudget[i];
      const unplanned = row?.planned === null && ['calculated', 'estimated', 'unavailable'].includes(row.trust);
      const shoppingFolded = row?.id === 'shopping' && !(row.planned > 0);
      const counted = shoppingFolded ? actual?.hold : actual?.spent;
      if (!row?.id || seen.has(row.id) || row.id !== actual?.id || row.projected || !Number.isFinite(row.spent)
          || !Number.isFinite(actual.spent) || !Number.isFinite(actual.hold)
          || (!shoppingFolded && actual.hold !== actual.spent)
          || !unplanned && (!Number.isFinite(row.planned) || row.planned < 0
            || !['calculated', 'estimated'].includes(row.trust)
            || !['calculated', 'estimated'].includes(row.plannedTrust ?? row.trust))) return null;
      seen.add(row.id);
      everyPlan &&= !unplanned;
      estimate ||= row.trust === 'estimated' || row.plannedTrust === 'estimated';
      spent += Math.round(counted * 100);
      planned += Math.round(row.planned * 100);
    }
    if (!Number.isSafeInteger(planned) || !Number.isSafeInteger(spent) || Math.round(view.budgetHold * 100) !== spent) return null;
    const trust = estimate ? 'estimated' : 'calculated';
    return { actual: { amount: spent / 100, trust },
      planned: everyPlan ? { amount: planned / 100, trust } : { amount: null, trust: 'unavailable' } };
  }

  // A completed period with no saved close and no complete actuals: its own Surplus as last read while it was open, dated and
  // no stronger than estimated (OD-045). An older row of the archive, such as its opening day's, never stands before that reading, and
  // none stands before the reading of its last day: a row made later no longer weighs what the cards were paid, and one
  // that holds only a balance is no Surplus.
  function lastDaySurplus(view, surplus, opts) {
    // A purchase the period had shown is missing from today's ledger: a total worked out without it would be too high.
    const lacking = opts?.closedPeriods?.missing?.end === view.end && opts.closedPeriods.missing.refs?.length > 0;
    const waitingPayment = opts?.closedPeriods?.waitingPaymentFigures?.find(row => row?.end === view.end);
    if (!(view.timelineRole === 'past' || view.lookback === true) || view.savedHistoryUnavailable
        || (view.capturedClose && !(view.capturedClose.closingState === 'provisional' && surplus?.amount === null))
        || (!waitingPayment && !lacking && (surplus?.terms || (surplus?.basis && surplus.basis !== 'last-recorded-snapshot' && !(surplus.asOf <= view.end))))) return surplus;
    const own = (opts?.closedPeriods?.readings || []).find(item => item?.start === view.start && item.end === view.end
      && isStackFigure(item.amount) && (item.asOf === view.end || !(item.asOf < (surplus?.asOf ?? surplus?.recordedBalance?.asOf))));
    if (waitingPayment) {
      // The server has freshly computed this period from the current read
      // plus its private, still-undecided cash holds. A cached figure is
      // never a substitute, and a saved close already took precedence above.
      const { reason, capturedAt, recordedBalance, snapshotBudget, basis, asOf, deductions, unassignedPayments, ...rest } = surplus || {};
      return isStackFigure(waitingPayment.amount) && waitingPayment.terms
        ? { ...rest, amount: waitingPayment.amount, terms: waitingPayment.terms, trust: 'estimated', basis: 'period-formula',
          ...(isStackFigure(waitingPayment.unassignedPayments) && waitingPayment.unassignedPayments > 0 ? { unassignedPayments: waitingPayment.unassignedPayments } : {}) }
        : { amount: null, terms: null, trust: 'unavailable', projected: surplus?.projected === true, reason: STACK_SURPLUS_UNAVAILABLE };
    }
    // With no such reading, the archive's last row of the period, where it says what Budget it set aside.
    const archived = own || surplus?.basis !== 'last-recorded-snapshot' ? null : periodRecordedSnapshotByPeriod.get(view);
    const reads = finishedReads(view, opts);
    // Money that was still pending at that reading (#2781). While it is, or is waited for (`lacking`), it stays off. Then it has posted in
    // this period, and comes off below with what is beyond the Budget, or it has not, and does not stay in this period.
    const settled = !lacking && reads.length && Array.isArray(own?.open) && isStackFigure(own.decided?.amount) && isStackFigure(own.decided.budget)
      && !(currentPeriodActualsPacket(opts)?.transactions || []).some(tx => tx?.pending === true && own.open.includes(tx.coverageRef)
        && !provedPostedPaymentSuccessor(tx, currentPeriodActualsPacket(opts)));
    const row = own ? { ...own, ...(settled ? own.decided : {}) } : isStackFigure(archived?.budget) ? archived : null;
    if (!row && !lacking) return surplus;
    // Purchases that reached the ledger after that reading can exceed the Budget it set aside: what is beyond it comes off (amendment
    // 3.12). So does a card payment nobody named that the reading did not hold yet, once.
    const sum = rows => rows.reduce((total, cents) => total + cents, 0);
    const spent = Math.max(sum((view.householdBudget || []).map(item => (Number.isFinite(item?.spent) ? stackCents(item.spent) : 0))),
      sum([...reads.reduce((rows, read) => laterSpending(rows, read), new Map(reads.flatMap(read => read.rows.map(([id]) => [id, 0])))).values()]));
    const unnamed = Number.isSafeInteger(row?.unnamed) ? Math.max(0, ...reads.map(read => read.unnamed - row.unnamed)) : 0;
    // #2523. So does a payment on a card or the line of credit that a later read has and the reading had not. One already in the reading, or
    // one that repays purchases of the period, takes nothing more.
    const beside = !Number.isSafeInteger(row?.beside) ? 0 : Math.max(0, ...reads.filter(read => Number.isSafeInteger(read.beside))
      .map(read => Math.max(0, sum(read.rows.map(([, cents]) => cents)) - stackCents(row.budget) + row.held) + read.beside - row.beside));
    if (!isStackFigure(row?.budget))
      return { amount: null, terms: null, trust: 'unavailable', projected: surplus?.projected === true, reason: STACK_SURPLUS_UNAVAILABLE,
        ...(surplus?.deductions ? { deductions: surplus.deductions } : {}) };
    const { reason, capturedAt, recordedBalance, snapshotBudget, ...rest } = surplus;
    const extraBudget = Math.max(0, spent - stackCents(row.budget));
    // #2806: the actual retained reading names the folded Budget. Where
    // the later Budget + unnamed-payment proof wins, its own Budget plus
    // the admitted extra is exactly the Budget deduction alongside this
    // dated surplus. A combined beside-payment adjustment or an archive
    // baseline alone cannot establish the split. No surplus amount moves.
    const budget = own && beside <= extraBudget + unnamed ? (stackCents(row.budget) + extraBudget) / 100 : null;
    return { ...rest, terms: null, amount: (stackCents(row.amount) - Math.max(beside, extraBudget + unnamed)) / 100,
      ...(budget === null ? {} : { snapshotBudget: budget }), trust: 'estimated', basis: 'last-recorded-snapshot', asOf: row.asOf };
  }
  // The whole reads of a finished period kept since it ended, oldest first (scripts/closed-period-display.js).
  function finishedReads(view, opts) {
    const kept = (opts?.closedPeriods?.reads || []).find(item => item?.start === view.start && item.end === view.end);
    // A purchase that stopped being spending counts where the close may have had it: it came before the close was read, and no read had
    // missed it by then. Without a close it never does. In doubt it counts, so the period reads too low by it, not too high.
    // Money back that came later the other way round: only where one read had it before the close and one still had it after.
    const close = view.capturedClose ? Date.parse(view.budgetCloseReadAt ?? view.paydayTransferReadAt) : Infinity;
    const asClosed = read => { const rows = new Map(read.rows.map(row => [row[0], row])), still = [], steps = read.totals || [];
      // The amounts of the first read after the close: those before the first change that a read after it saw.
      const after = steps.findIndex(([last]) => Date.parse(last) >= close), step = steps[after < 0 ? steps.length - 1 : Math.max(0, after - 1)];
      const then = close < Infinity && step ? new Map(step[2]) : null;
      for (const [id, cents, stopped, after, last, came, ref] of read.stopped || []) {
        const counts = !(Date.parse(stopped) <= close) && (after === null || (cents < 0 ? Date.parse(came) <= close && close <= Date.parse(last) : !(Date.parse(after) >= close)));
        if (counts !== (after === null)) {
          rows.set(id, [id, (rows.get(id)?.[1] || 0) + (counts ? cents : -cents), rows.get(id)?.[2] || id]);
          if (then && (!counts || Date.parse(stopped) <= Date.parse(step[1]))) then.set(id, (then.get(id) || 0) + (counts ? cents : -cents));
        }
        if (counts) still.push(ref);
      }
      // A late card credit which the existing return rule could assign only to a category has not
      // proved which purchase was refunded, nor put cash back into Bills. Preserve that deduction
      // in the closed reading, including if another spending row arrived at the same time.
      // The last read without this category credit must already be at (or after) the save.
      for (const [id, cents, after, came] of read.lateCategoryCardReturns || []) {
        if (!Number.isSafeInteger(cents) || cents <= 0 || !(Date.parse(after) >= close && Date.parse(came) > close && Date.parse(came) <= Date.parse(read.at))) continue;
        const row = rows.get(id);
        if (row) rows.set(id, [id, row[1] + cents, row[2]]);
        if (then && Date.parse(step?.[1]) >= Date.parse(came) && then.has(id)) then.set(id, then.get(id) + cents);
      }
      return { ...read, rows: [...rows.values()], still, ...(then ? { then: [...then] } : {}) }; };
    return (Array.isArray(kept?.list) ? kept.list : []).filter(read => Array.isArray(read?.rows) && read.asOf > view.end)
      .map(asClosed);
  }
  // Spending by category after a whole read. A read that began with the close itself followed every purchase since ("exact"). Any other has
  // totals only: a purchase that changed category takes its money along, and otherwise no category falls, because a purchase missing from
  // a read, or a payment named since, gives nothing back. A category the read does not have has nothing left in it.
  // `record`: the close's own amounts. What the close had more than the first read after it (`then`, finishedReads) is no change since, and stays: the
  // late rest of a bill (withLateBillRest), which is Other spending in the close and in no category of a read, and a purchase that came or stopped
  // being spending between the reads around the close. So later purchases come off the record, not out of that gap. It can only read lower for it.
  // `rest`: what today's rows say of a bill's late rest, for one that came after the close. It counts once.
  function laterSpending(rows, read, record = null, exact = false, rest = 0, returned = new Map()) {
    const now = new Map(read.rows), then = record && read.then ? new Map(read.then) : null, other = 'other-spending';
    const at = then && !exact ? laterSpending(record, { rows: read.then }) : record;
    const more = id => (then ? Math.max(0, (at.get(id) || 0) - (then.get(id) || 0)) : 0);
    for (const id of then ? record.keys() : []) if (more(id)) now.set(id, (now.get(id) || 0) + more(id));
    if (rest > more(other)) now.set(other, (now.get(other) || 0) + rest - more(other));
    const change = [...rows].reduce((sum, [id, cents]) => sum + (now.get(id) || 0) - cents, 0);
    return new Map([...rows].map(([id, cents]) => [id, exact || change === 0 || now.get(id) > cents ? now.get(id) || 0 : Math.max(now.get(id) || 0, cents - (returned.get(id) || 0))]));
  }
  // #2507. A period that ended and is not saved yet: its own reading has no purchases (current-period-not-observed). The server has followed
  // them since it ended, pending ones included, and the saved close prints the same read (closedCredit). Nothing repaid is a real $0 only
  // where that read has no payment to the card and none without a card; a move of own money is neither (cardPaymentsOnly). Display only; a figure Forecast withholds for anything else stays.
  function finishedCredit(view, credit, opts) {
    const read = finishedReads(view, opts).at(-1), rows = new Map((read?.credit?.rows || []).map(row => [row[0], row]));
    if (!rows.size || !Array.isArray(credit?.lines)) return credit;
    return { ...credit, lines: credit.lines.map(line => {
      const [, paid, bought] = rows.get(line?.id) || [], reasons = line?.spent?.reasons;
      if (!isStackFigure(bought) || line.id === 'heloc' || line.spent?.amount !== null || !reasons?.includes('current-period-not-observed')) return line;
      return { ...line, spent: { amount: bought, trust: 'estimated', reasons: reasons.filter(reason => reason !== 'current-period-not-observed') },
        ...(paid === 0 && read.unnamed === (read.ownMoves || 0) && unprovedZeroOnly(line.paidBack) ? { paidBack: { amount: 0, trust: 'estimated', reasons: [] } } : {}) };
    }) };
  }
  // A saved close keeps no card figure. What each card bought is the latest read's, with the Budget it belongs to. What it was paid back is
  // as the close was saved: a payment named since changes nothing. Where no read is that old: $0 if nothing is paid today, else a dash.
  // (The timer saves before anybody looks. closed-period-display.js then has the reading from before payday, where it proves this.)
  // Its minimums are what its own bill rows asked for, never today's plan, and a dash where they do not say.
  // A swept close's Credit line is the scheduled cash minimums of that close, not a deduction calculated against
  // the current plan. The record contains the bill rows, not a Credit publication. Use their existing classified
  // amounts, and only if the record's household/bill split is qualified and every minimum can be named on one line.
  // This copy is for the finished page alone; it is never read back by a capture or the active period.
  function closedTransferCredit(credit, saved, plan) {
    if (!Array.isArray(credit?.lines)) return credit;
    const own = new Map(), lines = credit.lines, ids = new Set(lines.map(line => line?.id));
    const split = saved && Array.isArray(saved.bills) && ['calculated', 'estimated'].includes(saved.periodBillLoadTrust)
      ? savedHouseholdBills(saved, plan) : null;
    const context = stackBillPartContext(plan), seen = new Set();
    let complete = !!split;
    for (const row of split ? saved.bills : []) {
      if (!row?.id || typeof row.date !== 'string') { complete = false; continue; }
      const key = row.id + '@' + row.date;
      if (seen.has(key)) { complete = false; continue; }
      seen.add(key);
      // The existing saved-Bills classification names the card, but the amount is the archived planned minimum,
      // not the actual debit (which may have been above it), its remaining balance, or a current-plan amount.
      const id = String(row.id).split('#carried@')[0];
      const part = stackBillPartOf({ ...row, id, cashMinimum: context.cashMinimumOf.has(id) }, context);
      if (part?.part !== 'cardMinimum') continue;
      if (!isStackFigure(row.planned) || row.planned < 0) { complete = false; continue; }
      own.set(part.debtId, (own.get(part.debtId) || 0) + stackCents(row.planned));
    }
    const total = [...own.values()].reduce((sum, amount) => sum + amount, 0);
    const qualified = complete && isStackFigure(split.total) && isStackFigure(split.mortgage)
      && ids.size === lines.length && !ids.has(undefined) && !ids.has(null) && Number.isSafeInteger(total)
      && [...own].every(([id, amount]) => ids.has(id) && Number.isSafeInteger(amount) && amount >= 0);
    const figure = amount => qualified ? { amount: amount / 100, trust: saved.periodBillLoadTrust, reasons: [] }
      : { amount: null, trust: 'unavailable', reasons: ['saved-minimums-unavailable'] };
    return { ...credit, lines: lines.map(line => line && { ...line, deduction: figure(own.get(line.id) || 0) }),
      totals: { ...credit.totals, deduction: figure(total) } };
  }
  function closedCredit(view, live, opts, plan) {
    const own = new Map(), known = !!savedHouseholdBills(view, plan, own).listed && view.bills?.length > 0;
    let credit = !Array.isArray(live?.lines) ? live : { ...live,
      lines: live.lines.map(line => line && closedMinimum(line, known ? own.get(line.id) || 0 : null, view.periodBillLoadTrust)) };
    if (view.closeStackSurplus?.basis === 'posted-payday-transfer') credit = closedTransferCredit(credit, savedCloseOf(view, opts), plan);
    const reads = finishedReads(view, opts), sum = read => read.rows.reduce((total, row) => total + row[1], 0);
    if (!reads.length || !Array.isArray(credit?.lines)) return credit;
    const now = reads.reduce((kept, read) => (sum(read) < sum(kept) ? kept : read)).credit;
    const then = reads.flatMap(read => read.paid || []).filter(row => Date.parse(row.at) <= Date.parse(view.capturedClose.capturedAt)).pop()?.back;
    const today = new Map(now.rows.map(row => [row[0], row])), saved = new Map(then?.rows);
    // `early`: what an earlier period had already paid of the minimum. A read from before that was kept has the minimum in its total.
    const asked = ([id, , bought, early]) => Math.max(stackCents(bought), early === undefined ? 0 : (own.get(id) || 0) - stackCents(early));
    const paid = (was, is) => (then ? was ?? null : is === 0 ? 0 : null), total = known ? now.rows.reduce((sum, row) => sum + asked(row), 0) / 100 : null;
    const lines = credit.lines.map(line => {
      const row = today.get(line?.id), back = paid(saved.get(line?.id), row?.[1]), spent = row && known ? asked(row) / 100 : null;
      // The selected close's drawer can name the same total: purchases
      // or the greater amount of its own minimum, never today's card.
      const closedSheet = line?.id === 'heloc' || row && known && asked(row) > stackCents(row[2]) ? 'minimum' : 'spent';
      return line ? { ...line, closedSheet, creditRow: { paid: back, total: spent, held: back === null || spent === null, exact: false } } : line;
    });
    return { ...credit, lines, totals: { ...credit.totals, rowTotals: { paid: paid(then?.paid, now.paid), total },
      rowsLeft: CardPeriodMovement.creditRowsLeft(lines) } };
  }
  // A card's line with its close's own minimum, in cents: 0 when none was due, null when not known. Paid back counts up to it.
  function closedMinimum(line, cents, trust) {
    const was = line.minimum?.amount ?? null, seen = line.minimumPaid?.amount ?? null;
    if (was === null ? !cents : stackCents(was) === cents) return line;
    const paid = cents && seen !== null ? Math.min(cents, stackCents(Math.max(seen, line.paidBack?.amount || 0))) : null;
    const figure = value => (value !== null ? { amount: value / 100, trust: trust || 'estimated', reasons: [] }
      : { amount: null, trust: 'unavailable', reasons: [cents === 0 ? 'no-minimum-due-in-period' : 'minimum-amount-unqualified'] });
    return { ...line, minimum: figure(cents || null), minimumPaid: figure(paid), minimumRemainder: figure(paid === null ? null : cents - paid),
      minimumCovered: { ...figure(paid), value: paid === null ? 'unknown' : paid === cents } };
  }
  // Apply a proved difference only to this read of the closed Budget.
  // The archive, bank balances, live period and cash walk remain unchanged.
  const revisedBeside = new WeakMap();
  function revisedBudget(view, saved, opts, asOf, plan) {
    const own = row => row?.start === view.start && row.end === view.end;
    const fresh = own(opts?.previousBudgetReview) ? opts.previousBudgetReview : null;
    const proof = fresh || (opts?.closedPeriods?.reviews || []).find(own), reads = finishedReads(view, opts);
    const closeReadAt = view.budgetCloseReadAt ?? view.paydayTransferReadAt;
    const proved = !!proof && Array.isArray(proof.rows) && proof.originalReadAt === closeReadAt
      && !(fresh && !(Date.parse(opts.paydayTransferReadAt) > Date.parse(proof.originalReadAt)));
    if (!view.capturedClose || !(proved || reads.length) || opts.periodHistoryStatus?.status === 'unavailable'
        || !Array.isArray(view.householdBudget) || !Number.isFinite(view.budgetHold)
        || !Number.isFinite(saved?.amount) || !['period-formula', 'posted-payday-transfer', 'last-recorded-snapshot'].includes(saved.basis)) return null;
    const rows = [], changes = new Map();
    let delta = 0, latest = '';
    for (const item of proved ? proof.rows : []) {
      if (!item || typeof item.id !== 'string' || changes.has(item.id) || !savingsDate(item.asOf)
          || item.asOf <= view.end || item.asOf > asOf || !Number.isFinite(item.spent) || item.spent < 0) return null;
      const matches = view.householdBudget.filter(row => row?.id === item.id);
      const old = matches[0];
      if (matches.length !== 1 || !Number.isFinite(old.spent) || old.spent !== old.hold
          || old.spent !== item.original || old.planned !== item.planned || old.projected) continue;
      changes.set(item.id, item.spent);
      delta += Math.round(item.spent * 100) - Math.round(old.spent * 100);
      rows.push({ label: old.label || old.id, original: old.spent });
      if (item.asOf > latest) latest = item.asOf;
    }
    // Amendment 3.12: the whole read kept since the period ended, compared with the record itself.
    const counted = view.householdBudget.filter(row => row && !row.informational), late = [];
    const before = new Map(counted.filter(row => Number.isFinite(row.spent) && row.spent === row.hold && !row.projected)
      .map(row => [row.id, Math.round((changes.get(row.id) ?? row.spent) * 100)]));
    const record = new Map(counted.filter(row => Number.isFinite(row.spent)).map(row => [row.id, Math.round(row.spent * 100)]));
    // The rest of bills of earlier periods, paid in this one, as far as the read does not count it: a payment above the plan it knows itself
    // (`beyond`), and one that only got its bill's name after the close is still in it.
    const still = new Set(reads.flatMap(read => read.still || []));
    const rest = Math.max(0, (currentPeriodActualsPacket(opts)?.transactions || []).filter(tx => tx?.beyondLateBill && tx.date >= view.start && tx.date <= view.end && !still.has(tx.coverageRef))
      .reduce((sum, tx) => sum + stackCents(tx.amount), 0) - (reads.at(-1)?.beyond || 0));
    // All of a category the record has no row for is late: too much at most, where the record's Budget held some of it without a row.
    const labels = new Map(reads.flatMap(read => read.rows.map(([id, , label]) => [id, label || id])));
    // #2787: the first read after a timer's save may be the only reading of an intermediate category.
    for (const read of reads) for (const [id] of read.then || []) if (!labels.has(id)) labels.set(id, id === 'other-spending' ? 'Other spending' : id);
    if (rest && !labels.has('other-spending')) labels.set('other-spending', 'Other spending');
    for (const id of labels.keys()) if (!counted.some(row => row.id === id)) { before.set(id, 0); record.set(id, 0); }
    const whole = reads.filter(read => read.asOf <= asOf);
    const closeAt = Date.parse(closeReadAt), afterReturn = read => {
      const result = new Map(), accounts = new Set();
      for (const [id, account, cents, after, came] of read.lateCardReturns || []) {
        if (!(Number.isSafeInteger(cents) && cents > 0 && Date.parse(after) >= closeAt && Date.parse(came) > closeAt && Date.parse(came) <= Date.parse(read.at))) continue;
        result.set(id, (result.get(id) || 0) + cents); accounts.add(account);
      }
      return { result, accounts };
    };
    // The close's own archived Credit and held-cash terms are already published by savedLinesTaken. The whole read's existing canonical
    // beside term moves money from the refunded purchase to the repayment. Compare only where the same card payments are proved at the
    // first read and now, the late return is separately observed, and the other held terms are unchanged. No new Surplus formula.
    const last = whole.at(-1), refund = last ? afterReturn(last) : { result: new Map(), accounts: new Set() };
    const archived = savedLinesTaken(savedCloseOf(view, opts), plan), firstPaid = last?.paid?.find(row => Date.parse(row.at) <= closeAt)?.back;
    const paid = new Map(last?.credit?.rows?.map(([id, amount]) => [id, amount]) || []), first = new Map(firstPaid?.rows || []);
    const samePaid = firstPaid && Number.isFinite(firstPaid.paid) && firstPaid.paid === last.credit.paid && paid.size === first.size
      && [...paid].every(([id, amount]) => Number.isFinite(amount) && amount === first.get(id));
    const refundCents = [...refund.result.values()].reduce((sum, cents) => sum + cents, 0);
    const payDownNow = new Map(last?.besidePayDown || []), payDownThen = new Map(last?.basePayDown || []);
    const qualifiedAllocation = Array.isArray(last?.besidePayDown) && Array.isArray(last?.basePayDown) && Date.parse(last.base) <= closeAt
      && last.baseBeside === archived.credit && [...new Set([...payDownNow.keys(), ...payDownThen.keys()])].every(id => refund.accounts.has(id) || (payDownNow.get(id) || 0) === (payDownThen.get(id) || 0));
    const paidChange = [...refund.accounts].reduce((sum, id) => sum + (payDownNow.get(id) || 0) - (payDownThen.get(id) || 0), 0);
    const beside = refundCents && samePaid && qualifiedAllocation && archived.credit !== null && archived.held === 0 && last.unnamed === 0
      && [...refund.accounts].every(id => (paid.get(id) || 0) > 0) && Number.isSafeInteger(last.beside) && last.besideHeld === 0 && last.besideCurrent === last.beside && Number.isSafeInteger(paidChange) && paidChange === last.beside - archived.credit
      ? Math.max(0, Math.min(refundCents, paidChange)) : 0;
    for (const [id, cents] of whole.reduce((rows, read) => laterSpending(rows, read, record, read.base === closeReadAt, rest, afterReturn(read).result), before)) {
      if (cents === before.get(id)) continue;
      const old = counted.find(row => row.id === id) || { id, label: labels.get(id), planned: null, trust: 'unavailable', spent: 0, hold: 0 };
      if (!counted.includes(old)) late.push(old);
      if (!changes.has(id)) rows.push({ label: old.label || old.id, original: old.spent });
      changes.set(id, cents / 100);
      delta += cents - before.get(id);
      latest = whole.at(-1).asOf;
    }
    const budget = Math.round(view.budgetHold * 100) + delta;
    if ((!rows.length && !beside) || !Number.isSafeInteger(budget) || budget < 0) return null;
    view.budgetRevision = { originalBudget: view.budgetHold, rows, asOf: latest || last?.asOf, ...(late.length ? { added: late.length } : {}) };
    view.householdBudget = view.householdBudget.concat(late).map(row => changes.has(row?.id)
      ? { ...row, spent: changes.get(row.id), hold: changes.get(row.id) } : row);
    view.budgetHold = budget / 100;
    if (saved.basis !== 'period-formula') return saved;
    if (beside) revisedBeside.set(view, beside);
    return { ...saved, amount: (Math.round(saved.amount * 100) - delta - beside) / 100, asOf: latest || last?.asOf };
  }

  // CORE1-r4 R43 (TL item 2): the posted held cash, in dollars, when the held term is Unavailable because the card-minimum owner cannot
  // be read (null otherwise). Read only where a Surplus household term counts the residual.
  function ownerUnreadableResidual(view) {
    const cents = view?.heldOutflowsToConfirm && view.heldOutflowsToConfirm.total == null
      ? lookup.heldOwnerUnreadableResidualByPeriod?.get(view) : undefined;
    return Number.isSafeInteger(cents) && cents >= 0 ? cents / 100 : null;
  }
  function stackSurplus(view, bills, planTerms, payDownCents = 0, pendingPageEstimate = false) {
    const projected = view.evidenceState === 'projected';
    // OD-099: a saved close reads the exact surplus it saved, never a rebuild and never Balance After Deductions. A close
    // with none (every legacy close) leaves it unavailable. Its saved tag is read as saved, never stronger.
    if (view.capturedClose) {
      const kept = view.closeStackSurplus;
      if (kept && isStackFigure(kept.amount) && (kept.trust === 'calculated' || kept.trust === 'estimated')
          && typeof kept.basis === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(kept.asOf)) {
        return { amount: kept.amount, terms: null, trust: kept.trust, projected: false, basis: kept.basis, asOf: kept.asOf };
      }
      return { amount: null, terms: null, trust: 'unavailable', projected: false, reason: STACK_SURPLUS_UNAVAILABLE };
    }
    const lagged = laggedPeriodTerms.get(view);
    const terms = lagged || planTerms || view.predictedEndingBalanceTerms;
    const item = terms && isStackFigure(terms.savingsItemSpending) ? terms.savingsItemSpending : 0;
    const unexplained = view.heldOutflowsToConfirm?.unexplainedPostedCash ?? ownerUnreadableResidual(view) ?? 0;
    const { mortgage, cardMinimums, other } = bills || {};
    const known = isStackFigure(view.incomeTotal) && isStackFigure(view.budgetHold)
      && isStackFigure(other) && isStackFigure(mortgage) && Array.isArray(cardMinimums)
      && isStackFigure(lagged?.balanceAfterDeductions ?? planTerms?.balanceAfterDeductions ?? view.balanceAfterDeductions) && isStackFigure(unexplained) && unexplained >= 0
      && !!terms && view.operatingPlanUnavailable !== true;
    const historical = (view.timelineRole === 'past' || view.lookback === true) && !view.capturedClose;
    const snapshot = historical ? periodRecordedSnapshotByPeriod.get(view) : undefined;
    // A completed period's latest recorded snapshot: dated, at most estimated, no formula (Dale 2026-12-01, OD-045).
    const recorded = extra => snapshot?.balanceOnly
      ? { amount: null, terms: null, trust: 'unavailable', projected, reason: STACK_SURPLUS_UNAVAILABLE,
        recordedBalance: { amount: snapshot.amount, trust: snapshot.trust, asOf: snapshot.asOf }, ...extra }
      : ({ amount: snapshot ? snapshot.amount : null, terms: null,
      trust: snapshot ? snapshot.trust : 'unavailable', projected,
      ...(snapshot ? { basis: 'last-recorded-snapshot', asOf: snapshot.asOf, capturedAt: snapshot.capturedAt }
        : { reason: STACK_SURPLUS_UNAVAILABLE }), ...extra });
    const budgetToConfirm = view.budgetHoldStatus === 'to-confirm' && view.budgetHold == null
      && isStackFigure(view.incomeTotal) && isStackFigure(other) && isStackFigure(mortgage)
      && Array.isArray(cardMinimums) && isStackFigure(unexplained) && unexplained >= 0
      && view.operatingPlanUnavailable !== true;
    // OD-095: the folded Budget figure — the hold plus the held posted-cash residual.
    // It is computable whenever the hold is a figure and the held computation itself
    // completed: the held publication is absent (nothing is held, so the residual is
    // zero) or its total is a figure (absent unexplainedPostedCash then means a zero
    // residual). When the held total is unknown the residual is unknown too, and no
    // folded figure exists — an unknown residual never becomes 0 inside one. A surplus
    // withheld for an unrelated gap still carries the folded figure as budgetReserve,
    // so the two Budget readings (the waterfall line and the Budget card's reserve
    // row) print it instead of losing the residual; a captured close is excepted — it
    // keeps reading its captured hold, as recorded figures do.
    const foldedHousehold = isStackFigure(view.budgetHold) && !view.capturedClose
      && (view.heldOutflowsToConfirm == null || isStackFigure(view.heldOutflowsToConfirm.total))
      && isStackFigure(unexplained) && unexplained >= 0
      ? (stackCents(view.budgetHold) + stackCents(unexplained)) / 100 : null;
    if (!known) {
      // A missing historical paycheque cannot erase a separately proved
      // set of card minimums. Keep the deduction without a Surplus formula.
      if (historical && view.operatingPlanUnavailable !== true && !isStackFigure(view.incomeTotal)
          && Array.isArray(cardMinimums) && cardMinimums.length
          && cardMinimums.every(card => isStackFigure(card?.amount))) {
        return recorded({ deductions: {
          credit: cardMinimums.reduce((sum, card) => sum + stackCents(card.amount), 0) / 100,
        } });
      }
      // SEAM1-r2 D5 (Manual p.8; Amendments 3.1-1, 3.1-2): a budget target never set from any source leaves the
      // Budget deduction, and so the exact Surplus, unresolved. Only figures that contain it are withheld: the Credit
      // deduction does not contain it and stays published (as a closing-formula-free deduction), and the reason
      // names each category to set, in plain words.
      const missingTargets = !historical && view.role === 'active' && !view.capturedClose && !isStackFigure(view.budgetHold)
        && Array.isArray(view.householdBudget)
        ? view.householdBudget.filter(row => row && row.targetMissing === true && row.label).map(row => String(row.label)) : [];
      const ownCredit = missingTargets.length ? periodCardCreditByPeriod.get(view) : null;
      const missingCreditCents = !missingTargets.length ? null
        : ownCredit && ownCredit.adjusts && Number.isSafeInteger(ownCredit.creditCents) ? ownCredit.creditCents
        : Array.isArray(cardMinimums) && cardMinimums.every(card => isStackFigure(card?.amount))
          ? cardMinimums.reduce((sum, card) => sum + stackCents(card.amount), 0) : null;
      return historical ? recorded() : { amount: null, terms: null, trust: 'unavailable', projected,
        ...(foldedHousehold !== null ? { budgetReserve: foldedHousehold } : {}),
        ...(budgetToConfirm ? { status: 'to-confirm' } : {}),
        ...(missingTargets.length ? { budgetTargetMissing: missingTargets,
          ...(missingCreditCents !== null ? { deductions: { credit: missingCreditCents / 100 } } : {}) } : {}),
        reason: missingTargets.length ? 'Budget target missing for ' + missingTargets.join(', ') + '.' : STACK_SURPLUS_UNAVAILABLE };
    }
    // Credit uses the same deduction as Balance After Deductions when the
    // period uses card targets (desk ruling (E)). Other periods use minimums.
    const own = periodCardCreditByPeriod.get(view);
    const creditCents = own && own.adjusts && Number.isSafeInteger(own.creditCents) ? own.creditCents + payDownCents
      : cardMinimums.reduce((sum, card) => sum + stackCents(card.amount), 0);
    const billCents = stackCents(other) + stackCents(mortgage) + creditCents;
    const historicalUnproved = historical && !historicalStackSurplusKnown(view, billCents);
    if (historicalUnproved && !pendingPageEstimate) {
      // Unsupported rebuild: never today's plan as history (#1704), never blank when something was recorded. The
      // separately supported deductions stay published for the waterfall's Credit and Savings lines.
      return recorded({ deductions: {
        credit: creditCents / 100,
        ...(item > 0 ? { savingsItemSpending: roundCent(item), savingsItemSpendingTrust: view.balanceAfterDeductionsTrust || 'calculated' } : {}),
      } });
    }
    const offset = historical ? (own?.closedMinimumOffset || 0) - payDownCents : 0;
    const cents = stackCents(view.incomeTotal) - billCents + offset - stackCents(view.budgetHold) - stackCents(item);
    return {
      amount: (cents - stackCents(unexplained)) / 100,
      // OD-095: the held posted-cash residual is counted in the household term, not
      // published as its own term — the waterfall's Budget line carries it, and the
      // amount above subtracts the same cents either way, so the surplus never moves.
      terms: { income: roundCent(view.incomeTotal), bills: other,
        household: (stackCents(view.budgetHold) + stackCents(unexplained)) / 100,
        mortgage, credit: (creditCents - offset) / 100,
        ...(item > 0 ? { savingsItemSpending: roundCent(item) } : {}) },
      trust: lagged || planTerms ? 'estimated' : view.balanceAfterDeductionsTrust || 'calculated',
      ...(historicalUnproved ? { trust: 'estimated' } : {}),
      projected,
    };
  }
  // A1 (lead ruling F5): Dale's income + Amanda's income + Other income =
  // Total income. Each line sums the same per-row contribution as incomeTotal
  // (calendarIncomeContribution); 'named' streams count as Other. Each line
  // carries the trust its own rows earn, by the incomeTrust rule. The lines
  // must sum to incomeTotal to the cent; a withheld total, a row without an
  // income class, or a split that does not sum withholds every line: never
  // guessed, never zero.
  const STACK_INCOME_LINE = Object.freeze({ dale: 'dale', amanda: 'amanda', other: 'other', named: 'other' });
  // The one selection of which published line an income row belongs to: the Other income line's rows are exactly the rows
  // for which this returns 'other', for the published amount, its receipt list and the receipt-name scope alike.
  const incomeLineOf = row => (row && Object.hasOwn(STACK_INCOME_LINE, row.incomeClass) ? STACK_INCOME_LINE[row.incomeClass] : null);
  // The Bills account stack card (Dale's decision recorded on #821; lead brief #1620 7181064255). Forecast's projection
  // of the active pay period's Bills account reading and its own ledger transactions: nothing is matched or paired here
  // (rule 17), and the page prints these fields as given.
  //   now           the Bills reading (observedCash and its date), or null with the reason when the reading is missing,
  //                 misaligned, has no chequing observation (billsAccountReadingByPublication), has incomplete posted
  //                 coverage through as-of, or the current plan is untrusted (stale);
  //   transactions  only the Bills account's own ledger transactions for the current pay period (posted debits, posted
  //                 credits, pending rows, transfers), newest first, from the packet Forecast already holds; null when
  //                 the packet or period coverage is unreadable.
  const BILLS_READING_ISSUES = new Set(['bills-cash-unavailable', 'cash-observation-misaligned', 'operating-plan-unavailable',
    'posted-window-incomplete']);
  function stackBillsAccount(view, credit, opts) {
    const pub = view && view.billsAccountPeriodBalance;
    if (view.role !== 'active' || !pub || pub.source !== 'Forecast.billsAccountPeriodBalance'
      || pub.accountId !== BILLS_ACCOUNT_ID) return null;
    const finite = value => typeof value === 'number' && Number.isFinite(value);
    // The reading is gated on the reading alone (lead ruling on #1627, 2026-11-24: the bank balance is still true when
    // the close is withheld for another reason; Dale asked for "just the now number"); the list gate below is independent of this reading.
    // #2433: Forecast attests (outsideOmission) that the only omitted rows are proved to sit outside Bills and that no newer posted Bills
    // movement is missing from the dated balance; then, and only then, the posted-window issue alone does not withhold the reading.
    // The attestation never reaches the list gate or any other figure: those keep the publication's own issues.
    const record = billsAccountReadingByPublication.get(pub) || {};
    const outsideProved = !!record.outsideOmission && record.outsideOmission.newerMovements === false;
    const readingIssue = (pub.issues || []).find(row => row && BILLS_READING_ISSUES.has(row.code)
      && !(outsideProved && row.code === 'posted-window-incomplete')
      && !(record.datedReading && row.code === 'bills-cash-unavailable'));
    // Fail closed: a publication that has no record (a copy, a saved close) or no chequing observation has no reading.
    const observed = record.observed === true;
    const now = !readingIssue && observed && finite(pub.observedCash) && pub.observedAsOf
      ? { amount: pub.observedCash, asOf: pub.observedAsOf, trust: 'estimated', reason: null }
      : { amount: null, asOf: null, trust: 'unavailable',
        reason: readingIssue ? readingIssue.message : observed ? 'A dated posted Bills account balance is unavailable.'
          : 'No bank reading of the Bills account is available.' };
    const selectedReading = !readingIssue && record.datedReading
      ? { ...record.datedReading, trust: 'estimated', reason: null, dateStale: true }
      : now;
    const ledger = billsAccountTransactionsByPublication.get(pub);
    const ready = !!ledger && ledger.status === 'ready' && Array.isArray(ledger.transactions);
    const reason = ready ? null : (ledger && ledger.reason) || 'Bills account transactions are unavailable.';
    // A payment without a name reads the card that Credit counts it to, and no other (#2806).
    const counted = ready && typeof CardPeriodMovement?.countedCards === 'function' ? CardPeriodMovement.countedCards(credit) : null;
    const cardOf = new Map(counted?.size ? (currentPeriodActualsPacket(opts)?.transactions || []).filter(tx => tx && counted.get(tx.coverageRef))
      .map(tx => [String(tx.id), counted.get(tx.coverageRef)]) : []);
    return {
      status: ready ? 'ready' : 'unavailable',
      reason,
      now: selectedReading,
      transactions: ready ? ledger.transactions.map(row => ({ ...row, ...(row.unnamed && row.direction === 'out' && cardOf.has(row.id) ? { cardId: cardOf.get(row.id) } : {}) })) : null,
    };
  }
  // Receipt-only identity for the Other income list (display only). The projection is a list of {id, name?, note?} built by the
  // observer from Forecast's own Other income classification; it is never read from a transaction row. A counted receipt takes
  // identity only by its one transaction id, only when that id appears once in the projection, and never for a held row.
  function receiptProjection(list) {
    const projected = new Map(), duplicated = new Set();
    for (const entry of Array.isArray(list) ? list : []) {
      if (!entry || typeof entry.id !== 'string') continue;
      if (projected.has(entry.id)) duplicated.add(entry.id); else projected.set(entry.id, entry);
    }
    return { projected, duplicated };
  }
  function receiptTxId(row) {
    return Array.isArray(row && row.recon) && row.recon.length === 1 && row.recon[0] && typeof row.recon[0].id === 'string'
      ? row.recon[0].id : null;
  }
  // The one join: which of the Other income line's rows take identity. A row is joined only when it is counted (not held), its one
  // transaction id appears on exactly one counted row of the line and once in the projection. Used by the published receipt list
  // and by the delivery scope, so a receipt's membership is decided in one place.
  function joinReceipts(rows, projection) {
    const counts = new Map();
    for (const row of rows) {
      if (!row || row.toConfirm === true) continue;
      const id = receiptTxId(row);
      if (id) counts.set(id, (counts.get(id) || 0) + 1);
    }
    const joined = new Map();
    for (const row of rows) {
      if (!row || row.toConfirm === true) continue;
      const id = receiptTxId(row);
      if (!id || counts.get(id) !== 1 || projection.duplicated.has(id)) continue;
      const entry = projection.projected.get(id);
      if (entry) joined.set(row, entry);
    }
    return joined;
  }
  function boundReceiptText(value) {
    const chars = Array.from(String(typeof value === 'string' ? value : '')
      .replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim());
    return chars.length <= 60 ? chars.join('') : chars.slice(0, 59).join('').trimEnd() + '\u2026';
  }
  // The final, uniquely joined current counted receipts: the observer's candidate list intersected, through the same selection and
  // join the published list uses, with the current period's Other income line (its list published). Only these entries may be
  // delivered; a held, unmatched, duplicated or uncounted candidate is dropped before anything is served.
  // `finished`: the same selection for the periods that are over and not read from a saved close. Their list carries the receipt's id
  // (stackIncome), and the page alone puts the name to it: no name of theirs is an input to Forecast.
  function otherIncomeReceiptScope(result, list, finished = false) {
    const views = (result && Array.isArray(result.payPeriodViews) ? result.payPeriodViews : []).filter(Boolean);
    if (finished) return views.filter(view => view.lookback === true && !view.capturedClose).flatMap(view => receiptScopeOf(view, list));
    return receiptScopeOf(views.find(view => view.timelineRole === 'current' || view.role === 'active'), list);
  }
  function receiptScopeOf(view, list) {
    const projection = receiptProjection(list);
    const other = view && view.stackSummary && view.stackSummary.income && view.stackSummary.income.other;
    if (!other || !Array.isArray(other.items)) return [];
    const rows = (Array.isArray(view.income) ? view.income : []).filter(row => incomeLineOf(row) === 'other');
    const out = [];
    for (const [row, entry] of joinReceipts(rows, projection)) {
      const name = boundReceiptText(entry.name), note = boundReceiptText(entry.note);
      if (name || note) out.push({ id: receiptTxId(row), ...(name ? { name } : {}), ...(note ? { note } : {}) });
    }
    return out;
  }
  // The record a saved close was printed from, or null when it is not exactly one.
  function savedCloseOf(view, opts) {
    const own = view.capturedClose?.source === 'period-history' && Array.isArray(opts?.periodHistory) ? opts.periodHistory.filter(record =>
      record?.capturedAt === view.capturedClose.capturedAt && record.content?.kind === 'closing'
      && record.content.period?.start === view.start && record.content.period?.end === view.end) : [];
    return own.length === 1 ? own[0].content.publication || null : null;
  }
  // What a saved close took off, for the page's Budget and Credit lines (#2806). Budget: its hold and the posted money held beside it. Credit is
  // the one line a record does not keep. It is what its other lines leave of the Surplus it saved, where every one of them is there and
  // stands the same in each place the record has it, and where it can be Credit: at least what the cards were paid beyond their minimums, at
  // most the minimums as well (one that repaid purchases came off with them). Otherwise nothing, and the line keeps its pair. Display only.
  function savedLinesTaken(saved, plan) {
    const terms = saved?.predictedEndingBalanceTerms, surplus = saved?.closeStackSurplus, minimums = new Map(), none = { held: 0, credit: null };
    const same = (...values) => values.every(value => isStackFigure(value) && stackCents(value) === stackCents(values[0]));
    if (terms?.closes !== true || surplus?.basis !== 'period-formula') return none;
    const held = stackCents(terms.heldOutflowSpending || 0), beyond = stackCents(terms.manualCardPaymentBeyondMinimum || 0);
    const { total, mortgage } = savedHouseholdBills(saved, plan, minimums), most = [...minimums.values()].reduce((sum, cents) => sum + cents, beyond);
    const savings = terms.savingsItemSpending ?? 0;
    if (!isStackFigure(savings) || savings < 0 || !savedIncomeLines(saved) || !same(terms.periodIncome, saved.incomeTotal) || !same(terms.householdBudgetHold, saved.budgetHold)
        || !same(terms.balanceAfterDeductions, surplus.amount) || !same(terms.assignedBills, saved.periodBillLoad) || !isStackFigure(total) || !isStackFigure(mortgage)
        || stackCents(total) + stackCents(mortgage) + most - beyond !== stackCents(terms.assignedBills)) return { held, credit: null };
    // A positive Savings-item term is already in the existing archive
    // schema. Do not permit it to masquerade as Credit. Require the whole
    // saved equation to agree, not just the record's closes flag; an extra
    // charge inserted without updating its saved balance is no proof.
    const savingsItem = stackCents(savings);
    if (savingsItem && (stackCents(terms.periodIncome) - stackCents(terms.assignedBills) - stackCents(terms.householdBudgetHold) - held
        - savingsItem - beyond - stackCents(terms.cardRepaymentAdjustment || 0) !== stackCents(terms.balanceAfterDeductions))) return { held, credit: null };
    const credit = stackCents(terms.periodIncome) - stackCents(total) - stackCents(mortgage) - stackCents(terms.householdBudgetHold) - held - savingsItem - stackCents(surplus.amount);
    return { held, credit: credit >= beyond && credit <= most ? credit : null, savingsItem };
  }
  // Whose income a saved close holds, as the record has it: each planned pay by its own saved id and name, everything else in its saved
  // other income. Today's plan is not asked, so a pay renamed, re-classed or taken out of it since changes nothing here. Nothing where
  // the three do not add up to the saved total to the cent.
  function savedIncomeLines(saved) {
    const trust = saved?.incomeTrust;
    if (!Array.isArray(saved?.income) || !isStackFigure(saved.incomeTotal) || !isStackFigure(saved.otherIncome?.amount)
        || !['calculated', 'estimated'].includes(trust)) return null;
    const cents = { dale: 0, amanda: 0, other: stackCents(saved.otherIncome.amount) };
    for (const row of saved.income) {
      if (row?.otherIncome === true) continue; // in the saved other income already
      if (!row?.id) return null;
      cents[STACK_INCOME_LINE[incomeClassOfStream({ id: row.id, label: row.label })]] += stackCents(calendarIncomeContribution(row));
    }
    if (cents.dale + cents.amanda + cents.other !== stackCents(saved.incomeTotal)) return null;
    const line = value => ({ amount: value / 100, trust });
    return { dale: line(cents.dale), amanda: line(cents.amanda), other: line(cents.other), total: line(stackCents(saved.incomeTotal)) };
  }
  function stackIncome(view, opts) {
    const total = view.incomeTotal;
    const withheld = reason => ({ dale: { amount: null, trust: 'unavailable', reason },
      amanda: { amount: null, trust: 'unavailable', reason }, other: { amount: null, trust: 'unavailable', reason },
      total: { amount: null, trust: 'unavailable', reason } });
    if (typeof total !== 'number' || !Number.isFinite(total)) {
      return withheld(typeof view.incomeUnavailableReason === 'string' ? view.incomeUnavailableReason
        : 'Period income is not published for this pay period.');
    }
    // A saved close keeps each planned pay under its own id, and the other income in one amount. Its lines are read from that
    // record alone (savedIncomeLines, #2742), never allocated by today's classification: the class on the view's rows is
    // borrowed from today's plan. Where the record does not say, the lines are withheld with a reason beside its saved total.
    if (view.capturedClose) {
      const own = savedIncomeLines(savedCloseOf(view, opts));
      if (own) return own;
      const reason = 'A saved pay period keeps its income total, not whose income it was, so the split is not published.';
      const line = { amount: null, trust: 'unavailable', reason };
      return { dale: { ...line }, amanda: { ...line }, other: { ...line },
        total: { amount: total, trust: Object.hasOwn({ calculated: 1, estimated: 1, unavailable: 1 }, view.incomeTrust)
          ? view.incomeTrust : 'unavailable' } };
    }
    const lines = { dale: [], amanda: [], other: [] };
    for (const row of Array.isArray(view.income) ? view.income : []) {
      const line = incomeLineOf(row);
      if (!line) return withheld('An income row in this pay period has no income class, so the split is not published.');
      lines[line].push(row);
    }
    // A period-level demotion of incomeTrust reaches every line, so no line
    // reads more certain than the period allows: a later period estimated
    // because today's cash is unconfirmed (estimateUnconfirmedOpeningPeriod,
    // OD-022) is named by its own marker, whatever its rows earn; any other
    // demotion of the total beyond what its rows earn caps the lines too. A
    // total that is estimated only because one line is leaves the other
    // lines their own.
    const TRUST_RANK = { calculated: 0, estimated: 1, unavailable: 2 };
    const totalTrust = Object.hasOwn(TRUST_RANK, view.incomeTrust) ? view.incomeTrust : 'unavailable';
    const allRows = [...lines.dale, ...lines.amanda, ...lines.other];
    let rowsTrust = periodWaterfallTotalTrust(allRows, total, row => row.amount);
    if (view.lookback === true && rowsTrust === 'calculated' && allRows.some(historicalIncomeRowUnproven)) rowsTrust = 'estimated';
    const periodCap = TRUST_RANK[totalTrust] > (TRUST_RANK[rowsTrust] ?? 2) ? totalTrust
      : view.currentCashUnconfirmed && view.currentCashUnconfirmed.status === 'estimated' && totalTrust !== 'calculated'
        ? totalTrust : null;
    const out = {};
    let cents = 0;
    for (const line of ['dale', 'amanda', 'other']) {
      const amount = roundCent(lines[line].reduce((sum, row) => sum + calendarIncomeContribution(row), 0));
      let trust = periodWaterfallTotalTrust(lines[line], amount, row => row.amount);
      if (view.lookback === true && trust === 'calculated' && lines[line].some(historicalIncomeRowUnproven)) trust = 'estimated';
      if (periodCap && TRUST_RANK[periodCap] > (TRUST_RANK[trust] ?? 2)) trust = periodCap;
      const unassignedPayroll = amount === 0 && lines[line].some(row =>
        row.toConfirm === true && row.notReliedUponReason === 'unassigned-posted-payroll-receipt');
      const uncertainPay = lines[line].some(row => row.depositStatus === 'to-confirm' && row.actual == null);
      out[line] = unassignedPayroll
        ? { amount: null, trust: 'unavailable', reason: 'The posted deposit has no confirmed payroll occurrence.' }
        : { amount, trust };
      if (uncertainPay) out[line].depositStatus = 'to-confirm';
      cents += Math.round(amount * 100);
    }
    if (cents !== Math.round(total * 100)) {
      return withheld('The income split does not sum to the published period income, so it is not published.');
    }
    out.total = { amount: total, trust: totalTrust };
    // Other income's receipt list: display only, from the same classed rows and the same per-row
    // contribution the line above sums. A held row (To confirm) counts nothing, so it publishes
    // counted: null, never a zero or an uncounted amount. The name is the ledger's displayed payee or
    // original merchant, omitted when the ledger gives none; the note is the sanitized item line. If the
    // counted entries do not sum, in cents, to the published line, the detail is withheld and the line stays.
    if (lines.other.length) {
      // Identity comes only from the receipt-only projection (see receiptJoin): never from the transaction row.
      const projection = receiptProjection(opts && opts.otherIncomeReceipts);
      const joined = joinReceipts(lines.other, projection);
      const items = lines.other.map(row => {
        const held = row.toConfirm === true;
        const identity = joined.get(row) || null;
        const stream = !held && row.incomeClass === 'named' && !row.otherIncome ? boundReceiptText(row.label) : '';
        const name = (identity ? boundReceiptText(identity.name) : '') || stream;
        const note = identity ? boundReceiptText(identity.note) : '';
        return {
          date: typeof row.date === 'string' ? row.date : null,
          ...(name ? { name } : {}),
          ...(note ? { note } : {}),
          ...(!name && !note && !held && view.lookback === true && receiptTxId(row) ? { receiptId: receiptTxId(row) } : {}),
          counted: held ? null : roundCent(calendarIncomeContribution(row)),
          ...(held ? { toConfirm: true } : {}),
        };
      });
      const sum = items.reduce((acc, item) => acc + (item.counted === null ? 0 : Math.round(item.counted * 100)), 0);
      if (sum === Math.round(out.other.amount * 100)) out.other.items = items;
    }
    return out;
  }
  // Stack Wallet A3 (owner decision, Dale, F2 on #821: "Not paid" until a payment shows up, because autopay dates
  // move). Each published bill row's one Paid / Not paid word, read from the row's final fields and set as the last step
  // on the published result, so a later pass (a withheld period, a saved close's captured rows) is never left stale.
  // Presentation only: no settlement, reserve or figure reads it.
  //   paid      payment evidence: settled from a seen payment (PAID / represented, not on the owner's schedule-trust
  //             rule), a payment pending, money sent toward it (a minimum sent, allocation unconfirmed or partial);
  //   not-paid  everything else: schedule-trusted on its due date (not seen), inside the opening balance, due date
  //             passed with nothing seen, needs a date, upcoming, unknown, still due in a saved close;
  //   carried   a completed period's copy of an occurrence the current period carries: not listed.
  function billPaidState(row, closed = false) {
    if (!row || typeof row !== 'object') return 'not-paid';
    if (row.status === 'carried' || row.settlement === 'carried') return 'carried';
    if (row.status === 'pending' || row.settlement === 'pending') return 'paid';
    if (row.cashPaymentStatus === 'sent') return 'paid';
    if (row.settlement === 'unverified' || row.settlement === 'unknown' || row.status === 'unknown') return 'not-paid';
    if (row.settlementBasis === 'schedule-trust-on-due') return 'not-paid';
    // A saved close that kept the bill as still due has a posted part of it only.
    return row.status === 'PAID' || (row.settlement === 'represented' && !(closed && row.status === 'still due')) ? 'paid' : 'not-paid';
  }
  // Budget category transactions (owner ask, Dale, 2026-11-20; lead ruling on
  // CARDS' #1450): a page may list a household budget row's recon only when
  // that list is exactly what its published Spent counts, and it must not do
  // money arithmetic to find out (L-001). Each recon row is rounded to the
  // cent on its own, while a Spent can sum the unrounded amounts (Other
  // spending's confirmedHouseholdAmount) and round once: transactions of 10
  // and 1.005 list as 10.00 and 1.00 beside a Spent of 11.01. One boolean,
  // set last on the published row: reconMatchesSpent is true when the cents of
  // its recon rows, less the pending twin of a posted transaction
  // (pendingPostedDuplicate && pending && !pendingAmountEstimated, the rows
  // spentFromRecon and confirmedHouseholdAmount do not count), equal
  // round(Spent x 100); false otherwise; absent when Spent is not a number.
  // Presentation only: no figure reads it.
  function reconRowCounted(row) {
    return !(row && row.pendingPostedDuplicate === true && row.pending === true && row.pendingAmountEstimated !== true);
  }
  function reconMatchesSpent(row) {
    if (!row || typeof row.spent !== 'number' || !Number.isFinite(row.spent)) return undefined;
    const recon = Array.isArray(row.recon) ? row.recon : [];
    let cents = 0;
    for (const r of recon) {
      if (!reconRowCounted(r)) continue;
      const amount = r && r.amount;
      if (typeof amount !== 'number' || !Number.isFinite(amount)) return false;
      cents += Math.round(amount * 100);
    }
    // Spent also shows the purchases listed under alsoCounted (#1760); only the rest is in recon.
    return cents === Math.round(householdRowSpent(row) * 100);
  }
  function publishReconMatchesSpent(result) {
    for (const view of (result && Array.isArray(result.payPeriodViews) ? result.payPeriodViews : [])) {
      for (const row of (view && Array.isArray(view.householdBudget) ? view.householdBudget : [])) {
        if (!row || typeof row !== 'object') continue;
        const match = reconMatchesSpent(row);
        if (match === undefined) delete row.reconMatchesSpent;
        else row.reconMatchesSpent = match;
      }
    }
    return result;
  }
  function publishBillPaidStates(result) {
    for (const view of (result && Array.isArray(result.payPeriodViews) ? result.payPeriodViews : [])) {
      for (const row of (view && Array.isArray(view.bills) ? view.bills : [])) {
        if (row && typeof row === 'object') row.paidState = billPaidState(row, !!view.capturedClose);
      }
    }
    return result;
  }
  // One fresh, observed debit beside the plan. This projection runs after
  // bill loads, paid state and cash are published; none reads it back.
  function publishUnconfirmedBillPayments(result, asOf, opts, postedLink) {
    const packet = currentPeriodActualsPacket(opts);
    const complete = value => value === 'complete' || (value?.complete === true
      && value.truncated !== true && (value.status == null || value.status === 'complete'));
    if (!packet || packet.schema !== 'atlas-current-period-actuals/v1' || packet.observationAsOf !== asOf
      || !savingsDate(asOf) || !savingsDate(packet.coverageStart) || !savingsDate(packet.coverageThrough)
      || packet.coverageThrough < asOf || !complete(packet.transactionCoverage) || !complete(packet.pendingCoverage)
      || packet.currencyUnconfirmed?.length || !Array.isArray(packet.transactions)
      || !Array.isArray(packet.representedActuals) || typeof postedLink !== 'function') return result;
    const view = result.payPeriodViews?.find(period => period?.role === 'active');
    if (!view || view.capturedClose || view.operatingPlanUnavailable || !Array.isArray(view.bills)) return result;
    for (const row of view.bills) {
      if (row?.kind !== 'bill' || row.cardPaid === true || row.partlyPaidRemainder === true
        || row.paymentState === 'partly-paid' || row.excess > 0 || row.status === 'pending'
        || row.stackBillPart !== 'other' || row.stackBillPaid !== false) continue;
      const planned = row.planned ?? row.amount;
      if (typeof planned !== 'number' || !Number.isFinite(planned) || planned <= 0) continue;
      const occurrence = billOccurrenceIdentity(row);
      const scheduled = occurrence.slice(row.id.length + 1);
      if (!savingsDate(scheduled) || scheduled < view.start || scheduled > view.end) continue;
      const claims = packet.representedActuals.filter(item => item?.id === row.id
        && (item.date === row.date || item.date === scheduled));
      const candidates = packet.transactions.filter(tx =>
        ((tx?.linkedBillMisfit?.id === row.id || tx?.linkedBillMisfit?.otherId === row.id)
          && tx.date >= view.start && tx.date <= view.end)
        || (tx?.nearDueBillCandidate?.id === row.id && tx.nearDueBillCandidate.date === scheduled));
      let tx;
      if (row.stackBillPaymentEvidence === 'posted-differs' && claims.length === 1 && candidates.length === 0) {
        const claim = claims[0];
        const link = postedLink(row, asOf, opts);
        if (link && !link.verified && !link.tied) {
          const ids = [...new Set([claim.transactionId, ...(claim.transactionIds || [])].filter(Boolean))];
          if (ids.length !== 1) continue;
          const found = packet.transactions.filter(candidate => candidate?.id === ids[0]);
          if (found.length === 1) tx = found[0];
        }
      } else if (row.stackBillPaymentEvidence === 'none' && claims.length === 0 && candidates.length === 1) {
        const [candidate] = candidates;
        const misfit = candidate.linkedBillMisfit;
        const conflict = ((misfit?.check === 'links disagree' && misfit.otherId && misfit.id !== misfit.otherId)
          || misfit?.check === 'account' || misfit?.check === 'category')
          && view.bills.filter(bill => bill?.id === row.id).length === 1;
        if ((conflict || (misfit?.check === 'amount' && misfit.occurrenceDate === scheduled))
          && !packet.representedActuals.some(item => item?.transactionId === candidate.id
            || (Array.isArray(item?.transactionIds) && item.transactionIds.includes(candidate.id)))
          && packet.transactions.filter(item => item?.id === candidate.id).length === 1) tx = candidate;
      }
      if (!tx || !tx.id || tx.pending !== false || tx.pendingPostedAmbiguous === true
        || tx.pendingPostedDuplicate === true || tx.contradictoryEvidence === true
        || tx.coverageCurrencyConflict === true
        || typeof tx.currency !== 'string' || tx.currency.trim().toLowerCase() !== 'cad'
        || !savingsDate(tx.date) || tx.date < view.start || tx.date > view.end
        || tx.date < packet.coverageStart || tx.date > asOf
        || typeof tx.amount !== 'number' || !Number.isFinite(tx.amount) || tx.amount <= 0) continue;
      if (tx.linkedBillMisfit?.check === 'account') {
        row.paymentConflict = { reason: 'account' };
        continue;
      }
      if (tx.linkedBillMisfit?.check === 'category') {
        const { categoryName, confirmedCategoryName } = tx.linkedBillMisfit;
        row.paymentConflict = categoryName
          ? { reason: 'renamed', name: categoryName }
          : { reason: 'removed', name: confirmedCategoryName || null };
        continue;
      }
      if (tx.linkedBillMisfit?.check === 'links disagree') {
        const conflict = tx.linkedBillMisfit;
        const other = conflict.id === row.id ? conflict.otherLabel : conflict.label;
        if (typeof other === 'string' && other.trim()) row.paymentConflict = { reason: 'links', name: other };
        continue;
      }
      if (tx.billVerifiedNote === true || roundCent(tx.amount) === roundCent(planned)) continue;
      row.unconfirmedPaymentDetail = { date: tx.date, amount: roundCent(tx.amount),
        trust: 'calculated', planned: roundCent(planned), plannedTrust: billScheduleDisplayTrust(row) };
    }
    return result;
  }

  // Stack Wallet bill history (owner ask, Dale, 2026-11-20; lead ruling: one
  // authority, the page does no cross-period join). For each bill id, every
  // occurrence in the published pay periods (past, current and future), newest
  // first, copied from the published bill rows, so the bill sheet reads one
  // source for its headline and its history (lead ruling, 2026-11-20):
  //   { date, amount, amountBasis, trust, paidState, occurrence }
  // occurrence is the occurrence's identity, the same key the dedupe below
  // uses (billOccurrenceIdentity), so a consumer matches an entry by identity
  // and not by its date, which a statement may have moved.
  // A not-yet-due occurrence carries basis 'schedule' with its own trust and
  // its paidState as published.
  // amount and trust follow the row's own displayAmountBasis exactly
  // (publishBudgetBillDisplayTrust, or a saved close's capped rule): a posted
  // or unconfirmed actual is the linked payment |actual| from the Lunch Money
  // ledger (rule 17: read, never matched here); 'schedule' is the scheduled
  // amount with its own trust, never presented as a paid amount. An amount
  // that is not a number is null with trust 'unavailable'; a trust word
  // outside calculated / estimated is 'unknown'. A 'carried' copy is skipped:
  // the occurrence is listed in the period that holds it. One entry per
  // occurrence, by Forecast's own occurrence identity: the row's
  // occurrenceKey (id@scheduledDate) when it publishes one, as a statement
  // that moved the due date does, else the row's own id and date (a legacy
  // or saved row). A saved close keeps its unpaid row while the current
  // period carries the same occurrence, perhaps on a statement's new date, so
  // the newest period's row, which knows most, is the one listed with its
  // effective date, basis and trust. No alias is inferred from a similar
  // date or amount. Reach: exactly the
  // published timeline (computed lookbacks within the ledger fetch window and
  // saved closes behind, the projected periods ahead); nothing beyond it is
  // invented.
  const BILL_HISTORY_TRUST = new Set(['calculated', 'estimated']);
  function billHistoryEntry(row, closed) {
    const basis = row.displayAmountBasis;
    const actual = basis === 'posted-actual' || basis === 'unconfirmed-actual';
    const raw = actual ? row.actual : row.amount;
    const amount = typeof raw === 'number' && Number.isFinite(raw) ? roundCent(Math.abs(raw)) : null;
    const trust = amount === null ? 'unavailable'
      : BILL_HISTORY_TRUST.has(row.displayAmountTrust) ? row.displayAmountTrust : 'unknown';
    // paidConfirmed: the payment is confirmed, so a page may show the check (owner, Dale 2026-11-20 on #1465,
    // 7046237901): paid, posted, and the posted amount is exactly the planned amount. Pending, unmatched or a
    // differing posted payment is not confirmed (until Grok Bot verifies it).
    // Or verified by Grok Bot's "bill verified" note on that posted payment (billPaymentVerified), at any amount.
    // Or a posted payment of another amount that the Bills figures count as it was paid (stackBillPostedOffPlanPaid), which
    // the Bills card checks, so the sheet checks it too. A pending payment that pays its bill (OD-089) reads as a posted one.
    // Or a saved close that itself counted the bill paid at the payment it was linked to (#2742): its row keeps that amount and no other
    // mark, and one below its plan does not say whether it was the whole bill, so that one keeps no check.
    const pendingPaid = row.stackBillPaid === true && row.stackBillPaymentEvidence === 'sorted-pending';
    const pieces = basis === 'unconfirmed-actual' && row.stackBillPaid === true && row.stackBillPaymentEvidence === 'posted-equal'; // paidFromTwoAccounts
    const savedPaid = closed && row.status === 'PAID' && row.settlement === 'represented' && basis === 'unconfirmed-actual' && amount !== null
      && Math.round(amount * 100) >= stackBillPlannedCents(row);
    const paidConfirmed = pendingPaid || pieces || savedPaid || row.paidState === 'paid' && basis === 'posted-actual' && amount !== null
      && (Math.round(amount * 100) === stackBillPlannedCents(row) || row.billPaymentVerified === true
        || (row.stackBillPaid === true && row.stackBillPaymentEvidence === 'posted-differs'));
    return { date: row.date, amount, amountBasis: actual ? basis : 'schedule', trust, paidState: row.paidState,
      occurrence: billOccurrenceIdentity(row), paidConfirmed };
  }
  function billOccurrenceIdentity(row) {
    if (typeof row.occurrenceKey === 'string' && row.occurrenceKey.startsWith(row.id + '@')) return row.occurrenceKey;
    return row.id + '@' + (typeof row.scheduledDate === 'string' && row.scheduledDate ? row.scheduledDate : row.date);
  }
  function publishBillHistory(result) {
    if (!result || typeof result !== 'object') return result;
    // Pay periods are in timeline order (oldest first), so a later period's
    // row for the same occurrence replaces an earlier one.
    const latest = new Map(), closed = new Set();
    for (const view of (Array.isArray(result.payPeriodViews) ? result.payPeriodViews : [])) {
      if (!view) continue;
      for (const row of (Array.isArray(view.bills) ? view.bills : [])) {
        if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id) continue;
        // A selected saved mortgage can be older than the occurrence's
        // latest history entry. Keep its own published payment proof
        // for the drawer, independent of today's copy. Display only;
        // this is on the forecast row, never written into its record.
        if (view.capturedClose) row.savedBillPaymentProven = typeof row.date === 'string' && row.paidState === 'paid'
          && billHistoryEntry(row, true).paidConfirmed === true;
        if (typeof row.date !== 'string' || row.paidState === 'carried') continue;
        latest.set(billOccurrenceIdentity(row), row);
        if (view.capturedClose) closed.add(row);
      }
    }
    // A Map, then own data properties: a bill id such as 'constructor' or
    // '__proto__' is an ordinary key, never a prototype member.
    const byId = new Map();
    for (const row of latest.values()) {
      if (!byId.has(row.id)) byId.set(row.id, []);
      byId.get(row.id).push(billHistoryEntry(row, closed.has(row)));
    }
    for (const list of byId.values()) list.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    result.billHistory = Object.fromEntries(byId);
    return result;
  }

  // ATLAS-080 N2: the unavailable settlement state never gets a recommendation.
  // The Budget page may ask for this separate disclosure only; none of it feeds
  // cash, reserves, the period close or the assistant. Reuse incumbent receipt,
  // category coverage and dated target selectors; do not try to settle anything.
  function budgetSettlementIndependentFacts(data, settlement, periods) {
    // Budget's period module loads after this one. Look these up at the call, not factory initialization.
    const { actualsCoverageState, budgetRecommendInputs, calendarHouseholdBudget, calendarIncomeSections,
      CALENDAR_PERIOD_BUDGET_IDS, currentPeriodActualsPacket, householdIncomeAmount, liveOperatingPlanUnavailable,
      operatingPayPeriodWindows, ownerTargetCategoryAt, PERIOD_WATERFALL_ROW_TRUST, probeCardCoverage,
      singleIdentityIncomeReceipt, uniqueSpendingCycle } = lookup;
    const asOf = data?.meta?.asOf, plan = data?.plan, overlay = data?.liveOverlay;
    if (settlement?.kind !== 'unavailable' || settlement.reason === 'invalid-configuration'
      || !plan || !savingsDate(asOf) || overlay?.applied !== true || overlay.retainedRefresh
      || overlay.effectiveAsOf !== asOf || liveOperatingPlanUnavailable(null, overlay)) return null;
    const opts = budgetRecommendInputs(data, { periods });
    const window = operatingPayPeriodWindows(plan, asOf).find(w => w.role === 'active');
    if (!window || opts.paydayViewAsOf && opts.paydayViewAsOf !== asOf) return null;
    const { cycle, unresolved } = uniqueSpendingCycle(plan, asOf, new Set());
    if (unresolved || !cycle || cycle.start !== window.start || cycle.end !== window.end) return null;
    const packet = currentPeriodActualsPacket(opts);
    if (!packet || !savingsDate(packet.coverageStart) || packet.coverageStart > cycle.start
      || actualsCoverageState(asOf, cycle.start, opts).remainingClaim !== 'precise'
      || probeCardCoverage(plan, asOf, opts).status === 'unavailable') return null;

    const receipts = [];
    const inWindow = date => savingsDate(date) && date >= window.start && date <= asOf;
    for (const row of calendarIncomeSections(plan, asOf, [window], opts)[window.id] || []) {
      // An opening/expected occurrence is not posted evidence. Use the same
      // occurrence-to-posting read Forecast already qualifies, and never
      // substitute a scheduled date or amount.
      if (row.status !== 'received' || row.notReliedUpon || typeof row.label !== 'string'
        || !Number.isFinite(row.actual) || !row.actual || !PERIOD_WATERFALL_ROW_TRUST.has(row.confidence)) continue;
      const source = packet.salarySourceReceipts?.[row.id + '@' + row.date];
      if (source && inWindow(source.postedOn) && source.actual < 0 && source.actual === row.actual) {
        receipts.push({ label: row.label, postedOn: source.postedOn, amount: householdIncomeAmount(row.actual),
          trust: row.confidence });
        continue;
      }
      const entry = singleIdentityIncomeReceipt(row.id, row.date, packet, window.start, asOf);
      const tx = entry && packet.transactions.find(tx => tx && String(tx.id) === String(entry.transactionId));
      if (!tx || !inWindow(tx.date) || entry.actual !== row.actual
        || tx.amount >= 0 || tx.accountRole !== 'household-cash' || tx.isIncome !== true) continue;
      receipts.push({ label: row.label, postedOn: tx.date, amount: householdIncomeAmount(row.actual),
        trust: row.confidence });
    }

    const budget = calendarHouseholdBudget(plan, asOf, window.start, window.end, 'active', { ...opts, cycle });
    const view = { householdBudget: budget.items };
    publishReconMatchesSpent({ payPeriodViews: [view] });
    const discovery = packet.categoryDiscovery?.status === 'read' ? packet.categoryDiscovery : null;
    const categories = [];
    for (const row of view.householdBudget) {
      if (typeof row.label !== 'string' || !row.label || row.otherSpending
        || row.needsConfirmation || row.informational) continue;
      const managed = row.managedCategory && ['essential', 'discretionary'].includes(row.categoryClass)
        ? (discovery?.rows || []).find(item => item?.id === row.id) : null;
      if (!managed && !CALENDAR_PERIOD_BUDGET_IDS.includes(row.id)) continue;
      const declared = (plan.budget?.categories || []).find(cat => cat?.id === row.id);
      const target = ownerTargetCategoryAt(declared, cycle.start);
      const dated = managed ? !managed.archived && (managed.target?.periods || []).some(period =>
        savingsDate(period.start) && savingsDate(period.end) && period.start <= cycle.start && cycle.start <= period.end)
        : target && savingsDate(target.targetEffectiveFrom) && target.targetEffectiveFrom <= cycle.start;
      const planned = dated && Number.isFinite(row.planned) ? row.planned : null;
      const included = (row.recon || []).filter(reconRowCounted);
      // This limited disclosure has no provisional Spent presentation. Do not
      // print a pending/estimated total as settled or recompute a posted subtotal.
      const spentTrust = row.spentTrust ?? row.trust;
      const settled = spentTrust == null || ['calculated', 'verified', 'confirmed'].includes(spentTrust);
      const spent = settled && !row.withheldReason && row.reconMatchesSpent === true && Number.isFinite(row.spent)
        && included.every(tx => tx.pending === false && tx.pendingAmountEstimated !== true
          && inWindow(tx.date) && Number.isFinite(tx.amount)) ? row.spent : null;
      if (planned == null && spent == null) continue;
      categories.push({ label: row.label, planned, spent, plannedTrust: row.plannedTrust ?? row.trust,
        spentTrust: row.spentTrust ?? row.trust,
        transactions: spent == null ? [] : included.map(tx => ({
          date: tx.date, payee: tx.displayedPayee || tx.originalMerchant || '', amount: tx.amount,
          ...(tx.amount > 0 && tx.displayedNote ? { displayedNote: tx.displayedNote } : {}),
        })),
      });
    }
    return receipts.length || categories.length
      ? { start: window.start, end: window.end, receipts, categories } : null;
  }

  function indexSavedPeriods(records) {
    // Index once, retaining input order (including equal capture dates) and both exact period boundaries.
    const byPeriod = new Map();
    for (const record of records) {
      const { start, end } = record.content.period;
      if (!byPeriod.has(start)) byPeriod.set(start, new Map());
      const ends = byPeriod.get(start);
      if (!ends.has(end)) ends.set(end, []);
      ends.get(end).push(record);
    }
    return byPeriod;
  }

  function nonOverlappingSavedPeriods(ordered) {
    // In start order, an overlap with any earlier period is determined by the largest earlier end;
    // an overlap with any later period is determined by the very next start. Reject both sides, including nesting.
    let maxEarlierEnd = '';
    const kept = ordered.filter((period, i) => {
      const overlaps = maxEarlierEnd >= period.start || (i + 1 < ordered.length && ordered[i + 1].start <= period.end);
      if (period.end > maxEarlierEnd) maxEarlierEnd = period.end;
      return !overlaps;
    });
    return kept;
  }

  return {
    paydayPairs, billPaidState, paydayTransferSurplus, unidentifiedPaymentCents, payDownUnidentifiedCents, budgetSettlementIndependentFacts, cardDisplaySnapshot, heldCardLineCoversPayerGap, otherIncomeReceiptScope, publishBillHistory, publishBillPaidStates, publishUnconfirmedBillPayments,
    publishReconMatchesSpent, publishStackSummary, recordPeriodSnapshot, stackCreditBreakdown, cashAssessmentByPeriod, laggedPeriodTerms,
    planTermsUnderHold, indexSavedPeriods, nonOverlappingSavedPeriods, savedLinesTaken,
  };
});
