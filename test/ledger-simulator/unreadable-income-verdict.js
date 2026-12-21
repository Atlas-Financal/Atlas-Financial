'use strict';

// #1724, the unreadable-income path: an income amount Forecast cannot read
// leaves the cash walk unknown, so no plan verdict was reached. Before this the
// plan still published "infeasible", named "protected principal", with no
// amount. Now the mode, holds and infeasible record are unknown and the reason
// is the scheduled-amount reason, as #1787 does for the pending twin. A readable
// income and a real shortage keep their verdicts. Invented household only.
const { withSimulatorCardEvidence } = require('../lib/invented-card-evidence');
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
const UNREADABLE = 'invented-unreadable';

async function observe({ income, billsBalance = 500, lateCost = false }) {
  const identity = { rules: [], billPaymentPayees: [] };
  const input = world([], { identity, edit(candidate) {
    candidate.payload.accounts[0].balance = billsBalance;
    for (const account of candidate.payload.accounts) account.last_fetch = candidate.asOf + 'T17:00:00Z';
    if (income !== undefined) for (const stream of candidate.data.plan.income) stream.amount = income;
    if (lateCost) {
      candidate.data.plan.defaults.targetBuffer = 20;
      candidate.data.plan.bills = [{ id: 'invented-cost', label: 'Invented cost', amount: 5000,
        frequency: 'once', date: '2026-11-15', confidence: 'confirmed', payingAccount: 'chequing-a' }];
    }
  } });
  assert.equal(input.identity, identity);
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  withSimulatorCardEvidence(data, Forecast);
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
  return { advice, shown, packet: packet.forecast.recommendation };
}

async function proveUnreadableIncomeVerdict() {
  const unreadable = await observe({ income: UNREADABLE });
  assert.equal(unreadable.advice.scheduledAmounts?.status, 'unavailable', 'Forecast cannot read the income amount');
  assert.deepEqual([unreadable.advice.mode, unreadable.advice.holds, unreadable.advice.infeasible, unreadable.advice.weekly],
    [null, null, null, null], 'an unreadable income cannot publish a plan verdict it never reached');
  assert.equal(unreadable.advice.weeklyReason, unreadable.advice.scheduledAmounts.reason, 'it says why instead');
  assert.deepEqual([unreadable.packet.mode, unreadable.packet.holds, unreadable.packet.infeasible, unreadable.packet.weekly],
    [null, null, null, null], 'the packet carries the same unknown verdict');
  // The Stack page prints no verdict it never reached: the unreadable income leaves the surplus unknown (a dash), never
  // a signed figure and never a plan-verdict phrase.
  assert.doesNotMatch(unreadable.shown, /INFEASIBLE|protected principal|Stay under this/, 'the page prints no verdict it never reached');
  assert.match(unreadable.shown, /Surplus after deductions\s+—/, 'the Stack surplus stays unknown');
  assert.doesNotMatch(unreadable.shown, /Surplus after deductions\s+[+−-]\s?\$/, 'with no signed figure');

  // Control: the same household with its income readable keeps its verdict.
  const readable = await observe({});
  assert.deepEqual([readable.advice.mode, readable.advice.holds, readable.advice.infeasible], ['normal', true, null]);
  assert.ok(Number.isFinite(readable.advice.weekly));
  assert.match(readable.shown, /Surplus after deductions\s+[+−-]\s?\$/, 'and the Stack surplus is a signed figure');

  // Control: a real shortage on a readable income is still infeasible, with its amount.
  const short = await observe({ billsBalance: 100, lateCost: true });
  assert.deepEqual([short.advice.mode, short.advice.holds, short.advice.weekly], ['infeasible', false, 0]);
  assert.ok(short.advice.infeasible.shortfall > 0, 'a reached verdict keeps its amount');
  assert.equal(short.packet.infeasible.shortfall, short.advice.infeasible.shortfall);
  return { unreadable: unreadable.advice.weeklyReason, shortfall: short.advice.infeasible.shortfall };
}

module.exports = { proveUnreadableIncomeVerdict };
