'use strict';
// Invented household, daily December 30 through January 16, both native saver routes.
// Statement and reimbursement evidence is exact; no household input or external site.
// The primary pay received December 31 belongs to January 1, and the December 31 second pay arrives January 2.

const assert=require('node:assert/strict'),path=require('node:path');
process.env.REFRESH_HOUSEHOLD_START='2026-12-04';
const H=require('./lib/refresh-household/house'),{loadStackPage,stripMarkup}=require('./lib/budget-page-harness');
require('../scripts/scoped-card-admission');
const HRead=require('../scripts/period-history-read');
const root=path.join(__dirname,'..'),D='2026-12-18',E='2026-12-31',J='2027-01-01',JEND='2027-01-14',N='2027-01-15';
const B='chequing-a',W='chequing-b',L='heloc',C='travelvisa', S='savings';
const at=(d,h)=>Date.parse(d+'T00:00:00Z')+(h+8)*3600000, days=Array.from({length:18},(_,i)=>H.dstr(H.day('2026-12-30')+i));
const ID=structuredClone(H.identity);
ID.rules.find(r=>r.eventId==='payroll').earlyPayrollNote=true;
ID.rules=ID.rules.filter(r=>r.eventId!=='clinic'&&!['hydro','insurance','phone','internet','gym','mortgage-pay'].includes(r.eventId));
ID.rules.push({eventId:'amandaSalaryMonthEnd',direction:'credit',atlasAccountId:B,transactionKind:'transfer',settlesWhen:'near-scheduled-amount-and-payday',amountToleranceDollars:5,postingBusinessDays:3,counterpartExternalId:'invented-pay-source',salaryReceiptPayeePatterns:['Invented studio payroll']},{eventId:'phone',atlasAccountId:B,payeePattern:'Invented Phone Co',direction:'debit',lunchMoneyItemNames:['Invented Phone Co']});
const MAP=structuredClone(H.accountMap);
MAP.mappings.push({providerAccountId:'9901',atlasRole:'household-external',externalId:'invented-pay-source'});
const driver=require('./lib/refresh-household/driver')(root,{identity:ID});driver.setMap(MAP);
function canonical(){const data=H.canonical(),p=data.plan;
 p.income=[{...p.income[0],amount:2000},{id:'amandaSalaryMonthEnd',label:'Invented second pay',frequency:'monthly',day:31,firstDue:E,amount:500,confidence:'confirmed'}];
 p.bills=[{id:'phone',label:'Invented Phone Co',payee:'Invented Phone Co',amount:100,frequency:'once',date:'2026-12-24',confidence:'confirmed',payingAccount:B}];
 p.budget.categories=[{...p.budget.categories[0],plannedPayday:400}];
 p.obligations=[{id:'heloc-min',label:'Invented LOC minimum',debtId:L,effect:'payment',frequency:'once',date:'2026-12-30',amount:100,payingAccount:B,confidence:'confirmed',statementOccurrences:[{scheduledDate:'2026-12-30',dueDate:'2026-12-30',minimum:100,currency:'cad',confidence:'confirmed'}]},
 {id:'travelvisa-min',label:'Invented card minimum',debtId:C,effect:'payment',frequency:'once',date:E,amount:50,payingAccount:B,confidence:'confirmed',statementOccurrences:[{scheduledDate:E,dueDate:E,minimum:50,currency:'cad',confidence:'confirmed'}]}];
 p.commitments=[];return data;}
let k=970000;const row=(acct,date,cents,extra={})=>({id:++k,acct,date,cents,from:at(date,8),cat:'Groceries',payee:'Invented Grocer',...extra});
const main=(date,note)=>row(B,date,-200000,{cat:'Payroll',payee:'Invented Employer',...(note?{notes:'early pay for scheduled payday '+note}:{})});
const mask={ [B]:'4912',[W]:'5274', [S]:'8391'};
const loc='2026-12-30', posted='2027-01-02', prior='2026-12-04';
const rows=[main(prior),main(D),main(E,J),main(N),row(W,'2026-12-07',10000),row(W,'2026-12-21',20000),row(B,'2026-12-24',10000,{cat:'Phone',payee:'Invented Phone Co',notes:'bill paid: Invented Phone Co'}),
 // LOC paid from the Weekly account, Bills reimburses Weekly on the same day.
 row(W,loc,10000,{cat:'Transfer',payee:'LX321 TFR-TO ACCT',notes:'card payment: HELOC'}),
 row(L,loc,-10000,{cat:'Transfer',payee:'LX321 TFR-FR ACCT'}),
 row(B,loc,10000,{cat:'Transfer',payee:'QZ222 TFR-TO ACCT',plaid:'own-repay-a'}),
 row(W,loc,-10000,{cat:'Transfer',payee:'QZ222 TFR-FR ACCT',plaid:'own-repay-b'}),
 // Card issuer-minimum note names the exact old statement, listed pending Dec31, posted Jan2 with link.
 row(B,E,5000,{cat:'Credit Card Payment',payee:'TR124 TFR-TO C/C',notes:'card payment: Travel Visa\nminimum: TD Travel Visa, 2026-12-14 statement',pending:true,plaid:'min-hold',until:at(posted,8)}),
 row(B,posted,5000,{cat:'Credit Card Payment',payee:'TR124 TFR-TO C/C',notes:'card payment: Travel Visa\nminimum: TD Travel Visa, 2026-12-14 statement',plaid:'min-posted',pplaid:'min-hold'}),
 row(C,posted,-5000,{cat:'Transfer',payee:'PAYMENT - THANK YOU'}),
 // December 31 purchase late listed, and December secondary pay +2 calendar days.
 row(W,E,8000,{from:at(posted,8)}),row(B,posted,-50000,{cat:'Payroll',payee:'Invented studio payroll'}),
 row(W,'2027-01-04',12000)];
function state(day,h){const time=at(day,h)-60000,s=H.snapshot(rows,time);for(const a of s.accounts){const id=Object.keys(H.ACCT).find(key=>H.ACCT[key]===a.id);if(mask[id])a.mask=mask[id];}s.accounts.push({id:9901,name:'Invented pay source',display_name:'Invented pay source',type:'depository',subtype:'checking',currency:'cad',balance:'0',balance_last_update:H.iso(time),last_fetch:H.iso(time),plaid_last_successful_update:H.iso(time),status:'active'});return s;}
const span=(start,end)=>({start,end}),P=span(D,E),JAN=span(J,JEND),BEFORE=span(prior,'2026-12-17');
const args=(d,h=12)=>[canonical(),H.iso(at(d,h)),state(d,h)];
const histories=(s,start)=>s.rows.map(x=>JSON.parse(x.record).content).filter(x=>x.kind==='closing'&&x.period.start===start).map(x=>({amount:x.publication?.closeStackSurplus?.amount??null,asOf:x.asOf,state:x.closingState,complete:x.sourceCompleteness?.status,commit:x.engine?.commit}));
const dollars=html=>{const slab=html.match(/data-row="surplus"[^>]*>([\s\S]*?)<\/section>/)?.[1];if(!slab)return null;const cell=slab.match(/data-source="stackSummary\.surplus\.amount"[^>]*>([^<]*)</);return cell?.[1]??null;};
async function display(data,start){
 const page=await loadStackPage({data,periods:[]});assert.equal(page.status(),'rendered');assert.equal(page.selectPeriod(start),start);
 const v=page.context().recommendation.payPeriodViews.find(v=>v.start===start),s=v?.stackSummary?.surplus;
 return {amount:s?.amount??null,estimate:s?.planningEstimate?.amount??null,trust:s?.trust??null,terms:s?.terms??null,printed:dollars(page.blockHtml('waterfall')),income:v?.income?.map(x=>({id:x.id,date:x.date,actual:x.actual,amount:x.amount,remaining:x.remaining,status:x.status})),bills:v?.bills?.map(x=>({id:x.id,planned:x.planned,actual:x.actual,remaining:x.remaining,status:x.status})),saved:!!v?.capturedClose};
}
// Hand right before first actual native observation:
// Dec30/31 planned income2500 - bill100 - Budget400 - LOC100 - Card50 =1850.
// Jan1 old waiting on late pay/card: finished known spending 200 and still planned pay gives 2050 (2500−100−200−100−50); no save. That 50 is pending since Dec31 and held there, once (the one card rule, sentences 3 and 7): current 2000−400=1600, not 50 less again.
// Jan2 and later: old actual2500-100 - 280 - 100-50=1970; old archived once.
// New Jan1–14 income2000 (received Dec31 for Jan1), Budget400; the old 50 reserve and reimbursement are not another period's cost ->1600 after old min posts.
// Jan15 active2000-400=1600; January ended2000-120=1880.
const hand=d=>({old:d<=E?1850:d===J?2050:1970,active:d<=E?1850:1600,oldSave:d<posted?null:1970,janSave:d>=N?1880:null});
// Same real history reader used by the production page, including on timer-only capture.
async function readArchive(session,data,day){
 const reader=HRead.create({env:{ATLAS_PERIOD_HISTORY_CAPTURE:'on',ATLAS_PERIOD_HISTORY_DATABASE_URL:'invented-local-double'},openStore:session.open,clock:()=>at(day,12),log(){}});
 reader.withHistory(data);for(let i=0;i<50;i++)await new Promise(r=>setImmediate(r));
 return reader.withHistory(data);
}
(async()=>{await driver.ready;const refresh=driver.session(),timer=driver.session(),errors=[];
const expectedPrint=n=>'+$'+n.toLocaleString('en-US'), recordOf=(s,k)=>s.rows.filter(x=>{const c=JSON.parse(x.record).content;return c.kind==='closing'&&c.period.start===k;}).map(x=>x.record);
const remembered={};
 for(const s of [refresh,timer])await s.refresh(...args(prior),'ok',false);
 await refresh.refresh(...args(D),'ok',true);await timer.timed(...args(D,11),BEFORE);await timer.refresh(...args(D),'ok',false);
 for(const day of days){if(day===posted){refresh.restart();timer.restart();}
 const active=day<=E?D:day<N?J:N,close=day<=E?BEFORE:day<N?P:JAN;
 await timer.timed(...args(day,11),close);const t=await timer.refresh(...args(day,12),'ok',false);
 const r=await refresh.refresh(...args(day,13),'ok',true);
 const timerData=await readArchive(timer,t.data,day);
 let dr=await display(r.data,D),dt=await display(timerData,D);
 const ar=active===D?dr:await display(r.data,active),bt=active===D?dt:await display(timerData,active);
 const priorJan=day>=N?await display(r.data,J):null, timerJan=day>=N?await display(timerData,J):null;
 const h=hand(day);
 for(const [label,old,now,arch,jan] of [['refresh',dr,ar,refresh,priorJan],['timer',dt,bt,timer,timerJan]]){
   if(old.amount!==h.old||old.printed!==expectedPrint(h.old))errors.push(day+' '+label+' old '+old.amount+' / '+old.printed+' vs '+h.old);
   if(now.amount!==h.active||now.printed!==expectedPrint(h.active))errors.push(day+' '+label+' active '+now.amount+' / '+now.printed+' vs '+h.active);
   for(const [period,value,expectedDay] of [[D,h.oldSave,posted],[J,h.janSave,N]]){
     const actual=histories(arch,period), expected=value===null?[]:[value];
     if(JSON.stringify(actual.map(x=>x.amount))!==JSON.stringify(expected)||actual.some(x=>x.asOf!==expectedDay||x.state!=='complete-at-capture'||x.complete!=='complete'))errors.push(day+' '+label+' saved '+period+' '+JSON.stringify(actual)+' vs '+expected);
     const key=label+period, rec=recordOf(arch,period);if(rec.length){if(remembered[key]&&remembered[key]!==rec[0])errors.push(day+' '+label+' archive replaced '+period);remembered[key]=rec[0];}
   }
   if(day>=N&&(jan?.amount!==1880||jan?.printed!==expectedPrint(1880)))errors.push(day+' '+label+' January ended '+jan?.amount+' vs 1880');
 }

 console.log(JSON.stringify({day,hand:h,refresh:{old:dr,active:ar,oldSave:histories(refresh,D),janSave:histories(refresh,J),janPage:priorJan?.amount??null},timer:{old:dt,active:bt,oldSave:histories(timer,D),janSave:histories(timer,J),janPage:timerJan?.amount??null},timerNotes:timer.notes.slice(-1),restart:day===posted}));
 }
console.log(JSON.stringify({days:days.length,errors}));if(errors.length)process.exitCode=1;
})().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>driver.close());
