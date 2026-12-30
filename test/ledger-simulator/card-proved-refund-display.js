'use strict';

// #2806 line 5: a same-card, current-window refund with existing purchase proof lowers only displayed Spent.
// The canonical card allocation and Surplus stay exactly as before; no category-only, other-card, pending or ambiguous credit is guessed.
const assert = require('node:assert/strict');
const { loadWithInventedIdentity } = require('../lib/invented-identity');
const Live = require('../../scripts/live-plan');
const { world: aggregateWorld, RULE } = loadWithInventedIdentity('card-coverage-aggregate-world');
const { loadStackPage } = require('../lib/budget-page-harness');

const world = (rows, opts) => {
  const w = aggregateWorld(rows, opts);
  // A group parent is a summary, not another bank-side movement.
  const parent = w.payload.transactions.find(tx => tx.id === 991000);
  if (parent) w.payload.accounts.find(account => account.id === parent.account_id).balance -= parent.amount;
  return w;
};
// The ledger's native group: a parent carrying the net, the original purchase and the refund inside it.
const group = ({ original = 100, refund = 20, account = 'card', originalAccount = account, date = null, originalExtra = {}, refundExtra = {}, refundDate = null } = {}) => [
  [account, original - refund, null, 'purchase', { id: 991000, is_group_parent: true }],
  [originalAccount, original, date, 'purchase', { id: 991001, group_parent_id: 991000, ...originalExtra }],
  [account, -refund, refundDate, 'refund', { id: 991002, group_parent_id: 991000, ...refundExtra }],
];
const cashLeg = (amount, extra = {}) => ['bills', amount, null, 'cash',
  { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', ...extra }];
const payment = amount => [cashLeg(amount, { notes: 'card payment: Travel Visa ...9999' }),
  ['card', -amount, null, 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }]];
function observe(members, opening) {
  const input = world(members, { twoCards: true, ...(opening ? { windowStart: '2026-09-01', policy: { rule: RULE,
    opening: { asOf: '2026-09-18', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: opening } } } : {}) });
  input.payload.accounts.forEach(account => { account.last_fetch = input.asOf + 'T17:00:00Z'; });
  const { data } = Live.fromObservation(input);
  const overlay = data.liveOverlay;
  return { data, input, overlay };
}
(async()=>{
 const get=async (members,opening)=>{
  const {data}=observe(members,opening); const page=await loadStackPage({data});
  const period=page.context().recommendation.payPeriodViews.find(v=>v.role==='active');
  const line=period.stackSummary.credit.lines.find(l=>l.id==='travelvisa');
  const html=page.sandbox.StackSheet.html(page.context(),'card:travelvisa');
  const row=page.blockHtml('credit').match(/<li><button[^>]+data-stack-sheet="card:travelvisa"[\s\S]*?<\/li>/)?.[0];
  const money=label=>Number(html.match(new RegExp('<dt>'+label+'</dt><dd[^>]*>\\$(\\d+)</dd>'))?.[1]);
  return { budget:period.householdBudget.find(x=>x.id==='groceries').spent, row:Number(row.match(/aria-label="(?:Total|Spent) \$(\d+)"/)?.[1]), spent:money('Spent'), still:money('Still owing'), engineSpent:line.spent.amount, engineRemainder:line.currentPurchaseRemainder.amount, surplus:period.stackSummary.surplus.amount };
 };
 const cases = [
 ['grouped',group({original:120,refund:40})],
 ['standalone',[['card',120,null,'purchase'],['card',-40,null,'refund']]],
 ['paid20',[['card',120,null,'purchase'],['card',-40,null,'refund'],...payment(20)]],
 ['full refund',[['card',120,null,'purchase'],['card',-120,null,'refund']]],
 ['two refunds',[['card',120,'2026-09-18','purchase'],['card',-40,'2026-09-19','refund'],['card',-50,'2026-09-20','refund']]],
 ['over cap',[['card',120,null,'purchase'],['card',-140,null,'refund']]],
 ['unrelated shop',[['card',120,null,'purchase'],['card',-40,null,'refund',{payee:'Invented other shop',original_name:'Invented other shop'}]]],
 ['ambiguous',[['card',60,null,'purchase'],['card',60,null,'purchase'],['card',-40,null,'refund']]],
 ['cross card',[['card',120,null,'purchase'],['card2',-40,null,'refund']]],
 ['pending',[['card',120,null,'purchase'],['card',-40,null,'refund',{is_pending:true}]]],
 ['no refund',[['card',120,null,'purchase']]],
 ['group full refund',group({original:120,refund:120})],
 ['prior period',[['card',120,'2026-09-17','purchase'],['card',-40,null,'refund']],[]],
 ['proved and unrelated',[['card',120,'2026-09-18','purchase'],['card',-40,'2026-09-19','refund'],['card',-30,'2026-09-20','refund',{payee:'Invented unrelated',original_name:'Invented unrelated'}]]],
 ];
 const expected = {
   grouped:[80,80,80,80,80,80,850], standalone:[80,80,80,80,null,null,850],
   paid20:[80,80,80,60,null,null,850], 'full refund':[0,25,null,25,null,null,825],
   'two refunds':[30,30,30,30,null,null,850], 'over cap':[0,120,120,120,null,null,825],
   'unrelated shop':[80,120,120,120,null,null,850], ambiguous:[80,120,120,120,null,null,850],
   'cross card':[80,120,120,120,120,120,850], pending:[120,120,120,null,120,null,850],
   'no refund':[120,120,120,120,120,120,850], 'group full refund':[0,25,null,25,0,0,825],
   'prior period':[0,25,0,0,null,null,825], 'proved and unrelated':[50,80,80,80,null,null,850],
 };
 const numberOrNull = v => Number.isFinite(v) ? v : null;
 for(const [name,rows,opening] of cases) {
   const got = await get(rows,opening);
   const figures = ['budget','row','spent','still','engineSpent','engineRemainder','surplus'].map(k=>numberOrNull(got[k]));
   assert.deepEqual(figures,expected[name],name);
   console.log('PASS '+name);
 }
})().catch(e=>{console.error(e);process.exitCode=1});
