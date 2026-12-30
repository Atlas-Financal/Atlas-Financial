'use strict';

// #2048: a purchase and refund the ledger already groups must count once,
// consistently, however the provider returns the group. Lunch Money's group
// parent row carries the net amount; when the provider ALSO returns the
// child rows, the parent is suppressed (skipSplitParent) and the children
// carry the group — so a grouped refund child must net against its category
// exactly as the group-parent row does. Before the fix the refund child was
// treated as unlinked (linkedCategoryRefund admitted only a refund row that
// is itself a group parent), so the same group showed spent 40 with the
// children present and 15 without them.
//
// The fix only READS the ledger's own grouping: the child's parentId names
// a group parent present in the packet (the observer reads parentId from
// Lunch Money's v1 parent_id / v2 group_parent_id). Atlas never pairs a
// purchase and a refund itself: the controls below prove a standalone
// refund, and a grouped refund whose parent row is absent from the packet,
// still never net (rule 17).
//
// Real path throughout: acceptance harness world -> provider observation ->
// live plan -> Forecast -> the rendered Stack category sheet. Invented
// figures only.
//
//   node test/test-group-refund-counts-once.js
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const F = require('../public/forecast');
const { loadStackPage } = require('./lib/budget-page-harness');

let checks = 0;
const eq = (actual, expected, why) => { assert.deepEqual(actual, expected, why); checks++; };

async function run(parentAmount, kids, { includeChildren, includeParent = true, omitChildId = null, legacySplit = false }) {
  const w = H.baseWorld('2026-10-14');
  w.transactions = [H.lm({ id: 659999, date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  H.productionOpening(w);
  const row = (id, amount, pending) => ({ ...H.lm({ id, date: '2026-10-11', amount, pending, category: 'Groceries', account: 'chequing-a', payee: 'Invented market' }),
    [legacySplit ? 'parent_id' : 'group_parent_id']: 7001 });
  const childRows = kids.map(([id, amt, pending]) => row(id, amt, pending));
  const parent = { ...H.lm({ id: 7001, date: '2026-10-11', amount: parentAmount, category: 'Groceries', account: 'chequing-a', payee: 'Invented market' }),
    ...(legacySplit ? { has_children: true } : { is_group_parent: true, plaid_account_id: null, manual_account_id: null }),
    children: childRows.map(k => ({ id: k.id, plaid_account_id: childRows[0].plaid_account_id, manual_account_id: null, group_parent_id: 7001 })) };
  const payload = H.rawPayload(w);
  if (includeParent) payload.transactions.push(parent);
  if (includeChildren) payload.transactions.push(...childRows.filter(child => child.id !== omitChildId));
  const out = Live.fromObservation({ data: H.canonicalOf(w, H.planOf(w)), payload, accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  if (out.error) throw out.error;
  const advice = F.recommend(out.data.plan, F.budgetAsOf(out.data), F.budgetRecommendInputs(out.data, {}));
  const view = advice.payPeriodViews.find(v => v.timelineRole === 'current');
  const rowOut = view.householdBudget.find(r => r.id === 'groceries');
  const page = await loadStackPage({ data: out.data });
  const sheet = page.sandbox.StackSheet.html(page.context(), 'budget:groceries');
  return {
    coverage: out.data.liveOverlay.currentPeriodActuals.transactionCoverage,
    spent: rowOut.spent,
    purchases: rowOut.recon.map(r => r.amount),
    matches: rowOut.reconMatchesSpent,
    groupsToConfirm: (rowOut.groupsToConfirm || []).length,
    confirmationShown: /data-stack-budget-group-status[\s\S]*?To confirm/.test(sheet),
    // Display-only: the dash is now wrapped as <span role="img" aria-label="not available">—</span>; read the printed text, not the first span.
    sheet: ((sheet.match(/stack-sheet-big[^>]*>([\s\S]*?)<i>/) || [])[1] || '').replace(/<[^>]*>/g, ''),
    unlinkedTotal: view.unlinkedRefunds ? view.unlinkedRefunds.total : null,
  };
}

async function plainRun(rows) {
  const w = H.baseWorld('2026-10-14');
  w.transactions = [H.lm({ id: 659999, date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  payload.transactions.push(...rows);
  const out = Live.fromObservation({ data: H.canonicalOf(w, H.planOf(w)), payload, accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
  if (out.error) throw out.error;
  const advice = F.recommend(out.data.plan, F.budgetAsOf(out.data), F.budgetRecommendInputs(out.data, {}));
  const view = advice.payPeriodViews.find(v => v.timelineRole === 'current');
  const rowOut = view.householdBudget.find(r => r.id === 'groceries');
  return { spent: rowOut.spent, purchases: rowOut.recon.map(r => r.amount),
    unlinkedTotal: view.unlinkedRefunds ? view.unlinkedRefunds.total : null };
}

(async () => {
  // 1. The group returned as its parent alone: net 15.
  const parentOnly = await run(15, [[7002, 40], [7003, -25]], { includeChildren: false });
  eq(parentOnly.coverage, 'complete', 'parent-only coverage complete');
  eq(parentOnly.spent, 15, 'parent-only spent is the group net 15');
  eq(parentOnly.purchases, [15], 'parent-only list is the parent row');
  eq(parentOnly.sheet, '$15', 'parent-only sheet headline is $15');

  // 2. The same group with its child rows also returned: identical figures.
  const withChildren = await run(15, [[7002, 40], [7003, -25]], { includeChildren: true });
  eq(withChildren.coverage, 'complete', 'with-children coverage complete');
  eq(withChildren.spent, 15, 'with-children spent is still the group net 15, not 40');
  eq(withChildren.purchases, [40, -25], 'the purchase list shows the purchase and the grouped refund');
  eq(withChildren.matches, true, 'the list reconciles to the total it prints');
  eq(withChildren.sheet, '$15', 'with-children sheet headline agrees: $15');
  eq(withChildren.unlinkedTotal, null, 'the grouped refund is not also listed as unlinked');

  // 3. Child amounts edited inside the group (50 / -25, parent net 25):
  //    the total follows the children, matching the updated parent shape.
  const edited = await run(25, [[7002, 50], [7003, -25]], { includeChildren: true });
  eq(edited.spent, 25, 'edited children: spent 25');
  eq(edited.purchases, [50, -25], 'edited children: list 50 and -25');
  eq(edited.sheet, '$25', 'edited children: sheet $25');

  // 4. A child added to the group (40 + 10 / -25, parent net 25).
  //    RE-POINT (one rule for money that comes back): both purchases stand in groceries, so whichever the 25 undoes, 40 + 10 - 25 = 25 is spent,
  //    the group's own net. It pinned 50 with the 25 unmatched, because nobody can tell which of the two came back.
  const extra = await run(25, [[7002, 40], [7003, -25], [7004, 10]], { includeChildren: true });
  eq(extra.spent, 25, 'extra child: spent 25, the group\'s net');
  eq([...extra.purchases].sort((a, b) => a - b), [-25, 10, 40], 'extra child: the two purchases and the refund listed');
  eq(extra.unlinkedTotal, null, 'extra child: nothing is unmatched');
  eq(extra.sheet, '$25', 'extra child: sheet $25');

  // 5. A refund larger than its purchase (40 / -50, parent net -10). This pinned spent -10 before Grok Bot's ruling (rule 17, Slack
  //    2026-12-02, issue #1706 comments 7348215375 and 7349916291): the linked refund is capped at the purchase, so the category reads 0
  //    (40 less the matched 40), the 10 excess stays unmatched (no category, not income) and lists on its own.
  const negative = await run(-10, [[7002, 40], [7003, -50]], { includeChildren: true });
  eq(negative.spent, 0, 'refund above its purchase: spent 0, capped at the purchase');
  eq(negative.purchases, [40, -40], 'refund above its purchase: list 40 and the matched -40');
  eq(negative.unlinkedTotal, 10, 'refund above its purchase: the 10 excess is unmatched');

  // 6. Control (rule 17): a standalone purchase and refund the ledger did
  //    NOT group never net; the refund is listed as unlinked.
  const plain = (id, amount) => H.lm({ id, date: '2026-10-11', amount, category: 'Groceries', account: 'chequing-a', payee: 'Invented market' });
  const standalone = await plainRun([plain(7002, 40), plain(7003, -25)]);
  // RE-POINT: ruling Dec 19 (a standalone refund raises Surplus; it is not a fault and
  // lowers its category (M1). Hand: 40 - 25 = 15. This pinned 40 (rule 17 no-netting) before.
  eq(standalone.spent, 15, 'standalone refund nets: spent 40 - 25 = 15');
  eq(standalone.purchases, [40, -25], 'standalone refund is listed with its purchase');
  eq(standalone.unlinkedTotal, null, 'standalone refund is no longer listed under Refunds not linked');

  // 7. Grouped children whose group parent row is absent from the packet: the group proves nothing, but the market is the same one, so they read
  //    like the standalone pair above. RE-POINT (one rule for money that comes back): this pinned 40 with the 25 unlinked.
  const kid = (id, amount) => ({ ...plain(id, amount), group_parent_id: 7001 });
  const dangling = await run(15, [[7002, 40], [7003, -25]], { includeChildren: true, includeParent: false });
  eq(dangling.spent, 15, 'parent absent: 40 - 25 = 15, by the shop');
  eq(dangling.unlinkedTotal, null, 'parent absent: nothing is unlinked');

  const ungroupedPending = await plainRun([{ ...plain(7008, 40), is_pending: true, status: 'pending' }]);
  eq(ungroupedPending.spent, 40, 'ungrouped pending purchases still use the existing Budget rule');

  const legacy = await run(15, [[7002, 40, true], [7003, -25]], { includeChildren: true, legacySplit: true });
  eq(legacy.spent, 15, 'a legacy split keeps its existing pending spend');
  eq(legacy.groupsToConfirm, 0, 'a legacy split carries no explicit-ledger group status');

  // Batch 10 (CHANGED by the lead's B5 decision on Grok Bot's answer, #2307 7563077455, and Dot's FINISH 7563370367): nothing on a ledger row
  // tells an original pending purchase from a pending twin of a posted charge, so a pending purchase never lends a refund any cap. While the
  // purchase is pending the posted refund stays unmatched (listed as an unlinked refund, no category, not income) and the group keeps To
  // confirm; once the same purchase posts in the group the refund applies (the posted phase is the with-children case above: Spent 15).
  const pendingPurchase = await run(15, [[7002, 40, true], [7003, -25]], { includeChildren: true });
  eq(pendingPurchase.coverage, 'complete', 'pending purchase: the observed rows are complete');
  eq(pendingPurchase.spent, 0, 'pending purchase: nothing counts yet, the refund is unmatched');
  eq(pendingPurchase.purchases, [], 'pending purchase: no row supports Spent');
  eq(pendingPurchase.unlinkedTotal, 25, 'pending purchase: the posted refund is listed as unmatched');
  eq(pendingPurchase.matches, true, 'pending purchase: Spent and its posted rows reconcile');
  eq(pendingPurchase.groupsToConfirm, 1, 'pending purchase: Forecast identifies one group to confirm');
  // 3.3 decision 3 no confirmation wording on the page: the page prints no group status; Forecast still lists the group.
  eq(pendingPurchase.confirmationShown, false, 'pending purchase: Stack prints no confirmation wording (3.3-3)');

  const pendingRefund = await run(15, [[7002, 40], [7003, -25, true]], { includeChildren: true });
  eq(pendingRefund.spent, 40, 'pending refund: only the posted purchase counts');
  eq(pendingRefund.purchases, [40], 'pending refund: only the posted purchase supports Spent');
  eq(pendingRefund.groupsToConfirm, 1, 'pending refund: Forecast identifies one group to confirm');
  eq(pendingRefund.confirmationShown, false, 'pending refund: Stack prints no confirmation wording (3.3-3)');

  const missingRefund = await run(15, [[7002, 40], [7003, -25]], { includeChildren: true, omitChildId: 7003 });
  eq(missingRefund.coverage, 'incomplete', 'missing child: the provider coverage remains incomplete');
  eq(missingRefund.spent, null, 'missing child: the inexact category amount stays withheld');
  eq(missingRefund.sheet, '—', 'missing child: Stack shows a dash');
  eq(missingRefund.groupsToConfirm, 1, 'missing child: Forecast identifies one group to confirm');
  eq(missingRefund.confirmationShown, false, 'missing child: Stack prints no confirmation wording (3.3-3)');

  for (const complete of [parentOnly, withChildren]) {
    eq(complete.groupsToConfirm, 0, 'complete group: no unresolved status');
    eq(complete.confirmationShown, false, 'complete group: Stack has no unresolved status');
  }

  console.log(`test-group-refund-counts-once: ${checks} checks passed`);
})().catch(e => { console.error(e.stack); process.exitCode = 1; });
