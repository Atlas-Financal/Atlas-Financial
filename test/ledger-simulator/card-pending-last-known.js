'use strict';

const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const Assistant = require('../../scripts/assistant-packet');
const { loadStackPage, stripMarkup } = require('../lib/budget-page-harness');

// #1727 item 1 (OD-045; lead ruling on #1727 7278152521). On the invented card-coverage world, the Travel card's
// pending turns unknown on the live day (a pending row that may already be the posted purchase, with no provider
// link). Before #1727 the consumer-debt series went blank on every mark. Now:
//   * nothing posted since the dated opening (the card's posted balance is the opening's own): the day-zero Consumer
//     debt reading is the last known one, posted plus the opening's pending, published beside the walk's mark
//     (consumerLastKnown, tagged estimated) with the card and the opening date. The Stack Budget page has no Consumer
//     debt tile and must not print that reading or any trust word. The walk's own consumer stays unknown, so the
//     phase verdict gives the base's answer (ChatGPT Stand-in, #1826);
//   * the purchase posted since the opening (posted moved): nothing carries, and the series stays unknown, so the
//     old pending can never be counted on top of the posted purchase it may be.
// Either way the card's own balance, room and over-limit stay unknown. Invented world only.
const CHARGE = 60;
const purchase = extra => ['card', CHARGE, null, 'purchase', extra];
const pending = { is_pending: true, status: 'pending' };

function loadInventedWorld() {
  const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
  const aggregate = require.resolve('../fixtures/card-coverage-aggregate-world');
  const modules = [registry, require.resolve('../fixtures/card-backfill-data'), aggregate];
  const previous = modules.map(id => [id, require.cache[id]]);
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

async function read(openingPosted) {
  const input = world([purchase(), purchase(pending)], { identity: { rules: [], billPaymentPayees: [] }, edit(c) {
    c.payload.accounts[3].balance = 400 + CHARGE;
    for (const account of c.payload.accounts) account.last_fetch = c.asOf + 'T17:00:00Z';
    c.data.debts.find(d => d.id === 'travelvisa').balance = openingPosted;
  } });
  const opening = input.data.plan.opening.asOf;
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  const card = data.debts.find(d => d.id === 'travelvisa');
  const walk = Forecast.projectDebts(data.plan, data.debts, Forecast.budgetAsOf(data), {});
  const periods = { asOf: input.asOf, periods: { ytd: { label: 'Invented', months: 6, spending: [] } } };
  const stack = await loadStackPage({ data, periods, Forecast });
  assert.equal(stack.status(), 'rendered', 'the Stack page renders over the live overlay');
  assert.deepEqual(stack.errors, [], 'no page boot errors');
  // Owner, 2026-12-10: a Credit row now prints the card's own published reported balance under its name. That is a different fact from
  // Forecast's last-known consumer reading checked below (the two are equal here only because the world has one card), so the row's
  // balance line is set aside; the reading must still appear nowhere else (a total, the waterfall, another figure).
  const shown =stripMarkup(stack.blockHtml('credit').replace(/<small class="stack-credit-bal[\s\S]*?<\/small>/g, '') + ' ' + stack.blockHtml('waterfall'));
  const packet = Assistant.buildPacket({ data, periods, questionsMarkdown: '', env: {}, now: input.payload.fetchedAt });
  assert.equal(Assistant.looksSanitized(packet), true);
  return { opening, card, walk, shown, packet };
}

async function proveCardPendingLastKnown() {
  // Nothing posted since the opening: the opening already held the posted purchase.
  const held = await read(400 + CHARGE);
  assert.equal(held.card.pendingUnknown, true, 'the card pending is unknown on the live day');
  assert.equal(held.card.pendingCarriedAsOf, held.opening, 'the overlay dates the last known pending');
  // Hand-derived: the world's one card, posted 400 + 60 = 460, plus the opening's known pending 0.
  assert.equal(held.walk.marks[0].consumerLastKnown, 460, '#1727: the day-zero reading is the last known one, 460');
  assert.equal(held.walk.marks[0].consumerLastKnownTrust, 'estimated', 'tagged estimated');
  assert.ok(held.walk.marks.every(m => m.consumer === null), 'the walk itself keeps consumer unknown on every mark');
  assert.ok(held.walk.marks.slice(1).every(m => !('consumerLastKnown' in m)), 'only day zero carries the reading');
  assert.equal(held.walk.trust, undefined, 'the walk keeps its own trust');
  assert.deepEqual(held.walk.carriedPending, [{ id: 'travelvisa', asOf: held.opening }], 'naming the card and its date');
  const travel = held.walk.marks[0].debts.find(d => d.id === 'travelvisa');
  assert.deepEqual([travel.balance, travel.available], [null, null], 'the card balance and room stay unknown');
  assertStackSilent(held);
  // Blocker (ChatGPT Stand-in, #1826 7279993115): the assistant trajectory and the phase verdict keep the base answer.
  assertBaseReaders(held, 'carried');

  // The purchase posted since the opening: the old pending may be that purchase, so nothing carries.
  const moved = await read(400);
  assert.equal(moved.card.pendingUnknown, true);
  assert.equal(moved.card.pendingCarriedAsOf, undefined, 'posted moved: nothing carries');
  assert.equal(moved.walk.marks[0].consumer, null, 'the consumer series stays unknown');
  assert.equal(moved.walk.carriedPending, undefined);
  assert.equal('consumerLastKnown' in moved.walk.marks[0], false);
  assertStackSilent(moved);
  assertBaseReaders(moved, 'moved');
}

// The Stack Budget page publishes no Consumer debt reading: the last-known figure (460) is Forecast's own mark and
// never appears on the page as a card balance or a total, and the page carries no trust word beside it.
function assertStackSilent(r) {
  assert.doesNotMatch(r.shown, /\$\s?460\b/, 'the last-known reading is not printed on the Stack page');
  assert.doesNotMatch(r.shown, /estimat|calculat|verif|Unknown/i, 'and the page carries no trust word');
}

function assertBaseReaders(r, label) {
  assert.ok(!JSON.stringify(r.packet).includes('consumerLastKnown'), label + ': the reading never reaches the packet');
}

module.exports = { proveCardPendingLastKnown };
