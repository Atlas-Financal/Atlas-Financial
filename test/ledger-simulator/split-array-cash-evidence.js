'use strict';
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const Fixture = require('../fixtures/budget-surface-data');

function proveSplitArrayCashEvidence() {
  const requestAt = '2026-08-20T18:00:00.000Z';
  const prevSync = '2026-08-19T17:55:00.000Z';
  const basePayload = () => {
    const p = { ...Fixture.payload(), tags: [], fetchedAt: requestAt };
    p.accounts = p.accounts.map(a => ({ ...a, balance_last_update: prevSync, updated_at: prevSync }));
    return p;
  };
  const run = payload => Live.fromObservation({
    data: Fixture.canonical(),
    payload,
    accountMap: Fixture.map,
    identity: Fixture.identity,
  });

  // Control: unified payload.accounts qualifies on the coherent previous day.
  const unified = run(basePayload());
  assert.equal(unified.data.liveOverlay.applied, true);
  assert.equal(unified.data.meta.asOf, '2026-08-19');

  // Regression: each supported split-array shape qualifies identically to unified accounts.
  for (const key of ['plaid_accounts', 'manual_accounts', 'assets']) {
    const p = basePayload();
    const list = p.accounts;
    delete p.accounts;
    p[key] = list;
    const split = run(p);
    assert.equal(split.data.liveOverlay.applied, true, `${key} split shape qualifies`);
    assert.equal(split.data.meta.asOf, '2026-08-19', `${key} keeps actual previous-day evidence date`);
    assert.equal(split.data.plan.startingCash.amount, unified.data.plan.startingCash.amount,
      `${key} matches unified startingCash`);
  }

  // Mixed split arrays (plaid_accounts + manual_accounts) also qualify identically.
  const mixedPayload = basePayload();
  const [first, ...rest] = mixedPayload.accounts;
  delete mixedPayload.accounts;
  mixedPayload.plaid_accounts = [first];
  mixedPayload.manual_accounts = rest;
  const mixed = run(mixedPayload);
  assert.equal(mixed.data.liveOverlay.applied, true, 'mixed split arrays qualify');
  assert.equal(mixed.data.meta.asOf, '2026-08-19');

  // Guard: an incoherent split-array reading (span > 60 min on same day) still fails closed.
  const straddle = basePayload();
  const straddleList = straddle.accounts.map((a, i) => ({
    ...a,
    balance_last_update: i === 0 ? '2026-08-20T15:00:00.000Z' : '2026-08-20T17:30:00.000Z',
    updated_at: i === 0 ? '2026-08-20T15:00:00.000Z' : '2026-08-20T17:30:00.000Z',
  }));
  delete straddle.accounts;
  straddle.plaid_accounts = straddleList;
  assert.throws(() => run(straddle), /conflicting-live-cash-evidence|stale-live-cash-evidence/,
    'split-array span violation still fails closed');
}

module.exports = { proveSplitArrayCashEvidence };
if (require.main === module) proveSplitArrayCashEvidence();
