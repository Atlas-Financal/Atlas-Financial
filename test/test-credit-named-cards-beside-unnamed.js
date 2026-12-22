'use strict';
/* One card payment with no card named stays on no row and counts once in the Credit heading (Amendment 3.1-3). Every card whose own
 * payments are named still prints them, in a finished period as in the current one. Display only. Invented data only.
 * By hand: minimums 60 + 25 + 20 + 15 = 120; named payments 45 + 60 + 150 = 255.
 *
 * `node test/test-credit-named-cards-beside-unnamed.js`
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Forecast = require('../public/forecast');
const Period = require('../public/forecast-card-period');
const { fixture } = require('./fixtures/card-posted-period-movement-data');
const { loadStackPage } = require('./lib/budget-page-harness');

const TEXT = 'AB123 TFR-TO C/C', START = '2026-08-14', CURRENT = '2026-08-22', FINISHED = '2026-09-02';
let n = 0;
const sent = (amount, card, extra = {}) => ({ id: 'out-' + (++n), date: '2026-08-18', atlasAccountId: 'chequing-a', accountRole: 'household-cash',
  categoryLabel: 'Credit Card Payment', kindHint: 'payment', amount, currency: 'cad', pending: false,
  ...(card ? { notes: 'card payment: ' + card } : {}), displayedPayee: TEXT, original_name: TEXT, ...extra });
const named = () => [sent(45, 'Triangle Mastercard'), sent(60, 'MBNA'), sent(150, 'TD Cash Back Visa')];

async function read(asOf, rows, byCategory) {
  const { plan, debts, overlay, packet } = fixture();
  plan.cardPurchaseCoverage.opening.asOf = '2026-08-13';
  for (const [debtId, amount] of [['cashback', 25], ['mbna', 20], ['triangle', 15]]) {
    plan.obligations.push({ ...plan.obligations[0], id: debtId + '-minimum', debtId, amount });
  }
  packet.syncEvidence.push({ id: 'chequing-a', role: 'household-cash', syncEvidence: 'proven', fields: { last_fetch: true } });
  Object.assign(packet, { observationAsOf: asOf, coverageThrough: asOf });
  packet.transactionWindow.endDate = asOf;
  packet.transactions = rows.map(raw => {
    const { notes, original_name, ...row } = raw;
    return { ...row, ...Forecast.classifyCurrentPeriodTransaction.derivedFlags(raw, plan),
      coverageRef: 'invented-' + row.id, savingsPostingEvidence: 'posted' };
  });
  if (byCategory) { // the marks the observer publishes for a payment its minimum category names, on a minimum of 25
    packet.cardMinimumOwnership = 'available';
    plan.obligations.find(o => o.debtId === 'triangle').amount = 25;
  }
  overlay.overlays = overlay.overlays.map(item => ({ ...item, evidenceDate: asOf }));
  const page = await loadStackPage({ data: { meta: { asOf }, accounts: [], revolvingExtra: [], plan, debts,
    liveOverlay: { ...overlay, operatingPlan: 'live', currentPeriodActuals: packet } } });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectPeriod(START), START);
  const ctx = page.context(), view = ctx.recommendation.payPeriodViews.find(v => v.start === START);
  assert.equal(view.role, asOf === CURRENT ? 'active' : 'lookback');
  const credit = Period.creditDisplayView(view).stackSummary.credit;
  const lines = ['triangle', 'mbna', 'cashback', 'travelvisa'].map(id => credit.lines.find(l => l.id === id));
  const text = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const list = page.sandbox.StackWaterfall.html(ctx, { creditOpen: true });
  return { rows: lines.map(l => l.creditRow.paid + '/' + l.creditRow.total), heading: credit.totals.rowTotals.paid,
    head: text((/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span>/.exec(page.blockHtml('credit')) || [])[1]),
    list: text((list.match(/<li class="wf-line wf-credit[\s\S]*?<\/button>/) || [''])[0]),
    money: JSON.stringify([view.stackSummary.surplus, lines.map(l => [l.deduction, l.minimumCovered, l.stillToPayBack])]) };
}

const ROWS = ['45/15', '60/20', '150/25', '0/60'];
const CASES = [
  ['no payment without a card: as before', [], 255],
  ['one unnamed 30', [sent(30)], 285],
  ['one unnamed 60, the same as a named payment: counted once, on no card', [sent(60)], 315],
  ['two unnamed payments', [sent(30), sent(60)], 345],
  ['a note that names two cards', [sent(30, 'TD Cash Back Visa and MBNA')], 285],
  ['the bank names one card and the note another', [sent(30, 'Triangle Mastercard', { cardPaymentDestination: 'mbna' })], 285],
];
for (const [name, extra, heading] of CASES) {
  test(`${name}: named cards print their payments, current and finished`, async () => {
    for (const asOf of [CURRENT, FINISHED]) {
      const page = await read(asOf, named().concat(extra));
      assert.deepEqual(page.rows, ROWS, asOf);
      assert.equal(page.heading, heading, asOf);
      assert.equal(page.head, `$${heading} / $120`, asOf);
      assert.ok(page.list.includes(`$${heading} / $120`), asOf + ' ' + page.list);
    }
  });
}

test('a by-amount payment names its card: the unnamed one beside it does not take it off the row', async () => {
  const byAmount = () => sent(9, 'TD Cash Back Visa (by amount)');
  for (const [rows, cashback] of [[[byAmount()], '9/25'], [[sent(150, 'TD Cash Back Visa'), byAmount()], '25/25']]) {
    for (const extra of [[], [sent(30)]]) {
      for (const asOf of [CURRENT, FINISHED]) assert.equal((await read(asOf, rows.concat(extra))).rows[2], cashback, asOf);
    }
  }
});

test('a finished period prints what it printed while current: a returned payment with no card', async () => {
  const rows = named().concat(sent(-30));
  const current = await read(CURRENT, rows), finished = await read(FINISHED, rows);
  assert.deepEqual(finished.rows, current.rows);
  assert.equal(finished.heading, current.heading);
});

test('a payment named only by its minimum category: the unnamed one beside it does not take it off the row', async () => {
  const byCategory = () => sent(25, null, { minimumCategoryDebt: 'triangle', cardMinimumOwned: true });
  for (const asOf of [CURRENT, FINISHED]) {
    for (const [extra, heading] of [[[], 25], [[sent(40)], 65]]) {
      const page = await read(asOf, [byCategory(), ...extra], true);
      assert.equal(page.rows[0], '25/25', asOf);
      assert.equal(page.head, `$${heading} / $130`, asOf);
      assert.ok(page.list.includes(`$${heading} / $130`), asOf + ' ' + page.list);
    }
  }
});
