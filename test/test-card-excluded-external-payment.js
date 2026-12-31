'use strict';
// Owner ruling: only exact plan-excluded purchases on the same card are covered by proved external payments.
// $1,000 income and $200 groceries. $230 from Bills on Dec19 leaves $570.
// Dec20 excluded purchase $55: $515 unproved, $570 with $85 outside, $555 with $40.
// Two excluded purchases $55+$70 with $85 outside: $530; excess external payment never touches other purposes.
// A payment listed after both saves cannot raise the old $515 archive.
const assert = require('node:assert/strict');
const h = require('./lib/cards-one-rule/household'), { D, NOTE_D } = h.cards;
const row = (acct, date, amount, payee, cat, more={}) => ({ acct,date,amount,payee,cat,...more });
const pay = (acct,n,date,more={}) => [row(acct,date,n,'TV123 TFR-TO C/C','Transfer',{notes:NOTE_D,...more}),row(D,date,-n,'PAYMENT - THANK YOU','Transfer',more)];
const buy = (n,date,more={}) => row(D,date,n,'Invented Shop','Excluded',more);
const base = [...pay('chequing-a',230,'19'),buy(55,'20')];
const expected = n => ({before:800,running:n,finished:n,next:800,later:800});
const cases = [
 ['no outside',base,515],
 ['proved exact overpayment',[...base,...pay('outside',85,'22')],570],
 ['proved partial',[...base,...pay('outside',40,'22')],555],
 ['two purchases oldest first',[...base,buy(70,'21'),...pay('outside',85,'22')],530],
 ['outside too early',[...base,...pay('outside',85,'18')],515],
 ['unproved by amount',[...base,...pay('outside',85,'22',{notes:NOTE_D+' (by amount)'})],515],
 ['after saved',[...base,...pay('outside',85,'22',{from:'2027-01-03'})],515],
];
(async()=>{ await h.driver.ready; h.driver.setMap({...h.accountMap,mappings:[...h.accountMap.mappings,{providerAccountId:'3001',atlasRole:'household-external',externalId:'7654321'}]});
 const failed=[]; for(const [name,rows,n] of cases){const got=await h.play(rows,{plan:[200,0],external:true,restart:true});const want=expected(n);const actual=Object.fromEntries(Object.keys(want).map(k=>[k,got[k]]));console.log(name,JSON.stringify(want),JSON.stringify(actual));if(JSON.stringify(want)!==JSON.stringify(actual))failed.push(name);}
 assert.deepEqual(failed,[]);
 // The Sunny household bench must run in CI, in its own process/provider map.
 h.driver.close();
 require('node:child_process').execFileSync(process.execPath,[...process.execArgv,require('node:path').join(__dirname,'lib/cards-one-rule/sunny.js')],{stdio:'inherit',timeout:230000});
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>h.driver.close());
