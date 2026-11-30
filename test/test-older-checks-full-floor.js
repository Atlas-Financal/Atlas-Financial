'use strict';

// #1721: two older plan checks measured the bare buffer while the cash walk holds every weekly step to its full
// floor (the buffer plus card purchases kept in Bills). So the moment a Bills shortfall cleared, with no change in
// total cash, (a) a weekly setting above the recommendation read "On plan" while spending the card purchases, and
// (b) an opening gap under a buffer was called smaller than the cash missing. Both now measure the full floor.
//
// Invented world (test/fixtures/card-coverage-aggregate-world.js): 300 of card purchases not yet paid back, a 25
// card minimum due today, Bills plus Weekly holding 2,300 or 300 in total. The expected amounts are worked by hand
// from those inputs, not read back from the engine.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const Live = require('../scripts/live-plan');
const { world } = require('./fixtures/card-coverage-aggregate-world');

const PURCHASES = 300;
const MINIMUM = 25;

function scenario(bills, weekly, { buffer, sources, purchases = PURCHASES } = {}) {
  const input = world(purchases ? [['card', purchases, null, 'purchase']] : [], { edit(c) {
    c.identity = { rules: [], billPaymentPayees: [] };
    c.payload.accounts[0].balance = bills;
    c.payload.accounts[1].balance = weekly;
    for (const a of c.payload.accounts) a.last_fetch = c.asOf + 'T17:00:00Z';
    if (buffer != null) c.data.plan.defaults = { ...c.data.plan.defaults, targetBuffer: buffer };
  } });
  const { data } = Live.fromObservation(input);
  const opts = F.budgetRecommendInputs(data, { periods: { asOf: input.asOf, periods: {} } });
  if (sources) opts.fundingSources = sources;
  return { advice: F.recommend(data.plan, input.asOf, opts), plan: data.plan, asOf: input.asOf };
}
function shown(s, weekly) {
  const sim = F.simulate(s.plan, s.asOf, { ...s.advice.simOptions, weeklyVariable: weekly });
  return { sim, status: F.planStatus(s.advice, { weeklyOverride: weekly, sim }),
    mission: F.mission(s.advice, {}, { weeklyOverride: weekly, sim }).parts.map(p => p.id) };
}

let checks = 0;
function check(label, fn) { fn(); checks++; console.log('  PASS  ' + label); }

// (a) A weekly setting above the recommendation, buffer 0, Bills covering the purchases (no shortfall).
const normal = scenario(2000, 300);
check('(a) the walk\'s floor is the card purchases held in Bills', () => {
  assert.equal(normal.advice.cardPurchaseCoverage.status, 'ready');
  assert.equal(normal.advice.cardPurchaseCoverage.estimateBasis, undefined, 'not the shortfall state');
  assert.equal(normal.advice.sim.buffer, 0);
  assert.equal(normal.advice.sim.requiredCashFloor, PURCHASES);
});
const recommended = normal.advice.weekly;
const over = shown(normal, recommended + 330);
check('(a) a setting whose low sits under the floor does not work', () => {
  assert.ok(over.sim.min.balance >= 0 && over.sim.min.balance < PURCHASES, 'the low is above the buffer, under the floor');
  assert.equal(over.status.id, 'overrideBreach', 'not "On plan"');
  assert.equal(over.status.gapAmount, null, 'there is no gap to have covered');
  assert.equal(over.status.recommended, recommended);
  assert.ok(over.mission.includes('cutSpending') && !over.mission.includes('holdSpending'), 'the mission does not say hold it');
});
const atRec = shown(normal, recommended);
check('(a) control: the recommendation itself is still on plan', () => {
  assert.ok(atRec.sim.min.balance >= PURCHASES - 0.005);
  assert.equal(atRec.status.id, 'onPlan');
  assert.ok(atRec.mission.includes('holdSpending'));
});
check('(a) control: the shortfall split of the same cash is not "On plan" either', () => {
  const short = scenario(299.99, 2000.01);
  assert.equal(short.advice.cardPurchaseCoverage.estimateBasis, 'card-bills-backing-shortfall');
  assert.notEqual(shown(short, recommended + 330).status.id, 'onPlan');
});
check('(a) control: with no card purchases a setting under the bare buffer keeps its old dip verdict', () => {
  const plain = scenario(2000, 300, { buffer: 1500, purchases: 0 });
  assert.equal(plain.advice.sim.requiredCashFloor ?? plain.advice.sim.buffer, 1500);
  const s = shown(plain, plain.advice.weekly + 400);
  assert.ok(s.sim.min.balance < 1500);
  assert.ok(['belowBuffer', 'negative'].includes(s.status.id), 'no new verdict without a floor above the buffer: ' + s.status.id);
  assert.ok(s.mission.includes('cutSpending'));
});

// (b) Buffer 500, a declared 2,000 transfer source, 300 in total cash. After the 25 minimum the opening low is
// 275, the floor is 500 + 300 = 800, so the gap is 525 (the bare buffer said 225).
const SOURCE = [{ id: 'xfer', label: 'Invented transfer source', short: 'Transfer', available: 2000, rank: 1 }];
const LOW = 300 - MINIMUM;
const GAP = 500 + PURCHASES - LOW;
for (const [name, bills, weekly] of [['not short', 300, 0], ['short', 200, 100]]) {
  check(`(b) ${name}: the opening gap is the full floor less the opening low (${GAP})`, () => {
    const s = scenario(bills, weekly, { buffer: 500, sources: SOURCE });
    assert.equal(s.advice.mode, 'openingGap');
    assert.equal(s.advice.zero.min.balance, LOW);
    assert.equal(s.advice.gap.amount, GAP);
    assert.deepEqual(s.advice.funding.parts.map(p => p.amount), [GAP]);
    assert.equal(s.advice.funding.feasible, true);
    if (name === 'not short') {
      assert.ok(s.advice.sim.min.balance >= 800 - 0.005, 'after the transfer the walk meets the floor');
      assert.equal(F.planStatus(s.advice, { sim: s.advice.sim }).gapAmount, GAP);
    }
  });
}
check('(b) control: an opening low between the buffer and the floor stays with the protected check (200 short)', () => {
  const s = scenario(625, 0, { buffer: 500, sources: SOURCE });
  assert.equal(s.advice.zero.min.balance, 600);
  assert.equal(s.advice.mode, 'infeasible');
  assert.equal(s.advice.gap, null);
  assert.deepEqual([s.advice.infeasible.kind, s.advice.infeasible.shortfall], ['card-coverage', 800 - 600]);
});
check('(b) control: an opening low at the floor is no gap', () => {
  const s = scenario(825, 0, { buffer: 500, sources: SOURCE });
  assert.equal(s.advice.zero.min.balance, 800);
  assert.notEqual(s.advice.mode, 'openingGap');
  assert.equal(s.advice.gap, null);
});
check('(b) control: with no card purchases the gap is still buffer less the low', () => {
  const s = scenario(300, 0, { buffer: 500, sources: SOURCE, purchases: 0 });
  assert.equal(s.advice.gap.amount, 500 - LOW);
});

console.log(`\n${checks} checks passed (#1721)`);
