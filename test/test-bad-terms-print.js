'use strict';
// Balance After Deductions terms: what Forecast publishes, and how the Stack page's saved-close drawing prints a
// completed pay period's terms.
// Invented household (other-period-target fixture plus two invented bills).
// Expected cents below come from the invented inputs, not from Forecast:
//   income 1,400.00 every period (one confirmed biweekly salary);
//   bills  212.34 rent (biweekly from Sep 30) + 88.21 estimated hydro (15th);
//   household current = max(475 + 450, 110.37 + 618.73 + 93.72) = 925 under 3.7 and N4-U.
//   The transfer lacks a proven other side and joins the pot.
//   household future  = 475.00 + Other policy 450.00 = 925.00.
// The identity is re-added here in integer cents from the published terms.
// The previous Budget page's print of the current and future periods (and its hidden all-period timeline) was removed
// with that page (C1 S7); the published terms and trust stamps it printed are asserted directly below, and the
// historical-period drawing that the Stack page still uses (stack-saved-close.js) keeps its print checks.
const assert=require('node:assert/strict');
const F=require('../public/forecast'),fx=require('./fixtures/other-period-target');
const { withInventedCards } = require('./lib/invented-card-evidence');
const f=fx.build(618.73);
f.plan.bills=[{id:'invented-rent',label:'Invented rent',frequency:'biweekly',anchor:'2026-09-30',amount:212.34,confidence:'confirmed',payingAccount:'chequing-a'},
 {id:'invented-hydro',label:'Invented hydro',frequency:'monthly',day:15,amount:88.21,confidence:'estimated',payingAccount:'chequing-a'}];
const advice=F.recommend(f.plan,f.date,{...f.plan.defaults,debts:withInventedCards(f.date),currentPeriodActuals:f.packet});
const views=advice.payPeriodViews.filter(v=>v.timelineRole!=='past');
const expected=[['current',140000,21234,92500,false],['next',140000,30055,92500,true], // 3.7 and N4-U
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
 // N4-U and 3.7 put it in the shared pot. Total spending stays below plan,
 // so there is no separate deduction.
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
const view026=F.recommend(plan026,'2026-10-07',{weeklyVariable:0,debts:withInventedCards('2026-10-07')}).payPeriodViews.find(v=>v.start==='2026-10-16');
assert.ok(view026&&view026.predictedEndingBalanceTerms===null&&view026.incomeTrust==='unavailable',
 'ATLAS-026: Forecast withholds the period terms for a missing receipt amount');

console.log('PASS Balance After Deductions terms reconcile to invented cents and withhold on unknown income');
