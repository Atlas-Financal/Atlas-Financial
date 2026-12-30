#!/usr/bin/env node
'use strict';
/* Savings consumer source guard: per-entry diff and re-pin helper.
 *
 *   node scripts/savings-guard-pins.js [--check]   print the per-entry diff against the
 *                                                  committed manifest; exit 1 on any difference
 *   node scripts/savings-guard-pins.js --write     update test/fixtures/savings-consumer-manifest/
 *                                                  in place for the differing entries, print the diff
 *
 * The manifest is stored one file per entry, one hash per source line (layout and
 * loader in test/lib/savings-consumer-contract.js), so --write touches only the
 * entries that differ, and two changes git can merge in the source merge in the
 * records too, without a re-pin.
 *
 * The guard is computed by the contract's own computeGuard (test/lib/savings-consumer-contract.js);
 * this file holds no second implementation. CI and test-savings-consumer-contract.js keep comparing
 * the COMMITTED manifest with the source; nothing in CI calls --write. Running --write does not
 * discharge the review obligation: paste the printed diff into the merge card for the single review.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const Contract = require('../test/lib/savings-consumer-contract.js');
const MANIFEST_REL = Contract.MANIFEST_DIR;

// A stored line list as one comparable value: its length and the digest of its hashes in order.
const listed = lines => lines.length + ' lines, digest ' + Contract.sha(lines.join('\n'));

// Every comparable entry of a guard: key -> { value, covers }. A value is a hash or a short
// structural string; covers says what the entry protects.
function entries(guard) {
  const out = new Map();
  const put = (key, value, covers) => out.set(key, { value: typeof value === 'string' ? value : JSON.stringify(value), covers });
  for (const [file, m] of Object.entries(guard.modules || {})) {
    put(file + ' [mode]', m.mode, 'how ' + file + ' is protected (function pins or whole module)');
    if (m.mode === 'module') put(file + ' [module]', listed(m.source), 'the whole module source (' + m.reason + ')');
    else put(file + ' [residual]', listed(m.residual),
      'module-scope code outside the pinned functions (data and glue), one stored hash per line');
    put(file + ' [deferred]', m.deferred || [], 'callbacks registered but never invoked by the capture');
    for (const p of m.pins || []) put(p.id, listed(p.lines), 'function or data binding ' + p.id.split('#')[1] + ' in ' + file);
  }
  // The contract compares the selector region as an ordered list, so a reorder is a difference.
  put('selector region [order]', (guard.selectorRegion || []).map(p => p.id), 'order of the selector region functions by public file and source position');
  for (const p of guard.selectorRegion || []) put('selector region: ' + p.id, p.sha256, 'selector region function ' + p.id.split('#')[1]);
  for (const [page, v] of Object.entries(guard.pages || {})) {
    put('page ' + page + ' [scripts]', v.scripts, 'script list the ' + page + ' page loads');
    put('page ' + page + ' [html]', v.html, 'the ' + page + ' page HTML');
  }
  for (const [f, h] of Object.entries(guard.machinery || {})) put('machinery: ' + f, listed(h),
    'review machinery file ' + f + ', one stored hash per line');
  return out;
}

function diff(oldGuard, newGuard) {
  const a = entries(oldGuard), b = entries(newGuard), rows = [];
  for (const key of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const x = a.get(key), y = b.get(key);
    if (x && y && x.value === y.value) continue;
    rows.push({ key, old: x ? x.value : null, new: y ? y.value : null, covers: (y || x).covers,
      change: !x ? 'added' : !y ? 'removed' : 'changed' });
  }
  return rows;
}

// Public diagnostics are identifiers and digests only. Never echo structural
// values, reasons, parser messages or source text, even from a broken manifest.
function publicKey(key) {
  if (typeof key !== 'string' || key.length > 240 || /[^\x20-\x7e]/.test(key)) throw new Error('invalid diagnostic identifier');
  const file = 'public/[A-Za-z0-9_-]+\\.js';
  const pin = file + '#[A-Za-z_$][A-Za-z0-9_$]*#[1-9][0-9]*';
  if (new RegExp('^' + pin + '$').test(key)) return key;
  const module = new RegExp('^(' + file + ') \\[(mode|module|residual|deferred)\\]$').exec(key);
  if (module) return module[1] + '#' + module[2];
  if (key === 'selector region [order]') return 'public/forecast.js#selector-order';
  if (new RegExp('^selector region: ' + pin + '$').test(key)) return key.slice(17) + '#selector';
  const page = /^page (budget) \[(scripts|html)\]$/.exec(key);
  if (page) return 'public/index.html#' + page[2];
  if (key.startsWith('machinery: ') && Contract.MACHINERY.includes(key.slice(11))) return key.slice(11) + '#machinery';
  throw new Error('invalid diagnostic identifier');
}
const short = v => v === null ? '-' : (/^[0-9a-f]{64}$/.test(v) ? v : Contract.sha(v)).slice(0, 12);
function format(rows) {
  return rows.map(r => {
    if (!['added', 'removed', 'changed'].includes(r.change)) throw new Error('invalid diagnostic change');
    return `${r.change.toUpperCase()}  ${publicKey(r.key)}  ${short(r.old)} -> ${short(r.new)}`;
  }).join('\n');
}

// deps: { root, computeGuard, inputs() } — injectable so the tests can run on a tiny invented tree.
async function main(argv, deps = {}, log = console.log) {
  const write = argv.includes('--write');
  if (argv.length > 1 || (argv.length && !['--check', '--write'].includes(argv[0]))) {
    log('Savings guard pins: invalid arguments.'); return 2;
  }
  const root = deps.root || ROOT;
  const manifestDir = path.join(root, MANIFEST_REL);
  const manifest = Contract.loadManifest(manifestDir);
  let compute = deps.computeGuard, inputs = deps.inputs;
  if (!compute) {
    compute = require('../test/lib/savings-consumer-contract.js').computeGuard;
    const Snapshot = require('./figures-snapshot.js');
    inputs = () => [Snapshot.loadCanonicalInputs(), ...Snapshot.loadInventedInputs().map(i => ({ data: i.doc.data, periods: i.doc.periods }))];
  }
  const guard = await compute(root, inputs());
  const rows = diff(manifest.guard, guard);
  if (!rows.length) { log('Savings guard pins: no differences from the committed manifest.'); return 0; }
  log(`Savings guard pins: differences.\n${format(rows)}`);
  if (!write) {
    log('Savings guard pins: check complete.');
    return 1;
  }
  const touched = writeManifest(manifestDir, { ...manifest, guard });
  log(`\nWrote ${touched.length} file${touched.length === 1 ? '' : 's'} under ${MANIFEST_REL}/. Paste the diff above into the merge card; the single review covers it.`);
  return 0;
}

// Write the per-entry files: only files whose bytes change are written, and a
// guard file the new guard no longer has is removed (with its emptied folders).
function writeManifest(dir, manifest) {
  const files = Contract.manifestFiles(manifest), touched = [];
  const existing = [];
  const walk = rel => {
    const abs = path.join(dir, rel);
    if (!fs.existsSync(abs)) return;
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(r); else existing.push(r);
    }
  };
  walk('');
  for (const r of existing) {
    if (files.has(r) || !r.startsWith('guard/')) continue;
    fs.rmSync(path.join(dir, r));
    touched.push(r);
    for (let d = path.dirname(path.join(dir, r)); d.startsWith(path.join(dir, 'guard')) && !fs.readdirSync(d).length; d = path.dirname(d)) fs.rmdirSync(d);
  }
  for (const [r, text] of files) {
    const abs = path.join(dir, r);
    if (fs.existsSync(abs) && fs.readFileSync(abs, 'utf8') === text) continue;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
    touched.push(r);
  }
  return touched.sort();
}

module.exports = { main, diff, entries, format, publicKey, writeManifest, MANIFEST_REL };

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, () => {
    console.error('Savings guard pins: check failed; diagnostic details withheld.'); process.exitCode = 2;
  });
}
