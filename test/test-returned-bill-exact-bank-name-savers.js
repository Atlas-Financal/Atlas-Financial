'use strict';
const assert=require('node:assert/strict');
const H=require('./lib/refresh-household/house'), G=require('./lib/refresh-household/gen');
const createDriver=require('./lib/refresh-household/driver'), fs=require('node:fs'), path=require('node:path');
const start='2026-10-02', end='2026-10-15', next='2026-10-16';
// Invented main pay 1,400; budget 400; one $90 due on Oct 7. Groceries 600;
// returned 90 gives 710 running/finished; next pay 1,400−400=1000.
const data=H.canonical();data.plan.income=[{...data.plan.income[0],amount:1400}];data.plan.budget.categories=[{...data.plan.budget.categories[0],plannedPayday:300},{...data.plan.budget.categories[1],plannedPayday:100}];data.plan.bills=[{id:'power',label:'Invented power company',payee:'Invented power company',amount:90,frequency:'monthly',day:7,confidence:'confirmed',payingAccount:'chequing-a'}];data.plan.obligations=[];data.plan.commitments=[];data.plan.savingsEarmarks.pools.forEach(x=>x.goalRefs=[]);data.debts.forEach(d=>{d.balance=0;d.evidenceDate=H.START;});
const map=structuredClone(H.accountMap);map.savingsLinks.links=[];
const identity={...H.identity,rules:[H.identity.rules[0],{eventId:'power',payeePattern:'Invented power company',lunchMoneyItemNames:['Invented power company'],atlasAccountId:'chequing-a',direction:'debit'}]};
const t=(d,h=9)=>G.at(H.day(d),h), row=(id,date,cents,cat,payee,extra={})=>({id,acct:'chequing-a',date,cents,cat,payee,from:t(date),...extra});
const rows=[row(1,start,-140000,'Payroll','Invented Employer'),row(2,'2026-10-07',60000,'Groceries','Invented grocer'),row(3,'2026-10-07',9000,'Utilities','Invented power company'),row(4,'2026-10-08',-9000,'Utilities','Invented power company',{oname:'PAYMENT RETURNED Invented power company'}),row(5,next,-140000,'Payroll','Invented Employer')];
function snap(at){const s=H.snapshot(rows,at);s.accounts=s.accounts.map(a=>({...a,...([2001,2002,2003,2004,2005,2006].includes(a.id)?{balance:'0.00'}:{})}));return s;}
(async()=>{
 const root=path.join(__dirname,'..');
 const d=createDriver(root,{identity});await d.ready;d.setMap(map);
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
   assert.equal(p.closeStackSurplus.amount,710,'the saved finished period: 1400−90−600');
   assert.equal(p.bills.find(b=>b.id==='power')?.actual,null,'a returned debit does not pay the bill');
 }
 try {
 // The in-process worker's first read may load a module and invalidate
 // itself. Warm up a throwaway session, as the other real-saver tests do.
 let at=t('2026-10-09',13);
 await d.session().refresh(data,H.iso(at),snap(at-60000));
 for(const note of [false,true]){
   if(note)rows[2].notes='bill paid: Invented power company';
   const pressed=d.session(), timed=d.session();
   timed.saving=false;
   at=t('2026-10-15',13);
   const r0=await pressed.refresh(data,H.iso(at),snap(at-60000));
   assert.equal(r0.adm,'eligible-for-display');
   const r0v=view(r0,start);
   assert.equal(r0v.stackSummary.surplus.amount,710,'running');
   assert.notEqual(r0v.bills.find(b=>b.id==='power').status,'PAID','return paid nothing');
   await timed.refresh(data,H.iso(at),snap(at-60000),'ok',false);
   at=t(next,13);
   const r=await pressed.refresh(data,H.iso(at),snap(at-60000));
   assert.equal(r.adm,'eligible-for-display');
   assert.equal(view(r,start).stackSummary.surplus.amount,710,'finished');
   assert.equal(view(r,next).stackSummary.surplus.amount,1000,'next period, 1400−400');
   assert.ok(view(r,start).capturedClose,'actual saved period on page');
   saved(pressed);
   assert.equal(await timed.timed(data,H.iso(at),snap(at-60000),{start,end}),'appended');
   saved(timed);
   pressed.restart();
   at=t('2026-10-17',13);
   const again=await pressed.refresh(data,H.iso(at),snap(at-60000));
   assert.equal(view(again,start).stackSummary.surplus.amount,710,'restart reads same seal');
   saved(pressed);
 }
 console.log('Returned bill: actual refresh, both savers and restart, two invented worlds, all passed.');
 }finally{d.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
