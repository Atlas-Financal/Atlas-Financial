'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { historical, served } = require('./fixtures/budget-surface-data');

const origin = 'http://stack-summary.test';
const publicDir = path.join(__dirname, '..', 'public');
const noData = new Set(['/periods.json', '/balance-history.json', '/running-build.json']);
// The $1,400 mortgage debit counts as paid only once the reading ties it to its bill (the receipt below, the same boundary
// the fixture's earlyInternet uses). Bills due: 1,400 + 120 + 85 = 1,605.
const mortgageReceipt = () => {
  const data = served(), packet = data.liveOverlay.currentPeriodActuals;
  const debit = packet.transactions.find(tx => tx.amount === 1400);
  debit.representedBill = true;
  packet.representedActuals.push({ id: 'mortgage', date: '2026-08-15', actual: 1400, postedOn: '2026-08-15', transactionId: debit.id });
  return data;
};
const cases = [
  {
    name: 'current Budget with unavailable actual',
    data: () => served({ estimatedBills: 400, billsConfidence: 'unknown' }),
    expected: { budget: '— / $730' },
  },
  {
    name: 'past Bills with unavailable paid and Budget with neither side',
    data: () => historical('missing', 'unverified'),
    period: '2026-07-31',
    expected: { bills: '— / $105', budget: '—' },
  },
  {
    name: 'qualified Bills and Budget with both sides',
    data: mortgageReceipt,
    expected: { bills: '$1,400 / $1,605', budget: '$444 / $730' },
  },
  {
    name: 'the same payment, tied to no bill, is a known $0 paid and never a tick',
    data: () => served(),
    expected: { bills: '$0 / $1,605', budget: '$444 / $730' },
  },
];

async function prove(browser, { name, data, period, expected }, mutant) {
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  try {
    const input = data();
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/data.json') return route.fulfill({ json: input });
      if (noData.has(url.pathname)) return route.fulfill({ json: null });
      const file = path.join(publicDir, url.pathname === '/' ? 'index.html' : url.pathname);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
      if (!mutant || url.pathname !== '/stack-cards.js') return route.fulfill({ path: file });
      const source = fs.readFileSync(file, 'utf8');
      const anchor = 'var f = figure == null && figureOf == null';
      assert.equal(source.split(anchor).length, 2, 'mutant restores the original left-only condition');
      return route.fulfill({
        body: source.replace(anchor, 'var f = figure == null'),
        contentType: 'application/javascript',
      });
    });
    await page.goto(origin + '/?view=stack');
    await page.waitForSelector('#stack-root [data-stack-card="budget"]');
    if (period) {
      const chip = page.locator(`[data-stack-period*="${period}"]`);
      await chip.click();
      await page.waitForSelector(`[data-stack-period*="${period}"][aria-pressed="true"]`);
    }
    for (const [card, amount] of Object.entries(expected)) {
      const figure = await page.locator(`[data-stack-card="${card}"] summary .sc-f`).textContent();
      assert.equal(figure.trim(), amount, name + ' — ' + card);
    }
    console.log('PASS ' + name);
  } finally {
    await page.close();
  }
}

async function main() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try {
    for (const testCase of cases) await prove(browser, testCase, process.argv.includes('--mutant'));
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
