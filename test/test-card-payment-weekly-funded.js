'use strict';
// A card paid from the Weekly account no longer blanks the plan (lead dispatch
// U3; census 11). The payment comes off Weekly once and covers the card once;
// Bills gets no fictitious debit; the non-household share of a Weekly payment
// comes off the Bills-to-Weekly money already counted against the household
// hold, so it is not released twice (Codex P1, #849). An unpaired Weekly debit
// is an estimate that permits nothing (Amendment 3.3; #2518); a payment reversal
// back to Weekly still withholds.
// Invented numbers only; every expected figure is written from the rule by hand.
//
// World (test/fixtures/card-coverage-aggregate-world.js): Bills 500, Travel
// Visa debt 400 with a 25 minimum due on the as-of, groceries allowance 150,
// one 80 card purchase. Weekly is given an invented 300 opening here.
// Available now reads Bills + Weekly; the Bills period end reads Bills only:
//   Bills end = Bills cash - remaining bills - remaining household hold,
//   remaining household hold = max(0, 150 - funded, uncovered card purchases),
//   funded = Bills-to-Weekly transfers (less Weekly card payments' non-
//   household share) + Bills card payments' household share.
// #1916 (Grok Bot, rule 17): only a debit from Bills meets the Bills minimum, so a
// Weekly payment covers the purchase first and the rest is prior debt; the 25
// minimum stays due from Bills (remaining bills 25).
const assert = require('node:assert/strict');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');
const F = require('../public/forecast');
const Live = require('../scripts/live-plan');
const { withSimulatorCardEvidence } = require('./lib/invented-card-evidence');

const T = { category_name: 'Transfer' };
const purchase = ['card', 80, null, 'purchase'];
const pay = (account, amount) => [[account, amount, null, 'cash'], ['card', -amount, null, 'credit']];
const xfer = amount => [['bills', amount, null, 'cash', { payee: 'AB123 TFR-TO 0000', original_name: 'AB123 TFR-TO 0000', ...T }],
  ['weekly', -amount, null, 'cash', { payee: 'AB123 TFR-FR 0000', original_name: 'AB123 TFR-FR 0000', ...T }]];
const weeklyOpening = x => { x.payload.accounts[1].balance += 300; };
const go = rows => run(world(rows, { edit: weeklyOpening }));
// The same world with a card reading: dated card balances and a proven sync.
const goRead = rows => {
  const x = world(rows, { edit: weeklyOpening });
  const { data } = Live.fromObservation(x);
  withSimulatorCardEvidence(data, F);
  const advice = F.recommend(data.plan, x.asOf, F.budgetRecommendInputs(data, { periods: [], settlementEvidence: null }));
  return { advice, period: advice.payPeriodViews.find(p => p.role === 'active'), coverage: advice.cardPurchaseCoverage };
};
// 3.3 decision 4 (family D270): an unnamed payment from Weekly to a card without a reading keeps available now blank.
const blankReason = (s, why) => {
  const card = s.period.stackSummary.credit.lines.find(line => line.id === 'travelvisa');
  check(card.balance.reasons.includes('balance-date-unavailable') && card.deduction.reasons.includes('already-counted-unavailable'),
    why + ': the card has no reading ' + JSON.stringify([card.balance.reasons, card.deduction.reasons]));
  check(s.period.stackSummary.surplus.unassignedPayments === 105, why + ': the 105 is unnamed (got '
    + s.period.stackSummary.surplus.unassignedPayments + ')');
};
let checks = 0;
const check = (cond, msg) => { assert.ok(cond, msg); checks++; };
const issues = s => (s.coverage.issues || []).map(i => i.code);
const figures = (s, avail, billsEnd, why, fromBills = false) => {
  check(s.coverage.status === 'ready', why + ': ready ' + JSON.stringify(s.coverage.issues));
  check(s.coverage.reservedCash === 0, why + ': reserve 0');
  check(s.coverage.payments.length === 1, why + ': one payment (got ' + s.coverage.payments.length + ')');
  const p = s.coverage.payments[0];
  if (fromBills) check(p.minimumPayment === 25 && p.backfill === 80 && p.cardPayment === 0, why + ': minimum 25 first, then the 80 purchase');
  else check(p.minimumPayment === 0 && p.backfill === 80 && p.cardPayment === 25, why + ': the 80 purchase, then 25 prior debt, no minimum');
  check(s.period.fromTodayFunding.availableNow === avail, why + ': available now ' + avail + ' (got '
    + s.period.fromTodayFunding.availableNow + ')');
  const b = s.period.billsAccountPeriodBalance;
  check(b.status === 'ready' && b.amount === billsEnd, why + ': Bills period end ' + billsEnd + ' (got ' + b.amount + ')');
  check(b.remainingBills === (fromBills ? 0 : 25), why + (fromBills ? ': the covered minimum is no longer a Bills requirement' : ': the minimum is still a Bills requirement'));
  return b;
};
// A noted Weekly debit proves repayment from a non-Bills account. Amendment 3.1-3: each minimum stays held until a proved
// repayment, from whichever account, covers that card in its window; only the covered part is released, once. `cardPayment` is what the
// debit pays beyond the 80 purchase; `remaining` is the part of the 25 minimum still reserved.
const notedFigures = (s, avail, billsEnd, cardPayment, remaining, why) => {
  check(s.coverage.status === 'ready' && s.coverage.reservedCash === 0, why + ': ready, purchase reserve 0');
  check(s.coverage.payments.length === 1, why + ': one payment (got ' + s.coverage.payments.length + ')');
  const p = s.coverage.payments[0];
  check(p.backfill === 80 && p.cardPayment === cardPayment && p.minimumPayment === 0, why + ': purchase 80, ' + cardPayment + ' beyond it (got ' + JSON.stringify(p) + ')');
  check(s.period.fromTodayFunding.availableNow === avail, why + ': available now ' + avail + ' (got ' + s.period.fromTodayFunding.availableNow + ')');
  const b = s.period.billsAccountPeriodBalance;
  check(b.status === 'ready' && b.amount === billsEnd, why + ': Bills period end ' + billsEnd + ' (got ' + b.amount + ')');
  check(b.remainingBills === remaining, why + ': ' + remaining + ' of the minimum stays reserved (got ' + b.remainingBills + ')');
  return b;
};
const orders = rows => [['in order', rows], ['reversed', rows.slice().reverse()]];

// 1. Weekly-funded pair, no transfer this period. Weekly pays 105: the 80
// purchase, then 25 prior debt (never the Bills minimum). Bills stays 500 (no fictitious debit).
// Available now: Bills 500 + Weekly 195 - 25 minimum - 70 groceries left - 0 = 600, with a card reading.
// Bills end: 500 - 25 - max(0, 150 - 0, 0) = 325.
for (const [name, rows] of orders([purchase, ...pay('weekly', 105)])) {
  const b = figures(goRead(rows), 600, 325, 'Weekly-funded, ' + name);
  check(b.observedCash === 500, 'Weekly-funded, ' + name + ': Bills cash 500, untouched by the Weekly payment');
  check(!issues(goRead(rows)).includes('coverage-weekly-funded-payment-unmodeled'), 'Weekly-funded, ' + name + ': no Weekly hold');
  // Without a card reading: available now is blank; the payment still covers the purchase and the Bills end is the same.
  figures(go(rows), null, 325, 'Weekly-funded without a card reading, ' + name);
  blankReason(go(rows), 'Weekly-funded without a card reading, ' + name);
}
// 2. Bills-funded control, the same payment from Bills.
// Available now: Bills 395 + Weekly 300 - 0 - 70 - 0 = 625 (the same household money).
// Bills end: 395 - 0 - max(0, 150 - 80, 0) = 325.
for (const [name, rows] of orders([purchase, ...pay('bills', 105)])) {
  const b = figures(go(rows), 625, 325, 'Bills-funded control, ' + name, true);
  check(b.observedCash === 395, 'Bills-funded control, ' + name + ': Bills cash 395');
}
// 3. Bills sends 150 to Weekly, then Weekly pays the card 105. Its non-
// household share is 105 - 80 = 25 (prior debt), so funded = 150 - 25 = 125.
// Available now: Bills 350 + Weekly 345 - 25 minimum - 70 - 0 = 600, with a card reading; blank without one.
// Bills end: 350 - 25 - max(0, 150 - 125, 0) = 300. Without the reconciliation
// it would read 325: the 25 released once as household funding and again.
for (const [name, rows] of orders([purchase, ...xfer(150), ...pay('weekly', 105)])) {
  figures(goRead(rows), 600, 300, 'transfer then Weekly payment, ' + name);
  figures(go(rows), null, 300, 'transfer then Weekly payment without a card reading, ' + name);
  blankReason(go(rows), 'transfer then Weekly payment without a card reading, ' + name);
}
// 4. An unpaired Weekly debit (no card credit) comes off Surplus once, 1,000 - 150 - 105 = 745, and permits nothing (Amendment 3.3; #2518).
// The 80 purchase stays reserved as if unpaid, so the Bills end is never above the paired one of 1: 325.
for (const [name, rows] of orders([purchase, ['weekly', 105, null, 'cash']])) {
  const s = go(rows);
  check(s.coverage.status === 'ready' && s.coverage.trust === 'estimated' && issues(s).length === 0 && s.coverage.reservedCash === 80,
    'unpaired Weekly debit, ' + name + ': an estimate, the purchase still reserved ' + JSON.stringify(issues(s)));
  check(s.period.stackSummary.surplus.amount === 745 && s.period.fromTodayFunding.availableNow === null && s.period.billsAccountPeriodBalance.amount <= 325,
    'unpaired Weekly debit, ' + name + ': Surplus 745, available now withheld, Bills end at most 325');
}
// 5. A payment reversal back to Weekly has no funding reconciliation and still
// withholds; the same reversal back to Bills is a control (the 80 purchase is
// uncovered again: reserve 80).
{
  const rows = to => [purchase, ['bills', 105, '2026-09-19', 'cash'], ['card', -105, '2026-09-19', 'credit'],
    [to, -105, null, 'cash'], ['card', 105, null, 'credit']];
  const weekly = go(rows('weekly'));
  check(weekly.coverage.status === 'unavailable' && issues(weekly).includes('coverage-weekly-funded-payment-unmodeled'),
    'a reversal back to Weekly still withholds: ' + JSON.stringify(issues(weekly)));
  const bills = go(rows('bills'));
  check(bills.coverage.status === 'ready' && bills.coverage.reservedCash === 80, 'a reversal back to Bills uncovers the 80 purchase');
}
// 6. A noted Weekly debit with no credit (#1298's note path, combined with this
// change): a TD "TFR-TO C/C" from Weekly whose note names Travel Visa pays the
// card once. Unlike the unnamed pair in case 1 (3.3 item 2: pays no minimum, names no card), the note names the card, so the minimum it covers is released.
// 105 covers the 80 purchase and the whole 25 minimum (3.1-3: repayment from any account releases the covered reserve).
// Hand: Available now 500 + (300 - 105) - 0 minimum - 70 groceries left = 625; Bills end 500 - 0 - 150 = 350; Bills cash 500. (#1916's "only a Bills
// debit meets the minimum" is not in any rule and 3.1-3 counts any account; the old 600 / 325 held the 25 twice.)
const notedDebit = amount => [purchase, ['weekly', amount, null, 'cash', { payee: 'AB123 TFR-TO C/C',
  original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', notes: 'card payment: Travel Visa ...9999' }]];
for (const [name, rows] of orders(notedDebit(105))) {
  const b = notedFigures(go(rows), 625, 350, 25, 0, 'noted Weekly debit, ' + name);
  check(b.observedCash === 500, 'noted Weekly debit, ' + name + ': Bills cash 500');
}
// 7. A smaller noted debit. Amendment 3.8: one card holds the larger of the purchases to pay back (80) and its minimum (25), never both added, so the
// card needs 80 and a debit of 90 clears it: nothing of the minimum stays reserved. The 10 beyond it is older debt and leaves Weekly once.
// Hand: Available now 500 + (300 - 90) - 0 minimum - 70 groceries left = 640; Bills end 500 - 0 - 150 = 350; Bills cash 500.
for (const [name, rows] of orders(notedDebit(90))) {
  const b = notedFigures(go(rows), 640, 350, 10, 0, 'smaller noted Weekly debit, ' + name);
  check(b.observedCash === 500, 'smaller noted Weekly debit, ' + name + ': Bills cash 500');
}

console.log(`  PASS  a card paid from Weekly covers the card once and no longer blanks the plan (${checks} checks)`);
