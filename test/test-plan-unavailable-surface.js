'use strict';
/* Forecast's unavailable operating state. When liveOverlay.operatingPlan is
 * unavailable, Forecast withholds the current operating claims and keeps the
 * dated opening as its as-of; the trusted control still publishes them. The
 * old Budget page's rendering of that state (primary card, dated-plan chrome,
 * waterfall suppression) retired with that page.
 *
 * Uses the incumbent dated opening on this main (data.json) plus the same
 * fail-closed overlay fixture path as test-live-plan.js. Independent cash:
 * the startingCash breakdown sum still includes designated savings as
 * reserve evidence (L-002); Forecast dated currentBalance is household
 * chequing only. Live overlay cents are not the specification (L-006).
 * Forecast remains the calculation authority.
 *
 * `node test/test-plan-unavailable-surface.js`
 */
const fs = require('fs');
const path = require('path');
const F = require('../public/forecast.js');
const { sourceText } = require('./test-source-text');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data.json');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const near = (a, b, eps = 0.005) => Math.abs(Number(a) - Number(b)) <= eps;

function independentDatedCash(plan) {
  const rows = (plan && plan.startingCash && plan.startingCash.breakdown) || [];
  return Math.round(rows.reduce((s, r) => s + (Number(r && r.value) || 0), 0) * 100) / 100;
}

function independentChequing(plan) {
  const rows = (plan && plan.startingCash && plan.startingCash.breakdown) || [];
  return Math.round(rows.reduce((s, r) => {
    if (!r || (r.id !== 'chequing-a' && r.id !== 'chequing-b')) return s;
    return s + (Number(r.value) || 0);
  }, 0) * 100) / 100;
}

function independentBell(plan) {
  return ((plan && plan.bills) || []).find(row => row && row.id === 'bell') || null;
}

const liveData = JSON.parse(fs.readFileSync(DATA, 'utf8'));
const OPENING = String(liveData.plan.opening.asOf);
const DATED_CASH = independentDatedCash(liveData.plan);
const CHEQUING_CASH = independentChequing(liveData.plan);
const BELL = independentBell(liveData.plan);
const NOTE = 'Current plan unavailable. The dated opening is stale.';

console.log('=== 1. incumbent dated opening is still Aug 19 / $939.62 ===');
{
  ok(OPENING === '2026-08-19',
    'canonical opening on this main is still 2026-08-19');
  ok(near(DATED_CASH, 939.62),
    'independent startingCash breakdown still sums to $939.62',
    String(DATED_CASH));
  ok(near(CHEQUING_CASH, 939.04) && !near(CHEQUING_CASH, DATED_CASH),
    'independent household chequing is $939.04; designated savings stays on the breakdown',
    String(CHEQUING_CASH));
  ok(BELL && near(Number(BELL.amount), 160) && BELL.day === 15 && BELL.needsDate !== true
      && BELL.firstDue === '2026-10-15',
    'independent Bell row is standing $160, dated on the 15th from October');
}

console.log('\n=== 2. Forecast unavailable walk keeps the dated opening ===');
{
  const advice = F.recommend(liveData.plan, OPENING, {
    debts: liveData.debts,
    revolvingExtra: liveData.revolvingExtra,
    targetBuffer: liveData.plan.defaults.targetBuffer,
    operatingPlan: 'unavailable',
    operatingPlanNote: NOTE,
  });
  ok(advice.operatingPlanUnavailable === true && advice.defaultView.asOf === OPENING,
    'Forecast keeps the dated opening as-of; it does not invent a later as-of');
  ok(near(Number(advice.defaultView.currentBalance), CHEQUING_CASH),
    'Forecast dated currentBalance is the independent chequing opening');
  ok(!(advice.defaultView.undatedBills || []).some(row => row && row.id === 'bell'),
    'Forecast no longer publishes Bell as an undated needsDate row');
}


console.log('\n=== 3. trusted control publishes the normal current figures ===');
{
  const trusted = F.recommend(liveData.plan, OPENING, {
    debts: liveData.debts,
    revolvingExtra: liveData.revolvingExtra,
    targetBuffer: liveData.plan.defaults.targetBuffer,
  });
  ok(trusted.operatingPlanUnavailable !== true,
    'trusted operating plan is not marked unavailable');
  ok(near(Number(trusted.defaultView.currentBalance), CHEQUING_CASH),
    'trusted control does not move current figures');
}

console.log('\n=== 4. Forecast unavailable withhold path is in place ===');
{
  const { readForecastEngineSource } = require('./lib/engine-source');
  const forecastSrc = sourceText(readForecastEngineSource());
  ok(/function withholdCurrentOperatingClaims/.test(forecastSrc)
      && /opts\.operatingPlan !== 'unavailable'/.test(forecastSrc),
    'Forecast unavailable withhold path is unchanged by this presentation PR');
}

if (failures) {
  console.error(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
