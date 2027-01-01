'use strict';
// #2533/#2557: a restart, archive temporarily unreadable, provider unavailable.
// A saved close (invented income 3000, no deductions) remains 3000; the running and
// future figures never existed on this cold shell and therefore remain dashes.
const assert=require('node:assert/strict');
const H=require('./lib/refresh-household/house'),S=require('./lib/refresh-household/scenario');
const {loadStackPage}=require('./lib/budget-page-harness');
const Read=require('../scripts/period-history-read'),Gate=require('../scripts/period-history-session-gate');
const RealDate=Date, now=RealDate.parse('2026-12-30T18:00:00Z');
class FixedDate extends RealDate{constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
const D=require('./lib/refresh-household/driver')(require('node:path').resolve(__dirname,'..'),{identity:S.identity,coldProbe:true});
const past='2026-12-11', current='2026-12-25';
const record={schema:'atlas-private-period-history-projection/v1',revisionId:'a'.repeat(64),capturedAt:'2026-12-25T18:00:00Z',content:{
 kind:'closing',closingState:'complete-at-capture',asOf:'2026-12-24',period:{start:past,end:'2026-12-24',timezone:'America/Vancouver'},
 publication:{incomeTotal:3000,available:3000,incomeTrust:'calculated',income:[],otherIncome:{amount:0},budgetHold:0,balanceAfterDeductions:3000,closeStackSurplus:{amount:3000,trust:'calculated',basis:'period-formula',asOf:'2026-12-24'}}}};
const settle=async()=>{for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));};
const visible=(page,start)=>page.context().recommendation.payPeriodViews.find(v=>v.start===start);
const amount=v=>v?.stackSummary?.surplus?.amount??null;
(async()=>{
 await D.ready; D.setMap(H.accountMap);const canonical=H.canonical();
 const read=await D.session().refresh(canonical, new RealDate(now).toISOString(), H.snapshot(S.rowsFor({rows:()=>[]}), now-600000),'down',false);
 const cold=read.first; assert.equal(cold.liveOverlay.applied,false);assert.equal(cold.liveOverlay.operatingPlan,'unavailable');
 let release;const reader=Read.create({env:{[Read.FLAG]:'on'},gate:Gate.create(),log(){},openStore:()=>new Promise(resolve=>{release=()=>resolve({read:async()=>[{revisionId:record.revisionId,kind:'closing',period:record.content.period,record}],retire:async()=>{}});})});
 reader.readAtStart(); const first=reader.withHistory(cold);assert.equal(first.periodHistoryStatus.reason,'history-not-loaded');
 let ask=null, polls=0, response=null;
 const fetch=async url=>{url=String(url);if(url.includes('balance-history')||url.includes('periods'))return {ok:true,status:200,json:async()=>null};
 assert.ok(!url.includes('refresh=force'),'never start a provider refresh for archive-only recovery');
 const status=url.includes('refresh=status');if(status)polls++;
 return {ok:true,status:200,headers:{get:()=>null},json:async()=>structuredClone(status?(response||reader.withHistory(cold)):first)};};
 const timer=(fn,ms,...args)=>{if(ms===15000){const h={unref(){}};ask={fn,h};return h;}return setTimeout(fn,ms,...args);};
 const clear=h=>{if(h&&ask?.h===h)ask=null;else clearTimeout(h);};
 const page=await loadStackPage({data:first,globals:{Date:FixedDate,fetch,setTimeout:timer,clearTimeout:clear}});
 assert.equal(page.status(),'rendered');assert.equal(amount(visible(page,past)),null);assert.equal(amount(visible(page,current)),null);
 assert.ok(ask,'first opening without any provider picture must still ask for its missing archive');
 // Still-unavailable archive leaves the page alone and the same timer asks again.
 await ask.fn();await settle();assert.equal(polls,1);assert.ok(ask);assert.equal(amount(visible(page,past)),null);
 // No second opening, no new provider reading; the already-started archive read succeeds.
 release();await settle(); const accepted=reader.withHistory(cold);assert.equal(accepted.periodHistory.length,1);
 // A changed plan or day is not the same cold shell. Wait for the matching status response.
 response=structuredClone(accepted);response.plan.income[0].amount+=1;await ask.fn();await settle();
 assert.equal(polls,2);assert.ok(ask);assert.equal(amount(visible(page,past)),null);
 response=structuredClone(accepted);response.liveOverlay.calendarAsOf='2026-12-31';await ask.fn();await settle();
 assert.equal(polls,3);assert.ok(ask);assert.equal(amount(visible(page,past)),null);
 response=accepted;await ask.fn();await settle();
 assert.equal(polls,4);assert.equal(page.status(),'rendered');assert.equal(amount(visible(page,past)),3000,'saved close restored in place');
 assert.equal(amount(visible(page,current)),null,'no running figure invented');assert.ok(page.context().recommendation.payPeriodViews.filter(v=>v.role==='future').every(v=>amount(v)===null));
 assert.equal(page.selectedKey(),current);assert.equal(ask,null,'no polling after archive is read');
 // Explicit history hold, absent archive, and a successfully read empty archive are not startup debt.
 for(const history of [{periodHistoryStatus:{status:'unavailable',reason:'history-held'}},{},{periodHistory:[]}]){
   ask=null; const supplied={...cold,...history};const control=await loadStackPage({data:supplied,globals:{Date:FixedDate,setTimeout:timer,clearTimeout:clear}});
   assert.equal(control.status(),'rendered');assert.equal(ask,null,'no archive poll when hold, unconfigured or already read');
   assert.equal(amount(visible(control,current)),null);
 }
 console.log('PASS cold first opening: delayed archive arrives automatically; prior 3000, current & future dashes; unavailable/changed plan/changed day rejected, hold/off/empty do not poll');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>D.close());
