'use strict';
const { stripUnconfirmedBills } = require('./lib/unconfirmed-bills-addition');
const { stripMissingDeposit, omitTrustOnPeriods } = require('./lib/missing-deposit-addition');
const { stripPaydaySchedule: stripPayday } = require('./lib/payday-schedule-addition');
const { stripBankCheck } = require('./lib/bank-check-addition');
const { stripUpcomingAnnualBills } = require('./lib/upcoming-annual-bills-addition');
const stripPaydaySchedule = advice => { const out = stripBankCheck(stripPayday(advice).advice); stripUpcomingAnnualBills(out.advice); return out; };
// Independent invented original plans/observations. No production data or
// proposed assignments become contribution evidence.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const F=require('../public/forecast');
const fx=require('./fixtures/budget-surface-data');
const clone=x=>JSON.parse(JSON.stringify(x));
const asOf='2026-08-20',start='2026-08-14',end='2026-08-27';
const observed={observationAsOf:asOf,coverageStart:start,coverageThrough:asOf,
  pendingCoverage:'complete',transactionCoverage:'complete',transactions:[]};
function fixture(){return {start,end,role:'active',timelineRole:'current',
  spendingCycle:{start,end},income:[{id:'pay',date:start,planned:1000,amount:1000,
    actual:-1120,status:'received',settlement:'represented',confidence:'confirmed'}],
  bills:[{id:'paid',date:'2026-08-15',planned:40,amount:40,actual:55,status:'PAID',settlement:'represented',confidence:'confirmed'},
    {id:'next',date:'2026-08-24',planned:70,amount:70,actual:0,status:'still due',settlement:'upcoming',confidence:'confirmed'}],
  householdBudget:[{id:'groceries',planned:120,spent:150,recon:[]},
    {id:'fuel',planned:80,spent:15,recon:[]},{id:'other-spending',planned:null,spent:7,otherSpending:true,recon:[]}],
  totalBillsThisPeriod:125,paidBills:55,budgetHold:237};}
const plan=fx.canonical().plan;
function publish(period=fixture(),packet=observed){return F.budgetPeriodProgress(plan,asOf,period,{currentPeriodActuals:packet});}
const p=publish();
const down=fixture();down.operatingPlanUnavailable=true;
for(const key of ['income','bills','household','savings']){
  assert.equal(publish(down)[key].actual.amount,null,'unavailable plan cannot retain actionable actuals '+key);
  assert.equal(publish(down)[key].planned.amount,null,'unavailable plan cannot retain an actionable original plan '+key);
}
assert.deepEqual([p.income.actual.amount,p.income.planned.amount],[1120,1000]);
assert.deepEqual([p.bills.actual.amount,p.bills.planned.amount],[55,110],'actual 55 must not replace original planned 40');
assert.deepEqual([p.household.actual.amount,p.household.planned.amount],[172,200],'150 + 15 + Other 7; original 120 + 80, never reserve 237');
assert.deepEqual([p.household.delta?.amount,p.household.delta?.magnitude,p.household.delta?.direction],
  [28,28,'left'],'20000 - (15000 + 1500 + 700) = 2800 cents of combined comparison');
for(const [planned,spent,signed,direction] of [[925,247.63,677.37,'left'],[925,925,0,'left'],
  [925,1144.56,-219.56,'over'],[925.99,926,-0.01,'over'],[100,99.01,0.99,'left'],[0,0,0,'left'],[0,0.01,-0.01,'over']]){
  const r=fixture();r.householdBudget=[{id:'invented-total',planned,spent,recon:[]}];
  const before=JSON.stringify(r),delta=publish(r).household.delta;
  assert.deepEqual([delta.amount,delta.magnitude,delta.direction,delta.trust,delta.completeness],
    [signed,Math.abs(signed),direction,'calculated','complete'],'independent exact-cent combined delta');
  assert.equal(Object.is(delta.amount,-0),false);assert.equal(Object.is(delta.magnitude,-0),false);
  assert.equal(JSON.stringify(r),before,'comparison never mutates source totals');
}
for(const [kind,change] of [['estimated-plan',r=>{r.householdBudget[0].plannedTrust='estimated';}],
  ['estimated-actual',r=>{r.householdBudget[0].trust='estimated';}],
  ['pending',r=>{r.householdBudget[0].recon=[{pending:true,amount:150}];}]]){
  const r=fixture();change(r);const delta=publish(r).household.delta;
  assert.equal(delta.trust,'estimated',kind+' cannot promote the difference');assert.equal(delta.amount,28);
}
for(const packet of [{...observed,transactionCoverage:'truncated'},{...observed,pendingCoverage:'unknown'},
  {...observed,transactions:null},{...observed,coverageStart:null}]){
  const delta=publish(fixture(),packet).household.delta;
  assert.deepEqual([delta.amount,delta.magnitude,delta.direction,delta.completeness],[null,null,null,'unavailable'],
    'missing or incomplete evidence cannot supply a precise remaining comparison');
}
assert.equal(p.household.actual.completeness,'complete');
const signedPayments=fixture();signedPayments.bills[0].actual=-12;
assert.equal(publish(signedPayments).bills.actual.amount,-12,'bill reversal never becomes a positive paid amount');
const signedIncome=fixture();signedIncome.income[0].actual=12;
assert.equal(publish(signedIncome).income.actual.amount,12,'positive normalized benefit receipt follows the shared incumbent income selector');
const otherIncome=fixture();otherIncome.income.push({id:'one-off',date:'2026-08-19',planned:25,amount:25,
  actual:35,status:'received',settlement:'represented',otherIncome:true});
assert.deepEqual([publish(otherIncome).income.actual.amount,publish(otherIncome).income.planned.amount],[1155,1025],
  'incumbent Other Income already publishes positive inflow, distinct from raw named-income credits');
otherIncome.income[1].planned=0;
assert.equal(publish(otherIncome).income.planned.amount,1000,'unexpected Other Income cannot inflate the original scheduled denominator');
for(const spent of [0,200,275,-20]){const r=fixture();r.householdBudget=[{id:'groceries',planned:200,spent,recon:[]}];
  const q=publish(r);assert.equal(q.household.actual.amount,spent);assert.equal(q.household.planned.amount,200);}
for(const field of ['planned','actual'])for(const bad of [null,'40',NaN,Infinity,...(field==='planned'?[-1]:[])]){
  const r=fixture();r.bills[0][field]=bad;const q=publish(r);
  if(field==='planned')assert.equal(q.bills.planned.amount,null);
  else {assert.equal(q.bills.actual.completeness,'partial');assert.equal(q.bills.actual.amount,0);}
}
const absent=fixture();delete absent.bills[0].planned;
assert.equal(publish(absent).bills.planned.amount,110,'only absent legacy plan follows amount');
for(const trust of [null,'unknown','unavailable','untrusted'])for(const key of ['plannedTrust','actualTrust']){
  const r=fixture();r.bills[0][key]=trust;const q=publish(r);
  assert.equal(key==='plannedTrust'?q.bills.planned.amount:q.bills.actual.completeness,key==='plannedTrust'?null:'partial');
}
for(const trust of [null,'unknown','unavailable','untrusted']){
  const r=fixture();r.householdBudget[0].trust=trust;
  assert.equal(publish(r).household.actual.amount,null);assert.equal(publish(r).household.planned.amount,null);
}
for(const mode of ['missing','partial','truncated','posted-only','no-start','no-transactions','missing-date','missing-amount','no-observation-date','future-observation','future-coverage','currency-unconfirmed']){
  let packet=clone(observed);
  if(mode==='missing')packet=null;
  if(mode==='partial')packet.coverageStart='2026-08-19';
  if(mode==='truncated')packet.transactionCoverage='truncated';
  if(mode==='posted-only')packet.pendingCoverage='partial';
  if(mode==='no-start')delete packet.coverageStart;
  if(mode==='no-transactions')delete packet.transactions;
  if(mode==='missing-date')packet.transactions=[{amount:5}];
  if(mode==='missing-amount')packet.transactions=[{date:start,amount:null}];
  if(mode==='no-observation-date')packet.observationAsOf=null;
  if(mode==='future-observation')packet.observationAsOf='2026-08-21';
  if(mode==='future-coverage')packet.coverageThrough='2026-08-21';
  if(mode==='currency-unconfirmed')packet.currencyUnconfirmed=[{id:'invented-currency'}];
  const q=publish(fixture(),packet);
  assert.equal(q.household.actual.completeness,mode==='posted-only'?'partial':'unavailable',mode);
  assert.equal(q.income.planned.amount,1000,'missing actuals cannot erase original plan');
}
for(const state of ['pending','unverified','unknown','not-relied-upon']){
  const r=fixture();r.bills[0].settlement=state;
  assert.equal(publish(r).bills.actual.completeness,'partial','contradictory paid/'+state);
}
const pending=fixture();pending.householdBudget[0].recon=[{pending:true,amount:150}];
assert.equal(publish(pending).household.actual.trust,'estimated');
assert.equal(publish(pending).household.actual.includesPending,true);
const future=fixture();Object.assign(future,{start:'2026-08-28',end:'2026-09-10',role:'future',projected:true,timelineRole:'next'});
for(const key of ['income','bills','household','savings'])assert.equal(publish(future)[key].actual.amount,null,'future '+key);
const past=fixture();Object.assign(past,{start:'2026-07-31',end:'2026-08-13',role:'lookback',timelineRole:'past',
  spendingCycle:{start:'2026-07-31',end:'2026-08-13'},income:[],bills:[]});
assert.equal(publish(past).household.actual.amount,null,'current-only coverage does not prove history');
const oldPacket={...observed,coverageStart:'2026-07-31',coverageThrough:asOf};
assert.equal(publish(past,oldPacket).household.actual.amount,172,'exact historical coverage');
assert.equal(publish(past,oldPacket).household.planned.amount,null,'current category targets do not prove a historical original plan');
const revisedPast=clone(past);revisedPast.householdBudget[0].planned=613.27;
assert.equal(publish(revisedPast,oldPacket).household.planned.amount,null,'a later target edit cannot rewrite a completed period denominator');
assert.equal(publish(revisedPast,oldPacket).household.actual.amount,172,'target edits do not change the observed historical numerator');
const earlyPaid=fixture();Object.assign(earlyPaid.bills[1],{actual:70,status:'PAID',settlement:'represented'});
assert.equal(publish(earlyPaid).bills.actual.amount,55+70,'confirmed early payment counts in its selected-period occurrence before the scheduled due date');
assert.equal(publish(earlyPaid).bills.planned.amount,40+70,'early actual never replaces the original denominator');
for(const contradiction of ['pending','unverified','unknown','not-relied-upon']){
  const badEarly=clone(earlyPaid);badEarly.bills[1].settlement=contradiction;
  assert.equal(publish(badEarly).bills.actual.amount,55,'early '+contradiction+' cannot become confirmed paid');
  assert.equal(publish(badEarly).bills.actual.completeness,'partial');
}
const unknownEarly=clone(earlyPaid);unknownEarly.bills[1].actual=null;
assert.equal(publish(unknownEarly).bills.actual.amount,55,'unknown early actual never falls back to its scheduled amount');
unknownEarly.bills[1].actual=70;unknownEarly.bills[1].actualTrust=null;
assert.equal(publish(unknownEarly).bills.actual.amount,55,'invalid early-payment trust stays withheld');
const futurePaid=clone(earlyPaid);Object.assign(futurePaid,{start:'2026-08-28',end:'2026-09-10',projected:true,timelineRole:'next'});
assert.equal(publish(futurePaid).bills.actual.amount,null,'future-period projections cannot become actuals even with paid-shaped input');
const changedCycle=fixture();changedCycle.spendingCycle.start='2026-08-15';
assert.equal(publish(changedCycle).household.actual.amount,null,'mismatched category cycle is not selected period');
for(const amount of [0,9999]){
  const r=fixture();r.plannedCostFunding={status:'ready',basis:'selected-Budget-period',asOf,start,end,trust:'calculated',
    contribution:amount,actualSaved:amount,originalPaydayPlan:null,items:[{id:'school-trip',label:'School trip',contribution:amount,actualSaved:amount,cumulativeProposed:amount,remainingGap:0}]};
  const q=publish(r);const g=q.savings.goals.find(g=>g.id==='school-trip');
  assert.equal(g.status,'not-confirmed');assert.equal(g.required.amount,null);assert.equal(g.fulfilled.amount,null);
  assert.equal(g.remaining.amount,null);assert.equal(g.proposal.amount,amount);
  assert.equal(q.savings.actual.amount,null);assert.equal(q.savings.planned.amount,null);
}
const goalPlan=clone(future);
goalPlan.plannedCostFunding={source:'Forecast.planSpendPaydayFunding',status:'ready',basis:'selected-Budget-period',
  asOf,start:goalPlan.start,end:goalPlan.end,trust:'calculated',contribution:105,minimumRequiredContribution:105,
  minimumRequiredAttribution:'complete',items:[
    {id:'school-trip',label:'School trip',contribution:40,minimumRequiredContribution:40},
    {id:'winter-tires',label:'Winter tires',contribution:65,minimumRequiredContribution:65}]};
const requirement=publish(goalPlan);
assert.equal(requirement.savings.planned.amount,105,'current Forecast minimum-now requirement, 40 + 65');
assert.deepEqual(requirement.savings.goals.map(g=>g.required.amount),[40,65]);
assert.ok(requirement.savings.goals.every(g=>g.status==='not-confirmed'&&g.fulfilled.amount===null&&g.remaining.amount===null));
assert.equal(requirement.savings.planned.basis,'current-Forecast-minimum-now','never an original payday snapshot');
for(const bad of [null,-1,'40',NaN,Infinity]){const r=clone(goalPlan);r.plannedCostFunding.items[0].minimumRequiredContribution=bad;
  assert.equal(publish(r).savings.planned.amount,null,'unsupported requirement attribution withholds the aggregate');}
for(const field of ['asOf','start','end','trust','minimumRequiredAttribution']){const r=clone(goalPlan);r.plannedCostFunding[field]=null;
  assert.equal(publish(r).savings.planned.amount,null,'strict requirement scope/trust '+field);}
const gap=clone(goalPlan);gap.plannedCostFunding.contribution=80;gap.plannedCostFunding.minimumRequiredAttribution='unavailable';
assert.equal(publish(gap).savings.planned.amount,null,'insufficient attributed proposal is not the full requirement');
const currentRequirement=fixture();currentRequirement.plannedCostFunding={...goalPlan.plannedCostFunding,start,end};
assert.equal(publish(currentRequirement).savings.planned.amount,null,'no mid-period reconstruction of original contribution plan');
// Second method for the real serial allocator publication: a $600 cost due
// next period, whose 1000 - 200 - 150 - 300 capacity is $350, needs $250 now.
const fundingFixture=require('./fixtures/budget-funding-data')();
const fundingBefore=JSON.stringify(fundingFixture);
const fundingAdvice=F.recommend(fundingFixture.plan,fundingFixture.meta.asOf,{});
for(const [date,amount] of [['2026-08-14',600-350],['2026-08-28',350]]){
  const period=fundingAdvice.payPeriodViews.find(p=>p.start===date);
  assert.equal(period.budgetProgress.savings.planned.amount,amount);
  assert.equal(period.budgetProgress.savings.goals[0].required.amount,amount);
  assert.equal(period.budgetProgress.savings.goals[0].fulfilled.amount,null);
  assert.equal(period.budgetProgress.savings.goals[0].remaining.amount,null);
  assert.equal(period.budgetProgress.savings.goals[0].status,'not-confirmed');
}
assert.equal(JSON.stringify(fundingFixture),fundingBefore,'requirement disclosure does not change any baseline input');
// Actual observation -> incumbent Forecast -> attached publication, with
// independently reconciled deductions unchanged.
// The invented mortgage carries its own earlier payment: a payee name settles a bill only after one (scripts/provider-observe.js).
const served=fx.served({mortgagePaidBefore:true}),before=JSON.stringify(served);
const advice=F.recommend(served.plan,asOf,{...served.plan.defaults,debts:served.debts,
  currentPeriodActuals:served.liveOverlay.currentPeriodActuals});
const current=advice.payPeriodViews.find(r=>r.timelineRole==='current');
// Amendment 3.7 (one Budget pot): max(450+160+120 budgeted, 444.49 spent) = 730, so 2385 - 730 = 1655 is left.
assert.deepEqual([current.incomeTotal,current.periodBillLoad,current.budgetHold,current.afterBills,current.balanceAfterDeductions],
  [4050,1665,730,2385,1655]);
assert.deepEqual([current.budgetProgress.income.actual.amount,current.budgetProgress.bills.actual.amount,
  current.budgetProgress.household.actual.amount,current.budgetProgress.household.planned.amount],[2600,1400,444.49,730]);
assert.equal(current.budgetProgress.bills.actual.completeness,'partial');
assert.equal(JSON.stringify(served),before,'publication never mutates inputs or assignments');
// Exact current-main control: removing only the added disclosures must leave
// every existing financial publication identical, not just the displayed pair.
const Module=require('node:module');
const baselineModule=new Module(path.join(__dirname,'../public/forecast-before-household-delta.js'));
baselineModule.filename=baselineModule.id;baselineModule.paths=Module._nodeModulePaths(path.dirname(baselineModule.filename));
baselineModule._compile(require('node:child_process').execFileSync('git',
  ['show','c1d8c155552d87bc93aa0425147f1a00570146a9:public/forecast.js'],{encoding:'utf8',maxBuffer:4*1024*1024}),baselineModule.filename);
let etransferPublications=0;
const withoutDelta=value=>{
  if(value&&typeof value==='object'){
    assert(!Object.hasOwn(value,'paydaySweep'),'every S1 paydaySweep publication was validated and excluded by stripS1Sweep');
    if(value.source==='Forecast.budgetPeriodProgress'&&value.household)delete value.household.delta;
    // Authorized change (a past period never turns unknown into $0): a completed
    // period whose spending the observation cannot prove stamps its placeholder
    // household hold Unavailable. Validate it concretely (a completed period,
    // a published hold, no other value touched) before restoring the frozen
    // engine's null for this comparison.
    if(value.budgetHoldTrust==='unavailable'&&Object.hasOwn(value,'budgetHold')){
      assert.equal(value.timelineRole,'past','only a completed period carries the unproven-hold stamp');
      assert(typeof value.budgetHold==='number','the stamped hold is a placeholder number, never removed');
      assert(value.householdBudget.every(row=>row.spent===null),'every category row of that period is unknown');
      value.budgetHoldTrust=null;
    }
    // Authorized change (same rule, for Other income): a completed period the
    // observation cannot cover publishes Other income as unobserved, never a
    // $0 sum of nothing. Validate it concretely (a completed period, a null
    // amount, and in these fixtures no observed credit before the window),
    // then restore the frozen engine's 0 for this comparison.
    if(value.otherIncome&&typeof value.otherIncome==='object'&&value.otherIncome.unavailable===true){
      assert.equal(value.timelineRole,'past','only a completed period carries the unobserved Other income stamp');
      assert.equal(value.otherIncome.amount,null,'unobserved Other income is null, never 0');
      assert.deepEqual(value.otherIncome.items,[],'these fixtures hold no credit before the fetch window');
      value.otherIncome={amount:0,items:[]};
    }
    if(value.outgoingETransfers){
      // Authorized addition (outgoing e-transfer review list): validate the
      // typed publication concretely before excluding it from this frozen
      // comparison — unavailable states carry no list and no count, never
      // zero; an available count is exactly its observed items length.
      const pub=value.outgoingETransfers;
      assert(pub&&typeof pub==='object','the added publication is present');
      assert(['available-complete','available-posted-only','available-incomplete','unavailable-stale','unavailable-missing'].includes(pub.status),
        'typed outgoing e-transfer publication state');
      if(pub.status.startsWith('unavailable')){assert.equal(pub.count,null);assert.equal(pub.items,null);}
      else assert.equal(pub.count,pub.items.length,'available count is its observed items length');
      etransferPublications++;
      delete value.outgoingETransfers;
    }
    // Fields main predates (categorySpendingTrends): proved empty, then removed.
    require('./forecast-authorized-additions').withoutAuthorizedAdditions(value);
    Object.values(value).forEach(withoutDelta);
  }
  return value;
};
// S1 supersession: the current engine also publishes paydaySweep on every
// period, and a future opening is the frozen-chain opening minus the
// sweeps that landed before it. Validate each sweep against the frozen
// baseline directly — opening (and the opening-derived balances) plus the
// cumulative prior sweeps must reproduce the baseline figure to the cent —
// then exclude only the new field; every other value must still agree
// exactly with exact main.
const stripS1Sweep=(current,baseline,pendingUnknown)=>{
  const cents=v=>Math.round(v*100)/100;
  let validated=0,numeric=0;
  const chain=(nowColl,oldColl)=>{
    assert.equal(nowColl.length,oldColl.length,'period count unchanged');
    let swept=0;
    nowColl.forEach((period,index)=>{
      const old=oldColl[index];
      assert.equal(period.start,old.start,'period identity unchanged');
      assert(Object.hasOwn(period,'paydaySweep'),'every period publishes the S1 sweep field');
      const sweep=period.paydaySweep;
      assert(sweep===null||(typeof sweep==='number'&&Number.isFinite(sweep)&&sweep>=0
        &&Math.abs(sweep*100-Math.round(sweep*100))<1e-6),
        'S1 paydaySweep is null or a non-negative cent-exact amount');
      for(const field of ['opening','currentBalance']){
        if(typeof period[field]==='number'&&typeof old[field]==='number'){
          assert.equal(cents(period[field]+swept),cents(old[field]),
            'S1 chain identity: ' + field + ' plus cumulative prior sweeps reproduces the frozen baseline');
          period[field]=old[field];
        }
      }
      if(period.leftover&&old.leftover&&typeof period.leftover.currentBalance==='number'
        &&typeof old.leftover.currentBalance==='number'){
        assert.equal(cents(period.leftover.currentBalance+swept),cents(old.leftover.currentBalance),
          'S1 chain identity: leftover balance plus cumulative prior sweeps reproduces the frozen baseline');
        period.leftover.currentBalance=old.leftover.currentBalance;
      }
      if(sweep!==null){assert.equal(typeof period.opening,'number','a known sweep requires a known opening');numeric++;}
      delete period.paydaySweep;
      if(typeof sweep==='number')swept=cents(swept+sweep);
      validated++;
    });
  };
  chain(current.payPeriodViews,baseline.payPeriodViews);
  chain(current.defaultView.calendarPeriods,baseline.defaultView.calendarPeriods);
  for(const period of current.pastPeriodViews){
    assert(Object.hasOwn(period,'paydaySweep'),'every period publishes the S1 sweep field');
    assert.equal(period.paydaySweep,null,'past periods never carry a payday sweep');
    delete period.paydaySweep; validated++;
  }
  assert(validated>0,'every S1 sweep field was read');
  if(pendingUnknown)laterOpenings.push([numeric>0,true]);
  else assert(numeric>0,'S1 sweeps were concretely validated in this control');
  // PA-4 authorized addition (adopted packet #787 6526949494): validate each
  // opening-inclusive planned close against its own published terms, then
  // exclude only those four fields from the frozen comparison.
  let pa4=0;
  for(const period of [...current.payPeriodViews,...current.defaultView.calendarPeriods,...current.pastPeriodViews]){
    assert(Object.hasOwn(period,'plannedPeriodClose'),'every period publishes the PA-4 planned close field');
    const t=period.plannedPeriodCloseTerms;
    if(period.plannedPeriodClose===null){
      assert.equal(period.plannedPeriodCloseTrust,'unknown');assert.equal(t,null);
    }else{
      assert.equal(cents(period.plannedPeriodClose),cents(t.opening+t.incomeAdded-t.periodBillLoad-t.budgetHold-t.annualSavingsNeed),
        'PA-4 planned close reconciles to its published terms');
    }
    for(const key of ['plannedPeriodClose','plannedPeriodCloseTrust','plannedPeriodCloseTerms','plannedPeriodCloseReason'])delete period[key];
    pa4++;
  }
  assert(pa4>0,'PA-4 planned closes were concretely validated in this control');
};
const totalFixture=require('./fixtures/other-period-target');
const IC=require('./lib/invented-card-evidence');
const cents=v=>Math.round(v*100);
// Every path where two publications differ: a number as its difference in cents, anything else as both values.
const diffPaths=(a,b,at='',out=[])=>{
  if(a===b)return out;
  if(typeof a==='number'&&typeof b==='number'){out.push(at+' '+cents(a-b));return out;}
  if(a&&b&&typeof a==='object'&&typeof b==='object'){
    for(const k of new Set([...Object.keys(a),...Object.keys(b)]))diffPaths(a[k],b[k],at+'/'+k,out);
    return out;
  }
  out.push(at+' '+JSON.stringify(a)+' <- '+JSON.stringify(b));return out;
};
// Dec 18 card evidence ruling (test/lib/invented-card-evidence.js): the current engine gets known invented cards that owe nothing.
// The frozen engine keeps its own input. What the evidence adds must be a ready coverage that holds back 0; then it is set aside.
const setCardEvidenceAside=(cur,base,args)=>{
  const ready=(owner,key='cardPurchaseCoverage')=>{
    assert.deepEqual([owner[key].status,owner[key].reservedCash,owner[key].issues],['ready',0,[]],'known empty cards hold back nothing');
    delete owner[key];
  };
  for(const owner of [cur,cur.sim,cur.zero,cur.paydayAllocation])ready(owner);
  for(const walk of [cur.sim,cur.zero]){assert.equal(walk.requiredCashFloor,0);delete walk.requiredCashFloor;}
  for(const view of [cur.defaultView.calendarPeriods[0],cur.payPeriodViews.find(row=>row.timelineRole==='current')]){
    ready(view);
    // With a pending purchase the from-today figure is unavailable in both engines, so it names no reserve.
    assert.equal(view.fromTodayFunding.cardPurchaseCoverageReserve,view.fromTodayFunding.status==='unavailable'?undefined:0);
    delete view.fromTodayFunding.cardPurchaseCoverageReserve;
  }
  for(const name of ['simOptions','planOptions']){
    for(const key of ['debts','cardLiveOverlay','cardPeriodBalanceEvidence'])assert.deepEqual(cur[name][key],args[key],'the options repeat the evidence');
    assert.equal(cur[name].currentPeriodActuals.cardCoverageRequired,true);
    cur[name].debts=base[name].debts;delete cur[name].cardLiveOverlay;delete cur[name].cardPeriodBalanceEvidence;
    cur[name].currentPeriodActuals.cardCoverageRequired=base[name].currentPeriodActuals.cardCoverageRequired;
  }
};
// Amendment 3.7: the Budget deduction is one pot, max(total budgeted, total spent). The frozen engine holds each row's own larger
// figure. Every figure built on it must move by exactly that difference, and nothing else may move.
const onePotMoves=(cur,base,spentTotal)=>{
  const BUDGETED=220+85+60+35+45+30+450,at=base.payPeriodViews.findIndex(row=>row.timelineRole==='current');
  const pot=Math.max(BUDGETED,spentTotal),moved=cents(base.payPeriodViews[at].budgetHold-pot),out=[];
  assert.equal(cents(cur.payPeriodViews[at].budgetHold),cents(pot),'3.7: the larger of all budgeted and all spent');
  if(!moved)return out;
  const add=(path,sign)=>out.push(path+' '+sign*moved);
  const left=['predictedEndingBalance','predictedEndingBalanceTerms/balanceAfterDeductions','balanceAfterDeductions','operatingCashExplanation/leftover',
    'billsAccountPeriodBalance/amount'];
  const held=['predictedEndingBalanceTerms/householdBudgetHold','billsAccountPeriodBalance/household/target','billsAccountPeriodBalance/household/remaining'];
  for(const path of left)add('/defaultView/'+path,1);
  for(const path of held)add('/defaultView/'+path,-1);
  for(const [view,now,old] of [['/defaultView/calendarPeriods/0/',cur.defaultView.calendarPeriods[0],base.defaultView.calendarPeriods[0]],
    ['/payPeriodViews/'+at+'/',cur.payPeriodViews[at],base.payPeriodViews[at]]]){
    for(const path of [...left,'afterHouseholdBudget','afterDebtRepayment','afterBigPurchases','projectedEnding','leftover/afterHouseholdBudget',
      'leftover/afterDebtRepayment','leftover/afterBigPurchases','fromTodayFunding/availableNow','fromTodayFunding/periods/0/capacity'])add(view+path,1);
    old.fromTodayFunding.periods.forEach((_,i)=>add(view+'fromTodayFunding/periods/'+i+'/cashCapacity',1));
    for(const path of [...held,'budgetHold','fromTodayFunding/remainingHousehold','fromTodayFunding/requiredOperatingCash'])add(view+path,-1);
    // The room comes from rows that still had some, never more than they had, and adds up to the whole difference.
    let lent=0;
    now.householdBudget.forEach((row,i)=>{
      if(!Object.hasOwn(row,'pooledRoomLent'))return;
      const room=cents(row.pooledRoomLent);
      assert(room>0&&room<=cents(old.householdBudget[i].remaining),'a row lends only room it has');
      lent+=room;
      out.push(view+'householdBudget/'+i+'/hold '+-room,view+'householdBudget/'+i+'/remaining '+-room,
        view+'householdBudget/'+i+'/pooledRoomLent '+JSON.stringify(row.pooledRoomLent)+' <- undefined');
    });
    assert.equal(lent,moved,'the lent room is the whole difference');
  }
  return out;
};
// The later openings beside an unknown pending list: checked at the end of this file. No card evidence can settle that case, because the
// card history itself is then incomplete, so it runs on the household without cards.
const laterOpenings=[];
const collectLaterOpenings=(cur,base)=>{
  for(const [now,old] of [[cur.payPeriodViews,base.payPeriodViews],[cur.defaultView.calendarPeriods,base.defaultView.calendarPeriods]])
    now.forEach((view,i)=>{
      if(!['next','future'].includes(view.timelineRole))return;
      for(const key of ['openingKnown','paydayBoundaryOpening','opening','openingAsOf','openingSource','currentBalance','incomeAdded','cashNote']){
        laterOpenings.push([view[key],old[i][key]]);view[key]=old[i][key];
      }
      laterOpenings.push([view.leftover.currentBalance,old[i].leftover.currentBalance]);view.leftover.currentBalance=old[i].leftover.currentBalance;
    });
};
// Weekly cap and spending permission beside a pending purchase or an unknown pending list: checked at the end of this file.
const spendPermissions=[];
const collectSpendPermissions=(cur,base)=>{
  for(const [now,old] of [[cur,base],[cur.paydayAllocation,base.paydayAllocation],[cur.paydayAllocation.essentials,base.paydayAllocation.essentials],
    [cur.paydayAllocation.lines[0],base.paydayAllocation.lines[0]],[cur.currentPeriodAction,base.currentPeriodAction]])
    for(const key of ['weekly','weeklyCap','spendPermission','supportedAllowance'])if(Object.hasOwn(old,key)){
      spendPermissions.push([now[key],old[key]]);now[key]=old[key];
    }
};
for(const [spent,opts] of [[137.26,{}],[618.73,{}],[1034.19,{}],[814.63,{}],
  [137.26,{pendingOther:17.43}],[137.26,{pendingCoverage:'unknown'}]]){
  // The fixture's unproven 93.72 Transfer is held To confirm now (rank 18), a figure the frozen
  // engine cannot read; the control runs on the same fixture without it (test-transfer-debit-held).
  const x=totalFixture.build(spent,totalFixture.asOf,{...opts,noTransfer:true}),input=JSON.stringify(x);
  const args={debts:[],currentPeriodActuals:x.packet};
  const y=clone(x),pendingUnknown=opts.pendingCoverage==='unknown';
  if(!pendingUnknown)y.plan.cardPurchaseCoverage={rule:'aggregate-per-card-per-pay-period',
    opening:{asOf:y.start,confirmed:true,currency:'cad',fundingAccountId:'chequing-a',purchases:[]}};
  const cardArgs=pendingUnknown?clone(args):IC.inventedCardOpts(y.date,y.start,args),cardInput=JSON.stringify([y,cardArgs]);
  const currentAdvice=stripPaydaySchedule(stripUnconfirmedBills(clone(F.recommend(y.plan,y.date,cardArgs))).advice).advice;
  const baselineAdvice=baselineModule.exports.recommend(x.plan,x.date,args);
  stripS1Sweep(currentAdvice,baselineAdvice,pendingUnknown);
  // Prove the Stack-only hold while the deposit status and business days
  // are still available as evidence for the frozen comparison.
  require('./forecast-authorized-additions').withoutStackSummary(currentAdvice);
  // The fixture's current-period paycheque has no posted deposit: validated, then the held rows' two fields
  // and the three trust words of exactly those periods are left out on both sides (amounts still compare).
  const missing=stripMissingDeposit(currentAdvice);
  omitTrustOnPeriods(currentAdvice,missing.held);omitTrustOnPeriods(baselineAdvice,missing.held);
  // Authorized wording-only change (owner decision 2026-11-11, explainer trim): an evidence
  // failure's advice sentence (`action`) is no longer printed. Only that prose is blanked,
  // on both sides; each failure's code, message and every other field still agree exactly.
  const blankActions=v=>{
    if(v&&typeof v==='object'){
      if(typeof v.action==='string'&&typeof v.code==='string'&&typeof v.message==='string')v.action='';
      Object.values(v).forEach(blankActions);
    }
    return v;
  };
  // Authorized trust-only change (lead decision, #1142): a completed (past) period's income that was
  // planned but never observed now reads estimated, and afterBills and Balance After Deductions follow.
  // Only those three trust words are left out, on both sides, and only on past-role periods; every
  // amount and every current, active and future period still agrees exactly with exact main. The new
  // tags are proved in test-historical-pay-periods.js.
  const leaveOutLookbackTrust=advice=>{
    for(const period of [...advice.payPeriodViews,...advice.defaultView.calendarPeriods,...advice.pastPeriodViews]){
      if(period.timelineRole!=='past')continue;
      for(const key of ['incomeTrust','afterBillsTrust','balanceAfterDeductionsTrust'])delete period[key];
    }
    return advice;
  };
  // Authorized trust-only change (T3 bug hunt 2, findings 1 and 2; lead ATLAS LEAD 13, #1607 7147675369): a
  // category row's Left and Over are published only with the full claim on the period's spending. Pending
  // coverage unknown is the posted-only claim, so every such row is withheld. Each withheld row is validated
  // (both values null, tagged unavailable with Forecast's coverage reason) and only those four fields are left
  // out, on both sides at the same place; spent, the plan, the hold and every other value still agree exactly.
  let withheldRows=0;
  const leaveOutWithheldLeft=(cur,base)=>{
    if(!cur||typeof cur!=='object'||!base||typeof base!=='object')return;
    if(cur.remainingTrust==='unavailable'&&Object.hasOwn(cur,'remaining')){
      assert.equal(cur.remaining,null);assert.equal(cur.overspend,null);assert.equal(cur.id,base.id);
      assert.equal(cur.remainingReason,'Pending coverage is not complete. Observed pending still constrains remaining; additional unknown pending may exist.');
      for(const key of ['remaining','overspend','remainingTrust','remainingReason']){delete cur[key];delete base[key];}
      withheldRows++;
    }
    for(const key of Object.keys(cur))leaveOutWithheldLeft(cur[key],base[key]);
  };
  leaveOutWithheldLeft(currentAdvice,baselineAdvice);
  assert.equal(withheldRows>0,opts.pendingCoverage==='unknown','category Left is withheld exactly on the posted-only case');
  if(pendingUnknown)collectLaterOpenings(currentAdvice,baselineAdvice);
  else setCardEvidenceAside(currentAdvice,baselineAdvice,clone(cardArgs));
  // The list of events still to pay (OD-089, read by scripts/assistant-packet.js) is newer than the frozen engine. No bill is pending here,
  // so it is exactly the walk's own events.
  assert(currentAdvice.sim.events.length>0,'control: the walk has events');
  assert.deepEqual(currentAdvice.eventsToPay,currentAdvice.sim.events);delete currentAdvice.eventsToPay;
  // OD-089: a pending purchase counts as paid, once, so the next period's cash is lower by it. The frozen engine left it in.
  const pending=opts.pendingOther||0,next=currentAdvice.nextPeriodView;
  assert.equal(next.pendingOpeningHeldAhead,pending||undefined);delete next.pendingOpeningHeldAhead;
  if(pending)for(const key of ['currentBalance','afterBills','afterHouseholdBudget','afterDebtRepayment','afterBigPurchases']){
    assert.equal(cents(next[key]),cents(baselineAdvice.nextPeriodView[key]-pending),'OD-089: '+key+' is lower by the pending purchase');
    next[key]=baselineAdvice.nextPeriodView[key];
  }
  collectSpendPermissions(currentAdvice,baselineAdvice);
  const now=leaveOutLookbackTrust(blankActions(withoutDelta(currentAdvice))),old=leaveOutLookbackTrust(blankActions(baselineAdvice));
  const moves=onePotMoves(now,old,110.37+spent+pending);
  assert.equal(moves.length>0,[618.73,1034.19,814.63].includes(spent),'the pot differs exactly where one category overspends');
  assert.deepEqual(diffPaths(now,old).sort(),moves.sort(),
    'all pre-existing recommendation values/qualifications agree with exact main, except the one pot by its exact difference');
  assert.equal(JSON.stringify(x),input);assert.equal(JSON.stringify([y,cardArgs]),cardInput);
}
assert.equal(etransferPublications,6,'the added outgoing e-transfer publication was concretely checked once per frozen comparison');
for(const r of advice.payPeriodViews.filter(r=>['next','future'].includes(r.timelineRole)))
  for(const k of ['income','bills','household','savings'])assert.equal(r.budgetProgress[k].actual.amount,null);
// Actual incumbent Forecast -> the savings requirement published per goal, with a second-method
// reconciliation from independently invented salary/bills/category/goal rows.
const contributionData=require('./fixtures/savings-contribution-display-data')();
const undatedContribution=F.recommend(contributionData.plan,contributionData.meta.asOf,{});
assert.equal(undatedContribution.sim.scheduledAmounts.status,'unavailable');
assert.equal(undatedContribution.payPeriodViews.find(row=>row.timelineRole==='current').plannedCostFunding.contribution,null);
assert.equal(contributionData.plan.commitments.find(row=>row.id==='reading-nook').amount,410);
// Separate invented dated control preserves the independently reconciled garden requirement.
contributionData.plan.commitments.find(row=>row.id==='reading-nook').date='2027-08-13';
const contributionBefore=JSON.stringify(contributionData);
const contributionAdvice=F.recommend(contributionData.plan,contributionData.meta.asOf,{});
const contributionPublicationBefore=JSON.stringify(contributionAdvice);
for(const [date,amount] of [['2026-08-14',875 - (1300 - 240 - 160 - 310)],['2026-08-28',590]]) {
  const period = contributionAdvice.payPeriodViews.find(row => row.start === date);
  assert.equal(period.budgetProgress.savings.goals.find(row => row.id === 'garden-course').required.amount, amount);
}
assert.equal(JSON.stringify(contributionData),contributionBefore);
assert.equal(JSON.stringify(contributionAdvice),contributionPublicationBefore,'presentation does not mutate any publication');
const historicalData=fx.fundingHistorical('full','paid'),historicalBefore=JSON.stringify(historicalData);
const historicalAdvice=F.recommend(historicalData.plan,asOf,{...historicalData.plan.defaults,debts:historicalData.debts,
  currentPeriodActuals:historicalData.liveOverlay.currentPeriodActuals});
const revisedData=clone(historicalData);revisedData.plan.budget.categories.find(r=>r.id==='groceries').plannedPayday=613.27;
const revisedBefore=JSON.stringify(revisedData);
const revisedAdvice=F.recommend(revisedData.plan,asOf,{...revisedData.plan.defaults,debts:revisedData.debts,
  currentPeriodActuals:revisedData.liveOverlay.currentPeriodActuals});
for(const [data,published] of [[historicalData,historicalAdvice],[revisedData,revisedAdvice]]){
  const sealedPublication=JSON.stringify(published);
  const history=published.payPeriodViews.find(r=>r.start==='2026-07-31');
  assert.equal(history.budgetProgress.household.actual.amount,47.25+19.50);
  assert.equal(history.budgetProgress.household.planned.amount,null);
  const groceries = history.householdBudget.find(row => row.id === 'groceries');
  assert.equal(groceries.spent, 47.25);
  assert.equal(JSON.stringify(published), sealedPublication);
}
assert.equal(JSON.stringify(historicalData),historicalBefore);assert.equal(JSON.stringify(revisedData),revisedBefore);
const realEarly=fx.served({earlyInternet:true,mortgagePaidBefore:true}),realEarlyBefore=JSON.stringify(realEarly);
const earlyAdvice=F.recommend(realEarly.plan,asOf,{...realEarly.plan.defaults,debts:realEarly.debts,
  currentPeriodActuals:realEarly.liveOverlay.currentPeriodActuals});
const earlyPeriod=earlyAdvice.payPeriodViews.find(r=>r.timelineRole==='current');
assert.equal(earlyPeriod.bills.find(r=>r.id==='internet').settlement,'represented','typed receipt earns native occurrence settlement');
assert.equal(earlyPeriod.bills.find(r=>r.id==='internet').date,'2026-08-24','scheduled occurrence remains after as-of');
assert.equal(earlyPeriod.budgetProgress.bills.actual.amount,1400+85);
assert.equal(earlyPeriod.budgetProgress.bills.planned.amount,1400+120+60+85);
assert.equal(earlyPeriod.paidBills,1400+85,'shared native paid authority agrees');
assert.equal(JSON.stringify(realEarly), realEarlyBefore);
assert.equal(laterOpenings.length,1+(6+1)*9,'the sweep and every later opening were read');
assert.equal(spendPermissions.length,6*10,'every weekly cap and permission was read');
// The first four cases have nothing pending: every cap and permission agrees with the frozen engine. The last two hold a pending 17.43
// and an unknown pending list. There "available now" is unknown, so there is no basis for a weekly amount or a permission: a blank, never
// a number and never 0 (tech lead ruling 2026-12-22; Amendment 3.6). The frozen engine printed 745 and 532.14.
assert.deepEqual(spendPermissions.slice(0,40).map(row=>row[0]),spendPermissions.slice(0,40).map(row=>row[1]),
  'nothing pending: the weekly cap and the spending permission agree with the frozen engine');
assert(spendPermissions.slice(40).every(row=>typeof row[1]==='number'),'control: the frozen engine printed a number in each');
assert.deepEqual(spendPermissions.slice(40).map(row=>row[0]),Array(20).fill(null),
  'beside a pending purchase or an unknown pending list the weekly cap and the permission are blank');
// With an unknown pending list what is left at the close is unknown, so the sweep and every later opening are blank (Amendment 3.6).
const [sweepNumber,...openingFields]=laterOpenings.map(row=>row[0]);
assert.equal(sweepNumber,false,'an unknown pending list: no numeric sweep');
for(let i=0;i<openingFields.length;i+=9){
  assert.deepEqual(openingFields.slice(i,i+7),[false,false,null,null,null,null,null],'an unknown pending list: the later opening is blank, not 0');
  assert.match(openingFields[i+7],/^Payday opening is not recorded for this period\./);
  assert.equal(openingFields[i+8],null);
  assert.equal(typeof laterOpenings[1+i+2][1],'number','control: the frozen engine printed an opening');
}
console.log('PASS Budget period progress: independent original plans and actuals, coverage/strict nulls, historical/future scope, pending, unknown contributions, immutable financial deductions');
