'use strict';

// #1716: the served same-day transfer, the retained dated picture and the
// within-span recovery are checked first. Then use the simulator's own
// household through the production paginated reader and server entry.
// On day D + 1 the bank answer's required cash balances are all dated D:
//   - read together (the simulator's own sync instant): current, dated D, at the projected stock;
//   - Bills read at 08:00 Pacific and the Weekly account at 23:30 Pacific on D: not one reading, held.
// Expected balances come from the simulator's provider projection, never from the code under test. The server's
// identity read gets the simulator's invented identity, in memory only, for the length of this proof.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { world, date, providerId } = require('./household');
const { fetchPayload } = require('./transport');
const Live = require('../../scripts/live-plan');
const Memory = require('../../scripts/server-observation-memory');
const { proveServedCashReadSpan } = require('../test-cash-cohort-read-span');

const IDENTITY = path.join(__dirname, '..', '..', 'docs', 'connectivity', 'transaction-identity.json');

async function proveCashReadSpan(seed = 73, day = 5) {
  await proveServedCashReadSpan();
  const input = world(seed, day, []);
  const sameDay = await fetchPayload(input.payload, day, null);
  const stockOf = role => Number(input.payload.plaid_accounts.find(a => a.id === providerId(role)).balance);
  const nextDay = { ...structuredClone(sameDay), fetchedAt: date(day + 1) + 'T18:00:00.000Z',
    transactionWindow: { ...sameDay.transactionWindow, endDate: date(day + 1) } };
  const realRead = fs.readFileSync;
  fs.readFileSync = function (file, ...args) {
    if (typeof file === 'string' && path.resolve(file) === IDENTITY) return JSON.stringify(input.identity);
    return realRead.call(this, file, ...args);
  };
  const serve = async payload => {
    let check = null;
    const env = { ATLAS_LIVE_OVERLAY: 'live', LUNCHMONEY_ACCESS_TOKEN: 'SYNTHETIC-CREDENTIAL-CANARY',
      ATLAS_LUNCHMONEY_API_BASE: 'http://127.0.0.1:9/v2', ATLAS_LIVE_OVERLAY_NOW: payload.fetchedAt,
      ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...input.accountMap, scope: 'live' }) };
    const log = console.log, error = console.error;
    console.log = console.error = () => {};
    let data;
    try {
      data = await Live.applyForServer(structuredClone(input.data), env, {
        evidence: { schema: Memory.SCHEMA, payload: Memory.sourceInputs(payload) }, onObservation: v => { check = v; } });
    } finally { console.log = log; console.error = error; }
    const value = id => data.plan.startingCash.breakdown.find(row => row.id === id)?.value;
    return { observed: !!check, qualified: !!check && check.qualified === true, asOf: data.meta.asOf,
      reason: data.liveOverlay.retainedRefresh?.attempt?.reason || data.liveOverlay.reason || null,
      bills: value('chequing-a'), weekly: value('chequing-b') };
  };
  try {
    const together = await serve(nextDay);
    assert.deepEqual([together.qualified, together.asOf, together.bills, together.weekly], [true, date(day), stockOf('bills'), stockOf('weekly')],
      '#1716: required balances read together on D are one reading, current on D + 1 at the projected stock');
    // August-to-October household time is UTC-7: 08:00 Pacific = 15:00Z on D; 23:30 Pacific = 06:30Z on D + 1.
    const apart = structuredClone(nextDay);
    const at = (role, iso) => { const a = apart.accounts.find(row => String(row.id) === String(providerId(role)));
      a.balance_last_update = iso; a.updated_at = iso; };
    at('bills', date(day) + 'T15:00:00.000Z');
    at('weekly', date(day + 1) + 'T06:30:00.000Z');
    const held = await serve(apart);
    assert.deepEqual([held.observed, held.qualified, held.reason], [true, false, 'stale-live-cash-evidence'],
      '#1716: required balances read fifteen and a half hours apart on D are not one reading: held, never current');
  } finally {
    fs.readFileSync = realRead;
  }
}

module.exports = { proveCashReadSpan };

if (require.main === module) {
  proveCashReadSpan().then(() => console.log('PASS simulator required cash read span (#1716)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
