'use strict';
// Invented quarterly bill due December 17 (14 days before December 31), exact
// named recurring item and directed pending/posting replacement. Both native
// capture paths, production page scripts, no real household inputs.
const assert=require('node:assert/strict'),path=require('node:path');
process.env.REFRESH_HOUSEHOLD_START='2026-12-04';
require('./fixtures/quarterly-bill-hold-controls')();
const H=require('./lib/refresh-household/house');
const {loadStackPage}=require('./lib/budget-page-harness');
require('../scripts/scoped-card-admission');
const HRead=require('../scripts/period-history-read');
const root=path.join(__dirname,'..'), PRIOR='2026-12-04', DUE='2026-12-17', OLD='2026-12-18', LAST='2026-12-31', NEW='2027-01-01', NEXT='2027-01-15';
const B='chequing-a',W='chequing-b',C='travelvisa', ITEM=72991, BILL='quarter', NAME='Invented Quarterly Utility';
const at=(d,h)=>Date.parse(d+'T00:00:00Z')+(h+8)*3600000;
const add=(d,n)=>H.dstr(H.day(d)+n);
const payroll={eventId:'payroll',payeePattern:'Invented Employer',atlasAccountId:B,direction:'credit'};
const identity=acct=>({schema:'atlas-provider-transaction-identity/v1',billPaymentPayees:[],rules:[payroll,{eventId:BILL,atlasAccountId:acct,payeePattern:NAME,direction:'debit',lunchMoneyRecurringIds:[String(ITEM)],lunchMoneyItemNames:[NAME]}]});
const driver=require('./lib/refresh-household/driver')(root,{identity:identity(W),closeConnections:true});driver.setMap(H.accountMap);
function canonical(acct,due=DUE){ const data=H.canonical(),p=data.plan;
 p.income=[{...p.income[0],amount:2000}];p.bills=[{id:BILL,label:NAME,payee:NAME,frequency:'quarterly',day:+due.slice(-2),firstDue:due,anchor:due,amount:100,payingAccount:acct,jointCash:acct!==C,confidence:'confirmed'}];
 p.obligations=[];p.commitments=[];p.budget.categories=[{...p.budget.categories[0],plannedPayday:400}];return data; }
const span=(start,end)=>({start,end}),before=span(PRIOR,DUE),old=span(OLD,LAST),next=span(NEW,'2027-01-14');
const row=(id,acct,date,cents,more={})=>({id,acct,date,cents,from:at(date,8),cat:'Groceries',payee:'Invented Grocer',...more});
function fixtures(acct,lag,bankDate){const delivered=add(LAST,lag);return [
 ...[PRIOR,OLD,NEW,NEXT].map((date,i)=>row(970110+i,B,date,-200000,{cat:'Payroll',payee:'Invented Employer'})),
 row(970120,W,'2026-12-21',20000),
 row(970130,acct,LAST,10000,{cat:'Utilities',payee:NAME,notes:'bill paid: '+NAME,pending:true,plaid:'invented-quarter-hold',until:at(delivered,8),raw:{recurring_id:ITEM}}),
 row(970131,acct,bankDate,10000,{cat:'Utilities',payee:NAME,notes:'bill paid: '+NAME+'\nbill verified',plaid:'invented-quarter-posted',pplaid:'invented-quarter-hold',from:at(delivered,8),raw:{recurring_id:ITEM}})
 ];}
function state(rows,acct,day,h,due=DUE){const t=at(day,h)-60000,s=H.snapshot(rows,t),posted=s.vis.some(r=>r.id===970131);
 // The provider explicitly certifies the recurring item, date and posted row.
 // Until then the listed pending row is explicitly identified by both recurring ID and note.
 s.recurring=[{id:ITEM,description:NAME,status:'reviewed',overrides:{},created_by:1,created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z',source:'manual',transaction_criteria:{start_date:due,end_date:null,granularity:'month',quantity:3,anchor_date:due,payee:NAME,amount:'100.0000',to_base:100,currency:'cad',plaid_account_id:H.ACCT[acct],manual_account_id:null},matches:{request_start_date:PRIOR,request_end_date:add(day,31),expected_occurrence_dates:[due],found_transactions:posted?[{date:rows.find(row=>row.id===970131).date,transaction_id:970131}]:[],missing_transaction_dates:posted?[]:[due]}}];return s;}
const record=(s,start)=>s.rows.map(x=>JSON.parse(x.record).content).filter(x=>x.kind==='closing'&&x.period.start===start).map(x=>({amount:x.publication?.closeStackSurplus?.amount??null,asOf:x.asOf,state:x.closingState,complete:x.sourceCompleteness?.status,bills:x.publication?.bills?.filter(x=>x.id===BILL).map(x=>({date:x.date,actual:x.actual,remaining:x.remaining,status:x.status})),terms:x.publication?.closeStackSurplus?.terms}));
const recordBytes=(s,start)=>s.rows.filter(x=>{const c=JSON.parse(x.record).content;return c.kind==='closing'&&c.period.start===start;}).map(x=>x.record);
const dollars=html=>html.match(/data-row="surplus"[^>]*>([\s\S]*?)<\/section>/)?.[1]?.match(/data-source="stackSummary\.surplus\.amount"[^>]*>([^<]*)</)?.[1]??null;
async function display(data,start){const page=await loadStackPage({data,periods:[]});assert.equal(page.status(),'rendered');assert.equal(page.selectPeriod(start),start);const v=page.context().recommendation.payPeriodViews.find(v=>v.start===start),s=v?.stackSummary?.surplus;return {amount:s?.amount??null,printed:dollars(page.blockHtml('waterfall')),trust:s?.trust??null,terms:s?.terms??null,card:v?.stackSummary?.credit?.lines?.find(l=>l.id===C)?.creditRow??null,bills:v?.bills?.filter(x=>x.id===BILL).map(x=>({date:x.date,planned:x.planned,actual:x.actual,remaining:x.remaining,status:x.status})),saved:!!v?.capturedClose};}
async function archive(session,data,day){const reader=HRead.create({env:{ATLAS_PERIOD_HISTORY_CAPTURE:'on',ATLAS_PERIOD_HISTORY_DATABASE_URL:'invented-local-double'},openStore:session.open,clock:()=>at(day,12),log(){}});reader.withHistory(data);for(let i=0;i<50;i++)await new Promise(r=>setImmediate(r));return reader.withHistory(data);}
// If the due date is in the previous period, the immutable earlier close already reserves 100; there must be no second charge.
const hand=(day,due)=>({prior:due===DUE?1900:2000,old:(day===LAST?1600:1800)-(due===DUE?0:100),new:day===NEXT?2000:1600});
async function play(acct,lag,dated,due=DUE){driver.setIdentity(identity(acct));const delivered=add(LAST,lag),bankDate=dated==='old'?LAST:delivered,rows=fixtures(acct,lag,bankDate),args=(d,h)=>[canonical(acct,due),H.iso(at(d,h)),state(rows,acct,d,h,due)], rr=driver.session(),tt=driver.session(),key=[acct,lag,dated,due].join('/'), remembered={};
 for(const s of [rr,tt]){await s.refresh(...args(PRIOR,12),'ok',false);await s.refresh(...args(DUE,12),'ok',false);}
 await rr.refresh(...args(OLD,13),'ok',true);await tt.timed(...args(OLD,11),before);await tt.refresh(...args(OLD,12),'ok',false);
 const days=[LAST,...Array.from({length:7},(_,i)=>add(NEW,i)),NEXT];
 let skipToNext=false;for(const day of days){if(skipToNext&&day!==NEXT)continue;const period=day===LAST?before:day===NEXT?next:old;await tt.timed(...args(day,11),period);const t=await tt.refresh(...args(day,12),'ok',false),r=await rr.refresh(...args(day,13),'ok',true),td=await archive(tt,t.data,day);
 const out={world:key,day,delivered,bankDate,hand:hand(day,due),refresh:{prior:await display(r.data,PRIOR),old:await display(r.data,OLD),new:await display(r.data,NEW)},timer:{prior:await display(td,PRIOR),old:await display(td,OLD),new:await display(td,NEW)},archives:{}};
 for(const [lab,s] of [['refresh',rr],['timer',tt]]){out.archives[lab]={prior:record(s,PRIOR),old:record(s,OLD),new:record(s,NEW)};for(const st of [PRIOR,OLD,NEW]){const bytes=recordBytes(s,st);if(bytes.length){if(remembered[lab+st]&&remembered[lab+st]!==bytes[0])throw Error('archive changed '+key+' '+lab+st);remembered[lab+st]=bytes[0];}}}
 const a=r.data.liveOverlay?.currentPeriodActuals;out.evidence={represented:a?.representedActuals?.filter(x=>x.id===BILL),keys:Object.keys(a||{}),pending:a?.pendingBillPayments?.filter(x=>x.id===BILL),transactions:a?.transactions?.filter(x=>x.amount===100).map(x=>({date:x.date,amount:x.amount,pending:x.pending,accountId:x.atlasAccountId,kindHint:x.kindHint,representedBill:x.representedBill,pendingBillLink:x.pendingBillLink,pendingMatchingCardPaidBill:x.pendingMatchingCardPaidBill,nearDueBillCandidate:x.nearDueBillCandidate,pendingTreatment:x.pendingTreatment,linkedBillMisfit:x.linkedBillMisfit,billVerifiedNote:x.billVerifiedNote,coverageRef:x.coverageRef}))};// The pending estimate may retain an extra hold until the bill is posted.
 // Neither route is permitted to complete the period on pending evidence alone.
 for(const lab of ['refresh','timer']){
   const view=out[lab], saved=out.archives[lab];
   const label=key+' '+day+' '+lab;
   const oldExpected=day===LAST?out.hand.old:day<delivered
     ?out.hand.old-(due!==DUE&&acct===C?200:100):out.hand.old;
   assert.equal(view.prior.amount,out.hand.prior,label+' prior reserve');
   assert.equal(view.old.amount,oldExpected,label+' old displayed amount');
   assert.equal(view.old.printed,'+$'+oldExpected.toLocaleString('en-US'),label+' native rendered old amount');
   assert.equal(view.new.amount,out.hand.new,label+' no next-period second deduction');
   assert.equal(saved.prior.length,1,label+' immutable prior capture');
   assert.equal(saved.prior[0].amount,out.hand.prior,label+' prior saved reserve');
   assert.equal(saved.old.length,day>=delivered?1:0,label+' exactly one completed old save');
   if(day>=delivered){
     assert.equal(saved.old[0].amount,out.hand.old,label+' old saved amount');
     assert.equal(saved.old[0].state,'complete-at-capture',label+' completed close');
     assert.equal(saved.old[0].asOf,delivered,label+' actual complete observation');
     if(due!==DUE) assert.deepEqual(saved.old[0].bills,[{date:due,actual:100,remaining:0,status:'PAID'}],label+' old occurrence once');
     else assert.deepEqual(saved.old[0].bills,[],label+' no duplicate old occurrence');
   }
   if(day===NEXT){assert.equal(saved.new.length,1,label+' next saved once');assert.equal(saved.new[0].amount,2000,label+' next saved intact');}
 }
 if(day>=delivered){
   assert.equal(out.evidence.represented?.length,1,key+' one represented occurrence');
   const tie=out.evidence.represented[0];
   assert.equal(tie.actual,100);assert.equal(tie.date,due);assert.equal(tie.postedOn,bankDate);
   assert.equal(tie.paidTie,true);assert.equal(tie.occurrenceLink,'provider-matched');
   const actual=out.evidence.transactions.find(tx=>tx.representedBill);
   assert.equal(actual?.date,bankDate,key+' bank date preserved');
   assert.equal(actual?.accountId,acct,key+' bank account preserved');
 }
 console.log(JSON.stringify({world:key,day,old:out['refresh'].old.amount,timerOld:out.timer.old.amount,prior:out.hand.prior,next:out.hand.new}));if(day>=add(delivered,1)&&day<NEXT&&record(rr,OLD).length&&record(tt,OLD).length)skipToNext=true;
 }
}
(async()=>{await driver.ready;for(const acct of [W,C])for(const lag of [1,3])for(const date of ['old','new']){const key=[acct,lag,date].join('/');if(process.argv[2]&&!key.includes(process.argv[2]))continue;await play(acct,lag,date,process.argv[3]||DUE);} if(!process.argv[2])for(const acct of [W,C])await play(acct,3,'new',OLD); })().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>driver.close());
