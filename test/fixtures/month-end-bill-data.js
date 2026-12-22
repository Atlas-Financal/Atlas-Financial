'use strict';
// Invented values and identifiers; real evidence supplies identity/timing only.
const source = require('./card-backfill-data');
const { withBillHistory } = require('../lib/invented-bill-history');
module.exports = function fixture(postedOn = '2026-09-29') {
  const x = source();
  x.asOf = '2026-09-30';
  x.data.debts = []; x.data.plan.obligations = [];
  x.data.plan.budget.categories = [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 0, confidence: 'confirmed' }];
  x.data.plan.bills = [
    { id: 'tdfees', label: 'Invented paired account fees', frequency: 'monthly', day: 30,
      amount: 24, payingAccount: 'chequing-a', confidence: 'confirmed' },
    { id: 'google-storage-100gb', label: 'Invented storage bill', frequency: 'monthly', day: 31,
      amount: 4, payingAccount: 'chequing-a', confidence: 'confirmed', budgetCategory: 'subscriptions' }
  ];
  x.accountMap.mappings = x.accountMap.mappings.slice(0,3);
  x.accountMap.mappings.push({ providerAccountId: '3005', atlasRole: 'household-external', externalId: 'tennis-income' });
  x.payload.accounts = x.payload.accounts.slice(0,3);
  x.payload.accounts.forEach((a,i) => { a.balance = [488, -23, 0][i]; a.updated_at = x.asOf + 'T17:00:00Z'; a.balance_last_update = x.asOf + 'T17:00:00Z'; });
  x.payload.fetchedAt = x.asOf + 'T18:00:00Z';
  x.payload.transactionWindow.endDate = x.asOf;
  x.payload.transactions = [
    { id: 82001, account_id: 3001, payee: 'MONTHLY ACCOUNT FEE', amount: 12 },
    { id: 82002, account_id: 3002, payee: 'MONTHLY ACCOUNT FEE', amount: 12 },
    { id: 82003, account_id: 3002, payee: 'O.D.P. FEE', amount: 7, category_name: 'Overdraft fees' },
    { id: 82004, account_id: 3005, payee: 'MONTHLY ACCOUNT FEE', amount: 6 },
    { id: 82005, account_id: 3005, payee: 'CHQ RETURN FEE', amount: 3 },
    { id: 82006, account_id: 3002, payee: 'Google', original_name: 'SERVICE _V', amount: 4, category_name: 'Online Purchases' }
  ].map(t => ({ date: postedOn, currency: 'cad', is_pending: false, category_name: 'Other bank fees', ...t }));
  // Bills rule (Dec 16; TL D24, D59): a payee name alone does not pay a bill; a note naming it, its recurring link, or the same merchant with an earlier payment does.
  // The storage bill was paid the month before, read in the 200-day history.
  x.payload = withBillHistory(x.payload, [{ id: 82000, account_id: 3002, date: '2026-08-31', payee: 'Google', original_name: 'SERVICE _V',
    amount: 4, currency: 'cad', is_pending: false, category_name: 'Online Purchases' }]);
  return x;
};
