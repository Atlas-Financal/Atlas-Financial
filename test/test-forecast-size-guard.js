'use strict';
/* The Forecast size guard (scripts/forecast-size-guard.js): it must pass on the
 * real public/forecast.js and fail on each way of adding a function or length.
 * Failure it protects against: logic piling back into forecast.js. */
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

// Every mutation goes through an anchor that must exist exactly once, so a
// refactor that removes it fails loudly instead of making a case vacuous.
const ANCHOR = '\n  const registry = ';
const insert = text => {
  if (source.split(ANCHOR).length !== 2) throw new Error('anchor "const registry = " is missing or repeated in forecast.js: update this test');
  return source.replace(ANCHOR, '\n' + text + ANCHOR);
};
const fails = (src, pattern, list) => problems(src, list).some(p => pattern.test(p));
// The real allowlist carries exact entries (no spare room), so a check that inserts n lines is given exactly n lines of room.
const room = n => ({ ...allowlist, exceptions: [...allowlist.exceptions, { kind: 'lines', count: n, reason: 'Room for the lines this check inserts.' }] });

console.log('\n=== real file ===');
ok(problems(source).length === 0, 'public/forecast.js is within its budget', problems(source).join('; '));
ok(allowlist.exceptions.every(e => typeof e.reason === 'string' && e.reason.length >= 12), 'every allowlisted exception states a reason');

console.log('\n=== every way of adding a function fails ===');
const added = {
  'a function declaration': '  function brandNewLogic(x) { return x; }',
  'a four-space function declaration': '    function indentedLogic(x) { return x; }',
  'a flush-left function declaration': 'function flushLeftLogic(x) { return x; }',
  'an async function declaration': '  async function asyncLogic() {}',
  'a const function expression': '  const expressionLogic = function (x) { return x; };',
  'a let function expression': '  let letLogic = function (x) { return x; };',
  'an arrow binding': '  const arrowLogic = (x) => x;',
  'an arrow binding after a plain value in one statement': '  const seedForReview = 1, inventedSizeProbe = (x) => x + seedForReview;',
  'an arrow whose parameters span lines': '  const multiLineLogic = (\n    first,\n    second,\n  ) => first + second;',
  'a parenthesised function value': '  const iifeLogic = (() => { return 1; })();',
  'a function nested in a new block': '  { function nestedLogic() {} }',
  'a function after a block comment on the same line': '  /* note */ function afterCommentLogic() {}',
  'an arrow after a block comment on the same line': '  /* note */ const afterCommentArrow = (a) => a;',
  'a function after a line comment opener inside a string': "  const url = 'http://x'; function afterStringLogic() {}",
  'a function in a trailing comment (text counts)': '  const value = 1; // a function mention',
};
for (const [label, code] of Object.entries(added)) {
  const mutated = insert(code);
  ok(mutated !== source && /uses of the word function|arrow functions/.test(problems(mutated).join('\n')) && problems(mutated).length > 0,
    `${label} fails`);
}

console.log('\n=== what must not fail ===');
ok(problems(insert('  if (false) /[{]/.test("x");'), room(1)).length === 0, 'a valid regex statement with a brace does not confuse it (no false red)');
ok(problems(insert('  const plainValue = { a: 1 };\n  const ratio = 4 / 2;'), room(2)).length === 0, 'a plain value or arithmetic adds nothing');

console.log('\n=== length ===');
const TAIL = '\n})(typeof window';
if (source.split(TAIL).length !== 2) throw new Error('the wrapper tail is missing or repeated in forecast.js: update this test');
const withLines = n => source.replace(TAIL, '\n' + Array.from({ length: n }, () => '  // padding').join('\n') + TAIL);
ok(problems(withLines(3), room(3)).length === 0, 'a small wiring edit within the allowance passes');
const grown = withLines(allowlist.wiringAllowanceLines + 5);
ok(fails(grown, /lines, over its ceiling/), 'growth past the wiring allowance fails');
const shrunk = source.split('\n').slice(0, allowlist.baselineLines - allowlist.staleSlack - 1).join('\n');
ok(fails(shrunk, /lines, more than .* under its baseline/), 'a large shrink without lowering the baseline fails (the room cannot be re-used)');
const fewerFunctions = source.split('\n').filter(l => !/\bfunction\b|=>/.test(l)).join('\n');
ok(fails(fewerFunctions, /under its baseline/), 'removing many functions without lowering the baseline fails');

console.log('\n=== the allowlist is the only way past it ===');
const withFunction = insert(added['a function declaration']);
const named = { ...room(1), exceptions: [...room(1).exceptions, { kind: 'functions', count: 1, reason: 'A stated reason for the card.' }] };
ok(problems(withFunction, named).length === 0, 'an exception with a reason lets one added function through');
ok(fails(insert(added['a function declaration'] + '\n  function second() {}'), /over its ceiling/, named), 'it covers only the count it names');
const noReason = { ...allowlist, exceptions: [{ kind: 'functions', count: 1, reason: '' }] };
ok(fails(withFunction, /no reason/, noReason) && fails(withFunction, /over its ceiling/, noReason), 'an exception without a reason is a failure and allows nothing');
const lineException = { ...allowlist, exceptions: [...allowlist.exceptions, { kind: 'lines', count: 100, reason: 'A stated reason for the card.' }] };
ok(problems(grown, lineException).length === 0, 'a lines exception with a reason raises the ceiling by that many lines');

console.log('\n=== regeneration after a split never accepts an addition ===');
const afterAddition = guard.regenerate(withFunction, allowlist);
ok(afterAddition.baselineFunctions === allowlist.baselineFunctions && fails(withFunction, /over its ceiling/, afterAddition),
  'regeneration does not raise the function baseline, so an added function stays rejected');
const afterGrowth = guard.regenerate(grown, allowlist);
ok(afterGrowth.baselineLines === allowlist.baselineLines && fails(grown, /over its ceiling/, afterGrowth),
  'regeneration does not raise the line baseline, so growth stays rejected');
const afterSplit = guard.regenerate(fewerFunctions, allowlist);
ok(afterSplit.baselineFunctions < allowlist.baselineFunctions && problems(fewerFunctions, afterSplit).length === 0,
  'regeneration lowers the baselines to a smaller file, which then passes');

console.log('\n' + '═'.repeat(60));
if (failures) { console.log(`FAILED — ${failures} Forecast size guard check(s)`); process.exit(1); }
console.log('FORECAST SIZE GUARD BITES ON EACH MECHANICAL DEFECT');
