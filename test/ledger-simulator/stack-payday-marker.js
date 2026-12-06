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
async function marker(bills, weekly, afterOverlay, options = {}) {
  const input = loadWorld()([['card', 10, null, 'purchase']], { identity, edit(candidate) {
    candidate.payload.accounts[0].balance = candidate.data.plan.startingCash.breakdown[0].value = bills;
    candidate.payload.accounts[1].balance = candidate.data.plan.startingCash.breakdown[1].value = weekly;
  } });
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  if (afterOverlay) afterOverlay(data);
  let Forecast;
  if (options.noCard || options.saved) {
    const original = require('../../public/forecast');
    Forecast = { ...original, recommend(...args) {
      const recommendation = original.recommend(...args);
      if (!options.noCard) return recommendation;
      return { ...recommendation, payPeriodViews: recommendation.payPeriodViews.map(view => ({
        ...view, stackSummary: { ...view.stackSummary, billsAccount: null },
      })) };
    } };
    if (options.saved) Forecast.savedBudgetCloseDisplay = () => ({ ...options.saved });
  }
  const page = await loadStackPage({ data, Forecast });
  assert.equal(page.status(), 'rendered');
  if (options.saved) assert.equal(page.selectedKey(), options.saved.start, 'saved close is selected');
  const element = page.document.__root.querySelector('[data-stack-payday-marker]');
  const active = page.context().recommendation.payPeriodViews.find(view => view.role === 'active');
  const cards = page.blockHtml('cards');
  const summary = cards.match(/data-stack-card="billsacct"[^>]*>\s*<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1];
  const markers = html => [...(html || '').matchAll(/<span[^>]*data-shortfall-(reported|unavailable)[^>]*>([^<]*)<\/span>/g)]
    .map(match => [match[1], match[2]]);
  assert.deepEqual(markers(cards), markers(summary), 'never put the marker elsewhere among the cards');
  if (options.switchPeriod) {
    const current = page.selectedKey();
    const other = page.periodKeys().find(key => key !== current);
    assert.ok(other, 'invented picture has a second period');
    assert.equal(page.selectPeriod(other), other);
    assert.deepEqual(markers(page.blockHtml('cards')), [], 'never attach the current verdict to another period card');
    assert.equal(element.textContent, 'Payday shortfall reported', 'keep the original header fallback when no current card is visible');
    assert.equal(page.selectPeriod(current), current);
    assert.equal(element.textContent, '', 'returning to the Bills card clears the previous header marker');
  }
  return { header: element.textContent, marks: markers(summary), hasCard: !!summary, funding: active.fromTodayFunding.status };
}
async function proveStackPaydayMarker() {
  const ample = await marker(5000, 2000);
  assert.deepEqual(ample, { funding: 'ready', header: '', marks: [], hasCard: true }, 'cash covers the need: no marker');

  const thin = await marker(5, 0, null, { switchPeriod: true });
  assert.deepEqual(thin, { funding: 'funding-gap', header: '', marks: [['reported', 'Payday shortfall reported']], hasCard: true },
    'one amount-free shortfall marker in the closed Bills card and none in the header');

  const omitWeekly = data => { data.plan.startingCash.breakdown[1].value = null; };
  const unknown = await marker(5000, 2000, omitWeekly);
  assert.deepEqual(unknown, { funding: 'unavailable', header: '', marks: [['unavailable', 'Payday check unavailable']], hasCard: true },
    'one amount-free neutral marker in the closed Bills card and none in the header');

  const absent = await marker(5000, 2000, omitWeekly, { noCard: true });
  assert.deepEqual(absent, { funding: 'unavailable', header: 'Payday check unavailable', marks: [], hasCard: false },
    'without a Bills card, retain the existing header location');
  const saved = await marker(5000, 2000, omitWeekly, { saved: {
    start: '2026-08-07', end: '2026-08-20', role: 'lookback', timelineRole: 'past',
    lookback: true, capturedClose: { source: 'period-history' }, bills: [],
  } });
  assert.deepEqual(saved, { funding: 'unavailable', header: '', marks: [], hasCard: false },
    'a saved close still suppresses the current marker');
}
module.exports = { proveStackPaydayMarker };
