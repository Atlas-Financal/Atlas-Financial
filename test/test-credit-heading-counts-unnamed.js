'use strict';
/* A posted card payment no card is known for counts once in the paid side of both Credit headings (the Credit card and the Credit line of the income list),
 * and stands on no card's row (Amendment 3.1-3; manual p. 11). Heading paid = the rows' paid + the unnamed payments. Nothing else reads it.
 *
 * Invented world (test/fixtures/card-coverage-aggregate-world.js, every card answers its bank): 60 bought on Travel Visa, minimums 25 on it and 25 on MBNA.
 * By hand the total is the larger of 60 and 25, plus 25 = 85 in every case.
 *
 * `node test/test-credit-heading-counts-unnamed.js`
 */
const assert = require('node:assert/strict');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
const { whole } = require('./lib/whole-dollars');
const { withSimulatorCardEvidence } = require('./lib/invented-card-evidence');
const { lineText, taken } = require('./lib/credit-line');
const F = require('../public/forecast'), Live = require('../scripts/live-plan');

let ref = 120, checks = 0;
const sent = (amount, note = null, from = 'bills', extra = {}) => { const text = `AB${ref++} TFR-TO C/C`; return [from, amount, null, 'cash',
  { payee: text, original_name: text, category_name: 'Transfer', ...(note ? { notes: 'card payment: ' + note } : {}), ...extra }]; };
const receipt = amount => ['card', -amount, null, 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }];
const bought = ['card', 60, null, 'purchase'], VISA = 'Travel Visa';
const same = (got, want, label) => { assert.deepEqual(got, want, label); checks++; console.log('  PASS  ' + label + ': ' + JSON.stringify(want)); };
const figures = html => (stripMarkup(html || '').match(/\$[\d,]+(?:\.\d\d)?/g) || []).slice(0, 2).map(text => Number(text.replace(/[$,]/g, '')));

async function read(rows) {
  const input = world([bought, ...rows], { twoCards: true, savingsOpening: 1000, edit(w) {
    w.payload.accounts[0].balance += 1500; w.data.plan.startingCash.breakdown[0].value = 2000;
    w.data.plan.obligations.push({ ...w.data.plan.obligations[0], id: 'second', label: 'Second invented minimum', debtId: 'mbna' }); } });
  const { data } = Live.fromObservation(input); withSimulatorCardEvidence(data, F);
  const page = await loadStackPage({ data }), view = page.context().recommendation.payPeriodViews.find(period => period.role === 'active');
  const credit = view.stackSummary.credit;
  return { stack: figures(page.blockHtml('credit').match(/data-stack-credit-total[^>]*>([\s\S]*?)<\/span><\/span>/)?.[1]), line: figures(lineText(page.blockHtml('waterfall')))[0], off: taken(view), own: view.stackSummary.surplus.terms.credit,
    rows: Array.from(credit.lines).reduce((sum, row) => sum + Math.round((row.creditRow?.paid || 0) * 100), 0) / 100, taken: view.stackSummary.surplus.unassignedPayments ?? 0 };
}
(async () => {
  for (const [label, rows, onRows, unnamed] of [
    ['40 noted, nothing unnamed', [sent(40, VISA), receipt(40)], 40, 0],
    ['40 noted, 30 without a card', [sent(40, VISA), receipt(40), sent(30)], 40, 30],
    ['the 30 is noted later: it moves to the row, the heading stands', [sent(40, VISA), receipt(40), sent(30, VISA), receipt(30)], 70, 0],
    ['two of 30 on one day, neither noted: both count', [sent(30), sent(30)], 0, 60],
    ['30 from Weekly, not noted', [sent(30, null, 'weekly')], 0, 30],
    ['30 still pending counts nowhere', [sent(30, null, 'bills', { is_pending: true, status: 'pending' })], 0, 0],
    ['cents', [sent(40.25, VISA), receipt(40.25), sent(29.4)], 40.25, 29.4]]) {
    const got = await read(rows), paid = Math.round((onRows + unnamed) * 100) / 100;
    same(got.rows, onRows, label + ', on the rows');
    same(got.stack, [whole(paid), 85], label + ', Credit card heading');
    same(got.line, whole(got.off), label + ', the Credit line, in whole dollars');
    same(Math.round((got.off - got.own) * 100) / 100, unnamed, label + ', in the Credit line beside the cards\' own deduction');
    same(got.taken, unnamed, label + ', taken off Surplus once, the same figure');
  }
  console.log(`\nAll Credit heading checks passed (${checks}).`);
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
