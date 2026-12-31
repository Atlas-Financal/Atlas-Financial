'use strict';
// Both real saver entry points, invented observation, injected in-memory SQL.
// The source snapshot is unchanged whether the display slot is on or off.
const assert=require('node:assert/strict');
const A=require('../scripts/last-display-store'),G=require('../scripts/period-history-session-gate'),P=require('../scripts/private-period-history-postgres'),R=require('../scripts/period-history-refresh-capture'),T=require('../scripts/period-history-auto-capture'),Fx=require('./fixtures/private-period-history-input');
process.env.RENDER='true';process.env.RENDER_GIT_COMMIT='0bb6187e492a061488bd985f3b676dad615f703e';
const input=Fx.input({day:Fx.NEXT,income:true,periodStart:Fx.START}),now=()=>new Date(input.capturedAt);
const raw=structuredClone(input);delete raw.kind;delete raw.periodStart;delete raw.capturedAt;
const display={start:Fx.START,end:Fx.END,at:Fx.END+'T18:00:00Z',trust:'calculated',values:[200,0,80,0,0,0,120]};
const binding={start:display.start,end:display.end,household:'a'.repeat(64),fingerprint:'b'.repeat(64)};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function scenario(mode,on){
 const rows=[],gate=G.create(),store=P.createPeriodHistoryPostgresStore({client:{async query(sql,v){
   if(['BEGIN','ROLLBACK','COMMIT'].includes(sql))return{command:sql,rows:[]};
   if(sql.includes('advisory_xact_lock'))return{command:'SELECT',rows:[{locked:true}]};
   if(sql.startsWith('SELECT sequence'))return{command:'SELECT',rows:structuredClone(rows)};
   if(sql.startsWith('INSERT INTO')&&sql.includes('.revisions')){rows.push({sequence:v[0],revision_id:v[1],record:v[2]});return{command:'INSERT',rowCount:1,rows:[]};}
   throw Error('unexpected archive query');
 }}});
 let writes=0;
 const cache=A.create({env:{ATLAS_LAST_DISPLAY_CACHE:on?'on':'off',ATLAS_PERIOD_HISTORY_DATABASE_URL:'invented'},gate,now:()=>now().getTime(),
   open:async()=>({writeDisplay:async()=>{assert.equal(gate.saving(),false);writes++;},retire:async()=>{}})});
 const finish=gate.saveStarted();assert.equal(cache.offer(binding,display),on);
 let result;
 try {
   if(mode==='refresh')result=(await R.captureOnce({input:structuredClone(raw),store,now})).closing;
   else result=(await T.runOnce({canonical:raw.data,env:{},period:{start:Fx.START,end:Fx.END},windowStart:raw.payload.fetchedAt,
     openStore:async()=>({...store,onLoss:()=>()=>{},claimWindow:async()=>true,retire:async()=>{}}),
     observe:async()=>({qualified:true,evidence:{payload:raw.payload}}),buildInput:()=>structuredClone(raw),now})).closing;
   assert.equal(writes,0,'no display write while saver owns its turn');
   assert.equal(result,'appended');assert.ok(rows.length>0);
 }finally{finish();}
 await wait(25);assert.equal(writes,on?1:0);
 return rows;
}
(async()=>{for(const mode of ['refresh','timed']){
 const off=await scenario(mode,false),on=await scenario(mode,true);assert.deepEqual(on,off,mode+' saved revisions are byte-for-byte identical');
 console.log(mode+': '+on.length+' identical appended record(s) on/off');
}})().catch(e=>{console.error(e);process.exitCode=1;});
