'use strict';
/* A finished pay period is saved only when the bank has decided every row dated in it (#2781): one rule for every account Atlas follows and
 * every kind of row, money in and out, a purchase, a payment, a move between own accounts, pay. A list of kinds always missed one.
 *
 * The saved figure needs no matching: it counts posted rows, each in the period of its own date. This file only says how long to wait.
 *   A row still listed as pending keeps its period open, without a limit, also when the bank has moved its date out of the period meanwhile. A
 *   pending charge and its pending release are two such rows.
 *   It is decided when it has posted, at any amount and date: the same ledger row, or one that the bank itself links to it. An equal text and
 *   amount is no link: it can be another purchase, and the first one still posts.
 *   Any other row that is gone may come back. It is waited for until its account has delivered LIMIT_DAYS more days, one per day of its own
 *   sync, after the first whole reading without it. An account that delivers nothing keeps the period open.
 *   An account whose own last sync is not of the period's last day or payday has not shown its end: a row can have come and gone unseen. It is
 *   waited for in the same way, from its first day after that, whatever the other accounts have delivered.
 *   Then the period is saved without it. That is no proof: the list keeps which rows were undecided, and the log says so.
 * The list is kept with the picture (its openRows, beside the data that the page gets), so both saves and a restarted server know it. */
const Forecast = require('../public/forecast');

// The longest gap found between the first day a pending row is gone and the day its posted copy is listed, plus one day; never above 7. (5
// until that number is there.)
const LIMIT_DAYS = 5;
// So long after the end of its period, what still holds it open is said in the log, so that somebody looks: a row that is still listed as
// pending, or an account that no longer delivers.
const OVERDUE_DAYS = 7;
// An equal payment dated so many days after a missing one, or fewer, may be its posting: the wait itself, and a weekend at each end.
const COPY_DAYS = LIMIT_DAYS + 5;
// So many ended periods keep a list while they are not saved, and so many in all keep what they were saved without.
const ENDED_PERIODS = 6, KEPT_PERIODS = 26;

const inside = (date, period) => date >= period.start && date <= period.end;
// Explicitly outside household scope (not merely a missing account id).
const outside = row => row?.accountRole === 'household-external';
// An old list predated this scope rule. Retire its null-account reference
// only when the current reading proves that very reference is external,
// with no contrary row under the same ref. A vanished unknown stays open.
function externalRefs(data) {
  const rows = data?.liveOverlay?.currentPeriodActuals?.transactions || [];
  const refs = new Set(rows.filter(row => outside(row) && typeof row.coverageRef === 'string').map(row => row.coverageRef));
  for (const row of rows) if (!outside(row)) refs.delete(row?.coverageRef);
  return refs;
}

// Every row of a packet that the bank has not decided. A split's header is counted through its parts; what is left of an authorization whose
// posting the bank has linked (cardPendingExcess) is decided.
function openRows(packet) {
  return (Array.isArray(packet?.transactions) ? packet.transactions : []).filter(tx => tx?.pending === true && !outside(tx) && tx.isGroup !== true
    && tx.cardPendingExcess !== true && Number(tx.amount) !== 0 && typeof tx.date === 'string'
    && !Forecast.provedPostedPaymentSuccessor(tx, packet));
}
const openIn = (packet, period) => openRows(packet).filter(tx => inside(tx.date, period));

// Only an opaque seal of the bank-written payee, never the payee text.
const payeeSealOf = tx => tx?.originalDescriptionKnown === true && typeof tx.bankPayeeSeal === 'string' && /^[0-9a-f]{64}$/.test(tx.bankPayeeSeal) ? tx.bankPayeeSeal : null;
// A debit of household chequing whose own words name a card or the line of credit: which one, and what its note says of the minimum. The card rule's
// walk (public/forecast-card-rule.js) needs both once the bank no longer lists the row.
const WEEKLY_AND_BILLS = ['chequing-a', 'chequing-b'];
function cardOf(tx) {
  const payer = Number(tx.amount) > 0 && WEEKLY_AND_BILLS.includes(tx.atlasAccountId || tx.account) && tx.accountRole === 'household-cash'
    && !tx.representedBill && !tx.helocRecurringBillOverlap && !tx.contradictoryEvidence && !tx.pendingAmountEstimated ? Forecast.payingSidePayment(tx) : null;
  const card = payer?.cardId || payer?.byAmountCard;
  return card ? { card, ...(payer.cardId ? {} : { guess: true }), ...(tx.cardMinimumStatement ? { statement: tx.cardMinimumStatement } : {}),
    ...(tx.cardMinimumOlderStatement === true ? { older: true } : {}), ...(tx.cardMinimumNamed === true ? { names: true } : {}), ...(tx.cardMinimumMentioned === true ? { mentions: true } : {}) } : null;
}
// A named but unsealed row cannot be compared for pending-offset cancellation.
const bankRow = tx => ({ ref: typeof tx.coverageRef === 'string' ? tx.coverageRef : null,
  account: tx.atlasAccountId || tx.account || null, date: tx.date, amount: Number(tx.amount),
  ...(cardOf(tx) ? { to: cardOf(tx) } : {}),
  ...(payeeSealOf(tx) ? { payeeSeal: payeeSealOf(tx) } : tx.originalDescriptionKnown === true ? { unsealed: true } : {}) });
// Every card payment of a reading, pending or posted, for cardWaits.
const cardRows = data => data.liveOverlay.currentPeriodActuals.transactions.filter(tx => tx && tx.isGroup !== true && tx.id != null && typeof tx.coverageRef === 'string'
  && typeof tx.date === 'string' && (tx.pending === true || tx.savingsPostingEvidence === 'posted') && tx.pendingPostedDuplicate !== true && !!cardOf(tx))
  .map(tx => ({ ...bankRow(tx), id: tx.id, pending: tx.pending === true }));
const samePayment = (a, b) => !!a.to && a.to.card === b.to?.card && a.account === b.account && a.ref !== b.ref && Math.round(a.amount * 100) === Math.round(b.amount * 100);
// The open rows of a reading, for the list. Posted debits can consume a
// possible-successor step as well, but never prove that another ref settled.
const listed = data => openRows(data.liveOverlay.currentPeriodActuals).map(bankRow);
const posted = data => data.liveOverlay.currentPeriodActuals.transactions
  .filter(tx => tx?.pending === false && tx.savingsPostingEvidence === 'posted' && tx.isGroup !== true
    && Number(tx.amount) > 0 && typeof tx.date === 'string' && payeeSealOf(tx)).map(bankRow);

// Keep the seal solely on the internal normalized reading and private wait
// list. The page does not need it; never change the retained picture in place.
function withoutPayeeSeals(data) {
  const packet = data?.liveOverlay?.currentPeriodActuals;
  if (!Array.isArray(packet?.transactions) || !packet.transactions.some(tx => tx && Object.hasOwn(tx, 'bankPayeeSeal'))) return data;
  return { ...data, liveOverlay: { ...data.liveOverlay, currentPeriodActuals: { ...packet,
    transactions: packet.transactions.map(tx => {
      if (!tx || !Object.hasOwn(tx, 'bankPayeeSeal')) return tx;
      const { bankPayeeSeal, ...row } = tx;
      return row;
    }) } } };
}

// Every row the bank still lists as pending, whatever its date or amount: none of these has posted.
const pendingRefs = data => {
  const packet = data.liveOverlay.currentPeriodActuals;
  return new Set(packet.transactions.filter(tx => tx?.pending === true && !outside(tx) && tx.cardPendingExcess !== true
    && typeof tx.coverageRef === 'string' && !Forecast.provedPostedPaymentSuccessor(tx, packet)).map(tx => tx.coverageRef));
};
// A list as this version writes it; any other says nothing.
const readable = list => Array.isArray(list?.rows) && (list.final === true || (!!list.ends && typeof list.ends === 'object'));

// Days on which an account delivered, after the day the wait began: each once.
const counted = (since, ...days) => [...new Set(days.flat())].filter(day => day > since).sort().slice(0, LIMIT_DAYS);
const least = values => values.reduce((a, b) => (a < b ? a : b));
// Exact opposite pending sides co-listed on one revolving-credit account
// and date. No amount-only settlement: both native refs remain open until
// a later complete reading from that account has neither side. Pairing is
// unique in the original read, and a new possible matching side (including
// a posted side without the same ref) defeats cancellation.
const cents = row => Number.isFinite(row?.amount) && Number.isSafeInteger(Math.round(row.amount * 100))
  && Math.round(row.amount * 100) / 100 === row.amount ? Math.round(row.amount * 100) : null;
// Only two sides for which the bank names no payee. Two shops are a purchase
// and another shop's refund. One shop is no proof either: a hotel or fuel hold
// is released first, and its real charge posts days later. All of these wait.
const nameless = row => !knownSeal(row) && !row.unsealed;
const opposite = (a, b) => a && b && nameless(a) && nameless(b) && a.ref && b.ref && a.ref !== b.ref && a.account != null
  && a.account === b.account && a.date === b.date && cents(a) && cents(a) === -cents(b);
function offsetPairs(reading, period) {
  if (!reading.windowStart || reading.windowStart > period.start) return new Map();
  const rows = (reading.rows || []).filter(row => row.ref && inside(row.date, period)
    && reading.creditAccounts?.has(row.account) && reading.synced.get(row.account) === reading.asOf && cents(row));
  const pairs = new Map();
  for (const row of rows) {
    const peers = rows.filter(other => other.account === row.account && other.date === row.date
      && Math.abs(cents(other)) === Math.abs(cents(row)));
    if (peers.length !== 2) continue;
    const other = peers.find(peer => peer !== row);
    if (opposite(row, other)) pairs.set(row.ref, other.ref);
  }
  return pairs;
}
function absentOffset(a, b, reading, period) {
  return opposite(a, b) && a.offset === b.ref && b.offset === a.ref && a.listed === b.listed
    && a.possible !== true && b.possible !== true && !successorRefs(a).length && !successorRefs(b).length
    && reading.windowStart && reading.windowStart <= period.start && inside(a.date, period)
    && reading.creditAccounts?.has(a.account) && reading.synced.get(a.account) === reading.asOf
    && a.listed < reading.checkedAt && !reading.present.has(a.ref) && !reading.present.has(b.ref)
    && Array.isArray(reading.creditSides) && !reading.creditSides.some(row => row.account === a.account
      && row.date >= a.date && Math.abs(cents(row)) === Math.abs(cents(a)));
}
function cancelledRefs(list, reading, period) {
  const rows = new Map((list?.rows || []).map(row => [row.ref, row]));
  const refs = new Set();
  for (const row of rows.values()) {
    const other = rows.get(row.offset);
    if (row.cancelled && row.cancelled === row.done && other?.cancelled === row.cancelled
      && other.done === other.cancelled && absentOffset(row, other, reading, period)) refs.add(row.ref);
  }
  return refs;
}

// Independent account-delivery census for proving an unpaid minimum, including accounts whose end was already seen. Each qualified whole read contributes at most one native sync day.
function mergeDelivery(end, ...sources) {
  const keys = new Set(sources.flatMap(source => Object.keys(source || {})));
  return Object.fromEntries([...keys].map(key => [key, counted(end, ...sources.map(source => Array.isArray(source?.[key]) ? source[key].filter(day => Forecast.financialDate(day) === day) : []))]));
}
const allDelivered = list => !!list?.deliveryDays && Object.keys(list.deliveryDays).length > 0 && Object.values(list.deliveryDays).every(days => Array.isArray(days) && days.length >= LIMIT_DAYS);
const separateRefs = row => Array.isArray(row.separate) ? row.separate.filter(ref => typeof ref === 'string') : [];
const successorRefs = row => Array.isArray(row.successors) ? row.successors.filter(ref => typeof ref === 'string') : [];
const knownSeal = row => typeof row.payeeSeal === 'string' && /^[0-9a-f]{64}$/.test(row.payeeSeal);
const sameDebitSide = (a, b) => a.account != null && a.account === b.account
  && a.amount > 0 && b.amount > 0 && a.ref !== b.ref && knownSeal(a) && a.payeeSeal === b.payeeSeal;

// One row as two servers know it: what was seen last stands, and days that either has counted are counted.
function joinRow(a, b) {
  const [older, newer] = a.listed > b.listed ? [b, a] : [a, b], { ref, account, date, amount, listed: at } = newer;
  const decided = [older, newer].filter(item => item.done > at), done = decided.map(item => item.done), gone = [older, newer].filter(row => row.gone > at);
  const row = { ref, account, date, amount, listed: at };
  // Only a simultaneous read can declare the mutual offset; a later read
  // without its opposite or conflicting same-time readings remove it.
  const offsets = [older, newer].filter(item => item.listed === at && Object.hasOwn(item, 'offset')).map(item => item.offset);
  if (offsets.length) row.offset = offsets.every(value => value === offsets[0]) ? offsets[0] : null;
  // Coexisting refs are evidence of separate bank rows, not evidence that
  // either paid the other. Preserve that observation through a restart/join.
  const separate = [...new Set([...separateRefs(older), ...separateRefs(newer)])].sort();
  if (separate.length) row.separate = separate;
  const successors = [...new Set([...successorRefs(older), ...successorRefs(newer)])].sort();
  if (successors.length) row.successors = successors;
  // Absence/done observations carry no new payee evidence; an actual pending
  // read with an unknown seal explicitly removes that qualification.
  const seal = Object.hasOwn(newer, 'payeeSeal') ? newer.payeeSeal : older.payeeSeal;
  if (typeof seal === 'string') row.payeeSeal = seal;
  else if (Object.hasOwn(newer, 'payeeSeal')) row.payeeSeal = null;
  if (newer.to || older.to) row.to = newer.to || older.to; // absence says nothing new of it
  if (older.possible === true || newer.possible === true) row.possible = true;
  if (done.length) {
    row.done = least(done);
    // A posted observation (including a legacy done row) supersedes a
    // cancellation witness. Neither declaration survives a later listing.
    if (decided.every(item => item.cancelled === item.done)) row.cancelled = row.done;
  }
  else if (gone.length) Object.assign(row, { gone: least(gone.map(item => item.gone)), since: least(gone.map(item => item.since)) },
    { days: counted(least(gone.map(item => item.since)), ...gone.map(item => item.days)) });
  return row;
}
// What is known of an account's end of the period: seen, or since when and on which days it has delivered after it, or neither yet ({}).
function joinEnd(a = {}, b = {}) {
  if (a.seen || b.seen) return { seen: true };
  const since = [a.since, b.since].filter(Boolean);
  return since.length ? { since: least(since), days: counted(least(since), a.days || [], b.days || []) } : {};
}
// Two lists of one period.
function join(left, right) {
  if (!left || right?.final) return right || left;
  if (!right || left.final) return left;
  const rows = new Map(left.rows.map(row => [row.ref, row])), ends = { ...left.ends };
  for (const row of right.rows) rows.set(row.ref, rows.has(row.ref) ? joinRow(rows.get(row.ref), row) : row);
  for (const [account, end] of Object.entries(right.ends)) ends[account] = joinEnd(ends[account], end);
  const deliveryDays = mergeDelivery(left.end, left.deliveryDays, right.deliveryDays);
  return { end: left.end, first: least([left.first, right.first]), at: left.at > right.at ? left.at : right.at, ...(left.read || right.read ? { read: true } : {}), ...(Object.keys(deliveryDays).length ? { deliveryDays } : {}), ends, rows: [...rows.values()] };
}

/* The list after one more reading (server-observation-memory closeReading). `whole`: the bank's list reaches back to the period's first day with
 * nothing cut short; only such a reading can say that a row is missing, and only for an account that has delivered. A reading that is already
 * in the list changes nothing, but a row that only the other server knew is judged by it too. */
function advance(list, reading, period) {
  if (list?.final || !reading?.rows) return list || null;
  const at = reading.checkedAt;
  // Older possible rows were admitted without an exact payee. They cannot
  // extend the original five-day rule after upgrade. An actual current
  // in-period pending row below is still read normally.
  const rows = new Map((list?.rows || []).filter(row => (row.possible !== true || knownSeal(row))
    && !(row.account == null && reading.external?.has(row.ref))).map(row => [row.ref, row]));
  const priorRefs = new Set(rows.keys());
  const open = reading.rows.filter(row => row.ref && inside(row.date, period)), here = new Set(open.map(row => row.ref));
  const observed = new Map(reading.rows.filter(row => row.ref).map(row => [row.ref, row]));
  const all = [...reading.rows, ...(reading.posted || [])].filter(row => row.ref);
  const learn = ({ unsealed, ...row }) => rows.set(row.ref, rows.has(row.ref) ? joinRow(rows.get(row.ref), row) : row);
  const seenTogether = row => {
    const separate = [...new Set([...all.filter(other => sameDebitSide(row, other)), ...(reading.cards || []).filter(other => samePayment(row, other))].map(other => other.ref))].sort();
    return separate.length ? { ...row, separate } : row;
  };
  const offsets = offsetPairs(reading, period);
  for (const row of open) learn({ ...seenTogether({ ...row, payeeSeal: row.payeeSeal || null }), listed: at,
    ...(reading.creditAccounts?.has(row.account) ? { offset: offsets.get(row.ref) || null } : {}) });
  for (const { ref, account, date, amount } of [...rows.values()]) if (!here.has(ref) && reading.pending?.has(ref)) {
    here.add(ref);
    const row = { ref, account, date, amount };
    learn({ ...(observed.has(ref) ? seenTogether({ ...row, payeeSeal: observed.get(ref).payeeSeal || null }) : row), listed: at, ...(reading.creditAccounts?.has(account) ? { offset: null } : {}) });
  }
  const next = { end: period.end, first: list?.first < at ? list.first : at, at: list?.at > at ? list.at : at, ...(list?.read ? { read: true } : {}), ends: { ...list?.ends } };
  const today = Forecast.financialDate(at);
  const delivery = reading.windowStart && reading.windowStart <= period.start
    ? Object.fromEntries([...reading.synced].filter(([, day]) => day !== undefined) // a card kept by hand has no bank sync to wait for
      .map(([account, day]) => [account, day && day <= today && day > period.end ? [day] : []])) : {};
  const deliveryDays = mergeDelivery(period.end, list?.deliveryDays, delivery);
  if (Object.keys(deliveryDays).length) next.deliveryDays = deliveryDays;
  if (reading.listStart && reading.listStart <= period.start) {
    // A missing outgoing debit can acquire a different ref, amount and
    // date while still pending. Another new pending debit on the same
    // account during its missing-row wait may be that row. Keep it as a
    // separate *possible* open item, with its own ref/date/amount and wait.
    // No link, no allocation, no declaration that the old one has posted.
    // A row that coexisted with the missing row is independently known;
    // different accounts/directions are unrelated to this narrow check.
    // A genuinely vanished row with no such item keeps its original limit.
    const delivered = account => reading.synced.has(account)
      ? reading.synced.get(account) === undefined ? today : reading.synced.get(account) : null;
    // The pair was one pending authorization and its exact pending offset,
    // neither posted. A whole, newly delivered list misses both: decide
    // both together, never one leg, never a lone or unequal purchase.
    for (const row of [...rows.values()]) {
      const other = rows.get(row.offset);
      if (!row.done && other && !other.done && absentOffset(row, other, reading, period)) {
        learn({ ...row, done: at, cancelled: at });
        learn({ ...other, done: at, cancelled: at });
      }
    }
    const missing = [...rows.values()].filter(row => !row.done && row.listed < at && !here.has(row.ref)
      && !reading.present.has(row.ref) && delivered(row.account) && !(row.days?.length >= LIMIT_DAYS)
      && row.possible !== true && !successorRefs(row).length && knownSeal(row)
      && (!row.gone || today <= Forecast.addDays(Forecast.financialDate(row.gone), LIMIT_DAYS)));
    for (const old of missing) {
      // One chance at a unique new ref, never another generation. A
      // newly observed posted candidate consumes that chance but remains
      // posted in its own date; it does NOT settle the missing ref.
      // Multiple distinct same-read candidates are ambiguous, so consume
      // the chance without adopting one or prolonging the original wait.
      const candidates = [...new Map(all.filter(row => !priorRefs.has(row.ref) && sameDebitSide(old, row)
        && !separateRefs(old).includes(row.ref)).map(row => [row.ref, row])).values()];
      if (!candidates.length) continue;
      learn({ ...old, successors: candidates.map(row => row.ref).sort() });
      if (candidates.length !== 1) continue;
      const row = observed.get(candidates[0].ref);
      if (!row || !sameDebitSide(old, row)) continue; // posted, or no qualified pending match
      here.add(row.ref);
      learn({ ...seenTogether(row), listed: at, possible: true });
    }
    for (const { ref, account, date, amount, listed: last, gone } of [...rows.values()]) {
      // An account without any sync of its own has only the days on which the list was read.
      const day = delivered(account), row = { ref, account, date, amount, listed: last };
      if (here.has(ref) || last >= at) continue;
      if (reading.present.has(ref)) learn({ ...row, done: at });
      else if (day) learn({ ...row, gone: at, since: day, days: gone ? [day] : [] });
    }
    // The end of the period, account by account. One without any sync of its own (a card without a feed) has nothing to deliver.
    // A clock that still stands on the last day is an answer only to somebody who read the period in time: later its rows can have been dropped.
    const payday = Forecast.addDays(period.end, 1), inTime = Forecast.financialDate(next.first) <= payday;
    if (today >= period.end && today <= payday) next.read = true;
    for (const [account, day] of reading.synced) if (day !== undefined) next.ends[account] = joinEnd(next.ends[account],
      !day || day < period.end ? {} : day <= payday ? inTime ? { seen: true } : {} : { since: day, days: next.ends[account]?.since ? [next.ends[account].since, day] : [] });
  }
  return { ...next, rows: [...rows.values()] };
}

/* What the save of `period` must know, judged after the reading it would save: does it wait, does one row hold it for a long time, and
 * which rows is it saved without. */
function judge(list, reading, period) {
  const pending = reading.rows.filter(row => inside(row.date, period)), here = new Set(pending.map(row => row.ref));
  const gone = list?.final ? [] : (list?.rows || []).filter(row => !row.done && !here.has(row.ref)), past = row => row.days?.length >= LIMIT_DAYS;
  // Where no account has a sync of its own, a reading on the last day or payday is all there is.
  const ends = Object.values(list?.ends || {}), unseen = !list?.final && (ends.length ? ends.some(item => !item.seen && !past(item)) : !list?.read);
  const waitsForMissing = gone.some(row => !past(row)), silent = !list?.final && ends.some(item => !item.seen && !item.since); // nothing since the period's end
  // A tracked reference can still be pending after the bank moves its date; it is not a missing row.
  const stillListed = pending.length > 0 || (!list?.final && (list?.rows || []).some(row => !row.done && reading.pending?.has(row.ref)));
  // A display-only answer: while this period waits for a debit of household
  // operating cash, recompute that same period with the undecided debit held. No row identity leaves the list.
  const cashDebit = row => row.amount > 0 && ['chequing-a', 'chequing-b'].includes(row.account);
  // Internal only: the same decided/missing/listed rows that determine the
  // save, with their existing amount, deduplicated by their own native ref.
  const waitingCashRows = list?.final ? [] : [...new Map([
    ...gone.filter(row => !past(row)), ...(list?.rows || []).filter(row => !row.done && reading.pending?.has(row.ref)),
    ...pending,
  ].filter(cashDebit).map(row => [row.ref, row])).values()];
  const waitsCashDebit = waitingCashRows.length > 0;
  return { waits: pending.length > 0 || unseen || waitsForMissing, stillListed, waitsForMissing, unseen, silent, waitsCashDebit, waitingCashRows,
    overdue: !list?.final && (pending.length > 0 || waitsForMissing || silent) && Forecast.financialDate(reading.checkedAt) > Forecast.addDays(period.end, OVERDUE_DAYS),
    without: gone.filter(past).map(row => row.ref) };
}

// Does a list still wait for a row, or did it?
// A qualified complete new reading of this exact ended period can prove
// its unresolved payments never posted there. Either the five delivered
// days were exhausted, or the same tracked reference is now proved posted
// later. This is period absence proof, not occurrence/payment identity.
function unpaidAfterWait(period, judgment, reading) {
  if (!period || !judgment?.known || judgment.waits || !reading?.windowStart
      || reading.windowStart > period.start) return false;
  const cash = row => row.amount > 0 && ['chequing-a','chequing-b'].includes(row.account) && inside(row.date, period);
  if ((judgment.list?.rows || []).some(row => cash(row) && judgment.without.includes(row.ref))) return true;
  return (judgment.list?.rows || []).some(row => row.done && cash(row)
    && (reading.posted || []).filter(posted => posted.ref === row.ref).length === 1
    && reading.posted.some(posted => posted.ref === row.ref && posted.account === row.account && posted.date > period.end));
}

function minimumAbsenceAfterFive(period, judgment, reading) {
  if (!period || !judgment?.known || judgment.waits || !reading?.windowStart || reading.windowStart > period.start) return false;
  // A minimum with no pending predecessor needs independently delivered days, not simply a seen period end or the wall clock. A stale, absent or newly missing account and a possible payment still pending cannot establish absence.
  const list = judgment.list, today = Forecast.financialDate(reading.checkedAt), delivered = list?.deliveryDays || {};
  // An account that never had a bank sync (a card kept by hand) is not counted; one that had it and lost it still stands against the proof.
  const counted = reading.synced instanceof Map ? [...reading.synced].filter(([account, day]) => day !== undefined || Object.hasOwn(delivered, account)) : [];
  if (!allDelivered(list) || counted.length === 0 || counted.length !== Object.keys(delivered).length) return false;
  if (counted.some(([account, day]) => day !== today || !Object.hasOwn(delivered, account))) return false;
  return true;
}

/* What the card rule must know of the card payments an ended period waits or waited for, as the list stands after this reading: one entry per row.
 *   listed: the bank still lists it as pending in that period (`by`: the row the page has).
 *   waited: it is no longer listed and not yet proved gone.
 *   later: the bank has dated the money after that period: the same reference, or one equal payment from the same account to the same card that was
 *     not there beside it. That period keeps the minimum it stood for; the rest is the later period's (test/lib/cards-one-rule/RULE.md, sentence 3).
 * One that posted in the period is read from its own row, and one proved gone is nothing: neither has an entry. Of a period that is saved only
 * `later` is still said, for a page that has not read the saved record yet: the record itself comes first. */
function cardWaits(lists, reading) {
  const cards = reading?.cards || [], used = new Set(), out = [];
  for (const list of (lists || []).filter(one => readable(one) && one.end < reading?.start)) {
    const rows = list.final ? list.cards || [] : list.rows, known = new Set(rows.map(row => row.ref));
    for (const row of [...rows].sort((a, b) => a.date.localeCompare(b.date) || (a.ref < b.ref ? -1 : 1))) {
      if (!row.to || !WEEKLY_AND_BILLS.includes(row.account) || row.date > list.end) continue;
      const entry = { end: list.end, date: row.date, account: row.account, cents: Math.round(row.amount * 100), ...row.to };
      const own = cards.filter(other => other.ref === row.ref);
      if (own.length === 1) {
        if (own[0].date > list.end) out.push({ ...entry, cents: Math.round(own[0].amount * 100), state: 'later' });
        else if (own[0].pending && !list.final) out.push({ ...entry, cents: Math.round(own[0].amount * 100), date: own[0].date, state: 'listed', by: own[0].id });
        continue;
      }
      if (own.length || row.done || reading.present?.has(row.ref)) continue;
      const copy = cards.filter(other => !other.pending && samePayment(row, other) && !known.has(other.ref) && !used.has(other.ref) && !separateRefs(row).includes(other.ref)
        && other.date >= row.date && other.date <= Forecast.addDays(row.date, COPY_DAYS)).sort((a, b) => a.date.localeCompare(b.date) || (a.ref < b.ref ? -1 : 1))[0];
      if (copy) { used.add(copy.ref); if (copy.date > list.end) out.push({ ...entry, state: 'later' }); continue; }
      if (!list.final && !(row.days?.length >= LIMIT_DAYS)) out.push({ ...entry, state: 'waited' });
    }
  }
  return out;
}

const undecided = list => !!list && !list.final && list.rows.some(row => !row.done);

// The list once its period is saved for good: what it was saved without, so that a later posting can be named.
const finish = list => (list.final ? list : { end: list.end, final: true, ...(list.rows.length && list.rows.every(row => row.done) ? { waited: true } : {}),
  ...(list.rows.some(row => row.to) ? { cards: list.rows.filter(row => row.to).map(({ ref, account, date, amount, to, done, separate }) => ({ ref, account, date, amount, to, ...(done ? { done } : {}), ...(separate ? { separate } : {}) })) } : {}),
  rows: list.rows.filter(row => !row.done).map(({ ref, account, date, amount, gone, possible }) => ({ ref, account, date, amount, gone, ...(possible === true ? { possible } : {}) })) });

// The two things the log says of it, as fixed codes.
const NOTES = Object.freeze({ overdue: 'history-closing-row-still-undecided', without: 'history-closing-saved-without-missing-row' });

module.exports = { LIMIT_DAYS, OVERDUE_DAYS, ENDED_PERIODS, KEPT_PERIODS, NOTES, openRows, openIn, listed, posted, cardRows, cardWaits, withoutPayeeSeals, pendingRefs, externalRefs, readable, join, advance, judge, cancelledRefs, unpaidAfterWait, minimumAbsenceAfterFive, undecided, finish };
