'use strict';
// Real server, real Budget page, invented data: the first /data.json request starts from public/early-data.js, before
// the page's scripts have finished, and is made exactly once per load; every failure falls back to the page's own
// request; a signed-out visitor still gets only the sign-in page. Optional Playwright proof (not run by the node manifest).
//   CHROME_PATH=<browser> node test/browser-early-data-fetch.js
const assert = require('node:assert/strict');
const net = require('node:net');
const { chromium } = require('playwright');
const data = require('./fixtures/budget-layout-data')();

const PASS = 'early-data-browser-password-1234';
const SECRET = 'early-data-browser-session-secret-0123456789';
const freePort = () => new Promise(resolve => {
  const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const SLOW_SCRIPT = '/forecast.js', SLOW_MS = 700;

(async () => {
  const log = console.log;
  console.log = (...args) => { if (!(typeof args[0] === 'string' && args[0].startsWith('{"type":"atlas-'))) log(...args); };
  const { createApplication } = require('../server.js');
  const app = createApplication({ env: { SITE_PASSWORD: PASS, SESSION_SECRET: SECRET }, baseSource: async () => data });
  const port = await freePort();
  const server = await new Promise(resolve => { const s = app.listen(port, '127.0.0.1', () => resolve(s)); });
  const base = 'http://127.0.0.1:' + port;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] });
  const results = [];
  try {
    const signedIn = async () => {
      const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
      const login = await context.request.post(base + '/login', { form: { password: PASS }, maxRedirects: 0 });
      assert.equal(login.status(), 302);
      return context;
    };
    const load = async (context, routes) => {
      const page = await context.newPage();
      const events = [], errors = [];
      page.on('pageerror', e => errors.push(e.message));
      page.on('request', r => events.push({ url: new URL(r.url()).pathname + new URL(r.url()).search, at: Date.now(), kind: 'request' }));
      page.on('requestfinished', r => events.push({ url: new URL(r.url()).pathname, at: Date.now(), kind: 'finished' }));
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.pathname === SLOW_SCRIPT) await new Promise(r => setTimeout(r, SLOW_MS));
        return (routes && routes(route, url)) || route.continue();
      });
      await page.goto(base + '/');
      await page.locator('#stack-root [data-stack-block="waterfall"] > *').first().waitFor({ state: 'attached', timeout: 20000 });
      assert.deepEqual(errors, [], 'no page error');
      return { page, events };
    };
    const dataRequests = events => events.filter(e => e.kind === 'request' && e.url.startsWith('/data.json'));

    // 1. Early start, once.
    let context = await signedIn();
    let r = await load(context);
    assert.equal(dataRequests(r.events).length, 1, 'exactly one /data.json request for the load');
    assert.equal(dataRequests(r.events)[0].url, '/data.json');
    const slowDone = r.events.find(e => e.kind === 'finished' && e.url === SLOW_SCRIPT);
    assert.ok(slowDone && dataRequests(r.events)[0].at < slowDone.at,
      'the data request started before the slowest script had finished downloading');
    results.push({ scenario: 'early start, once', dataRequests: dataRequests(r.events).length,
      startedBeforeLastScriptByMs: slowDone.at - dataRequests(r.events)[0].at });
    await context.close();

    // 2. The early script is unavailable: the page makes its own single request.
    context = await signedIn();
    r = await load(context, (route, url) => url.pathname === '/early-data.js' ? route.fulfill({ status: 404, body: '' }) : null);
    assert.equal(dataRequests(r.events).length, 1, 'with no early script the page makes its own one request');
    results.push({ scenario: 'early script unavailable', dataRequests: 1 });
    await context.close();

    // 3. The early request fails once: the page falls back to its own request and still renders.
    context = await signedIn();
    let failed = false;
    r = await load(context, (route, url) => {
      if (url.pathname === '/data.json' && !failed) { failed = true; return route.fulfill({ status: 500, body: '{}', contentType: 'application/json' }); }
      return null;
    });
    assert.equal(dataRequests(r.events).length, 2, 'a failed early request is followed by the page\'s own request');
    results.push({ scenario: 'early request fails', dataRequests: 2, rendered: true });
    await context.close();

    // 4. Signed out: only the sign-in page; no early script, no data.
    const anonymous = await browser.newContext();
    const page = await anonymous.newPage();
    const urls = [];
    page.on('request', req => urls.push(new URL(req.url()).pathname));
    await page.goto(base + '/');
    assert.match(page.url(), /\/login$/);
    assert.ok(!urls.includes('/early-data.js') && !urls.some(u => u.startsWith('/data.json')), 'no early script and no data request signed out');
    results.push({ scenario: 'signed out', landedOn: '/login', earlyScriptRequested: false, dataRequested: false });
    await anonymous.close();
  } finally {
    await browser.close();
    server.close();
    console.log = log;
  }
  console.log(JSON.stringify(results, null, 1));
  console.log('early-data browser proof passed');
})().catch(error => { console.error(error); process.exit(1); });
