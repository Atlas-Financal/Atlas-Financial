'use strict';
/* Until C1 S7, classic polish must remain presentation-only. The cash
 * bridge itself is exercised in test-leftover-operating-cash-explanation.js
 * and test-leftover-bills-cash-explanation.js.
 */
const fs = require('fs');
const path = require('path');
const { sourceText } = require('./test-source-text');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const read = file => sourceText(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));

console.log('\n=== Polish still does not invent a leftover/cash gap ===');
{
  const src = read('public/budget-polish.js');
  ok(!/leftover\s*-/.test(src)
      && !/operatingCash\s*-/.test(src)
      && !/sameContract/.test(src)
      && !/Forecast\s*\./.test(src),
    'placement move does not subtract leftover from cash or call Forecast');
}

if (failures) {
  console.error(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
