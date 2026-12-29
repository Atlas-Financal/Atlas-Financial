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
// Amendment 3.8 (TL 2026-12-18, CORE1-r4 R36; SWITCH2i re-point) replaces OD-088's unpaid-minimum spill: the 2.11 grocery already in
// the household budget offsets the 34.42 minimum in Credit, so the dated reading deducts 34.42 − 2.11 = 32.31. The undated fallback
// deducts the same, the purchase counted once; what the missing date still takes away is the card's Spent (Revised A1).
// Retired row (RETIRE.md, amendment 3.8): the precondition that the purchase 'does not cancel the unpaid minimum' (OD-088).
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
  // The 2.11 is counted in the hold and, under amendment 3.8, offsets the minimum: the deduction is 34.42 − 2.11.
  // October's 34.42, due Oct 18, was never paid and rolled over (OD-055, #2719), less the 2.11 bought on the card in
  // its own period and the 2.11 in the next: 34.42 - 4.22 = 30.20, beside November's 34.42 - 2.11 = 32.31.
  assert.equal(cents(held.line.deduction.amount), 2 * cents(MINIMUM) - 3 * cents(PURCHASE),
    'precondition: the purchase already held in the household budget offsets the minimum (amendment 3.8)');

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
  // 3.8: the 2.11 is in the household budget with or without a balance date, so it is counted once here too: 34.42 − 2.11, and October's as above.
  assert.equal(cents(refused.line.deduction.amount), 2 * cents(MINIMUM) - 3 * cents(PURCHASE),
    'control: the undated reading counts the purchase once too (amendment 3.8)');
  assert.ok(Number.isFinite(refused.bad), 'control: the undated reading still prints Balance After Deductions');
  assert.equal(cents(held.bad) - cents(refused.bad), 0,
    'control: so both readings leave the same Balance After Deductions (amendment 3.8)');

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
