'use strict';

// OD-091 (#2141 design note): a category or group Lunch Money gains later appears in Budget without a PR, found by its
// stable id and type. Names are display labels only. A new eligible id is named under Other spending, active or not,
// with no target of its own; a new child of a group the plan already covers belongs to that group, never also to Other;
// an owner-approved private mapping gives an id a dedicated row, and its amount leaves Other in the same pass; a group's
// budget (else its children's, never both) is that row's target; the class stays unclassified until the owner chooses.
// Invented household only. Every expected figure is reasoned by hand from the invented facts below, never read back from
// the code under test: a 12 purchase in a new category, a 15 purchase in a new child of the Groceries group, a 7 purchase
// in a different category that reuses a renamed category's old name, and Lunch Money budgets of 80 (a group) and 30 + 40
// (its children), each held over a 14-day pay period of a 30.4375-day month.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const Forecast = require('../../public/forecast');

const SETTINGS = { budget_period_granularity: 'month', budget_period_quantity: 1, budget_period_anchor_date: '2026-01-01' };
const OCCURRENCES = budgeted => ['2026-09', '2026-10', '2026-11', '2026-12'].map(m => ({
  start_date: m + '-01', end_date: m + '-' + (m.endsWith('09') || m.endsWith('11') ? '30' : '31'), budgeted }));
const payday = monthly => Math.round(monthly * 14 / 30.4375 * 100) / 100;
const GROUP = 9300, KAYAK = 301, CLIMB = 302, POTTERY = 303, BAKERY = 304, OLD_ARCHIVED = 305, KAYAK_AGAIN = 306;

// opts: rows (the owner-approved map), kayakName, extra categories, budgets { categoryId: monthly }, purchases.
function world(opts = {}) {
  const w = H.baseWorld('2026-10-14');
  w.windowStart = '2026-07-01';
  w.categories = [
    { id: 9100, name: 'Invented food group', is_group: true },
    { id: 201, name: 'Groceries', group_id: 9100 },
    { id: BAKERY, name: 'Invented bakery', group_id: 9100 },
    { id: GROUP, name: 'Invented outdoor group', is_group: true },
    { id: KAYAK, name: opts.kayakName || 'Invented kayaking', group_id: GROUP },
    { id: CLIMB, name: 'Invented climbing', group_id: GROUP },
    { id: POTTERY, name: 'Invented pottery', group_id: null },
    { id: OLD_ARCHIVED, name: 'Invented old hobby', group_id: null, archived: true },
    ...(opts.extraCategories || []),
    { id: 108, name: 'Payroll', is_income: true },
  ];
  w.budget = [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 90, confidence: 'confirmed',
    from: ['Groceries'], lunchMoneyCategoryGroupId: 9100 }];
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    ...(opts.purchases || []).map(([id, amount, date]) => H.lm({ date: date || '2026-10-12', amount,
      payee: 'Invented shop ' + id, account: 'chequing-b', raw: { category_id: id } })),
  ];
  if (opts.rows) w.categoryRows = opts.rows;
  if (opts.budgets) w.lunchMoneyBudgets = { status: 'read', settings: SETTINGS, summary: { categories:
    Object.entries(opts.budgets).map(([id, monthly]) => ({ category_id: Number(id), occurrences: OCCURRENCES(monthly) })) } };
  return w;
}

function current(opts) {
  H.resetCaptures();
  const { data, error } = H.dataOf(world(opts));
  assert.equal(error, null, 'the live overlay is applied');
  const advice = Forecast.recommend(data.plan, data.plan.opening.asOf, Forecast.budgetRecommendInputs(data, {}));
  const view = (advice.payPeriodViews || []).find(v => v.start === '2026-10-09');
  assert.ok(view, 'the current pay period is published');
  const rows = view.householdBudget || [];
  const byId = id => rows.find(r => r && r.id === id) || null;
  const other = rows.find(r => r && r.otherSpending) || null;
  return { view, rows, byId, other, details: (other && other.details) || [] };
}
const detail = (c, label) => c.details.find(d => d.label === label) || null;
const detailLabels = c => c.details.flatMap(d => [d.label, ...(d.children || []).map(k => k.label)]);

async function proveNewCategoriesById() {
  // 1. A new category with spending, not yet mapped: Other spending holds the 12 once, and names the category.
  const unmapped = current({ purchases: [[POTTERY, 12]] });
  assert.equal(unmapped.other.spent, 12, 'the 12 is in Other once');
  assert.equal(detail(unmapped, 'Invented pottery').spent, 12, 'the new category is named under Other with its 12 (old behaviour: no detail)');
  assert.equal(unmapped.byId('groceries').spent, 0, 'the 12 is not Groceries');
  assert.equal(unmapped.other.planned, null, 'no invented plan target for Other');

  // 2. Listed before any activity, as a named detail with nothing spent, and the group with its children beneath.
  const quiet = current({});
  assert.ok(quiet.other, 'Other spending is published so the new names can be seen');
  assert.equal(detail(quiet, 'Invented pottery').spent, 0, 'a category with no activity is named, at 0');
  const group = detail(quiet, 'Invented outdoor group');
  assert.deepEqual((group.children || []).map(c => c.label).sort(), ['Invented climbing', 'Invented kayaking'],
    'a new group lists its children beneath it');
  assert.equal(group.spent, 0, 'the group figure is its children\'s');
  assert.equal(quiet.other.spent, 0, 'nothing is deducted for a name alone');
  assert.equal(quiet.other.hold, 0, 'and nothing is held for it');
  // Names the incumbent rules own are never discovered: income, the Groceries row and its group.
  for (const owned of ['Payroll', 'Groceries', 'Invented food group', 'Invented bakery']) {
    assert.ok(!detailLabels(quiet).includes(owned), owned + ' is not listed as a new category');
  }
  assert.ok(!detailLabels(quiet).includes('Invented old hobby'), 'an archived category with no spending is not listed');

  // 3. A new child of a group the plan already covers belongs to that group, not also to Other.
  const child = current({ purchases: [[BAKERY, 15]] });
  assert.equal(child.byId('groceries').spent, 15, 'the 15 is Groceries spent (the group\'s row)');
  assert.equal(child.other.spent, 0, 'and not Other as well');
  assert.ok(!detailLabels(child).includes('Invented bakery'), 'the child is not listed under Other');

  // 4. An owner-approved mapping gives the id a dedicated row; the amount moves out of Other, the total is unchanged.
  const rows = [{ rowId: 'kayaking', categoryIds: [KAYAK] }];
  const before = current({ purchases: [[KAYAK, 12], [POTTERY, 5]] });
  const after = current({ purchases: [[KAYAK, 12], [POTTERY, 5]], rows });
  assert.equal(before.other.spent, 17, 'before the mapping: 12 + 5 are both in Other');
  assert.equal(after.byId('kayaking').spent, 12, 'after: the 12 is in the new row (old behaviour: no such row)');
  assert.equal(after.byId('kayaking').label, 'Invented kayaking', 'the row is named by its category');
  assert.equal(after.other.spent, 5, 'and leaves Other, which keeps the 5');
  assert.equal(after.byId('kayaking').spent + after.other.spent, before.other.spent, 'total spending is unchanged');
  assert.equal(after.byId('kayaking').planned, null, 'no invented plan target');
  assert.equal(after.byId('kayaking').hold, 12, 'a row that plans nothing holds what is spent');
  assert.equal(after.byId('kayaking').categoryClass, 'unclassified', 'class stays unclassified until the owner chooses');
  assert.ok(!detailLabels(after).includes('Invented kayaking'), 'a mapped category is no longer an Other detail');
  assert.ok(detailLabels(after).includes('Invented pottery'), 'an unmapped one still is');
  assert.equal(after.byId('groceries').spent, 0, 'existing rows are untouched');
  assert.equal(after.byId('groceries').planned, 90, 'existing targets are untouched');
  const chosen = current({ purchases: [[KAYAK, 12]], rows: [{ rowId: 'kayaking', categoryIds: [KAYAK], class: 'discretionary' }] });
  assert.equal(chosen.byId('kayaking').categoryClass, 'discretionary', 'the owner\'s class choice is carried');

  // 5. A rename changes only the label; the id keeps its row. A different id with the old name is a new, unmapped entry.
  const renamed = current({ purchases: [[KAYAK, 12], [KAYAK_AGAIN, 7]], rows, kayakName: 'Invented paddling',
    extraCategories: [{ id: KAYAK_AGAIN, name: 'Invented kayaking', group_id: null }] });
  assert.equal(renamed.byId('kayaking').label, 'Invented paddling', 'the row follows the category\'s new name');
  assert.equal(renamed.byId('kayaking').spent, 12, 'the id keeps its row and its 12');
  assert.equal(renamed.other.spent, 7, 'a different id with the old name is not the mapped one: its 7 is in Other');
  assert.equal(detail(renamed, 'Invented kayaking').spent, 7, 'and it is listed as its own, new, unmapped entry');

  // 6. Archived: no spending, no listing and no row; open-period spending stays once, under its last name.
  const archivedSpent = current({ purchases: [[OLD_ARCHIVED, 5]] });
  assert.equal(archivedSpent.other.spent, 5, 'archived with spending: the 5 stays counted once');
  assert.equal(detail(archivedSpent, 'Invented old hobby').spent, 5, 'and is listed under its last name');
  const archivedRow = current({ rows: [{ rowId: 'oldhobby', categoryIds: [OLD_ARCHIVED] }] });
  assert.equal(archivedRow.byId('oldhobby'), null, 'an archived category given a row, with no spending, plans nothing and shows no row');

  // 7. Targets: a group's own budget when set, else its children's; never both.
  const groupRows = [{ rowId: 'outdoors', categoryIds: [GROUP] }];
  const groupTarget = current({ purchases: [[KAYAK, 12], [CLIMB, 4]], rows: groupRows,
    budgets: { [GROUP]: 80, [KAYAK]: 30, [CLIMB]: 40 } });
  assert.equal(groupTarget.byId('outdoors').planned, payday(80), 'group budget 80 wins over children 30 + 40 (not 150)');
  assert.equal(groupTarget.byId('outdoors').spent, 16, 'the children\'s 12 + 4 are the group\'s spent, once');
  assert.equal(groupTarget.byId('outdoors').label, 'Invented outdoor group', 'a mapped group is named by its group');
  assert.equal(groupTarget.other.spent, 0, 'none of it is in Other');
  const childTargets = current({ purchases: [[KAYAK, 12]], rows: groupRows, budgets: { [KAYAK]: 30, [CLIMB]: 40 } });
  assert.equal(childTargets.byId('outdoors').planned, payday(70), 'no group budget: the children\'s 30 + 40');
  const noTarget = current({ purchases: [[KAYAK, 12]], rows: groupRows, budgets: {} });
  assert.equal(noTarget.byId('outdoors').planned, null, 'no budget anywhere: no invented target');
  // A child split out on its own row, with only the group's target known, is not given a share of it.
  const split = current({ purchases: [[KAYAK, 12]], rows: [{ rowId: 'kayaking', categoryIds: [KAYAK] }], budgets: { [GROUP]: 80 } });
  assert.equal(split.byId('kayaking').planned, null, 'a split-out child gets no invented share of its group\'s target');

  // 8. A refused catalog row or an invalid map fails closed and changes nothing.
  assert.throws(() => current({ rows: [{ rowId: 'groceries', categoryIds: [KAYAK] }] }), /category-rows-invalid/,
    'a mapping that reuses an existing row id is refused');
  assert.throws(() => current({ rows: [{ rowId: 'a-row', categoryIds: [KAYAK] }, { rowId: 'b-row', categoryIds: [KAYAK] }] }),
    /category-rows-invalid/, 'one id on two rows is refused');
  // 9. Nothing raw leaves the provider reader: the packet carries Atlas references and names, never a Lunch Money id.
  H.resetCaptures();
  const served = H.dataOf(world({ purchases: [[KAYAK, 12]], rows })).packet;
  const published = JSON.stringify([served.categoryDiscovery, served.transactions.map(tx => tx.categoryRef)]);
  assert.ok(/cat-[0-9a-f]{12}/.test(published), 'control: the packet carries references');
  for (const id of [KAYAK, CLIMB, POTTERY, GROUP, OLD_ARCHIVED]) {
    assert.ok(!new RegExp('\b' + id + '\b').test(published), 'no Lunch Money id ' + id + ' in the published discovery');
  }
  assert.ok(!/categoryIds|"id":s*d/.test(published), 'and none of the private map');

  // 10. A closed past period keeps its saved close. Captured with the mapping, it still shows the dedicated row under
  // its saved name after the category is renamed and the mapping is gone: never rebuilt from today's catalog.
  const dated = o => {
    const w = world({ ...o, purchases: [[KAYAK, 12, '2026-10-02']] });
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
  const later = dated({ kayakName: 'Invented paddling' });
  later.capturedHistory = [dated({ rows })];
  H.resetCaptures();
  const { data, error } = H.dataOf(later);
  assert.equal(error, null, 'the live overlay is applied');
  assert.ok(data.periodHistory.some(rec => rec.content.kind === 'closing' && rec.content.period.start === '2026-09-25'),
    'positive control: the closed period was captured with its dedicated row');
  const advice = Forecast.recommend(data.plan, data.plan.opening.asOf, Forecast.budgetRecommendInputs(data, {}));
  const closed = (advice.payPeriodViews || []).find(v => v.start === '2026-09-25');
  assert.ok(closed && closed.capturedClose, 'the closed period is read from the saved close');
  const savedRow = (closed.householdBudget || []).find(r => r && r.id === 'kayaking');
  assert.ok(savedRow, 'the saved close keeps the dedicated row (it is not rebuilt from the current catalog)');
  assert.equal(savedRow.spent, 12, 'with the 12 it closed with');
  assert.equal(savedRow.label, 'Invented kayaking', 'under the name it closed with, not the later rename');
  assert.equal((closed.householdBudget || []).find(r => r && r.otherSpending), undefined, 'and no Other spending is rebuilt beside it');
  return { moved: after.byId('kayaking').spent, other: after.other.spent };
}

module.exports = { proveNewCategoriesById };

if (require.main === module)
  proveNewCategoriesById().then(
    r => console.log('OD-091 new categories by id', JSON.stringify(r)),
    e => { console.error(e.stack); process.exitCode = 1; }
  );
