'use strict';
// Real page-refresh workers with invented loopback provider and in-memory archive.
// Fixture ledger: 2400 − 155 − 790 − 1300 − 60 = 95.
const assert=require('node:assert/strict'), H=require('./lib/refresh-household/house'), S=require('./lib/refresh-household/scenario');
const D=require('./lib/refresh-household/driver')(require('node:path').resolve(__dirname,'..'),{identity:S.identity,displayProbe:true});
const A=require('../scripts/last-display-store'), G=require('../scripts/period-history-session-gate');
const env={ATLAS_LAST_DISPLAY_CACHE:'on',ATLAS_PERIOD_HISTORY_DATABASE_URL:'invented-local-double'},wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 await D.ready;D.setMap(H.accountMap);const rows=S.rowsFor({rows:()=>[]}),s=D.session();
 const t=S.at('2026-10-05',12),read=async (time,build)=>s.refresh(H.canonical(),H.iso(time),H.snapshot(rows,time-600000),'ok',false,build);
 await read(t); // the original cold worker can be invalidated by first-load module discovery
 const r=await read(t+3600000);
 assert.equal(r.adm,'eligible-for-display');assert.equal(r.check.qualified,true);assert.ok(r.displayBinding);
 const display=A.displayFromAnswer(r.data,D.advise(r.data)), hand=[2400,155,790,1300,60,0,95];
 assert.deepEqual(display.values,hand);
 let row=null,gate=G.create();const open=async()=>({readDisplay:async()=>row,writeDisplay:async({record})=>{row=record},retire:async()=>{}});
 const store=A.create({env,gate,open});assert.ok(store.offer(r.displayBinding,display));await wait(25);assert.ok(row);
 const cold=A.create({env,gate,open});await cold.loadOnce();
 // Reordering JSON keys is not a rule change across an update.
 D.setIdentity(Object.fromEntries(Object.entries(S.identity).reverse()));
 s.restart();
 const same=await read(t+7200000,'b'.repeat(40));
 assert.equal(same.displayProbes[0],null,'no restored display before /me proof');
 const proof=same.displayProbes.find(Boolean);assert.ok(proof,'existing worker attests household before the completed read');
 assert.deepEqual(cold.read(proof),display,'same active period reads exact earlier display');
 assert.deepEqual(A.displayFromAnswer(same.data,D.advise(same.data)).values,hand);
 // If the identity changes between the served observation and a later
 // display offer, the older observation cannot acquire the new fingerprint.
 const changedIdentity=structuredClone(S.identity);changedIdentity.rules[0].payeePattern='Invented changed identity';
 D.setIdentity(changedIdentity);
 assert.equal(s.binding(H.canonical(),same.data.liveOverlay.fetchedAt),null,'changed identity cannot authorize earlier answer');
 const noCache=async(label,canonical,stamp,snapshot)=>{
   s.restart();
   const r=await s.refresh(canonical,H.iso(stamp),snapshot||H.snapshot(rows,stamp-600000),'ok',false,'c'.repeat(40));
   assert.equal(r.displayProbes[0],null,label+': no identity before /me');
   for(const proof of r.displayProbes.filter(Boolean))assert.equal(cold.read(proof),null,label+': binding refuses');
   assert.equal(cold.read(r.displayBinding),null,label+': admission cannot read');
 };
 await noCache('changed identity',H.canonical(),t+3*3600000);
 D.setIdentity(S.identity);
 const changedPlan=H.canonical();changedPlan.plan.income[0].amount+=1;
 await noCache('changed plan',changedPlan,t+4*3600000);
 const changedDebt=H.canonical();changedDebt.debts[0].statementCloseDay+=1;
 await noCache('changed debt settings only',changedDebt,t+4.5*3600000);
 const wrongHousehold=H.snapshot(rows,t+5*3600000-600000);wrongHousehold.me={id:2,account_id:999999};
 await noCache('changed household',H.canonical(),t+5*3600000,wrongHousehold);
 const changedMap=structuredClone(H.accountMap);[changedMap.mappings[0].providerAccountId,changedMap.mappings[1].providerAccountId]=[changedMap.mappings[1].providerAccountId,changedMap.mappings[0].providerAccountId];
 D.setMap(changedMap);await noCache('changed account map',H.canonical(),t+6*3600000);
 D.setMap(H.accountMap);D.setIdentity(null);await noCache('unreadable identity',H.canonical(),t+7*3600000);
 D.setIdentity(S.identity);
 s.restart();const next=await read(S.at('2026-10-16',12));
 assert.equal(next.displayProbes[0],null);
 for(const p of next.displayProbes.filter(Boolean))assert.equal(cold.read(p),null,'a different period never reads old figures');
 assert.equal(cold.read(next.displayBinding),null);
 console.log('Last display real refresh: no identity before /me; same-period attestation across builds and exact figures; changed household, plan, debt settings, map, identity, unavailable identity and next period refused. Loopback identity proof '+Math.round(same.firstProofMs)+' ms (not host timing).');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>D.close());
