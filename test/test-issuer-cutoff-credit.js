'use strict';

const assert = require('node:assert/strict');
const { observeStatement, activeView } = require('./fixtures/issuer-cutoff-credit-world');

// A 24 minimum after two posted payments. Only payments after the issuer
// reading can reduce that minimum. The other card has its own 19 less 9.
const cases = [
  ['2026-09-18', 0],
  ['2026-09-19', 8],
  ['2026-09-21', 24]
];

function figures(line) {
  return [line.paidBack.amount, line.stillToPayBack.amount, line.minimumCovered.value, line.targetCovered.value];
}

const actual = cases.map(([cutoff, expectedDue]) => {
  const view = activeView(observeStatement(cutoff));
  const line = id => view.stackSummary.credit.lines.find(row => row.id === id);
  assert.deepEqual(figures(line('cashback')), [9, 10, false, false], cutoff + ': other card');
  assert.equal(view.bills.find(row => row.id === 'travel').remaining, expectedDue, cutoff + ': Bills');
  return figures(line('travelvisa'));
});

assert.deepEqual(actual, cases.map(([, due]) => [33, due, due === 0, due === 0]),
  'Credit retains gross payments and gives the remaining issuer minimum its own coverage');

const lineFor = (...args) => activeView(observeStatement(...args)).stackSummary.credit.lines.find(line => line.id === 'travelvisa');
assert.deepEqual(figures(lineFor(null)), [33, 0, true, true], 'ordinary minimum without an issuer cutoff');
assert.deepEqual(figures(lineFor('2026-09-21', [['card', 70, '2026-09-20', 'purchase']])),
  [33, 37, false, false], 'all gross payments still count toward purchases when purchases set the target');

const split = lineFor('2026-09-21', [], example => { example.payload.transactions[3].date = '2026-09-22'; });
assert.deepEqual(figures(split), [33, 24, false, false], 'the receipt posts later, but the issuer cutoff reads the debit date');

// The pending payment may advance Credit once. It cannot settle the Bills row.
for (const [day, due] of [['2026-09-21', 24], ['2026-09-22', 0]]) {
  const pending = ['bills', 24, day, 'cash', { is_pending: true, payee: 'AB123 TFR-TO C/C',
    original_name: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa' }];
  const view = activeView(observeStatement('2026-09-21', [pending]));
  const card = view.stackSummary.credit.lines.find(line => line.id === 'travelvisa');
  assert.deepEqual(figures(card), [57, due, false, due === 0], 'pending debit on ' + day);
  assert.equal(card.paidBack.trust, 'estimated');
  assert.equal(view.bills.find(bill => bill.id === 'travel').remaining, 24);
}

const unqualified = lineFor('2026-09-21', [], example => { delete example.data.plan.cardPurchaseCoverage; });
assert.deepEqual(figures(unqualified), [33, null, 'unknown', 'unknown'], 'missing settlement evidence withholds coverage');

// The other order (the second statement read on 2026-09-18, 24 still owed) is a known red: test-issuer-cutoff-two-statements.js.
for (const [secondCutoff, remaining] of [['2026-09-21', 29]]) {
  const card = lineFor('2026-09-21', [], example => {
    const first = example.data.plan.obligations[0];
    const due = '2026-09-24';
    example.data.plan.obligations.push({ ...first, id: 'second-statement', date: due, amount: 5,
      statementOccurrences: [{ ...first.statementOccurrences[0], scheduledDate: due, dueDate: due,
        minimum: 5, paymentsReflectedThrough: secondCutoff }] });
  });
  assert.deepEqual(figures(card), [33, remaining, false, false], 'each occurrence retains its own cutoff and allocation');
}
