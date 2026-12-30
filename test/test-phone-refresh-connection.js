'use strict';
// A19 line 10. Simulate time, lost transport, and a genuinely running job
// with invented page data. The real page code decides what to display.
const assert = require('node:assert/strict'), vm = require('node:vm');
const { loadStackPage } = require('./lib/budget-page-harness');
const fixture = require('./fixtures/figures-inputs/stack-card-summary.json').data;
const AT = Date.parse('2026-08-20T18:30:00Z');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const reply = (data, status = 200, headers = {}) => Promise.resolve({ status, ok: status >= 200 && status < 300,
  headers: new Headers(headers), json: async () => structuredClone(data) });
async function open(mode) {
  let now = AT, statusReads = 0, forceReads = 0, aborted = 0, events = {}, network = { userAgent: 'node', onLine: true };
  const later = (fn, ms) => {
    // Advance virtual elapsed time only for the scheduler's polling delay
    // or the per-status 8s deadline. Nothing changes the page's financial clock.
    if (ms >= 500 && ms <= 8000) return setTimeout(() => { now += ms; fn(); }, 12);
    return setTimeout(fn, ms);
  };
  class PhoneClock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const page = await loadStackPage({ data: fixture, globals: {
    Date: PhoneClock, navigator: network, setTimeout: later,
    addEventListener(type, fn) { (events[type] ||= []).push(fn); },
    removeEventListener(type, fn) { events[type] = (events[type] || []).filter(f => f !== fn); },
    fetch(url, options) {
      const route = String(url);
      if (route === '/data.json?refresh=force') {
        forceReads++;
        if(mode==='manual-offline') return new Promise((_,reject)=>options.signal.addEventListener('abort',()=>{aborted++;reject(new DOMException('invented abort','AbortError'));},{once:true}));
        return reply(fixture, 202, { 'X-Atlas-Refresh-State': 'running' });
      }
      if (route === '/data.json?refresh=status') {
        statusReads++;
        if (mode === 'bodySilent') return Promise.resolve({status:200,ok:true,headers:new Headers({'X-Atlas-Observation-Qualified':'true'}),json:()=>new Promise((_,reject)=>options.signal.addEventListener('abort',()=>{aborted++;reject(new DOMException('invented abort','AbortError'));},{once:true}))});
        if (mode === 'silent' || mode === 'offline' && !network.onLine || mode === 'offline' && statusReads===1) return new Promise((_, reject) => {
          options.signal.addEventListener('abort', () => { aborted++; reject(new DOMException('invented abort','AbortError')); }, { once:true });
        });
        if (mode === 'lost' || mode === 'quiet-recover' && statusReads<=2 || mode === 'recover' && [1,3].includes(statusReads)) return Promise.reject(new TypeError('invented connection lost'));
        if (mode === 'offline' && statusReads===2 || mode === 'recover' && statusReads === 2 || mode==='runningLong' && statusReads<=8) return reply(fixture, 200, { 'X-Atlas-Refresh-State': 'running' });
        const newer = structuredClone(fixture); newer.liveOverlay.fetchedAt = newer.liveOverlay.observedAt = '2026-08-20T18:20:00.000Z';
        return reply(newer, 200, { 'X-Atlas-Observation-Qualified': 'true' });
      }
      return reply(route === '/data.json' ? fixture : null);
    },
  } });
  assert.equal(page.status(), 'rendered');
  const app = vm.runInContext('App', page.sandbox), before = app.data, figures = page.blockHtml('waterfall');
  const updated = page.document.__root.querySelector('[data-stack-updated]').textContent;
  const arrow = page.document.created.find(node => node.hasAttribute('data-manual-refresh'));
  arrow.listeners.click.forEach(fn=>fn({preventDefault(){}}));
  const start = now, reads=()=>statusReads;
  const until = async pred => { for(let i=0;i<240;i++){if(pred())return;await pause(10);}throw Error('invented polling did not settle'); };
  await until(() => mode==='manual-offline' ? forceReads>0 : statusReads>0);
  const signalledAt = now;
  if(mode==='offline' || mode==='manual-offline') { network.onLine=false; for(const fn of events.offline || [])fn({}); }
  const said=()=>vm.runInContext('refreshSays',page.sandbox);
  const success = ['recover','runningLong'].includes(mode);
  await until(()=>success ? app.data!==before : said()==='failed');
  if(success) {
    assert.equal(statusReads,mode==='recover'?4:9,'a running answer resets the consecutive loss limit; a genuinely running job keeps being followed');
    if(mode==='runningLong') assert.ok(now-start>20000,'a confirmed long job did not stop at the connection failure limit');
    assert.equal(app.data.liveOverlay.fetchedAt,'2026-08-20T18:20:00.000Z');
  } else {
    assert.equal(app.data,before,'no bad read replaces known figures');
    assert.equal(page.blockHtml('waterfall'),figures);
    assert.equal(page.document.__root.querySelector('[data-stack-updated]').textContent,updated);
    assert.ok(['offline','manual-offline'].includes(mode) ? now-signalledAt <= 1000 : now-start <= 20000,mode+': arrow stops well before the 245s overall job deadline; elapsed '+(now-start));
    assert.ok(statusReads <= 2, mode+': at most two missed status reads before the quiet notice');
    assert.ok(page.document.created.some(n=>n.textContent.includes('This page has not been updated.')));
    if(mode==='offline') {
      network.onLine=true; for(const fn of events.online || []) fn({});
      await until(()=>app.data!==before);
      assert.equal(statusReads,3,'online follows the original server job');
    } else if(mode==='quiet-recover') {
      await until(()=>app.data!==before);
      assert.equal(statusReads,3,'quiet poll finds the original server result');
    } else if(mode!=='manual-offline') {
      await until(()=>now-start>=245000);
      await pause(40);
    }
  }
  assert.equal(forceReads,1,'a running server job was never started again by retries or resume');
  const done=reads(); await pause(50); assert.equal(reads(),done,'no more status reads after terminal outcome');
  assert.deepEqual(page.errors,[]);
  console.log('PASS',mode,'status reads',statusReads,'aborted',aborted,'elapsed simulated ms',now-start);
}
(async()=>{for(const mode of ['lost','silent','bodySilent','offline','manual-offline','quiet-recover','recover','runningLong'])await open(mode);process.exit(0)})().catch(error=>{console.error(error);process.exit(1)});
