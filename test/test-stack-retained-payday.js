'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const Fixture = require('./fixtures/budget-surface-data');
const { withSimulatorCardEvidence } = require('./lib/invented-card-evidence');
const ForecastEngine = require('../public/forecast');
const { provider, environment } = require('./test-server-observation-memory');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');

const OLD = '2026-08-14', OLD_END = '2026-08-27', NEXT = '2026-08-28';
const BEFORE = '2026-08-28T06:59:58Z', MIDNIGHT = '2026-08-28T07:00:00Z';

function reading(instant, { depositDate = null, depositAmount = 0 } = {}) {
  const payload = Fixture.payload();
  payload.tags = [];
  for (const row of payload.accounts) row.updated_at = row.balance_last_update = instant;
  if (depositDate) {
    const payroll = payload.transactions.find(row => row.payee === 'Synthetic payroll');
    payload.transactions.push({ ...payroll, id: 991485, date: depositDate, amount: -depositAmount });
    payload.accounts.find(row => row.id === payroll.account_id).balance += depositAmount;
  }
  return payload;
}
async function render(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  return page;
}
function chip(page, key) {
  const rows = [...page.blockHtml('timeline').matchAll(/<button\b([^>]*? data-stack-period="([\d-]+)"[^>]*)>([\s\S]*?)<\/button>/g)];
  const row = rows.find(row => row[2] === key);
  assert.ok(row, `period ${key} is rendered`);
  return {
    current: row[1].includes(' aria-current="date"'),
    pressed: row[1].includes(' aria-pressed="true"'),
    amount: row[3].match(/\bdata-stack-chip-amount[^>]*>([^<]*)<\/span>/)?.[1],
  };
}
// RE-POINT (MIG-W2f-A; tech lead ruling 1, Dec 19, accepts the projection). OWNER QUESTION (owner decision 2, Dec 17):
// "a period with nothing observed shows the planned figure" - when the new evidence is missing Atlas shows the last known
// or planned value and must not go blank. Old expectation: the Surplus line, the NEXT chip and stackSummary.surplus were all
// withheld ("—" / null) for the calendar's current period. New expectation: they publish the plan-only Surplus, and only a
// period whose income the plan cannot name stays "—". Hand values (Surplus = income - Bills - Budget - Mortgage - Credit):
//   Aug 28 (calendar current): 2,600 - 0 - 730 - 0 - 0                     = +1,870
//   Sep 11 (later):            2,600 - 1,605 - 730 - 0 - 60 (the one card minimum, counted ONCE) = +205
//   Oct 23 (later):            2,600 - 85 - 730 - 0 - 0                    = +1,785
// Unchanged and still asserted: openingKnown=false, the opening/balance keys stay absent, the old period keeps its dated chip.
// RE-POINT (#2565; owner's decision of Dec 23, 2026, one bank reading gives one answer until a newer one comes): the last reading showed a figure
// for each of these periods while it was still to come. It keeps that figure, also when it was skipped without a reading of its own. Until then
// the skipped ones turned to dashes, and Oct 23 lost its planned pay, which the plan read for Oct 30 no longer has.
// The Bills, Budget and Credit stacks of the selected period, with the lines the plan alone schedules and no
// amount that needs the new evidence. `surplus` is the exact text after "Surplus after deductions" for that period.
function assertScheduledStacks(page, surplus, paid = '\u2014') {
  const waterfall = stripMarkup(page.blockHtml('waterfall')), cards = stripMarkup(page.blockHtml('cards'));
  const credit = stripMarkup(page.blockHtml('credit'));
  assert.match(waterfall, /Budget \$730/, 'the scheduled Budget shows');
  assert.match(cards, /Groceries/, 'the Budget lines show');
  assert.match(cards, /Savings/, 'the Savings strip shows');
  assert.match(cards, /Invented (first|second|third) club cost/, 'the savings goals are named');
  // Wording re-point (CORE1-r4 R2/R31, C8 pair): the Credit head now reads "Credit paid back / spent this pay period" over its
  // $paid / $spent pair; the old words "Credit repaid current purchases" are gone. Same head, same stack; the three scheduled
  // pages that call this helper (calendar-current, September 11 and October 23) all read it.
  assert.match(credit, /Credit paid back \/ spent this pay period/, 'the Credit stack shows');
  // RE-POINT (was /Surplus after deductions —/, 'the surplus stays unavailable'): the exact planned figure for this period.
  assert.match(waterfall, new RegExp('Surplus after deductions ' + surplus.replace(/[+$]/g, '\\$&') + '(?!\\d)'), 'the planned surplus shows: ' + surplus);
  assert.match(cards, new RegExp('Bills ' + paid.replace('$', '\\$') + ' '), 'what was paid: ' + paid);
}
function textOn(page, selector) {
  return page.document.__root.querySelector(selector).textContent;
}

test('the retained Budget crosses payday by its calendar, not by advancing the evidence', async () => {
  const canonical = Fixture.canonical();
  canonical.plan.income = canonical.plan.income.filter(row => row.id === 'payroll');
  // Invented savings goals, one inside each payday-crossing period below, so the Savings strip is on the page.
  canonical.plan.commitments = [
    ...(canonical.plan.commitments || []),
    { id: 'club-a', label: 'Invented first club cost', group: 'club', date: '2026-09-05', amount: 60, confidence: 'confirmed',
      adjustable: false, sinkingFund: true },
    { id: 'club-b', label: 'Invented second club cost', group: 'club', date: '2026-09-18', amount: 170, confidence: 'confirmed',
      adjustable: false, sinkingFund: true },
    { id: 'club-c', label: 'Invented third club cost', group: 'club', date: '2026-10-30', amount: 90, confidence: 'confirmed',
      adjustable: false, sinkingFund: true },
  ];
  canonical.plan.savingsEarmarks = { version: 1, currency: 'CAD', history: [], pools: [
    { id: 'club-pool', accountId: 'savings', label: 'Invented club pool', role: 'purpose-reserve', purpose: 'Invented club',
      goalRefs: [{ kind: 'group', id: 'club' }] },
  ], allocationPolicy: { order: 'due-date-first-combined-pool', effectiveFrom: OLD_END, source: 'Independent invented owner policy' } };
  canonical.plan.savingsPoolObservation = { asOf: OLD_END, accounts: [
    { accountId: 'savings', value: 95, currency: 'CAD', source: 'provider-observe:lunchmoney', evidenceDate: OLD_END, pendingState: 'clear' },
  ] };
  const mock = await provider({ accountId: 731001 });
  const refresh = require('../scripts/server-live-refresh');
  const RealNow = Date.now;
  let now = BEFORE;
  Date.now = () => Date.parse(now);
  const env = () => ({ ...environment(mock.base), ATLAS_LIVE_OVERLAY_NOW: now,
    ATLAS_INVENTED_EARLY_EMPLOYER: '1',
    NODE_OPTIONS: '--require "' + path.join(__dirname, 'ledger-simulator/early-employer-picture.js').split(path.sep).join('/') + '"' });
  try {
    mock.payload(reading(now));
    const prior = await refresh.serve(canonical, env(), { forceRefresh: true });
    // Card endpoint evidence goes on a copy that is only rendered, so the retained observation the server keeps is untouched.
    const priorShown = withSimulatorCardEvidence(JSON.parse(JSON.stringify(prior)), ForecastEngine);
    assert.equal(prior.meta.asOf, OLD_END);
    assert.equal(prior.liveOverlay.operatingPlan, 'live');
    const priorPage = await render(priorShown);
    const old = chip(priorPage, OLD);
    assert.equal(priorPage.selectedKey(), OLD);
    assert.equal(old.current, true);
    assert.match(old.amount, /^[+−-]?\$/);
    assert.match(chip(priorPage, NEXT).amount, /^[+−-]?\$/, 'fixture distinguishes dated projection from unknown current');

    // Before midnight, neither an early matching amount nor an extra
    // receipt can move the calendar or replace the retained older amounts.
    now = '2026-08-28T06:59:59Z';
    let beforeHoldPage;
    // CORE1 seal 1 re-point (TL ruling 4, s22; lane B): the second reading carries the same instant with a
    // different deposit, a conflicting tie, so it is refused as stale evidence before the plan check. Both
    // readings are still refused and the prior plan and amounts are kept, as before.
    for (const [depositAmount, reason] of [[2600, 'current-plan-withheld'], [127.43, 'stale-live-cash-evidence']]) {
      mock.payload(reading(now, { depositDate: OLD_END, depositAmount }));
      const beforeHold = await refresh.serve(canonical, env(), { forceRefresh: true });
      assert.equal(beforeHold.liveOverlay.retainedRefresh.attempt.reason, reason);
      assert.deepEqual(beforeHold.plan, prior.plan);
      beforeHoldPage = await render(beforeHold);
      assert.equal(beforeHoldPage.selectedKey(), OLD);
      assert.equal(chip(beforeHoldPage, OLD).amount, old.amount);
    }
    const asOf = textOn(beforeHoldPage, '[data-stack-updated]');
    assert.match(asOf, /Aug 27/);

    now = MIDNIGHT;
    mock.mode('failure');
    // The session data route serializes this worker publication as JSON.
    const held = JSON.parse(JSON.stringify(await refresh.serve(canonical, env(), { forceRefresh: true })));
    assert.equal(held.meta.asOf, OLD_END);
    const retained = held.liveOverlay.retainedRefresh;
    assert.equal(retained.attempt.qualified, false);
    assert.equal(Date.parse(retained.attempt.attemptedAt), Date.parse(MIDNIGHT));
    assert.equal(retained.asOf, OLD_END);
    assert.equal(Date.parse(retained.observedAt), Date.parse(BEFORE));
    assert.deepEqual(held.plan, prior.plan);

    const page = await render(held);
    assert.equal(page.selectedKey(), NEXT, 'calendar payday should be selected after a held refresh');
    assert.equal(page.context().data.meta.asOf, OLD_END, 'rendering does not re-date the Forecast inputs');
    // RE-POINT (owner decision 2, tech lead ruling 1): the calendar's current period chip was '—'; hand +1,870 = 2,600 - 0 - 730 - 0 - 0.
    assert.deepEqual(chip(page, NEXT), { current: true, pressed: true, amount: '+$1,870' });
    assert.deepEqual(chip(page, OLD), { current: false, pressed: false, amount: old.amount });
    assert.equal(textOn(page, '[data-stack-updated]'), asOf);
    // Owner's decision of Dec 23, 2026: no status sentence for a kept picture.
    assert.equal(textOn(page, '[data-stack-refresh-status]'), '');
    // The calendar's current period is Forecast's plan-only reading for that day: the independently scheduled lines and
    // the stacks they support are shown, and every amount that needs the new evidence stays unavailable.
    const paydayPage = await render({ ...prior, liveOverlay: { ...prior.liveOverlay, paydayViewAsOf: NEXT } });
    const paydayView = paydayPage.context().recommendation.payPeriodViews.find(view => view.start === NEXT);
    const calendarView = page.context().recommendation.payPeriodViews.find(view => view.start === NEXT);
    assert.equal(calendarView.role, 'active');
    // Owner's decision of Dec 23, 2026: the reading of the old period's last day gives the page of the payday itself, whatever day it is
    // opened. So the new period has that reading's balances, dated, and what it knows of the bills paid.
    for (const key of ['opening', 'currentBalance', 'liveCurrentBalance', 'available', 'balanceAfterDeductions', 'leftover']) {
      assert.deepEqual(JSON.parse(JSON.stringify(calendarView[key] ?? null)), JSON.parse(JSON.stringify(paydayView[key] ?? null)), key + ' as that reading gives it on the payday');
    }
    // RE-POINT (was null, 'surplus needs the new evidence'): the plan-only Surplus, hand 2,600 - 0 - 730 - 0 - 0 = 1,870 (income 2,600, Bills 0, Budget 730, Mortgage 0, Credit 0).
    assert.equal(calendarView.stackSummary.surplus.amount, 1870, 'a period with nothing observed shows the planned figure');
    assert.deepEqual(JSON.parse(JSON.stringify(calendarView.stackSummary.surplus.terms)), { income: 2600, bills: 0, household: 730, mortgage: 0, credit: 0 }, 'the plan terms are the hand terms');
    // Nothing that the payday itself withheld is released on a later day: no spending permission, no amount available now, no badge.
    assert.equal(paydayView.fromTodayFunding.status, 'unavailable', 'the payday withholds the permission: its balances are of the day before');
    assert.deepEqual(JSON.parse(JSON.stringify(calendarView.fromTodayFunding)), JSON.parse(JSON.stringify(paydayView.fromTodayFunding)), 'and so does the later day');
    assert.ok(!Number.isFinite(calendarView.fromTodayFunding.availableNow), 'nothing is available now');
    assert.equal(textOn(page, '[data-stack-payday-marker]'), textOn(paydayPage, '[data-stack-payday-marker]'), 'the same marker as on the payday');
    assert.doesNotMatch(page.blockHtml('timeline'), /stack-chip-gap/, 'no warning badge on a dated picture');
    assert.equal(calendarView.stackSummary.bills.paid, 0, 'nothing of the new period is paid in that reading');
    assert.match(page.document.__root.querySelector('[data-stack-period-head]').innerHTML, /This pay period/);
    assert.equal(page.document.__root.querySelector('[data-stack-cash-info]').hidden, false);
    assertScheduledStacks(page, '+$1,870', '$0');
    assert.equal(page.periodKeys().includes(OLD), true, 'the old period stays, dated');
    assert.equal(page.selectPeriod(OLD), OLD);
    assert.match(page.blockHtml('waterfall'), /\$2,600/);
    vm.runInContext('App.rerender()', page.sandbox);
    assert.equal(page.selectedKey(), OLD, 'an explicitly selected historical period remains selected');
    const click = page.document.__root.listeners.click[0];
    click({ target: { closest: selector => selector === '[data-stack-now]' ? {} : null } });
    assert.equal(page.selectedKey(), NEXT, 'Now navigates back to the current calendar period');

    const staleAttempt = structuredClone(held);
    staleAttempt.liveOverlay.retainedRefresh.attempt.attemptedAt = BEFORE;
    assert.equal((await render(staleAttempt)).selectedKey(), OLD, 'an attempt before the rollover cannot advance it');
    const missingAttempt = structuredClone(held);
    delete missingAttempt.liveOverlay.retainedRefresh.attempt.attemptedAt;
    assert.equal((await render(missingAttempt)).selectedKey(), OLD, 'a missing attempt timestamp cannot advance it');
    const unzonedAttempt = structuredClone(held);
    unzonedAttempt.liveOverlay.retainedRefresh.attempt.attemptedAt = '2026-08-28T17:05:00';
    assert.equal((await render(unzonedAttempt)).selectedKey(), OLD, 'an ambiguous local clock cannot advance the calendar');
    const earlierAttempt = structuredClone(held);
    earlierAttempt.liveOverlay.retainedRefresh.attempt.attemptedAt = '2026-08-28T06:58:00.000Z';
    assert.equal((await render(earlierAttempt)).selectedKey(), OLD, 'an attempt before its retained evidence cannot advance');
    // Several paydays can pass behind the refused attempt: it still opens on the calendar's current period, with the
    // last reading's own figures, and a period skipped on the way keeps the figure that reading gave it.
    // RE-POINT (owner decision 2): the period it opens on shows its planned figure when its income is available to it; `amount` is the chip text,
    // `surplusAmt` the published Surplus, `terms` the hand terms (income left out where no total prints), `text` the waterfall text.
    //   Sep 11: income 2,600 - Bills 1,605 - Budget 730 - Mortgage 0 - Credit 60 (the one minimum, counted ONCE) = +205.
    //   Oct 23: income 2,600 - Bills 85 (the one Oct 24 bill) - Budget 730 (450 + 160 + 120) - Mortgage 0 - Credit 0 = +1,785.
    //   Skipped: Aug 28 +1,870; Sep 11 +205; Sep 25 2,600 - 0 - 730 - 0 - 0 = +1,870; Oct 9 2,600 - 1,520 - 730 - 0 - 60 = +290.
    const later = (attemptedAt, expected, skipped, amount, surplusAmt, terms, text) => async () => {
      const doc = structuredClone(held);
      doc.liveOverlay.retainedRefresh.attempt.attemptedAt = attemptedAt;
      const laterPage = await render(doc);
      assert.equal(laterPage.selectedKey(), expected, 'the calendar, not the old evidence, picks the period');
      assert.deepEqual(chip(laterPage, expected), { current: true, pressed: true, amount });
      assert.equal(chip(laterPage, OLD).amount, old.amount, 'the old period keeps its dated figures');
      for (const [key, kept] of Object.entries(skipped)) {
        assert.equal(chip(priorPage, key).amount, kept, key + ': as the last reading itself showed it');
        assert.deepEqual(chip(laterPage, key), { current: false, pressed: false, amount: kept });
      }
      assert.equal(chip(priorPage, expected).amount, amount, expected + ': as the last reading itself showed it');
      const view = laterPage.context().recommendation.payPeriodViews.find(row => row.start === expected);
      assert.equal(view.openingKnown, false);
      assert.equal(view.stackSummary.surplus.amount, surplusAmt);
      assert.deepEqual(JSON.parse(JSON.stringify(view.stackSummary.surplus.terms)), terms); // JSON round trip: the page runs in a vm realm
      assert.equal(view.stackSummary.bills.paid, 0, 'nothing of that period is paid in the last reading');
      assertScheduledStacks(laterPage, text, '$0');
    };
    await later('2026-09-11T07:00:00Z', '2026-09-11', { [NEXT]: '+$1,870' }, '+$205', 205, { income: 2600, bills: 1605, household: 730, mortgage: 0, credit: 60 }, '+$205')();
    await later('2026-10-30T18:00:00Z', '2026-10-23', { [NEXT]: '+$1,870', '2026-09-11': '+$205', '2026-09-25': '+$1,870', '2026-10-09': '+$290' }, '+$1,785', 1785,
      { income: 2600, bills: 85, household: 730, mortgage: 0, credit: 0 }, '+$1,785')();

    // A provider-qualified but unresolved extra receipt in the new period
    // also advances only the calendar, not the displayed old cash.
    now = '2026-09-01T18:00:00Z';
    mock.mode('ok');
    const withExtra = reading(now, { depositDate: NEXT, depositAmount: 2600 });
    const receipt = withExtra.transactions.at(-1);
    withExtra.transactions.push({ ...receipt, id: 991486, date: '2026-09-01', amount: -127.43 });
    withExtra.accounts.find(row => row.id === receipt.account_id).balance += 127.43;
    mock.payload(withExtra);
    const afterHold = await refresh.serve(canonical, env(), { forceRefresh: true });
    assert.equal(afterHold.liveOverlay.retainedRefresh?.attempt.reason, 'current-plan-withheld');
    const afterHoldPage = await render(afterHold);
    // Owner's decision of Dec 23, 2026: the last full reading's figure stays, also while a newer one waits for its receipt to be resolved.
    assert.deepEqual(chip(afterHoldPage, NEXT), { current: true, pressed: true, amount: '+$1,870' });
    assert.equal(chip(afterHoldPage, OLD).amount, old.amount);
    assert.equal(textOn(afterHoldPage, '[data-stack-updated]'), asOf, 'under its own date, not that of the withheld reading');
    const afterHoldView = afterHoldPage.context().recommendation.payPeriodViews.find(view => view.start === NEXT);
    assert.equal(afterHoldView.fromTodayFunding.status, 'unavailable', 'nothing withheld is released');
    assert.ok(!Number.isFinite(afterHoldView.fromTodayFunding.availableNow));
    assert.doesNotMatch(afterHoldPage.blockHtml('timeline'), /stack-chip-gap/);

    mock.payload(reading(now, { depositDate: NEXT, depositAmount: 2600 }));
    const accepted = await refresh.serve(canonical, env(), { forceRefresh: true });
    assert.equal(accepted.liveOverlay.retainedRefresh, undefined);
    const acceptedPage = await render(accepted);
    assert.equal(acceptedPage.selectedKey(), NEXT);
    assert.match(acceptedPage.blockHtml('waterfall'), /\$2,600/);

    // With no retained prior, accepted and unresolved fresh reads both
    // still use Forecast's own new period; the calendar decorator adds nothing.
    const controllerPath = require.resolve('../scripts/server-live-refresh');
    const seeded = require.cache[controllerPath];
    delete require.cache[controllerPath];
    try {
      const cold = await require(controllerPath).serve(canonical, env(), { forceRefresh: true });
      assert.equal(cold.liveOverlay.retainedRefresh, undefined);
      assert.equal((await render(cold)).selectedKey(), NEXT);
      delete require.cache[controllerPath];
      mock.payload(withExtra);
      const coldHold = await require(controllerPath).serve(canonical, env(), { forceRefresh: true });
      assert.equal(coldHold.liveOverlay.retainedRefresh, undefined);
      const coldHoldPage = await render(coldHold);
      assert.equal(coldHoldPage.selectedKey(), NEXT);
      assert.deepEqual(chip(coldHoldPage, NEXT), { current: true, pressed: true, amount: '—' });
    } finally { require.cache[controllerPath] = seeded; }
  } finally { Date.now = RealNow; await mock.close(); }
});
