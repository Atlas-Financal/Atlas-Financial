'use strict';
// The Credit line of the top card: one amount, what Forecast publishes as taken off Surplus for Credit (2026-12-29). Without it the
// running period has a dash, and a saved or finished one the sum of its rows, paid / total.
// Read here from the markup and from the published view, independently of public/stack-waterfall.js.
const assert = require('node:assert/strict');
const { creditDisplayView } = require('../../public/forecast-card-period');
const { whole } = require('./whole-dollars');
const plain = html => String(html || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const lineText = html => plain((/<li class="wf-line wf-credit[^>]*data-row="credit"[\s\S]*?<\/button>/.exec(html) || [])[0]);
function taken(view) {
  const summary = view?.stackSummary || {}, surplus = summary.surplus || {};
  if (view.role === 'active' && !view.capturedClose && surplus.planningEstimate) return surplus.planningEstimate.credit ?? null;
  return summary.surplusCredit?.amount ?? (surplus.deductions || surplus.terms || {}).credit ?? null;
}
// Whole dollars (Dale, 2026-12-29). The two sides of a pair keep their cents where they differ but round to the same dollar.
const cents = value => value.toLocaleString('en-CA', { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 });
function amountText(value, beside) {
  if (typeof value !== 'number') return '\u2014';
  const alike = typeof beside === 'number' && cents(value) !== cents(beside) && whole(value) === whole(beside);
  return '$' + (alike ? cents(value) : whole(value).toLocaleString('en-CA'));
}
function expected(view) {
  const amount = taken(view), pair = view.capturedClose || view.role === 'lookback' ? creditDisplayView(view).stackSummary?.credit?.totals?.rowTotals : null;
  return '\u2212 Credit ' + (amount === null && pair ? amountText(pair.paid, pair.total) + ' / ' + amountText(pair.total, pair.paid) : amountText(amount));
}
function assertCreditLine(html, view, label = 'the Credit line') {
  assert.equal(lineText(html), expected(view), label);
}
module.exports = { assertCreditLine, lineText, taken };
