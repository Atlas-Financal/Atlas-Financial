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
function figures(o){
  H.resetCaptures();
  const w=world(o), r=H.dataOf(w);if(r.error)throw r.error;
  const v=F.recommend(r.data.plan,F.budgetAsOf(r.data),F.budgetRecommendInputs(r.data,{periods:{monthly:[]}})).payPeriodViews;
  const view=start=>{const p=v.find(x=>x.start===start);return {surplus:p?.stackSummary?.surplus?.amount??null,bills:p?.bills?.filter(b=>b.id==='alpha'||b.id==='beta').map(b=>[b.id,b.status,b.stackBillAmount,b.actual??null,b.remaining])}};
  return {first:view(START),next:view(NEXT),...(o.asOf>='2026-11-06'?{third:view('2026-11-06')}:{}),ties:r.packet?.representedActuals?.filter(a=>a.id==='alpha').map(a=>[a.date,a.actual,a.occurrenceLink,a.paidTie])};
}
const positives=[
  ['explicit linked exact',{},1520],
  ['card different price +20, unowned item', {payer:'card-a',amount:100,ruleLink:false},1500],
  ['card different price -20, unowned item', {payer:'card-a',amount:60,ruleLink:false},1540],
  ['renamed linked item',{ruleLink:false},1520],
  ['paid from Weekly not Bills',{account:'chequing-b',amount:100},1500],
  ['paid from card not Bills',{account:'card-a',amount:60},1540],
  ['card exact',{account:'card-a'},1520],
  ['paid from Bills not card',{payer:'card-a',account:'chequing-a'},1520],
  ['linked and unrelated equal extra',{extra:[{}]},1440],
  ['two linked equal, provider names one',{extra:[{raw:{recurring_id:8101}}]},1440],
  ['unique found-list, no row link',{rowLink:false},1520],
  ['unique exact found-list on Weekly',{account:'chequing-b',ruleLink:false,rowLink:false},1520],
  ['unique exact found-list on card',{account:'card-a',ruleLink:false,rowLink:false},1520],
  ['linked 100 and unrelated 100',{amount:100,extra:[{amount:100}]},1400],
  ['native pending twin of the same receipt',{raw:{plaid_metadata:{transaction_id:'posted',pending_transaction_id:'pending',pending:false}},extra:[{pending:true,raw:{plaid_metadata:{transaction_id:'pending',pending:true}}}]},1520],
  ['distinct pending with separate native id',{raw:{plaid_metadata:{transaction_id:'posted',pending_transaction_id:'other-predecessor',pending:false}},extra:[{pending:true,raw:{plaid_metadata:{transaction_id:'separate',pending:true}}}]},1440],

];
test('uniquely paired receipt: actual once, extra remains spending',()=>{
  for(const [name,o,hand] of positives){const got=figures(o);console.log(name,JSON.stringify(got));assert.equal(got.first.surplus,hand,name);}
});
test('unproved, contradictory, pending, returned, ambiguous or missing receipt does not establish a new native claim',()=>{
  const negatives=[
    ['two found for one due',{ruleLink:false,extra:[{raw:{recurring_id:8101}}],list:[{date:'2026-10-12',transactionId:'3'},{date:'2026-10-12',transactionId:'20'}]}],
    ['found-list different price',{ruleLink:false,rowLink:false,amount:60}],
    ['found-list 100 and unrelated 100',{ruleLink:false,rowLink:false,amount:100,extra:[{amount:100}]}],
    ['unlinked 60 no found',{amount:60,found:false,rowLink:false}],
    ['unlinked 100 no found',{amount:100,found:false,rowLink:false}],
    ['linked 60 fully returned',{ruleLink:false,amount:60,extra:[{amount:-60,date:'2026-10-13',originalName:'PAD RETURN',raw:{recurring_id:8101}}]}],
    ['conflicting plan item',{ruleLink:false,otherBill:true}],
    ['wrong currency',{ruleLink:false,raw:{currency:'usd'}}],
    ['transfer',{ruleLink:false,category:'Transfer',raw:{kind:'transfer'}}],
    ['truncated found-list',{rowLink:false,truncated:true}],
    ['row/list conflict',{raw:{recurring_id:8102}}],
    ['one receipt listed twice',{ruleLink:false,expected:['2026-10-12','2026-11-12'],missing:[],list:[{date:'2026-10-12',transactionId:'3'},{date:'2026-10-12',transactionId:'3'}]}],
    ['pending only',{ruleLink:false,pending:true}],
    ['unproved same-price hold',{rowLink:false,raw:{plaid_metadata:{transaction_id:'posted',pending:false}},extra:[{pending:true,raw:{plaid_metadata:{transaction_id:'possibly-separate',pending:true}}}]}],
    ['not found, no link',{found:false,rowLink:false}],
  ];
  for(const [name,o] of negatives){const got=figures(o);console.log(name,JSON.stringify(got));assert.ok(!(got.ties||[]).some(t=>t[2]==='provider-matched'&&t[3]===true),name);}
  // 2000 income, 400 already spent and 80 bill still due: unproved debit stays ordinary spending.
  for(const [o,hand] of [[{ruleLink:false,rowLink:false,amount:60},1460],[{ruleLink:false,rowLink:false,amount:100,extra:[{amount:100}]},1320]]) assert.equal(figures(o).first.surplus,hand);
});
test('early provider pair belongs to due period only; no pairing is not new authority',()=>{
  for(const [name,o,first,next] of [
    ['three days early',{due:'2026-10-24',post:'2026-10-21',asOf:'2026-10-26',planned:110,amount:110,ruleLink:false},1600,1490],
    ['twelve days early',{due:'2026-10-24',post:'2026-10-12',asOf:'2026-10-26',planned:110,amount:110,ruleLink:false},1600,1490],
    ['sixteen days early',{due:'2026-10-28',post:'2026-10-12',asOf:'2026-10-29',planned:110,amount:110,ruleLink:false},1600,1490],
    ['mortgage uniquely paired',{due:'2026-10-24',post:'2026-10-12',asOf:'2026-10-26',planned:1300,amount:1300,mortgage:true,ruleLink:false},1600,300],
    ['mortgage link no pairing',{due:'2026-10-24',post:'2026-10-12',asOf:'2026-10-26',planned:1300,amount:1300,mortgage:true,ruleLink:false,found:false},300,300],
    ['separate extra then due payment',{due:'2026-10-24',post:'2026-10-24',asOf:'2026-10-26',planned:1300,amount:1300,mortgage:true,ruleLink:false,extra:[{amount:1300,date:'2026-10-12',raw:{recurring_id:8101}}]},300,300],
    ['early returned and replaced on due date',{due:'2026-10-24',post:'2026-10-24',asOf:'2026-10-26',planned:110,amount:110,ruleLink:false,extra:[{amount:110,date:'2026-10-12',raw:{recurring_id:8101}},{amount:-110,date:'2026-10-13',raw:{recurring_id:8101},originalName:'PAD RETURN'}]},1600,1490],
  ]){ const got=figures(o);console.log(name,JSON.stringify(got));assert.deepEqual([got.first.surplus,got.next.surplus],[first,next],name);}
});

test('a late found-list receipt settles the preceding occurrence, not the missing current one',()=>{
  const got=figures({due:'2026-10-12',post:'2026-11-05',asOf:'2026-11-15',planned:90,amount:55,expected:['2026-10-12','2026-11-12'],missing:['2026-11-12']});
  console.log('prior lower actual and current missing',JSON.stringify(got));
  assert.deepEqual(got.ties.map(t=>t.slice(0,2)),[['2026-10-12',55]]);assert.deepEqual([got.first.surplus,got.next.surplus],[1545,1600]);
  assert.equal(got.third.bills[0][1],'still due');assert.equal(got.third.surplus,1510);
});

// #2837 decision: true row identity binds the actual; exact amount rule holds the remaining planned amount.
test('native linked exact rule retains unpaid amount, overpayment actual wins',()=>{
  for(const payer of ['chequing-a','card-a']) for(const [amount,hand] of [[1,1520],[60,1520],[100,1500]]){
    const got=figures({amount,ruleAmount:true,payer}); console.log('exact linked',payer,amount,JSON.stringify(got));assert.equal(got.first.surplus,hand);assert.equal(got.ties[0][1],amount);
    assert.deepEqual(got.first.bills[0].slice(3),[amount,Math.max(0,80-amount)]);
  }
});
