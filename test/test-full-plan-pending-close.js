'use strict';
// Invented hand: 1,000 old pay − 200 old actual groceries − 120/80
// bills − 300 posted mortgage − 100/80 card minimums = 120.
// Outgoing 300 to an outside receiving account costs 300 exactly once; the receiving half costs nothing. Before save
// a still-listed debit holds exactly once; only unproved vanished overlap
// with this full plan can make old display a dash. No current-row dash.
const assert=require('node:assert/strict'),path=require('node:path');
process.env.REFRESH_HOUSEHOLD_START='2026-12-04';
const root=path.join(__dirname,'..'),H=require(root+'/test/lib/refresh-household/house'),at=(d,h)=>Date.parse(d+'T00:00:00Z')+(h+8)*3600000;
const modes=['gone','linked','ordinary'];
if(!process.argv[2]){for(const mode of modes){const run=require('node:child_process').spawnSync(process.execPath,[__filename,mode],{stdio:'inherit'});if(run.status!==0)process.exit(run.status||1);}process.exit(0);}
const mode=process.argv[2];assert.ok(modes.includes(mode));
// Signed lead 8239165897: household cash out to an outside receiving account is held once.
const listed=-180;
const ordinary=mode==='ordinary',linked=mode==='linked';
const identity=structuredClone(H.identity);
for (const r of identity.rules){const b=H.BILLS.find(b=>b[0]===r.eventId);if(b)r.lunchMoneyItemNames=[b[1]];if(r.eventId==='mortgage-pay')r.lunchMoneyItemNames=['Invented mortgage'];}
const map=structuredClone(H.accountMap);
map.mappings.push({providerAccountId:'9901',atlasRole:'household-external',externalId:'invented-outside'});
const driver=require(root+'/test/lib/refresh-household/driver')(root,{identity});driver.setMap(map);
const B={start:'2026-12-04',end:'2026-12-17'},P={start:'2026-12-18',end:'2026-12-31'};
const D=P.end,J='2027-01-05',vanish=ordinary?at(D,10):at(J,0),posting=ordinary?at(D,10):at(J,16),postedDate=ordinary?D:J;
function canonical(){const d=H.canonical(),p=d.plan;
 p.income=[{...p.income[0],amount:1000}];p.budget.categories=p.budget.categories.slice(0,1).map(r=>({...r,plannedPayday:200}));
 p.bills=[['phone','Invented Phone Co',120],['internet','Invented Internet Co',80]].map(([id,name,amount])=>({id,label:name,payee:name,frequency:'once',date:D,amount,confidence:'confirmed',payingAccount:'chequing-a'}));
 p.obligations=[{id:'mortgage-pay',label:'Invented mortgage',debtId:'mortgage',effect:'payment',frequency:'once',date:'2026-12-20',amount:300,confidence:'confirmed',payingAccount:'chequing-a'},
 ...[['travelvisa','Travel Visa',100],['cashback','TD Cash Back Visa',80]].map(([debtId,label,amount])=>({id:debtId+'-min',label:label+' minimum',debtId,effect:'payment',frequency:'monthly',day:31,amount,confidence:'confirmed',payingAccount:'chequing-a',statementOccurrences:[{scheduledDate:D,dueDate:D,minimum:amount,currency:'cad',confidence:'confirmed'}]}))];
 p.commitments=[];p.obligations=p.obligations;return d;
}
let n=950000;function row(acct,date,cents,more={}){return {id:++n,acct,date,cents,from:at(date,7),cat:'Groceries',payee:'Invented Grocer',...more};}
const rows=[...['2026-12-04','2026-12-18','2027-01-01','2027-01-15'].map(d=>row('chequing-a',d,-100000,{cat:'Payroll',payee:'Invented Employer'})),row('chequing-b','2026-12-07',10000),row('chequing-b','2026-12-21',20000),row('chequing-b','2027-01-04',20000),
 row('chequing-a','2026-12-20',30000,{cat:'Mortgage',payee:'Invented Lender',notes:'bill paid: Invented mortgage'})];
const fields=[{amount:12000,cat:'Phone',payee:'Invented Phone Co',notes:'bill paid: Invented Phone Co'},{amount:8000,cat:'Internet',payee:'Invented Internet Co',notes:'bill paid: Invented Internet Co'},
 {amount:10000,cat:'Credit Card Payment',payee:'TR123 TFR-TO C/C',notes:'card payment: Travel Visa',card:'travelvisa'},{amount:8000,cat:'Credit Card Payment',payee:'TR124 TFR-TO C/C',notes:'card payment: TD Cash Back Visa',card:'cashback'},
 {amount:30000,cat:'Transfer',payee:'AB987 TFR-TO ACCT',notes:'own transfer'}];
for(const v of fields){const {amount,card,...rest}=v,pendingPlaid='invented-'+n;rows.push(row('chequing-a',D,amount,{...rest,pending:true,from:at(D,8),until:vanish,plaid:pendingPlaid}));
 if(ordinary||linked){rows.push(row('chequing-a',postedDate,amount,{...rest,from:posting,plaid:'new-'+n,pplaid:pendingPlaid}));if(card)rows.push(row(card,postedDate,-amount,{from:posting,cat:'Credit Card Payment',payee:'PAYMENT - THANK YOU'}));}}
function shot(day,hour){const clock=at(day,hour)-60000,s=H.snapshot(rows,clock);
 s.accounts.push({id:9901,name:'Invented outside own account',display_name:'Invented outside own account',institution_name:'Invented Bank',type:'depository',subtype:'checking',currency:'cad',balance:clock>=posting&&(ordinary||linked)?'300':'0',status:'active'});
 if(clock>=at(D,8)&&clock<vanish||clock>=posting&&(ordinary||linked)){const pending=clock<vanish;s.transactions.push({id:pending?999991:999992,date:pending?D:postedDate,amount:'-300.0000',currency:'cad',payee:'AB987 TFR-FR ACCT',original_name:'AB987 TFR-FR ACCT',notes:'own transfer',category_id:H.CATS.Transfer,plaid_account_id:9901,is_pending:pending,status:pending?'pending':'reviewed',tag_ids:[],plaid_metadata:pending?{transaction_id:'invented-outside-pending',pending:true}:{transaction_id:'invented-outside-posted',pending_transaction_id:'invented-outside-pending'}});}return s;}
const args=(day,hour)=>[canonical(),H.iso(at(day,hour)),shot(day,hour)];
const records=(s,p=P)=>s.rows.map(x=>JSON.parse(x.record).content).filter(x=>x.kind==='closing'&&x.period.start===p.start).map(x=>({amount:x.publication.closeStackSurplus?.amount,state:x.closingState,asOf:x.asOf,source:x.sourceCompleteness??x.completeness}));
function page(d){const a=driver.advise(d),v=a.payPeriodViews.find(v=>v.start===P.start),current=a.payPeriodViews.find(v=>v.role==='active'),p=d.liveOverlay?.currentPeriodActuals;
 const old=v?.stackSummary?.surplus;
 const pending=(p?.transactions||[]).filter(r=>r.pending).map(r=>({amount:r.amount,account:r.accountRole,linkedBill:r.pendingBillLink||false,representedBill:r.representedBill||false,internal:r.internalTransferIdentity===true,card:r.cardPaymentIdentity===true,dest:r.cardPaymentNoteDestination??null,cls:driver.F.classifyCurrentPeriodTransaction(r,d.plan,{packet:p,currentPeriodActuals:p})?.kind}));
 return {old:old?.amount??null,terms:old?.terms??null,current:current?.stackSummary?.surplus?.amount??null,pending,oldBills:v?.bills?.map(b=>({id:b.id,status:b.status,planned:b.planned,remaining:b.remaining,actual:b.actual})),waiting:d.liveOverlay?.closedPeriods?.waitingPaymentFigures??[]};}
(async()=>{await driver.ready;const [press,timer]=[driver.session(),driver.session()];for(const s of [press,timer])await s.refresh(...args(B.end,12),'ok',false);
 await press.refresh(...args(P.start,13));await timer.timed(...args(P.start,12),B);
 for(const s of [press,timer])await s.refresh(...args(D,9),'ok',false);
 const last=await press.refresh(...args(D,21),'ok',false);await timer.refresh(...args(D,21),'ok',false);
 const lastPage=page(last.data);assert.equal(lastPage.old,ordinary?-180:120);assert.equal(records(press,B)[0]?.amount,900);
 console.log('READ',JSON.stringify({mode,day:D,hour:21,...lastPage,prior:records(press,B)}));
 for(let i=1;i<=12;i++){const day='2027-01-'+String(i).padStart(2,'0'),hours=linked&&i===5?[11,19]:[12];
 for(const hour of hours){await timer.timed(...args(day,hour-0.25),P);const timerRead=await timer.refresh(...args(day,hour),'ok',false);
 const timerPage=page(timerRead.data),r=await press.refresh(...args(day,hour+0.25)),p=page(r.data),a=records(press),b=records(timer);
 console.log('READ',JSON.stringify({mode,day,hour,...p,timerPage:{old:timerPage.old,current:timerPage.current},refreshSaved:a,timerSaved:b}));
 const settled=ordinary||linked&&(i>5||i===5&&hour===19)||mode==='gone'&&i>=10;
 // One card rule (RULE.md 3, 7). Waiting: 100 + 80 are in December's -180, so January is 1,000 - 200 = 800.
 // Gone: December lets the 180 go, 1,000 - 200 - 200 - 300 = 300; it goes on once, 800 - 180 = 620.
 // Linked after posting: December keeps the 180 (120); January takes only its own 300: 800 - 300 = 500.
 const old=ordinary?-180: i<5?listed:settled?(mode==='gone'?300:120):null;
 const current=ordinary?800:linked&&settled?500:mode==='gone'&&settled?620:800;
 assert.equal(p.old,old,mode+' '+day+' old page');
 assert.equal(p.current,current,mode+' '+day+' current page');
 assert.equal(timerPage.old,old,mode+' '+day+' timer path old page');
 assert.equal(timerPage.current,current,mode+' '+day+' timer path current page');
 const expected=settled?[{amount:ordinary?-180:mode==='gone'?300:120,state:'complete-at-capture',asOf:ordinary?'2027-01-01':linked?'2027-01-05':'2027-01-10',source:{reasons:[],status:'complete'}}]:[];
 assert.deepEqual(a,expected,mode+' '+day+' refresh close');
 assert.deepEqual(b,expected,mode+' '+day+' timer close');
 }
 }
})().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>driver.close());
