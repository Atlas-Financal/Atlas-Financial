'use strict';
// #2890. A row newly classified as Budget is not a new bank return. The real
// observation reader must remember its listing, including across a cold join.
const assert=require('node:assert/strict'), E=require('../scripts/previous-budget-evidence');
const start='2026-09-18',end='2026-10-01';
const purchase={id:1,coverageRef:'purchase',date:'2026-09-20',atlasAccountId:'card-a',accountRole:'revolving-credit',amount:150,currency:'cad',savingsPostingEvidence:'posted',originalMerchant:'invented',originalDescriptionKnown:true,categoryLabel:'Household'};
const refund={...purchase,id:2,coverageRef:'refund',date:'2026-09-28',amount:-150};
const make=(day,listed,counted)=>{
 const checkedAt=`2026-10-${String(day).padStart(2,'0')}T12:00:00Z`,asOf=checkedAt.slice(0,10),transactions=listed?[purchase,refund]:[purchase];
 const packet={transactions,observationAsOf:asOf,transactionCoverage:'complete',pendingCoverage:'complete',transactionWindow:{complete:true,hasMore:false,startDate:start,endDate:asOf}};
 const display={checkedAt,householdAccountId:'invented',lastBudgetAccountId:'invented',credentialSource:'env',context:{invented:true},data:{liveOverlay:{fetchedAt:checkedAt,currentPeriodActuals:packet}}};
 const whole={...(counted?{cardReturnProofs:[['2','purchase','card-a',15000]]}:{}),unnamed:0,beside:counted?23200:8200,besideHeld:0,besidePayDown:counted?[['card-a',15000]]:[],rows:[{id:'household',label:'Household',spent:counted?0:150,entries:[{id:1,amount:150},...(counted?[{id:2,amount:-150}]:[])]}],credit:{paid:150,rows:[['card-a',150,150,0,0]]}};
 return {display,activity:{previousBudget:{start,end,budget:[],whole,older:[]}},payload:{fetchedAt:checkedAt}};
};
const advance=(prev,case_,kept)=>E.advance(prev,case_.display,case_.activity,case_.payload,kept);
const actual=advance(advance(null,make(2,false,false)),make(5,true,true));
assert.deepEqual(actual.whole.read.lateCardReturns,[['household','card-a',15000,'2026-10-02T12:00:00Z','2026-10-05T12:00:00Z']]);
const old=advance(null,make(2,true,false));
assert.equal(advance(old,make(5,true,true)).whole.read.lateCardReturns,undefined,'new classification of old read is not a new return');
assert.equal(advance(advance(old,make(3,false,false)),make(5,true,true)).whole.read.lateCardReturns,undefined,'a temporarily missing old credit is still old');
const keep=first=>({householdAccountId:'invented',context:{invented:true},data:{liveOverlay:{closedPeriods:{reads:[{start,end,list:[{...first.whole.read,ledger:[...first.whole.ledger]}]}]}}}});
const after=advance(null,make(5,true,true));
const first=advance(null,make(2,false,false));
assert.deepEqual(E.follow(after,keep(first)).read.lateCardReturns,actual.whole.read.lateCardReturns,'cold join keeps first-listing proof');
assert.equal(E.follow(after,keep(old)).read.lateCardReturns,undefined,'cold join cannot turn already-listed credit into new return');
const noProof=make(5,true,true);delete noProof.activity.previousBudget.whole.cardReturnProofs;
assert.equal(advance(first,noProof).whole.read.lateCardReturns,undefined,'category-only credit carries no canonical purchase proof');
const wrong=make(5,true,true);wrong.activity.previousBudget.whole.cardReturnProofs[0][2]='card-b';
assert.equal(advance(first,wrong).whole.read.lateCardReturns,undefined,'other-card original cannot release this deduction');
const unrelated=make(5,true,true);unrelated.activity.previousBudget.whole.cardReturnProofs[0][1]='not-in-original-read';
assert.equal(advance(first,unrelated).whole.read.lateCardReturns,undefined,'unobserved original cannot support the correction');
const read=actual.whole.read;
assert.equal(read.beside,23200);assert.equal(read.besideCurrent,23200);assert.equal(read.besideHeld,0);assert.equal(read.baseBeside,8200);assert.deepEqual(read.basePayDown,[]);assert.deepEqual(read.besidePayDown,[['card-a',15000]]);
console.log('PASS actual new return, existing category edit, reappearing credit, both cold join cases, three absent/wrong original cases, canonical retained term');

// A late, category-only credit on a card has no proved original. Its category
// amount is carried with timing evidence, never promoted to the payment proof.
const categoryOnly=make(5,true,true);
delete categoryOnly.activity.previousBudget.whole.cardReturnProofs;
categoryOnly.activity.previousBudget.whole.cardCategoryReturns=[['2',15000]];
const withheld=advance(first,categoryOnly);
assert.equal(withheld.whole.read.lateCardReturns,undefined);
assert.deepEqual(withheld.whole.read.lateCategoryCardReturns,[['household',15000,'2026-10-02T12:00:00Z','2026-10-05T12:00:00Z']]);
assert.deepEqual(E.follow(advance(null,categoryOnly),keep(first)).read.lateCategoryCardReturns,withheld.whole.read.lateCategoryCardReturns,'cold join retains late fallback timing');
assert.equal(advance(null,categoryOnly).whole.read.lateCategoryCardReturns,undefined,'a credit in the first category read is not known late');
const sameAgain=make(6,true,true);
sameAgain.activity.previousBudget.whole.cardCategoryReturns=[['2',15000]];
delete sameAgain.activity.previousBudget.whole.cardReturnProofs;
assert.deepEqual(advance(withheld,sameAgain).whole.read.lateCategoryCardReturns,withheld.whole.read.lateCategoryCardReturns,'repeat preserves original bounds');
const categoryEdit=make(6,true,true);
delete categoryEdit.activity.previousBudget.whole.cardReturnProofs;
assert.deepEqual(advance(withheld,categoryEdit).whole.read.lateCategoryCardReturns,withheld.whole.read.lateCategoryCardReturns,'later edit without accepted original cannot release');
const gone=advance(withheld,make(6,false,false));
assert.equal(gone.whole.read.lateCategoryCardReturns,undefined,'a vanished credit no longer lowers the reading and is not added back');
console.log('PASS category-only late timing, cold join, initial listing, repeat, edit, removal');
