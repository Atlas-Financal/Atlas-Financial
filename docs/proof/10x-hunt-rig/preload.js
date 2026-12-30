'use strict'; // LAB ONLY. Loaded into the server and every worker. Household files are replaced by the invented ones; only loopback; a ticking clock set to the lab's day.
const fs=require('fs'),P=require('path'),net=require('net'),Module=require('module');
const RS=process.env.LAB_ROOT+P.sep,W=process.env.LAB_WORLD;
const swap={'data.json':W+'/data.json','docs/connectivity/transaction-identity.json':W+'/identity.json','public/periods.json':W+'/periods.json'};
const banned=/^(snapshots(\/|$)|raw(\/|$)|derived(\/|$)|docs\/positions\.csv|\.env|public\/balance-history\.json|docs\/connectivity\/provider-account-map\.local\.json)/;
const rel=f=>{if(typeof f!=='string')return null;const r=P.resolve(f);return r.startsWith(RS)?r.slice(RS.length).split(P.sep).join('/'):null;};
const to=f=>{const r=rel(f);if(r==null)return f;if(swap[r])return swap[r];if(banned.test(r))throw Object.assign(Error('lab refuses '+r),{code:'ENOENT'});return f;};
for(const k of ['readFileSync','statSync','createReadStream','openSync','readFile','stat','open'])if(fs[k]){const o=fs[k];fs[k]=function(f,...a){return o.call(this,to(f),...a);};}
for(const k of ['readFile','stat','open']){const o=fs.promises[k];fs.promises[k]=function(f,...a){try{return o.call(this,to(f),...a);}catch(e){return Promise.reject(e);}};}
const ex=fs.existsSync;fs.existsSync=f=>{const r=rel(f);return r!=null&&banned.test(r)?false:ex(f);};
const con=net.Socket.prototype.connect;net.Socket.prototype.connect=function(...a){const o=Array.isArray(a[0])?a[0][0]:a[0];if(o&&o.host&&!['127.0.0.1','localhost'].includes(o.host))throw Error('lab: network refused '+o.host);return con.apply(this,a);};
if(process.env.LAB_SHIFT){const RD=Date,d=Number(process.env.LAB_SHIFT);globalThis.Date=class extends RD{constructor(...a){super(...(a.length?a:[RD.now()+d]));}static now(){return RD.now()+d;}};}
const load=Module._load;Module._load=function(r,p,m){const x=load.apply(this,arguments);if(/local-credentials(\.js)?$/.test(r)&&x&&!x.__lab){x.__lab=1;x.envToken=()=>'invented';x.resolveLunchMoneyAccessToken=async()=>({token:'invented',source:'env'});}return x;};
