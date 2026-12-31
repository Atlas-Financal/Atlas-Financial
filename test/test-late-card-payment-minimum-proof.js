'use strict';
// A47 proof boundary. All amounts invented. No household files.
// Focused seam checks use the actual waterfall function with a tiny
// synthetic observation/allocator witness; the real refresh, page and both
// savers follow below. The seam never fabricates an accepted archive in
// the end-to-end cases.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const file = path.join(__dirname, '..', 'public', 'forecast-period-waterfall.js');
const source = fs.readFileSync(file, 'utf8');
const anchor = '  return {\n    payrollInPaydayOpening,';
assert.equal(source.split(anchor).length, 2, 'one internal test seam');
const moduleBox = { exports: {} };
vm.runInNewContext(source.replace(anchor,'  return {\n    lateListedCents,\n    payrollInPaydayOpening,'), { module: moduleBox, require }, { filename: file });

const period = { start: '2026-12-18', end: '2026-12-31' };
const window = { start: '2027-01-01', end: '2027-01-14' };
const readAt = '2027-01-01T09:00:00Z';
const after = '2027-01-02T16:00:00Z';
const occurrence = { obligationId: 'cashback-min', scheduledDate: '2026-12-30', amount: 40 };
const card = 'cashback';
const plan = { obligations: [{ id: occurrence.obligationId, debtId: card }] };
const terms = { periodIncome: 1000, assignedBills: 40, householdBudgetHold: 200 };
const publication = { closeStackSurplus:{ amount:800, basis:'period-formula' }, balanceAfterDeductions:800,
  budgetCloseReadAt:readAt, predictedEndingBalanceTerms:terms,
  bills:[{id:occurrence.obligationId,date:occurrence.scheduledDate,status:'PAID',settlement:'represented',actual:40,planned:40}] };
const ended = () => ({ balanceAfterDeductions:760, predictedEndingBalanceTerms:terms });
const history = [{content:{kind:'closing',period,publication}}];
const cents = x=>Math.round(Number(x||0)*100);
const posted = { pending:false, savingsPostingEvidence:'posted', currency:'cad' };
const pair = (ref,date,payer,reason,firstListedAt) => [
  {...posted, id:ref, coverageRef:ref, date, amount:40, accountRole:payer==='savings'?'household-reserve':'household-cash',
    atlasAccountId:payer, owner:{cardId:card,trust:'calculated',...(reason?{reason}:{})}, firstListedAt},
  {...posted,id:ref+'-issuer',coverageRef:ref+'-issuer',date,amount:-40,accountRole:'revolving-credit',atlasAccountId:card}
];
function calculate({two=false,valid=true,earlyReason=false,lateReason=false,lateProof=true,duplicate=false}={}) {
  const earlier=pair('old','2026-12-28','savings',earlyReason?'invented-unconfirmed':null);
  const unrelated=pair('other','2026-12-20','savings');
  const late=pair('late','2026-12-30','chequing-a',lateReason?'invented-unconfirmed':null,after);
  const rows=[...(two?unrelated:[]),...earlier,...late];
  const packet={transactions:rows,representedActuals:[]};
  const coverage={status:'ready',payments:[{id:'display-payment',status:'reconciled',date:late[0].date,amount:40,minimumOccurrences:[occurrence]}]};
  const allocations=new Map(rows.filter(row=>row.amount<0).map(row=>[row.coverageRef,{status:'reconciled',kind:'payment'}]));
  allocations.payerRefFor=ref=>ref.endsWith('-issuer')?ref.slice(0,-7):undefined;
  const reconciliation=(input,opts)=>{
    const historical=!input.some(row=>row.coverageRef==='late');
    const debit=(ref,owns)=>[ref,{account:card,minimumParts:owns?[occurrence]:[]}];
    return opts.closeFunding
      ? {publication:{status:'ready'},closeDebits:new Map(historical?[debit('old',valid),...(two?[debit('other',duplicate)]:[])]:[debit('late',lateProof)])}
      : {paymentAllocations:allocations};
  };
  const {lateListedCents}=moduleBox.exports({
    BILLS_ACCOUNT_ID:'chequing-a',currentPeriodActualsPacket:()=>packet, payingSidePayment:row=>row.owner,
    addDays:()=>window.start,savingsCents:cents,paydayTransferSurplus:()=>null,
    periodCardCreditByPeriod:new WeakMap(),householdCashLocationId:row=>row.accountRole==='revolving-credit'?null:row.atlasAccountId,
    CardPeriodMovement:{payerCoverageRefOf:row=>row.coverageRef},reconcileCardPurchases:reconciliation
  });
  return lateListedCents(coverage,window,plan,'2027-01-05',{periodHistory:history},ended).cents;
}
const shapes=[
  ['actual prior minimum and exact late pair',{},4000],
  ['same amount Savings leg without prior minimum proof',{valid:false},0],
  ['two equal Savings legs, only one really settled the minimum',{two:true},4000],
  ['earlier payment has unresolved provenance',{earlyReason:true},0],
  ['late payment has unresolved provenance',{lateReason:true},0],
  ['late payer does not actually own minimum',{lateProof:false},0],
  ['two competing prior minimum owners',{two:true,duplicate:true},0]
];
const errors=[];
for (const [name,opts,hand] of shapes){
  const got=calculate(opts);
  console.log('A47 seam',name,JSON.stringify({hand,got}));
  if(got!==hand)errors.push(name+': expected '+hand+', got '+got);
}
if (process.argv.includes('--seam-only')){
  assert.deepEqual(errors,[]); process.exit(0);
}
const h=require('./lib/late-card-payment/household');
const late={from:'2027-01-02'},due={minimums:[[h.CARD,30,40]]};
const before=h.pay(h.CARD,40,'2026-12-28',{}, {from:h.SAVINGS});
const other=h.pay(h.CARD,40,'2026-12-20',{}, {from:h.SAVINGS});
const bills=h.pay(h.CARD,40,'2026-12-30',late);
const savings=h.pay(h.CARD,40,'2026-12-30',late,{from:h.SAVINGS});
const rows=[
  ['one real Savings minimum then late Bills', [...before,...bills], [800,800,760,760,[800,800]]],
  ['two equal earlier Savings, one real minimum, late Bills', [...other,...before,...bills], [800,800,760,760,[800,800]]],
  ['late extra Savings does not cost income', [...before,...savings], [800,800,800,800,[800,800]]],
  // Genuine December archive: 1000 - 200 = 800, its 40 minimum was paid from
  // Savings. A later regular-price edit cannot reduce or raise the 40 Bills
  // debit that the bank first lists Jan 2. January must keep 760, not 800.
  ...[20,60,40].map(amount => ['December minimum 40, regular plan after save '+amount, [...before,...bills], [800,800,760,760,[800,800]],
    { minimumsAfterSave:[[h.CARD,30,amount]] }])
];
(async()=>{
  await h.driver.ready;
  for(const [name,transactions,hand,options] of rows){
    const result=await h.play(transactions,{...due,...options});
    const got=[result.ending,result.ended,result.running,result.finished,result.after];
    console.log('A47 real refresh/two savers',name,JSON.stringify({hand,got,arrival:result.arrived}));
    if(JSON.stringify(got)!==JSON.stringify(hand)||result.arrived!==hand[2])errors.push(name+': '+JSON.stringify(got));
  }
  assert.deepEqual(errors,[]);
})().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>h.driver.close());

