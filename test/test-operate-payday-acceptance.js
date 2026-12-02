'use strict';
/* AF-OPERATE-07 — smallest missing acceptance proof for the complete
 * decision-first household operating experience.
 *
 * AF-OPERATE-01 through -06 already independently prove historical actuals,
 * the five-question surface, payday allocation identity, between-paydays
 * trust limits, future-gravity protection vs optional residual, and
 * required-debt vs extra-principal. This suite does not re-call those
 * Forecast authorities to "prove" themselves. It checks the composed
 * contract that those slices left open: the live overlay fail-closed is
 * explicit and the incumbent answers are published without page-side
 * arithmetic. The old page's composed surface and its markup checks were
 * removed with that page (C1 S7); the Forecast-side assertions stay. `$0`
 * extra-debt allocation implies no extra-principal payment; it does not
 * imply that required contractual `requiredDebtPayments` disappear.
 */
const fs = require('fs');
const path = require('path');
const F = require('../public/forecast.js');
const O = require('../scripts/provider-observe.js');
const data = require('../data.json');
const periods = require('../public/periods.json');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
};
const near = (a, b, eps = 0.005) => Math.abs(Number(a) - Number(b)) <= eps;
const exists = file => fs.existsSync(path.join(__dirname, '..', file));

function currentAdvice() {
  const plan = data.plan;
  const asOf = data.meta.asOf;
  const priority = F.debtPriority(plan, data.debts);
  const advice = F.recommend(plan, asOf, {
    scenario: 'expected',
    targetBuffer: plan.defaults.targetBuffer,
    extraDebtMonthly: 0,
    disabled: [],
    fundingSources: plan.funding && plan.funding.options,
    debts: data.debts,
    extraFacilities: data.revolvingExtra,
    extraDebtTarget: priority.target && priority.target.id,
    periods,
    paypalPerMonth: data.paypal && data.paypal.perMonth,
  });
  return { plan, asOf, priority, advice };
}

function independentAvailable(plan, asOf) {
  const opening = (plan.startingCash.breakdown || [])
    .filter(row => row && (row.id === 'chequing-a' || row.id === 'chequing-b'))
    .reduce((sum, row) => sum + Number(row.value || 0), 0);
  let sameDayIncome = 0;
  for (const row of plan.income || []) {
    if (row.frequency === 'once' && row.date === asOf) {
      sameDayIncome += Number(row.amount || 0);
    }
  }
  return opening + sameDayIncome;
}

const PRIOR_SUITES = [
  ['AF-OPERATE-01', 'test-periods-lunchmoney.js'],
  // AF-OPERATE-02's operating-surface suite was retired with the old page (C1 S7).
  // AF-OPERATE-03's action sheet (paydayAllocationSheetHtml) had no caller and
  // was deleted with its suite; Forecast.paydayAllocation keeps its own suite.
  ['AF-OPERATE-05', 'test-operate-future-gravity.js'],
  ['AF-OPERATE-06', 'test-operate-debt-answer.js'],
];

console.log('=== campaign closeout and prior-slice proofs remain ===');
{
  const registry = new Set(require('../scripts/suite-registrations').loadSuiteRegistrations().map(([, file]) => file));
  for (const [id, file] of PRIOR_SUITES) {
    ok(exists(path.join('test', file)), `${id} independent proof ${file} remains as regression`);
    ok(registry.has(file), `${id} stays registered in npm test`);
  }
  ok(exists('docs/AF_OPERATE_PAYDAY_OPERATING_SURFACE_PLAN.md') === false,
    'the temporary AF-OPERATE campaign plan is deleted');
  ok(!exists('docs/.AF_OPERATE_07_DISPATCH.md'),
    'the temporary AF-OPERATE-07 dispatch file is deleted');
  ok(!exists('docs/AF_REFRESH_TRUSTED_STATE_LOOP_PLAN.md'),
    'the temporary AF-REFRESH campaign plan is deleted');
}

console.log('\n=== published answers: cash, identity, debt, protection, limits ===');
{
  const { plan, asOf, priority, advice } = currentAdvice();
  const alloc = advice.paydayAllocation;
  const action = advice.currentPeriodAction;
  const independentCash = independentAvailable(plan, asOf);
  const creditHeadroom = (data.revolvingExtra || []).reduce((sum, row) => {
    const limit = Number(row && row.limit);
    return sum + (isFinite(limit) ? limit : 0);
  }, 0);
  const lineSum = (alloc.lines || []).reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const extraLine = (alloc.lines || []).find(row => row && row.key === 'extra-debt');
  const requiredItems = (alloc.requiredDebtPayments && alloc.requiredDebtPayments.items) || [];
  ok(action && action.mode === 'between-paydays',
    'the dated opening is between paydays');
  ok(near(independentCash, alloc.available),
    'available cash independently equals spendable opening plus same-day income');
  ok(creditHeadroom > 0 && alloc.available + 0.005 < independentCash + creditHeadroom,
    'available credit is not treated as household cash');
  ok(near(lineSum, alloc.allocatedTotal)
    && near(lineSum + Number(alloc.remainder), alloc.available),
  'independent allocation-line sum plus remainder equals available resources');
  ok(near(action.weeklyCap, advice.weekly),
  'this week\'s spend stays Forecast.recommend.weekly');
  ok(requiredItems.length >= 1,
    'Forecast still exposes requiredDebtPayments separately from extra principal');
  const extraAllocated = Number(alloc.extraDebt.allocated);
  ok((extraAllocated === 0 && !extraLine)
    || (extraLine && near(extraLine.amount, extraAllocated)),
    'zero extra principal adds no extra-debt line; a positive extra line equals Forecast.extraDebt.allocated');
  ok(priority.status === 'ready' && priority.target
    && plan.nextDollar && plan.nextDollar.policy === 'true-surplus-highest-interest'
    && plan.nextDollar.target == null,
  'debt target comes from Forecast.debtPriority plus recorded owner policy, not a stored rank');
  const remainingUnavailable = !action || action.remainingClaim === 'unavailable';
  ok(remainingUnavailable,
    'Forecast remainingClaim stays unavailable on the committed opening');
  ok(!data.liveOverlay,
    'the committed opening carries no applied live overlay to mistake for current live truth');
}

console.log('\n=== $0 extra-debt allocation does not erase required debt ===');
{
  const { advice } = currentAdvice();
  const required = ((advice.paydayAllocation.requiredDebtPayments
    && advice.paydayAllocation.requiredDebtPayments.items) || [])
    .filter(item => item && item.label && item.amount != null);
  ok(required.length >= 1,
    'the incumbent result still has requiredDebtPayments to preserve');
}

console.log('\n=== live overlay cannot be authorized from committed git state ===');
{
  const committedMap = require('../docs/connectivity/provider-account-map.json');
  ok(Array.isArray(committedMap.mappings) && committedMap.mappings.length === 0,
    'the committed Lunch Money map contains no live account IDs');
  let reason = '';
  try {
    O.assertLiveMap(committedMap);
  } catch (err) {
    reason = String(err && err.message || err);
  }
  ok(/missing-required-cash-mapping/.test(reason),
    'the committed map fails closed and cannot authorize a live overlay',
    reason);
  ok(!exists('docs/connectivity/provider-account-map.local.json'),
    'this checkout has no local live account map');
}

if (failures) {
  console.error(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
