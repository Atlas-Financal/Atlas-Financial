'use strict';
/* AMANDA SLICE 4: Forecast's planned-spending funding status.
 *
 * Amanda's question: "After following this payday plan, are our upcoming
 * planned expenses on track, and how much is still left to fund?" Forecast
 * computes the answer in planSpendPaydayFunding; the old Budget payday shell's
 * markup for it retired with that page. What stays is the Forecast
 * publication: the funding-status fields (contribution, protectedAfterPayday,
 * stillToFund, allocations, status) and the trust of a funding gap driven by
 * an estimated future planned cost. Synthetic fixtures only (L-006).
 *
 * `node test/test-planned-spending-funding-status.js`
 */
const assert = require('assert/strict');
const F = require('../public/forecast.js');

let checks = 0;
function check(label, run) { run(); checks++; console.log('  PASS  ' + label); }

// ---------------------------------------------------------------- Part A ---
// Forecast publishes the funding-status fields the shell reprints
// (independent of the page fixtures below).

check('A1: the live engine publishes the funding-status fields the shell reprints', () => {
  const plan = {
    defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    opening: { asOf: '2026-01-01' },
    startingCash: { breakdown: [{ id: 'chequing-a', value: 0 }, { id: 'chequing-b', value: 0 }] },
    income: [{ id: 'payroll', label: 'Seaspan', frequency: 'biweekly',
      anchor: '2026-01-02', amount: 3000, confidence: 'confirmed' }],
    obligations: [], bills: [], budget: { categories: [] },
    commitments: [
      { id: 'fusion', label: 'Fusion', date: '2026-01-31', amount: 900, confidence: 'confirmed' },
    ],
  };
  const asOf = plan.opening.asOf;
  const sim = F.simulate(plan, asOf, { horizonDays: 60, viewDays: 60, weeklyVariable: 0 });
  const seq = F.fundingSequence(plan, asOf);
  const schedule = F.planSpendPaydayFunding(plan, asOf, sim, seq,
    F.majorPlans(plan, asOf, { weeklyVariable: 0 }));
  assert.ok(schedule && schedule.status !== 'unavailable', 'schedule published');
  assert.ok(['ready', 'funding-gap'].includes(schedule.status), 'status published');
  const row = schedule.paydays[0];
  assert.ok(row && row.payday, 'live payday row published');
  assert.ok(Number.isFinite(Number(row.contribution)), 'contribution published');
  assert.ok(Number.isFinite(Number(row.protectedAfterPayday)), 'protectedAfterPayday published');
  assert.ok(Number.isFinite(Number(row.stillToFund)), 'stillToFund published');
  assert.ok(Array.isArray(row.allocations), 'allocations published');
});

// P1 repair: an estimated future planned cost drives the schedule's gap,
// so the funding-status trust must be estimated even though nothing about
// the near costs changed. The confirmed-control proves the estimated
// confidence alone flips the trust.
function gapSchedule(roofConfidence) {
  const plan = {
    defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    opening: { asOf: '2026-01-01' },
    startingCash: { breakdown: [{ id: 'chequing-a', value: 0 }, { id: 'chequing-b', value: 0 }] },
    income: [{ id: 'payroll', label: 'Seaspan', frequency: 'biweekly',
      anchor: '2026-01-02', amount: 1000, confidence: 'confirmed' }],
    obligations: [], bills: [], budget: { categories: [] },
    commitments: [
      { id: 'furnace', label: 'Furnace', date: '2026-01-31', amount: 1500, confidence: 'confirmed' },
      { id: 'roof', label: 'Roof', date: '2026-02-20', amount: 9000, confidence: roofConfidence },
    ],
  };
  const asOf = plan.opening.asOf;
  const sim = F.simulate(plan, asOf, { horizonDays: 60, viewDays: 60, weeklyVariable: 0 });
  const seq = F.fundingSequence(plan, asOf);
  return F.planSpendPaydayFunding(plan, asOf, sim, seq,
    F.majorPlans(plan, asOf, { weeklyVariable: 0 }));
}

check('A2: an estimated future planned cost drives the gap — fundingTrust is estimated, not calculated', () => {
  const s = gapSchedule('estimated');
  assert.equal(s.status, 'funding-gap', 'schedule is in funding-gap');
  assert.ok(s.gap && Number(s.gap.shortBy) > 0, 'shortfall published');
  assert.ok(s.gap.affected.includes('roof'), 'estimated future cost drives the gap');
  assert.equal(s.fundingTrust, 'estimated', 'funding trust reflects the estimated input');
  const control = gapSchedule('confirmed');
  assert.equal(control.status, 'funding-gap', 'control is also in funding-gap');
  assert.equal(control.fundingTrust, 'calculated', 'confirmed inputs keep calculated trust');
});

console.log(`\n${checks} checks passed.`);
