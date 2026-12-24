'use strict';
/* Forecast.paydayAllocation itemization — independent proof.
 *
 * Synthetic fixtures only. Live household cents are not the specification
 * (L-006). Obligation sums are reconciled against Forecast.expandEvents;
 * essential sums against Forecast.budgetBreakdown. Represented/paid uses
 * the incumbent representedEvents + priorAsOf path, not a new settler.
 *
 * `node test/test-payday-reserve-detail.js`
 */
const F = require('../public/forecast.js');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? '  — ' + detail : ''}`);
};
const near = (a, b, eps = 0.02) => Math.abs(Number(a) - Number(b)) <= eps;
const MONTH = 365.25 / 12;
const AS_OF = '2026-09-10';
const NEXT_PAY = '2026-09-24';

function miniPeriods(spending) {
  return {
    periods: {
      ytd: { label: 'YTD', months: 1, spending: spending || [] },
    },
  };
}

function basePlan(extra) {
  return Object.assign({
    windowDays: 40,
    defaults: { targetBuffer: 0 },
    startingCash: { amount: 2000 },
    opening: { asOf: AS_OF, representedEvents: [] },
    income: [{
      id: 'pay', label: 'Pay', frequency: 'once', date: NEXT_PAY,
      amount: 2000, confidence: 'confirmed',
    }],
    obligations: [],
    bills: [],
    commitments: [],
    budget: { categories: [] },
  }, extra || {});
}

function o(extra) {
  return Object.assign({
    paydayFloor: 1000,
    targetBuffer: 0,
    debts: [],
    weeklyVariable: 180,
    periods: miniPeriods(),
  }, extra || {});
}

function periodLast(alloc) {
  return alloc.periodEnd;
}

function independentObligationSum(plan, asOf, end, opts) {
  let sum = 0;
  const events = F.expandEvents(plan, asOf, end, opts || {});
  for (const e of events) {
    if (!(e && e.amount < 0 && e.kind !== 'noncash' && e.jointCash !== false)) continue;
    if (e.kind === 'extra' || e.kind === 'injection' || e.kind === 'planned-debt') continue;
    if (e.kind !== 'obligation' && e.kind !== 'bill' && e.kind !== 'commitment') continue;
    sum += -e.amount;
  }
  return Math.round(sum * 100) / 100;
}

function dollarIdentity(alloc) {
  const future = (alloc.futureCosts || []).reduce((s, r) => s + (r.allocated || 0), 0);
  const optional = (alloc.optional || []).reduce((s, r) => s + (r.allocated || 0), 0);
  const path = alloc.protectedPath && alloc.protectedPath.allocated || 0;
  const extra = alloc.extraDebt && alloc.extraDebt.allocated || 0;
  return Math.round((
    (alloc.obligations && alloc.obligations.allocated || 0)
    + (alloc.essentials && alloc.essentials.allocated || 0)
    + path + future + extra + optional + alloc.unallocated
  ) * 100) / 100;
}

console.log('=== A. itemized obligation reconciliation ===');
{
  const plan = basePlan({
    bills: [
      { id: 'past-a', label: 'Past A', frequency: 'once', date: '2026-09-05', amount: 40, confidence: 'confirmed' },
      { id: 'past-b', label: 'Past B', frequency: 'once', date: '2026-09-06', amount: 25, confidence: 'confirmed' },
      { id: 'soon', label: 'Soon bill', frequency: 'once', date: '2026-09-18', amount: 70, confidence: 'confirmed' },
    ],
  });
  const opts = o();
  const alloc = F.paydayAllocation(plan, AS_OF, opts);
  const items = alloc.obligations.items || [];
  const itemAmount = items.reduce((s, i) => s + i.amount, 0);
  const itemAlloc = items.reduce((s, i) => s + i.allocated, 0);
  const independent = independentObligationSum(plan, AS_OF, periodLast(alloc), opts);
  ok(items.length === 3, 'three obligation items are returned', String(items.length));
  ok(near(itemAmount, alloc.obligations.wanted) && near(itemAmount, independent),
    'sum of item amounts equals obligations.wanted and the expandEvents sum',
    `${itemAmount} vs wanted ${alloc.obligations.wanted} vs events ${independent}`);
  ok(near(itemAlloc, alloc.obligations.allocated),
    'sum of item allocations equals obligations.allocated',
    `${itemAlloc} vs ${alloc.obligations.allocated}`);
  ok(near(alloc.obligations.wanted, alloc.obligations.allocated),
    'this fixture fully funds the bills reserve');
  ok(alloc.obligations.fundingAttribution === 'complete',
    'a fully funded bills bucket may attribute each item its required amount');
}

console.log('\n=== B. unverified past-due is reserved, not called unpaid ===');
{
  const plan = basePlan({
    opening: { asOf: AS_OF, priorAsOf: '2026-09-01', representedEvents: [] },
    bills: [{
      id: 'bcaa', label: 'BCAA insurance', frequency: 'once',
      date: '2026-09-05', amount: 82.96, confidence: 'confirmed',
    }],
  });
  const alloc = F.paydayAllocation(plan, AS_OF, o());
  const item = (alloc.obligations.items || []).find(i => i.id === 'bcaa');
  ok(item && near(item.amount, 82.96) && near(item.allocated, 82.96),
    'Forecast still reserves the unverified occurrence fail-closed');
  ok(item && item.settlement === 'unverified',
    'its settlement state is unverified / reserved',
    item && item.settlement);
  ok(item && item.settlement !== 'unpaid' && item.settlement !== 'due',
    'it is not labelled confirmed unpaid');
}

console.log('\n=== C. represented / paid live event is not reserved again ===');
{
  const unpaid = basePlan({
    opening: { asOf: AS_OF, priorAsOf: '2026-09-01', representedEvents: [] },
    bills: [{
      id: 'bcaa', label: 'BCAA insurance', frequency: 'once',
      date: '2026-09-05', amount: 82.96, confidence: 'confirmed',
    }],
  });
  const paid = basePlan({
    opening: {
      asOf: AS_OF,
      priorAsOf: '2026-09-01',
      representedEvents: [{ id: 'bcaa', date: '2026-09-05' }],
    },
    bills: [{
      id: 'bcaa', label: 'BCAA insurance', frequency: 'once',
      date: '2026-09-05', amount: 82.96, confidence: 'confirmed',
    }],
  });
  const before = F.paydayAllocation(unpaid, AS_OF, o());
  const after = F.paydayAllocation(paid, AS_OF, o());
  const emitted = F.expandEvents(paid, AS_OF, AS_OF, {});
  ok(!(emitted || []).some(e => e.id === 'bcaa' && e.date === '2026-09-05'),
    'incumbent expandEvents omits the represented occurrence');
  ok((before.obligations.items || []).some(i => i.id === 'bcaa'),
    'without representation the item is still reserved');
  ok(!(after.obligations.items || []).some(i => i.id === 'bcaa'),
    'with representedEvents the item is not a required cash reserve');
  ok(near(after.obligations.wanted, 0) && near(after.obligations.allocated, 0),
    'bills-required total no longer includes the represented payment');
  ok(near(before.obligations.allocated - after.obligations.allocated, 82.96),
    'the represented path does not double-count — it drops exactly that reserve',
    String(before.obligations.allocated - after.obligations.allocated));
}

console.log('\n=== D. genuine upcoming bill ===');
{
  const plan = basePlan({
    obligations: [{
      id: 'travel', label: 'Travel Visa minimum', debtId: 'tv',
      frequency: 'once', date: '2026-09-20', amount: 17, confidence: 'estimated',
    }],
  });
  const alloc = F.paydayAllocation(plan, AS_OF, o());
  const item = (alloc.obligations.items || []).find(i => i.id === 'travel');
  ok(item && item.settlement === 'upcoming' && item.date === '2026-09-20',
    'a payment after as-of and before next payday is upcoming',
    item && item.settlement + ' ' + item.date);
  ok(item && near(item.amount, 17),
    'with its modeled amount', item && String(item.amount));
}

console.log('\n=== E. essential breakdown reconciles; dated bills are not duplicated ===');
{
  const plan = basePlan({
    bills: [{
      id: 'ins-bill', label: 'Dated insurance', frequency: 'once',
      date: '2026-09-18', amount: 80, confidence: 'confirmed',
      budgetCategory: 'insurance',
    }],
    budget: {
      categories: [
        { id: 'groceries', label: 'Groceries', class: 'essential', plannedMonthly: 700, from: ['Groceries'] },
        { id: 'fuel', label: 'Fuel & transport', class: 'essential', plannedMonthly: 400, from: ['Fuel'] },
        { id: 'insurance', label: 'Insurance', class: 'essential', plannedMonthly: 0, from: ['Insurance'] },
      ],
    },
  });
  // Amendment 3.3, decision 4: unidentified evidence gives no spending permission, transfer or sweep amount. A target of
  // $0 is a known $0; a target that was never set is unknown, so the essential total and every amount built on it are withheld.
  {
    const neverSet = JSON.parse(JSON.stringify(plan));
    neverSet.budget.categories[2].plannedMonthly = null;
    const held = F.paydayAllocation(neverSet, AS_OF, o({ periods: miniPeriods() }));
    ok(held.essentials.wanted === null && held.available === null && held.weeklyCap === null,
      'a never-set essential target withholds the essential total and the available amount, never a $0');
    ok((held.essentials.items || []).some(i => i.id === 'groceries' && i.required > 0),
      'and the categories with a known target keep their own requirement');
  }
  const periods = miniPeriods([
    { label: 'Groceries', total: 0 },
    { label: 'Fuel', total: 0 },
    { label: 'Insurance', total: 0 },
  ]);
  const opts = o({ periods });
  const alloc = F.paydayAllocation(plan, AS_OF, opts);
  const bd = F.budgetBreakdown(plan, periods, opts);
  const independentWanted = bd.essentialMonthly * alloc.periodDays / MONTH;
  const requiredSum = (alloc.essentials.items || []).reduce((s, i) => s + i.required, 0);
  ok(near(bd.essentialMonthly, 700 + 400 + 0), 'the monthly essential total is 700 + 400 + 0 = 1,100 by hand');
  ok(near(alloc.essentials.wanted, independentWanted),
    'essentials.wanted matches budgetBreakdown essentialMonthly scaled to the period',
    `${alloc.essentials.wanted} vs ${independentWanted.toFixed(2)}`);
  ok(near(requiredSum, alloc.essentials.wanted),
    'sum of essential period requirements equals essentials.wanted',
    `${requiredSum} vs ${alloc.essentials.wanted}`);
  ok((alloc.obligations.items || []).some(i => i.id === 'ins-bill'),
    'the dated insurance bill is handled under obligations');
  ok(!(alloc.essentials.items || []).some(i => i.id === 'ins-bill'),
    'that bill is not a second essential requirement line');
  ok(!(alloc.essentials.items || []).some(i => i.id === 'insurance' && i.required > 0),
    'the insurance category does not carry leftover need after the dated bill');
  ok((alloc.essentials.items || []).some(i => i.id === 'groceries' && i.required > 0),
    'groceries still appear as an essential period requirement');
}

console.log('\n=== F. partial essential funding ===');
{
  const plan = basePlan({
    startingCash: { amount: 400 },
    bills: [{
      id: 'soon', label: 'Soon bill', frequency: 'once', date: '2026-09-18',
      amount: 100, confidence: 'confirmed',
    }],
    budget: {
      categories: [
        { id: 'groceries', label: 'Groceries', class: 'essential', plannedMonthly: 1800, from: ['Groceries'] },
        { id: 'fuel', label: 'Fuel & transport', class: 'essential', plannedMonthly: 1300, from: ['Fuel'] },
      ],
    },
  });
  const opts = o({ periods: miniPeriods() });
  const alloc = F.paydayAllocation(plan, AS_OF, opts);
  const leftover = Math.round((alloc.available - alloc.obligations.allocated) * 100) / 100;
  ok(alloc.essentials.wanted > leftover && leftover > 0,
    'period essential need exceeds cash left after obligations',
    `wanted ${alloc.essentials.wanted} leftover ${leftover}`);
  ok(near(alloc.essentials.allocated, leftover),
    'essentials.allocated is the cash left after obligations',
    String(alloc.essentials.allocated));
  ok(near(alloc.essentials.shortfall, alloc.essentials.wanted - alloc.essentials.allocated),
    'shortfall = wanted − allocated',
    String(alloc.essentials.shortfall));
  ok(alloc.essentials.fundingAttribution === 'unattributed',
    'partial funding is unattributed — no invented category priority');
  ok((alloc.essentials.items || []).every(i => i.funded == null && i.unfunded == null),
    'no category is pretended to lose first');
  ok(typeof F.LUNCH_MONEY_BUDGET_CARRIED === 'string' && F.LUNCH_MONEY_BUDGET_CARRIED.length > 0,
    'Forecast exports the carried-forward reason constant', String(F.LUNCH_MONEY_BUDGET_CARRIED));
}

console.log('\n=== G. reserve is not spend permission ===');
{
  const WEEKLY = 50;
  const plan = basePlan({
    startingCash: { amount: 8000 },
    budget: {
      categories: [{
        id: 'groceries', label: 'Groceries', class: 'essential',
        plannedMonthly: 2500, from: ['Groceries'],
      }],
    },
  });
  const alloc = F.paydayAllocation(plan, AS_OF, o({ weeklyVariable: WEEKLY }));
  ok(alloc.essentials.allocated > alloc.spendPermission,
    'essential reserve exceeds the weekly-cap permission on this fixture',
    `${alloc.essentials.allocated} vs ${alloc.spendPermission}`);
  ok(near(alloc.supportedAllowance, alloc.spendPermission)
    && near(alloc.weeklyCap, WEEKLY),
    'supportedAllowance remains the weekly-cap permission');
}

console.log('\n=== H. freshness fails closed ===');
{
  const plan = basePlan({
    bills: [{
      id: 'bcaa', label: 'BCAA insurance', frequency: 'once',
      date: '2026-09-05', amount: 50, confidence: 'confirmed',
    }],
    budget: {
      categories: [{
        id: 'groceries', label: 'Groceries', class: 'essential',
        plannedMonthly: 300, from: ['Groceries'],
      }],
    },
  });
  const alloc = F.paydayAllocation(plan, AS_OF, o());
  ok(alloc.cashBasis && alloc.cashBasis.datedOpening === true
    && alloc.cashBasis.liveAdvanced === false
    && alloc.cashBasis.representedCount === 0,
    'without live overlay evidence the cash basis is the dated opening');
}

console.log('\n=== I. complete published item lists ===');
{
  const cats = [1, 2, 3, 4, 5, 6, 7].map(i => ({
    id: 'cat' + i, label: 'Essential ' + i, class: 'essential',
    plannedMonthly: 100 * i, from: ['E' + i],
  }));
  const bills = [1, 2, 3, 4, 5, 6].map(i => ({
    id: 'bill' + i, label: 'Bill ' + i, frequency: 'once',
    date: '2026-09-1' + (i % 8), amount: 10 + i, confidence: 'confirmed',
  }));
  const plan = basePlan({
    startingCash: { amount: 20000 },
    bills,
    budget: { categories: cats },
  });
  const alloc = F.paydayAllocation(plan, AS_OF, o({ periods: miniPeriods() }));
  ok(alloc.obligations.items.length === bills.length && alloc.essentials.items.length === cats.length, 'Forecast publishes every obligation and essential item');
}

console.log('\n=== J. dollar reconciliation — no dollar twice ===');
{
  const plan = basePlan({
    startingCash: { amount: 2500 },
    bills: [
      { id: 'past', label: 'Past', frequency: 'once', date: '2026-09-05', amount: 40, confidence: 'confirmed' },
      { id: 'soon', label: 'Soon', frequency: 'once', date: '2026-09-18', amount: 60, confidence: 'confirmed' },
    ],
    budget: {
      categories: [
        { id: 'groceries', label: 'Groceries', class: 'essential', plannedMonthly: 300, from: ['Groceries'] },
      ],
    },
    commitments: [
      { id: 'later', label: 'Later cost', date: '2026-11-01', amount: 400, confidence: 'confirmed' },
    ],
  });
  const alloc = F.paydayAllocation(plan, AS_OF, o({ periods: miniPeriods() }));
  const sumItems = (alloc.obligations.items || []).reduce((s, i) => s + i.allocated, 0);
  const sumRequired = (alloc.essentials.items || []).reduce((s, i) => s + i.required, 0);
  ok(near(sumItems, alloc.obligations.allocated),
    'obligation item allocations do not hide an aggregate-only remainder');
  ok(near(sumRequired, alloc.essentials.wanted),
    'essential requirements do not hide an aggregate-only remainder');
  ok(near(dollarIdentity(alloc), alloc.available),
    'available = obligations + essentials + path + future costs + extra debt + optional + unallocated',
    `${dollarIdentity(alloc)} vs ${alloc.available}`);
  ok(near(alloc.identity, alloc.available),
    'the waterfall identity still holds');
}

console.log('\n=== K. partial bill funding is unattributed — no invented priority ===');
{
  const first = {
    id: 'first', label: 'First bill', frequency: 'once',
    date: '2026-09-12', amount: 80, confidence: 'confirmed',
  };
  const second = {
    id: 'second', label: 'Second bill', frequency: 'once',
    date: '2026-09-18', amount: 70, confidence: 'confirmed',
  };
  const cash = 90;
  const run = bills => {
    const plan = basePlan({
      startingCash: { amount: cash },
      bills,
      budget: { categories: [] },
    });
    return { plan, alloc: F.paydayAllocation(plan, AS_OF, o({ weeklyVariable: 0 })) };
  };
  const forward = run([first, second]);
  const reversed = run([second, first]);
  const wanted = first.amount + second.amount;
  ok(near(forward.alloc.obligations.wanted, wanted)
    && forward.alloc.obligations.allocated > 0
    && forward.alloc.obligations.allocated + 0.02 < wanted,
    'cash covers some but not all required bills',
    `${forward.alloc.obligations.allocated} of ${forward.alloc.obligations.wanted}`);
  ok(forward.alloc.obligations.fundingAttribution === 'unattributed'
    && reversed.alloc.obligations.fundingAttribution === 'unattributed',
    'partial bill funding is unattributed — no invented payment priority');
  ok((forward.alloc.obligations.items || []).every(i => i.allocated == null)
    && (reversed.alloc.obligations.items || []).every(i => i.allocated == null),
    'no item is assigned reserved cash by array or calendar order');
  ok(near(forward.alloc.obligations.allocated, reversed.alloc.obligations.allocated)
    && near(forward.alloc.obligations.wanted, reversed.alloc.obligations.wanted),
    'reversing bill order does not change the reserved pool');
  const firstFwd = (forward.alloc.obligations.items || []).find(i => i.id === 'first');
  const firstRev = (reversed.alloc.obligations.items || []).find(i => i.id === 'first');
  ok(firstFwd && firstRev && firstFwd.allocated === firstRev.allocated,
    'the same bill does not receive different reserved cash because it appeared first');
  const empty = run([first, second]);
  empty.alloc = F.paydayAllocation(basePlan({
    startingCash: { amount: 0 },
    bills: [first, second],
    budget: { categories: [] },
  }), AS_OF, o({ weeklyVariable: 0 }));
  ok(empty.alloc.obligations.fundingAttribution === 'none'
    && (empty.alloc.obligations.items || []).every(i => i.allocated === 0),
    'an unfunded bills bucket may mark every item zero without inventing order');
}

console.log('\n=== live opening observation (not a specification) ===');
{
  const live = require('../data.json');
  const periods = require('../public/periods.json');
  const asOf = live.meta.asOf;
  const rec = F.recommend(live.plan, asOf, {
    paydayFloor: 1000,
    targetBuffer: live.plan.defaults.targetBuffer,
    periods,
    paypalPerMonth: live.paypal && live.paypal.perMonth,
    debts: live.debts,
    extraFacilities: live.revolvingExtra,
    fundingSources: live.plan.funding && live.plan.funding.options,
  });
  const alloc = rec.paydayAllocation;
  const oncePast = (live.plan.bills || []).filter(b =>
    b && b.frequency === 'once' && b.date && b.date < asOf
    && b.householdObligation !== false);
  for (const bill of oncePast) {
    const item = (alloc.obligations.items || []).find(i => i.id === bill.id);
    if (!item) continue;
    ok(item.settlement === 'unverified',
      `live ${bill.id} is settlement-unverified, not proven unpaid`,
      item.settlement);
  }
  const travel = (alloc.obligations.items || []).find(i => i.id === 'travel');
  if (travel) {
    ok(travel.settlement === 'upcoming' && travel.date > asOf,
      'live Travel Visa minimum is the modeled upcoming obligation',
      travel.date);
  }
  ok(alloc.cashBasis && alloc.cashBasis.datedOpening === true,
    'canonical payload without a live overlay is a dated opening');
  // Amendment 3.3, decision 4: unidentified evidence gives no spending permission, transfer or sweep amount. The committed
  // plan has essential categories whose target was never set and no current reading: the opening cash and the scheduled
  // obligations stay stated, and no amount built on the unknown essential need is published.
  const neverSet = live.plan.budget.categories.filter(c => c.class === 'essential'
    && c.plannedMonthly == null && c.plannedWeekly == null && c.plannedPayday == null);
  ok(neverSet.length > 0 && alloc.status === 'unavailable' && /target is unavailable/.test(alloc.reason || ''),
    'the committed plan still names a never-set essential target as the reason');
  ok(alloc.essentials.wanted === null && alloc.essentials.allocated === null && alloc.essentials.shortfall === null
      && alloc.available === null && alloc.obligations.allocated === null,
    'live essential need, funded hold, shortfall and available cash are withheld together, never a $0');
  ok(Number.isFinite(alloc.opening) && Number.isFinite(alloc.obligations.wanted),
    'the opening cash and the scheduled obligations stay published');
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nAll payday-reserve-detail proofs passed.');
