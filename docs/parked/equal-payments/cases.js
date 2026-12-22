const say=l=>require('fs').writeSync(1,l+'\n');const path=require('path'),root=process.argv[2],only=process.argv[3];const Atlas=require(root+'/test/release-replay/atlas.js'),J=require(root+'/test/release-replay/journal.js'),World=Atlas.World;const {readPage}=require(root+'/test/release-replay/page.js');const Helpers=require(root+'/test/test-server-observation-memory.js');
const refreshPath=require.resolve(root+'/scripts/server-live-refresh');const PIPE=path.join(__dirname,'pipe.cjs').replaceAll('\\','/'),WORLD=path.join(root,'test/release-replay/world.js').replaceAll('\\','/');
const L=J.LINES,base=L.map(l=>({...l}));const reset=()=>{L.splice(0,L.length,...base.map(l=>({...l})));};
const find=(d,to)=>L.find(l=>l.what==='cardpay'&&l.from==='bills'&&l.d===d&&l.to===to);const drop=(d,to)=>L.splice(L.indexOf(find(d,to)),1);
let nid=790000;const pay=(d,amount,to,more={})=>L.push({id:nid+=2,d,what:'cardpay',amount,from:'bills',to,...more});
// Hand figures: `all` = Surplus of the new period with every minimum held (no purchase yet). free = minimum cents a payment really met.
// `extra` = what the old period's Surplus must lose more than in the unchanged journal.
const A={'2026-11-05':754.50,'2026-12-03':839.50,'2026-12-31':-407.49};

const N1='2099-01-01';
(async()=>{const feed=await World.provider();const env=at=>({...Helpers.environment(feed.base),ATLAS_LIVE_OVERLAY_NOW:at,ATLAS_REPLAY_ROOT:root,ATLAS_PROVIDER_ACCOUNT_MAP_JSON:JSON.stringify(World.ACCOUNT_MAP),NODE_OPTIONS:`--require "${PIPE}" --require "${WORLD}"`});
const see=async(at,d,sp)=>{feed.spoil(sp||null);delete require.cache[refreshPath];delete require.cache[require.resolve(root+'/scripts/server-observation-memory')];feed.day(d);Atlas.clock.set(at);try{const data=await require(refreshPath).serve(World.canonical(d),env(at),{forceRefresh:true});const p=readPage(await Atlas.loadStackPage({data}));return p;}catch(e){return {err:e.code||e.message};}};
const short=p=>p.err?'REFUSED '+p.err:(p.lines.surplus/100).toFixed(2)+' ['+['travelvisa','cashback'].map(k=>p.cards[k]?.text).join(' ; ')+'] '+p.key;
const at=(d,h)=>new Date(Date.parse(d+'T00:00:00Z')+(h+8)*3600000).toISOString();let n=0,bad=0;

// c = Cash Back, t = Travel. [amount, card, 'n' noted | 'u' no note, day offset, receipt 1|0]
const X=JSON.parse(require('fs').readFileSync(process.argv[3],'utf8'));
const own=l=>l.what==='cardpay'&&['travel','cashback'].includes(l.to)&&l.d>='2026-10-30'&&l.d<='2026-11-05';
for(const [name,ps,D] of X){const day=D||'2026-11-04';reset();for(const l of L.filter(own))L.splice(L.indexOf(l),1);
 const e0=J.expected(day),b={t:Math.round(e0.credit.charged.travel.spent),c:Math.round(e0.credit.charged.cashback.spent)};
 let hand=e0.surplus;const paid={t:0,c:0};
 for(const [amt,k,nt,off,rc] of ps){pay(J.addDays('2026-11-02',off),Math.round(amt*100),k==='t'?'travel':'cashback',{...(nt==='u'?{named:N1}:nt==='a'?{byAmount:true}:{}),...(rc?{rec:'PAYMENT - THANK YOU'}:{toSeen:N1})});
  if(nt!=='u'||rc)paid[k]+=Math.round(amt*100);else hand-=Math.round(amt*100);}
 for(const k of ['t','c'])hand-=Math.max(0,paid[k]-b[k]);
 const p=await see(at(day,18),day);n++;if(p.err){say(name+' | ERR '+p.err);continue;}
 const g=p.lines.surplus,df=g-hand;say([name,'bought T '+b.t/100+' C '+b.c/100,'hand '+(hand/100).toFixed(2),'page '+(g/100).toFixed(2),df?(df>0?'HIGH ':'low ')+(Math.abs(df)/100).toFixed(2):'ok','T '+p.cards.travelvisa?.text+' ; C '+p.cards.cashback?.text].join(' | '));}
process.exit(0);})().catch(e=>{say(e.stack);process.exit(1)});
