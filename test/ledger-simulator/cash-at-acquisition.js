'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Memory = require('../../scripts/server-observation-memory');
const { provider } = require('../test-server-observation-memory');
const { bankReading, serve, IDENTITY, IDENTITY_RULES, PAYDAY } = require('./payday-previous-day-budget');

// All three invent the same two spending balances and the same 09:00 Vancouver
// acquisition. Only the bank's balance timestamps change.
function reading(first, last) {
  const payload = bankReading({ requestDay: PAYDAY, evidenceDay: PAYDAY });
  payload.fetchedAt = PAYDAY + 'T09:00:00-07:00';
  for (const account of payload.accounts) {
    account.balance_last_update = PAYDAY + 'T' + (account === payload.accounts[1] ? last : first) + '-07:00';
    account.updated_at = payload.fetchedAt;
  }
  payload.accounts[0].balance = 600;
  payload.accounts[1].balance = 400;
  return payload;
}

async function proveCashAtAcquisition() {
  const mock = await provider({ accountId: 731871 });
  const originalRead = fs.readFileSync;
  fs.readFileSync = (file, ...args) => {
    if (typeof file === 'string' && path.resolve(file) === IDENTITY) return JSON.stringify(IDENTITY_RULES);
    return originalRead.call(fs, file, ...args);
  };
  try {
    for (const [first, last] of [['08:00:00', '08:10:00'], ['08:50:00', '09:00:00']]) {
      const { data, observation } = await serve(reading(first, last), { mock });
      assert.equal(observation.qualified, true, 'cash read before or exactly at acquisition qualifies');
      assert.equal(observation.cashEvidenceAt, new Date(PAYDAY + 'T' + last + '-07:00').toISOString());
      assert.deepEqual(data.plan.startingCash.breakdown.slice(0, 2).map(row => row.value), [600, 400]);
    }
    const future = reading('18:00:00', '18:10:00');
    const fresh = await serve(future, { mock });
    assert.equal(fresh.observation.qualified, false, '#1871: a 09:00 acquisition cannot contain an 18:10 cash reading');
    assert.equal(fresh.observation.evidence, null);
    assert.equal(fresh.data.liveOverlay.observedCash, null);

    // Replaying at 19:00 still tests the original 09:00 acquisition.
    const replay = { schema: Memory.SCHEMA, payload: Memory.sourceInputs(future) };
    const later = await serve({ ...future, fetchedAt: PAYDAY + 'T19:00:00-07:00' }, { replay });
    assert.equal(later.observation.qualified, false, 'elapsed time cannot validate the earlier source record');
    assert.equal(later.data.liveOverlay.observedCash, null);
  } finally {
    fs.readFileSync = originalRead;
    await mock.close();
  }
}

module.exports = { proveCashAtAcquisition };
