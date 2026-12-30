'use strict';
/* Runs one browser suite so that it cannot pass without a browser: `node scripts/run-browser-suite.js test-money-chat-browser`
 *
 * Many suites end green when Playwright is missing, because `npm test` has none (test/test-suites-playwright-reach.js). In the
 * job that exists to run them, that same green would say that a page had been looked at when nobody had. Here a missing
 * Playwright, and a suite that ended without ever opening Chromium, are failures. (.github/workflows/phone-layout.yml)
 */
const path = require('node:path');
const { spawnSync } = require('node:child_process');

if (require.main === module) {
  const suite = process.argv[2];
  if (process.argv.length !== 3 || !/^(?:test|browser)-[a-z0-9-]+$/.test(suite || '')) { console.error('one suite name, please'); process.exit(1); }
  const run = spawnSync(process.execPath, ['-r', __filename, path.join(__dirname, '..', 'test', suite + '.js')], { stdio: 'inherit' });
  process.exitCode = run.status === null ? 1 : run.status;
} else {
  // Loaded before the suite, in its own process.
  const { chromium } = require('playwright');
  let opened = 0;
  for (const way of ['launch', 'launchPersistentContext']) {
    const real = chromium[way];
    chromium[way] = async function (...args) { const browser = await real.apply(this, args); opened++; return browser; };
  }
  process.on('exit', () => {
    if (opened) return;
    console.error('This suite ended without opening a browser.');
    process.exitCode = 1;
  });
}
