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
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUBLIC = path.join(__dirname, '..', 'public');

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

// Returns { files, before, after }. Throws (writing nothing) on any refusal.
function minifyPublic({ src = PUBLIC, out = null } = {}) {
  const esbuild = require('esbuild');
  const names = listScripts(src);
  if (!names.length) throw new Error('no *.js files in ' + src);
  // Phase 1: minify and verify everything in memory. Nothing is written yet.
  const results = new Map();
  let before = 0, after = 0;
  for (const name of names) {
    const text = fs.readFileSync(path.join(src, name), 'utf8');
    const min = minifyText(esbuild, text, name);
    results.set(name, min);
    before += Buffer.byteLength(text);
    after += Buffer.byteLength(min);
  }
  // Phase 2: write.
  if (out) {
    fs.mkdirSync(out, { recursive: true });
    fs.cpSync(src, out, { recursive: true, force: true });
  }
  const dest = out || src;
  for (const [name, min] of results) writeAtomic(path.join(dest, name), min);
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
}

module.exports = { minifyPublic, minifyText };
