'use strict';

// One in-process comparison, scoped by the observation slot. The archive
// contains totals, not identities. Never try to infer membership from a
// difference between totals. Only anonymous category figures leave here.
const { isDeepStrictEqual } = require('node:util');

function indexBy(items, key) {
  const out = new Map();
  for (const item of items) {
    const id = key(item);
    if (id) out.set(id, out.has(id) ? null : item);
  }
  return out;
}

// These references live only in this household's observation slot. Compare
// the two sides of each Forecast-qualified pair before returning totals.
function transferEvidence(transfer, byId, byRef) {
  if (!transfer?.pairs?.length) return null;
  const entries = new Map(), used = new Set();
  let cents = 0;
  for (const [out, into, amount] of transfer.pairs) {
    const debit = byId.get(out), credit = byId.get(into);
    if (!(amount > 0) || debit?.amount !== amount || credit?.amount !== -amount) return null;
    for (const row of [debit, credit]) {
      if (row.date !== transfer.date || row.savingsPostingEvidence !== 'posted' || row.currency !== 'cad'
          || !row.coverageRef || byRef.get(row.coverageRef) !== row || used.has(row.coverageRef)) return null;
      used.add(row.coverageRef);
    }
    entries.set(debit.coverageRef, { credit: credit.coverageRef, amount });
    cents += Math.round(amount * 100);
  }
  return Number.isSafeInteger(cents) && cents / 100 === transfer.total
    ? { entries, date: transfer.date, total: transfer.total } : null;
}

function read(data, activity, payload) {
  const period = activity?.previousBudget, packet = data.liveOverlay?.currentPeriodActuals;
  const window = packet?.transactionWindow;
  if (!period || window?.complete !== true || window.truncated || window.hasMore
      || !(window.startDate <= period.start && window.endDate >= packet.observationAsOf) || packet.transactionCoverage !== 'complete'
      || packet.pendingCoverage !== 'complete' || data.liveOverlay.scopedCardRefresh || data.liveOverlay.retainedRefresh) return null;
  const transactions = packet.transactions;
  const byId = indexBy(transactions, item => item.id);
  const byRef = indexBy(transactions, item => item.coverageRef);
  const budget = new Map();
  const refs = new Set();
  for (const item of period.budget) {
    if (!item.id || budget.has(item.id)) return null;
    const entries = new Map();
    for (const row of item.entries) {
      const tx = byId.get(row.id);
      if (!tx || byRef.get(tx.coverageRef) !== tx || refs.has(tx.coverageRef) || tx.amount !== row.amount
          || tx.date !== row.date || tx.date < period.start || tx.date > period.end || tx.currency !== 'cad'
          || !tx.atlasAccountId || !['posted', 'pending'].includes(tx.savingsPostingEvidence)) break;
      refs.add(tx.coverageRef);
      entries.set(tx.coverageRef, { account: tx.atlasAccountId, role: tx.accountRole,
        amount: row.amount, date: tx.date, pending: tx.savingsPostingEvidence === 'pending',
        merchant: tx.originalDescriptionKnown && tx.originalMerchant, category: tx.categoryLabel });
    }
    if (entries.size === item.entries.length) budget.set(item.id, { planned: item.planned, spent: item.spent, entries });
  }
  const balances = new Map((activity.balances || []).map(row => [row.id, row.balance]));
  return { start: period.start, end: period.end, budget, balances, byRef, transactions,
    transfer: transferEvidence(period.transfer, byId, byRef),
    asOf: packet.observationAsOf, checkedAt: payload.fetchedAt };
}

// For a pending card purchase keep only a comparison of the other
// bank rows, not account numbers or provider IDs. Two opposing entries
// would be invisible in the balance difference alone.
function otherCardRows(rows, account, ref, start) {
  const Observer = require('./provider-observe');
  const checks = rows.filter(row => row.providerAccountId === account && row.date >= start
    && Observer.cardCoverageReference(row) !== ref).map(row => JSON.stringify([
      Observer.cardCoverageReference(row), row.date, row.amount, row.currency, row.savingsPostingEvidence,
    ])).sort();
  return require('node:crypto').hash('sha256', JSON.stringify(checks));
}

function pendingProof(budget, payload, start) {
  const pending = new Set();
  for (const row of budget.values()) for (const [ref, entry] of row.entries) {
    if (entry.pending && entry.role === 'revolving-credit') pending.add(ref);
  }
  const proof = new Map();
  if (pending.size) {
    const Observer = require('./provider-observe');
    const rows = Observer.normalizeLunchMoneyPayload(payload).transactions;
    const originals = indexBy(rows, Observer.cardCoverageReference);
    for (const ref of pending) {
      const tx = originals.get(ref);
      if (tx?.savingsPostingEvidence === 'pending' && tx.plaidTransactionId && !tx.plaidPendingTransactionId
          && !rows.some(row => row !== tx && row.providerAccountId === tx.providerAccountId
            && row.date >= start && (row.originalName === tx.originalName || row.pending))) {
        proof.set(ref, otherCardRows(rows, tx.providerAccountId, ref, start));
      }
    }
  }
  return proof;
}

// A changed price requires the actual bank link, matching account and
// merchant, and an independent balance movement for that single charge.
function replaced(old, ref, base, next, payload) {
  const post = next.byRef.get(ref);
  if (!old.pending || old.role !== 'revolving-credit' || !(old.amount > 0) || !old.merchant || !old.category
      || !post || post.date <= base.end || post.date > next.asOf || post.savingsPostingEvidence !== 'posted'
      || post.currency !== 'cad' || !(post.amount > 0) || post.accountRole !== old.role || post.atlasAccountId !== old.account
      || !post.originalDescriptionKnown || post.originalMerchant !== old.merchant || post.categoryLabel !== old.category) return false;
  const before = base.balances.get(old.account), after = next.balances.get(old.account);
  if (before?.asOf !== base.asOf || after?.asOf !== next.asOf || before.asOf >= after.asOf
      || !Number.isFinite(before.amount) || !Number.isFinite(after.amount)
      || Math.round(after.amount * 100) - Math.round(before.amount * 100) !== Math.round(post.amount * 100)) return false;
  if (next.transactions.some(tx => tx !== post && tx.atlasAccountId === old.account
      && (tx.date > before.asOf || (tx.originalMerchant === old.merchant && tx.date >= base.start)))) return false;
  if (!base.proof.has(ref)) return false;
  const Observer = require('./provider-observe');
  const bank = Observer.normalizeLunchMoneyPayload(payload).transactions;
  const matches = bank.filter(tx => Observer.cardCoverageReference(tx) === ref);
  const postings = matches.filter(tx => tx.savingsPostingEvidence === 'posted');
  const final = postings[0];
  return postings.length === 1 && matches.length <= 2 && !!final.plaidPendingTransactionId
    && !!final.plaidTransactionId && final.plaidTransactionId !== final.plaidPendingTransactionId
    && otherCardRows(bank, final.providerAccountId, ref, base.start) === base.proof.get(ref)
    && matches.every(tx => tx === final || (tx.savingsPostingEvidence === 'pending'
      && tx.plaidTransactionId === final.plaidPendingTransactionId && tx.date === old.date));
}

// A household purchase paid from a chequing account or a card. Card feeds often show one a few days late.
const PURCHASE_ROLES = new Set(['household-cash', 'revolving-credit']);

// A different reference can accompany a category edit. A matching
// signature is only a reason to withhold a claim, never to attribute it.
function purchaseKeys(observation, prior, lateHolds = new Set()) {
  const keys = new Set(prior);
  for (const row of observation.transactions) {
    if (lateHolds.has(row.coverageRef)) continue;
    if (row.date >= observation.start && row.date <= observation.end && PURCHASE_ROLES.has(row.accountRole)) {
      keys.add(purchaseKey(row.atlasAccountId, row.date, row.originalMerchant, row.amount));
    }
  }
  return keys;
}

function purchaseKey(account, date, merchant, amount) {
  return require('node:crypto').hash('sha256', JSON.stringify([account, date, merchant, amount]));
}

function advance(previous, display, activity, payload) {
  const { data, checkedAt, householdAccountId, context } = display;
  if (!householdAccountId || display.credentialSource !== 'env' || display.lastBudgetAccountId !== householdAccountId
      || data.liveOverlay?.fetchedAt !== checkedAt || checkedAt !== payload.fetchedAt) return null;
  const same = previous?.householdAccountId === householdAccountId && isDeepStrictEqual(previous.context, context);
  const next = read(data, activity, payload);
  if (!next) return same ? previous : null;
  if (!same || previous.start !== next.start || previous.end !== next.end) {
    const { start, end, budget, balances, asOf } = next;
    return { context, householdAccountId, start, end, checkedAt,
      base: { start, end, budget, balances, asOf, checkedAt, transfer: next.transfer, proof: pendingProof(budget, payload, start) },
      seen: new Set(next.byRef.keys()), purchases: purchaseKeys(next), verified: new Map() };
  }
  if (!(Date.parse(checkedAt) > Date.parse(previous.checkedAt))) return previous;
  const { base } = previous;
  const verified = new Map(previous.verified);
  for (const [id, initial] of base.budget) {
    const current = next.budget.get(id);
    if (!current || current.planned !== initial.planned) {
      verified.delete(id);
      continue;
    }
    const prior = verified.get(id)?.reading || initial;
    const replacements = new Map(verified.get(id)?.replacements || []);
    // An independently proved posting can age out of a read. A changed
    // posting, duplicate claim or returning hold is different evidence.
    if ([...replacements].some(([ref, previousPost]) => {
      if (!next.byRef.has(ref)) return false;
      const post = next.byRef.get(ref);
      return !post || post.savingsPostingEvidence !== 'posted' || post.amount !== previousPost.amount
        || post.date !== previousPost.date || post.originalMerchant !== previousPost.merchant
        || post.atlasAccountId !== previousPost.account || post.categoryLabel !== previousPost.category;
    })) {
      verified.delete(id);
      continue;
    }
    // Losing a row alone says nothing. A changed or reassigned row is
    // a contradiction, so do not keep a correction that used it.
    if (verified.has(id) && [...prior.entries].some(([ref, old]) =>
      next.byRef.has(ref) && !isDeepStrictEqual(old, current.entries.get(ref)))) {
      verified.delete(id);
      continue;
    }
    const added = [], released = [];
    let unresolved = false;
    for (const [ref, old] of prior.entries) {
      const entry = current.entries.get(ref);
      if (entry && isDeepStrictEqual(old, entry)) continue;
      if (!entry && replaced(old, ref, base, next, payload)) {
        const post = next.byRef.get(ref);
        replacements.set(ref, { ...old, date: post.date, amount: post.amount });
        released.push(old.amount);
      } else { unresolved = true; break; }
    }
    if (unresolved) continue;
    for (const [ref, entry] of current.entries) {
      if (prior.entries.has(ref)) continue;
      // A category edit or a new provider ID for an old purchase
      // is not evidence of a new debit.
      if (previous.seen.has(ref) || entry.pending || !(entry.amount > 0)
          || !PURCHASE_ROLES.has(entry.role) || !entry.merchant
          || previous.purchases.has(purchaseKey(entry.account, entry.date, entry.merchant, entry.amount))
          || [...next.byRef].some(([key, row]) => key !== ref && row?.date === entry.date
            && row.atlasAccountId === entry.account && row.originalMerchant === entry.merchant
            && row.amount === entry.amount)) { unresolved = true; break; }
      added.push(entry.amount);
    }
    if (unresolved || (!added.length && !released.length)) continue;
    const cents = values => values.reduce((sum, value) => sum + Math.round(value * 100), 0);
    if (cents([current.spent, ...released]) !== cents([prior.spent, ...added])) continue;
    verified.set(id, { reading: current, replacements, change: { id, original: initial.spent, planned: initial.planned,
      spent: current.spent, asOf: next.asOf } });
  }
  const rows = [...verified.values()].map(row => row.change);
  const old = base.transfer, now = next.transfer;
  const addedPair = old && now && old.date === now.date && now.total > old.total
    && now.entries.size > old.entries.size
    && [...old.entries].every(([ref, pair]) => isDeepStrictEqual(now.entries.get(ref), pair));
  const review = rows.length || addedPair ? { start: base.start, end: base.end, originalReadAt: base.checkedAt, rows,
    ...(addedPair ? { transfer: { date: now.date, original: old.total, total: now.total } } : {}) } : null;
  // A purchase first shown after the close as a hold has not been counted anywhere. Do not remember it as an old one, or
  // its own posting would be refused as a copy.
  const lateHolds = new Set([...next.byRef].filter(([ref, row]) => !previous.seen.has(ref) && row
    && row.savingsPostingEvidence === 'pending' && row.date >= next.start && row.date <= next.end
    && PURCHASE_ROLES.has(row.accountRole)).map(([ref]) => ref));
  const seen = new Set(previous.seen);
  for (const ref of next.byRef.keys()) if (!lateHolds.has(ref)) seen.add(ref);
  return { ...previous, seen, purchases: purchaseKeys(next, previous.purchases, lateHolds), verified, review, checkedAt };
}

module.exports = { advance };
