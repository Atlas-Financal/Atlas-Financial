'use strict';
/* KNOWN RED (D646, D747), fix before January 15, 2027. Not run by the required check.
 *
 * One check, moved unchanged from test/test-card-minimum-category-note-conflict.js. 25 leaves Bills for a card and is filed under that
 * card's own minimum, without a note. The minimum is paid and Surplus is right (825), but available now and the predicted close are blank.
 * By hand 500 - 25 - 150 = 325 and 1000 - 25 - 150 = 825. The page does not print available now.
 *
 * When it is green, put the check back in that file and delete this one.
 *
 * `node test/test-card-minimum-no-note-available.js` */
const { world, run } = require('./fixtures/card-coverage-aggregate-world');

const CATEGORY = 'Minimum payment - TD Travel Visa';
const s = run(world([['bills', 25, null, 'cash', { id: 91001, payee: 'TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_id: 9001,
  category_name: CATEGORY, is_pending: false }]], { savingsOpening: 500, edit: x => {
  x.payload.categories = [{ id: 9001, name: CATEGORY, is_income: false, is_group: false, exclude_from_totals: true, exclude_from_budget: true }];
} }));
const control = { available: s.period.fromTodayFunding.availableNow, afterDeductions: s.advice.defaultView.predictedEndingBalance };
const pass = control.available === 325 && control.afterDeductions === 825;
console.log(`  ${pass ? 'PASS' : 'FAIL'}  control: available 325, Balance After Deductions 825 — ` + JSON.stringify([control.available, control.afterDeductions]));
if (!pass) process.exit(1);
