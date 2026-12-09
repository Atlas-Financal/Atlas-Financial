'use strict';
// Lead (#2307): the instruction label on an all-finished cohort. Invented fixture savings-after-date-tally (both goals dated before
// today). Nothing may become actionable: no proposal, no contribution or transfer, no permission, funding timeline held.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const F = require('../public/forecast');
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/figures-inputs/savings-after-date-tally.json'), 'utf8'));
test('an all-finished cohort leaves nothing actionable and the funding timeline held', () => {
  const { plan } = fixture.data, asOf = F.budgetAsOf(fixture.data), opts = F.budgetRecommendInputs(fixture.data, fixture.periods);
  const advice = F.recommend(plan, asOf, opts), daily = F.savingsDailyFunding(plan, [], asOf, opts);
  assert.deepEqual(daily.backing.items.map(item => [item.id, item.needed, item.saved, item.finished === true]), [['near', 0, 0, true], ['far', 0, 0, true]],
    'both goals are finished: no claim, no share');
  assert.equal(daily.status, 'unavailable', 'the daily funding stays held (unpaid past requirements stay protected)');
  assert.equal(advice.savingsFunding.timeline.status, 'unavailable', 'and so does the timeline');
  assert.ok(!daily.contributions && !daily.transfers, 'no contribution or transfer is proposed');
  assert.deepEqual([daily.actionPermission, daily.moneyMovementPermission], ['not-granted', 'not-granted']);
  assert.equal(advice.savingsInventory.incrementalInstructions, 'withheld',
    'the label stays withheld: nothing is backed, so there is no funding proposal to be eligible for');
});
