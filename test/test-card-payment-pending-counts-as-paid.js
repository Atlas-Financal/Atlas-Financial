'use strict';
/* A card payment whose ledger note names the card shows on that card's row from the day the bank shows it, pending too (OD-056, OD-089).
 * The sheet takes it off what is still owing too. Display only: for the money the minimum stays unpaid until the payment posts (OD-088),
 * a linked pending and posted pair counts once (Amendment 3.3),
 * and a payment that vanishes again leaves nothing behind.
 * Invented household: income 1,000, groceries 150, Bills 500, card minimum 25. By hand:
 *   nothing bought: Surplus 1,000 - 150 - 25 = 825. 80 of groceries on the card (inside the 150, more than the 25): 1,000 - 150 = 850.
 *   105 sent against 80: only the row is asked here; what the 25 above the purchases does to Surplus is another question.
 * `node test/test-card-payment-pending-counts-as-paid.js` */
const assert = require('node:assert/strict');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
const { buildPacket } = require('../scripts/assistant-packet');
const Live = require('../scripts/live-plan');

const noted = { notes: 'card payment: Travel Visa' }, pending = { is_pending: true, status: 'pending' };
const paid = (amount, extra) => ['bills', amount, null, 'cash', extra], bought = ['card', 80, null, 'purchase', {}];
const arrived = amount => ['card', -amount, null, 'credit', pending];
const twin = [paid(25, { ...noted, ...pending, plaid_metadata: { transaction_id: 'p1' } }),
  paid(25, { ...noted, plaid_metadata: { transaction_id: 'p2', pending_transaction_id: 'p1' } })];
// [name, rows, paid, total, the sheet's paid and still owing, Surplus, the heading's paid where it is not the row's]
const cases = [
  ['20 pending, nothing bought', [paid(20, { ...noted, ...pending })], 20, 25, 20, 5, 825],
  ['25 pending, nothing bought', [paid(25, { ...noted, ...pending })], 25, 25, 25, 0, 825],
  ['10 posted and 15 pending, nothing bought', [paid(10, noted), paid(15, { ...noted, ...pending })], 25, 25, 25, 0, 825],
  ['25 pending, 80 bought', [bought, paid(25, { ...noted, ...pending })], 25, 80, 25, 55, 850],
  ['25 pending with its pending receipt, 80 bought', [bought, paid(25, { ...noted, ...pending }), arrived(25)], 25, 80, 25, 55, 850],
  ['60 pending, 80 bought', [bought, paid(60, { ...noted, ...pending })], 60, 80, 60, 20, 850],
  ['105 pending, 80 bought', [bought, paid(105, { ...noted, ...pending })], 105, 80, 105, 0],
  ['25 posted and 55 pending, 80 bought', [bought, paid(25, noted), paid(55, { ...noted, ...pending })], 80, 80, 80, 0, 850],
  ['25 pending and its posted twin, 80 bought', [bought, ...twin], 25, 80, 25, 55, 850],
  ['25 posted, 80 bought', [bought, paid(25, noted)], 25, 80, 25, 55, 850],
  ['the pending payment is gone again', [bought], 0, 80, 0, 80, 850],
  // Nothing names the card: the row claims no payment. The heading counts it and it comes off Surplus in full, once (Amendment 3.3, from the first pending day by the #2528 ruling; #2518): 1,000 - 150 - 105 = 745.
  ['no note, bank text only', [bought, paid(105, pending)], 0, 80, 0, 80, 745, 105],
  ['no note, with a pending receipt of the same amount', [bought, paid(105, pending), arrived(105)], 0, 80, null, null, 745, 105],
];
const find = (node, depth = 0) => {
  if (!node || typeof node !== 'object' || depth > 6) return null;
  if (Array.isArray(node.lines) && /credit\.lines/.test(node.source || '')) return node.lines;
  for (const key of Object.keys(node)) { const hit = find(node[key], depth + 1); if (hit) return hit; }
  return null;
};
const money = text => (text.includes('$') ? Number(text.replace(/[$,]/g, '')) : null);

(async () => {
  for (const [name, rows, sent, total, sheetPaid, owing, surplus, headed = sent] of cases) {
    const input = world(rows, { edit(w) {
      // The bank's card balance already has what is posted, never what is pending.
      w.payload.accounts[3].balance = 400 + rows.filter(row => row[0] === 'card' && !row[4].is_pending).reduce((sum, row) => sum + row[1], 0);
      w.data.meta.asOf = w.data.plan.opening.asOf = w.asOf;
      for (const account of w.payload.accounts) account.last_fetch = w.asOf + 'T17:00:00Z';
    } });
    const { data } = Live.fromObservation(input), page = await loadStackPage({ data }), ctx = page.context();
    const view = ctx.recommendation.payPeriodViews.find(row => row.role === 'active'), credit = view.stackSummary.credit;
    const line = credit.lines.find(row => row.id === 'travelvisa');
    assert.deepEqual([line.creditRow.paid, line.creditRow.total], [sent, total], name + ': the row');
    assert.deepEqual([credit.totals.rowTotals.paid, credit.totals.rowTotals.total], [headed, total], name + ': the heading');
    assert.ok(stripMarkup(page.blockHtml('credit')).replace(/\s+/g, ' ').includes(`$${sent} / $${total}`), name + ': printed');
    const sheet = page.sandbox.StackSheet.html(ctx, 'card:travelvisa');
    const cell = label => {
      const after = sheet.split(`<dt>${label}</dt>`)[1];
      return after === undefined ? 'missing' : money(stripMarkup(after.split('</dd>')[0]));
    };
    assert.deepEqual([cell('Paid back'), cell('Still owing')], [sheetPaid, owing], name + ': the sheet');
    const packet = find(buildPacket({ data, periods: null, questionsMarkdown: '', env: {}, now: input.payload.fetchedAt }));
    assert.equal(packet.find(row => row.id === 'travelvisa').paidBack, sent, name + ': the assistant packet');
    // The money does not move, and no pending payment makes a minimum paid.
    if (surplus !== undefined) assert.equal(view.stackSummary.surplus.amount, surplus, name + ': Surplus');
    if (!name.includes('posted')) assert.equal(line.minimumCovered.value, false, name + ': the minimum is not paid yet');
  }
  console.log(`PASS a pending card payment with a note counts on the paid side (${cases.length} cases)`);
})().catch(error => { console.error(error); process.exit(1); });
