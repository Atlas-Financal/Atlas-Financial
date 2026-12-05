'use strict';

const assert = require('node:assert/strict');
const { world } = require('./household');
const { observation } = require('./replay');
const F = require('../../public/forecast');

// Owner rule (LEAD 15 on #2126, Grok Bot ledger facts): a qualifying interest charge on a pay-down-only manual card counts on
// that card only. The card's payment already carries it, so it must not also be Budget spending: no addition to the Budget
// hold, no Budget category line (an Other Spending line with no target made Surplus read To confirm), Surplus unchanged.
// Every figure is an invented literal in cents, written from the invented household, not read back from Forecast.
// OD-088: the day-0 groceries (2.11 on the card, 2.12 on the second card) sit inside the household hold and do not
// cancel the unpaid minimums. Surplus is pay 2,314.42 − kiln 65.76 − bell 13.14 − card minimum 34.37 − second
// minimum 11.03 − line minimum 80.90 − hold 481.39 = 1,627.83. Ruling E had cancelled those two groceries and
// published 1,632.06.
const SEED = 73, DAY = 3;
const INTEREST = { id: 775001, key: 'manual', cents: 1234, payee: 'Interest charged', label: 'Uncategorized' };
const PURCHASE = { id: 775002, key: 'manual', cents: 1234, payee: 'Invented merchant' };

async function read(rows) {
  const shaped = rows.map(row => ({ ...row, when: DAY, sync: DAY }));
  const event = { start: DAY, rows: shaped, entries: shaped.map(({ id, key, cents }) => ({ id, key, cents, day: DAY })) };
  const observed = await observation(SEED, DAY, [event], undefined, world(SEED, DAY, [event]));
  assert.ok(observed.qualified, 'the invented reading qualifies');
  const data = observed.data;
  const opts = F.budgetRecommendInputs(data, { periods: [], settlementEvidence: null });
  const advice = F.recommend(data.plan, data.meta.asOf, opts);
  const view = advice.payPeriodViews.find(period => period.role === 'active');
  return { advice, view, summary: view.stackSummary };
}
const dollars = value => Math.round(value * 100);
const categories = state => state.view.householdBudget.map(row => [row.id, dollars(row.spent)]);

async function proveCardInterestStaysOnTheCard() {
  const control = await read([]);
  assert.equal(dollars(control.view.budgetHold), 48139, 'control: Budget hold');
  // 2,314.42 − 65.76 − 13.14 − 34.37 − 11.03 − 80.90 − 481.39 = 1,627.83.
  assert.equal(dollars(control.summary.surplus.amount), 162783, 'control: Surplus');

  // The interest row: the Budget hold, its categories and Surplus are exactly the control's.
  const interest = await read([INTEREST]);
  assert.equal(dollars(interest.view.budgetHold), 48139, 'interest: Budget hold is unchanged');
  assert.deepEqual(categories(interest), categories(control), 'interest: no Budget category or line appears for it');
  // Other Spending may be listed to name the household's unmapped Lunch Money categories (OD-091); with the interest row it
  // still holds nothing, plans nothing and adds nothing to Surplus, exactly as the control's does.
  const otherLine = interest.view.householdBudget.find(row => row.id === 'other-spending');
  assert.ok(!otherLine || (otherLine.spent === 0 && otherLine.hold === 0 && otherLine.planned === null),
    'interest: no Other Spending spending, hold or target');
  assert.equal(dollars(interest.summary.surplus.amount), 162783, 'interest: Surplus publishes unchanged');
  assert.equal(dollars(interest.view.billsAccountPeriodBalance.amount), dollars(control.view.billsAccountPeriodBalance.amount),
    'interest: the planned Bills close is not reduced by it');
  assert.deepEqual(interest.advice.cardPurchaseCoverage.issues, [], 'interest: card coverage stays ready');
  assert.equal(interest.advice.cardPurchaseCoverage.unconfirmedCards, undefined, 'interest: it is not unexpected activity on the card');

  // Control: the same amount as an ordinary purchase on the same card still reaches the Budget as before.
  const purchase = await read([PURCHASE]);
  assert.equal(dollars(purchase.view.budgetHold), 49373, 'purchase: Budget hold still includes it (48139 plus the invented 1234)');
  assert.deepEqual(categories(purchase).find(([id]) => id === 'other-spending'), ['other-spending', 1234], 'purchase: its Budget line is unchanged');
  // The manual card has no minimum. The 12.34 is extra budget spending: 1,627.83 − 12.34 = 1,615.49.
  assert.equal(dollars(purchase.summary.surplus.amount), 161549, 'purchase: Surplus falls by the invented 1234');
}

module.exports = { proveCardInterestStaysOnTheCard };
