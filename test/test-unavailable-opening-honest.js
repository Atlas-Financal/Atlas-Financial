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
 *   - The Stack page: its one unavailable-period line (calendarCurrentUnavailableHtml in public/stack-saved-close.js,
 *     "Dated balance — not current") prints exactly the amount Forecast published for that period, names no
 *     "Last trusted opening", states no trusted-opening date, and so never sets any amount beside a date.
 *
 *   node test/test-unavailable-opening-honest.js
 */
const vm = require('node:vm');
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
const money = n => '$' + n.toFixed(2);
// Any date the line could carry: a month name, or an ISO date.
const DATE_WORDS = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d|\b\d{4}-\d{2}-\d{2}\b/;

// What Forecast publishes for the current pay period of a served document: the same input builder the page uses.
const forecastOf = doc => {
  const advice = F.recommend(doc.plan, doc.meta.asOf, F.budgetRecommendInputs(doc, {}));
  return { advice, current: advice.payPeriodViews.find(v => v.timelineRole === 'current') };
};
// What the Stack page prints for that period in its unavailable-period line, from the page's own Forecast call.
async function stackLine(doc) {
  const page = await loadStackPage({ data: doc });
  const period = page.status() === 'rendered' ? page.context().recommendation.payPeriodViews.find(v => v.timelineRole === 'current') : null;
  const html = period ? vm.runInContext('calendarCurrentUnavailableHtml', page.sandbox)(period) : '';
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return { page, period, html, text };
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
    const { page, html, text } = await stackLine(served);
    ok(page.status() === 'rendered' && /data-operating-plan="unavailable"/.test(html), 'the Stack page renders its unavailable-period line');
    ok(!/data-last-trusted-opening/.test(html) && !/Last trusted/.test(text) && !/data-spendable-cash/.test(html),
      'the Stack prints no "Last trusted opening" amount block');
    ok(text.includes(money(current.opening)) && !text.includes(money(TRUSTED_CHEQUING)),
      'it prints only the amount Forecast published, never an unpaired trusted-opening cash', text);
    ok(!DATE_WORDS.test(text), 'no date sits beside the amount: the refresh cash is never shown with the trusted date');
    ok(!/Last trusted financial opening is/.test(text + page.blockHtml('waterfall') + page.blockHtml('cards')),
      'no sentence states the trusted opening date');
  }

  console.log('\n=== 3. dated-only unavailable document (no refresh): amount and date both the trusted opening\'s ===');
  {
    const dated = { meta: x.data.meta, plan: x.data.plan, debts: [], revolvingExtra: [],
      liveOverlay: { applied: false, operatingPlan: 'unavailable', historicalOpeningAsOf: TRUSTED,
        operatingPlanNote: 'Current plan unavailable. The dated opening is stale.' } };
    const current = pairingHolds(dated, 'dated', { applied: false, amount: TRUSTED_CHEQUING });
    ok(current.openingAsOf === TRUSTED, 'the trusted opening cash is paired with the trusted opening date', current.openingAsOf);
    ok(forecastOf(dated).advice.paydayAllocation.cashBasis.datedOpening === true, 'Forecast\'s cash basis names it the dated opening');
    const { html, text } = await stackLine(dated);
    ok(/data-operating-plan="unavailable"/.test(html) && text.includes(money(TRUSTED_CHEQUING)) && !/Last trusted/.test(text),
      'the Stack prints the trusted opening cash, labelled a dated balance that is not current', text);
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
    const { html, text } = await stackLine(served);
    ok(/data-operating-plan="unavailable"/.test(html) && !/data-last-trusted-opening/.test(html) && !/Last trusted/.test(text) && !/data-spendable-cash/.test(html),
      'the Stack prints no "Last trusted opening" amount block');
    ok(text.includes(money(SAME_REFRESH_CASH)) && !text.includes(money(TRUSTED_CHEQUING)) && !DATE_WORDS.test(text),
      'it prints only the published amount, with no date beside it', text);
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
