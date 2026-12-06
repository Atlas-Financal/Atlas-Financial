'use strict';
/* The deploy-time minify (scripts/minify-public.js, render.yaml buildCommand) must not change what the page publishes.
 * Proof, on invented inputs only (no household data):
 *
 *   1. EQUIVALENCE: the figures page capture runs the page's own scripts. For every invented figures input it is run once on
 *      the readable source root and once on the minified copy; the two captures (every observed Forecast read, route, context,
 *      result and the Stack page's rendered blocks) serialise to the same bytes, and the capture really ran (non-vacuous).
 *   2. NON-VACUITY: a minified copy with one string literal changed in a figure-producing script does NOT capture the same.
 *   3. SIZE: scripts shrink by at least 40%; every output still compiles as a plain script.
 *   4. IDEMPOTENT: minifying the minified copy gives the same bytes.
 *   5. FAIL CLOSED: a syntactically broken input is refused, exits non-zero, and writes no output file (no partial file).
 *   6. SCOPE: only *.js changes; HTML, CSS, JSON and every other public file is byte-identical.
 *   7. the deploy line: render.yaml builds with the full install, minifies, then prunes to the runtime set; esbuild is an exactly
 *      pinned devDependency and nothing outside scripts/ and this test requires it.
 * `node test/test-minified-public-equivalence.js`
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const vm = require('node:vm');
const PageCapture = require('../scripts/figures-page-capture');
const Snapshot = require('../scripts/figures-snapshot');

const repo = path.join(__dirname, '..');
const script = path.join(repo, 'scripts', 'minify-public.js');
let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-minify-'));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* best effort */ } });
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
const ser = c => JSON.stringify(c, (k, v) => v instanceof Map ? [...v] : v instanceof Set ? [...v] : typeof v === 'function' ? 'fn:' + v.name : typeof v === 'bigint' ? String(v) : v);
const tree = dir => fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name).sort();

const srcPublic = path.join(repo, 'public');
const rootA = path.join(tmp, 'a');
const r1 = run('--out', path.join(rootA, 'public'));
console.log('1. minify into a copy');
ok(r1.status === 0, 'the minify run succeeds', r1.stderr);
const minPublic = path.join(rootA, 'public');
const scripts = tree(srcPublic).filter(n => n.endsWith('.js'));
ok(scripts.length >= 20, 'the page scripts are all there', String(scripts.length));
let before = 0, after = 0;
for (const n of scripts) {
  const s = fs.readFileSync(path.join(srcPublic, n), 'utf8'), m = fs.readFileSync(path.join(minPublic, n), 'utf8');
  before += Buffer.byteLength(s); after += Buffer.byteLength(m);
  assert.doesNotThrow(() => new vm.Script(m, { filename: n }), n + ' compiles');
}
ok(after <= before * 0.6, 'scripts shrink by at least 40%', before + ' -> ' + after);
ok(checks > 0 && scripts.every(n => fs.readFileSync(path.join(minPublic, n), 'utf8').length <= fs.readFileSync(path.join(srcPublic, n), 'utf8').length), 'no script grew');

console.log('2. only *.js changed');
const others = tree(srcPublic).filter(n => !n.endsWith('.js'));
ok(others.length > 0 && others.every(n => fs.readFileSync(path.join(srcPublic, n)).equals(fs.readFileSync(path.join(minPublic, n)))), 'every non-script file is byte-identical', String(others.length));
ok(JSON.stringify(tree(minPublic)) === JSON.stringify(tree(srcPublic)), 'no file added or removed');

console.log('3. the page captures the same figures from the source and from the minified copy');
const inputs = Snapshot.loadInventedInputs();
ok(inputs.length >= 10, 'invented figures inputs', String(inputs.length));
const mutRoot = path.join(tmp, 'mut');
fs.cpSync(rootA, mutRoot, { recursive: true });
const forecastMin = path.join(mutRoot, 'public', 'forecast.js');
let ft = fs.readFileSync(forecastMin, 'utf8');
const probe = /"(estimated)"/.exec(ft);
ok(!!probe, 'trust-tag literals exist to mutate');
fs.writeFileSync(forecastMin, ft.split('"estimated"').join('"calculated"'));
let anyRendered = false, mutDiffers = 0;
for (const i of inputs) {
  const a = PageCapture.capturePages(i.doc.data, i.doc.periods);
  const b = PageCapture.capturePages(i.doc.data, i.doc.periods, rootA);
  assert.equal(ser(a), ser(b), i.id + ': source and minified captures differ');
  if (a.stack && a.stack.status === 'rendered' && a.stackCalls.length > 0) anyRendered = true;
  const c = PageCapture.capturePages(i.doc.data, i.doc.periods, mutRoot);
  if (ser(a) !== ser(c)) mutDiffers++;
}
ok(true, 'every invented input captures byte-identically on the source and the minified root');
ok(anyRendered, 'the capture really ran the page (Stack page rendered, with Forecast reads)');
ok(mutDiffers > 0, 'a one-literal change in the minified copy is detected', mutDiffers + ' inputs differ');

console.log('4. idempotent');
const rootB = path.join(tmp, 'b');
fs.cpSync(minPublic, path.join(rootB, 'public'), { recursive: true });
const rb = spawnSync(process.execPath, ['-e', 'require(' + JSON.stringify(script) + ').minifyPublic({ src: ' + JSON.stringify(path.join(rootB, 'public')) + ' })'], { encoding: 'utf8' });
ok(rb.status === 0, 'a second run on minified scripts succeeds', rb.stderr);
ok(scripts.every(n => fs.readFileSync(path.join(rootB, 'public', n)).equals(fs.readFileSync(path.join(minPublic, n)))), 'a second run gives the same bytes');

console.log('5. fail closed');
const bad = path.join(tmp, 'bad');
fs.cpSync(srcPublic, bad, { recursive: true });
fs.writeFileSync(path.join(bad, 'zz-broken.js'), 'function (( {');
const badOut = path.join(tmp, 'bad-out');
const { minifyPublic } = require('../scripts/minify-public');
assert.throws(() => minifyPublic({ src: bad, out: badOut }), /./);
ok(!fs.existsSync(badOut), 'a broken input throws before anything is written');
const sizeBefore = tree(bad).map(n => fs.statSync(path.join(bad, n)).size).join(',');
assert.throws(() => minifyPublic({ src: bad }), /./);
ok(tree(bad).map(n => fs.statSync(path.join(bad, n)).size).join(',') === sizeBefore, 'an in-place run on a broken tree leaves every file untouched');
ok(!tree(bad).some(n => n.includes('minify-tmp')), 'no temp file is left behind');
const cli = spawnSync(process.execPath, ['-e', 'process.argv=[process.argv[0],' + JSON.stringify(script) + ',"--out",' + JSON.stringify(path.join(tmp, 'cli-out')) + ']; require("module")._load(' + JSON.stringify(script) + ', null, true)'], { encoding: 'utf8' });
ok(cli.status === 0, 'the CLI entry point runs', cli.stderr);

console.log('6. the deploy line and the dependency');
const render = fs.readFileSync(path.join(repo, 'render.yaml'), 'utf8');
ok(/buildCommand: npm ci --include=dev && node scripts\/minify-public\.js && npm prune --omit=dev\n/.test(render), 'render.yaml: full install, minify, then prune to the runtime set');
ok(!/ATLAS_DEMO/.test(render), 'the Render service is not the demo (the demo server pins the source digests of public/ and refuses minified bytes, by design)');
const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
ok(/^\d+\.\d+\.\d+$/.test((pkg.devDependencies || {}).esbuild || ''), 'esbuild is an exactly pinned devDependency', (pkg.devDependencies || {}).esbuild);
ok(!(pkg.dependencies || {}).esbuild, 'esbuild is not a runtime dependency');
const lock = JSON.parse(fs.readFileSync(path.join(repo, 'package-lock.json'), 'utf8'));
ok(lock.packages['node_modules/esbuild'] && lock.packages['node_modules/esbuild'].version === pkg.devDependencies.esbuild && lock.packages['node_modules/esbuild'].dev === true, 'the lockfile pins the same esbuild version, dev only');
const requirers = [];
for (const dir of ['', 'public', 'lib', 'src']) {
  const d = path.join(repo, dir);
  if (!fs.existsSync(d)) continue;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.isFile() && e.name.endsWith('.js') && /require\(['"]esbuild['"]\)/.test(fs.readFileSync(path.join(d, e.name), 'utf8'))) requirers.push(path.join(dir, e.name));
  }
}
ok(requirers.length === 0, 'no runtime or page file requires esbuild', requirers.join(','));
console.log('\n' + checks + ' checks passed');
