'use strict';
/* The sheet of a card in a pay period that has ended says what its row in the Credit list says.
 * Through the real refresh and the real page, in an invented household (test/lib/refresh-household), the period Sep 18 to Oct 1. By hand:
 *   line of credit: minimum 800, paid 850:                  sheet paid 850, as the row 850 / 800
 *   the same, still pending, counts at once:            850 paid back leaves 0 owing, 300 leaves 500
 *   card kept by hand: minimum 140, paid 160, no purchases: sheet "Minimum 140, paid 160", as in the open period
 *   card with a feed: bought 50, 30 and 20 (unsorted), paid 40: all purchases are listed until the period is saved
 *   the same, where today's reading begins after Sep 22:    no list, a dash, as before
 * `node test/test-finished-card-sheet.js` */
const { test, before, after } = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity, cardsOf } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
driver.setMap(H.accountMap);
const P = '2026-09-18', OWN = ['heloc', 'triangle'];
const canonical = () => {
  const data = H.canonical();
  for (const [id, amount] of [['heloc-min', 800], ['triangle-min', 140]]) data.plan.obligations.find(row => row.id === id).amount = amount;
  return data;
};
const row = (acct, date, cents, more = {}) => ({ acct, date, cents, from: at(date, 8), ...more });
const repay = (card, name, date, cents) => [row('chequing-a', date, cents, { cat: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: 'card payment: ' + name }),
  row(card, date, -cents, { cat: 'Transfer', payee: 'PAYMENT - THANK YOU' })];
const rows = (loc, pending) => rowsFor({ drop: event => event.rows.some(item => OWN.includes(item.acct) && item.date >= P && item.date <= '2026-10-01'), rows: () => [
  ...repay('heloc', H.CARDNAME.heloc, '2026-09-25', loc * 100).slice(0, pending ? 1 : 2).map(item => ({ ...item, pending })), ...repay('triangle', H.CARDNAME.triangle, '2026-09-21', 16000),
  row('travelvisa', '2026-09-22', 5000), row('travelvisa', '2026-09-26', 3000), row('travelvisa', '2026-09-27', 2000, { cat: null }), ...repay('travelvisa', H.CARDNAME.travelvisa, '2026-09-28', 4000)] });
const refresh = async (session, date, hour, loc = 850, save = false, pending = false) => (await session.refresh(canonical(), H.iso(at(date, hour)), H.snapshot(rows(loc, pending), at(date, hour) - 60000), 'ok', save)).data;
before(async () => { await driver.ready; await refresh(driver.session(), '2026-10-01', 9); }); // a process's first refresh has no bank reading
after(() => driver.close());

async function shown(data) {
  const page = await loadStackPage({ data, periods: [] });
  page.selectPeriod(P);
  const ctx = page.context(), view = ctx.recommendation.payPeriodViews.find(item => item.start === P);
  const sheet = id => stripMarkup(page.sandbox.StackSheet.html(ctx, 'card:' + id)).replace(/\s+/g, ' ').trim();
  const figures = id => Object.fromEntries([...sheet(id).matchAll(/(Minimum|Spent|Paid back|Still owing) (\$[\d.,]+|—)/g)].map(match => [match[1], match[2]]));
  return { saved: !!view.capturedClose, cards: cardsOf(view).cards, figures, list: sheet('travelvisa').split('Transactions ')[1] };
}

test('the sheet of a finished period says what the list says', async () => {
  const session = driver.session();
  for (const [date, hour] of [['2026-10-01', 20], ['2026-10-02', 12]]) {
    const data = await refresh(session, date, hour), x = await shown(data);
    assert.equal(x.saved, false, date);
    assert.deepEqual([x.cards.heloc, x.cards.triangle, x.cards.travelvisa], [[850, 800], [160, 140], [40, 100]], date + ': the list');
    assert.deepEqual(x.figures('heloc'), { Minimum: '$800', 'Paid back': '$850', 'Still owing': '$0' }, date);
    assert.deepEqual(x.figures('triangle'), { Minimum: '$140', 'Paid back': '$160', 'Still owing': '$0' }, date);
    assert.equal(x.list, 'Sep 28 Payment sent +$40 Sep 27 Invented Grocer $20 Sep 26 Invented Grocer $30 Sep 22 Invented Grocer $50', date);
    if (date === '2026-10-01') continue;
    const packet = data.liveOverlay.currentPeriodActuals;
    packet.coverageStart = packet.transactionWindow.startDate = '2026-09-23';
    packet.transactions = packet.transactions.filter(tx => tx.date >= '2026-09-23');
    assert.match((await shown(data)).list, /—$/, 'the reading does not cover the period');
  }
});

for (const [loc, left] of [[850, 0], [300, 500]]) test(`${loc} to the line of credit, still pending, counts at once`, async () => {
  const session = driver.session();
  for (const [date, hour] of [['2026-10-01', 20], ['2026-10-02', 12]]) {
    const x = await shown(await refresh(session, date, hour, loc, false, true));
    assert.deepEqual([x.cards.heloc, x.figures('heloc')], [[loc, 800], { Minimum: '$800', 'Paid back': '$' + loc, 'Still owing': '$' + left }], date);
  }
});

test('a saved period stays as it is: it holds no purchases', async () => {
  const session = driver.session();
  await refresh(session, '2026-10-01', 20, 800);
  const x = await shown(await refresh(session, '2026-10-05', 12, 800, true));
  assert.equal(x.saved, true);
  assert.deepEqual(x.figures('triangle'), { Minimum: '$140', 'Paid back': '$160', 'Still owing': '—' });
  assert.equal(x.list, 'Sep 28 Payment sent +$40 —');
});
