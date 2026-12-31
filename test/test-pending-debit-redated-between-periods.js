'use strict';
// One native pending cash debit is redated into the next cycle; both savers still wait, but only its currently dated period holds the cash.
const assert=require('node:assert/strict'),path=require('node:path');
process.env.REFRESH_HOUSEHOLD_START='2026-12-04';
const { H,identity }=require('./lib/refresh-household/scenario'),driver=require('./lib/refresh-household/driver')(path.join(__dirname,'..'),{identity});
driver.setMap(H.accountMap);
const at=(d,h=12)=>Date.parse(d+'T00:00:00Z')+(h+8)*3600000,A={start:'2026-12-18',end:'2026-12-31'},B={start:'2027-01-01',end:'2027-01-14'},C={start:'2027-01-15',end:'2027-01-28'};
let i=900000;const row=(acct,date,cents,more={})=>({id:++i,acct,date,cents,from:at(date,8),cat:'Groceries',payee:'Invented Grocer',...more});
const rows=['2026-12-04',A.start,B.start,C.start].flatMap(d=>[row('chequing-a',d,-100000,{cat:'Payroll',payee:'Invented Employer'}),row('chequing-b',d,15000)]);
const moved=at('2027-01-10',8);
rows.push(row('chequing-b',A.end,4000,{id:990001,pending:true,plaid:'invented-stable',until:moved}),row('chequing-b','2027-01-10',4000,{id:990001,pending:true,plaid:'invented-stable',from:moved}));
function canonical(){const d=H.canonical(),p=d.plan;p.income=[{...p.income[0],amount:1000}];p.bills=[];p.obligations=[];p.commitments=[];p.budget.categories=[{...p.budget.categories[0],plannedPayday:150}];p.savingsEarmarks.pools[0].goalRefs=[];return d;}
const args=(date,h=12)=>[canonical(),H.iso(at(date,h)),H.snapshot(rows,at(date,h)-60000)];
(async()=>{await driver.ready;const [r,t]=[driver.session(),driver.session()];await r.refresh(...args('2026-12-17'),'ok',false);await t.refresh(...args('2026-12-17'),'ok',false);
let firstRef;for(const date of [A.start,A.end,B.start,'2027-01-04','2027-01-10',B.end,C.start,'2027-01-17']){
 const timer=await t.timed(...args(date,11),date<C.start?A:B);const x=await r.refresh(...args(date,13)),y=await t.refresh(...args(date,12),'ok',false);
 function summarize(data){const advice=driver.advise(data),p=data.liveOverlay?.currentPeriodActuals,old=[A,B,C].map(per=>advice.payPeriodViews.find(v=>v.start===per.start)?.stackSummary?.surplus?.amount??null);
 const pending=p?.transactions?.filter(z=>z.pending&&z.amount===40)||[];
 return {old,waiting:data.liveOverlay?.closedPeriods?.waitingPaymentFigures?.map(z=>({end:z.end,amount:z.amount,terms:z.terms})),pending:pending.map(z=>({date:z.date,amount:z.amount,hasRef:!!z.coverageRef})),ref:pending[0]?.coverageRef};
 }
 const a=summarize(x.data),b=summarize(y.data);const refEqual=a.ref===b.ref;if(a.ref&&!firstRef)firstRef=a.ref;const sameAsOriginal=a.ref?firstRef===a.ref:null;delete a.ref;delete b.ref;
 const closePeriods=session=>session.rows.map(x=>JSON.parse(x.record).content).filter(x=>x.kind==='closing'&&[A.start,B.start].includes(x.period.start));
 const expected=date===A.start?[850,850,null]:date===A.end?[810,850,null]:date<'2027-01-10'?[810,850,850]:[850,810,850];
 console.log('MOVE',date,JSON.stringify({refresh:a,timer:b,refEqual,sameAsOriginal,archives:{refresh:closePeriods(r).length,timer:closePeriods(t).length}}));
 assert.deepEqual(a.old,expected,date+' refresh one pending debit belongs to its currently dated period once');
 assert.deepEqual(b.old,expected,date+' timer one pending debit belongs to its currently dated period once');
 assert.deepEqual(closePeriods(r),[],date+' no old archive while the one row is still listed');
 assert.deepEqual(closePeriods(t),[],date+' no timer old archive while the one row is still listed');
 if(date>=A.end)assert.equal(sameAsOriginal,true,date+' same native pending ref despite the moved date');
 if(date>=B.start){const wanted=date<'2027-01-10'?[[A.end,810]]:date<C.start?[[A.end,850]]:[[B.end,810],[A.end,850]];
  for(const x of [a,b])assert.deepEqual((x.waiting||[]).map(z=>[z.end,z.amount]),wanted,date+' current dated payment held once in waiting figures');}
}
driver.close();})().catch(e=>{console.error(e.stack);driver.close();process.exitCode=1;});
