'use strict';

// #1849 (LEAD 15 ruling on Revised A1): a card payment that returns the card to exactly its stored balance must not
// lower Balance After Deductions or the Stack surplus. The provider then reports a posted balance equal to the stored
// one, the observer records a MATCH and the live plan makes no overlay row. The card-period date gate used to read
// that as "no date evidence", withhold the card's Spent and deduct the full minimum. The live plan's
// stampCardBalanceDates already proves the date of an exact posted-balance MATCH; it now stamps that proof on the
// debt (balanceMatchProven), and the gate accepts only that marker when no overlay row exists.
//
// The simulator's invented household (seed 37) read on Nov 18, inside the Nov 6 – Nov 19 pay period that holds the
// invented card's minimum and one posted $2.11 purchase, through the production observer and live plan:
//
//   - purchases only: the provider balance differs, so an overlay row dates the card (the figures to hold);
//   - the same, plus a posted payment that returns the card to exactly its stored balance: the period figures hold
//     (the fix; on main both drop by the counted purchase);
//   - control: the same payment, but the provider gives the balance no date. The MATCH has no proven date, so the
//     gate still refuses it and the figures fall back, as Revised A1 intends;
//   - control: a marker carried in the saved data is never reused; the same undated reading is still refused;
//   - control: a marker that does not bind to the shown balance, or is dated after the page day, is refused.
//
// Expected figures come from the invented rows (the purchase and the minimum), never from the code under test.
// OD-088: the 2.11 grocery is already in the household budget. It does not cancel the unpaid 34.42 minimum.
// A card-side receipt with no posted paying-side debit does not cancel it either. Ruling E had reduced the
// deduction to 34.42 − 2.11 = 32.31.
const assert = require('node:assert/strict');
const { date, providerId, world } = require('./household');
const { observation } = require('./replay');
const Forecast = require('../../public/forecast');

const SEED = 37;
const DAY = 40; // Nov 18
const CARD = 'travelvisa';
const PURCHASE = 2.11; // the invented card's one posted purchase in the period (Nov 6)
const MINIMUM = 34.42; // the invented card's minimum due Nov 18

async function read({ payment = false, undated = false, carriedMarker = false } = {}) {
  const input = world(SEED, DAY, []);
  const providerCard = input.payload.plaid_accounts.find(row => row.id === providerId('card'));
  const storedCard = input.data.debts.find(row => row.id === CARD);
  const rows = input.payload.transactions.filter(row => row.plaid_account_id === providerCard.id);
  assert.deepEqual(rows.filter(row => row.date >= '2026-11-06').map(row => [row.date, Number(row.amount)]),
    [['2026-11-06', PURCHASE]], 'precondition: one posted purchase in the pay period');
  if (payment) {
    // A posted card-side payment credit (the bank's generic receipt wording) of exactly the card's movement since its
    // stored balance returns it to that balance.
    const owed = Math.round(Number(providerCard.balance) * 100) - Math.round(storedCard.balance * 100);
    assert.ok(owed > 0, 'precondition: the card moved since its stored balance');
    const template = rows[rows.length - 1];
    input.payload.transactions.push({ ...structuredClone(template), id: 998401, date: date(DAY - 1),
      amount: (-owed / 100).toFixed(4), payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU',
      category_id: null });
    providerCard.balance = String(storedCard.balance);
  }
  if (undated) providerCard.balance_last_update = null;
  if (carriedMarker) storedCard.balanceMatchProven = { date: date(DAY), amount: storedCard.balance };

  const log = console.log;
  console.log = () => {};
  let reading;
  try { reading = await observation(SEED, DAY, [], null, input); } finally { console.log = log; }
  assert.ok(reading.qualified, 'the observation is qualified');
  assert.equal(reading.data.meta.asOf, date(DAY));
  return reading.data;
}

function period(data) {
  const advice = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(row => row.role === 'active');
  assert.deepEqual([view.start, view.end], ['2026-11-06', '2026-11-19']);
  const line = view.stackSummary.credit.lines.find(row => row.id === CARD);
  return { bad: view.balanceAfterDeductions, surplus: view.stackSummary.surplus.amount, line };
}

const cardOverlay = data => data.liveOverlay.overlays.filter(row => row.locator === 'debts:' + CARD && row.field === 'balance');
const cents = value => Math.round(value * 100);

async function proveCardMatchProvenDate() {
  // Purchases only: an overlay row dates the card.
  const charged = await read();
  assert.equal(cardOverlay(charged).length, 1, 'precondition: the changed balance is an overlay row');
  const held = period(charged);
  assert.equal(held.line.spent.amount, PURCHASE);
  // The 2.11 is counted in the hold. No posted payment has cancelled the minimum, so the deduction stays 34.42.
  assert.equal(held.line.deduction.amount, MINIMUM,
    'precondition: the purchase already held in the household budget does not cancel the unpaid minimum');

  // The exact-balance payment: a MATCH with a proven date, no overlay row.
  const paid = await read({ payment: true });
  assert.equal(cardOverlay(paid).length, 0, 'precondition: the exact balance is a MATCH with no overlay row');
  const debt = paid.debts.find(row => row.id === CARD);
  assert.deepEqual(debt.balanceMatchProven, { date: date(DAY), amount: debt.balance },
    'the live plan stamps the proven MATCH date, bound to the shown balance');
  const after = period(paid);
  assert.equal(after.line.spent.amount, PURCHASE, '#1849: the card keeps its known Spent');
  assert.ok(!after.line.spent.reasons.includes('account-date-evidence-unavailable'));
  assert.equal(after.line.deduction.amount, held.line.deduction.amount, '#1849: the Credit deduction is unchanged');
  assert.equal(after.bad, held.bad, '#1849: the payment does not lower Balance After Deductions');
  assert.equal(after.surplus, held.surplus, '#1849: the payment does not lower the Stack surplus');

  // Control: an undated MATCH proves nothing; the gate still refuses it.
  const undated = await read({ payment: true, undated: true });
  assert.equal(cardOverlay(undated).length, 0);
  assert.equal(undated.debts.find(row => row.id === CARD).balanceMatchProven, undefined,
    'control: no marker without a proven MATCH date');
  const refused = period(undated);
  assert.equal(refused.line.spent.amount, null);
  assert.ok(refused.line.spent.reasons.includes('account-date-evidence-unavailable'),
    'control: an unproven MATCH date is still refused');
  // Both readings keep the unpaid 34.42. The purchase cancels none of it, so the fallback is not a further 2.11.
  assert.equal(refused.line.deduction.amount, MINIMUM,
    'control: the fallback deducts the full minimum, as Revised A1 intends');
  assert.equal(cents(held.bad) - cents(refused.bad), 0,
    'control: the dated reading keeps that same unpaid minimum, so the fallback is not stricter by the purchase');

  // Control: a marker carried in saved data is never reused.
  const carried = await read({ payment: true, undated: true, carriedMarker: true });
  assert.equal(carried.debts.find(row => row.id === CARD).balanceMatchProven, undefined,
    'control: a carried marker is cleared by the live plan');
  assert.ok(period(carried).line.spent.reasons.includes('account-date-evidence-unavailable'));

  // Control: the gate binds the marker to the shown balance and the page day.
  const unbound = structuredClone(paid);
  unbound.debts.find(row => row.id === CARD).balanceMatchProven.amount += 0.01;
  assert.ok(period(unbound).line.spent.reasons.includes('account-date-evidence-unavailable'),
    'control: a marker for another amount is refused');
  const future = structuredClone(paid);
  future.debts.find(row => row.id === CARD).balanceMatchProven.date = date(DAY + 1);
  assert.ok(period(future).line.spent.reasons.includes('account-date-evidence-unavailable'),
    'control: a marker dated after the page day is refused');
}

module.exports = { proveCardMatchProvenDate };

if (require.main === module) {
  proveCardMatchProvenDate().then(() => console.log('PASS an exact-balance card payment keeps the period figures (#1849)'), error => {
    console.error(error);
    process.exitCode = 1;
  });
}
