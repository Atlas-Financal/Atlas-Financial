'use strict';
// #2379 (owner, Dale, #821 7551918654): the minimum is what the card issuer's statement sets, month to month. A payment below
// a planned recurring payment amount is not a missed minimum, so it carries nothing into the next period. Invented Ledger
// simulator world, hand-computed: pay periods 09-18..10-01 (A) and 10-02..10-15 (B).
//   Plan for the card: an ended estimated minimum row (last due 2026-09-05); an owner-confirmed recurring payment row, 50 a
//   month on the 1st (first 2026-10-01, last 2026-12-01); a successor estimated minimum row from 2027-01-05. No statement.
//   Ledger: a noted payment of 30 on 2026-09-30 (the day before the recurring date; below the 50) and a noted 8 on 10-03.
//   Before the fix the 20 shortfall rolled into B and was published as the card's minimum (estimated); the 8 paid it down to 12.
//   Expected: B publishes no minimum for the card (nothing due, no carried row, no Credit dropdown figure), and the recurring
//   payment stays a paid-or-planned bill of period A.
// Control: the same shortfall against a recorded statement minimum still carries (that rule is unchanged).
// `node test/test-recurring-payment-shortfall-carries-nothing.js`
const assert = require('node:assert/strict');
const Live = require('../scripts/live-plan');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { loadStackPage } = require('./lib/budget-page-harness');

const note = { notes: 'card payment: Travel Visa' };
// A posted, paired, noted payment: the Bills debit and the card's own receipt (the shape the paying-side figures read).
const pay = (amount, date) => [
  ['bills', amount, date, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', ...note }],
  ['card', -amount, date, 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }],
];
const base = { asOf: '2026-10-06', minimumDate: '2026-09-25' };

function recurringShape(x) {
  const first = x.data.plan.obligations[0];
  Object.assign(first, { id: 'travel', frequency: 'monthly', day: 5, firstDue: '2026-08-05', lastDue: '2026-09-05',
    amount: 20, confidence: 'estimated', date: undefined });
  x.data.plan.obligations.push(
    { ...first, id: 'travel-recurring', frequency: 'monthly', day: 1, firstDue: '2026-10-01', lastDue: '2026-12-01',
      amount: 50, confidence: 'confirmed', label: 'Invented recurring payment' },
    { ...first, id: 'travel-next', frequency: 'monthly', day: 5, firstDue: '2027-01-05', lastDue: undefined, amount: 20,
      confidence: 'estimated', label: 'Invented successor minimum' });
}
const withStatement = x => {
  const first = x.data.plan.obligations[0];
  Object.assign(first, { frequency: 'once', date: '2026-09-25', day: undefined, firstDue: undefined, lastDue: undefined, amount: 25, confidence: 'estimated' });
  first.statementOccurrences = [{ scheduledDate: '2026-09-25', dueDate: '2026-09-25', minimum: 25, currency: 'cad', confidence: 'confirmed' }];
};

async function read(rows, edit) {
  const input = world(rows, { ...base, edit });
  const observed = Live.fromObservation(input);
  const page = await loadStackPage({ data: observed.data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(row => row.role === 'active');
  const html = page.sandbox.StackWaterfall.html(ctx, { creditOpen: true });
  return { page, view, html, id: input.cardId,
    carried: (view.bills || []).filter(row => row.carriedRemainder),
    line: view.stackSummary.credit.lines.find(row => row.id === input.cardId) };
}

async function main() {
  const rows = [...pay(30, '2026-09-30'), ...pay(8, '2026-10-03')];
  const shape = await read(rows, recurringShape);
  assert.equal(shape.view.start, '2026-10-02');
  assert.equal(shape.carried.length, 0, 'the shortfall against the recurring payment amount is not carried');
  assert.equal(shape.view.stackSummary.bills.cardMinimums.some(row => row.debtId === shape.id), false,
    'the bills split publishes no minimum for the card in period B');
  assert.equal(shape.line.minimum.amount, null);
  // The small noted payment in period B is still paying-side evidence for the card: it keeps its paid-back figure (8) even
  // though no minimum is due, so the carry fix removes the minimum without hiding what was paid. Hand-computed: 8.
  assert.equal(shape.line.paidBack.amount, 8, 'the in-period noted payment keeps its paid-back figure');
  assert.equal(shape.line.paidToward.amount, 8, 'and its paid-toward figure');
  assert.equal(JSON.stringify(shape.line.minimum.reasons), JSON.stringify(['no-minimum-due-in-period']));
  const start = shape.html.indexOf(`data-debt-id="${shape.id}"`);
  const dropdownRow = start < 0 ? '' : shape.html.slice(start, shape.html.indexOf('</li>', start)).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  // Credit dropdown pair (TL-approved wording): the row prints the paid figure over what is due. Hand: 8 paid (asserted above),
  // nothing due in the period = 0, so exactly "$8 / $0"; no minimum figure is invented for the nothing-due card.
  assert.equal(dropdownRow.replace(/^data-debt-id="[^"]*">\s*/, ""), `Invented travelvisa $8 / $0`, 'the Credit dropdown prints the pair paid 8 over nothing due 0: ' + dropdownRow);
  const periodA = shape.page.context().recommendation.payPeriodViews.find(row => row.start === '2026-09-18');
  assert.ok((periodA.bills || []).some(row => row.id === 'travel-recurring' && row.date === '2026-10-01'),
    'the recurring payment stays a bill of period A, on its own date');

  // Control: the same 30-of-50-style shortfall against a recorded statement minimum still carries (25 due, 20 paid).
  const control = await read(pay(20, '2026-09-26'), withStatement);
  assert.equal(control.carried.length, 1, 'a shortfall against a statement minimum still carries');
  assert.equal(control.carried[0].remaining, 5);
  console.log('Recurring payment shortfall carries nothing; a statement shortfall still carries.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
