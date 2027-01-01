'use strict';
// Focused authority controls for the same whole-budget ledger used by the native fixture.
const assert = require('node:assert/strict');
const Evidence = require('../../scripts/previous-budget-evidence');
const Observer = require('../../scripts/provider-observe');
module.exports = function controls() {
  const start='2026-12-18',end='2026-12-31',account='invented-account';
  const raw=(pending,linked=true,amount=100)=>({id:pending?9001:9002,date:end,amount:String(amount),currency:'cad',plaid_account_id:101,is_pending:pending,
    ...(linked?{plaid_metadata:{transaction_id:pending?'native-hold':'native-post',pending_transaction_id:pending?null:'native-hold',pending}}:{id:9001})});
  const cardRef=row=>Observer.cardCoverageReference(Observer.normalizeLunchMoneyPayload({transactions:[row]}).transactions[0]);
  const input=(row,at,hold,entry,opts={})=>{
    const ref=cardRef(row),posted=row.is_pending===false;
    const tx={id:'tx-bill',coverageRef:ref,date:end,amount:opts.packetAmount??100,atlasAccountId:opts.account??account,
      accountRole:'household-cash',currency:'cad',pending:!posted,savingsPostingEvidence:posted?'posted':'pending',
      representedBill:!hold,originalMerchant:'Invented Bill',...opts.tx};
    const grocer={...tx,id:'tx-grocer',coverageRef:'invented-other',amount:200,pending:false,savingsPostingEvidence:'posted',representedBill:false,atlasAccountId:account};
    const packet={transactionWindow:{complete:true,startDate:start,endDate:'2027-01-03'},transactionCoverage:'complete',pendingCoverage:'complete',observationAsOf:at.slice(0,10),transactions:[tx,grocer],representedActuals:entry||[]};
    const display={data:{liveOverlay:{fetchedAt:at,currentPeriodActuals:packet}},checkedAt:at,householdAccountId:'424242',lastBudgetAccountId:'424242',credentialSource:'env',context:{synthetic:true}};
    const activity={previousBudget:{start,end,budget:[],whole:{rows:[{id:'budget',label:'Other',spent:hold?300:200,entries:[{id:'tx-grocer',amount:200},...(hold?[{id:'tx-bill',amount:100}]:[])]}],credit:{paid:0,rows:[]}}}};
    return [display,activity,{transactions:[row,...(opts.raw||[])],fetchedAt:at}];
  };
  const paid={id:'quarter',date:'2026-12-17',actual:100,postedOn:end,transactionId:'tx-bill',occurrenceLink:'provider-matched',paidTie:true};
  for(const [label,priorPending,linked,entries,opts,expected] of [
    ['qualified pending',true,true,[paid],{},false],
    ['posted old spending',false,true,[paid],{},true],
    ['same provider ID without native link',true,false,[paid],{},true],
    ['unproved occurrence',true,true,[{...paid,paidTie:false}],{},true],
    ['two claims',true,true,[paid,{...paid,id:'another'}],{},true],
    ['different account',true,true,[paid],{account:'different'},true],
    ['amount mismatch',true,true,[paid],{packetAmount:101},true],
    ['ambiguous posted candidates',true,true,[paid],{raw:[{...raw(false),id:9003}]},true],
  ]) {
    const p=raw(priorPending,linked),f=raw(false,linked);
    const prior=Evidence.advance(null,...input(p,'2027-01-01T12:00:00Z',true),null);
    const ref=cardRef(p);assert.ok(prior.whole.ledger.has(ref),label+' precondition');
    const next=Evidence.advance(prior,...input(f,'2027-01-03T12:00:00Z',false,entries,opts),null);
    assert.equal(next.whole.ledger.has(ref),expected,label);
    assert.equal(next.whole.ledger.get('invented-other').cents,20000,label+' unrelated grocery remains');
  }
  console.log('8 qualified hold / retained spending controls');
};
