'use strict';
// Before execution, hand figures: each period pay 1000 and actual+planned Budget 150.
// The linked bill of 70 is counted once; return means bill stays due, 780.
// Prior gift 60 was not in earlier Budget; Bills payer 170 includes current bill 70,
// minimum 40 and old gift 60, hence 1000-150-70-100=680.
// Prior ordinary 60 was already deducted, so same Bills transfer leaves 740.
// Without old gift, same payment still leaves 680 (60 extra debt reduction).
// A card refund does not return money to Bills; Bills 100 still means 750.
const assert=require('node:assert/strict'),test=require('node:test'),A=require('./test-savings-gift-repaid-before-bills');
const Refresh=require('../scripts/period-history-refresh-capture'),Timer=require('../scripts/period-history-auto-capture');
const {row,gift,food,sent,CARD,BILLS,TAG,STARTS,ENDS,CLOSED}=A;
const opts={income:1000,budget:150,spent:150,minimum:{date:'2026-11-01',amount:40}};
const billOptions={income:1000,budget:150,spent:150};
const billName='Invented linked bill', renamed='Renamed invented bill', due='2026-10-27';
const bill=(account,name=billName)=>row(due,account,70,name,{category:'Groceries',raw:{recurring_id:8101}});
const returned=name=>row('2026-10-28',BILLS,-70,name,{category:'Groceries',originalName:'PAYMENT RETURNED '+name});
const oldGift=gift('2026-10-20',60), ordinary=food('2026-10-20',60);
const paid=amount=>sent('2026-10-28',amount,BILLS,CARD,'card payment: Travel Visa minimum');
const giftRefund=(date,amount)=>gift(date,-amount);
function input(asOf,rows,o,billAccount) {
 const i=A.observation(asOf,rows,o);
 if(billAccount){
  i.data.plan.bills.push({id:'invented-linked',label:billName,payee:billName,amount:70,frequency:'monthly',day:27,confidence:'confirmed',payingAccount:billAccount});
  i.identity.rules.push({eventId:'invented-linked',payeePattern:billName,lunchMoneyRecurringIds:['8101'],atlasAccountId:billAccount,direction:'debit'});
  const found=i.payload.transactions.filter(tx=>[billName,renamed].includes(tx.payee)&&Number(tx.amount)>0);
  const account=i.accountMap.mappings.find(m=>m.canonical.id===billAccount);
  i.payload.recurringItems={status:'read',read:{unexpectedPaginationEvidence:false,requestedWindow:{startDate:'2026-09-25',endDate:'2026-11-30'},items:[{
    providerId:'8101',status:'reviewed',unavailableFields:[],overrides:{payee:billName},
    criteria:{startDate:due,endDate:null,granularity:'month',quantity:1,anchorDate:due,payee:billName,amount:'70.0000',currency:'cad',plaidAccountId:String(account.providerAccountId)},
    matches:{expectedOccurrenceDates:[due],missingTransactionDates:found.length?[]:[due],foundTransactions:found.map(tx=>({date:tx.date,transactionId:String(tx.id)}))}
  }]}};
 }
 return i;
}
async function four(rows,o,billAccount){
 const start=STARTS[1],end=ENDS[1],closed=input(CLOSED[1],rows,o,billAccount);
 const running=input(end,rows,o,billAccount), refresh=A.archive(),timer=A.archive(),now=()=>new Date(Date.parse(closed.payload.fetchedAt)+60000);
 await Refresh.captureOnce({input:structuredClone(closed),store:refresh,now});
 await Timer.runOnce({canonical:closed.data,period:{start,end},windowStart:closed.payload.fetchedAt,now,openStore:async()=>timer,observe:async()=>({qualified:true,evidence:{payload:closed.payload}}),buildInput:()=>structuredClone(closed)});
 return [await A.page(running,start),await A.page(closed,start),refresh.closed(start),timer.closed(start)];
}
for(const [name,rows,o,account,hand] of [
 ['native linked cash bill returned',[bill(BILLS),returned(billName)],billOptions,BILLS,780],
 ['renamed native linked cash bill returned',[bill(BILLS,renamed),returned(renamed)],billOptions,BILLS,780],
 ['old gift and linked card bill paid together',[oldGift,bill(CARD),...paid(170)],opts,CARD,680],
 ['ordinary prior card purchase and linked card bill',[ordinary,bill(CARD),...paid(170)],opts,CARD,740],
 ['no old purchase and linked card bill',[bill(CARD),...paid(170)],opts,CARD,680],
 ['old gift credit before Bills',[oldGift,giftRefund('2026-10-25',60),...paid(100)],opts,null,750],
 ['old gift partial credit before Bills',[oldGift,giftRefund('2026-10-25',30),...paid(100)],opts,null,750],
 ['old gift credit after Bills',[oldGift,...paid(100),giftRefund('2026-10-30',60)],opts,null,750],
 ['old gift partial credit after Bills',[oldGift,...paid(100),giftRefund('2026-10-30',30)],opts,null,750],
])test(name,async()=>{const got=await four(rows,o,account);console.log(name,got);assert.deepEqual(got,Array(4).fill(hand));});
