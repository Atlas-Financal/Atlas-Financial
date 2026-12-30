'use strict';
// #2721: a Budget page left open over a payday. In real Chromium with the real public/ files, on a phone and wide, over the
// payday border of October 22 to 23, 2026 in Vancouver (midnight there is 07:00Z). Both readings are what the server's own
// refresh (Live.fromObservation) makes of one invented ledger before and after that midnight; the page gets them as the
// server hands them out: the old one, "a refresh is running", then the new one.
//
// Failure it detects: the ended period keeps standing there, or the new one stands there without its name; a page that
// reads by itself while nobody is there; an open list or a half-typed message lost to the change; a page that takes itself
// for an old one after it has been brought up to date. Release decision: any failure blocks.
// Run with Playwright and Chromium available: CHROME_PATH=<browser> node test/browser-open-page-over-payday.js
// On GitHub it runs inside test/browser-page-day-notice-contrast.js, which the phone layout job already starts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Live = require('../scripts/live-plan');
const H = require('./acceptance/harness');

const root = path.join(__dirname, '..');
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' \u2014 ' + detail : '')); checks++; console.log('  PASS  ' + label); };

const ENDED = '2026-10-09', LAST_DAY = '2026-10-22', NEW = '2026-10-23';
const EVENING = '2026-10-23T05:30:00Z', MORNING = '2026-10-23T15:00:00Z'; // 22:30 on the last day, 08:00 on payday
function reading(instant, day, paid) {
  const w = H.baseWorld(day), pay = date => H.lm({ date, amount: -1400, account: 'chequing-a', category: 'Payroll', payee: 'Invented employer' });
  w.budget[0].plannedPayday = 300;
  w.transactions = [pay(ENDED), H.lm({ date: '2026-10-15', amount: 45.5, account: 'chequing-a', category: 'Groceries', payee: 'Invented Market' }), ...(paid ? [pay(NEW)] : [])];
  if (paid) w.accounts.find(a => a.id === 'chequing-a').value += 1400;
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.fetchedAt = instant;
  for (const account of payload.plaid_accounts) account.balance_last_update = instant;
  const { data } = Live.fromObservation({ payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] });
  assert.equal(data.liveOverlay.applied, true); assert.equal(data.meta.asOf, day);
  return data;
}
const OLD = reading(EVENING, LAST_DAY, false), FRESH = reading(MORNING, NEW, true);
// What the server serves after a refresh on payday that brought nothing: the old reading, with the time of the attempt.
const FAILED = { ...OLD, liveOverlay: { ...OLD.liveOverlay, retainedRefresh: { observedAt: OLD.liveOverlay.observedAt || EVENING, asOf: LAST_DAY,
  attempt: { source: 'provider', qualified: false, checkedAt: null, attemptedAt: MORNING, reason: 'live-observation-unavailable' } } } };
const LOADING = { ...OLD, liveOverlay: { applied: false, operatingPlan: 'unavailable', pictureLoading: true } };
const KEPT = { ...FAILED, liveOverlay: { ...FAILED.liveOverlay, retainedRefresh: { ...FAILED.liveOverlay.retainedRefresh,
  attempt: { ...FAILED.liveOverlay.retainedRefresh.attempt, attemptedAt: null } } } };

async function open(browser, viewport) {
  const page = await browser.newPage({ viewport, reducedMotion: 'reduce', hasTouch: viewport.width < 700, isMobile: viewport.width < 700 });
  const site = { page, errors: [], asked: [], refresh: 'good', running: 0 };
  page.on('pageerror', e => site.errors.push(e.message));
  await page.clock.install({ time: new Date(EVENING) });
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.origin !== 'http://stack.test') return route.abort();
    if (u.pathname === '/data.json') {
      const how = u.searchParams.get('refresh') || 'open'; site.asked.push(how);
      const first = site.asked.length === 1, state = headers => ({ 'content-type': 'application/json', ...headers });
      if (first) return route.fulfill({ json: OLD });
      if (site.restart) {
        if (how === 'status' && site.restart === 'fresh') {
          return route.fulfill({ json: FRESH, headers: state({ 'X-Atlas-Observation-Qualified': 'true' }) });
        }
        return route.fulfill({ json: site.restart === 'kept' ? KEPT : LOADING,
          headers: state({ 'X-Atlas-Refresh-State': 'running' }) });
      }
      if (how !== 'status') { // an open or the button: the page keeps what there is while the server reads
        if (how === 'open' && site.failed && site.down) return site.down === 'line' ? route.abort('connectionreset') : route.fulfill({ status: 503, json: { error: 'data unavailable' } });
        if (how === 'open' && site.failed) return route.fulfill({ json: FAILED, headers: state({ 'X-Atlas-Observation-Qualified': 'false' }) });
        site.running = 1;
        return route.fulfill({ status: how === 'force' ? 202 : 200, json: { ...OLD, liveOverlay: { ...OLD.liveOverlay, retainedRefresh: { observedAt: EVENING, asOf: LAST_DAY, attempt: { source: null, qualified: false, checkedAt: null, attemptedAt: null, reason: 'current-observation-unavailable' } } } },
          headers: state({ 'X-Atlas-Refresh-State': 'running' }) });
      }
      if (site.running-- > 0) return route.fulfill({ json: OLD, headers: state({ 'X-Atlas-Refresh-State': 'running' }) });
      if (site.refresh === 'bad') { site.failed = true; return route.fulfill({ json: FAILED, headers: state({ 'X-Atlas-Observation-Qualified': 'false' }) }); }
      return route.fulfill({ json: FRESH, headers: state({ 'X-Atlas-Observation-Qualified': 'true' }) });
    }
    if (['/periods.json', '/balance-history.json', '/running-build.json'].includes(u.pathname)) return route.fulfill({ json: null });
    if (u.pathname === '/client-timing') return route.fulfill({ status: 204, body: '' });
    const file = path.join(root, 'public', u.pathname === '/' ? 'index.html' : u.pathname.slice(1));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] || 'application/octet-stream' });
  });
  await page.goto('http://stack.test/');
  await page.waitForFunction(() => !document.querySelector('[data-boot-notice]') && document.querySelector('.stack-period-chip'), null, { timeout: 30000 });
  // Money's writing field is on the page only with the server's settings; the page keeps the text of any field with this id.
  await page.evaluate(() => { const field = document.createElement('textarea'); field.id = 'money-msg'; document.body.append(field); });
  site.look = () => page.evaluate(() => {
    const shown = el => !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
    const chip = document.querySelector('[data-stack-period-now]');
    return { period: document.querySelector('.stack-period-range')?.textContent, name: shown(chip) ? chip.textContent.trim() : null,
      current: document.querySelector('[data-stack-period][aria-current]')?.dataset.stackPeriod, chosen: document.querySelector('[data-stack-period][aria-pressed="true"]')?.dataset.stackPeriod,
      old: document.documentElement.getAttribute('data-page-day-passed'), notice: !!document.querySelector('[data-page-day-notice]'),
      says: document.querySelector('[data-boot-notice]')?.textContent.trim() || null,
      budget: shown(document.querySelector('[data-stack-pile]')) };
  });
  site.night = async () => { await page.clock.setFixedTime(new Date(MORNING)); await page.clock.runFor(61000); await page.waitForTimeout(150); };
  const turn = hidden => page.evaluate(hidden => {
    for (const [key, value] of [['hidden', hidden], ['visibilityState', hidden ? 'hidden' : 'visible']]) Object.defineProperty(document, key, { configurable: true, get: () => value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  site.away = () => turn(true); site.back = () => turn(false);
  // The page follows a refresh on its own clock, which stands still here.
  site.until = async (is, what) => { for (let i = 0; i < 60; i++) { if (await is()) return; await page.clock.runFor(1000); await page.waitForTimeout(50); } throw new Error('deadline: ' + what + ' ' + JSON.stringify(await site.look()) + ' ' + site.asked); };
  site.done = async () => { ok(site.errors.length === 0, 'no page errors', site.errors.join('; ')); await page.close(); };
  return site;
}
const right = l => l.current === NEW && l.chosen === NEW && l.name === 'This pay period' && l.old === null && !l.notice;

async function run(browser) {
  for (const [name, viewport] of [['phone', { width: 390, height: 844 }], ['wide', { width: 1280, height: 860 }]]) {
    console.log(name + ': 1. nobody is there: the page says it is old and reads nothing; whoever comes back gets the right period by its name');
    {
      const s = await open(browser, viewport), before = await s.look();
      ok(before.chosen === ENDED && before.name === 'This pay period' && before.old === null, 'on the last evening the period that is running stands there by its name', JSON.stringify(before));
      await s.page.fill('#money-msg', 'half a mess'); await s.away(); await s.night();
      const asleep = await s.look();
      ok(asleep.old === LAST_DAY && s.asked.length === 1, 'over midnight nothing was read', s.asked.join());
      ok(asleep.name === null, 'and the ended period is no longer called the running one', JSON.stringify(asleep));
      await s.back(); await s.until(async () => (await s.look()).chosen === NEW, 'the new period');
      const after = await s.look(); ok(right(after), 'back at the tab the new period stands there by its name', JSON.stringify(after));
      ok(s.asked.filter(how => how !== 'status').join() === 'open,open', 'with one ordinary read, as if the page had been opened', s.asked.join());
      ok(await s.page.inputValue('#money-msg') === 'half a mess', 'what was half typed is still there');
      const asked = s.asked.length; await s.away(); await s.back(); await s.page.clock.runFor(120000); await s.page.waitForTimeout(150);
      ok(s.asked.length === asked && right(await s.look()), 'and from then on it is a page of today: nothing more is read, nothing is marked');
      await s.page.clock.setFixedTime(new Date('2026-10-25T15:00:00Z')); await s.page.clock.runFor(61000); await s.page.waitForTimeout(150); const later = await s.look();
      await s.page.evaluate(() => App.rerender()); ok(later.old === NEW && later.current === NEW && (await s.look()).old === NEW, 'two days on it is old again, counted from the reading it has, also after it is drawn again', JSON.stringify(later));
      await s.done();
    }

    console.log(name + ': 2. the refresh button after midnight');
    {
      const s = await open(browser, viewport);
      await s.night(); await s.page.locator('[data-stack-refresh]').first().evaluate(e => e.click());
      await s.until(async () => (await s.look()).current === NEW, 'the refresh'); const after = await s.look();
      ok(right(after), 'the new period stands there by its name', JSON.stringify(after)); await s.done();
    }

    console.log(name + ': 3. an open list stays open, and the page moves on when it is closed');
    {
      const s = await open(browser, viewport); const row = s.page.locator('[data-stack-sheet^="budget:"]', { hasText: 'Groceries' }).first();
      await row.evaluate(e => e.click()); await s.page.locator('.stack-sheet-tx').waitFor(); const list = await s.page.locator('.stack-sheet').innerText(); ok(/Invented Market/.test(list), 'a list of purchases is open');
      await s.away(); await s.night(); await s.back(); await s.until(async () => s.asked.at(-1) === 'status' && s.running < 0, 'the new reading'); await s.page.waitForTimeout(400);
      ok(await s.page.locator('.stack-sheet').count() === 1 && await s.page.locator('.stack-sheet').innerText() === list, 'it is still open and unchanged');
      await s.page.locator('[data-stack-sheet-close]').first().evaluate(e => e.click()); await s.until(async () => (await s.look()).chosen === NEW, 'moved on');
      const after = await s.look(); ok(right(after), 'closed, the new period stands there by its name', JSON.stringify(after)); await s.done();
    }

    console.log(name + ': 4. a period somebody chose stays, by its right name');
    {
      const s = await open(browser, viewport), past = await s.page.evaluate(ended => [...document.querySelectorAll('[data-stack-period]')].map(e => e.dataset.stackPeriod).filter(day => day < ended).at(-1), ENDED);
      ok(past < ENDED, 'an older period is there to choose', past); await s.page.locator(`[data-stack-period="${past}"]`).evaluate(e => e.click());
      await s.away(); await s.night(); await s.back(); await s.until(async () => (await s.look()).current === NEW, 'the new reading');
      const after = await s.look(); ok(after.chosen === past && after.name !== 'This pay period' && after.old === null, 'it still stands there', JSON.stringify(after));
      await s.page.locator(`[data-stack-period="${ENDED}"]`).evaluate(e => e.click()); ok((await s.look()).name === 'Last pay period', 'and the ended one is the last pay period'); await s.done();
    }

    console.log(name + ': 5. the running period, tapped before payday, is a choice too (#2242): it stays, and is called what it is now');
    {
      const s = await open(browser, viewport); await s.page.locator(`[data-stack-period="${ENDED}"]`).evaluate(e => e.click()); await s.away(); await s.night(); await s.back(); await s.until(async () => (await s.look()).current === NEW, 'the new reading');
      const after = await s.look(); ok(after.chosen === ENDED && after.name === 'Last pay period' && after.old === null, 'the last pay period', JSON.stringify(after)); await s.done();
    }

    console.log(name + ': 6. the read on payday brings nothing: the calendar rolls all the same, as after a reload');
    {
      const s = await open(browser, viewport); s.refresh = 'bad'; await s.away(); await s.night(); await s.back(); await s.until(async () => (await s.look()).chosen === NEW, 'the calendar');
      const after = await s.look(); ok(right(after), 'the new period stands there by its name', JSON.stringify(after)); await s.done();
    }

    console.log(name + ': 7. and when the second read fails as well, or nobody is there for it any more, the page says so');
    for (const [how, reads] of [['server', 2], ['line', 2], ['nobody', 1]]) {
      const s = await open(browser, viewport); s.refresh = 'bad'; s.down = how; await s.away(); await s.night(); await s.back();
      if (how === 'nobody') { await s.until(async () => s.asked.includes('open') && s.asked.filter(a => a === 'open').length === 2, 'the first read'); await s.away(); }
      await s.until(async () => (await s.look()).says, 'what the refresh said'); const after = await s.look();
      ok(/^Refresh withheld\. This page has not been updated\./.test(after.says) && after.old === LAST_DAY && after.chosen === ENDED && after.name === null, how + ': nothing came, and it is said', JSON.stringify(after));
      ok(s.asked.slice(1).filter(a => a === 'open').length === reads, how + ': ' + reads + ' read(s)', s.asked.join());
      if (how === 'nobody') { s.down = null; await s.back(); await s.until(async () => (await s.look()).chosen === NEW, 'back again'); const later = await s.look(); ok(right(later) && later.says === null, 'whoever comes back later gets the right period, and the old sentence is gone', JSON.stringify(later)); }
      await s.done();
    }

    console.log(name + ': 8. the server restarts while the page is left open across payday');
    {
      const s = await open(browser, viewport);
      await s.page.fill('#money-msg', 'draft across restart');
      await s.away();
      await s.night();
      ok((await s.look()).old === LAST_DAY && s.asked.join() === 'open', 'the old tab stays quiet over payday');
      await s.page.evaluate(() => {
        const draw = periodDrawn;
        window.loadingDraws = 0;
        periodDrawn = (end, data) => {
          if (data?.liveOverlay?.pictureLoading) window.loadingDraws++;
          draw(end, data);
        };
      });
      s.restart = 'loading';
      await s.back();
      await s.until(async () => (await s.look()).says === 'Loading', 'the restarted server is still loading');
      await s.page.clock.runFor(61000);
      const loading = await s.look();
      ok(loading.says === 'Loading' && !loading.budget && loading.old === null && !loading.notice,
        'Loading shows neither old figures nor the dated-page notice', JSON.stringify(loading));
      ok(await s.page.evaluate(() => window.loadingDraws) === 0, 'Loading does not announce a drawn pay period');
      s.restart = 'kept';
      await s.until(async () => (await s.look()).budget, 'the attested saved picture');
      ok((await s.look()).says.startsWith('Updating. Showing the last complete refresh.'),
        'the saved picture is shown while the provider answers');
      s.restart = 'fresh';
      await s.until(async () => right(await s.look()), 'the new pay period after restart');
      ok(s.asked.filter(how => how !== 'status').join() === 'open,open', 'the return used one ordinary read');
      ok(await s.page.inputValue('#money-msg') === 'draft across restart', 'the typed draft survived the restart');
      await s.done();
    }
  }
  console.log(`\nPASS ${checks} checks: a page left open over a payday (#2721)`);
}
module.exports = { run };

if (require.main === module) (async () => {
  const browser = await require('playwright').chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  try { await run(browser); } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
