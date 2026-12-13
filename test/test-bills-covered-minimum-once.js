'use strict';
// Astra audit A4 (#787 6684193703): a card minimum the card ledger already
// covered with a posted payment (#849 minimumCoverage[]) must not stay
// "still due" in the Bills close and be deducted a second time.
// Invented world (test/fixtures/card-coverage-aggregate-world.js): Bills 500,
// card 400, groceries allowance 150, a 25 card minimum due on the as-of, one
// 80 grocery purchase on the card. Every expected figure is written by hand.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');

const purchase = ['card', 80, null, 'purchase'];
const pay = (from, amount) => [[from, amount, null, 'cash'], ['card', -amount, null, 'credit']];
const close = rows => {
  const s = run(world(rows, rows.some(r => r[0] === 'savings') ? { savingsOpening: 1000 } : {}));
  const bills = s.advice.defaultView.billsAccountPeriodBalance;
  assert.equal(bills.status, 'ready', JSON.stringify(bills.issues));
  return { s, bills };
};

// Uncovered minimum: unchanged from main (no holder fact releases it). 500 - 25 minimum - 150 hold = 325.
{
  const { s, bills } = close([purchase]);
  assert.equal(s.coverage.minimumCoverage[0].status, 'to-confirm');
  assert.equal(bills.remainingBills, 25, 'the uncovered minimum stays due');
  assert.equal(bills.coveredMinimums, undefined, 'publication shape unchanged when nothing is covered');
  assert.equal(bills.amount, 325);
}
// Covered exactly: the 25 left Bills once, in posted cash (475). The minimum is
// Paid. The same transfer funds 25 of the 80 purchase, leaving 55 to
// repay plus 70 of unspent groceries. Bills ends at 475 - 55 - 70 = 350.
{
  const { bills } = close([purchase, ...pay('bills', 25)]);
  assert.equal(bills.observedCash, 475);
  assert.equal(bills.remainingBills, 0, 'a covered minimum is not still due');
  assert.deepEqual(bills.coveredMinimums.map(m => [m.id, m.status, m.due, m.covered, m.remaining, m.paymentIds]),
    [['travel', 'paid', 25, 25, 0, ['coverage-payment-1']]]);
  assert.equal(bills.household.remaining, 125);
  assert.equal(bills.amount, 350, 'the minimum and the purchase share the same transfer');
}
// Partial: 20 paid leaves only the 5 remainder due: 480 - 5 - (60 + 70) = 345.
{
  const { bills } = close([purchase, ...pay('bills', 20)]);
  assert.equal(bills.remainingBills, 5, 'only the uncovered remainder stays due');
  assert.deepEqual(bills.coveredMinimums.map(m => [m.status, m.covered, m.remaining]), [['partial', 20, 5]]);
  assert.equal(bills.household.remaining, 130);
  assert.equal(bills.amount, 345, 'the posted part funds 20 of the purchase');
}
// Full payment of minimum + purchases from Bills: 395 cash, the 80 is
// household funding already made (hold 150 - 80 = 70): 395 - 0 - 70 = 325.
{
  const { bills } = close([purchase, ...pay('bills', 105)]);
  assert.equal(bills.remainingBills, 0);
  assert.equal(bills.household.remaining, 70);
  assert.equal(bills.amount, 325);
}
// Paid from Savings: Bills cash is untouched (500) and the Savings payment never
// meets the Bills minimum (#1916, Grok Bot, rule 17: only the debit's own account
// shows who paid), so the 25 stays due from Bills: 500 - 25 - 70 = 405.
{
  const { bills } = close([purchase, ...pay('savings', 105)]);
  assert.equal(bills.observedCash, 500);
  assert.equal(bills.remainingBills, 25);
  assert.equal(bills.amount, 405);
}
// Conservation: across every payment size the money leaves Bills exactly once,
// leaving the unpaid minimum, unpaid purchases and unused groceries protected.
// Hand ledger in cents. Start with 500, an 80 purchase and 70 still
// unspent. The dated cash check separately protects the unpaid minimum.
// Once paid, each additional cent sent up to 80 replaces a held cent.
// Above 80 it actually reduces the remaining balance.
for (const [amount, stillDue, stillReserved, closing] of [
  [0, 2500, 8000, 32500], [5, 2000, 7500, 33000], [20, 500, 6000, 34500],
  [25, 0, 5500, 35000], [50, 0, 3000, 35000], [79.99, 0, 1, 35000],
  [80, 0, 0, 35000], [80.01, 0, 0, 34999], [105, 0, 0, 32500], [125, 0, 0, 30500],
]) {
  const rows = amount ? [purchase, ...pay('bills', amount)] : [purchase];
  const { s, bills } = close(rows);
  const sent = Math.round(amount * 100);
  assert.equal(Math.round(bills.amount * 100), closing, amount + ': independent close');
  const payment = s.coverage.payments[0];
  if (sent) {
    assert.equal(s.coverage.payments.length, 1);
    const applied = payment.purchases.reduce((sum, part) => sum + Math.round(part.amount * 100), 0);
    const shared = Math.round((payment.minimumOverlap || 0) * 100);
    assert.equal(applied, Math.round(payment.backfill * 100));
    assert.equal(applied + shared + stillReserved, 8000, 'all purchase cents accounted for');
    assert.equal(Math.round(payment.minimumPayment * 100) + applied + Math.round(payment.cardPayment * 100), sent,
      'shared cents are inside the minimum and never added to cash sent');
    assert.ok(shared <= Math.round(payment.minimumPayment * 100));
  }
  assert.equal(Math.round(s.coverage.reservedCash * 100), stillReserved, amount + ': unpaid purchases only');
  assert.equal(bills.observedCash, 500 - amount, amount + ': posted cash');
  assert.equal(Math.round(bills.amount * 100), 50000 - sent - stillDue - stillReserved - 7000, amount + ': cash counted once');
  // Every consumer agrees: the Bills close, its calendar, the from-today walk
  // and the period-view Bills list. Any one still deducting a covered minimum
  // fails here.
  const covered = Math.min(amount, 25), left = 25 - covered;
  assert.equal(s.period.fromTodayFunding.availableNow, bills.amount, amount + ': walk equals Bills close');
  const row = s.period.bills.filter(r => r.id === 'travel');
  assert.equal(row.length, 1, amount + ': one period-list row');
  assert.equal(row[0].remaining, left, amount + ': period list remainder');
  assert.equal(row[0].status === 'PAID', left === 0, amount + ': period list Paid iff fully covered');
  assert.equal(bills.remainingBills, left, amount + ': Bills close remainder');
  assert.deepEqual((bills.coveredMinimums || []).map(m => m.remaining), covered ? [left] : [], amount + ': calendar evidence');
  if (covered) assert.deepEqual(row[0].minimumCoverage.paymentIds, ['coverage-payment-1'], amount + ': payment evidence');
  // The coupled debt walk (the Plan page pairs it with the cash walk through
  // advice.simOptions) applies the same remainder: a covered minimum already
  // reduced the observed card balance, so it is not paid onto the card again.
  // Atlas finding on #854: base paid 25 here at every payment size.
  const debts = s.observed.data.debts, card = debts.find(d => d.id === 'travelvisa');
  const walk = F.projectDebts(s.observed.data.plan, debts, s.observed.data.asOf || '2026-09-20',
    Object.assign({}, s.advice.simOptions));
  assert.equal(walk.obligationAbsorbed['2026-09-20:travel'] || 0, left, amount + ': debt walk pays only the remainder');
  assert.equal(card.balance, 480 - amount, amount + ': observed card debt includes the posted payment');
  assert.equal(walk.byId.travelvisa.balance, 455 - Math.max(0, amount - 25),
    amount + ': projected card debt = observed - remainder (cash and debt conserve)');
}
// A pending payment does not cover the minimum: it stays due as on main.
{
  const s = run(world([purchase, ['bills', 25, null, 'cash', { is_pending: true }],
    ['card', -25, null, 'credit', { is_pending: true }]]));
  const bills = s.advice.defaultView.billsAccountPeriodBalance;
  assert.notEqual(s.coverage.minimumCoverage[0]?.status, 'covered-by-payment');
  assert.deepEqual(bills.coveredMinimums || [], []);
}
console.log('bills covered minimum once: ok');
