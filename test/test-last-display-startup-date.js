'use strict';
// Cold shell without a provider observation must not label the old plan as today.
const assert=require('node:assert/strict'),H=require('./lib/refresh-household/house');
const {loadStackPage}=require('./lib/budget-page-harness');
const RealDate=Date,now=RealDate.parse('2026-12-30T18:00:00Z');
class FixedDate extends RealDate{constructor(...a){super(...(a.length?a:[now]));}static now(){return now;}}
(async()=>{
 const d=H.canonical();d.meta.asOf='2026-09-18';d.liveOverlay={applied:false,operatingPlan:'unavailable'};
 const page=await loadStackPage({data:d,globals:{Date:FixedDate}});
 assert.equal(page.status(),'rendered');
 const active=page.context().recommendation.payPeriodViews.find(v=>v.role==='active');
 assert.equal(active?.start,'2026-12-25');assert.equal(active?.end,'2027-01-07');
 assert.equal(page.selectedKey(),'2026-12-25');
 assert.equal(active.stackSummary?.surplus?.amount??null,null);
 assert.equal((page.blockHtml('waterfall').match(/\$[\d,]+/g)||[]).length,0);
 // A genuinely saved older record remains selectable as history, never
 // promoted to today's active date. Its published numbers are not rebuilt.
 d.periodHistory=[{schema:'atlas-private-period-history-projection/v1', capturedAt:'2026-12-25T18:00:00Z',content:{
  kind:'closing',closingState:'complete-at-capture',asOf:'2026-12-24',period:{start:'2026-12-11',end:'2026-12-24',timezone:'America/Vancouver'},
  publication:{incomeTotal:3000,available:3000,incomeTrust:'calculated',income:[],otherIncome:{amount:0},budgetHold:0,balanceAfterDeductions:3000}}}];
 const history=await loadStackPage({data:d,globals:{Date:FixedDate}});
 assert.equal(history.status(),'rendered');
 const rows=history.context().recommendation.payPeriodViews;
 assert.equal(rows.find(v=>v.role==='active')?.start,'2026-12-25');
 assert.equal(rows.find(v=>v.start==='2026-12-11')?.role,'past');
 assert.ok(rows.find(v=>v.start==='2026-12-11')?.capturedClose);
 console.log('Cold shell: current day, all unproved amounts withheld, saved history preserved.');
})().catch(e=>{console.error(e);process.exitCode=1;});
