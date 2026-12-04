'use strict';
// Balance After Deductions terms: what Forecast publishes, and how the Stack page's saved-close drawing prints a
// completed pay period's terms.
// Invented household (other-period-target fixture plus two invented bills).
// Expected cents below come from the invented inputs, not from Forecast:
//   income 1,400.00 every period (one confirmed biweekly salary);
//   bills  212.34 rent (biweekly from Sep 30) + 88.21 estimated hydro (15th);
//   household current = six plans 475.00 (groceries 110.37 under its 220)
//             + Other observed 618.73 above its 450 policy = 1,093.73;
//   household future  = 475.00 + Other policy 450.00 = 925.00.
// The identity is re-added here in integer cents from the published terms.
// The previous Budget page's print of the current and future periods (and its hidden all-period timeline) was removed
// with that page (C1 S7); the published terms and trust stamps it printed are asserted directly below, and the
// historical-period drawing that the Stack page still uses (stack-saved-close.js) keeps its print checks.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const F=require('../public/forecast'),fx=require('./fixtures/other-period-target');
const stub=()=>({innerHTML:'',value:'',dataset:{},style:{},classList:{add(){},remove(){},toggle(){}},
 addEventListener(){},querySelector(){return null},querySelectorAll(){return[]},appendChild(){},replaceChildren(){}});
const context=vm.createContext({Forecast:F,console,setTimeout,clearTimeout,addEventListener(){},
 document:{getElementById:stub,querySelectorAll(){return[]},addEventListener(){},documentElement:{dataset:{},style:{}}},
 localStorage:{getItem(){return null},setItem(){}},location:{pathname:'/',search:''}});
context.window=context;context.matchMedia=()=>({matches:false,addEventListener(){}});
const script=name=>fs.readFileSync(path.join(__dirname,'../public/'+name+'.js'),'utf8');
vm.runInContext(script('app'),context);vm.runInContext('App.boot=()=>{};',context);
for(const name of ['bill-detail','stack-saved-close','stack-boot'])vm.runInContext(script(name),context);
const render=(period,plan,compact)=>{context.period=period;context.plan=plan;context.compact=compact;
 return vm.runInContext('calendarWaterfallHtml(period,null,null,plan,compact)',context);};
const KEYS=['periodIncome','assignedBills','householdBudgetHold','balanceAfterDeductions'];
const LABELS=['Period income','Assigned bills (incl. required debt minimums)',
 'Household (greater of plan or spent, incl. Other)','Balance After Deductions'];
const block=(html,id)=>{const q=html.split('data-operating-question="07"')[1];assert.ok(q,'terms print inside Balance After Deductions');
 const b=q.split(`data-bad-terms-period="${id}"`)[1];assert.ok(b,'one block per period id '+id);return b.split('</div>\n  </div>')[0]+'</div>';};
// The household term's label and face words follow the period's role: a
// completed period deducts observed spending only (Atlas 6787038868).
const HOUSEHOLD_COMPLETED='Household (spending observed, incl. Other)';
const FACE={[LABELS[2]]:undefined,[HOUSEHOLD_COMPLETED]:'Spending observed'};
const terms=b=>KEYS.map((key,i)=>{const m=b.match(new RegExp(`data-bad-term="${key}" data-bad-term-trust="([a-z]+)"(?: data-bad-term-face-label="([^"]*)")?><span data-bad-term-label>([^<]*)</span><span data-bad-term-value>(.*?)<span data-bad-term-amount>([^<]*)</span></span></div>`));
 assert.ok(m,'value and amount hooks for '+key);
 if(key==='householdBudgetHold'){assert.ok(m[3]===LABELS[i]||m[3]===HOUSEHOLD_COMPLETED,'household label '+m[3]);
  assert.equal(m[2],FACE[m[3]],'face words pair with the household label');}
 else{assert.equal(m[3],LABELS[i]);assert.equal(m[2],undefined,'only the household term carries face words');}
 // label is non-enumerable: qualification comparisons stay trust/text/amount.
 return Object.defineProperty({trust:m[1],text:(m[4]+m[5]).replace(/<[^>]+>/g,''),amount:m[5]},'label',{value:m[3]});});

const f=fx.build(618.73);
f.plan.bills=[{id:'invented-rent',label:'Invented rent',frequency:'biweekly',anchor:'2026-09-30',amount:212.34,confidence:'confirmed',payingAccount:'chequing-a'},
 {id:'invented-hydro',label:'Invented hydro',frequency:'monthly',day:15,amount:88.21,confidence:'estimated',payingAccount:'chequing-a'}];
const advice=F.recommend(f.plan,f.date,{...f.plan.defaults,debts:[],currentPeriodActuals:f.packet});
const views=advice.payPeriodViews.filter(v=>v.timelineRole!=='past');
const expected=[['current',140000,21234,118745,false],['next',140000,30055,92500,true],
 ['future',140000,21234,92500,true],['future',140000,30055,92500,true]];
assert.ok(views.length>=4);
const cents=n=>Math.round(n*100);
// (a) current + next + two later periods: the published terms close to the cent.
expected.forEach(([role,income,bills,hold,future],i)=>{
 const v=views[i];assert.equal(v.timelineRole,role);
 const sealed=JSON.stringify(v),t=v.predictedEndingBalanceTerms;
 assert.equal(t.closes,true);
 assert.deepEqual([cents(t.periodIncome),cents(t.assignedBills),cents(t.householdBudgetHold)],[income,bills,hold],
  `${v.id}: published terms match invented inputs`);
 // The fixture's invented 93.72 posted chequing Transfer has no proven other side. It is a line item under
 // Other spending, so it is inside the current period's Household hold (109,373 + 9,372 = 118,745) and
 // no longer a separate held term (the balance is unchanged: it is deducted once).
 const M=0;
 assert.equal(cents(t.heldOutflowSpending||0),M,`${v.id}: no separate held term is published for a counted debit`);
 const R=cents(t.balanceAfterDeductions);
 assert.equal(income-bills-hold-M,R,`${v.id}: Income − Bills − Household − To confirm = Balance After Deductions to the cent`);
 // Trust stamps for these values.
 assert.equal(v.periodBillLoadTrust,bills===30055?'estimated':'calculated','estimated hydro marks bills');
 assert.equal(v.budgetHoldTrust??'calculated',future?'estimated':'calculated','future Other policy hold is estimated');
 // The fixture's current-period paycheque (invented payroll, anchor Sep 25, observed Oct 8) has no posted
 // deposit: Forecast holds it as To confirm after two business days, so the period's income, and the
 // remainder built on it, read estimated (planned amount unchanged).
 assert.equal(v.incomeTrust,role==='current'?'estimated':'calculated',`${v.id}: an unposted paycheque reads estimated`);
 assert.equal(v.balanceAfterDeductionsTrust,future||role==='current'?'estimated':'calculated');
 assert.equal(JSON.stringify(v),sealed,'reading the publication cannot rewrite it');
});
const cur=views[0];
// (e) ATLAS-026: a period whose income Forecast withholds (a scheduled
// receipt with a missing amount) publishes no terms and an unavailable income
// trust, produced end-to-end by Forecast.
const plan026={windowDays:120,defaults:{targetBuffer:0,extraDebtMonthly:0,scenario:'expected'},
 opening:{asOf:'2026-10-07',paydaySnapshot:{periodStart:'2026-10-02',asOf:'2026-10-02',opening:50},
 representedEvents:[{id:'payroll',date:'2026-10-02'}]},
 startingCash:{breakdown:[{id:'chequing-a',value:50}]},
 income:[{id:'payroll',frequency:'biweekly',anchor:'2026-10-02',amount:0,confidence:'confirmed'},
 {id:'r1',label:'Synthetic receipt',frequency:'once',date:'2026-10-16',amount:null,confidence:'confirmed'}],
 bills:[{id:'b1',label:'Synthetic bill',frequency:'once',date:'2026-10-20',amount:120,confidence:'confirmed'}],
 obligations:[],commitments:[],budget:{categories:[]}};
const view026=F.recommend(plan026,'2026-10-07',{weeklyVariable:0,debts:[]}).payPeriodViews.find(v=>v.start==='2026-10-16');
assert.ok(view026&&view026.predictedEndingBalanceTerms===null&&view026.incomeTrust==='unavailable',
 'ATLAS-026: Forecast withholds the period terms for a missing receipt amount');

// Historical periods on the Stack page (the saved-close drawing). Closing arithmetic and Household coverage do not
// qualify historical BAD.
for (const coverage of ['precise', 'posted-only', 'unavailable', undefined]) {
 const past={...cur,timelineRole:'past',lookback:true,
   budgetProgress:{...cur.budgetProgress,coverage:{remainingClaim:coverage}}};
 const sealed=JSON.stringify(past);
 for(const compact of [true,false]) {
  const html=render(past,f.plan,compact), t=terms(block(html,past.id));
  assert.deepEqual(t.slice(0,3),terms(block(render(cur,f.plan,compact),cur.id)).slice(0,3),
    'historical source terms retain their individual qualifications');
  assert.deepEqual(t[3],{trust:'unavailable',text:'Unavailable',amount:''});
  assert.match(html,/data-budget-result-trust="unavailable"/);
  assert.match(html,/data-bad-historical-withheld/);
  assert.match(html,/Whole-period income, bill settlement and Household evidence have not been qualified together/);
  assert.doesNotMatch(html,/data-budget-result-amount>\$|data-budget-result-amount>-\$/);
 }
 assert.equal(JSON.stringify(past),sealed,'presentation never mutates historical Forecast publication');
}
// Role decides the household wording: current/future hold the greater of plan
// or spent; a completed period (timeline past, or the native lookback marker)
// deducts spending observed. The amount is the same published term either way.
for(const compact of [true,false]){
 assert.equal(terms(block(render(cur,f.plan,compact),cur.id))[2].label,LABELS[2],'current period holds greater of plan or spent');
 for(const done of [{...cur,timelineRole:'past',lookback:true},{...cur,lookback:true}]){
  const t=terms(block(render(done,f.plan,compact),done.id))[2];
  assert.equal(t.label,HOUSEHOLD_COMPLETED,'completed period deducts spending observed');
  assert.equal(t.amount,terms(block(render(cur,f.plan,compact),cur.id))[2].amount,'wording only; the amount is the published term');
 }
}
const lookbackOnly={...cur,lookback:true};
assert.equal(terms(block(render(lookbackOnly,f.plan,true),lookbackOnly.id))[3].trust,'unavailable',
 'the native lookback marker also fails closed without a timeline role');
// A native, complete Forecast publication earns historical display. A single
// missing or partial component cannot be filled by the other two components.
const completePart = amount => ({amount, trust:'calculated', completeness:'complete'});
const qualifiedPast = {...cur,timelineRole:'past',lookback:true,
 budgetProgress:{source:'Forecast.budgetPeriodProgress',start:cur.start,end:cur.end,
  income:{actual:completePart(4050)},bills:{actual:completePart(1665)},household:{actual:completePart(752.99)}}};
// Owner decision on #866: an uncaptured close is a reconstruction, so the
// qualified aggregate prints its amount; its source terms are unchanged.
// A captured close (#818) keeps its native trust.
const capturedPast = {...qualifiedPast,capturedClose:{source:'period-history',kind:'closing'}};
for (const compact of [true,false]) {
 const html=render(qualifiedPast,f.plan,compact), t=terms(block(html,cur.id));
 const nativeTerms=terms(block(render(cur,f.plan,compact),cur.id));
 assert.deepEqual(t.slice(0,3),nativeTerms.slice(0,3),'uncaptured source terms keep their own qualifications');
 assert.deepEqual([t[3].trust,t[3].amount],['estimated',nativeTerms[3].amount],'uncaptured qualified close is estimated, same amount');
 assert.equal(t[3].text,t[3].amount);
 assert.doesNotMatch(html,/data-bad-historical-withheld/);
 assert.match(html,/data-bad-historical-reconstructed/);
 const capHtml=render(capturedPast,f.plan,compact);
 assert.deepEqual(terms(block(capHtml,cur.id)),nativeTerms,'a captured close keeps native trust on every term');
 assert.doesNotMatch(capHtml,/data-bad-historical-(withheld|reconstructed)/);
}
for (const key of ['income','bills','household']) {
 for (const patch of [{completeness:'partial'},{amount:null},{amount:NaN},{trust:'unavailable'}]) {
  const past={...qualifiedPast,budgetProgress:{...qualifiedPast.budgetProgress,
   [key]:{actual:{...qualifiedPast.budgetProgress[key].actual,...patch}}}};
  assert.equal(terms(block(render(past,f.plan,true),past.id))[3].trust,'unavailable',key+' '+JSON.stringify(patch));
 }
}
for (const patch of [{source:'Other'},{start:'1900-01-01'},{end:null}]) {
 const past={...qualifiedPast,budgetProgress:{...qualifiedPast.budgetProgress,...patch}};
 assert.equal(terms(block(render(past,f.plan,true),past.id))[3].trust,'unavailable','wrong historical publication identity');
}
console.log('PASS historical BAD: aggregate term withheld for every Household coverage; original source terms and publication immutable');
console.log('bad terms: 4 periods publish terms that close to the cent with the stamped trust; a missing receipt amount withholds the terms; the saved-close drawing prints historical terms, wording and withheld/reconstructed marks');
