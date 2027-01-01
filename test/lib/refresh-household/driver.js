'use strict';
// The real refresh path (server-live-refresh, observation memory, close capture, saved-history read) in one process, fed by
// an invented Lunch Money-style provider on loopback. Household files are refused and no other host can be reached.
const Path=require('node:path'),fs=require('node:fs'),Module=require('node:module'),http=require('node:http'),net=require('node:net');
const {EventEmitter}=require('node:events'); const vm=require('node:vm');
const keep={}; for(const k of ['PATH','HOME','TMPDIR'])if(process.env[k])keep[k]=process.env[k];
for(const k of Object.keys(process.env))delete process.env[k]; Object.assign(process.env,keep);
module.exports=function createDriver(root,{identity,displayProbe=false,coldProbe=false,closeConnections=false}){
  const banned=/(^|\/)(data\.json|snapshots(\/|$)|raw(\/|$)|derived(\/|$)|positions\.csv|\.env)/;
  const rd=fs.readFileSync, ex=fs.existsSync, rootS=root+Path.sep;
  fs.readFileSync=function(f,...a){ if(typeof f==='string'){const r=Path.resolve(f); if(r.startsWith(rootS)){const rel=r.slice(rootS.length).split(Path.sep).join('/');
    if(rel==='docs/connectivity/transaction-identity.json')return JSON.stringify(identity);
    if(rel==='public/periods.json')return '{"monthly":[]}';
    if(banned.test(rel)||/^public\/balance-history\.json$/.test(rel))throw Object.assign(Error('household file refused '+rel),{code:'ENOENT'});}}
    return rd.call(this,f,...a);};
  fs.existsSync=function(f){ if(typeof f==='string'&&Path.resolve(f).startsWith(rootS)&&banned.test(Path.resolve(f).slice(rootS.length)))return false; return ex.call(this,f);};
  const conn=net.Socket.prototype.connect; net.Socket.prototype.connect=function(...a){const o=Array.isArray(a[0])?a[0][0]:a[0]; const h=o&&o.host||(typeof a[1]==='string'?a[1]:null); if(h&&!['127.0.0.1','localhost'].includes(h))throw Error('network refused '+h); return conn.apply(this,a);};
  // clock
  const RealDate=Date; let now=RealDate.now();
  class SimDate extends RealDate{constructor(...a){super(...(a.length?a:[now]));} static now(){return now;}}
  global.Date=SimDate;
  const R=f=>require(Path.join(root,f));
  // credentials: no token exists; placeholder only ever sent to loopback
  const cred=Path.join(root,'scripts/local-credentials.js'); const C=require(cred);
  C.envToken=()=>'invented-placeholder'; C.resolveLunchMoneyAccessToken=async()=>({token:'invented-placeholder',source:'env'});
  // provider
  let state=null,mode='ok',served=0;
  const server=http.createServer((q,r)=>{ const u=new URL(q.url,'http://x'),e=u.pathname.split('/').slice(2).join('/'); served++;
    // Long figure-only suites may opt out of reusing the loopback mock's sockets:
    // a reused idle socket can reset after a synchronous page draw while the event loop is busy.
    // The mock still answers every actual request; no provider reply, retry or timeout is bypassed.
    const send=(s,b)=>{r.writeHead(s,{'content-type':'application/json',...(closeConnections?{'connection':'close'}:{})});r.end(JSON.stringify(b));};
    if(q.method!=='GET')return send(500,{});
    if(mode==='down')return send(503,{});
    if(e==='me')return send(200,state.me||{id:1,account_id:424242});
    if(mode==='late503')return send(503,{});
    if(e==='plaid_accounts')return send(200,{plaid_accounts:mode==='noaccounts'?[]:state.accounts});
    if(e==='manual_accounts')return send(200,{manual_accounts:state.manual||[]});
    if(e==='categories')return send(200,{categories:state.categories});
    if(e==='tags')return send(200,{tags:state.tags});
    // Only the list of planned bills: not answered, answered with something else, or announced as one page of several.
    if(e==='recurring_items'&&mode==='nolist')return send(503,{});
    if(e==='recurring_items'&&mode==='badlist')return send(200,{});
    if(e==='recurring_items')return send(200,{recurring_items:state.recurring||[],...(mode==='halflist'?{has_more:true}:{})});
    // Only the ledger's budgets: neither read answered, the summary alone not, or answered with something else.
    if(mode==='nobudgets'&&(e==='budgets/settings'||e==='summary')||mode==='nosummary'&&e==='summary')return send(503,{});
    if(mode==='badbudgets'&&(e==='budgets/settings'||e==='summary'))return send(200,{});
    if(e==='budgets/settings')return send(200,{budget_period_granularity:'month',budget_period_quantity:1,budget_period_anchor_date:'2026-01-01'});
    if(e==='summary')return send(200,{aligned:false,categories:state.budgets||[]});
    // Only the 200 days of past payments: not answered, answered with something else, or half of them.
    if(e==='transactions'&&/^(no|bad|half)history$/.test(mode)&&(RealDate.parse(u.searchParams.get('end_date'))-RealDate.parse(u.searchParams.get('start_date')))/864e5===Observer.AMOUNT_HISTORY_DAYS)
      return mode==='nohistory'?send(503,{}):send(200,mode==='badhistory'?{}:{transactions:state.transactions.slice(0,2)});
    if(e==='transactions'){ if(mode==='empty')return send(200,{transactions:[],has_more:false});
      const p=u.searchParams,off=+p.get('offset')||0,lim=+p.get('limit')||100; let rows=state.transactions;
      if(p.get('is_pending')==='true')rows=rows.filter(t=>t.is_pending);
      else rows=rows.filter(t=>t.date>=p.get('start_date')&&t.date<=p.get('end_date'));
      if(mode==='partial'&&p.get('is_pending')!=='true')return send(200,{transactions:rows.slice(0,Math.floor(rows.length/2))});
      return send(200,{transactions:rows.slice(off,off+lim),has_more:off+lim<rows.length});}
    send(404,{});
  });
  const listening=new Promise(res=>server.listen(0,'127.0.0.1',()=>{process.env.ATLAS_LUNCHMONEY_API_BASE='http://127.0.0.1:'+server.address().port+'/v2';res();}));
  const Memory=R('scripts/server-observation-memory'),Store=R('scripts/retained-picture-store'),Observer=R('scripts/provider-observe'),Live=R('scripts/live-plan'),F=R('public/forecast');
  const Auto=R('scripts/period-history-auto-capture'),Capture=R('scripts/period-history-refresh-capture'),HRead=R('scripts/period-history-read'),Pg=R('scripts/private-period-history-postgres');
  const file=Path.join(root,'scripts/server-live-refresh.js'),src=rd.call(fs,file,'utf8'),req=Module.createRequire(file);
  const wrapped=vm.runInThisContext('(function(require,module,exports,__filename,__dirname,console){'+src+'\n})',{filename:file});
  const logs=[]; const quiet={log:l=>logs.push(String(l)),warn(){},error(){}};
  const load=subs=>{const m={exports:{}};wrapped(Object.assign(k=>Object.hasOwn(subs,k)?subs[k]:req(k),req),m,m.exports,file,Path.dirname(file),quiet);return m.exports;};
  class LocalWorker extends EventEmitter{ constructor(_f,o){super();const self=this;this.dead=false;
      const pp=new EventEmitter();pp.postMessage=m=>{const c=structuredClone(m);setImmediate(()=>{if(!self.dead)self.emit('message',c);});};this.pp=pp;
      setImmediate(()=>{self.emit('online');const wd=structuredClone(o.workerData);
        const roFs=new Proxy(fs,{get:(t,k)=>k==='promises'?{...t.promises}:t[k],set:()=>true});
        load({'node:worker_threads':{isMainThread:false,parentPort:pp,workerData:wd},'node:fs':roFs});});}
    postMessage(m){this.pp.emit('message',m);} async terminate(){if(!this.dead){this.dead=true;this.emit('exit',0);}} }
  const env=()=>({...(displayProbe?{ATLAS_LAST_DISPLAY_CACHE:'on'}:{}),ATLAS_LIVE_OVERLAY:'live',ATLAS_PERIOD_HISTORY_CAPTURE:'on',ATLAS_PERIOD_HISTORY_DATABASE_URL:'invented-local-double',ATLAS_LUNCHMONEY_API_BASE:process.env.ATLAS_LUNCHMONEY_API_BASE,ATLAS_PROVIDER_ACCOUNT_MAP_JSON:process.env.ATLAS_PROVIDER_ACCOUNT_MAP_JSON});
  // One household archive across restarts. Two sessions over one `shared` are two servers; `shared.down`: its picture cannot be read.
  function session(shared={rows:[],picture:null}){
    const rows=shared.rows,notes=[];let mem,ctrl,hread,capt=[],pend=[],savePending=[],saving=true;
    const client={async query(sql,v=[]){ if(['BEGIN','ROLLBACK','COMMIT'].includes(sql))return{command:sql,rows:[]};
      if(sql.includes('advisory_xact_lock'))return{command:'SELECT',rows:[{locked:true}]};
      if(sql.startsWith('SELECT sequence'))return{command:'SELECT',rows:structuredClone(rows)};
      if(sql.startsWith('INSERT INTO ')&&sql.includes('.revisions')){rows.push({sequence:v[0],revision_id:v[1],record:v[2]});return{command:'INSERT',rowCount:1,rows:[]};} throw Error('sql '+sql);}};
    // `shared.archive`: opens an archive of the test's own, through whatever connection it wants to show.
    const open=shared.archive||(async()=>{const s=Pg.createPeriodHistoryPostgresStore({client});return {read:(...a)=>s.read(...a),append:(...a)=>s.append(...a),retire:async()=>{}};});
    const pic=async()=>{if(shared.down)throw Error('unavailable');return{readPicture:async()=>shared.picture&&shared.picture.record,
      writePicture:async ({checkedAt,record,before})=>{if(shared.picture&&(before===undefined?shared.picture.checkedAt>=checkedAt:shared.picture.checkedAt!==checkedAt||shared.picture.record!==before))return 'kept-newer';shared.picture={checkedAt,record};return 'written';},retire:async()=>{}};};
    const readShared=e=>Store.readShared(e,pic);
    function boot(){ mem=Memory.create(); const gate=R('scripts/period-history-session-gate').create?.()||undefined;
      ctrl=load({'node:worker_threads':{isMainThread:true,Worker:LocalWorker},
        './server-observation-memory':{...Memory,create:()=>mem},
        // The real picture store over the shared row; only its validation worker is left out.
        './retained-picture-store':{...Store,create:()=>{const s=Store.create({observations:mem,open:pic,log(){},gate:{tryAcquire:()=>()=>{},currentRelease:()=>null},
          validate:async(_o,picture)=>JSON.stringify({schema:Store.SCHEMA,source:'live',picture})});
          return{ready(){return null;},attestRestore(_k,who,cur){if(cur())mem.confirmRestored(who);},offer(){if(saving)savePending.push(s.offer(env()));},diagnosticState(){return'confirmed';}};}},
        './period-history-refresh-capture':{create:()=>({offer:r=>{capt.push(structuredClone(r));}})}});
      if(shared.picture)mem.restoreClear(JSON.parse(shared.picture.record).picture); }
    boot();
    async function drainCapture(){ const out=[];for(const c of capt.splice(0)){ // production throttle is per day; run the last offer of each reading
        const said=await Capture.runWorker({canonical:c.canonical,payload:c.evidence.payload,priorPostedBillReceipts:c.evidence.postedBillReceipts,transferPeriods:c.transferPeriods,closeWaits:c.closeWaits,env:env(),now:()=>new Date(now+60000),open,readShared});out.push(said);
        // As the server does (server-live-refresh.js onFinalCloses).
        if(c.closeWaits?.known?.scope&&Array.isArray(said.finalCloseEnds))mem.finishCloseChecks(c.closeWaits.known.scope,said.finalCloseEnds);}
      await Promise.all(savePending.splice(0));return out;}
    async function history(data){const h=HRead.create({env:env(),openStore:open,clock:()=>now,log(){}});h.withHistory(data);for(let i=0;i<50;i++){await new Promise(r=>setImmediate(r));}
      return h.withHistory(data);}
    // The household presses Refresh, the background job runs, the page polls.
    async function refresh(canonical,t,st,m='ok',capture=true,build='a'.repeat(40)){ now=RealDate.parse(t);state=st;mode=m;const e=env();let bg=false,check=null;
      process.env.ATLAS_LIVE_OVERLAY='live';process.env.ATLAS_PERIOD_HISTORY_CAPTURE='on';process.env.ATLAS_LIVE_OVERLAY_NOW=t;
      logs.length=0;const probeStart=performance.now();let firstProofMs=null;const probes=[],bind=at=>ctrl.lastDisplayBinding?.(canonical,e,{build,...(at?{at}:{})});
      if(displayProbe)probes.push(bind());
      const first=ctrl.servePage(canonical,e,{forceRefresh:true,browserActor:'one',onBackgroundRefresh(){bg=true;}});
      let data;for(;;){await new Promise(r=>setImmediate(r));if(displayProbe){const b=bind();if(b&&!probes.some(p=>p&&p.fingerprint===b.fingerprint&&p.start===b.start)){probes.push(b);firstProofMs??=performance.now()-probeStart;}}let running=false;check=null;let adm=null;data=ctrl.servePage(canonical,e,{refreshStatusOnly:true,browserActor:'one',onCheck:c=>{check=c;},onBackgroundRefresh(){running=true;},onPageAdmission(a){adm=a;}});data=await data;if(!running){data.__adm=adm;break;}}
      const adm=data.__adm;delete data.__adm;const doCap=capture&&saving;const cap=doCap?await drainCapture():(capt.length=0,await Promise.all(savePending.splice(0)),[]);if(doCap){now+=700000;data=await history(data);now-=700000;}
      return {data,check,cap,adm,logs:logs.slice(),...(displayProbe?{displayBinding:bind(data.liveOverlay?.fetchedAt),displayProbes:probes,firstProofMs}:{}),...(coldProbe?{first:await first}:{})};}
    // The timed save: its own reading in its own window, over what the server holds. Real rule, real reading, same archive.
    async function timed(canonical,t,st,period,m='ok'){ now=RealDate.parse(t);state=st;mode=m;process.env.ATLAS_LIVE_OVERLAY='live';process.env.ATLAS_LIVE_OVERLAY_NOW=t;
      const known=mem.closeKnown(ctrl.displayKey(canonical,env()),period.end);
      const said=await Auto.runOnce({canonical,env:{...env(),ATLAS_LIVE_OVERLAY_NOW:t},period,windowStart:t,known,readShared,now:()=>new Date(now+60000),
        openStore:shared.archive||(async()=>({...await open(),onLoss:()=>()=>{},claimWindow:async()=>true}))});
      // As the timer's owner does (period-history-auto-capture.js create): the open rows its reading saw go back to the server.
      if(said.openRows)mem.noteTimedOpen(said.openRows.scope,said.openRows.list); notes.push(said.note||null); return said.closing;}
    return {refresh,timed,notes,set saving(on){saving=on;},restart:boot,rows,get mem(){return mem;},open, ...(displayProbe?{binding:(canonical,at)=>ctrl.lastDisplayBinding?.(canonical,env(),{at})}:{})};
  }
  function advise(data,opts={}){return F.recommend(data.plan,F.budgetAsOf(data),F.budgetRecommendInputs(data,{periods:{monthly:[]},...opts}));}
  return {root,F,Live,Observer,Memory,session,advise,setNow(t){now=RealDate.parse(t);},ready:listening,close:()=>server.close(),setMap(m){process.env.ATLAS_PROVIDER_ACCOUNT_MAP_JSON=JSON.stringify(m);},setIdentity(value){identity=value;}};
};
