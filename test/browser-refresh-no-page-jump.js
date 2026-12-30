'use strict';
// A refresh moves nothing on the Budget page and lies over nothing (#2578; owner, Dale, 2026-12-29, about the bar it used to show:
// "there must be a better way"). Invented inputs only. Run with Playwright and Chromium available:
// CHROME_PATH=<browser> node test/browser-refresh-no-page-jump.js
// On GitHub it runs inside test/browser-page-day-notice-contrast.js, which the phone layout job already starts.
//
// Failure it detects: anything over a card or a button while a refresh runs, after it failed, or while a newer Atlas waits; a page
// that moves; old figures that do not say they are old; a typed message lost to the new version. Any failure blocks.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const fixture = require('./fixtures/figures-inputs/stack-card-summary.json').data;
const reading = at => ({ ...fixture, liveOverlay: { ...fixture.liveOverlay, observedAt: at, fetchedAt: at,
  currentPeriodActuals: { ...fixture.liveOverlay.currentPeriodActuals, lastSuccessfulSyncAt: at } } });
const data = reading('2026-08-20T22:30:00.000Z'), fresh = reading('2026-08-20T23:45:00.000Z');
const cold = { ...fixture, liveOverlay: { applied: false, operatingPlan: 'unavailable' } };
const PUBLIC = process.env.ATLAS_PUBLIC || path.join(__dirname, '..', 'public');
const types = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };

async function open(browser, viewport, { motion = 'reduce', first = null } = {}) {
  const page = await browser.newPage({ viewport, reducedMotion: motion });
  page.setDefaultTimeout(15000);
  const site = { errors: [], force: null, status: null, build: '1111111', loads: 0, dialogs: [], accept: false };
  page.on('pageerror', error => site.errors.push(error.message));
  page.on('dialog', dialog => { site.dialogs.push(dialog.message()); return site.accept ? dialog.accept() : dialog.dismiss(); });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://stack.test' || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/data.json') {
      const refresh = url.searchParams.get('refresh');
      const answer = refresh === 'force' ? await site.force : refresh === 'status' ? await site.status : first;
      return route.fulfill({ status: 200, json: data, ...answer });
    }
    if (['/periods.json', '/balance-history.json', '/running-build.json'].includes(url.pathname)) return route.fulfill({ json: null });
    const file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
    let body = fs.readFileSync(file);
    if (file.endsWith('index.html')) { body = body.toString().replace('Running build unavailable', 'Running commit ' + site.build); if (url.pathname === '/') site.loads++; }
    return route.fulfill({ body, contentType: types[path.extname(file)] || 'application/octet-stream' });
  });
  await page.goto('http://stack.test/');
  await page.waitForSelector('#stack-root [data-stack-period]');
  if (!first) await page.waitForFunction(() => document.querySelector('[data-stack-credit]') && !document.querySelector('[data-boot-notice]'));
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => { document.documentElement.style.scrollBehavior = 'auto'; });
  await settle(page);
  return { page, site };
}
const settle = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
const held = () => { let release; const answer = new Promise(resolve => { release = resolve; }); return { answer, release }; };
const scrollTo = async (page, at) => { await page.evaluate(at => window.scrollTo(0, at === 'end' ? document.documentElement.scrollHeight : at), at); await settle(page); };

// Where the page's own parts stand on the screen, how long the page is and how far it is scrolled.
const places = page => page.evaluate(() => ({ scroll: scrollY, length: document.documentElement.scrollHeight,
  tops: [...document.querySelectorAll('.stack-top, [data-stack-chips], .stack-period-head, [data-stack-block="waterfall"], [data-stack-card], [data-stack-credit]')]
    .map(el => Math.round(el.getBoundingClientRect().top * 10) / 10) }));
const moved = (a, b) => Math.max(Math.abs(a.scroll - b.scroll), Math.abs(a.length - b.length), ...a.tops.map((top, i) => Math.abs(top - b.tops[i])));
// What a tap hits, every 12 pixels over the whole screen: the nearest part of the page with a name. Compared with the same page
// before any refresh, so only something laid over it can change it.
const underFinger = page => page.evaluate(() => {
  const out = [];
  for (let y = 2; y < innerHeight; y += 12) for (let x = 6; x < innerWidth; x += 12) {
    const el = document.elementFromPoint(x, y)?.closest('button, summary, [data-stack-card], [data-stack-credit], [data-stack-block], .stack-top, #stack-root, aside, [data-boot-notice]');
    out.push(el ? el.tagName + [...el.attributes].filter(a => a.name.startsWith('data-') && a.name !== 'data-stack-watched').map(a => a.name + '=' + a.value).join() : '-');
  }
  return out;
});
const SPOTS = [0, 350, 'end'];
async function everywhere(page) {
  const all = [];
  for (const at of SPOTS) { await scrollTo(page, at); all.push(await underFinger(page)); }
  await scrollTo(page, 0);
  return all;
}
// The top line as it is seen, the line at the edge of the screen, and the sentence for a screen reader.
const top = page => page.evaluate(() => {
  const seen = el => { if (!el) return false; const s = getComputedStyle(el), r = el.getBoundingClientRect(); return s.visibility === 'visible' && r.width > 2 && r.height > 2; };
  const said = document.querySelector('[data-stack-said]'), when = document.querySelector('.stack-when'), arrow = document.querySelector('[data-stack-refresh]');
  const edge = document.querySelector('[data-stack-edge]'), notice = document.querySelector('[data-boot-notice]'), box = edge?.getBoundingClientRect();
  return { said: said?.textContent ?? '', saidSeen: !!said?.textContent && seen(said), time: document.querySelector('[data-stack-updated]').textContent, color: when && getComputedStyle(when).color,
    turns: getComputedStyle(arrow.querySelector('svg')).animationName, label: arrow.getAttribute('aria-label'),
    edge: seen(edge) ? { state: edge.className, top: box.top, height: box.height, wide: box.width === document.documentElement.clientWidth, taps: getComputedStyle(edge).pointerEvents } : null,
    notice: notice && { text: notice.textContent.trim(), role: notice.getAttribute('role'), seen: seen(notice), buttons: notice.querySelectorAll('button').length },
    wide: document.documentElement.scrollWidth <= document.documentElement.clientWidth };
});
const SALMON = 'rgb(255, 132, 119)';

async function refreshes(browser, viewport) {
  const { page, site } = await open(browser, viewport), at = viewport.width + ': ';
  const before = await places(page), free = await everywhere(page), quiet = await top(page);
  assert.ok(before.tops.length >= 6, 'the parts of the page are on it');
  // Owner Dec 30: the gap above the build line is 18px on phone and wide, not 76px; the lower room stays.
  const buildGap = await page.evaluate(() => {
    const root = document.querySelector('#stack-root'), build = document.querySelector('.running-build');
    const bottom = parseFloat(getComputedStyle(root).paddingBottom);
    return { gap: build.getBoundingClientRect().top - (root.getBoundingClientRect().bottom - bottom), below: getComputedStyle(build).marginBottom };
  });
  assert.ok(Math.abs(buildGap.gap - 18) < 1, at + 'gap above build line: ' + JSON.stringify(buildGap));
  assert.equal(buildGap.below, '12px', at + 'space below build line remains');
  assert.deepEqual([quiet.said, quiet.edge, quiet.notice, quiet.turns], ['', null, null, 'none'], 'control: without a refresh nothing is said');
  const measure = async (words, says) => {
    await page.waitForFunction(words => document.querySelector('[data-boot-notice]')?.textContent.startsWith(words), words);
    await settle(page);
    const label = at + '"' + words + '": ', now = await top(page), after = await places(page);
    console.log('  ' + at + JSON.stringify({ jump: moved(before, after), said: now.said, time: now.time, notice: now.notice.text }));
    assert.equal(moved(before, after), 0, label + 'nothing on the page moves');
    assert.deepEqual(await everywhere(page), free, label + 'every card and button is as free to tap as before, at the top, further down and at the end');
    assert.deepEqual([now.notice.role, now.notice.seen, now.notice.buttons], ['status', false, 0], label + 'the sentence is there for a screen reader and lies over nothing');
    assert.equal(now.time, quiet.time, label + 'the time stays that of the figures');
    assert.ok(now.saidSeen && now.wide, label + 'the word beside the time is seen, and the line fits');
    assert.equal(now.said, says === 'failed' ? 'Not updated \u00b7' : 'Updating \u00b7', label);
    assert.equal(now.color === SALMON, says === 'failed', label + 'the salmon tone is for a failure');
    assert.equal(now.edge, null, label + 'with the top line in view there is no other sign');
  };
  // Further down the line at the edge says it; coming back up, the top line does.
  const further = async state => {
    await scrollTo(page, 350);
    const { edge } = await top(page);
    assert.deepEqual(edge, { state: 'stack-edge is-' + state, top: 0, height: 3, wide: true, taps: 'none' }, at + 'further down a line of 3 pixels says it, and takes no tap');
    await scrollTo(page, 0);
    assert.equal((await top(page)).edge, null);
  };

  // Pressed, waiting for the answer; accepted and running; then a status that cannot be read.
  const force = held(), status = held();
  site.force = force.answer; site.status = status.answer;
  await page.locator('[data-stack-refresh]').click();
  await measure('Refreshing…', 'updating');
  await further('updating');
  force.release({ status: 202, headers: { 'X-Atlas-Refresh-State': 'running' } });
  await measure('Refresh running in the background.', 'updating');
  await scrollTo(page, 350);
  status.release({ status: 500 });
  await page.waitForFunction(() => document.querySelector('[data-stack-edge].is-failed'));
  await further('failed');
  await scrollTo(page, 350);
  assert.equal((await top(page)).edge, null, at + 'once the top line was seen, the edge no longer says that it failed');
  await scrollTo(page, 0);
  await measure('Refresh status could not be confirmed.', 'failed');
  // The arrow tries again: refused, then it works, and figures and time change by themselves.
  site.force = Promise.resolve({ status: 503 });
  await page.locator('[data-stack-refresh]').click();
  await measure('Provider refresh failed.', 'failed');
  const again = held();
  site.force = Promise.resolve({ status: 202, headers: { 'X-Atlas-Refresh-State': 'running' } }); site.status = again.answer;
  await page.locator('[data-stack-refresh]').click();
  await measure('Refresh running in the background.', 'updating');
  again.release({ json: fresh, headers: { 'X-Atlas-Observation-Qualified': 'true' } });
  await page.waitForFunction(time => document.querySelector('[data-stack-updated]').textContent !== time, quiet.time);
  const done = await top(page);
  assert.deepEqual([done.said, done.edge, done.notice], ['', null, null], at + 'then nothing is said any more');
  assert.notEqual(done.color, SALMON);
  assert.equal(moved(before, await places(page)), 0);
  assert.equal(site.loads, 1, at + 'without loading the page again');
  assert.deepEqual(site.errors, []);
  await page.close();
}

async function motion(browser) {
  const { page, site } = await open(browser, { width: 390, height: 844 }, { motion: 'no-preference' });
  site.force = held().answer;
  await page.locator('[data-stack-refresh]').click();
  await page.waitForFunction(() => document.documentElement.dataset.refreshSays === 'updating');
  const now = await top(page);
  assert.deepEqual([now.turns, now.said, now.saidSeen], ['stack-turn', 'Updating \u00b7', false], 'the arrow turns; the word is for a screen reader');
  assert.deepEqual(site.errors, []);
  await page.close();
}

// The page as it opens over older figures while the server reads, and as it opens with none.
async function opening(browser) {
  const running = json => ({ json, headers: { 'X-Atlas-Refresh-State': 'running' } });
  const kept = { ...data, liveOverlay: { ...data.liveOverlay, retainedRefresh: { observedAt: '2026-08-20T22:30:00.000Z', asOf: data.meta.asOf, attempt: { source: null, qualified: false, checkedAt: null, reason: null } } } };
  // Both cold and retained refreshes have a screen-reader sentence only; the heading arrow is the single control.
  for (const [json, words, dated] of [[kept, 'Updating. Showing the last complete refresh.', true], [cold, 'Updating. Current data is not available yet.', false]]) {
    const { page, site } = await open(browser, { width: 390, height: 844 }, { first: running(json) });
    site.status = running(json);
    await page.waitForFunction(words => document.querySelector('[data-boot-notice]')?.textContent.startsWith(words), words);
    const now = await top(page);
    assert.deepEqual([now.notice.role, now.notice.seen, now.notice.buttons], ['status', false, 0], words + ' polite status, no visible box or second refresh control');
    assert.ok(now.saidSeen && /^Updating/.test(now.said) && (!dated || /^Aug 20, 3:30/.test(now.time)), words + ' the top line says it; any older time stays: ' + now.said + ' ' + now.time);
    site.status = Promise.resolve({ status: 500 });
    await page.waitForFunction(() => document.documentElement.dataset.refreshSays === 'failed');
    const failed = await top(page);
    assert.deepEqual([failed.notice.role, failed.notice.seen, failed.notice.buttons, failed.turns, failed.time], ['status', false, 0, 'none', now.time], 'failure stops arrow, keeps time and does not make a box');
    assert.deepEqual(site.errors, []);
    await page.close();
  }
}

// A newer Atlas is waiting: a dot at the arrow, nothing else, and the arrow loads it.
async function newer(browser) {
  const { page, site } = await open(browser, { width: 390, height: 844 });
  await page.evaluate(() => { const field = document.createElement('textarea'); field.id = 'money-msg'; field.hidden = true; document.body.append(field); });
  const before = await places(page), free = await everywhere(page);
  const dot = () => page.locator('[data-stack-refresh]').evaluate(el => { const s = getComputedStyle(el, '::after'); return s.content === 'none' ? null : [s.width, s.backgroundColor]; });
  assert.equal(await dot(), null);
  site.build = '2222222';
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await page.waitForSelector('[data-app-release]', { state: 'attached' });
  await settle(page);
  assert.deepEqual(await dot(), ['9px', 'rgb(34, 212, 92)'], 'a small green dot');
  assert.equal(moved(before, await places(page)), 0);
  assert.deepEqual(await everywhere(page), free, 'a newer Atlas lies over nothing');
  const now = await top(page);
  assert.deepEqual([now.label, now.said, now.saidSeen], ['Load the new version of Atlas', 'New version \u00b7', true], 'and a word beside the time');
  // Half a message: it asks, and No keeps everything.
  const type = text => page.evaluate(text => { const field = document.getElementById('money-msg'); field.value = text; field.dispatchEvent(new Event('input', { bubbles: true })); }, text);
  await type('half a mess');
  await page.locator('[data-stack-refresh]').click();
  assert.equal(site.dialogs.length, 1);
  assert.match(site.dialogs[0], /^What you are writing to Money stays in the chat\./);
  assert.deepEqual([site.loads, await page.inputValue('#money-msg')], [1, 'half a mess']);
  // An open list asks too.
  await type('');
  await page.evaluate(() => document.querySelector('#stack-root [data-stack-sheet]').click());
  await page.locator('.stack-sheet-close').waitFor();
  await page.evaluate(() => document.querySelector('[data-stack-refresh]').click());
  assert.match(site.dialogs[1], /The open list will close/);
  assert.equal(await page.locator('.stack-sheet-close').count(), 1);
  await page.locator('.stack-sheet-close').click();
  await page.locator('.stack-sheet-close').waitFor({ state: 'detached' });
  // Yes: what stands in the field is kept. The chat's own open messages: test-money-chat-browser.js.
  await type('half a mess');
  site.accept = true;
  await Promise.all([page.waitForNavigation(), page.locator('[data-stack-refresh]').click()]);
  await page.waitForSelector('#stack-root [data-stack-period]');
  assert.equal(site.loads, 2);
  assert.match(await page.evaluate(() => JSON.stringify({ ...sessionStorage })), /half a mess/, 'the text is kept over the reload');
  assert.deepEqual([await dot(), await page.locator('[data-app-release]').count()], [null, 0]);
  // Nothing typed and nothing open: no question.
  await page.evaluate(() => sessionStorage.clear());
  site.build = '3333333';
  await page.evaluate(() => { const now = Date.now(); Date.now = () => now + 30000; dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
  await page.waitForSelector('[data-app-release]', { state: 'attached' });
  const asked = site.dialogs.length;
  await Promise.all([page.waitForNavigation(), page.locator('[data-stack-refresh]').click()]);
  assert.deepEqual([site.dialogs.length, site.loads], [asked, 3], 'one tap loads it');
  assert.deepEqual(site.errors, []);
  await page.close();
}

async function run(browser) {
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 640 }, { width: 1280, height: 900 }]) await refreshes(browser, viewport);
  await motion(browser); await opening(browser); await newer(browser);
}
module.exports = { run };

if (require.main === module) (async () => {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try { await run(browser); } finally { await browser.close(); }
  console.log('PASS a refresh moves nothing on the page and lies over nothing');
})().catch(error => { console.error(error); process.exitCode = 1; });
