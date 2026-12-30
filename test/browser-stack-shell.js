'use strict';
/* B1, the Stack Wallet page shell, in a real browser: real App.boot, the real public/ files, invented data only
 * (test/fixtures/budget-surface-data.js served for /data.json by route interception; no server, no household data).
 *
 *   1. B7, the switch-over: with no query (and with ?view=stack) the Stack page is the Budget page. (The old page, its
 *      ?view=classic route and the fall-back to it are gone; a failure to draw shows the Stack page's own retry state,
 *      proved by test-stack-retry-state.js.)
 *   6. Freshness: Last updated is the sync instant; for a retained refresh with none, that refresh's own time (a failed
 *      attempt never advances it); an undated retained refresh withholds figures without disabling the shell.
 *   2. ?view=stack: the shell draws the title "Budget", the quiet "Last updated" line from
 *      the overlay's sync instant, and one timeline chip per published pay period with its
 *      date, the current period marked and selected.
 *   3. Every printed amount is the published value it names: a chip prints its period's stackSummary.surplus amount,
 *      coral when negative, and nothing at all when none is published (never $0). Checked with invented published
 *      values (whole dollars, cents, negative, absent) and with main's engine (#1426 publishes stackSummary.surplus).
 *   The running-build label stays visible on the Stack page (B7), so the other-markup-hidden checks exclude it.
 *   4. Tapping a chip selects it; every registered block is called with ctx = { data, plan, recommendation,
 *      selectedPeriodKey, Forecast }, and the key follows the tap. "Now" returns to the current period.
 *
 * Optional: STACK_SHELL_SHOTS=<dir> writes before/after screenshots (390 and 1440, light and dark).
 * `node test/browser-stack-shell.js`
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const fx = require('./fixtures/budget-surface-data');

const root = path.join(__dirname, '..');
const SYNC_AT = '2026-08-20T16:10:00.000Z', READ_AT = '2026-08-20T18:00:00.000Z'; // the fixture's reading, later that day
const shots = process.env.STACK_SHELL_SHOTS || null;
let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };

function served() {
  const d = fx.served({ mortgageObligation: true });
  d.liveOverlay.currentPeriodActuals.lastSuccessfulSyncAt = SYNC_AT;
  return d;
}
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };
async function open(browser, { query = '', blockStack = false, width = 390, theme = 'light', tamperShell = null, js = true, mutate = null, missing = [] } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 1000 }, colorScheme: theme, reducedMotion: 'reduce', javaScriptEnabled: js });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.origin !== 'http://stack.test') return route.abort();
    if (u.pathname === '/data.json') { const d = served(); if (mutate) mutate(d); return route.fulfill({ json: d }); }
    if (['/periods.json', '/balance-history.json', '/running-build.json'].includes(u.pathname)) return route.fulfill({ json: null });
    if (blockStack && /^\/stack[.-]/.test(u.pathname)) return route.fulfill({ status: 404, body: '' });
    if (missing.includes(u.pathname)) return route.fulfill({ status: 404, body: '' });
    const file = path.join(root, 'public', u.pathname === '/' ? 'index.html' : u.pathname.slice(1));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
    let body = fs.readFileSync(file);
    if (tamperShell && u.pathname === '/stack-shell.js') body = tamperShell(body.toString('utf8'));
    return route.fulfill({ body, contentType: TYPES[path.extname(file)] || 'application/octet-stream' });
  });
  await page.goto('http://stack.test/' + query);
  if (js) await page.waitForFunction(() => !document.querySelector('[data-boot-notice]'), null, { timeout: 30000 });
  return { page, errors };
}
// The time of the reading in the household's zone, written out here independently of the shell: "Today" or the short month and
// day (owner, Dale, 2026-12-29), then the hour, with minutes only when they are not on the hour.
const asOf = iso => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Vancouver', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true }).formatToParts(new Date(iso)).map(p => [p.type, p.value]));
  const period = parts.dayPeriod.toLowerCase() === 'am' ? 'a.m.' : 'p.m.';
  const day = at => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Vancouver', dateStyle: 'short' }).format(at);
  return `${day(new Date(iso)) === day(new Date()) ? 'Today' : parts.month + ' ' + parts.day}, ${parts.hour}${parts.minute === '00' ? '' : ':' + parts.minute} ${period}`;
};
const settle = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try {
    console.log('1. B7: the default route is the Stack page');
    for (const query of ['', '?view=stack']) {
      const { page, errors } = await open(browser, { query });
      await page.waitForSelector('#stack-root [data-stack-period]', { timeout: 30000 });
      const probe = await page.evaluate(() => ({ cls: document.documentElement.classList.contains('stack-view'),
        title: document.querySelector('#stack-root h1')?.textContent,
        hidden: [...document.querySelector('.wrap').children].filter(el => el.id !== 'stack-root' && !el.hasAttribute('data-boot-notice') && !el.classList.contains('running-build'))
          .every(el => getComputedStyle(el).display === 'none') }));
      ok(probe.cls && probe.title === 'Budget' && probe.hidden, `${query || '(no query)'}: the Stack page shows and no other page markup is visible`, JSON.stringify(probe));
      ok(errors.length === 0, `${query || '(no query)'}: no page errors`, errors.join('; '));
      await page.close();
    }

    console.log('2. ?view=stack: title, Last updated, one chip per published pay period');
    const { page, errors } = await open(browser, { query: '?view=stack' });
    await page.waitForSelector('#stack-root [data-stack-period]');
    const view = await page.evaluate(() => {
      const chips = [...document.querySelectorAll('[data-stack-period]')];
      return { title: document.querySelector('#stack-root h1').textContent,
        updated: document.querySelector('[data-stack-updated]').textContent,
        current: [...document.querySelector('.wrap').children].filter(el => el.id !== 'stack-root' && !el.hasAttribute('data-boot-notice') && !el.classList.contains('running-build'))
          .every(el => getComputedStyle(el).display === 'none') && document.getElementById('stack-root').checkVisibility(),
        chips: chips.map(c => ({ key: c.dataset.stackPeriod, pressed: c.getAttribute('aria-pressed'),
          now: c.getAttribute('aria-current'), date: c.querySelector('.stack-chip-date').textContent,
          dashed: getComputedStyle(c).borderTopStyle, fill: getComputedStyle(c).backgroundColor,
          padTop: getComputedStyle(c).paddingTop,
          amount: c.querySelector('[data-stack-chip-amount]').textContent,
          soft: c.querySelector('[data-stack-chip-amount]').classList.contains('stack-est') })) };
    });
    const F = require('../public/forecast.js');
    const d = served();
    const views = F.recommend(d.plan, d.meta.asOf, F.budgetRecommendInputs(d, {})).payPeriodViews;
    ok(view.title === 'Budget' && view.current === true, 'title "Budget"; no other page markup is visible and the Stack root is shown', JSON.stringify([view.title, view.current]));
    ok(view.updated === asOf(READ_AT), 'the "as of" time is the time of the reading', view.updated);
    ok(view.chips.length === views.length && view.chips.every((c, i) => c.key === views[i].start),
      `one chip per published pay period, in order (${views.length})`);
    const active = views.find(v => v.role === 'active');
    ok(view.chips.filter(c => c.pressed === 'true').map(c => c.key).join() === active.start
      && view.chips.filter(c => c.now === 'date').map(c => c.key).join() === active.start,
    'the current period is marked and selected', active.start);
    const dates = views.map(v => new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' })
      .format(new Date(v.start + 'T12:00:00Z')));
    ok(view.chips.every((c, i) => c.date === dates[i]), 'each chip shows its period start date');
    ok(views.some(v => v.evidenceState === 'projected') && views.some(v => v.evidenceState !== 'projected')
      && view.chips.every(c => c.dashed === 'none' && c.fill !== 'rgba(0, 0, 0, 0)' && c.padTop === '9px'),
    'every chip, projected or not, has the design\'s filled tile and padding and no dashed outline (owner, 2026-11-20)',
    JSON.stringify(view.chips.map((c, i) => [views[i].evidenceState, c.dashed, c.fill, c.padTop])));
    const words = await page.evaluate(() => document.getElementById('stack-root').textContent);
    ok(!/Projected/i.test(words), 'no "Projected" word anywhere on the Stack page (owner)');
    const head = await page.evaluate(() => ({ range: document.querySelector('.stack-period-range').textContent,
      text: document.querySelector('[data-stack-period-head]').textContent, dot: !!document.querySelector('[data-stack-period-now]') }));
    const fmt = iso => new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(iso + 'T12:00:00Z'));
    const range = v => fmt(v.start) + ' \u2013 ' + (v.start.slice(0, 7) === v.end.slice(0, 7) ? String(Number(v.end.slice(8))) : fmt(v.end));
    ok(head.range === range(active) && head.text === range(active) + 'This pay period' && head.dot,
      'the shell heads the current period with its range and the design\'s "This pay period" chip', JSON.stringify(head));
    const sheets = await page.evaluate(() => [...document.querySelectorAll('link[rel=stylesheet]')].map(l => new URL(l.href).pathname)
      .filter(p => /^\/stack[.-]/.test(p)));
    ok(sheets.join() === ['/stack.css', '/stack-waterfall.css', '/stack-cards.css', '/stack-credit.css',
      '/stack-sheet.css'].join(), 'the shell and each block stylesheet are loaded under the flag', sheets.join());
    const frame = await page.evaluate(() => ({ pile: [...document.querySelector('[data-stack-pile]').querySelectorAll('[data-stack-block]')]
      .map(e => e.dataset.stackBlock), overlay: document.querySelector('[data-stack-block="sheet"]').closest('[data-stack-pile]') === null }));
    ok(frame.pile.join() === 'timeline,waterfall,cards,credit' && frame.overlay,
      'mount order: timeline, waterfall, cards, credit in the pile; the sheet outside it', JSON.stringify(frame));
    // Main's engine (#1426) publishes stackSummary.surplus: each chip prints its view's published amount in the page's one
    // money format (StackBlocks.money, signed; its rounding is proved in test-stack-shell §7), and a dash where none is
    // published (never $0, never a blank), drawn like every other chip value (owner decision, Dale, 2026-11-23).
    const expected = await page.evaluate(list => list.map(a => (typeof a === 'number' && Number.isFinite(a)
      ? StackBlocks.money(a, { signed: true }) : '—')), views.map(v => (v.stackSummary && v.stackSummary.surplus ? v.stackSummary.surplus.amount : null)));
    ok(view.chips.length === expected.length && view.chips.every((c, i) => c.amount === expected[i]) && expected.some(t => t !== '—'),
      "main's engine: each chip prints its view's published surplus, and a dash where none is published",
      JSON.stringify({ chips: view.chips.map(c => c.amount), expected }));
    ok(view.chips.every((c, i) => {
      const s = views[i].stackSummary && views[i].stackSummary.surplus;
      return s && typeof s.amount === 'number' ? c.amount !== '' && c.amount !== '—' : c.amount === '—' && !c.soft;
    }), 'a chip with no published surplus prints a dash (not faded), never $0 and never a blank', JSON.stringify(view.chips.map(c => [c.amount, c.soft])));

    console.log('3. every printed amount is the published value it names');
    const invented = [1000, -250.5, null, 0.25, -3];
    await page.evaluate(values => {
      const original = Forecast.recommend;
      Forecast.recommend = function () {
        const r = original.apply(this, arguments);
        (r.payPeriodViews || []).forEach((v, i) => {
          const amount = values[i % values.length];
          // An absent slot is published as withheld (amount null), replacing the engine's own surplus.
          v.stackSummary = Object.assign(v.stackSummary || {}, { surplus: amount === null
            ? { amount: null, trust: 'unavailable', reason: 'invented withheld' } : { amount, trust: 'estimated' } });
        });
        return r;
      };
      App.rerender();
    }, invented);
    await settle(page);
    const printed = await page.evaluate(() => [...document.querySelectorAll('[data-stack-period]')].map(c => ({
      text: c.querySelector('[data-stack-chip-amount]').textContent, neg: c.classList.contains('is-neg'),
      soft: c.querySelector('[data-stack-chip-amount]').classList.contains('stack-est'),
      valueNeg: c.querySelector('[data-stack-chip-amount]').classList.contains('is-neg') })));
    // stack-shell.js timelineHtml shows one Surplus figure: the chip prints the published figure in the Surplus row's own
    // format, whole dollars, half away from zero, $0 without a sign (owner, Dale, 2026-12-29, #2765).
    const want = { 1000: '+$1,000', '-250.5': '−$251', 0.25: '$0', '-3': '−$3' };
    ok(printed.every((p, i) => {
      const v = invented[i % invented.length];
      return v === null ? p.text === '\u2014' && !p.soft && !p.neg : p.text === want[v] && !p.soft && p.neg === (v < 0) && p.valueNeg === (v < 0);
    }), 'each chip prints its published surplus in whole dollars (1000 +$1,000, −250.50 −$251, 0.25 $0, −3 −$3), coral when negative, a dash when absent',
    JSON.stringify(printed.slice(0, 5)));

    // An estimated surplus on the selected chip draws exactly as a calculated one (owner decision, Dale, 2026-11-23: no
    // estimate styling): full opacity, no estimate class, and its ink still clears 4.5:1 on the fill, positive and
    // negative, in light and dark. Each scheme is its own page load, so no theme switch happens mid-page.
    const ratios = [];
    for (const theme of ['light', 'dark']) {
      const t = await open(browser, { query: '?view=stack', theme });
      await t.page.waitForSelector('#stack-root [data-stack-period]');
      await t.page.evaluate(() => {
        const original = Forecast.recommend;
        Forecast.recommend = function () {
          const r = original.apply(this, arguments);
          (r.payPeriodViews || []).forEach((v, i) => {
            v.stackSummary = Object.assign(v.stackSummary || {}, { surplus: { amount: i % 2 ? -250.5 : 1000, trust: 'estimated' } });
          });
          return r;
        };
        App.rerender();
      });
      for (const i of [0, 1]) {
        await t.page.click(`[data-stack-period="${views[i].start}"]`);
        await settle(t.page);
        ratios.push({ theme, errors: t.errors.length, ...(await t.page.evaluate(() => {
          const rgb = s => (s.match(/[\d.]+/g) || []).map(Number);
          const lin = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
          const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
          const chip = document.querySelector('[data-stack-period][aria-pressed="true"]');
          const v = chip.querySelector('[data-stack-chip-amount]');
          const fg = rgb(getComputedStyle(v).color), bg = rgb(getComputedStyle(chip).backgroundColor);
          const a = Number(getComputedStyle(v).opacity) * (fg.length > 3 ? fg[3] : 1);
          const ink = [0, 1, 2].map(k => a * fg[k] + (1 - a) * bg[k]);
          const [hi, lo] = [lum(ink), lum(bg.slice(0, 3))].sort((x, y) => y - x);
          return { ratio: (hi + 0.05) / (lo + 0.05), soft: v.classList.contains('stack-est'), opacity: a, neg: chip.classList.contains('is-neg') };
        })) });
      }
      await t.page.close();
    }
    ok(ratios.length === 4 && ratios.every(r => !r.soft && r.opacity === 1 && r.ratio >= 4.5 && r.errors === 0)
      && ratios.filter(r => r.neg).length === 2,
      'an estimated surplus on the selected chip draws at full opacity, unmarked, and clears 4.5:1 (light and dark, + and −)',
      JSON.stringify(ratios.map(r => [r.theme, r.neg, r.opacity, Math.round(r.ratio * 100) / 100])));

    console.log('4. selection drives every block');
    await page.evaluate(() => {
      window.__stackCalls = [];
      window.StackBlocks.register('waterfall', (container, ctx) => {
        window.__stackCalls.push({ key: ctx.selectedPeriodKey, keys: Object.keys(ctx).sort().join(),
          sameRec: ctx.recommendation && ctx.recommendation.payPeriodViews.some(v => v.start === ctx.selectedPeriodKey),
          plan: ctx.plan === ctx.data.plan, forecast: ctx.Forecast === Forecast });
        container.textContent = 'test block ' + ctx.selectedPeriodKey;
      });
    });
    const target = views[views.length - 1].start;
    await page.click(`[data-stack-period="${target}"]`);
    const after = await page.evaluate(() => ({ calls: window.__stackCalls,
      pressed: [...document.querySelectorAll('[data-stack-period][aria-pressed="true"]')].map(c => c.dataset.stackPeriod),
      block: document.querySelector('[data-stack-block="waterfall"]').textContent }));
    const last = after.calls[after.calls.length - 1];
    const lastView = views[views.length - 1];
    const later = await page.evaluate(() => ({ text: document.querySelector('[data-stack-period-head]').textContent,
      dot: !!document.querySelector('[data-stack-period-now]') }));
    ok(lastView.evidenceState === 'projected' && later.text === range(lastView) && !later.dot,
      'a future period is headed by its range alone: no "Projected" chip (owner)', JSON.stringify(later));
    ok(after.pressed.join() === target && last.key === target && after.block === 'test block ' + target,
      'tapping a chip selects it and the block renders for that period', JSON.stringify(after.pressed));
    ok(last.keys === 'Forecast,data,paydayMarker,plan,recommendation,selectedPeriodKey' && last.sameRec && last.plan && last.forecast,
      'the block receives ctx = { data, paydayMarker, plan, recommendation, selectedPeriodKey, Forecast }', last.keys);
    await page.click('[data-stack-now]');
    const back = await page.evaluate(() => window.__stackCalls[window.__stackCalls.length - 1].key);
    ok(back === active.start, '"Now" returns to the current period');
    const ai = views.indexOf(active);
    const pastHeads = [];
    for (const i of [ai - 1, ai - 2].filter(i => i >= 0)) {
      await page.click(`[data-stack-period="${views[i].start}"]`);
      pastHeads.push(await page.evaluate(() => (document.querySelector('[data-stack-period-now]') || {}).textContent || ''));
    }
    ok(pastHeads.length === 2 && pastHeads[0] === 'Last pay period' && pastHeads[1] === 'Past',
      'the period before the current one reads "Last pay period"; an earlier one reads "Past" (the design)', JSON.stringify(pastHeads));
    await page.click('[data-stack-now]');
    ok(errors.length === 0, 'no page errors under the flag', errors.join('; '));
    await page.close();

    if (shots) {
      fs.mkdirSync(shots, { recursive: true });
      for (const [width, theme] of [[390, 'light'], [390, 'dark'], [1440, 'light'], [1440, 'dark']]) {
        for (const [stage, opts] of [['before', { blockStack: true }], ['after', {}], ['after-invented-surplus', { inject: true }]]) {
          const x = await open(browser, { query: '?view=stack', width, theme, blockStack: !!opts.blockStack });
          if (opts.inject) {
            // Invented published values, to show the chip look before #1426 publishes a real surplus.
            await x.page.evaluate(values => {
              const original = Forecast.recommend;
              Forecast.recommend = function () {
                const r = original.apply(this, arguments);
                (r.payPeriodViews || []).forEach((v, i) => {
                  v.stackSummary = Object.assign(v.stackSummary || {}, { surplus: { amount: values[i % values.length], trust: 'estimated' } });
                });
                return r;
              };
              App.rerender();
            }, [420, 185, -90, 610, 240, -35, 380]);
          }
          await settle(x.page);
          await x.page.screenshot({ path: path.join(shots, `${stage}-${width}-${theme}.png`), fullPage: false });
          await x.page.close();
        }
      }
      console.log('  screenshots written to ' + shots);
    }
    console.log('6. freshness: the Last updated line on the default route (OD-3, OD-025; Atlas, #1439)');
    {
      // Invented instants. A retained (dated) refresh: its own complete observation, then a later failed attempt.
      const RETAINED = '2026-08-18T15:00:00.000Z', ATTEMPT = '2026-08-21T09:30:00.000Z';
      const line = async opts => {
        const x = await open(browser, opts);
        await settle(x.page);
        const r = await x.page.evaluate(() => ({ cls: document.documentElement.classList.contains('stack-view'),
          retry: !!document.querySelector('[data-stack-retry-state]'),
          canRefresh: !!document.querySelector('[data-stack-refresh]:enabled'),
          status: document.querySelector('[data-stack-refresh-status]')?.textContent,
          text: document.querySelector('[data-stack-updated]')?.textContent ?? null }));
        r.fmt = [SYNC_AT, RETAINED, ATTEMPT, READ_AT].map(asOf);
        r.errors = x.errors;
        await x.page.close();
        return r;
      };
      const live = await line({});
      ok(live.cls && live.text === live.fmt[3], 'live: the line is the time of the reading', live.text);
      const oldSync = await line({ mutate: d => { d.liveOverlay.currentPeriodActuals.lastSuccessfulSyncAt = RETAINED; } });
      ok(oldSync.cls && oldSync.text === oldSync.fmt[1], 'a bank sync of an earlier day dates the page instead', oldSync.text);
      const retainedSync = await line({ mutate: d => { d.liveOverlay.retainedRefresh = { observedAt: RETAINED, attempt: { checkedAt: ATTEMPT } }; } });
      ok(retainedSync.cls && retainedSync.text === retainedSync.fmt[0],
        'a retained refresh with a bank sync of another day: the line is the sync instant', retainedSync.text);
      const retainedNoSync = await line({ mutate: d => {
        d.liveOverlay.retainedRefresh = { observedAt: RETAINED, attempt: { checkedAt: ATTEMPT } };
        delete d.liveOverlay.currentPeriodActuals.lastSuccessfulSyncAt;
      } });
      ok(retainedNoSync.cls && retainedNoSync.text === retainedNoSync.fmt[1] && !retainedNoSync.text.includes(retainedNoSync.fmt[2]),
        "a retained refresh with no bank sync instant: the line is the retained refresh's own time; the failed attempt does not advance it",
        retainedNoSync.text);
      const retainedNoDate = await line({ mutate: d => {
        d.liveOverlay.retainedRefresh = { observedAt: 'not-a-date', attempt: { checkedAt: ATTEMPT } };
        delete d.liveOverlay.currentPeriodActuals.lastSuccessfulSyncAt;
      } });
      ok(!retainedNoDate.retry && retainedNoDate.canRefresh && retainedNoDate.text === ''
        && retainedNoDate.status === 'Refresh withheld. The last refresh time is unavailable.' && retainedNoDate.errors.length === 0,
        'an undated retained refresh leaves the normal Refresh available without a Last updated line', JSON.stringify(retainedNoDate));
    }

    console.log(`\nPASS Stack shell browser checks (${checks})`);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
