'use strict';
// Invented late grocery purchase $60 dated Oct 1, first reported Oct 3, while a separate active-period card has an ambiguous native payment group.
// Closed hand: 3100 income - 250 bills - 82 Credit - 820 groceries = 1948. Add late 60 => 1888, Budget 880.
// New period: 2400 income - 155 bills - 1300 mortgage - 790 Budget - 60 credit = 95; the late 60 never belongs here.
const assert=require('node:assert/strict'),path=require('node:path');
const {H,at,rowsFor,identity,reading}=require('./lib/refresh-household/scenario');
const {loadStackPage,stripMarkup}=require('./lib/budget-page-harness');
const Pictures=require('../scripts/retained-picture-store');
const Pg=require('../scripts/private-period-history-postgres');
const driver=require('./lib/refresh-household/driver')(path.join(__dirname,'..'),{identity});
driver.setMap(H.accountMap);
const P='2026-09-18',END='2026-10-01',N='2026-10-02';
const base={id:90001,acct:'chequing-b',date:'2026-09-25',cents:82000,from:at('2026-09-25',8)};
const start=at('2026-10-03',8),gone=at('2026-10-04',8);
const late={id:90002,acct:'chequing-b',date:END,cents:6000,from:start,until:gone};
const group=[{id:90003,acct:'triangle',date:N,cents:700,pending:true,plaid:'invented-authorization',from:start},...[[90004,800],[90005,900]].map(([id,cents])=>({id,cents,acct:'triangle',date:N,plaid:'invented-posted-'+id,pplaid:'invented-authorization',from:start}))];
const pair=v=>[v?.surplus??null,v?.spent??null];
function archive(rows){return rows.filter(row=>(typeof row.record==='string'?row.record:JSON.stringify(row.record)).includes('"closing"')).map(row=>row.record);}
async function play(save,withLate,holdMode='ok',forget=false){
 const shared={rows:[],picture:null},session=driver.session(shared),rows=rowsFor({rows:()=>[base,...(Array.isArray(withLate)?withLate:withLate?[late]:[]),...group]});
 const out=[];
 async function refresh(day,hour,mode='ok',restart=false){if(restart)session.restart();const t=at(day,hour);const result=await session.refresh(H.canonical(),H.iso(t),H.snapshot(rows,t-600000),mode);
  const advice=driver.advise(result.data),read=reading(result.data,advice),overlay=result.data.liveOverlay;
  const page=await loadStackPage({data:result.data,periods:[]});page.selectPeriod(P);
  const printed=stripMarkup(page.blockHtml('waterfall').split('data-row="surplus"')[1]||'');
  const readAt=overlay?.closedPeriods?.reads?.find(row=>row.start===P)?.list?.at(-1)?.at;
  const persisted=shared.picture && JSON.parse(shared.picture.record).picture?.data.liveOverlay.closedPeriods?.reads?.find(row=>row.start===P)?.list?.at(-1)?.at;
  out.push({day,printed,check:{source:result.check?.source,qualified:result.check?.qualified,reason:result.check?.reason},old:pair(read.period(P)),active:pair(read),saved:read.period(P)?.saved,cap:result.cap.map(c=>c.closing),hold:overlay?.scopedCardRefresh,kept:read.kept,code:overlay?.operatingPlan,readAt,persisted,pictureAt:shared.picture?.checkedAt,available:advice.payPeriodViews.find(row=>row.role==='active')?.fromTodayFunding?.availableNow});
 }
 await refresh(END,20);
 if(save==='timer'){
   const t=at(N,0.1);const close=await session.timed(H.canonical(),H.iso(t),H.snapshot(rows,t-60000),{start:P,end:END});assert.equal(close,'appended','timed saver');
 }
 await refresh(N,7.5);
 const original=structuredClone(archive(shared.rows));
 const activeBefore=JSON.parse(shared.picture.record).picture;
 assert.equal(original.length,1,'exactly one saved close');
 if(forget)shared.picture=null;
 await refresh('2026-10-03',12,holdMode,true);
 // An unqualified provider answer is not evidence. Retry a failed cold
 // attempt before asking about the first qualified held observation.
 if(holdMode==='ok' && !out.at(-1).check.qualified){out.pop();await refresh('2026-10-03',13,holdMode);}
 await refresh('2026-10-04',12,holdMode,true);
 await refresh('2026-10-05',12,'ok');
 if(!shared.picture)return{out,picturePresent:false,unchanged:JSON.stringify(archive(shared.rows).slice(0,original.length))===JSON.stringify(original)};
 const activeAfter=JSON.parse(shared.picture.record).picture;
 const encoded=Pictures.encode(activeAfter);assert.ok(encoded,'the real retained validation accepts only the original clear picture');
 const decoded=Pictures.decode(encoded);assert.ok(decoded);assert.equal(decoded.checkedAt,activeAfter.checkedAt);
 assert.equal(decoded.closedHistoryAt,activeAfter.closedHistoryAt,'historical witness survives real retained codec');
 const withoutHistory=p=>{const {closedPeriods,...liveOverlay}=p.data.liveOverlay;return {checkedAt:p.checkedAt,plan:p.data.plan,liveOverlay};};
 const activeKept=JSON.stringify(withoutHistory(activeBefore))===JSON.stringify(withoutHistory(activeAfter));
 return {out,activeBefore,activeAfter,activeKept,unchanged:JSON.stringify(archive(shared.rows).slice(0,original.length))===JSON.stringify(original),original:original.length};
}
async function lineage(two){
 const candidate=two.activeAfter, before=two.activeBefore;
 const env={ATLAS_PERIOD_HISTORY_CAPTURE:'on',ATLAS_PERIOD_HISTORY_DATABASE_URL:'invented'};
 async function offer(prior){
  const original=Pictures.encode(prior);assert.ok(original);let stored=original,writes=0;
  const store=Pictures.create({env,observations:{exportClear:()=>candidate,holdsPicture:()=>true},
    open:async()=>({readPicture:async()=>stored,writePicture:async update=>{assert.equal(update.before,stored);assert.equal(update.checkedAt,before.checkedAt);stored=update.record;writes++;return 'written';},retire:async()=>{}}),
    gate:{tryAcquire:()=>()=>{},currentRelease:()=>null},validate:async(_kind,picture)=>Pictures.encode(picture),log(){}});
  await store.offer(env);return{stored,original,writes};
 }
 const coalesced=await offer(before);assert.equal(coalesced.writes,1,'coalesced proof extends its original ancestor');
 const concurrent=structuredClone(before),read=concurrent.data.liveOverlay.closedPeriods.reads.find(row=>row.start===P).list[0];
 // The same clear picture, another historical ancestor, competing proof.
 // A later candidate timestamp and the same old references are not enough.
 read.at='2026-10-02T16:00:00.000Z';concurrent.closedHistoryAt=read.at;
 if(read.revision){read.revision.delta=-3000;read.revision.rows[0][1]+=3000;}
 const refused=await offer(concurrent);assert.equal(refused.writes,0,'divergent historical proof must not be overwritten');
 assert.equal(refused.stored,refused.original);
}
async function sqlGuard(){
 let row={checkedAt:'2026-10-02T14:30:00.000Z',record:'old-proof'};
 const calls=[];const store=Pg.createPeriodHistoryPostgresStore({client:{async query(sql,v){calls.push([sql,v]);
   const [checkedAt,record,before]=v; const ok=before===undefined?row.checkedAt<checkedAt:row.checkedAt===checkedAt&&row.record===before;
   if(ok)row={checkedAt,record};return{command:before===undefined?'INSERT':'UPDATE',rowCount:ok?1:0};}}});
 const at=row.checkedAt;
 assert.equal(await store.writePicture({checkedAt:at,record:'new-proof',before:'old-proof'}),'written');
 assert.equal(await store.writePicture({checkedAt:at,record:'competing-proof',before:'old-proof'}),'kept-newer');
 assert.equal(row.record,'new-proof');
 assert.match(calls[0][0],/checked_at = \$1::timestamptz AND record = \$3/);
 assert.deepEqual(calls[0][1],[at,'new-proof','old-proof']);
 assert.equal(await store.writePicture({checkedAt:'2026-10-03T14:30:00.000Z',record:'new-clear'}),'written');
 assert.equal(await store.writePicture({checkedAt:at,record:'late-proof',before:'new-proof'}),'kept-newer');
 assert.equal(row.record,'new-clear');
}
(async()=>{let failed=0;try{
 await driver.ready;
 await driver.session().refresh(H.canonical(),H.iso(at(N,7.5)),H.snapshot(rowsFor({rows:()=>[]}),at(N,7.5)-600000),'ok',false);
 for(const save of ['refresh','timer'])try{
  const without=await play(save,false),have=await play(save,true);
  const before=have.out.find(x=>x.day===N),later=have.out.filter(x=>x.day>N),controls=without.out.filter(x=>x.day>N);
  console.log(save,JSON.stringify({old:before.old,later:later.map(x=>[x.day,x.old,x.active,x.hold,x.persisted,x.pictureAt]),controls:controls.map(x=>[x.old,x.active]),unchanged:have.unchanged,activeKept:have.activeKept}));
  assert.deepEqual(before.old,[1948,820]);assert.equal(before.saved,true);
  for(const [i,row] of later.entries()){
   assert.equal(row.check.qualified,true,row.day+': independent complete observation');
   assert.equal(row.hold,true,row.day+': unrelated card remains held');assert.equal(row.available,null,'no permission');
   assert.deepEqual(row.old,[1888,880],row.day+': old groceries $60 exactly once');
   assert.match(row.printed,/\$1,888/,row.day+': actual selected period page');
   assert.deepEqual(row.active,[95,17],row.day+': active Budget unchanged');
   assert.deepEqual(row.active,controls[i].active,row.day+': comparison against no late row');
   assert.deepEqual(controls[i].old,[1948,820]);
   assert.ok(row.persisted>row.pictureAt,'late historical witness retained while clear date remains');
   assert.equal(row.pictureAt,before.pictureAt,'no fresh clear picture invented');
  }
  assert.equal(have.unchanged,true,'archived record is byte-identical');assert.equal(have.activeKept,true,'retained active data is byte-identical');
  console.log('PASS '+save+' late row, restart and later disappearance');
 }catch(e){failed++;console.error('FAIL '+save,e.message);}
 try{const refused=await play('refresh',true,'partial');
  assert.deepEqual(refused.out.filter(row=>row.day>N).map(row=>row.old),[[1948,820],[1948,820],[1948,820]],'an incomplete list cannot prove the $60');
  assert.equal(refused.unchanged,true);console.log('PASS incomplete observation cannot alter saved history');
 }catch(e){failed++;console.error('FAIL incomplete',e.message);}
 try{const two=await play('refresh',[{...late,until:at('2026-10-06',8)},
   {...late,id:90009,from:at('2026-10-04',8),until:at('2026-10-06',8)}]);
  assert.deepEqual(two.out.filter(row=>row.day>N).map(row=>row.old),[[1888,880],[1828,940],[1828,940]],'two distinct equal late posted purchases, including restart');
  assert.equal(two.unchanged,true);assert.equal(two.activeKept,true);console.log('PASS second equal late purchase after restart');
  await lineage(two);console.log('PASS coalesced history extends ancestor; divergent history refused');
 }catch(e){failed++;console.error('FAIL equal purchase',e.message);}
 try{const cold=await play('refresh',true,'ok',true);
  assert.equal(cold.picturePresent,false,'no held source may create a clear picture');assert.equal(cold.unchanged,true);
  console.log('COLD NO-CLEAR (no correction asserted): '+JSON.stringify(cold.out.filter(row=>row.day>N).map(row=>row.old)));
 }catch(e){failed++;console.error('FAIL no-clear refusal',e.message);}
 try{await sqlGuard();console.log('PASS same-date history CAS, newer-clear refusal');}catch(e){failed++;console.error('FAIL CAS',e.message);}
 }finally{driver.close();}process.exitCode=failed?1:0;
})().catch(e=>{console.error(e);process.exitCode=1;});
