'use strict';
/* The Forecast size guard (scripts/forecast-size-guard.js): it must pass on the
 * real public/forecast.js and fail on each mechanical defect it exists to
 * catch. Failure it protects against: logic piling back into forecast.js. */
const fs = require('node:fs');
const path = require('node:path');
const guard = require('../scripts/forecast-size-guard');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
};
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'public', 'forecast.js'), 'utf8');
const allowlist = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'forecast-size-allowlist.json'), 'utf8'));
const problems = (src, list = allowlist) => guard.check(src, list);
const withLine = (src, line) => src.replace(/\n\}\)\(typeof window/, '\n' + line + '\n})(typeof window');

console.log('\n=== real file ===');
ok(problems(source).length === 0, 'public/forecast.js is within its budget', problems(source).join('; '));
ok(allowlist.knownDeclarations.length > 100, 'the baseline names the existing declarations');
ok(allowlist.exceptions.every(e => typeof e.reason === 'string' && e.reason.length >= 12),
  'every allowlisted exception states a reason');

console.log('\n=== the guard bites ===');
const withFunction = source.replace('\n  const registry = ', '\n  function brandNewFinancialLogic(x) { return x; }\n  const registry = ');
ok(withFunction !== source && problems(withFunction).some(p => /brandNewFinancialLogic/.test(p)),
  'a new top-level function declaration fails');
const withArrow = source.replace('\n  const registry = ', '\n  const brandNewArrow = (x) => x;\n  const registry = ');
ok(problems(withArrow).some(p => /brandNewArrow/.test(p)), 'a new top-level arrow binding fails');
const withExpression = source.replace('\n  const registry = ', '\n  const brandNewExpression = function (x) { return x; };\n  const registry = ');
ok(problems(withExpression).some(p => /brandNewExpression/.test(p)), 'a new top-level function expression binding fails');
const nested = source.replace('\n  const registry = ', '\n  const wrapper = (() => {\n    function nestedHelper() {}\n  });\n  const registry = ');
ok(!problems(nested).some(p => /nestedHelper/.test(p)), 'a nested function is not a top-level declaration (counted through its parent)');
const commented = source.replace('\n  const registry = ', '\n  /*\n  function onlyInAComment() {}\n  */\n  const registry = ');
ok(!problems(commented).some(p => /onlyInAComment/.test(p)), 'a declaration inside a block comment is ignored');

const wiringOnly = withLine(source, '  // wiring');
ok(wiringOnly !== source && problems(wiringOnly).length === 0, 'a small wiring edit within the allowance passes');
const grown = withLine(source, Array.from({ length: allowlist.wiringAllowanceLines + 5 }, () => '  // padding').join('\n'));
ok(problems(grown).some(p => /over its ceiling/.test(p)), 'growth past the wiring allowance fails');

const shrunk = source.split('\n').slice(0, -(allowlist.staleSlackLines + 20)).join('\n');
ok(problems(shrunk).some(p => /lower baselineLines/.test(p)), 'a large shrink without lowering the baseline fails (the room cannot be re-used)');
const removedName = problems(source.replace('function addDays', 'function addDaysRenamed'));
ok(removedName.some(p => /"addDays" is listed as known/.test(p)), 'a known name that is no longer declared fails');

console.log('\n=== the allowlist is the only way past it ===');
const named = { ...allowlist, exceptions: [{ kind: 'declaration', name: 'brandNewFinancialLogic', reason: 'A stated reason for the card.' }] };
ok(problems(withFunction, named).length === 0, 'a declaration exception with a reason lets the named declaration through');
const unnamedOther = problems(withArrow, named);
ok(unnamedOther.some(p => /brandNewArrow/.test(p)), 'the exception covers only the declaration it names');
const noReason = { ...allowlist, exceptions: [{ kind: 'declaration', name: 'brandNewFinancialLogic', reason: '' }] };
ok(problems(withFunction, noReason).some(p => /no reason/.test(p)), 'an exception without a reason is a failure');
const lineException = { ...allowlist, exceptions: [{ kind: 'lines', lines: 100, reason: 'A stated reason for the card.' }] };
ok(problems(grown, lineException).length === 0, 'a lines exception with a reason raises the ceiling by that many lines');

console.log('\n' + '═'.repeat(60));
if (failures) { console.log(`FAILED — ${failures} Forecast size guard check(s)`); process.exit(1); }
console.log('FORECAST SIZE GUARD BITES ON EACH MECHANICAL DEFECT');
