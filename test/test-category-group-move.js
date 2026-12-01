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
  assert.equal(r.purchaseRow.categoryLabel, null);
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

console.log(`  ${passed} checks passed`);
