'use strict';
// #2794/#2639/#2619 on the real refresh, retained replay and both savers.
// Invented Oct 16-29: 2400+700 income, gym 45, triangle 12, MBNA 10,
// HELOC 60, budget 790 reserved while running, only 150 spent by close.
// Before new bill: running 2183, finished 2823. A $120 bill gives 2063/2703;
// an unrelated extra 120 is absorbed by running reserve but lowers close to 2583.
// Earlier Oct 2–15: 2400 − 1300 mortgage − 25/20/15 minimums − 70/85 bills = 885.
// Exact $120 bill, true linked $100/$110: keep 20/10 planned, still 2063/2703.
// Guessed card debit $150 stays spending: 2063 running (inside 790), 2823−120−150=2553 close.
// True linked $150 counts full amount, 2033/2673.
const assert=require('node:assert/strict'),path=require('node:path');
const {H,at,rowsFor,identity,reading}=require('./lib/refresh-household/scenario');
const NAME='Invented Alpha Net', SHOP='Renamed invented shop', DUE='2026-10-20', PERIOD={start:'2026-10-16',end:'2026-10-29'};
identity.rules.unshift({eventId:'alpha',payeePattern:NAME,atlasAccountId:'chequing-a',direction:'debit',lunchMoneyRecurringIds:['8101'],settlesWhen:'exact-scheduled-amount'});
require('../scripts/scoped-card-admission');
const driver=require('./lib/refresh-household/driver')(path.join(__dirname,'..'),{identity}); driver.setMap(H.accountMap);
const apply=driver.Live.applyForServer,count={kept:0,refused:0};
driver.Live.applyForServer=(canonical,env,options)=>apply(canonical,env,options?.onObservation&&!options.evidence?{...options,onObservation(check){if(check.qualified)count[check.evidence?'kept':'refused']++;options.onObservation(check)}}:options);
const row=(acct,date,cents,cat,payee,more)=>({acct,date,cents,cat,payee,from:at(date,8),...more});
const item=(found)=>({id:8101,description:null,status:'reviewed',overrides:{payee:NAME},created_by:1,created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z',source:'manual',
  transaction_criteria:{start_date:null,end_date:null,granularity:'month',quantity:1,anchor_date:DUE,payee:NAME,amount:'120.0000',to_base:120,currency:'cad',plaid_account_id:H.ACCT['chequing-a'],manual_account_id:null},
  matches:{request_start_date:'2026-09-18',request_end_date:'2026-11-30',expected_occurrence_dates:[DUE],found_transactions:found.map(tx=>({date:tx.date,transaction_id:tx.id})),missing_transaction_dates:found.length?[]:[DUE]}});
async function figures({account='chequing-a',posted=DUE,amount=120,found=true,link=false,payment=true,extra=false,priorClose=null,running,finished}){
  const rows=rowsFor({rows:()=>[
    row('chequing-b','2026-10-19',15000,'Groceries','Invented grocer'),
    ...(payment?[row(account,posted,amount*100,'Groceries',SHOP,link?{raw:{recurring_id:8101}}:{})]:[]),
    ...(extra?[row('chequing-b','2026-10-21',12000,'Groceries','Another invented shop')]:[]),
  ]});
  const household=()=>{const data=H.canonical();data.plan.bills.push({id:'alpha',label:NAME,amount:120,day:20,firstDue:DUE,payee:NAME,frequency:'monthly',confidence:'confirmed',payingAccount:'chequing-a'});return data};
  const step=(day,hour)=>{
    const state=H.snapshot(rows,at(day,hour)-600000);
    state.recurring=[item(found?state.transactions.filter(tx=>tx.payee===SHOP&&!tx.is_pending):[])];
    return [household(),H.iso(at(day,hour)),state];
  };
  const pressed=driver.session(),timed=driver.session();timed.saving=false;
  await driver.session().refresh(...step('2026-10-01',12));count.kept=count.refused=0;
  const prior={start:'2026-10-02',end:'2026-10-15'};
  if(priorClose!=null){
    for(const day of ['2026-10-14','2026-10-16']){
      const result=await pressed.refresh(...step(day,12));const old=reading(result.data,driver.advise(result.data));
      assert.deepEqual([old.kept,old.blank],[null,null],'new early reading '+day);
      if(day==='2026-10-16')assert.equal(old.period(prior.start).surplus,priorClose,'earlier period page');
      await timed.refresh(...step(day,13));
    }
    await timed.timed(...step('2026-10-16',14),prior);
    const previous=session=>session.rows.map(row=>JSON.parse(row.record).content).find(c=>c.kind==='closing'&&c.period.start===prior.start)?.publication.closeStackSurplus?.amount;
    assert.deepEqual([previous(pressed),previous(timed)],[priorClose,priorClose],'earlier period both archives');
  } else await driver.session().refresh(...step('2026-10-15',12));
  let page;
  for(const day of ['2026-10-22','2026-10-28','2026-10-30']){
    let result=await pressed.refresh(...step(day,12));page=reading(result.data,driver.advise(result.data));
    assert.deepEqual([page.kept,page.blank],[null,null],'new reading '+day);
    if(day!=='2026-10-30')assert.equal(page.period(PERIOD.start).surplus,running,'running '+day);
    await timed.refresh(...step(day,13));
  }
  await timed.timed(...step('2026-10-30',14),PERIOD);
  const saved=session=>session.rows.map(row=>JSON.parse(row.record).content).find(c=>c.kind==='closing'&&c.period.start===PERIOD.start)?.publication.closeStackSurplus?.amount;
  const seen=[page.period(PERIOD.start).surplus,saved(pressed),saved(timed)];
  assert.equal(count.refused,0,'all readings retained');assert.deepEqual(seen,Array(3).fill(finished),'page and both archives');
  pressed.restart();const restart=await pressed.refresh(...step('2026-10-30',15));
  assert.equal(reading(restart.data,driver.advise(restart.data)).period(PERIOD.start).surplus,finished,'after restart');
  return {running,finished,seen,kept:count.kept};
}
(async()=>{
  for(const [name,o] of [
    ['found-list only',{running:2063,finished:2703}],
    ['from Weekly, one day late',{account:'chequing-b',posted:'2026-10-21',running:2063,finished:2703}],
    ['card, linked exact bill actual 100, 20 remains',{account:'cashback',amount:100,link:true,running:2063,finished:2703}],
    ['card, no row link, guessed 150',{account:'cashback',amount:150,running:2063,finished:2553}],
    ['card true link exact bill actual 150',{account:'cashback',amount:150,link:true,running:2033,finished:2673}],
    ['same linked payment plus unrelated extra',{link:true,extra:true,running:2063,finished:2583}],
    ['no payment, still due',{payment:false,running:2063,finished:2703}],
    ['unlinked payment not found',{found:false,running:2063,finished:2583}],
    ['paid 12 days early, linked and provider paired',{posted:'2026-10-08',amount:110,link:true,priorClose:885,running:2063,finished:2703}],
  ])console.log(name,JSON.stringify(await figures(o)));
  process.exit(0);
})().catch(e=>{console.error(e.stack);process.exit(1)});
