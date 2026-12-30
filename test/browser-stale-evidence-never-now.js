'use strict';
// A1 (owner-approved audit, 1.0): a page left open past the household day never reads as today.
// The real Budget page (the Stack page), real renderers, invented data only (the invented Budget surface
// household, observed 2026-08-20): a tab left open past the household day (America/Vancouver) never reloads or
// fetches by itself, hidden or not: it marks itself dated (a notice with a Reload button) and only a click reloads.
// The CI half is test/test-stale-evidence-dates.js; the old page's "As of" chip, Last updated line and Latest
// recorded Bills balance line retired with that page.
// NODE_PATH=<Playwright modules> CHROME_PATH=<Chromium> node test/browser-stale-evidence-never-now.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const fx = require('./fixtures/budget-surface-data');
const root = path.join(__dirname, '..');
const clone = value => JSON.parse(JSON.stringify(value));

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  const errors = [], external = [], writes = [];
  let checks = 0;
  const ok = (cond, label, detail) => { assert.ok(cond, label + (detail ? ' - ' + detail : '')); checks++; };
  try {
    // `bodies` is a queue: each /data.json request takes the next entry (the last repeats).
    const open = async (bodies, { clockAt } = {}) => {
      const page = await browser.newPage({ viewport: { width: 390, height: 1000 }, colorScheme: 'light', reducedMotion: 'reduce' });
      const requests = { data: 0, status: 0, timing: 0 };
      page.on('pageerror', err => errors.push(err.message));
      if (clockAt) await page.clock.install({ time: new Date(clockAt) });
      await page.route('**/*', route => {
        const u = new URL(route.request().url());
        if (u.origin === 'http://budget.test' && u.pathname === '/client-timing' && route.request().method() === 'POST') {
          requests.timing++;
          return route.fulfill({ status: 204 });
        }
        if (route.request().method() !== 'GET') { writes.push(u.pathname); return route.abort(); }
        if (u.origin !== 'http://budget.test') { external.push(u.origin); return route.abort(); }
        if (u.pathname === '/data.json') {
          // A pickup is a status read, not a provider refresh. Keep the old server picture until the intentional reload.
          if (u.searchParams.get('refresh') === 'status') { requests.status++; return route.fulfill({ json: bodies[0] }); }
          const body = bodies[Math.min(requests.data, bodies.length - 1)];
          requests.data++;
          return route.fulfill({ json: body });
        }
        if (['/periods.json', '/balance-history.json', '/running-build.json'].includes(u.pathname)) return route.fulfill({ json: null });
        const file = path.join(root, 'public', u.pathname === '/' ? 'index.html' : u.pathname.slice(1));
        if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
        return route.fulfill({ body: fs.readFileSync(file),
          contentType: file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' });
      });
      await page.goto('http://budget.test/');
      await page.locator('#stack-root [data-stack-block="waterfall"] > *').first().waitFor({ state: 'attached' });
      return { page, requests };
    };
    // The invented household as served on its observation day (2026-08-20).
    const fresh = fx.served();
    // (ii) A tab left open past the household day never reloads or fetches by itself. It marks
    // itself dated (a notice offers Reload for today), and only a click
    // reloads. Vancouver is UTC-7 in August: 2026-08-20T20:00Z is 13:00 Aug 20; +2h is still Aug 20;
    // +34h more is 01:00 Aug 22, past the one-day grace in OD-068.
    {
      const next = clone(fresh);
      next.meta.asOf = '2026-08-21';
      const { page, requests } = await open([fresh, next], { clockAt: '2026-08-20T20:00:00Z' });
      ok(requests.data === 1, 'one data request on first load', String(requests.data));
      await page.evaluate(() => { window.__loadedMarker = 'first-load'; });
      const everything = () => page.evaluate(() => performance.getEntriesByType('resource').length);
      const resources = await everything();
      const state = () => page.evaluate(() => ({
        marker: window.__loadedMarker || null,
        notice: !!document.querySelector('[data-page-day-notice]'),
        noticeVisible: (() => { const n = document.querySelector('[data-page-day-notice]'); return !!n && n.getBoundingClientRect().height > 0; })(),
      }));
      await page.clock.fastForward('02:00:00');
      await page.waitForTimeout(200);
      let st = await state();
      ok(requests.data === 1 && st.marker === 'first-load' && !st.notice,
        'later the same household day: no request, no reload, no notice', JSON.stringify(st));
      // The tab is hidden across midnight: nobody is there.
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      });
      await page.clock.fastForward('34:00:00');
      await page.waitForTimeout(500);
      st = await state();
      ok(requests.data === 1 && await everything() === resources && st.marker === 'first-load',
        'a hidden tab across the household day makes zero requests to /data.json or any route, and does not reload',
        JSON.stringify({ data: requests.data, resources: await everything(), was: resources, marker: st.marker }));
      // The person comes back: the page says it is old and still does nothing by itself.
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForTimeout(300);
      await page.clock.fastForward('00:10:00');
      await page.waitForTimeout(300);
      st = await state();
      ok(st.noticeVisible && st.marker === 'first-load' && requests.data === 1 && requests.status === 1,
        'back on the tab: a visible notice, exactly one passive status request, no reload or provider refresh', JSON.stringify(st));
      const noticeText = await page.locator('[data-page-day-notice]').innerText();
      ok(/^This page is from Aug 20\. Reload for today$/.test(noticeText.replace(/\s+/g, ' ').trim()), 'the notice reads: This page is from Aug 20. Reload for today', noticeText);
      // Only a click reloads, after the same confirmation as the "Reload Atlas" notice: Cancel reloads nothing.
      let confirmText = null;
      page.once('dialog', dialog => { confirmText = dialog.message(); dialog.dismiss(); });
      await page.locator('[data-page-day-reload]').click();
      await page.waitForTimeout(300);
      st = await state();
      ok(/^Reload now\? Unsaved input/.test(confirmText || '') && requests.data === 1 && st.marker === 'first-load',
        'Cancel in the confirmation reloads nothing', String(confirmText));
      page.once('dialog', dialog => dialog.accept());
      await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.locator('[data-page-day-reload]').click()]);
      await page.locator('#stack-root [data-stack-block="waterfall"] > *').first().waitFor({ state: 'attached' });
      st = await state();
      ok(requests.data === 2 && st.marker === null && !st.notice,
        'a click on Reload for today reloads once: a second /data.json request, a fresh page, no notice', JSON.stringify({ data: requests.data, st }));
      await page.close();
    }

    // At a real pay-period boundary, the day watcher also expires the two
    // current labels without touching the period, the bank date, or data.
    {
      const Payday = require('./ledger-simulator/payday-previous-day-budget');
      const realRead = fs.readFileSync;
      fs.readFileSync = (file, ...args) => file === Payday.IDENTITY
        ? JSON.stringify(Payday.IDENTITY_RULES) : realRead.call(fs, file, ...args);
      let before;
      try { before = await Payday.serve(Payday.bankReading({ requestDay: Payday.YESTERDAY })); }
      finally { fs.readFileSync = realRead; }
      assert.equal(before.observation.qualified, true);
      const { page, requests } = await open([before.data], { clockAt: Payday.YESTERDAY + 'T20:00:00Z' });
      const heading = page.locator('[data-stack-period-head]');
      const bills = page.locator('[data-stack-card="billsacct"] > summary');
      const figure = bills.locator('.sc-f');
      const beforeDate = await bills.locator('.sc-s').innerText();
      const range = await heading.locator('h2').innerText();
      assert.match(beforeDate, /Bank reading Aug 27/);
      assert.match(await heading.innerText(), /This pay period/);
      assert.match(await figure.innerText(), / now$/);
      await page.waitForTimeout(300); // Let the first-render timing beacon retire before testing the watcher.
      const timing = requests.timing;
      await page.clock.fastForward('24:00:00');
      await page.locator('[data-page-day-notice]').waitFor({ state: 'visible' });
      assert.doesNotMatch(await heading.innerText(), /This pay period/);
      assert.doesNotMatch(await figure.innerText(), / now$/);
      assert.equal(await bills.locator('.sc-s').innerText(), beforeDate);
      assert.equal(await heading.locator('h2').innerText(), range);
      assert.equal(requests.data, 1, 'no fetch or reload on payday');
      assert.equal(requests.timing, timing, 'no timing beacon for the label-only transition');
      await page.close();
    }

    assert.deepEqual(errors, [], 'no page errors');
    assert.deepEqual(external, [], 'no external requests');
    assert.deepEqual(writes, [], 'no writes');
    console.log(`PASS stale evidence never reads as Now or today: ${checks} checks`);
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exit(1); });
