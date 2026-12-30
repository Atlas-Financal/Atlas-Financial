// per-thread CPU of the server during one refresh: node threads.js ROOT SIZE POLLms
const {startBank}=require('./bank'),{startSite}=require('./site'),fs=require('fs');const [,,root,size,poll]=process.argv;
(async()=>{const world=(process.env.LAB_WORLDS||'/tmp/10wh')+'/w-'+size,bank=await startBank(world,{latency:150}),site=await startSite({root,world,bank});await site.login();
const pid=site.child.pid,acc={};const snap=()=>{for(const t of fs.readdirSync(`/proc/${pid}/task`)){try{const s=fs.readFileSync(`/proc/${pid}/task/${t}/stat`,'utf8'),n=s.slice(s.indexOf('(')+1,s.lastIndexOf(')')),f=s.slice(s.lastIndexOf(')')+2).split(' ');acc[t]=[n,(+f[11]+ +f[12])*10];}catch{}}};
const iv=setInterval(snap,100);const r=await site.refresh({poll:+poll});snap();clearInterval(iv);console.log(size,'poll',poll,'ms',Math.round(r.ms),'cpu',Math.round(r.cpu),'main',acc[pid][1],JSON.stringify(Object.values(acc).filter(x=>x[1]>300).sort((a,b)=>b[1]-a[1])));
await site.stop();bank.close();process.exit(0);})().catch(e=>{console.error(e);process.exit(1);});
