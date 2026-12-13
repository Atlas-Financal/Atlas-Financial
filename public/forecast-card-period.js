'use strict';
/* Forecast-owned posted card movement reporting. No DOM, cash/debt walk,
 * minimum allocation, balance write or provider fetch. Forecast supplies the
 * incumbent date/cents/classification/parent primitives below. */
(function init(root, factory) {
  const api = factory(typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./display-name') : root.DisplayName);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ForecastCardPeriod = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function buildApi(DisplayName) {
  // Positive posted payer evidence is not the card's repayment progress
  // when another movement is unresolved. Keep it out of ordinary line
  // fields and aggregates; only the shared display hold may read it.
  const provedSentByLine = new WeakMap();
  // Private planning evidence only. Never a payment or a cash movement.
  const budgetedPurchases = new WeakSet();
  const annualFeeRefunds = new WeakSet();
  const currentMinimumCards = new WeakMap();
  const purchaseCarryByCard = new WeakMap();
  const confirmedPaymentSent = line => provedSentByLine.get(line) || null;
  const BALANCE_VERDICTS = ['stale', 'current', 'not-assessed', 'undated', 'after-as-of'];
  const cardIdentities = [['travelvisa', 'Travel'], ['cashback', 'Cash Back'], ['tdcc', 'Emerald'],
    ['triangle', 'Triangle'], ['mbna', 'Amazon Mastercard']];
  // #2488: only an assignment or one uniquely linked posted receipt
  // establishes the destination. Pending receipts can still compete.
  // A minimum or nearby purchase is never payment evidence. We cannot
  // prove freshness for every possible recipient here, so emit no hint.
  const INFER_WINDOW_DAYS = 3;
  function inferDestinations(packet, start, end, assigned, unassigned, byCard, primitives) {
    const originalSentReference = tx => tx.originalDescriptionKnown === true && tx.tfrDirection === 'TO' && tx.tfrReference;
    const out = unassigned.map(entry => ({ ...entry, inferred: null }));
    const noteless = out.filter(({ tx, value, destination }) => value > 0 && !destination.reason
      && tx.accountRole === 'household-cash' && (tx.atlasAccountId || tx.account || tx.accountId) === primitives.billsAccountId
      && typeof primitives.cardPaymentNote === 'function'
      && (!primitives.cardPaymentNote(tx) || tx.cardPaymentNoteByAmount === true));
    // A debit whose own row names a line may only be confirmed to that line; two names that disagree infer nothing.
    const named = new Map(noteless.map(d => [d, typeof primitives.namedDestination === 'function' ? primitives.namedDestination(d.tx) : null]));
    const allowed = (d, cardId) => !named.get(d) || named.get(d) === cardId;
    const rows = Array.isArray(packet && packet.transactions) ? packet.transactions : [];
    const landings = [];
    const byIdentity = new Map();
    for (const tx of rows) {
      if (!tx || !['revolving-credit', 'heloc'].includes(tx.accountRole) || tx.contradictoryEvidence === true) continue;
      // Only a payment or transfer receipt can be a landing (never a purchase refund), and never a split parent.
      if (typeof primitives.cardPaymentLanding !== 'function' || !primitives.cardPaymentLanding(tx)) continue;
      if (typeof primitives.skipParent === 'function' && primitives.skipParent(tx, packet)) continue;
      const cardId = tx.atlasAccountId || tx.account;
      if (!byCard.has(cardId) || !primitives.date(tx.date)) continue;
      const pending = tx.pending === true;
      if (pending && (tx.pendingPostedDuplicate === true || primitives.replacedPending?.(tx))) continue;
      // The payer path's own evidence checks (Codex on #1650): conflicting account aliases or an ambiguous pending/posted
      // pairing are not evidence of a destination.
      const aliases = [tx.atlasAccountId, tx.account, tx.accountId].filter(v => v != null).map(String);
      if (new Set(aliases).size > 1 || tx.pendingPostedAmbiguous === true || tx.isGroup === true) continue;
      if (!pending && !(tx.pending === false && tx.savingsPostingEvidence !== 'pending')) continue;
      const cents = primitives.money(tx);
      if (cents === null || !(cents < 0)) continue;
      const landing = { tx, cardId, cents, pending, duplicate: false };
      // Repeated source identity cannot provide two independent receipts, even on different dates.
      for (const key of [tx.id != null && 'id:' + tx.id, tx.coverageRef && 'ref:' + tx.coverageRef]) {
        if (!key) continue;
        const previous = byIdentity.get(key);
        if (previous) previous.duplicate = landing.duplicate = true;
        byIdentity.set(key, landing);
      }
      landings.push(landing);
    }
    const near = (debit, landing) => landing.cents === -debit.value
      && landing.tx.date >= primitives.addDays(debit.tx.date, -INFER_WINDOW_DAYS)
      && landing.tx.date <= primitives.addDays(debit.tx.date, INFER_WINDOW_DAYS);
    // Posting windows cross payday. Debits outside this view do not
    // contribute activity here, but still compete for the same receipt.
    const outsideClaim = landing => rows.some(tx => {
      if (!tx || !primitives.date(tx.date) || (tx.date >= start && tx.date <= end)
          || !['household-cash', 'household-reserve'].includes(tx.accountRole)
          || primitives.skipParent?.(tx, packet) || primitives.replacedPending?.(tx)) return false;
      const owner = primitives.payingSidePayment(tx);
      if (!owner || (owner.cardId && owner.cardId !== landing.cardId)
          || !near({ tx, value: primitives.money(tx) }, landing)) return false;
      const ref = originalSentReference(tx);
      return !(ref && landing.tx.bankTfrReceipt === true && ref !== landing.tx.tfrReference);
    });
    const nearby = new Map([...assigned, ...noteless].map(d => [d, landings.filter(l => near(d, l))]));
    const reserved = new Set();
    function candidatesFor(debit) {
      const mine = nearby.get(debit).filter(l => !reserved.has(l)
        && (debit.cardId ? l.cardId === debit.cardId : allowed(debit, l.cardId)));
      if (new Set(mine.map(l => l.cardId)).size > 1) return mine; // OD-044: competing lines stay held.
      // A bank reference on both legs can narrow competing equal receipts.
      const sent = originalSentReference(debit.tx);
      const compatible = mine.filter(({ tx }) =>
        (!tx.tfrCounterpartyAccountId || tx.tfrCounterpartyAccountId === debit.tx.atlasAccountId)
        && (!sent || tx.bankTfrReceipt !== true || sent === tx.tfrReference));
      const referenced = compatible.filter(({ tx }) => sent && tx.bankTfrReceipt === true && sent === tx.tfrReference);
      return referenced.length ? referenced : compatible;
    }
    // Reserve uniquely identified noted receipts simultaneously before testing how
    // many card lines fit an unnamed debit. A still-ambiguous note remains a competitor.
    const notedCandidates = assigned.map(debit => [debit, candidatesFor(debit)]);
    for (const [, own] of notedCandidates) {
      if (own.length === 1) reserved.add(own[0]);
    }
    const unresolved = notedCandidates.filter(([, own]) => own.length > 1).map(([debit]) => debit).concat(noteless);
    const candidates = new Map(unresolved.map(d => [d, candidatesFor(d)]));

    // #1703: dates can disambiguate competing equal payments only with
    // original bank reference or qualified source-account evidence. Pairing
    // two generic receipts by dates and amount alone proves neither debit.
    const exact = new Map();
    for (const [debit, mine] of candidates) {
      if (new Set(mine.map(l => l.cardId)).size !== 1) continue;
      const sameDay = mine.filter(l => l.tx.date === debit.tx.date);
      if (sameDay.length !== 1 || sameDay[0].duplicate) continue;
      const { tx } = sameDay[0];
      const sent = originalSentReference(debit.tx);
      if ((sent && tx.bankTfrReceipt === true && tx.tfrReference === sent)
          || (tx.tfrCounterpartyAccountId && tx.tfrCounterpartyAccountId === debit.tx.atlasAccountId)) {
        exact.set(debit, sameDay[0]);
      }
    }
    const resolved = new Map(candidates);
    for (const [debit, sameDay] of exact) {
      const peers = unresolved.filter(other => candidates.get(other).includes(sameDay));
      if (peers.length > 1 && peers.every(other => exact.has(other))
          && new Set(peers.map(other => exact.get(other))).size === peers.length) {
        resolved.set(debit, [sameDay]);
      }
    }
    for (const debit of noteless) {
      const mine = resolved.get(debit);
      if (mine.length !== 1) continue;
      const landing = mine[0];
      if (landing.duplicate || unresolved.some(other => other !== debit && resolved.get(other).includes(landing))) continue;
      if (landing.pending || landing.tx.savingsPostingEvidence !== 'posted') continue;
      if (outsideClaim(landing)) continue;
      // A legacy amount-based note is never the proof. Only this unique
      // posted receipt can establish the payment. Preserve the conservative
      // trust of an agreeing suggestion without letting it choose the card.
      const suggested = debit.tx.cardPaymentNoteByAmount === true
        && debit.tx.cardPaymentNoteDestination === landing.cardId;
      debit.inferred = { cardId: landing.cardId, ...(suggested ? { reason: 'card-payment-by-amount' } : {}) };
    }
    return out.map(entry => ({ tx: entry.tx, value: entry.value, destination: entry.inferred, reason: entry.destination.reason }));
  }
  const repaymentEvidence = new WeakMap();
  // The card activity and gross payer figure retain the real debit and date.
  // Bills and Credit alone share this narrower view for minimum coverage.
  const minimumPayerFigures = new WeakMap();
  const minimumPayerFigure = posted => minimumPayerFigures.get(posted) || posted;
  // The paying account owns this figure. Card postings, allocations and balances cannot establish who sent a payment.
  function periodPayerPayments(packet, start, through, observed, primitives, end, unpairedLater) {
    const unconfirmedPayments = [];
    // The HELOC is paid from Bills like a card (Dale, #821 7161929211), so it has a paying-side bucket too.
    const byCard = new Map(cardIdentities.concat([['heloc']]).map(([id]) => [id, { cents: 0, reasons: new Set(), gaps: new Set(), debits: [] }]));
    const inFlight = new Map([...byCard.keys()].map(id => [id, { cents: 0, gaps: new Set(), debits: [] }]));
    const globalGaps = new Set();
    const query = packet?.transactionWindow;
    const syncRows = Array.isArray(packet?.syncEvidence) ? packet.syncEvidence : [];
    const payerSync = syncRows.filter(row => ['household-cash', 'household-reserve'].includes(row?.role));
    const pendingObserved = typeof primitives.coverageComplete === 'function'
      && primitives.coverageComplete(packet?.pendingCoverage);
    // The walk over the period's paying-side rows: per card its cents, reasons and gaps (in `buckets`), gaps with no
    // card identity in `outside`; returns the assigned and unassigned rows and whether a debit was seen.
    // A payment-like debit in the period that the walk could not attribute to a card (a pending debit that is not a
    // ledger-named Bills debit, a named debit from another account, or a card-noted debit with no destination): it
    // may be a repayment, so no figure can claim "no payment" (#2384). Set by the real walk only.
    let ignoredPaymentLike = false;
    const walk = (buckets, outside) => {
      let debitSeen = false;
      const candidates = [];
      const identities = new Map();
      for (const tx of packet.transactions) {
        if (!tx || primitives.skipParent(tx, packet)) continue;
        const pending = tx.pending === true && tx.savingsPostingEvidence !== 'posted';
        const id = tx.id == null ? '' : String(tx.id).trim();
        const keys = id ? ['id:' + id] : [];
        if (typeof tx.coverageRef === 'string' && tx.coverageRef.trim()) keys.push('ref:' + tx.coverageRef.trim());
        // Count identities before classification. A pending copy cannot invalidate posted cash evidence.
        for (const key of keys) {
          const count = identities.get(key) || { total: 0, posted: 0 };
          count.total++;
          if (!pending) count.posted++;
          identities.set(key, count);
        }
        const inPeriod = primitives.date(tx.date) && tx.date >= start && tx.date <= through;
        // Only a row the ledger already recognises as payment-like (a card-payment identity, a card note, or an explicit
        // payment or transfer kind) can hide a repayment; an independently classified purchase never vetoes the zero.
        const paymentLike = tx.cardPaymentIdentity === true || !!primitives.cardPaymentNote?.(tx)
          || ['payment', 'card-payment', 'bill-payment', 'transfer', 'internal-transfer'].includes(typeof tx.kindHint === 'string' ? tx.kindHint.trim().toLowerCase() : '');
        const outgoing = inPeriod && paymentLike && tx.accountRole !== 'revolving-credit' && primitives.money(tx) > 0;
        // OD-056 admits only a ledger-named Bills debit. OD-044 inference remains posted-only.
        if (pending && (buckets !== byCard || tx.savingsPostingEvidence !== 'pending'
          || tx.accountRole !== 'household-cash' || (tx.atlasAccountId || tx.account || tx.accountId) !== primitives.billsAccountId
          || !primitives.cardPaymentNote?.(tx) || primitives.replacedPending?.(tx))) {
          if (buckets === byCard && outgoing && !primitives.replacedPending?.(tx)) ignoredPaymentLike = true;
          continue;
        }
        let destination = primitives.payingSidePayment(tx);
        // The minimum observer can already own a posted, categorized debit
        // without an issuer mirror. Preserve that decision, including the
        // later-statement exclusion, without matching the amount again.
        if (destination?.cardId === null && !destination.reason && tx.pending === false
            && tx.savingsPostingEvidence === 'posted' && packet.cardMinimumOwnership === 'available'
            && tx.cardMinimumOwned === true && !tx.cardMinimumUnknown && !tx.cardMinimumDisagreement
            && tx.accountRole === 'household-cash' && buckets.has(tx.minimumCategoryDebt)
            && primitives.namedDestination?.(tx) === tx.minimumCategoryDebt) {
          destination = { cardId: tx.minimumCategoryDebt, trust: 'estimated', reason: 'household-category' };
        }
        if (!destination && !pending && buckets === byCard && outgoing) ignoredPaymentLike = true;
        if (destination && (!pending || buckets.has(destination.cardId))) {
          candidates.push({ tx, destination, id, keys, pending });
        }
      }
      const unassigned = [], assigned = [];
      for (const { tx, destination, id, keys, pending } of candidates) {
        const bucket = (pending ? inFlight : buckets).get(destination.cardId);
        const gaps = bucket ? bucket.gaps : outside;
        if (!primitives.date(tx.date)) { gaps.add('transaction-date-unqualified'); continue; }
        if (tx.date < start || tx.date > through) continue;
        const value = primitives.money(tx);
        if (value === null) { gaps.add('transaction-amount-unqualified'); continue; }
        if (value === 0) continue;
        const aliases = [tx.atlasAccountId, tx.account, tx.accountId].filter(v => v != null).map(String);
        const settlementAmbiguous = tx.pendingPostedAmbiguous === true;
        const evidenceConflict = !id || (!pending && (tx.pending !== false || tx.savingsPostingEvidence !== 'posted'))
          || new Set(aliases).size > 1 || tx.isGroup === true || tx.contradictoryEvidence === true;
        // An incoming deposit with no card identity cannot withhold Credit through its own
        // settlement ambiguity. A card candidate, or a conflict that could hide a debit or
        // reversal, still opens the gap.
        const outsideDeposit = !bucket && value < 0 && typeof primitives.incomingCardReversal === 'function' && !primitives.incomingCardReversal(tx);
        if (evidenceConflict || (settlementAmbiguous && !outsideDeposit)) {
          gaps.add('paying-side-evidence-unconfirmed');
          continue;
        }
        // Before any skip below: a copy with this identity can carry another classification and
        // never reach this loop, so only a row with a unique identity is passed over as a deposit.
        if (keys.some(key => identities.get(key)[pending ? 'total' : 'posted'] > 1)) {
          gaps.add('duplicate-identity');
          continue;
        }
        if (pending) {
          if (!pendingObserved) { gaps.add('pending-payment-coverage-incomplete'); continue; }
          if (value < 0) gaps.add('payment-direction-unresolved');
          else {
            bucket.cents += value;
            bucket.debits.push({ date: tx.date, cents: value });
          }
          continue;
        }
        debitSeen ||= value > 0;
        // An internal debit can show the payer was observed without supplying a card payment or reversal.
        if (primitives.unnotedHouseholdMovement?.(tx)) continue;
        if (!bucket) {
          // No card identity, and a unique identity: an incoming deposit is not a payment and not a reversal.
          if (outsideDeposit) continue;
          unassigned.push({ tx, value, destination });
        } else if (value < 0) {
          bucket.gaps.add('payment-direction-unresolved');
        } else {
          bucket.cents += value;
          if (!Number.isSafeInteger(bucket.cents)) bucket.gaps.add('transaction-amount-unqualified');
          if (destination.trust === 'estimated') bucket.reasons.add(destination.reason || 'card-payment-by-amount');
          bucket.debits?.push({ date: tx.date, cents: value, ref: tx.coverageRef,
            bills: aliases[0] === primitives.billsAccountId });
          assigned.push({ tx, value, cardId: destination.cardId });
        }
      }
      return { assigned, unassigned, debitSeen };
    };
    if (!observed || !query || query.complete !== true || query.hasMore !== false || query.truncated !== false
      || (typeof primitives.coverageComplete === 'function' && !primitives.coverageComplete(query))
      || query.startDate !== packet.coverageStart || query.endDate !== packet.coverageThrough
      || payerSync.some(row => row.syncEvidence === 'failed')
      || typeof primitives.payingSidePayment !== 'function') {
      globalGaps.add('paying-side-coverage-incomplete');
      // Veto only (OD-045; lead decision on #1671): the gap stands and the partial rows supply no amount, destination,
      // receipt, unconfirmed entry or decision. The same walk, on a throwaway copy, only adds the reversal, conflict and
      // evidence gaps it finds to each card, so a current observed contradiction beats a held line (heldCardLineCoversPayerGap
      // in forecast.js accepts coverage reasons alone). Rows that cannot be inspected fail closed.
      const inspectable = Array.isArray(packet?.transactions) && typeof primitives.payingSidePayment === 'function'
        && typeof primitives.date === 'function' && typeof primitives.money === 'function' && typeof primitives.skipParent === 'function'
        && !!primitives.date(start) && !!primitives.date(through);
      if (!inspectable) {
        for (const bucket of byCard.values()) bucket.gaps.add('paying-side-rows-uninspected');
      } else {
        const shadow = new Map([...byCard.keys()].map(id => [id, { cents: 0, reasons: new Set(), gaps: new Set() }]));
        const outside = new Set();
        const { unassigned } = walk(shadow, outside);
        // A row the walk could not attribute to one card vetoes every card: an incoming one is a reversal of some card's
        // payment; an outgoing one is a payment whose destination is in conflict (its own reason, for example a note that
        // contradicts the payee, a proved receipt or another card or the HELOC) or not yet known. Its amount is never used.
        const unattributed = new Set(unassigned.map(({ value, destination }) => (value < 0 ? 'payment-direction-unresolved'
          : destination && destination.reason === 'card-payment-destination-conflict' ? 'card-payment-destination-conflict'
            : 'card-payment-destination-unconfirmed')));
        for (const [id, bucket] of byCard) {
          for (const gap of [...shadow.get(id).gaps, ...outside, ...unattributed]) bucket.gaps.add(gap);
        }
      }
    } else {
      // A page can be complete while the paying account is unseen. Require a proven payer sync or an observed debit.
      let payerObserved = payerSync.some(row => row.id && row.syncEvidence === 'proven' && !row.reason
        && (row.fields?.last_fetch === true || row.fields?.plaid_last_successful_update === true)
        && syncRows.filter(other => other?.id === row.id).length === 1);
      const { assigned, unassigned, debitSeen } = walk(byCard, globalGaps);
      payerObserved ||= debitSeen;
      const protectMinimum = (tx, cardId, value) => {
        const owner = unpairedLater?.get(tx);
        // A premature marker rules out this debit even without an issuer
        // credit. Keep it in gross activity. An independent owner record wins.
        const beforeClose = tx.cardMinimumBeforeClose === true && tx.cardMinimumOwned !== true;
        if (!beforeClose && (!owner || owner.account !== cardId || owner.start !== start)) return;
        const bucket = byCard.get(cardId);
        if (owner?.ambiguous && owner.account === cardId && owner.start === start) bucket.minimumDisputed = true;
        bucket.later = (bucket.later || 0) + value;
      };
      for (const { tx, value, cardId } of assigned) protectMinimum(tx, cardId, value);
      for (const { tx, value, destination, reason } of inferDestinations(packet, start, end || through, assigned, unassigned, byCard, primitives)) {
        if (destination) {
          const bucket = byCard.get(destination.cardId);
          protectMinimum(tx, destination.cardId, value);
          bucket.cents += value;
          if (!Number.isSafeInteger(bucket.cents)) bucket.gaps.add('transaction-amount-unqualified');
          bucket.debits.push({ date: tx.date, cents: value, ref: tx.coverageRef,
            bills: (tx.atlasAccountId || tx.account || tx.accountId) === primitives.billsAccountId });
          if (destination.reason) bucket.reasons.add(destination.reason);
        } else {
          // OD-028: a qualified ordinary outgoing Bills payment with no card
          // earns no notice on the Stack. Keep it in this list for trust,
          // coverage and minimum checks; reversals and contradictions are not silent.
          const silentDestination = value > 0 && !reason && tx.accountRole === 'household-cash'
            && (tx.atlasAccountId || tx.account || tx.accountId) === primitives.billsAccountId
            && !tx.provedPayerReceipt && !tx.cardMinimumOwned && !tx.cardMinimumUnknown
            && !tx.cardMinimumDisagreement && !tx.representedBill && !tx.pendingPostedDuplicate;
          unconfirmedPayments.push({ date: tx.date, amount: value / 100, ...(reason ? { reason } : {}),
            ...(silentDestination ? { silentDestination: true } : {}) });
        }
      }
      if (!payerObserved) globalGaps.add('paying-account-not-observed');
      // The hold reader needs the exact posted rows accepted by this walk.
      // Keep them in-process and exclude inferred destinations.
      const heloc = byCard.get('heloc');
      if (primitives.captureHelocPayerDebits && !globalGaps.size && !heloc.gaps.size && heloc.cents > 0) {
        primitives.captureHelocPayerDebits(assigned.filter(row => row.cardId === 'heloc').map(row => row.tx));
      }
    }
    const paid = (id, pending = null) => {
      const bucket = byCard.get(id);
      const gaps = new Set([...globalGaps, ...bucket.gaps, ...(pending?.gaps || [])]);
      // Like a posted debit, a qualified in-flight debit observes its payer even without a sync timestamp.
      if (pending?.cents > 0) gaps.delete('paying-account-not-observed');
      const total = bucket.cents + (pending?.cents || 0);
      if (!Number.isSafeInteger(total)) gaps.add('transaction-amount-unqualified');
      if (gaps.size) return { amount: null, trust: 'unavailable', reasons: [...gaps] };
      const reasons = [...bucket.reasons];
      if (pending?.cents) reasons.push('includes-pending');
      if (!total && !reasons.length) reasons.push('no-confirmed-paying-side-payments');
      return { amount: total / 100, trust: reasons.length ? 'estimated' : 'calculated', reasons };
    };
    // D10: the card sheet lists only the payer walk's accepted debits. No
    // source identities, ledger notes or issuer credits leave this boundary.
    const activity = (rows, figure) => figure.amount === null ? null
      : rows.slice().sort((a, b) => a.date.localeCompare(b.date)).map(row => ({ date: row.date, amount: row.cents / 100 }));
    const figures = (id, issuerMinimums) => {
      // Cash settlement reads posted payments. Only Credit adds the qualified amount still in flight.
      const pending = inFlight.get(id);
      const postedFigure = paid(id), pendingFigure = paid(id, pending);
      const posted = byCard.get(id);
      if (posted.later && postedFigure.amount != null) {
        // Keep an independent payment on this card. If every candidate
        // is disputed, the minimum is unknown, not a proved zero.
        const remaining = posted.cents - posted.later;
        minimumPayerFigures.set(postedFigure, posted.minimumDisputed && remaining === 0
          ? { amount: null, trust: 'unavailable', reasons: ['card-payment-unconfirmed'] }
          : { ...postedFigure, amount: remaining / 100 });
      }
      const figures = { payerPaid: postedFigure, ...(ignoredPaymentLike ? { payerIgnoredPaymentLike: true } : {}),
        ...(pending.cents || pending.gaps.size ? { payerPaidIncludingPending: pendingFigure } : {}),
        ...(id === 'heloc' ? {} : { payerActivity: {
          posted: activity(byCard.get(id).debits, postedFigure),
          pending: pendingObserved ? activity(pending.debits, pendingFigure) : null,
        } }) };
      if (issuerMinimums === undefined) return figures;
      if (issuerMinimums === null) return { ...figures, issuerMinimumRemaining: null };
      // The reconciler owns posted coverage. Credit alone also admits identified pending
      // debits (OD-056). Apply each once to the eligible outstanding occurrences.
      const remaining = issuerMinimums.map(row => row.remaining);
      const issuerPostedRemaining = remaining.reduce((sum, value) => sum + value, 0) / 100;
      for (const debit of pending.debits.slice().sort((a, b) => a.date.localeCompare(b.date))) {
        let available = debit.cents;
        for (const [i, minimum] of issuerMinimums.entries()) {
          if (minimum.cutoff && debit.date <= minimum.cutoff) continue;
          const applied = Math.min(remaining[i], available);
          remaining[i] -= applied;
          available -= applied;
        }
      }
      return { ...figures, issuerPostedRemaining, issuerMinimumRemaining: remaining.reduce((sum, value) => sum + value, 0) / 100 };
    };
    return { figures, unconfirmedPayments, postedDebits: id => byCard.get(id).debits };
  }
  // #2440. Only the posted, allocation-aware figure can prevent a
  // previously settled minimum from reappearing after payday.
  function closedPayer(packet, start, end, primitives, exclusions) {
    const payer = periodPayerPayments(packet, start, end, true, primitives, end, exclusions);
    return id => {
      if (!cardIdentities.some(([card]) => card === id)) return null;
      const paid = minimumPayerFigure(payer.figures(id).payerPaid);
      return paid && Number.isFinite(paid.amount) && ['estimated', 'calculated'].includes(paid.trust)
        ? Math.round(paid.amount * 100) : null;
    };
  }
  // #2473. The observer can prove that *all* rejected rows are ordinary
  // purchases on other cards. Require the same earned window, no ignored
  // currency/payer gap and no conflicting identity. This is not a new
  // transaction-coverage stamp and never authorizes a cash calculation.
  const independentProgress = new WeakMap();
  function eligiblePeers({ packet: p, window, asOf, windowQualified, overlay }, { date, coverageComplete }) {
    const q = p?.transactionWindow, causes = p?.transactionCoverageCauses;
    if (p?.transactionCoverage !== 'incomplete' || !windowQualified || overlay?.applied !== true
        || !Array.isArray(causes) || causes.length !== 1 || causes[0] !== 'card-row-unconfirmed'
        || !Array.isArray(p.transactions) || !Array.isArray(p.syncEvidence)
        || !Array.isArray(p.currencyUnconfirmed) || p.currencyUnconfirmed.length
        || !Array.isArray(p.cardCoverageUnconfirmed) || !p.cardCoverageUnconfirmed.length
        || p.observationAsOf !== asOf || !(window?.start <= asOf && asOf <= window?.end)
        || !date(p.coverageStart) || !date(p.coverageThrough) || p.coverageStart > window.start
        || p.coverageThrough < asOf || !coverageComplete?.(q) || !coverageComplete(p.pendingCoverage)
        || q.hasMore !== false || q.truncated !== false || q.startDate !== p.coverageStart || q.endDate !== p.coverageThrough
        || p.syncEvidence.some(row => !row || row.syncEvidence === 'failed')) return null;
    const refs = new Set(p.transactions.map(row => row?.coverageRef));
    for (const gap of p.cardCoverageUnconfirmed) {
      if (gap?.reason !== 'native-plan-currency-unconfirmed' || !date(gap.date)
          || gap.date < window.start || gap.date > asOf || !/^pc-[0-9a-f]{24}$/.test(gap.ref) || refs.has(gap.ref)) return null;
      refs.add(gap.ref);
    }
    const peers = p.syncEvidence.filter(row => row.otherCardPurchasesOnly === true && row.role === 'revolving-credit'
      && row.syncEvidence === 'proven' && !row.reason && p.syncEvidence.filter(r => r.id === row.id).length === 1);
    return peers.length ? new Set(peers.map(row => row.id)) : null;
  }
  function publish(input, primitives) {
    const result = readPeriods(input, primitives, null);
    const peers = eligiblePeers(input, primitives);
    if (peers) {
      // This second read is deliberately private. Never replace the
      // original publication or call the HELOC capture callback twice.
      const display = readPeriods(input, { ...primitives, captureHelocPayerDebits: null }, peers);
      independentProgress.set(result, { peers, display });
    }
    return result;
  }
  function readPeriods(input, primitives, peers) {
    const { date, cents, addDays, skipParent, classify } = primitives;
    // PA-4a-2a: read coverage evidence with Forecast's one strict rule, so this
    // publication agrees with the reconciliation it reports.
    const covered = typeof primitives.coverageComplete === 'function'
      ? primitives.coverageComplete : value => value === 'complete';
    const { plan, debts, asOf, window, packet, balanceEvidence, overlay, paymentAllocations, acceptedRefunds } = input;
    // HELOC is the owner's existing revolving facility. Use the same native
    // movement and endpoint evidence; its recorded balance is never a net.
    const identities = (debts || []).some(row => row?.id === 'heloc')
      ? cardIdentities.concat([['heloc', 'HELOC']]) : cardIdentities;
    const start = window?.start, end = window?.end;
    const role = date(start) && date(end) && date(asOf)
      ? start > asOf ? 'future' : end < asOf ? 'past' : 'current' : 'unknown';
    const through = role === 'future' ? null : role === 'past' ? end : asOf;
    const windowKnown = input.windowQualified === true && date(start) && date(end) && start <= end && date(asOf);
    const ledgerValid = Array.isArray(packet?.transactions);
    const rows = ledgerValid ? packet.transactions : [];
    const packetCurrent = packet?.schema === 'atlas-current-period-actuals/v1' && packet.observationAsOf === asOf;
    // PA-4a-2a: no coverage label without valid, ordered coverage bounds.
    const boundsValid = !!(date(packet?.coverageStart) && date(packet?.coverageThrough)
      && packet.coverageStart <= packet.coverageThrough);
    const fullCoverage = packetCurrent && ledgerValid && covered(packet.transactionCoverage)
      && date(packet.coverageStart) && date(packet.coverageThrough)
      && packet.coverageStart <= start && packet.coverageThrough >= through;
    const payer = periodPayerPayments(packet, start, through, windowKnown && through && (fullCoverage || !!peers), primitives, end, paymentAllocations?.unpairedLater);
    // The quiet-card zero (currentPurchaseRepayment) needs every outgoing Bills debit in the period accounted for: it is
    // either assigned by an explicit authoritative card note to another card (the note's own destination, not by amount), or Lunch Money marks
    // the row reviewed. The observer's literal bit savingsSpendReviewUncertain === false is the only reviewed evidence; a
    // missing, true or malformed bit is not reviewed. Posted and pending, whatever the category. Reviewed is not repayment
    // proof: the unresolved, same-card, ambiguous, receipt-only and in-flight guards below still decide on their own.
    const unreviewedBillsDebit = windowKnown && through && ledgerValid && rows.some(tx => {
      if (!tx || !date(tx.date) || tx.date < start || tx.date > through) return false;
      if ((tx.atlasAccountId || tx.account || tx.accountId) !== primitives.billsAccountId) return false;
      if (skipParent(tx, packet) || !(primitives.money(tx) > 0)) return false;
      if (typeof primitives.replacedPending === 'function' && primitives.replacedPending(tx) === true) return false;
      if (tx.savingsSpendReviewUncertain === false) return false;
      // The exception is the explicit authoritative note itself: the row's own note destination, not by amount, and the same
      // destination payingSidePayment returns. A receipt-proved or otherwise inferred destination with no such note does not
      // clear an unreviewed debit.
      const destination = primitives.payingSidePayment(tx);
      return !(destination && typeof destination.cardId === 'string' && destination.cardId !== ''
        && destination.trust === 'calculated' && !destination.reason
        && tx.cardPaymentNoteDestination === destination.cardId && tx.cardPaymentNoteByAmount === false);
    });
    const known = new Set(identities.map(([id]) => id));
    const movementRole = tx => tx?.accountRole === 'revolving-credit' || tx?.accountRole === 'heloc';
    const duplicateCards = new Set();
    const aliasCards = new Set();
    const owners = new Map();
    const mark = (set, ids) => ids.forEach(id => { if (known.has(id)) set.add(id); });
    const remember = (map, key, aliases, pending, requireCrossCard) => {
      const prev = map.get(key);
      if (!prev) { map.set(key, { aliases: aliases.slice(), pending }); return; }
      const crossCard = aliases.some(id => !prev.aliases.includes(id)) || prev.aliases.some(id => !aliases.includes(id));
      if (!requireCrossCard || crossCard || prev.pending !== pending) {
        mark(duplicateCards, prev.aliases.concat(aliases));
        aliases.forEach(id => { if (!prev.aliases.includes(id)) prev.aliases.push(id); });
      }
    };
    // Date eligibility does not prove source independence. Register native
    // identities before amount/date slicing so a malformed, pre-window or
    // post-through counterpart still withholds the affected cards.
    for (const tx of rows) {
      if (!tx || !movementRole(tx)) continue;
      const aliases = [];
      if (tx.atlasAccountId != null && String(tx.atlasAccountId) !== '') aliases.push(String(tx.atlasAccountId));
      if (tx.account != null && String(tx.account) !== '' && String(tx.account) !== aliases[0])
        aliases.push(String(tx.account));
      if (aliases.length > 1) mark(aliasCards, aliases);
      if (tx.id != null && String(tx.id) !== '') remember(owners, 'id:' + String(tx.id), aliases, tx.pending === true, false);
      if (typeof tx.coverageRef === 'string' && tx.coverageRef.trim())
        remember(owners, 'ref:' + tx.coverageRef.trim(), aliases, tx.pending === true, true);
    }
    // Unknown identity can conceal a card movement; mapped rows remain useful.
    const unmapped = rows.some(tx => tx && (tx.accountRole === 'unmapped'
      || movementRole(tx) && (!known.has(tx.atlasAccountId || tx.account)
        || (tx.accountRole === 'heloc') !== ((tx.atlasAccountId || tx.account) === 'heloc'))));
    const balancePacket = balanceEvidence?.schema === 'atlas-card-period-balance-evidence/v1'
      && balanceEvidence.currency === 'CAD' && balanceEvidence.start === start
      && balanceEvidence.through === through && balanceEvidence.asOf === asOf ? balanceEvidence : null;
    const endpoint = (point, day, claim) => point && point.confirmed === true
      && point.currency === 'CAD' && cents(point.amount, true) !== null
      && point.date === day && date(point.date) && point.temporalClaim === claim
      && typeof point.evidenceRef === 'string' && point.evidenceRef.trim().length > 0;
    // The one money qualification for a card row is Forecast's (primitives.money, Forecast.cardMoneyCents): the card
    // publication and Forecast.pendingHoldReleases both read it, so a row the card would withhold never drops a hold.
    const safeMoney = primitives.money;
    const pointFact = point => point ? { amount: cents(point.amount, true) === null ? null : point.amount,
      date: date(point.date) ? point.date : null, temporalClaim: point.temporalClaim || null } : null;
    const cards = identities.map(([id, label]) => {
      const issues = [];
      const independent = peers?.has(id) === true && id !== 'heloc';
      const coverage = fullCoverage || independent;
      const issuerRows = windowKnown && role !== 'future'
        ? paymentAllocations?.issuerMinimumsFor?.(id, start, end) : undefined;
      const card = { id, label, status: role === 'future' ? 'not-observed' : 'unavailable',
        netChange: { amount: null, magnitude: null, direction: null, trust: 'unavailable', completeness: 'unavailable' },
        ...payer.figures(id, issuerRows),
        ...(unreviewedBillsDebit ? { payerUnreviewedBillsDebit: true } : {}),
        ...(id !== 'heloc' ? { postedMovement: { amount: null, magnitude: null, direction: null,
          trust: 'unavailable', completeness: 'unavailable', reasons: issues } } : {}),
        opening: null, closing: null, reportedBalance: null, posted: [], pending: [],
        postedCoverage: coverage ? 'complete-provider-response' : 'incomplete',
        pendingCoverage: role !== 'current' ? 'not-observed' : packetCurrent && ledgerValid && boundsValid && covered(packet.pendingCoverage) ? 'complete-provider-response' : 'unavailable',
        manualStatement: id === 'triangle' || id === 'mbna', reasons: issues,
        // The HELOC's own sync row, read the way the cards' is (below): 'proven', another published state ('absent',
        // 'failed'), or 'missing' when the packet carries no single row for it. Only the Credit row's paid figure reads it.
        ...(id === 'heloc' ? { syncState: (() => {
          const rowsFor = Array.isArray(packet?.syncEvidence) ? packet.syncEvidence.filter(row => row?.id === 'heloc') : [];
          return rowsFor.length === 1 && typeof rowsFor[0].syncEvidence === 'string' && rowsFor[0].syncEvidence ? rowsFor[0].syncEvidence : 'missing';
        })() } : {}) };
      const debt = (debts || []).find(row => row?.id === id);
      // Preserve the actual observation date; never retime a manual balance.
      const observations = Array.isArray(overlay?.overlays) ? overlay.overlays : [];
      const observed = observations.find(row => row?.locator === 'debts:' + id
        && row.field === 'balance' && cents(row.proposedValue, true) !== null
        && cents(row.proposedValue, true) === cents(debt?.balance, true)
        && date(row.evidenceDate) && row.evidenceDate <= asOf);
      if (role === 'current' && debt && cents(debt.balance, true) !== null) card.reportedBalance = {
        amount: debt.balance, date: date(observed?.evidenceDate) ? observed.evidenceDate
          : date(debt.evidenceDate) ? debt.evidenceDate : null,
        status: date(observed?.evidenceDate) || date(debt.evidenceDate) ? 'dated' : 'date-unavailable' };
      // Forecast's verdict on this snapshot's own published date rides with it:
      // 'stale', 'current', 'not-assessed', 'undated' or 'after-as-of' (never
      // decided here).
      const verdict = card.reportedBalance && typeof primitives.balanceFreshness === 'function'
        ? primitives.balanceFreshness(debt, card.reportedBalance.date) : null;
      if (verdict && BALANCE_VERDICTS.includes(verdict.status)) card.reportedBalance.freshness =
        verdict.status === 'stale' ? { status: 'stale', balanceAsOf: date(verdict.balanceAsOf) ? verdict.balanceAsOf : null,
          cycleStart: verdict.cycleStart || null } : { status: verdict.status };
      if (!windowKnown) { issues.push('selected-period-unavailable'); return card; }
      if (role === 'future') { issues.push('future-not-observed'); return card; }
      if (!packetCurrent) issues.push('observation-unavailable');
      if (!coverage) issues.push('posted-coverage-incomplete');
      if (unmapped) issues.push('unmapped-card-identity');
      if (duplicateCards.has(id)) issues.push('duplicate-identity');
      if (aliasCards.has(id)) issues.push('unmapped-card-identity');
      if ((!independent && (packet?.cardCoverageUnconfirmed || []).length) || (packet?.currencyUnconfirmed || []).length)
        issues.push('transaction-evidence-unconfirmed');
      const allocationPayers = new Map();
      repaymentEvidence.set(card, { debits: payer.postedDebits(id), allocationPayers, fullCoverage,
        paidCharges: issuerRows?.[0]?.paidCharges,
        laterMinimum: paymentAllocations?.hasLaterMinimum?.(id, start) === true });
      const seen = new Set();
      const postingIssues = [];
      let total = 0;
      const replacedPending = tx => tx && tx.pending === true && typeof primitives.replacedPending === 'function' && primitives.replacedPending(tx) === true;
      // The Stack's pending-inclusive Spent / Paid (stackCards) only: a flagged row whose partner, by Forecast's own pairing
      // (pendingPostedPartner, the rows it matched one for one), is on this card, on the other side, with the pending side
      // replaced, is that pair accounted for. Each such row's flag is counted here; the posted movement and the endpoint
      // reconciliation keep every flag as before. Anything else fails closed.
      const ownById = new Map(rows.filter(tx => tx && tx.id != null && (tx.atlasAccountId || tx.account) === id
        && tx.accountRole === 'revolving-credit').map(tx => [String(tx.id), tx]));
      const pairAccounted = tx => {
        if (id === 'heloc' || typeof primitives.pendingPostedPartner !== 'function') return false;
        const partnerId = primitives.pendingPostedPartner(tx);
        const partner = partnerId == null ? null : ownById.get(String(partnerId));
        // The partner must fall inside this period too ([start, through]); otherwise the pair is not accounted for here.
        // Forecast's pairing key includes the date, so a pair shares one date today; the guard keeps failing closed if
        // the key ever changes.
        if (!partner || !date(partner.date) || partner.date < start || !through || partner.date > through
          || (partner.pending === true) === (tx.pending === true) || partner.pendingPostedAmbiguous === true
          || partner.contradictoryEvidence === true || String(primitives.pendingPostedPartner(partner)) !== String(tx.id)) return false;
        return replacedPending(tx.pending === true ? tx : partner);
      };
      let pairRelief = 0;
      for (const tx of rows) {
        if (!tx || (tx.atlasAccountId || tx.account) !== id
          || tx.accountRole !== (id === 'heloc' ? 'heloc' : 'revolving-credit')) continue;
        if (!date(tx.date)) { issues.push('transaction-date-unqualified'); continue; }
        if (tx.date < start || tx.date > through) continue;
        // A pending hold and its release (Forecast's pendingHoldReleases, owner decision 2026-11-23): neither leg is a
        // charge or an unconfirmed credit on the card, so neither is listed or counted, and Spent is not withheld for it.
        if (tx.pending === true && typeof primitives.holdReleaseLeg === 'function' && primitives.holdReleaseLeg(tx) === true) continue;
        // A pending row Forecast's one pending/posted pairing calls replaced by its posted twin (the household budget's rule,
        // `replacedPending`) is that same charge: it is never counted, and its posted twin counts once (Dale, 2026-11-22: "when
        // the actual charge comes in, I don't want to have that doubled up"). Every flag still withholds the posted movement
        // and the endpoint reconciliation, exactly as before; a pair Forecast itself matched is relieved for the Stack's
        // Spent / Paid only (pairRelief, below).
        const replaced = replacedPending(tx);
        if (tx.pendingPostedAmbiguous === true || tx.pendingPostedDuplicate === true || tx.contradictoryEvidence === true) {
          issues.push('transaction-evidence-unconfirmed');
          if (tx.pendingPostedDuplicate === true && tx.pendingPostedAmbiguous !== true && tx.contradictoryEvidence !== true
            && pairAccounted(tx)) pairRelief += 1;
        }
        // #2458: the one qualified rewards credit with a bare group flag (no parent, no member rows) proves no
        // purchase, so it is read exactly as the same credit without the flag, never withheld as a group parent.
        const bareFlaggedRewards = tx.isGroup === true && tx.isLedgerGroup === true && tx.parentId == null
          && tx.groupDeclaresMembers !== true
          && tx.savingsPostingEvidence === 'posted' && [false].includes(tx.pending)
          && tx.tdRewardsRedemptionCredit === true && typeof primitives.tdRewardsRedemptionCredit === 'function'
          && primitives.tdRewardsRedemptionCredit(tx) === true
          && !(tx.id != null && (packet?.transactions || []).some(row => row && row !== tx && row.parentId != null && String(row.parentId) === String(tx.id)));
        if (tx.isGroup === true && !bareFlaggedRewards) {
          if (skipParent(tx, packet)) continue;
          issues.push('parent-coverage-unqualified');
          continue;
        }
        if (tx.pending !== false && tx.pending !== true
          || tx.savingsPostingEvidence !== (tx.pending ? 'pending' : 'posted'))
          postingIssues.push('posting-evidence-unqualified');
        const value = safeMoney(tx);
        const classification = classify(tx, plan, packet);
        // The spending classifier calls any signed credit a refund. That is
        // not proof of its transaction type: prefer explicit native identity,
        // and leave a standalone credit unconfirmed even with a refund hint.
        const hint = typeof tx.kindHint === 'string' ? tx.kindHint.trim().toLowerCase() : '';
        const positiveNonCharge = id !== 'heloc' && value > 0 && (tx.isIncome === true
          || ['transfer', 'internal-transfer', 'refund', 'income'].includes(hint)
          || ['transfer', 'refund', 'income'].includes(classification?.kind));
        // The issuer's own receipt (Grok Bot ruling, rule 17, 2026-11-17): a signed credit on a mapped TD card whose original bank
        // description is exactly "PAYMENT - THANK YOU", qualified once by the observer and Forecast (primitives.tdCardPaymentCredit,
        // never re-derived here). It is a card-side payment only when it is a posted, unambiguous row of this card: a pending,
        // replaced, duplicate, contradictory or unpostable one stays credit-unconfirmed and still withholds Spent, and a credit
        // without the flag is never inferred a payment from its sign, text or amount. This reads the card side only: Paid back
        // stays the paying side's (payerPaid), so the receipt is never a second count of the debit that funded it.
        const issuerReceipt = id !== 'heloc' && value != null && value < 0 && hint === ''
          && tx.pending === false && tx.savingsPostingEvidence === 'posted' && tx.tdCardPaymentCredit === true
          && typeof primitives.tdCardPaymentCredit === 'function' && primitives.tdCardPaymentCredit(tx) === true
          && !replaced && tx.pendingPostedAmbiguous !== true && tx.pendingPostedDuplicate !== true && tx.contradictoryEvidence !== true;
        // A TD rewards redemption (the same Grok Bot ruling, #1839): a known non-payment credit, qualified once by the observer
        // and Forecast (primitives.tdRewardsRedemptionCredit, never re-derived here). Card purchase coverage already keeps it out
        // of payments and refunds, so every purchase stays reserved. Here it stays in the posted balance movement and outside
        // Paid and Spent, so it neither withholds Spent nor shrinks the repayment target. Only a posted, unambiguous row of this
        // card qualifies; a pending, replaced, duplicate or contradictory one stays credit-unconfirmed and still withholds Spent.
        const rewardsRedemption = id !== 'heloc' && hint === '' && value != null && value < 0
          && tx.savingsPostingEvidence === 'posted' && tx.pending === false && tx.tdRewardsRedemptionCredit === true
          && typeof primitives.tdRewardsRedemptionCredit === 'function' && primitives.tdRewardsRedemptionCredit(tx) === true
          && !replaced && tx.pendingPostedAmbiguous !== true && tx.pendingPostedDuplicate !== true && tx.contradictoryEvidence !== true;
        // A refund the card purchase matching fully applied to its one proved original on this same card (#2447): a posted, unambiguous
        // row whose whole amount the reconciliation took (primitive-free, in-process via input.acceptedRefunds, never published) and whose
        // original sits in this window. It lowers Spent once and is never Paid; any other credit stays credit-unconfirmed.
        const accepted = id !== 'heloc' && value != null && value < 0
          && tx.savingsPostingEvidence === 'posted' && tx.pendingPostedAmbiguous !== true && tx.pendingPostedDuplicate !== true
          && tx.contradictoryEvidence !== true ? acceptedRefunds?.get(tx.coverageRef) : null;
        const matchedRefund = !!accepted && accepted.cents === -value && accepted.originalDate >= start && accepted.originalDate <= end;
        const kind = ['payment', 'card-payment', 'bill-payment'].includes(hint) || tx.cardPaymentIdentity === true || issuerReceipt ? 'payment'
          : rewardsRedemption ? 'rewards-redemption'
          : matchedRefund ? 'refund'
          : positiveNonCharge ? 'movement-unconfirmed'
          : id === 'heloc' && hint === 'interest' || classification?.kind === 'interest' ? 'interest'
          : value != null && value < 0 ? 'credit-unconfirmed'
          : ['spend', 'bill', 'savings-item'].includes(classification?.kind) ? 'charge' : 'movement-unconfirmed';
        // Stack can recognize a charge to repay without assigning it to a household budget row.
        const chargeCategoryUnconfirmed = id !== 'heloc' && kind === 'movement-unconfirmed' && value > 0
          && !positiveNonCharge && ['unclassified', 'unmapped', 'business', 'external'].includes(classification?.kind);
        const published = { id: tx.id == null ? null : String(tx.id), date: tx.date,
          // The ledger's payee, else its merchant (never the generic fallback where the ledger has a name).
          payee: typeof tx.displayedPayee === 'string' && tx.displayedPayee.trim() ? tx.displayedPayee
            : typeof tx.originalMerchant === 'string' && tx.originalMerchant.trim() ? tx.originalMerchant
            : id === 'heloc' ? 'Transaction' : 'Card transaction',
          // Display only: the item text of an "item:" note, shown instead of
          // the payee. Present only when there is one; `payee` is unchanged
          // and nothing here reads the field.
          ...(DisplayName && DisplayName.itemName(tx) ? { displayName: DisplayName.itemName(tx) } : {}),
          amount: value == null ? null : value / 100, magnitude: value == null ? null : Math.abs(value) / 100,
          direction: value == null ? null : value > 0 ? 'up' : value < 0 ? 'down' : 'flat',
          kind, pending: tx.pending === true, ...(replaced ? { replacedByPosted: true } : {}),
          // #1893 (Dale, #821 7287669800): a charge the exact savings tag attributes to its item's pot (#1804). The pot will
          // pay it, so no household-cash term deducts it; it is not "counted above", and it is no cash need on this card.
          ...(kind === 'charge' && classification?.tagged === true ? { potFunded: true } : {}),
          ...(chargeCategoryUnconfirmed ? { chargeCategoryUnconfirmed,
            otherChargeCounted: primitives.otherChargeCounted?.(tx) === true } : {}) };
        // A fee reversal lowers this card's net charges, not the separate
        // household purchases available to overlap its minimum.
        if (matchedRefund && tx.annualFeeReversalOf) annualFeeRefunds.add(published);
        const allocation = paymentAllocations?.get(tx.coverageRef);
        if (id !== 'heloc' && (allocation || kind === 'payment' || kind === 'credit-unconfirmed')) {
          // Diagnostic proof is local to these exact legs. Unknown legacy
          // opening or another card does not erase an observed allocation.
          // Pending/replacement/duplicate and incomplete-window evidence cannot
          // turn a recorded purpose into a confirmed posted match.
          const qualified = allocation?.status === 'reconciled' && !published.pending
            && packetCurrent && coverage && covered(packet.pendingCoverage)
            && published.id && value !== null && !duplicateCards.has(id) && !aliasCards.has(id)
            && !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate && !tx.contradictoryEvidence;
          if (qualified) allocationPayers.set(published, paymentAllocations.payerRefFor?.(tx.coverageRef));
          published.paymentAllocation = qualified ? allocation : {
            status: 'unreconciled', kind: allocation?.kind || kind,
            reason: allocation?.status === 'unreconciled' ? allocation.reason
              : kind === 'credit-unconfirmed' ? 'credit-type-or-purpose-unconfirmed' : 'payment-intent-or-evidence-unconfirmed',
            backfill: null, cardPayment: null, otherPurpose: null, purchases: [] };
        }
        if (!published.id) issues.push('transaction-identity-unqualified');
        else if (seen.has(published.id)) issues.push('duplicate-identity');
        else seen.add(published.id);
        if (published.pending) {
          if (role === 'current') card.pending.push(published);
          continue;
        }
        if (role === 'current' && kind === 'charge' && value > 0 && classification?.kind === 'spend'
            && classification.householdSpending === true && !classification.tagged && !classification.needsConfirmation
            && !tx.representedBill && tx.pending === false && tx.savingsPostingEvidence === 'posted'
            && !replaced && !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate && !tx.contradictoryEvidence)
          budgetedPurchases.add(published);
        card.posted.push(published);
        if (value == null) { issues.push('transaction-amount-unqualified'); continue; }
        total += value;
        if (!Number.isSafeInteger(total)) issues.push('movement-total-overflow');
      }
      card.posted.sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
      card.pending.sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)));
      // Owner 2026-11-13: the card face reports posted activity so far, not
      // closing minus opening. Keep endpoint reconciliation below independent.
      // Positive account sync evidence is required for this new claim: an
      // empty manual ledger or a balance date cannot establish a known zero.
      // Sync age remains informational under the 2026-11-10 owner rule; the
      // current observation, query coverage and explicit failures are gates.
      if (id !== 'heloc') {
        const gaps = issues.concat(postingIssues);
        // Revised A1 (2026-11-14): preserve known dated evidence at any age.
        // This producer supplies a BALANCE observation date, not a per-card
        // successful-sync instant or a transaction-through watermark. A MATCH
        // with no overlay row, or a canonical fallback date, cannot supply it,
        // except as below.
        const ownDates = observations.filter(row => row?.locator === 'debts:' + id && row.field === 'balance');
        // Refusal metadata has no value to bind its date to the shown balance.
        // It cannot substitute for this matching dated observation.
        // #1849 (LEAD 15 ruling): with no overlay row, the live plan's proven
        // exact posted-balance MATCH marker (balanceMatchProven) supplies the
        // date, bound to the shown balance. No other MATCH and no canonical
        // date qualify.
        const proven = debt?.balanceMatchProven;
        const provenDate = ownDates.length === 0 && proven && date(proven.date) && proven.date <= asOf
          && cents(proven.amount, true) !== null && cents(proven.amount, true) === cents(debt.balance, true)
          ? proven.date : null;
        const ownDate = overlay?.applied !== true ? null
          : ownDates.length === 1 && ownDates[0] === observed ? observed.evidenceDate : provenDate;
        if (!ownDate) gaps.push('account-date-evidence-unavailable');
        const query = packet?.transactionWindow;
        if (role !== 'current') gaps.push('current-period-not-observed');
        if (!covered(query) || query?.hasMore !== false || query?.truncated !== false
          || !date(query?.startDate) || !date(query?.endDate)
          || query.startDate !== packet?.coverageStart || query.endDate !== packet?.coverageThrough)
          gaps.push('declared-query-incomplete');
        if (!covered(packet?.pendingCoverage)) gaps.push('pending-coverage-incomplete');
        const sync = Array.isArray(packet?.syncEvidence) ? packet.syncEvidence.filter(row => row?.id === id) : [];
        if (sync.length !== 1 || sync[0].role !== 'revolving-credit' || sync[0].syncEvidence !== 'proven'
          || sync[0].reason || !(sync[0].fields?.last_fetch === true || sync[0].fields?.plaid_last_successful_update === true))
          gaps.push('account-transaction-evidence-unavailable');
        if (!Array.isArray(packet?.cardCoverageUnconfirmed) || !Array.isArray(packet?.currencyUnconfirmed))
          gaps.push('transaction-evidence-unconfirmed');
        if (rows.some(tx => !tx || typeof tx !== 'object' || Array.isArray(tx) || typeof tx.accountRole !== 'string'))
          gaps.push('transaction-evidence-unconfirmed');
        const refs = new Set();
        for (const tx of rows) {
          if (!tx || tx.atlasAccountId !== id && tx.account !== id) continue;
          if (tx.accountRole !== 'revolving-credit') gaps.push('unmapped-card-identity');
          if (!date(tx.date) || tx.date < start || tx.date > through || skipParent(tx, packet)) continue;
          if (typeof tx.coverageRef !== 'string' || !tx.coverageRef.trim() || refs.has(tx.coverageRef))
            gaps.push('transaction-identity-unqualified');
          refs.add(tx.coverageRef);
        }
        // The Stack's own gate: the posted movement's gaps less exactly the flags of pairs Forecast matched (each such flag
        // pushed one 'transaction-evidence-unconfirmed' above). Published only when a pair was relieved, so every other card
        // is unchanged; stackCards reads it in place of the posted movement's verdict.
        if (pairRelief > 0) {
          const stackGaps = gaps.slice();
          for (let n = 0; n < pairRelief; n++) {
            const at = stackGaps.indexOf('transaction-evidence-unconfirmed');
            if (at < 0) { stackGaps.push('transaction-evidence-unconfirmed'); break; }
            stackGaps.splice(at, 1);
          }
          card.stackPendingGaps = [...new Set(stackGaps)];
        }
        card.postedMovement = gaps.length ? { amount: null, magnitude: null, direction: null,
          trust: 'unavailable', completeness: 'unavailable', reasons: [...new Set(gaps)] }
          : { amount: total / 100, magnitude: Math.abs(total) / 100,
            direction: total > 0 ? 'up' : total < 0 ? 'down' : 'flat',
            observation: { kind: 'provider-balance', date: ownDate, showDate: ownDate < addDays(asOf, -1) },
            trust: 'calculated', completeness: 'complete', reasons: [] };
      }
      const pointRows = Array.isArray(balancePacket?.cards) ? balancePacket.cards.filter(row => row?.id === id) : [];
      const points = pointRows.length === 1 ? pointRows[0] : null;
      if (pointRows.length > 1) issues.push('endpoint-identity-conflict');
      card.opening = endpoint(points?.opening, start, 'before-period-posted-movements') ? pointFact(points.opening) : null;
      card.closing = endpoint(points?.closing, through, 'through-published-posted-coverage') ? pointFact(points.closing) : null;
      if (!points?.opening) issues.push('opening-unavailable');
      else if (!endpoint(points.opening, start, 'before-period-posted-movements')) issues.push('opening-unqualified');
      if (!points?.closing) issues.push('closing-unavailable');
      else if (!endpoint(points.closing, through, 'through-published-posted-coverage')) issues.push('closing-unqualified');
      if (points?.opening?.evidenceRef === points?.closing?.evidenceRef && points?.opening) issues.push('endpoint-identity-conflict');
      if (!issues.length) {
        const change = cents(points.closing.amount, true) - cents(points.opening.amount, true);
        if (!Number.isSafeInteger(change) || change !== total) issues.push('balance-ledger-discrepancy');
        else {
          card.status = 'ready';
          card.netChange = { amount: change / 100, magnitude: Math.abs(change) / 100,
            direction: change > 0 ? 'up' : change < 0 ? 'down' : 'flat', trust: 'calculated', completeness: 'complete' };
        }
      }
      if (role === 'current' && id !== 'heloc') {
        const carry = input.purchaseRepaymentCarry?.get(id);
        if (carry?.start === start) {
          const observedDate = card.postedMovement.observation?.date;
          const currentBalance = balanceOf(card, { role, asOf });
          const remainingCarry = carry.cents === null ? null : Math.max(0, carry.cents - (carry.settledCents || 0));
          const backed = currentBalance.asOf === observedDate && observedDate >= start
            && currentBalance.trust === FRESH_BALANCE_TRUST
            && remainingCarry !== null && remainingCarry <= Math.max(0, cents(currentBalance.amount));
          // A balance can veto a carry, never measure it or supply a payment.
          purchaseCarryByCard.set(card, backed ? carry : { ...carry, cents: null });
        }
      }
      card.reasons = [...new Set(issues)];
      return card;
    });
    return { schema: 'atlas-card-period-movements/v1', source: 'Forecast.cardPeriodMovements', currency: 'CAD',
      asOf: date(asOf) ? asOf : null, start: date(start) ? start : null, end: date(end) ? end : null,
      through: date(through) ? through : null, role, cards, unconfirmedPayments: payer.unconfirmedPayments,
      observationAsOf: date(packet?.observationAsOf) ? packet.observationAsOf : null,
      semantics: 'Posted liability movement, not spending-only totals, available cash, payment instructions or minimum settlement.' };
  }
  // Stack Wallet A6 (lead dispatch, 2026-11-19): per card, in one pay period,
  // how much was paid onto the card against how much was spent on it. A pure
  // reading of one publish() result: posted rows plus the pending rows not
  // replaced by a posted twin (Dale, 2026-11-22), the same kinds publish()
  // assigns, no amount or date heuristic. A figure that cannot be stated is
  // null with a reason, never 0. Each figure carries a trust word:
  // 'calculated', 'estimated' (an unreconciled payment, a charge with an
  // unconfirmed category, or a figure a pending row adds to), or 'unavailable'.
  const STACK_TRUST_ORDER = ['calculated', 'estimated', 'unavailable'];
  // An unrecognised trust word is the weakest there is ('unavailable'), never silently dropped from the comparison.
  const weakest = (...words) => STACK_TRUST_ORDER[Math.max(...words.map(w => (STACK_TRUST_ORDER.includes(w) ? STACK_TRUST_ORDER.indexOf(w) : STACK_TRUST_ORDER.length - 1)))];
  // A covered check counts as covered only on evidence Forecast stands behind: a published true whose trust is calculated or
  // estimated. 'unavailable' (or any other word) is not covered.
  const COVERED_TRUST = ['calculated', 'verified', 'estimated'];
  const coveredOn = line => line.minimumCovered.value === true && COVERED_TRUST.includes(line.minimumCovered.trust);
  // The published card summary leaves out the internal inputs (paidPosted, chargesCounted, creditBound, potFunded), so its shape
  // is unchanged.
  function stackCards(publication) {
    const cards = stackCardFigures(publication);
    return cards && cards.map(({ paidPosted, chargesCounted, creditBound, potFunded, ...card }) => card);
  }
  function stackCardFigures(publication) {
    const pub = publication && publication.source === 'Forecast.cardPeriodMovements'
      && publication.currency === 'CAD' && Array.isArray(publication.cards) ? publication : null;
    if (!pub) return null;
    const figure = (amount, trust, reasons) => amount == null
      ? { amount: null, trust: 'unavailable', reasons: [...new Set(reasons)] }
      : { amount, trust, reasons: [...new Set(reasons)] };
    return pub.cards.filter(card => card && card.id !== 'heloc').map(card => {
      // Pending rows count (Dale, 2026-11-22: "we know the actual charge is coming ... it can count towards the spend"), each
      // exactly as the same row would if posted, except one Forecast's pairing calls replaced by its posted twin: that is the
      // same charge, so it is not counted and the posted twin counts once ("I don't want to have that doubled up"). Like the
      // household budget's pairing, no row is dropped from view: a replaced pending row is still listed.
      const allPending = (Array.isArray(card.pending) ? card.pending : []).map(row => ({ ...row, pending: true }));
      const posted = (Array.isArray(card.posted) ? card.posted : []).map(row => ({ ...row, pending: false }));
      const rows = posted.concat(allPending.filter(row => row.replacedByPosted !== true));
      const transactionOf = row => ({ date: row.date, name: row.displayName || row.payee,
        amount: row.amount, kind: row.kind, payment: row.kind === 'payment', pending: row.pending });
      const byDate = (a, b) => a.date.localeCompare(b.date) || (a.pending === b.pending ? 0 : a.pending ? 1 : -1);
      const transactions = posted.concat(allPending).map(transactionOf).sort(byDate);
      const movement = card.postedMovement;
      // A card whose only withheld evidence is a pending/posted pair Forecast matched reads the Stack's own gate (publish).
      const gaps = Array.isArray(card.stackPendingGaps) ? card.stackPendingGaps
        : movement && movement.trust === 'calculated' && movement.completeness === 'complete'
        ? [] : (movement && Array.isArray(movement.reasons) && movement.reasons.length ? movement.reasons : ['posted-movement-unavailable']);
      let paidCents = 0, spentCents = 0, postedPaidCents = 0, chargeCents = 0, potFundedCents = 0;
      const paidReasons = [], spentReasons = [], postedPaidReasons = [];
      let paidTrust = 'calculated', spentTrust = 'calculated', postedPaidTrust = 'calculated';
      for (const row of rows) {
        const value = typeof row.amount === 'number' && Number.isFinite(row.amount) ? Math.round(row.amount * 100) : null;
        // A figure a pending row adds to is an estimate until the row posts: never calculated.
        if (row.pending && value != null) {
          if (row.kind === 'payment') { paidTrust = 'estimated'; paidReasons.push('includes-pending'); }
          else if (row.kind === 'charge' || row.kind === 'interest' || row.kind === 'refund') { spentTrust = 'estimated'; spentReasons.push('includes-pending'); }
        }
        if (value == null) {
          paidReasons.push('transaction-amount-unqualified'); spentReasons.push('transaction-amount-unqualified');
          // The posted-only paid reads posted rows only: a pending row's problem never withholds it.
          if (!row.pending) postedPaidReasons.push('transaction-amount-unqualified');
          continue;
        }
        if (row.kind === 'payment') {
          paidCents += -value;
          // A payment the card ledger has not reconciled (or carries no
          // allocation at all) is estimated; only a reconciled one is calculated.
          if (!row.paymentAllocation || row.paymentAllocation.status !== 'reconciled') {
            paidTrust = 'estimated'; paidReasons.push('card-payment-unconfirmed');
            if (!row.pending) { postedPaidTrust = 'estimated'; postedPaidReasons.push('card-payment-unconfirmed'); }
          }
          if (!row.pending) postedPaidCents += -value;
        } else if (row.chargeCategoryUnconfirmed) {
          spentCents += value;
          if (row.otherChargeCounted) chargeCents += value;
          spentTrust = 'estimated';
          spentReasons.push('charge-category-unconfirmed');
          if (row.pending) spentReasons.push('includes-pending');
        } else if (row.kind === 'charge' || row.kind === 'interest' || row.kind === 'refund') {
          spentCents += value;
          // Only a credit matched to a purchase in this period reaches
          // this branch. Reduce the counted cost as well as the target.
          if (row.kind === 'refund') chargeCents += value;
          // A charge is a household purchase, a card-paid bill or a savings item (the classifier's spend / bill / savings-item):
          // each is already deducted above the Credit line (the Household budget hold, the bills, the item term), except a
          // savings-tagged charge its item's pot pays (#1804, #1893): nothing above deducts it, so it is kept apart.
          if (row.kind === 'charge') { if (row.potFunded === true) potFundedCents += value; else chargeCents += value; }
        }
        // A posted rewards redemption (#1839) is neither paid back nor spending: it is in the balance movement only.
        else if (row.kind === 'rewards-redemption') continue;
        else if (row.kind === 'credit-unconfirmed') {
          paidReasons.push('card-credit-purpose-unconfirmed'); spentReasons.push('card-credit-purpose-unconfirmed');
          if (!row.pending) postedPaidReasons.push('card-credit-purpose-unconfirmed');
        } else spentReasons.push('card-movement-unconfirmed');
      }
      const blocked = reasons => gaps.length || reasons.some(r =>
        !['card-payment-unconfirmed', 'includes-pending', 'charge-category-unconfirmed'].includes(r));
      const paid = blocked(paidReasons) ? figure(null, null, gaps.concat(paidReasons))
        : figure(paidCents / 100, paidTrust, paidReasons);
      // Paid from posted payments only (lead ruling, ATLAS LEAD 12, 2026-11-22): a pending payment can fail or reverse, so
      // it counts in Paid (estimated) but never, by itself, makes a minimum covered or counts toward the minimums paid.
      // Internal to this module: stackCreditLines reads it; neither stackCards nor a Credit line publishes it.
      const paidPosted = blocked(postedPaidReasons) ? figure(null, null, gaps.concat(postedPaidReasons))
        : figure(postedPaidCents / 100, postedPaidTrust, postedPaidReasons);
      const spent = blocked(spentReasons) ? figure(null, null, gaps.concat(spentReasons))
        : figure(spentCents / 100, spentTrust, spentReasons);
      // The charges inside Spent that are already deducted above (desk ruling (E), #1573): read on the same rows as Spent,
      // so withheld exactly when Spent is. Internal to this module, like paidPosted: stackCreditLines reads it.
      chargeCents = Math.max(0, chargeCents);
      const chargesCounted = blocked(spentReasons) ? figure(null, null, gaps.concat(spentReasons))
        : figure(chargeCents / 100, spentTrust, spentReasons);
      // #1723: a card credit whose purpose is unconfirmed (a payment's receipt, or a refund) withholds Spent, but it can only
      // leave Spent where it is or lower it, and it is never a charge. When it is the only thing withholding Spent, the
      // known rows bound it: Spent is at most spentUpper, and the charges already counted above are exactly counted.
      // Internal to this module: stackCreditLines reads it for the Credit deduction only; Spent stays withheld. The charges the
      // item's pot pays (#1893) are no cash need, so they stay out of spentUpper as they stay out of the counted charges.
      const creditOnly = !gaps.length && spentReasons.includes('card-credit-purpose-unconfirmed')
        && spentReasons.every(r => ['card-credit-purpose-unconfirmed', 'includes-pending', 'charge-category-unconfirmed'].includes(r));
      const creditBound = spent.amount === null && creditOnly ? { spentUpper: (spentCents - potFundedCents) / 100, counted: chargeCents / 100 } : null;
      // The charges inside Spent that the item's pot will pay (#1804, #1893): no household-cash term deducts them and they
      // are no cash need on this card until a payment actually reaches it. Same rows and withholding as chargesCounted.
      // Internal to this module.
      const potFunded = blocked(spentReasons) ? figure(null, null, gaps.concat(spentReasons))
        : figure(potFundedCents / 100, spentTrust, spentReasons);
      const net = paid.amount == null || spent.amount == null
        ? figure(null, null, paid.reasons.concat(spent.reasons))
        : figure((paidCents - spentCents) / 100, weakest(paid.trust, spent.trust), paid.reasons.concat(spent.reasons));
      const state = net.amount == null ? null
        : !rows.length ? 'no-activity'
        : paidCents > spentCents ? 'ahead' : paidCents < spentCents ? 'behind' : 'even';
      const outgoing = row => row.chargeCategoryUnconfirmed === true || ['charge', 'interest', 'refund'].includes(row.kind);
      // D10 is a detail publication, not a new input to the period figures.
      // Use the same active rows as Spent. Card-side receipts, rewards and
      // unidentified credits are separate evidence, not paying-side activity.
      // A credit of unknown purpose can change net Spent, but cannot
      // invalidate separate purchases. Keep the same active rows, never
      // replaced holds, and retain the usual gap when no charge is known.
      const showCharges = spent.amount !== null || (creditOnly && posted.some(row => row.kind === 'charge'));
      const activity = card.payerActivity && {
        asOf: pub.through || null,
        charges: showCharges ? rows.filter(outgoing).map(transactionOf).sort(byDate) : null,
        payments: card.payerActivity.posted,
        pendingPayments: pub.role === 'current' ? card.payerActivity.pending : null,
        cardSide: rows.filter(row => !outgoing(row)).map(transactionOf).sort(byDate),
      };
      return { id: card.id, label: card.label, paid, paidPosted, chargesCounted, creditBound, potFunded, spent, net, state,
        ...(state == null ? { stateReasons: net.reasons } : {}), transactions, ...(activity ? { activity } : {}) };
    });
  }
  // Stack Wallet A6b (lead dispatch, 2026-11-19): the Credit lines, per card
  // and pay period, from the card's paid / spent (stackCards) and the card's
  // minimum. The minimum is derived, never recomputed: the card's row of the
  // period's published bills split (stackSummary.bills.cardMinimums, the rows
  // the waterfall's Credit line sums), so the card and the waterfall cannot
  // disagree. Owner rule: "simple, has more money been put on the card than
  // came off it"; no per-transaction matching.
  //   status   'upcoming' for a future period; else 'paid-back' when paid >=
  //            spent; else 'to-go', with toGo = spent - paid. Null with
  //            reasons when paid or spent is null.
  //   minimumCovered  true when posted paying-side cash has reached the minimum,
  //            false when it has not. A pending payment counts in Paid back and
  //            does not cover the minimum (OD-088). 'unknown' when either is null.
  // Each figure is { amount, trust, reasons }; trust is the weakest input.
  // HELOC is one of the credit lines: its minimum only, since the card ledger
  // publishes no paid / spent for it.
  //   balance  (Dale, 2026-11-20) the card's last balance snapshot: the
  //            publication's reportedBalance, current period only, with its
  //            date. It is a stock, never a paid / spent movement. It reads
  //            'estimated' when Forecast's verdict says it predates the card's
  //            statement cycle, when it has no date, or when a manual card's
  //            balance predates the as-of day, or when the card's cycle was
  //            never assessed and the balance predates the as-of day; else
  //            FRESH_BALANCE_TRUST ('calculated', lead ruling 2026-11-20: the
  //            word the Stack gives a fully evidenced movement from the same
  //            feed; never 'verified').
  //            Null with 'not-current-period' outside the current period.
  const LINE_LABELS = { heloc: 'HELOC' };
  const FRESH_BALANCE_TRUST = 'calculated';
  function balanceOf(card, publication) {
    if (publication.role !== 'current') return { amount: null, asOf: null, trust: 'unavailable', reasons: ['not-current-period'] };
    const reported = card && card.reportedBalance;
    const amount = reported && cents(reported.amount) !== null ? cents(reported.amount) / 100 : null;
    if (amount === null) return { amount: null, asOf: null, trust: 'unavailable', reasons: ['balance-unavailable'] };
    const asOf = typeof reported.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(reported.date) ? reported.date : null;
    const reasons = [];
    const assessment = reported.freshness && reported.freshness.status;
    const beforeAsOf = asOf && typeof publication.asOf === 'string' && asOf < publication.asOf;
    if (!asOf || assessment === 'undated') reasons.push('balance-date-unavailable');
    // Atlas, #1447: a snapshot dated after the as-of day is unproven, never current.
    else if (assessment === 'after-as-of') reasons.push('balance-date-after-as-of');
    // No Forecast verdict for this snapshot: it cannot earn current trust.
    else if (!BALANCE_VERDICTS.includes(assessment)) reasons.push('balance-assessment-unavailable');
    else {
      if (assessment === 'stale') reasons.push('balance-before-statement-cycle');
      if (card.manualStatement === true && beforeAsOf) reasons.push('manual-balance-before-as-of');
      // Lead ruling (2026-11-20): a card whose cycle was never assessed is
      // fresh only when its balance is dated on the as-of day.
      else if (assessment === 'not-assessed' && beforeAsOf) reasons.push('balance-cycle-unassessed-before-as-of');
    }
    return { amount, asOf, trust: reasons.length ? 'estimated' : FRESH_BALANCE_TRUST, reasons };
  }
  const cents = value => typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) : null;
  // The card sheet's one current-purchase remainder (owner, 2026-12-10; Dot, #2307 7589486562): this period's Spent minus the
  // current-purchase Paid back, from the same qualified period, at the weaker of the two inputs' trust. It is a sheet-only fact:
  // the broader stillToPayBack (against the whole repayment target) keeps its meaning and every other consumer. Withheld, never a
  // zero, when either input is unknown or unavailable, a figure is negative, or the repayment exceeds the spending (out of range).
  function currentPurchaseRemainder(spent, repaid) {
    const withheld = reasons => ({ amount: null, trust: 'unavailable',
      reasons: ['current-purchase-remainder-unavailable'].concat(reasons || []) });
    const qualified = figure => !!figure && ['calculated', 'estimated'].includes(figure.trust);
    const spentCents = cents(spent?.amount), repaidCents = cents(repaid?.amount);
    if (!qualified(spent) || !qualified(repaid) || spentCents === null || repaidCents === null) {
      return withheld([].concat(spent?.reasons || [], repaid?.reasons || []).filter((r, i, all) => all.indexOf(r) === i));
    }
    if (spentCents < 0 || repaidCents < 0 || repaidCents > spentCents) return withheld(['current-purchase-remainder-out-of-range']);
    return { amount: (spentCents - repaidCents) / 100, trust: weakest(spent.trust, repaid.trust),
      reasons: [].concat(spent.reasons || [], repaid.reasons || []).filter((r, i, all) => all.indexOf(r) === i) };
  }
  // Payment progress for this period is independent of the issuer's
  // allocation. The same posted dollars can satisfy the card minimum.
  // Cap each card separately so an extra payment never covers a peer.
  function currentPurchaseRepayment(card, publication, spent, held, anyUnconfirmedPayment = true) {
    const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
    const unavailable = { amount: null, trust: 'unavailable', reasons: ['current-purchase-allocation-unavailable'] };
    if (held || publication.role !== 'current' || !card || card.id === 'heloc'
      || !date(publication.start) || !date(publication.through) || cents(spent.amount) === null
      || cents(card.payerPaid?.amount) === null) return unavailable;
    const evidence = repaymentEvidence.get(card);
    if (!evidence) return unavailable;
    const posted = postedPaymentFigure(publication, card.payerPaid);
    // Never turn an explicit allocation elsewhere into a second claim.
    // With such a split, keep the exact receipt-by-receipt proof below.
    const assignedElsewhere = (card.posted || []).some(row => {
      const part = row.paymentAllocation;
      return part && (part.kind === 'reversal' || part.otherPurpose === 'prior-debt' || part.otherPurpose === 'other'
        || part.purchases?.some(item => item.date < publication.start || item.date > publication.through));
    });
    // Supplemental readings beside an incomplete window must retain
    // the exact two-sided proof below, even for a named debit.
    if (posted && evidence.fullCoverage && evidence.debits.length && evidence.debits.every(d => d.bills)
      && !assignedElsewhere && !evidence.laterMinimum
      && !minimumPayerFigures.has(card.payerPaid) && cents(spent.amount) >= 0) {
      const trust = weakest(spent.trust, posted.trust);
      if (trust !== 'unavailable') return {
        amount: Math.min(cents(posted.amount), cents(spent.amount)) / 100, trust, reasons: [],
      };
    }
    if (!evidence.debits.length) {
      // No paying-side debit at all. A known zero is only proved when the period's payer evidence is complete (a payer
      // total exists, so no coverage, destination or direction gap stands) and it says exactly "no confirmed payment":
      // no other reason, no in-flight payment, and no card-side receipt or unexplained credit that a payment could hide
      // behind, and no payment of any kind left without a card (silent or not: it could be this card's). Anything else
      // stays unavailable, as before. Dale, 2026-12-09: the stack measures spending not yet paid back.
      const sentOnlyReason = Array.isArray(card.payerPaid?.reasons) && card.payerPaid.reasons.length === 1
        && card.payerPaid.reasons[0] === 'no-confirmed-paying-side-payments';
      const paymentLike = row => row && (row.paymentAllocation || row.kind === 'payment' || row.kind === 'credit-unconfirmed');
      if (anyUnconfirmedPayment || card.payerIgnoredPaymentLike || card.payerUnreviewedBillsDebit || card.pendingCoverage !== 'complete-provider-response' || cents(card.payerPaid?.amount) !== 0 || !sentOnlyReason || card.payerPaidIncludingPending
        || (card.posted || []).some(paymentLike) || (card.pending || []).some(paymentLike)) return unavailable;
      // Never surer than the paying-side total it rests on (estimated here: it says only "no confirmed payment").
      const zeroTrust = weakest(spent.trust, card.payerPaid.trust);
      return zeroTrust === 'unavailable' ? unavailable : { amount: 0, trust: zeroTrust, reasons: [] };
    }
    const unmatched = new Map();
    for (const { ref, cents: amount } of evidence.debits) {
      if (typeof ref !== 'string' || !ref || unmatched.has(ref)) return unavailable;
      unmatched.set(ref, amount);
    }
    let sent = 0, againstPurchases = 0;
    for (const tx of card.posted || []) {
      const allocation = tx.paymentAllocation;
      if (!allocation) continue;
      const amount = cents(tx.amount);
      if (allocation.status !== 'reconciled' || !['payment', 'reversal'].includes(allocation.kind)
        || amount === null || (allocation.kind === 'payment' ? amount >= 0 : amount <= 0)
        || !Array.isArray(allocation.purchases)) return unavailable;
      const payerRef = evidence.allocationPayers.get(tx);
      if (unmatched.get(payerRef) !== -amount) return unavailable;
      unmatched.delete(payerRef);
      sent -= amount;
      for (const purchase of allocation.purchases) {
        const part = cents(purchase?.amount);
        if (!date(purchase?.date) || part === null || part <= 0) return unavailable;
        if (purchase.date < publication.start || purchase.date > publication.through) continue;
        againstPurchases += allocation.kind === 'reversal' ? -part : part;
      }
    }
    // Every accepted paying-side leg must be matched exactly once. An equal
    // amount on a receipt for a different debit cannot prove a zero.
    if (unmatched.size || !Number.isSafeInteger(sent) || sent !== cents(card.payerPaid.amount)
      || !Number.isSafeInteger(againstPurchases) || againstPurchases < 0 || againstPurchases > cents(spent.amount))
      return unavailable;
    // The aggregate ledger allocates purchases only. After every debit
    // and receipt matches, include proved interest in period progress.
    const charges = evidence.paidCharges;
    if (evidence.fullCoverage && charges?.purchased === againstPurchases
        // Pending rows can increase displayed spending. The payment
        // stays capped at posted charges and never covers those rows.
        && charges.total <= cents(spent.amount) && charges.paid === Math.min(sent, charges.total)) {
      againstPurchases = charges.paid;
    }
    const trust = weakest(spent.trust, card.payerPaid.trust);
    return trust === 'unavailable' ? unavailable : { amount: againstPurchases / 100, trust, reasons: [] };
  }
  // `utilisation` (optional): Forecast.utilisation's rows (used against limit, pending included), read for each card's
  // over-limit amount; never recomputed here.
  // `unconfirmedCardIds` (optional): the cards whose own activity is To confirm (cardPurchaseCoverage.unconfirmedCards, never blank).
  // Each loses only its own remainder (Still to pay back, covered flag, status), and its deduction counts none of its charges as
  // already counted above, so the target is deducted in full (the cautious side). Every other card and figure is unchanged.
  function collectStatementNote(statementNotes, p, occurrence) {
    if (occurrence?.confidence !== 'confirmed' || !(occurrence.amount > 0)) return;
    const key = p.id + '@' + p.scheduledDate;
    const group = statementNotes.get(key) || { amount: 0, minimum: Math.round(occurrence.amount * 100), legs: [] };
    group.legs.push(p);
    group.amount += Math.round(p.amount * 100);
    statementNotes.set(key, group);
  }
  function publishStatementNotes(statementNotes, keys, payments, receipts, asOf) {
    // Household evidence for one statement: no issuer-side posting is made.
    for (const [key, group] of statementNotes) {
      if (group.legs.length !== keys.get(key) || !Number.isSafeInteger(group.amount) || group.amount < group.minimum) continue;
      if (group.legs.some(p => p.evidence === 'household-minimum-cohort')
          && (group.legs.length < 2 || !group.legs.every(p => p.evidence === 'household-minimum-cohort'
            && p.amount === group.legs[0].amount && p.fundingAccountId === group.legs[0].fundingAccountId))) continue;
      const { id, scheduledDate } = group.legs[0];
      payments.push(...group.legs);
      receipts.push({ id, date: scheduledDate, effectiveAsOf: asOf });
    }
  }
  // Keep the already-qualified payment proof attached to the assigned rows
  // inside Forecast. The public Bills split remains debtId and amount only.
  const minimumBillRows = new WeakMap();
  function rememberMinimumBillRows(minimums, rows) {
    if (minimums.length) minimumBillRows.set(minimums, rows.filter(part => part?.part === 'cardMinimum'));
  }
  function earlyMinimumPayments(minimums, start, cycleOf, expectedMinimums, unresolvedArrears) {
    const result = new Map();
    const billRows = minimumBillRows.get(minimums) || [];
    const ownMinimums = new Map();
    currentMinimumCards.set(result, ownMinimums);
    for (const { debtId } of minimums) {
      const rows = billRows.filter(part => part.debtId === debtId);
      // A proof withdrawn for one occurrence of this card (Bills' paymentReversed) makes the card's combined minimum verdict unknown,
      // never zero and never the gross paying-side cash. A row already paid in full by independent proof is not reversed.
      if (rows.some(part => part.row?.paymentReversed === true && part.row.householdPaymentStatus !== 'paid')) {
        result.set(String(debtId), { amount: null, trust: 'unavailable', reasons: ['card-payment-reversed'], reversed: true });
        continue;
      }
      // Keep the prior obligation protected, whether shown separately
      // or possibly rolled into the issuer's new total. Only a single
      // current minimum can share this period's purchase plan.
      const current = rows.filter(p => p.row && !p.row.carriedRemainder && p.row.date >= start);
      if (current.length === 1 && Number.isSafeInteger(current[0].cents)) {
        const held = (unresolvedArrears || []).filter(m => m.debtId === debtId)
          .reduce((sum, m) => sum + (cents(m.maximumAdditional) ?? current[0].cents), 0);
        ownMinimums.set(String(debtId), Math.max(0, current[0].cents - held));
      }
      if (rows.length !== 1) continue;
      const { row } = rows[0];
      // These fields come from Forecast.minimumPaymentFor, not from a card
      // amount, pending row, or an inferred matching date.
      if (!['paid', 'partial'].includes(row.householdPaymentStatus)
          || typeof row.occurrenceKey !== 'string' || !(cents(row.cashPaid) > 0)
          || !Array.isArray(row.cashSentDates)) continue;
      const early = row.cashSentDates.filter(date => date < start);
      if (!early.length) continue;
      // Do not publish the same money as paying two minimums. If a minimum for this card is still scheduled in the payment's own
      // cycle on or after the payment day, this display path cannot safely distinguish its incumbent card-total credit. An
      // earlier minimum of that cycle (already due before the payment day) cannot be funded by this payment as an early payment,
      // and the allocation above names exactly one occurrence for it, so it does not block (#2301: the previous month's minimum
      // shares the pay period of an early payment for the next statement).
      if (early.some(date => {
        const cycle = cycleOf(date);
        return !cycle || expectedMinimums(date, cycle.end).has(debtId);
      })) continue;
      result.set(String(debtId), { amount: row.cashPaid, trust: 'calculated', reasons: [] });
    }
    return result;
  }
  const CARD_ACTIVITY_UNEXPECTED = 'card-activity-unexpected';
  function postedPaymentFigure(publication, sent) {
    return publication.role === 'current' && cents(sent?.amount) > 0
      && sent.trust === 'calculated' && sent.reasons?.length === 0
      ? { amount: sent.amount, trust: sent.trust, reasons: [] } : null;
  }
  function stackCreditLines(publication, bills, utilisation, beyondMinimumPaid, unconfirmedCardIds) {
    const unconfirmedCards = new Set((Array.isArray(unconfirmedCardIds) ? unconfirmedCardIds : []).map(String));
    const scoped = id => publication && publication.role === 'current' && unconfirmedCards.has(String(id));
    // Card-side posted payments remain an input to the independent over-limit authority.
    const cards = stackCardFigures(publication);
    if (!cards) return null;
    const future = publication.role === 'future';
    const unconfirmedPayments = Array.isArray(publication.unconfirmedPayments) ? publication.unconfirmedPayments : [];
    const hasUnassignedReversal = unconfirmedPayments.some(payment => payment.amount < 0);
    // Unassigned transfers affect the head and cards with a positive repayment target. Their amounts stay unallocated.
    const unassignedReasons = unconfirmedPayments.map(payment => payment.reason).filter(Boolean);
    const withUnassignedPayments = figure => {
      if (!unconfirmedPayments.length) return figure;
      const qualify = value => ({ ...value, trust: weakest(value.trust, 'estimated'),
        reasons: [...new Set(value.reasons.concat('card-payment-destination-unconfirmed', unassignedReasons))] });
      const result = qualify(figure);
      // Qualifying gross activity creates a new object. Preserve the
      // separate, allocation-aware minimum that belongs to that reading.
      if (minimumPayerFigures.has(figure)) minimumPayerFigures.set(result, qualify(minimumPayerFigures.get(figure)));
      return result;
    };
    const minimumIsDue = minimum => cents(minimum.amount) > 0;
    const split = bills && Array.isArray(bills.cardMinimums) ? bills : null;
    const splitTrust = split && typeof split.trust === 'string' && split.trust ? split.trust : 'unavailable';
    const noMinimumSplit = () => ({ amount: null, trust: 'unavailable', reasons: ['bills-split-unavailable'] });
    const minimumOf = id => {
      if (!split) return noMinimumSplit();
      const rows = split.cardMinimums.filter(row => row && String(row.debtId) === id);
      if (!rows.length) return { amount: null, trust: 'unavailable', reasons: ['no-minimum-due-in-period'] };
      const total = rows.reduce((sum, row) => sum === null || cents(row.amount) === null ? null : sum + cents(row.amount), 0);
      return total === null ? { amount: null, trust: 'unavailable', reasons: ['minimum-amount-unqualified'] }
        : { amount: total / 100, trust: split.displayOnly ? weakest(...rows.map(row => row.trust)) : splitTrust, reasons: [] };
    };
    const unavailable = reason => ({ amount: null, trust: 'unavailable', reasons: [reason] });
    const heloc = { id: 'heloc', label: LINE_LABELS.heloc,
      paid: unavailable('not-a-spend-card'), spent: unavailable('not-a-spend-card'),
      net: unavailable('not-a-spend-card'), state: null, stateReasons: ['not-a-spend-card'],
      transactions: [] };
    const published = id => publication.cards.find(row => row && row.id === id) || null;
    // The paid figure a Credit row and the Credit head both read (Dale, 2026-11-20: "0/ owed total if nothing has been paid yet",
    // "Just normal font"): one rule per line, so the head, which sums the due spend cards' paidToward, and the rows cannot
    // disagree. { amount, trust, reasons }:
    //   * a line with a qualified paying-side ledger (a spend card, or the HELOC paid from Bills): its period debits naming
    //     that line, with their own trust;
    //   * a card Forecast cannot see counts $0 (trust estimated in the data), by owner decision: a manual / no-ledger card in
    //     the current period, any line in an upcoming period (nothing is observed yet), and a HELOC whose account has no
    //     publication card; the one exception to the never-0 rule above;
    //   * missing history withholds it (null, unavailable, with reasons): a line whose paying-side ledger is withheld (a
    //     failed payer sync, incomplete coverage, an unidentified reversal).
    const countedZero = reasons => ({ amount: 0, trust: 'estimated', reasons: ['paid-unavailable-counted-as-zero'].concat(reasons) });
    const withheldPaid = reasons => ({ amount: null, trust: 'unavailable', reasons: ['paid-unavailable'].concat(reasons) });
    // Every line's Paid back is the paying side's (the cards since #1628; the HELOC since Dale's ruling, #821 7161929211: "It can
    // be counted when it leaves the bills account"). The HELOC's own "TFR-FR" receipt is never read for it, so it is neither
    // counted twice nor a reversal (Grok Bot, rule 17, Plan #6).
    const paidTowardOf = (card, pubCard) => {
      // A HELOC whose account has no publication card keeps its unobserved reading: $0 in an upcoming period, withheld in a past
      // one, an estimated $0 in the current one.
      if (card.id === 'heloc' && !pubCard) return future ? countedZero(['future-not-observed'])
        : publication.role !== 'current' ? withheldPaid(['not-current-period']) : countedZero(['heloc-not-observed']);
      const paid = pubCard?.payerPaidIncludingPending || pubCard?.payerPaid;
      if (['current', 'past'].includes(publication.role) && paid && typeof paid.amount === 'number' && Number.isSafeInteger(Math.round(paid.amount * 100))
        && paid.amount >= 0 && ['estimated', 'calculated'].includes(paid.trust) && Array.isArray(paid.reasons)) return paid;
      const reasons = future ? ['future-not-observed']
        : Array.isArray(paid?.reasons) && paid.reasons.length ? paid.reasons : ['paying-side-coverage-incomplete'];
      return future || (publication.role === 'current' && pubCard?.manualStatement === true && !reasons.includes('payment-direction-unresolved'))
        ? countedZero(reasons) : withheldPaid(reasons);
    };
    // The card's repayment target for the period (Dale, 2026-11-23, OD-028: "if I don't want to go over limit ... this needs to
    // be tacked on, or if there's a fee, that fee needs to be tacked on to what I need to repay onto that card"):
    //   target = max(statement minimum, the period's new charges, the amount that brings an over-limit card under its limit),
    // counted once (desk ruling on Neon 7113251603, Plan #6): the three come from one balance, never summed.
    // New charges are the card's published Spent (pending counted, a replaced pending once; fees and interest are charges).
    // The over-limit amount is Forecast.utilisation's overLimitBy for the card, a figure as of today, so it counts in the
    // current period only (overLimitOf). Where Spent is withheld the target is the larger of the minimum and the over-limit
    // amount, a lower bound tagged estimated with its reason; an unknown over-limit is the same. A withheld minimum withholds the target. Never a
    // confident wrong number. The HELOC keeps its own rule: its target is its minimum.
    const utilRows = Array.isArray(utilisation) ? utilisation : null;
    const overLimitOf = (id, card) => {
      if (publication.role !== 'current') return { cents: 0, trust: 'calculated', reasons: [] };
      if (!utilRows) return { cents: 0, trust: 'estimated', reasons: ['over-limit-unavailable'] };
      const rows = utilRows.filter(row => row && row.id === id);
      if (rows.length > 1) return { cents: 0, trust: 'estimated', reasons: ['over-limit-unavailable'] };
      if (!rows.length) return { cents: 0, trust: 'calculated', reasons: [] };
      const by = cents(rows[0].overLimitBy);
      if (by === null) return { cents: 0, trust: 'estimated', reasons: ['over-limit-unknown'] };
      // Posted alone is over the limit but the card's pending is unknown: the posted overage is only a lower bound.
      if (rows[0].pendingUnknown === true) return { cents: Math.max(0, by), trust: 'estimated', reasons: ['over-limit-unknown'] };
      const stale = rows[0].balanceTrust === 'estimated';
      const out = { cents: Math.max(0, by), trust: stale ? 'estimated' : 'calculated',
        reasons: stale ? ['over-limit-balance-estimated'] : [] };
      // This period's posted payments are already off the observed balance, so the observed amount over the limit can be
      // smaller than the amount the period's charges and payments are on (desk, Plan #6, on Neon 7113251603 item 2 and
      // review 7116017401). A payment counts back only where a qualified closing endpoint is tied to the exact provider
      // observation behind utilisation's posted balance; the live route carries no such link (no card balance evidence
      // reaches it), so no payment is ever added back. Where a payment this period could have hidden an overage (the card
      // is over its limit, or its used balance plus its posted payments would be, or its posted payments are unknown), the
      // observed amount stands as a lower bound, estimated with over-limit-payments-unproven. The test only lowers trust; it
      // never raises a figure.
      const paid = card && card.paidPosted;
      const paidCents = paid && paid.amount !== null && paid.amount !== undefined ? cents(paid.amount) : null;
      const used = cents(rows[0].used), limit = cents(rows[0].limit);
      const couldHide = paidCents === null ? true
        : paidCents > 0 && (by > 0 || used === null || limit === null || used + paidCents > limit);
      if (card && card.id !== 'heloc' && couldHide) { out.trust = 'estimated'; out.reasons.push('over-limit-payments-unproven'); }
      return out;
    };
    const targetOf = (card, minimum) => {
      const noneDue = minimum.amount === null && minimum.reasons.includes('no-minimum-due-in-period');
      // The HELOC: its minimum, or a published 0 when none is due this period (nothing to repay, never "withheld").
      if (card.id === 'heloc') return noneDue
        ? { amount: 0, trust: STACK_TRUST_ORDER.includes(splitTrust) ? splitTrust : 'estimated', reasons: [], newCharges: null, minimum: 0, overLimitBy: null }
        : { amount: minimum.amount, trust: minimum.trust, reasons: minimum.reasons.slice(), newCharges: null, minimum: minimum.amount, overLimitBy: null };
      if (minimum.amount === null && !noneDue) return { amount: null, trust: 'unavailable',
        reasons: ['minimum-unavailable'].concat(minimum.reasons), newCharges: null, minimum: null, overLimitBy: null };
      const minCents = noneDue ? 0 : cents(minimum.amount);
      const minTrust = noneDue ? (STACK_TRUST_ORDER.includes(splitTrust) ? splitTrust : 'estimated') : minimum.trust;
      const charges = cents(card.spent.amount);
      const over = overLimitOf(card.id, card);
      const reasons = over.reasons.slice();
      if (charges === null) reasons.push('new-charges-unavailable');
      else if (card.spent.reasons.includes('charge-category-unconfirmed')) reasons.push('charge-category-unconfirmed');
      // What must be repaid this period, counted once (Neon 7113251603 item 2; desk ruling, Plan #6): the minimum, the
      // period's new charges and the amount over the limit come from one balance, so the target is the largest of them,
      // never their sum. Repaying a charge that pushed the card over its limit is the same dollar as bringing it back
      // under; an over-limit amount older than this period's charges is the larger term and stands. The over-limit amount
      // is the observed one (overLimitOf): where a payment this period may have reduced it, the target is a lower bound,
      // estimated, never raised by a payment the balance is not proven to include.
      const amount = Math.max(minCents, charges === null ? 0 : charges, over.cents);
      return { amount: amount / 100,
        trust: weakest(minTrust, charges === null ? 'estimated' : card.spent.trust, over.trust),
        reasons: [...new Set(reasons)],
        newCharges: charges === null ? null : charges / 100, minimum: minCents / 100,
        overLimitBy: over.reasons.includes('over-limit-unknown') || over.reasons.includes('over-limit-unavailable') ? null : over.cents / 100 };
    };
    // The Credit deduction (desk ruling (E), #1573, Plan #6, as amended by OD-088): the repayment target, minus the
    // qualifying charges already counted above, each once, except an unpaid minimum. Per card:
    //   due = max(0, target − charges already counted above)
    //   deduction = due + the minimum those charges spilled onto and a posted payment has not yet cancelled
    //             − the part of the cash already paid beyond its minimum that covers due above the minimum
    // Charges already counted offset the target above the minimum first. Only the spill onto the minimum would drop
    // that minimum out of Surplus. OD-088: that spill stays reserved until a posted paying-side payment cancels it.
    // A pending payment is not in payerPaid, so it does not cancel, and the minimum stays not yet paid. A card with
    // nothing counted above is unchanged: its minimum was never spilled onto, and it stays the period outflow it is.
    // The charges already counted above are the card's charges inside Spent that the Household budget hold, the bills or
    // the item term already deduct, including unassigned purchases admitted to the Other spending hold. Cash paid beyond the minimum
    // (manualCardPaymentBeyondMinimum, its own named term) is deducted there in full; only the part of it that pays the
    // target above the minimum would be counted twice, so only that part is netted: a payment beyond the target stays the
    // cash it is. Floored at 0 (due): a refund never hands cash back through Credit. A withheld target withholds the deduction; withheld counted charges deduct none of them (the
    // target in full, the cautious side), estimated with their reason.
    // Posted paying-side cash only. A withheld or counted-as-zero figure cancels nothing (the minimum stays reserved).
    // OD-088: a figure that includes an in-flight debit does not cover the minimum. Use the posted
    // payer amount. When that posted amount is withheld only because the in-flight debit is what
    // shows the payer was observed, posted cash is 0, so the minimum stays not yet paid.
    const postedCoverage = (progressFigure, posted) => {
      const pendingIncluded = Array.isArray(progressFigure?.reasons) && progressFigure.reasons.includes('includes-pending');
      if (!pendingIncluded) return progressFigure;
      if (posted && typeof posted.amount === 'number' && Number.isFinite(posted.amount)) return posted;
      const postedReasons = Array.isArray(posted?.reasons) ? posted.reasons : [];
      const onlyUnobserved = postedReasons.every(reason => reason === 'paying-account-not-observed' || reason === 'no-confirmed-paying-side-payments');
      return onlyUnobserved
        ? { amount: 0, trust: 'estimated', reasons: ['no-confirmed-paying-side-payments'] }
        : { amount: null, trust: 'unavailable', reasons: postedReasons.length ? postedReasons : ['paying-account-not-observed'] };
    };
    const postedMinimumPaymentCents = id => {
      const paid = minimumPayerFigure(published(id)?.payerPaid);
      if (!paid || typeof paid.amount !== 'number' || !Number.isFinite(paid.amount)) return 0;
      if (Array.isArray(paid.reasons) && paid.reasons.includes('paid-unavailable-counted-as-zero')) return 0;
      const value = cents(paid.amount);
      return value != null && value > 0 ? value : 0;
    };
    // Retain the part of a minimum without a verified payment or an
    // overlapping budgeted purchase. Settlement remains independent.
    const unpaidMinimumSpill = (targetCents, countedCents, minimumCents, cardId, occurrenceMinimumPaid) => {
      const countedKnown = countedCents > 0 ? countedCents : 0;
      const above = Math.max(0, targetCents - minimumCents);
      const spill = Math.min(minimumCents, Math.max(0, countedKnown - above));
      // #2443: a statement whose issuer already reflects payments through a cutoff (the reconciler's per-occurrence
      // remainder, the same allocation Bills reads) is cancelled only by the part of the posted payer cash that the
      // issuer left uncovered, never by gross cash it has already counted. Without that proof the gross view is unchanged.
      const issuerLeft = cents(published(cardId)?.issuerPostedRemaining);
      const grossPaid = postedMinimumPaymentCents(cardId);
      const genericPaid = issuerLeft === null ? grossPaid : Math.min(grossPaid, Math.max(0, minimumCents - issuerLeft));
      // The occurrence payment may already include the generic debit. Count
      // the larger proved coverage, not the sum of the two views of it.
      const occurrenceCents = cents(occurrenceMinimumPaid?.amount) || 0;
      // #2496. A budgeted purchase on this card and its current
      // minimum share the same planned payment. Count that overlap once,
      // whether or not a payment has arrived. Keep other cards, arrears,
      // pending charges, and Savings-backed purchases out of this proof.
      const source = published(cardId);
      let planned = 0;
      const shareable = currentMinimumCards.get(split?.occurrencePaid)?.get(String(cardId));
      // A cutoff by itself doesn't change planned spending. But if
      // posted payer cash exceeds what the issuer applied here, keep
      // the issuer's independent remainder (#2443).
      const reflectedPayment = issuerLeft !== null && grossPaid > genericPaid;
      if (spill && !reflectedPayment && publication.role === 'current' && shareable > 0
          && !scoped(cardId) && !hasUnassignedReversal
          && source?.postedCoverage === 'complete-provider-response') {
        for (const row of source.posted) {
          if (budgetedPurchases.has(row) || (row.kind === 'refund' && !annualFeeRefunds.has(row))) planned += cents(row.amount);
        }
        planned = Math.max(0, Math.min(planned, spill, shareable));
      }
      const ordinaryKept = spill - Math.min(spill, Math.max(genericPaid, planned));
      const kept = spill - Math.min(spill, Math.max(genericPaid, occurrenceCents, planned));
      return { kept, trust: kept < ordinaryKept ? occurrenceMinimumPaid.trust : 'calculated' };
    };
    const beyondOf = id => {
      const v = beyondMinimumPaid instanceof Map ? beyondMinimumPaid.get(id) : null;
      return Number.isSafeInteger(v) && v > 0 ? v : 0;
    };
    const deductionOf = (card, target, occurrenceMinimumPaid) => {
      if (target.amount === null) return { amount: null, trust: 'unavailable', reasons: ['target-unavailable'].concat(target.reasons),
        target: null, alreadyCounted: null, beyondMinimumPaid: null };
      // #1723 (desk ruling (E) stands; LEAD 15, corrected ruling): a posted payment whose card-side receipt is an
      // unconfirmed credit withholds Spent, and the target falls to its lower bound (the minimum). Deducting that minimum
      // in full, as if none of the card's charges were counted above, lowered Balance After Deductions and the surplus by the
      // minimum with nothing else changed. Where that credit is the only gap, the card's known rows bound the deduction:
      // the target is at most max(lower bound, Spent without the credit), and the counted charges are known, so the largest
      // deduction any reading of the credit supports is that bound less the counted charges. Estimated, with its reason.
      // Atlas reads the rows; it matches nothing (rule 17).
      const bound = card.id !== 'heloc' && card.creditBound && target.reasons.includes('new-charges-unavailable')
        ? card.creditBound : null;
      if (bound) {
        const high = Math.max(cents(target.amount), cents(bound.spentUpper));
        // A card held To confirm counts none of its charges as already counted above (the cautious side), here as on the
        // unbounded path below: the credit's upper bound never lets the counted charges lower a held card's deduction.
        const heldCard = scoped(card.id);
        const countedKnown = heldCard ? 0 : cents(bound.counted);
        const beyondPaid = beyondOf(card.id);
        const dueBound = Math.max(0, high - countedKnown);
        const minCents = Number.isFinite(target.minimum) ? Math.round(target.minimum * 100) : 0;
        const nettedBound = Math.min(beyondPaid, Math.max(0, dueBound - minCents));
        const { kept: keptBound, trust: spillTrust } = unpaidMinimumSpill(high, countedKnown, minCents, card.id, occurrenceMinimumPaid);
        // Never surer than its inputs (ChatGPT Stand-in, #1845): the target's own trust (an unavailable minimum stays
        // unavailable) and at best estimated, since the credit's purpose is unconfirmed.
        return { amount: (dueBound - nettedBound + keptBound) / 100, trust: weakest(target.trust, 'estimated', spillTrust),
          reasons: [...new Set(['card-credit-purpose-unconfirmed'].concat(heldCard ? ['already-counted-unavailable'] : [], target.reasons))],
          target: high / 100, alreadyCounted: heldCard ? null : countedKnown / 100, beyondMinimumPaid: beyondPaid / 100,
          countedOffset: (Math.min(high, countedKnown) - keptBound) / 100, beyondNetted: nettedBound / 100 };
      }
      const counted = scoped(card.id) ? null : card.chargesCounted || null;
      const countedCents = card.id === 'heloc' ? 0 : counted && counted.amount !== null ? cents(counted.amount) : null;
      const beyond = beyondOf(card.id);
      const reasons = countedCents === null ? ['already-counted-unavailable'] : [];
      const minimumCents = Number.isFinite(target.minimum) ? Math.round(target.minimum * 100) : 0;
      // #1893 (Dale, #821 7287669800): "A savings tag on a purchase, with no payment yet moved to the card, does not reduce the
      // minimum." What the item's pot will pay (card.potFunded) is no cash need on this card, so the cash target is the largest
      // of the minimum, the charges the pot does not pay and the over-limit amount, and those pot-funded charges are not
      // "counted above" either (nothing above deducts them). The minimum therefore stays reserved until a payment has actually
      // reached the card. The published target is unchanged; potFundedOffset names the part of it the pot will pay.
      const potCents = card.id === 'heloc' || !card.potFunded || card.potFunded.amount === null ? 0 : (cents(card.potFunded.amount) || 0);
      let targetCents = cents(target.amount);
      if (potCents > 0 && target.newCharges !== null) {
        targetCents = Math.max(minimumCents, Math.max(0, cents(target.newCharges) - potCents), overLimitOf(card.id, card).cents);
      }
      const potOffset = Math.max(0, cents(target.amount) - targetCents);
      // A debit already reflected by the issuer can't cover its remaining
      // minimum. Unpaid interest can still overlap that minimum. Only the
      // deduction uses this floor, leaving the card target intact.
      const source = published(card.id);
      const paidCharges = repaymentEvidence.get(source)?.paidCharges;
      const issuerLeft = cents(source?.issuerPostedRemaining);
      // Pending purchases may enlarge the budget offset. They cannot
      // erase the posted interest already paid or reduce the minimum.
      const floor = issuerLeft > 0 && paidCharges?.paid > 0 && paidCharges.total <= cents(target.newCharges)
        && countedCents !== null && countedCents >= paidCharges.purchased
        && !potCents && !scoped(card.id) && !hasUnassignedReversal
        ? countedCents + (paidCharges.paid - paidCharges.purchased) + issuerLeft : 0;
      targetCents = Math.max(targetCents, floor);
      const due = Math.max(0, targetCents - (countedCents || 0));
      // Spending-card excess is measured after interest. Only a larger
      // over-limit requirement can still overlap that cash.
      const alreadyMet = split?.spendingExcess?.has(card.id)
        ? Math.max(minimumCents, cents(target.newCharges) || 0, floor) : null;
      const netted = Math.min(due, beyond, Math.max(0,
        alreadyMet === null ? due - minimumCents : targetCents - alreadyMet));
      const { kept, trust: spillTrust } = unpaidMinimumSpill(targetCents, countedCents || 0, minimumCents, card.id, occurrenceMinimumPaid);
      const amount = due - netted + kept;
      // The two parts of target − deduction, published so a reader can show them without subtracting totals (OD-033; desk,
      // Plan #6: no catch-all offset): countedOffset = min(target, alreadyCounted) less any unproved overlap those
      // charges cannot offset; beyondNetted = the part of the cash paid beyond the minimum netted here.
      // target − countedOffset − beyondNetted = amount, per line.
      const offset = Math.min(targetCents, countedCents || 0) - kept;
      return { amount: amount / 100,
        trust: weakest(target.trust, countedCents === null ? 'estimated' : card.id === 'heloc' ? target.trust : counted.trust,
          spillTrust),
        reasons, target: floor ? targetCents / 100 : target.amount, alreadyCounted: countedCents === null ? null : countedCents / 100,
        beyondMinimumPaid: beyond / 100, countedOffset: offset / 100, beyondNetted: netted / 100,
        ...(potOffset > 0 ? { potFundedOffset: potOffset / 100 } : {}) };
    };
    const lines = cards.concat([heloc]).map(card => {
      const minimum = minimumOf(card.id);
      // Display-only minima cannot authorize a repayment target or deduction.
      const baseTarget = targetOf(card, split?.displayOnly ? noMinimumSplit() : minimum);
      const carry = purchaseCarryByCard.get(published(card.id));
      let target = baseTarget;
      if (carry) {
        const minCents = cents(baseTarget.minimum) || 0;
        const ownMinimum = Math.max(0, minCents - carry.minimumOverlap);
        const newCharges = cents(baseTarget.newCharges);
        const currentTarget = cents(baseTarget.amount);
        const combined = carry.cents === null || currentTarget === null || newCharges === null ? null
          : carry.cents + Math.max(newCharges, ownMinimum);
        if (combined === null || !Number.isSafeInteger(combined)) {
          target = { ...baseTarget, amount: null, trust: 'unavailable',
            reasons: [...new Set(baseTarget.reasons.concat('previous-card-purchases-to-confirm'))] };
        } else {
          const amount = Math.max(currentTarget, combined) / 100;
          target = { ...baseTarget, amount, priorPurchaseRepayment: carry.cents / 100 };
        }
      }
      const balance = balanceOf(published(card.id), publication);
      const paid = card.paid, spent = card.spent;
      const known = paid.amount !== null && spent.amount !== null;
      const inputsTrust = weakest(paid.trust, spent.trust);
      let status = null, toGo;
      const reasons = [...new Set(paid.reasons.concat(spent.reasons))];
      if (future) { status = 'upcoming'; toGo = { amount: null, trust: 'unavailable', reasons: ['future-period'] }; }
      else if (!known) toGo = { amount: null, trust: 'unavailable', reasons };
      else {
        const gap = cents(spent.amount) - cents(paid.amount);
        status = gap > 0 ? 'to-go' : 'paid-back';
        toGo = { amount: gap > 0 ? gap / 100 : 0, trust: inputsTrust, reasons };
      }
      const payment = paidTowardOf(card, published(card.id));
      // An unknown target (cents null) is qualified like a positive one: only a known $0 target leaves the row unqualified.
      const targetOpen = cents(target.amount) === null || cents(target.amount) > 0;
      const paidToward = targetOpen ? withUnassignedPayments(payment) : payment;
      // Every line publishes the payer's posted debits.
      const paidBack = paidToward;
      const targetCents = target.amount === null ? null : cents(target.amount);
      // Named debits still show what was sent. An unidentified return leaves repayment progress unresolved.
      const progress = hasUnassignedReversal && targetOpen
        ? { amount: null, trust: 'unavailable', reasons: [...new Set(paidBack.reasons.concat('payment-direction-unresolved'))] }
        : paidBack;
      // Keep the ordinary paid-back display. Only a confirmed minimum payment on a posted receipt pair
      // retires the carry. An allocation to new purchases cannot retire more than the new part of the target.
      const newTargetCents = !carry || target.amount === null || carry.cents === null ? 0
        : Math.max(0, cents(target.amount) - carry.cents);
      const repaymentProgress = carry && !hasUnassignedReversal
        ? (carry.settledCents === null ? withheldPaid(['previous-card-purchases-to-confirm'])
          : { amount: (carry.settledCents + Math.min(Math.max(0, newTargetCents - Math.max(0, carry.settledCents - carry.cents)),
            carry.currentPurchaseSettledCents)) / 100, trust: 'calculated', reasons: [] })
        : progress;
      const towardCents = cents(repaymentProgress.amount);
      // A lower-bound target cannot establish full repayment. Withhold a remainder that
      // Stack would round to zero while the full target is unknown.
      const chargesUnavailable = target.reasons.includes('new-charges-unavailable');
      const overLimitReasons = target.reasons.filter(reason =>
        reason === 'over-limit-unknown' || reason === 'over-limit-payments-unproven');
      const overLimitUnknown = overLimitReasons.length > 0;
      const issuerRemaining = published(card.id)?.issuerMinimumRemaining;
      const issuerUnknown = issuerRemaining === null && towardCents > 0;
      // Gross cash sent still reduces the charge/over-limit target. It cannot
      // discharge a statement minimum a second time. Both requirements are on one card.
      const remainderCents = targetCents === null || towardCents === null || issuerUnknown ? null
        : Math.max(0, targetCents - towardCents, cents(issuerRemaining) || 0);
      // A $0 target published only because new charges are unknown (the Credit stack prints a dash for it) has no knowable
      // remainder: it is withheld, never a $0 tagged estimated. Dropdown and stack read this one figure.
      const unknownZeroTarget = chargesUnavailable && targetCents === 0;
      const remainderUnavailable = remainderCents === null || unknownZeroTarget || ((chargesUnavailable || overLimitUnknown) && remainderCents > 0 && remainderCents < 50);
      const coverageReasons = [...new Set((targetCents === null ? target.reasons : [])
        .concat(issuerUnknown ? ['issuer-minimum-coverage-unavailable'] : [], towardCents === null ? repaymentProgress.reasons : [], chargesUnavailable ? ['new-charges-unavailable'] : [], overLimitReasons))];
      // Disclose only the part of the proved carry that the existing
      // allocation has not retired. This never feeds either repayment total.
      if (!remainderUnavailable && !hasUnassignedReversal && !scoped(card.id)
          && Number.isSafeInteger(carry?.cents) && Number.isSafeInteger(carry?.settledCents)
          && carry.cents > carry.settledCents) {
        target = { ...target, priorPurchaseRemaining: (carry.cents - carry.settledCents) / 100 };
      }
      const stillToPayBack = remainderUnavailable
        ? { amount: null, trust: 'unavailable', reasons: coverageReasons }
        : { amount: remainderCents / 100, trust: weakest(target.trust, repaymentProgress.trust), reasons: [] };
      // A lower-bound target can show the target is not yet covered, never that it is.
      const targetCovered = remainderUnavailable || chargesUnavailable || (overLimitUnknown && !(towardCents < targetCents))
        ? { value: 'unknown', trust: 'unavailable', reasons: coverageReasons.slice() }
        : { value: targetCents > 0 && remainderCents === 0, trust: weakest(target.trust, repaymentProgress.trust), reasons: [] };
      // OD-056: a qualified pending Bills debit contributes to Paid back at estimated strength until it posts or
      // disappears. OD-088: that pending debit does not cover the minimum. The dropdown's check reads this flag.
      const paidForMinimum = progress;
      const postedMinimum = minimumPayerFigure(postedCoverage(paidForMinimum, published(card.id)?.payerPaid));
      const occurrencePaid = split?.occurrencePaid?.get(card.id);
      // The due occurrence may already have its own posted proof. Use that
      // allocation instead of the generic current-window total, never plus it.
      // It does not change cash, the repayment target, or prior saved views.
      // An upcoming due period reads the same proof when the occurrence's own posted payment (a confirmed statement, one
      // uniquely allocated payment inside its own cycle) came before the period started. A generic future-paid total stays
      // unobserved: only the occurrence proof is used, and a card held To confirm or with an unassigned reversal keeps out.
      // Only a payment that covers the whole minimum is read: a part payment keeps the published unknown (the owner's rule:
      // covered reads paid, otherwise unpaid).
      const upcomingProof = future && occurrencePaid && !unconfirmedCards.has(String(card.id)) && !hasUnassignedReversal
        && occurrencePaid.trust === 'calculated' && minimum.amount !== null && cents(occurrencePaid.amount) >= cents(minimum.amount);
      const coveragePaid = occurrencePaid?.reversed === true ? { amount: null, trust: 'unavailable', reasons: occurrencePaid.reasons.slice() }
        : upcomingProof ? { ...occurrencePaid }
        : publication.role === 'current' && occurrencePaid
        && !scoped(card.id) && !hasUnassignedReversal && postedMinimum.amount !== null
        && !postedMinimum.reasons.includes('paid-unavailable-counted-as-zero')
        ? { ...occurrencePaid, trust: weakest(postedMinimum.trust, occurrencePaid.trust) }
        : postedMinimum;
      const postedIssuerRemainder = cents(published(card.id)?.issuerPostedRemaining);
      const covered = issuerUnknown || coveragePaid.amount === null || minimum.amount === null
        || (Array.isArray(coveragePaid.reasons) && coveragePaid.reasons.includes('paid-unavailable-counted-as-zero')) ? 'unknown'
        : cents(coveragePaid.amount) >= cents(minimum.amount) && !((postedIssuerRemainder ?? cents(issuerRemaining)) > 0);
      // The paid figure the income tile's Credit dropdown prints against the planned repayment (D3c, owner,
      // 2026-12-03): the same posted paying-side evidence as the coverage check (coveragePaid), capped at the
      // minimum, and withheld on exactly the coverage check's unknown terms — a pending payment, an unpaired
      // receipt and an unobserved payer all leave it unpublished, never a $0 toward the minimum.
      const postedMinimumCap = postedIssuerRemainder === null ? cents(minimum.amount)
        : Math.max(0, cents(minimum.amount) - postedIssuerRemainder);
      const minimumPaid = covered === 'unknown'
        ? { amount: null, trust: 'unavailable', reasons: [...new Set(coveragePaid.reasons.concat(minimum.reasons,
            issuerUnknown ? ['issuer-minimum-coverage-unavailable'] : []))] }
        : { amount: Math.min(cents(coveragePaid.amount), postedMinimumCap) / 100,
            trust: weakest(coveragePaid.trust, minimum.trust), reasons: [] };
      // Only use the qualified posted proof for this occurrence, already
      // capped by its issuer remainder. This changes the spill, not when
      // cash was sent, the target, or the carry allocation.
      const baseDeduction = deductionOf(card, baseTarget, coveragePaid !== postedMinimum && occurrencePaid?.reversed !== true ? minimumPaid : null);
      // Carried purchases were already reserved in their earlier period.
      const deduction = carry && target.priorPurchaseRepayment != null
        ? { ...baseDeduction, target: target.amount, priorPurchaseOffset: (cents(target.amount) - cents(baseTarget.amount)) / 100 }
        : baseDeduction;
      const { paidPosted, chargesCounted, creditBound, potFunded, ...shown } = card;
      // A hand-entered-statement card has no transaction feed of its own (the publication's own flag, passed through unchanged):
      // its spending is never observed, so the Credit head leaves it out and its row shows the minimum, never a spent figure.
      // Keep the full posted payment even when progress stops at this
      // period's purchases. The transaction list shows the whole debit.
      const postedSent = !scoped(card.id) ? published(card.id)?.payerPaid : null;
      const postedPaymentSent = postedPaymentFigure(publication, postedSent);
      const currentRepayment = currentPurchaseRepayment(published(card.id), publication, spent,
        scoped(card.id) || hasUnassignedReversal || (!postedPaymentSent && unconfirmedPayments.some(row => row.silentDestination !== true)),
        unconfirmedPayments.length > 0);
      const line = { ...shown, ...(postedPaymentSent ? { postedPaymentSent } : {}), ...(published(card.id)?.manualStatement === true ? { noFeed: true } : {}), balance, minimum, target, deduction, paidToward, paidBack, stillToPayBack, targetCovered, status, ...(status === null ? { statusReasons: future ? [] : reasons } : {}), toGo,
        ...(minimum.amount > 0 && (card.id === 'heloc' || !spent?.amount || postedIssuerRemainder > 0)
          ? { minimumRemainder: currentPurchaseRemainder(minimum, minimumPaid) } : {}),
        // The row may show the full posted payment beside spending.
        // Never let its excess pay another card or reduce the purchase
        // remainder below zero. Keep unresolved receipts out of this pair.
        ...(publication.role === 'current' && !future && !hasUnassignedReversal
          && occurrencePaid?.reversed !== true && postedPaymentSent?.trust === 'calculated'
          && cents(spent.amount) > 0 && cents(currentRepayment.amount) === cents(spent.amount)
          && cents(postedPaymentSent.amount) > cents(spent.amount)
          && (beyondOf(card.id) > 0 || (minimumPaid.trust === 'calculated'
            && cents(minimumPaid.amount) === cents(postedPaymentSent.amount)))
          ? { paymentAboveSpending: postedPaymentSent } : {}),
        currentPurchaseRepayment: currentRepayment,
        ...(card.id !== 'heloc' ? { currentPurchaseRemainder: currentPurchaseRemainder(spent, currentRepayment) } : {}),
        minimumCovered: { value: covered,
          trust: covered === 'unknown' ? 'unavailable' : weakest(coveragePaid.trust, minimum.trust),
          reasons: covered === 'unknown' ? [...new Set(coveragePaid.reasons.concat(minimum.reasons,
            issuerUnknown ? ['issuer-minimum-coverage-unavailable'] : []))] : [] }, minimumPaid };
      if (!scoped(card.id)) {
        const posted = published(card.id)?.payerPaid;
        if (publication.role === 'current' && cents(posted?.amount) > 0
          && posted.trust === 'calculated' && posted.reasons?.length === 0) {
          provedSentByLine.set(line, { amount: posted.amount, trust: posted.trust, reasons: [] });
        }
        return line;
      }
      const toConfirm = { amount: null, trust: 'unavailable', reasons: [CARD_ACTIVITY_UNEXPECTED] };
      return { ...line, stillToPayBack: toConfirm, toGo: toConfirm, status: null, statusReasons: [CARD_ACTIVITY_UNEXPECTED],
        targetCovered: { value: 'unknown', trust: 'unavailable', reasons: [CARD_ACTIVITY_UNEXPECTED] } };
    });
    // Totals over the stated cards only (lead ruling, 2026-11-19): a partial
    // sum is incomplete, not an estimate, so its completeness is explicit and
    // its trust is the stated lines' own. HELOC is never in the totals and is
    // not listed as excluded: it is not a spend card.
    const spendLines = lines.filter(line => line.id !== 'heloc');
    const stated = spendLines.filter(line => line.paid.amount !== null && line.spent.amount !== null);
    const excluded = spendLines.filter(line => !stated.includes(line)).map(line => line.id);
    const totals = !stated.length
      ? { paid: null, spent: null, trust: 'unavailable', completeness: 'none', excluded,
        reasons: [...new Set(spendLines.flatMap(line => line.paid.reasons.concat(line.spent.reasons)))] }
      : { paid: stated.reduce((sum, line) => sum + cents(line.paid.amount), 0) / 100,
        spent: stated.reduce((sum, line) => sum + cents(line.spent.amount), 0) / 100,
        trust: weakest(...stated.flatMap(line => [line.paid.trust, line.spent.trust])),
        completeness: excluded.length ? 'partial' : 'complete', excluded,
        reasons: excluded.length ? ['some-cards-unavailable'] : [] };
    // The minimums due, over every listed credit line, the HELOC included: one membership for "Credit" (lead ruling,
    // ATLAS LEAD 12, 2026-11-22, on Dale's walk of the Stack page). Each line's minimum is its rows of the period's bills
    // split (stackSummary.bills.cardMinimums), the same rows the waterfall's Credit line sums (stackSurplus terms.credit),
    // so the Credit head's due and the waterfall's Credit are one figure. minimumsDue is the sum of those lines' published
    // minimum amounts, withheld (amount null) when any line's minimum is withheld for a reason other than
    // no-minimum-due-in-period, never a partial sum. The counts say how many lines have a minimum due and how many of those
    // are published covered (minimumCovered.value === true), so a bar of covered over due is full only when every due
    // minimum is covered (the HELOC's is published from the paying side, like a card's); they are null when the minimums
    // are withheld. Trust is the weakest input, as for the other totals.
    const minimumOff = line => line.minimum.amount === null && !line.minimum.reasons.includes('no-minimum-due-in-period');
    const withheldMins = lines.filter(minimumOff);
    // A published $0 minimum is nothing owed: it is not due, so it is out of the sum and both counts.
    const dueLines = lines.filter(line => minimumIsDue(line.minimum));
    if (withheldMins.length) {
      totals.minimumsDue = { amount: null, trust: 'unavailable',
        reasons: [...new Set(withheldMins.flatMap(line => line.minimum.reasons))] };
      totals.minimumsDueCount = null;
      totals.minimumsCoveredCount = null;
      totals.minimumsCoveredTrust = 'unavailable';
      totals.minimumsPaid = { amount: null, trust: 'unavailable', reasons: ['minimums-due-withheld'] };
    } else {
      totals.minimumsDue = { amount: dueLines.reduce((sum, line) => sum + cents(line.minimum.amount), 0) / 100,
        trust: dueLines.length ? weakest(...dueLines.map(line => line.minimum.trust)) : splitTrust, reasons: [] };
      // The paid side of the Credit head: the sum of each due line's paidToward, the HELOC's included (the figure its row
      // prints, one paying-side rule for every line),
      // uncapped (an overpaid card counts its full paid). A $0 when nothing was paid; withheld (null, unavailable, with its
      // reasons) when any due card's paidToward is withheld, never a partial sum. Trust is the weakest of the figures.
      const unseen = dueLines.filter(line => line.paidToward.amount === null);
      totals.minimumsPaid = unseen.length
        ? { amount: null, trust: 'unavailable', reasons: [...new Set(['paid-unavailable'].concat(unseen.flatMap(line => line.paidToward.reasons.filter(r => r !== 'paid-unavailable'))))] }
        : { amount: dueLines.reduce((sum, line) => sum + cents(line.paidToward.amount), 0) / 100,
          trust: dueLines.length ? weakest(...dueLines.map(line => line.paidToward.trust)) : splitTrust,
          reasons: [...new Set(dueLines.flatMap(line => line.paidToward.reasons))] };
      totals.minimumsDueCount = dueLines.length;
      totals.minimumsCoveredCount = dueLines.filter(coveredOn).length;
      // Future payments are unobserved by definition. Their placeholders inherit the scheduled minimum's trust.
      totals.minimumsCoveredTrust = dueLines.length
        ? weakest(...dueLines.flatMap(line => [line.minimum.trust,
          future && line.minimumCovered.value === 'unknown' ? line.minimum.trust : line.minimumCovered.trust]))
        : splitTrust;
    }
    totals.minimumsPaid = withUnassignedPayments(totals.minimumsPaid);
    // The capped paid total (minimumsPaidCapped) is assigned by creditHeadTotals below, over these same
    // lines, so the direct publication and the shown-lines recompute can never disagree.
    // The ledger cannot assign this credit back to a card. Withhold the head even when its due-card set is empty.
    if (hasUnassignedReversal) {
      totals.minimumsPaid = { amount: null, trust: 'unavailable',
        reasons: [...new Set(totals.minimumsPaid.reasons.concat('payment-direction-unresolved'))] };
      if (dueLines.length) {
        totals.minimumsCoveredCount = null;
        totals.minimumsCoveredTrust = 'unavailable';
      }
    }
    totals.balance = cardBalanceTotal(lines);
    // The Credit deduction over every listed line, the HELOC included (the same membership as the minimums due): withheld
    // (amount null) when any line's deduction is, never a partial sum.
    const offDeduction = lines.filter(line => line.deduction.amount === null);
    totals.deduction = offDeduction.length
      ? { amount: null, trust: 'unavailable', reasons: [...new Set(offDeduction.flatMap(line => line.deduction.reasons))] }
      : { amount: lines.reduce((sum, line) => sum + cents(line.deduction.amount), 0) / 100,
        trust: weakest(...lines.map(line => line.deduction.trust)),
        reasons: [...new Set(lines.flatMap(line => line.deduction.reasons))] };
    Object.assign(totals, creditHeadTotals(lines, unconfirmedPayments));
    const credit = { lines, totals, unconfirmedPayments };
    const display = independentProgress.get(publication);
    if (display) independentProgress.set(credit, display);
    return credit;
  }
  // Only a complete, comparable pair is admitted to the Credit display.
  // No payment status, deduction, target, spend permission or full total
  // can flow back from this supplemental reading into Forecast.
  function withIndependentProgress(credit) {
    const scoped = independentProgress.get(credit);
    if (!scoped) return credit;
    const { peers, display } = scoped, cards = stackCards(display);
    if (!cards || display.unconfirmedPayments.length) return credit;
    let changed = false;
    const lines = credit.lines.map(line => {
      if (!peers.has(line.id) || line.cardActivityHold || line.activityObservedAt
          || line.statusReasons?.includes(CARD_ACTIVITY_UNEXPECTED)) return line;
      const card = cards.find(row => row.id === line.id);
      if (cents(card?.spent?.amount) === null) return line;
      const evidence = display.cards.find(row => row.id === line.id);
      const repaid = currentPurchaseRepayment(evidence, display, card.spent, false, false);
      const remainder = currentPurchaseRemainder(card.spent, repaid);
      if (remainder.amount === null) return line;
      changed = true;
      const sent = postedPaymentFigure(display, evidence.payerPaid);
      return { ...line, spent: card.spent, currentPurchaseRepayment: repaid,
        currentPurchaseRemainder: remainder, activity: card.activity,
        ...(sent ? { postedPaymentSent: sent } : {}) };
    });
    if (!changed) return credit;
    const { currentSubtotal } = creditHeadTotals(lines, display.unconfirmedPayments, true);
    return { ...credit, lines, totals: { ...credit.totals, currentSubtotal } };
  }
  // The initial publication and a display updated with newer snapshots
  // must use the same membership, missing-card list and weakest trust.
  function cardBalanceTotal(lines) {
    const cards = lines.filter(line => line.id !== 'heloc');
    const known = cards.filter(line => cents(line.balance?.amount) !== null);
    const excluded = cards.filter(line => cents(line.balance?.amount) === null).map(line => line.id);
    return !known.length
      ? { amount: null, trust: 'unavailable', completeness: 'none', excluded,
        reasons: [...new Set(cards.flatMap(line => line.balance?.reasons || []))] }
      : { amount: known.reduce((sum, line) => sum + cents(line.balance.amount), 0) / 100,
        trust: weakest(...known.map(line => line.balance.trust)),
        completeness: excluded.length ? 'partial' : 'complete', excluded,
        reasons: excluded.length ? ['some-balances-unavailable'] : [] };
  }
  function hasOpenCreditTarget(line) {
    const target = cents(line.target.amount);
    if (target !== 0) return target === null || target > 0;
    // Only a known zero payment rules out a payment hiding the period overage.
    return line.target.reasons?.includes('over-limit-unknown') === true
      || (line.paidBack?.amount !== 0 && line.target.reasons?.includes('over-limit-payments-unproven') === true);
  }

  // The capped paid total of the planned repayments (D3c): the sum of each due line's minimumPaid, over the
  // same membership as minimumsDue (a published $0 minimum is not due). Withheld whole — never a partial
  // sum — when a line's minimum is withheld for a reason other than no-minimum-due-in-period, or when any
  // due line's capped figure is withheld. Unassigned payments weaken it as they weaken minimumsPaid, and an
  // unidentified return withholds it. Computed over the lines given, so the publication layer's head
  // recompute over the lines actually shown (a retained line standing in for a gap reading) keeps the
  // waterfall's Credit line the sum of its dropdown's rows.
  function minimumsPaidCappedTotal(lines, unconfirmedPayments) {
    const unconfirmed = Array.isArray(unconfirmedPayments) ? unconfirmedPayments : [];
    const minimumOff = lines.filter(line => !line.minimum || (line.minimum.amount === null
      && !(line.minimum.reasons || []).includes('no-minimum-due-in-period')));
    if (minimumOff.length) return { amount: null, trust: 'unavailable', reasons: ['minimums-due-withheld'] };
    const dueLines = lines.filter(line => cents(line.minimum?.amount) > 0);
    const unseen = dueLines.filter(line => line.minimumPaid?.amount == null);
    let total = unseen.length
      ? { amount: null, trust: 'unavailable', reasons: [...new Set(['minimum-paid-unavailable'].concat(unseen.flatMap(line => (line.minimumPaid?.reasons || []).filter(r => r !== 'minimum-paid-unavailable'))))] }
      : { amount: dueLines.reduce((sum, line) => sum + cents(line.minimumPaid.amount), 0) / 100,
        trust: dueLines.length ? weakest(...dueLines.map(line => line.minimumPaid.trust))
          : lines.length ? weakest(...lines.map(line => line.minimumPaid?.trust)) : 'unavailable',
        reasons: [...new Set(dueLines.flatMap(line => line.minimumPaid?.reasons || []))] };
    if (unconfirmed.length) total = { ...total, trust: weakest(total.trust, 'estimated'),
      reasons: [...new Set(total.reasons.concat('card-payment-destination-unconfirmed', unconfirmed.map(payment => payment.reason).filter(Boolean)))] };
    if (unconfirmed.some(payment => payment.amount < 0)) total = { amount: null, trust: 'unavailable',
      reasons: [...new Set(total.reasons.concat('payment-direction-unresolved'))] };
    return total;
  }

  function creditHeadTotals(lines, unconfirmedPayments, partialOnly = false) {
    const out = {};
    // Header paid-back and target cover the exact same set of cards (open targets, matching the Stack's Credit deduction).
    // A quiet zero-target row with no open target does not enter either total.
    const coverageLines = lines.filter(hasOpenCreditTarget);
    const unseenPaid = coverageLines.filter(line => line.paidBack.amount === null);
    // An unidentified return withholds the paid side even with nothing to pay back, as it withholds minimumsPaid.
    const reversalHeld = (unconfirmedPayments || []).some(payment => payment.amount < 0);
    out.paidBack = unseenPaid.length || reversalHeld
      ? { amount: null, trust: 'unavailable',
        reasons: [...new Set(unseenPaid.flatMap(line => line.paidBack.reasons).concat(reversalHeld ? ['payment-direction-unresolved'] : []))] }
      : { amount: coverageLines.reduce((sum, line) => sum + cents(line.paidBack.amount), 0) / 100,
        trust: coverageLines.length ? weakest(...coverageLines.map(line => line.paidBack.trust)) : weakest(...lines.map(line => line.target.trust)),
        reasons: [...new Set(coverageLines.flatMap(line => line.paidBack.reasons))] };
    const unseenTarget = coverageLines.filter(line => line.target.amount === null);
    out.target = unseenTarget.length
      ? { amount: null, trust: 'unavailable', reasons: [...new Set(unseenTarget.flatMap(line => line.target.reasons))] }
      : { amount: coverageLines.reduce((sum, line) => sum + cents(line.target.amount), 0) / 100,
        trust: coverageLines.length ? weakest(...coverageLines.map(line => line.target.trust)) : weakest(...lines.map(line => line.target.trust)), reasons: [] };
    const coverUnknown = !coverageLines.length || coverageLines.some(line => line.targetCovered.value === 'unknown');
    out.targetCovered = coverUnknown
      ? { value: coverageLines.length ? 'unknown' : false, trust: coverageLines.length ? 'unavailable' : weakest(...lines.map(line => line.target.trust)),
        reasons: coverageLines.length ? [...new Set(coverageLines.flatMap(line => line.targetCovered.reasons))] : [] }
      : { value: coverageLines.every(line => line.targetCovered.value === true),
        trust: weakest(...coverageLines.map(line => line.targetCovered.trust)), reasons: [] };
    out.minimumsPaidCapped = minimumsPaidCappedTotal(lines, unconfirmedPayments);
    // The Credit stack's own question (Dale, 2026-12-08, OD-028): what the cards were charged this period and how much of
    // it is proved repaid. Both sums run over exactly the listed cards (the HELOC has its own ledger) and are withheld
    // whole when any listed card lacks either figure: never a false zero, never a total of incomplete cards.
    // Owner (Dale, 2026-12-10, #821 7573481997): the head sums the cards whose period spending is observed, the same roster on
    // both sides. A card with no transaction feed (whose spending Forecast does not publish) never withholds it; a fed card that is held
    // or missing a figure still does.
    const listedCards = lines.filter(line => line.id !== 'heloc' && !(line.noFeed === true && cents(line.spent?.amount) === null));
    // The combined line's own rule (owner, Dale, 2026-12-10, #821 7573481997; Dot's FINISH #2307 7578389330): a current, fed, non-held card
    // whose own spending is INDEPENDENTLY proved zero (calculated or verified, no reasons: never retained, estimated, missing or held)
    // has nothing this period that a payment could have repaid, so its contribution to the repayment of this period's purchases is 0,
    // at most estimated. Only the head reads this: the card's own paid-back figure, row, sheet and every other consumer stay as published
    // (unavailable). An unidentified reversal, a named card hold, a figure that is not the plain allocation gap, and every card that
    // spent anything or has an incomplete pair still withhold the head, and an empty roster is still unpublished.
    const provedZeroSpend = line => cents(line.spent?.amount) === 0 && ['calculated', 'verified'].includes(line.spent.trust)
      && !(line.spent.reasons || []).length && line.cardActivityHold !== true && !reversalHeld
      && cents(line.currentPurchaseRepayment?.amount) === null
      && (line.currentPurchaseRepayment?.reasons || []).every(reason => reason === 'current-purchase-allocation-unavailable');
    const repaidOf = line => cents(line.currentPurchaseRepayment?.amount) !== null
      ? { amount: line.currentPurchaseRepayment.amount, trust: line.currentPurchaseRepayment.trust }
      : provedZeroSpend(line) ? { amount: 0, trust: weakest(line.spent.trust, 'estimated') } : null;
    const missing = listedCards.filter(line => cents(line.spent?.amount) === null || repaidOf(line) === null);
    const sumOf = (key, read) => missing.length || !listedCards.length
      ? { amount: null, trust: 'unavailable', reasons: [...new Set(missing.flatMap(line => (line.spent?.reasons || []).concat(line.currentPurchaseRepayment?.reasons || [])))] }
      : { amount: listedCards.reduce((sum, line) => sum + cents(read(line).amount), 0) / 100,
        trust: weakest(...listedCards.map(line => read(line).trust)), reasons: [] };
    out.currentSpent = sumOf('spent', line => line.spent);
    out.currentRepaid = sumOf('currentPurchaseRepayment', repaidOf);
    // A partial result's display-only subtotal (owner, Dale, 2026-12-11, #821 7636553906; Dot's FINISH #2307 7636657465): when the head
    // above is withheld because some listed cards lack a figure, the cards that DO have a fresh, complete repaid/spent pair are summed
    // over one roster, both sides, and published beside their ids so the page can say which cards it covers. A held card, a retained
    // (last-known) line, a card missing either figure, an unidentified reversal and an empty roster never enter it: the field is then null.
    // It never replaces currentSpent/currentRepaid, and nothing but the Credit head's own display reads it.
    const subtotalCards = listedCards.filter(line => !missing.includes(line) && line.cardActivityHold !== true && !line.activityObservedAt);
    out.currentSubtotal = (missing.length || partialOnly) && subtotalCards.length && !reversalHeld
      ? { ids: subtotalCards.map(line => line.id),
        spent: { amount: subtotalCards.reduce((sum, line) => sum + cents(line.spent.amount), 0) / 100, trust: weakest(...subtotalCards.map(line => line.spent.trust)) },
        repaid: { amount: subtotalCards.reduce((sum, line) => sum + cents(repaidOf(line).amount), 0) / 100, trust: weakest(...subtotalCards.map(line => repaidOf(line).trust)) } }
      : null;
    return out;
  }
  // A card whose own activity is To confirm (cardPurchaseCoverage.unconfirmedCards) stays held in every period. There is no
  // release here: a hold clears only through the existing rules (an interest marker or category, or the existing posted evidence).
  const heldCardIds = unconfirmedCards => (Array.isArray(unconfirmedCards) ? unconfirmedCards : []).filter(card => card).map(card => card.cardId);
  return { currentPurchaseRemainder, collectStatementNote, publishStatementNotes, publish, stackCards, stackCreditLines, rememberMinimumBillRows, earlyMinimumPayments, creditHeadTotals, cardBalanceTotal, withIndependentProgress, hasOpenCreditTarget, heldCardIds, confirmedPaymentSent, minimumPayerFigure, closedPayer };
});
