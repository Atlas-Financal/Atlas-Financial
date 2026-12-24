'use strict';
/* The card's row shows what was sent to the card, also when its receipt posts under words that name no payment.
 * A payment with no note leaves Bills. Its receipt posts on the card, filed as a card payment. Such a receipt has no proved purpose on the card,
 * so the row falls back to a figure for display. That figure says how much of the payment went to purchases: 0 when the minimum took all of
 * it. "Paid back" is the money sent to the card (OD-043), so where Forecast publishes it without a doubt, the row prints that.
 * Invented household. By hand, the card: 2.11 bought, a minimum of 20, 20 sent.
 *   Receipt posted: Paid back 20, the row 20 of 20 (the minimum is the larger), the sheet 2.11 bought, 20 paid back, 0 owing.
 *   Credit over all cards: 20 + 11.03 + 80.90 = 111.93 to pay, and 20 paid.
 *   Receipt still pending: 0 or 20, nothing proves which. The row says 0, the sheet a dash, and the 20 stands on its own line.
 * `node test/test-paid-back-when-receipt-posts.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const { world } = require('./ledger-simulator/household');
const { observation, publish } = require('./ledger-simulator/replay');
const { loadStackPage } = require('./lib/budget-page-harness');
const { buildPacket } = require('../scripts/assistant-packet');

const IDS = { card: 'travelvisa', second: 'cashback', manual: 'mbna' };
const text = html => String(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
async function read({ key = 'card', bought = 0, paid = 20, notes, category = 'Credit Card Payment', payee = 'PAYMENT THANK YOU', pending = false, sent = true }) {
  const at = { when: 3, sync: 3 };
  const rows = [...(bought ? [{ id: 773010, key, cents: bought * 100, label: 'Groceries', payee: 'Invented market', ...at }] : []),
    ...(sent ? [{ id: 773001, key: 'bills', cents: paid * 100, label: 'Payment, Transfer', payee: 'ZZ123 TFR-TO C/C', notes, ...at }] : []),
    { id: 773002, key, cents: -paid * 100, label: category, payee, pending, ...at }];
  const events = [{ start: 3, rows, entries: rows.filter(row => !row.pending).map(({ id, key, cents, when }) => ({ id, key, cents, day: when })) }];
  const input = world(73, 3, events);
  input.data.plan.obligations.find(row => row.id === 'sim-card-minimum').amount = 20;
  const { raw } = publish(await observation(73, 3, events, undefined, input));
  const page = await loadStackPage({ data: raw.data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context(), view = ctx.recommendation.payPeriodViews.find(row => row.start === page.selectedKey()), id = IDS[key];
  const line = view.stackSummary.credit.lines.find(row => row.id === id);
  const packet = buildPacket({ data: raw.data, periods: null, env: {}, questionsMarkdown: '' }).current.creditRepayments.lines.find(row => row.id === id);
  const credit = text(page.blockHtml('credit'));
  return { published: line.paidBack.amount, spent: line.spent.amount, row: [line.creditRow.paid, line.creditRow.total], head: view.stackSummary.credit.totals.rowTotals.paid, heading: credit.slice(0, 70), packet: packet.paidBack,
    sheet: (text(page.sandbox.StackSheet.html(ctx, 'card:' + id)).match(/Spent (\S+) Paid back (\S+) Still owing (\S+)/) || []).slice(1), surplus: view.stackSummary.surplus.amount };
}
const NOTE = 'card payment: Travel Visa', FILED = 'Payment, Transfer';

// Surplus: 1,646.43 with 2.11 bought, of the minimum of 20 still 17.89 held. 100 more bought stands in the Budget, inside its plan, and covers
// the whole minimum: 1,646.43 + 17.89 = 1,664.32. On the second card, 2.12 bought and a minimum of 11.03: 1,646.43 + 8.91 = 1,655.34.
for (const [name, world, hand] of [
  ['20 sent, all of it for the minimum', {}, { published: 20, row: [20, 20], head: 20, packet: 20, sheet: ['$2.11', '$20.00', '$0.00'], surplus: 1646.43 }],
  ['the same with a note', { notes: NOTE }, { published: 20, row: [20, 20], head: 20, packet: 20, sheet: ['$2.11', '$20.00', '$0.00'], surplus: 1646.43 }],
  ['the same filed as a transfer', { category: FILED }, { published: 20, row: [20, 20], head: 20, packet: 20, sheet: ['$2.11', '$20.00', '$0.00'], surplus: 1646.43 }],
  // 102.11 - 100 = 2.11, not 102.11 - 80.
  ['100 bought and 100 sent', { bought: 100, paid: 100 }, { published: 100, row: [100, 102.11], head: 100, packet: 100, sheet: ['$102.11', '$100.00', '$2.11'], surplus: 1664.32 }],
  ['100 bought and 100 sent on the second card', { key: 'second', bought: 100, paid: 100 }, { published: 100, row: [100, 102.12], head: 100, packet: 100, sheet: ['$102.12', '$100.00', '$2.12'], surplus: 1655.34 }],
]) test('receipt posted: ' + name, async () => {
  const { heading, spent, ...seen } = await read(world);
  assert.deepEqual(seen, hand);
  assert.equal(spent, null, 'the published Spent stays withheld');
  assert.ok(heading.startsWith('Credit paid back / spent this pay period $' + hand.head + ' /'), heading);
});

test('a third card: 100 bought, 100 sent, nothing owing', async () => {
  const seen = await read({ key: 'manual', bought: 100, paid: 100, category: FILED });
  assert.deepEqual([seen.published, seen.row, seen.head, seen.packet, seen.sheet], [100, [100, 100], 100, 100, ['$100', '$100', '$0']]);
});

test('receipt still pending: nothing proves which card, so the card keeps its 0 and the 20 stands on its own line', async () => {
  const seen = await read({ pending: true });
  // 1,646.43 - 20 = 1,626.43 until it is confirmed (Amendment 3.2).
  assert.deepEqual([seen.published, seen.row, seen.head, seen.packet, seen.sheet, seen.surplus], [null, [0, 20], 20, 0, ['$2.11', '\u2014', '\u2014'], 1626.43]);
});

test('a receipt with no payment leaving Bills proves nothing sent', async () => {
  const seen = await read({ sent: false });
  assert.equal(seen.published, null);
  assert.deepEqual([seen.row, seen.head, seen.packet], [[0, 20], 0, 0]);
});
