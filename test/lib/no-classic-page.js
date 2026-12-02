'use strict';
// The old ("classic") Budget page, deleted in C1 S7, and the one function that says whether any of it is back.
// Used by test/test-no-classic-page.js. Pure over a root directory: it reads, never writes.
const fs = require('node:fs');
const path = require('node:path');

// Every public file that served only the old page. Deleted; none may return. (bill-detail.js/css, running-build.css and
// atlas-toolbar.css stayed: the Stack page uses them. stack-saved-close.js is Stack code.)
const DELETED_PUBLIC_FILES = Object.freeze([
  'plan.js', 'household-view.js', 'household-view.css', 'budget-polish.js', 'budget-polish.css', 'aurora.js',
  'budget-river.js', 'budget-blend.js', 'budget-blend.css', 'budget-surface.js', 'budget-surface.css',
  'budget-card-movements.js', 'budget-sheet-motion.js', 'budget-sheet-motion.css', 'budget-gface.css',
  'savings-inventory.js', 'savings-inventory.css', 'balance-history.js',
]);

// Markup that only the old page carried; index.html must hold none of it.
const OLD_MARKUP = ['id="operating-surface"', 'id="payday-answer"', 'id="budget-attention-bottom"', 'id="savings-inventory"',
  'data-budget-surface', 'id="plan90"', 'id="major-plans"'];
// The route: no page, server or script file may name it.
const ROUTE = /view=classic|view:\s*['"]classic['"]/;

function listFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, out); else out.push(full);
  }
  return out;
}

function findClassicRemnants(root) {
  const found = [];
  const rel = file => path.relative(root, file).split(path.sep).join('/');
  for (const name of DELETED_PUBLIC_FILES) {
    if (fs.existsSync(path.join(root, 'public', name))) found.push('public/' + name + ' exists (deleted in C1 S7)');
  }
  const indexFile = path.join(root, 'public', 'index.html');
  if (fs.existsSync(indexFile)) {
    const html = fs.readFileSync(indexFile, 'utf8');
    for (const name of DELETED_PUBLIC_FILES) {
      if (html.includes('"/' + name + '"')) found.push('public/index.html loads /' + name);
    }
    for (const marker of OLD_MARKUP) {
      if (html.includes(marker)) found.push('public/index.html carries the old page markup: ' + marker);
    }
  }
  // Tests are outside this scan: the harness refuses the view by name, and the guard's own file names it.
  const scanned = [path.join(root, 'server.js'), ...listFiles(path.join(root, 'public')), ...listFiles(path.join(root, 'scripts'))];
  for (const file of scanned) {
    if (!fs.existsSync(file) || !/\.(?:js|html|css|json|mjs|cjs)$/.test(file)) continue;
    if (ROUTE.test(fs.readFileSync(file, 'utf8'))) found.push(rel(file) + ' names the ?view=classic route');
  }
  return found;
}

module.exports = { findClassicRemnants, DELETED_PUBLIC_FILES };
