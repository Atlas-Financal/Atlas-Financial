'use strict';
/* The card sheet lists what the card's own total includes besides this period's spending, so it never says $0 owing beside a
 * card that owes money. Invented cards only, served through the real page. Expected figures, by hand:
 *   earlier purchases: a 100 purchase last period less a 45 payment leaves 55, with nothing spent this period -> 55 owing.
 *   part repaid: 20 more is paid toward a 30 minimum -> 55 - 20 = 35 of the earlier purchases is left (the sheet prints the 55
 *     and the 20, #2577) and the active sheet prints the $10 minimum still open at payday, not the $20 of the statement already paid before then.
 *     Owing is the larger, 35, never both (amendment 3.8).
 *   over the limit: 1,020 posted on a 1,000 limit -> 20 over, 20 owing although nothing was spent this period. With the
 *   payment evidence missing the 20 over still shows and Still owing is a dash.
 * `node test/test-card-sheet-owes-everything.js` */
const assert = require('node:assert/strict');
const Carry = require('./ledger-simulator/card-ended-purchase-carry');
const { world } = require('./ledger-simulator/household');
const { loadStackPage } = require('./lib/budget-page-harness');

const rowsOf = html => [...html.matchAll(/<dt>([^<]*)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)]
  .map(([, label, value]) => [label, value.replace(/<[^>]*>/g, '').trim()]);
async function limitSheet(posted) {
  const { data } = world(37, 0, []);
  Object.assign(data.debts.find(row => row.id === 'travelvisa'), { limit: 1000, balance: posted, pending: 0, pendingUnknown: false });
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  return rowsOf(page.sandbox.StackSheet.html(page.context(), 'card:travelvisa'));
}

(async () => {
  const base = Carry.loadWorld(), history = [Carry.purchase, ...Carry.paid(45)];
  const earlier = rowsOf((await Carry.read(base, Carry.NEXT, history)).sheet);
  assert.deepEqual(earlier, [['Spent', '$0'], ['Paid back', '$0'], ['Earlier purchases to repay', '$55'], ['Still owing', '$55']]);

  const part = rowsOf((await Carry.read(base, Carry.NEXT_LATE, [...history, ...Carry.paid(20, Carry.NEXT_LATE)],
    { secondMinimum: 30, statement: true })).sheet);
  assert.deepEqual(part, [['Minimum', '$10'], ['Paid back', '$20'], ['Earlier purchases to repay', '$55'], ['Still owing', '$35']]);
  // When Forecast publishes proof that 20 of the minimum was paid before, the active sheet asks for the 40 left at opening.
  // If the whole current payment itself covers the minimum and no early attribution is published, its original 60 remains.
  // Either payment clears the 55 earlier purchases.
  for (const pay of [55, 60]) {
    const met = rowsOf((await Carry.read(base, Carry.NEXT_LATE, [...history, ...Carry.paid(pay, Carry.NEXT_LATE)], { secondMinimum: 60 })).sheet);
    assert.deepEqual(met, pay === 55
      ? [['Minimum', '$40'], ['Paid back', '$55'], ['Earlier purchases to repay', '$55'], ['Still owing', '$0']]
      : [['Minimum', '$60'], ['Paid back', '$60'], ['Still owing', '$0']]);
  }

  // New spending as well: 55 + 5 = 60 of purchases, an 80 minimum after the 20 paid before, and 80 paid today. Nothing is still owed.
  const spending = rowsOf((await Carry.read(base, Carry.NEXT_LATE, [...history, ['card', 5, Carry.NEXT, 'purchase'], ...Carry.paid(80, Carry.NEXT_LATE)],
    { secondMinimum: 100 })).sheet);
  assert.deepEqual([spending[0], spending.at(-1)], [['Spent', '$5'], ['Still owing', '$0']], JSON.stringify(spending));

  // A payment Forecast cannot pair leaves the rest of the earlier purchases unknown: a dash, never $0.
  const unpaired = rowsOf((await Carry.read(base, Carry.NEXT_LATE, [...history, Carry.paid(20, Carry.NEXT_LATE)[0]])).sheet);
  assert.equal(new Map(unpaired).get('Still owing'), '—', JSON.stringify(unpaired));

  const settled = rowsOf((await Carry.read(base, Carry.NEXT, [Carry.purchase, ...Carry.paid(100)])).sheet);
  assert.deepEqual(settled, [['Spent', '$0'], ['Paid back', '$0'], ['Still owing', '$0']], 'repaid in full: the short layout alone');

  const over = new Map(await limitSheet(1020)), under = new Map(await limitSheet(980));
  assert.deepEqual([over.get('Over the limit by'), over.get('Still owing')], ['$20', '—'], 'unread payments: never $0');
  const observed = rowsOf((await Carry.read(base, Carry.NEXT, [], { cardBalance: 1020, limit: 1000 })).sheet);
  assert.deepEqual(observed, [['Spent', '$0'], ['Paid back', '$0'], ['Over the limit by', '$20'], ['Still owing', '$20']]);
  assert.equal(under.has('Over the limit by'), false, 'a card under its limit has no such row');
  console.log('card sheet owes everything: ok');
})().catch(error => { console.error(error); process.exitCode = 1; });
