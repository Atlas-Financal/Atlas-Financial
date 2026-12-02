'use strict';

// Exercise the real Stack boot with an invented served document. Mutation
// mode removes only the public amount admission and must fail this assertion.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { served } = require('./fixtures/budget-surface-data');

const origin = 'http://stack-debt.test';
const publicDir = path.resolve(__dirname, '..', 'public');
const observe = `
  const original = Forecast.budgetRecommendInputs;
  Forecast.budgetRecommendInputs = function (data, ...rest) {
    const result = original(data, ...rest);
    if (data.debts?.[0]?.id === 'travelvisa') {
      const amountFields = ['balance', 'pending', 'limit'];
      window.__stackDebtAdmission = {
        source: amountFields.map(field => data.debts[0][field]),
        options: amountFields.map(field => result.debts[0][field]),
      };
    }
    return result;
  };
`;

async function run() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  try {
    const page = await browser.newPage();
    const data = served();
    Object.assign(data.debts[0], { balance: '92', pending: '2', limit: '100' });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/data.json') return route.fulfill({ json: data });
      if (['/periods.json', '/balance-history.json', '/running-build.json'].includes(url.pathname)) {
        return route.fulfill({ json: null });
      }
      const file = path.join(publicDir, url.pathname === '/' ? 'index.html' : url.pathname);
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
      if (url.pathname !== '/forecast.js') return route.fulfill({ path: file });
      let source = fs.readFileSync(file, 'utf8');
      if (process.argv.includes('--mutant')) {
        const call = 'registry.publicExports(knownAmount,';
        assert.ok(source.includes(call), 'mutant must disable the active admission call');
        source = source.replace(call, 'registry.publicExports(undefined,');
      }
      return route.fulfill({ body: source + '\n;(() => {' + observe + '})();', contentType: 'application/javascript' });
    });
    await page.goto(origin + '/?view=stack');
    await page.waitForFunction(() => window.__stackDebtAdmission);
    const evidence = await page.evaluate(() => window.__stackDebtAdmission);
    assert.deepEqual(evidence.source, ['92', '2', '100'], 'the served source evidence remains text');
    assert.deepEqual(evidence.options, [92, 2, 100], 'Stack boot passes numeric debt amounts to Forecast');
    await page.waitForSelector('#stack-root [data-stack-credit]');
    console.log('Stack debt amount admission passed.');
  } finally {
    await browser.close();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
