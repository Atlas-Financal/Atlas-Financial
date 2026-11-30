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

// Every mutation goes through an anchor that must exist, so a refactor that
// removes the anchor fails loudly instead of turning a bite case vacuous.
const REGISTRY_ANCHOR = '\n  const registry = ';
const insertBeforeRegistry = text => {
  if (source.split(REGISTRY_ANCHOR).length !== 2) throw new Error('anchor "const registry = " is missing or repeated in forecast.js: update this test');
  return source.replace(REGISTRY_ANCHOR, '\n' + text + REGISTRY_ANCHOR);
};
const TAIL_ANCHOR = '\n})(typeof window';
const withLine = text => {
  if (source.split(TAIL_ANCHOR).length !== 2) throw new Error('the wrapper tail is missing or repeated in forecast.js: update this test');
  return source.replace(TAIL_ANCHOR, '\n' + text + TAIL_ANCHOR);
};
const mentions = (src, name, list) => problems(src, list).some(p => p.includes('"' + name + '"'));

console.log('\n=== real file ===');
ok(problems(source).length === 0, 'public/forecast.js is within its budget', problems(source).join('; '));
ok(allowlist.knownDeclarations.length > 100, 'the baseline names the existing declarations');
ok(allowlist.exceptions.every(e => typeof e.reason === 'string' && e.reason.length >= 12),
  'every allowlisted exception states a reason');
ok(guard.tokenize(source).slice(-1)[0].depth === 0, 'the scanner ends balanced on the real file (no brace drift)');

console.log('\n=== the guard bites ===');
const withFunction = insertBeforeRegistry('  function brandNewFinancialLogic(x) { return x; }');
ok(mentions(withFunction, 'brandNewFinancialLogic'), 'a new top-level function declaration fails');
ok(mentions(insertBeforeRegistry('  const brandNewArrow = (x) => x;'), 'brandNewArrow'), 'a new top-level arrow binding fails');
ok(mentions(insertBeforeRegistry('  const brandNewExpression = function (x) { return x; };'), 'brandNewExpression'),
  'a new top-level function expression binding fails');

const wiringOnly = withLine('  // wiring');
ok(problems(wiringOnly).length === 0, 'a small wiring edit within the allowance passes');
const grown = withLine(Array.from({ length: allowlist.wiringAllowanceLines + 5 }, () => '  // padding').join('\n'));
ok(problems(grown).some(p => /over its ceiling/.test(p)), 'growth past the wiring allowance fails');
const shrunk = source.split('\n').slice(0, -(allowlist.staleSlackLines + 20)).join('\n');
ok(problems(shrunk).some(p => /lower baselineLines/.test(p)), 'a large shrink without lowering the baseline fails (the room cannot be re-used)');
ok(problems(source.replace('function addDays', 'function addDaysRenamed')).some(p => p.includes('"addDays" is listed as known')),
  'a known name that is no longer declared fails');

console.log('\n=== scope, not indentation ===');
ok(mentions(insertBeforeRegistry('    function indentedLogic(x) { return x; }'), 'indentedLogic'),
  'a function at the same scope with four-space indentation fails');
ok(mentions(insertBeforeRegistry('function flushLeftLogic(x) { return x; }'), 'flushLeftLogic'),
  'a function at the same scope with no indentation fails');
ok(mentions(insertBeforeRegistry('  let letLogic = function (x) { return x; };'), 'letLogic'), 'a let binding of a function fails');
ok(mentions(insertBeforeRegistry('  var varLogic = x => x;'), 'varLogic'), 'a var binding of an arrow function fails');
ok(mentions(insertBeforeRegistry('  const multiLineLogic = (\n    first,\n    second,\n  ) => first + second;'), 'multiLineLogic'),
  'an arrow function whose parameter list spans lines fails');
ok(mentions(insertBeforeRegistry('  const iifeLogic = (() => { return 1; })();'), 'iifeLogic'), 'a parenthesised function value fails');
ok(mentions(insertBeforeRegistry('  async function asyncLogic() {}'), 'asyncLogic'), 'an async function declaration fails');

console.log('\n=== what is not a declaration ===');
const nested = insertBeforeRegistry('  const wrapperFn = function () {\n    function nestedHelper() {}\n  };');
ok(mentions(nested, 'wrapperFn') && !mentions(nested, 'nestedHelper'),
  'a nested function is counted through its parent, not as a top-level declaration');
const hidden = insertBeforeRegistry([
  '  /*', '  function onlyInAComment() {}', '  */',
  '  // function onlyInALineComment() {}',
  "  const aString = 'function onlyInAString() {}';",
  '  const aTemplate = `${1} function onlyInATemplate() {}`;',
  '  const aPattern = /function onlyInAPattern() {}/;',
].join('\n'));
ok(!problems(hidden).some(p => /onlyIn/.test(p)), 'text in a comment, string, template literal or pattern is ignored');
ok(problems(insertBeforeRegistry('  const plainValue = { a: 1 };\n  const ratio = 4 / 2;')).length === 0,
  'a plain value or arithmetic is not a declaration');

console.log('\n=== the allowlist is the only way past it ===');
const named = { ...allowlist, exceptions: [{ kind: 'declaration', name: 'brandNewFinancialLogic', reason: 'A stated reason for the card.' }] };
ok(problems(withFunction, named).length === 0, 'a declaration exception with a reason lets the named declaration through');
ok(mentions(insertBeforeRegistry('  const brandNewArrow = (x) => x;'), 'brandNewArrow', named), 'the exception covers only the declaration it names');
const noReason = { ...allowlist, exceptions: [{ kind: 'declaration', name: 'brandNewFinancialLogic', reason: '' }] };
ok(problems(withFunction, noReason).some(p => /no reason/.test(p)), 'an exception without a reason is a failure');
const lineException = { ...allowlist, exceptions: [{ kind: 'lines', lines: 100, reason: 'A stated reason for the card.' }] };
ok(problems(grown, lineException).length === 0, 'a lines exception with a reason raises the ceiling by that many lines');

console.log('\n=== regeneration after a split never accepts an addition ===');
const afterAddition = guard.regenerate(withFunction, allowlist);
ok(mentions(withFunction, 'brandNewFinancialLogic', afterAddition), 'regeneration leaves an added function rejected');
ok(!afterAddition.knownDeclarations.includes('brandNewFinancialLogic'), 'regeneration does not add the name to the known list');
const afterGrowth = guard.regenerate(grown, allowlist);
ok(afterGrowth.baselineLines === allowlist.baselineLines && problems(grown, afterGrowth).some(p => /over its ceiling/.test(p)),
  'regeneration does not raise the baseline, so growth stays rejected');
const afterSplit = guard.regenerate(shrunk, allowlist);
ok(afterSplit.baselineLines === guard.lineCount(shrunk), 'regeneration lowers the baseline to the new length');
const movedOut = source.replace('function addDays', 'function addDaysMoved');
const afterMove = guard.regenerate(movedOut.replace('function addDaysMoved', 'const addDaysMoved = 0; void'), allowlist);
ok(!afterMove.knownDeclarations.includes('addDays'), 'regeneration drops a name that is no longer declared');

console.log('\n' + '═'.repeat(60));
if (failures) { console.log(`FAILED — ${failures} Forecast size guard check(s)`); process.exit(1); }
console.log('FORECAST SIZE GUARD BITES ON EACH MECHANICAL DEFECT');
