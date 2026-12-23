'use strict';
// KNOWN RED (D830), real fault, reads too low: while a carried card minimum is unpaid, the planned period close takes it off beside the
// purchases it is part of. Surplus is right (equal before and after the payment); fix before January 15, 2027.
// By hand (card-late-statement-minimum.js world): opening 500 + income 1000 - budget 150 = 1350; the 25 minimum is part of the one 80 debt
// (the card's own paid-back figure goes 80 -> 55 when it is paid), so amendment 3.8 holds 80 once, never 80 + 25. Close = 1350 - 80 = 1270
// unpaid, and paid (25 now out, 55 still held) 1350 - 25 - 55 = 1270. The difference is 0. Today unpaid reads 1245 (105 held): -25.
const assert = require('node:assert/strict');
const { read, loadWorld, pair, purchase } = require('./ledger-simulator/card-late-statement-minimum');
async function proveLateMinimumPlanClose() {
  const world = loadWorld();
  const unpaid = await read(world, [purchase]);
  const paid = await read(world, [purchase, ...pair()]);
  assert.equal(unpaid.view.plannedPeriodClose - paid.view.plannedPeriodClose, 0,
    'an unpaid carried minimum and the same minimum paid leave the same planned period close (one debt of 80, amendment 3.8)');
}
module.exports = { proveLateMinimumPlanClose };
if (require.main === module) proveLateMinimumPlanClose().then(() => console.log('PASS late minimum plan close'))
  .catch(error => { console.error(error); process.exitCode = 1; });
