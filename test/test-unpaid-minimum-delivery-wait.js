'use strict';
const assert=require('node:assert/strict'),O=require('../scripts/period-open-rows');
const P={start:'2026-10-09',end:'2026-10-22'};
const mk=(day,a=day,b=day,more={})=>({checkedAt:day+'T19:00:00Z',windowStart:P.start,listStart:P.start,synced:new Map([['a',a],['b',b]]),rows:[],posted:[],present:new Set(),pending:new Set(),external:new Set(),cards:[],...more});
let list=null;const advance=r=>{list=O.advance(list,r,P);return O.minimumAbsenceAfterFive(P,{...O.judge(list,r,P),known:true,list},r)};
assert.equal(advance(mk(P.end)),false);
for(const day of ['2026-10-23','2026-10-24','2026-10-25','2026-10-26']){assert.equal(advance(mk(day)),false);assert.equal(advance(mk(day)),false);}
const d='2026-10-27';
assert.equal(advance(mk(d,d,'2026-10-26')),false);
assert.equal(advance(mk(d,d,d,{synced:new Map([['a',d],['b',undefined]])})),false);
assert.equal(advance(mk(d,d,d,{windowStart:null})),false);
assert.equal(advance(mk(d,d,d,{synced:new Map([['a',d]])})),false);
assert.equal(advance(mk(d)),true);
assert.equal(advance(mk('2026-10-28','2026-10-28',d)),false);
assert.equal(advance(mk('2026-10-28','2026-10-28','2026-10-28')),true);
assert.ok(!O.finish(list).waited,'distinct proof must not approximate earlier tracked-row flag');
assert.equal(Object.values(list.deliveryDays).every(days=>days.length===5),true);
const r=mk('2026-10-28','2026-10-28','2026-10-28',{rows:[{ref:'pending',account:'a',date:'2026-10-21',amount:37}],pending:new Set(['pending'])});
assert.equal(advance(r),false);
// A card kept by hand never has a bank sync: it neither counts nor blocks. An account that had one and lost it does block (above).
{let own=null;const hand=(day,more)=>mk(day,day,day,{synced:new Map([['a',day],['hand',undefined]]),...more});
 const step=r=>{own=O.advance(own,r,P);return O.minimumAbsenceAfterFive(P,{...O.judge(own,r,P),known:true,list:own},r)};
 for(const day of ['2026-10-23','2026-10-24','2026-10-25','2026-10-26'])assert.equal(step(hand(day)),false);
 assert.equal(step(hand('2026-10-27',{synced:new Map([['hand',undefined]])})),false,'hand-kept accounts alone prove nothing');
 assert.equal(step(hand('2026-10-27')),true,'the bank accounts alone are counted');
 assert.equal(step(hand('2026-10-28',{synced:new Map([['a',undefined],['hand',undefined]])})),false,'a lost sync is not a hand-kept card');}
console.log('PASS five independent complete account days, no early, stale, missing, incomplete or pending reading');
