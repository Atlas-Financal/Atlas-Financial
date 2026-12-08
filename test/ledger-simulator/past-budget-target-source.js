'use strict';

// OD-076, #1704: a historical Budget sheet never prints today's rebuild as a saved target.
// The capture, store projection, and Stack render all use invented data.
const assert = require('node:assert/strict');
const History = require('../../scripts/private-period-history');
const Pg = require('../../scripts/private-period-history-postgres');
const { START, NEXT, input } = require('../fixtures/private-period-history-input');
const { loadStackPage } = require('../lib/budget-page-harness');
const KEY = 'budget:groceries';

async function read(data, periodHistory, key) {
  const page = await loadStackPage({ data: { ...data, periodHistory } });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectPeriod(key), key);
  const context = page.context();
  const view = context.recommendation.payPeriodViews.find(period => period.start === key);
  const row = page.blockHtml('cards').match(/<li[^>]*data-stack-sheet="budget:groceries"[^>]*>[\s\S]*?<\/li>/)?.[0];
  const sheet = page.sandbox.StackSheet.html(context, KEY);
  assert.ok(row && sheet, 'the Budget card row opens a category sheet');
  return { view, row, sheet };
}

async function provePastBudgetTargetSource() {
  const { data } = input({ day: '2030-02-20', periodStart: NEXT });
  data.plan.budget.categories.find(category => category.id === 'groceries').plannedPayday = 80;

  const unsaved = await read(data, [], START);
  assert.equal(unsaved.view.timelineRole, 'past');
  assert.equal(unsaved.view.capturedClose, undefined);
  assert.equal(unsaved.view.householdBudget.find(category => category.id === 'groceries').planned, 80, 'the rebuild contains the new target');
  assert.doesNotMatch(unsaved.row, / \/ \$/u, 'the past card does not print a target');
  assert.doesNotMatch(unsaved.sheet, / \/ \$|<dt>Left<\/dt>|<dt>Over<\/dt>/u, 'the unsaved past sheet withholds its target and target comparison');

  const { capturedAt, kind, periodStart, ...recordInput } = input({ day: '2030-02-16', kind: 'closing', periodStart: START });
  const record = Pg.project(History.captureClosing(recordInput, { now: () => new Date(capturedAt) }));
  const saved = await read(data, [record], START);
  assert.equal(saved.view.capturedClose?.source, 'period-history');
  assert.match(saved.sheet, /<span>\$12<\/span><i[^>]*> \/ \$40<\/i>/u, 'the archived spent and target appear in the sheet');
  assert.doesNotMatch(saved.sheet, /\$80\b/u, 'the recalculated target cannot replace the stored one');
  assert.match(saved.row, / \/ \$40<\/i>/u, 'the card shows the same captured category target');
  assert.doesNotMatch(saved.row, /\$80\b/u, 'the card cannot substitute today’s target');

  const current = await read(data, [record], NEXT);
  assert.match(current.row, / \/ \$80<\/i>/u, 'the current card still prints its current target');
  assert.match(current.sheet, / \/ \$80<\/i>/u, 'the current sheet still prints its current target');
}

module.exports = { provePastBudgetTargetSource };
