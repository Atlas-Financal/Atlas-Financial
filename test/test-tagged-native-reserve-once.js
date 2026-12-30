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
 // JOB43: a competing occurrence need not have an equal-sized individual debit.
 {name:'parts two posted charges',goals:goals.slice(0,2),rows:[charge(goals[0]),...move('2027-01-15'),{...charge(goals[1]),amount:300},{...charge(goals[1]),amount:300}],extra:1200},
 {name:'parts only 300 of 600',goals:goals.slice(0,2),rows:[charge(goals[0]),...move('2027-01-15'),{...charge(goals[1]),amount:300}],extra:900},
 {name:'parts three charges across two windows',goals:goals.slice(0,2),rows:[charge(goals[0]),...move('2027-01-15'),{...charge(goals[1]),amount:300},{...charge(goals[1]),amount:200},{...charge(goals[1]),amount:100}],extra:1200},
 {name:'parts tagged group header',goals:goals.slice(0,2),rows:[charge(goals[0]),...move('2027-01-15'),
  {...charge(goals[1]),id:991011,raw:{is_group:true,children:[{id:991012},{id:991013}]}},
  {...charge(goals[1]),id:991012,amount:300,tagIds:[],raw:{group_parent_id:991011}},
  {...charge(goals[1]),id:991013,amount:300,tagIds:[],raw:{group_parent_id:991011}}],extra:1200},
 {name:'parts ledger split',goals:goals.slice(0,2),rows:[charge(goals[0]),...move('2027-01-15'),
  {...charge(goals[1]),id:991001,tagIds:[],raw:{has_children:true}},
  {...charge(goals[1]),id:991002,amount:300,raw:{parent_id:991001}},
  {...charge(goals[1]),id:991003,amount:300,raw:{parent_id:991001}}],extra:1200},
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
// JOB54: an exact tag proves the native identity independently of an
// unconfirmed anchor. A genuinely unresolved tag never supplies that proof.
const anchorBill={...goals[0],kind:'yearly-bill'};
cases.push(
 {name:'JOB54 confirmed tag despite unconfirmed anchor',unconfirmedAnchor:true,goals:[anchorBill],rows:[charge(anchorBill),...move('2027-01-15')],extra:0},
 {name:'JOB54 unresolved tag and unconfirmed anchor',unconfirmedAnchor:true,unresolvedTag:true,goals:[anchorBill],rows:[charge(anchorBill),...move('2027-01-15')],extra:600},
 {name:'JOB54 two payments one move despite unconfirmed anchor',unconfirmedAnchor:true,goals:[anchorBill],rows:[charge(anchorBill),...move('2027-01-15'),{...charge(anchorBill),date:'2027-01-16'}],extra:1200},
);
// JOB63: a named reserve supports only the goals explicitly assigned to
// that pool, not every independently relieved occurrence in a wide window.
const reservedBill={...goals[0],kind:'yearly-bill'};
const adjacentFinished={...goals[1],kind:'commitment',date:'2027-01-14'};
const adjacentCharge={...charge(adjacentFinished),account:'chequing-b',amount:300};
cases.push(
 {name:'JOB63 adjacent finished goal outside reserved pool',goals:[reservedBill,adjacentFinished],poolGoals:[reservedBill],rows:[charge(reservedBill),...move('2027-01-15'),adjacentCharge],extra:0},
 {name:'JOB63 equal amount outside pool in same Bills account',goals:[reservedBill,adjacentFinished],poolGoals:[reservedBill],rows:[charge(reservedBill),...move('2027-01-15'),charge(adjacentFinished)],extra:0},
 {name:'JOB63 equal amount own pool in same Bills account',goals:[reservedBill,adjacentFinished],poolGoals:[reservedBill,adjacentFinished],rows:[charge(reservedBill),...move('2027-01-15'),charge(adjacentFinished)],extra:600},
 {name:'JOB63 adjacent finished own pool rival',goals:[reservedBill,adjacentFinished],poolGoals:[reservedBill,adjacentFinished],rows:[charge(reservedBill),...move('2027-01-15'),adjacentCharge],extra:600},
 {name:'JOB63 two own payments one move',goals:[reservedBill],poolGoals:[reservedBill],rows:[charge(reservedBill),...move('2027-01-15'),{...charge(reservedBill),date:'2027-01-16'}],extra:1200},
 {name:'JOB63 unlisted source still no release',goals:[reservedBill],poolGoals:[reservedBill],rows:[charge(reservedBill),...move('2027-01-15','AB321','savings-dont-touch')],extra:600},
 {name:'JOB63 equal unknown remains rival',goals:[reservedBill],poolGoals:[reservedBill],unknownGoal:true,rows:[charge(reservedBill),...move('2027-01-15'),{...charge(adjacentFinished),date:'2027-01-17',tagIds:[899]}],extra:1200},
 {name:'JOB63 mixed outside and unknown stays rival',goals:[reservedBill,adjacentFinished],poolGoals:[reservedBill],unknownGoal:true,rows:[charge(reservedBill),...move('2027-01-15'),{...charge(adjacentFinished),date:'2027-01-17',tagIds:[adjacentFinished.tag,899]}],extra:1200},
 {name:'JOB63 unknown goal remains rival',goals:[reservedBill],poolGoals:[reservedBill],unknownGoal:true,rows:[charge(reservedBill),...move('2027-01-15'),{...charge(adjacentFinished),date:'2027-01-17',amount:300,tagIds:[899]}],extra:900},
);
function world(c,day){const w=H.baseWorld(day);w.income=[{...w.income[0],anchor:START,amount:2000}];w.savingsPool={};w.accounts.find(a=>a.id==='savings').value=5000;w.accounts.find(a=>a.id==='chequing-a').value=5000;
 w.budget=[{...w.budget[0],plannedPayday:400},...c.goals.filter(g=>!g.kind||g.kind==='budget-reserve').map(g=>({id:g.id,label:'Invented '+g.id,class:'reserve',plannedAmount:600,planningDate:g.date,confidence:'confirmed',from:[]}))];
 w.bills=c.goals.filter(g=>g.kind==='yearly-bill').map(g=>({id:g.id,label:'Invented '+g.id,amount:600,frequency:'yearly',month:1,day:Number(g.date.slice(-2)),firstDue:g.date,jointCash:false,confidence:'confirmed'}));
 w.commitments=c.goals.filter(g=>['commitment','group'].includes(g.kind)).map(g=>({id:g.kind==='group'?g.id+'-member':g.id,label:'Invented '+g.id,date:g.date,amount:600,confidence:'confirmed',sinkingFund:true,...(g.kind==='group'?{group:g.id}: {})}));
 w.groups=c.goals.filter(g=>g.kind==='group').map(g=>({id:g.id,label:'Invented '+g.id}));
 w.tags=c.goals.map(g=>({id:g.tag,name:'Invented '+g.id}));w.links=c.goals.map(g=>({tagId:g.tag,goalRef:{kind:g.kind||'budget-reserve',id:g.id},occurrenceDate:c.unresolvedTag?'2027-01-10':g.date,effectiveFrom:g.from,effectiveThrough:g.through}));
 if(c.unknownGoal){w.tags.push({id:899,name:'Invented unknown goal'});w.links.push({tagId:899,goalRef:{kind:'commitment',id:'missing'},occurrenceDate:'2027-01-17',effectiveFrom:'2027-01-10',effectiveThrough:'2027-01-30'});}
 w.planPatch=p=>{p.savingsEarmarks.pools[0].goalRefs=(c.poolGoals||c.goals).map(g=>({kind:g.kind||'budget-reserve',id:g.id}));if(c.unconfirmedAnchor)p.savingsEarmarks.history=[];};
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

// An observed pending competing part is a possible claim, never proof of a release.
test('parts pending competing claimant',()=>{const c={goals:goals.slice(0,2),rows:[charge(goals[0]),...move('2027-01-15'),{...charge(goals[1]),amount:300,pending:true}]};
 H.resetCaptures();const r=H.dataOf(world(c,END));assert.equal(r.error,null);const v=view(r.data,END);const packet=r.packet;const debit=packet.transactions.find(t=>t.amount===600&&t.date===goals[0].date);const cls=F.classifyCurrentPeriodTransaction(debit,r.data.plan,{packet});console.log('pending',JSON.stringify({v,cls}));assert.equal(cls.householdSpending,true,'first debit remains real spending');assert.equal(v.amount,950,'pending 300 and real 600 are held in the period');
 const w=world(c,NEXT),ended=H.dataOf(w);assert.equal(ended.error,null);const finished=view(ended.data,NEXT);assert.equal(finished.amount,950,'finished reserves the pending cash too');
 const refresh=H.capturedRecords().find(r=>r.content.kind==='closing'&&r.content.period.start===START);const saved=refresh?.content.publication.closeStackSurplus?.amount;assert.equal(saved,950,'refresh');
 const input={data:H.canonicalOf(w,H.planOf(w)),payload:H.rawPayload(w,{captureCash:true}),accountMap:H.accountMapOf(w,{captureCash:true}),identity:H.identityOf(w),periods:[]};const timer=Pg.project(History.captureClosing(input,{now:()=>new Date(Date.parse(input.payload.fetchedAt)+60000)}));const timed=timer.content.publication.closeStackSurplus?.amount;assert.equal(timed,950,'timer');console.log('pending close',JSON.stringify({finished,saved,timed}));});

// JOB49: another already relieved occurrence is a rival even on a card, with
// a repayment after both links' windows or in parts rather than one 600 debit.
function cardRepayment(date,amount,ref){return [{date,amount,account:'chequing-a',payee:ref+' TFR-TO C/C',category:111,notes:'card payment: Invented card'},
 {date,amount:-amount,account:'travelvisa',providerAccountId:9004,payee:'PAYMENT - THANK YOU',category:111}];}
for(const [name,other,repay,want] of [
 ['repayment after both windows',{...goals[1],kind:'commitment',date:'2027-01-18',through:'2027-01-19'},cardRepayment('2027-01-21',600,'AB329'),1250],
 ['repayment in parts inside windows',{...goals[1],kind:'commitment',date:'2027-01-14'},[...cardRepayment('2027-01-16',300,'AB329'),...cardRepayment('2027-01-17',300,'AB330')],650],
]) test('JOB49 card '+name,()=>{
 const g={...goals[0],kind:'yearly-bill'},c={card:true,goals:[g,other],rows:[charge(g),...move('2027-01-15'),{...charge(other),account:'travelvisa',providerAccountId:9004},...repay]};
 H.resetCaptures();const {data,packet,error}=H.dataOf(world(c,END));assert.equal(error,null);
 const native=packet.transactions.find(r=>r.amount===600&&r.date===g.date), card=packet.transactions.find(r=>r.amount===600&&r.date===other.date);
 const nativeClass=F.classifyCurrentPeriodTransaction(native,data.plan,{packet}),cardClass=F.classifyCurrentPeriodTransaction(card,data.plan,{packet});
 console.log('JOB49',name,JSON.stringify({nativeClass,cardClass,surplus:view(data,END)}));
 assert.equal(nativeClass.householdSpending,true,'other relieved occurrence blocks native release');
 assert.equal(view(data,END).amount,want,'running');
 const w=world(c,NEXT),ended=H.dataOf(w);assert.equal(ended.error,null);assert.equal(view(ended.data,NEXT).amount,want,'finished');
 const refresh=H.capturedRecords().find(r=>r.content.kind==='closing'&&r.content.period.start===START);assert.equal(refresh?.content.publication.closeStackSurplus?.amount,want,'refresh');
 const input={data:H.canonicalOf(w,H.planOf(w)),payload:H.rawPayload(w,{captureCash:true}),accountMap:H.accountMapOf(w,{captureCash:true}),identity:H.identityOf(w),periods:[]};const timer=Pg.project(History.captureClosing(input,{now:()=>new Date(Date.parse(input.payload.fetchedAt)+60000)}));assert.equal(timer.content.publication.closeStackSurplus?.amount,want,'timer');
});

test('JOB49 insurance alone still releases one move',()=>{
 const g={...goals[0],kind:'yearly-bill'},c={goals:[g],rows:[charge(g),...move('2027-01-15')]};
 H.resetCaptures();const r=H.dataOf(world(c,END));assert.equal(r.error,null);assert.equal(view(r.data,END).amount,1600,'running');
 const w=world(c,NEXT),ended=H.dataOf(w);assert.equal(ended.error,null);assert.equal(view(ended.data,NEXT).amount,1850,'finished');
 const refresh=H.capturedRecords().find(r=>r.content.kind==='closing'&&r.content.period.start===START);assert.equal(refresh?.content.publication.closeStackSurplus?.amount,1850,'refresh');
 const input={data:H.canonicalOf(w,H.planOf(w)),payload:H.rawPayload(w,{captureCash:true}),accountMap:H.accountMapOf(w,{captureCash:true}),identity:H.identityOf(w),periods:[]};const timer=Pg.project(History.captureClosing(input,{now:()=>new Date(Date.parse(input.payload.fetchedAt)+60000)}));assert.equal(timer.content.publication.closeStackSurplus?.amount,1850,'timer');
});

// Other independently relieved cash occurrences need not live in Bills: a
// separate Savings debit or Weekly commitment also defeats inferred routing.
for(const [name,account] of [['Weekly commitment','chequing-b'],['direct reserve payment','savings']]) test('JOB49 '+name+' rival',()=>{
 const g={...goals[0],kind:'yearly-bill'},other={...goals[1],kind:'commitment'},c={goals:[g,other],rows:[charge(g),...move('2027-01-15'),{...charge(other),account,amount:300}]};
 H.resetCaptures();const r=H.dataOf(world(c,END));assert.equal(r.error,null);assert.equal(view(r.data,END).amount,1250,'running');
 const w=world(c,NEXT),ended=H.dataOf(w);assert.equal(ended.error,null);assert.equal(view(ended.data,NEXT).amount,1250,'finished');
 const refresh=H.capturedRecords().find(r=>r.content.kind==='closing'&&r.content.period.start===START);assert.equal(refresh?.content.publication.closeStackSurplus?.amount,1250,'refresh');
 const input={data:H.canonicalOf(w,H.planOf(w)),payload:H.rawPayload(w,{captureCash:true}),accountMap:H.accountMapOf(w,{captureCash:true}),identity:H.identityOf(w),periods:[]};const timer=Pg.project(History.captureClosing(input,{now:()=>new Date(Date.parse(input.payload.fetchedAt)+60000)}));assert.equal(timer.content.publication.closeStackSurplus?.amount,1250,'timer');
});

// The move's source is dated inside the rival window; the bank posts its
// corresponding destination leg a day later. Do not require the rival's
// window to contain both legs as the actual native admission does.
test('JOB49 rival window contains only move source day',()=>{
 const g={...goals[0],kind:'yearly-bill'},other={...goals[1],kind:'commitment',date:'2027-01-14',through:'2027-01-15'};
 const [out,incoming]=move('2027-01-15');const c={goals:[g,other],rows:[charge(g),out,{...incoming,date:'2027-01-16'},{...charge(other),account:'chequing-b',amount:300}]};
 H.resetCaptures();const r=H.dataOf(world(c,END));assert.equal(r.error,null);console.log('source-day rival',JSON.stringify(view(r.data,END)));
 assert.equal(view(r.data,END).amount,1250,'running');
 const w=world(c,NEXT),ended=H.dataOf(w);assert.equal(ended.error,null);assert.equal(view(ended.data,NEXT).amount,1250,'finished');
 const refresh=H.capturedRecords().find(r=>r.content.kind==='closing'&&r.content.period.start===START);assert.equal(refresh?.content.publication.closeStackSurplus?.amount,1250,'refresh');
 const input={data:H.canonicalOf(w,H.planOf(w)),payload:H.rawPayload(w,{captureCash:true}),accountMap:H.accountMapOf(w,{captureCash:true}),identity:H.identityOf(w),periods:[]};const timer=Pg.project(History.captureClosing(input,{now:()=>new Date(Date.parse(input.payload.fetchedAt)+60000)}));assert.equal(timer.content.publication.closeStackSurplus?.amount,1250,'timer');
});

// The broad rival test must never become a broad native admission. A unique
// equal-amount movement straddling the native window does not free the bill.
test('JOB49 native admission still requires both bank days',()=>{
 const g={...goals[0],kind:'yearly-bill',through:'2027-01-15'},[out,incoming]=move('2027-01-15');const c={goals:[g],rows:[charge(g),out,{...incoming,date:'2027-01-16'}]};
 H.resetCaptures();const r=H.dataOf(world(c,END));assert.equal(r.error,null);assert.equal(view(r.data,END).amount,1250,'running');
 const w=world(c,NEXT),ended=H.dataOf(w);assert.equal(ended.error,null);assert.equal(view(ended.data,NEXT).amount,1250,'finished');
 const refresh=H.capturedRecords().find(r=>r.content.kind==='closing'&&r.content.period.start===START);assert.equal(refresh?.content.publication.closeStackSurplus?.amount,1250,'refresh');
 const input={data:H.canonicalOf(w,H.planOf(w)),payload:H.rawPayload(w,{captureCash:true}),accountMap:H.accountMapOf(w,{captureCash:true}),identity:H.identityOf(w),periods:[]};const timer=Pg.project(History.captureClosing(input,{now:()=>new Date(Date.parse(input.payload.fetchedAt)+60000)}));assert.equal(timer.content.publication.closeStackSurplus?.amount,1250,'timer');
});
