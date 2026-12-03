'use strict';

const assert = require('node:assert/strict');
const { world } = require('./household');
const { observation, publish } = require('./replay');

// Owner direction (Dale, #821, 2026-12-01): a payment onto a pay-down-only
// card is counted when it shows up, expected or not. The invented manual card
// receives a posted payment whose note names the card and Bills; its Bills
// debit carries no note. A new purchase on that card is still unexpected.
const SEED = 73, DAY = 3, CENTS = 4321;
const UNEXPECTED = 'coverage-pay-down-card-activity-unexpected';

async function read(rows) {
  const shaped = rows.map(row => ({ ...row, when: DAY, sync: DAY }));
  const event = { start: DAY, rows: shaped, entries: shaped.map(({ id, key, cents }) => ({ id, key, cents, day: DAY })) };
  const result = publish(await observation(SEED, DAY, [event], undefined, world(SEED, DAY, [event])));
  assert.ok(result.view.qualified && !result.view.retained, 'the invented reading qualifies');
  return result.view;
}

async function provePayDownCardReceipt() {
  const debit = { id: 772001, key: 'bills', cents: CENTS, payee: 'ZZ123 TFR-TO C/C', label: 'Payment, Transfer' };
  const receipt = { id: 772002, key: 'manual', cents: -CENTS, payee: 'PAYMENT RECEIVED', label: 'Payment, Transfer',
    notes: 'card payment: MBNA; from Bills' };
  const paid = await read([debit, receipt]);
  assert.ok(!paid.coverageIssues.includes(UNEXPECTED), 'a receipt is not unexpected: ' + paid.coverageIssues);
  assert.deepEqual(paid.coverageIssues, [], 'card coverage is ready');
  for (const field of ['bad', 'surplus', 'billsEnd']) assert.notEqual(paid.amounts[field], null, field + ' publishes');
  // The receipt counts exactly as the established payee-identified payment
  // does, and that payment seen on both sides counts once.
  const named = { ...debit, payee: 'ZZ123 MBNA PAYMENT' };
  const byPayee = await read([named]), both = await read([named, receipt]);
  assert.deepEqual([paid.coverageIssues, both.coverageIssues], [byPayee.coverageIssues, byPayee.coverageIssues]);
  assert.deepEqual(paid.amounts, byPayee.amounts, 'receipt pairing matches the payee-identified payment');
  assert.deepEqual(both.amounts, byPayee.amounts, 'one payment seen on both sides counts once');

  const purchase = { id: 772003, key: 'manual', cents: 1234, payee: 'Invented grocer', label: 'Groceries' };
  const spent = await read([debit, receipt, purchase]);
  assert.ok(spent.coverageIssues.includes(UNEXPECTED), 'new spending on the card is still unexpected');
  // Never blank: that one card is To confirm, and the Bills close and the rest of the page keep publishing.
  assert.deepEqual(spent.coverageIssues, [UNEXPECTED], 'and only that card is held, not the coverage as a whole');
  assert.notEqual(spent.amounts.billsEnd, null, 'the Bills close still publishes');
  assert.notEqual(spent.amounts.surplus, null, 'and so does Surplus');
}

module.exports = { provePayDownCardReceipt };
