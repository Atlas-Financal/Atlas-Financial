'use strict';
/* A card minimum met by a payment of an earlier pay period, while the minimum before it fell due in that payment's own period. The card rule
 * (public/forecast-card-rule.js) holds nothing for it, so Surplus is right; the card's line, its Credit row, its sheet and its bill row say
 * the same. By hand, 160 due Oct 2 and 160 due Nov 2, statement closing on the 5th, income 1000, Budget 150, read on Oct 30:
 *   Oct 1 pays 160: the minimum of Oct 2 is met. What Oct 15 pays goes to the minimum of Nov 2.
 *   still to pay   160 - what was paid for it, never below 0
 *   Surplus        850 - still to pay (what left in an earlier period came off there)
 * All figures invented, see ledger-simulator/card-ended-purchase-carry.js. `node test/test-card-line-follows-rule-early-minimum.js`
 */
const assert = require('node:assert/strict');
const { loadWorld, paid } = require('./ledger-simulator/card-ended-purchase-carry');
const Live = require('../scripts/live-plan');
const { loadStackPage } = require('./lib/budget-page-harness');
const DAY = '2026-10-30', NEXT = '2026-11-02';
const buy = (amount, date) => ['card', amount, date, 'purchase'];
const statement = date => ({ scheduledDate: date, dueDate: date, minimum: 160, currency: 'cad', confidence: 'confirmed' });

async function read(world, rows, nextKnown) {
  const { data } = Live.fromObservation(world(rows, { asOf: DAY, minimumDate: '2026-10-02', identity: { rules: [], billPaymentPayees: [] }, edit(input) {
    const first = input.data.plan.obligations[0];
    first.amount = 160;
    input.data.plan.obligations.push({ ...first, id: 'invented-next', date: NEXT, ...(nextKnown ? { statementOccurrences: [statement(NEXT)] } : { confidence: 'estimated' }) });
    first.statementOccurrences = [statement('2026-10-02')];
    input.data.debts.find(debt => debt.id === 'travelvisa').statementCloseDay = 5;
    for (const account of input.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at = account.balance_last_update = DAY + 'T17:00:00Z';
  } }));
  const page = await loadStackPage({ data });
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const line = view.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
  const bill = view.bills.find(row => row.id === 'invented-next');
  const owing = /<dt>Still owing<\/dt><dd[^>]*>([^<]*)</.exec(page.sandbox.StackSheet.html(page.context(), 'card:travelvisa'))?.[1];
  return { surplus: view.stackSummary.surplus.amount, minimumPaid: line.minimumPaid.amount, covered: line.minimumCovered.value,
    row: [line.creditRow.paid, line.creditRow.total], bill: [bill.status, bill.remaining], owing: Number((owing || '0').replace(/[^\d.]/g, '')) };
}

const first = paid(160, '2026-10-01');
const before = [...first, ...paid(100, '2026-10-05'), ...paid(100, '2026-10-05'), buy(140, '2026-10-05')];
const after = [buy(100, '2026-10-19'), ...paid(100, '2026-10-29')];
const CASES = [ // name, rows, is the statement of the next minimum recorded, paid toward it
  ['met on Oct 15, statement recorded', [...first, ...paid(170, '2026-10-15')], true, 160],
  ['met on Oct 15, next minimum still planned', [...first, ...paid(170, '2026-10-15')], false, 160],
  ['the whole play, next minimum still planned', [...before, ...paid(170, '2026-10-15'), ...after], false, 160],
  ['the whole play, statement recorded', [...before, ...paid(170, '2026-10-15'), ...after], true, 160],
  ['100 of it on Oct 15, statement recorded', [...first, ...paid(100, '2026-10-15')], true, 100],
  ['nothing toward it, statement recorded', first, true, 0],
  ['nothing toward it, next minimum still planned', first, false, 0],
];

(async () => {
  const world = loadWorld();
  let failures = 0;
  for (const [name, rows, known, sent] of CASES) {
    const left = 160 - sent;
    const expected = { surplus: 850 - left, minimumPaid: sent, covered: left === 0, row: [0, left], bill: [left ? 'still due' : 'PAID', left], owing: left };
    const actual = await read(world, rows, known);
    try { assert.deepEqual(actual, expected); console.log('PASS ' + name); }
    catch { failures++; console.log('FAIL ' + name + '\n  page ' + JSON.stringify(actual) + '\n  hand ' + JSON.stringify(expected)); }
  }
  console.log(failures ? `${failures} of ${CASES.length} cases FAILED` : `All ${CASES.length} cases passed`);
  process.exitCode = failures ? 1 : 0;
})();
