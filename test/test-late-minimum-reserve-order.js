'use strict';
// Direct internal allocator seam; all inputs invented. Native end-to-end
// fixtures exercise the real plan/transaction qualifiers and both savers.
const assert=require('node:assert/strict'), path=require('node:path');
const create=require(path.join(__dirname,'../public/forecast-recommend'));
const periods=[{start:'2026-12-04',end:'2026-12-17'},{start:'2026-12-18',end:'2026-12-31'},{start:'2027-01-01',end:'2027-01-14'}];
const addDays=(date,n)=>new Date(Date.parse(date+'T00:00:00Z')+n*864e5).toISOString().slice(0,10);
const spendingCycle=(_,day)=>periods.find(p=>p.start<=day&&day<=p.end);
const cents=n=>Number.isFinite(n)?Math.round(n*100):null;
const due=(id,date,amount)=>({id,date,kind:'obligation',planned:amount,remaining:amount,status:'planned',settlement:'unverified',actual:null,confidence:'confirmed'});
const payment=(id,date,amount,extra={})=>({id,coverageRef:'invented-'+id,date,amount,pending:false,savingsPostingEvidence:'posted',accountRole:'household-cash',atlasAccountId:'bills',currency:'cad',cardPaymentNoteByAmount:false,cardPaymentNoteDestination:'travelvisa',...extra});
let acceptedCashRefs = new Set(), payerRefs = new Map();
const api=create({reconcileCardPurchases:()=>{const paymentAllocations = new Map([...payerRefs.keys()].map(ref=>[ref,{status:'reconciled'}])); paymentAllocations.payerRefFor=ref=>payerRefs.get(ref); return {acceptedCashRefs,paymentAllocations};},BILLS_ACCOUNT_ID:'bills',currentPeriodActualsPacket:o=>o.currentPeriodActuals,savingsDate:d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d),transactionCoverageStatus:p=>p?.transactionCoverage,pendingCoverageStatus:p=>p?.pendingCoverage,cardMoneyCents:t=>cents(t.amount),householdCashLocationId:t=>t.atlasAccountId,payingSidePayment:t=>t.cardPaymentNoteDestination?{cardId:t.cardPaymentNoteDestination,trust:'calculated'}:null,cardPaymentDestinationConflict:()=>false,skipSplitParent:()=>false,spendingCycle,addDays,obligationOccurrences:row=>row.competing?[{amount:10,date:'2027-01-10'}]:[{amount:50,date:'2026-12-31'}],savingsCents:cents,calendarBillSections:()=>({bills:[]})});
const fn=api.lateMinimumReserve, read='2027-01-08';
const p1=payment('one','2027-01-07',90),p2=payment('two',read,60);
function run(bills,tx=[p1,p2],competing=false,accepted=[],pairs=[]){
 acceptedCashRefs = new Set(accepted); payerRefs = new Map(pairs);
 const plan={obligations:bills.map(b=>({id:b.id,confidence:'confirmed',effect:'payment',payingAccount:'bills',debtId:'travelvisa'}))};
 if(competing)plan.obligations.push({id:'new',effect:'payment',payingAccount:'bills',debtId:'travelvisa',competing:true});
 const periodHistory=periods.slice(0,2).map(period=>({content:{kind:'closing',period,asOf:addDays(period.end,1),closingState:'complete-at-capture',publication:{bills:bills.filter(b=>b.date>=period.start&&b.date<=period.end),closeStackSurplus:{amount:500}}}}));
 const opts={periodHistory,currentPeriodActuals:{transactions:tx,transactionCoverage:'complete',pendingCoverage:'complete',cardMinimumOwnership:'available',transactionWindow:{complete:true,hasMore:false,truncated:false,startDate:periods[0].start,endDate:read}}};
 return [...fn(plan,opts,read).values()].map(parts=>parts.map(({id,cents})=>[id,cents]));
}
const a=due('a','2026-12-10',50),b=due('b','2026-12-31',80);
assert.deepEqual(run([a,b]),[[['a',5000],['b',4000]],[['b',4000]]]);
assert.deepEqual(run([{...a,date:b.date},b]),[[['b',8000],['a',1000]],[['a',4000]]]);
const small=payment('one','2027-01-07',30),rest=payment('two',read,120);
assert.deepEqual(run([{...a,date:b.date},b],[small,rest]),[[['b',3000]],[['b',5000],['a',5000]]]);
assert.deepEqual(run([{...a,planned:null,remaining:null,confidence:'unknown'},b]),[[['b',8000]]]);
assert.deepEqual(run([a,b],[p1,{...p1,id:'dup'},p2]),[]);
assert.deepEqual(run([a,b],[{...p1,cardPaymentNoteByAmount:true},p2]),[]);
assert.deepEqual(run([a,b],[p1,p2,payment('old','2026-12-10',50)]),[[['b',8000]]]);
assert.deepEqual(run([a,b],[p1,p2],true),[]);
assert.deepEqual(run([a,b],[{...p1,cardMinimumOwned:true},p2]),[]);
assert.deepEqual(run([a,b],[p1],false,[p1.coverageRef],[['invented-distinct-issuer',p1.coverageRef]]),[]);
assert.deepEqual(run([a,b],[p1],false,[p1.coverageRef]),[[['a',5000],['b',4000]]]);
assert.deepEqual(run([a,b],[p1],false,['invented-unrelated']),[[['a',5000],['b',4000]]]);
console.log('PASS accepted exact pair excluded, unrelated ref not excluded');
console.log('PASS oldest, largest simultaneous, split, unknown, duplicate, amount-only, old posted, competing new and explicit owned controls');
