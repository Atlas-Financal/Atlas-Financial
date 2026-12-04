'use strict';

const assert = require('node:assert/strict');
const { date } = require('./household');

// The sample supplies the sending debits. A generic bank description and
// a pending receiving leg do not establish an owned destination (Rule 17).
function unprovedTopupControl({ seed, day, events, baseline }, view) {
  assert.equal(events.length, 1, 'isolated transfer with no earlier linked pair');
  const [event] = events;
  assert.ok(['topup-late', 'topup-pending'].includes(event.habit));
  const visible = event.rows.filter(row => row.sync <= day && (row.until == null || row.until > day));
  const debits = visible.filter(row => !row.pending && row.key === 'bills' && row.cents > 0);
  assert.ok(debits.length > 0 && debits.length === event.transfers.length, 'every outgoing debit posted');
  assert.ok(debits.every(row => /TFR-TO INVENTED$/.test(row.raw?.original_name || row.payee)),
    'generic outgoing descriptions');
  const receipts = visible.filter(row => row.key === 'weekly' && row.cents < 0);
  assert.ok(receipts.every(row => row.pending), 'no posted receiving leg');
  assert.equal(receipts.length, event.habit === 'topup-late' ? 0 : debits.length, 'receipt visibility');
  assert.ok(baseline.qualified && view.qualified && view.sourceDay === day && view.publishedAsOf === date(day));
  assert.equal(baseline.sourceDay, day);
  for (const field of ['bad', 'billsEnd', 'income', 'spending']) {
    assert.ok(Number.isSafeInteger(baseline.amounts[field]), 'numeric comparison for ' + field);
  }

  const expectedHolds = debits.map(row => [row.id, row.cents]).sort(([a], [b]) => a - b);
  const ids = new Set(debits.map(row => row.id));
  const actualHolds = view.unassignedCashRows.filter(row => ids.has(row.id))
    .map(row => [row.id, row.cents]).sort(([a], [b]) => a - b);
  assert.deepEqual(actualHolds, expectedHolds, 'count each unassigned outgoing debit in Other once');
  const total = debits.reduce((sum, row) => sum + row.cents, 0);
  assert.equal(view.held, baseline.held, 'there is no second held deduction');
  assert.equal(view.amounts.bad, baseline.amounts.bad - total, 'deduct the held debits once');
  assert.equal(view.amounts.billsEnd, null, 'withhold the Bills close');
  assert.ok(view.tileIssues.includes('unpaired-bills-transfer'));
  assert.equal(view.amounts.income, baseline.amounts.income, 'no new income');
  assert.equal(view.amounts.spending, baseline.amounts.spending + total, 'Other Spending includes the debits once');
  return { seed, panel: event.habit, asOf: view.publishedAsOf, holds: actualHolds,
    deduction: total, billsEnd: view.amounts.billsEnd };
}

module.exports = { unprovedTopupControl };
