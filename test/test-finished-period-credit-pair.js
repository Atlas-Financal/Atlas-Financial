'use strict';
/* A finished pay period shows its Credit card, rows and sheet as the pair, paid / total, exactly as the current period does, and its
 * Credit line as the one amount taken off, where Forecast publishes it, as the current period does. Invented card with a 25 minimum due in the pay period starting on day 0; 20 is paid on day 4.
 * Read on day 14 that period is finished; read on day 5 it is the current one. Both read "$20 / $25", and $25 on the line.
 * `node test/test-finished-period-credit-pair.js` */
const assert = require('node:assert/strict');
const { read, render } = require('./ledger-simulator/credit-dropdown-payment-details');
const { date } = require('./ledger-simulator/household');
const { loadStackPage } = require('./lib/budget-page-harness');

const viewOf = (page, start) => page.context().recommendation.payPeriodViews.find(view => view.start === start);
const after = text => text.replace(/^[^>]*>\s*/, '');
(async () => {
  const data = await read(14, 20);
  const page = await loadStackPage({ data });
  const view = viewOf(page, date(0));
  assert.equal(view.role, 'lookback', 'the period is finished');
  assert.equal(view.capturedClose ?? null, null, 'and has no saved close');
  const published = JSON.stringify(view);

  const past = await render(data, date(0));
  assert.match(past.head, /Credit \$20$/, 'the Credit line is what is taken off: the 20 that left, the other 5 go on into the next period (OD-055)');
  assert.match(after(past.row), / \$20 \/ \$25$/);
  assert.match(after(past.card), / \$20 \/ \$25$/, 'the Credit card says the same as its row');
  assert.match(past.sheet, /Paid back \$20 /, 'and so does the sheet');

  const now = await render(await read(5, 20), date(0));
  assert.match(now.head, /Credit \$25$/, 'while it was current it still held the 5 as well');

  // The finished period's record is what it was: only the drawing changed, and its Surplus is still a dash.
  page.selectPeriod(date(0));
  const html = page.sandbox.StackWaterfall.html(page.context(), {});
  assert.equal(JSON.stringify(viewOf(page, date(0))), published);
  assert.match(html, /data-row="surplus"[\s\S]*?—/);

  // A saved close is never redrawn from today's reading.
  const { creditDisplayView } = require('../public/forecast-card-period');
  const saved = { ...view, capturedClose: { source: 'period-history' } };
  assert.equal(creditDisplayView(saved), saved);
  console.log('finished period credit pair: ok');
})().catch(error => { console.error(error); process.exitCode = 1; });
