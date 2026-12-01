'use strict';
/* #1878: a moved category's purchase lands in the new group's row.
 *
 * `node test/test-category-group-move.js`
 *
 * Lunch Money stores no group on a transaction (Grok Bot, rule 17): a row
 * belongs to a category, and the category belongs to a group, so purchases
 * follow the category when it moves. Atlas shows the new group's row after
 * a move; a category known to belong to no group reaches Other spending
 * (OD-018) even when an old plan alias matches its name; a category whose
 * membership the read did not carry keeps the incumbent label answer.
 * Closed past periods keep their saved close.
 *
 * Every figure below is invented and reasoned by hand: a 17 purchase in a
 * category named Groceries, in a plan whose Groceries row is planned at 90.
 * The same purchase is read four ways (old group, new group, no group, and
 * membership unreadable) through the real provider reader and Forecast.
 */
const assert = require('node:assert/strict');
const H = require('./acceptance/harness.js');
const F = require('../public/forecast.js');

const GROCERY_GROUP = 9100;
const DINING_GROUP = 9200;
const PURCHASE = 17;

function categories(membership) {
  const leaf = { id: 201, name: 'Groceries' };
  if (membership === 'old') leaf.group_id = GROCERY_GROUP;
  if (membership === 'new') leaf.group_id = DINING_GROUP;
  if (membership === 'none') leaf.group_id = null;
  if (membership === 'unreadable') { /* no group_id carried at all */ }
  return [
    { id: GROCERY_GROUP, name: 'Invented food group', is_group: true },
    { id: DINING_GROUP, name: 'Invented dining group', is_group: true },
    leaf,
    { id: 108, name: 'Payroll', is_income: true },
  ];
}

function world(membership, purchaseDate = '2026-10-12') {
  const w = H.baseWorld('2026-10-14');
  w.windowStart = '2026-07-01';
  w.categories = categories(membership);
  w.budget = [
    { id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 90,
      confidence: 'confirmed', from: ['Groceries'], lunchMoneyCategoryGroupId: GROCERY_GROUP },
    { id: 'restaurants', label: 'Restaurants', class: 'discretionary', plannedPayday: 100,
      confidence: 'confirmed', from: ['Restaurants'], lunchMoneyCategoryGroupId: DINING_GROUP },
  ];
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ date: purchaseDate, amount: PURCHASE, payee: 'Invented shop', account: 'chequing-b', raw: { category_id: 201 } }),
  ];
  return w;
}

function read(membership, purchaseDate) {
  H.resetCaptures();
  const { data, packet, error } = H.dataOf(world(membership, purchaseDate));
  assert.equal(error, null, 'the live overlay is applied');
  const advice = F.recommend(data.plan, data.plan.opening.asOf, F.budgetRecommendInputs(data, {}));
  const views = advice.payPeriodViews || [];
  const current = views.find(v => v.start === '2026-10-09');
  assert.ok(current, 'the current pay period is published');
  const spent = id => {
    const row = (current.householdBudget || []).find(r => r && r.id === id);
    return row ? Number(row.spent) : 0;
  };
  const other = (current.householdBudget || []).find(r => r && r.otherSpending);
  const purchaseRow = (packet.transactions || []).find(tx => Number(tx.amount) === PURCHASE);
  return { data, views, spent, otherSpent: other ? Number(other.spent) : 0, purchaseRow };
}

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log('  ok ' + name); }

console.log('=== #1878: a purchase follows its category when the category moves groups ===');

check('control: in the old group, the 17 is Groceries spent (17 of the planned 90)', () => {
  const r = read('old');
  assert.equal(r.purchaseRow.categoryLabel, 'Groceries');
  assert.equal(r.spent('groceries'), PURCHASE);
  assert.equal(r.spent('restaurants'), 0);
  assert.equal(r.otherSpent, 0);
});

check('moved to a new group, the same 17 lands in the new group row, not the old one', () => {
  const r = read('new');
  assert.equal(r.purchaseRow.categoryLabel, 'Restaurants', 'the packet carries the new group row label, never a Lunch Money id');
  assert.equal(r.spent('restaurants'), PURCHASE);
  assert.equal(r.spent('groceries'), 0, 'the old row no longer holds the purchase (old behaviour: Groceries 17)');
  assert.equal(r.otherSpent, 0);
});

check('removed from every group, the same 17 is Other spending, not the old row', () => {
  const r = read('none');
  assert.equal(r.purchaseRow.categoryLabel, 'No budget group', 'a categorised row with a neutral no-group label, never empty');
  assert.equal(r.otherSpent, PURCHASE);
  assert.equal(r.spent('groceries'), 0, 'the old alias no longer holds the purchase (old behaviour: Groceries 17)');
  assert.equal(r.spent('restaurants'), 0);
});

check('membership unreadable, the incumbent label answer stands', () => {
  const r = read('unreadable');
  assert.equal(r.purchaseRow.categoryLabel, 'Groceries');
  assert.equal(r.spent('groceries'), PURCHASE);
  assert.equal(r.otherSpent, 0);
});

check('non-budget categories keep their name and classification, whatever their group', () => {
  // Grok Reviewer blocker on #1933 (7299607927): the membership translation
  // must not overwrite labels Forecast keys non-budget classifications on.
  // Each invented category below carries group membership; each must keep
  // its Lunch Money name in the packet and its incumbent classification.
  const cases = [
    // [category object, amount, expected packet label, group rows that must stay 0]
    [{ id: 202, name: 'Payment, Transfer', exclude_from_totals: true, group_id: null }, 40, 'Payment, Transfer'],
    [{ id: 203, name: 'Credit Card Payment', exclude_from_totals: true, group_id: GROCERY_GROUP }, 55, 'Credit Card Payment'],
    [{ id: 204, name: 'Personal Loan Payment', group_id: null }, 25, 'Personal Loan Payment'],
    [{ id: 205, name: 'Business', group_id: DINING_GROUP }, 60, 'Business'],
    [{ id: 206, name: 'Dale', group_id: null }, 15, 'Dale'],
    [{ id: 207, name: 'Fuel', group_id: DINING_GROUP }, 33, 'Fuel'],
    [{ id: 208, name: 'Mortgage', group_id: null }, 30, 'Mortgage'],
    [{ id: 209, name: 'Interest charge', group_id: GROCERY_GROUP }, 12, 'Interest charge'],
  ];
  for (const [category, amount, expectedLabel] of cases) {
    H.resetCaptures();
    const w = world('old');
    w.categories = [...categories('old'), category];
    w.transactions = [
      H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
      H.lm({ date: '2026-10-12', amount, payee: 'Invented payee ' + category.id, account: 'chequing-b', raw: { category_id: category.id } }),
    ];
    if (category.name === 'Business') {
      w.planPatch = plan => { plan.budget.excluded = [{ from: 'Business', why: 'invented business line' }]; };
    }
    const { data, packet, error } = H.dataOf(w);
    assert.equal(error, null, category.name + ': the live overlay is applied');
    const row = (packet.transactions || []).find(tx => Number(tx.amount) === amount);
    assert.ok(row, category.name + ': the row is in the packet');
    assert.equal(row.categoryLabel, expectedLabel,
      category.name + ': the packet keeps the Lunch Money name, not the group row label or null');
    const advice = F.recommend(data.plan, data.plan.opening.asOf, F.budgetRecommendInputs(data, {}));
    const current = (advice.payPeriodViews || []).find(v => v.start === '2026-10-09');
    const spent = id => {
      const r = (current.householdBudget || []).find(x => x && x.id === id);
      return r ? Number(r.spent) : 0;
    };
    assert.equal(spent('groceries'), 0, category.name + ': not moved into the Groceries row');
    assert.equal(spent('restaurants'), 0, category.name + ': not moved into the Restaurants row');
    if (category.name === 'Fuel') assert.equal(spent('fuel'), 0, 'Fuel: no fuel row in this plan, and it is not spent elsewhere by group');
    if (category.name === 'Mortgage') {
      const cls = F.classifyCurrentPeriodTransaction(row, data.plan, { currentPeriodActuals: packet });
      assert.equal(cls.kind, 'held-outflow', 'Mortgage: the incumbent held-outflow rule still sees the Mortgage label');
    }
    if (category.name === 'Personal Loan Payment') {
      const other = (current.householdBudget || []).find(x => x && x.otherSpending);
      assert.equal(other ? Number(other.spent) : 0, amount,
        'Personal Loan Payment: still Other spending by its own name, not by a nulled label');
    }
  }
  // An income category carrying an explicit no-group membership keeps its
  // name: the payroll credit stays income, never a budget row.
  {
    H.resetCaptures();
    const w = world('old');
    w.categories = categories('old').map(c => c.name === 'Payroll' ? { ...c, group_id: null } : c);
    const { packet, error } = H.dataOf(w);
    assert.equal(error, null);
    const payroll = (packet.transactions || []).find(tx => Number(tx.amount) === -1400);
    assert.equal(payroll.categoryLabel, 'Payroll', 'Payroll: an ungrouped income category keeps its name');
    assert.equal(payroll.isIncome, true);
  }
});

check('a closed past period keeps its saved close after the category moves', () => {
  // As in test-missed-bill-once.js: the dated plan opens Sep 20, before the
  // closed Sep 25 - Oct 8 period, so an earlier refresh captures its close.
  const dated = membership => {
    const w = world(membership, '2026-10-02');
    H.productionOpening(w);
    const own = w.planPatch;
    w.canonicalAsOf = '2026-09-20';
    w.planPatch = plan => {
      own(plan);
      plan.opening = { asOf: '2026-09-20', representedEvents: [] };
      for (const row of plan.startingCash.breakdown) row.evidenceDate = '2026-09-20';
    };
    return w;
  };
  const seed = dated('old');
  const w = dated('new');
  w.capturedHistory = [seed];
  H.resetCaptures();
  const { data, error } = H.dataOf(w);
  assert.equal(error, null, 'the live overlay is applied');
  assert.ok(data.periodHistory.some(rec => rec.content.kind === 'closing' && rec.content.period.start === '2026-09-25'),
    'positive control: the closed period was captured under the old group');
  const advice = F.recommend(data.plan, data.plan.opening.asOf, F.budgetRecommendInputs(data, {}));
  const closed = (advice.payPeriodViews || []).find(v => v.start === '2026-09-25');
  assert.ok(closed && closed.capturedClose, 'the closed period is read from the saved close');
  const closedSpent = id => {
    const row = (closed.householdBudget || []).find(r => r && r.id === id);
    return row ? Number(row.spent) : 0;
  };
  const closedOther = (closed.householdBudget || []).find(r => r && r.otherSpending);
  assert.equal(closedSpent('groceries'), PURCHASE, 'the saved close still shows the purchase in its original row');
  assert.equal(closedSpent('restaurants'), 0, 'the move does not rewrite the saved close into the new row');
  assert.equal(closedOther ? Number(closedOther.spent) : 0, 0, 'the move does not rewrite the saved close into Other spending');
});
check('a known ungrouped category stays categorised, so merchant rules do not re-sort it', () => {
  // Terra blocker on #1933 (7305468771): an empty label read as uncategorised
  // and let the dog-food merchant rule put an ungrouped Groceries purchase in
  // Pets. The same merchant must land in Other spending in every membership
  // that names a category, and the incumbent answer stays for unreadable.
  const dogFood = membership => {
    H.resetCaptures();
    const w = world(membership);
    w.transactions[1] = H.lm({ date: '2026-10-12', amount: PURCHASE, payee: 'SURREY MEAT', account: 'chequing-b', raw: { category_id: 201 } });
    const { data, error } = H.dataOf(w);
    assert.equal(error, null);
    const advice = F.recommend(data.plan, data.plan.opening.asOf, F.budgetRecommendInputs(data, {}));
    const current = (advice.payPeriodViews || []).find(v => v.start === '2026-10-09');
    const rows = current.householdBudget || [];
    const spent = id => { const r = rows.find(x => x && x.id === id); return r ? Number(r.spent) : 0; };
    const other = rows.find(x => x && x.otherSpending);
    return { groceries: spent('groceries'), pets: spent('pets'), other: other ? Number(other.spent) : 0 };
  };
  const none = dogFood('none');
  assert.equal(none.pets, 0, 'ungrouped: not Pets');
  assert.equal(none.groceries, 0, 'ungrouped: not Groceries');
  assert.equal(none.other, PURCHASE, 'ungrouped: Other spending');
  const old = dogFood('old');
  assert.equal(old.pets, 0, 'in a named group the category still suppresses the merchant rule');
  assert.equal(old.groceries, PURCHASE);
});

check('an alias spelled like the no-group label cannot pull an ungrouped purchase into a row', () => {
  // Terra blocker on #1933 (7314231334): the no-group label is chosen per
  // plan, so no configured alias, however spelled, can read it as a row.
  for (const alias of ['No budget group', 'no budget group ', 'No budget group (2)']) {
    H.resetCaptures();
    const w = world('none');
    w.planPatch = plan => {
      const row = plan.budget.categories.find(c => c && c.id === 'restaurants');
      row.from = (row.from || []).concat([alias, 'No budget group (2)']);
    };
    const { data, packet, error } = H.dataOf(w);
    assert.equal(error, null);
    const row = (packet.transactions || []).find(tx => Number(tx.amount) === PURCHASE);
    assert.notEqual(String(row.categoryLabel).trim().toLowerCase(), 'no budget group', alias + ': the plain literal is avoided');
    assert.notEqual(row.categoryLabel, 'No budget group (2)', alias + ': a taken suffix is avoided');
    const advice = F.recommend(data.plan, data.plan.opening.asOf, F.budgetRecommendInputs(data, {}));
    const current = (advice.payPeriodViews || []).find(v => v.start === '2026-10-09');
    const rows = current.householdBudget || [];
    const spent = id => { const r = rows.find(x => x && x.id === id); return r ? Number(r.spent) : 0; };
    const other = rows.find(x => x && x.otherSpending);
    assert.equal(spent('restaurants'), 0, alias + ': not the row that lists the alias');
    assert.equal(other ? Number(other.spent) : 0, PURCHASE, alias + ': Other spending');
  }
});

console.log(`  ${passed} checks passed`);
