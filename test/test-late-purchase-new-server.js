'use strict';
/* A finished pay period keeps its late purchase when a new server starts (Amendment 3.12): without the picture the last one kept, or before
 * that picture could be read, and also when the period after it has ended too. The first whole reading works out the last six finished
 * periods from the ledger; what is not known of an older one is taken from there. The saved record itself never changes.
 * Through the real refresh and its save, with the PostgreSQL store's own append, in an invented household (test/lib/refresh-household).
 * By hand, the period Sep 18 to Oct 1: pay 3,100, bills 250, minimums 82, groceries 820.   3,100 - 250 - 82 - 820 = 1,948, and that is saved.
 *   80 more, seen on Oct 3: 900 spent, 1,868. Where 1,948 was moved to savings on the payday, that move stays the Surplus.
 * `node test/test-late-purchase-new-server.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity, reading } = require('./lib/refresh-household/scenario');
const Evidence = require('../scripts/previous-budget-evidence'), advance = Evidence.advance;
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const Cards = require('../public/forecast-card-period');
driver.setMap(H.accountMap);

const P = '2026-09-18', base = { acct: 'chequing-b', date: '2026-09-25', cents: 82000, from: at('2026-09-25', 8) };
const late = extra => ({ acct: 'chequing-b', date: '2026-10-01', cents: 8000, from: at('2026-10-03', 8), ...extra });
// A read: [date, hour, provider mode, start]. 'restart': a new server with the kept picture; 'none': there is no picture any more;
// 'too late': the picture is there, but this server's first reading is done before it could be read. 'no store': no picture can be saved.
async function play(rows, reads, warm) {
  const shared = { rows: [], picture: null }, session = driver.session(shared), out = [], all = rowsFor({ rows: () => [base, ...rows] });
  for (const [date, hour, mode, start] of reads) {
    const kept = start === 'none' ? null : shared.picture;
    shared.picture = start === 'too late' ? null : kept;
    if (start && start !== 'no store') session.restart();
    shared.picture = kept;
    shared.down = /no store/.test(start);
    const { data } = await session.refresh(H.canonical(), H.iso(at(date, hour)), H.snapshot(all, at(date, hour) - 600000), mode || 'ok');
    const advice = driver.advise(data), view = advice.payPeriodViews.find(row => row.start === P), shown = reading(data, advice).period(P);
    const credit = view && Cards.creditDisplayView(view)?.stackSummary?.credit?.lines?.find(line => line.id === 'travelvisa')?.creditRow;
    out.push({ at: date, figures: shown && [shown.surplus, shown.spent], closed: shown?.saved, revised: !!view?.budgetRevision, kept: (data.liveOverlay?.closedPeriods?.reads || []).length, card: credit && [credit.paid, credit.total],
      record: JSON.stringify(shared.rows.map(row => row.record).filter(text => text.includes('"closing"') && JSON.parse(text).content.period.start === P)) });
  }
  if (!warm) assert.ok(out.at(-1).closed && out.every(x => x.record === out[0].record && x.record !== '[]'), 'one saved record, never touched: ' + JSON.stringify(out.map(x => [x.at, x.closed, x.record.length, x.figures])));
  return out;
}
const FIRST = ['2026-10-02', 7.5], SEEN = ['2026-10-03', 12], NEXT = ['2026-10-16', 12], RECORD = [1948, 820], HAND = [1868, 900];
const each = (r, from, hand) => { for (const x of r.slice(from)) assert.deepEqual(x.figures, hand, x.at); };

const tests = {};
for (const start of ['none', 'too late']) {
  for (const acct of ['chequing-b', 'travelvisa']) tests[`a new server, its picture ${start}: the late purchase from ${acct} stays, that day and later`] = async () => {
    const r = await play([late({ acct })], [FIRST, SEEN, NEXT, ['2026-10-17', 12, 'ok', start], ['2026-10-18', 12, 'down'], ['2026-10-19', 12, 'ok', 'restart'], ['2026-10-31', 12]]);
    assert.deepEqual(r[0].figures, RECORD);
    each(r, 1, HAND);
    if (acct === 'travelvisa') assert.deepEqual(r.map(x => x.card?.[1]), [0, 80, 80, 80, 80, 80, 80], 'and on its card');
  };
  tests[`a new server, its picture ${start}: a first reading that is not whole changes nothing, the next whole one does`] = async () => {
    for (const mode of ['down', 'late503', 'partial', 'noaccounts']) {
      const r = await play([late()], [FIRST, SEEN, NEXT, ['2026-10-17', 12, mode, start], ['2026-10-18', 12]]);
      // Without its picture and without a whole reading the page has no figures of that period yet, and nothing is kept of the reading.
      assert.deepEqual([r[3].figures, r[3].revised, r[3].kept], [[null, 0], false, 0], mode);
      each(r, 4, HAND);
    }
  };
}
Object.assign(tests, {
  async 'nothing came in late: the record as it is'() {
    const r = await play([], [FIRST, SEEN, NEXT, ['2026-10-17', 12, 'ok', 'none'], ['2026-10-18', 12]]);
    each(r, 0, RECORD);
    assert.ok(r.every(x => !x.revised));
  },
  async 'a Surplus moved to savings on the payday stays that move'() {
    const move = (acct, cents, payee) => ({ acct, date: '2026-10-02', cents, cat: 'Transfer', payee, from: at('2026-10-02', 6) });
    const r = await play([late(), move('chequing-a', 194800, 'AB123 TFR-TO SAVINGS'), move('savings', -194800, 'AB123 TFR-FR CHEQUING')], [FIRST, SEEN, NEXT, ['2026-10-17', 12, 'ok', 'none'], ['2026-10-18', 12]]);
    assert.deepEqual(r[0].figures, RECORD);
    each(r, 1, [1948, 900]);
  },
  async 'spending called a card payment, and a bill piece, only after the close stay spent (Amendment 3.3)'() {
    for (const named of [{ cat: 'Transfer', notes: 'card payment: Travel Visa' }, { acct: 'chequing-a', cat: 'Phone', payee: 'Invented Phone Co', notes: 'bill paid: Invented Phone Co' }]) {
      const own = to => ({ id: 9101, acct: named.acct || 'chequing-b', date: '2026-09-28', cents: 10000, from: at('2026-09-28', 8), ...to });
      const r = await play([own({ until: at('2026-10-03', 8) }), own({ ...named, from: at('2026-10-03', 8) })], [FIRST, SEEN, NEXT, ['2026-10-17', 12, 'ok', 'none'], ['2026-10-18', 12]]);
      each(r, 0, [1848, 920]);
    }
  },
  async 'a poorer reading does not replace a figure that is known'() {
    // The 80 is known and kept; later the ledger no longer has it.
    const r = await play([late({ acct: 'travelvisa', until: at('2026-10-17', 8) })], [FIRST, SEEN, NEXT, ['2026-10-17', 12, 'ok', 'restart, no store'], ['2026-10-18', 12]]);
    each(r, 1, HAND);
    assert.deepEqual(r.slice(1).map(x => x.card?.[1]), [80, 80, 80, 80]);
  },
  async 'a late purchase that changed category and amount before the new server read it counts once, as it is now'() {
    // 41 in groceries, seen on Oct 3: 861. By Oct 10 it is a restaurant's 48: 868. Or its 35: 855. Or its 41, and 20 more came in: 881.
    for (const [cents, more, spent] of [[4800, 0, 868], [3500, 0, 855], [4100, 2000, 881]]) {
      const turn = at('2026-10-10', 8), was = { id: 9102, cents: 4100, until: turn }, now = { id: 9102, cents, cat: 'Restaurants', from: turn };
      const r = await play([late(was), late(now), ...(more ? [late({ cents: more, date: '2026-09-29', from: turn })] : [])],
        [FIRST, SEEN, ['2026-10-10', 12, 'ok', 'too late'], ['2026-10-11', 12, 'ok', 'no store'], ['2026-10-12', 12, 'ok', 'restart'], ['2026-10-17', 12]]);
      assert.deepEqual(r[1].figures, [1907, 861]);
      each(r, 2, [2768 - spent, spent]);
    }
  },
  async 'its first picture is saved over a good one: what only the good one knew is there on the next day and after another start'() {
    // The ledger no longer has the 80 when the new server starts, in the period after and in the one after that; or it is the seventh back.
    // The day after that start: no picture can be saved, or another server starts at once, or neither.
    for (const [day, gone, next] of [[10, true, 'no store'], [17, true, 'restart'], [87, false]]) {
      const days = [0, 1, 2, 3].map(more => H.dstr(H.day('2026-10-01') + day - 1 + more));
      const r = await play([late({ acct: 'travelvisa', ...(gone ? { until: at(days[0], 8) } : {}) })],
        [FIRST, SEEN, ...(day > 14 ? [NEXT] : []), [days[0], 12, 'ok', 'too late'], [days[1], 12, 'ok', next], [days[2], 12, 'ok', 'restart'], [days[3], 12]]);
      each(r, -3, HAND);
      assert.deepEqual(r.slice(-3).map(x => x.card), Array(3).fill(r[1].card), days[0]);
    }
  },
  async 'the sixth finished period back is read again, the seventh shows its record'() {
    // Finished on Dec 12: Nov 27, Nov 13, Oct 30, Oct 16, Oct 2 and Sep 18. On Dec 26 Dec 11 comes before them.
    const sixth = await play([late()], [FIRST, SEEN, ['2026-12-12', 12, 'ok', 'none']]);
    each(sixth, 1, HAND);
    const seventh = await play([late()], [FIRST, SEEN, ['2026-12-26', 12, 'ok', 'none']]);
    assert.deepEqual([seventh[2].figures, seventh[2].revised], [RECORD, false]);
  },
  async 'only a period the bank window holds whole is taken'() {
    // The first reading of the new server itself, and the same one with a window that begins on Oct 2, after the period.
    let first = null;
    Evidence.advance = (...args) => { if (!args[0] && args[3].fetchedAt.startsWith('2026-10-17')) first = args; return advance(...args); };
    try { await play([late()], [FIRST, SEEN, NEXT, ['2026-10-17', 12, 'ok', 'none']]); } finally { Evidence.advance = advance; }
    const taken = startDate => { const [, display, ...rest] = structuredClone(first);
      display.data.liveOverlay.currentPeriodActuals.transactionWindow.startDate = startDate;
      return advance(null, display, ...rest).older.map(row => [row.start, row.read.rows.reduce((sum, [, cents]) => sum + cents, 0)]); };
    assert.deepEqual([taken(P), taken('2026-10-02')], [[[P, 90000]], []]);
  },
});
(async () => {
  await driver.ready;
  await play([], [FIRST], true); // first use loads every module, and may be too slow to save
  let failed = 0;
  for (const [name, run] of require('./lib/case-share').share(Object.entries(tests))) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    try { await run(); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + '\n' + (error.stack || error)); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})();
