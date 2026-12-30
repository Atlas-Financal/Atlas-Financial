'use strict';
// #2796 review remark 1: a new bank reference, amount and date are not proof
// that the old pending debit has settled. Keep each possibly related item open
// without assigning its payment or moving any amount between periods.
// Invented household: 2,000 pay, 300 groceries => 1,700 before the debit.
const { test, before, after } = require('node:test'), assert = require('node:assert/strict');
const { at, row, play, span, ready, close, addDays } = require('./lib/two-savers');
const { LIMIT_DAYS } = require('../scripts/period-open-rows');
before(ready); after(close);
const DAY='2026-12-31', MOVE='2027-01-02', POST='2027-01-12', GIVE_UP=addDays(MOVE,LIMIT_DAYS);
const food=(acct,date,amount,more={})=>row(acct,date,amount,{cat:'Groceries',payee:'Invented Grocer',...more});
const FOOD=[food('chequing-b','2026-12-20',300),food('chequing-b','2027-01-01',300,{from:at('2027-01-01',0)})];
const held=(more={})=>food('chequing-b',DAY,100,{id:9801,pending:true,plaid:'old1',until:at(MOVE,5),...more});
const candidate=(until=POST,more={})=>food('chequing-b',MOVE,130,{id:9811,pending:true,plaid:'new1',from:at(MOVE,5),until:at(until,8),...more});
const post=(date=DAY,day=POST,more={})=>food('chequing-b',date,130,{id:9821,plaid:'post1',pplaid:'new1',from:at(day,8),...more});
const days=last=>['2026-12-29',...span(DAY,last)];
const filter=process.argv[2]||'', it=(name,run)=>test(name,{skip:!name.includes(filter)},run);
async function run(rows,last,expect,earliest,latest,options={}){
  const got=await play([...FOOD,...rows],{days:days(last),restart:['2027-01-03','2027-01-08','2027-01-11'],...options});
  for(const saver of ['refresh','timer']){
    assert.deepEqual(got[saver][1],{amount:expect,final:true},saver+' December amount');
    assert.ok(got.first[saver]>=earliest && got.first[saver]<=latest,saver+' first final '+got.first[saver]);
  }
  console.log(JSON.stringify({expect,first:got.first,refresh:got.refresh,timer:got.timer,page:got.page}));
  return got;
}
it('changed ref, amount, date, posts late in December after restarts',async()=>{
  // Old 100 disappears January 2; the new pending 130 must not give up
  // after five days. The bank posts 130 with the December date on January 12.
  const got=await run([held(),candidate(),post()], '2027-01-16',1570,POST,'2027-01-13');
  for(const saver of ['refresh','timer']) assert.deepEqual(got[saver][2],{amount:1700,final:true});
});
it('same ref date and amount moves; posts in December',async()=>{
  const got=await run([held(),candidate('2027-01-04',{id:9801,plaid:'old1'}),
    post(DAY,'2027-01-04',{pplaid:'old1'})],'2027-01-06',1570,'2027-01-04','2027-01-05');
  assert.equal(got.page['2027-01-04'],1570);
});
it('new possible ref posts in January; December not charged',async()=>{
  const got=await run([held(),candidate('2027-01-04'),post(MOVE,'2027-01-04')],
    '2027-01-16',1700,GIVE_UP,'2027-01-08');
  for(const saver of ['refresh','timer']) assert.deepEqual(got[saver][2],{amount:1570,final:true});
});
it('no successor: preserve five-day rule and old archived amount after late posting',async()=>{
  const got=await run([held(),post(DAY,POST,{pplaid:undefined})],
    '2027-01-13',1700,GIVE_UP,GIVE_UP);
  // A late proved row can change the current page, never the prior record.
  assert.equal(got.page[POST],1570);
});
it('unrelated pending: coexisting same-account row, other account and opposite direction',async()=>{
  const independent=food('chequing-b','2027-01-01',130,{id:9812,pending:true,plaid:'separate1',from:at('2027-01-01',0)});
  const otherAccount=food('chequing-a',MOVE,130,{id:9813,pending:true,plaid:'separate2',from:at(MOVE,5)});
  const otherDirection=food('chequing-b',MOVE,-130,{id:9814,pending:true,plaid:'separate3',from:at(MOVE,5)});
  await run([held(),independent,otherAccount,otherDirection],'2027-01-08',1700,GIVE_UP,GIVE_UP);
});
it('possible successor vanishes; its own five-day wait, not a settlement',async()=>{
  const gone='2027-01-04', wait=addDays(gone,LIMIT_DAYS);
  // Candidate disappears at 8am; the midnight timer first misses it on the next day.
  // Neither route may save before five more days; a restarted reader may also wait to Jan10.
  await run([held(),candidate(gone)], '2027-01-10',1700,wait,addDays(wait,1));
});
it('pending split parts keep existing same-period money once',async()=>{
  // Two proved split rows in December, 40+60. Each stays pending until its
  // own ledger row posts Jan5; then exactly 100, never the parent again.
  const split=(id,amount,pending,from,until)=>food('chequing-b',DAY,amount,{
    id,pending,from:at(from,8),...(until?{until:at(until,8)}:{}),raw:{split_parent_id:9801}});
  const splitDay='2027-01-02', posted='2027-01-05';
  await run([held({until:at(splitDay,8)}),split(9811,40,true,splitDay,posted),split(9812,60,true,splitDay,posted),
    split(9811,40,false,posted),split(9812,60,false,posted)], '2027-01-10',1600,posted,'2027-01-10');
});

it('private open list: joined/restarted uncertainty, exact days, stale read cannot invent a loss',()=>{
  const Open=require('../scripts/period-open-rows'), period={ start:'2026-12-18',end:DAY };
  const seal='a'.repeat(64);
  const old={ref:'old',account:'a',date:DAY,amount:100,payeeSeal:seal};
  const knownOther={ref:'other',account:'a',date:'2027-01-01',amount:90,payeeSeal:seal};
  const maybe={ref:'new',account:'a',date:MOVE,amount:130,payeeSeal:seal};
  const reading=(date,rows,hour='20')=>({ checkedAt:date+'T'+hour+':00:00Z',listStart:period.start,
    synced:new Map([['a',date]]),present:new Set(rows.map(row=>row.ref)),rows,pending:new Set(rows.map(row=>row.ref)) });
  const before=Open.advance(null,reading(DAY,[old]),period);
  const coexisted=Open.advance(before,reading('2027-01-01',[old,knownOther]),period);
  const restarted=Open.join(before,JSON.parse(JSON.stringify(coexisted)));
  let list=Open.advance(restarted,reading(MOVE,[knownOther,maybe]),period);
  assert.equal(list.rows.find(row=>row.ref==='other'),undefined,'coexisting ref stays outside');
  assert.equal(list.rows.find(row=>row.ref==='old').done,undefined,'old ref is unproved, not settled');
  assert.equal(list.rows.find(row=>row.ref==='new').possible,true,'possible distinct wait only');
  assert.deepEqual(list.rows.find(row=>row.ref==='old').successors,['new'],'old gets one observation cohort');
  const later={ref:'later',account:'a',date:'2027-01-04',amount:10,payeeSeal:seal};
  const different={ref:'different',account:'a',date:MOVE,amount:130,payeeSeal:'b'.repeat(64)};
  const unknown={ref:'unknown',account:'a',date:MOVE,amount:130};
  const independent=Open.advance(restarted,reading(MOVE,[knownOther,different,unknown]),period);
  assert.equal(independent.rows.find(row=>row.ref==='different'||row.ref==='unknown'),undefined,'different/unknown bank payee cannot follow');
  const legacy=Open.advance({ ...before, rows:[{...old,payeeSeal:undefined},{...maybe,payeeSeal:undefined,possible:true,listed:DAY+'T20:00:00Z'}] },
    reading(MOVE,[maybe]),period);
  assert.equal(legacy.rows.find(row=>row.ref==='new'),undefined,'legacy unknown possible row cannot stretch old wait');
  // A still-listed replacement prevents the old row's fifth-day release.
  const gone='2027-01-04'; for(const day of span('2027-01-03',addDays(gone,LIMIT_DAYS-1))){
    const r=reading(day,day<gone?[knownOther,maybe]:[knownOther,later]); list=Open.advance(list,r,period);
    assert.equal(list.rows.find(row=>row.ref==='later'),undefined,'one step, never a chain');
    assert.equal(Open.judge(list,r,period).waitsForMissing,true,day);
  }
  const fifth=reading(addDays(gone,LIMIT_DAYS),[knownOther]); list=Open.advance(list,fifth,period);
  assert.equal(Open.judge(list,fifth,period).waitsForMissing,false,'five distinct subsequent delivery days');
  // A timer can read before the retained picture that the other saver
  // already published. It cannot call an old row missing before its own
  // more recent observation.
  const newer=Open.advance(coexisted,reading(MOVE,[old,knownOther]),period);
  const stale=Open.advance(newer,reading(MOVE,[maybe,knownOther],'10'),period);
  assert.equal(stale.rows.find(row=>row.ref==='new'),undefined,'no earlier loss inferred');
});

it('posted same bank payee consumes the one step, not proof of the old ref',()=>{
  const Open=require('../scripts/period-open-rows'), period={start:'2026-12-18',end:DAY},seal='c'.repeat(64);
  const old={ref:'old',account:'a',date:DAY,amount:100,payeeSeal:seal}, posted={ref:'posted',account:'a',date:DAY,amount:100,payeeSeal:seal};
  const next={ref:'next',account:'a',date:'2027-01-02',amount:10,payeeSeal:seal};
  const read=(date,rows,postedRows=[])=>({checkedAt:date+'T20:00:00Z',listStart:period.start,synced:new Map([['a',date]]),
    present:new Set([...rows,...postedRows].map(x=>x.ref)),pending:new Set(rows.map(x=>x.ref)),rows,posted:postedRows});
  const a=Open.advance(null,read(DAY,[old]),period), b=Open.advance(a,read('2027-01-01',[],[posted]),period);
  assert.deepEqual(b.rows[0].successors,['posted']); assert.equal(b.rows[0].done,undefined);
  const c=Open.advance(b,read(MOVE,[next],[posted]),period);
  assert.equal(c.rows.find(row=>row.ref==='next'),undefined);
});

it('one uniquely eligible step: simultaneous pending and posted candidates are ambiguous',()=>{
  const Open=require('../scripts/period-open-rows'), period={start:'2026-12-18',end:DAY},seal='d'.repeat(64);
  const old={ref:'old',account:'a',date:DAY,amount:100,payeeSeal:seal};
  const pending={ref:'new',account:'a',date:MOVE,amount:130,payeeSeal:seal};
  const posted={ref:'posted',account:'a',date:DAY,amount:100,payeeSeal:seal};
  const newer={ref:'future',account:'a',date:'2027-01-03',amount:10,payeeSeal:seal};
  const read=(date,rows,posts=[])=>({checkedAt:date+'T20:00:00Z',listStart:period.start,synced:new Map([['a',date]]),
    present:new Set([...rows,...posts].map(x=>x.ref)),pending:new Set(rows.map(x=>x.ref)),rows,posted:posts});
  const a=Open.advance(null,read(DAY,[old]),period);
  const still=Open.advance(a,read('2027-01-01',[old,pending],[posted]),period);
  assert.ok(Open.judge(still,read('2027-01-01',[old,pending],[posted]),period).waits,'actual original still pending');
  assert.equal(still.rows[0].successors,undefined,'no chance consumed while the original remains listed');
  const b=Open.advance(a,read(MOVE,[pending],[posted]),period);
  assert.deepEqual(b.rows[0].successors,['new','posted']); assert.equal(b.rows[0].done,undefined);
  assert.equal(b.rows.find(x=>x.ref==='new'),undefined,'ambiguous: no pending successor assigned');
  const c=Open.advance(b,read('2027-01-03',[pending,newer],[posted]),period);
  assert.equal(c.rows.find(x=>x.ref==='future'),undefined,'one chance consumed; no later chain');
});
for(const [kind,frequency,linked] of [['posts',3,false],['vanish',1,false],['vanish',3,false],['vanish',7,false],['vanish',10,false],['vanish',1,true]]) {
  it('desk '+kind+' every '+frequency+(linked?' linked':' unlinked'),async()=>{
    const from='2027-01-01', rows=[held({until:at(from,5)})];
    if(kind==='posts') rows.push(food('chequing-b',DAY,100,{id:9802,plaid:'desk-old-post',from:at(from,8)}));
    const ds=span(from,'2027-01-28');
    for(let i=0;i<ds.length;i+=frequency) {
      const day=ds[i], when=ds[i+2]||'2027-01-30', id=9900+i*2, ref='desk-repeat'+i;
      rows.push(food('chequing-b',day,10,{id,pending:true,plaid:ref,from:at(day,8),until:at(when,8)}),
        food('chequing-b',day,10,{id:id+1,plaid:'desk-posted'+i,from:at(when,8),...(linked?{pplaid:ref}:{})}));
    }
    const got=await run(rows,'2027-01-28',kind==='posts'?1600:1700,'2027-01-06','2027-01-09',{restart:[]});
    if(kind==='posts') for(const saver of ['refresh','timer']) assert.deepEqual(got[saver][2],{amount:1650,final:true},saver+' January');
  });
}
