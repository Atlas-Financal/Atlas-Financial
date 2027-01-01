'use strict';

// What the page may show for a pay period that has ended, kept with the last clear picture (and saved with it):
//   readings  the period's Surplus as last read while it was open, with the day of that reading, for a period with no saved close, and
//             what it took off besides its Budget and bills (`beside`; `held` of it is in the household term), in cents. With money in it
//             that can still post in the next period or vanish: also which (`open`), and the same figures without it (`decided`);
//   reviews   the corrections to a saved close that were already proved (previous-budget-evidence.js);
//   reads     what the whole bank reads showed of it since then, one reading per period, so that a purchase that came in late (amendment
//             3.12) stays counted after a restart and when it drops out of the bank read. With what the cards had been paid back while a
//             close can still be waiting (server-observation-memory.js), for the close to show as it was then; and, for the period that
//             ended last, with its purchases (previous-budget-evidence.js), so that a restart goes on where the last run stopped.
// Display only: nothing here writes, replaces or outranks a saved close. Once the archive holds the correction
// itself, its figures no longer match a review's original and the page ignores the review.
const { isDeepStrictEqual } = require('node:util');
const Forecast = require('../public/forecast');
const { openIn } = require('./period-open-rows');
const Ready = require('./ready-answers');

const KEPT_PERIODS = 12;
const starting = rows => new Map((Array.isArray(rows) ? rows : []).map(row => [row.start, row]));
const newest = map => [...map.values()].sort((a, b) => (a.start < b.start ? -1 : 1)).slice(-KEPT_PERIODS);
// On payday the page already shows the new period while the bank's evidence may still be dated the day before.
const shownPeriod = data => Forecast.spendingCycle(data.plan, data.liveOverlay.paydayViewAsOf || Forecast.budgetAsOf(data));

// The last reading of the period while it was open: its Surplus for `readings`, and what every card had been paid back.
// `recommend`: Forecast, or the same question answered beforehand (ready-answers.js).
function lastReading(data, start, recommend = Ready.asked) {
  try {
    const asOf = Forecast.budgetAsOf(data), period = Forecast.spendingCycle(data.plan, asOf);
    if (!period || period.start >= start) return null;
    const cents = value => Math.round((value || 0) * 100);
    const read = from => {
      const view = recommend(from.plan, asOf, Forecast.budgetRecommendInputs(from))
        .payPeriodViews.find(row => row.role === 'active' && row.start === period.start), { surplus, credit } = view?.stackSummary || {};
      const amount = surplus?.amount, budget = surplus?.terms?.household;
      const unnamed = cents(surplus?.unassignedPayments), held = cents(budget) - cents(view?.budgetHold);
      return { credit, figures: Number.isFinite(amount) && Number.isFinite(budget) ? { amount, budget, unnamed,
        ...(Number.isFinite(surplus.terms.credit) && Number.isFinite(view.budgetHold) && held >= 0 ? { beside: cents(surplus.terms.credit) + unnamed + held, held } : {}) } : null };
    };
    const { credit, figures } = read(data), packet = data.liveOverlay.currentPeriodActuals, rows = packet?.transactions || [];
    // Money out only: what comes in later under a new row is not added to a kept reading.
    const open = figures ? openIn(packet, period).filter(row => row.amount > 0 && typeof row.coverageRef === 'string') : [];
    const decided = open.length ? read({ ...data, liveOverlay: { ...data.liveOverlay,
      currentPeriodActuals: { ...packet, transactions: rows.filter(row => !open.includes(row)) } } }).figures : null;
    return { start: period.start, at: data.liveOverlay.fetchedAt, back: { paid: credit?.totals?.rowTotals?.paid ?? null,
      rows: (credit?.lines || []).filter(line => line?.creditRow).map(line => [line.id, line.creditRow.paid]) },
    surplus: figures && { start: period.start, end: period.end, ...figures, asOf,
      ...(decided ? { open: open.map(row => row.coverageRef), decided } : {}) } };
  } catch (_) { return null; }
}

// The timer saves just after midnight, before the first read of the finished period. What a card had been paid back before payday, and still
// had in that read, it had at the save too: that stays, whatever the ledger does later (#2742). Of any other card, and of the total beside
// one, nothing is known for the moment of the save.
function unchanged(before, after) {
  const was = new Map(before.rows), rows = after.rows.map(([id, cents]) => [id, was.get(id) === cents ? cents : null]);
  return { paid: before.paid === after.paid && rows.every(([, cents]) => cents !== null) ? after.paid : null, rows };
}

// `prior`: the clear picture being replaced (same household). `budget`: the memory's previous-period proof after this read.
function carry(prior, data, budget, recommend) {
  const period = shownPeriod(data);
  if (!period) return null;
  const kept = prior?.data.liveOverlay?.closedPeriods;
  const readings = starting(kept?.readings), reviews = starting(kept?.reviews), reads = starting(kept?.reads);
  const last = prior && lastReading(prior.data, period.start, recommend);
  if (last?.surplus) readings.set(last.start, last.surplus);
  const held = budget && reviews.get(budget.start);
  // The proof that made a correction may also withdraw it. A proof begun later (after a restart) cannot.
  if (budget?.review) reviews.set(budget.start, budget.review);
  else if (held && held.originalReadAt === budget.base.checkedAt) reviews.delete(budget.start);
  if (budget?.whole) {
    const { start, end, whole: { ledger, read } } = budget, own = reads.get(start)?.list.at(-1);
    const { at, asOf, credit } = read, back = { paid: credit.paid, rows: credit.rows.map(([id, cents]) => [id, cents]) };
    const goes = own?.base === read.base, known = goes ? own.paid : last?.start === start && last.back.rows.length ? [{ at: last.at, back: unchanged(last.back, back) }] : [];
    // The first read after the end stands whatever its day: it may be the one that saves the period. A later one only while a close can still wait.
    const paid = known.length && (goes && asOf > Forecast.addDays(end, 3) || isDeepStrictEqual(known.at(-1).back, back)) ? known : [...known, { at, back }].slice(-20);
    for (const [day, row] of reads) reads.set(day, { ...row, list: row.list.map(({ ledger: purchases, seenCardCredits: listed, ...item }) => item) });
    reads.set(start, { start, end, list: [{ ...read, paid, ledger: [...ledger] }] });
  }
  // A server that began without its kept picture knows nothing of the periods before that one: its first whole read stands for them.
  for (const { start, end, read } of budget?.older || []) if (!reads.has(start)) reads.set(start, { start, end, list: [read] });
  return readings.size || reviews.size || reads.size ? { readings: newest(readings), reviews: newest(reviews), reads: newest(reads) } : null;
}

// A server that began without the saved picture (`earlier`: same household, same source) must not write less over it: what that one knows
// of finished periods goes on in `picture`, and one reading stays per period. For the period that ended last that is `followed`: this
// server's own read, following the saved one's purchases (previous-budget-evidence.js). Of an older period it is the saved one's.
function keepKnown(picture, earlier, followed) {
  if (!picture?.householdAccountId || picture.householdAccountId !== earlier?.householdAccountId
      || !isDeepStrictEqual(picture.context, earlier.context)) return;
  const { closedPeriods: kept, ...overlay } = picture.data.liveOverlay, theirs = earlier.data?.liveOverlay?.closedPeriods;
  const period = theirs && shownPeriod(picture.data), added = {};
  if (!period) return;
  for (const kind of ['readings', 'reviews', 'reads']) {
    const rows = starting(kept?.[kind]);
    for (const row of theirs[kind] || []) {
      const own = rows.get(row.start), mine = own?.list?.at(-1), saved = row.list?.at(-1), here = kind === 'reads' && followed?.start === row.start;
      if (row.end >= period.start || own && (kind !== 'reads' || mine.base === saved?.base || mine.ledger && !here)) continue;
      rows.set(row.start, here ? { ...row, list: [{ ...followed.read, paid: saved.paid, ledger: [...followed.ledger] }] } : row);
      added[kind] = rows;
    }
  }
  if (Object.keys(added).length) picture.data.liveOverlay = { ...overlay,
    closedPeriods: { ...kept, ...Object.fromEntries(Object.entries(added).map(([kind, rows]) => [kind, newest(rows)])) } };
}

// Will the picture that replaces this one ask for its last reading? `day`: today. On the period's last day the next may come after it.
function ending(data, day) {
  try {
    const { start, end } = Forecast.spendingCycle(data.plan, Forecast.budgetAsOf(data));
    return shownPeriod(data).start > start || day >= end;
  } catch (_) { return false; }
}

module.exports = { carry, keepKnown, lastReading, ending };
