'use strict';

const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');

function inventedWorld(identity) {
  const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
  const aggregate = require.resolve('../fixtures/card-coverage-aggregate-world');
  const modules = [registry, require.resolve('../fixtures/card-backfill-data'), aggregate];
  const previous = modules.map(id => [id, require.cache[id]]);
  // The shared fixture imports a default registry even with an injected one.
  // Prevent the import from opening it, and leave the module cache as found.
  require.cache[registry] = { id: registry, loaded: true, exports: identity };
  try {
    return require(aggregate).world;
  } finally {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  }
}

async function proveCardHeldBudgetSpent() {
  const identity = { schema: 'atlas-provider-transaction-identity/v1', rules: [], billPaymentPayees: [] };
  const world = inventedWorld(identity);
  const periods = { monthly: [] };
  const posted = ['card', 60, null, 'purchase'];
  const unpaired = ['weekly', -20, null, 'cash'];
  const replacing = ['card', 60, null, 'purchase', { is_pending: true, status: 'pending' }];
  const make = (rows, held) => {
    const input = world(rows, { identity, edit(fixture) {
      fixture.payload.tags = [];
      fixture.payload.categories = [];
      fixture.payload.pendingCoverage.truncated = false;
      for (const account of fixture.payload.accounts) account.last_fetch = fixture.asOf + 'T17:00:00Z';
    } });
    const { data } = Live.fromObservation(input);
    // This is the production display-scope input for a complete source
    // observation, not a stub for card coverage, category or page rendering.
    if (held) data.liveOverlay.scopedCardRefresh = true;
    const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data),
      Forecast.budgetRecommendInputs(data, { periods }));
    const active = advice.payPeriodViews.find(row => row.role === 'active');
    const category = active.householdBudget.find(row => row.id === 'groceries');
    return { data, advice, active, category };
  };
  const clear = make([posted], false);
  assert.equal(clear.advice.cardPurchaseCoverage.status, 'ready');
  assert.equal(clear.category.spent, 60);
  // By hand: pay 1000, groceries plan 150, one posted card purchase of 60. Budget pot = max(150, 60) = 150 (3.7); the card holds max(purchases 60,
  // minimum 25) = 60, already inside the pot (3.8). So 90 is left in the row and Surplus = 1000 - 150 = 850.
  const SURPLUS = 850;
  assert.deepEqual([clear.category.hold, clear.category.remaining, clear.active.budgetHold, clear.active.stackSummary.surplus.amount],
    [150, 90, 150, SURPLUS], 'control: the plain world');

  const held = make([posted, unpaired], true);
  assert.equal(held.advice.sharedCardRefresh, true);
  assert.deepEqual(held.advice.cardPurchaseCoverage.issues,
    [{ code: 'coverage-payment-destination-unconfirmed' }]);
  assert.equal(held.category.spent, 60, 'destination hold is not uncertainty about the posted category spend');
  // 3.1-1 keep uncertainty local, 3.1-2 plan figures are not blanked by a cash question, 3.3 items 1-2 Surplus always a number
  // and a credit of unknown purpose is ignored: the unpaired credit changes none of the Budget, plan or Surplus figures, so each keeps its hand value.
  assert.equal(held.category.hold, 150);
  assert.equal(held.category.remaining, 90);
  assert.equal(held.active.budgetHold, 150);
  assert.equal(held.active.balanceAfterDeductions, null); // unchanged from the original: Balance After Deductions stays withheld beside the gap
  assert.equal(held.active.stackSummary.surplus.amount, SURPLUS, 'Surplus is still a number, and it is the right one');
  assert.equal(held.active.stackSummary.credit.totals.target.amount, null);
  assert.ok(held.active.stackSummary.credit.lines.every(line => line.cardActivityHold === true));
  assert.equal(held.advice.cardPurchaseCoverage.payments.length, 0, 'the anonymous payment still pays no card');
  const page = await loadStackPage({ data: held.data, periods });
  assert.equal(page.status(), 'rendered');
  const markup = page.blockHtml('cards');
  const start = markup.indexOf('budget:groceries');
  assert.ok(start > -1, 'the active Budget category is printed');
  assert.match(markup.slice(start, markup.indexOf('</li>', start)), /\$60(?:\.00)?\b/,
    'Stack prints the independently proved Spent');

  const mixed = make([posted, unpaired, replacing], true);
  assert.equal(mixed.advice.sharedCardRefresh, true);
  // Owner ruling Dec 17: an UNLINKED look-alike pending and posted purchase both count (a ledger-linked pair counts once at the
  // larger). Nothing here carries a link, so nothing is ambiguous: Spent 60 + 60 = 120, hold = max(plan 150, spent 120) = 150 (3.7).
  assert.deepEqual(mixed.advice.cardPurchaseCoverage.issues, [{ code: 'coverage-payment-destination-unconfirmed' }]);
  assert.equal(mixed.category.spent, 120, 'both unlinked look-alike purchases count');
  assert.equal(mixed.category.hold, 150);
  assert.equal(mixed.category.remaining, 30);
  assert.equal(mixed.active.budgetHold, 150);
  assert.equal(mixed.active.stackSummary.surplus.amount, SURPLUS, 'still inside the 150 pot');

  // The ledger's own links contradict each other: two posted purchases both name the same pending row. The ambiguity is still named. The two posted
  // purchases are real and the pending row is one of them, so Spent is 60 + 60 = 120: never 180 (counted again) and never 60 (one dropped).
  const link = (id, meta, more) => ['card', 60, null, 'purchase', { id, plaid_metadata: JSON.stringify(meta), ...more }];
  const contradicted = make([
    link(880001, { transaction_id: 'invented-1', pending_transaction_id: 'invented-pending' }),
    link(880003, { transaction_id: 'invented-3', pending_transaction_id: 'invented-pending' }),
    link(880002, { transaction_id: 'invented-pending' }, { is_pending: true, status: 'pending' }), unpaired], true);
  assert.ok(contradicted.advice.cardPurchaseCoverage.issues.some(row => row.code === 'coverage-replacement-ambiguous'),
    'contradictory links are still named as an ambiguous replacement');
  assert.equal(contradicted.category.spent, 120, 'each posted purchase once, the pending copy not again');
  assert.equal(contradicted.active.budgetHold, 150);
  const amount = contradicted.active.stackSummary.surplus.amount;
  assert.ok(typeof amount === 'number' && amount <= SURPLUS, 'Surplus stays a number and never reads higher than 850: ' + amount);
}

module.exports = { proveCardHeldBudgetSpent };
