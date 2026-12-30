'use strict';

// Bind the observer helpers at the original initialization point, without a circular import.
// The moved declarations retain their original source text.
module.exports = function bindProviderObserveBills({
  BILL_IDENTITY_AMOUNT_SHARE,
  EXTERNAL_LIVE_ROLE,
  Forecast,
  IDENTITY_AMOUNT_EPSILON,
  SETTLES_WHEN_AMOUNT_AT_LEAST,
  SETTLES_WHEN_EXACT_SCHEDULED_AMOUNT,
  SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE,
  atlasAccountRole,
  billCandidateConflicts,
  billDebitAmountConsistent,
  billDebitPlausibleForRule,
  billPaymentIsItsOwn,
  NOT_HELD,
  withKeptNo,
  calendarDaysBetween,
  candidateTransactionIds,
  categoryNameConfirmed,
  collectIdentityHits,
  confirmedCategoryName,
  coveringScheduledDates,
  isBillOrObligationEvent,
  lunchMoneyDebitAmount,
  mappingFor,
  matchesIdentityFields,
  normalizeLunchMoneyPayload,
  noteItemNames,
  occurrenceBillPaidTie,
  transactionIdentityEvidence,
  parseIsoDate,
  postingDateRelation,
  ruleCategoryClaims,
  ruleCurrencyQualified,
  ruleHasIdentity,
  ruleLunchMoneyItemNames,
  ruleLunchMoneyRecurringIds,
  ruleMatchesTransactionIdentity,
  rulePayeePatterns,
  scheduledEventsOnRange,
  scheduledOccurrence,
  stampRuleSetClaims,
}) {
function isCardPaidPlanBill(plan, eventId) {
  const bill = ((plan && plan.bills) || []).find(row => row && row.id === eventId);
  if (!bill || bill.householdObligation === false) return false;
  const cash = (plan && plan.startingCash) || {};
  if ((cash.heldElsewhere || []).some(row => row && row.id === bill.payingAccount)) return false;
  if (bill.jointCash === false) return true;
  return ((plan && plan.obligations) || []).some(row => row && row.debtId === bill.payingAccount);
}

// A pending charge occupies a card-paid bill only at the bill's exact
// scheduled amount, including when the identity rule sets no settlesWhen.
// A payee match
// at another amount (a price change, an add-on) is not that bill: the charge
// stays counted as card spending and the bill stays due, so nothing is lost.
// An unknown scheduled amount fails closed (not occupied).
function pendingHitIsExactScheduledAmount(plan, hit) {
  const scheduled = scheduledOccurrence(plan, hit.id, hit.date);
  if (scheduled.length !== 1) return false;
  const need = Math.abs(Number(scheduled[0].amount));
  const got = Math.abs(Number(hit.observedAmount));
  return isFinite(need) && isFinite(got) && need > 0
    && Math.abs(got - need) <= IDENTITY_AMOUNT_EPSILON;
}

// Pending revolving purchases that uniquely match a still-due card-paid bill
// occupy that occurrence for classification only. They are not represented
// settlement and do not use the pending provider id as cash-omit evidence.
// Returns { ids, possible }: `ids` occupy their bill; `possible` maps a
// pending local id to the one card-paid bill its payee identifies at a
// different amount (display only, never occupancy or math).
function pendingCardPaidBillLocalIds(collapsed, opts, existingLocalId, representedActuals) {
  const possible = new Map();
  const window = opts && opts.transactionWindow;
  if (window && window.complete === false) return { ids: [], possible };
  const rules = stampRuleSetClaims(opts && opts.identityRules).filter(ruleHasIdentity);
  if (!rules.length) return { ids: [], possible };
  const identityOnlyRules = rules.map(rule => (rule.settlesWhen === SETTLES_WHEN_EXACT_SCHEDULED_AMOUNT
    ? Object.assign({}, rule, { settlesWhen: undefined }) : rule));
  const plan = (opts && (opts.planForIdentity || opts.plan)) || null;
  const mapDoc = opts && opts.accountMap;
  const taken = new Set((representedActuals || [])
    .filter(row => row && row.id && row.date)
    .map(row => row.id + '@' + row.date));
  for (const row of (plan && plan.opening && plan.opening.representedEvents) || []) {
    if (row && row.id && row.date) taken.add(row.id + '@' + row.date);
  }
  const groups = new Map();
  for (const tx of collapsed || []) {
    if (!tx || tx.pending !== true || tx.contradictoryEvidence === true) continue;
    if (tx.pendingPostedDuplicate === true || tx.pendingPostedAmbiguous === true) continue;
    const mapping = mapDoc ? mappingFor(mapDoc, tx.providerAccountId) : null;
    if (atlasAccountRole(mapping) !== 'revolving-credit') continue;
    // Identity-only hits: an exact-scheduled-amount rule is relaxed to its
    // payee identity here so a different-amount charge can be disclosed;
    // occupancy below still requires the exact scheduled amount.
    const identityHits = collectIdentityHits(tx, {
      accountMap: mapDoc,
      plan,
      identityRules: identityOnlyRules,
      transactions: collapsed,
    }, identityOnlyRules).filter(hit => hit
      && hit.sameAccountSplitLegs !== true
      && hit.lateWindow !== true
      && isCardPaidPlanBill(plan, hit.id)
      && (hit.settlesWhen === SETTLES_WHEN_EXACT_SCHEDULED_AMOUNT || !hit.settlesWhen));
    const hits = identityHits.filter(hit => pendingHitIsExactScheduledAmount(plan, hit));
    if (hits.length !== 1) {
      // Disclosure only: the one still-due bill this payee identifies, at a
      // different amount. The charge stays counted; the page says why.
      if (!hits.length && identityHits.length === 1
        && !taken.has(identityHits[0].id + '@' + identityHits[0].date)) {
        const nearId = existingLocalId(identityHits[0].providerTransactionId);
        if (nearId) possible.set(nearId, identityHits[0].id);
      }
      continue;
    }
    const key = hits[0].id + '@' + hits[0].date;
    if (taken.has(key)) continue;
    const localId = existingLocalId(hits[0].providerTransactionId);
    if (!localId) continue;
    const list = groups.get(key) || [];
    list.push(localId);
    groups.set(key, list);
  }
  const ids = [];
  for (const list of groups.values()) {
    if (list.length !== 1) continue;
    ids.push(list[0]);
  }
  return { ids, possible };
}

// #962 D3: a debit that carries a bill's full identity except its date is a
// probable payment of that bill, not household spending. It is never a
// settlement (date and amount never identify): the bill stays To confirm
// and reserved, and the debit is held out of Household / Other and named
// on the bill as a to-confirm candidate. Bounded: an explicit payee
// identity, the rule's own mapped account, debit direction, a posted debit
// on a household cash account, and a date within NEAR_DUE_BILL_DAYS of exactly one
// scheduled occurrence, capped below half of that bill's own interval so
// a short-cycle bill can never claim its neighbour's charge.
// Rule 17 (Grok Bot, Plan #6 thread, recorded on #1832 comments 7345620894 /
// 7346859104 / 7346998045): matching payment history NEVER makes a bill
// fixed. A bill is fixed only when its Lunch Money recurring item says so and
// Dale has confirmed that item; no such record exists, so for now every bill
// reads as variable. The derivation below still runs so its status and window
// stay truthful, but it names no bill or obligation. A future Dale-approved
// fixed-bills authority plugs in here, not in the history; never a hand mark.
const AMOUNT_FIXED_EXCLUDED_SETTLES = new Set(['two-leg-sum', 'amount-at-least', SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE]);

// The identified payments both history readers share: each candidate plan
// row's posted CAD debits on its rules' own account, in the history window.
// Null when the window is unusable (incomplete, truncated, has more, or
// missing). `ambiguous` holds, per id, the dates of the rows another plan row's rules also
// identify (left out of every row's payments); `unsupported` holds the ids
// whose rule shape (two-leg sum, at least, trust on due, transfer) means one
// debit is not one payment of the bill; `duplicated` the ids one of whose
// rows the read delivered more than once.
function identifiedHistoryPayments(history, opts) {
  const plan = opts && opts.plan;
  const mapDoc = opts && opts.accountMap;
  const window = history && history.transactionWindow;
  const end = parseIsoDate(window && window.endDate);
  if (!plan || !mapDoc || !window || window.complete !== true || window.truncated === true || window.hasMore === true
    || !parseIsoDate(window.startDate) || !end || !Array.isArray(history.transactions)) return null;
  // The candidates: plan bills, and plain payment obligations (lead ruling on
  // #1355: the mortgage). An obligation with statement occurrences (a card
  // minimum), a revolving card's debt, a non-cash or capitalising leg (the
  // HELOC), a dated amountSchedule, or a once schedule is never a candidate.
  // An id named by more than one plan row (two bills, two obligations, or a
  // bill and an obligation) is ambiguous, so it is never a candidate.
  const idCount = new Map();
  for (const row of [].concat(plan.bills || [], plan.obligations || [])) {
    if (row && typeof row.id === 'string') idCount.set(row.id, (idCount.get(row.id) || 0) + 1);
  }
  // A revolving card's payment (its debt has a limit or a statement close day)
  // is a minimum against a moving balance, never a plain obligation, even
  // when it carries no statement occurrences (lead record on #1369: travel).
  const debts = new Map(((opts && opts.debts) || []).filter(d => d && typeof d.id === 'string').map(d => [d.id, d]));
  const revolving = o => {
    const debt = o.debtId != null ? debts.get(o.debtId) : null;
    return !!debt && (debt.limit != null || debt.statementCloseDay != null);
  };
  const plainObligation = o => o && typeof o.id === 'string' && o.effect === 'payment' && o.frequency !== 'once'
    && o.statementOccurrences === undefined && o.nonCash === undefined && o.cashPayment === undefined
    && o.amountSchedule === undefined
    && !revolving(o);
  const bills = new Map();
  for (const b of plan.bills || []) {
    if (b && typeof b.id === 'string' && idCount.get(b.id) === 1) bills.set(b.id, { row: b, kind: 'bill' });
  }
  for (const o of plan.obligations || []) {
    if (o && typeof o.id === 'string' && idCount.get(o.id) === 1 && plainObligation(o)) bills.set(o.id, { row: o, kind: 'obligation' });
  }
  // The identity check reads every plan row's rules, candidate or not (Codex P2
  // on #1374): a row another bill or obligation also identifies is ambiguous
  // evidence, so leaving a non-candidate out could hand its payment to a
  // candidate. Only candidates collect payments.
  const rules = stampRuleSetClaims(opts.identityRules).filter(rule => rule && rule.direction === 'debit'
    && rule.atlasAccountId && idCount.has(rule.eventId));
  const identified = new Set(rules.map(rule => rule.eventId).filter(id => bills.has(id)));
  const normalized = normalizeLunchMoneyPayload({ transactions: history.transactions,
    categories: opts.categories || [], tags: opts.tags || [] }, opts.fetchedAt).transactions;
  const payments = new Map();
  const ambiguous = new Map();
  const unsupported = new Set();
  // A posted row whose provider transaction id the read delivers more than
  // once (or without one) has no single identity (Codex P1 on #1379): it is
  // never one payment, so the row it would pay is `duplicated` instead.
  const idSeen = new Map();
  for (const tx of normalized) {
    if (tx && tx.pending !== true && tx.providerTransactionId != null) {
      idSeen.set(tx.providerTransactionId, (idSeen.get(tx.providerTransactionId) || 0) + 1);
    }
  }
  const duplicated = new Set();
  // #1838: a Lunch Money v2 transaction group arrives at two levels, the parent (listing its children) and each child
  // as its own row (group_parent_id). The group's money is counted once, at one level:
  //   * it reconciles when its posted children are exactly the ones the parent lists, each once, every amount at both
  //     levels is a readable number, and the children add up to the parent to the cent;
  //   * a reconciled group whose parent names exactly one bill, and no row of which names any other (children may name
  //     the same bill or nothing), is that bill's one payment: the parent is counted and the children are left out;
  //   * if an identified parent and its children name different bills, the incumbent path reads the children (review
  //     of 38093610, blocker 1; review of 3fd29ce1). An unidentified true group is subject to the separate proof below;
  //   * a group that does not reconcile (a child missing, extra, repeated or unreadable, or a different total) is no
  //     single record: every bill its rows identify reads `duplicated`, never a partial or doubled total (blocker 2).
  // A parent read alone stays one payment; a child whose parent is not in the read stays its own row. Atlas reads the
  // provider's group identity only; it matches nothing (rule 17).
  const cents = v => Math.round(Number(v) * 100);
  const readable = v => typeof v === 'number' && Number.isFinite(v);
  const hitsOf = tx => {
    const mapping = mappingFor(mapDoc, tx.providerAccountId);
    const accountId = mapping && mapping.canonical && mapping.canonical.id;
    return rules.filter(rule => rule.atlasAccountId === accountId
      && ruleMatchesTransactionIdentity(tx, rule) && ruleCurrencyQualified(tx, rule));
  };
  const idsOf = hits => Array.from(new Set(hits.map(rule => rule.eventId)));
  const unsupportedHit = rule => AMOUNT_FIXED_EXCLUDED_SETTLES.has(rule.settlesWhen) || rule.transactionKind === 'transfer';
  const identityOf = tx => idsOf(hitsOf(tx));
  const parents = new Map();
  const unidentifiedParents = new Map();
  const allIds = new Map();
  for (const tx of normalized) {
    if (!tx || tx.providerTransactionId == null) continue;
    const key = String(tx.providerTransactionId);
    allIds.set(key, (allIds.get(key) || 0) + 1);
    if (tx.pending !== true && tx.isGroup === true) parents.set(key, tx);
    if (tx.isLedgerGroup === true && tx.splitIdentity !== true && !identityOf(tx).length) unidentifiedParents.set(key, tx);
  }
  const childrenOf = new Map();
  const unidentifiedMembers = new Map();
  const addMember = (byParent, key, tx) => {
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(tx);
  };
  for (const tx of normalized) {
    if (!tx || tx.parentId == null) continue;
    const key = String(tx.parentId);
    if (unidentifiedParents.has(key)) addMember(unidentifiedMembers, key, tx);
    else if (tx.pending !== true && parents.has(key)) addMember(childrenOf, key, tx);
  }
  // Rule 17 (#1838): for a true group whose parent names no bill, only the
  // complete provider-listed set of posted children naming the same bill
  // can identify the parent's one payment. Suppress both levels otherwise.
  // Keep the affected month distinct from no payment and from a failed read.
  const unconfirmedGroups = new Map();
  const datedCadDebit = tx => parseIsoDate(tx.date) && tx.date <= end
    && tx.currency === 'cad' && readable(tx.amount) && tx.amount > 0;
  const uniquelyPosted = tx => tx.savingsPostingEvidence === 'posted' && tx.pending === false
    && tx.contradictoryEvidence !== true && allIds.get(tx.providerTransactionId) === 1
    && datedCadDebit(tx);
  for (const [key, members] of unidentifiedMembers) {
    const parent = unidentifiedParents.get(key);
    const listed = parent.groupChildIds;
    const present = new Set(members.map(child => child.providerTransactionId));
    const childHits = members.map(child => datedCadDebit(child) ? hitsOf(child) : []);
    const childIds = childHits.map(idsOf);
    const id = childIds[0][0];
    if (parent.parentId == null && uniquelyPosted(parent) && Array.isArray(listed)
      && listed.length > 0 && listed.length === members.length && present.size === members.length
      && new Set(listed).size === listed.length && listed.every(id => present.has(id))
      && members.every(child => child.isGroup !== true && child.splitIdentity !== true && uniquelyPosted(child))
      && members.reduce((sum, child) => sum + cents(child.amount), 0) === cents(parent.amount)
      && bills.has(id) && childIds.every(ids => ids.length === 1 && ids[0] === id)
      && childHits.every(hits => !hits.some(unsupportedHit))) {
      if (!payments.has(id)) payments.set(id, []);
      payments.get(id).push({ date: parent.date, cents: cents(parent.amount) });
      continue;
    }
    childIds.forEach((ids, i) => {
      const date = parseIsoDate(parent.date) || parseIsoDate(members[i].date);
      for (const id of ids) if (date && bills.has(id)) {
        if (!unconfirmedGroups.has(id)) unconfirmedGroups.set(id, new Set());
        unconfirmedGroups.get(id).add(date);
      }
    });
  }
  const unreconciled = new Set();
  const parentStands = new Set();
  for (const [key, children] of childrenOf) {
    const parent = parents.get(key);
    const listed = Array.isArray(parent.groupChildIds) ? parent.groupChildIds : [];
    const present = children.map(child => child.providerTransactionId == null ? null : String(child.providerTransactionId));
    const exact = listed.length > 0 && !listed.some(id => id == null) && new Set(listed).size === listed.length
      && present.length === listed.length && new Set(present).size === present.length
      && present.every(id => id != null && listed.includes(id));
    const amountsReadable = readable(parent.amount) && children.every(child => readable(child.amount));
    if (!exact || !amountsReadable
      || children.reduce((sum, child) => sum + cents(child.amount), 0) !== cents(parent.amount)) { unreconciled.add(key); continue; }
    // The parent stands for the group when it names exactly one bill and no row of the group names any other: children
    // that name nothing (their bank descriptors, a payee set only on the parent) do not take the parent's payment away
    // (Grok Reviewer, review of 3fd29ce1). Children are read on their own only when the group names two bills, or the
    // parent names none.
    const own = identityOf(parent);
    const named = new Set(own);
    let several = own.length > 1;
    for (const child of children) {
      const ids = identityOf(child);
      if (ids.length > 1) several = true;
      ids.forEach(id => named.add(id));
    }
    if (!several && own.length === 1 && named.size === 1) parentStands.add(key);
  }
  for (const tx of normalized) {
    if (!tx || tx.pending === true || tx.contradictoryEvidence === true) continue;
    if (unidentifiedParents.has(tx.providerTransactionId) || unidentifiedParents.has(tx.parentId)) continue;
    const child = tx.parentId != null && parents.has(String(tx.parentId));
    const groupKey = child ? String(tx.parentId)
      : tx.isGroup === true && tx.providerTransactionId != null && childrenOf.has(String(tx.providerTransactionId))
        ? String(tx.providerTransactionId) : null;
    // A reconciled group is read at one level: its parent where both levels name the same one bill, else its children.
    if (groupKey != null && !unreconciled.has(groupKey) && (child ? parentStands.has(groupKey) : !parentStands.has(groupKey))) continue;
    const date = parseIsoDate(tx.date);
    const amount = lunchMoneyDebitAmount(tx.amount);
    if (!date || date > end || !(Number.isFinite(amount) && amount > 0)) continue;
    if (typeof tx.currency !== 'string' || tx.currency.trim().toLowerCase() !== 'cad') continue;
    const hits = hitsOf(tx);
    const ids = idsOf(hits);
    if (!ids.length) continue;
    // A row two plan rows' rules identify belongs to neither.
    if (ids.length > 1) { ids.forEach(id => ambiguous.set(id, (ambiguous.get(id) || []).concat([date]))); continue; }
    if (!bills.has(ids[0])) continue;
    if (groupKey != null && unreconciled.has(groupKey)) { duplicated.add(ids[0]); continue; }
    if (hits.some(unsupportedHit)) {
      unsupported.add(ids[0]); continue;
    }
    if (tx.providerTransactionId == null || idSeen.get(tx.providerTransactionId) !== 1) { duplicated.add(ids[0]); continue; }
    if (!payments.has(ids[0])) payments.set(ids[0], []);
    payments.get(ids[0]).push({ date, cents: Math.round(amount * 100) });
  }
  for (const rows of payments.values()) rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { plan, window, end, bills, identified, payments, ambiguous, unsupported, duplicated, unconfirmedGroups };
}

// The two published views ask the exact same identification question.
function historyProjections(history, opts) {
  const found = identifiedHistoryPayments(history, opts);
  return { derivedAmountFixed: fixedFromPayments(history, found),
    billPaymentHistory: historyFromPayments(history, opts, found) };
}
function derivedAmountFixedBills(history, opts) {
  return fixedFromPayments(history, identifiedHistoryPayments(history, opts));
}
function fixedFromPayments(history, found) {
  const window = history && history.transactionWindow;
  const out = { source: 'lunchmoney-payment-history', status: 'unavailable',
    window: window ? { startDate: window.startDate || null, endDate: window.endDate || null } : null, billIds: [], obligationIds: [] };
  if (!found) return out;
  out.status = 'complete';
  // Rule 17 (#1832): the history identification above still runs, so this
  // record stays truthful about the read, but no payment pattern promotes a
  // bill or obligation to fixed. Only a Dale-confirmed recurring item does,
  // and none exists; the derivation names nothing until that authority exists.
  return out;
}

// Dale (2026-11-18, via the lead): the bill sheet's "Last 6 months" box shows
// each bill's and plain obligation's identified posted payments, read from the
// same 200-day history and the same identification as derivedAmountFixedBills;
// no new GET and no new matching. The six calendar months end with the window
// end's month; the window must reach back to the first of the earliest one.
// Published per row: its id and its payments' dates and amounts only, never
// payee text, notes or raw rows. A row whose rule shape makes one debit not one
// payment is unavailable; rows another plan row also identifies are left out
// and counted. A row with no debit identity rule has no entry.
const BILL_PAYMENT_HISTORY_MONTHS = 6;
function billPaymentHistoryMonths(endDate) {
  const [y, m] = endDate.split('-').map(Number);
  const out = [];
  for (let i = BILL_PAYMENT_HISTORY_MONTHS - 1; i >= 0; i--) {
    const k = y * 12 + (m - 1) - i;
    out.push(String(Math.floor(k / 12)) + '-' + String(k % 12 + 1).padStart(2, '0'));
  }
  return out;
}
function billPaymentHistory(history, opts) {
  return historyFromPayments(history, opts, identifiedHistoryPayments(history, opts));
}
function historyFromPayments(history, opts, found) {
  const window = history && history.transactionWindow;
  const out = { source: 'lunchmoney-payment-history', status: 'unavailable', reason: 'history-unavailable',
    asOf: null, months: [], bills: [] };
  if (!found) {
    if (window && (window.truncated === true || window.hasMore === true || window.complete === false)) out.reason = 'history-incomplete';
    return out;
  }
  // The six months end with the observation's own as-of (opts.asOf), not the
  // history read's end, which follows the request clock. A read that ends before
  // that day is incomplete for it; payments after it are not shown.
  const asOf = parseIsoDate(opts && opts.asOf);
  if (!asOf || asOf > found.end) { out.reason = 'history-incomplete'; return out; }
  const months = billPaymentHistoryMonths(asOf);
  const from = months[0] + '-01';
  if (parseIsoDate(window.startDate) > from) { out.reason = 'history-too-short'; return out; }
  out.status = 'complete';
  delete out.reason;
  out.asOf = asOf;
  out.months = months;
  for (const id of Array.from(found.identified).sort()) {
    if (found.unsupported.has(id)) { out.bills.push({ billId: id, status: 'unavailable', reason: 'paid-in-parts', payments: [] }); continue; }
    if (found.duplicated.has(id)) { out.bills.push({ billId: id, status: 'unavailable', reason: 'duplicate-record', payments: [] }); continue; }
    const entry = { billId: id, status: 'complete',
      payments: (found.payments.get(id) || []).filter(row => row.date >= from && row.date <= asOf)
        .map(row => ({ date: row.date, amount: row.cents / 100 })) };
    const left = (found.ambiguous.get(id) || []).filter(date => date >= from && date <= asOf);
    if (left.length) {
      entry.excludedAmbiguous = left.length;
      // The months those rows fall in, so the page marks them left out, not unpaid (lead on #1379).
      entry.excludedAmbiguousMonths = Array.from(new Set(left.map(date => date.slice(0, 7)))).sort();
    }
    const unconfirmed = [...(found.unconfirmedGroups.get(id) || [])].filter(date => date >= from && date <= asOf);
    if (unconfirmed.length) entry.unconfirmedGroupMonths = Array.from(new Set(unconfirmed.map(date => date.slice(0, 7)))).sort();
    out.bills.push(entry);
  }
  return out;
}

const NEAR_DUE_BILL_DAYS = 3;
// The one occurrence of a bill nearest a debit date, with its reach: at most
// NEAR_DUE_BILL_DAYS, capped below half of that bill's own interval. Null
// when the bill has no occurrence within 45 days. Shared by the near-due
// candidates and the pending-copy pairing, so both use one window.
function nearestBillOccurrence(plan, eventId, date) {
  const occ = scheduledEventsOnRange(plan, Forecast.addDays(date, -45), Forecast.addDays(date, 45))
    .filter(e => e.id === eventId).map(e => e.date)
    .filter((d, i, all) => all.indexOf(d) === i).sort();
  if (!occ.length) return null;
  const dist = d => Math.abs(Forecast.diffDays(d, date));
  const nearest = occ.reduce((best, d) => (dist(d) < dist(best) ? d : best), occ[0]);
  const i = occ.indexOf(nearest);
  const gaps = [i > 0 ? Forecast.diffDays(occ[i - 1], nearest) : Infinity,
    i < occ.length - 1 ? Forecast.diffDays(nearest, occ[i + 1]) : Infinity];
  const interval = Math.min(...gaps);
  return { date: nearest, off: dist(nearest), reach: Math.min(NEAR_DUE_BILL_DAYS, Math.ceil(interval / 2) - 1),
    offsetDays: Forecast.diffDays(nearest, date) };
}
// The identity rules the near-due candidates and the pending-copy pairing
// read: an explicit payee identity, debit direction, a mapped account, not a
// transfer or a trust-on-due rule, naming a plan bill or obligation.
function nearDueIdentityRules(opts, plan) {
  return stampRuleSetClaims(opts && opts.identityRules).filter(rule => rule && rule.eventId
    && rule.direction === 'debit' && rule.atlasAccountId
    && rule.transactionKind !== 'transfer'
    && rule.settlesWhen !== SETTLES_WHEN_SCHEDULE_TRUST_ON_DUE
    && rulePayeePatterns(rule).length > 0
    && isBillOrObligationEvent(plan, rule.eventId));
}
// Owner rule 2/3 display gate (2026-12-16): a posted merchant-only debit near
// a due date is held as that bill's candidate only within its reach and with
// supporting payment history in the collapsed rows or the 200-day history read
// (BP3), at an amount plausible for the bill; a specific recurring link holds
// within the same reach. Name plus timing alone stays ordinary spending. A merchant-
// only debit is also not held when a plausible same-payee sibling bill in the
// owner window conflicts (siblingConflict: the matcher's billCandidateConflicts,
// BP4): the debit then stays in Other, as on the exact day.
function ownerNearDueHoldAllowed(tx, rule, plan, collapsed, scheduledAmount, siblingConflict) {
  if (!tx || !rule) return false;
  const tier = transactionIdentityEvidence(tx, rule);
  if (tier === 'recurring' || tier === 'item-note' || tier === 'category') return true;
  const linked = tx.recurringId == null ? '' : String(tx.recurringId).trim();
  if (linked && ruleLunchMoneyRecurringIds(rule).map(String).includes(linked)) return true;
  if (siblingConflict && siblingConflict()) return false;
  for (const prior of collapsed || []) {
    if (!prior || prior === tx || prior.pending === true) continue;
    if (String(prior.providerTransactionId) === String(tx.providerTransactionId)) continue;
    if (String(prior.providerAccountId) !== String(tx.providerAccountId)) continue;
    if (!(parseIsoDate(prior.date) && prior.date < tx.date)) continue;
    if (!matchesIdentityFields(prior, rule)) continue;
    const priorAmount = lunchMoneyDebitAmount(prior.amount);
    if (!(Number.isFinite(priorAmount) && priorAmount > 0)) continue;
    if (!billDebitPlausibleForRule(rule, priorAmount, scheduledAmount)) continue;
    return true;
  }
  return false;
}
function nearDueBillCandidateIds(collapsed, opts, linkedLocalIds, existingLocalId, representedActuals) {
  const out = new Map();
  out.named = new Map(); // unsettled debit -> the ids of the bills whose name it bears, whatever account paid and whatever the amount
  out.linked = new Set(); // those of them that are linked to the bill, by its recurring item or by a note that names it
  // An occurrence already settled by its own matched payment has nothing to
  // confirm: a second identity debit near it stays ordinary spending. A
  // pending-only row (pendingOnlyBillActuals, pending: true) is linked
  // evidence, never a payment: the bill stays reserved, so a posted identity
  // debit near it (typically that pending charge posting days later without a
  // provider link) is still held To confirm on the bill. Counting it as
  // spending while the bill is reserved would deduct the payment twice.
  // A pending payment that pays its bill (OD-089) settles it: an equal debit beside it with no link to it is a second one, and counts.
  const settled = new Set((representedActuals || []).filter(row => row && row.id && row.date && (row.pending !== true || row.sortedPending === true))
    .map(row => row.id + '@' + row.date));
  // The occurrences only a pending-only row stands on. A debit held To confirm
  // on one of them carries pendingOnlyOccurrence: the pending copy and the
  // posted debit are not resolved as one payment, so Forecast keeps the
  // category remaining claim classified-incomplete, as before the hold.
  // The posted debit reads as that pending charge posting only when it is the
  // pending amount to the cent (one pending row). Any other amount may be a
  // separate charge beside a bill still pending, so it stays ordinary spending
  // and the pending bill stays reserved (#1315 re-review note; lead 2026-11-18):
  // the cautious reading never lets a gap or a second charge vanish.
  const pendingOnlyCents = new Map();
  for (const row of representedActuals || []) {
    if (!row || !row.id || !row.date || row.pending !== true) continue;
    const key = row.id + '@' + row.date;
    const list = pendingOnlyCents.get(key) || [];
    list.push(Math.round(Number(row.actual) * 100));
    pendingOnlyCents.set(key, list);
  }
  const pendingOnly = new Set(pendingOnlyCents.keys());
  const pendingCopyOf = (key, amount) => {
    const list = pendingOnlyCents.get(key);
    return !!(list && list.length === 1 && Number.isFinite(list[0]) && list[0] === Math.round(amount * 100));
  };
  // So is an occurrence the plan opening already names as represented
  // (effective by the observation date), and a recurring occurrence dated
  // before the settlement opening boundary, which Forecast prints Paid
  // because it already sits inside the opening cash.
  const planForOpening = (opts && opts.plan) || null;
  const opening = planForOpening && planForOpening.opening;
  const observedOn = parseIsoDate(opts && opts.asOf);
  for (const row of (opening && opening.representedEvents) || []) {
    if (!row || !row.id || !row.date) continue;
    if (observedOn && !Forecast.representedEventEffectiveBy(row, observedOn)) continue;
    settled.add(row.id + '@' + row.date);
  }
  const openingBoundary = opening && parseIsoDate(opening.priorAsOf || opening.asOf);
  const onceIds = new Set([].concat((planForOpening && planForOpening.bills) || [],
    (planForOpening && planForOpening.obligations) || [])
    .filter(row => row && row.frequency === 'once').map(row => row.id));
  const insideOpening = (id, date) => !!(openingBoundary && date < openingBoundary && !onceIds.has(id));
  const window = opts && opts.transactionWindow;
  if (window && window.complete === false) return out;
  const plan = (opts && (opts.planForIdentity || opts.plan)) || null;
  const mapDoc = opts && opts.accountMap;
  const rules = nearDueIdentityRules(opts, plan);
  if (!plan || !rules.length) return out;
  const siblingRules = stampRuleSetClaims(opts && opts.identityRules).filter(Boolean);
  const planBillIds = new Set(((plan && plan.bills) || []).map(row => row && row.id));
  const siblingInput = { plan, accountMap: mapDoc, transactions: collapsed || [],
    billHistoryTransactions: (opts && opts.billHistoryTransactions) || [] };
  // Posted household-cash debits that pass every gate below except date.
  const eligibleDebit = new Map();
  // Lead ruling 2026-11-19 (BACKLOG, from #1319): a lone pending identity
  // debit near a still-due bill is that bill's probable payment, held To
  // confirm on it while pending, counted once; the bill is not settled and
  // stays reserved. Collected here, decided after the posted pass below.
  const pendingCandidates = [];
  // Occurrences any posted identity debit within reach names, whatever the
  // gates below decide: a pending row beside one is never held (#1319's
  // pairing or the incumbent path owns that pair). Like that pairing (Codex
  // P2 on #1319) and Forecast's actuals, a row dated after the observation
  // date is not yet evidence, so it never vetoes the hold (Atlas, #1400):
  // this census, and the pending count below, read rows through observedOn.
  const postedNear = new Set();
  const futurePosted = new Set();
  const competingRow = date => !observedOn || date <= observedOn;
  for (const tx of collapsed || []) {
    const debitId = tx && lunchMoneyDebitAmount(tx.amount) > 0 ? existingLocalId(tx.providerTransactionId) : null;
    if (debitId && !(linkedLocalIds && linkedLocalIds.has(debitId))) {
      const ids = rules.filter(rule => planBillIds.has(rule.eventId) && matchesIdentityFields(tx, rule)).map(rule => rule.eventId);
      if (ids.length) out.named.set(debitId, [...new Set(ids)]);
      if (rules.some(rule => ids.includes(rule.eventId) && ['recurring', 'item-note'].includes(transactionIdentityEvidence(tx, rule)))) out.linked.add(debitId);
    }
    if (tx && tx.pending === true) {
      if (tx.contradictoryEvidence === true || tx.pendingPostedAmbiguous === true) continue;
      const localId = existingLocalId(tx.providerTransactionId);
      if (!localId || (linkedLocalIds && linkedLocalIds.has(localId))) continue;
      const mapping = mapDoc ? mappingFor(mapDoc, tx.providerAccountId) : null;
      if (atlasAccountRole(mapping) !== 'household-cash' || !mapping.canonical) continue;
      const amount = lunchMoneyDebitAmount(tx.amount);
      const date = parseIsoDate(tx.date);
      if (!(Number.isFinite(amount) && amount > 0) || !date) continue;
      const found = [];
      for (const rule of rules) {
        if (mapping.canonical.id !== rule.atlasAccountId) continue;
        // A pending row has no posted receipt: it reads the rule's identity
        // fields only, as the pending-copy pairing does, and a rule that
        // requires posted evidence never names it.
        if (!matchesIdentityFields(tx, rule) || !ruleCurrencyQualified(tx, rule)) continue;
        const near = nearestBillOccurrence(plan, rule.eventId, date);
        if (!near || near.off > near.reach) continue;
        found.push({ id: rule.eventId, date: near.date, offsetDays: near.offsetDays, off: near.off });
      }
      pendingCandidates.push({ localId, amount, found, counts: competingRow(date) });
      continue;
    }
    // A posted row paired with its own pending copy (pendingPostedDuplicate)
    // is still the payment: the pending side is the possible replacement,
    // never counted. Without the hold it would be spent beside the reserve.
    if (tx.pendingPostedAmbiguous === true) continue;
    const localId = existingLocalId(tx.providerTransactionId);
    if (!localId || (linkedLocalIds && linkedLocalIds.has(localId))) continue;
    const mapping = mapDoc ? mappingFor(mapDoc, tx.providerAccountId) : null;
    if (atlasAccountRole(mapping) !== 'household-cash') continue;
    const amount = lunchMoneyDebitAmount(tx.amount);
    const date = parseIsoDate(tx.date);
    if (!(Number.isFinite(amount) && amount > 0) || !date) continue;
    if (!competingRow(date)) futurePosted.add(localId);
    const found = [];
    for (const rule of rules) {
      if (!mapping.canonical || mapping.canonical.id !== rule.atlasAccountId) continue;
      if (!ruleMatchesTransactionIdentity(tx, rule) || !ruleCurrencyQualified(tx, rule)) continue;
      const near = nearestBillOccurrence(plan, rule.eventId, date);
      if (near && near.off <= near.reach && competingRow(date)) postedNear.add(rule.eventId + '@' + near.date);
      // Same-day identity is the matcher's to settle or leave ambiguous.
      // Operating Manual, month end: a bill stays in its own due period. Posted after a later payday, its payment is still held on it.
      const late = !!near && near.offsetDays > near.reach && planBillIds.has(rule.eventId) && !!window && near.date >= window.startDate
        && near.date < (Forecast.spendingCycle(plan, date) || {}).start;
      if (!near || near.off < 1 || near.off > near.reach && !late) continue;
      found.push({ id: rule.eventId, date: near.date, offsetDays: near.offsetDays, ...(late ? { late } : {}) });
    }
    const unique = found.filter((f, i, all) => all.findIndex(g => g.id === f.id && g.date === f.date) === i)
      .filter(f => {
        if (settled.has(f.id + '@' + f.date) || insideOpening(f.id, f.date)) return false;
        const scheduledAmount = (scheduledOccurrence(plan, f.id, f.date)[0] || {}).amount;
        const billRule = rules.find(rule => rule.eventId === f.id);
        if (!billDebitAmountConsistent(billRule, amount, scheduledAmount)
          && !billDebitPlausibleForRule(billRule, amount, scheduledAmount)) return false;
        // Pending-copy holds keep their incumbent path (#1315); every other
        // posted hold obeys the owner two-day plus history/link gate.
        if (pendingOnly.has(f.id + '@' + f.date) && pendingCopyOf(f.id + '@' + f.date, amount)) return true;
        if (pendingOnly.has(f.id + '@' + f.date)) return false;
        // Rule 3 settles within two days. A day further (near.reach) the bill stays due, and its tied payment is held on it:
        // left in Other spending it would be counted beside the reserve (BILL-02, BILL-04). Paid short, it is held the same way.
        // Neither is held by the payee alone where the shop also sells other things.
        const known = history => (Math.abs(f.offsetDays) <= 2 && billDebitAmountConsistent(billRule, amount, scheduledAmount)
            || billPaymentIsItsOwn(billRule, tx, { plan, transactions: collapsed, billHistoryTransactions: history }))
          && ownerNearDueHoldAllowed(tx, billRule, plan, (collapsed || []).concat(history), scheduledAmount,
            () => billCandidateConflicts({ ...siblingInput, billHistoryTransactions: history }, siblingRules, planBillIds,
              billRule, tx, amount, f.date, scheduledAmount, null));
        // The 200-day history is never in a saved copy of the reading. Where it decides a late payment, its answer is, under a name no
        // bill has, so that no settlement reads it.
        const history = opts.billHistoryTransactions || [], answer = { billId: 'held:' + f.id, date: f.date, usual: null, paid: null,
          ids: [String(tx.providerTransactionId)] }, kept = opts.billPieces?.get(answer.ids[0]);
        if (kept && kept.billId === answer.billId && kept.date === answer.date) return true;
        const held = withKeptNo({ billPieces: opts.billPieces, refusals: history.length ? opts.heldAnswers : null, billHistoryTransactions: history }, NOT_HELD, f.id, tx, f.date, from => known(from.billHistoryTransactions));
        if (held && f.late && opts.heldAnswers && !known([])) opts.heldAnswers.push(answer);
        return held;
      });
    if (unique.length === 1) {
      out.set(localId, pendingOnly.has(unique[0].id + '@' + unique[0].date)
        ? { ...unique[0], pendingOnlyOccurrence: true } : unique[0]);
    }
    eligibleDebit.set(localId, amount);
  }
  // Finish-line audit finding 2: several same-day identity debits for one
  // occurrence are left ambiguous by the matcher, which settles none of them.
  // They are that bill's probable payments, so each is named as a
  // to-confirm candidate the same way (offsetDays 0, ambiguous), instead of
  // every one of them landing in Other while the bill also stays reserved.
  for (const group of (opts && opts.ambiguousGroups) || []) {
    if (!group || !group.id || !group.date || group.reason !== 'multiple-compatible-candidates') continue;
    if (!rules.some(rule => rule.eventId === group.id)) continue;
    if (settled.has(group.id + '@' + group.date) || insideOpening(group.id, group.date)) continue;
    for (const hit of group.hits || []) {
      if (!hit || hit.direction !== 'debit') continue;
      for (const rawId of candidateTransactionIds(hit)) {
        const localId = existingLocalId(rawId);
        if (!localId || out.has(localId) || !eligibleDebit.has(localId)) continue;
        out.set(localId, { id: group.id, date: group.date,
          offsetDays: Forecast.diffDays(group.date, hit.postingDate || group.date), ambiguous: true });
      }
    }
  }
  // When two or more debits are named for one occurrence, each held debit
  // stands in for the same reserve. Largest first (then date, then id): the
  // largest is held as the payment (final rule-6 design call on #1070), and
  // each other debit is held only while the running total stays within the
  // scheduled amount; any other candidate stays ordinary spending, counted
  // once. A lone candidate is not capped (rule-6 design
  // call on #1070): within the amount gate above it is held as before, so
  // an above-plan variable bill paid off its date is one held payment, not
  // spending beside a reserve. Amount-at-least rules (card minimums) keep
  // their own semantics.
  const byOccurrence = new Map();
  for (const [localId, f] of out) {
    const key = f.id + '@' + f.date;
    const list = byOccurrence.get(key) || [];
    list.push({ localId, f, amount: eligibleDebit.get(localId) });
    byOccurrence.set(key, list);
  }
  for (const list of byOccurrence.values()) {
    if (list.length < 2) continue;
    const { id, date } = list[0].f;
    if (rules.some(rule => rule.eventId === id && rule.settlesWhen === SETTLES_WHEN_AMOUNT_AT_LEAST)) continue;
    const reserve = Math.abs(Number((scheduledOccurrence(plan, id, date)[0] || {}).amount));
    if (!(Number.isFinite(reserve) && reserve > 0)) continue;
    list.sort((a, b) => b.amount - a.amount || String(a.f.date).localeCompare(String(b.f.date))
      || String(a.localId).localeCompare(String(b.localId)));
    // The largest candidate is always held: it already passed the amount
    // gate, so it is the occurrence's payment, as a lone candidate would be.
    // The rest are held only within the reserve it leaves, so a smaller
    // charge is never held in place of the payment.
    let held = list[0].amount;
    for (const row of list.slice(1)) {
      if (held + row.amount <= reserve + IDENTITY_AMOUNT_EPSILON) held += row.amount;
      else out.delete(row.localId);
    }
  }
  // The lone pending debit (lead ruling above). Held only when it names
  // exactly one occurrence, no other pending identity debit names that
  // occurrence, no posted identity debit is within its reach, nothing
  // settled or already stands on it (a matched payment, the opening, a
  // pending-only row on the due date), it is off the due date, and it passes
  // the bill's amount gate. Anything else (two pendings for one bill, one
  // pending that fits two bills) keeps its incumbent path: ordinary spending
  // beside the reserve, the cautious reading. It carries pendingDebit, so
  // Forecast keeps the category remaining claim classified-incomplete while
  // it is pending. The pending-copy pairing's addPosted skips pending rows, so
  // it is never read there as a posted payment.
  const pendingPerOccurrence = new Map();
  for (const c of pendingCandidates) {
    if (!c.counts) continue;
    for (const f of c.found.filter((f, i, all) => all.findIndex(g => g.id === f.id && g.date === f.date) === i)) {
      const key = f.id + '@' + f.date;
      pendingPerOccurrence.set(key, (pendingPerOccurrence.get(key) || 0) + 1);
    }
  }
  const heldOccurrences = new Set([...out].filter(([localId]) => !futurePosted.has(localId))
    .map(([, f]) => f.id + '@' + f.date));
  // Every veto this branch reads is bounded to evidence effective at the
  // observation date, for this branch only (Atlas, #1400; the posted path's
  // own sets above are unchanged): postedNear, the pending count and
  // heldOccurrences already read rows through observedOn; settledNow and
  // pendingOnlyNow read a represented row only when its transaction is
  // dated (postedOn) on or before observedOn, so a future due-day payment,
  // posted or pending, never vetoes a current lone pending; opening rows are
  // already read effective by observedOn; insideOpeningNow reads the opening
  // boundary only when it is not after observedOn.
  const effectiveRow = row => !observedOn || (parseIsoDate(row.postedOn || row.date) || '') <= observedOn;
  const settledNow = new Set();
  const pendingOnlyNow = new Set();
  for (const row of representedActuals || []) {
    if (!row || !row.id || !row.date || !effectiveRow(row)) continue;
    (row.pending === true ? pendingOnlyNow : settledNow).add(row.id + '@' + row.date);
  }
  for (const row of (opening && opening.representedEvents) || []) {
    if (!row || !row.id || !row.date) continue;
    if (observedOn && !Forecast.representedEventEffectiveBy(row, observedOn)) continue;
    settledNow.add(row.id + '@' + row.date);
  }
  const insideOpeningNow = (id, date) => insideOpening(id, date) && (!observedOn || openingBoundary <= observedOn);
  for (const c of pendingCandidates) {
    // A pending dated after the observation date is not yet evidence either.
    if (!c.counts) continue;
    const unique = c.found.filter((f, i, all) => all.findIndex(g => g.id === f.id && g.date === f.date) === i);
    if (unique.length !== 1) continue;
    const f = unique[0];
    const key = f.id + '@' + f.date;
    if (f.off < 1 || pendingPerOccurrence.get(key) !== 1 || postedNear.has(key) || heldOccurrences.has(key)) continue;
    if (settledNow.has(key) || insideOpeningNow(f.id, f.date) || pendingOnlyNow.has(key)) continue;
    if (!billDebitAmountConsistent(rules.find(rule => rule.eventId === f.id), c.amount,
      (scheduledOccurrence(plan, f.id, f.date)[0] || {}).amount)) continue;
    // TL ruling 2026-12-18 (as pendingOnlyBillActuals): a pending debit more than the cent above the plan is no payment of this
    // occurrence, and a name alone never settles a bill. It is not held: it is spent once (Budget row, else Other spending) and the
    // bill stays due, so no money is counted nowhere. At or below the plan the one amount is the reserve's, counted once there.
    // A debit carrying the ledger's "bill paid: <item>" note never gets here: pendingOnlyBillActuals links it as that bill's payment.
    const reserve = Math.abs(Number((scheduledOccurrence(plan, f.id, f.date)[0] || {}).amount));
    if (Number.isFinite(reserve) && reserve > 0 && c.amount > reserve + IDENTITY_AMOUNT_EPSILON) continue;
    out.set(c.localId, { id: f.id, date: f.date, offsetDays: f.offsetDays, pendingDebit: true });
  }
  return out;
}

// Lead dispatch 2026-11-18 (after #1315): a bill payment first seen pending
// on one day and posted on a later day, with no provider link between the two
// rows, is one payment. The same-day pairing (flagUnresolvedPendingPostedDuplicates)
// needs equal dates, and a pending identity debit off the due date is never a
// near-due candidate, so the pending copy was spent beside the bill's reserve
// or its payment. Here, per occurrence of one bill: exactly one unlinked
// pending identity debit, within the occurrence's near-due reach (due date
// included), and exactly one posted payment for that occurrence (the
// matcher's posted settlement or a held near-due candidate), on the same
// account, at the same amount to the cent, the pending dated on or before the
// posted. The pending side takes the existing pendingPostedDuplicate
// treatment (the posted payment counts once; the pending row stays listed as
// an unresolved possible replacement, never spent and never dropped) and is
// also marked pendingBillCopy, so the two places where an unresolved pending
// row keeps a figure cautious still read it that way: an unclassified copy
// still makes the category remaining claim classified-incomplete, and a copy
// in the opening-to-payday gap still leaves that gap unproven. A pending row
// the same-day pairing already flagged is marked too when it pairs here. The
// posted payment is not flagged, so every consumer reads it as before.
// Anything else (two pendings, two posted payments, a pending after the
// posted row, a different amount or account) is left as it was.
function pendingBillCopyIds(collapsed, opts, linkedLocalIds, existingLocalId, representedActuals, nearDueBills) {
  const out = new Set();
  const window = opts && opts.transactionWindow;
  if (window && window.complete === false) return out;
  const plan = (opts && (opts.planForIdentity || opts.plan)) || null;
  const mapDoc = opts && opts.accountMap;
  const rules = nearDueIdentityRules(opts, plan);
  // Codex P2 on #1319: a posted row dated after the observation date is not
  // yet in the period's actuals, so it is never evidence that a current
  // pending row is its copy.
  const observedOn = parseIsoDate(opts && opts.asOf);
  if (!plan || !rules.length || !mapDoc || !observedOn) return out;
  const byLocal = new Map();
  for (const tx of collapsed || []) {
    const localId = tx && existingLocalId(tx.providerTransactionId);
    if (localId) byLocal.set(localId, tx);
  }
  const posted = new Map();
  const addPosted = (key, localId) => {
    const tx = byLocal.get(localId);
    if (!tx || tx.pending === true) return;
    const amount = lunchMoneyDebitAmount(tx.amount);
    const date = parseIsoDate(tx.date);
    if (!(Number.isFinite(amount) && amount > 0) || !date || date > observedOn) return;
    const list = posted.get(key) || [];
    if (!list.some(row => row.localId === localId)) list.push({ localId, amount, date, account: String(tx.providerAccountId) });
    posted.set(key, list);
  };
  for (const row of representedActuals || []) {
    if (!row || row.pending === true || !row.id || !row.date || !rules.some(rule => rule.eventId === row.id)) continue;
    for (const localId of [].concat(row.transactionIds || (row.transactionId ? [row.transactionId] : []))) {
      addPosted(row.id + '@' + row.date, localId);
    }
  }
  for (const [localId, f] of nearDueBills || []) addPosted(f.id + '@' + f.date, localId);
  const pending = new Map();
  for (const tx of collapsed || []) {
    if (!tx || tx.pending !== true || tx.contradictoryEvidence === true || tx.pendingPostedAmbiguous === true) continue;
    const localId = existingLocalId(tx.providerTransactionId);
    if (!localId || (linkedLocalIds && linkedLocalIds.has(localId))) continue;
    const mapping = mappingFor(mapDoc, tx.providerAccountId);
    if (atlasAccountRole(mapping) !== 'household-cash' || !mapping.canonical) continue;
    const amount = lunchMoneyDebitAmount(tx.amount);
    const date = parseIsoDate(tx.date);
    if (!(Number.isFinite(amount) && amount > 0) || !date) continue;
    const keys = new Set();
    for (const rule of rules) {
      if (mapping.canonical.id !== rule.atlasAccountId) continue;
      // A pending row has no posted receipt: like the pending-bill disclosure
      // (collectIdentityHits), it reads the rule's identity fields only, and a
      // rule that requires posted evidence still never pairs it.
      if (!matchesIdentityFields(tx, rule) || !ruleCurrencyQualified(tx, rule)) continue;
      const near = nearestBillOccurrence(plan, rule.eventId, date);
      if (!near || near.off > near.reach) continue;
      keys.add(rule.eventId + '@' + near.date);
    }
    if (keys.size !== 1) continue;
    const key = [...keys][0];
    const list = pending.get(key) || [];
    list.push({ localId, amount, date, account: String(tx.providerAccountId) });
    pending.set(key, list);
  }
  for (const [key, pendings] of pending) {
    const posts = posted.get(key) || [];
    if (pendings.length !== 1 || posts.length !== 1) continue;
    const [p] = pendings, [q] = posts;
    if (p.account !== q.account || Math.abs(p.amount - q.amount) > IDENTITY_AMOUNT_EPSILON || p.date > q.date) continue;
    out.add(p.localId);
  }
  return out;
}

// A payment linked to a bill that doesn't fit it (Grok, Plan #6, 2026-11-17).
// A posted row whose recurring link or single "item:" note names exactly one
// bill, but which that bill's rule rejected, stays counted once as ordinary
// money out (no payee fallback; neither bill settles). This names, for the
// row's display only, the linked bill and the first gate that failed:
// account, currency, direction, date or amount. Nothing reads it for math.
// A row whose two links name different bills is the consumed-twice path and
// is not named here; nor is a row whose gates all pass (its occurrence was
// left unsettled for another reason, so no single check can be named), nor
// a near-due candidate, which is already named on its bill.
function linkedBillMisfitIds(collapsed, opts, linkedLocalIds, existingLocalId) {
  const out = new Map();
  const plan = (opts && (opts.planForIdentity || opts.plan)) || null;
  const mapDoc = opts && opts.accountMap;
  const rules = stampRuleSetClaims(opts && opts.identityRules).filter(rule => rule && rule.eventId
    && (ruleLunchMoneyRecurringIds(rule).length || ruleLunchMoneyItemNames(rule).length
      || ruleCategoryClaims(rule).length)
    && isBillOrObligationEvent(plan, rule.eventId));
  if (!plan || !mapDoc || !rules.length) return out;
  const billLabel = id => {
    const row = [].concat(plan.bills || [], plan.obligations || []).find(r => r && r.id === id);
    return row && typeof row.label === 'string' && row.label.trim() ? row.label.trim() : null;
  };
  for (const tx of collapsed || []) {
    if (!tx || tx.pending === true || tx.contradictoryEvidence === true) continue;
    if (tx.pendingPostedDuplicate === true || tx.pendingPostedAmbiguous === true) continue;
    const localId = existingLocalId(tx.providerTransactionId);
    if (!localId || (linkedLocalIds && linkedLocalIds.has(localId))) continue;
    const linkedTo = tx.recurringId == null ? '' : String(tx.recurringId).trim();
    const items = noteItemNames(tx.notes);
    const conflict = opts.conflictingBillLinks?.get(tx);
    if (conflict) {
      out.set(localId, { ...conflict, label: billLabel(conflict.id), otherLabel: billLabel(conflict.otherId), check: 'links disagree' });
      continue;
    }
    const byRecurring = rules.filter(rule => linkedTo && ruleLunchMoneyRecurringIds(rule).includes(linkedTo));
    const byItem = rules.filter(rule => items.length === 1 && ruleLunchMoneyItemNames(rule).includes(items[0]));
    const owners = byRecurring.concat(byItem.filter(rule => !byRecurring.includes(rule)));
    const ids = Array.from(new Set(owners.map(rule => rule.eventId)));
    // Grok Bot (after #1265): a recurring link and an item note naming different bills settle
    // neither; the payment is money out to confirm, and its line names both bills.
    // Lead (on #1267): the two naming notes below are for money out only; a refund gets neither.
    const moneyOut = lunchMoneyDebitAmount(tx.amount) > 0;
    const recurringIds = Array.from(new Set(byRecurring.map(rule => rule.eventId)));
    const itemIds = Array.from(new Set(byItem.map(rule => rule.eventId)));
    if (recurringIds.length === 1 && itemIds.length === 1 && recurringIds[0] !== itemIds[0]) {
      if (moneyOut) out.set(localId, { id: recurringIds[0], label: billLabel(recurringIds[0]),
        otherId: itemIds[0], otherLabel: billLabel(itemIds[0]), check: 'links disagree' });
      continue;
    }
    if (!ids.length) {
      // Grok Bot (after #1264): a claimed single-bill category renamed (or removed) since Dale
      // confirmed it links nothing and reads To confirm; its line names the category.
      const categoryId = tx.categoryId == null ? '' : String(tx.categoryId).trim();
      const claimants = categoryId ? rules.filter(rule => ruleCategoryClaims(rule).includes(categoryId)) : [];
      if (moneyOut && claimants.length === 1 && !categoryNameConfirmed(claimants[0], categoryId, tx.categoryLabel)) {
        const name = typeof tx.categoryLabel === 'string' && tx.categoryLabel.trim() ? tx.categoryLabel.trim() : null;
        // Removed (no ledger name): the last name Dale confirmed for that id, when exactly one is recorded.
        const confirmed = name ? null : confirmedCategoryName(claimants[0], categoryId);
        out.set(localId, { id: claimants[0].eventId, label: billLabel(claimants[0].eventId), check: 'category',
          categoryName: name, ...(confirmed ? { confirmedCategoryName: confirmed } : {}) });
      }
      continue;
    }
    if (ids.length !== 1) continue;
    const refusal = linkedBillFirstFailedCheck(tx, owners, plan, mapDoc);
    if (refusal) out.set(localId, { id: ids[0], label: billLabel(ids[0]), check: refusal.check,
      ...(moneyOut && items.length <= 1 && refusal.occurrenceDate
        ? { occurrenceDate: refusal.occurrenceDate } : {}) });
  }
  return out;
}

function linkedBillFirstFailedCheck(tx, rules, plan, mapDoc) {
  const mapping = mappingFor(mapDoc, tx.providerAccountId);
  const accountId = mapping && mapping.canonical && mapping.canonical.id;
  const amount = lunchMoneyDebitAmount(tx.amount);
  const order = ['account', 'currency', 'direction', 'date', 'amount'];
  let best = null;
  const amountDates = new Set();
  for (const rule of rules) {
    let failed = null;
    if (!accountId || (rule.atlasAccountId && accountId !== rule.atlasAccountId)) failed = 'account';
    else if (!ruleCurrencyQualified(tx, rule)) failed = 'currency';
    else if ((rule.direction === 'credit' && !(amount < 0)) || (rule.direction === 'debit' && !(amount > 0))) {
      failed = 'direction';
    } else {
      const dates = coveringScheduledDates(plan, rule, tx.date, tx)
        .filter(date => postingDateRelation(date, tx.date, rule, tx)
          && scheduledOccurrence(plan, rule.eventId, date).length === 1);
      if (!dates.length) failed = 'date';
      else if (!dates.some(date => linkedBillAmountFits(rule, amount, scheduledOccurrence(plan, rule.eventId, date)))) {
        failed = 'amount';
        for (const date of dates) amountDates.add(date);
      } else return null;
    }
    if (best == null || order.indexOf(failed) > order.indexOf(best)) best = failed;
  }
  // Additional display hint only: keep the incumbent refusal and attach an
  // occurrence only when all qualifying date paths point to the same one.
  return best && { check: best, occurrenceDate: best === 'amount' && amountDates.size === 1
    ? amountDates.values().next().value : null };
}

function linkedBillAmountFits(rule, amount, scheduled) {
  const need = Math.abs(Number(scheduled[0].amount));
  if (rule.settlesWhen === SETTLES_WHEN_AMOUNT_AT_LEAST && !(Math.abs(amount) + IDENTITY_AMOUNT_EPSILON >= need)) return false;
  if (rule.settlesWhen === SETTLES_WHEN_EXACT_SCHEDULED_AMOUNT
    && !(isFinite(need) && isFinite(amount) && Math.abs(Math.abs(amount) - need) <= IDENTITY_AMOUNT_EPSILON)) return false;
  return billDebitAmountConsistent(rule, amount, scheduled[0].amount);
}

// TL ruling 2026-12-18 (N2, rule 17): a pending debit from the rule's account that carries the ledger's item note or recurring link is
// that bill's payment whatever its date. In its window the matcher links it; here one dated off the window but inside the near-due reach
// of one occurrence links the same way (it names exactly one plan bill, the matcher's own amount gate holds), so it is a pending
// payment of that occurrence (counted once, the bill stays due) and not a near-due hold or ordinary spending.
function noteNearBillHit(tx, mapping, rules, plan) {
  const date = parseIsoDate(tx.date);
  const amount = lunchMoneyDebitAmount(tx.amount);
  if (!date || !(amount > 0) || !mapping || !mapping.canonical) return null;
  const found = [];
  for (const rule of rules) {
    if (!rule || rule.direction !== 'debit' || rule.transactionKind === 'transfer' || rule.settlesWhen || rule.sameAccountSplitLegs === true) continue;
    if (rule.atlasAccountId !== mapping.canonical.id || !isBillOrObligationEvent(plan, rule.eventId)) continue;
    if (!['item-note', 'recurring'].includes(transactionIdentityEvidence(tx, rule)) || !ruleCurrencyQualified(tx, rule)) continue;
    const near = nearestBillOccurrence(plan, rule.eventId, date);
    if (!near || near.off < 1 || near.off > near.reach) continue;
    const planned = (scheduledOccurrence(plan, rule.eventId, near.date)[0] || {}).amount;
    if (!(amount <= Math.abs(planned)) && !billDebitAmountConsistent(rule, amount, planned)) continue;
    found.push({ id: rule.eventId, date: near.date, postingDate: tx.date, providerTransactionId: tx.providerTransactionId,
      providerAccountId: tx.providerAccountId, direction: 'debit', identityEvidence: 'item-note', observedAmount: amount,
      atlasAccountId: mapping.canonical.id, settlesWhen: null });
  }
  return found.length === 1 ? found[0] : null;
}

function pendingOnlyBillActuals(collapsed, opts, representedActuals, existingLocalId) {
  const window = opts && opts.transactionWindow;
  if (window && window.complete === false) return [];
  const rules = stampRuleSetClaims(opts && opts.identityRules).filter(ruleHasIdentity);
  if (!rules.length) return [];
  const plan = (opts && (opts.planForIdentity || opts.plan)) || null;
  const mapDoc = opts && opts.accountMap;
  const absent = opts && opts.absentPendingIds;
  const taken = new Set((representedActuals || [])
    .filter(row => row && row.id && row.date)
    .map(row => row.id + '@' + row.date));
  const groups = new Map();
  for (const tx of collapsed || []) {
    if (!tx || tx.pending !== true || tx.contradictoryEvidence === true) continue;
    if (tx.pendingPostedDuplicate === true || tx.pendingPostedAmbiguous === true) continue;
    const mapping = mapDoc ? mappingFor(mapDoc, tx.providerAccountId) : null;
    if (atlasAccountRole(mapping) !== 'household-cash') continue;
    // A note that names more than one item assigns the row to more than one bill. It clears none.
    // When those names are two bill occurrences, the debit stays a bill payment and is not spent beside them.
    const namedItems = noteItemNames(tx.notes || tx.note);
    if (namedItems.length > 1) {
      if (lunchMoneyDebitAmount(tx.amount) > 0 && opts && opts.ambiguousPendingBillIds) {
        const owners = new Set();
        for (const rule of rules) {
          if (!rule || !isBillOrObligationEvent(plan, rule.eventId)) continue;
          if (namedItems.some(name => ruleLunchMoneyItemNames(rule).includes(name))) owners.add(rule.eventId);
        }
        const localId = existingLocalId(tx.providerTransactionId);
        if (owners.size >= 2 && localId) opts.ambiguousPendingBillIds.add(localId);
      }
      continue;
    }
    const hits = collectIdentityHits(tx, {
      accountMap: mapDoc,
      plan,
      identityRules: rules,
      transactions: collapsed,
    }, rules).filter(hit => hit
      && !hit.settlesWhen
      && hit.sameAccountSplitLegs !== true
      // A pending debit under the opt-in late window is identity, never
      // settlement: only a posted debit settles it (#918 review).
      && hit.lateWindow !== true
      && isBillOrObligationEvent(plan, hit.id));
    if (!hits.length) {
      const noteHit = noteNearBillHit(tx, mapping, rules, plan);
      if (noteHit) hits.push(noteHit);
    }
    if (hits.length !== 1) continue;
    const key = hits[0].id + '@' + hits[0].date;
    if (taken.has(key)) continue;
    const localId = existingLocalId(hits[0].providerTransactionId);
    if (!localId) continue;
    const householdBill = ((plan && plan.bills) || []).some(bill => bill && bill.id === hits[0].id)
      && !isCardPaidPlanBill(plan, hits[0].id);
    const fellOff = !!(absent && tx.providerTransactionId != null && absent.has(String(tx.providerTransactionId)));
    // A fell-off pre-authorisation is not a payment. Keep the link so the debit is not spent beside the bill.
    // A pending debit that pays its household bill has its row already (OD-089, pendingBillPayments). One that does not is linked, counted
    // once and the bill stays due.
    let disposition = null;
    if (householdBill && fellOff) disposition = 'mismatch';
    else if (householdBill) disposition = 'unsorted';
    else if (fellOff) continue;
    // TL ruling 2026-12-18: money leaving the Bills account is never counted nowhere. An unsorted pending debit above the plan
    // (by more than the cent, as pendingHitIsExactScheduledAmount) is no payment of this occurrence: it stays unlinked, so it is
    // spent once in its Budget row or Other spending and the bill stays due (errs low). At or below the plan it is the bill's one
    // payment, counted once there.
    // TICKFAM4 item 2 (H4): a bill paid by card (or an obligation that is no household bill) has no disposition; the same rule holds for it: a debit above the plan is no payment.
    if (disposition === 'unsorted' || disposition === null) {
      const planned = Math.abs(Number((scheduledOccurrence(plan, hits[0].id, hits[0].date)[0] || {}).amount));
      if (isFinite(planned) && planned > 0 && Math.abs(Number(hits[0].observedAmount)) > planned + IDENTITY_AMOUNT_EPSILON) continue;
    }
    const list = groups.get(key) || [];
    list.push({ hit: hits[0], localId, disposition });
    groups.set(key, list);
  }
  const rows = [];
  for (const list of groups.values()) {
    if (list.length !== 1) continue;
    const hit = list[0].hit;
    const amt = Number(hit.observedAmount);
    if (!isFinite(amt)) continue;
    const disposition = list[0].disposition;
    const tie = disposition === 'mismatch' || disposition === 'unsorted' ? false
      : occurrenceBillPaidTie(hit.id, [hit.providerTransactionId], collapsed, opts && opts.identityRules);
    rows.push({
      id: hit.id,
      date: hit.date,
      actual: Math.round(amt * 100) / 100,
      postedOn: hit.postingDate || hit.date,
      transactionId: list[0].localId,
      pending: true,
      // Unsorted and mismatch rows stay linked and unpaid.
      ...(disposition === 'unsorted' ? { unsortedPending: true } : {}),
      ...(disposition === 'mismatch' ? { pendingMismatch: true } : {}),
      ...(tie ? { paidTie: true } : {}),
    });
  }
  return rows;
}

// Reviewed Lunch Money recurring items (owner, #821 6956651970), reduced to
// schedule fields. FOUNDATION — NOT COMPLETION: no Forecast or page code reads
// this block yet (consumer S2, which waits on Grok Bot under rule 17). Kept:
// only status 'reviewed' items whose id a transaction-identity rule names in
// lunchMoneyRecurringIds. Every other item is dropped and counted by reason
// only. No payee, description, notes, category, amount or provider account id
// leaves; found transactions are this packet's local ids, never provider ids.
// An item whose schedule fields did not validate is dropped (fail closed).
const RECURRING_ITEM_KEYS = Object.freeze(['recurringId', 'granularity', 'quantity', 'anchorDate',
  'startDate', 'endDate', 'currency', 'accountRole', 'expectedDates', 'foundTransactionLocalIds']);
const RECURRING_DROP_REASONS = Object.freeze(['not-reviewed', 'not-named', 'schedule-invalid']);
const RECURRING_SCHEDULE_FIELDS = new Set(['status', 'criteria', 'criteria.startDate', 'criteria.endDate',
  'criteria.granularity', 'criteria.quantity', 'criteria.anchorDate', 'criteria.currency',
  'criteria.plaidAccountId', 'criteria.manualAccountId', 'matches', 'matches.expectedOccurrenceDates',
  'matches.foundTransactions']);
// Each reviewed, named item the review does not apply is recorded where it
// is refused, with its Atlas plan row (only when exactly one plan row has the
// one event id that names it, else null) and one closed reason code (lead
// dispatch 2026-11-17 part (b), Option S). No provider id, amount or date.
const RECURRING_REFUSAL_CODES = Object.freeze(['not-started', 'rule-names-no-event', 'several-rules', 'several-items',
  'no-plan-row', 'plan-row-ambiguous', 'plan-row-unsupported', 'once-bill', 'account-mismatch', 'date-invalid',
  'item-ended', 'cadence-unmapped', 'cadence-amount-unconfirmed', 'day-after-statement-due', 'cutover-unsafe',
  'expected-dates-mismatch', 'link-anchor-missing', 'link-anchor-conflict']);
const RECURRING_REFUSAL_KEYS = Object.freeze(['billId', 'obligationId', 'reasonCode']);
// The plan-id shape a served refusal may carry: lowercase, starting with a
// letter, letters, digits and hyphens. An all-digit Lunch Money id never fits.
function recurringRefusalPlanId(v) {
  return typeof v === 'string' && v.length <= 64 && /^[a-z][a-z0-9-]*$/.test(v);
}
// Reviewed Lunch Money items no identity rule names (lead dispatch, 2026-11-20): so the owner's team can write the
// lunchMoneyRecurringIds links, each is listed with its numeric id and its schedule only: granularity, quantity, anchor,
// start and end dates, the Atlas role of its account, and the dates of the transactions Lunch Money found for it in the
// window. No payee, description, amount, notes, category, currency, provider account id or transaction id leaves. An item
// whose schedule did not read is listed as unavailable (its id only), never guessed. Suggestions (not reviewed) are not here.
const RECURRING_UNNAMED_READ_KEYS = Object.freeze(['recurringId', 'status', 'granularity', 'quantity', 'anchorDate', 'startDate',
  'endDate', 'accountRole', 'foundDates']);
const RECURRING_UNNAMED_UNAVAILABLE_KEYS = Object.freeze(['recurringId', 'status', 'reason']);
const RECURRING_UNNAMED_ROLES = Object.freeze(['household-cash', 'household-reserve', 'revolving-credit', 'heloc', 'mortgage',
  EXTERNAL_LIVE_ROLE, 'unmapped']);
function recurringUnnamedEntryLooksSanitized(entry) {
  const keysAre = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj)
    && Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key));
  const date = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && realIsoDay(v);
  if (!entry || typeof entry !== 'object' || typeof entry.recurringId !== 'string' || !/^\d+$/.test(entry.recurringId)) return false;
  if (entry.status === 'unavailable') return keysAre(entry, RECURRING_UNNAMED_UNAVAILABLE_KEYS) && entry.reason === 'schedule-unreadable';
  return entry.status === 'read' && keysAre(entry, RECURRING_UNNAMED_READ_KEYS)
    && ['day', 'week', 'month', 'year'].includes(entry.granularity)
    && Number.isSafeInteger(entry.quantity) && entry.quantity >= 1
    && date(entry.anchorDate)
    && (entry.startDate === null || date(entry.startDate)) && (entry.endDate === null || date(entry.endDate))
    && (entry.accountRole === null || RECURRING_UNNAMED_ROLES.includes(entry.accountRole))
    && Array.isArray(entry.foundDates) && entry.foundDates.every(date)
    && entry.foundDates.every((d, i) => i === 0 || entry.foundDates[i - 1] < d);
}
// One reviewed, unnamed item as its closed entry; null when its id is not a Lunch Money recurring id (it is then only counted).
function unnamedRecurringEntry(item, opts) {
  const id = item && item.providerId != null ? String(item.providerId) : '';
  if (!/^\d+$/.test(id)) return null;
  const unreadable = { recurringId: id, status: 'unavailable', reason: 'schedule-unreadable' };
  const c = item.criteria, m = item.matches;
  const broken = (item.unavailableFields || []).some(field => RECURRING_SCHEDULE_FIELDS.has(field)
    || [...RECURRING_SCHEDULE_FIELDS].some(prefix => field.startsWith(prefix + '.')));
  const found = m && Array.isArray(m.foundTransactions) ? m.foundTransactions : null;
  if (broken || !c || !found) return unreadable;
  const providerAccountId = c.plaidAccountId != null ? c.plaidAccountId : c.manualAccountId;
  const entry = { recurringId: id, status: 'read', granularity: c.granularity, quantity: c.quantity, anchorDate: c.anchorDate,
    startDate: c.startDate == null ? null : c.startDate, endDate: c.endDate == null ? null : c.endDate,
    accountRole: providerAccountId == null ? null : atlasAccountRole(mappingFor((opts && opts.accountMap) || {}, providerAccountId)),
    foundDates: Array.from(new Set(found.map(f => f && f.date))).sort() };
  return recurringUnnamedEntryLooksSanitized(entry) ? entry : unreadable;
}

function sanitizedRecurringEvidence(raw, opts) {
  if (raw == null) return null;
  // A response that claims to continue beyond what it returned (paging keys
  // the contract does not have) may be missing items: the read is unavailable.
  if (raw.status !== 'read' || !raw.read || !Array.isArray(raw.read.items)
    || raw.read.unexpectedPaginationEvidence !== false) {
    return { source: 'provider-observe:lunchmoney', status: 'unavailable', reason: 'recurring-read-failed' };
  }
  const named = new Set();
  for (const rule of opts.identityRules || []) for (const id of ruleLunchMoneyRecurringIds(rule)) named.add(id);
  const dropped = Object.fromEntries(RECURRING_DROP_REASONS.map(reason => [reason, 0]));
  const items = [];
  const unnamed = [];
  for (const item of raw.read.items) {
    if (!item || item.status !== 'reviewed') { dropped['not-reviewed'] += 1; continue; }
    if (!named.has(String(item.providerId))) {
      dropped['not-named'] += 1;
      const entry = unnamedRecurringEntry(item, opts);
      if (entry) unnamed.push(entry);
      continue;
    }
    const c = item.criteria, m = item.matches;
    const broken = (item.unavailableFields || []).some(field => RECURRING_SCHEDULE_FIELDS.has(field)
      || [...RECURRING_SCHEDULE_FIELDS].some(prefix => field.startsWith(prefix + '.')));
    const expected = m && Array.isArray(m.expectedOccurrenceDates) ? m.expectedOccurrenceDates : null;
    const found = m && Array.isArray(m.foundTransactions) ? m.foundTransactions : null;
    if (broken || !c || !c.granularity || !c.quantity || !c.anchorDate || !c.currency || !expected || !found
      || !expected.every(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))) {
      dropped['schedule-invalid'] += 1; continue;
    }
    const providerAccountId = c.plaidAccountId != null ? c.plaidAccountId : c.manualAccountId;
    items.push({
      recurringId: String(item.providerId),
      granularity: c.granularity,
      quantity: c.quantity,
      anchorDate: c.anchorDate,
      startDate: c.startDate == null ? null : c.startDate,
      endDate: c.endDate == null ? null : c.endDate,
      currency: c.currency.toLowerCase(),
      accountRole: providerAccountId == null ? null : atlasAccountRole(mappingFor(opts.accountMap || {}, providerAccountId)),
      expectedDates: expected.slice(),
      // Only rows this packet carries: a found transaction outside it has no local id.
      foundTransactionLocalIds: Array.from(new Set(found.map(f => f && f.transactionId != null
        ? opts.existingLocalId(f.transactionId) : null).filter(Boolean))),
    });
  }
  // The review's refusals, copied field by field into the closed shape. An
  // id outside the plan-id shape reads null for that entry only, and an
  // entry without a closed code is left out, so one bad entry never fails
  // the whole block (recurringEvidenceLooksSanitized stays strict).
  const refused = (Array.isArray(opts.refused) ? opts.refused : [])
    .filter(r => r && RECURRING_REFUSAL_CODES.includes(r.reasonCode))
    .map(r => {
      const billId = recurringRefusalPlanId(r.billId) ? r.billId : null;
      const obligationId = recurringRefusalPlanId(r.obligationId) ? r.obligationId : null;
      return { billId, obligationId: billId ? null : obligationId, reasonCode: r.reasonCode };
    });
  return { source: 'provider-observe:lunchmoney', status: 'read',
    window: { startDate: raw.read.requestedWindow?.startDate ?? null, endDate: raw.read.requestedWindow?.endDate ?? null },
    items, dropped, refused, unnamed };
}

// S2 (owner decision #821 6956651970 (a)/(b): a REVIEWED Lunch Money
// recurring item is the authority for its bill's schedule, and "reviewed"
// confirms the schedule only). The amount, firstDue and the amount tag stay
// the plan's. Settlement is decided elsewhere (identity rules, and for an
// opt-in rule Lunch Money's own matches).
// Day leads (owner decision, Dale 2026-11-17: "no friction if the date
// drifts"): the item's anchor day leads every future occurrence, tagged
// confirmed, even when it differs from the plan's day.
// Cadence leads (owner decision, Dale 2026-11-18): the item's cadence leads
// too, wherever Forecast expands it exactly (recurringItemTiming): monthly,
// quarterly, biweekly and yearly; and an ended item stops the bill after its
// end date (lastDue). This retires Grok Bot's monthly-only cadence guard.
// Any doubt keeps the plan's cadence and day. A linked fallback date is estimated: an unavailable read,
// a cadence Forecast cannot map, an item not yet started, an item named by
// zero or several rules, a bill named by several items, a once bill, a
// paying account whose role does not match, or expected dates the mapped
// cadence does not produce.
function recurringBillSchedules(block, identityRules, plan, asOf, opts) {
  return recurringBillScheduleReview(block, identityRules, plan, asOf, opts).schedules;
}
// Each reviewed item's expected amount per occurrence (criteria.amount, an
// exact decimal string, or null), keyed by provider id, from the read itself.
// Used only to test consistency; it never becomes a served amount.
function recurringItemAmounts(raw) {
  const out = new Map();
  const items = raw && raw.status === 'read' && raw.read && Array.isArray(raw.read.items) ? raw.read.items : [];
  for (const item of items) {
    if (!item || item.providerId == null) continue;
    const amount = item.criteria && typeof item.criteria.amount === 'string' ? Number(item.criteria.amount) : NaN;
    out.set(String(item.providerId), Number.isFinite(amount) ? amount : null);
  }
  return out;
}
// A real calendar day: the ISO shape and a UTC round trip (no Feb 30).
function realIsoDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(value + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}
// #1289 blocker 1: a cadence change keeps the plan's per-occurrence amount,
// so it is safe only when the reviewed item expects about that amount each
// time. Consistent means within the bill matchers' share (1.5x) either way.
function recurringAmountConsistent(itemAmount, planAmount) {
  const a = Math.abs(Number(itemAmount)), b = Math.abs(Number(planAmount));
  if (!(Number.isFinite(a) && a > 0 && Number.isFinite(b) && b > 0)) return false;
  return Math.max(a, b) <= Math.min(a, b) * BILL_IDENTITY_AMOUNT_SHARE + IDENTITY_AMOUNT_EPSILON;
}
// The bill-schedule fields a reviewed Lunch Money item may set on the served
// plan (owner decision, Dale 2026-11-18: cadence also comes from Lunch Money).
const RECURRING_TIMING_FIELDS = ['frequency', 'day', 'month', 'anchor', 'lastDue', 'timingBefore'];
// The bill's own cadence fields a cutover keeps for occurrences before it.
const RECURRING_CUTOVER_FIELDS = ['frequency', 'day', 'month', 'anchor'];

// Lunch Money cadence -> a Forecast cadence it can expand exactly; anything
// else is null (the plan's cadence and day stand, estimated).
//   month x1 -> monthly on the anchor day
//   month x3 -> quarterly on the anchor day, phased by the anchor date
//   week  x2 -> biweekly from the anchor date
//   year  x1 -> yearly on the anchor's month and day
function recurringItemTiming(item) {
  const anchor = item.anchorDate;
  const day = Number(anchor.slice(8, 10));
  const month = Number(anchor.slice(5, 7));
  if (!(day >= 1 && day <= 31) || !(month >= 1 && month <= 12)) return null;
  if (item.granularity === 'month' && item.quantity === 1) return { frequency: 'monthly', day };
  if (item.granularity === 'month' && item.quantity === 3) return { frequency: 'quarterly', day, anchor };
  if (item.granularity === 'week' && item.quantity === 2) return { frequency: 'biweekly', anchor };
  if (item.granularity === 'year' && item.quantity === 1) return { frequency: 'yearly', month, day };
  return null;
}

// Apply a schedule to one bill row (served plan only): its timing fields are
// replaced by the schedule's, and its date tag becomes confirmed. Amount,
// firstDue and the amount tag stay the plan's.
// Amounts from Lunch Money (owner, Dale 2026-11-21: Lunch Money is where he manages his bills, amounts included). A
// linked bill's served amount is its reviewed item's amount when that is a positive whole-cent CAD amount; the
// plan's amount stands otherwise, with a closed reason. Served plan only (data.json is never written); settled and
// represented occurrences keep their own amounts; the amount tag stays the plan's (no promotion). Card and
// obligation rows never take an item amount (CardMinimumContract owns them); excluded bills keep the plan's.
const RECURRING_AMOUNT_EXCLUDED_BILL_IDS = Object.freeze(new Set([
  'bell', // Owner (Dale 2026-11-21): 160 a month arrives as two payments; its item covers one line only.
]));
function recurringBillAmount(item, bill, amounts) {
  if (RECURRING_AMOUNT_EXCLUDED_BILL_IDS.has(bill.id)) return { reason: 'amount-excluded' };
  if (bill.amountSchedule !== undefined) return { reason: 'amount-schedule-present' };
  if (item.currency !== 'cad') return { reason: 'amount-currency' };
  const value = amounts instanceof Map ? amounts.get(item.recurringId) : null;
  const cents = typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 100) : null;
  if (cents == null || !(cents > 0) || Math.abs(cents - value * 100) > 1e-6) return { reason: 'amount-unavailable' };
  return { amount: cents / 100 };
}
// The served amount is applied separately (applyRecurringAmount), after the live overlay's owner-policy guard, as
// Lunch Money budget targets are: the guard checks the overlay against the canonical plan, not this derived input.
// A link's cutover (#1583 reviews 7100673283, 7102068014; desk ruling (b)): the item's amount applies only from the link's
// `linkedFrom` (the schedule's amountFrom), as its timing does, whether or not the timing changed. The served bill's
// scalar amount is the item's; `providerPriceCutover` { from, amountBefore } keeps the plan's own amount for an occurrence
// before the cutover. Forecast prices each occurrence from it (billOccurrenceAmount, the occurrence-price owner), and it
// is separate from the owner's authored amountSchedule. A bill that already has an amountSchedule never takes an item
// amount (recurringBillAmount refuses it with `amount-schedule-present`, and this function checks again so the owner's
// schedule is never overwritten).
function applyRecurringAmount(bill, schedule) {
  if (!bill || !schedule || schedule.billId !== bill.id) return bill;
  if (!(typeof schedule.amount === 'number' && Number.isFinite(schedule.amount) && schedule.amount > 0)) return bill;
  if (bill.amountSchedule !== undefined) return bill;
  // The cutover is the link's validated linkedFrom (amountFrom), carried with the amount whether or not the timing changed.
  const from = schedule.amountFrom;
  const cutover = typeof from === 'string' && realIsoDay(from) ? from : null;
  if (cutover && bill.amount !== schedule.amount) {
    return { ...bill, amount: schedule.amount, providerPriceCutover: { from: cutover, amountBefore: bill.amount } };
  }
  return { ...bill, amount: schedule.amount };
}
function applyRecurringSchedule(bill, schedule) {
  if (Object.hasOwn(schedule, 'fallbackFrom')) {
    if (bill.id !== schedule.billId || bill.frequency === 'once' || !validBillLinkDate(schedule.fallbackFrom)) return bill;
    // Preserve any existing pre-link cadence. No field of the plan's schedule comes from a rejected item.
    return { ...bill, dateConfidence: 'estimated', timingBefore: bill.timingBefore || billTimingBefore(bill, schedule.fallbackFrom) };
  }
  const out = { ...bill };
  for (const field of RECURRING_TIMING_FIELDS) delete out[field];
  for (const field of RECURRING_TIMING_FIELDS) if (Object.hasOwn(schedule.timing, field)) out[field] = schedule.timing[field];
  // A provider end can shorten the schedule, but it cannot extend an
  // owner-entered end, including when the provider item is still open.
  if (realIsoDay(bill.lastDue) && (!out.lastDue || bill.lastDue < out.lastDue)) out.lastDue = bill.lastDue;
  out.dateConfidence = schedule.dateConfidence;
  return out;
}

// Forecast's existing timing cutover carries the plan's historical date confidence on either outcome.
function billTimingBefore(bill, from) {
  const before = { from };
  for (const field of RECURRING_CUTOVER_FIELDS) if (bill[field] !== undefined) before[field] = bill[field];
  before.dateConfidence = bill.dateConfidence === 'confirmed' ? 'confirmed' : 'estimated';
  return before;
}

function validBillLinkDate(from) {
  return realIsoDay(from) && from.endsWith('-01');
}

function recurringBillDateFallbacks(identityRules, plan, schedules) {
  const applied = new Set(schedules.map(s => s.billId));
  const anchors = new Map();
  for (const rule of identityRules || []) {
    if (!rule?.eventId || !ruleLunchMoneyRecurringIds(rule).length) continue;
    const from = rule.linkedFrom;
    // Only a recorded, unambiguous link date can separate provider timing from plan history.
    if (!anchors.has(rule.eventId)) anchors.set(rule.eventId, from);
    else if (anchors.get(rule.eventId) !== from) anchors.set(rule.eventId, null);
  }
  const fallbacks = [];
  const bills = Array.isArray(plan?.bills) ? plan.bills : [];
  const obligations = Array.isArray(plan?.obligations) ? plan.obligations : [];
  for (const bill of bills) {
    if (!bill || bill.frequency === 'once' || applied.has(bill.id)) continue;
    const from = anchors.get(bill.id);
    if (!validBillLinkDate(from)) continue;
    if (bills.filter(row => row?.id === bill.id).length !== 1 || obligations.some(row => row?.id === bill.id)) continue;
    fallbacks.push({ billId: bill.id, fallbackFrom: from });
  }
  return fallbacks;
}

function recurringBillScheduleReview(block, identityRules, plan, asOf, opts) {
  const refused = [];
  const done = schedules => ({ schedules, refused, fallbacks: recurringBillDateFallbacks(identityRules, plan, schedules) });
  if (!plan || !asOf) return { schedules: [], refused, fallbacks: [] };
  if (!block || block.status !== 'read' || !Array.isArray(block.items)) return done([]);
  const bills = Array.isArray(plan.bills) ? plan.bills : [];
  const obligations = Array.isArray(plan.obligations) ? plan.obligations : [];
  const rowOf = eventId => {
    const b = eventId == null ? 0 : bills.filter(bill => bill && bill.id === eventId).length;
    const o = eventId == null ? 0 : obligations.filter(row => row && row.id === eventId).length;
    return { billId: b === 1 && o === 0 ? eventId : null, obligationId: o === 1 && b === 0 ? eventId : null };
  };
  const refuse = (eventId, reasonCode) => { refused.push({ ...rowOf(eventId), reasonCode }); };
  const byBill = new Map();
  const linkedFromByBill = new Map();
  for (const item of block.items) {
    const eventIds = new Set();
    for (const rule of identityRules || []) {
      if (ruleLunchMoneyRecurringIds(rule).includes(item.recurringId) && rule.eventId) {
        eventIds.add(String(rule.eventId));
        // Collect every recorded link start month this item's rules carry for
        // the bill, as a set, so rule order cannot choose between them (#1990).
        const key = String(rule.eventId);
        if (!linkedFromByBill.has(key)) linkedFromByBill.set(key, new Set());
        if (typeof rule.linkedFrom === 'string') linkedFromByBill.get(key).add(rule.linkedFrom);
      }
    }
    const only = eventIds.size === 1 ? [...eventIds][0] : null;
    if (item.startDate && item.startDate > asOf) { refuse(only, 'not-started'); continue; }
    if (eventIds.size !== 1) { refuse(null, eventIds.size ? 'several-rules' : 'rule-names-no-event'); continue; }
    byBill.set(only, (byBill.get(only) || []).concat([item]));
  }
  const out = [];
  for (const [billId, items] of byBill) {
    if (items.length !== 1) { for (const _ of items) refuse(billId, 'several-items'); continue; }
    const item = items[0];
    const matches = bills.filter(bill => bill && bill.id === billId);
    const obligationMatches = obligations.filter(row => row && row.id === billId);
    if (!matches.length && obligationMatches.length === 1) {
      const schedule = recurringObligationSchedule(item, obligationMatches[0], plan, asOf);
      if (schedule.refused) refuse(billId, schedule.refused); else out.push(schedule);
      continue;
    }
    if (matches.length !== 1 || obligationMatches.length) {
      refuse(billId, matches.length || obligationMatches.length ? 'plan-row-ambiguous' : 'no-plan-row'); continue;
    }
    if (matches[0].frequency === 'once') { refuse(billId, 'once-bill'); continue; }
    // A bill link without a recorded linkedFrom (an ISO first of a month)
    // changes no timing: fail closed.
    // Rules naming this bill and item must agree on that month: two different
    // recorded months cannot establish a cutover, whatever order the rules arrive in, so the plan's own dates
    // stand (#1990). No tie-break, so no schedule is invented.
    const linkedSet = linkedFromByBill.get(billId) || new Set();
    if (linkedSet.size > 1) { refuse(billId, 'link-anchor-conflict'); continue; }
    const linkedFrom = [...linkedSet][0];
    if (!validBillLinkDate(linkedFrom)) {
      refuse(billId, 'link-anchor-missing'); continue;
    }
    const bill = matches[0];
    const cash = ['chequing-a', 'chequing-b'].includes(bill.payingAccount);
    if (!cash || item.accountRole !== 'household-cash') { refuse(billId, 'account-mismatch'); continue; }
    if (!realIsoDay(item.anchorDate) || (item.endDate && !realIsoDay(item.endDate))) { refuse(billId, 'date-invalid'); continue; }
    const timing = recurringItemTiming(item);
    if (!timing) { refuse(billId, 'cadence-unmapped'); continue; }
    // A cadence change leads only when the item's expected amount per
    // occurrence matches the plan's (the amount stays the plan's). A day move
    // on the same cadence cannot change the load and needs no amount.
    if (timing.frequency !== bill.frequency) {
      const amounts = opts && opts.amounts instanceof Map ? opts.amounts : new Map();
      if (!recurringAmountConsistent(amounts.get(item.recurringId), bill.amount)) { refuse(billId, 'cadence-amount-unconfirmed'); continue; }
    }
    // An ended item stops the bill after its end date (lastDue).
    if (item.endDate) timing.lastDue = item.endDate;
    // Every date Lunch Money expects must be one Forecast expands from the
    // mapped timing; otherwise the plan's own cadence stands.
    const probe = { ...timing };
    const expected = item.expectedDates.slice().sort();
    if (expected.length) {
      const dates = Forecast.occurrences(probe, expected[0], expected[expected.length - 1]);
      if (!expected.every(date => dates.includes(date))) { refuse(billId, 'expected-dates-mismatch'); continue; }
    }
    // Recorded history is never re-dated (#1508 live check; lead design
    // ruling on the #1511 review): the cutover is the link's own recorded
    // `linkedFrom` date (the first of a month, set when the link is written),
    // never derived from the observation date, the pay period or the item's
    // start, so it cannot move between observations. Occurrences before it
    // keep the bill's own cadence and day (timingBefore); from it on, the
    // item's timing applies.
    // Preserve that date trust even when only the source of the cadence changes.
    // An identical prior cadence keeps the same dates, but the served
    // confirmation still starts at linkedFrom, not in the plan's history.
    timing.timingBefore = billTimingBefore(bill, linkedFrom);
    const amount = recurringBillAmount(item, bill, opts && opts.amounts);
    out.push({ billId, recurringId: item.recurringId, timing, dateConfidence: 'confirmed', source: 'lunchmoney-recurring',
      // The item's amount applies from the link's own validated linkedFrom, whether or not the timing changed (#1583 review
      // 7102068014: a price-only change has no timingBefore).
      ...(amount.amount != null ? { amount: amount.amount, amountFrom: linkedFrom } : { amountReason: amount.reason }) });
  }
  return done(out);
}

// E1 (lead dispatch 2026-11-18, census 4 and 9; option B, cutover): a card
// minimum or the HELOC cash minimum takes its planned day from its reviewed
// Lunch Money item, served plan only. Monthly items on monthly rows only; the
// amount and every tag stay the plan's. Recorded history is never re-dated:
// the new day applies only from the day after the latest recorded statement,
// sent payment or opening representation, and never before the observation
// date (timingBefore / cashTimingBefore keeps the earlier day before it). Any
// doubt keeps the plan:
//   - the row is not a monthly card payment or a monthly HELOC cash leg, or
//     is not paid from household cash, or the item is not monthly, has ended,
//     or has a date that is not a real day;
//   - the day would move past the latest known statement's due day, or, for
//     a card with no known statement, later than its plan day;
//   - an occurrence still due from the cutover would be lost (the first new
//     one must fall in that occurrence's month);
//   - the cutover would put two occurrences in one statement cycle or skip
//     one (the first new occurrence must fall in the calendar month right
//     after the last earlier-day one, between half a month and a month and a
//     half after it);
//   - Lunch Money's expected dates on or after the cutover are not the new
//     day's.
const MONTH_DAYS = 365.25 / 12;
function recurringObligationSchedule(item, row, plan, asOf) {
  const refuse = code => ({ refused: code });
  const card = row.effect === 'payment' && row.debtId && !row.nonCash && row.frequency === 'monthly';
  const heloc = row.nonCash && row.cashDay != null && row.frequency === 'monthly';
  if (!card && !heloc) return refuse('plan-row-unsupported');
  if (!['chequing-a', 'chequing-b'].includes(row.payingAccount) || item.accountRole !== 'household-cash') return refuse('account-mismatch');
  if (!realIsoDay(item.anchorDate)) return refuse('date-invalid');
  if (item.endDate) return refuse('item-ended');
  const timing = recurringItemTiming(item);
  if (!timing || timing.frequency !== 'monthly') return refuse('cadence-unmapped');
  const oldDay = Number(card ? row.day : row.cashDay);
  if (!(oldDay >= 1 && oldDay <= 31)) return refuse('plan-row-unsupported');
  const statements = card && Array.isArray(row.statementOccurrences) ? row.statementOccurrences : [];
  const latestStatement = statements.filter(r => r && realIsoDay(r.dueDate)).sort((a, b) => a.dueDate.localeCompare(b.dueDate)).pop();
  if (latestStatement && timing.day > Number(latestStatement.dueDate.slice(8, 10))) return refuse('day-after-statement-due');
  // With no known statement due day, a card's day may only move earlier.
  if (card && !latestStatement && timing.day > oldDay) return refuse('day-after-statement-due');
  const recorded = [];
  for (const r of statements) for (const d of [r && r.scheduledDate, r && r.dueDate]) if (realIsoDay(d)) recorded.push(d);
  for (const r of (card && Array.isArray(row.sentPayments) ? row.sentPayments : [])) {
    for (const d of [r && r.scheduledDate, r && r.postedOn]) if (realIsoDay(d)) recorded.push(d);
  }
  for (const r of (plan.opening && Array.isArray(plan.opening.representedEvents) ? plan.opening.representedEvents : [])) {
    if (r && r.id === row.id && realIsoDay(r.date)) recorded.push(r.date);
  }
  // The cutover is never before the observation date (#1293 blocker 1): an
  // occurrence still due from today keeps its own day unless the new day
  // replaces it in the same month.
  const latest = recorded.sort().pop() || null;
  const afterRecords = latest ? Forecast.addDays(latest, 1) : null;
  const from = afterRecords && afterRecords > asOf ? afterRecords : asOf;
  const firstDue = card ? row.firstDue : (row.cashFirstDue || row.firstDue);
  const newRow = { frequency: 'monthly', day: timing.day, ...(firstDue ? { firstDue } : {}) };
  if (timing.day !== oldDay) {
    const oldRow = { frequency: 'monthly', day: oldDay, ...(firstDue ? { firstDue } : {}) };
    const last = Forecast.occurrences(oldRow, Forecast.addDays(from, -62), Forecast.addDays(from, -1)).pop();
    const next = Forecast.occurrences(newRow, from, Forecast.addDays(from, 62))[0];
    const oldNext = Forecast.occurrences(oldRow, from, Forecast.addDays(from, 62))[0];
    const monthOf = d => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
    // No occurrence still due may be lost: the first new one replaces the
    // first earlier-day one due from the cutover, in that same month.
    if (oldNext && (!next || monthOf(next) !== monthOf(oldNext))) return refuse('cutover-unsafe');
    if (last && next) {
      // One occurrence per statement cycle: the first new occurrence falls in
      // the calendar month right after the last earlier-day one, and between
      // half a month and a month and a half after it.
      const gap = calendarDaysBetween(last, next);
      if (monthOf(next) !== monthOf(last) + 1 || !(gap >= MONTH_DAYS / 2 && gap <= MONTH_DAYS * 1.5)) return refuse('cutover-unsafe');
    }
  }
  const expected = item.expectedDates.filter(d => !from || d >= from).sort();
  if (expected.length) {
    const dates = Forecast.occurrences({ frequency: 'monthly', day: timing.day }, expected[0], expected[expected.length - 1]);
    if (!expected.every(d => dates.includes(d))) return refuse('expected-dates-mismatch');
  }
  const before = timing.day !== oldDay ? { from, frequency: 'monthly', day: oldDay } : null;
  return { obligationId: row.id, recurringId: item.recurringId, kind: card ? 'card' : 'heloc',
    fields: card ? { day: timing.day, ...(before ? { timingBefore: before } : {}) }
      : { cashDay: timing.day, ...(before ? { cashTimingBefore: before } : {}) },
    source: 'lunchmoney-recurring' };
}
// The obligation fields a schedule may set; the owner-policy guard allows
// exactly these to differ, on a scheduled obligation only.
// Per kind (#1293 note): a card may change only its day and timingBefore, the
// HELOC only its cash day and cashTimingBefore.
const RECURRING_OBLIGATION_FIELDS = { card: ['day', 'timingBefore'], heloc: ['cashDay', 'cashTimingBefore'] };
function applyRecurringObligationSchedule(row, schedule) {
  const out = { ...row };
  for (const field of RECURRING_OBLIGATION_FIELDS[schedule.kind] || []) {
    if (Object.hasOwn(schedule.fields, field)) out[field] = schedule.fields[field];
  }
  return out;
}

return {
  RECURRING_AMOUNT_EXCLUDED_BILL_IDS,
  RECURRING_CUTOVER_FIELDS,
  RECURRING_DROP_REASONS,
  RECURRING_ITEM_KEYS,
  RECURRING_OBLIGATION_FIELDS,
  RECURRING_REFUSAL_CODES,
  RECURRING_REFUSAL_KEYS,
  RECURRING_TIMING_FIELDS,
  RECURRING_UNNAMED_ROLES,
  applyRecurringAmount,
  applyRecurringObligationSchedule,
  applyRecurringSchedule,
  billPaymentHistory,
  historyProjections,
  derivedAmountFixedBills,
  linkedBillMisfitIds,
  nearDueBillCandidateIds,
  pendingBillCopyIds,
  pendingCardPaidBillLocalIds,
  pendingOnlyBillActuals,
  realIsoDay,
  recurringBillScheduleReview,
  recurringBillSchedules,
  recurringItemAmounts,
  recurringItemTiming,
  recurringRefusalPlanId,
  recurringUnnamedEntryLooksSanitized,
  sanitizedRecurringEvidence,
};
};
