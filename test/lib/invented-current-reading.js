'use strict';
/* A complete invented current reading for a test world that calls Forecast directly.
 *
 * Amendment 3.3, decision 4: evidence that has not been identified gives no permission to spend, move or sweep money,
 * and marks no card minimum paid. With no reading of the household’s accounts there is no basis
 * for a weekly cap, spendable cash, the next opening or a sweep, so Forecast withholds them. A test whose subject is one of
 * those figures therefore has to say what the accounts read. This gives the world exactly that and nothing else: both
 * chequing accounts read on the as-of day at the plan's own opening amounts, a complete transaction window with no rows
 * unless the caller supplies them, and the invented zero-balance cards (owner ruling 2026-12-18, invented-card-evidence.js).
 * No figure here belongs to any household. */
const { recommendWithInventedCards } = require('./invented-card-evidence');

// The same opening cash, stated per account: a bare `amount` is all in the Bills account.
function withAccounts(plan, asOf) {
  const cash = plan.startingCash || {};
  if (!plan.opening) plan = { ...plan, opening: { asOf, representedEvents: [] } }; // an undated opening is dated on the reading
  if (Array.isArray(cash.breakdown)) return plan;
  return { ...plan, startingCash: { breakdown: [
    { id: 'chequing-a', label: 'Invented Bills', value: Number(cash.amount) || 0 },
    { id: 'chequing-b', label: 'Invented spending', value: 0 }] } };
}
function inventedObservedCash(plan, asOf) {
  return { complete: true, asOf, accounts: plan.startingCash.breakdown
    .filter(row => row.id === 'chequing-a' || row.id === 'chequing-b')
    .map(row => ({ id: row.id, value: row.value, evidenceDate: asOf })) };
}
function recommendWithCurrentReading(F, plan, asOf, opts = {}) {
  const read = withAccounts(plan, asOf);
  return recommendWithInventedCards(F, read, asOf, { observedCash: inventedObservedCash(read, asOf), ...opts });
}
module.exports = { withAccounts, inventedObservedCash, recommendWithCurrentReading };
