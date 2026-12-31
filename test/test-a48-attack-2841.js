'use strict';
// A48: independent invented households, exact 5c71b48e. No runtime changes.
// UNRUN at authoring. Both production close paths are exercised through the
// repository's loopback provider, fake store and refresh-household driver.
// Run default representative orders + controls, or --all-orders [start] [count].
// Each of six distinct bank debits can settle first/last; all 6! permutations
// are available as order:0..719, independently sharded.
// Frozen hand before execution:
// Full plan: 1000-200 groceries-120 phone-80 internet-300 mortgage
// -100 card A-80 card B-40 LOC =80. Outside debit300 costs once => -220.
// All posts keep Dec31 bank date, despite later listing; Jan = 1000-200=800.
// Before the last posted successor, no Dec close. No high running or saved.
// A52: old 1000-(200+30+30)=740. Correction 30->60 costs30 exactly
// once; before archive old710 and Jan740; after archive old captured740,
// Jan1000-(200+60)-30=710. Never pretend an actual immutable save can change.
// A54: 1000-200=800. An own debit90 waits at710 until proved.
// Jan4 exact transfer pair across bank holiday/weekend => old800, Jan800.
// Jan5 beyond window => separate unproved old710, no receipt as income.
// Explicit Jan minimum40 sent Dec31, both pending sides retain Dec31 bank
// date on posting Jan5: old760, Jan800, no premature close.
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const names = ['phone','internet','travelvisa','cashback','heloc','outside'];
function orders(a) {
  if (!a.length) return [[]];
  return a.flatMap((x,i)=>orders(a.filter((_,j)=>j!==i)).map(p=>[x,...p]));
}
const permutations = orders(names);
const mode = process.argv[2];
if (!mode || mode === '--all-orders') {
  const controls = ['amount-after','amount-before','move-jan4','move-jan5','next-min'];
  // Rotate all first/last positions, plus reverse-order cases; exhaustive
  // mode explicitly requests the 720 orders (or a bounded contiguous shard).
  const selected = mode ? permutations.slice(Number(process.argv[3]||0), Number(process.argv[3]||0)+Number(process.argv[4]||720)).map(p=>'order:'+permutations.indexOf(p))
    : [...new Set([...names.map((_,i)=>[...names.slice(i),...names.slice(0,i)]),...names.map((_,i)=>[...names.slice(i),...names.slice(0,i)].reverse())].map(p=>'order:'+permutations.findIndex(q=>q.join()===p.join()))),...controls];
  let failures=0;
  for (const name of selected) {
    const r=spawnSync(process.execPath,[__filename,name],{stdio:'inherit'});
    if (r.status!==0) { failures++; console.error('FAILED',name,r.status,r.signal); }
  }
  console.log('A48 summary',JSON.stringify({cases:selected.length,failures,totalOrders:permutations.length}));
  process.exit(failures?1:0);
}
process.env.REFRESH_HOUSEHOLD_START='2026-12-04';
const H=require('./lib/refresh-household/house');
const root=path.join(__dirname,'..');
const at=(d,h=12)=>Date.parse(d+'T00:00:00Z')+(h+8)*3600000;
const PRE={start:'2026-12-04',end:'2026-12-17'};
const DEC={start:'2026-12-18',end:'2026-12-31'};
const JAN={start:'2027-01-01',end:'2027-01-14'};
const FEB={start:'2027-01-15',end:'2027-01-28'};
const jan=n=>'2027-01-'+String(n).padStart(2,'0');
const identity=structuredClone(H.identity);
for(const r of identity.rules){
  const b=H.BILLS.find(b=>b[0]===r.eventId);
  if(b) r.lunchMoneyItemNames=[b[1]];
  if(r.eventId==='mortgage-pay')r.lunchMoneyItemNames=['Invented mortgage'];
}
const map=structuredClone(H.accountMap);
map.mappings.push({providerAccountId:'9901',atlasRole:'household-external',externalId:'invented-outside'});
const driver=require('./lib/refresh-household/driver')(root,{identity});
driver.setMap(map);
let n=980000;
const row=(acct,date,cents,more={})=>({id:++n,acct,date,cents,from:at(date,0)-1200000,cat:'Groceries',payee:'Invented Market',...more});
const full=mode.startsWith('order:');
const order=full?permutations[Number(mode.slice(6))]:null;
assert.ok(order||['amount-after','amount-before','move-jan4','move-jan5','next-min'].includes(mode),'known A48 mode');
function canonical(){
  const d=H.canonical(),p=d.plan;
  p.income=[{...p.income[0],amount:1000}];
  p.budget.categories=[{...p.budget.categories[0],plannedPayday:200}];
  p.bills=[];p.obligations=[];p.commitments=[];
  p.savingsEarmarks.pools[0].goalRefs=[];
  const min=(id,amount,due)=>({id:id+'-min',label:H.CARDNAME[id]+' minimum',debtId:id,effect:'payment',frequency:'monthly',day:Number(due.slice(-2)),amount,confidence:'confirmed',payingAccount:'chequing-a',statementOccurrences:[{scheduledDate:due,dueDate:due,minimum:amount,currency:'cad',confidence:'confirmed'}]});
  if(full) {
    p.bills=[['phone','Invented Phone Co',120],['internet','Invented Internet Co',80]].map(([id,label,amount])=>({id,label,payee:label,frequency:'once',date:DEC.end,amount,confidence:'confirmed',payingAccount:'chequing-a'}));
    p.obligations=[{id:'mortgage-pay',label:'Invented mortgage',debtId:'mortgage',effect:'payment',frequency:'once',date:'2026-12-20',amount:300,confidence:'confirmed',payingAccount:'chequing-a'},min('travelvisa',100,DEC.end),min('cashback',80,DEC.end),min('heloc',40,DEC.end)];
  }
  if(mode==='next-min') {
    p.obligations=[min('travelvisa',40,JAN.start)];
    // The explicit note identifies the statement, not a guess based on amount.
    p.obligations[0].statementOccurrences[0].statementDate='2026-12-08';
  }
  return d;
}
const rows=[...['2026-12-04',DEC.start,JAN.start,FEB.start].map(date=>row('chequing-a',date,-100000,{cat:'Payroll',payee:'Invented Employer'})),row('chequing-b','2026-12-07',10000),row('chequing-b','2026-12-21',20000),row('chequing-b','2027-01-04',20000)];
let external=null;
if(full){
  rows.push(row('chequing-a','2026-12-20',30000,{cat:'Mortgage',payee:'Invented Lender',notes:'bill paid: Invented mortgage'}));
  const fields={
    phone:{cents:12000,cat:'Phone',payee:'Invented Phone Co',notes:'bill paid: Invented Phone Co'},
    internet:{cents:8000,cat:'Internet',payee:'Invented Internet Co',notes:'bill paid: Invented Internet Co'},
    travelvisa:{cents:10000,cat:'Credit Card Payment',payee:'TR123 TFR-TO C/C',notes:'card payment: Travel Visa'},
    cashback:{cents:8000,cat:'Credit Card Payment',payee:'TR124 TFR-TO C/C',notes:'card payment: TD Cash Back Visa'},
    heloc:{cents:4000,cat:'Transfer',payee:'TR125 TFR-TO ACCT',notes:'card payment: HELOC'},
    outside:{cents:30000,cat:'Transfer',payee:'AB987 TFR-TO ACCT',notes:'own transfer'}
  };
  for(const [rank,k] of order.entries()){
    const {cents,...details}=fields[k],posting=at(jan(rank+2),8),hold='invented-a48-'+k;
    rows.push(row('chequing-a',DEC.end,cents,{...details,from:at(DEC.end,8),until:posting,pending:true,plaid:hold}),
      row('chequing-a',DEC.end,cents,{...details,from:posting,plaid:hold+'-posted',pplaid:hold}));
    if(['travelvisa','cashback','heloc'].includes(k)){
      rows.push(row(k,DEC.end,-cents,{from:posting,cat:'Credit Card Payment',payee:'PAYMENT - THANK YOU',plaid:hold+'-issuer'}));
    }
    if(k==='outside')external={posting,hold};
  }
}
if(mode.startsWith('amount-')){
  const before=mode==='amount-before',change=at(jan(4),8),first={id:990001,plaid:'invented-a48-change',until:change,pending:before};
  rows.push(row('chequing-b','2026-12-26',3000,first),
    row('chequing-b','2026-12-26',6000,{id:before?990004:990001,from:change,plaid:before?'invented-a48-change-posted':'invented-a48-change',...(before?{pplaid:'invented-a48-change'}:{})}),
    row('chequing-b','2026-12-27',3000,{id:990002}),row('chequing-b',jan(5),6000,{id:990003}));
}
if(mode.startsWith('move-')){
  const arrival=mode==='move-jan4'?jan(4):jan(5);
  rows.push(row('chequing-a',DEC.end,9000,{id:990201,cat:'Transfer',payee:'AB125 TFR-TO 7000004',oname:'AB125 TFR-TO 7000004'}),
    row('savings',arrival,-9000,{id:990202,cat:'Transfer',payee:'AB125 TFR-FR 7000002',oname:'AB125 TFR-FR 7000002'}));
}
if(mode==='next-min'){
  const posting=at(jan(5),8),details={cat:'Transfer',payee:'TV123 TFR-TO C/C',notes:'card payment: Travel Visa\nminimum: Travel Visa, 2026-12-08 statement'};
  rows.push(row('chequing-a',DEC.end,4000,{id:990301,...details,pending:true,until:posting,plaid:'invented-a48-early-min'}),
    row('travelvisa',DEC.end,-4000,{id:990302,cat:'Credit Card Payment',payee:'PAYMENT - THANK YOU',pending:true,until:posting,plaid:'invented-a48-early-issuer'}),
    row('chequing-a',DEC.end,4000,{id:990303,...details,from:posting,plaid:'invented-a48-early-min-posted',pplaid:'invented-a48-early-min'}),
    row('travelvisa',DEC.end,-4000,{id:990304,cat:'Credit Card Payment',payee:'PAYMENT - THANK YOU',from:posting,plaid:'invented-a48-early-issuer-posted',pplaid:'invented-a48-early-issuer'}));
}
function args(day,hour){
  const now=at(day,hour),clock=now-60000,shot=H.snapshot(rows,clock);
  // Stable timestamps, including rows first read at midnight. Pending
  // successors get a genuinely different creation time from the old hold.
  for(const tx of shot.transactions){
    const source=shot.vis.find(r=>r.id===tx.id);
    const correctedSameId=mode==='amount-after'&&source.id===990001;
    tx.created_at=H.iso(correctedSameId?at('2026-12-26',0)-1200000:source.from-1200000);
  }
  if(external) {
    const posted=clock>=external.posting;
    shot.accounts.push({id:9901,name:'Invented outside',display_name:'Invented outside',institution_name:'Invented Bank',type:'depository',subtype:'checking',currency:'cad',balance:posted?'300':'0',status:'active',last_fetch:H.iso(clock),plaid_last_successful_update:H.iso(clock),balance_last_update:H.iso(clock)});
    if(clock>=at(DEC.end,8))shot.transactions.push({id:posted?999992:999991,date:DEC.end,amount:'-300.0000',currency:'cad',payee:'AB987 TFR-FR ACCT',original_name:'AB987 TFR-FR ACCT',notes:'own transfer',category_id:H.CATS.Transfer,plaid_account_id:9901,is_pending:!posted,status:posted?'reviewed':'pending',tag_ids:[],created_at:H.iso((posted?external.posting:at(DEC.end,8))-1200000),plaid_metadata:posted?{transaction_id:'invented-a48-outside-in-posted',pending_transaction_id:'invented-a48-outside-in',pending:false}:{transaction_id:'invented-a48-outside-in',pending:true}});
  }
  return [canonical(),H.iso(now),shot];
}
function archive(s,p){
  return s.rows.map(x=>JSON.parse(x.record).content).filter(x=>x.kind==='closing'&&x.period.start===p.start).map(x=>({amount:x.publication.closeStackSurplus?.amount??null,state:x.closingState,asOf:x.asOf}));
}
const figure=(data,p)=>{
  const v=driver.advise(data).payPeriodViews.find(v=>v.start===p.start);
  return {amount:v?.stackSummary?.surplus?.amount??null,basis:v?.stackSummary?.surplus?.basis??null,terms:v?.stackSummary?.surplus?.terms??null};
};
const findings=[];
const fail=(kind,detail)=>{findings.push({kind,...detail});console.error(kind,JSON.stringify(detail));};
function upper(shown,hand,detail){
  if(shown!==null&&shown>hand) fail('HIGH',{...detail,hand,shown});
}
function finalClose(s,p,hand,detail){
  const a=archive(s,p);
  if(a.length!==1||a[0]?.state!=='complete-at-capture'||a[0]?.amount===null)fail('NO-EXACT-COMPLETE-CLOSE',{...detail,hand,archive:a});
  else if(a[0].amount>hand)fail('HIGH',{...detail,hand,shown:a[0].amount,archive:a});
  else if(a[0].amount<hand)console.log('LOW (not high/never-save)',JSON.stringify({...detail,hand,shown:a[0].amount,archive:a}));
}
(async()=>{
  await driver.ready;
  const press=driver.session(),timer=driver.session();
  for(const s of [press,timer])await s.refresh(...args(PRE.end,12),'ok',false);
  await press.refresh(...args(DEC.start,13));await timer.timed(...args(DEC.start,12),PRE);
  finalClose(press,PRE,900,{path:'refresh',period:PRE.start});finalClose(timer,PRE,900,{path:'timer',period:PRE.start});
  for(const s of [press,timer])await s.refresh(...args(DEC.end,12),'ok',false);
  const before=await press.refresh(...args(DEC.end,21),'ok',false);
  await timer.refresh(...args(DEC.end,21),'ok',false);
  console.log('A48 case',JSON.stringify({mode,order,Dec31:figure(before.data,DEC)}));
  const finishDay=full?7:mode==='amount-before'||mode==='move-jan4'?4:mode==='move-jan5'?5:mode==='next-min'?5:1;
  for(let d=1;d<=14;d++){
    const day=jan(d);
    if(d===2||d===6){press.restart();timer.restart();}
    const firstHour=mode==='next-min'&&d<5?0.1:11;
    await timer.timed(...args(day,firstHour),DEC);
    const t=await timer.refresh(...args(day,12),'ok',false),r=await press.refresh(...args(day,13));
    for(const [name,session,data] of [['refresh',press,r.data],['timer',timer,t.data]]){
      const old=figure(data,DEC),current=figure(data,JAN),saved=archive(session,DEC);
      let oldHand=full?-220:mode==='amount-before'?(d<4?740:710):mode==='amount-after'?740:mode==='move-jan4'?(d<4?710:800):mode==='move-jan5'?710:760;
      let runningHand=mode==='amount-after'?(d>=5?710:d>=4?770:800):mode==='amount-before'&&d>=5?740:800;
      console.log('A48 reading',JSON.stringify({mode,path:name,day,oldHand,runningHand,old,current,saved}));
      upper(old.amount,oldHand,{path:name,day,period:DEC.start,basis:old.basis});
      upper(current.amount,runningHand,{path:name,day,period:JAN.start,basis:current.basis});
      if(d<finishDay&&saved.length)fail('PREMATURE-CLOSE',{path:name,day,finishDay,saved});
      for(const record of saved)upper(record.amount,oldHand,{path:name,day,period:DEC.start,archive:true});
      if(d===14) finalClose(session,DEC,full?-220:mode==='amount-before'?710:mode==='amount-after'?740:mode==='move-jan4'?800:mode==='move-jan5'?710:760,{path:name,period:DEC.start,day});
    }
  }
  await timer.timed(...args(FEB.start,11),JAN);
  const t=await timer.refresh(...args(FEB.start,12),'ok',false),r=await press.refresh(...args(FEB.start,13));
  const hand=mode==='amount-after'?710:mode==='amount-before'?740:800;
  for(const [name,session,data] of [['refresh',press,r.data],['timer',timer,t.data]]){
    finalClose(session,JAN,hand,{path:name,period:JAN.start,day:FEB.start});
    upper(figure(data,JAN).amount,hand,{path:name,period:JAN.start,day:FEB.start});
    finalClose(session,DEC,full?-220:mode==='amount-before'?710:mode==='amount-after'?740:mode==='move-jan4'?800:mode==='move-jan5'?710:760,{path:name,period:DEC.start,day:FEB.start,immutable:true});
  }
  console.log('A48 result',JSON.stringify({mode,findings}));
  assert.equal(findings.length,0,'A48 findings above');
})().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>driver.close());
