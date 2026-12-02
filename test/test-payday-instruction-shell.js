'use strict';
/* Payday instruction shell: the Forecast-owned figures behind it.
 *
 * The old Budget page's markup checks for the payday shell are retired with
 * that page; what stays is Forecast's own publication, tested through the
 * real engine with deterministic fixtures (no live household figures).
 *
 * Part A: Forecast.planSpendPaydayFunding publishes the non-overlapping
 * decomposition of the live payday's protectedPath hold: contribution
 * (Plan-Spend-attributable) + nonPlanSpendProtected (everything else in that
 * hold), counted once, with named allocations summing to the contribution.
 *
 * Part C: paydayAllocation and the live schedule row publish their own trust
 * ('calculated' only for confirmed inputs, otherwise 'estimated').
 *
 * `node test/test-payday-instruction-shell.js`
 */
const assert = require('assert/strict');
const F = require('../public/forecast.js');

let checks = 0;
function check(label, run) { run(); checks++; console.log('  PASS  ' + label); }

const cent = x => Math.round(Number(x) * 100);

// ---------------------------------------------------------------- Part A ---
// Forecast-owned decomposition, through the real engine.

function basePlan(pay) {
  return {
    defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    opening: { asOf: '2026-01-16' }, // a Seaspan payday (anchor 2026-01-02 + 14d)
    startingCash: { breakdown: [{ id: 'chequing-a', value: 0 }, { id: 'chequing-b', value: 0 }] },
    income: [{ id: 'payroll', label: 'Seaspan', frequency: 'biweekly',
      anchor: '2026-01-02', amount: pay, confidence: 'confirmed' }],
    obligations: [], bills: [], budget: { categories: [] },
    commitments: [],
  };
}

function runEngine(plan, incumbent) {
  const asOf = plan.opening.asOf;
  const sim = F.simulate(plan, asOf, { horizonDays: 60, viewDays: 60, weeklyVariable: 0 });
  const seq = F.fundingSequence(plan, asOf, {});
  const plans = F.majorPlans(plan, asOf, { weeklyVariable: 0 });
  const alloc = incumbent || F.paydayAllocation(plan, asOf, {
    weeklyVariable: 0, majorPlans: plans,
    plannedDebt: F.plannedDebt(plan, asOf, { weeklyVariable: 0, majorPlans: plans }),
  });
  const sched = F.planSpendPaydayFunding(plan, asOf, sim, seq, plans, alloc);
  const live = sched.paydays.find(p => p.payday === asOf) || null;
  return { asOf, sched, live, alloc };
}

// Mixed ordinary + reserve fixture (mirrors the mixed-reconciliation
// identity case): trip $250 due 1/31 (needs $50 today) + property tax
// $150 due 1/20 (needs $150 today). $200/payday.
function mixedPlan() {
  const plan = basePlan(200);
  plan.commitments = [{ id: 'trip', label: 'Trip', date: '2026-01-31',
    amount: 250, confidence: 'confirmed' }];
  plan.budget.categories = [{ id: 'propertytax', label: 'Property tax', class: 'reserve',
    plannedAmount: 150, planningDate: '2026-01-20', confidence: 'confirmed' }];
  return plan;
}

check('A1: live row publishes nonPlanSpendProtected when the path hold exceeds the Plan Spend attribution', () => {
  const plan = mixedPlan();
  const real = runEngine(plan);
  assert.equal(real.sched.status, 'ready');
  const realAlloc = real.alloc;
  const fcTotal = realAlloc.futureCosts.reduce((s, r) => s + cent(r.allocated || 0), 0);
  const pathAmt = cent(realAlloc.protectedPath.allocated || 0);
  assert.equal(fcTotal, 5000);
  assert.equal(pathAmt, 15000);
  // Synthetic incumbent: same named futureCosts, but the protectedPath
  // hold is $225 — $75 of pending-shaped general protection beyond the
  // $150 this payday's Plan Spend attributes from the path.
  const synthetic = {
    futureCosts: realAlloc.futureCosts,
    protectedPath: { status: 'calculated', allocated: 225 },
  };
  const { sched, live } = runEngine(plan, synthetic);
  assert.equal(sched.status, 'ready');
  assert.ok(live, 'live row exists');
  assert.equal(live.nonPlanSpendProtected, 75);
});

check('A2: contribution + nonPlanSpendProtected counts the hold exactly once (no double counting)', () => {
  const plan = mixedPlan();
  const real = runEngine(plan);
  const synthetic = {
    futureCosts: real.alloc.futureCosts,
    protectedPath: { status: 'calculated', allocated: 225 },
  };
  const { live } = runEngine(plan, synthetic);
  const fcTotal = 5000; // trip, from the incumbent named parts
  const pathTotal = 22500; // bumped protectedPath hold, in cents
  assert.equal(cent(live.contribution) + cent(live.nonPlanSpendProtected), fcTotal + pathTotal);
  // The $75 of general protection is not inside the named allocations:
  // named dollars still sum exactly to the contribution.
  const namedSum = (live.allocations || []).reduce((s, a) => s + cent(a.amount), 0);
  assert.equal(namedSum, cent(live.contribution));
  assert.equal(namedSum, 20000);
});

check('A3: a fully-attributable path publishes a known $0, not an absent field', () => {
  const { sched, live } = runEngine(mixedPlan());
  assert.equal(sched.status, 'ready');
  assert.ok(live, 'live row exists');
  assert.equal(live.nonPlanSpendProtected, 0);
});

check('A4: non-live payday rows publish null (concept does not apply)', () => {
  const { asOf, sched } = runEngine(mixedPlan());
  const later = sched.paydays.filter(p => p.payday !== asOf);
  assert.ok(later.length > 0, 'later payday rows exist');
  for (const row of later) assert.equal(row.nonPlanSpendProtected, null);
});

check('A5: incumbent allocation/reconciliation identity is intact', () => {
  const { sched, live, alloc } = runEngine(mixedPlan());
  assert.equal(sched.status, 'ready');
  const fcTotal = alloc.futureCosts.reduce((s, r) => s + cent(r.allocated || 0), 0);
  const pathAmt = cent(alloc.protectedPath.allocated || 0);
  assert.equal(cent(live.contribution), fcTotal + pathAmt);
  const namedSum = (live.allocations || []).reduce((s, a) => s + cent(a.amount), 0);
  assert.equal(namedSum, cent(live.contribution));
  const ids = (live.allocations || []).map(a => a.id);
  assert.equal(new Set(ids).size, ids.length);
});

// ---------------------------------------------------------------- Part C ---
// Trust tags (AMANDA SLICE 1 repair): every shell figure carries its
// Forecast-published trust state ('calculated' | 'estimated') so estimated
// state is never flattened into indistinguishable bare currency.

check('C1: paydayAllocation publishes trust — confirmed inputs are calculated, anything weaker is estimated', () => {
  const confirmed = runEngine(basePlan(200));
  for (const key of ['available', 'obligations', 'household', 'extraDebt', 'optional', 'remainder']) {
    assert.equal(confirmed.alloc.paydayShellTrust[key], 'calculated', key);
  }
  const estimatedPlan = basePlan(200);
  estimatedPlan.income[0].confidence = 'estimated';
  const estimated = runEngine(estimatedPlan);
  assert.equal(estimated.alloc.paydayShellTrust.available, 'estimated');
  assert.equal(estimated.alloc.paydayShellTrust.household, 'estimated');
  // Missing confidence is not confirmed: it never promotes an estimate.
  const missingPlan = basePlan(200);
  delete missingPlan.income[0].confidence;
  const missing = runEngine(missingPlan);
  assert.equal(missing.alloc.paydayShellTrust.available, 'estimated');
});

check('C2: the live schedule row publishes its own trust — confirmed row is calculated', () => {
  const { live } = runEngine(mixedPlan());
  assert.ok(live, 'live row exists');
  assert.equal(live.trust, 'calculated');
});

console.log(`\n${checks} checks passed.`);
