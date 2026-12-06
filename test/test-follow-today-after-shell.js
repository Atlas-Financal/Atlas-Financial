'use strict';
/* After a deploy or restart the Budget page can first show the cold shell: the unavailable plan with, when the archive
 * holds one, the latest saved close selected in its place. When the live data then arrives in the background (the
 * household's Refresh finishing, or the page's own status poll) the page must land on TODAY's pay period, because the
 * saved close was the page's own default, not a choice. Only a pay period chip the household actually pressed keeps its
 * selection across that swap. Invented data only (test/fixtures/private-period-history-input.js, cycle Feb 2030).
 *
 * Failure this detects: the page staying on a past period after live data replaces the shell (a household opens a
 * live page that still reads an old period and must tap today's to see figures), or, the other way, throwing away a
 * period the household chose. Release decision: any failure blocks the merge. `node test/test-follow-today-after-shell.js`
 */
const assert = require('node:assert/strict');
const { loadHeldStackPage, loadStackPage } = require('./lib/budget-page-harness');
const { input, START, END, NEXT } = require('./fixtures/private-period-history-input');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };

const stored = { schema: 'atlas-private-period-history-projection/v1', capturedAt: NEXT + 'T18:00:00Z',
  content: { kind: 'closing', closingState: 'complete-at-capture', asOf: END, period: { start: START, end: END, timezone: 'America/Vancouver' },
    publication: { incomeTotal: 3000, available: 3000, incomeTrust: 'calculated', income: [], otherIncome: { amount: 0 },
      budgetHold: 0, balanceAfterDeductions: 3000 } } };
const base = () => input({ day: NEXT }).data;
// The live document: the same plan with the income hold released and the overlay applied.
const live = () => {
  const d = JSON.parse(JSON.stringify(base()));
  delete d.plan.opening.incomeReconciliation;
  d.liveOverlay = { applied: true, effectiveAsOf: d.meta.asOf, operatingPlan: 'live', currentPeriodActuals: { transactionCoverage: 'complete' } };
  d.periodHistory = [stored];
  return d;
};
const active = page => page.context().recommendation.payPeriodViews.find(v => v.role === 'active')?.start;

(async () => {
  console.log('1. the cold hold selects the saved close; live data then lands on today');
  {
    const page = await loadHeldStackPage(base(), [stored]);
    ok(page.status() === 'rendered', 'the cold hold renders');
    ok(page.selectedKey() === START && active(page) === NEXT, 'the shell shows the saved close (not today) by default', page.selectedKey() + ' / ' + active(page));
    ok(await page.refreshInPlace(live()), 'live data replaced the shell in place');
    ok(page.status() === 'rendered', 'the page still renders after the swap');
    ok(page.context().data.liveOverlay.operatingPlan === 'live', 'the page now holds the live document');
    ok(page.selectedKey() === NEXT && page.selectedKey() === active(page), "the page lands on today's pay period, not the saved close", page.selectedKey());
  }

  console.log('2. a period the household pressed keeps its selection across the swap');
  {
    const page = await loadHeldStackPage(base(), [stored]);
    ok(page.selectPeriod(START) === START, 'the household presses the saved close chip');
    ok(await page.refreshInPlace(live()), 'live data replaced the shell in place');
    ok(page.selectedKey() === START, 'the chosen period is kept', page.selectedKey());
    ok(page.selectPeriod(NEXT) === NEXT, "pressing today's chip still works afterwards");
  }

  console.log('3. controls');
  {
    // Following today on a live page, an in-place refresh keeps today.
    const page = await loadStackPage({ data: live() });
    ok(page.selectedKey() === NEXT, 'a live page opens on today');
    ok(await page.refreshInPlace(live()), 'an in-place refresh publishes');
    ok(page.selectedKey() === NEXT, 'a refresh while following today keeps today');
    // A household on an old period of a live page who refreshes keeps it (their choice).
    ok(page.selectPeriod(START) === START, 'the household opens the earlier period of a live page');
    ok(await page.refreshInPlace(live()), 'refresh publishes again');
    ok(page.selectedKey() === START, 'a deliberate earlier period survives a refresh', page.selectedKey());
  }
  console.log('\n' + checks + ' checks passed');
})().catch(error => { console.error(error); process.exit(1); });
