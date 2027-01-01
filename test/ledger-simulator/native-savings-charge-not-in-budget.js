'use strict';
// #2918: hand: funded yearly bill $3,000 or reserve $6,000; income $5,000,
// one Budget pot $2,500; no Bills, Mortgage or Credit deduction. A proved
// goal-tagged card purchase belongs to Savings, never also Other spending;
// $5,000 - max($2,500, $0) = $2,500 running, $5,000 - $0 = $5,000 finished.
// Paid by us remains spending: $2,000 / -$1,000; untagged card purchases too.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness'), Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const A='2027-02-10', R='2027-07-01', PAID=7799, CARD=9101, TAGS={annual:7721,reserve:7722}, NAMES={annual:'Invented annual',reserve:'Invented reserve'};
const lm=x=>H.lm(x.account==='travelvisa'?{...x,account:'none',providerAccountId:CARD}:x);
const dates=(anchor,until)=>{const out=[];for(let t=Date.parse(anchor);t<=Date.parse(until);t+=14*86400000)out.push(new Date(t).toISOString().slice(0,10)); return out};
const goal=(id,label,date,amount,more={})=>({id,label,date,amount,confidence:'confirmed',sinkingFund:true,...more});
function world(day, {charge=0, which='annual', fromPay=false, untagged=false, pending=false}={}) {
  const w=H.baseWorld(day), cost=which==='annual'?3000:6000, due=which==='annual'?A:R;
  const kind=which==='annual'?'yearly-bill':'budget-reserve';
  w.income[0].amount=5000;
  w.budget=[{id:'groceries',label:'Invented Budget',class:'essential',plannedPayday:2500,confidence:'confirmed',from:['Groceries']}];
  w.savingsPool=true;
  w.accounts.find(a=>a.id==='savings').value=cost+1000;
  w.accounts.push({id:'travelvisa',providerId:CARD,role:'revolving-credit',collection:'debts',label:'Invented card',value:pending?0:charge,held:true,raw:{credit_limit:20000}});
  w.debts=[{id:'travelvisa',label:'Invented card',structure:'Revolving',secured:false,balance:pending?0:charge,pending:0,rate:.2,limit:20000,evidenceDate:day,statementCloseDay:9}];
  for(const a of w.accounts)a.raw={...a.raw,status:'active',plaid_last_successful_update:day+'T18:00:00Z',last_fetch:day+'T18:00:00Z'};
  w.commitments=[goal('following','Invented following','2027-08-15',5000)];
  if(which==='annual')w.bills=[{id:'annual',label:NAMES.annual,amount:cost,frequency:'yearly',month:2,day:10,firstDue:A,payingAccount:'chequing-a',jointCash:false,confidence:'confirmed'}];
  else w.budget.push({id:'reserve',label:NAMES.reserve,class:'reserve',plannedAmount:cost,planningDate:R,confidence:'confirmed'});
  w.tags=[{id:TAGS[which],name:'Invented goal tag'},{id:PAID,name:'Paid by us'}];
  w.links=[{tagId:TAGS[which],goalRef:{kind,id:which},occurrenceDate:due,effectiveFrom:'2027-01-01',effectiveThrough:which==='annual'?'2027-03-31':'2027-07-31'}];
  w.transactions=dates('2026-10-09',day).map(date=>lm({date,amount:-5000,category:'Payroll',account:'chequing-a',payee:'Invented employer'}));
  if(charge&&due<=day)w.transactions.push(lm({date:due,amount:charge,category:'Uncategorised',account:'travelvisa',payee:'Invented shop',pending,tagIds:untagged?[]:[TAGS[which],...(fromPay?[PAID]:[])]}));
  w.planPatch=p=>{
    p.savingsEarmarks.pools[0].goalRefs.push({kind,id:which});
    p.cardPurchaseCoverage={rule:'aggregate-per-card-per-pay-period',...require('../fixtures/card-coverage-opening')('2026-10-09')};
  };
  return w;
}
function input(day,opts={}) {
 const w=world(day,opts);
 H.productionOpening(w);
 const accountMap=H.accountMapOf(w);accountMap.savingsLinks.paidByUsTagId=PAID;
 return {data:H.canonicalOf(w,H.planOf(w)),payload:H.rawPayload(w),accountMap,identity:H.identityOf(w),periods:{monthly:[]}};
}

async function read(day, opts) {
  const i = input(day, opts);
  const { data } = Live.fromObservation(i);
  assert.equal(data.liveOverlay.applied, true);
  const page = await loadStackPage({data, periods:{monthly:[]}});
  assert.equal(page.status(), 'rendered');
  return page.context().recommendation.payPeriodViews;
}
async function proveNativeSavingsChargeNotInBudget() {
  const failures = [];
  for (const [which, due, close, cost] of [['annual', A, '2027-02-12', 3000], ['reserve', R, '2027-07-02', 6000]]) {
    for (const [name, opts, expected, spent] of [
      ['empty', {}, 2500, 0],
      ['full', {charge:cost}, 2500, 0],
      ['partial', {charge:1000}, 2500, 0],
      ['pending', {charge:cost,pending:true}, 2500, 0],
      ['from-pay', {charge:cost,fromPay:true}, 5000-cost, cost],
      ['untagged', {charge:cost,untagged:true}, 5000-cost, cost],
    ]) {
      const views = await read(due, {which,...opts});
      const active = views.find(v=>v.role==='active'), stack=active.stackSummary;
      const claim=stack.savings.items.find(item=>item.id.endsWith(':'+which));
      const actual=[stack.surplus.amount, stack.surplus.terms.household, (stack.budgetRows||active.householdBudget).filter(row=>!row.informational).reduce((n,row)=>n+row.spent,0), claim?.needed, claim?.saved];
      const hand=[expected,5000-expected,spent,cost,cost];
      if(JSON.stringify(actual)!==JSON.stringify(hand)) failures.push([which,name,hand,actual]);
      // The charge is never in the next period's Budget.
      const next = views.find(v=>v.timelineRole==='next');
      assert.equal(next.stackSummary.surplus.amount,2500,which+' '+name+' next');
    }
    const views=await read(close,{which,charge:cost});
    const finished=views.find(v=>v.start<=due&&due<=v.end);
    const actual=finished.stackSummary.surplus.amount;
    if(actual!==5000) failures.push([which,'finished',5000,actual]);
  }
  assert.deepEqual(failures,[],JSON.stringify(failures));
}
module.exports={proveNativeSavingsChargeNotInBudget};
if(require.main===module)proveNativeSavingsChargeNotInBudget().then(()=>console.log('PASS #2918 native Savings card membership'),e=>{console.error(e);process.exitCode=1});
