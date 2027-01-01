'use strict';
const assert=require('node:assert/strict');
const H=require('./lib/refresh-household/house'), G=require('./lib/refresh-household/gen');
const createDriver=require('./lib/refresh-household/driver'), fs=require('node:fs'), path=require('node:path');
const start='2026-10-02', end='2026-10-15', next='2026-10-16';
// Invented main pay 1,000; budget 150; one $80 due on Oct 7. Groceries 150;
// A late, posted $80 debit then unlinked same-descriptor/account/amount bank return leaves the bill Due.
// Surplus 770 running/finished; next pay 1,000−150=850.
const data=H.canonical();data.plan.income=[{...data.plan.income[0],amount:1000}];data.plan.budget.categories=[{...data.plan.budget.categories[0],plannedPayday:150},{...data.plan.budget.categories[1],plannedPayday:0}];data.plan.bills=[{id:'power',label:'Invented power company',payee:'Invented power company',amount:80,frequency:'monthly',day:7,confidence:'confirmed',payingAccount:'chequing-a'}];data.plan.obligations=[];data.plan.commitments=[];data.plan.savingsEarmarks.pools.forEach(x=>x.goalRefs=[]);data.debts.forEach(d=>{d.balance=0;d.evidenceDate=H.START;});
const map=structuredClone(H.accountMap);map.savingsLinks.links=[];
const identity={...H.identity,rules:[H.identity.rules[0],{eventId:'power',lunchMoneyRecurringIds:['8101'],atlasAccountId:'chequing-a',direction:'debit'}]};
const t=(d,h=9)=>G.at(H.day(d),h), row=(id,date,cents,cat,payee,extra={})=>({id,acct:'chequing-a',date,cents,cat,payee,from:t(date),...extra});
const rows=[row(1,start,-100000,'Payroll','Invented Employer'),row(2,'2026-10-07',15000,'Groceries','Invented grocer'),row(3,'2026-10-09',8000,'Groceries','Renamed invented shop',{oname:'Renamed invented shop',raw:{recurring_id:8101}}),row(4,'2026-10-11',-8000,'Groceries','Renamed invented shop',{oname:'PAYMENT RETURNED Renamed invented shop',raw:{}}),row(5,next,-100000,'Payroll','Invented Employer')];
function snap(at){const s=H.snapshot(rows,at);s.accounts=s.accounts.map(a=>({...a,...([2001,2002,2003,2004,2005,2006].includes(a.id)?{balance:'0.00'}:{})}));s.recurring=[{id:8101,description:null,status:'reviewed',overrides:{payee:'Invented power company'},created_by:1,created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z',source:'manual',transaction_criteria:{start_date:null,end_date:null,granularity:'month',quantity:1,anchor_date:'2026-10-07',payee:'Invented power company',amount:'80.0000',to_base:80,currency:'cad',plaid_account_id:H.ACCT['chequing-a'],manual_account_id:null},matches:{request_start_date:'2026-09-18',request_end_date:'2026-11-30',expected_occurrence_dates:['2026-10-07'],found_transactions:s.transactions.filter(tx=>Number(tx.amount)>0&&tx.payee==='Renamed invented shop').map(tx=>({transaction_id:tx.id,date:tx.date})),missing_transaction_dates:[]}}];return s;}
(async()=>{
 const root=path.join(__dirname,'..');
 const d=createDriver(root,{identity,closeConnections:true});await d.ready;d.setMap(map);
 // Driver's read interceptor supplies synthetic JSON; existsSync must also
 // succeed without creating the real path or reading any household file.
 const ex=fs.existsSync;
 fs.existsSync=f=>typeof f==='string'&&[path.join(root,'public/periods.json'),path.join(root,'docs/connectivity/transaction-identity.json')].includes(f)?true:ex(f);
 if(!fs.existsSync(path.join(root,'.git'))) Object.assign(process.env,{RENDER:'true',RENDER_GIT_COMMIT:'a'.repeat(40)});
 function view(r,key){return d.advise(r.data).payPeriodViews.find(v=>v.start===key);}
 function saved(session){
   const closes=session.rows.map(x=>JSON.parse(x.record).content).filter(x=>x.kind==='closing'&&x.period.start===start);
   assert.equal(closes.length,1,'one saved close');
   const p=closes[0].publication;
   assert.equal(p.closeStackSurplus.amount,770,'the saved finished period: 1000−80−150');
   const b=p.bills.find(b=>b.id==='power'); return [b.status,b.remaining,b.actual];
 }
 try {
 // The in-process worker's first read may load a module and invalidate
 // itself. Warm up a throwaway session, as the other real-saver tests do.
 let at=t('2026-10-09',13);
 await d.session().refresh(data,H.iso(at),snap(at-60000));
 for(const [name,debitNote,returnNote] of [
   ['unfamiliar/ plain','bill paid: Invented power west coast',null],
   ['plain/ plain',null,null],
 ]){
   rows[2].notes=debitNote; rows[3].notes=returnNote;
   const pressed=d.session(), timed=d.session();
   timed.saving=false;
   at=t('2026-10-10',13);
   const before=await pressed.refresh(data,H.iso(at),snap(at-60000));
   assert.equal(view(before,start).bills.find(b=>b.id==='power').status,'PAID',name+' before return');
   assert.equal(view(before,start).stackSummary.surplus.amount,770);
   at=t('2026-10-15',13);
   const r0=await pressed.refresh(data,H.iso(at),snap(at-60000));
   assert.equal(r0.adm,'eligible-for-display');
   const r0v=view(r0,start);
   assert.equal(r0v.stackSummary.surplus.amount,770,'running');
   console.log('RUNNING',name,r0v.bills.find(b=>b.id==='power').status,r0v.bills.find(b=>b.id==='power').remaining);
   await timed.refresh(data,H.iso(at),snap(at-60000),'ok',false);
   at=t(next,13);
   const r=await pressed.refresh(data,H.iso(at),snap(at-60000));
   assert.equal(r.adm,'eligible-for-display');
   assert.equal(view(r,start).stackSummary.surplus.amount,770,'finished');
   assert.equal(view(r,next).stackSummary.surplus.amount,850,'next period, 1000−150');
   assert.ok(view(r,start).capturedClose,'actual saved period on page');
   const ps=saved(pressed);
   assert.equal(await timed.timed(data,H.iso(at),snap(at-60000),{start,end}),'appended');
   const ts=saved(timed); console.log('SAVED',name,ps,ts); assert.deepEqual([ps,ts],[['planned',80,null],['planned',80,null]]); assert.equal(r0v.bills.find(b=>b.id==='power').remaining,80); assert.notEqual(r0v.bills.find(b=>b.id==='power').status,'PAID');
   pressed.restart();
   at=t('2026-10-17',13);
   const again=await pressed.refresh(data,H.iso(at),snap(at-60000));
   assert.equal(view(again,start).stackSummary.surplus.amount,770,'restart reads same seal');
   assert.deepEqual(saved(pressed),ps);
   console.log('PASS',name);
 }
 console.log('Late linked debit and unlinked bank return: present/absent debit notes, actual page, both savers, restart.');
 }finally{d.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
