'use strict';
// Synthetic mismatched published summary stress: the exclusions must never add cash.
const fs=require('node:fs'),assert=require('node:assert/strict');
const src=fs.readFileSync(require.resolve('../public/forecast-page-publication.js'),'utf8');
const start=src.indexOf('  function unidentifiedPaymentCents('), end=src.indexOf('\n  function ',start+3);
assert.ok(start>=0&&end>start);
const view={}, named={coverageRef:'named',amount:60}, reserve={coverageRef:'reserve',amount:50,fromSavings:true};
const byPeriod=new Map([[view,{namedRefs:new Set(['named'])}]]);
const read=new Function('stackCents','periodCardCreditByPeriod','CardPeriodMovement',src.slice(start,end)+'\nreturn unidentifiedPaymentCents;')(
  n=>Math.round(n*100),byPeriod,{payerCoverageRefOf:row=>row.coverageRef});
const credit={postedSent:{unassigned:100},unconfirmedPayments:[named,reserve]};
assert.equal(read(credit,false,view,{}),0,'100 - 60 - 50 must never publish negative unidentified cash');
assert.equal(read({...credit,postedSent:{unassigned:150}},false,view,{}),4000,'150 - 60 - 50 = 40');
assert.equal(read(credit,true,view,{}),4000,'heading includes Savings, but not the already-counted named 60');
console.log('PASS nonnegative unidentified cash, ordinary exclusion and heading');
