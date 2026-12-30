'use strict';
// A card's row prints its paid / total pair, cents included (amendment 3.8: the row shows what was paid). The head and the dropdown of
// the top card print the same pair in whole dollars (Dale, 2026-12-29).
// It rounded beside a purchase the ledger could not place: 116.60 paid read $117. A whole amount keeps no cents, and a side nobody knows is a dash, never $0.00.
// By hand, one invented card with a minimum of 25:
//   116.60 paid, one 37 filed as a Transfer, so what was bought is not known and the minimum is the total:  $116.60 / $25
//   45.30 paid, 80 bought:                 $45.30 / $80
//   116.60 paid, 80 + 12.35 bought:        $116.60 / $92.35
//   25 paid, 80 bought:                    $25 / $80
//   nothing paid, 80 bought:               $0 / $80
//   both sides unknown:                    — / —      paid unknown, total 25:  — / $25      nothing at all: $0 / $0
const assert = require('node:assert/strict');
const test = require('node:test');
const Live = require('../scripts/live-plan');
const Forecast = require('../public/forecast');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { loadStackPage } = require('./lib/budget-page-harness');
const { whole } = require('./lib/whole-dollars');

const CARD = 'travelvisa';
const plain = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
async function read({ paid = 0, bought = [80], unclear = 0, row } = {}) {
  const x = world([...bought.map(amount => ['card', amount, null, 'purchase']),
    ...(unclear ? [['card', unclear, null, 'purchase', { payee: 'Invented merchant', category_name: 'Transfer' }]] : []),
    ...(paid ? [['bills', paid, null, 'cash', { notes: 'card payment: Travel Visa' }]] : [])],
  { edit(w) { for (const account of w.payload.accounts) account.last_fetch = w.asOf + 'T17:00:00Z'; } });
  // A row nobody knows is handed over as Forecast would publish it, so the page draws it itself.
  const recommend = (...args) => {
    const result = Forecast.recommend(...args);
    for (const view of result.payPeriodViews) for (const line of view.stackSummary?.credit?.lines || []) {
      if (line.id === CARD && line.creditRow) line.creditRow = { ...line.creditRow, ...row };
    }
    return result;
  };
  const page = await loadStackPage({ data: Live.fromObservation(x).data, ...(row ? { Forecast: { ...Forecast, recommend } } : {}) });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const tile = page.blockHtml('credit').match(/<li><button[^>]*data-stack-sheet="card:travelvisa"[\s\S]*?<\/li>/)[0];
  const drop = page.sandbox.StackWaterfall.html(ctx, { creditOpen: true }).match(/<li[^>]*data-debt-id="travelvisa"[\s\S]*?<\/li>/)[0];
  const pair = html => plain(html).match(/((?:\$[\d,.]+|—) ?\/ ?(?:\$[\d,.]+|—))$/)?.[1].replace(/ ?\/ ?/, ' / ');
  return { tile: pair(tile), drop: pair(drop), name: tile.match(/aria-label="Paid back ([^"]*)"/)?.[1] };
}

(async () => {
  for (const [name, world, shown] of [
    ['a payment with cents beside an unclear purchase', { paid: 116.60, bought: [], unclear: 37 }, '$116.60 / $25'],
    ['a payment with cents', { paid: 45.30 }, '$45.30 / $80'],
    ['a payment and purchases with cents', { paid: 116.60, bought: [80, 12.35] }, '$116.60 / $92.35'],
    ['a whole payment keeps no cents', { paid: 25 }, '$25 / $80'],
    ['nothing paid', {}, '$0 / $80'],
  ]) await test(name, async () => {
    const page = await read(world);
    const inDollars = shown.split(' / ').map(side => '$' + whole(Number(side.slice(1)))).join(' / ');
    assert.deepEqual([page.tile, page.drop], [shown, inDollars], 'the row to the cent, the dropdown in whole dollars');
    assert.equal(page.name, shown.split(' / ')[0], 'a screen reader hears the same amount');
  });
  for (const [name, row, shown] of [
    ['both sides unknown', { paid: null, total: null }, '— / —'],
    ['the paid side unknown', { paid: null, total: 25 }, '— / $25'],
    ['nothing paid and nothing due', { paid: 0, total: 0 }, '$0 / $0'],
  ]) await test(name + ' prints no cents nobody knows', async () => {
    const page = await read({ row });
    assert.deepEqual([page.tile, page.drop], [shown, shown]);
  });
})();
