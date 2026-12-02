'use strict';
// Invented provider -> Forecast -> Stack proof for #2033.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Live = require('../scripts/live-plan');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { loadStackPage } = require('./lib/budget-page-harness');

async function render(asOf, paid, { ordinary = false, both = false } = {}) {
  const opts = { asOf, minimumDate: ordinary ? '2026-10-07' : '2026-09-25' };
  if (both) opts.edit = input => {
    const first = input.data.plan.obligations[0];
    input.data.plan.obligations.push({ ...first, id: 'invented-later-minimum', date: '2026-10-07' });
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
  assert.ok(begin >= 0, 'the card is present in the real Stack waterfall');
  const row = html.slice(begin, html.indexOf('</li>', begin));
  const date = row.match(/class="wf-due">([^<]+)</)?.[1] || null;
  return { page, ctx, view, billRows, date, id };
}

async function carriedControl(day) {
  const result = await render(day, 20);
  const carried = result.billRows.filter(row => row.carriedRemainder);
  assert.equal(carried.length, 1, 'one partly paid minimum is carried');
  assert.equal(carried[0].remaining, 5);
  assert.equal(carried[0].date, day, 'the cash-walk event stays on the observation day');
  assert.equal(carried[0].carriedRemainder.scheduledDate, '2026-09-25');
  assert.equal(result.date, 'Sep 25', 'the display uses the original scheduled due date');
  assert.equal(result.view.stackSummary.bills.cardMinimums.find(row => row.debtId === result.id).amount, 5);
  return result;
}

async function main() {
  await carriedControl('2026-10-05');
  const later = await carriedControl('2026-10-06');
  const ordinary = await render('2026-10-05', null, { ordinary: true });
  assert.equal(ordinary.billRows.length, 1);
  assert.equal(ordinary.date, 'Oct 7', 'an ordinary minimum keeps its own due date');
  const both = await render('2026-10-05', 20, { both: true });
  assert.equal(both.billRows.length, 2, 'carry and ordinary minimum both remain');
  assert.equal(both.date, null, 'two occurrences do not invent a single date');
  const paid = await render('2026-10-05', 25);
  assert.equal(paid.billRows.filter(row => row.carriedRemainder).length, 0, 'a fully paid minimum has no carry');
  assert.equal(paid.date, null);

  // Missing carry dates fail closed rather than borrowing the walk date.
  later.billRows[0].carriedRemainder.scheduledDate = null;
  const html = later.page.sandbox.StackWaterfall.html(later.ctx, { creditOpen: true });
  const start = html.indexOf(`data-debt-id="${later.id}"`);
  assert.doesNotMatch(html.slice(start, html.indexOf('</li>', start)), /class="wf-due"/);

  // Restore the old source in the real Stack loader and require the same
  // invented two-day assertion to detect the regression.
  const file = path.join(__dirname, '..', 'public', 'stack-waterfall.js');
  const source = fs.readFileSync(file, 'utf8');
  const fixed = 'rows[0].carriedRemainder ? rows[0].carriedRemainder.scheduledDate : rows[0].date';
  assert.equal(source.split(fixed).length, 2, 'one mutation target');
  const mutant = source.replace(fixed, 'rows[0].date');
  const read = fs.readFileSync;
  fs.readFileSync = function (target, ...rest) {
    return path.resolve(String(target)) === file ? mutant : read.call(this, target, ...rest);
  };
  try {
    await assert.rejects(carriedControl('2026-10-05'), /original scheduled due date/);
  } finally {
    fs.readFileSync = read;
  }
  console.log('Carried minimum date: Stack controls and old-source mutation passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
