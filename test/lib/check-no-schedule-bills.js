'use strict';

const { isDeepStrictEqual } = require('node:util');

// A fallback may describe the date evidence of a linked bill. All other
// fields, unlinked rows and the caller's canonical input retain their values.
function checkNoScheduleBills(ok, before, canonical, served, report) {
  ok(isDeepStrictEqual(canonical, before), 'canonical bill rows are unchanged');
  ok(!report.recurringBillSchedules?.some(schedule => schedule.billId),
    'this comparison covers bills without a reviewed schedule');
  const fromById = new Map((report.recurringBillDateFallbacks || []).map(row => [row.billId, row.fallbackFrom]));
  const expected = before.map(bill => {
    if (!fromById.has(bill.id)) return bill;
    const history = { from: fromById.get(bill.id) };
    for (const field of ['frequency', 'day', 'month', 'anchor']) {
      if (Object.hasOwn(bill, field)) history[field] = bill[field];
    }
    history.dateConfidence = bill.dateConfidence === 'confirmed' ? 'confirmed' : 'estimated';
    return { ...bill, dateConfidence: 'estimated', dateFallbackFrom: fromById.get(bill.id), timingBefore: bill.timingBefore || history };
  });
  ok(isDeepStrictEqual(served, expected),
    'served bill rows preserve every field except the expected fallback date evidence');
}

module.exports = { checkNoScheduleBills };
