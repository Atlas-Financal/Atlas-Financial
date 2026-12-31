'use strict';
// A pay period is not closed from a reading that lacks a purchase the period had shown, nor while nobody can say what it
// had shown, until the limit of scripts/period-open-rows.js. The save after a refresh and the timed save ask the same question.
// Invented household, real refresh path. Sep 18 to Oct 1: 3100 income - 250 bills - 82 card minimums - what was spent (820
// of groceries, more than the 790 Budget): 1948. With the purchase of 50: 1898. With another one of 90 as well: 1808.
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const PERIOD = { start: '2026-09-18', end: '2026-10-01' }, WAITS = 'history-closing-incomplete';
// n days beside the day on which a row missed first on `missed` is let go. Nobody knows what was open: from the last day, and a day more.
const { addDays } = require('../public/forecast'), LIMIT = require('../scripts/period-open-rows').LIMIT_DAYS;
const letGo = (missed, n = 0) => addDays(missed, LIMIT + n);
// The wait counts days that were read: one step on each day from `a` to `b` after `missed`.
const each = (what, hour, missed, a, b, ...name) => Array.from({ length: Math.max(0, b - a + 1) }, (_, n) => [what, addDays(missed, a + n), hour, ...name]);
const buy = (cents, date, from = at(date, 8), more = {}) => ({ acct: 'chequing-b', date, cents, from, ...more });
// A pending 50, gone from the bank list at `gone` and posted under a new, linked id at `back` (or never).
const hold50 = (date, gone, back) => [buy(5000, date, at(date, 8), { id: 9101, pending: true, plaid: 'P1', until: at(...gone) }),
  ...(back ? [buy(5000, date, at(...back), { id: 9102, plaid: 'S1', pplaid: 'P1' })] : [])];
const GROCERIES = buy(82000, '2026-09-25');

// What the household's own rows are replaced by: `drop` leaves out a generated bill payment.
// Steps: ['page', date, hour], ['timed', date, hour], ['restart'], ['saving', on], ['picture', readable]. A fourth word names the
// server: two of them share one archive and one saved picture. Returns the code of every step that may save.
async function live(rows, steps, drop) {
  const world = rowsFor({ drop, rows: () => [GROCERIES, ...rows] }), shared = { rows: [], picture: null }, codes = [];
  const servers = {}, server = name => servers[name] ??= driver.session(shared), session = server('one');
  const closes = () => session.rows.map(row => JSON.parse(row.record).content).filter(c => c.kind === 'closing' && c.period.start === PERIOD.start);
  for (const [what, date, hour, name = 'one'] of steps) {
    const session = server(what === 'restart' ? date || 'one' : name);
    if (what === 'restart') { session.restart(); continue; }
    if (what === 'picture') { shared.down = !date; continue; }
    if (what === 'saving') { session.saving = date; continue; }
    const t = at(date, hour), snapshot = H.snapshot(world, t - 600000);
    codes.push(what === 'timed' ? await session.timed(H.canonical(), H.iso(t), snapshot, PERIOD)
      : (await session.refresh(H.canonical(), H.iso(t), snapshot)).cap.map(c => c.closing).join());
  }
  return { codes: codes.filter(Boolean), closes, session, amounts: closes().map(c => c.publication.closeStackSurplus?.amount) };
}
const before = [['page', '2026-10-01', 12], ['page', '2026-10-01', 21]];
const afterPayday = r => r.codes.filter(code => code !== 'history-closing-date-invalid' && code !== 'already-captured');

const tests = {
  async 'a purchase lost on the last day itself, while another came in, is still waited for'() {
    // The evening reading shows more spent, so it is shown; the 50 it lost must not be forgotten.
    const rows = [...hold50('2026-10-01', ['2026-10-01', 15], ['2026-10-03', 5]), buy(9000, '2026-10-01', at('2026-10-01', 15))];
    const r = await live(rows, [...before, ['timed', '2026-10-02', 8], ['page', '2026-10-02', 12], ['timed', '2026-10-03', 8], ['page', '2026-10-03', 12]]);
    assert.deepEqual([r.codes.slice(-4), r.amounts], [[WAITS, WAITS, 'appended', 'already-captured'], [1808]]);
    const again = await live(rows, [...before, ['restart'], ['timed', '2026-10-02', 8], ['page', '2026-10-02', 12], ['restart'], ['page', '2026-10-03', 12]]);
    assert.deepEqual([again.codes.slice(-3), again.amounts], [[WAITS, WAITS, 'appended'], [1808]], 'the same after a restart');
  },
  async 'a purchase missing on payday is waited for to the limit, and then the row stays as saved'() {
    const day = n => letGo('2026-10-02', n), LATE = [day(1), 5];
    const back = await live(hold50('2026-10-01', ['2026-10-02', 5], ['2026-10-03', 5]),
      [...before, ['timed', '2026-10-02', 8], ['timed', '2026-10-03', 8]]);
    assert.deepEqual([back.codes.slice(-2), back.amounts], [[WAITS, 'appended'], [1898]]);
    const never = await live(hold50('2026-10-01', ['2026-10-02', 5], LATE),
      [...before, ['page', '2026-10-02', 12], ...each('page', 12, '2026-10-02', 1, LIMIT - 2), ['timed', day(-1), 8], ['page', day(-1), 12], ['timed', day(0), 8]]);
    assert.deepEqual([never.codes.slice(-4), never.amounts], [[WAITS, WAITS, WAITS, 'appended'], [1948]]);
    const kept = JSON.stringify(never.closes()), t = at(day(1), 12);
    await never.session.refresh(H.canonical(), H.iso(t), H.snapshot(rowsFor({ rows: () => [GROCERIES, ...hold50('2026-10-01', ['2026-10-02', 5], LATE)] }), t - 600000));
    assert.equal(JSON.stringify(never.closes()), kept, 'the 50 that comes later changes no saved row and adds none');
  },
  async 'a card name or the rest of a bill that comes after the close changes nothing that was saved'() {
    // 100 to a card nobody has named, and the power bill noted as paid with 60 of its 110: 3100 - 200 - 820 - 82 - 100 = 1898.
    const card = { acct: 'chequing-a', date: '2026-09-28', cents: 10000, cat: 'Transfer', payee: 'CD456 TFR-TO C/C' };
    const power = (cents, date) => ({ acct: 'chequing-a', date, cents, cat: 'Utilities', payee: 'Invented Hydro Co', notes: 'bill paid: Invented Hydro Co', from: at(date, 5) });
    const rows = [{ ...card, id: 9201, from: at('2026-09-28', 8), until: at('2026-10-04', 8) },
      { ...card, id: 9201, from: at('2026-10-04', 8), notes: 'card payment: Travel Visa' }, power(6000, '2026-10-01'), power(5000, '2026-10-05')];
    const steps = [['page', '2026-10-01', 21], ['page', '2026-10-02', 12]], drop = e => e.econ?.id === 'hydro' && H.dstr(e.econ.due) === '2026-10-01';
    const r = await live(rows, steps, drop), kept = JSON.stringify(r.closes());
    assert.deepEqual([r.codes.slice(-1), r.amounts], [['appended'], [1898]]);
    for (const day of ['2026-10-05', '2026-10-16']) {
      const t = at(day, 12);
      await r.session.refresh(H.canonical(), H.iso(t), H.snapshot(rowsFor({ drop, rows: () => [GROCERIES, ...rows] }), t - 600000));
      assert.equal(JSON.stringify(r.closes()), kept, day);
    }
  },
  async 'after a time without saving nobody can say what the period had shown: no close before the limit is over'() {
    const rows = hold50('2026-10-01', ['2026-10-02', 5], ['2026-10-04', 5]);
    const held = [['page', '2026-09-20', 12], ['saving', false], ...before, ['page', '2026-10-02', 12], ['restart'], ['saving', true]];
    const page = await live(rows, [...held, ...each('page', 12, '2026-10-03', 0, LIMIT)]);
    assert.deepEqual([page.codes.slice(-3), page.amounts], [[WAITS, WAITS, 'appended'], [1898]]);
    const timed = await live(rows, [...held, ...each('timed', 8, '2026-10-03', 0, LIMIT)]);
    assert.deepEqual([timed.codes.slice(-3), timed.amounts], [[WAITS, WAITS, 'appended'], [1898]]);
  },
  async 'with nothing missing the period closes at the first reading, also when nobody looked on its last day'() {
    const quiet = await live([], [['page', '2026-09-20', 12], ['page', '2026-10-02', 12]]);
    assert.deepEqual([quiet.codes.slice(-1), quiet.amounts], [['appended'], [1948]]);
    const timed = await live([], [['page', '2026-09-20', 12], ['timed', '2026-10-02', 8]]);
    assert.deepEqual([timed.codes.slice(-1), timed.amounts], [['appended'], [1948]]);
  },
  async 'what one server showed is waited for by another that was already running and never saw it'() {
    // One picture for both, read again before either saves. The 50 is gone as the 90 comes; only server one had shown it.
    const rows = [...hold50('2026-10-01', ['2026-10-01', 15], ['2026-10-03', 5]), buy(9000, '2026-10-01', at('2026-10-01', 15))];
    const first = ['page', '2026-10-01', 7, 'two'], early = ['page', '2026-10-01', 5];
    const r = await live(rows, [early, first, ...before, ['timed', '2026-10-02', 8], ['timed', '2026-10-02', 12, 'two'], ['page', '2026-10-03', 12]]);
    assert.deepEqual([r.codes.slice(-3), r.amounts], [[WAITS, WAITS, 'appended'], [1808]]);
    // Server two's own picture replaces the one that knew of the 50, and must take that over.
    const other = await live(rows, [early, first, ['page', '2026-10-01', 12], ['page', '2026-10-01', 21, 'two'], ['timed', '2026-10-02', 8, 'two'],
      ['page', '2026-10-02', 12, 'two'], ['restart', 'two'], ['timed', '2026-10-02', 16, 'two'], ['timed', '2026-10-03', 8, 'two']]);
    assert.deepEqual([other.codes.slice(-4), other.amounts], [[WAITS, WAITS, WAITS, 'appended'], [1808]]);
    const after = await live(rows, [early, first, ...before, ['page', '2026-10-01', 22, 'two'], ['timed', '2026-10-02', 8, 'two'], ['timed', '2026-10-03', 8, 'two']]);
    assert.deepEqual([after.codes.slice(-2), after.amounts], [[WAITS, 'appended'], [1808]], 'also when it was already gone from the picture replaced');
  },
  async 'a purchase lost on payday, seen by the other server only, is waited for to the limit'() {
    const steps = [['page', '2026-10-01', 5], ['page', '2026-10-01', 7, 'two'], ['page', '2026-10-01', 12],
      ['page', '2026-10-02', 9, 'two'], ['page', '2026-10-02', 12, 'two'], ['timed', '2026-10-02', 16, 'two']];
    const back = await live(hold50('2026-10-01', ['2026-10-02', 5], ['2026-10-03', 5]), [...steps, ['page', '2026-10-03', 12]]);
    assert.deepEqual([back.codes.slice(-4), back.amounts], [[WAITS, WAITS, WAITS, 'appended'], [1898]]);
    const never = await live(hold50('2026-10-01', ['2026-10-02', 5]), [...steps, ...each('timed', 8, '2026-10-02', 1, LIMIT, 'two')]);
    assert.deepEqual([never.codes.slice(-5), never.amounts], [[WAITS, WAITS, WAITS, WAITS, 'appended'], [1948]]);
  },
  async 'while the shared picture cannot be read no close is saved, and the first one that can be read ends that'() {
    const quiet = [['page', '2026-10-01', 12], ['picture', false], ['page', '2026-10-02', 12], ['timed', '2026-10-02', 16]];
    const r = await live([], [...quiet, ...each('page', 12, '2026-10-02', 1, LIMIT + 1)]);
    assert.deepEqual([[...new Set(r.codes.slice(-LIMIT))], r.amounts], [[WAITS], []]);
    const again = await live([], [...quiet, ['picture', true], ['timed', '2026-10-03', 8]]);
    assert.deepEqual([again.codes.slice(-3), again.amounts], [[WAITS, WAITS, 'appended'], [1948]]);
  },
  async 'a purchase that went missing in the open period is waited for from that day, not again from payday'() {
    // Gone on Sep 30. The page keeps its picture for a day when a purchase disappears, so the first reading that is taken without it is that of Oct 1.
    const r = await live(hold50('2026-09-28', ['2026-09-30', 5]), [['page', '2026-09-29', 12], ['page', '2026-09-30', 12], ['page', '2026-10-01', 13],
      ...each('page', 12, '2026-10-01', 1, LIMIT)]);
    assert.deepEqual([r.codes.slice(-2), r.amounts], [[WAITS, 'appended'], [1948]]);
    const two = await live(hold50('2026-09-28', ['2026-09-30', 5]), [['page', '2026-09-27', 12, 'two'], ['page', '2026-09-29', 12], ['page', '2026-09-30', 12],
      ['page', '2026-10-01', 13], ['page', '2026-10-01', 20, 'two'],
      ...each('page', 12, '2026-10-01', 1, LIMIT, 'two')]);
    assert.deepEqual([two.codes.slice(-2), two.amounts], [[WAITS, 'appended'], [1948]], 'nor by another server');
  },
};
(async () => {
  await driver.ready;
  await live([], [['page', '2026-09-18', 12]]); // The first refresh in a process only loads every module.
  let failed = 0;
  for (const [name, run] of Object.entries(tests)) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    try { await run(); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + '\n' + (error.stack || error)); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})();
