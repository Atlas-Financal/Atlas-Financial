'use strict';

// #1718 (OD-068): one freshness rule for every caller that judges a bank reading. Lunch Money gives one bank update a
// day, so a complete cohort dated the previous household day is current. The page's server entry
// (`Live.applyForServer`) already holds that rule (#1719). Two other callers used to judge it the old, same-day way:
//
//   - `Live.fromObservation`, the path the ledger-edit effects proof (`scripts/assistant-cleanup-effects.js`) and this
//     simulator's own replay (`test/ledger-simulator/replay.js`) read, refused it outright;
//   - `Live.acquireSettlementForServer` refused it, and on the served path that refusal clears the retained reading.
//
// The simulator's invented household, read through the production paginated reader. For each reading, the three
// callers must give one verdict:
//
//   - read on day D, every balance dated D: all current, dated D, at the projected stock (control);
//   - the same answer read on D + 1 with nothing new: all current, dated D, the same stock (the fix);
//   - the same answer with one posting dated D + 1 beside it: all held (control: never current);
//   - the same answer read on D + 2: all held (control: two days old is stale).
//
// The expected balances come from the simulator's provider projection of its journal, never from the code under
// test. The repository identity file holds household payee patterns, so every caller gets the simulator's invented
// identity, in memory only, for the length of this proof.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { world, date } = require('./household');
const { fetchPayload } = require('./transport');
const Live = require('../../scripts/live-plan');
const Memory = require('../../scripts/server-observation-memory');

const IDENTITY = path.join(__dirname, '..', '..', 'docs', 'connectivity', 'transaction-identity.json');
const CASH = ['chequing-a', 'chequing-b', 'savings'];

async function proveOneFreshnessRule(seed = 73, day = 5) {
  const input = world(seed, day, []);
  const sameDay = await fetchPayload(input.payload, day, null);
  const stock = Object.fromEntries(input.accountMap.mappings
    .filter(m => m.canonical && m.canonical.collection === 'cash' && CASH.includes(m.canonical.id))
    .map(m => [m.canonical.id, Number(input.payload.plaid_accounts.find(a => String(a.id) === String(m.providerAccountId)).balance)]));
  assert.deepEqual(Object.keys(stock).sort(), [...CASH].sort(), 'the simulator maps the three required cash accounts');

  const realRead = fs.readFileSync;
  fs.readFileSync = function (file, ...args) {
    if (typeof file === 'string' && path.resolve(file) === IDENTITY) return JSON.stringify(input.identity);
    return realRead.call(this, file, ...args);
  };
  const quiet = async fn => {
    const log = console.log, error = console.error;
    console.log = console.error = () => {};
    try { return await fn(); } finally { console.log = log; console.error = error; }
  };
  const cashOf = data => Object.fromEntries(data.plan.startingCash.breakdown.filter(row => CASH.includes(row.id)).map(row => [row.id, row.value]));
  const env = payload => ({ ATLAS_LIVE_OVERLAY: 'live', LUNCHMONEY_ACCESS_TOKEN: 'SYNTHETIC-CREDENTIAL-CANARY',
    ATLAS_LUNCHMONEY_API_BASE: 'http://127.0.0.1:9/v2', ATLAS_LIVE_OVERLAY_NOW: payload.fetchedAt,
    ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...input.accountMap, scope: 'live' }) });
  const evidence = payload => ({ schema: Memory.SCHEMA, payload: Memory.sourceInputs(payload) });

  // The page: the server entry.
  const page = async payload => {
    let check = null;
    const data = await quiet(() => Live.applyForServer(structuredClone(input.data), env(payload),
      { evidence: evidence(payload), onObservation: v => { check = v; } }));
    return { current: !!check && check.qualified === true, asOf: data.meta.asOf, cash: check?.qualified ? cashOf(data) : null };
  };
  // The ledger-edit effects proof and the simulator replay: `fromObservation`, which throws when it refuses.
  const observed = async payload => {
    try {
      const { data } = await quiet(() => Live.fromObservation({ data: structuredClone(input.data), payload: structuredClone(payload),
        accountMap: input.accountMap, identity: input.identity }));
      return { current: data.liveOverlay?.applied === true, asOf: data.meta.asOf, cash: cashOf(data) };
    } catch (error) {
      return { current: false, asOf: null, cash: null, refused: String(error.message).split(':')[0] };
    }
  };
  // Settlement acquisition: whether it qualifies the same retained reading.
  const settlement = async payload => {
    let check = null;
    await quiet(() => Live.acquireSettlementForServer(structuredClone(input.data), env(payload),
      { evidence: evidence(payload), onObservation: v => { check = v; } }));
    return { current: !!check && check.qualified === true };
  };
  const all = async payload => ({ page: await page(payload), observed: await observed(payload), settlement: await settlement(payload) });

  try {
    const own = await all(sameDay);
    assert.deepEqual([own.page.current, own.page.asOf, own.page.cash], [true, date(day), stock], 'control: the page reads day D current');
    assert.deepEqual([own.observed.current, own.observed.asOf, own.observed.cash], [true, date(day), stock],
      'control: fromObservation reads day D current at the same stock');
    assert.equal(own.settlement.current, true, 'control: settlement acquisition qualifies day D');

    // #1863: the same-day straddle. Required balances read ten hours apart on day D
    // (08:00 and 18:00 household time) are not one reading for any caller, even
    // though each balance is dated day D. October household time is UTC-7.
    const { providerId } = require('./household');
    // Each case is acquired after its last balance instant, so the #1718
    // acquisition refusal cannot hide the span rule from the case.
    const straddle = (payload, times) => {
      const next = structuredClone(payload);
      for (const [role, iso] of Object.entries(times)) {
        const row = next.accounts.find(a => String(a.id) === String(providerId(role)));
        row.balance_last_update = iso; row.updated_at = iso;
      }
      next.fetchedAt = date(day + 1) + 'T03:00:00.000Z';
      return next;
    };
    const early = date(day) + 'T15:00:00.000Z', late = date(day + 1) + 'T01:00:00.000Z';
    const apart = straddle(sameDay, { bills: early, pool: early, weekly: late });
    const heldSameDay = await all(apart);
    assert.deepEqual([heldSameDay.page.current, heldSameDay.observed.current, heldSameDay.settlement.current],
      [false, false, false], '#1863: a same-day reading ten hours apart is held by every caller');
    assert.equal(heldSameDay.observed.refused, 'stale-live-cash-evidence',
      '#1863: fromObservation keeps the stale refusal for the straddled same-day reading');
    // Within the approved 60-minute span the same balances are one reading for every caller.
    const within = await all(straddle(sameDay, { bills: early, pool: early, weekly: date(day) + 'T15:30:00.000Z' }));
    assert.deepEqual([within.page.current, within.observed.current, within.settlement.current], [true, true, true],
      '#1863 control: balances read thirty minutes apart on day D are current for every caller');
    assert.deepEqual(within.observed.cash, stock, '#1863 control: the within-span reading keeps the projected stock');

    // The next household day, nothing new since the balance.
    const nextDay = { ...structuredClone(sameDay), fetchedAt: date(day + 1) + 'T18:00:00.000Z',
      transactionWindow: { ...sameDay.transactionWindow, endDate: date(day + 1) } };
    const next = await all(nextDay);
    assert.deepEqual([next.page.current, next.page.asOf, next.page.cash], [true, date(day), stock],
      'precondition: the page holds the previous-day reading current, dated D');
    assert.deepEqual([next.observed.current, next.observed.asOf, next.observed.cash, next.observed.refused],
      [true, date(day), stock, undefined],
      '#1718: fromObservation (effects proof, simulator replay) gives the page\'s answer, not a refusal');
    assert.equal(next.settlement.current, true, '#1718: settlement acquisition qualifies the reading the page shows as current');

    // One posting dated D + 1 beside the same balances: held by every caller.
    const later = structuredClone(nextDay);
    const purchase = structuredClone(later.transactions.find(row => !row.is_pending && Number(row.amount) > 0));
    purchase.id = 99918001;
    purchase.date = date(day + 1);
    later.transactions.push(purchase);
    const held = await all(later);
    assert.deepEqual([held.page.current, held.observed.current, held.settlement.current], [false, false, false],
      'control: a posting dated after the balance day holds the reading for every caller');
    assert.equal(held.observed.refused, 'stale-live-cash-evidence', 'control: fromObservation keeps its stale refusal');

    // Two household days later: stale for every caller.
    const twoDays = { ...structuredClone(sameDay), fetchedAt: date(day + 2) + 'T18:00:00.000Z',
      transactionWindow: { ...sameDay.transactionWindow, endDate: date(day + 2) } };
    const stale = await all(twoDays);
    assert.deepEqual([stale.page.current, stale.observed.current, stale.settlement.current], [false, false, false],
      'control: two household days later the reading is current for no caller');
    assert.equal(stale.observed.refused, 'stale-live-cash-evidence', 'control: fromObservation keeps its stale refusal');
  } finally {
    fs.readFileSync = realRead;
  }
}

module.exports = { proveOneFreshnessRule };

if (require.main === module) {
  proveOneFreshnessRule().then(() => console.log('PASS one freshness rule for every caller (#1718)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
