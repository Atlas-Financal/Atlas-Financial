'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../public/app.js'),'utf8');
const code=src.slice(src.indexOf('    // Separate dated display;'),src.indexOf('    // Branded boot treatment'));
assert.ok(code.includes('function askLastDisplay'));
const css=fs.readFileSync(path.join(__dirname,'../public/styles.css'),'utf8').replace(/\/\*[\s\S]*?\*\//g,'');
const rule=selector=>css.split('}').map(x=>x.split('{')).find(([head,body])=>body&&head.trim()===selector)?.[1]||'';
const quiet='[data-boot-notice][data-said-above].note-box:not(.is-loading):not(.crit)';
assert.match(rule(quiet),/width:\s*1px/,'ordinary hidden status remains');
const dated='[data-boot-notice][data-said-above][data-last-display-visible].note-box:not(.is-loading):not(.crit)';
assert.match(rule(dated),/clip-path:\s*none/,'dated figures must not stay clipped when the status gets quiet');
assert.match(rule(dated),/position:\s*relative/,'dated figures are in-flow, not a refresh box over the page');
const noticeCode=src.slice(src.indexOf('    function showRefreshNotice('),src.indexOf('    let follow = null;'));
assert.ok(noticeCode.includes('decorateLastDisplay()'),'new status text must reattach the dated figures');
function element(tag){let text='';return{tagName:tag,children:[],attrs:{},isConnected:true,append(...newKids){for(const child of newKids){child.parent=this;this.children.push(child);}},remove(){if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);},set textContent(v){text=v;this.children=[];},get textContent(){return text;},setAttribute(k,v){this.attrs[k]=v;},removeAttribute(k){delete this.attrs[k];}};}
const now='2026-12-30T18:00:00Z',record={start:'2026-12-18',end:'2026-12-31',at:now,trust:'calculated',values:[2000,0,300,0,0,0,1700]};
function fixture(enabled=true,status=200){
 const notice=element('div'),wrap=element('main'),timers=new Map(),state={calls:0,isolated:false,day:'2026-12-30',original:{}};
 const ctx={DATA:state.original,afterLastDisplay(){},notice,wrap,document:{querySelector:()=>enabled?{}:null,createElement:element,addEventListener(){}},
 sayRefresh(){},window:{StackBlocks:{money:n=>'$'+n}},householdDayNow:()=>state.day,oldTablesZone:()=>({timeZone:'Etc/GMT+7'}),isolateShell:()=>{state.isolated=true;},
 Date,Intl,fetch:async()=>{state.calls++;return{status,json:async()=>record}},clearTimeout:key=>timers.delete(key),setTimeout:f=>{const key=Symbol();timers.set(key,f);return key;}};
 vm.createContext(ctx);vm.runInContext(code+noticeCode,ctx);return{ctx,notice,state,timers,refresh:()=>ctx.showRefreshNotice('Updating.','updating'),show:()=>ctx.askLastDisplay({aborted:false}),panel:()=>notice.children.find(x=>x.className==='last-display-panel')};
}
const tick=()=>new Promise(r=>setImmediate(r));
(async()=>{
 const x=fixture();x.show();await tick();assert.equal(x.state.calls,1);assert.ok(x.panel());assert.equal(x.state.isolated,true);
 assert.equal(x.ctx.DATA,x.state.original);const list=x.panel().children[1];assert.equal(list.children.at(-1).textContent,'$1700');
 x.refresh();assert.ok(x.panel(),'quiet update keeps the exact dated panel');assert.equal(x.notice.attrs['data-said-above'],'');assert.equal(x.notice.attrs['data-last-display-visible'],'');
 assert.equal(x.notice.children.length,1,'no retry button or update box content');
 x.state.day='2027-01-01';for(const f of [...x.timers.values()])f();assert.equal(x.panel(),undefined);assert.equal(x.ctx.DATA,x.state.original);
 const y=fixture();y.show();await tick();assert.ok(y.panel());const fresh={liveOverlay:{applied:true}};y.ctx.DATA=fresh;y.ctx.afterLastDisplay(fresh);assert.equal(y.panel(),undefined);assert.equal(y.ctx.DATA,fresh);
 const missing=fixture(true,204);missing.show();await tick();assert.equal(missing.state.calls,1);assert.equal(missing.panel(),undefined);assert.equal(missing.ctx.DATA,missing.state.original);missing.refresh();assert.equal(missing.notice.children.length,0);
 const off=fixture(false);off.show();await tick();assert.equal(off.state.calls,0);assert.equal(off.panel(),undefined);
 console.log('Startup UI: original DATA untouched; inert dated display; expires at pay period boundary; fresh replacement removes; off no request.');
})().catch(e=>{console.error(e);process.exitCode=1;});
