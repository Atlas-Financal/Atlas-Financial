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

function read(data, activity, payload, historicalOnly = false) {
  const period = activity?.previousBudget, packet = data.liveOverlay?.currentPeriodActuals;
  const window = packet?.transactionWindow;
  if (!period || window?.complete !== true || window.truncated || window.hasMore
      || !(window.startDate <= period.start && window.endDate >= packet.observationAsOf) || packet.transactionCoverage !== 'complete'
      || packet.pendingCoverage !== 'complete' || data.liveOverlay.retainedRefresh
      || (!historicalOnly && data.liveOverlay.scopedCardRefresh) || (historicalOnly && !period.whole)) return null;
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
    transfer: transferEvidence(period.transfer, byId, byRef), facts: bankFacts(payload, period), visible: visibleFacts(transactions, period),
    engine: engineStamp(), policy: rulePolicy(payload, period),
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
function wholeRead(previous, next, there) {
  const byId = indexBy(next.transactions, tx => tx.id), prior = regrouped(previous?.ledger, there), ledger = new Map(), sums = new Map(), fresh = new Set();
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
      ledger.set(ref, { id, account: tx.atlasAccountId, cents, hold, atStart, ...(atStart ? {} : was ? { after: was.after ?? previous.read.base, ...(was.came ? { came: was.came } : {}) } : { after: previous.read.at, came: next.checkedAt }), ...(hold ? { key } : {}) });
      if (!hold && !prior?.has(ref)) fresh.add(key);
    }
    sums.set(id, rest);
  }
  if (!sums.size) return previous;
  for (const [ref, row] of prior || []) {
    if (ledger.has(ref) || !next.byRef.has(ref) && (row.cents < 0 || row.hold && fresh.delete(row.key))) continue;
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
  const stopped = [...ledger].filter(([, row]) => row.stopped).map(([ref, row]) => [row.id, row.cents, row.stopped, row.atStart ? null : row.after, row.last || null, row.came || null, ref]);
  // What the reads counted, by category, whenever that changed: [the read before, this read, amounts]. The close can have counted more than the
  // first read after it (forecast-page-publication.js laterSpending). An older version kept only its last amounts: they stand for its reads.
  const amounts = [...sums], seen = !previous ? [] : previous.read.totals || [[previous.read.base, previous.read.at, previous.read.rows.map(([id, cents]) => [id, cents])]];
  const totals = isDeepStrictEqual(seen.at(-1)?.[2], amounts) ? seen : [...seen, [previous?.read.at ?? next.checkedAt, next.checkedAt, amounts]].slice(-40);
  return { ledger, read: { base: previous?.read.base ?? next.checkedAt, totals, at: next.checkedAt, asOf: next.asOf, unnamed: Math.max(previous?.read.unnamed || 0, next.whole.unnamed), ...(Number.isSafeInteger(beside) ? { beside } : {}),
    ...(next.whole.ownMoves > 0 ? { ownMoves: next.whole.ownMoves } : {}), ...(stopped.length ? { stopped } : {}), ...(beyond > 0 ? { beyond } : {}), rows: [...sums].map(([id, cents]) => [id, cents, labels.get(id) || id]),
    credit: { paid: next.whole.credit.paid, rows: next.whole.credit.rows.map(([id, paid, total, , early]) => [id, paid, Math.max(total, cards.get(id) / 100, (own.get(id) || 0) / 100), early]) } } };
}

// Independent bank-row facts, rather than today's allocation. Only hashes
// of the witnessed facts travel with the retained purchase read. The
// second digest proves that a replay really uses the previous listed rows.
const digest = value => require('node:crypto').hash('sha256', JSON.stringify(value));
const factKeys = ['date', 'amount', 'currency', 'providerAccountId', 'categoryId', 'isIncome', 'excludeFromTotals',
  'excludeFromBudget', 'pending', 'notes', 'originalName', 'payee', 'tags', 'recurringId', 'isGroup', 'groupId', 'groupParentId', 'splitParentId', 'plaidTransactionId', 'plaidPendingTransactionId'];
function bankFacts(payload, period) {
  const Observer = require('./provider-observe');
  if (!Array.isArray(payload?.transactions)) return null;
  const facts = new Map();
  for (const tx of Observer.normalizeLunchMoneyPayload(payload).transactions) {
    if (tx.date < period.start || tx.date > period.end) continue;
    const ref = Observer.cardCoverageReference(tx);
    if (!ref) return null;
    const row = digest(factKeys.map(key => tx[key] ?? null));
    if (facts.has(ref) && facts.get(ref)[0] !== row) return null;
    facts.set(ref, [row, digest([tx.providerAccountId, tx.date, tx.amount, tx.currency, tx.originalName || tx.payee])]);
  }
  return [...facts].sort(([a], [b]) => a.localeCompare(b));
}
// Request clocks and the day's match/coverage receipts are evidence, not
// configuration. Only the recurring definitions and dated targets spanning
// this period can identify the settings of a same-build replay.
function rulePolicy(payload, period) {
  const recurring = payload.recurringItems, budgets = payload.lunchMoneyBudgets;
  const rules = recurring?.read?.items?.map(({ providerId, status, unavailableFields, criteria, overrides }) =>
    ({ providerId, status, unavailableFields, criteria, overrides }));
  const targets = budgets?.summary?.categories?.map(({ category_id, occurrences }) => ({ category_id,
    occurrences: occurrences?.filter(row => row.start_date <= period.end && row.end_date >= period.start) }));
  return digest([payload.categories, payload.tags, recurring?.status, rules, budgets?.status, budgets?.settings, targets]);
}
function contributions(next) {
  const refs = new Map(next.transactions.map(row => [row.id, row.coverageRef]));
  const out = new Map();
  for (const row of next.whole.rows) {
    let rest = Math.round(row.spent * 100);
    for (const entry of row.entries) {
      const ref = refs.get(entry.id);
      if (!ref) continue;
      rest -= Math.round(entry.amount * 100);
      const parts = out.get(ref) || [];
      parts.push([row.id, Math.round(entry.amount * 100)]);
      out.set(ref, parts);
    }
    if (rest) out.set('unwitnessed:' + row.id, [[row.id, rest]]);
  }
  return [...out].sort(([a], [b]) => a.localeCompare(b));
}
// As the existing whole reader does, include the period's qualified Budget
// purchase rows on the card even when its lookback card-line list omits
// them. Compare under the same rule on each side of the correction.
function completeCardTotals(whole, transactions) {
  const byId = new Map(transactions.map(tx => [tx.id, tx])), seen = new Set(), sums = new Map();
  for (const row of whole.rows) for (const entry of row.entries || []) {
    const tx = byId.get(entry.id);
    if (!tx?.coverageRef || seen.has(tx.coverageRef)) continue;
    seen.add(tx.coverageRef);
    sums.set(tx.atlasAccountId, (sums.get(tx.atlasAccountId) || 0) + Math.round(entry.amount * 100));
  }
  return { ...whole.credit, rows: whole.credit.rows.map(([id, paid, total, bought, early]) =>
    [id, paid, Math.max(total, bought / 100, (sums.get(id) || 0) / 100), early]) };
}
function sameBuildDifference(old, raw, facts) {
  if (!old?.raw?.contrib || !Array.isArray(old.facts)) return false;
  const was = new Map(old.facts), is = new Map(facts), before = new Map(old.raw.contrib), after = new Map(raw.contrib);
  for (const ref of new Set([...before.keys(), ...after.keys()])) {
    if (isDeepStrictEqual(before.get(ref), after.get(ref))) continue;
    if (ref.startsWith('unwitnessed:') || isDeepStrictEqual(was.get(ref), is.get(ref))) return false;
  }
  return true;
}
function visibleFacts(transactions, period) {
  const keys = ['coverageRef','date','amount','currency','atlasAccountId','categoryLabel','pending','savingsPostingEvidence',
    'isIncome','excludeFromTotals','excludeFromBudget','displayedNote','originalMerchant','displayedPayee'];
  return digest((transactions || []).filter(tx => tx.date >= period.start && tx.date <= period.end)
    .map(tx => JSON.stringify(keys.map(key => tx[key] ?? null))).sort());
}
// Use the same exact-build attestation as the history writer, once per
// process. An unidentified engine cannot take the raw-difference shortcut.
let exactEngine;
function engineStamp() {
  if (exactEngine === undefined) exactEngine = require('./private-period-history').qualifiedEngineCommit();
  return exactEngine;
}
function captureProof(candidate) { try {
  const content = candidate?.content, period = content?.period;
  if (content?.kind !== 'closing' || !period || content.sourceCompleteness?.status !== 'complete') return null;
  const facts = bankFacts(content.evidence?.input?.payload, period), total = content.publication?.closeStackSurplus?.amount;
  if (!facts || !Number.isFinite(total)) return null;
  return { start: period.start, end: period.end, at: content.provenance.fetchedAt, facts,
    total: Math.round(total * 100) };
} catch (_) { return null; } }
const sameFacts = (a, b) => Array.isArray(a) && Array.isArray(b) && isDeepStrictEqual(a, b);
const sumsOf = whole => whole.rows.map(row => [row.id, Math.round(row.spent * 100), row.label || row.id]);
const sumOf = rows => rows.reduce((sum, [, cents]) => sum + cents, 0);
function wholeWithRevision(previous, next, there, kept, capture) {
  const now = wholeRead(previous, next, there);
  if (!now || now === previous) return now;
  if (!next.whole?.formula || !Array.isArray(next.facts))
    return previous?.read?.revision ? { ...now, read: { ...now.read, revision: previous.read.revision } } : now;
  const rows = sumsOf(next.whole), formula = next.whole.formula, old = previous?.read?.revision;
  const raw = { rows: next.whole.rows.map(({id, label, spent}) => ({id, label, spent})), credit: completeCardTotals(next.whole, next.transactions), formula, contrib: contributions(next) };
  const first = { base: next.checkedAt, through: next.checkedAt, first: rows, firstTotal: formula.total,
    rows, delta: 0, creditDelta: 0, credit: now.read.credit };
  if (!old) {
    const captured = capture?.start === next.start && capture?.end === next.end && capture.total === first.firstTotal
      && sameFacts(capture.facts, next.facts) ? capture.at : null;
    return { ...now, read: { ...now.read, revision: { ...first, ...(captured ? { captureAt: captured } : {}),
      facts: next.facts, visible: next.visible, raw, engine: next.engine, policy: next.policy } } };
  }
  const unchanged = sameFacts(old.facts, next.facts);
  const captured = capture?.start === next.start && capture?.end === next.end
    && capture.total === old.firstTotal && old.through === previous.read.at && sameFacts(capture.facts, old.facts) ? capture.at : null;
  const revision = { ...old, ...(captured ? { captureAt: captured } : {}), facts: next.facts, visible: next.visible,
    raw, engine: next.engine, policy: next.policy };
  if (unchanged) {
    // A change of engine with no changed bank facts cannot move the kept
    // contribution, even if the clear picture is newer than this read.
    if (old.through === previous.read.at) revision.through = next.checkedAt;
    return { ...now, read: { ...now.read, revision } };
  }
  // Do not rebase the *proof* when a row is still undecided. Otherwise
  // the next posting's difference would start at zero even though the
  // saved display still holds that money. The incumbent whole ledger
  // keeps the pending row until its wait expires or its posted copy
  // appears; a posted row simply missing is never a cancellation proof.
  if (!Array.isArray(old.facts)) return { ...now, read: { ...now.read, revision } };
  const nextFacts = new Map(next.facts), missing = old.facts.filter(([ref]) => !nextFacts.has(ref));
  if (missing.some(([ref]) => {
    const row = previous.ledger.get(ref);
    // A missing posted debit is not a cancellation. But a complete whole
    // read that no longer carries a distinct negative Budget contribution
    // cannot still support that refund; the existing ledger drops it too.
    return !row || !(row.hold || row.cents < 0) || now.ledger.has(ref);
  })) return { ...now, read: { ...now.read, revision: old } };
  const lostRefunds = missing.filter(([ref]) => previous.ledger.get(ref).cents < 0);
  if (lostRefunds.length) {
    // The negative-row exception is only the isolated removal or
    // same-shape replacement of a refund. It must not authorize an
    // unrelated change in the same observation.
    const oldFacts = new Map(old.facts);
    if (lostRefunds.length !== missing.length
        || old.facts.some(([ref, fact]) => nextFacts.has(ref) && !isDeepStrictEqual(fact, nextFacts.get(ref)))
        || next.facts.some(([ref, [, signature]]) => !oldFacts.has(ref)
          && !lostRefunds.some(([, [, priorSignature]]) => signature === priorSignature)))
      return { ...now, read: { ...now.read, revision: old } };
  }
  // An unlinked same-shape posting can be the authorization kept in the
  // figure. The existing purchase reader already coalesced the dropped
  // hold. No new deduction is proved simply by a different reference.
  // A later genuinely additional row is compared against this new list.
  if (missing.some(([, [, signature]]) => next.facts.some(([ref, [, seen]]) =>
      !old.facts.some(row => row[0] === ref) && signature === seen)))
    return { ...now, read: { ...now.read, revision } };
  // A hold the incumbent ledger removed after its own wait, without a
  // successor, may now be compared against its still-retained prior raw
  // contribution, never against the intervening missing reading.
  const before = kept?.data, overlay = before?.liveOverlay;
  let past = null;
  try { if (overlay && visibleFacts(overlay.currentPeriodActuals?.transactions, next) === old.visible) {
    const { closedPeriods, ...liveOverlay } = overlay;
    const data = { ...before, liveOverlay };
    const prior = require('../public/forecast').cardActivityForDisplay(data)?.previousBudget;
    if (prior?.start === next.start && prior.end === next.end && prior.whole)
      past = { ...prior.whole, credit: completeCardTotals(prior.whole, overlay.currentPeriodActuals?.transactions || []) };
  } } catch (_) { /* No replay proof. */ }
  if (!past?.formula && old.engine && old.engine === next.engine && old.policy && old.policy === next.policy && sameBuildDifference(old, raw, next.facts)) past = old.raw;
  if (!past?.formula) return { ...now, read: { ...now.read, revision } };
  const transfer = formula.transfer === true && past.formula.transfer === true && formula.total === past.formula.total;
  if (!!formula.transfer !== !!past.formula.transfer || formula.transfer && !transfer) return { ...now, read: { ...now.read, revision } };
  const oldRows = sumsOf(past), changed = transfer ? 0 : formula.total - past.formula.total;
  const spending = sumOf(rows) - sumOf(oldRows);
  if (lostRefunds.length && changed > 0) return { ...now, read: { ...now.read, revision: old } };
  const fixed = ['income', 'bills', 'mortgage', 'savings'];
  if (![changed, spending].every(Number.isSafeInteger) || fixed.some(key => formula[key] !== past.formula[key])
      || formula.household - past.formula.household !== spending) return { ...now, read: { ...now.read, revision } };
  const beforeRows = new Map(oldRows.map(([id, cents]) => [id, cents]));
  const afterRows = new Map(rows.map(([id, cents]) => [id, cents]));
  const corrected = new Map(old.rows.map(([id, cents, label]) => [id, [cents, label]]));
  for (const id of new Set([...beforeRows.keys(), ...afterRows.keys()])) {
    const [cents, label] = corrected.get(id) || [0, rows.find(row => row[0] === id)?.[2] || id];
    corrected.set(id, [cents + (afterRows.get(id) || 0) - (beforeRows.get(id) || 0), label]);
  }
  if ([...corrected.values()].some(([cents]) => !Number.isSafeInteger(cents) || cents < 0)) return { ...now, read: { ...now.read, revision } };
  const creditDelta = transfer ? 0 : -changed - spending;
  if (!transfer && creditDelta !== formula.credit + formula.unnamed - past.formula.credit - past.formula.unnamed)
    return { ...now, read: { ...now.read, revision } };
  const previousCards = new Map(past.credit.rows.map(row => [row[0], row]));
  const currentCards = new Map(raw.credit.rows.map(row => [row[0], row]));
  // Card totals are carried as differences under the same rule, with the
  // old payment read retained separately by the already existing paid proof.
  const credit = { ...old.credit, rows: old.credit.rows.map(row => {
    const was = previousCards.get(row[0]), is = currentCards.get(row[0]);
    if (!was || !is) return row;
    return [row[0], row[1], Math.max(0, row[2] + is[2] - was[2]), row[3]];
  }) };
  return { ...now, read: { ...now.read, revision: { ...revision, rows: [...corrected].map(([id, [cents,label]]) => [id,cents,label]),
    delta: old.delta + changed, creditDelta: old.creditDelta + creditDelta, credit } } };
}
// A scoped active hold can withhold the old period's full equation while
// all of its Budget rows are independently reconciled. Only a new ordinary
// posted household-cash purchase with an exact row/contribution witness
// may correct that archive here. No held card, bill, return or income
// can give money back, and every other bank fact must be identical.
function heldCashAdditions(known, next, there, display, kept) {
  const old = known?.read?.revision, raw = old?.raw;
  if (!old || !Array.isArray(old.facts) || !Array.isArray(next.facts) || !raw?.contrib
      || !Array.isArray(raw.rows) || !old.policy || old.policy !== next.policy
      || !display.planFingerprint || display.planFingerprint !== kept?.planFingerprint) return known;
  const beforeFacts = new Map(old.facts), afterFacts = new Map(next.facts);
  if ([...beforeFacts].some(([ref, fact]) => !isDeepStrictEqual(fact, afterFacts.get(ref)))) return known;
  const added = [...afterFacts].filter(([ref]) => !beforeFacts.has(ref));
  if (!added.length) return known;
  const oldContrib = new Map(raw.contrib), currentContrib = new Map(contributions(next));
  if ([...oldContrib].some(([ref, parts]) => !isDeepStrictEqual(parts, currentContrib.get(ref)))) return known;
  const changes = new Map(), admitted = new Set();
  const F = require('../public/forecast'), packet = display.data.liveOverlay.currentPeriodActuals;
  for (const [ref, [, signature]] of added) {
    // Every prior reference is still present: an absent/reimported
    // predecessor cannot become new money. Distinct concurrently listed
    // posted references may legitimately be two equal purchases.
    if (!signature) return known;
    const tx = next.byRef.get(ref), parts = currentContrib.get(ref);
    if (!tx || tx.accountRole !== 'household-cash' || !tx.atlasAccountId || tx.coverageRef !== ref
        || tx.pending !== false || tx.savingsPostingEvidence !== 'posted' || tx.currency !== 'cad'
        || !Number.isFinite(tx.amount) || tx.amount <= 0 || tx.date < next.start || tx.date > next.end
        || tx.isGroup || tx.parentId != null || tx.splitParentId != null || tx.pendingPostedAmbiguous
        || tx.pendingPostedDuplicate || tx.contradictoryEvidence || tx.representedBill || tx.pendingBillLink
        || tx.linkedBillMisfit || tx.nearDueBillCandidate || tx.cardPaymentIdentity || tx.cardPaymentNoteDestination
        || tx.internalTransferIdentity || tx.outgoingETransferIdentity || tx.beyondLateBill || tx.cardMinimumOwned) return known;
    const cents = Math.round(tx.amount * 100), cls = F.classifyCurrentPeriodTransaction(tx, display.data.plan, { packet, currentPeriodActuals: packet });
    if (!Number.isSafeInteger(cents) || cents / 100 !== tx.amount || cls.kind !== 'spend' || cls.householdSpending !== true
        || cls.needsConfirmation || !F.classifyCurrentPeriodTransaction.householdBudgetSupportingSpendEligible(cls)
        || !Array.isArray(parts) || parts.length !== 1 || parts[0][0] !== (cls.atlasRow || cls.categoryId)
        || parts[0][1] !== cents || oldContrib.has(ref)) return known;
    changes.set(parts[0][0], (changes.get(parts[0][0]) || 0) + cents);
    admitted.add(ref);
  }
  if ([...currentContrib.keys()].some(ref => !oldContrib.has(ref) && !admitted.has(ref))) return known;
  // Across a changed or unversioned process, verify the earlier contribution
  // under this rule, from the retained compatible reading, rather than
  // asserting that the two versions are the same.
  if (!(old.engine && old.engine === next.engine)) {
    try {
      const source = kept?.data, overlay = source?.liveOverlay;
      if (!overlay || visibleFacts(overlay.currentPeriodActuals?.transactions, next) !== old.visible) return known;
      const { closedPeriods, ...liveOverlay } = overlay;
      const replay = F.cardActivityForDisplay({ ...source, liveOverlay })?.previousBudget;
      if (replay?.start !== next.start || replay.end !== next.end || !replay.whole
          || !isDeepStrictEqual(contributions({ whole: replay.whole, transactions: overlay.currentPeriodActuals.transactions }), raw.contrib)) return known;
    } catch (_) { return known; }
  }
  const before = new Map(sumsOf({ rows: raw.rows }).map(([id, cents]) => [id, cents])),
    after = new Map(sumsOf(next.whole).map(([id, cents]) => [id, cents]));
  if ([...new Set([...before.keys(), ...after.keys(), ...changes.keys()])].some(id =>
    (after.get(id) || 0) - (before.get(id) || 0) !== (changes.get(id) || 0))) return known;
  const cents = [...changes.values()].reduce((sum, amount) => sum + amount, 0);
  if (!Number.isSafeInteger(cents) || !Number.isSafeInteger(old.delta - cents)) return known;
  const corrected = new Map(old.rows.map(([id, amount, label]) => [id, [amount, label]]));
  for (const [id, amount] of changes) {
    const [prior, label] = corrected.get(id) || [0, next.whole.rows.find(row => row.id === id)?.label || id];
    if (!Number.isSafeInteger(prior + amount)) return known;
    corrected.set(id, [prior + amount, label]);
  }
  const now = wholeRead(known, next, there);
  if (!now || now === known) return known;
  const revision = { ...old, rows: [...corrected].map(([id, [amount, label]]) => [id, amount, label]),
    delta: old.delta - cents, facts: next.facts, visible: next.visible, engine: next.engine, policy: next.policy,
    // Only Budget changed. Keep the previous Credit equation and its paid
    // proof, and do not manufacture a full equation for the held reading.
    raw: { rows: next.whole.rows.map(({ id, label, spent }) => ({ id, label, spent })), credit: raw.credit,
      formula: null, contrib: [...currentContrib.entries()] } };
  return { ...now, read: { ...now.read, credit: known.read.credit, unnamed: known.read.unnamed,
    beside: known.read.beside, revision } };
}

// The purchases of the same period in the clear picture before this read (`kept`): after a restart their list goes on.
function followed(kept, { start, end }) {
  const read = kept?.data.liveOverlay?.closedPeriods?.reads?.find(row => row.start === start && row.end === end)?.list.at(-1);
  return Array.isArray(read?.ledger) ? { ledger: new Map(read.ledger), read } : null;
}

// What wholeRead takes from a bank read, and no more. A server that began without the saved picture holds it until it meets that one.
function wholeInputs({ start, end, whole, transactions, byRef, checkedAt, asOf, facts, visible, engine, policy }) {
  const used = new Set((whole?.rows || []).flatMap(row => row.entries.map(entry => entry.id)));
  return { start, end, whole, checkedAt, asOf, facts, visible, engine, policy, byRef: new Set(byRef.keys()), transactions: transactions.filter(tx => used.has(tx.id))
    .map(({ id, coverageRef, atlasAccountId, date, originalMerchant, amount, savingsPostingEvidence }) =>
      ({ id, coverageRef, atlasAccountId, date, originalMerchant, amount, savingsPostingEvidence })) };
}

// The same last read, had the saved picture (`saved`) been there at the start: its purchases go on. Null when there is nothing to follow.
function follow(budget, saved) {
  if (!budget.latest || saved?.householdAccountId !== budget.householdAccountId || !isDeepStrictEqual(saved.context, budget.context)) return null;
  const theirs = followed(saved, budget);
  return theirs && theirs.read.base !== budget.whole?.read.base
    ? wholeWithRevision(theirs, budget.latest, SplitPurchase.replaced(budget.latest.purchaseSeals, [saved.purchaseSeals].filter(Boolean)), saved) : null;
}

function advance(previous, display, activity, payload, kept, capture, historicalOnly = false) {
  const { data, checkedAt, householdAccountId, context } = display;
  if (!householdAccountId || display.credentialSource !== 'env' || display.lastBudgetAccountId !== householdAccountId
      || data.liveOverlay?.fetchedAt !== checkedAt || checkedAt !== payload.fetchedAt) return null;
  const same = previous?.householdAccountId === householdAccountId && isDeepStrictEqual(previous.context, context);
  const next = read(data, activity, payload, historicalOnly);
  if (!next) return same ? previous : null;
  next.policy = typeof display.planFingerprint === 'string' ? digest([display.planFingerprint, next.policy]) : null;
  const there = SplitPurchase.replaced(display.purchaseSeals, [kept?.purchaseSeals].filter(Boolean));
  const inputs = () => ({ ...wholeInputs(next), ...(display.purchaseSeals ? { purchaseSeals: display.purchaseSeals } : {}) });
  // A held read may advance only the independently reconciled historical
  // ledger, not the category-review or transfer proof of a new clear read.
  if (historicalOnly) {
    const own = same && previous.start === next.start && previous.end === next.end ? previous : null;
    const known = own?.whole || followed(kept, next);
    if (!known || !(Date.parse(checkedAt) > Date.parse(known.read.at))) return own;
    const whole = next.whole.formula ? wholeWithRevision(known, next, there, kept, capture)
      : heldCashAdditions(known, next, there, display, kept);
    if (!whole || whole === known) return own;
    const state = own || { context, householdAccountId, start: next.start, end: next.end,
      base: { start: next.start, end: next.end, budget: new Map(), balances: new Map(), proof: new Map(),
        asOf: next.asOf, checkedAt }, verified: new Map(), seen: new Set(), purchases: new Set(), older: [] };
    return { ...state, checkedAt, whole, latest: null };
  }
  if (!same || previous.start !== next.start || previous.end !== next.end) {
    const { start, end, budget, balances, asOf } = next, known = followed(kept, next);
    return { context, householdAccountId, start, end, checkedAt,
      base: { start, end, budget, balances, asOf, checkedAt, transfer: next.transfer, proof: pendingProof(budget, payload, start) },
      seen: new Set(next.byRef.keys()), purchases: purchaseKeys(next), verified: new Map(), whole: wholeWithRevision(known, next, there, kept, capture), latest: known ? null : inputs(),
      older: next.older.map(row => ({ start: row.start, end: row.end, read: wholeRead(null, { ...next, whole: row.whole }).read })) };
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
    whole: wholeWithRevision(previous.whole, next, there, kept, capture), latest: previous.latest ? inputs() : null };
}

module.exports = { advance, follow, captureProof };
