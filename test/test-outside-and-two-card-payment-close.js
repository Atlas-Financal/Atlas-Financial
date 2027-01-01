'use strict';
// Invented 1000 income minus 200 actual groceries = December close 800.
// A 300 outgoing own-account move, external receiving -300, two upcoming
// bill debits 120/80; or two separate card payments 100/80 and a bill120.
// All are observed pending Dec31–Jan4. Missing first Jan5, then five
// delivered days. Both independent real saver paths append on Jan10.
const assert=require('node:assert/strict'),path=require('node:path');
process.env.REFRESH_HOUSEHOLD_START='2026-12-04';
const root=path.join(__dirname,'..'),H=require(root+'/test/lib/refresh-household/house');
const at=(d,h)=>Date.parse(d+'T00:00:00Z')+(h+8)*3600000;
const modes=['outside','cards-gone','cards-posted','cards-old-gone','cards-old-posted','cards-old-linked'];
if (!process.argv[2]) {
  for (const name of modes) {
    const run=require('node:child_process').spawnSync(process.execPath,[__filename,name],{stdio:'inherit'});
    if(run.status!==0) process.exit(run.status||1);
  }
  process.exit(0);
}
const mode=process.argv[2],outside=mode==='outside',oldDue=mode.includes('old'),linked=mode.endsWith('linked'),posted=mode.endsWith('posted')||linked;
assert.ok(modes.includes(mode));
const identity=structuredClone(H.identity);
identity.rules.find(r=>r.eventId==='phone').lunchMoneyItemNames=['Invented Phone Co'];
identity.rules.find(r=>r.eventId==='internet').lunchMoneyItemNames=['Invented Internet Co'];
const accountMap=structuredClone(H.accountMap);
if(outside)accountMap.mappings.push({providerAccountId:'9901',atlasRole:'household-external',externalId:'invented-outside'});
const driver=require(root+'/test/lib/refresh-household/driver')(root,{identity});driver.setMap(accountMap);
const P={start:'2026-12-18',end:'2026-12-31'},B={start:'2026-12-04',end:'2026-12-17'};
const due=oldDue?P.end:'2027-01-05';
function canonical(){const d=H.canonical(),p=d.plan;p.income=[{...p.income[0],amount:1000}];p.budget.categories=p.budget.categories.slice(0,2).map((r,i)=>({...r,plannedPayday:i?60:200}));p.bills=[{id:'phone',label:'Invented Phone Co',payee:'Invented Phone Co',frequency:'once',date:due,amount:120,confidence:'confirmed',payingAccount:'chequing-a'},...(outside?[{id:'internet',label:'Invented Internet Co',payee:'Invented Internet Co',frequency:'once',date:due,amount:80,confidence:'confirmed',payingAccount:'chequing-a'}]:[])];p.obligations=outside?[]:[{id:'travelvisa-min',label:'Travel Visa minimum',debtId:'travelvisa',effect:'payment',frequency:oldDue?'monthly':'once',...(oldDue?{day:31}:{date:due}),amount:100,confidence:'confirmed',payingAccount:'chequing-a'},{id:'cashback-min',label:'Cashback minimum',debtId:'cashback',effect:'payment',frequency:oldDue?'monthly':'once',...(oldDue?{day:31}:{date:due}),amount:80,confidence:'confirmed',payingAccount:'chequing-a'}];if(oldDue&&!outside)for(const o of p.obligations)o.statementOccurrences=[{scheduledDate:due,dueDate:due,minimum:o.amount,currency:'cad',confidence:'confirmed'}];return d;}
let n=950000;function row(acct,date,cents,more={}){return {id:++n,acct,date,cents,from:at(date,7),cat:'Groceries',payee:'Invented Grocer',...more};}
const rows=[...['2026-12-04','2026-12-18','2027-01-01','2027-01-15'].map(d=>row('chequing-a',d,-100000,{cat:'Payroll',payee:'Invented Employer'})),row('chequing-b','2026-12-07',10000),row('chequing-b','2026-12-21',20000),row('chequing-b','2027-01-04',20000)];
const fields=[{amount:12000,cat:'Phone',payee:'Invented Phone Co',notes:'bill paid: Invented Phone Co'},...(outside?[{amount:8000,cat:'Internet',payee:'Invented Internet Co',notes:'bill paid: Invented Internet Co'},{amount:30000,cat:'Transfer',payee:'TRANSFER TO MY OWN ACCOUNT',notes:'own transfer'}]:[{amount:10000,cat:'Credit Card Payment',payee:'TFR-TO C/C',notes:'card payment: Travel Visa',card:'travelvisa'},{amount:8000,cat:'Credit Card Payment',payee:'TFR-TO C/C',notes:'card payment: TD Cash Back Visa',card:'cashback'}])];
for(const v of fields){const {amount,card,...rest}=v,pendingPlaid='invented-'+n;rows.push(row('chequing-a',P.end,amount,{...rest,pending:true,from:at(P.end,8),until:at('2027-01-05',0),plaid:pendingPlaid}));if(posted) {rows.push(row('chequing-a','2027-01-05',amount,{...rest,plaid:'new-'+n,...(linked?{pplaid:pendingPlaid}:{})}));if(card)rows.push(row(card,'2027-01-05',-amount,{cat:'Credit Card Payment',payee:'PAYMENT - THANK YOU'}));}}
function shot(day,hour){const s=H.snapshot(rows,at(day,hour)-60000);if(outside){s.accounts.push({id:9901,name:'Invented outside own account',display_name:'Invented outside own account',institution_name:'Invented Bank',type:'depository',subtype:'checking',currency:'cad',balance:'0',status:'active'});if(day>=P.end&&day<'2027-01-05')s.transactions.push({id:999991,date:P.end,amount:'-300.0000',currency:'cad',payee:'TRANSFER FROM MY OWN ACCOUNT',original_name:'TRANSFER FROM MY OWN ACCOUNT',notes:'own transfer',category_id:H.CATS.Transfer,plaid_account_id:9901,is_pending:true,status:'pending',tag_ids:[],plaid_metadata:{transaction_id:'invented-outside-pending',pending:true}});}return s;}
const step=(day,hour)=>[canonical(),H.iso(at(day,hour)),shot(day,hour)];
function records(s,period=P){return s.rows.map(x=>JSON.parse(x.record).content).filter(x=>x.kind==='closing'&&x.period.start===period.start).map(x=>({amount:x.publication.closeStackSurplus?.amount,state:x.closingState,asOf:x.asOf,source:x.sourceCompleteness??x.completeness,bills:x.publication.bills?.map(r=>({id:r.id,actual:r.actual,planned:r.planned,remaining:r.remaining,status:r.status,settlement:r.settlement})),
progress:x.publication.budgetProgress?.bills?.actual}));}
function view(d){const v=driver.advise(d).payPeriodViews.find(v=>v.start===P.start);return {amount:v?.stackSummary?.surplus?.amount??null,basis:v?.stackSummary?.surplus?.basis,terms:v?.stackSummary?.surplus?.terms};}
function packet(d){const p=d.liveOverlay?.currentPeriodActuals;return {pending:(p?.transactions||[]).filter(r=>r.pending===true).map(r=>({amount:r.amount,role:r.accountRole,account:r.atlasAccountId??null,date:r.date,ref:!!r.coverageRef})),sync:(p?.syncEvidence||[]).map(r=>({id:r.id,role:r.role,day:r.transactionSyncDay})),represented:(p?.representedActuals||[]).map(r=>({id:r.id,date:r.date,amount:r.actual,pending:r.pending}))};}
async function play(){await driver.ready;const [p,t]=[driver.session(),driver.session()];await p.refresh(...step(B.end,12),'ok',false);await t.refresh(...step(B.end,12),'ok',false);await p.refresh(...step(P.start,13));await t.timed(...step(P.start,12),B);
const first=await p.refresh(...step(P.end,12),'ok',false);await t.refresh(...step(P.end,12),'ok',false);
const firstPacket=packet(first.data);assert.equal(firstPacket.pending.length,outside?4:3);
assert.deepEqual(firstPacket.pending.map(x=>x.amount).sort((a,b)=>a-b),outside?[-300,80,120,300]:[80,100,120]);
if(outside){assert.ok(firstPacket.pending.some(x=>x.amount===-300&&x.role==='household-external'&&x.account===null&&x.ref));assert.ok(!firstPacket.sync.some(x=>x.role==='household-external'));}
assert.equal(records(p,B)[0]?.amount,900);
console.log(JSON.stringify({mode,day:P.end,page:view(first.data),packet:firstPacket,prior:records(p,B)}));
let result;
for(let i=1;i<=11;i++){const day='2027-01-'+String(i).padStart(2,'0');const timer=await t.timed(...step(day,11),P);await t.refresh(...step(day,12),'ok',false);const press=await p.refresh(...step(day,13));
result={mode,day,timer,notes:t.notes.slice(-1),refresh:press.cap,page:view(press.data),timerSaved:records(t),refSaved:records(p),packet:packet(press.data),currentBills:driver.advise(press.data).payPeriodViews.find(v=>v.role==='active')?.bills?.map(r=>({id:r.id,remaining:r.remaining,planned:r.planned})),
minimums:driver.F.cardMinimumState(press.data.plan,driver.F.budgetAsOf(press.data),driver.F.budgetRecommendInputs(press.data)).payments.map(r=>({id:r.id,date:r.cashSentOn,paid:r.cashPaid,issuer:r.issuerMinimumStatus}))};
console.log(JSON.stringify(result));if(i<(linked?5:10)){assert.deepEqual(result.timerSaved,[]);assert.deepEqual(result.refSaved,[]);}if(result.timerSaved.length&&result.refSaved.length)break;
}
console.log(JSON.stringify({final:result}));assert.equal(result.timerSaved.length,1);assert.equal(result.refSaved.length,1);
// One card rule (RULE.md 7), cards-old-gone: 800 - the bill of 120 = 680; the 180 nobody paid goes on once (its carried rows below).
const close=mode==='cards-old-gone'?680:oldDue?500:800;assert.equal(result.timerSaved[0].amount,close);assert.equal(result.refSaved[0].amount,close);
for(const close of [...result.timerSaved,...result.refSaved]){assert.equal(close.state,'complete-at-capture');assert.equal(close.asOf,linked?'2027-01-05':'2027-01-10');assert.deepEqual(close.source,{status:'complete',reasons:[]});if(oldDue){assert.equal(close.bills.length,3);assert.ok(close.bills.every(row=>row.status!=='PAID'&&row.remaining===row.planned));}}
assert.equal(result.day,linked?'2027-01-05':'2027-01-10');
if(oldDue){
 const carried=result.currentBills.filter(r=>r.id.includes('#carried@'));
 if(!posted)assert.deepEqual(carried.map(r=>[r.id,r.remaining]).sort(),[['cashback-min#carried@2026-12-31',80],['travelvisa-min#carried@2026-12-31',100]]);
 else {assert.deepEqual(carried,[]);assert.deepEqual(result.minimums.filter(r=>r.date==='2027-01-05').map(r=>[r.id,r.paid,r.issuer]).sort(),[['cashback-min',80,'satisfied'],['travelvisa-min',100,'satisfied']]);}
}
console.log('PASS '+mode);}
play().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>driver.close());
