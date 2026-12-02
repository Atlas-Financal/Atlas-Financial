'use strict';
// Owner-confirmed settlement is display proof, never a paid amount/date.
// An invented production publication exercises the saved-close detail sheet
// (public/stack-saved-close.js) and the owner-settled predicate.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const F=require('../public/forecast');
const stub=()=>({innerHTML:'',value:'',dataset:{},style:{},classList:{add(){},remove(){},toggle(){}},
 addEventListener(){},querySelector(){return null},querySelectorAll(){return[]},appendChild(){},replaceChildren(){}});
const context=vm.createContext({Forecast:F,console,setTimeout,clearTimeout,addEventListener(){},
 document:{getElementById:stub,querySelectorAll(){return[]},addEventListener(){},documentElement:{dataset:{},style:{}}},
 localStorage:{getItem(){return null},setItem(){}},location:{pathname:'/',search:''}});
context.window=context;context.matchMedia=()=>({matches:false,addEventListener(){}});
const script=name=>fs.readFileSync(path.join(__dirname,'../public/'+name+'.js'),'utf8');
vm.runInContext(script('app'),context);vm.runInContext('App.boot=()=>{};',context);
for(const name of ['bill-detail','stack-boot','stack-saved-close'])vm.runInContext(script(name),context);
// Actual invented observation -> Forecast publication -> saved-close detail sheet.
const H=require('./acceptance/harness');
const w=H.baseWorld();
w.commitments=[{id:'trip',label:'Invented trip',date:'2026-11-20',amount:200,
 confidence:'confirmed',sinkingFund:true,settledOn:'2026-10-12'},
 {id:'gift',label:'Invented unpaid goal',date:'2026-12-10',amount:600,confidence:'confirmed',sinkingFund:true}];
w.savingsPool={};
w.transactions=[H.lm({date:'2026-10-09',amount:-1400,category:'Payroll',account:'chequing-a',payee:'Invented employer'})];
const {data,error}=H.dataOf(w); assert.equal(error,null);
const o=data.liveOverlay, advice=F.recommend(data.plan,w.asOf,{debts:data.debts,
 currentPeriodActuals:o.currentPeriodActuals,operatingPlan:o.operatingPlan,observedCash:o.observedCash});
context.ctx={asOf:w.asOf,plan:data.plan,advice,liveOverlay:o};
context.period=advice.payPeriodViews.find(p=>p.timelineRole==='current');
const before=JSON.stringify({data,advice});
console.log('owner-paid goal display: production publication built');
// The detail sheet of an owner-paid goal must not print a $0.00 Saved that reads
// as missing money: it says the owner paid and no pool money is needed, keeps
// the owner-paid facts and the zero unpaid cost, and omits the Saved line.
// An ordinary goal keeps its Saved / needed pair and Saved line unchanged.
context.packet=F.savingsFundingPublication(advice.savingsFunding,{asOf:w.asOf,advice,periodId:context.period.id});
const detail=vm.runInContext('budgetDailySavingsHtml(packet,"",ctx.advice.savingsInventory,{})',context);
const sheet=key=>detail.split('data-budget-savings-total-goal="'+key+'"')[1].split('</li>')[0];
const paidSheet=sheet('commitment:trip');
assert.match(paidSheet,/data-budget-savings-total-saved>Paid by owner · no pool money needed</,'owner-paid goal says who paid');
assert.doesNotMatch(paidSheet,/Saved \/ needed|Currently backed|data-savings-cost-saved|calculated/,'no Saved $0.00 or calculated tag on an owner-paid goal');
// The cost breakdown itself was printed by the previous page's Savings inventory script (removed with that page); the
// published facts it printed are still Forecast's, so they are checked on the publication.
const paidRow=context.packet.rows.find(r=>r.key==='commitment:trip');
assert.deepEqual([paidRow.commitmentCost.unpaidCost.status,paidRow.commitmentCost.unpaidCost.amount],['known',0],'the published zero unpaid cost is kept');
assert.deepEqual([paidRow.commitmentCost.originalCost.status,paidRow.commitmentCost.originalCost.amount],['known',200],'the original cost is kept');
const openSheet=sheet('commitment:gift');
assert.match(openSheet,/<small>Saved \/ needed<\/small>/,'an ordinary goal keeps Saved / needed');
assert.doesNotMatch(openSheet,/Paid by owner/,'only an owner-paid goal gets the owner-paid wording');
assert.equal(JSON.stringify({data,advice}),before,'detail renderer leaves publication unchanged');
console.log('owner-paid goal display: detail sheet wording passed');
// Trust or estimate never earns the wording: the predicate needs a full owner
// confirmation AND a published known zero unpaid cost.
for (const cost of [
  {ownerConfirmation:{status:'partial'},unpaidCost:{status:'known',amount:0}},
  {ownerConfirmation:{status:'full'},unpaidCost:{status:'unknown'}},
  {ownerConfirmation:{status:'full'},unpaidCost:{status:'known',amount:5}},
  {ownerConfirmation:null,unpaidCost:{status:'known',amount:0}},
  {unpaidCost:{status:'known',amount:0}}]) {
  context.cost=cost;
  assert.equal(vm.runInContext('budgetGoalOwnerSettled({commitmentCost:cost})',context),false,'not owner-paid: '+JSON.stringify(cost));
}
console.log('owner-paid goal display: owner-settled predicate passed');
