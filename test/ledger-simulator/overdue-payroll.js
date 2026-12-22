'use strict';

const assert = require('node:assert/strict');
const { date, ids, providerId, terms, world } = require('./household');
const { observation } = require('./replay');
const { loadStackPage } = require('../lib/budget-page-harness');

// #1701, audit item 9. The simulator places the scheduled pay on Fri Oct 9.
// Supply neither its provider row nor its cash until the invented short pay.
async function readStack(day, receiptCents = 0) {
  const seed = 73;
  const input = world(seed, day, []);
  const salary = input.payload.transactions.find(row => row.category_id === ids.Payroll);
  assert.ok(salary, 'the simulator fixture must have a payday to displace');
  assert.equal(salary.date, date(0));
  const bills = input.payload.plaid_accounts.find(account => account.id === providerId('bills'));
  assert.ok(bills);
  const observedCents = Math.round(Number(bills.balance) * 100) - terms(seed).pay + receiptCents;
  bills.balance = (observedCents / 100).toFixed(2);
  if (receiptCents) {
    salary.date = date(3); // Monday, one business day late and within the plain receipt window.
    salary.amount = (-receiptCents / 100).toFixed(2);
  } else {
    input.payload.transactions = input.payload.transactions.filter(row => row !== salary);
  }
  const reading = await observation(seed, day, [], null, input);
  assert.ok(reading.qualified, 'the late-pay case needs a qualified simulator observation');
  const page = await loadStackPage({ data: reading.data });
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectedKey(), date(0));
  const period = page.context().recommendation.payPeriodViews.find(view => view.start === date(0));
  return { period, payroll: period.income.find(row => row.id === 'payroll'), html: page.blockHtml('waterfall') };
}

// Surplus = income - Bills - Budget - Credit, worked by hand from this invented world.
//   Bills  65.76 + 13.14 = 78.90
//   Budget 300 groceries + 100 restaurants + 3 x 27.13 (fuel, household, pets: the rows the household's Budget page has) = 481.39.
//          The day-0 groceries 2.11 and 2.12 are inside it.
//   Credit one amount per card, the larger of purchases and minimum (amendment 3.8): max(2.11, 34.37) + max(2.12, 11.03) + 80.90 = 126.30.
//          The Budget already holds 2.11 + 2.12 = 4.23 of it, so the deduction is 126.30 - 4.23 = 122.07.
//   Together 78.90 + 481.39 + 122.07 = 682.36.
const DEDUCTIONS = { bills: 78.9, household: 481.39, mortgage: 0, credit: 122.07 };

function assertStack({ period, html }, income, surplus, printed) {
  const figure = period.stackSummary.surplus;
  assert.deepEqual({ ...figure.terms }, { income, ...DEDUCTIONS }, 'the deductions do not move with the pay');
  assert.equal(figure.amount, surplus);
  const row = name => {
    const part = html.split('data-row="' + name + '"')[1];
    assert.ok(part, 'the ' + name + ' row is on the page');
    return part.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  };
  assert.ok(row('surplus').includes('Surplus after deductions ' + printed), 'the printed Surplus: ' + row('surplus').slice(0, 120));
  assert.ok(row('credit').includes('Credit $0 / $126.30 '), 'the printed Credit line: ' + row('credit').slice(0, 120));
  assert.equal(period.stackSummary.creditBreakdown.total, DEDUCTIONS.credit, 'the breakdown adds to the same Credit deduction');
}

async function proveOverduePayroll() {
  const grace = await readStack(3);
  assert.equal(grace.payroll.actual, null);
  assert.equal(grace.payroll.depositStatus, undefined);
  assert.equal(grace.period.stackSummary.income.total.amount, terms(73).pay / 100);
  assert.match(grace.html, /data-source="stackSummary\.income\.dale\.amount">\$2,314\.42</);
  assertStack(grace, 2314.42, 1632.06, '+$1,632.06'); // 2314.42 - 682.36

  const late = await readStack(5);
  assert.equal(late.payroll.actual, null);
  assert.equal(late.payroll.depositStatus, 'to-confirm');
  assert.equal(late.payroll.businessDaysLate, 3);
  // The planned pay supplies nothing once it is overdue: neither the income figures nor Surplus count it. Surplus keeps a number, with only
  // the pay that has arrived (none) in it (amendment 3.3, decision 1), so it can be low, never high: 0 - 682.36.
  assert.equal(late.period.stackSummary.income.total.amount, null, '#1701 overdue unpaid payroll cannot supply active Stack income');
  assert.equal(late.period.stackSummary.surplus.incomeBasis, 'verified-only');
  assert.match(late.html, /data-source="stackSummary\.income\.dale\.amount" data-unpublished="true"><\/span>/);
  assert.doesNotMatch(late.html, /2,314/, 'the pay that did not arrive is printed nowhere');
  assert.match(late.html, /data-source="stackSummary\.surplus\.terms\.income">\$0</, 'Total income counts the $0 that arrived');
  assertStack(late, 0, -682.36, '−$682.36');

  const short = await readStack(5, 200_000);
  assert.equal(short.payroll.actual, -2000);
  assert.equal(short.payroll.status, 'received');
  assert.equal(short.period.stackSummary.income.total.amount, 2000);
  assert.match(short.html, /data-source="stackSummary\.income\.dale\.amount">\$2,000</);
  assertStack(short, 2000, 1317.64, '+$1,317.64'); // 2000 - 682.36
}

module.exports = { proveOverduePayroll };
