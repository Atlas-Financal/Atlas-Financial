'use strict';
/* The movement of the Stack cards and of a period change, in a real browser: real App.boot, the real public/ files,
 * invented data only (test/fixtures/budget-surface-data.js by route interception; no server, no household data).
 *
 *   1. Opening and closing a card moves from the height on screen to the browser's own height, turns round where it is when
 *      pressed again, survives a redraw, a held card and the keyboard, and leaves no class, style or animation behind.
 *      The large figure grows from its place and size on screen to its new one, and back; its text is final at once.
 *      The page never scrolls. With reduced motion nothing moves. The stylesheet does not rely on interpolate-size,
 *      which iPhone Safari lacks.
 *   2. A period change: from the first moment, and on every frame of the movement, each printed figure is the chosen
 *      period's own, never the figure of the period that was left. Whole, negative and withheld (dash) amounts, rapid
 *      presses, a return, and a card open or still moving at the press.
 *
 * `node test/browser-stack-card-motion.js`
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const fx = require('./fixtures/budget-surface-data');

const root = path.join(__dirname, '..');
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };
let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };

async function open(browser, { reduce = false, width = 390 } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: reduce ? 'reduce' : 'no-preference' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.origin !== 'http://stack.test') return route.abort();
    if (u.pathname === '/data.json') return route.fulfill({ json: fx.served({ mortgageObligation: true }) });
    if (u.pathname.endsWith('.json')) return route.fulfill({ json: null });
    const file = path.join(root, 'public', u.pathname === '/' ? 'index.html' : u.pathname.slice(1));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] || 'application/octet-stream' });
  });
  await page.goto('http://stack.test/');
  await page.waitForSelector('#stack-root .sc-budget');
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => {
    window.subject = '.sc-budget'; // the card under test: Credit takes the same movement
    window.card = () => document.querySelector(subject);
    window.head = () => card().querySelector('summary, [data-stack-credit-toggle]');
    window.isOpen = () => card().matches('[open], .is-open');
    window.figure = () => { const r = document.createRange(), c = card().getBoundingClientRect(); r.selectNodeContents(card().querySelector('.sc-f, .stack-credit-figure'));
      const l = r.getClientRects()[0]; return [l.left - c.left, l.top - c.top, l.height]; };
    window.height = () => card().getBoundingClientRect().height;
    window.press = () => head().click();
    window.frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    window.rest = async () => { await frame(); await frame(); while (document.getAnimations().length) await frame(); await frame(); };
    window.left = () => ({ cls: card().className.replace(' is-open', ''), style: card().getAttribute('style'), moving: card().getAnimations({ subtree: true }).length });
    // Holds the movement at a moment, so that what is measured does not depend on the speed of the machine.
    window.holdAt = async ms => { await frame(); await frame(); for (const a of document.getAnimations()) { a.pause(); a.currentTime = ms; } };
    window.go = () => { for (const a of document.getAnimations()) a.play(); };
  });
  return { page, errors };
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  try {
    console.log('1. Opening and closing a card');
    ok(!/interpolate-size/.test(fs.readFileSync(path.join(root, 'public/stack.css'), 'utf8')), 'the movement does not rely on interpolate-size');
    for (const subject of ['.stack-credit', '.sc-budget']) {
      const { page, errors } = await open(browser);
      await page.evaluate(subject => { window.subject = subject; }, subject);
      console.log(`  ${subject}`);
      const r = await page.evaluate(async () => {
        const out = { figClosed: figure(), y0: scrollY, closed: height(), clean: left() };
        press();
        out.openAtOnce = isOpen();
        out.text = head().innerText;
        await holdAt(0); out.start = height(); out.figStart = figure();
        await holdAt(38); out.mid = height(); out.figMid = figure(); out.midClass = card().className; out.duration = Math.max(...card().getAnimations({subtree:true}).map(a => a.effect.getComputedTiming().duration));
        go(); await rest();
        out.opened = height(); out.figOpen = figure(); out.afterOpen = left(); out.textAfter = head().innerText;
        out.aria = head().getAttribute('aria-expanded');
        press(); await holdAt(0); out.figBack = figure(); await holdAt(38); out.closing = height(); out.figClosing = figure(); out.closedAtOnce = !isOpen();
        const list = card().querySelector('.sc-list, .stack-credit-list');
        out.rows = list.checkVisibility({ contentVisibilityAuto: true }) && list.parentElement.getBoundingClientRect().height > 0;
        // Pressed again in mid-movement: it turns round from where it is.
        press(); await holdAt(0); out.turned = height(); out.figTurned = figure();
        go(); await rest(); out.reopened = height();
        press(); await rest(); out.reclosed = height(); out.figReclosed = figure(); out.afterClose = left();
        // Two presses within one frame are no movement.
        press(); press(); await frame(); await frame(); out.twice = { ...left(), height: height(), open: isOpen() };
        // Many presses, faster than the movement.
        for (let i = 0; i < 9; i++) { press(); await frame(); await frame(); await frame(); }
        await rest(); out.many = { ...left(), height: height(), open: isOpen() };
        press(); await rest(); out.y1 = scrollY;
        return out;
      });
      const near = (a, b, by = 1) => Math.abs(a - b) <= by;
      ok(r.duration > 0 && r.duration <= 200, 'all card movement is at most 200 ms', String(r.duration));
      ok(r.openAtOnce && r.closedAtOnce, 'the card itself opens and closes at the press, without waiting for the movement');
      ok(near(r.start, r.closed), 'the movement starts at the height that was on screen', JSON.stringify([r.closed, r.start]));
      ok(r.mid > r.closed + 40 && r.mid < r.opened - 5 && /is-sliding/.test(r.midClass), 'and passes through heights in between', JSON.stringify([r.closed, r.mid, r.opened]));
      const at = (a, b, by = 1) => a.every((v, i) => near(v, b[i], by));
      ok(at(r.figStart, r.figClosed) && at(r.figBack, r.figOpen) && at(r.figTurned, r.figClosing, 2) && at(r.figReclosed, r.figClosed),
        'the figure starts where and as large as it was seen: opening, closing and turned round', JSON.stringify(r));
      ok(r.figMid[2] > r.figClosed[2] + 2 && r.figMid[2] < r.figOpen[2] - 2 && r.figMid[1] + r.figMid[2] < r.mid - 38,
        'it grows in between and is never cut off by the card below', JSON.stringify([r.figClosed, r.figMid, r.figOpen]));
      ok(r.text === r.textAfter, 'the head prints its final figures from the first moment');
      ok(r.aria === 'true', 'the head says it is expanded');
      ok(r.closing < r.opened - 40 && r.closing > r.closed + 5 && r.rows, 'closing moves too, with the rows still drawn', JSON.stringify([r.opened, r.closing, r.closed]));
      ok(near(r.turned, r.closing, 2) && near(r.reopened, r.opened), 'a press in mid-movement turns round where it is', JSON.stringify([r.closing, r.turned]));
      ok(near(r.reclosed, r.closed), 'the closed height is the first one again');
      for (const [state, name] of [[r.afterOpen, 'opening'], [r.afterClose, 'closing'], [r.twice, 'two presses at once'], [r.many, 'nine rapid presses']]) {
        ok(state.moving === 0 && state.cls === r.clean.cls && state.style === r.clean.style, `nothing is left on the card after ${name}`, JSON.stringify(state));
      }
      ok(!r.twice.open && near(r.twice.height, r.closed) && r.many.open && near(r.many.height, r.opened), 'the end state is the last press');
      ok(r.y1 === r.y0, 'the page did not scroll');
      if (subject === '.stack-credit') { assert.deepEqual(errors, []); await page.close(); continue; }

      const redraw = await page.evaluate(async () => {
        const out = {};
        press(); await holdAt(38); go();
        const old = card();
        StackBlocks.register('probe', () => {}); // a redraw of the whole page, as a refresh does
        out.replaced = card() !== old; out.open = card().open; out.fresh = left(); out.height = height();
        await rest(); out.after = height(); out.oldClean = !old.classList.contains('is-sliding');
        // A redraw between the press and the first frame of the movement.
        press(); const second = card(); StackBlocks.register('probe', () => {}); await rest(); out.oldClean = out.oldClean && !second.classList.contains('is-sliding') && left().moving === 0;
        if (!card().open) { press(); await rest(); }
        press(); await rest(); out.closes = !card().open;
        return out;
      });
      ok(redraw.replaced && redraw.open && near(redraw.height, r.opened) && redraw.fresh.moving === 0 && near(redraw.after, r.opened) && redraw.closes && redraw.oldClean,
        'a refresh in mid-movement draws the card open and at rest', JSON.stringify(redraw));

      await page.locator('.sc-budget > summary').focus();
      await page.keyboard.press('Enter');
      const moving = await page.evaluate(async () => { await holdAt(38); const h = height(); go(); await rest(); return h; });
      const key = await page.evaluate(() => ({ open: card().open, focus: document.activeElement === card().querySelector('summary'), height: height() }));
      ok(key.open && key.focus && moving < r.opened - 5 && near(key.height, r.opened), 'Enter opens it with the same movement and keeps the focus');
      await page.keyboard.press('Alt+ArrowUp');
      ok(await page.evaluate(() => card().open && left().moving === 0 && !card().closest('.is-lifted')), 'a moved card keeps its open state and does not replay');
      // Released after the hold: the click that follows is not a press.
      const box = await page.locator('.sc-budget > summary').boundingBox();
      await page.mouse.move(box.x + 40, box.y + 20); await page.mouse.down(); await page.waitForTimeout(600);
      const lifted = await page.evaluate(() => getComputedStyle(card()).boxShadow);
      await page.mouse.up();
      ok(/0px 18px 40px/.test(lifted), 'a held card keeps its lifted shadow', lifted);
      ok(await page.evaluate(async () => { await frame(); await frame(); return card().open && !card().classList.contains('is-sliding'); }), 'a held card neither closes nor moves on release');
      assert.deepEqual(errors, []);
      await page.close();
    }
    {
      const { page } = await open(browser, { reduce: true });
      const r = await page.evaluate(async () => { const a = height(); press(); const b = height(); await frame(); await frame(); return { a, b, c: height(), ...left() }; });
      ok(r.b > r.a && r.c === r.b && r.moving === 0 && !/is-sliding/.test(r.cls), 'reduced motion: the card is open at once and nothing moves', JSON.stringify(r));
      await page.close();
    }

    console.log('2. No figure of the period that was left');
    // Every period gets its own invented figures, so that a figure of another period can be told apart.
    const publish = page => page.evaluate(() => {
      const real = Forecast.recommend;
      Forecast.recommend = function (...args) {
        const answer = real.apply(this, args);
        answer.payPeriodViews.forEach((view, i) => {
          view.stackSummary = Object.assign(view.stackSummary || {}, {
            surplus: { amount: i % 3 === 0 ? -100.25 - i : i % 3 === 1 ? null : 1000 + i, trust: 'calculated' } });
        });
        return answer;
      };
      App.rerender();
    });
    for (const width of [320, 390, 1280]) {
      const read = async page => {
        await publish(page);
        return page.evaluate(async () => {
          const keys = [...document.querySelectorAll('[data-stack-period]')].map(c => c.dataset.stackPeriod);
          const text = () => ['.stack-period-head', '[data-stack-block="waterfall"]', '.sc-bills > summary', '.sc-budget > summary', '.sc-billsacct > summary', '.stack-credit-head']
            .map(s => document.querySelector(s)?.textContent ?? '').join(' | ') + ' @' + document.querySelector('[aria-pressed="true"]').dataset.stackPeriod;
          const pick = key => document.querySelector(`[data-stack-period="${key}"]`).click();
          return { keys, text: (window.figureText = text, window.pick = pick, text()) };
        });
      };
      // What each period prints at rest, drawn without any movement.
      const still = await open(browser, { reduce: true, width });
      const { keys } = await read(still.page);
      const truth = await still.page.evaluate(keys => Object.fromEntries(keys.map(key => { pick(key); return [key, figureText()]; })), keys);
      await still.page.close();
      const { page, errors } = await open(browser, { width });
      await read(page);
      const r = await page.evaluate(async ({ keys, truth }) => {
        const wrong = [];
        let seen = 0, moved = 0, deferredFigures = 0;
        const same = key => { seen++; if (figureText() !== truth[key]) wrong.push([key, figureText().slice(0, 200), truth[key].slice(0, 200)]);
          for (const node of document.querySelectorAll('.wf-line .n, .wf-slab .n, .sc-f, .stack-credit-figure, .stack-period-range'))
            if (node.getAnimations().some(a => a.effect?.getKeyframes?.().some(k => k.opacity != null || k.translate != null))) deferredFigures++; };
        const watch = async (key, frames) => { same(key); for (let i = 0; i < frames; i++) { await frame(); same(key); moved = Math.max(moved, document.getAnimations().length); } };
        const now = document.querySelector('[aria-pressed="true"]').dataset.stackPeriod, at = keys.indexOf(now);
        for (const key of [keys[at + 1], keys[at - 1], keys[at + 2], now]) { pick(key); await watch(key, 30); }
        // Faster than the movement, there and back.
        for (const key of [...keys, ...keys.slice().reverse(), now]) { pick(key); await watch(key, 2); }
        // A card open, and one still opening, at the press.
        press(); await rest(); pick(keys[at + 1]); await watch(keys[at + 1], 12);
        pick(now); await watch(now, 1); press(); await frame(); await frame(); pick(keys[at - 1]); await watch(keys[at - 1], 12);
        document.querySelector('[data-stack-now]').click(); await watch(now, 30);
        await rest();
        const row = document.querySelector('[data-stack-chips]').getBoundingClientRect(), chip = document.querySelector('[aria-pressed="true"]').getBoundingClientRect();
        return { wrong, seen, moved, deferredFigures, chip: chip.left >= row.left && chip.right <= row.right, left: document.querySelectorAll('.is-sliding, .is-centring').length };
      }, { keys, truth });
      ok(new Set(keys.map(key => truth[key].replace(/@.*/, ''))).size === keys.length, `${width}px: each period prints its own figures (${keys.length} periods)`);
      ok(r.wrong.length === 0, `${width}px: on ${r.seen} looks during the movement every figure was the chosen period's`, JSON.stringify(r.wrong[0]));
      ok(r.deferredFigures === 0, '  the chosen figures stand at once without a fade or vertical slide', JSON.stringify(r));
      ok(r.moved > 0 && r.left === 0 && r.chip, '  decorative movement remains, nothing is left behind, and the chosen period is in view', JSON.stringify(r));
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log(`\n${checks} checks passed`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
