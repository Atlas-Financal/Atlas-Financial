'use strict';
// The annual fee keeps Forecast funding protection. Stack list eligibility is covered by test-stack-savings-summary.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const travelVisaFixture = require('./fixtures/travel-visa-annual-fee-data');
const FEE_ID = 'travelvisa-annual-fee-2027', FEE_KEY = 'yearly-bill:' + FEE_ID;

// ---- Forecast: what is published for the fee (real run, invented ledger) ----
{
  const { input } = travelVisaFixture('ready');
  const published = F.savingsDailyFunding(input.plan, input.debts, input.asOf, input.opts);
  assert.equal(published.status, 'ready', 'forecast: the fixture publication is ready');
  const feeRow = published.rows.find(r => r.key === FEE_KEY);
  assert.ok(feeRow, 'forecast: the fee funding row is published (reserve protection intact)');
  assert.equal(feeRow.needed, 149, 'forecast: the fee row publishes the 149 cost');
  assert.equal(feeRow.saved, 0, 'forecast: nothing is backed against the fee yet');
  assert.deepEqual([feeRow.trust, feeRow.neededTrust, feeRow.savedTrust, feeRow.thisPeriodTrust],
    ['estimated', 'estimated', 'estimated', 'estimated'], 'forecast: the fee row keeps its estimated trust');
  const feeItems = [...published.backing.items, ...published.unresolved]
    .filter(i => i.source === 'yearly-card-paid-bill' && i.id === FEE_ID);
  assert.equal(feeItems.length, 1, 'forecast: the fee backing item is published once, by source and id');
  assert.equal(feeItems[0].date, '2027-10-06', 'forecast: the fee date is the planning date');
  assert.equal(feeItems[0].needed, 149);
  assert.equal(feeItems[0].trust, 'estimated', 'forecast: the fee keeps its published trust');
  assert.deepEqual(feeRow.members, [feeItems[0].key], 'forecast: the row is backed by that one item');
  // The control rows are published beside it, unchanged by the fee.
  assert.ok(published.rows.some(r => r.key === 'yearly-bill:home-cost'), 'forecast: the control yearly bill is published');

  const none = travelVisaFixture('no-fee').input;
  const without = F.savingsDailyFunding(none.plan, none.debts, none.asOf, none.opts);
  assert.ok(!without.rows.some(r => r.key === FEE_KEY) && !without.backing.items.some(i => i.id === FEE_ID),
    'forecast: with no fee bill in the plan nothing is published for it');

}
console.log('PASS annual fee funding is published and omitted when the bill is absent');
