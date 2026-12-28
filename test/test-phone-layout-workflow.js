'use strict';
/* The phone-layout browser tests really run in CI. `node test/test-phone-layout-workflow.js`
 *
 * They need Chromium, so the node manifest leaves them out (the `browser-`
 * prefix in test/test.js); nothing ran them until .github/workflows/phone-layout.yml.
 * This suite runs that job's own step, taken from the workflow file, with a stub
 * in place of each browser test, and proves:
 *   - the step runs exactly the three tests, once each, through the private
 *     CI output wrapper, and publishes one outcome record for each;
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
const TESTS = ['browser-stack-credit-phone-head', 'browser-stack-long-bill-name', 'browser-page-day-notice-contrast'];
const CANARY = 'STUB-CANARY-TEXT';
const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/phone-layout.yml'), 'utf8').replace(/\r\n/g, '\n');
const active = workflow.split('\n').filter(line => !/^\s*#/.test(line)).join('\n');
let failures = 0, checks = 0;
function check(label, fn) {
  checks++;
  try { fn(); console.log(`  PASS  ${label}`); }
  catch (error) { failures++; console.error(`  FAIL  ${label}: ${error.message}`); }
}

function runStep(failing = null) {
  const step = workflow.split('- name: Run the phone layout browser tests\n')[1];
  assert(step, 'the browser step is present');
  const script = step.split('        run: |\n')[1].split('\n').map(line => line.replace(/^ {10}/, '')).join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-layout-workflow-'));
  try {
    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.mkdirSync(path.join(dir, 'test'));
    fs.copyFileSync(path.join(ROOT, 'scripts/ci-output.js'), path.join(dir, 'scripts/ci-output.js'));
    for (const name of TESTS) fs.writeFileSync(path.join(dir, 'test', name + '.js'),
      `require('fs').appendFileSync('ran.txt', ${JSON.stringify(name + '\n')});\n`
      + `console.log(${JSON.stringify(CANARY)});\nprocess.exitCode = ${name === failing ? 1 : 0};\n`);
    const result = spawnSync('bash', ['-e', '-c', script],
      { cwd: dir, encoding: 'utf8', env: { ...process.env, ATLAS_CI_DIAGNOSTICS_DIR: path.join(dir, 'private') } });
    const records = result.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
    return { status: result.status, output: result.stdout + result.stderr, records,
      ran: fs.readFileSync(path.join(dir, 'ran.txt'), 'utf8').trim().split('\n') };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

check('the step runs the three tests once each and publishes a record for each', () => {
  const run = runStep();
  assert.equal(run.status, 0, run.output);
  assert.deepEqual(run.ran, TESTS);
  assert.deepEqual(run.records.map(r => [r.identity, r.status, r.executed]), TESTS.map(name => [name, 'pass', true]));
  assert.ok(run.output.includes('phone layout tests run: 3 of 3'));
  assert.ok(!run.output.includes(CANARY), 'what a test prints stays private');
});

check('any one failing test fails the step, and the others still run', () => {
  for (const failing of TESTS) {
    const run = runStep(failing);
    assert.notEqual(run.status, 0, failing);
    assert.deepEqual(run.ran, TESTS, failing);
    assert.deepEqual(run.records.filter(r => r.status === 'fail').map(r => r.identity), [failing]);
  }
});

check('each listed test exists and fails, rather than skips, without Playwright', () => {
  for (const name of TESTS) {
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
