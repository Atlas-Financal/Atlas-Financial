'use strict'; // startSite({root,world,day,limit:'atlas',env,bank}) -> real server.js of `root` in the half-CPU/512MB box
const {spawn}=require('child_process'),fs=require('fs'),net=require('net'),http=require('http'),crypto=require('crypto');
const L=__dirname,BOX=process.env.LAB_BOX||'atlas';
exports.box=(name=BOX,cpu=50000,mb=512)=>{for(const k of ['cpu','memory','cpuacct'])fs.mkdirSync(`/sys/fs/cgroup/${k}/${name}`,{recursive:true});fs.writeFileSync(`/sys/fs/cgroup/cpu/${name}/cpu.cfs_quota_us`,String(cpu));fs.writeFileSync(`/sys/fs/cgroup/memory/${name}/memory.limit_in_bytes`,String(mb*1048576));};
const free=()=>new Promise(d=>{const s=net.createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>d(p));});});
exports.startSite=async({root,world,day='2026-12-12T19:00:00.000Z',box=BOX,env={},bank,cpu=50000,mb=512,ready=true})=>{
 exports.box(box,cpu,mb);try{fs.writeFileSync(`/sys/fs/cgroup/memory/${box}/memory.max_usage_in_bytes`,'0');}catch{}const port=await free(),shift=Date.parse(day)-Date.now();bank.set(Date.parse(day));
 const e={PATH:process.env.PATH,HOME:'/tmp',LAB_ROOT:root,LAB_WORLD:world,LAB_SHIFT:String(shift),NODE_OPTIONS:'--require '+L+'/preload.js',MALLOC_ARENA_MAX:'2',PORT:String(port),NODE_ENV:'production',SITE_PASSWORD:'invented-password',SESSION_SECRET:'invented-session-secret-invented',ATLAS_LIVE_OVERLAY:'live',ATLAS_LUNCHMONEY_API_BASE:bank.base,LUNCHMONEY_ACCESS_TOKEN:'invented',ATLAS_PROVIDER_ACCOUNT_MAP_JSON:fs.readFileSync(world+'/map.json','utf8'),ATLAS_ASSISTANT_TOKEN:'invented-assistant-token-0123456789abcdef',...env};
 const t0=performance.now(),logs=[];
 const c=spawn(L+'/lim.sh',[box,process.execPath,'--max-semi-space-size=8',root+'/server.js'],{env:e,cwd:root});
 for(const s of [c.stdout,c.stderr])s.on('data',b=>{for(const l of String(b).split('\n'))if(l)logs.push([Math.round(performance.now()-t0),l]);});
 process.on('exit',()=>c.kill('SIGKILL')); // a run that breaks must not leave its server in the box
 let exit=null;c.on('exit',(code,sig)=>{exit=[code,sig];});
 const base=Number(fs.readFileSync(`/sys/fs/cgroup/cpuacct/${box}/cpuacct.usage`,'utf8'))/1e6;const cpuMs=()=>-base+Number(fs.readFileSync(`/sys/fs/cgroup/cpuacct/${box}/cpuacct.usage`,'utf8'))/1e6,peak=()=>Math.round(Number(fs.readFileSync(`/sys/fs/cgroup/memory/${box}/memory.max_usage_in_bytes`,'utf8'))/1048576);
 let cookie='';const agent=new http.Agent({keepAlive:true});
 const get=(p,{method='GET',headers={},body,retried}={})=>new Promise((d,x)=>{const s=performance.now();const q=http.request({host:'127.0.0.1',port,path:p,method,agent,headers:{'x-forwarded-proto':'https','accept-encoding':'br',...(cookie?{cookie}:{}),...headers}},r=>{const b=[];const ttfb=performance.now()-s;r.on('data',y=>b.push(y));r.on('end',()=>d({status:r.statusCode,headers:r.headers,body:Buffer.concat(b),ttfb,ms:performance.now()-s}));});q.on('error',e=>{if(exit)return x(Error('SERVER GONE '+exit));if(!retried&&method==='GET'&&e.code==='ECONNRESET')return get(p,{method,headers,body,retried:true}).then(d,x);x(e);});q.end(body);});
 const site={port,child:c,logs,get,cpuMs,peak,oom:()=>fs.readFileSync(`/sys/fs/cgroup/memory/${box}/memory.oom_control`,'utf8').match(/oom_kill (\d+)/)?.[1],exited:()=>exit,since:()=>performance.now()-t0,
  json(r){const z=require('zlib');return JSON.parse(r.headers['content-encoding']==='br'?z.brotliDecompressSync(r.body):r.body);},
  async login(){const r=await get('/login',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'password=invented-password'});cookie=String(r.headers['set-cookie']).split(';')[0];site.cookie=cookie;return r;},
  // press Refresh, poll as the page does; -> {ms,cpu,data}
  async refresh({poll=250}={}){const s=performance.now(),c0=cpuMs();const f=await get('/data.json?refresh=force');let r;do{await new Promise(d=>setTimeout(d,poll));r=await get('/data.json?refresh=status');if(performance.now()-s>400000)throw Error('refresh too long');}while(r.headers['x-atlas-refresh-state']==='running');return {first:f.ms,ms:performance.now()-s,cpu:cpuMs()-c0,r,admission:r.headers['x-atlas-refresh-admission'],qualified:r.headers['x-atlas-observation-qualified']};},
  async stop(){if(!exit){c.kill('SIGKILL');await new Promise(d=>c.once('exit',d));}agent.destroy();}};
 for(;;){try{const r=await get('/healthz');if(r.status===200)break;}catch{}if(exit)throw Error('server gone '+exit+' '+logs.slice(-5).map(x=>x[1]).join(' | '));await new Promise(d=>setTimeout(d,20));}
 site.up=performance.now()-t0;site.upCpu=cpuMs();return site;};
