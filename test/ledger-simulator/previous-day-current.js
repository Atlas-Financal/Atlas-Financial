'use strict';

// #1719 (OD-068): Lunch Money gives one bank update a day, so a complete cohort dated the previous household day
// is current. The simulator's own invented household, read through the production paginated reader and then the
// server entry (`Live.applyForServer`, the path that holds the OD-068 rule), not `Live.fromObservation`.
//
//   - Read on day D, every balance dated D: current, dated D.
//   - The same bank answer read on D + 1, nothing dated after D: still current, dated D, the same balances.
//   - The same answer with one posting dated D + 1 beside it: held (the incumbent stale-evidence view), dated D.
//
// The expected balances come from the simulator's provider projection of its journal (the account stock it
// generated), never from the code under test. The repository identity file holds household payee patterns, so the
// server's identity read gets the simulator's invented identity, in memory only, for the length of this proof.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { world, date } = require('./household');
const { fetchPayload } = require('./transport');
const Live = require('../../scripts/live-plan');
const Memory = require('../../scripts/server-observation-memory');

const IDENTITY = path.join(__dirname, '..', '..', 'docs', 'connectivity', 'transaction-identity.json');
const CASH = ['chequing-a', 'chequing-b', 'savings'];

async function provePreviousDayCurrent(seed = 73, day = 5) {
  const input = world(seed, day, []);
  const sameDay = await fetchPayload(input.payload, day, null);
  // Independent expectation: the stock the simulator projected for each mapped cash account.
  const stock = Object.fromEntries(input.accountMap.mappings
    .filter(m => m.canonical && m.canonical.collection === 'cash' && CASH.includes(m.canonical.id))
    .map(m => [m.canonical.id, Number(input.payload.plaid_accounts.find(a => String(a.id) === String(m.providerAccountId)).balance)]));
  assert.deepEqual(Object.keys(stock).sort(), [...CASH].sort(), 'the simulator maps the three required cash accounts');
  const cashIds = new Set(input.accountMap.mappings.filter(m => m.canonical && CASH.includes(m.canonical.id)).map(m => String(m.providerAccountId)));
  for (const account of sameDay.accounts.filter(a => cashIds.has(String(a.id)))) {
    assert.equal(String(account.balance_last_update).slice(0, 10), date(day), 'precondition: every required cash balance is dated day D');
  }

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
    const cash = Object.fromEntries(data.plan.startingCash.breakdown.filter(row => CASH.includes(row.id)).map(row => [row.id, row.value]));
    return { observed: !!check, qualified: !!check && check.qualified === true, cohort: Memory.completeTransactionCohort(data),
      asOf: data.meta.asOf, reason: data.liveOverlay.retainedRefresh?.attempt?.reason || data.liveOverlay.reason || null, cash };
  };
  try {
    const own = await serve(sameDay);
    assert.deepEqual([own.qualified, own.cohort, own.asOf, own.cash], [true, true, date(day), stock],
      '#1719: the same-day simulator reading is current at the projected stock');

    // The next household day, nothing new: the posted window now runs through D + 1.
    const nextDay = { ...structuredClone(sameDay), fetchedAt: date(day + 1) + 'T18:00:00.000Z',
      transactionWindow: { ...sameDay.transactionWindow, endDate: date(day + 1) } };
    const previous = await serve(nextDay);
    assert.deepEqual([previous.qualified, previous.cohort, previous.asOf, previous.cash], [true, true, date(day), stock],
      '#1719: read the next household day with nothing new, the cohort is still current, dated D, the same stock');

    // One posted purchase dated D + 1 beside the same balances: not proof it is outside the balance, so held.
    const later = structuredClone(nextDay);
    const purchase = structuredClone(later.transactions.find(row => !row.is_pending && Number(row.amount) > 0));
    assert.ok(purchase, 'the simulator reading has a posted purchase to copy');
    purchase.id = 99919001;
    purchase.date = date(day + 1);
    later.transactions.push(purchase);
    const held = await serve(later);
    assert.deepEqual([held.observed, held.qualified, held.asOf, held.reason], [true, false, date(day), 'stale-live-cash-evidence'],
      '#1719: a posting dated after the balance day holds the previous-day cohort (the dated view, never current)');

    // Two household days later the same answer is the dated view.
    const twoDays = { ...structuredClone(sameDay), fetchedAt: date(day + 2) + 'T18:00:00.000Z',
      transactionWindow: { ...sameDay.transactionWindow, endDate: date(day + 2) } };
    const stale = await serve(twoDays);
    assert.deepEqual([stale.qualified, stale.asOf, stale.reason], [false, date(day), 'stale-live-cash-evidence'],
      '#1719: two household days later the same answer is the dated, never-current view');
  } finally {
    fs.readFileSync = realRead;
  }
}

module.exports = { provePreviousDayCurrent };

if (require.main === module) {
  provePreviousDayCurrent().then(() => console.log('PASS simulator previous-day cohort (#1719)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
