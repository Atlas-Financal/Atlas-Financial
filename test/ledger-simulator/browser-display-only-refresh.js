'use strict';

// Invented authenticated page/worker proof. A data view already admitted by
// synchronous serve() must not disappear when the browser follows that same
// read asynchronously. It is still not a qualified or retained publication.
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
    const open = () => loadStackPage({ data: coldPlan(), periods: { monthly: [] }, globals: {
      fetch: (url, opts) => String(url).startsWith('/data.json')
        ? fetch(site.base + String(url), { headers: { cookie: site.cookie }, signal: opts?.signal })
        : Promise.resolve(new Response(JSON.stringify({ monthly: [] }))),
    } });
    const [page, manual] = await Promise.all([open(), open()]);
    await Helpers.until(() => provider.calls.includes('/v2/me') && page.status() === 'rendered'
      && manual.status() === 'rendered', 'cold pages share their browser worker');
    const chosen = '2026-08-28';
    assert.equal(manual.selectPeriod(chosen), chosen, 'a second tab explicitly selects a different period');
    assert.equal(page.selectedKey(), '2026-07-31', 'cold boot initially has only its dated canonical plan');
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
    assert.equal(manual.selectedKey(), chosen, 'the viewer who chose a period stays there');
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

    // A signed-in household browser gets only its own in-flight result.
    // An ordinary open is not an observation replay or last-complete read.
    const other = await signIn(site);
    assert.notEqual(other, site.cookie);
    const cross = await get('?refresh=status', other);
    unavailable({ response: cross, data: await cross.json() });
    const ordinary = await get('');
    unavailable({ response: ordinary, data: await ordinary.json() });

    // Signing out clears this result even if the old signed login is
    // presented again. Signout does not make last-complete/replay evidence.
    const logout = await fetch(site.base + '/logout', { method: 'POST', redirect: 'manual', headers: { cookie: site.cookie } });
    assert.equal(logout.status, 302);
    const signedOut = await get('?refresh=status');
    if (signedOut.ok) unavailable({ response: signedOut, data: await signedOut.json() });
    else assert.equal(signedOut.status, 401);

    // A forced new check cannot use the prior delivery, including if the
    // provider now refuses. The current page never labels that refusal OK.
    provider.mode('failure');
    provider.hold();
    const force = await get('?refresh=force', other);
    assert.equal(force.status, 202);
    assert.equal(force.headers.get('X-Atlas-Refresh-State'), 'running');
    assert.equal((await force.json()).liveOverlay.applied, false);
    provider.release();
    unavailable(await settled(q => get(q, other)));

    provider.mode('ok');
    provider.payload(currentPayload());
    const cleanStart = await get('?refresh=force', other);
    assert.equal(cleanStart.status, 202);
    await cleanStart.arrayBuffer();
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
    assert.equal(expired.check?.displayWitness, undefined);
    assert.equal(expired.data.liveOverlay.applied, false, 'an expired browser delivery cannot be reused');

    provider.hold();
    const calls = provider.calls.length;
    assert.equal(read(false).running, true);
    await Helpers.until(() => provider.calls.length > calls, 'the new worker is waiting');
    await Refresh.withProviderWrite(async () => {
      const cancelled = read(true);
      assert.equal(cancelled.check?.displayWitness, undefined);
      assert.equal(cancelled.data.liveOverlay.applied, false);
      provider.release();
    });
    await Helpers.until(() => !read(true).running, 'the invalidated worker exits');
    assert.equal(read(true).data.liveOverlay.applied, false, 'a late answer cannot cross a provider write');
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
