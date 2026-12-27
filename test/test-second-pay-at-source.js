'use strict';
// The second pay often waits one to five days in the pay account before it is moved to Bills. Off plan it was not counted there, so
// the page showed the plan although the pay was known. The rule (Amendment 3.3; job of 2026-12-22): a posted deposit whose own bank
// text carries the bank's word for pay counts at the amount deposited, once, from the day it is posted. Moving it changes nothing.
// Not proven, pending, foreign, taken back, or two of them for one payday: the plan, as before. An expense repayment from the
// same employer is no pay and no second candidate.
//
// Hand arithmetic, the world of ledger-simulator/second-earner-pay-by-payer: pay period Fri Oct 9 to Thu Oct 22, payday Thu Oct 15.
//   first earner 2,314.42; planned second pay 1,300.00; deductions 682.36.
//   plan 2,314.42 + 1,300.00 = 3,614.42, Surplus 2,932.06. 1,337.40: 3,651.82 and 2,969.46. 1,262.60: 3,577.02 and 2,894.66.
//   both, on two paydays: 2,314.42 + 2,600.00 = 4,914.42 and 4,232.06.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { read, atSource, moved, pay } = require('./ledger-simulator/second-earner-pay-by-payer');
const incomeRules = require('./fixtures/budget-income-receipts').rules;

const PERIOD = '2026-10-09', NEXT = '2026-10-23', ONE = 2314.42;
const PLAN = [1300, 3614.42, 2932.06], OVER = [1337.4, 3651.82, 2969.46], UNDER = [1262.6, 3577.02, 2894.66];
const PAY = 'Invented studio payroll', EXPENSE = 'Invented studio expenses'; // the employer, then the bank's word

// A deposit in the pay account: the bank's own text, and the name shown in the ledger when somebody changed it.
const deposit = (when, amount, bank = PAY, shown = bank, extra = {}) => {
  const { raw, ...rest } = extra;
  return Object.assign(atSource(when, amount, shown), rest, { raw: { original_name: bank, ...raw } });
};
const out = (when, amount, payee) => Object.assign(moved(when, amount, null)[0], { payee });

async function shows(day, rows, [second, income, surplus], why, payday) {
  const reading = await read(day, rows, payday), view = reading.period(PERIOD);
  assert.equal(reading.plan, 'live', why);
  const counted = view.pay.reduce((sum, row) => sum + (row.actual == null ? row.amount : -row.actual), 0);
  assert.deepEqual([Math.round(counted * 100) / 100, view.income, view.surplus, view.other], [second, income, surplus, 0], why);
  const text = '$' + second.toLocaleString('en-CA', { minimumFractionDigits: second % 1 ? 2 : 0 });
  assert.match(reading.html, new RegExp('data-source="stackSummary\\.income\\.\\w+\\.amount">' + text.replace(/[$.]/g, '\\$&') + '</span>'),
    why + ': the printed page says ' + text);
  return reading;
}

test('a posted pay deposit counts at its amount while it waits, before and after payday', async () => {
  await shows(4, [], PLAN, 'nothing deposited');
  for (const [amount, figures] of [[1337.40, OVER], [1262.60, UNDER]]) {
    for (const [posted, day] of [[4, 4], [4, 5], [6, 6], [6, 9]]) {
      const { period, pays } = await shows(day, [deposit(posted, amount)], figures, amount + ' posted on day ' + posted + ', read on day ' + day);
      assert.deepEqual([period(PERIOD).row.alreadyInCash, pays], [false, []], 'not in Bills yet');
    }
  }
});

test('the figure never moves on the way to Bills, with or without a shared bank reference', async () => {
  for (const [amount, figures] of [[1337.40, OVER], [1262.60, UNDER]]) {
    for (const [reference, name] of [['QX731', 'one reference'], [null, 'no reference']]) {
      const rows = [deposit(4, amount), ...moved(6, amount, reference)];
      for (const day of [4, 5, 6, 7, 11]) {
        await shows(day, rows.filter(row => row.when <= day), figures, amount + ', ' + name + ', day ' + day);
      }
    }
    await shows(7, [deposit(4, amount), ...moved(6, 1000, null)], figures, amount + ', only 1,000 of it moved');
  }
});

test('an expense repayment from the same employer changes nothing', async () => {
  const expenses = [deposit(2, 212.35, EXPENSE), deposit(2, 48.10, EXPENSE)];
  await shows(6, expenses, PLAN, 'expenses only');
  await shows(6, [deposit(6, 1337.40, EXPENSE)], PLAN, 'one expense as large as a pay');
  await shows(6, [...expenses, deposit(6, 1337.40)], OVER, 'two early expenses and the pay on payday');
  // Shown under the pay's name in the ledger: the bank's text still tells them apart.
  await shows(6, [deposit(6, 1290, EXPENSE, PAY)], PLAN, 'an expense shown as pay');
  await shows(6, [deposit(5, 1298, EXPENSE, PAY)], PLAN, 'an expense shown as pay, near the plan');
  await shows(6, [deposit(5, 1290, EXPENSE, PAY), deposit(6, 1337.40)], OVER, 'an expense shown as pay beside the pay');
});

test('the bank\'s text is the proof, not the name shown', async () => {
  await shows(6, [deposit(6, 1337.40, PAY, 'Invented tennis club')], OVER, 'the pay under another name');
  await shows(6, [deposit(6, 1337.40, '  INVENTED  STUDIO PAYROLL 004417 ')], OVER, 'capitals, spaces and a number at the end');
  for (const [bank, why] of [['Invented studio', 'no word after the employer'], ['Payroll', 'no employer'], [null, 'no bank text'],
    ['Invented studio payroll adjustment', 'more than the pay word'], ['Invented stranger payroll', 'another payer']]) {
    await shows(6, [deposit(6, 1337.40, bank, PAY)], PLAN, why);
  }
});

test('pending, foreign, taken back, sorted as a transfer, or not one pay: the plan', async () => {
  await shows(6, [deposit(6, 1337.40, PAY, PAY, { pending: true, until: 9 })], PLAN, 'pending');
  await shows(6, [deposit(6, 1337.40, PAY, PAY, { label: 'Transfer' })], PLAN, 'sorted as a transfer');
  for (const payee of ['Invented studio payroll', 'Invented reversal']) {
    await shows(7, [deposit(5, 1337.40), out(6, 1337.40, payee)], PLAN, 'taken back: ' + payee);
  }
  for (const amount of [650, 2600]) await shows(6, [deposit(6, amount)], PLAN, amount + ' is half or twice the plan');
  await shows(7, [deposit(5, 1337.40), deposit(6, 1290)], PLAN, 'two pay deposits for one payday');
  await shows(7, [deposit(5, 1337.40), deposit(6, 1337.40)], PLAN, 'two equal pay deposits for one payday');
  // Changed expectation (#2509, owner, 2026-12-24): later than three business days, a pay counts once in the period it lands. Here that is its
  // payday's own period, so it takes the plan's place. It was the plan, 3,614.42 and 2,932.06.
  await shows(13, [deposit(13, 1337.40)], OVER, 'five business days after the payday');
  await shows(7, [deposit(6, 1337.40), deposit(6, 90, PAY, PAY, { label: 'Transfer' })], OVER, 'a transfer from the employer beside the pay');
});

test('foreign currency is never the pay', async () => {
  const reading = await read(6, [deposit(6, 1337.40, PAY, PAY, { raw: { currency: 'usd' } })]);
  assert.equal(reading.data.liveOverlay.currentPeriodActuals.salarySourceReceipts, undefined);
  assert.equal(reading.period(PERIOD).row.actual ?? null, null);
});

test('each payday has its own deposit: across a period edge, and two paydays in one period', async () => {
  // Payday Fri Oct 23, deposited on Thu Oct 22: the pay of the next period.
  const early = await read(13, [deposit(13, 1337.40)], 23);
  assert.deepEqual([early.period(PERIOD).income, early.period(NEXT).income], [ONE, 3651.82]);
  // Paydays Mon Oct 12 and Wed Oct 21, one deposit each. Changed expectation (#2509, owner, 2026-12-24, no. 2): on Oct 21 the wait for Oct 12 is
  // over (Oct 15), so a pay that never came for it is planned no more. Each figure below without it is 1,300.00 lower than before.
  const two = (rows, first = 12, second = 21) => read(12, rows, first, w => {
    const [stream, rule] = [w.income.at(-1), w.identityRules.at(-1)], id = incomeRules[2].eventId;
    w.income.push({ ...stream, id, day: second });
    w.identityRules.push({ ...rule, eventId: id });
  });
  const figures = reading => [reading.period(PERIOD).income, reading.period(PERIOD).surplus];
  assert.deepEqual(figures(await two([])), [3614.42, 2932.06], 'only the second still planned at 1,300.00');
  assert.deepEqual(figures(await two([deposit(3, 1337.40)])), [4951.82, 4269.46], 'the first at its amount, the second planned');
  assert.deepEqual(figures(await two([deposit(12, 1262.60)])), [3577.02, 2894.66], 'the second at its amount, the first not come');
  assert.deepEqual(figures(await two([deposit(3, 1337.40), deposit(12, 1262.60)])), [4914.42, 4232.06], 'each at its own amount');
  assert.deepEqual(figures(await two([deposit(3, 1337.40), deposit(12, 1337.40)])), [4989.22, 4306.86], 'two equal ones, one each');
  // Two deposits for the second payday never fill in for the first, and one that fits both paydays proves neither.
  assert.deepEqual(figures(await two([deposit(11, 1337.40), deposit(12, 1290)])), [3614.42, 2932.06], 'two for one payday: it stays planned, the first has not come');
  assert.deepEqual(figures(await two([deposit(8, 1337.40)], 15, 20)), [3614.42, 2932.06], 'one that fits Oct 15 and Oct 20: the second still planned');
});

test('a pay that is already proven in Bills is not read again in the pay account', async () => {
  await shows(7, [deposit(5, 1337.40), pay(6, 1262.60)], UNDER, 'paid into Bills, and one more at the source');
});
