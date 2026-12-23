'use strict';
// OD-029, Amendment 3.11 (a): a pending purchase counts as spent, so it is in this period's Budget and repaying it takes nothing off Surplus.
// Only a payment beyond the posted and the pending purchases (or the minimum, if larger) does. A purchase tagged for a savings goal comes off
// Surplus nowhere (3.5) and is not in Budget, so repaying the card for it is no extra either, pending as posted. Invented data only.
// `node test/test-pending-purchase-no-extra.js`
const Forecast = require('../public/forecast'), Live = require('../scripts/live-plan');
const { world } = require('./fixtures/card-coverage-aggregate-world');
let checks = 0, failures = 0;
const ok = (cond, label, detail = '') => { checks++; if (!cond) failures++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${cond ? '' : ' - ' + detail}`); };

const GOAL = { kind: 'commitment', id: 'trip' }, text = (payee, extra) => ({ payee, original_name: payee, ...extra });
const pay = (amount, date) => [
  ['bills', amount, date, 'cash', text('AB123 TFR-TO C/C', { category_name: 'Transfer', notes: 'card payment: Travel Visa' })],
  ['card', -amount, date, 'credit', text('PAYMENT - THANK YOU', { category_name: 'Transfer' })]];
const buy = (amount, date, shop = 'Invented grocer', extra) => ['card', amount, date, 'purchase', text(shop, extra)];
const pending = (amount, date, shop, extra) => buy(amount, date, shop, { is_pending: true, status: 'pending', ...extra });

// Income 1,000, Budget 150 for groceries (more once more is spent, a possible copy included), one card with a minimum of 25.
function read(rows, options = {}) {
  const x = world(rows, { reserveSavings: true, savingsOpening: 250, windowStart: '2026-09-04', asOf: '2026-09-20', ...options, edit(example) {
    example.data.plan.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 500, confidence: 'confirmed', sinkingFund: true }];
    example.data.plan.savingsEarmarks.pools[0].goalRefs = [GOAL];
    example.accountMap.savingsLinks = { version: 1, anchorRevision: 2, links: [{ tagId: 201, goalRef: GOAL, occurrenceDate: '2026-11-20',
      effectiveFrom: '2026-09-18', effectiveThrough: '2026-12-04' }] };
    example.payload.tags = [{ id: 201, name: 'Invented trip' }];
    ['cashback', 'tdcc', 'triangle', 'mbna'].forEach((id, i) => {
      example.data.debts.push({ id, label: 'Invented ' + id, structure: 'Revolving', secured: false, balance: 0, pending: 0, rate: 0, limit: 1000, statementCloseDay: 17 });
      example.accountMap.mappings.push({ providerAccountId: String(3010 + i), canonical: { collection: 'debts', id }, atlasRole: 'revolving-credit' });
      example.payload.accounts.push({ ...example.payload.accounts[3], id: 3010 + i, name: 'Invented ' + id, balance: 0 });
    });
    for (const account of example.payload.accounts) account.last_fetch = account.plaid_last_successful_update = example.asOf + 'T17:00:00Z';
  } });
  const { data } = Live.fromObservation(x);
  const view = Forecast.recommend(data.plan, Forecast.budgetAsOf(data), Forecast.budgetRecommendInputs(data)).payPeriodViews.find(row => row.role === 'active');
  return [view.stackSummary.surplus.amount, view.balanceAfterDeductions];
}

const shop = 'Invented corner shop', eighty = buy(80, '2026-09-18');
for (const [name, rows, surplus, options] of [
  ['80 posted and 38 pending, 105 paid: inside the 118', [eighty, pending(38, '2026-09-19', shop), ...pay(105, '2026-09-20')], 850],
  ['118 paid: exactly what was bought', [eighty, pending(38, '2026-09-19', shop), ...pay(118, '2026-09-20')], 850],
  ['130 paid: 12 beyond', [eighty, pending(38, '2026-09-19', shop), ...pay(130, '2026-09-20')], 838],
  ['only pending purchases', [pending(80, '2026-09-18'), pending(38, '2026-09-19', shop), ...pay(118, '2026-09-20')], 850],
  ['the 38 posted', [eighty, buy(38, '2026-09-19', shop), ...pay(105, '2026-09-20')], 850],
  ['the 38 disappeared: 105 for 80', [eighty, ...pay(105, '2026-09-20')], 825],
  ['the 38 is taken back by a pending credit of 38', [eighty, pending(38, '2026-09-19', shop), pending(-38, '2026-09-20', shop), ...pay(105, '2026-09-20')], 825],
  ['a pending 80 beside the posted 80 may be its copy: 160 paid, 80 beyond', [eighty, pending(80, '2026-09-19'), ...pay(160, '2026-09-20')], 760],
  ['38 pending, then 42 posted at the same shop (a tip): 140 paid, 18 beyond the 122', [eighty, pending(38, '2026-09-19', shop), buy(42, '2026-09-20', shop), ...pay(140, '2026-09-20')], 822],
  ['an earlier posted visit to the same shop is no copy', [buy(80, '2026-09-18', shop), pending(38, '2026-09-19', shop), ...pay(105, '2026-09-20')], 850],
  // By hand, 38 pending for the goal and 80 of groceries: 105 is less than 38 + 80, so 1,000 - 150 = 850; 130 is 12 beyond the 118: 838.
  // With 150 of groceries the Budget is full: 188 pays 150 + 38, and the 38 still comes off nowhere: 850. In Budget it would be 1,000 - 188 = 812.
  ['a savings goal\'s pending 38 and 80 of groceries, 105 paid: nothing beyond', [eighty, pending(38, '2026-09-19', shop, { tag_ids: [201] }), ...pay(105, '2026-09-20')], 850],
  ['the same, 130 paid: 12 beyond', [eighty, pending(38, '2026-09-19', shop, { tag_ids: [201] }), ...pay(130, '2026-09-20')], 838],
  ['a savings goal\'s pending purchase is not in Budget', [eighty, buy(70, '2026-09-19'), pending(38, '2026-09-19', shop, { tag_ids: [201] }), ...pay(188, '2026-09-20')], 850],
  ['a pending purchase on another card', [eighty, pending(38, '2026-09-19', shop, { account_id: 3013 }), ...pay(105, '2026-09-20')], 825],
  // The next period, minimum due again: 40 paid is 15 beyond it. What is still pending from before payday belongs to the period before.
  ['still pending from the period before', [buy(80, '2026-09-30'), pending(38, '2026-10-01', shop), ...pay(80, '2026-10-01'), ...pay(40, '2026-10-02')], 810,
    { asOf: '2026-10-03', minimumDate: '2026-10-05' }],
]) { const got = read(rows, options); ok(got[0] === surplus && got[1] === surplus, `${name}: ${surplus}`, JSON.stringify(got)); }
console.log(failures ? `\n${failures} of ${checks} FAILED` : `\nAll ${checks} checks passed`);
process.exit(failures ? 1 : 0);
