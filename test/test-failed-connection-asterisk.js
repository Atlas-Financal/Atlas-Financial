'use strict';
/* Hand before running: Dec $1000 - 249 spent = $751; Jan $1000 - $150 planned = $850.
A zero-movement HELOC does not change either number. A definite provider failure on a
unique account marks that debt only (not its quiet peers); HELOC follows the same rule.
A later successful current reading clears a failure; a historical or upcoming period is never marked.
Unparseable evidence is not proof of connection failure. A quiet good connection remains unmarked. */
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
const CASH = { 'chequing-a': [1001, 5000], 'chequing-b': [1002, 1000], savings: [1003, 1000] }, CARDS = { travelvisa: 2001, cashback: 2002, heloc: 2003 }, START = '2026-11-06';
const CATS = { Groceries: 501, Payroll: 507, Transfer: 508, Utilities: 510 };
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live', mappings: [
  ...Object.entries(CASH).map(([id, [n]]) => ({ providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: 'household-cash' })),
  ...Object.entries(CARDS).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'debts', id }, atlasRole: id === 'heloc' ? 'heloc' : 'revolving-credit' }))] });
const canonical = () => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys(CARDS).map(id => ({ id, label: 'Invented ' + id, structure: id === 'heloc' ? 'Interest-only revolving — never amortises' : 'Revolving', secured: id === 'heloc', balance: 500, pending: 0, rate: 0, limit: 8000, statementCloseDay: 17, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.entries(CASH).map(([id, [, value]]) => ({ id, label: 'Invented ' + id, value, evidenceDate: START, confidence: 'confirmed' })) },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 1000, confidence: 'confirmed' }],
    bills: [],
    obligations: [],
    commitments: [], groups: [], funding: { options: [] },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [], opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } },
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 150, confidence: 'confirmed', from: ['Groceries'] }] } } });
const row = (acct, date, amount, payee, cat = 'Transfer', more) => ({ acct, date, amount, payee, cat, ...more });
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
      ...Object.entries(CARDS).map(([id, n]) => ({ id: n, ...named(id), type: 'credit', subtype: id === 'heloc' ? 'line of credit' : 'credit card', balance: (500 + moved(id)).toFixed(2), limit: 8000, ...stamp }))],
    transactions: seen.map(r => ({ id: r.id, date: r.date, amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.payee, notes: r.notes || null, category_id: CATS[r.cat],
      plaid_account_id: CASH[r.acct]?.[0] || CARDS[r.acct], is_pending: !!r.pending, group_parent_id: null, status: 'reviewed', tag_ids: [], recurring_id: null, plaid_metadata: null })) };
}

const P = {start:'2026-12-18',end:'2026-12-31'}, JAN={start:'2027-01-01',end:'2027-01-14'};

const page=(d,p)=>driver.advise(d).payPeriodViews.find(v=>v.start===p.start);
const pgHarness=require('./lib/budget-page-harness');
const all=['cashback','heloc','travelvisa'];
let failures=0, checks=0;
function eq(actual,expected,label){ checks++;try{assert.deepEqual(actual,expected);console.log('PASS',label,typeof actual==='string'&&actual.length>200?'[equal markup]':JSON.stringify(actual));}catch(e){failures++;console.log('FAIL',label,'expected',typeof expected==='string'&&expected.length>200?'[markup]':JSON.stringify(expected),'got',typeof actual==='string'&&actual.length>200?'[different markup]':JSON.stringify(actual));}}
function fresh(day,hour){ return snapshot([...household,hidden],day,hour); }
async function render(data,p=P,requireRows=true){
 const oldData=JSON.stringify(data), oldAdvice=JSON.stringify(driver.advise(data));
 const pg=await pgHarness.loadStackPage({data,periods:{monthly:[]}});
 assert.equal(pg.status(),'rendered'); pg.selectPeriod(p.start);
 const html=pg.blockHtml('credit');
 const rows=[...html.matchAll(/data-stack-sheet="card:([^"]+)">[\s\S]*?<\/li>/g)];
 const marked=rows.filter(m=>m[0].includes('data-card-activity-stale')).map(m=>m[1]).sort();
 if(p===P && requireRows) assert.ok(all.every(id=>rows.some(m=>m[1]===id)), 'all three mapped debt rows exist');
 assert.equal(JSON.stringify(data),oldData); assert.equal(JSON.stringify(driver.advise(data)),oldAdvice);
 return {marked,html,mappedRows:rows.filter(m=>all.includes(m[1])).length};
}
const strip=html=>html.replace(/<span data-card-activity-stale role="img" aria-label="card activity delayed">\s*\*<\/span>/g,'');
async function run(){
 await driver.ready;
 // Warm the same worker/module paths as the A45 integration harness.
 const s=driver.session();
 const go=(st,day,hour,mode='ok')=>s.refresh(canonical(),at(day,hour).toISOString(),st,mode,false);
 await go(fresh('2026-12-18',12),'2026-12-18',12);
 const base=await go(fresh('2026-12-31',12),'2026-12-31',12);
 eq(page(base.data,P).stackSummary.surplus.amount,751,'fresh hand December');
 eq(page(base.data,JAN).stackSummary.surplus.amount,850,'fresh hand January');
 eq((await render(base.data)).marked,[],'fresh accounts');
 // Failed status is witnessed by the actual provider adapter; all other feeds keep their successful dates.
 let hour=13;
 for(const [id,status,expect] of [['travelvisa','error',['travelvisa']],['cashback','relink',['cashback']],['travelvisa','inactive',['travelvisa']],['heloc','error',['heloc']],['heloc','relink',['heloc']],['heloc','inactive',['heloc']]]){
   let st=fresh('2026-12-31',hour);
   st.accounts.find(a=>a.id===CARDS[id]).status=status;
   const r=await go(st,'2026-12-31',hour);
   const got=await render(r.data);
   eq(got.marked,expect,id+' '+status+' actual refresh');
   eq(page(r.data,P).stackSummary.surplus.amount,751,'failed status retained December');
   eq(page(r.data,JAN).stackSummary.surplus.amount,850,'failed status retained January');
   eq(strip(got.html),strip((await render(base.data)).html),'no row text or figure change except marker');
   hour++;
 }
 const recovered=await go(fresh('2026-12-31',19),'2026-12-31',19);
 eq((await render(recovered.data)).marked,[],'successful fresh read clears marks');
 // Peer age and whole-provider failure controls (same known state, no calculation changes).
 const delayed=fresh('2026-12-31',20); const old= fresh('2026-12-28',20).accounts.find(a=>a.id===CARDS.heloc);
 Object.assign(delayed.accounts.find(a=>a.id===CARDS.heloc),old);
 const h=await go(delayed,'2026-12-31',20);
 eq((await render(h.data)).marked,['heloc'],'HELOC feed 3 days behind peers');
 const qday='2026-12-30';
 // UI-only all-quiet control uses the ordinary publication of equal sync days rather than old balance evidence.
 const equal=structuredClone(base.data); for(const x of equal.liveOverlay.currentPeriodActuals.syncEvidence)if(x.syncEvidence==='proven')x.transactionSyncDay=qday;
 eq((await render(equal)).marked,[],'all successful feeds equally quiet');
 const failed=await go(fresh('2026-12-31',22),'2026-12-31',22,'down');
 eq((await render(failed.data)).marked,all,'whole bank refusal marks bank-backed credit plus HELOC');
 // A bad clock/unknown source is not a failed-connection witness; and the past and future views never wear the mark.
 const bad=structuredClone(base.data), badRow=bad.liveOverlay.currentPeriodActuals.syncEvidence.find(a=>a.id==='travelvisa');
 Object.assign(badRow,{syncEvidence:'failed',reason:'sync-field-unparseable'}); delete badRow.transactionSyncDay;
 eq((await render(bad)).marked,[],'unreadable sync field alone is not explicit failed connection');
 // A fresh incomplete publication (no retained receipt) uses its unique failed row.
 const direct=structuredClone(bad), directRow=direct.liveOverlay.currentPeriodActuals.syncEvidence.find(a=>a.id==='travelvisa');
 directRow.reason='sync-status-failure';
 eq((await render(direct)).marked,['travelvisa'],'explicit failure on current packet');
 direct.liveOverlay.currentPeriodActuals.syncEvidence.push(structuredClone(directRow));
 eq((await render(direct)).marked,[],'duplicate mapping is ambiguous');
 // An old receipt, unknown source, or invalid clock cannot attach a new mark.
 const oldAttempt=structuredClone(failed.data);
 oldAttempt.liveOverlay.retainedRefresh.attempt.reason='current-observation-unavailable';
 oldAttempt.liveOverlay.retainedRefresh.attempt.failedCreditConnections=['travelvisa'];
 oldAttempt.liveOverlay.retainedRefresh.attempt.checkedAt=oldAttempt.liveOverlay.retainedRefresh.observedAt;
 eq((await render(oldAttempt)).marked,['heloc'],'old failure receipt contributes no mark; existing peer lag remains');
 oldAttempt.liveOverlay.retainedRefresh.attempt.checkedAt=oldAttempt.liveOverlay.retainedRefresh.attempt.attemptedAt;
 oldAttempt.liveOverlay.retainedRefresh.attempt.source=null;
 eq((await render(oldAttempt)).marked,['heloc'],'unknown attempt source contributes no mark');
 // Actual cold opening with no retained picture: the missing picture does not turn provider failure into a figure.
 const cold=driver.session(), coldState=fresh('2026-12-31',23), currentCanonical=canonical();
 currentCanonical.meta.asOf='2026-12-31'; coldState.accounts.find(a=>a.id===CARDS.heloc).status='error';
 const coldRead=await cold.refresh(currentCanonical,at('2026-12-31',23).toISOString(),coldState,'ok',false);
 const coldPage=await render(coldRead.data,P,false);
 eq(coldPage.marked,[],'cold failed opening without a published card row invents no marker or row');
 eq(coldPage.mappedRows,0,'cold failed opening holds all dependent rows');
 eq(page(coldRead.data,P).stackSummary.surplus.amount,null,'cold failure does not manufacture Surplus');

 eq((await render(failed.data,JAN)).marked,[],'upcoming period stays unmarked');
 eq(s.rows.length,0,'no history writes in closed-period-free probe');
 // Both close entry points must hold a failed read across payday and then
 // archive the same exact hand figure upon fresh recovery. The failure is
 // display information, never permission to capture the rejected packet.
 const press=driver.session(),timer=driver.session();
 const nextFailed=fresh('2027-01-01',12);
 nextFailed.accounts.find(a=>a.id===CARDS.travelvisa).status='relink';
 for(const session of [press,timer]){
   await session.refresh(canonical(),at('2026-12-18',12).toISOString(),fresh('2026-12-18',12),'ok',false);
   await session.refresh(canonical(),at('2026-12-31',12).toISOString(),fresh('2026-12-31',12),'ok',false);
 }
 const cross=await press.refresh(canonical(),at('2027-01-01',12).toISOString(),nextFailed,'ok',true);
 await timer.refresh(canonical(),at('2027-01-01',12).toISOString(),nextFailed,'ok',false);
 await timer.timed(canonical(),at('2027-01-01',13).toISOString(),nextFailed,P);
 const closes=session=>session.rows.map(r=>JSON.parse(r.record).content).filter(c=>c.kind==='closing'&&c.period.start===P.start).map(c=>c.publication.closeStackSurplus?.amount??null);
 eq(closes(press),[],'failed connection refresh saver holds');
 eq(closes(timer),[],'failed connection timed saver holds');
 eq((await render(cross.data,P)).marked,[],'prior period across payday stays unmarked');
 eq((await render(cross.data,JAN)).marked,['travelvisa'],'active period across payday carries failed connection mark');
 const recoveredAfter=await press.refresh(canonical(),at('2027-01-03',12).toISOString(),fresh('2027-01-03',12),'ok',true);
 await timer.refresh(canonical(),at('2027-01-03',12).toISOString(),fresh('2027-01-03',12),'ok',false);
 await timer.timed(canonical(),at('2027-01-03',13).toISOString(),fresh('2027-01-03',13),P);
 eq(closes(press),[751],'fresh read refresh saver captures hand figure once');
 eq(closes(timer),[751],'fresh read timed saver captures hand figure once');
 const bytes=JSON.stringify([press.rows,timer.rows]);
 eq((await render(recoveredAfter.data,JAN)).marked,[],'fresh read clears active marker after payday');
 eq((await render(recoveredAfter.data,P)).marked,[],'saved view is not marked');
 assert.equal(JSON.stringify([press.rows,timer.rows]),bytes,'render cannot change stored records');

 driver.close(); console.log('RESULT',checks-failures+'/'+checks); if(failures)process.exitCode=1;
}
run().catch(e=>{console.error(e);driver.close();process.exitCode=1;});
