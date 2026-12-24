'use strict';
/* KNOWN RED (D778), a real fault that reads TOO HIGH, fix before January 15, 2027. Not run by the required check.
 *
 * Three checks, moved unchanged from test/test-stack-summary-surplus.js. Pay of 1,400 arrives on October 9, the Budget is 400, and 65 of that
 * pay is sent back on October 13. A pay deposit sent back undoes income, so by hand 1,400 - 65 - 400 = 935. The page still counts it:
 * Surplus and Balance After Deductions read 1,000, 65 TOO HIGH.
 *
 * When they are green, put them back in that file and delete this one.
 *
 * Invented data only. `node test/test-returned-pay-surplus.js` */
const H = require('./acceptance/harness.js');
const Forecast = require('../public/forecast.js');
const { loadStackPage } = require('./lib/budget-page-harness');

let failures = 0, checks = 0;
const ok = (cond, label, detail) => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label} — ${detail}`);
};

async function returnedPay() {
  const w = H.baseWorld();
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ date: '2026-10-13', amount: 65, category: 'Payroll', account: 'chequing-a', payee: 'Invented returned deposit' })];
  w.accounts.find(row => row.id === 'chequing-a').value -= 65;
  const { data, error } = H.dataOf(w);
  if (error) throw error;
  const page = await loadStackPage({ data, Forecast });
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const label = 'returned income with no spending row';
  ok(page.status() === 'rendered' && view.stackSummary.surplus.amount === 935
    && (view.householdBudget.find(r => r.id === 'other-spending')?.spent ?? 0) === 65
    && !Object.hasOwn(view.stackSummary.surplus.terms, 'unexplainedPostedCash'),
  `${label}: Stack publishes the independent ledger result`, JSON.stringify(view.stackSummary.surplus));
  const stackText = /data-source="stackSummary\.surplus\.amount">([^<]+)</.exec(page.blockHtml('waterfall'))?.[1];
  ok(Number(stackText?.replace(/−/g, '-').replace(/[^\d.-]/g, '')) === 935,
    `${label}: the Stack row renders the published result to the cent`, stackText);
  ok(view.balanceAfterDeductions === 935,
    `${label}: Balance After Deductions stays at its existing independent amount`, String(view.balanceAfterDeductions));
}

returnedPay().then(() => {
  console.log(`\n${failures ? 'FAIL' : 'PASS'} a pay deposit sent back (${checks - failures}/${checks})`);
  if (failures) process.exitCode = 1;
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
