'use strict';
// Invented household, independent hand arithmetic fixed before running:
// salary 1000, groceries planned/spent 200, same shop purchases 67+179=246,
// Bills pays 100 toward those purchases. A pending return isn't money back:
// Budget 446, Credit extra 0 => 554 (running and finished page).
// Once both returns post and are proved, Budget 200, Credit extra 100 => 700.
// If Bills' 100 was reversed, no repayment survives: pending 554, posted 800.
// Before/next 800. No save while a pending credit remains on the old period.
const assert=require('node:assert/strict');
const h=require('./lib/cards-one-rule/household');
const {C}=h.cards, B='chequing-a';
const target={start:'2026-12-18',end:'2026-12-31'};
const purchase=(amount,date)=>({acct:C,date,amount,payee:'Invented Store',cat:'Groceries'});
const purchases=[purchase(67,'20'),purchase(179,'21')];
const pay=amount=>[{acct:B,date:'28',amount,payee:'TV123 TFR-TO C/C',cat:'Transfer',notes:'card payment: '+C},{acct:C,date:'28',amount:-amount,payee:'PAYMENT - THANK YOU',cat:'Transfer'}];
const payment=pay(100);
const reversed=[{acct:C,date:'30',amount:100,payee:'PAYMENT REVERSAL',cat:'Transfer'},{acct:B,date:'30',amount:-100,payee:'MBNA PAYMENT REVERSAL',cat:'Transfer'}];
const returns=(payee='Invented Store',cat='Groceries')=>[67,179].flatMap((n,i)=>[
 {id:9001+i,acct:C,date:'31',amount:-n,payee,cat,pending:true,until:'2027-01-02'},
 {id:9001+i,acct:C,date:'31',amount:-n,payee,cat,pending:false,from:'2027-01-02',created:'2026-12-31'}
]);
const steps=(rows,day,hour,min)=>[h.household({plan:[200,0],minimums:min?[[C,31,min]]:[]}),h.at(day,hour).toISOString(),h.snapshot([...h.PAYS,...h.FOOD,...rows],day,hour)];
const old=data=>h.surplus(data,target.start);
const archived=s=>h.closes(s,target);
async function play(name,rows,{restart=false,cold=false,pending=554,posted=700,min=0,running=554}={}){
 const pressed=h.driver.session(), timer=h.driver.session();
 for(const s of [pressed,timer]){
  if(!cold){
   await s.refresh(...steps(rows,'2026-12-17',12,min),'ok',false);
   const run=await s.refresh(...steps(rows,'2026-12-31',12,min),'ok',false);
   assert.equal(old(run.data),running,name+' running');
   if(restart)s.restart();
  }
 }
 const close=await pressed.refresh(...steps(rows,'2027-01-01',1,min));
 const t0=await timer.timed(...steps(rows,'2027-01-01',1,min),target);
 const a0=archived(pressed),b0=archived(timer);
 const shown=old(close.data);
 console.log(name,'pending',shown,'saves',a0,b0,t0);
 if(pending!==undefined)assert.equal(shown,pending,name+' pending finished');
 assert.deepEqual(a0,['not saved'],name+' pressed pending remains open');
 assert.deepEqual(b0,['not saved'],name+' timed pending remains open');
 if(restart){pressed.restart();timer.restart();}
 const a=await pressed.refresh(...steps(rows,'2027-01-02',13,min));
 const b=await timer.timed(...steps(rows,'2027-01-02',13,min),target);
 const tired=await timer.refresh(...steps(rows,'2027-01-02',14,min),'ok',false);
 console.log(name,'posted',old(a.data),archived(pressed),old(tired.data),archived(timer),b);
 if(posted!==null){
  assert.equal(old(a.data),posted,name+' posted finished');
  if(cold && archived(pressed)[0]==='not saved'){
   const later=await pressed.refresh(...steps(rows,'2027-01-03',13,min));
   console.log(name,'posted later',old(later.data),archived(pressed));
   assert.equal(old(later.data),posted,name+' cold later page');
  }
  // A first-ever reading after period end lacks the pressed saver's
  // predecessor witness. It may show the conservative page, not save it.
  assert.deepEqual(archived(pressed),cold?['not saved']:[posted],name+' posted pressed capture');
  assert.deepEqual(archived(timer),[posted],name+' posted timer saved');
 }
}
(async()=>{await h.driver.ready;
 // Minimum 100 is already met by the same 100 payment. It is not a
 // second deduction. For 300 paid incl minimum 40, only the extra 54
 // exceeds the gross purchases; the correct pending figure is 500.
 await play('minimum paid once',[...purchases,...payment,...returns()],{min:100});
 await play('extra with minimum',[...purchases,...pay(300),...returns()],{min:40,running:500,pending:500,posted:500});
 await play('warm same shop',[...purchases,...payment,...returns()]);
 await play('restart same shop',[...purchases,...payment,...returns()],{restart:true});
 await play('cold same shop',[...purchases,...payment,...returns()],{cold:true});
 await play('wrong category',[...purchases,...payment,...returns('Invented Store','Restaurants')],{pending:null,posted:554});
 await play('returned payment',[...purchases,...payment,...reversed,...returns()],{posted:800});
 h.driver.close();console.log('PASS pending shop returns, actual refresh and both savers');process.exit(0);
})().catch(e=>{console.error(e);h.driver.close();process.exit(1)});
