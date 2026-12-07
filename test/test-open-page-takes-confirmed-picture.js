'use strict';
/* #2242 option B, the already-open page. A Budget page that opened on the cold shell BEFORE the server confirmed the
 * household keeps polling the refresh; once the server has confirmed the saved last good picture it answers the poll with
 * that picture and "still running". The page must take it (dated, as the retained display) and keep following, instead of
 * skipping every "running" answer until the whole refresh ends. Invented data only (the Feb 2030 fixture).
 *
 *   1. shell open, poll says running with the confirmed picture: the page shows it, on today, and is still following;
 *      the live answer then replaces it as today
 *   2. shell open, poll says running with another cold shell: the page keeps the shell
 *   3. a page already on live data ignores a running answer's body (nothing changes)
 *   4. a running answer whose body is not an applied, dated picture is not taken
 * `node test/test-open-page-takes-confirmed-picture.js`
 */
const assert = require('node:assert/strict');
const { loadStackPage } = require('./lib/budget-page-harness');
const { input, START, END, NEXT } = require('./fixtures/private-period-history-input');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };
const stored = { schema: 'atlas-private-period-history-projection/v1', capturedAt: NEXT + 'T18:00:00Z',
  content: { kind: 'closing', closingState: 'complete-at-capture', asOf: END, period: { start: START, end: END, timezone: 'America/Vancouver' },
    publication: { incomeTotal: 3000, available: 3000, incomeTrust: 'calculated', income: [], otherIncome: { amount: 0 },
      budgetHold: 0, balanceAfterDeductions: 3000 } } };
const MID = '2030-02-04';   // a day inside the earlier pay period (START to END)
const base = () => input({ day: NEXT }).data;
const liveDoc = () => {
  const d = JSON.parse(JSON.stringify(base()));
  delete d.plan.opening.incomeReconciliation;
  d.liveOverlay = { applied: true, effectiveAsOf: d.meta.asOf, operatingPlan: 'live', currentPeriodActuals: { transactionCoverage: 'complete' } };
  d.periodHistory = [stored];
  return d;
};
// The cold shell the server serves before any refresh has completed (what the log calls `canonical`): the canonical plan with
// the overlay not applied and the operating plan unavailable, plus the archive's saved close.
const shellDoc = () => {
  const d = JSON.parse(JSON.stringify(base()));
  d.liveOverlay = { applied: false, operatingPlan: 'unavailable',
    operatingPlanNote: 'Current refresh is incomplete and no complete refresh is retained. Figures are unavailable.' };
  d.periodHistory = [stored];
  return d;
};
const openShell = () => loadStackPage({ data: shellDoc() });
// The confirmed saved picture as the server serves it while the refresh runs: applied, dated, marked as the retained display.
const picture = () => {
  const d = liveDoc();
  d.liveOverlay.retainedRefresh = { observedAt: START + 'T18:00:00.000Z', asOf: START,
    attempt: { source: null, qualified: false, checkedAt: null, attemptedAt: MID + 'T18:00:00.000Z', reason: 'current-plan-withheld' } };
  return d;
};
const active = page => page.context().recommendation.payPeriodViews.find(v => v.role === 'active')?.start;

(async () => {
  console.log('1. an open shell takes the confirmed picture while the refresh runs');
  {
    const page = await openShell();
    ok(page.context().data.liveOverlay.operatingPlan === 'unavailable', 'the page opened on the cold shell');
    let during = null;
    const swapped = await page.refreshInPlace(liveDoc(), { running: picture(), inspect: () => {
      const data = page.context().data;
      during = { retained: !!data.liveOverlay.retainedRefresh, plan: data.liveOverlay.operatingPlan, selected: page.selectedKey(), active: active(page) };
    } });
    ok(during && during.retained && during.plan !== 'unavailable', 'while the refresh was still running the page showed the saved picture', JSON.stringify(during));
    ok(during.selected === NEXT && during.selected === during.active, "and it was on today's pay period", JSON.stringify(during));
    ok(swapped && page.context().data.liveOverlay.operatingPlan === 'live' && !page.context().data.liveOverlay.retainedRefresh,
      'the page kept following and the live answer then replaced the picture');
    ok(page.status() === 'rendered', 'the page renders throughout');
  }

  console.log('2. another cold shell in a running answer is not taken');
  {
    const page = await openShell();
    let during = null;
    const shell = JSON.parse(JSON.stringify(page.context().data));
    await page.refreshInPlace(liveDoc(), { running: shell, inspect: () => { during = page.context().data.liveOverlay.operatingPlan; } });
    ok(during === 'unavailable', 'the page kept the shell');
  }

  console.log('3. a page already on live data ignores a running answer');
  {
    const page = await loadStackPage({ data: liveDoc() });
    let during = null;
    await page.refreshInPlace(liveDoc(), { running: picture(), inspect: () => { during = !!page.context().data.liveOverlay.retainedRefresh; } });
    ok(during === false, 'a live page did not swap to a retained picture on a running answer');
  }

  console.log('4. a body that is not an applied picture is not taken');
  {
    const page = await openShell();
    let during = null;
    const bad = picture(); bad.liveOverlay.applied = false;
    await page.refreshInPlace(liveDoc(), { running: bad, inspect: () => { during = page.context().data.liveOverlay.operatingPlan; } });
    ok(during === 'unavailable', 'an unapplied body leaves the shell');
    const page2 = await openShell();
    const withheld = picture(); withheld.liveOverlay.operatingPlan = 'unavailable';
    await page2.refreshInPlace(liveDoc(), { running: withheld, inspect: () => { during = page2.context().data.liveOverlay.retainedRefresh ? 'taken' : 'not-taken'; } });
    ok(during === 'not-taken', 'a body whose plan is itself unavailable is not taken');
  }
  console.log('5. each guard, one case each (the shell stays, the page keeps following, the live answer still arrives)');
  {
    const cases = [
      ['an applied body that is not a retained picture', () => { const d = picture(); delete d.liveOverlay.retainedRefresh; return { running: d }; }],
      ['a valid picture answered with a non-ok status', () => ({ running: picture(), runningStatus: 503 })],
      ['a retained picture with no date', () => { const d = picture(); delete d.liveOverlay.retainedRefresh.observedAt; return { running: d }; }],
      ['a retained picture with an unparsable date', () => { const d = picture(); d.liveOverlay.retainedRefresh.observedAt = 'not a date'; return { running: d }; }],
      ['a retained picture whose date is not a string', () => { const d = picture(); d.liveOverlay.retainedRefresh.observedAt = 20300201; return { running: d }; }],
      ['a retained marker of the wrong shape', () => { const d = picture(); d.liveOverlay.retainedRefresh = 'yes'; return { running: d }; }],
      ['a body that is not JSON', () => ({ running: picture(), runningJsonError: true })],
    ];
    for (const [label, make] of cases) {
      const page = await openShell();
      let during = null;
      const swapped = await page.refreshInPlace(liveDoc(), { ...make(), inspect: () => {
        const data = page.context()?.data;
        during = data ? { plan: data.liveOverlay.operatingPlan, retained: !!data.liveOverlay.retainedRefresh } : { plan: 'page withheld', retained: false };
      } });
      ok(during && during.plan === 'unavailable' && !during.retained, label + ': the shell stays', JSON.stringify(during));
      ok(swapped && page.context().data.liveOverlay.operatingPlan === 'live', label + ': the page kept following and the live answer arrived');
    }
  }
  console.log('6. cold shell, then the saved picture of an older period, then live: follow now through both swaps');
  {
    // The saved picture is days old: its own "today" is the earlier pay period; the live view's is the next one.
    const older = () => {
      const d = JSON.parse(JSON.stringify(input({ day: MID }).data));
      delete d.plan.opening.incomeReconciliation;
      d.liveOverlay = { applied: true, effectiveAsOf: MID, operatingPlan: 'live', currentPeriodActuals: { transactionCoverage: 'complete' },
        retainedRefresh: { observedAt: MID + 'T18:00:00.000Z', asOf: MID,
          attempt: { source: null, qualified: false, checkedAt: null, attemptedAt: MID + 'T18:00:00.000Z', reason: 'current-plan-withheld' } } };
      return d;
    };
    {
      const page = await openShell();
      let during = null;
      const swapped = await page.refreshInPlace(liveDoc(), { running: older(), inspect: () => {
        during = { selected: page.selectedKey(), active: active(page), retained: !!page.context().data.liveOverlay.retainedRefresh };
      } });
      ok(during && during.retained && during.active === START && during.selected === START,
        "the saved picture's own current period is selected while it is shown", JSON.stringify(during));
      ok(swapped && page.context().data.liveOverlay.operatingPlan === 'live', 'the live view then replaced it');
      ok(active(page) === NEXT && page.selectedKey() === NEXT, "and the page ends on the live view's current period, not the picture's",
        page.selectedKey() + ' / ' + active(page));
    }
    {
      const page = await openShell();
      const swapped = await page.refreshInPlace(liveDoc(), { running: older(), inspect: () => {
        ok(page.selectPeriod(START) === START, 'the household presses the earlier period while the picture is shown');
      } });
      ok(swapped && page.context().data.liveOverlay.operatingPlan === 'live' && page.selectedKey() === START,
        'a period the household pressed is kept when the live view arrives', page.selectedKey());
    }
  }
  console.log('7. a recent picture with no retained marker (the server shows it as current), then live on a later period');
  {
    // The server serves an ordinary applied picture, with no retained marker and no calendar-roll evidence, when its own
    // last refresh is recent. If a pay period turns over before the next live answer, the page must still land on today.
    const recent = () => {
      const d = JSON.parse(JSON.stringify(input({ day: MID }).data));
      delete d.plan.opening.incomeReconciliation;
      d.liveOverlay = { applied: true, effectiveAsOf: MID, operatingPlan: 'live', currentPeriodActuals: { transactionCoverage: 'complete' } };
      return d;
    };
    {
      const page = await loadStackPage({ data: recent() });
      ok(!page.context().data.liveOverlay.retainedRefresh && active(page) === START && page.selectedKey() === START,
        'the page opened on the recent picture of the earlier period, with no retained marker', page.selectedKey() + ' / ' + active(page));
      const swapped = await page.refreshInPlace(liveDoc());
      ok(swapped && active(page) === NEXT && page.selectedKey() === NEXT,
        "the page ends on the live view's current period", page.selectedKey() + ' / ' + active(page));
    }
    {
      const page = await loadStackPage({ data: recent() });
      ok(page.selectPeriod(START) === START, 'the household presses the earlier period');
      const swapped = await page.refreshInPlace(liveDoc());
      ok(swapped && page.selectedKey() === START, 'a period the household pressed is kept when the live view arrives', page.selectedKey());
    }
  }
  console.log('\n' + checks + ' checks passed');
})().catch(error => { console.error(error); process.exit(1); });
