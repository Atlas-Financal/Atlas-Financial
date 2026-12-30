'use strict';
// The week after a Friday payday, one save attempt at a time (Amendment 3.3: saved history). The bank's balances are a
// day old from Friday midnight until Monday's update, and again after Monday midnight. The page shows each of these
// readings as good, so each must also save the close of the period that ended on Thursday. Invented data only.
const test = require('node:test');
const assert = require('node:assert/strict');
const Auto = require('../scripts/period-history-auto-capture');
const Capture = require('../scripts/period-history-refresh-capture');
const History = require('../scripts/private-period-history');
const { project } = require('../scripts/private-period-history-postgres');
const { inventedReading, servedReading, memoryArchive, projected, scheduled } = require('./ledger-simulator/previous-day-period-close');
const Forecast = require('../public/forecast');

const SAME_DAY = 'appended', DAY_OLD = 'history-reading-refused';
const week = [ // [household time, request, balances, what the new period's opening answers]
  ['Friday 04:04', '2026-08-28T11:04:00.000Z', '2026-08-28T10:30:00.000Z', SAME_DAY],
  ['Friday 20:04', '2026-08-29T03:04:00.000Z', '2026-08-29T01:30:00.000Z', SAME_DAY],
  ['Saturday 00:04', '2026-08-29T07:04:00.000Z', '2026-08-29T01:30:00.000Z', DAY_OLD],
  ['Saturday 20:04', '2026-08-30T03:04:00.000Z', '2026-08-29T01:30:00.000Z', DAY_OLD],
  ['Sunday 12:04', '2026-08-30T19:04:00.000Z', '2026-08-30T01:30:00.000Z', DAY_OLD],
  ['Monday 00:04', '2026-08-31T07:04:00.000Z', '2026-08-31T01:30:00.000Z', DAY_OLD],
  ['Monday 04:04', '2026-08-31T11:04:00.000Z', '2026-08-31T10:30:00.000Z', SAME_DAY],
  ['Tuesday 00:04', '2026-09-01T07:04:00.000Z', '2026-08-31T10:30:00.000Z', DAY_OLD],
];
function reading([, requestAt, balanceAt]) {
  const input = inventedReading(balanceAt, requestAt);
  input.payload.transactionWindow.endDate = Forecast.financialDate(requestAt); // the household's day, as the reader asks for it
  return { input, now: () => new Date(Date.parse(requestAt) + 60000) };
}

for (const attempt of week) {
  const [name, , , opening] = attempt;
  test(name + ': the page shows the reading as good, and both ways of saving save the close', async () => {
    const { input, now } = reading(attempt);
    assert.equal((await servedReading(input)).qualified, true, 'the page');
    assert.deepEqual(await scheduled(input, memoryArchive(), now), { closing: 'appended', provider: true }, 'the scheduled save');
    const store = memoryArchive();
    assert.deepEqual(await Capture.captureOnce({ input, store, now }), { closing: 'appended', opening }, 'the save after a refresh');
    // An opening that has to wait neither stops nor changes the close.
    const [close, ...rest] = store.rows;
    assert.deepEqual([close.content.kind, close.content.period.start, close.content.period.end, close.content.sourceCompleteness.status],
      ['closing', '2026-08-14', '2026-08-27', 'complete']);
    assert.equal(rest.length, opening === SAME_DAY ? 1 : 0);
  });
}

test('no reading of payday itself (a holiday before a weekend): the first one of its own day saves an opening that says when it was seen', async () => {
  const store = memoryArchive(), saturday = reading(week[2]), monday = reading(week[6]);
  await Capture.captureOnce({ input: saturday.input, store, now: saturday.now });
  const close = structuredClone(store.rows);
  assert.deepEqual(await Capture.captureOnce({ input: monday.input, store, now: monday.now }), { closing: 'already-captured', opening: 'appended' });
  assert.deepEqual(store.rows.slice(0, 1), close, 'the saved close is not touched');
  assert.deepEqual(store.rows.slice(1).map(({ content }) => [content.kind, content.period.start, content.asOf, content.planBasis]),
    [['first-observed', '2026-08-28', '2026-08-31', 'first-observed-original-unavailable']]);
});

// The same household 18 weeks later, on the same weekdays: the period is Dec 18-31 and payday is Friday, Jan 1. The monthly
// bills and the partner's pay move to the day of the month their payments now carry.
const WEEKS = 126 * 86400000;
const moved = text => text.replace(/\d{4}-\d{2}-\d{2}/g, day => new Date(Date.parse(day) + WEEKS).toISOString().slice(0, 10));
function january(requestAt, balanceAt) {
  const before = at => new Date(Date.parse(at) - WEEKS).toISOString();
  const input = JSON.parse(moved(JSON.stringify(inventedReading(before(balanceAt), before(requestAt)))));
  input.payload.transactionWindow.endDate = Forecast.financialDate(requestAt);
  for (const [id, day] of [['mortgage', 19], ['hydro', 22], ['internet', 28]]) input.data.plan.bills.find(row => row.id === id).day = day;
  input.data.plan.income.find(row => row.id === 'partner').day = 29;
  return { input, now: () => new Date(Date.parse(requestAt) + 60000) };
}

test('payday on Friday, Jan 1, and no new balance until Monday, Jan 4: the finished period is saved whole, the late start is never the plan of Jan 1', async () => {
  const lastYear = '2027-01-01T01:30:00.000Z', period = { start: '2026-12-18', end: '2026-12-31' }, store = memoryArchive();
  const save = async (reading, target) => ({
    scheduled: (await Auto.runOnce({ canonical: reading.input.data, period, windowStart: reading.input.payload.fetchedAt, now: reading.now,
      openStore: async () => memoryArchive(), buildInput: (data, payload) => ({ ...reading.input, data, payload }),
      observe: async () => ({ qualified: (await servedReading(reading.input)).qualified, evidence: { payload: reading.input.payload } }) })).closing,
    refresh: await Capture.captureOnce({ input: reading.input, store: target, now: reading.now }) });
  // Friday the balances are still those of Dec 31; on the weekend they are too old for the page as well.
  for (const [requestAt, scheduledSays, closing] of [['2027-01-01T19:04:00.000Z', 'not-due', 'history-closing-date-invalid'],
    ['2027-01-02T19:04:00.000Z', 'history-observation-unavailable', DAY_OLD], ['2027-01-03T19:04:00.000Z', 'history-observation-unavailable', DAY_OLD]]) {
    assert.deepEqual(await save(january(requestAt, lastYear), store), { scheduled: scheduledSays, refresh: { closing, opening: DAY_OLD } }, requestAt);
  }
  assert.deepEqual(store.rows, []);
  const monday = january('2027-01-04T19:04:00.000Z', '2027-01-04T17:30:00.000Z');
  assert.deepEqual(await save(monday, store), { scheduled: 'appended', refresh: { closing: 'appended', opening: 'appended' } });
  const [close, start] = store.rows;
  assert.deepEqual([close.content.kind, close.content.period.start, close.content.period.end, close.content.asOf, close.content.sourceCompleteness],
    ['closing', period.start, period.end, '2027-01-04', { status: 'complete', reasons: [] }]);
  assert.deepEqual([start.content.kind, start.content.period.start, start.content.asOf, start.content.planBasis],
    ['first-observed', '2027-01-01', '2027-01-04', 'first-observed-original-unavailable']);
  // A later reading does not turn it into the start.
  const tuesday = january('2027-01-05T19:04:00.000Z', '2027-01-05T17:30:00.000Z');
  assert.deepEqual((await save(tuesday, store)).refresh, { closing: 'already-captured', opening: 'already-captured' });
  assert.equal(store.rows.length, 2);

  // The page. While the period runs, the saved start changes nothing on it.
  const view = (day, records) => Forecast.recommend(monday.input.data.plan, day, { debts: [], periods: [], periodHistory: records })
    .payPeriodViews.find(row => row.start === '2027-01-01');
  assert.deepEqual(view('2027-01-04', [projected(start)]), view('2027-01-04', []));
  // Finished without a close: at most an estimate that carries Monday's date. It is not a saved close and nothing says Jan 1.
  const unsaved = view('2027-01-18', [projected(start)]);
  assert.equal(unsaved.capturedClose, undefined);
  assert.deepEqual([unsaved.stackSummary.surplus.basis, unsaved.stackSummary.surplus.asOf, unsaved.stackSummary.surplus.trust],
    ['last-recorded-snapshot', '2027-01-04', 'estimated']);
  // Finished with a close: the close's own figures, and the start only as an earlier capture with Monday's time.
  const after = january('2027-01-18T19:04:00.000Z', '2027-01-18T17:30:00.000Z');
  const next = History.captureClosing(after.input, { now: after.now });
  const saved = view('2027-01-18', [projected(start), project(next)]);
  assert.deepEqual([saved.capturedClose.kind, saved.capturedClose.asOf, saved.capturedClose.earlierCapturedAt],
    ['closing', '2027-01-18', '2027-01-04T19:05:00.000Z']);
  assert.equal(saved.periodBillLoad, next.content.publication.periodBillLoad);
});
