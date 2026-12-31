'use strict';
// Synthetic client-entry proof; no household data or remote services.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const pathname = process.argv[2] || require('node:path').join(__dirname, '../public/money-bot.js');
const source = fs.readFileSync(pathname, 'utf8');
const fragment = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));
const code = fragment('const KEY =', 'const moving =') +
  fragment('const AGAIN_MS =', '/* the server:') +
  fragment('function take(', "document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(clock); else ask(true); });");
const id = x => 'msg-' + x.repeat(32);
const yes = { id:id('a'), who:'dale', text:'Yes', picks:[], decides:true, state:'answered', nonce:'synthetic', ago:100 };
const answer = { id:id('b'), who:'money', to:yes.id, text:'Done.', ago:50 };
const list = { mark:'synthetic.2.0', messages:[yes,answer] };
const storage = (data = {seen:answer.id}) => ({ value:data == null ? null : JSON.stringify(data), denied:false });
function world(store, initialMark='') {
  let nextTimer=0, updating=false, busy=false, completion=null;
  const timers=new Map();
  const c=vm.createContext({Date, console, clicks:0, PEOPLE:{dale:'Dale'}, ui:{comp:true}, chat:[], seenMark:initialMark, picks:[],
    localStorage:{getItem(){return store.value;},setItem(k,value){if(store.denied)throw Error('blocked');store.value=value;}},
    root:{getAttribute:()=>updating?'updating':null}, document:{hidden:false,querySelector:()=>button},
    el:{live:{textContent:''},log:{replaceChildren(){}}}, Bot:{happy(){},mood(){}}, mark(){}, drawComp(){},
    setTimeout(fn,ms){const id=++nextTimer;timers.set(id,{fn,ms});return id;},clearTimeout(id){timers.delete(id);},
    open(){return false}, sameWindow(){return true}
  });
  const button={disabled:false,moneyRefreshBusy:()=>busy,click(){c.clicks++;completion=button.moneyRefreshFinished;}};
  vm.runInContext(code,c);
  return {c, take(page){c.page=page;vm.runInContext('take(page)',c);},
    run(){const pending=[...timers];timers.clear();for(const [,t] of pending)t.fn();},
    finish(){completion?.();}, setUpdating(v){updating=v;}, setBusy(v){busy=v;}};
}
const recorded = store => JSON.parse(store.value)?.refreshedYes || [];
const ready = store => {const w=world(store);w.take(list);w.run();return w;};
let store=storage(), w=world(store,'synthetic.1.0');
w.take(list);w.run();assert.equal(w.c.clicks,1);assert.deepEqual(recorded(store),[]);
w.take(list);w.run();assert.equal(w.c.clicks,1);
console.log('PASS normal Yes, duplicate list, no receipt before completion');
let reloaded=ready(store);assert.equal(reloaded.c.clicks,1);assert.deepEqual(recorded(store),[]);
reloaded.finish();assert.deepEqual(recorded(store),[yes.id]);
assert.equal(ready(store).c.clicks,0);
console.log('PASS reload before completion refreshes, after completion never duplicates');
for (const ago of [600000,undefined,-1]) {
  w=world(storage());w.take({...list,messages:[yes,{...answer,ago}]});w.run();assert.equal(w.c.clicks,0);
}
w=world(storage());w.take({...list,messages:[{...yes,text:'No'},answer]});w.run();assert.equal(w.c.clicks,0);
console.log('PASS stale, unknown age, No');
const missing=storage(null);assert.equal(ready(missing).c.clicks,0);
const blocked=storage();blocked.denied=true;
assert.equal(ready(blocked).c.clicks,0);
w=world(blocked,'synthetic.1.0');w.take(list);w.run();assert.equal(w.c.clicks,1);w.finish();
console.log('PASS absent/blocked storage: initial recovery disabled, live unchanged');
w=world(storage());w.setUpdating(true);w.take(list);w.run();assert.equal(w.c.clicks,0);
w.setUpdating(false);w.run();assert.equal(w.c.clicks,1);
console.log('PASS active ordinary refresh delays recovery, no overlap');
// A quiet follower reports failure rather than 'updating', but is still
// polling its earlier job. Clicking the manual button during it only wakes
// that job and drops the new chat completion. Both live and recovered Yes wait.
store=storage();w=world(store,'synthetic.1.0');w.setBusy(true);
w.take(list);w.run();assert.equal(w.c.clicks,0,'live Yes must wait for quiet follower');
w.run();assert.equal(w.c.clicks,0,'still busy: no overlapping force');
w.setBusy(false);w.run();assert.equal(w.c.clicks,1,'live Yes starts its own force after quiet follower ends');
assert.deepEqual(recorded(store),[],'not recorded on click');
w.setBusy(true);
const extra={...list,mark:'synthetic.3.0',messages:[yes,answer,{...answer,id:id('c'),text:'Also done.'}]};
w.take(extra);w.run();assert.equal(w.c.clicks,1,'second answer part cannot start another force');
w.finish();w.setBusy(false);assert.deepEqual(recorded(store),[yes.id]);
w.take(extra);w.run();assert.equal(w.c.clicks,1,'completed live Yes cannot repeat');
console.log('PASS live Yes waits for quiet follower, starts once and records completion only');

store=storage();w=world(store);w.take({...list,messages:[yes,answer,{...yes,id:id('c')},{...answer,id:id('d'),to:id('c')}]});w.run();assert.equal(w.c.clicks,1);
w.finish();assert.deepEqual(recorded(store),[id('c')]);
console.log('PASS initial list containing two recent decisions schedules only newest once');

// JOB79: a claimed Yes may receive progress and a definite outcome with the same text/id.
// Progress (or a superseded late line) must not consume main's successful-refresh receipt.
const progress={...answer,text:'Working on it.',over:true};
const pending={...list,claimOpen:true,messages:[{...yes,claimPending:true},progress]};
const completed={...list,mark:'synthetic.3.0',messages:[yes,{...progress,claimOutcome:true,ago:30}]};
store=storage();w=world(store,'synthetic.1.0');w.take(pending);w.run();assert.equal(w.c.clicks,0);assert.deepEqual(recorded(store),[]);
w.take(completed);w.run();assert.equal(w.c.clicks,1,'same visible line upgraded with definite outcome refreshes once');w.finish();assert.deepEqual(recorded(store),[yes.id]);
w.take(completed);w.run();assert.equal(w.c.clicks,1);
store=storage();w=world(store);w.take(pending);w.run();assert.equal(w.c.clicks,0,'reload with progress cannot consume receipt');
w=world(store);w.take(completed);w.run();assert.equal(w.c.clicks,1,'reload with definite outcome recovers existing refresh');
w=world(storage(),'synthetic.1.0');w.take({...list,messages:[yes,{...answer,over:true}]});w.run();assert.equal(w.c.clicks,0,'late plain text is not an edit result');
console.log('PASS claimed progress/late text cannot consume receipt; definite outcome (even repeated text) refreshes once and after reload');

// Exact app follower: a status that is accepted but still running, a
// withheld/failed status, and a qualified installed result are distinct.
(async () => {
  if (process.argv[2]) return; // baseline client red exits before this point
  const app = fs.readFileSync(require('node:path').join(__dirname, '../public/app.js'), 'utf8');
  const body = app.slice(app.indexOf('function followRefresh('), app.indexOf('refresh.moneyRefreshBusy ='));
  async function followOnce(state, qualification, install) {
    let completed=0, scheduled=[], failed=0;
    const previous={liveOverlay:{applied:true,currentPeriodActuals:{transactionCoverage:'complete'}}};
    const c=vm.createContext({Date, AbortController, console:{debug(){}}, DATA:previous, follow:null, previous, periodsOwed:false,
      PERIODS:null, $:()=>null, notice:{remove(){}}, sayRefresh(){}, formatSiteAsOfChip(){}, rerender(){},
      showRefreshNotice(){failed++;}, awaitPeriods(){}, mayReplace:()=>true, weaker:()=>false,
      cancelFollow(){if(c.follow)c.follow.controller.abort();c.follow=null;},
      setTimeout(fn,ms){if(ms<=4000)scheduled.push(fn);return 1;},clearTimeout(){},
      fetch:async()=>({ok:true,status:200,headers:{get:key=>({
        'X-Atlas-Refresh-State':state,'X-Atlas-Observation-Qualified':qualification,
        'X-Atlas-Refresh-Admission':'eligible-for-display'
      })[key]||null},json:async()=>({liveOverlay:{applied:true,currentPeriodActuals:{transactionCoverage:'complete'}}})}),
      SettlementSave:{publishBackground:async fn=>{if(install)fn();}}, completed(){completed++;}
    });
    vm.runInContext(body+'\nfollowRefresh(previous, undefined, completed);',c);
    await scheduled.shift()();
    return {completed,failed,scheduled:scheduled.length};
  }
  const running=await followOnce('running','true',true);assert.equal(running.completed,0);assert.equal(running.scheduled,1);
  const withheld=await followOnce(null,'false',false);assert.equal(withheld.completed,0);assert.equal(withheld.failed,1);
  const displayOnly=await followOnce('display-only','false',true);assert.equal(displayOnly.completed,0);
  const rejected=await followOnce(null,'true',false);assert.equal(rejected.completed,0);
  const installed=await followOnce(null,'true',true);assert.equal(installed.completed,1);
  console.log('PASS actual app follower records only installed qualified completion, not running, withheld, display-only or non-installed');
})().catch(e=>{console.error(e);process.exitCode=1;});
