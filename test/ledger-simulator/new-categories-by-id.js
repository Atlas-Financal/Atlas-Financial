'use strict';

// OD-091 (#2141 design note): a category or group Lunch Money gains later appears in Budget without a PR, found by its
// stable id and type. Names are display labels only. A new eligible id's transactions are counted under Other spending,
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
const { loadStackPage } = require('../lib/budget-page-harness');
const { world: household } = require('./household');
const { observation } = require('./replay');

const SETTINGS = { budget_period_granularity: 'month', budget_period_quantity: 1, budget_period_anchor_date: '2026-01-01' };
const OCCURRENCES = budgeted => ['2026-09', '2026-10', '2026-11', '2026-12'].map(m => ({
  start_date: m + '-01', end_date: m + '-' + (m.endsWith('09') || m.endsWith('11') ? '30' : '31'), budgeted }));
const payday = monthly => Math.round(monthly * 14 / 30.4375 * 100) / 100;
const round2 = v => Math.round(v * 100) / 100;
const OLD_ARCHIVED_CHILD = 311;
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
    from: ['Groceries'], lunchMoneyCategoryGroupId: 9100 }, ...(opts.extraBudget || [])];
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
  return { view, rows, byId, other };
}
async function proveOtherTransactionsOnly() {
  H.resetCaptures();
  const { data, error } = H.dataOf(world({ purchases: [
    [POTTERY, 12, '2026-10-11'], [KAYAK, 5, '2026-10-13'],
  ] }));
  assert.equal(error, null);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(period => period.role === 'active');
  page.selectPeriod(view.start);
  const sheet = page.sandbox.StackSheet.html(page.context(), 'budget:other-spending');
  assert.ok(sheet, 'the served Other spending sheet opens');
  assert.doesNotMatch(sheet, /data-stack-budget-details|Invented pottery|Invented outdoor group|Invented climbing/,
    'no category, group or quiet child is printed');
  const row = view.householdBudget.find(item => item.otherSpending);
  assert.equal(row.spent, 17);
  assert.equal(row.hold, 17);
  assert.equal(Object.hasOwn(row, 'details'), false, 'the category display payload is not carried');
  assert.match(sheet, /Invented shop 301[\s\S]*Invented shop 303/, 'transactions keep the ledger name and newest-first order');
  assert.match(sheet, /\$17/, 'the sheet keeps the unchanged header total');
}

async function proveNewCategoriesById() {
  await proveOtherTransactionsOnly();
  // 1. A new category with spending, not yet mapped: Other spending holds the 12 once, and names the category.
  const unmapped = current({ purchases: [[POTTERY, 12]] });
  assert.equal(unmapped.other.spent, 12, 'the 12 is in Other once');
  assert.equal(unmapped.byId('groceries').spent, 0, 'the 12 is not Groceries');
  assert.equal(unmapped.other.planned, null, 'no invented plan target for Other');

  // 2. The top-level Other row can still appear before activity, but
  // the category-only table is gone and its presence has no financial effect.
  const quiet = current({});
  assert.ok(quiet.other, 'Other spending is still published before spending');
  assert.equal(quiet.other.spent, 0, 'nothing is deducted for a name alone');
  assert.equal(quiet.other.hold, 0, 'and nothing is held for it');
  assert.equal(quiet.other.recon.length, 0, 'there are no fabricated transactions');
  assert.equal(Object.hasOwn(quiet.other, 'details'), false);

  // 3. A new child of a group the plan already covers belongs to that group, not also to Other.
  const child = current({ purchases: [[BAKERY, 15]] });
  assert.equal(child.byId('groceries').spent, 15, 'the 15 is Groceries spent (the group\'s row)');
  assert.equal(child.other.spent, 0, 'and not Other as well');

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

  // 6. Archived: no spending, no listing and no row; open-period spending stays once, under its last name.
  const archivedSpent = current({ purchases: [[OLD_ARCHIVED, 5]] });
  assert.equal(archivedSpent.other.spent, 5, 'archived with spending: the 5 stays counted once');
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
    assert.ok(!new RegExp('\\b' + id + '\\b').test(published), 'no Lunch Money id ' + id + ' in the published discovery');
  }
  assert.ok(!/categoryIds|"id":\s*\d/.test(published), 'and none of the private map');

  // 11. A group and one of its children both mapped. The group's target is its own budget, else the children it still
  // owns: a child on its own row is not summed into the group's figure as well (it would be held twice). Children that
  // are not listed at all (a name-keyed identity, an archived category) are no part of it either.
  const both = [{ rowId: 'outdoors', categoryIds: [GROUP] }, { rowId: 'kayaking', categoryIds: [KAYAK] }];
  const bothMapped = current({ purchases: [[KAYAK, 12], [CLIMB, 4]], rows: both, budgets: { [KAYAK]: 30, [CLIMB]: 40 } });
  assert.equal(bothMapped.byId('kayaking').planned, payday(30), 'the split-out child holds its own 30');
  assert.equal(bothMapped.byId('outdoors').planned, payday(40), 'the group holds only the child it owns (40), not 30 + 40 (old behaviour: 70)');
  assert.equal(bothMapped.byId('kayaking').spent, 12, 'the child\'s 12 is on its own row');
  assert.equal(bothMapped.byId('outdoors').spent, 4, 'and the group keeps the 4 it owns');
  assert.equal(bothMapped.byId('kayaking').hold + bothMapped.byId('outdoors').hold, round2(payday(30) + payday(40)),
    'the two rows hold 70 between them, once');
  const ownedOnly = current({ purchases: [[CLIMB, 4]], rows: groupRows, budgets: { [KAYAK]: 30, [CLIMB]: 40, 310: 25, [OLD_ARCHIVED_CHILD]: 15 },
    extraCategories: [{ id: 310, name: 'Invented excluded', group_id: GROUP, exclude_from_budget: true }, { id: OLD_ARCHIVED_CHILD, name: 'Invented old paddle', group_id: GROUP, archived: true }] });
  assert.equal(ownedOnly.byId('outdoors').planned, payday(70), 'a child the ledger excludes from budgets (25) and an archived child (15) add nothing to the group\'s 30 + 40');

  // 12. Ownership is by id, not by name. A mapped id renamed to a name an incumbent row answers to keeps its row (and
  // the incumbent keeps its own); a new id with such a name is read by its id, never counted on the incumbent row.
  const named = [{ rowId: 'kayaking', label: 'Invented kayaking', categoryIds: [KAYAK] }];
  const toGroupOwned = current({ purchases: [[KAYAK, 12], [201, 6]], rows: named, kayakName: 'Groceries' });
  assert.equal(toGroupOwned.byId('kayaking').spent, 12, 'renamed to a group-owned row\'s label: the mapped id keeps its 12 (old behaviour: no row)');
  assert.equal(toGroupOwned.byId('groceries').spent, 6, 'and Groceries keeps only its own category\'s 6');
  assert.equal(toGroupOwned.other.spent, 0, 'nothing in Other');
  const pets = [{ id: 'pets', label: 'Invented pets', class: 'discretionary', plannedPayday: 20, confidence: 'confirmed', from: ['Invented pets'] }];
  const toNameOnly = current({ purchases: [[KAYAK, 12]], rows: named, kayakName: 'Invented pets', extraBudget: pets });
  assert.equal(toNameOnly.byId('kayaking').spent, 12, 'renamed to a name-only row\'s name: the owner\'s mapping by id still wins');
  assert.equal(toNameOnly.byId('pets').spent, 0, 'the name-only row does not take it');
  const newId = current({ purchases: [[310, 9], [201, 6]], extraCategories: [{ id: 310, name: 'Groceries', group_id: null }] });
  assert.equal(newId.other.spent, 9, 'a new id named like a group-owned row is not that row\'s: its 9 is in Other (old behaviour: dropped, counted on Groceries)');
  assert.equal(newId.byId('groceries').spent, 6, 'Groceries keeps only the category it owns by id');
  assert.equal(newId.byId('groceries').planned, 90, 'and its target');
  // In a group the plan names no row for, a category is still read by its name, as before: a row found by its name alone
  // keeps it, and an id named like a group-owned row's label is read by its id instead.
  const unclaimed = { id: 9500, name: 'Invented misc group', is_group: true };
  const inUnclaimed = current({ purchases: [[310, 9], [201, 6]], extraCategories: [unclaimed, { id: 310, name: 'Groceries', group_id: 9500 }] });
  assert.equal(inUnclaimed.other.spent, 9, 'a new id named like Groceries, in a group the plan names no row for: its 9 is in Other (old behaviour: counted on Groceries by its name)');
  assert.equal(inUnclaimed.byId('groceries').spent, 6, 'Groceries keeps only the category it owns by id');
  const incumbentByName = current({ purchases: [[310, 9]], extraBudget: pets, extraCategories: [unclaimed, { id: 310, name: 'Invented pets', group_id: 9500 }] });
  assert.equal(incumbentByName.byId('pets').planned, 20, 'the incumbent target stays unchanged');

  // 13. Empty groups add no transaction or plan target.
  const emptyGroups = current({ extraCategories: [{ id: 9400, name: 'Invented empty group', is_group: true },
    { id: 9401, name: 'Invented retired group', is_group: true, archived: true }] });
  assert.equal(emptyGroups.other.planned, null, 'and no target');
  assert.equal(emptyGroups.other.recon.length, 0, 'empty groups add no transactions');

  // 14. Mapping a category never changes what the household sets aside. A 12.34 purchase on a second card counts once
  // either way: the Budget hold and Surplus are the same unmapped and mapped, so Credit still offsets the charge the
  // dedicated row holds. Surplus: pay 2,314.42 − kiln 65.76 − bell 13.14 − card minimum 34.37 − second minimum 11.03 −
  // line minimum 80.90 − hold 493.73 (the 481.39 base plus the 12.34) = 1,615.49.
  // RP-BUDGET re-point (rules 3.7 one Budget pot and 3.8 one card, one hold). Hand derivation from household.js (seed 73, day 3):
  //   budgeted = Groceries 300 + Restaurants 100 + Fuel 27.13 + Household 27.13 + Pets 27.13 = 481.39;
  //   spent    = Groceries (orchard 1.51 + 1.52 + 1.53 + 1.54 = 6.10, stall 2.11 on card + 2.12 on second) 10.33 + the 12.34 = 22.67.
  //   3.7: the hold is max(481.39, 22.67) = 481.39 (was 481.39 + 12.34 = 493.73, per-row max summed: the replaced rule).
  //   3.8: a held card purchase offsets that card's minimum once: card 34.37 − 2.11 = 32.26; second 11.03 − (2.12 + 12.34) -> 0.
  //   Surplus = 2,314.42 − 65.76 − 13.14 − 32.26 − 0 − 80.90 − 481.39 = 1,640.97 (was 1,615.49: OD-088 spill + per-row hold).
  const onCard = async (rows, name = 'Invented sailing') => {
    const ev = { start: 3, rows: [{ id: 775002, key: 'second', cents: 1234, payee: 'Invented merchant', label: 'Uncategorized', when: 3, sync: 3,
      raw: { category_id: 9901 } }], entries: [{ id: 775002, key: 'second', cents: 1234, day: 3 }],
      configure: w => { w.categories.push({ id: 9901, name, group_id: null }); if (rows) w.categoryRows = rows; } };
    const observed = await observation(73, 3, [ev], undefined, household(73, 3, [ev]));
    assert.ok(observed.qualified, 'the invented reading qualifies');
    const d = observed.data;
    const view = Forecast.recommend(d.plan, d.meta.asOf, Forecast.budgetRecommendInputs(d, { periods: [], settlementEvidence: null }))
      .payPeriodViews.find(p => p.role === 'active');
    const line = view.stackSummary.credit.lines.find(l => l.id === 'cashback');
    const row = view.householdBudget.find(r => r.id === (rows ? 'sailing' : 'other-spending'));
    return { hold: Math.round(view.budgetHold * 100), surplus: Math.round(view.stackSummary.surplus.amount * 100),
      offset: (line.deduction || line.amount).countedOffset, spent: row ? row.spent : 0 };
  };
  const cardUnmapped = await onCard(null);
  const cardMapped = await onCard([{ rowId: 'sailing', categoryIds: [9901] }]);
  assert.equal(cardUnmapped.hold, Math.max(48139, 1033 + 1234), 'unmapped: one pot, the Budget hold is max(481.39, 22.67) = 481.39 (3.7)');
  assert.equal(cardUnmapped.hold, 48139, 'unmapped: the 12.34 draws on unused room, the hold stays 481.39 (3.7)');
  assert.equal(cardUnmapped.surplus, 231442 - 6576 - 1314 - (3437 - 211) - Math.max(0, 1103 - 212 - 1234) - 8090 - 48139,
    'unmapped: Surplus is 1,640.97 (3.7 hold 481.39; 3.8 held purchases offset each card minimum once)');
  assert.equal(cardUnmapped.surplus, 164097, 'unmapped: Surplus is 1,640.97');
  assert.equal(cardMapped.spent, 12.34, 'mapped: the 12.34 is on its own row');
  assert.equal(cardMapped.hold, 48139, 'mapped: the Budget hold is the same 481.39 (3.7)');
  assert.equal(cardMapped.surplus, cardUnmapped.surplus, 'mapped: Surplus is the same as unmapped');
  assert.equal(cardMapped.surplus, 164097, 'mapped: Surplus is 1,640.97 (3.7 + 3.8, hand value above; old behaviour: the charge deducted again through Credit)');
  // Controls: the account and evidence decide. A card purchase under a label that resembles a card's interest stays out of Budget
  // mapped or not (hold unchanged at 481.39, no row), and one under a merely bill-like label keeps its mapped row.
  const interestUnmapped = await onCard(null, 'Interest charge');
  const interestMapped = await onCard([{ rowId: 'sailing', categoryIds: [9901] }], 'Interest charge');
  assert.equal(interestUnmapped.hold, 48139, 'card interest label, unmapped: the Budget hold is the base 481.39');
  assert.equal(interestMapped.hold, 48139, 'mapped: unchanged');
  assert.equal(interestMapped.surplus, interestUnmapped.surplus, 'and so is Surplus');
  assert.equal(interestMapped.spent, 0, 'the mapped row holds none of it');
  const billLabel = await onCard([{ rowId: 'sailing', categoryIds: [9901] }], 'Insurance');
  assert.equal(billLabel.spent, 12.34, 'a card purchase under a bill-like label keeps its mapped row');
  assert.equal(billLabel.hold, 48139, 'with the hold counted once: one pot max(481.39, 22.67) = 481.39 (3.7)');
  assert.equal(cardMapped.offset, cardUnmapped.offset, 'the charge Credit already counts is the same mapped or not');
  // 16. The exclusion is the purchase's, by its own account and evidence, never the category's name. An eligible cash
  // category renamed to a label that resembles a card's interest keeps its row and class (the 12 is an ordinary cash
  // purchase).
  const interestNamed = current({ purchases: [[KAYAK, 12]], kayakName: 'Interest charge',
    rows: [{ rowId: 'kayaking', label: 'Invented kayaking', class: 'discretionary', categoryIds: [KAYAK] }] });
  assert.equal(interestNamed.byId('kayaking').spent, 12, 'the cash purchase keeps its mapped row after the rename (old behaviour: generic Other, row and class lost)');
  assert.equal(interestNamed.byId('kayaking').categoryClass, 'discretionary', 'and its class');
  assert.equal(interestNamed.other.spent, 0, 'nothing in Other');

  // 15. Exclusions are Forecast's, settled by what its classifier does with the purchase, not by a name list. A new id
  // that only shares the label of an exclusion identity but classifies as an ordinary unclassified purchase is
  // discovered (named under Other, mappable by its id); real exclusions stay out (a transfer, a card payment).
  const labelled = current({ purchases: [[320, 8], [321, 3], [322, 2], [323, 1]], extraCategories: [
    { id: 320, name: 'Uncategorized', group_id: null }, { id: 321, name: 'Transfer', group_id: null },
    { id: 322, name: 'Insurance', group_id: null }, { id: 323, name: 'Credit card payment', group_id: null }] });
  // RP-BUDGET re-point, rules 3.1-3 and 3.3. Hand value: Other = 8 (Uncategorized) + 3 (the Transfer with no proven other side:
  // an unsorted household outflow sits in Other spending, 3.3) + 2 (Insurance label, an ordinary purchase) = 13. The 1 under
  // "Credit card payment" is a card repayment with unknown destination: never in Other spending (3.1-3), but it still counts
  // against Surplus in full once (checked below). Was 14 = 8 + 3 + 2 + 1 (the card payment also counted in Other).
  assert.equal(labelled.other.spent, 8 + 3 + 2, 'Other holds the 8, the unsorted 3 and the 2, never the card payment (3.1-3)');
  const labelledNoCardPayment = current({ purchases: [[320, 8], [321, 3], [322, 2]], extraCategories: [
    { id: 320, name: 'Uncategorized', group_id: null }, { id: 321, name: 'Transfer', group_id: null },
    { id: 322, name: 'Insurance', group_id: null }, { id: 323, name: 'Credit card payment', group_id: null }] });
  assert.equal(Math.round(labelled.view.stackSummary.surplus.amount * 100),
    Math.round(labelledNoCardPayment.view.stackSummary.surplus.amount * 100) - 100,
    'the 1 card payment lowers Surplus by exactly 1, once (3.1-3 / 3.3: counted once, never dropped)');
  const mappedLabel = current({ purchases: [[320, 8]], extraCategories: [{ id: 320, name: 'Uncategorized', group_id: null }],
    rows: [{ rowId: 'misc-box', label: 'Misc box', categoryIds: [320] }] });
  assert.equal(mappedLabel.byId('misc-box').spent, 8, 'and the owner can map it by its id: the 8 moves out of Other');
  assert.equal(mappedLabel.other.spent, 0, 'leaving Other empty');

  // 10. (Last: the closing capture needs a committed tree.) A closed past period keeps its saved close. Captured with the mapping, it still shows the dedicated row under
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

module.exports = { proveNewCategoriesById, proveOtherTransactionsOnly };

if (require.main === module)
  proveNewCategoriesById().then(
    r => console.log('OD-091 new categories by id', JSON.stringify(r)),
    e => { console.error(e.stack); process.exitCode = 1; }
  );
