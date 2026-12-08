'use strict';
const assert = require('node:assert/strict');
const F = require('../public/forecast'), fixture = require('./fixtures/savings-daily-consumer-data');
const ctx = {};
function dailySavingsFor(src, periodId = null) {
  const asOf = src.asOf || src.advice?.defaultView?.asOf;
  const packet = F.savingsFundingPublication(src.advice?.savingsFunding, { asOf, advice: src.advice, periodId });
  if (packet) return packet;
  return { source: 'Budget.savingsDailyFundingUnavailable', asOf, currency: 'CAD', status: 'unavailable',
    reason: 'The shared Forecast savings publication is unavailable.', rows: [], backing: { status: 'unavailable', items: [] },
    period: { status: 'unavailable', proposal: null, actualSaved: null } };
}
for (const mode of ['ready', 'partial', 'full', 'multiple', 'returned', 'pending', 'unmatched', 'missing-stock', 'missing-cash', 'fully-backed', 'before-policy', 'saved-income', 'ranged-need']) {
  const data = fixture(mode), before = JSON.stringify(data);
  const advice = F.recommend(data.plan, data.meta.asOf, { weeklyVariable: 40, ...data.liveOverlay });
  ctx.src = { plan: data.plan, debts: [], asOf: data.meta.asOf, advice, liveOverlay: data.liveOverlay, weekly: 40, weeklyOverride: 40 };
  const packet = dailySavingsFor(ctx.src);
  const expected = { ready: 80, partial: 50, full: 0, multiple: 30, returned: 0, 'fully-backed': 0, 'saved-income': 80 }[mode];
  assert.equal(packet.period.proposal, expected ?? null);
  assert.deepEqual(dailySavingsFor(ctx.src), packet, 'replace-only refresh');
  ctx.period = advice.payPeriodViews.find(p => p.timelineRole === 'current'); ctx.packet = packet;
  if (mode === 'partial') { assert.equal(packet.stock.amount, 149); assert.equal(packet.rows[0].saved, 125); assert.equal(packet.period.transferred, 30); }
  if (mode === 'saved-income') { assert.equal(packet.period.nativePeriodSurplus, 160); assert.equal(packet.period.entitlement, 80); assert.equal(ctx.period.afterHouseholdBudget, 160); }
  if (mode === 'missing-cash') assert.equal(packet.stock.amount, 119, 'cash uncertainty cannot erase observed stock');
  if (mode === 'before-policy') assert.equal(advice.savingsInventory.reportedStock.amount,119,'policy uncertainty cannot erase observed stock');
  if (mode === 'fully-backed') {
    assert.equal(packet.period.unassigned, 80);
  }
  if (mode === 'ranged-need') {
    assert.equal(packet.status, 'unavailable');
    const home = packet.rows.find(row => row.key === 'yearly-bill:home-cost');
    assert.equal(home.needed, 24, 'independent exact home requirement');
    assert.equal(home.trust, 'calculated');
    assert.equal(home.neededTrust, 'calculated', 'unavailable backing retains independent exact requirement trust');
  }
  assert.equal(JSON.stringify(data), before, 'canonical fixture not mutated');
}

// An independent debt posting cannot disguise the paying side of the bridge.
{
  const interest = require('./ledger-simulator/savings-transaction-hold-status').proveIndependentHelocInterest();
  const data = fixture('ready'), packet = data.liveOverlay.currentPeriodActuals;
  const advise = () => F.recommend(data.plan, data.meta.asOf, { weeklyVariable: 40, ...data.liveOverlay }).savingsFunding;
  data.plan.startingCash.breakdown[0].value -= 5;
  data.liveOverlay.observedCash.accounts[0].value -= 5;
  packet.transactions.push({ id: 'invented-paying-leg', date: '2026-10-04', amount: 5, currency: 'cad',
    pending: false, savingsPostingEvidence: 'posted', accountRole: 'household-cash', atlasAccountId: 'chequing-a',
    kindHint: 'payment', cardPaymentDestination: 'heloc' });
  const withPayingLeg = advise();
  packet.transactions.push(interest);
  assert.deepEqual(advise(), withPayingLeg, 'keep the paying-side result with issuer interest present');
  packet.transactions.splice(-2, 1);
  assert.match(advise().reason, /posted operating legs do not reconcile/);
  for (const amend of [
    { savingsItemMarkersAbsent: undefined }, { atlasAccountId: 'chequing-a', account: 'chequing-a' },
    { account: 'savings' }, { pending: true }, { internalTransferIdentity: true },
    { representedBill: true }, { accountRole: 'mortgage' },
  ]) {
    packet.transactions[packet.transactions.length - 1] = { ...interest, ...amend };
    assert.equal(advise().transactionDiagnostic?.split(':')[0], 'row-role-unavailable');
  }
}

delete ctx.src.advice.savingsFunding;
ctx.packet = dailySavingsFor(ctx.src);
assert.equal(ctx.packet.stock, undefined, 'failed daily publication does not invent stock');
const readyData = fixture('ready');
ctx.src = { plan: readyData.plan, debts: [], asOf: readyData.meta.asOf,
  advice: F.recommend(readyData.plan, readyData.meta.asOf, { weeklyVariable: 40, ...readyData.liveOverlay }),
  liveOverlay: readyData.liveOverlay, weekly: 40, weeklyOverride: 40 };
const valid = dailySavingsFor(ctx.src);
ctx.period = ctx.src.advice.payPeriodViews.find(p => p.timelineRole === 'current');
for (const mutate of [p => { p.source = 'other'; }, p => { p.asOf = '2026-10-06'; }, p => { p.currency = 'USD'; }, p => { p.period.basis = 'after-proposals'; }, p => { p.period.start = '2026-10-16'; }, p => { p.moneyMovementPermission = 'granted'; }, p => { p.period.allocations = null; }, p => { p.period.allocations[0].amount = null; }, p => { p.period.cycleAllocations[0].amount = '80'; }]) {
  const invalid = JSON.parse(JSON.stringify(valid)); mutate(invalid);
  ctx.src.advice.savingsFunding = invalid;
  ctx.packet = dailySavingsFor(ctx.src);
  assert.equal(ctx.packet.status, 'unavailable', 'invalid scope or authority never borrows legacy amounts');
  assert.equal(ctx.packet.stock, undefined, 'rejected daily packet does not invent stock');
}
const nativeUnavailable = JSON.parse(JSON.stringify(valid));
nativeUnavailable.status = nativeUnavailable.period.status = 'unavailable';
nativeUnavailable.period.proposal = null;
Object.assign(nativeUnavailable.stock, { status: 'unavailable', amount: null, trust: 'unknown', evidenceTrust: 'unknown' });
ctx.src.advice.savingsFunding = nativeUnavailable;
ctx.packet = dailySavingsFor(ctx.src);
assert.equal(ctx.packet.source, 'Forecast.savingsDailyFunding', 'accepted native stock uncertainty retains its authority');
assert.equal(ctx.src.advice.savingsInventory.reportedStock.amount,119,'reported stock stands independently of backing');

// A missing selected-period child cannot substitute the current 119 stock.
ctx.src.advice=F.recommend(readyData.plan,readyData.meta.asOf,{weeklyVariable:40,...readyData.liveOverlay});
const future=ctx.src.advice.savingsFunding.periodViews.find(row=>row.role==='next');
assert.ok(future?.packet);delete future.packet;ctx.futureId=future.id;
const missingFuture=dailySavingsFor(ctx.src,ctx.futureId);
assert.equal(missingFuture.status,'unavailable');assert.equal(missingFuture.stock,undefined);
assert.equal(missingFuture.period.proposal,null,'no current offer is borrowed into a missing future publication');

// The cost facts Forecast publishes on a goal row, over synthetic inputs. The previous page's cost breakdown, which printed them,
// was removed with that page (C1 S7). A fact that is not known is withheld (null), never coerced.
const evidence = (cents, reversals = []) => ({ commitments: cents == null ? [] : [{ goalId: 'commitment:near',
  links: [{ effectiveDate: '2026-10-03', assignedCents: cents, reversals }] }] });
function costOf(settlementEvidence, mutate = () => {}) {
  const fx = require('./fixtures/savings-daily-allocation-contract');
  const x = require('./fixtures/chronological-savings-data').policy(fx.advance(fx.fixture(), '2026-10-07'));
  x.plan.commitments = x.plan.commitments.filter(row => row.id === 'near');
  mutate(x.plan.commitments[0]);
  const advice = F.recommend(x.plan, x.asOf, { ...x.opts, weeklyVariable: 0, debts: [], settlementEvidence });
  const packet = dailySavingsFor({ plan: x.plan, debts: [], asOf: x.asOf, advice });
  return packet.rows.find(row => row.commitmentCost).commitmentCost;
}
const known = fact => (fact.status === 'known' && fact.range === null ? fact.amount : undefined);
for (const [ev, original, paid, unpaid] of [
  [evidence(2500), 60, 25, 35],
  [evidence(6000), 60, 60, 0],
  [evidence(null), 60, 0, 60],
  [undefined, 60, null, null],
  [evidence(7000), 60, null, null],
  [evidence(2500, [{}]), 60, null, null],
]) {
  const cost = costOf(ev);
  assert.equal(known(cost.originalCost), original);
  assert.equal(cost.asOf, '2026-10-07');
  for (const [name, fact, expected] of [['paid', cost.confirmedLinkedPaid, paid], ['unpaid', cost.unpaidCost, unpaid]]) {
    if (expected === null) assert.deepEqual([fact.status === 'known', fact.amount], [false, null], name + ' is withheld, never coerced');
    else assert.equal(known(fact), expected, name);
  }
}
for (const ev of [evidence(null), evidence(2500)]) {
  const cost = costOf(ev, row => { delete row.amount; row.amountMin = 50.01; row.amountMax = 70.03; });
  assert.deepEqual(cost.originalCost, { status: 'known', amount: null, range: { min: 50.01, max: 70.03 } });
  if (ev.commitments.length) {
    assert.deepEqual([cost.confirmedLinkedPaid.status === 'known', cost.unpaidCost.status === 'known'], [false, false]);
  } else {
    assert.equal(known(cost.confirmedLinkedPaid), 0);
    assert.deepEqual(cost.unpaidCost, { status: 'known', amount: null, range: { min: 50.01, max: 70.03 } });
  }
}
console.log('PASS Savings cost facts: native partial/full/empty/unconfigured/uncertain/range publications');
