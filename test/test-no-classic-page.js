'use strict';
/* The old ("classic") Budget page is gone and must not come back (C1 S7).
 * `node test/test-no-classic-page.js`
 *
 * Dale's decision (2026-11-21): the Budget page is the Stack page only. The old page's script (public/plan.js), its
 * helper scripts and stylesheets, its ?view=classic route and its markup were deleted. This guard fails if any of them
 * returns: a deleted file reappears in public/, index.html loads one by name, a page or server or script file names the
 * ?view=classic route again, or index.html carries the old page's markup. The Stack page's own saved-close drawing
 * (public/stack-saved-close.js) is allowed: it is Stack code, moved out of plan.js and tracked for replacement.
 *
 * The check is a function over a root directory (test/lib/no-classic-page.js), so this file also runs it on throwaway
 * copies with a planted plan.js, a planted helper, a planted route and planted markup, and requires each to fail.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { findClassicRemnants, DELETED_PUBLIC_FILES } = require('./lib/no-classic-page');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };
const ROOT = path.join(__dirname, '..');

console.log('1. the repository has no old-page remnant');
const real = findClassicRemnants(ROOT);
ok(real.length === 0, 'no deleted file, route, markup or load of one', real.join(' | '));
ok(!fs.existsSync(path.join(ROOT, 'public', 'plan.js')), 'public/plan.js does not exist');
ok(fs.existsSync(path.join(ROOT, 'public', 'stack-saved-close.js')), 'the Stack saved-close drawing is present and allowed');
ok(DELETED_PUBLIC_FILES.length >= 18 && DELETED_PUBLIC_FILES.includes('plan.js'), 'the guard names every deleted public file', String(DELETED_PUBLIC_FILES.length));

// A throwaway root holding the real index.html and server.js, so a planted change is the only difference.
function plant(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'no-classic-'));
  try {
    fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'public', 'index.html'), path.join(dir, 'public', 'index.html'));
    fs.copyFileSync(path.join(ROOT, 'public', 'stack-saved-close.js'), path.join(dir, 'public', 'stack-saved-close.js'));
    fs.copyFileSync(path.join(ROOT, 'server.js'), path.join(dir, 'server.js'));
    mutate(dir);
    return findClassicRemnants(dir);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

console.log('2. a planted remnant is caught');
ok(plant(() => {}).length === 0, 'a clean throwaway copy is green (the planting harness itself is sound)');
ok(plant(dir => fs.writeFileSync(path.join(dir, 'public', 'plan.js'), '// planted\n')).some(m => /plan\.js/.test(m)),
  'a planted public/plan.js is caught');
for (const name of DELETED_PUBLIC_FILES) {
  ok(plant(dir => fs.writeFileSync(path.join(dir, 'public', name), '/* planted */\n')).some(m => m.includes(name)),
    'a planted public/' + name + ' is caught');
}
ok(plant(dir => fs.appendFileSync(path.join(dir, 'public', 'index.html'), '<script src="/plan.js"></script>\n')).length > 0,
  'index.html loading /plan.js is caught');
ok(plant(dir => fs.appendFileSync(path.join(dir, 'server.js'), "\n// app.get('/?view=classic')\n")).some(m => /view=classic/.test(m)),
  'a ?view=classic route named in server.js is caught');
ok(plant(dir => fs.writeFileSync(path.join(dir, 'scripts', 'x.js'), "const u = '/?view=classic';\n")).some(m => /view=classic/.test(m)),
  'a ?view=classic address in a script is caught');
ok(plant(dir => fs.appendFileSync(path.join(dir, 'public', 'index.html'), '<section id="operating-surface"></section>\n')).length > 0,
  'the old page markup in index.html is caught');
console.log(`test-no-classic-page: ${checks} checks passed`);
