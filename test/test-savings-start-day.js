'use strict';
const assert=require('node:assert/strict'), test=require('node:test');
const H=require('./acceptance/harness'), F=require('../public/forecast'), A=require('../scripts/assistant-packet');
const BEFORE='2027-05-31', START='2027-06-01';
function world(day, mode='gated') {
 const w=H.baseWorld(day); w.income[0].anchor='2027-05-28'; w.savingsPool={};
 w.accounts.find(a=>a.id==='savings').value=1000;w.accounts.find(a=>a.id==='savings-dont-touch').value=0;
 w.commitments=[{id:'visible',label:'Invented first',date:'2027-07-01',amount:600,confidence:'confirmed',sinkingFund:true}];
 if(mode!=='absent')w.commitments.push({id:'later',label:'Invented later',date:'2027-08-01',amount:900,confidence:'confirmed',sinkingFund:true,...(mode==='ordinary'?{}:{savingsFrom:mode==='malformed'?'2027-02-30':START})});
 w.windowStart='2027-05-14';
 w.transactions=['2027-05-14','2027-05-28','2027-06-11'].filter(d=>d<=day).map(date=>H.lm({date,amount:-1400,category:'Payroll',account:'chequing-a',payee:'Invented employer'}));
 return w;
}
function read(w) {
 const r=H.dataOf(w); assert.equal(r.error,null); const d=r.data, day=w.asOf, opts={...d.plan.defaults,debts:d.debts||[],...d.liveOverlay};
 const advice=F.recommend(d.plan,day,opts), current=advice.payPeriodViews.find(p=>p.start<=day&&p.end>=day), stack=current.stackSummary.savings;
 const next=advice.payPeriodViews.find(p=>p.start>day);
 const monthly=F.budgetBreakdown(d.plan,{periods:{ytd:{months:5,spending:[]}}},{...opts,asOf:day});
 const assistant=A.projectSavingsItems(d,advice);
 return {stack, current, next, monthly, assistant, totals:F.publicationTotals(d), seq:F.fundingSequence(d.plan,day,opts), events:F.expandEvents(d.plan,day,'2027-08-02',opts), futureEvents:F.expandEvents(d.plan,'2027-06-02','2027-08-02',opts), advice, data:d, opts};
}
test('before start, absent in every consumer',()=>{
 const r=read(world(BEFORE)), control=read(world(BEFORE,'absent'));
 assert.deepEqual(r.stack.items.map(x=>[x.id,x.saved,x.needed]),[['commitment:visible',600,600]]);
 assert.equal(r.stack.totals.goal,600);assert.equal(r.stack.totals.unallocated,400);assert.equal(r.stack.totals.stillToFund,0);
 assert.equal(r.current.stackSummary.surplus.amount,control.current.stackSummary.surplus.amount);
 assert.equal(r.totals.commitmentsTotal,600); assert.deepEqual(r.seq.map(x=>x.id),['visible']);
 assert.ok(!r.events.some(x=>x.id==='later')); assert.ok(!r.futureEvents.some(x=>x.id==='later')); assert.ok(!r.next.stackSummary.savings.items.some(x=>x.id.includes('later')));
 assert.ok(!r.assistant.items.some(x=>x.id?.includes('later')));assert.equal(r.monthly.sinkingMonthly,control.monthly.sinkingMonthly);
});
test('boundary and malformed: ordinary nearest first',()=>{
 for(const [day, mode] of [[START,'gated'],[BEFORE,'malformed']]){
 const r=read(world(day,mode));
 assert.deepEqual(r.stack.items.map(x=>[x.id,x.saved,x.needed]),[['commitment:visible',600,600],['commitment:later',400,900]]);
 assert.equal(r.stack.totals.goal,1500);assert.equal(r.stack.totals.unallocated,0);assert.equal(r.stack.totals.stillToFund,500);
 assert.equal(r.totals.commitmentsTotal,1500); assert.ok(r.events.some(x=>x.id==='later'));
 }
});
test('linked tag wakes on posted purchase, not before or pending',()=>{
 function linked(day, purchase) {
  const w=world(day);w.tags=[{id:901,name:'Invented later'}];w.links=[{tagId:901,goalRef:{kind:'commitment',id:'later'},occurrenceDate:'2027-08-01',effectiveFrom:'2027-05-14',effectiveThrough:'2027-08-15'}];
  if(purchase)w.transactions.push(H.lm({date:'2027-05-30',amount:200,account:'savings',payee:'Invented early purchase',category:'Utilities',tagIds:[901],pending:purchase==='pending'}));
  return w;
 }
 const before=read(linked('2027-05-29',null)); assert.ok(!before.stack.items.some(r=>r.id.includes('later'))); assert.equal(before.stack.totals.goal,600);
 const after=read(linked('2027-05-30','posted'));
 assert.ok(after.stack.items.some(r=>r.id.includes('later')),'proved tag immediately opens later goal');
 assert.equal(after.stack.totals.spent,200);assert.equal(after.totals.commitmentsTotal,1500);
 assert.ok(after.assistant.items.some(r=>r.id?.includes('later')));
 const pending=read(linked('2027-05-30','pending'));
 assert.ok(!pending.stack.items.some(r=>r.id.includes('later')),'pending tag is not proved purchase');
});

test('Vancouver boundary and non-sinking rows',()=>{
 const p=H.planOf(world(BEFORE));
 assert.deepEqual(F.fundingSequence(p,F.financialDate('2027-06-01T06:59:59Z'),{}).map(r=>r.id),['visible']);
 assert.deepEqual(F.fundingSequence(p,F.financialDate('2027-06-01T07:00:00Z'),{}).map(r=>r.id),['visible','later']);
 p.commitments[1].sinkingFund=false;assert.equal(F.fundingSequence(p,BEFORE,{}).length,2);
});
test('early wake is current proof only; the start date opens without proof',()=>{
 const w=world('2027-05-30');w.tags=[{id:901,name:'Invented later'}];w.links=[{tagId:901,goalRef:{kind:'commitment',id:'later'},occurrenceDate:'2027-08-01',effectiveFrom:'2027-05-14',effectiveThrough:'2027-08-15'}];
 w.transactions.push(H.lm({date:'2027-05-30',amount:200,account:'savings',payee:'Invented early purchase',category:'Utilities',tagIds:[901]}));
 const proved=read(w);assert.ok(proved.stack.items.some(r=>r.id.includes('later')));
 const lost=world('2027-05-31');lost.tags=w.tags;lost.links=w.links;lost.coverage={complete:false,hasMore:true};lost.windowStart='2027-05-31';lost.transactions=[];
 const later=read(lost);
 // Lead's signed choice: no new onset store, and old display-only facts never
 // qualify an early activation. The normal start day does not require proof.
 assert.ok(!later.stack.items.some(r=>r.id.includes('later')),'later incomplete window cannot prove early wake');
 assert.equal(later.totals.commitmentsTotal,600);
 const atStart=world(START);atStart.tags=w.tags;atStart.links=w.links;
 atStart.coverage={complete:false,hasMore:true};atStart.windowStart=START;atStart.transactions=[];
 const active=read(atStart);assert.ok(active.stack.items.some(r=>r.id.includes('later')),'ordinary date opens the goal despite missing window');
 assert.equal(active.totals.commitmentsTotal,1500);
});
test('closing before activation is unchanged across both savers',()=>{
 const History=require('../scripts/private-period-history'), Pg=require('../scripts/private-period-history-postgres');
 function close(mode){
  H.resetCaptures();const w=world('2027-05-28',mode);
  const r=H.dataOf(w);assert.equal(r.error,null);
  const record=H.capturedRecords().find(x=>x.content.kind==='closing'&&x.content.period.start==='2027-05-14');
  const input={data:H.canonicalOf(w,H.planOf(w)),payload:H.rawPayload(w,{captureCash:true}),accountMap:H.accountMapOf(w,{captureCash:true}),identity:H.identityOf(w),periods:[]};
  const timer=Pg.project(History.captureClosing(input,{now:()=>new Date(Date.parse(input.payload.fetchedAt)+60000)}));
  assert.ok(record);assert.equal(timer.content.period.start,'2027-05-14');
  return {refresh:record.content.publication,timer:timer.content.publication,record:timer};
 }
 const actual=close('gated'), absent=close('absent');
 assert.equal(actual.refresh.closeStackSurplus.amount,absent.refresh.closeStackSurplus.amount);
 assert.equal(actual.timer.closeStackSurplus.amount,absent.timer.closeStackSurplus.amount);
 assert.deepEqual(actual.refresh,absent.refresh);assert.deepEqual(actual.timer,absent.timer);
 const kept=JSON.stringify(actual.record);read(world(START));assert.equal(JSON.stringify(actual.record),kept);
});
