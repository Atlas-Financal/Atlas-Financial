'use strict';
/* #2806 point 4. Invented pay 3100, minimums 82, bills 340, Budget 790.
 * Running 1888; finished 2678 when the two late recurring-ID debits are paid.
 * The same amounts and Paid checks must reach the actual page and both savers
 * when a harmless unfamiliar bill-paid note is present. */
const assert = require('node:assert/strict'), path = require('node:path');
const { test, before, after } = require('node:test');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
const { H, at, rowsFor, identity: base, reading } = require('./lib/refresh-household/scenario');
const identity = structuredClone(base);
// These two rules know the recurring id and the account, and no name. The other bills' rules know their names.
identity.rules.push({ eventId: 'power', lunchMoneyRecurringIds: ['8101'], atlasAccountId: 'chequing-a', direction: 'debit' },
  { eventId: 'stream', lunchMoneyRecurringIds: ['8102'], atlasAccountId: 'travelvisa', direction: 'debit' });
let driver;
const P = { start: '2026-09-18', end: '2026-10-01' }, cents = value => (Number.isFinite(value) ? Math.round(value * 100) / 100 : null);
function household() {
  const data = H.canonical(), bill = (id, amount, payingAccount) => ({ id, label: 'Invented ' + id, amount, day: 22, payee: 'Invented ' + id,
    frequency: 'monthly', confidence: 'confirmed', payingAccount });
  data.plan.bills.push(bill('power', 60, 'chequing-a'), bill('stream', 30, 'travelvisa'));
  return data;
}
// `note`: the text for a bill, or null. The bank's own words name neither bill.
const paid = (note, link) => rowsFor({ rows: () => [['power', 9101, 'chequing-a', 6000, 'PWR*8842 PREAUTH', 8101], ['stream', 9102, 'travelvisa', 3000, 'STRM*77 ONLINE', 8102]]
  .map(([bill, id, acct, amount, payee, item]) => ({ id, acct, cents: amount, cat: 'Misc', payee, date: '2026-09-24', from: at('2026-09-24', 8), notes: note(bill),
    raw: link ? { recurring_id: item } : {} })) });
const closings = shared => shared.rows.map(row => (typeof row.record === 'string' ? JSON.parse(row.record) : row.record)).filter(row => row.content?.kind==='closing');

async function play(note, link = true) {
  const rows = paid(note, link), shared = { rows: [], picture: null }, session = driver.session(shared), out = [];
  const shot = (day, hour) => {
    const state=H.snapshot(rows,at(day,hour)-600000);
    return {...state,recurring:[['power','chequing-a',60,8101,9101],['stream','travelvisa',30,8102,9102]].map(([id,acct,amount,item,tx])=>({
      id:item,description:'Invented '+id,status:'reviewed',overrides:{},created_by:1,
      created_at:'2026-01-01T00:00:00Z',updated_at:'2026-01-01T00:00:00Z',source:'manual',
      transaction_criteria:{start_date:'2026-09-22',end_date:null,granularity:'month',quantity:1,anchor_date:'2026-09-22',payee:'Invented '+id,amount:amount.toFixed(4),to_base:amount,currency:'cad',plaid_account_id:H.ACCT[acct],manual_account_id:null},
      matches:{request_start_date:'2026-09-18',request_end_date:'2026-11-30',expected_occurrence_dates:['2026-09-22','2026-10-22','2026-11-22'],found_transactions:link?[{date:'2026-09-24',transaction_id:tx}]:[],missing_transaction_dates:link?['2026-10-22','2026-11-22']:['2026-09-22','2026-10-22','2026-11-22']}
    }))};
  };
  for (const [day, hour] of [['2026-09-25', 12], ['2026-10-01', 20], ['2026-10-02', 7.5]]) {
    const r = await session.refresh(household(), H.iso(at(day, hour)), shot(day, hour), 'ok');
    const advice = driver.advise(r.data), view = advice.payPeriodViews.find(row => row.start === P.start), bills = ['power', 'stream'].map(id => view.bills.find(row => row.id === id));
    assert.equal(r.data.liveOverlay?.applied,true,'live refresh must qualify');
    const page=await loadStackPage({data:r.data,periods:[]}); assert.equal(page.status(),'rendered'); page.selectPeriod(P.start);
    const context=page.context(), rendered=context.recommendation.payPeriodViews.find(x=>x.start===P.start);
    const shown=reading(r.data,context.recommendation).period(P.start).surplus;
    const text=stripMarkup(page.blockHtml('waterfall')).replace(/\s+/g,' ');
    const sheets=['power','stream'].map(id=>page.sandbox.StackSheet.html(context,'bill:'+id+'@2026-09-22'));
    assert.equal(shown,view.stackSummary.surplus.amount); assert.ok(text.includes('$'+shown.toLocaleString('en-US')));
    for(const [i,sheet] of sheets.entries()) {
      assert.ok(stripMarkup(sheet).includes('$'+[60,30][i]));
      assert.match(sheet,/stack-sheet-check/);
    }
    assert.equal(page.errors.length,0);
    out.push({ surplus: reading(r.data, advice).period(P.start).surplus, paid: bills.map(row => row.status === 'PAID'), left: bills.map(row => cents(row.remaining)),
      named: (view.stackSummary.billsAccount?.transactions || []).find(row => row.date === '2026-09-24' && row.amount === 60)?.label });
  }
  // The timed save, in an archive of its own, over what a server that last read on September 25 holds.
  const own = { rows: [], picture: null }, other = driver.session(own);
  await other.refresh(household(), H.iso(at('2026-10-01', 20)), shot('2026-10-01', 20), 'ok', false);
  const timed = await other.timed(household(), H.iso(at('2026-10-02', 4.5)), shot('2026-10-02', 4.5), P);
  const archives=[shared,own].map(list=>closings(list).map(record=>record.content.publication));
  assert.deepEqual(archives.map(rows=>rows.length),[1,1]);
  for(const records of archives) {
    const [record]=records;
    assert.equal(record.closeStackSurplus.amount,2678);
    assert.deepEqual(['power','stream'].map(id=>{const b=record.bills.find(row=>row.id===id);return [b.id,b.actual,b.remaining,b.status];}),
      [['power',60,0,'PAID'],['stream',30,0,'PAID']]);
  }
  return { running: out[0], finished: out[2], timed };
}

before(async()=>{
  driver=require('./lib/refresh-household/driver')(path.join(__dirname,'..'),{identity,closeConnections:true});
  driver.setMap(H.accountMap); await driver.ready;
  await driver.session().refresh(H.canonical(),H.iso(at('2026-10-01',9)),H.snapshot(rowsFor({rows:()=>[]}),at('2026-10-01',8)),'ok',false);
});
after(()=>driver?.close());
for (const [name,note] of [['link alone',()=>null],['note plus link',bill=>'bill paid: '+bill+' west coast']]) {
  test(name,async()=>{
    const result=await play(note);
    assert.deepEqual([result.running.surplus,result.running.paid,result.running.left],[1888,[true,true],[0,0]]);
    assert.deepEqual([result.finished.surplus,result.finished.paid,result.finished.left],[2678,[true,true],[0,0]]);
    assert.equal(result.timed,'appended');
  });
}
