'use strict';
// #2001: a standalone payer-side group parent is not a payment in either
// published view. An invented posted Bills debit carries a card-specific
// payment payee and a matching destination note, and the provider marks it
// a group parent with no child rows and supplies no card-side receipt. The
// Credit paying-side reader declines that row as payment evidence
// (ForecastCardPeriod: a group parent is an evidence conflict), so Balance
// After Deductions must decline it too: the payee-identified pay-down
// shortcut applies the same standalone-group-parent rule before either
// figure is published. Genuine ungrouped payee-identified payments and
// separately proved two-child payment groups still count in both views.
// Invented figures only; every expected figure is written from the rule.
//
// World (test/fixtures/card-coverage-aggregate-world.js): MBNA is a
// pay-down-only manual card with a 25 minimum due on the as-of; Bills 500.
const assert = require('node:assert/strict');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');

const mbna = (rows, extra = {}) => world(rows, { card: 'mbna', payDownOnly: ['mbna', 'triangle'], ...extra });
let checks = 0;
const check = (cond, msg) => { assert.ok(cond, msg); checks++; };
const paidBack = s => s.period.stackSummary.credit.lines.find(l => l.id === 'mbna').paidBack.amount;
const beyondTerm = s => s.period.predictedEndingBalanceTerms
  && s.period.predictedEndingBalanceTerms.manualCardPaymentBeyondMinimum;
const minimum = s => s.coverage.minimumCoverage.map(m => [m.due, m.covered, m.status]);
const countedNowhere = (s, why) => {
  check(s.coverage.status === 'ready', why + ': coverage ready ' + JSON.stringify(s.coverage.issues));
  check(s.coverage.payments.length === 0, why + ': no payment counted by the deduction walk');
  check(s.coverage.payDownBeyondMinimum.length === 0, why + ': nothing assigned to older card debt');
  check(beyondTerm(s) === undefined, why + ': no manualCardPaymentBeyondMinimum term in Balance After Deductions');
  check(JSON.stringify(minimum(s)) === '[[25,0,"to-confirm"]]', why + ': the 25 minimum stays unpaid (got '
    + JSON.stringify(minimum(s)) + ')');
  check(paidBack(s) === 0, why + ': Credit Paid back agrees at 0 (got ' + paidBack(s) + ')');
};

// 1. The issue case: a $10 standalone group-parent Bills debit with the
// card's payment payee and a matching note, no children, no card receipt.
countedNowhere(run(mbna([['bills', 10, null, 'cash', { id: 9500, payee: 'MBNA PAYMENT',
  category_name: 'DEBT&PAYMENTS', notes: 'card payment: MBNA', is_group_parent: true }]])),
  'standalone group parent, $10');

// 2. The same row at $35: above the minimum, so before the fix the excess
// $10 was published as paid to older card debt while Credit showed $0.
countedNowhere(run(mbna([['bills', 35, null, 'cash', { id: 9501, payee: 'MBNA PAYMENT',
  category_name: 'DEBT&PAYMENTS', notes: 'card payment: MBNA', is_group_parent: true }]])),
  'standalone group parent, $35');

// 3. The same row from Savings (household reserve): the shortcut serves
// reserve debits too, and the rule binds there identically.
countedNowhere(run(world([['savings', 25, null, 'cash', { id: 9502, payee: 'MBNA PAYMENT',
  category_name: 'DEBT&PAYMENTS', notes: 'card payment: MBNA', is_group_parent: true }]],
  { card: 'mbna', payDownOnly: ['mbna', 'triangle'], reserveSavings: true, savingsOpening: 1000 })),
  'standalone group parent from Savings, $25');

// 4. Control A: the same $35 debit ungrouped is a genuine payee-identified
// payment and counts in both views: the 25 minimum first, then $10 to
// older debt, and Credit Paid back $35.
{
  const s = run(mbna([['bills', 35, null, 'cash', { payee: 'MBNA PAYMENT',
    category_name: 'DEBT&PAYMENTS', notes: 'card payment: MBNA' }]]));
  const why = 'ungrouped payee-identified payment, $35';
  check(s.coverage.status === 'ready', why + ': coverage ready');
  check(s.coverage.payments.length === 1, why + ': one payment counted');
  const p = s.coverage.payments[0] || {};
  check(p.minimumPayment === 25 && p.cardPayment === 10 && p.otherPurpose === 'prior-debt',
    why + ': minimum 25 first, then 10 to older debt');
  check(s.coverage.payDownBeyondMinimum.length === 1 && s.coverage.payDownBeyondMinimum[0].amount === 10,
    why + ': $10 published as paid to older card debt');
  check(beyondTerm(s) === 10, why + ': Balance After Deductions deducts the $10 beyond the minimum');
  check(JSON.stringify(minimum(s)) === '[[25,25,"covered-by-payment"]]', why + ': the minimum is covered');
  check(paidBack(s) === 35, why + ': Credit Paid back agrees at 35 (got ' + paidBack(s) + ')');
}

// 5. Control B: a separately proved two-child payment group (its cash child
// carries the destination note) still counts in both views.
{
  const s = run(mbna([
    ['card', 0, null, 'credit', { id: 9400, is_group_parent: true }],
    ['bills', 25, null, 'cash', { id: 9401, parent_id: 9400, category_name: 'Transfer', notes: 'card payment: MBNA' }],
    ['card', -25, null, 'credit', { id: 9402, parent_id: 9400, category_name: 'Transfer' }],
  ]));
  const why = 'two-child payment group, $25';
  check(s.coverage.status === 'ready', why + ': coverage ready ' + JSON.stringify(s.coverage.issues));
  check(s.coverage.payments.length === 1, why + ': one payment counted');
  check(JSON.stringify(minimum(s)) === '[[25,25,"covered-by-payment"]]', why + ': the minimum is covered');
  check(paidBack(s) === 25, why + ': Credit Paid back agrees at 25 (got ' + paidBack(s) + ')');
}

console.log(`  PASS  a standalone payer-side group parent counts as a payment in neither published view (${checks} checks)`);
