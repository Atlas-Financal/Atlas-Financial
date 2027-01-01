'use strict';
// Invented hand figures prepared before reading code: income 1200, Budget
// completely spent 400, one planned bill 28 => 772. A real second 28 debit
// remains Other => 744; an unrelated 29 debit => 743. Salary after payday
// 1200 minus planned Budget 400 => 800; no December debit travels there.
const assert=require('node:assert/strict'),{test,after,before}=require('node:test');
const H=require('./lib/refresh-household/house');
const driver=require('./lib/refresh-household/driver')(require('node:path').join(__dirname,'..'),{identity:H.identity});
const {execFileSync}=require('node:child_process');
const revision=execFileSync('git',['rev-parse','HEAD'],{cwd:__dirname,encoding:'utf8'}).trim();
Object.assign(process.env,{RENDER:'true',RENDER_GIT_COMMIT:revision});
driver.setMap({...H.accountMap,savingsLinks:undefined,mappings:H.accountMap.mappings.filter(r=>['chequing-a','chequing-b','savings'].includes(r.canonical.id)).map(r=>({...r,atlasRole:'household-cash'}))});
before(async()=>{await driver.ready});after(()=>driver.close());
const NAME='Invented subscription',LINK=8101, BANK='chequing-a';
const PERIOD={start:'2026-12-18',end:'2026-12-31'},DUE='2026-12-30';
const time=(d,h=8)=>H.day(d)*H.D+h*3600000;
function billRow(id,date,amount=28,extra={}){
 return {id,date,acct:BANK,cents:amount*100,cat:'Internet',payee:NAME,from:time(date),raw:{recurring_id:LINK},...extra};
}
function world(o){
 const data=H.canonical(),p=data.plan;
 data.debts=[];data.meta.asOf=p.opening.asOf=o.opening?'2026-12-30':'2026-11-20';
 p.opening.representedEvents=o.opening?[{id:'alpha',date:DUE,effectiveAsOf:DUE}]:[];
 p.startingCash.breakdown.forEach(r=>{r.evidenceDate=p.opening.asOf;});
 p.startingCash.heldElsewhere=[];
 delete p.savingsEarmarks;delete p.savingsPoolObservation;delete p.cardPurchaseCoverage;
 p.income=[{...p.income[0],anchor:'2026-11-20',amount:1200}];
 p.bills=[{id:'alpha',label:NAME,payee:NAME,day:Number((o.due||DUE).slice(8)),frequency:'monthly',amount:28,confidence:'confirmed',payingAccount:BANK}];
 p.budget.categories=[{...p.budget.categories[0],plannedPayday:400}];
 p.commitments=[];p.obligations=[];
 return data;
}
const view=(r,start=PERIOD.start)=>{
 const v=driver.advise(r.data).payPeriodViews.find(x=>x.start===start);
 return {surplus:v?.stackSummary.surplus.amount??null,
 bills:v?.bills?.filter(b=>b.id==='alpha').map(b=>[b.date,b.status,b.actual??null,b.stackBillAmount,b.paidState]),
 other:v?.budget?.categories?.find(x=>x.id==='other-spending')?.spent??null,
 overlay:r.data.liveOverlay?.currentPeriodActuals?.representedActuals?.filter(b=>b.id==='alpha').map(b=>[b.date,b.postedOn,b.actual,!!b.transactionId,b.settlementBasis])};
};
const saved=s=>s.rows.map(r=>JSON.parse(r.record).content).find(r=>r.kind==='closing'&&r.period.start===PERIOD.start)?.publication.closeStackSurplus?.amount??null;
async function play(o={}){
 const rule={eventId:'alpha',payeePattern:NAME,atlasAccountId:BANK,direction:'debit',lunchMoneyRecurringIds:[String(LINK)],
 ...(o.trust?{settlesWhen:'schedule-trust-on-due'}:{}),...(o.dateRule?{postingDateRule:o.dateRule}:{}),...(o.rule||{})};
 driver.setIdentity({...H.identity,rules:[H.identity.rules[0],rule]});
 const rows=[...['2026-11-20','2026-12-04',PERIOD.start,'2027-01-01'].map((date,i)=>({id:984000+i,date,acct:BANK,cents:-120000,cat:'Payroll',payee:'Invented Employer',from:time(date)})),
 {id:984010,date:'2026-12-19',acct:'chequing-b',cents:40000,cat:'Groceries',payee:'Invented grocer',from:time('2026-12-19')},
 ...(o.nextFilled?[{id:984013,date:'2027-01-01',acct:'chequing-b',cents:40000,cat:'Groceries',payee:'Invented grocer',from:time('2027-01-01')}]:[]),
 ...(o.rows??[billRow(984011,'2026-12-31')])];
 const s1=driver.session(),s2=driver.session();
 const args=(d,h=19)=>{const state=H.snapshot(rows,time(d,h));if(o.verifiedTag)state.tags.push({id:803,name:'bill verified'});return [world(o),H.iso(time(d,h)),state]};
 await s1.refresh(...args(PERIOD.end,18),'ok',false);await s2.refresh(...args(PERIOD.end,18),'ok',false);
 const running=await s1.refresh(...args(PERIOD.end),'ok',false);await s2.refresh(...args(PERIOD.end),'ok',false);
 s1.restart();s2.restart();
 const finish=o.finish||'2027-01-02';
 const finished=await s1.refresh(...args(finish));
 await s2.refresh(...args(finish),'ok',false);await s2.timed(...args(finish,21),PERIOD);
 const a=view(running),b=view(finished),n=view(finished,'2027-01-01');
 return {tuple:[a.surplus,b.surplus,saved(s1),saved(s2),n.surplus],a,b,cap:finished.cap,notes:s2.notes};
}
// The explicit restricted calendar is an existing supported rule. A schedule-only
// Paid basis has already deducted this amount; binding its unique native receipt
// does not grant an off-window payment any authority. Ordinary non-trusted rules
// still keep their own incumbent date/price rules. Two equal indistinguishable
// receipts must remain separately counted; without a unique bill receipt a
// real opening-attested close can also wait, rather than fabricate a Paid tick.
const restrictive={trust:true,dateRule:'weekend-next-business-day'};
const cases=[
 ['scheduled trust with direct recurring link, incumbent',{trust:true},[772,772,772,772,800]],
 ['schedule trust with same-day explicit rule',{trust:true,dateRule:'same-day'},[772,772,772,772,800]],
 ['schedule trust with supported weekend rule',{...restrictive},[772,772,772,772,800]],
 ['schedule trust with optional native pairing not yet read',{trust:true,rule:{settlementFrom:'lunchmoney-matched-occurrences'}},[772,772,772,772,800]],
 ['ordinary opening-attested next-day linked, incumbent',{opening:true},[772,772,772,772,800]],
 ['opening-attested plus trust, default date rule, incumbent',{opening:true,trust:true},[772,772,772,772,800]],
 ['opening-attested due-day linked, incumbent',{opening:true,rows:[billRow(984011,DUE)]},[772,772,772,772,800]],
 ['schedule trust with two actual charges on different dates: due-day wins',{...restrictive,rows:[billRow(984011,DUE),billRow(984012,'2026-12-31')]},[744,744,744,744,800]],
 ['schedule trust with two identical next-day linked debits: only one covers bill',{...restrictive,rows:[billRow(984011,'2026-12-31'),billRow(984012,'2026-12-31')]},[744,744,744,744,800]],
 ['three identical next-day linked debits, two stay spent',{...restrictive,rows:[billRow(984011,'2026-12-31'),billRow(984012,'2026-12-31'),billRow(984014,'2026-12-31')]},[716,716,716,716,800]],
 ['two linked distinct off-days in same period, earliest alone covers bill',{...restrictive,rows:[billRow(984011,'2026-12-29'),billRow(984012,'2026-12-31')]},[744,744,744,744,800]],
 ['same price rival with unlinked name, no new suppression',{...restrictive,rows:[billRow(984011,'2026-12-31'),billRow(984012,'2026-12-31',28,{raw:{}})]},[716,716,716,716,800]],
 ['schedule trust, different amount despite native link',{...restrictive,rows:[billRow(984011,'2026-12-31',29)]},[743,743,743,743,800]],
 ['schedule trust, different payee despite native link',{...restrictive,rows:[billRow(984011,'2026-12-31',28,{payee:'Invented other'})]},[744,744,744,744,800]],
 ['schedule trust, no recurring link, same price and name',{...restrictive,rows:[billRow(984011,'2026-12-31',28,{raw:{}})]},[744,744,744,744,800]],
 ['schedule trust, month but outside two-day window',{...restrictive,rows:[billRow(984011,'2026-12-25')]},[744,744,744,744,800]],
 ['schedule trust, unrelated extra after separately proved bill',{...restrictive,rows:[billRow(984011,'2026-12-31'),billRow(984012,'2026-12-31',29,{raw:{},payee:'Invented other'})]},[743,743,743,743,800]],
 ['schedule trust, verified tag and linked next-day debit',{...restrictive,verifiedTag:true,rows:[billRow(984011,'2026-12-31',28,{tag:803})]},[772,772,772,772,800]],
 ['schedule trust, debit one day early',{...restrictive,rows:[billRow(984011,'2026-12-29')]},[772,772,772,772,800]],
 ['schedule trust, next-day receipt after payday, once in prior period',{...restrictive,due:'2026-12-31',nextFilled:true,rows:[billRow(984011,'2027-01-01')]},[772,772,772,772,800]],
 ['schedule trust, genuine second receipt after payday stays in next Budget',{...restrictive,due:'2026-12-31',nextFilled:true,rows:[billRow(984011,'2026-12-31'),billRow(984012,'2027-01-01')]},[772,772,772,772,772]],
 ['schedule trust, receipt three days late across payday stays in next Budget',{...restrictive,due:'2026-12-31',finish:'2027-01-04',nextFilled:true,rows:[billRow(984011,'2027-01-03')]},[772,772,772,772,772]],
 ['opening-attested ambiguous two receipts, incumbent wait',{opening:true,rows:[billRow(984011,'2026-12-31'),billRow(984012,'2026-12-31')]},[716,716,null,null,800]],
 ['opening-attested unknown receipt plus unrelated extra, incumbent wait',{opening:true,rows:[billRow(984011,'2026-12-31',29,{raw:{},payee:'Invented other'})]},[743,743,null,null,800]],
];
for(const [name,o,expected] of cases)test(name,async()=>{
 const got=await play(o);
 console.log(name,JSON.stringify(got));
 assert.deepEqual(got.tuple,expected);
});

// A complete *short* bank list is not a complete month: it cannot establish
// that the later linked debit was the one planned debit, not a second charge.
test('short observation window never authorizes a new native binding',()=>{
 const A=require('./acceptance/harness');
 const w=A.baseWorld('2026-12-31');
 w.income=[{...w.income[0],anchor:PERIOD.start,amount:1200}];
 w.bills=[{id:'alpha',label:NAME,payee:NAME,day:30,frequency:'monthly',amount:28,confidence:'confirmed',payingAccount:BANK,
   rule:{settlesWhen:'schedule-trust-on-due',postingDateRule:'weekend-next-business-day',lunchMoneyRecurringIds:[String(LINK)]}}];
 w.windowStart='2026-12-28';
 w.transactions=[A.lm({id:984011,account:BANK,date:'2026-12-31',amount:28,category:'Groceries',payee:NAME,raw:{recurring_id:LINK}})];
 A.resetCaptures();
 const r=A.dataOf(w);if(r.error)throw r.error;
 const hit=r.packet?.representedActuals?.find(b=>b.id==='alpha'&&b.date===DUE);
 assert.ok(hit,'schedule-only Paid survives');
 assert.equal(hit.transactionId,undefined,'the short bank list proves no unique receipt');
 assert.equal(hit.settlementBasis,'schedule-trust-on-due');
});
