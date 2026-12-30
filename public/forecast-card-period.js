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
  // The Credit aggregates keep the payer walk's accounting figure when the row has no proved zero.
  const creditAccountingPayments = new WeakMap();
  const creditAccountingPayment = figure => creditAccountingPayments.get(figure) || figure;
  // Private planning evidence only. Never a payment or a cash movement.
  const budgetedPurchases = new WeakSet();
  // CORE1-r4 R41: a current-period card row -> the household budget row it is held on and its signed cents there (internal, never published).
  const householdRowOf = new WeakMap();
  const annualFeeRefunds = new WeakSet();
  // Display only: a card credit the ledger files as a payment, and a card fee by the ledger's fee category.
  const filedPayments = new WeakSet(), cardFees = new WeakSet();
  const postedReturns = new WeakSet();
  // Conflicting category evidence can veto gross payment claims, but
  // does not prove that a purchase can be removed from the budget.
  const possibleReturns = new WeakSet();
  // The card's own receipt of a payment an issuer return cancelled: listed as a movement, never paid back and never spending.
  const cancelledReceipts = new WeakSet();
  // Per earlyMinimumPayments result, by card: what Bills still shows due on the one occurrence whose payment was reversed.
  const reopenedRemainders = new WeakMap();
  // LANE-A2 (3.3(2), 3.8): a pending card row whose posted look-alike twin no link ties to it (primitives.lookalikeTwin).
  // Both count as spending; only the amount common to every resolution of the pair offsets the card minimum. Internal.
  const lookalikeTwins = new WeakSet();
  // A return can affect this period's repayments only if a debit or
  // issuer receipt could precede it. A later retry is never its source.
  function paymentAtRisk(card) {
    const rows = card?.posted;
    return Array.isArray(rows) && rows.some(r => possibleReturns.has(r) && (
      rows.some(p => p.kind === 'payment' && p.date <= r.date)
      || repaymentEvidence.get(card)?.debits.some(d => d.date <= r.date)));
  }
  const currentMinimumCards = new WeakMap();
  // CORE1-r4 R31 (CC1): per earlyMinimumPayments result, the cards whose minimum occurrence was SETTLED before the period opened.
  const settledBeforeCards = new WeakMap();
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
    // #2573: a note "(by amount)" only guesses the card. Where the bank's own words name another card the two stay in conflict, until a
    // posted receipt on the card the bank names, which no other payment can claim, beats the guess. A note without "(by amount)" never is.
    const guesses = out.filter(({ tx, value, destination }) => value > 0 && destination.reason === 'card-payment-destination-conflict'
      && tx.cardPaymentNoteByAmount === true && !tx.payeeNamesTwoCards && tx.accountRole === 'household-cash'
      && (tx.atlasAccountId || tx.account || tx.accountId) === primitives.billsAccountId && byCard.has(primitives.namedDestination?.(tx)));
    // A debit whose own row names a line may only be confirmed to that line; two names that disagree infer nothing.
    const named = new Map([...noteless, ...guesses].map(d => [d, typeof primitives.namedDestination === 'function' ? primitives.namedDestination(d.tx) : null]));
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
    const nearby = new Map([...assigned, ...noteless, ...guesses].map(d => [d, landings.filter(l => near(d, l))]));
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
      debit.inferred = { cardId: landing.cardId, receipt: landing.tx.coverageRef, ...(suggested ? { reason: 'card-payment-by-amount' } : {}) };
    }
    for (const debit of guesses) {
      const [landing, ...more] = candidatesFor(debit);
      if (!landing || more.length || landing.duplicate || landing.pending || landing.tx.savingsPostingEvidence !== 'posted' || outsideClaim(landing)
        || [...unresolved, ...guesses].some(other => other !== debit && candidatesFor(other).includes(landing))) continue;
      debit.inferred = { cardId: landing.cardId, receipt: landing.tx.coverageRef };
    }
    return out.map(entry => ({ tx: entry.tx, value: entry.value, destination: entry.inferred, reason: entry.destination.reason }));
  }
  const repaymentEvidence = new WeakMap();
  // The debits behind what Credit shows as paid to a card, by their own reference: of each listed payment, and of the line of credit's sum.
  // In-process only (countedCards); a copy without them names no card.
  const shownDebits = new WeakMap();
  // The card activity and gross payer figure retain the real debit and date.
  // Bills and Credit alone share this narrower view for minimum coverage.
  const minimumPayerFigures = new WeakMap();
  const minimumPayerFigure = posted => minimumPayerFigures.get(posted) || posted;
  // CORE1-r2 fix 3 (tech lead: Amendment 3.1-1 over #2384). A doubtful paying-side debit (one that may be a repayment but
  // is not attributed) is a doubt about that debit only. The cards its own evidence names (its card note, its payee or
  // minimum-category line, or the debt of the Bills obligation it is the near-due candidate of) are singled out: only their
  // paid-back side may stay a dash. With no such evidence it counts toward no card (CORE1-r3 rulings (i) and (ii): pending
  // or posted alike).
  function doubtCards(tx, primitives, plan, known) {
    const ids = new Set();
    for (const v of [tx.cardPaymentNoteDestination, primitives.cardPaymentNoteCard?.(tx), tx.cardPaymentDestination, tx.minimumCategoryDebt]) {
      if (typeof v === 'string' && v) ids.add(v);
    }
    const near = tx.nearDueBillCandidate && tx.nearDueBillCandidate.id;
    if (near && Array.isArray(plan?.obligations)) {
      for (const ob of plan.obligations) if (ob && ob.id === near && typeof ob.debtId === 'string' && ob.debtId) ids.add(ob.debtId);
    }
    return [...ids].filter(id => known(id));
  }
  // CORE1-r3 ruling (i) (tech lead; 3.1-1, 3.1-3): an unassigned payment is a doubt about the cards its own evidence singles
  // out (doubtCards), never about every card. Each unconfirmed entry keeps those cards here, in-process; an entry with no
  // record (a copy) keeps the old every-card doubt.
  const unconfirmedDoubt = new WeakMap();
  // The ledger row behind an unassigned payment, for Forecast's own single-count check only. Kept here, in-process: it is an
  // internal identifier, so it is never on the published row the browser receives (ruling of 2026-12-21).
  const payerCoverage = new WeakMap();
  const payerCoverageRefOf = payment => payerCoverage.get(payment) ?? null;
  // P3 (Amendment 3.3 item 4; TL D161): does an unassigned payment's own evidence (note, bank text, category) name one card of these lines,
  // and no other name? A near-due bill is a guess by amount and date, so it names nothing here.
  const ownNames = new WeakMap();
  const namesOneCard = (payment, lines) => { const names = ownNames.get(payment);
    return names?.length === 1 && lines.some(line => line?.id === names[0] && Number.isFinite(line.balance?.amount)); };
  const doubtsCard = (payment, id) => { const ids = unconfirmedDoubt.get(payment); return !ids || ids.includes(id); };
  // The paying account owns this figure. Card postings, allocations and balances cannot establish who sent a payment.
  // `returned` (the card ledger's, in-process): the payments an issuer return cancelled. The debit and its receipt are out of
  // every figure here, once; the debit stays in the card's list of payments sent. Cash an issuer return explains is that
  // card's own and puts no other card in doubt.
  function periodPayerPayments(source, start, through, observed, primitives, end, unpairedLater, plan, returned) {
    const packet = returned && Array.isArray(source?.transactions)
      ? { ...source, transactions: source.transactions.filter(tx => !(tx
        && (returned.refs.has(tx.coverageRef) || returned.cashBack.has(tx.coverageRef)))) } : source;
    const cancelled = [...(returned?.debits.values() || [])].filter(row => row.date >= start && row.date <= through);
    const unconfirmedPayments = [];
    const fromSavings = tx => tx.accountRole === 'household-reserve' || (tx.atlasAccountId || tx.account || tx.accountId) === primitives.savingsAccountId;
    // The HELOC is paid from Bills like a card (Dale, #821 7161929211), so it has a paying-side bucket too.
    const byCard = new Map(cardIdentities.concat([['heloc']]).map(([id]) => [id, { cents: 0, reasons: new Set(), gaps: new Set(), debits: [], back: [] }]));
    const inFlight = new Map([...byCard.keys()].map(id => [id, { cents: 0, gaps: new Set(), debits: [] }]));
    const partPayments = new Map();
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
    // may be a repayment, so no figure can claim "no payment" (#2384) for the cards it singles out. Set by the real walk only.
    // CORE1-r2 fix 3 and CORE1-r3 ruling (ii): the cards a doubtful debit (pending or posted) singles out.
    const ignoredFor = new Set();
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
        // Nothing below reads a dated row of another day than this period's.
        if (primitives.date(tx.date) && (tx.date < start || tx.date > through)) continue;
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
          if (buckets === byCard && outgoing && !primitives.replacedPending?.(tx)) {
            for (const card of doubtCards(tx, primitives, plan, id => byCard.has(id))) ignoredFor.add(card);
          }
          continue;
        }
        let destination = primitives.payingSidePayment(tx);
        // The minimum observer can already own a posted, categorized debit
        // without an issuer mirror. Preserve that decision, including the
        // later-statement exclusion, without matching the amount again.
        if (destination?.cardId === null && !destination.reason && tx.pending === false
            && tx.savingsPostingEvidence === 'posted' && packet.cardMinimumOwnership === 'available'
            && !tx.cardMinimumUnknown && !tx.cardMinimumDisagreement
            && (fromSavings(tx) || (tx.accountRole === 'household-cash' && tx.cardMinimumOwned === true)) && buckets.has(tx.minimumCategoryDebt)
            && primitives.namedDestination?.(tx) === tx.minimumCategoryDebt) {
          destination = { cardId: tx.minimumCategoryDebt, trust: 'estimated', reason: 'household-category' };
        }
        // CORE1-r3 ruling (ii): a posted debit with no destination doubts only the cards it singles out.
        if (!destination && !pending && buckets === byCard && outgoing) {
          for (const card of doubtCards(tx, primitives, plan, id => byCard.has(id))) ignoredFor.add(card);
        }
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
            bucket.debits.push({ date: tx.date, cents: value, ref: tx.coverageRef });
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
          bucket.back?.push({ date: tx.date, cents: -value, payer: aliases[0] });
        } else {
          bucket.cents += value;
          if (!Number.isSafeInteger(bucket.cents)) bucket.gaps.add('transaction-amount-unqualified');
          if (destination.trust === 'estimated') bucket.reasons.add(destination.reason || 'card-payment-by-amount');
          bucket.debits?.push({ date: tx.date, cents: value, ref: tx.coverageRef, payer: aliases[0],
            bills: aliases[0] === primitives.billsAccountId,
            // SEAM1-r2 W16: the debit's own ledger note names this card (Amendments 3.1-3, 3.2).
            noted: primitives.cardPaymentNoteCard?.(tx) === destination.cardId });
          assigned.push({ tx, value, cardId: destination.cardId,
            ...(destination.reason === 'card-payment-note-provenance-unconfirmed' ? { unprovenNote: true } : {}) });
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
      payerObserved ||= debitSeen || cancelled.length > 0;
      const protectMinimum = (tx, cardId, value) => {
        const owner = unpairedLater?.get(tx);
        // A premature marker rules out this debit even without an issuer
        // credit. Keep it in gross activity. An independent owner record wins.
        const beforeClose = tx.cardMinimumBeforeClose === true && tx.cardMinimumOwned !== true;
        if (!beforeClose && (!owner || owner.account !== cardId || owner.start !== start)) return false;
        const bucket = byCard.get(cardId);
        if (owner?.ambiguous && owner.account === cardId && owner.start === start) bucket.minimumDisputed = true;
        bucket.later = (bucket.later || 0) + value;
        return true;
      };
      // CORE1 D3b (owner 3.2: "keep it reserved until confirmed"; ADDENDUM-D3: a note that cannot be told apart as confirmed
      // is provisional; 3.3(4): no minimum-paid from unidentified evidence). A debit placed on a spend card only by a note
      // whose provenance is unconfirmed (byAmount neither true nor false) stays in the card's gross activity and display,
      // but never counts toward its minimum: it leaves the narrower minimum figure Bills and Credit read, as a
      // later-statement debit does. The HELOC paying-side reading is unchanged.
      for (const { tx, value, cardId, unprovenNote } of assigned) {
        if (!protectMinimum(tx, cardId, value) && unprovenNote && cardId !== 'heloc') {
          const bucket = byCard.get(cardId);
          bucket.later = (bucket.later || 0) + value;
        }
      }
      // FL-C4: a card whose own feed is behind (its proven sync evidence carries cardLagDays > 0: the page dates it "Charges as of")
      // keeps the reading it had before FL-C2. The amount-inference rule below applies to a current feed only.
      const delayedFeed = id => Array.isArray(packet?.syncEvidence)
        && packet.syncEvidence.filter(row => row?.id === id).length === 1
        && packet.syncEvidence.some(row => row?.id === id && row.role === 'revolving-credit' && row.syncEvidence === 'proven'
          && !row.reason && Number.isSafeInteger(row.cardLagDays) && row.cardLagDays > 0);
      for (const { tx, value, destination, reason } of inferDestinations(packet, start, end || through, assigned, unassigned, byCard, primitives)) {
        if (destination) {
          const bucket = byCard.get(destination.cardId);
          protectMinimum(tx, destination.cardId, value);
          bucket.cents += value;
          if (!Number.isSafeInteger(bucket.cents)) bucket.gaps.add('transaction-amount-unqualified');
          // FL-C2: this debit reached the card only through the amount-and-receipt inference above (flagged below), except on a
          // delayed feed (FL-C4).
          bucket.debits.push({ date: tx.date, cents: value, ref: tx.coverageRef, receipt: destination.receipt, inferred: !delayedFeed(destination.cardId),
            bills: (tx.atlasAccountId || tx.account || tx.accountId) === primitives.billsAccountId });
          if (destination.reason) bucket.reasons.add(destination.reason);
        } else {
          // CORE1-r4 R44 (TL rule 1; owner 3.2, ADDENDUM-D3 / D3b): a posted outgoing payment whose own note names a card only
          // provisionally ("(by amount)"), from any household account, and that no receipt proved, goes on that card, never
          // unassigned: gross activity and paid back (estimated), but never toward its minimum until confirmed.
          const provisional = value > 0 && !reason ? primitives.payingSidePayment(tx) : null;
          if (provisional && provisional.cardId === null && typeof provisional.byAmountCard === 'string'
              && provisional.byAmountCard !== 'heloc' && byCard.has(provisional.byAmountCard)) {
            const bucket = byCard.get(provisional.byAmountCard);
            bucket.cents += value;
            if (!Number.isSafeInteger(bucket.cents)) bucket.gaps.add('transaction-amount-unqualified');
            bucket.reasons.add('card-payment-by-amount');
            bucket.debits.push({ date: tx.date, cents: value, ref: tx.coverageRef, guessed: true,
              bills: (tx.atlasAccountId || tx.account || tx.accountId) === primitives.billsAccountId });
            bucket.later = (bucket.later || 0) + value;
            continue;
          }
          // OD-028: a qualified ordinary outgoing Bills payment with no card
          // earns no notice on the Stack. Keep it in this list for trust,
          // coverage and minimum checks; reversals and contradictions are not silent.
          const silentDestination = value > 0 && !reason && tx.accountRole === 'household-cash'
            && (tx.atlasAccountId || tx.account || tx.accountId) === primitives.billsAccountId
            && !tx.provedPayerReceipt && !tx.cardMinimumOwned && !tx.cardMinimumUnknown
            && !tx.cardMinimumDisagreement && !tx.representedBill && !tx.pendingPostedDuplicate;
          // CR1/BS1 single-count provenance: the accepted entry carries the tx's unique
          // coverageRef (exact String(tx.id) fallback) so Budget can exclude this same
          // posted debit from Other spending exactly once. The walk has already rejected
          // missing/duplicate identities above; a key already emitted is never re-claimed.
          // Provenance only: no allocation, minimum release or cash authority reads it.
          const coverageKey = typeof tx.coverageRef === 'string' && tx.coverageRef.trim() ? tx.coverageRef
            : (tx.id != null && String(tx.id).trim() ? String(tx.id) : null);
          const payerCoverageRef = coverageKey && !unconfirmedPayments.some(payment => payerCoverageRefOf(payment) === coverageKey)
            ? coverageKey : null;
          const kind = value > 0 && !reason ? primitives.unassignedKind?.(tx) : null; // display only (cardPaymentsOnly)
          const entry = { date: tx.date, amount: value / 100, ...(kind === 'own-move' ? { ownMove: true } : kind ? { name: 'E-transfer' } : {}), ...(reason ? { reason } : {}),
            ...(silentDestination ? { silentDestination: true } : {}), ...(fromSavings(tx) ? { fromSavings: true } : {}) };
          if (payerCoverageRef) payerCoverage.set(entry, payerCoverageRef);
          unconfirmedDoubt.set(entry, doubtCards(tx, primitives, plan, id => byCard.has(id)));
          if (!reason && !tx.payeeNamesTwoCards) ownNames.set(entry, doubtCards(tx, primitives, null, () => true));
          unconfirmedPayments.push(entry);
          if (silentDestination && !tx.cardMinimumBeforeClose && !tx.payeeNamesTwoCards && !primitives.cardPaymentNote?.(tx)) partPayments.set(tx, entry);
        }
      }
      // Amendments 3.3(2), 3.8: a payment from Bills whose bank text or exact minimum category names one card is that card's, and comes off once,
      // inside the minimum Credit holds. The card's own ledger counts it, or it fits there beside all the card was paid since the statement.
      for (const [tx, entry] of partPayments) {
        const card = primitives.namedDestination?.(tx), own = card !== 'heloc' && byCard.get(card), value = primitives.money(tx), minimum = own && primitives.openMinimum?.(card, start, end || through);
        const paidSince = () => packet.transactions.reduce((sum, row) => (row?.date >= minimum.opens && row.date < start && primitives.money(row) > 0
          && [primitives.payingSidePayment(row)?.cardId, primitives.payingSidePayment(row)?.byAmountCard, primitives.namedDestination(row)].includes(card)
          ? sum + primitives.money(row) : sum), own.cents + value);
        if (!minimum || tx.date < minimum.opens || !primitives.cardLedgerCounts(tx) && paidSince() > minimum.cents) { partPayments.delete(tx); continue; }
        own.cents += value;
        own.debits.push({ date: tx.date, cents: value, ref: tx.coverageRef, bills: true });
        unconfirmedPayments.splice(unconfirmedPayments.indexOf(entry), 1);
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
    // A payment to a card from an own account Atlas does not count as household cash or savings, with the card named by its note: a page
    // figure alone (withOtherAccounts). Nothing here enters the payer walk. A noted return on such an account leaves that card's out.
    const otherAccounts = id => {
      const rows = (Array.isArray(packet?.transactions) ? packet.transactions : []).filter(tx => tx?.accountRole === 'household-external' && tx.pending === false && tx.savingsPostingEvidence === 'posted'
        && tx.internalTransferIdentity === true && primitives.date(tx.date) && tx.date >= start && tx.date <= through && primitives.cardPaymentNoteCard?.(tx) === id
        && (tx.amount < 0 || tx.cardPaymentNoteByAmount === false)
        && !primitives.skipParent(tx, packet) && tx.isGroup !== true && tx.contradictoryEvidence !== true && tx.pendingPostedAmbiguous !== true);
      const known = rows.every(tx => primitives.money(tx) > 0) && new Set(rows.map(tx => tx.id)).size === rows.length;
      return known ? rows.map(tx => ({ date: tx.date, amount: primitives.money(tx) / 100 })).sort((a, b) => a.date.localeCompare(b.date)) : [];
    };
    // The household's own payments to a card of which some came back: a page figure alone, like the ones above. The figures stay withheld
    // while a return is open. Known only where every return is one earlier payment of the same amount from the same account, one for one
    // (the card's ledger may have taken that payment out already), and nothing else is in doubt.
    const keptPayments = (id, pending) => {
      const { gaps, reasons, back, debits } = byCard.get(id);
      if (!back.length || globalGaps.size || gaps.size !== 1 || !gaps.has('payment-direction-unresolved') || reasons.size
        || pending.cents || pending.gaps.size) return null;
      const left = debits.slice(), gone = cancelled.filter(row => row.account === id);
      for (const row of back.slice().sort((a, b) => a.date.localeCompare(b.date))) {
        const undone = [gone, left].find(list => list.some(debit => debit.cents === row.cents && debit.date <= row.date
          && (!debit.payer || debit.payer === row.payer)));
        if (!undone) return null;
        undone.splice(undone.findLastIndex(debit => debit.cents === row.cents && debit.date <= row.date && (!debit.payer || debit.payer === row.payer)), 1);
      }
      return left.sort((a, b) => a.date.localeCompare(b.date)).map(row => ({ date: row.date, amount: row.cents / 100 }));
    };
    const activity = (rows, figure) => figure.amount === null ? null
      : rows.slice().sort((a, b) => a.date.localeCompare(b.date)).map(row => {
        const shown = { date: row.date, amount: row.cents / 100 };
        if (!row.guessed) shownDebits.set(shown, [row.ref]); // a guess by amount is listed on the card's sheet, but its row does not count it
        return shown;
      });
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
      const ignoredHere = ignoredFor.has(id);
      const figures = { payerPaid: postedFigure, ...(ignoredHere ? { payerIgnoredPaymentLike: true } : {}),
        ...(pending.cents || pending.gaps.size ? { payerPaidIncludingPending: pendingFigure } : {}),
        ...(id === 'heloc' ? {} : { payerActivity: {
          posted: activity(byCard.get(id).debits.concat(cancelled.filter(row => row.account === id)), postedFigure),
          pending: pendingObserved ? activity(pending.debits, pendingFigure) : null,
          other: otherAccounts(id),
          kept: keptPayments(id, pending),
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
    return { figures, unconfirmedPayments, partPayments, postedDebits: id => byCard.get(id).debits };
  }
  // #2440. Only the posted, allocation-aware figure can prevent a
  // previously settled minimum from reappearing after payday.
  function closedPayer(packet, start, end, primitives, exclusions, returned) {
    const payer = periodPayerPayments(packet, start, end, true, primitives, end, exclusions, null, returned);
    return id => {
      if (!cardIdentities.some(([card]) => card === id)) return null;
      const paid = minimumPayerFigure(payer.figures(id).payerPaid);
      return paid && Number.isFinite(paid.amount) && ['estimated', 'calculated'].includes(paid.trust)
        ? Math.round(paid.amount * 100) : null;
    };
  }
  // Which card this walk gives each posted debit of one period to, by the debit's own reference, and the one receipt that proved it (OD-044):
  // for the card ledger's own list.
  // The card that Credit, as it is shown (`credit`), counts each debit to: Map(reference -> card). The Bills account list names a card by
  // this alone, so the two never differ. A debit that a dash, a gap or a conflict keeps out of Credit is not in it.
  function countedCards(credit) {
    const out = new Map();
    for (const line of Array.isArray(credit?.lines) ? credit.lines : []) {
      const shown = [...(line?.activity?.payments || []), ...(line?.activity?.pendingPayments || []), ...(line?.id === 'heloc' ? [line.postedPaymentSent] : [])];
      for (const ref of shown.flatMap(row => shownDebits.get(row) || [])) if (ref) out.set(ref, out.has(ref) && out.get(ref) !== line.id ? null : line.id);
    }
    return out;
  }
  function payerCards(packet, start, through, end, primitives) {
    const payer = periodPayerPayments(packet, start, through, true, primitives, end);
    return new Map(cardIdentities.flatMap(([id]) => payer.postedDebits(id).map(row => [row.ref, { card: id, receipt: row.receipt }])));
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
    // CORE1-r4 R41: the household budget's row of each current-cycle transaction (primitives.householdRows), read once, on first use.
    let householdRows = null;
    const householdRowFor = tx => {
      if (!householdRows) {
        householdRows = new Map();
        for (const r of (typeof primitives.householdRows === 'function' ? primitives.householdRows() : null) || []) {
          const c = r && r.tx && typeof r.amount === 'number' && Number.isFinite(r.amount) ? Math.round(r.amount * 100) : 0;
          if (!c) continue;
          const had = householdRows.get(r.tx);
          householdRows.set(r.tx, { row: had ? had.row : (r.cls && (r.cls.categoryId || r.cls.atlasRow)) || 'other', cents: (had ? had.cents : 0) + c });
        }
      }
      return householdRows.get(tx) || null;
    };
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
    const payer = periodPayerPayments(packet, start, through, windowKnown && through && (fullCoverage || !!peers), primitives, end, paymentAllocations?.unpairedLater, plan, paymentAllocations?.returned);
    // The quiet-card zero (currentPurchaseRepayment) needs every outgoing Bills debit in the period accounted for: it is
    // either assigned by an explicit authoritative card note to another card (the note's own destination, not by amount), or Lunch Money marks
    // the row reviewed. The observer's literal bit savingsSpendReviewUncertain === false is the only reviewed evidence; a
    // missing, true or malformed bit is not reviewed. Posted and pending, whatever the category. Reviewed is not repayment
    // proof: the unresolved, same-card, ambiguous, receipt-only and in-flight guards below still decide on their own.
    const unreviewedBillsRows = !(windowKnown && through && ledgerValid) ? [] : rows.filter(tx => {
      if (!tx || !date(tx.date) || tx.date < start || tx.date > through) return false;
      if ((tx.atlasAccountId || tx.account || tx.accountId) !== primitives.billsAccountId) return false;
      if (skipParent(tx, packet) || !(primitives.money(tx) > 0)) return false;
      if (typeof primitives.replacedPending === 'function' && primitives.replacedPending(tx) === true) return false;
      if (tx.savingsSpendReviewUncertain === false || payer.partPayments.has(tx)) return false;
      // The exception is the explicit authoritative note itself: the row's own note destination, not by amount, and the same
      // destination payingSidePayment returns. A receipt-proved or otherwise inferred destination with no such note does not
      // clear an unreviewed debit.
      const destination = primitives.payingSidePayment(tx);
      return !(destination && typeof destination.cardId === 'string' && destination.cardId !== ''
        && destination.trust === 'calculated' && !destination.reason
        && tx.cardPaymentNoteDestination === destination.cardId && tx.cardPaymentNoteByAmount === false);
    });
    // CORE1-r2 fix 3 and CORE1-r3 ruling (ii): each unreviewed debit vetoes only the cards it singles out; one that names no
    // card (pending or posted) counts toward no card.
    const unreviewedFor = new Set();
    for (const tx of unreviewedBillsRows) {
      doubtCards(tx, primitives, plan, id => identities.some(([card]) => card === id)).forEach(card => unreviewedFor.add(card));
    }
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
      const payerFigures = payer.figures(id, issuerRows);
      const unreviewedHere = unreviewedFor.has(id);
      const card = { id, label, status: role === 'future' ? 'not-observed' : 'unavailable',
        netChange: { amount: null, magnitude: null, direction: null, trust: 'unavailable', completeness: 'unavailable' },
        ...payerFigures,
        ...(unreviewedHere ? { payerUnreviewedBillsDebit: true } : {}),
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
        outsideMinimum: paymentAllocations?.outsideMinimumFor?.(id, start) || 0,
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
        // CORE1-r4 R4 (B4): the pending copy of a posted bill payment (the observer's pendingBillCopy on a card row; its posted
        // payment settled the bill by the bill's own reviewed recurring item and reads bill verified) is that same charge,
        // counted once through its posted payment: it is not listed or counted again, and Spent is not withheld for it.
        if (tx.pending === true && tx.pendingBillCopy === true && tx.pendingPostedDuplicate === true
          && tx.pendingPostedAmbiguous !== true && tx.contradictoryEvidence !== true) continue;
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
        // The card ledger tied this row to one cancelled payment: it is that payment's receipt, or the return itself.
        const cancelledReceipt = id !== 'heloc' && value < 0 && paymentAllocations?.returned?.refs.has(tx.coverageRef) === true;
        const tiedReturn = id !== 'heloc' && value > 0 && paymentAllocations?.returned?.returns.has(tx.coverageRef) === true;
        const kind = cancelledReceipt || tiedReturn ? 'movement-unconfirmed'
          : classification?.reason === 'card-return-conflict' ? 'payment-return-conflict'
          : ['payment', 'card-payment', 'bill-payment'].includes(hint) || tx.cardPaymentIdentity === true || issuerReceipt ? 'payment'
          : rewardsRedemption ? 'rewards-redemption'
          : matchedRefund ? 'refund'
          : positiveNonCharge ? 'movement-unconfirmed'
          : id === 'heloc' && hint === 'interest' || classification?.kind === 'interest' ? 'interest'
          : value != null && value < 0 ? 'credit-unconfirmed'
          : ['spend', 'bill', 'savings-item'].includes(classification?.kind) ? 'charge' : 'movement-unconfirmed';
        // Stack can recognize a charge to repay without assigning it to a household budget row.
        const chargeCategoryUnconfirmed = id !== 'heloc' && !tiedReturn && kind === 'movement-unconfirmed' && value > 0
          && !positiveNonCharge && ['unclassified', 'unmapped', 'business', 'external'].includes(classification?.kind);
        const published = { id: tx.id == null ? null : String(tx.id), date: tx.date,
          // The ledger's payee, else its merchant (never the generic fallback where the ledger has a name).
          // CORE1-r4 R10b (L1b): a card's own interest charge prints its closed label; a redacted row prints its ledger payee
          // (cardSheetPayee, display only) before the generic fallback.
          payee: id !== 'heloc' && kind === 'interest' ? 'Interest charge'
            : typeof tx.displayedPayee === 'string' && tx.displayedPayee.trim() ? tx.displayedPayee
            : typeof tx.originalMerchant === 'string' && tx.originalMerchant.trim() ? tx.originalMerchant
            : typeof tx.cardSheetPayee === 'string' && tx.cardSheetPayee.trim() ? tx.cardSheetPayee
            : id === 'heloc' ? 'Transaction' : 'Card transaction',
          // Nobody gave this row a name: the word above is Forecast's own (the page says it in plain words).
          ...(!(id !== 'heloc' && kind === 'interest') && ![tx.displayedPayee, tx.originalMerchant, tx.cardSheetPayee]
            .some(name => typeof name === 'string' && name.trim()) ? { unnamed: true } : {}),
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
        if (role === 'current' && id !== 'heloc') { const held = householdRowFor(tx); if (held) householdRowOf.set(published, held); }
        if (id !== 'heloc' && tx.pending === true && !replaced && value > 0 && primitives.lookalikeTwin?.(tx) === true) lookalikeTwins.add(published);
        // A fee reversal lowers this card's net charges, not the separate
        // household purchases available to overlap its minimum.
        // A posted issuer return is a movement, never another purchase.
        // Its flag proves purpose, not which original payment was returned.
        // A return the card ledger tied to its one payment has cancelled it already and puts no other payment in doubt.
        if (cancelledReceipt) cancelledReceipts.add(published);
        else if (tiedReturn) postedReturns.add(published);
        else if (tx.cardPaymentReversal === true && value > 0 && tx.pending === false && tx.savingsPostingEvidence === 'posted'
          && !replaced && (kind === 'payment-return-conflict'
            || (!tx.contradictoryEvidence && !tx.pendingPostedAmbiguous && !tx.pendingPostedDuplicate))) {
          possibleReturns.add(published);
          if (kind === 'movement-unconfirmed' && classification?.reason === 'posted-card-return') postedReturns.add(published);
        }
        if (matchedRefund && tx.annualFeeReversalOf) annualFeeRefunds.add(published);
        const filed = String(tx.categoryLabel || '').trim().toLowerCase();
        // So is one the card ledger paired with the debit that sent it (OD-044): it may still not show Spent, but it is no refund.
        if (value < 0 && (/^(payment|payment, transfer|credit card payment|cc payment)$/.test(filed)
          || id !== 'heloc' && paymentAllocations?.get(tx.coverageRef)?.status === 'reconciled')) filedPayments.add(published);
        if (value > 0 && /bank fees$/.test(filed)) cardFees.add(published);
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
    return cards && cards.map(({ paidPosted, chargesCounted, creditBound, knownSpent, potFunded, lookalikeCents, knownRows, ...card }) => card);
  }
  function stackCardFigures(publication) {
    const pub = publication && publication.source === 'Forecast.cardPeriodMovements'
      && publication.currency === 'CAD' && Array.isArray(publication.cards) ? publication : null;
    if (!pub) return null;
    const figure = (amount, trust, reasons) => amount == null
      ? { amount: null, trust: 'unavailable', reasons: [...new Set(reasons)] }
      : { amount, trust, reasons: [...new Set(reasons)] };
    // knownOnly (CROSS-1-P; internal): the same card read as if its known rows were all of them. A movement nobody can name counts
    // as a charge when it adds to the card, and an unnamed credit never lowers it.
    const figures = (card, knownOnly) => {
      // Pending rows count (Dale, 2026-11-22: "we know the actual charge is coming ... it can count towards the spend"), each
      // exactly as the same row would if posted, except one Forecast's pairing calls replaced by its posted twin: that is the
      // same charge, so it is not counted and the posted twin counts once ("I don't want to have that doubled up"). Like the
      // household budget's pairing, no row is dropped from view: a replaced pending row is still listed.
      const allPending = (Array.isArray(card.pending) ? card.pending : []).map(row => ({ ...row, pending: true }));
      const posted = (Array.isArray(card.posted) ? card.posted : []).map(row => ({ ...row, pending: false }));
      const rows = posted.concat(allPending.filter(row => row.replacedByPosted !== true));
      posted.forEach((row, i) => { if (postedReturns.has(card.posted[i])) postedReturns.add(row);
        if (cancelledReceipts.has(card.posted[i])) cancelledReceipts.add(row);
        if (filedPayments.has(card.posted[i])) filedPayments.add(row); });
      allPending.forEach((row, i) => { if (lookalikeTwins.has(card.pending[i])) lookalikeTwins.add(row); });
      const transactionOf = row => ({ date: row.date, name: row.displayName || row.payee, ...(row.displayName ? { itemNamed: true } : row.unnamed ? { unnamed: true } : {}),
        amount: row.amount, kind: postedReturns.has(row) ? 'payment-return' : cancelledReceipts.has(row) ? 'payment' : row.kind,
        payment: row.kind === 'payment' || cancelledReceipts.has(row), pending: row.pending });
      const byDate = (a, b) => a.date.localeCompare(b.date) || (a.pending === b.pending ? 0 : a.pending ? 1 : -1);
      const transactions = posted.concat(allPending).map(transactionOf).sort(byDate);
      const movement = card.postedMovement;
      // A card whose only withheld evidence is a pending/posted pair Forecast matched reads the Stack's own gate (publish).
      const gaps = knownOnly ? [] : Array.isArray(card.stackPendingGaps) ? card.stackPendingGaps
        : movement && movement.trust === 'calculated' && movement.completeness === 'complete'
        ? [] : (movement && Array.isArray(movement.reasons) && movement.reasons.length ? movement.reasons : ['posted-movement-unavailable']);
      let paidCents = 0, spentCents = 0, postedPaidCents = 0, chargeCents = 0, potFundedCents = 0, unconfirmedCreditCents = 0, lookalikeCents = 0;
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
          if (row.otherChargeCounted && lookalikeTwins.has(row)) lookalikeCents += value;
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
          if (row.kind === 'charge' && row.potFunded !== true && lookalikeTwins.has(row)) lookalikeCents += value;
        }
        // A posted rewards redemption (#1839) is neither paid back nor spending: it is in the balance movement only.
        else if (row.kind === 'rewards-redemption') continue;
        else if (postedReturns.has(row) || cancelledReceipts.has(row)) continue;
        else if (row.kind === 'credit-unconfirmed') {
          paidReasons.push('card-credit-purpose-unconfirmed');
          // CR1 (owner direction): a PENDING unconfirmed credit (e.g. the pending receipt of a
          // pending card payment) releases nothing on the paid side, but it must not blank
          // independently proved posted spend. Only a posted unconfirmed credit withholds Spent.
          if (!row.pending) { spentReasons.push('card-credit-purpose-unconfirmed'); postedPaidReasons.push('card-credit-purpose-unconfirmed');
            // Ruling of Dec 22: a credit the ledger files as a card payment proves no payment, but it is no refund either: it lowers no
            // household row, so it does not hold the card's minimum a second time (stackCreditLines, the refund reading).
            if (!filedPayments.has(row)) unconfirmedCreditCents += Math.max(0, -value); }
        } else if (!knownOnly) spentReasons.push('card-movement-unconfirmed');
        else spentCents += Math.max(0, value);
      }
      const blocked = reasons => gaps.length || reasons.some(r =>
        !['card-payment-unconfirmed', 'includes-pending', 'charge-category-unconfirmed'].includes(r));
      if (paymentAtRisk(card)) paidReasons.push('card-movement-unconfirmed');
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
      // CORE1-r4 R5 (amendment 3.3(2); REPRO3 RC2/RC3): creditIgnoredSpent is the same rows' Spent with the unknown-purpose credit
      // ignored (it adds nothing to Spent; it only withholds it). Internal, like the rest of creditBound: display only (displaySpent).
      const creditBound = spent.amount === null && creditOnly ? { spentUpper: (spentCents - potFundedCents) / 100, counted: chargeCents / 100,
        creditIgnoredSpent: spentCents / 100, unconfirmedCredit: unconfirmedCreditCents / 100 } : null;
      // Amendment 3.8: a movement nobody can name withholds Spent, not the purchases beside it. Their sum, without it: display only (displaySpent).
      const knownSpent = spent.amount === null && !gaps.length && spentCents > 0 && spentReasons.includes('card-movement-unconfirmed')
        && spentReasons.every(r => ['card-movement-unconfirmed', 'card-credit-purpose-unconfirmed', 'includes-pending', 'charge-category-unconfirmed'].includes(r))
        ? { amount: spentCents / 100, trust: 'estimated', reasons: ['card-movement-unconfirmed'] } : null;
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
        ...(card.payerActivity.other?.length ? { otherAccounts: card.payerActivity.other } : {}),
        ...(pub.role === 'current' && card.payerActivity.kept ? { keptPayments: card.payerActivity.kept } : {}),
        cardSide: rows.filter(row => !outgoing(row)).map(transactionOf).sort(byDate),
      };
      return { id: card.id, label: card.label, paid, paidPosted, chargesCounted, creditBound, knownSpent, potFunded, lookalikeCents, spent, net, state,
        ...(!knownOnly && chargesCounted.amount === null && !creditBound ? { knownRows: { ...figures(card, true), knownOnly: true } } : {}),
        ...(state == null ? { stateReasons: net.reasons } : {}), transactions, ...(activity ? { activity } : {}) };
    };
    return pub.cards.filter(card => card && card.id !== 'heloc').map(card => figures(card, false));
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
  // CORE1-r4 R5: ignoreUnknownCredits (display only, displayRepayment) reads a POSTED card credit of unknown purpose as absent in
  // the zero proof below (amendment 3.3(2): ignored until identified). A pending one still counts as possible payment evidence.
  // A credit-unconfirmed row carries only the stub allocation its own unknown purpose gives it (no payment application at all).
  const unknownPurposeOnly = row => !row.paymentAllocation || (row.paymentAllocation.status === 'unreconciled'
    && row.paymentAllocation.kind === 'credit-unconfirmed' && row.paymentAllocation.reason === 'credit-type-or-purpose-unconfirmed');
  function currentPurchaseRepayment(card, publication, spent, held, anyUnconfirmedPayment = true, displayProof = null, ignoreUnknownCredits = false) {
    const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
    const unavailable = { amount: null, trust: 'unavailable', reasons: ['current-purchase-allocation-unavailable'] };
    if (held || publication.role !== 'current' || !card || card.id === 'heloc'
      || !date(publication.start) || !date(publication.through) || cents(spent.amount) === null
      || cents(card.payerPaid?.amount) === null) return unavailable;
    if (paymentAtRisk(card)) return { ...unavailable, reasons: ['card-movement-unconfirmed'] };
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
    // A return before the first receipt can refer to an older payment.
    // Keep the later debit, but require allocation evidence for purchases.
    const earlierReturn = card.posted?.some(row => possibleReturns.has(row));
    // The row's displayed paid
    // back is the total of this period's payments to the card when every one of them is confirmed to this card (its own note
    // or a Bills debit, Amendment 3.2), each distinct debit once (Amendment 3.1-3), including a payment applied to the card's
    // earlier balance (TL4). Display only: the allocation below (still owing, the deduction, the minimum held and released) is
    // untouched. A payment with no card stays out of every row (it is the headline's unassigned amount, counted once); a
    // pending, ignored, reversed or returned payment, or a card-side receipt not matched to one of these debits, keeps today's
    // behaviour for this card.
    if (displayProof && posted && !earlierReturn && evidence.fullCoverage && evidence.debits.length
      && evidence.debits.every(d => (d.bills || d.noted) && typeof d.ref === 'string' && d.ref && Number.isSafeInteger(d.cents) && d.cents > 0)
      && new Set(evidence.debits.map(d => d.ref)).size === evidence.debits.length
      && evidence.debits.reduce((sum, d) => sum + d.cents, 0) === cents(posted.amount)
      && !evidence.laterMinimum && !minimumPayerFigures.has(card.payerPaid)
      && !card.payerPaidIncludingPending && !card.payerIgnoredPaymentLike && !card.payerUnreviewedBillsDebit) {
      const refs = new Set(evidence.debits.map(d => d.ref)), receiptRefs = new Set();
      const receipts = (card.posted || []).filter(row => row && (row.kind === 'payment' || row.paymentAllocation));
      // Display only. With no purchase on the card this period a receipt has nothing to be applied to. The paid figure is what left
      // the paying account (OD-043), so that receipt, pending or posted, neither adds to it nor takes it away, in any order. A
      // destination only inferred from amount and date stays unproved. The receipt's words do not matter: the ledger files it as a
      // payment. A credit filed as anything else (a refund, an unsorted credit) still withholds. A fee or interest is no purchase.
      const receipt = row => row.kind === 'credit-unconfirmed' && filedPayments.has(row);
      const noPurchase = [...(card.posted || []), ...(card.pending || [])].every(row => row.kind === 'payment' || row.kind === 'interest'
        || cardFees.has(row) || receipt(row)) && evidence.debits.every(d => !d.inferred);
      const idle = row => noPurchase && (row.pending || receipt(row)
        || row.paymentAllocation?.reason === 'coverage-payment-or-credit-purpose-unconfirmed');
      const matched = receipts.every(row => {
        if (idle(row)) return true;
        const ref = evidence.allocationPayers.get(row);
        if (row.kind !== 'payment' || row.paymentAllocation?.kind !== 'payment' || row.paymentAllocation.status !== 'reconciled'
          || !refs.has(ref) || receiptRefs.has(ref)) return false;
        receiptRefs.add(ref);
        return true;
      });
      const paymentLike = row => row && (row.paymentAllocation || row.kind === 'payment' || row.kind === 'credit-unconfirmed');
      if (matched && !(card.posted || []).some(row => row && row.kind !== 'payment' && paymentLike(row) && !idle(row))
        && (card.pending || []).filter(paymentLike).every(idle)) {
        displayProof.paymentTotal = { amount: cents(posted.amount) / 100, trust: posted.trust, reasons: [] };
      }
    }
    // SEAM1-r2 W16 (Amendments 3.1-3, 3.2): a debit whose own ledger note names this card is as attributable as a Bills
    // debit. Display only (current-purchase repayment); minimum coverage and the deduction read their own evidence.
    // FL-C2 (Amendment L15: "Do not infer a destination from amount or date alone"; L9 a dash when no amount is supported): a debit
    // placed on this card only by the amount-and-receipt inference is not a confirmed repayment, so this shortcut does not take it
    // as one. A note naming the card, or a debit identified another way, still counts. The row allocation proof below is unchanged.
    if (!earlierReturn && posted && evidence.fullCoverage && evidence.debits.length && evidence.debits.every(d => d.noted || (d.bills && !d.inferred))
      && !assignedElsewhere && !evidence.laterMinimum
      && !minimumPayerFigures.has(card.payerPaid) && cents(spent.amount) >= 0) {
      const trust = weakest(spent.trust, posted.trust);
      // Display only. The posted Bills debit is fully attributable to this card
      // even when the opening prevents a separate excess-principal calculation.
      // Interest alone is not a purchase repayment. Keep that row capped.
      if (displayProof && trust === 'calculated' && evidence.debits.length === 1
          && evidence.debits[0].cents === cents(posted.amount)
          && card.posted.some(row => row.kind === 'charge' && row.amount > 0 && row.date <= evidence.debits[0].date)) {
        displayProof.wholePayment = true;
      }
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
        || (card.posted || []).some(row => paymentLike(row) && !(ignoreUnknownCredits && row.kind === 'credit-unconfirmed' && unknownPurposeOnly(row)))
        || (card.pending || []).some(paymentLike)) return unavailable;
      // Never surer than the paying-side total it rests on (estimated here: it says only "no confirmed payment").
      const zeroTrust = weakest(spent.trust, card.payerPaid.trust);
      if (zeroTrust === 'unavailable') return unavailable;
      return { amount: 0, trust: zeroTrust, reasons: [] };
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
    if (earlierReturn && sent > 0 && !againstPurchases && cents(spent.amount) > 0) return unavailable;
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
  // Amendment 3.11: per earlyMinimumPayments result, what earlier periods already took off for a pay-down card's minimum.
  const earlyPaidCards = new WeakMap(), ledgerOnly = new WeakSet();
  function earlyMinimumPayments(minimums, start, cycleOf, expectedMinimums, unresolvedArrears, statementDateOf, earlyPaid) {
    const result = new Map();
    // A payment made before the statement closed cannot pay that statement's minimum (statementDateOf, as below; unknown: never).
    earlyPaidCards.set(result, new Map(Array.from(earlyPaid || [], ([id, parts]) => {
      const own = parts.filter(part => { const opens = typeof statementDateOf === 'function' ? statementDateOf(id, part.due) : null;
        return typeof opens === 'string' && part.date >= opens; });
      return [id, { paid: own.reduce((sum, part) => sum + part.cents, 0), counted: own.reduce((sum, part) => sum + part.counted, 0) }];
    })));
    const billRows = minimumBillRows.get(minimums) || [];
    const ownMinimums = new Map();
    currentMinimumCards.set(result, ownMinimums);
    const settled = new Set();
    settledBeforeCards.set(result, settled);
    reopenedRemainders.set(result, new Map());
    for (const { debtId } of minimums) {
      const rows = billRows.filter(part => part.debtId === debtId);
      // A proof withdrawn for one occurrence of this card (Bills' paymentReversed) makes the card's combined minimum verdict unknown,
      // never zero and never the gross paying-side cash. A row already paid in full by independent proof is not reversed.
      // Nor is one the card ledger settles in full with the payments the reversal did not cancel (a replacement).
      const settledAgain = row => row.minimumCoverage?.status === 'covered-by-payment'
        && row.minimumCoverage.source !== 'Forecast.periodPayerPayments';
      if (rows.some(part => part.row?.paymentReversed === true && part.row.householdPaymentStatus !== 'paid' && !settledAgain(part.row))) {
        result.set(String(debtId), { amount: null, trust: 'unavailable', reasons: ['card-payment-reversed'], reversed: true });
        if (rows.length === 1) reopenedRemainders.get(result).set(String(debtId), cents(rows[0].row.remaining));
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
      // The card ledger gave part of an earlier payment to this very minimum: the card says what its bill says, whoever paid.
      if (!row.householdPaymentStatus && earlyPaidCards.get(result).get(String(debtId))?.paid > 0 && cents(row.minimumCoverage?.covered) > 0) {
        result.set(String(debtId), { amount: row.minimumCoverage.covered, trust: 'calculated', reasons: [] });
        ledgerOnly.add(result.get(String(debtId)));
        continue;
      }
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
      // CORE1-r4 R31 (CC1; TL 2026-12-18): settled before the period opened = this occurrence's own minimum row is paid in full
      // (householdPaymentStatus 'paid': confirmed payments to that card's minimum, never another card's, an unidentified or a
      // default-assigned debit), every cash-sent date is before the period start, and every one is on or after the occurrence's
      // statement date (statementDateOf; unknown: never settled). A part paid in this period is this period's cash: not settled.
      const opens = typeof statementDateOf === 'function' ? statementDateOf(debtId, row.date) : null;
      if (row.householdPaymentStatus === 'paid' && early.length === row.cashSentDates.length
          && typeof opens === 'string' && row.cashSentDates.every(date => date >= opens)) settled.add(String(debtId));
    }
    return result;
  }
  const CARD_ACTIVITY_UNEXPECTED = 'card-activity-unexpected', heldForPurchase = new WeakMap(); // held ids -> those held only for a purchase on a pay-down card
  function postedPaymentFigure(publication, sent) {
    return publication.role === 'current' && cents(sent?.amount) > 0
      && sent.trust === 'calculated' && sent.reasons?.length === 0
      ? { amount: sent.amount, trust: sent.trust, reasons: [] } : null;
  }
  function stackCreditLines(publication, bills, utilisation, beyondMinimumPaid, unconfirmedCardIds, doubtedNowIds = unconfirmedCardIds) {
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
    // CORE1-r4 R41 (TL rulings D1-D4; VERC-D25): "purchases already counted in the household hold" (3.8) are read per household row.
    // A categorized refund on one card that nets a row un-counts, from every OTHER card's purchases in that row, its excess beyond
    // its own card's purchases there (D1). Each card takes that un-count itself, up to its own purchases in the row (D3, independent:
    // never surer than the cautious side); a cash purchase in the row absorbs none of it (D3, card purchases before cash). A refund
    // into a bank account changes nothing (D2): only card rows are read. The current period only (the household rows' own cycle).
    const crossUncount = new Map();
    if (publication.role === 'current') {
      const buys = new Map(), credits = new Map();
      for (const src of publication.cards) {
        if (!src || src.id === 'heloc') continue;
        for (const row of [].concat(src.posted || [], (src.pending || []).filter(r => r && r.replacedByPosted !== true))) {
          const held = householdRowOf.get(row);
          if (!held) continue;
          const into = held.cents > 0 && row.kind === 'charge' && row.potFunded !== true ? buys : held.cents < 0 ? credits : null;
          if (!into) continue;
          if (!into.has(held.row)) into.set(held.row, new Map());
          const per = into.get(held.row);
          per.set(src.id, (per.get(src.id) || 0) + Math.abs(held.cents));
        }
      }
      for (const [rowId, byCard] of credits) {
        const own = buys.get(rowId) || new Map();
        const excess = [...byCard].map(([id, c]) => [id, Math.max(0, c - (own.get(id) || 0))]);
        for (const [id, bought] of own) {
          const others = excess.reduce((sum, [other, e]) => other === id ? sum : sum + e, 0);
          if (others > 0) crossUncount.set(id, (crossUncount.get(id) || 0) + Math.min(bought, others));
        }
      }
    }
    const uncounted = id => crossUncount.get(id) || 0;
    // The paying-side accounting figure for Credit totals, minimums and target progress.
    // The row separately requires repayment evidence before publishing an estimated zero.
    //   * a line with a qualified paying-side ledger (a spend card, or the HELOC paid from Bills): its period debits naming
    //     that line, with their own trust;
    //   * current manual cards and upcoming periods can carry an estimated $0 for the existing Credit arithmetic.
    //     An unobserved HELOC has no such accounting fallback; it stays withheld.
    //   * missing history withholds it (null, unavailable, with reasons): a line whose paying-side ledger is withheld (a
    //     failed payer sync, incomplete coverage, an unidentified reversal).
    const countedZero = reasons => ({ amount: 0, trust: 'estimated', reasons: ['paid-unavailable-counted-as-zero'].concat(reasons) });
    const withheldPaid = reasons => ({ amount: null, trust: 'unavailable', reasons: ['paid-unavailable'].concat(reasons) });
    // Every line's Paid back is the paying side's (the cards since #1628; the HELOC since Dale's ruling, #821 7161929211: "It can
    // be counted when it leaves the bills account"). The HELOC's own "TFR-FR" receipt is never read for it, so it is neither
    // counted twice nor a reversal (Grok Bot, rule 17, Plan #6).
    const paidTowardOf = (card, pubCard) => {
      // A HELOC whose account has no publication card has unobserved repayment in every period: publish unknown (withheld),
      // never an estimated $0. A $0 minimum is not a receipt (v3.0); the supported $0 minimum itself is published on the
      // line and its proved $0 remainder below, separately from this unknown Paid figure.
      if (card.id === 'heloc' && !pubCard) return withheldPaid([future ? 'future-not-observed'
        : publication.role !== 'current' ? 'not-current-period' : 'heloc-not-observed']);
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
    // The Credit deduction (desk ruling (E), #1573, Plan #6; owner decision 3.8, CORE1-r4 R36): the repayment target, minus
    // the qualifying charges already counted above, each once. Per card:
    //   due = max(0, target − charges already counted above), target = max(minimum, charges to pay back, over-limit amount)
    //   deduction = due − the part of the cash already paid beyond its minimum that covers due above the minimum
    // 3.8 (TL ruling, 2026-12-18): a purchase the household hold already holds is the cash that pays the card, so it
    // offsets the minimum as well; holding that minimum again in Credit held the same dollars twice. A 10 purchase under
    // a 25 minimum deducts 15 (25 in all); a purchase at or above the minimum deducts 0. This replaces OD-088's
    // unpaid-minimum spill. Credit only: the Bills close and the walk still hold the purchase and the minimum in full
    // (known limit: the cash close can read low by one card minimum). A card with nothing counted above is unchanged.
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
    // Net purchases bound the defensive offset only after independent settlement.
    const netBudgetedPurchases = source => {
      let total = 0;
      for (const row of source.posted) {
        if (budgetedPurchases.has(row) || (row.kind === 'refund' && !annualFeeRefunds.has(row))) total += cents(row.amount);
      }
      return total;
    };
    const beyondOf = id => {
      const v = beyondMinimumPaid instanceof Map ? beyondMinimumPaid.get(id) : null;
      return Number.isSafeInteger(v) && v > 0 ? v : 0;
    };
    const deductionOf = (card, target, occurrenceMinimumPaid, minimumCovered, proved, settledBefore) => {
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
        // An unclassified issuer credit cannot undo an independently
        // confirmed payment from another pool. Release just its assigned
        // minimum, preserving the purchase bound and any over-limit floor.
        const originalMinimum = Number.isFinite(target.minimum) ? cents(target.minimum) : 0;
        const outside = repaymentEvidence.get(published(card.id))?.outsideMinimum || 0;
        // So does what was settled before the period opened, as far as an earlier period took it off (Amendment 3.11; the same reading
        // as below): this period's credit cannot undo it, whether or not the card is held To confirm.
        const early = earlyPaidCards.get(split?.occurrencePaid)?.get(String(card.id));
        const before = settledBefore === true ? originalMinimum - (early ? early.paid - early.counted : 0) : early?.counted || 0;
        const released = publication.role === 'current' && !hasUnassignedReversal ? Math.min(originalMinimum, Math.max(0, before)
          + (scoped(card.id) ? 0 : Math.min(cents(proved?.amount) || 0, outside))) : 0;
        const minCents = originalMinimum - released;
        const high = Math.max(released ? Math.max(minCents, overLimitOf(card.id, card).cents) : cents(target.amount),
          cents(bound.spentUpper));
        // A card held To confirm counts none of its charges as already counted above (the cautious side), here as on the
        // unbounded path below: the credit's upper bound never lets the counted charges lower a held card's deduction. As there, a no-feed
        // card held for nothing but its own purchase does not deduct again what the Budget pot holds, once every credit is filed as a payment.
        const heldCard = scoped(card.id) && !card.knownOnly && !(published(card.id)?.manualStatement === true
          && heldForPurchase.get(unconfirmedCardIds)?.has(String(card.id)) && cents(bound.unconfirmedCredit) === 0);
        const countedKnown = heldCard ? 0 : Math.max(0, cents(bound.counted) - uncounted(card.id));
        const beyondPaid = beyondOf(card.id);
        const dueBound = Math.max(0, high - countedKnown);
        // Spending-card excess is measured after its charges and interest, as below: only the amount over the limit can overlap it.
        const nettedBound = Math.min(beyondPaid, dueBound, Math.max(0, split?.spendingExcess?.has(card.id)
          ? high - Math.max(minCents, cents(bound.spentUpper)) : dueBound - minCents));
        // CORE1-r4 R36 (3.8): the counted charges offset the target too, but only the ones the household hold still holds. Read
        // as a refund, the unconfirmed credit may have lowered a household row's spent (a categorized refund nets there), so of the
        // counted charges only those beyond the credit are sure to be held: the target's floor less them stays deducted (the cautious
        // reading; read as a payment's receipt, nothing more is held). The deduction is the larger of the two readings.
        // R36b (VERC-D24): the floor is the whole lower bound, max(minimum, over-limit) (3.8: the over-limit amount is part of what
        // the card must be paid back, and the balance it is read from already reflects the credit whatever its purpose), and a
        // beyond-minimum payment nets it as on the receipt reading. Under the limit the floor is the minimum, as before.
        const creditCents = heldCard ? 0 : Math.max(0, cents(bound.unconfirmedCredit) || 0);
        const floorCents = released ? Math.max(minCents, overLimitOf(card.id, card).cents) : cents(target.amount);
        // LANE-A2 (3.3(2), 3.8): an unlinked look-alike pending twin stays counted, but the floor is offset only by the amount
        // common to every resolution of the pair (the posted purchase once). This reading is never below the receipt reading
        // (the unconfirmed credit is never negative), so the deduction never falls below the posted-only reading.
        const commonKnown = Math.max(0, countedKnown - (heldCard ? 0 : card.lookalikeCents || 0));
        const refundDue = Math.max(0, floorCents - Math.max(0, commonKnown - creditCents));
        const refundLeft = refundDue - Math.min(beyondPaid, Math.max(0, refundDue - minCents));
        const refundReading = Math.max(0, refundLeft - (dueBound - nettedBound));
        // Never surer than its inputs (ChatGPT Stand-in, #1845): the target's own trust (an unavailable minimum stays
        // unavailable) and at best estimated, since the credit's purpose is unconfirmed.
        return { amount: (dueBound - nettedBound + refundReading) / 100, trust: weakest(target.trust, 'estimated'),
          reasons: [...new Set(['card-credit-purpose-unconfirmed'].concat(heldCard ? ['already-counted-unavailable'] : [], target.reasons))],
          target: high / 100, alreadyCounted: heldCard ? null : countedKnown / 100, beyondMinimumPaid: beyondPaid / 100,
          countedOffset: (Math.min(high, countedKnown) - refundReading) / 100, beyondNetted: nettedBound / 100 };
      }
      // A card with no evidence today: its known purchases are inside the Budget pot, held To confirm or not, and count there once.
      let counted = scoped(card.id) && !card.knownOnly ? null : card.chargesCounted || null;
      // A disputed return hides gross Spent. A separately settled current
      // minimum can still overlap independently budgeted posted purchases.
      if (counted?.amount === null && counted.reasons?.length === 1
          && counted.reasons[0] === 'card-movement-unconfirmed'
          && target.minimum > 0 && target.amount === target.minimum
          && minimumCovered && publication.role === 'current' && !hasUnassignedReversal) {
        const own = currentMinimumCards.get(split?.occurrencePaid)?.get(String(card.id));
        const source = published(card.id);
        if (own > 0 && source?.postedCoverage === 'complete-provider-response'
            && source.posted.some(row => row.kind === 'payment-return-conflict' && possibleReturns.has(row))
            && source.posted.every(row => row.kind === 'payment' || possibleReturns.has(row)
              // A separately funded charge contributes nothing to the
              // budget offset and cannot invalidate another purchase.
              || (row.kind === 'charge' && row.potFunded === true)
              || budgetedPurchases.has(row) || row.kind === 'refund')) {
          const offset = Math.min(own, netBudgetedPurchases(source));
          if (offset > 0) counted = { amount: offset / 100, trust: 'estimated' };
        }
      }
      // A no-feed card with its own unexpected row: the purchases the Budget pot already holds are not deducted again. Interest is not one.
      if (scoped(card.id) && published(card.id)?.manualStatement === true) counted = card.chargesCounted || null;
      const countedCents = card.id === 'heloc' ? 0 : counted && counted.amount !== null ? Math.max(0, cents(counted.amount) - uncounted(card.id)) : null;
      const beyond = beyondOf(card.id);
      const reasons = countedCents === null ? ['already-counted-unavailable'] : [];
      // Unknown new charges make the target a lower bound only: with a $0 minimum the arithmetic below would publish
      // that bound as a $0 deduction. Withhold the line's deduction (the total and the surplus terms follow it).
      // V4: a card whose shown balance is a known $0 dated inside this period owes nothing to repay, so its $0 is supported
      // (the arithmetic below, estimated): only an undated, stale, later-dated or unknown balance leaves the figure withheld.
      // V5: the $0 is known only as of its own date, so any row of this card in this period (posted or pending, any kind)
      // dated on or after that date is activity the zero cannot cover: the figure stays withheld. A same-day row counts as
      // after (a daily balance cannot say whether it includes that day's row).
      const zeroSource = published(card.id);
      const shownBalance = balanceOf(zeroSource, publication);
      const knownZeroBalance = shownBalance.amount === 0 && typeof shownBalance.asOf === 'string' && typeof publication.start === 'string'
        && shownBalance.asOf >= publication.start
        && shownBalance.reasons.every(r => r === 'manual-balance-before-as-of' || r === 'balance-cycle-unassessed-before-as-of')
        && [].concat(zeroSource.posted || [], zeroSource.pending || [])
          .every(row => row.date < shownBalance.asOf);
      if (publication.role === 'current' && card.id !== 'heloc' && countedCents === null && target.newCharges === null && cents(target.amount) === 0
        && !knownZeroBalance) {
        return { amount: null, trust: 'unavailable',
          reasons: [...new Set(['already-counted-unavailable', 'new-charges-unavailable'].concat(target.reasons))],
          target: target.amount, alreadyCounted: null, beyondMinimumPaid: null };
      }
      const minimumCents = Number.isFinite(target.minimum) ? Math.round(target.minimum * 100) : 0;
      // #1893 (Dale, #821 7287669800): "A savings tag on a purchase, with no payment yet moved to the card, does not reduce the
      // minimum." What the item's pot will pay (card.potFunded) is no cash need on this card, so the cash target is the largest
      // of the minimum, the charges the pot does not pay and the over-limit amount, and those pot-funded charges are not
      // "counted above" either (nothing above deducts them). The minimum therefore stays reserved until a payment has actually
      // reached the card. The published target is unchanged; potFundedOffset names the part of it the pot will pay.
      const potCents = card.id === 'heloc' || !card.potFunded || card.potFunded.amount === null ? 0 : (cents(card.potFunded.amount) || 0);
      let targetCents = cents(target.amount);
      // A goal tag alone is never payment. Only posted settlement can
      // remove the minimum floor already funded outside the Bills plan.
      const source = published(card.id);
      const outside = repaymentEvidence.get(source)?.outsideMinimum || 0;
      // A pot-funded charge (potCents) is not payment and never releases the minimum: only outside evidence does (FL-C).
      // CORE1-r4 R31 (CC1): a minimum settled before the period opened is released in full: it is not deducted again. The target
      // falls to the period's own charges and over-limit amount; unknown new charges keep the minimum (the cautious side).
      // Amendment 3.11 (pay-down cards): an early payment from Bills came off the period it left in, so only
      // the part that period really took off is released here; its saved close is never read as holding more than it does.
      const early = hasUnassignedReversal ? null : earlyPaidCards.get(split?.occurrencePaid)?.get(String(card.id));
      // An upcoming period has no charges yet, so there the target falls to 0 the same way.
      const newCharges = future ? 0 : target.newCharges;
      // The Savings part (`outside`) rests on its own name: a payment nobody named, or a row of an earlier period, does not touch it.
      const released = settledBefore === true && newCharges !== null ? Math.max(0, minimumCents - (early ? early.paid - early.counted : 0))
        : Math.min(minimumCents, (newCharges !== null ? early?.counted || 0 : 0) + (publication.role === 'current' && !hasUnassignedReversal
        && !(doubtedNowIds || []).some(id => String(id) === String(card.id)) && target.newCharges !== null
        ? Math.min(minimumCents, cents(proved?.amount) || 0, outside) : 0));
      if ((potCents > 0 || released > 0) && newCharges !== null) {
        targetCents = Math.max(minimumCents - released, Math.max(0, cents(newCharges) - potCents), overLimitOf(card.id, card).cents);
      }
      const potOffset = Math.max(0, cents(target.amount) - targetCents);
      // A debit already reflected by the issuer can't cover its remaining
      // minimum. Unpaid interest can still overlap that minimum. Only the
      // deduction uses this floor, leaving the card target intact.
      const paidCharges = repaymentEvidence.get(source)?.paidCharges;
      const issuerLeft = cents(source?.issuerPostedRemaining);
      // Pending purchases may enlarge the budget offset. They cannot
      // erase the posted interest already paid or reduce the minimum.
      const floor = issuerLeft > 0 && paidCharges?.paid > 0 && paidCharges.total <= cents(target.newCharges)
        && countedCents !== null && countedCents >= paidCharges.purchased
        && !potCents && !scoped(card.id) && !hasUnassignedReversal
        ? countedCents + (paidCharges.paid - paidCharges.purchased) + issuerLeft : 0;
      targetCents = Math.max(targetCents, floor);
      // LANE-A2 (3.3(2), 3.8; TL ruling Dec 20): an unlinked look-alike pending twin stays counted (Spent and the household
      // hold), but the minimum is offset only by the amount common to every resolution of the pair (the posted purchase once),
      // so the hold never falls below the posted-only reading. The charges term is unchanged.
      const lookalike = countedCents !== null && counted === card.chargesCounted ? card.lookalikeCents || 0 : 0;
      const minimumFloor = (potCents > 0 || released > 0) && newCharges !== null ? minimumCents - released : minimumCents;
      const due = Math.max(0, targetCents - (countedCents || 0),
        Math.min(targetCents, minimumFloor) - Math.max(0, (countedCents || 0) - lookalike));
      // Spending-card excess is measured after interest. Only a larger
      // over-limit requirement can still overlap that cash.
      const alreadyMet = split?.spendingExcess?.has(card.id)
        ? Math.max(minimumCents, cents(target.newCharges) || 0, floor) : null;
      const netted = Math.min(due, beyond, Math.max(0,
        alreadyMet === null ? due - minimumCents : targetCents - alreadyMet));
      const amount = due - netted;
      // The two parts of target − deduction, published so a reader can show them without subtracting totals (OD-033; desk,
      // Plan #6: no catch-all offset): countedOffset = min(target, alreadyCounted) (3.8: the minimum included);
      // beyondNetted = the part of the cash paid beyond the minimum netted here.
      // target − countedOffset − beyondNetted = amount, per line.
      const offset = targetCents - due;
      return { amount: amount / 100,
        trust: weakest(target.trust, countedCents === null ? 'estimated' : card.id === 'heloc' ? target.trust : counted.trust),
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
      const targetCents = target.amount === null ? null : cents(target.amount);
      // Named debits still show what was sent. An unidentified return leaves repayment progress unresolved.
      const progress = hasUnassignedReversal && targetOpen
        ? { amount: null, trust: 'unavailable', reasons: [...new Set(paidToward.reasons.concat('payment-direction-unresolved'))] }
        : paidToward;
      // Keep the ordinary paid-back display. Only a confirmed minimum payment on a posted receipt pair
      // retires the carry. An allocation to new purchases cannot retire more than the new part of the target.
      const newTargetCents = !carry || target.amount === null || carry.cents === null ? 0
        : Math.max(0, cents(target.amount) - carry.cents);
      // A reversed occurrence keeps its repayment unknown, except when the surviving payments leave exactly what Bills still
      // shows due on it: the reversal then cancelled one known payment, and what was paid back is known.
      const reopened = split?.occurrencePaid?.get(card.id);
      const agreed = cents(minimum.amount) !== null && cents(progress.amount) !== null
        && Math.max(0, cents(minimum.amount) - cents(progress.amount))
          === reopenedRemainders.get(split?.occurrencePaid)?.get(String(card.id));
      const returned = paymentAtRisk(published(card.id)) || (reopened?.reversed === true && !agreed);
      const repaymentProgress = returned ? withheldPaid(['card-movement-unconfirmed'])
        : carry && !hasUnassignedReversal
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
      // A supported $0 minimum proves a $0 remainder on that minimum whatever the (unknown) repayment: nothing is due
      // on a $0 minimum, so the remainder is a proved zero at the minimum's own trust, never an estimated zero and
      // never withheld for want of a paid figure. An absent minimum (amount null) is not supported and never proves this.
      const zeroMinimumProved = towardCents === null && targetCents === 0 && cents(minimum.amount) === 0
        && ['calculated', 'estimated'].includes(minimum.trust) && !chargesUnavailable && !overLimitUnknown;
      // The same lower-bound gap at exactly $0: where new charges (or the over-limit amount) are unknown, the target is
      // only a lower bound, so paid >= that bound floors the remainder to $0 without establishing that nothing is owing.
      // Withhold it (unknown), never publish an estimated $0. A missing feed establishes neither $0 spent nor $0 owing.
      const remainderUnavailable = !zeroMinimumProved && (remainderCents === null || unknownZeroTarget
        || ((chargesUnavailable || overLimitUnknown) && remainderCents === 0)
        || ((chargesUnavailable || overLimitUnknown) && remainderCents > 0 && remainderCents < 50));
      const coverageReasons = [...new Set((targetCents === null ? target.reasons : [])
        .concat(issuerUnknown ? ['issuer-minimum-coverage-unavailable'] : [], towardCents === null ? repaymentProgress.reasons : [], chargesUnavailable ? ['new-charges-unavailable'] : [], overLimitReasons))];
      // Disclose only the part of the proved carry that the existing
      // allocation has not retired. This never feeds either repayment total.
      if (!remainderUnavailable && !hasUnassignedReversal && !scoped(card.id)
          && Number.isSafeInteger(carry?.cents) && Number.isSafeInteger(carry?.settledCents)
          && carry.cents > carry.settledCents) {
        target = { ...target, priorPurchaseRemaining: (carry.cents - carry.settledCents) / 100 };
      }
      // The target above holds earlier purchases plus this period's own minimum. On the card's sheet a card owes the larger of its
      // unpaid purchases and what is left of its minimum, never both (amendment 3.8): the same payments against that larger total.
      // Published beside the amount only where the two differ, so it goes when a newer reading replaces the figure. Nothing else reads it.
      const chargedCents = cents(baseTarget.newCharges);
      const onceCents = carry && remainderCents !== null && chargedCents !== null && !returned && !hasUnassignedReversal
        ? Math.max(cents(baseTarget.amount), carry.cents + chargedCents) : null;
      const owingCents = onceCents === null ? null : Math.max(0, cents(issuerRemaining) || 0, onceCents - carry.settledCents
        - Math.min(Math.max(0, onceCents - Math.max(carry.cents, carry.settledCents)), carry.currentPurchaseSettledCents));
      const stillToPayBack = zeroMinimumProved
        ? { amount: 0, trust: minimum.trust, reasons: [] }
        : remainderUnavailable
        ? { amount: null, trust: 'unavailable', reasons: coverageReasons }
        : { amount: remainderCents / 100, trust: weakest(target.trust, repaymentProgress.trust), reasons: [],
          ...(owingCents !== null && owingCents < remainderCents ? { owing: owingCents / 100 } : {}) };
      // A lower-bound target can show the target is not yet covered, never that it is.
      const targetCovered = remainderUnavailable || chargesUnavailable || (overLimitUnknown && !(towardCents < targetCents))
        ? { value: 'unknown', trust: 'unavailable', reasons: coverageReasons.slice() }
        : { value: targetCents > 0 && (zeroMinimumProved || remainderCents === 0),
          trust: zeroMinimumProved ? minimum.trust : weakest(target.trust, repaymentProgress.trust), reasons: [] };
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
      const upcomingProof = future && occurrencePaid && !ledgerOnly.has(occurrencePaid) && !unconfirmedCards.has(String(card.id)) && !hasUnassignedReversal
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
      // capped by its issuer remainder. CORE1-r4 R36 (3.8): the spill it
      // cancelled is gone; deductionOf no longer reads this argument.
      // CORE1-r4 R31 (CC1): this card's minimum was settled before the period opened (earlyMinimumPayments' guarded set), the
      // coverage reads that same occurrence proof, and nothing holds the card. Cards only (not the HELOC). The upcoming period where the
      // minimum is due reads the same: money counts in the period it leaves, not in the later one.
      const settledBefore = (upcomingProof || (publication.role === 'current' && !future)) && card.id !== 'heloc' && covered === true
        && coveragePaid !== postedMinimum && !!occurrencePaid && occurrencePaid.reversed !== true
        && !scoped(card.id) && !hasUnassignedReversal
        && settledBeforeCards.get(split?.occurrencePaid)?.has(String(card.id)) === true;
      // What earlier periods already paid of it, whoever paid and whether it was all or a part: the row asks only for the rest.
      // Only what the bill counts as paid too, and never a payment that was taken back since.
      const paidBefore = hasUnassignedReversal || !(cents(occurrencePaid?.amount) > 0) || coveragePaid.reasons.includes('payment-direction-unresolved') ? 0
        : earlyPaidCards.get(split?.occurrencePaid)?.get(String(card.id))?.paid || 0;
      // CROSS-1-P (3.1-1, 3.8; D165): a card with no evidence today takes what its known rows and its known minimum take on a working
      // day: the larger of the two, less the charges already counted above, estimated. Never its carried balance, and never a blank
      // for the other cards.
      const knownRows = publication.role === 'current' ? card.knownRows : null;
      const proven = deductionOf(knownRows || card, knownRows ? targetOf(knownRows, split?.displayOnly ? noMinimumSplit() : minimum) : baseTarget,
        coveragePaid !== postedMinimum && occurrencePaid?.reversed !== true ? minimumPaid : null, covered === true, minimumPaid, settledBefore);
      const baseDeduction = !knownRows ? proven : { ...proven, trust: weakest(proven.trust, 'estimated'),
        reasons: [...new Set(['already-counted-unavailable'].concat(baseTarget.reasons, proven.reasons))] };
      // Carried purchases were already reserved in their earlier period.
      const deduction = carry && target.priorPurchaseRepayment != null
        ? { ...baseDeduction, target: target.amount, priorPurchaseOffset: (cents(target.amount) - cents(baseTarget.amount)) / 100 }
        : baseDeduction;
      const { paidPosted, chargesCounted, creditBound, knownSpent, potFunded, lookalikeCents, knownRows: internalRows, ...shown } = card;
      // A hand-entered-statement card has no transaction feed of its own (the publication's own flag, passed through unchanged):
      // its spending is never observed, so the Credit head leaves it out and its row shows the minimum, never a spent figure.
      // Keep the full posted payment even when progress stops at this
      // period's purchases. The transaction list shows the whole debit.
      const postedSent = !scoped(card.id) ? published(card.id)?.payerPaid : null;
      const postedPaymentSent = postedPaymentFigure(publication, postedSent);
      if (postedPaymentSent && card.id === 'heloc') shownDebits.set(postedPaymentSent, (repaymentEvidence.get(published('heloc'))?.debits || []).map(row => row.ref));
      const displayProof = {};
      // CORE1-r4 (amendment 3.3): an unassigned card credit of unknown purpose is ignored by the row until identified.
      const repaymentHeld = returned || scoped(card.id)
        || (!postedPaymentSent && unconfirmedPayments.some(row => row.silentDestination !== true && doubtsCard(row, card.id)));
      const currentRepayment = currentPurchaseRepayment(published(card.id), publication, spent,
        repaymentHeld, unconfirmedPayments.some(row => doubtsCard(row, card.id)), displayProof);
      // CORE1-r4 R5 (amendment 3.3(2): an unknown-purpose card credit is ignored until identified and blanks nothing; REPRO3 RC2,
      // RC3). Display only, current period only: where that credit is the only thing withholding this card's Spent, the row prints
      // Spent and the current-purchase repayment read as if the credit were absent (displaySpent, displayRepayment). The published
      // spent, paid, net, target, deduction (its creditBound), minimums, coverage and release are unchanged; nothing else reads these.
      const creditIgnoredCents = card.creditBound ? cents(card.creditBound.creditIgnoredSpent) : null;
      const displaySpent = publication.role === 'current' && !future && card.id !== 'heloc' && creditIgnoredCents !== null && creditIgnoredCents >= 0
        ? { amount: creditIgnoredCents / 100, trust: 'estimated', reasons: ['card-credit-purpose-unconfirmed'] } : null;
      const displayRepayment = displaySpent && cents(currentRepayment.amount) === null
        ? currentPurchaseRepayment(published(card.id), publication, displaySpent, repaymentHeld,
          unconfirmedPayments.some(row => doubtsCard(row, card.id)), displayProof, true) : null;
      let rowPayment = returned ? repaymentProgress : paidToward;
      // A complete zero-repayment reading already checks the card feed, Bills review and unassigned payments.
      // Reuse that proof for a row whose payer walk only counted zero or found no confirmed debit.
      if (card.id !== 'heloc' && rowPayment.amount === 0 && rowPayment.trust === 'estimated'
          && currentRepayment.amount !== 0 && rowPayment.reasons.some(reason =>
            reason === 'no-confirmed-paying-side-payments' || reason === 'paid-unavailable-counted-as-zero')) {
        const reasons = rowPayment.reasons.filter(reason => reason !== 'paid-unavailable-counted-as-zero');
        const withheld = withheldPaid(['repayment-zero-unproved', ...reasons]);
        creditAccountingPayments.set(withheld, rowPayment);
        rowPayment = withheld;
      }
      const line = { ...shown, ...(postedPaymentSent ? { postedPaymentSent } : {}), ...(published(card.id)?.manualStatement === true ? { noFeed: true } : {}), balance, minimum, target, deduction,
        paidToward: rowPayment, paidBack: rowPayment, stillToPayBack, targetCovered, status, ...(status === null ? { statusReasons: future ? [] : reasons } : {}), toGo,
        ...(minimum.amount > 0 && (card.id === 'heloc' || !spent?.amount || postedIssuerRemainder > 0)
          ? { minimumRemainder: currentPurchaseRemainder(minimum, minimumPaid) }
          : cents(minimum.amount) === 0 && ['calculated', 'estimated'].includes(minimum.trust)
          // A supported $0 minimum proves a $0 remainder on the minimum (the field the sheet reads for Still owing),
          // whatever the repayment figure: nothing is due on a $0 minimum. An absent minimum publishes no remainder.
          ? { minimumRemainder: { amount: 0, trust: minimum.trust, reasons: [] } } : {}),
        // The row may show the full posted payment beside spending.
        // Never let its excess pay another card or reduce the purchase
        // remainder below zero. Keep unresolved receipts out of this pair.
        ...(publication.role === 'current' && !future
          && occurrencePaid?.reversed !== true && postedPaymentSent?.trust === 'calculated'
          && cents(spent.amount) > 0 && cents(currentRepayment.amount) === cents(spent.amount)
          && cents(postedPaymentSent.amount) > cents(spent.amount)
          && ((displayProof.wholePayment && cents(paidPosted?.amount) === cents(postedPaymentSent.amount))
            || beyondOf(card.id) > 0 || (minimumPaid.trust === 'calculated'
            && cents(minimumPaid.amount) === cents(postedPaymentSent.amount)))
          ? { paymentAboveSpending: postedPaymentSent } : {}),
        // SEAM1-r5 (Manual p.5, p.11, p.17; TL4): the displayed paid back of every card whose payments this period are all
        // confirmed to it, whether or not the allocation is proved. Never under a hold. CORE1-r4 (amendment 3.3): an
        // unassigned card credit of unknown purpose no longer withholds it.
        ...(publication.role === 'current' && !future
          && occurrencePaid?.reversed !== true && displayProof.paymentTotal
          ? { confirmedPaymentTotal: displayProof.paymentTotal } : {}),
        currentPurchaseRepayment: currentRepayment,
        // The paid side keeps its own field: every payment the row already prints, never capped at the known purchases.
        ...(displaySpent ? { displaySpent } : knownSpent && publication.role === 'current' && !future && card.id !== 'heloc' ? { displaySpent: knownSpent } : {}),
        ...(displayRepayment && cents(displayRepayment.amount) !== null ? { displayRepayment } : {}),
        ...(card.id !== 'heloc' ? { currentPurchaseRemainder: currentPurchaseRemainder(spent, currentRepayment) } : {}),
        minimumCovered: { value: covered,
          trust: covered === 'unknown' ? 'unavailable' : weakest(coveragePaid.trust, minimum.trust),
          reasons: covered === 'unknown' ? [...new Set(coveragePaid.reasons.concat(minimum.reasons,
            issuerUnknown ? ['issuer-minimum-coverage-unavailable'] : []))] : [] }, minimumPaid,
        ...(settledBefore ? { minimumSettledBeforePeriod: true } : {}), ...(paidBefore > 0 ? { minimumPaidBefore: paidBefore / 100 } : {}) };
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
      // Uncapped payer accounting for due minimums, including the HELOC.
      const payments = dueLines.map(line => creditAccountingPayment(line.paidToward));
      const unseen = payments.filter(figure => figure.amount === null);
      totals.minimumsPaid = unseen.length
        ? { amount: null, trust: 'unavailable', reasons: [...new Set(['paid-unavailable'].concat(unseen.flatMap(figure => figure.reasons.filter(r => r !== 'paid-unavailable'))))] }
        : { amount: payments.reduce((sum, figure) => sum + cents(figure.amount), 0) / 100,
          trust: payments.length ? weakest(...payments.map(figure => figure.trust)) : splitTrust,
          reasons: [...new Set(payments.flatMap(figure => figure.reasons))] };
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
    // CORE1-r4 R5: the current period's lines carry which published field each row prints (creditDisplay); earlier and later
    // periods are not stamped and keep their rows, head and saved history as they are.
    if (publication.role === 'current' && !future) lines.forEach(stampCreditDisplay);
    Object.assign(totals, creditHeadTotals(lines, unconfirmedPayments));
    const credit = { lines, totals, unconfirmedPayments };
    // Gross posted cash sent is not applied repayment. Only the payer walk
    // owns these distinct debits. Never sum card receipts or pending copies.
    const partial = totals.currentSubtotal;
    const outsidePair = totals.currentRepaid?.amount == null && lines.some(line => line.id !== 'heloc' && line.postedPaymentSent?.amount > 0
      && !partial?.ids?.includes(line.id));
    if (publication.role === 'current' && (unconfirmedPayments.length || outsidePair)
        && unconfirmedPayments.every(p => !p.reason && cents(p.amount) > 0)) {
      const payers = publication.cards.filter(c => c.id !== 'heloc');
      if (payers.length && payers.every(c => postedPaymentFigure(publication, c.payerPaid)
          || (c.payerPaid?.amount === 0 && c.payerPaid.reasons?.includes('no-confirmed-paying-side-payments')))) {
        const unassigned = unconfirmedPayments.reduce((n,p) => n + cents(p.amount), 0);
        const sent = payers.reduce((n,c) => n + cents(c.payerPaid.amount), unassigned);
        if (Number.isSafeInteger(sent)) credit.postedSent = { amount: sent / 100, unassigned: unassigned / 100 };
      }
    }
    // CR1: the qualified unassigned total, published independently of postedSent's stricter
    // gate, so the unassigned detail stays visible even when postedSent is suppressed
    // (PW3 C14/C15). Positive unconfirmed payments only; a reversal never counts as paid.
    // The postedSent identity above (amount = Sigma payerPaid + Sigma unconfirmedPayments)
    // is unchanged whenever postedSent is published.
    const unassignedTotal = unconfirmedPayments.reduce((sum, payment) =>
      sum + (cents(payment?.amount) > 0 ? cents(payment.amount) : 0), 0);
    credit.unassignedConfirmed = { amount: unassignedTotal / 100, trust: unassignedTotal ? 'estimated' : 'calculated', reasons: [] };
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
      || (creditAccountingPayment(line.paidBack)?.amount !== 0 && line.target.reasons?.includes('over-limit-payments-unproven') === true);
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

  // CORE1-r4 R5 (REPRO3 RC1, RC2, RC3, RC5; Manual p.17: the heading sums its rows): THE ONE RULE for which published figure a
  // Credit card row PRINTS as its paid and spent sides. The row, the sheet, the Credit heading and the waterfall Credit line all read
  // it (as the line's creditDisplay keys), so the heading sums the printed rows. Display only: no allocation, deduction, minimum,
  // coverage, target, carry or release reads it, and printing a figure never marks a minimum paid or releases anything.
  // Each default is the coordinator's CONSERVATIVE DEFAULT PENDING THE TECH LEAD (WIP-6.md), switchable here and only here.
  const CREDIT_DISPLAY_DEFAULTS = Object.freeze({
    // Q1 (default pending TL): where the current-purchase figure (OD-028) is withheld, print Forecast's own paidBack (the posted
    // paying-side payments to this card) only when it carries no reason at all: never a pending, unresolved-direction,
    // destination-unconfirmed (another receipt may belong to this card) or unavailable one. OD-028 stays everywhere else.
    paidBackWhereWithheld: true,
    // Q4 (default pending TL): a no-feed card with no published spending prints its posted payment sent (calculated, posted only)
    // as its paid side; with a minimum due its row keeps "Minimum $X" (stack-credit.js minimumOnlyRow).
    noFeedPostedSent: true,
  });
  // Forecast's own unavailable markers on a repayment: a $0 carrying one is no amount (the row's rule, stack-credit.js paidAmount).
  const DISPLAY_PLACEHOLDER_ZERO = ['paid-unavailable', 'paid-unavailable-counted-as-zero', 'new-charges-unavailable',
    'paying-side-coverage-incomplete', 'paying-account-not-observed'];
  const displayAmount = figure => (!figure || typeof figure !== 'object' || cents(figure.amount) === null
    || (figure.amount === 0 && Array.isArray(figure.reasons) && figure.reasons.some(reason => DISPLAY_PLACEHOLDER_ZERO.includes(reason)))
    ? null : figure.amount);
  // A payment with no card puts one of these reasons on every card's figure: the doubt is that payment's, not the card's.
  const NO_CARD_DOUBT = ['card-payment-destination-unconfirmed', 'card-payment-destination-conflict'];
  function creditDisplayKeys(line) {
    if (!line || line.id === 'heloc' || line.state === 'not-a-spend-card') return null;
    // OD-028 (the incumbent order): the confirmed payment total, a payment above spending, else the current-purchase repayment.
    const incumbent = line.confirmedPaymentTotal ? 'confirmedPaymentTotal' : line.paymentAboveSpending ? 'paymentAboveSpending' : 'currentPurchaseRepayment';
    const spent = cents(line.spent?.amount) === null && line.displaySpent && cents(line.displaySpent.amount) !== null ? 'displaySpent' : 'spent';
    let paid = incumbent;
    if (displayAmount(line[incumbent]) === null) {
      const sent = line.postedPaymentSent, back = line.paidBack;
      // displayRepayment is the part of the payments that went to purchases: 0 when the minimum took it all. Where Forecast publishes the
      // money sent to this card without a doubt (OD-043), the row prints that.
      if (displayAmount(line.displayRepayment) !== null) paid = displayAmount(back) > line.displayRepayment.amount
        && ['calculated', 'estimated'].includes(back.trust) && Array.isArray(back.reasons) && !back.reasons.length ? 'paidBack' : 'displayRepayment';
      else if (CREDIT_DISPLAY_DEFAULTS.noFeedPostedSent && line.noFeed === true && cents(line.spent?.amount) === null
        && cents(sent?.amount) > 0 && sent.trust === 'calculated' && Array.isArray(sent.reasons) && !sent.reasons.length) paid = 'postedPaymentSent';
      else if (CREDIT_DISPLAY_DEFAULTS.paidBackWhereWithheld && line.activityObservedAt == null && displayAmount(back) !== null
        && back.amount >= 0 && ['calculated', 'estimated'].includes(back.trust) && Array.isArray(back.reasons)
        && back.reasons.every(reason => NO_CARD_DOUBT.includes(reason))) paid = 'paidBack';
    }
    // A payment that names this card counts from the day the bank shows it, pending too (OD-056, OD-089). Print only: the minimum stays
    // unpaid until it posts (OD-088), and nothing that decides money reads this.
    const own = Array.isArray(line.paidBack?.reasons) ? line.paidBack.reasons.filter(reason => !NO_CARD_DOUBT.includes(reason)) : [];
    if (own.length === 1 && own[0] === 'includes-pending' && ['calculated', 'estimated'].includes(line.paidBack.trust)
      && displayAmount(line.paidBack) > (displayAmount(line[paid]) ?? 0)) paid = 'paidBack';
    // The card's own feed being late says nothing about the payments: they are read on the paying side, today. The row prints them all,
    // never the part a late feed lets be matched to purchases.
    if (line.activityObservedAt != null && ['calculated', 'estimated'].includes(line.paidBack?.trust) && Array.isArray(line.paidBack.reasons)
      && line.paidBack.reasons.every(reason => NO_CARD_DOUBT.includes(reason)) && displayAmount(line.paidBack) > (displayAmount(line[paid]) ?? 0)) paid = 'paidBack';
    return { paid, spent };
  }
  function stampCreditDisplay(line) {
    const keys = creditDisplayKeys(line);
    if (keys) line.creditDisplay = keys;
  }
  const R5_FALLBACK_PAID = new Set(['displayRepayment', 'postedPaymentSent', 'paidBack']);
  function creditHeadTotals(lines, unconfirmedPayments, partialOnly = false) {
    // CORE1-r4 R5: re-read the printed figures of the lines already stamped (the current period's), after any rewrite of a line.
    (lines || []).forEach(line => { if (line && line.creditDisplay) stampCreditDisplay(line); });
    const printedFallback = line => {
      const key = line?.creditDisplay?.paid;
      return key && R5_FALLBACK_PAID.has(key) && displayAmount(line[key]) !== null ? { amount: line[key].amount, trust: line[key].trust } : null;
    };
    const printedSpent = line => (line?.creditDisplay?.spent === 'displaySpent' ? line.displaySpent : line?.spent);
    const out = {};
    // Header paid-back and target cover the exact same set of cards (open targets, matching the Stack's Credit deduction).
    // A quiet zero-target row with no open target does not enter either total.
    const coverageLines = lines.filter(hasOpenCreditTarget);
    const payments = coverageLines.map(line => creditAccountingPayment(line.paidBack));
    // Amendments 3.1-1 and 3.6(b): where every card with something to pay back shows a dash, the zeros behind them are no total.
    const dashed = coverageLines.filter(line => line.paidBack.amount === null).map(line => line.paidBack);
    const unseenPaid = dashed.length && dashed.length === coverageLines.length ? dashed : payments.filter(figure => figure.amount === null);
    // An unidentified return withholds the paid side even with nothing to pay back, as it withholds minimumsPaid.
    // CORE1-r4 (amendment 3.3): this totals.paidBack and minimumsPaidCapped only. The heading's display totals below ignore an
    // unassigned card credit of unknown purpose until it is identified.
    const reversalHeld = (unconfirmedPayments || []).some(payment => payment.amount < 0);
    out.paidBack = unseenPaid.length || reversalHeld
      ? { amount: null, trust: 'unavailable',
        reasons: [...new Set(unseenPaid.flatMap(figure => figure.reasons).concat(reversalHeld ? ['payment-direction-unresolved'] : []))] }
      : { amount: payments.reduce((sum, figure) => sum + cents(figure.amount), 0) / 100,
        trust: payments.length ? weakest(...payments.map(figure => figure.trust)) : weakest(...lines.map(line => line.target.trust)),
        reasons: [...new Set(payments.flatMap(figure => figure.reasons))], ...(dashed.length ? { partial: true } : {}) };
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
      && !(line.spent.reasons || []).length && line.cardActivityHold !== true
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
    // CR1 combined head pair (owner direction): per-side SUPPORTED sums over the same listed
    // roster, so the head can show "$paid / —" or "— / $spent" instead of nothing when one
    // half is unknown. Qualified confirmed UNASSIGNED payments (positive unconfirmedPayments;
    // an unidentified reversal withholds) count ONCE here, in the combined paid only: never
    // in a named card's repaid figure and never toward a minimum. The whole-withhold fields
    // above (currentSpent/currentRepaid) are unchanged for every other consumer.
    const unassignedCents = (unconfirmedPayments || []).reduce((sum, payment) =>
      sum + (payment && cents(payment.amount) > 0 ? cents(payment.amount) : 0), 0);
    // CORE1-r4 R5 (RC2): the combined (display) spent side sums the spent each row prints.
    const spentKnown = listedCards.filter(line => cents(printedSpent(line)?.amount) !== null);
    // Spent side: the supported part only (a subtotal over the cards whose spend is known),
    // marked partial when any listed card's spend is unknown; null only when none is known.
    out.combinedSpent = !spentKnown.length
      ? { amount: null, trust: 'unavailable', reasons: [...new Set(listedCards.flatMap(line => line.spent?.reasons || []))] }
      : { amount: spentKnown.reduce((sum, line) => sum + cents(printedSpent(line).amount), 0) / 100,
          trust: weakest(...spentKnown.map(line => printedSpent(line).trust)), reasons: [],
          ...(spentKnown.length !== listedCards.length ? { partial: true } : {}) };
    // SEAM1-r4 (Manual p.5, p.17; TL3): the headline sums the rows. A row whose allocation is unproved but whose every payment
    // this period is confirmed to it shows that payment total (confirmedPaymentTotal); it joins the combined paid back here
    // and nowhere else (currentRepaid, currentPaidBack and the subtotal keep the allocation figures).
    // SEAM1-r5 (TL4): a row's payment total takes precedence over its allocation figure (the row shows the total).
    const totalOf = line => cents(line.confirmedPaymentTotal?.amount) > 0 && ['calculated', 'estimated'].includes(line.confirmedPaymentTotal.trust)
      ? { amount: line.confirmedPaymentTotal.amount, trust: line.confirmedPaymentTotal.trust, paymentTotal: true } : null;
    // CORE1-r4 R5 (RC1; the heading sums its rows): where a row's current-purchase figure is withheld, the combined head reads the
    // figure that row prints (creditDisplay), never another.
    const rowPaidOf = line => totalOf(line) || (cents(line.currentPurchaseRepayment?.amount) !== null ? repaidOf(line)
      : printedFallback(line) || repaidOf(line));
    const repaidKnown = listedCards.filter(line => rowPaidOf(line));
    const repaidMissing = listedCards.filter(line => !rowPaidOf(line));
    // SEAM1-r3 fix 2 (Amendment 3.1-1): a partly known total is a labelled Subtotal (partial), as the spent side is.
    // CORE1-r3 ruling (iii): the heading agrees with its rows and never dashes while they print; a partial $0 prints $0.
    // CORE1-r4 R8 (TL decision 2): a no-feed card (not on the roster above: its spending is not published) whose row prints its
    // posted payment sent (creditDisplay, Q4) adds that printed figure to the paid side here, and nothing to the spent side.
    // Display only: currentRepaid, currentPaidBack, the subtotal and every deduction, minimum and release stay as they are.
    const noFeedPaid = lines.filter(line => line && line.id !== 'heloc' && line.noFeed === true && cents(line.spent?.amount) === null
      && line.creditDisplay?.paid === 'postedPaymentSent' && displayAmount(line.postedPaymentSent) !== null);
    const noFeedCents = noFeedPaid.reduce((sum, line) => sum + cents(line.postedPaymentSent.amount), 0);
    const knownRepaidCents = repaidKnown.reduce((sum, line) => sum + cents(rowPaidOf(line).amount), 0) + unassignedCents + noFeedCents;
    const paymentTotals = repaidKnown.some(line => rowPaidOf(line).paymentTotal === true);
    out.combinedRepaid = (!listedCards.length && !noFeedPaid.length) || (!repaidKnown.length && !unassignedCents && !noFeedPaid.length)
      ? { amount: null, trust: 'unavailable', reasons: [...new Set(repaidMissing.flatMap(line => line.currentPurchaseRepayment?.reasons || []))] }
      : { amount: knownRepaidCents / 100,
          trust: repaidKnown.length || noFeedPaid.length ? weakest(...repaidKnown.map(line => rowPaidOf(line).trust),
            ...noFeedPaid.map(line => line.postedPaymentSent.trust), ...(unassignedCents ? ['estimated'] : []))
            : 'estimated', reasons: [], ...(repaidMissing.length ? { partial: true } : {}), ...(paymentTotals ? { paymentTotals: true } : {}),
          ...(noFeedCents > 0 ? { noFeedPaid: true } : {}) };
    // Keep rounded payments visible once all purchases on this roster
    // are covered. Otherwise show only what each card actually applied.
    const shown = line => line.paymentAboveSpending || repaidOf(line);
    const owing = new Set(listedCards.filter(line => !missing.includes(line)
      && cents(repaidOf(line).amount) < cents(line.spent.amount)));
    if (!missing.length && listedCards.some(totalOf)) {
      // SEAM1-r5 (TL4): a complete headline shows the sum of the rows as displayed (payment totals included). Display only:
      // currentRepaid stays the allocation figure that every other consumer reads.
      out.currentPaidBack = sumOf('confirmedPaymentTotal', line => totalOf(line) || line.paymentAboveSpending || repaidOf(line));
    } else if (!missing.length && !owing.size && listedCards.some(line => line.paymentAboveSpending)) {
      out.currentPaidBack = sumOf('paymentAboveSpending', shown);
    }
    // A partial result's display-only subtotal (owner, Dale, 2026-12-11, #821 7636553906; Dot's FINISH #2307 7636657465): when the head
    // above is withheld because some listed cards lack a figure, the cards that DO have a fresh, complete repaid/spent pair are summed
    // over one roster, both sides, and published beside their ids so the page can say which cards it covers. A held card, a retained
    // (last-known) line, a card missing either figure, an unidentified reversal and an empty roster never enter it: the field is then null.
    // It never replaces currentSpent/currentRepaid, and nothing but the Credit head's own display reads it.
    const subtotalCards = listedCards.filter(line => !missing.includes(line) && line.cardActivityHold !== true && !line.activityObservedAt);
    const subtotalPayment = subtotalCards.some(line => owing.has(line)) ? repaidOf : shown;
    out.currentSubtotal = (missing.length || partialOnly) && subtotalCards.length
      ? { ids: subtotalCards.map(line => line.id),
        spent: { amount: subtotalCards.reduce((sum, line) => sum + cents(line.spent.amount), 0) / 100, trust: weakest(...subtotalCards.map(line => line.spent.trust)) },
        repaid: { amount: subtotalCards.reduce((sum, line) => sum + cents(subtotalPayment(line).amount), 0) / 100, trust: weakest(...subtotalCards.map(line => subtotalPayment(line).trust)) } }
      : null;
    return out;
  }
  // A card whose own activity is To confirm (cardPurchaseCoverage.unconfirmedCards) stays held in every period. There is no
  // release here: a hold clears only through the existing rules (an interest marker or category, or the existing posted evidence).
  // With `start` (doubtedNowIds): not a card whose rows To confirm all fall in periods before it. An undated row or an open carry counts.
  const heldCardIds = (unconfirmedCards, start = null) => {
    const held = (Array.isArray(unconfirmedCards) ? unconfirmedCards : []).filter(card => card
      && !(start && card.carried === false && card.periods.every(from => from < start))), ids = held.map(card => card.cardId);
    heldForPurchase.set(ids, new Set(held.filter(card => String(card.codes) === 'coverage-pay-down-card-activity-unexpected').map(card => String(card.cardId))));
    return ids;
  };
  // Each credit row shows only paid / total. The header adds those rows.
  // The ONE row model the Credit stack and the Income-list dropdown both print (neither decides the form):
  //   paid  = the paid figure the row already prints (creditDisplay.paid; the HELOC and a not-a-spend line their paidBack): the
  //           confirmed payments to the card this period, no cap (ruling 1). None known: $0 (amendment 3.6). An unproved BANK-SIDE
  //           payment: $0 (CORE1-r4 R31: ruling 6 revised under amendment 3.6; no dash).
  //   total = max(the period's purchases (the printed spent), the period's minimum) (ruling 1); a covered minimum counts whether or
  //           not it was paid this period (ruling 2); a withheld or absent minimum counts 0 (ruling 4, amendment 3.6); unknown
  //           purchases count 0 (owner: nothing known reads "$0 / $0"). The HELOC: its supported minimum, else 0.
  //   A held card keeps its own figures (paid as printed; total its spent, its proved $0); an unknown side is $0 (R31, ruling 6 revised; HELD_ROW_UNKNOWN).
  //   CORE1-r4 R31: a minimum settled before the period opened counts 0 (TL: ruling 2 replaced; SETTLED_BEFORE_PERIOD_ROW).
  //   rowsLeft = what is left to pay on the rows, card by card (creditRowsLeft).
  //   rowTotals = the sum of the rows' known figures, and on the paid side the unnamed payments once (Amendment 3.1-3; R31: no side is ever null for the current period); it need not equal the Credit
  //           deduction (ruling 3). Display only: no deduction, Surplus, minimum or saved figure reads any of it.
  // CORE1-r4 R31 (TL, 2026-12-18: C8 ruling 2 replaced): a minimum settled before the period opened (minimumSettledBeforePeriod)
  // with no payment this period owes nothing this period: its row reads "$0 / $0" and adds nothing to the header ('zero').
  // The owner may object: 'minimum' restores ruling 2 as first sealed ("$0 / <minimum>"). The deduction does not read this switch.
  const SETTLED_BEFORE_PERIOD_ROW = 'zero';
  // CORE1-r4 R31 (TL, 2026-12-18: C8 ruling 6 revised, no dash anywhere in a current-period Credit row or header): a held card's
  // unknown side prints $0 ('zero'). 'dash' restores R29's held dashes (SEAM1 realshape: "held card rows never show a paid-back figure").
  const HELD_ROW_UNKNOWN = 'zero';
  const ROW_TRUST = ['calculated', 'verified', 'estimated'];
  const ROW_PLACEHOLDER = ['paid-unavailable', 'paid-unavailable-counted-as-zero', 'new-charges-unavailable',
    'paying-side-coverage-incomplete', 'paying-account-not-observed'];
  const rowAmount = f => (f && typeof f === 'object' && typeof f.amount === 'number' && Number.isFinite(f.amount) ? f.amount : null);
  const rowPaid = f => (f && f.amount === 0 && Array.isArray(f.reasons) && f.reasons.some(r => ROW_PLACEHOLDER.includes(r)) ? null : rowAmount(f));
  const rowPaidKey = line => line.creditDisplay?.paid
    || (line.confirmedPaymentTotal ? 'confirmedPaymentTotal' : line.paymentAboveSpending ? 'paymentAboveSpending' : 'currentPurchaseRepayment');
  function creditRowOf(line) {
    const held = line.cardActivityHold === true;
    const minimum = rowAmount(line.minimum);
    const minimumDue = minimum !== null && minimum > 0
      && !(line.minimumSettledBeforePeriod === true && SETTLED_BEFORE_PERIOD_ROW === 'zero')
      ? Math.max(0, Math.round((minimum - (line.minimumPaidBefore || 0)) * 100) / 100) : 0;
    // CORE1-r4 R31 (ruling 6 revised): an unknown side, an unproved bank-side payment's included, prints $0, never a dash.
    const orZero = v => (v !== null ? v : 0);
    if (line.id === 'heloc') {
      const supported = line.minimum && ROW_TRUST.includes(line.minimum.trust) ? minimum : null;
      return { paid: orZero(rowPaid(line.paidBack)), total: supported !== null && supported > 0 ? supported : 0, held: false, exact: false };
    }
    if (line.state === 'not-a-spend-card') {
      const target = rowAmount(line.target);
      const unknownZero = target === 0 && Array.isArray(line.target.reasons) && line.target.reasons.includes('new-charges-unavailable');
      return { paid: orZero(rowPaid(line.paidBack)), total: Math.max(target !== null && target > 0 && !unknownZero ? target : 0, minimumDue),
        held: false, exact: false };
    }
    const paid = rowPaid(line[rowPaidKey(line)]);
    const spent = rowAmount(line.creditDisplay?.spent === 'displaySpent' ? line.displaySpent : line.spent);
    const exact = !!(line.paymentAboveSpending || line.confirmedPaymentTotal);
    // CORE1-r4 R45 (display only): a payment assigned to this card by its provisional "(by amount)" note (R44; paidBack's one reason
    // card-payment-by-amount) prints on the row's paid side when the incumbent key has nothing, at most the row's total.
    const ownReasons = Array.isArray(line.paidBack?.reasons) ? line.paidBack.reasons.filter(reason => !NO_CARD_DOUBT.includes(reason)) : [];
    const byAmount = ownReasons.length === 1 && ownReasons[0] === 'card-payment-by-amount' && rowAmount(line.paidBack) > 0 && !(paid > 0)
      ? rowAmount(line.paidBack) : null;
    // One the card's own minimum category names prints in full, as with a note (Amendment 3.1-3).
    const byCategory = ownReasons.length === 1 && ownReasons[0] === 'household-category' && !(paid > 0) ? rowAmount(line.paidBack) : null;
    if (held) {
      const provedZero = rowAmount(line.spent) === 0 && ROW_TRUST.includes(line.spent.trust)
        && Array.isArray(line.spent.reasons) && line.spent.reasons.length === 0;
      const unknown = HELD_ROW_UNKNOWN === 'zero' ? 0 : null; // R31 (ruling 6 revised): $0, never a dash
      // With no spending reading at all, a known minimum due is what the card's total is known to be (ruling of 2026-12-21).
      const heldTotal = spent !== null && spent > 0 ? spent : provedZero ? 0 : spent === null && minimumDue > 0 ? minimumDue : unknown;
      return { paid: byAmount !== null && heldTotal !== null ? Math.min(byAmount, heldTotal) : paid !== null ? paid : unknown,
        total: heldTotal, held: true, exact };
    }
    const total = Math.max(spent !== null && spent > 0 ? spent : 0, minimumDue);
    return { paid: byAmount !== null ? Math.min(byAmount, total) : byCategory ?? orZero(paid), total, held: false, exact };
  }
  // What the card was paid back in all: the row's own figure and the payments from other own accounts (activity.otherAccounts). The row, its
  // drawer and the heading print this one figure, so each is the sum of the payments listed. Display only, like the row itself. The
  // household's own part is all it is known to have paid (paidBack, or what is left after a return), never the part a purchase was matched to.
  function withOtherAccounts({ paidFromAnyAccount: _earlier, stillOwingShown: _then, ...line }) { // an earlier reading's figures go
    const more = (line.activity?.otherAccounts || []).reduce((sum, row) => sum + cents(row.amount), 0);
    const kept = line.id !== 'heloc' && rowAmount(line.paidBack) === null ? line.activity?.keptPayments : null;
    if (!(more > 0 || kept) || line.id === 'heloc') return line;
    const own = kept ? kept.reduce((sum, row) => sum + cents(row.amount), 0)
      : Math.max(Math.round((line.creditRow.paid || 0) * 100), (line.paidBack?.reasons || []).every(reason => NO_CARD_DOUBT.includes(reason)
        || reason === 'includes-pending') ? cents(displayAmount(line.paidBack)) || 0 : 0);
    const less = value => (cents(value) === null ? value : Math.max(0, cents(value) - more) / 100), still = line.stillToPayBack;
    const paid = (own + more) / 100;
    return { ...line, ...(kept ? { activity: { ...line.activity, payments: kept } } : {}), creditRow: { ...line.creditRow, paid }, paidFromAnyAccount: { amount: paid, trust: 'estimated', reasons: [] },
      ...(still ? { stillOwingShown: { ...still, amount: less(still.amount), ...(Object.hasOwn(still, 'owing') ? { owing: less(still.owing) } : {}) } } : {}) };
  }
  // A move of own money, or a bill the ledger ties the debit to, is no payment to a card: the page leaves it out of what is paid back and
  // out of the list of unassigned payments. Only the figures the page prints; the rows themselves, and with them Surplus, its terms,
  // the coverage and every saved figure, are read as before (unidentifiedPaymentCents).
  const ownMoveCents = credit => (credit?.unconfirmedPayments || []).reduce((sum, row) => sum + (row?.ownMove === true && cents(row.amount) > 0 ? cents(row.amount) : 0), 0);
  function cardPaymentsOnly(credit) {
    const own = ownMoveCents(credit), all = cents(credit?.unassignedConfirmed?.amount);
    if (!own || all === null) return credit;
    const left = Math.max(0, all - own);
    return { ...credit, unassignedConfirmed: { amount: left / 100, trust: left ? 'estimated' : 'calculated', reasons: [] },
      totals: { ...credit.totals, combinedRepaid: creditHeadTotals(credit.lines, credit.unconfirmedPayments.filter(row => row?.ownMove !== true)).combinedRepaid } };
  }
  // What is left to pay on the rows (owner, Dale, 2026-12-30: "whats left to pay for minumums and credit spent, not total remaining to pay
  // back on all credit"): each row's total less what that card was paid, never below zero, added up. So one card paid above its share
  // hides nothing of another, and a payment with no card named, being on no row, lowers nothing. It can differ from the heading's two
  // amounts. Display only. null where a counted card is held or a figure behind its row is unknown, although the row prints $0 for it (R31).
  // A saved close's rows say themselves whether they are known (closedCredit).
  const creditRowsLeft = (lines, isKnown = rowIsKnown) => (lines.some(line => line && (!line.creditRow || line.creditRow.held || !isKnown(line))) ? null
    : lines.reduce((sum, line) => sum + (line ? Math.max(0, Math.round(line.creditRow.total * 100) - Math.round(line.creditRow.paid * 100)) : 0), 0) / 100);
  // No payment was found, or the period has not begun: nothing paid. A payment that may be this card's names no card and lowers nothing.
  const NOTHING_PAID = ['paid-unavailable', 'paid-unavailable-counted-as-zero', 'repayment-zero-unproved', 'no-confirmed-paying-side-payments',
    'card-payment-destination-unconfirmed', 'future-not-observed'];
  function rowIsKnown(line) {
    if (line.creditRow.paid === null || line.creditRow.total === null || line.cardActivityHold === true) return false;
    const says = (figure, reason) => Array.isArray(figure?.reasons) && figure.reasons.includes(reason);
    const known = figure => rowAmount(figure) !== null && ROW_TRUST.includes(figure.trust);
    if (!known(line.minimum) && !says(line.minimum, 'no-minimum-due-in-period')) return false;
    // A card without a transaction feed counts by its minimum. A card credit of unknown purpose is ignored (amendment 3.3); a movement
    // nobody can name is not.
    const spent = line.id === 'heloc' || line.state === 'not-a-spend-card' || known(line.spent) || says(line.spent, 'future-not-observed')
      || (line.displaySpent ? known(line.displaySpent) && !says(line.displaySpent, 'card-movement-unconfirmed') : line.noFeed === true);
    if (!spent) return false;
    if (line.creditRow.total === 0 || rowPaid(line.paidBack) !== null || (line.id !== 'heloc' && rowPaid(line[rowPaidKey(line)]) !== null)) return true;
    const reasons = line.paidBack?.reasons || [];
    return reasons.some(reason => reason === 'no-confirmed-paying-side-payments' || reason === 'future-not-observed')
      && reasons.every(reason => NOTHING_PAID.includes(reason));
  }
  // Amendment 3.1-3: `unnamedCents`, the posted card payments no card is known for (Surplus takes the same figure off), are on no row and
  // count once in the heading's paid side.
  function publishCreditRows(credit, allUnnamedCents = 0) {
    const unnamedCents = Math.max(0, allUnnamedCents - ownMoveCents(credit));
    credit = cardPaymentsOnly(credit);
    const lines = credit.lines.map(line => (line && typeof line === 'object' ? withOtherAccounts({ ...line, creditRow: creditRowOf(line) }) : line));
    const rows = lines.filter(line => line && line.creditRow).map(line => line.creditRow);
    const side = k => (rows.some(row => row[k] === null) ? null : rows.reduce((sum, row) => sum + Math.round(row[k] * 100), k === 'paid' ? unnamedCents : 0) / 100);
    return { ...credit, lines, totals: { ...(credit.totals || {}), rowTotals: { paid: side('paid'), total: side('total') }, rowsLeft: creditRowsLeft(lines) } };
  }
  // The view a page draws. The current period publishes its {paid, total} pairs; a finished or upcoming one gets the same pairs from
  // the same rule when it is drawn (rulings of 2026-12-21), so its published record stays exactly as it was. A saved close is
  // returned untouched, and nothing here is read back by any other figure.
  function creditDisplayView(view) {
    const credit = view?.stackSummary?.credit;
    if (!credit || !Array.isArray(credit.lines) || view.role === 'active' || view.capturedClose || credit.totals?.rowTotals) return view;
    // Only the current period's lines carry creditDisplay; the same rule's keys go on these, so the row, its sheet and the heading
    // print one paid figure. A minimum already covered in a period that has not begun was settled before it opens: $0, as in the
    // current period (R31).
    const lines = credit.lines.map(line => {
      const keys = line && typeof line === 'object' && !line.creditDisplay && creditDisplayKeys(line);
      const early = view.role === 'future' && line?.id !== 'heloc' && line?.minimumCovered?.value === true;
      return keys || early ? { ...line, ...(keys ? { creditDisplay: keys } : {}), ...(early ? { minimumSettledBeforePeriod: true } : {}) } : line;
    });
    // The payments with no card stay on no row and count once in the heading, as in the current period (Amendment 3.1-3).
    return { ...view, stackSummary: { ...view.stackSummary, credit: publishCreditRows({ ...credit, lines }, cents(credit.unassignedConfirmed?.amount) || 0) } };
  }
  // #2386: the two links a plan can author between monthly payment rows of ONE card. Nothing is ever read from the card and the dates
  // alone (#2307 7594141358 (a)), and a link that does not fit exactly is no link: the rows then stand as they do without it.
  //   continuesRow: '<older row id>'                                    the row goes on where that ended row stopped
  //   paysMinimum: { row: '<minimum row id>', paidIn: 'YYYY-MM', dueIn: 'YYYY-MM' }   the payment of month paidIn pays the
  //     minimum due in month dueIn, and so on month by month from there
  const cardRow = row => !!row && typeof row.id === 'string' && row.effect === 'payment' && !!row.debtId && !row.nonCash && row.frequency === 'monthly';
  const monthNumber = value => (typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? Number(value.slice(0, 4)) * 12 + Number(value.slice(5)) - 1 : null);
  // The older rows this one continues, nearest first. Each must be the one row with that id, continued by no other row, and ended before the next begins.
  function continuedRows(plan, row) {
    const out = [], rows = row?.continuesRow != null && plan?.obligations || [];
    for (let at = row; cardRow(at) && at.continuesRow != null;) {
      const older = rows.filter(other => other?.id === at.continuesRow), next = older[0];
      if (older.length !== 1 || next === row || out.includes(next) || !cardRow(next) || next.debtId !== row.debtId
          || rows.filter(other => other?.continuesRow === next.id).length !== 1 || !(next.lastDue < at.firstDue)) break;
      out.push(next); at = next;
    }
    return out;
  }
  // Their statements, for the carry to the nearest strictly earlier minimum; an unreadable one keeps its place, as in the row itself.
  function continuedStatements(plan, row, occurrences, statementRows) {
    return continuedRows(plan, row).flatMap(older => {
      const state = {}, records = statementRows(older, occurrences, state);
      const unread = state.rowInvalid ? [older.lastDue] : Array.from(state.invalid.keys());
      return records.concat(unread.map(scheduledDate => ({ scheduledDate, invalid: true })));
    });
  }
  // True when a recurring payment linked to this minimum already takes the money of this very month out: it leaves once, with the
  // payment's own amount. A payment below the minimum, two payments for one month or an unknown amount hold nothing. Nor does a payment
  // of another pay period: once that period is over, this reader cannot see whether it was really sent, and the minimum may still be owed.
  function minimumHeldByPayment(plan, row, occurrence, { occurrences, resolve, spendingCycle }) {
    if (!cardRow(row) || !(cents(occurrence?.amount) > 0)) return false;
    const links = (plan?.obligations || []).filter(other => other && other !== row && other.paysMinimum != null);
    if (!links.length) return false;
    const ids = [row, ...continuedRows(plan, row)].map(one => one.id), due = monthNumber(occurrence.scheduledDate.slice(0, 7));
    const day = (n, d) => new Date(Date.UTC(Math.floor(n / 12), n % 12, d)).toISOString().slice(0, 10);
    const inMonth = (one, n) => occurrences(one, day(n, 1), day(n + 1, 0));
    const payments = links.flatMap(other => {
      const link = other.paysMinimum, from = monthNumber(link.paidIn), first = monthNumber(link.dueIn);
      if (!ids.includes(link.row) || !cardRow(other) || other.debtId !== row.debtId || other.statementOccurrences != null || other.continuesRow != null
          || from === null || first === null || due < first) return [];
      return inMonth(other, due - first + from).map(date => ({ date, cents: cents(resolve(other, date, date)[0]?.amount) }));
    });
    const period = spendingCycle(plan, occurrence.date)?.start;
    return payments.length === 1 && payments[0].cents >= cents(occurrence.amount) && inMonth(row, due).length === 1
      && !!period && spendingCycle(plan, payments[0].date)?.start === period;
  }
  const withoutHeldMinimums = (plan, row, dates, read) => dates.filter(occurrence => !minimumHeldByPayment(plan, row, occurrence, read));
  return { countedCards, continuedStatements, withoutHeldMinimums, payerCoverageRefOf, namesOneCard, publishCreditRows, creditRowsLeft, cardPaymentsOnly, creditDisplayView, creditDisplayKeys, currentPurchaseRemainder, collectStatementNote, publishStatementNotes, publish, stackCards, stackCreditLines, rememberMinimumBillRows, earlyMinimumPayments, creditHeadTotals, cardBalanceTotal, withIndependentProgress, hasOpenCreditTarget, heldCardIds, confirmedPaymentSent, minimumPayerFigure, closedPayer, payerCards };
});
