'use strict';

// Invented authenticated page/worker proof. A data view already admitted by
// synchronous serve() must not disappear when the browser follows that same
// read asynchronously. It is still not a qualified publication. The signed-in
// household page keeps it, dated, on every later opening; a login whose browser
// signed out gets nothing from it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isMainThread } = require('node:worker_threads');
const Helpers = require('../test-server-observation-memory');
const Fixture = require('../fixtures/budget-surface-data');
const { loadStackPage } = require('../lib/budget-page-harness');

function inventedFiles() {
  const root = path.resolve(__dirname, '../..'), read = fs.readFileSync;
  const files = new Map([
    [path.join(root, 'docs/connectivity/transaction-identity.json'), JSON.stringify(Fixture.identity)],
    [path.join(root, 'public/periods.json'), '{"monthly":[]}'],
  ]);
  fs.readFileSync = (file, ...args) => {
    const text = typeof file === 'string' ? files.get(path.resolve(file)) : undefined;
    return text === undefined ? read.call(fs, file, ...args) : args[0] ? text : Buffer.from(text);
  };
  return () => { fs.readFileSync = read; };
}
if (!isMainThread || process.env.ATLAS_SYNTHETIC_OBSERVATION_PRELOAD === '1') inventedFiles();

const PAYDAY = '2026-08-14';
const STALE_DATE = '2026-08-18';
const coldPlan = () => {
  const canonical = Fixture.canonical();
  canonical.meta.asOf = '2026-08-10';
  return canonical;
};
const stalePayload = () => {
  const payload = { ...Fixture.payload(), tags: [] };
  const at = STALE_DATE + 'T17:55:00.000Z';
  payload.accounts = payload.accounts.map(row => ({ ...row, balance_last_update: at, updated_at: at }));
  // Independent groceries have real evidence, but no card can be assigned
  // this invented remittance. Dependent Credit and Surplus must stay unknown.
  payload.categories.push({ id: 21, name: 'Credit Card Payment', is_income: false, exclude_from_totals: true });
  payload.transactions.push({ id: 92997, account_id: 1001, date: '2026-08-17', amount: 71, currency: 'cad',
    payee: 'Invented unmatched card transfer', category_id: 21, is_pending: false, status: 'reviewed' });
  return payload;
};
const currentPayload = () => ({ ...Fixture.payload(), tags: [] });
const request = (site, suffix = '', cookie = site.cookie) =>
  fetch(site.base + '/data.json' + suffix, { headers: { cookie } });

async function settled(get) {
  let response, data;
  await Helpers.until(async () => {
    response = await get('?refresh=status');
    data = await response.json();
    return response.ok && response.headers.get('X-Atlas-Refresh-State') !== 'running';
  }, 'invented browser worker settled');
  return { response, data };
}
function unavailable({ response, data }) {
  assert.notEqual(response.headers.get('X-Atlas-Refresh-State'), 'display-only');
  assert.notEqual(response.headers.get('X-Atlas-Observation-Qualified'), 'true');
  assert.equal(data.liveOverlay.applied, false);
  assert.equal(data.liveOverlay.operatingPlan, 'unavailable');
}
// The kept dated view, on any signed-in opening: its own date, never current, the same hand figures and no permission.
async function datedView({ response, data }, state = 'settled') {
  assert.equal(response.headers.get('X-Atlas-Refresh-State') === 'running', state === 'running');
  assert.notEqual(response.headers.get('X-Atlas-Refresh-State'), 'display-only', 'not the one browser delivery');
  assert.equal(response.headers.get('X-Atlas-Observation-Qualified'), 'false');
  assert.equal(data.liveOverlay.applied, true);
  assert.equal(data.meta.asOf, STALE_DATE);
  assert.equal(data.liveOverlay.retainedRefresh.attempt.qualified, false);
  assert.equal(data.liveOverlay.retainedRefresh.attempt.reason, 'stale-live-cash-evidence');
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  const { recommendation } = page.context();
  const view = recommendation.payPeriodViews.find(p => p.start === PAYDAY);
  assert.equal(view.stackSummary.surplus.amount, 1584, 'the same hand-worked Surplus as in evidenceDay');
  assert.equal(view.householdBudget.find(row => row.id === 'groceries').spent, 212.40);
  assert.deepEqual([view.fromTodayFunding.availableNow, view.paydaySweep, recommendation.currentPeriodAction.weeklyCap,
    recommendation.currentPeriodAction.spendPermission], [null, null, null, null], 'the dated view grants no spending permission');
}
function delivered({ response, data }) {
  assert.equal(response.headers.get('X-Atlas-Refresh-State'), 'display-only',
    'the authenticated caller can read its already admitted display-only result');
  assert.equal(response.headers.get('X-Atlas-Observation-Qualified'), 'false');
  assert.equal(data.liveOverlay.applied, true);
  return data;
}
async function signIn(site) {
  const x = await fetch(site.base + '/login', { method: 'POST', redirect: 'manual',
    body: new URLSearchParams({ password: Helpers.PASS }) });
  assert.equal(x.status, 302);
  return x.headers.get('set-cookie').split(';')[0];
}

async function evidenceDay() {
  const provider = await Helpers.provider({ accountId: 501 });
  let site;
  try {
    provider.payload(stalePayload());
    provider.hold();
    site = await Helpers.atlas(provider, { canonical: coldPlan(), preload: __filename });
    const get = (q, cookie) => request(site, q, cookie);
    const open = (cookie = site.cookie) => loadStackPage({ data: coldPlan(), periods: { monthly: [] }, globals: {
      fetch: (url, opts) => String(url).startsWith('/data.json')
        ? fetch(site.base + String(url), { headers: { cookie }, signal: opts?.signal })
        : Promise.resolve(new Response(JSON.stringify({ monthly: [] }))),
    } });
    const [page, manual] = await Promise.all([open(), open()]);
    const loading = tab => tab.document.created.some(node => node.hasAttribute('data-boot-notice') && node.textContent === 'Loading');
    await Helpers.until(() => provider.calls.includes('/v2/me') && loading(page) && loading(manual),
      'cold pages share their browser worker');
    for (const tab of [page, manual]) {
      assert.deepEqual(tab.errors, []);
      assert.equal(tab.selectedKey(), null, 'the cold canonical date has no visible period while loading');
      assert.deepEqual(tab.periodKeys(), []);
      assert.equal(tab.document.__root.querySelector('[data-stack-pile]').style.display, 'none');
      assert.equal(tab.document.__root.querySelector('[data-stack-now]').hidden, true);
    }
    const pending = await get('?refresh=status');
    assert.equal(pending.headers.get('X-Atlas-Refresh-State'), 'running');
    assert.equal((await pending.json()).liveOverlay.applied, false);
    provider.release();
    const aged = delivered(await settled(get));
    assert.equal(aged.meta.asOf, STALE_DATE);
    assert.equal(aged.liveOverlay.retainedRefresh.attempt.reason, 'stale-live-cash-evidence');
    await Helpers.until(() => page.context()?.data?.liveOverlay?.applied === true,
      'actual app status poll renders the admitted Budget view');
    assert.equal(page.context().recommendation.payPeriodViews.find(row => row.role === 'active')?.start, PAYDAY);
    assert.equal(page.selectedKey(), PAYDAY, 'the viewer following Now moves to the first admitted active cycle');
    await Helpers.until(() => manual.context()?.data?.liveOverlay?.applied === true, 'the other tab also receives the result');
    assert.equal(manual.selectedKey(), PAYDAY, 'the other cold tab also starts on the admitted period');
    assert.equal(page.context().data.liveOverlay.retainedRefresh.attempt.qualified, false);
    const view = page.context().recommendation.payPeriodViews.find(p => p.start === PAYDAY);
    assert.equal(view.householdBudget.find(row => row.id === 'groceries').spent, 212.40,
      'the independent dated Grocery debit survives the actual client handoff');
    // Amendment 3.3 item 1 (Surplus always shows a number when income, bills and budget are known), item 2 (an unidentified
    // posted card payment counts against Surplus once, in full) and 3.7/3.1-3 (card minimum kept reserved). Independent hand
    // arithmetic from the invented fixture: income 2600 + 1450 = 4050; bills 1400 + 120 + 85 = 1605; card minimum 60;
    // budget pots max(450 + 160 + 120, spent 444.49) = 730; the unidentified Aug 17 card payment 71, once:
    // 4050 - 1605 - 60 - 730 - 71 = 1584 (low, never high).
    assert.equal(view.stackSummary.surplus.amount, 4050 - 1605 - 60 - 730 - 71);
    assert.equal(view.stackSummary.surplus.amount, 1584, 'Surplus shows the exact number, counting the unidentified payment once');
    assert.equal(view.stackSummary.surplus.unassignedPayments, 71);
    // Amendment 3.3 item 4: Surplus appearing grants no spending permission. Available now, the payday sweep and the
    // weekly cap / spend permission stay withheld.
    assert.equal(view.fromTodayFunding.availableNow, null, 'available now stays withheld');
    assert.equal(view.paydaySweep, null, 'the payday sweep stays withheld');
    assert.equal(page.context().recommendation.currentPeriodAction.weeklyCap, null, 'the weekly cap stays withheld');
    assert.equal(page.context().recommendation.currentPeriodAction.spendPermission, null, 'no spending permission');

    // Another signed-in browser of the household, and an ordinary open, get the kept dated view. Without a login: nothing.
    const other = await signIn(site);
    assert.notEqual(other, site.cookie);
    const cross = await get('?refresh=status', other);
    await datedView({ response: cross, data: await cross.json() });
    for (const cookie of [site.cookie, other]) {
      const ordinary = await get('', cookie);
      await datedView({ response: ordinary, data: await ordinary.json() });
    }
    for (const q of ['', '?refresh=status']) assert.equal((await get(q, 'none=1')).status, 401, 'no login gets no view');

    // Signing out ends this result and the kept dated view for that login, even if the old signed login is
    // presented again. The other browser keeps it.
    const logout = await fetch(site.base + '/logout', { method: 'POST', redirect: 'manual', headers: { cookie: site.cookie } });
    assert.equal(logout.status, 302);
    const oldLoginGetsNothing = async () => {
      for (const q of ['?refresh=status', '']) {
        const signedOut = await get(q);
        if (signedOut.ok) unavailable({ response: signedOut, data: await signedOut.json() });
        else assert.equal(signedOut.status, 401);
      }
    };
    await oldLoginGetsNothing();
    const stays = await get('', other);
    await datedView({ response: stays, data: await stays.json() });
    const again = await get('', await signIn(site));
    await datedView({ response: again, data: await again.json() });

    // A forced new check cannot use the prior delivery, including if the provider now refuses. The page keeps the
    // dated view, never as current, and the signed-out login still gets nothing.
    provider.mode('failure');
    provider.hold();
    const force = await get('?refresh=force', other);
    assert.equal(force.status, 202);
    assert.equal(force.headers.get('X-Atlas-Refresh-State'), 'running');
    await datedView({ response: force, data: await force.json() }, 'running');
    provider.release();
    await datedView(await settled(q => get(q, other)));
    await oldLoginGetsNothing();

    provider.mode('ok');
    provider.payload(currentPayload());
    const choosing = await open(other);
    await Helpers.until(() => choosing.context()?.data?.liveOverlay?.retainedRefresh, 'the signed-in tab has the kept view');
    const chosen = '2026-08-28';
    assert.equal(choosing.selectPeriod(chosen), chosen, 'the viewer selects a different visible period');
    const refresh = choosing.document.created.find(node => node.hasAttribute('data-manual-refresh'));
    assert.ok(refresh?.listeners.click?.length);
    refresh.listeners.click.forEach(fn => fn());
    await Helpers.until(() => choosing.context()?.data?.liveOverlay?.applied === true
      && !choosing.context()?.data?.liveOverlay?.retainedRefresh, 'the fresh result is installed in the choosing tab');
    assert.equal(choosing.selectedKey(), chosen, 'the viewer who chose a period stays there');
    const current = await settled(q => get(q, other));
    assert.equal(current.response.headers.get('X-Atlas-Observation-Qualified'), 'true');
    assert.notEqual(current.response.headers.get('X-Atlas-Refresh-State'), 'display-only');
    assert.equal(current.data.liveOverlay.applied, true);
    assert.equal(current.data.liveOverlay.retainedRefresh, undefined);
  } finally {
    provider.release();
    await site?.close();
    await provider.close();
  }
}

async function heldRow() {
  const provider = await Helpers.provider({ accountId: 502 });
  let site;
  try {
    const payload = currentPayload();
    payload.transactions.push({ ...payload.transactions[2], id: 92999, amount: 'unavailable' });
    provider.payload(payload);
    site = await Helpers.atlas(provider, { canonical: coldPlan(), preload: __filename });
    const get = q => request(site, q);
    const start = await get('?refresh=force');
    assert.equal(start.status, 202);
    await start.arrayBuffer();
    const partial = delivered(await settled(get));
    const actuals = partial.liveOverlay.currentPeriodActuals;
    assert.equal(actuals.transactionCoverage, 'incomplete');
    assert.equal(actuals.coverageExceptCategories, true);
    const page = await loadStackPage({ data: partial, periods: { monthly: [] } });
    const view = page.context().recommendation.payPeriodViews.find(p => p.start === PAYDAY);
    assert.equal(view.householdBudget.find(row => row.id === 'groceries').spent, null);
    assert.ok(view.householdBudget.some(row => row.id !== 'groceries' && row.spent > 0),
      'unaffected categories are still visible');
    assert.equal(view.stackSummary.surplus.amount, null, 'there is still no complete budget total');
  } finally {
    await site?.close();
    await provider.close();
  }
}

async function invalidation() {
  const provider = await Helpers.provider({ accountId: 503 });
  const file = require.resolve('../../scripts/server-live-refresh');
  const old = require.cache[file], restoreFiles = inventedFiles();
  delete require.cache[file];
  const Refresh = require(file);
  const realNow = Date.now;
  let now = Date.parse(Helpers.CLOCK);
  Date.now = () => now;
  const canonical = coldPlan(), env = { ...Helpers.environment(provider.base),
    NODE_OPTIONS: '--require "' + __filename.replace(/\\/g, '/') + '"' };
  function read(status) {
    let running = false, check;
    const data = Refresh.servePage(canonical, env, { refreshStatusOnly: status, forceRefresh: !status,
      browserActor: 'invented-test-actor', onBackgroundRefresh: () => { running = true; }, onCheck: value => { check = value; } });
    return { data, running, check };
  }
  try {
    provider.payload(stalePayload());
    const admitted = await Refresh.serve(structuredClone(canonical), env, { forceRefresh: true });
    assert.equal(admitted.liveOverlay.retainedRefresh.attempt.reason, 'stale-live-cash-evidence');
    assert.equal(read(false).running, true);
    await Helpers.until(() => typeof read(true).check?.displayWitness === 'function', 'a display-only result is available');
    const delivery = read(true);
    assert.deepEqual(delivery.data, admitted, 'the status transport passes the same display already admitted by synchronous serve');
    const witness = delivery.check.displayWitness;
    assert.equal(witness(), true);
    now += 20000;
    assert.equal(witness(), false, 'even an already-read delivery cannot publish after expiry');
    const expired = read(true);
    // The delivery is over; what stands now is the kept dated view: the same reading, marked as kept.
    const keptOnly = ({ data, check }) => {
      assert.equal(check?.displayWitness, undefined);
      assert.deepEqual([check?.qualified, check?.retained], [false, true], 'kept, never current');
      assert.deepEqual([data.meta.asOf, data.liveOverlay.retainedRefresh.observedAt, data.liveOverlay.retainedRefresh.attempt.qualified],
        [STALE_DATE, admitted.liveOverlay.retainedRefresh.observedAt, false]);
    };
    keptOnly(expired);

    provider.payload(currentPayload()); // a late answer would show itself by its newer day
    provider.hold();
    const calls = provider.calls.length;
    assert.equal(read(false).running, true);
    await Helpers.until(() => provider.calls.length > calls, 'the new worker is waiting');
    await Refresh.withProviderWrite(async () => {
      const cancelled = read(true);
      keptOnly(cancelled);
      provider.release();
    });
    await Helpers.until(() => !read(true).running, 'the invalidated worker exits');
    keptOnly(read(true)); // a late answer cannot cross a provider write
  } finally {
    Date.now = realNow;
    restoreFiles();
    if (old) require.cache[file] = old;
    else delete require.cache[file];
    provider.release();
    await provider.close();
  }
}

async function proveBrowserDisplayOnlyRefresh() {
  await evidenceDay();
  await heldRow();
  await invalidation();
}

module.exports = { proveBrowserDisplayOnlyRefresh };
