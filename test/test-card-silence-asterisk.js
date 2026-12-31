'use strict';
/* Invented A45. Hand expectation before execution:
Dec18–31: $1,000 - cash groceries $150 - card $35 - hidden card $64 = $751.
No hidden purchase: $815. Jan1–14: $1,000 - planned groceries $150 = $850.
While frozen, Dec shows $815 until the hidden row becomes visible, but both savers must wait.
Asterisk only when another account's successful sync is >=2 calendar days beyond the card.
All accounts quiet together (Dec19–21): no additional marker. Catch-up Jan3 clears marker,
both savers save only once after OpenRows' incumbent five-sync-day hold, with 751 for hidden and 815 for no-hidden.
*/
const assert = require('node:assert/strict'), path = require('node:path');
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' },
  { eventId: 'hydro', payeePattern: 'Invented Hydro Co', atlasAccountId: 'chequing-a', direction: 'debit' }] };
// In this one process a module first loaded during a reading would make the server drop that reading; its own worker thread has none of that.
require('../scripts/scoped-card-admission');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
if (!require('node:fs').existsSync(path.join(__dirname,'..','.git'))) Object.assign(process.env,{RENDER:'true',RENDER_GIT_COMMIT:'a'.repeat(40)});
const fs = require('node:fs'), exists = fs.existsSync;
fs.existsSync = p => typeof p === 'string' && [path.join(__dirname,'..','public','periods.json'),path.join(__dirname,'..','docs','connectivity','transaction-identity.json')].includes(path.resolve(p)) || exists(p);
const CASH = { 'chequing-a': [1001, 5000], 'chequing-b': [1002, 1000], savings: [1003, 1000] }, CARDS = { travelvisa: 2001, cashback: 2002 }, START = '2026-11-06';
const CATS = { Groceries: 501, Payroll: 507, Transfer: 508, Utilities: 510 };
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live', mappings: [
  ...Object.entries(CASH).map(([id, [n]]) => ({ providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: 'household-cash' })),
  ...Object.entries(CARDS).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'debts', id }, atlasRole: 'revolving-credit' }))] });
const canonical = () => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: 'Invented ' + id, structure: 'Revolving', secured: false, balance: 500, pending: 0, rate: 0, limit: 8000, statementCloseDay: 17, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.entries(CASH).map(([id, [, value]]) => ({ id, label: 'Invented ' + id, value, evidenceDate: START, confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 1000, confidence: 'confirmed' }],
    bills: [],
    obligations: [],
    commitments: [], groups: [], funding: { options: [] },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [], opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } },
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 150, confidence: 'confirmed', from: ['Groceries'] }] } } });
const row = (acct, date, amount, payee, cat = 'Transfer', more) => ({ acct, date, amount, payee, cat, ...more });
const minimum = date => [row('chequing-a', date, 60, 'TV123 TFR-TO C/C', 'Transfer', { notes: 'card payment: Travel Visa' }), row('travelvisa', date, -60, 'PAYMENT - THANK YOU')];
const household = [...['2026-11-06','2026-11-20','2026-12-04','2026-12-18','2027-01-01'].map(d=>row('chequing-a',d,-1000,'Invented Employer','Payroll')),
  row('chequing-a','2026-12-18',150,'Invented Grocer','Groceries'),
  row('travelvisa','2026-12-19',35,'Invented Shop','Groceries')];
const hidden = row('travelvisa','2026-12-20',64,'Invented Shop 2','Groceries');
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000);
function snapshot(rows, day, hour) {
  const when = new Date(at(day, hour) - 600000).toISOString(), seen = rows.map((r, i) => ({ ...r, id: 500001 + i })).filter(r => r.date <= day);
  const stamp = { currency: 'cad', institution_name: 'Invented Bank', balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active' };
  const moved = id => seen.filter(r => r.acct === id && r.date >= START && !r.pending).reduce((sum, r) => sum + r.amount, 0);
  const named = id => ({ name: 'Invented ' + id, display_name: 'Invented ' + id });
  return { tags: [], recurring: [], categories: Object.entries(CATS).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: name === 'Transfer', exclude_from_budget: false, archived: false, is_group: false })),
    accounts: [...Object.entries(CASH).map(([id, [n, open]]) => ({ id: n, ...named(id), type: 'depository', subtype: 'checking', balance: (open - moved(id)).toFixed(2), limit: null, ...stamp })),
      ...Object.entries(CARDS).map(([id, n]) => ({ id: n, ...named(id), type: 'credit', subtype: 'credit card', balance: (500 + moved(id)).toFixed(2), limit: 8000, ...stamp }))],
    transactions: seen.map(r => ({ id: r.id, date: r.date, amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.payee, notes: r.notes || null, category_id: CATS[r.cat],
      plaid_account_id: CASH[r.acct]?.[0] || CARDS[r.acct], is_pending: !!r.pending, group_parent_id: null, status: 'reviewed', tag_ids: [], recurring_id: null, plaid_metadata: null })) };
}

const P = {start:'2026-12-18',end:'2026-12-31'}, JAN={start:'2027-01-01',end:'2027-01-14'};
function make(day, hour, kind){
 const frozen=kind!=='fresh' && kind!=='weekend' && day>='2026-12-20' && day<'2027-01-03';
 const rows= kind==='no-hidden'||kind==='weekend'||(kind==='short'&&day<'2027-01-05')||frozen ? household : [...household,hidden];
 const st=snapshot(rows,day,hour);
 if(frozen && kind!=='weekend'){
  const t=snapshot(household,'2026-12-19',hour).accounts.find(a=>a.id===2001);
  Object.assign(st.accounts.find(a=>a.id===2001),t);
 }
 if(kind==='weekend'&&day>='2026-12-20'&&day<='2026-12-21'){
  const t=snapshot(household,'2026-12-19',hour).accounts;
  st.accounts=t;
 }
 return st;
}
const closes=s=>s.rows.map(r=>JSON.parse(r.record).content).filter(c=>c.kind==='closing'&&c.period.start===P.start).map(c=>[c.closingState,c.publication.closeStackSurplus?.amount??null]);
const page=(d,p)=>driver.advise(d).payPeriodViews.find(v=>v.start===p.start);
async function run(kind){
 const press=driver.session(),timer=driver.session();
 const go=(s,day,hour,cap)=>s.refresh(canonical(),at(day,hour).toISOString(),make(day,hour,kind),'ok',cap);
 for(const day of ['2026-12-18','2026-12-19','2026-12-20','2026-12-21','2026-12-22','2026-12-31','2027-01-01','2027-01-02','2027-01-03','2027-01-04','2027-01-05','2027-01-06','2027-01-07','2027-01-08','2027-01-09','2027-01-10']){
  if(day==='2027-01-02'&&kind==='hidden'){press.restart();timer.restart();}
  const r=await go(press,day,12,true);await go(timer,day,12,false);
  if(day>'2026-12-31')await timer.timed(canonical(),at(day,13).toISOString(),make(day,13,kind),P);
  const ended=page(r.data,P),active=page(r.data,day>'2026-12-31'?JAN:P);
  const l=active?.stackSummary?.credit?.lines?.find(l=>l.id==='travelvisa');
  const pg=await require('./lib/budget-page-harness').loadStackPage({data:r.data,periods:{monthly:[]}});
  const markup=pg.blockHtml('credit');
  const cardRow=markup.match(/data-stack-sheet="card:travelvisa">[\s\S]*?<\/li>/)?.[0]||'';
  const peerRow=markup.match(/data-stack-sheet="card:cashback">[\s\S]*?<\/li>/)?.[0]||'';
  if(pg.status()!=='rendered'||!cardRow||!peerRow)throw Error('credit page did not render:'+pg.status());
  const star=cardRow.includes('data-card-activity-stale');
  const expectStar = ['hidden','no-hidden','short'].includes(kind) && day >= '2026-12-21' && day < '2027-01-03';
  // Marker is an adornment only: exact own feed date remains visible in the sheet.
  assert.equal(star,expectStar,kind+' '+day+' actual card row asterisk');
  if(expectStar){
   assert.equal(l.activityObservedAt,'2026-12-19',kind+' '+day+' original activity date');
   assert.match(cardRow,/aria-label="card activity delayed">\s*\*/);
  }
  if(day>'2026-12-31'){
   pg.selectPeriod(P.start);
   assert.equal(pg.blockHtml('credit').includes('data-card-activity-stale'),false,'never label a finished period with current lag');
  }
  if(peerRow.includes('data-card-activity-stale'))throw Error('fresh peer has a star');

  const visible64=(kind==='fresh'&&day>='2026-12-20')||(kind==='hidden'&&day>='2027-01-03')||(kind==='short'&&day>='2027-01-05');
  const expected=day<'2026-12-19'?850:visible64?751:815;
  assert.equal(ended?.stackSummary?.surplus?.amount,expected,kind+' '+day+' December figure');
  assert.equal(active?.stackSummary?.surplus?.amount,day>'2026-12-31'?850:expected,kind+' '+day+' active figure');
  const saveDay=['fresh','weekend'].includes(kind)?'2027-01-01':'2027-01-08';
  const expectSaved=day>=saveDay?[['complete-at-capture', ['fresh','hidden','short'].includes(kind)?751:815]]:[];
  assert.deepEqual(closes(press),expectSaved,kind+' '+day+' refresh archive');
  assert.deepEqual(closes(timer),expectSaved,kind+' '+day+' timer archive');
  console.log('PASS',kind,day,expected,star,JSON.stringify(expectSaved));
 }
}

// An actual provider-wide refusal is not a mere shared quiet day. All
// previously proved bank-backed cards get the same mark, with no arithmetic
// change. A retained picture without that provider-failure proof does not.
async function wholeBankFailure(){
 const press=driver.session(),timer=driver.session();
 const go=(s,day,hour,mode,cap)=>s.refresh(canonical(),at(day,hour).toISOString(),make(day,hour,'fresh'),mode,cap);
 const render=async(d,p)=>{
  const before=JSON.stringify(d), advice=JSON.stringify(driver.advise(d));
  const pg=await require('./lib/budget-page-harness').loadStackPage({data:d,periods:{monthly:[]}});
  assert.equal(pg.status(),'rendered');
  if(p)assert.equal(pg.selectPeriod(p.start),p.start);
  const html=pg.blockHtml('credit');
  const marked=[...html.matchAll(/data-stack-sheet="card:([^"]+)">[\s\S]*?<\/li>/g)]
    .filter(match=>match[0].includes('data-card-activity-stale')).map(match=>match[1]).sort();
  assert.equal(JSON.stringify(d),before,'display must not edit observation');
  assert.equal(JSON.stringify(driver.advise(d)),advice,'display must not edit financial advice');
  return {html,marked};
 };
 const byMarker=html=>html.replace(/<span data-card-activity-stale role="img" aria-label="card activity delayed">\s*\*<\/span>/g,'');
 for(const s of [press,timer]){
  await go(s,'2026-12-18',12,'ok',false);
  await go(s,'2026-12-31',12,'ok',false);
 }
 const baseline=await go(press,'2026-12-31',13,'ok',false);
 const initial=await render(baseline.data,P);
 assert.deepEqual(initial.marked,[],'all fresh');
 assert.equal(page(baseline.data,P).stackSummary.surplus.amount,751);
 assert.equal(page(baseline.data,JAN).stackSummary.surplus.amount,850);
 const failed=await go(press,'2026-12-31',14,'down',false);
 const data=failed.data, retained=data.liveOverlay.retainedRefresh;
 assert.equal(retained.attempt.source,'provider','failed provider actually ran');
 assert.equal(retained.attempt.qualified,false);
 assert.equal(retained.attempt.reason,'provider-unavailable');
 assert.equal(page(data,P).stackSummary.surplus.amount,751);
 assert.equal(page(data,JAN).stackSummary.surplus.amount,850);
 const marked=await render(data,P);
 assert.deepEqual(marked.marked,['cashback','travelvisa'],'whole bank failed: both cards marked');
 for(const reason of ['provider-request-timeout','live-refresh-timeout']){
  const copy=structuredClone(data);copy.liveOverlay.retainedRefresh.attempt.reason=reason;
  assert.deepEqual((await render(copy,P)).marked,['cashback','travelvisa'],reason);
 }
 for(const [name,change] of [
  ['request not yet sent',a=>{a.source=null;}],
  ['plan withheld after completed provider read',a=>{a.reason='current-plan-withheld';}],
  ['bad attempt clock',a=>{a.attemptedAt=retained.observedAt;}]
 ]){
  const copy=structuredClone(data);change(copy.liveOverlay.retainedRefresh.attempt);
  const control=await render(copy,P);
  assert.deepEqual(control.marked,[],name);
  assert.equal(byMarker(marked.html),control.html,name+': same amounts and row text apart from marker');
 }
 const noFeed=structuredClone(data);
 const peer=noFeed.liveOverlay.currentPeriodActuals.syncEvidence.find(r=>r.id==='cashback');
 peer.syncEvidence='unknown';peer.reason='account-transaction-evidence-unavailable';
 assert.deepEqual((await render(noFeed,P)).marked,['travelvisa'],'no mark for unproved feed');
 assert.deepEqual(closes(press),[],'failed current reading writes no close');
 const failureAcross=await go(press,'2027-01-01',12,'down',true);
 await go(timer,'2027-01-01',12,'down',false);
 await timer.timed(canonical(),at('2027-01-01',13).toISOString(),make('2027-01-01',13,'fresh'),P,'down');
 assert.deepEqual(closes(press),[],'refresh waits across payday');
 assert.deepEqual(closes(timer),[],'timer waits across payday');
 assert.deepEqual((await render(failureAcross.data,P)).marked,[],'saved/finished view gets no live bank marker');
 assert.deepEqual((await render(failureAcross.data,JAN)).marked,['cashback','travelvisa'],'active view keeps the whole-bank marker after payday');
 assert.equal(page(failureAcross.data,P).stackSummary.surplus.amount,751);
 assert.equal(page(failureAcross.data,JAN).stackSummary.surplus.amount,850);
 const recovered=await go(press,'2027-01-03',12,'ok',true);
 await go(timer,'2027-01-03',12,'ok',false);
 await timer.timed(canonical(),at('2027-01-03',13).toISOString(),make('2027-01-03',13,'fresh'),P);
 const savedBytes=JSON.stringify([press.rows,timer.rows]);
 assert.deepEqual((await render(recovered.data,JAN)).marked,[],'new complete reading clears marks');
 assert.deepEqual((await render(recovered.data,P)).marked,[],'finished/saved never marked');
 assert.equal(JSON.stringify([press.rows,timer.rows]),savedBytes,'render does not alter either archive byte');
 const closeBytes=s=>s.rows.filter(r=>{const c=JSON.parse(r.record).content;return c.kind==='closing'&&c.period.start===P.start;}).map(r=>r.record);
 console.log('SAVED DISPLAY CONTROL',require('node:crypto').createHash('sha256').update(JSON.stringify(closeBytes(press))).digest('hex'),require('node:crypto').createHash('sha256').update(JSON.stringify(closeBytes(timer))).digest('hex'));
 assert.equal(page(recovered.data,P).stackSummary.surplus.amount,751);
 assert.equal(page(recovered.data,JAN).stackSummary.surplus.amount,850);
 assert.deepEqual(closes(press),[['complete-at-capture',751]],'refresh stores original hand figure once');
 assert.deepEqual(closes(timer),[['complete-at-capture',751]],'timer stores original hand figure once');
 console.log('PASS whole provider failure, unchanged figures, fresh/invalid-provenance/unproved-feed controls, both savers');
}
(async()=>{await driver.ready;await driver.session().refresh(canonical(),at('2026-12-18',10).toISOString(),make('2026-12-18',10,'fresh'),'ok',false);for(const k of process.argv.slice(2).length?process.argv.slice(2):['fresh','hidden','no-hidden','weekend','short','bank-failure'])await (k==='bank-failure'?wholeBankFailure():run(k));driver.close();})().catch(e=>{console.error(e);driver.close();process.exitCode=1;});
