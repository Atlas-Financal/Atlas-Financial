'use strict';
// The check of RULE.md on random invented households, against rule.js alone: every cent that leaves Bills or Weekly for a card is counted once, over all
// periods. It says nothing about the period. `node random-rule.js [how many]`; it prints the first three households with a gap.
const f = require('./rule.js');let bad=0,kinds={},n=Number(process.argv[2])||60000,gaps={};
const D=[];for(let i=0;i<42;i++)D.push(new Date(Date.parse('2026-12-04')+i*864e5).toISOString().slice(0,10));
let a=1;const R=()=>{a=(a*1103515245+12345)&0x7fffffff;return a/0x7fffffff;},pick=l=>l[Math.floor(R()*l.length)],amt=()=>R()<.3?Math.round(100+R()*9000)/100:pick([10,20,30,40,60,80,100]);
for(let k=0;k<n;k++){const cs=['A','B','P'],rows=[];let g=0;const mins=cs.filter(()=>R()<.5).map(c=>[c,pick([5,12,20,28,30]),amt()]),bills=[];
 for(let i=0,m=1+R()*3;i<m;i++){const c=pick(cs),d=pick(D),n=amt(),tag=R()<.15;const b={acct:c,date:d,amount:n,payee:'Market',...(tag?{tag:1}:{})};rows.push(b);if(R()<.25){const late=D.filter(x=>x>=d);b.group=++g;rows.push({acct:R()<.6?c:pick(cs),date:pick(late),amount:-Math.min(n,R()<.5?n:n/2),payee:'Market',group:g});}}
 if(R()<.3)rows.push({acct:pick(cs),date:pick(D),amount:amt(),payee:'INTEREST'});
 if(R()<.3){const c=pick(['A','P']),day=pick([15,19,28]),n=amt();bills.push({card:c,day,amount:n});rows.push({acct:c,date:new Date(Date.parse('2026-12-'+day)+(Math.floor(R()*7)-3)*864e5).toISOString().slice(0,10),amount:n,payee:'Streaming'});}
 for(let i=0,m=R()*5;i<m;i++){const c=pick(cs),d=pick(D),none=R()<.08;rows.push({acct:pick(['chequing-a','chequing-a','chequing-b','savings']),date:d,...(R()<.07?{from:pick(D.filter(x=>x>=d))}:{}),amount:amt(),payee:none?'TFR-TO C/C':'card payment',notes:none?null:'card payment: '+c+(R()<.15?'\nminimum: Card, '+pick(['2026-11-08','2026-12-08'])+' statement':'')});}
 rows.sort((x,y)=>x.date.localeCompare(y.date));const o=f({rows,options:{plan:[200,0],minimums:mins,bills},cardOf:s=>/payment: (\w)/.exec(s)[1]});
 if(Math.abs(o.gap)>.02){bad++;if(bad<=3)console.log(o.gap,[...o].join(' '),JSON.stringify({mins,bills,rows:rows.map(r=>[r.acct,r.date.slice(5),r.amount,r.payee,r.notes,r.group,r.tag,r.from].filter(Boolean).join(' '))},null,1));}}
console.log('households', n, 'with a gap', bad); process.exit(bad ? 1 : 0);
