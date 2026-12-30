'use strict';
/* What a refresh says stands outside the page's flow (#2578). Beside figures it is for a screen reader only and lies over nothing (owner,
 * Dale, 2026-12-29); on a page without figures it stands at the foot of the screen, under an open sheet.
 * `node test/test-refresh-notice-out-of-the-page.js`
 * Standing in the page it pushed everything down by its own height when a refresh started. This reads the stylesheets only and
 * works out which declaration wins for that notice; what it looks like and how far the page moves is measured in a browser by
 * test/browser-refresh-no-page-jump.js, which the phone layout job runs.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '../public', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const own = (css, selector) => {
  const at = css.split('}').map(rule => rule.split('{')).filter(([head, body]) => body && head.trim() === selector);
  assert.equal(at.length, 1, 'one rule for ' + selector);
  return Object.fromEntries(at[0][1].split(';').map(line => line.trim()).filter(Boolean).map(line => [line.slice(0, line.indexOf(':')).trim(), line.slice(line.indexOf(':') + 1).trim()]));
};
const stack = read('stack.css'), NOTICE = 'html.stack-view [data-boot-notice]:not([data-said-above]).note-box:not(.is-loading):not(.crit)';
const base = own(read('styles.css'), '[data-boot-notice]'), notice = { ...base, ...own(stack, NOTICE) };
const sheet = own(read('stack-sheet.css'), 'html.stack-view .stack-sheet-scrim');
const parts = value => value.match(/(?:[^\s(]|\((?:[^()]|\([^()]*\))*\))+/g);

assert.equal(base.position, 'fixed', 'the first loading screen covers the screen');
assert.equal(notice.position, 'fixed', 'the notice takes no room in the page, so nothing moves when it comes or goes');
const [top, side, bottom, left = side] = parts(notice.inset);
assert.deepEqual([top, side, left], ['auto', '0', '0'], 'no top edge: it is as tall as its words, not as the screen');
assert.match(bottom, /^calc\(12px \+ env\(safe-area-inset-bottom, 0px\)\)$/, 'at the foot of the screen, clear of the phone\'s own bar');
assert.ok(!('top' in notice) && !('bottom' in notice) && !('height' in notice), 'and nothing else sets its edges');
assert.ok(Number(notice['z-index']) > 5 && Number(notice['z-index']) < Number(sheet['z-index']), 'above the page and a lifted card, under an open sheet');
const quiet = { ...base, ...own(stack, 'html.stack-view [data-boot-notice][data-said-above].note-box:not(.is-loading):not(.crit)') };
assert.deepEqual([quiet.position, quiet.inset, quiet.width, quiet.height, quiet.overflow, quiet['clip-path']], ['absolute', 'auto', '1px', '1px', 'hidden', 'inset(50%)'], 'beside figures it covers nothing');
const edge = own(stack, 'html.stack-view .stack-edge');
assert.deepEqual([edge.position, edge.height, edge['pointer-events'], edge.top], ['fixed', '3px', 'none', 'env(safe-area-inset-top, 0px)'], 'the line at the edge: 3 pixels below the notch, and it takes no tap');
assert.doesNotMatch(stack + read('running-build.css') + read('money-bot.css'), /app-release-notice/, 'a newer Atlas is a dot at the arrow, no box');
console.log('PASS the refresh notice stands outside the page, under an open sheet');
