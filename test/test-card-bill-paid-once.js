'use strict';
/* A bill charged to a card comes off Surplus once, whether the charge is pending or posted, and whether the card is paid or not.
 * The Bills section of its pay period holds the bill. What Bills then pays the card repays that charge and the card's purchases first;
 * only the rest is extra (Amendments 3.8 and 3.11). By hand, bill 100, purchases P in the Budget, minimum M, Bills paid B:
 *   open pay period  1500 income - 200 Budget - 100 - (the larger of M, B and P + 100, less P + 100)
 *   saved close      1500 - P - 100 - the same rest
 * What Bills sends after the next statement closed, with a note naming that statement, first pays its minimum, due after the payday: it
 * comes off here once and repays no bill and no purchase. Only the rest of the payment does. With a note naming only the card it repays
 * the bill and the purchases first: only what goes beyond them comes off, and the whole payment still counts toward that minimum.
 * A purchase tagged for a Savings goal is no bill: Savings pays it by default (Amendment 3.5). It comes off nowhere, and repaying the card
 * for it is no extra either; only what Bills pays beyond everything on the card is (test-goal-purchase-repaid-by-bills.js).
 *
 * Invented world: see test-one-doubtful-card-payment.js. `node test/test-card-bill-paid-once.js`
 */
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const { open, saved, pay, buy, NOTE } = require('./test-one-doubtful-card-payment');

const CARD = 'travelvisa', none = { minimum: 0 };
const charge = (w, id, day, amount, pending, fields) => {
  w.transactions.push(H.lm({ id, date: '2026-10-' + day, amount, account: CARD, providerAccountId: 9101, pending, ...fields }));
  if (!pending) w.accounts.find(row => row.id === CARD).value += amount;
};
const bill = (pending, day = 16, charged = 16) => w => {
  w.bills = [{ id: 'power', label: 'Invented electricity', amount: 100, frequency: 'monthly', day, confidence: 'confirmed', payee: 'Invented electric',
    payingAccount: CARD, rule: { lunchMoneyRecurringIds: ['7733'] } }];
  charge(w, 62001, charged, 100, pending, { category: 'Utilities', payee: 'Invented electric', raw: { recurring_id: 7733 } });
};
const goal = pending => w => {
  w.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 500, confidence: 'confirmed', sinkingFund: true }];
  w.tags = [{ id: 7001, name: 'Invented trip' }];
  w.links = [{ tagId: 7001, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20', effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  charge(w, 63001, 13, 100, pending, { category: 'Trip', payee: 'Invented shop', tagIds: [7001] });
};
const nextMinimum = w => { w.obligations[0].date = '2026-10-28'; w.debts[0].statementCloseDay = 14; };
const both = (...edits) => w => edits.forEach(edit => edit(w));

function proveCardBill() {
  let checks = 0;
  const rows = [];
  for (const [kind, pending] of [['posted', false], ['pending', true]]) for (const [name, paid, hand, closed, options] of [
    ['not paid', [], 1200, 1400],
    ['Bills paid 60 of it', [pay(18, 60)], 1200, 1400],
    ['Bills paid the 100', [pay(18, 100)], 1200, 1400],
    ['Bills paid 130', [pay(18, 130)], 1170, 1370],
    ['Bills paid 80 and 50', [pay(18, 80), pay(19, 50)], 1170, 1370],
    ['50 bought beside it, Bills paid 180', [buy(10, 50), pay(18, 180)], 1170, 1320],
    ['50 bought beside it, Bills paid 120', [buy(10, 50), pay(18, 120)], 1200, 1350],
    // With a minimum the saved close keeps the low side, as before; only the open pay period is read.
    ['60 due, Bills paid 100', [pay(18, 100)], 1200, undefined, { minimum: 60 }],
    ['60 due, Bills paid 130', [pay(18, 130)], 1170, undefined, { minimum: 60 }],
    ['120 due, Bills paid 130', [pay(18, 130)], 1170, undefined, { minimum: 120 }],
  ]) rows.push(['a ' + kind + ' bill, ' + name, paid, hand, closed, { ...none, edit: bill(pending), ...options }]);
  // 60 due on Oct 28, after the payday of Oct 23; its statement closed on Oct 14: 1500 - 200 - 100 - the part for the 60 - what goes beyond the bill.
  for (const [kind, pending] of [['posted', false], ['pending', true]]) for (const [name, paid, hand, closed] of [
    ['40 of the next minimum paid early', [pay(18, 40)], 1160, 1360],
    ['the next 60 and 70 of the bill paid', [pay(18, 130)], 1140, 1340],
    ['the next 60, the bill and 30 more paid', [pay(18, 190)], 1110, 1310],
    ['40 paid before that statement closed', [pay(12, 40)], 1200, 1400],
    // The card line alone: 1500 - 200 - 100 - what goes beyond the 100: nothing, 30 and 90.
    ['40 paid, the card line alone', [pay(18, 40, undefined, NOTE)], 1200, 1400],
    ['130 paid, the card line alone', [pay(18, 130, undefined, NOTE)], 1170, 1370],
    ['190 paid, the card line alone', [pay(18, 190, undefined, NOTE)], 1110, 1310],
  ]) rows.push(['a ' + kind + ' bill, ' + name, paid, hand, closed, { minimum: 60, edit: both(nextMinimum, bill(pending)) }]);
  // The goal purchase never lowers Surplus, alone or beside a bill, whoever pays the card. What Bills pays beyond them all does.
  for (const [name, paid, alone = 0, beside = 0] of [['nobody paid', []], ['Bills paid 230', [pay(18, 230)], 130, 30], ['Savings paid the 100', [pay(18, 100, 'savings')]]]) {
    rows.push(['a goal purchase, ' + name, paid, 1300 - alone, 1500 - alone, { ...none, edit: goal(false) }]);
    rows.push(['a goal purchase beside a posted bill, ' + name, paid, 1200 - beside, 1400 - beside, { ...none, edit: both(goal(false), bill(false)) }]);
    rows.push(['a goal purchase beside a pending bill, ' + name, paid, 1200 - beside, 1400 - beside, { ...none, edit: both(goal(false), bill(true)) }]);
  }
  rows.push(['a pending goal purchase beside a posted bill, Bills paid 230', [pay(18, 230)], 1170, 1370, { ...none, edit: both(goal(true), bill(false)) }]);
  for (const [name, paid, hand, closed, options] of rows)
    for (const [when, read, want] of [['open pay period', open, hand], ['saved close', saved, closed]]) {
      if (want === undefined) continue;
      if (global.show) { global.show(name + ', ' + when, () => read(paid, options), want); continue; }
      assert.equal(read(paid, options), want, name + ', ' + when);
      checks++;
    }
  console.log(checks + ' checks passed');
}
if (require.main === module) proveCardBill();
module.exports = { proveCardBill };
