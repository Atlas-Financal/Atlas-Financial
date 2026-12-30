'use strict';
/* A payment that two bill names could claim stays undecided, but it keeps open only the pay periods it touches: by its own day, or by a due
 * date it could pay (Operating Manual, month end: a bill stays in its own due period). Every other finished period is saved as usual.
 * The receipt names each such payment (its mark, never its text) and its days; where they cannot be read, the save refuses as before.
 * Invented household and hand figures of test-undecided-bill-saved-reading.js: the Oct 14 payment of 120 is "hydro" or "hydro, old".
 *   Nov 20 to Dec 3: 1,000 - 200 = 800. Dec 4 to 17: 1,000 - 120 - 200 = 680. Dec 18 to 31: 1,000 - 200 = 800.
 * The save after a refresh in the real server and the scheduled save; a row is kept only through the real archive's own check.
 * `node test/test-undecided-older-payment-close.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const { using, monthly, old, paid, ITEM, hydro, undecided, surplus, NOVEMBER, DECEMBER, Atlas, T } = require('./test-undecided-bill-saved-reading');
const Auto = require('../scripts/period-history-auto-capture');
const { memoryArchive } = require('./ledger-simulator/previous-day-period-close');
const History = require('../scripts/private-period-history');
const WAITS = 'history-closing-incomplete', OCTOBER = ['2026-10-14 hydro+hydro-old'];
const EARLIER = { start: '2026-11-06', end: '2026-11-19' }, LAST = { start: '2026-12-18', end: '2026-12-31' };
// What was saved: each close, whole. The archive in memory takes a row only through the real archive's own check (project).
const saved = store => store.rows.filter(row => row.content.kind === 'closing').map(row => {
  assert.equal(row.content.sourceCompleteness.status, 'complete');
  return [row.content.period.start, row.content.publication.closeStackSurplus.amount];
});
// The days each undecided payment touches, as the saved close tells them.
const days = async (it, day, period) => { const store = memoryArchive(), now = () => new Date(day + T);
  assert.equal((await Auto.runOnce({ canonical: it.day(day), env: it.env(day), period, windowStart: day + T, now, openStore: async () => store })).closing, 'appended');
  return store.rows[0].content.provenance.reconciliationReceipt.undecidedPayments?.map(row => row.dates); };
const reader = (it, store) => { let server = Atlas.server(it.base, store);
  return { again: () => { server = Atlas.server(it.base, store); }, said: () => JSON.stringify([Atlas.logged, server.codes]),
    read: async (day, archive = true) => { const canonical = it.day(day); return (await server.read(day, { canonical, archive })).data; } }; };

test('the server, an old payment undecided: Nov 20, Dec 4 and Dec 18 are each saved, once, at the hand figure', () => using({}, async it => {
  const store = Atlas.archive(), page = reader(it, store);
  const first = await page.read('2026-12-10');
  assert.deepEqual([undecided(first), saved(store)], [OCTOBER, [['2026-11-20', 800]]]);
  assert.deepEqual([await surplus(first, '2026-12-04'), await surplus(first, '2026-12-18')], [680, 800], 'this period and the next');
  page.again();
  await page.read('2026-12-17'); // a close waits for a reading of its last day, as in every household
  const payday = await page.read('2026-12-18');
  assert.deepEqual([undecided(payday), hydro(payday)], [OCTOBER, ['hydro 2026-11-14', 'hydro 2026-12-14']], 'still undecided');
  assert.deepEqual([saved(store), await surplus(payday, '2026-12-18')], [[['2026-11-20', 800], ['2026-12-04', 680]], 800]);
  await page.read('2026-12-31');
  const newYear = await page.read('2027-01-01');
  assert.deepEqual([undecided(newYear), saved(store)], [OCTOBER, [['2026-11-20', 800], ['2026-12-04', 680], ['2026-12-18', 800]]]);
  assert.doesNotMatch(JSON.stringify([first, payday, newYear]) + page.said(), /undecidedPayments/, 'nothing new is served or logged');
}));

for (const [name, shape] of [['no receipt', {}], ['a receipt for each payment', { bills: [monthly('hydro', 14, 120), old('2026-10-14')] }],
  ['the old item settled by the opening', { settled: [{ id: 'hydro-old', date: '2026-10-14' }] }], ['no old item', { bills: [monthly('hydro', 14, 120, ITEM)] }]]) {
  test('the scheduled save: ' + name, () => using(shape, async it => {
    assert.deepEqual(await it.scheduled('2026-12-10', NOVEMBER), ['appended', 800]);
    assert.deepEqual(await it.scheduled('2026-12-18', DECEMBER), ['appended', 680]);
    assert.deepEqual(await it.scheduled('2027-01-01', LAST), ['appended', 800]);
  }));
}

test('two undecided payments, one inside the period and one before it: neither save; the period after both is saved', () => using({
  bills: [monthly('hydro', 14, 120, ITEM), old('2026-10-14'), { ...old('2026-11-14'), id: 'hydro-older' }] }, async it => {
  const store = Atlas.archive(), page = reader(it, store);
  assert.deepEqual(undecided(await page.read('2026-11-25')).map(text => text.slice(0, 10)), ['2026-10-14', '2026-11-14']);
  assert.deepEqual(saved(store), []);
  assert.deepEqual(await it.scheduled('2026-11-25', EARLIER), [WAITS, undefined]);
  await page.read('2026-12-03', false); // its last day, as above; nothing is saved by it
  await page.read('2026-12-10');
  assert.deepEqual(saved(store), [['2026-11-20', 800]]);
  assert.deepEqual(await it.scheduled('2026-12-10', NOVEMBER), ['appended', 800]);
}));

test('due on a Sunday, paid on the Monday that starts the next period: the period the money left in is not saved, the one after it is', () => {
  const rule = { ...ITEM, postingDateRule: 'same-day-or-weekend-next-business-day' };
  return using({ paydays: ['2026-10-12', '2026-10-26', '2026-11-09', '2026-11-23', '2026-12-07', '2026-12-21'], bills: [monthly('hydro', 22, 120, rule), old('2026-11-22', rule)],
    before: ['2026-07-22', '2026-08-24', '2026-09-22'].map(date => paid(date)), since: ['2026-10-22', '2026-11-23', '2026-12-22'].map(date => paid(date)) }, async it => {
    assert.deepEqual(undecided((await it.reading('2026-12-10')).data), ['2026-11-23 hydro+hydro-old']);
    assert.deepEqual(await it.scheduled('2026-12-10', { start: '2026-11-23', end: '2026-12-06' }), [WAITS, undefined]);
    assert.deepEqual(await it.scheduled('2026-12-23', { start: '2026-12-07', end: '2026-12-20' }), ['appended', 800]);
    assert.deepEqual(await days(it, '2026-12-23', { start: '2026-12-07', end: '2026-12-20' }), [['2026-11-22', '2026-11-23']], 'its due date and its own day');
  });
});

test('between bills of two periods: each period with one of the due dates refuses, the one after them is saved', () => {
  const early = { ...ITEM, postingDateRule: 'covers-early-or-due-on-or-before-posting', earlyPayLookaheadDays: 5 };
  return using({ bills: [monthly('hydro', 20, 120, early), old('2026-11-19', { ...early, lunchMoneyRecurringIds: undefined })], before: ['2026-07-20', '2026-08-20', '2026-09-20'].map(date => paid(date)),
    since: ['2026-10-20', '2026-11-18', '2026-12-20'].map(date => paid(date)) }, async it => {
    assert.deepEqual(undecided((await it.reading('2026-12-10')).data), ['2026-11-18 hydro+hydro-old']);
    assert.deepEqual(await it.scheduled('2026-11-25', EARLIER), [WAITS, undefined]);
    assert.deepEqual(await it.scheduled('2026-12-10', NOVEMBER), [WAITS, undefined]);
    assert.deepEqual(await it.scheduled('2026-12-18', DECEMBER), ['appended', 800]);
    assert.deepEqual(await days(it, '2026-12-18', DECEMBER), [['2026-11-18', '2026-11-19', '2026-11-20']], 'its own day and both due dates');
  });
});

test('the receipt: the days of every undecided payment are read, or the save refuses', () => {
  const pay = (...dates) => ({ evidenceFingerprints: ['a'.repeat(64)], dates });
  const refused = edit => { const receipt = { trusted: true, failClosedReasons: [], oneOccurrenceOneTransaction: true, noTransactionConsumedTwice: false,
      undecidedPayments: [pay('2026-10-14', '2026-12-03'), pay('2026-12-18')], counts: { unverified: 0, ambiguous: 0 }, occurrences: [], ...edit };
    return History.sourceCompletenessFor({ period: DECEMBER, fetchedAt: '2026-12-18T18:00:00Z', report: { obligationReconciliationReceipt: receipt } })
      .reasons.includes('evidence:reconciliation-unresolved'); };
  assert.equal(refused(), false, 'the day before and the day after');
  for (const [name, edit] of [['its first day', { undecidedPayments: [pay('2026-10-14'), pay('2026-10-14', '2026-12-04')] }], ['its last day', { undecidedPayments: [pay('2026-12-17')] }],
    ['no list', { undecidedPayments: undefined }], ['an empty list', { undecidedPayments: [] }], ['no days', { undecidedPayments: [pay('2026-10-14'), pay()] }],
    ['a day not known', { undecidedPayments: [pay('2026-10-14', null)] }], ['no date', { undecidedPayments: [pay('0')] }],
    ['a payment counted on two rows', { oneOccurrenceOneTransaction: false }], ['two payments for one row', { counts: { unverified: 0, ambiguous: 1 } }],
    ['not trusted', { trusted: false }]]) assert.equal(refused(edit), true, name);
});
