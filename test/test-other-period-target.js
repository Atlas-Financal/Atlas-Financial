'use strict';
const assert=require('node:assert/strict'),F=require('../public/forecast'),fx=require('./fixtures/other-period-target');
function period(f){return F.recommend(f.plan,f.date,{...f.plan.defaults,debts:[],currentPeriodActuals:f.packet}).payPeriodViews.find(p=>p.timelineRole==='current');}
// Amendment 3.7 (one Budget pot): the deduction is the larger of all budgeted (475 + 450 = 925) and all spent (groceries 110.37
// + the 93.72 + Other). By hand: 450 gives 654.09 and 618.73 gives 822.82, both inside the 925, so 1400 - 925 = 475 is left;
// 1034.19 gives 1238.28, over it, so 161.72. What is still to spend from today is the pot less all spent, never below 0.
for(const [spent,cents,pot] of [[0,0,92500],[137.26,13726,92500],[450,45000,92500],[618.73,61873,92500],[1034.19,103419,123828]]){
 const D=9372,c2=cents+D,total=c2/100;// the invented 93.72 posted debit is a line item under Other (D6)
 const f=fx.build(spent),before=JSON.stringify(f.packet),p=period(f),r=p.householdBudget.find(x=>x.id==='other-spending');
 assert.ok(r);assert.equal(r.planned,450);assert.equal(r.spent,total,'Other spent is the observed Other plus the 93.72 posted unassigned debit');
 assert.equal(r.hold,Math.max(45000,c2)/100,'consume once: no 450 + actual');
 assert.equal(r.remaining,(45000-c2)/100);assert.equal(r.overspend,Math.max(0,c2-45000)/100);
 assert.equal(p.budgetHold,pot/100,'one pot: the larger of all budgeted and all spent');
 // The fixture's invented 93.72 posted chequing debit is filed as Transfer with no proven
 // other side: it is a line item under Other spending, so no separate held term remains.
 assert.ok(!p.predictedEndingBalanceTerms.heldOutflowSpending);
 assert.equal(p.balanceAfterDeductions,(140000-pot)/100,'active deduction chain consumes the once-only reserve, not target plus actual; the unassigned debit is inside it, counted once');
 assert.equal(p.budgetProgress.household.planned.amount,925,'original total includes one Other plan');
 assert.equal(p.budgetProgress.household.actual.amount,(11037+c2)/100);
 assert.equal(JSON.stringify(f.packet),before,'budget target does not rewrite actual evidence');
 assert.equal(r.recon.length,spent===0?1:2,'membership is the original residual plus the one unassigned debit');
 assert.equal(r.recon.filter(x=>x.reclassifiedCashDebit===true).length,1);
 if(spent)assert.ok(r.recon.some(x=>x.displayedPayee==='invented-other'));
 const clone=fx.clone(f);delete clone.plan.budget.categories.at(-1).plannedPayday;delete clone.plan.budget.categories.at(-1).targetEffectiveFrom;
 const baseline=period(clone).householdBudget.find(x=>x.id==='other-spending');assert.deepEqual(r.recon,baseline?.recon||[]);
 assert.equal(p.fromTodayFunding.status,'ready');
 assert.equal(p.fromTodayFunding.remainingHousehold,Math.max(0,92500-11037-c2)/100,'from today reserves only the unused pot');
 const opts={...f.plan.defaults,debts:[],currentPeriodActuals:f.packet};
 const allocation=F.paydayAllocation(f.plan,f.date,opts);
 const otherCash=allocation.essentials.items.find(row=>row.id==='other-spend');
 assert.equal(otherCash.planned,450);
 assert.equal(otherCash.posted,spent,'cash allocation consumes the exact incumbent residual evidence');
 assert.equal(otherCash.required,Math.max(0,45000-cents)/100,'posted cash reserves only unused Other, never another 450');
 assert.equal(allocation.essentials.wanted,(36463+Math.max(0,45000-cents))/100,'Today cash and named unused plans agree');
 const action=F.currentPeriodAction(f.plan,f.date,opts);
 const otherAction=action.categories.find(row=>row.id==='other-spend');
 assert.equal(otherAction.committed,spent);
 assert.equal(otherAction.remaining,(45000-cents)/100);
 assert.equal(action.categories.some(row=>row.id==='uncategorised'),false,'the same residual is not charged under a second identity');
}
const old=fx.build(137.26,'2026-09-20'),r=period(old).householdBudget.find(x=>x.id==='other-spending');
assert.equal(r.planned,null);assert.equal(r.hold,230.98,'prior active period retains actual-only reserve, including the 93.72 unassigned debit');
const current=fx.build(),advice=F.recommend(current.plan,current.date,{...current.plan.defaults,debts:[],currentPeriodActuals:current.packet});
const past=advice.payPeriodViews.find(p=>p.timelineRole==='past'&&p.start==='2026-09-11');
assert.ok(past,'the covered prior completed Sep 11-24 period is exercised');
const priorOther=past.householdBudget.find(x=>x.id==='other-spending');
assert.ok(priorOther,'covered independent prior-period spending remains published');
assert.deepEqual([priorOther.planned,priorOther.spent,priorOther.hold],[null,83.14,83.14],'prior completed period retains exact actual-only deduction');
for(const older of advice.payPeriodViews.filter(p=>p.timelineRole==='past'&&p.start<'2026-09-10')){
 assert.equal(older.householdBudget.find(row=>row.id==='other-spending'),undefined,'uncovered older history does not invent an Other row');
 assert.equal(older.budgetProgress.household.actual.amount,null,'uncovered historical actual remains unavailable, never zero');
}
for(const date of ['2026-09-24','2026-09-25']){
 const f=fx.build(137.26,date),r=period(f).householdBudget.find(x=>x.id==='other-spending');
 assert.equal(r.planned,date<fx.effective?null:450,'target switches at the exact Sep 25 cycle boundary');
 const opts={...f.plan.defaults,debts:[],currentPeriodActuals:f.packet};
 const cash=F.paydayAllocation(f.plan,date,opts).essentials.items.find(row=>row.id==='other-spend');
 assert.equal(cash.planned,date<fx.effective?367.97:450,'14-day legacy monthly scale stays 800 * 14 / (365.25 / 12) before Sep 25');
 const action=F.currentPeriodAction(f.plan,date,opts).categories.find(row=>row.id==='other-spend');
 assert.equal(action.planned,date<fx.effective?367.97:450,'current action uses the same dated target');
 const periods={periods:{ytd:{months:1,spending:[]}},asOf:date};
 const bd=F.budgetBreakdown(f.plan,periods,{asOf:date});
 assert.equal(bd.categories.find(row=>row.id==='other-spend').target,date<fx.effective?800:978.35,'monthly target selects the bounded policy');
}
// A prior-asOf cash walk must not acquire a present-day owner target.
// Both plans and all observations here are independently invented.
for(const date of ['2026-08-19','2026-09-24']){
 const f=fx.build(0,date),legacy=fx.clone(f.plan),cat=legacy.budget.categories.at(-1);
 delete cat.plannedPayday;delete cat.targetEffectiveFrom;delete cat.targetHistory;cat.plannedMonthly=800;cat.futurePayPeriodReserve=400;
 const opts={debts:[],periods:{periods:{ytd:{months:1,spending:[]}},asOf:date},extraDebtMonthly:0,targetBuffer:0};
 const currentWalk=F.baselineTrajectory(f.plan,[],date,opts),oldWalk=F.baselineTrajectory(legacy,[],date,opts);
 assert.equal(currentWalk.status,'ready');assert.equal(oldWalk.status,'ready');
 if(date==='2026-08-19')assert.ok(currentWalk.months.some(row=>row.end<fx.effective),'the regression must exercise an earlier month publication');
 assert.deepEqual(currentWalk.months.filter(row=>row.end<fx.effective),oldWalk.months.filter(row=>row.end<fx.effective),
  'all earlier month publications remain byte-for-byte unchanged by the dated restatement');
 assert.deepEqual(currentWalk.weeklyVariable,oldWalk.weeklyVariable,'the walk starts with the retired monthly policy');
 assert.deepEqual(currentWalk.payPeriods.filter(row=>row.end<fx.effective),oldWalk.payPeriods.filter(row=>row.end<fx.effective));
}
const completed=fx.build(137.26,'2026-10-18'),completedAdvice=F.recommend(completed.plan,completed.date,{...completed.plan.defaults,debts:[],currentPeriodActuals:completed.packet});
const completedOther=completedAdvice.payPeriodViews.find(p=>p.start===fx.effective).householdBudget.find(x=>x.id==='other-spending');
assert.deepEqual([completedOther.planned,completedOther.spent,completedOther.hold,completedOther.remaining],[450,230.98,230.98,null],
 'after-policy completed periods retain dated plan but only deduct observed consumption (137.26 plus the 93.72 unassigned debit), with no current reserve');
assert.equal(completedAdvice.payPeriodViews.find(p=>p.start===fx.effective).budgetProgress.household.planned.amount,null,
 'configured dated target does not establish the original completed-period household plan');
const next=advice.payPeriodViews.find(p=>p.timelineRole==='next');
assert.equal(next.householdBudget.filter(x=>['other-spending','other-spend'].includes(x.id)).length,1,'future reserve is included once');
assert.equal(next.householdBudget.find(x=>x.id==='other-spending').hold,450);
assert.equal(next.householdBudget.find(x=>x.id==='other-spending').trust,'estimated');
assert.equal(next.budgetHoldTrust,'estimated');assert.equal(next.balanceAfterDeductionsTrust,'estimated','future target cannot lose estimated trust downstream');
const unavailable=fx.build();unavailable.packet.transactionCoverage='truncated';
const unknown=period(unavailable).householdBudget.find(x=>x.id==='other-spending');assert.equal(unknown.spent,null);assert.equal(unknown.planned,450);
assert.equal(unknown.remaining,null,'missing observations do not prove 450 left');
const unknownCash=F.paydayAllocation(unavailable.plan,unavailable.date,{currentPeriodActuals:unavailable.packet,debts:[]}).essentials.items.find(row=>row.id==='other-spend');
assert.equal(unknownCash.posted,null,'missing cash-consumption evidence remains unknown, never zero');
const pending=fx.build(),postedOther=pending.packet.transactions.find(tx=>tx.amount===137.26);
assert.ok(postedOther,'the sanitized independent Other observation is present');
const pendingTx={...postedOther,id:'invented-pending-other',amount:17.43,pending:true,pendingTreatment:'unresolved'};
pending.packet.transactions.push(pendingTx);
const pendingCash=F.paydayAllocation(pending.plan,pending.date,{currentPeriodActuals:pending.packet,debts:[]}).essentials.items.find(row=>row.id==='other-spend');
assert.deepEqual([pendingCash.posted,pendingCash.pending,pendingCash.required],[137.26,17.43,295.31],
 'known pending Other consumes category capacity once while its physical cash remains separately protected');
assert.equal(period(pending).householdBudget.find(row=>row.id==='other-spending').spent,248.41,'the calendar adds the 93.72 unassigned debit to the posted and pending evidence the cash walk consumes (137.26 + 17.43)');
const canonical=require('../data.json'),category=canonical.plan.budget.categories.find(x=>x.id==='other-spend');
assert.equal(category.plannedPayday,450);assert.equal(category.plannedMonthly,null);assert.equal(category.futurePayPeriodReserve,undefined);
assert.equal(category.targetEffectiveFrom,fx.effective);assert.equal(category.targetSource,'owner-stated-2026-10-04');
const published=F.recommend(canonical.plan,fx.asOf,{...canonical.plan.defaults,debts:canonical.debts}).payPeriodViews;
const now=published.find(p=>p.timelineRole==='current');assert.equal(now.start,fx.effective);
assert.equal(now.budgetProgress.household.planned.amount,2275,'900 + 325 + 200 + 150 + 150 + 100 ON-cycle dog food + 450 = 2275');
assert.equal(now.householdBudget.filter(r=>r.id==='other-spending').length,1);
const later=published.find(p=>p.timelineRole==='next');
const laterFuel=canonical.plan.budget.categories.find(row=>row.id==='fuel');
const datedFuel=laterFuel.targetEffectiveFrom && later.start<laterFuel.targetEffectiveFrom
 ? laterFuel.targetHistory.find(row=>later.start<=row.effectiveThrough).plannedPayday : laterFuel.plannedPayday;
assert.equal(later.budgetProgress.household.planned.amount,900+datedFuel+200+150+150+450,
 'next dog-food OFF cycle omits 100; later owner fuel restatements select that period\'s dated input');
const {execFileSync}=require('node:child_process'),fs=require('node:fs'),path=require('node:path');
const ctx={module:{exports:{}},console};
const { readForecastSource } = require('./lib/engine-source');
const { runForecastSource } = require('./lib/engine-scripts');
const forecastSource=readForecastSource();
assert.ok(forecastSource.includes('const Forecast = {'));
runForecastSource(forecastSource.replace('const Forecast = {','globalThis.otherSpanProof = { ownerTargetHoldForSpan, householdBudgetScaled }; const Forecast = {'),ctx);
for(const [start,end,days,expected] of [['2026-09-11','2026-09-24',14,367.97],['2026-09-25','2026-10-08',14,450],
 ['2026-09-01','2026-09-30',30,1080.80],['2026-09-18','2026-10-01',14,633.98]]){
 const plan=fx.build().plan;
 const rows=ctx.otherSpanProof.ownerTargetHoldForSpan(plan,days,start,end);
 assert.equal(rows.find(row=>row.id==='other-spend').planned,expected,'span uses legacy monthly days before Sep 25 plus only authorized whole payday starts');
 const glance=ctx.otherSpanProof.householdBudgetScaled(plan,days,start,end);
 assert.equal(glance.find(row=>row.id==='other-spend'),undefined,'the six-category glance does not invent a second Other row');
}
const before=JSON.parse(execFileSync('git',['show','8ce4e67915e41dbfaee55ad0d2c09ed74b4b4e9c:data.json'],{encoding:'utf8'}));
// The original input-footprint guard belongs to the immutable Other change,
// not every later owner-authorized bill or balance update. Current Other
// behavior/configuration remains covered above by independent fixture cents.
const otherInputRevision=JSON.parse(execFileSync('git',['show','2bf14a2d8e3fc578db8ea14997cff02a945d3c80:data.json'],{encoding:'utf8'}));
const withoutOther=d=>{const copy=fx.clone(d);copy.plan.budget.categories=copy.plan.budget.categories.filter(c=>c.id!=='other-spend');return copy;};
assert.deepEqual(withoutOther(otherInputRevision),withoutOther(before),'the immutable Other input revision changes no other canonical fields, including savings and opening assignments');
const priorCsv=execFileSync('git',['show','8ce4e67915e41dbfaee55ad0d2c09ed74b4b4e9c:docs/positions.csv'],{encoding:'utf8'});
// The known-debt note later dropped its Affirm amount (no household figures
// in note text); only that number is normalised, every other byte still compares.
const noteAmount=line=>line.replace(/Affirm final [0-9][0-9.,]* cash obligation/,'Affirm final cash obligation')
  // The silver note later dropped its owner-stated quantity; only that phrase is normalised.
  .replace(/,\d+(?:\.\d+)? oz owner-stated (\d+ \w+ \d{4}) valued at/,',Owner-stated $1 holding valued at');
const unchangedRows=s=>s.split(/\r?\n/).filter(line=>!line.includes('Essential spending estimate')&&!line.includes('Weeks of essentials covered')).map(noteAmount);
assert.deepEqual(unchangedRows(fs.readFileSync(path.join(__dirname,'../docs/positions.csv'),'utf8')),unchangedRows(priorCsv),
 'only the two derived essentials reporting rows may change; no other household evidence is edited');
console.log('PASS owner Other target: below/at/above/zero, exact scope, unchanged recon, original denominator, once-only hold, future and unavailable evidence');
