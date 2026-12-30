'use strict';
/* #2561. An older build could save a finished pay period as complete without its Surplus. Main treats that record as final, so the page keeps
 * a dash for good. The rule here: exactly one later complete close may fill in the missing Surplus, and only when it agrees with everything
 * the older record holds. No saved row is ever changed, every figure the older record shows stays as it was saved, and every other final
 * record stays final. Real store code over an in-memory table; nothing here can reach a database. Everything is invented.
 *   Oct 9 to 22: pay 1,400, groceries 50, so 1,400 - 50 = 1,350. Oct 23 to Nov 5: 1,400 - 80 = 1,320. Groceries plan 300.
 * `node test/test-saved-record-without-surplus.js [part of a name]` */
const assert = require('node:assert/strict');
const { household, archive, visit, clockOf, PAYDAYS, H } = require('./fixtures/saved-history-household');
const Auto = require('../scripts/period-history-auto-capture'), Forecast = require('../public/forecast'), History = require('../scripts/private-period-history');
const Live = require('../scripts/live-plan'), Operating = require('../scripts/operating-answer'), Pg = require('../scripts/private-period-history-postgres');
const Read = require('../scripts/period-history-read');

const [A, B] = PAYDAYS, SPEND = [['2026-10-12', 50], ['2026-10-25', 80]], same = assert.deepEqual;
const good = (day, more = {}) => household({ day, spend: SPEND, ...more });
const plan350 = { tweak: w => { w.budget[0].plannedPayday = 350; } }, late5 = { spend: [...SPEND, ['2026-10-14', 5]] };
// A copy has no receipt for its engine commit, so it gets one no invented id is a piece of.
const reseal = ({ schema, capturedAt, content: { ...content } }) => { content.engine = { ...content.engine, commit: 'f'.repeat(40) };
  return { schema, capturedAt, content, captureId: History.contract.digest({ schema, capturedAt, content }) }; };
const closeOf = (input, start = A) => History.capture({ ...structuredClone(input), kind: 'closing', periodStart: start }, { now: clockOf(input) });
const edited = (candidate, edit) => { const copy = structuredClone(candidate); edit(copy.content.publication, copy.content); return reseal(copy); };
const older = (input, edit = () => {}) => edited(closeOf(input), (p, c) => { delete p.closeStackSurplus; edit(p, c); });
const seeded = async (...candidates) => { const book = archive(); for (const candidate of candidates) assert.equal((await book.store.append({ enabled: true, candidate })).status, 'appended'); return book; };
const amounts = (book, start = A) => book.closes(start).map(c => c.content.publication.closeStackSurplus?.amount ?? null);
// What the page is given and what it makes of the period: Surplus, its tag, planned and spent groceries, the saved close's own day.
async function page(book, input, start = A) {
  const periodHistory = await Read.recordsFrom(book.store, await book.store.read({ withRecords: true }));
  const live = Live.fromObservation(structuredClone(input));
  const view = Forecast.recommend(live.data.plan, Operating.asOfFrom(live.data, {}), { ...Operating.recommendOpts(live.data, {}), periods: [], periodHistory })
    .payPeriodViews.find(v => v.start === start), groceries = view.householdBudget.find(row => row.id === 'groceries');
  return [view.stackSummary.surplus.amount, view.stackSummary.surplus.trust, groceries.planned, groceries.spent, view.capturedClose?.asOf ?? null];
}
// A later complete reading the archive itself must refuse, whoever offers it.
const refused = (book, input) => assert.rejects(book.store.append({ enabled: true, candidate: closeOf(input) }), { code: 'history-original-or-closing-conflict' });

const tests = {
  async 'the next complete reading fills in the Surplus, once'() {
    const book = await seeded(older(good('2026-10-24'))), first = structuredClone(book.table);
    same(await page(book, good('2026-10-27')), [null, 'unavailable', 300, 50, '2026-10-24'], 'before: a dash');
    same((await visit(good('2026-10-28'), book)).closing, 'appended');
    same(amounts(book), [null, 1350]);
    same(book.table.slice(0, first.length), first, 'the older row is byte-identical');
    same(await page(book, good('2026-10-28')), [1350, 'calculated', 300, 50, '2026-10-24'], 'the older close, with its Surplus');
    const done = structuredClone(book.table);
    for (const more of [{}, late5, plan350]) same((await visit(good('2026-10-29', more), book)).closing, 'already-captured');
    same(book.table, done, 'then nothing is added');
    await refused(book, good('2026-10-29', late5));
  },
  async 'found only after the next payday, too, and a plan changed since does not reach it'() {
    const book = await seeded(older(good('2026-10-24')));
    await visit(good('2026-11-08'), book);
    same([amounts(book), amounts(book, B)], [[null, 1350], [1320]]);
    same(await page(book, good('2026-11-09', plan350)), [1350, 'calculated', 300, 50, '2026-10-24']);
  },
  async 'a reading that differs from the older record in any figure fills in nothing'() {
    for (const [what, more] of [['plan changed', plan350], ['a late purchase', late5]]) {
      const book = await seeded(older(good('2026-10-24'))), before = await page(book, good('2026-10-28', more));
      same((await visit(good('2026-10-28', more), book)).closing, 'already-captured', what);
      same(amounts(book), [null], what);
      same(await page(book, good('2026-10-28', more)), before, what + ': the page is as it was');
      await refused(book, good('2026-10-28', more));
    }
  },
  async 'an incomplete reading fills in nothing'() {
    const book = await seeded(older(good('2026-10-24')));
    for (const more of [{ pay: PAYDAYS.filter(d => d !== A) }, { tweak: w => w.transactions.push(H.lm({ date: '2026-10-15', amount: 40, account: 'chequing-b', category: 'Transfer', payee: 'SEND E-TFR ***abc', is_pending: true })) }]) {
      same((await visit(good('2026-10-28', more), book)).closing, 'already-captured');
      same(amounts(book), [null]);
    }
  },
  async 'every other final record stays final'() {
    const sweep = ['2026-10-23', 600], whole = closeOf(good('2026-10-24'));
    const kinds = { 'with a Surplus': whole, 'a Surplus of 0': edited(whole, p => { p.closeStackSurplus.amount = 0; }), 'a Surplus below 0': edited(whole, p => { p.closeStackSurplus.amount = -20; }),
      'none, but a proven payday transfer': older(good('2026-10-24', { sweep })),
      'from before records said whether they were complete': (c => { for (const key of ['sourceCompleteness', 'closingState', 'cutoff', 'periodBankBalances']) delete c.content[key]; return reseal({ ...c, schema: History.LEGACY_SCHEMA }); })(older(good('2026-10-24'))) };
    for (const [what, candidate] of Object.entries(kinds)) for (const more of [{}, late5, { sweep }]) {
      const book = await seeded(candidate), shown = await page(book, good('2026-10-24'));
      await visit(good('2026-10-28', more), book);
      same(book.closes(A).length, 1, what);
      await refused(book, good('2026-10-29', { ...more, ...late5 }));
      // A posted payday transfer is recorded as its own correction beside the close, as before.
      if (!book.corrections().length) same(await page(book, good('2026-10-24')), shown, what);
    }
  },
  async 'a transfer recorded after the older record is its Surplus: nothing may follow'() {
    const sweep = ['2026-10-23', 600], book = await seeded(older(good('2026-10-24')));
    await visit(good('2026-10-26', { sweep }), book, [{ start: A, amount: 600 }]);
    const table = structuredClone(book.table), shown = await page(book, good('2026-10-26', { sweep }));
    same(shown.slice(0, 2), [600, 'calculated']);
    await refused(book, good('2026-10-28'));
    await visit(good('2026-10-28'), book);
    same(book.closes(A).length, table.filter(row => /"kind":"closing"/.test(row.record)).length);
    same(await page(book, good('2026-10-28')), shown);
  },
  async 'a restart changes nothing'() {
    const book = await seeded(older(good('2026-10-24')));
    await visit(good('2026-10-28'), book);
    const table = structuredClone(book.table), shown = await page(book, good('2026-10-28'));
    // A new process knows only the rows: a new store over a copy of them, and both saves again.
    const again = archive(); again.table.push(...structuredClone(table));
    same(await page(again, good('2026-10-28')), shown);
    same((await visit(good('2026-10-28'), again)).closing, 'already-captured');
    same(again.table, table);
  },
  async 'the timed save still reads nothing once any close is there'() {
    let reads = 0;
    const book = await seeded(older(good('2026-10-24')));
    same(await Auto.runOnce({ canonical: good('2026-10-28').data, env: {}, period: { start: A, end: '2026-10-22' }, windowStart: '2026-10-28T19:00:00.000Z',
      openStore: async () => book.store, observe: async () => { reads++; } }), { closing: 'already-captured', provider: false });
    same([reads, amounts(book)], [0, [null]]);
  },
  async 'only a record with the gap says so in the list'() {
    const listed = async candidate => (await (await seeded(candidate)).store.read())[0];
    same((await listed(older(good('2026-10-24')))).surplusMissing, true);
    same(Object.hasOwn(await listed(closeOf(good('2026-10-24'))), 'surplusMissing'), false);
    same(Pg.project(older(good('2026-10-24'))).content.closingState, 'complete-at-capture');
  },
};
(async () => {
  let bad = 0; const only = process.argv[2] || '';
  for (const [name, run] of Object.entries(tests).filter(([name]) => name.includes(only))) {
    try { await run(); console.log('ok - ' + name); } catch (error) { bad++; console.log('NOT OK - ' + name + '\n  ' + String(error.stack).split('\n').slice(0, 24).join('\n  ')); }
  }
  process.exit(bad ? 1 : 0);
})();
