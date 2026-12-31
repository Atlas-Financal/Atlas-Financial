'use strict';
/* A purchase that comes in late corrects the finished pay period it belongs to (Amendment 3.12): what the page shows, never what was saved.
 * Through the real refresh path, reading after reading, in an invented household (test/lib/refresh-household).
 * By hand, the period Sep 18 to Oct 1: pay 3,100, bills 250, minimums 82, groceries 820.   3,100 - 250 - 82 - 820 = 1,948, and that is saved.
 *   80 more, seen on Oct 3:            820 + 80 = 900 spent, 1,868.   Two of them: 980, 1,788.   The 80 turns out to be 30: 850, 1,918.
 *   the same money in another category: nothing changes in total.   Dated Oct 2: it belongs to the next period, 95 - 0 (inside its Budget).
 * A period that was never saved, Oct 2 to Oct 15: -115 on its last day with 1,000 spent; 30 more: -145.
 * `node test/test-late-purchase-finished-period.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity, reading } = require('./lib/refresh-household/scenario'), cases = require('./lib/refresh-household/cases');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
const Cards = require('../public/forecast-card-period'), { carry } = require('../scripts/closed-period-display');
driver.setMap(H.accountMap);
H.CATS.Shopping = 518;
H.snapshot([], 0).categories.push({ id: 518, name: 'Shopping', is_income: false, exclude_from_totals: false });

const P = '2026-09-18', N = '2026-10-02';
const cents = value => (Number.isFinite(value) ? Math.round(value * 100) / 100 : null);
// A read: [date, hour, provider mode, 'restart' or 'forget' (a restart that finds no kept picture)].
async function play(sc) {
  const rows = rowsFor(sc), shared = { rows: [], picture: null }, session = driver.session(shared), out = [];
  if (sc.timer) {
    const end = at('2026-10-01', 20), t = at('2026-10-02', 0.1);
    await session.refresh(H.canonical(), H.iso(end), H.snapshot(rows, end - 600000), 'ok');
    assert.equal(await session.timed(H.canonical(), H.iso(t), H.snapshot(rows, t - 60000), { start: P, end: '2026-10-01' }), 'appended');
  }
  for (const [date, hour, mode, restart] of sc.reads) {
    if (restart === 'forget') shared.picture = null;
    if (restart) session.restart();
    const r = await session.refresh(H.canonical(), H.iso(at(date, hour)), H.snapshot(rows, at(date, hour) - 600000), mode || 'ok');
    if (sc.record) for (const item of r.data.periodHistory || []) if (item.content?.kind === 'closing' && item.content.period.start === P) sc.record(item.content.publication);
    const advice = driver.advise(r.data), read = reading(r.data, advice);
    out.push({ at: date + ' ' + hour, read, data: r.data, kept: r.data.liveOverlay?.closedPeriods?.reads || [], hold: () => cents(advice.payPeriodViews.find(item => item.start === P)?.budgetHold), saved: JSON.stringify(shared.rows.map(row => (typeof row.record === 'string' ? JSON.parse(row.record) : row.record)).filter(row => JSON.stringify(row).includes('"closing"'))),
      card(id, start = P) {
        const view = Cards.creditDisplayView(advice.payPeriodViews.find(item => item.start === start)), credit = view?.stackSummary?.credit;
        const row = id ? credit?.lines?.find(line => line.id === id)?.creditRow : credit?.totals?.rowTotals;
        return row ? [cents(row.paid), cents(row.total)] : null;
      },
      head(start = P) { return cents(advice.payPeriodViews.find(item => item.start === start)?.stackSummary?.closedBudget?.actual?.amount); },
      by(id, start = P) { return cents(advice.payPeriodViews.find(item => item.start === start)?.householdBudget?.find(item => item.id === id)?.spent); } });
  }
  return out;
}
const old = (x, start = P) => { const p = x.read.period(start); return p && [p.surplus, p.spent]; };
const shop = (cents, extra = {}) => ({ acct: 'chequing-b', date: '2026-10-01', cents, from: at('2026-10-03', 8), ...extra });
const base = { acct: 'chequing-b', date: '2026-09-25', cents: 82000, from: at('2026-09-25', 8) };
const FIRST = ['2026-10-02', 7.5], SECOND = ['2026-10-03', 12];
// Every later day a finished period is looked at: the provider down the next day, the next period, the one after.
const LATER = [['2026-10-04', 12, 'down'], ['2026-10-05', 12], ['2026-10-16', 12], ['2026-11-01', 12]];
const world = (rows, reads) => ({ rows: () => [base, ...rows], reads });
const same = (r, from, hand) => { for (const x of r.slice(from)) assert.deepEqual(old(x), hand, x.at); };

const tests = {};
for (const [name, acct] of [['from chequing', 'chequing-b'], ['on a card', 'travelvisa']]) {
  tests[`a late purchase of 80 ${name}, on every later day`] = async () => {
    const r = await play(world([shop(8000, { acct })], [FIRST, SECOND, ...LATER]));
    assert.deepEqual(old(r[0]), [1948, 820]);
    same(r, 1, [1868, 900]);
    assert.deepEqual([r[1].read.surplus, r[1].read.spent], [95, 0], 'none of it is in the new period');
    assert.equal(r.at(-1).saved.includes('1948'), true); assert.ok(r.at(-1).saved.startsWith(r[0].saved.slice(0, -1)), 'the saved record is as it was');
  };
  for (const timer of [false, true]) tests[`the same ${name}, ${timer ? 'timer' : 'refresh'} save: restart keeps proof, loss does not`] = async () => {
    const row = shop(8000, { acct }), corrected = [1868, 900], saved = [1948, 820];
    const run = reads => play({ ...world([row], reads), timer });
    const warm = await run([FIRST, SECOND, ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-06', 12, 'down'], ['2026-10-07', 12, 'ok', 'restart'], ['2026-10-16', 12], ['2026-11-01', 12]]);
    assert.deepEqual(old(warm[0]), saved);
    same(warm, 1, corrected);
    const r = await run([FIRST, SECOND, ['2026-10-05', 12, 'ok', 'forget'], ['2026-10-06', 12, 'down'], ['2026-10-07', 12, 'ok', 'restart'], ['2026-10-16', 12], ['2026-11-01', 12]]);
    assert.deepEqual(old(r[1]), corrected);
    // 'forget' deletes the persisted row roster, not merely process memory.
    // The archive names totals, not which references were counted. The
    // observed $80 is real but cannot be proved additional to the archive.
    same(r, 2, saved);
    const late = await run([FIRST, ['2026-10-05', 12, 'ok', 'forget'], ['2026-10-06', 12, 'ok', 'forget']]);
    same(late, 0, saved);
    for (const sample of [warm, r, late]) assert.ok(sample.at(-1).saved.startsWith(sample[0].saved.slice(0, -1)), 'immutable original close');
  };
}
Object.assign(tests, {
  async 'a late card purchase of 40 and one of 65 from the bills account, together, apart and in two categories'() {
    // 1,948 - 40 - 65 = 1,843, and 820 + 105 = 925 spent.
    const card = shop(4000, { id: 9101, acct: 'travelvisa' }), bank = to => shop(6500, { id: 9102, acct: 'chequing-a', ...to });
    const together = await play(world([card, bank()], [FIRST, SECOND, ['2026-10-04', 12, 'late503', 'restart'], ['2026-10-16', 12]]));
    same(together, 1, [1843, 925]);
    const alone = await play(world([bank()], [FIRST, SECOND]));
    assert.deepEqual(old(alone[1]), [1883, 885]);
    const apart = await play(world([card, bank({ from: at('2026-10-04', 8) })], [FIRST, SECOND, ['2026-10-04', 12], ['2026-10-05', 12, 'ok', 'restart']]));
    assert.deepEqual(apart.map(x => old(x)), [[1948, 820], [1908, 860], [1843, 925], [1843, 925]]);
    const two = await play(world([card, bank({ cat: 'Fuel' })], [FIRST, SECOND, ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-06', 12, 'ok', 'forget']]));
    same(two.slice(0, -1), 1, [1843, 925]);
    for (const x of two.slice(1, -1)) assert.deepEqual([x.by('groceries'), x.by('fuel')], [860, 65], x.at);
    assert.deepEqual([old(two.at(-1)), two.at(-1).by('groceries'), two.at(-1).by('fuel')], [[1948, 820], 820, 0], 'no captured roster after erasure');
  },
  async 'a payment renamed for another card after the close leaves every card as it was'() {
    const r = await play(cases.markedForCredit), cards = x => ['triangle', 'mbna', 'heloc'].map(id => x.card(id)?.[0]).concat(x.card()?.[0]);
    for (const x of r.slice(1)) assert.deepEqual([old(x), cards(x)], [[1920, 820], [40, 10, 60, 110]], x.at);
  },
  async 'a period never saved, known only by its opening day in the archive, shows what was really spent'() {
    // Opening day: 2400 - 155 - 1300 - 790 - 60 = 95. Spent since: 1000, so 95 - (1000 - 790) = -115.
    const r = await play({ ...cases.noLastDay, rows: () => cases.noLastDay.rows(at), reads: [['2026-10-02', 12], ['2026-10-16', 9, 'ok', 'forget'], ['2026-10-17', 12]] });
    assert.deepEqual(r.slice(1).map(x => old(x, N)), [[-115, 1000], [-115, 1000]]);
  },
  async 'the ten readings around a restart and a failed check'() {
    const late = shop(8000), start = [FIRST, SECOND, ['2026-10-03', 18]], P0 = [1948, 820], PC = [1868, 900];
    const warm = await play(world([late], [...start, ['2026-10-04', 12, 'down'], ['2026-10-04', 18, 'late503'], ['2026-10-05', 12], ['2026-10-16', 12]]));
    assert.deepEqual(warm.map(x => old(x)), [P0, PC, PC, PC, PC, PC, PC]);
    const again = await play(world([late], [...start, ['2026-10-04', 12, 'ok', 'restart'], ['2026-10-04', 18, 'late503', 'restart'], ['2026-10-05', 12]]));
    assert.deepEqual(again.map(x => old(x)), [P0, PC, PC, PC, PC, PC]);
    // The bank cannot say whose household this is: nothing is shown until it can, and then the corrected figure.
    const shut = await play(world([late], [...start, ['2026-10-04', 12, 'down', 'restart'], ['2026-10-04', 18, 'late503'], ['2026-10-16', 12]]));
    assert.deepEqual(shut.slice(0, 3).concat(shut.slice(4)).map(x => old(x)), [P0, PC, PC, PC, PC]);
    assert.ok(shut[3].read.blank && shut[3].read.surplus === null, 'a dash before the household is confirmed');
  },
  async 'a late card hold counts from the hold on, once, also when it posts in the next period'() {
    const hold = to => shop(8000, { id: 9101, acct: 'travelvisa', plaid: 'P1', pending: true, ...to });
    const r = await play(world([hold({ until: at('2026-10-17', 8) }), shop(8000, { id: 9102, acct: 'travelvisa', plaid: 'S1', pplaid: 'P1', from: at('2026-10-17', 8) })],
      [FIRST, SECOND, ['2026-10-15', 12], ['2026-10-16', 12], ['2026-10-17', 12], ['2026-10-18', 12, 'ok', 'restart']]));
    same(r, 1, [1868, 900]);
    // Posted under an unlinked id after a day without either; then a hold the shop cancelled: three days later it is given back.
    const gap = await play(world([hold({ until: at('2026-10-04', 8) }), shop(8000, { id: 9102, acct: 'travelvisa', plaid: 'S1', from: at('2026-10-05', 8) })],
      [FIRST, SECOND, ['2026-10-04', 12], ['2026-10-05', 12], ['2026-10-09', 12]]));
    same(gap, 1, [1868, 900]);
    const none = await play(world([hold({ until: at('2026-10-04', 8) })], [FIRST, SECOND, ['2026-10-04', 12], ['2026-10-06', 12], ['2026-10-07', 18], ['2026-10-16', 12]]));
    assert.deepEqual(none.map(x => old(x)), [[1948, 820], ...Array(3).fill([1868, 900]), [1948, 820], [1948, 820]]);
  },
  async 'a payment nobody named that comes in late lowers a period never saved, once'() {
    const pay = to => ({ id: 9101, acct: 'chequing-a', date: '2026-10-15', cents: 4000, cat: 'Transfer', payee: 'TV123 TFR-TO C/C', from: at('2026-10-17', 8), ...to });
    // With a restart between its arrival and its name, and without one.
    for (const again of [['2026-10-18', 12, 'ok', 'restart'], ['2026-10-18', 12]]) {
      const r = await play({ ...cases.noCloseMoreSpent, rows: () => [...cases.noClose.rows(at), pay({ until: at('2026-10-20', 8) }), pay({ notes: 'card payment: Travel Visa', from: at('2026-10-20', 8) })],
        reads: [['2026-10-15', 21], ['2026-10-16', 9], ['2026-10-17', 12], again, ['2026-10-20', 12], ['2026-11-01', 12]] });
      assert.deepEqual([r[0].read.surplus, ...r.slice(1).map(x => x.read.period(N)?.surplus)], [-115, -115, -155, -155, -155, -155]);
    }
  },
  async 'where the payday move to savings is the Surplus it stays, and the Budget is corrected'() {
    const move = [{ id: 9201, acct: 'chequing-a', date: '2026-10-02', cents: 50000, cat: 'Transfer', payee: 'AB123 TFR-TO 7000003', from: at('2026-10-02', 7) },
      { id: 9202, acct: 'savings', date: '2026-10-02', cents: -50000, cat: 'Transfer', payee: 'AB123 TFR-FR 7000001', from: at('2026-10-02', 7) }];
    const r = await play(world([shop(8000, { acct: 'travelvisa' }), ...move], [FIRST, SECOND, ['2026-10-04', 12, 'late503', 'restart'], ['2026-10-16', 12]]));
    assert.deepEqual(r.map(x => old(x)), [[500, 820], [500, 900], [500, 900], [500, 900]]);
    // The heading holds the other cards' minimums too, 12 + 10 + 60 = 82, paid.
    for (const x of r.slice(1)) assert.deepEqual([x.card('travelvisa'), x.card()], [[0, 80], [82, 162]], x.at);
  },
  async 'paid back stays, and a late purchase raises only its own card and the heading'() {
    const bought = { acct: 'travelvisa', date: '2026-09-26', cents: 10000, from: at('2026-09-26', 8) };
    const paid = [{ id: 9201, acct: 'chequing-a', date: '2026-09-29', cents: 4000, cat: 'Transfer', payee: 'TV123 TFR-TO C/C', notes: 'card payment: Travel Visa', from: at('2026-09-29', 8) },
      { id: 9202, acct: 'travelvisa', date: '2026-09-29', cents: -4000, cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from: at('2026-09-29', 8) }];
    for (const [acct, hand] of [['cashback', [[40, 100], [0, 80]]], ['travelvisa', [[40, 180], [0, 0]]]]) {
      const r = await play({ rows: () => [{ ...base, cents: 72000 }, bought, ...paid, shop(8000, { acct })], reads: [FIRST, SECOND, ['2026-10-04', 12, 'late503', 'restart'], ['2026-10-16', 12]] });
      for (const x of r.slice(1)) assert.deepEqual([x.card('travelvisa'), x.card('cashback'), x.card()], [...hand, [82 + 40, 82 + 180]], acct + ' ' + x.at);
    }
  },
  async 'two purchases of 80 in the same shop on the same day are two'() {
    const one = shop(8000, { acct: 'travelvisa' }), two = shop(8000, { acct: 'travelvisa', from: at('2026-10-04', 8) });
    const r = await play(world([one, two], [FIRST, SECOND, ['2026-10-05', 12], ['2026-10-06', 12, 'ok', 'restart'], ['2026-10-07', 12, 'ok', 'forget']]));
    // Two concurrent, distinct provider references with the same shape are
    // both money. Ordinary process restart keeps both. Total loss of the
    // retained roster makes the immutable $820 the only proved Budget.
    assert.deepEqual(r.map(x => old(x)), [[1948, 820], [1868, 900], [1788, 980], [1788, 980], [1948, 820]]);
    // The independently observed card purchase total is not the archived
    // waterfall deduction; it remains visible even on the last cold read.
    assert.deepEqual(r.map(x => x.card('travelvisa')), [[0, 0], [0, 80], [0, 160], [0, 160], [0, 160]]);
    assert.ok(r.at(-1).saved.startsWith(r[0].saved.slice(0, -1)), 'immutable original close');
    const both = await play(world([one, { ...two, from: one.from }], [FIRST, SECOND]));
    assert.deepEqual(old(both[1]), [1788, 980]);
  },
  async 'a purchase that goes missing and an equal one that appears are two, also across a restart'() {
    // 820 + 80 + 80 = 980 and 1,948 - 160 = 1,788. The first is posted and stays counted for good; the other one is new, whatever it looks like.
    for (const [acct, to, again] of [['travelvisa', {}, []], ['travelvisa', {}, ['ok', 'restart']], ['chequing-b', { cat: 'Fuel' }, ['ok', 'restart']]]) {
      const r = await play(world([shop(8000, { acct, until: at('2026-10-05', 8) }), shop(8000, { acct, from: at('2026-10-05', 8), ...to })],
        [FIRST, SECOND, ['2026-10-05', 12, ...again], ['2026-10-06', 12, 'ok', 'restart'], ['2026-10-16', 12]]));
      assert.deepEqual(r.map(x => old(x)), [[1948, 820], [1868, 900], ...Array(3).fill([1788, 980])], acct + again);
      if (acct === 'travelvisa') for (const x of r.slice(2)) assert.deepEqual(x.card(acct), [0, 160], x.at);
    }
  },
  async 'two equal purchases, one still a hold: the period is saved once that one has posted'() {
    // X is a hold of 80. It goes, and first Y posts, its equal in shop, card and day: nothing tells Y from the posting of X, so the page has
    // 820 + 80 = 900 and 1,868. That is not saved (#2781). X posts on Oct 6 by the bank's own link: 980 and 1,788, on the page and in the record.
    const buy = more => shop(8000, { acct: 'travelvisa', ...more });
    for (const gone of ['2026-10-02', '2026-10-03']) {
      const r = await play(world([buy({ id: 9101, pending: true, plaid: 'P1', from: at('2026-10-01', 9), until: at(gone, 6) }), buy({ id: 9102, plaid: 'S1', from: at(gone, 6) }), buy({ id: 9103, plaid: 'S2', pplaid: 'P1', from: at('2026-10-06', 8) })],
        [['2026-10-01', 12], FIRST, SECOND, ['2026-10-05', 12], ['2026-10-06', 12], ['2026-10-07', 12, 'ok', 'restart'], ['2026-10-16', 12, 'ok', 'restart']]));
      assert.deepEqual(r.map(x => old(x)), [...Array(4).fill([1868, 900]), ...Array(3).fill([1788, 980])], gone);
      assert.deepEqual(r.map(x => !!x.read.period(P).saved), r.map(x => x.at > '2026-10-06'), gone);
      assert.ok(r.at(-1).saved.includes('1788') && !r.at(-1).saved.includes('1868'), 'one record, with both');
    }
  },
  async 'money back on a late purchase, after a restart'() {
    // Two of 80, then 30 back: 820 + 160 - 30 = 950, 1,948 - 130 = 1,818.
    const card = (cents, day, to) => shop(cents, { acct: 'travelvisa', from: at(day, 8), ...to });
    const r = await play(world([card(8000, '2026-10-03'), card(8000, '2026-10-03'), card(-3000, '2026-10-05')], [FIRST, SECOND, ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-16', 12]]));
    assert.deepEqual(r.map(x => old(x)), [[1948, 820], [1788, 980], [1818, 950], [1818, 950]]);
    // 30 back on what the record itself holds: 820 - 30 = 790, 1,948 + 30 = 1,978.
    const s = await play(world([shop(-3000, { from: at('2026-10-05', 8) })], [FIRST, SECOND, ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-16', 12]]));
    assert.deepEqual(s.map(x => old(x)), [[1948, 820], [1948, 820], [1978, 790], [1978, 790]]);
  },
  async 'money back that returns under another number counts once, and not while no whole read holds it'() {
    // Two of 80 and 30 back: 950 and 1,818. Without the 30: 980 and 1,788. The list is dropped at the next payday, the figure stays.
    const card = (cents, day, until) => shop(cents, { acct: 'travelvisa', from: at(day, 8), ...(until ? { until: at(until, 8) } : {}) }), two = [card(8000, '2026-10-03'), card(8000, '2026-10-03')];
    for (const restart of [undefined, 'restart']) {
      const r = await play(world([...two, card(-3000, '2026-10-04', '2026-10-05'), card(-3000, '2026-10-05', '2026-10-06'), card(-3000, '2026-10-07', '2026-10-16'), card(-3000, '2026-10-16')],
        [FIRST, SECOND, ['2026-10-04', 12], ['2026-10-05', 12, 'ok', restart], ['2026-10-06', 12, 'ok', restart], ['2026-10-07', 12, 'ok', restart], ['2026-10-16', 12, 'ok', restart], ['2026-10-17', 12]]));
      assert.deepEqual(r.map(x => old(x)), [[1948, 820], [1788, 980], [1818, 950], [1818, 950], [1788, 980], ...Array(3).fill([1818, 950])], restart);
    }
    // The 30 stands in the record already: 3,100 - 250 - 82 - 790 = 1,978.
    const own = (day, until) => ({ ...base, date: '2026-09-28', cents: -3000, from: at(day, 8), until: at(until, 8) });
    const s = await play(world([own('2026-09-28', '2026-10-03'), own('2026-10-03', '2026-10-04'), own('2026-10-05', '2026-12-01')],
      [FIRST, SECOND, ['2026-10-04', 12], ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-16', 12]]));
    assert.deepEqual(s.map(x => old(x)), [[1978, 790], [1978, 790], [1948, 820], [1978, 790], [1978, 790]]);
  },
  async 'a late purchase beside a saved record whose categories do not add up to its Budget'() {
    // The record: Budget 820 and 1,948, of which 740 stands in a category. 80 more in a category it has no row for: 900 and 1,868.
    const record = saved => { saved.budgetHold = 820; saved.closeStackSurplus.amount = 1948; };
    const r = await play({ rows: () => [{ ...base, cents: 74000 }, shop(8000, { cat: 'Misc' })], record, reads: [FIRST, SECOND, ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-16', 12]] });
    assert.deepEqual(r.map(x => [old(x)[0], x.hold()]), [[1948, 820], ...Array(3).fill([1868, 900])]);
  },
  async 'one reading is kept for a finished period, however often the server restarts, and nothing counted is lost'() {
    // The 80 is in the bank read on every other day only.
    const days = [3, 4, 5, 6, 7, 8, 9, 10], day = n => '2026-10-' + String(n).padStart(2, '0');
    const r = await play(world(days.filter(n => n % 2).map(n => shop(8000, { id: 9101, acct: 'travelvisa', from: at(day(n), 8), until: at(day(n + 1), 8) })),
      [FIRST, ...days.map(n => [day(n), 12, 'ok', 'restart']), ['2026-10-16', 12], ['2026-10-17', 12]]));
    same(r, 1, [1868, 900]);
    const own = x => x.kept.filter(item => item.start === P).flatMap(item => item.list);
    assert.deepEqual(r.map(x => own(x).length), r.map(() => 1));
    assert.equal(own(r[8])[0].ledger.length, own(r[1])[0].ledger.length);
    assert.deepEqual(r.slice(-2).map(x => [own(x)[0].ledger, own(x)[0].rows.length > 0]), [[undefined, true], [undefined, true]], 'after the next payday only the figures');
    // A card payment that comes and goes at every read while the close may still wait: the newest twenty changes are kept.
    const { data } = r[1]; let picture = data;
    for (let i = 0; i < 50; i++) picture = { ...data, liveOverlay: { ...data.liveOverlay, closedPeriods: carry({ data: picture }, data, { start: P, end: '2026-10-01', base: {},
      whole: { ledger: new Map(), read: { base: 'one', at: String(i), asOf: '2026-10-03', rows: [], credit: { paid: i % 2, rows: [] } } } }) } };
    const { paid } = picture.liveOverlay.closedPeriods.reads.find(item => item.start === P).list[0];
    assert.deepEqual([paid.length, paid.at(-1)], [20, { at: '49', back: { paid: 1, rows: [] } }]);
  },
  async 'the page of a saved period prints Credit with its amounts and its lines add up to the Surplus, also after a restart'() {
    // Two cards, 50 and 80, beside the minimums of 82. Bought on them: Budget 820 + 130 = 950, Credit 82, 3,100 - 250 - 950 - 82 = 1,818.
    // Sent to them with nothing bought: Budget 820, Credit 212, 3,100 - 250 - 820 - 212 = 1,818.
    const two = [['travelvisa', 'Travel Visa', 5000], ['cashback', 'TD Cash Back Visa', 8000]], day = '2026-09-29', from = at(day, 8);
    const bought = two.map(([acct, , cents]) => ({ acct, date: '2026-09-24', cents, from: at('2026-09-24', 8) }));
    const sent = two.flatMap(([acct, name, cents]) => [{ acct: 'chequing-a', date: day, cents, cat: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: 'card payment: ' + name, from },
      { acct, date: day, cents: -cents, cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from }]);
    for (const [rows, budget, credit] of [[bought, 950, [82]], [sent, 820, [212]]]) {
      for (const x of await play({ rows: () => [base, ...rows], reads: [FIRST, SECOND, ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-16', 12]] })) {
        const page = await loadStackPage({ data: x.data, periods: [] }); page.selectPeriod(P);
        const line = name => (stripMarkup(page.blockHtml('waterfall').split(`data-row="${name}"`)[1].split('data-row=')[0]).match(/\$[\d,.]+/g) || []).map(text => Number(text.replace(/[$,]/g, '')));
        const [total, bills, spent, mortgage, surplus] = ['total', 'bills', 'budget', 'mortgage', 'surplus'].map(name => line(name)[0]);
        assert.deepEqual([total, bills, spent, mortgage, line('credit'), surplus], [3100, 250, budget, 0, credit, 1818], x.at);
        assert.equal(total - surplus, bills + spent + mortgage + credit[0]);
      }
    }
  },
  async 'a late purchase whose amount changes counts at what it is now'() {
    const rows = [shop(8000, { id: 9101, until: at('2026-10-04', 8) }), shop(3000, { id: 9101, from: at('2026-10-04', 8) })];
    const r = await play(world(rows, [FIRST, SECOND, ['2026-10-04', 12], ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-06', 12, 'ok', 'restart'], ['2026-10-07', 12, 'ok', 'forget'], ['2026-10-16', 12]]));
    assert.deepEqual(r.map(x => old(x)), [[1948, 820], [1868, 900], ...Array(3).fill([1918, 850]), [1948, 820], [1948, 820]]);
  },
  async 'a late purchase that drops out of the bank read again stays counted'() {
    const r = await play(world([shop(8000, { acct: 'travelvisa', until: at('2026-10-04', 8) })], [FIRST, SECOND, ['2026-10-04', 12], ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-16', 12]]));
    same(r, 1, [1868, 900]);
    for (const x of r.slice(1)) assert.deepEqual(x.card('travelvisa'), [0, 80], x.at);
    // One the record holds, gone from the bank read while the server finds no kept picture: the record's 920 stays. 1,948 - 100 = 1,848.
    const gone = await play(world([shop(10000, { date: '2026-09-28', from: at('2026-09-28', 8), until: at('2026-10-04', 8) })], [FIRST, SECOND, ['2026-10-04', 12, 'ok', 'forget'], ['2026-10-16', 12]]));
    same(gone, 0, [1848, 920]);
  },
  async 'a purchase filed under another category afterwards takes its money along, once'() {
    const late = to => shop(8000, { id: 9101, acct: 'travelvisa', ...to });
    const r = await play(world([late({ until: at('2026-10-04', 8) }), late({ cat: 'Fuel', from: at('2026-10-04', 8) })], [FIRST, SECOND, ['2026-10-04', 12], ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-06', 12, 'ok', 'restart'], ['2026-10-07', 12, 'ok', 'forget']]));
    same(r.slice(0, -1), 1, [1868, 900]);
    for (const x of r.slice(2, -1)) assert.deepEqual([x.by('groceries'), x.by('fuel'), x.card('travelvisa')], [820, 80, [0, 80]], x.at);
    assert.deepEqual([old(r.at(-1)), r.at(-1).by('groceries'), r.at(-1).by('fuel')], [[1948, 820], 820, 0]);
    const own = [{ ...base, cents: 74000 }, { ...base, id: 9102, cents: 8000, until: at('2026-10-03', 8) }, { ...base, id: 9102, cents: 8000, cat: 'Fuel', from: at('2026-10-03', 8) }];
    const s = await play({ rows: () => own, reads: [FIRST, SECOND, ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-06', 12, 'ok', 'forget']] });
    same(s, 0, [1948, 820]);
    for (const x of s.slice(1, -1)) assert.deepEqual([x.by('groceries'), x.by('fuel')], [740, 80], x.at);
    assert.deepEqual([s.at(-1).by('groceries'), s.at(-1).by('fuel')], [820, 0]);
    // The only purchase of a category goes to another one, and 50 more comes in late: 820 + 50 = 870, 1,948 - 50 = 1,898.
    const only = to => ({ ...base, id: 9102, cents: 8000, ...to });
    const t = await play({ rows: () => [{ ...base, cents: 74000 }, only({ cat: 'Misc', until: at('2026-10-03', 8) }), only({ from: at('2026-10-03', 8) }), shop(5000)],
      reads: [FIRST, SECOND, ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-16', 12]] });
    assert.deepEqual(t.map(x => old(x)), [[1948, 820], ...Array(3).fill([1898, 870])]);
  },
  async 'a late purchase in a category the saved record has nothing for'() {
    // 1,948 - 80 = 1,868 and 820 + 80 = 900: in Other spending, and in Shopping, which has no plan and is listed there too; then beside
    // 770 of groceries, 20 of other things and 30 of Shopping: 20 + 30 + 80 = 130. The Budget head says the same 900 where it had a figure.
    for (const [own, cat, hand] of [[[base], 'Misc', 80], [[base], 'Shopping', 80],
      [[{ ...base, cents: 77000 }, { ...base, cat: 'Misc', cents: 2000 }, { ...base, cat: 'Shopping', cents: 3000 }], 'Shopping', 130]]) {
      const r = await play({ rows: () => [...own, shop(8000, { cat, acct: 'travelvisa' })], reads: [FIRST, SECOND, ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-06', 12, 'ok', 'forget'], ['2026-10-16', 12]] });
      assert.deepEqual(old(r[0]), [1948, 820]);
      same(r.slice(0, 3), 1, [1868, 900]);
      same(r, 3, [1948, 820]);
      for (const x of r.slice(1, 3)) assert.deepEqual([x.by('other-spending'), x.card('travelvisa'), x.head()], [hand, [0, 80], r[0].head() && 900], cat + ' ' + x.at);
    }
  },
  async 'a late card hold comes on top of the interest that card was charged'() {
    // Bought on the card: 10 of interest, then the 80 beside it. The period's own Surplus goes down by the 80 alone.
    const interest = { acct: 'travelvisa', date: '2026-09-28', cents: 1000, cat: null, payee: 'INTEREST CHARGE', from: at('2026-09-28', 8) };
    const r = await play(world([interest, shop(8000, { acct: 'travelvisa', pending: true })], [FIRST, SECOND, ['2026-10-04', 12, 'late503', 'restart'], ['2026-10-05', 12]]));
    for (const x of r.slice(1)) assert.deepEqual([x.card('travelvisa'), old(x)], [[0, 90], [cents(old(r[0])[0] - 80), 900]], x.at);
  },
  async 'a purchase the saved record holds whose amount is corrected afterwards (amendment 3.12)'() {
    // By hand: 3100 - 250 - 82 - (820 + 100) = 1848 when it is saved; the 100 becomes 80: 1868. The record itself keeps the 100.
    const own = to => ({ id: 9101, acct: 'travelvisa', date: '2026-09-28', cents: 10000, from: at('2026-09-28', 8), ...to });
    const r = await play(world([own({ until: at('2026-10-03', 8) }), own({ cents: 8000, from: at('2026-10-03', 8) })],
      [FIRST, SECOND, ['2026-10-04', 12, 'ok', 'restart'], ['2026-10-05', 12, 'late503'], ['2026-10-16', 12]]));
    assert.deepEqual(old(r[0]), [1848, 920]);
    same(r, 1, [1868, 900]);
    assert.ok(r.every(x => x.saved.startsWith(r[0].saved.slice(0, -1))), 'the saved close is not touched');
  },
  async 'spending that is called a card payment only after the close stays spent (amendment 3.3)'() {
    const own = to => ({ id: 9101, acct: 'chequing-b', date: '2026-09-28', cents: 10000, from: at('2026-09-28', 8), ...to });
    const r = await play({ rows: () => [{ ...base, cents: 72000 }, own({ until: at('2026-10-03', 8) }), own({ cat: 'Transfer', notes: 'card payment: Travel Visa', from: at('2026-10-03', 8) })],
      reads: [FIRST, SECOND, ['2026-10-04', 12], ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-06', 12, 'ok', 'forget'], ['2026-10-16', 12]] });
    same(r, 0, [1948, 820]);
  },
  async 'a purchase dated the payday belongs to the new period only'() {
    const r = await play(world([shop(8000, { date: '2026-10-02' })], [FIRST, SECOND, ['2026-10-05', 12, 'ok', 'forget']]));
    same(r, 0, [1948, 820]);
    assert.deepEqual(r.slice(1).map(x => x.read.spent), [80, 80]);
  },
  async 'a card payment nobody named, and its name afterwards, change nothing in a saved period'() {
    const pay = to => ({ id: 9101, acct: 'chequing-a', date: '2026-09-30', cents: 4000, cat: 'Transfer', payee: 'TV123 TFR-TO C/C', from: at('2026-09-30', 8), ...to });
    const card = { acct: 'travelvisa', date: '2026-09-30', cents: -4000, cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from: at('2026-10-04', 8) };
    const bought = { acct: 'travelvisa', date: '2026-09-26', cents: 10000, from: at('2026-09-26', 8) };
    const r = await play({ rows: () => [{ ...base, cents: 72000 }, bought, pay({ until: at('2026-10-04', 8) }), pay({ notes: 'card payment: Travel Visa', from: at('2026-10-04', 8) }), card,
      shop(8000, { acct: 'cashback', from: at('2026-10-05', 8) })], reads: [FIRST, SECOND, ['2026-10-04', 12], ['2026-10-05', 12], ['2026-10-16', 12]] });
    const first = old(r[0]), paid = r.map(x => x.card('travelvisa')[0]);
    assert.deepEqual(r.map(x => old(x)), [first, first, first, ...Array(2).fill([first[0] - 80, 900])]);
    assert.deepEqual(paid, Array(5).fill(paid[0]), 'paid back as it was when the period was saved');
    assert.deepEqual(r.map(x => [x.card('travelvisa')[1], x.card('cashback')[1]]), [[100, 0], [100, 0], [100, 0], [100, 80], [100, 80]]);
  },
  async 'a period never saved: the last-day reading less what came in later, and it stays'() {
    const r = await play({ ...cases.noCloseMoreSpent, rows: () => cases.noCloseMoreSpent.rows(at), reads: [...cases.noCloseMoreSpent.reads, ['2026-10-20', 12, 'ok', 'restart'], ['2026-11-01', 12], ['2026-11-15', 12]] });
    assert.equal(r[0].read.surplus, -115);
    assert.deepEqual(r.slice(1).map(x => x.read.period(N)?.surplus), [-115, -145, -145, -145, -145]);
  },
});
(async () => {
  await driver.ready;
  await play(world([], [FIRST])); // first use loads every module
  let failed = 0;
  for (const [name, run] of require('./lib/case-share').share(Object.entries(tests))) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    try { await run(); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + '\n' + (error.stack || error)); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})();
