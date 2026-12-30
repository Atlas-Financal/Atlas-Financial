'use strict';
// A25, invented amounts only. The future plan is pay 1,000, Budget
// 150, card's minimum 20. Nothing bought or paid in that future period:
// row 0 / 20 and sheet Minimum 20, Paid back 0, Still owing 20.
// An early payment 10 leaves 10 due, early 20 leaves nothing: neither
// payment is paid back again in the future period. Surplus 830/840/850.
// Current period: no observed income, Budget 150, no minimum due; its
// Surplus remains -150. A fresh empty card has $0 on all three lines.
// A minimum-only card whose payer is known quiet and no minimum is due
// knows zero of its minimum, not zero of the purchases it cannot read.
// A delayed ordinary card or unavailable payer must not turn dashes into zero.
const assert=require('node:assert/strict');
const C=require('./ledger-simulator/card-ended-purchase-carry'), Live=require('../scripts/live-plan');
const {loadStackPage}=require('./lib/budget-page-harness');
const world=C.loadWorld(), ASOF='2026-10-01', START='2026-09-18', NEXT='2026-10-02';
const cases=[
  ['coming purchase card', 'travelvisa', false, 20, 0, NEXT, [0,20], ['Minimum',20,0,20],830],
  ['coming minimum-only card', 'triangle', false, 20, 0, NEXT, [0,20], ['Minimum',20,0,20],830],
  ['coming minimum cents', 'travelvisa', false, 20.05, 0, NEXT, [0,20.05], ['Minimum',20.05,0,20.05],829.95],
  ['coming minimum partly paid before payday', 'travelvisa', false, 20, 10, NEXT, [0,10], ['Minimum',10,0,10],840],
  ['coming minimum fully paid before payday', 'travelvisa', false, 20, 20, NEXT, [0,0], ['Minimum',0,0,0],850],
  ['coming period with no planned minimum and no observed activity', 'travelvisa', false, null, 0, NEXT, [0,0], ['Spent',null,null,null],850],
  ['current observed empty card', 'travelvisa', false, 20, 0, START, [0,0], ['Spent',0,0,0],-150],
  ['current known empty minimum-only card', 'triangle', '2026-09-19', 20, 0, START, [0,0], ['Minimum',0,0,0],-150],
  ['minimum-only card with no proof at opening', 'triangle', '2026-09-16', 20, 0, START, [0,0], ['Spent',null,null,null],-150],
  ['current delayed purchase card with unproved activity', 'travelvisa', '2026-09-16', 20, 0, START, [0,0], ['Spent',null,null,null],-150],
];
const money=text=>text==null||text.includes('—')?null:Number(text.replace(/[^\d.\-]/g,''));
const plain=html=>html?.replace(/<[^>]*>/g,'').trim();
const figures=html=>{
  const first=/<dt>(Minimum|Spent|Charges)<\/dt>/.exec(html)?.[1];
  const amount=name=>money(plain(new RegExp('<dt>'+name+'</dt><dd[^>]*>([\\s\\S]*?)</dd>').exec(html)?.[1]));
  return [first,amount(first),amount('Paid back'),amount('Still owing')];
};
async function proveCreditComingPeriodSheet(){
  const failures=[];
  for(const [name,card,stale,minimum,early,start,row,sheet,surplus] of cases){
    const input=world(early?C.paid(early):[],{card,asOf:ASOF,minimumDate:'2026-09-25',identity:{rules:[],billPaymentPayees:[]},edit(x){
      x.data.plan.obligations[0].amount=0;
      if(minimum!=null)x.data.plan.obligations.push({...x.data.plan.obligations[0],id:'invented-next',date:'2026-10-11',amount:minimum});
      for(const a of x.payload.accounts){const d=stale&&a===x.payload.accounts[3]?stale:ASOF;a.last_fetch=a.plaid_last_successful_update=a.updated_at=a.balance_last_update=d+'T17:00:00Z';}
    }});
    const {data}=Live.fromObservation(input),page=await loadStackPage({data});assert.equal(page.status(),'rendered');
    assert.equal(page.selectPeriod(start),start);
    const view=page.sandbox.StackCredit.view(page.context()),line=page.sandbox.StackCredit.line(page.context(),card);
    const html=page.sandbox.StackSheet.html(page.context(),'card:'+card),markup=page.blockHtml('credit').split('data-stack-sheet="card:'+card+'"')[1]?.split('</button>')[0];
    const printed=[money(plain(/class="stack-credit-x[^"]*"[^>]*>([\s\S]*?)<\/span>/.exec(markup)?.[1])),money(plain(/class="stack-credit-of[^"]*"[^>]*>([\s\S]*?)<\/i>/.exec(markup)?.[1]))];
    const actual=[[line.creditRow.paid,line.creditRow.total],printed,figures(html),view.stackSummary.surplus.amount],expected=[row,row,sheet,surplus];
    try{assert.deepEqual(actual,expected);console.log('PASS '+name)}
    catch(_){failures.push(name+' '+JSON.stringify({actual,expected}));console.log('FAIL '+failures.at(-1))}
    // Same published zero schedule, but the current paying side is unproved.
    // R31's row placeholders cannot supply a sheet figure.
    if(name==='current known empty minimum-only card'){
      const unproved={...line,paidBack:{amount:null,trust:'unavailable',reasons:['paying-side-coverage-incomplete']}};
      const x=page.sandbox.StackCredit.sheetHtml(unproved,{esc:String,date:String,head:()=>'',money:String,txMoney:String},view);
      assert.deepEqual(figures(x),['Spent',null,null,null],'unproved payer stays unknown');
    }
  }
  assert.equal(failures.length,0,failures.join('\n'));
}
if(require.main===module)proveCreditComingPeriodSheet().catch(e=>{console.error(e.message);process.exitCode=1});
module.exports={proveCreditComingPeriodSheet};
