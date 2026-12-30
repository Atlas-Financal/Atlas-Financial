'use strict';
/* A purchase tagged for a goal comes off Surplus nowhere (Amendment 3.5). So money from Bills that only repays it is no extra either.
 * What Bills pays a card beyond everything on it is extra and comes off once (3.11): beyond the goal purchase G plus the larger of the
 * minimum M and the rest on the card, a planned bill b and the purchases P in the Budget (3.8). One payment does one job: cents that pay
 * the minimum repay no goal purchase. What Savings repaid of its own goal purchase, S, is no cost to Bills. By hand, Bills paid B,
 * extra X = B - (G - S + the larger of b + P and M), never below 0:
 *   open pay period  1500 income - 200 Budget - b - M - X, plus what of M also repays P (the 200 holds that already)
 *   saved close      1500 - P - b - M - X, plus the same
 * A pending goal purchase, or a pending bill, reads as a posted one.
 *
 * Invented world: see test-one-doubtful-card-payment.js; pay period Oct 9 to Oct 22. Where there is a minimum, its statement closed on
 * Sep 28 and is due Oct 21, or closed on Oct 12 and is due Nov 4. `node test/test-goal-purchase-repaid-by-bills.js`
 */
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const { open, saved, pay, buy } = require('./test-one-doubtful-card-payment');

const CARD = 'travelvisa', NOTE = 'card payment: Travel Visa';
const charge = (w, id, day, amount, pending, fields) => {
  w.transactions.push(H.lm({ id, date: '2026-10-' + day, amount, account: CARD, providerAccountId: 9101, pending, ...fields }));
  if (!pending) w.accounts.find(row => row.id === CARD).value += amount;
};
const goal = (amount = 100, pending = false, day = 13) => w => {
  w.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 500, confidence: 'confirmed', sinkingFund: true }];
  w.tags = [{ id: 7001, name: 'Invented trip' }];
  w.links = [{ tagId: 7001, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20', effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  charge(w, 63001, day, amount, pending, { category: 'Trip', payee: 'Invented shop', tagIds: [7001] });
};
const bill = (pending = false) => w => {
  w.bills = [{ id: 'power', label: 'Invented electricity', amount: 100, frequency: 'monthly', day: 16, confidence: 'confirmed', payee: 'Invented electric',
    payingAccount: CARD, rule: { lunchMoneyRecurringIds: ['7733'] } }];
  charge(w, 62001, 16, 100, pending, { category: 'Utilities', payee: 'Invented electric', raw: { recurring_id: 7733 } });
};
const due = (date, closes) => w => { w.obligations[0].date = date; w.debts[0].statementCloseDay = closes; };
// The purchase of Oct 5, with the card read from the payday before it.
const before = w => { const plan = w.planPatch; goal(100, false, '05')(w);
  w.planPatch = one => { plan(one); Object.assign(one.cardPurchaseCoverage, require('./fixtures/card-coverage-opening')('2026-09-25')); }; };
const both = (...edits) => w => edits.forEach(edit => edit(w));
const bills = (...amounts) => amounts.map((amount, i) => pay(18 + i, amount, 'chequing-a', NOTE)), fromSavings = (amount, day = 17) => pay(day, amount, 'savings', NOTE);
const september = (amount, day = 18) => pay(day, amount, 'chequing-a', NOTE + '\nminimum: TD Travel Visa, 2026-09-28 statement');

function proveGoalRepaid() {
  let checks = 0;
  const none = { minimum: 0 }, rows = [];
  for (const pending of [false, true]) for (const [name, paid, hand, closed] of [
    ['nobody paid', [], 1300, 1500],
    ['Bills paid the 100', bills(100), 1300, 1500],
    ['Bills paid 130', bills(130), 1270, 1470],
    ['Bills paid 80 and 50', bills(80, 50), 1270, 1470],
    ['Bills paid 230', bills(230), 1170, 1370],
    ['50 bought, Bills paid 150', [buy(10, 50), ...bills(150)], 1300, 1450],
    ['50 bought, Bills paid 180', [buy(10, 50), ...bills(180)], 1270, 1420],
  ]) rows.push(['a goal purchase, ' + (pending ? 'pending, ' : '') + name, paid, hand, closed, { ...none, edit: goal(100, pending) }]);
  for (const [of, goalWaits, billWaits] of [['', false, false], ['pending ', true, true], ['pending goal, posted bill: ', true, false], ['posted goal, pending bill: ', false, true]])
    for (const [name, paid, hand, closed] of [
      ['Bills paid 100', bills(100), 1200, 1400],
      ['Bills paid both', bills(200), 1200, 1400],
      ['Bills paid 230', bills(230), 1170, 1370],
    ]) rows.push(['a goal purchase and a bill, ' + of + name, paid, hand, closed, { ...none, edit: both(goal(100, goalWaits), bill(billWaits)) }]);
  rows.push(['a goal purchase of 50 and a bill, Bills paid both', bills(150), 1200, 1400, { ...none, edit: both(goal(50), bill()) }]);
  // Savings repaid its goal purchase: Bills has only the rest to repay, whoever paid first.
  for (const [name, paid, hand, closed, edit = goal()] of [
    ['Savings paid the 100', [fromSavings(100)], 1300, 1500],
    ['Savings paid the 100, Bills 130', [fromSavings(100), ...bills(130)], 1170, 1370],
    ['Bills paid 130, then Savings the 100', [...bills(130), fromSavings(100, 19)], 1170, 1370],
    ['Savings paid the 100, 50 bought, Bills 50', [buy(10, 50), fromSavings(100), ...bills(50)], 1300, 1450],
    ['Savings paid the 100, Bills the bill and 30', [fromSavings(100), ...bills(130)], 1170, 1370, both(goal(), bill())],
    ['Savings paid the 100 without a name, Bills 130', [pay(17, 100, 'savings', null), ...bills(130)], 1170, 1370],
    // #2608: what Savings sent repays its goal purchase first, also in part: 60 of the 100. 40 of Bills' 100 close it, 60 go beyond and come off.
    ['Savings paid 60 of it, Bills 100', [fromSavings(60), ...bills(100)], 1240, 1440],
    // The pay period before: Bills repays the oldest purchase first, unless Savings did.
    ['of the pay period before, 50 bought, Bills 150', [buy(10, 50), ...bills(150)], 1300, 1450, before],
    ['of the pay period before, 50 bought, Bills 180', [buy(10, 50), ...bills(180)], 1270, 1420, before],
    ['of the pay period before, 50 bought, Savings paid the 100, Bills 130', [buy(10, 50), fromSavings(100), ...bills(130)], 1220, 1370, before],
    // Pending, for the same cents as a posted purchase: it may be that one, not posted yet with its tag. The card stays on the low side, as before.
    ['pending, may be a copy of 100 bought, Bills 230', [buy(12, 100), ...bills(230)], 1170, 1270, goal(100, true)],
  ]) rows.push(['a goal purchase, ' + name, paid, hand, closed, { ...none, edit }]);
  for (const [name, amount, paid, hand, closed] of [
    ['of 100, nobody paid', 100, [], 1240], // a minimum nobody paid gives no saved close
    ['of 100, Bills paid the 60', 100, [september(60)], 1240, 1440],
    ['of 100, Bills paid 100', 100, [september(100)], 1240, 1440],
    // The named minimum takes its 60 first, the rest repays the goal purchase, only what is beyond both is extra.
    ['of 100, Bills paid 130', 100, [september(130)], 1240, 1440], // 1500 - 200 - 60 - (130 - 60 - 70 = 0)
    ['of 30, Bills paid 100', 30, [september(100)], 1230, 1430], // 1500 - 200 - 60 - (100 - 60 - 30 = 10)
    // The same 160 in one payment, in two and in three: 1500 - 200 - 60 - (160 - 60 - 100 = 0).
    ['of 100, Bills paid 160', 100, [september(160)], 1240, 1440],
    ['of 100, Bills paid the 100 and the 60', 100, [...bills(100), september(60, 19)], 1240, 1440],
    ['of 100, Bills paid the 60 and the 100', 100, [september(60), pay(19, 100, 'chequing-a', NOTE)], 1240, 1440],
    ['of 100, Bills paid the 60, 70 and 30', 100, [september(60), pay(19, 70, 'chequing-a', NOTE), pay(20, 30, 'chequing-a', NOTE)], 1240, 1440],
    // 40 bought beside it, inside the 200: Bills sent 200, of which 100 for the goal purchase. Open 1500 - 100 - (200 - 40), saved 1500 - 100.
    ['of 100, 40 bought, Bills paid the 100, the 40 and the 60', 100, [buy(10, 40), ...bills(100, 40), september(60, 20)], 1240, 1400],
    // The same with 240: 1500 - 140 - (200 - 40), and 1500 - 140.
    ['of 100, 40 bought, Bills paid 180 and the 60', 100, [buy(10, 40), ...bills(180), september(60, 20)], 1200, 1360],
  ]) rows.push(['60 due, a goal purchase ' + name, paid, hand, closed, { minimum: 60, edit: both(due('2026-10-21', 28), goal(amount)) }]);
  for (const [name, paid, hand, closed] of [
    ['Bills paid 60 of it early and the 100', bills(160), 1240, 1440],
    ['Bills paid 60 of it early, the 100 and 30 more', bills(190), 1210, 1410],
  ]) rows.push(['60 due after the payday, a goal purchase, ' + name, paid, hand, closed, { minimum: 60, edit: both(due('2026-11-04', 12), goal()) }]);
  for (const [name, paid, hand, closed, options] of rows)
    for (const [when, read, want] of [['open pay period', open, hand], ['saved close', saved, closed]]) {
      if (want === undefined) continue;
      if (global.show) { global.show(name + ', ' + when, () => read(paid, options), want); continue; }
      assert.equal(read(paid, options), want, name + ', ' + when);
      checks++;
    }
  console.log(checks + ' checks passed');
}
if (require.main === module) proveGoalRepaid();
module.exports = { proveGoalRepaid };
