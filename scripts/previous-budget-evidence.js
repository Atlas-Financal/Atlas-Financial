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

function readOf(data, activity, payload) {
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
  return { start: period.start, end: period.end, budget, balances, byRef, transactions, whole: period.whole,
    older: (period.older || []).filter(row => window.startDate <= row.start),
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

// The finished period purchase by purchase, as the server has seen it since the period ended, for the page to compare with its record. Each
// counts as it stands today: late, changed or in another category, and a pending one from its hold on, once with its posting (OD-029,
// OD-089). A posted one that is only missing stays for good: another purchase that looks the same is another purchase. Money back does
// not outlive its row: kept beside its copy under a new id it would count twice, too high. A missing hold gives way to its posted copy
// under a new id, or when three days brought no posting.
// So does one the close had counted that is no spending any more: a payment or a bill piece named since changes nothing (amendment 3.3).
// What each card bought follows the same purchases: its posted rows, its holds, and the ones that are only missing.
// A row without a bank record of its own stays in its category's figure and is not followed.
const HOLD_WAIT_MS = 3 * 24 * 60 * 60 * 1000;
function wholeRead(previous, next) {
  const byId = indexBy(next.transactions, tx => tx.id), prior = previous?.ledger, ledger = new Map(), sums = new Map(), fresh = new Set();
  const labels = new Map((previous?.read.rows || []).concat((next.whole?.rows || []).map(row => [row.id, 0, row.label])).map(([id, , label]) => [id, label]));
  for (const { id, spent, entries } of next.whole?.rows || []) {
    let rest = Math.round(spent * 100);
    for (const { id: local, amount } of entries) {
      const tx = byId.get(local), ref = tx?.coverageRef;
      if (!ref || ledger.has(ref)) continue;
      // An e-transfer filed as a transfer has a bank text only while it is pending: its posted copy is told without it.
      const key = purchaseKey(tx.atlasAccountId, tx.date, tx.eTransferDescriptor === true ? null : tx.originalMerchant, tx.amount), cents = Math.round(amount * 100), hold = tx.savingsPostingEvidence === 'pending';
      rest -= cents;
      ledger.set(ref, { id, account: tx.atlasAccountId, cents, hold, atStart: prior ? prior.get(ref)?.atStart === true : true, ...(hold ? { key } : {}) });
      if (!hold && !prior?.has(ref)) fresh.add(key);
    }
    sums.set(id, rest);
  }
  if (!sums.size) return previous;
  for (const [ref, row] of prior || []) {
    if (ledger.has(ref) || (next.byRef.has(ref) ? !row.atStart : row.cents < 0 || row.hold && fresh.delete(row.key))) continue;
    const gone = row.gone ?? next.checkedAt;
    if (!row.hold) ledger.set(ref, row);
    else if (Date.parse(next.checkedAt) - Date.parse(gone) < HOLD_WAIT_MS) ledger.set(ref, { ...row, gone });
  }
  const cards = new Map(next.whole.credit.rows.map(([id, , , bought]) => [id, bought])), own = new Map();
  for (const [ref, row] of ledger) {
    sums.set(row.id, (sums.get(row.id) || 0) + row.cents);
    own.set(row.account, (own.get(row.account) || 0) + row.cents); // also one whose category the ledger does not say
    if ((row.hold || !next.byRef.has(ref)) && cards.has(row.account)) cards.set(row.account, cards.get(row.account) + row.cents);
  }
  return { ledger, read: { base: previous?.read.base ?? next.checkedAt, at: next.checkedAt, asOf: next.asOf, unnamed: Math.max(previous?.read.unnamed || 0, next.whole.unnamed), rows: [...sums].map(([id, cents]) => [id, cents, labels.get(id) || id]),
    credit: { paid: next.whole.credit.paid, rows: next.whole.credit.rows.map(([id, paid, total, , early]) => [id, paid, Math.max(total, cards.get(id) / 100, (own.get(id) || 0) / 100), early]) } } };
}

// A saved period keeps the number it was saved with: only a new or changed row of it may correct it, never a new version of the app (#2718).
// The first read after a start (`kept`: the picture before it) may be a new version's. What today's rules make of the rows that picture had is
// no change: each row they count differently stays as it was (`held`) until it changes itself. After that every change counts whole: `beside`
// is what the period's Surplus moved by, over and above its Budget (a purchase returned, and its card payment now beyond what the card needs).
const FACTS = ['date', 'amount', 'currency', 'atlasAccountId', 'savingsPostingEvidence', 'categoryLabel', 'isIncome', 'excludeFromTotals', 'excludeFromBudget'];
const factsOf = (transactions, { start, end }) => new Map((transactions || []).filter(tx => tx.coverageRef && tx.date >= start && tx.date <= end)
  .map(tx => [tx.coverageRef, JSON.stringify(FACTS.map(key => tx[key] ?? null))]));
const sumOf = rows => rows.reduce((sum, row) => sum + row[1], 0);
// Every row's part of a category, and what a category has without a row of its own.
function partsOf({ ledger, read }) {
  const parts = new Map([...ledger].map(([ref, { id, cents }]) => [ref, { id, cents }])), rest = new Map(read.bare || read.rows);
  for (const { id, cents } of parts.values()) rest.set(id, (rest.get(id) || 0) - cents);
  for (const [id, cents] of rest) if (cents) parts.set('rest:' + id, { id, cents });
  for (const [id, , total, early] of read.credit.rows) parts.set('card:' + id, { card: [total, early] });
  return parts;
}
function wholeOf(previous, next, kept) {
  const now = wholeRead(previous, next);
  if (!now || now === previous) return now;
  const raw = whole => whole.rows.reduce((sum, row) => sum + Math.round(row.spent * 100), 0), { rows } = now.read;
  const read = { ...now.read, total: next.whole.total ?? null, raw: raw(next.whole), first: previous ? previous.read.first : rows.map(([id, cents]) => [id, cents]),
    ...(previous?.read.beside ? { beside: previous.read.beside } : {}) };
  if (!previous) return { ...now, read };
  let held = new Map(previous.read.held), before = previous.read, bare = before.bare || before.rows;
  // A picture newer than its own list (the bank had not synced) cannot tell a changed row from a changed rule: then every change is a row's.
  if (kept && kept.data.liveOverlay?.fetchedAt === previous.read.at) {
    const was = factsOf(kept.data.liveOverlay.currentPeriodActuals?.transactions, next), is = next.facts || factsOf(next.transactions, next);
    const still = was.size > 0 && isDeepStrictEqual(was, is) && ![...previous.ledger.values()].some(row => row.hold);
    // With a changed row, or a hold that can post, today's rules are asked about the picture's own rows, as fresh from the bank as this read's.
    const { closedPeriods, ...liveOverlay } = kept.data.liveOverlay, data = { ...kept.data, liveOverlay };
    let then = null;
    try { then = still ? next : readOf(data, require('../public/forecast').cardActivityForDisplay(data), { fetchedAt: previous.read.at }); } catch (_) { /* As before. */ }
    const ruled = then?.whole && then.start === next.start ? wholeRead(previous, { ...then, checkedAt: previous.read.at }) : null;
    if (ruled && ruled !== previous) {
      const old = partsOf(previous), by = partsOf(ruled);
      for (const [key, row] of held) if (!key.startsWith('card:')) row.keep ? old.set(key, row.keep) : old.delete(key);
      held = new Map([...new Set([...old.keys(), ...by.keys()])].filter(key => !isDeepStrictEqual(old.get(key), by.get(key)))
        .map(key => [key, { keep: old.get(key), by: by.get(key) }]));
      bare = ruled.read.rows;
      before = { ...before, total: then.whole.total ?? null, raw: raw(then.whole) };
    }
  }
  const parts = partsOf(now), shown = new Map(rows.map(([id, cents]) => [id, cents]));
  held = new Map([...held].filter(([key, row]) => isDeepStrictEqual(parts.get(key), row.by)));
  for (const { keep, by } of held.values()) for (const [part, sign] of [[keep, 1], [by, -1]])
    if (part?.id) shown.set(part.id, (shown.get(part.id) || 0) + sign * part.cents);
  if (held.size) {
    const labels = new Map(previous.read.rows.concat(rows).map(([id, , label]) => [id, label]));
    Object.assign(read, { bare: rows, held: [...held], rows: [...shown].map(([id, cents]) => [id, cents, labels.get(id) || id]),
      credit: { ...read.credit, rows: read.credit.rows.map(([id, paid, ...own]) => [id, paid, ...(held.get('card:' + id)?.keep?.card || own)]) } });
  }
  const moved = sumOf(read.rows) - sumOf(previous.read.rows), ruledMove = sumOf(rows) - sumOf(bare);
  const known = [read.total, before.total, before.raw].every(Number.isSafeInteger) && ruledMove === read.raw - before.raw;
  if ((moved || ruledMove) && known) read.beside = (read.beside || 0) + read.total - before.total + moved;
  return { ...now, read };
}

// The purchases of the same period in the clear picture before this read (`kept`): after a restart their list goes on.
function followed(kept, { start, end }) {
  const read = kept?.data.liveOverlay?.closedPeriods?.reads?.find(row => row.start === start && row.end === end)?.list.at(-1);
  return Array.isArray(read?.ledger) ? { ledger: new Map(read.ledger), read } : null;
}

// What wholeRead takes from a bank read, and no more. A server that began without the saved picture holds it until it meets that one.
function wholeInputs({ start, end, whole, transactions, byRef, checkedAt, asOf }) {
  const used = new Set((whole?.rows || []).flatMap(row => row.entries.map(entry => entry.id)));
  return { start, end, facts: factsOf(transactions, { start, end }), whole, checkedAt, asOf, byRef: new Set(byRef.keys()), transactions: transactions.filter(tx => used.has(tx.id))
    .map(({ id, coverageRef, atlasAccountId, date, originalMerchant, amount, savingsPostingEvidence }) =>
      ({ id, coverageRef, atlasAccountId, date, originalMerchant, amount, savingsPostingEvidence })) };
}

// The same last read, had the saved picture (`saved`) been there at the start: its purchases go on. Null when there is nothing to follow.
function follow(budget, saved) {
  if (!budget.latest || saved?.householdAccountId !== budget.householdAccountId || !isDeepStrictEqual(saved.context, budget.context)) return null;
  const theirs = followed(saved, budget);
  return theirs && theirs.read.base !== budget.whole?.read.base ? wholeOf(theirs, budget.latest, saved) : null;
}

function advance(previous, display, activity, payload, kept) {
  const { data, checkedAt, householdAccountId, context } = display;
  if (!householdAccountId || display.credentialSource !== 'env' || display.lastBudgetAccountId !== householdAccountId
      || data.liveOverlay?.fetchedAt !== checkedAt || checkedAt !== payload.fetchedAt) return null;
  const same = previous?.householdAccountId === householdAccountId && isDeepStrictEqual(previous.context, context);
  const next = readOf(data, activity, payload);
  if (!next) return same ? previous : null;
  if (!same || previous.start !== next.start || previous.end !== next.end) {
    const { start, end, budget, balances, asOf } = next, known = followed(kept, next);
    return { context, householdAccountId, start, end, checkedAt,
      base: { start, end, budget, balances, asOf, checkedAt, transfer: next.transfer, proof: pendingProof(budget, payload, start) },
      seen: new Set(next.byRef.keys()), purchases: purchaseKeys(next), verified: new Map(), whole: wholeOf(known, next, kept), latest: known ? null : wholeInputs(next),
      older: next.older.map(row => ({ start: row.start, end: row.end, read: wholeOf(null, { ...next, whole: row.whole }).read })) };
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
  return { ...previous, seen, purchases: purchaseKeys(next, previous.purchases, lateHolds), verified, review, checkedAt,
    whole: wholeOf(previous.whole, next), latest: previous.latest ? wholeInputs(next) : null };
}

module.exports = { advance, follow };
