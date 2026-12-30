'use strict';
// Cold shell without a provider observation must not label the old plan as today.
const assert=require('node:assert/strict'),H=require('./lib/refresh-household/house'),S=require('./lib/refresh-household/scenario');
const {loadStackPage}=require('./lib/budget-page-harness');
const RealDate=Date,now=RealDate.parse('2026-12-30T18:00:00Z');
class FixedDate extends RealDate{constructor(...a){super(...(a.length?a:[now]));}static now(){return now;}}
const D=require('./lib/refresh-household/driver')(require('node:path').resolve(__dirname,'..'),{identity:S.identity,coldProbe:true});
const dash=view=>view.stackSummary?.surplus?.amount==null;
(async()=>{
 await D.ready;D.setMap(H.accountMap);
 const d=H.canonical();d.meta.asOf='2026-09-18';
 const read=await D.session().refresh(d,new RealDate(now).toISOString(),H.snapshot(S.rowsFor({rows:()=>[]}),now-600000),'down',false);
 const cold=read.first;
 assert.equal(cold.liveOverlay.applied,false);
 assert.equal(cold.meta.asOf,'2026-09-18','calendar is not new bank evidence');
 assert.equal(cold.liveOverlay.calendarAsOf,'2026-12-30','actual no-compatible-picture server path publishes calendar only');
 const direct=structuredClone(cold);delete direct.liveOverlay.calendarAsOf;
 const before=await loadStackPage({data:direct,globals:{Date:FixedDate}});
 assert.equal(before.status(),'rendered');
 const original=before.context().recommendation.payPeriodViews;
 assert.equal(original.find(v=>v.role==='active')?.start,'2026-09-18');
 assert.ok(original.length>2&&original.every(dash));
 const page=await loadStackPage({data:cold,globals:{Date:FixedDate}});
 assert.equal(page.status(),'rendered',JSON.stringify(page.errors?.map(e=>e.map(x=>x?.stack||String(x)))));
 const rows=page.context().recommendation.payPeriodViews,active=rows.find(v=>v.role==='active');
 assert.equal(active?.start,'2026-12-25');assert.equal(active?.end,'2027-01-07');
 assert.equal(page.selectedKey(),'2026-12-25');
 assert.ok(original.every(v=>rows.some(r=>r.start===v.start&&r.end===v.end)),'all original timeline buttons retained');
 assert.ok(rows.some(v=>v.start==='2027-01-08'&&v.role==='future'));
 assert.ok(rows.every(dash),'every unproved button has no figure');
 assert.equal((page.blockHtml('waterfall').match(/\$[\d,]+/g)||[]).length,0);
 const F=require('../public/forecast');
 const missing=await loadStackPage({data:cold,globals:{Date:FixedDate},Forecast:{...F,spendingCycle:(plan,day)=>day==='2026-12-30'?null:F.spendingCycle(plan,day)}});
 assert.equal(missing.status(),'rendered');
 assert.ok(missing.context().recommendation.payPeriodViews.every(v=>v.role!=='active'&&dash(v)),'without a provable calendar no old period is called current');
 const earlier=original.find(v=>v.role==='active').start;
 page.selectPeriod(earlier);assert.equal(page.selectedKey(),earlier,'previously visible period remains selectable');
 assert.equal((page.blockHtml('waterfall').match(/\$[\d,]+/g)||[]).length,0);
 cold.periodHistory=[{schema:'atlas-private-period-history-projection/v1', capturedAt:'2026-12-25T18:00:00Z',content:{
  kind:'closing',closingState:'complete-at-capture',asOf:'2026-12-24',period:{start:'2026-12-11',end:'2026-12-24',timezone:'America/Vancouver'},
  publication:{incomeTotal:3000,available:3000,incomeTrust:'calculated',income:[],otherIncome:{amount:0},budgetHold:0,balanceAfterDeductions:3000}}}];
 const history=await loadStackPage({data:cold,globals:{Date:FixedDate}});
 assert.equal(history.status(),'rendered');
 const h=history.context().recommendation.payPeriodViews;
 assert.equal(h.find(v=>v.role==='active')?.start,'2026-12-25');
 assert.equal(h.find(v=>v.start==='2026-12-11')?.role,'past');
 assert.ok(h.find(v=>v.start==='2026-12-11')?.capturedClose);
 console.log('Actual cold shell: explicit current calendar, old/next timeline dashes and saved history retained.');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>D.close());
