'use strict';
/* Invented hand before execution: 1000 pay - max(150 plan, 150 ordinary spending) = 850.
A pending +200 and matching -200 on one card/day have zero net once both disappear, neither posts.
The fresh current and finished periods should read 850, with no extra purchase or income, and both savers may close 850.
Two different known payees, or one known and one missing, are no pair; two missing ones (the real case) are.
The same cancellation must never release a lone +200, unequal amount, cross-account/day pair, or a pair with one half posted. */
const assert = require('node:assert/strict'), path = require('node:path');
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' },
  { eventId: 'hydro', payeePattern: 'Invented Hydro Co', atlasAccountId: 'chequing-a', direction: 'debit' }] };
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
if (!require('node:fs').existsSync(path.join(__dirname,'..','.git'))) Object.assign(process.env,{RENDER:'true',RENDER_GIT_COMMIT:'a'.repeat(40)});
const fs = require('node:fs'), exists = fs.existsSync;
fs.existsSync = p => typeof p === 'string' && [path.join(__dirname,'..','public','periods.json'),path.join(__dirname,'..','docs','connectivity','transaction-identity.json')].includes(path.resolve(p)) || exists(p);
const CASH = { 'chequing-a': [1001, 5000], 'chequing-b': [1002, 1000], savings: [1003, 1000] }, CARDS = { travelvisa: 2001, cashback: 2002 }, START = '2026-11-06';
const CATS = { Groceries: 501, Payroll: 507, Transfer: 508, Utilities: 510 };
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live', mappings: [
  ...Object.entries(CASH).map(([id, [n]]) => ({ providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: 'household-cash' })),
  ...Object.entries(CARDS).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'debts', id }, atlasRole: 'revolving-credit' }))] });
const canonical = () => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: 'Invented ' + id, structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: 0, limit: 8000, statementCloseDay: 17, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.entries(CASH).map(([id, [, value]]) => ({ id, label: 'Invented ' + id, value, evidenceDate: START, confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 1000, confidence: 'confirmed' }],
    bills: [],
    obligations: [],
    commitments: [], groups: [], funding: { options: [] },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [], opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } },
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 150, confidence: 'confirmed', from: ['Groceries'] }] } } });
const row = (acct, date, amount, payee, cat = 'Transfer', more) => ({ acct, date, amount, payee, cat, ...more });
const household = [...['2026-11-06','2026-11-20','2026-12-04','2026-12-18','2027-01-01'].map(d=>row('chequing-a',d,-1000,'Invented Employer','Payroll')),
  row('chequing-a','2026-12-18',150,'Invented Grocer','Groceries')];
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000);
function snapshot(rows, day, hour) {
  const when = new Date(at(day, hour) - 600000).toISOString(), seen = rows.map((r, i) => ({ ...r, id: r.uid ?? 500001 + i })).filter(r => r.date <= day);
  const stamp = { currency: 'cad', institution_name: 'Invented Bank', balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active' };
  const moved = id => seen.filter(r => r.acct === id && r.date >= START && !r.pending).reduce((sum, r) => sum + r.amount, 0);
  const named = id => ({ name: 'Invented ' + id, display_name: 'Invented ' + id });
  return { tags: [], recurring: [], categories: Object.entries(CATS).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: name === 'Transfer', exclude_from_budget: false, archived: false, is_group: false })),
    accounts: [...Object.entries(CASH).map(([id, [n, open]]) => ({ id: n, ...named(id), type: 'depository', subtype: 'checking', balance: (open - moved(id)).toFixed(2), limit: null, ...stamp })),
      ...Object.entries(CARDS).map(([id, n]) => ({ id: n, ...named(id), type: 'credit', subtype: 'credit card', balance: (500 + moved(id)).toFixed(2), limit: 8000, ...stamp }))],
    transactions: seen.map(r => ({ id: r.id, date: r.date, amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.unnamed ? null : r.payee, notes: r.notes || null, category_id: CATS[r.cat],
      plaid_account_id: CASH[r.acct]?.[0] || CARDS[r.acct], is_pending: !!r.pending, group_parent_id: null, status: 'reviewed', tag_ids: [], recurring_id: null, plaid_metadata: null })) };
}

const P = {start:'2026-12-18',end:'2026-12-31'}, JAN={start:'2027-01-01',end:'2027-01-14'};

const page=(d,p)=>driver.advise(d).payPeriodViews.find(v=>v.start===p.start);
const closes=s=>s.rows.map(r=>JSON.parse(r.record).content).filter(c=>c.kind==='closing'&&c.period.start===P.start).map(c=>c.publication.closeStackSurplus?.amount??null);
const pair=(positive=200,negative=-200,other={})=>[
 row('travelvisa','2026-12-31',positive,'Invented Shop','Groceries',{uid:600001,pending:true}),
 row('travelvisa','2026-12-31',negative,'Invented Shop','Groceries',{uid:600002,pending:true,...other})];
const expected=850;
let fails=0, count=0;
const eq=(actual,wanted,label)=>{count++;try{assert.deepEqual(actual,wanted);console.log('PASS',label,JSON.stringify(actual));}catch(e){fails++;console.log('FAIL',label,'expected',JSON.stringify(wanted),'got',JSON.stringify(actual));}};
async function one(name,before,after,release,closeExpected,runningExpected=850){
 const press=driver.session(),timer=driver.session();
 const read=(session,day,hour,rows,cap=false)=>session.refresh(canonical(),at(day,hour).toISOString(),snapshot([...household,...rows],day,hour),'ok',cap);
 for(const s of [press,timer]){
  await read(s,'2026-12-18',12,[]);
  const held=await read(s,'2026-12-31',12,before);
  const packet=held.data.liveOverlay?.currentPeriodActuals;
  eq(packet?.transactions?.filter(t=>t.pending&&Math.abs(t.amount)>=100).length,before.length,name+' held pending side count');
  console.log('HELD',name,page(held.data,P)?.stackSummary?.surplus?.amount,packet?.transactionCoverage,packet?.pendingCoverage);
 }
 const afterRead=await read(press,'2026-12-31',13,after);
 eq(!afterRead.data.liveOverlay?.retainedRefresh,release,name+' fresh running reading admitted');
 console.log('AFTER',name,page(afterRead.data,P)?.stackSummary?.surplus?.amount,afterRead.data.liveOverlay?.retainedRefresh?.attempt?.reason);
 if(release) eq(page(afterRead.data,P)?.stackSummary?.surplus?.amount,runningExpected,name+' current hand figure');
 // The independent timer has only the earlier pair, so it must decide it on its own. Restart both between held and close.
 if(name==='exact pair'){
  press.restart(); timer.restart();
  const repeat=await read(press,'2026-12-31',14,after);
  eq(!repeat.data.liveOverlay?.retainedRefresh,true,'cancelled pair still admitted after restart');
  eq(page(repeat.data,P)?.stackSummary?.surplus?.amount,expected,'cancelled pair no carry on next read');
 }
 const ended=await read(press,'2027-01-01',12,after,true);
 await timer.timed(canonical(),at('2027-01-01',13).toISOString(),snapshot([...household,...after],'2027-01-01',13),P);
 eq(closes(press),closeExpected,name+' refresh saved');
 eq(closes(timer),closeExpected,name+' timer saved');
 if(closeExpected.length){eq(page(ended.data,P)?.stackSummary?.surplus?.amount,expected,name+' finished hand figure');eq(page(ended.data,JAN)?.stackSummary?.surplus?.amount,expected,name+' new period unchanged');}
}
// Independent private-list proof seams: no real provider or household values.
function proofSeams(){
 const O=require('../scripts/period-open-rows'), M=require('../scripts/server-observation-memory');
 const p={ref:'invented-plus',account:'invented-card',date:P.end,amount:200}, n={...p,ref:'invented-minus',amount:-200};
 const first={start:P.start,asOf:P.end,checkedAt:'2026-12-31T20:00:00Z',windowStart:P.start,listStart:P.start,
   rows:[p,n],posted:[],pending:new Set([p.ref,n.ref]),present:new Set([p.ref,n.ref]),external:new Set(),
   creditAccounts:new Set([p.account]),creditSides:[p,n],synced:new Map([[p.account,P.end]])};
 const next={...first,start:JAN.start,asOf:JAN.start,checkedAt:'2027-01-01T20:00:00Z',rows:[],posted:[],pending:new Set(),present:new Set(),creditSides:[],synced:new Map([[p.account,JAN.start]])};
 const A='a'.repeat(64), B='b'.repeat(64), S=payeeSeal=>({payeeSeal}), N=unsealed=>({unsealed});
 for(const [name,a,b,cancels] of [['neither payee known',{},{},true],['same known payee',S(A),S(A),true],['different known payees',S(A),S(B),false],
   ['only the purchase named',S(A),{},false],['only the refund named',{},S(B),false],['bank names of an old picture, not comparable',N('not-comparable'),N('not-comparable'),false],
   ['same shown name only',N(A),N(A),true],['different shown names only',N(A),N(B),false],['one shown name only',N(A),{},false]]){
   const rows=[{...p,...a},{...n,...b}], before=O.advance(null,{...first,rows,creditSides:rows},P), l=O.advance(before,next,P);
   eq([...O.cancelledRefs(l,next,P)].length,cancels?2:0,name+(cancels?' cancels':' is no pair'));eq(O.judge(l,next,P).waits,!cancels,name+(cancels?' leaves no wait':' stays open'));
   eq(before.rows.some(row=>Object.hasOwn(row,'unsealed')),false,name+': the list keeps nothing new');
   // A restart can join the kept list with the later one, in either order.
   for(const j of [O.join(before,l),O.join(l,before)])eq([...O.cancelledRefs(j,next,P)].length,cancels?2:0,name+' after a join');
 }
 const old=more=>O.listed({liveOverlay:{currentPeriodActuals:{transactions:[{pending:true,coverageRef:'r',atlasAccountId:'c',date:P.end,amount:1,...more}]}}})[0];
 eq([old({}).unsealed,old({originalDescriptionKnown:true}).unsealed],[undefined,'not-comparable'],'an old picture without the seal says so');
 eq([/^[0-9a-f]{64}$/.test(old({displayedPayee:'Invented Shop'}).unsealed),old({displayedPayee:'Invented Shop'}).unsealed===old({displayedPayee:'Other Invented Shop'}).unsealed],[true,false],'a shown name only as a seal');
 const known=O.advance(null,first,P), cancelled=O.advance(known,next,P);
 eq([...O.cancelledRefs(cancelled,next,P)].sort(),[n.ref,p.ref].sort(),'pair decision proof in private list');
 eq(O.judge(cancelled,next,P).waits,false,'exact cancelled pair leaves no wait');
 for(const [name,altered] of [['incomplete list',{...next,windowStart:null}],['silent account',{...next,synced:new Map([[p.account,P.end]])}],
   ['bank-linked posted side',{...next,present:new Set([p.ref])}],['unlinked possible posted side',{...next,creditSides:[{...p,ref:'invented-new',date:JAN.start}]}]]){
   const l=O.advance(known,altered,P);eq([...O.cancelledRefs(l,altered,P)],[],name+' cannot cancel');eq(O.judge(l,altered,P).waits,true,name+' retains open wait');
 }
 const suspected=structuredClone(known); suspected.rows.find(row=>row.ref===p.ref).successors=['another-native-ref'];
 eq([...O.cancelledRefs(O.advance(suspected,next,P),next,P)],[],'previous possible successor defeats cancellation');
 const partial=O.advance(null,{...first,windowStart:null},P);
 eq([...O.cancelledRefs(O.advance(partial,next,P),next,P)],[],'incomplete first read cannot prove a unique pair');
 const postedCheck={period:P,end:P.end,refs:[p.ref],openRows:known,purchaseCheck:{end:P.end,at:first.checkedAt,posted:[[p.ref,p.account,null]]}};
 eq(M.closeGap(postedCheck,next,null),'lost','genuinely posted ref in prior ledger still holds despite offset');
}
(async()=>{proofSeams();await driver.ready;
 await one('exact pair',pair(),[],true,[850]);
 const named=(a,b)=>pair().map((r,i)=>({...r,...[a,b][i]}));
 await one('both payees missing',named({payee:null},{payee:null}),[],true,[850]);
 await one('purchase and refund of two shops',named({},{payee:'Another Invented Shop'}),[],false,[]);
 await one('two shops without bank names',named({unnamed:true},{unnamed:true,payee:'Another Invented Shop'}),[],false,[]);
 await one('only the purchase named',named({},{payee:null}),[],false,[]);
 await one('only the refund named',named({payee:null},{}),[],false,[]);
 await one('lone purchase',pair().slice(0,1),[],false,[]);
 await one('different amount',pair(200,-175),[],false,[]);
 await one('different card',pair(200,-200,{acct:'cashback'}),[],false,[]);
 await one('different day',pair(200,-200,{date:'2026-12-30'}),[],false,[]);
 await one('negative half posted',pair(),[{...pair()[1],pending:false}],false,[]);
 await one('positive half posted',pair(),[{...pair()[0],pending:false}],true,[],650);
 await one('ambiguous three rows',[...pair(),{...pair()[0],uid:600003}],[],false,[]);
 await one('unlinked new posted opposite',pair(),[{...pair()[1],uid:600004,pending:false}],false,[]);
 const previous=pair().map(r=>({...r,date:'2026-12-30'}));
 await one('unlinked moved posted opposite',previous,[{...previous[1],uid:600005,date:'2026-12-31',pending:false}],false,[]);
 driver.close();console.log('RESULT',count-fails+'/'+count);if(fails)process.exitCode=1;
})().catch(e=>{console.error(e);driver.close();process.exitCode=1;});
