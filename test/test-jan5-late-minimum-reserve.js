'use strict';
// Invented hand: 2,000 old pay − 200 old actual groceries − 120/80
// bills − 300 posted mortgage − 290/50 credit minimums = 960 (940 with the two excess payments).
// Explicit LOC payment300 has 10 excess over the old reserve290. Before save
// a still-listed debit holds exactly once; only unproved vanished overlap
// with this full plan can make old display a dash. No current-row dash.
const assert=require('node:assert/strict'),path=require('node:path');
process.env.REFRESH_HOUSEHOLD_START='2026-12-04';
const root=path.join(__dirname,'..'),H=require(root+'/test/lib/refresh-household/house'),at=(d,h)=>Date.parse(d+'T00:00:00Z')+(h+8)*3600000;
const modes=['linked','unlinked'];
if(!process.argv[2]){for(const mode of modes){const run=require('node:child_process').spawnSync(process.execPath,[__filename,mode],{stdio:'inherit'});if(run.status!==0)process.exit(run.status||1);}process.exit(0);}
const mode=process.argv[2];assert.ok(modes.includes(mode));
const ordinary=false,linked=mode==='linked',newPosting=true;
const identity=structuredClone(H.identity);
for (const r of identity.rules){const b=H.BILLS.find(b=>b[0]===r.eventId);if(b)r.lunchMoneyItemNames=[b[1]];if(r.eventId==='mortgage-pay')r.lunchMoneyItemNames=['Invented mortgage'];}
identity.rules.find(r=>r.eventId==='internet').lunchMoneyRecurringIds=['7001'];
const map=structuredClone(H.accountMap);
map.mappings.push({providerAccountId:'9901',atlasRole:'household-external',externalId:'invented-outside'});
const driver=require(root+'/test/lib/refresh-household/driver')(root,{identity});driver.setMap(map);
const B={start:'2026-12-04',end:'2026-12-17'},P={start:'2026-12-18',end:'2026-12-31'};
const D=P.end,J='2027-01-05',vanish=ordinary?at(D,10):at(J,0),posting=ordinary?at(D,10):at(J,16),postedDate=ordinary?D:J;
function canonical(){const d=H.canonical(),p=d.plan;
 p.income=[{...p.income[0],amount:2000}];p.budget.categories=p.budget.categories.slice(0,1).map(r=>({...r,plannedPayday:200}));
 p.bills=[['phone','Invented Phone Co',120],['internet','Invented Internet Co',80]].map(([id,name,amount])=>({id,label:name,payee:name,...(id==='phone'?{frequency:'once',date:'2026-12-20'}:{frequency:'monthly',day:31,anchor:D}),amount,confidence:'confirmed',payingAccount:'chequing-a'}));
 p.obligations=[{id:'mortgage-pay',label:'Invented mortgage',debtId:'mortgage',effect:'payment',frequency:'once',date:'2026-12-20',amount:300,confidence:'confirmed',payingAccount:'chequing-a'},
 ...[['heloc','HELOC',290],['travelvisa','Travel Visa',50]].map(([debtId,label,amount])=>({id:debtId+'-min',label:label+' minimum',debtId,effect:'payment',frequency:'monthly',day:31,amount,confidence:'confirmed',payingAccount:'chequing-a',statementOccurrences:[{scheduledDate:D,dueDate:D,minimum:amount,currency:'cad',confidence:'confirmed'}]}))];
 p.commitments=[];p.obligations=p.obligations;return d;
}
let n=950000;function row(acct,date,cents,more={}){return {id:++n,acct,date,cents,from:at(date,7),cat:'Groceries',payee:'Invented Grocer',...more};}
const rows=[...['2026-12-04','2026-12-18','2027-01-01','2027-01-15'].map(d=>row('chequing-a',d,-200000,{cat:'Payroll',payee:'Invented Employer'})),row('chequing-b','2026-12-07',10000),row('chequing-b','2026-12-21',20000),row('chequing-b','2027-01-04',20000),
 row('chequing-a','2026-12-20',30000,{cat:'Mortgage',payee:'Invented Lender',notes:'bill paid: Invented mortgage'}),row('chequing-a','2026-12-20',12000,{cat:'Phone',payee:'Invented Phone Co',notes:'bill paid: Invented Phone Co'}),row('chequing-a','2026-11-30',8000,{cat:'Internet',payee:'Invented Internet Co',notes:'bill paid: Invented Internet Co',raw:{recurring_id:7001},nobal:true})];
const fields=[{amount:30000,cat:'Transfer',payee:'AB987 TFR-TO ACCT',notes:'card payment: HELOC'},
 {amount:6000,cat:'Credit Card Payment',payee:'TR124 TFR-TO C/C',notes:'card payment: Travel Visa'},
 {amount:8000,cat:'Internet',payee:'Invented Internet Co',notes:'bill paid: Invented Internet Co',raw:{recurring_id:7001}}];
for(const v of fields){const {amount,card,...rest}=v,pendingPlaid='invented-'+n;rows.push(row('chequing-a',D,amount,{...rest,pending:true,from:at(D,8),until:vanish,plaid:pendingPlaid}));
 if(newPosting){rows.push(row('chequing-a',postedDate,amount,{...rest,from:posting,plaid:'new-'+n,...(linked?{pplaid:pendingPlaid}:{})}));}}
function shot(day,hour){const clock=at(day,hour)-60000,s=H.snapshot(rows,clock);
 s.accounts.push({id:9901,name:'Invented outside own account',display_name:'Invented outside own account',institution_name:'Invented Bank',type:'depository',subtype:'checking',currency:'cad',balance:clock>=posting&&newPosting?'300':'0',status:'active'});
 if(clock>=at(D,8)&&clock<vanish||clock>=posting&&newPosting){const pending=clock<vanish;s.transactions.push({id:pending?999991:999992,date:pending?D:postedDate,amount:'-300.0000',currency:'cad',payee:'AB987 TFR-FR ACCT',original_name:'AB987 TFR-FR ACCT',notes:'own transfer',category_id:H.CATS.Transfer,plaid_account_id:9901,is_pending:pending,status:pending?'pending':'reviewed',tag_ids:[],plaid_metadata:pending?{transaction_id:'invented-outside-pending',pending:true}:{transaction_id:'invented-outside-posted',...(linked?{pending_transaction_id:'invented-outside-pending'}:{})}});}return s;}
const args=(day,hour)=>[canonical(),H.iso(at(day,hour)),shot(day,hour)];
const records=(s,p=P)=>s.rows.map(x=>JSON.parse(x.record).content).filter(x=>x.kind==='closing'&&x.period.start===p.start).map(x=>({amount:x.publication.closeStackSurplus?.amount,state:x.closingState,asOf:x.asOf,source:x.sourceCompleteness??x.completeness}));
const retainedRefs=new Map();
function page(d){const a=driver.advise(d),v=a.payPeriodViews.find(v=>v.start===P.start),current=a.payPeriodViews.find(v=>v.role==='active'),p=d.liveOverlay?.currentPeriodActuals;
 const old=v?.stackSummary?.surplus;
 const pending=(p?.transactions||[]).filter(r=>(r.date===D||r.date===J)&&['300','-300','60','80'].includes(String(r.amount))).map(r=>({amount:r.amount,date:r.date,pending:r.pending,account:r.accountRole,refPresent:!!r.coverageRef,samePriorRef:(()=>{const k=r.amount;if(r.pending&&r.coverageRef&&!retainedRefs.has(k))retainedRefs.set(k,r.coverageRef);return retainedRefs.has(k)&&retainedRefs.get(k)===r.coverageRef})(),linkedBill:r.pendingBillLink||false,representedBill:r.representedBill||false,internal:r.internalTransferIdentity===true,card:r.cardPaymentIdentity===true,dest:r.cardPaymentNoteDestination??null,minimumCategory:r.minimumCategoryDebt??null,minimumOwned:r.cardMinimumOwned??null,minimumUnknown:r.cardMinimumUnknown??null,minimumDisagreement:r.cardMinimumDisagreement??null,provedPayerReceipt:r.provedPayerReceipt?{cardId:r.provedPayerReceipt.cardId,trust:r.provedPayerReceipt.trust}:null,linkedStatement:r.cardPaymentNoteByAmount??null,supersedes:!!r.supersedesPendingId,duplicate:r.pendingPostedDuplicate??null,cls:driver.F.classifyCurrentPeriodTransaction(r,d.plan,{packet:p,currentPeriodActuals:p})?.kind}));
 const lineInfo=v=>v?.stackSummary?.credit?.lines?.filter(z=>['heloc','travelvisa'].includes(z.id)).map(z=>({id:z.id,minimum:z.minimum,deduction:z.deduction,paidToward:z.paidToward,postedPaymentSent:z.postedPaymentSent,minimumPaid:z.minimumPaid,minimumRemainder:z.minimumRemainder,minimumCovered:z.minimumCovered,activity:z.activity?{payments:z.activity.payments?.map(x=>({date:x.date,amount:x.amount})),pendingPayments:z.activity.pendingPayments}:null}));
 return {old:old?.amount??null,terms:old?.terms??null,current:current?.stackSummary?.surplus?.amount??null,pending,
 oldLines:lineInfo(v),currentLines:lineInfo(current),budgetHold:v?.budgetHold,heldOutflows:v?.heldOutflowsToConfirm?{total:v.heldOutflowsToConfirm.total,unexplainedPostedCash:v.heldOutflowsToConfirm.unexplainedPostedCash}:null,predictedEndingBalanceTerms:v?.predictedEndingBalanceTerms,
 occurrenceProof:v?.bills?.filter(z=>['heloc-min','travelvisa-min','internet'].includes(z.id)).map(z=>({id:z.id,date:z.date,planned:z.planned,actual:z.actual,remaining:z.remaining,status:z.status,settlement:z.settlement,minimumCoverage:z.minimumCoverage})), 
 represented:(p?.representedActuals||[]).filter(r=>['heloc-min','travelvisa-min','internet'].includes(r.id)).map(r=>({id:r.id,date:r.date,actual:r.actual,pending:r.pending,sortedPending:r.sortedPending})),minimumOwnership:p?.cardMinimumOwnership,oldBills:v?.bills?.map(b=>({id:b.id,status:b.status,planned:b.planned,remaining:b.remaining,actual:b.actual})),waiting:d.liveOverlay?.closedPeriods?.waitingPaymentFigures??[],minimums:driver.F.cardMinimumState(d.plan,driver.F.budgetAsOf(d),driver.F.budgetRecommendInputs(d)).payments.map(z=>({id:z.id,paid:z.cashPaid,date:z.cashSentOn,issuer:z.issuerMinimumStatus}))};}
(async()=>{await driver.ready;const [press,timer]=[driver.session(),driver.session()];for(const s of [press,timer])await s.refresh(...args(B.end,12),'ok',false);
 await press.refresh(...args(P.start,13));await timer.timed(...args(P.start,12),B);
 for(const s of [press,timer])await s.refresh(...args(D,9),'ok',false);
 const last=await press.refresh(...args(D,21),'ok',false),lastTimer=await timer.refresh(...args(D,21),'ok',false);
 assert.equal(page(last.data).old,940);assert.equal(page(lastTimer.data).old,940);
 console.log('READ',JSON.stringify({mode,day:D,hour:21,...page(last.data),prior:records(press,B)}));
 for(let i=1;i<=12;i++){const day='2027-01-'+String(i).padStart(2,'0'),hours=i===5?[11,19]:[12];
 for(const hour of hours){await timer.timed(...args(day,hour-0.25),P);const timerRead=await timer.refresh(...args(day,hour),'ok',false);
 const q=page(timerRead.data),r=await press.refresh(...args(day,hour+0.25)),p=page(r.data),a=records(press),b=records(timer);
 console.log('READ',JSON.stringify({mode,day,hour,...p,timerPage:{old:q.old,current:q.current,occurrenceProof:q.occurrenceProof},refreshSaved:a,timerSaved:b}));
 const afterPosting=i>5||i===5&&hour===19, settled=linked?afterPosting:i>=10;
 // Lead 8240379301: both actual January bank dates retain December's unpaid plan; native link only changes when closure is safe.
 const expectedOld=i<5?940:settled?960:null;
 // One card rule: the 60 to the card is held in December, so its 50 is not held in January again: 2,000 - 200 = 1,800.
 const expectedCurrent=afterPosting?1780:1800;
 for(const shown of [p,q]){
  assert.equal(shown.old,expectedOld,mode+' '+day+' old page');
  assert.equal(shown.current,expectedCurrent,mode+' '+day+' current page');
  if(!afterPosting)for(const line of shown.oldLines||[])assert.ok(line.minimumPaid?.amount===0||line.minimumPaid?.amount==null,mode+' '+day+' no false paid minimum');
  if(afterPosting){
   assert.equal(shown.pending.length,4,mode+' '+day+' exactly four native posted rows');
   assert.ok(shown.pending.every(row=>row.pending===false&&row.date===J&&row.refPresent&&row.samePriorRef===linked),mode+' '+day+' only native linked variant proves same authorization');
   const bill=shown.occurrenceProof.find(row=>row.id==='internet');assert.equal(bill.actual,80);assert.equal(bill.remaining,0);assert.equal(bill.status,'PAID');
   if(settled) for(const item of shown.occurrenceProof.filter(row=>['heloc-min','travelvisa-min'].includes(row.id)))assert.notEqual(item.status,'PAID',mode+' old planned minimum not falsely shown paid by later separate payment');
   if(settled)assert.equal(shown.old+shown.current,2740,mode+' exact two-period hand sum');
  }
 }
 if(afterPosting&&i===5){
  for(const data of [r.data,timerRead.data]){
   const pageHarness=await require('./lib/budget-page-harness').loadStackPage({data,periods:{monthly:[]}});await pageHarness.selectPeriod('2027-01-01');
   const html=pageHarness.blockHtml('waterfall'), rows=[...html.matchAll(/data-source="([^"]+)">([^<]+)/g)].map(m=>({path:m[1],text:m[2]}));
   const value=(test)=>{const match=rows.find(x=>test(x.path));return match?Number(match.text.replace(/[^-\d.]/g,'')):0};
   const income=value(path=>path==='stackSummary.income.total.amount'||path==='stackSummary.surplus.terms.income');
   const budget=value(path=>path==='stackSummary.surplus.terms.household'||path==='budgetHold'||path==='stackSummary.surplusBudget.amount'||path==='stackSummary.surplus.budgetReserve');
   const credit=value(path=>path==='stackSummary.surplus.terms.credit'||path==='stackSummary.surplusCredit.amount'||path==='stackSummary.surplus.deductions.credit');
   const bills=value(path=>path==='stackSummary.bills.other'),mortgage=value(path=>path==='stackSummary.bills.mortgage');
   const surplus=value(path=>path==='stackSummary.surplus.amount');
   console.log('WATERFALL',mode,JSON.stringify({income,budget,credit,bills,mortgage,surplus}));
   assert.equal(income,2000);assert.equal(surplus,1780);assert.equal(income-budget-credit-bills-mortgage,surplus);
  }
 }
 const expected=settled?[{amount:960,state:'complete-at-capture',asOf:linked?'2027-01-05':'2027-01-10',source:{reasons:[],status:'complete'}}]:[];
 assert.deepEqual(a,expected,mode+' '+day+' refresh archive');assert.deepEqual(b,expected,mode+' '+day+' timer archive');
 }
 }
})().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>driver.close());
