'use strict';

const assert = require('node:assert/strict');
const Fixture = require('../fixtures/budget-surface-data');
const { provider, environment, CLOCK } = require('../test-server-observation-memory');
const { providerPayload } = require('./early-employer-picture');
const { loadStackPage } = require('../lib/budget-page-harness');
const { buildPacket } = require('../../scripts/assistant-packet');
const Live = require('../../scripts/live-plan');

function packetFor(data) {
  return buildPacket({ data, periods: { monthly: [] }, questionsMarkdown: '', env: {}, now: CLOCK });
}

async function proveAssistantCashOpeningDate() {
  const canonical = Fixture.canonical();
  canonical.plan.income = canonical.plan.income.filter(row => row.id === 'payroll');
  const mock = await provider({ accountId: 731885 });
  const preload = require.resolve('./early-employer-picture').replace(/\\/g, '/');
  const env = { ...environment(mock.base), ATLAS_INVENTED_EARLY_EMPLOYER: '1',
    NODE_OPTIONS: '--require "' + preload + '"' };
  const controller = require.resolve('../../scripts/server-live-refresh');
  const savedController = require.cache[controller];
  const savedClock = Date.now;
  try {
    Date.now = () => Date.parse(CLOCK);
    delete require.cache[controller];
    mock.payload(providerPayload(true));
    const held = await require(controller).serve(canonical, env, { forceRefresh: true });
    assert.equal(held.liveOverlay.operatingPlan, 'unavailable');
    assert.equal(held.liveOverlay.retainedRefresh, undefined, 'the first reading has no prior live picture');
    assert.equal(held.plan.opening.incomeReconciliation.issues[0].reason, 'posted-income-occurrence-unresolved');

    const oldTotal = (1500 + 60449) / 100;
    const newCents = 194811 + 16000;
    const page = await loadStackPage({ data: held });
    assert.equal(page.status(), 'rendered');
    const { recommendation, plan, Forecast } = page.context();
    const posted = recommendation.defaultView.currentBalancePublication;
    assert.deepEqual([posted.amount, posted.effectiveDate], [1948.11, Fixture.AS_OF], 'the Bills reading belongs to the new day');
    assert.equal(Math.round(Forecast.spendableHouseholdCash(plan) * 100), newCents, 'the overlaid rows contain both new posted balances');
    assert.equal(held.liveOverlay.historicalOpeningAsOf, Fixture.OPENING);
    const active = recommendation.payPeriodViews.find(row => row.role === 'active');
    assert.equal(active.fromTodayFunding.status, 'unavailable');

    const heldPacket = packetFor(held);
    assert.equal(heldPacket.forecast.recommendation.status, 'unavailable');
    const cash = heldPacket.current.spendableHouseholdCash;
    assert.equal(cash.value, null, 'the overlaid rows cannot prove spendable cash at the historical opening');
    assert.equal(cash.status, 'unavailable');

    // Without an applied overlay the original opening rows still exist. Leave
    // card coverage out of this control to exercise the dated-cash publication.
    const original = Fixture.canonical();
    delete original.plan.cardPurchaseCoverage;
    mock.mode('failure');
    const dated = await Live.applyForServer(original, env);
    assert.equal(dated.liveOverlay.operatingPlan, 'dated-opening');
    const opening = packetFor(dated).current.spendableHouseholdCash;
    assert.deepEqual([opening.status, opening.value, opening.asOf, opening.current],
      ['dated-opening', oldTotal, Fixture.OPENING, false]);
  } finally {
    Date.now = savedClock;
    if (savedController) require.cache[controller] = savedController;
    else delete require.cache[controller];
    await mock.close();
  }
}

module.exports = { proveAssistantCashOpeningDate };

if (require.main === module) {
  proveAssistantCashOpeningDate().catch(error => { console.error(error); process.exitCode = 1; });
}
