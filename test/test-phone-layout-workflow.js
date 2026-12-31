'use strict';
/* The phone-layout browser tests really run in CI. `node test/test-phone-layout-workflow.js`
 *
 * They need Chromium, so the node manifest leaves them out (the `browser-`
 * prefix in test/test.js); nothing ran them until .github/workflows/phone-layout.yml.
 * This suite runs that job's own step, taken from the workflow file, with a stub
 * in place of each browser test, and proves:
 *   - each part of the job runs exactly its tests, once each, through the private
 *     CI output wrapper, and publishes one outcome record for each;
 *   - a missing Playwright, and a test that ends without opening a browser or before
 *     its own last words, fail;
 *   - one failing test fails the step and does not stop the others;
 *   - the job runs on every pull request that is not a draft, with no other
 *     condition that skips it.
 * No browser is started here and nothing the stubs print is published.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { IF_NOT_DRAFT, PR_TYPES } = require('./lib/workflow-graph');

const ROOT = path.join(__dirname, '..');
const PARTS = {
  layout: ['browser-stack-credit-phone-head', 'browser-stack-long-bill-name', 'browser-page-day-notice-contrast', 'browser-answer-aside'],
  chat: ['test-money-chat-browser', 'test-money-chat-stand-in-browser'],
  'page-1': [
    'browser-stack-shell', 'browser-stack-layout', 'browser-stack-amounts-left', 'browser-stack-last-card-full-height',
    'browser-stack-sheet-scroll', 'browser-stack-reorder', 'browser-open-list-stays', 'browser-stack-card-motion',
    'browser-stack-refresh-feedback', 'browser-routes-render', 'browser-stale-evidence-never-now',
    'test-stack-phone-browser', 'test-browser-stack-page-day-labels',
  ],
  'page-2': [
    'browser-app-release-resume', 'browser-boot-treatment', 'browser-startup-feedback', 'browser-early-data-fetch',
    'test-browser-observation-memory', 'browser-phone-calculates-once', 'browser-demo-mode', 'test-running-build', 'test-client-timing-browser',
    'test-acceptance-harness-views', 'test-timeline-every-saved-close',
  ],
  'figures-1': [
    'browser-budget-detail-payee', 'browser-credit-phone-layout', 'browser-stack-bills-account',
    'browser-stack-credit', 'browser-stack-credit-partial-head', 'browser-stack-debt-amount-admission',
    'browser-stack-retain-summary-totals', 'browser-stack-savings-paid', 'browser-stack-savings-phone-totals',
    'test-bills-card-dated-word', 'test-payday-answer-stays-hidden',
  ],
  'figures-2': [
    'test-bill-above-range-tie', 'test-linked-bill-misfit-named',
    'test-opening-gate-no-seed-outside-walk', 'test-pending-card-bill-exact-amount', 'test-savings-retail-display',
    'test-unplanned-bill-label-counted',
  ],
};
const TESTS = Object.values(PARTS).flat();
// What stands in for each browser test: it opens the invented Playwright's browser, as the real ones do.
const OPENS = fs.readFileSync(path.join(ROOT, 'test/fixtures/browser-suite-stand-in.js'), 'utf8');
const CANARY = 'STUB-CANARY-TEXT';
const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/phone-layout.yml'), 'utf8').replace(/\r\n/g, '\n');
const active = workflow.split('\n').filter(line => !/^\s*#/.test(line)).join('\n');
let failures = 0, checks = 0;
function check(label, fn) {
  checks++;
  try { fn(); console.log(`  PASS  ${label}`); }
  catch (error) { failures++; console.error(`  FAIL  ${label}: ${error.message}`); }
}

const LAST_WORDS = require('../scripts/browser-suites.json');

function runStep(part, { failing = null, body = OPENS, playwright = true, ends = true } = {}) {
  const step = workflow.split('- name: Run the phone layout browser tests\n')[1];
  assert(step, 'the browser step is present');
  const script = step.split('        run: |\n')[1].split('\n').map(line => line.replace(/^ {10}/, '')).join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-layout-workflow-'));
  try {
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.mkdirSync(path.join(dir, 'test'));
    for (const name of ['ci-output', 'run-browser-suite']) fs.copyFileSync(path.join(ROOT, 'scripts', name + '.js'), path.join(dir, 'scripts', name + '.js'));
    fs.copyFileSync(path.join(ROOT, 'scripts/browser-suites.json'), path.join(dir, 'scripts/browser-suites.json'));
    if (playwright) {
      fs.mkdirSync(path.join(dir, 'node_modules/playwright'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'node_modules/playwright/index.js'), 'module.exports = { chromium: { launch: async () => ({}), launchPersistentContext: async () => ({}) } };\n');
    }
    for (const name of TESTS) fs.writeFileSync(path.join(dir, 'test', name + '.js'),
      `require('fs').appendFileSync('ran.txt', ${JSON.stringify(name + '\n')});\n`
      + body + `console.log(${JSON.stringify(CANARY + (ends ? LAST_WORDS[name] : ''))});\nprocess.exitCode = ${name === failing ? 1 : 0};\n`);
    const result = spawnSync('bash', ['-e', '-c', script],
      { cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_PATH: '', PART: part, ATLAS_CI_DIAGNOSTICS_DIR: path.join(dir, 'private') } });
    const records = result.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
    return { status: result.status, output: result.stdout + result.stderr, records,
      ran: fs.existsSync(path.join(dir, 'ran.txt')) ? fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8').trim().split('\n') : [] };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

check('each part runs its tests once each and publishes a record for each', () => {
  assert.deepEqual(/^ {8}part: \[(.+)\]$/m.exec(active)[1].split(', '), Object.keys(PARTS), 'the job starts exactly these parts');
  assert.match(active, /^ {6}fail-fast: false$/m, 'a red part does not stop the others');
  for (const [part, tests] of Object.entries(PARTS)) {
    const run = runStep(part);
    assert.equal(run.status, 0, run.output);
    assert.deepEqual(run.ran, tests);
    assert.deepEqual(run.records.map(r => [r.identity, r.status, r.executed]), tests.map(name => [name, 'pass', true]));
    assert.ok(run.output.includes(`phone layout tests run: ${tests.length} of ${tests.length}`));
    assert.ok(!run.output.includes(CANARY), 'what a test prints stays private');
  }
  assert.notEqual(runStep('nothing').status, 0, 'a part without a list is no pass');
});

check('no Playwright, or a test that skips itself, ends without a browser or before its last words, is a failure', () => {
  // The runner is the same for every part: the two short ones prove it.
  for (const part of ['layout', 'chat']) for (const how of [{ playwright: false }, { body: 'process.exit(0);\n' }, { body: '' },
    // The browser was open, and then: an early exit, a wait for what never comes, an end that says nothing.
    { body: OPENS + 'setImmediate(() => process.exit(0));\nreturn;\n' }, { body: OPENS + 'new Promise(() => {}).then(() => console.log("never"));\n', ends: false }, { ends: false }]) {
    const tests = PARTS[part];
    const run = runStep(part, how);
    assert.notEqual(run.status, 0, part);
    assert.deepEqual(run.records.map(r => [r.identity, r.status]), tests.map(name => [name, 'fail']));
  }
});

check('a test may start workers and processes of its own: the runner does not judge those', () => {
  const body = OPENS + "const { Worker } = require('worker_threads'); new Worker('', { eval: true }).on('exit', code => { if (code) process.exitCode = 1; });\n"
    + "require('child_process').fork(require('path').join(__dirname, '../scripts/ci-output.js'), ['--nothing'], { stdio: 'ignore' }).on('exit', code => { if (code !== 1) process.exitCode = 1; });\n";
  const run = runStep('chat', { body: body.replace(/require\('worker_threads'\)/, "require('node:worker_threads')") });
  assert.equal(run.status, 0, run.output);
});

check('any one failing test fails the step, and the others still run', () => {
  // Every test of the short parts, one in the middle of each long one: the loop is the same.
  for (const [part, tests] of Object.entries(PARTS)) for (const failing of tests.length > 5 ? [tests[5]] : tests) {
    const run = runStep(part, { failing });
    assert.notEqual(run.status, 0, failing);
    assert.deepEqual(run.ran, tests, failing);
    assert.deepEqual(run.records.filter(r => r.status === 'fail').map(r => r.identity), [failing]);
  }
});

check('each listed test exists, and one that is not registered for npm test fails by itself without Playwright', () => {
  assert.deepEqual(Object.keys(LAST_WORDS).sort(), [...TESTS].sort(), 'the runner knows exactly the listed tests');
  for (const name of TESTS) assert.ok(fs.readFileSync(path.join(ROOT, 'test', name + '.js'), 'utf8').includes(LAST_WORDS[name]), name + ' prints its last words');
  for (const name of PARTS.layout) {
    const source = fs.readFileSync(path.join(ROOT, 'test', name + '.js'), 'utf8');
    assert.match(source, /^const \{ chromium \} = require\('playwright'\);$/m, name);
    assert.doesNotMatch(source, /\bSKIP\b/, name);
  }
});

check('the job runs on every pull request that is not a draft, on its own, and cannot be otherwise skipped or forgiven', () => {
  assert.ok(active.includes(`\n  pull_request:\n    types: [${PR_TYPES.join(', ')}]\n`));
  assert.deepEqual(active.match(/^\s+if:.*$/gm), [IF_NOT_DRAFT]);
  assert.doesNotMatch(active, /^\s+(paths|paths-ignore|continue-on-error):/m);
  assert.match(active, /playwright@\d+\.\d+\.\d+ /, 'Playwright is pinned to an exact version');
  const scoreboard = fs.readFileSync(path.join(ROOT, '.github/workflows/acceptance-scoreboard.yml'), 'utf8');
  for (const name of TESTS) assert.ok(!scoreboard.includes(name), name + ' is not in the scoreboard job');
});

console.log(`\n${checks - failures} of ${checks} passed`);
process.exitCode = failures ? 1 : 0;
