'use strict';
/* Runs one browser suite so that it cannot pass unseen: `node scripts/run-browser-suite.js test-money-chat-browser`
 *
 * Many suites end green when Playwright is missing, because `npm test` has none (test/test-suites-playwright-reach.js). In the
 * job that exists to run them (.github/workflows/phone-layout.yml), that same green would say that a page had been looked at
 * when nobody had. Here a suite fails when Playwright is missing, when it ended without ever opening Chromium, and when it ended
 * without the words it prints at its very end (scripts/browser-suites.json): node ends with 0 also after an early exit, or when
 * the suite waits for something that never comes.
 */
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { isMainThread } = require('node:worker_threads');
const LAST_WORDS = require('./browser-suites.json');

if (require.main === module) {
  const suite = process.argv[2];
  if (process.argv.length !== 3 || !Object.hasOwn(LAST_WORDS, suite)) { console.error('one suite of scripts/browser-suites.json, please'); process.exit(1); }
  const run = spawnSync(process.execPath, ['-r', __filename, path.join(__dirname, '..', 'test', suite + '.js')],
    { stdio: 'inherit', env: { ...process.env, ATLAS_BROWSER_SUITE: suite } });
  process.exitCode = run.status === null ? 1 : run.status;
} else if (isMainThread && process.env.ATLAS_BROWSER_SUITE) {
  // Loaded before the suite, in its own process. Its workers and the processes it starts inherit the -r, not the task: the name is
  // taken out of the environment here, before the suite runs.
  const { chromium } = require('playwright');
  const last = LAST_WORDS[process.env.ATLAS_BROWSER_SUITE];
  delete process.env.ATLAS_BROWSER_SUITE;
  let opened = 0, said = '', reached = false;
  for (const way of ['launch', 'launchPersistentContext']) {
    const real = chromium[way];
    chromium[way] = async function (...args) { const browser = await real.apply(this, args); opened++; return browser; };
  }
  const write = process.stdout.write;
  process.stdout.write = function (chunk, ...rest) {
    said = (said + chunk).slice(-4000);
    reached ||= said.includes(last);
    return write.call(this, chunk, ...rest);
  };
  process.on('exit', () => {
    if (opened && reached) return;
    console.error(opened ? 'This suite ended before its last words.' : 'This suite ended without opening a browser.');
    process.exitCode = 1;
  });
}
