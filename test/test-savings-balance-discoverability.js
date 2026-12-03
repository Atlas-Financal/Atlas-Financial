'use strict';
// Invented observer -> Forecast. The expected reported savings figure is
// supplied independently: 95 + 24 = 119, never a sum in a page script. The
// Forecast packet publishes the combined reported balance with its amount,
// provider-reported evidence, balance dates, freshness and pending state; a
// missing, foreign-currency or unlinked account publishes it as unavailable.
const assert = require('node:assert/strict');
const path = require('node:path');
const root = process.env.ATLAS_TEST_APP_ROOT || path.join(__dirname, '..');
const F = require(path.join(root, 'public/forecast'));
const O = require(path.join(root, 'scripts/provider-observe'));
const fx = require('./fixtures/savings-v2-observation-data');

const expected = {
  'valid-v2': { amount: 119, from: '2026-10-05', through: '2026-10-05', freshness: 'current', pendingState: 'clear' },
  'stale-date': { amount: 119, from: '2026-10-04', through: '2026-10-05', freshness: 'dated', pendingState: 'clear' },
  'stale-both': { amount: 119, from: '2026-09-30', through: '2026-09-30', freshness: 'dated', pendingState: 'clear' },
  'pending-movement': { amount: 119, from: '2026-10-05', through: '2026-10-05', freshness: 'current', pendingState: 'unresolved' },
  'negative-stale': { amount: -3.12, from: '2026-10-04', through: '2026-10-05', freshness: 'dated', pendingState: 'clear' },
  'zero-stale': { amount: 0, from: '2026-10-04', through: '2026-10-04', freshness: 'dated', pendingState: 'clear' },
  'sender-unknown': { amount: 119, from: '2026-10-05', through: '2026-10-05', freshness: 'current', pendingState: 'clear' },
};
let checks = 0;
for (const mode of ['valid-v2', 'stale-date', 'stale-both', 'pending-movement', 'negative-stale', 'zero-stale',
  'sender-unknown', 'missing-date', 'missing-account', 'foreign-currency']) {
  const input = fx.input(mode);
  const report = O.observe({ provider: 'lunchmoney', ...input });
  input.data.plan.savingsPoolObservation = report.savingsPools;
  // Deliberately disagreeing stored opening figures are never the report.
  input.data.plan.startingCash.heldElsewhere[0].value = 9876.54;
  const before = JSON.stringify(input);
  const advice = F.recommend(input.data.plan, input.data.meta.asOf,
    { weeklyVariable: 40, debts: input.data.debts, ...input.data.liveOverlay });
  const packet = F.savingsFundingPublication(advice.savingsFunding, { asOf: input.data.meta.asOf, advice });
  const stock = packet.stock?.reportedStock;
  assert.ok(stock, mode + ': the Savings packet directly publishes a report or unavailable');
  const missing = ['missing-date', 'missing-account', 'foreign-currency'].includes(mode);
  if (missing) {
    assert.equal(stock.status, 'unavailable'); assert.equal(stock.amount, null);
    assert.equal(stock.trust, 'unknown'); assert.equal(stock.evidenceTrust, 'unknown');
    assert.equal(stock.balanceFrom, null); assert.deepEqual(stock.balanceDates, []);
  } else {
    const want = expected[mode];
    assert.equal(stock.status, 'ready'); assert.equal(stock.amount, want.amount);
    assert.equal(stock.currency, 'CAD'); assert.equal(stock.nonAdditive, true);
    assert.equal(stock.evidenceTrust, 'provider-reported');
    assert.equal(stock.balanceFrom, want.from); assert.equal(stock.balanceThrough, want.through);
    assert.equal(stock.freshness, want.freshness); assert.equal(stock.pendingState, want.pendingState);
    assert.equal(stock.balanceDates.length, 2);
    assert.notEqual(stock.amount, 9876.54, mode + ': the stored opening figure is never the report');
  }
  assert.equal(JSON.stringify(input), before, mode + ': publishing changes no inputs');
  checks++;
}
// G2: before the combined policy applies, a failed refresh still publishes
// the last dated report on the inventory even when the daily stock omits it.
const H = require('./acceptance/harness');
const Live = require(path.join(root, 'scripts/live-plan'));
const w = H.baseWorld(); w.savingsPool = {};
w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
const good = H.dataOf(w).data;
const failed = structuredClone(good);
failed.meta.asOf = failed.plan.opening.asOf = '2026-10-13';
failed.plan.savingsEarmarks.allocationPolicy.effectiveFrom = '2026-10-14';
failed.plan.savingsPoolObservation = { asOf: '2026-10-13', accounts: [] };
failed.liveOverlay = { applied: false, operatingPlan: 'unavailable' };
const carried = Live.withCarriedSavingsEvidence(failed, good);
const carriedAdvice = F.recommend(carried.plan, carried.meta.asOf, { operatingPlan: 'unavailable' });
assert.equal(carriedAdvice.savingsInventory.reportedStock.freshness, 'carried');
assert.equal(carriedAdvice.savingsFunding.stock?.reportedStock, undefined);
assert.equal(carriedAdvice.savingsInventory.reportedStock.status, 'ready');
assert.equal(carriedAdvice.savingsInventory.reportedStock.amount, 1000);
assert.equal(carriedAdvice.savingsInventory.reportedStock.balanceFrom, '2026-10-14');
assert.equal(carriedAdvice.savingsInventory.reportedStock.balanceThrough, '2026-10-14');
const legacy = require('./fixtures/savings-earmarks');
const currentLegacy = F.savingsInventory(legacy.observedPlan(), legacy.AS_OF);
assert.equal(currentLegacy.reportedStock.freshness, 'current');
assert.equal(currentLegacy.reportedStock.amount, 445.25, 'independently current provider-qualified legacy accounts are not labelled old');
console.log('Savings balance discoverability: ' + checks + ' observer/Forecast scenarios checked');
