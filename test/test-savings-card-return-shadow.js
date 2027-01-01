'use strict';
// Sentence 5: Savings never repays the already-counted Budget list for
// Bills. Only a proved earlier actual repayment may stop a later grouped
// cross-card refund from being swallowed by phantom recipient debt.
const assert=require('node:assert/strict');
const h=require('./lib/cards-one-rule/household');
const table=require('./lib/cards-one-rule/table')(h), attacks=require('./lib/cards-one-rule/attack').cases(h);
const s45=attacks.find(x=>x.name.startsWith('2-S45.'));
const source=table.find(x=>x.issue===2785&&x.name.startsWith('a.'));
const D=h.cards.D,C=h.cards.C;
const earlier=s45.rows.filter(row=>['2026-12-19','2026-12-22'].includes(row.date))
  .map(row=>({...row,date:row.date==='2026-12-19'?'2026-12-10':'2026-12-12'}));
const cross=source.rows.map(row=>({...row,acct:row.acct===D?C:row.acct===C?D:row.acct,
  ...(row.notes?{notes:'card payment: MBNA'}:{})}));
const cases=[
  {name:'ordinary S45',rows:s45.rows,hand:[800,740,740,800,800]},
  {name:'later Bills',rows:s45.rows.filter(r=>r.date!=='2027-01-03').map(r=>r.date==='2026-12-29'?{...r,date:'2027-01-04'}:r),hand:[800,740,740,800,800]},
  {name:'Savings only',rows:s45.rows.filter(r=>['2026-12-19','2026-12-22'].includes(r.date)),hand:[800,740,740,800,800]},
  {name:'same period beyond list',rows:table.find(x=>x.issue==='payer'&&x.name.startsWith('e.')).rows,hand:[800,700,700,800,800]},
];
for(const [name,amt,proved,hand] of [['proved60',60,true,700],['proved40',40,true,720],
  ['proved20',20,true,740],['unproved60',60,false,740]]) {
  const rows=earlier.flatMap(r=>r.date==='2026-12-10'?[r]:r.amount<0&&!proved?[]:[{...r,amount:r.amount<0?-amt:amt}]).concat(cross);
  // First card was charged60. A proved Savings repayment leaves 0/20/40
  // actual debt, while the ordinary list remains60. The other card's
  // grouped 40 return can only cover that actual debt; the later full100
  // Bills payment therefore costs 100/80/60, never an invented Savings credit.
  cases.push({name,rows,hand:[740,hand,hand,800,800]});
}
// The prior ordinary card purchase is a genuine group child: the exact
// same-card 20 refund links back to its 60; Savings pays the net40.
// The subsequent cross-card credit must not disappear into that paid debt.
const grouped=earlier.flatMap(r=>r.date==='2026-12-10'?[{...r,group:2},{...r,date:'2026-12-11',amount:-20,group:2}]:[{...r,amount:r.amount<0?-40:40}]).concat(cross);
cases.push({name:'proved grouped partial recipient purchase',rows:grouped,hand:[760,700,700,800,800]});
(async()=>{await h.driver.ready;try{
  for(const {name,rows,hand} of cases) {
    const r=await h.play(rows,{plan:[200,0]});
    assert.deepEqual(['before','running','finished','next','later'].map(k=>r[k]),hand,name);
  }
  console.log('PASS '+cases.length+' Savings and cross-card refund households, both save routes');
}finally{h.driver.close();}})().catch(error=>{console.error(error);process.exitCode=1;});
