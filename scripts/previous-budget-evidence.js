'use strict';

// One in-process comparison, scoped by the observation slot. The archive
// contains totals, not identities. Never try to infer membership from a
// difference between totals. Only anonymous category figures leave here.
const { isDeepStrictEqual } = require('node:util');
const SplitPurchase = require('./split-purchase');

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

// A pending authorisation may be the same money as a subsequently posted,
// provider-matched bill. This is not a posted purchase reclassified after a
// close: the old hold was never a second purchase. Require the native link,
// the one exact paid occurrence and the same account and amount. The bill's
// own dated reserve/cost remains in Forecast's ordinary bill calculation.
function settledBillPosts(packet, payload, byId, byRef, period) {
  const entries = packet.representedActuals || [], candidates = [];
  const idsOf = row => row?.transactionIds || [row?.transactionId];
  for (const entry of entries) {
    const ids = idsOf(entry);
    if (entry?.pending === true || entry?.paidTie !== true || entry.occurrenceLink !== 'provider-matched'
        || !entry.date || entry.date > period.end || ids.length !== 1 || !ids[0]
        || entries.filter(row => idsOf(row).includes(ids[0])).length !== 1
        || entries.filter(row => row?.id === entry.id && row.date === entry.date).length !== 1) continue;
    const tx = byId.get(ids[0]);
    const cents = Math.round(Number(tx?.amount) * 100);
    if (!tx || !tx.coverageRef || byRef.get(tx.coverageRef) !== tx || tx.pending !== false
        || tx.savingsPostingEvidence !== 'posted' || tx.representedBill !== true || tx.currency !== 'cad'
        || !['household-cash', 'revolving-credit'].includes(tx.accountRole) || !tx.atlasAccountId
        || tx.pendingPostedAmbiguous || tx.coverageCurrencyConflict || tx.currencySettlementUnconfirmed
        || tx.date !== entry.postedOn || tx.date < entry.date || !Number.isSafeInteger(cents) || cents <= 0
        || !Number.isFinite(entry.actual) || Math.round(entry.actual * 100) !== cents) continue;
    candidates.push({ tx, cents });
  }
  if (!candidates.length) return new Map();
  const Observer = require('./provider-observe');
  const originals = Observer.normalizeLunchMoneyPayload(payload).transactions;
  const out = new Map();
  for (const { tx, cents } of candidates) {
    const matches = originals.filter(row => Observer.cardCoverageReference(row) === tx.coverageRef);
    const posted = matches.filter(row => row.savingsPostingEvidence === 'posted'), final = posted[0];
    if (posted.length !== 1 || !final.plaidPendingTransactionId || !final.plaidTransactionId
        || final.plaidPendingTransactionId === final.plaidTransactionId || final.date !== tx.date
        || final.currency !== 'cad' || Math.round(Number(final.amount) * 100) !== cents
        || matches.length > 2 || !matches.every(row => row === final || (row.savingsPostingEvidence === 'pending'
          && row.plaidTransactionId === final.plaidPendingTransactionId))) continue;
    out.set(tx.coverageRef, { account: tx.atlasAccountId, cents });
  }
  return out;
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
  return { start: period.start, end: period.end, budget, balances, byRef, transactions, whole: period.whole,
    billPosts: settledBillPosts(packet, payload, byId, byRef, period),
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
// Only the page knows the close: `stopped` lists each such row with the first read that did not count it and, unless the first read of all had
// it, the last one before it came; then the last that counted it, the first where one came later, and its reference. Those of the first read stay in the sums, later ones are out of them (finishedReads).
// What each card bought follows the same purchases: its posted rows, its holds, and the ones that are only missing.
// A row without a bank record of its own stays in its category's figure and is not followed.
// A purchase that was split goes on as its parts, and parts as the purchase when the split is undone (`there`: split-purchase.js replaced):
// the same money, counted by the close or not as the purchase was.
function regrouped(prior, there) {
  const gone = prior && there ? [...there].filter(([ref]) => prior.has(ref)) : [];
  if (!gone.length) return prior;
  const out = new Map(prior);
  for (const [ref, place] of gone) {
    const { gone: since, ...row } = prior.get(ref);
    out.delete(ref);
    for (const [other, , cents] of place) {
      if (prior.has(other)) continue;
      // Put together again, it had stopped being spending only where every part had, and with the last of them (finishedReads).
      const { stopped, ...part } = row, twin = out.get(other), since = !twin ? stopped : twin.stopped && stopped && (twin.stopped > stopped ? twin.stopped : stopped);
      out.set(other, { ...part, cents, ...(since ? { stopped: since } : {}) });
    }
  }
  return out;
}
const HOLD_WAIT_MS = 3 * 24 * 60 * 60 * 1000;
function cardCreditRefs({ transactions, start, end }) {
  return transactions.filter(tx => tx.date >= start && tx.date <= end && tx.accountRole === 'revolving-credit' && tx.amount < 0 && tx.coverageRef).map(tx => tx.coverageRef);
}
function wholeRead(previous, next, there) {
  const byId = indexBy(next.transactions, tx => tx.id), prior = regrouped(previous?.ledger, there), ledger = new Map(), sums = new Map(), fresh = new Set();
  const seenCardCredits = [...new Set([...(previous?.read.seenCardCredits || []), ...(next.cardCreditRefs || cardCreditRefs(next))])];
  const previouslyListed = Array.isArray(previous?.read.seenCardCredits) ? new Set(previous.read.seenCardCredits) : null;
  const returnProofs = new Map((next.whole?.cardReturnProofs || []).map(row => [row[0], row.slice(1)]));
  const categoryCardReturns = new Map(next.whole?.cardCategoryReturns || []);
  const labels = new Map((previous?.read.rows || []).concat((next.whole?.rows || []).map(row => [row.id, 0, row.label])).map(([id, , label]) => [id, label]));
  // What this read itself counts of a bill's payment beyond its period (forecast-recommend.js withLateBillRest).
  const beyond = (next.whole?.rows || []).flatMap(row => row.entries).reduce((sum, { id, amount }) => sum + (String(id).endsWith(':beyond') ? Math.round(amount * 100) : 0), 0);
  for (const { id, spent, entries } of next.whole?.rows || []) {
    let rest = Math.round(spent * 100);
    for (const { id: local, amount } of entries) {
      const tx = byId.get(local), ref = tx?.coverageRef;
      if (!ref || ledger.has(ref)) continue;
      // An e-transfer filed as a transfer has a bank text only while it is pending: its posted copy is told without it.
      const key = purchaseKey(tx.atlasAccountId, tx.date, tx.eTransferDescriptor === true ? null : tx.originalMerchant, tx.amount), cents = Math.round(amount * 100), hold = tx.savingsPostingEvidence === 'pending';
      rest -= cents;
      const was = prior?.get(ref), atStart = prior ? was?.atStart === true : true;
      const [originalRef, proofAccount, proofCents] = returnProofs.get(String(local)) || [], original = prior?.get(originalRef);
      const sameOriginal = original?.atStart === true && !original.stopped && !original.hold && original.id === id
        && original.account === proofAccount && proofAccount === tx.atlasAccountId && original.cents >= proofCents && proofCents === -cents;
      const postedCardCredit = cents < 0 && !hold && tx.accountRole === 'revolving-credit' && tx.currency === 'cad' && tx.savingsPostingEvidence === 'posted';
      const cardReturn = postedCardCredit && sameOriginal && (was?.cardReturn || !was && previouslyListed && !previouslyListed.has(ref));
      // Once held for lack of purchase evidence, a later edit alone is not a release.
      // Only the existing proved-return path can change that answer.
      const categoryCardReturn = postedCardCredit && !cardReturn && (was?.categoryCardReturn || categoryCardReturns.get(String(local)) === -cents);
      ledger.set(ref, { id, account: tx.atlasAccountId, cents, hold, atStart, ...(cardReturn ? { cardReturn: true } : {}), ...(categoryCardReturn ? { categoryCardReturn: true } : {}), ...(atStart ? {} : was ? { after: was.after ?? previous.read.base, ...(was.came ? { came: was.came } : {}) } : { after: previous.read.at, came: next.checkedAt }), ...(hold ? { key } : {}) });
      if (!hold && !prior?.has(ref)) fresh.add(key);
    }
    sums.set(id, rest);
  }
  if (!sums.size) return previous;
  for (const [ref, row] of prior || []) {
    const bill = next.billPosts?.get(ref);
    if (ledger.has(ref) || (row.hold && bill?.account === row.account && bill.cents === row.cents)
        || !next.byRef.has(ref) && (row.cents < 0 || row.hold && fresh.delete(row.key))) continue;
    const gone = row.gone ?? next.checkedAt, kept = !next.byRef.has(ref) || row.stopped ? row
      : { ...row, stopped: next.checkedAt, last: previous.read.at, ...(row.atStart ? {} : { after: row.after ?? previous.read.base }) };
    if (!row.hold) ledger.set(ref, kept);
    else if (Date.parse(next.checkedAt) - Date.parse(gone) < HOLD_WAIT_MS) ledger.set(ref, { ...kept, gone });
  }
  const cards = new Map(next.whole.credit.rows.map(([id, , , bought]) => [id, bought])), own = new Map();
  for (const [ref, row] of ledger) {
    if (row.stopped && !row.atStart) continue;
    sums.set(row.id, (sums.get(row.id) || 0) + row.cents);
    own.set(row.account, (own.get(row.account) || 0) + row.cents); // also one whose category the ledger does not say
    if ((row.hold || !next.byRef.has(ref)) && cards.has(row.account)) cards.set(row.account, cards.get(row.account) + row.cents);
  }
  // Money beside the Budget (forecast-page-publication.js keepBesideBudget) that a read no longer has stays, except where a later purchase explains it: the payment repaid that one.
  const spent = rows => rows.reduce((total, [, cents]) => total + cents, 0), was = previous?.read, now = next.whole.beside;
  const beside = Number.isSafeInteger(was?.beside) ? Math.max(now ?? was.beside, was.beside - Math.max(0, spent([...sums]) - spent(was.rows))) : now;
  // The existing whole read has already accepted these negative Budget rows; retain only their anonymous signed amounts and first-listing bounds, even when an older period loses its row ledger.
  const lateCardReturns = [...ledger.values()].filter(row => row.cardReturn && row.cents < 0 && !row.atStart && !row.stopped && row.after && row.came).map(row => [row.id, row.account, -row.cents, row.after, row.came]);
  const lateCategoryCardReturns = [...ledger.values()].filter(row => row.categoryCardReturn && row.cents < 0 && !row.atStart && !row.stopped && row.after && row.came).map(row => [row.id, -row.cents, row.after, row.came]);
  const baseBeside = previous ? previous.read.baseBeside : now, basePayDown = previous ? previous.read.basePayDown : next.whole.besidePayDown;
  const stopped = [...ledger].filter(([, row]) => row.stopped).map(([ref, row]) => [row.id, row.cents, row.stopped, row.atStart ? null : row.after, row.last || null, row.came || null, ref]);
  // What the reads counted, by category, whenever that changed: [the read before, this read, amounts]. The close can have counted more than the
  // first read after it (forecast-page-publication.js laterSpending). An older version kept only its last amounts: they stand for its reads.
  const amounts = [...sums], seen = !previous ? [] : previous.read.totals || [[previous.read.base, previous.read.at, previous.read.rows.map(([id, cents]) => [id, cents])]];
  const totals = isDeepStrictEqual(seen.at(-1)?.[2], amounts) ? seen : [...seen, [previous?.read.at ?? next.checkedAt, next.checkedAt, amounts]].slice(-40);
  return { ledger, read: { base: previous?.read.base ?? next.checkedAt, totals, at: next.checkedAt, asOf: next.asOf, unnamed: Math.max(previous?.read.unnamed || 0, next.whole.unnamed), ...(Number.isSafeInteger(beside) ? { beside, besideCurrent: now, besideHeld: next.whole.besideHeld, ...(Array.isArray(next.whole.besidePayDown) ? { besidePayDown: next.whole.besidePayDown } : {}), ...(Number.isSafeInteger(baseBeside) && Array.isArray(basePayDown) ? { baseBeside, basePayDown } : {}) } : {}), seenCardCredits, ...(lateCardReturns.length ? { lateCardReturns } : {}), ...(lateCategoryCardReturns.length ? { lateCategoryCardReturns } : {}),
    ...(next.whole.ownMoves > 0 ? { ownMoves: next.whole.ownMoves } : {}), ...(stopped.length ? { stopped } : {}), ...(beyond > 0 ? { beyond } : {}), rows: [...sums].map(([id, cents]) => [id, cents, labels.get(id) || id]),
    credit: { paid: next.whole.credit.paid, rows: next.whole.credit.rows.map(([id, paid, total, , early]) => [id, paid, Math.max(total, cards.get(id) / 100, (own.get(id) || 0) / 100), early]) } } };
}

// The purchases of the same period in the clear picture before this read (`kept`): after a restart their list goes on.
function followed(kept, { start, end }) {
  const read = kept?.data.liveOverlay?.closedPeriods?.reads?.find(row => row.start === start && row.end === end)?.list.at(-1);
  return Array.isArray(read?.ledger) ? { ledger: new Map(read.ledger), read } : null;
}

// What wholeRead takes from a bank read, and no more. A server that began without the saved picture holds it until it meets that one.
function wholeInputs({ whole, transactions, byRef, checkedAt, asOf, start, end, billPosts }) {
  const used = new Set((whole?.rows || []).flatMap(row => row.entries.map(entry => entry.id)));
  return { whole, checkedAt, asOf, start, end, billPosts, cardCreditRefs: cardCreditRefs({transactions,start,end}), byRef: new Set(byRef.keys()), transactions: transactions.filter(tx => used.has(tx.id))
    .map(({ id, coverageRef, atlasAccountId, date, originalMerchant, amount, savingsPostingEvidence, accountRole, currency }) =>
      ({ id, coverageRef, atlasAccountId, date, originalMerchant, amount, savingsPostingEvidence, accountRole, currency })) };
}

// The same last read, had the saved picture (`saved`) been there at the start: its purchases go on. Null when there is nothing to follow.
function follow(budget, saved) {
  if (!budget.latest || saved?.householdAccountId !== budget.householdAccountId || !isDeepStrictEqual(saved.context, budget.context)) return null;
  const theirs = followed(saved, budget);
  return theirs && theirs.read.base !== budget.whole?.read.base
    ? wholeRead(theirs, budget.latest, SplitPurchase.replaced(budget.latest.purchaseSeals, [saved.purchaseSeals].filter(Boolean))) : null;
}

function advance(previous, display, activity, payload, kept) {
  const { data, checkedAt, householdAccountId, context } = display;
  if (!householdAccountId || display.credentialSource !== 'env' || display.lastBudgetAccountId !== householdAccountId
      || data.liveOverlay?.fetchedAt !== checkedAt || checkedAt !== payload.fetchedAt) return null;
  const same = previous?.householdAccountId === householdAccountId && isDeepStrictEqual(previous.context, context);
  const next = read(data, activity, payload);
  if (!next) return same ? previous : null;
  const there = SplitPurchase.replaced(display.purchaseSeals, [kept?.purchaseSeals].filter(Boolean));
  const inputs = () => ({ ...wholeInputs(next), ...(display.purchaseSeals ? { purchaseSeals: display.purchaseSeals } : {}) });
  if (!same || previous.start !== next.start || previous.end !== next.end) {
    const { start, end, budget, balances, asOf } = next, known = followed(kept, next);
    return { context, householdAccountId, start, end, checkedAt,
      base: { start, end, budget, balances, asOf, checkedAt, transfer: next.transfer, proof: pendingProof(budget, payload, start) },
      seen: new Set(next.byRef.keys()), purchases: purchaseKeys(next), verified: new Map(), whole: wholeRead(known, next, there), latest: known ? null : inputs(),
      older: next.older.map(row => ({ start: row.start, end: row.end, read: wholeRead(null, { ...next, start: row.start, end:row.end, whole: row.whole }).read })) };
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
    whole: wholeRead(previous.whole, next, there), latest: previous.latest ? inputs() : null };
}

module.exports = { advance, follow };
