'use strict';
/* One-off: bring a branch that still holds one-hash records onto a main that
 * stores them line by line (#2773). From the branch, in its checkout:
 *
 *   git fetch origin main && git show origin/main:scripts/merge-main-once.js | node -
 *
 * It merges main, takes main's generated records, writes this branch's own with
 * the merged tools, checks both record sets and commits the merge. It never
 * pushes, and it never resolves source: if source files conflict it names them
 * and stops, and the same command goes on once they are resolved and added.
 * manifest.json is edited by hand, so it counts as source here.
 * Remove this file when no open pull request still holds one-hash records.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const RECORDS = ['scripts/demo-asset-digests', 'test/fixtures/savings-consumer-manifest/guard'];
const stop = message => { console.error('Stopped: ' + message); process.exit(1); };
const run = (command, args, options = {}) => spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 28, ...options });
const git = (...args) => {
  const result = run('git', args);
  if (result.status !== 0) stop(`git ${args[0]} failed: ${(result.stderr || result.stdout || '').trim().slice(0, 600)}`);
  return result.stdout.trim();
};
const has = ref => run('git', ['rev-parse', '-q', '--verify', ref]).status === 0;
const node = (script, ...args) => run(process.execPath, [script, ...args], { stdio: ['ignore', 'inherit', 'inherit'] }).status;

process.chdir(git('rev-parse', '--show-toplevel'));
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
if (branch === 'main' || branch === 'HEAD') stop('check out the branch of the pull request first.');

if (!has('MERGE_HEAD')) {
  if (git('status', '--porcelain', '--untracked-files=no')) stop('commit or set aside your changes first.');
  git('fetch', '-q', 'origin', 'main');
  if (!has('origin/main:scripts/demo-asset-digests/public/forecast.js.sha256')) stop('main does not store its records line by line yet.');
  const merge = run('git', ['merge', '--no-commit', '--no-ff', 'origin/main']);
  if (!has('MERGE_HEAD')) {
    if (merge.status !== 0) stop('git merge failed: ' + (merge.stderr || merge.stdout).trim().slice(0, 600));
    console.log('This branch already holds main. Nothing to do.');
    process.exit(0);
  }
}

const isRecord = file => RECORDS.some(folder => file.startsWith(folder + '/'));
const open = git('diff', '--name-only', '--diff-filter=U').split('\n').filter(file => file && !isRecord(file));
if (open.length) stop(`resolve these files, \`git add\` them, then run the same command again:\n  ${open.join('\n  ')}`);

// Main's records, and only those: what this branch adds is written from the merged source.
git('rm', '-rqf', '--ignore-unmatch', '--', ...RECORDS);
for (const folder of RECORDS) fs.rmSync(path.join(process.cwd(), folder), { recursive: true, force: true });
git('checkout', 'MERGE_HEAD', '--', ...RECORDS);
if (node('scripts/catch-up-records.js') !== 0) stop('the records could not be written. Nothing is committed.');
git('add', '-A', '--', ...RECORDS);
if (node('scripts/demo-asset-digests.js', '--check') !== 0 || node('scripts/savings-guard-pins.js', '--check') !== 0) {
  stop('the records do not match the merged source. Nothing is committed.');
}
git('commit', '-q', '-m', 'Merge main and write the generated records line by line');
console.log(`\nCommitted ${git('rev-parse', 'HEAD')} on ${branch}. Not pushed. Next: paste the diff above into the merge card, run the tests this branch touches, push.`);
