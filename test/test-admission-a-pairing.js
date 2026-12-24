'use strict';
// Astra admission s1, invented inputs. AMENDMENTS-EXPORT lines 122, 134, 313.
// Income 1400 less max(400 planned, 410 spent on B plus the purchases on A).
const assert=require('node:assert/strict');
const H=require('./acceptance/harness'), Live=require('../scripts/live-plan'), F=require('../public/forecast');
const active=a=>a.payPeriodViews.find(v=>v.role==='active');
const advise=d=>F.recommend(d.plan,F.budgetAsOf(d),F.budgetRecommendInputs(d));
const A='travelvisa', B='cashback', day='2026-10-14', id='4242';
function world({date=day,opening=true,plan=400,cards=[A,B,'tdcc','triangle','mbna'],stale=false,bank=2000}={}) {
 const w=H.baseWorld(date);
 w.budget=[{id:'groceries',label:'Groceries',class:'essential',plannedPayday:plan,confidence:'confirmed',from:['Groceries']}];
 w.accounts[0].value=bank;
 w.categories.push({id:111,name:'Credit Card Payment',exclude_from_totals:true});
 const sync=d=>({plaid_last_successful_update:d+'T12:00:00.000Z',status:'active'});
 for (const a of w.accounts) a.raw=sync(date);
 w.debts=[];
 for(const [n,key] of cards.entries()){
   const label=['Travel','Cash Back','Emerald','Triangle','MBNA'][n];
   w.accounts.push({id:key,providerId:9101+n,role:'revolving-credit',collection:'debts',label,value:800,balanceDate:stale&&key===A?'2026-10-10':date,raw:sync(stale&&key===A?'2026-10-10':date)});
   w.debts.push({id:key,label,balance:140,limit:5000,minPayment:25,apr:19.99});
 }
 if(opening) w.planPatch=p=>{p.cardPurchaseCoverage={rule:'aggregate-per-card-per-pay-period',opening:{confirmed:true,asOf:'2026-10-09',currency:'cad',fundingAccountId:'chequing-a',purchases:[]},payDownOnly:[]}};
 for(const when of ['2026-09-25','2026-10-09','2026-10-23'].filter(d=>d<=date))
   tx(w,'chequing-a',-1400,{date:when,payee:'Invented employer',category:'Payroll'});
 return w;
}
function tx(w,key,amount,extra={},fields={}) {
 const r=H.lm({account:key,id:95001+w.transactions.length,providerAccountId:w.accounts.find(x=>x.id===key).providerId,
 date:'2026-10-11',payee:'Invented Market',amount,category:'Groceries',...extra});
 Object.assign(r,fields);w.transactions.push(r);return r;
}
function observe(w,mutate=()=>{}) {
 H.productionOpening(w);
 const plan=H.planOf(w),payload=H.rawPayload(w),accountMap=H.accountMapOf(w),identity=H.identityOf(w),canonical=H.canonicalOf(w,plan);
 mutate(payload,canonical);
 const {data,report}=Live.fromObservation({data:canonical,payload,accountMap,identity});
 return data;
}
let failures=0;
for (const [label, pending, posted, link, expected] of [
  ['distinct',45,45,false,900], // 1400 - 410 - 45 - 45
  ['distinct credit',45,45,false,900],
  ['linkedHold',45,35,true,945], // 1400 - 410 - max(45,35)
  ['linked reversed order',45,35,true,945],
  ['linked cents',45.01,35.02,true,944.99],
  ['linked alone',45,35,true,945],
  ['linked colliding credit',45,35,true,945],
  ['linked double',70,35,true,920],
  ['payroll twin',45,45,false,900],
  ['same description',45,45,false,900],
  ['linked reverse',35,45,true,945],
  ['linked equal',45,45,true,945],
  ['final posted only',null,35,true,955],
  ['both posted',45,45,false,900],
  ['different merchant',45,45,false,900],
  ['no bank ids',45,45,false,900],
  ['unlinked unequal',45,35,false,910],
]) {
  const w=world({cards:[A,B]});
  tx(w,B,410);
  if(pending!==null) tx(w,A,pending,{pending:label!=='both posted'},label==='no bank ids'?{}:{plaidTransactionId:'p001'});
  tx(w,A,posted,label==='different merchant'?{payee:'Other invented shop'}:{},
    label==='no bank ids'?{}:{plaidTransactionId:'s001',...(link?{plaidPendingTransactionId:'p001'}:{})});
  if(label==='distinct credit') tx(w,A,-45,{pending:true,category:null,payee:'Invented issuer'});
  if(label==='linkedHold') tx(w,A,-25,{pending:true,category:null,payee:'Invented issuer'},{id:95100});
  if(label==='payroll twin') tx(w,'chequing-a',-1400,{date:'2026-10-09',pending:true,payee:'Invented employer',category:'Payroll'});
  if(label==='linked colliding credit') tx(w,A,-10,{pending:true,category:null,payee:'Invented issuer'});
  if(label==='same description') for(const r of w.transactions.filter(r=>r.plaid_account_id===9101)) r.original_name='INVENTED MARKET';
  if(label==='linked reversed order') w.transactions.reverse();
  const data=observe(w);
  const packet=data.liveOverlay.currentPeriodActuals;
  if(label==='payroll twin') assert.equal(packet.transactions.filter(r=>r.amount===-1400 && r.date==='2026-10-09').length,2);
  try {
  if(label==='linked alone') {
    const legs=packet.transactions.filter(r=>r.account===A);
    assert.equal(legs.find(r=>r.pending)?.amount,10);
    assert.equal(legs.find(r=>!r.pending)?.amount,35);
    assert.equal(new Set(legs.map(r=>r.coverageRef)).size,2);
  }
  const stack=active(advise(data)).stackSummary;
  console.log(label,stack.surplus.amount,'expected',expected);
    assert.equal(stack.surplus.terms.income,1400);
    assert.equal(stack.surplus.amount,expected);
    assert.equal(stack.surplus.terms.household,Math.round((1400-expected)*100)/100);
    const card=stack.credit.lines.find(row=>row.id===A).creditRow;
    assert.equal(card.total,Math.round((990-expected)*100)/100);
    if(['distinct','linked alone'].includes(label)) assert.equal(card.held,false);
    if(label==='linkedHold') {
      const scoped=active(advise({...data,liveOverlay:{...data.liveOverlay,scopedCardRefresh:true}}));
      assert.equal(scoped.stackSummary.credit.lines.find(row=>row.id===A).creditRow.held,true);
    }
  } catch(e) { failures++; console.error(label,e.message); }
}
assert.equal(failures,0);
