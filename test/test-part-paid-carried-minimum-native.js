'use strict';
const path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
process.env.REFRESH_HOUSEHOLD_START='2026-09-25';
const root=path.join(__dirname,'..'),H=require('./lib/refresh-household/house'),{loadStackPage}=require('./lib/budget-page-harness'),Read=require('../scripts/period-history-read');
const P='2026-10-09',E='2026-10-22',J='2026-10-23',A='2026-09-25',N='2026-11-06',N2='2026-11-20',due='2026-10-21';
const mode=process.argv[2]||'part',card='travelvisa',B='chequing-a',W='chequing-b',t=(d,h)=>Date.parse(d+'T00:00:00Z')+(h+7)*3600000;
const ID=structuredClone(H.identity);ID.rules=ID.rules.filter(x=>x.eventId==='payroll');
// The driver serves both exact synthetic inputs through its readFileSync seam.
// Report presence too: there are deliberately no household files on disk.
const fs=require('node:fs'), originalExists=fs.existsSync;
fs.existsSync=f=>typeof f==='string'&&[path.join(root,'public/periods.json'),path.join(root,'docs/connectivity/transaction-identity.json')].includes(path.resolve(f))?true:originalExists(f);

const D=require('./lib/refresh-household/driver')(root,{identity:ID,closeConnections:true});D.setMap({...H.accountMap,mappings:[...H.accountMap.mappings,{providerAccountId:"9991",atlasRole:"household-external"}]});
function canonical(){const d=H.canonical(),p=d.plan;p.income=[{...p.income[0],amount:1000}];p.bills=[];p.budget.categories=[{...p.budget.categories[0],plannedPayday:150}];p.obligations=[{id:card+'-min',label:'Invented minimum',debtId:card,effect:'payment',frequency:'once',date:due,amount:25,payingAccount:B,confidence:'confirmed',statementOccurrences:[{scheduledDate:due,dueDate:due,minimum:25,currency:'cad',confidence:'confirmed'}]}];if(mode==='two-card')p.obligations.push({...p.obligations[0],id:'cashback-min',label:'Invented second minimum',debtId:'cashback',amount:7,statementOccurrences:[{scheduledDate:due,dueDate:due,minimum:7,currency:'cad',confidence:'confirmed'}]});p.commitments=[];return d;}
let i=900000;const row=(acct,date,cents,more={})=>({id:++i,acct,date,cents,from:t(date,8),cat:'Groceries',payee:'Invented Grocer',...more});
const all=[];for(const d of [A,P,J,N,N2]){all.push(row(B,d,-100000,{cat:'Payroll',payee:'Invented Employer'}),row(W,d,15000));}
const purchaseCents=mode==='part-nobuy'?0:mode==='part-smallbuy'?2200:2500;
if(purchaseCents) all.push(row(card,'2026-10-15',purchaseCents));
if(mode!=='none') {
 const date=due, from=t(date,8);
 const paid=mode==='full'?2500:2000;
 if(mode==='outer') {
  all.push(row(null,date,paid,{from,cat:'Credit Card Payment',payee:'Invented transfer',notes:'card payment: Travel Visa',raw:{plaid_account_id:9991}}));
  all.push(row(card,date,-paid,{from,cat:'Transfer',payee:'PAYMENT - THANK YOU'}));
 } else {
  all.push(row(B,date,paid,{from,cat:'Credit Card Payment',payee:'TR124 TFR-TO C/C',notes:mode==='ambiguous'?'card payment: Travel Visa; card payment: TD Cash Back Visa':'card payment: Travel Visa'}));
  if(mode!=='unpaired') all.push(row(card,date,-paid,{from,cat:'Transfer',payee:'PAYMENT - THANK YOU'}));
 }
}
function args(d,h){const s=H.snapshot(all,t(d,h)-60000); s.accounts.push({...s.accounts[0],id:9991,name:'Invented external',display_name:'Invented external'});return [canonical(),H.iso(t(d,h)),s];}
const period={start:P,end:E}, prior={start:A,end:'2026-10-08'},next={start:J,end:'2026-11-05'};
const rows=(s,start)=>s.rows.map(x=>({raw:x.record,c:JSON.parse(x.record).content})).filter(x=>x.c.kind==='closing'&&x.c.period.start===start);
async function read(s,data,d){const reader=Read.create({env:{ATLAS_PERIOD_HISTORY_CAPTURE:'on',ATLAS_PERIOD_HISTORY_DATABASE_URL:'invented-local-double'},openStore:s.open,clock:()=>t(d,12),log(){}});reader.withHistory(data);for(let i=0;i<50;i++)await new Promise(r=>setImmediate(r));return reader.withHistory(data);}
async function page(data,start){const p=await loadStackPage({data,periods:[]});assert.equal(p.status(),'rendered');p.selectPeriod(start);const v=p.context().recommendation.payPeriodViews.find(x=>x.start===start),s=v?.stackSummary?.surplus;return {amount:s?.amount??null,estimate:s?.planningEstimate?.amount??null,trust:s?.trust,printed:p.blockHtml('waterfall').match(/data-source="stackSummary\.surplus\.amount"[^>]*>([^<]*)</)?.[1],saved:!!v?.capturedClose};}
(async()=>{await D.ready;const r=D.session(),tm=D.session();for(const s of [r,tm])await s.refresh(...args(A,12),'ok',false);await r.refresh(...args(P,12),'ok',true);await tm.timed(...args(P,11),prior);await tm.refresh(...args(P,12),'ok',false);
// Hand readings: 1,000 pay, 150 normal spending, 25 old minimum,
// and 20 same-card posted payment already sharing the old purchase.
const currentExpected={part:850,'part-smallbuy':847,'part-nobuy':845,'two-card':843,unpaired:845,ambiguous:825,outer:850,none:850,full:850};
assert.ok(Object.hasOwn(currentExpected,mode),'known focused control');
const oldExpected=mode==='two-card'?818:825;
const first=mode==='full'?J:mode==='none'?'2026-10-27':null;
const bound=mode==='part'?16:5;
let remembered={},nextRemembered={};let readings=0;
for(let k=0;k<=bound;k++){const d=H.dstr(H.day(E)+k);if(mode==='part'&&d==='2026-10-26'){r.restart();tm.restart();}const close=d<J?prior:d<N?period:next;const status=await tm.timed(...args(d,11),close),q=await tm.refresh(...args(d,12),'ok',false),p=await r.refresh(...args(d,13),'ok',true),td=await read(tm,q.data,d);
for(const [route,s,data,x] of [['refresh',r,p.data,p],['timer',tm,td,q]]){const old=await page(data,P),cur=d<J?old:await page(data,d<N?J:d<N2?N:N2);const h=rows(s,P),nh=rows(s,J);const saves=h.map(z=>({asOf:z.c.asOf,amount:z.c.publication?.closeStackSurplus?.amount??null,state:z.c.closingState,complete:z.c.sourceCompleteness?.status,sha:crypto.createHash('sha256').update(z.raw).digest('hex')}));const exact=h.filter(z=>z.c.closingState==='complete-at-capture');
const label=[mode,d,route].join(' ');
readings++;
// The ambiguous lane can withhold its old figure, and does not claim a
// receipt or cash transfer; only its next reserve is compared here.
if(mode!=='ambiguous')assert.equal(old.amount,oldExpected,label+' old displayed');
if(d>=J&&d<N){
 assert.equal(cur.amount,currentExpected[mode],label+' current displayed');
 assert.equal(cur.printed,'+$'+currentExpected[mode],label+' rendered current');
}
if(first&&d>=first){
 assert.equal(exact.length,1,label+' one complete old record');
 assert.equal(exact[0].c.asOf,first,label+' first complete day');
 assert.equal(exact[0].c.publication.closeStackSurplus.amount,oldExpected,label+' old captured Surplus');
 assert.equal(old.saved,true,label+' old saved');
 if(remembered[route])assert.equal(exact[0].raw,remembered[route],label+' old bytes unchanged');
 remembered[route]=exact[0].raw;
}else{
 assert.equal(exact.length,0,label+' no premature completed close');
 assert.equal(old.saved,false,label+' not saved');
 assert.ok(!h.length||mode==='part'&&d>=N&&h.every(z=>z.c.closingState==='provisional'&&z.c.sourceCompleteness.status==='incomplete'&&z.c.publication?.closeStackSurplus?.amount==null),label+' waiting only');
 if(h.length){
  if(remembered[route])assert.equal(h[0].raw,remembered[route],label+' provisional bytes unchanged');
  remembered[route]=h[0].raw;
 }
}
if(mode==='part'&&d>=N){
 const following=nh.filter(z=>z.c.closingState==='complete-at-capture');
 assert.equal(following.length,1,label+' exactly one following close');
 assert.equal(following[0].c.asOf,N,label+' following first day');
 assert.equal(following[0].c.publication.closeStackSurplus.amount,850,label+' following close');
 if(nextRemembered[route])assert.equal(following[0].raw,nextRemembered[route],label+' next saved bytes unchanged');
 nextRemembered[route]=following[0].raw;
}
console.log(JSON.stringify({mode,d,route,nextSaves:nh.map(z=>[z.c.asOf,z.c.publication?.closeStackSurplus?.amount,z.c.closingState]),adm:x.adm,cap:x.cap?.map(v=>({closing:v.closing,note:v.note})),notes:s.notes.slice(-1),old,cur,saves,expected:d>=J&&d<N?currentExpected[mode]:null}));}
}
console.log(mode,readings+' native route readings passed');
})().catch(error=>{console.error(error.stack);process.exitCode=1}).finally(()=>D.close());
