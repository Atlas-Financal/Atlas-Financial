'use strict';
// The open Credit total on a phone: four-figure paid / total with cents fit the page, nothing cut and no sideways scroll.
// Invented inputs only. Run with Playwright and Chromium available:
// CHROME_PATH=<browser> node test/browser-stack-credit-phone-head.js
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

// The drawn text of the open head against its card and the page.
const geometry = page => page.locator('[data-stack-credit-total]').evaluate(node => {
  const range = document.createRange();
  range.selectNodeContents(node);
  const rects = [...range.getClientRects()].filter(r => r.width > 0), card = node.closest('[data-stack-credit]').getBoundingClientRect();
  return { text: node.innerText.replace(/\s+/g, ' ').trim(), left: Math.min(...rects.map(r => r.left)), right: Math.max(...rects.map(r => r.right)),
    cardLeft: card.left, cardRight: card.right, font: parseFloat(getComputedStyle(node).fontSize), width: innerWidth, scroll: document.documentElement.scrollWidth };
});
async function run(browser) {
  for (const width of [393, 360]) for (const [paid, total, text] of [
    [1234.56, 2345.67, '$1,235 / $2,346'], [12345.67, 23456.78, '$12,346 / $23,457'], [12345.67, 12345.78, '$12,345.67 / $12,345.78'], [105, 25, '$105 / $25'],
  ]) for (const opened of [true, false]) {
    const page = await open(browser, width);
    // The same page with the invented head pair published in place of the fixture's.
    await page.evaluate(pair => {
      const recommend = Forecast.recommend;
      Forecast.recommend = (...args) => {
        const result = recommend.apply(Forecast, args);
        result.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.credit.totals.rowTotals = pair;
        return result;
      };
      App.rerender();
    }, { paid, total });
    if (opened) await page.locator('[data-stack-credit-toggle]').click({ position: { x: 10, y: 20 } });
    const g = await geometry(page);
    const at = text + ' at ' + width + (opened ? ' open' : ' closed') + ': ' + JSON.stringify(g);
    console.log('  ' + at);
    assert.equal(g.text, text, 'both totals are printed whole: ' + at);
    assert.ok(g.scroll <= g.width, 'no sideways scroll: ' + at);
    assert.ok(g.left >= g.cardLeft && g.right <= g.cardRight, 'nothing cut or outside the card: ' + at);
    if (opened) assert.ok(g.font >= 32, 'still the large figure of the card: ' + at);
    await page.close();
  }
}
(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try { await run(browser); } finally { await browser.close(); }
  console.log('PASS the open Credit total fits a phone');
})().catch(error => { console.error(error); process.exitCode = 1; });
