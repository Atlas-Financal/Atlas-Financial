'use strict';
// Four invented Sunny shapes, requested in mailbox. Each is played through
// the refresh and timer savers and reopened, not the arithmetic-only oracle.
// Hand and old-main snapshots remain distinct: a known old-main gap is not
// declared right merely because the candidate preserved it.
const assert=require('node:assert/strict'), h=require('./household.js');
const {D,C,NOTE_D}=h.cards;
const figures=text=>text.split(' / ').map(Number), BILL='chequing-a', SAVINGS='savings';
const buy=(acct,date,amount,payee='Invented Market',cat='Groceries')=>({acct,date,amount,payee,cat});
const paid=(account,date,amount,notes=NOTE_D,receipt=true)=>[
  {acct:account,date,amount,payee:'TV123 TFR-TO C/C',cat:'Transfer',...(notes?{notes}:{})},
  ...(receipt?[{acct:D,date,amount:-amount,payee:'PAYMENT - THANK YOU',cat:'Transfer'}]:[])];
const opts=(extra={})=>({plan:[200,0],...extra});
const scheduledBill=amount=>({id:'stream',label:'Invented Streaming',payee:'Invented Streaming',day:19,frequency:'monthly',confidence:'confirmed',payingAccount:D,amount});
const cases=[];
const add=(shape,name,rows,options,hand,main,expected=hand,incumbentGap=false)=>cases.push({shape,name,rows,options,hand,main,expected,incumbentGap});
// 1. An expected card bill never appeared. Its own period reserves it;
// that expectation must not become actual principal on a later card list.
for(const amount of [40,18])add(1,'unposted expected bill '+amount,paid(BILL,'2026-12-28',40),opts({minimums:[[D,30,40]],bills:[scheduledBill(amount)]}),
  figures('800 / 760 / 760 / 800 / 800'),figures(amount===40?'800 / 720 / 720 / 800 / 800':'800 / 742 / 742 / 800 / 800'));
add(1,'posted exact bill control',[buy(D,'2026-12-19',40,'Invented Streaming','Phone'),...paid(BILL,'2026-12-28',40)],opts({minimums:[[D,30,40]],bills:[scheduledBill(40)]}),
  figures('800 / 760 / 760 / 800 / 800'),figures('800 / 760 / 720 / 800 / 800'));
// 2. The same earlier purchase with and without a qualified earlier close.
const old=buy(D,'2026-12-10',80),oldPay=paid(BILL,'2026-12-20',80);
oldPay[0].payee='TV321 TFR-TO C/C';
add(2,'exact earlier close',[old,...oldPay],opts(),figures('720 / 800 / 800 / 800 / 800'),figures('720 / 800 / 800 / 800 / 800'));
const heldPrior=['not saved','not saved',680]; // an archive that never knew the period gets no provisional record (live, #2796)
for(const [name,prior,options] of [['unpaid other card blocks prior',old,opts({minimums:[[C,15,40]]})],['later listed prior purchase',{...old,from:'2026-12-20'},opts({minimums:[[C,15,40]]})]])
  add(2,name,[prior,...oldPay],options,[heldPrior,720,720,800,800],[heldPrior,800,800,800,800],
    // The 40 of card C, due Dec 15, was never paid and its period is not saved: it goes on, 800 - 40 while the next one runs (RULE.md 7).
    [heldPrior,760,800,800,800],true);
// 3. Equal debits and a single receipt, due three or four days later.
const ambiguous=[...paid(BILL,'2026-12-27',50,NOTE_D+' (by amount)',false),...paid(BILL,'2026-12-27',50,null,true)];
for(const due of [30,31])add(3,'one receipt, minimum due Dec '+due,ambiguous,opts({minimums:[[D,due,50]]}),
  // Whichever of the two it was, the card's own receipt of 50 proves that its minimum of 50 is met (#2554). 100 left Bills and come off once:
  // 800 - 100 = 700, and the next period holds nothing. It was 650 and 750: the 50 held as well, in both periods.
  [800,700,700,800,800],[800,700,[750,'not saved','no figure',750],800,800],undefined,true);
// 4. A proved later minimum against the same card's already-counted debt.
// The Savings payment precedes the actual statement cutoff and does not
// take its forthcoming minimum off. Named Bills after it still may.
const statement=opts({minimums:[[D,5,40]],statementCloseDay:24});
const before=[...paid(BILL,'2026-12-07',40),buy(D,'2026-12-19',60),...paid(SAVINGS,'2026-12-22',60)];
add(4,'paired generic Bills after statement',[...before,...paid(BILL,'2026-12-29',60)],statement,figures('760 / 740 / 740 / 800 / 800'),figures('760 / 740 / 740 / 800 / 800'));
add(4,'no later Bills proof',before,statement,[760,740,740,760,[760,'not saved','not saved']],[760,740,740,760,[760,'not saved','not saved']]);
add(4,'explicit later statement purpose',[...before,...paid(BILL,'2026-12-29',60,NOTE_D+'\nminimum: '+NOTE_D.slice(14)+', 2026-12-24 statement')],statement,
  figures('760 / 700 / 700 / 800 / 800'),figures('760 / 700 / 700 / 800 / 800'));
add(4,'unnamed without issuer proof',[...before,...paid(BILL,'2026-12-29',60,null,false)],statement,
  [760,680,680,760,[760,'not saved','not saved']],[760,680,680,760,[760,'not saved','not saved']]);
// 5. Old charged interest is already deducted; only 224 of the later
// 370 is new after a prior 100 payment against 246. Both savers.
const interest=buy(D,'2026-12-10',246,'INTEREST CHARGES','Fees');
const interestOpts=opts({minimums:[[D,30,370]],readHistory:true});
const priorInterest=[interest,...paid(BILL,'2026-12-11',100)];
add(5,'proved earlier interest', [...priorInterest,...paid(BILL,'2026-12-29',370)],interestOpts,
  figures('554 / 576 / 576 / 800 / 800'),figures('454 / 530 / 530 / 800 / 800'));
add(5,'late listed earlier interest', [{...interest,from:'2026-12-20'},...paid(BILL,'2026-12-11',100),...paid(BILL,'2026-12-29',370)],interestOpts,
  // 100 + 370 left for the card = 470 off in all: 100 in the saved period, 370 here. 530 would lose 100.
  figures('700 / 430 / 430 / 800 / 800'),figures('700 / 530 / 530 / 800 / 800'));
add(5,'unpaired later interest repayment', [...priorInterest,...paid(BILL,'2026-12-29',370,NOTE_D,false)],interestOpts,
  figures('554 / 530 / 530 / 800 / 800'),figures('454 / 530 / 530 / 800 / 800'));
add(5,'no prior interest',paid(BILL,'2026-12-29',370),interestOpts,
  figures('800 / 430 / 430 / 800 / 800'),figures('800 / 430 / 430 / 800 / 800'));
// 6. An unqualified prior period is not a proved counted overlap for Weekly.
add(6,'Weekly minimum beside withheld earlier close',[old,...paid('chequing-b','2026-12-28',40)],
  opts({minimums:[[C,15,40],[D,30,40]]}),[heldPrior,720,760,800,800],[heldPrior,760,760,800,800]); // 800 - 40 paid - the 40 of card C that nobody paid; finished it holds nothing: 760
// Pure walk bench: the matcher's explicit zero settlement is different from
// no answer; the goal's gross payer is not issuer minimum proof. S25's
// positive control has exact same-card occurrence proof.
function proveProofBoundaries(){
  const walk=require('../../../public/forecast-card-rule')({savingsCents:v=>Math.round(Number(v)*100)}).walkCards;
  const period={start:'2026-12-18',end:'2026-12-31',charges:[],uncounted:[],goals:[],returns:[],payments:[]};
  const min={card:'invented-card',row:'min',obligationId:'min',scheduled:'2026-12-30',due:'2026-12-30',close:'2026-12-08',cents:6000,planned:true};
  const payer={id:'invented-payer',card:min.card,date:'2026-12-27',cents:4000,plainNote:true,pairedPosted:true,directPurpose:true};
  const result=p=>{const r=walk([p],[min])[0];return [r.off,r.held]};
  assert.deepEqual(result({...period,payments:[{...payer,exactMinimumParts:[]}]}),[4000,6000]);
  const goal={...period,goals:[{card:min.card,cents:10000}],payments:[{...payer,cents:10000,savings:true}]};
  assert.deepEqual(result(goal),[0,6000]);
  assert.deepEqual(result({...goal,payments:[{...goal.payments[0],savingsMinimumParts:[{obligationId:min.obligationId,scheduledDate:min.scheduled,cents:6000}]}]}),[0,0]);
  console.log('Sunny proof boundaries: explicit zero keeps its minimum, goal requires exact issuer proof; paired positive control passes');
}
module.exports=cases;
if(require.main===module)(async()=>{
  proveProofBoundaries();
  await h.driver.ready;
  const only=process.argv[2],diffs=[];
  for(const c of cases){if(only&&!String(c.shape).includes(only))continue;
    const v=await h.play(c.rows,c.options),got=[v.before,v.running,v.finished,v.next,v.later];
    console.log(JSON.stringify({shape:c.shape,name:c.name,hand:c.hand,main:c.main,shown:got,incumbentGap:c.incumbentGap}));
    try{assert.deepEqual(got,c.expected);}catch(error){diffs.push(c.name);}
  }
  h.driver.close();
  assert.deepEqual(diffs,[],'Replayed both saver paths changed from the recorded comparison');
  console.log('Sunny reproduction: both saver paths and incumbent gaps reported, not a correctness assertion for incumbent gaps');
  process.exit(0);
})().catch(error=>{console.error(error);h.driver.close();process.exit(1)});
