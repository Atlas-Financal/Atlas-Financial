'use strict';
// The random player of #2785 (returns), as a start for one that plays minimums. Its hand figures hold only on a checkout with #2785 in it.
// `node test/lib/cards-one-rule/random-returns.js - <from> <to> <out.jsonl>`; seeds from 2001: any account for a return, two cards that Bills pays, purchases
// before the opening, cents, pending returns, purchases from Bills, other plans. From 3001 the paying account is chosen too. It knows no minimum yet.
const fs=require('node:fs');const [,from,to,out]=process.argv.slice(2);
const h=require('./household.js');const {C,M,D,NOTE_D}=h.cards,W='chequing-b',B='chequing-a',TRIP=801;
const START=['2026-12-04','2026-12-18','2027-01-01'],END=['2026-12-17','2026-12-31','2027-01-14'];const per=d=>d<START[0]?-1:d<START[1]?0:d<START[2]?1:2;
const card=a=>a===C||a===D||a===M, r2=x=>Math.round(x*100)/100;
const rng=seed=>{let a=(seed*2654435761)>>>0;return()=>{a=(a+0x6D2B79F5)>>>0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};};
const SHOPS={Diner:'Restaurants',Bistro:'Restaurants',Hobbies:'Hobby',Market:'Groceries'};
const DAYS=[['05','06','08','09','10','11','12','14','15'].map(d=>'2026-12-'+d),['18','19','20','21','22','23','24','26'].map(d=>'2026-12-'+d),['02','03','05','06'].map(d=>'2027-01-'+d)];
const PAYDAY=['2026-12-16','2026-12-28','2027-01-08'];
const add=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*864e5).toISOString().slice(0,10);
function make(seed){ if(seed<2001)throw new Error('seeds start at 2001');
  const r=rng(seed),pick=l=>l[Math.floor(r()*l.length)],yes=p=>r()<p,ev=[];let g=0;const amt=()=>yes(.3)?r2(5+r()*95):pick([20,30,40,60,80,100]);
  const day=(min,span)=>{const near=DAYS.flat().filter(d=>d>min).slice(0,span);return near.length?pick(near):null;};
  for(let i=0,n=1+Math.floor(r()*3);i<n;i++){ const shop=pick(Object.keys(SHOPS)),acct=pick([C,C,D,W,B]),before=yes(.15),date=before?pick(['2026-11-02','2026-11-04']):pick(yes(.6)?DAYS[1]:yes(.7)?DAYS[0]:DAYS[2]);
    const goal=!before&&yes(.15),group=before||yes(.5)?++g:0,mk=(d,a)=>({buy:true,shop,line:SHOPS[shop],acct,date:d,amt:a,goal,group});const buys=[mk(date,amt())];if(!before&&yes(.3)){const d=day(date,3);if(d)buys.push({...mk(d,amt()),acct:yes(.7)?acct:pick([C,D,W])});}ev.push(...buys);
    let last=before?'2026-12-04':buys.at(-1).date;for(let k=0,t=yes(.85)?pick([1,1,2,3]):0;k<t;k++){const d=day(last,yes(.7)?4:12);if(!d)break;last=d;const sum=buys.reduce((s,b)=>s+b.amt,0),one=pick(buys);
      ev.push({shop:group&&yes(.4)?'RETOUR 88'+k:shop,line:yes(.12)?null:one.line,acct:group?pick([one.acct,one.acct,C,D,W,B]):yes(.85)?one.acct:pick([C,D,W,B]),date:d,amt:r2(pick([one.amt,one.amt/2,sum,one.amt/4,sum+15])),goal:goal&&yes(.6),group,
        ...(yes(.15)?{pend:true}:{})}); } }
  if(yes(.15))ev.push({shop:'CR 8812',line:pick(['Restaurants','Groceries']),acct:pick([C,D]),date:pick(DAYS[1]),amt:pick([15,25,60]),group:0});
  if(yes(.1))ev.push({shop:'STATEMENT CREDIT',never:true,line:'Restaurants',acct:pick([C,D]),date:pick(DAYS[1]),amt:20,group:0});
  ev.sort((a,b)=>a.date.localeCompare(b.date)||(b.buy?1:0)-(a.buy?1:0));
  for(const e of ev)if(e.group&&ev.filter(x=>x.group===e.group).length<2)e.group=0;
  // Packet ids follow the date and the row's own number; so does the order in which two credits of a day are read.
  const plan=pick([[200,60],[200,60],[0,0],[300,150]]),pays=[];
  for(const p of [0,1,2])for(const c of [C,D])if(!ev.some(e=>e.goal&&e.acct===c)&&yes(.5)){const owed=hand(ev,pays,plan).owed(c,p),a=r2(pick([owed,owed,owed+25,owed/2]));if(a>0)pays.push({date:PAYDAY[p],amt:a,card:c,...(seed>3000?{from:pick([B,W])}:{})});
    if(seed>3000&&yes(.4)){const more=hand(ev,pays,plan).left(c,p),b=r2(pick([more||20,(more||40)/2,25]));if(b>0)pays.push({date:add(PAYDAY[p],1),amt:b,card:c,from:pick([B,W])});}}
  return {ev,pays,plan,groupDay:yes(.5)?'first':undefined}; }
// By hand. Per pay period: what the Budget counts, and beside it what Bills sent to a card beyond what the Budget had counted there.
function hand(ev,pays,plan=[200,60]){ const P=[0,1,2],left=new Map(ev.filter(e=>e.buy).map(e=>[e,e.amt])),got=new Map(),why=new Map(),spent=P.map(()=>200),line={Groceries:P.map(()=>200),Restaurants:P.map(()=>0)};
  const cards=[C,D,M],now=Object.fromEntries(cards.map(c=>[c,P.map(()=>0)])),older=Object.fromEntries(cards.map(c=>[c,0])),away=Object.fromEntries(cards.map(c=>[c,0])),leftAt={},extra=P.map(()=>0),owedAt={};
  for(const e of ev)if(e.buy&&!e.goal&&per(e.date)>=0){spent[per(e.date)]+=e.amt;if(line[e.line])line[e.line][per(e.date)]+=e.amt;}
  const use=(list,due)=>{const u=[];for(const b of list){const a=r2(Math.min(left.get(b),due));if(a>0){u.push([b,a]);due=r2(due-a);left.set(b,r2(left.get(b)-a));}}return u;},sum=u=>r2(u.reduce((s,x)=>s+x[1],0));
  const mine=(c,list)=>!list.some(b=>b.goal)?list:list.some(b=>b.goal&&b.line===c.line)?[]:list.filter(b=>c.line&&b.line===c.line);
  const near=(c,acct)=>(a,b)=>(acct?(b.acct===c.acct)-(a.acct===c.acct):0)||(per(b.date)===per(c.date))-(per(a.date)===per(c.date))||(!!c.line&&b.line===c.line)-(!!c.line&&a.line===c.line)||b.date.localeCompare(a.date)||ev.indexOf(b)-ev.indexOf(a);
  for(const p of P){ const cs=ev.filter(e=>!e.buy&&!e.goal&&per(e.date)===p),later=[],done=[];
    const back=(c,used,amount,ln,reason)=>{got.set(c,amount);why.set(c,reason);spent[p]=r2(spent[p]-amount);if(ln){if(line[ln])line[ln][p]=r2(line[ln][p]-amount);}else for(const [b,a] of used)if(line[b.line])line[b.line][p]=r2(line[b.line][p]-a);done.push({c,used:ln?null:used,amount});};
    const order=c=>ev.some(b=>b.buy&&b.group===c.group&&b.line===c.line)?0:1;
    for(const c of cs.filter(c=>c.group).sort((a,b)=>order(a)-order(b))){ if(c.filed){why.set(c,'filed as a transfer');continue;} const list=mine(c,ev.filter(b=>b.buy&&b.group===c.group&&per(b.date)<=p)).filter(b=>!b.goal).sort(near(c,true)),u=use(list,c.amt);back(c,u,sum(u),null,'group');}
    for(const c of cs.filter(c=>!c.group)){ if(c.never){why.set(c,'never');continue;} const all=ev.filter(b=>b.buy&&b.shop===c.shop&&b.date<=c.date&&!(per(b.date)<0));if(!all.length){later.push([c,null]);continue;}
      const list=mine(c,all).filter(b=>!b.goal&&left.get(b)>0),fit=list.filter(b=>c.line&&b.line===c.line&&b.acct===c.acct&&per(b.date)===p);
      if(fit.length===1){const u=use(fit,c.amt);back(c,u,sum(u),null,'shop');}
      else{const mark=ev.some(b=>b.buy&&b.goal&&b.shop===c.shop&&b.acct===c.acct);if(!list.length||mark){why.set(c,mark?'may be the goal\'s':'used up');continue;}later.push([c,list]);} }
    for(const [c,list] of later){ const goals=new Map();for(const b of ev)if(b.buy&&b.goal&&b.date<=c.date){const k=b.shop+b.acct;goals.set(k,(goals.get(k)||0)+b.amt);}
      const own=ev.filter(b=>b.buy&&!b.goal&&b.shop===c.shop&&b.acct===c.acct&&b.date<=c.date&&per(b.date)>=0).reduce((s,b)=>s+b.amt,0);
      if(own<c.amt&&[...goals.values()].some(v=>v>=c.amt)){why.set(c,'possibly a goal\'s');continue;} if(!line[c.line]){why.set(c,'no line');continue;}
      const cap=list?r2(list.reduce((s,b)=>s+left.get(b),0)):Infinity,a=r2(Math.max(0,Math.min(c.amt,line[c.line][p],cap)));if(a>0){back(c,[],a,c.line,'line');if(list)use(list.sort(near(c)),a);}else why.set(c,'line'); }
    // The cards. `now`: this period's purchases there as the Budget counts them; `older`: earlier ones, counted then and not repaid yet.
    for(const e of ev)if(e.buy&&!e.goal&&card(e.acct)&&per(e.date)===p)now[e.acct][p]=r2(now[e.acct][p]+e.amt);
    const take=(c,q,a)=>{ if(q==='now'){const x=Math.min(a,Math.max(0,now[c][p]));now[c][p]=r2(now[c][p]-x);return r2(a-x);}const x=Math.min(a,older[c]);older[c]=r2(older[c]-x);return r2(a-x);};
    for(const {c,used,amount} of done){ if(!used){ if(card(c.acct))take(c.acct,'older',take(c.acct,'now',amount)); continue; } // by its line alone: it clears its own card
      for(const [b,a] of used){ const late=per(b.date)<p; if(b.acct===c.acct){if(card(b.acct))take(b.acct,late?'older':'now',a);continue;}
        if(!card(c.acct))continue; } }
    for(const {c,used} of done)if(used&&card(c.acct))for(const [b,a] of used)if(b.acct!==c.acct){ const late=per(b.date)<p;let rest=late?a:take(c.acct,'now',a);rest=take(c.acct,'older',rest);if(card(b.acct))away[b.acct]=r2(away[b.acct]+rest-take(b.acct,late?'older':'now',rest)); }
    for(const c of cards){ owedAt[c+p]=r2(older[c]+now[c][p]);let open=owedAt[c+p];for(const q of pays.filter(q=>(q.card||C)===c&&per(q.date)===p).sort((a,b)=>a.date.localeCompare(b.date))){const n=r2(Math.min(q.amt,open)),a=r2(Math.min(q.amt-n,away[c]));open=r2(open-n);away[c]=r2(away[c]-a);extra[p]=r2(extra[p]+((q.from||B)===B?q.amt-n:a));}
      older[c]=open;leftAt[c+p]=r2(open+away[c]); } }
  let trip=0;for(const e of ev)if(e.goal){if(e.buy)trip=r2(trip+e.amt);else trip=r2(Math.max(0,trip-e.amt));}
  const total=plan[0]+plan[1],fin=p=>r2(1000-spent[p]-extra[p]),run=p=>r2(1000-Math.max(total,spent[p])-extra[p]);
  return {got,why,owed:(c,p)=>owedAt[c+p],left:(c,p)=>leftAt[c+p],fig:{before:fin(0),running:run(1),finished:fin(1),next:run(2),later:fin(2),trip}}; }
const seen=e=>{const base={acct:e.acct,date:e.date,amount:e.buy?e.amt:-e.amt,payee:/^(CR|RETOUR|STATEMENT)/.test(e.shop)?e.shop:'Invented '+e.shop,cat:e.line,...(e.goal?{tag:TRIP}:{}),...(e.group?{group:e.group}:{})};
  if(!e.pend)return [base];const day=add(e.date,-1);return per(day)===per(e.date)?[{...base,date:day,pending:true,until:e.date,group:undefined},base]:[base];};
const rowsOf=({ev,pays})=>[...ev.flatMap(seen),...pays.flatMap(p=>{const plain=p.from===W&&p.card!==D,cat=plain?'Credit Card Payment':'Transfer';return [{acct:p.from||B,date:p.date,amount:p.amt,payee:plain?'Invented card payment':'TV123 TFR-TO C/C',cat,notes:p.card===D?NOTE_D:'card payment: '+C},{acct:p.card||C,date:p.date,amount:-p.amt,payee:'PAYMENT - THANK YOU',cat}];})];
const nm={[C]:'C',[D]:'D',[M]:'M',[W]:'W',[B]:'Bills'};const tell=(x,w)=>x.ev.map(e=>`${e.date.slice(5)} ${e.buy?'+':'-'}${e.amt} ${e.shop}/${e.line||'-'} ${nm[e.acct]}${e.goal?' GOAL':''}${e.group?' g'+e.group:''}${e.pend?' pend':''}${e.buy?'':` =>${w.got.get(e)??0} (${w.why.get(e)||'goal'})`}`).join('; ')+(x.pays.length?' | pays '+x.pays.map(p=>p.date.slice(5)+' '+(p.from===W?'W>':'')+nm[p.card||C]+':'+p.amt).join(','):'')+(x.plan?` | plan ${x.plan}`:'')+(x.groupDay?' first':'');
module.exports={make,hand,rowsOf,tell};
if(require.main===module)(async()=>{await h.driver.ready;for(let s=+from;s<=+to;s++){const x=make(s),want=hand(x.ev,x.pays,x.plan);let got;try{got=await h.play(rowsOf(x),{plan:x.plan,groupDay:x.groupDay});}catch(e){got={error:String(e.message).slice(0,200)};}
  fs.appendFileSync(out,JSON.stringify({s,want:want.fig,got,tell:tell(x,want)})+'\n');}h.driver.close();process.exit(0);})();
