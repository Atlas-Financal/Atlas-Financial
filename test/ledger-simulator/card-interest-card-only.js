'use strict';

const assert = require('node:assert/strict');
const { world } = require('./household');
const { observation } = require('./replay');
const F = require('../../public/forecast');

// Ruling D221: a qualifying interest charge on a pay-down-only manual card (no feed) counts once, on that card only. It is not
// in the Budget pot: no addition to the Budget hold and no Budget category line (an Other Spending line with no target made
// Surplus read To confirm). It lowers Surplus once, by its full amount. An unexpected purchase there is in the pot, counted once.
// Every figure is an invented literal in cents, written from the invented household, not read back from Forecast.
// Amendment 3.8 (one card, one hold; it replaced the OD-088 part that held the minimum beside the purchase):
// the day-0 groceries (2.11 on the card, 2.12 on the second card) are already inside the household hold, so each card holds the larger of
// its purchases and its minimum, never both. Surplus is pay 2,314.42 − kiln 65.76 − bell 13.14 − (card minimum 34.37 − 2.11) − (second
// minimum 11.03 − 2.12) − line minimum 80.90 − hold 481.39 = 1,632.06 (the two groceries' 4.23 are not held twice).
// Amendment 3.7: the Budget deduction is max(total budgeted, total spent). Total spent here is far below the
// 481.39 total budgeted, so the full 481.39 is held and a further 12.34 of spending is absorbed in the pot.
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
  // 2,314.42 − 65.76 − 13.14 − 32.26 − 8.91 − 80.90 − 481.39 = 1,632.06 (3.8).
  assert.equal(dollars(control.summary.surplus.amount), 163206, 'control: Surplus');

  // The interest row: the Budget hold and its categories are exactly the control's. Its Surplus is read last.
  const interest = await read([INTEREST]);
  assert.equal(dollars(interest.view.budgetHold), 48139, 'interest: Budget hold is unchanged');
  assert.deepEqual(categories(interest), categories(control), 'interest: no Budget category or line appears for it');
  // Other Spending may be listed to name the household's unmapped Lunch Money categories (OD-091); with the interest row it
  // still holds nothing, plans nothing and adds nothing to Surplus, exactly as the control's does.
  const otherLine = interest.view.householdBudget.find(row => row.id === 'other-spending');
  assert.ok(!otherLine || (otherLine.spent === 0 && otherLine.hold === 0 && otherLine.planned === null),
    'interest: no Other Spending spending, hold or target');
  assert.equal(dollars(interest.view.billsAccountPeriodBalance.amount), dollars(control.view.billsAccountPeriodBalance.amount),
    'interest: the planned Bills close is not reduced by it');
  assert.deepEqual(interest.advice.cardPurchaseCoverage.issues, [], 'interest: card coverage stays ready');
  assert.equal(interest.advice.cardPurchaseCoverage.unconfirmedCards, undefined, 'interest: it is not unexpected activity on the card');

  // Control: the same amount as an ordinary purchase on the same card still reaches the Budget as before.
  const purchase = await read([PURCHASE]);
  // 3.7 one pot: the 12.34 is spending inside the unused 481.39 budget, so the held total does not rise.
  assert.equal(dollars(purchase.view.budgetHold), 48139, 'purchase: Budget hold is the full budget, the 12.34 sits inside it (3.7)');
  assert.deepEqual(categories(purchase).find(([id]) => id === 'other-spending'), ['other-spending', 1234], 'purchase: its Budget line is unchanged');

  // Ruling D221: interest on a card without a feed is not in the Budget pot. It counts once, on that card, and lowers
  // Surplus by its full amount: 1,632.06 − 12.34 = 1,619.72. Amendment 3.7 covers Budget rows only, so an unexpected purchase
  // on that card is in the one pot: the 12.34 sits inside the unused 481.39 and Surplus stays 1,632.06 (hand values). Placed
  // last so it hides nothing.
  assert.equal(dollars(interest.summary.surplus.amount), 161972, 'interest: Surplus falls by the full 1234, counted once on its card (D221)');
  assert.equal(dollars(purchase.summary.surplus.amount), 163206, 'purchase: Surplus is unchanged, the invented 1234 is inside the one pot (3.7)');
}

module.exports = { proveCardInterestStaysOnTheCard };
