'use strict';
/* The rule for money that comes back (#2785) on one tree with the January changes (#2787). Where one of them says something about a line of the other, both
 * have to hold. One invented household (lib/money-back/household.js), read day by day over the payday of January 1, by the refresh and by the timer.
 * By hand, December 18 to 31: pay 1,000, a bill of 70, groceries 200, a plan of 260. Running 1,000 - 70 - 260 = 670, finished 1,000 - 70 - 200 = 730,
 * and 630 with a dinner of 100 beside them. The page is read from January 1 on, the first save comes on January 4.
 *   sides  what goes red when one of the two is taken away
 * `node test/test-january-refunds.js [part of a name]` */
const assert = require('node:assert/strict');
const { cards: { C, D, NOTE_D }, driver, household, snapshot, at, closes, viewOf, PAYS, FOOD, CASH, PERIOD, NEXT } = require('./lib/money-back/household');
const { loadStackPage } = require('./lib/budget-page-harness');
const B = 'chequing-a', W = 'chequing-b', S = 'savings', J = d => '2027-01-' + d, g = { group: 1 };
const row = (acct, date, amount, payee, cat, more) => ({ acct, date: date.length === 2 ? '2026-12-' + date : date, amount, payee, cat, ...more });
const diner = (acct, date, amount, more) => row(acct, date, amount, 'Invented Diner', 'Restaurants', more), phone = date => row(B, date, 70, 'Invented Phone Co', 'Phone');
const sent = (amount, date) => [row(B, date, amount, 'TV123 TFR-TO C/C', 'Transfer', { notes: 'card payment: ' + C }), row(C, date, -amount, 'PAYMENT - THANK YOU', 'Transfer')];
// The bank's own move between two accounts of the household, told by the last digits of the other one (#2766).
const DIGITS = { [W]: '5274', [S]: '8391' };
const move = (date, from, to, amount) => [[from, amount, 'PTS TO: 0045612' + DIGITS[to]], [to, -amount, 'PTS FRM: 0045612' + DIGITS[from]]].map(([acct, n, bank]) => row(acct, date, n, 'Invented transfer', null, { bank }));
const BILL = { bills: [{ id: 'phone', label: 'Invented Phone Co', amount: 70, day: 22, payee: 'Invented Phone Co', frequency: 'monthly', confidence: 'confirmed', payingAccount: B }] };

// December's Surplus on each day (from that day on), what is saved, January while it runs and at its end, and the heading of the card's Credit line.
const cases = {
  // sides: without #2785 630 and no save at all; without #2787 the ended period shows $0 / $0 for the card.
  'the return is first seen after the period has ended, on another card': [[diner(C, '19', 100, g), diner(D, '31', -40, { ...g, from: J('02') })],
    { '2026-12-31': 630, [J('02')]: 670 }, 670, [740, 800], '$0 / $100'],
  // The save is the save (#2787): what comes back after it changes neither the record nor the page.
  'the return is first seen after the save': [[diner(C, '19', 100, g), diner(C, '30', -100, { ...g, from: J('08') })], { '2026-12-31': 630 }, 630, [740, 800]],
  'the return is dated after the period: it is January\'s': [[diner(C, '19', 100, g), diner(C, J('02'), -100, g)], { '2026-12-31': 630 }, 630, [740, 900], '$0 / $100'],
  // 100 left Bills, 40 came back on another card: 60 counted and 40 beside it. sides: without #2785 no save; without #2787 $100 / $0.
  'back on another card, its own card paid whole': [[diner(C, '19', 100, g), diner(D, '22', -40, g), ...sent(100, '28')], { '2026-12-31': 630 }, 630, [740, 800], '$100 / $100'],
  // sides: without #2785 the return does not count, 680; without #2787 the bank's move counts as spent, 680.
  'a return and the bank\'s own move, the same day, account and amount': [[diner(W, '19', 50, g), diner(B, '22', -50, g), ...move('22', W, S, 50)], { '2026-12-31': 670, [J('01')]: 730 }, 730, [740, 800]],
  'a return and the bank\'s move back, the same day and amount': [[diner(W, '19', 50, g), ...move('20', W, S, 50), diner(W, '22', -50, g), ...move('22', S, W, 50)], { '2026-12-31': 670, [J('01')]: 730 }, 730, [740, 800]],
  // The read of January 1 begins after the purchase; the group's earlier rows join it.
  'bought before the opening, given back in its group': [[diner(W, '2026-11-02', 60, g), diner(W, '22', -60, g)], { '2026-12-31': 670, [J('01')]: 790 }, 790, [740, 800]],
};
const DAYS = [['2026-12-21', 12], ['2026-12-31', 12], [J('01'), 5], [J('02'), 12], [J('03'), 12], [J('04'), 12], [J('05'), 12], [J('09'), 12], [J('15'), 12]], SAVE = J('04');
const text = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

async function play(rows, byDay, close, [running, later], credit, timer) {
  const session = driver.session(), all = [...PAYS, ...FOOD, phone('2026-11-22'), phone('22'), ...rows];
  let hand;
  for (const [day, hour] of DAYS) {
    const time = at(day, hour), bank = () => { const read = snapshot(all, day, hour);
      for (const account of read.accounts) { const id = Object.keys(CASH).find(key => CASH[key] === account.id); if (DIGITS[id]) account.mask = DIGITS[id]; } return read; };
    if (timer && day >= SAVE) await session.timed(household(BILL), new Date(time - 600000).toISOString(), bank(), PERIOD);
    const { data } = await session.refresh(household(BILL), time.toISOString(), bank(), 'ok', day >= SAVE && (!timer || day > SAVE));
    if (day < '2026-12-31') continue;
    hand = byDay[day] ?? hand;
    assert.equal(viewOf(data, PERIOD.start).stackSummary.surplus.amount, hand, day);
    assert.deepEqual(closes(session, PERIOD), day < SAVE ? ['not saved'] : [close], day + ', the record');
    if (day > PERIOD.end) assert.equal(viewOf(data, NEXT.start).stackSummary.surplus.amount, day > NEXT.end ? later : running, day + ', January');
    if (!credit || day === '2026-12-31') continue;
    const page = await loadStackPage({ data, periods: [] });
    page.selectPeriod(PERIOD.start);
    assert.equal(text(page.blockHtml('credit')).match(/\$[\d,.]+ \/ \$[\d,.]+/)?.[0], credit, day + ', Credit');
  }
}
(async () => {
  await driver.ready;
  let failed = 0;
  for (const [name, [rows, byDay, close, january, credit]] of Object.entries(cases).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]))) for (const timer of [false, true]) {
    const what = `${name}, ${timer ? 'the timer' : 'the refresh'}`;
    try { await play(rows, byDay, close, january, credit, timer); console.log('ok - ' + what); }
    catch (error) { failed++; console.log('NOT OK - ' + what + '\n  ' + error.message.split('\n').slice(0, 8).join('\n  ')); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
