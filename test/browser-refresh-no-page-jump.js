'use strict';
// A refresh moves nothing on the Budget page, and its notice never lies over something that has to be tapped (#2578).
// Invented inputs only. Run with Playwright and Chromium available:
// CHROME_PATH=<browser> node test/browser-refresh-no-page-jump.js
// On GitHub it runs inside test/browser-page-day-notice-contrast.js, which the phone layout job already starts.
//
// At phone and desktop width it takes the page through every notice a refresh can show: refreshing, running in the
// background, status not confirmed, failed. For each it measures: how far the page's own parts moved (zero), the notice's
// height (under 140 pixels), and what a tap really hits in the middle of the period buttons, the refresh icon and the
// notice's own button. Then the end of the page, an open sheet, and the "Atlas update is available" notice at the same time.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const fixture = require('./fixtures/figures-inputs/stack-card-summary.json').data;
const at = '2026-08-20T22:30:00.000Z';
const data = { ...fixture, liveOverlay: { ...fixture.liveOverlay, observedAt: at,
  currentPeriodActuals: { ...fixture.liveOverlay.currentPeriodActuals, lastSuccessfulSyncAt: at } } };
const root = path.join(__dirname, '..');
const types = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };

async function open(browser, viewport) {
  const page = await browser.newPage({ viewport, reducedMotion: 'reduce' });
  page.setDefaultTimeout(15000);
  const site = { errors: [], force: null, status: null };
  page.on('pageerror', error => site.errors.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://stack.test' || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/data.json') {
      const refresh = url.searchParams.get('refresh');
      const answer = refresh === 'force' ? await site.force : refresh === 'status' ? await site.status : null;
      return route.fulfill({ status: 200, json: data, ...answer });
    }
    if (['/periods.json', '/balance-history.json', '/running-build.json'].includes(url.pathname)) return route.fulfill({ json: null });
    const file = path.join(root, 'public', url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: fs.readFileSync(file), contentType: types[path.extname(file)] || 'application/octet-stream' });
  });
  await page.goto('http://stack.test/');
  await page.waitForSelector('[data-stack-credit]');
  await page.waitForFunction(() => !document.querySelector('[data-boot-notice]'));
  await page.evaluate(() => document.fonts.ready);
  await settle(page);
  return { page, site };
}
const settle = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
const held = () => { let release; const answer = new Promise(resolve => { release = resolve; }); return { answer, release }; };

// Where the page's own parts stand on the screen, how long the page is and how far it is scrolled.
const places = page => page.evaluate(() => ({ scroll: scrollY, length: document.documentElement.scrollHeight,
  tops: [...document.querySelectorAll('.stack-top, [data-stack-chips], .stack-period-head, [data-stack-block="waterfall"], [data-stack-card], [data-stack-credit]')]
    .map(el => Math.round(el.getBoundingClientRect().top * 10) / 10) }));
const moved = (a, b) => Math.max(Math.abs(a.scroll - b.scroll), Math.abs(a.length - b.length), ...a.tops.map((top, i) => Math.abs(top - b.tops[i])));
// What a tap in the middle of each element hits: true when it is the element itself or something in it. An element whose
// middle is off the screen is left out. Compared with the same page before any notice, so only the notice can change it.
const hits = (page, selector) => page.evaluate(sel => [...document.querySelectorAll(sel)].map(el => {
  const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
  return x < 0 || y < 0 || x >= innerWidth || y >= innerHeight ? null : el.contains(document.elementFromPoint(x, y));
}).filter(hit => hit !== null), selector);
const box = page => page.locator('[data-boot-notice]').evaluate(el => {
  const r = el.getBoundingClientRect();
  return { text: el.textContent.trim(), position: getComputedStyle(el).position, height: r.height, left: r.left, right: innerWidth - r.right, bottom: innerHeight - r.bottom };
});

async function run(browser) {
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 640 }, { width: 1280, height: 900 }]) {
    const { page, site } = await open(browser, viewport);
    const notice = page.locator('[data-boot-notice]'), before = await places(page), chips = await hits(page, '[data-stack-period], [data-stack-now]');
    assert.ok(chips.some(Boolean), 'period buttons are on the screen');
    // The end of the page as it is without a notice, then back to the top.
    const heads = '[data-stack-card] > summary, [data-stack-credit-toggle]';
    const toEnd = () => page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; scrollTo(0, document.documentElement.scrollHeight); });
    await toEnd();
    const atEnd = await hits(page, heads);
    assert.ok(atEnd.some(Boolean), 'card heads are on the screen at the end of the page');
    await page.evaluate(() => scrollTo(0, 0));
    // At 390 pixels and wider the longest words fit in 140; the narrowest phone may need one line more.
    const tallest = viewport.width >= 390 ? 140 : 165;
    assert.ok(before.tops.length >= 6, 'the parts of the page are on it: ' + before.tops.length);
    const measure = async words => {
      await notice.getByText(words, { exact: false }).waitFor();
      await settle(page);
      const now = await places(page), shown = await box(page), jump = moved(before, now);
      console.log('  ' + viewport.width + ' ' + JSON.stringify({ jump, height: shown.height, text: shown.text }));
      assert.equal(now.tops.length, before.tops.length);
      assert.equal(jump, 0, `${viewport.width}, "${words}": nothing on the page moves`);
      assert.ok(shown.height > 40 && shown.height < tallest, `${viewport.width}, "${words}": the notice is as tall as its words, ${shown.height}`);
      assert.ok(shown.left >= 0 && shown.right >= 0 && shown.bottom >= 0, 'and lies whole on the screen');
      assert.deepEqual(await hits(page, '[data-stack-period], [data-stack-now]'), chips, `${viewport.width}, "${words}": every period button is as free to tap as before`);
      assert.deepEqual(await hits(page, '[data-stack-refresh]'), [true], 'so can the refresh icon');
      assert.deepEqual(await hits(page, '[data-boot-notice] button'), [true], 'and the button on the notice');
    };

    // Pressed, waiting for the answer; accepted and running; then a status that cannot be read.
    const force = held(), status = held();
    site.force = force.answer; site.status = status.answer;
    await page.locator('[data-stack-refresh]').click();
    await measure('Refreshing…');
    force.release({ status: 202, headers: { 'X-Atlas-Refresh-State': 'running' } });
    await measure('Refresh running in the background.');
    status.release({ status: 500 });
    await measure('Refresh status could not be confirmed.');
    // Pressed again and refused: the longest words, and they stay.
    site.force = Promise.resolve({ status: 503 });
    await page.locator('[data-stack-refresh]').click();
    await measure('Provider refresh failed.');

    // At the end of the page the last card lies clear of the notice that stays.
    await toEnd();
    assert.deepEqual(await hits(page, heads), atEnd, 'at the end of the page every card head is as free to tap as without it');

    // An open sheet covers the notice; its close button is free; closing it brings page and notice back where they were.
    const scrolled = await places(page);
    await page.evaluate(() => document.querySelector('#stack-root [data-stack-sheet]').click());
    await page.locator('.stack-sheet-close').waitFor();
    assert.deepEqual(await hits(page, '.stack-sheet-close'), [true], 'the sheet can be closed');
    assert.deepEqual(await hits(page, '[data-boot-notice]'), [false], 'the notice lies under the sheet');
    await page.locator('.stack-sheet-close').click();
    await page.locator('.stack-sheet-close').waitFor({ state: 'detached' });
    await settle(page);
    assert.equal(moved(scrolled, await places(page)), 0, 'the page is where it was');

    // The update notice at the same time (app.js watchBudgetRelease builds it so): both can be read and pressed.
    await page.evaluate(() => {
      const update = document.createElement('aside');
      update.className = 'app-release-notice';
      update.innerHTML = '<p role="status">An Atlas update is available. Finish any unsaved work before reloading.</p><button type="button">Reload Atlas</button>';
      document.body.append(update);
    });
    assert.deepEqual(await hits(page, '.app-release-notice button, [data-boot-notice] button'), [true, true], viewport.width + ': neither notice hides the other');
    const apart = await page.evaluate(() => {
      const [a, b] = ['[data-boot-notice]', '.app-release-notice'].map(sel => document.querySelector(sel).getBoundingClientRect());
      return a.bottom <= b.top || a.right <= b.left;
    });
    assert.ok(apart, viewport.width + ': the two notices do not touch');
    await toEnd();
    const clear = await page.evaluate(sel => [...document.querySelectorAll(sel)].at(-1).getBoundingClientRect().bottom
      <= document.querySelector('[data-boot-notice]').getBoundingClientRect().top, heads);
    assert.ok(clear, viewport.width + ': at the end of the page the last card lies clear of both notices');
    assert.deepEqual(site.errors, []);
    await page.close();
  }
}
module.exports = { run };

if (require.main === module) (async () => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try { await run(browser); } finally { await browser.close(); }
  console.log('PASS a refresh moves nothing on the page');
})().catch(error => { console.error(error); process.exitCode = 1; });
