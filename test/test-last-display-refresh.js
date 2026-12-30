'use strict';
// Real page-refresh workers with invented loopback provider and in-memory archive.
// Fixture ledger: 2400 − 155 − 790 − 1300 − 60 = 95.
const assert=require('node:assert/strict'), H=require('./lib/refresh-household/house'), S=require('./lib/refresh-household/scenario');
const D=require('./lib/refresh-household/driver')(require('node:path').resolve(__dirname,'..'),{identity:S.identity,displayProbe:true});
const A=require('../scripts/last-display-store'), G=require('../scripts/period-history-session-gate');
const env={ATLAS_LAST_DISPLAY_CACHE:'on',ATLAS_PERIOD_HISTORY_DATABASE_URL:'invented-local-double'},wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 await D.ready;D.setMap(H.accountMap);const rows=S.rowsFor({rows:()=>[]}),s=D.session();
 const t=S.at('2026-10-05',12),read=async time=>s.refresh(H.canonical(),H.iso(time),H.snapshot(rows,time-600000),'ok',false);
 await read(t); // the original cold worker can be invalidated by first-load module discovery
 const r=await read(t+3600000);
 assert.equal(r.adm,'eligible-for-display');assert.equal(r.check.qualified,true);assert.ok(r.displayBinding);
 const display=A.displayFromAnswer(r.data,D.advise(r.data)), hand=[2400,155,790,1300,60,0,95];
 assert.deepEqual(display.values,hand);
 let row=null,gate=G.create();const open=async()=>({readDisplay:async()=>row,writeDisplay:async({record})=>{row=record},retire:async()=>{}});
 const store=A.create({env,gate,open});assert.ok(store.offer(r.displayBinding,display));await wait(25);assert.ok(row);
 const cold=A.create({env,gate,open});await cold.loadOnce();s.restart();
 const same=await read(t+7200000);
 assert.equal(same.displayProbes[0],null,'no restored display before /me proof');
 const proof=same.displayProbes.find(Boolean);assert.ok(proof,'existing worker attests household before the completed read');
 assert.deepEqual(cold.read(proof),display,'same active period reads exact earlier display');
 assert.deepEqual(A.displayFromAnswer(same.data,D.advise(same.data)).values,hand);
 s.restart();const next=await read(S.at('2026-10-16',12));
 assert.equal(next.displayProbes[0],null);
 for(const p of next.displayProbes.filter(Boolean))assert.equal(cold.read(p),null,'a different period never reads old figures');
 assert.equal(cold.read(next.displayBinding),null);
 console.log('Last display real refresh: no identity before /me; same-period attestation and exact figures; next period refused. Loopback identity proof '+Math.round(same.firstProofMs)+' ms (not host timing).');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>D.close());
