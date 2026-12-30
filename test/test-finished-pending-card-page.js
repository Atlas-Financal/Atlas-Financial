'use strict';
// #2518: an unsaved finished page reads cash the bank still holds, independently
// of the #2796 record and the kept reading. Invented pay 1000, groceries 150:
// pending 75 -> page 775; two -> 700; 60 additional card groceries and a named
// 75 payment -> 1000-210-15=775. No card is assigned by an unnamed payment.
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.REFRESH_HOUSEHOLD_START = '2026-12-18';
const { H, identity } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const { loadStackPage } = require('./lib/budget-page-harness');
const D = '2026-12-', J = '2027-01-', period = { start: D+'18', end: D+'31' };
const stamp = (d, h = 8) => Date.parse(d + 'T' + String(h).padStart(2, '0') + ':00:00-08:00');
let id = 620000;
const row = (date, cents, acct, payee, cat = 'Groceries', more = {}) =>
  ({ id: ++id, date, cents, acct, payee, cat, from: stamp(date), ...more });
const payment = (date, pending, more) => row(date, 7500, 'chequing-a', 'Invented card co', 'Credit Card Payment', { pending, ...more });
const pendingUntil = stamp(J+'02');
const base = [D+'18', J+'01'].flatMap(day => [
  row(day, -100000, 'chequing-a', 'Invented Employer', 'Payroll'),
  row(day, 15000, 'chequing-b', 'Invented Base Grocer')]);
const named = { notes: 'card payment: Travel Visa' };
const cases = [
  { name: 'posted December', rows: [payment(D+'31', true, { plaid:'p1', until:pendingUntil }),
    payment(D+'31', false, { plaid:'z1', pplaid:'p1', from:pendingUntil })], first:775, next:775, finish:775 },
  { name: 'redated January', rows: [payment(D+'31', true, { plaid:'p2', until:pendingUntil }),
    payment(J+'02', false, { plaid:'z2', pplaid:'p2', from:pendingUntil })], first:775, next:850, finish:850 },
  { name: 'disappears', rows: [payment(D+'31',true,{plaid:'p3',until:pendingUntil})], first:775, next:850 },
  { name: 'two independent pending', rows: [payment(D+'31',true,{plaid:'p4'}),payment(D+'31',true,{plaid:'p5'})], first:700,next:700 },
  { name: 'named overlap', rows: [row(D+'30',6000,'travelvisa','Invented card purchase'),payment(D+'31',true,{plaid:'p6',...named})], first:775,next:775,canonical:790 },
  { name: 'named Weekly repayment of a counted purchase', rows: [row(D+'30',6000,'travelvisa','Invented card purchase'),
    row(D+'31',6000,'chequing-b','Invented card co','Credit Card Payment',{pending:true,plaid:'p-weekly',...named})], first:790,next:790,canonical:790 },
  { name: 'linked twin', rows: [payment(D+'31',true,{plaid:'p8'}),payment(D+'31',false,{plaid:'z8',pplaid:'p8',from:pendingUntil})], first:775,next:775,finish:775 },
  { name: 'own transfer', rows: [row(D+'31',7500,'chequing-a','AB321 TFR-TO ACCT','Transfer',{pending:true}), row(D+'31',-7500,'chequing-b','AB321 TFR-FR ACCT','Transfer',{pending:true})], first:850,next:850 },
  { name: 'control', rows: [], first:850,next:850,finish:850 },
  { name: 'own minimum', min:'travelvisa', rows:[payment(D+'31',true,{plaid:'min1',until:pendingUntil,...named})], first:775,next:825,canonical:775 },
  { name: 'unrelated minimum', min:'cashback', rows:[payment(D+'31',true,{plaid:'min2',until:pendingUntil,...named})], first:750,next:825,canonical:750 },
  { name: 'unnamed, unrelated minimum', min:'cashback', rows:[payment(D+'31',true,{plaid:'min3',until:pendingUntil})], first:750,next:825,canonical:825 },
];
function canonical(c) {
  const d=H.canonical(), p=d.plan;
  p.income=[{...p.income[0],anchor:D+'18',amount:1000}]; p.bills=[]; p.obligations=c.min?p.obligations.filter(o=>o.debtId===c.min).map(o=>({...o,day:26,amount:25})):[];
  p.budget.categories=[{...p.budget.categories[0],plannedPayday:100}]; p.commitments=[];
  p.savingsEarmarks.pools[0].goalRefs=[]; return d;
}
H.OPEN['chequing-a']=10000; H.OPEN['chequing-b']=3000; H.OPEN.savings=3000; H.OPEN['savings-dont-touch']=500; H.OPEN.travelvisa=600;
driver.setMap(structuredClone(H.accountMap));
const view = advice => advice.payPeriodViews.find(v=>v.start===period.start);
const displayed = v => v.stackSummary.finishedPendingSurplus?.amount ?? v.stackSummary.surplus.amount;
const records = s => s.rows.map(r => JSON.parse(r.record).content);
(async()=>{
  await driver.ready;
  for (const saver of ['refresh','timer']) for (const c of cases) {
    const s=driver.session(), d=canonical(c);
    for (const date of [D+'18',D+'31',J+'01',J+'02',J+'03']) {
      const t=stamp(date,12), state=H.snapshot([...base,...c.rows],t-600000);
      const r=await s.refresh(d,H.iso(t),state,'ok',saver==='refresh'||date===D+'18');
      if (saver==='timer' && date>=J+'01') await s.timed(d,H.iso(t+60000),state,period);
      if (date!==J+'01' && date!==J+'02') continue;
      const data=r.data, original=driver.advise(data), current=driver.F.recommend(data.plan,driver.F.budgetAsOf(data),
        {...driver.F.budgetRecommendInputs(data,{periods:{monthly:[]}}),finishedPendingPage:true});
      const v=view(current), originalView=view(original), label=saver+' '+c.name+' '+date;
      assert.deepEqual(v.stackSummary.surplus,originalView.stackSummary.surplus,label+' canonical surplus');
      assert.equal(originalView.stackSummary.finishedPendingSurplus,undefined,label+' ordinary answer');
      assert.deepEqual(driver.F.cardActivityForDisplay(data,current),driver.F.cardActivityForDisplay(data,original),label+' kept reading');
      assert.ok(records(s).every(r=>!JSON.stringify(r).includes('finishedPendingSurplus')),label+' archive excludes ephemeral field');
      // A timer's close may already be saved even when the page's own read
      // preceded it. The current calculation has the same canonical amount.
      assert.equal(displayed(v),date===J+'01'?c.first:c.next,label+' display amount');
      if (date===J+'01' && (c.first!==(c.canonical??850)||c.min)) {
        assert.equal(v.stackSummary.surplus.amount,c.canonical??850,label+' unchanged base');
        assert.equal(v.stackSummary.finishedPendingSurplus.trust,'estimated',label+' reserve trust');
        if (c.min) assert.equal(v.stackSummary.finishedPendingSurplus.terms.credit,25,label+' no minimum released');
      }
      if (date===J+'01' && c.name==='posted December') {
        const page=await loadStackPage({data,periods:{monthly:[]}}); await page.selectPeriod(period.start);
        assert.equal(page.status(),'rendered'); assert.deepEqual(page.errors,[]);
        assert.match(page.blockHtml('waterfall'),/data-source="stackSummary\.finishedPendingSurplus\.pendingCardPayments">\$75/);
        assert.match(page.blockHtml('waterfall'),/data-source="stackSummary\.finishedPendingSurplus\.amount">\+\$775/);
      }
    }
    const closing=records(s).filter(r=>r.kind==='closing'&&r.period.start===period.start);
    if (c.finish!==undefined) assert.deepEqual(closing.map(r=>r.publication.closeStackSurplus.amount),[c.finish],saver+' '+c.name+' final');
    else assert.equal(closing.length,0,saver+' '+c.name+' no premature final');
  }
  driver.close(); console.log('PASS finished pending page, 12 histories × 2 savers, canonical and retained reading unchanged');
})().catch(error=>{console.error(error.stack);driver.close();process.exitCode=1;});
