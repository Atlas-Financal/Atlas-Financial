'use strict';
// The "This page is from ..." notice is readable on the dark Stack page, whatever the device theme (WCAG AA, 4.5 to 1).
// Invented inputs only. Run with Playwright and Chromium available:
// CHROME_PATH=<browser> node test/browser-page-day-notice-contrast.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { data } = require('./fixtures/figures-inputs/stack-card-summary.json');
const root = path.join(__dirname, '..');
const types = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };

async function open(browser, width, options = {}) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce', ...options });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://stack.test' || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/data.json') return route.fulfill({ json: data });
    if (['/periods.json', '/balance-history.json', '/running-build.json'].includes(url.pathname)) return route.fulfill({ json: null });
    const file = path.join(root, 'public', url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: fs.readFileSync(file), contentType: types[path.extname(file)] || 'application/octet-stream' });
  });
  await page.goto('http://stack.test/');
  await page.waitForSelector('[data-stack-credit]');
  await page.evaluate(() => document.fonts.ready);
  return page;
}

async function run(browser) {
  for (const colorScheme of ['light', 'dark']) {
    const page = await open(browser, 393, { colorScheme });
    const got = await page.evaluate(() => {
      markPageDated('2026-08-20');
      const notice = document.querySelector('[data-page-day-notice]');
      const rgb = text => text.match(/[\d.]+/g).map(Number);
      const light = ([r, g, b]) => [r, g, b].map(v => v / 255).map(v => (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
      // The first painted background behind an element.
      const behind = el => { for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length === 3 || c[3] > 0) return c; } return [255, 255, 255]; };
      const ratio = el => { const [a, b] = [light(rgb(getComputedStyle(el).color)), light(behind(el))].sort((x, y) => y - x); return (a + .05) / (b + .05); };
      return { text: notice.textContent, notice: ratio(notice), button: ratio(notice.querySelector('button')) };
    });
    console.log('  ' + colorScheme + ' ' + JSON.stringify(got));
    assert.equal(got.text, 'This page is from Aug 20. Reload for today');
    assert.ok(got.notice >= 4.5, colorScheme + ' device: the notice reads at 4.5 to 1');
    assert.ok(got.button >= 4.5, colorScheme + ' device: its button reads at 4.5 to 1');
    await page.close();
  }
}
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  // The page's other notice, the one a refresh shows: it moves nothing on the page (#2578).
  try { await run(browser); await require('./browser-refresh-no-page-jump').run(browser); await require('./browser-open-page-over-payday').run(browser); } finally { await browser.close(); }
  console.log('PASS the page-day notice is readable, and the refresh notice moves nothing');
})().catch(error => { console.error(error); process.exitCode = 1; });
