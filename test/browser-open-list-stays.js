'use strict';
/* An open list stays open, and under the finger, when new figures arrive: the real page in Chromium on a phone (390 x 844, touch).
 * Invented figures only.
 *
 *   1. Bills, Budget, Savings (with its completed goals) and Bills account, each opened by a tap and scrolled into by a finger: a
 *      reading arrives with one more line above. The list is still open with the new figures, and the line the finger was on is
 *      where it was. Then the same with all of them open.
 *   2. The reading arrives while the finger is still down and scrolling: the line goes on with the finger.
 *   3. A line that is gone: the next one is where it was. Another pay period opens with its lists closed, as before.
 *
 * Failure it detects: a list that closes, or a page that jumps, under a reader's finger. Any failure blocks.
 *   CHROME_PATH=<browser> node test/browser-open-list-stays.js */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const H = require('./acceptance/harness');

const PUBLIC = path.join(__dirname, '..', 'public'), LISTS = ['bills', 'budget', 'savings', 'billsacct'];
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };
const day = n => '2026-10-' + String(n).padStart(2, '0');

// The household's reading; `more` puts one more line at the top of every list, `less` takes one away from the middle of the first.
function reading({ more = false, less = false } = {}) {
  const w = H.baseWorld(), some = (n, from, make) => Array.from({ length: n }, (_, i) => make(i + from));
  w.accounts.find(account => account.id === 'savings').value = 900;
  w.savingsPool = {};
  w.bills = some(more ? 9 : 8, more ? 0 : 1, i => ({ id: 'bill-' + i, label: 'Invented bill ' + i, frequency: 'once', date: day(14 + i), amount: 20 + i,
    confidence: 'confirmed', payingAccount: 'chequing-a' })).filter(bill => !(less && bill.id === 'bill-4'));
  w.budget = ['groceries', 'fuel', 'pets', 'restaurants', 'household', 'dale-guilt-free', 'amanda-guilt-free'].slice(more ? 0 : 1)
    .map((id, i) => ({ id, label: 'Invented ' + id, class: 'essential', plannedPayday: 30 + i, confidence: 'confirmed', from: ['Invented ' + id] }));
  w.commitments = [...some(more ? 9 : 8, more ? 0 : 1, i => ({ id: 'goal-' + i, label: 'Invented goal ' + i, date: '2026-11-' + (12 + i), amount: 50 + i, confidence: 'confirmed', sinkingFund: true })),
    { id: 'done', label: 'Invented finished goal', date: '2026-11-08', amount: 100, confidence: 'confirmed', sinkingFund: true, settledOn: day(12) }];
  w.tags = [{ id: 701, name: 'Invented goal tag' }];
  w.links = [{ tagId: 701, goalRef: { kind: 'commitment', id: 'done' }, occurrenceDate: '2026-11-08', effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  w.transactions = [H.lm({ id: 6999, date: day(12), amount: 100, category: 'Trip', tagIds: [701], account: 'savings', payee: 'Invented fair' }), ...some(more ? 11 : 10, 1, i => H.lm({ id: 7000 + i, date: day(i > 10 ? 14 : 10 + i % 4), amount: 10 + i, category: 'Groceries', account: 'chequing-a', payee: 'Invented shop ' + i }))];
  const { data, error } = H.dataOf(w);
  assert.equal(error, null);
  return data;
}

async function open(browser, second) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  const page = await context.newPage(), errors = [], first = reading();
  let land;
  const landed = new Promise(resolve => { land = resolve; });
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.setFixedTime(new Date('2026-10-14T19:00:00.000Z'));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://stack.test') return route.abort();
    if (url.pathname === '/data.json') {
      const refresh = url.searchParams.get('refresh'), running = { 'X-Atlas-Refresh-State': 'running' };
      if (!refresh) return route.fulfill({ json: first });
      if (refresh === 'force') return route.fulfill({ status: 202, json: first, headers: running });
      await landed;
      return route.fulfill({ json: second, headers: { 'X-Atlas-Observation-Qualified': 'true', 'X-Atlas-Refresh-Admission': 'eligible-for-display' } });
    }
    if (url.pathname.endsWith('.json')) return route.fulfill({ json: null });
    const file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] || 'application/octet-stream' });
  });
  await page.goto('http://stack.test/');
  await page.locator('#stack-root [data-stack-card="billsacct"]').waitFor();
  await page.waitForFunction(() => !document.querySelector('[data-boot-notice]'));
  await page.evaluate(() => document.fonts.ready);
  await page.locator('[data-stack-refresh]').tap();
  await page.waitForFunction(() => /^Refresh running/.test(document.querySelector('[data-boot-notice]')?.textContent));
  const touch = await context.newCDPSession(page);
  const finger = (type, y) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: y == null ? [] : [{ x: 120, y }] });
  // Two frames pace input only. They are not evidence that a scroll or layout has finished.
  const pace = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  // Wait for the actually rendered geometry to stop changing, including fonts and rows.
  // A bounded wait fails rather than hanging or treating a perpetually moving page as ready.
  // No expected row count, row name or position is used to decide when this wait ends.
  const still = async () => {
    await page.evaluate(() => { window.__openListQuiet = null; });
    await page.waitForFunction(() => {
      const sample = JSON.stringify([scrollY, document.documentElement.scrollHeight, innerHeight, innerWidth,
        ...[...document.querySelectorAll('.sc-card[open] li, .sc-card[open] summary')].map(node => {
          const box = node.getBoundingClientRect();
          return [box.top, box.left, box.width, box.height];
        })]);
      const now = performance.now(), prior = window.__openListQuiet;
      if (document.fonts.status !== 'loaded' || document.readyState !== 'complete' || !prior || prior.sample !== sample) {
        window.__openListQuiet = { sample, since: now, frames: 0 };
        return false;
      }
      return ++prior.frames >= 4 && now - prior.since >= 150;
    }, null, { timeout: 5000 });
  };
  // Register before the real touch scroll begins. Chromium's scrollend is not a frame count:
  // it includes inertial movement after touchEnd. Older browsers still get the geometry wait.
  const watchScrollEnd = () => page.evaluate(() => {
    const state = window.__openListScrollEnd = { supported: 'onscrollend' in document, seen: false, start: scrollY };
    const ended = () => {
      if (scrollY === state.start) return; // a delayed event from the initial instant positioning
      state.seen = true;
      document.removeEventListener('scrollend', ended);
    };
    if (state.supported) document.addEventListener('scrollend', ended);
  });
  const waitScrollEnd = () => page.waitForFunction(() => !window.__openListScrollEnd.supported ||
    window.__openListScrollEnd.seen, null, { timeout: 5000 });
  // The figures of the new reading stand on the page once the new line does (or the taken one is gone).
  const arrive = async () => { land(); await page.waitForFunction(at => App.data.liveOverlay.fetchedAt === at && !document.querySelector('[data-boot-notice]'), second.liveOverlay.fetchedAt); await still(); };
  return { page, errors, finger, pace, still, watchScrollEnd, waitScrollEnd, arrive, close: () => context.close() };
}
const lineAt = (page, y) => page.evaluate(y => { const line = document.elementFromPoint(120, y)?.closest('li'); return line && line.querySelector('.sc-n').textContent; }, y);
const placeOf = (page, name) => page.evaluate(name => {
  const line = [...document.querySelectorAll('.sc-card[open] li .sc-n')].find(node => node.textContent === name);
  return line ? line.getBoundingClientRect().top : null;
}, name);
const isOpen = (page, id) => page.locator(`[data-stack-card="${id}"]`).evaluate(card => card.open && card.querySelector('summary').getAttribute('aria-expanded') === 'true');
// The browser scrolls by whole pixels, lines stand on parts of one.
const near = (a, b, label) => assert.ok(a != null && b != null && Math.abs(a - b) < 2, `${label}: ${a} and ${b}`);

// A finger drags the page until line 5 of the list is in the middle of the screen, in steps a phone takes for a scroll.
async function dragTo(s, id, { lift = true } = {}) {
  const line = s.page.locator(`[data-stack-card="${id}"] li`).nth(4);
  await line.evaluate(node => window.scrollBy({ top: node.getBoundingClientRect().top - 560, behavior: 'instant' }));
  await s.still();
  if (lift) await s.watchScrollEnd();
  let y = 560;
  await s.finger('touchStart', y);
  const from = await s.page.evaluate(() => scrollY);
  while (y > 400) { y -= 16; await s.finger('touchMove', y); await s.pace(); }
  await s.page.waitForFunction(from => scrollY > from, from, { timeout: 5000 });
  assert.ok(await s.page.evaluate(() => scrollY) > from, id + ': control: the finger scrolls the page');
  if (lift) {
    await s.finger('touchEnd');
    await s.waitScrollEnd();
  }
  await s.still();
  return y;
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--no-sandbox'] });
  let checks = 0, number = 0, code = 0;
  const failed = [];
  const check = async (name, second, body) => {
    if (process.argv[2] && !name.includes(process.argv[2])) return;
    const s = await open(browser, second);
    number++; s.step = 1;
    try { await body(s); assert.deepEqual(s.errors, []); checks++; console.log('  PASS  ' + name); }
    catch (error) { failed.push(name); code ||= number * 10 + s.step; console.log('  FAIL  ' + name + '\n        ' + String(error.message).split('\n')[0]); }
    finally { await s.close(); }
  };
  // The browser makes a click of a tap, and tells of the opened list, after the tap itself has returned: the list is waited for.
  const tapOpen = async (s, id) => {
    await s.page.locator(`[data-stack-card="${id}"] > summary .sc-go`).tap();
    await s.page.locator(`[data-stack-card="${id}"][open] > summary[aria-expanded="true"]`).waitFor();
  };
  try {
    const more = reading({ more: true }), less = reading({ less: true });
    for (const ids of [...LISTS.map(id => [id]), LISTS]) {
      for (const lift of [true, false]) await check(ids.join(', ') + ' open, ' + (lift ? 'scrolled into' : 'the finger still down and scrolling'), more, async s => {
        for (const id of ids) await tapOpen(s, id);
        const completed = s.page.locator('.sc-completed');
        if (ids.includes('savings')) { await completed.locator('summary').tap(); await s.page.locator('.sc-completed[open]').waitFor(); }
        const before = await s.page.locator('.sc-card[open] li').count(), y = await dragTo(s, ids.at(-1), { lift });
        const name = await lineAt(s.page, y), place = await placeOf(s.page, name);
        assert.ok(name, 'control: the finger is on a line');
        s.step = 2;
        await s.arrive();
        s.step = 3;
        for (const id of ids) assert.equal(await isOpen(s.page, id), true, id + ' is still open');
        if (ids.includes('savings')) assert.equal(await completed.evaluate(node => node.open), true, 'the completed goals too');
        assert.equal(await s.page.locator('.sc-card[open] li').count(), before + ids.length, 'with the new line');
        s.step = 4;
        near(await placeOf(s.page, name), place, name + ' is where it was');
        s.step = 5;
        if (lift) return;
        const from = await s.page.evaluate(() => scrollY);
        for (let to = y; to > y - 96;) { to -= 16; await s.finger('touchMove', to); await s.pace(); }
        await s.page.waitForFunction(from => scrollY > from, from, { timeout: 5000 });
        await s.still();
        // Chromium smooths touch input: on a slow machine the page can stand a part of one 16 px step behind the finger when it is
        // first measured, and has caught up here. One step is allowed; a page that stops (96 off) or jumps is not.
        const end = await placeOf(s.page, name);
        assert.ok(end != null && Math.abs(end - (place - 96)) <= 16, `${name} goes on with the finger: ${end} and ${place - 96}`);
        await s.finger('touchEnd');
      });
    }
    await check('the line under the finger is gone', less, async s => {
      await tapOpen(s, 'bills');
      const line = s.page.locator('[data-stack-card="bills"] li', { hasText: 'Invented bill 4' }), y = await dragTo(s, 'bills', { lift: false });
      await s.page.evaluate(by => window.scrollBy({ top: by, behavior: 'instant' }), (await line.boundingBox()).y + 10 - y);
      await s.still();
      assert.equal(await lineAt(s.page, y), 'Invented bill 4', 'control: the finger is on it');
      const place = await placeOf(s.page, 'Invented bill 5');
      await s.arrive();
      await s.finger('touchEnd');
      await s.still();
      assert.equal(await line.count(), 0);
      near(await placeOf(s.page, 'Invented bill 5'), place, 'the next line is where it was');
    });
    await check('another pay period opens with its lists closed', more, async s => {
      await tapOpen(s, 'bills');
      const chip = s.page.locator('[data-stack-period][aria-pressed="false"]').last();
      const period = await chip.getAttribute('data-stack-period');
      await chip.evaluate(node => node.click());
      await s.page.waitForFunction(period => [...document.querySelectorAll('[data-stack-period][aria-pressed="true"]')]
        .some(node => node.getAttribute('data-stack-period') === period), period, { timeout: 5000 });
      assert.equal(await s.page.locator('.sc-card[open]').count(), 0);
    });
  } finally { await browser.close(); }
  if (failed.length) {
    // The public log hides the words of a failure but not the exit code: the first check that failed, and the step in it (24: check 2,
    // step 4). Said last, or scripts/run-browser-suite.js makes a 1 of it.
    process.on('exit', () => { process.exitCode = code; });
    console.error('failed (' + code + '): ' + failed.join('; '));
    process.exit();
  }
  console.log('PASS an open list stays open and under the finger (' + checks + ' checks)');
  process.exit(0);
})().catch(error => { console.error(error.stack); process.exit(1); });
