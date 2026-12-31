'use strict';
// Invented pay 1000, Budget200; old distinct minima50+80 on one card.
// Later 90 and60 total150; same old reserve can offset only130 once;
// final current 780 if exact old evidence qualifies. Intermediate ordering
// is observable only where the native occurrence rows expose it.
const assert=require('node:assert/strict'),path=require('node:path');
process.env.REFRESH_HOUSEHOLD_START='2026-12-04';
const {H,identity}=require('./lib/refresh-household/scenario'),driver=require('./lib/refresh-household/driver')(path.join(__dirname,'..'),{identity});driver.setMap(H.accountMap);
const mode='oldest',same=false;
const A={start:'2026-12-04',end:'2026-12-17'},B={start:'2026-12-18',end:'2026-12-31'},C={start:'2027-01-01',end:'2027-01-14'},at=(d,h=12)=>Date.parse(d+'T00:00:00-08:00')+h*3600000;
let n=980000;const row=(acct,date,cents,more={})=>({id:++n,acct,date,cents,from:at(date,8),cat:'Groceries',payee:'Invented Grocer',...more});
const rows=[A.start,B.start,C.start,'2027-01-15'].flatMap(d=>[row('chequing-a',d,-100000,{cat:'Payroll',payee:'Invented Employer'}),row('chequing-b',d,20000)]);
for(const [date,cents] of [['2027-01-05',9000],['2027-01-06',6000]])rows.push(row('chequing-a',date,cents,{cat:'Credit Card Payment',payee:'TR999 TFR-TO C/C',notes:'card payment: Travel Visa'}));
function canonical(){const d=H.canonical(),p=d.plan;p.income=[{...p.income[0],amount:1000}];p.bills=[];p.commitments=[];p.budget.categories=[{...p.budget.categories[0],plannedPayday:200}];p.savingsEarmarks.pools[0].goalRefs=[];
p.obligations=[{id:'travelvisa-unknown-min',label:'Travel Visa minimum',debtId:'travelvisa',effect:'payment',frequency:'once',date:B.end,amount:null,confidence:'unknown',payingAccount:'chequing-a'}];return d;}
const args=(date,h)=>[canonical(),H.iso(at(date,h)),H.snapshot(rows,at(date,h)-60000)];
const minrows=x=>(x?.bills||[]).filter(z=>z.id?.includes('travelvisa')).map(z=>({id:z.id,date:z.date,planned:z.planned,actual:z.actual,remaining:z.remaining,status:z.status,settlement:z.settlement,cashPaid:z.cashPaid}));
const closes=s=>s.rows.map(x=>JSON.parse(x.record).content).filter(x=>x.kind==='closing'&&[A.start,B.start].includes(x.period.start)).map(x=>({period:x.period.start,amount:x.publication.closeStackSurplus?.amount,rows:minrows(x.publication)}));
function page(data){const a=driver.advise(data),active=a.payPeriodViews.find(x=>x.role==='active');return {old: [A,B].map(p=>{const x=a.payPeriodViews.find(v=>v.start===p.start);return {amount:x?.stackSummary?.surplus?.amount,rows:minrows(x)}}),current:active?.stackSummary?.surplus,rows:minrows(active),line:active?.stackSummary?.credit?.lines?.filter(x=>x.id==='travelvisa').map(x=>({deduction:x.deduction,minimum:x.minimum,minimumPaid:x.minimumPaid,minimumRemainder:x.minimumRemainder,paidToward:x.paidToward})),balance:active?.predictedEndingBalanceTerms};}
(async()=>{await driver.ready;const [r,t]=[driver.session(),driver.session()];for(const s of [r,t])await s.refresh(...args(A.start,12),'ok',false);for(const date of [A.end,B.start,B.end,C.start,'2027-01-05','2027-01-06','2027-01-07']){
 const target=date<C.start?A:B;await t.timed(...args(date,11),target);const y=await t.refresh(...args(date,12),'ok',false),x=await r.refresh(...args(date,13));const p=page(x.data),q=page(y.data);console.log('MIN',date,JSON.stringify({press:p,timer:q,pressClose:closes(r),timerClose:closes(t)}));if(date>='2027-01-05'){const hand=date==='2027-01-05'?710:650;assert.equal(p.current.amount,hand);assert.equal(q.current.amount,hand);}}
driver.close();})().catch(e=>{console.error(e.stack);driver.close();process.exitCode=1;});
