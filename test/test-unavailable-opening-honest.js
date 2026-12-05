'use strict';
/* A dated opening amount never sits beside a date that is not its own (#821 finish-line audit, finding 14a).
 * Invented world only.
 *
 * Cold start plus an incomplete refresh: the served document is the refresh's (today's cash, advanced as-of) with the
 * operating plan withheld, while liveOverlay.historicalOpeningAsOf is the older trusted opening date. The old page
 * printed the refresh's cash as the "Last trusted opening" beside the old date. That page is gone (C1 S7); this suite
 * now proves the same pairing where it lives today:
 *
 *   - Forecast: the opening amount Forecast publishes for the current pay period (opening, openingAsOf) is the plan's
 *     own cash with the plan's own as-of, and the overlay says which it is: liveOverlay.applied === true means the cash
 *     is the refresh's observation, never the trusted opening's cash, whatever its date.
 *   - The assembled Stack page leaves the unavailable operating figures and any unpaired opening off the waterfall.
 *
 *   node test/test-unavailable-opening-honest.js
 */
const F = require('../public/forecast.js');
const Live = require('../scripts/live-plan.js');
const shaw = require('./fixtures/shaw-posted-identity');
const configured = require('../docs/connectivity/transaction-identity.json');
const { loadStackPage } = require('./lib/budget-page-harness');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

const clone = x => JSON.parse(JSON.stringify(x));
const observation = () => {
  const x = { ...shaw('04', 'Shaw Cable'), identity: { schema: configured.schema, rules: clone(configured.rules.filter(r => r.eventId === 'shaw')) } };
  // The invented opening day must not be a payday: a payday-dated opening is a
  // separate finding (14b), and this suite's expected cash is the plain opening.
  x.data.plan.income[0].anchor = '2031-03-28';
  return x;
};
const chequing = doc => doc.plan.startingCash.breakdown.filter(r => r.id !== 'savings').reduce((s, r) => s + r.value, 0);
const x = observation();
const TRUSTED = x.data.plan.opening.asOf;               // invented trusted opening: 2031-04-04
const TRUSTED_CHEQUING = chequing(x.data);              // 500 + 100, the canonical opening's cash
const refreshed = Live.fromObservation(x);
const REFRESH_DAY = refreshed.data.meta.asOf;            // 2031-04-15
const REFRESH_CHEQUING = chequing(refreshed.data);       // 482.77 + 100, today's cash from the refresh
// Any date the line could carry: a month name, or an ISO date.

// What Forecast publishes for the current pay period of a served document: the same input builder the page uses.
const forecastOf = doc => {
  const advice = F.recommend(doc.plan, doc.meta.asOf, F.budgetRecommendInputs(doc, {}));
  return { advice, current: advice.payPeriodViews.find(v => v.timelineRole === 'current') };
};
async function checkStack(doc) {
  const page = await loadStackPage({ data: doc });
  ok(page.status() === 'rendered', 'the Stack page renders under the operating hold');
  const html = page.blockHtml('waterfall');
  ok(/wf-dash/.test(html), 'the operating waterfall shows an unavailable figure');
  const all = html + page.blockHtml('cards') + page.blockHtml('credit');
  ok(!/Last trusted|data-last-trusted-opening/.test(all), 'the page does not pair cash with the older trusted opening date');
  return page;
}
// The pairing rules every unavailable-plan document must meet.
function pairingHolds(doc, label, expect) {
  const { current } = forecastOf(doc);
  const overlay = doc.liveOverlay;
  ok(current && current.operatingPlanUnavailable === true && current.openingKnown === true, label + ': the current period is unavailable with a published opening');
  ok(current.opening === doc.plan.startingCash.breakdown.filter(r => r.id !== 'savings').reduce((s, r) => s + r.value, 0)
    && current.openingAsOf === doc.plan.opening.asOf,
  label + ': the published opening is the plan\'s own cash with the plan\'s own as-of', `${current.opening} as of ${current.openingAsOf}`);
  ok(overlay.applied === expect.applied, label + ': the overlay says whether the cash is the refresh\'s', 'applied=' + overlay.applied);
  ok(current.opening === expect.amount, label + ': the amount is ' + (expect.applied ? 'the refresh\'s cash' : 'the trusted opening\'s cash'), String(current.opening));
  ok(current.opening !== (expect.applied ? TRUSTED_CHEQUING : REFRESH_CHEQUING),
    label + ': and is not the other source\'s cash');
  return current;
}

(async () => {
  console.log('\n=== 1. the fixture is the audit scenario ===');
  ok(TRUSTED !== REFRESH_DAY && refreshed.data.liveOverlay.historicalOpeningAsOf === TRUSTED,
    'the refresh advanced the as-of beyond the trusted opening', TRUSTED + ' -> ' + REFRESH_DAY);
  ok(Math.abs(REFRESH_CHEQUING - TRUSTED_CHEQUING) > 1, 'the refresh cash differs from the trusted opening cash');

  console.log('\n=== 2. cold start + incomplete refresh: the refresh cash never pairs with the trusted date ===');
  {
    // What the server serves when the refresh is incomplete and nothing complete is retained.
    const served = Live.withoutCompleteRefresh(refreshed.data);
    ok(served.liveOverlay.operatingPlan === 'unavailable' && served.liveOverlay.historicalOpeningAsOf === TRUSTED,
      'the served document withholds the plan and still names the trusted opening date', served.liveOverlay.historicalOpeningAsOf);
    const current = pairingHolds(served, 'served', { applied: true, amount: REFRESH_CHEQUING });
    ok(current.openingAsOf === REFRESH_DAY && current.openingAsOf !== TRUSTED,
      'Forecast dates the refresh cash with its own day, not the trusted date', current.openingAsOf);
    const { advice } = forecastOf(served);
    ok(advice.paydayAllocation.cashBasis.datedOpening === false && advice.paydayAllocation.cashBasis.liveAdvanced === true,
      'Forecast\'s cash basis names it a live advance, not the dated opening');
    await checkStack(served);
  }

  console.log('\n=== 3. dated-only unavailable document (no refresh): amount and date both the trusted opening\'s ===');
  {
    const dated = { meta: x.data.meta, plan: x.data.plan, debts: [], revolvingExtra: [],
      liveOverlay: { applied: false, operatingPlan: 'unavailable', historicalOpeningAsOf: TRUSTED,
        operatingPlanNote: 'Current plan unavailable. The dated opening is stale.' } };
    const current = pairingHolds(dated, 'dated', { applied: false, amount: TRUSTED_CHEQUING });
    ok(current.openingAsOf === TRUSTED, 'the trusted opening cash is paired with the trusted opening date', current.openingAsOf);
    ok(forecastOf(dated).advice.paydayAllocation.cashBasis.datedOpening === true, 'Forecast\'s cash basis names it the dated opening');
    await checkStack(dated);
    const noOverlayDate = { ...dated, liveOverlay: { applied: false, operatingPlan: 'unavailable',
      operatingPlanNote: 'Current plan unavailable. The dated opening is stale.' } };
    const bare = forecastOf(noOverlayDate).current;
    ok(bare.opening === TRUSTED_CHEQUING && bare.openingAsOf === TRUSTED,
      'with no separate trusted-opening date the dated plan is its own opening: unchanged');
  }

  console.log('\n=== 3b. incomplete refresh on the trusted opening\'s OWN day: the cash source decides, not the date ===');
  {
    // Same invented world, but the refresh runs on the trusted opening's own day, so the refresh's as-of equals
    // historicalOpeningAsOf while its cash (582.77) is not the trusted opening's (600). A date comparison cannot tell
    // them apart; the overlay's applied flag (the cash source) can.
    const same = observation();
    same.payload.fetchedAt = TRUSTED + 'T18:00:00Z';
    for (const a of same.payload.accounts) { a.updated_at = TRUSTED + 'T17:00:00Z'; a.balance_last_update = TRUSTED + 'T17:00:00Z'; }
    same.payload.transactionWindow = { ...same.payload.transactionWindow, endDate: TRUSTED };
    same.payload.transactions = [];
    same.asOf = TRUSTED;
    const sameRefresh = Live.fromObservation(same);
    const SAME_REFRESH_CASH = chequing(sameRefresh.data);
    ok(sameRefresh.data.meta.asOf === TRUSTED && sameRefresh.data.liveOverlay.historicalOpeningAsOf === TRUSTED
        && Math.abs(SAME_REFRESH_CASH - TRUSTED_CHEQUING) > 1,
    'the refresh is on the trusted opening\'s own day and its cash differs from the trusted opening cash', `${SAME_REFRESH_CASH} vs ${TRUSTED_CHEQUING}`);
    const served = Live.withoutCompleteRefresh(sameRefresh.data);
    const current = pairingHolds(served, 'same day', { applied: true, amount: SAME_REFRESH_CASH });
    ok(current.opening !== TRUSTED_CHEQUING, 'the date alone would pair it with the trusted date, but the cash is not the trusted opening\'s');
    await checkStack(served);
  }

  console.log('\n=== 4. a good refresh is unchanged: no unavailable page and no Last trusted opening ===');
  {
    const { current } = forecastOf(refreshed.data);
    ok(refreshed.data.liveOverlay.operatingPlan === 'live' && current.operatingPlanUnavailable !== true,
      'a complete refresh publishes the live operating period, not the unavailable one');
    const page = await loadStackPage({ data: refreshed.data });
    const everything = ['waterfall', 'cards', 'credit'].map(b => page.blockHtml(b)).join('');
    ok(page.status() === 'rendered' && !/data-operating-plan="unavailable"/.test(everything) && !/Last trusted|data-last-trusted-opening/.test(everything),
      'the Stack page for a complete refresh shows no unavailable line and no Last trusted opening');
  }

  if (failures) { console.log(`\n${failures} FAILED`); process.exit(1); }
  console.log('\nAll unavailable-opening-honest checks passed.');
})().catch(error => { console.error(error); process.exit(1); });
