'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const checker = ['demo-asset-digests', 'demo-server', 'package-demo', 'js-scan', 'privacy-guard']
  .map(name => 'scripts/' + name + '.js');

function git(...args) {
  return execFileSync('git', args, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 });
}

function list(tree, paths) {
  return git('ls-tree', '-rz', '--full-tree', tree, '--', ...paths).toString().split('\0').filter(Boolean);
}

// Materialize only regular Git blobs. No candidate hooks, filters, symlinks,
// package manifests or dependencies are installed or used to resolve the checker.
function copyBlobs(root, entries) {
  for (const entry of entries) {
    const match = /^100(?:644|755) blob ([0-9a-f]{40})\t([a-zA-Z0-9_./-]+)$/.exec(entry);
    if (!match || match[2].split('/').some(part => !part || part.endsWith('.') ||
        /^(?:\.git|con|prn|aux|nul|(?:com|lpt)[1-9])(?:\.|$)/i.test(part))) {
      throw new Error('Unsupported Git entry');
    }
    const file = path.join(root, match[2]);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, git('cat-file', 'blob', match[1]), { flag: 'wx' });
  }
}

function strictCheck(tree, trustedVersions) {
  const version = list(tree, checker);
  if (version.length !== checker.length || !trustedVersions.some(trusted =>
    trusted.length === version.length && trusted.every((entry, i) => entry === version[i]))) {
    throw new Error('Candidate verifier differs from trusted history');
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-digest-preflight-'));
  try {
    copyBlobs(root, version);
    const { ASSET_FILES, DIGESTS_REL } = require(path.join(root, 'scripts/demo-server.js'));
    const digests = require(path.join(root, 'scripts/demo-asset-digests.js'));
    copyBlobs(root, list(tree, [...ASSET_FILES, DIGESTS_REL]));
    const code = digests.main(['--check'], { root }, () => {});
    if (code !== 0 && code !== 1) throw new Error('Strict checker unavailable');
    return code === 0;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function preflight(main, head) {
  for (const sha of [main, head]) {
    if (!/^[0-9a-f]{40}$/.test(sha) || git('cat-file', '-t', sha).toString().trim() !== 'commit') {
      throw new Error('Expected an exact commit');
    }
  }
  const merge = spawnSync('git', ['merge-tree', '--write-tree', '--no-messages', main, head], { encoding: 'utf8' });
  if (merge.status === 1) return '::warning::Git merge conflict. Resolve it before checking combined approvals.';
  if (merge.status !== 0) throw new Error('Combined tree unavailable');
  const combined = merge.stdout.trim();
  const base = git('merge-base', main, head).toString().trim();
  const incumbent = list(main, checker);
  // Old heads can legitimately use an older inventory from main history.
  if (!strictCheck(head, [incumbent, list(base, checker)])) {
    return '::warning::The PR head already fails the strict demo digest check. Run node scripts/catch-up-records.js and review the diff.';
  }
  if (!strictCheck(combined, [incumbent])) {
    return `::warning::Head passes. Combined tree ${combined} has stale or missing approvals. Review and regenerate on the combined source: node scripts/catch-up-records.js, then review the diff.`;
  }
  return `::notice::Head and combined tree ${combined} pass the strict demo digest check.`;
}

try {
  const [main, head] = process.argv.slice(2);
  console.log(preflight(main, head), `(main ${main}, head ${head})`);
} catch {
  // Keep candidate filenames, source, and verifier exception details out of Actions logs.
  console.log('::warning::Preflight inconclusive. Check the verifier version, strict input checks and Git objects.');
  process.exitCode = 2;
}
