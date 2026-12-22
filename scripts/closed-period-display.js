'use strict';

// What the page may show for a pay period that has ended, kept with the last clear picture (and saved with it):
//   readings  the period's Surplus as last read while it was open, with the day of that reading, for a period with no saved close;
//   reviews   the corrections to a saved close that were already proved (previous-budget-evidence.js);
//   reads     what the whole bank read showed of it since then, the newest of each run of the server, so that a purchase that came in late
//             (amendment 3.12) stays counted after a restart and when it drops out of the bank read. Each with what the cards had been
//             paid back while a close can still be waiting (server-observation-memory.js), for the close to show as it was then.
// Display only: nothing here writes, replaces or outranks a saved close. Once the archive holds the correction
// itself, its figures no longer match a review's original and the page ignores the review.
const { isDeepStrictEqual } = require('node:util');
const Forecast = require('../public/forecast');

const KEPT_PERIODS = 12;
const starting = rows => new Map((Array.isArray(rows) ? rows : []).map(row => [row.start, row]));
const newest = map => [...map.values()].sort((a, b) => (a.start < b.start ? -1 : 1)).slice(-KEPT_PERIODS);

function lastReading(data, start) {
  try {
    const asOf = Forecast.budgetAsOf(data), period = Forecast.spendingCycle(data.plan, asOf);
    if (!period || period.start >= start) return null;
    const surplus = Forecast.recommend(data.plan, asOf, Forecast.budgetRecommendInputs(data))
      .payPeriodViews.find(view => view.role === 'active' && view.start === period.start)?.stackSummary?.surplus;
    const amount = surplus?.amount, budget = surplus?.terms?.household;
    return Number.isFinite(amount) && Number.isFinite(budget)
      ? { start: period.start, end: period.end, amount, budget, asOf, unnamed: Math.round((surplus.unassignedPayments || 0) * 100) } : null;
  } catch (_) { return null; }
}

// `prior`: the clear picture being replaced (same household). `budget`: the memory's previous-period proof after this read.
function carry(prior, data, budget) {
  // On payday the page already shows the new period while the bank's evidence may still be dated the day before.
  const period = Forecast.spendingCycle(data.plan, data.liveOverlay.paydayViewAsOf || Forecast.budgetAsOf(data));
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
    const { start, end, whole: { read } } = budget, list = reads.get(start)?.list || [];
    const own = list.find(row => row.base === read.base), known = own?.paid || [], { base, at, asOf, credit } = read, last = list.at(-1);
    const back = { paid: credit.paid, rows: credit.rows.map(([id, cents]) => [id, cents]) };
    const paid = known.length && (asOf > Forecast.addDays(end, 3) || isDeepStrictEqual(known.at(-1).back, back)) ? known : [...known, { at, back }];
    // A new run of the server that shows nothing new adds nothing.
    if (own || !last || !isDeepStrictEqual({ ...read, paid: last.paid }, { ...last, base, at, asOf }))
      reads.set(start, { start, end, list: [...list.filter(row => row.base !== base), { ...read, paid }] });
  }
  return readings.size || reviews.size || reads.size ? { readings: newest(readings), reviews: newest(reviews), reads: newest(reads) } : null;
}

module.exports = { carry };
