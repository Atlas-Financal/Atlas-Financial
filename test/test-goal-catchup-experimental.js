'use strict';
// The Savings card on every pay period after the next one (owner, amendment 3.31): what Savings holds on that period's first day if
// every period until then ends as its own Surplus says. Every amount and name is invented; every expected figure is worked by hand.
//
// The invented household, read on Oct 14, 2026. Pay is 1,400 every two weeks and the budget is 400, so a period with no bill leaves
// 1,000. One-off bills set each period's Surplus:
//   A  Oct 9 to Oct 22 (current)   B  Oct 23 to Nov 5 (next)   C  Nov 6 to Nov 19   D  Nov 20 to Dec 3
//   E  Dec 4 to Dec 17             F  Dec 18 to Dec 31
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./acceptance/harness');
const F = require('../public/forecast');
const { loadStackPage } = require('./lib/budget-page-harness');

const DAY = '2026-10-14';
const START = { A: '2026-10-09', B: '2026-10-23', C: '2026-11-06', D: '2026-11-20', E: '2026-12-04', F: '2026-12-18' };
const goal = (id, date, amount, more = {}) => ({ id, label: 'Invented ' + id, date, amount, confidence: 'confirmed', sinkingFund: true, ...more });
const BOAT = goal('boat', '2027-07-01', 9000);

function world({ bills = {}, goals = [BOAT], savings = 1000, bonus = null, patch = null } = {}) {
  const w = H.baseWorld(DAY);
  w.savingsPool = {};
  w.accounts.find(a => a.id === 'savings').value = savings;
  w.commitments = goals;
  w.bills = Object.entries(bills).map(([period, amount]) => ({ id: 'bill-' + period.toLowerCase(), label: 'Invented bill ' + period,
    frequency: 'once', date: F.addDays(START[period], 11), amount, confidence: amount === null ? 'unknown' : 'confirmed', class: 'essential' }));
  if (bonus) w.income.push({ label: 'Invented extra pay', frequency: 'once', confidence: 'estimated', ...bonus });
  w.transactions = [H.lm({ date: START.A, amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  if (patch) patch(w);
  return w;
}
function read(w) {
  H.resetCaptures();
  const { data, error } = H.dataOf(w);
  assert.ifError(error);
  const advice = F.recommend(data.plan, DAY, { ...data.plan.defaults, debts: data.debts || [], ...data.liveOverlay });
  const at = key => advice.payPeriodViews.find(view => view.start === START[key]);
  return { data, advice, at, card: key => at(key).stackSummary.savings, surplus: key => at(key).stackSummary.surplus.amount };
}
const rows = card => card.items.map(item => [item.id.split(':')[1], item.saved, item.needed]);
const surpluses = r => ['A', 'B', 'C', 'D', 'E'].map(r.surplus);
const balances = r => ['C', 'D', 'E', 'F'].map(key => r.card(key).totals.balance);
const KITE = goal('kite', '2026-10-28', 3000);
function scenario(extra = {}) {
  return world({ savings: 200, goals: [KITE, BOAT], bills: { A: 1000,B: 500,C: 500 },
    bonus: { id:'payrollBonus', date:'2026-11-10',amount:700 }, ...extra });
}
test('five projected first days: gap first, then remainder pours to other goal', async()=>{
  // Hand: B starts 200; due Oct28 spends 200, gap 2800. B surplus 500 -> gap2300.
  // C bonus700 + regular500 -> gap1100. D 1000 -> gap100. E1000 -> gap0, boat900.
  const r=read(scenario());
  assert.deepEqual(surpluses(r),[0,500,1200,1000,1000]);
  for(const key of ['A','B']) assert.deepEqual(rows(r.card(key)), [['kite',200,3000],['boat',0,9000]]);
  const amounts=['B','C','D','E','F'].map(key=>r.card(key).totals.balance);
  console.log('five-period projected balances',amounts);
  assert.deepEqual(amounts,[200,0,0,0,900]);
  for(const key of ['C','D','E','F']) {
    assert.deepEqual(rows(r.card(key)),[['boat',key==='F'?900:0,9000]]);
    assert.equal(r.card(key).totals.trust,'estimated');
  }
  assert.equal(r.card('A').totals.balance,200);
  assert.equal(r.card('A').totals.spent,0);
  assert.equal(r.card('B').totals.spent,0);
  const page=await loadStackPage({data:r.data});
  assert.equal(page.status(),'rendered');
  const display=key=>{page.selectPeriod(START[key]);return (page.blockHtml('cards').match(/<details[^>]*data-stack-card="savings"[\s\S]*?<\/ul><\/details>/)||[''])[0].replace(/<svg[\s\S]*?<\/svg>/g,'').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim()};
  assert.match(display('C'),/^Savings \$0 \/ \$9,000 Invented boat \$0 of \$9,000$/);
  assert.match(display('F'),/^Savings \$900 \/ \$9,000 Invented boat \$900 of \$9,000$/);
  assert.deepEqual(page.errors,[]);
});
test('no new deposit cannot invent cash; already funded adds no claim; competing short goals add once',()=>{
 const zero = read(scenario({ bills:{ A:1000,B:1000,C:1000,D:1000,E:1000,F:1000 },bonus:null }));
 assert.deepEqual(['B','C','D','E','F'].map(k=>zero.card(k).totals.balance),[200,0,0,0,0]);
 const full=read(scenario({savings:3000,bonus:null}));
 assert.deepEqual(['B','C','D','E','F'].map(k=>full.card(k).totals.balance),[3000,500,1000,2000,3000]);
 const two=read(scenario({goals:[KITE,goal('lamp','2026-10-29',600),BOAT],bonus:null}));
 // 2800+600 gap; 500+500+1000+1000 leaves 400 still short.
 assert.deepEqual(['B','C','D','E','F'].map(k=>two.card(k).totals.balance),[200,0,0,0,0]);
});
test('observed 200 and posted 100 spend are never rewritten by candidate or catch-up',()=>{
 const r=read(scenario({patch:w=>{
   w.links=[{tagId:201,goalRef:{kind:'commitment',id:'kite'},occurrenceDate:'2026-10-28',effectiveFrom:'2026-09-01',effectiveThrough:'2026-12-31'}];
   w.tags=[{id:201,name:'Invented kite'}];
   w.transactions.push(H.lm({date:'2026-10-12',amount:100,category:'Trip',tagIds:[201],account:'savings',payee:'Invented purchase'}));
 }}));
 const current=r.card('A'),next=r.card('B');
 console.log('actual-control',JSON.stringify({current,next,stock:r.advice.savingsFunding.stock.reportedStock,goalAllocation:r.advice.savingsFunding.goalAllocation,past:r.advice.payPeriodViews.filter(v=>v.timelineRole==='past').map(v=>v.stackSummary?.savings??null)}));
 assert.equal(current.totals.balance,200);
 assert.deepEqual(rows(current),[['kite',200,2900],['boat',0,9000]]);
 assert.equal(current.totals.spent,100);
 assert.equal(next.totals.balance,200);
 assert.deepEqual(rows(next),rows(current));
 assert.equal(next.totals.spent,100);
 assert.ok(r.advice.payPeriodViews.filter(v=>v.timelineRole==='past').every(v=>!v.stackSummary?.savings));
});
