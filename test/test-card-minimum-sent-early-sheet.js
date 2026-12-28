'use strict';
/* The Credit sheet when part of a card's minimum was already sent in the pay period before. That part repaid purchases of that period and
 * counts toward the minimum due now, so a payment now has less of the minimum left to meet. All of it still repays the card: what the
 * minimum no longer takes repays the earlier purchases (Amendments 3.8, 3.11). By hand, 100 bought before, E sent before (25 of it the
 * minimum of then, the rest early), M due now, N bought now, P sent now with the card named:
 *   earlier purchases to repay  100 - E, as they stood before P (#2577: Paid back takes P off, once)
 *   still owing                 the larger of 100 - E + N - P and M - P, never below 0; the sheet takes M whole here, as before
 *   Surplus                     starts at 850 less the unpaid hold or distinct cash. A plain payment on a partly prepaid
 *                               minimum can also release the portion repaid out of earlier purchases already counted.
 *
 * Invented world: see ledger-simulator/card-ended-purchase-carry.js. `node test/test-card-minimum-sent-early-sheet.js`
 */
const { read, loadWorld, paid, purchase, NEXT_LATE } = require('./ledger-simulator/card-ended-purchase-carry');

const BEFORE = '2026-09-30', NOW = NEXT_LATE, FIRST = '2026-10-02';
const bought = amount => ['card', amount, FIRST, 'purchase'];
const unnamed = rows => rows.map((row, i) => i ? row : [...row.slice(0, 4), { ...row[4], notes: null }]);
// One statement a month, closed on Sep 15 and due 26 days later; no minimum was due in the pay period before, so all of E is early.
const monthly = world => (rows, options) => world(rows, { ...options, edit(input) {
  options.edit(input);
  input.data.plan.obligations = input.data.plan.obligations.filter(one => one.date !== '2026-09-25');
  input.data.debts.find(debt => debt.id === 'travelvisa').statementCloseDay = 15;
} });
const CASES = [
  // what, sent before, minimum now, rows now, earlier purchases to repay, still owing, Surplus, one statement a month
  ['20 of the minimum sent early, nothing now', 45, 30, [], '$55', '$55', 840],
  // 30 - 20 = 10 left due, and all 20 fits in the 55 already counted. 850 - 0 = 850.
  ['20 early, 20 now: 55 - 20', 45, 30, paid(20, NOW), '$55', '$35', 850],
  // 30 - 20 - 5 = 5 still due, and the 5 paid repays counted purchases. 850 - 5 = 845.
  ['20 early, 5 now: 55 - 5', 45, 30, paid(5, NOW), '$55', '$50', 845],
  // 10 + 10 clears the 10 hold, and all 20 fits in 55 already counted. 850 - 0 = 850.
  ['20 early, 10 and 10 now: 55 - 20', 45, 30, [...paid(10, FIRST), ...paid(10, NOW)], '$55', '$35', 850],
  // 60 - 20 = 40 left due, and all 55 paid fits in 55 already counted. 850 - 0 = 850.
  ['20 early of 60, 55 now: 0 of the purchases, 60 - 55 of the minimum', 45, 60, paid(55, NOW), null, '$5', 850],
  // 60 clears the 40 hold and exceeds counted purchases by 60 - 55 = 5. 850 - 5 = 845.
  ['20 early of 60, 60 now: nothing left', 45, 60, paid(60, NOW), null, '$0', 845],
  ['20 early, 40 bought and 20 sent now: 55 + 40 - 20', 45, 30, [bought(40), ...paid(20, NOW)], '$55', '$75', 850],
  ['70 early, 40 bought and 30 sent now: 5 + 40 - 30', 95, 30, [bought(40), ...paid(30, NOW)], '$5', '$15', 850],
  ['nothing early, 20 now: 75 - 20', 25, 30, paid(20, NOW), '$75', '$55', 820],
  ['no minimum before, all 45 early, nothing now', 45, 30, [], '$55', '$55', 850, true],
  ['no minimum before, all 45 early, 20 now: 55 - 20', 45, 30, paid(20, NOW), '$55', '$35', 850, true],
  ['no minimum before, all 45 early, 30 now: 55 - 30', 45, 30, paid(30, NOW), '$55', '$25', 850, true],
  ['no minimum before, 40 bought and 20 sent now: 55 + 40 - 20', 45, 30, [bought(40), ...paid(20, NOW)], '$55', '$75', 850, true],
  // Every payment the sheet prints as Paid back comes off, whether its note names the card or not, and whatever the minimum is (#2577).
  ['20 early, 20 now that names no card: 55 - 20', 45, 30, unnamed(paid(20, NOW)), '$55', '$35', 840],
  // 20 + 20 clears the 10 hold, and all 40 fits in 55 already counted. 850 - 0 = 850.
  ['20 early, 20 and 20 now, more than the minimum: 55 - 40', 45, 30, [...paid(20, FIRST), ...paid(20, NOW)], '$55', '$15', 850],
];

(async () => {
  const world = loadWorld(), line = (sheet, title) => new RegExp('<dt>' + title + '</dt><dd[^>]*>([^<]*)<').exec(sheet)?.[1] ?? null;
  let failures = 0, checks = 0;
  for (const [what, before, minimum, rows, earlier, owing, surplus, one] of CASES) {
    const page = await read(one ? monthly(world) : world, NOW, [purchase, ...paid(before, BEFORE), ...rows], { secondMinimum: minimum, statement: true }), wrong = [];
    for (const [where, got, want] of [['earlier purchases to repay', line(page.sheet, 'Earlier purchases to repay'), earlier],
      ['still owing', line(page.sheet, 'Still owing'), owing], ['Surplus', page.view.stackSummary.surplus.amount, surplus]]) {
      checks++; if (got !== want) wrong.push(`${where} ${got} for ${want}`);
    }
    if (wrong.length) failures++;
    console.log(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${what}${wrong.length ? '  - ' + wrong.join(', ') : ''}`);
  }
  console.log(failures ? `\n${failures} of ${CASES.length} cases FAILED` : `\nAll ${checks} checks passed`);
  process.exitCode = failures ? 1 : 0;
})();
