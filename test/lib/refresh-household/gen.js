'use strict';
// Invented 90-day life. Emits ledger row versions + economic journal. No Atlas code.
const H=require('./house');const {day,dstr,START}=H;const S0=day(START);
function rng(seed){let a=seed>>>0;return()=>{a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};}
// Vancouver offset: PDT until 2026-11-01 09:00Z, then PST.
const at=(d,h,m=0)=>{const dst=(d<day('2026-11-01'))||(d===day('2026-11-01')&&h<2);return d*H.D+(h+(dst?7:8))*3600000+m*60000;};
const PAYEE={travelvisa:d=>'TV'+(d%900+100)+' TFR-TO C/C',cashback:d=>'CB'+(d%900+100)+' TFR-TO C/C',tdcc:d=>'TD'+(d%900+100)+' TFR-TO C/C',triangle:()=>'CAN TIRE MC',mbna:()=>'MBNA MASTERCARD',heloc:d=>'HL'+(d%900+100)+' TFR-TO INVENTED-LOC'};
const MODES={clean:{},
 mess:{amt:.25,newid:.6,nolink:.25,hold:.03,dup:.03,recat:.05,split:.04,groupit:.04,refund:.07,twin:.04,retpay:.08,latepay:.2,linger:.15,latesync:.03,fault:.04,restart:.02,pendbill:.3,unsorted:.08},
};
function generate(seed,opt={}){
  const R=rng(seed*7919+13),k={...MODES[opt.mode||'mess'],...(opt.rates||{})},p=n=>R()<(k[n]||0),pick=a=>a[Math.floor(R()*a.length)],int=(a,b)=>a+Math.floor(R()*(b-a+1));
  const evid=opt.evidence||'note',days=opt.days||91;let id=100000+seed*0;const events=[];let n=0;
  const ev=(kind,rows,econ)=>{for(const r of rows){r.id??=++id;r.ev=n;}events.push({i:n++,kind,rows,econ});return rows;};
  const noon=d=>at(d,9);
  // history before opening
  for(const m of ['2026-04','2026-05','2026-06','2026-07','2026-08','2026-09']){for(const b of H.BILLS){const dt=m+'-'+String(b[3]).padStart(2,'0');if(dt<START)ev('hist',[{acct:'chequing-a',date:dt,cents:b[2]*100,cat:b[4],payee:b[1],notes:evid==='note'?'bill paid: '+b[1]:null,from:0}]);}
    ev('hist',[{acct:'chequing-a',date:m+'-03',cents:130000,cat:'Mortgage',payee:'Invented Lender',from:0}]);}
  ev('hist',[{acct:'chequing-a',date:'2026-09-04',cents:-240000,cat:'Payroll',payee:'Invented Employer',from:0}]);
  const xfer=(ref,d,to,name,cents,f=9)=>[{acct:'chequing-a',date:dstr(d),cents,cat:'Transfer',payee:ref+' TFR-TO '+name,from:f===0?0:at(d,f)},{acct:to,date:dstr(d),cents:-cents,cat:'Transfer',payee:ref+' TFR-FR INVENTED-BILLS',from:f===0?0:at(d,f)}];
  for(const [i,b] of [28,14].entries()){ev('hist',xfer('HS'+(100+i),S0-b,'savings','INVENTED-SAV',4100+i,0));ev('hist',xfer('HT'+(100+i),S0-b,'chequing-b','INVENTED-WKLY',50100+i,0));}
  // income
  for(let d=S0;d<S0+days;d+=14){const late=d>S0&&p('latepay')?int(1,2):0;const wd=late?3:0;const post=d+(late?3:0);ev(late?'latepay':'pay',[{acct:'chequing-a',date:dstr(post),cents:-H.PAY*100,cat:'Payroll',payee:'Invented Employer',from:at(post,5)}],{t:'income',id:'payroll',due:d,cents:H.PAY*100});}
  const monthly=(dd,f)=>{for(const m of ['2026-09','2026-10','2026-11','2026-12']){const d=day(m+'-'+String(dd).padStart(2,'0'));if(d>=S0&&d<S0+days+14)f(d);}};
  monthly(21,d=>ev('pay2',[{acct:'chequing-a',date:dstr(d),cents:-H.PAY2*100,cat:'Payroll',payee:'Invented Clinic',from:at(d,6)}],{t:'income',id:'clinic',due:d,cents:H.PAY2*100}));
  const billRow=(o)=>({acct:'chequing-a',cat:o.cat,payee:o.payee,notes:o.notes,cents:o.cents,date:o.date});
  for(const b of H.BILLS)monthly(b[3],d=>{const base=billRow({cat:b[4],payee:b[1],cents:b[2]*100,date:dstr(d),notes:evid==='note'?'bill paid: '+b[1]:null});
    const rows=p('pendbill')?[{...base,pending:true,from:at(d,8),until:at(d+1,8)},{...base,from:at(d+1,8)}]:[{...base,from:at(d,8)}];if(rows.length>1){rows[0].id=++id;rows[1].id=++id;rows[0].plaid='P'+rows[0].id;rows[1].plaid='S'+rows[1].id;rows[1].pplaid=rows[0].plaid;}
    ev('bill',rows,{t:'bill',id:b[0],due:d,cents:b[2]*100});});
  monthly(3,d=>ev('mortgage',[billRow({cat:'Mortgage',payee:'Invented Lender',cents:130000,date:dstr(d),notes:evid==='note'?'bill paid: Invented mortgage':null})].map(r=>({...r,from:at(d,8)})),{t:'mortgage',due:d,cents:130000}));
  // card/line payments: a note names the card, debit from Bills, receipt lands same or next day.
  const pay=(c,d,cents,kind='cardpay')=>{const lag=int(0,1),ret=p('retpay')&&c!=='heloc';const note='card payment: '+H.CARDNAME[c];
    const rows=[{acct:'chequing-a',date:dstr(d),cents,cat:'Transfer',payee:PAYEE[c](d),notes:note,from:at(d,8)},{acct:c,date:dstr(d+lag),cents:-cents,cat:'Transfer',payee:c==='heloc'?PAYEE.heloc(d).replace('TFR-TO','TFR-FR'):'PAYMENT - THANK YOU',from:at(d+lag,8)}];
    if(ret)rows.push({acct:'chequing-a',date:dstr(d+3),cents:-cents,cat:'Transfer',payee:'Returned transfer to card',notes:note,from:at(d+3,8)},{acct:c,date:dstr(d+3),cents,cat:'Transfer',payee:'PAYMENT REVERSED',from:at(d+3,8)});
    ev(ret?'retpay':kind,rows,{t:'cardpay',card:c,due:d,cents,ret});};
  for(const c of Object.keys(H.MIN))monthly(H.MINDAY[c],d=>pay(c,d,H.MIN[c]*100+(R()<.4&&c!=='heloc'?int(1,30)*1000:0)));
  // savings: transfer each payday, tagged purchase later
  for(let d=S0;d<S0+days;d+=14){const q=100+(d-S0)/14;ev('save',xfer('SV'+q,d,'savings','INVENTED-SAV',10000),{t:'transfer'});
    ev('topup',xfer('TP'+q,d,'chequing-b','INVENTED-WKLY',60000),{t:'transfer'});}
  if(!opt.nosave)for(const [dt,tag,c] of [['2026-11-16',801,21000],['2026-12-08',802,9000]])if(day(dt)<S0+days)ev('goalbuy',[{acct:'chequing-b',date:dt,cents:c,cat:'Misc',payee:'Invented goal shop',tag,from:at(day(dt),12)}],{t:'goal',tag,cents:c,due:day(dt)});
  // purchases
  const price={Groceries:[2500,14000],Restaurants:[1500,6500],Fuel:[4000,8000],Household:[1000,9000],Pets:[1000,6000],Travel:[2000,12000]};
  for(let d=S0;d<S0+days;d++){const nBuy=opt.buys??(R()<.55?1:R()<.5?2:0);for(let q=0;q<nBuy;q++){
    const cat=pick(['Groceries','Groceries','Restaurants','Fuel','Household','Pets','Travel']),acct=pick(['chequing-b','chequing-b','travelvisa','cashback','tdcc','triangle','mbna']);
    const c=int(price[cat][0],price[cat][1]),payee='Invented '+cat+' '+int(1,9),t=at(d,int(9,20),int(0,59)),mk=(o)=>({acct,date:dstr(d),cents:c,cat,payee,...o});
    const twin=p('twin')?2:1;
    for(let z=0;z<twin;z++){
      if(p('hold')){ev('hold',[mk({pending:true,plaid:'H'+(++id),from:t,until:at(d+int(1,4),8)})],{t:'hold',cents:c,cat,due:d});continue;}
      const lag=int(1,3),amt=p('amt')&&['Restaurants','Fuel'].includes(cat)?c+int(1,12)*100:c,post=at(d+lag,8),rows=[];
      if(p('newid')){const a=++id,b=++id,link=!p('nolink');const lg=p('linger')?86400000:0;
        rows.push(mk({id:a,pending:true,plaid:'P'+a,from:t,until:post+lg,...(p('unsorted')?{cat:null}:{})}),mk({id:b,cents:amt,plaid:'S'+b,pplaid:link?'P'+a:null,from:post,date:dstr(d+(R()<.4?1:0))}));}
      else{const a=++id;rows.push(mk({id:a,pending:true,plaid:'P'+a,from:t,until:post}),mk({id:a,cents:amt,plaid:'S'+a,pplaid:'P'+a,from:post}));}
      let kind='buy'+(rows[0].id!==rows[1].id?(rows[1].pplaid?'-newid':'-nolink'):'')+(amt!==c?'-amt':'')+(rows[0].until>post?'-linger':'')+(rows[0].cat==null?'-unsorted':'')+(twin>1?'-twin':'');
      let last=rows[rows.length-1];
      if(p('recat')){const tt=at(d+lag+int(1,5),19);last.until=tt;const nc=pick(['Groceries','Household','Travel'].filter(x=>x!==cat));last={...last,cat:nc,from:tt};delete last.until;rows.push(last);kind+='-recat';}
      else if(p('split')){const tt=at(d+lag+int(1,5),19);last.until=tt;const x=Math.floor(last.cents/3);for(const part of [x,last.cents-x])rows.push({...last,id:++id,cents:part,cat:part===x?'Household':last.cat,from:tt,until:undefined,plaid:null,pplaid:null,raw:{split_parent_id:last.id}});kind+='-split';}
      else if(p('groupit')){const tt=at(d+lag+int(1,5),19),c2=int(1000,5000);last.until=tt;const o2={...last,id:++id,cents:c2,plaid:'S'+id,pplaid:null,from:post,until:tt,payee:payee};rows.push(o2);const gid=++id;
        rows.push({...last,id:gid,cents:last.cents+c2,from:tt,until:undefined,plaid:null,pplaid:null,gacct:acct,raw:{is_group_parent:true,plaid_account_id:null,children:[last.id,o2.id].map(i=>({id:i,plaid_account_id:H.ACCT[acct],manual_account_id:null,group_parent_id:gid}))}});kind+='-group';}
      if(p('dup')){rows.push({...rows[1],id:++id,plaid:null,pplaid:null,nobal:true,from:post,until:at(d+lag+int(1,6),20),dup:true});kind+='-dup';}
      ev(kind,rows,{t:'buy',acct,due:d});
      if(p('refund')&&kind.startsWith('buy')){const rd=d+lag+int(2,8),part=R()<.5?last.cents:Math.floor(last.cents/2);ev('refund',[mk({cents:-part,date:dstr(rd),cat:last.cat,from:at(rd,8)})],{t:'refund',acct});}
    }}}
  // readings
  const reads=[];let lastSync=0;for(let d=S0;d<S0+days;d++)for(const [h,m] of opt.times||[[7,30],[12,45],[21,40]]){const t=at(d,h,m);let sync=t-600000,mode='ok',restart=false;if(d>S0){if(p('latesync'))sync=lastSync||sync;else if(p('fault'))mode=pick(['down','late503','partial','empty']);if(p('restart'))restart=true;}lastSync=sync;reads.push({t,sync,mode,restart,d});}
  return {seed,events,reads,opt,evid};
}
module.exports={generate,at,rng,S0};
