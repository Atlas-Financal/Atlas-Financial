'use strict';
// #2554. Independent invented household: pay 1000, Budget plan=spent=200 each period.
// Dec 22 two 60 debits: one names its card and its posted receipt; the other names none.
// Running & finished: 1000-200-60-60=680, next 800. The named payment alone: 740.
// A second different 70 debit: 670. A second receipt of the same amount: 680, unchanged.
const assert=require('node:assert/strict');
const h=require('./lib/cards-one-rule/household');
const {D,NOTE_D}=h.cards, B='chequing-a',date='2026-12-22';
const row=(acct,amount,payee,extra={})=>({acct,date,amount,payee,cat:'Transfer',...extra});
const named=row(B,60,'TV123 TFR-TO C/C',{notes:NOTE_D});
const receipt=row(D,-60,'PAYMENT - THANK YOU');
const unnamed=n=>row(B,n,'TV999 TFR-TO C/C');
const plan={plan:[200,0],minimums:[[D,30,60]]};
const cases=[
 ['named + nameless same amount',[named,receipt,unnamed(60)],680],
 ['one named',[named,receipt],740],
 ['different amount',[named,receipt,unnamed(70)],670],
 ['two receipts and one named',[named,receipt,unnamed(60),{...receipt}],680],
];
(async()=>{await h.driver.ready; for(const [name,rows,want] of cases){const got=await h.play(rows,plan);
  console.log(name,JSON.stringify(got)); assert.deepEqual([got.before,got.running,got.finished,got.next,got.later],[800,want,want,800,800],name);
 }
 const all=[...h.PAYS,...h.FOOD,...cases[0][1]], day='2026-12-31';
 const reading=await h.driver.session().refresh(h.household(plan),h.at(day,12).toISOString(),h.snapshot(all,day,12),'ok',false);
 const page=await require('./lib/budget-page-harness').loadStackPage({data:reading.data});
 page.selectPeriod('2026-12-18');
 const line=page.context().recommendation.payPeriodViews.find(v=>v.start==='2026-12-18').stackSummary.credit.lines.find(l=>l.id===D);
 assert.deepEqual([line.creditRow.paid,line.creditRow.total,line.minimumCovered.value],[60,60,true],'named credit row and minimum are independently proved');
 console.log('named Credit row 60/60, minimum paid');
 h.driver.close();})().catch(e=>{console.error(e);h.driver.close();process.exitCode=1;});
