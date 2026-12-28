'use strict';
// #2554: a card payment that names its card wins the card's receipt over a payment of the same amount that names none.
// Everything invented. Pay 880, Budget 200, groceries of 90, a card minimum of 60. Money leaving the accounts:
//   running: 880 - 200 - 60 (named) - 60 (nameless) = 560. Finished, which takes what was spent: 880 - 90 - 60 - 60 = 670.

const assert = require('node:assert/strict');
const { pageOf, observation, figures } = require('./test-card-older-debt');

const START = '2026-12-18', END = '2026-12-31';
const A = 'mbna', TRAVEL = 'travelvisa', BILLS = 'chequing-a', WEEKLY = 'chequing-b';
const row = (date, account, amount, extra) => ({ date, account, amount, category: 'Transfer', ...extra });
const receipt = (date, card) => row(date, card, -60, { payee: 'PAYMENT - THANK YOU' });
const bare = date => row(date, BILLS, 60, { payee: 'AB777 TFR-TO C/C' });
const named = (date, card, from = BILLS) => [row(date, from, 60, { payee: 'AB123 TFR-TO C/C',
  notes: `card payment: ${card === TRAVEL ? 'Travel Visa' : 'MBNA'}` }), receipt(date, card)];
const day = '2026-12-22';
const base = { income: 880, budget: 200, minimum: 60, minimumCard: TRAVEL, minimumDate: '2026-12-30' };

async function card(rows, options, id) {
  const page = await pageOf(observation(END, rows, options));
  const view = page.context().recommendation.payPeriodViews.find(period => period.start === START);
  const line = view.stackSummary.credit.lines.find(entry => entry.id === id);
  return [line.creditRow.paid, line.creditRow.total, line.minimumCovered.value];
}

(async () => {
  // [name, rows, Surplus running, finished, the card's row]
  const worlds = [
    ['the same day', [...named(day, TRAVEL), bare(day)], 560, 670, [60, 60, true]],
    ['the nameless one first', [bare('2026-12-21'), ...named(day, TRAVEL)], 560, 670, [60, 60, true]],
    ['the named one paid from Weekly', [...named(day, TRAVEL, WEEKLY), bare(day)], 560, 670, [60, 60, true]],
    ['the receipt two days later', [named(day, TRAVEL)[0], receipt('2026-12-24', TRAVEL), bare(day)], 560, 670, [60, 60, true]],
    // Two cards, each named once: 880 - 200 - 60 x 3 = 500.
    ['two cards of one amount', [...named(day, TRAVEL), ...named(day, A), bare(day)], 500, 610, [60, 60, true]],
    // Two named to one card, both received: 120 paid against a minimum of 60.
    ['two named to one card', [...named(day, TRAVEL), ...named(day, TRAVEL), bare(day)], 500, 610, [120, 60, true]],
    // One receipt, two named to one card, one nameless: 60 shown, all three payments off.
    ['one receipt for two named', [...named(day, TRAVEL), named(day, TRAVEL)[0], bare(day)], 500, 610, [120, 60, true]],
  ];
  for (const [name, rows, running, finished, shown] of worlds) {
    const { actual, records } = await figures(rows, base);
    assert.deepEqual(actual, [running, finished, finished, finished], `${name}: running, finished, save by refresh, save by timer`);
    assert.deepEqual(await card(rows, base, TRAVEL), shown, `${name}: the card's row`);
    assert.ok(records.every(saved => saved.some(record => record.content.period.start === START)), `${name}: saved`);
  }
  // Where the claim steps back, the page and the saves read as they did without it: no finished figure, nothing saved.
  const stepsBack = [
    ['the amount came back to Bills', [...named(day, TRAVEL), bare(day), row('2026-12-24', BILLS, -60, { payee: 'AB777 TFR-TO C/C' })]],
    ['the named one in the next pay period, after the receipt', [bare('2026-12-31'), receipt('2026-12-31', TRAVEL), named('2027-01-01', TRAVEL)[0]]],
    ['the named one in the next pay period, the same day as the receipt',
      [bare('2026-12-31'), receipt('2027-01-01', TRAVEL), named('2027-01-01', TRAVEL)[0]]],
  ];
  for (const [name, rows] of stepsBack) {
    const { actual } = await figures(rows, base);
    assert.equal(actual[1], null, `${name}: no finished figure`);
    assert.ok(actual.slice(2).every(saved => typeof saved === 'string'), `${name}: nothing saved`);
  }
  console.log(`card named payment receipt: ${worlds.length + stepsBack.length} worlds`);
})().catch(error => { console.error(error); process.exitCode = 1; });
