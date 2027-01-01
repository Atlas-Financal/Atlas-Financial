'use strict';

// Dale 2026-10-07: exact Lunch Money categorization is household minimum
// confirmation. Observation only: no provider/canonical write, issuer receipt,
// recurrence or financial calculation authority is introduced here.
const Forecast = require('../public/forecast.js');
const crypto = require('crypto');
const SOURCE = 'lunchmoney-minimum-category';
const CATEGORIES = Object.freeze({
  'Minimum payment - Triangle Mastercard': 'triangle',
  'Minimum payment - Amazon Mastercard': 'mbna',
  'Minimum payment - TD Emerald Flex': 'tdcc',
  'Minimum payment - TD Cash Back Visa': 'cashback',
  'Minimum payment - TD Travel Visa': 'travelvisa',
});
const CARD_IDS = new Set(Object.values(CATEGORIES));
// A "card payment: <card>" note is evidence only for the TD cards, whose
// issuer receipt is the card's own posted PAYMENT - THANK YOU credit. Triangle
// and MBNA have no card feed and stay To confirm (lead dispatch U4, option A).
const NOTE_CARD_IDS = new Set(['cashback', 'travelvisa', 'tdcc']);
// Asked of the same few hundred dates hundreds of thousands of times in one observation. Pure, and only true or false is kept.
const isoRead = new Map();
const iso = value => {
  let known = isoRead.get(value);
  if (known === undefined) {
    known = isoText(value);
    if (typeof value !== 'string' || value.length > 10) return known;
    if (isoRead.size >= 8192) isoRead.clear();
    isoRead.set(value, known);
  }
  return known;
};
const isoText = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
  && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const cents = value => typeof value === 'number' && Number.isFinite(value)
  && Number.isSafeInteger(Math.round(value * 100))
  && Math.abs(value * 100 - Math.round(value * 100)) < 1e-7 ? Math.round(value * 100) : null;

function categoryDebt(category) {
  return category && !category.isIncome && !category.isGroup && !category.archived
    && category.excludeFromBudget === true && category.excludeFromTotals === true
    && typeof category.name === 'string' && Object.hasOwn(CATEGORIES, category.name)
    ? CATEGORIES[category.name] : null;
}

const STATEMENT_NOTE = 'card-statement-minimum-note';
// Existing issuer reversal identity. Only its boolean may leave the
// observer. A merchant refund or an ordinary purchase is not a return.
function paymentReversal(tx) {
  // A separate issuer fee is not the payment being returned.
  if (/^\s*payment reversal fee\s*$/i.test(tx.originalName || tx.payee || '')) return false;
  return /payment.*revers|revers.*payment/i.test(`${tx.payee || ''} ${tx.originalName || ''}`);
}
function statementNote(text) {
  const lines = typeof text === 'string' ? text.split(/\r?\n/).filter(line => /^\s*minimum:/i.test(line)) : [];
  if (!lines.length) return undefined;
  const match = lines.length === 1 && /^\s*minimum: ([^,;]+), (\d{4}-\d{2}-\d{2}) statement\s*$/i.exec(lines[0]);
  if (!match || !iso(match[2])) return null;
  const card = Object.entries(CATEGORIES).find(([name]) => name.slice('Minimum payment - '.length).toLowerCase() === match[1].toLowerCase())?.[1];
  return card ? { card, statementDate: match[2] } : null;
}

// An unqualified early debit must not settle a minimum by a second,
// date-only fallback. Reuse the strict parser and never expose the note.
function precedesMarkedStatement(tx, noted, payeeCard) {
  const marker = statementNote(tx.notes);
  // A disagreement between two named cards must not bypass the guard.
  return !!marker && iso(tx.date) && tx.date < marker.statementDate
    && [noted, tx.minimumCategoryDebt, payeeCard].some(card => CARD_IDS.has(card));
}

// The note names a statement that a newer one had already followed when the money was sent: it pays nothing of the newer one.
function namesOlderStatement(tx, noted) {
  const marker = statementNote(tx.notes);
  if (!marker || marker.card !== noted || !iso(tx.date)) return false;
  const [year, month, day] = marker.statementDate.split('-').map(Number);
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return tx.date >= new Date(Date.UTC(year, month, Math.min(day, last))).toISOString().slice(0, 10);
}

// Which of this card's statements the note names.
function statementNamed(tx, noted) {
  const marker = statementNote(tx.notes);
  return marker && marker.card === noted ? marker.statementDate : null;
}

// The note names this card's statement that had closed when the money was sent: the payment is for its minimum first.
function namesStatement(tx, noted) {
  const marker = statementNote(tx.notes);
  return !!marker && marker.card === noted && iso(tx.date) && tx.date >= marker.statementDate && !namesOlderStatement(tx, noted);
}

function observe(input) {
  const { plan, accountMap, asOf, transactionWindow: window, pendingCoverage,
    transactions = [], matchesIdentity, matchesPendingIdentity, matchesReversalIdentity, alreadyAllocated, cycleOpensOn,
    isExplicitlyPosted, coverageReference, payeeCardDestination, statementCloseForDue } = input;
  const packet = { source: SOURCE, asOf, payments: [], disagreements: [] };
  if (!iso(asOf) || !window || window.complete !== true || window.hasMore === true
      || window.truncated === true || !iso(window.startDate) || !iso(window.endDate)
      || window.endDate < asOf || pendingCoverage?.complete !== true
      || typeof cycleOpensOn !== 'function') return packet;
  const mapping = tx => (accountMap?.mappings || []).find(m =>
    String(m.providerAccountId) === String(tx.providerAccountId));
  // Work from the current complete observation, never a previous derived packet.
  const schedule = { ...plan, opening: undefined, cardMinimumCategoryEvidence: undefined };
  const events = Forecast.expandEvents(schedule, Forecast.addDays(asOf, -62), Forecast.addDays(asOf, 62));
  const ownerDebits = new Set((plan.obligations || []).flatMap(row =>
    Array.isArray(row.sentPayments) ? row.sentPayments.map(p => p?.debitId).filter(Boolean) : []));
  // Owner allocations by debit, to compare with the ledger's own link (Grok Bot Q2, Plan #6,
  // 2026-11-17): same debit and occurrence, the owner record wins; a different card or
  // occurrence is a disagreement, so neither counts and the debit reads To confirm.
  const ownerByDebit = new Map();
  for (const row of plan.obligations || []) for (const owner of Array.isArray(row.sentPayments) ? row.sentPayments : []) {
    if (!owner || typeof owner.debitId !== 'string') continue;
    const list = ownerByDebit.get(owner.debitId) || [];
    list.push({ id: row.id, scheduledDate: owner.scheduledDate });
    ownerByDebit.set(owner.debitId, list);
  }
  const verifiedIndependentOwnerDebitIds = [];
  for (const row of plan.obligations || []) for (const owner of Array.isArray(row.sentPayments) ? row.sentPayments : []) {
    if (owner?.confirmed !== true || owner.pending !== false || owner.currency !== 'cad'
        || !/^[a-f0-9]{64}$/.test(owner.debitId || '')) continue;
    const linked = transactions.filter(tx => isExplicitlyPosted?.(tx) === true
      && tx.pending !== true && !tx.contradictoryEvidence && !tx.isGroup && !tx.parentId
      && tx.currency === 'cad' && iso(tx.date) && tx.date <= asOf
      && tx.date >= window.startDate && tx.date <= window.endDate && tx.date === owner.postedOn
      && cents(tx.amount) > 0 && cents(tx.amount) === cents(owner.amount)
      && mapping(tx)?.atlasRole === 'household-cash'
      && mapping(tx)?.canonical?.id === owner.fundingAccountId
      // Owner allocation already names its purpose/card. This verifies only
      // its explicit hash-to-provider movement link, not a new merchant match.
      && crypto.createHash('sha256').update(SOURCE + ':' + tx.providerTransactionId).digest('hex') === owner.debitId);
    if (linked.length === 1) verifiedIndependentOwnerDebitIds.push(owner.debitId);
  }
  const hits = [], pendingHits = [];
  // Posted rows up to the day read, for the two searches for a return below. Which of them are dated on or after a payment is asked there.
  let settledRows = null;
  const settledFrom = tx => (settledRows ||= transactions.filter(other => other.pending !== true
    && other.currency === 'cad' && iso(other.date) && other.date <= asOf)).filter(other => other !== tx && other.date >= tx.date);
  for (const tx of transactions) {
    // An exact minimum category is household confirmation (Dale 2026-10-07).
    // Otherwise a note naming exactly one TD card is a candidate, kept only if
    // card coverage pairs it with that card's posted credit (qualifyNotePayments).
    // The category, when present, wins unchanged.
    const noted = Forecast.cardPaymentNoteDestination({ notes: tx.notes });
    const byCategory = CARD_IDS.has(tx.minimumCategoryDebt) ? tx.minimumCategoryDebt
      : tx.pending === true && CARD_IDS.has(tx.pendingMinimumCategoryDebt) ? tx.pendingMinimumCategoryDebt : null;
    const byNote = !byCategory && NOTE_CARD_IDS.has(noted) && typeof coverageReference === 'function' ? noted : null;
    const explicit = statementNote(tx.notes);
    const debtId = explicit?.card || byCategory || byNote;
    if (explicit !== undefined && (!explicit || isExplicitlyPosted?.(tx) !== true
      || tx.pending !== false || (noted && noted !== explicit.card) || (byCategory && byCategory !== explicit.card))) continue;
    const map = mapping(tx), amount = cents(tx.amount);
    // A pending debit is a label candidate only (Payment pending), and only by
    // the exact minimum category: a note needs the card's posted credit.
    const pendingCandidate = !explicit && tx.pending === true && !!byCategory;
    // A category, a payee identity and a "card payment:" note that name
    // different definite cards are a conflict (lead rulings, ATLAS LEAD 11,
    // 2026-11-19; Atlas blocker on #1412): neither wins, so it pays no card's
    // minimum and gets no pending label. An owner record of the debit still
    // decides it (the owned branch below).
    const payeeCard = (byCategory || explicit) && typeof payeeCardDestination === 'function' ? payeeCardDestination(tx) : null;
    const noteConflict = !!byCategory && Forecast.cardPaymentDestinationConflict({ notes: tx.notes,
      minimumCategoryDebt: byCategory, ...(payeeCard ? { cardPaymentDestination: payeeCard } : {}) });
    // The marker assigns purpose to an already identified paying-side card debit.
    if (explicit && ((payeeCard && payeeCard !== explicit.card)
        || ![noted, byCategory, payeeCard].includes(explicit.card))) continue;
    // A not-yet-closed statement cannot take a
    // qualifying payment away from the current minimum. Keep the card
    // conflict checks above, and require the ordinary evidence below.
    const premature = !!explicit && tx.date < explicit.statementDate;
    if (premature && !byCategory && !byNote) continue;
    const assigned = !!explicit && !premature;
    if (!debtId || (tx.pending === true && !pendingCandidate) || tx.contradictoryEvidence === true
        || tx.isGroup || tx.parentId || tx.currency !== 'cad' || tx.isIncome === true
        || !(amount > 0) || !iso(tx.date) || tx.date > asOf || tx.date < window.startDate
        || tx.date > window.endDate || map?.atlasRole !== 'household-cash'
        || map.canonical?.collection !== 'cash'
        || !['chequing-a', 'chequing-b'].includes(map.canonical.id)
        || /refund|revers|return/i.test(`${tx.payee || ''} ${tx.originalName || ''}`)) continue;
    const debitId = crypto.createHash('sha256').update(SOURCE + ':' + tx.providerTransactionId).digest('hex');
    // Stable identity is consumed once across all owner allocations, not only
    // the occurrence currently selected by the provider lookup window.
    const owned = ownerDebits.has(debitId);
    // Pending evidence is label-only: it never reaches ownership, allocation or
    // disagreements. A pending debit the owner already records leaves the owner
    // result as it is and gets no Payment pending label.
    if (pendingCandidate && owned) continue;
    if (!owned && alreadyAllocated?.(tx)) continue;
    const rows = (plan.obligations || []).filter(r => r.debtId === debtId
      && r.effect === 'payment' && !r.nonCash && r.payingAccount === map.canonical.id
      && (r.sentPayments == null || Array.isArray(r.sentPayments)));
    const compatible = [];
    for (const row of rows) {
      // The note names the card; its identity is proved by coverage's pairing.
      if (!assigned && !byNote && !(pendingCandidate
        ? typeof matchesPendingIdentity === 'function' && matchesPendingIdentity(tx, row)
        : matchesIdentity(tx, row))) continue;
      const debt = (plan.debts || []).find(d => d.id === debtId);
      for (const event of events.filter(e => e.id === row.id && e.kind === 'obligation')) {
        if (tx.date < cycleOpensOn(event.date, debt?.statementCloseDay)
            || tx.date > Forecast.addDays(event.date, 7)) continue;
        if (premature && tx.date > event.date) continue;
        const original = event.scheduledDate || event.date;
        if (assigned) {
          const close = statementCloseForDue?.(original, debt?.statementCloseDay);
          // A moved due date must not change which cycle the note names.
          // If the schedule and effective due point to different closes, the
          // note is not sufficient to choose one.
          if (!iso(close) || close !== explicit.statementDate
              || close !== statementCloseForDue?.(event.date, debt?.statementCloseDay)) continue;
        }
        // An issuer minimum still owing already reflects payments through its read date.
        const reflectedThrough = Forecast.statementPaymentsReflectedThrough(plan, row.id, original);
        if (reflectedThrough && tx.date <= reflectedThrough) continue;
        // No owner confirmation is overridden or duplicated by provider intent.
        if (!owned && (row.sentPayments || []).some(p => p.scheduledDate === original)) continue;
        compatible.push({ row, event, original });
      }
    }
    if (owned) {
      // The ledger names exactly one card occurrence for a debit the owner also records: agreement
      // leaves the owner record alone; any other card or occurrence is a disagreement.
      const records = ownerByDebit.get(debitId) || [];
      if (compatible.length === 1 && !(records.length === 1 && records[0].id === compatible[0].row.id
          && records[0].scheduledDate === compatible[0].original)) packet.disagreements.push(debitId);
      continue;
    }
    if (noteConflict || compatible.length !== 1) continue;
    const target = compatible[0];
    if (pendingCandidate) { pendingHits.push({ tx, ...target }); continue; }
    if (Forecast.minimumCategoryAllocationConflict(plan, { id: target.row.id, debitId,
      postedOn: tx.date, amount: tx.amount, currency: 'cad', fundingAccountId: map.canonical.id,
      verifiedIndependentOwnerDebitIds })) continue;
    // A posted reversal of this categorized movement withdraws derived proof.
    // A generic purchase refund is not silently interpreted as a payment reversal.
    const since = settledFrom(tx);
    const issuerReturns = since.filter(other => paymentReversal(other) && mapping(other)?.canonical?.id === debtId);
    const fundingReturns = since.filter(other => ((other.minimumCategoryDebt === debtId && other.amount < 0
        && mapping(other)?.canonical?.id === map.canonical.id)
        || (other.amount < 0 && /revers/i.test(`${other.payee || ''} ${other.originalName || ''}`)
          // Several cards share bank aliases. An explicitly resolved different
          // card category outranks that alias for a funding-side return.
          && (!CARD_IDS.has(other.minimumCategoryDebt) || other.minimumCategoryDebt === debtId)
          && mapping(other)?.canonical?.id === map.canonical.id
          && matchesReversalIdentity?.(other, target.row))));
    // Retain only the occurrence and latest qualifying date. A separate
    // proven survivor still wins in Bills. Never net ambiguous returns.
    if (fundingReturns.length || issuerReturns.length) {
      const reversals = packet.reversedPayments = packet.reversedPayments || [];
      let status = reversals.find(r => r.id === target.row.id && r.scheduledDate === target.original);
      if (!status) {
        status = { id: target.row.id, scheduledDate: target.original, reversedOn: tx.date };
        reversals.push(status);
      }
      for (const r of [...fundingReturns, ...issuerReturns]) {
        if (r.date > status.reversedOn) status.reversedOn = r.date;
      }
    }
    if (fundingReturns.length) continue;
    // A return rejects a single payment. For a closed set of equal
    // payments only, Forecast can still prove a surviving minimum.
    if (issuerReturns.some(r => ![r.payee, r.originalName].some(s => /^\s*payment\s+reversed\s*$/i.test(s))
        || r.pending !== false || isExplicitlyPosted?.(r) !== true
        || r.contradictoryEvidence || r.isGroup || r.parentId || cents(r.amount) !== amount)) continue;
    hits.push({ tx, map, amount, debitId, explicit: assigned, premature, byNote: !!byNote,
      returnCount: issuerReturns.length, ...target });
  }
  for (const hit of hits) {
    const { tx, map, row, original, debitId, byNote, explicit } = hit;
    // A stable debit cannot confirm several cycles. Overlap is admitted
    // only with a valid assignment or proof shared by the entire group.
    if (transactions.filter(t => t.providerTransactionId === tx.providerTransactionId && t.pending !== true).length !== 1) continue;
    const same = hits.filter(h => h.row.id === row.id && h.original === original);
    // A replacement can be near enough to compete for the same receipt.
    // Only equal, eligible notes may be considered together across a return.
    const newer = same.filter(h => !h.returnCount);
    const cohort = !newer.length || same.every(h => !h.explicit && h.byNote
      && h.amount === hit.amount && h.tx.date <= h.event.date) ? same : newer;
    if (!cohort.includes(hit)) continue;
    let groupCandidate = false;
    if (cohort.length > 1) {
      // A premature marker cannot undo a valid assignment. When all the
      // early payments qualify for one minimum, the group must still
      // pass the independent coverage check below.
      const statements = Array.isArray(row.statementOccurrences)
        ? row.statementOccurrences.filter(s => s?.scheduledDate === original && s.confidence === 'confirmed') : [];
      const minimum = statements.length === 1 ? cents(statements[0].minimum) : null;
      if (cohort.some(h => h.explicit)) {
        if (!explicit) continue;
        // A complete named assignment is sufficient on its own. Never
        // combine an unmarked debit with a short named assignment.
        if (!cohort.every(h => h.explicit || h.premature)
            && (!(minimum > 0) || !cohort.some(h => h.explicit && h.amount >= minimum))) continue;
      } else {
        if (!(minimum > 0) || hit.amount < minimum
            || !cohort.every(h => h.byNote && h.amount === hit.amount && h.tx.date <= h.event.date)) continue;
        groupCandidate = true;
      }
    }
    if (hit.returnCount && (!groupCandidate || hit.returnCount >= cohort.length)) continue;
    packet.payments.push({ id: row.id, scheduledDate: original, confirmed: true,
      intent: 'minimum', debitId, postedOn: tx.date, amount: tx.amount,
      currency: 'cad', fundingAccountId: map.canonical.id, pending: false, cashIncludedAsOf: asOf,
      movementIdentity: { source: SOURCE, debitId },
      ...(explicit ? { evidence: STATEMENT_NOTE } : byNote ? { evidence: 'card-payment-note', coverageRef: coverageReference(tx), debtId: row.debtId } : {}),
      ...(groupCandidate ? { groupCandidate: true, returnCount: hit.returnCount } : {}),
      ...(verifiedIndependentOwnerDebitIds.length ? { verifiedIndependentOwnerDebitIds } : {}) });
  }
  // Payment pending: one pending categorized debit for one occurrence, with no
  // posted payment for it in this packet and no owner record. Card row and
  // occurrence only: no debit identity, no amount (Forecast.cardMinimumPendingKeys).
  for (const hit of pendingHits) {
    const { row, original } = hit;
    if (pendingHits.filter(h => h.row.id === row.id && h.original === original).length !== 1
        || packet.payments.some(p => p.id === row.id && p.scheduledDate === original)) continue;
    // Present only when a pending minimum exists, so every other packet keeps its shape.
    (packet.pendingPayments = packet.pendingPayments || []).push({ id: row.id, scheduledDate: original, pendingOn: hit.tx.date });
  }
  return packet;
}

// A single ordinary note requires its paired receipt. A complete group
// proves one household minimum only, without claiming individual links.
// Drop all internal join fields. Category evidence passes unchanged.
function qualifyNotePayments(packet, receipts, groups = []) {
  if (!packet || !Array.isArray(packet.payments)) return packet;
  const paired = new Set((receipts || []).filter(r => r && r.debitRef && r.card).map(r => r.debitRef + '|' + r.card));
  const payments = [];
  for (const p of packet.payments) {
    if (p?.evidence !== 'card-payment-note') { payments.push(p); continue; }
    const { coverageRef, debtId, groupCandidate, returnCount, ...kept } = p;
    if (groupCandidate) {
      const same = packet.payments.filter(x => x.groupCandidate && x.id === p.id
        && x.scheduledDate === p.scheduledDate && x.debtId === debtId);
      const proved = candidates => {
        const refs = new Set(candidates.map(x => x.coverageRef));
        // Each debit sees the later returns. The earliest sees all of
        // them, so summing those counts would subtract the same return twice.
        const returns = Math.max(...candidates.map(x => x.returnCount || 0));
        return candidates.length > 1 && refs.size === candidates.length && groups.some(g => g.card === debtId
          && g.debits.length === candidates.length && new Set(g.debits).size === candidates.length
          && g.debits.every(ref => refs.has(ref)) && (g.returnCount || 0) === returns);
      };
      if (proved(same)) {
        payments.push({ ...kept, evidence: 'household-minimum-cohort' });
      } else if (!returnCount && same.some(x => x.returnCount)) {
        // A later, independently matched payment can stand on its own
        // when it is outside the earlier receipts' pairing window.
        const newer = same.filter(x => !x.returnCount);
        if (newer.length === 1 && coverageRef && paired.has(coverageRef + '|' + debtId)) payments.push(kept);
        else if (proved(newer)) payments.push({ ...kept, evidence: 'household-minimum-cohort' });
      }
      continue;
    }
    if (coverageRef && paired.has(coverageRef + '|' + debtId)) payments.push(kept);
  }
  return { ...packet, payments };
}

module.exports = { SOURCE, CATEGORIES, NOTE_CARD_IDS, categoryDebt, paymentReversal, precedesMarkedStatement, namesOlderStatement, statementNamed, namesStatement, observe, qualifyNotePayments };
