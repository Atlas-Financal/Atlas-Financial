'use strict';
// HTTP proof of the opt-in status-only path. All provider records, app tokens
// and canonical data are supplied by the localhost observation-memory fixture.
const assert = require('node:assert/strict');
const { isMainThread } = require('node:worker_threads');
const Fixture = require('./fixtures/budget-surface-data');
const Helpers = require('./test-server-observation-memory');
const MARKER = 23657, SCOPED = MARKER + 1;

if (!isMainThread && process.env.ATLAS_SYNTHETIC_OBSERVATION_PRELOAD === '1') {
  const Live = require('../scripts/live-plan'), apply = Live.applyForServer;
  Live.applyForServer = async (...args) => {
    const data = await apply(...args);
    if (data?.liveOverlay?.applied === true && data.plan.startingCash.breakdown[0].value === MARKER) {
      data.liveOverlay.operatingPlan = 'unavailable';
      data.liveOverlay.operatingPlanNote = 'SYNTHETIC_REASON_NOT_FOR_STATUS';
    }
    if (data?.liveOverlay?.applied === true && data.plan.startingCash.breakdown[0].value === SCOPED) {
      data.liveOverlay.scopedCardRefresh = true;
      data.refreshTrust.coverageLimits = [{ id: 'card-purchase-coverage-unconfirmed' }];
    }
    return data;
  };
}

if (isMainThread && require.main === module) (async () => {
  const mock = await Helpers.provider({ accountId: 501 });
  let site;
  try {
    site = await Helpers.atlas(mock, { preload: __filename });
    const url = site.base + '/assistant/current';
    const headers = { authorization: 'Bearer ' + Helpers.TOKEN };
    const fast = options => fetch(url + '?view=retained-status', { signal: AbortSignal.timeout(2500), ...options });
    assert.equal((await fast({ headers: { cookie: site.cookie } })).status, 401);
    assert.equal((await fast({ headers: { authorization: 'Bearer not-the-test-token' } })).status, 401);
    const beforeCold = mock.calls.length;
    const cold = await fast({ headers });
    const unavailable = { schema: 'atlas-assistant-retained-status/v1', status: 'unavailable', current: false };
    assert.equal(cold.status, 503, 'a cold process cannot invent a retained picture');
    assert.deepEqual(await cold.json(), unavailable);
    assert.equal(mock.calls.length, beforeCold, 'cold status neither fetches nor waits for the provider');

    const browser = () => Helpers.settledBrowserPage(site, true);
    const first = await browser();
    assert.equal(first.status, 200);
    const clear = await first.json();
    assert.equal(clear.liveOverlay.retainedRefresh, undefined);
    assert.equal(clear.meta.asOf, Fixture.AS_OF);
    const next = { ...Fixture.payload(), tags: [] };
    next.accounts[0].balance = MARKER;
    mock.payload(next);
    const second = await browser();
    assert.equal(second.status, 200);
    const held = await second.json();
    assert.equal(held.liveOverlay.retainedRefresh?.attempt?.reason, 'current-plan-withheld');
    const status = () => fetch(site.base + '/data.json?refresh=status', { headers: { cookie: site.cookie } });
    const heldStatus = await status();
    assert.equal(heldStatus.headers.get('X-Atlas-Refresh-Admission'), 'held-by-display');
    assert.equal(heldStatus.headers.get('X-Atlas-Observation-Qualified'), 'false');
    await heldStatus.arrayBuffer();

    mock.hold();
    const before = mock.calls.length;
    const reply = await fast({ headers });
    assert.equal(reply.status, 200, 'opt-in status responds while the provider cannot finish');
    assert.deepEqual(await reply.json(), { schema: 'atlas-assistant-retained-status/v1',
      status: 'retained-picture-available', current: false, retainedAsOf: Fixture.AS_OF,
      displayHold: 'whole-display', displayHolds: ['operating-plan-unavailable'] });
    assert.equal(mock.calls.length, before, 'no new provider work for the retained status');
    mock.release();

    const ordinary = await fetch(url, { headers });
    assert.equal(ordinary.status, 200, 'incumbent authorized packet contract is unchanged');
    assert.equal((await ordinary.json()).schema, 'atlas-assistant-packet/v1');
    next.accounts[0].balance = SCOPED;
    mock.payload(next);
    const scoped = await browser();
    assert.equal((await scoped.json()).liveOverlay.scopedCardRefresh, true);
    const scopedStatus = await status();
    assert.equal(scopedStatus.headers.get('X-Atlas-Refresh-Admission'), 'eligible-for-display');
    assert.equal(scopedStatus.headers.get('X-Atlas-Observation-Qualified'), 'true');
    await scopedStatus.arrayBuffer();
    mock.account(502);
    const other = await browser();
    assert.equal(other.status, 200);
    const refused = await fast({ headers });
    assert.equal(refused.status, 503, 'new budget identity cannot see the earlier clear picture');
    assert.deepEqual(await refused.json(), unavailable);
    console.log('assistant retained status: opt-in, scope, cold, bounded and unchanged default proofs passed');
  } finally {
    mock.release();
    await site?.close();
    await mock.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
