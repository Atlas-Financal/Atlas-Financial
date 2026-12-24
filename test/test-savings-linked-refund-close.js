'use strict';
const { grouped, nativeRefundGroup } = require('./ledger-simulator/savings-refund-posting');

// Savings audit PR 2, under #1834's explicit purchase-to-refund rule.
//
// A category-only linked item charge leaves the Bills close once. A native
// refund group requires the original item's tag; a tagged pot purchase and
// its refund stay out of the Bills close while item Paid nets the refund.
//
// Invented household (test/acceptance/harness.js), served through the
// production path (scripts/live-plan.js fromObservation). Every expected
// figure is derived by hand in the comments, never computed by the code.
const assert = require('node:assert/strict');
const path = require('node:path');
const ROOT = process.env.ATLAS_TEST_APP_ROOT || path.resolve(__dirname, '..');
const F = require(path.join(ROOT, 'public/forecast'));
const H = require('./acceptance/harness.js');
const { withInventedCards } = require('./lib/invented-card-evidence');
const AS_OF = '2026-10-14';
const link = (id, categoryId, date) => ({ categoryId, goalRef: { kind: 'commitment', id }, occurrenceDate: date,
  effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' });

// Payday snapshot opening 2,000 on Oct 9 (payroll 1,400 represented), plan
// Groceries 300 + Eating out 100. Trip (500, Nov 20) is linked to category
// Trip; gift (700, Dec 10) to category Gifts.
function world(txs) {
  const w = H.baseWorld();
  w.savingsPool = {};
  w.commitments = [
    { id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 500, confidence: 'confirmed', sinkingFund: true },
    { id: 'gift', label: 'Invented gift', date: '2026-12-10', amount: 700, confidence: 'confirmed', sinkingFund: true }];
  const { categoryId, ...tagLink } = link('trip', 106, '2026-11-20');
  const group = txs.length >= 2 && txs[0].category === 'Trip' && txs[1].category === 'Trip'
    && !txs[1].pending && txs[0].account === txs[1].account;
  w.tags = [{ id: 7711, name: 'Invented trip tag' }];
  w.links = [link('trip', 106, '2026-11-20'), link('gift', 107, '2026-12-10')];
  if (group) w.links.push({ ...tagLink, tagId: 7711 });
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    ...txs.map(t => H.lm({ payee: 'Invented airline', ...t,
      ...(group && t.category === 'Trip' ? { tagIds: [7711] } : {}) }))];
  if (group) {
    w.transactions.push(nativeRefundGroup(w.transactions.slice(1, 3)));
  }
  w.planPatch = plan => { plan.opening.paydaySnapshot = { periodStart: '2026-10-09', asOf: '2026-10-09', opening: 2000 };
    plan.opening.representedEvents = [{ id: 'payroll', date: '2026-10-09' }]; };
  return w;
}
function read(txs) {
  // RP-SAVINGS: card-evidence setup (owner ruling 2026-12-18, test/lib/invented-card-evidence.js): the Credit deduction is exact-or-dash;
  // invented zero-balance roster cards make it a known 0 so every hand figure below keeps its value.
  const w = world(txs);
  w.debts = withInventedCards(w.asOf, w.debts || []);
  const { data } = H.dataOf(w), o = data.liveOverlay;
  const advice = F.recommend(data.plan, AS_OF, { debts: data.debts, currentPeriodActuals: o.currentPeriodActuals,
    operatingPlan: o.operatingPlan, observedCash: o.observedCash });
  const v = advice.payPeriodViews.find(view => view.start <= AS_OF && view.end >= AS_OF);
  const ledger = F.savingsItemLedger(data.plan, AS_OF, { currentPeriodActuals: o.currentPeriodActuals });
  const paid = ledger.items.find(item => item.occurrenceKey === 'trip@2026-11-20')?.paid.cents;
  const other = (v.householdBudget || []).find(row => row.id === 'other-spending')?.spent ?? null;
  return { close: v.plannedPeriodClose, bad: v.balanceAfterDeductions, term: v.plannedPeriodCloseTerms?.savingsItemSpending ?? 0, paid, other };
}
const charge = { date: '2026-10-10', amount: 100, category: 'Trip' };
const refund = amount => ({ date: '2026-10-12', amount: -amount, category: 'Trip' });

// Control, by hand: close = snapshot opening 2,000 + payroll 1,400 - 0
// bills - 400 reserve = 3,000; BAD = 1,400 - 0 - 400 = 1,000.
const none = read([]);
assert.deepEqual([none.close, none.bad, none.term], [3000, 1000, 0]);
{
  // RP-SAVINGS re-point (3.5: a category-only link is not a plain goal tag and carries no from-pay tag; 3.3: an item not sorted to a Budget row sits in Other spending; 3.7: ONE Budget pot, deduction max(budgeted 400, spent)).
  // Hand: the 100 Bills-account charge is Other spending 100, inside the 400 pot: deduction max(400, 100) = 400, so BAD 1,400 - 0 - 400 = 1,000
  // and close 2,000 + 1,400 - 400 = 3,000; no separate item term. (Was: term 100, BAD 900, close 2,900.)
  const r = read([charge]);
  assert.deepEqual([r.term, r.bad, r.other], [0, 1000, 100]);
  assert.equal(r.close, 3000, 'close: the charge is inside the one Budget pot');
}
{
  // The linked refund nets only the tagged item, not the Bills close.
  const r = read([charge, refund(30)]);
  assert.deepEqual([r.paid, r.term, r.bad, r.close], [7000, 0, 1000, 3000]);
}
{
  // Full reversal (100 then -100): net 0, close equals the control.
  const r = read([charge, refund(100)]);
  assert.deepEqual([r.term, r.close, r.bad], [0, 3000, 1000]);
}
{
  // Refund larger than the charge this cycle (100 then -130): floored at
  // zero, never a credit beyond the item's own charges this cycle.
  const r = read([charge, refund(130)]);
  assert.deepEqual([r.term, r.close], [0, 3000]);
}
{
  // Per item, not pooled: trip 100 - 30 = 70; a 50 gift refund with no gift
  // charge this cycle floors at 0 and does not offset the trip. Term 70.
  const r = read([charge, refund(30), { date: '2026-10-12', amount: -50, category: 'Gifts', payee: 'Invented gift shop' }]);
  assert.deepEqual([r.paid, r.term], [7000, 0], 'a refund only nets its own item');
}
{
  // A pending refund has not settled: no credit until it posts (term 100,
  // close 2,900), while a pending charge is still deducted.
  // RP-SAVINGS re-point (3.5: a category-only link is not a plain goal tag and carries no from-pay tag; 3.3: an item not sorted to a Budget row sits in Other spending; 3.7: ONE Budget pot, deduction max(budgeted 400, spent)): the pending refund is not credited, so Other spending stays 100; the close is 3,000 (inside the pot).
  const r = read([charge, { ...refund(30), pending: true }]);
  assert.deepEqual([r.term, r.close, r.other], [0, 3000, 100], 'a pending refund is never credited');
  const p = read([{ ...charge, pending: true }]);
  assert.deepEqual([p.term, p.other], [0, 100], 'a pending charge is still counted (Other spending 100)');
}
{
  // A refund to the Savings account is in observed Savings, never the close.
  // RP-SAVINGS re-point (3.5: a category-only link is not a plain goal tag and carries no from-pay tag; 3.3: an item not sorted to a Budget row sits in Other spending; 3.7: ONE Budget pot, deduction max(budgeted 400, spent)): the refund lands in Savings, so household Other spending stays 100.
  const r = read([charge, { ...refund(30), account: 'savings' }]);
  assert.deepEqual([r.term, r.other], [0, 100], 'a Savings-account refund does not credit the Bills close');
}
console.log('Linked refund: the close nets linked refunds per item, floored at zero.');
