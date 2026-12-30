'use strict';
// One proved pool movement may release at most one household payment.
const assert=require('node:assert/strict');const test=require('node:test');
const path=require('node:path'),{createRequire}=require('node:module');
const R=createRequire(path.join(process.env.ATLAS_TEST_ROOT||path.resolve(__dirname,'..'),'package.json'));
const H=R('./test/acceptance/harness'), F=R('./public/forecast'), History=R('./scripts/private-period-history'), Pg=R('./scripts/private-period-history-postgres');
const START='2027-01-08', END='2027-01-21', NEXT='2027-01-22';
const goals=[{id:'first',date:'2027-01-09',from:'2027-01-01',through:'2027-01-20',tag:801},{id:'second',date:'2027-01-21',from:'2027-01-10',through:'2027-01-30',tag:802},{id:'third',date:'2027-01-20',from:'2027-01-10',through:'2027-01-30',tag:803}];
const charge=g=>({date:g.date,amount:600,account:'chequing-a',payee:'Invented expense',category:'Utilities',tagIds:[g.tag]});
const move=(date,ref='AB321',source='savings',dest='chequing-a')=>[{date,amount:600,account:source,payee:ref+' TFR-TO ACCT',category:'Transfer'},{date,amount:-600,account:dest,payee:ref+' TFR-FR ACCT',category:'Transfer'}];
const cases=[
 {name:'two offset windows',goals:goals.slice(0,2),rows:[charge(goals[0]),...move('2027-01-15'),charge(goals[1])],extra:1200},
 {name:'ordinary yearly goal competitor',goals:[goals[0],{...goals[1],kind:'yearly-bill'}],rows:[charge(goals[0]),...move('2027-01-15'),charge(goals[1])],extra:1200},
 {name:'commitment competitor',goals:[goals[0],{...goals[1],kind:'commitment'}],rows:[charge(goals[0]),...move('2027-01-15'),charge(goals[1])],extra:600},
 {name:'group goal competitor',goals:[goals[0],{...goals[1],kind:'group'}],rows:[charge(goals[0]),...move('2027-01-15'),charge(goals[1])],extra:600},
 {name:'three payments two movements',goals,rows:[charge(goals[0]),...move('2027-01-15'),...move('2027-01-16','AB322'),charge(goals[1]),charge(goals[2])],extra:1800},
 {name:'one payment two movements',goals:goals.slice(0,1),rows:[charge(goals[0]),...move('2027-01-15'),...move('2027-01-16','AB322')],extra:600},
 {name:'onward own transfer competes',goals:goals.slice(0,1),rows:[charge(goals[0]),...move('2027-01-15'),...move('2027-01-16','AB325','chequing-a','chequing-b')],extra:600},
 {name:'one payment one movement',goals:goals.slice(0,1),rows:[charge(goals[0]),...move('2027-01-15')],extra:0},
];
// Regression controls matching the prior 6 cases on both saver paths.
for (const kind of ['yearly-bill','budget-reserve']) {
 const g={...goals[0],kind}, only=[g];
 cases.push({name:kind+' existing unique route',goals:only,rows:[charge(g),...move('2027-01-10')],extra:0},
  {name:kind+' existing no move',goals:only,rows:[charge(g)],extra:600},
  {name:kind+' existing move day after',goals:only,rows:[charge(g),...move('2027-01-15')],extra:0});
}
function world(c,day){const w=H.baseWorld(day);w.income=[{...w.income[0],anchor:START,amount:2000}];w.savingsPool={};w.accounts.find(a=>a.id==='savings').value=5000;w.accounts.find(a=>a.id==='chequing-a').value=5000;
 w.budget=[{...w.budget[0],plannedPayday:400},...c.goals.filter(g=>!g.kind||g.kind==='budget-reserve').map(g=>({id:g.id,label:'Invented '+g.id,class:'reserve',plannedAmount:600,planningDate:g.date,confidence:'confirmed',from:[]}))];
 w.bills=c.goals.filter(g=>g.kind==='yearly-bill').map(g=>({id:g.id,label:'Invented '+g.id,amount:600,frequency:'yearly',month:1,day:Number(g.date.slice(-2)),firstDue:g.date,jointCash:false,confidence:'confirmed'}));
 w.commitments=c.goals.filter(g=>['commitment','group'].includes(g.kind)).map(g=>({id:g.kind==='group'?g.id+'-member':g.id,label:'Invented '+g.id,date:g.date,amount:600,confidence:'confirmed',sinkingFund:true,...(g.kind==='group'?{group:g.id}: {})}));
 w.groups=c.goals.filter(g=>g.kind==='group').map(g=>({id:g.id,label:'Invented '+g.id}));
 w.tags=c.goals.map(g=>({id:g.tag,name:'Invented '+g.id}));w.links=c.goals.map(g=>({tagId:g.tag,goalRef:{kind:g.kind||'budget-reserve',id:g.id},occurrenceDate:g.date,effectiveFrom:g.from,effectiveThrough:g.through}));
 w.planPatch=p=>{p.savingsEarmarks.pools[0].goalRefs=c.goals.map(g=>({kind:g.kind||'budget-reserve',id:g.id}));};
 w.windowStart='2026-12-25';
 const salary=date=>({date,amount:-2000,account:'chequing-a',payee:'Invented employer',category:'Payroll'});
 w.transactions=[salary('2026-12-25'),salary(START),{date:START,amount:150,account:'chequing-b',payee:'Invented groceries',category:'Groceries'},...c.rows,salary(NEXT)].filter(row=>row.date<=day).map((row,i)=>H.lm({id:960000+i,...row}));
 if(c.card){w.accounts.push({id:'travelvisa',providerId:9004,role:'revolving-credit',collection:'debts',label:'Invented card',value:500,balanceDate:day,raw:{plaid_last_successful_update:day+'T12:00:00.000Z',status:'active'}});w.debts=[{id:'travelvisa',label:'Invented card',balance:500,limit:5000,apr:20,minPayment:0}];w.categories.push({id:111,name:'Credit Card Payment',exclude_from_totals:true});const patch=w.planPatch;w.planPatch=p=>{patch(p);p.cardPurchaseCoverage={rule:'aggregate-per-card-per-pay-period',opening:{confirmed:true,asOf:START,currency:'cad',fundingAccountId:'chequing-a',purchases:[]},payDownOnly:[]};};}
 return w;}
function view(data,d){const p=F.recommend(data.plan,d,{...data.plan.defaults,debts:data.debts||[],currentPeriodActuals:data.liveOverlay.currentPeriodActuals,representedEvents:data.liveOverlay.representedEvents,periodHistory:data.periodHistory}).payPeriodViews.find(v=>v.start===START);assert.ok(p);return p.stackSummary.surplus;}
for(const c of cases)test(c.name,()=>{H.resetCaptures();const running=2000-Math.max(400,150+c.extra),closed=1850-c.extra;const r=H.dataOf(world(c,END));assert.equal(r.error,null);console.log(c.name,JSON.stringify(view(r.data,END)));assert.equal(view(r.data,END).amount,running,'running');const w=world(c,NEXT),ended=H.dataOf(w);assert.equal(ended.error,null);assert.equal(view(ended.data,NEXT).amount,closed,'finished');const refresh=H.capturedRecords().find(r=>r.content.kind==='closing'&&r.content.period.start===START);assert.equal(refresh?.content.publication.closeStackSurplus?.amount,closed,'refresh');const input={data:H.canonicalOf(w,H.planOf(w)),payload:H.rawPayload(w,{captureCash:true}),accountMap:H.accountMapOf(w,{captureCash:true}),identity:H.identityOf(w),periods:[]};const timer=Pg.project(History.captureClosing(input,{now:()=>new Date(Date.parse(input.payload.fetchedAt)+60000)}));assert.equal(timer.content.publication.closeStackSurplus?.amount,closed,'timer');});

// A cash debit that already pays a card is not a second use of the Savings movement.
test('card repayment competes without a second release',()=>{
 const g=goals[0],c={card:true,goals:[g],rows:[charge(g),...move('2027-01-15'),
  {date:'2027-01-12',amount:600,account:'travelvisa',providerAccountId:9004,payee:'Invented card expense',category:'Utilities'},
  {date:'2027-01-16',amount:600,account:'chequing-a',payee:'AB326 TFR-TO C/C',category:111,notes:'card payment: Invented card'},
  {date:'2027-01-16',amount:-600,account:'travelvisa',providerAccountId:9004,payee:'PAYMENT - THANK YOU',category:111}]};
 const {data,packet,error}=H.dataOf(world(c,END));assert.equal(error,null);
 const debit=packet.transactions.find(r=>r.amount===600&&r.date===g.date);
 const classified=F.classifyCurrentPeriodTransaction(debit,data.plan,{packet});
 console.log('card competitor',JSON.stringify({classified,surplus:view(data,END)}));
 assert.notEqual(classified.kind,'savings-item','the tagged cash expense remains spending');
 // Hand: groceries 150 + native expense 600 + card purchase 600 (repayment is not another purchase).
 assert.equal(view(data,END).terms?.household,1350,'both real expenses remain in household deduction');
 assert.equal(view(data,END).amount,650,'running');
 H.resetCaptures();const w=world(c,NEXT),ended=H.dataOf(w);assert.equal(ended.error,null);console.log('card finished',JSON.stringify(view(ended.data,NEXT)));
 assert.equal(view(ended.data,NEXT).amount,650,'finished');
 const refresh=H.capturedRecords().find(r=>r.content.kind==='closing'&&r.content.period.start===START);assert.equal(refresh?.content.publication.closeStackSurplus?.amount,650,'refresh');
 const input={data:H.canonicalOf(w,H.planOf(w)),payload:H.rawPayload(w,{captureCash:true}),accountMap:H.accountMapOf(w,{captureCash:true}),identity:H.identityOf(w),periods:[]};const timer=Pg.project(History.captureClosing(input,{now:()=>new Date(Date.parse(input.payload.fetchedAt)+60000)}));assert.equal(timer.content.publication.closeStackSurplus?.amount,650,'timer');
});
