'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Auto = require('../../scripts/period-history-auto-capture');
const Capture = require('../../scripts/period-history-refresh-capture');
const History = require('../../scripts/private-period-history');
const Pg = require('../../scripts/private-period-history-postgres');
const Live = require('../../scripts/live-plan');
const ObservationMemory = require('../../scripts/server-observation-memory');
const Fixture = require('../fixtures/budget-surface-data');

const period = { start: '2026-08-14', end: '2026-08-27' };
const rollover = '2026-08-28T07:00:00.000Z';
const fetchedAt = '2026-08-28T07:05:00.000Z'; // 00:05 Vancouver
const lateSync = '2026-08-28T06:20:00.000Z'; // 23:20 Vancouver the previous day
const now = () => new Date('2026-08-28T07:06:00.000Z');

// SETUP (D15/G2: a close whose own source is incomplete is refused, not saved; D24/D37: a bill is ticked only by an item
// note, a ledger link or an earlier payment of its own, never by payee or amount alone). The bare Fixture world leaves the partner pay (Aug 25)
// without a receipt and hydro, internet, the card minimum and the mortgage without any evidence. The period's income is then partial
// and the close is refused. `settled` gives the same household a fully read period: the partner pay is posted, and each scheduled item has
// one earlier posted payment of its own in July (its history) and its payment inside Aug 14-27.
// The card minimum is left out of this household: the test is about when a close may be saved, not about cards.
// No account balance changes (the closing bank balances asserted below come from the reading itself), so every value below is as written.
function settled(payload, identity) {
  const row = (id, account, date, amount, payee, category, notes) => ({ id, account_id: account, date, amount, currency: 'cad',
    payee, category_id: category, is_pending: false, status: 'cleared', ...(notes ? { notes } : {}) });
  payload.transactionWindow.startDate = '2026-07-13';
  payload.transactions.push(
    row(92101, 1001, '2026-08-25', -1450, 'Synthetic partner pay', 15),
    row(92111, 1001, '2026-07-15', 1400, 'Synthetic mortgage', 16),
    row(92112, 1001, '2026-07-18', 120, 'Synthetic hydro', 16), row(92102, 1001, '2026-08-18', 120, 'Synthetic hydro', 16),
    row(92113, 1001, '2026-07-24', 85, 'Synthetic internet', 16), row(92103, 1001, '2026-08-24', 85, 'Synthetic internet', 16));
  return { ...identity, rules: [...identity.rules,
    { eventId: 'partner', payeePattern: 'Synthetic partner pay', atlasAccountId: 'chequing-a', direction: 'credit' },
    { eventId: 'hydro', payeePattern: 'Synthetic hydro', atlasAccountId: 'chequing-a', direction: 'debit' },
    { eventId: 'internet', payeePattern: 'Synthetic internet', atlasAccountId: 'chequing-a', direction: 'debit' }] };
}

function inventedReading(balanceAt = lateSync, requestAt = fetchedAt) {
  const payload = { ...Fixture.payload(), tags: [], fetchedAt: requestAt };
  payload.transactionWindow.endDate = requestAt.slice(0, 10);
  const identity = settled(payload, Fixture.identity);
  payload.accounts = payload.accounts.map(row => ({
    ...row, balance_last_update: balanceAt, updated_at: balanceAt,
  }));
  const data = Fixture.canonical();
  data.plan.obligations = data.plan.obligations.filter(row => row.id !== 'card-minimum');
  return { data, accountMap: { ...Fixture.map, scope: 'live' },
    identity, periods: [], payload };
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

// What the hosted store keeps of a row of this archive. Its append() projects the record as it was captured, and only that object vouches for
// its own commit: in a copy the commit is searched for bank text like everything else, and an invented id can stand in it by chance.
const captured = new WeakMap();
function projected(row) {
  assert.ok(captured.has(row), 'a row of memoryArchive');
  return Pg.project(captured.get(row));
}

function memoryArchive() {
  const rows = [];
  return {
    rows,
    read: async ({ revisionId } = {}) => revisionId === undefined ? rows.map(History.metadata) : rows.find(row => row.revisionId === revisionId),
    claimWindow: async () => true,
    onLoss: () => () => {},
    append: async ({ candidate }) => {
      History.contract.validateCandidate(candidate);
      const decision = History.contract.planAppend(rows, candidate);
      if (decision.status === 'append') {
        const body = { ...candidate, ...decision.chain };
        const row = { ...body, revisionId: History.contract.digest(body) };
        captured.set(row, candidate);
        rows.push(row);
        return { status: 'appended' };
      }
      return { status: decision.status };
    },
    retire: async () => {},
  };
}

// The real PostgreSQL store over an in-process table: what it keeps has been through its own append and project().
function hostedArchive() {
  return require('../fixtures/saved-history-household').archive();
}
const hydroAndSurplus = row => {
  const { bills, closeStackSurplus } = row.content.publication;
  const hydro = bills.find(bill => bill.id === 'hydro');
  return [[hydro.date, hydro.planned, hydro.actual, hydro.remaining], closeStackSurplus.amount];
};

async function scheduled(input, store, at = now) {
  return Auto.runOnce({ canonical: input.data, period, windowStart: rollover, now: at,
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
    { closing: 'history-closing-date-invalid', opening: 'history-reading-refused' });
  assert.deepEqual([automatic.rows, online.rows], [[], []]);
  // Evidence dated after the last day supplies the close, once.
  const next = inventedReading('2026-08-28T07:04:00.000Z');
  next.payload.accounts[0].balance = 1440;
  assert.deepEqual(await scheduled(next, automatic), { closing: 'appended', provider: true });
  assert.equal(automatic.rows.length, 1);
  const close = automatic.rows[0];
  assert.equal(close.content.kind, 'closing');
  assert.deepEqual(close.content.period, { ...period, timezone: 'America/Vancouver' });
  assert.equal(close.content.asOf, '2026-08-28');
  assert.deepEqual(close.content.periodBankBalances.accounts, [
    { id: 'chequing-a', balance: 1440, evidenceDate: '2026-08-28' },
    { id: 'chequing-b', balance: 160, evidenceDate: '2026-08-28' },
  ]);
  assert.deepEqual(History.replayPublication(close), close.content.publication);
  const saved = structuredClone(automatic.rows);
  assert.deepEqual(await scheduled(next, automatic), { closing: 'already-captured', provider: false });
  assert.deepEqual(automatic.rows, saved);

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
    assert.deepEqual(await scheduled(refused, empty), { closing: 'history-reading-refused', provider: true });
    assert.equal((await Capture.captureOnce({ input: refused, store: empty, now })).closing, 'history-reading-refused');
    assert.equal(empty.rows.length, 0);
  }

  // An ordinary bill that no payment proves does not hold the close: the period is saved with the bill unpaid and wholly off, and money
  // that went out under another name is spending too, so Surplus reads low, never high (Amendment 3.3). Here only the August hydro
  // payment is under a name that proves nothing. 2,600 + 1,450 income, less 1,400 + 120 + 85 bills, less 444.49 spending is 2,000.51,
  // paid or simply missing; under the other name the 120 is spending as well: 1,880.51. Saved by the store's own append.
  const unread = inventedReading('2026-08-28T07:04:00.000Z');
  unread.payload.transactions.find(row => row.id === 92102).payee = 'Synthetic cheque';
  const timed = hostedArchive(), refreshed = hostedArchive();
  assert.deepEqual(await scheduled(unread, timed.store), { closing: 'appended', provider: true });
  assert.equal((await Capture.captureOnce({ input: unread, store: refreshed.store, now })).closing, 'appended');
  for (const book of [timed, refreshed]) assert.deepEqual(book.closes().map(hydroAndSurplus), [[['2026-08-18', 120, null, 120], 1880.51]]);
  // The close is still refused, not saved, while a payment under the bill's own name is pending for part of it: 60 of the 120.
  const partWay = inventedReading('2026-08-28T07:04:00.000Z');
  Object.assign(partWay.payload.transactions.find(row => row.id === 92102), { amount: 60, is_pending: true, status: 'pending' });
  const unsaved = hostedArchive();
  assert.deepEqual(await scheduled(partWay, unsaved.store), { closing: 'history-closing-incomplete', provider: true });
  assert.equal((await Capture.captureOnce({ input: partWay, store: unsaved.store, now })).closing, 'history-closing-incomplete');
  assert.deepEqual(unsaved.closes(), [], 'an incomplete close is never saved');
  // Operating Manual, month end: with no such payment at all the bill is unpaid, not unread. The close is saved and keeps it as due.
  const unpaid = inventedReading('2026-08-28T07:04:00.000Z');
  unpaid.payload.transactions = unpaid.payload.transactions.filter(row => row.id !== 92102);
  assert.equal(unpaid.payload.transactions.length, next.payload.transactions.length - 1, 'exactly one payment is missing');
  const kept = hostedArchive();
  assert.deepEqual(await scheduled(unpaid, kept.store), { closing: 'appended', provider: true });
  assert.deepEqual(kept.closes().map(hydroAndSurplus), [[['2026-08-18', 120, null, 120], 2000.51]]);

  const nextRequest = '2026-08-29T07:05:00.000Z';
  const pastEdge = inventedReading('2026-08-29T06:20:00.000Z', nextRequest);
  assert.deepEqual(await servedReading(pastEdge),
    { qualified: true, asOf: '2026-08-28', reason: null });
  // The morning after payday the reading is dated payday: after the period, so it supplies the close.
  const morningAfter = memoryArchive();
  assert.equal((await Capture.captureOnce({ input: pastEdge, store: morningAfter,
    now: () => new Date(nextRequest) })).closing, 'appended');
  assert.deepEqual(morningAfter.rows.filter(row => row.content.kind === 'closing').map(row => row.content.asOf), ['2026-08-28']);

  const today = inventedReading('2026-08-28T17:20:00.000Z', '2026-08-28T18:00:00.000Z');
  assert.equal((await servedReading(setBillsReadTime(today, '2026-08-28T16:20:00.000Z'))).qualified, true,
    'same-day server reading at the inclusive limit still qualifies');
  assert.deepEqual(await servedReading(setBillsReadTime(today, '2026-08-28T16:19:59.000Z')),
    { qualified: false, asOf: Fixture.OPENING, reason: 'stale-live-cash-evidence' },
    'same-day server reading beyond the limit stays refused');
}

module.exports = { projected, provePreviousDayPeriodClose, inventedReading, servedReading, memoryArchive, scheduled };

if (require.main === module) {
  provePreviousDayPeriodClose().then(
    () => console.log('PASS #1718 previous-day period close'),
    error => { console.error(error.stack); process.exitCode = 1; }
  );
}
