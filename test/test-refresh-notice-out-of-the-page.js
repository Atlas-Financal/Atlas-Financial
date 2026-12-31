'use strict';
/* Owner's Dec 30 change: no refresh box, even before figures arrive; the polite status remains for AT.
 * The true loading/error shell still owns the viewport. This compares exact stylesheet rules; the browser test measures layout.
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
const stack = read('stack.css'), styles = read('styles.css');
const base = own(styles, '[data-boot-notice]');
const quiet = { ...base, ...own(styles, '[data-boot-notice][data-said-above].note-box:not(.is-loading):not(.crit)') };
assert.equal(base.position, 'fixed', 'true startup/loading and errors still cover the viewport');
assert.deepEqual([quiet.position, quiet.inset, quiet.width, quiet.height, quiet.overflow, quiet['clip-path'], quiet['pointer-events']],
  ['absolute', 'auto', '1px', '1px', 'hidden', 'inset(50%)', 'none'], 'the status covers nothing even without figures');
assert.doesNotMatch(stack, /\[data-boot-notice\]:not\(\[data-said-above\]\)/, 'no old blank-page foot banner');
const root = own(stack, 'html.stack-view .stack-root'), build = own(stack, 'html.stack-view .wrap > .running-build');
assert.match(root.padding, / 0 8px$/, 'only lower root padding is reduced');
assert.equal(build.margin, '10px 0 12px', '18px total above label, below-label room unchanged');
const edge = own(stack, 'html.stack-view .stack-edge');
assert.deepEqual([edge.position, edge.height, edge['pointer-events'], edge.top], ['fixed', '3px', 'none', 'env(safe-area-inset-top, 0px)'], 'the line at the edge: 3 pixels below the notch, and it takes no tap');
assert.doesNotMatch(stack + read('running-build.css') + read('money-bot.css'), /app-release-notice/, 'a newer Atlas is a dot at the arrow, no box');
console.log('PASS polite status lies over nothing; build gap 18px and below-label room retained');
