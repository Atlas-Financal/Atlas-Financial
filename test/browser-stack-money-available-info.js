'use strict';

// #1761: the default Budget route, with the shipped page and scripts and invented data.
// Run with Playwright installed: CHROME_PATH=<optional executable> node test/browser-stack-money-available-info.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const assets = path.join(root, 'public');
const read = fs.readFileSync;
const dataPath = path.join(root, 'data.json');
const periodsPath = path.join(assets, 'periods.json');
const identityPath = path.join(root, 'docs', 'connectivity', 'transaction-identity.json');
let identityRules = { schema: 'atlas-provider-transaction-identity/v1', rules: [], billPaymentPayees: [] };
fs.readFileSync = function (file, ...args) {
  const resolved = typeof file === 'string' ? path.resolve(file) : file;
  if (resolved === dataPath) throw new Error('This test uses invented observations only');
  if (resolved === periodsPath) return '{"monthly":[]}';
  if (resolved === identityPath) return JSON.stringify(identityRules);
  return read.call(this, file, ...args);
};

const Live = require('../scripts/live-plan');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const rollover = require('./ledger-simulator/payday-previous-day-budget');
const server = read(path.join(root, 'server.js'), 'utf8');
assert.match(server, /const budgetHtml = fs\.readFileSync\(path\.join\(__dirname, 'public', 'index\.html'\), 'utf8'\)\s*\.replace\('Running build unavailable', RunningBuild\.label\(__dirname, runningBuildSha\)\);/);
assert.match(server, /app\.get\(\['\/', '\/index\.html'\], \(_req, res\) => res\.type\('html'\)\.end\(budgetHtml\)\);/);
const html = read(path.join(assets, 'index.html'), 'utf8')
  .replace('Running build unavailable', 'Running build (invented test)');

function scenario(bills, weekly, minimum) {
  const input = world([['card', 10, null, 'purchase']], { edit(candidate) {
    candidate.payload.accounts[0].balance = candidate.data.plan.startingCash.breakdown[0].value = bills;
    candidate.payload.accounts[1].balance = candidate.data.plan.startingCash.breakdown[1].value = weekly;
    candidate.data.plan.obligations[0].amount = minimum;
  } });
  const { data } = Live.fromObservation(input);
  return { data, asOf: input.asOf };
}

async function openBudget(browser, input, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width === 390, serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.setFixedTime(new Date(input.asOf + 'T19:00:00Z'));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://budget.test' || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (url.pathname === '/data.json') return route.fulfill({ json: input.data });
    if (['/periods.json', '/balance-history.json', '/running-build.json'].includes(url.pathname)) return route.fulfill({ json: null });
    if (/^\/(?:fonts\/)?[\w.-]+\.(?:js|css|woff2|svg|jpg|png)$/.test(url.pathname)) {
      const asset = path.join(assets, url.pathname.slice(1));
      if (fs.existsSync(asset)) return route.fulfill({ path: asset });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  try {
    await page.goto('http://budget.test/');
    const stack = page.locator('#stack-root');
    await stack.waitFor({ state: 'visible' });
    assert.equal(await page.locator('#operating-surface').isVisible(), false);
    const trigger = stack.getByRole('button', { name: 'Current balance and funding details', exact: true });
    await trigger.waitFor({ state: 'visible', timeout: 4000 });
    const targetBox = await trigger.boundingBox();
    assert.ok(targetBox && targetBox.width >= 44 && targetBox.height >= 44 && targetBox.x >= 0
      && targetBox.x + targetBox.width <= width, 'the visible info control has a usable target within the viewport');
    const evidence = stack.getByRole('region', { name: 'Current balance and funding evidence', includeHidden: true });
    assert.equal(await evidence.isVisible(), false);
    const target = await trigger.getAttribute('aria-controls');
    assert.equal(target, await evidence.getAttribute('id'));
    assert.equal(await page.locator('#' + target).count(), 1);
    if (width === 390) {
      await trigger.tap();
    } else {
      await stack.getByRole('button', { name: 'Refresh', exact: true }).focus();
      await page.keyboard.press('Tab');
      assert.equal(await trigger.evaluate(node => node === document.activeElement), true);
      await page.keyboard.press('Enter');
    }
    await evidence.waitFor({ state: 'visible' });
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
    assert.deepEqual(errors, []);
    return { page, stack, trigger, evidence, errors };
  } catch (error) {
    await page.close();
    throw error;
  }
}

const amounts = async evidence => {
  const available = evidence.locator('[data-payday-breakdown="Money available"] > summary');
  const bills = evidence.locator('[data-payday-breakdown="Bills & required minimums"] > summary');
  return { available: await available.locator('.instruction-amount, .instruction-state').innerText(),
    requirement: await bills.locator('.instruction-amount, .instruction-state').innerText(),
    warning: await bills.locator('.instruction-warning').allTextContents() };
};

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try {
    // With $0 cash, none of the $25 minimum is funded. With $5, $20 is short.
    for (const [width, cash, shortfall] of [[1280, 0, 25], [390, 5, 20]]) {
      const { page, stack, trigger, evidence, errors } = await openBudget(browser, scenario(cash, 0, 25), width);
      assert.deepEqual(await amounts(evidence), { available: 'Unavailable', requirement: '$25.00',
        warning: ['Shortfall of $' + shortfall + '.00 — bills are not fully covered.'] });
      if (width === 1280) {
        const periodChip = stack.locator('[data-stack-period="2026-10-02"]');
        await periodChip.click();
        assert.equal(await periodChip.getAttribute('aria-pressed'), 'true');
        assert.equal(await evidence.isVisible(), true);
        // The next period's waterfall has no one-time Sep 20 minimum. This
        // pane is still today's requirement, sourced from the current cash allocation.
        assert.equal((await amounts(evidence)).requirement, '$25.00');
        await evidence.getByRole('button', { name: 'Back to overview' }).focus();
        await page.keyboard.press('Escape');
      } else {
        await evidence.getByRole('button', { name: 'Back to overview' }).tap();
      }
      assert.equal(await evidence.isVisible(), false);
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
      assert.equal(await trigger.evaluate(node => node === document.activeElement), true);
      assert.deepEqual(errors, []);
      await page.close();
    }

    // The existing availability guard must clear when Bills covers the $10
    // card purchase. $50 + $3,000 = $3,050 and the $25 minimum is fully funded.
    const qualified = await openBudget(browser, scenario(50, 3000, 25), 1280);
    assert.deepEqual(await amounts(qualified.evidence), { available: '$3,050.00', requirement: '$25.00', warning: [] });
    await qualified.page.close();

    // A missing declared minimum and a qualified zero minimum must remain distinct.
    const unknown = await openBudget(browser, scenario(0, 0, null), 390);
    assert.deepEqual(await amounts(unknown.evidence), { available: 'Unavailable', requirement: '—', warning: [] });
    await unknown.page.close();
    const zero = await openBudget(browser, scenario(0, 0, 0), 1280);
    assert.deepEqual(await amounts(zero.evidence), { available: 'Unavailable', requirement: '$0.00', warning: [] });
    await zero.page.close();

    // The last day's bill is already paid. Payday adds one different unpaid bill.
    identityRules = rollover.IDENTITY_RULES;
    for (const [requestDay, evidenceDay, expected] of [
      [rollover.YESTERDAY, rollover.YESTERDAY, '$0.00'],
      [rollover.PAYDAY, rollover.YESTERDAY, '$90.00'],
      [rollover.PAYDAY, rollover.PAYDAY, '$90.00'],
    ]) {
      const payload = rollover.bankReading({ requestDay, evidenceDay, utilityPosted: true });
      const { data, observation } = await rollover.serve(payload);
      assert.equal(observation.qualified, true);
      const { page, evidence } = await openBudget(browser, { data, asOf: requestDay }, 1280);
      const { available, requirement, warning } = await amounts(evidence);
      assert.equal(requirement, expected, `Budget on ${requestDay} with balances from ${evidenceDay}`);
      assert.deepEqual(warning, []);
      if (requestDay !== evidenceDay) {
        assert.match(available, /\$1,305\.00 as of August 27/);
        const bill = evidence.locator('[data-payday-breakdown="Bills & required minimums"]');
        assert.match(await bill.textContent(), /Funding is unconfirmed/i);
      }
      await page.close();
    }
  } finally {
    await browser.close();
    fs.readFileSync = read;
  }
  console.log('PASS Stack Budget Money available disclosure: desktop keyboard, mobile touch, current period, covered, unknown and known zero');
})().catch(error => { console.error(error); process.exitCode = 1; });
