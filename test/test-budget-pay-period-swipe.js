'use strict';
// The "never" assertion reads every page script, the Stack page included (test/lib/page-scripts.js).
const { neverRaw } = require('./lib/page-scripts');
/* Budget pay-period navigation is presentation only. The classic page's selection and
 * swipe composer is deleted (C1 S7, docs/C1_TEST_DISPOSITIONS.md); what remains is the
 * source guard that no page script re-derives a leftover from income, bills and the
 * household budget.
 *
 * `node test/test-budget-pay-period-swipe.js`
 */
let failures = 0;
const ok = (condition, label, detail = '') => {
  if (!condition) failures++;
  console.log(`  ${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

console.log('=== authority contract ===');
ok(neverRaw(/income\s*[−-]\s*[^\n]*bills/i).length === 0,
  '12. no page script (classic or Stack) has Income minus Bills minus Household Budget arithmetic');

if (failures) {
  console.error(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
