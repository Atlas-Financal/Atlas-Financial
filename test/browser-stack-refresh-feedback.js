'use strict';
// Real Budget page and boot, with invented intercepted responses only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const fx = require('./fixtures/budget-surface-data');
const assets = path.resolve(__dirname, '../public');
const types = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 780 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let result = 'qualified', responseGate, release, forced = 0;
    await page.route('**/*', async route => {
      const u = new URL(route.request().url());
      if (u.origin !== 'http://stack.test') return route.abort();
      if (u.pathname === '/data.json') {
        if (u.searchParams.get('refresh') === 'force') {
          forced++;
          await responseGate;
          if (result === 'error') return route.fulfill({ status: 503 });
        }
        const d = fx.served({ mortgageObligation: true });
        const checkedAt = '2026-08-20T11:00:00.000Z';
        d.liveOverlay.currentPeriodActuals.lastSuccessfulSyncAt = checkedAt;
        d.liveOverlay.fetchedAt = checkedAt; // one reading, one time: the top line prints when it was made
        if (result === 'retained') d.liveOverlay.retainedRefresh = {
          observedAt: checkedAt,
          attempt: { source: 'provider', checkedAt: '2026-08-20T12:00:00.000Z', qualified: false, reason: 'current-plan-withheld' },
        };
        return route.fulfill({ json: d });
      }
      if (['/periods.json', '/balance-history.json', '/running-build.json'].includes(u.pathname)) return route.fulfill({ json: null });
      const file = path.join(assets, u.pathname === '/' ? 'index.html' : u.pathname.slice(1));
      if (!file.startsWith(assets + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        return route.fulfill({ status: 404, body: '' });
      }
      return route.fulfill({ body: fs.readFileSync(file), contentType: types[path.extname(file)] || 'application/octet-stream' });
    });

    const ready = () => page.waitForFunction(() => !document.querySelector('[data-boot-notice]')
      && !!document.querySelector('[data-stack-refresh]'));
    await page.goto('http://stack.test/');
    await ready();
    const notice = page.locator('[data-boot-notice]');
    const status = page.locator('[data-stack-refresh-status]');
    const asOf = page.locator('[data-stack-updated]');
    const originalAsOf = await asOf.textContent();

    for (const outcome of ['retained', 'qualified', 'error']) {
      responseGate = new Promise(resolve => { release = resolve; });
      await page.locator('[data-stack-refresh]').click();
      // app.js initialData: the dated Budget already on screen stays usable while a manual refresh is waiting for its answer.
      await notice.getByText('Refreshing…', { exact: false }).waitFor({ state: 'attached' });
      const pending = await notice.evaluate(el => {
        const st = getComputedStyle(document.querySelector('[data-stack-said]'));
        return { text: el.textContent.trim(), fontSize: parseFloat(st.fontSize), color: st.color };
      });
      // The top line says it to everyone, the sentence to a screen reader (owner, Dale, 2026-12-29: no bar over the page).
      assert.equal(pending.text, 'Refreshing…');
      assert.equal(await notice.locator('button').count(), 0);
      assert.equal(await page.locator('[data-stack-said]').innerText(), 'Updating \u00b7');
      assert.equal(await asOf.textContent(), originalAsOf, 'the Budget on screen keeps its own time while the refresh is pending');
      assert.equal(await page.locator('[data-stack-credit-toggle]').isVisible(), true, 'the Budget on screen stays usable while the refresh is pending');
      assert.ok(pending.fontSize > 0 && pending.color !== 'rgba(0, 0, 0, 0)', 'manual checking text is visible');
      result = outcome;
      if (outcome === 'error') {
        release();
        await notice.getByText('Provider refresh failed.', { exact: false }).waitFor({ state: 'attached' });
        assert.equal(await page.locator('[data-stack-said]').innerText(), 'Not updated \u00b7');
        assert.equal(await asOf.textContent(), originalAsOf);
      } else {
        await Promise.all([page.waitForEvent('domcontentloaded'), Promise.resolve().then(release)]);
        await ready();
        assert.equal(await asOf.textContent(), originalAsOf, 'the attempt does not masquerade as new sync evidence');
        if (outcome === 'retained') {
          // No status sentence for a kept picture; the existing small refusal cue survives the ordinary reload.
          assert.equal(await status.textContent(), '');
          assert.equal(await page.locator('[data-stack-said]').innerText(), 'Not updated \u00b7');
          assert.equal(await page.locator('[data-stack-refresh] svg').evaluate(el => el.getAnimations().length), 0);
        } else {
          assert.equal(await status.textContent(), '', 'qualified response clears withheld status');
          assert.equal(await page.locator('[data-stack-said]').innerText(), '', 'qualified reading clears the old refusal cue');
        }
      }
    }
    assert.equal(forced, 3, 'each action uses exactly one incumbent provider refresh');
    assert.deepEqual(errors, []);
    console.log('PASS Stack refresh feedback: visible while pending; retained, qualified, and error outcomes');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
