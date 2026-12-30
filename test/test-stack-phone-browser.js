'use strict';
// The Budget page on a phone: Back, the swipe on a sheet, the writing bar under the finger, and what light mode and large text do.
// Real Chromium at 390 px with touch, on the real server. `node test/test-stack-phone-browser.js` (skips when Playwright is absent).
//
// Failure it detects: Back leaving Atlas while a sheet or the chat is open; the chosen period or an unsent message lost by a
// reload, or more than these two kept; a sheet that cannot be swiped down, or that closes while its list is being read.
// Release decision: any failure blocks. Invented data only (test/fixtures/budget-surface-data.js); keys made for the run.
let chromium;
try { require.resolve('playwright'); ({ chromium } = require('playwright')); }
catch (_) { console.log('stack phone browser: skipped (Playwright not installed)'); process.exit(0); }
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createApplication } = require('../server.js');
const fx = require('./fixtures/budget-surface-data');
const Forecast = require('../public/forecast');
const { input, START, END, NEXT } = require('./fixtures/private-period-history-input');

const key = () => crypto.randomBytes(24).toString('base64url');
const PASS = key();
const ENV = { SITE_PASSWORD: PASS, SESSION_SECRET: key(), MONEY_WEBHOOK_URL: 'https://money.example.test/run', MONEY_WEBHOOK_KEY: key(), MONEY_REPLY_KEY: key() };
const say = console.log.bind(console);
console.log = () => {}; // the server's own timing lines
globalThis.fetch = async () => new Response(null, { status: 200 }); // Money accepts and never answers
let passed = 0;
async function check(name, fn) { await fn(); passed += 1; say('  ok ' + name); }
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (test, label, ms = 8000) => { const end = Date.now() + ms; while (!(await test())) { if (Date.now() > end) throw new Error('deadline: ' + label); await wait(40); } };

(async () => {
  say('=== the Budget page on a phone: real Chromium ===');
  const server = await new Promise(resolve => { const s = createApplication({ env: ENV, baseSource: async () => fx.served({ mortgageObligation: true }) }).listen(0, '127.0.0.1', () => resolve(s)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] });
  const sheet = '.stack-sheet', groceries = '[data-stack-sheet="budget:groceries"]';
  // Opened from a page before it, as from a link or the sign-in: Back has somewhere to go.
  async function open(options = {}, data = null) {
    const context = await browser.newContext({ viewport: { width: 390, height: 797 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce', ...options });
    const page = await context.newPage(), cdp = await context.newCDPSession(page), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await context.request.post(base + '/login', { form: { password: PASS } });
    if (data) await page.route(/\/data\.json/, route => route.fulfill({ json: data }));
    await page.goto(base + '/robots.txt'); await page.goto(base + '/');
    const ready = () => page.locator('#money-bot').waitFor(); await ready();
    const on = selector => page.locator(selector).count().then(n => n > 0);
    const chat = () => page.locator('#money-comp').isVisible();
    const back = async () => { await page.evaluate(() => history.back()); await wait(250); };
    const steps = () => page.evaluate(() => history.state?.atlasLayers || 0);
    const openSheet = async () => { await page.locator('[data-stack-card="budget"]').evaluate(d => { d.open = true; }); await page.locator(groceries).tap(); await page.locator(sheet).waitFor(); };
    const period = () => page.locator('.stack-period-range').first().textContent();
    // One finger from a point by dy, in steps; lifted unless held.
    const drag = async (x, y, dy, { steps: n = 12, ms = 25, lift = true } = {}) => {
      const at = y2 => [{ x, y: y2 }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(y) });
      for (let i = 1; i <= n; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(y + dy * i / n) }); await wait(ms); }
      if (lift) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const lift = () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    return { context, page, errors, ready, on, chat, back, steps, openSheet, period, drag, lift };
  }
  const done = async s => { assert.deepEqual(s.errors, []); await s.context.close(); };
  try {
    await check('Back closes an open sheet and stays; the next Back leaves', async () => {
      const s = await open(), { page } = s;
      await page.locator('[data-stack-period]').nth(3).tap(); const chosen = await s.period();
      await page.evaluate(() => window.scrollTo({ top: 300, behavior: 'instant' }));
      await s.openSheet(); const y = await page.evaluate(() => parseFloat(document.body.style.top || getComputedStyle(document.body).top));
      await s.back();
      assert.ok(!(await s.on(sheet)), 'the sheet is closed'); assert.equal(new URL(page.url()).pathname, '/');
      assert.equal(await s.period(), chosen, 'the same period'); assert.equal(await page.evaluate(() => -Math.round(scrollY)), Math.round(y), 'the same place');
      await s.back(); await until(() => page.url().endsWith('/robots.txt'), 'then it leaves');
      await done(s);
    });

    await check('Back closes the chat first, then the sheet behind it; settings count too', async () => {
      const s = await open(), { page } = s;
      await s.openSheet(); await page.locator('#money-bot').tap(); assert.ok(await s.chat()); await until(async () => (await s.steps()) === 2, 'two steps');
      await s.back(); assert.ok(!(await s.chat()) && await s.on(sheet), 'the chat');
      await s.back(); assert.ok(!(await s.on(sheet)), 'the sheet');
      await page.locator('#money-bot').tap(); await page.locator('#money-gear').tap(); await page.locator('#money-set').waitFor();
      await s.back(); assert.ok(!(await page.locator('#money-set').isVisible()) && !(await s.chat()), 'the settings');
      await s.back(); await until(() => page.url().endsWith('/robots.txt'), 'then it leaves');
      await done(s);
    });

    await check('what is closed by hand leaves no empty step, and the page keeps its place', async () => {
      const s = await open(), { page } = s;
      for (let i = 0; i < 3; i++) { await s.openSheet(); await page.locator('[data-stack-sheet-close]').tap(); }
      await page.locator('#money-bot').tap(); await page.evaluate(() => window.scrollTo({ top: 420, behavior: 'instant' })); await page.locator('#money-bot').tap();
      await until(async () => (await s.steps()) === 0, 'no step is left'); await wait(200);
      assert.equal(await page.evaluate(() => Math.round(scrollY)), 420, 'not put back to where the chat was opened');
      // Closed and opened again in one breath: the new sheet stays.
      await s.openSheet(); await page.evaluate(sel => { document.querySelector('[data-stack-sheet-close]').click(); document.querySelector(sel).click(); }, groceries); await wait(300);
      assert.ok(await s.on(sheet), 'the second sheet stays open'); await s.back(); assert.ok(!(await s.on(sheet)));
      await s.back(); await until(() => page.url().endsWith('/robots.txt'), 'one Back leaves');
      await done(s);
    });

    await check('a reload keeps the chosen period and the unsent message, on the same day and nothing else', async () => {
      const s = await open(), { page } = s, kept = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('atlas.stackVisit.v1')));
      const now = await s.period(); assert.equal(await kept(), null, 'nothing is kept at first');
      await page.locator('[data-stack-period]').nth(3).tap(); const chosen = await s.period(); assert.notEqual(chosen, now);
      await page.locator('#money-bot').tap(); await page.fill('#money-msg', 'The bakery was a pres');
      const value = await kept(); assert.deepEqual(Object.keys(value).sort(), ['day', 'draft', 'period']); assert.match(value.period + value.day, /^(\d{4}-\d\d-\d\d){2}$/); assert.equal(value.draft, 'The bakery was a pres');
      await page.reload(); await s.ready();
      assert.equal(await s.period(), chosen); await until(async () => (await page.inputValue('#money-msg')) === 'The bakery was a pres', 'the message');
      assert.equal(await s.steps(), 0, 'no step of the page before the reload');
      await page.locator('#money-bot').tap(); await page.press('#money-msg', 'Enter'); await until(async () => !(await kept()).draft, 'sent: forgotten');
      assert.ok(!JSON.stringify(await page.evaluate(() => ({ ...sessionStorage }))).includes('bakery'));
      await page.evaluate(() => { const k = 'atlas.stackVisit.v1', v = JSON.parse(sessionStorage.getItem(k)); sessionStorage.setItem(k, JSON.stringify({ ...v, day: '2026-01-01' })); });
      await page.reload(); await s.ready(); assert.equal(await s.period(), now, 'chosen on another day: the current period');
      await page.locator('[data-stack-period]').nth(3).tap(); await page.locator('[data-stack-now]').tap(); assert.equal(await kept(), null, 'Now forgets it');
      await done(s);
    });
    await check('while a saved close stands in for the current period, choosing the current one survives a reload', async () => {
      // As in test-follow-today-after-shell.js: today's income is held, so the page opens on the last saved close.
      const held = input({ day: NEXT }).data, asOf = held.meta.asOf;
      held.plan.opening = { ...held.plan.opening, asOf, incomeReconciliation: { status: 'unavailable', asOf, issues: [{ id: 'payroll', date: Forecast.addDays(asOf, 1), reason: 'posted-income-occurrence-unresolved' }] } };
      held.liveOverlay = { applied: true, effectiveAsOf: asOf, operatingPlan: 'unavailable', operatingPlanNote: Forecast.incomeReconciliationState(held.plan, asOf).reason, currentPeriodActuals: { transactionCoverage: 'complete' } };
      held.periodHistory = [{ schema: 'atlas-private-period-history-projection/v1', capturedAt: NEXT + 'T18:00:00Z', content: { kind: 'closing', closingState: 'complete-at-capture', asOf: END, period: { start: START, end: END, timezone: 'America/Vancouver' },
        publication: { incomeTotal: 3000, available: 3000, incomeTrust: 'calculated', income: [], otherIncome: { amount: 0 }, budgetHold: 0, balanceAfterDeductions: 3000 } } }];
      for (const [what, press] of [['Now', '[data-stack-now]'], ['the chip of the current period', '[data-stack-period="' + NEXT + '"]']]) {
        const s = await open({}, held), { page } = s, shown = () => page.locator('[data-stack-period][aria-pressed="true"]').getAttribute('data-stack-period');
        assert.equal(await shown(), START, 'positive control: by itself it opens on the saved close');
        await page.locator(press).tap(); assert.equal(await shown(), NEXT);
        await page.reload(); await s.ready(); assert.equal(await shown(), NEXT, what + ' survives');
        await page.locator('[data-stack-period="' + START + '"]').tap(); await page.reload(); await s.ready(); assert.equal(await shown(), START, 'and so does the way back');
        await done(s);
      }
    });

    await check('a sheet is swiped down to close: from its head, and from its list at the top', async () => {
      for (const reducedMotion of ['reduce', 'no-preference']) {
        const s = await open({ reducedMotion }), { page } = s;
        const box = () => page.locator(sheet).boundingBox(), gone = () => until(async () => !(await s.on(sheet)), 'closed (' + reducedMotion + ')', 1500);
        await s.openSheet(); let b = await box();
        await s.drag(195, b.y + 12, 60, { lift: false }); assert.ok(Math.abs((await box()).y - b.y - 60) < 3, 'it follows the finger: ' + ((await box()).y - b.y));
        await wait(120); await s.lift(); await wait(350); assert.equal(Math.round((await box()).y), Math.round(b.y), 'let go early it goes back');
        await s.drag(195, b.y + 12, 180); await gone(); assert.equal(await page.evaluate(() => getComputedStyle(document.body).position), 'static', 'the page is free again');
        await s.openSheet(); b = await box();
        // A quick flick from the list, shorter than a slow pull has to be. A busy machine can send it slowly: then once more.
        for (let i = 0; i < 4 && await s.on(sheet); i++) { await s.drag(195, b.y + b.height - 130, 80, { steps: 2, ms: 0 }); await wait(400); }
        await gone();
        await s.openSheet(); b = await box(); await s.drag(195, b.y + b.height - 130, -150); await wait(300); assert.ok(await s.on(sheet), 'upwards nothing closes');
        assert.equal(Math.round((await box()).y), Math.round(b.y)); await s.back(); assert.ok(!(await s.on(sheet)));
        await done(s);
      }
    });

    await check('a long list scrolls as before: a finger that pulls it back to its top does not close it', async () => {
      const s = await open({ viewport: { width: 390, height: 300 } }), { page } = s, top = () => page.locator(sheet).evaluate(e => Math.round(e.scrollTop));
      await s.openSheet(); assert.ok(await page.locator(sheet).evaluate(e => e.scrollHeight - e.clientHeight > 60), 'positive control: it is longer than the screen');
      await s.drag(195, 260, -160); await wait(300); const down = await top(); assert.ok(down > 40, 'the list scrolls: ' + down);
      await s.drag(195, 120, 170); await wait(400); assert.ok(await s.on(sheet), 'still open'); assert.ok((await top()) < down, 'and it scrolled back');
      await done(s);
    });

    await check('the cross takes a finger on 44 px and is drawn as before', async () => {
      const s = await open(), { page } = s; await s.openSheet();
      const cross = page.locator('[data-stack-sheet-close]'), b = await cross.boundingBox(); assert.deepEqual([b.width, b.height], [36, 36]);
      const hits = await cross.evaluate((e, m) => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; return [[-m, 0], [m, 0], [0, -m], [0, m]].map(([dx, dy]) => e.contains(document.elementFromPoint(x + dx, y + dy))); }, 21);
      assert.deepEqual(hits, [true, true, true, true]);
      await page.touchscreen.tap(b.x - 2, b.y + 18); await until(async () => !(await s.on(sheet)), 'closed from its margin');
      await done(s);
    });
    await check('the top holds the refresh with its time and, at the far right, Now; no info button and no panel behind it', async () => {
      const s = await open(), { page } = s;
      const controls = () => page.locator('.stack-top button').evaluateAll(list => list.filter(b => b.getClientRects().length).map(b => b.getAttribute('aria-label') || b.textContent.trim()));
      assert.deepEqual(await controls(), ['Refresh']);
      await page.locator('[data-stack-period]').nth(3).tap(); await page.locator('[data-stack-now]').waitFor(); assert.deepEqual(await controls(), ['Refresh', 'Now']);
      const right = sel => page.locator(sel).first().evaluate(e => Math.round(e.getBoundingClientRect().right));
      assert.equal(await right('[data-stack-now]'), await right('.stack-wf-block'), 'in line with the card below it');
      assert.equal(await page.locator('[data-stack-cash-info], [data-budget-cash-how], .stack-cash-evidence').count(), 0);
      assert.doesNotMatch(await page.locator('#stack-root').textContent(), /Back to overview|Money available|Cash until payday/);
      await done(s);
    });

    await check('a finger on the writing bar does not move the page behind it', async () => {
      const s = await open(), { page } = s, y = () => page.evaluate(() => Math.round(scrollY));
      await page.evaluate(() => window.scrollTo({ top: 120, behavior: 'instant' })); await page.locator('#money-bot').tap(); await wait(200);
      const start = await y(), bar = await page.locator('#money-bar').boundingBox();
      for (const x of [170, 72, 350]) { await s.drag(x, bar.y + 27, -170); await wait(250); assert.equal(await y(), start, 'from the field, the writer and Send'); }
      await s.drag(195, 300, -100); await wait(300); assert.ok(await y() > start + 40, 'positive control: beside the bar it scrolls');
      await done(s);
    });
    await check('large text: the dates stay in one piece; at a phone\'s own width nothing changes', async () => {
      const s = await open(), { page } = s;
      const look = async width => {
        await page.setViewportSize({ width, height: 700 }); await wait(120);
        return page.evaluate(() => {
          const lines = sel => { const range = document.createRange(); range.selectNodeContents(document.querySelector(sel)); return new Set([...range.getClientRects()].map(r => Math.round(r.top))).size; };
          document.querySelector('[data-stack-updated]').textContent = 'Dec 29, 12:02 a.m.'; // the longest usual one
          return { date: lines('[data-stack-updated]'), period: lines('.stack-period-range'), wide: document.documentElement.scrollWidth - innerWidth };
        });
      };
      for (const width of [339, 300, 260]) assert.deepEqual(await look(width), { date: 1, period: 1, wide: 0 }, width + ' px');
      for (const width of [340, 375, 390, 430]) { const at = await look(width); assert.ok(at.date === 1 && at.period === 1 && at.wide === 0, width + ' px: ' + JSON.stringify(at)); }
      await done(s);
    });

    await check('the bar above the page has the page\'s own colour, in light mode too', async () => {
      for (const colorScheme of ['light', 'dark']) {
        const s = await open({ colorScheme }), { page } = s;
        const [bar, body] = await page.evaluate(() => {
          const tag = [...document.querySelectorAll('meta[name="theme-color"]')].find(m => !m.media || matchMedia(m.media).matches), probe = document.createElement('i');
          probe.style.color = tag.content; document.body.append(probe); return [getComputedStyle(probe).color, getComputedStyle(document.body).backgroundColor];
        });
        assert.equal(bar, body, colorScheme); await done(s);
      }
    });
    say(`ALL STACK PHONE BROWSER CHECKS PASSED (${passed})`);
  } finally { await browser.close(); server.closeAllConnections(); server.close(); }
})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
