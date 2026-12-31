'use strict';
// Invented inputs only. Run with Playwright and Chromium available:
// CHROME_PATH=<browser> node test/browser-stack-savings-phone-totals.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const fixture = require('./fixtures/chronological-savings-data');

const root = path.join(__dirname, '..');
const data = fixture.data('ready');
data.plan.groups = [];
data.plan.commitments = [
  { id: 'goal-a', label: 'Invented goal A', date: '2026-11-15', amount: 19000, confidence: 'confirmed', sinkingFund: true },
  { id: 'goal-b', label: 'Invented goal B', date: '2026-12-15', amount: 22000, confidence: 'confirmed', sinkingFund: true },
];
data.plan.savingsPoolObservation.accounts[0].value = data.plan.startingCash.breakdown[2].value = 18500;

async function open(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://stack.test' || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/data.json') return route.fulfill({ json: data });
    if (['/periods.json', '/balance-history.json', '/running-build.json'].includes(url.pathname)) return route.fulfill({ json: null });
    const file = path.join(root, 'public', url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
    const ext = path.extname(file);
    return route.fulfill({ body: fs.readFileSync(file), contentType: ext === '.js' ? 'application/javascript' : ext === '.css' ? 'text/css' : ext === '.html' ? 'text/html' : 'application/octet-stream' });
  });
  await page.goto('http://stack.test/');
  const card = page.locator('[data-stack-card="savings"]');
  await card.waitFor();
  await card.locator('summary .sc-go').click();
  await page.evaluate(() => document.fonts.ready);
  return { page, card, errors };
}

async function geometry(page) {
  return page.locator('[data-stack-card="savings"] summary .sc-f').evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    return { text: node.innerText.replace(/\s+/g, ' ').trim(), left: rect.left, right: rect.right,
      width: innerWidth, scroll: document.documentElement.scrollWidth, height: rect.height,
      lineHeight: parseFloat(getComputedStyle(node).lineHeight) };
  });
}
const fits = g => g.left >= 0 && g.right <= g.width && g.scroll <= g.width;
const singleLine = g => Number.isFinite(g.lineHeight) && g.height <= g.lineHeight + 2;

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try {
    for (const width of [320, 390]) {
      const { page, card, errors } = await open(browser, width);
      const g = await geometry(page);
      assert.equal(g.text, '$18,589 / $41,024', 'both independently expected totals remain visible');
      assert.ok(fits(g), `Savings totals fit at ${width}px: ${JSON.stringify(g)}`);
      if (width === 390) assert.ok(singleLine(g), `Open Savings totals stay on one line at 390px: ${JSON.stringify(g)}`);
      console.log('Savings geometry', JSON.stringify(g));
      const rows = card.locator('[data-stack-sheet]');
      assert.ok(await rows.count() >= 2, 'both goal rows are present');
      const text = await rows.allTextContents();
      const first = text.findIndex(t => t.includes('Invented goal A'));
      const second = text.findIndex(t => t.includes('Invented goal B'));
      assert.ok(first >= 0 && second > first, 'both goals keep their due order');
      for (const goal of ['goal-a', 'goal-b']) {
        await card.locator(`[data-stack-sheet="savings:commitment:${goal}"]`).click();
        await page.locator('[role="dialog"][aria-modal="true"]').waitFor({ state: 'visible' });
        await page.locator('[data-stack-sheet-close]').click();
      }
      assert.deepEqual(errors, []);
      if (width === 320) {
        await page.addStyleTag({ content: 'html.stack-view .sc-savings[open] .sc-f{white-space:nowrap!important;overflow-wrap:normal!important}' });
        assert.equal(fits(await geometry(page)), false, 'restoring the original no-wrap behavior trips the geometry check');
      }
      if (width === 390) {
        await page.addStyleTag({ content: 'html.stack-view .sc-savings[open] .sc-f{font-size:52px!important;white-space:normal!important;overflow-wrap:anywhere!important}' });
        assert.equal(singleLine(await geometry(page)), false, 'restoring the old wrap behavior trips the 390 single-line check');
      }
      await page.close();
    }
  } finally { await browser.close(); }
  console.log('Savings phone totals: 320/390 geometry, both goal sheets and the no-wrap mutant checked');
})().catch(error => { console.error(error); process.exitCode = 1; });
