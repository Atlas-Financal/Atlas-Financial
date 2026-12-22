'use strict';

// Rule: "The Budget is one pot: deduct the larger of total budgeted and total spent." An unexpected purchase on a card with no feed is
// spending inside that pot, never a second deduction on the Credit line. Interest on such a card is not Budget spending (#2126): it
// still comes off in full, through the card.
// Invented household, in cents. Pot 48139, already spent 1033, so 47106 is unused. Surplus with nothing extra: 163206.
//   A 12.34 purchase fits the unused room: 163206. A 600.00 purchase is 60000 - 47106 = 12894 over it: 163206 - 12894 = 150312.
//   12.34 of interest: 163206 - 1234 = 161972. 600.00 of interest: 163206 - 60000 = 103206.
//   300.00 of each: the purchase fits the room, the interest comes off in full: 163206 - 30000 = 133206.
const assert = require('node:assert/strict');
const { world } = require('./household');
const { observation } = require('./replay');
const F = require('../../public/forecast');
const SEED = 73, DAY = 3;
const interest = cents => ({ id: 775001, key: 'manual', cents, payee: 'Interest charged', label: 'Uncategorized' });
const purchase = cents => ({ id: 775002, key: 'manual', cents, payee: 'Invented merchant' });

async function surplus(rows) {
  const shaped = rows.map(row => ({ ...row, when: DAY, sync: DAY }));
  const event = { start: DAY, rows: shaped, entries: shaped.map(({ id, key, cents }) => ({ id, key, cents, day: DAY })) };
  const { data } = await observation(SEED, DAY, [event], undefined, world(SEED, DAY, [event]));
  const advice = F.recommend(data.plan, data.meta.asOf, F.budgetRecommendInputs(data, { periods: [], settlementEvidence: null }));
  return Math.round(advice.payPeriodViews.find(view => view.role === 'active').stackSummary.surplus.amount * 100);
}

async function proveNoFeedPurchaseInsidePot() {
  for (const [name, rows, expected] of [
    ['nothing extra', [], 163206],
    ['a 12.34 purchase', [purchase(1234)], 163206],
    ['a 600.00 purchase', [purchase(60000)], 150312],
    ['12.34 of interest', [interest(1234)], 161972],
    ['600.00 of interest', [interest(60000)], 103206],
    ['300.00 of each', [interest(30000), purchase(30000)], 133206],
  ]) assert.equal(await surplus(rows), expected, name);
}

module.exports = { proveNoFeedPurchaseInsidePot };
