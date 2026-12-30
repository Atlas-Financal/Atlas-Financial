'use strict';
// #2530. Saving an ended pay period works the bank reading out once, not once to name the period and once more to save it. The record
// must stay the one the two readings gave, and every refusal the same refusal. Invented household and an invented clock only.
const test = require('node:test');
const assert = require('node:assert/strict');
const History = require('../scripts/private-period-history');
const Forecast = require('../public/forecast');
const Live = require('../scripts/live-plan');
const { START, END, NEXT, input } = require('./fixtures/private-period-history-input');

// The old way, step for step: the period from a reading of its own, then the capture of that period.
function twice(raw, options) {
  const priorEnd = Forecast.addDays(Forecast.spendingCycle(raw.data.plan, Forecast.financialDate(raw.payload.fetchedAt)).start, -1);
  const read = Live.fromObservation({ data: raw.data, payload: raw.payload, accountMap: raw.accountMap, identity: raw.identity, periods: raw.periods,
    priorPostedBillReceipts: raw.priorPostedBillReceipts, closingDay: priorEnd }, { previousDayClosing: true, periodCapture: true });
  const asOf = require('../scripts/operating-answer').asOfFrom(read.data, {});
  const start = Forecast.spendingCycle(read.data.plan, Forecast.addDays(Forecast.spendingCycle(read.data.plan, asOf).start, -1)).start;
  return History.capture({ ...raw, kind: 'closing', periodStart: start }, options);
}
function counted(run) {
  const real = Live.fromObservation;
  let readings = 0;
  Live.fromObservation = (...args) => { readings++; return real(...args); };
  try { return { value: run(), readings }; } finally { Live.fromObservation = real; }
}
// The plan was opened on the period's first day; the bank is read on a day of the next one.
function at(day, change = () => {}) {
  const raw = input({ day, kind: 'closing', income: true });
  delete raw.kind; delete raw.periodStart; delete raw.capturedAt;
  raw.data.meta.asOf = raw.data.plan.opening.asOf = START;
  for (const row of raw.data.plan.startingCash.breakdown) row.evidenceDate = START;
  change(raw);
  return raw;
}
const clock = raw => ({ now: () => new Date(Date.parse(raw.payload.fetchedAt) + 60000) });
const outcome = run => { try { return JSON.stringify(run()); } catch (error) { return 'refused: ' + error.code; } };
const quiet = run => { const real = console.error; console.error = () => {}; try { return run(); } finally { console.error = real; } };

test('one reading, and the same record to the last byte', () => {
  for (const day of [NEXT, Forecast.addDays(NEXT, 1), Forecast.addDays(NEXT, 6), Forecast.addDays(NEXT, 13)]) {
    const { value, readings } = counted(() => History.captureClosing(at(day), clock(at(day))));
    assert.equal(readings, 1, day);
    assert.deepEqual([value.content.period.start, value.content.period.end], [START, END], day);
    assert.equal(JSON.stringify(value), JSON.stringify(twice(at(day), clock(at(day)))), day);
  }
});
test('balances a day old: saved from the second day on, refused on payday, as before', () => {
  const lag = day => raw => { for (const row of raw.payload.accounts) for (const key of ['balance_as_of', 'updated_at', 'balance_last_update']) row[key] = day + 'T17:59:00Z'; };
  for (const [day, dated, saved] of [[Forecast.addDays(NEXT, 1), NEXT, true], [NEXT, END, false]]) {
    const raw = () => at(day, lag(dated)), one = quiet(() => outcome(() => History.captureClosing(raw(), clock(raw()))));
    assert.equal(one.startsWith('{'), saved, day + ': ' + one.slice(0, 80));
    if (saved) assert.equal(one, JSON.stringify(twice(raw(), clock(raw()))), day);
    else assert.equal(one, 'refused: history-closing-date-invalid');
  }
});
test('a reading that names another period than the calendar is answered the old way', () => {
  // Forced: no real reading can say a day after the pay period it was fetched in.
  const Operating = require('../scripts/operating-answer'), real = Operating.asOfFrom, later = Forecast.addDays(NEXT, 15), raw = () => at(Forecast.addDays(NEXT, 1));
  const now = { now: () => new Date(later + 'T20:00:00Z') };
  Operating.asOfFrom = () => later;
  try {
    const one = quiet(() => counted(() => outcome(() => History.captureClosing(raw(), now))));
    assert.equal(one.readings, 3, 'the shared reading, then the two of old');
    assert.equal(one.value, quiet(() => outcome(() => twice(raw(), now))));
  } finally { Operating.asOfFrom = real; }
});
