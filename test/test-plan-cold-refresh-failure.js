'use strict';
/* PA-5 (#775) — a cold process whose first provider refresh fails must not
 * present the dated opening period as the current ("Now") operating plan.
 *
 * Synthetic overlay only (shape copied from the live-plan fail-closed path:
 * applied:false, operatingPlan:'dated-opening', no observed/effective date,
 * reason:'provider-unavailable'). No household evidence. Forecast and the
 * live-plan server are untouched; this proves Forecast's PA-5 predicate
 * (finish-line audit finding 12: the predicate is Forecast's; the classic
 * page's display helper only delegated to it, so the predicate verdicts
 * are asserted on Forecast.liveOperatingPlanUnavailable directly and the
 * caller verdicts on the production builder, Forecast.budgetRecommendInputs;
 * the page's unavailable surfaces are dropped), and that Forecast given
 * the effective verdict publishes the same answer (real public/forecast.js
 * on the invented budget-surface-data canonical() fixture: independent
 * chequing 15 + 604.49 = $619.49, Savings $0, dated 2026-08-13).
 *
 * Red on a03cf1c4 (predicate returns false for the cold-failure overlay),
 * green with the PA-5 repair.
 *
 * `node test/test-plan-cold-refresh-failure.js`
 */
const F = require('../public/forecast.js');

let failures = 0;
let passes = 0;
const ok = (cond, label, detail = '') => {
  if (cond) passes++; else failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

// The real Forecast predicate (finish-line audit finding 12). The caller
// verdicts below come from the production builder itself,
// F.budgetRecommendInputs, run on the fixture data with the synthetic
// overlay standing in for its live overlay.
const P = {
  liveOperatingPlanUnavailable: F.liveOperatingPlanUnavailable,
};

const Fixture = require('./fixtures/budget-surface-data');
const fixtureData = Fixture.canonical();
const callerVerdict = overlay =>
  F.budgetRecommendInputs(Object.assign({}, fixtureData, { liveOverlay: overlay })).operatingPlan;

// Synthetic fail-closed overlay, as served by a cold process whose first
// provider call failed (no household date was ever observed).
const coldFailed = () => ({
  schema: 'atlas-live-plan-overlay/v1',
  applied: false,
  historicalOpeningAsOf: '2026-08-13',
  effectiveAsOf: null,
  observedAsOf: null,
  overlays: [],
  note: 'Live overlay failed closed. Dated opening is unchanged.',
  reason: 'provider-unavailable',
  operatingPlan: 'dated-opening',
  operatingPlanNote: null,
});

console.log('PA-5 cold refresh failure: predicate');
ok(P.liveOperatingPlanUnavailable({}, coldFailed()) === true,
  'cold failed refresh (no observed date, failure reason) is plan-unavailable');
ok(P.liveOperatingPlanUnavailable(null, coldFailed()) === true,
  'same verdict with no advice object');
for (const reason of ['provider-unavailable', 'provider-timeout', 'observation-refused']) {
  ok(P.liveOperatingPlanUnavailable({}, Object.assign(coldFailed(), { reason })) === true,
    `any non-empty failure reason fails closed (${reason})`);
}

console.log('PA-5 cold refresh failure: unchanged paths');
ok(P.liveOperatingPlanUnavailable({}, Object.assign(coldFailed(), { operatingPlan: 'unavailable' })) === true,
  'incumbent operatingPlan:"unavailable" still unavailable');
ok(P.liveOperatingPlanUnavailable({ operatingPlanUnavailable: true }, null) === true,
  'incumbent advice.operatingPlanUnavailable still unavailable');
ok(P.liveOperatingPlanUnavailable({}, null) === false, 'no overlay: not unavailable');
ok(P.liveOperatingPlanUnavailable({}, undefined) === false, 'undefined overlay: not unavailable');
ok(P.liveOperatingPlanUnavailable({}, Object.assign(coldFailed(), { reason: null })) === false,
  'dated opening with no failure reason (no refresh attempted) unchanged');
ok(P.liveOperatingPlanUnavailable({}, Object.assign(coldFailed(), { reason: '' })) === false,
  'empty reason string unchanged');
ok(P.liveOperatingPlanUnavailable({}, Object.assign(coldFailed(), { observedAsOf: '2026-08-13' })) === false,
  'same-date observed overlay keeps incumbent verdict');
ok(P.liveOperatingPlanUnavailable({}, Object.assign(coldFailed(), { effectiveAsOf: '2026-08-13' })) === false,
  'effective date present keeps incumbent verdict');
ok(P.liveOperatingPlanUnavailable({}, Object.assign(coldFailed(), { applied: true })) === false,
  'applied overlay keeps incumbent verdict');
ok(P.liveOperatingPlanUnavailable({}, Object.assign(coldFailed(), { operatingPlan: 'live' })) === false,
  'non dated-opening plan keeps incumbent verdict');

console.log('PA-5 cold refresh failure: Forecast caller gets the same verdict');
ok(callerVerdict(coldFailed()) === 'unavailable', 'cold failed refresh: effective verdict unavailable');
ok(callerVerdict(Object.assign(coldFailed(), { reason: null })) === 'dated-opening',
  'no refresh attempted: verdict unchanged (dated-opening)');
ok(callerVerdict(Object.assign(coldFailed(), { observedAsOf: '2026-08-13' })) === 'dated-opening',
  'same-date observation: verdict unchanged');
ok(callerVerdict(Object.assign(coldFailed(), { applied: true, operatingPlan: 'live',
  observedAsOf: '2026-08-21' })) === 'live', 'qualified later-date reacquisition: verdict unchanged');
ok(callerVerdict(null) == null, 'no overlay: no verdict passed');

const data = fixtureData;
const breakdown = data.plan.startingCash.breakdown;
const chequing = breakdown.filter(r => r.id !== 'savings').reduce((a, r) => a + r.value, 0);
ok(Math.abs(chequing - 619.49) < 0.005 && breakdown.find(r => r.id === 'savings').value === 0,
  'independent oracle: fixture chequing 15 + 604.49 = $619.49, Savings $0');
const recommendWith = operatingPlan => F.recommend(data.plan, Fixture.OPENING, {
  debts: data.debts, revolvingExtra: data.revolvingExtra,
  targetBuffer: data.plan.defaults.targetBuffer, operatingPlan,
});
const effective = recommendWith(callerVerdict(coldFailed()));
ok(effective.operatingPlanUnavailable === true, 'Forecast given the effective verdict publishes plan-unavailable');
ok(Math.abs(Number(effective.defaultView.currentBalance) - 619.49) < 0.005,
  'Forecast dated currentBalance is the independent $619.49 chequing opening',
  String(effective.defaultView.currentBalance));
ok(effective.defaultView.asOf === Fixture.OPENING, 'Forecast keeps the dated as-of (no invented later date)',
  String(effective.defaultView.asOf));
ok(P.liveOperatingPlanUnavailable(effective, coldFailed()) === true,
  'display predicate and Forecast verdict agree on the cold failure');
const raw = recommendWith(coldFailed().operatingPlan);
ok(raw.operatingPlanUnavailable !== true,
  'control: the raw dated-opening verdict (pre-PA-5 caller) is what Forecast saw before',
  String(raw.defaultView && raw.defaultView.currentBalance));

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
