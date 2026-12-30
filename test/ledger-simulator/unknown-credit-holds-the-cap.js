'use strict';

// A credit into Bills that the ledger has not named raised the weekly spending cap: 1,300.00 took it from 1,530 to 1,555. Rule
// (amendment 3.3, decision 4): "no spending permission, transfer or sweep amount, and no card minimum marked paid, from
// unidentified evidence." The credit is ignored, not subtracted: the cap is the one without it, never lower.
//
// Hand values, the world of second-earner-pay-by-payer (seed 73), read Fri 2026-10-16, the day after the Thu payday. Without any
// credit: income 2,314.42 + 1,300.00 = 3,614.42, less deductions 682.36 = Surplus 2,932.06, and seven days are left in the pay
// period, so the cap of 1,530 a week gives 1,530 x 7 / 7 = 1,530.00. The Bills balance shows every posted credit.
const assert = require('node:assert/strict');
const { read, pay, atSource, moved } = require('./second-earner-pay-by-payer');
const { every } = require('./second-earner-unproven-credit-movable');

const PERIOD = '2026-10-09', DAY = 7;
let nextId = 951000;
const credit = (amount, when, label = 'Transfer', extra = {}) => ({ id: ++nextId, key: 'bills', cents: -Math.round(amount * 100), label,
  payee: 'Invented sender', when, sync: when, ...extra });
const facts = reading => ({ cap: reading.recommendation.weekly, weekly: reading.recommendation.paydayAllocation.weeklyCap,
  permission: reading.recommendation.paydayAllocation.spendPermission, surplus: reading.period(PERIOD).surplus });
const bills = reading => reading.recommendation.defaultView.billsAccountPeriodBalance.observedCash;

async function proveUnknownCreditHoldsTheCap() {
  const control = await read(DAY, []), plain = facts(control);
  assert.deepEqual(plain, { cap: 1530, weekly: 1530, permission: 1530, surplus: 2932.06 }, 'hand values without a credit');
  const ignored = async (rows, amount, why, day = DAY, expected = plain, without = control) => {
    const reading = await read(day, rows);
    assert.equal(reading.plan, 'live', why);
    assert.deepEqual(facts(reading), expected, why + ': cap, permission and Surplus');
    assert.equal(Math.round(bills(reading) * 100), Math.round((bills(without) + amount) * 100), why + ': the balance shows it');
    return reading;
  };
  // One unknown credit, by size, filed as a transfer nobody can pair or not filed at all.
  for (const amount of [1300, 1337.40, 400, 50, 25]) await ignored([credit(amount, 5)], amount, 'unknown transfer of ' + amount);
  for (const amount of [1337.40, 50]) await ignored([credit(amount, 5, 'Uncategorised')], amount, 'not filed, ' + amount);
  await ignored([credit(1300, 5, 'Transfer', { payee: 'QX731 TFR-FR' })], 1300, 'a bank reference with no other side');
  await ignored([credit(1300, 5), credit(1337.40, 6)], 2637.40, 'two unknown credits');
  // Filed as pay or income, but Forecast itself cannot tell whether it is the planned pay, so Surplus leaves it out: 1,555 for
  // one and 1,580 for two before.
  for (const label of ['Payroll', 'Income']) for (const amount of [1308, 1337.40]) await ignored([credit(amount, 5, label)], amount, label + ' from a stranger, ' + amount);
  // The amount to move, everywhere it is published: 128.90 without a credit, 191.30 before with this one, now blank. Income that
  // Surplus counts as Other income is identified and stays as before: 62.40 is in Surplus and in the amount to move.
  every(control, 128.90, 'no credit');
  const held = await ignored([credit(1337.40, 5, 'Payroll')], 1337.40, 'filed under Payroll, unrelated payer');
  every(held, null, 'filed under Payroll, unrelated payer');
  for (const label of ['Payroll', 'Income']) for (const [amount, surplus, movable] of [[62.40, 2994.46, 191.30], [50, 2982.06, 178.90], [25, 2957.06, 153.90]]) {
    const counted = await read(DAY, [credit(amount, 5, label)]);
    assert.deepEqual(facts(counted), { ...plain, surplus }, label + ' ' + amount + ' counts as Other income');
    every(counted, movable, label + ' ' + amount);
  }
  // Within five dollars the owner's near-amount rule does identify it as the pay: the cap moves, as before.
  assert.equal(facts(await read(DAY, [credit(1304, 5, 'Payroll')])).cap, 1555, 'control: the near-amount rule');
  await ignored([credit(1337.40, 5, 'Payroll'), credit(1290, 6, 'Payroll', { payee: 'Other sender' })], 2627.40, 'two strangers');
  // The day before payday the control is 1,545 and 1,545 x 9 / 7 = 1,986.43.
  const early = await read(5, []);
  assert.deepEqual(facts(early), { cap: 1545, weekly: 1545, permission: 1986.43, surplus: 2932.06 }, 'hand values on Oct 14');
  await ignored([credit(1300, 5)], 1300, 'unknown the day before payday', 5, facts(early), early);

  // Pending, then posted, then named by the ledger the next day.
  const pending = credit(1337.40, 5, 'Transfer', { pending: true, until: 6 });
  await ignored([pending], 0, 'pending', 5, facts(early), early);
  await ignored([pending, credit(1337.40, 6)], 1337.40, 'posted');
  const named = facts(await read(DAY, [credit(1337.40, 6, 'Reimbursement')]));
  assert.ok(named.cap > plain.cap, 'named: the cap rises, as today');
  assert.equal(named.surplus, plain.surplus, 'named as a reimbursement: Surplus as today');

  // Beside the real pay on payday: exactly what the real pay supports.
  const paid = await read(DAY, [pay(6, 1337.40)]), real = facts(paid);
  assert.equal(real.surplus, 2969.46);
  assert.ok(real.cap > plain.cap, 'control: a proven pay raises the cap');
  await ignored([pay(6, 1337.40), credit(400, 6)], 400, 'beside the real pay', DAY, real, paid);
  const carried = facts(await read(DAY, [atSource(4, 1337.40), ...moved(5, 1337.40)]));
  assert.deepEqual(carried, real, 'control: a proven pay moved in from the other account');

  // A top-up from the household's own account moves nothing: the money was already counted.
  const topUp = ref => [{ ...credit(-1300, 5), key: 'weekly', payee: ref ? 'QX731 TFR-TO' : 'Invented move' },
    { ...credit(1300, 5), payee: ref ? 'QX731 TFR-FR' : 'Invented move' }];
  const movable = reading => reading.recommendation.paydayAllocation.movable;
  const proven = await read(DAY, topUp(true)), unproven = await read(DAY, topUp(false)), sent = await read(DAY, [topUp(false)[0]]);
  assert.deepEqual([facts(proven).cap, movable(proven)], [1530, 128.90], 'an own-account top-up, one bank reference on both sides');
  // Without the reference nothing proves it: the amount to move is blank, and the cap is what the 1,300 out of the other account
  // gives by itself, 25 lower.
  assert.deepEqual([facts(unproven).cap, facts(sent).cap, movable(unproven)], [1505, 1505, null], 'an own-account top-up without a reference');

  // The same top-up when its other side arrives a day later. Fri 16: only the credit is there, so the cap stays 1,530 and the amount
  // to move is blank. Sat 17: both sides are there and every figure is the ordinary top-up's: (1,530 + 5) x 6 / 7 = 1,315.71.
  {
    const [out, into] = topUp(true).map(row => ({ ...row, when: DAY, sync: DAY }));
    assert.equal(movable(await ignored([into], 1300, 'other side not there yet')), null);
    const ordinary = await read(DAY + 1, [out, into]), listed = await read(DAY + 1, [into, { ...out, sync: DAY + 1 }]);
    assert.deepEqual([facts(ordinary).cap, facts(ordinary).permission], [1530 + 5, 1315.71], 'hand values on Oct 17');
    assert.deepEqual({ ...facts(listed), movable: movable(listed) }, { ...facts(ordinary), movable: movable(ordinary) }, 'arrived a day later');
    assert.equal(typeof movable(listed), 'number');
  }
  // The other side never arrives: held to the end of the pay period, and the page still shows its figures. Changed expectation (#2509,
  // owner, 2026-12-24, #821 8046269845, no. 2): on Wed Oct 21 the three business days for the Thu Oct 15 pay are over (Tue Oct 20), so the
  // second pay that never came has left income and Surplus. By hand: 2,314.42 - 682.36 = 1,632.06. It was 3,614.42 and 2,932.06.
  const later = await read(DAY + 5, []);
  const never = await ignored([topUp(true)[1]], 1300, 'other side never arrives', DAY + 5, facts(later), later);
  for (const text of ['income\\.total\\.amount">\\$2,314<', 'bills\\.other">\\$79<', 'surplus\\.terms\\.household">\\$481<', 'surplus\\.amount">\\+\\$1,632<']) {
    assert.match(never.html, new RegExp('data-source="stackSummary\\.' + text), 'the page shows ' + text);
  }
  const { stackSummary: shown, balanceAfterDeductions } = never.recommendation.payPeriodViews.find(view => view.start === PERIOD);
  assert.deepEqual([shown.income.total.amount, shown.bills.other, shown.surplus.terms.household, shown.surplus.amount, balanceAfterDeductions], [2314.42, 78.9, 481.39, 1632.06, 1632.06], 'and to the cent');
}

module.exports = { proveUnknownCreditHoldsTheCap };
