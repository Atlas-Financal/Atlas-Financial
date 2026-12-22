'use strict';
// Dale, 2026-11-18: "The budget page for no reason should ever go blank."
// and "If we have a failure where the whole page goes down we should just keep
// it at the last full picture." This binds the Budget page, which is now the
// Stack page only (C1 S7 deleted the old page this suite used to read).
//
// On the invented household and the Stack page's real scripts
// (test/lib/budget-page-harness.js loadStackPage), the page is never blank:
//
//   1-3. The current plan withheld as a whole (liveOverlay.operatingPlan
//        'unavailable'; Forecast withholds this period's figures in that
//        state). The page still draws: the waterfall keeps every row and
//        prints each figure as the dash (data-unpublished, "not available"),
//        the cards keep their tiles with a dash, the current pay period's
//        chip stays and reads a dash. No plan figure is filled in as a
//        number from the plan, a fallback or a stale balance.
//        Representative causes:
//          B1 no complete refresh retained (live-plan withoutCompleteRefresh);
//          B2 a live refresh that failed closed on a later observation date;
//          B3 income reconciliation unavailable (an early deposit to confirm).
//   4.   Unchanged where the plan is not withheld as a whole: a healthy world
//        and a card-coverage hold keep their figures.
//   5.   The withhold reason is never printed, so markup in it cannot reach
//        the page.
//   6.   A retained last full picture (live-plan withLatestCompleteRefresh)
//        shows exactly the publication's own amounts, with only the quiet
//        "as of" line dating it and no banner or reason (OD-025, Dale
//        2026-11-19). With no printable date for the picture the page shows
//        the normal shell with no figures and a usable Refresh button.
//   7.   A failing draw shows the page's own retry state (stack-shell.js
//        showRetry), for a held page and for a retained picture alike.
//
// Invented data only.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const Live = require('../scripts/live-plan');
const F = require('../public/forecast.js');
const { loadStackPage } = require('./lib/budget-page-harness');

let checks = 0;
const check = (cond, msg) => { assert.ok(cond, msg); checks++; };

const AS_OF = '2026-09-20';
const CURRENT = '2026-09-18';                       // the invented household's current pay period start
const purchase = ['card', 80, null, 'purchase'];
const paidLeg = ['bills', 105, null, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C',
  category_name: 'Transfer', notes: 'card payment: Travel Visa ...9999' }];
const observed = rows => Live.fromObservation(world(rows)).data;
const BLOCKS = ['waterfall', 'cards', 'credit'];
const amounts = html => (html.match(/\$[\d,]+(?:\.\d\d)?/g) || []);
const WATERFALL_ROWS = ['dale', 'amanda', 'other', 'total', 'bills', 'budget', 'mortgage', 'credit'];
const CARD_TILES = ['bills', 'budget', 'billsacct'];

// The chip of one pay period, as the page's timeline drew it.
const chipOf = (page, key) => {
  const html = page.blockHtml('timeline');
  const i = html.indexOf(`data-stack-period="${key}"`);
  return i < 0 ? '' : html.slice(i, html.indexOf('</button>', i));
};
const everything = page => page.document.__root.innerHTML + BLOCKS.concat(['timeline', 'sheet']).map(b => page.blockHtml(b)).join('');
const updatedLine = page => page.document.__root.querySelector('[data-stack-updated]').textContent;
const NO_BANNER = /retained-banner|Showing the last full picture|couldn(?:'|&#39;)t be completed|on hold until something is confirmed|took too long/;

async function shellHolds(d, why) {
  const page = await loadStackPage({ data: d });
  check(page.status() === 'rendered' && page.errors.length === 0, why + ': the Stack page renders (it is not blank and did not fall back): ' + page.status());
  const views = page.context().recommendation.payPeriodViews;
  check(views.some(v => v.timelineRole === 'current'), why + ': Forecast still names the current pay period');
  check(page.selectedKey() === CURRENT && page.periodKeys().includes(CURRENT), why + ': the current pay period stays on the page and is the selected one');
  check(/<h1>Budget<\/h1>/.test(page.document.__root.innerHTML), why + ': the page keeps its title');
  const wf = page.blockHtml('waterfall');
  check(wf.length > 200, why + ': the waterfall is drawn, not empty');
  for (const key of WATERFALL_ROWS) {
    check(new RegExp(`data-row="${key}"(?:(?!</li>)[^])*?<span class="n"[^>]*data-unpublished="true"></span>`).test(wf),
      `${why}: the ${key} row is kept and reads as not published, no number`);
  }
  check(/data-row="surplus"(?:(?!<\/section>)[^])*?data-unpublished="true"><\/span><span class="wf-dash" role="img" aria-label="not available">—<\/span>/.test(wf),
    why + ': Surplus after deductions reads the dash');
  check(amounts(wf).length === 0, why + ': no plan figure renders as a number in the waterfall: ' + amounts(wf).join(' '));
  const cards = page.blockHtml('cards');
  check(cards.length > 200, why + ': the cards are drawn, not empty');
  for (const tile of CARD_TILES) {
    check(new RegExp(`data-stack-card="${tile}"(?:(?!<\\/details>)[^])*?<span class="sc-f">—<\\/span>`).test(cards),
      `${why}: the ${tile} tile is kept and reads a dash`);
  }
  check(amounts(cards).length === 0, why + ': no plan figure renders as a number on the cards: ' + amounts(cards).join(' '));
  const chip = chipOf(page, CURRENT);
  check(/aria-label="not available">—</.test(chip) && amounts(chip).length === 0, why + ': the current pay period chip stays and reads a dash');
  check(amounts(page.blockHtml('credit')).length === 0, why + ': no credit figure renders as a number either');
  return page;
}

(async () => {
  console.log('1. B1: no complete refresh retained');
  const base = observed([purchase, paidLeg]);
  const b1 = Live.withoutCompleteRefresh(base);
  check(b1.liveOverlay.operatingPlan === 'unavailable', 'B1 sets the whole-plan hold');
  await shellHolds(b1, 'B1');

  console.log('2. B2: a live refresh that failed closed on a later observation date');
  {
    const d = observed([purchase, paidLeg]);
    d.liveOverlay = { ...d.liveOverlay, applied: false, operatingPlan: Live.OPERATING_PLAN_UNAVAILABLE,
      operatingPlanNote: Live.OPERATING_PLAN_UNAVAILABLE_NOTE, historicalOpeningAsOf: CURRENT, observedAsOf: AS_OF,
      note: 'Live overlay failed closed. Current plan unavailable; dated opening is stale.' };
    await shellHolds(d, 'B2');
  }

  console.log('3. B3: income reconciliation unavailable');
  {
    const d = observed([purchase, paidLeg]);
    d.plan.opening = { ...(d.plan.opening || {}), asOf: d.plan.opening?.asOf || CURRENT };
    d.plan.opening.incomeReconciliation = { asOf: d.plan.opening.asOf, status: 'unavailable',
      issues: [{ id: 'invented-pay', date: '2026-10-02', reason: 'posted-income-occurrence-unresolved' }] };
    const state = F.incomeReconciliationState(d.plan, AS_OF);
    check(state.status === 'unavailable', 'the invented early deposit makes income reconciliation unavailable');
    d.liveOverlay = { ...d.liveOverlay, operatingPlan: Live.OPERATING_PLAN_UNAVAILABLE, operatingPlanNote: state.reason };
    await shellHolds(d, 'B3');
  }

  console.log('4. Unchanged where the plan is not withheld as a whole');
  {
    // The control that makes the checks above mean something: a healthy page does print figures.
    const healthy = await loadStackPage({ data: base });
    check(healthy.status() === 'rendered' && amounts(healthy.blockHtml('waterfall')).length > 0 && amounts(healthy.blockHtml('cards')).length > 0
      && amounts(chipOf(healthy, CURRENT)).length > 0, 'a healthy world prints its figures (waterfall, cards, current chip)');
    // A card-coverage hold (a card row whose pending state is unknown) withholds only the coverage figures: the figures stay.
    const heldData = observed([purchase, ['card', 30, null, 'purchase', { is_pending: null }]]);
    const held = await loadStackPage({ data: heldData });
    check(held.context().recommendation.cardPurchaseCoverage.status === 'unavailable', 'the coverage hold is in force');
    check(held.status() === 'rendered' && amounts(held.blockHtml('waterfall')).length > 0 && amounts(held.blockHtml('cards')).length > 0,
      'a card-coverage hold keeps the page and its figures');
  }

  console.log('5. The reason is never printed, so markup in it never reaches the page');
  {
    const d = Live.withoutCompleteRefresh(base);
    d.liveOverlay.operatingPlanNote = '<img src=x onerror=alert(1)>"';
    const page = await shellHolds(d, 'markup in the reason');
    check(!/<img|onerror/.test(everything(page)), 'markup in the reason never reaches the page raw');
  }

  console.log('6. A retained last full picture is shown unchanged, with no banner (Dale, 2026-11-18; OD-025, 2026-11-19)');
  {
    // The server serves the retained last complete publication wholesale when today's refresh fails
    // (live-plan withLatestCompleteRefresh).
    const attempt = reason => ({ source: 'provider', qualified: false, checkedAt: '2026-09-21T16:30:00Z',
      attemptedAt: '2026-09-21T16:30:00Z', reason });
    const picture = Live.withLatestCompleteRefresh({ data: base, checkedAt: '2026-09-20T17:00:00Z' }, attempt('provider-unavailable'));
    const plain = await loadStackPage({ data: base });
    const shown = await loadStackPage({ data: picture });
    check(shown.status() === 'rendered' && shown.errors.length === 0, 'the retained picture renders the full page: ' + shown.status());
    check(!NO_BANNER.test(everything(shown)) && !NO_BANNER.test(updatedLine(shown)), 'no banner and no reason line on the retained picture (OD-025)');
    // The quiet "as of" line dates the view: the picture's own complete-observation instant.
    check(updatedLine(shown) === 'as of Sep 20, 10 a.m.', 'with no last sync, the quiet line dates the picture (got ' + JSON.stringify(updatedLine(shown)) + ')');
    check(updatedLine(plain) === '', 'a current page carries no such line');
    // With the bank's own last sync known, that instant dates the view instead.
    const synced = structuredClone(picture);
    synced.liveOverlay.currentPeriodActuals.lastSuccessfulSyncAt = '2026-09-19T18:30:00Z';
    const syncedPage = await loadStackPage({ data: synced });
    check(syncedPage.status() === 'rendered' && updatedLine(syncedPage) === 'as of Sep 19, 11:30 a.m.' && !NO_BANNER.test(everything(syncedPage)),
      'with a known last sync, that instant alone dates the retained picture (got ' + JSON.stringify(updatedLine(syncedPage)) + ')');
    for (const name of BLOCKS) {
      const want = amounts(plain.blockHtml(name)).sort().join(' ');
      check(want.length > 0 || name === 'credit', name + ': the publication has amounts to compare');
      check(amounts(shown.blockHtml(name)).sort().join(' ') === want && amounts(syncedPage.blockHtml(name)).sort().join(' ') === want,
        name + ': every amount is exactly the publication\'s own: nothing recomputed or mixed in');
    }
    check(shown.selectedKey() === plain.selectedKey() && amounts(chipOf(shown, CURRENT)).join() === amounts(chipOf(plain, CURRENT)).join(),
      'the same pay period is selected, with the same chip');
    // Whatever the attempt's reason, nothing about it is printed.
    for (const reason of ['<b>x</b>', 'current-plan-withheld', 'live-refresh-timeout']) {
      const page = await loadStackPage({ data: Live.withLatestCompleteRefresh({ data: base, checkedAt: '2026-09-20T17:00:00Z' }, attempt(reason)) });
      check(page.status() === 'rendered' && !NO_BANNER.test(everything(page)) && !everything(page).includes('<b>x</b>')
        && !everything(page).includes(reason), 'reason ' + JSON.stringify(reason) + ' prints no line');
    }
    // An undated picture is never shown, and the same shell can accept a later qualified render.
    const badTime = JSON.parse(JSON.stringify(picture));
    badTime.liveOverlay.retainedRefresh.observedAt = '<img src=x onerror=alert(1)>';
    const bad = await loadStackPage({ data: badTime });
    const held = page => {
      const root = page.document.__root;
      check(page.status() === 'no-recommendation' && page.errors.length === 0 && !/data-stack-retry-state/.test(root.innerHTML),
        'an undated picture does not publish and does not put the tab into terminal retry');
      check(/data-stack-refresh aria-label="Refresh"/.test(root.innerHTML)
        && root.querySelector('[data-stack-refresh-status]').textContent === 'Refresh withheld. The last refresh time is unavailable.'
        && updatedLine(page) === '', 'the normal Refresh stays available without a borrowed date');
      check(!/<img/.test(root.innerHTML) && !root.querySelector('[data-stack-cash-info]').innerHTML
        && !BLOCKS.some(name => amounts(root.querySelector('[data-stack-block="' + name + '"]').innerHTML).length),
        'no raw timestamp, balances or period figures appear');
    };
    const rerender = (page, data) => {
      vm.runInContext(`Object.assign(App.data, ${JSON.stringify(data)}); App.rerender();`, page.sandbox);
    };
    held(bad);
    rerender(shown, badTime);
    held(shown);
    for (const page of [bad, shown]) {
      rerender(page, picture);
      check(page.status() === 'rendered' && updatedLine(page) === 'as of Sep 20, 10 a.m.',
        'the next dated picture renders in the same tab, dated by its own observation');
    }
    // No retained picture (a cold restart with the provider down): the dashes of section 1 are the fallback.
    const cold = await loadStackPage({ data: Live.withoutCompleteRefresh(base) });
    check(cold.status() === 'rendered' && amounts(cold.blockHtml('waterfall')).length === 0 && cold.blockHtml('waterfall').length > 200,
      'with no picture retained, the page of dashes is the fallback');
  }

  console.log('7. A failing draw shows the page\'s own retry state, never a blank page');
  for (const [why, data] of [['a whole-plan hold', b1],
    ['a retained picture', Live.withLatestCompleteRefresh({ data: base, checkedAt: '2026-09-20T17:00:00Z' },
      { source: 'provider', qualified: false, checkedAt: '2026-09-21T16:30:00Z', attemptedAt: '2026-09-21T16:30:00Z', reason: 'provider-unavailable' })]]) {
    let reloads = 0;
    const page = await loadStackPage({ data,
      globals: { location: { pathname: '/', search: '', hash: '', href: 'http://stack-page.test/', reload() { reloads++; } } },
      Forecast: Object.assign({}, F, { recommend: (...args) => {
        if (/stack-shell\.js/.test(new Error().stack)) throw new Error('forced');
        return F.recommend(...args);
      } }) });
    const root = page.document.__root;
    check(page.status() === 'fell-back' && !!root && /data-stack-retry-state/.test(root.innerHTML) && /Retry/.test(root.innerHTML),
      why + ': a failing draw shows the retry state with its Retry button');
    root.querySelector('[data-stack-retry]').listeners.click[0]({});
    check(reloads === 1, why + ': Retry reloads the page');
    check(page.blockHtml('waterfall') === '' && page.context() === null, why + ': no stale figures are left on the page');
  }

  console.log(`\nAll Budget shell checks passed (${checks}).`);
})().catch(error => { console.error(error); process.exit(1); });
