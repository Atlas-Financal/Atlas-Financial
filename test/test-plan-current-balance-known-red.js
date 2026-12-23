'use strict';
/* Known red (D782), moved unchanged from test-plan-unavailable-surface.js; the two checks go back there when green.
 * The dated plan withholds the allocation (budgetTargets: an essential budget target is unavailable), and
 * planDefaultView (forecast-period-waterfall.js) does not treat that as unknown, so runningLeftoverFromAlloc rounds the
 * blank to 0.00 in defaultView.currentBalance. No page, script or assistant packet reads that field.
 *
 * Uses the incumbent dated opening (data.json), as the file it came from does.
 *
 * `node test/test-plan-current-balance-known-red.js`
 */
const fs = require('fs');
const path = require('path');
const F = require('../public/forecast.js');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data.json');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const near = (a, b, eps = 0.005) => Math.abs(Number(a) - Number(b)) <= eps;

function independentChequing(plan) {
  const rows = (plan && plan.startingCash && plan.startingCash.breakdown) || [];
  return Math.round(rows.reduce((s, r) => {
    if (!r || (r.id !== 'chequing-a' && r.id !== 'chequing-b')) return s;
    return s + (Number(r.value) || 0);
  }, 0) * 100) / 100;
}

const liveData = JSON.parse(fs.readFileSync(DATA, 'utf8'));
const OPENING = String(liveData.plan.opening.asOf);
const CHEQUING_CASH = independentChequing(liveData.plan);
const NOTE = 'Current plan unavailable. The dated opening is stale.';

console.log('=== Forecast unavailable walk keeps the dated opening ===');
{
  const advice = F.recommend(liveData.plan, OPENING, {
    debts: liveData.debts,
    revolvingExtra: liveData.revolvingExtra,
    targetBuffer: liveData.plan.defaults.targetBuffer,
    operatingPlan: 'unavailable',
    operatingPlanNote: NOTE,
  });
  ok(near(Number(advice.defaultView.currentBalance), CHEQUING_CASH),
    'Forecast dated currentBalance is the independent chequing opening');
}

console.log('\n=== trusted control publishes the normal current figures ===');
{
  const trusted = F.recommend(liveData.plan, OPENING, {
    debts: liveData.debts,
    revolvingExtra: liveData.revolvingExtra,
    targetBuffer: liveData.plan.defaults.targetBuffer,
  });
  ok(near(Number(trusted.defaultView.currentBalance), CHEQUING_CASH),
    'trusted control does not move current figures');
}

if (failures) {
  console.error(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
