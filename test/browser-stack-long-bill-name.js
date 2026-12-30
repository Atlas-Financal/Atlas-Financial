'use strict';
// A bill whose long name has no spaces wraps inside its row: the page never grows sideways.
// Invented inputs only. Run with Playwright and Chromium available:
// CHROME_PATH=<browser> node test/browser-stack-long-bill-name.js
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

const NAME = 'InventedUtilitiesPreauthorizedDebitReference' + '0123456789'.repeat(4);
async function run(browser) {
  data.plan.bills[0].label = NAME;
  for (const width of [393, 360]) {
    const page = await open(browser, width);
    await page.locator('[data-stack-card="bills"] summary .sc-go').click();
    const g = await page.evaluate(name => {
      const row = [...document.querySelectorAll('[data-stack-card="bills"] .sc-bill')].find(li => li.textContent.includes(name));
      if (!row) return null;
      const range = document.createRange();
      range.selectNodeContents(row.querySelector('.sc-n'));
      const amount = row.querySelector('.sc-a').getBoundingClientRect(), box = row.getBoundingClientRect();
      return { right: Math.max(...[...range.getClientRects()].map(r => r.right)), amountLeft: amount.left, amountRight: amount.right,
        rowRight: box.right, width: innerWidth, scroll: document.documentElement.scrollWidth };
    }, NAME);
    console.log('  ' + width + ' ' + JSON.stringify(g));
    assert.ok(g, 'the long-named bill is on the card');
    assert.ok(g.scroll <= g.width, 'no sideways scroll at ' + width);
    assert.ok(g.right <= g.amountLeft && g.amountRight <= g.rowRight, 'the name stays clear of its amount at ' + width);
    await page.close();
  }
}
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try { await run(browser); } finally { await browser.close(); }
  console.log('PASS a long bill name wraps');
})().catch(error => { console.error(error); process.exitCode = 1; });
