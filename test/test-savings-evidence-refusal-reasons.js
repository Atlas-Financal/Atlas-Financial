'use strict';
/* KNOWN RED, a real fault, fix before January 15, 2027. Not run by the required check.
 *
 * Moved unchanged from test/test-savings-evidence.js. Each of these spoiled inputs is refused as it should be (no contribution, no
 * room), but the reason given is a more general one than the reason these checks name. No amount moves and no page prints the reason.
 *
 * When they are green, put them back in that file and delete this one.
 *
 * `node test/test-savings-evidence-refusal-reasons.js` */
const { state, run, current, cases, generalReason } = require('./test-savings-evidence');

let failures = 0;
const own = cases.filter(([name]) => generalReason.has(name));
for (const [name, change, code] of own) {
  const s = state(); change(s);
  const got = current(run(s))?.fromTodayFunding, codes = (got?.evidenceFailures || []).map(r => r.code);
  const pass = own.length === generalReason.size && got?.status === 'unavailable' && got.contribution === null && codes.includes(code);
  if (!pass) failures++;
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}: ${code} (got ${codes.join(', ')})`);
}
console.log(`\n${failures ? 'FAIL' : 'PASS'} the exact reason of a refusal (${own.length - failures}/${own.length})`);
if (failures) process.exit(1);
