'use strict';

const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const Assistant = require('../../scripts/assistant-packet');
const { loadStackPage, stripMarkup } = require('../lib/budget-page-harness');

function loadInventedWorld() {
  const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
  const aggregate = require.resolve('../fixtures/card-coverage-aggregate-world');
  const modules = [registry, require.resolve('../fixtures/card-backfill-data'), aggregate];
  const previous = modules.map(id => [id, require.cache[id]]);
  // The shared fixture captures its default when loaded. Supply an invented
  // registry without letting the simulator read it or change later fixtures.
  require.cache[registry] = { id: registry, loaded: true, exports: { rules: [], billPaymentPayees: [] } };
  try {
    return require(aggregate).world;
  } finally {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  }
}

const world = loadInventedWorld();
const CHARGE = 60;
const MINIMUM = 25;
const purchase = extra => ['card', CHARGE, null, 'purchase', extra];
const pending = { is_pending: true, status: 'pending' };

async function observe(rows, billsBalance, lateCost = false) {
  const identity = { rules: [], billPaymentPayees: [] };
  const input = world(rows, { identity, edit(candidate) {
    candidate.payload.accounts[0].balance = billsBalance;
    // The opening issuer stock contains only the posted debit in these cases.
    candidate.payload.accounts[3].balance = 400 + CHARGE;
    for (const account of candidate.payload.accounts) account.last_fetch = candidate.asOf + 'T17:00:00Z';
    if (lateCost) {
      candidate.data.plan.defaults.targetBuffer = 20;
      candidate.data.plan.bills = [{ id: 'invented-cost', label: 'Invented cost', amount: 5000,
        frequency: 'once', date: '2026-11-15', confidence: 'confirmed', payingAccount: 'chequing-a' }];
    }
  } });
  assert.equal(input.identity, identity);
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  // Dec 18 card evidence ruling. Keep the unresolved pair on its own card.
  require('../lib/invented-card-evidence').withSimulatorCardEvidence(data, Forecast);
  const advice = Forecast.recommend(data.plan, input.asOf,
    Forecast.budgetRecommendInputs(data, { periods: [], settlementEvidence: null }));
  const periods = { asOf: input.asOf, periods: {
    ytd: { label: 'Invented', months: 6, spending: [{ label: 'Groceries', total: 1800 }] },
  } };
  const stack = await loadStackPage({ data, periods, Forecast });
  assert.equal(stack.status(), 'rendered', 'the Stack page renders over the observation');
  assert.deepEqual(stack.errors, [], 'no page boot errors');
  const packet = Assistant.buildPacket({ data, periods, questionsMarkdown: '', env: {}, now: input.payload.fetchedAt });
  const shown = stripMarkup(['waterfall', 'cards', 'credit'].map(name => stack.blockHtml(name)).join(' '));
  return { advice, shown, cards: stack.blockHtml('cards'), packet: packet.forecast.recommendation };
}

async function provePendingTwinVerdict() {
  const billsBalance = 500;
  const twin = await observe([purchase(), purchase(pending)], billsBalance);
  // RE-POINT (HANDB1; TL ruling "both count", lane A): the unlinked pending twin is a second known purchase, not a
  // replacement ambiguity, so there is no estimate basis; both charges are reserved (60 + 60 = 120).
  // Old expectation: estimateBasis 'card-purchase-replacement-unresolved'.
  assert.equal(twin.advice.cardPurchaseCoverage.estimateBasis, undefined, 'both count: no replacement ambiguity');
  assert.equal(twin.advice.cardPurchaseCoverage.reservedCash, 2 * CHARGE);
  assert.ok(billsBalance - MINIMUM > 2 * CHARGE, 'today can fund even both possible charges');
  // RE-POINT (HANDB1; "both count"): the twin is evaluated with both charges counted, the cautious resolution. Today funds
  // both (500 - 25 > 120, asserted above), so the plan holds: mode normal, holds true, no infeasibility.
  // Old expectation: [null, null, null, null] ('an unevaluated twin cannot publish a negative plan verdict').
  assert.deepEqual([twin.advice.mode, twin.advice.holds, twin.advice.infeasible], ['normal', true, null],
    'both count: the twin is evaluated and the plan holds');
  assert.ok(Number.isFinite(twin.advice.weekly), 'a weekly figure is published');
  assert.deepEqual([twin.packet.mode, twin.packet.holds, twin.packet.infeasible, twin.packet.weekly],
    [twin.advice.mode, twin.advice.holds, twin.advice.infeasible, twin.advice.weekly], 'the packet carries the same verdict');
  // Amendment 3.3 L2, H26: a check that cannot run prints nothing.
  const neutralMarkers = [...twin.cards.matchAll(/<span[^>]+data-shortfall-unavailable[^>]*>([^<]*)<\/span>/g)];
  assert.deepEqual(neutralMarkers.map(marker => marker[1]), []);
  assert.doesNotMatch(twin.shown,
    /INFEASIBLE|Stay under this|Payday check|Payday shortfall reported/);

  for (const rows of [
    [purchase()],
    [purchase({ ...pending, plaid_metadata: { transaction_id: 'invented-pending' } }),
      purchase({ plaid_metadata: { transaction_id: 'invented-posted', pending_transaction_id: 'invented-pending' } })],
  ]) {
    const qualified = await observe(rows, billsBalance);
    assert.equal(qualified.advice.cardPurchaseCoverage.reservedCash, CHARGE);
    assert.deepEqual([qualified.advice.mode, qualified.advice.holds, qualified.advice.infeasible], ['normal', true, null]);
    assert.ok(Number.isFinite(qualified.advice.weekly));
    // RE-POINT (HANDB1): never high: counting both charges never publishes a larger weekly figure than one purchase.
    assert.ok(twin.advice.weekly <= qualified.advice.weekly, 'both count never publishes a larger weekly figure than one purchase');
  }

  const reached = await observe([purchase()], 100, true);
  const gap = 20 + CHARGE - (100 - MINIMUM + 4 * 1000 - 5000);
  assert.deepEqual([reached.advice.mode, reached.advice.holds, reached.advice.weekly], ['infeasible', false, 0]);
  assert.equal(reached.advice.infeasible.shortfall, gap);
  assert.equal(reached.packet.infeasible.shortfall, gap);

  const mixed = await observe([purchase(), purchase(pending)], billsBalance, true);
  // RE-POINT (HANDB1; "both count"), old 'card-purchase-replacement-unresolved'. Hand: shortfall = buffer 20 + both
  // charges 120 - (500 - 25 + 4 x 1000 - 5000) = 140 + 525 = 665.
  assert.equal(mixed.advice.cardPurchaseCoverage.estimateBasis, undefined, 'both count: no replacement ambiguity');
  assert.equal(mixed.advice.infeasible.shortfall, 20 + 2 * CHARGE - (billsBalance - MINIMUM + 4 * 1000 - 5000));
  assert.ok(billsBalance - MINIMUM + 4 * 1000 < 5000, 'the later bill is short even with no card reserve');
  assert.deepEqual([mixed.advice.mode, mixed.advice.holds], ['infeasible', false],
    'a separate measured failure keeps its verdict when the twin is also unresolved');
}

module.exports = { provePendingTwinVerdict };
