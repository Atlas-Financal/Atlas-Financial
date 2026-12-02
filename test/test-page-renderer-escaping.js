'use strict';
// Escaping proof for the live Budget page's shared escape (external audit C2).
//
// The failure it catches: the shared escapeHtml leaves text or an attribute quote
// unescaped, so a value can break out of its HTML attribute or print as markup. The
// release decision it changes is "may this escape ship".
//
// This suite used to drive invented hostile strings through the real renderBills,
// renderSubscriptions and renderCredit page renderers; those pages were deleted on
// 2026-11-16 (Dale's direction), so that behavioural half went with them. RETIRE OLD
// ATLAS step 1 retired the classic `budgetWindowHeaderHtml` bounds check early under
// Dale's direct order (the classic code still ships until S6/S7). What guards the live
// renderers now: the static template guard
// (test/test-page-renderer-escape-static.js, over every script index.html loads), the
// Stack behavioural proof (test/test-forecast-text-escaping.js), the browser twin
// (test/browser-page-renderer-escaping.js, which pushes the hostile fixture through the
// Budget page at /), and the check below.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = process.env.ATLAS_TEST_APP_ROOT || path.resolve(__dirname, '..');

test('the shared escape covers text and both attribute quote styles', () => {
  const ctx = vm.createContext({ document: { getElementById: () => null }, addEventListener() {},
    getComputedStyle: () => ({ getPropertyValue: () => '' }) });
  vm.runInContext(fs.readFileSync(path.join(root, 'public/app.js'), 'utf8') + ';this.escapeHtml=escapeHtml;', ctx);
  assert.equal(ctx.escapeHtml(`<a href="x" title='y'>&`), '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;');
  assert.equal(ctx.escapeHtml(null), '');
  assert.equal(ctx.escapeHtml(undefined), '');
  assert.equal(ctx.escapeHtml(12.5), '12.5');
});
