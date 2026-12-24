'use strict';

// How the Savings gates and the goal suites read one invented goal on the Stack page: the row, its sheet and the published terms.
// It uses the script-only page harness and never a browser, so a suite that needs only this reading does not reach Playwright
// (test-suites-playwright-reach). Moved unchanged from ledger-simulator/savings-item-remaining.js, which still re-exports it.
const assert = require('node:assert/strict');
const { loadStackPage } = require('./budget-page-harness');
const { walk } = require('./served-visibility');
const { ITEM } = require('../ledger-simulator/savings-item-remaining-fixture');

function amounts(html) {
  return new Map([...html.matchAll(/<dt[^>]*>([^<]+)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)]
    .map(([, label, cell]) => [label, walk(cell).text]));
}

async function opened(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  assert.ok(page.blockHtml('cards').includes('data-stack-sheet="savings:' + ITEM + '"'));
  const view = page.context().recommendation.payPeriodViews.find(period => period.timelineRole === 'current');
  const savings = view.stackSummary.savings;
  const item = savings.items.find(row => row.id === ITEM);
  const html = page.sandbox.StackSheet.html(page.context(), 'savings:' + ITEM);
  const detail = savings.details.find(row => row.key === ITEM);
  const { itemFunding: funding, fundingBasis, commitmentCost } = detail;
  // The Stack row as the household reads it: the one list item that opens this sheet.
  const rowHtml = (page.blockHtml('cards').match(new RegExp('<li[^>]*data-stack-sheet="savings:' + ITEM + '"[\\s\\S]*?</li>')) || [''])[0];
  return { card: [item.saved, item.needed], terms: amounts(html), funding, fundingBasis, spend: commitmentCost.taggedSpend, retainedAsOf: page.sandbox.StackSheet.savingsRowFacts(page.context(), detail)?.retainedAsOf, text: walk(html).text, rowText: walk(rowHtml).text, rowHtml };
}

module.exports = { amounts, opened };
