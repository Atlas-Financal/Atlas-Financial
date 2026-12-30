'use strict';
// One purchase the ledger cannot place used to hide every other purchase on its card: 80 of groceries beside an unclear 37 read $25 / $25.
// The known purchases stay in Spent and in the row's total; the unclear one stays out of both, and the sheet's
// list keeps its dash, so it never looks complete.
// By hand, one invented card with a minimum of 25, 80 of groceries and an unclear 37. Total = the larger of the known purchases and the
// minimum (amendment 3.8). Paid = every payment sent, never cut to the purchases. What is still owed can include the 37: unknown.
// Surplus does not move: 1000 of income - 150 budgeted (the 80 is inside) - the unclear 37 = 813, low and never high.
const assert = require('node:assert/strict');
const { pairInDollars } = require('./lib/whole-dollars');
const { test } = require('node:test');
const Live = require('../scripts/live-plan');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { loadStackPage } = require('./lib/budget-page-harness');

const CARD = 'travelvisa';
const plain = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const pairOf = html => plain(html).match(/((?:\$[\d,.]+|—) ?\/ ?(?:\$[\d,.]+|—))$/)?.[1].replace(/ ?\/ ?/, ' / ');
async function read({ paid = 25, bought = [80], category = 'Transfer', extra = {}, hint } = {}) {
  const x = world([...bought.map(amount => ['card', amount, null, 'purchase']),
    ['card', 37, null, 'purchase', { payee: 'Invented merchant', category_name: category, ...extra }],
    ['bills', paid, null, 'cash', { notes: 'card payment: Travel Visa' }]],
  { edit(w) { for (const account of w.payload.accounts) account.last_fetch = w.asOf + 'T17:00:00Z'; } });
  const { data } = Live.fromObservation(x);
  if (hint) data.liveOverlay.currentPeriodActuals.transactions.find(tx => tx.displayedPayee === 'Invented merchant').kindHint = hint;
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context(), { stackSummary } = ctx.recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
  const credit = page.blockHtml('credit'), sheet = page.sandbox.StackSheet.html(ctx, 'card:' + CARD);
  return { line: stackSummary.credit.lines.find(l => l.id === CARD), surplus: stackSummary.surplus.amount,
    pairs: [pairOf(credit.match(/<li><button[^>]*data-stack-sheet="card:travelvisa"[\s\S]*?<\/li>/)[0]),
      pairOf(/data-stack-credit-total[^>]*>([\s\S]*?)<span class="stack-credit-go"/.exec(credit)[1]),
      pairOf(page.sandbox.StackWaterfall.html(ctx, { creditOpen: true }).match(/<li[^>]*data-debt-id="travelvisa"[\s\S]*?<\/li>/)[0])],
    list: plain(sheet), sheet: Object.fromEntries([...sheet.matchAll(/<dt>([^<]*)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)].map(m => [m[1], plain(m[2])])) };
}
const all = pair => [pair, pairInDollars(pair), pairInDollars(pair)]; // the row to the cent, the heading and the dropdown in whole dollars

(async () => {
  for (const [name, world, pair, spent] of [
    ['an unclear purchase filed as a transfer', {}, '$25 / $80', '$80'],
    ['one the ledger calls a refund', { category: null, hint: 'refund' }, '$25 / $80', '$80'],
    ['one the ledger calls income', { category: null, extra: { is_income: true } }, '$25 / $80', '$80'],
    ['two known purchases', { bought: [80, 12.35] }, '$25 / $92.35', '$92.35'],
    ['more paid than is known to be bought', { paid: 116.60 }, '$116.60 / $80', '$80'],
    ['known purchases below the minimum', { bought: [10] }, '$25 / $25', '$10'],
    ['nothing known to be bought', { bought: [] }, '$25 / $25', '—'],
  ]) await test(name, async () => {
    const page = await read(world);
    assert.deepEqual(page.pairs, all(pair), 'the row, the heading and the dropdown');
    assert.equal(page.sheet.Spent, spent, 'the sheet: Spent');
    assert.equal(page.sheet['Still owing'], '—', 'the unclear 37 may still be owed');
    assert.match(page.list, /Payment sent \+\$[\d.]+ —$/, 'the list says its purchases are not all known');
  });
  await test('no figure behind the row moves', async () => {
    const { line, surplus } = await read();
    assert.deepEqual([line.spent.amount, line.spent.trust, line.target.amount, line.target.newCharges, line.stillToPayBack.amount], [null, 'unavailable', 25, null, null]);
    assert.equal(line.displaySpent.trust, 'estimated');
    assert.deepEqual([...line.displaySpent.reasons], ['card-movement-unconfirmed'], 'the shown sum says one movement is left out');
    assert.equal(surplus, 813);
    assert.equal('knownSpent' in line, false, 'the internal reading is not published');
  });
})();
