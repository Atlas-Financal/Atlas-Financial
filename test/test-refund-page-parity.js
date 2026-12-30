'use strict';
// #2806 line 5. One invented same-card refund, and the credits that must
// not be presented as refunds of the purchase on this card.
const assert=require('node:assert/strict');
const {observation,buy}=require('./test-one-doubtful-card-payment');
const Live=require('../scripts/live-plan');
const {loadStackPage,stripMarkup}=require('./lib/budget-page-harness');
const refund=(amount,extra={})=>[{day:12,account:'travelvisa',amount:-amount,category:'Groceries',payee:'Invented market',...extra}];
function other(w){
  w.debts.push({...w.debts[0],id:'cashback',label:'Invented other card'});
  w.accounts.push({...w.accounts.find(a=>a.id==='travelvisa'),id:'cashback',providerId:9102,label:'Invented other card',value:460});
  const H=require('./acceptance/harness');
  w.transactions.push(H.lm({id:61999,date:'2026-10-12',account:'cashback',providerAccountId:9102,amount:-40,category:'Groceries',payee:'Invented market'}));
}
const cases=[
  ['same-card partial',[buy(10,100),refund(40)],{},60,60,1440],
  ['same-card full',[buy(10,100),refund(100)],{},0,0,1450],
  ['other-card',[buy(10,100)],{edit:other},60,100,1440],
  ['unproved credit',[buy(10,100),refund(40,{payee:'Invented unknown',category:'Transfer'})],{},100,100,1400],
  ['no credit',[buy(10,100)],{},100,100,1400],
];
const num=s=>s?.includes('—')?null:Number(s?.replace(/[^0-9.]/g,''));
const field=(html,name)=>num(new RegExp('<dt>'+name+'</dt><dd[^>]*>([^<]*)</dd>').exec(html)?.[1]);
(async()=>{
 const facts=[];
 for(const [name,rows,opts,budget,spent,surplus] of cases){
   const {data}=Live.fromObservation(observation(20,rows,{planned:50,minimum:0,...opts}));
   assert.equal(data.liveOverlay.operatingPlan,'live');
   const page=await loadStackPage({data,periods:[]});assert.equal(page.status(),'rendered');
   const ctx=page.context(),v=ctx.recommendation.payPeriodViews.find(v=>v.role==='active');
   const line=v.stackSummary.credit.lines.find(x=>x.id==='travelvisa');
   const row=page.blockHtml('credit').match(/data-stack-sheet="card:travelvisa"[^>]*>([\s\S]*?)<\/button>/)?.[1];
   const sheet=page.sandbox.StackSheet.html(ctx,'card:travelvisa');
   const printed=[num(/class="stack-credit-x[^"]*"[^>]*>([\s\S]*?)<\/span>/.exec(row)?.[1]?.replace(/<[^>]*>/g,'')),
     num(/class="stack-credit-of[^"]*"[^>]*>([\s\S]*?)<\/i>/.exec(row)?.[1]?.replace(/<[^>]*>/g,''))];
   const actualBudget=v.householdBudget.find(x=>x.id==='groceries').spent;
   const budgetSheet=stripMarkup(page.sandbox.StackSheet.html(ctx,'budget:groceries')||'').replace(/\s+/g,' ');
   facts.push({name,surplus:v.stackSummary.surplus,budget:actualBudget,deduction:line.deduction,target:line.target,spent:line.spent,paid:line.paid,
     still:line.stillToPayBack,coverage:ctx.recommendation.cardPurchaseCoverage,repayment:line.currentPurchaseRepayment});
   if(process.argv.includes('--financial'))continue;
   assert.equal(actualBudget,budget,name+' Budget');
   assert.equal(v.stackSummary.surplus.amount,surplus,name+' Surplus');
   assert.equal(line.deduction.amount,0,name+' financial deduction unchanged');
   if(name.startsWith('same-card')){
     assert.equal(line.spent.amount,null,'the display proof does not rewrite financial Spent');
     assert.equal(line.currentPurchaseRepayment.amount,null,'no new financial repayment proof');
   }
   assert.deepEqual(printed,[0,spent],name+' actual row');
   assert.equal(field(sheet,'Spent'),spent,name+' sheet Spent');
   assert.equal(field(sheet,'Paid back'),0,name+' sheet Paid back');
   assert.equal(field(sheet,'Still owing'),spent,name+' sheet Still owing');
   if(name.startsWith('same-card')){
     assert.match(stripMarkup(sheet),new RegExp('−\\$'+(name.endsWith('partial')?40:100)),name+' one returned amount in sheet');
     assert.match(budgetSheet,new RegExp('−\\$'+(name.endsWith('partial')?40:100)),name+' return in Budget sheet');
   } else assert.doesNotMatch(stripMarkup(sheet),/−\$40/,name+' no false refund in card sheet');
   if(name==='other-card'){
     const receiving=page.sandbox.StackSheet.html(ctx,'card:cashback');
     assert.equal(field(receiving,'Spent'),0,'the receiving card has no purchase to reduce');
     assert.equal(field(receiving,'Paid back'),0,'the return is not payment');
     assert.doesNotMatch(stripMarkup(receiving),/−\$40/,'not a return of a purchase on that receiving card');
   }
   console.log('OK',name,'Budget',budget,'row 0 /',spent,'sheet Spent / Paid / Still owing',spent,0,spent,'Surplus',surplus);
 }
 if(process.argv.includes('--financial'))console.log(JSON.stringify(facts));
})().catch(e=>{console.error(e);process.exitCode=1});
