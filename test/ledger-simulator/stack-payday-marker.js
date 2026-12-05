'use strict';
// #2095 / owner decision (Dale, 2026-11-17): the Budget (Stack) page shows a plain marker when Forecast's payday
// funding check found a shortfall ("Payday shortfall reported", marker only, no amount) or could not run ("Payday check
// unavailable"), and nothing when the check is ready with nothing short. Invented provider observation -> the real Stack
// shell. Each state is its own world, so a changed verdict changes the printed marker: ample cash prints nothing, thin
// cash prints the shortfall marker, and an unknown chequing opening (the check cannot run) prints the unavailable line.
// The page reads two published verdicts only (paydayAllocation shortfalls, the active period's fromTodayFunding status);
// it computes nothing and prints no figure.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const identity = { rules: [], billPaymentPayees: [] };
const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldPath = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfill = require.resolve('../fixtures/card-backfill-data');
function loadWorld() {
  const modules = [registry, backfill, worldPath];
  const prior = modules.map(id => require.cache[id]);
  require.cache[registry] = { id: registry, loaded: true, exports: identity };
  try { return require(worldPath).world; }
  finally {
    modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; });
  }
}
async function marker(bills, weekly, afterOverlay) {
  const input = loadWorld()([['card', 10, null, 'purchase']], { identity, edit(candidate) {
    candidate.payload.accounts[0].balance = candidate.data.plan.startingCash.breakdown[0].value = bills;
    candidate.payload.accounts[1].balance = candidate.data.plan.startingCash.breakdown[1].value = weekly;
  } });
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  if (afterOverlay) afterOverlay(data);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const element = page.document.__root.querySelector('[data-stack-payday-marker]');
  const active = page.context().recommendation.payPeriodViews.find(view => view.role === 'active');
  return { text: element.textContent, attributes: { ...element.attributes }, funding: active.fromTodayFunding.status };
}
async function proveStackPaydayMarker() {
  const ample = await marker(5000, 2000);
  assert.deepEqual([ample.funding, ample.text, ample.attributes], ['ready', '', {}], 'cash covers the need: no marker');

  const thin = await marker(5, 0);
  assert.equal(thin.funding, 'funding-gap');
  assert.equal(thin.text, 'Payday shortfall reported');
  assert.deepEqual(Object.keys(thin.attributes), ['data-shortfall-reported']);
  assert.doesNotMatch(thin.text, /\d|\$/, 'marker only: no amount');

  const unknown = await marker(5000, 2000, data => { data.plan.startingCash.breakdown[1].value = null; });
  assert.equal(unknown.funding, 'unavailable');
  assert.equal(unknown.text, 'Payday check unavailable');
  assert.deepEqual(Object.keys(unknown.attributes), ['data-shortfall-unavailable']);
  assert.doesNotMatch(unknown.text, /\d|\$/, 'neutral line: no amount');
}
module.exports = { proveStackPaydayMarker };
