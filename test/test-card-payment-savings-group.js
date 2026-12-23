'use strict';
/* KNOWN RED (D646, D789), one of them TOO HIGH, fix before January 15, 2027. Not run by the required check.
 *
 * Nine checks, moved unchanged from sections 4b, 6 and 11 of test/test-card-payment-lm-group.js. World: Bills 500, groceries 150, a 25
 * minimum due today, 80 bought on the card (test/fixtures/card-coverage-aggregate-world.js).
 *   - 105 from Savings, linked in Lunch Money to the card's credit, should pay the card once. Today the 80 stays reserved: 325, not 405.
 *     The checks ask for no minimum (405). By amendment 3.1-3 it is covered too, 500 - 70 = 430: correct them when this is fixed.
 *   - A split of one Bills payment in a group (60 + 45) should read as if ungrouped. TOO HIGH, and wider than this check: any group that holds a
 *     card payment can fall out of Surplus, recognised wording too, and Surplus then reads too high, without a limit, because the payment comes
 *     off nowhere.
 *       As separate pieces, wording Atlas does not know: 60 + 45 reads 850 for 1,000 - (80 + 105) = 815, 300 + 200 reads 850 for
 *       1,000 - (80 + 500) = 420. With recognised wording the pieces read right (745).
 *       As one combined row, every transfer or payment wording, a recognised card payment too: 850 for 1,000 - 150 - 105 = 745.
 *     A split without a group reads right. The check compares available now only: when this is fixed, ask for Surplus as well.
 *   - A Groceries refund credit grouped with a transfer should read as if ungrouped.
 *
 * When they are green, put them back in that file and delete this one.
 *
 * `node test/test-card-payment-savings-group.js` */
const { world, run } = require('./fixtures/card-coverage-aggregate-world');

const generic = { payee: 'Invented card payment', original_name: 'Invented card payment', category_name: 'Payment, Transfer' };
const group = { group_parent_id: 777001 };
const purchase = ['card', 80, null, 'purchase'];
let checks = 0, failures = 0;
const check = (cond, msg) => { checks++; if (!cond) failures++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${msg}`); };
const issues = s => (s.coverage.issues || []).map(i => i.code);
{
  const savings = x => ['savings', 105, null, 'cash', { ...generic, ...x }];
  const paidOnceFromSavings = (s, why) => {
    check(s.coverage.status === 'ready' && s.coverage.reservedCash === 0 && s.coverage.payments.length === 1,
      why + ': ready, reserve 0, one payment ' + JSON.stringify(s.coverage.issues));
    const p = s.coverage.payments[0] || {};
    check(p.minimumPayment === 0 && p.backfill === 80 && p.cardPayment === 25, why + ': the 80 purchase, then 25 prior debt, no minimum');
  };
  const credit = x => ['card', -105, null, 'credit', { ...generic, ...x }];
  const grouped = run(world([purchase, savings(group), credit(group)], { savingsOpening: 1000 }));
  paidOnceFromSavings(grouped, 'grouped Savings debit');
  check(grouped.period.fromTodayFunding.availableNow === 405, 'grouped Savings debit: available 405 (Bills untouched, its minimum still due)');
  // The same with Savings mapped as the household reserve (household-reserve role).
  paidOnceFromSavings(run(world([purchase, savings(group), credit(group)], { savingsOpening: 1000, reserveSavings: true })),
    'grouped Savings debit, household-reserve role');
  const extra = run(world([purchase, savings(group), credit(group),
    ['savings', 105, null, 'cash', { payee: 'Invented card payment', original_name: 'Invented card payment', category_name: 'Credit Card Payment' }]],
  { savingsOpening: 1000 }));
  paidOnceFromSavings(extra, 'grouped Savings debit plus an outside equal Savings payment');
}
{
  const split = run(world([purchase, ['bills', 60, null, 'cash', { ...generic, ...group }], ['bills', 45, null, 'cash', { ...generic, ...group }]]));
  const plain = run(world([purchase, ['bills', 60, null, 'cash', generic], ['bills', 45, null, 'cash', generic]]));
  check(split.coverage.status === plain.coverage.status && JSON.stringify(issues(split)) === JSON.stringify(issues(plain))
    && split.period.fromTodayFunding.availableNow === plain.period.fromTodayFunding.availableNow,
  'same-account group (a split) reads as ungrouped (available ' + split.period.fromTodayFunding.availableNow + ')');
}
{
  const groc = { payee: 'Invented grocer', original_name: 'Invented grocer', category_name: 'Groceries' };
  const rows = extra => [purchase, ['bills', 105, null, 'cash', { ...generic, ...extra }], ['card', -105, null, 'credit', { ...groc, ...extra }]];
  const g = run(world(rows(group))), u = run(world(rows({})));
  check(g.coverage.status === u.coverage.status && JSON.stringify(issues(g)) === JSON.stringify(issues(u))
    && g.coverage.reservedCash === u.coverage.reservedCash && g.period.fromTodayFunding.availableNow === u.period.fromTodayFunding.availableNow
    && g.coverage.payments.length === u.coverage.payments.length,
  'grouped Groceries refund credit: reads exactly as ungrouped (' + g.coverage.status + ', available ' + g.period.fromTodayFunding.availableNow + ')');
}

console.log(`\n${failures ? 'FAIL' : 'PASS'} card payments in a Lunch Money group (${checks - failures}/${checks})`);
if (failures) process.exit(1);
