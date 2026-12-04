'use strict';
// Independent invented observations and category amounts. 450 is approved
// policy, not a copied observation. Exercises the native household sheet renderer that the Stack page keeps in
// stack-saved-close.js (the previous page's browse section was removed with it, C1 S7).
const assert=require('node:assert/strict');
const F=require('../public/forecast'),fx=require('./fixtures/other-period-target');
const publish=f=>F.recommend(f.plan,f.date,{...f.plan.defaults,debts:[],currentPeriodActuals:f.packet});
for(const [spent,actual,remaining,hold] of [[0,204.09,356.28,925],[137.26,341.35,219.02,925],
 [450,654.09,-93.72,1018.72],[618.73,822.82,-262.45,1187.45],[1034.19,1238.28,-677.91,1602.91]]){
 const f=fx.build(spent),before=JSON.stringify(f),p=publish(f).payPeriodViews.find(p=>p.timelineRole==='current');
 const sealed=JSON.stringify(p);
 assert.equal(p.budgetProgress.household.actual.amount,actual);
 assert.equal(p.budgetProgress.household.planned.amount,925);
 assert.equal(p.budgetHold,hold,'protective max reserve retains independent expected cents');
 assert.equal(p.balanceAfterDeductions,(140000-Math.round(hold*100))/100,'financial deduction: the reserve includes the invented 93.72 debit once');
 assert.equal(p.householdBudget.find(row=>row.id==='other-spending').remaining,remaining);
 assert.equal(JSON.stringify(p),sealed);assert.equal(JSON.stringify(f),before,'display cannot rewrite plans, observed cash or captured rows');
}
const missing=fx.build();missing.packet.transactionCoverage='truncated';
const mp=publish(missing).payPeriodViews.find(p=>p.timelineRole==='current');
assert.equal(mp.budgetProgress.household.actual.amount,null);
assert.equal(mp.budgetProgress.household.planned.amount,925);
assert.equal(mp.householdBudget.find(row=>row.id==='other-spending').remaining,null);
// Real provider sanitization -> recommend -> sealed publication -> active
// native household sheet. Do not inject or substitute a progress publication.
for(const pendingCoverage of ['partial','unknown']){
 const f=fx.build(137.26,fx.asOf,{pendingCoverage}),input=JSON.stringify(f),p=publish(f).payPeriodViews.find(p=>p.timelineRole==='current');
 assert.equal(f.packet.pendingCoverage,pendingCoverage);
 assert.equal(p.budgetProgress.coverage.remainingClaim,'posted-only');
 assert.equal(p.budgetProgress.household.actual.completeness,'partial');
 assert.equal(p.budgetProgress.household.actual.amount,341.35);
 // T3 bug hunt 2, finding 2 (#1607 7147675369): the engine itself now withholds each row's Left on the posted-only
 // claim (it published 312.74 here before); the display below still qualifies it the same way.
 assert.ok(p.householdBudget.every(r=>r.remaining===null&&r.overspend===null&&r.remainingTrust==='unavailable'),'the engine withholds every row\'s Left on the posted-only claim');
 assert.equal(p.budgetHold,925);assert.equal(p.balanceAfterDeductions,475,'1400 − 925; the debit is already in the reserve');
 assert.equal(JSON.stringify(f),input);
}
const completePending=fx.build(137.26,fx.asOf,{pendingOther:17.43}),cp=publish(completePending).payPeriodViews.find(p=>p.timelineRole==='current');
assert.equal(cp.budgetProgress.household.actual.completeness,'complete');assert.equal(cp.budgetProgress.household.actual.includesPending,true);
assert.equal(cp.budgetProgress.household.actual.amount,358.78);assert.equal(cp.householdBudget.find(r=>r.id==='other-spending').remaining,201.59);
const historical=fx.build(137.26,'2026-10-18'),hp=publish(historical).payPeriodViews.find(p=>p.start===fx.effective);
assert.equal(hp.budgetProgress.household.actual.amount,341.35);
assert.equal(hp.budgetProgress.household.planned.amount,null);
const future=fx.build(),fp=publish(future).payPeriodViews.find(p=>p.timelineRole==='next');
assert.equal(fp.budgetProgress.household.actual.amount,null);
assert.equal(fp.budgetProgress.household.planned.amount,925);
assert.equal(fp.budgetHoldTrust,'estimated');
assert.equal(fp.householdBudget.find(row=>row.id==='other-spending').remaining,450);
console.log('PASS Household Budget total actual/planned; independent under/at/over cents, unchanged reserve/deductions, Other signed/unknown remaining, historical/future/pending truth and immutable evidence');
