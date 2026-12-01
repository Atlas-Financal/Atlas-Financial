'use strict';

// #1878 (Grok Bot rule 17, relayed on the issue; OD-018): Lunch Money stores
// no group on a transaction. A purchase belongs to a category, the category
// belongs to a group, so the purchase follows the category when it moves:
// Atlas shows the new group's row after a move, a category known to belong
// to no group reaches Other spending, and a closed past period keeps its
// saved close. Invented household only; every expected figure is reasoned
// by hand from the invented facts (a 17 purchase, a Groceries row planned
// at 90), never read back from the code under test.
//
// The case drives the acceptance harness's invented payload through the
// production provider reader (Live.fromObservation) and Forecast, the same
// measured path the simulator documents. It runs before the fixed sample.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const Forecast = require('../../public/forecast');

const PURCHASE = 17;

function categories(membership) {
  const leaf = { id: 201, name: 'Groceries' };
  if (membership === 'old') leaf.group_id = 9100;
  if (membership === 'new') leaf.group_id = 9200;
  if (membership === 'none') leaf.group_id = null;
  return [
    { id: 9100, name: 'Invented food group', is_group: true },
    { id: 9200, name: 'Invented dining group', is_group: true },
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
      confidence: 'confirmed', from: ['Groceries'], lunchMoneyCategoryGroupId: 9100 },
    { id: 'restaurants', label: 'Restaurants', class: 'discretionary', plannedPayday: 100,
      confidence: 'confirmed', from: ['Restaurants'], lunchMoneyCategoryGroupId: 9200 },
  ];
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ date: purchaseDate, amount: PURCHASE, payee: 'Invented shop', account: 'chequing-b', raw: { category_id: 201 } }),
  ];
  return w;
}

function budgetOf(view) {
  const spent = id => {
    const row = (view.householdBudget || []).find(r => r && r.id === id);
    return row ? Number(row.spent) : 0;
  };
  const other = (view.householdBudget || []).find(r => r && r.otherSpending);
  return { groceries: spent('groceries'), restaurants: spent('restaurants'), other: other ? Number(other.spent) : 0 };
}

function currentBudget(membership) {
  H.resetCaptures();
  const { data, error } = H.dataOf(world(membership));
  assert.equal(error, null, 'the live overlay is applied');
  const advice = Forecast.recommend(data.plan, data.plan.opening.asOf, Forecast.budgetRecommendInputs(data, {}));
  const current = (advice.payPeriodViews || []).find(v => v.start === '2026-10-09');
  assert.ok(current, 'the current pay period is published');
  return budgetOf(current);
}

async function proveCategoryGroupMove() {
  assert.deepEqual(currentBudget('old'), { groceries: PURCHASE, restaurants: 0, other: 0 },
    'control: in its old group the purchase is Groceries spent');
  assert.deepEqual(currentBudget('new'), { groceries: 0, restaurants: PURCHASE, other: 0 },
    'after the category moves, the purchase lands in the new group row (old behaviour: Groceries 17)');
  assert.deepEqual(currentBudget('none'), { groceries: 0, restaurants: 0, other: PURCHASE },
    'known to belong to no group, the purchase is Other spending (OD-018)');
  assert.deepEqual(currentBudget('unreadable'), { groceries: PURCHASE, restaurants: 0, other: 0 },
    'membership the read did not carry keeps the incumbent label answer');

  // Non-budget categories keep their name and classification (Grok Reviewer
  // blocker on #1933): an ungrouped transfer category and a Fuel category in
  // the dining group must not be relabelled or nulled by their membership.
  for (const [category, amount] of [
    [{ id: 202, name: 'Payment, Transfer', exclude_from_totals: true, group_id: null }, 40],
    [{ id: 207, name: 'Fuel', group_id: 9200 }, 33],
    [{ id: 208, name: 'Mortgage', group_id: null }, 30],
  ]) {
    H.resetCaptures();
    const w = world('old');
    w.categories = [...categories('old'), category];
    w.transactions = [
      H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
      H.lm({ date: '2026-10-12', amount, payee: 'Invented payee ' + category.id, account: 'chequing-b', raw: { category_id: category.id } }),
    ];
    const { data, packet, error } = H.dataOf(w);
    assert.equal(error, null, category.name + ': the live overlay is applied');
    const row = (packet.transactions || []).find(tx => Number(tx.amount) === amount);
    assert.equal(row.categoryLabel, category.name, category.name + ': the packet keeps the Lunch Money name');
    const advice = Forecast.recommend(data.plan, data.plan.opening.asOf, Forecast.budgetRecommendInputs(data, {}));
    const current = (advice.payPeriodViews || []).find(v => v.start === '2026-10-09');
    assert.deepEqual(budgetOf(current).groceries, 0, category.name + ': not in the Groceries row');
    assert.deepEqual(budgetOf(current).restaurants, 0, category.name + ': not in the Restaurants row');
    if (category.name === 'Mortgage') {
      const cls = Forecast.classifyCurrentPeriodTransaction(row, data.plan, { currentPeriodActuals: packet });
      assert.equal(cls.kind, 'held-outflow', 'Mortgage: the incumbent held-outflow rule still applies');
    }
  }

  // A closed past period keeps its saved close: captured under the old
  // group, still shown from the capture after the category moves.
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
  const w = dated('new');
  w.capturedHistory = [dated('old')];
  H.resetCaptures();
  const { data, error } = H.dataOf(w);
  assert.equal(error, null, 'the live overlay is applied');
  assert.ok(data.periodHistory.some(rec => rec.content.kind === 'closing' && rec.content.period.start === '2026-09-25'),
    'positive control: the closed period was captured under the old group');
  const advice = Forecast.recommend(data.plan, data.plan.opening.asOf, Forecast.budgetRecommendInputs(data, {}));
  const closed = (advice.payPeriodViews || []).find(v => v.start === '2026-09-25');
  assert.ok(closed && closed.capturedClose, 'the closed period is read from the saved close');
  assert.deepEqual(budgetOf(closed), { groceries: PURCHASE, restaurants: 0, other: 0 },
    'the saved close keeps the purchase in its original row after the move');
  return { purchase: PURCHASE };
}

module.exports = { proveCategoryGroupMove };

if (require.main === module)
  proveCategoryGroupMove().then(
    r => console.log('#1878 category group move: purchase follows its category', JSON.stringify(r)),
    e => { console.error(e.stack); process.exitCode = 1; }
  );
