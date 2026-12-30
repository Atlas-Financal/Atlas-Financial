'use strict';

// What the page may show for a pay period that has ended, kept with the last clear picture (and saved with it):
//   readings  the period's Surplus as last read while it was open, with the day of that reading, for a period with no saved close. With
//             money in it that can still post in the next period or vanish: also which (`open`), and what it was without (`decided`);
//   reviews   the corrections to a saved close that were already proved (previous-budget-evidence.js);
//   reads     what the whole bank reads showed of it since then, one reading per period, so that a purchase that came in late (amendment
//             3.12) stays counted after a restart and when it drops out of the bank read. With what the cards had been paid back while a
//             close can still be waiting (server-observation-memory.js), for the close to show as it was then; and, for the period that
//             ended last, with its purchases (previous-budget-evidence.js), so that a restart goes on where the last run stopped.
// Display only: nothing here writes, replaces or outranks a saved close. Once the archive holds the correction
// itself, its figures no longer match a review's original and the page ignores the review.
const { isDeepStrictEqual } = require('node:util');
const Forecast = require('../public/forecast');
const pendingCloseTransfer = require('./closing-pending-transfer');

const KEPT_PERIODS = 12;
const starting = rows => new Map((Array.isArray(rows) ? rows : []).map(row => [row.start, row]));
const newest = map => [...map.values()].sort((a, b) => (a.start < b.start ? -1 : 1)).slice(-KEPT_PERIODS);
// On payday the page already shows the new period while the bank's evidence may still be dated the day before.
const shownPeriod = data => Forecast.spendingCycle(data.plan, data.liveOverlay.paydayViewAsOf || Forecast.budgetAsOf(data));

function lastReading(data, start) {
  try {
    const asOf = Forecast.budgetAsOf(data), period = Forecast.spendingCycle(data.plan, asOf);
    if (!period || period.start >= start) return null;
    const figures = read => {
      const surplus = Forecast.recommend(read.plan, asOf, Forecast.budgetRecommendInputs(read))
        .payPeriodViews.find(view => view.role === 'active' && view.start === period.start)?.stackSummary?.surplus;
      const amount = surplus?.amount, budget = surplus?.terms?.household;
      return Number.isFinite(amount) && Number.isFinite(budget) ? { amount, budget, unnamed: Math.round((surplus.unassignedPayments || 0) * 100) } : null;
    };
    const shown = figures(data), packet = data.liveOverlay.currentPeriodActuals, rows = packet?.transactions || [];
    if (!shown) return null;
    const open = rows.filter(row => pendingCloseTransfer(row) && row.date >= period.start && row.date <= period.end && typeof row.coverageRef === 'string');
    const without = open.length ? figures({ ...data, liveOverlay: { ...data.liveOverlay,
      currentPeriodActuals: { ...packet, transactions: rows.filter(row => !open.includes(row)) } } }) : null;
    return { start: period.start, end: period.end, amount: shown.amount, budget: shown.budget, asOf, unnamed: shown.unnamed,
      ...(without ? { open: open.map(row => row.coverageRef), decided: { amount: without.amount, budget: without.budget } } : {}) };
  } catch (_) { return null; }
}

// `prior`: the clear picture being replaced (same household). `budget`: the memory's previous-period proof after this read.
function carry(prior, data, budget) {
  const period = shownPeriod(data);
  if (!period) return null;
  const kept = prior?.data.liveOverlay?.closedPeriods;
  const readings = starting(kept?.readings), reviews = starting(kept?.reviews), reads = starting(kept?.reads);
  const reading = prior && lastReading(prior.data, period.start);
  if (reading) readings.set(reading.start, reading);
  const held = budget && reviews.get(budget.start);
  // The proof that made a correction may also withdraw it. A proof begun later (after a restart) cannot.
  if (budget?.review) reviews.set(budget.start, budget.review);
  else if (held && held.originalReadAt === budget.base.checkedAt) reviews.delete(budget.start);
  if (budget?.whole) {
    const { start, end, whole: { ledger, read } } = budget, own = reads.get(start)?.list.at(-1);
    const known = own?.base === read.base ? own.paid : [], { at, asOf, credit } = read;
    const back = { paid: credit.paid, rows: credit.rows.map(([id, cents]) => [id, cents]) };
    const paid = known.length && (asOf > Forecast.addDays(end, 3) || isDeepStrictEqual(known.at(-1).back, back)) ? known : [...known, { at, back }].slice(-20);
    for (const [day, row] of reads) reads.set(day, { ...row, list: row.list.map(({ ledger: purchases, ...item }) => item) });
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

module.exports = { carry, keepKnown };
