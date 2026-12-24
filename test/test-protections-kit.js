'use strict';
/* Protections kit: one registered test (TL ruling Dec 19 2026; PROTECT-Q verdict SAME).
 *
 * Runs the four protection checks that test/protections/run-protections.sh runs, against THIS repository
 * root as the tree, writing only to a fresh temp directory, and compares them with the stored baselines:
 *
 *   1. drill-emit-r3        every ACC1 / ACC2 / real-shape world on both paths -> one JSON line each
 *   2. invariants-r3        PASS/FAIL per protection invariant (prints a summary line, never sets an exit code)
 *   3. invariants-lines-r3  one INVLINE per applicable check, compared with baselines/invlines-base.txt
 *   4. history-core1        saved-history views, compared with baselines/history-base.txt
 *   5. KIT-SHA256SUMS       every kit file hashes to its listed sha256, and no unlisted file sits in the kit
 *
 * It FAILS (exit 1, with a readable message) when any step exits non-zero, when invariants-r3 reports any
 * FAIL or ERROR (or no summary line), when the INVLINE set differs from its baseline, when the HIST/INPUT
 * lines differ from theirs, or when a kit file no longer matches KIT-SHA256SUMS.txt (or an unlisted file appears). Plain node only: no bash, no --permission, no network (the kit's own offline.cjs
 * blocks non-loopback sockets and clears the environment of each child). Invented data only.
 *
 * A baseline is regenerated only with the TL's approval; see test/protections/README.md.
 *
 * Runtime: measured and printed on every run (per step and total). The allowed budget is 180 s (TL D17a); the test prints a WARN
 * line, but does not fail, if a run takes longer.
 *
 * Usage: node test/test-protections-kit.js
 *        node test/test-protections-kit.js --kit <dir>   (self-test only: run a scratch copy of the kit)
 */

const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
let KIT = path.join(__dirname, 'protections');
if (argv.length) {
  if (argv.length !== 2 || argv[0] !== '--kit' || !argv[1]) {
    console.error('usage: node test/test-protections-kit.js [--kit <protections dir>]');
    process.exit(2);
  }
  KIT = path.resolve(argv[1]);
}

const OFFLINE = path.join(KIT, 'ACC2-r1', 'offline.cjs'); // identical to REPRO2-r1/offline.cjs (kit sums)
const OFFLINE_HIST = path.join(KIT, 'REPRO2-r1', 'offline.cjs');
const DRILL = path.join(KIT, 'SEAM1-r1', 'scripts', 'drill-emit-r3.cjs');
const INVARIANTS = path.join(KIT, 'SEAM1-r1', 'scripts', 'invariants-r3.cjs');
const INVLINES = path.join(KIT, 'CORE1-r3', 'checks', 'invariants-lines-r3.cjs');
const HISTORY = path.join(KIT, 'CORE1-r1', 'checks', 'history-core1.cjs');
const INVLINES_BASE = path.join(KIT, 'baselines', 'invlines-base.txt');
const HISTORY_BASE = path.join(KIT, 'baselines', 'history-base.txt');

const BUDGET_SECONDS = 180;
const SUMS_FILE = path.join(KIT, 'KIT-SHA256SUMS.txt');
// Files that may sit in the kit without being listed in KIT-SHA256SUMS.txt (the sums file itself, its docs, git byte-preservation).
const UNLISTED_OK = new Set(['KIT-SHA256SUMS.txt', 'README.md', '.gitattributes']);
const failures = [];
const stepSeconds = [];
const fail = message => { failures.push(message); console.log(`FAIL  ${message}`); };
const lines = text => text.split(/\r?\n/);
const readLines = file => lines(fs.readFileSync(file, 'utf8'));

// Run one kit script with this node, stdout and stderr to the named file (as `> file 2>&1` does in run-protections.sh).
function runStep(label, args, outFile, { stderrFile } = {}) {
  const out = fs.openSync(outFile, 'w');
  const err = stderrFile ? fs.openSync(stderrFile, 'w') : out;
  let result;
  const t0 = Date.now();
  try {
    result = spawnSync(process.execPath, args, { cwd: path.dirname(outFile), stdio: ['ignore', out, err], windowsHide: true });
  } finally {
    fs.closeSync(out);
    if (stderrFile) fs.closeSync(err);
  }
  stepSeconds.push(`${label} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (result.error) fail(`${label}: could not run (${result.error.message})`);
  else if (result.status !== 0) fail(`${label}: exited ${result.status === null ? 'by signal ' + result.signal : result.status}, expected 0`);
  return result.error ? null : result.status;
}

// Differences between two line lists, readable: lines only in the baseline (<) and only in this run (>).
function describeDiff(label, baseline, actual, { ordered }) {
  const count = list => list.reduce((m, l) => m.set(l, (m.get(l) || 0) + 1), new Map());
  const b = count(baseline), a = count(actual);
  const onlyBase = [], onlyActual = [];
  for (const [l, n] of b) for (let i = a.get(l) || 0; i < n; i++) onlyBase.push(l);
  for (const [l, n] of a) for (let i = b.get(l) || 0; i < n; i++) onlyActual.push(l);
  let same = !onlyBase.length && !onlyActual.length;
  if (same && ordered) same = baseline.length === actual.length && baseline.every((l, i) => l === actual[i]);
  if (same) return true;
  const show = list => list.slice(0, 5).map(l => '    ' + (l.length > 240 ? l.slice(0, 240) + '...' : l));
  const detail = [`${label}: ${onlyBase.length} baseline line(s) missing, ${onlyActual.length} new line(s)`
    + (!onlyBase.length && !onlyActual.length ? ' (same lines, different order)' : '')];
  if (onlyBase.length) detail.push('  only in baseline (<):', ...show(onlyBase), onlyBase.length > 5 ? `    ... ${onlyBase.length - 5} more` : null);
  if (onlyActual.length) detail.push('  only in this run (>):', ...show(onlyActual), onlyActual.length > 5 ? `    ... ${onlyActual.length - 5} more` : null);
  fail(detail.filter(Boolean).join('\n'));
  return false;
}

// 5. KIT-SHA256SUMS: hash every listed kit file (bytes, as sha256sum -b does) and flag any unlisted file.
function verifyKitSums() {
  const t0 = Date.now();
  if (!fs.existsSync(SUMS_FILE)) { fail(`kit sums: ${SUMS_FILE} is missing`); return 0; }
  const listed = new Map();
  const malformed = [];
  for (const line of lines(fs.readFileSync(SUMS_FILE, 'utf8'))) {
    if (!line.trim()) continue;
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (!m) { malformed.push(line); continue; }
    const rel = m[2].replace(/^\.\//, '');
    if (rel.split(/[\\/]/).includes('..') || path.isAbsolute(rel) || /^[A-Za-z]:|^[\\/]|\0/.test(rel)) { malformed.push(line); continue; } // no `..`, absolute or drive path, with either slash
    listed.set(rel, m[1]);
  }
  const problems = malformed.map(l => `unreadable sums line: ${l.slice(0, 120)}`);
  if (!listed.size) problems.push('KIT-SHA256SUMS.txt lists no files');
  for (const [rel, expected] of listed) {
    const file = path.join(KIT, ...rel.split('/'));
    if (!fs.existsSync(file)) { problems.push(`missing: ${rel}`); continue; }
    const actual = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    if (actual !== expected) problems.push(`modified: ${rel} (listed ${expected.slice(0, 12)}..., now ${actual.slice(0, 12)}...)`);
  }
  const present = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r); else present.push(r);
    }
  };
  walk(KIT, '');
  for (const rel of present) if (!listed.has(rel) && !UNLISTED_OK.has(rel)) problems.push(`unlisted file in the kit: ${rel}`);
  stepSeconds.push(`kit-sums ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (problems.length) {
    fail(`KIT-SHA256SUMS: ${problems.length} problem(s) (kit files changed without the TL's approval, see test/protections/README.md):\n`
      + problems.slice(0, 10).map(p => '    ' + p).join('\n') + (problems.length > 10 ? `\n    ... ${problems.length - 10} more` : ''));
  }
  return listed.size - problems.filter(p => p.startsWith('missing:') || p.startsWith('modified:')).length;
}

const started = Date.now();
for (const f of [OFFLINE, OFFLINE_HIST, DRILL, INVARIANTS, INVLINES, HISTORY, INVLINES_BASE, HISTORY_BASE]) {
  if (!fs.existsSync(f)) { console.error(`protections kit file missing: ${f}`); process.exit(1); }
}
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-protections-'));
const counts = {};

try {
  // 1. drill-emit-r3 -> drill.jsonl (stderr kept apart, as run-protections.sh does; must stay empty of failures via the exit code)
  const drillOut = path.join(OUT, 'drill.jsonl');
  const drillStatus = runStep('drill-emit-r3', ['--require', OFFLINE, DRILL, ROOT], drillOut, { stderrFile: path.join(OUT, 'drill.err') });
  const drillRows = fs.readFileSync(drillOut, 'utf8').split('\n').filter(Boolean);
  counts.worldPaths = drillRows.length;
  const drillErrors = drillRows.filter(l => { try { return JSON.parse(l).error !== undefined; } catch { return true; } });
  if (drillStatus === 0 && !drillRows.length) fail('drill-emit-r3: produced no world-paths');
  if (drillErrors.length) fail(`drill-emit-r3: ${drillErrors.length} world-path line(s) carry an error or are not JSON, first: ${drillErrors[0].slice(0, 240)}`);

  if (drillStatus === 0 && drillRows.length) {
    // 2. invariants-r3 never sets a failing exit code: parse its summary line and every FAIL / ERROR line.
    const invOut = path.join(OUT, 'invariants.txt');
    runStep('invariants-r3', [INVARIANTS, drillOut, 'wip'], invOut);
    const invLines = readLines(invOut).filter(Boolean);
    const summary = invLines.filter(l => l.startsWith('INV-SUMMARY |'));
    const m = summary.length === 1 && /^INV-SUMMARY \| wip \| world-paths=(\d+) \| checks PASS=(\d+) \| FAIL=(\d+)/.exec(summary[0]);
    if (!m) fail(`invariants-r3: expected exactly one INV-SUMMARY line, found ${summary.length}`);
    else {
      counts.invWorldPaths = Number(m[1]); counts.invPass = Number(m[2]); counts.invFail = Number(m[3]);
      if (counts.invFail !== 0) fail(`invariants-r3: ${counts.invFail} invariant FAIL(S) (${summary[0]})`);
      if (counts.invWorldPaths !== counts.worldPaths) fail(`invariants-r3 saw ${counts.invWorldPaths} world-paths, drill emitted ${counts.worldPaths}`);
      if (counts.invPass < 1) fail('invariants-r3: no checks passed');
    }
    const bad = invLines.filter(l => /^INV \|/.test(l));
    if (bad.length) fail(`invariants-r3: ${bad.length} FAIL/ERROR line(s), first: ${bad[0].slice(0, 300)}`);

    // 3. invariants-lines-r3 -> INVLINE set compared with the baseline (set of sorted lines, as the shell diff does).
    const linesOut = path.join(OUT, 'invlines.txt');
    runStep('invariants-lines-r3', [INVLINES, drillOut, 'wip'], linesOut);
    const inv = l => l.startsWith('INVLINE');
    const baseInv = readLines(INVLINES_BASE).filter(inv), actInv = readLines(linesOut).filter(inv);
    counts.invlines = actInv.length; counts.invlinesPass = actInv.filter(l => /\| PASS$/.test(l)).length;
    counts.invlinesBaseline = baseInv.length;
    if (!baseInv.length) fail('invlines baseline has no INVLINE lines (empty baseline would pass anything)');
    if (!actInv.length) fail('invariants-lines-r3: produced no INVLINE lines');
    if (counts.invlines !== counts.invlinesPass) fail(`invariants-lines-r3: ${counts.invlines - counts.invlinesPass} INVLINE line(s) are not PASS`);
    if (baseInv.length && actInv.length) describeDiff('INVLINE diff vs baselines/invlines-base.txt', baseInv, actInv, { ordered: false });
  }

  // 4. history-core1 -> HIST and INPUT lines compared with the baseline, in order.
  const histOut = path.join(OUT, 'history.txt');
  runStep('history-core1', ['--require', OFFLINE_HIST, HISTORY, ROOT], histOut);
  const hist = l => /^(HIST|INPUT) /.test(l);
  const baseHist = readLines(HISTORY_BASE).filter(hist), actHist = readLines(histOut).filter(hist);
  counts.history = actHist.length; counts.historyBaseline = baseHist.length;
  if (!baseHist.length) fail('history baseline has no HIST/INPUT lines (empty baseline would pass anything)');
  if (!actHist.length) fail('history-core1: produced no HIST/INPUT lines');
  if (baseHist.length && actHist.length) describeDiff('history diff vs baselines/history-base.txt', baseHist, actHist, { ordered: true });
  counts.kitFiles = verifyKitSums();
} finally {
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`protections kit: world-paths=${counts.worldPaths ?? '?'} invariants PASS=${counts.invPass ?? '?'} FAIL=${counts.invFail ?? '?'}`
    + ` INVLINE lines=${counts.invlines ?? '?'} (baseline ${counts.invlinesBaseline ?? '?'}) history lines=${counts.history ?? '?'} (baseline ${counts.historyBaseline ?? '?'}) kit files verified=${counts.kitFiles ?? '?'}`
    + ` in ${seconds}s (${stepSeconds.join(', ')})`);
  if (Number(seconds) > BUDGET_SECONDS) console.log(`WARN  runtime ${seconds}s is over the ${BUDGET_SECONDS}s budget (TL D17a); report it`);
  if (failures.length) {
    console.log(`\nPROTECTIONS KIT FAILED: ${failures.length} problem(s). Run outputs kept in ${OUT}`);
    process.exitCode = 1;
  } else {
    fs.rmSync(OUT, { recursive: true, force: true });
    console.log('PROTECTIONS KIT PASSED');
  }
}
