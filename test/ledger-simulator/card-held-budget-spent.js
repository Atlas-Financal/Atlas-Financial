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

  const held = make([posted, unpaired], true);
  assert.equal(held.advice.sharedCardRefresh, true);
  assert.deepEqual(held.advice.cardPurchaseCoverage.issues,
    [{ code: 'coverage-payment-destination-unconfirmed' }]);
  assert.equal(held.category.spent, 60, 'destination hold is not uncertainty about the posted category spend');
  assert.equal(held.category.hold, null);
  assert.equal(held.category.remaining, null);
  assert.equal(held.active.budgetHold, null);
  assert.equal(held.active.balanceAfterDeductions, null);
  assert.equal(held.active.stackSummary.surplus.amount, null);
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
  assert.ok(mixed.advice.cardPurchaseCoverage.issues.some(row => row.code === 'coverage-replacement-ambiguous'));
  assert.equal(mixed.category.spent, null, 'purchase ambiguity still withholds category Spent');
  assert.equal(mixed.active.budgetHold, null);
}

module.exports = { proveCardHeldBudgetSpent };
