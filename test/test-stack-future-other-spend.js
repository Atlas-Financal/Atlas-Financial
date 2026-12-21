'use strict';

// #2091: the future Other Spend reserve is a Forecast publication. The
// Stack card and its sheet must print that amount plainly, without inventing
// a current-period spending figure or an estimate marker.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./acceptance/harness');
const { loadStackPage } = require('./lib/budget-page-harness');

const cardFile = path.resolve(__dirname, '../public/stack-cards.js');
const strip = html => String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

async function prove(reserve, mutate = false) {
  const w = H.baseWorld();
  w.budget.push({ id: 'other-spend', label: 'Other spend', class: 'essential',
    plannedMonthly: 140, ownerLine: 'Other spend', futurePayPeriodReserve: reserve,
    futurePayPeriodReserveSource: 'invented' });
  const data = H.dataOf(w).data;
  const read = fs.readFileSync;
  let page;
  try {
    if (mutate) fs.readFileSync = function (file, ...args) {
      const content = read.call(this, file, ...args);
      if (typeof file !== 'string' || path.resolve(file) !== cardFile) return content;
      const before = String(content), after = before.replace('p = planPublished ? money(c.planned) : null',
        'p = planPublished ? money(c.planned + 1) : null');
      assert.notEqual(after, before, 'the displayed-plan mutant must hit the real card source');
      return after;
    };
    page = await loadStackPage({ data });
  } finally { fs.readFileSync = read; }
  assert.equal(page.status(), 'rendered');
  const future = page.context().recommendation.payPeriodViews.find(view => view.role === 'future');
  assert.ok(future, 'an invented future pay period exists');
  assert.equal(page.selectPeriod(future.start), future.start);
  const row = future.householdBudget.find(item => item.id === 'other-spend');
  assert.equal(row.planned, reserve, 'Forecast publishes the independent invented reserve');
  assert.equal(row.spent, null, 'future spending is not a posted amount');
  const html = page.blockHtml('cards');
  const card = html.match(/<li\b[^>]*data-stack-sheet="budget:other-spend"[\s\S]*?<\/li>/);
  assert.ok(card, 'the future Other Spend row is visible');
  assert.match(strip(card[0]), new RegExp('Other Spend\\s*\\/\\s*\\$' + reserve + '\\b'),
    'the card prints the reserve');
  const sheet = page.sandbox.StackSheet.html(page.context(), 'budget:other-spend');
  // RP-BUDGET re-point, rule 3.1-1 (unsupported amounts show a dash; zero only when verified). A future period has no posted
  // spending (row.spent is null above), so the sheet's Spent slot prints a dash, never a number: "Other Spend — / $70 Left $70".
  // Was: nothing before the slash. The reserve and its remaining amount are unchanged (hand value: reserve 70, nothing spent,
  // Left 70; and 95 / 95).
  assert.match(strip(sheet), new RegExp('Other Spend\\s+\u2014\\s*\\/\\s*\\$' + reserve + '\\s+Left\\s+\\$' + reserve + '\\b'),
    'the opened sheet prints a dash for the unknown future spend, then the same reserve and its published remaining amount');
  assert.doesNotMatch(strip(sheet), /Other Spend\s+\$\d/, 'no spending figure is invented for the future period');
  for (const rendered of [card[0], sheet]) {
    assert.doesNotMatch(rendered, /estimated|approximate|\u2265|\u2248|data-trust|\bestimated\b/i,
      'the page presents the future amount without an estimate marker');
  }
}

(async () => {
  await prove(70);
  await prove(95);
  await assert.rejects(() => prove(70, true), /the card prints the reserve/,
    'a changed printed reserve must fail the proof');
  console.log('Future Other Spend: Stack card and sheet match the invented reserve');
})().catch(error => { console.error(error); process.exitCode = 1; });
