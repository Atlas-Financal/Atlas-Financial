'use strict';
// #2806 point 4, including both #2809 reviewer blockers. Invented figures only.
// Pay 2000, groceries 400, one bill 80 due on the 12th, received late.
// A single proved debit yields 1520. One additional ordinary debit yields 1440.
// A returned payment is due again, not Paid; its debit and credit net to zero.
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
  if(o.otherBill)w.bills.push({ ...bill,id:'beta',label:'Invented Beta',payee:'Invented Beta Payee',rule:{lunchMoneyRecurringIds:['8102'],lunchMoneyItemNames:['Invented Beta Ledger']},...(o.otherBill===true?{}:o.otherBill)});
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
  const w=world(o);
  // The identity has the provider recurring id only; neither bill item name nor payee is a claimed name.
  w.bills[0].payee=null;
  w.identityRules.push({eventId:'alpha',lunchMoneyRecurringIds:['8101'],atlasAccountId:o.payer||'chequing-a',direction:'debit'});
  const r=H.dataOf(w);if(r.error)throw r.error;
  const v=F.recommend(r.data.plan,F.budgetAsOf(r.data),F.budgetRecommendInputs(r.data,{periods:{monthly:[]}})).payPeriodViews;
  const view=start=>{const p=v.find(x=>x.start===start);return {surplus:p?.stackSummary?.surplus?.amount??null,bills:p?.bills?.filter(b=>b.id==='alpha'||b.id==='beta').map(b=>[b.id,b.status,b.stackBillAmount,b.actual??null,b.remaining])}};
  return {first:view(START),next:view(NEXT),...(o.asOf>='2026-11-06'?{third:view('2026-11-06')}:{}),ties:r.packet?.representedActuals?.filter(a=>a.id==='alpha').map(a=>[a.date,a.actual,a.occurrenceLink,a.paidTie])};
}

const opts={due:'2026-10-12',post:'2026-10-14',asOf:'2026-10-21',noList:true,category:'Misc'};
const note='bill paid: Invented alpha west coast', label='bill paid: Invented Alpha Net', other='bill paid: Invented Beta', ret='item: returned payment';
const row=(notes, date='2026-10-13', amount=80)=>({notes,date,amount,category:'Misc',raw:{recurring_id:8101},payee:'Renamed Shop'});
const back=(notes, amount=-80, acct='chequing-a')=>({notes,date:'2026-10-15',amount,account:acct,category:'Misc',raw:{recurring_id:8101,original_name:'NSF RETURN RENAMED SHOP'},payee:'Renamed Shop'});
const worlds=[
 ['plain',{}], ['unknown',{notes:note}], ['own plan label',{notes:label}], ['item own',{notes:'item: Invented Alpha Net'}],
 ['unknown item',{notes:'item: Invented parcel'}], ['known label',{notes:other,otherBill:true}], ['known payee',{notes:'bill paid: Invented Beta Payee',otherBill:true}],
 ['known item',{notes:'item: Invented Beta Ledger',otherBill:true}], ['card name',{notes:'bill paid: Invented card'}],
 ['no link',{notes:note,rowLink:false}], ['above',{notes:note,amount:121}], ['pending',{notes:note,pending:true}],
 ['two plain first',{notes:null,extra:[row(note,'2026-10-15')]}], ['two plain late',{notes:note,extra:[row(null,'2026-10-13')]}],
 ['two same day',{notes:note,extra:[row(null,'2026-10-14')]}], ['two label clearer',{notes:note,extra:[row(label,'2026-10-13')]}],
 ['two unknown',{notes:note,extra:[row('bill paid: Invented unknown','2026-10-13')]}], ['two plain',{notes:null,extra:[row(null,'2026-10-13')]}],
 ['return plain plain',{notes:null,extra:[back(null)]}], ['return plain unknown',{notes:null,extra:[back(ret)]}],
 ['return unknown plain',{notes:note,extra:[back(null)]}], ['return unknown unknown',{notes:note,extra:[back(ret)]}],
 ['return label unknown',{notes:label,extra:[back(ret)]}], ['return names another',{notes:note,extra:[back(other)],otherBill:true}],
 ['return wrong amount',{notes:note,extra:[back(ret,-70)]}], ['return wrong account',{notes:note,extra:[back(ret,-80,'chequing-b')]}]
];
const expected = [
 [1520,'PAID'],[1520,'PAID'],[1520,'PAID'],[1520,'PAID'],[1520,'PAID'],
 [1360,'still due'],[1360,'still due'],[1440,'still due'],[1440,'still due'],
 [1440,'still due'],[1399,'still due'],[1520,'pending'],
 [1440,'PAID'],[1440,'PAID'],[1440,'PAID'],[1440,'PAID'],[1360,'still due'],[1360,'still due'],
 [1520,'still due'],[1520,'still due'],[1520,'still due'],[1520,'still due'],[1520,'still due'],
 [1440,'PAID'],[1520,'PAID'],[1520,'PAID']
];
assert.equal(expected.length, worlds.length);
worlds.forEach(([name,overrides],i)=>test(name,()=>{
  const got=figures({...opts,...overrides}), [surplus,status]=expected[i], bill=got.first.bills.find(b=>b[0]==='alpha');
  assert.deepEqual([got.first.surplus,bill[1],bill[2],bill[3],bill[4]],
    [surplus,status,80,status==='PAID'?80:null,status==='PAID'?0:80]);
  assert.equal(got.ties.filter(t=>t[3]===true).length,status==='PAID'?1:0);
  if (status==='PAID') assert.deepEqual(got.ties.filter(t=>t[3]===true)[0].slice(0,2),['2026-10-12',80]);
}));
for (const found of [false,true]) for (const payer of ['chequing-a','card-a']) for (const asOf of ['2026-10-21','2026-10-25']) {
  test('the native route keeps its amount, date and provenance: '+[found,payer,asOf].join(' '),()=>{
    const common={...opts,found,payer,asOf,noList:false};
    const plain=figures(common), noted=figures({...common,notes:note});
    assert.deepEqual(plain.first,{surplus:1520,bills:[['alpha','PAID',80,80,0]]});
    assert.deepEqual(plain.ties,[['2026-10-12',80,found?'provider-matched':undefined,true]]);
    assert.deepEqual(noted.first,plain.first);
    assert.deepEqual(noted.ties,plain.ties);
  });
}


for(const found of [false,true]) test('1.5x range boundary preserves exact linked receipt: '+found,()=>{
  const common={...opts,noList:false,found,amount:120};
  const plain=figures(common), noted=figures({...common,notes:note});
  assert.deepEqual(plain.first,{surplus:1480,bills:[['alpha','PAID',120,120,0]]});
  assert.deepEqual(plain.ties,[['2026-10-12',120,found?'provider-matched':undefined,true]]);
  assert.deepEqual(noted.first,plain.first); assert.deepEqual(noted.ties,plain.ties);
});

// Reviewer #2887: exact full descriptor and unique debit link, with or
// without the recurring-items read; the return itself has no link.
for(const noList of [false,true]) for(const notes of [null,note]) test('unlinked exact bank return '+[noList,notes].join(' '),()=>{
  const payee='INVENTED ALPHA NET PAD';
  const credit={...back(null),payee,raw:{original_name:'PAYMENT RETURNED '+payee}};
  const got=figures({...opts,noList,payee,raw:{original_name:payee},notes,extra:[credit]});
  assert.deepEqual(got.first,{surplus:1520,bills:[['alpha','still due',80,null,80]]});
  assert.equal(got.ties.filter(t=>t[3]===true).length,0);
});
test('stronger plain receipt wins over nearer weak note',()=>{
  const got=figures({...opts,post:'2026-10-16',amount:100,notes:null,extra:[row(note,'2026-10-13')]});
  assert.deepEqual(got.first,{surplus:1420,bills:[['alpha','PAID',100,100,0]]});
  assert.deepEqual(got.ties,[['2026-10-12',100,undefined,true]]);
});
