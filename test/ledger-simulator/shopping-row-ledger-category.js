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
const GROCERY_TAGGED = 17; // Groceries, tagged Dale: Groceries is never guilt-free (Dale, #821, 2026-12-01), so it stays only in Groceries
const HOUSEHOLD_TAGGED = 13; // Household (a budgeted category), tagged Dale: counted in Household, also listed in Dale
const COUNTED_ONCE = SHOPPING + DALE_TAGGED + AMANDA_NOTED + GROCERY_TAGGED + HOUSEHOLD_TAGGED; // 101

function world() {
  const w = H.baseWorld('2026-10-14');
  w.windowStart = '2026-07-01';
  w.categories = [...w.categories, { id: 301, name: 'Shopping' }, { id: 302, name: 'Household' }];
  w.budget = [
    { id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 90,
      confidence: 'confirmed', from: ['Groceries'] },
    { id: 'household', label: 'Household', class: 'essential', plannedPayday: 60,
      confidence: 'confirmed', from: ['Household'] },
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
    H.lm({ id: 700005, date: '2026-10-13', amount: HOUSEHOLD_TAGGED, payee: 'Invented hardware', account: 'chequing-b',
      raw: { category_id: 302 }, tags: ['Dale'] }),
  ];
  return w;
}

function shoppingData() {
  H.resetCaptures();
  const input = world();
  const tagged = input.transactions.find(tx => tx.id === 700002);
  tagged.original_name = 'SHOP TWO POS';
  tagged.notes = 'item: Blue ribbon';
  const noPayee = input.transactions.find(tx => tx.id === 700003);
  delete noPayee.payee;
  noPayee.notes = 'item: Green ribbon\n' + noPayee.notes;
  const { data, error } = H.dataOf(input);
  assert.equal(error, null, 'the live overlay is applied');
  return data;
}

async function proveShoppingRowLedgerCategory() {
  const data = shoppingData();
  const advice = Forecast.recommend(data.plan, data.plan.opening.asOf, Forecast.budgetRecommendInputs(data, {}));
  const current = (advice.payPeriodViews || []).find(v => v.start === '2026-10-09');
  assert.ok(current, 'the current pay period is published');
  const rows = current.householdBudget || [];
  const row = id => rows.find(r => r && r.id === id);

  // Both facts count in the row-level figures (Dale, 2026-11-30, #1760: "both"). Hand-reasoned from the purchases:
  //   Shopping row    = 31 + 29 + 11 = 71 (the ledger files all three under Shopping)
  //   Dale allowance  = 29 (tagged Shopping) + 13 (tagged Household) = 42; the tagged Groceries 17 is never guilt-free
  //   Amanda          = 11 (noted Shopping)
  //   Groceries row   = 17 (the ledger files it under Groceries); Household row = 13
  const shopping = row('shopping'), dale = row('dale-guilt-free'), amanda = row('amanda-guilt-free'), groceries = row('groceries'), household = row('household');
  assert.ok(shopping, 'the Shopping row is published (old behaviour: no row, the purchase sat in Other spending)');
  assert.equal(shopping.spent, SHOPPING + DALE_TAGGED + AMANDA_NOTED, 'the Shopping row counts every purchase the ledger files under Shopping');
  assert.equal(dale.spent, DALE_TAGGED + HOUSEHOLD_TAGGED, 'the Dale tag counts the Shopping 29 and the Household 13 toward Dale, and never the Groceries 17');
  assert.equal(household.spent, HOUSEHOLD_TAGGED, 'the Household row counts the tagged Household purchase');
  assert.equal(amanda.spent, AMANDA_NOTED, 'the Amanda note counts the 11 toward Amanda');
  assert.equal(groceries.spent, GROCERY_TAGGED, 'the Groceries row counts the tagged Groceries purchase');
  const other = rows.find(r => r && r.otherSpending);
  assert.equal(other ? Number(other.spent) : 0, 0, 'nothing the ledger files under Shopping or Groceries is in Other spending');

  // ...and the household counts each purchase once: the part of a row's Spent that another row counts is published.
  assert.equal(shopping.spentCountedElsewhere, DALE_TAGGED + AMANDA_NOTED, 'Shopping: the tagged 29 and 11 are counted in the allowances');
  assert.equal(dale.spentCountedElsewhere, HOUSEHOLD_TAGGED, 'Dale: the tagged Household 13 is counted in Household');
  assert.equal(household.spentCountedElsewhere, undefined, 'Household counts its own purchase');
  assert.equal(groceries.spentCountedElsewhere, undefined, 'Groceries counts its own purchase');
  assert.equal(groceries.alsoCounted, undefined, 'a Groceries purchase is in no guilt-free row, whatever its tag');
  assert.equal(amanda.spentCountedElsewhere, undefined);
  const householdSpent = r => (Number(r.spent) || 0) - (Number(r.spentCountedElsewhere) || 0);
  const naive = rows.reduce((total, r) => total + (Number(r.spent) || 0), 0);
  assert.ok(naive > COUNTED_ONCE, 'summing the Spent of every row would count the tagged purchases twice (' + naive + ')');
  const once = rows.reduce((total, r) => total + householdSpent(r), 0);
  assert.equal(Math.round(once * 100), COUNTED_ONCE * 100, 'less what another row counts, every purchase is counted once across the rows');
  assert.equal(current.budgetProgress.household.actual.amount, COUNTED_ONCE,
    'the published household actual counts the five purchases once, not ' + naive);

  // The row's own list and hold: what it counts itself. The hold feeds Balance After Deductions, so it counts once too.
  const ids = list => (list || []).map(r => Number(r.amount)).sort((a, b) => a - b);
  assert.deepEqual(ids(shopping.recon), [SHOPPING], 'Shopping lists, as its own, the purchase no one else counts');
  // One pot (amendment 3.7): Shopping has no plan of its own, so it holds nothing itself; its 31 is held on Other spending, out of the plan.
  assert.deepEqual([shopping.hold, other && other.hold], [0, SHOPPING], 'the 31 no allowance claims is held once, on Other spending');
  assert.equal(shopping.reconMatchesSpent, true, 'the list plus the also-counted list reconcile to Spent');
  assert.deepEqual(ids(shopping.alsoCounted), [AMANDA_NOTED, DALE_TAGGED].sort((a, b) => a - b));
  assert.deepEqual((shopping.alsoCounted || []).map(r => [Number(r.amount), r.countedInLabel]).sort((a, b) => a[0] - b[0]),
    [[AMANDA_NOTED, 'Amanda guilt-free spending'], [DALE_TAGGED, 'Dale guilt-free spending']]);
  assert.deepEqual(ids(dale.recon), [DALE_TAGGED], 'Dale counts the tagged Shopping purchase as its own');
  assert.deepEqual((dale.alsoCounted || []).map(r => [Number(r.amount), r.countedInLabel]), [[HOUSEHOLD_TAGGED, 'Household']]);
  assert.equal(dale.reconMatchesSpent, true);
  assert.equal(dale.hold, 150, 'the tagged Household 13 is not held again by the allowance');
  const holds = rows.reduce((total, r) => total + (Number(r.hold) || 0), 0);
  // The household budget is one pot (amendment 3.7): the hold is the larger of the plan and the spending. By hand: plan 150 + 150 + 90 + 60 = 450,
  // spent once 31 + 29 + 13 + 11 + 17 = 101, so 450. The 31 of Shopping, which has no plan of its own, comes out of that plan.
  assert.equal(holds, Math.max(150 + 150 + 90 + 60, COUNTED_ONCE), 'the household hold is the larger of the plan and the spending, each purchase counted once');
  assert.equal(current.budgetHold, holds, 'the published household hold is the sum of the row holds');
  // What each row still holds, from the purchases it counts itself (hold less its own count): the printed Left, and what the from-today
  // allowance sums. By hand the four planned rows have 450 planned less 101 spent, 349 in all. Amendment 3.7 gives no order between the rows for
  // taking out the unplanned 31, so no row's share of it is pinned: none has more left than its own plan less its own purchases, none less
  // than 0, and Shopping, with no plan, is its own 31 over. The tagged Household purchase reduces Household's Left, and Dale's row lists it
  // without changing Dale's Left (Dale, #821, 2026-12-01).
  const left = ['dale-guilt-free', 'amanda-guilt-free', 'groceries', 'household'].map(id => row(id).remaining);
  const own = [150 - DALE_TAGGED, 150 - AMANDA_NOTED, 90 - GROCERY_TAGGED, 60 - HOUSEHOLD_TAGGED];
  assert.equal(left.reduce((total, value) => total + value, 0), 150 + 150 + 90 + 60 - COUNTED_ONCE, 'the four planned rows have 349 left in all');
  assert.ok(left.every((value, i) => value >= 0 && value <= own[i]), 'no planned row has more left than its own plan less its purchases: ' + left);
  assert.equal(shopping.remaining, -SHOPPING, 'what each row has left counts each purchase once');

  // The page a household reads: the Budget card lists the Shopping row, and its sheet lists the purchases.
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  assert.ok(page.periodKeys().includes('2026-10-09'));
  if (page.selectedKey() !== '2026-10-09') page.selectPeriod('2026-10-09');
  const ctx = page.context();
  const cards = page.blockHtml('cards');
  // Shopping has no budget of its own (amendment 3.7), so the card folds its purchases into Other spending: one row, never both.
  // That is what the page shows and what test/browser-budget-detail-payee.js expects.
  assert.ok(!cards.includes('data-stack-sheet="budget:shopping"'), 'no second row for the same spending');
  assert.ok(cards.includes('data-stack-sheet="budget:other-spending"'), 'the Budget card has an Other spending row to open');
  // The tagged and the noted purchase carry an item text, so the lists show that (#2739).
  const sheet = page.sandbox.StackSheet.html(ctx, 'budget:other-spending');
  assert.ok(sheet, 'the Other spending row opens');
  assert.ok(sheet.includes('Invented shop one'), 'the sheet lists the untagged Shopping purchase');
  const alsoAt = sheet.indexOf('Also counted in Dale guilt-free spending');
  assert.ok(alsoAt > sheet.indexOf('Invented shop one'), 'the sheet names the Dale allowance under the counted list');
  assert.ok(sheet.indexOf('Blue ribbon') > alsoAt, 'the Dale-tagged purchase is listed under that name');
  assert.ok(sheet.includes('Also counted in Amanda guilt-free spending') && sheet.includes('Green ribbon'),
    'the Amanda-noted purchase is listed under the Amanda allowance');
  assert.ok(!sheet.includes('Invented grocer'), 'a Groceries purchase is never in the Shopping sheet');
  const daleSheet = page.sandbox.StackSheet.html(ctx, 'budget:dale-guilt-free');
  assert.ok(daleSheet.includes('Blue ribbon') && !daleSheet.includes('Invented shop one'),
    'the Dale sheet lists its own counted purchase, not the untagged Shopping one');
  assert.ok(daleSheet.indexOf('Also counted in Household') > daleSheet.indexOf('Blue ribbon')
    && daleSheet.indexOf('Invented hardware') > daleSheet.indexOf('Also counted in Household'),
    'the Dale sheet lists the tagged Household purchase apart, under the row that counts it');
  assert.ok(!daleSheet.includes('Invented grocer') && !daleSheet.includes('Also counted in Groceries'),
    'a Groceries purchase is never in a guilt-free sheet, whatever its tag');
  return { counted: COUNTED_ONCE };
}

module.exports = { proveShoppingRowLedgerCategory, shoppingData };

if (require.main === module)
  proveShoppingRowLedgerCategory().then(
    r => console.log('#1760 Shopping row follows the ledger category', JSON.stringify(r)),
    e => { console.error(e.stack); process.exitCode = 1; }
  );
