'use strict';
// #2806 (1,2,7): display-only, no record or Surplus changes. Invented household.
// A real closure 1,400 - 50 Bills - 100 Budget = 1,250. A well-formed saved
// projection which also *recorded* 20 for a Savings item has 1,230; the
// missing line is 20, not 20 of Credit. A later malformed record must not
// be repaired by guesswork. For an unsaved reading, the earlier 1,000 with
// 300 set aside becomes 963 after spending 337: the Budget line is 337,
// and other unproved lines must remain unavailable. A saved credit read
// proves purchases 100, paid back 30; its sheet shows both, but that does
// not prove all remaining debt. A saved electric bill 50 opens its own 50,
// never a later occurrence's 900.
const assert=require('node:assert/strict'), test=require('node:test');
const { H, household, archive, visit, clockOf }=require('./fixtures/saved-history-household');
const F=require('../public/forecast'), Live=require('../scripts/live-plan');
const Auto=require('../scripts/period-history-auto-capture');
const {loadStackPage,stripMarkup}=require('./lib/budget-page-harness');
const fs=require('node:fs'), path=require('node:path');
if(!fs.existsSync(path.join(__dirname,'..','.git')))Object.assign(process.env,{RENDER:'true',RENDER_GIT_COMMIT:'a'.repeat(40)});
const DAY='2026-10-23', P={start:'2026-10-09',end:'2026-10-22'};
const world=(minimum=0)=>household({day:DAY,spend:[['2026-10-13',100]],tweak:w=>{
  w.bills=[{id:'power',label:'Invented power',amount:50,frequency:'monthly',day:12,confidence:'confirmed',payingAccount:'chequing-a',payee:'Invented power',rule:{lunchMoneyItemNames:['Invented power']}}];
  w.transactions.push(H.lm({date:'2026-10-12',amount:50,category:'Utilities',account:'chequing-a',payee:'Invented power',notes:'bill paid: Invented power'}));
  w.accounts.push({id:'travelvisa',providerId:9101,role:'revolving-credit',collection:'debts',label:'Invented card',value:100});
  w.debts=[{id:'travelvisa',label:'Invented card',structure:'Revolving',secured:false,balance:100,pending:0,rate:0,limit:5000,statementCloseDay:14,evidenceDate:DAY}];
  if(minimum){
    w.obligations=[{id:'travel-minimum',label:'Invented card minimum',debtId:'travelvisa',effect:'payment',frequency:'monthly',day:16,amount:minimum,confidence:'confirmed',payingAccount:'chequing-a'}];
    w.transactions.push(H.lm({date:'2026-10-16',amount:minimum,account:'chequing-a',category:'Transfer',payee:'AB123 TFR-TO C/C',notes:'card payment: Invented card'}),
      H.lm({date:'2026-10-16',amount:-minimum,providerAccountId:9101,account:'travelvisa',category:'Transfer',payee:'PAYMENT - THANK YOU'}));
  }
  w.planPatch=p=>{p.cardPurchaseCoverage={rule:'aggregate-per-card-per-pay-period',opening:{asOf:P.start,confirmed:true,currency:'cad',fundingAccountId:'chequing-a',purchases:[]}};};
}});
const pageOf=async input=>{const {data}=Live.fromObservation(input),page=await loadStackPage({data,periods:[]});assert.equal(page.status(),'rendered');return{data,page};};
const recommendation=(data,opts={})=>F.recommend(data.plan,DAY,{...F.budgetRecommendInputs(data),...opts});
const chosen=advice=>advice.payPeriodViews.find(v=>v.start===P.start);
const context=(page,recommendation)=>({...page.context(),recommendation,selectedPeriodKey:P.start});
const text=html=>stripMarkup(String(html||'')).replace(/\s+/g,' ').trim();
const row=(html,id)=>text(html.split('data-row="'+id+'"')[1]?.split(/<\/li>|<\/button>|<\/section>/)[0]||'');
const sheet=(page,ctx,key)=>text(page.sandbox.StackSheet.html(ctx,key));
const display=(page,advice)=>page.sandbox.StackWaterfall.html(context(page,advice),{});
const cardReads=(paid=30,bought=100)=>({reads:[{...P,list:[{asOf:DAY,rows:[['groceries',10000,'Groceries'],['restaurants',0,'Restaurants']],credit:{paid,rows:[['travelvisa',paid,bought,0]]},paid:[{at:'2026-10-23T19:00:00.000Z',back:{paid,rows:[['travelvisa',paid]]}}]}]}]});
async function saveBoth(input){
  const refresh=archive(),timed=archive();
  assert.equal((await visit(input,refresh)).closing,'appended');
  assert.equal((await Auto.runOnce({canonical:structuredClone(input.data),period:P,windowStart:input.payload.fetchedAt,now:clockOf(input),openStore:async()=>timed.store,buildInput:(data,payload)=>({...structuredClone(input),data,payload}),observe:async()=>({qualified:true,evidence:{payload:structuredClone(input.payload)}})})).closing,'appended');
  return [refresh,timed].map(b=>b.closes(P.start)[0]);
}
test('saved equation: an existing positive Savings item term is printed, and never called Credit',async()=>{
  const x=world(),{data,page}=await pageOf(x), records=await saveBoth(x);
  for(const record of records){
    const bytes=JSON.stringify(record),plain=recommendation(data,{periodHistory:[record]});
    assert.equal(chosen(plain).stackSummary.surplus.amount,1250);
    assert.equal(chosen(plain).stackSummary.surplusCredit.amount,0,'the ordinary saved income/Credit repair is already in January');
    const copy=structuredClone(record),pub=copy.content.publication,t=pub.predictedEndingBalanceTerms;
    // A projection already containing these valid terms, not a new store format:
    // no code writes or changes the original capture (both saver controls above).
    t.savingsItemSpending=20;t.balanceAfterDeductions=1230;pub.balanceAfterDeductions=1230;pub.closeStackSurplus.amount=1230;
    const adv=recommendation(data,{periodHistory:[copy]}), v=chosen(adv), html=display(page,adv);
    assert.equal(v.stackSummary.surplus.amount,1230);assert.equal(v.stackSummary.surplusCredit?.amount,0);
    assert.match(row(html,'savings-item'),/Savings items \$20/);
    assert.match(row(html,'budget'),/Budget \$100/);assert.match(row(html,'bills'),/Bills \$50/);
    assert.match(row(html,'surplus'),/\+\$1,230/);
    const malformed=structuredClone(copy);malformed.content.publication.predictedEndingBalanceTerms.savingsItemSpending=10;
    assert.equal(chosen(recommendation(data,{periodHistory:[malformed]})).stackSummary.surplusCredit,undefined);
    assert.equal(JSON.stringify(record),bytes,'the original saved close is unchanged');
  }
});
test('finished snapshot: only its own proved Budget deduction is restored above the dated Surplus',async()=>{
  const input=household({day:DAY,spend:[['2026-10-13',337]]}),{data,page}=await pageOf(input);
  const cp={readings:[{...P,amount:1000,budget:300,asOf:P.end}],missing:{end:P.end,refs:['invented-missing-purchase']}};
  const advice=recommendation(data,{closedPeriods:cp}),v=chosen(advice),html=display(page,advice);
  assert.equal(v.stackSummary.surplus.amount,963);assert.equal(v.stackSummary.surplus.basis,'last-recorded-snapshot');
  assert.equal(v.budgetProgress.household.actual.amount,337);
  assert.match(row(html,'budget'),/Budget \$337/);
  for(const id of ['dale','amanda','credit','bills','mortgage'])assert.match(row(html,id),/—/);
  const smaller=household({day:DAY,spend:[['2026-10-13',250]]}),small=await pageOf(smaller);
  const reserve=recommendation(small.data,{closedPeriods:cp});
  assert.equal(chosen(reserve).stackSummary.surplus.amount,1000);
  assert.match(row(display(small.page,reserve),'budget'),/Budget \$300/,'the still-reserved 300 is not replaced by actual 250');
  const beside=structuredClone(cp);Object.assign(beside.readings[0],{beside:0,held:0});
  beside.reads=[{...P,list:[{asOf:DAY,rows:[['groceries',33700,'Groceries']],beside:9000}]}];
  const mixed=recommendation(data,{closedPeriods:beside});
  assert.equal(chosen(mixed).stackSummary.surplus.amount,873);
  assert.match(row(display(page,mixed),'budget'),/—/,'combined adjustment does not prove how its money is split');
  // Without any proved old Budget, neither a dollar nor a zero may be made up.
  const noBudget=structuredClone(cp);delete noBudget.readings[0].budget;
  const held=chosen(recommendation(data,{closedPeriods:noBudget}));
  assert.equal(held.stackSummary.surplus.amount,null);
});
test('saved credit sheet reads the selected row',async()=>{
  const x=world(),{data,page}=await pageOf(x);
  for(const record of await saveBoth(x)){
    const advice=recommendation(data,{periodHistory:[record],closedPeriods:cardReads()}), v=chosen(advice);
    const line=v.stackSummary.credit.lines.find(row=>row.id==='travelvisa');
    assert.deepEqual([line.creditRow.paid,line.creditRow.total],[30,100]);
    const ctx=context(page,advice), html=sheet(page,ctx,'card:travelvisa');
    assert.match(html,/Spent \$100/);assert.match(html,/Paid back \$30/);
    assert.match(html,/Still owing —/,'this row does not establish the total of old debts');
    const withheld=recommendation(data,{periodHistory:[record],closedPeriods:cardReads(null,100)});
    const unknown=sheet(page,context(page,withheld),'card:travelvisa');
    assert.match(unknown,/Spent \$100/);assert.match(unknown,/Paid back —/);
  }
});
test('saved card minimum is not called purchases; neither unknown side becomes zero',async()=>{
  const x=world(80),{data,page}=await pageOf(x);
  const [record]=await saveBoth(x);
  const advice=recommendation(data,{periodHistory:[record],closedPeriods:cardReads(80,20)}),line=chosen(advice).stackSummary.credit.lines.find(row=>row.id==='travelvisa');
  assert.deepEqual([line.creditRow.paid,line.creditRow.total],[80,80]);
  const html=sheet(page,context(page,advice),'card:travelvisa');
  assert.match(html,/Minimum \$80/);assert.match(html,/Paid back \$80/);assert.doesNotMatch(html,/Spent \$80/);
  assert.match(html,/Still owing —/);
});
test('a saved bill sheet reads its own occurrence when the history list now keeps a different copy',async()=>{
  const x=world(),{data,page}=await pageOf(x);
  for(const record of await saveBoth(x)){
    const advice=recommendation(data,{periodHistory:[record]}),v=chosen(advice);
    const own=v.bills.find(b=>b.id==='power');
    assert.equal(Math.abs(own.movement),50);
    const conflicting=structuredClone(advice);
    // Same occurrence id, later copy with a different date: not the saved row.
    conflicting.billHistory.power=[{occurrence:'power@'+own.date,date:'2026-10-24',amount:900,amountBasis:'posted-actual',trust:'calculated',paidState:'paid'}];
    const tapped=sheet(page,context(page,conflicting),'bill:power@'+own.date);
    assert.match(tapped,/\$50/);assert.doesNotMatch(tapped,/\$900/);
    const noProof=structuredClone(conflicting);const uncertain=chosen(noProof).bills.find(b=>b.id==='power');uncertain.displayAmountTrust='unavailable';
    noProof.billHistory.power[0].date=own.date;noProof.billHistory.power[0].paidState=own.paidState;
    const unavailable=sheet(page,context(page,noProof),'bill:power@'+own.date);
    assert.match(unavailable,/—/,'no saved trust, no fallback, even at the same date and paid state');assert.doesNotMatch(unavailable,/\$900/);
    const schedule=structuredClone(conflicting);chosen(schedule).bills.find(b=>b.id==='power').displayAmountBasis='schedule';
    assert.match(sheet(page,context(page,schedule),'bill:power@'+own.date),/—/,'paid schedule is not a posted amount');
  }
});
