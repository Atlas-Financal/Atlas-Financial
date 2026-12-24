'use strict';
// KNOWN RED (D310), a real fault, reads too low. The smallest invented household that shows it is the benchmark's budget case
// (test/fixtures/budget-surface-data.js): the Bills account holds 1,215 after payroll came in and a 1,400 mortgage went out on
// 08-15, and only that debit's name ties it to the mortgage. D24: a first payment with no earlier own payment, note or link does
// not settle a bill, so the mortgage stays due, and its cash is already out of the 1,215 (bill-payment-in-opening). Surplus
// honours that; the Bills period balance takes the 1,400 off a second time.
//   right: observed 1,215 + still to come in 1,450 - bills still to leave Bills (hydro 120 + card minimum 60 + internet 85 = 265)
//          - household hold 730 = 1,670.   printed today: 1,215 + 1,450 - 1,665 - 730 = 270.
const assert = require('node:assert/strict');
const { runCase } = require('../scripts/live-refresh-benchmark');

(async () => {
  const { forecast } = await runCase('budget');
  const view = forecast.payPeriodViews.find(row => row.role === 'active');
  const balance = view.billsAccountPeriodBalance;
  assert.equal(balance.observedCash, 1215);
  assert.equal(balance.futureIncome, 1450);
  assert.equal(balance.household.target, 730);
  const mortgage = view.bills.find(row => row.id === 'mortgage');
  assert.equal(mortgage.status, 'still due', 'D24: the name-only payment leaves the mortgage due');
  assert.equal(balance.amount, 1215 + 1450 - 265 - 730, 'the 1,400 is already out of the observed 1,215 and must not be taken off again');
})().catch(error => { console.error(error); process.exitCode = 1; });
