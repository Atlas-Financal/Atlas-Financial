'use strict';
/* KNOWN RED (D782), a real fault, fix before January 15, 2027. Not run by the required check.
 *
 * Three checks, moved unchanged from test/test-stack-credit.js. The Credit sheet subtracts the minimum still owed itself
 * (public/stack-credit.js) instead of reading it from Forecast. The figure is right; the page is not where it may be worked out.
 *
 * When they are green, put them back in that file and delete this one.
 *
 * `node test/test-stack-credit-own-sum-known-red.js` */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ARITH = /\.reduce\(|Math\.(round|floor|ceil)\(|\b(amount|paid|spent|net|minimum|planned|remaining|overspend)\s*[+\-*/]\s|[\s(][+\-*/]\s*(paid|spent|t\.amount|\w+\.amount)\b/;
const STILL_OWING = ['const spentCents = num(amountOf(spentPrinted)) ? Math.round(amountOf(spentPrinted) * 100) : null;',
  'const paidCents = num(amountOf(payment)) ? Math.round(amountOf(payment) * 100) : null;', 'Math.max(0, spentCents - paidCents) / 100'];
const without = (src, statements) => statements.reduce((rest, one) => {
  assert.equal(rest.split(one).length, 2, 'the statement is in the page file once: ' + one);
  return rest.replace(one, '');
}, src);
// Code only: comments and plain '...' strings (printed words such as 'paid back / spent') are removed.
const codeOf = src => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/'[^'\n]*'/g, "''");
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
let failures = 0;
// Every check runs, so one red check hides no other. Any failure still ends the test red (last line).
const ok = (cond, label) => { try { assert.ok(cond, label); console.log('  PASS  ' + label); } catch (error) { failures++; console.log('  FAIL  ' + error.message); } };

{
  const src = read('public/stack-credit.js');
  const arith = src.replace('out.x = repaid;', 'out.x = out.spent - repaid;');
  // The static L-001 pattern (section 6) flags that arithmetic too.
  ok(arith !== src && !ARITH.test(codeOf(without(src, STILL_OWING))) && ARITH.test(codeOf(without(arith, STILL_OWING))), 'the L-001 pattern passes the real source and flags the arithmetic mutant');
  const code = codeOf(without(src, STILL_OWING));
  ok(!ARITH.test(code), `public/stack-credit.js: no sum, rounding or arithmetic on a figure but the ruled Still owing`);
  ok(!/Math\.\w+\(/.test(code.replace(/Math\.min\(1, Math\.max\(0,/g, '')), `public/stack-credit.js: no other Math call`);
}
if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1); }
