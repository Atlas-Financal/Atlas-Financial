'use strict';
// A tagged purchase and its refund net on the savings pot. They do not
// lower the Bills close. The old close item term (100, then 70 after a
// refund) existed only when a category link made the rows untagged item
// members. A tag is paid from the pot, so the close stays at the control.
//
// Invented household (test/acceptance/harness.js), served through the
// production path (scripts/live-plan.js fromObservation). Every expected
// figure is derived by hand in the comments, never computed by the code.
const assert = require('node:assert/strict');
const path = require('node:path');
const ROOT = process.env.ATLAS_TEST_APP_ROOT || path.resolve(__dirname, '..');
const F = require(path.join(ROOT, 'public/forecast'));
const H = require('./acceptance/harness.js');
const AS_OF = '2026-10-14';
const link = (id, tagId, date) => ({ tagId, goalRef: { kind: 'commitment', id }, occurrenceDate: date,
  effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' });

// Payday snapshot opening 2,000 on Oct 9 (payroll 1,400 represented), plan
// Groceries 300 + Eating out 100. Trip (500, Nov 20) is linked by its tag;
// gift (700, Dec 10) by its own tag.
function world(txs) {
  const w = H.baseWorld();
  w.savingsPool = {};
  w.tags = [{ id: 201, name: 'invented-trip-tag' }, { id: 202, name: 'invented-gift-tag' }];
  w.commitments = [
    { id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 500, confidence: 'confirmed', sinkingFund: true },
    { id: 'gift', label: 'Invented gift', date: '2026-12-10', amount: 700, confidence: 'confirmed', sinkingFund: true }];
  w.links = [link('trip', 201, '2026-11-20'), link('gift', 202, '2026-12-10')];
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    ...txs.map(t => H.lm({ payee: 'Invented airline', tagIds: [201], ...t }))];
  w.planPatch = plan => { plan.opening.paydaySnapshot = { periodStart: '2026-10-09', asOf: '2026-10-09', opening: 2000 };
    plan.opening.representedEvents = [{ id: 'payroll', date: '2026-10-09' }]; };
  return w;
}
function read(txs) {
  const { data } = H.dataOf(world(txs)), o = data.liveOverlay;
  const advice = F.recommend(data.plan, AS_OF, { debts: data.debts, currentPeriodActuals: o.currentPeriodActuals,
    operatingPlan: o.operatingPlan, observedCash: o.observedCash });
  const v = advice.payPeriodViews.find(view => view.start <= AS_OF && view.end >= AS_OF);
  const pub = F.savingsFundingPublication(advice.savingsFunding, { asOf: AS_OF, advice });
  const fact = f => f && f.status === 'known' ? f.amount : f ? f.status : undefined;
  const item = id => {
    const r = pub.rows.find(row => row.key === 'commitment:' + id);
    return { saved: r.saved, needed: r.needed, still: r.stillToFund,
      paid: fact(r.commitmentCost?.confirmedLinkedPaid), unpaid: fact(r.commitmentCost?.unpaidCost) };
  };
  return { close: v.plannedPeriodClose, bad: v.balanceAfterDeductions, term: v.plannedPeriodCloseTerms?.savingsItemSpending ?? 0,
    trip: item('trip'), gift: item('gift') };
}
const charge = { date: '2026-10-10', amount: 100, category: 'Trip', tagIds: [201] };
const refund = amount => ({ date: '2026-10-12', amount: -amount, category: 'Trip', tagIds: [201] });

// Control, by hand: close = snapshot opening 2,000 + payroll 1,400 - 0
// bills - 400 reserve = 3,000; BAD = 1,400 - 0 - 400 = 1,000.
const none = read([]);
assert.deepEqual([none.close, none.bad, none.term], [3000, 1000, 0]);
assert.deepEqual(none.trip, { saved: 500, needed: 500, still: 0, paid: 0, unpaid: 500 });
assert.deepEqual(none.gift, { saved: 500, needed: 700, still: 200, paid: 0, unpaid: 700 });
const closeStays = r => assert.deepEqual([r.close, r.bad, r.term], [3000, 1000, 0], 'the close stays at the control');
{
  // Stock 1,000. Trip need 500 - paid 100 = 400, and it is first, so saved 400.
  // Gift then takes the remaining 600 of its 700.
  const r = read([charge]);
  closeStays(r);
  assert.deepEqual(r.trip, { saved: 400, needed: 400, still: 0, paid: 100, unpaid: 400 });
  assert.deepEqual(r.gift, { saved: 600, needed: 700, still: 100, paid: 0, unpaid: 700 });
}
{
  // 100 charge and a 30 refund: the pot nets to paid 70. Need 430, saved 430.
  // Gift receives the remaining 570.
  const r = read([charge, refund(30)]);
  closeStays(r);
  assert.deepEqual(r.trip, { saved: 430, needed: 430, still: 0, paid: 70, unpaid: 430 });
  assert.deepEqual(r.gift, { saved: 570, needed: 700, still: 130, paid: 0, unpaid: 700 });
}
{
  // Full reversal (100 then -100): paid 0, back to the control pot.
  const r = read([charge, refund(100)]);
  closeStays(r);
  assert.deepEqual(r.trip, none.trip);
  assert.deepEqual(r.gift, none.gift);
}
{
  // Refund larger than the charge (100 then -130): the pot does not publish
  // a negative paid. The trip need is withheld, and so is the later share.
  const r = read([charge, refund(130)]);
  closeStays(r);
  assert.deepEqual(r.trip, { saved: null, needed: null, still: null, paid: 'unavailable', unpaid: 'unavailable' });
  assert.deepEqual([r.gift.needed, r.gift.saved, r.gift.paid], [700, null, 0]);
}
{
  // A gift refund with no gift charge withholds the gift. It does not reduce
  // the trip's own paid 70. The walk does not allocate past the unknown gift.
  const r = read([charge, refund(30), { date: '2026-10-12', amount: -50, category: 'Gifts', tagIds: [202], payee: 'Invented gift shop' }]);
  closeStays(r);
  assert.deepEqual(r.trip, { saved: null, needed: 430, still: null, paid: 70, unpaid: 430 });
  assert.deepEqual(r.gift, { saved: null, needed: null, still: null, paid: 'unavailable', unpaid: 'unavailable' });
}
{
  // Pending evidence withholds the trip. The close is not deducted either.
  const r = read([charge, { ...refund(30), pending: true }]);
  closeStays(r);
  assert.equal(r.trip.paid, 'unavailable', 'a pending refund withholds the item');
  assert.equal(r.trip.needed, null);
  const p = read([{ ...charge, pending: true }]);
  closeStays(p);
  assert.equal(p.trip.paid, 'unavailable', 'a pending charge withholds the item and is not a close term');
  assert.equal(p.trip.needed, null);
}
{
  // A refund on the Savings account nets into the pot. The close was never
  // reduced by the tagged charge, so the refund does not raise it.
  const r = read([charge, { ...refund(30), account: 'savings' }]);
  closeStays(r);
  assert.deepEqual(r.trip, { saved: 430, needed: 430, still: 0, paid: 70, unpaid: 430 });
  assert.deepEqual(r.gift, { saved: 570, needed: 700, still: 130, paid: 0, unpaid: 700 });
}
console.log('Tagged refund: the pot nets the refund and the close stays at the control.');
