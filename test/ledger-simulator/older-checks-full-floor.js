'use strict';

// #1721: two older plan checks measured the bare buffer while the cash walk holds every weekly step to its full
// floor (the buffer plus card purchases kept in Bills). On the simulator's invented household, through the live
// overlay and the Budget recommendation inputs the served page uses:
//   (a) a weekly setting whose shown low sits above the buffer but under the floor read "On plan" and "hold";
//   (b) an opening gap under a buffer was named as buffer less the low, short of the purchases the walk holds.
// Both now measure the floor. Controls: the recommendation itself stays on plan, and a buffer the opening low
// clears with the card purchases on top is still no gap.
const assert = require('node:assert/strict');
const { world } = require('./household');
const { observation } = require('./replay');
const F = require('../../public/forecast');

const SEED = 73;
const DAY = 5;
const SOURCE = [{ id: 'xfer', label: 'Invented transfer source', short: 'Transfer', available: 2000, rank: 1 }];

async function household() {
  const input = world(SEED, DAY, []);
  const obs = await observation(SEED, DAY, [], null, input);
  assert.ok(obs.qualified, '#1721: the simulator reading is qualified');
  return { input, data: obs.data, asOf: obs.data.meta.asOf };
}
function recommend(h, edit) {
  const opts = F.budgetRecommendInputs(h.data, { periods: h.input.periods });
  if (edit) edit(opts);
  return F.recommend(h.data.plan, h.asOf, opts);
}

async function proveOlderChecksFullFloor() {
  const h = await household();
  const advice = recommend(h);
  const reserve = advice.cardPurchaseCoverage.reservedCash;
  assert.equal(advice.cardPurchaseCoverage.status, 'ready');
  assert.ok(reserve > 0, '#1721: the household has card purchases held in Bills');
  assert.equal(advice.sim.requiredCashFloor, advice.sim.buffer + reserve, '#1721: the walk\'s floor is buffer plus purchases');

  // (a) The page re-simulates the household's own setting with the recommendation's options. Pick the setting whose
  //     shown low lands between the buffer and the floor.
  const at = weekly => F.simulate(h.data.plan, h.asOf, { ...advice.simOptions, weeklyVariable: weekly });
  let lo = advice.weekly;
  let hi = advice.weekly + 20000;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (at(mid).min.balance >= advice.sim.buffer + reserve / 2) lo = mid; else hi = mid;
  }
  const weekly = Math.round(lo * 100) / 100;
  const sim = at(weekly);
  assert.ok(sim.min.balance >= sim.buffer && sim.min.balance < sim.requiredCashFloor,
    '#1721: the shown low is above the buffer and under the floor');
  const status = F.planStatus(advice, { weeklyOverride: weekly, sim });
  assert.equal(status.id, 'overrideBreach', '#1721: a setting that spends the held purchases does not work');
  assert.equal(status.gapAmount, null, '#1721: no gap is claimed covered');
  const mission = F.mission(advice, {}, { weeklyOverride: weekly, sim }).parts.map(p => p.id);
  assert.ok(mission.includes('cutSpending') && !mission.includes('holdSpending'), '#1721: the mission does not say hold it');

  // Control: the recommendation itself.
  const control = F.planStatus(advice, { weeklyOverride: advice.weekly, sim: advice.sim });
  assert.equal(control.id, 'onPlan', 'control: the recommended setting is on plan');

  // (b) A buffer one dollar over the opening low. The floor is that buffer plus the purchases, so the gap is the
  //     floor less the low: the bare buffer named only the dollar.
  const low = advice.zero.min.balance;
  const buffer = Math.floor(low) + 1;
  h.data.plan.defaults = { ...h.data.plan.defaults, targetBuffer: buffer };
  const gapped = recommend(h, opts => { opts.fundingSources = SOURCE; });
  assert.equal(gapped.zero.min.balance, low, '#1721: the same opening low');
  assert.equal(gapped.mode, 'openingGap', '#1721: the purchases the buffer omits make an opening gap');
  const expected = Math.round((buffer + reserve - low) * 100) / 100;
  assert.equal(Math.round(gapped.gap.amount * 100) / 100, expected, '#1721: the gap is buffer plus purchases less the low');
  assert.equal(gapped.funding.feasible, true);
  assert.ok(gapped.sim.min.balance >= buffer + reserve - 0.005, '#1721: after the transfer the walk meets the floor');

  // Control: a buffer the low clears is no gap.
  h.data.plan.defaults = { ...h.data.plan.defaults, targetBuffer: Math.floor(low - reserve) - 1 };
  const clear = recommend(h, opts => { opts.fundingSources = SOURCE; });
  assert.notEqual(clear.mode, 'openingGap', 'control: a floor the opening low clears is no gap');
  assert.equal(clear.gap, null);
}

module.exports = { proveOlderChecksFullFloor };

if (require.main === module) {
  proveOlderChecksFullFloor().then(() => console.log('PASS older plan checks measure the full floor (#1721)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
