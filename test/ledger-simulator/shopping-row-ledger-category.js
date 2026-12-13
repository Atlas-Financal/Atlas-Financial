'use strict';

// A purchase filed under Shopping stays in its ledger category. On Budget
// an untargeted Shopping row lists its activity under Other spending, and
// an owner tag or note still counts toward the person's allowance once.
//
// Atlas only reads (rule 17): the category, tag and note all come from the
// invented ledger rows below. Invented household only; every figure is
// reasoned by hand from invented purchases, never read back from the code
// under test.
//
// The case drives the invented ledger through the production provider reader
// (Live.fromObservation), Forecast, and the real Stack page scripts (the
// Budget card and the Other spending sheet), the path a household reads.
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

function shoppingData(edit = () => {}) {
  H.resetCaptures();
  const input = world();
  const tagged = input.transactions.find(tx => tx.id === 700002);
  tagged.original_name = 'SHOP TWO POS';
  tagged.notes = 'item: Blue ribbon';
  const noPayee = input.transactions.find(tx => tx.id === 700003);
  delete noPayee.payee;
  noPayee.notes = 'item: Green ribbon\n' + noPayee.notes;
  edit(input);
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

  // The display change preserves the underlying row-level figures. Hand-reasoned from the purchases:
  //   Shopping row    = 31 + 29 + 11 = 71 (the ledger files all three under Shopping)
  //   Dale allowance  = 29 (tagged Shopping) + 13 (tagged Household) = 42; the tagged Groceries 17 is never guilt-free
  //   Amanda          = 11 (noted Shopping)
  //   Groceries row   = 17 (the ledger files it under Groceries); Household row = 13
  const shopping = row('shopping'), dale = row('dale-guilt-free'), amanda = row('amanda-guilt-free'), groceries = row('groceries'), household = row('household');
  assert.ok(shopping, 'Forecast retains the ledger category row behind the Budget display');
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
  const ids = list => Array.from(list || [], r => Number(r.amount)).sort((a, b) => a - b);
  assert.deepEqual(ids(shopping.recon), [SHOPPING], 'Shopping lists, as its own, the purchase no one else counts');
  assert.equal(shopping.hold, SHOPPING, 'Shopping holds only what it counts itself');
  assert.equal(shopping.reconMatchesSpent, true, 'the list plus the also-counted list reconcile to Spent');
  assert.deepEqual(ids(shopping.alsoCounted), [AMANDA_NOTED, DALE_TAGGED].sort((a, b) => a - b));
  assert.deepEqual((shopping.alsoCounted || []).map(r => [Number(r.amount), r.countedInLabel]).sort((a, b) => a[0] - b[0]),
    [[AMANDA_NOTED, 'Amanda guilt-free spending'], [DALE_TAGGED, 'Dale guilt-free spending']]);
  assert.deepEqual(ids(dale.recon), [DALE_TAGGED], 'Dale counts the tagged Shopping purchase as its own');
  assert.deepEqual((dale.alsoCounted || []).map(r => [Number(r.amount), r.countedInLabel]), [[HOUSEHOLD_TAGGED, 'Household']]);
  assert.equal(dale.reconMatchesSpent, true);
  assert.equal(dale.hold, 150, 'the tagged Household 13 is not held again by the allowance');
  assert.equal(groceries.hold, 90);
  const holds = rows.reduce((total, r) => total + (Number(r.hold) || 0), 0);
  assert.equal(holds, SHOPPING + 150 + 150 + 90 + 60, 'the household hold counts each purchase once: Shopping 31 + allowances + Groceries + Household');
  assert.equal(current.budgetHold, holds, 'the published household hold is the sum of the row holds');
  // What each row still holds, from the purchases it counts itself (hold less its own count): the printed Left, and
  // what the from-today allowance sums. 121, 139, 73, 47, and Shopping 31 over a plan of nothing. The tagged Household
  // purchase reduces Household's Left, and Dale's row lists it without changing Dale's Left (Dale, #821, 2026-12-01).
  assert.deepEqual(['dale-guilt-free', 'amanda-guilt-free', 'groceries', 'household', 'shopping'].map(id => row(id).remaining),
    [150 - DALE_TAGGED, 150 - AMANDA_NOTED, 90 - GROCERY_TAGGED, 60 - HOUSEHOLD_TAGGED, -SHOPPING],
    'what each row has left counts each purchase once');

  // The displayed rows use the same cash evidence and keep each purchase
  // visible, including the allowance entries that are counted elsewhere.
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  assert.ok(page.periodKeys().includes('2026-10-09'));
  if (page.selectedKey() !== '2026-10-09') page.selectPeriod('2026-10-09');
  const ctx = page.context();
  const cards = page.blockHtml('cards');
  assert.doesNotMatch(cards, /data-stack-sheet="budget:shopping"|>Shopping</, 'an untargeted category has no Shopping bucket on Budget');
  assert.match(cards, /data-stack-sheet="budget:other-spending"/);
  const presentation = ctx.recommendation.payPeriodViews.find(v => v.start === '2026-10-09').stackSummary.budgetRows;
  const displayed = presentation.find(r => r.id === 'other-spending');
  assert.equal(presentation.some(r => r.id === 'shopping'), false);
  assert.equal(displayed.spent, SHOPPING, 'Other spending counts the $31 once and retains the allowance cross-references');
  assert.deepEqual(ids(displayed.recon), [SHOPPING]);
  assert.deepEqual(ids(displayed.alsoCounted), [AMANDA_NOTED, DALE_TAGGED]);
  assert.equal(displayed.reconMatchesSpent, true);
  const sheet = page.sandbox.StackSheet.html(ctx, 'budget:other-spending');
  assert.match(sheet, /Other spending/, 'the Other spending sheet opens');
  assert.ok(sheet.includes('Invented shop one'), 'the sheet lists the untagged Shopping purchase');
  const alsoAt = sheet.indexOf('Also counted in Dale guilt-free spending');
  assert.ok(alsoAt > sheet.indexOf('Invented shop one'), 'the sheet names the Dale allowance under the counted list');
  assert.ok(sheet.indexOf('Invented shop two') > alsoAt, 'the Dale-tagged purchase is listed under that name');
  assert.ok(sheet.includes('Also counted in Amanda guilt-free spending') && sheet.includes('Invented shop three'),
    'the Amanda-noted purchase is listed under the Amanda allowance');
  assert.ok(!sheet.includes('Invented grocer'), 'a Groceries purchase is never in the Other spending sheet');
  const daleSheet = page.sandbox.StackSheet.html(ctx, 'budget:dale-guilt-free');
  assert.ok(daleSheet.includes('Invented shop two') && !daleSheet.includes('Invented shop one'),
    'the Dale sheet lists its own counted purchase, not the untagged Shopping one');
  assert.ok(daleSheet.indexOf('Also counted in Household') > daleSheet.indexOf('Invented shop two')
    && daleSheet.indexOf('Invented hardware') > daleSheet.indexOf('Also counted in Household'),
    'the Dale sheet lists the tagged Household purchase apart, under the row that counts it');
  assert.ok(!daleSheet.includes('Invented grocer') && !daleSheet.includes('Also counted in Groceries'),
    'a Groceries purchase is never in a guilt-free sheet, whatever its tag');
  const mixed = shoppingData(w => {
    w.transactions.push(H.lm({ id: 700006, date: '2026-10-13', amount: 19, payee: 'Invented unrelated shop',
      account: 'chequing-b', category: 'Uncategorised' }));
  });
  const mixedPage = await loadStackPage({ data: mixed });
  assert.equal(mixedPage.status(), 'rendered');
  const mixedCtx = mixedPage.context();
  const mixedPeriod = mixedCtx.recommendation.payPeriodViews.find(v => v.start === '2026-10-09');
  const merged = mixedPeriod.stackSummary.budgetRows.find(r => r.id === 'other-spending');
  assert.deepEqual(ids(merged.recon), [19, SHOPPING]);
  assert.deepEqual(ids(merged.alsoCounted), [AMANDA_NOTED, DALE_TAGGED]);
  assert.equal(merged.spent, 50, 'the unrelated $19 and unassigned Shopping $31 are counted once in the same row');
  assert.equal(mixedPeriod.budgetProgress.household.actual.amount, 120, 'the extra purchase is the only increase to household spending');
  const mixedSheet = mixedPage.sandbox.StackSheet.html(mixedCtx, 'budget:other-spending');
  assert.match(mixedSheet, /Invented unrelated shop/);
  assert.match(mixedSheet, /Invented shop one/);

  const noPurchases = shoppingData(w => {
    w.transactions = w.transactions.filter(tx => tx.category_id !== 301);
  });
  const emptyPage = await loadStackPage({ data: noPurchases });
  assert.equal(emptyPage.status(), 'rendered');
  assert.doesNotMatch(emptyPage.blockHtml('cards'), /data-stack-sheet="budget:shopping"/);
  const empty = emptyPage.context().recommendation.payPeriodViews.find(v => v.start === '2026-10-09');
  assert.equal(empty.budgetProgress.household.actual.amount, 30, 'the two independent category purchases still count');
  const ledgerRows = data.liveOverlay.currentPeriodActuals.transactions;
  assert.deepEqual(ids(ledgerRows.filter(tx => tx.categoryLabel === 'Shopping')), [AMANDA_NOTED, DALE_TAGGED, SHOPPING],
    'the observed ledger rows retain their category and amount');
  return { counted: COUNTED_ONCE };
}

module.exports = { proveShoppingRowLedgerCategory, shoppingData };

if (require.main === module)
  proveShoppingRowLedgerCategory().then(
    r => console.log('Untargeted Shopping appears under Other spending without changing the ledger category', JSON.stringify(r)),
    e => { console.error(e.stack); process.exitCode = 1; }
  );
