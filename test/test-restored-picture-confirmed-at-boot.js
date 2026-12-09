'use strict';
/* #2242 option B (owner decision, Dale, 2026-12-06): a last good picture restored after a restart is shown as soon as the
 * refresh's OWN /me read has confirmed the household, instead of only at the end of a refresh that takes about a minute.
 * Invented data only; the provider is a local test double that answers /me and then stalls, the database is a test double.
 *
 *   1. unit: confirmRestored acts only on a picture still waiting to be confirmed; the same account confirms, a different
 *      one drops it for good, a malformed account id does nothing, and with nothing pending nothing changes
 *   2. the real refresh controller after a restart (boot warm-up shape), /me answered and every other read stalled:
 *        a. same household: the page is served the saved picture, dated by its own read, never as current
 *        b. a different household: the picture is dropped and the cold shell stays
 *        c. /me failing: nothing confirms, the cold shell stays
 *        d. once the live data arrives it is exactly the live document a restart without any saved picture produces
 * `node test/test-restored-picture-confirmed-at-boot.js`
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const Fixture = require('./fixtures/budget-surface-data');
const Memory = require('./../scripts/server-observation-memory');
const Pg = require('./../scripts/private-period-history-postgres');
const Pictures = require('./../scripts/retained-picture-store');
const { provider, environment, CLOCK, until } = require('./test-server-observation-memory');
const { providerPayload } = require('./ledger-simulator/early-employer-picture');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };
const CONTEXT = { accountMap: { invented: true }, categoryMapping: [] };
const evidence = { schema: Memory.SCHEMA, payload: { ...Fixture.payload(), tags: [] } };
const display = (accountId = '7') => ({ context: CONTEXT, householdAccountId: accountId, lastBudgetAccountId: accountId,
  credentialSource: 'env', checkedAt: evidence.payload.fetchedAt, data: Fixture.served() });

console.log('1. confirmRestored on the observation memory');
{
  const make = () => {
    const memory = Memory.create();
    memory.publish('k', evidence, display('7'));
    const saved = memory.exportClear();
    const restarted = Memory.create();
    assert.ok(restarted.restoreClear(saved));
    return restarted;
  };
  let m = make();
  ok(m.readClearDisplay(CONTEXT) === null, 'a restored picture is not served before any confirmation');
  ok(m.confirmRestored('7') === true && m.readClearDisplay(CONTEXT) !== null, 'the same household confirms it: it is served');
  ok(m.confirmRestored('7') === false, 'a second confirmation changes nothing');
  m = make();
  ok(m.confirmRestored('8') === false && m.readClearDisplay(CONTEXT) === null && !m.holdsPicture(), 'a different household drops it for good');
  m = make();
  ok(m.confirmRestored('not-a-number') === false && m.confirmRestored(7) === false && m.confirmRestored(null) === false
    && m.readClearDisplay(CONTEXT) === null && m.holdsPicture(), 'a malformed account id changes nothing: the picture stays unconfirmed');
  const fresh = Memory.create();
  fresh.publish('k', evidence, display('7'));
  ok(fresh.confirmRestored('8') === false && fresh.holdsPicture(), 'with nothing pending, confirmRestored changes nothing (a live picture is untouched)');
}

const refreshPath = require.resolve('./../scripts/server-live-refresh');
const fixturePath = require.resolve('./ledger-simulator/early-employer-picture');
const savedRefresh = require.cache[refreshPath];
const savedClock = Date.now;
const savedOpen = Pg.openRetainedPicturePostgres;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const quietLog = console.log;

(async () => {
  const mock = await provider({ accountId: 731001 });
  const canonical = Fixture.canonical();
  canonical.debts.find(debt => debt.id === 'travelvisa').evidenceDate = Fixture.AS_OF;
  canonical.plan.income = canonical.plan.income.filter(row => row.id === 'payroll');
  Date.now = () => Date.parse(CLOCK);
  const env = { ...environment(mock.base), ATLAS_INVENTED_EARLY_EMPLOYER: '1',
    NODE_OPTIONS: '--require "' + fixturePath.replace(/\\/g, '/') + '"',
    [Pictures.FLAG]: 'on', [Pictures.URL_ENV]: 'postgresql://invented@db.invalid/neondb' };
  const database = { row: null, reads: 0 };
  Pg.openRetainedPicturePostgres = async () => ({
    readPicture: async () => { database.reads++; return database.row ? database.row.record : null; },
    writePicture: async ({ checkedAt, record }) => { database.row = { checkedAt, record }; return 'written'; },
    retire: async () => {},
  });
  const freshController = () => { delete require.cache[refreshPath]; return require(refreshPath); };
  const shellOf = data => data.liveOverlay.operatingPlan === 'unavailable' && !data.liveOverlay.retainedRefresh;
  const page = (controller, state) => controller.servePage(canonical, env, { browserPage: true, preferObservation: true,
    browserActor: 'invented-session', onServedPath: p => { state.path = p; } });

  try {
    console.log('2. the real refresh controller after a restart');
    // A good read in a first process: the saved picture is written to the (double) database.
    mock.payload(providerPayload(false));
    const first = freshController();
    const prior = await first.serve(canonical, env, { forceRefresh: true });
    ok(prior.liveOverlay.operatingPlan === 'live', 'the first process publishes a live picture');
    await until(() => database.row !== null, 'the good picture is saved');
    ok(database.row !== null, 'it is saved for the next start');
    const savedAt = database.row.checkedAt;

    // Baseline: the same restart with no saved picture at all, run to completion (what live data looks like today).
    const savedRow = database.row;
    database.row = null;
    const baseline = await freshController().serve(canonical, env, { preferObservation: true });
    ok(baseline.liveOverlay.operatingPlan === 'live', 'baseline: a restart with no saved picture ends in live data');
    database.row = savedRow;

    // a. same household
    {
      mock.hold('/v2/plaid_accounts');
      const calls = mock.calls.length;
      const restarted = freshController();
      let settled = false;
      const warm = restarted.serve(canonical, env, { preferObservation: true }).then(() => { settled = true; }, () => { settled = true; });
      await until(() => mock.calls.slice(calls).includes('/v2/me'), "the refresh's own /me read ran");
      const state = {};
      let served = null;
      await until(async () => { served = await page(restarted, state); return state.path === 'retained'; }, 'the saved picture is served while the refresh runs');
      ok(settled === false, 'the refresh is still running (every other read is stalled)');
      ok(served.liveOverlay.retainedRefresh && served.liveOverlay.retainedRefresh.observedAt === savedAt,
        'the page is served the saved picture, dated by its own read', String(served.liveOverlay.retainedRefresh && served.liveOverlay.retainedRefresh.observedAt));
      ok(served.liveOverlay.operatingPlan !== 'unavailable' && JSON.stringify(served.plan) === JSON.stringify(prior.plan),
        'it is the saved plan, not the cold shell');
      ok(served.liveOverlay.applied !== undefined && !!served.liveOverlay.retainedRefresh && served.liveOverlay.retainedRefresh.attempt?.source !== 'provider-current',
        'it is the retained display (dated, with its attempt), never a current read');
      // d. the live data that follows is the live document a restart with no saved picture produces
      mock.release();
      await warm;
      const live = await restarted.serve(canonical, env, { preferObservation: true });
      ok(live.liveOverlay.operatingPlan === 'live' && !live.liveOverlay.retainedRefresh, 'then live data arrives and replaces it');
      ok(JSON.stringify(live.plan) === JSON.stringify(baseline.plan) && live.meta.asOf === baseline.meta.asOf
        && JSON.stringify(live.liveOverlay.currentPeriodActuals) === JSON.stringify(baseline.liveOverlay.currentPeriodActuals),
        'the live document equals the one a restart without any saved picture produces');
    }

    // b. a different household
    {
      mock.account(990000); mock.hold('/v2/plaid_accounts');
      const calls = mock.calls.length, reads = database.reads;
      const restarted = freshController();
      restarted.serve(canonical, env, { preferObservation: true }).catch(() => {});
      await until(() => mock.calls.slice(calls).includes('/v2/me'), "the refresh's /me read ran");
      ok(database.reads === reads + 1 && database.row !== null, 'control: the saved picture was read from the database for this restart (it was there to be shown)');
      await pause(300);
      const state = {};
      const served = await page(restarted, state);
      ok(state.path === 'canonical' && shellOf(served), 'a different household: the cold shell stays, the saved picture is not shown (the same sequence with the right household, case a, serves it)');
      await pause(100);
      const again = await page(restarted, {});
      ok(shellOf(again), 'and it stays dropped on the next request');
      mock.release(); mock.account(731001);
      await pause(50);
    }

    // c. /me fails
    {
      mock.mode('failure');
      const calls = mock.calls.length, reads = database.reads;
      const restarted = freshController();
      restarted.serve(canonical, env, { preferObservation: true }).catch(() => {});
      await until(() => mock.calls.slice(calls).includes('/v2/me'), "the refresh's /me read ran and failed");
      ok(database.reads === reads + 1 && database.row !== null, 'control: the saved picture was read from the database for this restart');
      await pause(300);
      const state = {};
      const served = await page(restarted, state);
      ok(shellOf(served), '/me failing: nothing confirms the household, the cold shell stays');
      mock.mode('ok');
    }

    // e. transient archive unavailability at boot (e.g. rolling-deploy CONNECTION LIMIT 1)
    // recovers while the live refresh is still running, using the refresh's own /me proof.
    {
      mock.hold('/v2/plaid_accounts');
      let opens = 0;
      const priorOpen = Pg.openRetainedPicturePostgres;
      Pg.openRetainedPicturePostgres = async () => {
        opens++;
        if (opens === 1) {
          const e = new Error('history-store-unavailable');
          e.code = 'history-store-unavailable';
          throw e;
        }
        return priorOpen();
      };
      const calls = mock.calls.length;
      const restarted = freshController();
      let settled = false;
      const warm = restarted.serve(canonical, env, { preferObservation: true }).then(() => { settled = true; }, () => { settled = true; });
      try {
        await until(() => mock.calls.slice(calls).includes('/v2/me'), "the refresh's own /me read ran after initial archive error");
        const coldState = {};
        const cold = await page(restarted, coldState);
        ok(coldState.path === 'canonical' && shellOf(cold), 'cold shell shows while archive retry is pending');
        const state = {};
        let served = null;
        await until(async () => { served = await page(restarted, state); return state.path === 'retained'; },
          'after transient boot archive failure, bounded retry serves the confirmed saved picture while refresh runs');
        ok(settled === false, 'the live refresh is still running when the recovered saved picture appears');
        ok(opens === 2, 'archive recovered on the bounded boot retry');
        ok(served.liveOverlay.retainedRefresh && served.liveOverlay.retainedRefresh.observedAt === savedAt,
          'recovered saved picture keeps its own read date');
        ok(JSON.stringify(served.plan) === JSON.stringify(prior.plan), 'recovered saved picture matches the saved plan');
        mock.release();
        await warm;
      } finally {
        Pg.openRetainedPicturePostgres = priorOpen;
        mock.release();
      }
    }
    console.log('\n' + checks + ' checks passed');
  } finally {
    Date.now = savedClock;
    Pg.openRetainedPicturePostgres = savedOpen;
    if (savedRefresh) require.cache[refreshPath] = savedRefresh; else delete require.cache[refreshPath];
    mock.release();
    await mock.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
