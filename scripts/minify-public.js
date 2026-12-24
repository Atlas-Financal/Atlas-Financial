'use strict';
/* Deploy-time minify of the page scripts (SPEED, LEAD 15 ruling on #2141 7454596932).
 *
 *   node scripts/minify-public.js [--out DIR]
 *
 * Removes comments and whitespace from public/*.js and nothing else: no
 * identifier renaming, no syntax rewriting, no source maps, no legal-comment
 * banners. By default it rewrites public/*.js in place, which is only ever
 * done on Render's throwaway build checkout (render.yaml buildCommand); with
 * --out DIR it leaves public/ alone and writes the minified copy of the whole
 * public/ tree (non-script files copied byte for byte) into DIR.
 *
 * Fail closed: any syntax error, any output that does not compile as a plain
 * script, or any output that is larger than its input stops the run with a
 * non-zero exit BEFORE anything is written, so a failed minify fails the Render
 * build and the previous release stays live. Each file is written to a temp name
 * and renamed, so a crash never leaves a half-written script. Running it twice
 * gives the same bytes. esbuild is a devDependency used only here; the running
 * server never imports it.
 *
 * An in-place run in a checkout also leaves atlas-public-build.json in the git
 * directory: the commit, and per script the git blob id of the bytes it read
 * and the SHA-256 of the bytes it wrote. The period-history engine check
 * (scripts/private-period-history.js) reads it on the host to tell this rewrite
 * from any other change. There it is never committed or served, and writing it
 * takes the same access as moving HEAD. If git or the write fails, the scripts are
 * still minified, each with one more line end so that the list of an earlier build
 * cannot match them, and saved history refuses that build.
 *
 * Last, that run packs the static page files, as they then stand, at the best Brotli
 * level into atlas-public-packed in the same directory, so that the server need not
 * do it after every start (scripts/response-compression.js, which checks each one
 * against the bytes it serves). A build that cannot leave them says so and goes on.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const { writePacked } = require('./response-compression.js');

const PUBLIC = path.join(__dirname, '..', 'public');
const BUILD_LIST = 'atlas-public-build.json';
const REASON = { EACCES: 'no permission', EPERM: 'no permission', EROFS: 'no permission', ENOSPC: 'no space left' };
const reason = err => REASON[err.code] || err.code || err.message;
const hash = (kind, ...parts) => parts.reduce((h, part) => h.update(part), crypto.createHash(kind)).digest('hex');

function minifyText(esbuild, text, name) {
  const out = esbuild.transformSync(text, {
    loader: 'js',
    minifyWhitespace: true,
    minifyIdentifiers: false,
    minifySyntax: false,
    legalComments: 'none',
    charset: 'utf8',
    sourcemap: false,
    sourcefile: name,
  }).code;
  // Must still be a plain script the page can load (not a module, not broken).
  new vm.Script(out, { filename: name });
  if (Buffer.byteLength(out) > Buffer.byteLength(text)) {
    throw new Error(name + ': minified output is larger than the source (' + Buffer.byteLength(out) + ' > ' + Buffer.byteLength(text) + ')');
  }
  return out;
}

function listScripts(dir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith('.js'))
    .map(e => e.name).sort();
}

function writeAtomic(file, data) {
  const tmp = file + '.minify-tmp-' + process.pid;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_) { /* nothing to clean */ }
    throw err;
  }
}

// False when a checkout is left without the list of this build.
function writeBuildList(root, files) {
  if (!fs.existsSync(path.join(root, '.git'))) return true;
  let missing = 'no git';
  try {
    const [commit, gitDir] = execFileSync('git', ['rev-parse', 'HEAD^{commit}', '--absolute-git-dir'],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\r?\n/);
    missing = null;
    writeAtomic(path.join(gitDir, BUILD_LIST), JSON.stringify({ commit, files }));
    return true;
  } catch (err) {
    console.error('minify-public: no build list could be written (' + (missing || reason(err))
      + '), so saved history will refuse this build');
    return false;
  }
}

// Returns { files, before, after }. Throws (writing nothing) on any refusal.
function minifyPublic({ src = PUBLIC, out = null } = {}) {
  const esbuild = require('esbuild');
  const names = listScripts(src);
  if (!names.length) throw new Error('no *.js files in ' + src);
  // Phase 1: minify and verify everything in memory. Nothing is written yet.
  const results = new Map(), list = [];
  let before = 0, after = 0;
  for (const name of names) {
    const source = fs.readFileSync(path.join(src, name));
    const text = source.toString('utf8');
    const min = minifyText(esbuild, text, name);
    results.set(name, min);
    list.push({ path: 'public/' + name, source: hash('sha1', 'blob ' + source.length + '\0', source), output: hash('sha256', min) });
    before += Buffer.byteLength(text);
    after += Buffer.byteLength(min);
  }
  // Phase 2: write.
  if (out) {
    fs.mkdirSync(out, { recursive: true });
    fs.cpSync(src, out, { recursive: true, force: true });
  }
  const end = out || writeBuildList(path.join(src, '..'), list) ? '' : '\n';
  const dest = out || src;
  for (const [name, min] of results) writeAtomic(path.join(dest, name), min + end);
  return { files: names.length, before, after };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  let out = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' && args[i + 1]) out = path.resolve(args[++i]);
    else { console.error('usage: node scripts/minify-public.js [--out DIR]'); process.exit(2); }
  }
  try {
    const r = minifyPublic({ out });
    console.log('minify-public: ' + r.files + ' scripts, ' + r.before + ' -> ' + r.after + ' bytes (' +
      (100 - Math.round(100 * r.after / r.before)) + '% smaller)' + (out ? ' into ' + out : ' in place'));
  } catch (err) {
    console.error('minify-public: REFUSED: ' + (err && err.message || err));
    process.exit(1);
  }
  if (!out) writePacked(PUBLIC, writeAtomic).then(left => console.log('minify-public: ' + left + ' page files packed'),
    err => console.error('minify-public: the packed page files could not be left (' + reason(err) + '), so the server packs them after every start'));
}

module.exports = { minifyPublic, minifyText };
