'use strict';
// KNOWN RED, real fault, can read HIGH: one row of money coming into the everyday account that the ledger calls a card payment, with no card
// named, keeps the WHOLE earlier page until that row is explained; new balances and new spending do not show (amendment 3.1-1: one doubtful row
// stays local). scripts/scoped-card-admission.js refuses: Forecast withholds Surplus without the scope and publishes it with the scope, and
// the door accepts only equal ones.
// By hand: Sep 19 shows Bills 500 and Surplus 1,000 - 220 = 780. Sep 20 brings Bills 610, a clear 200 of Groceries (101 + 200 = 301) and the
// 19 coming in, which raises nothing: Surplus 699. The old page still says 780, 81 too high.
const assert = require('node:assert/strict');
const { onCardHoldWorld } = require('./ledger-simulator/card-hold-retained-picture');
const lineOf = (view, id) => view.stackSummary.credit.lines.find(line => line.id === id);
module.exports.prove = () => onCardHoldWorld(async ({ fixture, fetch, fromClear, baseRows, active, billsRow, unnamedMoneyIn }) => {
  const rows = [...baseRows, ['card', 200, null, 'purchase', { id: 7769100 }]];
  const read = async edit => {
    await fromClear();
    const data = await fetch(fixture(rows, 610, edit, '2026-09-20', true));
    return [billsRow(data).value, active(data).stackSummary.surplus.amount];
  };
  assert.deepEqual(await read(), [610, 699], 'without the row the refresh shows');
  assert.deepEqual(await read(unnamedMoneyIn), [610, 699], 'the row does not keep the old page');
});
if (require.main === module) module.exports.prove().then(() => console.log('PASS'), error => { console.error(error); process.exitCode = 1; });
