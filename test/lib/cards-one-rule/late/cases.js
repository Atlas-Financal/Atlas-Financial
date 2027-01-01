'use strict';
// Card payments that Atlas first sees after the period they left in was saved. Figures by hand: before, December running, December finished and saved,
// January running, January finished and saved. `node cases.js <checkout> <part> <of> [more]`; '?' = no figure worked out. Invented figures only.
const root=process.argv[2],h=require(root+'/test/lib/cards-one-rule/household.js');const {D,P,NOTE_D}=h.cards,B='chequing-a',W='chequing-b';
const full=d=>d.length===2?'2026-12-'+d:d,s='2027-01-02';const buy=(c,d,n,x)=>({acct:c,date:full(d),amount:n,payee:'Invented Market',cat:'Groceries',...x});
const pay=(n,d,x={},from=B)=>[{acct:from,date:full(d),amount:n,payee:'TV123 TFR-TO C/C',cat:'Transfer',notes:NOTE_D,...x},{acct:D,date:full(d),amount:-n,payee:'PAYMENT - THANK YOU',cat:'Transfer',...x}];
const un=(n,d,x={})=>[{acct:B,date:full(d),amount:n,payee:'TV999 TFR-TO C/C',cat:'Transfer',...x}];const L={from:s};
const free={plan:[200,0]};
const T=process.argv[5]?[
['16 80 bought and paid in time, the purchase is gone from Jan 3',[buy(D,'20',80,{until:'2027-01-03'}),...pay(80,'22')],[800,720,720,800,800]],
['17 80 bought and paid in time, filed as excluded from Jan 3',[buy(D,'20',80,{id:900001,until:'2027-01-03'}),buy(D,'20',80,{id:900001,from:'2027-01-03',cat:'Excluded'}),...pay(80,'22')],[800,720,720,800,800]],
['18 80 bought and paid in time, 80 back on Jan 5',[buy(D,'20',80),...pay(80,'22'),{acct:D,date:'2027-01-05',amount:-80,payee:'Invented Market',cat:'Groceries'}],null],
['19 40 paid in time, its note is added on Jan 3',[{acct:B,date:'2026-12-22',amount:40,payee:'TV123 TFR-TO C/C',cat:'Transfer',id:900002,until:'2027-01-03'},{acct:B,date:'2026-12-22',amount:40,payee:'TV123 TFR-TO C/C',cat:'Transfer',notes:NOTE_D,id:900002,from:'2027-01-03'},{acct:D,date:'2026-12-22',amount:-40,payee:'PAYMENT - THANK YOU',cat:'Transfer'}],[800,760,760,800,800]],
['20 40 paid without a receipt, unnamed; note on Jan 3',[{acct:B,date:'2026-12-22',amount:40,payee:'TV123 TFR-TO C/C',cat:'Transfer',id:900002,until:'2027-01-03'},{acct:B,date:'2026-12-22',amount:40,payee:'TV123 TFR-TO C/C',cat:'Transfer',notes:NOTE_D,id:900002,from:'2027-01-03'}],[800,760,760,800,800]],
['21 100 moved out of Bills without a card, filed as a shop; from Jan 3 as a card payment',[{acct:B,date:'2026-12-22',amount:100,payee:'TV123 TFR-TO C/C',cat:'Groceries',id:900003,until:'2027-01-03'},{acct:B,date:'2026-12-22',amount:100,payee:'TV123 TFR-TO C/C',cat:'Transfer',notes:NOTE_D,id:900003,from:'2027-01-03'}],[800,700,700,800,800]],
]:[
['1 an unnamed 40 seen in time, a named 40 late',[...un(40,'22'),...pay(40,'30',L)],[800,760,760,760,760]],
['2 25 seen in time, 40 late',[...pay(25,'22'),...pay(40,'30',L)],[800,775,775,760,760]],
['3 80 bought in December, its 80 paid late',[buy(D,'20',80),...pay(80,'30',L)],[800,720,720,800,800]],
['4 80 bought, 100 paid late',[buy(D,'20',80),...pay(100,'30',L)],[800,720,720,780,780]],
['5 40 seen in time, a purchase of 40 on that card late',[...pay(40,'22'),buy(D,'30',40,L)],null],
['6 an unnamed 40 late',un(40,'30',L),[800,800,800,760,760]],
['7 40 late, and 30 more in January',[...pay(40,'30',L),...pay(30,'2027-01-06')],[800,800,800,730,730]],
['8 40 late, 80 bought in January',[...pay(40,'30',L),buy(D,'2027-01-05',80)],[800,800,800,680,680]],
['9 80 bought Dec 10, its 80 paid late',[buy(D,'10',80),...pay(80,'30',L)],[720,800,800,800,800]],
['10 two late, 40 and 15',[...pay(40,'30',L),...pay(15,'29',L)],[800,800,800,745,745]],
['11 Weekly pays 40 late (question 1)',pay(40,'30',L,W),[800,800,800,760,760]],
['12 minimum 40 due Jan 5, paid Dec 31, late',pay(40,'31',L),[760,800,800,760,760],{plan:[200,0],minimums:[[D,5,40]]},pay(40,'07')],
['14 minimum 40 due Jan 5, 100 paid Dec 31, late',pay(100,'31',L),[760,800,800,700,700],{plan:[200,0],minimums:[[D,5,40]]},pay(40,'07')],
['15 the same on a card being paid down, 100 late',[{acct:B,date:'2026-12-31',from:s,amount:100,payee:'CAN TIRE MC',cat:'Credit Card Payment',notes:'card payment: Triangle Mastercard'},{acct:P,date:'2026-12-31',from:s,amount:-100,payee:'PAYMENT - THANK YOU',cat:'Credit Card Payment'}],[800,800,800,700,700],{plan:[200,0],minimums:[[P,12,40]]}],
['13 minimum 40 due Dec 30, paid Dec 30, late',pay(40,'30',L),[800,760,800,760,760],{plan:[200,0],minimums:[[D,30,40]]}],
];
(async()=>{await h.driver.ready;for(const [i,[n,rows,hand,o,more]] of T.entries()){if(i%process.argv[4]!=process.argv[3])continue;const g=await h.play([...rows,...(more||[])],o||free).catch(e=>({before:'ERR '+e.message.slice(0,80)}));const got=[g.before,g.running,g.finished,g.next,g.later];console.log((!hand?'?    ':JSON.stringify(got)===JSON.stringify(hand)?'ok   ':'WRONG'),n,'| hand',hand&&hand.join(' '),'| shown',got.map(x=>JSON.stringify(x)).join(' '));}h.driver.close();process.exit(0);})();
