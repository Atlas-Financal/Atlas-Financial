'use strict';
// A19. Invented reading, real page scripts in the recording DOM. No provider,
// filesystem data, or real account access: a passive authenticated status
// read is the only data route a resumed page may ask. Numbers are untouched.
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadStackPage } = require('./lib/budget-page-harness');
const fixture = require('./fixtures/figures-inputs/stack-card-summary.json').data;
const OLD = '2026-08-20T18:00:00.000Z', NEW = '2026-08-21T18:00:00.000Z';
const old = structuredClone(fixture), fresh = structuredClone(old);
fresh.meta.asOf = '2026-08-21';
Object.assign(fresh.liveOverlay, { fetchedAt: NEW, observedAt: NEW, effectiveAsOf: '2026-08-21', observedAsOf: '2026-08-21' });
// Once the server's recent-current window has passed it serves the same
// newest compatible picture dated, even before any later observation attempt.
const retained = structuredClone(fresh);
retained.liveOverlay.retainedRefresh = { observedAt: NEW, asOf: '2026-08-21',
  attempt: { source: null, qualified: false, checkedAt: null, attemptedAt: null, reason: 'current-observation-unavailable' } };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const read = data => Promise.resolve({ status: 200, ok: true, headers: new Headers({ 'X-Atlas-Observation-Qualified': data?.liveOverlay?.retainedRefresh ? 'false' : 'true' }), json: async () => structuredClone(data) });
async function prove(candidate) {
  let now = Date.parse(OLD), reply = candidate, dataRequests = [], events = {}, clocks = [];
  class PhoneClock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const page = await loadStackPage({ data: old, globals: {
    Date: PhoneClock,
    addEventListener(type, fn) { (events[type] ||= []).push(fn); },
    setInterval(fn) { clocks.push(fn); return null; },
    fetch(url) {
      const route = String(url);
      if (!route.startsWith('/data.json')) return read(null);
      dataRequests.push(route);
      if (dataRequests.length === 1) return read(old);
      if (reply === null) return { status: 401, ok: false };
      if (route !== '/data.json?refresh=status') throw Error('resume tried to start a provider refresh');
      return read(reply);
    },
  } });
  assert.equal(page.status(), 'rendered');
  const app = vm.runInContext('App', page.sandbox), doc = page.document;
  assert.equal(app.data.liveOverlay.fetchedAt, OLD);
  const turn = hidden => {
    doc.hidden = hidden; doc.visibilityState = hidden ? 'hidden' : 'visible';
    for (const fn of doc.listeners.visibilitychange || []) fn({});
  };
  turn(true); now = Date.parse(NEW); clocks.forEach(fn => fn());
  assert.deepEqual(dataRequests, ['/data.json'], 'no unattended read while asleep');
  turn(false); for (const fn of events.focus || []) fn({});
  for (let i=0; i<60 && app.data.liveOverlay.fetchedAt !== NEW; i++) await pause(10);
  assert.deepEqual(dataRequests, ['/data.json', '/data.json?refresh=status'], 'on pickup ask server status once, not an ordinary open or force');
  assert.equal(app.data.liveOverlay.fetchedAt, NEW, 'newest retained reading installed in the same page');
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectedKey(), '2026-08-14', 'current period stayed selected');
  const shown = app.data, before = page.blockHtml('waterfall');
  // The next pickup finds an older response. It cannot overwrite known newer figures.
  now += 10000; reply = old; turn(true); turn(false); await pause(100);
  assert.equal(dataRequests.at(-1), '/data.json?refresh=status');
  assert.equal(dataRequests.length, 3, 'one status per pickup');
  assert.equal(app.data, shown);
  assert.equal(page.blockHtml('waterfall'), before);
  // A newly served but dated picture after the grace has passed must never reset the page's age.
  now = Date.parse('2026-08-24T18:00:00.000Z'); turn(true); clocks.forEach(fn=>fn());
  assert.ok(doc.documentElement.getAttribute('data-page-day-passed'));
  reply = structuredClone(candidate);
  reply.liveOverlay.fetchedAt = '2026-08-21T18:30:00.000Z';
  reply.liveOverlay.observedAt = reply.liveOverlay.fetchedAt;
  if(reply.liveOverlay.retainedRefresh) reply.liveOverlay.retainedRefresh.observedAt=reply.liveOverlay.fetchedAt;
  turn(false); await pause(100);
  assert.equal(app.data.liveOverlay.fetchedAt,'2026-08-21T18:30:00.000Z');
  assert.ok(doc.documentElement.getAttribute('data-page-day-passed'), 'an old passive reading does not erase the dated notice');
  // A 401 on pickup is an authentication refusal, never an old-page fallback.
  now += 10000; reply = null; turn(true); turn(false); await pause(100);
  assert.equal(page.sandbox.location.href, '/login');
  assert.ok(doc.created.some(el=>el.textContent==='Sign in to view Budget.'));
  assert.deepEqual(page.errors, []);
  console.log('PASS phone resume: no unattended read, one status on pickup, newest reading in place, no rollback');
}
// The real provider conversion used by browser-open-page-over-payday, with only invented inputs.
// Expected by hand: October 9–22 ends on the 22nd, the 23rd starts a distinct period,
// and the refused refresh cannot move the October 22 balance date into October 23.
async function proveFailedPayday(mode='ordinary') {
  const H = require('./acceptance/harness'), Live = require('../scripts/live-plan');
  const day = '2026-10-22', payday = '2026-10-23', evening = '2026-10-23T05:30:00Z', morning = '2026-10-23T15:00:00Z';
  const w = H.baseWorld(day);
  w.budget[0].plannedPayday = 300;
  w.transactions = [
    H.lm({ date:'2026-10-09', amount:-1400, account:'chequing-a', category:'Payroll', payee:'Invented employer' }),
    H.lm({ date:'2026-10-15', amount:45.5, account:'chequing-a', category:'Groceries', payee:'Invented Market' })
  ];
  H.productionOpening(w);
  const payload = H.rawPayload(w); payload.fetchedAt = evening;
  for (const account of payload.plaid_accounts) account.balance_last_update = evening;
  const { data: end } = Live.fromObservation({ payload, data:H.canonicalOf(w,H.planOf(w)), accountMap:H.accountMapOf(w), identity:H.identityOf(w), periods:[] });
  const refused = { ...end, liveOverlay: { ...end.liveOverlay, retainedRefresh: { observedAt:end.liveOverlay.observedAt || evening, asOf:day,
    attempt:{source:'provider',qualified:false,checkedAt:null,attemptedAt:morning,reason:'live-observation-unavailable'} } } };
  let now=Date.parse(evening), clocks=[], routes=[];
  class Clock extends Date { constructor(...args){super(...(args.length?args:[now]));} static now(){return now;} }
  const page = await loadStackPage({data:end,globals:{
    Date:Clock, setInterval(fn){clocks.push(fn);return null;},
    fetch(url){
      if(!String(url).startsWith('/data.json'))return read(null);
      routes.push(String(url));
      if(mode!=='ordinary'&&routes.length===2)
        return read(end).then(response=>({...response,headers:new Headers({'X-Atlas-Refresh-State':'running'})}));
      return read(routes.length===1?end:refused);
    }
  }});
  assert.equal(page.selectedKey(),'2026-10-09');
  const doc=page.document;
  // This recording DOM normally ignores removals; implement the root attribute removal this test observes.
  doc.documentElement.removeAttribute=function(name){delete this.attributes[name];};
  doc.hidden=true; doc.visibilityState='hidden';
  now=Date.parse(morning); clocks.forEach(fn=>fn());
  assert.equal(doc.documentElement.getAttribute('data-page-day-passed'),day);
  const turn = hidden => {
    doc.hidden=hidden; doc.visibilityState=hidden?'hidden':'visible';
    for(const fn of doc.listeners.visibilitychange||[])fn({});
  };
  turn(false);
  if(mode!=='ordinary'){
    for(let i=0;i<60&&routes.length<2;i++) await pause(10);
    assert.equal(routes.length,2,'first pickup is following a server job');
    await pause(30); // let the status response establish the follower's original deadline
    turn(true);
    // Preserve the browser case's fixed wall clock for a distinct return, and also test expiry of the original
    // 245-second follow deadline with its own clock move. Neither path starts a provider job.
    if(mode==='deadline') now+=246000;
    const notice=doc.created.find(el=>'data-boot-notice' in el.attributes);
    const words=mode==='deadline'?'Refresh status could not be confirmed':'Refresh withheld';
    for(let i=0;i<150&&!notice.textContent.startsWith(words)&&!(mode==='deadline'&&notice.textContent.startsWith('Refresh running in the background. This page has not been updated.'));i++) await pause(10);
    assert.match(notice.textContent,mode==='deadline'?/^(Refresh status could not be confirmed|Refresh running in the background\. This page has not been updated\.)/:/^Refresh withheld/);
    assert.equal(page.selectedKey(),'2026-10-09','while away, failed follow keeps the old page');
    assert.equal(routes.length,mode==='deadline'?2:3);
    turn(false); // fixed wall clock deliberately has not moved since the last visibility transition
  }
  for(let i=0;i<60&&page.selectedKey()!==payday;i++) await pause(10);
  assert.equal(page.selectedKey(),payday,'the retained failed attempt advances only the calendar');
  assert.equal(doc.documentElement.getAttribute('data-page-day-passed'),null,'a correctly rolled calendar must not be labeled yesterday');
  assert.equal(vm.runInContext('App',page.sandbox).data.meta.asOf,day,'the bank balance date does not advance');
  assert.match(doc.__root.querySelector('[data-stack-updated]').textContent,/Oct 22/,'the displayed reading is still dated');
  assert.deepEqual(routes,['/data.json', ...Array(mode==='ordinary'?1:mode==='deadline'?2:3).fill('/data.json?refresh=status')]);
  assert.deepEqual(page.errors,[]);
  console.log('PASS phone resume: '+mode+' refused payday reading rolls calendar, does not promote bank evidence');
}
(async () => { await prove(fresh); await prove(retained); await proveFailedPayday(); await proveFailedPayday('nobody'); await proveFailedPayday('deadline'); process.exit(0); })().catch(error => { console.error(error); process.exit(1); });
