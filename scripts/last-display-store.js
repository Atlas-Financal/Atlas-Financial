'use strict';
// #2242: a bounded scalar display cache, not a forecast, history or provider picture.
const crypto=require('node:crypto');
const Gate=require('./period-history-session-gate');
const SCHEMA='atlas-last-display/v1', SWITCH='ATLAS_LAST_DISPLAY_CACHE', MAX_BYTES=4096;
const ISO=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/, DAY=/^\d{4}-\d{2}-\d{2}$/, HASH=/^[0-9a-f]{64}$/;
const KEYS=['total','bills','budget','mortgage','credit','savingsItem','surplus'];
const money=n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<1e9;
const day=n=>typeof n==='string'&&DAY.test(n)&&new Date(n+'T00:00:00Z').toISOString().slice(0,10)===n;
const time=n=>typeof n==='string'&&ISO.test(n)&&Number.isFinite(Date.parse(n));
const localDay=instant=>require('../public/forecast').financialDate(instant);
const exact=(v,keys)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const enabled=env=>env?.[SWITCH]==='on'&&env.ATLAS_DEMO!=='1'&&typeof env.ATLAS_PERIOD_HISTORY_DATABASE_URL==='string'&&!!env.ATLAS_PERIOD_HISTORY_DATABASE_URL;
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function displayFromAnswer(data,advice){
  const v=advice?.payPeriodViews?.find(row=>row.role==='active'),s=v?.stackSummary,f=s?.surplus;
  if (!v||v.capturedClose||v.projected||v.operatingPlanUnavailable||!f||(f.basis!=null&&f.basis!=='period-formula')||f.projected===true||!['calculated','estimated'].includes(f.trust)
    ||f.planningEstimate||f.deductions||f.incomeBasis==='verified-only'||s.bills?.minimumGapDisplay||s.income?.earlyDeposit?.status==='to-confirm'
    ||data?.liveOverlay?.retainedRefresh||data?.liveOverlay?.scopedCardRefresh||data?.liveOverlay?.applied!==true
    ||data.liveOverlay.currentPeriodActuals?.transactionCoverage!=='complete'||data.liveOverlay.currentPeriodActuals?.pendingCoverage!=='complete'
    ||data.liveOverlay.operatingPlan!=='live'||data.liveOverlay.paydayViewAsOf||!day(v.start)||!day(v.end)||!time(data.liveOverlay.fetchedAt))return null;
  const t=f.terms,i=s.income;
  const values=[i?.dale?.amount,i?.amanda?.amount,i?.other?.amount,i?.total?.amount,s.bills?.other,t?.household,s.bills?.mortgage,s.surplusCredit?.amount??t?.credit,t?.savingsItemSpending??0,f.amount];
  if(!values.every(money)||t.income!==values[3]||t.bills!==values[4]||t.mortgage!==values[6]||(s.surplusCredit?.amount!=null&&t.credit!==values[7]))return null;
  // Decline unusual displays whose published terms cannot be presented
  // faithfully as this small equation. Do not substitute a computed amount.
  if(Math.abs(values[0]+values[1]+values[2]-values[3])>.009
    ||Math.abs(values[3]-values.slice(4,9).reduce((a,b)=>a+b,0)-values[9])>.009)return null;
  const out={start:v.start,end:v.end,at:data.liveOverlay.fetchedAt,trust:f.trust,values:values.slice(3)};
  return validDisplay(out)?out:null;
}
function validDisplay(v){try{return exact(v,['start','end','at','trust','values'])&&day(v.start)&&day(v.end)&&v.start<=v.end
  &&time(v.at)&&v.start<=localDay(v.at)&&localDay(v.at)<=v.end&&['calculated','estimated'].includes(v.trust)&&Array.isArray(v.values)&&v.values.length===KEYS.length&&v.values.every(money)
  &&Math.abs(v.values[0]-v.values.slice(1,6).reduce((a,b)=>a+b,0)-v.values[6])<=.009;}catch(_){return false;}}
function validBinding(v){try{return exact(v,['household','fingerprint','start','end'])&&typeof v.household==='string'&&HASH.test(v.household)&&typeof v.fingerprint==='string'&&HASH.test(v.fingerprint)&&day(v.start)&&day(v.end)&&v.start<=v.end;}catch(_){return false;}}
function encode(binding,display){try{
  if(!validBinding(binding)||!validDisplay(display)||display.start!==binding.start||display.end!==binding.end)return null;
  const payload={schema:SCHEMA,binding,display},text=JSON.stringify({...payload,hash:digest(payload)});
  return Buffer.byteLength(text)<=MAX_BYTES?text:null;
}catch(_){return null;}}
function decode(text){try{
  if(typeof text!=='string'||Buffer.byteLength(text)>MAX_BYTES)return null;
  const o=JSON.parse(text);
  if(!exact(o,['schema','binding','display','hash'])||!HASH.test(o.hash)||o.schema!==SCHEMA||!validBinding(o.binding)||!validDisplay(o.display)||o.binding.start!==o.display.start||o.binding.end!==o.display.end)return null;
  const {hash,...payload}=o;return digest(payload)===hash?o:null;
}catch(_){return null;}}
function matches(record,binding){return record&&validBinding(binding)&&record.binding.household===binding.household&&record.binding.fingerprint===binding.fingerprint&&record.binding.start===binding.start&&record.binding.end===binding.end;}
function create({env,gate=Gate.shared,now=Date.now,open=()=>require('./private-period-history-postgres').openLastDisplayPostgres({env})}={}){
  let current=null,latestAt=null,retired=false,loadStarted=false,pending=null,writing=false,waiting=false;
  const on=enabled(env);
  const notFuture=at=>Date.parse(at)<=now();
  async function loadOnce(){
    if(!on||loadStarted)return;
    loadStarted=true;
    // Boot is requested once. A saver that owns or starts during that
    // request must yield the optional read, not cancel it for this process.
    while(!retired){
      const held=gate.currentRelease?.();
      if(held){await held;continue;}
      if(gate.saving?.()){await gate.afterWork();continue;}
      const release=gate.tryAcquire();
      if(!release)continue;
      let store,retry=false;
      try{
        store=await open();
        if(gate.saving?.())retry=true;
        else {
          const found=decode(await store.readDisplay());
          if(gate.saving?.())retry=true;
          else if(found&&notFuture(found.display.at)){
            if(!latestAt||!notFuture(latestAt)||Date.parse(found.display.at)>Date.parse(latestAt))latestAt=found.display.at;
            if(!retired)current=found;
          }
        }
      }catch(_){}finally{try{await store?.retire()}catch(_){}release();}
      if(!retry)return;
    }
  }
  function schedule(){
    if(waiting||writing||!pending)return;
    waiting=true;setImmediate(async()=>{
      if(writing||!pending){waiting=false;return;}
      const busy=gate.currentRelease?.()||gate.afterRefresh?.()||(gate.saving?.()?gate.afterWork?.():null);
      if(busy){await busy;waiting=false;schedule();return;}
      let cancelled=false,store=null;
      const stop=()=>{cancelled=true;void Promise.resolve(store?.retire()).catch(()=>{});};
      const spare=gate.spare(stop);if(!spare){await gate.afterWork();waiting=false;schedule();return;}
      const release=gate.tryAcquire();if(!release){spare();waiting=false;schedule();return;}
      const record=pending;pending=null;writing=true;waiting=false;
      try{store=await open();if(!cancelled&&!gate.saving?.()&&!gate.afterRefresh?.()&&notFuture(record.display.at))await store.writeDisplay({checkedAt:record.display.at,record:encode(record.binding,record.display)});}
      catch(_){}finally{try{await store?.retire()}catch(_){}writing=false;release();spare();if(pending)schedule();}
    });
  }
  function offer(binding,display){
    if(!on)return false;const text=encode(binding,display),record=text&&decode(text);
    if(!record||!notFuture(record.display.at)||latestAt&&notFuture(latestAt)&&Date.parse(record.display.at)<=Date.parse(latestAt))return false;
    // Only persist an offer whose exact published packet was admitted; the
    // cache is never consulted to admit another financial reading.
    latestAt=record.display.at;pending=record;schedule();return true;
  }
  function read(binding){return on&&matches(current,binding)&&Date.parse(current.display.at)<=now()?structuredClone(current.display):null;}
  function retireDisplay(){retired=true;current=null;}
  return Object.freeze({loadOnce,offer,read,retireDisplay});
}
module.exports={SCHEMA,SWITCH,MAX_BYTES,KEYS,enabled,digest,displayFromAnswer,validDisplay,encode,decode,create};
