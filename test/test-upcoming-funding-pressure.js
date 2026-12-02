'use strict';
/* Forecast's published funding contribution, schedule and trust on invented
 * inputs, and the source guards on the payday instruction block in the Stack start-up file.
 */
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const F = require('../public/forecast.js');
const { sourceText } = require('./test-source-text');

let checks = 0;
function check(label, run) { run(); checks++; console.log('  PASS  ' + label); }

// ---------------------------------------------------------------- Part A ---
// Forecast publishes the per-cost future path the shell reprints
// (independent of the page fixtures below). Synthetic plan: a nearer cost
// due inside the first pay period and an annual property-tax-shaped cost
// months out.

function slice5Plan() {
  return {
    defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    opening: { asOf: '2026-01-02' },
    startingCash: { breakdown: [{ id: 'chequing-a', value: 0 }, { id: 'chequing-b', value: 0 }] },
    income: [{ id: 'payroll', label: 'Seaspan', frequency: 'biweekly',
      anchor: '2026-01-02', amount: 3000, confidence: 'confirmed' }],
    obligations: [], bills: [], budget: { categories: [] },
    commitments: [
      { id: 'fusion', label: 'Fusion', date: '2026-01-10', amount: 700, confidence: 'confirmed' },
      { id: 'proptax', label: 'Property tax', date: '2026-07-02', amount: 5639.67, confidence: 'estimated' },
    ],
  };
}

function slice5Schedule() {
  const plan = slice5Plan();
  const asOf = plan.opening.asOf;
  const sim = F.simulate(plan, asOf, { horizonDays: 200, viewDays: 200, weeklyVariable: 0 });
  const seq = F.fundingSequence(plan, asOf);
  return F.planSpendPaydayFunding(plan, asOf, sim, seq,
    F.majorPlans(plan, asOf, { weeklyVariable: 0 }));
}

check('A1: nearer cost funded today while the later cost gets $0 — later path published', () => {
  const schedule = slice5Schedule();
  assert.ok(schedule && schedule.status === 'ready', 'schedule ready, not unavailable');
  const row = schedule.paydays[0];
  assert.equal(row.payday, '2026-01-02', 'live payday row first');
  assert.equal(row.contribution, 700, 'live contribution funds the nearer cost only');
  assert.deepEqual(row.allocations.map(a => a.id), ['fusion'], 'only the nearer cost allocated today');
  const later = schedule.costs.find(c => c.id === 'proptax');
  assert.ok(later, 'later cost published');
  assert.equal(later.protectedAfterNextPayday, 0, '$0 from this payday');
  assert.ok(later.nextContribution, 'next scheduled contribution published');
  assert.equal(typeof later.nextContribution.payday, 'string', 'next contribution payday published');
  assert.ok(later.nextContribution.amount > 0, 'next contribution amount published');
  assert.equal(typeof later.projectedFullyFunded, 'string', 'projected fully-funded date published');
  assert.equal(later.confidence, 'estimated', 'estimated confidence published, not promoted');
  assert.equal(later.date, '2026-07-02', 'cash date published');
});

check('A2: later cost contributions differ across paydays — no equal-per-pay implication', () => {
  const schedule = slice5Schedule();
  const later = schedule.costs.find(c => c.id === 'proptax');
  const amounts = later.contributions.map(c => c.amount);
  assert.ok(amounts.length > 1, 'later cost funded across several paydays');
  assert.ok(new Set(amounts).size > 1, 'contribution amounts are not equal per payday');
});

check('A3: contributions reconcile — live allocations sum to the contribution', () => {
  const schedule = slice5Schedule();
  const row = schedule.paydays[0];
  const namedSum = row.allocations.reduce((sum, a) => sum + a.amount, 0);
  assert.ok(Math.abs(namedSum - row.contribution) < 0.005, 'named allocations sum to the contribution');
  for (const cost of schedule.costs) {
    const funded = cost.contributions.reduce((sum, c) => sum + c.amount, 0);
    assert.ok(Math.abs(funded - (cost.baseRequirement - cost.remainingAfterSchedule)) < 0.005,
      `${cost.id}: contributions reconcile to the funded portion`);
  }
});

check('A4: estimated income keeps the funding path estimated for a confirmed cost', () => {
  const plan = slice5Plan();
  plan.income[0].confidence = 'estimated';
  plan.commitments[1].confidence = 'confirmed';
  const asOf = plan.opening.asOf;
  const knob = { weeklyVariable: 0 };
  const sim = F.simulate(plan, asOf, { horizonDays: 200, viewDays: 200, weeklyVariable: 0 });
  const plans = F.majorPlans(plan, asOf, knob);
  const alloc = F.paydayAllocation(plan, asOf, Object.assign({}, knob, { majorPlans: plans }));
  const schedule = F.planSpendPaydayFunding(plan, asOf, sim, F.fundingSequence(plan, asOf, knob), plans, alloc);
  assert.equal(schedule.fundingTrust, 'estimated', 'Forecast publishes an estimated funding path');
  assert.equal(schedule.costs.find(c => c.id === 'proptax').confidence, 'confirmed', 'the cost itself is confirmed');
});

// Source guards: the page must not rank, score, sort, or compute.
// The block lives in the Stack start-up file now (public/stack-boot.js, moved from the deleted classic page's script).
const planSource = sourceText(fs.readFileSync(path.join(__dirname, '../public/stack-boot.js'), 'utf8'));

const slice5Region = (() => {
  const start = planSource.indexOf('AMANDA SLICE 5');
  assert.ok(start !== -1, 'slice 5 block present in stack-boot.js');
  const end = planSource.indexOf('const plannedBlock', start);
  assert.ok(end !== -1 && end > start, 'slice 5 region bounded');
  return planSource.slice(start, end);
})();

check('C1: no page-side ordering of costs in the slice 5 region', () => {
  assert.doesNotMatch(slice5Region, /\.sort\(/, 'no sort() — Forecast order kept');
});

check('C2: no priority/rank/score constructs in the slice 5 region', () => {
  // Property access or assignment — prose mentions in comments do not count.
  assert.doesNotMatch(slice5Region, /\.(priority|rank|score)\b/i, 'no .priority/.rank/.score reads');
  assert.doesNotMatch(slice5Region, /\b(priorityScore|rankScore|priorityRank)\b/i, 'no ranking variables');
});

check('C3: no Math.* financial computation in the slice 5 region', () => {
  assert.doesNotMatch(slice5Region, /Math\./, 'no Math.* — the page reprints, Forecast computes');
});

console.log(`\n${checks} checks passed.`);
