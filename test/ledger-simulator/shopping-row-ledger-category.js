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

  // Both facts count in the row-level figures (Dale, 2026-11-30, #1760: "both"). Hand-reasoned from the purchases:
  //   Shopping row    = 31 + 29 + 11 = 71 (the ledger files all three under Shopping)
  //   Dale allowance  = 29 (tagged Shopping) + 17 (tagged Groceries) = 46
  //   Amanda          = 11 (noted Shopping)
  //   Groceries row   = 17 (the ledger files it under Groceries)
  const shopping = row('shopping'), dale = row('dale-guilt-free'), amanda = row('amanda-guilt-free'), groceries = row('groceries');
  assert.ok(shopping, 'the Shopping row is published (old behaviour: no row, the purchase sat in Other spending)');
  assert.equal(shopping.spent, SHOPPING + DALE_TAGGED + AMANDA_NOTED, 'the Shopping row counts every purchase the ledger files under Shopping');
  assert.equal(dale.spent, DALE_TAGGED + GROCERY_TAGGED, 'the Dale tag counts the Shopping 29 and the Groceries 17 toward Dale');
  assert.equal(amanda.spent, AMANDA_NOTED, 'the Amanda note counts the 11 toward Amanda');
  assert.equal(groceries.spent, GROCERY_TAGGED, 'the Groceries row counts the tagged Groceries purchase');
  const other = rows.find(r => r && r.otherSpending);
  assert.equal(other ? Number(other.spent) : 0, 0, 'nothing the ledger files under Shopping or Groceries is in Other spending');

  // ...and the household counts each purchase once: the part of a row's Spent that another row counts is published.
  assert.equal(shopping.spentCountedElsewhere, DALE_TAGGED + AMANDA_NOTED, 'Shopping: the tagged 29 and 11 are counted in the allowances');
  assert.equal(dale.spentCountedElsewhere, GROCERY_TAGGED, 'Dale: the tagged Groceries 17 is counted in Groceries');
  assert.equal(groceries.spentCountedElsewhere, undefined, 'Groceries counts its own purchase');
  assert.equal(amanda.spentCountedElsewhere, undefined);
  const householdSpent = r => (Number(r.spent) || 0) - (Number(r.spentCountedElsewhere) || 0);
  const naive = rows.reduce((total, r) => total + (Number(r.spent) || 0), 0);
  assert.ok(naive > COUNTED_ONCE, 'summing the Spent of every row would count the tagged purchases twice (' + naive + ')');
  const once = rows.reduce((total, r) => total + householdSpent(r), 0);
  assert.equal(Math.round(once * 100), COUNTED_ONCE * 100, 'less what another row counts, every purchase is counted once across the rows');
  assert.equal(current.budgetProgress.household.actual.amount, COUNTED_ONCE,
    'the published household actual counts the four purchases once, not ' + naive);

  // The row's own list and hold: what it counts itself. The hold feeds Balance After Deductions, so it counts once too.
  const ids = list => (list || []).map(r => Number(r.amount)).sort((a, b) => a - b);
  assert.deepEqual(ids(shopping.recon), [SHOPPING], 'Shopping lists, as its own, the purchase no one else counts');
  assert.equal(shopping.hold, SHOPPING, 'Shopping holds only what it counts itself');
  assert.equal(shopping.reconMatchesSpent, true, 'the list plus the also-counted list reconcile to Spent');
  assert.deepEqual(ids(shopping.alsoCounted), [AMANDA_NOTED, DALE_TAGGED].sort((a, b) => a - b));
  assert.deepEqual((shopping.alsoCounted || []).map(r => [Number(r.amount), r.countedInLabel]).sort((a, b) => a[0] - b[0]),
    [[AMANDA_NOTED, 'Amanda guilt-free spending'], [DALE_TAGGED, 'Dale guilt-free spending']]);
  assert.deepEqual(ids(dale.recon), [DALE_TAGGED], 'Dale counts the tagged Shopping purchase as its own');
  assert.deepEqual((dale.alsoCounted || []).map(r => [Number(r.amount), r.countedInLabel]), [[GROCERY_TAGGED, 'Groceries']]);
  assert.equal(dale.reconMatchesSpent, true);
  assert.equal(dale.hold, 150, 'the tagged Groceries 17 is not held again by the allowance');
  assert.equal(groceries.hold, 90);
  const holds = rows.reduce((total, r) => total + (Number(r.hold) || 0), 0);
  assert.equal(holds, SHOPPING + 150 + 150 + 90, 'the household hold counts each purchase once: Shopping 31 + allowances + Groceries');
  assert.equal(current.budgetHold, holds, 'the published household hold is the sum of the row holds');
  // What each row still holds, from the purchases it counts itself (hold less its own count): the printed Left, and
  // what the from-today allowance sums. 121, 139, 73, and Shopping 31 over a plan of nothing.
  assert.deepEqual(['dale-guilt-free', 'amanda-guilt-free', 'groceries', 'shopping'].map(id => row(id).remaining),
    [150 - DALE_TAGGED, 150 - AMANDA_NOTED, 90 - GROCERY_TAGGED, -SHOPPING],
    'what each row has left counts each purchase once');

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
  assert.ok(daleSheet.indexOf('Also counted in Groceries') > daleSheet.indexOf('Invented shop two')
    && daleSheet.indexOf('Invented grocer') > daleSheet.indexOf('Also counted in Groceries'),
    'the Dale sheet lists the tagged Groceries purchase apart, under the row that counts it');
  return { counted: COUNTED_ONCE };
}

module.exports = { proveShoppingRowLedgerCategory };

if (require.main === module)
  proveShoppingRowLedgerCategory().then(
    r => console.log('#1760 Shopping row follows the ledger category', JSON.stringify(r)),
    e => { console.error(e.stack); process.exitCode = 1; }
  );
