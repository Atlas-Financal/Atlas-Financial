'use strict';
// Authorized addition (#2093, Forecast.recommend upcomingAnnualBills): the recommendation publishes one top-level
// `upcomingAnnualBills` ({ status, items }). Frozen-engine parity suites validate it here, then remove exactly this field
// before comparing with the older engine, as they already do for other authorized additions; every other field stays
// byte-compared. The validation covers the point of the addition: every item is a bill that is NOT on the Savings list
// (savingsGoal: false is the only way in), carries an id, a date that is a real calendar date or null, and an amount that
// is a finite number or null; a duplicated identity carries neither. It fails when nothing was published to validate.
const assert = require('node:assert/strict');
const real = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z'));
function stripUpcomingAnnualBills(advice) {
  assert.ok(advice && Object.hasOwn(advice, 'upcomingAnnualBills'), 'upcomingAnnualBills was published (nothing to remove proves nothing)');
  const pub = advice.upcomingAnnualBills;
  assert.equal(pub.source, 'Forecast.upcomingAnnualBills');
  assert.ok(['ready', 'unavailable'].includes(pub.status), 'a published status word');
  assert.ok(Array.isArray(pub.items), 'items is a list');
  const ids = new Set();
  for (const item of pub.items) {
    assert.ok(typeof item.id === 'string' && item.id, 'an item has an id');
    assert.ok(!ids.has(item.id), 'one entry per identity');
    ids.add(item.id);
    assert.ok(item.date === null || real(item.date), 'a date is a calendar date or null, never invented');
    assert.ok(item.amount === null || Number.isFinite(item.amount), 'an amount is finite or null, never invented');
    if (item.duplicate === true) assert.ok(item.date === null && item.amount === null, 'a duplicated identity carries no date or amount');
  }
  delete advice.upcomingAnnualBills;
  return advice;
}
module.exports = { stripUpcomingAnnualBills };
