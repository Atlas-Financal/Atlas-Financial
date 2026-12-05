'use strict';
/* OD-095 (Dale, #821 7416149482): the Stack waterfall's "Unassigned cash debits" row goes;
 * the amount is counted in the Budget line instead, so the equation still adds up and the
 * Surplus does not move. Cases (a known residual folds, a zero control, an unknown residual
 * that withholds exactly as before) are hand-computed in
 * test/ledger-simulator/unassigned-cash-folded-into-budget.js (also a gate case).
 *
 * Invented data only. `node test/test-unassigned-cash-folded-into-budget.js`
 */
const { proveUnassignedCashFoldedIntoBudget } = require('./ledger-simulator/unassigned-cash-folded-into-budget');

proveUnassignedCashFoldedIntoBudget()
  .then(() => console.log('PASS unassigned cash folds into the Budget line (OD-095)'))
  .catch(error => { console.error(error); process.exitCode = 1; });
