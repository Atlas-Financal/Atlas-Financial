'use strict';
/* scripts/catch-up-records.js: one builder-side command over the two existing
 * writers. `node test/test-catch-up-records.js` */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const CatchUp = require('../scripts/catch-up-records.js');
const ROOT = path.join(__dirname, '..');

test('runs the digest writer, then the pin writer, both with --write', async () => {
  const calls = [];
  const code = await CatchUp.main({
    digests: (argv) => { calls.push(['digests', ...argv]); return 0; },
    pins: async (argv) => { calls.push(['pins', ...argv]); return 0; },
  }, () => {});
  assert.equal(code, 0);
  assert.deepEqual(calls, [['digests', '--write'], ['pins', '--write']]);
});

test('stops and returns the failing code when a writer fails', async () => {
  const calls = [];
  const lines = [];
  const code = await CatchUp.main({
    digests: () => { calls.push('digests'); return 1; },
    pins: () => { calls.push('pins'); return 0; },
  }, line => lines.push(line));
  assert.equal(code, 1);
  assert.deepEqual(calls, ['digests'], 'pins are not written after a failed digest write');
  assert.match(lines.join('\n'), /Savings guard pins not run/);
  const second = await CatchUp.main({ digests: () => 0, pins: () => 2 }, () => {});
  assert.equal(second, 2);
});

test('it is a local convenience: no workflow or package script runs it', () => {
  const dir = path.join(ROOT, '.github/workflows');
  for (const file of fs.readdirSync(dir)) {
    assert.ok(!fs.readFileSync(path.join(dir, file), 'utf8').includes('catch-up-records'), `${file} must not run the catch-up`);
  }
  assert.ok(!fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8').includes('catch-up-records'));
});

test('the stale-record failures name the one fix command', () => {
  const sh = fs.readFileSync(path.join(ROOT, 'scripts/ci-savings-guard.sh'), 'utf8');
  assert.match(sh, /Fix: node scripts\/catch-up-records\.js/);
  assert.match(fs.readFileSync(path.join(ROOT, 'scripts/demo-asset-digests.js'), 'utf8'), /Fix: node scripts\/catch-up-records\.js/);
  assert.match(fs.readFileSync(path.join(ROOT, 'scripts/demo-digest-preflight.js'), 'utf8'), /catch-up-records\.js/);
});
