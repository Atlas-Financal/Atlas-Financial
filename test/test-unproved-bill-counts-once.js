'use strict';
// #2723 revised lead ruling: invented payroll 1200, Budget 400, bill 90.
// A uniquely named, exact-amount and near-date debit holds once on the bill
// while running: 1200 - 90 - 400 = 710. It never settles the bill. Once
// the period ends, unverified payment becomes ordinary spending as on main:
// 1200 - 90 - 490 = 620. Two competing bills: 530. A proved bill counts
// once (710); under-Budget spending 200 + 90 gives 710 running, 820 ended.
const assert = require('node:assert/strict');
const { test, before, after } = require('node:test');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const H = require('./lib/refresh-household/house');
const createDriver = require('./lib/refresh-household/driver');
const root = path.join(__dirname, '..');
const OPENING = '2026-11-20';
const PERIOD = {start:'2026-12-18', end:'2026-12-31'};
const DATE = '2026-12-24';
const NAME = 'Invented Internet';
const BANK = 'chequing-a';
const revision = execFileSync('git', ['-c', 'safe.directory=' + root.replaceAll('\\', '/'), 'rev-parse', 'HEAD'], {cwd:root,encoding:'utf8'}).trim();
const rule = (id, name=NAME) => ({eventId:id, payeePattern:name, atlasAccountId:BANK, direction:'debit', lunchMoneyItemNames:[name + ' ' + id]});
const identity = {...H.identity, rules:[H.identity.rules[0], rule('bill-a')]};
const driver = createDriver(root, {identity});
Object.assign(process.env, {RENDER:'true', RENDER_GIT_COMMIT:revision});
driver.setMap({...H.accountMap, savingsLinks:undefined, mappings:H.accountMap.mappings.filter(r=>['chequing-a','chequing-b','savings'].includes(r.canonical.id)).map(r=>({...r, atlasRole:'household-cash'}))});
after(()=>driver.close());
before(async()=>{await driver.ready;});
const clock = (date,hour) => H.day(date)*H.D+hour*3600000;
function world(n, distinct=false, secondDate=24) {
  const data=H.canonical(); const {plan}=data;
  data.debts=[]; data.meta.asOf=plan.opening.asOf=OPENING;
  plan.startingCash.breakdown.forEach(r=>{r.evidenceDate=OPENING;}); plan.startingCash.heldElsewhere=[];
  delete plan.savingsEarmarks; delete plan.savingsPoolObservation; delete plan.cardPurchaseCoverage;
  plan.income=[{...plan.income[0],anchor:OPENING,amount:1200}];
  plan.bills=Array.from({length:n},(_,i)=>({id:i?'bill-b':'bill-a',label:i&&distinct?'Invented Water':NAME,day:i?secondDate:24,frequency:'monthly',amount:90,confidence:'confirmed',payingAccount:BANK}));
  plan.budget.categories=[{...plan.budget.categories[0],plannedPayday:400}]; plan.commitments=[]; plan.obligations=[];
  return data;
}
const saved = s => s.rows.map(r=>JSON.parse(r.record).content).find(r=>r.kind==='closing' && r.period.start===PERIOD.start)?.publication.closeStackSurplus?.amount ?? null;
const visible = (response,start=PERIOD.start) => {
  const v=driver.advise(response.data).payPeriodViews.find(p=>p.start===start);
  return {surplus:v?.stackSummary.surplus.amount??null, paid:v?.bills.filter(b=>b.date===DATE&&b.paidState==='paid').length??null};
};
async function play({n=1, spending=400, note, merchant=NAME, category='Internet', pending=false, extraRows=[], distinct=false, secondDate=24, postingDate=DATE, cents=9000}={}) {
  driver.setIdentity({...identity,rules:[H.identity.rules[0],rule('bill-a'),...(n===2?[rule('bill-b',distinct?'Invented Water':NAME)]:[])]});
  const rows=[...['2026-11-20','2026-12-04',PERIOD.start,'2027-01-01'].map((date,i)=>({id:975000+i,date,acct:BANK,cents:-120000,cat:'Payroll',payee:'Invented Employer',from:clock(date,8)})),
    {id:975010,date:'2026-12-19',acct:'chequing-b',cents:spending*100,cat:'Groceries',payee:'Invented Store',from:clock('2026-12-19',8)},
    {id:975011,date:postingDate,acct:BANK,cents,cat:category,payee:merchant,notes:note,pending,from:clock(postingDate,8)}, ...extraRows];
  const args=(date,hour=19)=>[world(n,distinct,secondDate),H.iso(clock(date,hour)),H.snapshot(rows,clock(date,hour))];
  const refresh=driver.session(),timer=driver.session();
  // The first process read may be invalidated; get the admitted reading.
  await refresh.refresh(...args(PERIOD.end,18),'ok',false); await timer.refresh(...args(PERIOD.end,18),'ok',false);
  const running=await refresh.refresh(...args(PERIOD.end),'ok',false); await timer.refresh(...args(PERIOD.end),'ok',false);
  refresh.restart(); timer.restart();
  const finished=await refresh.refresh(...args('2027-01-02'));
  await timer.refresh(...args('2027-01-02'),'ok',false); await timer.timed(...args('2027-01-02',21),PERIOD);
  const a=visible(running), b=visible(finished), next=visible(finished,'2027-01-01');
  return [a.surplus,b.surplus,saved(refresh),saved(timer),a.paid,b.paid,next.surplus];
}
// Hand figures above; next period reserves only Budget: 1200 - 400 = 800.
const cases=[
 ['same company and exact amount without proof',{},[710,620,620,620,0,0,800]],
 ['two independent ordinary bills, both uniquely held',{n:2,distinct:true,extraRows:[{id:975012,date:DATE,acct:BANK,cents:9000,cat:'Utilities',payee:'Invented Water',from:clock(DATE,9)}]},[620,440,440,440,0,0,800]],
 ['amount mismatch does not hold',{cents:9100},[619,619,619,619,0,0,800]],
 ['date mismatch does not hold',{postingDate:'2026-12-19'},[620,620,620,620,0,0,800]],
 ['two indistinguishable bills with one debit',{n:2},[530,530,530,530,0,0,800]],
 ['bill linked by explicit item note',{note:'item: '+NAME+' bill-a'},[710,710,710,710,1,1,800]],
 ['two bills with one explicitly linked',{n:2,note:'item: '+NAME+' bill-a'},[620,620,620,620,1,1,800]],
 ['two separate name-only debits',{extraRows:[{id:975012,date:DATE,acct:BANK,cents:9000,cat:'Internet',payee:NAME,from:clock(DATE,9)}]},[530,530,530,530,0,0,800]],
 ['one unrelated equal debit',{merchant:'Invented Other Store'},[620,620,620,620,0,0,800]],
 ['within the Budget pot',{spending:200},[710,820,820,820,0,0,800]],
];
for (const [label,opts,expected] of cases) test(label,async()=>{
  const actual=await play(opts); console.log(label,JSON.stringify({expected,actual})); assert.deepEqual(actual,expected);
});
