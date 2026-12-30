'use strict';
// Actual synthetic authenticated server + shared browser boot. All figures are
// invented fixtures. Response time and two-frame rendering time are separate;
// these local measurements make no deployed/cold-start performance claim.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
// Registered in test/suites/; skips where Playwright is absent (the
// hosted npm test runner), like the other registered browser suites.
let chromium;
try { require.resolve('playwright'); ({ chromium } = require('playwright')); }
catch (_) { console.log('browser observation memory: skipped (Playwright not installed)'); process.exit(0); }
if (!process.env.CHROME_PATH && !fs.existsSync(chromium.executablePath())) {
  console.log('browser observation memory: skipped (Chromium not installed)');
  process.exit(0);
}
const { provider, atlas, CLOCK, settledBrowserPage, until } = require('./test-server-observation-memory');
const output = process.env.ATLAS_OBSERVATION_PROOF_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-observation-browser-'));
fs.mkdirSync(output, { recursive: true });
(async () => {
  const mock = await provider({ accountId: 424242 }), app = await atlas(mock);
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH,
    args: ['--disable-gpu'], });
  const results = [], errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.route('**/*', route => new URL(route.request().url()).origin === app.base ? route.continue() : route.abort());
    const separator = app.cookie.indexOf('=');
    await context.addCookies([{ name: app.cookie.slice(0, separator), value: app.cookie.slice(separator + 1), url: app.base }]);
    await context.addInitScript(() => {
      // One cycle for each opening of the page: from its data to its first drawn pay periods. The refresh notice may stay longer.
      window.__syntheticRenderCycles = []; let drawn = false;
      new MutationObserver(() => {
        if (drawn || !document.querySelector('[data-stack-period]')) return; drawn = true;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const response = performance.getEntriesByType('resource')
            .filter(entry => new URL(entry.name).pathname === '/data.json').at(-1);
          window.__syntheticRenderCycles.push({ responseMs: response?.duration,
            responseEnd: response?.responseEnd, renderComplete: performance.now(),
            renderAfterResponseMs: performance.now() - response?.responseEnd });
        }));
      }).observe(document, { childList: true, subtree: true });
    });
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    let dataRequests = 0, sourceCheck;
    page.on('request', request => { if (new URL(request.url()).pathname === '/data.json') dataRequests++; });
    page.on('response', response => {
      if (new URL(response.url()).pathname !== '/data.json') return;
      sourceCheck = { source: response.headers()['x-atlas-observation-source'],
        qualified: response.headers()['x-atlas-observation-qualified'],
        checkedAt: response.headers()['x-atlas-observation-checked-at'] };
    });
    const ready = () => page.waitForFunction(() => window.__syntheticRenderCycles.length > 0 && !!document.querySelector('[data-stack-refresh]'));
    mock.hold();
    await page.goto(app.base + '/', { waitUntil: 'domcontentloaded' });
    await ready();
    const coldTiming = await page.evaluate(() => window.__syntheticRenderCycles.at(-1));
    assert.equal(await page.evaluate(() => App.data.liveOverlay.operatingPlan), 'unavailable');
    await until(() => mock.calls.length === 1, 'provider held after first browser render');
    assert.ok(Number.isFinite(coldTiming.responseMs) && Number.isFinite(coldTiming.renderAfterResponseMs));
    results.push({ phase: 'cold while provider held', responseMs: coldTiming.responseMs,
      renderAfterResponseMs: coldTiming.renderAfterResponseMs });
    mock.release();
    await (await settledBrowserPage(app)).arrayBuffer();

    const beforeWarm = mock.calls.length;
    await page.reload({ waitUntil: 'domcontentloaded' }); await ready();
    const warmTiming = await page.evaluate(() => window.__syntheticRenderCycles.at(-1));
    assert.equal(mock.calls.length, beforeWarm);
    assert.equal(await page.evaluate(() => App.data.liveOverlay.fetchedAt), CLOCK);
    assert.equal(sourceCheck.source, 'memory');
    assert.ok(Number.isFinite(warmTiming.responseMs) && Number.isFinite(warmTiming.renderAfterResponseMs));
    results.push({ phase: 'warm', responseMs: warmTiming.responseMs,
      renderAfterResponseMs: warmTiming.renderAfterResponseMs });

    const notice = page.locator('[data-boot-notice]');
    const ask = async () => {
      const response = page.waitForResponse(r => new URL(r.url()).searchParams.get('refresh') === 'force');
      await page.locator('[data-stack-refresh]').click();
      assert.equal((await response).status(), 202);
      await notice.getByText('Refresh running in the background.', { exact: false }).waitFor({ state: 'attached' });
      assert.match(await page.locator('[data-stack-said]').textContent(), /^Updating/, 'the top line says it');
      assert.ok(!await page.locator('.site-head').evaluate(element => element.inert));
    };
    const showResult = async () => {
      await (await settledBrowserPage(app)).arrayBuffer();
      await page.reload({ waitUntil: 'domcontentloaded' });
      await ready();
    };
    mock.hold();
    const forceCount = mock.calls.length;
    await ask();
    await until(() => mock.calls.length === forceCount + 1, 'manual check starts while the old picture remains visible');
    assert.equal(await page.evaluate(() => App.data.liveOverlay.fetchedAt), CLOCK,
      '202 does not replace current data or reload while the provider is held');
    assert.equal(await notice.locator('button').count(), 0, 'nothing to tap lies over the page');
    mock.release();
    await showResult();
    assert.equal(mock.calls.length - forceCount, 11);
    assert.equal(sourceCheck.source, 'memory');

    mock.mode('failure');
    await ask();
    await showResult();
    assert.equal(sourceCheck.qualified, 'false', 'failed refresh does not promote the retained check');
    assert.ok(!await page.locator('.site-head').evaluate(element => element.inert));

    mock.mode('ok');
    await ask();
    await showResult();
    assert.deepEqual(sourceCheck, { source: 'memory', qualified: 'true', checkedAt: CLOCK });
    const pageChrome = [];
    for (const viewport of [{ name: 'desktop', width: 1280, height: 900 }, { name: 'mobile', width: 390, height: 844 }]) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const originalData = await page.evaluate(() => JSON.stringify(App.data));
      const providerBefore = mock.calls.length, requestsBefore = dataRequests;
      const originalCheck = { ...sourceCheck };
      assert.deepEqual(originalCheck, { source: 'memory', qualified: 'true', checkedAt: CLOCK });
      assert.ok(await page.locator('[data-stack-refresh]').isVisible());
      assert.equal(await page.locator('[data-transaction-review-open], [data-transaction-review], [data-observation-check]').count(), 0,
        'the review pop-up and its status line are gone');
      assert.equal(mock.calls.length, providerBefore, 'rendering makes no provider request');
      assert.equal(dataRequests, requestsBefore, 'rendering does not reload financial data');
      assert.equal(await page.evaluate(() => JSON.stringify(App.data)), originalData, 'financial data unchanged');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no horizontal overflow');
      await page.screenshot({ path: path.join(output, viewport.name + '.png'), fullPage: false });
      pageChrome.push({ viewport, sourceCheck: originalCheck, providerGETs: 0, dataRequests: 0, financialDataUnchanged: true });
    }
    await context.clearCookies(); await page.locator('[data-stack-refresh]').click();
    await page.waitForURL(app.base + '/login');
    assert.deepEqual(errors, []);
    const receipt = { proof: 'synthetic authenticated server and actual browser boot; external assets blocked',
      checkDatesRetained: true, manualRefresh: true, failureKeepsDatedPicture: true, forceRetry: true,
      backgroundJobIndependent: true, sessionExpiry: true, mobileOverflow: false, measurements: results, pageChrome,
      limitation: 'local response and two-frame render measurements; no deployed or cold-start claim' };
    fs.writeFileSync(path.join(output, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
    console.log('PASS browser observation memory ' + JSON.stringify(receipt));
    console.log('Synthetic proof directory: ' + output);
  } finally { mock.release(); await browser.close(); await app.close(); await mock.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
