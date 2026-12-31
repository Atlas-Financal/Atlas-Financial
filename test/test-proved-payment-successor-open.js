'use strict';
// Direct normalized packet seam. These are invented provider-qualified row identities, not a new name/amount matcher.
const assert=require('node:assert/strict'),test=require('node:test');
const Open=require('../scripts/period-open-rows');
const P={start:'2026-12-18',end:'2026-12-31'};
const row=(id,date,pending,more={})=>({id,date,pending,amount:75,currency:'cad',atlasAccountId:'chequing-a',accountRole:'household-cash',savingsPostingEvidence:pending?'pending':'posted',isGroup:false,categoryLabel:'Personal Loan Payment',originalDescriptionKnown:true,originalMerchant:'Invented exact lender',bankPayeeSeal:'a'.repeat(64),coverageRef:'ref-'+id,...more});
const old=row('prior',P.end,true,{supersededByPostedId:'next'});
const posted=row('next','2027-01-04',false,{supersedesPendingId:'prior'});
const read=(...transactions)=>({liveOverlay:{currentPeriodActuals:{transactions}}});
test('reciprocal already proved successor is not a pending row without a decision',()=>{
 const data=read(old,posted), packet=data.liveOverlay.currentPeriodActuals;
 assert.deepEqual(Open.openIn(packet,P),[]);assert.equal(Open.pendingRefs(data).size,0);
});
test('native same-ref already proved duplicate is not an open row',()=>{
 const a=row('old',P.end,true,{coverageRef:'same-ref',pendingPostedDuplicate:true}),b=row('new','2027-01-05',false,{coverageRef:'same-ref',pendingPostedDuplicate:true});
 const data=read(a,b);assert.equal(Open.openIn(data.liveOverlay.currentPeriodActuals,P).length,0);
});
test('equal payee amount/date alone, ambiguous, partial or missing proof stays open',()=>{
 for(const [a,b] of [
  [row('prior',P.end,true),row('next','2027-01-04',false)],
  [old,{...posted,supersedesPendingId:'wrong'}],
  [old,{...posted,atlasAccountId:'chequing-b'}],
  [old,{...posted,amount:76}],
  [old,{...posted,bankPayeeSeal:'b'.repeat(64)}],
  [{...old,categoryLabel:'Groceries'},{...posted,categoryLabel:'Groceries'}],
  [old,{...posted,date:'2027-01-06'}],
  [{...old,pendingPostedAmbiguous:true},posted],
  [{...old,pendingAmountEstimated:true},posted],
  [old,{...posted,currency:123}],
  [old,{...posted,pending:true,savingsPostingEvidence:'pending'}],
  [{...old,supersededByPostedId:undefined,pendingPostedDuplicate:true},posted],
 ]) {const data=read(a,b);assert.equal(Open.openIn(data.liveOverlay.currentPeriodActuals,P).length,1);}
});

test('two candidates on either side never resolve a payment',()=>{
 const duplicate={...posted,id:'another',coverageRef:posted.coverageRef};
 const a={...old,pendingPostedDuplicate:true,coverageRef:'shared'},b={...posted,coverageRef:'shared',pendingPostedDuplicate:true},c={...duplicate,coverageRef:'shared',pendingPostedDuplicate:true};
 assert.equal(Open.openIn(read(a,b,c).liveOverlay.currentPeriodActuals,P).length,1);
 assert.equal(Open.openIn(read(a,b,{...c,atlasAccountId:'chequing-b',amount:76}).liveOverlay.currentPeriodActuals,P).length,1);
 const rival={...old,id:'other'};assert.equal(Open.openIn(read(old,rival,posted).liveOverlay.currentPeriodActuals,P).length,2);
});
test('held mortgage-labelled debit: proved old copy deducts zero extra, unproved still holds',()=>{
 const H=require('./acceptance/harness'),F=require('../public/forecast');
 const w=H.baseWorld('2027-01-05');
 w.income[0].anchor='2027-01-01';w.windowStart='2026-12-18';
 w.categories.push({id:518,name:'Mortgage'});
 w.transactions=[H.lm({date:'2027-01-01',account:'chequing-a',amount:-1400,category:'Payroll',payee:'Invented employer'}),
  H.lm({date:'2027-01-04',account:'chequing-a',amount:75,category:518,payee:'Invented exact lender'})];
 const r=H.dataOf(w);assert.equal(r.error,null);
 const d=r.data, packet=structuredClone(r.packet), posted=packet.transactions.find(tx=>tx.amount===75);
 assert.ok(posted);Object.assign(posted,{originalDescriptionKnown:true,originalMerchant:'Invented exact lender',supersedesPendingId:'invented-prior'});
 const pending={...posted,id:'invented-prior',date:'2027-01-02',coverageRef:'invented-pending-ref',pending:true,pendingTreatment:'unresolved',
  savingsPostingEvidence:'pending',supersededByPostedId:posted.id,supersedesPendingId:undefined,pendingPostedDuplicate:false,representedBill:false};
 const amount=p=>F.recommend(d.plan,w.asOf,{...d.plan.defaults,debts:d.debts||[],...d.liveOverlay,currentPeriodActuals:p}).payPeriodViews.find(v=>v.role==='active').stackSummary.surplus.amount;
 const plain=amount(packet);assert.equal(F.provedPostedPaymentSuccessor(pending,{transactions:[...packet.transactions,pending]}),true);
 assert.equal(amount({...packet,transactions:[...packet.transactions,pending]}),plain,'proved lingering old row subtracts nothing');
 const separate={...pending,supersededByPostedId:undefined};
 assert.equal(amount({...packet,transactions:[...packet.transactions,separate]}),plain-75,'unproved outgoing held row still subtracts full 75');
 const flagged={...pending,supersededByPostedId:undefined,pendingPostedDuplicate:true};
 assert.equal(amount({...packet,transactions:[...packet.transactions,flagged]}),plain,'incumbent flagged possible duplicate already withheld from held arithmetic');
});

test('served packet without private seals uses exact known normalized bank payee, not fallback text',()=>{
 const a={...old,bankPayeeSeal:undefined,originalMerchant:'Invented   Exact Lender'},b={...posted,bankPayeeSeal:undefined,originalMerchant:'INVENTED EXACT LENDER'};
 assert.equal(Open.openIn(read(a,b).liveOverlay.currentPeriodActuals,P).length,0);
 assert.equal(Open.openIn(read(a,{...b,originalMerchant:'Different lender'}).liveOverlay.currentPeriodActuals,P).length,1);
 assert.equal(Open.openIn(read({...a,originalDescriptionKnown:false},b).liveOverlay.currentPeriodActuals,P).length,1);
});
test('waiting period with unavailable fresh aggregate never borrows an archive row',()=>{
 const H=require('./acceptance/harness'),F=require('../public/forecast');
 const w=H.baseWorld('2027-01-05');w.income[0].anchor='2026-12-18';w.windowStart='2026-12-04';
 w.transactions=['2026-12-18','2027-01-01'].map(date=>H.lm({date,account:'chequing-a',amount:-1400,category:'Payroll',payee:'Invented employer'}));
 const r=H.dataOf(w);assert.equal(r.error,null);const d=r.data;
 const v=F.recommend(d.plan,w.asOf,{...d.plan.defaults,debts:d.debts||[],...d.liveOverlay,periodHistory:[],closedPeriods:{waitingPaymentFigures:[{end:'2026-12-31',amount:null}],readings:[{start:'2026-12-04',end:'2026-12-17',asOf:'2026-12-17',amount:900,budget:200}]}}).payPeriodViews.find(p=>p.start===P.start);
 assert.ok(v);assert.equal(v.stackSummary.surplus.amount,null,'no own last-running proof must not show older $900');
});

test('fresh waiting figure carries its own unassigned debit once and no stale closing deductions',()=>{
 const H=require('./acceptance/harness'),F=require('../public/forecast');
 const w=H.baseWorld('2027-01-05');w.income[0].anchor='2026-12-18';w.windowStart='2026-12-04';
 w.transactions=['2026-12-18','2027-01-01'].map(date=>H.lm({date,account:'chequing-a',amount:-1400,category:'Payroll',payee:'Invented employer'}));
 const r=H.dataOf(w);assert.equal(r.error,null);const d=r.data;
 const terms={income:1400,bills:0,household:400,mortgage:0,credit:0};
 const v=F.recommend(d.plan,w.asOf,{...d.plan.defaults,debts:d.debts||[],...d.liveOverlay,periodHistory:[],
  closedPeriods:{waitingPaymentFigures:[{end:P.end,amount:960,terms,unassignedPayments:40}]}}).payPeriodViews.find(p=>p.start===P.start);
 assert.equal(v.stackSummary.surplus.amount,960);assert.deepEqual(v.stackSummary.surplus.terms,terms);
 assert.equal(v.stackSummary.surplus.unassignedPayments,40);assert.equal(v.stackSummary.surplus.deductions,undefined);
 assert.equal(v.stackSummary.surplusCredit.amount,40);
});
