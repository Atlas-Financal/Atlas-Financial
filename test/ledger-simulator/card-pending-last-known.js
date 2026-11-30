'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const Assistant = require('../../scripts/assistant-packet');
const { capturePages } = require('../../scripts/figures-page-capture');

// #1727 item 1 (OD-045; lead ruling on #1727 7278152521). On the invented card-coverage world, the Travel card's
// pending turns unknown on the live day (a pending row that may already be the posted purchase, with no provider
// link). Before #1727 the consumer-debt series went blank on every mark. Now:
//   * nothing posted since the dated opening (the card's posted balance is the opening's own): the day-zero Consumer
//     debt reading is the last known one, posted plus the opening's pending, published beside the walk's mark
//     (consumerLastKnown, tagged estimated) with the card and the opening date, and the Plan page's Consumer debt
//     tile shows it with "<card> pending as of <date>", no trust word. The walk's own consumer stays unknown, so the
//     assistant packet's trajectory and the phase verdict give the base's answer (ChatGPT Stand-in, #1826);
//   * the purchase posted since the opening (posted moved): nothing carries, and the series stays unknown, so the
//     old pending can never be counted on top of the posted purchase it may be.
// Either way the card's own balance, room and over-limit stay unknown. Invented world only.
const ROOT = path.join(__dirname, '..', '..');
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

function read(openingPosted) {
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
  const { runs: [page] } = capturePages(data, periods, ROOT, { instrument: false, recordHtml: true });
  assert.deepEqual(page.loadErrors, []);
  const tiles = String(page.states[0].html['snapshot-tiles'] || '');
  const tile = tiles.slice(tiles.indexOf('Consumer debt'), tiles.indexOf('Consumer debt') + 400).replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ').trim();
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data));
  const phases = Forecast.planPhases(data.plan, advice, walk, {});
  const packet = Assistant.buildPacket({ data, periods, questionsMarkdown: '', env: {}, now: input.payload.fetchedAt });
  assert.equal(Assistant.looksSanitized(packet), true);
  return { opening, card, walk, tile, phases, packet };
}

function proveCardPendingLastKnown() {
  // Nothing posted since the opening: the opening already held the posted purchase.
  const held = read(400 + CHARGE);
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
  assert.match(held.tile, /pending as of/, 'the Plan tile names the pending date');
  assert.doesNotMatch(held.tile, /estimat|calculat|verif|Unknown/i, 'with no trust word, and not Unknown');
  // Blocker (ChatGPT Stand-in, #1826 7279993115): the assistant trajectory and the phase verdict keep the base answer.
  assertBaseReaders(held, 'carried');

  // The purchase posted since the opening: the old pending may be that purchase, so nothing carries.
  const moved = read(400);
  assert.equal(moved.card.pendingUnknown, true);
  assert.equal(moved.card.pendingCarriedAsOf, undefined, 'posted moved: nothing carries');
  assert.equal(moved.walk.marks[0].consumer, null, 'the consumer series stays unknown');
  assert.equal(moved.walk.carriedPending, undefined);
  assert.equal('consumerLastKnown' in moved.walk.marks[0], false);
  assert.match(moved.tile, /Unknown|unavailable/);
  assertBaseReaders(moved, 'moved');
}

function assertBaseReaders(r, label) {
  const months = r.packet.planning && r.packet.planning.trajectory && r.packet.planning.trajectory.months;
  if (label === 'carried') assert.ok(Array.isArray(months) && months.length, label + ': the assistant packet has its trajectory months');
  assert.ok((months || []).every(m => !m.debt || !('consumer' in m.debt)), label + ': no consumer in the assistant trajectory');
  assert.ok(!JSON.stringify(r.packet).includes('consumerLastKnown'), label + ': the reading never reaches the packet');
  const late = (r.phases.phases || []).find(p => p.rangeId === '61-90');
  assert.ok(late, label + ': the 61-90 phase is published');
  assert.equal(late.id, 'consumerUnknown', label + ': the phase verdict stays consumerUnknown');
}

module.exports = { proveCardPendingLastKnown };
