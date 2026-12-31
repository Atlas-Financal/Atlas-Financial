'use strict';
// Invented Dec/Jan: 1,000 pay, 260 planned (200 groceries,60 restaurants), 200 actual.
// Prior Dec4–17 actual100 => 900 close, Dec18–31 ordinary final800 and running740.
// Jan2 card minimum25, Jan4 planned loan75, Jan5 bill50, with early Dec31 pending
// debits. A January successor is January's cash; December final is 800, not 650.
// No canonical successor: a removed hold waits five distinct delivered days.
const assert=require('node:assert/strict'),path=require('node:path');
process.env.REFRESH_HOUSEHOLD_START='2026-12-04';
const H=require('./lib/refresh-household/house'),F=require('../public/forecast');
const at=(date,h)=>Date.parse(date+'T00:00:00Z')+(h+8)*3600000;
const identity=structuredClone(H.identity);
identity.rules.push({eventId:'invented-loan-min',payeePattern:'Invented Loan Payee',atlasAccountId:'chequing-a',direction:'debit',lunchMoneyItemNames:['Invented Loan Minimum']});
identity.rules.find(x=>x.eventId==='phone').lunchMoneyItemNames=['Invented Phone Co'];
const driver=require('./lib/refresh-household/driver')(path.join(__dirname,'..'),{identity});driver.setMap(H.accountMap);
const PERIOD={start:'2026-12-18',end:'2026-12-31'},BEFORE={start:'2026-12-04',end:'2026-12-17'};
const earlier=at('2026-12-31',8);
function plan(mode){
 const d=H.canonical(),p=d.plan;
 p.income=[{...p.income[0],amount:1000}];p.budget.categories=p.budget.categories.slice(0,2).map((r,i)=>({...r,plannedPayday:i?60:200}));
 p.bills=[{id:'phone',label:'Invented Phone Co',payee:'Invented Phone Co',frequency:'once',date:'2027-01-05',amount:50,confidence:'confirmed',payingAccount:'chequing-a'}];
 p.obligations=[{id:'travelvisa-min',label:'Travel Visa minimum',debtId:'travelvisa',effect:'payment',frequency:'once',date:'2027-01-02',amount:25,confidence:'confirmed',payingAccount:'chequing-a'},
  {id:'invented-loan-min',label:'Invented Loan Minimum',debtId:'invented-loan',effect:'payment',frequency:'once',date:'2027-01-04',amount:75,confidence:'confirmed',payingAccount:'chequing-a'}];
 if(mode==='ambiguous')p.obligations[0].date='2026-12-29';
 d.debts.push({id:'invented-loan',label:'Invented loan',balance:500,structure:'Amortizing',secured:false,pending:0,rate:0,evidenceDate:'2026-12-04'});
 return d;
}
let n=910000;function row(acct,date,cents,fields={}) {return {id:++n,acct,date,cents,from:at(date,7),cat:'Groceries',payee:'Invented Grocer',...fields};}
const base=[...['2026-12-04','2026-12-18','2027-01-01','2027-01-15'].map(date=>row('chequing-a',date,-100000,{cat:'Payroll',payee:'Invented Employer'})),
 row('chequing-b','2026-12-07',10000),row('chequing-b','2026-12-21',20000),row('chequing-b','2027-01-04',20000)];
const payments={card:{date:'2027-01-02',amount:2500,payee:'TFR-TO C/C',cat:'Credit Card Payment',notes:'card payment: Travel Visa'},
 loan:{date:'2027-01-04',amount:7500,payee:'Invented Loan Payee',cat:'Misc',notes:'bill paid: Invented Loan Minimum'},
 bill:{date:'2027-01-05',amount:5000,payee:'Invented Phone Co',cat:'Phone',notes:'bill paid: Invented Phone Co'}};
function dataRows(kinds,mode){
 const rows=base.slice();
 if(mode==='ambiguous'){rows.push(row('chequing-a','2026-12-29',2500,{payee:'TFR-TO C/C',cat:'Credit Card Payment',notes:'card payment: Travel Visa'}),row('travelvisa','2026-12-29',-2500,{cat:'Credit Card Payment',payee:'PAYMENT - THANK YOU'}));}
 for(const kind of kinds){const v=payments[kind],fields={payee:v.payee,oname:v.payee,cat:v.cat,notes:v.notes};
 // The provider gives the pending id as the posted successor's actual Plaid predecessor.
 const h='invented-'+kind+'-hold',p='invented-'+kind+'-posted';
 rows.push(row('chequing-a',PERIOD.end,v.amount,{...fields,from:earlier,pending:true,plaid:h,
   until:['gone','nosync','ambiguous'].includes(mode)?at('2027-01-01',0):undefined}));
 if(!['gone','nosync','ambiguous'].includes(mode)) {
   const varied=kind==='loan' && ['smaller','larger'].includes(mode);
   rows.push(row('chequing-a',varied?PERIOD.end:v.date,varied?(mode==='smaller'?5000:10000):v.amount,{...fields,plaid:p,pplaid:h,...(varied?{from:at(v.date,7)}:{})}));
   if(kind==='card')rows.push(row('travelvisa',v.date,-v.amount,{cat:'Credit Card Payment',payee:'PAYMENT - THANK YOU'}));
 }
 }
 return rows;
}
function saved(s,period=PERIOD){return s.rows.map(x=>JSON.parse(x.record).content).filter(x=>x.kind==='closing'&&x.period.start===period.start).map(x=>({amount:x.publication.closeStackSurplus?.amount,state:x.closingState,date:x.asOf}));}
function view(d,period=PERIOD){const v=driver.advise(d).payPeriodViews.find(v=>v.start===period.start);return {amount:v?.stackSummary?.surplus?.amount??null,basis:v?.stackSummary?.surplus?.basis,terms:v?.stackSummary?.surplus?.terms,saved:!!v?.capturedClose};}
function detail(d){return (d.liveOverlay?.currentPeriodActuals?.transactions||[]).filter(x=>[25,75,50].includes(x.amount)).map(x=>({date:x.date,amount:x.amount,pending:x.pending,dup:x.pendingPostedDuplicate,ref:x.coverageRef,replaced:!!x.supersededByPostedId,back:!!x.supersedesPendingId}));}
async function play(name){
 const mode=['gone','nosync','ambiguous','smaller','larger'].includes(name)?name:'linked',kinds=name==='ambiguous'?['loan']:['all','gone','nosync','smaller','larger'].includes(name)?Object.keys(payments):[name];
 const rows=dataRows(kinds,mode), [p,t]=[driver.session(),driver.session()], step=(day,hour)=>{const shot=H.snapshot(rows,at(day,hour)-60000);if(mode==='nosync'){const cash=shot.accounts.find(a=>a.id===H.ACCT['chequing-a']);delete cash.last_fetch;delete cash.plaid_last_successful_update;}return [plan(mode),H.iso(at(day,hour)),shot];};
 const out=[];
 {
  await p.refresh(...step(BEFORE.end,12),'ok',false);await t.refresh(...step(BEFORE.end,12),'ok',false);
  await p.refresh(...step(PERIOD.start,13));await t.timed(...step(PERIOD.start,12),BEFORE);
 }
 const start=await p.refresh(...step(PERIOD.end,12),'ok',false);
 await t.refresh(...step(PERIOD.end,12),'ok',false);
 out.push({day:PERIOD.end,page:view(start.data),old:saved(p,BEFORE),packet:detail(start.data)});
 const end=mode==='nosync'?'2027-01-07':['gone','ambiguous'].includes(mode)?'2027-01-06':kinds.map(k=>payments[k].date).sort().at(-1);
 const days=['2027-01-01','2027-01-02','2027-01-03','2027-01-04','2027-01-05','2027-01-06','2027-01-07'].filter(d=>d<=end && !(mode==='nosync'&&d==='2027-01-03'));
 for(const day of days){
  const timer=await t.timed(...step(day,11),PERIOD);
  await t.refresh(...step(day,12),'ok',false);
  const press=await p.refresh(...step(day,13));
  const actual=driver.advise(press.data), withoutWait=driver.advise(press.data,{closedPeriods:null});
  const active=actual.payPeriodViews.find(v=>v.role==='active')?.stackSummary?.surplus;
  const currentUnchanged=JSON.stringify(active)===JSON.stringify(withoutWait.payPeriodViews.find(v=>v.role==='active')?.stackSummary?.surplus);
  const reading={day,timer,refresh:press.cap,page:view(press.data),currentUnchanged,sync:press.data.liveOverlay?.currentPeriodActuals?.syncEvidence?.find(r=>r.id==='chequing-a'),timerSaved:saved(t),refSaved:saved(p),paymentEvidence:(press.data.liveOverlay?.currentPeriodActuals?.representedActuals||[]).filter(r=>['invented-loan-min','phone','travelvisa-min'].includes(r.id)).map(r=>({id:r.id,date:r.date,pending:r.pending,actual:r.actual})),packet:detail(press.data)};
  out.push(reading); console.log(JSON.stringify({name,...reading}));
 }
 const close=({ambiguous:775,smaller:750,larger:700})[mode]??800;
 console.log(JSON.stringify({name,hand:{close,saveOn:end},out}));
 const first=out[0];assert.equal(first.old[0]?.amount,900,'older saved close is distinct');
 assert.equal(first.packet.filter(r=>r.pending===true).length,kinds.length,'all intended distinct pending bank rows were actually observed');
 assert.equal(first.page.amount,({card:715,loan:725,bill:740,all:650,gone:650,nosync:650,ambiguous:700,smaller:650,larger:650})[name],
  'hand running: card 1000-260-25, loan 1000-275, bill 1000-max(260,250), combined/gone 1000-325-25');
 const expectedWait = r => {
  if(name==='ambiguous')return null;
  if(name==='card')return 775;
  if(name==='loan')return 725;
  if(name==='bill')return 750;
  if(['gone','nosync'].includes(name))return 650;
  if(r.day==='2027-01-01')return 650;
  if(r.day<'2027-01-04')return 675;
  return name==='smaller'?700:name==='larger'?650:750;
 };
 for(const r of out.slice(1,-1)){assert.deepEqual(r.timerSaved,[]);assert.deepEqual(r.refSaved,[]);assert.equal(r.page.amount,expectedWait(r),'fresh same-period actuals plus only undecided held cash');assert.equal(r.currentUnchanged,true);}
 if(mode==='nosync')assert.ok(out.slice(1).every(r=>r.sync?.syncEvidence==='absent'&&!Object.hasOwn(r.sync,'transactionSyncDay')),'account genuinely has no sync day');
 const last=out.at(-1);
 assert.equal(last.timerSaved.length,1);assert.equal(last.refSaved.length,1);
 assert.equal(last.timerSaved[0].amount,close);assert.equal(last.refSaved[0].amount,close);
 assert.equal(last.timerSaved[0].date,end);assert.equal(last.refSaved[0].date,end);assert.equal(last.page.amount,close);
 if(!['gone','nosync','ambiguous','smaller','larger'].includes(mode)){
  for(const r of first.packet)assert.ok(last.packet.some(p=>p.ref===r.ref&&p.pending===false),'native stable ref posts, old pending gone');
  if(kinds.includes('loan'))assert.ok(last.paymentEvidence.some(r=>r.id==='invented-loan-min'&&r.date==='2027-01-04'&&r.actual===75),'planned native loan occurrence represented');
  if(kinds.includes('bill'))assert.ok(last.paymentEvidence.some(r=>r.id==='phone'&&r.date==='2027-01-05'&&r.actual===50),'native bill occurrence represented');
 }
}
(async()=>{await driver.ready;for(const name of process.argv[2]?[process.argv[2]]:['card','loan','bill','all','gone','nosync','ambiguous','smaller','larger']){await play(name);console.log('PASS '+name);}})().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>driver.close());
