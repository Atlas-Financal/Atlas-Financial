'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),Open=require('../scripts/period-open-rows');
const P={start:'2026-12-18',end:'2026-12-31'};
const r=(ref,role,account,amount,pending=true)=>({coverageRef:ref,accountRole:role,atlasAccountId:account,amount,date:P.end,pending});
const external=r('ext','household-external',null,-300),cash=r('cash','household-cash','chequing-a',300),unknown=r('unk','unmapped',null,50);
const data=rows=>({liveOverlay:{currentPeriodActuals:{transactions:rows}}});
test('explicit external current row is outside both open-row and pending-ref census; unmapped remains held',()=>{
 const d=data([cash,external,unknown]);assert.deepEqual(Open.openIn(d.liveOverlay.currentPeriodActuals,P),[cash,unknown]);assert.deepEqual([...Open.pendingRefs(d)],['cash','unk']);
});
const checkedAt='2027-01-05T20:00:00.000Z', reading=(d)=>({checkedAt,listStart:P.start,rows:Open.listed(d),pending:Open.pendingRefs(d),present:new Set(),synced:new Map([['chequing-a','2027-01-05']]),external:Open.externalRefs(d)});
const legacy={end:P.end,first:'2026-12-31T20:00:00.000Z',at:'2027-01-04T20:00:00.000Z',read:true,ends:{'chequing-a':{seen:true}},rows:[{ref:'ext',account:null,date:P.end,amount:-300,listed:'2027-01-04T20:00:00.000Z'}]};
test('legacy null waits are removed only on an explicit uniquely external current matching reference',()=>{
 assert.equal(Open.advance(legacy,reading(data([external])),P).rows.length,0);
 assert.equal(Open.advance(legacy,reading(data([{...external,pending:false}])),P).rows.length,0);
 assert.equal(Open.advance(legacy,reading(data([])),P).rows.length,1);
 assert.equal(Open.advance(legacy,reading(data([external,{...unknown,coverageRef:'ext'}])),P).rows.length,1);
 assert.equal(Open.advance({...legacy,rows:[{...legacy.rows[0],account:'chequing-a'}]},reading(data([external])),P).rows.length,1);
});

test('only the exact fully read ended period after its own cash wait may establish unpaid absence',()=>{
 const old={ref:'cash',account:'chequing-a',date:P.end,amount:120},j={known:true,waits:false,without:['cash'],list:{rows:[old]}},r={windowStart:P.start,posted:[]};
 assert.equal(Open.unpaidAfterWait(P,j,r),true);
 assert.equal(Open.unpaidAfterWait(P,{...j,waits:true},r),false);
 assert.equal(Open.unpaidAfterWait(P,{...j,known:false},r),false);
 assert.equal(Open.unpaidAfterWait(P,j,{...r,windowStart:'2026-12-19'}),false);
 assert.equal(Open.unpaidAfterWait(P,{...j,list:{rows:[{...old,account:null}]}},r),false);
 assert.equal(Open.unpaidAfterWait(P,{...j,list:{rows:[{...old,date:'2027-01-01'}]}},r),false);
 const linked={...j,without:[],list:{rows:[{...old,done:'2027-01-05T20:00:00Z'}]}},later={...old,date:'2027-01-05'};
 assert.equal(Open.unpaidAfterWait(P,linked,{...r,posted:[later]}),true);
 assert.equal(Open.unpaidAfterWait(P,linked,{...r,posted:[{...later,date:P.end}]}),false);
 assert.equal(Open.unpaidAfterWait(P,linked,{...r,posted:[later,{...later}]}),false);
 assert.equal(Open.unpaidAfterWait(P,linked,{...r,posted:[{...later,account:'chequing-b'}]}),false);
});
test('pending transfer exclusion is the existing two household cash legs, not external or ambiguous receiving leg',()=>{
 const F=require('../public/forecast');
 const debit={id:'invented-outgoing',date:P.end,amount:300,pending:true,savingsPostingEvidence:'pending',currency:'cad',
   atlasAccountId:'chequing-a',accountRole:'household-cash',internalTransferIdentity:true,tfrReference:'AB987',tfrDirection:'TO'};
 const receipt={...debit,id:'invented-receipt',amount:-300,atlasAccountId:'chequing-b',tfrDirection:'FR',bankTfrReceipt:true};
 const proves=(...rows)=>F.pendingInternalMovementLeg(debit,{currentPeriodActuals:{transactions:rows}},P.end);
 assert.equal(proves(debit,receipt),true);
 assert.equal(proves(debit,{...receipt,atlasAccountId:null,accountRole:'household-external'}),false);
 assert.equal(proves(debit),false);
 assert.equal(proves(debit,receipt,{...receipt,id:'second-receipt'}),false);
});
