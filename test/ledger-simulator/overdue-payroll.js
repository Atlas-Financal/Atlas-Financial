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

async function proveOverduePayroll() {
  const grace = await readStack(3);
  assert.equal(grace.payroll.actual, null);
  assert.equal(grace.payroll.depositStatus, undefined);
  assert.equal(grace.period.stackSummary.income.total.amount, terms(73).pay / 100);
  assert.match(grace.html, /data-source="stackSummary\.income\.dale\.amount">\$2,314\.42</);

  const late = await readStack(5);
  assert.equal(late.payroll.actual, null);
  assert.equal(late.payroll.depositStatus, 'to-confirm');
  assert.equal(late.payroll.businessDaysLate, 3);
  // Late pay shows the figure (D122): income counts what the bank has really received, here nothing, so Surplus reads low and
  // never high. By hand: received 0 - bills 65.76 + 13.14 = 78.90 - Budget 481.39 - Credit 122.07 = -682.36. Credit: the minimums
  // 34.37 + 11.03 + 80.90 = 126.30, less the 2.11 and 2.12 bought on two of the cards, which the Budget holds (amendment 3.8).
  // With the pay of 2,314.42 the same sum is 1,632.06.
  assert.deepEqual(
    [late.period.stackSummary.income.total.amount, late.period.stackSummary.surplus.amount],
    [null, -682.36],
    '#1701 overdue unpaid payroll supplies no active Stack income; Surplus counts only what the bank received',
  );
  assert.match(late.html, /data-source="stackSummary\.income\.dale\.amount" data-unpublished="true"><\/span>/);
  assert.match(late.html, /data-source="stackSummary\.surplus\.amount">[\u2212-]\$682\.36</u);
  assert.doesNotMatch(late.html, /Surplus after deductions<\/div>[^\n]*class="wf-dash"/u, 'a figure, not a dash');
  assert.equal(late.period.stackSummary.surplus.terms?.credit, late.period.stackSummary.creditBreakdown.total,
    'the overdue payroll hold keeps the independently published Credit deduction');
  // The printed Credit line is paid / total, the sum of its rows, minimum included (D348). By hand each row's total is the larger of its
  // purchases and its minimum: 34.37 (for 2.11), 11.03 and 80.90 (for 2.12 at most), together 126.30, and nothing is paid yet: $0.
  // A fractional total prints with its cents.
  const creditLine = late.html.match(/data-row="credit"[\s\S]*?<\/button>/)[0].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.match(creditLine, /Credit \$0 \/ \$126\.30$/, 'nothing paid of 126.30');

  const short = await readStack(5, 200_000);
  assert.equal(short.payroll.actual, -2000);
  assert.equal(short.payroll.status, 'received');
  assert.equal(short.period.stackSummary.income.total.amount, 2000);
  assert.match(short.html, /data-source="stackSummary\.income\.dale\.amount">\$2,000</);
}

module.exports = { proveOverduePayroll };
