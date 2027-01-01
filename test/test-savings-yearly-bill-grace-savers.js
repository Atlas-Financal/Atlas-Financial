'use strict';
// #2906: an invented annual goal holds its share through the grace window in both actual savers.
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.REFRESH_HOUSEHOLD_START = '2027-01-29';
const H = require('./lib/refresh-household/house');
const root = path.join(__dirname, '..');
const at = (d,h=12) => Date.parse(d+'T00:00:00Z')+(h+8)*3600000;
const identity = {schema:'atlas-provider-transaction-identity/v1',billPaymentPayees:[],rules:[
  {eventId:'payroll',payeePattern:'Invented Employer',atlasAccountId:'chequing-a',direction:'credit'},
  {eventId:'cover',payeePattern:'Invented insurer',atlasAccountId:'savings',direction:'debit'}]};
const driver = require('./lib/refresh-household/driver')(root,{identity,closeConnections:true});
const map = structuredClone(H.accountMap);
map.savingsLinks.links = [{tagId:801,goalRef:{kind:'yearly-bill',id:'cover'},occurrenceDate:'2027-02-20',
  effectiveFrom:H.START,effectiveThrough:'2027-03-06'}];
driver.setMap(map);
function plan(){
  const d = H.canonical(), p = d.plan;
  p.income = [{...p.income[0],amount:2000}];
  p.bills = [{id:'cover',label:'Invented cover',payee:'Invented insurer',frequency:'yearly',month:2,day:20,firstDue:'2027-02-20',amount:300,confidence:'confirmed',payingAccount:'savings',jointCash:false}];
  p.obligations = [{id:'travelvisa-min',label:'Invented card minimum',debtId:'travelvisa',effect:'payment',frequency:'biweekly',anchor:'2027-02-05',amount:25,payingAccount:'chequing-a',confidence:'confirmed'}];
  p.budget.categories = [{...p.budget.categories[0],plannedPayday:400}];
  p.commitments = [{id:'boat',label:'Invented boat',date:'2028-06-01',amount:900000,confidence:'confirmed',sinkingFund:true}];
  p.savingsEarmarks.pools[0].goalRefs = [{kind:'yearly-bill',id:'cover'},{kind:'commitment',id:'boat'}];
  return d;
}
let id=900000;
const row=(acct,d,cents,extra={})=>({id:++id,acct,date:d,cents,from:at(d,7),cat:'Groceries',payee:'Invented grocer',...extra});
const rows=['2027-01-29','2027-02-12','2027-02-26','2027-03-12'].map(d=>row('chequing-a',d,-200000,{cat:'Payroll',payee:'Invented Employer'}));
for (const [i,d] of ['2027-02-05','2027-02-19','2027-03-05'].entries()) {
  rows.push(row('chequing-a',d,2500,{cat:'Transfer',payee:'TV'+(610+i)+' TFR-TO C/C',notes:'card payment: Travel Visa'}),row('travelvisa',d,-2500,{cat:'Transfer',payee:'PAYMENT - THANK YOU'}));
}
const payment=row('savings','2027-02-22',30000,{tag:801,cat:'Insurance',payee:'Invented insurer'});
const args=(d,h,paid)=>[plan(),H.iso(at(d,h)),H.snapshot(paid?[...rows,{...payment,cents:paid*100}]:rows,at(d,h)-60000)];
const current=(data)=>driver.advise(data).payPeriodViews.find(v=>v.timelineRole==='current').stackSummary.savings;
function check(data, has, paid, day){
  const s=current(data), posted=day>='2027-02-22'?paid:0, balance=3500-posted, remaining=300-posted;
  assert.equal(s.totals.balance,balance,day);
  assert.deepEqual(s.items.map(x=>[x.id,x.saved]),has?[['yearly-bill:cover',remaining],['commitment:boat',balance-remaining]]:[['commitment:boat',balance]],day);
}
(async()=>{
 await driver.ready;
 for(const route of ['refresh','timer']) for(const paid of [0,100,300]){
   const session=driver.session();
   for(const [d,h] of [['2027-01-29',12],['2027-02-11',21],['2027-02-12',12],['2027-02-20',12],['2027-02-21',12],['2027-02-22',12],['2027-02-25',21]]){
     const r=await session.refresh(...args(d,h,paid),'ok',true);
     if(d>='2027-02-20')check(r.data,!(paid===300&&d>='2027-02-22'),paid,d);
   }
   if(route==='timer')await session.timed(...args('2027-02-26',11,paid),{start:'2027-02-12',end:'2027-02-25'});
   const r=await session.refresh(...args('2027-02-26',12,paid),'ok',route==='refresh');
   check(r.data,paid<300,paid,'2027-02-26');
   const closed=session.rows.map(x=>JSON.parse(x.record).content).filter(c=>c.kind==='closing'&&c.period.start==='2027-02-12');
   assert.equal(closed.length,1,route+' '+paid+' capture '+JSON.stringify({cap:r.cap,notes:session.notes,reason:r.check?.reason}));
   assert.equal(closed[0].closingState,'complete-at-capture');
   const before=session.rows.map(x=>x.record);
   for(const d of ['2027-03-06','2027-03-07']){
     const r=await session.refresh(...args(d,12,paid),'ok',false);
     check(r.data,d==='2027-03-06'&&paid<300,paid,d);
   }
   assert.deepEqual(session.rows.map(x=>x.record),before,'archive immutable');
   console.log('PASS',route,paid+' posted','boundary and immutable captured close');
 }
})().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>driver.close());
