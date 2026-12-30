'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const Fixture = require('./fixtures/budget-surface-data');
const { provider, environment, pause } = require('./test-server-observation-memory');
const { providerPayload } = require('./ledger-simulator/early-employer-picture');
const { loadStackPage } = require('./lib/budget-page-harness');
const Pg = require('../scripts/private-period-history-postgres');
const Pictures = require('../scripts/retained-picture-store');
const Capture = require('../scripts/period-history-refresh-capture');
const Live = require('../scripts/live-plan');

async function until(predicate, label) {
  const deadline = performance.now() + 45000;
  while (!(await predicate())) {
    assert.ok(performance.now() < deadline, label);
    await pause(20);
  }
}

test('restart shows Loading until attestation, then the newest shown Budget with the card hold intact', async t => {
  const mock = await provider({ accountId: 731001 });
  const canonical = Fixture.canonical();
  const preload = require.resolve('./ledger-simulator/early-employer-picture').replace(/\\/g, '/');
  const env = { ...environment(mock.base), ATLAS_INVENTED_EARLY_EMPLOYER: '1', NODE_OPTIONS: `--require "${preload}"`,
    [Pictures.FLAG]: 'on', [Pictures.URL_ENV]: 'invented-archive-double' };
  const refreshPath = require.resolve('../scripts/server-live-refresh');
  let wholePlanHold = false;
  const freshController = () => { delete require.cache[refreshPath]; return require(refreshPath); };
  let row = null;
  t.mock.method(Capture, 'create', () => ({ offer() {} }));
  t.mock.method(Pg, 'openRetainedPicturePostgres', async () => ({
    readPicture: async () => row?.record ?? null,
    writePicture: async next => {
      if (row && Date.parse(next.checkedAt) <= Date.parse(row.checkedAt)) return 'kept-newer';
      row = next;
      return 'written';
    },
    retire: async () => {},
  }));
  t.mock.method(Date, 'now', () => Date.parse(env.ATLAS_LIVE_OVERLAY_NOW));
  const first = freshController();
  const actor = { browserActor: 'invented-budget' };
  const poll = controller => controller.servePage(canonical, env, { ...actor, refreshStatusOnly: true });
  const clock = day => { env.ATLAS_LIVE_OVERLAY_NOW = `2026-08-${day}T18:00:00.000Z`; };

  async function read(day, amount, controller = first) {
    clock(day);
    const payload = providerPayload(wholePlanHold);
    for (const account of payload.accounts) {
      account.updated_at = account.balance_last_update = `2026-08-${day}T17:55:00.000Z`;
    }
    if (amount) payload.transactions.push({ ...payload.transactions[2], id: 92010, account_id: 2001, amount,
      date: '2026-08-21', payee: 'Invented card purchase', is_pending: true, status: 'pending' });
    mock.payload(payload);
    await controller.servePage(canonical, env, { ...actor, forceRefresh: true });
    let data;
    await until(async () => {
      let running = false;
      data = await controller.servePage(canonical, env, { ...actor, refreshStatusOnly: true,
        onBackgroundRefresh() { running = true; } });
      return !running;
    }, 'the household received the new reading');
    if (!wholePlanHold) {
      assert.equal(data.meta.asOf, `2026-08-${day}`);
      assert.equal(data.liveOverlay.scopedCardRefresh === true, !!amount);
      assert.equal(data.liveOverlay.retainedRefresh, undefined);
    }
    return data;
  }

  try {
    const clear = await read(20);
    await until(() => row !== null, 'the clear picture is written');
    const prior = row;
    await read(21, 1400);
    const latest = await read(22, 1450);
    const latestAt = env.ATLAS_LIVE_OVERLAY_NOW;
    const before = await loadStackPage({ data: latest });
    const active = page => page.context().recommendation.payPeriodViews.find(view => view.role === 'active');
    assert.equal(active(before).fromTodayFunding.availableNow, null);
    assert.equal(active(before).stackSummary.surplus.amount, 550.51);
    // Wait for the real store's asynchronous writes before simulating a restart.
    await require('../scripts/period-history-session-gate').shared.afterWork();
    const savedHeld = row.record;

    const projected = await loadStackPage({ data: Live.withLatestCompleteRefresh({ data: latest, checkedAt: latestAt }, {
      source: null, qualified: false, checkedAt: null, attemptedAt: null, reason: 'current-observation-unavailable',
    }) });
    const amounts = (page, block) => page.blockHtml(block).replace(/<[^>]*>/g, ' ').match(/\$[\d,.]+|\u2014/g) || [];
    await t.test('dated projection of the shown reading preserves Budget figures and dashes', () => {
      assert.equal(projected.status(), 'rendered');
      for (const block of ['timeline', 'waterfall', 'cards', 'credit']) {
        assert.deepEqual(amounts(projected, block), amounts(before, block), block);
      }
    });

    clock(23);
    const restarted = freshController();
    mock.hold('/v2/plaid_accounts');
    const cold = await restarted.servePage(canonical, env, actor);
    assert.equal(cold.liveOverlay.retainedRefresh, undefined);
    const loading = await loadStackPage({ data: cold });
    await t.test('cold Budget has no pay period or financial blocks', () => {
      assert.equal(loading.selectedKey(), null);
      assert.equal(loading.periodKeys().length, 0);
      assert.deepEqual(loading.errors, []);
      assert.equal(loading.document.created.find(el => el.hasAttribute('data-boot-notice')).textContent, 'Loading');
      const root = loading.document.__root;
      assert.equal(root.querySelector('[data-stack-pile]').style.display, 'none');
      for (const block of ['timeline', 'waterfall', 'cards', 'credit']) {
        assert.equal(root.querySelector(`[data-stack-block="${block}"]`).innerHTML, '');
      }
    });
    let restored;
    await until(async () => {
      restored = await poll(restarted);
      return !!restored.liveOverlay.retainedRefresh;
    }, 'the attested picture is shown while other provider reads are stalled');
    await t.test('the newest shown picture is restored with its own date, Surplus and dash', async () => {
      assert.equal(Pictures.decode(prior.record).checkedAt, prior.checkedAt, 'the original saved record is still readable');
      assert.equal(restored.liveOverlay.retainedRefresh.observedAt, latestAt);
      assert.equal(restored.liveOverlay.retainedRefresh.asOf, '2026-08-22');
      assert.equal(restored.meta.asOf, latest.meta.asOf);
      assert.equal(restored.liveOverlay.scopedCardRefresh, true);
      assert.deepEqual(restored.liveOverlay.currentPeriodActuals, latest.liveOverlay.currentPeriodActuals);
      const after = await loadStackPage({ data: restored });
      assert.equal(after.status(), 'rendered');
      assert.equal(after.selectedKey(), before.selectedKey());
      assert.equal(active(after).fromTodayFunding.availableNow, null);
      assert.equal(active(after).stackSummary.surplus.amount, active(before).stackSummary.surplus.amount);
      for (const block of ['timeline', 'waterfall', 'cards', 'credit']) {
        assert.deepEqual(amounts(after, block), amounts(before, block), block);
      }
      assert.ok(await loading.refreshInPlace(latest, { running: restored, inspect() {
        assert.equal(loading.context().data.liveOverlay.retainedRefresh?.observedAt, latestAt);
        assert.equal(loading.selectedKey(), before.selectedKey());
        assert.equal(active(loading).fromTodayFunding.availableNow, null);
      } }));
    });

    mock.mode('laterFailure');
    mock.release();
    await until(async () => {
      let running = false;
      await restarted.servePage(canonical, env, { ...actor, refreshStatusOnly: true,
        onBackgroundRefresh() { running = true; } });
      return !running;
    }, 'the stalled boot refresh is over');
    mock.mode('ok');
    const freshHeld = await read(24, 1460, restarted);
    const history = data => Object.fromEntries(['readings', 'reviews', 'reads']
      .map(key => [key, data.liveOverlay.closedPeriods?.[key]]));
    await t.test('the first fresh scoped reading still shows finished-period history', () => {
      assert.ok(history(latest).reads.length > 0, 'the control has prior reads');
      assert.deepEqual(history(freshHeld), history(latest));
    });

    wholePlanHold = true;
    const whole = await read(25, 1470, restarted);
    wholePlanHold = false;
    await t.test('a whole-plan hold still falls back to the older clear picture', async () => {
      assert.equal(whole.liveOverlay.retainedRefresh?.observedAt, prior.checkedAt);
      assert.equal(whole.meta.asOf, clear.meta.asOf);
      const earlier = await loadStackPage({ data: clear });
      const fallback = await loadStackPage({ data: whole });
      assert.equal(active(fallback).stackSummary.surplus.amount, active(earlier).stackSummary.surplus.amount);
    });

    const payday = await read(28, 1470, restarted);
    await t.test('finished-period history survives the next payday', () => {
      assert.deepEqual(history(payday), history(latest));
      assert.ok(payday.liveOverlay.closedPeriods.purchaseChecks.length > 0);
    });

    await t.test('archive reads use the clear evidence and reject a damaged fallback', async () => {
      const shared = await Pictures.readShared(env, async () => ({ readPicture: async () => savedHeld, retire: async () => {} }));
      assert.equal(shared.checkedAt, prior.checkedAt);
      assert.equal(shared.data.liveOverlay.scopedCardRefresh === true, false);
      const damaged = JSON.parse(savedHeld);
      damaged.fallback.digest = '0'.repeat(64);
      assert.equal(Pictures.decode(JSON.stringify(damaged)), null);
    });
  } finally {
    mock.release();
    await mock.close();
    await require('../scripts/period-history-session-gate').shared.afterWork();
    delete require.cache[refreshPath];
  }
});
