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
const Cards = require('../public/forecast-card-period');
driver.setMap(H.accountMap);
H.CATS.Shopping = 518;
H.snapshot([], 0).categories.push({ id: 518, name: 'Shopping', is_income: false, exclude_from_totals: false });

const P = '2026-09-18', N = '2026-10-02';
const cents = value => (Number.isFinite(value) ? Math.round(value * 100) / 100 : null);
// A read: [date, hour, provider mode, 'restart' or 'forget' (a restart that finds no kept picture)].
async function play(sc) {
  const rows = rowsFor(sc), shared = { rows: [], picture: null }, session = driver.session(shared), out = [];
  for (const [date, hour, mode, restart] of sc.reads) {
    if (restart === 'forget') shared.picture = null;
    if (restart) session.restart();
    const r = await session.refresh(H.canonical(), H.iso(at(date, hour)), H.snapshot(rows, at(date, hour) - 600000), mode || 'ok');
    const advice = driver.advise(r.data), read = reading(r.data, advice);
    out.push({ at: date + ' ' + hour, read, saved: JSON.stringify(shared.rows.map(row => (typeof row.record === 'string' ? JSON.parse(row.record) : row.record)).filter(row => JSON.stringify(row).includes('"closing"'))),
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
  tests[`the same ${name}, after a restart that finds no kept picture`] = async () => {
    const r = await play(world([shop(8000, { acct })], [FIRST, SECOND, ['2026-10-05', 12, 'ok', 'forget'], ['2026-10-06', 12, 'down'], ['2026-10-07', 12, 'ok', 'restart'], ['2026-10-16', 12], ['2026-11-01', 12]]));
    same(r, 1, [1868, 900]);
    const late = await play(world([shop(8000, { acct })], [FIRST, ['2026-10-05', 12, 'ok', 'forget'], ['2026-10-06', 12, 'ok', 'forget']]));
    same(late, 1, [1868, 900]);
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
    const two = await play(world([card, bank({ cat: 'Fuel' })], [FIRST, SECOND, ['2026-10-05', 12, 'ok', 'forget']]));
    same(two, 1, [1843, 925]);
    for (const x of two.slice(1)) assert.deepEqual([x.by('groceries'), x.by('fuel')], [860, 65], x.at);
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
    const r = await play(world([one, two], [FIRST, SECOND, ['2026-10-05', 12], ['2026-10-06', 12, 'ok', 'forget']]));
    assert.deepEqual(r.map(x => old(x)), [[1948, 820], [1868, 900], [1788, 980], [1788, 980]]);
    assert.deepEqual(r.map(x => x.card('travelvisa')), [[0, 0], [0, 80], [0, 160], [0, 160]]);
    const both = await play(world([one, { ...two, from: one.from }], [FIRST, SECOND]));
    assert.deepEqual(old(both[1]), [1788, 980]);
  },
  async 'a late purchase whose amount changes counts at what it is now'() {
    const rows = [shop(8000, { id: 9101, until: at('2026-10-04', 8) }), shop(3000, { id: 9101, from: at('2026-10-04', 8) })];
    const r = await play(world(rows, [FIRST, SECOND, ['2026-10-04', 12], ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-06', 12, 'ok', 'forget'], ['2026-10-16', 12]]));
    assert.deepEqual(r.map(x => old(x)), [[1948, 820], [1868, 900], ...Array(4).fill([1918, 850])]);
  },
  async 'a late purchase that drops out of the bank read again stays counted'() {
    const r = await play(world([shop(8000, { acct: 'travelvisa', until: at('2026-10-04', 8) })], [FIRST, SECOND, ['2026-10-04', 12], ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-16', 12]]));
    same(r, 1, [1868, 900]);
    for (const x of r.slice(1)) assert.deepEqual(x.card('travelvisa'), [0, 80], x.at);
  },
  async 'a purchase filed under another category afterwards takes its money along, once'() {
    const late = to => shop(8000, { id: 9101, acct: 'travelvisa', ...to });
    const r = await play(world([late({ until: at('2026-10-04', 8) }), late({ cat: 'Fuel', from: at('2026-10-04', 8) })], [FIRST, SECOND, ['2026-10-04', 12], ['2026-10-05', 12, 'ok', 'restart'], ['2026-10-06', 12, 'ok', 'forget']]));
    same(r, 1, [1868, 900]);
    for (const x of r.slice(2)) assert.deepEqual([x.by('groceries'), x.by('fuel'), x.card('travelvisa')], [820, 80, [0, 80]], x.at);
    const own = [{ ...base, cents: 74000 }, { ...base, id: 9102, cents: 8000, until: at('2026-10-03', 8) }, { ...base, id: 9102, cents: 8000, cat: 'Fuel', from: at('2026-10-03', 8) }];
    const s = await play({ rows: () => own, reads: [FIRST, SECOND, ['2026-10-05', 12, 'ok', 'forget']] });
    same(s, 0, [1948, 820]);
    for (const x of s.slice(1)) assert.deepEqual([x.by('groceries'), x.by('fuel')], [740, 80], x.at);
  },
  async 'a late purchase in a category the saved record has nothing for'() {
    // 1,948 - 80 = 1,868 and 820 + 80 = 900: in Other spending, and in Shopping, which has no plan and is listed there too; then beside
    // 770 of groceries, 20 of other things and 30 of Shopping: 20 + 30 + 80 = 130. The Budget head says the same 900 where it had a figure.
    for (const [own, cat, hand] of [[[base], 'Misc', 80], [[base], 'Shopping', 80],
      [[{ ...base, cents: 77000 }, { ...base, cat: 'Misc', cents: 2000 }, { ...base, cat: 'Shopping', cents: 3000 }], 'Shopping', 130]]) {
      const r = await play({ rows: () => [...own, shop(8000, { cat, acct: 'travelvisa' })], reads: [FIRST, SECOND, ['2026-10-05', 12, 'ok', 'forget'], ['2026-10-16', 12]] });
      assert.deepEqual(old(r[0]), [1948, 820]);
      same(r, 1, [1868, 900]);
      for (const x of r.slice(1)) assert.deepEqual([x.by('other-spending'), x.card('travelvisa'), x.head()], [hand, [0, 80], r[0].head() && 900], cat + ' ' + x.at);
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
  for (const [name, run] of Object.entries(tests)) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    try { await run(); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + '\n' + (error.stack || error)); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})();
