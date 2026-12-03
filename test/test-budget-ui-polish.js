'use strict';
/* Site navigation presentation contract.
 *
 * The old Budget page's presentation layer (budget-polish.js and its styles) was removed with that page. What is
 * left of this contract is the shared site navigation in public/styles.css: all six household tab icons stay
 * defined, and the phone tab selector renders them. Presentation only; no amount is read here.
 */
const fs = require('fs');
const path = require('path');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

console.log('=== household tab icons and the phone tab selector ===');
{
  const shared = read('public/styles.css');
  ok(/--nav-icon-budget/.test(shared)
    && /--nav-icon-bills/.test(shared)
    && /--nav-icon-subscriptions/.test(shared)
    && /--nav-icon-credit/.test(shared)
    && /--nav-icon-planning/.test(shared)
    && /--nav-icon-plan-spend/.test(shared)
    && /data-nav="forecast"/.test(shared)
    && /data-nav="plan-spend"/.test(shared)
    && !/--nav-icon-talk/.test(shared),
  'all six household tab icons remain defined');
  ok(/\.sitenav-household \.sitenav-icon[\s\S]*display:block/.test(shared),
    'phone tab selector renders icons');
}

if (failures) {
  console.error(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
