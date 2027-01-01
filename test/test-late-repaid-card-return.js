'use strict';
// #2890. Real refresh and timed capture against the same invented provider. Sep18-Oct1:
// 3,100 received - 250 Bills - 82 minimums - (820 + 150 card purchase) = 1,798.
// Compare purchases only on both sides of the finished reading; a refund never changes the record.
// The old card debt is lower in the running period; no counter-amount is moved into old Credit. The current
// main card rule closes the next period at 860 for a repaid-card late return, otherwise 885.
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity, closeConnections: true });
const Cards = require('../public/forecast-card-period');
driver.setMap(H.accountMap);
const P='2026-09-18', END='2026-10-01', NEXT='2026-10-02', NEXTEND='2026-10-15';
const card=(id,date,cents,more={})=>({id,acct:'travelvisa',date,cents,cat:'Household',payee:'Invented Store',from:at(date,8),...more});
function world({amount=150,paid=150,early=false,extra=0,never=false,wrong=false,lateReceipt=false,sameLine=false,latePayment=false}) {
  return rowsFor({rows:()=>[
    {acct:'chequing-b',date:'2026-09-25',cents:82000,from:at('2026-09-25',8)},
    card(9101,'2026-09-20',15000),
    ...(!never?[card(9104,'2026-09-28',-amount*100,{...(wrong?{acct:'cashback'}:{}),from:at(early?'2026-09-28':'2026-10-05',8)})]:[]),
    ...(paid?[{id:9102,acct:'chequing-a',date:'2026-09-22',cents:paid*100,cat:'Transfer',payee:'TV123 TFR-TO C/C',notes:'card payment: Travel Visa',from:at('2026-09-22',8)},card(9103,'2026-09-22',-paid*100,{cat:'Transfer',payee:'PAYMENT - THANK YOU',...(lateReceipt?{from:at('2026-10-05',8)}:{})})]:[]),
    ...(latePayment?[{id:9105,acct:'chequing-a',date:'2026-09-30',cents:2500,cat:'Transfer',payee:'TV124 TFR-TO C/C',notes:'card payment: Travel Visa',from:at('2026-10-05',8)},card(9106,'2026-09-30',-2500,{cat:'Transfer',payee:'PAYMENT - THANK YOU',from:at('2026-10-05',8)})]:[]),
    ...(extra?[{id:9201,acct:'chequing-b',date:END,cents:extra*100,...(sameLine?{cat:'Household'}:{}),from:at('2026-10-05',8)}]:[])
  ]});
}
const archive=(shared,start)=>shared.rows.filter(row=>{const c=JSON.parse(row.record).content;return c.kind==='closing'&&c.period.start===start;}).map(row=>row.record);
async function play(saver, mode) {
  const shared={rows:[],picture:null}, session=driver.session(shared), rows=world(mode), list=[];
  let original=null;
  const reads=[['2026-10-01',20,'no'],...mode.latePayment?[['2026-10-02',7,'no']]:[],...saver==='timer'?[['2026-10-02',7.5,'no'],['2026-10-02',8,'timer']]:[['2026-10-02',7.5]],...mode.sparse?[]:[['2026-10-03',12]],['2026-10-05',12],['2026-10-07',12,'restart'],...saver==='timer'?[['2026-10-16',7.5,'no'],['2026-10-16',8,'timer-next']]:[],['2026-10-16',12]];
  for(const [date,hour,what] of reads){
    const now=H.iso(at(date,hour)), bank=H.snapshot(rows,at(date,hour)-600000);
    if(what?.startsWith('timer')){const period=what==='timer'?{start:P,end:END}:{start:NEXT,end:NEXTEND};const result=await session.timed(H.canonical(),now,bank,period);assert.ok(['appended','duplicate'].includes(result),`timed ${period.start}: ${result}`);continue;}
    if(what==='restart')session.restart();
    const {data}=await session.refresh(H.canonical(),now,bank,'ok',what!=='no');
    const advice=driver.advise(data), view=advice.payPeriodViews.find(row=>row.start===P), next=advice.payPeriodViews.find(row=>row.start===NEXT);
    if(!view?.capturedClose)continue;
    const bytes=archive(shared,P);assert.equal(bytes.length,1);original??=bytes[0];assert.equal(bytes[0],original,'saved record is immutable');
    const credit=view.stackSummary.surplusCredit?.amount, line=Cards.creditDisplayView(view).stackSummary.credit.lines.find(row=>row.id==='travelvisa').creditRow;
    list.push({date,old:view.stackSummary.surplus.amount,budget:view.budgetHold,credit,paid:line.paid,next:next?.stackSummary.surplus.amount,nextSaved:!!next?.capturedClose});
  }
  assert.ok(list.length>=3,'captured close and rereads');
  return list;
}
const cases={
  // The card on which the return arrived does not prove the purchase. Both native savers must retain
  // the same deduction, despite category-only evidence. An additional real charge stays independent.
  wrong:{mode:{wrong:true},before:[1798,970,82],after:[1798,970,82],sum:2683},
  wrongSparse:{mode:{wrong:true,sparse:true},before:[1798,970,82],after:[1798,970,82],sum:2683},
  // A category credit already counted in the saved record belongs to that record. The late correction does not rewrite it.
  wrongEarly:{mode:{wrong:true,early:true},before:[1948,820,82],after:[1948,820,82],sum:2833},
  wrongPartial:{mode:{wrong:true,amount:75},before:[1798,970,82],after:[1798,970,82],sum:2683},
  wrongExtra:{mode:{wrong:true,extra:150},before:[1798,970,82],after:[1648,1120,82],sum:2533},
  wrongSameLine:{mode:{wrong:true,extra:150,sameLine:true},before:[1798,970,82],after:[1648,1120,82],sum:2533},
  receipt:{mode:{lateReceipt:true},before:[1798,970,82],after:[1798,970,82],sum:2683},
  full:{mode:{},before:[1798,970,82],after:[1798,970,82],sum:2683},
  partial:{mode:{amount:75},before:[1798,970,82],after:[1798,970,82]},
  extra:{mode:{extra:150},before:[1798,970,82],after:[1648,1120,82]},
  sameLine:{mode:{extra:150,sameLine:true},before:[1798,970,82],after:[1648,1120,82]},
  latePayment:{mode:{latePayment:true},before:[1798,970,82],after:[1798,970,82]},
  latePaymentOnly:{mode:{latePayment:true,never:true},before:[1798,970,82],after:[1798,970,82]},
  early:{mode:{early:true},before:[1798,820,232],after:[1798,820,232],sum:2683},
  none:{mode:{never:true},before:[1798,970,82],after:[1798,970,82],sum:2683},
  unpaid:{mode:{paid:0},before:[1798,970,82],after:[1798,970,82]},
};

// The third review: refund already in a 790 Budget / 1,978 close. Whether
// it was observed by the page before saving is immaterial. A late 80
// purchase lowers that saved amount by the full 80.
async function reviewPlay(saver, variant) {
  const shared={rows:[],picture:null}, session=driver.session(shared), row=(id,cents,from,until)=>({
    id,acct:'chequing-b',date:'2026-09-28',cents,cat:'Groceries',payee:'Invented Store',from,...(until?{until}:{})
  });
  const base={acct:'chequing-b',date:'2026-09-25',cents:82000,from:at('2026-09-25',8)};
  const rows=rowsFor({rows:()=>[...(variant==='move'?[{...base,id:9141,until:at('2026-10-05',8)},{...base,id:9141,cat:'Fuel',from:at('2026-10-05',8)}]:[base]),row(9131,-3000,variant==='minutes'?at('2026-10-02',7.75):at('2026-09-28',8),at('2026-10-04',8)),
    row(9132,-3000,at('2026-10-06',8)),...(variant==='move'?[]:[row(9133,8000,at('2026-10-05',8))])]});
  const refresh=async(date,hour,cap=true)=>{
    const now=H.iso(at(date,hour)),bank=H.snapshot(rows,at(date,hour)-600000);
    return session.refresh(H.canonical(),now,bank,'ok',cap);
  };
  if(variant==='noRead' && saver==='refresh')await refresh('2026-10-01',20,false);
  if(variant!=='noRead')await refresh('2026-10-02',7.5,false);
  if(saver==='timer'){
    const result=await session.timed(H.canonical(),H.iso(at('2026-10-02',8)),H.snapshot(rows,at('2026-10-02',8)-600000),{start:P,end:END});
    assert.ok(['appended','duplicate'].includes(result),result);
  }else await refresh('2026-10-02',8);
  const original=archive(shared,P);assert.equal(original.length,1);
  if(variant==='forget'){shared.picture=null;session.restart();}
  if(variant==='legacy'){
    const atFirst=await refresh('2026-10-03',12);
    assert.equal(driver.advise(atFirst.data).payPeriodViews.find(r=>r.start===P).stackSummary.surplus.amount,1978);
    const old=JSON.parse(shared.picture.record);
    const reads=old.picture.data.liveOverlay.closedPeriods.reads;
    let replaced=0;
    for(const entry of reads)for(const read of entry.list){
      if(!read.purchaseTotals)continue;
      delete read.purchaseTotals;
      read.totals=[[read.base,read.at,read.rows.map(([id,cents])=>[id,cents])]];
      replaced++;
    }
    assert.ok(replaced>0,'legacy net comparison fixture');
    shared.picture={...shared.picture,record:JSON.stringify(old)};
    session.restart();
  }
  for(const date of [...(variant==='legacy'?[]:['2026-10-03']),'2026-10-04','2026-10-05','2026-10-06','2026-10-16']){
    const {data}=await refresh(date,12),view=driver.advise(data).payPeriodViews.find(row=>row.start===P);
    const hand=variant==='move'||date<'2026-10-05'?[1978,790,82]:[1898,870,82];
    assert.deepEqual([view.stackSummary.surplus.amount,view.budgetHold,view.stackSummary.surplusCredit.amount],hand,`${variant} ${saver} ${date}`);
    assert.deepEqual(archive(shared,P),original);
  }
}
(async()=>{await driver.ready;let failures=0,run=0;
 for(const [name,x] of Object.entries(cases))for(const saver of ['refresh','timer']){
  const label=`${name} ${saver}`;if(process.argv[2]&&!label.includes(process.argv[2]))continue;run++;
  try{const rows=await play(saver,x.mode);console.log(label,JSON.stringify(rows));for(const read of rows){assert.deepEqual([read.old,read.budget,read.credit],read.date<'2026-10-05'?x.before:(x.afterBySaver?.[saver]||x.after),`${label} ${read.date}`);}const last=rows.at(-1);assert.ok(last.nextSaved);const nextClose=['full','partial','extra','receipt','sameLine','latePayment'].includes(name)?860:885;
    assert.equal(last.next,nextClose,`${label} next close remains independent`);if(x.sum!==undefined)assert.equal(last.old+last.next,x.sum+nextClose-885,`${label} two-period total`);for(const row of rows.filter(row=>!row.nextSaved)){const late=['full','partial','extra','receipt','sameLine','latePayment'].includes(name)&&row.date>='2026-10-05';assert.equal(row.next,name==='unpaid'||late?95:120,`${label} running next period ${row.date}`);}console.log('PASS '+label);}catch(e){console.error('FAIL '+label,e.message);failures++;}
 }
 for(const variant of ['noRead','forget','minutes','legacy','move'])for(const saver of ['refresh','timer']){
  const label='review '+variant+' '+saver;if(process.argv[2]&&!label.includes(process.argv[2]))continue;run++;
  try{await reviewPlay(saver,variant);console.log('PASS '+label);}catch(e){console.error('FAIL '+label,e.message);failures++;}
 }
 assert.ok(run);console.log(`${run-failures}/${run} passed`);process.exitCode=failures?1:0;
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>driver.close());
