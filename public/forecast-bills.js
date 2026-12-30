'use strict';
/* Forecast Bills occurrences and settlement, using the shared helpers supplied by Forecast. */
(function (root, factory) {
  // A3 step 6a: this module's exports that Forecast publishes (public/forecast-registry.js).
  factory.publicExports = ['billPaymentState', 'fixedBillPartialPayment', 'billPaymentHistorySummary'];
  if (typeof module !== 'undefined' && module.exports && typeof require === 'function') module.exports = factory;
  else root.ForecastBills = factory;
})(typeof window !== 'undefined' ? window : globalThis, function createForecastBills({
    BILLS_ACCOUNT_ID, householdCashLocationId, addDays, billCashPayingAccount, billFundingAccount, billIsHouseholdObligation, billNeedsDate,
    billOffPaydayWaterfall, billPaymentVerified, billScheduleDisplayTrust, calendarBillScheduleDate,
    capitalisingCashMinimumOccurrences, cardCoverageHolderFor, cardCoverageHolderMatches,
    cardMinimumPendingKeys, CardPeriodMovement, cardPeriodMovements, recommendationPayerReads, confidenceOrEstimated,
    coveringSpan, coverageRowCard, currentPeriodActualsPacket, EPSILON, expandEvents, glanceBillStatus,
    householdMovement, isCardPaidBill, isRevolvingCardAccount, isSavingsFundedPaydayBill, isSavingsFundedPaydayBillEvent,
    minimumPaymentFor, observedActual, observedPostedOn, observedSettlementBasis, occurrenceTrustFields,
    operatingPayPeriodWindows, partlyPaidRemainderAbs, paydaySettlementState, plannedPayerLabel,
    probeCardCoverage, representedActualMap, representedKeySet, roundCent, savingsCents, savingsDate,
    scheduledAmountUnknowns, scheduledInputState, settlementOpeningDate, spendingCycle,
    stackBillPartContext, trustWeakenedConfidence, windowContainingDate,
}) {
  // Compare the full plan entry, including any exceptions. A matching
  // date, label or amount alone cannot identify a repeated instruction.
  function samePlanEntry(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object'
        || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length
      && keys.every(k => Object.hasOwn(b, k) && samePlanEntry(a[k], b[k]));
  }

  // An unreadable biweekly term must reach the undated-bill gate only on its own side of a cutover.
  function* qualifiedBillTerms(bills, start, end, disabled) {
    const seen = new Map();
    for (const bill of bills || []) {
      // Collapse exact replays before expansion, never a different row
      // with a conflicting price or a later occurrence of this schedule.
      if (typeof bill?.id === 'string' && bill.id.trim()) {
        const matches = seen.get(bill.id);
        if (!matches) seen.set(bill.id, [bill]);
        else if (matches.some(row => samePlanEntry(row, bill))) continue;
        else matches.push(bill);
      }
      const prior = bill?.timingBefore;
      const badPrior = prior?.frequency === 'biweekly' && billNeedsDate(prior);
      const badCurrent = bill?.frequency === 'biweekly' && billNeedsDate(bill);
      if ((!badPrior && !badCurrent) || !savingsDate(prior?.from)
          || scheduledInputState(bill, 'bill').wholeBillDateUnknown) {
        yield bill;
        continue;
      }
      if (disabled.has(bill.id)) continue;
      const last = savingsDate(bill.lastDue) ? bill.lastDue : null;
      if ((last && (last < start || last < bill.firstDue)) || (bill.firstDue && bill.firstDue > end)) continue;
      if (start < prior.from && (!bill.firstDue || bill.firstDue < prior.from)) {
        const lastDue = last && last < prior.from ? last : addDays(prior.from, -1);
        yield { ...bill, frequency: prior.frequency, day: prior.day, month: prior.month, anchor: prior.anchor, lastDue };
      }
      if (end >= prior.from && (!last || last >= prior.from)) {
        // A valid current term keeps its original cadence origin. Its own timingBefore already bounds expansion.
        yield badCurrent ? { ...bill, firstDue: bill.firstDue > prior.from ? bill.firstDue : prior.from } : bill;
      }
    }
  }

  // Bill occurrences whose only linked payment is still pending ("Payment pending"): the packet's marked rows, other
  // than a sorted pending bill payment (that one settles). An unsorted or mismatch row stays linked, unpaid and marked.
  function pendingBillKeys(opts) {
    const packet = currentPeriodActualsPacket(opts);
    const keys = new Set();
    for (const row of packet && Array.isArray(packet.representedActuals) ? packet.representedActuals : []) {
      if (!row || row.pending !== true || !row.id || !row.date) continue;
      if (row.sortedPending === true && row.pendingMismatch !== true) continue;
      keys.add(row.id + '@' + row.date);
    }
    return keys;
  }
  // One sorted pending payment of a household bill (OD-089). The observer already bound it to this occurrence and
  // marked the ledger sort. Payee-only, mismatch and ambiguous rows are not marked, so they do not settle.
  function sortedPendingBillActual(opts, event) {
    if (!event || event.kind !== 'bill' || !event.id || !event.date) return null;
    const packet = currentPeriodActualsPacket(opts);
    const rows = (packet && Array.isArray(packet.representedActuals) ? packet.representedActuals : [])
      .filter(row => row && row.pending === true && row.sortedPending === true && row.pendingMismatch !== true
        && row.id === event.id && row.date === event.date
        && typeof row.actual === 'number' && Number.isFinite(row.actual) && row.actual > 0);
    return rows.length === 1 ? rows[0] : null;
  }
  // The other lists that ask whether a bill is still to be paid read the answer of its own row while its payment is pending.
  function pendingBillAnswer(plan, event, asOf, opts) {
    const row = sortedPendingBillActual(opts, event) && calendarBillRowFromEvent(plan, event, asOf,
      representedKeySet(plan, opts, asOf), representedActualMap(opts), asOf, null, opts);
    if (!row || row.settlement !== 'represented' || row.actual == null) return null;
    return { settlement: row.settlement, actual: row.actual, remaining: row.remaining, ...(row.partlyPaidRemainder ? { partlyPaidRemainder: true } : {}) };
  }
  // The events of bills still to be paid: one its pending payment has paid is gone, one paid in part asks for the rest.
  function billEventsToPay(plan, events, asOf, opts) {
    return (events || []).flatMap(event => {
      const answer = pendingBillAnswer(plan, event, asOf, opts);
      return !answer ? [event] : answer.remaining > 0 ? [{ ...event, amount: -answer.remaining }] : [];
    });
  }
  // A posted bill payment and the pending copy it replaced are one payment (OD-089): the duplicate flag on that pair does
  // not make the Bills close untrusted, and a sorted pending bill payment (below) or that pending copy is not an
  // unassigned pending Bills debit. Every other duplicate still does.
  // #2481: a sorted pending bill is still in posted cash. Protect the larger
  // debit once in the operating walk, on a copy of the scheduled event.
  // Calendar settlement and assigned Bills/Surplus keep the owner's plan.
  function withPendingBillCashHolds(plan, start, events, opts) {
    const packet = currentPeriodActualsPacket(opts);
    if (plan.opening?.asOf !== start || packet?.observationAsOf !== start
        || !Array.isArray(packet.transactions) || !Array.isArray(packet.representedActuals)
        || !packet.representedActuals.some(row => row?.sortedPending === true)) return events;
    return events.flatMap(event => {
      if (event.kind !== 'bill' || (event.jointCash === false && !event.cardPaid)
          || event.partlyPaidRemainder || event.reserveFunding) return event;
      const pending = sortedPendingBillActual(opts, event);
      if (!pending || !pending.transactionId || pending.unsortedPending === true) return event;
      // A charge on a card takes nothing out of the bank: the card's own purchase covers it, pending as posted.
      if (packet.transactions.some(tx => tx?.id === pending.transactionId && isRevolvingCardAccount(tx))) return billEventsToPay(plan, [event], start, opts);
      const planned = savingsCents(-event.amount), held = savingsCents(pending.actual);
      if (!(planned > 0 && (held > planned || (held < planned && pendingPaysInFull(event, pending))))) return event;
      // Follow the observer's existing transaction ID, never infer a match
      // from a name or price. A posted payment supersedes its pending copy.
      const rows = packet.transactions.filter(tx => tx?.id === pending.transactionId);
      const tx = rows[0];
      if (rows.length !== 1 || householdCashLocationId(tx) !== BILLS_ACCOUNT_ID
          || settlesSortedPendingBill(packet, tx) !== 'sorted' || tx.pendingPostedAmbiguous
          || tx.pendingPostedDuplicate || tx.contradictoryEvidence || tx.coverageCurrencyConflict
          || !['cad', 'CAD'].includes(tx.currency) || !savingsDate(tx.date) || tx.date > start
          || tx.date !== pending.postedOn || savingsCents(tx.amount) !== held) return event;
      return { ...event, amount: -held / 100, confidence: 'estimated', pendingBillHold: true };
    });
  }

  function pendingBillReplacement(tx) {
    return !!tx && tx.pendingPostedDuplicate === true && tx.pendingPostedAmbiguous !== true && tx.contradictoryEvidence !== true
      && ((tx.pending !== true && tx.representedBill === true) || tx.pendingBillCopy === true);
  }
  // Whether a pending Bills debit is a sorted pending bill payment the observer already bound to an occurrence (OD-089),
  // or the pending copy of a payment that has posted: either is a bill payment, not an unassigned pending debit. Returns
  // 'sorted' (its cash is still to leave Bills, so the close holds it until it posts), 'copy' (already in posted cash) or false.
  function settlesSortedPendingBill(packet, tx) {
    if (!tx || tx.pending !== true || tx.id == null) return false;
    if (tx.pendingBillCopy === true) return 'copy';
    const id = String(tx.id);
    return (packet && Array.isArray(packet.representedActuals) ? packet.representedActuals : [])
      .some(row => row && row.sortedPending === true && row.pending === true
        && (String(row.transactionId) === id
          || (Array.isArray(row.transactionIds) && row.transactionIds.some(item => String(item) === id)))) ? 'sorted' : false;
  }
  // The pending linked rows that carry the bill-paid tie themselves (observer billPaidTie on the pending row).
  function pendingTiedBillKeys(opts) {
    const packet = currentPeriodActualsPacket(opts);
    const keys = new Set();
    for (const row of packet && Array.isArray(packet.representedActuals) ? packet.representedActuals : []) {
      if (row && row.pending === true && row.paidTie === true && row.id && row.date) keys.add(row.id + '@' + row.date);
    }
    return keys;
  }
  // Owner decision #2005: the pending linked rows whose single-bill category named the occurrence (observer categoryPending). Not
  // the ledger sort: these rows stay unsorted for every figure, and only the page's tick reads this set.
  function pendingCategoryBillKeys(opts) {
    const packet = currentPeriodActualsPacket(opts);
    const keys = new Set();
    for (const row of packet && Array.isArray(packet.representedActuals) ? packet.representedActuals : []) {
      if (row && row.pending === true && row.categoryPending === true && row.unsortedPending === true && row.pendingMismatch !== true
        && row.id && row.date) keys.add(row.id + '@' + row.date);
    }
    return keys;
  }
  // An ordinary bill paid in full at the posted amount (owner, Dale, #821 7168507103: "bills aren't paid in portions ...
  // when the bill is posted and paid ... It should be able to just pivot, post that amount, and call it paid"): a bill
  // occurrence (never a card minimum, the mortgage or another obligation, and never a card-paid bill) whose linked posted
  // payment carries the bill-paid tie on every entry. Grok Bot, rule 17 (Plan #6, 2026-11-25): the tie is the Lunch Money
  // recurring-item match or the "bill paid: <name>" note line; a category, payee or amount alone never is.
  function ordinaryBillPaidTie(event, observed) {
    // D126: a bill marked fixed keeps its unpaid remainder, tied or not.
    if (!event || event.kind !== 'bill' || event.cardPaid === true || event.amountFixed === true || !event.id || !event.date) return false;
    const seen = observed && observed.get(event.id + '@' + event.date);
    return !!(seen && seen.paidTie === true && !seen.settlementBasis);
  }

  // The same for a pending payment that pays its bill (OD-089): the tie is on its own row.
  function pendingPaysInFull(event, pending) {
    return !!pending && pending.paidTie === true && event.amountFixed !== true;
  }

  // The one owner of a bill occurrence's paid / excess state (adopted bills
  // blueprint #787 6595179923: "Paid / partial / excess state — new
  // Forecast.billPaymentState"; integer cents, zero tolerance). Planned and
  // paid are magnitudes in dollars. A missing or non-cent value is unknown:
  // no state and no excess is invented. Excess is the paid cents above the
  // planned cents of a settled occurrence; it never changes the settled
  // status, the remaining (0) or any total. A paid amount below plan
  // reports state 'underpaid' only; fixedBillPartialPayment (D2) decides
  // whether that leaves a remainder still due. The row publishes the excess only
  // when the planned amount is confirmed (calculated) or estimated
  // (estimated); an unestablished plan publishes none.
  function billPaymentState(planned, paid) {
    const plannedCents = savingsCents(typeof planned === 'number' ? Math.abs(planned) : planned);
    const paidCents = savingsCents(typeof paid === 'number' ? Math.abs(paid) : paid);
    if (plannedCents == null || paidCents == null) {
      return { state: 'unknown', plannedCents, paidCents, excessCents: null, trust: 'unknown' };
    }
    const excessCents = paidCents > plannedCents ? paidCents - plannedCents : 0;
    const state = paidCents === plannedCents ? 'paid-exact'
      : paidCents > plannedCents ? 'paid-excess' : 'underpaid';
    return { state, plannedCents, paidCents, excessCents, trust: 'calculated' };
  }

  // Dale (2026-11-18): the bill sheet's "Last 6 months" box. One row's
  // published payment series (provider-observe billPaymentHistory: posted,
  // identified payments only) bucketed into its six months, with the average
  // and range of the payments themselves, in integer cents. A month with no
  // payment has total null, never 0: no payment identified is not $0 paid.
  // Fewer than two payments leave average and range null (not enough history).
  // Null for anything not in the published shape.
  function billPaymentHistorySummary(entry, months) {
    const isMonth = m => typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
    if (!entry || entry.status !== 'complete' || !Array.isArray(entry.payments)
      || !Array.isArray(months) || !months.length || !months.every(isMonth)) return null;
    const rows = [];
    for (const p of entry.payments) {
      if (!p || typeof p.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(p.date) || !months.includes(p.date.slice(0, 7))
        || typeof p.amount !== 'number' || !Number.isFinite(p.amount) || !(p.amount > 0)) return null;
      rows.push({ date: p.date, cents: Math.round(p.amount * 100) });
    }
    rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    // Months where a row two plan rows identify was left out: marked, never read as unpaid.
    const leftOut = new Set(Array.isArray(entry.excludedAmbiguousMonths) ? entry.excludedAmbiguousMonths.filter(isMonth) : []);
    const buckets = months.map(month => {
      const inMonth = rows.filter(r => r.date.slice(0, 7) === month);
      return { month, payments: inMonth.map(r => ({ date: r.date, amount: r.cents / 100 })),
        total: inMonth.length ? inMonth.reduce((sum, r) => sum + r.cents, 0) / 100 : null,
        leftOut: leftOut.has(month) };
    });
    const count = rows.length;
    const enough = count >= 2;
    const sum = rows.reduce((acc, r) => acc + r.cents, 0);
    return { months: buckets, count,
      average: enough ? Math.round(sum / count) / 100 : null,
      min: enough ? Math.min(...rows.map(r => r.cents)) / 100 : null,
      max: enough ? Math.max(...rows.map(r => r.cents)) / 100 : null };
  }

  // D2 (lead dispatch 2026-11-18, census 12; gate ruled on #1320): a fixed
  // bill paid in part keeps its remainder reserved. A plain payment obligation
  // whose served plan row carries the flag (the mortgage) follows the same rule. The one owner of that
  // remainder: a bill occurrence whose served plan row carries
  // `amountFixed: true` (set only by the derivation, which names no bill from
  // history -- Rule 17, #1832 -- until a Dale-confirmed authority exists),
  // whose planned amount is confirmed, and whose one linked posted payment,
  // observed in the packet, is below it. Paid is the observed amount; the
  // remainder is planned minus paid, in integer cents. `confirmed` alone is
  // confidence in the planned figure, not a fixed price (a cheaper hydro
  // charge is not a debt), so every bill without the flag keeps today's PAID with its
  // Partly paid label. The scheduled-fee pair (tdfees), a card-paid bill and a
  // schedule-trusted settlement (no payment seen) are not here either.
  function fixedBillPartialPayment(event, planned, observed) {
    if (!event || (event.kind !== 'bill' && event.kind !== 'obligation') || !event.id || !event.date || event.id === 'tdfees'
      || event.cardPaid === true) return null;
    // A plain payment obligation only (the mortgage): never a card minimum or
    // statement occurrence, a capitalising cash leg, or a sent minimum.
    if (event.kind === 'obligation' && (event.effect !== 'payment' || event.cashMinimum === true
      || event.minimumPayment || event.minimumAmount != null || event.occurrenceKey)) return null;
    const seen = observed && observed.get(event.id + '@' + event.date);
    // D136: a bill usually paid in pieces keeps the rest of its plan the same way until the next piece.
    if (!(event.amountFixed === true && event.confidence === 'confirmed') && !(seen && seen.morePieces === true)) return null;
    // A tied ordinary bill is paid in full at what was posted: no remainder (ordinaryBillPaidTie).
    if (ordinaryBillPaidTie(event, observed)) return null;
    // One linked posted instalment only: several entries for one occurrence
    // are not one partial payment, so they keep the incumbent reading.
    if (!seen || seen.settlementBasis || seen.entries !== 1
      || typeof seen.actual !== 'number' || !Number.isFinite(seen.actual)) return null;
    const state = billPaymentState(planned, seen.actual);
    if (state.state !== 'underpaid' || !(state.paidCents > 0)) return null;
    return { plannedCents: state.plannedCents, paidCents: state.paidCents,
      remainderCents: state.plannedCents - state.paidCents };
  }

  // Status of a bill occurrence that Forecast assumes is already inside the
  // dated opening cash (settlement 'opening'). That is a cash-walk
  // assumption, not payment evidence: it is never PAID. Household pages
  // print it as "inside opening balance · to confirm".
  const OPENING_BILL_STATUS = 'in opening';

  function rowIsOnceItem(plan, id) {
    if (!id) return false;
    const bill = ((plan && plan.bills) || []).find(b => b && b.id === id);
    if (bill && bill.frequency === 'once') return true;
    const obl = ((plan && plan.obligations) || []).find(o => o && o.id === id);
    return !!(obl && obl.frequency === 'once');
  }

  function recurringInsideOpening(plan, event, cashAsOf) {
    if (!event || !event.date || !cashAsOf || event.date >= cashAsOf) return false;
    if (event.kind === 'income') {
      const stream = ((plan && plan.income) || []).find(s => s && s.id === event.id);
      return !!(stream && stream.frequency !== 'once');
    }
    return !rowIsOnceItem(plan, event.id);
  }

  // Calendar Paid reprints Forecast settlement already named on
  // representedActuals even when representedKeySet drops the occurrence.
  // representedKeySet is the cash-omit set: past-due same-period names
  // fail prepaid (date <= asOf) and are omitted unless they also sit on
  // asOf, the priorAsOf window, or a carried-once stub. Schedule-trust
  // settles in currentPeriodActuals.representedActuals. Do not invent
  // an amount; observedActual still reads the packet row.
  function calendarOccurrenceRepresented(represented, observed, id, date) {
    if (!id || !date) return false;
    const key = id + '@' + date;
    if (represented && represented.has(key)) return true;
    return !!(observed && observed.has(key));
  }

  // Bills is a pure consumer of the card owner's published minimumCoverage[]
  // (#849 card rule; Astra A4). Only a caller that bound a holder to these
  // exact inputs opts in; the publication is read through probeCardCoverage,
  // which returns that holder's one computation (every opted-in caller fills
  // it first). It never allocates coverage itself. No or an unrelated holder,
  // a non-ready ledger, or no unique match keeps the full minimum reserved.
  // The HELOC minimum is paid by what leaves the paying side (Dale, #821 7161929211; #1641): the posted Bills debits
  // noted `card payment: HELOC`, summed over the occurrence's pay period through as-of. That is the one reading the
  // Credit line's Paid back and its minimum check use (cardPeriodMovements → periodPayerPayments → payingSidePayment),
  // so the Bills row, the cash walk, nextDue and nextPaymentOut follow the Credit line and cannot contradict it
  // (lead 13: one authority, no reconciliation). Null (no change) when that reading is withheld, counted as zero, or
  // not a positive sum; read once per pay period through the coverage holder.
  // One paying-side reading per pay period, shared by the HELOC and by every other card (#1982): the card owner's
  // publication read once through the coverage holder, never a second computation. Credit's minimum check reads the same
  // posted paying-side figure (payerPaid), so Bills following it cannot disagree with Credit.
  function payingSideRead(plan, event, asOf, opts, holder, debtId) {
    if (!CardPeriodMovement || !Array.isArray(opts.debts) || !opts.debts.some(row => row && row.id === debtId)) return null;
    const cycle = savingsDate(event.date) ? spendingCycle(plan, event.date) : null;
    if (!cycle || !savingsDate(cycle.start) || !savingsDate(cycle.end) || cycle.start > asOf) return null;
    holder.helocPaid = holder.helocPaid || new Map();
    holder.cardsPaid = holder.cardsPaid || new Map();
    if (!holder.helocPaid.has(cycle.start)) {
      // Each simulation owns a new coverage holder. The payer question
      // depends only on these inputs, never the simulated removal amount.
      // Keep one completed reading for identical questions in this call.
      const packet = opts.currentPeriodActuals;
      const reads = recommendationPayerReads(plan, packet);
      const { start, end } = cycle;
      const debts = opts.debts;
      const balance = opts.cardPeriodBalanceEvidence || null;
      const overlay = opts.cardLiveOverlay || null;
      let answer = reads?.last;
      if (!answer || answer.debts !== debts || answer.asOf !== asOf || answer.start !== start
          || answer.end !== end || answer.balance !== balance || answer.overlay !== overlay) {
        let debits = [];
        const publication = cardPeriodMovements(plan, debts, asOf, { start, end }, {
          currentPeriodActuals: packet, cardPeriodBalanceEvidence: balance, liveOverlay: overlay,
        }, rows => { debits = rows; });
        const cards = Array.isArray(publication?.cards) ? publication.cards.filter(row => row) : [];
        answer = { debts, asOf, start, end, balance, overlay, cards, debits };
        if (reads) reads.last = answer;
      }
      const { cards, debits } = answer;
      const card = cards.filter(row => row.id === 'heloc');
      holder.helocPaid.set(cycle.start, { paid: card.length === 1 ? card[0].payerPaid : null, debits });
      holder.cardsPaid.set(cycle.start, cards);
    }
    return cycle;
  }
  function helocPayingSideCoverage(plan, event, asOf, opts, holder) {
    const cycle = payingSideRead(plan, event, asOf, opts, holder, 'heloc');
    if (!cycle) return null;
    const previous = c => spendingCycle(plan, addDays(c.start, -1));
    const next = c => spendingCycle(plan, addDays(c.end, 1));
    const before = previous(cycle), after = next(cycle);
    const linePlan = { ...plan, bills: [], income: [], commitments: [], obligations: (plan.obligations || [])
      .filter(row => row?.debtId === 'heloc') };
    const minima = (start, end) => expandEvents(linePlan, start, end, { keepRepresented: true })
      .filter(row => row.date >= start && row.date <= end && row.debtId === 'heloc' && row.effect === 'payment'
        && (row.minimumAmount > 0 || row.amount < 0));
    const oneDue = rows => rows.length === 1 && rows[0].id === event.id && rows[0].date === event.date;
    if (!oneDue(minima(cycle.start, cycle.end))) return null;
    let paidCents = 0, outsideCents = 0, trust = 'calculated';
    const reasons = new Set();
    for (const source of [before, cycle, after]) {
      if (!source || source.start > asOf) continue;
      if (source !== cycle) {
        // A posting belongs to its own cycle's HELOC minimum first. Where that cycle has no minimum,
        // use it only when exactly one neighboring occurrence can claim it, early or late.
        if (minima(source.start, source.end).length || !oneDue(minima(previous(source)?.start || source.start,
          next(source)?.end || source.end))) continue;
        payingSideRead(plan, { date: source.start }, asOf, opts, holder, 'heloc');
      }
      const paid = holder.helocPaid.get(source.start)?.paid;
      if (!paid || !['calculated', 'estimated'].includes(paid.trust)
        || !Array.isArray(paid.reasons) || paid.reasons.includes('paid-unavailable-counted-as-zero')) continue;
      const payers = CardPeriodMovement.helocPayers(paid);
      // A payment out of Savings meets the minimum of its own cycle only.
      const amount = savingsCents(paid.amount) - (source === cycle ? 0 : payers.savings);
      if (!(amount > 0)) continue;
      paidCents += amount;
      outsideCents += source === cycle ? payers.outside : amount;
      if (paid.trust === 'estimated') trust = 'estimated';
      for (const reason of paid.reasons) reasons.add(reason);
    }
    return paidCents > 0 ? { paidCents, outsideCents, trust, reasons: [...reasons] } : null;
  }
  // #1982 (owner, Dale 2026-12-01: "Yes on #1982"; Grok Bot rulings): once a debit has POSTED out of Bills and the paying-side
  // reading counts it toward exactly this card (a note, a native link, a posted receipt, or the one card whose confirmed
  // minimum it fits), Bills releases the minimum at that reading's trust; a pending payer debit is never in payerPaid (the
  // pending-inclusive figure is separate), so its cash stays reserved. A card whose paid reading is withheld releases nothing, and so does a payment the card ledger allocates elsewhere
  // (coveredCardMinimum subtracts it). The release is the same posted figure Credit's minimumCovered reads.
  function cardPayingSideCoverage(plan, event, asOf, opts, holder) {
    const debtId = event.debtId;
    if (!debtId || debtId === 'heloc') return null;
    const cycle = payingSideRead(plan, event, asOf, opts, holder, debtId);
    if (!cycle) return null;
    const cards = holder.cardsPaid.get(cycle.start).filter(row => row.id === debtId);
    if (cards.length !== 1) return null;
    const paid = CardPeriodMovement.minimumPayerFigure(cards[0].payerPaid);
    if (!paid || typeof paid.amount !== 'number' || !['calculated', 'estimated'].includes(paid.trust)
      || !Array.isArray(paid.reasons) || paid.reasons.includes('paid-unavailable-counted-as-zero')) return null;
    const paidCents = savingsCents(paid.amount);
    return paidCents != null && paidCents > 0 ? { paidCents, trust: paid.trust, reasons: paid.reasons.slice() } : null;
  }

  function coveredCardMinimum(plan, event, asOf, opts, known) {
    if (!event || event.kind !== 'obligation' || event.effect !== 'payment' || !opts) return null;
    const holder = opts.cardCoverageReuse;
    if (!holder || !cardCoverageHolderMatches(holder, plan, asOf, opts)) return null;
    if (event.debtId === 'heloc') {
      // Applied once. The coupled cash walk caps each obligation at what the debt walk absorbed (opts.obligationAbsorbed),
      // and the debt walk already took this coverage off (withCoveredCardMinimums): a capped occurrence is already its
      // remainder, so the same payment never covers it twice. A copy this function already reduced is skipped too.
      if (event.minimumCoverage) return null;
      if (opts.obligationAbsorbed && Object.prototype.hasOwnProperty.call(opts.obligationAbsorbed, event.date + ':' + event.id)) return null;
      const due = savingsCents(event.minimumAmount != null ? event.minimumAmount : -event.amount);
      const heloc = due > 0 ? helocPayingSideCoverage(plan, event, asOf, opts, holder) : null;
      if (!heloc) return null;
      const covered = Math.min(heloc.paidCents, due);
      return { due, covered, full: covered === due,
        evidence: { source: 'Forecast.periodPayerPayments', covered: covered / 100, paid: heloc.paidCents / 100,
          due: due / 100, status: covered === due ? 'covered-by-payment' : 'partial', paymentIds: [], trust: heloc.trust,
          // The one split of the minimum: what this period's own cash paid meets it first, money from outside the rest.
          ...(heloc.outsideCents > 0 ? { outside: Math.max(0, covered - (heloc.paidCents - heloc.outsideCents)) / 100,
            cashHere: (heloc.paidCents - heloc.outsideCents) / 100 } : {}),
          ...(heloc.reasons.length ? { reasons: heloc.reasons } : {}) } };
    }
    // The minimum of the period that just ended is judged by its own payments, never by today's Bills balance (Amendment 3.1-2).
    const coverage = coverageRowCard.finishedCoverage(known || probeCardCoverage(plan, asOf, opts), spendingCycle(plan, event.date)?.start);
    const ledger = ledgerCardMinimum(plan, event, asOf, opts, coverage);
    if (ledger && ledger.full) return ledger;
    // The ledger gives no full release: follow Credit's posted paying-side reading when it covers more (#1982).
    const payer = event.carriedRemainder ? null : cardPayingSideCoverage(plan, event, asOf, opts, holder);
    const due = payer ? savingsCents(event.minimumAmount != null ? event.minimumAmount : -event.amount) : null;
    if (!payer || !(due > 0)) return ledger;
    // A payment the reconciler allocated, and found not to satisfy the minimum (purchase backfill, a household purpose,
    // or one funded from Weekly or the reserve rather than Bills), is not counted here: only a payment the ledger leaves
    // unallocated can release the minimum. The ledger, not an account name here, is the one authority on that.
    // Credit's reading is followed only while the ledger is ready (or withholds only over a destination or pair Credit
    // resolves): a ledger withholding over an unconfirmed payment purpose keeps the minimum reserved, as before.
    // The only withholding it looks past is a destination or pair the ledger cannot name, which Credit resolves (OD-044).
    const unresolved = coverage && coverage.status !== 'ready'
      ? (coverage.issues || []).filter(issue => !['coverage-payment-pair-ambiguous', 'coverage-payment-destination-unconfirmed'].includes(issue && issue.code)) : null;
    if (!coverage || (coverage.status !== 'ready' && (!unresolved || unresolved.length || !(coverage.issues || []).length))) return ledger;
    // A different card cannot offset this card's paying-side proof. Missing or
    // same-card identity keeps the incumbent conservative deduction.
    const couldOffset = row => {
      const card = coverageRowCard(row);
      return !card || card === event.debtId;
    };
    const backfill = coverage && Array.isArray(coverage.payments)
      ? coverage.payments.reduce((sum, row) => sum + (row && row.status === 'reconciled' && row.satisfiesMinimum === false && couldOffset(row)
        ? savingsCents(row.amount) || 0 : 0), 0) : 0;
    // A credit the ledger lists To confirm (its purpose is not known) is not a payment toward the minimum either.
    const toConfirm = coverage && Array.isArray(coverage.toConfirm)
      ? coverage.toConfirm.reduce((sum, row) => sum + (row && row.basis === 'card-credit-purpose-unconfirmed' && couldOffset(row)
        ? savingsCents(row.amount) || 0 : 0), 0) : 0;
    const covered = Math.min(payer.paidCents - backfill - toConfirm, due);
    if (!(covered > 0) || (ledger && ledger.covered >= covered)) return ledger;
    return { due, covered, full: covered === due,
      evidence: { source: 'Forecast.periodPayerPayments', covered: covered / 100, paid: payer.paidCents / 100,
        due: due / 100, status: covered === due ? 'covered-by-payment' : 'partial', paymentIds: [], trust: payer.trust,
        ...(payer.reasons.length ? { reasons: payer.reasons } : {}) } };
  }

  // The purchase-coverage ledger's reading of one minimum occurrence (the original path, unchanged), or null.
  function ledgerCardMinimum(plan, event, asOf, opts, known) {
    const coverage = known || probeCardCoverage(plan, asOf, opts);
    if (!coverage || coverage.status !== 'ready' || !Array.isArray(coverage.minimumCoverage)) return null;
    // A carried line (carriedCardRemainderEvents) is matched to its own ledger line, by origin and target period,
    // never to the old occurrence's row: its due is the carried amount, its covered what this period paid toward it.
    const carried = event.carriedRemainder;
    const matches = coverage.minimumCoverage.filter(row => row && (carried
      ? row.carriedFrom === carried.from && row.carriedInto === carried.into && row.obligationId === carried.obligationId
      : !row.carriedFrom && row.obligationId === event.id && row.date === event.date
        && row.scheduledDate === (event.scheduledDate || event.date)));
    if (matches.length !== 1) return null;
    const row = matches[0], due = savingsCents(row.due), covered = savingsCents(row.covered);
    if (!(due > 0) || !(covered > 0) || covered > due || !Array.isArray(row.paymentIds) || !row.paymentIds.length
      || !['covered-by-payment', 'partial'].includes(row.status)) return null;
    return { due, covered, full: covered === due && row.status === 'covered-by-payment',
      evidence: { source: coverage.source || 'Forecast.visaPaymentReconciliation', covered: covered / 100,
        due: due / 100, status: row.status, paymentIds: row.paymentIds.slice(), trust: 'calculated' } };
  }

  // The card ledger's carried lines (an unpaid remainder of the pay period just closed, rolled once into the
  // current one) as events: one event per line, worth the carried amount, dated as-of (it is past due), estimated,
  // labelled "carried from" its original date. Like any card minimum, what this period's payments put toward it is
  // the ledger's coverage of that line (coveredCardMinimum): the walks take only the uncovered remainder out
  // (withCoveredCardMinimums), and the Bills row keeps the carried amount planned with the paid part as actual, so
  // paying it never puts that cash back into the period (ARCHITECTURE.md, Balance After Deductions). The ledger is the
  // one authority; the walk and the Bills rows both read these same lines. Only lines whose pay period overlaps
  // [start, end]. A doubt about another row never drops a line: a ledger that is not ready keeps it whole, with nothing paid on it (#2440).
  // Each line has an identity of its own (`<obligation>#carried@<from>`), so the coupled debt and cash walks key it
  // apart from a minimum of the same obligation due the same day; carriedRemainder.obligationId names its debt. The
  // cash walk caps it at what the debt walk absorbed (`cap`, opts.obligationAbsorbed), like every other obligation: an
  // explicit null is unknown (omitted), a missing or zero absorption takes nothing out of cash.
  // The plan obligation a bill row or walk event is an occurrence of. A carried line has an identity of its own
  // (`<obligation>#carried@<from>`); every reader that maps a row to its plan obligation, card or debt reads it here.
  function billRowObligationId(row) {
    return row && row.carriedRemainder ? row.carriedRemainder.obligationId : row && row.id;
  }

  function carriedCardRemainderEvents(plan, asOf, coverage, start, end, cap) {
    if (!coverage || !Array.isArray(coverage.minimumCoverage)) return [];
    const cycle = spendingCycle(plan, asOf);
    if (!cycle || !savingsDate(cycle.start) || !savingsDate(asOf)) return [];
    const date = asOf > cycle.start ? asOf : cycle.start;
    if ((start && date < start) || (end && date > end)) return [];
    const out = [];
    for (const row of coverage.minimumCoverage) {
      if (!row || !row.carriedFrom || row.carriedInto !== cycle.start) continue;
      const due = savingsCents(row.due), covered = savingsCents(row.covered);
      if (!(due > 0) || covered == null || covered < 0 || covered > due) continue;
      const obligation = (plan.obligations || []).find(o => o && o.id === row.obligationId);
      if (!obligation || obligation.debtId === 'heloc') continue;
      const id = row.obligationId + '#carried@' + row.carriedFrom;
      // The cash walk's cap is what the debt walk absorbed of the uncovered remainder, the rule expandEvents applies
      // to every obligation: a capped line is already its remainder, so coverage is not taken off it again.
      let amount = due / 100;
      if (cap) {
        const key = date + ':' + id;
        if (Object.prototype.hasOwnProperty.call(cap, key) && cap[key] === null) continue;
        amount = Math.min(amount, cap[key] || 0);
        if (!(amount > 0)) continue;
      }
      out.push({ date, amount: -amount, kind: 'obligation', effect: 'payment', id,
        label: (obligation.label || obligation.name || row.obligationId) + ' (carried from ' + row.carriedFrom + ')',
        debtId: obligation.debtId, payingAccount: obligation.payingAccount, confidence: 'estimated',
        carriedRemainder: { obligationId: row.obligationId, from: row.carriedFrom, into: row.carriedInto, scheduledDate: row.scheduledDate, due: due / 100,
          covered: covered / 100, left: (due - covered) / 100, source: coverage.source || 'Forecast.visaPaymentReconciliation',
          trust: 'calculated' } });
    }
    return out;
  }

  const TRAJECTORY_MINIMUM_ACTUALS = Symbol();

  // The coupled cash and debt walks both read this one mapping: a covered
  // minimum already left cash and already reduced the observed card balance,
  // so each walk applies only its uncovered remainder (Atlas finding on #854).
  function withCoveredCardMinimums(plan, asOf, events, opts, window) {
    const holder = cardCoverageHolderFor(plan, asOf, opts);
    const read = { ...opts, cardCoverageReuse: holder };
    const coverage = probeCardCoverage(plan, asOf, read);
    // Road Ahead uses the posted minimum evidence without adding live rows to
    // its baseline schedule or changing the HELOC paying-side read.
    const actuals = opts[TRAJECTORY_MINIMUM_ACTUALS];
    const paymentCoverage = actuals ? probeCardCoverage(plan, asOf, { ...opts, currentPeriodActuals: actuals }) : coverage;
    const carried = window ? carriedCardRemainderEvents(plan, asOf, paymentCoverage, window.start, window.end, opts.obligationAbsorbed) : [];
    const walked = carried.length
      ? events.concat(carried).map((e, i) => [e, i]).sort((a, b) => String(a[0] && a[0].date).localeCompare(String(b[0] && b[0].date)) || a[1] - b[1]).map(p => p[0])
      : events;
    return walked.map(e => {
      const amt = e && e.kind === 'obligation' && !e.minimumPayment
        ? (e.minimumAmount != null ? e.minimumAmount : -e.amount) : null;
      const covered = amt > 0 ? coveredCardMinimum(plan, e, asOf, read, paymentCoverage) : null;
      if (!covered || covered.due !== savingsCents(amt)) return e;
      const left = (covered.due - covered.covered) / 100;
      return { ...e, amount: -left, ...(e.minimumAmount != null ? { minimumAmount: left } : {}),
        minimumCoverage: covered.evidence };
    });
  }

  // The packet occurrence key a calendar bill row's settlement read, kept
  // off the published row. Set only when the packet names the occurrence.
  const billRowObservationKeys = new WeakMap();
  // A future-window bill row whose occurrence the cash walk already settled
  // as prepaid (representedKeySet at the Forecast as-of) maps to that as-of.
  // Its cash left before any later opening, so that opening already holds
  // it (paidBillAlreadyInPaydayOpening). Beside the row, never on it.
  const prepaidBillSettledBy = new WeakMap();

  function calendarBillRowFromEvent(plan, event, asOf, represented, observed, cashAsOf, scheduleDate, opts) {
    const row = calendarBillRowFromEventInner(plan, event, asOf, represented, observed, cashAsOf, scheduleDate, opts);
    if (row && row.sortedPendingPayment !== true && observed && event.id && event.date && observed.has(event.id + '@' + event.date)) {
      billRowObservationKeys.set(row, event.id + '@' + event.date);
    }
    return row;
  }

  function calendarBillRowFromEventInner(plan, event, asOf, represented, observed, cashAsOf, scheduleDate, opts) {
    const amt = event.minimumAmount != null ? event.minimumAmount : -event.amount;
    if (!(amt > EPSILON)) return null;
    // D2: a carried remainder of a fixed bill paid in part is what is still
    // owed; the payment seen already counted it once, so it is never paid.
    const paid = event.partlyPaidRemainder !== true
      && calendarOccurrenceRepresented(represented, observed, event.id, event.date);
    // D2: a fixed bill paid in part stays still due for its remainder.
    const partPosted = paid ? fixedBillPartialPayment(event, amt, observed) : null;
    // OD-089: a sorted pending payment is the payment. It covers the plan, or what a posted part left of it, or it leaves the
    // remainder outstanding. A posted payment in full wins, so a later posting is not a second payment.
    const sortedPending = paid && !partPosted ? null : sortedPendingBillActual(opts, event);
    const partPaid = sortedPending ? null : partPosted;
    const planCents = partPosted ? partPosted.remainderCents : savingsCents(amt);
    const pendingCents = sortedPending ? savingsCents(Math.abs(sortedPending.actual)) : null;
    const pendingActual = sortedPending ? roundCent((pendingCents + (partPosted ? partPosted.paidCents : 0)) / 100) : null;
    const pendingCovers = !!(sortedPending && planCents != null && pendingCents != null
      && pendingCents >= planCents && pendingCents > 0);
    const pendingShort = !!(sortedPending && planCents != null && pendingCents != null
      && pendingCents > 0 && pendingCents < planCents);
    // Lead ruling (B5, 2026-12-05, from the #1832 notice): only a bill marked fixed keeps a remainder after a short payment;
    // for any other bill a short pending payment invents none, as a short posted payment does not.
    // So does a bill whose next piece is still to come (D136), as fixedBillPartialPayment reads a posted payment.
    const pendingPartial = pendingShort && ((event.amountFixed === true && event.confidence === 'confirmed')
      || sortedPending.morePieces === true);
    const pendingShortOpen = pendingShort && !pendingPartial;
    const inside = recurringInsideOpening(plan, event, cashAsOf);
    const due = scheduleDate || event.date;
    let settlement;
    let actual;
    let remaining;
    if ((paid && !sortedPending) || pendingCovers || pendingShortOpen) {
      settlement = 'represented';
      actual = sortedPending ? pendingActual : observedActual(observed, event.id, event.date);
      remaining = partPaid ? partPaid.remainderCents / 100 : 0;
    } else if (pendingPartial) {
      settlement = 'represented';
      actual = pendingActual;
      remaining = roundCent((planCents - pendingCents) / 100);
    } else if (inside) {
      // Assumed inside the opening cash, so cash walks skip it by its
      // settlement. It is still unconfirmed: the household disclosure keeps
      // it in "left to pay or confirm".
      settlement = 'opening';
      actual = null;
      remaining = roundCent(amt);
    } else if (due >= asOf) {
      settlement = 'upcoming';
      actual = 0;
      remaining = roundCent(amt);
    } else {
      settlement = 'unverified';
      actual = null;
      remaining = roundCent(amt);
    }
    const display = (paid || pendingCovers || pendingShortOpen || pendingPartial) && actual != null ? Math.abs(Number(actual)) : amt;
    const payment = (paid || pendingCovers || pendingShort) && actual != null ? billPaymentState(roundCent(amt), Number(actual)) : null;
    // The excess is a claim about the planned comparison, so it takes the
    // planned amount's provenance (incumbent rule, as in minimumPaymentFor:
    // only 'confirmed' is established). Confirmed -> calculated; estimated
    // -> estimated; unknown, null or absent confidence publishes no excess.
    const excessTrust = event.confidence === 'confirmed' ? 'calculated'
      : event.confidence === 'estimated' ? 'estimated' : null;
    const excess = payment && payment.excessCents > 0 && excessTrust ? payment.excessCents / 100 : null;
    // An occurrence assumed inside the dated opening cash has no payment
    // evidence. It never prints PAID (Bills audit of 57cb421).
    // A linked payment that is still pending, and is not a sorted bill payment, reads 'Payment pending' until a posted
    // payment links. A sorted pending payment has already settled above (OD-089). An occurrence a posted payment
    // settled is `paid` and wins.
    const pendingLinked = !paid && !sortedPending && pendingBillKeys(opts).has(event.id + '@' + event.date);
    // A pending linked payment that carries the bill-paid tie itself, and was not settled as a sorted bill payment,
    // counts as paid on the Stack Bills card, marked pending and never more certain than estimated.
    const pendingTie = pendingLinked && event.kind === 'bill' && event.cardPaid !== true
      && pendingTiedBillKeys(opts).has(event.id + '@' + event.date);
    // #2005: a pending payment the single-bill category names (and that the rule's own amount test accepted) ticks the bill
    // at first evidence. It is neither sorted nor tied: no figure reads it.
    const pendingCategory = pendingLinked && !pendingTie && event.kind === 'bill' && event.cardPaid !== true
      && pendingCategoryBillKeys(opts).has(event.id + '@' + event.date);
    const tiedInFull = sortedPending ? pendingPaysInFull(event, sortedPending) : paid && ordinaryBillPaidTie(event, observed);
    // A posted linked payment below the planned amount is Partly paid, at any shortfall (integer cents, the planned amount's
    // provenance as for the excess). It is a label only: status, settlement, actual, remaining and every total stay as
    // before, except on a bill derived `amountFixed: true` (#1355), which stays still due for its remainder (D2,
    // fixedBillPartialPayment).
    // Scheduled fees (tdfees, Grok Bot rule 17, LEDGER A): a posted linked fee pair below its allowance is Partly paid too.
    // The rest stays to confirm in the same period, estimated whatever the allowance's own confidence, and is never paid.
    // Only the incumbent posted pair links (no single leg, no pending, no matching); the figures stay as
    // scheduledFeeOccurrenceAmounts publishes them. A fee above its allowance keeps its excess and is flagged for review.
    const scheduledFee = event.id === 'tdfees';
    const partlyPaid = payment && payment.state === 'underpaid' && excessTrust && !tiedInFull ? {
      paymentState: 'partly-paid', shortfall: (payment.plannedCents - payment.paidCents) / 100,
      shortfallTrust: scheduledFee ? 'estimated' : excessTrust, shortfallSource: 'Forecast.billPaymentState' } : null;
    // A fallback date carries no payment confirmation. Use the recorded link cutover, not date confidence alone.
    const unconfirmedFallback = !paid && !sortedPending && !pendingLinked && !event.partlyPaidRemainder && event.kind === 'bill'
      && event.dateConfidence === 'estimated' && (plan.bills || []).some(bill => bill?.id === event.id
        && savingsDate(bill.dateFallbackFrom) && event.date >= bill.dateFallbackFrom);
    const status = partPaid || pendingPartial ? 'still due'
      : (paid || pendingCovers || pendingShortOpen) ? 'PAID'
      : pendingLinked ? 'pending'
      : unconfirmedFallback ? 'to confirm'
      : inside ? OPENING_BILL_STATUS
      : glanceBillStatus(settlement, asOf, due);
    const payingAccount = event.payingAccount || null;
    const sent = minimumPaymentFor(plan, event, asOf, opts);
    // A card minimum whose own household-categorized payment is still pending
    // reads Payment pending; the full minimum stays owed (cardMinimumPendingKeys).
    const pendingMinimum = !paid && !inside && !sent && !pendingLinked
      && event.kind === 'obligation' && event.effect === 'payment'
      && cardMinimumPendingKeys(plan, asOf).has(event.id + '@' + due);
    // The proof for this exact card occurrence was withdrawn by a later qualifying reversal: Bills keeps its own verdict (the
    // minimum stays due); Credit reads this flag and shows no paid check from the gross paying-side cash.
    const paymentReversed = !paid && !inside && !pendingLinked && event.kind === 'obligation' && event.effect === 'payment'
      && cardMinimumPendingKeys(plan, asOf, 'reversedPayments', 'reversedOn').has(event.id + '@' + due);
    // A minimum the card ledger already covered with a posted payment: that
    // cash left Bills once, in posted cash, so only an uncovered remainder
    // stays due. The planned amount must equal the ledger's due.
    const coveredMinimum = !paid && !inside && !sent && savingsCents(amt) != null
      ? coveredCardMinimum(plan, event, asOf, opts) : null;
    const minimumCovered = coveredMinimum && coveredMinimum.due === savingsCents(amt) ? coveredMinimum : null;
    const trustedBasis = paid && !sent ? observedSettlementBasis(observed, event.id, event.date) : null;
    return {
      id: event.id,
      label: event.label,
      kind: event.kind,
      date: due,
      planned: roundCent(amt),
      amount: roundCent(amt),
      actual: unconfirmedFallback ? null : actual,
      remaining,
      settlement,
      status,
      cardPaid: event.cardPaid === true,
      glanceKind: status === 'PAID' ? 'paid' : inside ? 'planned' : 'still-due',
      movement: householdMovement(display, 'out'),
      ...(partPaid || pendingPartial ? { partlyPaidRemainder: true } : {}),
      ...(pendingCovers || (pendingShortOpen && tiedInFull) ? { sortedPendingPayment: true } : {}),
      ...(pendingTie ? { billPaymentPendingTie: true } : {}),
      ...(pendingCategory ? { billPaymentPendingCategory: true } : {}),
      payingAccount,
      payerLabel: plannedPayerLabel(payingAccount, event.merchantPayingAccount, plan),
      ...(event.fundingAccount ? { fundingAccount: event.fundingAccount,
        merchantPayingAccount: event.merchantPayingAccount } : {}),
      needsDate: false,
      cardPaid: event.cardPaid === true,
      cashMinimum: event.cashMinimum === true,
      ...(event.occurrenceKey ? { occurrenceKey: event.occurrenceKey, scheduledDate: event.scheduledDate } : {}),
      ...(sent ? { ...sent, date: due, actual: null,
        remaining: sent.issuerMinimumStatus === 'satisfied' ? 0 : null,
        settlement: sent.issuerMinimumStatus === 'satisfied' ? 'represented' : 'unverified',
        status: sent.issuerMinimumStatus === 'satisfied' ? 'PAID' : 'unconfirmed',
        glanceKind: sent.issuerMinimumStatus === 'satisfied' ? 'paid' : 'unconfirmed' } : {}),
      ...(minimumCovered ? minimumCovered.full
        ? { actual: minimumCovered.evidence.paid ?? minimumCovered.evidence.covered, remaining: 0, settlement: 'represented', status: 'PAID',
          glanceKind: 'paid', movement: householdMovement(minimumCovered.evidence.paid ?? minimumCovered.evidence.covered, 'out'),
          minimumCoverage: minimumCovered.evidence }
        : { actual: minimumCovered.evidence.covered,
          remaining: (minimumCovered.due - minimumCovered.covered) / 100, minimumCoverage: minimumCovered.evidence } : {}),
      ...(trustedBasis ? { settlementBasis: trustedBasis } : {}),
      ...(pendingLinked ? { paymentPending: true } : {}),
      ...(paymentReversed ? { paymentReversed: true } : {}),
      ...(pendingMinimum && !minimumCovered ? { status: 'pending', paymentPending: true } : {}),
      ...(partlyPaid && !sent && !minimumCovered && !trustedBasis ? partlyPaid : {}),
      ...occurrenceTrustFields(event),
      // #821 finding 11: paid on an owner trust rule, not seen. Only a
      // confirmed tag weakens to estimated; a less certain one stays.
      ...(trustedBasis ? trustWeakenedConfidence(event) : {}),
      // A schedule-trusted settlement saw no payment, so it has no excess.
      ...(excess != null && !sent && !minimumCovered && !trustedBasis
        ? { excess, excessTrust, excessSource: 'Forecast.billPaymentState', ...(scheduledFee ? { excessReview: true } : {}) } : {}),
    };
  }

  // The scheduled two-account fee receipt is already qualified by the
  // incumbent observer. Keep its authored allowance separate from posted
  // expense: lower expense leaves a reserve; higher expense raises period
  // cost. This never recognizes an arbitrary Bank fees category or replays
  // a cash/debt movement.
  function scheduledFeeOccurrenceAmounts(row) {
    if (!row || row.id !== 'tdfees' || row.kind !== 'bill'
      || row.status !== 'PAID' || row.settlement !== 'represented'
      || row.settledInOpening === true || row.needsDate
      || typeof row.planned !== 'number' || !Number.isFinite(row.planned) || row.planned < 0
      || typeof row.actual !== 'number' || !Number.isFinite(row.actual) || row.actual < 0) return null;
    const plannedAllowance = roundCent(row.planned);
    const recordedExpense = roundCent(row.actual);
    return {
      source: 'Forecast.scheduledFeeAllowance',
      plannedAllowance,
      recordedExpense,
      remainingAllowance: roundCent(Math.max(0, plannedAllowance - recordedExpense)),
      periodCost: roundCent(Math.max(plannedAllowance, recordedExpense)),
    };
  }

  function scheduledFeeReserve(bills) {
    return roundCent((bills || []).reduce((sum, row) =>
      sum + (row && row.scheduledFeeAllowance ? row.scheduledFeeAllowance.remainingAllowance : 0), 0));
  }

  // A6: true when a published bill row carries an unknown amount (set
  // only by calendarBillSections from scheduledAmountUnknowns). A total
  // over such rows is unknown, never the sum of the known rows.
  function billRowsAmountUnknown(rows) {
    return (rows || []).some(r => r && r.amountUnknown === true
      && !(r.status === 'PAID' && r.actual != null && isFinite(Number(r.actual))));
  }

  // Legacy saved closes may still contain a disclosure-only carried row.
  function isCarriedBillRow(row) {
    return !!(row && row.carriedToCurrentPeriod === true);
  }

  // A dated obligation with no statement and no configured price: disclose the
  // canonical cash-card occurrence without pricing or settling it. An authored
  // null is a malformed configured amount, not the absence of an amount field.
  function unpricedCashCardMinimum(plan, gap, context = stackBillPartContext(plan)) {
    if (gap.carrier !== 'obligation' || gap.reason !== 'scheduled-amount-unknown'
        || gap.dateUnknown || !savingsDate(gap.date) || gap.scheduledDate !== gap.date
        || gap.cashMinimum || gap.principalShareUnknown) return null;
    const id = String(gap.id), card = context.cardOf.get(id);
    if (!card || card === 'heloc' || context.mortgageIds.has(id)) return null;
    const matches = (plan.obligations || []).filter(row => row && String(row.id) === id);
    const row = matches[0];
    if (matches.length !== 1 || row.jointCash === false || Object.hasOwn(row, 'amount') || row.amountSchedule != null
        || (row.statementOccurrences != null
          && (!Array.isArray(row.statementOccurrences) || row.statementOccurrences.length))) return null;
    return row;
  }

  function calendarBillSections(plan, asOf, opts) {
    opts = opts || {};
    const windows = opts.periodWindows || operatingPayPeriodWindows(plan, asOf);
    const span = coveringSpan(windows);
    if (!span) {
      return { billSections: [], bills: [], undatedBills: [] };
    }
    const represented = representedKeySet(plan, opts, asOf);
    const observed = representedActualMap(opts);
    const cashAsOf = settlementOpeningDate(plan, asOf);
    const expanded = expandEvents(plan, span.start, span.end,
      Object.assign({}, opts, { keepRepresented: true }));
    // The card ledger's carried lines (one unpaid remainder of the pay period just closed, rolled once) are Bills
    // rows of their own, read from the same ledger lines the walk reads, and only for a caller that bound a coverage
    // holder (the same opt-in as every other card-coverage read on these rows).
    const carriedRows = cardCoverageHolderMatches(opts.cardCoverageReuse, plan, asOf, opts)
      ? carriedCardRemainderEvents(plan, asOf, probeCardCoverage(plan, asOf, opts), span.start, span.end) : [];
    const events = carriedRows.length ? expanded.concat(carriedRows) : expanded;
    const seen = new Set();
    const buckets = {};
    for (let i = 0; i < windows.length; i++) {
      buckets[windows[i].id] = [];
    }
    // An occurrence belongs to its scheduled operating window, including
    // when that window has closed without payment evidence.
    const pushRow = (due, row) => {
      const window = windowContainingDate(windows, due);
      if (!window || !row) return;
      // Budget's next window and every further timeline window have role
      // future. An occurrence after the Forecast financial date stays in
      // this period and in the bill load, but every household-facing
      // settlement disclosure treats it as not yet paid. Status, glance,
      // settlement, and remaining all follow that rule, so Paid bills and
      // Remaining bills do not still count it as paid. planned and amount
      // stay, so periodBillLoad and Balance After Deductions do not move.
      // The observed actual and excess are cleared and movement returns to
      // the scheduled amount (problem 9). A date on or before asOf, and every active or
      // lookback window, keep the incumbent status. An opening-settled
      // row is not rewritten: it is never PAID and stays out of the close.
      // Owner, Dale (#821 6961042821): an occurrence paid early counts in
      // the pay period it is planned in. When the cash walk's own settled set
      // (`represented`, the opening's prepaid occurrence) holds it, the
      // payment already left cash on or before asOf: the row stays Paid in
      // its planned period, owes nothing there, and its cash is outside every
      // later opening. Only when an observed actual covers the occurrence:
      // a missing amount never counts (representation proves the occurrence,
      // not the amount), and an observed actual below plan is a partial; both
      // keep the demotion below, so a future period never holds less than it
      // may still owe (lead rulings on #821 6961042821 and #1301; partial
      // remainders are a separate rule). Evidence the walk does not settle on
      // is demoted too, as before.
      const coversOccurrence = row.actual != null && Number.isFinite(Number(row.actual))
        && row.planned != null && Number.isFinite(Number(row.planned)) && Number(row.planned) !== 0
        && Math.round(Math.abs(Number(row.actual)) * 100) >= Math.round(Math.abs(Number(row.planned)) * 100);
      // Settled in full by the payment's own evidence, as Grok Bot agreed
      // (Plan #6, H2-4): a VERIFIED posted payment, already tied to this bill
      // by billPaymentVerified (posted, linked to this one occurrence only,
      // "bill verified"), settles it at the verified amount even below plan.
      // A pending, unlinked, shared or inferred payment does not, and
      // unverified and partial underpayments stay owed. A sent card minimum is
      // NOT carried here: future minimums keep their planned publication with
      // money sent shown separately (465464bf; H2-5 goes to the desk).
      const verifiedSettles = !coversOccurrence && billPaymentVerified(row, asOf, opts);
      const prepaidByWalk = window.role === 'future' && row.date && asOf && row.date > asOf
        && row.status === 'PAID' && represented && represented.has(row.id + '@' + row.date)
        && (coversOccurrence || verifiedSettles);
      // D2: a fixed bill paid in part early, on the walk's own settled set:
      // the paid part left cash on or before asOf, so the row keeps it as
      // paid in its planned period and owes only its remainder there; a
      // later opening already holds the paid part.
      const prepaidPartial = !prepaidByWalk && window.role === 'future' && row.date && asOf && row.date > asOf
        && row.partlyPaidRemainder === true && row.settlement === 'represented'
        && represented && represented.has(row.id + '@' + row.date);
      if (prepaidByWalk || prepaidPartial) prepaidBillSettledBy.set(row, asOf);
      // TICKFAM2 (VERC-TICKFAM finding 1): a SORTED PENDING payment of this occurrence (the observer bound its debit to it; it is in the packet
      // as of the as-of) keeps its row PAID at the pending actual in the future window, so a payment above the plan replaces the plan there
      // as it does in its own period (TICK3b). Additive to the two exemptions above; no opening cash holds it yet (it is still pending), so
      // prepaidBillSettledBy is NOT set and the later opening is not discounted.
      const pendingByWalk = !prepaidByWalk && !prepaidPartial && window.role === 'future' && row.date && asOf && row.date > asOf
        && row.sortedPendingPayment === true && row.status === 'PAID' && row.settlement === 'represented'
        && !!sortedPendingBillActual(opts, row);
      if (!prepaidByWalk && !prepaidPartial && !pendingByWalk && window.role === 'future' && row.date && asOf && row.date > asOf
          && row.settlement !== 'opening' && row.settledInOpening !== true
          && (row.status === 'PAID' || row.glanceKind === 'paid'
            || row.settlement === 'represented')) {
        row.status = 'planned';
        row.glanceKind = 'planned';
        if (row.settlement === 'represented') row.settlement = 'upcoming';
        delete row.settlementBasis;
        const assigned = row.amountUnknown === true ? null
          : row.planned != null && isFinite(Number(row.planned))
            ? Math.abs(Number(row.planned))
            : Math.abs(Number(row.amount) || 0);
        row.remaining = assigned == null ? null : roundCent(assigned);
        // A bill disclosed as not yet paid must not keep an observed actual
        // while claiming the full amount is still owed (state-machine map,
        // problem 9). Restore the native upcoming face: actual 0, no excess,
        // and the scheduled movement. The source receipt in representedActuals
        // is untouched, and planned / amount (the assigned load) stay.
        row.actual = 0;
        row.movement = assigned == null ? null : householdMovement(assigned, 'out');
        delete row.excess;
        delete row.excessTrust;
        delete row.excessSource;
        delete row.excessReview;
        delete row.paymentState;
        delete row.shortfall;
        delete row.shortfallTrust;
        delete row.shortfallSource;
        delete row.partlyPaidRemainder;
      }
      // Only this active period owns the still-unspent allowance. A paid
      // historical occurrence cannot reserve it again in a later period.
      // A qualified receipt may post before its scheduled date; the native
      // posting date, rather than that future due, owns cash effectiveness.
      if (window.role === 'active' && row.date >= window.start && row.date <= window.end
          && observedPostedOn(observed, row.id, row.date, row.date) <= asOf) {
        const fee = scheduledFeeOccurrenceAmounts(row);
        if (fee) row.scheduledFeeAllowance = fee;
      }
      buckets[window.id].push(row);
    };
    for (const event of events || []) {
      if (!event || !event.date) continue;
      if (event.kind === 'income' || event.kind === 'noncash') continue;
      if (event.kind !== 'obligation' && event.kind !== 'bill') continue;
      if (event.kind === 'obligation' && event.effect === 'capitalise') continue;
      if (event.jointCash === false && !event.cardPaid) continue;
      // Explicit savings-funded costs already belong to fundingSequence / Savings
      // and Stage 2 planned spending. Keep their native expense and reserve
      // draw, without also charging the paycheck Bills waterfall.
      if (isSavingsFundedPaydayBillEvent(event, plan)) continue;
      const scheduleDate = calendarBillScheduleDate(plan, event);
      const due = event.date;
      if (due < span.start || due > span.end) continue;
      const key = (event.id || event.label || '') + '@' + due + (event.carriedRemainder ? '#carried@' + event.carriedRemainder.from : '');
      if (seen.has(key)) continue;
      seen.add(key);
      const row = calendarBillRowFromEvent(plan, event, asOf, represented, observed, cashAsOf, due, opts);
      if (row && event.carriedRemainder) row.carriedRemainder = { ...event.carriedRemainder };
      // Written here and read by the bill-row printers only. Nothing in
      // Forecast reads it back: a guessed stand-in decides no window, no
      // amount, and whether no other row is listed.
      if (row && scheduleDate && scheduleDate !== due) row.scheduledDue = scheduleDate;
      pushRow(due, row);
    }
    // A6 (#726): an occurrence whose amount the one authority
    // (scheduledAmountUnknowns) names unknown emits no event, so it is
    // listed here with every amount field null — never dropped, never $0.
    // A closed period also retains a cash minimum with a missing price.
    const disabledBills = new Set(opts.disabled || []);
    const unknownInputs = scheduledAmountUnknowns(plan, span.start, span.end,
      Object.assign({}, opts, { keepRepresented: true }));
    const nextMinimumWindow = windows.find(window => window.role === 'future');
    for (const u of unknownInputs) {
      if (!u || u.dateUnknown || !u.date || disabledBills.has(u.id)) continue;
      const host = windowContainingDate(windows, u.date);
      if (!host) continue;
      const bill = u.carrier === 'bill' && (plan.bills || []).find(b => b && b.id === u.id);
      const minimum = u.carrier === 'obligation' && host.role === 'lookback'
        && (plan.obligations || []).find(o => o && o.id === u.id && !o.nonCash
          && o.effect !== 'capitalise' && o.jointCash !== false);
      const unpriced = (host.role === 'active' || host === nextMinimumWindow) && unpricedCashCardMinimum(plan, u);
      const source = bill || minimum || unpriced;
      if (!source || (bill && (billOffPaydayWaterfall(bill, plan) || isSavingsFundedPaydayBill(bill, plan)))) continue;
      const key = (source.id || source.label || '') + '@' + u.date;
      if (seen.has(key)) continue;
      const paid = !unpriced && calendarOccurrenceRepresented(represented, observed, source.id, u.date);
      seen.add(key);
      // Opening inclusion is not payment proof. Keep the same disclosure
      // as calendarBillRowFromEvent without manufacturing its missing price.
      const inside = !paid && recurringInsideOpening(plan,
        { id: source.id, date: u.date, kind: u.carrier }, cashAsOf);
      const settlement = paid ? 'represented' : inside ? 'opening'
        : u.date >= asOf ? 'upcoming' : 'unverified';
      const actual = paid ? observedActual(observed, source.id, u.date) : null;
      const payingAccount = bill ? billCashPayingAccount(bill, plan) : source.payingAccount;
      const row = {
        id: source.id,
        label: source.label,
        kind: u.carrier,
        date: u.date,
        planned: null,
        amount: null,
        actual,
        remaining: paid ? 0 : null,
        settlement,
        status: paid ? 'PAID' : inside ? OPENING_BILL_STATUS : glanceBillStatus(settlement, asOf, u.date),
        glanceKind: paid ? 'paid' : inside ? 'planned' : 'still-due',
        movement: null,
        confidence: source.confidence || 'estimated',
        plannedTrust: 'unavailable',
        displayAmountTrust: 'unknown',
        amountUnknown: true,
        payingAccount,
        payerLabel: plannedPayerLabel(payingAccount, null, plan),
        cardPaid: !!bill && isCardPaidBill(bill, plan),
        needsDate: false,
      };
      if (!unpriced && observed.has(key)) {
        billRowObservationKeys.set(row, key);
        const basis = observedSettlementBasis(observed, source.id, u.date);
        if (basis) Object.assign(row, { settlementBasis: basis }, trustWeakenedConfidence(row));
      }
      pushRow(u.date, row);
    }
    // Planned cash minimum for a capitalising obligation. expandEvents now
    // emits that cash as kind:obligation; the seen key de-dupes this print
    // so the Budget bills list still shows it once. Not a second copy of
    // the capitalise row.
    for (const o of (plan && plan.obligations) || []) {
      for (const occ of capitalisingCashMinimumOccurrences(o, span.start, span.end)) {
        const key = (o.id || o.cashLabel || '') + '@' + occ.date;
        if (seen.has(key)) continue;
        seen.add(key);
        const payingAccount = occ.payingAccount;
        pushRow(occ.date, {
          id: o.id,
          label: occ.label,
          kind: 'obligation',
          date: occ.date,
          planned: occ.amount,
          amount: occ.amount,
          actual: null,
          remaining: occ.amount,
          settlement: paydaySettlementState(occ.date, asOf),
          status: glanceBillStatus(paydaySettlementState(occ.date, asOf), asOf, occ.date),
          glanceKind: 'still-due',
          movement: householdMovement(occ.amount, 'out'),
          confidence: occ.confidence,
          payingAccount,
          payerLabel: plannedPayerLabel(payingAccount),
          needsDate: false,
          cashMinimum: true,
        });
      }
    }
    // A recurring card minimum dated before its firstDue is not listed: the
    // plan's own firstDue starts the schedule later, so that earlier minimum
    // is no assigned occurrence and is deducted nowhere. Listing it as a
    // disclosure row put it in the printed period total while Balance After
    // Deductions left it out (#977 pre-review). Saved closes that already
    // hold such a row keep it; billInPeriodAssignedLoad still leaves it out.
    const sortRows = rows => rows.sort((a, b) =>
      String(a.date || '').localeCompare(String(b.date || ''))
      || String(a.label || '').localeCompare(String(b.label || '')));
    const displayedBillAbs = r => {
      if (!r) return 0;
      if (r.movement != null && isFinite(Number(r.movement))) {
        return Math.abs(Number(r.movement)) + partlyPaidRemainderAbs(r);
      }
      if (r.status === 'PAID') {
        const raw = r.actual != null ? r.actual
          : (r.amount != null ? r.amount : r.planned);
        return Math.abs(Number(raw) || 0);
      }
      const raw = r.remaining != null ? r.remaining
        : (r.amount != null ? r.amount : r.planned);
      return Math.abs(Number(raw) || 0);
    };
    const sectionFor = window => {
      const rows = sortRows(buckets[window.id] || []);
      // An undated bill could belong to every reachable forward window.
      // Its absence from the dated rows does not establish a zero total.
      const amountUnknown = billRowsAmountUnknown(rows) || window.role !== 'lookback'
        && unknownInputs.some(u => {
          if (u.carrier !== 'bill' || !u.dateUnknown) return false;
          if (u.from && u.from > window.end || u.through && u.through < window.start) return false;
          const bill = (plan.bills || []).find(b => b && b.id === u.id);
          return bill && !disabledBills.has(bill.id) && !billOffPaydayWaterfall(bill, plan)
            && !isSavingsFundedPaydayBill(bill, plan);
        });
      const total = amountUnknown ? null : roundCent(rows.reduce((s, r) =>
        s + (r && r.scheduledFeeAllowance ? r.scheduledFeeAllowance.periodCost : displayedBillAbs(r)), 0));
      const remainingTotal = amountUnknown ? null : roundCent(rows.reduce((s, r) => {
        if (!r || r.needsDate) return s;
        if (r.scheduledFeeAllowance) return s + r.scheduledFeeAllowance.remainingAllowance;
        if (r.status === 'PAID') return s;
        const raw = r.remaining != null ? Math.abs(Number(r.remaining))
          : Math.abs(Number(r.amount) || 0);
        return s + raw;
      }, 0));
      return {
        id: window.id,
        label: window.label,
        rangeLabel: window.rangeLabel || null,
        start: window.start,
        end: window.end,
        rows,
        total,
        remainingTotal,
        ...(amountUnknown ? { amountUnknown: true } : {}),
      };
    };
    const billSections = windows.map(sectionFor);
    const undatedBills = [];
    for (const bill of (plan && plan.bills) || []) {
      if (!bill || !billNeedsDate(bill)) continue;
      if (!billIsHouseholdObligation(bill)) continue;
      if (isSavingsFundedPaydayBill(bill, plan)) continue;
      const fundingAccount = billFundingAccount(bill, plan);
      const payingAccount = billCashPayingAccount(bill, plan);
      // A6: an unknown amount stays null here, never $0.
      const known = scheduledInputState(bill, 'bill').amount;
      const amount = known == null ? null : roundCent(Math.abs(known));
      undatedBills.push({
        id: bill.id,
        label: bill.label,
        kind: 'bill',
        date: null,
        planned: amount,
        amount,
        actual: null,
        remaining: amount,
        settlement: null,
        status: 'needs-date',
        glanceKind: 'still-due',
        movement: amount == null ? null : householdMovement(amount, 'out'),
        confidence: confidenceOrEstimated(bill.confidence),
        displayAmountTrust: billScheduleDisplayTrust({ confidence: confidenceOrEstimated(bill.confidence) }),
        payingAccount,
        payerLabel: plannedPayerLabel(payingAccount, fundingAccount && bill.payingAccount, plan),
        ...(fundingAccount ? { fundingAccount, merchantPayingAccount: bill.payingAccount } : {}),
        needsDate: true,
        dateNote: 'date unavailable',
      });
    }
    return {
      billSections,
      bills: billSections.reduce((all, sec) => all.concat(sec.rows || []), []),
      undatedBills,
    };
  }

  return {
    billPaymentState, billPaymentHistorySummary, fixedBillPartialPayment, recurringInsideOpening,
    calendarOccurrenceRepresented, coveredCardMinimum, carriedCardRemainderEvents, billRowObligationId, TRAJECTORY_MINIMUM_ACTUALS,
    withCoveredCardMinimums, billRowObservationKeys, prepaidBillSettledBy, scheduledFeeReserve,
    qualifiedBillTerms, billRowsAmountUnknown, isCarriedBillRow, calendarBillSections, settlesSortedPendingBill, sortedPendingBillActual, pendingBillAnswer, billEventsToPay, pendingBillReplacement, withPendingBillCashHolds, unpricedCashCardMinimum,
  };
});
