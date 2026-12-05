'use strict';
// Owner-confirmed settlement is display proof, never a paid amount/date.
// An invented production publication exercises the saved-close detail sheet
// (public/stack-saved-close.js) and the owner-settled predicate.
const assert=require('node:assert/strict');
const F=require('../public/forecast');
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
const current=advice.payPeriodViews.find(p=>p.timelineRole==='current');
const before=JSON.stringify({data,advice});
console.log('owner-paid goal display: production publication built');
const packet=F.savingsFundingPublication(advice.savingsFunding,{asOf:w.asOf,advice,periodId:current.id});
const paidRow=packet.rows.find(r=>r.key==='commitment:trip');
assert.deepEqual([paidRow.commitmentCost.unpaidCost.status,paidRow.commitmentCost.unpaidCost.amount],['known',0],'the published zero unpaid cost is kept');
assert.deepEqual([paidRow.commitmentCost.originalCost.status,paidRow.commitmentCost.originalCost.amount],['known',200],'the original cost is kept');
const openRow=packet.rows.find(r=>r.key==='commitment:gift');
assert.notEqual(openRow.paymentStatus,'paid');
assert.equal(JSON.stringify({data,advice}),before,'reading the publication does not mutate it');
console.log('PASS owner-confirmed paid and open goal publications');
