'use strict';
/* An unknown figure prints Unknown, never $0.00, $NaN, null or undefined.
 * `node test/test-unknown-never-zero.js`
 *
 * Every input here is invented. The page's shared formatters (public/app.js, lifted verbatim into a vm) are
 * exercised directly; the expected strings are written by hand. The old Budget page's debt answer and card
 * strip sections of this suite retired with that page.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { sourceText } = require('./test-source-text');

const ROOT = path.join(__dirname, '..');
const read = file => sourceText(fs.readFileSync(path.join(ROOT, file), 'utf8'));
const appSrc = read('public/app.js');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
};
const grab = (src, re, label) => {
  const m = re.exec(src);
  if (!m) throw new Error('missing ' + label);
  return m[0];
};
const helpers = [
  grab(appSrc, /^const money = .*$/m, 'money'),
  grab(appSrc, /^const money2 = .*$/m, 'money2'),
  grab(appSrc, /^const escapeHtml = .*$/m, 'escapeHtml'),
  grab(appSrc, /^const pct = .*$/m, 'pct'),
  grab(appSrc, /^const fmtDate = .*$/m, 'fmtDate'),
  grab(appSrc, /^const fmtDateLong = .*$/m, 'fmtDateLong'),
  grab(appSrc, /^const fmtDateFull = .*$/m, 'fmtDateFull'),
].join('\n');

/* ------------------------------------------------------------ formatters */
console.log('\nShared formatters');
const fmt = vm.runInNewContext(`${helpers}\n({ money, money2, pct })`);
for (const [value, name] of [[null, 'null'], [undefined, 'undefined'], ['', 'an empty string'],
  ['  ', 'a blank string'], ['n/a', 'a word'], [NaN, 'NaN'], [Infinity, 'Infinity'],
  [true, 'a boolean'], [{}, 'an object'], [[5], 'an array']]) {
  const shown = f => { try { return f(value); } catch (e) { return 'threw ' + e.message; } };
  ok(shown(fmt.money2) === 'Unknown' && shown(fmt.money) === 'Unknown' && shown(fmt.pct) === 'Unknown',
    `${name} prints Unknown in money2, money and pct`, `${shown(fmt.money2)} / ${shown(fmt.money)} / ${shown(fmt.pct)}`);
}
ok(fmt.money2(0) === '$0.00' && fmt.money(0) === '$0', 'a published zero is still $0.00 / $0');
ok(fmt.money2(-1234.5) === '−$1,234.50' && fmt.money(987.6) === '$988', 'finite numbers format as before');
ok(fmt.money2('42.10') === '$42.10' && (() => { try { return fmt.pct('19.99'); } catch (e) { return e.message; } })() === '19.99%',
  'a numeric string formats as its number');
ok(fmt.pct(7.5) === '7.50%', 'a numeric rate formats as before');


console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
process.exit(failures === 0 ? 0 : 1);
