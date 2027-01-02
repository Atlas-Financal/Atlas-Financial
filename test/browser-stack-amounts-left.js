'use strict';
/* A tap on the amounts in a card's head shows what is left (owner, Dale, 2026-12-30), on the real page at phone width.
 * Invented inputs only. Run with Playwright and Chromium available:
 * CHROME_PATH=<browser> node test/browser-stack-amounts-left.js
 *
 * Failure it detects: a tap that opens the card, a head that moves when it switches, a choice lost by a refresh or a change of
 * the pay period, a figure where the page has a dash, a button that a finger or a keyboard cannot use. Any failure blocks.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const fixture = require('./fixtures/figures-inputs/stack-card-summary.json').data;
const reading = at => ({ ...fixture, liveOverlay: { ...fixture.liveOverlay, observedAt: at, fetchedAt: at,
  currentPeriodActuals: { ...fixture.liveOverlay.currentPeriodActuals, lastSuccessfulSyncAt: at } } });
const PUBLIC = process.env.ATLAS_PUBLIC || path.join(__dirname, '..', 'public');
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };
let checks = 0;
const same = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks++; };
const ok = (value, label) => { assert.ok(value, label); checks++; };

// Credit and Savings: the head's two amounts, then what Forecast says is left.
const NOW = { bills: [100, 400], credit: [250, 900, 650], budget: [1200, 1000], savings: [500, 2000, 1500] };
const NEXT = { bills: [null, 300], credit: [600, 385, 385], budget: [0, 700], savings: [600, 600] };
const CARDS = ['bills', 'budget', 'credit', 'savings'];

// The page's own Forecast, with the invented amounts published in place of the fixture's.
function publish(amounts) {
  window.amounts = amounts;
  if (window.published) return;
  window.published = true;
  const recommend = Forecast.recommend, figure = amount => ({ amount, trust: amount === null ? 'unavailable' : 'calculated', reasons: [], completeness: 'complete' });
  Forecast.recommend = (...args) => {
    const result = recommend.apply(Forecast, args);
    for (const [role, at] of [['current', window.amounts.now], ['next', window.amounts.next]]) {
      const view = result.payPeriodViews.find(row => row.timelineRole === role);
      view.budgetProgress = { ...view.budgetProgress, household: { actual: figure(at.budget[0]), planned: figure(at.budget[1]) } };
      for (const key of ['categoryOverage', 'budgetUnsorted', 'savingsAtBalance']) delete view.stackSummary[key];
      Object.assign(view.stackSummary, {
        bills: { ...view.stackSummary.bills, paid: at.bills[0], other: at.bills[1], trust: 'calculated', paidTrust: 'calculated' },
        savings: { items: [{ id: 'trip', label: 'Invented trip', saved: at.savings[0], needed: at.savings[1], trust: 'calculated' }],
          totals: { balance: at.savings[0], saved: at.savings[0], needed: at.savings[1], goal: at.savings[1], fundedGross: at.savings[0], stillToFund: at.savings[2] ?? null, trust: 'calculated' } } });
      view.stackSummary.credit.totals = { ...view.stackSummary.credit.totals, rowTotals: { paid: at.credit[0], total: at.credit[1] }, rowsLeft: at.credit[2] ?? null };
    }
    return result;
  };
}

async function open(browser, { width = 390, now = NOW, next = NEXT, touch = true } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: 'reduce', ...(touch ? { hasTouch: true, isMobile: true } : {}) });
  page.setDefaultTimeout(10000);
  const errors = [], asked = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    asked.push(url.pathname + url.search);
    if (url.origin !== 'http://stack.test' || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/data.json') {
      const refresh = url.searchParams.get('refresh');
      if (refresh === 'force') return route.fulfill({ json: reading('2026-08-20T22:30:00.000Z'), headers: { 'X-Atlas-Refresh-State': 'running' } });
      if (refresh === 'status') return route.fulfill({ json: reading('2026-08-20T23:45:00.000Z'), headers: { 'X-Atlas-Observation-Qualified': 'true' } });
      return route.fulfill({ json: reading('2026-08-20T22:30:00.000Z') });
    }
    if (url.pathname.endsWith('.json')) return route.fulfill({ json: null });
    const file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: fs.readFileSync(file), contentType: TYPES[path.extname(file)] || 'application/octet-stream' });
  });
  const load = async () => {
    await page.goto('http://stack.test/');
    await page.waitForSelector('#stack-root [data-stack-credit]');
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(publish, { now, next });
    await page.evaluate(() => App.rerender());
  };
  await load();
  return { page, errors, asked, load };
}
const slot = card => `[data-stack-slot="${card}"]`;
const button = (page, card) => page.locator(`${slot(card)} [data-stack-turn="${card}"]`);
// What each head prints, as seen, and which cards are open.
const heads = page => page.evaluate(cards => Object.fromEntries(cards.map(card => [card,
  document.querySelector(`[data-stack-slot="${card}"] :is(.sc-f, .stack-credit-figure)`).innerText.replace(/\s+/g, ' ').trim()])), CARDS);
const opened = page => page.evaluate(() => [...document.querySelectorAll('[data-stack-slot]')]
  .filter(el => el.querySelector('details.sc-card[open], .stack-credit.is-open')).map(el => el.getAttribute('data-stack-slot')));
// Where the title, the arrow, the bar and the card itself stand, and whether the amounts stay inside the page and off the arrow.
const places = (page, card) => page.evaluate(card => {
  const at = document.querySelector(`[data-stack-slot="${card}"]`), box = el => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.height].map(v => Math.round(v * 100) / 100); };
  const face = at.querySelector('[data-stack-turned] > :first-child') || at.querySelector('.sc-f, .stack-credit-figure'), range = document.createRange();
  range.selectNodeContents(face);
  return { parts: ['.sc-t, .stack-credit-title', '.sc-go, .stack-credit-go', '.sc-bar, .stack-credit-bar'].map(s => box(at.querySelector(s))), card: box(at),
    right: Math.max(...[...range.getClientRects()].map(r => r.right)), arrow: at.querySelector('.sc-go, .stack-credit-go').getBoundingClientRect().left,
    wide: document.documentElement.scrollWidth <= innerWidth };
}, card);

async function tapping(browser) {
  const { page, errors, asked, load } = await open(browser);
  const pairs = { bills: '$100 / $400', budget: '$1,200 / $1,000', credit: '$250 / $900', savings: '$500 / $2,000' };
  const lefts = { bills: '$300 left', budget: '$200 over', credit: '$650 left', savings: '$1,500 to go' };
  same(await heads(page), pairs, 'before any tap every head prints its two amounts');
  const stored = () => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href]));
  const before = await stored(), requests = asked.length;
  for (const card of CARDS) {
    await button(page, card).tap();
    same(await heads(page), { ...pairs, [card]: lefts[card] }, card + ': a tap shows what is left, on this card alone');
    same(await opened(page), [], card + ': the card stays closed');
    await button(page, card).tap();
    same(await heads(page), pairs, card + ': a second tap brings the two amounts back');
    same(await opened(page), [], card + ': and the card stays closed');
  }
  same(asked.length, requests, 'a tap asks the server for nothing');
  same(await stored(), before, 'and stores nothing');

  // The rest of the head opens the card, as before; the choice is another matter.
  for (const card of CARDS) {
    await button(page, card).tap();
    // Mid-page: near the foot of the page the browser shifts the view when a card opens, and the arrow would be off the screen.
    await page.evaluate(() => window.scrollTo(0, 300));
    for (const part of ['.sc-t, .stack-credit-title', '.sc-go, .stack-credit-go']) {
      const spot = await page.locator(`${slot(card)} :is(${part})`).first().boundingBox();
      await page.touchscreen.tap(spot.x + Math.min(12, spot.width / 2), spot.y + spot.height / 2);
      same((await opened(page)).includes(card), !part.includes('go'), card + ': the title opens the card, the arrow closes it');
      same((await heads(page))[card], lefts[card], card + ': what is left stays on through it');
    }
  }

  // A row of the open cards has a sheet of its own on a tap and is left alone.
  for (const [card, toggle, row] of [['bills', 'summary .sc-t', '[data-stack-sheet^="bill:"]'], ['credit', '.stack-credit-go', '[data-stack-sheet^="card:"]']]) {
    await page.locator(`${slot(card)} ${toggle}`).scrollIntoViewIfNeeded();
    const spot = await page.locator(`${slot(card)} ${toggle}`).boundingBox();
    await page.touchscreen.tap(spot.x + 10, spot.y + spot.height / 2);
    ok(await page.locator(`${slot(card)} ${row}`).count() > 0, card + ': the open card has rows');
    same(await page.locator(`${slot(card)} li:not(:has(${row})):not(${row})`).count(), 0, card + ': every row opens a sheet');
    await page.locator(`${slot(card)} ${row}`).first().tap();
    await page.locator('[role="dialog"][aria-modal="true"]').waitFor();
    await page.locator('[data-stack-sheet-close]').click();
  }

  // New figures arrive in the open page; then another pay period, and back.
  await page.evaluate(publish, { now: { ...NOW, bills: [150, 400], savings: [700, 2000, 1300] }, next: NEXT });
  await page.locator('[data-stack-refresh]').tap();
  await page.waitForFunction(() => document.querySelector('[data-stack-slot="bills"] .sc-f').innerText.includes('250'));
  same(await heads(page), { ...lefts, bills: '$250 left', savings: '$1,300 to go' }, 'a refresh keeps the choice and brings the new figure');
  await button(page, 'budget').tap();
  const chips = await page.evaluate(() => { const all = [...document.querySelectorAll('[data-stack-period]')].map(c => c.dataset.stackPeriod), at = all.indexOf(document.querySelector('[aria-current="date"]').dataset.stackPeriod); return [all[at], all[at + 1]]; });
  await page.locator(`[data-stack-period="${chips[1]}"]`).click();
  same(await heads(page), { bills: '\u2014', budget: '$0 / $700', credit: '$385 left', savings: '\u2014' },
    'so does another pay period; a withheld amount leaves a dash, and Credit and Savings say what Forecast says, not the difference of their two amounts');
  await button(page, 'bills').tap();
  same((await heads(page)).bills, '\u2014 / $300', 'the dash of the two amounts');
  await button(page, 'bills').tap();
  same((await heads(page)).bills, '\u2014', 'and a dash again, never a figure');
  await page.locator(`[data-stack-period="${chips[0]}"]`).click();
  same(await heads(page), { bills: '$250 left', budget: '$1,200 / $1,000', credit: '$650 left', savings: '$1,300 to go' }, 'and back');
  await load();
  same(await heads(page), pairs, 'a page loaded again begins with the two amounts');
  same(errors, [], 'no page error');
  await page.close();
}

// The rows of the open Budget card (owner, Dale, 2026-12-30): a tap on a row's amounts says what is left or over; the rest of the row opens its purchases.
async function budgetRows(browser) {
  for (const width of [360, 390]) {
    const { page, errors } = await open(browser, { width });
    await page.evaluate(() => {
      const recommend = Forecast.recommend, row = (id, spent, planned) => ({ id, label: 'Invented ' + id, spent, planned, trust: 'calculated', plannedTrust: 'calculated' });
      Forecast.recommend = (...args) => { const result = recommend.apply(Forecast, args);
        result.payPeriodViews.find(view => view.timelineRole === 'current').householdBudget = [row('groceries', 1408, 900), row('fuel', 240, 555)]; return result; };
      App.rerender();
    });
    await page.evaluate(() => document.querySelector('[data-stack-slot="budget"] summary').click());
    const line = id => page.locator(`[data-stack-sheet="budget:${id}"]`), shown = async id => (await line(id).locator('.sc-a').innerText()).replace(/\s+/g, ' ').trim();
    const place = id => line(id).evaluate(el => { const r = el.getBoundingClientRect(), a = el.querySelector('.sc-cv').getBoundingClientRect(); return [r.top - el.closest('[data-stack-slot]').getBoundingClientRect().top, r.height, a.left].map(Math.round); });
    const before = [await place('groceries'), await place('fuel')];
    same([await shown('groceries'), await shown('fuel')], ['$1,408 / $900', '$240 / $555'], width + ': both amounts first');
    await line('groceries').locator('[data-stack-turn]').tap(); await line('fuel').locator('[data-stack-turn]').tap();
    same([await shown('groceries'), await shown('fuel')], ['$508 over', '$315 left'], width + ': a tap says over or left');
    same(await page.locator('[role="dialog"][aria-modal="true"]').count(), 0, width + ': and opens nothing');
    same([await place('groceries'), await place('fuel')], before, width + ': no row moves');
    if (process.env.SHOT && width === 390) await page.locator('[data-stack-slot="budget"]').screenshot({ path: process.env.SHOT });
    await line('groceries').locator('[data-stack-turn]').tap();
    same(await shown('groceries'), '$1,408 / $900', width + ': a second tap brings them back');
    await line('fuel').locator('.sc-n').tap();
    await page.locator('[role="dialog"][aria-modal="true"]').waitFor();
    checks++;
    same(errors, [], 'no page error');
    await page.close();
  }
}

async function standing(browser) {
  const long = { bills: [100000, 200000], credit: [100000, 200000, 100000], budget: [200000, 100000], savings: [100000, 200000, 100000] };
  const small = { bills: [0, 5], credit: [0, 5, 5], budget: [0, 5], savings: [0, 5, 5] };
  const none = { bills: [null, null], credit: [null, null], budget: [null, null], savings: [null, 5] };
  for (const width of [360, 390, 430]) for (const now of [NOW, long, small, none]) {
    const { page } = await open(browser, { width, now });
    for (const card of CARDS) for (const wide of [false, true]) {
      const at = `${card} ${JSON.stringify(now[card])} at ${width}${wide ? ', open' : ''}: `;
      if (wide) await page.evaluate(card => document.querySelector(`[data-stack-slot="${card}"] :is(summary, [data-stack-credit-toggle])`).click(), card);
      const pair = await places(page, card);
      await button(page, card).dispatchEvent('click');
      const left = await places(page, card);
      await button(page, card).dispatchEvent('click');
      assert.deepEqual([left.parts, left.card], [pair.parts, pair.card], at + 'the title, the arrow, the bar and the card stay where they are');
      assert.deepEqual(await places(page, card), pair, at + 'and back');
      for (const face of [pair, left]) assert.ok(face.wide && (wide || face.right <= face.arrow), at + 'the amounts fit: ' + JSON.stringify(face));
      const size = await button(page, card).boundingBox();
      assert.ok(size.height >= 44 && size.width >= 44, at + 'a finger has 44 pixels: ' + JSON.stringify(size));
      checks += 4;
      if (wide) await page.evaluate(card => document.querySelector(`[data-stack-slot="${card}"] :is(summary, [data-stack-credit-toggle])`).click(), card);
    }
    await page.close();
  }
}

async function using(browser) {
  const { page, errors } = await open(browser, { touch: false });
  const names = { bills: ['Bills: $100 of $400 paid. Show what is left', 'Bills: $300 left. Show paid and total'],
    budget: ['Budget: $1,200 of $1,000 spent. Show what is left', 'Budget: $200 over. Show spent and total'],
    credit: ['Credit: $250 of $900 paid back. Show what is left', 'Credit: $650 left. Show paid back and total'],
    savings: ['Savings: $500 of $2,000 saved. Show what is left', 'Savings: $1,500 to go. Show saved and total'] };
  same(await page.evaluate(() => [...document.querySelectorAll('[data-stack-slot] > details > summary, [data-stack-credit-toggle]')].map(el => el.getAttribute('aria-label')).filter(Boolean)),
    ['Bills $100 / $400', 'Budget spent / budget $1,200 / $1,000', 'Credit paid back / spent this pay period', 'Savings $500 / $2,000'], 'the control that opens a card is named without the words of the button');
  for (const card of CARDS) for (const key of ['Enter', 'Space']) {
    // From the card's own control, Tab reaches the amounts.
    await page.locator(`${slot(card)} :is(details > summary, [data-stack-credit-toggle])`).first().focus();
    await page.keyboard.press('Tab');
    const at = () => page.evaluate(() => { const el = document.activeElement, s = getComputedStyle(el); return { card: el.dataset.stackTurn, tag: el.tagName, name: el.getAttribute('aria-label'), ring: s.outlineStyle + ' ' + s.outlineWidth }; });
    same(await at(), { card, tag: 'BUTTON', name: names[card][0], ring: 'solid 2px' }, card + ': Tab reaches a named button with a visible ring');
    same(await page.getByRole('button', { name: names[card][0], exact: true }).count(), 1, card + ': a screen reader finds it by that name');
    await page.keyboard.press(key);
    same(await at(), { card, tag: 'BUTTON', name: names[card][1], ring: 'solid 2px' }, `${card}: ${key} switches it and keeps the focus`);
    same(await opened(page), [], `${card}: ${key} does not open the card`);
    await page.keyboard.press(key);
    same((await at()).name, names[card][0], `${card}: ${key} switches it back`);
  }
  for (const card of CARDS) {
    const css = await button(page, card).evaluate(el => { const s = getComputedStyle(el); return [s.touchAction, s.userSelect, getComputedStyle(el.previousElementSibling).userSelect]; });
    same(css, ['manipulation', 'none', 'none'], card + ': a double tap neither zooms nor selects text');
    // The whole of the button's own area is the button's: nothing of the head lies over it, and it reaches no neighbour.
    same(await button(page, card).evaluate(el => { const r = el.getBoundingClientRect(); return [[.5, 1], [.5, r.height - 1], [1, r.height / 2], [r.width - 1, r.height / 2]]
      .map(([x, y]) => document.elementFromPoint(r.left + (x === .5 ? r.width / 2 : x), r.top + y) === el); }), [true, true, true, true], card + ': the whole 44 pixels answer');
  }
  // A long press lifts the card and is no tap.
  const box = await button(page, 'bills').boundingBox(), before = await heads(page);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForSelector('.stack-slot.is-lifted');
  await page.mouse.up();
  same(await heads(page), before, 'a long press switches nothing');
  same(errors, [], 'no page error');
  await page.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try { await Promise.all([budgetRows(browser), tapping(browser), standing(browser), using(browser)]); } finally { await browser.close(); }
  console.log(`PASS a tap on a card's amounts shows what is left (${checks} checks)`);
})().catch(error => { console.error(error); process.exitCode = 1; });
