'use strict';
/* AMANDA SLICE 6 - Focus debt continuity from Forecast's payday allocation.
 *
 * Amanda can always answer: which debt are we attacking, how much extra
 * goes there from this payday, and what debt comes next after this one
 * clears. The focus stays published even when Forecast allocates $0 extra
 * principal - $0 never makes the debt strategy disappear.
 *
 * Every figure is Forecast's own publication in paydayAllocation.extraDebt
 * (allocated, status, reason, target, nextTarget, consequence, policy,
 * provenance): the focus debt, the extra principal allocated (including $0),
 * and the next-target consequence, kept conditional - never a current payment.
 * Unavailable fails closed; no next target is silence, never "debt free".
 *
 * Truth boundaries: a zero allocation is a fact, not automatically a
 * reason. Current target is not proof a payment was made; next target is
 * not a payment scheduled today. Absence of nextTarget does not mean
 * debt-free. Unknown pending exposure is preserved, never converted to
 * $0 or safe surplus. Synthetic fixtures only (L-006).
 *
 * The payday shell that printed these figures was part of the previous
 * Budget page and was deleted with it (C1 S7); the Forecast publication
 * it printed is what stays proven here.
 *
 * `node test/test-focus-debt-continuity.js`
 */
const assert = require('assert/strict');
const F = require('../public/forecast.js');

let checks = 0;
function check(label, run) { run(); checks++; console.log('  PASS  ' + label); }

// ---------------------------------------------------------------- Part A ---
// Forecast publishes the debt-continuity facts the shell reprints
// (independent of the page fixtures below). Synthetic plan: two eligible
// revolving debts, owner-stated highest-interest policy.

function slice6Plan(cash, buffer) {
  return {
    defaults: { targetBuffer: buffer, extraDebtMonthly: 0 },
    opening: { asOf: '2026-01-02' },
    startingCash: { breakdown: [{ id: 'chequing-a', value: cash }, { id: 'chequing-b', value: 0 }] },
    income: [{ id: 'payroll', label: 'Seaspan', frequency: 'biweekly',
      anchor: '2026-01-02', amount: 3000, confidence: 'confirmed' }],
    obligations: [], bills: [], budget: { categories: [] }, commitments: [],
    nextDollar: { policy: 'true-surplus-highest-interest', provenance: 'owner-stated' },
  };
}

function slice6Debts() {
  return [
    { id: 'travel-visa', label: 'Travel Visa', structure: 'Revolving credit card',
      rate: 22.99, balance: 4000, limit: 10000, confidence: 'confirmed' },
    { id: 'triangle-mc', label: 'Triangle Mastercard', structure: 'Revolving credit card',
      rate: 19.99, balance: 2500, limit: 8000, confidence: 'confirmed' },
  ];
}

function slice6ExtraDebt(cash, buffer) {
  const alloc = F.paydayAllocation(slice6Plan(cash, buffer), '2026-01-02',
    { debts: slice6Debts(), weeklyVariable: 0 });
  return { extra: alloc.extraDebt, trust: alloc.paydayShellTrust.extraDebt };
}

check('A1: positive extra — Forecast names the target and the next target; the page selects neither', () => {
  const { extra, trust } = slice6ExtraDebt(5000, 0);
  assert.equal(extra.status, 'ready', 'strategy published as ready');
  assert.ok(extra.allocated > 0, 'positive extra allocated');
  assert.equal(extra.target.label, 'Travel Visa', 'current target published');
  assert.equal(extra.nextTarget.label, 'Triangle Mastercard', 'next target published');
  assert.ok(extra.consequence && extra.consequence.kind === 'next-target',
    'next-target consequence published');
  assert.equal(extra.consequence.condition, 'after-current-target-clears',
    'consequence is conditional, not a current payment');
  assert.equal(extra.consequence.nextTarget.label, 'Triangle Mastercard',
    'consequence names the published next target');
  // The engine chose by policy (highest rate first); the page never could.
  assert.ok(extra.target.rate > extra.nextTarget.rate, 'engine order is rate-descending');
  assert.equal(extra.policy, 'true-surplus-highest-interest', 'policy published');
  assert.equal(extra.provenance, 'owner-stated', 'provenance published');
  assert.equal(trust, 'calculated', 'shell trust published');
});

check('A2: $0 extra — the publication still carries the focus and the next target', () => {
  const { extra, trust } = slice6ExtraDebt(1000, 9000);
  assert.equal(extra.allocated, 0, 'zero allocated is a published fact');
  assert.equal(extra.status, 'ready', 'strategy still ready at $0');
  assert.equal(extra.target.label, 'Travel Visa', 'focus published at $0');
  assert.equal(extra.nextTarget.label, 'Triangle Mastercard', 'next target published at $0');
  assert.ok(extra.consequence && extra.consequence.kind === 'next-target',
    'consequence published at $0');
  assert.equal(extra.reason, 'Owner-stated policy sends true surplus to the highest-interest eligible revolving debt or HELOC.',
    'published reason is the policy statement, not a $0 causal claim');
  assert.equal(trust, 'calculated', 'trust intact at $0');
});


console.log(`\n${checks} checks passed.`);
