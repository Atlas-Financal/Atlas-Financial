'use strict';
// Credit stack, Dale 2026-12-09: the stack measures card spending not yet paid back. A card with known spending and no
// paying-side debit in the period publishes a KNOWN ZERO repaid (estimated: never surer than the paying-side total, which only says "no confirmed payment") when the period's payment evidence is complete,
// not "unavailable". It stays unavailable when a card-side receipt, an in-flight payment or a payment with no card could
// hide a repayment. Invented data only: a 40 purchase, payments of 20.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const identity = { rules: [], billPaymentPayees: [] };
const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldPath = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfill = require.resolve('../fixtures/card-backfill-data');
const DAY = '2026-10-06';
const purchase = ['card', 40, '2026-10-03', 'purchase'];
const named = { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', notes: 'card payment: Travel Visa' };
const unnamed = { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer' };
const mystery = { payee: 'Mystery Co', original_name: 'Mystery Co', category_name: 'Uncategorized' };
const grocer = { payee: 'Corner Grocer', original_name: 'Corner Grocer', category_name: 'Groceries' };
const receipt = { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' };
function loadWorld() {
  const modules = [registry, backfill, worldPath];
  const prior = modules.map(id => require.cache[id]);
  require.cache[registry] = { id: registry, loaded: true, exports: identity };
  try { return require(worldPath).world; }
  finally {
    modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; });
  }
}
async function read(world, rows, extra) {
  const input = world(rows, { asOf: DAY, minimumDate: extra?.minimumDate || '2026-09-25', identity, ...(extra||{}), edit(candidate) {
    if (!extra?.minimumDate) candidate.data.plan.obligations.length = 0;
    if (extra?.mutate) extra.mutate(candidate);
    for (const account of candidate.payload.accounts)
      account.last_fetch = account.plaid_last_successful_update = account.updated_at = account.balance_last_update = DAY + 'T17:00:00Z';
  } });
  const { data } = Live.fromObservation(input);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(row => row.role === 'active');
  const line = view.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
  assert.ok(line, 'the Credit stack lists the card');
  return line;
}
async function proveNoPaymentIsAKnownZero() {
  const world = loadWorld();
  const quiet = await read(world, [purchase]);
  assert.deepEqual([quiet.spent.amount, quiet.spent.trust], [40, 'calculated'], 'known spending');
  assert.deepEqual([quiet.currentPurchaseRepayment.amount, quiet.currentPurchaseRepayment.trust, [...quiet.currentPurchaseRepayment.reasons]],
    [0, 'estimated', []], 'no paying-side debit with complete evidence is a known zero repaid, not a dash');
  assert.equal(quiet.currentPurchaseRepayment.trust, quiet.paidBack.trust, 'the zero is never surer than the paying-side total it rests on');

  const unavailable = line => assert.deepEqual([line.currentPurchaseRepayment.amount, line.currentPurchaseRepayment.trust],
    [null, 'unavailable']);
  // Controls: each could hide a repayment, so the figure stays withheld.
  unavailable(await read(world, [purchase, ['card', -20, '2026-10-04', 'credit', receipt]]));      // card-side receipt, no paying debit
  unavailable(await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', { ...named, is_pending: true, status: 'pending' }]])); // in flight
  unavailable(await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', { ...unnamed }]])); // payment with no card named
  unavailable(await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', { ...named, notes: 'card payment: Nonexistent Card' }]]));

  // Payment-like debits the walk cannot attribute to a card are not "no payment": each stays withheld (the old dash).
  unavailable(await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', { ...unnamed, is_pending: true, status: 'pending' }]])); // pending, no card
  unavailable(await read(world, [purchase, ['weekly', 20, '2026-10-04', 'cash', { ...named, is_pending: true, status: 'pending' }]]));  // pending, other account
  unavailable(await read(world, [purchase, ['weekly', 20, '2026-10-04', 'cash', named]]));                                              // posted, other account

  // A Bills debit whose purpose Forecast's own classification leaves unresolved (no note, no card identity, no recognised kind:
  // 'unclassified') could be a repayment of any card, so it keeps the figure withheld, posted or pending. No matching is done.
  unavailable(await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', mystery]]));
  unavailable(await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', { ...mystery, is_pending: true, status: 'pending' }]]));

  // Missing or empty pending coverage: nothing is published at all (the live overlay refuses the reading before any card
  // figure exists), and the card's own pendingCoverage gate also keeps the zero branch shut.
  for (const mutate of [candidate => { candidate.payload.pendingCoverage = {}; }, candidate => { delete candidate.payload.pendingCoverage; }]) {
    await assert.rejects(() => read(world, [purchase], { mutate }), /pending-freshness-unproven|live-plan-failed/);
  }

  // An independently classified purchase is not a possible repayment, pending or posted, on any household account: it never
  // vetoes a quiet card's zero (the veto is only for rows the ledger already recognises as payment-like).
  for (const account of ['weekly', 'bills']) {
    const pendingPurchase = await read(world, [purchase, [account, 12, '2026-10-04', 'purchase', { ...grocer, is_pending: true, status: 'pending' }]]);
    assert.deepEqual([pendingPurchase.currentPurchaseRepayment.amount, pendingPurchase.currentPurchaseRepayment.trust], [0, 'estimated'],
      'a pending unrelated purchase on ' + account + ' does not veto the zero');
  }
  const postedPurchase = await read(world, [purchase, ['weekly', 12, '2026-10-04', 'purchase', grocer]]);
  assert.equal(postedPurchase.currentPurchaseRepayment.amount, 0, 'a posted unrelated purchase does not veto the zero');

  // A minimum credited by a payment sent BEFORE this period started: no debit exists inside the period, and that earlier
  // payment cannot repay a purchase made after it, so zero repaid of this period's spending is right (the minimum is covered).
  const earlier = await read(world, [purchase, ['bills', 25, '2026-10-01', 'cash', named], ['card', -25, '2026-10-01', 'credit', receipt]],
    { minimumDate: '2026-10-05' });
  assert.equal(earlier.minimumCovered.value, true, 'the earlier payment credits this period\'s minimum');
  assert.deepEqual([earlier.currentPurchaseRepayment.amount, earlier.currentPurchaseRepayment.trust], [0, 'estimated']);

  // Incomplete read window: the period's payments cannot be ruled out.
  unavailable(await read(world, [purchase], { windowStart: '2026-10-05' }));

  // A proved payment is unchanged: the allocation, not the new rule, supplies the figure.
  const paid = await read(world, [purchase, ['bills', 20, '2026-10-04', 'cash', named], ['card', -20, '2026-10-04', 'credit', receipt]]);
  assert.deepEqual([paid.currentPurchaseRepayment.amount, paid.currentPurchaseRepayment.trust], [20, 'calculated']);
}
module.exports = { proveNoPaymentIsAKnownZero };
if (require.main === module) {
  proveNoPaymentIsAKnownZero().then(() => console.log('PASS no payment is a known zero repaid'))
    .catch(error => { console.error(error); process.exit(1); });
}
