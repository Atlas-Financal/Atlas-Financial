'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Auto = require('../../scripts/period-history-auto-capture');
const Capture = require('../../scripts/period-history-refresh-capture');
const History = require('../../scripts/private-period-history');
const Live = require('../../scripts/live-plan');
const ObservationMemory = require('../../scripts/server-observation-memory');
const Fixture = require('../fixtures/budget-surface-data');

const period = { start: '2026-08-14', end: '2026-08-27' };
const rollover = '2026-08-28T07:00:00.000Z';
const fetchedAt = '2026-08-28T07:05:00.000Z'; // 00:05 Vancouver
const lateSync = '2026-08-28T06:20:00.000Z'; // 23:20 Vancouver the previous day
const now = () => new Date('2026-08-28T07:06:00.000Z');

function inventedReading(balanceAt = lateSync, requestAt = fetchedAt) {
  const payload = { ...Fixture.payload(), tags: [], fetchedAt: requestAt };
  payload.transactionWindow.endDate = requestAt.slice(0, 10);
  payload.accounts = payload.accounts.map(row => ({
    ...row, balance_last_update: balanceAt, updated_at: balanceAt,
  }));
  return { data: Fixture.canonical(), accountMap: { ...Fixture.map, scope: 'live' },
    identity: Fixture.identity, periods: [], payload };
}

function setBillsReadTime(input, at) {
  const bills = input.payload.accounts.find(row => row.id === 1001);
  bills.balance_last_update = at;
  bills.updated_at = at;
  return input;
}

async function servedReading(input) {
  const identityPath = path.resolve(__dirname, '../../docs/connectivity/transaction-identity.json');
  const read = fs.readFileSync;
  fs.readFileSync = function (file, ...args) {
    if (typeof file === 'string' && path.resolve(file) === identityPath) return JSON.stringify(input.identity);
    return read.call(this, file, ...args);
  };
  try {
    let check;
    const data = await Live.applyForServer(input.data, {
      ATLAS_LIVE_OVERLAY: 'live',
      ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(input.accountMap),
    }, {
      evidence: { schema: ObservationMemory.SCHEMA, payload: input.payload },
      onObservation(value) { check = value; },
    });
    assert.ok(check, 'the replay evaluated the invented reading');
    return { qualified: check.qualified, asOf: data.meta.asOf, reason: data.liveOverlay.reason };
  } finally {
    fs.readFileSync = read;
  }
}

function memoryArchive() {
  const rows = [];
  return {
    rows,
    read: async () => rows.map(History.metadata),
    claimWindow: async () => true,
    onLoss: () => () => {},
    append: async ({ candidate }) => {
      History.contract.validateCandidate(candidate);
      const decision = History.contract.planAppend(rows, candidate);
      if (decision.status === 'append') {
        const body = { ...candidate, ...decision.chain };
        rows.push({ ...body, revisionId: History.contract.digest(body) });
        return { status: 'appended' };
      }
      return { status: decision.status };
    },
    retire: async () => {},
  };
}

async function scheduled(input, store) {
  return Auto.runOnce({ canonical: input.data, period, windowStart: rollover, now,
    openStore: async () => store, buildInput: (data, payload) => ({ ...input, data, payload }),
    // The scheduled writer gets a qualified transport reading here. The
    // archive must validate the supplied evidence again before appending.
    observe: async () => ({ qualified: true, evidence: { payload: input.payload } }),
  });
}

async function provePreviousDayPeriodClose() {
  const input = setBillsReadTime(inventedReading(), '2026-08-28T05:20:00.000Z');
  const served = await servedReading(input);
  assert.equal(served.qualified, true, 'a previous-day reading exactly 60 minutes apart qualifies');
  assert.equal(served.asOf, period.end);
  // The live page may show the coherent evening-before reading, but it is still dated on the period's own last day.
  // It can miss what posts late to that day, so it never supplies the close (this reverses #1718's save).
  const automatic = memoryArchive(), online = memoryArchive();
  assert.deepEqual(await scheduled(input, automatic), { closing: 'not-due', provider: true });
  assert.deepEqual(await Capture.captureOnce({ input, store: online, now }),
    { closing: 'history-closing-date-invalid', opening: 'history-forecast-capture-failed' });
  assert.deepEqual([automatic.rows, online.rows], [[], []]);
  // Evidence dated after the last day passes the date rule. This invented world has unpaid bills, so the close is
  // then judged, and refused, on completeness alone; test-saved-close-after-payday-evidence.js proves the save.
  const next = inventedReading('2026-08-28T07:04:00.000Z');
  next.payload.accounts[0].balance = 1440;
  assert.deepEqual(await scheduled(next, automatic), { closing: 'history-closing-incomplete', provider: true });
  const dated = History.captureClosing(next, { now });
  assert.deepEqual([dated.content.period.start, dated.content.asOf], [period.start, '2026-08-28']);
  assert.deepEqual(dated.content.periodBankBalances.accounts[0],
    { id: 'chequing-a', balance: 1440, evidenceDate: '2026-08-28' });
  assert.deepEqual(History.replayPublication(dated), dated.content.publication);

  const tooOld = inventedReading('2026-08-27T06:20:00.000Z');
  const afterBalance = inventedReading();
  afterBalance.payload.transactions.push({
    id: 92900, account_id: 1001, date: '2026-08-28', amount: 40, currency: 'cad',
    payee: 'Invented next-day debit', category_id: 14, is_pending: false,
  });
  const partialWindow = inventedReading();
  partialWindow.payload.transactionWindow.endDate = period.end;
  const beyondSpan = setBillsReadTime(inventedReading(), '2026-08-28T05:19:59.000Z');
  assert.equal((await servedReading(beyondSpan)).qualified, false, 'a previous-day span over 60 minutes is refused');
  for (const refused of [tooOld, afterBalance, partialWindow, beyondSpan]) {
    const empty = memoryArchive();
    assert.deepEqual(await scheduled(refused, empty), { closing: 'history-forecast-capture-failed', provider: true });
    assert.equal((await Capture.captureOnce({ input: refused, store: empty, now })).closing, 'history-forecast-capture-failed');
    assert.equal(empty.rows.length, 0);
  }

  const nextRequest = '2026-08-29T07:05:00.000Z';
  const pastEdge = inventedReading('2026-08-29T06:20:00.000Z', nextRequest);
  assert.deepEqual(await servedReading(pastEdge),
    { qualified: true, asOf: '2026-08-28', reason: null });
  // The morning after payday the reading is dated payday: after the period, so it can supply the close (here still
  // refused on completeness, for this world's unpaid bills).
  const morningAfter = memoryArchive();
  assert.equal((await Capture.captureOnce({ input: pastEdge, store: morningAfter,
    now: () => new Date(nextRequest) })).closing, 'history-closing-incomplete');
  assert.equal(morningAfter.rows.length, 0);

  const today = inventedReading('2026-08-28T17:20:00.000Z', '2026-08-28T18:00:00.000Z');
  assert.equal((await servedReading(setBillsReadTime(today, '2026-08-28T16:20:00.000Z'))).qualified, true,
    'same-day server reading at the inclusive limit still qualifies');
  assert.deepEqual(await servedReading(setBillsReadTime(today, '2026-08-28T16:19:59.000Z')),
    { qualified: false, asOf: Fixture.OPENING, reason: 'stale-live-cash-evidence' },
    'same-day server reading beyond the limit stays refused');
}

module.exports = { provePreviousDayPeriodClose };

if (require.main === module) {
  provePreviousDayPeriodClose().then(
    () => console.log('PASS #1718 previous-day period close'),
    error => { console.error(error.stack); process.exitCode = 1; }
  );
}
