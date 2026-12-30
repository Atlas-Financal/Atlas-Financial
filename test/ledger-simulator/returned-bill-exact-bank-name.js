'use strict';
// #2723 line 5. Invented data. Pay 1,400, Budget floor 400, grocery 600,
// one bill 90. A proved return cancels the original debit (no new income)
// and the bill remains due: 1,400 - 90 - 600 = 710, running and finished.
// Without return proof an unlinked debit is Other in the finished period:
// 1,400 - 90 - 690 = 620. A linked debit stays paid, with 710 Surplus.
// Neither exact amount alone nor a user-edited merchant proves a return.
const { assert,H,bill,debit,world,serve }=require('./switch-guard-lib');
const START='2026-10-09', NEXT='2026-10-23', ITEM=980001;
const planBill=bill('power',90,14,{rule:{lunchMoneyItemNames:['Invented power'],lunchMoneyRecurringIds:[String(ITEM)]}});
const grocery=()=>H.lm({date:'2026-10-14',amount:600,category:'Groceries',account:'chequing-a',payee:'Invented grocer'});
const out=(extra={})=>debit('power',90,'2026-10-14',extra);
const back=(extra={})=>debit('power',-90,'2026-10-15',{originalName:'PAYMENT RETURNED Invented power company',...extra});
const paid=()=>H.lm({date:NEXT,amount:-1400,category:'Payroll',account:'chequing-a',payee:'Invented employer'});
async function read(rows,{asOf='2026-10-24',bills=[planBill]}={}){
  const w=world({asOf,bills,txs:[grocery(),...(asOf>=NEXT?[paid()]:[]),...rows]});
  const {page,packet}=await serve(w);
  const views=page.context().recommendation.payPeriodViews;
  const v=views.find(x=>x.start===START), next=views.find(x=>x.start===NEXT);
  const b=v.bills.find(r=>r.id==='power'), s=v.stackSummary.surplus;
  return {surplus:s.amount,terms:s.terms,paid:b.settlement==='represented',pairs:packet.transactions.filter(r=>r.billReturnMate).map(r=>[r.id,r.billReturnMate,r.amount]),next:next?.stackSummary?.surplus?.amount};
}
async function proveReturnedBillExactBankName(){
  for (const [label,rows] of [
    ['debit name only',[out(),back()]],
    ['both recurring (incumbent positive)',[out({raw:{recurring_id:ITEM}}),back({raw:{recurring_id:ITEM}})]],
    ['debit recurring only',[out({raw:{recurring_id:ITEM}}),back()]],
    ['debit named by note',[out({notes:'bill paid: Invented power'}),back()]],
  ]) for (const asOf of ['2026-10-17','2026-10-24']){
    const r=await read(rows,{asOf});
    assert.equal(r.surplus,710,label+': 1,400 - 90 - 600 = 710, '+asOf);
    assert.deepEqual(JSON.parse(JSON.stringify(r.terms)),{income:1400,bills:90,household:600,mortgage:0,credit:0},label);
    assert.equal(r.paid,false,label+': returned bill remains due');
    assert.equal(r.pairs.length,2,label+': both real legs paired');
    assert.equal(r.pairs[0][1],r.pairs[1][0],label);
    assert.equal(r.pairs[1][1],r.pairs[0][0],label);
    assert.equal(r.pairs[0][2],-r.pairs[1][2],label);
    if(asOf>=NEXT)assert.equal(r.next,1000,label+': next period 1,400 - 400, unaffected');
  }
  // Same amount, no exact bank name; a display-only label cannot release
  // the reserve. Ambiguous duplicate original, duplicate return, wrong
  // account, a partial, pending, ordinary refund, and distant return all
  // fail closed (do not mint a returned-bill pair).
  for(const [label,rows] of [
    ['generic return',[out(),back({originalName:'PAYMENT RETURNED'})]],
    ['wrong original merchant',[out(),back({originalName:'PAYMENT RETURNED Invented other company'})]],
    ['display merchant only',[out({originalName:'Invented other bank descriptor'}),back()]],
    ['wrong account',[out(),back({account:'chequing-b'})]],
    ['partial return',[out(),debit('power',-40,'2026-10-15',{originalName:'PAYMENT RETURNED Invented power company'})]],
    ['pending return',[out(),back({pending:true})]],
    ['other credit purpose',[out(),back({originalName:'Invented power company REFUND'})]],
    ['same-day return',[out(),debit('power',-90,'2026-10-14',{originalName:'PAYMENT RETURNED Invented power company'})]],
    ['return too late',[out(),debit('power',-90,'2026-10-18',{originalName:'PAYMENT RETURNED Invented power company'})]],
    ['two equal debits',[out(),out({id:987001}),back()]],
    ['two equal returns',[out(),back(),back({id:987002})]],
    ['a conflicting note',[out(),back({notes:'bill paid: Invented net'})]],
  ]){
    const r=await read(rows);
    assert.equal(r.pairs.length,0,label+': no proved return');
    assert.equal(r.paid,false,label+': no settlement');
    // A credit that calls itself a refund from the same company is an ordinary refund (#2511, #2843): 90 out, 90 back, the bill still due.
    // 1,400 - 600 - 90 = 710. No other row here may release anything.
    if (label==='other credit purpose') assert.equal(r.surplus,710,label+': 1,400 - 600 - 90 = 710, got '+r.surplus);
    else assert.ok(r.surplus<=620,label+': no released spending; hand upper limit 620, got '+r.surplus);
  }
  const rival=bill('net',90,14,{payee:'Invented power company',rule:{lunchMoneyItemNames:['Invented net'],payeePattern:'Invented power company'}});
  const r=await read([out(),back()],{bills:[planBill,rival]});
  assert.equal(r.pairs.length,0,'two like bills stay unresolved');
  assert.equal(r.surplus,530,'two due reserves 180 and spending 690');
}
module.exports={proveReturnedBillExactBankName};
if(require.main===module) proveReturnedBillExactBankName().then(()=>console.log('returned bill: all invented cases passed')).catch(e=>{console.error(e);process.exitCode=1;});
