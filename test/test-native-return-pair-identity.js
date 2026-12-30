'use strict';
// #2639/#2619/#2794. Invented households; hand figures fixed before the cure.
// A reviewed native item has one identity and a proved occurrence, even when
// the amount, account or edited merchant differs from the payer rule.
const assert=require('node:assert/strict'),test=require('node:test');
const H=require('./acceptance/harness'),F=require('../public/forecast');
const START='2026-10-09',NEXT='2026-10-23';
function world(o={}){
  const asOf=o.asOf||'2026-10-21', due=o.due||'2026-10-12', post=o.post||due, amount=o.amount??80, planned=o.planned??80;
  const w=H.baseWorld(asOf);
  w.income=[{id:'payroll',label:'Invented salary',frequency:'biweekly',anchor:START,amount:2000,confidence:'confirmed'}];
  const budget=o.budget??400, spend=o.spend??400;
  w.budget=[{...w.budget[0],plannedPayday:budget}];
  w.accounts.push({id:'card-a',providerId:9004,role:'revolving-credit',collection:'debts',label:'Invented card',value:500});
  w.debts=[{id:'card-a',label:'Invented card',structure:'Revolving',balance:500,rate:0,limit:5000}];
  const payer=o.payer||'chequing-a', account=o.account||payer;
  const bill={id:'alpha',label:'Invented Alpha Net',amount:planned,frequency:'monthly',day:Number(due.slice(8)),confidence:'confirmed',payee:'Invented Alpha Net',payingAccount:payer,account:payer,
    rule:{...(o.ruleLink===false?{}:{lunchMoneyRecurringIds:['8101']}),...(o.ruleAmount?{settlesWhen:'exact-scheduled-amount'}:{})}};
  if(o.mortgage){
    w.bills=[];w.obligations=[{...bill,debtId:'mortgage',effect:'payment'}];
    w.debts.push({id:'mortgage',label:'Invented mortgage',structure:'Amortizing',secured:true,balance:250000,rate:0,interestTreatment:'paid-in-payment'});
    w.identityRules.push({eventId:'alpha',payeePattern:bill.payee,atlasAccountId:payer,direction:'debit',...bill.rule});
  }else w.bills=[bill];
  if(o.otherBill)w.bills.push({ ...bill,id:'beta',rule:{lunchMoneyRecurringIds:['8102']},...(o.otherBill===true?{}:o.otherBill)});
  const tx=(id,fields)=>H.lm({id,...fields,providerAccountId:fields.account==='card-a'?9004:undefined});
  w.transactions=[tx(1,{account:'chequing-a',date:START,amount:-2000,category:'Payroll',payee:'Invented employer'}),tx(2,{account:'chequing-b',date:'2026-10-10',amount:spend,category:'Groceries',payee:'Invented grocer'})];
  if(asOf>='2026-11-06')w.transactions.push(tx(12,{account:'chequing-a',date:'2026-11-06',amount:-2000,category:'Payroll',payee:'Invented employer'}),tx(13,{account:'chequing-b',date:'2026-11-07',amount:spend,category:'Groceries',payee:'Invented grocer'}));
  if(asOf>=NEXT)w.transactions.push(tx(10,{account:'chequing-a',date:NEXT,amount:-2000,category:'Payroll',payee:'Invented employer'}),tx(11,{account:'chequing-b',date:'2026-10-24',amount:spend,category:'Groceries',payee:'Invented grocer'}));
  if(o.noPayment!==true)w.transactions.push(tx(3,{account,date:post,amount,category:o.category||'Groceries',payee:o.payee||'Renamed Shop',raw:{...(o.rowLink===false?{}:{recurring_id:8101}),...(o.raw||{})},notes:o.notes,pending:o.pending,tagIds:o.tagIds}));
  for(const [i,r] of (o.extra||[]).entries())w.transactions.push(tx(20+i,{account,date:post,amount:80,category:'Groceries',payee:'Renamed Shop',...r}));
  const expected=o.expected||[due], found=o.list??(o.found===false||o.noPayment?[]:[{date:post,transactionId:'3'}]);
  const excluded=o.missing||expected.filter(d=>found.length===0||d!==due);
  w.recurringItems={status:'read',read:{unexpectedPaginationEvidence:o.truncated===true,requestedWindow:{startDate:w.windowStart,endDate:'2026-11-30'},items:[{
    providerId:'8101',status:'reviewed',unavailableFields:[],overrides:{payee:'Invented Alpha Net'},
    criteria:{startDate:due,endDate:null,granularity:'month',quantity:1,anchorDate:due,payee:'Invented Alpha Net',amount:planned.toFixed(4),currency:'cad',plaidAccountId:payer==='card-a'?'9004':'9001'},
    matches:{expectedOccurrenceDates:expected,missingTransactionDates:excluded,foundTransactions:found},
  },...(o.otherItems||[])]}};
  if(o.noList)delete w.recurringItems;
  return w;
}

// Invented pay 2000, budgets/spend 400, scheduled bill 80.
// An individually proved returned payment must leave 1520, not 1600.
// All negatives must retain incumbent treatment and must NOT acquire a pair.
const credit={amount:-80,date:'2026-10-13',payee:'Renamed Shop',originalName:'PAYMENT RETURNED Renamed Shop'};
const cases=[
 ['exact linked pair',{extra:[credit]},true],
 ['exact found-list-only pair',{rowLink:false,extra:[credit]},true],
 ['generic name',{extra:[{...credit,originalName:'PAYMENT RETURNED'}]},false],
 ['edited display mismatch',{extra:[{...credit,payee:'Other name'}]},false],
 ['same amount different original bank name',{extra:[{...credit,originalName:'PAYMENT RETURNED Other name'}]},false],
 ['same amount different account',{extra:[{...credit,account:'chequing-b'}]},false],
 ['duplicate equal debit',{extra:[{},credit]},false],
 ['duplicate equal return',{extra:[credit,credit]},false],
 ['late return',{extra:[{...credit,date:'2026-10-16'}]},false],
 ['cross payday return',{post:'2026-10-22',asOf:'2026-10-26',extra:[{...credit,date:'2026-10-24'}]},false],
 ['contradictory native ID',{raw:{recurring_id:8102},extra:[credit]},false],
 ['unproved found-list',{found:false,extra:[credit]},false],
 ['pending return',{extra:[{...credit,pending:true}]},false],
 ['competing owner',{otherBill:{rule:{lunchMoneyRecurringIds:['8101']}},extra:[credit]},false],
 ['competing named bill',{otherBill:{label:'Renamed Shop',payee:'Renamed Shop',rule:{}},extra:[credit]},false],
 ['wrong amount',{extra:[{...credit,amount:-79}]},false],
 ['owner note conflict',{notes:'bill paid: unrelated invented bill',extra:[credit]},false],
];
test('native return identity never pairs by amount alone',()=> {
 for (const [name,o,shouldPair] of cases) {
  const r=H.dataOf(world(o));
  if(r.error) throw r.error;
  const pairs=(r.packet?.transactions||[]).filter(tx=>tx.billReturnMate).map(x=>[x.id,x.billReturnMate]);
  const v=F.recommend(r.data.plan,F.budgetAsOf(r.data),F.budgetRecommendInputs(r.data,{periods:{monthly:[]}})).payPeriodViews.find(v=>v.start===START);
  const amount=v.stackSummary?.surplus?.amount??null;
  console.log(name,JSON.stringify({pairs,amount,status:v.bills.find(b=>b.id==='alpha')?.status}));
  assert.equal(pairs.length,shouldPair?2:0,name);
  if(shouldPair){assert.equal(amount,1520,name);assert.equal(pairs[0][0],pairs[1][1]);assert.equal(pairs[1][0],pairs[0][1]);}
 }
});
