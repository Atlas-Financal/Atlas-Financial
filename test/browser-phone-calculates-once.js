'use strict';
// Real Budget shell, invented data, delayed optional feeds. Optional Playwright proof,
// modelled on test/browser-app-release-resume.js:
//   NODE_PATH=<playwright modules> CHROME_PATH=<browser> node test/browser-phone-calculates-once.js
//
// On an older picture (the server answers /data.json while a refresh runs, with
// X-Atlas-Refresh-State: running) the phone used to run the whole Forecast
// calculation twice before the refresh finished: once when the older picture
// first published, and again when a late optional feed (periods, then history)
// arrived and redrew the same document. Periods is an input to that
// calculation, history feeds no registered render, so after the patch the
// older picture calculates once - with periods in hand - and a late history
// is stored without redrawing. Figures on screen must not move.
//
// Fails on the unpatched tree (the call count rises after the late feeds),
// passes with the patch. A rising count with the patch applied, or figures
// that change between the two reads, blocks the change.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const root = process.env.ATLAS_RELEASE_ASSETS || path.join(__dirname, '..', 'public');
const data = require('./fixtures/budget-layout-data')();

(async () => {
  const errors = [];
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    res.setHeader('Cache-Control', 'no-store');
    if (['/data.json', '/periods.json', '/balance-history.json'].includes(pathname)) {
      const delay = pathname === '/periods.json' ? 700
        : pathname === '/balance-history.json' ? 1600 : 0;
      const body = pathname === '/data.json' ? data
        : pathname === '/periods.json' ? null : { synthetic: 'late history' };
      if (pathname === '/data.json') res.setHeader('X-Atlas-Refresh-State', 'running');
      res.setHeader('Content-Type', 'application/json');
      return setTimeout(() => res.end(JSON.stringify(body)), delay);
    }
    const file = path.resolve(root, pathname === '/' ? 'index.html' : `.${pathname}`);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
    res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
    return res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const engines = [chromium, webkit].filter(e => !process.env.ATLAS_RELEASE_ENGINE || e.name() === process.env.ATLAS_RELEASE_ENGINE);
  try {
    assert.ok(engines.length > 0, `no engine must fail, never pass empty (ATLAS_RELEASE_ENGINE ${JSON.stringify(process.env.ATLAS_RELEASE_ENGINE)})`);
    for (const engine of engines) {
      const browser = await engine.launch(engine === chromium
        ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox'] } : {});
      try {
        const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
        await context.addInitScript(() => {
          // forecast.js puts its final `recommend` in place, around the first one, only after it has set Forecast itself. So every
          // function taken from there is counted, but a call inside another one is the same calculation.
          window.__recCalls = 0;
          let forecast, inside = false;
          Object.defineProperty(window, 'Forecast', { configurable: true,
            get: () => forecast,
            set: v => {
              forecast = v;
              let recommend = v.recommend;
              const counted = fn => (...args) => {
                if (inside) return fn(...args);
                window.__recCalls += 1; inside = true;
                try { return fn(...args); } finally { inside = false; }
              };
              Object.defineProperty(v, 'recommend', { configurable: true, enumerable: true,
                get: () => counted(recommend), set: next => { recommend = next; } });
            } });
        });
        const page = await context.newPage();
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(base + '/');
        await page.locator('#stack-root [data-stack-block="waterfall"] > *').first()
          .waitFor({ state: 'attached' });
        await page.waitForTimeout(300);
        const first = await page.evaluate(() => ({
          calls: window.__recCalls,
          text: document.querySelector('#stack-root')?.innerText || '' }));
        assert.ok(first.calls >= 1,
          `[${engine.name()}] the calculator ran for the older picture (counted ${first.calls})`);
        await page.waitForFunction(() => typeof App !== 'undefined' && App.history !== null,
          null, { timeout: 15000 });
        await page.waitForTimeout(500);
        const settled = await page.evaluate(() => ({
          calls: window.__recCalls,
          text: document.querySelector('#stack-root')?.innerText || '' }));
        assert.equal(settled.calls, first.calls,
          `[${engine.name()}] late periods/history must not recalculate the older picture ` +
          `(was ${first.calls} at first paint, ${settled.calls} after the late feeds)`);
        assert.equal(settled.text, first.text,
          `[${engine.name()}] figures on the older picture are unchanged by the late feeds`);
        await context.close();
      } finally { await browser.close(); }
    }
    assert.deepEqual(errors, []);
    console.log('browser-phone-calculates-once: older picture calculated once, figures unchanged');
  } finally { server.close(); }
})().catch(err => { console.error(err); process.exit(1); });
