'use strict';
/* The bar of the Credit card shows the ratio its heading prints (OD-052): paid back over what there is to pay back, summed over the rows.
 * It used to read the older pair of proved repayments, which is withheld as soon as one card has no proved figure, and stayed empty
 * under a heading like $24 / $60. Never beyond full, empty where a side is missing or nothing is to be paid back. The bar carries no mark
 * of its own: a full bar says no more than the heading. Drawing only; invented data only.
 *
 * `node test/test-credit-bar-follows-heading.js` */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Forecast = require('../public/forecast');
const { fixture } = require('./fixtures/card-posted-period-movement-data');
const { loadStackPage } = require('./lib/budget-page-harness');

const TODAY = '2026-08-20';
const base = { date: '2026-08-18', categoryLabel: 'Credit Card Payment', kindHint: 'payment', currency: 'cad', pending: false };
const sent = (amount, card) => ({ ...base, id: 'out-' + amount, atlasAccountId: 'chequing-a', accountRole: 'household-cash', amount,
  ...(card ? { notes: 'card payment: ' + card } : {}), displayedPayee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C' });
// A row on Cash Back that says neither purchase nor payment: what was bought and paid back there is not proved.
const unclear = { ...base, id: 'unclear', atlasAccountId: 'cashback', accountRole: 'revolving-credit', amount: 36, categoryLabel: 'Transfer',
  kindHint: 'transfer', displayedPayee: 'Invented row', original_name: 'Invented row' };

// One card with 60 due, the others nothing. `pair` stands in for the published sum of the rows.
async function read(rows, { due = 60, pair } = {}) {
  const { plan, debts, overlay, packet } = fixture();
  plan.cardPurchaseCoverage.opening.asOf = '2026-08-13';
  plan.obligations.find(o => o.debtId === 'travelvisa').amount = due;
  packet.syncEvidence.push({ id: 'chequing-a', role: 'household-cash', syncEvidence: 'proven', fields: { last_fetch: true } });
  Object.assign(packet, { observationAsOf: TODAY, coverageThrough: TODAY });
  packet.transactionWindow.endDate = TODAY;
  packet.transactions = rows.map(raw => {
    const { notes, original_name, ...row } = raw;
    return { ...row, ...Forecast.classifyCurrentPeriodTransaction.derivedFlags(raw, plan), coverageRef: 'invented-' + row.id, savingsPostingEvidence: 'posted' };
  });
  overlay.overlays = overlay.overlays.map(item => ({ ...item, evidenceDate: TODAY }));
  const page = await loadStackPage({ data: { meta: { asOf: TODAY }, accounts: [], revolvingExtra: [], plan, debts,
    liveOverlay: { ...overlay, operatingPlan: 'live', currentPeriodActuals: packet } } });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
  const { totals } = view.stackSummary.credit;
  if (pair) { totals.rowTotals = pair; page.selectPeriod(view.start); }
  const html = page.blockHtml('credit');
  return { totals, html, bar: Number(/class="stack-credit-bar"[^>]*><i style="width:([\d.]+)%"/.exec(html)[1]),
    head: /data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span><span class="stack-credit-go"/.exec(html)[1].replace(/<[^>]+>/g, '') };
}

test('one card partly paid, one without a proved figure: the bar is filled as the heading reads', async () => {
  const page = await read([sent(24, 'Travel Visa'), unclear]);
  assert.deepEqual([page.totals.currentRepaid.amount, page.totals.currentSpent.amount], [null, null], 'the older pair is withheld');
  assert.equal(page.head, '$24 / $60');
  assert.equal(page.bar, 40); // 24 of 60
});

test('a payment no card is known for is in the heading, and so in the bar', async () => {
  const page = await read([sent(24, 'Travel Visa'), sent(6)]);
  assert.equal(page.head, '$30 / $60');
  assert.equal(page.bar, 50);
});

test('more paid than there is to pay back: a full bar, never beyond, and no mark that all is paid', async () => {
  const page = await read([sent(90, 'Travel Visa')]);
  assert.equal(page.head, '$90 / $60');
  assert.equal(page.bar, 100);
  assert.doesNotMatch(page.html, /is-good|✓/);
});

test('nothing to pay back, or a side that is missing: an empty bar', async () => {
  const nothing = await read([], { due: 0 });
  assert.deepEqual([nothing.head, nothing.bar], ['$0 / $0', 0]);
  for (const [pair, head] of [[{ paid: null, total: 60 }, '— / $60'], [{ paid: 24, total: null }, '$24 / —']]) {
    const page = await read([sent(24, 'Travel Visa')], { pair });
    assert.deepEqual([page.head, page.bar], [head, 0]);
  }
});
