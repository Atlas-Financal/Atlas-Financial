'use strict';
/* A finished pay period is saved only when the bank has decided every row dated in it (#2781): one rule for every account Atlas follows and
 * every kind of row, money in and out, a purchase, a payment, a move between own accounts, pay. A list of kinds always missed one.
 *
 * The saved figure needs no matching: it counts posted rows, each in the period of its own date. This file only says how long to wait.
 *   A row still listed as pending keeps its period open, without a limit.
 *   It is decided when it has posted: under its own reference, which the bank's link keeps too, at any amount and date; or, without a link, as
 *   the only new posted row of the same account, bank text and amount up to 3 days later (the bounds of the two rules Atlas has: rule 17,
 *   OD-073 rank 3, and #1711), when it is also that row's only candidate. Never fuel. A doubt costs days, never money.
 *   A pending charge and its pending release are one hold that never was spending (Forecast.pendingHoldReleases).
 *   A row that is only missing may come back. It is waited for until its account has synced LIMIT_DAYS after the first whole reading without
 *   it. Then the period is saved without it, and the log and the kept list say so.
 * The list is kept with the picture (its openRows, beside the data that the page gets), so both saves and a restarted server know it. No text leaves here:
 * a row is its reference, account, date and a fingerprint. */
const Forecast = require('../public/forecast');

// The longest gap found between the last day a row was pending and the first its posted copy was listed, plus one day; never above 7. (5 until
// that number is there.)
const LIMIT_DAYS = 5;
const TWIN_DAYS = 3;
const MATCHED_DAYS = 45; // posted rows older than that are no open row's copy
// So long after the end of its period, a row that still holds it open is said in the log, so that somebody looks: one that is still listed as
// pending, or a missing one of an account that no longer syncs.
const OVERDUE_DAYS = 7;

const account = tx => tx.atlasAccountId || tx.account || null;
const inside = (date, period) => date >= period.start && date <= period.end;

// Every row of a packet that the bank has not decided. A split's header is counted through its parts; what is left of an authorization whose
// posting is linked (cardPendingExcess) is decided.
function openRows(packet) {
  const rows = Array.isArray(packet?.transactions) ? packet.transactions : [];
  const pending = rows.filter(tx => tx?.pending === true && tx.isGroup !== true && tx.cardPendingExcess !== true && Number(tx.amount) !== 0 && typeof tx.date === 'string');
  if (!pending.length) return pending;
  const released = Forecast.pendingHoldReleases(packet).legs;
  return pending.filter(tx => !released.has(String(tx.id)));
}
const openIn = (packet, period) => openRows(packet).filter(tx => inside(tx.date, period));

// Account, bank text and amount, for a row whose text says what it is; null for any other, which is never matched.
function fingerprint(tx) {
  const text = tx.eTransferDescriptor !== true && typeof tx.originalMerchant === 'string' ? tx.originalMerchant.trim() : '';
  if (!text || !account(tx) || tx.pendingPostedAmbiguous === true || tx.contradictoryEvidence === true) return null;
  return require('node:crypto').hash('sha256', JSON.stringify([account(tx), text, Math.round(Number(tx.amount) * 100)])).slice(0, 24);
}

// What a reading says: the rows it lists as open, and the posted ones an open row could have become.
function seen(data) {
  const packet = data.liveOverlay.currentPeriodActuals, tracked = tx => typeof tx?.coverageRef === 'string';
  const fuel = tx => Forecast.classifyCurrentPeriodTransaction(tx, data.plan, { packet, currentPeriodActuals: packet }).categoryId === 'fuel';
  const from = Forecast.addDays(packet.observationAsOf, -MATCHED_DAYS);
  return { open: openRows(packet).map(tx => ({ ref: tracked(tx) ? tx.coverageRef : null, account: account(tx), date: tx.date, key: fuel(tx) ? null : fingerprint(tx) })),
    posted: packet.transactions.filter(tx => tracked(tx) && tx.pending === false && tx.savingsPostingEvidence === 'posted' && tx.date >= from)
      .map(tx => ({ ref: tx.coverageRef, date: tx.date, key: fingerprint(tx) })).filter(tx => tx.key) };
}

// Two lists of one period: what the newer one says of a row stands.
function join(left, right) {
  if (!left || right?.final) return right || left;
  if (!right || left.final) return left;
  const [older, newer] = left.at > right.at ? [right, left] : [left, right], rows = new Map(older.rows.map(row => [row.ref, row]));
  for (const row of newer.rows) rows.set(row.ref, row);
  return { ...newer, seen: older.seen || newer.seen, rows: [...rows.values()] };
}

/* The list after one more reading (server-observation-memory closeReading). `whole`: the bank's list reaches back to the period's first day with
 * nothing cut short; only such a reading can say that a row is missing. */
function advance(list, reading, period) {
  if (list?.final || !reading?.rows || list?.at >= reading.checkedAt) return list || null;
  const rows = new Map((list?.rows || []).map(row => [row.ref, { ...row }])), open = reading.rows.open.filter(row => row.ref && inside(row.date, period));
  for (const row of open) {
    // A posted look-alike that was there when the row was first seen is another payment, not what became of it.
    const known = rows.get(row.ref), beside = known ? known.beside : reading.rows.posted.filter(tx => row.key && tx.key === row.key).map(tx => tx.ref);
    rows.set(row.ref, { ...row, beside });
  }
  const whole = !!reading.listStart && reading.listStart <= period.start;
  if (whole) {
    const listed = new Set(open.map(row => row.ref)), missing = [...rows.values()].filter(row => !row.done && !listed.has(row.ref));
    const fits = (row, tx) => row.key && tx.key === row.key && tx.date >= row.date && tx.date <= Forecast.addDays(row.date, TWIN_DAYS) && !row.beside.includes(tx.ref);
    const rivals = [...rows.values()].filter(row => !row.done);
    for (const row of missing) {
      const copies = reading.rows.posted.filter(tx => fits(row, tx));
      if (reading.present.has(row.ref) || (copies.length === 1 && rivals.filter(other => fits(other, copies[0])).length === 1)) row.done = true;
      else row.gone ??= reading.checkedAt;
    }
  }
  const day = Forecast.financialDate(reading.checkedAt), near = whole && day >= period.end && day <= Forecast.addDays(period.end, 1);
  return { end: period.end, at: reading.checkedAt, seen: list?.seen === true || near, rows: [...rows.values()] };
}

/* What the save of `period` must know, judged after the reading it would save: does it wait, does one row hold it for a long time, and
 * which rows is it saved without. No reading from the last day or payday: a row can have gone unseen, so it waits the limit from the end. */
function judge(list, reading, period) {
  const pending = reading.rows.open.filter(row => inside(row.date, period));
  const missing = (list?.rows || []).filter(row => !row.done && row.gone && !pending.some(open => open.ref === row.ref));
  const past = row => reading.synced.get(row.account) >= Forecast.addDays(Forecast.financialDate(row.gone), LIMIT_DAYS);
  const unseen = !list?.seen && reading.asOf <= Forecast.addDays(period.end, LIMIT_DAYS);
  return { waits: pending.length > 0 || unseen || missing.some(row => !past(row)), waitsForMissing: missing.some(row => !past(row)), unseen,
    overdue: !list?.final && (pending.length > 0 || missing.some(row => !past(row))) && Forecast.financialDate(reading.checkedAt) > Forecast.addDays(period.end, OVERDUE_DAYS),
    without: missing.filter(past).map(row => row.ref) };
}

// The list once its period is saved for good: only what it was saved without.
const finish = list => ({ end: list.end, final: true, rows: (list.rows || []).filter(row => !row.done && row.gone).map(({ ref, account: from, date, gone }) => ({ ref, account: from, date, gone })) });

// The two things the log says of it, as fixed codes.
const NOTES = Object.freeze({ overdue: 'history-closing-row-still-undecided', without: 'history-closing-saved-without-missing-row' });

module.exports = { LIMIT_DAYS, TWIN_DAYS, OVERDUE_DAYS, NOTES, openRows, openIn, seen, join, advance, judge, finish };
