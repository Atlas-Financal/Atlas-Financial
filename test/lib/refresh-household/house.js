'use strict';
// Invented household + independent journal. No Atlas code here.
const D=86400000, iso=ms=>new Date(ms).toISOString();
const day=s=>Date.parse(s+'T00:00:00Z')/D|0, dstr=n=>new Date(n*D).toISOString().slice(0,10);
// Any payday Friday can be the first day; paydays then fall every second Friday.
const START=process.env.REFRESH_HOUSEHOLD_START||'2026-09-18';
const month=n=>{const [y,m]=START.split('-').map(Number);return new Date(Date.UTC(y,m-1+n,1)).toISOString().slice(0,7);};
const ACCT={'chequing-a':1001,'chequing-b':1002,savings:1003,'savings-dont-touch':1004,travelvisa:2001,cashback:2002,tdcc:2003,triangle:2004,mbna:2005,heloc:2006};
const CARDS=['travelvisa','cashback','tdcc','triangle','mbna'];
const CARDNAME={travelvisa:'Travel Visa',cashback:'TD Cash Back Visa',tdcc:'TD Personal Credit Card',triangle:'Triangle Mastercard',mbna:'MBNA',heloc:'HELOC'};
const CATS={Groceries:501,Restaurants:502,Fuel:503,Household:504,Pets:505,Travel:506,Payroll:507,Transfer:508,'Credit Card Payment':509,Utilities:510,Internet:511,Insurance:512,Phone:513,Mortgage:514,Gym:515,Uncategorized:516,Misc:517};
const BILLS=[['hydro','Invented Hydro Co',110,1,'Utilities'],['insurance','Invented Insurance Ltd',95,1,'Insurance'],['phone','Invented Phone Co',70,15,'Phone'],['internet','Invented Internet Co',85,15,'Internet'],['gym','Invented Gym Club',45,22,'Gym']];
const MIN={travelvisa:25,cashback:20,tdcc:15,triangle:12,mbna:10,heloc:60},MINDAY={travelvisa:8,cashback:10,tdcc:12,triangle:20,mbna:24,heloc:26};
const OPEN={'chequing-a':6000,'chequing-b':1500,savings:3000,'savings-dont-touch':500,travelvisa:900,cashback:600,tdcc:400,triangle:300,mbna:200,heloc:12000};
const LIMIT={travelvisa:8000,cashback:6000,tdcc:5000,triangle:4000,mbna:3000,heloc:40000};
const BUDGET=[['groceries','Groceries',450,'essential'],['restaurants','Restaurants',120,'discretionary'],['fuel','Fuel',90,'essential'],['household','Household',80,'discretionary'],['pets','Pets',50,'essential']];
const PAY=2400,PAY2=700;
const identity={schema:'atlas-provider-transaction-identity/v1',billPaymentPayees:[],rules:[
  {eventId:'payroll',payeePattern:'Invented Employer',atlasAccountId:'chequing-a',direction:'credit'},
  {eventId:'clinic',payeePattern:'Invented Clinic',atlasAccountId:'chequing-a',direction:'credit'},
  ...BILLS.map(b=>({eventId:b[0],payeePattern:b[1],atlasAccountId:'chequing-a',direction:'debit'})),
  {eventId:'mortgage-pay',payeePattern:'Invented Lender',atlasAccountId:'chequing-a',direction:'debit'}]};
function canonical(o={}){
  const plan={opening:{asOf:START,representedEvents:[]},windowDays:28,defaults:{targetBuffer:0,extraDebtMonthly:0},
    startingCash:{breakdown:['chequing-a','chequing-b','savings'].map(id=>({id,label:'Invented '+id,value:OPEN[id],evidenceDate:START,confidence:'confirmed'})),
      heldElsewhere:[{id:'savings-dont-touch',value:OPEN['savings-dont-touch'],class:'purpose-reserve'}]},
    income:[{id:'payroll',label:'Invented salary',frequency:'biweekly',anchor:START,amount:PAY,confidence:'confirmed'},
      {id:'clinic',label:'Invented clinic pay',frequency:'monthly',day:21,amount:PAY2,confidence:'confirmed'}],
    bills:BILLS.map(b=>({id:b[0],label:b[1],amount:b[2],day:b[3],payee:b[1],frequency:'monthly',confidence:'confirmed',payingAccount:'chequing-a'})),
    obligations:[{id:'mortgage-pay',label:'Invented mortgage',debtId:'mortgage',effect:'payment',frequency:'monthly',day:3,amount:1300,confidence:'confirmed',payingAccount:'chequing-a'},
      ...Object.keys(MIN).map(k=>({id:k+'-min',label:CARDNAME[k]+' minimum',debtId:k,effect:'payment',frequency:'monthly',day:MINDAY[k],amount:MIN[k],confidence:'confirmed',payingAccount:'chequing-a'}))],
    commitments:[{id:'trip',date:'2026-11-20',label:'Invented trip',amount:600,confidence:'confirmed'},{id:'gifts',date:'2026-12-20',label:'Invented gifts',amount:400,confidence:'confirmed'}],
    groups:[],funding:{options:[]},
    budget:{categories:BUDGET.map(b=>({id:b[0],label:b[1],class:b[3],plannedPayday:b[2],confidence:'confirmed',from:[b[1]]}))},
    savingsEarmarks:{version:1,currency:'CAD',history:[{revision:1,confirmedAt:START,source:'Invented anchor',pools:[{poolId:'pool',allocations:[]},{poolId:'reserve',allocations:[]}]}],
      allocationPolicy:{order:'due-date-first-combined-pool',effectiveFrom:START,source:'Invented owner policy'},
      pools:[{id:'pool',accountId:'savings',label:'Invented pool',role:'purpose-reserve',purpose:'Invented items',goalRefs:[{kind:'commitment',id:'trip'},{kind:'commitment',id:'gifts'}]},
        {id:'reserve',accountId:'savings-dont-touch',label:'Invented reserve',role:'purpose-reserve',purpose:'Invented reserve',reconciledOn:START,goalRefs:[]}]},
    savingsPoolObservation:{asOf:START,accounts:['savings','savings-dont-touch'].map(id=>({accountId:id,value:OPEN[id],currency:'CAD',source:'provider-observe:lunchmoney',evidenceDate:START,pendingState:'clear'}))},
    cardPurchaseCoverage:{rule:'aggregate-per-card-per-pay-period',opening:{asOf:START,confirmed:true,currency:'cad',fundingAccountId:'chequing-a',purchases:[]},payDownOnly:[]}};
  return {meta:{asOf:START,title:'Invented household'},accounts:[],revolvingExtra:[],plan,
    debts:[...CARDS,'heloc'].map(id=>({id,label:CARDNAME[id],structure:id==='heloc'?'Interest-only revolving':'Revolving',secured:id==='heloc',balance:OPEN[id],pending:0,rate:0,limit:LIMIT[id],statementCloseDay:14,evidenceDate:START}))
      .concat([{id:'mortgage',label:'Invented mortgage',structure:'Amortizing',secured:true,balance:250000,pending:0,rate:0.05,limit:null,interestTreatment:'paid-in-payment'}])};
}
const accountMap={schema:'atlas-provider-account-map/v1',provider:'lunchmoney',scope:'live',
  savingsLinks:{version:1,anchorRevision:1,links:[{tagId:801,goalRef:{kind:'commitment',id:'trip'},occurrenceDate:'2026-11-20',effectiveFrom:START,effectiveThrough:'2027-03-01'},{tagId:802,goalRef:{kind:'commitment',id:'gifts'},occurrenceDate:'2026-12-20',effectiveFrom:START,effectiveThrough:'2027-03-01'}]},
  mappings:Object.entries(ACCT).map(([id,n])=>({providerAccountId:String(n),canonical:{collection:CARDS.includes(id)||id==='heloc'?'debts':'cash',id},atlasRole:CARDS.includes(id)?'revolving-credit':id==='heloc'?'heloc':/^savings/.test(id)?'household-reserve':'household-cash'}))};
const categories=Object.entries(CATS).map(([name,id])=>({id,name,is_income:name==='Payroll',exclude_from_totals:['Transfer','Credit Card Payment'].includes(name)}));
const tags=[{id:801,name:'Invented trip'},{id:802,name:'Invented gifts'}];
// rows: {id,acct,date,cents,cat,payee,notes,pending,tag,plaid,pplaid,from,until,raw} from/until = ms instants the ledger shows it.
function snapshot(rows,atMs,{syncMs=atMs}={}){ const vis=rows.filter(r=>r.from<=syncMs&&(r.until==null||r.until>syncMs));
  const bal={...Object.fromEntries(Object.entries(OPEN).map(([k,v])=>[k,Math.round(v*100)]))};
  for(const r of vis)if(!r.pending&&!r.nobal&&r.date>=START&&r.acct)bal[r.acct]+=(CARDS.includes(r.acct)||r.acct==='heloc'?1:-1)*r.cents;
  const s=iso(syncMs);
  return {bal,vis,categories,tags,recurring:[],accounts:Object.entries(ACCT).map(([k,id])=>({id,name:'Invented '+k,display_name:'Invented '+k,institution_name:'Invented Bank',type:CARDS.includes(k)||k==='heloc'?'credit':'depository',subtype:CARDS.includes(k)?'credit card':'checking',currency:'cad',balance:(bal[k]/100).toFixed(2),limit:LIMIT[k]||null,balance_last_update:s,last_fetch:s,plaid_last_successful_update:s,status:'active'})),
    transactions:vis.map(r=>({id:r.id,date:r.date,amount:(r.cents/100).toFixed(4),currency:'cad',payee:r.payee,original_name:r.oname||r.payee.toUpperCase(),notes:r.notes||null,category_id:r.cat==null?null:CATS[r.cat],plaid_account_id:r.acct?ACCT[r.acct]:null,is_pending:!!r.pending,status:r.pending?'pending':'reviewed',tag_ids:r.tag?[r.tag]:[],
      plaid_metadata:r.plaid?{transaction_id:r.plaid,pending_transaction_id:r.pplaid||null,pending:!!r.pending}:null,...(r.raw||{})}))};
}
module.exports={month,D,iso,day,dstr,START,ACCT,CARDS,CARDNAME,CATS,BILLS,MIN,MINDAY,OPEN,LIMIT,BUDGET,PAY,PAY2,identity,canonical,accountMap,snapshot};
