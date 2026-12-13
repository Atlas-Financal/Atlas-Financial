'use strict';
// Invented provider -> Forecast -> Stack proof for #2033. Forecast keeps a carried minimum's original scheduled date; since
// 2026-12-02 (owner, Dale: the Credit dropdown shows a card's name and paid / total only) the dropdown prints no date at all.
const assert = require('node:assert/strict');
const Live = require('../scripts/live-plan');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { loadStackPage } = require('./lib/budget-page-harness');

async function render(asOf, paid, { ordinary = false, both = false, planned = false } = {}) {
  const opts = { asOf, minimumDate: ordinary ? '2026-10-07' : '2026-09-25' };
  // Only a shortfall against a statement minimum carries (Dale, #821 7551918654; #2379), so the carried minimum is the
  // card's recorded statement minimum (25, due and scheduled 2026-09-25).
  opts.edit = input => {
    const first = input.data.plan.obligations[0];
    if (!ordinary && !planned) first.statementOccurrences = [{ scheduledDate: '2026-09-25', dueDate: '2026-09-25', minimum: 25,
      currency: 'cad', confidence: 'confirmed' }];
    if (both) input.data.plan.obligations.push({ ...first, id: 'invented-later-minimum', date: '2026-10-07', statementOccurrences: undefined });
  };
  const seed = world([], opts);
  const id = seed.cardId;
  const note = 'card payment: ' + id.replace(/visa$/i, ' visa');
  const rows = paid == null ? [] : [
    ['bills', paid, '2026-09-26', 'cash', { notes: note }],
    ['card', -paid, '2026-09-26', 'credit'],
  ];
  const input = world(rows, opts);
  const observed = Live.fromObservation(input);
  const page = await loadStackPage({ data: observed.data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(row => row.start === page.selectedKey());
  const billRows = view.bills.filter(row => row.stackBillPart === 'cardMinimum' && row.stackBillDebtId === id);
  const html = page.sandbox.StackWaterfall.html(ctx, { creditOpen: true });
  const begin = html.indexOf(`data-debt-id="${id}"`);
  assert.equal(begin >= 0, billRows.length > 0, 'only an open minimum puts this inactive card in the dropdown');
  const row = begin < 0 ? '' : html.slice(begin, html.indexOf('</li>', begin));
  const date = row.replace(/<[^>]*>/g, ' ').match(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2}\b/)?.[0] || null;
  return { page, ctx, view, billRows, date, id };
}

async function carriedControl(day) {
  const result = await render(day, 20);
  const carried = result.billRows.filter(row => row.carriedRemainder);
  assert.equal(carried.length, 1, 'one partly paid minimum is carried');
  assert.equal(carried[0].remaining, 5);
  assert.equal(carried[0].date, day, 'the cash-walk event stays on the observation day');
  assert.equal(carried[0].carriedRemainder.scheduledDate, '2026-09-25');
  assert.equal(result.date, null, 'the dropdown prints no due date, carried or not');
  assert.equal(result.view.stackSummary.bills.cardMinimums.find(row => row.debtId === result.id).amount, 5);
  return result;
}

async function main() {
  await carriedControl('2026-10-05');
  const later = await carriedControl('2026-10-06');
  const ordinary = await render('2026-10-05', null, { ordinary: true });
  assert.equal(ordinary.billRows.length, 1);
  assert.equal(ordinary.date, null, 'an ordinary minimum prints no due date either');
  const both = await render('2026-10-05', 20, { both: true });
  assert.equal(both.billRows.length, 2, 'carry and ordinary minimum both remain');
  assert.equal(both.date, null, 'two occurrences print no date');
  // The same partial payment against a planned (not statement) minimum carries nothing (#2379).
  const planned = await render('2026-10-05', 20, { planned: true });
  assert.equal(planned.billRows.filter(row => row.carriedRemainder).length, 0, 'a shortfall against a planned amount is not carried');
  const paid = await render('2026-10-05', 25);
  assert.equal(paid.billRows.filter(row => row.carriedRemainder).length, 0, 'a fully paid minimum has no carry');
  assert.equal(paid.date, null);

  // A card whose carry has no scheduled date still prints no date and no date element.
  later.billRows[0].carriedRemainder.scheduledDate = null;
  const html = later.page.sandbox.StackWaterfall.html(later.ctx, { creditOpen: true });
  const start = html.indexOf(`data-debt-id="${later.id}"`);
  assert.doesNotMatch(html.slice(start, html.indexOf('</li>', start)), /wf-due/);
  console.log('Carried minimum: Forecast keeps its scheduled date and the Stack dropdown prints none.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
