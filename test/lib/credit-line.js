'use strict';
// The Credit line of the top card: one amount, what Forecast publishes as taken off Surplus for Credit (2026-12-29). Without it the
// running period has a dash, and a saved or finished one the sum of its rows, paid / total.
// Read here from the markup and from the published view, independently of public/stack-waterfall.js.
const assert = require('node:assert/strict');
const { creditDisplayView } = require('../../public/forecast-card-period');
const plain = html => String(html || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const lineText = html => plain((/<li class="wf-line wf-credit[^>]*data-row="credit"[\s\S]*?<\/button>/.exec(html) || [])[0]);
function taken(view) {
  const summary = view?.stackSummary || {}, surplus = summary.surplus || {};
  if (view.role === 'active' && !view.capturedClose && surplus.planningEstimate) return surplus.planningEstimate.credit ?? null;
  return summary.surplusCredit?.amount ?? (surplus.deductions || surplus.terms || {}).credit ?? null;
}
const amountText = value => (typeof value === 'number' ? '$' + value.toLocaleString('en-CA', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 }) : '\u2014');
function expected(view) {
  const amount = taken(view), pair = view.capturedClose || view.role === 'lookback' ? creditDisplayView(view).stackSummary?.credit?.totals?.rowTotals : null;
  return '\u2212 Credit ' + (amount === null && pair ? amountText(pair.paid) + ' / ' + amountText(pair.total) : amountText(amount));
}
function assertCreditLine(html, view, label = 'the Credit line') {
  assert.equal(lineText(html), expected(view), label);
}
module.exports = { assertCreditLine, lineText, taken };
