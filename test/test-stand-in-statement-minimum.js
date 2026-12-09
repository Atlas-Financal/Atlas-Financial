'use strict';
// #2386 (owner, Dale, #821 7551983625; Dot's FINISH and addendum, #2307 7557101161, 7558097113). Invented Ledger world, hand-computed:
// pay periods 09-18..10-01 and 10-02..10-15. One card row, monthly on the 10th, planned at a fixed-interest 50. The issuer's
// statements are recorded for September (minimum 35) and, later, November (minimum 40); October's has not arrived.
// Expected: October's minimum, in the period that holds the 10th, is the previous statement's 35, tagged estimated: not the
// fixed 50, and not lost because a later statement (November) exists. The Credit dropdown reads the same 35. Control: with
// October's statement recorded, its own 55 (above the fixed 50) replaces the stand-in (confirmed).
// `node test/test-stand-in-statement-minimum.js`
const assert = require('node:assert/strict');
const Live = require('../scripts/live-plan');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { loadStackPage } = require('./lib/budget-page-harness');

const statement = (day, minimum) => ({ scheduledDate: day, dueDate: day, minimum, currency: 'cad', confidence: 'confirmed' });
const shape = statements => x => {
  const row = x.data.plan.obligations[0];
  Object.assign(row, { frequency: 'monthly', day: 10, date: undefined, amount: 50, confidence: 'estimated',
    fixedInterestMinimum: { balance: 3000, rate: 20, asOf: '2026-09-01' }, statementOccurrences: statements });
};

async function read(statements) {
  const input = world([], { asOf: '2026-10-06', minimumDate: '2026-09-10', edit: shape(statements) });
  const { data } = Live.fromObservation(input);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(row => row.role === 'active');
  const line = view.stackSummary.credit.lines.find(row => row.id === input.cardId);
  const html = page.sandbox.StackWaterfall.html(ctx, { creditOpen: true });
  const at = html.indexOf(`data-debt-id="${input.cardId}"`);
  const row = at < 0 ? '' : html.slice(at, html.indexOf('</li>', at)).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return { view, line, row };
}

async function main() {
  const standIn = await read([statement('2026-09-10', 35), statement('2026-11-10', 40)]);
  assert.equal(standIn.view.start, '2026-10-02');
  assert.equal(standIn.line.minimum.amount, 35, 'October reads the previous statement (35), not the fixed 50');
  assert.equal(standIn.line.minimum.trust, 'estimated');
  assert.match(standIn.row, /\$35$|\$35 *\/ *\$35/, 'the Credit dropdown prints the stand-in: ' + standIn.row);
  const own = await read([statement('2026-09-10', 35), statement('2026-10-10', 55), statement('2026-11-10', 40)]);
  assert.equal(own.line.minimum.amount, 55, 'a recorded October statement replaces the stand-in');
  assert.notEqual(own.line.minimum.trust, 'estimated', 'and is no longer tagged estimated');
  console.log('Stand-in minimum: the previous statement, estimated; the recorded statement replaces it.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
