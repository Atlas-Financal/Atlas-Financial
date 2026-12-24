'use strict';
/* CORE1-r4 R50 item F guard: a malformed card minimum never lifts Surplus.
 *
 * Fixture: test/fixtures/budget-surface-data.js (invented), pay period 2026-08-14 .. 2026-08-27, as of 2026-08-20.
 * Hand arithmetic for the current period's Surplus with the valid $60 card minimum (the page's own terms):
 *   income 2,600 + 1,450 = 4,050; Bills 1,400 + 120 + 85 = 1,605; Budget 450 + 160 + 120 = 730 (one pot, 3.7); Credit: minimum 60
 *   Surplus = 4,050 - 1,605 - 730 - 60 = 1,655
 * Rules: 3.1-3 "Keep each minimum reserved until confirmed repayment from any account proves coverage for that card in the
 * applicable window."; 3.3(2) "So while anything is unsorted the figure can be low, never high."; 3.1-2 "If a required deduction is
 * unresolved, withhold the exact Surplus."
 * So when the card minimum's amount cannot be read (blank, spaces, true, false, [85]), Surplus is withheld (null) or at most 1,655;
 * it is never the 1,715 / 1,714 a coerced $0 / $1 minimum gives. A coerced 85 (from [85]) is not a plan figure either: withheld.
 * Usage: node test/test-r50-card-minimum-malformed-surplus.js (exit 1 on any failure).
 */
const assert = require('node:assert/strict');
const F = require('../public/forecast.js');
const fx = require('./fixtures/budget-surface-data.js');

const HAND_VALID = 4050 - 1605 - 730 - 60;
assert.equal(HAND_VALID, 1655);
let failures = 0;
function check(cond, label) {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}`);
}
function currentSurplus(amount, set) {
  const data = fx.served();
  if (set) data.plan.obligations.find(o => o.id === 'card-minimum').amount = amount;
  const adv = F.recommend(data.plan, F.budgetAsOf(data), F.budgetRecommendInputs(data, {}));
  const cur = adv.payPeriodViews.find(r => r.timelineRole === 'current');
  const s = cur && cur.stackSummary && cur.stackSummary.surplus;
  return s ? s.amount : undefined;
}

const valid = currentSurplus(null, false);
check(valid === HAND_VALID, `valid $60 minimum: Surplus ${valid} = hand ${HAND_VALID}`);
for (const [label, amount] of [['blank ""', ''], ['spaces "  "', '  '], ['true', true], ['false', false], ['[85]', [85]]]) {
  const got = currentSurplus(amount, true);
  check(got === null, `malformed minimum ${label}: Surplus withheld (got ${got}; hand: withheld, never above ${HAND_VALID})`);
  check(got === null || (typeof got === 'number' && got <= HAND_VALID), `malformed minimum ${label}: never above ${HAND_VALID} (got ${got})`);
}
// ACCEPTED CASE (TL ruling, 2026-12-19 20:35 PT): a plan minimum written as 0 is a valid statement that nothing is due on that card,
// so the reading stands: Surplus = 4,050 - 1,605 - 730 - 0 = 1,715. Not malformed; no product change.
const HAND_ZERO = 4050 - 1605 - 730 - 0;
assert.equal(HAND_ZERO, 1715);
for (const [label, amount] of [['authored 0', 0], ['authored "0"', '0']]) {
  const got = currentSurplus(amount, true);
  check(got === HAND_ZERO, `accepted case, minimum ${label} (nothing due, TL 2026-12-19 20:35 PT): Surplus ${got} = hand ${HAND_ZERO}`);
}
// Shapes already withheld before R50 stay withheld (no regression).
for (const [label, amount] of [['null', null], ['NaN', NaN], ['"1,900"', '1,900'], ['"$85"', '$85'], ['Infinity', Infinity]]) {
  const got = currentSurplus(amount, true);
  check(got === null, `malformed minimum ${label}: Surplus withheld, unchanged (got ${got})`);
}
console.log(failures ? `${failures} failure(s)` : 'all PASS');
process.exit(failures ? 1 : 0);
