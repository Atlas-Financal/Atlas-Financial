'use strict';
/* A finished pay period is saved only when the bank has decided every row dated in it (#2781): one rule for every account Atlas follows and
 * every kind of row, money in and out, a purchase, a payment, a move between own accounts, pay. A list of kinds always missed one.
 *
 * The saved figure needs no matching: it counts posted rows, each in the period of its own date. This file only says how long to wait.
 *   A row still listed as pending keeps its period open, without a limit. A pending charge and its pending release are two such rows.
 *   It is decided when it has posted, at any amount and date: the same ledger row, or one that the bank itself links to it. An equal text and
 *   amount is no link: it can be another purchase, and the first one still posts.
 *   Any other row that is gone may come back. It is waited for until its account has delivered LIMIT_DAYS more days, one per day of its own
 *   sync, after the first whole reading without it. An account that delivers nothing keeps the period open.
 *   Then the period is saved without it. That is no proof: the list keeps which rows were undecided, and the log says so.
 * The list is kept with the picture (its openRows, beside the data that the page gets), so both saves and a restarted server know it. */
const Forecast = require('../public/forecast');

// The longest gap found between the first day a pending row is gone and the day its posted copy is listed, plus one day; never above 7. (5
// until that number is there.)
const LIMIT_DAYS = 5;
// So long after the end of its period, a row that still holds it open is said in the log, so that somebody looks: one that is still listed as
// pending, or a missing one of an account that no longer delivers.
const OVERDUE_DAYS = 7;
// So many finished periods keep what they were saved without.
const KEPT_PERIODS = 26;

const inside = (date, period) => date >= period.start && date <= period.end;

// Every row of a packet that the bank has not decided. A split's header is counted through its parts; what is left of an authorization whose
// posting the bank has linked (cardPendingExcess) is decided.
function openRows(packet) {
  return (Array.isArray(packet?.transactions) ? packet.transactions : []).filter(tx => tx?.pending === true && tx.isGroup !== true
    && tx.cardPendingExcess !== true && Number(tx.amount) !== 0 && typeof tx.date === 'string');
}
const openIn = (packet, period) => openRows(packet).filter(tx => inside(tx.date, period));

// The open rows of a reading, for the list.
const listed = data => openRows(data.liveOverlay.currentPeriodActuals).map(tx => ({ ref: typeof tx.coverageRef === 'string' ? tx.coverageRef : null,
  account: tx.atlasAccountId || tx.account || null, date: tx.date, amount: Number(tx.amount) }));

// Days on which an account delivered, after the day the wait began: each once.
const counted = (since, ...days) => [...new Set(days.flat())].filter(day => day > since).sort().slice(0, LIMIT_DAYS);
const least = values => values.reduce((a, b) => (a < b ? a : b));

// One row as two servers know it: what was seen last stands, and days that either has counted are counted.
function joinRow(a, b) {
  const [older, newer] = a.listed > b.listed ? [b, a] : [a, b], { ref, account, date, amount, listed: at } = newer;
  const done = [older.done, newer.done].filter(time => time > at), gone = [older, newer].filter(row => row.gone > at);
  const row = { ref, account, date, amount, listed: at };
  if (done.length) row.done = least(done);
  else if (gone.length) Object.assign(row, { gone: least(gone.map(item => item.gone)), since: least(gone.map(item => item.since)) },
    { days: counted(least(gone.map(item => item.since)), ...gone.map(item => item.days)) });
  return row;
}
// Two lists of one period.
function join(left, right) {
  if (!left || right?.final) return right || left;
  if (!right || left.final) return left;
  const rows = new Map(left.rows.map(row => [row.ref, row])), since = [left.since, right.since].filter(Boolean);
  for (const row of right.rows) rows.set(row.ref, rows.has(row.ref) ? joinRow(rows.get(row.ref), row) : row);
  return { end: left.end, at: left.at > right.at ? left.at : right.at, ...(left.seen || right.seen ? { seen: true }
    : since.length ? { since: least(since), days: counted(least(since), left.days || [], right.days || []) } : {}), rows: [...rows.values()] };
}

/* The list after one more reading (server-observation-memory closeReading). `whole`: the bank's list reaches back to the period's first day with
 * nothing cut short; only such a reading can say that a row is missing, and only for an account that has delivered. A reading that is already
 * in the list changes nothing, but a row that only the other server knew is judged by it too. */
function advance(list, reading, period) {
  if (list?.final || !reading?.rows) return list || null;
  const at = reading.checkedAt, rows = new Map((list?.rows || []).map(row => [row.ref, row]));
  const open = reading.rows.filter(row => row.ref && inside(row.date, period)), here = new Set(open.map(row => row.ref));
  const learn = row => rows.set(row.ref, rows.has(row.ref) ? joinRow(rows.get(row.ref), row) : row);
  for (const row of open) learn({ ...row, listed: at });
  const next = { end: period.end, at: list?.at > at ? list.at : at, ...(list?.seen ? { seen: true } : list?.since ? { since: list.since, days: list.days } : {}) };
  if (reading.listStart && reading.listStart <= period.start) {
    for (const { ref, account, date, amount, listed: last, gone } of [...rows.values()]) {
      const day = reading.synced.get(account), row = { ref, account, date, amount, listed: last };
      if (here.has(ref) || last >= at) continue;
      if (reading.present.has(ref)) learn({ ...row, done: at });
      else if (day) learn({ ...row, gone: at, since: day, days: gone ? [day] : [] });
    }
    // Read on its last day or on payday: nothing can have gone unseen. If not, the wait is for every account that delivers.
    const today = Forecast.financialDate(at), delivered = [...reading.synced.values()].filter(day => day !== undefined);
    if (today >= period.end && today <= Forecast.addDays(period.end, 1)) { next.seen = true; delete next.since; delete next.days; }
    else if (!next.seen && today > period.end && delivered.length && delivered.every(Boolean)) {
      const day = least(delivered), since = next.since ? least([next.since, day]) : day;
      Object.assign(next, { since, days: counted(since, next.days || [], next.since || day, day) });
    }
  }
  return { ...next, rows: [...rows.values()] };
}

/* What the save of `period` must know, judged after the reading it would save: does it wait, does one row hold it for a long time, and
 * which rows is it saved without. */
function judge(list, reading, period) {
  const pending = reading.rows.filter(row => inside(row.date, period)), here = new Set(pending.map(row => row.ref));
  const gone = list?.final ? [] : (list?.rows || []).filter(row => !row.done && !here.has(row.ref)), past = row => row.days?.length >= LIMIT_DAYS;
  const waitsForMissing = gone.some(row => !past(row)), unseen = !list?.final && !list?.seen && !past(list || {});
  return { waits: pending.length > 0 || unseen || waitsForMissing, waitsForMissing, unseen,
    overdue: !list?.final && (pending.length > 0 || waitsForMissing) && Forecast.financialDate(reading.checkedAt) > Forecast.addDays(period.end, OVERDUE_DAYS),
    without: gone.filter(past).map(row => row.ref) };
}

// Does a list still wait for a row, or did it?
const undecided = list => !!list && !list.final && list.rows.some(row => !row.done);

// The list once its period is saved for good: what it was saved without, so that a later posting can be named.
const finish = list => (list.final ? list : { end: list.end, final: true,
  rows: list.rows.filter(row => !row.done).map(({ ref, account, date, amount, gone }) => ({ ref, account, date, amount, gone })) });

// The two things the log says of it, as fixed codes.
const NOTES = Object.freeze({ overdue: 'history-closing-row-still-undecided', without: 'history-closing-saved-without-missing-row' });

module.exports = { LIMIT_DAYS, OVERDUE_DAYS, KEPT_PERIODS, NOTES, openRows, openIn, listed, join, advance, judge, undecided, finish };
