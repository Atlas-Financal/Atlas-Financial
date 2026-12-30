'use strict';
// Independent invented calendar and hand oracle frozen before opening the candidate code.
const stamp=(date,hour=8)=>Date.parse(date+'T'+String(hour).padStart(2,'0')+':00:00-08:00');
const b=(id,date,cents,acct,payee,cat,more={})=>({id,date,cents,acct,payee,cat,from:stamp(date),...more});
const start='2027-01-01', shift=(d,n)=>new Date(Date.parse(d+'T12:00:00Z')+n*86400000).toISOString().slice(0,10);
const acct={'chequing-a':1001,'chequing-b':1002,'savings':1003,'travelvisa':2001,'cashback':2002,'tdcc':2003};
function make(seed){
 let state=seed,id=300000+seed*1000;const rnd=n=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state%n;};
 const rows=[],periods=[],steps=[],cases=[],deltas=new Map();
 const add=(date,cents,a,payee,cat='Groceries',extra={})=>{const r=b(++id,date,cents,a,payee,cat,extra); rows.push(r);return r;};
 const change=(date,amount)=>deltas.set(date,(deltas.get(date)||0)+amount);
 const group=(purchase,credit)=>{const at=stamp(credit.date),gid=++id;purchase.until=at;credit.until=at;
 rows.push({...purchase,from:at,until:undefined,raw:{group_parent_id:gid}}, {...credit,from:at,until:undefined,raw:{group_parent_id:gid}},
 {...purchase,id:gid,date:credit.date,from:at,until:undefined,cents:purchase.cents+credit.cents,nobal:true,raw:{is_group_parent:true,plaid_account_id:null,children:[{id:purchase.id,plaid_account_id:acct[purchase.acct],manual_account_id:null,group_parent_id:gid},{id:credit.id,plaid_account_id:acct[credit.acct],manual_account_id:null,group_parent_id:gid}]}});};
 const payment=(date,amt,source,card)=>{add(date,amt,source,'AB321 TFR-TO C/C','Transfer',{notes:'card payment: '+(card==='travelvisa'?'Travel Visa':card==='cashback'?'TD Cash Back Visa':'TD Credit Card')});add(date,-amt,card,'PAYMENT - THANK YOU','Transfer');};
 for(let i=0;i<26;i++){
  const s=shift(start,i*14),e=shift(s,13);periods.push({start:s,end:e});
  add(s,-200000,'chequing-a','Invented Employer','Payroll');add(s,30000,'chequing-b','Invented Base Grocer');change(s,30000);
  const mode=(i+seed+rnd(7))%7,amt=4500+rnd(6000),refund=1000+rnd(Math.min(4000,amt-1000)),d2=shift(s,2),d4=shift(s,4),d6=shift(s,6),card=i%2?'travelvisa':'cashback',other=card==='travelvisa'?'cashback':'travelvisa',merchant='Invented Shop '+seed+' '+i;
  const source=['chequing-a','chequing-b','savings'][(i+seed)%3];
  const c={i:i+1,s,e,mode,amt,refund,source,card};
  if(mode===0){add(d2,amt,'chequing-b',merchant);change(d2,amt);c.explanation='cash purchase';}
  else if(mode===1){const p=add(d2,amt,card,merchant),q=add(d4,-amt,card,merchant);group(p,q);change(d2,amt);change(d4,-amt);c.explanation='same card full return';}
  else if(mode===2){const p=add(d2,amt,card,merchant),q=add(d4,-refund,card,merchant);group(p,q);payment(d6,amt-refund,source,card);change(d2,amt);change(d4,-refund);c.explanation='same card partial return and actual net repayment';}
  else if(mode===3){const p=add(d2,amt,card,merchant),q=add(d4,-refund,other,merchant);group(p,q);payment(d6,amt,source==='savings'?'chequing-b':source,card);change(d2,amt);change(d4,-refund);change(d6,refund);c.explanation='other card credit, original full cash repayment; do not release original paid cash';}
  else if(mode===4 && i<25){const p=add(d2,amt,card,merchant);payment(d6,amt,source,card);const next=shift(s,15);const q=add(next,-refund,card,merchant);group(p,q);change(d2,amt);change(next,-refund);c.explanation='return next period, current owner rule counts filed Budget credit in new period';}
  else if(mode===5){add(d2,amt,card,merchant);payment(d6,amt,source,card);change(d2,amt);c.explanation='ordinary card purchase and full payment';}
  else {const p=add(d2,amt,'chequing-b',merchant),q=add(d4,-refund,'chequing-b',merchant);group(p,q);change(d2,amt);change(d4,-refund);c.explanation='cash partial return';}
  cases.push(c);
 }
 const boundary=shift(start,26*14);add(boundary,-200000,'chequing-a','Invented Employer','Payroll');add(boundary,30000,'chequing-b','Invented Base Grocer');change(boundary,30000);
 // All spend is on the same grocery line. Running planned reserve 200 vs actual at least 300 minus a refund <40.
 // Old Savings funds repayment, never a second cash expense. Cross-card refund followed by full current cash payment is charged gross.
 for(const p of [...periods,{start:boundary,end:boundary}]){
  let spend=0;for(let date=p.start;date<=p.end;date=shift(date,1)){
   spend+=deltas.get(date)||0;
   if(date===p.start||date===p.end||deltas.has(date)||rows.some(r=>r.date===date))steps.push({date,start:p.start,hand:200000-Math.max(20000,spend),finished:200000-spend,spend});
  }
  p.close=200000-spend;
 }
 return {seed,rows,periods,steps,cases};
}
module.exports={make,stamp};
