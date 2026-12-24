'use strict';

const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const Assistant = require('../../scripts/assistant-packet');
const { loadStackPage, stripMarkup } = require('../lib/budget-page-harness');

// #1727 item 1 (OD-045), superseded for this world by the TL "both count" ruling (lane A; amendment 3.3 dispositions:
// unlinked look-alikes stay separate). On the invented card-coverage world, the Travel card has a posted 60 and an
// unlinked pending 60 on the same day (no provider link). Under "both count" the pending row is a separate known
// purchase, so the card's pending is known on the live day and nothing is carried, whether or not the posted purchase
// moved since the dated opening. Hand values (HANDA1 3a): posted 400 + 60 = 460, plus the known pending 60 = 520;
// room 2000 - 520 = 1480. No last-known reading is published, and the Stack Budget page still prints no last-known
// figure or trust word. Invented world only.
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
  // TL ruling "both count" (lane A): an unlinked pending twin is a separate purchase, so the card pending is known
  // on the live day and nothing is carried, whether or not the posted purchase moved since the opening.
  for (const [label, openingPosted] of [['held', 400 + CHARGE], ['moved', 400]]) {
    const r = await read(openingPosted);
    assert.equal(r.card.pendingUnknown, false, label + ': both count, the unlinked pending twin is known on the live day');
    assert.equal(r.card.pending, CHARGE, label + ': the pending 60 counts');
    assert.equal(r.card.pendingCarriedAsOf, undefined, label + ': nothing is carried');
    // Hand-derived: posted 400 + 60 = 460, plus the known pending 60 = 520; room 2000 - 520 = 1480.
    assert.equal(r.walk.marks[0].consumer, 520, label + ': the day-zero consumer reading is known, 520');
    assert.ok(r.walk.marks.every(m => !('consumerLastKnown' in m)), label + ': no last-known reading is published');
    assert.equal(r.walk.carriedPending, undefined, label + ': no carried pending');
    assert.equal(r.walk.trust, undefined, label + ': the walk keeps its own trust');
    const travel = r.walk.marks[0].debts.find(d => d.id === 'travelvisa');
    assert.deepEqual([travel.balance, travel.available], [520, 1480], label + ': the card balance and room are known');
    assertStackSilent(r);
    assertBaseReaders(r, label);
  }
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
