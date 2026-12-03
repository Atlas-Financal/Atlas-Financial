'use strict';
/* AF-OPERATE-05: future costs beyond the short view still bind today's spend, through Forecast.
 *
 * Forecast.majorPlans publishes the verdicts and Forecast.paydayAllocation the set-asides; the old Budget page's
 * future-gravity markup for them retired with that page. What stays is the Forecast side: a protected cost outside the
 * short view constrains today's weekly figure by the independent hand-computed amount, an optional residual does not, and
 * approximate timing travels through majorPlans. Synthetic cents and timings are deliberately unlike live household facts.
 */
const F = require('../public/forecast.js');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

function barePlan(extra) {
  return Object.assign({
    windowDays: 14,
    defaults: { targetBuffer: 500 },
    startingCash: { amount: 8000 },
    income: [], obligations: [], bills: [], commitments: [],
  }, extra || {});
}

function recOpts(extra) {
  return Object.assign({
    scenario: 'expected', incomeOverrides: {}, disabled: [],
    extraDebtMonthly: 0, targetBuffer: 500,
  }, extra || {});
}

console.log('=== a protected cost outside the short view binds today ===');
{
  const asOf = '2026-08-19';
  const due = '2027-01-15';
  const start = 8000;
  const buffer = 500;
  const cost = 2000;
  const base = barePlan({ startingCash: { amount: start }, defaults: { targetBuffer: buffer } });
  const withFuture = barePlan({
    startingCash: { amount: start }, defaults: { targetBuffer: buffer },
    commitments: [{ id: 'long-horizon', label: 'Long-horizon protected cost',
      date: due, amount: cost, confidence: 'confirmed' }],
  });
  const without = F.recommend(base, asOf, recOpts({ targetBuffer: buffer, viewDays: 14 }));
  const advice = F.recommend(withFuture, asOf, recOpts({ targetBuffer: buffer, viewDays: 14 }));
  const days = F.knowledgeHorizon(withFuture, asOf, {}).days;
  const hand = Math.floor((((start - cost - buffer) * 7 / days) / 5)) * 5;
  const row = (advice.majorPlans || []).find(item => item.id === 'long-horizon');

  ok(F.diffDays(asOf, due) >= 14,
    'fixture commitment is outside the 14-day display window', `${F.diffDays(asOf, due)} days away`);
  ok(advice.weekly === hand && advice.weekly < without.weekly,
    'independent cash drain proves the long-horizon cost constrains today',
    `$${advice.weekly} vs hand $${hand}; without $${without.weekly}`);
  ok(!!row, 'Forecast publishes the long-horizon cost as a major-plan row');
}

console.log('\n=== a zero-allocated optional item does not constrain today ===');
{
  const asOf = '2026-08-19';
  const due = '2027-01-15';
  const start = 8000;
  const buffer = 500;
  const cost = 2000;
  const requiredOnly = barePlan({
    startingCash: { amount: start }, defaults: { targetBuffer: buffer },
    commitments: [{ id: 'long-horizon', label: 'Long-horizon protected cost',
      date: due, amount: cost, confidence: 'confirmed' }],
  });
  const both = barePlan({
    startingCash: { amount: start }, defaults: { targetBuffer: buffer },
    commitments: [
      { id: 'long-horizon', label: 'Long-horizon protected cost',
        date: due, amount: cost, confidence: 'confirmed' },
      { id: 'optional-zero', label: 'Optional residual purchase',
        amount: 1500, optional: true, confidence: 'estimated' },
    ],
  });
  const withoutOptional = F.recommend(requiredOnly, asOf, recOpts({ targetBuffer: buffer, viewDays: 14 }));
  const advice = F.recommend(both, asOf, recOpts({ targetBuffer: buffer, viewDays: 14 }));
  const days = F.knowledgeHorizon(both, asOf, {}).days;
  const hand = Math.floor((((start - cost - buffer) * 7 / days) / 5)) * 5;
  const optionalRow = (advice.majorPlans || []).find(item => item.id === 'optional-zero');

  ok(F.diffDays(asOf, due) >= 14,
    'fixture commitment is outside the 14-day display window', `${F.diffDays(asOf, due)} days away`);
  ok(advice.weekly === hand && advice.weekly === withoutOptional.weekly,
    'independent cash drain proves only the required long-horizon cost constrains today',
    `$${advice.weekly} vs hand $${hand}; required-only $${withoutOptional.weekly}`);
  ok(optionalRow && optionalRow.flexibility === 'optional',
    'Forecast still exposes the optional residual as optional, not required');
}

console.log('\n=== approximate timing travels through Forecast ===');
{
  const plan = barePlan({
    commitments: [{ id: 'approx', label: 'Approximate commitment', amount: 321,
      when: 'late Sep 2026', confidence: 'estimated' }],
  });
  const advice = F.recommend(plan, '2026-08-19', recOpts());
  const row = (advice.majorPlans || []).find(item => item.id === 'approx');
  ok(row && row.when === 'late Sep 2026',
    'Forecast.majorPlans carries approximate timing from the commitment');
}

if (failures) {
  console.error(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
