'use strict';

// #1760 (Dale, #821, 2026-11-30: "both"): a purchase the ledger files under
// Shopping is in the Shopping row, not Other spending, and an owner tag or
// note on it also counts it toward that person's guilt-free allowance.
// Neither overrides the other, and the household total counts it once.
//
// Atlas only reads (rule 17): the category, tag and note all come from the
// invented ledger rows below. Invented household only; every figure is
// reasoned by hand from the purchases (31, 29, 11 and 17), never read back
// from the code under test.
//
// The case drives the invented ledger through the production provider reader
// (Live.fromObservation), Forecast, and the real Stack page scripts (the
// Budget card and the Shopping row's sheet), the path a household reads.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const Forecast = require('../../public/forecast');
const { loadStackPage } = require('../lib/budget-page-harness');

const SHOPPING = 31;      // Shopping, no owner evidence
const DALE_TAGGED = 29;   // Shopping, tagged Dale
const AMANDA_NOTED = 11;  // Shopping, note names Amanda
const GROCERY_TAGGED = 17; // Groceries, tagged Dale: the category stays Groceries
const COUNTED_ONCE = SHOPPING + DALE_TAGGED + AMANDA_NOTED + GROCERY_TAGGED; // 88

function world() {
  const w = H.baseWorld('2026-10-14');
  w.windowStart = '2026-07-01';
  w.categories = [...w.categories, { id: 301, name: 'Shopping' }];
  w.budget = [
    { id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 90,
      confidence: 'confirmed', from: ['Groceries'] },
    { id: 'shopping', label: 'Shopping', class: 'discretionary', plannedMonthly: null,
      confidence: 'confirmed', from: ['Shopping', 'Personal'] },
    { id: 'dale-guilt-free', label: 'Dale guilt-free spending', class: 'discretionary', plannedPayday: 150,
      confidence: 'confirmed', from: ['Dale'] },
    { id: 'amanda-guilt-free', label: 'Amanda guilt-free spending', class: 'discretionary', plannedPayday: 150,
      confidence: 'confirmed', from: ['Amanda'] },
  ];
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ id: 700001, date: '2026-10-12', amount: SHOPPING, payee: 'Invented shop one', account: 'chequing-b',
      raw: { category_id: 301 } }),
    H.lm({ id: 700002, date: '2026-10-12', amount: DALE_TAGGED, payee: 'Invented shop two', account: 'chequing-b',
      raw: { category_id: 301 }, tags: ['Dale'] }),
    H.lm({ id: 700003, date: '2026-10-13', amount: AMANDA_NOTED, payee: 'Invented shop three', account: 'chequing-b',
      raw: { category_id: 301 }, notes: 'for Amanda' }),
    H.lm({ id: 700004, date: '2026-10-13', amount: GROCERY_TAGGED, payee: 'Invented grocer', account: 'chequing-b',
      category: 'Groceries', tags: ['Dale'] }),
  ];
  return w;
}

async function proveShoppingRowLedgerCategory() {
  H.resetCaptures();
  const { data, error } = H.dataOf(world());
  assert.equal(error, null, 'the live overlay is applied');
  const advice = Forecast.recommend(data.plan, data.plan.opening.asOf, Forecast.budgetRecommendInputs(data, {}));
  const current = (advice.payPeriodViews || []).find(v => v.start === '2026-10-09');
  assert.ok(current, 'the current pay period is published');
  const rows = current.householdBudget || [];
  const row = id => rows.find(r => r && r.id === id);
  const ids = list => (list || []).map(r => Number(r.amount)).sort((a, b) => a - b);

  // The Shopping row: what the ledger files under Shopping with no owner evidence is counted here once.
  const shopping = row('shopping');
  assert.ok(shopping, 'the Shopping row is published (old behaviour: no row, the purchase sat in Other spending)');
  assert.equal(shopping.spent, SHOPPING, 'Shopping spent is the one untagged Shopping purchase');
  assert.equal(shopping.hold, SHOPPING, 'with no target, what is spent is what is held');
  assert.deepEqual(ids(shopping.recon), [SHOPPING], 'the Shopping list is exactly what Shopping counts');
  assert.equal(shopping.reconMatchesSpent, true, 'the list reconciles to the published Spent');
  const other = rows.find(r => r && r.otherSpending);
  assert.equal(other ? Number(other.spent) : 0, 0, 'nothing the ledger files under Shopping is in Other spending');

  // Both facts count: the owner evidence also counts the purchase toward the person's allowance.
  assert.equal(row('dale-guilt-free').spent, DALE_TAGGED, 'the Dale tag counts the 29 toward Dale (not the Groceries 17)');
  assert.equal(row('amanda-guilt-free').spent, AMANDA_NOTED, 'the Amanda note counts the 11 toward Amanda');
  assert.equal(row('groceries').spent, GROCERY_TAGGED, 'a Groceries purchase stays Groceries, whatever tag it carries');

  // ...and the purchases are listed in the Shopping row, apart, naming the allowance that counts them.
  assert.deepEqual(ids(shopping.alsoCounted), [AMANDA_NOTED, DALE_TAGGED].sort((a, b) => a - b),
    'the tagged and noted Shopping purchases are listed in the Shopping row');
  assert.deepEqual((shopping.alsoCounted || []).map(r => [Number(r.amount), r.countedInLabel]).sort((a, b) => a[0] - b[0]),
    [[AMANDA_NOTED, 'Amanda guilt-free spending'], [DALE_TAGGED, 'Dale guilt-free spending']]);

  // Counted once: the rows add to the four purchases, and the household figure the budget publishes agrees.
  const sum = rows.reduce((total, r) => total + (Number(r.spent) || 0), 0);
  assert.equal(Math.round(sum * 100), COUNTED_ONCE * 100, 'every purchase is counted once across the rows');
  assert.equal(current.budgetProgress.household.actual.amount, COUNTED_ONCE,
    'the published household actual counts the four purchases once');

  // The page a household reads: the Budget card lists the Shopping row, and its sheet lists the purchases.
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  assert.ok(page.periodKeys().includes('2026-10-09'));
  if (page.selectedKey() !== '2026-10-09') page.selectPeriod('2026-10-09');
  const ctx = page.context();
  const cards = page.blockHtml('cards');
  assert.ok(cards.includes('data-stack-sheet="budget:shopping"'), 'the Budget card has a Shopping row to open');
  const sheet = page.sandbox.StackSheet.html(ctx, 'budget:shopping');
  assert.ok(sheet, 'the Shopping row opens');
  assert.ok(sheet.includes('Invented shop one'), 'the sheet lists the untagged Shopping purchase');
  const alsoAt = sheet.indexOf('Also counted in Dale guilt-free spending');
  assert.ok(alsoAt > sheet.indexOf('Invented shop one'), 'the sheet names the Dale allowance under the counted list');
  assert.ok(sheet.indexOf('Invented shop two') > alsoAt, 'the Dale-tagged purchase is listed under that name');
  assert.ok(sheet.includes('Also counted in Amanda guilt-free spending') && sheet.includes('Invented shop three'),
    'the Amanda-noted purchase is listed under the Amanda allowance');
  assert.ok(!sheet.includes('Invented grocer'), 'a Groceries purchase is never in the Shopping sheet');
  const daleSheet = page.sandbox.StackSheet.html(ctx, 'budget:dale-guilt-free');
  assert.ok(daleSheet.includes('Invented shop two') && !daleSheet.includes('Invented shop one'),
    'the Dale sheet lists its own counted purchase, not the untagged Shopping one');
  return { counted: COUNTED_ONCE };
}

module.exports = { proveShoppingRowLedgerCategory };

if (require.main === module)
  proveShoppingRowLedgerCategory().then(
    r => console.log('#1760 Shopping row follows the ledger category', JSON.stringify(r)),
    e => { console.error(e.stack); process.exitCode = 1; }
  );
