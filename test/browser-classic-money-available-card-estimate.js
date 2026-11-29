'use strict';

// #1720, served-page proof: the classic Budget page (?view=classic), "Today's
// money" sheet opened the way a household opens it, at desktop and phone
// width. While the Bills account holds less than the card purchases still to
// repay, "Money available" must not print the full pooled cash.
// Invented accounts only; expected amounts are the invented balances below.
// Run manually: CHROME_PATH=<chromium executable> node test/browser-classic-money-available-card-estimate.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const periodsPath = path.resolve(__dirname, '../public/periods.json');
const dataPath = path.resolve(__dirname, '../data.json');
const read = fs.readFileSync;
fs.readFileSync = function (file, ...opts) {
  const absolute = typeof file === 'string' ? path.resolve(file) : file;
  if (absolute === periodsPath) return '{"monthly":[]}';
  if (absolute === dataPath) throw new Error('This test uses invented observations');
  return read.call(this, file, ...opts);
};

const Live = require('../scripts/live-plan');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { chromium } = require('playwright');

function served(bills, other, charges) {
  const input = world(charges ? [['card', charges, null, 'purchase']] : [], { reserveSavings: true, edit(candidate) {
    candidate.identity = { rules: [], billPaymentPayees: [] };
    candidate.payload.accounts[0].balance = bills;
    candidate.payload.accounts[1].balance = other;
    candidate.data.plan.startingCash.breakdown[0].value = bills;
    candidate.data.plan.startingCash.breakdown[1].value = other;
    for (const account of candidate.payload.accounts) account.last_fetch = candidate.asOf + 'T17:00:00Z';
  } });
  const { data } = Live.fromObservation(input);
  return { asOf: input.asOf, data: { ...data, meta: { ...(data.meta || {}), asOf: input.asOf } } };
}

async function moneyAvailable(browser, scenario, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.setFixedTime(new Date(scenario.asOf + 'T19:00:00Z'));
  const assets = path.join(__dirname, '..', 'public');
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://classic.test' || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/data.json') return route.fulfill({ json: scenario.data });
    if (['/periods.json', '/balance-history.json', '/running-build.json'].includes(url.pathname)) return route.fulfill({ json: null });
    if (url.pathname === '/') return route.fulfill({ path: path.join(assets, 'index.html') });
    if (/^\/(?:fonts\/)?[\w.-]+\.(?:js|css|woff2|svg|jpg|png)$/.test(url.pathname)) {
      return route.fulfill({ path: path.join(assets, url.pathname.slice(1)) });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto('http://classic.test/?view=classic');
  const trigger = page.locator('[data-budget-cash-how]').first();
  await trigger.waitFor({ state: 'attached', timeout: 30000 });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const block = page.locator('[data-payday-breakdown="Money available"]').first();
  await block.waitFor({ state: 'visible', timeout: 10000 });
  const shown = (await block.innerText()).replace(/\s+/g, ' ').trim();
  await block.locator('summary').click();
  const opened = (await block.innerText()).replace(/\s+/g, ' ').trim();
  assert.deepEqual(errors, [], 'no page errors');
  await page.close();
  return { shown, opened };
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
  let checks = 0;
  try {
    // Invented: Bills 5.00 against a 10.00 card purchase; the other chequing holds 3,000.00 (pooled 3,005.00).
    const short = served(5, 3000, 10);
    // Invented control: Bills 50.00 covers the 10.00 purchase (pooled 3,050.00).
    const covered = served(50, 3000, 10);
    for (const width of [1280, 390]) {
      const s = await moneyAvailable(browser, short, width);
      assert.ok(!/3,005/.test(s.shown + s.opened), `${width}px: the pooled 3,005.00 is not printed — ${s.opened}`);
      assert.match(s.shown, /Money available Unavailable/i, `${width}px: the sheet shows Unavailable — ${s.shown}`);
      assert.match(s.opened, /Money available: unavailable\./i, `${width}px: the existing unavailable words — ${s.opened}`);
      checks += 3;
      const c = await moneyAvailable(browser, covered, width);
      assert.match(c.shown, /Money available \$3,050\.00/i, `${width}px control: Money available $3,050.00 — ${c.shown}`);
      checks += 1;
      console.log(`  PASS  ${width}px: short withholds Money available; covered prints $3,050.00`);
    }
  } finally {
    await browser.close();
  }
  console.log(`\n${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
