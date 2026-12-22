'use strict';
// KNOWN RED, one reason, on the after-the-switch list: a ledger read that ends a day before the page's day puts purchases and the card
// payment on top of the Budget allowance (forecast-page-publication.js coreFigures, the plan-only reserve).
// The real reader cannot hand Forecast such a read, so only this hand-made one shows it: the reader ends every read on the page's own day
// (scripts/provider-observe.js lunchMoneyTransactionsUrl: `const end = dateOnly(now)`), a bank a day behind is worked out as of the bank's
// day with the read cut to that same day (scripts/live-plan.js evidenceDayEvaluation), and a kept reading keeps its own day
// (scripts/live-plan.js withLatestCompleteRefresh).
// By hand, with 1,000 of income and one Budget row of 150: Budget is one pot (3.7), what was bought is inside it, and the 25 paid repays
// it (3.8). So Surplus is 1000 - 150 = 850, with 80 + 37 = 117 bought and with only the 80 bought. Invented data only.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const Live = require('../scripts/live-plan');
const { world } = require('./fixtures/card-coverage-aggregate-world');
const { loadStackPage } = require('./lib/budget-page-harness');

async function surplus(rows) {
  const x = world([['card', 80, null, 'purchase'], ...rows, ['bills', 25, null, 'cash', { notes: 'card payment: Travel Visa' }]], {
    edit(w) {
      for (const account of w.payload.accounts) account.last_fetch = w.asOf + 'T17:00:00Z';
      w.payload.transactionWindow.endDate = '2026-09-19';
      w.payload.transactions.forEach(tx => { tx.date = '2026-09-19'; });
      w.payload.accounts[3].last_fetch = '2026-09-19T17:00:00Z';
    },
  });
  const page = await loadStackPage({ data: Live.fromObservation(x).data });
  assert.equal(page.status(), 'rendered');
  return page.context().recommendation.payPeriodViews.find(view => view.start === page.selectedKey()).stackSummary.surplus.amount;
}

(async () => {
  const unsorted = ['card', 37, null, 'purchase', { payee: 'Invented merchant', category_name: null }];
  await test('a ledger read that ends a day early leaves Surplus at 1000 - 150 = 850', async () => assert.equal(await surplus([unsorted]), 850));
  await test('and with only the 80 of groceries bought', async () => assert.equal(await surplus([]), 850));
})();
