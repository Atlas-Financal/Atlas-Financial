'use strict';
/* A changed reading arrives while the page is open: the real page on the real server in Chromium, at 390 px. Forecast is asked in a worker
 * (public/answer-aside.js): no run on the page, the same text in every pay period as when the page works the reading out itself, no page
 * error; and with the worker refused, or ended halfway without a word, the page runs Forecast itself and shows the same.
 * Any failure blocks. Invented figures only. The half without a browser is test/test-answer-aside.js.
 *   CHROME_PATH=<browser> node test/browser-answer-aside.js */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { chromium } = require('playwright');
const { BUILD, first, next, at } = require('./fixtures/answer-aside-readings');
const say = console.log.bind(console);

(async () => {
  const key = () => crypto.randomBytes(24).toString('base64url'), PASS = key();
  console.log = () => {}; // the server's own timing lines
  const { createApplication } = require('../server.js');
  const app = createApplication({ env: { SITE_PASSWORD: PASS, SESSION_SECRET: key() }, baseSource: async () => first });
  // The changed reading is held back until the page's runs of Forecast are counted, or one could go by unseen.
  let armed = false, opened = null;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/data.json') {
      res.setHeader('Content-Type', 'application/json');
      if (!url.search) { if (opened === first) res.setHeader('X-Atlas-Refresh-State', 'running'); return res.end(JSON.stringify(opened)); }
      if (!armed) { res.setHeader('X-Atlas-Refresh-State', 'running'); return res.end(JSON.stringify(first)); }
      res.setHeader('X-Atlas-Observation-Qualified', 'true');
      res.setHeader('X-Atlas-Refresh-Admission', 'eligible-for-display');
      return res.end(JSON.stringify(next));
    }
    if (['/', '/index.html'].includes(url.pathname)) {
      delete req.headers['accept-encoding'];
      const end = res.end.bind(res);
      res.end = (body, ...rest) => end(body && String(body).replace(/(class="running-build"[^>]*>)[^<]*/, (_, before) => before + BUILD), ...rest);
    }
    return app(req, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] });
  // Every pay period's text once `document` stands on the page, and how often the page itself ran Forecast for it.
  async function shown(document, { worker = 'works' } = {}) {
    armed = false; opened = document;
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' }), errors = [], workers = [];
    await context.request.post(base + '/login', { form: { password: PASS } });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('worker', one => workers.push(new URL(one.url()).pathname));
    await page.clock.setFixedTime(new Date(Date.parse(at) + 3660000));
    if (worker === 'refused') await page.addInitScript(() => { window.Worker = class { constructor() { throw new Error('refused'); } }; });
    // A phone short of memory may end a worker without any event: only the page's own limit ends the waiting (30 seconds, here a half).
    if (worker === 'ended') await page.addInitScript(() => {
      const Real = window.Worker, wait = window.setTimeout;
      window.setTimeout = (fn, ms, ...rest) => { if (ms === 30000) window.__limits = (window.__limits || 0) + 1; return wait(fn, ms === 30000 ? 500 : ms, ...rest); };
      window.Worker = class extends Real { postMessage(message) { super.postMessage(message); wait(() => super.terminate(), 20); } };
    });
    await page.goto(base + '/');
    await page.locator('#stack-root [data-stack-card="budget"]').waitFor();
    await page.evaluate(() => { window.__runs = 0; const run = Forecast.recommend; Forecast.recommend = (...args) => { window.__runs++; return run(...args); }; });
    armed = true;
    if (document === first) await page.waitForFunction(was => App.data.liveOverlay.fetchedAt !== was, at, { timeout: 60000 });
    const text = {};
    for (const period of await page.$$eval('[data-stack-period]', chips => chips.map(chip => chip.dataset.stackPeriod))) {
      text[period] = await page.evaluate(key => { document.querySelector(`[data-stack-period="${key}"]`).click(); return document.querySelector('#stack-root').innerText; }, period);
    }
    const { runs, limits } = await page.evaluate(() => ({ runs: window.__runs, limits: window.__limits }));
    await context.close();
    assert.deepEqual(errors, []);
    return { text, runs, workers, limits };
  }
  try {
    const own = await shown(next), aside = await shown(first), refused = await shown(first, { worker: 'refused' }), ended = await shown(first, { worker: 'ended' });
    assert.ok(Object.keys(own.text).length > 3);
    assert.deepEqual([aside.runs, aside.workers], [0, ['/answer-aside.js']], 'the page does not run Forecast for the reading that arrives');
    assert.deepEqual(aside.text, own.text, 'and shows what it shows when it does');
    assert.ok(refused.runs >= 1, 'without a worker the page runs it, as before');
    assert.deepEqual(refused.text, own.text);
    assert.deepEqual([ended.workers.length, ended.limits], [1, 1], 'the worker had begun, and the page waited for it once');
    assert.ok(ended.runs >= 1, 'a worker that ended halfway: the page runs it after its limit');
    assert.deepEqual(ended.text, own.text);
    say('  the page in Chromium: ' + Object.keys(own.text).length + ' pay periods alike, no run on the page');
  } finally { await browser.close(); server.closeAllConnections(); server.close(); }
  process.exit(0);
})().catch(error => { process.stderr.write(error.stack + '\n'); process.exit(1); });
