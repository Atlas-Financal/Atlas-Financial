'use strict';
// Invented fixtures only, no local/private financial files or database.
const assert = require('node:assert/strict'), fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const A=require('../scripts/last-display-store'), G=require('../scripts/period-history-session-gate'), P=require('../scripts/page-answer'), F=require('../public/forecast');
const env={ATLAS_LAST_DISPLAY_CACHE:'on',ATLAS_PERIOD_HISTORY_DATABASE_URL:'invented'};
const binding={household:'a'.repeat(64),fingerprint:'b'.repeat(64),start:'2026-10-02',end:'2026-10-15'};
const at='2026-10-05T18:00:00Z', d=require('./fixtures/savings-daily-consumer-data')();
d.liveOverlay.fetchedAt=at;d.liveOverlay.currentPeriodActuals.transactionCoverage='complete';
const display={start:binding.start,end:binding.end,at,trust:'estimated',values:[200,40,80,0,0,0,80]}; // 200 - 40 - 80 = 80
const {question}=P.pageRules(), {inputs}=question(F,d,null), advice=F.recommend(d.plan,d.meta.asOf,inputs);
assert.deepEqual(A.displayFromAnswer(d,advice),display);
const copy=value=>structuredClone(value);
for(const mutate of [x=>x.liveOverlay.retainedRefresh={},x=>x.liveOverlay.scopedCardRefresh={},x=>x.liveOverlay.currentPeriodActuals.pendingCoverage='incomplete',x=>x.liveOverlay.currentPeriodActuals.transactionCoverage='incomplete',x=>x.liveOverlay.operatingPlan='unavailable',x=>x.liveOverlay.paydayViewAsOf='2026-10-16']){
  const bad=copy(d);mutate(bad);assert.equal(A.displayFromAnswer(bad,advice),null);
}
const badAdvice=copy(advice);badAdvice.payPeriodViews.find(v=>v.role==='active').stackSummary.surplus.planningEstimate={amount:85};assert.equal(A.displayFromAnswer(d,badAdvice),null);
const encoded=A.encode(binding,display);assert.ok(encoded);assert.deepEqual(A.decode(encoded).display,display);assert.equal(A.encode(binding,{...display,at:'2026-10-16T10:00:00Z'}),null);assert.equal(A.decode(encoded.replace('80','90')),null);assert.equal(A.decode('x'.repeat(4097)),null);
assert.equal(A.encode(binding,{...display,notes:['unapproved']}),null);
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-display-proof-')), periodsFile=path.join(folder,'invented-periods.json');fs.writeFileSync(periodsFile,'null');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
 let persisted=null, gate=G.create(), writes=0, reads=0;
 const open=async()=>({readDisplay:async()=>{reads++;return persisted},writeDisplay:async({record})=>{assert.equal(gate.saving(),false);persisted=record;writes++},retire:async()=>{}});
 const disabled=A.create({env:{...env,ATLAS_LAST_DISPLAY_CACHE:'off'},gate,open});await disabled.loadOnce();assert.equal(disabled.offer(binding,display),false);assert.equal(disabled.read(binding),null);assert.equal(reads,0);
 const s=A.create({env,gate,open});const stop=gate.saveStarted();assert.ok(s.offer(binding,display));await wait(15);assert.equal(writes,0);stop();await wait(30);assert.equal(writes,1);assert.equal(s.read(binding),null,'only the boot-loaded record is displayed');assert.equal(s.offer(binding,display),false);assert.equal(s.offer(binding,{...display,at:'2026-10-04T18:00:00Z'}),false);
 const cold=A.create({env,gate,open});await cold.loadOnce();await cold.loadOnce();assert.equal(reads,1);assert.deepEqual(cold.read(binding),display);
 // An offered future reading must not poison the monotonic in-process slot.
 const laterAt='2026-10-05T20:00:00Z', honestAt='2026-10-05T19:00:00Z';
 let currentNow=Date.parse(honestAt), kept=null;
 const fakeOpen=async()=>({readDisplay:async()=>kept,writeDisplay:async({record})=>{kept=record},retire:async()=>{}});
 const offerClock=A.create({env,gate:G.create(),open:fakeOpen,now:()=>currentNow});
 assert.equal(offerClock.offer(binding,{...display,at:laterAt}),false,'future offer must not advance latestAt');
 assert.ok(offerClock.offer(binding,{...display,at:honestAt}),'honest later display admitted after refusing future');
 await wait(25);assert.equal(A.decode(kept).display.at,honestAt);
 // A persisted future slot from an older build is also not a valid watermark.
 kept=A.encode(binding,{...display,at:laterAt});
 const bootClock=A.create({env,gate:G.create(),open:fakeOpen,now:()=>currentNow});await bootClock.loadOnce();
 assert.equal(bootClock.read(binding),null);assert.ok(bootClock.offer(binding,{...display,at:honestAt}),'future on disk must not poison latestAt');
 await wait(25);assert.equal(A.decode(kept).display.at,honestAt);
 // A save already in progress at boot must not permanently forfeit the read.
 const gateBusy=G.create(),endSave=gateBusy.saveStarted();let readCount=0;
 const bootBusy=A.create({env,gate:gateBusy,open:async()=>({readDisplay:async()=>{readCount++;return encoded},retire:async()=>{}})});
 const bootWork=bootBusy.loadOnce();await wait(20);assert.equal(readCount,0);endSave();await bootWork;
 assert.deepEqual(bootBusy.read(binding),display,'one boot request eventually reads once save ends');assert.equal(readCount,1);
 // A save starting while the first connection opens must get its turn.
 const gateRace=G.create();let completeOpen,opened=0,actualReads=0;
 const bootRace=A.create({env,gate:gateRace,open:async()=>{opened++;if(opened===1)await new Promise(resolve=>{completeOpen=resolve});return {readDisplay:async()=>{actualReads++;return encoded},retire:async()=>{}}}});
 const raceWork=bootRace.loadOnce();await wait(10);const stopRace=gateRace.saveStarted();completeOpen();await wait(15);assert.equal(actualReads,0);assert.equal(opened,1);stopRace();await raceWork;
 assert.equal(actualReads,1);assert.equal(opened,2);assert.deepEqual(bootRace.read(binding),display);
 // Same period, but the wall clock moved backwards after a restart.
 const future=A.create({env,gate,open,now:()=>Date.parse(at)-1});await future.loadOnce();
 assert.equal(future.read(binding),null,'future-dated stored display must never be shown');
 const instant=A.create({env,gate,open,now:()=>Date.parse(at)});await instant.loadOnce();
 assert.deepEqual(instant.read(binding),display,'exact present instant remains readable');
 for(const b of [{...binding,household:'d'.repeat(64)},{...binding,fingerprint:'c'.repeat(64)},{...binding,start:'2026-10-16',end:'2026-10-29'},null])assert.equal(cold.read(b),null);
 cold.retireDisplay();assert.equal(cold.read(binding),null);
 // Exact adapter SQL with a fake client. Existing revisions are never
 // addressed by cache reads/writes; absence/wrong shape fails closed.
 const Pg=require('../scripts/private-period-history-postgres');
 // The ordinary owner retains its closed capability surface. Only the
 // dedicated optional opener asks for the display's two operations.
 const {pgWorld,URL_VALUE}=require('./fixtures/period-history-pg-double');
 const openOwner=require('../scripts/settlement-evidence-postgres-connection').createSettlementEvidencePostgresConnection;
 const world=pgWorld(), owner=await openOwner({Client:world.Client,config:Pg.parseDatabaseUrl(URL_VALUE),schema:'atlas_period_history',profile:'period-history'});
 assert.deepEqual(Object.keys(owner).sort(),['onLoss','periodHistory','retainedPicture','retire','status']);await owner.retire();
 const opt=pgWorld(), dedicated=await Pg.openLastDisplayPostgres({env:{[Pg.ENV_NAME]:URL_VALUE},Client:opt.Client});
 assert.deepEqual(Object.keys(dedicated).sort(),['readDisplay','retire','writeDisplay']);
 assert.equal(opt.queries.length,4,'ordinary preflight only, no new table accessed at connect');await dedicated.retire();
 const bad=pgWorld();
 await assert.rejects(openOwner({Client:bad.Client,config:Pg.parseDatabaseUrl(URL_VALUE),schema:'atlas_period_history',scope:'invented',profile:'settlement',lastDisplay:true}),e=>e.diagnostic?.category==='invalid-config');
 assert.equal(bad.constructed,0,'unrelated connection cannot obtain display capability');
 const columns=[['slot','smallint'],['checked_at','timestamp with time zone'],['record','text']].map(([name,type])=>({name,type,kind:'r',persistence:'p',rls:false,required:true,pk:1}));
 let dbRow=null,dbAt=null,queries=[],shape=columns;
 const adapter=Pg.createPeriodHistoryPostgresStore({client:{async query(sql,args){
   queries.push(sql);
   if(sql.includes('pg_catalog.pg_attribute'))return{command:'SELECT',rows:shape};
   if(sql.startsWith('SELECT slot, record'))return{command:'SELECT',rows:dbRow?[{slot:1,record:dbRow}]:[]};
   if(sql.startsWith('INSERT INTO')&&sql.includes('last_display')){assert.match(sql,/ON CONFLICT \(slot\).*checked_at < EXCLUDED.checked_at/);if(dbAt&&dbAt>=args[0]&&!(sql.includes('checked_at > $3::timestamptz')&&Date.parse(dbAt)>Date.parse(args[2])))return{command:'INSERT',rowCount:0};dbAt=args[0];dbRow=args[1];return{command:'INSERT',rowCount:1};}
   throw Error('unexpected query');
 }}});
 assert.equal(await adapter.readDisplay(),null);
 assert.equal(await adapter.writeDisplay({checkedAt:at,record:encoded}),'written');
 assert.equal(await adapter.writeDisplay({checkedAt:'2026-10-04T18:00:00Z',record:encoded}),'kept-newer');
 assert.equal(await adapter.readDisplay(),encoded);
 // A future legacy watermark cannot displace an honest present write.
 const futureDBAt=new Date(Date.now()+86400000).toISOString();dbAt=futureDBAt;dbRow='invented-future-row';
 assert.equal(await adapter.writeDisplay({checkedAt:at,record:encoded}),'written');
 assert.equal(await adapter.readDisplay(),encoded);assert.equal(dbAt,at);
 await assert.rejects(adapter.writeDisplay({checkedAt:futureDBAt,record:encoded}));
 assert.equal(await adapter.writeDisplay({checkedAt:'2026-10-04T18:00:00Z',record:encoded}),'kept-newer');

 shape=columns.slice(0,2);await assert.rejects(adapter.readDisplay());await assert.rejects(adapter.writeDisplay({checkedAt:at,record:encoded}));
 assert.ok(queries.every(sql=>!sql.includes('.revisions')&&!sql.includes('.picture')));
 const missing=A.create({env,gate,open:async()=>{throw Error('invented missing table')}});await missing.loadOnce();assert.equal(missing.read(binding),null);
 // Real existing worker's answer, no second Forecast. Off worker protocol unchanged.
 const messages=[];P.answer({documents:[JSON.stringify(d)],periodsFile,keepDisplay:true},{postMessage:m=>messages.push(m)});
 const projected=messages.find(m=>m.display);assert.deepEqual(projected.display,display);
 const ordinary=[];P.answer({documents:[JSON.stringify(d)],periodsFile},{postMessage:m=>ordinary.push(m)});
 assert.ok(ordinary.every(m=>!Object.hasOwn(m,'display')));
 assert.deepEqual(ordinary.find(m=>m.key).advice,projected.advice);
 // The same normal admitted body must finish sending before the cache is offered.
 let sent=null, offers=[];const engine=P.create({build:'invented',views:()=>[d],periodsFile,gate:G.create(),offerDisplay:(b,v)=>offers.push([b,v])});
 engine.body(d,{displayBinding:binding,afterSend:f=>sent=f});
 engine.prepare();let prepared=false;
 for(let i=0;i<1000;i++){await wait(40);if(engine.body(d).includes('forecastAnswers')){prepared=true;break;}}
 assert.ok(prepared,'the real worker must finish and publish its answer before the send control');
 assert.equal(offers.length,0);assert.ok(sent);sent();assert.deepEqual(offers,[[binding,display]]);
 console.log('Last display: scalar projection, ordinary worker bytes, no write before served response, monotonic store, save exclusion, restart, refusal, disabled all passed.');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>fs.rmSync(folder,{recursive:true,force:true}));
