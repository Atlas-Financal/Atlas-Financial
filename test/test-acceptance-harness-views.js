'use strict';
/* The acceptance harness opens the Budget page, which is the Stack page (C1 S4, S6): the default route /, read through
 * stackText / stackRows / periods / selectPeriod. The classic page and its ?view=classic route were removed in C1 S6, so
 * asking for that view is refused.
 * `node test/test-acceptance-harness-views.js`
 *
 * Invented world, headless Chromium; skipped where Playwright is not installed (the hosted jobs install no browser).
 */
function hasBrowser() {
  try { require.resolve('playwright'); return true; } catch { return false; }
}
if (!hasBrowser() || process.env.ATLAS_SKIP_BROWSER === '1') {
  console.log('  SKIP  Playwright Chromium is not available here');
  process.exit(0);
}
const assert = require('node:assert/strict');
const H = require('./acceptance/harness.js');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };

(async () => {
  try {
    await H.withBudget(H.baseWorld(), async p => {
      ok(p.view === 'stack', 'the default view is the Stack page');
      const waterfall = await p.stackText('waterfall');
      ok(waterfall.length > 50 && /income/i.test(waterfall), 'the Stack waterfall has its text (the income rows)');
      ok(/Bills/.test(await p.stackText('cards')) && /Credit/.test(await p.stackText('credit')), 'the cards block (Bills, Budget) and the Credit block have theirs');
      const periods = await p.periods();
      ok(periods.length >= 4, 'the Stack page offers several pay periods', String(periods.length));
      const before = await p.stackText('waterfall');
      await p.selectPeriod(periods[3]);
      ok((await p.stackText('waterfall')) !== before, 'pressing a period chip redraws the waterfall');
      ok((await p.stackRows('[data-stack-period]')).length === periods.length, 'stackRows reads inside the Stack page');
      ok(p.errors.length === 0, 'no page error on the Stack page', p.errors.join(' | '));
    });

    let threw = false;
    try { await H.withBudget(H.baseWorld(), async () => {}, { view: 'bogus' }); } catch (error) { threw = /unknown view/.test(error.message); }
    ok(threw, 'an unknown view is refused');
    threw = false;
    try { await H.withBudget(H.baseWorld(), async () => {}, { view: 'classic' }); } catch (error) { threw = /unknown view/.test(error.message); }
    ok(threw, 'the classic view is refused, never silently opened as the Stack page');
  } finally { await H.closeBrowser(); }
  console.log(`test-acceptance-harness-views: ${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
