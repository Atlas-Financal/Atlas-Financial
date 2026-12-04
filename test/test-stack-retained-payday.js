'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const Fixture = require('./fixtures/budget-surface-data');
const { provider, environment } = require('./test-server-observation-memory');
const { loadStackPage } = require('./lib/budget-page-harness');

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
function textOn(page, selector) {
  return page.document.__root.querySelector(selector).textContent;
}

test('the retained Budget crosses payday by its calendar, not by advancing the evidence', async () => {
  const canonical = Fixture.canonical();
  canonical.plan.income = canonical.plan.income.filter(row => row.id === 'payroll');
  const mock = await provider({ accountId: 731001 });
  const refresh = require('../scripts/server-live-refresh');
  const RealNow = Date.now;
  let now = BEFORE;
  Date.now = () => Date.parse(now);
  const env = () => ({ ...environment(mock.base), ATLAS_LIVE_OVERLAY_NOW: now,
    ATLAS_INVENTED_EARLY_EMPLOYER: '1',
    NODE_OPTIONS: '--require "' + path.join(__dirname, 'ledger-simulator/early-employer-picture.js') + '"' });
  try {
    mock.payload(reading(now));
    const prior = await refresh.serve(canonical, env(), { forceRefresh: true });
    assert.equal(prior.meta.asOf, OLD_END);
    assert.equal(prior.liveOverlay.operatingPlan, 'live');
    const priorPage = await render(prior);
    const old = chip(priorPage, OLD);
    assert.equal(priorPage.selectedKey(), OLD);
    assert.equal(old.current, true);
    assert.match(old.amount, /^[+−-]?\$/);
    assert.match(chip(priorPage, NEXT).amount, /^[+−-]?\$/, 'fixture distinguishes dated projection from unknown current');

    // Before midnight, neither an early matching amount nor an extra
    // receipt can move the calendar or replace the retained older amounts.
    now = '2026-08-28T06:59:59Z';
    let beforeHoldPage;
    for (const depositAmount of [2600, 127.43]) {
      mock.payload(reading(now, { depositDate: OLD_END, depositAmount }));
      const beforeHold = await refresh.serve(canonical, env(), { forceRefresh: true });
      assert.equal(beforeHold.liveOverlay.retainedRefresh.attempt.reason, 'current-plan-withheld');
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
    assert.deepEqual(chip(page, NEXT), { current: true, pressed: true, amount: '—' });
    assert.deepEqual(chip(page, OLD), { current: false, pressed: false, amount: old.amount });
    assert.equal(textOn(page, '[data-stack-updated]'), asOf);
    assert.match(textOn(page, '[data-stack-refresh-status]'), /Refresh withheld/);
    const activeIdentity = page.context().recommendation.payPeriodViews.find(view => view.start === NEXT);
    assert.deepEqual(Object.keys(activeIdentity).sort(), ['end', 'id', 'label', 'rangeLabel', 'role', 'start', 'timelineRole']);
    assert.match(page.document.__root.querySelector('[data-stack-period-head]').innerHTML, /This pay period/);
    assert.equal(page.document.__root.querySelector('[data-stack-cash-info]').hidden, true);
    assert.equal(page.sandbox.StackCredit.read(page.context()), null, 'the Credit fallback cannot acquire the old figures');
    for (const block of ['waterfall', 'cards', 'credit', 'sheet']) {
      assert.doesNotMatch(page.blockHtml(block), /\$\d|data-stack-sheet=|data-stack-credit-toggle/,
        'the new identity has no figures or item actions');
    }
    assert.equal(page.selectPeriod(OLD), OLD);
    assert.match(page.blockHtml('waterfall'), /\$2,600/);
    vm.runInContext('App.rerender()', page.sandbox);
    assert.equal(page.selectedKey(), OLD, 'an explicitly selected historical period remains selected');
    const click = page.document.__root.listeners.click[0];
    click({ target: { closest: selector => selector === '[data-stack-now]' ? {} : null } });
    assert.equal(page.selectedKey(), NEXT, 'Now navigates back to the calendared period without figures');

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
    const laterPeriod = structuredClone(held);
    laterPeriod.liveOverlay.retainedRefresh.attempt.attemptedAt = '2026-09-11T07:00:00Z';
    assert.equal((await render(laterPeriod)).selectedKey(), OLD, 'must not skip one or more periods');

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
    assert.deepEqual(chip(afterHoldPage, NEXT), { current: true, pressed: true, amount: '—' });
    assert.equal(chip(afterHoldPage, OLD).amount, old.amount);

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
