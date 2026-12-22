'use strict';

// What the page may show for a pay period that has ended, kept with the last clear picture (and saved with it):
//   readings  the period's Surplus as last read on its own last day, for a period with no saved close;
//   reviews   the corrections to a saved close that were already proved (previous-budget-evidence.js).
// Display only: nothing here writes, replaces or outranks a saved close. Once the archive holds the correction
// itself, its figures no longer match a review's original and the page ignores the review.
const Forecast = require('../public/forecast');

const KEPT_PERIODS = 12;
const starting = rows => new Map((Array.isArray(rows) ? rows : []).map(row => [row.start, row]));
const newest = map => [...map.values()].sort((a, b) => (a.start < b.start ? -1 : 1)).slice(-KEPT_PERIODS);

function lastDayReading(data, start) {
  try {
    const asOf = Forecast.budgetAsOf(data), period = Forecast.spendingCycle(data.plan, asOf);
    // An earlier day's figure still counts bills and spending to come as if they would go to plan.
    if (!period || period.end !== asOf || period.start >= start) return null;
    const surplus = Forecast.recommend(data.plan, asOf, Forecast.budgetRecommendInputs(data))
      .payPeriodViews.find(view => view.role === 'active' && view.start === period.start)?.stackSummary?.surplus;
    const amount = surplus?.amount, budget = surplus?.terms?.household;
    return Number.isFinite(amount) && Number.isFinite(budget)
      ? { start: period.start, end: period.end, amount, budget, asOf } : null;
  } catch (_) { return null; }
}

// `prior`: the clear picture being replaced (same household). `budget`: the memory's previous-period proof after this read.
function carry(prior, data, budget) {
  // On payday the page already shows the new period while the bank's evidence may still be dated the day before.
  const period = Forecast.spendingCycle(data.plan, data.liveOverlay.paydayViewAsOf || Forecast.budgetAsOf(data));
  if (!period) return null;
  const kept = prior?.data.liveOverlay?.closedPeriods;
  const readings = starting(kept?.readings), reviews = starting(kept?.reviews);
  const reading = prior && lastDayReading(prior.data, period.start);
  if (reading) readings.set(reading.start, reading);
  const held = budget && reviews.get(budget.start);
  // The proof that made a correction may also withdraw it. A proof begun later (after a restart) cannot.
  if (budget?.review) reviews.set(budget.start, budget.review);
  else if (held && held.originalReadAt === budget.base.checkedAt) reviews.delete(budget.start);
  return readings.size || reviews.size ? { readings: newest(readings), reviews: newest(reviews) } : null;
}

module.exports = { carry };
