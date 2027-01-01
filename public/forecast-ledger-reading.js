'use strict';
/* Forecast's ledger reading (A3 step 6b, Dale #821 7285389329): the held-outflow and pending-duplicate readers,
   transfer pairing and current-period classification. Moved from public/forecast.js unchanged; Forecast supplies
   the helpers they use through its registry. */
(function (root, factory) {
  factory.publicExports = ['pendingHoldReleases', 'provenPendingSavingsMoves', 'otherIncomeReceiptEligible', 'bankHoliday', 'householdBankHoliday', 'missingPayBusinessDaysAfter', 'provedPostedPaymentSuccessor', 'pendingInternalMovementLeg'];
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') module.exports = factory;
  else root.ForecastLedgerReading = factory;
})(typeof window !== 'undefined' ? window : globalThis, function createForecastLedgerReading(lookup) {
  const {
  BILLS_ACCOUNT_ID, CALENDAR_PERIOD_BUDGET_IDS, EPSILON, HOUSEHOLD_CHEQUING_IDS, ISO_CALENDAR_DATE, OTHER_SPEND_ID, REFUND_LABELS,
  TRANSFER_CATEGORY_LABELS, addDays, billAssignedAmount, billInPeriodAssignedLoad, businessDaysAfter, cancelledServiceForTransaction,
  cardCoverageHolderFor, cardMoneyCents, cardPaymentDestinationConflict, classificationIncompleteHouseholdSpend,
  classifyCurrentPeriodTransaction, competingTransferCardEvidence, confirmationResult, confirmedHouseholdAmount,
  currentPeriodActualsPacket, definiteNotedCard, diffDays, emptyCategoryActuals, financialDate, hasExplicitFuelEvidence,
  heldOutflowResult, householdCashLocationId, isAmandaAmazonTravelVisa, isCanadianTireMastercardPayment,
  isCanadianTireMerchant, isConfirmedFuelMerchant, isConfirmedGroceryMerchant, isConvenienceStoreMerchant,
  isDaleGuiltFreeMerchant, isDogFoodMerchant, isHelocFinanceCharge, isLunchMoneyLinkedDogFood,
  isOwnerConfirmedFuelTransaction, isOwnerConfirmedNobleOccurrence, isOwnerConfirmedSpotifyTransaction,
  isPossibleReplacementPending, isRevolvingCardFinanceCharge, isTdCardPaymentIdentity, isTdRewardsRedemptionCredit,
  isUncertainGroceryMerchant, linkedCategoryRefund, lunchMoneyLeftUncategorised, nearDueBillCandidateHeld,
  normalizeCategoryLabel, obligationMayBePositive, obligationOccurrencePositive, obligationOccurrences,
  otherSpendPayPeriodTarget, otherSpendingEvidenceEligible, parseTdInternalTransferIdentity, payingSidePayment,
  personalSpendOwner, provedPayerReceiptDisagrees, provedPayerReceiptMatches, provenInternalMovementForTx,
  recommendationCardAnswers, reconcileCardPurchases, roundCent, skipSplitParent, spendDuplicateKey, spendResult, spendingCycle,
  stackBillPartContext, stackBillPartOf, transactionPendingState, txHasMerchantIdentity,
  txMatchesRepresentedBill, txMerchantExact, withPacketReads,
  } = lookup;
  // Four helpers come from the Savings and Bills modules, which load after this one (Savings needs two of these
  // readers when it loads). Each is looked up on its first call, then reused.
  const late = name => { let fn; return (...args) => (fn || (fn = lookup[name]))(...args); };
  const calendarBillSections = late('calendarBillSections');
  const lateMinimumReserve = late('lateMinimumReserve');
  const savingsCents = late('savingsCents');
  const savingsDate = late('savingsDate');
  const savingsItemMember = late('savingsItemMember');
  // Rank 18 (lead ruling, OD-021): held outflows (a Mortgage-labelled or
  // income-category debit no owner claims) are out of the household hold but
  // still left household cash. The remainder and the close each deduct them
  // once as their own named term, exactly as savings-item spending: never
  // twice and never as a household cost. Household-cash rows only (a Savings
  // or card row moved no Bills cash); a pending row stays deducted, the
  // conservative side; a replaced pending and a split parent never count.
  // Rule 17 (Grok Bot): a bank transfer between the owner's own accounts, or to a card or line of credit that its
  // note or payee pairs, is not spending. Only a transfer whose card pairing failed on a conflicting destination
  // has failed every pairing rule and may land under Other spending.
  function ownAccountTransfer(tx, cls) {
    return (tx.internalTransferIdentity === true || tx.tfrDirection != null)
      && cls.reason !== 'card-payment-destination-conflict' && cls.includeReason !== 'card-payment-destination-conflict';
  }

  function postedUnassignedCashCents(tx, cls, includeTransfers) {
    // Rule 17 (Grok Bot, 2026-12-04): a transfer between the owner's own accounts whose other side has not posted
    // stays neutral and unconfirmed in its held term, never Other spending. Existing bank transfer evidence only.
    if (cls?.kind !== 'held-outflow' || cls.cardMinimumUnknown === true
        || (includeTransfers !== true && (ownAccountTransfer(tx, cls) || tx.keptBackLinePayment === true))
        || (tx.accountRole !== 'household-cash' && tx.keptBackLinePayment !== true) || tx.pending !== false
        || tx.savingsPostingEvidence !== 'posted' || tx.currency?.toLowerCase() !== 'cad'
        || (cls.cardMinimumDisagreement === true && tx.outgoingETransferIdentity !== true
          && tx.cashWithdrawalIdentity !== true)) return null;
    const cents = savingsCents(cls.heldAmount ?? Number(tx.amount), true);
    return cents > 0 ? cents : null;
  }

  // A loan payment no bill claims, or money taken back from income, has left the account while the bank still shows it as pending: Surplus
  // takes it off from then on (#2781; OD-072), in full beside the Budget, as Balance After Deductions does. Only the classifier's own two
  // held rows: a pending Transfer or Payment stays out (rank 18). One the ledger ties to a planned bill (pendingBillLink) is that bill's,
  // which is taken off where it is due. A finished period is not saved while one is open (scripts/closing-pending-transfer.js).
  // A normalized *payment* row may still be listed after its proved posted
  // successor. This reads existing native identity (never matches two equal
  // debits), on the same account/payee/cents for at most five calendar days.
  // A bare possible-duplicate flag is not a native posting decision.
  function provedPostedPaymentSuccessor(row, packet) {
    const rows = Array.isArray(packet?.transactions) ? packet.transactions : [];
    const paymentKind = tx => {
      if (tx.cardPaymentIdentity === true || tx.tdCardPaymentIdentity === true || tx.cardPaymentNoteDestination
          || tx.minimumCategoryDebt || tx.kindHint === 'card-payment') return 'card';
      if (['mortgage', 'personal loan payment'].includes(normalizeCategoryLabel(tx.categoryLabel || ''))) return 'loan';
      if (tx.pendingBillLink === true || tx.pendingBillCopy === true || tx.representedBill === true
          || tx.kindHint === 'bill-payment') return 'bill';
      return null;
    };
    const sound = tx => tx && tx.id != null && tx.accountRole === 'household-cash'
      && tx.isGroup !== true && tx.parentId == null && typeof tx.currency === 'string' && tx.currency.toLowerCase() === 'cad'
      && tx.pendingAmountEstimated !== true && tx.pendingPostedAmbiguous !== true && tx.contradictoryEvidence !== true && tx.coverageCurrencyConflict !== true
      && savingsDate(tx.date) && savingsCents(tx.amount) > 0;
    const kind = row && paymentKind(row);
    if (!kind || !sound(row) || row.pending !== true || row.savingsPostingEvidence !== 'pending') return false;
    const account = row.atlasAccountId || row.account;
    if (!account || rows.filter(tx => tx?.id === row.id).length !== 1) return false;
    const seal = tx => tx.originalDescriptionKnown === true && typeof tx.bankPayeeSeal === 'string'
      && /^[0-9a-f]{64}$/.test(tx.bankPayeeSeal) ? tx.bankPayeeSeal : null;
    const description = tx => tx.originalDescriptionKnown === true && typeof tx.originalMerchant === 'string'
      ? tx.originalMerchant.trim().replace(/\s+/g, ' ').toUpperCase() : '';
    const samePayee = post => seal(row) && seal(post) ? seal(row) === seal(post)
      : !!description(row) && description(row) === description(post);
    const identity = (hold, post) => (typeof hold.supersededByPostedId === 'string' && hold.supersededByPostedId === post.id
      && post.supersedesPendingId === hold.id)
      || (hold.pendingPostedDuplicate === true && post.pendingPostedDuplicate === true
        && typeof hold.coverageRef === 'string' && !!hold.coverageRef && hold.coverageRef === post.coverageRef);
    // Count every identity claim before qualifying the amounts and accounts:
    // an additional conflicting row does not make one of them the unique mate.
    const matches = rows.filter(post => post && post.pending === false && post.id !== row.id && identity(row, post));
    if (matches.length !== 1 || rows.filter(tx => tx?.id === matches[0].id).length !== 1) return false;
    const post = matches[0];
    if (!sound(post) || post.savingsPostingEvidence !== 'posted' || (post.atlasAccountId || post.account) !== account
        || savingsCents(post.amount) !== savingsCents(row.amount) || paymentKind(post) !== kind
        || diffDays(row.date, post.date) < 0 || diffDays(row.date, post.date) > 5 || !samePayee(post)
        || (row.cardPaymentNoteDestination && post.cardPaymentNoteDestination && row.cardPaymentNoteDestination !== post.cardPaymentNoteDestination)) return false;
    return !rows.some(other => other && other !== row && other.pending === true
      && (other.supersededByPostedId === post.id || identity(other, post)));
  }
  function pendingHeldDebit(tx, cls) {
    return tx.pending === true && tx.savingsPostingEvidence === 'pending' && tx.currency?.toLowerCase() === 'cad'
      && !tx.pendingBillLink && !tx.pendingPostedAmbiguous && !tx.contradictoryEvidence
      && ['mortgage-labelled-debit', 'income-category-debit'].includes(cls.reason);
  }

  function postedUnassignedCashIds(plan, packet, asOf) {
    return plan ? withPacketReads(plan, packet, () => unassignedCashIds(plan, packet, asOf)) : new Set();
  }
  function unassignedCashIds(plan, packet, asOf) {
    const refs = new Set();
    const heldOf = heldOutflowReader(plan, packet, {}, asOf);
    const duplicates = pendingPostedDuplicateIdSet(packet);
    for (const tx of packet.transactions) {
      if (!tx || !tx.date || tx.date > asOf || tx.accountRole !== 'household-cash' || tx.pending !== false
          || tx.savingsPostingEvidence !== 'posted' || skipSplitParent(tx, packet)
          || isPossibleReplacementPending(tx, duplicates)) continue;
      if (postedUnassignedCashCents(tx, heldOf(tx)) != null) refs.add(tx.id);
    }
    return refs;
  }

  // CORE1-r4 R43 (TL item 2): ownerUnreadableResidual reads the same rows for the Surplus only, when the card-minimum owner cannot be
  // read: every posted held row's cash is the residual (counted once, never 0); nothing moves to Other spending in this reading.
  function heldOutflowCycleSpend(plan, asOf, opts, cycle, ownerUnreadableResidual) {
    const packet = currentPeriodActualsPacket(opts);
    const out = { cents: 0, count: 0, unassignedPosted: new Map(), unexplainedPostedCashCents: 0, unexplainedPosted: [] };
    if (!packet || !Array.isArray(packet.transactions) || !cycle || !savingsDate(cycle.start)) return out;
    const through = savingsDate(cycle.end) && cycle.end < asOf ? cycle.end : asOf;
    const duplicateIds = pendingPostedDuplicateIdSet(packet);
    const heldOf = heldOutflowReader(plan, packet, opts, asOf);
    for (const tx of packet.transactions) {
      if (!tx || !tx.date || (tx.accountRole !== 'household-cash' && tx.keptBackLinePayment !== true)) continue;
      if (tx.date < cycle.start || tx.date > through || skipSplitParent(tx, packet)
          || isPossibleReplacementPending(tx, duplicateIds) || provedPostedPaymentSuccessor(tx, packet)) continue;
      const cls = heldOf(tx);
      if (!cls || cls.kind !== 'held-outflow') continue;
      // SEAM1 (Amendment 3.1-3, pp. 8, 16-18): a debit Credit already counts as card cash sent
      // (unassigned, once) is not also a Budget held residual.
      if (opts?.budgetPayerEvidence?.cardDebits?.has(tx)) continue;
      // Grok Bot condition 3: whether the card-minimum owner counts this debit
      // is unknown, so the term is Unavailable, never summed as 0.
      if (cls.cardMinimumUnknown === true && ownerUnreadableResidual !== true) return null;
      const cents = savingsCents(cls.heldAmount ?? Number(tx.amount), true);
      if (cents == null) return null;
      if (!(cents > 0)) continue;
      if (ownerUnreadableResidual === true) {
        if (postedUnassignedCashCents(tx, cls.cardMinimumUnknown === true ? { ...cls, cardMinimumUnknown: false } : cls, true) != null) {
          out.unexplainedPostedCashCents += cents;
          if (!Number.isSafeInteger(out.unexplainedPostedCashCents)) return null;
        }
        continue;
      }
      out.cents += cents;
      out.count += 1;
      // D6: only the qualified posted portion can move into Other spending.
      // The reader excludes owned debits and keeps just an uncovered share.
      // Existing native withdrawal/transfer evidence rules are unchanged.
      if (postedUnassignedCashCents(tx, cls) != null && !opts.budgetPayerEvidence?.cardDebits.has(tx)) {
        out.unassignedPosted.set(tx, { cents, cls });
      }
      // The residual posted cash that stays held (an own-account transfer, or a transfer a card or line of credit
      // pairs) is still deducted once by Stack, as before D6, and is never listed under Other spending. So is a pending held debit.
      else if (postedUnassignedCashCents(tx, cls, true) != null || pendingHeldDebit(tx, cls)) {
        out.unexplainedPostedCashCents += cents;
        out.unexplainedPosted.push({ id: tx.id ?? null, cents }); // CORE1-r4 R14 (B2b): shown as its own Other spending row
      }
      if (!Number.isSafeInteger(out.cents)) return null;
    }
    return out;
  }

  const DEBT_PAYMENT_CATEGORY_LABELS = new Set([
    'personal loan payment',
  ]);

  const EATING_OUT_LABELS = new Set(['restaurants', 'fast food', 'food delivery', 'coffee shops']);

  const BILL_BUDGET_IDS = new Set(['subscriptions', 'insurance', 'telecom']);

  const BILL_CATEGORY_LABELS = new Set([
    'mortgage', 'bills', 'bill', 'subscription', 'subscriptions',
    'insurance', 'telecom', 'telephone',
    'natural gas',
  ]);

  function payeeLooksLikePets(tx) {
    if (isDogFoodMerchant(tx)) return true;
    return /\bPET(?:S|VALU|SMART)?\b/i.test(txMerchantExact(tx));
  }

  // Payee and Lunch Money category disagree. The category must not silently
  // win (Google + Pets must not become dog food or Other-as-Pets). Represented
  // bills are already handled above this check.
  // CORE1-r4 R4, B5c (rule 17: Atlas reads the ledger; the ledger category decides the row): a payee never overrides the
  // category Lunch Money filed the row under, so the Pets category no longer reads as a contradiction (payeeLooksLikePets
  // is kept for its readers). No category is contradicted by its payee today.
  function payeeDisagreesWithBudgetCategory(tx, categoryId) {
    if (!txHasMerchantIdentity(tx) || !categoryId) return false;
    return false;
  }

  // Group rows once for all pay periods in a single plain-data recommendation.
  // Only the original packet qualifies. Pairing and hold release still run
  // independently, and every caller owns its returned set and output maps.
  function duplicateBuckets(txs) {
    const flagged = new Set();
    const pendingByKey = new Map();
    const postedByKey = new Map();
    for (const tx of txs) {
      if (!tx) continue;
      if (tx.pendingPostedDuplicate === true && tx.id != null) {
        flagged.add(String(tx.id));
      }
      if (tx.accountRole === 'household-cash' && tx.cashPurchaseReplacement != null) continue;
      // An authorization excess is already paired, never another hold.
      if (tx.cardPendingExcess === true && tx.accountRole === 'revolving-credit' && tx.pending === true && tx.amount > 0) continue;
      const key = spendDuplicateKey(tx);
      if (!key) continue;
      const bucket = transactionPendingState(tx) === 'pending' ? pendingByKey : postedByKey;
      const list = bucket.get(key) || [];
      list.push(tx);
      bucket.set(key, list);
    }
    return { txs, flagged, pendingByKey, postedByKey };
  }

  // Surface a 1:1 pending+posted twin as unresolved possible replacement.
  // Date/account/amount/merchant is not financial identity: a legitimate
  // second purchase can share those four fields. Do not drop a row. Only a
  // directed pendingTransactionId or an owner-confirmed named pair may
  // collapse to one transaction. Confirmed household spend counts the
  // posted side once; the still-visible pending stays recon/pending
  // exposure and is not a second confirmed spend.
  // `pairs` (optional): filled with the 1:1 pending/posted pairs this function finds, both directions (id -> partner id),
  // so a consumer can read which rows it paired without a second matcher.
  function pendingPostedDuplicateIdSet(packet, pendingEstimateIds, pairs, forHoldRelease = false) {
    const txs = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
    const reads = lookup.recommendationDuplicateReads?.(packet);
    let index = reads?.index;
    if (!index || index.txs !== txs) {
      index = duplicateBuckets(txs);
      if (reads) reads.index = index;
    }
    const { pendingByKey, postedByKey } = index;
    const flagged = new Set(index.flagged);
    for (const [key, pendings] of pendingByKey) {
      const posted = postedByKey.get(key) || [];
      if (pendings.length !== 1 || posted.length !== 1) continue;
      // Dec 17: unlinked card debits count separately. Preserve the
      // duplicate check for receipts, cash, bills and conflicting evidence.
      if (!forHoldRelease && [pendings[0], posted[0]].every(tx => tx.accountRole === 'revolving-credit'
        && tx.amount > 0 && !tx.pendingPostedDuplicate && !tx.pendingPostedAmbiguous
        && !tx.contradictoryEvidence && !tx.representedBill && !tx.pendingBillCopy)) continue;
      // A different authorization can be a reissue of the same purchase.
      // The exact packet-local link admits its amount only to an estimate.
      const [pending] = pendings;
      const [posting] = posted;
      if (pendingEstimateIds && pending.id != null && posting.distinctPendingId === String(pending.id)
        && posting.pending === false && posting.savingsPostingEvidence === 'posted'
        && [pending, posting].every(tx => tx.pendingPostedDuplicate !== true
          && tx.pendingPostedAmbiguous !== true && tx.contradictoryEvidence !== true)) {
        pendingEstimateIds.add(String(pending.id));
      }
      for (const tx of pendings.concat(posted)) {
        if (tx && tx.id != null) flagged.add(String(tx.id));
      }
      if (pairs && pending.id != null && posting.id != null) {
        pairs.set(String(pending.id), String(posting.id));
        pairs.set(String(posting.id), String(pending.id));
      }
    }
    return flagged;
  }

  // A pending authorization hold and its release (owner decision, Dale, 2026-11-23, #821 7089360610: a narrow,
  // owner-directed exception to rule 17's "no matching", for pending rows only). A pending charge and an
  // uncategorized pending credit of exactly equal and opposite amount, on the same account, dated within
  // HOLD_RELEASE_WINDOW_DAYS of each other, are one hold and its release: neither leg counts as spending, on the
  // (the credit is uncategorized, or carries the same ledger spending category as the charge: lead ruling (b),
  // ATLAS LEAD 12, 2026-11-23, from the live ledger, where the release carries its hold's category; a standalone
  // refund of any other shape is untouched and stays unlinked, LEDGER A item 3)
  // Stack card or in any Budget category (classifyTransaction and the card publication read this one decision).
  // Posted rows are never paired. The credit must carry no ledger category and no payment or refund identity; a
  // row already in the pending/posted pairing (pendingPostedDuplicateIdSet) or flagged ambiguous or contradictory
  // is never a leg. Several equal charges for one credit: the earliest same-account charge (date, then id) is
  // paired; the totals are identical whichever equal charge is chosen. Sums (debt, utilisation) are unchanged:
  // the two legs net to zero.
  // (B), after (A) (addendum, Dale, 2026-11-23, #821 7089379689: one number per purchase through hold -> release ->
  // final), narrowed by #1711 (LEAD 15 under Dale's B5, 2026-11-29, within Grok Bot's rank-3 boundary): a pending
  // charge and a posted charge on the same card account, both carrying the bank's own original description
  // (originalDescriptionKnown) and the identical description, of exactly equal amount, the posted row dated 0 to
  // HOLD_CHARGE_WINDOW_DAYS days after the pending one, are that same purchase when each is the other's only candidate:
  // the pending hold is dropped and the posted charge counts. A fuel row (explicit fuel evidence or a confirmed fuel
  // merchant) is never paired this way. Any doubt (a second candidate on either side) pairs nothing, so both count.
  // The ledger's own pending/posted link (pendingPostedDuplicateIdSet) runs first, and a row consumed by one rule is
  // never consumed by another.
  const HOLD_RELEASE_WINDOW_DAYS = 7;

  // (B)'s window: the rank-3 limit Grok Bot gave for a cross-date pending/posted pair (as CASH_PURCHASE_REPLACEMENT_DAYS
  // in scripts/provider-observe.js).
  const HOLD_CHARGE_WINDOW_DAYS = 3;

  const holdReleaseCache = new WeakMap();

  const NO_HOLD_RELEASES = Object.freeze({ legs: new Set(), pairs: Object.freeze([]), superseded: Object.freeze([]) });

  function pendingHoldReleases(packet) {
    const txs = packet && Array.isArray(packet.transactions) ? packet.transactions : null;
    if (!txs) return NO_HOLD_RELEASES;
    const cached = holdReleaseCache.get(txs);
    if (cached && cached.length === txs.length) return cached.result;
    // Keep both look-alikes out of hold matching. A same-sized pending credit
    // or a second description match cannot release either purchase.
    const duplicateIds = pendingPostedDuplicateIdSet(packet, null, null, true);
    // One native id, one row: an id the packet carries more than once is never a leg or a replacement, so no row can
    // be consumed twice and a distinct charge is never hidden behind a repeated release (review 7089951090, finding 3).
    const idCounts = new Map();
    for (const tx of txs) if (tx && tx.id != null) idCounts.set(String(tx.id), (idCounts.get(String(tx.id)) || 0) + 1);
    const repeatedId = tx => idCounts.get(String(tx.id)) !== 1;
    const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? Date.parse(value + 'T00:00:00Z') / 86400000 : NaN;
    // A hold is an authorization on a card purchase. An issuer charge (interest, a finance charge), a represented
    // card bill, a transfer or excluded-from-totals row, or a payment or refund is never a leg or a final: each stays
    // with its incumbent owner (the pending card exposure check counts it, test-budget-pending-card-funding).
    const NOT_PURCHASE_HINTS = new Set(['finance-charge', 'transfer', 'payment', 'card-payment', 'bill-payment', 'refund']);
    const notPurchase = tx => isRevolvingCardFinanceCharge(tx) || tx.representedBill === true || tx.excludeFromTotals === true
      || tx.cardPaymentIdentity === true
      || NOT_PURCHASE_HINTS.has(typeof tx.kindHint === 'string' ? tx.kindHint.trim().toLowerCase() : '');
    const leg = tx => {
      if (!tx || tx.cardPendingExcess === true || tx.id == null || String(tx.id) === '' || transactionPendingState(tx) !== 'pending'
        || tx.isGroup === true || duplicateIds.has(String(tx.id)) || repeatedId(tx)
        || tx.pendingPostedAmbiguous === true || tx.contradictoryEvidence === true || notPurchase(tx)) return null;
      const account = tx.atlasAccountId || tx.account;
      const at = day(tx.date);
      // Card accounts only: an authorization hold is card behaviour. A pending row on household cash (a bill payment,
      // a transfer) stays with its incumbent owners and is never a leg (test-pending-then-posted-bill-once).
      if (tx.accountRole !== 'revolving-credit') return null;
      // The card publication's own money qualification (cardMoneyCents): a row it would withhold is
      // never a leg (review 7090113373).
      const cents = cardMoneyCents(tx);
      if (!account || cents === null || cents === 0 || !isFinite(at)) return null;
      return { tx, id: String(tx.id), account: String(account), cents, at, date: tx.date,
        category: normalizeCategoryLabel(tx.categoryLabel) };
    };
    const order = (a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const charges = [], credits = [];
    for (const tx of txs) {
      const row = leg(tx);
      if (!row) continue;
      if (row.cents > 0) charges.push(row);
      else {
        const hint = typeof tx.kindHint === 'string' ? tx.kindHint.trim().toLowerCase() : '';
        if (tx.cardPaymentIdentity === true || ['payment', 'card-payment', 'bill-payment', 'refund'].includes(hint)) continue;
        credits.push(row);
      }
    }
    charges.sort(order);
    credits.sort(order);
    const fuel = tx => hasExplicitFuelEvidence(tx) || isConfirmedFuelMerchant(tx);
    const assignedCharges = new Set();
    const legs = new Set(), pairs = [];
    for (const credit of credits) {
      const uncategorized = lunchMoneyLeftUncategorised(credit.category);
      const charge = charges.find(c => !assignedCharges.has(c.id) && c.account === credit.account && c.cents === -credit.cents
        && Math.abs(c.at - credit.at) <= HOLD_RELEASE_WINDOW_DAYS
        && (uncategorized || c.category === credit.category));
      if (!charge) continue;
      // Keep the existing choice even when fuel vetoes it. Reassigning either row could hide another purchase.
      assignedCharges.add(charge.id);
      if (fuel(charge.tx) || fuel(credit.tx)) continue;
      legs.add(charge.id);
      legs.add(credit.id);
      pairs.push(Object.freeze({ chargeId: charge.id, creditId: credit.id, account: credit.account,
        amount: charge.cents / 100, chargeDate: charge.date, creditDate: credit.date }));
    }
    // (B): a posted charge supersedes the pending hold for the same purchase. #1711 (LEAD 15 under Dale's B5, within
    // Grok Bot's rank-3 boundary): the bank's own original description, identical on both rows; no fuel row.
    const descriptionOf = tx => tx.originalDescriptionKnown === true && typeof tx.originalMerchant === 'string'
      ? tx.originalMerchant.trim() : '';
    const posted = [];
    for (const tx of txs) {
      // The replacement must be posted by the ledger itself, with native posted evidence (pending false and posting
      // evidence 'posted'): a pending row Forecast only presumes settled for planning, or a row whose posting evidence
      // is unknown, is not a posted final (reviews 7089951090 finding 2, 7092825238).
      if (!tx || tx.id == null || String(tx.id) === '' || tx.pending !== false || tx.savingsPostingEvidence !== 'posted'
        || transactionPendingState(tx) !== 'posted'
        || tx.isGroup === true || tx.accountRole !== 'revolving-credit' || repeatedId(tx) || notPurchase(tx)
        || duplicateIds.has(String(tx.id)) || tx.pendingPostedAmbiguous === true || tx.contradictoryEvidence === true) continue;
      const account = tx.atlasAccountId || tx.account;
      const at = day(tx.date);
      const description = descriptionOf(tx);
      // The same money qualification as a pending leg, the card publication's own.
      const cents = cardMoneyCents(tx);
      if (!account || cents === null || cents <= 0 || !isFinite(at) || fuel(tx)) continue;
      posted.push({ id: String(tx.id), account: String(account), cents, at, date: tx.date, description,
        supersedes: typeof tx.supersedesPendingId === 'string' ? tx.supersedesPendingId : '' });
    }
    // Every candidate on both sides, before any pairing: a hold or a posted charge with more than one candidate is in
    // doubt, so neither is paired and both count. A charge already selected by (A) is never a candidate.
    const candidates = [];
    for (const hold of charges) {
      if (assignedCharges.has(hold.id) || fuel(hold.tx)) continue;
      const description = descriptionOf(hold.tx);
      // The observer's own resolved pair, carried because it redacts the held row's bank description: the held row
      // names its posted row (supersededByPostedId) and that posted row names the held row back (supersedesPendingId).
      // The packet carries no held description to compare, so the pair is honoured only when both pointers agree, one
      // to one, and then only on the same account, the exactly equal amount and the window. Anything else (a pointer
      // with no matching back pointer, a posted row claimed by two holds, a non-string pointer) pairs nothing, so
      // the held row stays counted. When the held row does keep its description, that description decides alone.
      const carried = !description && typeof hold.tx.supersededByPostedId === 'string' ? hold.tx.supersededByPostedId : '';
      if (!description && !carried) continue;
      for (const post of posted) {
        const days = post.at - hold.at;
        if (post.account !== hold.account || post.cents !== hold.cents || days < 0 || days > HOLD_CHARGE_WINDOW_DAYS) continue;
        if (description ? post.description !== description : post.id !== carried || post.supersedes !== hold.id) continue;
        candidates.push({ hold, post });
      }
    }
    // A posted row named by more than one held row is in doubt: none of those holds pairs with it.
    const claims = new Map();
    for (const hold of charges) {
      const named = hold.tx.supersededByPostedId;
      if (typeof named === 'string' && named) claims.set(named, (claims.get(named) || 0) + 1);
    }
    for (let i = candidates.length - 1; i >= 0; i--) {
      if (!descriptionOf(candidates[i].hold.tx) && claims.get(candidates[i].post.id) > 1) candidates.splice(i, 1);
    }
    const holdCount = new Map(), postCount = new Map();
    for (const { hold, post } of candidates) {
      holdCount.set(hold.id, (holdCount.get(hold.id) || 0) + 1);
      postCount.set(post.id, (postCount.get(post.id) || 0) + 1);
    }
    candidates.sort((a, b) => order(a.hold, b.hold) || order(a.post, b.post));
    const superseded = [];
    for (const { hold, post } of candidates) {
      if (holdCount.get(hold.id) !== 1 || postCount.get(post.id) !== 1) continue;
      legs.add(hold.id);
      superseded.push(Object.freeze({ pendingId: hold.id, postedId: post.id, account: hold.account,
        pendingAmount: hold.cents / 100, postedAmount: post.cents / 100, pendingDate: hold.date, postedDate: post.date }));
    }
    const result = Object.freeze({ legs, pairs: Object.freeze(pairs), superseded: Object.freeze(superseded) });
    holdReleaseCache.set(txs, { length: txs.length, result });
    return result;
  }

  // Owner 2026-09-08: exact Lunch Money category names Dale and Amanda.
  // Not a substring, not incidental Dale/Amanda tags, notes, or payees,
  // and not the Atlas row labels. Additional aliases live only on the
  // dale-guilt-free / amanda-guilt-free `from` arrays.
  function lunchMoneyGuiltFreeCategoryOwner(label, plan) {
    if (label === 'dale') return 'dale';
    if (label === 'amanda') return 'amanda';
    const cats = (plan && plan.budget && plan.budget.categories) || [];
    let owner = null;
    for (const c of cats) {
      if (!c || (c.id !== 'dale-guilt-free' && c.id !== 'amanda-guilt-free')) continue;
      const aliases = [].concat(c.from || []);
      if (!aliases.some(a => normalizeCategoryLabel(a) === label)) continue;
      const next = c.id === 'dale-guilt-free' ? 'dale' : 'amanda';
      if (owner && owner !== next) return null;
      owner = next;
    }
    return owner;
  }

  function ownerConfirmedBillResult(reason) {
    return {
      kind: 'bill', categoryId: null, householdSpending: false,
      reason, includeReason: reason,
    };
  }

  // A planned mortgage payment the debt walk deducts in this debit's own
  // spending cycle: a plan obligation for the mortgage debt with a positive
  // amount and an occurrence dated inside the cycle that holds the debit's
  // date. A debit in a cycle with no such occurrence (or with no resolvable
  // cycle or date) is not that payment (#1071 follow-up, lead ruling).
  function planHasMortgagePayment(plan, txDate) {
    const day = financialDate(txDate);
    const cycle = day ? spendingCycle(plan, day) : null;
    if (!cycle || !cycle.start || !cycle.end) return false;
    return ((plan && plan.obligations) || []).some(o => o
      && (o.debtId === 'mortgage' || o.id === 'mortgage') && obligationMayBePositive(o)
      && obligationOccurrences(o, cycle.start, cycle.end)
        .some(r => r && r.date >= cycle.start && r.date <= cycle.end && obligationOccurrencePositive(o, r)));
  }

  function merchantRuleMayAssignFuel(tx, label) {
    if ((tx && tx.ownerConfirmedFuel === true) || isOwnerConfirmedFuelTransaction(tx)) return true;
    return lunchMoneyLeftUncategorised(label) && isConfirmedFuelMerchant(tx);
  }

  function merchantRuleMayAssignDogFood(tx, label) {
    return lunchMoneyLeftUncategorised(label) && isDogFoodMerchant(tx);
  }

  function cancelledServiceChargeResult(service) {
    return {
      kind: 'unclassified',
      categoryId: 'uncategorised',
      householdSpending: true,
      reason: 'cancelled-service-charge',
      needsConfirmation: true,
      includeReason: 'cancelled-service-charge',
      atlasRow: null,
      unexpectedStatus: 'cancelled-service-charge',
      cancelledServiceId: service.id,
      cancelledServiceLabel: service.label,
    };
  }

  function cardPaymentOtherSideEvidence(tx) {
    if (!tx) return false;
    // A payee identity and a note that name different cards prove neither card,
    // grouped or not: the card ledger withholds such a group (Codex P1 on #1407),
    // so the debit is held To confirm and counted once as money out.
    if (cardPaymentDestinationConflict(tx)) return false;
    if (tx.parentId != null || tx.isGroup === true) return true;
    if (tx.cardPaymentIdentity === true || isCanadianTireMastercardPayment(tx)
      || normalizeCategoryLabel(tx.kindHint) === 'card-payment') return true;
    return !!definiteNotedCard(tx);
  }

  function unprovenTransferDebit(tx, cls, plan, classifyOpts, pairedToCard, remainingHelocHold) {
    if (!tx || !cls || transactionPendingState(tx) !== 'posted') return null;
    if (tx.accountRole !== 'household-cash'
      || HOUSEHOLD_CHEQUING_IDS.indexOf(householdCashLocationId(tx)) === -1) return null;
    const amt = Number(tx.amount);
    if (!(isFinite(amt) && amt > 0)) return null;
    const hint = normalizeCategoryLabel(tx.kindHint);
    // The classifier's generic reasons only. A proven card identity (TD
    // recipient, issuer and finance identities, the observer's own
    // 'card-payment' stamp) is another reason and stays proven.
    // A category the ledger only leaves out of its totals proves no transfer either: the money left, so it counts once (OD-072).
    const generic = (cls.kind === 'transfer' && ['transfer-label', 'kind-hint', 'exclude-from-totals'].includes(cls.reason))
      || (cls.kind === 'card-payment' && cls.reason === 'kind-hint' && (hint === 'payment' || hint === 'bill-payment'));
    // A payee identity contradicted by its note proves nothing (obs 4 b).
    const conflicted = cardPaymentDestinationConflict(tx);
    if (!generic && !conflicted && cls.reason !== 'proved-payer-receipt') return null;
    // An exact recurring-bill link already accounts for this cash debit.
    if (txMatchesRepresentedBill(tx, classifyOpts)) return null;
    const heldAmount = remainingHelocHold(tx);
    if (heldAmount != null) {
      return heldAmount > 0 ? heldOutflowResult('heloc-payment-above-minimum', { heldAmount }) : null;
    }
    if (!generic && !conflicted) return null;
    if (cardPaymentOtherSideEvidence(tx)) return null;
    if (tx.cardMinimumOwned === true) return null;
    const nearDue = tx.nearDueBillCandidate;
    const nearDueCycle = nearDue ? spendingCycle(plan, tx.date) : null;
    if (nearDue && typeof nearDue.id === 'string' && ISO_CALENDAR_DATE.test(String(nearDue.date))
      && nearDueCycle && nearDue.date >= nearDueCycle.start && nearDue.date <= nearDueCycle.end) return null;
    if (pairedToCard(tx)) return null;
    // Grok Bot condition 3: an owner record of this debit cannot be read, so
    // whether it is a minimum is unknown. Never guessed either way.
    const packet = classifyOpts && (classifyOpts.packet || classifyOpts.currentPeriodActuals);
    // It is still listed To confirm, and the held term is Unavailable.
    if (tx.cardMinimumUnknown === true || !packet || packet.cardMinimumOwnership !== 'available') {
      return heldOutflowResult('transfer-debit-minimum-unknown', { cardMinimumUnknown: true });
    }
    // Grok Bot condition 2: the owner record and the ledger's link disagree
    // (card or occurrence): neither counts it, so it is held and named.
    return heldOutflowResult(conflicted ? 'card-payment-destination-conflict' : 'transfer-debit-unproven',
      tx.cardMinimumDisagreement === true ? { cardMinimumDisagreement: true } : null);
  }

  // The one reader of held outflows for a packet: the classifier's own held
  // rows (Mortgage-labelled, income-category) plus unproven Transfer / Payment
  // debits. The card reconciler runs lazily, once, only when a candidate
  // reaches it. Every held-outflow consumer reads through this.
  function heldOutflowReader(plan, packet, opts, asOf) {
    const classifyOpts = Object.assign({}, opts || {}, { packet, currentPeriodActuals: packet });
    let accepted = null;
    const helocHoldsByPeriod = new Map();
    let helocCoverageReuse;
    let lateReserves;
    // Bills, Weekly, or the earner's own account out of pay that is income already.
    const paysTheLine = tx => HOUSEHOLD_CHEQUING_IDS.includes(householdCashLocationId(tx)) || tx.keptBackLinePayment === true;
    const remainingHelocHold = tx => {
      if (!paysTheLine(tx) || payingSidePayment(tx)?.cardId !== 'heloc') return null;
      const observedAsOf = packet.observationAsOf;
      if (!savingsDate(tx.date) || !savingsDate(observedAsOf) || tx.date > observedAsOf) return null;
      const cycle = spendingCycle(plan, tx.date);
      if (!cycle) return null;
      if (!helocHoldsByPeriod.has(cycle.start)) {
        const billOpts = { ...classifyOpts, periodWindows: [{ ...cycle, id: cycle.start,
          role: cycle.end < observedAsOf ? 'lookback' : 'active' }] };
        // Read the same settlement that owns the Bills deduction. An accepted
        // payer debit without a single eligible minimum keeps its hold.
        billOpts.cardCoverageReuse = helocCoverageReuse = cardCoverageHolderFor(plan, observedAsOf, { ...billOpts, cardCoverageReuse: helocCoverageReuse || billOpts.cardCoverageReuse });
        const billParts = stackBillPartContext(plan);
        const bills = calendarBillSections(plan, observedAsOf, billOpts).bills;
        const minima = bills.filter(row => stackBillPartOf(row, billParts)?.debtId === 'heloc');
        const coverage = minima.length === 1 ? minima[0].minimumCoverage : null;
        let countedCents = coverage?.source === 'Forecast.periodPayerPayments' ? savingsCents(coverage.covered) : null;
        const payerEvidence = billOpts.cardCoverageReuse.helocPaid?.get(cycle.start);
        const holds = new Map();
        if (countedCents > 0 && payerEvidence) {
          // Apply the one minimum to its already-qualified household chequing debits in posting order.
          // A minimum proved paid from Weekly is not another Budget or held outflow; a reimbursement
          // between the household's own accounts is not itself a further payment to the line.
          const householdDebits = payerEvidence.debits.filter(row => paysTheLine(row)
            && !txMatchesRepresentedBill(row, classifyOpts));
          householdDebits.sort((a, b) => a.date.localeCompare(b.date)
            || String(a.coverageRef || a.id).localeCompare(String(b.coverageRef || b.id)));
          for (const debit of householdDebits) {
            const debitCents = cardMoneyCents(debit);
            const overlap = debit.helocRecurringBillOverlap;
            if (overlap && debit.provedPayerReceipt?.cardId === 'heloc'
              && !debit.pendingPostedAmbiguous && !debit.nearDueBillCandidate && !debit.linkedBillMisfit
              && !debit.cardMinimumDisagreement && !debit.cardMinimumUnknown) {
              const matching = bills.filter(row => row.id === overlap.id && row.date === overlap.date);
              const bill = matching.length === 1 ? matching[0] : null;
              // Only the ordinary Bills row's existing deduction can displace the hold.
              if (bill?.kind === 'bill' && bill.payingAccount === BILLS_ACCOUNT_ID && bill.cardPaid !== true
                && billInPeriodAssignedLoad(bill) && !bill.scheduledFeeAllowance && bill.status !== 'pending'
                && (bill.settlement === 'upcoming' || bill.settlement === 'unverified')
                && savingsCents(bill.remaining) === debitCents
                && savingsCents(billAssignedAmount(bill, observedAsOf, billOpts)) === debitCents) {
                holds.set(debit, 0);
                continue;
              }
            }
            const counted = Math.min(debitCents, countedCents);
            holds.set(debit, (debitCents - counted) / 100);
            countedCents -= counted;
          }
        }
        // With no minimum of its own in this bank-date period, a
        // precisely allocated late named payment first uses the previous
        // period's unpaid reserve. Keep the gross bank debit unchanged.
        if (!minima.length) {
          lateReserves ||= lateMinimumReserve(plan, classifyOpts, observedAsOf);
          for (const debit of packet.transactions || []) {
            if (debit.date < cycle.start || debit.date > cycle.end || payingSidePayment(debit)?.cardId !== 'heloc') continue;
            const covered = (lateReserves.get(debit.coverageRef) || []).reduce((sum, part) => sum + part.cents, 0);
            if (covered > 0 && covered <= cardMoneyCents(debit)) holds.set(debit, (cardMoneyCents(debit) - covered) / 100);
          }
        }
        helocHoldsByPeriod.set(cycle.start, holds);
      }
      return helocHoldsByPeriod.get(cycle.start).get(tx);
    };
    const pairedToCard = tx => {
      if (!tx.coverageRef) return false;
      if (!accepted) {
        const recon = reconcileCardPurchases(packet.transactions,
          { plan, asOf: asOf || packet.observationAsOf, packet, debts: opts && opts.debts, paymentDiagnostics: true });
        accepted = recon && recon.acceptedCashRefs instanceof Set ? recon.acceptedCashRefs : new Set();
      }
      return accepted.has(tx.coverageRef);
    };
    return (tx, cls) => {
      const base = cls || classifyCurrentPeriodTransaction(tx, plan, classifyOpts);
      if (!base || base.kind === 'held-outflow') return base;
      // The minimum it settles is off as a minimum; what goes beyond that is off here. Where no single minimum of its period takes any
      // of it (due in another period, two of them, or the payments cannot be read), all of it is off here, as when Bills pays.
      if (base.kind === 'external' && tx.keptBackLinePayment === true && Number(tx.amount) > 0) {
        const beyond = remainingHelocHold(tx);
        if (beyond == null) return heldOutflowResult('transfer-debit-unproven', null);
        return beyond > 0 ? heldOutflowResult('heloc-payment-above-minimum', { heldAmount: beyond }) : base;
      }
      const held = unprovenTransferDebit(tx, base, plan, classifyOpts, pairedToCard, remainingHelocHold);
      return held || base;
    };
  }

  function classifyCurrentPeriodTransactionCore(tx, plan, opts) {
    if (!tx) {
      return { kind: 'unclassified', categoryId: null, householdSpending: false, reason: 'missing' };
    }
    const role = tx.accountRole || null;
    if (role === 'household-external') {
      return {
        kind: 'external', categoryId: null, householdSpending: false,
        reason: 'account-not-household',
      };
    }
    if (role === 'unmapped') {
      return {
        kind: 'unmapped', categoryId: null, householdSpending: true,
        reason: 'unmapped-account',
      };
    }
    // A returned payment is neither spending nor proof of which debit
    // reversed. Keep explicit competing evidence out of automatic totals.
    if (role === 'revolving-credit' && tx.cardPaymentReversal === true && tx.issuerReturnEvidence
        && tx.pending === false && tx.savingsPostingEvidence === 'posted' && tx.amount > 0) {
      // A disputed return cannot fall through as a purchase. Its amount
      // also cannot establish which payment survived.
      if (tx.contradictoryEvidence || tx.pendingPostedAmbiguous || tx.pendingPostedDuplicate
          || tx.issuerReturnEvidence !== 'posted' || tx.representedBill || tx.linkedBillMisfit || tx.nearDueBillCandidate
          || tx.pendingBillCopy || tx.isGroup || tx.parentId != null) {
        return { kind: 'held-outflow', householdSpending: false, categoryId: null, needsConfirmation: true,
          reason: 'card-return-conflict', includeReason: 'card-return-conflict', atlasRow: null };
      }
      return { kind: 'transfer', householdSpending: false, categoryId: null, reason: 'posted-card-return' };
    }
    if (tx.billReturnMate && role === 'household-cash' && tx.pending === false && !tx.representedBill) {
      const rows = (opts?.currentPeriodActuals || opts?.packet)?.transactions;
      const mate = Array.isArray(rows) && rows.find(row => row.id === tx.billReturnMate);
      if (mate && mate.billReturnMate === tx.id && mate.atlasAccountId === tx.atlasAccountId
          && mate.pending === false && !mate.representedBill && mate.amount === -tx.amount
          && mate.savingsPostingEvidence === 'posted' && tx.savingsPostingEvidence === 'posted') {
        return { kind: 'bill', categoryId: null, householdSpending: false, reason: 'returned-bill-payment' };
      }
    }
    if (isTdCardPaymentIdentity(tx)) {
      return { kind: 'card-payment', categoryId: null, householdSpending: false,
        reason: 'td-card-recipient-identity' };
    }
    const proven = provenInternalMovementForTx(tx, opts || {});
    if (proven && proven.movement) {
      const movement = proven.movement;
      return {
        kind: 'internal-movement',
        categoryId: null,
        householdSpending: false,
        reason: 'proven-household-internal-movement',
        includeReason: 'proven-household-internal-movement',
        atlasRow: null,
        internalMovement: true,
        sourceAccountId: movement.sourceAccountId,
        destinationAccountId: movement.destinationAccountId,
        counterpartTransactionId: proven.role === 'source'
          ? movement.destinationTransactionId
          : movement.sourceTransactionId,
        tfrReference: movement.tfrReference,
        direction: proven.role,
        amount: movement.amount,
        date: movement.date,
      };
    }
    // A native receiving leg can change an account balance without qualifying
    // as either household income or a refund while its source is unresolved.
    if (householdCashLocationId(tx) && tx.bankTfrReceipt === true && !competingTransferCardEvidence(tx)
        && Number(tx.amount) < -EPSILON) {
      return { kind: 'transfer', categoryId: null, householdSpending: false, reason: 'transfer-label' };
    }
    if (tx.isIncome === true) {
      // A debit in an income category is money leaving, never income. It is
      // classified exactly as the same debit without the income flag, so
      // every other owner (represented bill, card or debt payment, transfer,
      // business, cancelled service) still claims it and it is counted once.
      // Only when it would otherwise be household spending is it held
      // (rank 18): which income occurrence it reverses (if any) is not
      // provable here, so it is To confirm, never consumption, and its cash
      // still leaves once instead of vanishing or flipping sign.
      const signed = Number(tx.amount);
      if (isFinite(signed) && signed > 0) {
        const asDebit = classifyCurrentPeriodTransaction(
          Object.assign({}, tx, { isIncome: false }), plan, opts);
        if (asDebit && asDebit.householdSpending === true) {
          // Household cash only (see withMortgageDueNote): a card or Savings
          // row keeps the incumbent confirmation row.
          return tx.accountRole === 'household-cash'
            ? heldOutflowResult('income-category-debit')
            : confirmationResult('income-category-debit', 'income-category-debit');
        }
        return asDebit;
      }
      return { kind: 'income', categoryId: null, householdSpending: false, reason: 'income' };
    }
    // A4b (#820/#722): a charge or refund the re-validated link publication
    // attributes to exactly one savings item belongs to that item only. It
    // leaves Household and Other; cash movement and card liability stay
    // with their own owners (the card ledger still holds it as a purchase).
    // CORE1-r4 R13 (amendment 3.5, coordinator default): only the exact goal tag proves Savings paid. A link-only member with no
    // goal tag is ordinary spending in its own category (or Other); its goal list and Spent read the link evidence, unchanged.
    const itemMember = savingsItemMember(tx, plan, opts);
    if (itemMember && itemMember.tagged === true) {
      return { kind: 'savings-item', categoryId: null, householdSpending: false,
        reason: 'savings-item-attribution', includeReason: 'savings-item-attribution', atlasRow: null,
        occurrenceKey: itemMember.occurrenceKey, direction: itemMember.direction,
        // #1893: the membership already says whether the exact savings tag (not a category link) attributes the row. A
        // tagged purchase is paid from its item's pot (#1804); the card publication needs that to keep an unpaid minimum.
        ...(itemMember.tagged === true ? { tagged: true } : {}) };
    }
    const amt = Number(tx.amount);
    if (isFinite(amt) && amt < 0) {
      const refund = { kind: 'refund', categoryId: null, householdSpending: false, reason: 'refund' };
      // Rule 17 (#1839): a posted rewards credit keeps its ledger category. Only the ledger's existing
      // qualified group can include it with a purchase. The credit itself settles no repayment.
      if (role === 'revolving-credit' && tx.pending === false && tx.savingsPostingEvidence === 'posted'
          && isTdRewardsRedemptionCredit(tx)
          && (!linkedCategoryRefund(tx, refund, plan, opts) || bareGroupFlag(tx, opts))) {
        return { kind: 'rewards-redemption', categoryId: null, categoryLabel: tx.categoryLabel ?? null,
          householdSpending: false, reason: 'td-rewards-redemption' };
      }
      return refund;
    }
    // A receipt already proved for one card is still that payment after a category edit, so Budget
    // does not deduct it again as groceries. A conflict is not this proof and falls through.
    if (acceptedProvedPayerReceipt(tx)) {
      return { kind: 'card-payment', categoryId: null, householdSpending: false, reason: 'proved-payer-receipt' };
    }
    // So is a line-of-credit payment both of whose sides the bank posted (lineOfCreditPayments), whatever its category says.
    if (tx.cardPaymentCreditPair === true && tx.cardPaymentNoteDestination === 'heloc') {
      return { kind: 'transfer', categoryId: null, householdSpending: false, reason: 'transfer-label' };
    }
    const hint = normalizeCategoryLabel(tx.kindHint);
    if (hint === 'payment' || hint === 'card-payment' || hint === 'bill-payment') {
      return { kind: 'card-payment', categoryId: null, householdSpending: false, reason: 'kind-hint' };
    }
    if (hint === 'transfer' || hint === 'internal-transfer') {
      return { kind: 'transfer', categoryId: null, householdSpending: false, reason: 'kind-hint' };
    }
    // Dale 2026-09-02: CAN TIRE MC is the Canadian Tire Mastercard payment.
    // The provider label (Pets, Shopping, Household, none) does not decide.
    if (isCanadianTireMastercardPayment(tx)) {
      return {
        kind: 'card-payment', categoryId: null, householdSpending: false,
        reason: 'debt-payment-identity', includeReason: 'debt-payment-identity',
      };
    }
    // Dale 2026-09-09: issuer-posted revolving CC finance charges are
    // debt/interest cost. The provider Shopping / Pets label does not
    // decide. Chequing overdraft interest is not this identity.
    if (isRevolvingCardFinanceCharge(tx)) {
      return {
        kind: 'interest', categoryId: null, householdSpending: false,
        reason: 'revolving-finance-charge', includeReason: 'revolving-finance-charge',
      };
    }
    if (isHelocFinanceCharge(tx)) {
      return {
        kind: 'interest', categoryId: null, householdSpending: false,
        reason: 'heloc-capitalised-interest', includeReason: 'heloc-capitalised-interest',
      };
    }
    // The rest of a late bill payment (withLateBillRest) is Other spending, whatever category the payment is filed in.
    if (tx.beyondLateBill === true) return confirmationResult('beyond-late-bill');
    const label = normalizeCategoryLabel(tx.categoryLabel);
    // Every credit already returned 'refund' above, so a row under a refund /
    // reimbursement label here is a debit: money leaving. It is not an
    // invisible refund; it flows through the owner checks below (represented
    // bill, debt or card payment, transfer, business) so it is counted once,
    // and otherwise lands in household spending.
    // Finish-line audit finding 4 (3b): a "Personal Loan Payment" label alone
    // no longer drops the row. A planned loan payment matches its represented
    // bill below; an unplanned one is Other spending, counted, because no
    // planned payment deducts its cash anywhere else.
    // An e-transfer to a person is no transfer of the household's own: still pending, it counts as a pending debit in any category does (OD-072).
    const sentPending = tx.eTransferDescriptor === true && tx.pending === true && tx.accountRole === 'household-cash' && !cardPaymentOtherSideEvidence(tx);
    if (!sentPending && TRANSFER_CATEGORY_LABELS.has(label)) {
      return { kind: 'transfer', categoryId: null, householdSpending: false, reason: 'transfer-label' };
    }
    // Incumbent plan.budget.excluded / Business wins before cancelled-service
    // merchant identity: a Business row is not household Other Spending.
    const excludedEarly = ((plan && plan.budget && plan.budget.excluded) || []);
    for (const row of excludedEarly) {
      const from = normalizeCategoryLabel(row && (row.from || row.label));
      if (from && from === label) {
        return { kind: 'business', categoryId: null, householdSpending: false, reason: 'excluded' };
      }
    }
    const cancelledService = cancelledServiceForTransaction(tx, plan);
    if (cancelledService) return cancelledServiceChargeResult(cancelledService);
    if (txMatchesRepresentedBill(tx, opts || {})) {
      return {
        kind: 'bill', categoryId: null, householdSpending: false,
        reason: 'represented-bill', includeReason: 'represented-bill',
      };
    }
    // #962 D3: a debit carrying a bill's identity within days of its due
    // date is a probable payment of that bill, held To confirm. It is not
    // household spending and it settles nothing; the bill stays reserved.
    // The hold applies only when the occurrence falls in the debit's own
    // spending cycle, where that occurrence's reserve stands in for the
    // debit. Across a payday (or with no resolvable cycle) the debit stays
    // household spending in its own period, as without the flag, so it is
    // never deducted nowhere (#965 review 6717183500).
    const nearDue = tx.nearDueBillCandidate;
    if (nearDueBillCandidateHeld(plan, tx)) {
      return {
        kind: 'bill', categoryId: null, householdSpending: false,
        reason: 'near-due-bill-unconfirmed', includeReason: 'near-due-bill-unconfirmed',
        billCandidate: { id: nearDue.id, date: nearDue.date },
      };
    }
    // A unique pending revolving match of a still-due card-paid bill is
    // that bill, not household spending. It does not settle representedEvents.
    if (tx.pending === true && tx.pendingMatchingCardPaidBill === true) {
      return {
        kind: 'bill', categoryId: null, householdSpending: false,
        reason: 'pending-matching-card-paid-bill',
        includeReason: 'pending-matching-card-paid-bill',
      };
    }
    if (isOwnerConfirmedSpotifyTransaction(tx)) {
      return ownerConfirmedBillResult('owner-confirmed-spotify');
    }
    if (isOwnerConfirmedNobleOccurrence(tx)) {
      return ownerConfirmedBillResult('owner-confirmed-noble-occurrence');
    }
    // A pending card charge whose payee identifies a still-due card-paid
    // bill at a different amount is not that bill: it stays visible,
    // deducted household spending that needs confirmation, whatever its
    // category label (a "Bills" or "Subscriptions" label must not hide it).
    if (tx.pending === true && tx.pendingMatchingCardPaidBill !== true
        && tx.pendingPossibleCardPaidBill && typeof tx.pendingPossibleCardPaidBill.id === 'string') {
      return confirmationResult('possible-card-paid-bill-new-price', 'possible-card-paid-bill-new-price');
    }
    // Owner 2026-09-08: Lunch Money category Dale / Amanda assigns the
    // corresponding guilt-free row. Fresh ingested categoryLabel wins over
    // incidental tag/note/personalOwner mapping and over Cursor /
    // Amazon+travelvisa merchant ownership when the two disagree.
    const lunchMoneyGuiltFree = lunchMoneyGuiltFreeCategoryOwner(label, plan);
    if (lunchMoneyGuiltFree) {
      const excluded = ((plan && plan.budget && plan.budget.excluded) || []);
      for (const row of excluded) {
        const from = normalizeCategoryLabel(row && (row.from || row.label));
        if (from && from === label) {
          return { kind: 'business', categoryId: null, householdSpending: false, reason: 'excluded' };
        }
      }
      if (lunchMoneyGuiltFree === 'dale') {
        return spendResult('dale-guilt-free', 'lunchmoney-category-dale');
      }
      return spendResult('amanda-guilt-free', 'lunchmoney-category-amanda');
    }
    if (lunchMoneyLeftUncategorised(label) && isDaleGuiltFreeMerchant(tx)) {
      const excluded = ((plan && plan.budget && plan.budget.excluded) || []);
      for (const row of excluded) {
        const from = normalizeCategoryLabel(row && (row.from || row.label));
        if (from && from === label) {
          return { kind: 'business', categoryId: null, householdSpending: false, reason: 'excluded' };
        }
      }
      return spendResult('dale-guilt-free', 'dale-guilt-free-merchant');
    }
    // Dale 2026-09-03: Amazon + travelvisa is Amanda guilt-free. Incidental
    // Dale/Amanda tags, notes, or payees do not override it. A current
    // Lunch Money category named Dale already returned above. Incumbent
    // plan.budget.excluded / Business still wins. Not a Prime bill.
    if (lunchMoneyLeftUncategorised(label) && isAmandaAmazonTravelVisa(tx)) {
      const excluded = ((plan && plan.budget && plan.budget.excluded) || []);
      for (const row of excluded) {
        const from = normalizeCategoryLabel(row && (row.from || row.label));
        if (from && from === label) {
          return { kind: 'business', categoryId: null, householdSpending: false, reason: 'excluded' };
        }
      }
      return spendResult('amanda-guilt-free', 'amanda-amazon-travelvisa');
    }
    // Dale 2026-09-02: PITT MEADOWS CE is Fuel.
    // H1: only for a row Lunch Money left uncategorised. Incumbent plan.budget.excluded / Business
    // still wins.
    if (merchantRuleMayAssignFuel(tx, label)) {
      const excluded = ((plan && plan.budget && plan.budget.excluded) || []);
      for (const row of excluded) {
        const from = normalizeCategoryLabel(row && (row.from || row.label));
        if (from && from === label) {
          return { kind: 'business', categoryId: null, householdSpending: false, reason: 'excluded' };
        }
      }
      return spendResult('fuel', 'fuel-merchant');
    }
    // Keep the incumbent issuer-fee classification on revolving cards.
    // A cash-account fee label alone does not identify a scheduled bill.
    // A bill-type category label (Insurance, Subscriptions, ...) alone does
    // not either: a row is a bill only when it matches a planned bill
    // (represented-bill or pending card-paid bill above). An unmatched one
    // falls through to the ordinary category rules and, unmapped, stays
    // visible and deducted in Other spending (needs confirmation).
    // Mortgage keeps the incumbent exclusion only while the plan holds a
    // planned mortgage payment in the debit's own spending cycle: that cash is the secured-debt payment the
    // debt walk already deducts, so counting the row again would deduct it
    // twice. With no planned mortgage payment nothing else deducts it, so it
    // falls through and is Other spending, counted (finish-line audit
    // finding 4, 3a). An issuer "Other Bank Fees" charge on a card is not a
    // planned bill unless it matched one above; it falls through to Other
    // spending like any unmatched bill-type label (3c).
    if (label === 'mortgage' && planHasMortgagePayment(plan, tx && tx.date)) {
      return {
        kind: 'bill', categoryId: null, householdSpending: false,
        reason: 'bill-label', includeReason: 'bill-label',
      };
    }
    if (isLunchMoneyLinkedDogFood(tx, plan)) {
      return spendResult('pets', 'dog-food-lunchmoney-link');
    }
    if (merchantRuleMayAssignDogFood(tx, label)) {
      return spendResult('pets', 'dog-food-merchant');
    }
    if (lunchMoneyLeftUncategorised(label) && isConfirmedGroceryMerchant(tx)) {
      const excluded = ((plan && plan.budget && plan.budget.excluded) || []);
      for (const row of excluded) {
        const from = normalizeCategoryLabel(row && (row.from || row.label));
        if (from && from === label) {
          return { kind: 'business', categoryId: null, householdSpending: false, reason: 'excluded' };
        }
      }
      return spendResult('groceries', 'grocery-merchant');
    }
    if (isCanadianTireMerchant(tx)) {
      return confirmationResult('canadian-tire-unconfirmed', 'canadian-tire-unconfirmed');
    }
    if (EATING_OUT_LABELS.has(label)) {
      return spendResult('restaurants', 'eating-out-category');
    }
    const excluded = ((plan && plan.budget && plan.budget.excluded) || []);
    for (const row of excluded) {
      const from = normalizeCategoryLabel(row && (row.from || row.label));
      if (from && from === label) {
        return { kind: 'business', categoryId: null, householdSpending: false, reason: 'excluded' };
      }
    }
    const cats = (plan && plan.budget && plan.budget.categories) || [];
    let matched = null;
    for (const c of cats) {
      if (!c || !c.id) continue;
      const aliases = [c.id, c.label].concat(c.from || []);
      if (!aliases.some(a => normalizeCategoryLabel(a) === label)) continue;
      if (matched && matched.id !== c.id) {
        return confirmationResult('ambiguous-category', 'ambiguous-category');
      }
      matched = c;
    }
    // A bills-only budget category (Insurance, Subscriptions, Telecom) is
    // paid through planned bills. A row reaching here matched no planned
    // bill (represented-bill / pending card-paid bill returned above), so
    // it is not already covered: it stays visible, deducted household
    // spending that needs confirmation. plan.budget.excluded still wins.
    if (matched && BILL_BUDGET_IDS.has(matched.id)) {
      return confirmationResult('bills-only-unmatched', 'bills-only-unmatched:' + matched.id);
    }
    if (matched && payeeDisagreesWithBudgetCategory(tx, matched.id)) {
      return confirmationResult(
        'payee-category-contradiction',
        'payee-category-contradiction'
      );
    }
    if (matched && matched.id === 'fuel') {
      if (isConvenienceStoreMerchant(tx) && !hasExplicitFuelEvidence(tx)) {
        return confirmationResult(
          'convenience-store-unconfirmed-fuel',
          'convenience-store-unconfirmed-fuel'
        );
      }
      if (!txHasMerchantIdentity(tx) && !hasExplicitFuelEvidence(tx)) {
        return confirmationResult('fuel-merchant-missing', 'fuel-merchant-missing');
      }
      return spendResult('fuel', 'fuel-category');
    }
    if (matched && matched.id === 'groceries') {
      // H1: an explicit Lunch Money Groceries category stays Groceries; the
      // dog-food merchant rule no longer moves it to Pets.
      // When Lunch Money's Groceries agrees with an owner-confirmed grocery
      // merchant, that agreement is confirmed Groceries (as before H1).
      if (isConfirmedGroceryMerchant(tx)) {
        return spendResult('groceries', 'grocery-merchant');
      }
      if (!txHasMerchantIdentity(tx)) {
        return confirmationResult('grocery-merchant-missing', 'grocery-merchant-missing');
      }
      if (isUncertainGroceryMerchant(tx)) {
        return confirmationResult('grocery-merchant-unconfirmed', 'grocery-merchant-unconfirmed');
      }
      // Finish-line audit finding 4 (Dale 6785314627 / 6785378997): Lunch
      // Money's category is the authority. A note or tag word ("mixed",
      // "household", "split", "restaurant", "eating out", or Atlas's own
      // "item:" notes) never moves a row Lunch Money filed as Groceries.
      return spendResult('groceries', 'groceries-category');
    }
    if (matched && matched.id === 'pets') {
      // CORE1-r4 R4, B5c (rule 17): the ledger category decides. A row filed in the category the plan maps to Pets counts in
      // the Pets row whatever its payee (it was held as pets-not-dog-food and counted in Other spending).
      if (!isDogFoodMerchant(tx)) return spendResult('pets', 'pets-category');
      return spendResult('pets', 'dog-food-merchant');
    }
    if (matched && matched.id === PERSONAL_SHOPPING_ID) {
      const owner = personalSpendOwner(tx);
      if (owner === 'excluded') {
        return {
          kind: 'business', categoryId: null, householdSpending: false,
          reason: 'personal-excluded', includeReason: 'personal-excluded',
        };
      }
      // Owner decision (Dale, #821, 2026-11-30; #1760): both facts count. The ledger's
      // category (Shopping) decides the budget row; the owner tag or note also counts
      // the purchase toward that person's allowance. Neither overrides the other. A
      // purchase counted toward a person is still listed in the Shopping row, and is
      // counted once in the household total.
      if (owner === 'dale') {
        return Object.assign(spendResult(DALE_GUILT_FREE_ID, 'owner-evidence-dale'), { alsoListedIn: PERSONAL_SHOPPING_ID });
      }
      if (owner === 'amanda') {
        return Object.assign(spendResult(AMANDA_GUILT_FREE_ID, 'owner-evidence-amanda'), { alsoListedIn: PERSONAL_SHOPPING_ID });
      }
      return spendResult(PERSONAL_SHOPPING_ID, 'category:shopping');
    }
    if (matched && matched.id === DALE_GUILT_FREE_ID) {
      return spendResult(DALE_GUILT_FREE_ID, 'lunchmoney-category-dale');
    }
    if (matched && matched.id === AMANDA_GUILT_FREE_ID) {
      return spendResult(AMANDA_GUILT_FREE_ID, 'lunchmoney-category-amanda');
    }
    if (matched) {
      return spendResult(matched.id, 'category:' + matched.id);
    }
    // Lunch Money (and equivalents) mark transfers/payments exclude-from-totals.
    // That identity is not a merchant guess. An unmatched excluded row is not
    // household category spending and is not silently dropped: it is counted
    // as a transfer so the household can still see it was observed. A row the ledger did give a category is no transfer:
    // it is unsorted spending, in Other, pending as posted, like any category the plan does not name (Amendments 3.3, 3.9).
    // The household's own transfers and card payments filed there keep their own ways.
    const spent = !!label && !lunchMoneyLeftUncategorised(label) && !tx.kindHint && (tx.accountRole === 'revolving-credit'
      || tx.accountRole === 'household-cash' && tx.internalTransferIdentity !== true && tx.tfrDirection == null && !cardPaymentOtherSideEvidence(tx));
    if (tx.excludeFromTotals === true && !spent) {
      return {
        kind: 'transfer', categoryId: null, householdSpending: false,
        reason: 'exclude-from-totals',
      };
    }
    return confirmationResult(
      label ? 'unmapped-label' : 'no-category',
      label ? 'unmapped-label' : 'no-category'
    );
  }

  // Outgoing e-transfer review population (Atlas decision, 2026-10-12).
  // Additional visibility only: these helpers only read the packet row and
  // the classification the incumbent sumCategoryActuals loop already
  // computed. They never change a classification, a total, excluded.*,
  // unclassified.*, or categoryRemainingClaim.
  function outgoingETransferCardPaymentIdentity(tx) {
    if (!tx) return false;
    if (tx.cardPaymentIdentity === true) return true;
    if (isCanadianTireMastercardPayment(tx)) return true;
    const hint = normalizeCategoryLabel(tx.kindHint);
    if (hint === 'payment' || hint === 'card-payment' || hint === 'bill-payment') return true;
    const label = normalizeCategoryLabel(tx.categoryLabel);
    return DEBT_PAYMENT_CATEGORY_LABELS.has(label)
      || label === 'credit card payment' || label === 'cc payment';
  }

  // A confirmed named category (a plan budget category, an owner guilt-free
  // label, or another closed named label set) excludes the row even when an
  // early transfer return in classifyCurrentPeriodTransaction kept its kind
  // transfer/unclassified: category resolution cannot be assumed from kind
  // alone. The transfer labels themselves are the population's own labels
  // and do not exclude.
  function outgoingETransferNamedCategory(tx, plan) {
    const label = normalizeCategoryLabel(tx && tx.categoryLabel);
    if (!label || TRANSFER_CATEGORY_LABELS.has(label)) return false;
    // Canonical `uncategorised` is the remainder bucket, not a trusted named
    // category (the same rule categoryRemainingClaimFrom states): the plan
    // carries it as a category, so without this guard every flagged row the
    // owner has not categorised would be excluded by its own bucket and
    // vanish from the review list.
    if (label === 'uncategorised') return false;
    if (lunchMoneyGuiltFreeCategoryOwner(label, plan)) return true;
    if (EATING_OUT_LABELS.has(label) || BILL_CATEGORY_LABELS.has(label)
      || REFUND_LABELS.has(label) || DEBT_PAYMENT_CATEGORY_LABELS.has(label)) return true;
    const excluded = ((plan && plan.budget && plan.budget.excluded) || []);
    for (const row of excluded) {
      if (normalizeCategoryLabel(row && (row.from || row.label)) === label) return true;
    }
    const cats = (plan && plan.budget && plan.budget.categories) || [];
    for (const c of cats) {
      if (!c) continue;
      const aliases = [c.id, c.label].concat(c.from || []);
      if (aliases.some(a => normalizeCategoryLabel(a) === label)) return true;
    }
    return false;
  }

  function outgoingETransferEligible(tx, cls, plan, classifyOpts) {
    if (!tx || tx.outgoingETransferIdentity !== true) return false;
    if (tx.accountRole !== 'household-cash') return false;
    const amt = Number(tx.amount);
    if (!isFinite(amt) || !(amt > 0)) return false;
    // Population: transfer- and unclassified-classified rows, plus rows the
    // classifier could only place in the canonical `uncategorised` remainder
    // bucket (kind 'spend' there is a bucket assignment, not a confirmed
    // category — a flagged row must stay visible regardless of that state).
    // Named-category spend is admitted never; the direct checks below and
    // the named-category guard still exclude every resolved row.
    if (!cls || (cls.kind !== 'transfer' && cls.kind !== 'unclassified'
      && !(cls.kind === 'spend'
        && (cls.categoryId || 'uncategorised') === 'uncategorised'))) return false;
    // Direct row/packet checks, not kind alone: classify returns transfer
    // before ever evaluating the represented-bill and pending-card-paid-bill
    // rules, and a card payment can arrive classified as transfer.
    if (provenInternalMovementForTx(tx, classifyOpts)) return false;
    if (outgoingETransferCardPaymentIdentity(tx)) return false;
    if (txMatchesRepresentedBill(tx, classifyOpts)) return false;
    if (tx.pending === true && tx.pendingMatchingCardPaidBill === true) return false;
    if (outgoingETransferNamedCategory(tx, plan)) return false;
    return true;
  }

  // The pending card payments that encumber household cash: a pending debit
  // out of a household chequing account that is either #1388's unproven class
  // (a generic Transfer / Payment label or kind hint, a card-payment category)
  // or an identified card payment (classified 'card-payment'). A proven
  // internal movement and a debit that represents a planned bill (its reserve
  // already holds it) are never here. Posted rows are never here: #1388 holds
  // them, or the card ledger pays them (#1394).
  function pendingCardPaymentEncumbers(tx, cls, classifyOpts, asOf) {
    if (!tx || !cls || transactionPendingState(tx) !== 'pending') return false;
    if (tx.accountRole !== 'household-cash' || HOUSEHOLD_CHEQUING_IDS.indexOf(householdCashLocationId(tx)) === -1) return false;
    const amt = Number(tx.amount);
    if (!(isFinite(amt) && amt > 0)) return false;
    const unproven = cls.kind === 'transfer' && (cls.reason === 'transfer-label' || cls.reason === 'kind-hint');
    if (!unproven && cls.kind !== 'card-payment') return false;
    if (provenInternalMovementForTx(tx, classifyOpts || {})) return false;
    // A uniquely paired pending transfer does not encumber cash as a card
    // payment. Its counterpart must be observable by this as-of (Atlas, #1413).
    if (pendingInternalMovementLeg(tx, classifyOpts, asOf)) return false;
    if (txMatchesRepresentedBill(tx, classifyOpts || {})) return false;
    return true;
  }

  // Cached per packet and per as-of: the pairing reads only rows dated on or
  // before the consumer's as-of (the same bound sumCategoryActuals applies), so
  // a counterpart that is not yet observable never exempts a pending debit.
  const pendingInternalMovementCache = new WeakMap();

  function pendingInternalMovementLeg(tx, classifyOpts, asOf) {
    const packet = currentPeriodActualsPacket(classifyOpts) || (classifyOpts && classifyOpts.packet);
    if (!packet || !Array.isArray(packet.transactions) || tx.id == null) return false;
    const key = typeof asOf === 'string' && asOf ? asOf : '';
    let byAsOf = pendingInternalMovementCache.get(packet);
    if (!byAsOf) { byAsOf = new Map(); pendingInternalMovementCache.set(packet, byAsOf); }
    let pairedSources = byAsOf.get(key);
    if (!pairedSources) {
      const observable = packet.transactions.filter(row => row && typeof row.date === 'string' && row.date
        && (!key || row.date <= key));
      pairedSources = pairHouseholdInternalMovements(observable, { pendingEncumbranceOnly: true }).pairedPendingSourceIds;
      byAsOf.set(key, pairedSources);
    }
    return pairedSources.has(String(tx.id));
  }

  // Rule 17 (#2048): a posted child may count while its group is still open.
  // Only the ledger's own parent ID and posting evidence decide membership.
  function budgetGroupPosting(packet) {
    const groups = new Map(), byRow = new Map(), unposted = new Set();
    const rows = Array.isArray(packet?.transactions) ? packet.transactions : [];
    const lacksPosting = row => row.pending === true
      || (Object.hasOwn(row, 'savingsPostingEvidence') && row.savingsPostingEvidence !== 'posted');
    for (const parent of rows) {
      if (parent?.isLedgerGroup !== true || parent.isGroup !== true || parent.id == null) continue;
      const group = { parent, hasChildRows: false, toConfirm: parent.groupMembersIncomplete === true };
      groups.set(String(parent.id), group);
      byRow.set(parent, group);
    }
    if (!groups.size) return { byRow, unposted };
    for (const row of rows) {
      if (row?.parentId == null) continue;
      const group = groups.get(String(row.parentId));
      if (!group || group.parent === row) continue;
      group.hasChildRows = true;
      byRow.set(row, group);
      if (lacksPosting(row)) {
        group.toConfirm = true;
        unposted.add(row);
      }
    }
    for (const group of groups.values()) {
      if (!group.hasChildRows && lacksPosting(group.parent)) {
        group.toConfirm = true;
        unposted.add(group.parent);
      }
    }
    return { byRow, unposted };
  }

  function budgetSupportingRowSink(packet, opts, rows) {
    const { byRow, unposted } = budgetGroupPosting(packet);
    function addSupportingRow(tx, cls, amount) {
      const group = byRow.get(tx);
      if (group?.toConfirm) opts?.recordBudgetGroupToConfirm?.(group.parent, cls, tx, unposted.has(tx));
      // The Bills stock projection also reads independent pending cash
      // encumbrance. Those rows stay out of Budget Spent.
      const pendingCash = opts?.includePendingGroupCash === true && tx.pending === true
        && tx.accountRole === 'household-cash' && amount > 0;
      if (!unposted.has(tx) || pendingCash) rows.push({ tx, cls, amount });
    }
    return { unposted, add: addSupportingRow };
  }

  // #2458: a native ledger group flag with no member rows, no declared members and no parent is a bare flag. It proves no
  // purchase, so it never turns a qualified rewards credit into a refund. A credit with member rows,
  // or one that is itself a member of a group, keeps the existing grouped-refund reading.
  function bareGroupFlag(tx, opts) {
    if (!tx || tx.isGroup !== true || tx.isLedgerGroup !== true || tx.parentId != null) return false;
    if (tx.groupDeclaresMembers === true) return false;
    const packet = opts && (opts.packet || opts.currentPeriodActuals);
    const rows = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
    return !(tx.id != null && rows.some(row => row && row !== tx && row.parentId != null && String(row.parentId) === String(tx.id)));
  }

  // #2755: a refund that the ledger's from-pay tag proves goes back where its purchase stands, whatever that is: a category without a
  // Budget row and a purchase without a category stand in Other spending. Null for every other refund, and for what is no household spending.
  function paidFromPayCategory(tx, asCharge) {
    return tx.refundPaidFromPay === true && asCharge?.householdSpending === true && ['spend', 'unclassified'].includes(asCharge.kind)
      ? asCharge.categoryId || 'uncategorised' : null;
  }

  // Is this credit income, or may it still turn out to be? Asked of the income reader itself (calendarIncomeSections) over the credit's own
  // pay period; nothing is decided here. It is income when the reader lists it on any income row, and it may be while the reader still
  // waits for an income of that period without a receipt it accepts. The reader takes no card credit.
  // `asked`: what a recommend already knows of a period, as far into it, from the same rows and plan (moneyBackReading). Without it, only this call's own.
  function incomeCredits(packet, plan, opts, through, asked = new Map()) {
    const rowsOf = cycle => {
      const asOf = through && through < cycle.end ? through : cycle.end, key = cycle.start + ' ' + cycle.end + ' ' + asOf;
      if (!asked.has(key)) {
        const window = { id: 'period', start: cycle.start, end: cycle.end };
        asked.set(key, late('qualifyHistoricalScheduledIncome')(late('calendarIncomeSections')(plan, asOf, [window], opts).period || [], window, opts));
      }
      return asked.get(key);
    };
    return tx => {
      if (tx.accountRole !== 'household-cash') return false;
      if (late('isGenuineOtherIncomeTransaction')(tx, plan, opts) || late('txMatchesScheduledIncome')(tx, plan, opts)) return true;
      const cycle = spendingCycle(plan, tx.date);
      return !!cycle && rowsOf(cycle).some(row => (Array.isArray(row.recon) && row.recon.length
        ? row.recon.some(item => item && item.id != null && String(item.id) === String(tx.id))
        : !late('historicalSettlementProven')(row)));
    };
  }

  // ONE RULE FOR MONEY THAT COMES BACK (#1706, #2511, #2519, #2536, #2591, #2624, #2687; the paper is comment 8203724884 on #2488).
  // A posted credit is a return only when a purchase can be pointed at, and then it undoes what that purchase took off: once, in the pay
  // period in which it posts (the owner, Dec 4: "the refund row counts when it appears"; Dec 5: counted against its purchase). The purchase is
  // proved by the ledger's own group, whose credits never leave it (#1706: the rest of such a credit stays unmatched), or by the shop: the observer
  // names the purchases of the same shop (moneyBackFrom, provider-observe.js), as far as MONEY_BACK_QUESTIONS below allows. Every purchase gives back
  // what it cost and no more, to all credits together: what came back is used up for every later credit, whatever proved it. What a goal paid is the
  // goal's: a credit with the goal's tag is read there alone (forecast-savings.js), and one without it never takes a goal's purchase here.
  // A credit of no known shop that the ledger files under a named category lowers that category in the same period only, down to zero (CORE1-r4 R23).
  // Any other credit changes no figure; it lists on its own. One reading per packet, plan and window: the Budget rows, the category sums, the list of
  // unlinked refunds, the card payments, and so the page, the finished period and both saves, all get the same answer and decide nothing themselves.
  // Three of the paper's questions would change the owner's answer of Dec 5 (#821, 7438245194: payee, account and category match exactly one purchase
  // within a stated window). Until the owner answers, each stays as it was before this rule. One line each; the paper recommends true, true and 90.
  // The ledger's own group needs none of them: it always wins.
  const MONEY_BACK_QUESTIONS = {
    otherAccountOrLine: false, // question 2: the same shop, but the credit stands on another account or line
    severalPurchases: false, // question 3: two or more purchases at the shop fit
    daysAfterPurchase: 0, // question 6: how long after the purchase; 0 = in the purchase's own pay period only
  };
  // May this credit give back this purchase of the same shop? `start` is the first day of the credit's pay period.
  const moneyBackFits = (row, buy, start) => {
    const asked = MONEY_BACK_QUESTIONS, line = normalizeCategoryLabel(row.categoryLabel || ''), account = row.atlasAccountId ?? row.account;
    return (asked.daysAfterPurchase > 0 ? diffDays(buy.date, row.date) <= asked.daysAfterPurchase : buy.date >= start)
      && (asked.otherAccountOrLine || !!line && line === normalizeCategoryLabel(buy.categoryLabel || '') && account != null && account === (buy.atlasAccountId ?? buy.account));
  };
  // A credit that has not posted yet: does its shop already say which purchase it gives back?
  function moneyBackExpected(tx, packet, plan, { pendingPurposeOnly = false } = {}) {
    const start = spendingCycle(plan, tx.date)?.start, ids = new Set((tx.moneyBackFrom || []).map(String));
    const fits = start ? packet.transactions.filter(buy => buy && buy.id != null && ids.has(String(buy.id)) && moneyBackFits(tx, buy, start)) : [];
    // A pending, unallocated shop credit moves no money. Several same-account,
    // same-line purchases suffice to identify its possible purpose, not to
    // choose an original or allocate a posted refund. Keep the posted rule.
    return fits.length === 1 || fits.length > 1 && (MONEY_BACK_QUESTIONS.severalPurchases
      || pendingPurposeOnly && tx.pending === true && tx.parentId == null && !tx.isGroup && !tx.isLedgerGroup
        && !tx.pendingPostedDuplicate && !tx.pendingPostedAmbiguous && !tx.contradictoryEvidence
        && new Set(fits.map(buy => String(buy.id))).size === fits.length
        && fits.reduce((sum, buy) => sum + Math.round(Number(buy.amount) * 100), 0) >= -Math.round(Number(tx.amount) * 100)
        && fits.every(buy =>
        buy.pending === false && Number(buy.amount) > 0 && !buy.isGroup
        && !buy.pendingPostedDuplicate && !buy.pendingPostedAmbiguous && !buy.contradictoryEvidence));
  }
  // What the ledger files as a payment or a transfer is neither a purchase nor its return, whatever name it carries. The observer asks the same.
  const filedAsPayment = row => /^(payments?|transfers?|payments?, transfers?|credit card payments?|cc payments?)$/i.test(String(row.categoryLabel || '').trim());
  const moneyBackReadings = new WeakMap();
  // Within one recommend nothing changes the rows, so there each window is read once, whoever asks. Outside one, the stamp below tells.
  function moneyBackReading(packet, plan, opts, from, to) {
    const answers = recommendationCardAnswers();
    if (!answers) return stampedMoneyBackReading(packet, plan, opts, from, to);
    const windows = answers.moneyBack ||= new Map(), window = from + ' ' + to, rows = packet?.transactions;
    const asked = windows.get(window) || [], known = asked.find(one => one.rows === rows && one.packet === packet && one.plan === plan);
    if (known) return known.shares;
    // The windows of one ledger ask the income reader about the same pay periods. Only without options of their own: those may move income.
    const incomes = answers.moneyBackIncomes ||= [], plain = !Object.keys(opts || {}).length;
    let income = plain && incomes.find(one => one.rows === rows && one.packet === packet && one.plan === plan);
    if (plain && !income) incomes.push(income = { rows, packet, plan, periods: new Map() });
    const shares = stampedMoneyBackReading(packet, plan, opts, from, to, income ? income.periods : undefined);
    windows.set(window, [...asked, { rows, packet, plan, shares }]);
    return shares;
  }
  function stampedMoneyBackReading(packet, plan, opts, from, to, incomePeriods) {
    const txs = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
    let stamp = txs.length;
    txs.forEach((row, i) => { if (row) stamp += (Number(row.amount) || 0) * (i + 3) + (row.pending === true ? i : 0) + (row.kindHint ? i * 5 : 0) + String(row.categoryLabel || '').length * 7 + (Number(String(row.date).slice(-2)) || 0)
      + (row.moneyBackFrom?.length || 0) * 11 + (row.linkedItemRefundUnresolved || row.moneyBackNever || row.possibleGoalReturn ? 13 : 0); });
    const known = moneyBackReadings.get(txs) || [];
    const had = known.find(one => one.plan === plan && one.from === from && one.to === to && one.stamp === stamp);
    if (had) return had.shares;
    const shares = new Map(), classifyOpts = Object.assign({}, opts || {}, { packet, currentPeriodActuals: packet });
    known.push({ plan, from, to, stamp, shares });
    moneyBackReadings.set(txs, known.slice(-12));
    const { unposted } = budgetGroupPosting(packet), cents = value => Math.round(Number(value) * 100);
    const lineOf = row => normalizeCategoryLabel(row.categoryLabel || ''), accountOf = row => row.atlasAccountId || row.account || row.accountId;
    // Never a card payment, never a Savings-linked refund (CORE1-r4 R24). Card payment: any evidence the card detector already reads, whatever the
    // row's category. Savings: a recorded Savings link naming the row, in any state, or a Savings item membership, however the goal is displayed.
    // Not the mark of a credit that MAY be a goal's (linkedItemRefundUnresolved): that one is held out below unless its own purchase is proved.
    const savingsLinked = new Set((packet && packet.savingsLinks && Array.isArray(packet.savingsLinks.evidence) ? packet.savingsLinks.evidence : [])
      .map(item => item && item.transactionRef).filter(ref => ref != null).map(String));
    const payment = row => filedAsPayment(row) || row.tdCardPaymentCredit === true || row.cardPaymentIdentity === true || row.tdCardPaymentIdentity === true
      || row.cardPaymentCreditPair === true || !!row.provedPayerReceipt || row.payingSideCardPaymentKind === true
      || ['cardPaymentNoteDestination', 'cardPaymentDestination', 'minimumCategoryDebt'].some(key => typeof row[key] === 'string' && row[key] !== '')
      || ['card-payment', 'payment', 'transfer', 'internal-transfer', 'bill-payment'].includes(normalizeCategoryLabel(row.kindHint || ''))
      || isTdCardPaymentIdentity(row) === true
      || typeof row.annualFeeReversalOf === 'string' && row.annualFeeReversalOf !== ''; // the card's own fee, given back on the card alone
    const excluded = row => payment(row)
      || row.moneyBackNever === true // the bank's or a person's own words (provider-observe.js): no shop gave this back
      || row.possibleGoalReturn === true // it may be a goal purchase coming back (provider-observe.js): never in the Budget, so nothing to give back there
      || (row.id != null && row.linkedItemRefundUnresolved !== true && savingsLinked.has(String(row.id)))
      || !!savingsItemMember(row, plan, classifyOpts) || !!savingsItemMember(row, plan, classifyOpts, true);
    // The pay period a row belongs to: the window asked for, or its own spending cycle for an earlier one.
    const periodOf = date => (!from || date >= from) ? { start: from || '', end: to || '9999-12-31' } : spendingCycle(plan, date) || { start: '' };
    const purchases = [], credits = [], seen = new Set(), groups = new Map(), lines = new Map();
    // What a line spent in a period, and what already came back on it there.
    const lineIn = (category, start) => { const key = category + ' ' + start; if (!lines.has(key)) lines.set(key, { spent: 0, back: 0 }); return lines.get(key); };
    for (const row of txs) if (row && row.isGroup === true && row.id != null) groups.set(String(row.id), row);
    for (const row of txs) {
      if (!row || typeof row.date !== 'string' || to && row.date > to || transactionPendingState(row) !== 'posted' || unposted.has(row) || skipSplitParent(row, packet)) continue;
      const amount = Number(row.amount);
      if (!isFinite(amount) || amount === 0) continue;
      // An earlier row matters only where some credit names its shop, or to a credit of its own period.
      const cls = classifyCurrentPeriodTransaction(row, plan, classifyOpts), period = periodOf(row.date);
      if (amount > 0) {
        const goal = cls.kind === 'savings-item' && cls.tagged === true;
        if (!goal && cls.householdSpending !== true) continue;
        const named = cls.kind === 'spend' && !cls.needsConfirmation && !classificationIncompleteHouseholdSpend(cls);
        const repeated = row.id != null && seen.has(String(row.id));
        if (row.id != null) seen.add(String(row.id));
        if (!goal && named && cls.categoryId) lineIn(cls.categoryId, period.start).spent += cents(amount);
        purchases.push({ row, goal, category: named ? cls.categoryId : null, left: cents(amount),
          sure: !repeated && row.pendingPostedAmbiguous !== true && row.contradictoryEvidence !== true && (!row.currency || String(row.currency).toLowerCase() === 'cad') });
      } else if (cls.kind === 'refund') credits.push({ row, cls, period, due: -cents(amount) });
    }
    const inOrder = (a, b) => String(a.row.date).localeCompare(String(b.row.date)) || String(a.row.id).localeCompare(String(b.row.id));
    const mayBeIncome = incomeCredits(packet, plan, classifyOpts, to, incomePeriods);
    const credible = row => !row.kindHint && row.isIncome !== true && row.pendingPostedAmbiguous !== true && row.contradictoryEvidence !== true
      && ['household-cash', 'revolving-credit'].includes(row.accountRole) && (!row.currency || String(row.currency).toLowerCase() === 'cad') && !mayBeIncome(row);
    // Takes up to `limit` out of these purchases, in this order. What it takes is gone for every later credit.
    const useUp = (list, limit) => { const used = []; for (const buy of list) {
      const part = Math.min(buy.left, limit);
      if (part > 0) { buy.left -= part; limit -= part; used.push({ buy, cents: part }); }
    } return used; };
    // The answer for one credit: `parts` say on which line how much came off, `purchases` which purchases gave it back.
    const answer = (credit, parts, used, more) => {
      const matched = parts.reduce((sum, part) => sum + part.cents, 0);
      for (const part of parts) if (part.category) lineIn(part.category, credit.period.start).back += part.cents;
      shares.set(credit.row, { matched: matched / 100, excess: (credit.due - matched) / 100, late: parts.reduce((sum, part) => sum + (part.late ? part.cents : 0), 0) / 100,
        parts: parts.map(part => ({ ...part, amount: part.cents / 100 })), purchases: used.map(({ buy, cents: part }) => ({ ref: buy.row.coverageRef, account: accountOf(buy.row), late: buy.row.date < credit.period.start, cents: part })), ...more });
    };
    const partsOf = (credit, used) => { const parts = []; for (const { buy, cents: part } of used) {
      const late = buy.row.date < credit.period.start, same = parts.find(one => one.category === buy.category && one.late === late);
      if (same) same.cents += part; else parts.push({ category: buy.category, late, cents: part });
    } return parts; };
    // Which of these purchases may an untagged credit give back? None of a goal; and beside a goal's purchase only one on the credit's own line, when no
    // purchase of the goal is on it.
    const ordinary = (row, bought) => { const own = buy => !!row.categoryLabel && lineOf(buy.row) === lineOf(row);
      return !bought.some(buy => buy.goal) ? bought : bought.some(buy => buy.goal && own(buy)) ? [] : bought.filter(own); };
    const nearest = (credit, account) => { const { row, period } = credit, near = buy => (account && accountOf(buy.row) === accountOf(row) ? 4 : 0) + (buy.row.date >= period.start ? 2 : 0) + (lineOf(row) && lineOf(buy.row) === lineOf(row) ? 1 : 0);
      return (a, b) => near(b) - near(a) || inOrder(b, a); };
    const inGroup = (row, other) => row.parentId != null && other !== row && String(other?.parentId) === String(row.parentId);
    const shopBuys = row => { const shop = new Set((row.moneyBackFrom || []).map(String));
      return purchases.filter(buy => buy.sure && buy.row.id != null && shop.has(String(buy.row.id)) && buy.row.date <= row.date); };
    const cutoff = typeof packet?.observationAsOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(packet.observationAsOf) ? packet.observationAsOf : null;
    const dated = row => /^\d{4}-\d{2}-\d{2}$/.test(row.date) && !!cutoff && row.date <= cutoff;
    const proved = row => !!accountOf(row) && !!row.currency && roundCent(Number(row.amount)) === Number(row.amount) && dated(row);
    // 1. What the ledger itself ties. True when the credit is the ledger's to answer, also where the answer is nothing: it then goes no further.
    const tied = credit => {
      const { row, cls, due } = credit, linked = linkedCategoryRefund(row, cls, plan, classifyOpts), group = row.parentId == null ? row.isGroup === true ? row : null : groups.get(String(row.parentId));
      // The from-pay tag, or a split from before the ledger's own groups, proves the whole credit; its purchase is used up all the same.
      if (row.refundPaidFromPay === true || group && group.isLedgerGroup !== true) {
        if (!linked) return true;
        const paid = new Set((packet.savingsLinks?.fromPay || []).map(item => String(item?.transactionRef))), own = row.refundPaidFromPay === true ? shopBuys(row).filter(buy => paid.has(String(buy.row.id))) : purchases.filter(buy => inGroup(row, buy.row));
        const used = useUp(own.filter(buy => !buy.goal).sort(nearest(credit)), due);
        answer(credit, [{ category: linked, late: false, cents: due }], used, { linked });
        return true;
      }
      if (row.parentId == null && !group) return false;
      if (!group) { // The group itself is not in this reading, so it proves nothing; but the credit still belongs to it: only the shop's purchase in it can come back.
        const used = excluded(row) || !credible(row) ? [] : useUp(ordinary(row, shopBuys(row).filter(buy => inGroup(row, buy.row))).filter(buy => !buy.goal).sort(nearest(credit, true)), due);
        if (used.length) answer(credit, partsOf(credit, used), used);
        return true;
      }
      // #1706 (rule 17, issue comments 7348215375, 7349916291): posted rows of a complete group alone, account and currency known on both sides; a
      // transfer, a payment or a pending row in it never lends anything. A native group that came back as one line proves no purchase.
      const bought = group === row || group.groupMembersIncomplete === true || payment(row) || !proved(row) || !linked && (excluded(row) || !credible(row)) ? []
        : ordinary(row, purchases.filter(buy => buy.sure && inGroup(row, buy.row) && proved(buy.row) && buy.row.currency === row.currency)).filter(buy => !buy.goal);
      const used = useUp(bought.sort(nearest(credit, true)), due);
      answer(credit, partsOf(credit, used), used, { linked, parent: group });
      return true;
    };
    // Period by period, so that a later credit never changes what an earlier period already gave back.
    for (const start of [...new Set(credits.map(credit => credit.period.start))].sort()) {
      // In a group, a credit on the line of one of its purchases comes before one that is filed elsewhere.
      const elsewhere = ({ row }) => (row.parentId != null && !purchases.some(buy => inGroup(row, buy.row) && lineOf(buy.row) === lineOf(row)) ? 1 : 0);
      const single = credits.filter(credit => credit.period.start === start).sort((a, b) => elsewhere(a) - elsewhere(b) || inOrder(a, b)).filter(credit => !tied(credit)), byLine = [];
      // 2. The shop.
      for (const credit of single) {
        const { row, due } = credit, shop = shopBuys(row);
        if (!shop.length) { if (!excluded(row)) byLine.push({ credit }); continue; }
        if (excluded(row) || !credible(row)) continue;
        const bought = ordinary(row, shop).filter(buy => !buy.goal && buy.left > 0), fits = bought.filter(buy => moneyBackFits(row, buy.row, start));
        const { otherAccountOrLine, severalPurchases, daysAfterPurchase } = MONEY_BACK_QUESTIONS;
        if (!bought.length) continue; // all of it came back already, or it may be the goal's
        if (fits.length === 1 || fits.length > 1 && severalPurchases) { const used = useUp(fits.sort(nearest(credit)), due); answer(credit, partsOf(credit, used), used); }
        else if (fits.length || !(otherAccountOrLine && daysAfterPurchase > 0)) byLine.push({ credit, bought });
      }
      // 3. What no purchase answers, or a question leaves open, reads as before this rule: the line it is filed under, in the same period, or nothing.
      // A credit that may be a goal's is held out, as it was; and a known shop gives back no more than was bought there and is not back yet.
      for (const { credit, bought } of byLine) {
        const { row, cls, due } = credit, category = row.linkedItemRefundUnresolved === true ? null : classifyCurrentPeriodTransaction.identifiedCategoryRefund(row, cls, plan, classifyOpts) || null;
        if (!category) continue;
        const line = lineIn(category, start), limit = Math.max(0, Math.min(due, line.spent - line.back, bought ? bought.reduce((sum, buy) => sum + buy.left, 0) : due));
        if (bought) useUp(bought.sort(nearest(credit)), limit);
        answer(credit, limit > 0 ? [{ category, late: false, cents: limit }] : [], []);
      }
    }
    return shares;
  }
  // The answer for one posted credit in one window, or null when it is no return at all: { matched, excess, late (the part whose purchase an earlier period
  // took off), parts (per line: category, null for Other spending; late; cents and amount), purchases (which ones gave it back: ref, account, late, cents) }, and
  // for a credit in a ledger group its parent, also where nothing matched.
  function moneyBackShare(tx, packet, plan, opts, from, to) {
    if (!tx || !(Number(tx.amount) < 0) || transactionPendingState(tx) !== 'posted' || typeof tx.date !== 'string' || from && tx.date < from || to && tx.date > to) return null;
    return moneyBackReading(packet, plan, opts, from, to).get(tx) || null;
  }

  // Where a pending debit linked to a bill occurrence (packet.representedActuals, sortedPending) stands: 'outside-cycle' (an occurrence outside the
  // spending cycle of asOf), 'opening-settled' (the plan opening already settled it, effective by asOf), or false (unlinked, unknown, or one of
  // this cycle's assigned bills, whose pending cash the walk deducts already).
  function pendingLinkedBillPlace(plan, packet, tx, asOf) {
    const rows = Array.isArray(packet && packet.representedActuals) ? packet.representedActuals : [];
    const id = String(tx.id);
    const link = rows.find(row => row && row.pending === true && row.sortedPending === true && row.date
      && (String(row.transactionId) === id || (Array.isArray(row.transactionIds) && row.transactionIds.some(item => String(item) === id))));
    if (!link || !asOf) return false;
    const cycle = spendingCycle(plan, asOf);
    if (cycle && (link.date < cycle.start || link.date > cycle.end)) return 'outside-cycle';
    const opening = plan && plan.opening;
    return opening && Array.isArray(opening.representedEvents) && opening.representedEvents.some(item => item && item.id === link.id
      && item.date === link.date && (!Object.prototype.hasOwnProperty.call(item, 'effectiveAsOf') || (typeof item.effectiveAsOf === 'string' && item.effectiveAsOf <= asOf)))
      ? 'opening-settled' : false;
  }
  // TICKFAM6 item 2: the date of the bill occurrence a sorted pending debit is linked to (null when it is not linked).
  function pendingLinkedOccurrenceDate(packet, tx) {
    const rows = Array.isArray(packet && packet.representedActuals) ? packet.representedActuals : [];
    const id = String(tx.id);
    const link = rows.find(row => row && row.pending === true && row.sortedPending === true && row.date
      && (String(row.transactionId) === id || (Array.isArray(row.transactionIds) && row.transactionIds.some(item => String(item) === id))));
    return link ? link.date : null;
  }
  // TICKFAM7: the part of a pending debit linked to a bill that is MORE than that bill's plan (all of it when the plan cannot be read). The bill line of a
  // period deducts the bill's plan once; this excess is spending that line does not deduct.
  function pendingLinkedExcess(plan, packet, tx) {
    const rows = Array.isArray(packet && packet.representedActuals) ? packet.representedActuals : [];
    const id = String(tx.id);
    const link = rows.find(row => row && row.pending === true && row.sortedPending === true && row.id
      && (String(row.transactionId) === id || (Array.isArray(row.transactionIds) && row.transactionIds.some(item => String(item) === id))));
    const bill = link ? ((plan && plan.bills) || []).find(item => item && item.id === link.id) : null;
    const planned = bill ? Math.abs(Number(bill.amount)) : NaN;
    const amount = roundCent(Number(tx.amount));
    return Number.isFinite(planned) && planned > 0 ? Math.max(0, roundCent(amount - planned)) : amount;
  }
  // TICKFAM4 item 2: a sorted pending debit linked to one of this cycle's own bills is above that bill's plan (or the plan cannot be read): the walk
  // deducts the plan only, so a debit dated after the as-of must withhold it, as one dated on or before the as-of does (pendingBillAboveWalk).
  function pendingLinkedAbovePlan(plan, packet, tx) {
    const rows = Array.isArray(packet && packet.representedActuals) ? packet.representedActuals : [];
    const id = String(tx.id);
    const link = rows.find(row => row && row.pending === true && row.sortedPending === true && row.id
      && (String(row.transactionId) === id || (Array.isArray(row.transactionIds) && row.transactionIds.some(item => String(item) === id))));
    if (!link) return false;
    const bill = ((plan && plan.bills) || []).find(item => item && item.id === link.id);
    const planned = bill ? Math.abs(Number(bill.amount)) : NaN;
    const amount = Number(tx.amount);
    if (!(Number.isFinite(planned) && planned > 0 && Number.isFinite(amount))) return true;
    return amount > planned + 0.005;
  }
  function sumCategoryActuals(plan, asOf, periodStart, opts) {
    const out = emptyCategoryActuals();
    const packet = currentPeriodActualsPacket(opts);
    if (!packet || !Array.isArray(packet.transactions)) return out;
    const classifyOpts = Object.assign({}, opts || {}, { packet, currentPeriodActuals: packet });
    const duplicateIds = pendingPostedDuplicateIdSet(packet);
    const { unposted: unpostedGroupRows } = budgetGroupPosting(packet);
    const etransferItems = [];
    const heldOf = heldOutflowReader(plan, packet, opts, asOf);
    const datedOtherTarget = otherSpendPayPeriodTarget(plan, periodStart);
    // Held-row listing (assistant packet only): when asked, record each row
    // this loop counts as unclassified, at the same sites that count it, so the
    // list and the count share one rule. Identity, date, role and the
    // classifier's own codes only: no amount, payee, description or note.
    // Off by default; the page and the figures snapshot never ask for it.
    const held = opts && opts.collectHeldTransactions === true ? [] : null;
    const recordHeld = (tx, cls) => {
      if (!held) return;
      held.push({ id: tx.id != null ? String(tx.id) : null, date: tx.date,
        accountRole: typeof tx.accountRole === 'string' ? tx.accountRole : null,
        kind: cls && cls.kind || null, reason: cls && cls.reason || null,
        budgetRow: cls && (cls.atlasRow || cls.categoryId) || null });
    };
    const add = (row, state, amt) => {
      if (state === 'pending') row.pending = roundCent(row.pending + amt);
      else row.posted = roundCent(row.posted + amt);
    };
    // TICKFAM5 (N1, N2): a pending household-cash debit that matches no bill and is spending (not a bill, transfer, card payment, income...) has left cash
    // now but is not in the observed cash yet, wherever its own date falls (after the as-of, or in a cycle before this one). Record it ONCE: the walk is
    // withheld, the active planned close deducts it (deductLinkedPendingBillAhead), the Surplus of the cycle holding its date is lower by it, and so is the
    // next period's opening (nextPeriodView). The row list is that one record; nothing else counts the debit a second time.
    const holdUnlinkedPendingSpend = tx => {
      if (tx.representedBill === true || skipSplitParent(tx, packet)) return;
      const cls = classifyCurrentPeriodTransaction(tx, plan, classifyOpts);
      if (!cls || !(cls.kind === 'spend' || cls.kind === 'unclassified')) return;
      const held = roundCent(Number(tx.amount));
      out.pendingCashHeldAhead = roundCent((out.pendingCashHeldAhead || 0) + held);
      out.pendingLinkedBillAhead = roundCent((out.pendingLinkedBillAhead || 0) + held);
      (out.pendingSpendAheadRows = out.pendingSpendAheadRows || []).push({ date: tx.date, amount: held });
    };
    const cycleStartForPrior = periodStart || ((spendingCycle(plan, asOf) || {}).start) || null;
    for (const tx of packet.transactions) {
      if (!tx || !tx.date) continue;
      if (cycleStartForPrior && tx.date < cycleStartForPrior && !(asOf && tx.date > asOf)
        && tx.pending === true && tx.accountRole === 'household-cash' && Number(tx.amount) > 0
        && !isPossibleReplacementPending(tx, duplicateIds)) holdUnlinkedPendingSpend(tx);
      if (periodStart && tx.date < periodStart) continue;
      if (asOf && tx.date > asOf) {
        // TICKFAM3: a pending Bills debit dated after the as-of is still a debit now pending, and when the observer linked it to a bill outside this
        // cycle (or one the opening settled) it encumbers cash as one dated on or before the as-of does (see the linked-bill branch below).
        // TICKFAM4 item 2: linked to a bill INSIDE this cycle and above that bill's plan, it withholds the walk as a debit dated on or before the as-of does
        // (the walk deducts the plan only). TICKFAM4 item 6 (class B): a pending household-cash debit dated after the as-of that matches no bill is spending
        // of the cycle holding its own date. It leaves cash now: the walk is withheld, the active planned close deducts it, and the Surplus of the cycle that
        // holds its date is lower by it (forecast-recommend deductLinkedPendingBillAhead). Posted rows and everything else dated after the as-of are not read here.
        const cyc = spendingCycle(plan, asOf);
        const pendingDebit = tx.pending === true && tx.accountRole === 'household-cash' && Number(tx.amount) > 0
          && !isPossibleReplacementPending(tx, duplicateIds);
        if (pendingDebit && tx.representedBill === true) {
          const where = pendingLinkedBillPlace(plan, packet, tx, asOf);
          const held = roundCent(Number(tx.amount));
          if (where) out.pendingCashHeldAhead = roundCent((out.pendingCashHeldAhead || 0) + held);
          else if (pendingLinkedAbovePlan(plan, packet, tx)) {
            out.pendingCashHeldAhead = roundCent((out.pendingCashHeldAhead || 0) + held);
            // TICKFAM8 item B: a bill of THIS cycle: the cycle already deducts its plan; the excess has left cash too (the next period's opening is lower by it).
            const excess = pendingLinkedExcess(plan, packet, tx);
            if (excess > 0) (out.pendingOpeningRows = out.pendingOpeningRows || []).push({ amount: excess });
          }
          if (where === 'outside-cycle') {
            out.pendingLinkedBillAhead = roundCent((out.pendingLinkedBillAhead || 0) + held);
            (out.pendingLinkedOpeningRows = out.pendingLinkedOpeningRows || []).push({ amount: held, date: pendingLinkedOccurrenceDate(packet, tx), excess: pendingLinkedExcess(plan, packet, tx) });
          }
          continue;
        }
        if (pendingDebit && cyc) holdUnlinkedPendingSpend(tx);
        continue;
      }
      if (skipSplitParent(tx, packet)) continue;
      if (isPossibleReplacementPending(tx, duplicateIds)) {
        // A bill payment's pending copy (provider-observe pendingBillCopyIds)
        // is never spent, but if it is itself unclassified it still makes the
        // classification incomplete, as it did before it was paired: it may
        // be a second, unplaced charge.
        if (tx.pendingBillCopy === true) {
          const clsCopy = classifyCurrentPeriodTransaction(tx, plan, classifyOpts);
          if (classificationIncompleteHouseholdSpend(clsCopy)) { out.unclassified.count += 1; recordHeld(tx, clsCopy); }
        }
        continue;
      }
      const amt = Number(tx.amount);
      if (!isFinite(amt) || amt === 0) {
        const clsZero = classifyCurrentPeriodTransaction(tx, plan, classifyOpts);
        if (classificationIncompleteHouseholdSpend(clsZero)) { out.unclassified.count += 1; recordHeld(tx, clsZero); }
        continue;
      }
      const baseCls = classifyCurrentPeriodTransaction(tx, plan, classifyOpts);
      // Rank 18: an unproven Transfer / Payment debit is held, as every other
      // held outflow (heldOutflowReader is the one rule).
      const cls = heldOf(tx, baseCls);
      const state = transactionPendingState(tx);
      // TICKFAM6 item 1: an ordinary pending household-cash debit of this cycle (on or before the as-of) that matches no bill has left cash that the next period's
      // opening is read from (see holdUnlinkedPendingSpend). Counted for that opening only; this cycle's figures already count it as they always did. A debit not in plan
      // currency is left as it was (the current figures are withheld for it, and a foreign pending twin of a posted payment must not be counted a second time).
      if (state === 'pending' && tx.accountRole === 'household-cash' && amt > 0 && tx.representedBill !== true && (cls.kind === 'spend' || cls.kind === 'unclassified')
        && tx.currency === 'cad' && !tx.coverageCurrencyConflict && !tx.currencySettlementUnconfirmed
        && cycleStartForPrior && tx.date >= cycleStartForPrior) (out.pendingOpeningRows = out.pendingOpeningRows || []).push({ amount: roundCent(amt) });
      // Additional visibility only: collect the outgoing e-transfer review
      // population before the kind branches below continue past these rows.
      // Nothing here feeds back into any total or classification. It reads the
      // classifier's own result, as before.
      if (outgoingETransferEligible(tx, baseCls, plan, classifyOpts)) {
        etransferItems.push({
          id: tx.id != null ? tx.id : null,
          date: tx.date,
          amount: roundCent(amt),
          pending: state === 'pending',
          account: tx.atlasAccountId || tx.account || null,
        });
      }
      // A pending household-chequing card payment has left household cash as
      // surely as any pending debit, so it encumbers it until it posts (lead
      // dispatch, ATLAS LEAD 11, 2026-11-19; #1401 finding i). Posted, it is
      // held (#1388) or paid to its card (#1394) instead; it is never spending.
      if (state === 'pending' && pendingCardPaymentEncumbers(tx, cls, classifyOpts, asOf)) {
        out.pendingCash = roundCent(out.pendingCash + amt);
        if (opts?.collectFinishedPendingPayments === true && !provedPostedPaymentSuccessor(tx, packet) && payingSidePayment(tx)
            && tx.currency?.toLowerCase() === 'cad' && !tx.coverageCurrencyConflict && !tx.currencySettlementUnconfirmed
            && tx.savingsPostingEvidence === 'pending') {
          (out.finishedPendingPayments ||= []).push(tx);
        }
      }
      if (cls.kind === 'transfer' || cls.kind === 'internal-movement') {
        out.excluded.transfers = roundCent(out.excluded.transfers + amt); continue;
      }
      if (cls.kind === 'card-payment') { out.excluded.cardPayments = roundCent(out.excluded.cardPayments + amt); continue; }
      if (cls.kind === 'income') { out.excluded.income = roundCent(out.excluded.income + amt); continue; }
      if (cls.kind === 'business') { out.excluded.business = roundCent(out.excluded.business + amt); continue; }
      if (cls.kind === 'external') { out.excluded.external = roundCent(out.excluded.external + amt); continue; }
      if (cls.kind === 'bill') {
        out.excluded.bills = roundCent((out.excluded.bills || 0) + amt);
        // A debit held To confirm on an occurrence only a pending-only row
        // stands on (provider-observe pendingOnlyOccurrence) is not spent,
        // but the pair is unresolved: it may be a second, unplaced charge, so
        // the classification stays incomplete, as it was before the hold.
        // So is a lone pending debit held To confirm (pendingDebit): it is
        // counted once, against the reserve, but it is still pending and
        // unresolved, so the claim stays as cautious as before the hold.
        if (cls.reason === 'near-due-bill-unconfirmed' && tx.nearDueBillCandidate
          && (tx.nearDueBillCandidate.pendingOnlyOccurrence === true
            || tx.nearDueBillCandidate.pendingDebit === true)) { out.unclassified.count += 1; recordHeld(tx, cls); }
        // CORE1-r4 R20 (E1): held on the next cycle's occurrence, a pending debit still encumbers cash now (see apply-r20 3).
        if (state === 'pending' && cls.reason === 'near-due-bill-unconfirmed' && tx.nearDueBillCandidate
          && tx.accountRole === 'household-cash' && amt > 0) {
          const ownCycle = spendingCycle(plan, tx.date);
          if (ownCycle && tx.nearDueBillCandidate.date > ownCycle.end) {
            out.pendingCashHeldAhead = roundCent((out.pendingCashHeldAhead || 0) + amt);
          }
        }
        // TICKFAM2 (VERC-TICKFAM finding 2): a pending Bills debit the observer LINKED to a bill occurrence (a sorted pending payment) still
        // encumbers cash now when that occurrence is not one of this cycle's assigned bills, whose pending cash the walk already deducts
        // (operatingBills): an occurrence of the NEXT cycle, one of an earlier cycle, or one the plan opening already settled. As held ahead
        // above, the walk stays withheld until the debit posts; the bill stays marked paid by its pending payment for the Bills close.
        else if (state === 'pending' && tx.representedBill === true && tx.accountRole === 'household-cash' && amt > 0) {
          const where = pendingLinkedBillPlace(plan, packet, tx, asOf);
          if (where) out.pendingCashHeldAhead = roundCent((out.pendingCashHeldAhead || 0) + amt);
          // TICKFAM8 item B: a bill of THIS cycle (not settled by the opening) above its plan: the excess has left cash beyond what the cycle deducts.
          else if (pendingLinkedAbovePlan(plan, packet, tx)) {
            const excess = pendingLinkedExcess(plan, packet, tx);
            if (excess > 0) (out.pendingOpeningRows = out.pendingOpeningRows || []).push({ amount: excess });
          }
          // Only an occurrence outside this cycle is in no assigned bill of the cycle's planned close; one the opening settled is in it.
          if (where === 'outside-cycle') {
            out.pendingLinkedBillAhead = roundCent((out.pendingLinkedBillAhead || 0) + amt);
            (out.pendingLinkedOpeningRows = out.pendingLinkedOpeningRows || []).push({ amount: roundCent(amt), date: pendingLinkedOccurrenceDate(packet, tx), excess: pendingLinkedExcess(plan, packet, tx) });
          }
        }
        continue;
      }
      if (unpostedGroupRows.has(tx) && ['spend', 'unclassified', 'refund'].includes(cls.kind)) {
        // Pending cash can still encumber the account independently of Budget spending.
        if (tx.pending === true && tx.accountRole === 'household-cash' && amt > 0) {
          out.pendingCash = roundCent(out.pendingCash + amt);
        }
        continue;
      }
      if (cls.kind === 'refund') {
        // G3a: a posted refund identified as a refund of one named household
        // category nets against that category's spend. Anything else stays
        // excluded: never income, never Other.
        // Signed: with no same-period spend to absorb it the category shows
        // negative spent. A refund dated after a period closes is outside
        // that period's window, so it never rewrites the closed period.
        // The one reading says which line it goes to: a named category, the dated Other target, or the spending still to confirm.
        const share = moneyBackShare(tx, packet, plan, opts, periodStart, asOf), lines = new Set();
        for (const part of share?.parts || []) {
          const line = part.category || (datedOtherTarget != null ? OTHER_SPEND_ID : null);
          if (line && !out.byId.has(line)) out.byId.set(line, { posted: 0, pending: 0, count: 0 });
          const row = line ? out.byId.get(line) : out.unclassified;
          if (line && !lines.has(line)) row.count += 1;
          lines.add(line);
          add(row, 'posted', -part.amount);
        }
        const rest = share ? -share.excess : amt;
        if (rest) out.excluded.refunds = roundCent((out.excluded.refunds || 0) + rest);
        continue;
      }
      if (cls.kind === 'interest') { out.excluded.interest = roundCent((out.excluded.interest || 0) + amt); continue; }
      if (cls.kind === 'rewards-redemption') continue;
      // A consumed pending hold or release (Forecast.pendingHoldReleases) is neither spending nor any other actual.
      if (cls.kind === 'hold-release') continue;
      if (cls.kind === 'savings-paid') {
        // Savings audit (PR 1): already in observed Savings; not household cash.
        out.excluded.savingsPaid = roundCent((out.excluded.savingsPaid || 0) + amt);
        continue;
      }
      if (cls.kind === 'held-outflow') {
        // Rank 18: held, never consumption. A posted row is already in the
        // observed balance; a pending household-cash row still leaves cash.
        // It stays To confirm (counted and listed), with no category amount.
        if (state === 'pending' && tx.accountRole === 'household-cash' && amt > 0) {
          out.pendingCash = roundCent(out.pendingCash + amt);
        }
        out.excluded.heldOutflows = roundCent((out.excluded.heldOutflows || 0) + (cls.heldAmount ?? amt));
        out.unclassified.count += 1;
        recordHeld(tx, cls);
        continue;
      }
      if (cls.kind === 'savings-item') {
        // A4b: item membership is display/budget membership only. A pending
        // household-cash charge still leaves cash, exactly as before.
        if (state === 'pending' && tx.accountRole === 'household-cash' && amt > 0) {
          out.pendingCash = roundCent(out.pendingCash + amt);
        }
        out.excluded.savingsItems = roundCent((out.excluded.savingsItems || 0) + amt);
        continue;
      }
      if (cls.kind === 'unmapped') {
        out.unclassified.count += 1;
        recordHeld(tx, cls);
        continue;
      }
      // Cash principal is independent of category capacity, including Other
      // and categories without an essential target. Use the same admission
      // and pending/posted identity rules as consumption above.
      if (state === 'pending' && tx.accountRole === 'household-cash') {
        out.pendingCash = roundCent(out.pendingCash + amt);
      }
      // This is the same residual evidence shown by Household Budget, not
      // a merchant classifier. The dated owner target consumes that evidence
      // once under its policy identity; unresolved purpose stays unresolved.
      if (datedOtherTarget != null && otherSpendingEvidenceEligible(cls)) {
        if (!out.byId.has(OTHER_SPEND_ID)) out.byId.set(OTHER_SPEND_ID, { posted: 0, pending: 0, count: 0 });
        const row = out.byId.get(OTHER_SPEND_ID);
        row.count += 1;
        add(row, state, confirmedHouseholdAmount(tx, duplicateIds));
        if (cls.needsConfirmation || classificationIncompleteHouseholdSpend(cls)) {
          out.unclassified.count += 1;
          recordHeld(tx, Object.assign({}, cls, { atlasRow: OTHER_SPEND_ID }));
          add(out.unclassified, state, amt);
        }
        continue;
      }
      if (cls.needsConfirmation) {
        out.unclassified.count += 1;
        recordHeld(tx, cls);
        add(out.unclassified, state, amt);
        continue;
      }
      const catId = cls.categoryId || 'uncategorised';
      if (!out.byId.has(catId)) out.byId.set(catId, { posted: 0, pending: 0, count: 0 });
      const row = out.byId.get(catId);
      row.count += 1;
      add(row, state, amt);
      if (classificationIncompleteHouseholdSpend(cls)) {
        out.unclassified.count += 1;
        recordHeld(tx, cls);
        add(out.unclassified, state, amt);
      }
    }
    if (held) out.heldTransactions = held;
    // Provisional collector output: never an all-clear on its own.
    // currentPeriodAction re-stamps the coverage-derived state before
    // publishing; other sumCategoryActuals consumers do not read this field.
    out.outgoingETransfers = {
      status: 'available-incomplete', coverage: null,
      count: etransferItems.length, items: etransferItems,
    };
    return out;
  }

  const DALE_GUILT_FREE_ID = 'dale-guilt-free';

  const AMANDA_GUILT_FREE_ID = 'amanda-guilt-free';

  const PERSONAL_SHOPPING_ID = 'shopping';

  function acceptedProvedPayerReceipt(tx) {
    const proof = provedPayerReceiptMatches(tx);
    return proof && !provedPayerReceiptDisagrees(tx, proof) ? proof : null;
  }

  // A day the Canadian banks settle nothing among themselves. One that falls on a weekend is kept on the next weekday. Family Day and
  // BC Day are left out: they are provincial, and leaving a day out only keeps a transfer counted (the cautious side).
  const BANK_HOLIDAYS = ['01-01', '07-01', '09-30', '11-11', '12-25', '12-26'];
  function bankHoliday(date) {
    const fixed = back => BANK_HOLIDAYS.includes(addDays(date, -back).slice(5));
    const weekday = new Date(date + 'T12:00:00Z').getUTCDay(), [year, month, day] = date.split('-').map(Number);
    if (fixed(0) || (weekday === 1 && (fixed(1) || fixed(2))) || (weekday === 2 && ['12-27', '12-28'].includes(date.slice(5)))) return true;
    // Victoria Day (the Monday before May 25), Labour Day and Thanksgiving.
    if (weekday === 1) return (month === 5 && day >= 18 && day <= 24) || (month === 9 && day <= 7) || (month === 10 && day >= 8 && day <= 14);
    if (weekday !== 5 || month < 3 || month > 4) return false;
    // Good Friday, two days before Easter Sunday (Gauss, valid 1900 to 2099).
    const moon = (19 * (year % 19) + 24) % 30, week = (2 * (year % 4) + 4 * (year % 7) + 6 * moon + 5) % 7;
    const late = moon + week - ((moon === 29 && week === 6) || (moon === 28 && week === 6 && year % 19 > 10) ? 7 : 0);
    return addDays(year + '-03-22', late - 2) === date;
  }

  // Household waiting and proved bill posting only. Never use provincial closures
  // to infer a transfer or recognize a payroll deposit. Exact observed 2027 dates:
  // https://www.payments.ca/system-closure-schedule (Lynx/ACSS federal closures)
  // https://www.bankofcanada.ca/press/upcoming-events/bank-of-canada-holiday-schedule/ (BC Family/Civic Day)
  const HOUSEHOLD_BANK_HOLIDAYS = new Set([
    '2027-01-01', '2027-02-15', '2027-03-26', '2027-05-24', '2027-07-01', '2027-08-02',
    '2027-09-06', '2027-09-30', '2027-10-11', '2027-11-11', '2027-12-27', '2027-12-28',
  ]);
  function householdBankHoliday(date) { return HOUSEHOLD_BANK_HOLIDAYS.has(date); }
  function missingPayBusinessDaysAfter(date, asOf) {
    if (!date || !asOf || asOf <= date) return 0;
    let count = 0;
    for (let i = 1, day = addDays(date, 1); day && day <= asOf && i <= 62; i += 1, day = addDays(day, 1)) {
      const weekday = new Date(day + 'T12:00:00Z').getUTCDay();
      if (weekday !== 0 && weekday !== 6 && !householdBankHoliday(day)) count += 1;
    }
    return count;
  }

  // Close: no business day lies between the two dates (businessDaysAfter: Monday to Friday), nor one `isHoliday` does not excuse.
  function transferSidesClose(a, b, isHoliday = () => false) {
    const [first, second] = [a, b].sort();
    for (let day = addDays(first, 1); day < second; day = addDays(day, 1)) {
      if (businessDaysAfter(addDays(day, -1), day) === 1 && !isHoliday(day)) return false;
    }
    return true;
  }

  // OD-044 (Amendments 3.3 and 3.11, manual 12.3): most line-of-credit payments carry no ledger note, but the bank gives both
  // sides one reference. A Bills debit is the line's payment when that reference sits, on close dates, on exactly two rows: the
  // debit and a receipt on the line's own account for exactly the opposite amount. Any further row of that reference near either
  // side, any other name on the debit (a note always wins), or the same amount leaving the line again within RETURN_DAYS ties
  // it to nothing. A posted debit needs a posted receipt; a pending one may show as pending, and releases nothing.
  const RETURN_DAYS = 3;
  function lineOfCreditPayments(transactions) {
    const rows = (transactions || []).filter(Boolean), legs = [];
    for (const tx of rows) {
      const parsed = parseTdInternalTransferIdentity(tx), date = financialDate(tx.date);
      // The pending copy of a posted row is that row, not a second one.
      if (!parsed || !date || (tx.pending === true && tx.pendingPostedDuplicate === true)) continue;
      const cents = savingsCents(tx.amount, true), owner = tx.atlasAccountId || tx.accountId || tx.account;
      const posted = tx.pending === false && tx.savingsPostingEvidence === 'posted';
      legs.push({ tx, date, cents, posted, to: parsed.tfrDirection === 'TO', reference: parsed.tfrReference, line: tx.accountRole === 'heloc',
        clean: cents != null && (posted || (tx.pending === true && tx.savingsPostingEvidence === 'pending'))
          && typeof tx.currency === 'string' && tx.currency.toLowerCase() === 'cad' && tx.id != null
          && rows.filter(other => String(other.id) === String(tx.id)).length === 1
          && [tx.atlasAccountId, tx.accountId, tx.account].every(id => !id || id === owner)
          && !tx.coverageCurrencyConflict && !tx.pendingPostedAmbiguous && !tx.contradictoryEvidence && !tx.isGroup && tx.parentId == null });
    }
    // A bare "credit card payment" category or kind says it is a payment and names no card, so it competes with nothing.
    const named = tx => ({ ...tx, categoryLabel: null, kindHint: null, kind: null, payingSideCardPaymentKind: false });
    const payments = new Map();
    for (const debit of legs) {
      const { tx } = debit;
      if (!debit.clean || !debit.to || !(debit.cents > 0) || householdCashLocationId(tx) !== BILLS_ACCOUNT_ID
          || tx.representedBill || tx.nearDueBillCandidate || tx.linkedBillMisfit || tx.billReturnMate
          || tx.outgoingETransferIdentity || isTdCardPaymentIdentity(tx) || competingTransferCardEvidence(named(tx))) continue;
      const near = leg => legs.filter(other => other !== leg && other.reference === leg.reference && transferSidesClose(leg.date, other.date));
      const [receipt, second] = near(debit);
      if (!receipt || second || near(receipt).length !== 1 || !receipt.clean || receipt.to || !receipt.line
          || receipt.tx.bankTfrReceipt !== true || receipt.cents !== -debit.cents || (debit.posted && !receipt.posted)) continue;
      if (legs.some(leg => leg.line && leg.to && leg.cents === debit.cents && leg.date >= debit.date
          && leg.date <= addDays(receipt.date > debit.date ? receipt.date : debit.date, RETURN_DAYS))) continue;
      payments.set(tx.id, receipt.tx.atlasAccountId);
    }
    return payments;
  }

  function pairHouseholdInternalMovements(transactions, { originalLegs, pendingEncumbranceOnly = false } = {}) {
    const groups = new Map();
    const pendingNonCashReceipts = new Set();
    const identityCounts = new Map();
    for (const tx of transactions || []) {
      if (tx?.id != null) {
        const id = String(tx.id);
        identityCounts.set(id, (identityCounts.get(id) || 0) + 1);
      }
    }
    for (const tx of transactions || []) {
      if (!tx) continue;
      if (tx.id == null || tx.id === '') continue;
      const parsed = parseTdInternalTransferIdentity(tx);
      if (!parsed) continue;
      const loc = householdCashLocationId(tx);
      const date = financialDate(tx.date);
      if (!date || (!loc && parsed.tfrDirection !== 'FR')) continue;
      const amt = Number(tx.amount);
      const currency = typeof tx.currency === 'string' ? tx.currency.toLowerCase() : null;
      const unambiguousLeg = identityCounts.get(String(tx.id)) === 1
        && !tx.coverageCurrencyConflict && !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate
        && !tx.contradictoryEvidence && !tx.isGroup && tx.parentId == null
        && savingsCents(tx.amount, true) != null;
      const key = parsed.tfrReference + '@' + date;
      // A pending bank receipt can contradict a cash destination without
      // becoming a posted pairing candidate.
      if (tx.pending === true && !loc) {
        if (tx.savingsPostingEvidence === 'pending' && tx.bankTfrReceipt === true
            && currency === 'cad' && unambiguousLeg && amt < -EPSILON) {
          pendingNonCashReceipts.add(key);
        }
        continue;
      }
      if (tx.pending === true && !pendingEncumbranceOnly && parsed.tfrDirection !== 'FR') continue;
      const explicitlyPosted = tx.pending === false && tx.savingsPostingEvidence === 'posted';
      // Older packets had the explicit pending flag alone.
      // A present posting field owns the decision even when it is unknown.
      const hasPostingEvidence = Object.hasOwn(tx, 'savingsPostingEvidence');
      const posted = explicitlyPosted || tx.pending === false && !hasPostingEvidence;
      const observedPending = tx.pending === true && (tx.savingsPostingEvidence === 'pending' || !hasPostingEvidence);
      const admissible = unambiguousLeg
        && [tx.atlasAccountId, tx.accountId, tx.account].every(id => !id || id === loc)
        && (tx.currency == null || currency === 'cad')
        && !tx.representedBill && !isTdCardPaymentIdentity(tx) && !competingTransferCardEvidence(tx)
        && (parsed.tfrDirection === 'TO' ? amt > EPSILON : amt < -EPSILON);
      const unsettledCashReceipt = loc && admissible && tx.bankTfrReceipt === true && currency === 'cad'
        && (observedPending || tx.savingsPostingEvidence === 'unknown');
      const list = groups.get(key) || [];
      list.push({ tx, loc, parsed, amt, date, admissible, posted, explicitlyPosted, observedPending, unsettledCashReceipt });
      groups.set(key, list);
    }
    // The bank can date the two sides of one transfer a day apart, or Friday and Monday. Join them under the sending side's
    // date only when they are the only legs of that bank reference that close, both posted in the bank's own wording, in two
    // of the household's own cash accounts, for exactly opposite amounts. Anything less leaves both groups as they were.
    // The same once more across a bank holiday (#2622): Thursday December 24 and Monday 28. Second, so that it undoes no pair above.
    if (!pendingEncumbranceOnly) {
      const byReference = new Map();
      groups.forEach((legs, key) => legs.forEach(leg => {
        const list = byReference.get(leg.parsed.tfrReference) || [];
        list.push({ leg, key });
        byReference.set(leg.parsed.tfrReference, list);
      }));
      for (const isHoliday of [undefined, bankHoliday]) byReference.forEach(entries => entries.forEach(source => {
        const near = (a, b) => transferSidesClose(a.leg.date, b.leg.date, isHoliday);
        const others = entries.filter(entry => entry !== source && near(entry, source));
        const receipt = others[0];
        if (source.leg.parsed.tfrDirection !== 'TO' || others.length !== 1 || receipt.leg.parsed.tfrDirection !== 'FR'
            || receipt.key === source.key || entries.some(entry => entry !== source && entry !== receipt && near(entry, receipt))
            || pendingNonCashReceipts.has(source.key) || pendingNonCashReceipts.has(receipt.key)
            || ![source.leg, receipt.leg].every(leg => leg.loc && leg.admissible && leg.explicitlyPosted
              && leg.tx.currency?.toLowerCase() === 'cad')
            || receipt.leg.tx.bankTfrReceipt !== true || source.leg.tx.outgoingETransferIdentity
            || savingsCents(source.leg.amt, true) !== -savingsCents(receipt.leg.amt, true)) return;
        groups.set(source.key, [source.leg, receipt.leg]);
        groups.delete(receipt.key);
      }));
    }
    const movements = [];
    const byTxId = new Map();
    const contradictedSources = new Set();
    const pairedPendingSourceIds = new Set();
    const transferCounterparty = leg => leg.tx.tfrCounterpartyAccountId || null;
    function recordInternalMovement(source, dest, destinationAccountId) {
      const movement = {
        amount: roundCent(source.amt),
        date: source.date,
        sourceDate: source.date,
        destinationDate: dest?.date ?? null,
        sourceAccountId: source.loc,
        destinationAccountId,
        sourceTransactionId: String(source.tx.id),
        destinationTransactionId: dest ? String(dest.tx.id) : null,
        tfrReference: source.parsed.tfrReference,
        householdIncome: 0,
        householdConsumption: 0,
        householdAssetDelta: dest ? 0 : null,
        provenance: {
          evidence: dest ? 'td-tfr-reference-pair' : 'td-tfr-known-destination',
          calculator: 'Forecast',
          source: 'Forecast.householdInternalMovements',
        },
      };
      movements.push(movement);
      byTxId.set(String(source.tx.id), { movement, role: 'source' });
      if (dest) byTxId.set(String(dest.tx.id), { movement, role: 'destination' });
    }
    groups.forEach((legs, key) => {
      const sources = legs.filter(leg => leg.parsed.tfrDirection === 'TO');
      const receiptLegs = legs.filter(leg => leg.parsed.tfrDirection === 'FR');
      const receipts = pendingEncumbranceOnly ? receiptLegs : receiptLegs.filter(leg => leg.tx.pending !== true);
      // Keep non-cash receipts long enough to identify a contradiction. A
      // same-reference, same-day receipt with no qualified cash location
      // can never establish or confirm a cash destination.
      if (pendingNonCashReceipts.has(key) || receipts.some(receipt => !receipt.loc)) {
        for (const source of sources) {
          if (source.explicitlyPosted) contradictedSources.add(String(source.tx.id));
        }
        return;
      }
      const compatibleReceipt = (source, receipt) => source.loc !== receipt.loc
        && (!transferCounterparty(source) || transferCounterparty(source) === receipt.loc)
        && (!transferCounterparty(receipt) || transferCounterparty(receipt) === source.loc);
      for (const source of sources) {
        if (!source.admissible || !(pendingEncumbranceOnly ? source.observedPending : source.posted)
            || sources.some(other => other !== source && other.loc === source.loc)) continue;
        const destination = transferCounterparty(source);
        const candidates = receipts.filter(receipt => compatibleReceipt(source, receipt));
        const dest = candidates.length === 1 ? candidates[0] : null;
        const sendingAccount = dest && transferCounterparty(dest);
        const uniqueMatch = dest?.admissible && (sources.length === 1 || sendingAccount === source.loc)
          && sources.filter(other => compatibleReceipt(other, dest)).length === 1
          && savingsCents(source.amt, true) === -savingsCents(dest.amt, true);
        if (pendingEncumbranceOnly) {
          // Encumbrance reads identity from both legs without recording a
          // movement. A learned destination alone cannot exempt the debit.
          if (uniqueMatch && sources.length === 1 && receipts.length === 1 && (dest.observedPending || dest.posted)) {
            pairedPendingSourceIds.add(String(source.tx.id));
          }
          continue;
        }
        const canTeach = !originalLegs || source.explicitlyPosted && dest?.explicitlyPosted
          && originalLegs.has(source.tx) && originalLegs.has(dest.tx);
        const typedReceipt = dest?.explicitlyPosted && dest.tx.bankTfrReceipt === true;
        if (uniqueMatch && canTeach && dest.posted
            && ((!destination && !sendingAccount) || source.explicitlyPosted && typedReceipt)) {
          recordInternalMovement(source, dest, dest.loc);
        } else if (!originalLegs && source.explicitlyPosted && !source.tx.outgoingETransferIdentity
            && source.tx.currency?.toLowerCase() === 'cad' && destination && source.loc !== destination
            && (receipts.length === 0 || uniqueMatch && !typedReceipt)
            && householdCashLocationId({ atlasAccountId: destination, accountRole: 'household-reserve' })) {
          // Unsettled receipts can disprove the inference without joining the
          // posted pair or teaching a destination. Check before filtering by
          // account so a contrary or second receipt cannot disappear.
          const sourceCents = savingsCents(source.amt, true);
          const plausible = receiptLegs.filter(receipt => receipt.unsettledCashReceipt
            && -savingsCents(receipt.amt, true) === sourceCents);
          if (!plausible.length || plausible.length === 1 && plausible[0].loc === destination) {
            recordInternalMovement(source, null, destination);
          }
        }
      }
    });
    return { movements, byTxId, contradictedSources, pairedPendingSourceIds };
  }

  // Debits out of Bills that pay a bill a second time (#2505, #2548): the reading names exactly one bill on them, another
  // transaction is that bill's payment in full, and the money left no more than 15 days after the due date already paid (a later
  // one is nearer the next due date). Known by the shop alone, only the same amount counts. Parts of one payment are its own
  // transactions; a card charge never left Bills. In doubt it is no repeat: money into any of the household's cash accounts,
  // dated since the bill was paid, that is exactly that amount (alone or in parts) and is neither a matched pay or bill nor one
  // side of a transfer between its own accounts, may be that payment coming back. Each such credit answers for one.
  function repeatBillPaymentIds(packet, plan) {
    const out = new Set(), taken = new Set();
    const rows = packet && Array.isArray(packet.transactions) ? packet.transactions : [];
    const paid = packet && Array.isArray(packet.representedActuals) ? packet.representedActuals : [];
    const cents = value => Math.round(Number(value) * 100);
    const explained = new Set(paid.flatMap(entry => [entry?.transactionId, ...(entry?.transactionIds || [])]).map(String));
    const moved = pairHouseholdInternalMovements(rows).byTxId;
    const loose = rows.filter(row => row && row.accountRole === 'household-cash' && Number(row.amount) < 0
      && !explained.has(String(row.id)) && !moved.has(String(row.id)));
    for (const tx of rows) {
      if (tx?.atlasAccountId !== 'chequing-a' || !(Number(tx.amount) > 0) || tx.id == null || tx.representedBill !== false
          || tx.billNames?.length !== 1 || tx.billNameOnly === true || tx.pendingPostedDuplicate || tx.pendingPostedAmbiguous) continue;
      const id = tx.billNames[0], bill = (plan?.bills || []).find(row => row?.id === id);
      if (!bill) continue;
      const first = paid.find(entry => {
        if (entry?.id !== id || String(entry.transactionId) === String(tx.id)
            || (entry.transactionIds || []).map(String).includes(String(tx.id))) return false;
        // A part or a purchase standing as the payment is no full payment, unless this is the same amount again.
        if (cents(entry.actual) < cents(bill.amount) && cents(entry.actual) !== cents(tx.amount)) return false;
        const days = (Date.parse(tx.date) - Date.parse(entry.date)) / 86400000;
        return days >= -15 && days <= 15;
      });
      if (!first) continue;
      const since = [first.postedOn || first.date, tx.date].sort()[0];
      // The credits not yet answering for another repeat that add up to this one, to the cent.
      const target = cents(tx.amount), sums = new Map([[0, []]]);
      for (const row of loose) {
        const value = -cents(row.amount);
        if (taken.has(row) || row.date < since || !(value > 0)) continue;
        for (const [sum, used] of [...sums]) if (sum + value <= target && !sums.has(sum + value)) sums.set(sum + value, [...used, row]);
      }
      const back = sums.get(target);
      if (back) back.forEach(row => taken.add(row));
      else out.add(String(tx.id));
    }
    return out;
  }

  // What one published household row counts itself: its Spent less the part another row counts (#1760, spentCountedElsewhere).
  // An Unknown Spent (null, withheld, lookback, not ready) stays as it is, never 0: only two known numbers are subtracted.
  function householdRowSpent(row) {
    const spent = row ? row.spent : undefined;
    if (typeof spent !== 'number' || !Number.isFinite(spent)) return spent;
    const elsewhere = row.spentCountedElsewhere;
    return typeof elsewhere === 'number' && Number.isFinite(elsewhere) && elsewhere !== 0
      ? Math.round((spent - elsewhere) * 100) / 100 : spent;
  }

  // Owner (Dale, 2026-11-30; #1760): the ledger's category decides the row, and an owner tag on the purchase also counts it
  // toward that person's allowance. A tag never moves the purchase; it adds a second, listed fact (alsoListedIn). The tag is
  // the ledger's own: a tag or note naming exactly one of Dale and Amanda (the served packet carries it as ownerTag, the raw
  // tags and notes being stripped). Unlike personalSpendOwner it reads no merchant rule and no account name. Owner decision
  // (Dale, #821, 2026-12-01): Groceries is never a guilt-free purchase, whatever its tag or note. Shopping is handled where
  // it is classified, above.
  function ownerAllowanceListing(tx, cls) {
    if (!tx || !cls || cls.kind !== 'spend' || cls.householdSpending !== true || cls.needsConfirmation === true || cls.alsoListedIn) return cls;
    const row = cls.atlasRow || cls.categoryId;
    if (!row || row === PERSONAL_SHOPPING_ID || row === 'groceries' || row === DALE_GUILT_FREE_ID || row === AMANDA_GUILT_FREE_ID
        || CALENDAR_PERIOD_BUDGET_IDS.indexOf(row) < 0) return cls;
    let tag = tx.ownerTag === 'dale' || tx.ownerTag === 'amanda' ? tx.ownerTag : null;
    if (!tag) {
      const blob = [tx.notes, tx.note, tx.tags, tx.tag].map(value => (Array.isArray(value) ? value : [value])
        .map(item => (item && typeof item === 'object' ? item.name || item.label || item.id : item) || '').join(' ')).join(' ');
      const dale = /\bdale\b/i.test(blob), amanda = /\bamanda\b/i.test(blob);
      tag = dale && !amanda ? 'dale' : amanda && !dale ? 'amanda' : null;
    }
    return tag ? { ...cls, alsoListedIn: tag === 'dale' ? DALE_GUILT_FREE_ID : AMANDA_GUILT_FREE_ID } : cls;
  }

  // OD-094 item 3 / #2209 (Grok Bot, Plan #6, 2026-12-06): a pending credit INTO a Savings pot is proved only by a posted
  // Bills-side debit paired on account identity (the bank's own transfer reference and date, one source and one receipt,
  // equal and opposite amounts, each leg naming the other's account when it names one). Nothing is matched by amount alone.
  // Returns the Set of pending receipt ids so proved; every other pending row on the pot stays unproved.
  const provenPendingSavingsMovesCache = new WeakMap();
  function provenPendingSavingsMoves(transactions) {
    if (!Array.isArray(transactions)) return new Set();
    const cached = provenPendingSavingsMovesCache.get(transactions);
    if (cached) return cached;
    const idCounts = new Map(), groups = new Map(), proved = new Set();
    for (const tx of transactions) if (tx && tx.id != null && tx.id !== '') idCounts.set(String(tx.id), (idCounts.get(String(tx.id)) || 0) + 1);
    for (const tx of transactions) {
      if (!tx || tx.id == null || tx.id === '') continue;
      const parsed = parseTdInternalTransferIdentity(tx), date = financialDate(tx.date);
      if (!parsed || !date) continue;
      const key = parsed.tfrReference + '@' + date, list = groups.get(key) || [];
      list.push({ tx, parsed, loc: householdCashLocationId(tx) });
      groups.set(key, list);
    }
    const clean = (leg, id) => idCounts.get(String(leg.tx.id)) === 1 && !leg.tx.coverageCurrencyConflict
      && !leg.tx.pendingPostedAmbiguous && !leg.tx.pendingPostedDuplicate && !leg.tx.contradictoryEvidence
      && !leg.tx.isGroup && leg.tx.parentId == null && savingsCents(leg.tx.amount, true) != null
      && (leg.tx.currency == null || String(leg.tx.currency).toLowerCase() === 'cad')
      && [leg.tx.atlasAccountId, leg.tx.accountId, leg.tx.account].every(value => !value || value === id);
    groups.forEach(legs => {
      if (legs.length !== 2) return;
      const source = legs.find(leg => leg.parsed.tfrDirection === 'TO'), receipt = legs.find(leg => leg.parsed.tfrDirection === 'FR');
      if (!source || !receipt || source.loc !== BILLS_ACCOUNT_ID || !['savings', 'savings-dont-touch'].includes(receipt.loc)
          || !clean(source, source.loc) || !clean(receipt, receipt.loc)) return;
      const named = leg => leg.tx.tfrCounterpartyAccountId || null;
      if ((named(source) && named(source) !== receipt.loc) || (named(receipt) && named(receipt) !== source.loc)) return;
      const posted = source.tx.pending === false && source.tx.savingsPostingEvidence === 'posted';
      const pending = receipt.tx.pending === true && receipt.tx.savingsPostingEvidence === 'pending';
      const cents = savingsCents(source.tx.amount, true);
      if (posted && pending && cents > 0 && cents === -savingsCents(receipt.tx.amount, true)) proved.add(String(receipt.tx.id));
    });
    provenPendingSavingsMovesCache.set(transactions, proved);
    return proved;
  }

  // Display-only eligibility for a receipt's ledger name: Forecast's own positive Other income classification, asked as is.
  // No second classifier; a throw or anything but true means not eligible. The observer's receipt-only projection reads it.
  const otherIncomeReceiptEligible = (tx, plan, opts) => {
    try { return late('isGenuineOtherIncomeTransaction')(tx, plan, opts) === true; } catch (_) { return false; }
  };

  // What the household calls its own accounts. A transfer between two of them reads "To Weekly" or "From Savings" where the bank's
  // text names the other one (tfrCounterpartyAccountId), else "Transfer"; null for a row that is no such transfer. Display only.
  const OWN_ACCOUNT_NAMES = { 'chequing-a': 'Bills', 'chequing-b': 'Weekly', savings: 'Savings', 'savings-dont-touch': 'Savings' };
  function ownTransferName(tx) {
    if (tx?.internalTransferIdentity !== true) return null;
    const other = OWN_ACCOUNT_NAMES[tx.tfrCounterpartyAccountId], way = { TO: 'To ', FR: 'From ' }[tx.tfrDirection];
    return other && way ? way + other : 'Transfer';
  }

  // What a debit without a known card was, where the ledger says so: the plan's bill it pays or a transfer between two own accounts
  // ('own-move', no payment to a card), or an e-transfer. Null for one that anything ties to a card, and for one nobody can name.
  // Display only.
  function unassignedDebitKind(tx, packet, plan) {
    if (tx.cardPaymentIdentity === true || tx.tdCardPaymentIdentity === true
      || [tx.cardPaymentNoteDestination, tx.cardPaymentDestination, tx.minimumCategoryDebt].some(card => typeof card === 'string' && card)) return null;
    const paid = [...new Set((packet?.representedActuals || []).filter(row => row && (row.transactionId === tx.id || row.transactionIds?.includes(tx.id))).map(row => row.id))];
    if (tx.internalTransferIdentity === true || (paid.length === 1 && (plan?.bills || []).some(row => row?.id === paid[0]))) return 'own-move';
    return tx.outgoingETransferIdentity === true ? 'e-transfer' : null;
  }

  return {
    ownTransferName, unassignedDebitKind, otherIncomeReceiptEligible, heldOutflowCycleSpend, postedUnassignedCashIds, pendingPostedDuplicateIdSet, pendingHoldReleases, heldOutflowReader,
    budgetSupportingRowSink, classifyCurrentPeriodTransactionCore, sumCategoryActuals, pairHouseholdInternalMovements, repeatBillPaymentIds, householdRowSpent, ownerAllowanceListing, provenPendingSavingsMoves,
    moneyBackShare, moneyBackExpected, filedAsPayment, MONEY_BACK_QUESTIONS, lineOfCreditPayments, paidFromPayCategory, bankHoliday, householdBankHoliday, missingPayBusinessDaysAfter, provedPostedPaymentSuccessor, pendingInternalMovementLeg,
  };
});
