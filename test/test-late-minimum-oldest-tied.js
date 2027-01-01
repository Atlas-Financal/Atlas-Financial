'use strict';
// Invented pay 1000, Budget200; old distinct minima50+80 on one card.
// Later 90 and60 total150; same old reserve can offset only130 once;
// final current 780 if exact old evidence qualifies. Intermediate ordering
// is observable only where the native occurrence rows expose it.
const assert=require('node:assert/strict'),path=require('node:path');
process.env.REFRESH_HOUSEHOLD_START='2026-12-04';
const {H,identity}=require('./lib/refresh-household/scenario'),driver=require('./lib/refresh-household/driver')(path.join(__dirname,'..'),{identity});driver.setMap(H.accountMap);
if(!process.argv[2]){for(const mode of ['oldest','tie']){const run=require('node:child_process').spawnSync(process.execPath,[__filename,mode],{stdio:'inherit'});if(run.status!==0)process.exit(run.status||1);}process.exit(0);}
const mode=process.argv[2],same=mode==='tie';assert.ok(['oldest','tie'].includes(mode));
const A={start:'2026-12-04',end:'2026-12-17'},B={start:'2026-12-18',end:'2026-12-31'},C={start:'2027-01-01',end:'2027-01-14'},at=(d,h=12)=>Date.parse(d+'T00:00:00-08:00')+h*3600000;
let n=980000;const row=(acct,date,cents,more={})=>({id:++n,acct,date,cents,from:at(date,8),cat:'Groceries',payee:'Invented Grocer',...more});
const rows=[A.start,B.start,C.start,'2027-01-15'].flatMap(d=>[row('chequing-a',d,-100000,{cat:'Payroll',payee:'Invented Employer'}),row('chequing-b',d,20000)]);
for(const [date,cents] of [['2027-01-07',9000],['2027-01-08',6000]])rows.push(row('chequing-a',date,cents,{cat:'Credit Card Payment',payee:'TR999 TFR-TO C/C',notes:'card payment: Travel Visa'}));
for(const [due,amount] of [[same?B.end:'2026-12-10',5000],[B.end,8000]]){
 const last=due===B.end?B.end:A.end, until=due===B.end?C.start:B.start;
 rows.push(row('chequing-a',due,amount,{cat:'Credit Card Payment',payee:'TR998 TFR-TO C/C',notes:'card payment: Travel Visa',pending:true,plaid:'invented-pending-'+n,from:at(last,8),until:at(until,0)}));
}
function canonical(){const d=H.canonical(),p=d.plan;p.income=[{...p.income[0],amount:1000}];p.bills=[];p.commitments=[];p.budget.categories=[{...p.budget.categories[0],plannedPayday:200}];p.savingsEarmarks.pools[0].goalRefs=[];
p.obligations=[['travelvisa-first-min',same?B.end:'2026-12-10',50],['travelvisa-second-min',B.end,80]].map(([id,due,amount])=>({id,label:'Travel Visa minimum',debtId:'travelvisa',effect:'payment',frequency:'once',date:due,amount,confidence:'confirmed',payingAccount:'chequing-a',statementOccurrences:[{scheduledDate:due,dueDate:due,minimum:amount,currency:'cad',confidence:'confirmed'}]}));return d;}
const args=(date,h)=>[canonical(),H.iso(at(date,h)),H.snapshot(rows,at(date,h)-60000)];
const minrows=x=>(x?.bills||[]).filter(z=>z.id?.includes('travelvisa')).map(z=>({id:z.id,date:z.date,planned:z.planned,actual:z.actual,remaining:z.remaining,status:z.status,settlement:z.settlement,cashPaid:z.cashPaid}));
const closes=s=>s.rows.map(x=>JSON.parse(x.record).content).filter(x=>x.kind==='closing'&&[A.start,B.start].includes(x.period.start)).map(x=>({period:x.period.start,amount:x.publication.closeStackSurplus?.amount,rows:minrows(x.publication)}));
function page(data){const a=driver.advise(data),active=a.payPeriodViews.find(x=>x.role==='active');return {old: [A,B].map(p=>{const x=a.payPeriodViews.find(v=>v.start===p.start);return {amount:x?.stackSummary?.surplus?.amount,rows:minrows(x)}}),current:active?.stackSummary?.surplus,rows:minrows(active),line:active?.stackSummary?.credit?.lines?.filter(x=>x.id==='travelvisa').map(x=>({deduction:x.deduction,minimum:x.minimum,minimumPaid:x.minimumPaid,minimumRemainder:x.minimumRemainder,paidToward:x.paidToward})),balance:active?.predictedEndingBalanceTerms};}
(async()=>{await driver.ready;const [r,t]=[driver.session(),driver.session()];for(const s of [r,t])await s.refresh(...args(A.start,12),'ok',false);for(const date of [A.end,B.start,'2026-12-19','2026-12-20','2026-12-21','2026-12-22','2026-12-23',B.end,C.start,'2027-01-02','2027-01-03','2027-01-04','2027-01-05','2027-01-06','2027-01-07','2027-01-08','2027-01-09']){
 const target=date<C.start?A:B;await t.timed(...args(date,11),target);const y=await t.refresh(...args(date,12),'ok',false),x=await r.refresh(...args(date,13));const p=page(x.data),q=page(y.data),a=closes(r),b=closes(t);console.log('MIN',date,JSON.stringify({press:p,timer:q,pressClose:a,timerClose:b}));
 if(date>='2027-01-06'){
  // One card rule (RULE.md 7): a finished period holds nothing, so both keep 800. In all 2,400 - 150 = 2,250 = 800 + 800 + 650.
  const expected=same?[[A.start,800,[]],[B.start,800,[50,80]]]:[[A.start,800,[50]],[B.start,800,[80]]];
  for(const rows of [a,b]){
   assert.deepEqual(rows.map(z=>[z.period,z.amount,z.rows.map(v=>v.remaining)]),expected,mode+' two old complete unpaid records stay fixed');
   for(const z of rows.flatMap(v=>v.rows)){assert.equal(z.actual,null);assert.equal(z.status,'planned');assert.equal(z.settlement,'unverified');}
  }
 }
 if(date==='2027-01-07'){assert.ok(Number.isFinite(p.current.amount));assert.ok(Number.isFinite(q.current.amount));}
 if(date>='2027-01-08'){assert.equal(p.current.amount,650,mode+' the 150 that left, once: 800 - 150');assert.equal(q.current.amount,650);}}
driver.close();})().catch(e=>{console.error(e.stack);driver.close();process.exitCode=1;});
