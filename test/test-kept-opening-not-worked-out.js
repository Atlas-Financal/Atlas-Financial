'use strict';
// #2805. A running pay period that has its opening in the archive gets no second one, and the save does not work a whole page out to
// find that: with the close's page still held, that one took the host over its memory. Without one it is saved as before.
// Invented household and an invented clock only.
const test = require('node:test');
const assert = require('node:assert/strict');
const History = require('../scripts/private-period-history');
const Forecast = require('../public/forecast');
const { captureOnce } = require('../scripts/period-history-refresh-capture');
const { START, END, NEXT, input } = require('./fixtures/private-period-history-input');

async function save(day, rows, later = 60000) {
  const raw = input({ day, kind: 'closing', income: true }), kinds = [], added = [], real = History.capture;
  for (const key of ['kind', 'periodStart', 'capturedAt']) delete raw[key];
  History.capture = (given, options) => { kinds.push(given.kind); return real(given, options); };
  const store = { read: async () => rows, append: async ({ candidate }) => { added.push(candidate.content); return { status: 'appended' }; } };
  const now = () => new Date(Date.parse(raw.payload.fetchedAt) + later), said = console.error;
  console.error = () => {};
  try { return { result: await captureOnce({ input: raw, store, now }), kinds, added }; }
  finally { History.capture = real; console.error = said; }
}
const running = day => { const { start, end } = Forecast.spendingCycle(input({ day }).data.plan, day); return { start, end }; };
const opening = (kind, period) => ({ kind, period, revisionId: 'invented-' + kind });
const openings = kinds => kinds.filter(kind => ['original', 'first-observed'].includes(kind));

test('an opening that is kept is not worked out again, whichever kind it is, on payday as on a later day', async () => {
  for (const day of [NEXT, Forecast.addDays(NEXT, 3)]) for (const kind of ['original', 'first-observed', 'reconstructed']) {
    const { result, kinds, added } = await save(day, [opening(kind, running(day))]);
    assert.equal(result.opening, 'already-captured', day + ' ' + kind);
    assert.deepEqual(openings(kinds), [], day + ' ' + kind);
    assert.deepEqual(added.filter(content => content.kind !== 'closing'), [], day + ' ' + kind);
  }
});
test('a period without one gets it, as before: another period\'s opening, or a close, is none', async () => {
  const day = Forecast.addDays(NEXT, 3), before = { start: START, end: END };
  for (const rows of [[], [opening('first-observed', before)], [opening('plan-amendment', running(day))]]) {
    const { result, kinds, added } = await save(day, rows);
    assert.equal(result.opening, 'appended');
    assert.deepEqual(openings(kinds), ['first-observed']);
    assert.deepEqual(added.filter(content => content.kind === 'first-observed').map(content => content.period.start), [running(day).start]);
  }
});
test('a reading of the old period, saved after payday, still opens the old period when only the new one has its opening', async () => {
  const { result, added } = await save(END, [opening('first-observed', running(NEXT))], 86400000);
  assert.equal(result.opening, 'appended');
  assert.deepEqual(added.filter(content => content.kind === 'first-observed').map(content => content.period.start), [START]);
});
