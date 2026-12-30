'use strict'; // node equal.js ROOT FROM TO [days] : one line per reading: hash of the served data, the whole advice, the save. Compare two roots with cmp.
const path=require('path'),crypto=require('crypto');const [,,root,from,to,days='30']=process.argv,R=path.resolve(root);
process.env.REFRESH_HOUSEHOLD_START='2026-09-18';
const H=require(R+'/test/lib/refresh-household/house'),G=require(R+'/test/lib/refresh-household/gen'),{identity}=require(R+'/test/lib/refresh-household/scenario');
const driver=require(R+'/test/lib/refresh-household/driver')(R,{identity});driver.setMap(H.accountMap);
const h=x=>crypto.createHash('sha256').update(x===undefined?'':typeof x==='string'?x:JSON.stringify(x)).digest('hex').slice(0,16);
(async()=>{await driver.ready;for(let seed=+from;seed<=+to;seed++){
 const g=G.generate(seed,{mode:'mess',days:91,buys:seed%3===0?5:undefined}),rows=g.events.flatMap(e=>e.rows),s=driver.session(),out=[];
 // four readings a period: ordinary days, the payday, the day after, one with a new server, one failed read
 const d0=G.S0+(seed%5)*14;let n=0;for(const [d,hr,mode,re] of [[3,12],[3,12.2],[9,9],[13,21],[14,8],[15,12,'ok',1],[16,12,'late503'],[17,12],[+days-2,12,'ok',1]]){const t=G.at(d0+d,Math.floor(hr),Math.round(hr%1*60));if(re)s.restart();
  let line;try{const r=await s.refresh(H.canonical(),H.iso(t),H.snapshot(rows,t-600000),mode||'ok');const a=driver.advise(r.data);line=['data',h(r.data),'advice',h(a),'adm',r.adm,'save',r.cap.map(c=>c.closing).join('+')||'-','bytes',JSON.stringify(r.data).length+JSON.stringify(a).length].join(' ');}catch(e){line='ERR '+(e.code||e.message);}
  console.log(`seed ${seed} read ${n++} ${line}`);}
 console.log(`seed ${seed} records ${h(s.rows.map(r=>JSON.parse(typeof r.record==='string'?r.record:JSON.stringify(r.record)).content).map(c=>{const {provenance,engine,...x}=c;return x;}))} ${s.rows.length}`);
}driver.close();process.exit(0);})().catch(e=>{console.error(e);process.exit(1);});
