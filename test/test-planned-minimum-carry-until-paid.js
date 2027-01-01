'use strict';
// OWNER DECISION ALTERNATIVE ONLY: a proved unpaid planned minimum stays held until paid; no closed period is rewritten.
// Each period has 1000 income, 200 grocery spending and plan, no other bill.
// The original unpaid close is still held by the existing save gate if no tracked pending debit proves absence.
// Four-period hand table, [running, finished and saved] per period:
// A unpaid Dec30 amount40: 760/800, 760/800, 760/800, 760/800.
// B 40 paid Jan20: 760/800, 760/800, 760/760, 800/800.
// C 15 paid Jan20, 25 Feb2: 760/800, 760/800, 760/785, 775/775.
// D 15 paid Dec30, 25 Jan20: 760/785, 775/800, 775/775, 800/800. Origin's save still held.
// F a pending payer vanishes Dec31, five delivered days then permits origin save: 760/800 in all four.
// E a new same-family billed statement for 60 due Jan20 supersedes old 40; one Jan20 debit60:
// 760/held, 800/800, 740/740, 800/800. Existing statement supersession wins from close Jan8; new statement includes old, never 100.
const assert=require('node:assert/strict'), h=require('./lib/cards-one-rule/household');
const {D:CARD,NOTE_D}=h.cards;
const periods=[
 {start:'2026-12-18',end:'2026-12-31',next:'2027-01-01',after:'2027-01-07'},
 {start:'2027-01-01',end:'2027-01-14',next:'2027-01-15',after:'2027-01-21'},
 {start:'2027-01-15',end:'2027-01-28',next:'2027-01-29',after:'2027-02-04'},
 {start:'2027-01-29',end:'2027-02-11',next:'2027-02-12',after:'2027-02-18'}
];
const money=(acct,date,amount,more)=>({acct,date,amount,...more});
const pay=(date,amount)=>[
 money('chequing-a',date,amount,{payee:'TV123 TFR-TO C/C',cat:'Transfer',notes:NOTE_D}),
 money(CARD,date,-amount,{payee:'PAYMENT - THANK YOU',cat:'Transfer'})
];
const options={plan:[200,0],minimums:[[CARD,30,40]],statementCloseDay:8};
function canonical(change=false) {
 const x=h.household(options), min=x.plan.obligations[0]; 
 Object.assign(min,{frequency:'once',date:'2026-12-30'});
 delete min.day;delete min.firstDue;
 if(change) x.plan.obligations.push({...min,id:'continuing-min',continuesRow:min.id,date:'2027-01-20',amount:60,statementOccurrences:[{scheduledDate:'2027-01-20',dueDate:'2027-01-20',minimum:60,currency:'cad',confidence:'confirmed',dateConfidence:'confirmed'}]});
 return x;
}
const food=[...h.FOOD,...['2027-01-18','2027-02-01','2027-02-15'].map(date=>money('chequing-b',date,200,{payee:'Invented Grocer',cat:'Groceries'}))];
const salary=[...h.PAYS,...['2027-01-29','2027-02-12'].map(date=>money('chequing-a',date,-1000,{payee:'Invented Employer',cat:'Payroll'}))];
const before={start:'2026-12-04',end:'2026-12-17'};
const examples=[
 ['A unpaid',[],false,[760,'not saved',760,800,760,800,760,800]],
 ['B late full',pay('2027-01-20',40),false,[760,'not saved',760,800,760,760,800,800]],
 ['C late partial then rest',[...pay('2027-01-20',15),...pay('2027-02-02',25)],false,[760,'not saved',760,800,760,785,775,775]],
 ['D early partial then rest',[...pay('2026-12-30',15),...pay('2027-01-20',25)],false,[760,'not saved',775,800,775,775,800,800]],
 ['E new statement',pay('2027-01-20',60),true,[760,'not saved',800,800,740,740,800,800]],
 ['F vanished pending',[money('chequing-a','2026-12-30',40,{payee:'TV123 TFR-TO C/C',cat:'Transfer',notes:NOTE_D,pending:true,until:'2027-01-01'})],false,[760,800,760,800,760,800,760,800]]
];
const view=(s,p)=>h.surplus(s.data,p.start);
async function play(extra,change){
 const rows=[...salary,...food,...extra], step=(date,hour)=>[canonical(change),h.at(date,hour).toISOString(),h.snapshot(rows,date,hour,options)];
 const pressed=h.driver.session(),timed=h.driver.session(),both=[pressed,timed],figures=[],savedBefore=new Map();let immutable=true;
 for(const s of both)await s.refresh(...step(before.end,12),'ok',false);
 await pressed.refresh(...step(periods[0].start,12));await timed.timed(...step(periods[0].start,12),before);
 for(const [i,p] of periods.entries()){
   const running=[];
   for(const s of both){
     const r=await s.refresh(...step(p.end,12),'ok',false);
     running.push(view(r,p));
   }
   // Restart both readers just before the third close, then allow the usual wait.
   if(i===2)for(const s of both)s.restart();
   await pressed.refresh(...step(p.next,12));await timed.timed(...step(p.next,12),p);
   if(!h.closes(pressed,p).every(Number.isFinite)||!h.closes(timed,p).every(Number.isFinite)){
     const start=new Date(p.next+'T00:00:00Z'), end=new Date(p.after+'T00:00:00Z');
     for(let ms=+start+86400000; ms<=+end; ms+=86400000){
       const date=new Date(ms).toISOString().slice(0,10);
       if(extra.some(r=>r.pending) && i===0 || date===p.after){
         await pressed.refresh(...step(date,12));await timed.refresh(...step(date,12),'ok',false);
         await timed.timed(...step(date,13),p);
       }
     }
   }
   for(const s of both)for(const entry of s.rows){
     const k=(s===pressed?'r':'t')+entry.sequence, got=entry.record;
     if(savedBefore.has(k)&&savedBefore.get(k)!==got)immutable=false;savedBefore.set(k,got);
   }
   const save=[...h.closes(pressed,p),...h.closes(timed,p)];
   for(const s of both) { const own=s.rows.map(e=>JSON.parse(e.record).content).filter(c=>c.kind==='closing'&&c.period.start===p.start);
     assert.ok(own.length<=1,'no duplicate close'); if(own.length) assert.equal(own[0].closingState,'complete-at-capture','only complete close'); }
   figures.push(running.every(x=>x===running[0])?running[0]:running,save.every(x=>x===save[0])?save[0]:save);
   console.log('period',p.start,'running',running.join('/'),'saved',JSON.stringify(save));
 }
 return {figures,immutable};
}
(async()=>{await h.driver.ready;const bad=[];for(const [name,rows,change,expected] of examples){if(process.argv[2]&&!name.startsWith(process.argv[2]))continue;console.log('CASE',name,'hand',expected.join('/'));const got=await play(rows,change).catch(e=>({error:e.message}));console.log(JSON.stringify({name,expected,...got}));if(!got.immutable||JSON.stringify(got.figures)!==JSON.stringify(expected))bad.push(name);}h.driver.close();assert.deepEqual(bad,[]);process.exit(0)})().catch(e=>{console.error(e);h.driver.close();process.exit(1)})
