'use strict';
// The Budget (Stack) page for tests: the page's real scripts loaded in a sandbox against a small recording DOM.
// The previous page's renderer (loadBudgetPage, liveBudgetComposerSource) was removed with that page (C1 S7).
const { ENGINE_SCRIPTS } = require('./engine-scripts');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');

// ---------------------------------------------------------------------------
// The Stack page (public/stack-shell.js and its blocks), booted for tests.
//
// The real scripts run in a sandbox against a small recording DOM: every element looked up by a selector is one stable
// object, so what a block draws into its container can be read back. Nothing here computes a figure: the page's own
// Forecast call, the shell's own selection and each block's own drawing produce everything returned.
//
//   const page = await loadStackPage({ data, periods });
//   page.status()            'rendered', or why not (a shell that fell back is a failure, never a pass)
//   page.blockHtml('waterfall'|'cards'|'credit'|'sheet')   what that block drew for the selected pay period
//   page.periodKeys()        every pay period the page offers, in order; page.selectedKey() the selected one
//   page.selectPeriod(key)   the household pressing a period chip; the blocks redraw for it
//   page.context()           what the shell hands every block ({ data, plan, recommendation, selectedPeriodKey, Forecast })
//   page.refreshInPlace(live)  the household's Refresh finishing in the background: the page keeps its view, the status
//                            poll answers with `live`, and the page swaps its data in place (the real publishBackground path)
//   page.errors              anything the page sent to console.error
const STACK_SCRIPTS = ['app.js', 'display-name.js', ...ENGINE_SCRIPTS,
  'bill-detail.js', 'stack-boot.js',
  'stack-shell.js', 'stack-waterfall.js', 'stack-cards.js', 'stack-credit.js', 'stack-sheet.js'];

function recordingDocument() {
  const byId = new Map();
  const make = (id = '') => {
    const cache = new Map();
    const listeners = {};
    const el = {
      id, className: '', textContent: '', value: '', hidden: false, disabled: false, children: [], style: {}, dataset: {},
      attributes: {}, parentNode: null, offsetWidth: 0, clientWidth: 0, scrollWidth: 0, scrollLeft: 0,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      listeners,
      addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
      removeEventListener() {}, setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }, removeAttribute() {},
      appendChild(child) { child.parentNode = el; this.children.push(child); return child; },
      removeChild(child) { this.children = this.children.filter(c => c !== child); child.parentNode = null; return child; },
      append() {}, remove() {}, insertAdjacentHTML() {}, focus() {}, scrollTo() {}, scrollIntoView() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }),
      closest: () => null, matches: () => false, hasAttribute(k) { return k in this.attributes; },
      // One stable stub per selector, so what a block draws into it can be read back.
      querySelector(selector) { if (!cache.has(selector)) cache.set(selector, make()); return cache.get(selector); },
      querySelectorAll: () => [],
    };
    let html = '';
    Object.defineProperty(el, 'innerHTML', { configurable: true, get: () => html, set(v) { html = String(v); } });
    return el;
  };
  const getById = id => { if (!byId.has(id)) byId.set(id, make(id)); return byId.get(id); };
  const created = [];
  const documentElement = make('html');
  const doc = {
    created,
    getElementById: id => (id === 'stack-root' ? doc.__root || null : getById(id)),
    createElement(tag) { const el = make(); el.tagName = String(tag).toUpperCase(); created.push(el); return el; },
    createElementNS: () => make(),
    querySelector: () => null, querySelectorAll: () => [],
    documentElement, body: make('body'), head: make('head'),
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    fonts: undefined, readyState: 'complete',
  };
  // The shell mounts <main id="stack-root"> under .wrap or the body: keep the element it appends.
  const bodyAppend = doc.body.appendChild.bind(doc.body);
  doc.body.appendChild = child => { if (child.id === 'stack-root') doc.__root = child; return bodyAppend(child); };
  return doc;
}

async function loadStackPage({ data, periods = null, history = null, globals = {}, Forecast = null, build = null } = {}) {
  if (!data) throw new Error('loadStackPage needs the served document (data)');
  const errors = [];
  const document = recordingDocument();
  // The build label of index.html, for a page that is served with one.
  if (build) document.querySelector = selector => (selector === '.running-build' ? { textContent: build } : null);
  const sandbox = Object.assign({
    document, console: { log() {}, warn() {}, error: (...a) => errors.push(a), info() {} },
    setTimeout, clearTimeout, AbortController, URLSearchParams, Date, Math, JSON,
    CSS: { escape: s => String(s) },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { pathname: '/', search: '', hash: '', href: 'http://stack-page.test/', reload() {} },
    history: { replaceState() {} }, navigator: { userAgent: 'node' },
    addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }), requestAnimationFrame() {},
    innerWidth: 1200, innerHeight: 800, scrollY: 0,
    fetch: url => Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve(
      String(url).includes('periods') ? periods : String(url).includes('balance-history') ? history : JSON.parse(JSON.stringify(data))) }),
  }, globals);
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const file of STACK_SCRIPTS) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'public', file), 'utf8'), sandbox, { filename: file });
    if (file === 'forecast.js' && Forecast) sandbox.Forecast = Forecast;
  }
  // App.boot started in stack-boot.js and fetches through the stub; let the page publish.
  await new Promise(resolve => setTimeout(resolve, 60));
  const root = () => document.__root || null;
  const block = name => (root() ? root().querySelector(`[data-stack-block="${name}"]`) : null);
  const context = () => (sandbox.StackBlocks && sandbox.StackBlocks.context ? sandbox.StackBlocks.context() : null);
  const keyOf = v => `${v.start}`;
  // The status is the only thing that says the page is usable. Each of its three lines is exercised by its own
  // scenario in test/test-stack-page-harness.js, and that test removes each line from this file in turn and
  // shows a scenario then fails: a harness that cannot tell a fall-back from a render would go green on nothing.
  const status = () => {
    if (errors.length) return 'fell-back';
    const ctx = context();
    if (!ctx || !ctx.recommendation) return 'no-recommendation';
    return 'rendered';
  };
  // Nothing is read back from a page that is not rendered: after a fall-back on a later draw (the shell removes its
  // root and hands back the classic page) the last block HTML is stale, so every read says nothing rather than that.
  const live = () => status() === 'rendered';
  const page = {
    sandbox, errors, document,
    status,
    blockHtml: name => (live() && block(name) ? block(name).innerHTML : ''),
    context: () => (live() ? context() : null),
    selectedKey: () => { const ctx = live() ? context() : null; return ctx ? ctx.selectedPeriodKey : null; },
    periodKeys() {
      const ctx = live() ? context() : null;
      const views = ctx && ctx.recommendation && Array.isArray(ctx.recommendation.payPeriodViews) ? ctx.recommendation.payPeriodViews : [];
      return views.filter(v => v && typeof v.start === 'string').map(keyOf);
    },
    // The Manual Refresh path as production runs it: the forced request is accepted (202, running), the status poll then
    // returns the qualified live document and app.js publishes it in place. Resolves when the swap has been published.
    // With `{ running, inspect }` the first status poll answers "still running" and carries `running` as its body (the
    // server's confirmed saved picture); `inspect()` is called while the refresh is still running, before the live answer.
    async refreshInPlace(live, { running = null, inspect = null, runningStatus = 200, runningJsonError = false, unchangedFrom } = {}) {
      const btn = document.created.find(e => e.attributes && 'data-manual-refresh' in e.attributes);
      if (!btn) throw new Error('the page has no Manual Refresh button');
      const headers = map => ({ get: key => map[key] ?? null });
      const reply = (status, map, body, bad = false) => Promise.resolve({ status, ok: status >= 200 && status < 300, headers: headers(map),
        json: () => (bad ? Promise.reject(new SyntaxError('Unexpected token')) : Promise.resolve(JSON.parse(JSON.stringify(body)))) });
      sandbox.fetch = url => {
        url = String(url);
        if (url.includes('periods') || url.includes('balance-history')) return reply(200, {}, null);
        if (url.includes('refresh=force')) return reply(202, { 'X-Atlas-Refresh-State': 'running' }, data);
        if (url.includes('refresh=status')) {
          polls += 1;
          if (running && polls === 1) return reply(runningStatus, { 'X-Atlas-Refresh-State': 'running', 'X-Atlas-Observation-Qualified': 'false' }, running, runningJsonError);
          return reply(200, { 'X-Atlas-Observation-Qualified': 'true', ...(unchangedFrom ? {
            'X-Atlas-Refresh-Admission': 'eligible-for-display', 'X-Atlas-Unchanged-From': unchangedFrom } : {}) }, live);
        }
        return reply(200, {}, live);
      };
      let polls = 0;
      const before = vm.runInContext('App.data', sandbox);
      for (const fn of (btn.listeners.click || [])) await fn({ preventDefault() {} });
      if (running) {
        for (let i = 0; i < 100 && polls < 1; i++) await new Promise(resolve => setTimeout(resolve, 20));
        await new Promise(resolve => setTimeout(resolve, 150));
        if (inspect) await inspect();
        for (let i = 0; i < 200 && polls < 2; i++) await new Promise(resolve => setTimeout(resolve, 20));
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      for (let i = 0; i < 100 && vm.runInContext('App.data', sandbox) === before; i++) await new Promise(resolve => setTimeout(resolve, 50));
      await new Promise(resolve => setTimeout(resolve, 50));
      return vm.runInContext('App.data', sandbox) !== before;
    },
    // The household pressing a pay period chip: the shell's own delegated click handler, with the chip in the event.
    // Returns the selected key, or null when the page was not rendered before the press or fell back during it.
    selectPeriod(key) {
      if (!live()) return null;
      const handlers = (root() && root().listeners.click) || [];
      const chip = { getAttribute: name => (name === 'data-stack-period' ? key : null) };
      const event = { target: { closest: sel => (sel === '[data-stack-period]' ? chip : null) }, preventDefault() {} };
      // An error out of the handler is an uncaught page error, as in a browser: it counts like any other.
      for (const fn of handlers) { try { fn(event); } catch (error) { errors.push([error]); } }
      return page.selectedKey();   // null once the press made the page fall back (selectedKey reads nothing then)
    },
  };
  return page;
}

const stripMarkup = html => String(html || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

// An invented cold employer-income hold over the supplied plan and archive.
function loadHeldStackPage(data, periodHistory) {
  const Forecast = require('../../public/forecast');
  const shown = structuredClone(data);
  const asOf = shown.meta.asOf;
  const date = Forecast.addDays(asOf, 1);
  shown.plan.opening = { ...shown.plan.opening, asOf, incomeReconciliation: {
    status: 'unavailable', asOf, issues: [{ id: 'payroll', date, reason: 'posted-income-occurrence-unresolved' }],
  } };
  shown.liveOverlay = { applied: true, effectiveAsOf: asOf, operatingPlan: 'unavailable',
    operatingPlanNote: Forecast.incomeReconciliationState(shown.plan, asOf).reason,
    currentPeriodActuals: { transactionCoverage: 'complete' },
  };
  shown.periodHistory = periodHistory;
  return loadStackPage({ data: shown });
}

// Read only the published Bills account heading figure, not a coincident
// amount on another card. Attributes on the "now" suffix are immaterial.
function billsAccountFigureText(cards) {
  const summary = /<details\b[^>]*\bdata-stack-card="billsacct"[^>]*>\s*<summary\b[^>]*>([\s\S]*?)<\/summary>/.exec(cards)?.[1];
  const figure = /<span class="sc-f(?: [^"]*)?">([\s\S]*?)<\/span>/.exec(summary || '')?.[1];
  return figure == null ? null : stripMarkup(figure);
}

module.exports = { loadStackPage, loadHeldStackPage, stripMarkup, billsAccountFigureText, STACK_SCRIPTS };
