'use strict';

const assert = require('node:assert/strict');
const Auto = require('../../scripts/period-history-auto-capture');
const Capture = require('../../scripts/period-history-refresh-capture');
const History = require('../../scripts/private-period-history');
const Fixture = require('../fixtures/budget-surface-data');

const period = { start: '2026-08-14', end: '2026-08-27' };
const rollover = '2026-08-28T07:00:00.000Z';
const fetchedAt = '2026-08-28T07:05:00.000Z'; // 00:05 Vancouver
const lateSync = '2026-08-28T06:20:00.000Z'; // 23:20 Vancouver the previous day
const now = () => new Date('2026-08-28T07:06:00.000Z');

function inventedReading(balanceAt = lateSync) {
  const payload = { ...Fixture.payload(), tags: [], fetchedAt };
  payload.transactionWindow.endDate = '2026-08-28';
  payload.accounts = payload.accounts.map(row => ({
    ...row, balance_last_update: balanceAt, updated_at: balanceAt,
  }));
  return { data: Fixture.canonical(), accountMap: { ...Fixture.map, scope: 'live' },
    identity: Fixture.identity, periods: [], payload };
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
  const input = inventedReading();
  const automatic = memoryArchive(), online = memoryArchive();
  assert.deepEqual(await scheduled(input, automatic), { closing: 'appended', provider: true });
  assert.deepEqual(await Capture.captureOnce({ input, store: online, now }),
    { closing: 'appended', opening: 'history-forecast-capture-failed' });

  assert.equal(automatic.rows.length, 1);
  assert.deepEqual(automatic.rows, online.rows);
  const close = automatic.rows[0];
  assert.equal(close.content.kind, 'closing');
  assert.deepEqual(close.content.period, { ...period, timezone: 'America/Vancouver' });
  assert.equal(close.content.asOf, period.end);
  assert.equal(close.content.provenance.fetchedAt, fetchedAt);
  assert.deepEqual(close.content.periodBankBalances.accounts, [
    { id: 'chequing-a', balance: 1215, evidenceDate: period.end },
    { id: 'chequing-b', balance: 160, evidenceDate: period.end },
  ]);
  assert.deepEqual(History.replayPublication(close), close.content.publication);
  const saved = structuredClone(automatic.rows);
  const next = inventedReading('2026-08-28T07:04:00.000Z');
  next.payload.accounts[0].balance = 1440;
  assert.deepEqual(await scheduled(next, automatic), { closing: 'already-captured', provider: false });
  assert.deepEqual(automatic.rows, saved);

  const sameDay = memoryArchive();
  assert.deepEqual(await scheduled(next, sameDay), { closing: 'appended', provider: true });
  assert.deepEqual(sameDay.rows[0].content.periodBankBalances.accounts[0],
    { id: 'chequing-a', balance: 1440, evidenceDate: '2026-08-28' });

  const tooOld = inventedReading('2026-08-27T06:20:00.000Z');
  const afterBalance = inventedReading();
  afterBalance.payload.transactions.push({
    id: 92900, account_id: 1001, date: '2026-08-28', amount: 40, currency: 'cad',
    payee: 'Invented next-day debit', category_id: 14, is_pending: false,
  });
  const partialWindow = inventedReading();
  partialWindow.payload.transactionWindow.endDate = period.end;
  for (const refused of [tooOld, afterBalance, partialWindow]) {
    const empty = memoryArchive();
    assert.deepEqual(await scheduled(refused, empty), { closing: 'history-forecast-capture-failed', provider: true });
    assert.equal((await Capture.captureOnce({ input: refused, store: empty, now })).closing, 'history-forecast-capture-failed');
    assert.equal(empty.rows.length, 0);
  }
}

module.exports = { provePreviousDayPeriodClose };

if (require.main === module) {
  provePreviousDayPeriodClose().then(
    () => console.log('PASS #1718 previous-day period close'),
    error => { console.error(error.stack); process.exitCode = 1; }
  );
}
