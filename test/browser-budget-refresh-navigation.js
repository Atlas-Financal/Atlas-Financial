'use strict';
// The real Budget page with an invented dated reading. All HTTP is intercepted;
// the force response and the later status reply are independently controlled.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const fixture = require('./fixtures/figures-inputs/stack-card-summary.json');
const assets = new Set([...require('../scripts/demo-server').ASSETS, 'index.html', 'early-data.js', 'client-timing.js']);
const root = path.join(__dirname, '..', 'public');
const origin = 'http://budget.test';

async function check(browser, width, expired = false) {
  const page = await browser.newPage({ viewport: { width, height: 910 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let accept, finish, force = 0, checks = 0;
  const accepted = new Promise(resolve => { accept = resolve; });
  const refreshed = new Promise(resolve => { finish = resolve; });
  const first = fixture.data;
  const updated = structuredClone(first);
  const stamp = new Date(Date.parse(first.liveOverlay.observedAt) + 3600000).toISOString();
  updated.liveOverlay.observedAt = updated.liveOverlay.fetchedAt = stamp;
  await page.route('**/*', async route => {
    const u = new URL(route.request().url());
    if (u.origin !== origin) return route.abort();
    const name = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
    if (name === 'data.json') {
      if (u.search === '?refresh=force') {
        force++;
        await accepted;
        return route.fulfill({ status: 202, json: first, headers: { 'X-Atlas-Refresh-State': 'running' } });
      }
      if (u.search === '?refresh=status') {
        checks++;
        await refreshed;
        if (expired) return route.fulfill({ status: 401, body: '' });
        return route.fulfill({ json: updated, headers: { 'X-Atlas-Observation-Qualified': 'true',
          'X-Atlas-Refresh-Admission': 'eligible-for-display' } });
      }
      return route.fulfill({ json: first });
    }
    if (name === 'login') return route.fulfill({ contentType: 'text/html', body: '<p>Sign in</p>' });
    if (name === 'periods.json') return route.fulfill({ json: fixture.periods || [] });
    if (name === 'balance-history.json') return route.fulfill({ json: [] });
    if (assets.has(name)) return route.fulfill({ path: path.join(root, name) });
    return route.fulfill({ json: { status: 'inactive', bootClassification: 'preactivation-only' } });
  });
  try {
    await page.goto(origin);
    const info = page.locator('[data-budget-cash-how]');
    const panel = page.locator('#stack-budget-today-evidence');
    const forecast = panel.locator('[data-cash-status]');
    await info.waitFor();
    assert.equal(await page.locator('.stack-wf-block [data-stack-operating-cash]').count(), 0);
    assert.equal(await panel.isVisible(), false);
    await info.click();
    await forecast.waitFor();
    assert.equal(await page.locator('[data-cash-status]').count(), 1);
    assert.equal(await forecast.locator('summary').count(), 0);
    assert.equal(await info.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await panel.isVisible(), false);
    assert.equal(await info.evaluate(el => document.activeElement === el), true);
    const chips = page.locator('[data-stack-period]');
    const now = await chips.evaluateAll(rows => rows.findIndex(row => row.getAttribute('aria-current') === 'date'));
    assert.ok(now >= 0);
    const next = chips.nth(now + 1);
    const selection = await next.getAttribute('data-stack-period');
    const started = page.waitForRequest(req => new URL(req.url()).search === '?refresh=force');
    await page.locator('[data-stack-refresh]').click();
    await started;
    assert.equal(force, 1);
    assert.equal(await next.evaluate(el => !!el.closest('[inert]')), false, 'the installed Budget must remain usable');
    await next.click({ timeout: 2500 });
    assert.equal(await next.getAttribute('aria-pressed'), 'true');
    await info.click();
    assert.equal(await forecast.locator('.stack-cash-period').innerText(),
      await page.locator('.stack-period-range').innerText());
    await panel.locator('[data-budget-cash-back]').click();
    assert.equal(await info.getAttribute('aria-expanded'), 'false');
    accept();
    await page.waitForFunction(() => document.querySelector('[data-boot-notice]')?.textContent.includes('background'));
    await chips.nth(now).click({ timeout: 2500 });
    await next.click({ timeout: 2500 });
    assert.equal(await next.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => App.data.liveOverlay.observedAt), first.liveOverlay.observedAt);
    finish();
    if (expired) {
      await page.waitForURL(origin + '/login');
      assert.equal(await page.locator('[data-stack-period]').count(), 0);
      assert.equal(force, 1);
      assert.equal(checks, 1);
      return;
    }
    await page.waitForFunction(value => App.data.liveOverlay.observedAt === value, stamp);
    assert.equal(await page.locator('[data-stack-period][aria-pressed=true]').getAttribute('data-stack-period'), selection);
    assert.equal(force, 1);
    assert.equal(checks, 1);
    assert.deepEqual(errors, []);
  } finally { accept(); finish(); await page.close(); }
}

(async () => {
  assert.equal(fixture.invented, true);
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try {
    for (const width of [320, 1280]) await check(browser, width);
    await check(browser, 390, true);
    console.log('PASS Budget navigation before and after manual refresh acceptance');
  } finally { await browser.close(); }
})().catch(err => { console.error(err.stack); process.exitCode = 1; });
