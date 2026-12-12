'use strict';
// #2473. A rejected purchase on one named card can neither pay another
// card nor invalidate its independently paired purchases and payments.
const assert = require('node:assert/strict');
const { serve, loadWorld } = require('./partial-credit-head-subtotal');
const { loadStackPage } = require('../lib/budget-page-harness');
const day = '2026-10-03';
const purchase = ['card', 22, day, 'purchase'];
const payment = [
  ['bills', 8, '2026-10-04', 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C',
    category_name: 'Transfer', notes: 'card payment: Travel Visa' }],
  ['card', -8, '2026-10-04', 'credit', { original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }],
];
const foreign = (account = 'card2', extra = {}) => [account, 38, day, 'purchase', { currency: 'usd', ...extra }];
const run = (extra, mutate, rows = [purchase, ...payment]) => serve([...rows, ...extra], { twoCards: true, mutate });
const pick = (lines, id = 'travelvisa') => lines.find(line => line.id === id);
const progress = line => [line.spent.amount, line.currentPurchaseRepayment.amount, line.currentPurchaseRemainder.amount];
const readPacket = p => p.page.context().data.liveOverlay.currentPeriodActuals;
// Exercise the same worker and mock HTTP provider as the existing two-card
// refresh case, including a warm refusal and subsequent recovery.
async function checkRefresh() {
  const world = loadWorld();
  const helpers = require('../test-server-observation-memory');
  const id = require.resolve('../../scripts/server-live-refresh');
  const before = require.cache[id], clock = Date.now;
  const preload = require.resolve('./sorted-pending-card-refresh').replace(/\\/g, '/');
  delete require.cache[id];
  const refresh = require(id);
  const mock = await helpers.provider({ accountId: 424242 });
  const fixture = (spent, rejected) => {
    const date = '2026-09-20';
    const rows = [[...purchase], ...payment.map(row => [...row]), rejected ? foreign() : ['card2', 38, date, 'purchase']];
    for (const row of rows) row[2] = date;
    return world(rows, { asOf: date, identity: { rules: [], billPaymentPayees: [] }, twoCards: true, edit(x) {
      x.data.plan.obligations.length = 0;
      x.data.debts[1].balance = 30;
      const p = x.payload;
      p.transactions[0].amount = spent;
      p.accounts[3].balance = 400 + spent - 8;
      p.accounts[4].balance = 190;
      p.tags = []; p.categories = []; p.pendingCoverage.truncated = false;
      for (const a of p.accounts) a.last_fetch = date + 'T17:00:00Z';
    } });
  };
  try {
    let minute = 20;
    for (const [spent, rejected] of [[22, true], [23, false], [36, true], [37, false]]) {
      const input = fixture(spent, rejected), now = input.asOf + 'T18:' + minute++ + ':00Z';
      Date.now = () => Date.parse(now);
      mock.payload(input.payload);
      const env = { ...helpers.environment(mock.base), ATLAS_LIVE_OVERLAY_NOW: now,
        ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...input.accountMap, scope: 'live' }),
        NODE_OPTIONS: '--require "' + preload + '"' };
      const data = await refresh.serve(input.data, env, { forceRefresh: true });
      assert.equal(data.liveOverlay.fetchedAt, now);
      assert.equal(data.liveOverlay.retainedRefresh, undefined);
      const packet = data.liveOverlay.currentPeriodActuals;
      assert.equal(packet.transactionCoverage, rejected ? 'incomplete' : 'complete');
      const page = await loadStackPage({ data, periods: { monthly: [] } });
      assert.equal(page.status(), 'rendered');
      const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
      const s = view.stackSummary;
      assert.deepEqual(progress(pick(s.credit.lines)), [spent, 8, spent - 8]);
      assert.equal(s.billsAccount.now.amount, 492, 'the rejected purchase did not affect the Bills account');
      if (rejected) {
        assert.equal(view.fromTodayFunding.availableNow, null);
        assert.equal(s.surplus.amount, null);
        assert.equal(s.cashAssessment.status, 'unknown');
        assert.equal(pick(s.credit.lines, 'mbna').spent.amount, null);
        assert.equal(s.credit.totals.currentSubtotal.spent.amount, spent);
      } else {
        assert.equal(view.fromTodayFunding.availableNow, 350);
        assert.equal(pick(s.credit.lines, 'mbna').spent.amount, 38);
      }
    }
  } finally {
    Date.now = clock;
    if (before) require.cache[id] = before;
    else delete require.cache[id];
    await mock.close();
  }
}
async function proveIndependentCardPurchase() {
  const separate = await run([]);
  assert.deepEqual(progress(pick(separate.lines)), [22, 8, 14]);
  const held = await run([foreign()]);
  const packet = readPacket(held);
  const coverage = held.page.context().recommendation.cardPurchaseCoverage;
  assert.equal(packet.transactionCoverage, 'incomplete');
  assert.equal(packet.transactionCoverageCauses.join(), 'card-row-unconfirmed');
  assert.equal(packet.coverageOutsideBills, true);
  assert.equal(packet.syncEvidence.filter(row => row.otherCardPurchasesOnly).map(row => row.id).join(), 'travelvisa');
  assert.equal(Object.keys(packet.cardCoverageUnconfirmed[0]).sort().join(), 'date,reason,ref', 'no new rejected-row identity');
  assert.equal(coverage.status, 'unavailable');
  assert.equal(held.view.fromTodayFunding.availableNow, null);
  assert.deepEqual(progress(pick(held.lines)), [22, 8, 14], 'the separate purchase and its paired repayment remain proved');
  assert.equal(pick(held.lines, 'mbna').spent.amount, null);
  assert.equal(held.totals.currentSpent.amount, null);
  assert.equal(held.totals.currentRepaid.amount, null);
  assert.equal(held.totals.currentSubtotal.ids.join(), 'travelvisa');
  assert.equal(held.totals.currentSubtotal.spent.amount, 22);
  assert.equal(held.totals.currentSubtotal.repaid.amount, 8);
  assert.match(held.html, /Subtotal for/);
  assert.equal(pick(held.lines).activity.charges.length, 1);
  assert.equal(pick(held.lines).activity.payments.length, 1);
  const sheet = held.page.sandbox.StackSheet.html(held.page.context(), 'card:travelvisa').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.match(sheet, /Spent this pay period \$22 Paid this pay period \$8/);
  assert.match(sheet, /Paid back \$8 Still to pay back \$14/);
  const replay = async edit => {
    const data = structuredClone(held.page.context().data);
    edit(data.liveOverlay.currentPeriodActuals);
    const page = await loadStackPage({ data, periods: { monthly: [] } });
    assert.equal(page.status(), 'rendered');
    return page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
  };
  const original = await replay(p => { for (const sync of p.syncEvidence) delete sync.otherCardPurchasesOnly; });
  assert.equal(pick(original.stackSummary.credit.lines).spent.amount, null, 'a legacy packet supplies no proof');
  for (const key of ['bills', 'income', 'billsAccount', 'savings', 'surplus', 'cashAssessment', 'creditBreakdown'])
    assert.equal(JSON.stringify(held.view.stackSummary[key]), JSON.stringify(original.stackSummary[key]), key);
  for (const key of ['minimum', 'minimumPaid', 'minimumCovered', 'balance', 'deduction', 'target', 'stillToPayBack'])
    assert.equal(JSON.stringify(pick(held.lines)[key]), JSON.stringify(pick(original.stackSummary.credit.lines)[key]), key);
  for (const edit of [
    p => { p.transactionWindow.complete = false; },
    p => { p.transactionWindow.hasMore = true; },
    p => { p.transactionCoverageCauses.push('row-unmapped'); },
    p => { p.pendingCoverage = 'unknown'; },
    p => { p.cardCoverageUnconfirmed[0].date = null; },
    p => { p.cardCoverageUnconfirmed.push({ ...p.cardCoverageUnconfirmed[0] }); },
    p => { p.currencyUnconfirmed.push({}); },
    p => { p.syncEvidence.push({ ...p.syncEvidence.find(row => row.id === 'travelvisa') }); },
  ]) {
    const view = await replay(edit);
    assert.equal(pick(view.stackSummary.credit.lines).spent.amount, null, String(edit));
    assert.equal(view.fromTodayFunding.availableNow, null);
  }
  const two = await run([foreign(), foreign('card2', { id: 44433 })]);
  assert.deepEqual(progress(pick(two.lines)), [22, 8, 14]);
  const both = await run([foreign(), foreign('card')]);
  assert.equal(readPacket(both).syncEvidence.some(row => row.otherCardPurchasesOnly), false);
  assert.equal(pick(both.lines).spent.amount, null);
  assert.equal(pick(both.lines, 'mbna').spent.amount, null);
  for (const bad of [
    foreign('bills'), foreign('card2', { is_pending: true, status: 'pending' }),
    foreign('card2', { amount: -38 }), foreign('card2', { is_group: true }),
    foreign('card2', { category_name: 'Transfer', notes: 'card payment: Travel Visa' }),
  ]) {
    const unsafe = await run([bad]);
    assert.equal(pick(unsafe.lines).spent.amount, null, 'unproved scope must not release the peer');
  }
  const unpaired = await run([foreign()], undefined, [purchase, payment[0]]);
  assert.equal(pick(unpaired.lines).currentPurchaseRepayment.amount, null, 'no zero or repayment from an unpaired debit');
  const duplicate = await run([foreign('card2', { id: 8830 }), foreign('card2', { id: 8830 })]);
  assert.equal(readPacket(duplicate).syncEvidence.some(row => row.otherCardPurchasesOnly), false, 'duplicate identities');
  const truncated = await run([foreign()], x => { x.payload.transactionWindow.truncated = true; });
  assert.equal(pick(truncated.lines).spent.amount, null);
  assert.equal(readPacket(truncated).syncEvidence.some(row => row.otherCardPurchasesOnly), false, 'truncated source');
  await checkRefresh();
}
module.exports = { proveIndependentCardPurchase };
if (require.main === module) proveIndependentCardPurchase().then(() => console.log('PASS independent card purchase'),
  e => { console.error(e); process.exitCode = 1; });
