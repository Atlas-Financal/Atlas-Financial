'use strict';
// Invented direct annual bill: the 300 already left Savings on its due day.
// Its visible sheet belongs to this occurrence, not next year's new goal.
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const compare = process.env.ATLAS_TEST_COMPARE;
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
process.env.REFRESH_HOUSEHOLD_START = '2026-12-04';
const H = require('./lib/refresh-household/house');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
const historyRead = require('../scripts/period-history-read');
const {projectSavingsItems} = require('../scripts/assistant-packet');
const root = path.join(__dirname, '..');
const day = '2027-02-05', p = '2027-01-29', next = '2027-02-12', key = 'yearly-bill:annual';
const at = (d, hour) => Date.parse(d + 'T00:00:00Z') + (hour + 8) * 3600000;
const mode = process.argv[2] || 'exact';
const id = structuredClone(H.identity); id.rules = id.rules.filter(r => r.eventId === 'payroll');
const map = structuredClone(H.accountMap);
map.savingsLinks.links = [{ tagId: 801, goalRef: { kind: 'yearly-bill', id: 'annual' }, occurrenceDate: day,
  effectiveFrom: '2026-12-04', effectiveThrough: '2027-03-01' }];
// The existing guarded driver serves synthesized JSON for these two
// inputs. Declare their synthetic presence too for capture's existence
// checks; do not create or open real identity or period records.
const fs = require('node:fs'), exists = fs.existsSync;
const virtual = new Set([path.join(root, 'public', 'periods.json'), path.join(root, 'docs', 'connectivity', 'transaction-identity.json')]);
fs.existsSync = f => typeof f === 'string' && virtual.has(path.resolve(f)) || exists(f);
const driver = require('./lib/refresh-household/driver')(root, { identity: id, closeConnections: true });
driver.setMap(map);
const multi = ['second','scarce'].includes(mode);
const cash = mode==='scarce' ? 700 : 3500;
function canonical() {
  const data = H.canonical(), plan = data.plan;
  plan.income = [{ ...plan.income[0], amount: 2000 }];
  plan.bills = [{ id: 'annual', label: 'Invented annual cover', payee: 'Invented annual cover', amount: 300, frequency: 'yearly',
    month: 2, day: 5, firstDue: day, confidence: 'confirmed', payingAccount: 'savings', jointCash: false }];
  plan.budget.categories = [{ ...plan.budget.categories[0], plannedPayday: 400 }];
  plan.obligations = []; plan.commitments = multi ? [{ id:'later', label:'Invented later goal', date:'2027-02-20', amount:200, confidence:'confirmed', sinkingFund:true }] : [];
  plan.savingsEarmarks.pools[0].goalRefs = [{ kind:'yearly-bill', id:'annual' }, ...(multi ? [{kind:'commitment',id:'later'}] : [])];
  if (multi) plan.startingCash.breakdown.find(r=>r.id==='savings').value = cash-500;
  return data;
}
let seq=982000;
const row = (acct,date,cents,more={}) => ({ id:++seq, acct,date,cents,from:at(date,7),cat:'Insurance',payee:'Invented annual cover',...more });
const rows = ['2026-12-04','2026-12-18','2027-01-01','2027-01-15',p,next].map(d=>row('chequing-a',d,-200000,{cat:'Payroll',payee:'Invented Employer'}));
const debit = mode==='partial' ? 20000 : 30000;
if (mode!=='none') rows.push(row(mode==='card' ? 'travelvisa':['attributed','routed'].includes(mode)?'chequing-a':'savings',mode==='early'?'2027-02-04':day,debit,{tag:mode==='wrong' ? 802:801,pending:mode==='pending',nobal:mode==='unmoved'}));
if (mode==='ambiguous') rows.push(row('savings',day,30000,{tag:801,pending:true}));
if (mode==='routed') rows.push(row('savings',day,30000,{cat:'Transfer',payee:'AB123 TFR-TO 1234567',from:at(day,6)}),row('chequing-a',day,-30000,{cat:'Transfer',payee:'AB123 TFR-FR 7654321',from:at(day,6.1)}));
function snapshot(d,h) {
  const s=H.snapshot(rows,at(d,h)-60000);
  if (multi) s.accounts.find(a=>a.id===H.ACCT.savings).balance=(Number(s.accounts.find(a=>a.id===H.ACCT.savings).balance)-(3500-cash)).toFixed(2);
  return s;
}
const args=(d,h)=>[canonical(),H.iso(at(d,h)),snapshot(d,h)];
async function history(session, data, d) {
  const reader=historyRead.create({env:{ATLAS_PERIOD_HISTORY_CAPTURE:'on',ATLAS_PERIOD_HISTORY_DATABASE_URL:'invented-local-double'},openStore:session.open,clock:()=>at(d,12),log(){}});
  reader.withHistory(data);for(let i=0;i<50;i++)await new Promise(r=>setImmediate(r));return reader.withHistory(data);
}
async function view(data,d,route) {
  const page=await loadStackPage({data,periods:[]});assert.equal(page.status(),'rendered');
  const v=page.context().recommendation.payPeriodViews.find(v=>v.timelineRole==='current');
  assert.equal(page.selectPeriod(v.start),v.start);
  const actual=v.stackSummary.savings, displayed=v.stackSummary.savingsOnDueDay || actual;
  const sheet=page.sandbox.StackSheet.html(page.context(),'savings:'+key);
  const visible=stripMarkup(page.blockHtml('cards'));
  const current=actual.details?.find(r=>r.key===key), item=displayed.items?.find(r=>r.id===key);
  const views=page.context().recommendation.payPeriodViews;
  const otherView=views.find(v=>v.timelineRole==='next');
  let nextPrinted=null; if(otherView) { assert.equal(page.selectPeriod(otherView.start),otherView.start); nextPrinted=stripMarkup(page.blockHtml('cards')).match(/Unallocated[^$]*\$[\d,]+/)?.[0]??null; page.selectPeriod(v.start); }
  const future=[];
  for(const later of views.filter(entry=>entry.timelineRole==='future')) {
    assert.ok(!later.stackSummary?.savingsOnDueDay, 'future projection must not use a same-day display fact');
    assert.equal(page.selectPeriod(later.start),later.start);
    future.push({start:later.start,savings:later.stackSummary?.savings??null,cards:page.blockHtml('cards')});
  }
  page.selectPeriod(v.start);
  const report={d,route,mode,source:current?.members,canonical:actual.totals,display:displayed.totals,spent:current?.commitmentCost?.taggedSpend?.amount,
    canonicalNeed:actual.items?.find(r=>r.id===key)?.needed,printed:visible.match(/Unallocated[^$]*\$[\d,]+/)?.[0]??null,sheet:stripMarkup(sheet),
    other:displayed.items?.find(r=>r.id==='commitment:later'),nextPrinted,surplus:v.stackSummary.surplus?.amount,displayNeeded:item?.needed};
  console.log(JSON.stringify(report));
  return {actual,displayed,report,v,context:page.context(),data,nextCanonical:otherView?.stackSummary?.savings??null,future};
}
(async()=>{await driver.ready;
 const sessions={refresh:driver.session(),timer:driver.session()};const period={start:'2027-01-15',end:'2027-01-28'},current={start:p,end:'2027-02-11'};
 for(const s of Object.values(sessions)) for(const d of ['exact','second'].includes(mode) ? ['2026-12-04','2026-12-18','2026-12-31','2027-01-01','2027-01-14','2027-01-15','2027-01-28',p] : ['2026-12-04',p]) await s.refresh(...args(d,12),'ok',false);
 const remembered = new Map();
 let errors=[];const check=(got,want,label)=>{try{assert.deepEqual(JSON.parse(JSON.stringify(got)),JSON.parse(JSON.stringify(want)),label);}catch(e){errors.push(e.message)}};
 const good=['exact','second'].includes(mode);
 for(const d of good ? ['2027-02-04',day,'2027-02-06',next] : ['2027-02-04',day]) {
  if(d==='2027-02-06')for(const s of Object.values(sessions))s.restart();
  const bankMode=mode==='incomplete'&&d===day?'partial':'ok';
  await sessions.timer.timed(...args(d,11),d<next?period:current,bankMode);
  const a=await sessions.refresh.refresh(...args(d,13),bankMode,true),b=await sessions.timer.refresh(...args(d,12),bankMode,false);
  for(const [route,reading] of [['refresh',a.data],['timer',await history(sessions.timer,b.data,d)]]) {
   const out=await view(reading,d,route);
   if(good && d===day) {
    check(out.report.source,['annual@'+day],route+' only this annual occurrence');
    check(out.report.canonicalNeed,300,route+' original claim unchanged');
    check(out.report.canonical.balance,cash-300,route+' actual balance');
    check(out.report.spent,300,route+' settled tally');
    check(out.report.display.unallocated,cash-300-(multi?200:0),route+' no second reservation on the paid occurrence');
    check(out.report.displayNeeded,0,route+' old occurrence has no display need');
    const printed = 'Unallocated $'+(cash-300-(multi?200:0)).toLocaleString('en-US');
    check(out.report.printed,printed,route+' current card printed availability');
    check(out.report.nextPrinted,printed,route+' next card reads same observation and roster');
    check(out.report.sheet.includes('Funded $300'),true,route+' sheet gross already funded');
    check(out.report.sheet.includes('Remaining $0'),true,route+' sheet no remaining');
    if(multi)check(out.report.other?.saved,200,route+' later displayed member funded by released pot');
   } else if(d===day) check(out.displayed,out.actual,route+' unproved mode does not release a display claim');
   else check(out.displayed,out.actual,route+' display-only due-day scope');
   if(good && d==='2027-02-06') {
    check(out.report.source,['annual@2028-02-05'],route+' next year is new occurrence');
    check(out.actual.totals.unallocated,Math.max(0,cash-600-(multi?200:0)),route+' future separate reserve remains');
   }
   const records = sessions[route].rows.map(r=>r.record);
   const content = records.map(raw=>JSON.parse(raw).content);
   for(const [i,raw] of records.entries()) {
    const archiveKey = route+':'+sessions[route].rows[i].revision_id;
    if(remembered.has(archiveKey))check(raw,remembered.get(archiveKey),route+' existing archive unchanged through restart');
    remembered.set(archiveKey,raw);
   }
   const print=JSON.stringify({d,route,mode,canonical:digest(out.actual),surplus:digest(out.v.stackSummary.surplus),
    backing:digest(out.context.recommendation.savingsFunding),assistant:digest(projectSavingsItems(reading,out.context.recommendation)),
    nextCanonical:digest(out.nextCanonical),future:digest(out.future),futureCount:out.future.length,
    publications:digest(content.map(c=>({kind:c.kind,period:c.period,asOf:c.asOf,closingState:c.closingState,publication:c.publication}))),archiveCount:records.length});
   if(compare)require('node:fs').appendFileSync(compare,print+'\n');
  }
 }
 if(good)for(const [route,s] of Object.entries(sessions))check(s.rows.some(r=>JSON.parse(r.record).content?.period?.start===p),true,route+' actual old period archive exists');
 console.log(JSON.stringify({mode,errors}));console.log(errors.length ? '0/1 passed' : '1/1 passed');if(errors.length)process.exitCode=1;
})().catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>driver.close());
