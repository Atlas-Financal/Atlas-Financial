'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Live = require('../../scripts/live-plan');
const Memory = require('../../scripts/server-observation-memory');
const { date, providerId, world } = require('./household');
const { fetchPayload } = require('./transport');
const { loadStackPage } = require('../lib/budget-page-harness');

const SEED = 73;
const DAY = 5;
const STALE = 'stale-live-cash-evidence';
const stamp = day => date(day) + 'T18:00:00.000Z';

async function observe(kind) {
  const sourceDay = kind === 'coherent-yesterday' ? DAY - 1 : DAY;
  const input = world(SEED, sourceDay, []);
  input.payload.fetchedAt = stamp(DAY);
  input.payload.transactionWindow.endDate = date(DAY);
  const weekly = input.payload.plaid_accounts.find(row => row.id === providerId('weekly'));
  if (kind === 'undated') delete weekly.balance_last_update;
  if (kind === 'conflict') input.payload.plaid_accounts.push({ ...weekly, balance: '333.33' });
  if (kind === 'missing') input.payload.plaid_accounts = input.payload.plaid_accounts.filter(row => row !== weekly);
  const evidence = await fetchPayload(input.payload, DAY, kind === 'mixed' ? 'account-behind' : null, input.previousWeekly);
  const env = { ATLAS_LIVE_OVERLAY: 'live', LUNCHMONEY_ACCESS_TOKEN: 'SYNTHETIC-CREDENTIAL-CANARY',
    ATLAS_LUNCHMONEY_API_BASE: 'http://127.0.0.1:9/v2',
    ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...input.accountMap, scope: 'live' }) };
  const identityPath = path.resolve(__dirname, '../../docs/connectivity/transaction-identity.json');
  const read = fs.readFileSync;
  fs.readFileSync = (file, ...options) => {
    if (typeof file !== 'string' || path.resolve(file) !== identityPath) return read(file, ...options);
    const identity = JSON.stringify(input.identity);
    return options[0] ? identity : Buffer.from(identity);
  };
  try {
    let receipt;
    const data = await Live.applyForServer(input.data, env, {
      evidence: { schema: Memory.SCHEMA, payload: evidence },
      onObservation(check) { receipt = check; },
    });
    return { data, receipt, opening: input.data.plan.startingCash.breakdown };
  } finally { fs.readFileSync = read; }
}

async function render(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const recommendation = page.context().recommendation;
  const active = recommendation.payPeriodViews.find(view => view.start === page.selectedKey());
  assert.equal(active.role, 'active');
  const next = recommendation.payPeriodViews.find(view => view.timelineRole === 'next');
  assert.ok(next && page.periodKeys().includes(next.start), 'the next chip survives a cold refusal');
  // The served refresh-trust record (scripts/refresh-trust.js) is the text the household is given about the refusal;
  // the Stack page carries it in its context. Its published limit and note texts are read, not the retired page's markup.
  const served = page.context().data.refreshTrust;
  const trust = [...(served.coverageLimits || []), ...(served.unresolvedMaterial || [])].map(row => row.text).join(' ');
  return { active, next, trust, waterfall: page.blockHtml('waterfall') };
}

async function proveCashRefusalPresentation() {
  const prior = await observe('coherent-yesterday');
  assert.equal(prior.receipt.qualified, true);
  assert.equal(prior.data.meta.asOf, date(DAY - 1));
  const saved = await render(prior.data);
  assert.ok(Number.isFinite(saved.active.stackSummary.surplus.amount));

  for (const [kind, reason, limit] of [
    ['mixed', STALE, STALE],
    ['missing', 'missing-live-cash-evidence', 'missing-live-cash-evidence'],
    ['undated', STALE, 'unknown-value'],
    ['conflict', STALE, 'conflicting-observations'],
  ]) {
    const failed = await observe(kind);
    assert.equal(failed.receipt?.qualified, false, kind);
    assert.equal(failed.data.liveOverlay.applied, false, kind);
    assert.equal(failed.data.liveOverlay.reason, reason, kind + ' retains the cohort refusal');
    assert.deepEqual(failed.data.plan.startingCash.breakdown, failed.opening, kind + ' retains the dated opening');
    const cold = Live.withoutCompleteRefresh(failed.data);
    const shown = await render(cold);
    const summary = shown.active.stackSummary;
    assert.equal(shown.active.operatingPlanUnavailable, true, kind);
    assert.deepEqual([summary.income.total.amount, summary.surplus.amount, summary.billsAccount.now.amount,
      shown.active.budgetHold, shown.active.balanceAfterDeductions, shown.next.opening], [null, null, null, null, null, null], kind);
    assert.match(shown.waterfall, /Surplus after deductions<\/div>[^\n]*class="wf-dash"[^>]*>\u2014<\/span>/u, kind);
    assert.ok(cold.refreshTrust.coverageLimits.some(row => row.id === limit), '#1714 ' + kind + ' has its own trust reason');
    assert.equal(/Live balances were not fresh enough/.test(shown.trust), kind === 'mixed', kind);
    if (kind === 'undated' || kind === 'conflict') {
      assert.match(shown.trust, /Live overlay was not applied\. The dated opening remains in force\./, kind);
    }
    if (kind === 'mixed') {
      const held = Live.withLatestCompleteRefresh({ data: prior.data, checkedAt: stamp(DAY - 1) }, {
        source: 'provider', checkedAt: stamp(DAY), attemptedAt: stamp(DAY), reason,
      });
      assert.equal(held.liveOverlay.retainedRefresh.asOf, date(DAY - 1));
      assert.equal(held.liveOverlay.retainedRefresh.attempt.qualified, false);
      assert.equal(held.refreshTrust.displayState, 'attention-needed');
      assert.equal((await render(held)).waterfall, saved.waterfall, 'the retained picture contains no mixed-day values');
    }
  }
}

module.exports = { proveCashRefusalPresentation };
