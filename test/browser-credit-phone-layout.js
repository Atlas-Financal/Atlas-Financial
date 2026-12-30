'use strict';
// Invented provider inputs through the real Stack page. Run with Playwright and CHROME_PATH.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const fixture = require('./fixtures/budget-surface-data');
const root = path.join(__dirname, '..');
const types = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };

function data(large, multiple) {
  const d = fixture.served({ mortgageObligation: true });
  if (multiple) {
    const first = d.plan.obligations.find(x => x.id === 'card-minimum');
    d.plan.obligations.push({ ...first, id: 'second-invented-minimum', day: 23 });
  }
  if (large) {
    const minimum = d.plan.obligations.find(x => x.id === 'card-minimum');
    minimum.amount = 1000;
    const debt = d.debts.find(x => x.id === minimum.debtId);
    debt.balance = 2000; debt.limit = 4000;
    // A name long enough to need the wrap this layout exists for.
    debt.ledgerName = 'Invented Household Rewards Mastercard';
    d.liveOverlay.currentPeriodActuals.transactions.push({ id: 'invented-paying', coverageRef: 'invented-paying',
      date: '2026-08-18', amount: 1000, currency: 'cad', pending: false, accountRole: 'household-cash',
      atlasAccountId: 'chequing-a', categoryLabel: 'Credit Card Payment', kindHint: 'payment',
      cardPaymentIdentity: true, cardPaymentNoteDestination: debt.id, savingsPostingEvidence: 'posted' });
  }
  return d;
}

async function open(browser, large, multiple = false) {
  const page = await browser.newPage({ viewport: { width: 375, height: 900 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.origin !== 'http://stack.test') return route.abort();
    if (u.pathname === '/data.json') return route.fulfill({ json: data(large, multiple) });
    if (['/periods.json', '/balance-history.json', '/running-build.json'].includes(u.pathname)) return route.fulfill({ json: null });
    const f = path.join(root, 'public', u.pathname === '/' ? 'index.html' : u.pathname.slice(1));
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: fs.readFileSync(f), contentType: types[path.extname(f)] || 'application/octet-stream' });
  });
  await page.goto('http://stack.test/?view=stack');
  await page.waitForSelector('#stack-root .wf-slab');
  await page.evaluate(() => document.fonts.ready);
  await page.click('[data-wf-toggle="credit"]');
  await page.waitForSelector('[data-wf-toggle="credit"][aria-expanded="true"]');
  return { page, errors };
}

async function geometry(page) {
  return page.evaluate(() => {
    const row = document.querySelector('#stack-root .wf-credit .wf-card[data-row="card"]');
    if (!row) return { measured: false };
    const ink = el => { const r = document.createRange(); r.selectNodeContents(el); return [...r.getClientRects()].filter(x => x.width > 0 && x.height > 0); };
    const name = row.querySelector('.wf-name b');
    const figures = [...row.querySelectorAll('.wf-card-figures .n:not([data-unpublished])')];
    const nameRects = ink(name), figureRects = figures.flatMap(ink);
    const box = row.getBoundingClientRect();
    const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const all = [...nameRects, ...figureRects];
    return { name: name.textContent.trim(), measured: nameRects.length > 0 && figures.length >= 2 && figureRects.length >= 2,
      nameLines: new Set(nameRects.map(x => Math.round(x.top))).size,
      collision: nameRects.some(a => figureRects.some(b => hit(a, b))),
      clipped: all.some(x => x.left < box.left - .5 || x.right > box.right + .5 || x.top < box.top - .5 || x.bottom > box.bottom + .5),
      amounts: figures.map(x => x.textContent.trim()), extras: row.querySelectorAll('.wf-due, .wf-check, .wf-card-detail, small').length,
      scroll: document.documentElement.scrollWidth > document.documentElement.clientWidth };
  });
}

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try {
    for (const large of [false, true]) {
      const { page, errors } = await open(browser, large);
      const got = await geometry(page);
      assert.ok(got.measured, 'a card and its paid / total figures must draw');
      assert.equal(got.collision, false, 'name must not overlap figures');
      assert.equal(got.clipped, false, 'card text must stay inside its row');
      assert.equal(got.scroll, false, 'no horizontal scroll');
      if (!large) assert.equal(got.nameLines, 1, 'short card name stays on one line');
      if (large) assert.equal(got.name, 'Invented Household Rewards Mastercard', 'the long card name is printed whole');
      if (large) assert.ok(got.amounts.some(x => /1,000/.test(x)), 'the actual large published amount is printed');
      assert.equal(got.extras, 0, 'a card row is its name and paid / total only: no date, check or second line');
      assert.deepEqual(errors, []);
      if (large) {
        await page.addStyleTag({ content: 'html.stack-view .stack-waterfall .wf-card { flex-wrap: nowrap !important; } html.stack-view .stack-waterfall .wf-card .wf-name { flex: initial !important; flex-wrap: nowrap !important; max-width: none !important; } html.stack-view .stack-waterfall .wf-card .wf-name b { white-space: nowrap !important; }' });
        const mutant = await geometry(page);
        assert.ok(mutant.collision || mutant.clipped, 'restoring the old narrow layout must fail the geometry check');
        assert.deepEqual(mutant.amounts, got.amounts, 'layout must preserve every printed published figure');
      }
      await page.click('[data-stack-credit-toggle]', { position: { x: 10, y: 20 } });
      assert.equal(await page.getAttribute('[data-stack-credit-toggle]', 'aria-expanded'), 'true', 'neighbouring Credit card remains operable');
      await page.close();
    }
    const multiple = await open(browser, false, true);
    const noDate = await multiple.page.evaluate(() => {
      const row = document.querySelector('#stack-root .wf-credit .wf-card[data-row="card"]');
      return row ? { due: !!row.querySelector('.wf-due'), amounts: row.querySelectorAll('.wf-card-figures .n').length } : null;
    });
    assert.ok(noDate && noDate.amounts >= 2, 'multiple-minimum card is present with figures');
    assert.equal(noDate.due, false, 'no card row prints a date, whether it has one minimum or several');
    assert.deepEqual(multiple.errors, []);
    await multiple.page.close();
  } finally { await browser.close(); }
  console.log('Credit phone layout: synthetic page, control and mutant verified');
})().catch(e => { console.error(e); process.exitCode = 1; });
