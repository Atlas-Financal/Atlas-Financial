'use strict';
// #2005 (Dale's rule 17 ruling, Grok Bot): a pending card purchase the ledger has already sorted (it has a
// category) counts as the purchase itself, with no hold, exactly like a posted purchase with that category.
// Invented provider observation -> real Stack mount, current main behaviour (VERIFY: already satisfied).
// Controls: the pending row plus its posted twin counts once through the EXISTING twin rules (a Lunch Money link,
// or the bank's identical description with an exactly equal amount); an UNSORTED pending row keeps today's
// behaviour; an equal posting under another description pairs nothing (the existing safety, the mutant that proves
// the pair assertions have teeth). No new matcher, no marker, no household data.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const identity = { rules: [], billPaymentPayees: [] };
const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldPath = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfill = require.resolve('../fixtures/card-backfill-data');
const DAY = '2026-10-01', BOUGHT = '2026-09-20', POSTED = '2026-09-21';
function loadWorld() {
  const modules = [registry, backfill, worldPath];
  const prior = modules.map(id => require.cache[id]);
  require.cache[registry] = { id: registry, loaded: true, exports: identity };
  try { return require(worldPath).world; }
  finally {
    modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; });
  }
}
const pendingRow = (id, extra = {}) => ['card', 40, BOUGHT, 'purchase', { is_pending: true, id, original_name: 'INVENTED GROCER 7', ...extra }];
const postedRow = (id, extra = {}) => ['card', 40, POSTED, 'purchase', { id, original_name: 'INVENTED GROCER 7', ...extra }];
async function read(world, rows) {
  const input = world(rows, { asOf: DAY, minimumDate: '2026-09-25', identity, edit(candidate) {
    for (const account of candidate.payload.accounts) {
      account.last_fetch = account.plaid_last_successful_update = account.updated_at
        = account.balance_last_update = DAY + 'T17:00:00Z';
    }
  } });
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const { recommendation } = page.context();
  const view = recommendation.payPeriodViews.find(row => row.role === 'active');
  const line = view.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
  const groceries = (view.householdBudget || []).find(row => /grocer/i.test(row.label || row.name || ''));
  return {
    groceries: groceries && groceries.spent,
    spent: line.spent.amount, spentTrust: line.spent.trust, spentReasons: line.spent.reasons || [],
    target: line.target.amount, newCharges: line.target.newCharges,
    holds: { plan: view.operatingPlanUnavailable === true,
      funding: view.fromTodayFunding && view.fromTodayFunding.status,
      failures: ((view.fromTodayFunding || {}).evidenceFailures || []).map(row => row.code),
      coverage: (recommendation.cardPurchaseCoverage || {}).status },
  };
}
async function proveSortedPendingPurchaseFinal() {
  const world = loadWorld();
  const posted = await read(world, [postedRow(777002)]);
  assert.deepEqual([posted.groceries, posted.spent, posted.target, posted.newCharges], [40, 40, 40, 40], 'control: a posted sorted purchase counts 40 in Budget and Credit');

  // 1. A sorted pending purchase counts exactly like the posted one, with no hold.
  const pending = await read(world, [pendingRow(777001)]);
  assert.deepEqual([pending.groceries, pending.spent, pending.target, pending.newCharges], [40, 40, 40, 40],
    'a sorted pending purchase counts 40 in its Budget row and in Credit (spent, target, new charges)');
  assert.deepEqual(pending.holds, { plan: false, funding: 'ready', failures: [], coverage: 'ready' },
    'no hold, reserve or unavailable state for a sorted pending purchase');

  // 2. The pending row plus its posted twin counts once, through the existing twin rules only.
  const exact = await read(world, [pendingRow(777011), postedRow(777012)]);
  assert.deepEqual([exact.groceries, exact.spent, exact.target], [40, 40, 40], 'equal amount, identical bank description: counted once');
  const linked = await read(world, [pendingRow(777021, { original_name: 'INVENTED GROCER 8' }),
    postedRow(777022, { original_name: 'INVENTED GROCER 8', pending_transaction_id: 777021 })]);
  assert.deepEqual([linked.groceries, linked.spent, linked.target], [40, 40, 40], 'a Lunch Money link to the pending row: counted once');
  assert.deepEqual([exact.holds, linked.holds], [pending.holds, pending.holds], 'a paired purchase raises no hold either');

  // 3. Mutant: without the existing pairing evidence nothing is paired (doubt pairs nothing), so the pair
  // assertions above are not satisfied by a blanket de-duplication.
  const unlinked = await read(world, [pendingRow(777031), postedRow(777032, { original_name: 'ANOTHER INVENTED GROCER 9' })]);
  assert.deepEqual([unlinked.groceries, unlinked.target], [80, 80], 'an equal posting under another description with no link pairs nothing');

  // 4. An UNSORTED pending purchase (no category): not counted in Groceries. A pending card charge counts toward the card's Spent,
  // tagged estimated (OD-029). By hand: one 40 purchase, so Spent 40, with its reasons (no category, still pending), never as final.
  const unsorted = await read(world, [pendingRow(777041, { category_name: null })]);
  assert.equal(unsorted.groceries, 0, 'an unsorted pending purchase is not counted in Groceries');
  assert.equal(unsorted.spent, 40, 'an unsorted pending purchase counts 40 in Credit');
  assert.equal(unsorted.spentTrust, 'estimated', 'it is not final in Credit');
  assert.ok(['charge-category-unconfirmed', 'includes-pending'].every(reason => unsorted.spentReasons.includes(reason)), 'it stays unconfirmed (' + unsorted.spentReasons + ')');
}
module.exports = { proveSortedPendingPurchaseFinal };
