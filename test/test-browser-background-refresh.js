'use strict';

// The browser must complete even while the real refresh worker is held on
// an invented provider. Its socket closes before that provider is released.
const assert = require('node:assert/strict');
const { atlas, provider, until } = require('./test-server-observation-memory');
const Fixture = require('./fixtures/budget-surface-data');

async function main() {
  const mock = await provider({ accountId: 424242 });
  mock.hold();
  const site = await atlas(mock);
  const request = (query, cookie = site.cookie) => fetch(site.base + '/data.json' + (query || ''), {
    headers: { cookie, connection: 'close' }, signal: AbortSignal.timeout(5000),
  });
  const admission = response => response.headers.get('X-Atlas-Refresh-Admission');
  const meCalls = () => mock.calls.filter(url => url === '/v2/me').length;
  try {
    assert.equal((await fetch(site.base + '/data.json')).status, 401);
    const unauthenticated = await fetch(site.base + '/data.json?refresh=status');
    assert.equal(unauthenticated.status, 401);
    assert.equal(admission(unauthenticated), null);
    const idle = await request('?refresh=status');
    assert.equal(idle.status, 200);
    assert.equal(idle.headers.get('X-Atlas-Refresh-State'), null);
    assert.equal(admission(idle), 'not-observed');
    await idle.arrayBuffer();
    assert.equal(meCalls(), 0, 'a status read cannot start a provider refresh');
    const cold = await request();
    assert.equal(cold.status, 200, 'cold browser request completes before the provider answers');
    assert.equal(cold.headers.get('X-Atlas-Refresh-State'), 'running');
    const shell = await cold.json();
    assert.equal(shell.liveOverlay.applied, false);
    assert.equal(shell.liveOverlay.operatingPlan, 'unavailable');
    await until(() => meCalls() === 1, 'one server-owned cold refresh');
    const alsoCold = await request();
    await alsoCold.arrayBuffer();
    assert.equal(alsoCold.headers.get('X-Atlas-Refresh-State'), 'running');
    assert.equal(meCalls(), 1, 'the second browser does not start another provider read');
    mock.release();
    let first;
    await until(async () => {
      const next = await request();
      first = await next.json();
      return next.headers.get('X-Atlas-Observation-Qualified') === 'true'
        && !next.headers.has('X-Atlas-Refresh-State');
    }, 'the next open receives the qualified result after both clients left');
    assert.equal(first.liveOverlay.applied, true);
    assert.equal(first.liveOverlay.retainedRefresh, undefined, 'a fresh result is not displayed as failed');

    const updated = { ...Fixture.payload(), tags: [] };
    updated.accounts[0].balance += 7;
    mock.payload(updated);
    mock.hold();
    const forced = await request('?refresh=force');
    assert.equal(forced.status, 202, 'button acknowledges a pending read, not a completed refresh');
    assert.equal(forced.headers.get('X-Atlas-Refresh-State'), 'running');
    const before = await forced.json();
    assert.equal(before.liveOverlay.retainedRefresh.asOf, first.meta.asOf, 'keeps the dated retained picture');
    await until(() => meCalls() === 2, 'manual request begins one provider check');
    const warm = await request();
    assert.equal(warm.status, 200);
    assert.equal(warm.headers.get('X-Atlas-Refresh-State'), 'running');
    assert.deepEqual((await warm.json()).plan, first.plan, 'the held worker cannot delay or replace the warm picture');
    assert.equal(meCalls(), 2, 'the warm request joins without creating another provider check');
    const bills = data => data.plan.startingCash.breakdown.find(x => x.id === 'chequing-a').value;
    const { loadStackPage } = require('./lib/budget-page-harness');
    let optionalReads = 0, samePageReloads = 0, publications = 0, statusReads = 0;
    const browserStatus = [];
    const interactive = await loadStackPage({ data: first, globals: {
      location: { pathname: '/', search: '', hash: '', href: 'http://stack-page.test/', reload() { samePageReloads++; } },
      console: { ...console, debug: (...args) => browserStatus.push(args) },
      setTimeout(fn, ms) { return setTimeout(fn, ms >= 500 && ms <= 4000 ? 25 : ms); },
      fetch(url) {
        const route = String(url);
        if (route === '/periods.json' || route === '/balance-history.json') {
          optionalReads++;
          return new Promise(() => {});
        }
        if (route === '/data.json') return request();
        if (route === '/data.json?refresh=status') { statusReads++; return request('?refresh=status'); }
        throw new Error('unexpected test request');
      },
    } });
    assert.equal(optionalReads, 2, 'both optional feeds are in flight');
    await until(() => interactive.status() === 'rendered',
      'the dated Budget renders while provider, periods and history are held');
    const root = interactive.document.__root;
    assert.match(root.querySelector('[data-stack-updated]').textContent, /Aug/, 'the first usable view has an evidence date');
    const app = require('node:vm').runInContext('App', interactive.sandbox);
    assert.equal(bills(app.data), bills(first));
    app.register(data => { if (bills(data) === bills(first) + 7) publications++; });
    await until(() => statusReads > 0, 'the open page checks the existing job while the provider is held');
    assert.equal(meCalls(), 2);
    mock.release();
    await until(() => publications === 1, 'the same page receives the qualified update without waiting for optional feeds');
    assert.ok(statusReads > 0);
    assert.equal(interactive.document.__root, root);
    assert.equal(samePageReloads, 0);
    const finalReads = statusReads;
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(statusReads, finalReads, 'the completed read terminates polling');
    assert.equal(publications, 1, 'only one qualified data update renders');
    assert.deepEqual(browserStatus, [['atlas-refresh-install', 'installed']]);
    // Cold shell, then the same verified archive supplied while fresh work
    // is still running, then the terminal fresh response. All are one open.
    let archived = false, fresh = false, bootReloads = 0;
    const saved = structuredClone(first);
    saved.liveOverlay.retainedRefresh = { asOf: first.meta.asOf,
      observedAt: Fixture.payload().fetchedAt, attempt: { qualified: false } };
    const nextBuild = structuredClone(first);
    nextBuild.plan.startingCash.breakdown.find(x => x.id === 'chequing-a').value += 3;
    const boot = await loadStackPage({ data: shell, globals: {
      location: { pathname: '/', search: '', hash: '', href: 'http://stack-page.test/', reload() { bootReloads++; } },
      console: { ...console, debug() {} },
      setTimeout(fn, ms) { return setTimeout(fn, ms >= 500 && ms <= 4000 ? 20 : ms); },
      fetch(url) {
        const route = String(url);
        const status = route === '/data.json?refresh=status';
        const initial = route === '/data.json';
        if (!status && !initial) return Promise.resolve({ ok: true, json: async () => ({}) });
        return Promise.resolve({ ok: true, headers: new Headers(status && fresh
          ? { 'X-Atlas-Observation-Qualified': 'true', 'X-Atlas-Refresh-Admission': 'eligible-for-display' }
          : { 'X-Atlas-Refresh-State': 'running' }),
        json: async () => structuredClone(status && fresh ? nextBuild : status && archived ? saved : shell) });
      },
    } });
    const bootApp = require('node:vm').runInContext('App', boot.sandbox);
    const bootRoot = boot.document.__root;
    const sees = phrase => boot.document.created.some(node => node.textContent.includes(phrase));
    await until(() => sees('Updating. Current data is not available yet.'), 'cold open explicitly says it is updating');
    // Owner Dec 30: a cold page that has started has a polite status, not a second visible refresh box.
    const bootNotice = boot.document.created.find(node => node.hasAttribute('data-boot-notice'));
    assert.ok(bootNotice.hasAttribute('data-said-above') && bootNotice.getAttribute('role') === 'status');
    assert.equal(boot.document.created.filter(node => node.textContent === 'Check for updated data').length, 0);
    archived = true;
    await until(() => bootApp.data?.liveOverlay?.retainedRefresh?.observedAt === saved.liveOverlay.retainedRefresh.observedAt,
      'the same tab installs the verified dated archive before the refresh finishes');
    assert.ok(sees('Updating. Showing the last complete refresh.'));
    fresh = true;
    await until(() => bills(bootApp.data) === bills(nextBuild), 'the same tab installs the qualified new picture');
    assert.equal(bootApp.data.liveOverlay.retainedRefresh, undefined);
    assert.equal(boot.document.__root, bootRoot);
    assert.equal(bootReloads, 0);

    const own = await request('?refresh=status');
    assert.equal(admission(own), 'eligible-for-display');
    await own.arrayBuffer();
    const other = await request('?refresh=status', await site.login());
    assert.equal(admission(other), 'not-observed', 'a different signed session cannot read the admission receipt');
    await other.arrayBuffer();

    await until(async () => {
      const next = await request();
      return bills(await next.json()) === bills(first) + 7
        && next.headers.get('X-Atlas-Observation-Qualified') === 'true'
        && !next.headers.has('X-Atlas-Refresh-State');
    }, 'next open receives the manual refresh result');
    assert.equal(meCalls(), 2);

    // Exercise the real app.js with an accepted forced response in the Stack
    // recording DOM. Keep the pending worker separate from its terminal response.
    let reloads = 0, manualStatusReads = 0, forceReads = 0;
    let finishStatus;
    const terminal = new Promise(resolve => { finishStatus = resolve; });
    const page = await loadStackPage({ data: first, globals: {
      location: { pathname: '/', search: '', hash: '', href: 'http://stack-page.test/', reload() { reloads++; } },
      fetch(url) {
        const route = String(url);
        if (route === '/data.json?refresh=status') { manualStatusReads++; return terminal; }
        if (route === '/data.json?refresh=force') forceReads++;
        return Promise.resolve({ ok: true, status: route.includes('refresh=force') ? 202 : 200,
          json: async () => route.includes('periods') ? { monthly: [] } : structuredClone(first) });
      },
    } });
    assert.equal(page.status(), 'rendered');
    const manual = page.document.created.find(node => node.hasAttribute('data-manual-refresh'));
    assert.ok(manual?.listeners.click?.length, 'real App refresh handler is attached');
    manual.listeners.click.forEach(fn => fn());
    // What the top line says beside the time (owner, Dale, 2026-12-29: no bar over the page): the time is that of the figures shown.
    const said = () => page.document.__root.querySelector('[data-stack-said]').textContent, shownTime = page.document.__root.querySelector('[data-stack-updated]').textContent;
    await until(() => /^Updating/.test(said()) && page.document.created.some(node => node.textContent.includes('Refresh running in the background')),
      'accepted refresh is said in the top line');
    assert.equal(reloads, 0, 'no reload before the background result');
    assert.equal(page.status(), 'rendered', 'the old page remains mounted');
    const notice = page.document.created.find(node => node.textContent.includes('Refresh running in the background'));
    assert.ok(notice, 'the accepted manual check is shown as running');
    const manualApp = require('node:vm').runInContext('App', page.sandbox);
    const installed = manualApp.data;
    await until(() => manualStatusReads === 1, 'the manual button follows the one worker');
    finishStatus({ ok: true, headers: new Headers({ 'X-Atlas-Observation-Qualified': 'false' }),
      json: async () => ({ liveOverlay: { applied: false } }) });
    await until(() => /Refresh withheld/.test(notice.textContent), 'a terminal unqualified result replaces the running notice');
    assert.doesNotMatch(notice.textContent, /running/);
    assert.match(said(), /^Not updated/, 'the old picture is not called current');
    assert.equal(page.document.__root.querySelector('[data-stack-updated]').textContent, shownTime, 'and keeps its own time');
    assert.equal(page.document.created.filter(node => node.textContent === 'Check for updated data').length, 0, 'nothing to tap lies over the page');
    assert.equal(manualApp.data, installed, 'the terminal status cannot overwrite or redate the installed Budget');
    assert.equal(page.status(), 'rendered');
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(manualStatusReads, 1, 'terminal failure stops status polling');
    assert.equal(forceReads, 1, 'terminal failure never starts another provider refresh');
    assert.equal(reloads, 0, 'terminal failure does not reload the page');
    manual.listeners.click.forEach(fn => fn());
    await until(() => forceReads === 2 && /^Updating/.test(said()), 'the arrow tries again');
    assert.equal(reloads, 0);
    // A source-qualified but incomplete result must not masquerade as a
    // whole-display hold or make the retained picture a new observation.
    const incomplete = { ...Fixture.payload(), tags: [] };
    incomplete.accounts[0].status = 'error';
    mock.payload(incomplete);
    const requested = await request('?refresh=force');
    assert.equal(requested.headers.get('X-Atlas-Refresh-State'), 'running');
    assert.equal(admission(requested), null);
    await requested.arrayBuffer();
    await until(async () => {
      const status = await request('?refresh=status');
      const result = await status.json();
      if (status.headers.get('X-Atlas-Refresh-State') === 'running') return false;
      assert.equal(admission(status), 'rejected-before-display');
      assert.equal(status.headers.get('X-Atlas-Observation-Qualified'), 'false');
      assert.equal(bills(result), bills(first) + 7);
      return true;
    }, 'the existing poll observes the same owned rejection without replacing the retained data');

    // The real App reports only a closed outcome after an eligible terminal
    // reply. Check the guard, body gate, and successful install independently.
    let rejectLock = false, blockedStatusReads = 0, mode = 'normal', releaseBody = null;
    const reports = [];
    const guarded = await loadStackPage({ data: first, globals: {
      console: { ...console, debug() {} },
      navigator: { locks: { request: (...args) => rejectLock
        ? Promise.reject(new Error('invented lock refusal')) : Promise.resolve().then(args.at(-1)) } },
      setTimeout(fn, ms) { return setTimeout(fn, ms >= 500 && ms <= 4000 ? 25 : ms); },
      fetch(url, init) {
        const route = String(url);
        if (route === '/client-timing') {
          assert.equal(init.method, 'POST');
          assert.equal(init.credentials, 'same-origin');
          reports.push(JSON.parse(init.body));
          return Promise.resolve({ ok: true, status: 204 });
        }
        if (route === '/data.json?refresh=status') {
          blockedStatusReads++;
          return Promise.resolve({ ok: true, headers: new Headers({
            'X-Atlas-Observation-Qualified': 'true',
            'X-Atlas-Refresh-Admission': mode === 'no-receipt' ? 'not-observed' : 'eligible-for-display',
          }), json: async () => {
            if (mode === 'deferred') await new Promise(resolve => { releaseBody = resolve; });
            if (mode === 'unreadable') throw new Error('invented unreadable body');
            const candidate = structuredClone(first);
            if (mode === 'retained') candidate.liveOverlay.retainedRefresh = {};
            return candidate;
          } });
        }
        return Promise.resolve({ ok: true, status: route.includes('refresh=force') ? 202 : 200,
          json: async () => route.includes('periods') ? { monthly: [] } : structuredClone(first) });
      },
    } });
    const guardedManual = guarded.document.created.find(node => node.hasAttribute('data-manual-refresh'));
    assert.ok(guardedManual?.listeners.click?.length);
    const guardedApp = require('node:vm').runInContext('App', guarded.sandbox);
    const guardedBefore = guardedApp.data;
    const tap = () => guardedManual.listeners.click.forEach(fn => fn());
    async function after(outcome) {
      const start = reports.length;
      tap();
      await until(() => reports.length > start, 'browser reports an eligible refresh outcome');
      assert.deepEqual(reports.slice(start), [{ refreshInstall: outcome }]);
    }
    rejectLock = true;
    await after('not-installed');
    assert.equal(guardedApp.data, guardedBefore);
    rejectLock = false;
    mode = 'unreadable';
    await after('response-unreadable');
    assert.equal(guardedApp.data, guardedBefore);
    mode = 'retained';
    await after('response-rejected');
    assert.equal(guardedApp.data, guardedBefore);
    mode = 'normal';
    await after('installed');
    assert.notEqual(guardedApp.data, guardedBefore);
    mode = 'no-receipt';
    const beforeNoReceipt = guardedApp.data;
    tap();
    await until(() => guardedApp.data !== beforeNoReceipt, 'the original no-receipt path still installs');
    assert.equal(reports.length, 4);
    assert.equal(blockedStatusReads, 5);

    mode = 'deferred';
    tap();
    await until(() => releaseBody !== null, 'eligible status body is being read');
    mode = 'no-receipt';
    tap(); // take the same cancellation path as a replacement user refresh
    releaseBody();
    await until(() => reports.length === 5, 'the previous poll reports superseded');
    assert.deepEqual(reports.at(-1), { refreshInstall: 'superseded' });
    await until(() => blockedStatusReads === 7, 'replacement status read completes');
    for (const mode of ['recover', 'closed', 'withheld', 'deadline']) {
      let now = Date.now(), reads = 0, forceCalls = 0, aborted = 0, pending = false;
      const reports = [];
      class PollClock extends Date { static now() { return now; } }
      const page = await loadStackPage({ data: first, globals: {
        Date: PollClock,
        console: { ...console, debug() {} },
        setTimeout(fn, ms) {
          if (ms === 8000) return setTimeout(() => {
            now += mode === 'deadline' ? 245000 : 8000;
            fn();
          }, 20);
          return setTimeout(fn, ms >= 500 && ms <= 4000 ? 10 : ms);
        },
        fetch(url, options) {
          const route = String(url);
          if (route === '/client-timing') {
            reports.push(JSON.parse(options.body));
            return Promise.resolve({ ok: true, status: 204 });
          }
          if (route === '/data.json?refresh=status') {
            assert.equal(pending, false, 'never overlap a stalled read with its retry');
            if (++reads === 1) {
              if (mode === 'closed') return Promise.reject(new TypeError('invented connection closed before headers'));
              pending = true;
              return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
                pending = false;
                aborted++;
                reject(new DOMException('invented request aborted', 'AbortError'));
              }, { once: true }));
            }
            return Promise.resolve({ ok: true, headers: new Headers({
              'X-Atlas-Observation-Qualified': mode === 'withheld' ? 'false' : 'true',
              'X-Atlas-Refresh-Admission': mode === 'withheld' ? 'held-by-display' : 'eligible-for-display',
            }), json: async () => structuredClone(first) });
          }
          if (route === '/data.json?refresh=force') forceCalls++;
          return Promise.resolve({ ok: true, status: route.includes('refresh=force') ? 202 : 200,
            json: async () => route.includes('periods') ? { monthly: [] } : structuredClone(first) });
        },
      } });
      const app = require('node:vm').runInContext('App', page.sandbox);
      const before = app.data;
      const shows = text => page.document.created.some(node => node.textContent.includes(text));
      const refresh = page.document.created.find(node => node.hasAttribute('data-manual-refresh'));
      assert.ok(refresh?.listeners.click?.length);
      refresh.listeners.click.forEach(fn => fn());
      await until(() => reads === 2 || shows('Refresh status could not be confirmed'), 'stalled status read resolves');
      assert.equal(aborted, mode === 'closed' ? 0 : 1, 'abort a stall, not a read already closed');
      assert.equal(forceCalls, 1, 'status retry must not start another provider refresh');
      if (mode === 'deadline') {
        assert.equal(reads, 1, 'do not retry at the overall deadline');
        assert.equal(app.data, before);
      } else {
        assert.equal(reads, 2, 'retry a stalled or closed status read inside the window');
        if (mode === 'recover' || mode === 'closed') {
          await until(() => reports.length === 1, 'qualified retry installs in the same tab');
          assert.deepEqual(reports, [{ refreshInstall: 'installed' }]);
          assert.notEqual(app.data, before);
        } else {
          await until(() => shows('Refresh withheld'), 'terminal hold remains terminal');
          assert.equal(app.data, before);
        }
      }
      await new Promise(resolve => setTimeout(resolve, 40));
      assert.equal(reads, mode === 'deadline' ? 1 : 2, 'no more polling after a terminal outcome');
      assert.equal(reports.length, mode === 'recover' || mode === 'closed' ? 1 : 0);
    }
    console.log('Browser opens without waiting; status separates publication, refusal and guarded installation.');
  } finally {
    mock.release();
    await site.close();
    await mock.close();
  }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
